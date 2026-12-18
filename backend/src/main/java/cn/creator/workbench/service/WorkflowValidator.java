package cn.creator.workbench.service;

import com.google.gson.*;
import java.math.BigDecimal;
import java.util.*;
import java.util.regex.Pattern;

/** 工作流定义的权威白名单校验：结构、枚举、范围、DAG、条件、角色与模型引用、凭据。 */
final class WorkflowValidator {
    static final Pattern SAFE_ID = Pattern.compile("[A-Za-z][A-Za-z0-9_-]{0,63}");
    static final Pattern MODEL_ID = Pattern.compile("[A-Za-z0-9][A-Za-z0-9_.:-]{0,99}");
    static final Set<String> FLOW_KEYS = Set.of("id", "name", "description", "version", "baseTemplate", "steps");
    static final Set<String> STEP_KEYS = Set.of("id", "componentId", "name", "x", "y", "dependsOn", "condition",
            "prompt", "source", "agentRole", "modelId", "period");
    static final Set<String> BASE_TEMPLATES = Set.of("SCREENCAST", "REAL_PERSON", "AI_STORY");
    static final Set<String> CONDITIONS = Set.of("ALWAYS", "DOUYIN", "XIAOHONGSHU");
    static final Set<String> FINANCE_IDS = Set.of("market.input", "market.indicators", "market.chart");
    static final Set<String> MEDIA_ROLES = Set.of("TTS_QA", "VISUAL_QA", "VIDEO_QA");
    private static final Pattern SENSITIVE_VALUE = Pattern.compile(
            "(?i)(?:api[_-]?key|access[_-]?token|secret|password|passwd|authorization|bearer|credential|密码|口令|密钥|令牌|凭据)\\s*[:=：]"
                    + "|\\bsk-[A-Za-z0-9_-]{10,}\\b"
                    + "|\\bBearer\\s+\\S+"
                    + "|\\bgh[pousr]_[A-Za-z0-9]{20,}\\b"
                    + "|\\bAKIA[0-9A-Z]{16}\\b"
                    + "|://[^/\\s@]+:[^/\\s@]+@"
                    + "|-----BEGIN [A-Z ]*PRIVATE KEY-----");

    private WorkflowValidator() {}

    static boolean looksLikeCredential(String value) {
        return value != null && SENSITIVE_VALUE.matcher(value).find();
    }

    /**
     * 校验并返回规范化副本（去掉空角色/模型覆盖）。
     *
     * @param customFlow true 表示自建流程（ID 必须 wf_ 开头，允许 version>=0 供新建提交）；
     *                   false 表示预设流程（ID 必须属于预设集合且初版 version=1）
     */
    static JsonObject validateWorkflow(JsonObject input, Map<String, JsonObject> components,
                                       Map<String, JsonObject> nodes, Map<String, JsonObject> agents,
                                       Set<String> modelIds, Set<String> textModels,
                                       boolean customFlow, Set<String> presetIds) {
        if (input == null || !input.isJsonObject()) throw bad("工作流定义无效");
        JsonObject flow = input.deepCopy();
        rejectUnknown(flow, FLOW_KEYS, "工作流定义");
        String id = requiredText(flow, "id", 64, "工作流 ID");
        if (!SAFE_ID.matcher(id).matches() || WorkflowLibrary.FORBIDDEN_KEYS.contains(id)) throw bad("工作流 ID 须为字母开头的安全标识");
        if (customFlow) {
            if (presetIds.contains(id)) throw bad("预设工作流只读，不能保存或覆盖");
            if (!id.startsWith("wf_")) throw bad("自建工作流 ID 必须以 wf_ 开头");
        } else if (!presetIds.contains(id)) {
            throw bad("未知预设工作流 ID：" + id);
        }
        String name = text(flow, "name", 80, "工作流名称");
        if (name.isBlank()) throw bad("工作流名称不能为空");
        if (looksLikeCredential(name)) throw bad("工作流名称包含疑似凭据");
        String description = string(flow, "description", 500, "工作流描述");
        if (looksLikeCredential(description)) throw bad("工作流描述包含疑似凭据");
        int version = integer(flow.get("version"), "工作流版本");
        if (customFlow) {
            if (version < 0) throw bad("工作流版本须为正整数");
        } else if (version != 1) {
            throw bad("预设工作流初版版本必须为 1");
        }
        String baseTemplate = requiredText(flow, "baseTemplate", 20, "制作路线模板");
        if (!BASE_TEMPLATES.contains(baseTemplate)) throw bad("制作路线模板不存在");
        if (!flow.has("steps") || !flow.get("steps").isJsonArray()) throw bad("工作流步骤必须为数组");
        JsonArray steps = flow.getAsJsonArray("steps");
        if (steps.isEmpty() || steps.size() > 60) throw bad("工作流步骤数量须为 1..60");

        Map<String, JsonObject> stepMap = new LinkedHashMap<>();
        Map<String, JsonObject> componentMap = new LinkedHashMap<>();
        Map<String, String> anchorOf = new HashMap<>();
        Set<String> nodeAnchors = new HashSet<>();

        for (JsonElement element : steps) {
            if (element == null || !element.isJsonObject()) throw bad("工作流步骤格式无效");
            JsonObject step = element.getAsJsonObject();
            rejectUnknown(step, STEP_KEYS, "工作流步骤");
            String stepId = requiredText(step, "id", 64, "步骤 ID");
            if (!SAFE_ID.matcher(stepId).matches() || WorkflowLibrary.FORBIDDEN_KEYS.contains(stepId)) throw bad("步骤 ID 须为字母开头的安全标识：" + stepId);
            if (stepMap.putIfAbsent(stepId, step) != null) throw bad("步骤 ID 重复：" + stepId);
            String componentId = requiredText(step, "componentId", 80, "组件 ID");
            JsonObject component = components.get(componentId);
            if (component == null) throw bad(stepId + "：组件不存在");
            componentMap.put(stepId, component);
            String kind = component.get("kind").getAsString();
            String nodeId = component.get("nodeId").getAsString();
            anchorOf.put(stepId, nodeId);
            if ("NODE".equals(kind)) {
                if (!nodeAnchors.add(nodeId)) throw bad(stepId + "：同一工作流不能重复引用 NODE 锚点 " + nodeId);
            }
            String stepName = text(step, "name", 80, "步骤名称");
            if (stepName.isBlank()) throw bad(stepId + "：名称不能为空");
            if (looksLikeCredential(stepName)) throw bad(stepId + "：名称包含疑似凭据");
            number(step.get("x"), "x 坐标");
            number(step.get("y"), "y 坐标");
            if (!step.has("dependsOn") || !step.get("dependsOn").isJsonArray()) throw bad(stepId + "：dependsOn 必须为数组");
            JsonArray dependsOn = step.getAsJsonArray("dependsOn");
            if (dependsOn.size() > 59) throw bad(stepId + "：依赖数量过多");
            Set<String> seenDeps = new HashSet<>();
            for (JsonElement dep : dependsOn) {
                if (dep == null || !dep.isJsonPrimitive() || !dep.getAsJsonPrimitive().isString()) throw bad(stepId + "：依赖 ID 无效");
                String depId = dep.getAsString();
                if (!SAFE_ID.matcher(depId).matches() || WorkflowLibrary.FORBIDDEN_KEYS.contains(depId)) throw bad(stepId + "：依赖 ID 无效");
                if (!seenDeps.add(depId)) throw bad(stepId + "：依赖边不允许重复");
            }
            if (step.has("condition")) {
                JsonElement condition = step.get("condition");
                if (condition == null || !condition.isJsonPrimitive() || !condition.getAsJsonPrimitive().isString()) throw bad(stepId + "：平台条件无效");
                if (!CONDITIONS.contains(condition.getAsString())) throw bad(stepId + "：平台条件无效");
                if ("NODE".equals(kind)) throw bad(stepId + "：固定 NODE 不能设置条件");
            }
            if (step.has("prompt")) {
                String prompt = string(step, "prompt", 2000, stepId + "：制作要求");
                if (looksLikeCredential(prompt)) throw bad(stepId + "：制作要求包含疑似凭据");
            }
            if (step.has("source")) {
                String source = string(step, "source", 300, stepId + "：来源说明");
                if (looksLikeCredential(source)) throw bad(stepId + "：来源说明包含疑似凭据");
            }
            String role = optionalText(step, "agentRole", 80, stepId + "：角色");
            if (!"NODE".equals(kind)) {
                if (!role.isEmpty()) throw bad(stepId + "：只有 NODE 可以覆盖角色");
                if (!optionalText(step, "modelId", 100, stepId + "：模型").isEmpty()) throw bad(stepId + "：只有 NODE 可以覆盖模型");
            } else {
                if (!role.isEmpty()) {
                    if (!agents.containsKey(role)) throw bad(stepId + "：角色不存在");
                    restrictRole(nodeId, role, nodes, stepId);
                }
                String modelId = optionalText(step, "modelId", 100, stepId + "：模型");
                if (!modelId.isEmpty()) {
                    if (!MODEL_ID.matcher(modelId).matches()) throw bad(stepId + "：模型引用格式无效");
                    if (!modelIds.contains(modelId)) throw bad(stepId + "：模型引用不存在");
                    if (!textModels.contains(modelId)) throw bad(stepId + "：模型不支持文字推理");
                }
            }
            if (step.has("period")) {
                if (!"market.indicators".equals(componentId)) throw bad(stepId + "：period 仅财经指标组件可用");
                int period = integer(step.get("period"), stepId + "：period");
                if (period < 2 || period > 60) throw bad(stepId + "：period 须为 2..60 的整数");
            }
        }

        // 依赖边：悬空、自环、锚点方向、NODE 出边限制。
        for (JsonObject step : stepMap.values()) {
            String stepId = step.get("id").getAsString();
            String anchor = anchorOf.get(stepId);
            long rank = anchorRank(anchor, nodes);
            for (JsonElement depElement : step.getAsJsonArray("dependsOn")) {
                String depId = depElement.getAsString();
                if (depId.equals(stepId)) throw bad(stepId + "：不允许自环");
                JsonObject dep = stepMap.get(depId);
                if (dep == null) throw bad(stepId + "：依赖步骤不存在 " + depId);
                String depAnchor = anchorOf.get(depId);
                long depRank = anchorRank(depAnchor, nodes);
                if (depRank > rank) throw bad(stepId + "：不能从后锚点 " + depAnchor + " 指向早锚点 " + anchor);
                if ("NODE".equals(componentMap.get(depId).get("kind").getAsString()) && depRank >= rank) {
                    throw bad(stepId + "：NODE 出边只能指向更晚锚点");
                }
            }
        }
        // 三色 DFS 判环。
        Map<String, Integer> marks = new HashMap<>();
        for (String stepId : stepMap.keySet()) {
            if (hasCycle(stepId, stepMap, marks)) throw bad("工作流依赖图存在环");
        }
        // 财经组件依赖与条件约束。
        for (JsonObject step : stepMap.values()) {
            String stepId = step.get("id").getAsString();
            String componentId = step.get("componentId").getAsString();
            JsonArray deps = step.getAsJsonArray("dependsOn");
            if ("market.indicators".equals(componentId)) {
                JsonObject direct = deps.size() == 1 ? stepMap.get(deps.get(0).getAsString()) : null;
                if (direct == null || !"market.input".equals(direct.get("componentId").getAsString())) {
                    throw bad(stepId + "：指标必须恰有一个直接依赖 market.input");
                }
            }
            if ("market.chart".equals(componentId)) {
                JsonObject direct = deps.size() == 1 ? stepMap.get(deps.get(0).getAsString()) : null;
                if (direct == null || !"market.indicators".equals(direct.get("componentId").getAsString())) {
                    throw bad(stepId + "：图表必须恰有一个直接依赖 market.indicators");
                }
            }
            if (deps.size() > 0 && !FINANCE_IDS.contains(componentId)) {
                // 非财经步骤无额外限制；财经条件在下方统一核对。
            }
        }
        String financeCondition = null;
        for (JsonObject step : stepMap.values()) {
            if (!FINANCE_IDS.contains(step.get("componentId").getAsString())) continue;
            String condition = step.has("condition") ? step.get("condition").getAsString() : "ALWAYS";
            if (financeCondition == null) financeCondition = condition;
            else if (!financeCondition.equals(condition)) throw bad("市场输入、指标与图表条件必须相同");
        }

        // 规范化：空角色/模型视为继承，不落空字段。
        for (JsonElement element : steps) {
            JsonObject step = element.getAsJsonObject();
            if (step.has("agentRole") && step.get("agentRole").getAsString().isEmpty()) step.remove("agentRole");
            if (step.has("modelId") && step.get("modelId").getAsString().isEmpty()) step.remove("modelId");
        }
        return flow;
    }

    private static void restrictRole(String nodeId, String role, Map<String, JsonObject> nodes, String stepId) {
        JsonObject node = nodes.get(nodeId);
        String original = node == null ? "" : node.has("agentRole") ? node.get("agentRole").getAsString() : "";
        if ("N17".equals(nodeId) && !"FACT_CHECK".equals(role)) {
            throw bad(stepId + "：N17 实际验证必须由 FACT_CHECK 角色执行");
        }
        if (MEDIA_ROLES.contains(original) && !original.equals(role)) {
            throw bad(stepId + "：媒体质检节点不能更换角色");
        }
    }

    private static long anchorRank(String nodeId, Map<String, JsonObject> nodes) {
        JsonObject node = nodes.get(nodeId);
        if (node != null && node.has("ordinal") && node.get("ordinal").isJsonPrimitive()) {
            try { return new BigDecimal(node.get("ordinal").toString()).longValueExact(); } catch (RuntimeException ignored) {}
        }
        String digits = nodeId == null ? "" : nodeId.replaceAll("[^0-9]", "");
        try { return digits.isEmpty() ? 999 : Long.parseLong(digits); } catch (NumberFormatException e) { return 999; }
    }

    private static boolean hasCycle(String id, Map<String, JsonObject> steps, Map<String, Integer> marks) {
        int mark = marks.getOrDefault(id, 0);
        if (mark == 1) return true;
        if (mark == 2) return false;
        marks.put(id, 1);
        for (JsonElement dep : steps.get(id).getAsJsonArray("dependsOn")) {
            String depId = dep.getAsString();
            if (steps.containsKey(depId) && hasCycle(depId, steps, marks)) return true;
        }
        marks.put(id, 2);
        return false;
    }

    private static void rejectUnknown(JsonObject object, Set<String> allowed, String label) {
        for (String key : object.keySet()) if (!allowed.contains(key)) throw bad(label + "包含未知字段：" + key);
    }

    private static String requiredText(JsonObject object, String key, int max, String label) {
        if (!object.has(key)) throw bad("缺少" + label);
        return text(object, key, max, label);
    }

    private static String text(JsonObject object, String key, int max, String label) {
        return string(object, key, max, label);
    }

    private static String string(JsonObject object, String key, int max, String label) {
        JsonElement element = object.get(key);
        if (element == null || !element.isJsonPrimitive() || !element.getAsJsonPrimitive().isString()) throw bad(label + "格式无效");
        String value = element.getAsString();
        if (value.length() > max) throw bad(label + "内容过长");
        return value;
    }

    private static String optionalText(JsonObject object, String key, int max, String label) {
        if (!object.has(key)) return "";
        JsonElement element = object.get(key);
        if (element == null || !element.isJsonPrimitive() || !element.getAsJsonPrimitive().isString()) throw bad(label + "格式无效");
        String value = element.getAsString();
        if (value.length() > max) throw bad(label + "内容过长");
        return value;
    }

    private static double number(JsonElement element, String label) {
        if (element == null || !element.isJsonPrimitive() || !element.getAsJsonPrimitive().isNumber()) throw bad(label + "须为数字");
        try {
            BigDecimal value = new BigDecimal(element.toString());
            double result = value.doubleValue();
            if (!Double.isFinite(result) || result < 0 || result > 10000) throw bad(label + "须在 0..10000");
            return result;
        } catch (NumberFormatException e) {
            throw bad(label + "须为数字");
        }
    }

    private static int integer(JsonElement element, String label) {
        if (element == null || !element.isJsonPrimitive() || !element.getAsJsonPrimitive().isNumber()) throw bad(label + "须为整数");
        try {
            return new BigDecimal(element.toString()).intValueExact();
        } catch (RuntimeException e) {
            throw bad(label + "须为整数");
        }
    }

    private static BusinessException bad(String message) {
        return new BusinessException(400, message);
    }
}
