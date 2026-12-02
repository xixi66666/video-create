package cn.creator.workbench.service;

import com.google.gson.*;
import java.util.*;

/** 只从剪辑实际交接的采用记录构建母版审查依据。 */
final class ReviewTimeline {
    private ReviewTimeline() {}

    static JsonObject from(JsonObject project) {
        JsonObject result = new JsonObject();
        JsonArray shots = new JsonArray();
        result.add("shots", shots);
        result.addProperty("sourceNode", "");
        var work = project.getAsJsonObject("visualWorkbench");
        if (work == null) return result;
        var selected = new HashSet<String>();
        for (String stage : List.of("N32", "N31")) {
            for (var raw : work.getAsJsonArray("uses")) {
                var use = raw.getAsJsonObject();
                if (stage.equals(use.get("nodeId").getAsString())) {
                    result.addProperty("sourceNode", stage);
                    use.getAsJsonArray("placementIds").forEach(id -> selected.add(id.getAsString()));
                    break;
                }
            }
            if (!selected.isEmpty()) break;
        }
        Map<String, JsonObject> candidates = new HashMap<>();
        for (var raw : work.getAsJsonArray("candidates")) {
            var candidate = raw.getAsJsonObject();
            candidates.put(candidate.get("id").getAsString(), candidate);
        }
        Map<String,List<JsonObject>> byNeed = new HashMap<>();
        for (var raw : work.getAsJsonArray("placements")) {
            var placement = raw.getAsJsonObject();
            if (selected.contains(placement.get("id").getAsString())) {
                byNeed.computeIfAbsent(placement.get("needId").getAsString(), k -> new ArrayList<>()).add(placement);
            }
        }
        for (var raw : work.getAsJsonArray("needs")) {
            var need = raw.getAsJsonObject();
            var adopted = byNeed.getOrDefault(need.get("id").getAsString(), List.of());
            if (adopted.isEmpty() && !new JsonPrimitive("N27").equals(need.get("productionNodeId"))) continue;
            var shot = new JsonObject();
            copy(need, shot, "id","shotId","title","desiredStartMs","desiredEndMs","motionIntent");
            var segments = new JsonArray();
            var ranges = new ArrayList<long[]>();
            for (var placement : adopted) {
                var item = new JsonObject();
                copy(placement, item, "id","active","trackId","reason","targetStartMs","targetEndMs","sourceInMs","sourceOutMs");
                var candidate = candidates.get(placement.get("candidateId").getAsString());
                if (candidate != null) copy(candidate, item, "assetId","fileRef","sha256","mediaKind");
                segments.add(item);
                if (candidate == null || !placement.get("active").getAsBoolean() || !"V1".equals(placement.get("trackId").getAsString())) continue;
                boolean video = new JsonPrimitive("VIDEO").equals(candidate.get("mediaKind"));
                boolean still = new JsonPrimitive("STILL").equals(need.get("motionIntent"));
                if (video || still) ranges.add(new long[]{placement.get("targetStartMs").getAsLong(),placement.get("targetEndMs").getAsLong()});
            }
            shot.add("segments", segments);
            if (need.has("desiredStartMs") && new JsonPrimitive("N27").equals(need.get("productionNodeId"))) {
                long cursor = need.get("desiredStartMs").getAsLong(), end = need.get("desiredEndMs").getAsLong();
                var gaps = new JsonArray();
                ranges.sort(Comparator.comparingLong(range -> range[0]));
                for (var range : ranges) {
                    if (range[0] > cursor) gap(gaps, cursor, Math.min(range[0], end));
                    cursor = Math.max(cursor,range[1]);
                }
                gap(gaps,cursor,end);
                shot.add("gaps",gaps);
            }
            shots.add(shot);
        }
        return result;
    }

    private static void gap(JsonArray gaps,long start,long end) {
        if (start >= end) return;
        var gap = new JsonObject();
        gap.addProperty("startMs",start); gap.addProperty("endMs",end); gaps.add(gap);
    }

    private static void copy(JsonObject from, JsonObject to, String... keys) {
        for (String key : keys) if (from.has(key)) to.add(key,from.get(key).deepCopy());
    }
}
