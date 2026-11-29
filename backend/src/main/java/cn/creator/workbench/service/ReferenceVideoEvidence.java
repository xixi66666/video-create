package cn.creator.workbench.service;

import com.google.gson.JsonArray;
import com.google.gson.JsonElement;
import com.google.gson.JsonObject;

/** 将上游的完整报告缩成有时间戳的模型输入，并显式标记推断。 */
final class ReferenceVideoEvidence {
    private static final int MAX_SHOTS = 20;

    private ReferenceVideoEvidence() {}

    static JsonObject from(JsonObject breakdown, JsonObject run) {
        JsonObject summary = breakdown.getAsJsonObject("summary");
        JsonArray shots = breakdown.getAsJsonArray("shots");
        if (shots.isEmpty()) throw new IllegalArgumentException("缺少镜头");
        JsonObject evidence = new JsonObject();
        evidence.add("runId", run.get("id"));
        evidence.add("fileName", run.get("fileName"));
        evidence.addProperty("analysisMethod", "rea-video 本机测量，无视觉模型复核");
        evidence.add("durationSeconds", summary.get("duration"));
        evidence.addProperty("shotCount", shots.size());
        copyText(evidence, "inferredProduction", summary.get("verdict"), 320);

        JsonArray timeline = new JsonArray();
        for (int index = 0; index < Math.min(shots.size(), MAX_SHOTS); index++) {
            JsonObject shot = shots.get(index).getAsJsonObject();
            JsonObject item = new JsonObject();
            item.add("number", shot.get("index"));
            item.add("startSeconds", shot.get("start"));
            item.add("endSeconds", shot.get("end"));
            copyText(item, "transition", shot.get("transition_in"), 40);
            JsonObject base = shot.getAsJsonObject("base");
            copyText(item, "inferredProduction", base.get("label_zh"), 100);
            item.add("confidence", base.get("confidence"));
            JsonArray facts = base.getAsJsonArray("measured");
            if (facts != null && !facts.isEmpty()) copyText(item, "measuredEvidence", facts.get(0), 140);
            timeline.add(item);
        }
        evidence.add("timeline", timeline);
        evidence.addProperty("omittedShots", shots.size() - timeline.size());

        if (breakdown.has("packaging")) {
            var cues = breakdown.getAsJsonObject("packaging").getAsJsonArray("text_cues");
            if (cues != null && !cues.isEmpty()) {
                JsonArray text = new JsonArray();
                for (int index = 0; index < Math.min(8, cues.size()); index++) {
                    var cue = cues.get(index).getAsJsonObject();
                    var item = new JsonObject();
                    item.add("startSeconds", cue.get("t0"));
                    item.add("endSeconds", cue.get("t1"));
                    copyText(item, "ocrText", cue.get("text"), 100);
                    text.add(item);
                }
                evidence.add("detectedText", text);
            }
        }
        return evidence;
    }

    private static void copyText(JsonObject target, String key, JsonElement value, int limit) {
        if (value == null || !value.isJsonPrimitive() || !value.getAsJsonPrimitive().isString()) return;
        String text = value.getAsString();
        target.addProperty(key, text.length() <= limit ? text : text.substring(0, limit - 1) + "…");
    }
}
