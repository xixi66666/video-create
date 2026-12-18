package cn.creator.workbench.service;

import com.google.gson.*;
import java.math.BigDecimal;
import java.util.*;

/**
 * 工作流组件与预设的只读目录（classpath:workflow-library.json）。
 * 组件定义是唯一事实源；预设与自建流程都只能引用这里的组件。
 */
final class WorkflowLibrary {
    static final Set<String> PRESET_IDS = Set.of("finance", "narrative", "tech", "history");
    static final Set<String> COMPONENT_KINDS = Set.of("INPUT", "PROGRAM", "REVIEW", "NODE");
    static final Set<String> FORBIDDEN_KEYS = Set.of("__proto__", "constructor", "prototype");
    static final Set<String> ROOT_KEYS = Set.of("schemaVersion", "components", "presets");
    static final Set<String> COMPONENT_KEYS = Set.of("id", "name", "category", "description", "kind", "nodeId", "output", "version");

    final JsonObject raw;
    final Map<String, JsonObject> components = new LinkedHashMap<>();
    final Map<String, JsonObject> presets = new LinkedHashMap<>();
    final Map<String, List<JsonObject>> presetsById = new LinkedHashMap<>();

    private WorkflowLibrary(JsonObject raw) {
        this.raw = raw.deepCopy();
    }

    static WorkflowLibrary parse(JsonObject value, JsonObject catalog) {
        if (value == null || !value.isJsonObject()) throw invalid("工作流组件库根对象无效");
        JsonObject root = value.getAsJsonObject();
        for (String key : root.keySet()) if (!ROOT_KEYS.contains(key)) throw invalid("工作流组件库包含未知字段：" + key);
        JsonElement schema = root.get("schemaVersion");
        if (!isIntegralOne(schema)) throw invalid("工作流组件库 schemaVersion 须为 1");
        JsonElement componentsElement = root.get("components");
        JsonElement presetsElement = root.get("presets");
        if (componentsElement == null || !componentsElement.isJsonArray()) throw invalid("工作流组件库缺少 components");
        if (presetsElement == null || !presetsElement.isJsonArray()) throw invalid("工作流组件库缺少 presets");

        Map<String, JsonObject> nodes = new LinkedHashMap<>();
        Map<String, JsonObject> agents = new LinkedHashMap<>();
        for (JsonElement item : catalog.getAsJsonArray("nodes")) {
            JsonObject node = item.getAsJsonObject();
            nodes.put(node.get("id").getAsString(), node);
        }
        for (JsonElement item : catalog.getAsJsonArray("agents")) {
            JsonObject agent = item.getAsJsonObject();
            agents.put(agent.get("id").getAsString(), agent);
        }

        WorkflowLibrary library = new WorkflowLibrary(root);
        Set<String> nodeAnchors = new HashSet<>();
        for (JsonElement element : componentsElement.getAsJsonArray()) {
            if (element == null || !element.isJsonObject()) throw invalid("工作流组件格式无效");
            JsonObject component = normalizeComponent(element.getAsJsonObject(), nodes);
            String id = component.get("id").getAsString();
            if (library.components.putIfAbsent(id, component) != null) throw invalid("工作流组件 ID 重复：" + id);
            if ("NODE".equals(component.get("kind").getAsString())) {
                String nodeId = component.get("nodeId").getAsString();
                if (!nodeAnchors.add(nodeId)) throw invalid("NODE 组件锚点重复：" + nodeId);
            }
            enforceFinanceComponent(component);
        }
        if (library.components.isEmpty()) throw invalid("工作流组件库不能为空");

        for (JsonElement element : presetsElement.getAsJsonArray()) {
            if (element == null || !element.isJsonObject()) throw invalid("预设工作流格式无效");
            JsonObject normalized = WorkflowValidator.validateWorkflow(
                    element.getAsJsonObject(), library.components, nodes, agents,
                    Set.of(), Set.of(), false, PRESET_IDS);
            String id = normalized.get("id").getAsString();
            if (!PRESET_IDS.contains(id)) throw invalid("未知预设工作流 ID：" + id);
            if (library.presets.putIfAbsent(id, normalized) != null) throw invalid("预设工作流 ID 重复：" + id);
            library.presetsById.computeIfAbsent(id, k -> new ArrayList<>()).add(normalized.deepCopy());
        }
        return library;
    }

    private static JsonObject normalizeComponent(JsonObject input, Map<String, JsonObject> nodes) {
        for (String key : input.keySet()) if (!COMPONENT_KEYS.contains(key)) throw invalid("工作流组件包含未知字段：" + key);
        for (String key : COMPONENT_KEYS) if (!input.has(key)) throw invalid("工作流组件缺少字段：" + key);
        String id = text(input, "id", 64);
        if (!id.matches("[A-Za-z][A-Za-z0-9._-]{0,63}") || FORBIDDEN_KEYS.contains(id)) throw invalid("工作流组件 ID 无效：" + id);
        text(input, "name", 80);
        text(input, "category", 80);
        String description = string(input, "description", 500);
        String kind = text(input, "kind", 16);
        if (!COMPONENT_KINDS.contains(kind)) throw invalid("工作流组件类型无效：" + id);
        String nodeId = text(input, "nodeId", 5);
        if (!nodes.containsKey(nodeId)) throw invalid("工作流组件锚点不存在：" + id);
        text(input, "output", 300);
        if (!isIntegralOne(input.get("version"))) throw invalid("工作流组件版本须为 1：" + id);
        if (WorkflowValidator.looksLikeCredential(description)) throw invalid("工作流组件描述包含疑似凭据：" + id);
        return input.deepCopy();
    }

    private static void enforceFinanceComponent(JsonObject component) {
        String id = component.get("id").getAsString();
        String kind = component.get("kind").getAsString();
        String nodeId = component.get("nodeId").getAsString();
        if ("market.input".equals(id) && (!"INPUT".equals(kind) || !"N16".equals(nodeId))) throw invalid("market.input 组件定义无效");
        if ("market.indicators".equals(id) && (!"PROGRAM".equals(kind) || !"N17".equals(nodeId))) throw invalid("market.indicators 组件定义无效");
        if ("market.chart".equals(id) && (!"PROGRAM".equals(kind) || !"N24".equals(nodeId))) throw invalid("market.chart 组件定义无效");
    }

    private static String text(JsonObject object, String key, int max) {
        String value = string(object, key, max);
        if (value.isBlank()) throw invalid("字段不能为空：" + key);
        return value.trim();
    }

    private static String string(JsonObject object, String key, int max) {
        JsonElement element = object.get(key);
        if (element == null || !element.isJsonPrimitive() || !element.getAsJsonPrimitive().isString()) {
            throw invalid("字段格式无效：" + key);
        }
        String value = element.getAsString();
        if (value.length() > max) throw invalid("字段过长：" + key);
        return value;
    }

    private static boolean isIntegralOne(JsonElement element) {
        if (element == null || !element.isJsonPrimitive() || !element.getAsJsonPrimitive().isNumber()) return false;
        try {
            return new BigDecimal(element.toString()).intValueExact() == 1;
        } catch (RuntimeException e) {
            return false;
        }
    }

    private static BusinessException invalid(String message) {
        return new BusinessException(503, "工作流组件库无效：" + message);
    }
}
