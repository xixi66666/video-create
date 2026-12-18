package cn.creator.workbench.service;

import com.google.gson.*;
import org.springframework.core.io.ClassPathResource;
import java.io.IOException;
import java.math.BigDecimal;
import java.nio.charset.StandardCharsets;
import java.time.Instant;
import java.util.*;

/**
 * 工作流权威执行与持久化引擎：校验版本、解析预设快照、执行专业步骤、
 * 按依赖失效并组装 Agent 上下文。所有写操作都在 WorkspaceService 的聚合事务内调用。
 */
final class WorkflowEngine {
    private static final Set<String> RUN_KEYS = Set.of("projectId", "stepId", "text", "confirmed");
    private static final Set<String> SAVE_KEYS = Set.of("workflow");
    private static final Set<String> FINANCE_KINDS = Set.of("market.input", "market.indicators", "market.chart");
    private static final String CONDITION_SKIP_PREFIX = "当前作品未包含平台 ";

    private final JsonObject catalog;
    private final Map<String, JsonObject> nodes = new LinkedHashMap<>();
    private final Map<String, JsonObject> agents = new LinkedHashMap<>();
    private volatile WorkflowLibrary library;

    WorkflowEngine(JsonObject catalog) {
        this(catalog, null);
    }

    WorkflowEngine(JsonObject catalog, JsonObject libraryJson) {
        this.catalog = catalog;
        catalog.getAsJsonArray("nodes").forEach(item -> {
            JsonObject node = item.getAsJsonObject();
            nodes.put(node.get("id").getAsString(), node);
        });
        catalog.getAsJsonArray("agents").forEach(item -> {
            JsonObject agent = item.getAsJsonObject();
            agents.put(agent.get("id").getAsString(), agent);
        });
        if (libraryJson != null) this.library = WorkflowLibrary.parse(libraryJson, catalog);
    }

    private WorkflowLibrary library() {
        WorkflowLibrary current = library;
        if (current != null) return current;
        synchronized (this) {
            if (library == null) {
                try (var input = new ClassPathResource("workflow-library.json").getInputStream()) {
                    JsonElement root = JsonParser.parseString(new String(input.readAllBytes(), StandardCharsets.UTF_8));
                    if (root == null || !root.isJsonObject()) throw new BusinessException(503, "工作流组件库格式无效");
                    library = WorkflowLibrary.parse(root.getAsJsonObject(), catalog);
                } catch (IOException e) {
                    throw new BusinessException(503, "工作流组件库未就绪，请先生成 workflow-library.json");
                } catch (JsonParseException e) {
                    throw new BusinessException(503, "工作流组件库格式无效");
                } catch (BusinessException e) {
                    throw e;
                } catch (RuntimeException e) {
                    throw new BusinessException(503, "工作流组件库格式无效");
                }
            }
            return library;
        }
    }

    // ===== 工作流版本保存与解析 =====

    void saveWorkflow(JsonObject state, JsonObject payload) {
        if (payload == null) throw bad("缺少工作流保存参数");
        for (String key : payload.keySet()) if (!SAVE_KEYS.contains(key)) throw bad("保存工作流参数包含未知字段：" + key);
        JsonElement element = payload.get("workflow");
        if (element == null || !element.isJsonObject()) throw bad("缺少工作流定义");
        WorkflowLibrary lib = library();
        Set<String> textModels = textModelIds(state);
        Set<String> modelIds = modelIds(state);
        JsonObject incoming = WorkflowValidator.validateWorkflow(element.getAsJsonObject(), lib.components, nodes, agents,
                modelIds, textModels, true, lib.presets.keySet());
        String id = incoming.get("id").getAsString();
        if (lib.presets.containsKey(id)) throw bad("预设工作流只读，不能保存或覆盖");
        int incomingVersion = integerValue(incoming.get("version"), "工作流版本");
        JsonArray all;
        if (state.has("workflows")) {
            if (!state.get("workflows").isJsonArray()) throw new BusinessException(409, "工作流历史数据损坏");
            all = state.getAsJsonArray("workflows");
        } else {
            all = new JsonArray();
            state.add("workflows", all);
        }
        int latest = 0;
        for (JsonElement item : all) {
            if (item == null || !item.isJsonObject()) continue;
            JsonObject existing = item.getAsJsonObject();
            if (!existing.has("id") || !existing.get("id").isJsonPrimitive() || !existing.get("id").getAsJsonPrimitive().isString()) continue;
            if (!id.equals(existing.get("id").getAsString())) continue;
            if (!existing.has("version") || !existing.get("version").isJsonPrimitive() || !existing.get("version").getAsJsonPrimitive().isNumber()) continue;
            try { latest = Math.max(latest, integerValue(existing.get("version"), "版本")); } catch (BusinessException ignored) {}
        }
        int next;
        if (latest == 0) {
            if (incomingVersion != 0) throw new BusinessException(409, "新建工作流版本号须为 0");
            next = 1;
        } else {
            if (incomingVersion != latest) throw new BusinessException(409, "工作流已在其他窗口更新，请刷新后重试。");
            next = latest + 1;
        }
        incoming.addProperty("version", next);
        all.add(incoming);
    }

    JsonObject resolveWorkflowForCreate(JsonObject state, String workflowId, int workflowVersion) {
        if (workflowId == null || workflowId.isBlank() || workflowId.length() > 64) throw bad("工作流 ID 无效");
        if (!workflowId.matches("[A-Za-z0-9._-]+") || WorkflowLibrary.FORBIDDEN_KEYS.contains(workflowId)) throw bad("工作流 ID 无效");
        if (workflowVersion < 1) throw bad("工作流版本无效");
        WorkflowLibrary lib = library();
        JsonObject source = null;
        boolean preset = lib.presets.containsKey(workflowId);
        if (preset) {
            JsonObject candidate = lib.presets.get(workflowId);
            if (candidate != null && integerValue(candidate.get("version"), "版本") == workflowVersion) source = candidate;
        } else if (state.has("workflows") && state.get("workflows").isJsonArray()) {
            for (JsonElement item : state.getAsJsonArray("workflows")) {
                if (item == null || !item.isJsonObject()) continue;
                JsonObject record = item.getAsJsonObject();
                if (!record.has("id") || !record.has("version")) continue;
                if (!workflowId.equals(record.get("id").getAsString())) continue;
                if (!record.get("version").isJsonPrimitive() || !record.get("version").getAsJsonPrimitive().isNumber()) continue;
                if (integerValue(record.get("version"), "版本") == workflowVersion) {
                    source = record;
                    break;
                }
            }
        }
        if (source == null) throw bad("所选工作流或版本不存在");
        JsonObject normalized = WorkflowValidator.validateWorkflow(source, lib.components, nodes, agents,
                modelIds(state), textModelIds(state), !preset, lib.presets.keySet());
        if (integerValue(normalized.get("version"), "版本") != workflowVersion) throw bad("所选工作流版本无效");
        return normalized.deepCopy();
    }

    // ===== 专业步骤执行 =====

    void runStep(JsonObject state, JsonObject project, JsonObject payload) {
        if (payload == null) throw bad("缺少运行步骤参数");
        for (String key : payload.keySet()) if (!RUN_KEYS.contains(key)) throw bad("运行步骤参数包含未知字段：" + key);
        String stepId = requiredString(payload, "stepId", 64, "步骤 ID");
        if (!WorkflowValidator.SAFE_ID.matcher(stepId).matches() || WorkflowLibrary.FORBIDDEN_KEYS.contains(stepId)) throw bad("步骤 ID 无效");
        String text = optionalString(payload, "text", 200000, "步骤内容");
        boolean confirmed = payload.has("confirmed") && bool(payload, "confirmed");
        if (!active(project)) throw new BusinessException(409, "项目当前不是进行中，不能运行工作流步骤");
        JsonObject workflow = workflow(project);
        if (workflow == null) throw new BusinessException(409, "当前作品未选择工作流");
        WorkflowLibrary lib = library();
        Map<String, JsonObject> stepMap = stepMap(workflow);
        JsonObject step = stepMap.get(stepId);
        if (step == null) throw bad("工作流步骤不存在或不属于当前作品");
        JsonObject component = component(lib, step);
        String kind = component.get("kind").getAsString();
        String componentId = component.get("id").getAsString();
        if ("NODE".equals(kind)) throw new BusinessException(409, "固定节点须在工作台完成，不能用运行步骤接口替代");
        // 运行内容（普通/人工步骤）不得保存疑似密钥、令牌或认证头；拒绝信息不回显原文。
        if (WorkflowValidator.looksLikeCredential(text)) throw bad("步骤内容包含疑似凭据，请移除后再提交");

        reconcile(project);
        JsonObject results = ensureObject(project, "workflowResults");
        JsonObject previous = resultOf(project, stepId);
        JsonObject expectedDependencies = dependencyVersions(project, stepMap, lib, step);
        if (!applicable(step, project)) {
            int revision = (previous == null ? 0 : intOr(previous, "revision", 0)) + 1;
            String preserved = previous != null && previous.has("text") && previous.get("text").isJsonPrimitive() ? previous.get("text").getAsString() : "";
            JsonObject skipped = outcome("SKIPPED", preserved, conditionSkipReason(condition(step)), expectedDependencies, revision);
            if (previous != null && sameOutcome(previous, skipped)) return;
            savePrevious(project, stepId, previous);
            results.add(stepId, skipped);
            invalidateAnchorNodeIfCompleted(project, component.get("nodeId").getAsString());
            reconcile(project);
            return;
        }
        for (JsonElement dep : step.getAsJsonArray("dependsOn")) {
            requireDependencyReady(project, stepMap, lib, dep.getAsString());
        }
        String finalText;
        if ("INPUT".equals(kind)) {
            if (text.isBlank()) throw bad("请填写步骤内容");
            if ("market.input".equals(componentId)) {
                finalText = WorkflowFinance.execute(componentId, text, 5);
            } else {
                finalText = text;
            }
        } else if ("REVIEW".equals(kind)) {
            if (text.isBlank()) throw bad("请填写审核确认说明");
            if (!confirmed) throw bad("审核步骤须确认后才能提交");
            finalText = text;
        } else if ("PROGRAM".equals(kind)) {
            if (!text.isEmpty()) throw bad("计算步骤由服务端生成，不能提交结果");
            if (!Set.of("market.indicators", "market.chart").contains(componentId)) throw bad("该专业计算组件暂无服务端执行器");
            String expectedUpstream = "market.indicators".equals(componentId) ? "market.input" : "market.indicators";
            JsonArray deps = step.getAsJsonArray("dependsOn");
            if (deps.size() != 1) throw new BusinessException(409, "专业计算步骤依赖配置无效");
            String depId = deps.get(0).getAsString();
            JsonObject dep = stepMap.get(depId);
            if (dep == null || !expectedUpstream.equals(component(lib, dep).get("id").getAsString())) {
                throw new BusinessException(409, "专业计算步骤上游组件无效");
            }
            JsonObject depResult = resultOf(project, depId);
            if (depResult == null || !"COMPLETED".equals(status(depResult))) throw new BusinessException(409, "上游专业步骤尚未完成");
            int period = step.has("period") ? integerValue(step.get("period"), "指标周期") : 5;
            if (period < 2 || period > 60) throw bad("指标周期须为 2..60");
            finalText = WorkflowFinance.execute(componentId, depResult.get("text").getAsString(), period);
            if (finalText == null || finalText.isBlank()) throw bad("专业计算未返回有效结果");
        } else {
            throw bad("不支持的工作流组件类型");
        }
        int revision = (previous == null ? 0 : intOr(previous, "revision", 0)) + 1;
        JsonObject result = outcome("COMPLETED", finalText, null, expectedDependencies, revision);
        // 相同输入重复运行不推进结果版本、不写历史，也不向下游制造多余失效。
        if (previous != null && sameOutcome(previous, result)) return;
        savePrevious(project, stepId, previous);
        results.add(stepId, result);
        invalidateAnchorNodeIfCompleted(project, component.get("nodeId").getAsString());
        reconcile(project);
    }

    private static JsonObject outcome(String status, String text, String reason, JsonObject dependencies, int revision) {
        JsonObject result = new JsonObject();
        result.addProperty("status", status);
        result.addProperty("revision", revision);
        result.addProperty("text", text);
        result.addProperty("updatedAt", now());
        result.add("dependencies", dependencies.deepCopy());
        if (reason != null) result.addProperty("reason", reason);
        return result;
    }

    private static boolean sameOutcome(JsonObject previous, JsonObject candidate) {
        if (!status(previous).equals(status(candidate))) return false;
        String previousText = previous.has("text") && previous.get("text").isJsonPrimitive() ? previous.get("text").getAsString() : "";
        String candidateText = candidate.has("text") && candidate.get("text").isJsonPrimitive() ? candidate.get("text").getAsString() : "";
        if (!previousText.equals(candidateText)) return false;
        if (!reason(previous).equals(reason(candidate))) return false;
        JsonObject left = previous.has("dependencies") && previous.get("dependencies").isJsonObject() ? previous.getAsJsonObject("dependencies") : new JsonObject();
        JsonObject right = candidate.has("dependencies") && candidate.get("dependencies").isJsonObject() ? candidate.getAsJsonObject("dependencies") : new JsonObject();
        return left.equals(right);
    }

    // 覆盖或变更前保存历史 deepCopy；workflowHistory 的 stepId 键始终保持升序，数组按 revision 升序。
    private void savePrevious(JsonObject project, String stepId, JsonObject previous) {
        if (previous == null) return;
        JsonObject history = project.has("workflowHistory") && project.get("workflowHistory").isJsonObject()
                ? project.getAsJsonObject("workflowHistory") : new JsonObject();
        JsonArray entries;
        if (history.has(stepId) && history.get(stepId).isJsonArray()) {
            entries = history.getAsJsonArray(stepId);
        } else {
            entries = new JsonArray();
            history.add(stepId, entries);
        }
        entries.add(previous.deepCopy());
        List<JsonElement> sortedEntries = new ArrayList<>();
        for (JsonElement entry : entries) sortedEntries.add(entry);
        sortedEntries.sort(Comparator.comparingInt(entry -> entry.isJsonObject() ? intOr(entry.getAsJsonObject(), "revision", 0) : 0));
        JsonArray orderedEntries = new JsonArray();
        for (JsonElement entry : sortedEntries) orderedEntries.add(entry);
        history.add(stepId, orderedEntries);
        List<String> keys = new ArrayList<>(history.keySet());
        Collections.sort(keys);
        JsonObject ordered = new JsonObject();
        for (String key : keys) ordered.add(key, history.get(key));
        project.add("workflowHistory", ordered);
    }

    private void requireDependencyReady(JsonObject project, Map<String, JsonObject> stepMap, WorkflowLibrary lib, String depId) {
        JsonObject dep = stepMap.get(depId);
        if (dep == null) throw new BusinessException(409, "工作流依赖步骤不存在：" + depId);
        JsonObject depComponent = component(lib, dep);
        String depName = dep.has("name") && dep.get("name").isJsonPrimitive() ? dep.get("name").getAsString() : depId;
        if ("NODE".equals(depComponent.get("kind").getAsString())) {
            String nodeId = depComponent.get("nodeId").getAsString();
            JsonObject node = node(project, nodeId);
            String nodeStatus = node == null ? "" : statusOfNode(node);
            if (!Set.of("COMPLETED", "SKIPPED").contains(nodeStatus)) {
                if ("NEEDS_REVALIDATION".equals(nodeStatus)) throw new BusinessException(409, "上游固定节点 " + nodeId + " 需重新验证");
                throw new BusinessException(409, "请先完成上游固定节点 " + nodeId);
            }
            return;
        }
        JsonObject result = resultOf(project, depId);
        if (result == null) throw new BusinessException(409, "请先完成上游工作流步骤「" + depName + "」");
        String status = status(result);
        if ("NEEDS_REVALIDATION".equals(status)) throw new BusinessException(409, "上游工作流步骤「" + depName + "」已过期，请先重新运行");
        if ("COMPLETED".equals(status)) return;
        if ("SKIPPED".equals(status) && recordedSkip(dep, result, project)) return;
        throw new BusinessException(409, "上游工作流步骤「" + depName + "」尚未完成");
    }

    // ===== 失效传播与平台条件协调 =====

    boolean reconcile(JsonObject project) {
        JsonObject workflow = workflow(project);
        if (workflow == null) return false;
        WorkflowLibrary lib = library();
        Map<String, JsonObject> stepMap = stepMap(workflow);
        boolean anyChanged = false;
        for (int iteration = 0; iteration < 256; iteration++) {
            boolean changed = false;
            JsonObject results = ensureObject(project, "workflowResults");
            for (JsonObject step : stepMap.values()) {
                JsonObject component = component(lib, step);
                String kind = component.get("kind").getAsString();
                if ("NODE".equals(kind)) continue;
                String stepId = step.get("id").getAsString();
                boolean applicable = applicable(step, project);
                JsonObject result = resultOf(project, stepId);
                if (!applicable) {
                    if (result == null) {
                        JsonObject skipped = new JsonObject();
                        skipped.addProperty("status", "SKIPPED");
                        skipped.addProperty("revision", 1);
                        skipped.addProperty("text", "");
                        skipped.addProperty("updatedAt", now());
                        skipped.add("dependencies", dependencyVersions(project, stepMap, lib, step));
                        skipped.addProperty("reason", conditionSkipReason(condition(step)));
                        results.add(stepId, skipped);
                        changed = true;
                        invalidateAnchorNodeIfCompleted(project, component.get("nodeId").getAsString());
                    } else if (!("SKIPPED".equals(status(result)) && isConditionSkipReason(reason(result)))) {
                        savePrevious(project, stepId, result);
                        String preserved = result.has("text") && result.get("text").isJsonPrimitive() ? result.get("text").getAsString() : "";
                        int revision = intOr(result, "revision", 0) + 1;
                        result.addProperty("status", "SKIPPED");
                        result.addProperty("revision", revision);
                        result.addProperty("text", preserved);
                        result.addProperty("updatedAt", now());
                        result.add("dependencies", dependencyVersions(project, stepMap, lib, step));
                        result.addProperty("reason", conditionSkipReason(condition(step)));
                        changed = true;
                        invalidateAnchorNodeIfCompleted(project, component.get("nodeId").getAsString());
                    }
                } else if (result != null && "SKIPPED".equals(status(result)) && isConditionSkipReason(reason(result))) {
                    savePrevious(project, stepId, result);
                    result.addProperty("status", "NEEDS_REVALIDATION");
                    result.addProperty("updatedAt", now());
                    result.addProperty("reason", "平台条件已变化，需重新运行");
                    changed = true;
                    invalidateAnchorNodeIfCompleted(project, component.get("nodeId").getAsString());
                }
            }
            for (JsonObject step : stepMap.values()) {
                JsonObject component = component(lib, step);
                if ("NODE".equals(component.get("kind").getAsString())) continue;
                String stepId = step.get("id").getAsString();
                JsonObject result = resultOf(project, stepId);
                if (result == null) continue;
                String status = status(result);
                if ("NEEDS_REVALIDATION".equals(status)) continue;
                boolean applicable = applicable(step, project);
                if ("SKIPPED".equals(status)) {
                    if (applicable(step, project) || !recordedSkip(step, result, project)) {
                        savePrevious(project, stepId, result);
                        result.addProperty("status", "NEEDS_REVALIDATION");
                        result.addProperty("updatedAt", now());
                        result.addProperty("reason", "上游材料或平台条件已变化，需重新运行");
                        changed = true;
                        invalidateAnchorNodeIfCompleted(project, component.get("nodeId").getAsString());
                    }
                    continue;
                }
                boolean valid = "COMPLETED".equals(status) && applicable
                        && dependenciesSatisfied(project, stepMap, lib, step, result);
                if (!valid) {
                    savePrevious(project, stepId, result);
                    result.addProperty("status", "NEEDS_REVALIDATION");
                    result.addProperty("updatedAt", now());
                    result.addProperty("reason", "上游材料或平台条件已变化，需重新运行");
                    changed = true;
                    invalidateAnchorNodeIfCompleted(project, component.get("nodeId").getAsString());
                }
            }
            // 已完成固定节点额外保存的工作流图上游版本（含 INPUT→NODE、NODE→NODE、同锚点前置材料）必须复核。
            if (reconcileNodeWorkflowDependencies(project, stepMap, lib)) changed = true;
            // 材料过期或缺失时，相关固定节点若已完成必须降级并向下游传播。
            for (JsonObject step : stepMap.values()) {
                JsonObject component = component(lib, step);
                if ("NODE".equals(component.get("kind").getAsString())) continue;
                String stepId = step.get("id").getAsString();
                JsonObject result = resultOf(project, stepId);
                JsonObject node = node(project, component.get("nodeId").getAsString());
                if (node == null || !"COMPLETED".equals(statusOfNode(node))) continue;
                if (!professionalSatisfied(project, step, stepMap, lib, result)) {
                    node.addProperty("status", "NEEDS_REVALIDATION");
                    invalidateNodes(project, component.get("nodeId").getAsString());
                    changed = true;
                }
            }
            if (!changed) break;
            anyChanged = true;
        }
        return anyChanged;
    }

    private boolean professionalSatisfied(JsonObject project, JsonObject step, Map<String, JsonObject> stepMap,
                                          WorkflowLibrary lib, JsonObject result) {
        if (result == null) return false;
        String status = status(result);
        if ("SKIPPED".equals(status)) return recordedSkip(step, result, project);
        if (!"COMPLETED".equals(status)) return false;
        if (!applicable(step, project)) return false;
        return dependenciesSatisfied(project, stepMap, lib, step, result);
    }

    private boolean dependenciesSatisfied(JsonObject project, Map<String, JsonObject> stepMap, WorkflowLibrary lib,
                                          JsonObject step, JsonObject result) {
        if (!result.has("dependencies") || !result.get("dependencies").isJsonObject()) return false;
        JsonObject stored = result.getAsJsonObject("dependencies");
        JsonObject expected = dependencyVersions(project, stepMap, lib, step);
        if (stored.size() != expected.size()) return false;
        for (var entry : expected.entrySet()) {
            JsonElement value = stored.get(entry.getKey());
            if (value == null || !value.isJsonPrimitive() || !value.getAsJsonPrimitive().isNumber()) return false;
            try {
                if (integerValue(value, "依赖版本") != entry.getValue().getAsInt()) return false;
            } catch (RuntimeException e) {
                return false;
            }
        }
        for (JsonElement depElement : step.getAsJsonArray("dependsOn")) {
            String depId = depElement.getAsString();
            if (!dependencyStepSatisfied(project, stepMap, lib, depId)) return false;
        }
        return true;
    }

    private boolean dependencyStepSatisfied(JsonObject project, Map<String, JsonObject> stepMap, WorkflowLibrary lib, String depId) {
        JsonObject dep = stepMap.get(depId);
        if (dep == null) return false;
        JsonObject depComponent = component(lib, dep);
        if ("NODE".equals(depComponent.get("kind").getAsString())) {
            JsonObject node = node(project, depComponent.get("nodeId").getAsString());
            return node != null && Set.of("COMPLETED", "SKIPPED").contains(statusOfNode(node));
        }
        JsonObject depResult = resultOf(project, depId);
        if (depResult == null) return false;
        String status = status(depResult);
        if ("COMPLETED".equals(status)) return true;
        return "SKIPPED".equals(status) && recordedSkip(dep, depResult, project);
    }

    private JsonObject dependencyVersions(JsonObject project, Map<String, JsonObject> stepMap, WorkflowLibrary lib, JsonObject step) {
        JsonObject versions = new JsonObject();
        for (JsonElement depElement : step.getAsJsonArray("dependsOn")) {
            String depId = depElement.getAsString();
            JsonObject dep = stepMap.get(depId);
            if (dep == null) {
                versions.addProperty(depId, 0);
                continue;
            }
            JsonObject depComponent = component(lib, dep);
            if ("NODE".equals(depComponent.get("kind").getAsString())) {
                JsonObject node = node(project, depComponent.get("nodeId").getAsString());
                versions.addProperty(depId, node == null ? 0 : intOr(node, "revision", 0));
            } else {
                JsonObject depResult = resultOf(project, depId);
                versions.addProperty(depId, depResult == null ? 0 : intOr(depResult, "revision", 0));
            }
        }
        return versions;
    }

    private void invalidateAnchorNodeIfCompleted(JsonObject project, String nodeId) {
        JsonObject node = node(project, nodeId);
        if (node == null || !"COMPLETED".equals(statusOfNode(node))) return;
        node.addProperty("status", "NEEDS_REVALIDATION");
        invalidateNodes(project, nodeId);
    }

    private static void invalidateNodes(JsonObject project, String key) {
        JsonObject nodes = project.getAsJsonObject("nodes");
        if (nodes == null) return;
        Set<String> changed = new HashSet<>();
        changed.add(key);
        boolean again = true;
        while (again) {
            again = false;
            for (var entry : nodes.entrySet()) {
                JsonObject state = entry.getValue().getAsJsonObject();
                if (changed.contains(entry.getKey()) || !"COMPLETED".equals(statusOfNode(state))) continue;
                JsonObject dependencies = state.has("dependencies") && state.get("dependencies").isJsonObject()
                        ? state.getAsJsonObject("dependencies") : null;
                if (dependencies == null) continue;
                boolean affected = dependencies.keySet().stream().anyMatch(changed::contains);
                if (affected) {
                    state.addProperty("status", "NEEDS_REVALIDATION");
                    changed.add(entry.getKey());
                    again = true;
                }
            }
        }
    }

    // 工作流固定节点完成时，额外快照实际图上游版本（与 catalog 原依赖 node.dependencies 分开保存）。
    void snapshotNodeDependencies(JsonObject project, String nodeId) {
        JsonObject workflow = workflow(project);
        if (workflow == null) return;
        JsonObject node = node(project, nodeId);
        if (node == null) return;
        WorkflowLibrary lib = library();
        Map<String, JsonObject> stepMap = stepMap(workflow);
        Map<String, Integer> versions = nodeWorkflowUpstream(project, stepMap, lib, nodeId);
        if (versions.isEmpty()) {
            node.remove("workflowDependencies");
            return;
        }
        JsonObject snapshot = new JsonObject();
        for (var entry : versions.entrySet()) snapshot.addProperty(entry.getKey(), entry.getValue());
        node.add("workflowDependencies", snapshot);
    }

    private boolean reconcileNodeWorkflowDependencies(JsonObject project, Map<String, JsonObject> stepMap, WorkflowLibrary lib) {
        if (!project.has("nodes") || !project.get("nodes").isJsonObject()) return false;
        boolean changed = false;
        for (var entry : project.getAsJsonObject("nodes").entrySet()) {
            JsonObject node = entry.getValue().isJsonObject() ? entry.getValue().getAsJsonObject() : null;
            if (node == null || !"COMPLETED".equals(statusOfNode(node))) continue;
            if (!node.has("workflowDependencies") || !node.get("workflowDependencies").isJsonObject()) continue;
            JsonObject stored = node.getAsJsonObject("workflowDependencies");
            Map<String, Integer> expected = nodeWorkflowUpstream(project, stepMap, lib, entry.getKey());
            boolean valid = stored.size() == expected.size();
            if (valid) {
                for (var dep : expected.entrySet()) {
                    JsonElement value = stored.get(dep.getKey());
                    if (value == null || !value.isJsonPrimitive() || !value.getAsJsonPrimitive().isNumber()) {
                        valid = false;
                        break;
                    }
                    try {
                        if (integerValue(value, "工作流依赖版本") != dep.getValue()) {
                            valid = false;
                            break;
                        }
                    } catch (RuntimeException e) {
                        valid = false;
                        break;
                    }
                }
            }
            if (valid) {
                for (String stepId : expected.keySet()) {
                    if (!dependencyStepSatisfied(project, stepMap, lib, stepId)) {
                        valid = false;
                        break;
                    }
                }
            }
            if (!valid) {
                node.addProperty("status", "NEEDS_REVALIDATION");
                invalidateNodes(project, entry.getKey());
                changed = true;
            }
        }
        return changed;
    }

    private Map<String, Integer> nodeWorkflowUpstream(JsonObject project, Map<String, JsonObject> stepMap,
                                                       WorkflowLibrary lib, String nodeId) {
        Map<String, Integer> versions = new LinkedHashMap<>();
        for (JsonObject step : stepMap.values()) {
            JsonObject component = component(lib, step);
            if (!nodeId.equals(component.get("nodeId").getAsString())) continue;
            if ("NODE".equals(component.get("kind").getAsString())) {
                for (JsonElement dep : step.getAsJsonArray("dependsOn")) {
                    putUpstreamVersion(project, stepMap, lib, versions, dep.getAsString());
                }
            } else {
                // 同锚点 INPUT/PROGRAM/REVIEW 是固定节点的隐式前置材料，同样属于实际图上游。
                putUpstreamVersion(project, stepMap, lib, versions, step.get("id").getAsString());
            }
        }
        return versions;
    }

    private void putUpstreamVersion(JsonObject project, Map<String, JsonObject> stepMap, WorkflowLibrary lib,
                                    Map<String, Integer> versions, String stepId) {
        if (versions.containsKey(stepId)) return;
        JsonObject dep = stepMap.get(stepId);
        if (dep == null) {
            versions.put(stepId, 0);
            return;
        }
        JsonObject depComponent = component(lib, dep);
        if ("NODE".equals(depComponent.get("kind").getAsString())) {
            JsonObject depNode = node(project, depComponent.get("nodeId").getAsString());
            versions.put(stepId, depNode == null ? 0 : intOr(depNode, "revision", 0));
        } else {
            JsonObject result = resultOf(project, stepId);
            versions.put(stepId, result == null ? 0 : intOr(result, "revision", 0));
        }
    }

    // ===== 服务端阻塞 =====

    List<String> blockers(JsonObject project, String nodeId) {
        JsonObject workflow = workflow(project);
        if (workflow == null) return List.of();
        WorkflowLibrary lib = library();
        Map<String, JsonObject> stepMap = stepMap(workflow);
        Set<String> reasons = new LinkedHashSet<>();
        for (JsonObject step : stepMap.values()) {
            JsonObject component = component(lib, step);
            if (!nodeId.equals(component.get("nodeId").getAsString())) continue;
            String stepName = step.get("name").getAsString();
            String kind = component.get("kind").getAsString();
            if (!"NODE".equals(kind)) {
                JsonObject result = resultOf(project, step.get("id").getAsString());
                if (professionalSatisfied(project, step, stepMap, lib, result)) continue;
                String condition = condition(step);
                if (result == null && !"ALWAYS".equals(condition) && !applicable(step, project)) {
                    reasons.add("工作流步骤「" + stepName + "」在平台条件 " + condition + " 下不适用，请记录不适用理由");
                } else if (result != null && "NEEDS_REVALIDATION".equals(status(result))) {
                    reasons.add("工作流步骤「" + stepName + "」需重新验证");
                } else if (result != null && "SKIPPED".equals(status(result)) && !recordedSkip(step, result, project)) {
                    reasons.add("工作流步骤「" + stepName + "」的不适用记录无效");
                } else if (result != null && "COMPLETED".equals(status(result))) {
                    reasons.add("工作流步骤「" + stepName + "」需重新验证");
                } else {
                    reasons.add("工作流步骤「" + stepName + "」尚未完成");
                }
            } else {
                for (JsonElement depElement : step.getAsJsonArray("dependsOn")) {
                    String depId = depElement.getAsString();
                    JsonObject dep = stepMap.get(depId);
                    if (dep == null) {
                        reasons.add("工作流节点步骤「" + stepName + "」依赖不存在：" + depId);
                        continue;
                    }
                    JsonObject depComponent = component(lib, dep);
                    if (!"NODE".equals(depComponent.get("kind").getAsString())
                            && nodeId.equals(depComponent.get("nodeId").getAsString())) continue;
                    if (!dependencyStepSatisfied(project, stepMap, lib, depId)) {
                        reasons.add("工作流节点步骤「" + stepName + "」等待依赖「" + dep.get("name").getAsString() + "」");
                    }
                }
            }
        }
        return new ArrayList<>(reasons);
    }

    // ===== Agent 上下文、角色与模型覆盖 =====

    String effectiveRole(JsonObject project, JsonObject node) {
        String original = node.get("agentRole").getAsString();
        JsonObject workflow = workflow(project);
        if (workflow == null) return original;
        JsonObject step = nodeStep(workflow, node.get("id").getAsString());
        if (step == null || !step.has("agentRole") || step.get("agentRole").getAsString().isBlank()) return original;
        String role = step.get("agentRole").getAsString();
        if (!agents.containsKey(role)) throw new BusinessException(409, "工作流指定的节点角色不存在");
        String nodeId = node.get("id").getAsString();
        if ("N17".equals(nodeId) && !"FACT_CHECK".equals(role)) {
            throw new BusinessException(409, "N17 实际验证必须由 FACT_CHECK 角色执行，不能通过工作流更换角色");
        }
        if (WorkflowValidator.MEDIA_ROLES.contains(original) && !original.equals(role)) {
            throw new BusinessException(409, "媒体质检节点不能通过工作流更换角色");
        }
        return role;
    }

    JsonObject workerModelOverride(JsonObject state, JsonObject project, JsonObject node) {
        JsonObject workflow = workflow(project);
        if (workflow == null) return null;
        JsonObject step = nodeStep(workflow, node.get("id").getAsString());
        if (step == null || !step.has("modelId") || step.get("modelId").getAsString().isBlank()) return null;
        String modelId = step.get("modelId").getAsString();
        JsonObject model = null;
        JsonArray models = state.has("models") && state.get("models").isJsonArray() ? state.getAsJsonArray("models") : new JsonArray();
        for (JsonElement item : models) {
            if (item == null || !item.isJsonObject()) continue;
            JsonObject candidate = item.getAsJsonObject();
            if (candidate.has("id") && candidate.get("id").isJsonPrimitive() && modelId.equals(candidate.get("id").getAsString())) {
                model = candidate;
                break;
            }
        }
        if (model == null) throw new BusinessException(409, "工作流指定的模型不存在：" + modelId);
        boolean textCapable = false;
        if (model.has("capabilities") && model.get("capabilities").isJsonArray()) {
            for (JsonElement cap : model.getAsJsonArray("capabilities")) {
                if (cap != null && cap.isJsonPrimitive() && "TEXT_REASONING".equals(cap.getAsString())) {
                    textCapable = true;
                    break;
                }
            }
        }
        if (!textCapable) throw new BusinessException(409, "工作流指定的模型不支持文字推理：" + modelId);
        return model.deepCopy();
    }

    JsonObject agentInput(JsonObject state, JsonObject project, JsonObject node) {
        JsonObject workflow = workflow(project);
        if (workflow == null) return null;
        WorkflowLibrary lib = library();
        Map<String, JsonObject> stepMap = stepMap(workflow);
        String nodeId = node.get("id").getAsString();
        Set<String> relevant = new LinkedHashSet<>();
        for (JsonObject step : stepMap.values()) {
            JsonObject component = component(lib, step);
            if (nodeId.equals(component.get("nodeId").getAsString())) relevant.add(step.get("id").getAsString());
        }
        if (relevant.isEmpty()) return null;
        ArrayDeque<String> queue = new ArrayDeque<>(relevant);
        while (!queue.isEmpty()) {
            String current = queue.removeFirst();
            JsonObject step = stepMap.get(current);
            if (step == null) continue;
            for (JsonElement dep : step.getAsJsonArray("dependsOn")) {
                String depId = dep.getAsString();
                if (relevant.add(depId)) queue.addLast(depId);
            }
            JsonObject component = component(lib, step);
            // 上游 NODE 步骤的隐式同锚点前置专业材料同样属于它实际的图上游，一并带入证据闭包。
            if ("NODE".equals(component.get("kind").getAsString())) {
                String anchor = component.get("nodeId").getAsString();
                for (JsonObject candidate : stepMap.values()) {
                    JsonObject candidateComponent = component(lib, candidate);
                    if (!"NODE".equals(candidateComponent.get("kind").getAsString())
                            && anchor.equals(candidateComponent.get("nodeId").getAsString())) {
                        String candidateId = candidate.get("id").getAsString();
                        if (relevant.add(candidateId)) queue.addLast(candidateId);
                    }
                }
            }
        }
        JsonObject context = new JsonObject();
        JsonObject meta = new JsonObject();
        for (String field : List.of("id", "name", "description", "version", "baseTemplate")) {
            if (workflow.has(field)) meta.add(field, workflow.get(field).deepCopy());
        }
        context.add("workflow", meta);
        context.addProperty("nodeId", nodeId);
        JsonArray steps = new JsonArray();
        for (JsonObject step : stepMap.values()) {
            String stepId = step.get("id").getAsString();
            if (!relevant.contains(stepId)) continue;
            JsonObject component = component(lib, step);
            JsonObject descriptor = new JsonObject();
            descriptor.addProperty("id", stepId);
            descriptor.addProperty("componentId", component.get("id").getAsString());
            descriptor.addProperty("componentVersion", intOr(component, "version", 1));
            descriptor.addProperty("componentName", component.get("name").getAsString());
            descriptor.addProperty("kind", component.get("kind").getAsString());
            descriptor.addProperty("nodeId", component.get("nodeId").getAsString());
            descriptor.addProperty("name", step.get("name").getAsString());
            if (step.has("condition")) descriptor.add("condition", step.get("condition").deepCopy());
            for (String optional : List.of("prompt", "source", "agentRole", "modelId", "period")) {
                if (step.has(optional)) descriptor.add(optional, step.get(optional).deepCopy());
            }
            if ("NODE".equals(component.get("kind").getAsString())) {
                JsonObject evidence = nodeStepEvidence(project, component);
                if (evidence != null) descriptor.add("result", evidence);
            } else {
                JsonObject result = resultOf(project, stepId);
                if (result != null) {
                    // 只向 Agent 提供当前已完成证据的正文；不适用或过期结果不携带旧正文，也绝不传入历史数组。
                    JsonObject evidence = result.deepCopy();
                    if (!"COMPLETED".equals(status(result))) evidence.remove("text");
                    sanitizeEvidenceText(evidence);
                    descriptor.add("result", evidence);
                }
            }
            steps.add(descriptor);
        }
        context.add("steps", steps);
        return context;
    }

    private JsonObject nodeStepEvidence(JsonObject project, JsonObject component) {
        JsonObject anchor = node(project, component.get("nodeId").getAsString());
        if (anchor == null) return null;
        String nodeStatus = statusOfNode(anchor);
        if (!Set.of("COMPLETED", "SKIPPED", "NEEDS_REVALIDATION").contains(nodeStatus)) return null;
        JsonObject evidence = new JsonObject();
        evidence.addProperty("status", nodeStatus);
        evidence.addProperty("revision", intOr(anchor, "revision", 0));
        if ("COMPLETED".equals(nodeStatus)) {
            String text = anchor.has("output") && anchor.get("output").isJsonPrimitive() ? anchor.get("output").getAsString() : "";
            evidence.addProperty("text", text);
            sanitizeEvidenceText(evidence);
            if (anchor.has("updatedAt")) evidence.add("updatedAt", anchor.get("updatedAt").deepCopy());
            JsonObject dependencies = anchor.has("dependencies") && anchor.get("dependencies").isJsonObject()
                    ? anchor.getAsJsonObject("dependencies").deepCopy() : new JsonObject();
            evidence.add("dependencies", dependencies);
        } else {
            evidence.add("dependencies", new JsonObject());
            if (anchor.has("updatedAt")) evidence.add("updatedAt", anchor.get("updatedAt").deepCopy());
            if ("SKIPPED".equals(nodeStatus)) {
                if (anchor.has("skipReason") && anchor.get("skipReason").isJsonPrimitive()) {
                    evidence.addProperty("reason", anchor.get("skipReason").getAsString());
                }
            } else {
                evidence.addProperty("reason", "固定节点需重新验证");
            }
        }
        return evidence;
    }

    // 已完成证据若命中疑似凭据模式则移除正文，避免把旧数据中的密钥/令牌送入 Agent。
    private static void sanitizeEvidenceText(JsonObject evidence) {
        if (!evidence.has("text") || !evidence.get("text").isJsonPrimitive()) return;
        String text = evidence.get("text").getAsString();
        if (WorkflowValidator.looksLikeCredential(text)) evidence.remove("text");
    }

    private JsonObject nodeStep(JsonObject workflow, String nodeId) {
        WorkflowLibrary lib = library();
        if (!workflow.has("steps") || !workflow.get("steps").isJsonArray()) return null;
        for (JsonElement element : workflow.getAsJsonArray("steps")) {
            if (element == null || !element.isJsonObject()) continue;
            JsonObject step = element.getAsJsonObject();
            if (!step.has("componentId")) continue;
            JsonObject component = lib.components.get(step.get("componentId").getAsString());
            if (component != null && "NODE".equals(component.get("kind").getAsString())
                    && nodeId.equals(component.get("nodeId").getAsString())) return step;
        }
        return null;
    }

    // ===== 通用辅助 =====

    private boolean recordedSkip(JsonObject step, JsonObject result, JsonObject project) {
        if (result == null || !"SKIPPED".equals(status(result))) return false;
        String condition = condition(step);
        if ("ALWAYS".equals(condition) || applicable(step, project)) return false;
        String reason = reason(result);
        return !reason.isBlank();
    }

    private boolean applicable(JsonObject step, JsonObject project) {
        String condition = condition(step);
        if ("ALWAYS".equals(condition)) return true;
        if (!project.has("platforms") || !project.get("platforms").isJsonArray()) return false;
        for (JsonElement platform : project.getAsJsonArray("platforms")) {
            if (platform != null && platform.isJsonPrimitive() && condition.equals(platform.getAsString())) return true;
        }
        return false;
    }

    private static String condition(JsonObject step) {
        return step.has("condition") && step.get("condition").isJsonPrimitive()
                ? step.get("condition").getAsString() : "ALWAYS";
    }

    private static String conditionSkipReason(String condition) {
        return CONDITION_SKIP_PREFIX + condition + "，步骤不适用";
    }

    private static boolean isConditionSkipReason(String reason) {
        return reason != null && reason.startsWith(CONDITION_SKIP_PREFIX) && reason.endsWith("，步骤不适用");
    }

    private static String reason(JsonObject result) {
        return result.has("reason") && result.get("reason").isJsonPrimitive() && result.get("reason").getAsJsonPrimitive().isString()
                ? result.get("reason").getAsString() : "";
    }

    private static String status(JsonObject result) {
        return result.has("status") && result.get("status").isJsonPrimitive() && result.get("status").getAsJsonPrimitive().isString()
                ? result.get("status").getAsString() : "";
    }

    private static String statusOfNode(JsonObject node) {
        return node.has("status") && node.get("status").isJsonPrimitive() ? node.get("status").getAsString() : "";
    }

    private static boolean active(JsonObject project) {
        return !project.has("status") || "ACTIVE".equals(project.get("status").getAsString());
    }

    private static JsonObject workflow(JsonObject project) {
        if (!project.has("workflow")) return null;
        JsonElement element = project.get("workflow");
        return element != null && element.isJsonObject() ? element.getAsJsonObject() : null;
    }

    private Map<String, JsonObject> stepMap(JsonObject workflow) {
        if (!workflow.has("steps") || !workflow.get("steps").isJsonArray()) throw new BusinessException(409, "工作流快照无效");
        Map<String, JsonObject> map = new LinkedHashMap<>();
        for (JsonElement element : workflow.getAsJsonArray("steps")) {
            if (element == null || !element.isJsonObject()) throw new BusinessException(409, "工作流快照无效");
            JsonObject step = element.getAsJsonObject();
            if (!step.has("id") || !step.get("id").isJsonPrimitive()) throw new BusinessException(409, "工作流快照无效");
            map.put(step.get("id").getAsString(), step);
        }
        return map;
    }

    private JsonObject component(WorkflowLibrary lib, JsonObject step) {
        String componentId = step.get("componentId").getAsString();
        JsonObject component = lib.components.get(componentId);
        if (component == null) throw new BusinessException(409, "工作流组件不存在：" + componentId);
        return component;
    }

    private static JsonObject resultOf(JsonObject project, String stepId) {
        if (!project.has("workflowResults") || !project.get("workflowResults").isJsonObject()) return null;
        JsonObject results = project.getAsJsonObject("workflowResults");
        if (!results.has(stepId)) return null;
        JsonElement element = results.get(stepId);
        return element != null && element.isJsonObject() ? element.getAsJsonObject() : null;
    }

    private static JsonObject node(JsonObject project, String nodeId) {
        if (!project.has("nodes") || !project.get("nodes").isJsonObject()) return null;
        JsonObject nodes = project.getAsJsonObject("nodes");
        if (!nodes.has(nodeId)) return null;
        JsonElement element = nodes.get(nodeId);
        return element != null && element.isJsonObject() ? element.getAsJsonObject() : null;
    }

    private static JsonObject ensureObject(JsonObject parent, String key) {
        if (!parent.has(key) || !parent.get(key).isJsonObject()) parent.add(key, new JsonObject());
        return parent.getAsJsonObject(key);
    }

    private static Set<String> modelIds(JsonObject state) {
        Set<String> result = new LinkedHashSet<>();
        if (state.has("models") && state.get("models").isJsonArray()) {
            for (JsonElement item : state.getAsJsonArray("models")) {
                if (item != null && item.isJsonObject() && item.getAsJsonObject().has("id") && item.getAsJsonObject().get("id").isJsonPrimitive()) {
                    result.add(item.getAsJsonObject().get("id").getAsString());
                }
            }
        }
        return result;
    }

    private static Set<String> textModelIds(JsonObject state) {
        Set<String> result = new LinkedHashSet<>();
        if (!state.has("models") || !state.get("models").isJsonArray()) return result;
        for (JsonElement item : state.getAsJsonArray("models")) {
            if (item == null || !item.isJsonObject()) continue;
            JsonObject model = item.getAsJsonObject();
            if (!model.has("id") || !model.has("capabilities") || !model.get("capabilities").isJsonArray()) continue;
            boolean capable = false;
            for (JsonElement cap : model.getAsJsonArray("capabilities")) {
                if (cap != null && cap.isJsonPrimitive() && "TEXT_REASONING".equals(cap.getAsString())) {
                    capable = true;
                    break;
                }
            }
            if (capable) result.add(model.get("id").getAsString());
        }
        return result;
    }

    private static String requiredString(JsonObject object, String key, int max, String label) {
        String value = optionalString(object, key, max, label);
        if (value.isBlank()) throw bad("请填写" + label);
        return value;
    }

    private static String optionalString(JsonObject object, String key, int max, String label) {
        if (!object.has(key) || object.get(key).isJsonNull()) return "";
        JsonElement element = object.get(key);
        if (element == null || !element.isJsonPrimitive() || !element.getAsJsonPrimitive().isString()) throw bad(label + "格式无效");
        String value = element.getAsString();
        if (value.length() > max) throw bad(label + "内容过长");
        return value;
    }

    private static boolean bool(JsonObject object, String key) {
        JsonElement element = object.get(key);
        if (element == null || !element.isJsonPrimitive() || !element.getAsJsonPrimitive().isBoolean()) throw bad(key + " 须为布尔值");
        return element.getAsBoolean();
    }

    private static int integerValue(JsonElement element, String label) {
        if (element == null || !element.isJsonPrimitive() || !element.getAsJsonPrimitive().isNumber()) throw bad(label + "须为整数");
        try {
            return new BigDecimal(element.toString()).intValueExact();
        } catch (RuntimeException e) {
            throw bad(label + "须为整数");
        }
    }

    private static int intOr(JsonObject object, String key, int fallback) {
        if (!object.has(key)) return fallback;
        try { return integerValue(object.get(key), key); } catch (BusinessException e) { return fallback; }
    }

    private static String now() {
        return Instant.now().toString();
    }

    private static BusinessException bad(String message) {
        return new BusinessException(400, message);
    }
}
