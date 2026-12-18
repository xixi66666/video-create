package cn.creator.workbench.service;

import com.google.gson.*;

import java.util.ArrayList;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Set;

final class NodeArtifactValidator {
    private static final Gson JSON = new GsonBuilder().setStrictness(Strictness.STRICT).create();

    private NodeArtifactValidator() {}

    static void validate(JsonObject definition, String text) {
        JsonArray required = requiredFields(definition);
        String trimmed = normalize(text);
        if (trimmed.isEmpty()) return;
        if (trimmed.startsWith("{")) {
            validateArtifact(parseObject(trimmed), required);
            return;
        }
        if (trimmed.startsWith("[")) {
            JsonElement parsed = tryParse(trimmed);
            if (parsed != null && parsed.isJsonArray()) throw bad("结构化产物须为包含必填字段的 JSON 对象");
            if (parsed == null && looksLikeArrayBody(trimmed.substring(1))) throw jsonError(null);
            return;
        }
        JsonObject appended = trailingObject(trimmed);
        if (appended == null) return;
        if (appended.has("fields") || intersectsRequired(appended, required)) validateArtifact(appended, required);
    }

    private static void validateArtifact(JsonObject object, JsonArray required) {
        if (object.has("fields") && !containsAllRequired(object, required)) {
            JsonElement fields = object.get("fields");
            if (!fields.isJsonObject()) throw bad("结构化产物字段有误：fields 须为 JSON 对象");
            checkFields(required, fields.getAsJsonObject());
            return;
        }
        checkFields(required, object);
    }

    private static boolean intersectsRequired(JsonObject object, JsonArray required) {
        Set<String> keys = requiredNames(required);
        for (String key : object.keySet()) if (keys.contains(key)) return true;
        return false;
    }

    private static boolean containsAllRequired(JsonObject object, JsonArray required) {
        for (JsonElement raw : required) {
            if (raw == null || !raw.isJsonPrimitive()) continue;
            if (!object.has(raw.getAsString())) return false;
        }
        return true;
    }

    private static JsonArray requiredFields(JsonObject definition) {
        if (definition == null || !definition.has("output")) return new JsonArray();
        JsonElement output = definition.get("output");
        if (output == null || !output.isJsonObject()) return new JsonArray();
        JsonElement fields = output.getAsJsonObject().get("requiredFields");
        return fields != null && fields.isJsonArray() ? fields.getAsJsonArray() : new JsonArray();
    }

    private static Set<String> requiredNames(JsonArray required) {
        Set<String> names = new LinkedHashSet<>();
        for (JsonElement item : required) if (item != null && item.isJsonPrimitive()) names.add(item.getAsString());
        return names;
    }

    private static JsonObject trailingObject(String text) {
        int separator = text.lastIndexOf("\n\n");
        if (separator >= 0) {
            int start = separator + 2;
            while (start < text.length() && Character.isWhitespace(text.charAt(start))) start++;
            if (start < text.length() && text.charAt(start) == '{' && looksLikeObjectBody(text.substring(start + 1))) {
                return parseObject(text.substring(start));
            }
        }
        boolean invalidLineStart = false;
        for (int i = 0; i < text.length(); i++) {
            if (text.charAt(i) != '{') continue;
            int lineStart = text.lastIndexOf('\n', i - 1) + 1;
            if (lineStart == 0) continue;
            boolean onlyIndent = true;
            for (int j = lineStart; j < i; j++) if (!Character.isWhitespace(text.charAt(j))) { onlyIndent = false; break; }
            if (!onlyIndent) continue;
            String suffix = text.substring(i);
            if (!looksLikeObjectBody(suffix.substring(1))) continue;
            JsonElement parsed = tryParse(suffix);
            if (parsed != null && parsed.isJsonObject()) return parsed.getAsJsonObject();
            invalidLineStart = true;
        }
        if (invalidLineStart && text.endsWith("}")) throw jsonError(null);
        return null;
    }

    private static JsonObject parseObject(String raw) {
        JsonElement parsed;
        try {
            parsed = JSON.fromJson(raw, JsonElement.class);
        } catch (JsonParseException e) {
            throw jsonError(e);
        }
        if (parsed == null || !parsed.isJsonObject()) throw bad("结构化产物须为包含必填字段的 JSON 对象");
        return parsed.getAsJsonObject();
    }

    private static JsonElement tryParse(String raw) {
        try {
            return JSON.fromJson(raw, JsonElement.class);
        } catch (JsonParseException e) {
            return null;
        }
    }

    private static void checkFields(JsonArray required, JsonObject object) {
        List<String> issues = new ArrayList<>();
        for (JsonElement raw : required) {
            if (raw == null || !raw.isJsonPrimitive()) continue;
            String key = raw.getAsString();
            if (!object.has(key)) {
                issues.add("缺少必填字段：" + key);
                continue;
            }
            inspect(object.get(key), key, issues);
        }
        if (issues.isEmpty()) return;
        if (issues.size() == 1 && issues.getFirst().startsWith("缺少必填字段：")) throw bad("结构化产物" + issues.getFirst());
        throw bad("结构化产物字段有误：" + String.join("；", issues));
    }

    private static void inspect(JsonElement value, String path, List<String> issues) {
        if (value == null || value.isJsonNull()) {
            issues.add("字段 " + path + " 不能为空值");
            return;
        }
        if (value.isJsonPrimitive()) {
            JsonPrimitive primitive = value.getAsJsonPrimitive();
            if (primitive.isString() && primitive.getAsString().isBlank()) issues.add("字段 " + path + " 不能为空白");
            return;
        }
        if (value.isJsonArray()) {
            JsonArray array = value.getAsJsonArray();
            if (array.isEmpty()) {
                issues.add("字段 " + path + " 不能为空集合");
                return;
            }
            for (int i = 0; i < array.size(); i++) inspect(array.get(i), path + "[" + i + "]", issues);
            return;
        }
        if (value.isJsonObject()) {
            JsonObject object = value.getAsJsonObject();
            if (object.size() == 0) {
                issues.add("字段 " + path + " 不能为空集合");
                return;
            }
            for (var entry : object.entrySet()) inspect(entry.getValue(), path + "." + entry.getKey(), issues);
        }
    }

    private static String normalize(String text) {
        return text == null ? "" : text.replace("\r\n", "\n").replace('\r', '\n').trim();
    }

    private static boolean looksLikeObjectBody(String value) {
        for (int i = 0; i < value.length(); i++) {
            char ch = value.charAt(i);
            if (Character.isWhitespace(ch)) continue;
            return ch == '"' || ch == '}' || ch == '\'';
        }
        return false;
    }

    private static boolean looksLikeArrayBody(String value) {
        for (int i = 0; i < value.length(); i++) {
            char ch = value.charAt(i);
            if (Character.isWhitespace(ch)) continue;
            return ch == '{' || ch == '[' || ch == '"' || ch == ']' || ch == '-' || ch == 't' || ch == 'f' || ch == 'n' || (ch >= '0' && ch <= '9');
        }
        return false;
    }

    private static BusinessException jsonError(JsonParseException error) {
        String detail = "";
        if (error != null && error.getMessage() != null) {
            detail = error.getMessage().replaceAll("\\s+", " ").trim();
            if (detail.length() > 240) detail = detail.substring(0, 240);
        }
        return bad("结构化产物 JSON 格式有误，请检查括号、引号、逗号与字段名" + (detail.isEmpty() ? "" : "：" + detail));
    }

    private static BusinessException bad(String message) {
        return new BusinessException(400, message);
    }
}
