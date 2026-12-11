package cn.creator.workbench.service;

import com.google.gson.JsonArray;
import com.google.gson.JsonObject;
import com.google.gson.JsonPrimitive;
import java.util.List;
import java.util.Set;

/** 工作台与 Worker 的模型能力校验；供应商参数映射留在 Worker。 */
final class MediaApiProfiles {
    static final String PROVIDER = "MEDIA_API";
    static final String LTX_PROVIDER = "SELF_HOSTED_LTX";
    static final String LTX_PROTOCOL = "LTX_PIPELINE";
    private static final List<String> MODEL_FIELDS = List.of("id", "name", "protocol", "remoteModelId");

    static boolean isApiBatch(JsonObject batch) {
        return batch != null && (new JsonPrimitive(PROVIDER).equals(batch.get("generationSource"))
                || new JsonPrimitive(LTX_PROVIDER).equals(batch.get("generationSource")));
    }

    static boolean isCloudBatch(JsonObject batch) {
        return batch != null && new JsonPrimitive(PROVIDER).equals(batch.get("generationSource"));
    }

    static boolean isLtxBatch(JsonObject batch) {
        return batch != null && new JsonPrimitive(LTX_PROVIDER).equals(batch.get("generationSource"));
    }

    static boolean isApiJob(JsonObject payload) {
        return isApiBatch(payload.getAsJsonObject("batch"));
    }

    static boolean isCloudJob(JsonObject payload) {
        return isCloudBatch(payload.getAsJsonObject("batch"));
    }

    static boolean isLtxJob(JsonObject payload) {
        return isLtxBatch(payload.getAsJsonObject("batch"));
    }

    static JsonObject snapshot(JsonObject profile) {
        var result = new JsonObject();
        boolean ltx = LTX_PROTOCOL.equals(string(profile, "protocol"));
        result.addProperty("provider", ltx ? LTX_PROVIDER : PROVIDER);
        for (String key : MODEL_FIELDS) {
            var value = profile.get(key);
            if (value == null || !value.isJsonPrimitive() || !value.getAsJsonPrimitive().isString()
                    || value.getAsString().isBlank() || value.getAsString().length() > 200
                    || (!key.equals("name") && !value.getAsString().matches("[A-Za-z0-9_.-]+"))) {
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
            view.addProperty("provider", string(profile, "provider").isEmpty()
                    ? (LTX_PROTOCOL.equals(string(profile, "protocol")) ? LTX_PROVIDER : PROVIDER)
                    : string(profile, "provider"));
            for (String key : List.of("mediaKind", "maxCount", "supportsSeed", "supportsCancel",
                    "maxPromptChars", "maxReferenceBytes", "referenceRoles", "durationSeconds",
                    "aspectRatios", "maxCentsPerSecond", "pipelineModule", "pipelineVersion",
                    "pipelineMode", "frameRate", "resolutions", "readiness")) {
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
                        .allMatch(key -> selected.has(key) && selected.get(key).equals(profile.get(key)))) return profile;
            }
        }
        throw new BusinessException(409, "本批次的模型不可用，请重新登记运行端模型");
    }

    static long validate(JsonObject profile, JsonObject batch, JsonArray references, int count, long ceiling) {
        if (!batch.get("mediaKind").equals(profile.get("mediaKind")) || count > profile.get("maxCount").getAsInt()) {
            throw new BusinessException(400, "所选模型与媒体类型或候选数量不匹配");
        }
        String prompt = batch.get("prompt").getAsString();
        if (prompt.codePointCount(0, prompt.length()) > profile.get("maxPromptChars").getAsInt()) {
            throw new BusinessException(400, "提示词超过模型长度上限，请缩短分镜或补充要求");
        }
        if (references.size() > 1 || (!references.isEmpty()
                && !profile.getAsJsonArray("referenceRoles").contains(references.get(0).getAsJsonObject().get("role")))) {
            throw new BusinessException(400, "模型最多接收一个受支持的首帧参考");
        }
        var parameters = batch.getAsJsonObject("parameters");
        var duration = parameters.get("durationSeconds");
        var ratio = parameters.get("aspectRatio");
        if (!Set.of("durationSeconds", "aspectRatio", "frameRate").containsAll(parameters.keySet())
                || duration == null || !profile.getAsJsonArray("durationSeconds").contains(duration)) {
            throw new BusinessException(400, "请选择模型支持的视频时长");
        }
        boolean ltx = LTX_PROTOCOL.equals(string(profile, "protocol"));
        if (ltx) {
            if (ratio != null && !profile.getAsJsonArray("aspectRatios").contains(ratio)) {
                throw new BusinessException(400, "未登记的 LTX 画幅");
            }
            if (references.isEmpty() && ratio == null) throw new BusinessException(400, "LTX 文生视频须选择画幅");
        } else if (references.isEmpty() ? ratio == null || !profile.getAsJsonArray("aspectRatios").contains(ratio) : ratio != null) {
            throw new BusinessException(400, "请选择文生视频画幅，或使用首帧参考图");
        }
        long estimate = duration.getAsLong() * profile.get("maxCentsPerSecond").getAsLong();
        if (ltx) {
            return profile.get("maxReferenceBytes").getAsLong();
        }
        if (estimate <= 0 || ceiling < estimate) {
            throw new BusinessException(400, "任务预算低于模型设置的费用");
        }
        return profile.get("maxReferenceBytes").getAsLong();
    }

    private static String string(JsonObject row, String key) {
        var value = row.get(key);
        return value != null && value.isJsonPrimitive() && value.getAsJsonPrimitive().isString()
                ? value.getAsString() : "";
    }
}
