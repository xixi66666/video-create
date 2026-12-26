package cn.creator.workbench.service;

import cn.creator.workbench.persistence.MediaRecord;
import com.google.gson.*;
import java.io.IOException;
import java.security.MessageDigest;
import java.util.*;

final class H3ReferenceBuilder {
    private static final int MAX_GUIDES = 9;
    private static final Set<String> ROLES = Set.of("CHARACTER", "STYLE", "GENERAL", "SCENE", "CAMERA");
    private static final int MAX_CAMERA_REFERENCES = 1;
    private static final Set<String> VIEWS = Set.of("front", "side", "fullBody", "expression", "costume");
    private static final Map<String, String> IMAGE_FORMATS = Map.of("image/png", "png", "image/jpeg", "jpg", "image/webp", "webp");
    private static final Map<String, String> AUDIO_FORMATS = Map.of("audio/wav", "wav", "audio/x-wav", "wav", "audio/mpeg", "mp3", "audio/flac", "flac");
    private static final Map<String, String> VIDEO_FORMATS = Map.of("video/mp4", "mp4", "video/webm", "webm");

    static boolean isLocalImageRole(String role) {
        return ROLES.contains(role);
    }

    static final class Plan {
        final JsonArray images = new JsonArray();
        final JsonArray videos = new JsonArray();
        final JsonArray audios = new JsonArray();
        final JsonArray guides = new JsonArray();
    }

    static Plan build(JsonObject state, JsonObject project, JsonObject batch, JsonObject template, long targetFrames,
                      double fps, long targetDurationMs, MediaService media, H3MediaProbe probe, MimoTrackVerifier mimoTracks) {
        var plan = new Plan();
        var workbench = workbench(project);
        var parameters = batch.has("parameters") && batch.get("parameters").isJsonObject() ? batch.getAsJsonObject("parameters") : new JsonObject();

        var imageBinding = template.getAsJsonObject("imageReference");
        var images = array(batch, "references", "参考图");
        int maxImages = imageBinding == null ? 0 : ComfyTemplates.maxReferences(template, "imageReference", 1);
        if (images.size() > maxImages) throw bad(maxImages == 0 ? "此工作流未登记参考图绑定" : "本机模板最多采用 " + maxImages + " 张参考图");
        if (images.size() > 0 && imageBinding == null) throw bad("此工作流未登记参考图绑定");
        int cameraCount = 0;
        for (int i = 0; i < images.size(); i++) {
            var entry = resolveImage(state, workbench, images.get(i), imageBinding, i, media, project);
            if ("CAMERA".equals(entry.get("role").getAsString()) && ++cameraCount > MAX_CAMERA_REFERENCES)
                throw bad("机位参考每批最多 1 张");
            plan.images.add(entry);
        }

        var videoBinding = template.getAsJsonObject("videoReference");
        var videos = array(batch, "videoReferences", "视频参考");
        int maxVideos = videoBinding == null ? 0 : ComfyTemplates.maxReferences(template, "videoReference", 1);
        if (videos.size() > maxVideos) throw bad(maxVideos == 0 ? "此工作流未登记视频参考绑定" : "本机模板最多采用 " + maxVideos + " 个视频参考");
        if (videos.size() > 0 && videoBinding == null) throw bad("此工作流未登记视频参考绑定");
        for (int i = 0; i < videos.size(); i++) {
            plan.videos.add(resolveVideo(workbench, videos.get(i), videoBinding, i, media, probe, true));
        }

        var audioBinding = template.getAsJsonObject("audioReference");
        var audios = array(batch, "audioReferences", "音频参考");
        boolean legacyAudio = parameters.has("dialogueAudioAssetId") && !parameters.get("dialogueAudioAssetId").isJsonNull();
        if (legacyAudio && !audios.isEmpty()) throw bad("台词音轨不能同时使用旧参数和新音频参考");
        if (legacyAudio) {
            String assetId = scalar(parameters.get("dialogueAudioAssetId"), "台词音轨编号");
            var legacy = new JsonObject();
            legacy.addProperty("assetId", assetId);
            audios.add(legacy);
        }
        int maxAudios = audioBinding == null ? 0 : ComfyTemplates.maxReferences(template, "audioReference", 1);
        if (audios.size() > maxAudios) throw bad(maxAudios == 0 ? "此工作流未登记音频参考绑定" : "本机模板最多采用 " + maxAudios + " 个音频参考");
        if (audios.size() > 0 && audioBinding == null) throw bad("此工作流未登记音频参考绑定");
        for (int i = 0; i < audios.size(); i++) {
            plan.audios.add(resolveAudio(state, project, audios.get(i), audioBinding, i, media, mimoTracks));
        }

        var guideBinding = template.getAsJsonObject("guideBinding");
        var guides = array(batch, "guides", "时间引导");
        if (guides.size() > MAX_GUIDES) throw bad("时间引导最多 9 项");
        if (guides.size() > 0 && guideBinding == null) throw bad("此工作流未登记时间引导绑定");
        Set<Integer> visualFrames = new HashSet<>();
        List<double[]> audioIntervals = new ArrayList<>();
        for (int i = 0; i < guides.size(); i++) {
            var raw = guides.get(i);
            if (!raw.isJsonObject()) throw bad("时间引导项格式无效");
            var item = raw.getAsJsonObject();
            String kind = requiredString(item.get("kind"), "引导类型");
            int frameIndex = nonNegativeInt(item.get("frameIndex"), "引导帧号");
            switch (kind) {
                case "IMAGE" -> {
                    int frames = 1;
                    requireFrameRange(frameIndex, frames, targetFrames, visualFrames);
                    plan.guides.add(resolveImageGuide(workbench, item, guideBinding, frameIndex, targetFrames, media));
                }
                case "TAIL" -> {
                    int clipFrames = tailFrames(guideBinding, item.get("clipFrames"));
                    requireFrameRange(frameIndex, clipFrames, targetFrames, visualFrames);
                    plan.guides.add(resolveTailGuide(workbench, item, guideBinding, frameIndex, clipFrames, targetFrames, media, probe));
                }
                case "AUDIO" -> {
                    if (frameIndex >= targetFrames) throw bad("音频引导帧超出当前视频帧数");
                    var guide = resolveAudioGuide(state, project, item, frameIndex, media, probe, mimoTracks);
                    long durationMs = guide.get("durationMs").getAsLong();
                    double startMs = frameIndex * 1000.0 / fps;
                    double endMs = startMs + durationMs;
                    double tierMs = targetFrames * 1000.0 / fps;
                    double desiredMs = targetDurationMs > 0 ? targetDurationMs : tierMs;
                    if (endMs > tierMs + 0.5) throw bad("音频引导结束于 " + Math.round(endMs) + "ms，超出所选视频档位时长 " + Math.round(tierMs) + "ms");
                    if (endMs > desiredMs + 0.5) throw bad("音频引导结束于 " + Math.round(endMs) + "ms，超出已选目标时长 " + Math.round(desiredMs) + "ms");
                    for (var other : audioIntervals) {
                        if (startMs < other[1] - 0.5 && other[0] < endMs - 0.5) throw bad("多个音频引导的实际时间区间不能重叠");
                    }
                    audioIntervals.add(new double[]{startMs, endMs});
                    plan.guides.add(guide);
                }
                default -> throw bad("时间引导类型无效");
            }
        }
        return plan;
    }

    private static JsonObject resolveImage(JsonObject state, JsonObject workbench, JsonElement raw, JsonObject binding, int slot, MediaService media, JsonObject project) {
        if (!raw.isJsonObject()) throw bad("参考图格式无效");
        var item = raw.getAsJsonObject();
        String role = requiredString(item.get("role"), "参考图用途");
        if (!ROLES.contains(role)) throw bad("当前本机模板只做参考图条件生成，请选人物、风格、一般、场景或机位参考");
        String candidateId = requiredString(item.get("candidateId"), "参考图候选");
        var candidate = candidate(workbench, candidateId);
        if (!"IMAGE".equals(requiredString(candidate.get("mediaKind"), "候选类型"))) throw bad("请选择图片候选作为参考图");
        if ("REJECTED".equals(requiredString(candidate.get("status"), "候选状态"))) throw bad("参考图候选已淘汰，请新建批次");
        var record = verifiedCandidateFile(candidate, item, media, IMAGE_FORMATS, "参考图");
        String sha = record.getSha256();
        String ext = IMAGE_FORMATS.get(record.getMediaType());
        var entry = baseReference("IMAGE", "candidateId", candidateId, candidate.get("fileRef").getAsString(), sha, ext, binding, slot, "<Picture " + (slot + 1) + ">");
        entry.addProperty("role", role);
        boolean hasCharacter = present(item, "characterId");
        boolean hasView = present(item, "view");
        boolean hasSnapshot = present(item, "characterSnapshot");
        if (hasCharacter != hasView) throw bad("角色引用必须同时提供角色编号和视图");
        if (hasSnapshot && !hasCharacter) throw bad("角色快照只能随角色视图引用");
        if (hasCharacter) {
            if (!"CHARACTER".equals(role)) throw bad("只有人物用途才能选用角色视图");
            String characterId = requiredString(item.get("characterId"), "角色编号");
            String view = requiredString(item.get("view"), "角色视图");
            requireCharacterSnapshot(project, characterId, view, candidateId, item.get("characterSnapshot"));
            var snapshot = characterSnapshot(project, characterId, view, candidateId);
            var character = findCharacter(project, characterId);
                            CharacterProfileService.requireProfileReference(state, workbench, project.get("id").getAsString(), character, view, candidate, null, "");
            entry.addProperty("characterId", characterId);
            entry.addProperty("view", view);
            entry.add("characterSnapshot", snapshot.deepCopy());
        } else if (candidate.has("profileOrigin") && !candidate.get("profileOrigin").isJsonNull()) {
            throw bad("来自角色档案的候选须通过角色库视图引用，不能直接使用候选编号");
        }
        return entry;
    }

    private static JsonObject resolveVideo(JsonObject workbench, JsonElement raw, JsonObject binding, int slot,
                                           MediaService media, H3MediaProbe probe, boolean ordinaryReference) {
        if (!raw.isJsonObject()) throw bad("视频参考格式无效");
        var item = raw.getAsJsonObject();
        String candidateId = requiredString(item.get("candidateId"), "视频参考候选");
        var candidate = candidate(workbench, candidateId);
        if (!"VIDEO".equals(requiredString(candidate.get("mediaKind"), "候选类型"))) throw bad("请选择视频候选");
        if ("REJECTED".equals(requiredString(candidate.get("status"), "候选状态"))) throw bad("视频参考候选已淘汰，请新建批次");
        var record = candidateRecord(candidate, item, media, "视频参考");
        if (!VIDEO_FORMATS.containsKey(record.getMediaType())) throw bad("视频参考只支持 MP4 或 WebM");
        byte[] bytes = readVerified(media, record);
        var info = probe.inspectVideo(bytes, record.getMediaType());
        if (Math.abs(info.fps() - 24.0) > 0.01) throw bad("视频参考必须为 24fps");
        if (ordinaryReference && (info.durationMs() < 2000 || info.durationMs() > 15000)) throw bad("普通视频参考时长须为 2–15 秒");
        if (info.frameCount() <= 0) throw bad("视频参考缺少可验证的帧数");
        var entry = baseReference("VIDEO", "candidateId", candidateId, candidate.get("fileRef").getAsString(), record.getSha256(), VIDEO_FORMATS.get(record.getMediaType()), binding, slot, "<Video " + (slot + 1) + ">");
        entry.addProperty("durationMs", info.durationMs());
        entry.addProperty("frameCount", info.frameCount());
        entry.addProperty("fps", info.fps());
        return entry;
    }

    private static JsonObject resolveAudio(JsonObject state, JsonObject project, JsonElement raw, JsonObject binding, int slot,
                                           MediaService media, MimoTrackVerifier mimoTracks) {
        if (!raw.isJsonObject()) throw bad("音频参考格式无效");
        var item = raw.getAsJsonObject();
        String assetId = requiredString(item.get("assetId"), "音频素材编号");
        var asset = audioAsset(state, project, assetId);
        var record = audioRecord(asset, item, media);
        if (usesMimo(asset)) mimoTracks.requireCurrent(project, asset, record.getSha256());
        var entry = baseReference("AUDIO", "assetId", assetId, asset.get("fileRef").getAsString(), record.getSha256(), AUDIO_FORMATS.get(record.getMediaType()), binding, slot, "<Audio " + (slot + 1) + ">");
        return entry;
    }

    private static JsonObject resolveImageGuide(JsonObject workbench, JsonObject item, JsonObject guideBinding, int frameIndex, long targetFrames, MediaService media) {
        String candidateId = requiredString(item.get("candidateId"), "引导图片候选");
        var candidate = candidate(workbench, candidateId);
        if (!"IMAGE".equals(requiredString(candidate.get("mediaKind"), "候选类型"))) throw bad("图片引导须选择图片候选");
        if ("REJECTED".equals(requiredString(candidate.get("status"), "候选状态"))) throw bad("引导图片候选已淘汰，请新建批次");
        if (candidate.has("profileOrigin") && !candidate.get("profileOrigin").isJsonNull()) throw bad("来自角色档案的候选须通过角色库视图引用，不能直接作为图片引导");
        var record = verifiedCandidateFile(candidate, item, media, IMAGE_FORMATS, "引导图片");
        var guide = new JsonObject();
        guide.addProperty("kind", "IMAGE");
        guide.addProperty("candidateId", candidateId);
        guide.addProperty("frameIndex", frameIndex);
        guide.addProperty("fileId", fileId(candidate.get("fileRef").getAsString()));
        guide.addProperty("sha256", record.getSha256());
        guide.addProperty("filename", "creator-ref-" + record.getSha256() + "." + IMAGE_FORMATS.get(record.getMediaType()));
        guide.addProperty("mediaType", record.getMediaType());
        return guide;
    }

    private static JsonObject resolveTailGuide(JsonObject workbench, JsonObject item, JsonObject guideBinding, int frameIndex, int clipFrames,
                                               long targetFrames, MediaService media, H3MediaProbe probe) {
        String candidateId = requiredString(item.get("candidateId"), "尾部引导视频候选");
        var candidate = candidate(workbench, candidateId);
        if (!"VIDEO".equals(requiredString(candidate.get("mediaKind"), "候选类型"))) throw bad("尾部引导须选择视频候选");
        if ("REJECTED".equals(requiredString(candidate.get("status"), "候选状态"))) throw bad("尾部引导视频候选已淘汰，请新建批次");
        var record = candidateRecord(candidate, item, media, "尾部引导视频");
        if (!VIDEO_FORMATS.containsKey(record.getMediaType())) throw bad("视频引导只支持 MP4 或 WebM");
        byte[] bytes = readVerified(media, record);
        var info = probe.inspectVideo(bytes, record.getMediaType());
        if (Math.abs(info.fps() - 24.0) > 0.01) throw bad("尾部引导视频必须为 24fps");
        if (info.durationMs() <= 0 || info.durationMs() > 15000) throw bad("尾部引导视频时长不得超过 15 秒");
        if (info.frameCount() < clipFrames) throw bad("视频候选末尾不足 " + clipFrames + " 帧");
        var guide = new JsonObject();
        guide.addProperty("kind", "TAIL");
        guide.addProperty("candidateId", candidateId);
        guide.addProperty("frameIndex", frameIndex);
        guide.addProperty("clipFrames", clipFrames);
        guide.addProperty("frameCount", info.frameCount());
        guide.addProperty("durationMs", info.durationMs());
        guide.addProperty("fileId", fileId(candidate.get("fileRef").getAsString()));
        guide.addProperty("sha256", record.getSha256());
        guide.addProperty("filename", "creator-ref-" + record.getSha256() + "." + VIDEO_FORMATS.get(record.getMediaType()));
        guide.addProperty("mediaType", record.getMediaType());
        return guide;
    }

    private static JsonObject resolveAudioGuide(JsonObject state, JsonObject project, JsonObject item, int frameIndex,
                                                MediaService media, H3MediaProbe probe, MimoTrackVerifier mimoTracks) {
        String assetId = requiredString(item.get("assetId"), "引导音频素材编号");
        var asset = audioAsset(state, project, assetId);
        var record = audioRecord(asset, item, media);
        mimoTracks.requireCurrent(project, asset, record.getSha256());
        byte[] bytes = readVerified(media, record);
        var info = probe.inspectAudio(bytes, record.getMediaType());
        if (info.durationMs() <= 0) throw bad("音频引导缺少可验证的时长");
        var guide = new JsonObject();
        guide.addProperty("kind", "AUDIO");
        guide.addProperty("assetId", assetId);
        guide.addProperty("frameIndex", frameIndex);
        guide.addProperty("durationMs", info.durationMs());
        guide.addProperty("fileId", fileId(asset.get("fileRef").getAsString()));
        guide.addProperty("sha256", record.getSha256());
        guide.addProperty("filename", "creator-ref-" + record.getSha256() + "." + AUDIO_FORMATS.get(record.getMediaType()));
        guide.addProperty("mediaType", record.getMediaType());
        return guide;
    }

    private static JsonObject baseReference(String kind, String idKey, String id, String fileRef, String sha, String extension, JsonObject binding, int slot, String tag) {
        var entry = new JsonObject();
        entry.addProperty("kind", kind);
        entry.addProperty(idKey, id);
        entry.addProperty("fileId", fileId(fileRef));
        entry.addProperty("sha256", sha);
        entry.addProperty("filename", "creator-ref-" + sha + "." + extension);
        entry.addProperty("slot", slot);
        var copied = binding.deepCopy();
        copied.addProperty("slot", slot);
        copied.addProperty("inputName", ComfyTemplates.slotInputName(binding, slot));
        copied.addProperty("tag", tag);
        entry.add("binding", copied);
        return entry;
    }

    private static void requireCharacterSnapshot(JsonObject project, String characterId, String view, String candidateId, JsonElement expected) {
        var current = characterIdentitySnapshot(project, characterId);
        boolean matches = expected != null && expected.isJsonObject();
        if (matches) {
            var value = expected.getAsJsonObject();
            matches = current.get("id").getAsString().equals(stringOrEmpty(value.get("id")).trim())
                    && current.get("name").getAsString().equals(stringOrEmpty(value.get("name")).trim())
                    && current.get("description").getAsString().equals(stringOrEmpty(value.get("description")).trim())
                    && value.has("revision") && value.get("revision").isJsonPrimitive() && value.get("revision").getAsJsonPrimitive().isNumber()
                    && current.get("revision").getAsLong() == value.get("revision").getAsLong();
            if (matches) {
                String currentProfileId = current.has("profileId") ? current.get("profileId").getAsString() : "";
                String expectedProfileId = value.has("profileId") && value.get("profileId").isJsonPrimitive() && value.get("profileId").getAsJsonPrimitive().isString()
                        ? value.get("profileId").getAsString().trim() : "";
                if (!currentProfileId.equals(expectedProfileId)) matches = false;
                else if (!currentProfileId.isEmpty()) {
                    matches = value.has("profileRevision") && value.get("profileRevision").isJsonPrimitive() && value.get("profileRevision").getAsJsonPrimitive().isNumber();
                    if (matches) {
                        try {
                            matches = current.get("profileRevision").getAsLong() == value.get("profileRevision").getAsBigDecimal().longValueExact();
                        } catch (ArithmeticException | NumberFormatException error) {
                            matches = false;
                        }
                    }
                }
            }
        }
        if (!matches) throw new BusinessException(409, "角色引用快照已失效，请新建批次");
        requireCharacterView(project, characterId, view, candidateId);
    }

    static void revalidate(JsonObject state, JsonObject project, JsonObject payload, MediaService media, MimoTrackVerifier mimoTracks) {
        var workbench = workbench(project);
        long targetFrames = payload.has("targetFrames") ? payload.get("targetFrames").getAsLong() : -1;
        double fps = payload.has("fps") && payload.get("fps").isJsonPrimitive() ? payload.get("fps").getAsDouble() : 24.0;
        long targetDurationMs = payload.has("targetDurationMs")
                ? payload.get("targetDurationMs").getAsLong()
                : (targetFrames >= 0 ? Math.round(targetFrames * 1000.0 / fps) : 0);
        Set<Integer> visualFrames = new HashSet<>();
        List<double[]> audioIntervals = new ArrayList<>();
        int cameraCount = 0;
        for (String key : List.of("references", "videoReferences", "audioReferences")) {
            if (!payload.has(key) || !payload.get(key).isJsonArray()) continue;
            for (var raw : payload.getAsJsonArray(key)) {
                if (!raw.isJsonObject()) throw new BusinessException(409, "参考素材快照无效，请重新创建批次");
                var item = raw.getAsJsonObject();
                if (!item.has("kind")) continue;
                String kind = requiredString(item.get("kind"), "参考类型");
                switch (kind) {
                    case "IMAGE" -> {
                        String candidateId = requiredString(item.get("candidateId"), "参考图候选");
                        var roleValue = item.get("role");
                        if (roleValue == null || !roleValue.isJsonPrimitive() || !roleValue.getAsJsonPrimitive().isString())
                            throw new BusinessException(409, "参考图用途无效，请重新创建批次");
                        String role = roleValue.getAsString().trim();
                        if (!ROLES.contains(role)) throw new BusinessException(409, "参考图用途无效，请重新创建批次");
                        boolean hasCharacter = present(item, "characterId");
                        boolean hasView = present(item, "view");
                        boolean hasSnapshot = present(item, "characterSnapshot");
                        if (hasCharacter != hasView || (hasSnapshot && !hasCharacter))
                            throw new BusinessException(409, "角色引用快照无效，请重新创建批次");
                        if ((hasCharacter || hasView || hasSnapshot) && !"CHARACTER".equals(role))
                            throw new BusinessException(409, "只有人物用途才能使用角色视图，请重新创建批次");
                        if ("CAMERA".equals(role) && ++cameraCount > MAX_CAMERA_REFERENCES)
                            throw new BusinessException(409, "机位参考每批最多 1 张，请重新创建批次");
                        var candidate = candidate(workbench, candidateId);
                        if (!"IMAGE".equals(requiredString(candidate.get("mediaKind"), "候选类型"))) throw new BusinessException(409, "参考图候选类型已变化");
                        if ("REJECTED".equals(requiredString(candidate.get("status"), "候选状态"))) throw new BusinessException(409, "参考图候选已淘汰，请重新创建批次");
                        requireCurrentCandidate(candidate, item, media, IMAGE_FORMATS, "参考图");
                        boolean candidateHasOrigin = candidate.has("profileOrigin") && !candidate.get("profileOrigin").isJsonNull();
                        if (!hasCharacter && candidateHasOrigin) throw new BusinessException(409, "来自角色档案的候选须通过角色库视图引用，不能直接使用候选编号");
                        if (hasCharacter) {
                            String characterId = requiredString(item.get("characterId"), "角色编号");
                            String view = requiredString(item.get("view"), "角色视图");
                            requireCharacterSnapshot(project, characterId, view, candidateId, item.get("characterSnapshot"));
                            var character = findCharacter(project, characterId);
            CharacterProfileService.requireProfileReference(state, workbench, project.get("id").getAsString(), character, view, candidate, null, "");
                        }
                    }
                    case "VIDEO" -> {
                        String candidateId = requiredString(item.get("candidateId"), "视频参考候选");
                        var candidate = candidate(workbench, candidateId);
                        if (!"VIDEO".equals(requiredString(candidate.get("mediaKind"), "候选类型"))) throw new BusinessException(409, "视频参考候选类型已变化");
                        if ("REJECTED".equals(requiredString(candidate.get("status"), "候选状态"))) throw new BusinessException(409, "视频参考候选已淘汰，请重新创建批次");
                        if (candidate.has("profileOrigin") && !candidate.get("profileOrigin").isJsonNull()) throw new BusinessException(409, "来自角色档案的候选须通过角色库视图引用");
                        requireCurrentCandidate(candidate, item, media, VIDEO_FORMATS, "视频参考");
                    }
                    case "AUDIO" -> {
                        String assetId = requiredString(item.get("assetId"), "音频素材编号");
                        var asset = audioAsset(state, project, assetId);
                        revalidateAudio(asset, item, media);
                        if (usesMimo(asset)) mimoTracks.requireCurrent(project, asset, item.get("sha256").getAsString());
                    }
                    default -> throw new BusinessException(409, "参考素材类型无效，请重新创建批次");
                }
            }
        }
        if (payload.has("guides") && payload.get("guides").isJsonArray()) for (var raw : payload.getAsJsonArray("guides")) {
            if (!raw.isJsonObject()) throw new BusinessException(409, "时间引导快照无效");
            var item = raw.getAsJsonObject();
            String kind = requiredString(item.get("kind"), "引导类型");
            int frameIndex = nonNegativeInt(item.get("frameIndex"), "引导帧号");
            switch (kind) {
                case "IMAGE" -> {
                    if (targetFrames >= 0) requireFrameRange(frameIndex, 1, targetFrames, visualFrames);
                    String candidateId = requiredString(item.get("candidateId"), "引导图片候选");
                    var candidate = candidate(workbench, candidateId);
                    if (!"IMAGE".equals(requiredString(candidate.get("mediaKind"), "候选类型"))) throw new BusinessException(409, "引导图片候选类型已变化");
                    if ("REJECTED".equals(requiredString(candidate.get("status"), "候选状态"))) throw new BusinessException(409, "引导图片候选已淘汰");
                    if (candidate.has("profileOrigin") && !candidate.get("profileOrigin").isJsonNull()) throw new BusinessException(409, "来自角色档案的候选须通过角色库视图引用，不能直接作为图片引导");
                    requireCurrentCandidate(candidate, item, media, IMAGE_FORMATS, "引导图片");
                }
                case "TAIL" -> {
                    int clipFrames = tailFrames(null, item.get("clipFrames"));
                    if (targetFrames >= 0) requireFrameRange(frameIndex, clipFrames, targetFrames, visualFrames);
                    String candidateId = requiredString(item.get("candidateId"), "尾部引导视频候选");
                    var candidate = candidate(workbench, candidateId);
                    if (!"VIDEO".equals(requiredString(candidate.get("mediaKind"), "候选类型"))) throw new BusinessException(409, "尾部引导视频候选类型已变化");
                    if ("REJECTED".equals(requiredString(candidate.get("status"), "候选状态"))) throw new BusinessException(409, "尾部引导视频候选已淘汰");
                    if (candidate.has("profileOrigin") && !candidate.get("profileOrigin").isJsonNull()) throw new BusinessException(409, "来自角色档案的候选须通过角色库视图引用");
                    requireCurrentCandidate(candidate, item, media, VIDEO_FORMATS, "尾部引导视频");
                    if (!item.has("frameCount") || item.get("frameCount").getAsInt() < clipFrames) throw new BusinessException(409, "视频尾部引导帧数无效");
                    if (item.has("durationMs") && item.get("durationMs").getAsLong() > 15000) throw new BusinessException(409, "尾部引导视频时长超过 15 秒");
                }
                case "AUDIO" -> {
                    if (targetFrames >= 0 && frameIndex >= targetFrames) throw new BusinessException(409, "音频引导帧超出当前视频帧数");
                    String assetId = requiredString(item.get("assetId"), "引导音频素材编号");
                    var asset = audioAsset(state, project, assetId);
                    revalidateAudio(asset, item, media);
                    mimoTracks.requireCurrent(project, asset, item.get("sha256").getAsString());
                    if (!item.has("durationMs") || !item.get("durationMs").isJsonPrimitive() || !item.get("durationMs").getAsJsonPrimitive().isNumber())
                        throw new BusinessException(409, "音频引导时长无效");
                    long durationMs = item.get("durationMs").getAsLong();
                    if (durationMs <= 0) throw new BusinessException(409, "音频引导时长无效");
                    double startMs = frameIndex * 1000.0 / fps;
                    double endMs = startMs + durationMs;
                    if (targetFrames >= 0) {
                        double tierMs = targetFrames * 1000.0 / fps;
                        double desiredMs = targetDurationMs > 0 ? targetDurationMs : tierMs;
                        if (endMs > tierMs + 0.5) throw new BusinessException(409, "音频引导超出所选视频档位时长");
                        if (endMs > desiredMs + 0.5) throw new BusinessException(409, "音频引导超出已选目标时长");
                    }
                    for (var other : audioIntervals) {
                        if (startMs < other[1] - 0.5 && other[0] < endMs - 0.5) throw new BusinessException(409, "多个音频引导的实际时间区间不能重叠");
                    }
                    audioIntervals.add(new double[]{startMs, endMs});
                }
                default -> throw new BusinessException(409, "时间引导类型无效");
            }
        }
    }

    private static void requireCurrentCandidate(JsonObject candidate, JsonObject item, MediaService media,
                                                 Map<String, String> formats, String label) {
        String fileRef = requiredString(candidate.get("fileRef"), label + "原件引用");
        String candidateSha = requiredString(candidate.get("sha256"), label + "校验值");
        String frozenSha = requiredString(item.get("sha256"), label + "校验值");
        if (!fileId(fileRef).equals(stringOrEmpty(item.get("fileId"))) || !candidateSha.equals(frozenSha))
            throw new BusinessException(409, label + "已变化，请重新创建批次");
        var record = mediaFile(fileRef, media, label);
        if (!formats.containsKey(record.getMediaType()) || !record.getSha256().equals(frozenSha))
            throw new BusinessException(409, label + "原件已变化，请重新创建批次");
        media.verify(record);
    }

    private static void revalidateAudio(JsonObject asset, JsonObject item, MediaService media) {
        String fileRef = requiredString(asset.get("fileRef"), "音频参考原件引用");
        String frozenSha = requiredString(item.get("sha256"), "音频参考校验值");
        if (!fileId(fileRef).equals(stringOrEmpty(item.get("fileId"))))
            throw new BusinessException(409, "音频参考已变化，请重新创建批次");
        var record = mediaFile(fileRef, media, "音频参考");
        if (!AUDIO_FORMATS.containsKey(record.getMediaType()) || !record.getSha256().equals(frozenSha))
            throw new BusinessException(409, "音频参考原件已变化，请重新创建批次");
        if (asset.has("type") && !"null".equals(asset.get("type").toString())) {
            String type = requiredString(asset.get("type"), "音频参考类型");
            if (!AUDIO_FORMATS.containsKey(type) || !type.equals(record.getMediaType())) throw new BusinessException(409, "音频参考类型已变化");
        }
        if (asset.has("sha256") && !"null".equals(asset.get("sha256").toString())) {
            if (!record.getSha256().equals(requiredString(asset.get("sha256"), "音频参考校验值")))
                throw new BusinessException(409, "音频参考原件已变化，请重新创建批次");
        }
    }

    private static JsonObject findCharacter(JsonObject project, String characterId) {
        var workbench = project.has("visualWorkbench") && project.get("visualWorkbench").isJsonObject() ? project.getAsJsonObject("visualWorkbench") : null;
        if (workbench != null && workbench.has("characters") && workbench.get("characters").isJsonArray()) {
            for (var raw : workbench.getAsJsonArray("characters")) {
                if (raw.isJsonObject() && characterId.equals(stringOrEmpty(raw.getAsJsonObject().get("id")).trim())) {
                    return raw.getAsJsonObject();
                }
            }
        }
        throw bad("角色库中找不到所选角色");
    }

    private static void requireCharacterView(JsonObject project, String characterId, String view, String candidateId) {
        var character = findCharacter(project, characterId);
        if (!VIEWS.contains(view)) throw bad("角色视图无效");
        var views = character.has("views") && character.get("views").isJsonObject() ? character.getAsJsonObject("views") : new JsonObject();
        if (!candidateId.equals(stringOrEmpty(views.get(view)))) throw bad("角色视图与所选图片不一致，请重新选择");
    }

    private static JsonObject characterSnapshot(JsonObject project, String characterId, String view, String candidateId) {
        requireCharacterView(project, characterId, view, candidateId);
        return characterIdentitySnapshot(project, characterId);
    }

    private static JsonObject characterIdentitySnapshot(JsonObject project, String characterId) {
        var character = findCharacter(project, characterId);
        var snapshot = new JsonObject();
        snapshot.addProperty("id", characterId.trim());
        snapshot.addProperty("name", stringOrEmpty(character.get("name")).trim());
        snapshot.addProperty("description", stringOrEmpty(character.get("description")).trim());
        snapshot.add("revision", character.has("revision") ? character.get("revision").deepCopy() : new JsonPrimitive(0));
        if (character.has("profileId") && !character.get("profileId").isJsonNull()) {
            String profileId = stringOrEmpty(character.get("profileId")).trim();
            if (!profileId.matches("[A-Za-z0-9_-]{1,100}")) throw bad("角色档案来源数据异常");
            var profileRevisionValue = character.get("profileRevision");
            if (profileRevisionValue == null || !profileRevisionValue.isJsonPrimitive() || !profileRevisionValue.getAsJsonPrimitive().isNumber()) throw bad("角色档案版本数据异常");
            long profileRevision;
            try {
                profileRevision = profileRevisionValue.getAsBigDecimal().longValueExact();
            } catch (ArithmeticException | NumberFormatException error) {
                throw bad("角色档案版本数据异常");
            }
            if (profileRevision < 1 || profileRevision > 1_000_000_000L) throw bad("角色档案版本数据异常");
            snapshot.addProperty("profileId", profileId);
            snapshot.addProperty("profileRevision", profileRevision);
        }
        return snapshot;
    }

    private static JsonObject candidate(JsonObject workbench, String id) {
        var candidates = workbench.has("candidates") && workbench.get("candidates").isJsonArray() ? workbench.getAsJsonArray("candidates") : new JsonArray();
        for (var raw : candidates) {
            if (raw.isJsonObject() && id.equals(stringOrEmpty(raw.getAsJsonObject().get("id")))) return raw.getAsJsonObject();
        }
        throw bad("找不到对应的画面候选");
    }

    private static JsonObject audioAsset(JsonObject state, JsonObject project, String assetId) {
        if (state.has("assets") && state.get("assets").isJsonArray()) {
            for (var raw : state.getAsJsonArray("assets")) {
                if (!raw.isJsonObject()) continue;
                var asset = raw.getAsJsonObject();
                if (assetId.equals(stringOrEmpty(asset.get("id"))) && project.get("id").equals(asset.get("projectId"))) return asset;
            }
        }
        throw bad("音频参考必须是本作品已入库的音轨");
    }

    private static MediaRecord verifiedCandidateFile(JsonObject candidate, JsonObject frozen, MediaService media, Map<String, String> formats, String label) {
        String fileRef = requiredString(candidate.get("fileRef"), label + "原件引用");
        String sha = requiredString(candidate.get("sha256"), label + "校验值");
        checkFrozen(frozen, fileRef, sha);
        var record = mediaFile(fileRef, media, label);
        if (!formats.containsKey(record.getMediaType())) throw bad(label + "类型不支持");
        if (!record.getSha256().equals(sha)) throw bad(label + "类型不支持或原件已变化");
        media.verify(record);
        return record;
    }

    private static MediaRecord candidateRecord(JsonObject candidate, JsonObject frozen, MediaService media, String label) {
        String fileRef = requiredString(candidate.get("fileRef"), label + "原件引用");
        String sha = requiredString(candidate.get("sha256"), label + "校验值");
        checkFrozen(frozen, fileRef, sha);
        var record = mediaFile(fileRef, media, label);
        if (!record.getSha256().equals(sha)) throw bad(label + "原件已变化");
        return record;
    }

    private static MediaRecord audioRecord(JsonObject asset, JsonObject frozen, MediaService media) {
        String fileRef = requiredString(asset.get("fileRef"), "音频参考原件引用");
        var record = mediaFile(fileRef, media, "音频参考");
        if (!AUDIO_FORMATS.containsKey(record.getMediaType())) throw bad("音频参考类型不支持");
        if (asset.has("type") && !"null".equals(asset.get("type").toString())) {
            String type = requiredString(asset.get("type"), "音频参考类型");
            if (!AUDIO_FORMATS.containsKey(type) || !type.equals(record.getMediaType())) throw bad("音频参考类型不支持或原件已变化");
        }
        if (asset.has("sha256") && !"null".equals(asset.get("sha256").toString())) {
            if (!record.getSha256().equals(requiredString(asset.get("sha256"), "音频参考校验值"))) throw bad("音频参考原件已变化");
        }
        checkFrozen(frozen, fileRef, record.getSha256());
        media.verify(record);
        return record;
    }

    private static void checkFrozen(JsonObject frozen, String fileRef, String sha) {
        if (frozen.has("fileRef") && !fileRef.equals(stringOrEmpty(frozen.get("fileRef"))))
            throw new BusinessException(409, "参考素材已变化，请新建批次");
        if (frozen.has("sha256") && !sha.equals(stringOrEmpty(frozen.get("sha256"))))
            throw new BusinessException(409, "参考素材已变化，请新建批次");
    }

    private static MediaRecord mediaFile(String fileRef, MediaService media, String label) {
        if (!fileRef.matches("/api/v1/files/[a-zA-Z0-9_-]{1,64}")) throw bad(label + "原件引用无效");
        String id = fileId(fileRef);
        var record = media.find(id);
        if (record == null) throw bad(label + "原件不存在");
        return record;
    }

    private static String fileId(String fileRef) {
        return fileRef.substring(fileRef.lastIndexOf('/') + 1);
    }

    private static byte[] readVerified(MediaService media, MediaRecord record) {
        if (record.getByteSize() > 50L * 1024 * 1024) throw new BusinessException(413, "参考素材超过 50MB 素材上限");
        try (var input = media.resource(record).getInputStream()) {
            byte[] bytes = input.readNBytes(50 * 1024 * 1024 + 1);
            if (bytes.length > 50 * 1024 * 1024) throw new BusinessException(413, "参考素材超过 50MB 素材上限");
            String sha = HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(bytes));
            if (bytes.length != record.getByteSize() || !sha.equals(record.getSha256())) throw new BusinessException(409, "参考素材原件已变化");
            return bytes;
        } catch (IOException e) {
            throw new BusinessException(404, "素材原件无法读取，请重新上传");
        } catch (java.security.NoSuchAlgorithmException e) {
            throw new IllegalStateException(e);
        }
    }

    private static int tailFrames(JsonObject guideBinding, JsonElement value) {
        if (value == null || !value.isJsonPrimitive() || !value.getAsJsonPrimitive().isNumber()) throw bad("视频尾部引导帧数须为 5、22 或 39");
        long frames;
        try { frames = value.getAsBigDecimal().longValueExact(); } catch (ArithmeticException e) { throw bad("视频尾部引导帧数须为 5、22 或 39"); }
        Set<Integer> allowed = new HashSet<>(List.of(5, 22, 39));
        if (guideBinding != null && guideBinding.has("tailFrames") && guideBinding.get("tailFrames").isJsonArray()) {
            allowed.clear();
            for (var raw : guideBinding.getAsJsonArray("tailFrames")) allowed.add(raw.getAsInt());
        }
        if (!allowed.contains((int) frames)) throw bad("视频尾部引导帧数须为 5、22 或 39");
        return (int) frames;
    }

    private static int nonNegativeInt(JsonElement value, String label) {
        if (value == null || !value.isJsonPrimitive() || !value.getAsJsonPrimitive().isNumber()) throw bad(label + "须为非负整数");
        try {
            long result = value.getAsBigDecimal().longValueExact();
            if (result < 0 || result > 86400) throw bad(label + "须为非负整数");
            return (int) result;
        } catch (ArithmeticException e) {
            throw bad(label + "须为非负整数");
        }
    }

    private static void requireFrameRange(int start, int length, long targetFrames, Set<Integer> occupied) {
        if (start < 0 || length < 1 || start + length > targetFrames) throw bad("引导帧超出当前视频帧数");
        for (int frame = start; frame < start + length; frame++) {
            if (!occupied.add(frame)) throw bad("同一轨同一帧不能重复设置引导");
        }
    }

    private static JsonArray array(JsonObject parent, String key, String label) {
        if (!parent.has(key) || parent.get(key).isJsonNull()) return new JsonArray();
        if (!parent.get(key).isJsonArray()) throw bad(label + "须为数组");
        return parent.getAsJsonArray(key).deepCopy();
    }

    private static JsonObject workbench(JsonObject project) {
        if (!project.has("visualWorkbench") || !project.get("visualWorkbench").isJsonObject()) throw bad("请先建立制作需求与候选批次");
        return project.getAsJsonObject("visualWorkbench");
    }

    private static String requiredString(JsonElement value, String label) {
        if (value == null || !value.isJsonPrimitive() || !value.getAsJsonPrimitive().isString()) throw bad(label + "格式无效");
        String result = value.getAsString().trim();
        if (result.isEmpty() || result.length() > ((label.contains("校验") || label.contains("引用")) ? 200 : 100)) throw bad(label + "不能为空");
        return result;
    }

    private static String scalar(JsonElement value, String label) {
        if (value == null || !value.isJsonPrimitive() || !value.getAsJsonPrimitive().isString()) throw bad(label + "格式无效");
        String result = value.getAsString().trim();
        if (result.isEmpty() || result.length() > 100) throw bad(label + "不能为空");
        return result;
    }

    private static String stringOrEmpty(JsonElement value) {
        return value != null && value.isJsonPrimitive() ? value.getAsString() : "";
    }

    private static boolean present(JsonObject item, String key) {
        return item.has(key) && !item.get(key).isJsonNull();
    }

    private static boolean usesMimo(JsonObject asset) {
        return asset.has("source") && asset.get("source").isJsonPrimitive() && asset.get("source").getAsString().startsWith("MiMo 配音");
    }

    private static BusinessException bad(String message) {
        return new BusinessException(400, message);
    }
}
