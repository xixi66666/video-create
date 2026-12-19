package cn.creator.workbench.service;

import com.google.gson.*;
import java.util.*;
import java.util.regex.Pattern;

final class CastingReference {
    private static final Gson JSON = new GsonBuilder().setStrictness(Strictness.STRICT).create();
    private static final List<String> NEED_FIELDS = List.of(
            "speaker", "ageGroup", "voiceTraits", "faceShape", "appearance", "evidence", "uncertainties");
    private static final Set<String> NEED_FIELD_SET = Set.copyOf(NEED_FIELDS);
    private static final Pattern SPOKEN_LINE = Pattern.compile("^([^：:]{1,100})[：:]\\s*(.+)$");
    private static final Pattern EPISODE_HEADING = Pattern.compile("^第\\s*[0-9一二三四五六七八九十百零]+\\s*集(?:[：:、 .\\-].*)?$");
    private static final Pattern POINTER = Pattern.compile("(?iu)^(?:(?:待补(?:充)?|待填写|占位(?:符)?|同上|tbd|todo|placeholder)[。.!！…\\s]*|(?:(?:请)?(?:详见|参见|见|参考)|see|refer to)\\s*[:：]?\\s*(?:附件|上文|下文|原稿|原文|脚本|正文|分镜|台词|[\\w./\\\\-]+\\.(?:json|txt|md|srt|docx?)|https?://).*|[\\w./\\\\-]+\\.(?:json|txt|md|srt|docx?)(?:\\s+.*)?|/api/v1/files/\\S+|https?://\\S+)$");

    private CastingReference() {}

    static JsonObject from(JsonObject project) {
        try {
            if (project == null || !project.has("nodes") || !project.get("nodes").isJsonObject()) return null;
            var rawNode = project.getAsJsonObject("nodes").get("N23");
            if (rawNode == null || !rawNode.isJsonObject()) return null;
            var node = rawNode.getAsJsonObject();
            if (simulated(node)) return null;
            if (!isString(node.get("status")) || !"COMPLETED".equals(node.get("status").getAsString())) return null;
            if (!isString(node.get("output")) || !isString(node.get("draft"))) return null;
            String output = node.get("output").getAsString();
            if (output.isEmpty() || !output.equals(node.get("draft").getAsString())) return null;
            String sourceSha256 = WorkspaceService.shaText(output);

            var reviewValue = node.get("scriptReview");
            if (reviewValue == null || !reviewValue.isJsonObject()) return null;
            var review = reviewValue.getAsJsonObject();
            if (!isString(review.get("textSha256")) || !sourceSha256.equals(review.get("textSha256").getAsString())) return null;

            var provenanceValue = node.get("agentDraftReview");
            if (provenanceValue != null && !provenanceValue.isJsonNull()) {
                if (!provenanceValue.isJsonObject()) return null;
                var provenance = provenanceValue.getAsJsonObject();
                if (simulated(provenance)) return null;
                if (!isTrue(provenance.get("reviewedByHuman"))) return null;
                if (!isString(provenance.get("reviewedTextSha256")) || !sourceSha256.equals(provenance.get("reviewedTextSha256").getAsString())) return null;
            }

            JsonElement parsed;
            try {
                parsed = JSON.fromJson(output, JsonElement.class);
            } catch (JsonParseException e) {
                return null;
            }
            if (parsed == null || !parsed.isJsonObject()) return null;
            var fields = parsed.getAsJsonObject();
            if (simulated(fields)) return null;
            if (!isString(fields.get("spokenScript"))) return null;
            String spokenScript = fields.get("spokenScript").getAsString();
            var texts = spokenLines(spokenScript);
            if (texts == null) return null;
            var needsElement = fields.get("characterNeeds");
            if (needsElement == null || !needsElement.isJsonArray()) return null;
            var needs = needs(needsElement.getAsJsonArray(), texts);
            if (needs == null) return null;

            String noDialogueReason = null;
            var reasonValue = fields.get("noDialogueReason");
            if (texts.isEmpty()) {
                if (!isString(reasonValue) || reasonValue.getAsString().isBlank() || !needs.isEmpty()) return null;
                noDialogueReason = reasonValue.getAsString();
            } else if (reasonValue != null) {
                if (!isString(reasonValue)) return null;
                if (!reasonValue.getAsString().isBlank()) noDialogueReason = reasonValue.getAsString();
            }

            var result = new JsonObject();
            result.addProperty("nodeId", "N23");
            result.addProperty("sourceSha256", sourceSha256);
            result.addProperty("spokenScript", spokenScript);
            result.add("characterNeeds", needs);
            if (noDialogueReason != null) result.addProperty("noDialogueReason", noDialogueReason);
            return result;
        } catch (RuntimeException e) {
            return null;
        }
    }

    private static Map<String, List<String>> spokenLines(String spokenScript) {
        var texts = new LinkedHashMap<String, List<String>>();
        for (String raw : spokenScript.split("\\R", -1)) {
            String line = raw.strip();
            if (line.isEmpty() || EPISODE_HEADING.matcher(line).matches()) continue;
            var match = SPOKEN_LINE.matcher(line);
            if (!match.matches() || pointer(line)) return null;
            String speaker = match.group(1).strip();
            String text = match.group(2).strip();
            if (speaker.isEmpty() || text.isEmpty() || pointer(speaker) || pointer(text)) return null;
            texts.computeIfAbsent(speaker, key -> new ArrayList<>()).add(text);
        }
        if (texts.isEmpty() && !spokenScript.isBlank()) return null;
        return texts;
    }

    private static JsonArray needs(JsonArray rows, Map<String, List<String>> texts) {
        var result = new JsonArray();
        var seen = new HashSet<String>();
        for (var raw : rows) {
            if (raw == null || !raw.isJsonObject()) return null;
            var item = raw.getAsJsonObject();
            if (!item.keySet().equals(NEED_FIELD_SET)) return null;
            if (!isString(item.get("speaker"))) return null;
            String speaker = item.get("speaker").getAsString();
            if (speaker.isBlank() || !texts.containsKey(speaker) || !seen.add(speaker)) return null;
            for (String key : List.of("ageGroup", "faceShape", "appearance")) {
                if (!isString(item.get(key))) return null;
            }
            for (String key : List.of("voiceTraits", "uncertainties")) {
                if (!stringArray(item.get(key))) return null;
            }
            if (!isString(item.get("evidence"))) return null;
            String evidence = item.get("evidence").getAsString();
            if (evidence.isBlank() || texts.get(speaker).stream().noneMatch(text -> text.contains(evidence))) return null;
            var copy = new JsonObject();
            for (String key : NEED_FIELDS) copy.add(key, item.get(key).deepCopy());
            result.add(copy);
        }
        if (!seen.equals(texts.keySet())) return null;
        return result;
    }

    private static boolean stringArray(JsonElement value) {
        if (value == null || !value.isJsonArray()) return false;
        for (var entry : value.getAsJsonArray()) {
            if (!isString(entry) || entry.getAsString().isBlank()) return false;
        }
        return true;
    }

    private static boolean simulated(JsonObject value) {
        if (!value.has("fixture")) return false;
        var fixture = value.get("fixture");
        return !(fixture.isJsonPrimitive() && fixture.getAsJsonPrimitive().isBoolean() && !fixture.getAsBoolean());
    }

    private static boolean pointer(String value) {
        return POINTER.matcher(value.strip()).matches();
    }

    private static boolean isString(JsonElement value) {
        return value != null && value.isJsonPrimitive() && value.getAsJsonPrimitive().isString();
    }

    private static boolean isTrue(JsonElement value) {
        return value != null && value.isJsonPrimitive() && value.getAsJsonPrimitive().isBoolean() && value.getAsBoolean();
    }
}
