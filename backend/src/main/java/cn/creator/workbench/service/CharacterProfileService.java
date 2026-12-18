package cn.creator.workbench.service;

/*
 * 文件职责：智能个人素材库角色档案处理器。负责角色档案保存校验、授权与素材绑定核对、
 *           声音选角中的角色档案绑定校验，以及正式合成前的档案授权复核。
 * 关键依赖：WorkspaceMapper（只读核对肖像原件是否存在于 media_file）、WorkspaceService.execute
 *           （事务、工作区锁、版本比对与 CAS 写回）。
 * 重要边界：
 *   1) 本类只修改传入的工作区 JSON，不直接写数据库、不推进 version；所有校验失败都在改动前抛出，不留半成品。
 *   2) 角色档案保存在工作区顶层 characterProfiles，跨作品共享；revision 由服务端从 1 起递增：
 *      新增时客户端传 revision=0，更新时传当前 revision，服务端核对后 +1。
 *   3) 授权必须绑定对应素材：肖像复用须有现有图片且根素材允许复用，声音克隆须绑定声音角色和版本；
 *      任一授权启用都必须填写授权说明，旧的跨作品复用授权不能替代档案自身授权。
 *   4) 声音选角只对带 profileId 的条目核对最新版本、授权、声音角色与版本；无 profileId 的旧选角保持兼容，
 *      移除过期绑定时只需提交不含该条目的选角列表。
 */
import cn.creator.workbench.persistence.MediaRecord;
import cn.creator.workbench.persistence.WorkspaceMapper;
import com.google.gson.*;

import java.net.URI;
import java.net.URLDecoder;
import java.nio.charset.StandardCharsets;
import java.util.*;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

final class CharacterProfileService {
    private static final Set<String> PROFILE_FIELDS = Set.of(
            "id", "revision", "name", "ageGroup", "voiceTraits", "faceShape", "appearance", "tags",
            "voiceRoleId", "voiceVersion", "portraitAssetId", "portraitViews", "sourceUrl", "rightsNote",
            "voiceAllowed", "portraitAllowed");
    static final List<String> PORTRAIT_VIEW_ORDER = List.of("front", "side", "fullBody", "expression", "costume");
    static final Set<String> PORTRAIT_VIEW_KEYS = Set.copyOf(PORTRAIT_VIEW_ORDER);
    private static final Set<String> IMPORT_IMAGE_TYPES = Set.of("image/png", "image/jpeg", "image/webp");
    private static final int MAX_CHARACTER_NAME = 80;
    private static final int MAX_PROFILES = 500;
    private static final int MAX_ID = 100;
    private static final int MAX_NAME = 100;
    private static final int MAX_AGE_GROUP = 50;
    private static final int MAX_VOICE_TRAITS = 20;
    private static final int MAX_TRAIT_LENGTH = 50;
    private static final int MAX_FACE_SHAPE = 200;
    private static final int MAX_APPEARANCE = 2000;
    private static final int MAX_TAGS = 50;
    private static final int MAX_TAG_LENGTH = 50;
    private static final int MAX_ROLE_ID = 32;
    private static final int MAX_VOICE_VERSION = 30;
    private static final int MAX_RIGHTS_NOTE = 2000;
    private static final int MAX_SOURCE_URL = 1000;
    private static final int MAX_REVISION = 1_000_000_000;
    private static final int MAX_CHAIN_DEPTH = 32;
    private static final String HISTORY_FIELD = "characterVoiceHistory";
    private static final String ID_PATTERN = "[A-Za-z0-9_-]{1,100}";
    private static final String ROLE_PATTERN = "[a-z][a-z0-9_]{2,31}";
    private static final String SENSITIVE_PARAM_HINT = "token、signature、api_key、credential、password、auth、expires 等临时敏感参数或片段";
    private static final Pattern PERCENT_ESCAPE = Pattern.compile("%([0-9a-fA-F]{2})");
    private static final Pattern SENSITIVE_ASSIGNMENT = Pattern.compile("[?&;]([^=&#?\\s]+)=");

    private CharacterProfileService() {}

    /** 保存角色档案：校验全部字段、多视图授权、来源链接与肖像素材后，在同一份工作区 JSON 内新增或按版本更新。 */
    static void save(JsonObject state, JsonObject payload, WorkspaceMapper mapper) {
        if (state == null || payload == null) throw bad("命令参数无效");
        var element = payload.get("profile");
        if (element == null || !element.isJsonObject()) throw bad("缺少或无效的角色档案");
        var input = element.getAsJsonObject();
        for (String key : input.keySet()) {
            if (!PROFILE_FIELDS.contains(key)) throw bad("角色档案包含未知字段：" + key);
        }

        String id = requiredText(input, "id", MAX_ID);
        if (!id.matches(ID_PATTERN)) throw bad("角色档案编号格式无效");
        long revision = integer(input.get("revision"), "档案版本", 0, MAX_REVISION, 400);
        String name = requiredText(input, "name", MAX_NAME);
        String ageGroup = optionalText(input, "ageGroup", MAX_AGE_GROUP);
        JsonArray voiceTraits = readStringArray(input, "voiceTraits", MAX_VOICE_TRAITS, MAX_TRAIT_LENGTH, "声音特征");
        String faceShape = optionalText(input, "faceShape", MAX_FACE_SHAPE);
        String appearance = optionalText(input, "appearance", MAX_APPEARANCE);
        JsonArray tags = readStringArray(input, "tags", MAX_TAGS, MAX_TAG_LENGTH, "标签");
        String voiceRoleId = optionalText(input, "voiceRoleId", MAX_ROLE_ID);
        if (!voiceRoleId.isEmpty() && !voiceRoleId.matches(ROLE_PATTERN)) throw bad("角色档案的声音角色编号无效");
        String voiceVersion = optionalText(input, "voiceVersion", MAX_VOICE_VERSION);
        if (voiceRoleId.isEmpty() != voiceVersion.isEmpty()) throw bad("角色档案的声音角色和版本须同时填写");
        boolean hasPortraitAssetField = input.has("portraitAssetId") && !input.get("portraitAssetId").isJsonNull();
        String portraitAssetId = optionalText(input, "portraitAssetId", MAX_ID);
        if (!portraitAssetId.isEmpty() && !portraitAssetId.matches(ID_PATTERN)) throw bad("肖像素材编号无效");
        boolean hasPortraitViews = input.has("portraitViews") && !input.get("portraitViews").isJsonNull();
        Map<String, String> inputViews = hasPortraitViews ? parsePortraitViewsInput(input.get("portraitViews")) : null;
        String sourceUrl = parseSourceUrl(optionalText(input, "sourceUrl", MAX_SOURCE_URL));
        String rightsNote = optionalText(input, "rightsNote", MAX_RIGHTS_NOTE);
        boolean voiceAllowed = booleanField(input, "voiceAllowed");
        boolean portraitAllowed = booleanField(input, "portraitAllowed");
        if ((voiceAllowed || portraitAllowed) && rightsNote.isEmpty()) {
            throw bad("启用声音克隆或肖像复用授权时必须填写授权说明");
        }
        if (voiceAllowed && (voiceRoleId.isEmpty() || voiceVersion.isEmpty())) {
            throw bad("启用声音克隆授权前须先绑定声音角色和版本");
        }

        var profiles = profilesReadOnly(state);
        int index = profiles == null ? -1 : locateProfile(profiles, id, "");
        JsonObject existing = index >= 0 ? profiles.get(index).getAsJsonObject() : null;
        Map<String, String> existingViews = existing == null ? Map.of() : storedPortraitViews(existing, "");
        Map<String, String> views = mergePortraitViews(inputViews, hasPortraitViews, hasPortraitAssetField, portraitAssetId, existingViews);
        validatePortraitViews(state, mapper, views, portraitAllowed);

        long storedRevision;
        if (revision == 0) {
            if (existing != null) throw conflict("角色档案 ID 已存在，不能重复创建");
            if (profiles != null && profiles.size() >= MAX_PROFILES) throw bad("角色档案数量已达上限");
            storedRevision = 1;
        } else {
            if (existing == null) throw conflict("角色档案不存在或已更新，请刷新后重试");
            long current = storedRevision(existing, "");
            if (current != revision) throw conflict("角色档案已在其他窗口更新，请刷新后重试");
            if (revision >= MAX_REVISION) throw conflict("角色档案版本已达上限");
            storedRevision = revision + 1;
        }

        var updatedViews = new JsonObject();
        for (String view : PORTRAIT_VIEW_ORDER) {
            String assetId = views.get(view);
            if (assetId != null && !assetId.isEmpty()) updatedViews.addProperty(view, assetId);
        }
        boolean includeViews = hasPortraitViews
                || hasNonFrontView(updatedViews)
                || (existing != null && existing.has("portraitViews") && !existing.get("portraitViews").isJsonNull());
        String normalizedPortraitAssetId = views.getOrDefault("front", "");

        var updated = new JsonObject();
        updated.addProperty("id", id);
        updated.addProperty("revision", storedRevision);
        updated.addProperty("name", name);
        updated.addProperty("ageGroup", ageGroup);
        updated.add("voiceTraits", voiceTraits);
        updated.addProperty("faceShape", faceShape);
        updated.addProperty("appearance", appearance);
        updated.add("tags", tags);
        updated.addProperty("voiceRoleId", voiceRoleId);
        updated.addProperty("voiceVersion", voiceVersion);
        updated.addProperty("portraitAssetId", normalizedPortraitAssetId);
        if (includeViews) updated.add("portraitViews", updatedViews);
        updated.addProperty("sourceUrl", sourceUrl);
        updated.addProperty("rightsNote", rightsNote);
        updated.addProperty("voiceAllowed", voiceAllowed);
        updated.addProperty("portraitAllowed", portraitAllowed);

        // 替换或清除旧声音配对时，把旧配对记入顶层去重受管历史；先校验历史数据，全部成功后再落状态。
        JsonArray historyToWrite = null;
        if (existing != null) {
            String oldRole = storedPairText(existing, "voiceRoleId", MAX_ROLE_ID);
            String oldVersion = storedPairText(existing, "voiceVersion", MAX_VOICE_VERSION);
            boolean hadPair = !oldRole.isEmpty() && !oldVersion.isEmpty() && oldRole.matches(ROLE_PATTERN);
            if (hadPair && !(oldRole.equals(voiceRoleId) && oldVersion.equals(voiceVersion))) {
                var history = readHistory(state, "");
                boolean present = false;
                for (var entry : history) {
                    if (oldRole.equals(entry.get("roleId").getAsString())
                            && oldVersion.equals(entry.get("version").getAsString())) {
                        present = true;
                        break;
                    }
                }
                if (!present) {
                    var entry = new JsonObject();
                    entry.addProperty("roleId", oldRole);
                    entry.addProperty("version", oldVersion);
                    history.add(entry);
                }
                historyToWrite = new JsonArray();
                for (var entry : history) historyToWrite.add(entry);
            }
        }

        if (profiles == null) {
            var created = new JsonArray();
            created.add(updated);
            state.add("characterProfiles", created);
        } else if (existing == null) {
            profiles.add(updated);
        } else {
            profiles.set(index, updated);
        }
        if (historyToWrite != null) state.add(HISTORY_FIELD, historyToWrite);
    }

    private record CastRow(JsonObject json, String speaker, String roleId, String name, String version,
                           String profileId, long profileRevision) {
        boolean bound() { return !profileId.isEmpty(); }
    }

    /** 校验并规范化 SET_VOICE_CAST 的选角列表；带 profileId 的条目核对当前档案版本、授权、角色和版本。 */
    static JsonArray voiceCast(JsonObject state, JsonArray cast) {
        return voiceCast(state, cast, null);
    }

    /**
     * 校验并规范化 SET_VOICE_CAST 的选角列表。
     * 纯移除（提交条目均为已有条目的原样保留且至少少一人）允许保留其余旧条目，便于逐个移除过期档案绑定；
     * 新增或更改的条目必须全部通过校验。无档案字段的条目若属于已关联档案的声音角色与版本，须仍有当前有效授权。
     */
    static JsonArray voiceCast(JsonObject state, JsonArray cast, JsonArray previous) {
        var rows = new ArrayList<CastRow>();
        var speakers = new HashSet<String>();
        for (var item : cast) {
            if (item == null || !item.isJsonObject()) throw bad("选角信息无效");
            var voice = item.getAsJsonObject();
            String speaker = requiredVoiceText(voice, "speaker", 100);
            String roleId = requiredVoiceText(voice, "roleId", 32);
            String name = requiredVoiceText(voice, "name", 100);
            String version = requiredVoiceText(voice, "version", 30);
            if (!roleId.matches(ROLE_PATTERN) || !speakers.add(speaker)) throw bad("角色编号无效或说话人重复");
            var row = new JsonObject();
            row.addProperty("speaker", speaker);
            row.addProperty("roleId", roleId);
            row.addProperty("name", name);
            row.addProperty("version", version);

            String profileId = readCastProfileId(voice);
            var revisionElement = voice.get("profileRevision");
            boolean hasRevision = revisionElement != null && !revisionElement.isJsonNull();
            long profileRevision = -1;
            if (!profileId.isEmpty()) {
                if (!profileId.matches(ID_PATTERN)) throw bad("角色档案编号无效");
                if (!hasRevision) throw bad("绑定角色档案须提供档案版本");
                profileRevision = integer(revisionElement, "角色档案版本", 1, MAX_REVISION, 400);
                row.addProperty("profileId", profileId);
                row.addProperty("profileRevision", profileRevision);
            } else if (hasRevision) {
                throw bad("未指定角色档案时不能提供档案版本");
            }
            rows.add(new CastRow(row, speaker, roleId, name, version, profileId, profileRevision));
        }

        var previousBySpeaker = previousBySpeaker(previous);
        if (previousBySpeaker != null && previousBySpeaker.size() > rows.size()) {
            boolean removalOnly = true;
            for (var row : rows) {
                var old = previousBySpeaker.get(row.speaker());
                if (old == null || !sameCastRow(row, old)) {
                    removalOnly = false;
                    break;
                }
            }
            if (removalOnly) {
                var preserved = new JsonArray();
                for (var row : rows) preserved.add(previousBySpeaker.get(row.speaker()).deepCopy());
                return preserved;
            }
        }

        var result = new JsonArray();
        for (var row : rows) {
            if (row.bound()) requireVoiceBinding(state, row.profileId(), row.profileRevision(), row.roleId(), row.version(), "");
            else requireManagedVoiceAllowed(state, row.roleId(), row.version(), "");
            result.add(row.json());
        }
        return result;
    }

    /** 正式合成前核对：作品已保存的选角与本次请求携带的选角里，档案绑定与受管声音授权都必须仍然有效。 */
    static void checkVoiceRequest(JsonObject state, JsonObject project, JsonObject request) {
        var stored = project.get("voiceCast");
        if (stored != null && !stored.isJsonNull()) {
            if (!stored.isJsonArray()) throw conflict("配音待处理：当前作品选角数据异常，请重新选角");
            verifyBoundEntries(state, stored.getAsJsonArray(), "配音待处理：");
        }
        var requested = request.get("cast");
        if (requested != null && !requested.isJsonNull()) {
            if (!requested.isJsonArray()) throw new BusinessException(400, "cast 格式无效");
            verifyBoundEntries(state, requested.getAsJsonArray(), "配音待处理：");
        }
    }

    private static void verifyBoundEntries(JsonObject state, JsonArray cast, String prefix) {
        for (var raw : cast) {
            if (raw == null || !raw.isJsonObject()) throw conflict(prefix + "选角数据异常，请重新选角");
            var entry = raw.getAsJsonObject();
            var profileValue = entry.get("profileId");
            var revisionValue = entry.get("profileRevision");
            boolean hasProfile = profileValue != null && !profileValue.isJsonNull();
            boolean hasRevision = revisionValue != null && !revisionValue.isJsonNull();
            if (!hasProfile && hasRevision) throw conflict(prefix + "选角缺少角色档案编号，请重新选角");
            String profileId = "";
            if (hasProfile) {
                if (!profileValue.isJsonPrimitive() || !profileValue.getAsJsonPrimitive().isString()) {
                    throw conflict(prefix + "角色档案绑定无效，请重新选角");
                }
                profileId = profileValue.getAsString().trim();
            }
            if (!profileId.isEmpty()) {
                if (!profileId.matches(ID_PATTERN) || !hasRevision) {
                    throw conflict(prefix + "角色档案绑定无效，请重新选角");
                }
                long revision;
                try {
                    revision = integer(revisionValue, "角色档案版本", 1, MAX_REVISION, 409);
                } catch (BusinessException error) {
                    throw conflict(prefix + "角色档案绑定版本无效，请重新选角");
                }
                String roleId = storedCastText(entry, "roleId", MAX_ROLE_ID, prefix);
                String version = storedCastText(entry, "version", MAX_VOICE_VERSION, prefix);
                requireVoiceBinding(state, profileId, revision, roleId, version, prefix);
            } else {
                if (hasRevision) throw conflict(prefix + "角色档案绑定无效，请重新选角");
                String roleId = storedCastText(entry, "roleId", MAX_ROLE_ID, prefix);
                String version = storedCastText(entry, "version", MAX_VOICE_VERSION, prefix);
                requireManagedVoiceAllowed(state, roleId, version, prefix);
            }
        }
    }

    private static Map<String, JsonObject> previousBySpeaker(JsonArray previous) {
        if (previous == null) return null;
        var result = new LinkedHashMap<String, JsonObject>();
        for (var raw : previous) {
            if (raw == null || !raw.isJsonObject()) return null;
            var entry = raw.getAsJsonObject();
            String speaker = compareText(entry, "speaker");
            if (speaker == null || speaker.isEmpty() || result.putIfAbsent(speaker, entry) != null) return null;
        }
        return result;
    }

    private static boolean sameCastRow(CastRow row, JsonObject old) {
        return row.speaker().equals(compareText(old, "speaker"))
                && row.roleId().equals(compareText(old, "roleId"))
                && row.name().equals(compareText(old, "name"))
                && row.version().equals(compareText(old, "version"))
                && row.profileId().equals(compareText(old, "profileId"))
                && row.profileRevision() == previousRevision(old);
    }

    private static String compareText(JsonObject obj, String key) {
        var value = obj.get(key);
        if (value == null || value.isJsonNull()) return "";
        if (!value.isJsonPrimitive() || !value.getAsJsonPrimitive().isString()) return null;
        return value.getAsString().trim();
    }

    private static long previousRevision(JsonObject obj) {
        var value = obj.get("profileRevision");
        if (value == null || value.isJsonNull()) return -1;
        try {
            if (value.isJsonPrimitive() && value.getAsJsonPrimitive().isNumber()) {
                long revision = value.getAsBigDecimal().longValueExact();
                if (revision >= 1 && revision <= MAX_REVISION) return revision;
            }
        } catch (ArithmeticException | NumberFormatException ignored) { }
        return Long.MIN_VALUE;
    }

    /** 无档案字段的条目：若同一声音角色与版本已有关联档案，则必须仍有当前有效的克隆授权，否则引导重新选角。 */
    private static void requireManagedVoiceAllowed(JsonObject state, String roleId, String version, String prefix) {
        if (roleId == null || roleId.isEmpty() || version == null || version.isEmpty()) return;
        if (!isManagedVoicePair(state, roleId, version, prefix)) return;
        if (hasCurrentVoiceAuthorization(state, roleId, version)) return;
        throw conflict(prefix + "该声音角色与版本已关联角色档案，但当前无有效声音克隆授权（未授权或已撤销），请重新选择角色档案并选角");
    }

    private record VoicePair(String roleId, String version) {
        String key() { return roleId + "\u0000" + version; }
    }

    private static Map<String, VoicePair> managedPairs(JsonObject state, String prefix) {
        var pairs = new LinkedHashMap<String, VoicePair>();
        var profilesValue = state.get("characterProfiles");
        if (profilesValue != null && !profilesValue.isJsonNull()) {
            if (!profilesValue.isJsonArray()) throw conflict(prefix + "角色档案数据结构无效，请刷新后重试");
            for (var raw : profilesValue.getAsJsonArray()) {
                if (raw == null || !raw.isJsonObject()) throw conflict(prefix + "角色档案数据结构无效，请刷新后重试");
                var profile = raw.getAsJsonObject();
                addManagedPair(pairs, looseProfileText(profile, "voiceRoleId"), looseProfileText(profile, "voiceVersion"));
            }
        }
        for (var entry : readHistory(state, prefix)) {
            addManagedPair(pairs, entry.get("roleId").getAsString(), entry.get("version").getAsString());
        }
        var projectsValue = state.get("projects");
        if (projectsValue != null && projectsValue.isJsonArray()) {
            for (var projectRaw : projectsValue.getAsJsonArray()) {
                if (projectRaw == null || !projectRaw.isJsonObject()) continue;
                var castValue = projectRaw.getAsJsonObject().get("voiceCast");
                if (castValue == null || !castValue.isJsonArray()) continue;
                for (var rowRaw : castValue.getAsJsonArray()) {
                    if (rowRaw == null || !rowRaw.isJsonObject()) continue;
                    var row = rowRaw.getAsJsonObject();
                    if (looseProfileText(row, "profileId").isEmpty()) continue;
                    addManagedPair(pairs, looseProfileText(row, "roleId"), looseProfileText(row, "version"));
                }
            }
        }
        return pairs;
    }

    private static void addManagedPair(Map<String, VoicePair> pairs, String roleId, String version) {
        if (roleId == null || roleId.isEmpty() || version == null || version.isEmpty()) return;
        if (roleId.length() > MAX_ROLE_ID || version.length() > MAX_VOICE_VERSION) return;
        if (!roleId.matches(ROLE_PATTERN)) return;
        var pair = new VoicePair(roleId, version);
        pairs.putIfAbsent(pair.key(), pair);
    }

    private static boolean isManagedVoicePair(JsonObject state, String roleId, String version, String prefix) {
        if (roleId == null || roleId.isEmpty() || version == null || version.isEmpty()) return false;
        return managedPairs(state, prefix).containsKey(roleId + "\u0000" + version);
    }

    /** 受管且当前无有效授权的声音配对，供合成代理注入运行端过滤；包含已被替换或清除的历史配对。 */
    static JsonArray blockedVoicePairs(JsonObject state, String prefix) {
        var blocked = new ArrayList<VoicePair>();
        for (var pair : managedPairs(state, prefix).values()) {
            if (!hasCurrentVoiceAuthorization(state, pair.roleId(), pair.version())) blocked.add(pair);
        }
        blocked.sort(Comparator.comparing(VoicePair::roleId).thenComparing(VoicePair::version));
        var result = new JsonArray();
        for (var pair : blocked) {
            var item = new JsonObject();
            item.addProperty("roleId", pair.roleId());
            item.addProperty("version", pair.version());
            result.add(item);
        }
        return result;
    }

    private static List<JsonObject> readHistory(JsonObject state, String prefix) {
        var result = new ArrayList<JsonObject>();
        var value = state.get(HISTORY_FIELD);
        if (value == null || value.isJsonNull()) return result;
        if (!value.isJsonArray()) throw conflict(prefix + "受管声音历史数据结构无效，请刷新后重试");
        var seen = new HashSet<String>();
        for (var raw : value.getAsJsonArray()) {
            if (raw == null || !raw.isJsonObject()) throw conflict(prefix + "受管声音历史数据结构无效，请刷新后重试");
            var item = raw.getAsJsonObject();
            String roleId = historyValue(item, "roleId", MAX_ROLE_ID, prefix);
            String version = historyValue(item, "version", MAX_VOICE_VERSION, prefix);
            if (!roleId.matches(ROLE_PATTERN)) throw conflict(prefix + "受管声音历史数据异常，请刷新后重试");
            if (!seen.add(roleId + "\u0000" + version)) continue;
            var entry = new JsonObject();
            entry.addProperty("roleId", roleId);
            entry.addProperty("version", version);
            result.add(entry);
        }
        return result;
    }

    private static String historyValue(JsonObject item, String key, int max, String prefix) {
        var value = item.get(key);
        if (value == null || value.isJsonNull() || !value.isJsonPrimitive() || !value.getAsJsonPrimitive().isString()) {
            throw conflict(prefix + "受管声音历史数据异常，请刷新后重试");
        }
        String text = value.getAsString().trim();
        if (text.isEmpty() || text.length() > max) throw conflict(prefix + "受管声音历史数据异常，请刷新后重试");
        return text;
    }

    private static boolean hasCurrentVoiceAuthorization(JsonObject state, String roleId, String version) {
        var profilesValue = state.get("characterProfiles");
        if (profilesValue == null || !profilesValue.isJsonArray()) return false;
        for (var raw : profilesValue.getAsJsonArray()) {
            if (raw == null || !raw.isJsonObject()) continue;
            var profile = raw.getAsJsonObject();
            if (!storedTrue(profile.get("voiceAllowed"))) continue;
            if (!roleId.equals(looseProfileText(profile, "voiceRoleId"))
                    || !version.equals(looseProfileText(profile, "voiceVersion"))) continue;
            if (looseProfileText(profile, "rightsNote").isEmpty()) continue;
            if (!validStoredRevision(profile)) continue;
            return true;
        }
        return false;
    }

    private static String looseProfileText(JsonObject obj, String key) {
        var value = obj.get(key);
        if (value == null || value.isJsonNull() || !value.isJsonPrimitive() || !value.getAsJsonPrimitive().isString()) return "";
        return value.getAsString().trim();
    }

    private static String storedPairText(JsonObject obj, String key, int max) {
        var value = obj.get(key);
        if (value == null || value.isJsonNull() || !value.isJsonPrimitive() || !value.getAsJsonPrimitive().isString()) return "";
        String text = value.getAsString().trim();
        return text.length() <= max ? text : "";
    }

    private static boolean validStoredRevision(JsonObject profile) {
        var value = profile.get("revision");
        try {
            if (value != null && value.isJsonPrimitive() && value.getAsJsonPrimitive().isNumber()) {
                long revision = value.getAsBigDecimal().longValueExact();
                return revision >= 1 && revision <= MAX_REVISION;
            }
        } catch (ArithmeticException | NumberFormatException ignored) { }
        return false;
    }

    private static void requireVoiceBinding(JsonObject state, String profileId, long profileRevision,
                                            String roleId, String version, String prefix) {
        var profiles = state.get("characterProfiles");
        if (profiles == null || profiles.isJsonNull()) throw conflict(prefix + "角色档案不存在或已失效，请重新选角");
        if (!profiles.isJsonArray()) throw conflict(prefix + "角色档案数据结构无效，请刷新后重试");
        int index = locateProfile(profiles.getAsJsonArray(), profileId, prefix);
        if (index < 0) throw conflict(prefix + "角色档案不存在或已失效，请重新选角");
        var profile = profiles.getAsJsonArray().get(index).getAsJsonObject();
        if (!storedTrue(profile.get("voiceAllowed"))) {
            throw conflict(prefix + "角色档案未授权或已撤销声音克隆授权，请重新授权并选角");
        }
        if (profileText(profile, "rightsNote", MAX_RIGHTS_NOTE, prefix).isEmpty()) {
            throw conflict(prefix + "角色档案声音克隆授权说明缺失，请重新授权并选角");
        }
        String boundRole = profileText(profile, "voiceRoleId", MAX_ROLE_ID, prefix);
        String boundVersion = profileText(profile, "voiceVersion", MAX_VOICE_VERSION, prefix);
        if (boundRole.isEmpty() || boundVersion.isEmpty()) {
            throw conflict(prefix + "角色档案未绑定声音角色，请重新授权并选角");
        }
        long current = storedRevision(profile, prefix);
        if (current != profileRevision) throw conflict(prefix + "角色档案已更新，请重新应用声音后再试");
        if (!boundRole.equals(roleId) || !boundVersion.equals(version)) {
            throw conflict(prefix + "角色档案的声音角色或版本已变化，请重新绑定选角");
        }
    }

    private static Map<String, String> parsePortraitViewsInput(JsonElement raw) {
        if (raw == null || raw.isJsonNull()) return new LinkedHashMap<>();
        if (!raw.isJsonObject()) throw bad("肖像视图格式无效");
        var result = new LinkedHashMap<String, String>();
        for (var entry : raw.getAsJsonObject().entrySet()) {
            String view = entry.getKey();
            if (!PORTRAIT_VIEW_KEYS.contains(view)) throw bad("肖像视图类型无效");
            var value = entry.getValue();
            if (value == null || value.isJsonNull()) continue;
            if (!value.isJsonPrimitive() || !value.getAsJsonPrimitive().isString()) throw bad("肖像视图素材编号无效");
            String assetId = value.getAsString().trim();
            if (assetId.isEmpty()) continue;
            if (!assetId.matches(ID_PATTERN)) throw bad("肖像视图素材编号无效");
            result.put(view, assetId);
        }
        return result;
    }

    private static Map<String, String> mergePortraitViews(Map<String, String> inputViews, boolean hasPortraitViews,
                                                          boolean hasLegacyField, String legacy,
                                                          Map<String, String> existingViews) {
        var result = new LinkedHashMap<String, String>();
        if (hasPortraitViews) {
            String viewsFront = inputViews.getOrDefault("front", "");
            if (!viewsFront.isEmpty() && !legacy.isEmpty() && !viewsFront.equals(legacy)) {
                throw bad("个人档案正面视图与旧肖像字段不一致，请核对后重新保存");
            }
            String front = !viewsFront.isEmpty() ? viewsFront : legacy;
            putView(result, "front", front);
            for (String view : PORTRAIT_VIEW_ORDER) if (!"front".equals(view)) putView(result, view, inputViews.get(view));
        } else {
            // 只修改原有属性且未提交 portraitViews 时保留已有视图，不因旧客户端丢失多视图。
            String front = hasLegacyField ? legacy : existingViews.getOrDefault("front", "");
            putView(result, "front", front);
            for (String view : PORTRAIT_VIEW_ORDER) if (!"front".equals(view)) putView(result, view, existingViews.get(view));
        }
        Set<String> used = new HashSet<>();
        for (String assetId : result.values()) {
            if (!used.add(assetId)) throw bad("不同肖像视图不能使用同一张图片");
        }
        return result;
    }

    private static void putView(Map<String, String> views, String view, String assetId) {
        if (assetId != null && !assetId.isEmpty()) views.put(view, assetId);
    }

    private static boolean hasNonFrontView(JsonObject views) {
        for (String view : views.keySet()) if (!"front".equals(view)) return true;
        return false;
    }

    static Map<String, String> storedPortraitViews(JsonObject profile, String prefix) {
        var result = new LinkedHashMap<String, String>();
        String legacy = profileText(profile, "portraitAssetId", MAX_ID, prefix);
        if (!legacy.isEmpty() && !legacy.matches(ID_PATTERN)) {
            throw conflict(prefix + "角色档案数据异常，请刷新后重试");
        }
        var viewsValue = profile.get("portraitViews");
        if (viewsValue != null && !viewsValue.isJsonNull()) {
            if (!viewsValue.isJsonObject()) throw conflict(prefix + "角色档案数据异常，请刷新后重试");
            String front = "";
            var others = new LinkedHashMap<String, String>();
            for (var entry : viewsValue.getAsJsonObject().entrySet()) {
                String view = entry.getKey();
                if (!PORTRAIT_VIEW_KEYS.contains(view)) throw conflict(prefix + "角色档案数据异常，请刷新后重试");
                var value = entry.getValue();
                if (value == null || value.isJsonNull()) continue;
                if (!value.isJsonPrimitive() || !value.getAsJsonPrimitive().isString()) {
                    throw conflict(prefix + "角色档案数据异常，请刷新后重试");
                }
                String assetId = value.getAsString().trim();
                if (assetId.isEmpty()) continue;
                if (!assetId.matches(ID_PATTERN)) throw conflict(prefix + "角色档案数据异常，请刷新后重试");
                if ("front".equals(view)) front = assetId;
                else others.put(view, assetId);
            }
            if (!front.isEmpty() && !legacy.isEmpty() && !front.equals(legacy)) {
                throw conflict(prefix + "角色档案数据异常，请刷新后重试");
            }
            String resolvedFront = !front.isEmpty() ? front : legacy;
            putView(result, "front", resolvedFront);
            for (String view : PORTRAIT_VIEW_ORDER) if (!"front".equals(view)) putView(result, view, others.get(view));
        } else {
            putView(result, "front", legacy);
        }
        Set<String> used = new HashSet<>();
        for (String assetId : result.values()) {
            if (!used.add(assetId)) throw conflict(prefix + "角色档案数据异常，请刷新后重试");
        }
        return result;
    }

    private static void validatePortraitViews(JsonObject state, WorkspaceMapper mapper, Map<String, String> views, boolean portraitAllowed) {
        if (views.isEmpty()) {
            if (portraitAllowed) throw bad("启用肖像复用授权前须先绑定肖像素材");
            return;
        }
        var assetsValue = state.get("assets");
        if (assetsValue == null || assetsValue.isJsonNull()) throw bad("肖像素材不存在");
        if (!assetsValue.isJsonArray()) throw bad("工作区素材结构无效");
        var assets = assetsValue.getAsJsonArray();
        var resolved = new ArrayList<JsonObject>();
        for (String assetId : views.values()) {
            var portrait = findAsset(assets, assetId);
            if (portrait == null) throw bad("肖像素材不存在");
            requireExistingImage(portrait, mapper);
            resolved.add(portrait);
        }
        if (!portraitAllowed) return;
        for (var portrait : resolved) validatePortraitChain(assets, portrait);
    }

    private static List<JsonObject> portraitChain(JsonArray assets, JsonObject portrait) {
        String fileRef = assetText(portrait, "fileRef", 150);
        var chain = new ArrayList<JsonObject>();
        var seen = new HashSet<String>();
        var current = portrait;
        while (true) {
            String currentId = assetText(current, "id", MAX_ID);
            if (currentId.isEmpty()) throw bad("肖像素材编号无效");
            if (!seen.add(currentId)) throw bad("肖像素材来源链存在循环");
            chain.add(current);
            if (chain.size() > MAX_CHAIN_DEPTH) throw bad("肖像素材来源链过长");
            if (!fileRef.equals(assetText(current, "fileRef", 150))) throw bad("肖像素材来源链原件不一致");
            String origin = assetText(current, "originAssetId", MAX_ID);
            if (origin.isEmpty()) {
                if (current.has("originAssetId") && !current.get("originAssetId").isJsonNull()) throw bad("素材来源信息无效");
                break;
            }
            if (!origin.matches(ID_PATTERN)) throw bad("素材来源信息无效");
            var parent = findAsset(assets, origin);
            if (parent == null) throw bad("肖像素材来源链无效或来源不存在");
            current = parent;
        }
        return chain;
    }

    private static void validatePortraitChain(JsonArray assets, JsonObject portrait) {
        var chain = portraitChain(assets, portrait);
        String chainSha = "";
        for (var item : chain) {
            String itemSha = assetText(item, "sha256", 64);
            if (itemSha.isEmpty()) continue;
            if (!itemSha.matches("[a-f0-9]{64}")) throw bad("肖像素材校验值无效");
            if (chainSha.isEmpty()) chainSha = itemSha;
            else if (!chainSha.equals(itemSha)) throw bad("肖像素材来源链原件校验值不一致");
        }
        for (int i = 0; i < chain.size(); i++) {
            var item = chain.get(i);
            boolean root = i == chain.size() - 1;
            String prefix = root ? "肖像根素材" : "肖像素材";
            String status = assetRightsStatus(item);
            if ("RESTRICTED".equals(status)) {
                throw conflict(prefix + "授权已撤回，不能启用肖像复用");
            }
            if (!"APPROVED".equals(status)) {
                throw conflict(prefix + "尚未批准跨作品复用，不能启用肖像复用");
            }
            if (assetText(item, "rightsNote", MAX_RIGHTS_NOTE).isEmpty()) {
                throw conflict(prefix + "授权用途说明缺失，不能启用肖像复用");
            }
        }
    }

    private static void requireExistingImage(JsonObject portrait, WorkspaceMapper mapper) {
        requireImageShape(portrait);
        if (mapper == null) throw bad("肖像素材原件不存在");
        requireImageFile(portrait, mapper);
    }

    private static void requireImageShape(JsonObject portrait) {
        String type = assetText(portrait, "type", 100).toLowerCase(Locale.ROOT);
        if (!type.startsWith("image/")) throw bad("肖像必须为现有图片素材");
        String fileRef = assetText(portrait, "fileRef", 150);
        if (!fileRef.matches("/api/v1/files/[a-zA-Z0-9_-]+")) throw bad("肖像素材原件引用无效");
    }

    private static MediaRecord requireImageFile(JsonObject portrait, WorkspaceMapper mapper) {
        String fileRef = assetText(portrait, "fileRef", 150);
        MediaRecord file;
        try {
            file = mapper.findFile(fileRef.substring(fileRef.lastIndexOf('/') + 1));
        } catch (RuntimeException error) {
            throw new BusinessException(503, "素材存储暂不可用，无法核对肖像原件");
        }
        if (file == null) throw bad("肖像素材原件不存在");
        String mediaType = file.getMediaType();
        if (mediaType != null && !mediaType.isBlank() && !mediaType.toLowerCase(Locale.ROOT).startsWith("image/")) {
            throw bad("肖像必须为现有图片素材");
        }
        String assetSha = assetText(portrait, "sha256", 64);
        if (!assetSha.isEmpty() && !assetSha.matches("[a-f0-9]{64}")) throw bad("肖像素材校验值无效");
        if (!assetSha.isEmpty() && file.getSha256() != null && !file.getSha256().isBlank() && !file.getSha256().equals(assetSha)) {
            throw conflict("肖像素材原件校验值不一致，请重新上传或重新导入");
        }
        return file;
    }

    /** 导入或批次校验读取档案时：必须启用肖像授权、授权说明齐全，逐张视图已批准且根授权有效。 */
    static Map<String, String> requireAuthorizedProfileViews(JsonObject state, JsonObject profile, WorkspaceMapper mapper, String prefix) {
        var views = storedPortraitViews(profile, prefix);
        if (!storedTrue(profile.get("portraitAllowed"))) {
            throw conflict(prefix + "角色档案未授权或已撤销肖像复用授权，请重新授权并重新导入");
        }
        if (profileText(profile, "rightsNote", MAX_RIGHTS_NOTE, prefix).isEmpty()) {
            throw conflict(prefix + "角色档案肖像复用授权说明缺失，请重新授权并重新导入");
        }
        if (views.isEmpty()) throw conflict(prefix + "角色档案尚未绑定可导入的肖像视图");
        var assetsValue = state.get("assets");
        if (assetsValue == null || assetsValue.isJsonNull() || !assetsValue.isJsonArray()) {
            throw conflict(prefix + "角色档案肖像素材数据异常，请刷新后重试");
        }
        var assets = assetsValue.getAsJsonArray();
        for (var entry : views.entrySet()) {
            var asset = findAsset(assets, entry.getValue());
            if (asset == null) throw conflict(prefix + "角色档案的肖像素材不存在，请重新选择素材");
            requireImageShape(asset);
            if (mapper != null) requireImageFile(asset, mapper);
            validatePortraitChain(assets, asset);
        }
        return views;
    }

    static JsonObject requireProfile(JsonObject state, String profileId, long expectedRevision, String prefix) {
        var profilesValue = state.get("characterProfiles");
        if (profilesValue == null || profilesValue.isJsonNull()) throw conflict(prefix + "角色档案不存在或已变更，请重新导入");
        if (!profilesValue.isJsonArray()) throw conflict(prefix + "角色档案数据结构无效，请刷新后重试");
        int index = locateProfile(profilesValue.getAsJsonArray(), profileId, prefix);
        if (index < 0) throw conflict(prefix + "角色档案不存在或已变更，请重新导入");
        var profile = profilesValue.getAsJsonArray().get(index).getAsJsonObject();
        long current = storedRevision(profile, prefix);
        if (current != expectedRevision) {
            throw conflict(prefix + "角色档案已更新到 v" + current + "，请显式重新导入对应版本");
        }
        return profile;
    }

    static String importProfileName(JsonObject profile) {
        String name = profileText(profile, "name", MAX_NAME, "");
        if (name.isEmpty()) throw conflict("角色档案缺少人物名称，请刷新后重试");
        if (name.length() > MAX_CHARACTER_NAME) throw bad("角色名称超过 " + MAX_CHARACTER_NAME + " 个字符，无法导入作品角色库");
        return name;
    }

    static String importProfileDescription(JsonObject profile) {
        return profileText(profile, "appearance", MAX_APPEARANCE, "");
    }

    /** 导入时逐张核对真实图片原件：类型、MIME、大小、SHA-256 与来源链，拒绝损坏或已替换素材。 */
    static MediaRecord requireImportablePortrait(JsonObject state, JsonObject asset, WorkspaceMapper mapper) {
        if (asset == null) throw conflict("角色档案的肖像素材不存在，请重新授权并导入");
        String type = assetText(asset, "type", 100).toLowerCase(Locale.ROOT);
        if (!IMPORT_IMAGE_TYPES.contains(type)) throw bad("肖像必须为现有图片素材（仅支持 PNG、JPEG 或 WebP）");
        String fileRef = assetText(asset, "fileRef", 150);
        if (!fileRef.matches("/api/v1/files/[a-zA-Z0-9_-]+")) throw bad("肖像素材原件引用无效");
        String sha = assetText(asset, "sha256", 64);
        if (!sha.matches("[a-f0-9]{64}")) throw conflict("肖像素材缺少有效校验值，请重新上传或重新导入");
        if (mapper == null) throw bad("肖像素材原件不存在");
        MediaRecord file;
        try {
            file = mapper.findFile(fileRef.substring(fileRef.lastIndexOf('/') + 1));
        } catch (RuntimeException error) {
            throw new BusinessException(503, "素材存储暂不可用，无法核对肖像原件");
        }
        if (file == null) throw bad("肖像素材原件不存在");
        String mediaType = file.getMediaType() == null ? "" : file.getMediaType().toLowerCase(Locale.ROOT);
        if (!IMPORT_IMAGE_TYPES.contains(mediaType)) throw bad("肖像必须为现有图片素材（仅支持 PNG、JPEG 或 WebP）");
        if (!type.equals(mediaType)) throw bad("肖像素材类型与原件不一致");
        if (file.getByteSize() <= 0 || file.getByteSize() > 50L * 1024 * 1024) throw bad("肖像素材原件大小超过限制");
        if (file.getSha256() == null || !file.getSha256().equals(sha)) {
            throw conflict("肖像素材原件已变化，请重新上传或重新导入");
        }
        var assetsValue = state.get("assets");
        if (assetsValue == null || assetsValue.isJsonNull() || !assetsValue.isJsonArray()) {
            throw conflict("角色档案肖像素材数据异常，请刷新后重试");
        }
        var assets = assetsValue.getAsJsonArray();
        validatePortraitChain(assets, asset);
        var chain = portraitChain(assets, asset);
        String fileSha = file.getSha256();
        for (var item : chain) {
            String itemSha = assetText(item, "sha256", 64);
            if (!itemSha.matches("[a-f0-9]{64}") || !itemSha.equals(fileSha)) {
                throw conflict("肖像素材根来源校验值不一致，请重新上传或重新导入");
            }
        }
        return file;
    }

    /** 核对来源素材与本地复用素材是否源自同一根素材且原件校验值一致。 */
    static void requireSamePortraitSource(JsonObject state, JsonObject sourceAsset, JsonObject localAsset, String prefix) {
        if (sourceAsset == null || localAsset == null) throw conflict(prefix + "角色档案或本地素材缺失，请重新导入");
        var assetsValue = state.get("assets");
        if (assetsValue == null || assetsValue.isJsonNull() || !assetsValue.isJsonArray()) {
            throw conflict(prefix + "角色档案肖像素材数据异常，请刷新后重试");
        }
        var assets = assetsValue.getAsJsonArray();
        var sourceChain = portraitChain(assets, sourceAsset);
        var localChain = portraitChain(assets, localAsset);
        var sourceRoot = sourceChain.get(sourceChain.size() - 1);
        var localRoot = localChain.get(localChain.size() - 1);
        String sourceRootId = assetText(sourceRoot, "id", MAX_ID);
        String localRootId = assetText(localRoot, "id", MAX_ID);
        String sourceRef = assetText(sourceAsset, "fileRef", 150);
        String localRef = assetText(localAsset, "fileRef", 150);
        String sourceSha = assetText(sourceAsset, "sha256", 64);
        String localSha = assetText(localAsset, "sha256", 64);
        if (!sourceRootId.equals(localRootId) || !sourceRef.equals(localRef)
                || !sourceSha.matches("[a-f0-9]{64}") || !sourceSha.equals(localSha)) {
            throw conflict(prefix + "本地素材根来源与档案来源不一致，请重新导入");
        }
        for (var item : sourceChain) {
            String sha = assetText(item, "sha256", 64);
            if (!sha.matches("[a-f0-9]{64}") || !sha.equals(sourceSha)) {
                throw conflict(prefix + "根来源素材校验值不一致，请重新导入");
            }
        }
        for (var item : localChain) {
            String sha = assetText(item, "sha256", 64);
            if (!sha.matches("[a-f0-9]{64}") || !sha.equals(sourceSha)) {
                throw conflict(prefix + "根来源素材校验值不一致，请重新导入");
            }
        }
    }

    /** 批次创建与提交前核对角色视图：冻结档案版本、整组视图映射、来源素材、本地复用素材与授权都必须仍然一致。 */
    static void requireProfileReference(JsonObject state, JsonObject workbench, String projectId, JsonObject character,
                                        String view, JsonObject candidate, WorkspaceMapper mapper, String prefix) {
        String profileId = looseProfileText(character, "profileId");
        boolean candidateHasOrigin = candidate != null && candidate.has("profileOrigin") && !candidate.get("profileOrigin").isJsonNull();
        if (profileId.isEmpty()) {
            if (candidateHasOrigin) throw conflict(prefix + "角色视图候选来自角色档案，与当前角色不匹配，请重新导入");
            return;
        }
        long profileRevision = profileRevisionOf(character, prefix);
        var profile = requireProfile(state, profileId, profileRevision, prefix);
        var views = requireAuthorizedProfileViews(state, profile, mapper, prefix);
        if (candidate == null) throw conflict(prefix + "角色视图候选不存在，请重新导入");
        var assetsValue = state.get("assets");
        if (assetsValue == null || assetsValue.isJsonNull() || !assetsValue.isJsonArray()) {
            throw conflict(prefix + "角色档案肖像素材数据异常，请刷新后重试");
        }
        var assets = assetsValue.getAsJsonArray();
        var viewsValue = character.get("views");
        if (viewsValue == null || !viewsValue.isJsonObject()) throw conflict(prefix + "角色视图数据异常，请重新导入");
        var characterViews = viewsValue.getAsJsonObject();
        var workbenchCandidates = workbench != null && workbench.has("candidates") && workbench.get("candidates").isJsonArray()
                ? workbench.getAsJsonArray("candidates") : new JsonArray();
        for (String checkView : PORTRAIT_VIEW_ORDER) {
            String expectedAssetId = views.get(checkView);
            String candidateId = viewCandidateId(characterViews, checkView, prefix);
            if ((expectedAssetId == null) != (candidateId == null)) {
                throw conflict(prefix + "来源档案的「" + viewLabel(checkView) + "」视图已变化，请重新导入");
            }
            if (expectedAssetId == null) continue;
            var viewCandidate = findWorkbenchCandidate(workbenchCandidates, candidateId);
            if (viewCandidate == null) throw conflict(prefix + "视图「" + viewLabel(checkView) + "」对应的作品候选不存在，请重新导入");
            if (!"IMAGE".equals(stringValue(viewCandidate, "mediaKind")) || "REJECTED".equals(stringValue(viewCandidate, "status"))) {
                throw conflict(prefix + "视图「" + viewLabel(checkView) + "」对应的作品候选已淘汰或类型无效，请重新导入");
            }
            requireCandidateOrigin(viewCandidate, profileId, profileRevision, checkView, expectedAssetId, prefix);
            var sourceAsset = findAsset(assets, expectedAssetId);
            if (sourceAsset == null) throw conflict(prefix + "视图「" + viewLabel(checkView) + "」的肖像素材不存在，请重新导入");
            requireCandidateMatchesSource(viewCandidate, sourceAsset, checkView, prefix);
            requireLocalProfileAsset(state, assets, projectId, viewCandidate, sourceAsset, checkView, prefix);
        }
        String selectedId = viewCandidateId(characterViews, view, prefix);
        if (selectedId == null) throw conflict(prefix + "来源档案缺少「" + viewLabel(view) + "」视图，请重新导入");
        if (!selectedId.equals(stringValue(candidate, "id"))) throw conflict(prefix + "所选图片不是该角色的对应视图");
    }

    /** 核对候选自身的本地素材引用：必须存在且唯一、属于当前作品、与来源/候选原件和根来源一致并保持有效授权。 */
    private static void requireLocalProfileAsset(JsonObject state, JsonArray assets, String projectId, JsonObject candidate,
                                                 JsonObject sourceAsset, String view, String prefix) {
        String label = viewLabel(view);
        String assetId = stringValue(candidate, "assetId");
        if (assetId.isEmpty() || !assetId.matches(ID_PATTERN)) {
            throw conflict(prefix + "视图「" + label + "」的本地素材编号无效，请重新导入");
        }
        var localAsset = findAsset(assets, assetId);
        if (localAsset == null) throw conflict(prefix + "视图「" + label + "」对应的本作品素材缺失，请重新导入");
        String localProject = assetText(localAsset, "projectId", 90);
        if (!projectId.equals(localProject)) throw conflict(prefix + "视图「" + label + "」的本地素材不属于当前作品，请重新导入");
        String localType = assetText(localAsset, "type", 100).toLowerCase(Locale.ROOT);
        String sourceType = assetText(sourceAsset, "type", 100).toLowerCase(Locale.ROOT);
        if (!IMPORT_IMAGE_TYPES.contains(localType) || !localType.equals(sourceType)) {
            throw conflict(prefix + "视图「" + label + "」的本地素材类型与来源不符，请重新导入");
        }
        String candidateRef = stringValue(candidate, "fileRef");
        String candidateSha = stringValue(candidate, "sha256");
        String localRef = assetText(localAsset, "fileRef", 150);
        String localSha = assetText(localAsset, "sha256", 64);
        if (!localRef.equals(candidateRef) || !localSha.matches("[a-f0-9]{64}") || !localSha.equals(candidateSha)) {
            throw conflict(prefix + "视图「" + label + "」的本地素材与原件不一致，请重新导入");
        }
        int sameFile = 0;
        for (var raw : assets) {
            if (raw == null || !raw.isJsonObject()) continue;
            var item = raw.getAsJsonObject();
            if (projectId.equals(looseProfileText(item, "projectId")) && localRef.equals(looseProfileText(item, "fileRef"))) sameFile++;
        }
        if (sameFile > 1) throw conflict(prefix + "视图「" + label + "」对应的本作品素材存在重复记录，请重新导入");
        try {
            validatePortraitChain(assets, localAsset);
        } catch (BusinessException error) {
            throw new BusinessException(error.getStatus(), prefix + "视图「" + label + "」本地素材授权无效：" + error.getMessage());
        }
        requireSamePortraitSource(state, sourceAsset, localAsset, prefix + "视图「" + label + "」");
    }

    static boolean profileCharacterMatches(JsonObject state, JsonObject workbench, String projectId, JsonObject character, Map<String, String> views) {
        if (views.isEmpty() || character == null) return false;
        try {
            var viewsValue = character.get("views");
            if (viewsValue == null || !viewsValue.isJsonObject()) return false;
            var candidates = workbench != null && workbench.has("candidates") && workbench.get("candidates").isJsonArray()
                    ? workbench.getAsJsonArray("candidates") : new JsonArray();
            for (String view : views.keySet()) {
                String candidateId = viewCandidateId(viewsValue.getAsJsonObject(), view, "");
                if (candidateId == null) return false;
                var candidate = findWorkbenchCandidate(candidates, candidateId);
                if (candidate == null) return false;
                requireProfileReference(state, workbench, projectId, character, view, candidate, null, "");
                return true;
            }
        } catch (BusinessException error) {
            return false;
        }
        return false;
    }

    private static void requireCandidateOrigin(JsonObject candidate, String profileId, long profileRevision,
                                               String view, String expectedAssetId, String prefix) {
        var originValue = candidate.get("profileOrigin");
        if (originValue == null || !originValue.isJsonObject()) throw conflict(prefix + "角色视图候选缺少档案来源，请重新导入");
        var origin = originValue.getAsJsonObject();
        if (!profileId.equals(looseProfileText(origin, "profileId"))
                || !view.equals(looseProfileText(origin, "view"))
                || !expectedAssetId.equals(looseProfileText(origin, "profileAssetId"))) {
            throw conflict(prefix + "角色视图候选与来源档案不一致，请重新导入");
        }
        var revisionValue = origin.get("profileRevision");
        long revision = -1;
        try {
            if (revisionValue != null && revisionValue.isJsonPrimitive() && revisionValue.getAsJsonPrimitive().isNumber()) {
                revision = revisionValue.getAsBigDecimal().longValueExact();
            }
        } catch (ArithmeticException | NumberFormatException ignored) { }
        if (revision != profileRevision) throw conflict(prefix + "角色视图候选与档案版本不一致，请重新导入");
    }

    private static void requireCandidateMatchesSource(JsonObject candidate, JsonObject sourceAsset, String view, String prefix) {
        String fileRef = stringValue(candidate, "fileRef");
        String sha = stringValue(candidate, "sha256");
        String sourceRef = assetText(sourceAsset, "fileRef", 150);
        String sourceSha = assetText(sourceAsset, "sha256", 64);
        if (!sourceRef.equals(fileRef) || !sha.matches("[a-f0-9]{64}")
                || !sourceSha.matches("[a-f0-9]{64}") || !sourceSha.equals(sha)) {
            throw conflict(prefix + "来源档案的「" + viewLabel(view) + "」视图素材已替换，请重新导入");
        }
    }

    private static long profileRevisionOf(JsonObject character, String prefix) {
        var value = character.get("profileRevision");
        if (value != null && value.isJsonPrimitive() && value.getAsJsonPrimitive().isNumber()) {
            try {
                long revision = value.getAsBigDecimal().longValueExact();
                if (revision >= 1 && revision <= MAX_REVISION) return revision;
            } catch (ArithmeticException | NumberFormatException ignored) { }
        }
        throw conflict(prefix + "导入记录缺少有效的来源档案版本，请重新导入");
    }

    private static String viewCandidateId(JsonObject views, String view, String prefix) {
        var value = views.get(view);
        if (value == null || value.isJsonNull()) return null;
        if (!value.isJsonPrimitive() || !value.getAsJsonPrimitive().isString()) throw conflict(prefix + "角色视图数据异常，请重新导入");
        String id = value.getAsString().trim();
        return id.isEmpty() ? null : id;
    }

    private static JsonObject findWorkbenchCandidate(JsonArray candidates, String id) {
        for (var raw : candidates) {
            if (raw == null || !raw.isJsonObject()) continue;
            var item = raw.getAsJsonObject();
            if (id.equals(stringValue(item, "id"))) return item;
        }
        return null;
    }

    private static String stringValue(JsonObject obj, String key) {
        var value = obj.get(key);
        if (value == null || value.isJsonNull() || !value.isJsonPrimitive() || !value.getAsJsonPrimitive().isString()) return "";
        return value.getAsString().trim();
    }

    private static String viewLabel(String view) {
        return switch (view) {
            case "front" -> "正面";
            case "side" -> "侧面";
            case "fullBody" -> "全身";
            case "expression" -> "表情";
            case "costume" -> "服装";
            default -> view;
        };
    }

    private static String parseSourceUrl(String raw) {
        if (raw.isEmpty()) return "";
        for (int i = 0; i < raw.length(); i++) {
            char c = raw.charAt(i);
            if (c <= 0x20 || c == 0x7f) throw bad("来源链接包含无效字符");
        }
        if (raw.indexOf('\\') >= 0) throw bad("来源链接无效");
        URI uri;
        try {
            uri = URI.create(raw);
        } catch (RuntimeException error) {
            throw bad("来源链接无效");
        }
        String scheme = uri.getScheme();
        if (scheme == null || !(scheme.equalsIgnoreCase("http") || scheme.equalsIgnoreCase("https"))) {
            throw bad("来源链接仅支持 HTTP(S) 地址");
        }
        if (uri.getRawUserInfo() != null || uri.getUserInfo() != null) {
            throw bad("来源链接不能包含账号或密码");
        }
        if (uri.getHost() == null || uri.getHost().isBlank()) throw bad("来源链接须包含有效主机名");
        // 拒绝片段与临时凭据参数（含编码/大小写变体）；错误信息不回显链接原值。
        if (hasSensitiveUrlParts(raw, uri)) throw bad("来源链接不能包含 " + SENSITIVE_PARAM_HINT);
        return raw;
    }

    private static boolean hasSensitiveUrlParts(String raw, URI uri) {
        if (raw.indexOf('#') >= 0 || uri.getRawFragment() != null) return true;
        for (String variant : decodedVariants(raw)) {
            if (variant.indexOf('#') >= 0) return true;
            if (hasSensitiveAssignmentText(variant)) return true;
        }
        String query = uri.getRawQuery();
        if (query == null || query.isEmpty()) {
            int question = raw.indexOf('?');
            if (question >= 0) query = raw.substring(question + 1);
        }
        return query != null && !query.isEmpty() && hasSensitiveQueryString(query);
    }

    private static boolean hasSensitiveQueryString(String query) {
        for (String variant : decodedVariants(query)) {
            if (variant.indexOf('#') >= 0) return true;
            for (String segment : variant.split("[&;]")) {
                int separator = segment.indexOf('=');
                String rawKey = separator >= 0 ? segment.substring(0, separator) : segment;
                if (isSensitiveQueryKey(rawKey)) return true;
                if (separator < 0) continue;
                String rawValue = segment.substring(separator + 1);
                for (String valueVariant : decodedVariants(rawValue)) {
                    if (valueVariant.indexOf('#') >= 0) return true;
                    for (String nested : valueVariant.split("[?&;]")) {
                        int nestedSeparator = nested.indexOf('=');
                        if (nestedSeparator > 0 && isSensitiveQueryKey(nested.substring(0, nestedSeparator))) return true;
                    }
                }
            }
        }
        return false;
    }

    private static boolean hasSensitiveAssignmentText(String text) {
        Matcher matcher = SENSITIVE_ASSIGNMENT.matcher(text);
        while (matcher.find()) {
            if (isSensitiveQueryKey(matcher.group(1))) return true;
        }
        return false;
    }

    private static boolean isSensitiveQueryKey(String rawName) {
        var variants = decodedVariants(rawName);
        String key = variants.get(variants.size() - 1).toLowerCase(Locale.ROOT).replaceAll("[^a-z0-9]", "");
        if (key.isEmpty()) return false;
        return key.contains("token")
                || key.contains("signature")
                || key.contains("apikey")
                || key.equals("key")
                || key.contains("credential")
                || key.contains("password")
                || key.contains("passwd")
                || key.equals("pwd")
                || key.contains("secret")
                || key.contains("authorization")
                || key.startsWith("authentic")
                || key.equals("auth")
                || key.endsWith("auth")
                || key.matches("auth(?:key|code|id|sig|signature|token|user|pass|session|expires?|cookie).*")
                || key.startsWith("oauth")
                || key.contains("expir")
                || key.equals("sig")
                || key.equals("sign")
                || key.contains("session")
                || key.contains("cookie")
                || key.contains("bearer");
    }

    private static List<String> decodedVariants(String value) {
        var variants = new ArrayList<String>();
        variants.add(value);
        String current = value;
        for (int round = 0; round < 3; round++) {
            String next = decodeOnce(current);
            if (next.equals(current)) break;
            variants.add(next);
            current = next;
        }
        return variants;
    }

    private static String decodeOnce(String value) {
        String replaced = value.replace('+', ' ');
        try {
            return URLDecoder.decode(replaced, StandardCharsets.UTF_8);
        } catch (IllegalArgumentException error) {
            Matcher matcher = PERCENT_ESCAPE.matcher(replaced);
            StringBuilder out = new StringBuilder();
            while (matcher.find()) {
                int code = Integer.parseInt(matcher.group(1), 16);
                matcher.appendReplacement(out, Matcher.quoteReplacement(String.valueOf((char) code)));
            }
            matcher.appendTail(out);
            return out.toString();
        }
    }

    private static JsonArray profilesReadOnly(JsonObject state) {
        var value = state.get("characterProfiles");
        if (value == null || value.isJsonNull()) return null;
        if (!value.isJsonArray()) throw conflict("角色档案数据结构无效，请刷新后重试");
        return value.getAsJsonArray();
    }

    private static int locateProfile(JsonArray profiles, String id, String prefix) {
        int index = -1;
        for (int i = 0; i < profiles.size(); i++) {
            var raw = profiles.get(i);
            if (raw == null || !raw.isJsonObject()) throw conflict(prefix + "角色档案数据结构无效，请刷新后重试");
            var item = raw.getAsJsonObject();
            var idValue = item.get("id");
            if (idValue == null || idValue.isJsonNull()) continue;
            if (!idValue.isJsonPrimitive() || !idValue.getAsJsonPrimitive().isString()) {
                throw conflict(prefix + "角色档案数据异常，请刷新后重试");
            }
            if (id.equals(idValue.getAsString())) {
                if (index >= 0) throw conflict(prefix + "角色档案 ID 存在重复记录，无法确定要操作的档案：" + id);
                index = i;
            }
        }
        return index;
    }

    static JsonObject findAsset(JsonArray assets, String id) {
        JsonObject found = null;
        for (var raw : assets) {
            if (raw == null || !raw.isJsonObject()) continue;
            var asset = raw.getAsJsonObject();
            if (new JsonPrimitive(id).equals(asset.get("id"))) {
                if (found != null) throw conflict("素材 ID 存在重复记录，无法确定要使用的肖像素材：" + id);
                found = asset;
            }
        }
        return found;
    }

    private static String assetRightsStatus(JsonObject asset) {
        String status = assetText(asset, "rightsStatus", 20);
        if (status.isEmpty()) return "PENDING";
        if (!Set.of("PENDING", "APPROVED", "RESTRICTED").contains(status)) throw bad("素材授权状态无效");
        return status;
    }

    static String assetText(JsonObject asset, String key, int max) {
        var value = asset.get(key);
        if (value == null || value.isJsonNull()) return "";
        if (!value.isJsonPrimitive() || !value.getAsJsonPrimitive().isString()) throw bad("素材 " + key + " 数据无效");
        String text = value.getAsString().trim();
        if (text.length() > max) throw bad("素材 " + key + " 内容过长");
        return text;
    }

    private static long storedRevision(JsonObject profile, String prefix) {
        var value = profile.get("revision");
        try {
            if (value != null && value.isJsonPrimitive() && value.getAsJsonPrimitive().isNumber()) {
                long revision = value.getAsBigDecimal().longValueExact();
                if (revision >= 1 && revision <= MAX_REVISION) return revision;
            }
        } catch (ArithmeticException | NumberFormatException ignored) { }
        throw conflict(prefix + "角色档案数据异常，请刷新后重试");
    }

    private static String profileText(JsonObject profile, String key, int max, String prefix) {
        var value = profile.get(key);
        if (value == null || value.isJsonNull()) return "";
        if (!value.isJsonPrimitive() || !value.getAsJsonPrimitive().isString()) {
            throw conflict(prefix + "角色档案数据异常，请刷新后重试");
        }
        String text = value.getAsString().trim();
        if (text.length() > max) throw conflict(prefix + "角色档案数据异常，请刷新后重试");
        return text;
    }

    private static boolean storedTrue(JsonElement value) {
        return value != null && value.isJsonPrimitive() && value.getAsJsonPrimitive().isBoolean() && value.getAsBoolean();
    }

    private static String readCastProfileId(JsonObject voice) {
        var value = voice.get("profileId");
        if (value == null || value.isJsonNull()) return "";
        if (!value.isJsonPrimitive() || !value.getAsJsonPrimitive().isString()) throw bad("profileId 格式无效");
        String profileId = value.getAsString().trim();
        if (profileId.length() > MAX_ID) throw bad("profileId 内容过长");
        return profileId;
    }

    private static String storedCastText(JsonObject entry, String key, int max, String prefix) {
        var value = entry.get(key);
        if (value == null || value.isJsonNull()) return "";
        if (!value.isJsonPrimitive() || !value.getAsJsonPrimitive().isString()) {
            throw conflict(prefix + "选角数据异常，请重新选角");
        }
        String text = value.getAsString().trim();
        if (text.length() > max) throw conflict(prefix + "选角数据异常，请重新选角");
        return text;
    }

    private static String requiredVoiceText(JsonObject voice, String key, int max) {
        var value = voice.get(key);
        if (value == null || value.isJsonNull()) throw bad("请填写 " + key);
        if (!value.isJsonPrimitive() || !value.getAsJsonPrimitive().isString()) throw bad(key + " 格式无效");
        String text = value.getAsString().trim();
        if (text.isEmpty()) throw bad("请填写 " + key);
        if (text.length() > max) throw bad(key + " 内容过长");
        return text;
    }

    private static JsonArray readStringArray(JsonObject input, String key, int maxItems, int maxLength, String label) {
        var result = new JsonArray();
        var element = input.get(key);
        if (element == null || element.isJsonNull()) return result;
        if (!element.isJsonArray()) throw bad(key + " 须为字符串数组");
        var source = element.getAsJsonArray();
        if (source.size() > maxItems) throw bad(label + "数量过多");
        var seen = new HashSet<String>();
        for (var item : source) {
            if (item == null || !item.isJsonPrimitive() || !item.getAsJsonPrimitive().isString()) {
                throw bad(label + "格式无效");
            }
            String text = item.getAsString().trim();
            if (text.isEmpty()) throw bad(label + "不能为空");
            if (text.length() > maxLength) throw bad(label + "内容过长");
            if (seen.add(text)) result.add(text);
        }
        return result;
    }

    private static String requiredText(JsonObject input, String key, int max) {
        String text = optionalText(input, key, max);
        if (text.isEmpty()) throw bad("请填写 " + key);
        return text;
    }

    private static String optionalText(JsonObject input, String key, int max) {
        var value = input.get(key);
        if (value == null || value.isJsonNull()) return "";
        if (!value.isJsonPrimitive() || !value.getAsJsonPrimitive().isString()) throw bad(key + " 格式无效");
        String text = value.getAsString().trim();
        if (text.length() > max) throw bad(key + " 内容过长");
        return text;
    }

    private static boolean booleanField(JsonObject input, String key) {
        var value = input.get(key);
        if (value == null || value.isJsonNull()) return false;
        if (!value.isJsonPrimitive() || !value.getAsJsonPrimitive().isBoolean()) throw bad(key + " 格式无效");
        return value.getAsBoolean();
    }

    private static long integer(JsonElement value, String label, int min, int max, int status) {
        if (value == null || value.isJsonNull() || !value.isJsonPrimitive() || !value.getAsJsonPrimitive().isNumber()) {
            throw new BusinessException(status, label + " 须为有效整数");
        }
        long number;
        try {
            number = value.getAsBigDecimal().longValueExact();
        } catch (ArithmeticException | NumberFormatException error) {
            throw new BusinessException(status, label + " 须为有效整数");
        }
        if (number < min || number > max) throw new BusinessException(status, label + " 超出范围");
        return number;
    }

    private static BusinessException bad(String message) {
        return new BusinessException(400, message);
    }

    private static BusinessException conflict(String message) {
        return new BusinessException(409, message);
    }
}
