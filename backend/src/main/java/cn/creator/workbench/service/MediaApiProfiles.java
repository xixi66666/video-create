package cn.creator.workbench.service;

import com.google.gson.JsonArray;
import com.google.gson.JsonObject;
import com.google.gson.JsonPrimitive;
import java.util.List;
import java.util.Set;

/** 工作台按 Worker 公布的能力校验批次，供应商参数映射留在 Worker。 */
final class MediaApiProfiles {
    static final String PROVIDER = "MEDIA_API";
    private static final List<String> MODEL_FIELDS = List.of("id", "name", "protocol", "remoteModelId");

    static boolean isApiBatch(JsonObject batch) {
        return batch != null && new JsonPrimitive(PROVIDER).equals(batch.get("generationSource"));
    }

    static boolean isApiJob(JsonObject payload) {
        return isApiBatch(payload.getAsJsonObject("batch"));
    }

    static JsonObject snapshot(JsonObject profile) {
        var result = new JsonObject();
        result.addProperty("provider", PROVIDER);
        for (String key : MODEL_FIELDS) {
            var value = profile.get(key);
            if (value == null || !value.isJsonPrimitive() || !value.getAsJsonPrimitive().isString()
                    || value.getAsString().isBlank() || value.getAsString().length() > 200
                    || (!key.equals("name") && !value.getAsString().matches("[A-Za-z0-9_-]+"))) {
                throw new BusinessException(400, "API 模型档案无效");
            }
            result.add(key, value.deepCopy());
        }
        return result;
    }

    static JsonArray publicProfiles(JsonArray profiles) {
        var result = new JsonArray();
        for (var raw : profiles) {
            var profile = raw.getAsJsonObject();
            var view = snapshot(profile);
            view.remove("provider");
            for (String key : List.of("mediaKind", "maxCount", "supportsSeed", "supportsCancel",
                    "maxPromptChars", "maxReferenceBytes", "referenceRoles", "durationSeconds",
                    "aspectRatios", "maxCentsPerSecond")) {
                if (profile.has(key)) view.add(key, profile.get(key).deepCopy());
            }
            result.add(view);
        }
        return result;
    }

    static JsonObject require(JsonObject readiness, JsonObject batch) {
        var selected = batch.getAsJsonObject("modelSnapshot");
        if (readiness.has("profiles")) {
            for (var raw : readiness.getAsJsonArray("profiles")) {
                var profile = raw.getAsJsonObject();
                if (List.of("id", "protocol", "remoteModelId").stream()
                        .allMatch(key -> selected.get(key).equals(profile.get(key)))) return profile;
            }
        }
        throw new BusinessException(409, "批次的 API 模型不可用，请检查模型配置或新建批次");
    }

    static long validate(JsonObject profile, JsonObject batch, JsonArray references, int count, long ceiling) {
        if (!batch.get("mediaKind").equals(profile.get("mediaKind")) || count > profile.get("maxCount").getAsInt()) {
            throw new BusinessException(400, "所选 API 模型与候选类型或数量不兼容");
        }
        String prompt = batch.get("prompt").getAsString();
        if (prompt.codePointCount(0, prompt.length()) > profile.get("maxPromptChars").getAsInt()) {
            throw new BusinessException(400, "完整提示词超过 API 模型长度上限，请缩短分镜或补充要求");
        }
        if (references.size() > 1 || (!references.isEmpty()
                && !profile.getAsJsonArray("referenceRoles").contains(references.get(0).getAsJsonObject().get("role")))) {
            throw new BusinessException(400, "API 模型至多接受一张支持的参考图");
        }
        var parameters = batch.getAsJsonObject("parameters");
        var duration = parameters.get("durationSeconds");
        var ratio = parameters.get("aspectRatio");
        if (!Set.of("durationSeconds", "aspectRatio").containsAll(parameters.keySet())
                || duration == null || !profile.getAsJsonArray("durationSeconds").contains(duration)) {
            throw new BusinessException(400, "请选择 API 模型支持的视频时长");
        }
        if (references.isEmpty() ? ratio == null || !profile.getAsJsonArray("aspectRatios").contains(ratio) : ratio != null) {
            throw new BusinessException(400, "文生视频须选择画幅，首帧图生视频使用原图比例");
        }
        long estimate = duration.getAsLong() * profile.get("maxCentsPerSecond").getAsLong();
        if (estimate <= 0 || ceiling < estimate) {
            throw new BusinessException(400, "单条费用预留低于模型配置的上限");
        }
        return profile.get("maxReferenceBytes").getAsLong();
    }
}
