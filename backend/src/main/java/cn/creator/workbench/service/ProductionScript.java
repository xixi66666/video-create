package cn.creator.workbench.service;

import com.google.gson.*;
import java.util.*;
import java.util.regex.Pattern;

/** N22–N24 的制作数据合同，供完成校验和下游读取共用。 */
final class ProductionScript {
    static final List<String> NODES = List.of("N22", "N23", "N24");
    private static final Gson JSON = new GsonBuilder().setStrictness(Strictness.STRICT).create();
    private static final Pattern SPOKEN_LINE = Pattern.compile("^([^：:]{1,100})[：:]\\s*(.+)$");
    private static final Pattern EPISODE_HEADING = Pattern.compile("^第\\s*[0-9一二三四五六七八九十百零]+\\s*集(?:[：:、 .\\-].*)?$");
    private static final Pattern POINTER = Pattern.compile("(?iu)^(?:(?:待补(?:充)?|待填写|占位(?:符)?|同上|tbd|todo|placeholder)[。.!！…\\s]*|(?:(?:请)?(?:详见|参见|见|参考)|see|refer to)\\s*[:：]?\\s*(?:附件|上文|下文|原稿|原文|脚本|正文|分镜|台词|[\\w./\\\\-]+\\.(?:json|txt|md|srt|docx?)|https?://).*|[\\w./\\\\-]+\\.(?:json|txt|md|srt|docx?)(?:\\s+.*)?|/api/v1/files/\\S+|https?://\\S+)$");
    private static final List<String> PRODUCTION_TEXT_FIELDS = List.of("purpose", "cameraPosition", "composition", "cameraMovement", "continuity", "startState", "endState");
    private static final String TRANSITION_NOTE = "接点（剪辑参考；本镜生成描述以该镜结束画面为止，不要求生成下一镜）：";

    private ProductionScript() {}

    static JsonObject validate(JsonObject project, String nodeId, String text) {
        try {
            JsonElement value = JSON.fromJson(text, JsonElement.class);
            if (value == null || !value.isJsonObject()) throw bad("请提交包含正文的 JSON 对象");
            var body = value.getAsJsonObject();
            switch (nodeId) {
                case "N22" -> segments(body);
                case "N23" -> {
                    var script = completed(project, "N22");
                    if (spokenLines(body).isEmpty() != segments(script).isEmpty()) {
                        throw bad("N23 与 N22 对有无对白的决定不一致，请先核对完整脚本");
                    }
                }
                case "N24" -> shots(body, spokenLines(completed(project, "N23")));
                default -> throw new IllegalArgumentException(nodeId);
            }
            return body;
        } catch (JsonParseException e) {
            throw bad(nodeId + " 的 JSON 格式有误，请修正后再完成");
        }
    }

    static JsonObject completed(JsonObject project, String nodeId) {
        var node = project.getAsJsonObject("nodes").getAsJsonObject(nodeId);
        String output = string(node, "output");
        if (!"COMPLETED".equals(string(node, "status")) || output.isEmpty() || !node.get("output").equals(node.get("draft"))) {
            throw new BusinessException(409, "请先保存并复核 " + nodeId + " 的制作稿");
        }
        try {
            return validate(project, nodeId, output);
        } catch (BusinessException e) {
            if (e.getStatus() != 400) throw e;
            throw new BusinessException(409, nodeId + " 需要补齐制作稿并重新复核：" + e.getMessage());
        }
    }

    private static JsonArray segments(JsonObject body) {
        var rows = array(body, "segments", true);
        var lines = new JsonArray();
        var ids = new HashSet<String>();
        int i = 0;
        for (var value : rows) {
            String label = "N22 第 " + (++i) + " 段";
            var row = object(value, label);
            if (!ids.add(required(row, "id", label))) throw bad(label + "的编号重复");
            prose(row, "action", label);
            prose(row, "transition", label);
            for (var line : array(row, "dialogue", false)) lines.add(dialogue(object(line, label + "的台词"), label));
        }
        if (lines.isEmpty()) prose(body, "noDialogueReason", "N22 全片无对白时");
        array(body, "claims", false);
        for (var source : array(body, "sourceRefs", true)) if (!isString(source) || source.getAsString().isBlank()) throw bad("N22 来源须填写出处或原创说明");
        positiveInt(body.get("estimatedDurationMs"), "N22 estimatedDurationMs");
        return lines;
    }

    static JsonArray spokenLines(JsonObject body) {
        if (!isString(body.get("spokenScript"))) throw bad("N23 spokenScript 须包含逐行的说话人和台词正文");
        var lines = new JsonArray();
        int position = 0;
        for (String raw : string(body, "spokenScript").split("\\R")) {
            position++;
            String line = raw.strip();
            if (line.isEmpty() || EPISODE_HEADING.matcher(line).matches()) continue;
            var match = SPOKEN_LINE.matcher(line);
            if (!match.matches() || isPointer(line)) throw bad("N23 第 " + position + " 行须填写「说话人：台词正文」");
            var row = new JsonObject();
            row.addProperty("speaker", match.group(1).strip());
            row.addProperty("text", match.group(2).strip());
            lines.add(dialogue(row, "N23 第 " + position + " 行"));
        }
        if (lines.isEmpty()) {
            if (!string(body, "spokenScript").isEmpty()) throw bad("N23 只有标题，缺少台词正文");
            prose(body, "noDialogueReason", "N23 全片无对白时");
        }
        array(body, "pronunciationGuide", false);
        positiveInt(body.get("timingEstimate"), "N23 timingEstimate（秒）");
        array(body, "previewRefs", false);
        return lines;
    }

    private static void shots(JsonObject body, JsonArray script) {
        var ids = new HashSet<String>();
        var covered = new HashSet<Integer>();
        int i = 0;
        for (var value : array(body, "shots", true)) {
            var shot = object(value, "N24 第 " + (++i) + " 镜");
            String id = required(shot, "id", "N24 第 " + i + " 镜");
            if (!id.matches("[\\p{L}\\p{N}_.-]{1,100}") || !ids.add(id)) throw bad("N24 镜号无效或重复：" + id);
            String label = "N24 镜头 " + id;
            prose(shot, "action", label);
            prose(shot, "framing", label);
            required(shot, "source", label);
            prose(shot, "transition", label);
            positiveInt(shot.get("durationMs"), label + " durationMs");
            if (shot.has("prompt")) prose(shot, "prompt", label);
            performance(shot, label);
            productionSpec(shot, label);
            for (var entry : array(shot, "dialogue", false)) {
                var line = object(entry, label + "的对白");
                int number = positiveInt(line.get("line"), label + "的 N23 台词行号");
                var actual = dialogue(line, label);
                if (number > script.size() || !actual.equals(script.get(number - 1))) throw bad(label + "的对白与 N23 第 " + number + " 句不一致");
                covered.add(number);
            }
        }
        if (covered.size() != script.size()) throw bad("N24 尚有 " + (script.size() - covered.size()) + " 句 N23 台词未分配到镜头");
        array(body, "assetNeeds", false);
        required(body, "styleGuideRef", "N24");
        for (String key : List.of("animaticRef", "hardShotTest")) {
            String evidence = required(body, key, "N24");
            if (evidence.matches("不适用[。.!！：:\\s]*")) throw bad("N24 的 " + key + " 须说明不适用原因");
        }
    }

    /** performance 可选；出现时逐条要求人物、触发时机、可见动作为非空字符串。 */
    private static void performance(JsonObject shot, String label) {
        var value = shot.get("performance");
        if (value == null) return;
        if (!value.isJsonArray()) throw bad(label + "的 performance 须为数组");
        int i = 0;
        for (var item : value.getAsJsonArray()) {
            var entryLabel = label + "的表演第 " + (++i) + " 条";
            var entry = object(item, entryLabel);
            performanceText(entry, "actor", entryLabel);
            performanceText(entry, "cue", entryLabel);
            performanceText(entry, "action", entryLabel);
        }
    }

    private static String performanceText(JsonObject row, String key, String label) {
        var value = row.get(key);
        if (value == null || !isString(value)) throw bad(label + "的 " + key + " 须为字符串");
        String text = value.getAsString().strip();
        if (text.isEmpty()) throw bad(label + "的 " + key + " 不能为空");
        return text;
    }

    /** productionSpec 可选；出现时只校验对象、布尔和字符串类型，关键镜须写具体结束画面。 */
    private static void productionSpec(JsonObject shot, String label) {
        var value = shot.get("productionSpec");
        if (value == null) return;
        if (!value.isJsonObject()) throw bad(label + " 的 productionSpec 须为对象");
        var spec = value.getAsJsonObject();
        var keyShot = spec.get("keyShot");
        if (keyShot != null && (!keyShot.isJsonPrimitive() || !keyShot.getAsJsonPrimitive().isBoolean())) {
            throw bad(label + " 的 productionSpec.keyShot 须为布尔值");
        }
        for (String key : PRODUCTION_TEXT_FIELDS) {
            var field = spec.get(key);
            if (field != null && !isString(field)) throw bad(label + " 的 productionSpec." + key + " 须为字符串");
        }
        if (keyShot != null && keyShot.getAsBoolean()) {
            String endState = string(spec, "endState");
            if (endState.isEmpty() || isPointer(endState)) {
                throw bad(label + " 标记为关键镜，请在 productionSpec.endState 填写可用来判定选片的结束画面");
            }
        }
    }

    static JsonObject voiceScript(JsonObject project) {
        var node = project.getAsJsonObject("nodes").getAsJsonObject("N23");
        boolean missing = "NOT_STARTED".equals(string(node, "status")) && string(node, "output").isEmpty() && string(node, "draft").isEmpty();
        String source = missing ? "N22" : "N23";
        var body = completed(project, source);
        var result = new JsonObject();
        result.add("lines", missing ? segments(body) : spokenLines(body));
        result.addProperty("nodeId", source);
        result.addProperty("outputHash", WorkspaceService.shaText(project.getAsJsonObject("nodes").getAsJsonObject(source).get("output").getAsString()));
        return result;
    }

    static void checkDub(JsonObject project, JsonObject request) {
        var lines = request.has("lines") || !"dub_auto_start".equals(string(request, "action"))
            ? array(request, "lines", true) : parseManualDub(string(request, "script"));
        for (var entry : lines) dialogue(object(entry, "配音台词"), "配音台词");
        if (!request.has("scriptHash")) return;
        var current = voiceScript(project);
        if (!Objects.equals(current.get("outputHash"), request.get("scriptHash")) || !current.get("lines").equals(lines)) {
            throw new BusinessException(409, "作品脚本已变化，请重新读取当前台词");
        }
    }

    private static JsonArray parseManualDub(String script) {
        var lines = new JsonArray();
        for (String raw : script.split("\\R")) {
            if (raw.isBlank()) continue;
            var match = SPOKEN_LINE.matcher(raw.strip());
            boolean named = match.matches();
            var line = new JsonObject();
            line.addProperty("speaker", named ? match.group(1) : "旁白");
            line.addProperty("text", named ? match.group(2) : raw);
            lines.add(line);
        }
        if (lines.isEmpty()) throw bad("请填写配音台词正文");
        return lines;
    }

    /** 解析并校验配音项目台词：每行“说话人：台词”，无冒号按旁白；最多 100 句、总正文不超过 12000 字。 */
    static JsonArray parseVoiceScript(String script) {
        var lines = new JsonArray();
        int total = 0;
        for (String raw : script.split("\\R")) {
            String line = raw.strip();
            if (line.isEmpty()) continue;
            if (lines.size() >= 100) throw bad("配音台词最多 100 句");
            var match = SPOKEN_LINE.matcher(line);
            boolean named = match.matches();
            String speaker = named ? match.group(1).strip() : "旁白";
            String text = named ? match.group(2).strip() : line;
            int position = lines.size() + 1;
            if (speaker.isEmpty() || speaker.length() > 100) throw bad("第 " + position + " 句说话人须为 1–100 字");
            if (text.isEmpty()) throw bad("第 " + position + " 句台词不能为空");
            if (text.length() > 1000) throw bad("第 " + position + " 句台词不能超过 1000 字");
            total += text.length();
            if (total > 12000) throw bad("配音台词总字数不能超过 12000 字");
            var row = new JsonObject();
            row.addProperty("speaker", speaker);
            row.addProperty("text", text);
            lines.add(row);
        }
        return lines;
    }

    /** 校验请求中携带的逐句台词，返回仅含 speaker/text 的规范化数组。 */
    static JsonArray normalizedVoiceLines(JsonElement value) {
        if (value == null || !value.isJsonArray() || value.getAsJsonArray().isEmpty()) {
            throw bad("配音台词必须为非空数组");
        }
        var raw = value.getAsJsonArray();
        if (raw.size() > 100) throw bad("配音台词最多 100 句");
        var lines = new JsonArray();
        int total = 0;
        int index = 0;
        for (var item : raw) {
            index++;
            if (item == null || !item.isJsonObject()) throw bad("第 " + index + " 句台词格式无效");
            var row = item.getAsJsonObject();
            var speakerValue = row.get("speaker");
            var textValue = row.get("text");
            if (!isString(speakerValue) || !isString(textValue)) throw bad("第 " + index + " 句台词格式无效");
            String speaker = speakerValue.getAsString().strip();
            String text = textValue.getAsString().strip();
            if (speaker.isEmpty() || speaker.length() > 100 || speaker.matches("(?s).*[：:\\r\\n].*")) {
                throw bad("第 " + index + " 句说话人须为 1–100 字");
            }
            if (text.isEmpty() || text.length() > 1000 || text.matches("(?s).*\\R.*")) {
                throw bad("第 " + index + " 句台词须为 1–1000 字");
            }
            total += text.length();
            if (total > 12000) throw bad("配音台词总字数不能超过 12000 字");
            var line = new JsonObject();
            line.addProperty("speaker", speaker);
            line.addProperty("text", text);
            lines.add(line);
        }
        return lines;
    }

    static JsonObject shot(JsonObject project, String id) {
        for (var row : completed(project, "N24").getAsJsonArray("shots")) {
            var shot = row.getAsJsonObject();
            if (id.equals(string(shot, "id"))) return shot;
        }
        throw new BusinessException(409, "N24 中没有镜头 " + id + "，请选择当前分镜编号");
    }

    static String shotPrompt(JsonObject shot) {
        String prompt = string(shot, "prompt");
        var result = new StringBuilder(prompt.isEmpty() ? "" : prompt + "\n");
        var specValue = shot.get("productionSpec");
        var spec = specValue != null && specValue.isJsonObject() ? specValue.getAsJsonObject() : null;
        boolean hasProductionText = false;
        if (spec != null) {
            hasProductionText |= appendProduction(result, spec, "purpose", "镜头任务");
            hasProductionText |= appendProduction(result, spec, "cameraPosition", "机位与角度");
            hasProductionText |= appendProduction(result, spec, "composition", "构图与取景");
            hasProductionText |= appendProduction(result, spec, "cameraMovement", "运镜");
            hasProductionText |= appendProduction(result, spec, "continuity", "连续性");
            hasProductionText |= appendProduction(result, spec, "startState", "起始画面");
        }
        boolean hasNewProduction = hasProductionText || hasProduction(spec, "endState");
        if (hasNewProduction) {
            if (result.length() > 0 && result.charAt(result.length() - 1) != '\n') result.append("\n");
            result.append("机位、动作顺序和结束画面以本镜制作要求为准。\n");
        }
        result.append("动作：").append(string(shot, "action"))
            .append("\n景别：").append(string(shot, "framing"));
        if (hasNewProduction) {
            result.append("\n").append(TRANSITION_NOTE).append(string(shot, "transition"));
        } else {
            result.append("\n接点：").append(string(shot, "transition"));
        }
        var value = shot.get("performance");
        if (value != null && value.isJsonArray() && !value.getAsJsonArray().isEmpty()) {
            result.append("\n人物表演（严格按以下顺序执行；补充要求不得改变该顺序）：");
            int i = 0;
            for (var item : value.getAsJsonArray()) {
                if (!item.isJsonObject()) continue;
                var entry = item.getAsJsonObject();
                result.append("\n").append(++i).append(". 人物：").append(string(entry, "actor"))
                    .append("；触发时机：").append(string(entry, "cue"))
                    .append("；可见动作：").append(string(entry, "action"));
            }
        }
        if (spec != null) appendProduction(result, spec, "endState", "结束画面");
        return result.toString();
    }

    private static boolean appendProduction(StringBuilder result, JsonObject spec, String key, String label) {
        if (!hasProduction(spec, key)) return false;
        if (result.length() > 0 && result.charAt(result.length() - 1) != '\n') result.append("\n");
        result.append(label).append("：").append(spec.get(key).getAsString().strip());
        return true;
    }

    private static boolean hasProduction(JsonObject spec, String key) {
        if (spec == null) return false;
        var value = spec.get(key);
        return isString(value) && !value.getAsString().isBlank();
    }

    static String storyboardHash(JsonObject project) {
        return WorkspaceService.shaText(project.getAsJsonObject("nodes").getAsJsonObject("N24").get("output").getAsString());
    }

    static void checkBatch(JsonObject project, JsonObject need, JsonObject batch) {
        String id = string(need, "shotId");
        if (id.isEmpty() && !batch.has("storyboardShotId")) return;
        if (!id.equals(string(batch, "storyboardShotId")) || !storyboardHash(project).equals(string(batch, "storyboardHash"))) {
            throw new BusinessException(409, "此批次引用旧分镜，请用 N24 当前版本新建批次");
        }
        shot(project, id);
    }

    private static JsonObject dialogue(JsonObject row, String label) {
        String speaker = prose(row, "speaker", label);
        if (speaker.length() > 100 || speaker.matches("(?s).*[：:\\r\\n].*")) throw bad(label + "的说话人无效");
        String text = prose(row, "text", label);
        if (text.matches("(?s).*\\R.*")) throw bad(label + "的每句台词须单列");
        var result = new JsonObject();
        result.addProperty("speaker", speaker);
        result.addProperty("text", text);
        return result;
    }

    private static JsonObject object(JsonElement value, String label) {
        if (!value.isJsonObject()) throw bad(label + "须为对象");
        return value.getAsJsonObject();
    }

    private static JsonArray array(JsonObject body, String key, boolean nonempty) {
        var value = body.get(key);
        if (value == null || !value.isJsonArray() || (nonempty && value.getAsJsonArray().isEmpty())) {
            throw bad(key + " 须为" + (nonempty ? "非空" : "") + "数组");
        }
        return value.getAsJsonArray();
    }

    private static String prose(JsonObject row, String key, String label) {
        String value = required(row, key, label);
        if (isPointer(value)) throw bad(label + "的 " + key + " 须填写实际内容");
        return value;
    }

    private static boolean isPointer(String value) {
        return POINTER.matcher(value.strip()).matches();
    }

    private static String required(JsonObject row, String key, String label) {
        String value = string(row, key);
        if (value.isEmpty()) throw bad(label + "缺少 " + key);
        return value;
    }

    static String string(JsonObject row, String key) {
        var value = row.get(key);
        return isString(value) ? value.getAsString().strip() : "";
    }

    private static boolean isString(JsonElement value) {
        return value != null && value.isJsonPrimitive() && value.getAsJsonPrimitive().isString();
    }

    private static int positiveInt(JsonElement value, String label) {
        if (value != null && value.isJsonPrimitive() && value.getAsJsonPrimitive().isNumber()) {
            try {
                int number = value.getAsBigDecimal().intValueExact();
                if (number > 0) return number;
            } catch (ArithmeticException | NumberFormatException ignored) { }
        }
        throw bad(label + " 须为正整数");
    }

    private static BusinessException bad(String message) { return new BusinessException(400, message); }
}
