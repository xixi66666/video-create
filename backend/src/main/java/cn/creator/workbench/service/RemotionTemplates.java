package cn.creator.workbench.service;

import com.google.gson.*;
import org.springframework.stereotype.Component;

import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.*;
import java.util.regex.Pattern;

/**
 * Remotion 模板清单的解析、白名单过滤与参数校验。
 *
 * <p>模板清单固定从配置的模板工程读取 templates.json；只暴露 model.local 白名单中的模板。
 * 浏览器只能提交模板编号和符合 Schema 的参数，不能提交路径、命令、React 代码或任意 props。</p>
 */
@Component
public class RemotionTemplates {
    private static final Pattern TEMPLATE_ID = Pattern.compile("[a-z0-9][a-z0-9-]{0,63}");
    private static final Pattern REVISION = Pattern.compile("[A-Za-z0-9._-]{1,40}");
    private static final Pattern COMPOSITION = Pattern.compile("[A-Za-z0-9_-]{1,80}");
    private static final Pattern PARAM_KEY = Pattern.compile("[A-Za-z][A-Za-z0-9_]{0,40}");
    private static final Set<String> PARAM_TYPES = Set.of("text", "number", "enum", "boolean");
    private static final int MAX_PARAMS = 20;
    private static final int MAX_MANIFEST_BYTES = 512 * 1024;

    private final RemotionConfig config;

    public RemotionTemplates(RemotionConfig config) {
        this.config = config;
    }

    public Loaded load() {
        var cfg = config.load();
        if (!cfg.enabled() || cfg.projectDir() == null) {
            return new Loaded(new JsonArray(), Map.of(), List.of(), cfg.problem() == null ? "Remotion 未启用" : cfg.problem());
        }
        if (cfg.problem() != null) return new Loaded(new JsonArray(), Map.of(), List.of(), cfg.problem());
        Path manifest = cfg.projectDir().resolve(cfg.manifest()).normalize();
        if (!manifest.startsWith(cfg.projectDir()) || !Files.isRegularFile(manifest)) {
            return new Loaded(new JsonArray(), Map.of(), List.copyOf(cfg.templates()), "未找到 Remotion 模板清单 templates.json");
        }
        JsonObject root;
        try {
            if (Files.size(manifest) > MAX_MANIFEST_BYTES) {
                return new Loaded(new JsonArray(), Map.of(), List.copyOf(cfg.templates()), "Remotion 模板清单过大");
            }
            String raw = Files.readString(manifest, StandardCharsets.UTF_8);
            if (raw.startsWith("\uFEFF")) raw = raw.substring(1);
            var parsed = JsonParser.parseString(raw);
            if (!parsed.isJsonObject() || !parsed.getAsJsonObject().has("templates") || !parsed.getAsJsonObject().get("templates").isJsonArray()) {
                return new Loaded(new JsonArray(), Map.of(), List.copyOf(cfg.templates()), "Remotion 模板清单格式无效");
            }
            root = parsed.getAsJsonObject();
        } catch (Exception e) {
            return new Loaded(new JsonArray(), Map.of(), List.copyOf(cfg.templates()), "Remotion 模板清单无法读取或不是有效 JSON");
        }
        Map<String, Template> all = new LinkedHashMap<>();
        for (var raw : root.getAsJsonArray("templates")) {
            try {
                if (!raw.isJsonObject()) throw new IllegalArgumentException("模板条目须为对象");
                Template template = parse(raw.getAsJsonObject());
                if (all.put(template.id(), template) != null) throw new IllegalArgumentException("模板编号重复");
            } catch (RuntimeException e) {
                return new Loaded(new JsonArray(), Map.of(), List.copyOf(cfg.templates()), "Remotion 模板清单包含无效模板：" + safe(e.getMessage()));
            }
        }
        Map<String, Template> selected = new LinkedHashMap<>();
        List<String> missing = new ArrayList<>();
        JsonArray visible = new JsonArray();
        for (String id : cfg.templates()) {
            Template template = all.get(id);
            if (template == null) {
                missing.add(id);
                continue;
            }
            selected.put(id, template);
            visible.add(template.publicJson());
        }
        String problem = null;
        if (!missing.isEmpty()) problem = "模板清单缺少白名单模板：" + String.join("、", missing);
        else if (selected.isEmpty()) problem = "未登记可用的 Remotion 模板";
        return new Loaded(visible, Collections.unmodifiableMap(selected), List.copyOf(missing), problem);
    }

    public Template require(String id) {
        var loaded = load();
        Template template = loaded.byId().get(id);
        if (template == null) throw new BusinessException(400, "Remotion 模板不存在或未启用");
        return template;
    }

    private static Template parse(JsonObject raw) {
        String id = text(raw, "id", 64, true);
        if (!TEMPLATE_ID.matcher(id).matches()) throw new IllegalArgumentException("模板 id 无效");
        String name = text(raw, "name", 80, true);
        String description = raw.has("description") ? text(raw, "description", 300, false) : "";
        String revision = text(raw, "revision", 40, true);
        if (!REVISION.matcher(revision).matches()) throw new IllegalArgumentException("模板 revision 无效");
        String compositionId = text(raw, "compositionId", 80, true);
        if (!COMPOSITION.matcher(compositionId).matches()) throw new IllegalArgumentException("模板 compositionId 无效");
        int width = integer(raw, "width", 64, 4096);
        int height = integer(raw, "height", 64, 4096);
        int fps = integer(raw, "fps", 1, 60);
        int durationInFrames = integer(raw, "durationInFrames", 1, 9000);
        if (!raw.has("params") || !raw.get("params").isJsonArray()) throw new IllegalArgumentException("模板 params 须为数组");
        var paramsJson = raw.getAsJsonArray("params");
        if (paramsJson.size() > MAX_PARAMS) throw new IllegalArgumentException("模板参数超过上限");
        List<Param> params = new ArrayList<>();
        Set<String> keys = new LinkedHashSet<>();
        for (var item : paramsJson) {
            if (!item.isJsonObject()) throw new IllegalArgumentException("模板参数须为对象");
            Param param = parseParam(item.getAsJsonObject());
            if (!keys.add(param.key())) throw new IllegalArgumentException("模板参数 key 重复");
            params.add(param);
        }
        return new Template(id, name, description, revision, compositionId, width, height, fps, durationInFrames, List.copyOf(params));
    }

    private static Param parseParam(JsonObject raw) {
        String key = text(raw, "key", 41, true);
        if (!PARAM_KEY.matcher(key).matches()) throw new IllegalArgumentException("参数 key 无效");
        String label = text(raw, "label", 40, true);
        String type = text(raw, "type", 16, true);
        if (!PARAM_TYPES.contains(type)) throw new IllegalArgumentException("参数类型无效");
        boolean required = bool(raw, "required", false);
        if (!raw.has("default")) throw new IllegalArgumentException("参数缺少默认值");
        JsonElement defaultValue = raw.get("default");
        int maxLength = 200;
        boolean multiline = false;
        Double min = null, max = null;
        List<String> options = List.of();
        switch (type) {
            case "text" -> {
                if (!defaultValue.isJsonPrimitive() || !defaultValue.getAsJsonPrimitive().isString()) {
                    throw new IllegalArgumentException("文本参数默认值须为字符串");
                }
                maxLength = raw.has("maxLength") ? integer(raw, "maxLength", 1, 500) : 200;
                multiline = bool(raw, "multiline", false);
                String value = defaultValue.getAsString().strip();
                validateText(value, maxLength, multiline);
                defaultValue = new JsonPrimitive(value);
            }
            case "number" -> {
                if (!defaultValue.isJsonPrimitive() || !defaultValue.getAsJsonPrimitive().isNumber()) {
                    throw new IllegalArgumentException("数字参数默认值须为数字");
                }
                double value = defaultValue.getAsDouble();
                if (!Double.isFinite(value)) throw new IllegalArgumentException("数字参数默认值无效");
                if (raw.has("min")) min = number(raw, "min");
                if (raw.has("max")) max = number(raw, "max");
                if (min != null && max != null && min > max) throw new IllegalArgumentException("数字参数范围无效");
                if ((min != null && value < min) || (max != null && value > max)) throw new IllegalArgumentException("数字参数默认值超出范围");
            }
            case "enum" -> {
                if (!defaultValue.isJsonPrimitive() || !defaultValue.getAsJsonPrimitive().isString()) {
                    throw new IllegalArgumentException("枚举参数默认值须为字符串");
                }
                if (!raw.has("options") || !raw.get("options").isJsonArray()) throw new IllegalArgumentException("枚举参数缺少 options");
                var list = new ArrayList<String>();
                for (var item : raw.getAsJsonArray("options")) {
                    if (!item.isJsonPrimitive() || !item.getAsJsonPrimitive().isString()) throw new IllegalArgumentException("枚举选项须为字符串");
                    String option = item.getAsString().strip();
                    if (option.isEmpty() || option.length() > 40 || list.contains(option)) throw new IllegalArgumentException("枚举选项无效");
                    list.add(option);
                }
                if (list.isEmpty() || list.size() > 20) throw new IllegalArgumentException("枚举选项数量无效");
                if (!list.contains(defaultValue.getAsString())) throw new IllegalArgumentException("枚举参数默认值不在选项内");
                options = List.copyOf(list);
            }
            case "boolean" -> {
                if (!defaultValue.isJsonPrimitive() || !defaultValue.getAsJsonPrimitive().isBoolean()) {
                    throw new IllegalArgumentException("布尔参数默认值须为布尔值");
                }
            }
            default -> throw new IllegalArgumentException("参数类型无效");
        }
        return new Param(key, label, type, required, defaultValue.deepCopy(), maxLength, min, max, options, multiline);
    }

    private static String text(JsonObject object, String key, int max, boolean required) {
        if (!object.has(key) || object.get(key).isJsonNull()) {
            if (required) throw new IllegalArgumentException("缺少字段 " + key);
            return "";
        }
        var raw = object.get(key);
        if (!raw.isJsonPrimitive() || !raw.getAsJsonPrimitive().isString()) throw new IllegalArgumentException(key + " 须为字符串");
        String value = raw.getAsString().strip();
        if (required && value.isEmpty()) throw new IllegalArgumentException(key + " 不能为空");
        if (value.length() > max) throw new IllegalArgumentException(key + " 过长");
        return value;
    }

    private static int integer(JsonObject object, String key, int min, int max) {
        if (!object.has(key) || !object.get(key).isJsonPrimitive() || !object.get(key).getAsJsonPrimitive().isNumber()) {
            throw new IllegalArgumentException(key + " 须为整数");
        }
        double value = object.get(key).getAsDouble();
        if (!Double.isFinite(value) || value != Math.rint(value) || value < min || value > max) {
            throw new IllegalArgumentException(key + " 超出范围");
        }
        return (int) value;
    }

    private static double number(JsonObject object, String key) {
        if (!object.has(key) || !object.get(key).isJsonPrimitive() || !object.get(key).getAsJsonPrimitive().isNumber()) {
            throw new IllegalArgumentException(key + " 须为数字");
        }
        double value = object.get(key).getAsDouble();
        if (!Double.isFinite(value)) throw new IllegalArgumentException(key + " 无效");
        return value;
    }

    private static boolean bool(JsonObject object, String key, boolean fallback) {
        if (!object.has(key) || object.get(key).isJsonNull()) return fallback;
        var raw = object.get(key);
        if (!raw.isJsonPrimitive() || !raw.getAsJsonPrimitive().isBoolean()) throw new IllegalArgumentException(key + " 须为布尔值");
        return raw.getAsBoolean();
    }

    private static void validateText(String value, int maxLength, boolean multiline) {
        if (value.length() > maxLength) throw new IllegalArgumentException("文本超过最大长度");
        for (int i = 0; i < value.length(); i++) {
            char ch = value.charAt(i);
            if (ch == '\n' || ch == '\t') {
                if (!multiline && ch == '\n') throw new IllegalArgumentException("该字段不允许换行");
                continue;
            }
            if (ch < 32 || ch == 127) throw new IllegalArgumentException("文本包含非法控制字符");
        }
    }

    private static String safe(String value) {
        if (value == null || value.isBlank()) return "模板配置无效";
        return value.length() > 120 ? value.substring(0, 120) + "…" : value;
    }

    public record Loaded(JsonArray templates, Map<String, Template> byId, List<String> missing, String problem) {
        public boolean ok() {
            return problem == null && !byId.isEmpty();
        }
    }

    public record Template(String id, String name, String description, String revision, String compositionId,
                           int width, int height, int fps, int durationInFrames, List<Param> params) {
        public JsonObject publicJson() {
            var out = new JsonObject();
            out.addProperty("id", id);
            out.addProperty("name", name);
            out.addProperty("description", description);
            out.addProperty("revision", revision);
            out.addProperty("compositionId", compositionId);
            out.addProperty("width", width);
            out.addProperty("height", height);
            out.addProperty("fps", fps);
            out.addProperty("durationInFrames", durationInFrames);
            out.addProperty("durationMs", durationMs());
            var list = new JsonArray();
            for (Param param : params) list.add(param.publicJson());
            out.add("params", list);
            return out;
        }

        public long durationMs() {
            return Math.round(durationInFrames * 1000.0 / fps);
        }

        /** 按 Schema 校验并规范化参数；缺失键使用默认值，未知键直接拒绝。 */
        public JsonObject validateParams(JsonElement input) {
            JsonObject source;
            if (input == null || input.isJsonNull()) source = new JsonObject();
            else if (input.isJsonObject()) source = input.getAsJsonObject();
            else throw new BusinessException(400, "模板参数必须为对象");
            Set<String> allowed = new LinkedHashSet<>();
            for (Param param : params) allowed.add(param.key());
            for (String key : source.keySet()) {
                if (!allowed.contains(key)) throw new BusinessException(400, "模板参数包含未登记字段：" + safeKey(key));
            }
            var canonical = new JsonObject();
            for (Param param : params) {
                JsonElement value = source.has(param.key()) ? source.get(param.key()) : param.defaultValue();
                if (value == null || value.isJsonNull()) throw new BusinessException(400, "模板参数 " + param.key() + " 不能为空");
                switch (param.type()) {
                    case "text" -> {
                        if (!value.isJsonPrimitive() || !value.getAsJsonPrimitive().isString()) {
                            throw new BusinessException(400, "模板参数 " + param.key() + " 须为文本");
                        }
                        String text = value.getAsString().strip();
                        if (text.isEmpty() && param.required()) throw new BusinessException(400, "模板参数 " + param.label() + " 不能为空");
                        try {
                            validateText(text, param.maxLength(), param.multiline());
                        } catch (IllegalArgumentException e) {
                            throw new BusinessException(400, "模板参数 " + param.label() + "：" + e.getMessage());
                        }
                        canonical.addProperty(param.key(), text);
                    }
                    case "number" -> {
                        if (!value.isJsonPrimitive() || !value.getAsJsonPrimitive().isNumber()) {
                            throw new BusinessException(400, "模板参数 " + param.key() + " 须为数字");
                        }
                        double number = value.getAsDouble();
                        if (!Double.isFinite(number)) throw new BusinessException(400, "模板参数 " + param.key() + " 无效");
                        if (param.min() != null && number < param.min()) throw new BusinessException(400, "模板参数 " + param.label() + " 低于最小值");
                        if (param.max() != null && number > param.max()) throw new BusinessException(400, "模板参数 " + param.label() + " 超过最大值");
                        canonical.addProperty(param.key(), number);
                    }
                    case "enum" -> {
                        if (!value.isJsonPrimitive() || !value.getAsJsonPrimitive().isString()) {
                            throw new BusinessException(400, "模板参数 " + param.key() + " 须为选项字符串");
                        }
                        String option = value.getAsString();
                        if (!param.options().contains(option)) throw new BusinessException(400, "模板参数 " + param.label() + " 不在可选范围");
                        canonical.addProperty(param.key(), option);
                    }
                    case "boolean" -> {
                        if (!value.isJsonPrimitive() || !value.getAsJsonPrimitive().isBoolean()) {
                            throw new BusinessException(400, "模板参数 " + param.key() + " 须为布尔值");
                        }
                        canonical.addProperty(param.key(), value.getAsBoolean());
                    }
                    default -> throw new BusinessException(400, "模板参数类型无效");
                }
            }
            return canonical;
        }
    }

    public record Param(String key, String label, String type, boolean required, JsonElement defaultValue,
                        int maxLength, Double min, Double max, List<String> options, boolean multiline) {
        public JsonObject publicJson() {
            var out = new JsonObject();
            out.addProperty("key", key);
            out.addProperty("label", label);
            out.addProperty("type", type);
            out.addProperty("required", required);
            out.add("default", defaultValue.deepCopy());
            if ("text".equals(type)) {
                out.addProperty("maxLength", maxLength);
                out.addProperty("multiline", multiline);
            }
            if ("number".equals(type)) {
                if (min != null) out.addProperty("min", min);
                if (max != null) out.addProperty("max", max);
            }
            if ("enum".equals(type)) {
                var list = new JsonArray();
                for (String option : options) list.add(option);
                out.add("options", list);
            }
            return out;
        }
    }

    private static String safeKey(String key) {
        if (key == null) return "";
        String clean = key.replaceAll("[^A-Za-z0-9_-]", "");
        return clean.length() > 40 ? clean.substring(0, 40) + "…" : clean;
    }
}
