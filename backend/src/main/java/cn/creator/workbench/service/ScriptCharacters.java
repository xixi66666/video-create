package cn.creator.workbench.service;

import com.google.gson.*;
import java.time.Instant;
import java.util.*;
import java.util.regex.Pattern;

/** 从 N22–N24 的显式角色与对白同步作品人物选型角色和画面需求。 */
final class ScriptCharacters {
    static final int MAX_ROLES = 50;
    static final int MAX_NAME_LENGTH = 80;
    static final int MAX_SHOT_IDS = 200;
    static final int MAX_CHARACTERS = 500;
    static final int MAX_NEEDS = 300;
    private static final int MAX_SEGMENTS = 2000;
    private static final int MAX_SHOTS = 2000;
    private static final int MAX_DIALOGUE_ROWS = 5000;
    private static final int MAX_PERFORMANCE_ROWS = 5000;
    private static final int MAX_SPOKEN_LINES = 5000;
    private static final String TITLE_PREFIX = "人物选型 · ";
    private static final Gson JSON = new GsonBuilder().setStrictness(Strictness.STRICT).create();
    private static final Pattern SPOKEN_LINE = Pattern.compile("^([^：:]{1,100})[：:]\\s*(.+)$");
    private static final Pattern EPISODE_HEADING = Pattern.compile("^第\\s*[0-9一二三四五六七八九十百零]+\\s*集(?:[：:、 .\\-].*)?$");
    private static final Pattern EPISODE_LIKE = Pattern.compile("^第\\s*[0-9一二三四五六七八九十百零]+\\s*[集幕场章节].*$");
    private static final Pattern SHOT_ID = Pattern.compile("[\\p{L}\\p{N}_.-]{1,100}");
    private static final Pattern POINTER = Pattern.compile("(?iu)^(?:(?:待补(?:充)?|待填写|占位(?:符)?|同上|tbd|todo|placeholder)[。.!！…\\s]*|(?:(?:请)?(?:详见|参见|见|参考)|see|refer to)\\s*[:：]?\\s*(?:附件|上文|下文|原稿|原文|脚本|正文|分镜|台词|[\\w./\\\\-]+\\.(?:json|txt|md|srt|docx?)|https?://).*|[\\w./\\\\-]+\\.(?:json|txt|md|srt|docx?)(?:\\s+.*)?|/api/v1/files/\\S+|https?://\\S+)$");
    private static final Pattern LEGACY_UNSAFE_NAME = Pattern.compile("^(?:[#>*+\\-|`~\"'\\[]|\\d+[.)、])");
    private static final Pattern LEGACY_URL = Pattern.compile("^(?:https?://|www\\.)", Pattern.CASE_INSENSITIVE);
    private static final Pattern DIGIT_TIME = Pattern.compile("^\\d{1,2}:\\d{2}");
    private static final Set<String> NOISE_NAMES = Set.of(
            "旁白", "旁白音", "旁白员", "旁白君", "画外音", "画外", "解说", "解说词", "独白", "内心独白", "内心",
            "字幕", "片头字幕", "片尾字幕", "音效", "效果音", "拟音", "环境音", "环境声", "背景音", "背景声",
            "背景音乐", "音乐", "配乐", "噪音", "噪声", "静音", "无声", "静默", "沉默", "众人", "群众", "群演",
            "全员", "所有人", "多人", "合唱", "齐声", "场景", "时间", "地点", "画面", "镜头", "动作", "转场",
            "备注", "说明", "标题", "标题卡", "片头", "片尾", "剧情", "梗概", "分镜", "提示", "注意", "来源",
            "出处", "作者", "编剧", "导演", "正文", "文本", "剧集", "集数", "角色", "人物", "对白", "台词",
            "说话人", "无", "未知", "待定", "待补", "待补充", "待填写", "占位", "占位符", "同上", "未注明",
            "未标", "未标注", "未命名", "空", "略", "其他", "其它",
            "os", "vo", "voiceover", "narrator", "narration", "narr", "subtitle", "subtitles", "subs",
            "bgm", "sfx", "soundeffect", "soundeffects", "ambient", "ambience", "music", "sound", "audio",
            "silence", "silent", "na", "none", "null", "unknown", "tbd", "todo", "placeholder", "speaker");

    private ScriptCharacters() {}

    /** 手动从已保存草稿优先、空则回退正式产物；自动只读取已完成且草稿与产物一致的节点。 */
    static boolean sync(JsonObject project, boolean manual) {
        if (project == null) return false;
        if (!isActive(project)) {
            if (manual) throw new BusinessException(409, "仅进行中的作品可以同步剧本角色");
            return false;
        }
        var extracted = extract(project, manual);
        if (extracted.roles.isEmpty()) return false;
        var workbenchValue = project.get("visualWorkbench");
        JsonObject base;
        if (workbenchValue == null || workbenchValue.isJsonNull()) {
            base = VisualCandidateService.empty();
        } else if (workbenchValue.isJsonObject()) {
            base = workbenchValue.getAsJsonObject();
        } else {
            throw conflict("画面工作区数据结构异常，请刷新后重试");
        }
        var w = base.deepCopy();
        var charactersValue = w.get("characters");
        JsonArray characters;
        boolean charactersAbsent = false;
        if (charactersValue == null || charactersValue.isJsonNull()) {
            characters = new JsonArray();
            charactersAbsent = true;
        } else if (charactersValue.isJsonArray()) {
            characters = charactersValue.getAsJsonArray();
        } else {
            throw conflict("角色库数据结构异常，请刷新后重试");
        }
        Map<String, List<JsonObject>> byScriptName = new HashMap<>();
        Map<String, List<JsonObject>> byCurrentName = new HashMap<>();
        Set<String> characterIds = new HashSet<>();
        for (var raw : characters) {
            if (raw == null || !raw.isJsonObject()) throw conflict("角色库数据结构异常，请刷新后重试");
            var character = raw.getAsJsonObject();
            var idValue = character.get("id");
            var nameValue = character.get("name");
            if (idValue == null || !idValue.isJsonPrimitive() || !idValue.getAsJsonPrimitive().isString()
                    || nameValue == null || !nameValue.isJsonPrimitive() || !nameValue.getAsJsonPrimitive().isString()) {
                throw conflict("角色库数据结构异常，请刷新后重试");
            }
            String id = idValue.getAsString().trim();
            String currentName = nameValue.getAsString().trim();
            if (id.isEmpty() || id.length() > 100 || currentName.isEmpty() || currentName.length() > MAX_NAME_LENGTH
                    || !characterIds.add(id)) {
                throw conflict("角色库数据结构异常，请刷新后重试");
            }
            byCurrentName.computeIfAbsent(currentName, key -> new ArrayList<>()).add(character);
            var roleValue = character.get("scriptRole");
            if (roleValue != null && !roleValue.isJsonNull()) {
                if (!roleValue.isJsonObject()) throw conflict("角色剧本信息结构异常，请刷新后重试");
                var role = roleValue.getAsJsonObject();
                var roleNameValue = role.get("name");
                if (roleNameValue == null || !roleNameValue.isJsonPrimitive() || !roleNameValue.getAsJsonPrimitive().isString()) {
                    throw conflict("角色剧本信息结构异常，请刷新后重试");
                }
                String roleName = roleNameValue.getAsString().trim();
                if (roleName.isEmpty() || roleName.length() > MAX_NAME_LENGTH || isNoiseName(roleName)) {
                    throw conflict("角色剧本信息结构异常，请刷新后重试");
                }
                validateStoredScriptRole(role);
                byScriptName.computeIfAbsent(roleName, key -> new ArrayList<>()).add(character);
            }
        }
        boolean changed = false;
        for (var role : extracted.roles.values()) {
            var byScript = byScriptName.get(role.name);
            JsonObject target = null;
            JsonObject oldRole = null;
            if (byScript != null && !byScript.isEmpty()) {
                if (byScript.size() > 1) throw conflict("角色库存在重复的剧本角色记录，请先核对");
                target = byScript.getFirst();
                oldRole = target.getAsJsonObject("scriptRole");
            } else {
                var byName = byCurrentName.get(role.name);
                if (byName != null && !byName.isEmpty()) {
                    if (byName.size() > 1) throw conflict("角色库存在重复的角色名称，请先核对");
                    target = byName.getFirst();
                    var existingRole = target.get("scriptRole");
                    if (existingRole != null && !existingRole.isJsonNull() && existingRole.isJsonObject()
                            && !role.name.equals(trimmedString(existingRole.getAsJsonObject().get("name")))) {
                        throw conflict("角色名称与已有剧本角色冲突，请先核对");
                    }
                }
            }
            if (target != null) {
                int oldLineCount = 0;
                boolean hasOldLineCount = false;
                JsonArray oldShotIds = null;
                String oldNeedId = null;
                if (oldRole != null) {
                    var lineValue = oldRole.get("lineCount");
                    if (lineValue != null && lineValue.isJsonPrimitive() && lineValue.getAsJsonPrimitive().isNumber()) {
                        try {
                            long value = lineValue.getAsBigDecimal().longValueExact();
                            if (value >= 0 && value <= Integer.MAX_VALUE) {
                                oldLineCount = (int) value;
                                hasOldLineCount = true;
                            }
                        } catch (ArithmeticException | NumberFormatException ignored) { }
                    }
                    var shotsValue = oldRole.get("shotIds");
                    if (shotsValue != null && shotsValue.isJsonArray()) oldShotIds = shotsValue.getAsJsonArray();
                    String needId = trimmedString(oldRole.get("needId"));
                    if (!needId.isEmpty()) oldNeedId = needId;
                }
                int lineCount = extracted.n23Available ? role.lineCount : (hasOldLineCount ? oldLineCount : 0);
                JsonArray shotIds = extracted.n24ShotsAvailable
                        ? shotIdsJson(role.shotIds)
                        : (oldShotIds != null ? oldShotIds.deepCopy() : new JsonArray());
                JsonObject nextRole;
                if (oldRole != null) {
                    nextRole = oldRole.deepCopy();
                    nextRole.addProperty("name", role.name);
                    nextRole.add("shotIds", shotIds);
                    nextRole.addProperty("lineCount", lineCount);
                    if (oldNeedId != null) nextRole.addProperty("needId", oldNeedId);
                    else nextRole.remove("needId");
                } else {
                    nextRole = new JsonObject();
                    nextRole.addProperty("name", role.name);
                    nextRole.add("shotIds", shotIds);
                    nextRole.addProperty("lineCount", lineCount);
                }
                if (oldRole == null || !oldRole.equals(nextRole)) {
                    target.add("scriptRole", nextRole);
                    changed = true;
                }
                continue;
            }
            if (characters.size() >= MAX_CHARACTERS) throw conflict("角色库容量已达上限，无法同步新的剧本角色");
            JsonArray needs = needsForCreate(w);
            if (needs.size() >= MAX_NEEDS) throw conflict("画面需求数量已达上限，无法创建人物选型需求");
            String characterId = uniqueCharacterId(characterIds);
            String needId = uniqueNeedId(needs);
            var need = new JsonObject();
            need.addProperty("id", needId);
            need.addProperty("title", TITLE_PREFIX + role.name);
            need.addProperty("description", "");
            need.addProperty("productionNodeId", "N27");
            need.addProperty("motionIntent", "STILL");
            need.addProperty("revision", 0);
            need.addProperty("createdAt", now());
            needs.add(need);
            var scriptRole = new JsonObject();
            scriptRole.addProperty("name", role.name);
            scriptRole.add("shotIds", shotIdsJson(role.shotIds));
            scriptRole.addProperty("lineCount", extracted.n23Available ? role.lineCount : 0);
            scriptRole.addProperty("needId", needId);
            var character = new JsonObject();
            character.addProperty("id", characterId);
            character.addProperty("name", role.name);
            character.addProperty("description", "");
            character.add("views", new JsonObject());
            character.addProperty("revision", 0);
            character.addProperty("updatedAt", now());
            character.add("scriptRole", scriptRole);
            if (charactersAbsent) {
                w.add("characters", characters);
                charactersAbsent = false;
            }
            characters.add(character);
            byCurrentName.computeIfAbsent(role.name, key -> new ArrayList<>()).add(character);
            changed = true;
        }
        if (!changed) return false;
        project.add("visualWorkbench", w);
        return true;
    }

    private static Extract extract(JsonObject project, boolean manual) {
        var result = new Extract();
        var n22 = nodeText(project, "N22", manual);
        if (n22 != null) parseN22(n22, result);
        var n23 = nodeText(project, "N23", manual);
        if (n23 != null) parseN23(n23, result);
        var n24 = nodeText(project, "N24", manual);
        if (n24 != null) parseN24(n24, result);
        return result;
    }

    private static String nodeText(JsonObject project, String nodeId, boolean manual) {
        var nodesValue = project.get("nodes");
        if (nodesValue == null || !nodesValue.isJsonObject()) return null;
        var nodeValue = nodesValue.getAsJsonObject().get(nodeId);
        if (nodeValue == null || !nodeValue.isJsonObject()) return null;
        var node = nodeValue.getAsJsonObject();
        String draft = stringField(node, "draft");
        String output = stringField(node, "output");
        if (manual) {
            if (draft != null && !draft.isBlank()) return stripBom(draft);
            if (output != null && !output.isBlank()) return stripBom(output);
            return null;
        }
        var status = node.get("status");
        if (status == null || !status.isJsonPrimitive() || !status.getAsJsonPrimitive().isString()
                || !"COMPLETED".equals(status.getAsString())) return null;
        if (output == null || output.isBlank() || draft == null || !draft.equals(output)) return null;
        return stripBom(output);
    }

    private static void parseN22(String text, Extract out) {
        String trimmed = text.strip();
        if (startsJson(trimmed)) {
            var root = parseStrictObject(trimmed);
            if (root == null) return;
            var segmentsValue = root.get("segments");
            if (segmentsValue == null || !segmentsValue.isJsonArray()) return;
            var segments = segmentsValue.getAsJsonArray();
            if (segments.isEmpty() || segments.size() > MAX_SEGMENTS) return;
            var names = new ArrayList<String>();
            int rows = 0;
            for (var segmentRaw : segments) {
                if (segmentRaw == null || !segmentRaw.isJsonObject()) return;
                var segment = segmentRaw.getAsJsonObject();
                if (!segment.has("dialogue")) return;
                var dialogueValue = segment.get("dialogue");
                if (dialogueValue == null || !dialogueValue.isJsonArray()) return;
                var dialogue = dialogueValue.getAsJsonArray();
                rows += dialogue.size();
                if (rows > MAX_DIALOGUE_ROWS) return;
                for (var rowRaw : dialogue) {
                    if (rowRaw == null || !rowRaw.isJsonObject()) return;
                    var row = rowRaw.getAsJsonObject();
                    String speaker = stringField(row, "speaker");
                    String lineText = stringField(row, "text");
                    if (speaker == null || lineText == null) return;
                    String name = validName(speaker, false);
                    if (name == null || isPointerOrBlank(lineText)) continue;
                    names.add(name);
                }
            }
            for (String name : names) out.role(name);
            return;
        }
        var names = legacySpeakers(text);
        if (names == null) return;
        for (String name : names) out.role(name);
    }

    private static void parseN23(String text, Extract out) {
        String trimmed = text.strip();
        if (startsJson(trimmed)) {
            var root = parseStrictObject(trimmed);
            if (root == null) return;
            String spoken = stringField(root, "spokenScript");
            if (spoken == null) return;
            if (spoken.isBlank()) {
                String reason = stringField(root, "noDialogueReason");
                if (reason == null || isPointerOrBlank(reason)) return;
                out.n23Available = true;
                return;
            }
            var rawNames = new ArrayList<String>();
            int count = 0;
            for (String raw : spoken.split("\\R", -1)) {
                String line = raw.strip();
                if (line.isEmpty() || EPISODE_HEADING.matcher(line).matches()) continue;
                if (++count > MAX_SPOKEN_LINES) return;
                var match = SPOKEN_LINE.matcher(line);
                if (!match.matches() || POINTER.matcher(line).matches()) return;
                String speaker = match.group(1).strip();
                String lineText = match.group(2).strip();
                if (speaker.isEmpty() || speaker.length() > 100 || lineText.isEmpty()) return;
                if (POINTER.matcher(speaker).matches() || isPointerOrBlank(lineText)) return;
                rawNames.add(speaker);
            }
            if (rawNames.isEmpty()) return;
            for (String speaker : rawNames) {
                String name = validName(speaker, false);
                if (name == null) continue;
                var role = out.role(name);
                if (role != null) role.lineCount++;
            }
            out.n23Available = true;
            return;
        }
        var names = legacySpeakers(text);
        if (names == null || names.isEmpty()) return;
        for (String name : names) {
            var role = out.role(name);
            if (role != null) role.lineCount++;
        }
        out.n23Available = true;
    }

    private static void parseN24(String text, Extract out) {
        String trimmed = text.strip();
        if (startsJson(trimmed)) {
            var root = parseStrictObject(trimmed);
            if (root == null) return;
            var shotsValue = root.get("shots");
            if (shotsValue == null || !shotsValue.isJsonArray()) return;
            var shots = shotsValue.getAsJsonArray();
            if (shots.isEmpty() || shots.size() > MAX_SHOTS) return;
            Set<String> shotIdsSeen = new HashSet<>();
            var events = new ArrayList<String[]>();
            int dialogueRows = 0;
            int performanceRows = 0;
            for (var shotRaw : shots) {
                if (shotRaw == null || !shotRaw.isJsonObject()) return;
                var shot = shotRaw.getAsJsonObject();
                String shotIdValue = stringField(shot, "id");
                if (shotIdValue == null) return;
                String shotId = shotIdValue.strip();
                if (!SHOT_ID.matcher(shotId).matches() || !shotIdsSeen.add(shotId)) return;
                if (shot.has("dialogue")) {
                    var dialogueValue = shot.get("dialogue");
                    if (dialogueValue == null || !dialogueValue.isJsonArray()) return;
                    var dialogue = dialogueValue.getAsJsonArray();
                    dialogueRows += dialogue.size();
                    if (dialogueRows > MAX_DIALOGUE_ROWS) return;
                    for (var rowRaw : dialogue) {
                        if (rowRaw == null || !rowRaw.isJsonObject()) return;
                        var row = rowRaw.getAsJsonObject();
                        String speaker = stringField(row, "speaker");
                        String lineText = stringField(row, "text");
                        if (speaker == null || lineText == null) return;
                        String name = validName(speaker, false);
                        if (name != null && !isPointerOrBlank(lineText)) events.add(new String[]{name, shotId});
                    }
                }
                if (shot.has("performance")) {
                    var performanceValue = shot.get("performance");
                    if (performanceValue == null || !performanceValue.isJsonArray()) return;
                    var performance = performanceValue.getAsJsonArray();
                    performanceRows += performance.size();
                    if (performanceRows > MAX_PERFORMANCE_ROWS) return;
                    for (var rowRaw : performance) {
                        if (rowRaw == null || !rowRaw.isJsonObject()) return;
                        var row = rowRaw.getAsJsonObject();
                        String actor = stringField(row, "actor");
                        if (actor == null) return;
                        if (row.has("cue") && stringField(row, "cue") == null) return;
                        if (row.has("action") && stringField(row, "action") == null) return;
                        String name = validName(actor, false);
                        if (name != null) events.add(new String[]{name, shotId});
                    }
                }
            }
            for (String[] event : events) {
                var role = out.role(event[0]);
                if (role != null && role.shotIds.size() < MAX_SHOT_IDS) role.shotIds.add(event[1]);
            }
            out.n24ShotsAvailable = true;
            return;
        }
        var names = legacySpeakers(text);
        if (names == null) return;
        for (String name : names) out.role(name);
    }

    private static List<String> legacySpeakers(String text) {
        var names = new ArrayList<String>();
        int lines = 0;
        for (String raw : text.split("\\R", -1)) {
            String line = raw.strip();
            if (line.isEmpty()) continue;
            if (++lines > MAX_SPOKEN_LINES) return null;
            if (EPISODE_HEADING.matcher(line).matches()) continue;
            if (LEGACY_URL.matcher(line).find() || DIGIT_TIME.matcher(line).find()) continue;
            if (line.startsWith("|") || line.startsWith("```")) continue;
            var match = SPOKEN_LINE.matcher(line);
            if (!match.matches()) continue;
            String name = validName(match.group(1), true);
            String lineText = match.group(2).strip();
            if (name == null || isPointerOrBlank(lineText)) continue;
            names.add(name);
        }
        return names;
    }

    private static void validateStoredScriptRole(JsonObject role) {
        var shotIds = role.get("shotIds");
        if (shotIds != null && !shotIds.isJsonNull()) {
            if (!shotIds.isJsonArray()) throw conflict("角色剧本信息结构异常，请刷新后重试");
            for (var item : shotIds.getAsJsonArray()) {
                if (item == null || !item.isJsonPrimitive() || !item.getAsJsonPrimitive().isString()
                        || item.getAsString().isBlank()) {
                    throw conflict("角色剧本信息结构异常，请刷新后重试");
                }
            }
        }
        var lineCount = role.get("lineCount");
        if (lineCount != null && !lineCount.isJsonNull()) {
            if (!lineCount.isJsonPrimitive() || !lineCount.getAsJsonPrimitive().isNumber()) {
                throw conflict("角色剧本信息结构异常，请刷新后重试");
            }
            try {
                long value = lineCount.getAsBigDecimal().longValueExact();
                if (value < 0 || value > Integer.MAX_VALUE) throw new ArithmeticException();
            } catch (ArithmeticException | NumberFormatException error) {
                throw conflict("角色剧本信息结构异常，请刷新后重试");
            }
        }
        var needId = role.get("needId");
        if (needId != null && !needId.isJsonNull()
                && (!needId.isJsonPrimitive() || !needId.getAsJsonPrimitive().isString())) {
            throw conflict("角色剧本信息结构异常，请刷新后重试");
        }
    }

    private static JsonArray needsForCreate(JsonObject w) {
        var value = w.get("needs");
        if (value == null || value.isJsonNull()) {
            var array = new JsonArray();
            w.add("needs", array);
            return array;
        }
        if (!value.isJsonArray()) throw conflict("画面需求数据结构异常，请刷新后重试");
        var needs = value.getAsJsonArray();
        for (var raw : needs) {
            if (raw == null || !raw.isJsonObject()) throw conflict("画面需求数据结构异常，请刷新后重试");
            var id = raw.getAsJsonObject().get("id");
            if (id == null || !id.isJsonPrimitive() || !id.getAsJsonPrimitive().isString() || id.getAsString().isBlank()) {
                throw conflict("画面需求数据结构异常，请刷新后重试");
            }
        }
        return needs;
    }

    private static String uniqueCharacterId(Set<String> existing) {
        String id;
        do {
            id = "script_char_" + UUID.randomUUID().toString().replace("-", "");
        } while (!existing.add(id));
        return id;
    }

    private static String uniqueNeedId(JsonArray needs) {
        Set<String> existing = new HashSet<>();
        for (var raw : needs) {
            var id = raw.getAsJsonObject().get("id");
            if (id != null && id.isJsonPrimitive() && id.getAsJsonPrimitive().isString()) existing.add(id.getAsString());
        }
        String id;
        do {
            id = "script_need_" + UUID.randomUUID().toString().replace("-", "");
        } while (!existing.add(id));
        return id;
    }

    private static JsonArray shotIdsJson(Collection<String> values) {
        var result = new JsonArray();
        for (String value : values) result.add(value);
        return result;
    }

    private static String validName(String raw, boolean legacy) {
        if (raw == null) return null;
        String name = raw.strip();
        if (name.isEmpty() || name.length() > MAX_NAME_LENGTH) return null;
        if (name.indexOf('：') >= 0 || name.indexOf(':') >= 0) return null;
        for (int i = 0; i < name.length(); i++) {
            char c = name.charAt(i);
            if (c == '\r' || c == '\n' || Character.isISOControl(c)) return null;
        }
        if (isNoiseName(name) || POINTER.matcher(name).matches()) return null;
        boolean hasLetter = false;
        for (int i = 0; i < name.length(); ) {
            int cp = name.codePointAt(i);
            if (Character.isLetter(cp)) {
                hasLetter = true;
                break;
            }
            i += Character.charCount(cp);
        }
        if (!hasLetter) return null;
        if (legacy) {
            if (LEGACY_UNSAFE_NAME.matcher(name).find() || name.contains("/") || name.contains("\\")) return null;
        }
        return name;
    }

    private static boolean isNoiseName(String name) {
        if (EPISODE_LIKE.matcher(name).matches()) return true;
        String bare = name.replaceAll("[（(\\[【].*?[）)\\]】]", "").strip();
        String compact = compact(bare);
        if (compact.isEmpty() || NOISE_NAMES.contains(compact)) return true;
        if (compact.matches("(?:旁白|画外音|解说|独白|字幕|音效|环境声|背景音|os|vo|narrator|voiceover)(?:os|vo)?\\d*")) return true;
        return compact.matches("(?:场景|画面|镜头|动作|转场|备注|说明|提示|标题|片头|片尾|音乐|配乐|音效|环境音|背景音乐)[0-9一二三四五六七八九十百零]*");
    }

    private static String compact(String value) {
        return value.toLowerCase(Locale.ROOT).replaceAll("[\\s\\p{Z}\\p{P}\\p{S}]+", "");
    }

    private static boolean isPointerOrBlank(String value) {
        if (value == null) return true;
        String text = value.strip();
        return text.isEmpty() || POINTER.matcher(text).matches();
    }

    private static boolean startsJson(String text) {
        return !text.isEmpty() && (text.charAt(0) == '{' || text.charAt(0) == '[');
    }

    private static JsonObject parseStrictObject(String text) {
        try {
            JsonElement parsed = JSON.fromJson(text, JsonElement.class);
            return parsed != null && parsed.isJsonObject() ? parsed.getAsJsonObject() : null;
        } catch (RuntimeException error) {
            return null;
        }
    }

    private static String stringField(JsonObject object, String key) {
        var value = object.get(key);
        if (value == null || value.isJsonNull() || !value.isJsonPrimitive() || !value.getAsJsonPrimitive().isString()) {
            return null;
        }
        return value.getAsString();
    }

    private static String trimmedString(JsonElement value) {
        if (value == null || value.isJsonNull() || !value.isJsonPrimitive() || !value.getAsJsonPrimitive().isString()) {
            return "";
        }
        return value.getAsString().trim();
    }

    private static String stripBom(String text) {
        return !text.isEmpty() && text.charAt(0) == '\uFEFF' ? text.substring(1) : text;
    }

    private static boolean isActive(JsonObject project) {
        var status = project.get("status");
        if (status == null || status.isJsonNull()) return true;
        return status.isJsonPrimitive() && status.getAsJsonPrimitive().isString() && "ACTIVE".equals(status.getAsString());
    }

    private static String now() {
        return Instant.now().toString();
    }

    private static BusinessException conflict(String message) {
        return new BusinessException(409, message);
    }

    private static final class Role {
        final String name;
        int lineCount;
        final LinkedHashSet<String> shotIds = new LinkedHashSet<>();

        Role(String name) {
            this.name = name;
        }
    }

    private static final class Extract {
        final LinkedHashMap<String, Role> roles = new LinkedHashMap<>();
        boolean n23Available;
        boolean n24ShotsAvailable;

        Role role(String name) {
            var existing = roles.get(name);
            if (existing != null) return existing;
            if (roles.size() >= MAX_ROLES) return null;
            var created = new Role(name);
            roles.put(name, created);
            return created;
        }
    }
}
