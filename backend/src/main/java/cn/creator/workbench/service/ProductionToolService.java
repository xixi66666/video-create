package cn.creator.workbench.service;

import cn.creator.workbench.api.WorkspaceCommand;
import cn.creator.workbench.persistence.MediaRecord;
import com.google.gson.*;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.io.IOException;
import java.io.InputStream;
import java.time.Instant;
import java.util.*;

/**
 * 火宝短剧、LTX 自托管运行端、Kitsu/Zou 的制作工具集成服务。
 *
 * <p>外部服务只持有各自的操作副本；正式草稿、候选、任务与审片回传仍写入
 * workspace_document / visual_generation_job 等现有持久化路径。所有会修改作品的操作
 * 都通过 WorkspaceService 的 CAS 或 SAVE_NODE，不使用静默覆盖。</p>
 */
@Service
public class ProductionToolService {
    static final String HUOBAO_VERSION = HuobaoClient.EXPECTED_VERSION;
    static final String LTX_VERSION = "1.6.3";
    private static final int MAX_LOCAL_SHOTS = 500;
    private final HuobaoClient huobao;
    private final KitsuApiClient kitsu;
    private final WorkspaceService workspace;
    private final MediaService media;
    private final MediaExecutorClient executor;

    public ProductionToolService(HuobaoClient huobao, KitsuApiClient kitsu, WorkspaceService workspace,
                                 MediaService media, MediaExecutorClient executor) {
        this.huobao = huobao;
        this.kitsu = kitsu;
        this.workspace = workspace;
        this.media = media;
        this.executor = executor;
    }

    // ---------------------------------------------------------------- readiness

    public JsonObject readiness() {
        var data = new JsonObject();
        data.addProperty("huobaoExpectedVersion", HUOBAO_VERSION);
        data.addProperty("kitsuExpectedVersion", KitsuApiClient.KITSU_VERSION);
        data.addProperty("zouExpectedVersion", KitsuApiClient.ZOU_VERSION);
        data.addProperty("ltxExpectedVersion", LTX_VERSION);
        data.add("huobao", huobaoReadiness());
        data.add("kitsu", kitsu.readiness());
        data.add("ltx", ltxReadiness());
        return data;
    }

    private JsonObject huobaoReadiness() {
        var result = new JsonObject();
        result.addProperty("configured", huobao.configured());
        result.addProperty("online", false);
        result.addProperty("expectedVersion", HUOBAO_VERSION);
        result.addProperty("requiresAdminAuth", true);
        result.addProperty("episodeCreationRequiresMediaConfigs", true);
        if (huobao.configured()) result.addProperty("uiBase", huobao.endpoint());
        if (!huobao.configured()) {
            result.addProperty("message", "火宝短剧未配置或未启用，请按部署说明登记地址与令牌");
            return result;
        }
        try {
            var health = huobao.health();
            result.addProperty("online", "ok".equals(ProductionScript.string(health, "status")));
            if (result.get("online").getAsBoolean()) {
                boolean image = hasActiveConfig("image");
                boolean video = hasActiveConfig("video");
                result.addProperty("imageConfigReady", image);
                result.addProperty("videoConfigReady", video);
                result.addProperty("episodeCreationReady", image && video);
                result.addProperty("imageProviderReady", hasUsableProvider("image"));
                result.addProperty("videoProviderReady", hasUsableProvider("video"));
            }
            if (health.has("version") && health.get("version").isJsonPrimitive()) {
                result.addProperty("reportedVersion", health.get("version").getAsString());
            } else {
                result.addProperty("reportedVersion", "未报告（请设置上游 HUOBAO_VERSION=5.0.5）");
            }
            result.addProperty("message", result.get("online").getAsBoolean()
                    ? "火宝短剧已连接，可显式推送/读取绑定剧集" : "火宝健康检查未通过");
        } catch (BusinessException e) {
            result.addProperty("message", e.getMessage());
        } catch (RuntimeException e) {
            result.addProperty("message", "火宝健康检查失败，请核对原服务");
        }
        return result;
    }

    private boolean hasActiveConfig(String type) {
        try {
            for (var raw : huobao.aiConfigs(type)) {
                if (!raw.isJsonObject()) continue;
                var config = raw.getAsJsonObject();
                var active = config.get("is_active");
                if (active != null && active.isJsonPrimitive() && active.getAsJsonPrimitive().isBoolean()
                        && !active.getAsBoolean()) continue;
                return true;
            }
        } catch (BusinessException ignored) {
            // Config list failures only affect episode-creation readiness.
        }
        return false;
    }

    private boolean hasUsableProvider(String type) {
        try {
            for (var raw : huobao.aiConfigs(type)) {
                if (!raw.isJsonObject()) continue;
                var config = raw.getAsJsonObject();
                var active = config.get("is_active");
                if (active != null && active.isJsonPrimitive() && active.getAsJsonPrimitive().isBoolean()
                        && !active.getAsBoolean()) continue;
                var key = config.get("has_api_key");
                if (key != null && key.isJsonPrimitive() && key.getAsJsonPrimitive().isBoolean()
                        && key.getAsBoolean()) return true;
            }
        } catch (BusinessException ignored) {
            // Provider readiness is separate from official episode-creation readiness.
        }
        return false;
    }

    private JsonObject ltxReadiness() {
        var result = new JsonObject();
        result.addProperty("expectedVersion", LTX_VERSION);
        result.addProperty("online", false);
        result.addProperty("weightsReportedByWorker", false);
        var ready = executor.readiness();
        result.addProperty("workerConfigured", ready.has("configured") && ready.get("configured").getAsBoolean());
        var profiles = new JsonArray();
        if (ready.has("profiles") && ready.get("profiles").isJsonArray()) {
            for (var raw : ready.getAsJsonArray("profiles")) {
                if (!raw.isJsonObject()) continue;
                var profile = raw.getAsJsonObject();
                if ("LTX_PIPELINE".equals(ProductionScript.string(profile, "protocol"))) {
                    profiles.add(profile.deepCopy());
                }
            }
        }
        result.add("profiles", profiles);
        result.addProperty("online", !profiles.isEmpty());
        result.addProperty("message", !profiles.isEmpty()
                ? "媒体 Worker 已登记可执行的自托管 LTX 管线"
                : ready.has("message") ? ProductionScript.string(ready, "message") : "尚未登记可执行的 LTX 运行端");
        return result;
    }

    // ---------------------------------------------------------------- bindings

    public JsonObject bindings(String projectId) {
        var project = project(projectId);
        var tools = project.getAsJsonObject("productionTools");
        return tools == null ? new JsonObject() : tools.deepCopy();
    }

    public JsonObject bindHuobao(JsonObject request) {
        String projectId = text(request, "projectId");
        String dramaId = id(request, "dramaId", "剧本");
        String episodeId = id(request, "episodeId", "剧集");
        long expected = expectedVersion(request);
        var episodes = huobao.episodes(dramaId);
        JsonObject episode = null;
        for (var raw : episodes) {
            if (!raw.isJsonObject()) continue;
            var row = raw.getAsJsonObject();
            if (episodeId.equals(markerId(row, "id"))) { episode = row; break; }
        }
        if (episode == null) throw new BusinessException(409, "所选剧集不属于该火宝剧本");
        var binding = new JsonObject();
        binding.addProperty("dramaId", dramaId);
        binding.addProperty("episodeId", episodeId);
        var episodeNumber = episode.get("episode_number");
        binding.addProperty("episodeNumber", episodeNumber != null && episodeNumber.isJsonPrimitive()
                ? episodeNumber.getAsString() : "");
        binding.addProperty("episodeTitle", ProductionScript.string(episode, "title"));
        binding.addProperty("boundAt", now());
        return workspace.updateProductionTools(projectId, expected, tools -> {
            var existing = tools.has("huobao") ? tools.getAsJsonObject("huobao") : new JsonObject();
            var history = existing.has("history") && existing.get("history").isJsonArray()
                    ? existing.getAsJsonArray("history").deepCopy() : new JsonArray();
            boolean sameEpisode = episodeId.equals(ProductionScript.string(existing, "episodeId"));
            var shots = sameEpisode && existing.has("shots") && existing.get("shots").isJsonObject()
                    ? existing.getAsJsonObject("shots").deepCopy() : new JsonObject();
            if (!sameEpisode && existing.has("episodeId") && existing.has("shots")) {
                var archived = new JsonObject();
                archived.addProperty("dramaId", ProductionScript.string(existing, "dramaId"));
                archived.addProperty("episodeId", ProductionScript.string(existing, "episodeId"));
                archived.add("shots", existing.get("shots").deepCopy());
                archived.addProperty("archivedAt", now());
                history.add(archived);
            }
            binding.add("shots", shots);
            binding.add("history", history);
            tools.add("huobao", binding);
        });
    }

    public JsonObject bindKitsu(JsonObject request) {
        String projectId = text(request, "projectId");
        String kitsuProjectId = id(request, "kitsuProjectId", "Kitsu project");
        String shotId = id(request, "shotId", "Kitsu shot");
        String taskId = id(request, "taskId", "Kitsu task");
        String statusId = optionalId(request, "taskStatusId");
        String localShotId = optional(request, "localShotId", 100);
        String episodeId = optional(request, "episodeId", 100);
        long expected = expectedVersion(request);
        var tasks = kitsu.tasks(kitsuProjectId, shotId);
        JsonObject selected = null;
        for (var raw : tasks) {
            if (!raw.isJsonObject()) continue;
            var task = raw.getAsJsonObject();
            if (taskId.equals(ProductionScript.string(task, "id"))) { selected = task; break; }
        }
        if (selected == null) throw new BusinessException(409, "Selected task does not belong to this Kitsu shot");
        var entry = new JsonObject();
        entry.addProperty("projectId", kitsuProjectId);
        entry.addProperty("shotId", shotId);
        entry.addProperty("taskId", taskId);
        if (!statusId.isEmpty()) entry.addProperty("taskStatusId", statusId);
        if (!episodeId.isEmpty()) entry.addProperty("episodeId", episodeId);
        entry.addProperty("localShotId", localShotId);
        entry.addProperty("boundAt", now());
        return workspace.updateProductionTools(projectId, expected, tools -> {
            var existing = tools.has("kitsu") ? tools.getAsJsonObject("kitsu") : new JsonObject();
            var bindings = existing.has("bindings") && existing.get("bindings").isJsonArray()
                    ? existing.getAsJsonArray("bindings").deepCopy() : new JsonArray();
            boolean replaced = false;
            for (int i = 0; i < bindings.size(); i++) {
                var item = bindings.get(i).getAsJsonObject();
                if (localShotId.equals(ProductionScript.string(item, "localShotId"))) {
                    bindings.set(i, entry.deepCopy());
                    replaced = true;
                    break;
                }
            }
            if (!replaced) bindings.add(entry.deepCopy());
            var merged = entry.deepCopy();
            var reviews = existing.has("reviews") && existing.get("reviews").isJsonArray()
                    ? existing.getAsJsonArray("reviews").deepCopy() : new JsonArray();
            merged.add("bindings", bindings);
            merged.add("reviews", reviews);
            tools.add("kitsu", merged);
        });
    }

    // ---------------------------------------------------------------- Huobao

    public JsonArray huobaoDramas() {
        return huobao.dramas();
    }

    public JsonArray huobaoEpisodes(String dramaId) {
        return huobao.episodes(idValue(dramaId, "剧本"));
    }

    public JsonObject huobaoStoryboards(String projectId) {
        var project = project(projectId);
        var binding = requireHuobao(project);
        var result = new JsonObject();
        result.addProperty("dramaId", ProductionScript.string(binding, "dramaId"));
        result.addProperty("episodeId", ProductionScript.string(binding, "episodeId"));
        result.add("storyboards", huobao.storyboards(ProductionScript.string(binding, "episodeId")));
        result.add("characters", huobao.characters(ProductionScript.string(binding, "episodeId")));
        result.add("scenes", huobao.scenes(ProductionScript.string(binding, "episodeId")));
        result.add("props", huobao.props(ProductionScript.string(binding, "episodeId")));
        return result;
    }

    /**
     * 把已完成的 N24 按镜号推送到绑定剧集；已有镜头只更新映射字段，保留火宝角色、场景、
     * 道具和工作流；新镜头先 POST 部分字段，再 PUT 丰富字段。
     */
    public JsonObject huobaoPush(JsonObject request) {
        String projectId = text(request, "projectId");
        var state = workspace.load();
        if (request.has("expectedVersion") && expectedVersion(request) != state.get("version").getAsLong()) {
            throw new BusinessException(409, "Workspace changed; refresh before pushing");
        }
        var project = find(state, projectId);
        String expectedOutput = project.getAsJsonObject("nodes").getAsJsonObject("N24").get("output").getAsString();
        var binding = requireHuobao(project);
        var local = ProductionScript.completed(project, "N24").getAsJsonArray("shots");
        if (local.size() > MAX_LOCAL_SHOTS) throw new BusinessException(400, "N24 shot count exceeds the Huobao limit");
        String episodeId = ProductionScript.string(binding, "episodeId");
        String dramaId = ProductionScript.string(binding, "dramaId");
        var remote = huobao.storyboards(episodeId);
        var remoteById = new LinkedHashMap<String, JsonObject>();
        var remoteByNumber = new LinkedHashMap<Integer, JsonObject>();
        for (var raw : remote) {
            if (!raw.isJsonObject()) continue;
            var row = raw.getAsJsonObject();
            String id = markerId(row, "id");
            if (!id.isEmpty()) remoteById.put(id, row);
            int number = number(row, "storyboard_number");
            if (number > 0) remoteByNumber.put(number, row);
        }
        var shotsBinding = binding.has("shots") && binding.get("shots").isJsonObject()
                ? binding.getAsJsonObject("shots").deepCopy() : new JsonObject();
        var remoteFields = request.has("remoteFields") && request.get("remoteFields").isJsonObject()
                ? request.getAsJsonObject("remoteFields") : new JsonObject();
        var plans = new ArrayList<JsonObject>();
        var usedStoryboardIds = new HashSet<String>();
        var usedNumbers = new HashSet<Integer>();
        boolean lossy = false;
        // Full preflight before any upstream write.
        for (int i = 0; i < local.size(); i++) {
            var shot = local.get(i).getAsJsonObject();
            String shotId = ProductionScript.string(shot, "id");
            long durationMs = positiveLong(shot, "durationMs", "N24 shot duration");
            int projected = projectedSeconds(durationMs);
            boolean shotLossy = durationMs != projected * 1000L;
            lossy |= shotLossy;
            var fields = remoteFields.has(shotId) && remoteFields.get(shotId).isJsonObject()
                    ? remoteFields.getAsJsonObject(shotId) : new JsonObject();
            var mapping = shotsBinding.has(shotId) && shotsBinding.get(shotId).isJsonObject()
                    ? shotsBinding.getAsJsonObject(shotId) : null;
            JsonObject remoteRow = null;
            int number = 0;
            String mappedId = mapping == null ? "" : ProductionScript.string(mapping, "storyboardId");
            if (mapping != null && !ProductionScript.string(mapping, "episodeId").isEmpty()
                    && !episodeId.equals(ProductionScript.string(mapping, "episodeId"))) {
                throw new BusinessException(409, "Stored Huobao mapping belongs to another episode; clear it before pushing");
            }
            if (!mappedId.isEmpty()) {
                remoteRow = remoteById.get(mappedId);
                if (remoteRow == null) {
                    throw new BusinessException(409, "Mapped Huobao storyboard " + mappedId
                            + " no longer exists in the bound episode; clear or re-confirm the mapping before pushing");
                }
                number = number(remoteRow, "storyboard_number");
            } else {
                number = i + 1;
                while (usedNumbers.contains(number) || remoteByNumber.containsKey(number)) number++;
            }
            if (number <= 0 || !usedNumbers.add(number)) throw new BusinessException(409, "Duplicate or invalid Huobao shot number");
            if (remoteRow != null && !usedStoryboardIds.add(mappedId)) {
                throw new BusinessException(409, "Multiple local shots map to the same Huobao storyboard " + mappedId);
            }
            var plan = new JsonObject();
            plan.addProperty("shotId", shotId);
            plan.addProperty("number", number);
            plan.addProperty("durationMs", durationMs);
            plan.addProperty("projectedDurationSeconds", projected);
            plan.addProperty("lossy", shotLossy);
            plan.addProperty("storyboardId", mappedId);
            plan.add("fields", fields.deepCopy());
            plan.add("shot", shot.deepCopy());
            plans.add(plan);
        }
        // Re-check the binding/source snapshot immediately before writing.
        var fresh = workspace.load();
        var freshProject = find(fresh, projectId);
        var freshBinding = requireHuobao(freshProject);
        if (!episodeId.equals(ProductionScript.string(freshBinding, "episodeId"))
                || !dramaId.equals(ProductionScript.string(freshBinding, "dramaId"))) {
            throw new BusinessException(409, "Huobao episode binding changed; nothing was written");
        }
        if (!expectedOutput.equals(freshProject.getAsJsonObject("nodes").getAsJsonObject("N24").get("output").getAsString())) {
            throw new BusinessException(409, "N24 changed during preflight; nothing was written");
        }
        var script = ProductionScript.completed(freshProject, "N23");
        String spoken = ProductionScript.string(script, "spokenScript");
        if (!spoken.isBlank()) {
            var episodeBody = new JsonObject();
            episodeBody.addProperty("script_content", spoken);
            huobao.updateEpisode(episodeId, episodeBody);
        }
        var summary = new JsonArray();
        int created = 0, updated = 0;
        for (var plan : plans) {
            var shot = plan.getAsJsonObject("shot");
            String shotId = plan.get("shotId").getAsString();
            int number = plan.get("number").getAsInt();
            int projected = plan.get("projectedDurationSeconds").getAsInt();
            String storyboardId = plan.get("storyboardId").getAsString();
            var fields = plan.getAsJsonObject("fields");
            var existing = storyboardId.isEmpty() ? null : remoteById.get(storyboardId);
            if (existing == null) {
                var createdRow = huobao.createStoryboard(partialBody(shot, number, projected, fields, episodeId));
                storyboardId = markerId(createdRow, "id");
                if (storyboardId.isEmpty()) throw new BusinessException(503, "Huobao did not return a storyboard id");
                huobao.updateStoryboard(storyboardId, remoteBody(shot, projected, fields));
                created++;
            } else {
                huobao.updateStoryboard(storyboardId, remoteBody(shot, projected, fields));
                updated++;
            }
            var mapping = new JsonObject();
            mapping.addProperty("storyboardId", storyboardId);
            mapping.addProperty("storyboardNumber", number);
            mapping.addProperty("durationMs", plan.get("durationMs").getAsLong());
            mapping.addProperty("projectedDurationSeconds", projected);
            mapping.addProperty("lossy", plan.get("lossy").getAsBoolean());
            mapping.addProperty("episodeId", episodeId);
            mapping.addProperty("dramaId", dramaId);
            mapping.addProperty("pushedAt", now());
            shotsBinding.add(shotId, mapping);
            var row = new JsonObject();
            row.addProperty("shotId", shotId);
            row.addProperty("storyboardId", storyboardId);
            row.addProperty("storyboardNumber", number);
            row.addProperty("durationMs", plan.get("durationMs").getAsLong());
            row.addProperty("projectedDurationSeconds", projected);
            row.addProperty("lossy", plan.get("lossy").getAsBoolean());
            row.addProperty("state", existing == null ? "CREATED" : "UPDATED");
            summary.add(row);
        }
        var saved = workspace.updateProductionTools(projectId, -1, tools -> {
            var changed = tools.has("huobao") ? tools.getAsJsonObject("huobao") : new JsonObject();
            changed.add("shots", shotsBinding);
            changed.addProperty("pushedAt", now());
            tools.add("huobao", changed);
        });
        var result = new JsonObject();
        result.addProperty("created", created);
        result.addProperty("updated", updated);
        result.addProperty("lossyDurationProjection", lossy);
        result.addProperty("projectionNote", "Huobao v5.0.5 duration is whole seconds; the exact N24 milliseconds are retained in the workspace mapping. Confirm lossy projections before generation.");
        result.add("shots", summary);
        result.addProperty("workspaceVersion", saved.get("version").getAsLong());
        return result;
    }

    public JsonObject huobaoDiff(String projectId) {
        var state = workspace.load();
        var project = find(state, projectId);
        var binding = requireHuobao(project);
        String output = project.getAsJsonObject("nodes").getAsJsonObject("N24").get("output").getAsString();
        var local = ProductionScript.completed(project, "N24").getAsJsonArray("shots");
        String episodeId = ProductionScript.string(binding, "episodeId");
        var remote = huobao.storyboards(episodeId);
        var remoteById = new LinkedHashMap<String, JsonObject>();
        for (var raw : remote) {
            if (!raw.isJsonObject()) continue;
            var row = raw.getAsJsonObject();
            String id = markerId(row, "id");
            if (!id.isEmpty()) remoteById.put(id, row);
        }
        var shotsBinding = binding.has("shots") && binding.get("shots").isJsonObject()
                ? binding.getAsJsonObject("shots") : new JsonObject();
        var rows = new JsonArray();
        var matchedIds = new HashSet<String>();
        for (int i = 0; i < local.size(); i++) {
            var shot = local.get(i).getAsJsonObject();
            String shotId = ProductionScript.string(shot, "id");
            var row = new JsonObject();
            row.addProperty("shotId", shotId);
            var mapping = shotsBinding.has(shotId) && shotsBinding.get(shotId).isJsonObject()
                    ? shotsBinding.getAsJsonObject(shotId) : null;
            String mappedId = mapping == null ? "" : ProductionScript.string(mapping, "storyboardId");
            if (mappedId.isEmpty()) {
                row.addProperty("state", "LOCAL_ONLY");
                row.addProperty("message", "This local shot is not mapped to a Huobao storyboard; push first");
                rows.add(row);
                continue;
            }
            var remoteRow = remoteById.get(mappedId);
            if (remoteRow == null) {
                row.addProperty("remoteId", mappedId);
                row.addProperty("state", "CONFLICT");
                row.addProperty("message", "Mapped Huobao storyboard no longer exists; re-bind or confirm mapping");
                rows.add(row);
                continue;
            }
            matchedIds.add(mappedId);
            row.addProperty("remoteId", mappedId);
            row.addProperty("storyboardNumber", number(remoteRow, "storyboard_number"));
            var changes = compareFields(shot, remoteRow, mapping);
            row.add("fields", changes);
            row.addProperty("state", changes.isEmpty() ? "UNCHANGED" : "CHANGED");
            if (mapping != null && mapping.has("lossy") && mapping.get("lossy").getAsBoolean()) {
                row.addProperty("lossyProjection", true);
                row.addProperty("localDurationMs", mapping.get("durationMs").getAsLong());
                row.addProperty("projectedDurationSeconds", mapping.get("projectedDurationSeconds").getAsInt());
            }
            row.add("remoteView", remoteView(remoteRow));
            rows.add(row);
        }
        var remoteOnly = new JsonArray();
        for (var raw : remote) {
            if (!raw.isJsonObject()) continue;
            var remoteRow = raw.getAsJsonObject();
            String id = markerId(remoteRow, "id");
            if (matchedIds.contains(id)) continue;
            var row = new JsonObject();
            row.addProperty("remoteId", id);
            row.addProperty("storyboardNumber", number(remoteRow, "storyboard_number"));
            row.addProperty("state", "REMOTE_ONLY");
            row.add("remoteView", remoteView(remoteRow));
            var missing = new JsonArray();
            for (String field : List.of("id", "action", "framing", "source", "transition", "durationMs")) missing.add(field);
            row.add("missingRequired", missing);
            row.addProperty("message", "New Huobao storyboard lacks required fields; user must fill them before applying");
            remoteOnly.add(row);
        }
        for (var row : remoteOnly) rows.add(row);
        var result = new JsonObject();
        result.addProperty("projectId", projectId);
        result.addProperty("dramaId", ProductionScript.string(binding, "dramaId"));
        result.addProperty("episodeId", episodeId);
        result.addProperty("localShotCount", local.size());
        result.addProperty("remoteShotCount", remote.size());
        result.add("rows", rows);
        result.addProperty("applyToken", applyToken(output, binding, remote));
        return result;
    }

    public JsonObject huobaoApply(JsonObject request) {
        String projectId = text(request, "projectId");
        long expected = expectedVersion(request);
        var state = workspace.load();
        if (expected != state.get("version").getAsLong()) throw new BusinessException(409, "Workspace changed; refresh before applying");
        var project = find(state, projectId);
        var binding = requireHuobao(project);
        String episodeId = ProductionScript.string(binding, "episodeId");
        var n24 = project.getAsJsonObject("nodes").getAsJsonObject("N24");
        String output = n24.get("output").getAsString();
        var local = ProductionScript.completed(project, "N24").getAsJsonArray("shots");
        var remote = huobao.storyboards(episodeId);
        String token = text(request, "applyToken");
        if (!token.equals(applyToken(output, binding, remote))) {
            throw new BusinessException(409, "Huobao storyboards or N24 changed; re-read the diff before applying");
        }
        var remoteById = new LinkedHashMap<String, JsonObject>();
        for (var raw : remote) {
            if (!raw.isJsonObject()) continue;
            var row = raw.getAsJsonObject();
            String id = markerId(row, "id");
            if (!id.isEmpty()) remoteById.put(id, row);
        }
        var shotsBinding = binding.has("shots") && binding.get("shots").isJsonObject()
                ? binding.getAsJsonObject("shots").deepCopy() : new JsonObject();
        var mappedIds = new HashSet<String>();
        for (var entry : shotsBinding.entrySet()) {
            if (!entry.getValue().isJsonObject()) continue;
            String mapped = ProductionScript.string(entry.getValue().getAsJsonObject(), "storyboardId");
            if (mapped.isEmpty()) continue;
            if (!remoteById.containsKey(mapped)) {
                throw new BusinessException(409, "Mapped Huobao storyboard " + mapped + " no longer exists; re-bind before applying");
            }
            if (!mappedIds.add(mapped)) throw new BusinessException(409, "Duplicate Huobao mapping for storyboard " + mapped);
        }
        var localById = new LinkedHashMap<String, JsonObject>();
        for (int i = 0; i < local.size(); i++) {
            var shot = local.get(i).getAsJsonObject();
            localById.put(ProductionScript.string(shot, "id"), shot.deepCopy());
        }
        var newShots = request.has("newShots") && request.get("newShots").isJsonObject()
                ? request.getAsJsonObject("newShots") : new JsonObject();
        var ordered = new ArrayList<JsonObject>();
        var usedLocal = new HashSet<String>();
        var mappings = new LinkedHashMap<String, JsonObject>();
        var remoteRows = new ArrayList<JsonObject>(remoteById.values());
        remoteRows.sort(Comparator.comparingInt(row -> number(row, "storyboard_number")));
        for (var remoteRow : remoteRows) {
            String remoteId = markerId(remoteRow, "id");
            JsonObject localShot = null;
            String matchedId = null;
            for (var entry : localById.entrySet()) {
                if (usedLocal.contains(entry.getKey())) continue;
                var mapping = shotsBinding.has(entry.getKey()) && shotsBinding.get(entry.getKey()).isJsonObject()
                        ? shotsBinding.getAsJsonObject(entry.getKey()) : null;
                if (mapping != null && remoteId.equals(ProductionScript.string(mapping, "storyboardId"))) {
                    localShot = entry.getValue();
                    matchedId = entry.getKey();
                    break;
                }
            }
            if (localShot != null) {
                var mapping = shotsBinding.getAsJsonObject(matchedId);
                mergeRemote(localShot, remoteRow, mapping);
                ordered.add(localShot);
                usedLocal.add(matchedId);
                mappings.put(matchedId, remoteRow);
            } else {
                var created = newShot(remoteRow, newShots);
                ordered.add(created);
                mappings.put(ProductionScript.string(created, "id"), remoteRow);
            }
        }
        for (var entry : localById.entrySet()) if (!usedLocal.contains(entry.getKey())) ordered.add(entry.getValue());
        var body = ProductionScript.completed(project, "N24").deepCopy();
        var orderedArray = new JsonArray();
        for (var shot : ordered) orderedArray.add(shot);
        body.add("shots", orderedArray);
        ProductionScript.validate(project, "N24", body.toString());
        var payload = new JsonObject();
        payload.addProperty("projectId", projectId);
        payload.addProperty("nodeId", "N24");
        payload.addProperty("text", body.toString());
        payload.addProperty("complete", false);
        workspace.execute(new WorkspaceCommand("SAVE_NODE", payload, expected));
        var savedState = workspace.updateProductionTools(projectId, -1, tools -> {
            var changed = tools.has("huobao") ? tools.getAsJsonObject("huobao") : new JsonObject();
            var shots = changed.has("shots") && changed.get("shots").isJsonObject()
                    ? changed.getAsJsonObject("shots") : new JsonObject();
            for (var entry : mappings.entrySet()) {
                var remoteRow = entry.getValue();
                for (var shot : ordered) {
                    if (!entry.getKey().equals(ProductionScript.string(shot, "id"))) continue;
                    var mapping = new JsonObject();
                    mapping.addProperty("storyboardId", markerId(remoteRow, "id"));
                    mapping.addProperty("storyboardNumber", number(remoteRow, "storyboard_number"));
                    mapping.addProperty("durationMs", positiveLong(shot, "durationMs", "N24 shot duration"));
                    int projected = projectedSeconds(positiveLong(shot, "durationMs", "N24 shot duration"));
                    mapping.addProperty("projectedDurationSeconds", projected);
                    mapping.addProperty("lossy", positiveLong(shot, "durationMs", "N24 shot duration") != projected * 1000L);
                    mapping.addProperty("episodeId", episodeId);
                    mapping.addProperty("dramaId", ProductionScript.string(binding, "dramaId"));
                    mapping.addProperty("appliedAt", now());
                    shots.add(entry.getKey(), mapping);
                    break;
                }
            }
            changed.add("shots", shots);
            changed.addProperty("pulledAt", now());
            tools.add("huobao", changed);
        });
        return savedState;
    }

    public JsonObject huobaoImportVideo(JsonObject request) {
        String projectId = text(request, "projectId");
        String storyboardId = id(request, "storyboardId", "Huobao storyboard");
        String batchId = optional(request, "batchId", 100);
        var state = workspace.load();
        var project = find(state, projectId);
        var binding = requireHuobao(project);
        String episodeId = ProductionScript.string(binding, "episodeId");
        var remote = huobao.storyboards(episodeId);
        JsonObject row = null;
        for (var raw : remote) {
            if (raw.isJsonObject() && storyboardId.equals(markerId(raw.getAsJsonObject(), "id"))) {
                row = raw.getAsJsonObject();
                break;
            }
        }
        if (row == null) throw new BusinessException(404, "Storyboard is not in the bound Huobao episode");
        var shotsBinding = binding.has("shots") && binding.get("shots").isJsonObject()
                ? binding.getAsJsonObject("shots") : new JsonObject();
        String localShotId = "";
        for (var entry : shotsBinding.entrySet()) {
            if (storyboardId.equals(ProductionScript.string(entry.getValue().getAsJsonObject(), "storyboardId"))) {
                localShotId = entry.getKey();
                break;
            }
        }
        if (!batchId.isEmpty()) {
            var workbench = project.getAsJsonObject("visualWorkbench");
            if (workbench == null) throw new BusinessException(409, "No visual workbench in this project");
            var batch = findIn(workbench, "batches", batchId);
            if (!"VIDEO".equals(ProductionScript.string(batch, "mediaKind"))) throw new BusinessException(409, "Target batch is not a video batch");
            var need = findIn(workbench, "needs", ProductionScript.string(batch, "needId"));
            String needShot = ProductionScript.string(need, "shotId");
            if (localShotId.isEmpty()) throw new BusinessException(409, "Storyboard is not mapped to a local shot; push or re-bind first");
            if (!localShotId.equals(needShot)) throw new BusinessException(409, "Candidate batch shot does not match the mapped local shot");
            if (shotsBinding.has(localShotId)) {
                int projected = number(shotsBinding.getAsJsonObject(localShotId), "projectedDurationSeconds");
                if (projected > 0 && Math.abs(seconds(row, "duration") - projected) > 0.001) {
                    throw new BusinessException(409, "Upstream storyboard duration changed; re-read and apply the diff before importing");
                }
            }
        }
        String url = ProductionScript.string(row, "composed_video_url");
        if (url.isEmpty()) url = ProductionScript.string(row, "video_url");
        if (url.isEmpty()) throw new BusinessException(409, "This Huobao storyboard has no generated video");
        String sourceKey = projectId + "|" + episodeId + "|" + storyboardId;
        String assetId;
        String sha;
        String fileRef;
        String candidateId = "";
        boolean assetReused = false;
        byte[] bytes = huobao.downloadVideo(url);
        sha = sha(bytes);
        assetId = "asset_huobao_" + WorkspaceService.shaText(sourceKey + "|" + sha).substring(0, 24);
        var same = findAsset(state, projectId, storyboardId, sha);
        if (same != null) {
            assetReused = true;
            assetId = ProductionScript.string(same, "id");
            fileRef = ProductionScript.string(same, "fileRef");
        } else {
                MediaRecord file;
                try {
                    file = media.saveGeneratedVideo(bytes, UUID.randomUUID().toString());
                } catch (IOException e) {
                    throw new BusinessException(503, "Failed to save the Huobao video asset");
                }
                fileRef = "/api/v1/files/" + file.getId();
                var asset = new JsonObject();
                asset.addProperty("id", assetId);
                asset.addProperty("name", "huobao-" + storyboardId + ".mp4");
                asset.addProperty("type", "video/mp4");
                asset.addProperty("size", file.getByteSize());
                asset.addProperty("projectId", projectId);
                asset.addProperty("fileRef", fileRef);
                asset.addProperty("sha256", sha);
                asset.addProperty("source", "Huobao original generated shot import");
                asset.addProperty("huobaoStoryboardId", storyboardId);
                asset.addProperty("huobaoEpisodeId", episodeId);
                asset.addProperty("createdAt", now());
                var add = new JsonObject();
                add.add("asset", asset);
                state = workspace.execute(new WorkspaceCommand("ADD_ASSET", add, state.get("version").getAsLong()));
            }
        if (!batchId.isEmpty()) {
            var workbench = project.getAsJsonObject("visualWorkbench");
            String stable = WorkspaceService.shaText(projectId + "|" + batchId + "|" + assetId + "|" + sha).substring(0, 32);
            candidateId = "huobao_" + stable;
            var existingCandidate = findCandidate(workbench, candidateId, batchId, assetId);
            if (existingCandidate != null) {
                candidateId = ProductionScript.string(existingCandidate, "id");
            } else {
                var candidate = new JsonObject();
                candidate.addProperty("projectId", projectId);
                candidate.addProperty("id", candidateId);
                candidate.addProperty("batchId", batchId);
                candidate.addProperty("assetId", assetId);
                candidate.addProperty("costCents", 0);
                candidate.addProperty("seed", "");
                candidate.addProperty("note", "Huobao original shot " + storyboardId + " imported explicitly");
                workspace.execute(new WorkspaceCommand("IMPORT_VISUAL_CANDIDATE", candidate,
                        workspace.load().get("version").getAsLong()));
            }
        }
        var result = new JsonObject();
        result.addProperty("assetId", assetId);
        result.addProperty("fileRef", fileRef);
        result.addProperty("sha256", sha);
        result.addProperty("reused", assetReused);
        result.addProperty("localShotId", localShotId);
        if (!candidateId.isEmpty()) result.addProperty("candidateId", candidateId);
        return result;
    }

    private static JsonObject findAsset(JsonObject state, String projectId, String storyboardId, String sha) {
        for (var raw : state.getAsJsonArray("assets")) {
            if (!raw.isJsonObject()) continue;
            var asset = raw.getAsJsonObject();
            if (!projectId.equals(ProductionScript.string(asset, "projectId"))) continue;
            if (!storyboardId.equals(ProductionScript.string(asset, "huobaoStoryboardId"))) continue;
            if (sha != null && !sha.equals(ProductionScript.string(asset, "sha256"))) continue;
            return asset;
        }
        return null;
    }

    private static JsonObject findCandidate(JsonObject workbench, String candidateId, String batchId, String assetId) {
        for (var raw : workbench.getAsJsonArray("candidates")) {
            if (!raw.isJsonObject()) continue;
            var candidate = raw.getAsJsonObject();
            if (candidateId.equals(ProductionScript.string(candidate, "id"))
                    || (batchId.equals(ProductionScript.string(candidate, "batchId"))
                    && assetId.equals(ProductionScript.string(candidate, "assetId")))) return candidate;
        }
        return null;
    }

    // ---------------------------------------------------------------- Kitsu

    public JsonArray kitsuProjects() {
        return kitsu.projects();
    }

    public JsonArray kitsuShots(String projectId) {
        return kitsu.shots(idValue(projectId, "Kitsu 项目"));
    }

    public JsonArray kitsuTasks(String projectId, String entityId) {
        return kitsu.tasks(idValue(projectId, "Kitsu 项目"), idValue(entityId, "Kitsu 镜头"));
    }

    public JsonArray kitsuStatuses() {
        return kitsu.taskStatuses();
    }

    /**
     * 显式送审：同一任务 + 镜号 + 内容哈希复用既有版本；内容变化创建新版本。
     * 上传中断记录原 comment/preview，可续传，不重复创建评论。
     */
    public JsonObject kitsuSend(JsonObject request) {
        String projectId = text(request, "projectId");
        String kind = text(request, "kind");
        if (!Set.of("CANDIDATE", "ASSET").contains(kind)) throw new BusinessException(400, "Review source kind is invalid");
        String sourceId = id(request, "sourceId", "review source");
        String nodeId = optional(request, "nodeId", 5);
        if (kind.equals("CANDIDATE") && !Set.of("N27", "N29").contains(nodeId)) {
            throw new BusinessException(400, "Candidates can only be reviewed from N27 or N29");
        }
        if (kind.equals("ASSET") && !"N37".equals(nodeId)) {
            throw new BusinessException(400, "Masters can only be reviewed from N37");
        }
        long expected = expectedVersion(request);
        var state = workspace.load();
        var project = find(state, projectId);
        String requestedLocalShot = optional(request, "localShotId", 100);
        var source = reviewSource(state, project, kind, sourceId, requestedLocalShot);
        var binding = requireKitsu(project);
        var selected = kitsuBinding(binding, source.localShotId);
        if (selected == null) {
            throw new BusinessException(409, "Local shot " + source.localShotId + " is not bound to a Kitsu shot/task");
        }
        String shotId = ProductionScript.string(selected, "shotId");
        if (request.has("shotId") && !shotId.equals(id(request, "shotId", "Kitsu shot"))) {
            throw new BusinessException(409, "Requested Kitsu shot does not match the local shot binding");
        }
        String taskId = ProductionScript.string(selected, "taskId");
        String statusId = optional(request, "taskStatusId", 100);
        if (statusId.isEmpty()) statusId = ProductionScript.string(selected, "taskStatusId");
        if (statusId.isEmpty()) throw new BusinessException(409, "Kitsu review task status is required");
        var reviews = reviews(binding);
        for (var raw : reviews) {
            if (!raw.isJsonObject()) continue;
            var review = raw.getAsJsonObject();
            if (source.localShotId.equals(ProductionScript.string(review, "localShotId"))
                    && taskId.equals(ProductionScript.string(review, "taskId"))
                    && source.sha.equals(ProductionScript.string(review, "assetSha256"))
                    && !Set.of("FAILED").contains(ProductionScript.string(review, "state"))) {
                var view = review.deepCopy();
                view.addProperty("reused", true);
                String reviewState = ProductionScript.string(review, "state");
                if (Set.of("UPLOAD_INTERRUPTED", "UNKNOWN", "PENDING", "COMMENTED").contains(reviewState)) {
                    return resumeReview(projectId, project, binding, review, source);
                }
                return view;
            }
        }
        var file = media.find(fileId(source.fileRef));
        media.verify(file);
        if (!file.getSha256().equals(source.sha)) throw new BusinessException(409, "Review asset hash does not match the work record");
        if (reviews.size() >= 500) throw new BusinessException(400, "Review record limit reached");
        var record = reviewRecord(kind, nodeId, sourceId, source.localShotId, shotId, taskId, source, "", "");
        record.addProperty("taskStatusId", statusId);
        record.addProperty("state", "PENDING");
        String reviewId = ProductionScript.string(record, "id");
        workspace.updateProductionTools(projectId, expected, tools -> {
            var changed = tools.has("kitsu") ? tools.getAsJsonObject("kitsu") : new JsonObject();
            var rows = changed.has("reviews") && changed.get("reviews").isJsonArray()
                    ? changed.getAsJsonArray("reviews").deepCopy() : new JsonArray();
            boolean exists = false;
            for (var item : rows) {
                if (item.isJsonObject() && reviewId.equals(ProductionScript.string(item.getAsJsonObject(), "id"))) {
                    exists = true;
                    break;
                }
            }
            if (!exists) rows.add(record.deepCopy());
            changed.add("reviews", rows);
            tools.add("kitsu", changed);
        });
        try {
            String commentText = "Creator Workbench review [review:" + reviewId + "] project " + projectId
                    + " / " + nodeId + " / " + kind + " " + sourceId + " / local-shot " + source.localShotId
                    + " / SHA-256 " + source.sha;
            var comment = kitsu.addComment(taskId, statusId, commentText);
            String commentId = ProductionScript.string(comment, "id");
            if (commentId.isEmpty()) throw new BusinessException(503, "Kitsu did not return a comment id");
            record.addProperty("commentId", commentId);
            record.addProperty("state", "COMMENTED");
            saveReview(projectId, record);
            var preview = kitsu.createPreview(taskId, commentId, null);
            String previewId = ProductionScript.string(preview, "id");
            if (previewId.isEmpty()) throw new BusinessException(503, "Kitsu did not return a preview id");
            record.addProperty("previewId", previewId);
            saveReview(projectId, record);
            var uploaded = kitsu.uploadPreview(previewId, bytes(file), file.getOriginalName(), file.getMediaType());
            record.addProperty("state", "SUBMITTED");
            record.addProperty("previewStatus", ProductionScript.string(uploaded, "status"));
            record.addProperty("submittedAt", now());
            record.remove("error");
        } catch (BusinessException e) {
            boolean hasPreview = !ProductionScript.string(record, "previewId").isEmpty();
            boolean hasComment = !ProductionScript.string(record, "commentId").isEmpty();
            record.addProperty("state", hasPreview || hasComment ? "UPLOAD_INTERRUPTED" : "UNKNOWN");
            record.addProperty("error", e.getMessage());
            saveReview(projectId, record);
            throw new BusinessException(e.getStatus(), hasPreview || hasComment
                    ? "Kitsu upload interrupted; original comment/preview retained for reconciliation: " + e.getMessage()
                    : "Kitsu review outcome unknown; retry will reconcile the original task first: " + e.getMessage());
        }
        var saved = saveReview(projectId, record);
        var result = record.deepCopy();
        result.addProperty("workspaceVersion", saved.get("version").getAsLong());
        result.add("uiLinks", uiLinks(selected, source.localShotId, taskId));
        return result;
    }

    private JsonObject saveReview(String projectId, JsonObject record) {
        return workspace.updateProductionTools(projectId, -1, tools -> replaceReview(tools, record));
    }

    public JsonObject kitsuRetry(JsonObject request) {
        String projectId = text(request, "projectId");
        String reviewId = id(request, "reviewId", "review record");
        var state = workspace.load();
        var project = find(state, projectId);
        var binding = requireKitsu(project);
        var reviews = reviews(binding);
        JsonObject record = null;
        for (var raw : reviews) {
            if (raw.isJsonObject() && reviewId.equals(ProductionScript.string(raw.getAsJsonObject(), "id"))) {
                record = raw.getAsJsonObject();
                break;
            }
        }
        if (record == null) throw new BusinessException(404, "Review record not found");
        String reviewState = ProductionScript.string(record, "state");
        if ("SUBMITTED".equals(reviewState)) {
            var view = record.deepCopy();
            view.addProperty("reused", true);
            return view;
        }
        if (!Set.of("PENDING", "COMMENTED", "UPLOAD_INTERRUPTED", "UNKNOWN", "FAILED").contains(reviewState)) {
            throw new BusinessException(409, "This review record does not need a retry");
        }
        String localShotId = ProductionScript.string(record, "localShotId");
        var selected = kitsuBinding(binding, localShotId);
        if (selected == null) throw new BusinessException(409, "Review record local shot is no longer bound");
        var source = reviewSource(state, project, ProductionScript.string(record, "kind"),
                ProductionScript.string(record, "sourceId"), localShotId);
        return resumeReview(projectId, project, selected, record, source);
    }

    private JsonObject resumeReview(String projectId, JsonObject project, JsonObject binding,
                                    JsonObject record, Source source) {
        String taskId = ProductionScript.string(record, "taskId");
        String statusId = ProductionScript.string(record, "taskStatusId");
        if (statusId.isEmpty()) statusId = ProductionScript.string(binding, "taskStatusId");
        if (statusId.isEmpty()) throw new BusinessException(409, "Review record task status is missing");
        var file = media.find(fileId(source.fileRef));
        media.verify(file);
        if (!file.getSha256().equals(source.sha)) throw new BusinessException(409, "Review asset hash does not match the work record");
        try {
            if (ProductionScript.string(record, "commentId").isEmpty()) {
                var existing = reconcileComment(taskId, ProductionScript.string(record, "id"), source.sha);
                if (existing != null) {
                    record.addProperty("commentId", ProductionScript.string(existing, "id"));
                    record.addProperty("state", "COMMENTED");
                    String existingPreview = previewIdFromComment(existing);
                    if (!existingPreview.isEmpty() && ProductionScript.string(record, "previewId").isEmpty()) {
                        record.addProperty("previewId", existingPreview);
                    }
                    saveReview(projectId, record);
                }
            }
            if (ProductionScript.string(record, "commentId").isEmpty()) {
                String text = "Creator Workbench review [review:" + ProductionScript.string(record, "id")
                        + "] project " + projectId + " / " + ProductionScript.string(record, "nodeId")
                        + " / " + ProductionScript.string(record, "kind") + " "
                        + ProductionScript.string(record, "sourceId") + " / local-shot "
                        + source.localShotId + " / SHA-256 " + source.sha;
                var comment = kitsu.addComment(taskId, statusId, text);
                String commentId = ProductionScript.string(comment, "id");
                if (commentId.isEmpty()) throw new BusinessException(503, "Kitsu did not return a comment id");
                record.addProperty("commentId", commentId);
                record.addProperty("state", "COMMENTED");
                saveReview(projectId, record);
            }
            if (ProductionScript.string(record, "previewId").isEmpty()) {
                String reconciled = reconcilePreview(taskId, ProductionScript.string(record, "commentId"));
                if (!reconciled.isEmpty()) {
                    record.addProperty("previewId", reconciled);
                    saveReview(projectId, record);
                }
            }
            if (ProductionScript.string(record, "previewId").isEmpty()) {
                var preview = kitsu.createPreview(taskId, ProductionScript.string(record, "commentId"), null);
                String previewId = ProductionScript.string(preview, "id");
                if (previewId.isEmpty()) throw new BusinessException(503, "Kitsu did not return a preview id");
                record.addProperty("previewId", previewId);
                saveReview(projectId, record);
            }
            var uploaded = kitsu.uploadPreview(ProductionScript.string(record, "previewId"),
                    bytes(file), file.getOriginalName(), file.getMediaType());
            record.addProperty("state", "SUBMITTED");
            record.addProperty("previewStatus", ProductionScript.string(uploaded, "status"));
            record.addProperty("submittedAt", now());
            record.remove("error");
            var saved = saveReview(projectId, record);
            var result = record.deepCopy();
            result.addProperty("workspaceVersion", saved.get("version").getAsLong());
            result.add("uiLinks", uiLinks(binding, source.localShotId, taskId));
            return result;
        } catch (BusinessException e) {
            boolean hasPreview = !ProductionScript.string(record, "previewId").isEmpty();
            boolean hasComment = !ProductionScript.string(record, "commentId").isEmpty();
            record.addProperty("state", hasPreview || hasComment ? "UPLOAD_INTERRUPTED" : "UNKNOWN");
            record.addProperty("error", e.getMessage());
            saveReview(projectId, record);
            throw new BusinessException(e.getStatus(), hasPreview || hasComment
                    ? "Kitsu retry interrupted; original comment/preview retained: " + e.getMessage()
                    : "Kitsu retry outcome unknown; reconcile the original task before retrying: " + e.getMessage());
        }
    }

    private JsonObject reconcileComment(String taskId, String reviewId, String sha) {
        for (var raw : kitsu.comments(taskId)) {
            if (!raw.isJsonObject()) continue;
            var comment = raw.getAsJsonObject();
            String text = commentText(comment);
            if (text.contains("[review:" + reviewId + "]") || text.contains(sha)) return comment;
        }
        return null;
    }

    private String reconcilePreview(String taskId, String commentId) {
        if (commentId.isEmpty()) return "";
        for (var raw : kitsu.comments(taskId)) {
            if (!raw.isJsonObject()) continue;
            var comment = raw.getAsJsonObject();
            if (commentId.equals(ProductionScript.string(comment, "id"))) return previewIdFromComment(comment);
        }
        return "";
    }

    private static String commentText(JsonObject comment) {
        for (String key : List.of("text", "comment")) {
            var value = comment.get(key);
            if (value != null && value.isJsonPrimitive() && value.getAsJsonPrimitive().isString()) {
                return value.getAsString();
            }
        }
        return "";
    }

    private static JsonArray previewArray(JsonObject comment) {
        for (String key : List.of("previews", "preview_files")) {
            if (comment.has(key) && comment.get(key).isJsonArray()) return comment.getAsJsonArray(key);
        }
        return new JsonArray();
    }

    private static JsonObject previewInfo(JsonObject comment, String previewId) {
        for (var raw : previewArray(comment)) {
            if (!raw.isJsonObject()) continue;
            var preview = raw.getAsJsonObject();
            if (previewId.equals(ProductionScript.string(preview, "id"))) return preview;
        }
        return null;
    }

    private static String previewIdFromComment(JsonObject comment) {
        var previews = previewArray(comment);
        for (int i = previews.size() - 1; i >= 0; i--) {
            if (previews.get(i).isJsonObject()) {
                String id = ProductionScript.string(previews.get(i).getAsJsonObject(), "id");
                if (!id.isEmpty()) return id;
            }
        }
        return "";
    }

    public JsonObject kitsuRefresh(JsonObject request) {
        String projectId = text(request, "projectId");
        String reviewId = optional(request, "reviewId", 100);
        var state = workspace.load();
        var project = find(state, projectId);
        var binding = requireKitsu(project);
        var reviews = reviews(binding);
        var updated = new JsonArray();
        var commentCache = new java.util.HashMap<String, JsonArray>();
        for (var raw : reviews) {
            if (!raw.isJsonObject()) continue;
            var record = raw.getAsJsonObject();
            String id = ProductionScript.string(record, "id");
            if (!reviewId.isEmpty() && !reviewId.equals(id)) continue;
            String taskId = ProductionScript.string(record, "taskId");
            if (taskId.isEmpty()) continue;
            var readback = new JsonObject();
            try {
                var task = kitsu.task(taskId);
                readback.add("task", sanitizeTask(task));
                var comments = commentCache.computeIfAbsent(taskId, ignored -> kitsu.comments(taskId));
                String previewId = ProductionScript.string(record, "previewId");
                var versionRows = new JsonArray();
                var otherVersionRows = new JsonArray();
                var generalRows = new JsonArray();
                JsonObject currentPreview = null;
                for (var item : comments) {
                    if (!item.isJsonObject()) continue;
                    var comment = item.getAsJsonObject();
                    String text = commentText(comment);
                    JsonObject matchedPreview = previewId.isEmpty() ? null : previewInfo(comment, previewId);
                    boolean currentMarker = text.contains("[review:" + id + "]");
                    boolean anyMarker = text.contains("[review:");
                    if (matchedPreview != null || currentMarker) {
                        versionRows.add(sanitizeComment(comment));
                        if (currentPreview == null && matchedPreview != null) currentPreview = matchedPreview;
                    } else if (previewArray(comment).size() > 0 || anyMarker) {
                        otherVersionRows.add(sanitizeComment(comment));
                    } else {
                        generalRows.add(sanitizeComment(comment));
                    }
                }
                readback.add("versionComments", versionRows);
                readback.add("otherVersionComments", otherVersionRows);
                readback.add("generalComments", generalRows);
                if (currentPreview != null) {
                    readback.addProperty("previewRevision", number(previewInfoOrEmpty(currentPreview), "revision"));
                    if (currentPreview.has("annotations")) readback.add("annotations", currentPreview.get("annotations").deepCopy());
                }
                readback.addProperty("readAt", now());
            } catch (BusinessException e) {
                readback.addProperty("readAt", now());
                readback.addProperty("error", e.getMessage());
            }
            var saved = workspace.updateProductionTools(projectId, -1,
                    tools -> replaceReviewReadback(tools, id, readback));
            updated.add(sanitizeReadback(id, ProductionScript.string(record, "state"), readback));
            if (saved == null) throw new BusinessException(503, "Kitsu readback was not persisted");
        }
        var result = new JsonObject();
        result.add("reviews", updated);
        result.addProperty("workspaceVersion", workspace.load().get("version").getAsLong());
        return result;
    }

    private static JsonObject previewInfoOrEmpty(JsonObject preview) {
        return preview == null ? new JsonObject() : preview;
    }

    private static void replaceReviewReadback(JsonObject tools, String reviewId, JsonObject readback) {
        var changed = tools.has("kitsu") ? tools.getAsJsonObject("kitsu") : new JsonObject();
        var rows = changed.has("reviews") && changed.get("reviews").isJsonArray()
                ? changed.getAsJsonArray("reviews") : new JsonArray();
        for (var raw : rows) {
            if (!raw.isJsonObject()) continue;
            var record = raw.getAsJsonObject();
            if (reviewId.equals(ProductionScript.string(record, "id"))) {
                record.add("readback", readback.deepCopy());
                record.addProperty("readbackAt", now());
                changed.add("reviews", rows);
                tools.add("kitsu", changed);
                return;
            }
        }
        throw new BusinessException(404, "Review record disappeared during readback");
    }

    private static JsonObject sanitizeReadback(String id, String state, JsonObject readback) {
        var view = new JsonObject();
        view.addProperty("id", id);
        view.addProperty("state", state);
        view.add("readback", readback.deepCopy());
        return view;
    }

    public JsonObject kitsuReviews(String projectId) {
        var project = project(projectId);
        var binding = project.getAsJsonObject("productionTools");
        var result = new JsonObject();
        if (binding == null || !binding.has("kitsu")) return result;
        var kitsu = binding.getAsJsonObject("kitsu");
        result.add("binding", bindingWithoutReviews(kitsu));
        result.add("reviews", reviews(kitsu).deepCopy());
        return result;
    }

    private static JsonObject bindingWithoutReviews(JsonObject binding) {
        var view = binding.deepCopy();
        view.remove("reviews");
        return view;
    }

    // ---------------------------------------------------------------- helpers

    private JsonObject project(String projectId) {
        return find(workspace.load(), idValue(projectId, "作品"));
    }

    private static JsonObject findIn(JsonObject parent, String list, String id) {
        if (parent.has(list) && parent.get(list).isJsonArray()) {
            for (var raw : parent.getAsJsonArray(list)) {
                if (raw.isJsonObject() && id.equals(ProductionScript.string(raw.getAsJsonObject(), "id"))) {
                    return raw.getAsJsonObject();
                }
            }
        }
        throw new BusinessException(404, "Referenced " + list + " record not found");
    }

    private static JsonObject find(JsonObject state, String projectId) {
        for (var raw : state.getAsJsonArray("projects")) {
            if (raw.isJsonObject() && projectId.equals(ProductionScript.string(raw.getAsJsonObject(), "id"))) {
                return raw.getAsJsonObject();
            }
        }
        throw new BusinessException(404, "作品不存在");
    }

    private static JsonObject requireHuobao(JsonObject project) {
        var tools = project.getAsJsonObject("productionTools");
        if (tools == null || !tools.has("huobao") || !tools.get("huobao").isJsonObject()) {
            throw new BusinessException(409, "请先把作品绑定到火宝剧本与剧集");
        }
        return tools.getAsJsonObject("huobao");
    }

    private static JsonObject requireKitsu(JsonObject project) {
        var tools = project.getAsJsonObject("productionTools");
        if (tools == null || !tools.has("kitsu") || !tools.get("kitsu").isJsonObject()) {
            throw new BusinessException(409, "请先把作品绑定到 Kitsu 项目、镜头与审片任务");
        }
        return tools.getAsJsonObject("kitsu");
    }

    private static JsonObject kitsuBinding(JsonObject binding, String localShotId) {
        if (binding.has("bindings") && binding.get("bindings").isJsonArray()) {
            for (var raw : binding.getAsJsonArray("bindings")) {
                if (!raw.isJsonObject()) continue;
                var item = raw.getAsJsonObject();
                if (localShotId.equals(ProductionScript.string(item, "localShotId"))) return item;
            }
            return null;
        }
        return localShotId.isEmpty() ? binding : null;
    }

    private static JsonArray reviews(JsonObject binding) {
        if (binding.has("reviews") && binding.get("reviews").isJsonArray()) {
            return binding.getAsJsonArray("reviews").deepCopy();
        }
        return new JsonArray();
    }

    private static void replaceReview(JsonObject tools, JsonObject record) {
        var changed = tools.has("kitsu") ? tools.getAsJsonObject("kitsu") : new JsonObject();
        var rows = changed.has("reviews") && changed.get("reviews").isJsonArray()
                ? changed.getAsJsonArray("reviews") : new JsonArray();
        String id = ProductionScript.string(record, "id");
        boolean replaced = false;
        for (int i = 0; i < rows.size(); i++) {
            if (rows.get(i).isJsonObject()
                    && id.equals(ProductionScript.string(rows.get(i).getAsJsonObject(), "id"))) {
                rows.set(i, record.deepCopy());
                replaced = true;
                break;
            }
        }
        if (!replaced) rows.add(record.deepCopy());
        changed.add("reviews", rows);
        tools.add("kitsu", changed);
    }

    private static JsonObject reviewRecord(String kind, String nodeId, String sourceId, String localShotId,
                                           String shotId, String taskId, Source source, String commentId, String previewId) {
        var record = new JsonObject();
        record.addProperty("id", "review_" + UUID.randomUUID());
        record.addProperty("kind", kind);
        record.addProperty("nodeId", nodeId);
        record.addProperty("sourceId", sourceId);
        record.addProperty("localShotId", localShotId);
        record.addProperty("shotId", shotId);
        record.addProperty("taskId", taskId);
        record.addProperty("assetId", source.assetId);
        record.addProperty("fileRef", source.fileRef);
        record.addProperty("assetSha256", source.sha);
        record.addProperty("commentId", commentId);
        record.addProperty("previewId", previewId);
        record.addProperty("state", "UPLOADING");
        record.addProperty("createdAt", now());
        return record;
    }

    private Source reviewSource(JsonObject state, JsonObject project, String kind, String sourceId, String requestedLocalShot) {
        if (kind.equals("ASSET")) {
            for (var raw : state.getAsJsonArray("assets")) {
                if (!raw.isJsonObject()) continue;
                var asset = raw.getAsJsonObject();
                if (!project.get("id").getAsString().equals(ProductionScript.string(asset, "projectId"))) continue;
                if (!sourceId.equals(ProductionScript.string(asset, "id"))) continue;
                String type = ProductionScript.string(asset, "type");
                if (!Set.of("video/mp4", "video/webm").contains(type)) {
                    throw new BusinessException(409, "Only this work's video masters can be sent to Kitsu");
                }
                String local = requestedLocalShot == null || requestedLocalShot.isBlank() ? "MASTER" : requestedLocalShot;
                return new Source(sourceId, ProductionScript.string(asset, "fileRef"),
                        ProductionScript.string(asset, "sha256"), local);
            }
            throw new BusinessException(404, "Master asset not found");
        }
        var workbench = project.getAsJsonObject("visualWorkbench");
        if (workbench == null) throw new BusinessException(409, "No visual candidates in this project");
        for (var raw : workbench.getAsJsonArray("candidates")) {
            if (!raw.isJsonObject()) continue;
            var candidate = raw.getAsJsonObject();
            if (!sourceId.equals(ProductionScript.string(candidate, "id"))) continue;
            var need = findIn(workbench, "needs", ProductionScript.string(candidate, "needId"));
            String localShot = ProductionScript.string(need, "shotId");
            if (localShot.isBlank()) {
                throw new BusinessException(409, "Candidate is not bound to a completed N24 shot; bind the shot before review");
            }
            if (requestedLocalShot != null && !requestedLocalShot.isBlank() && !requestedLocalShot.equals(localShot)) {
                throw new BusinessException(409, "Candidate shot does not match the requested local shot");
            }
            return new Source(ProductionScript.string(candidate, "assetId"),
                    ProductionScript.string(candidate, "fileRef"), ProductionScript.string(candidate, "sha256"), localShot);
        }
        throw new BusinessException(404, "Candidate not found");
    }

    private record Source(String assetId, String fileRef, String sha, String localShotId) {}

    private static JsonObject sanitizeTask(JsonObject task) {
        var view = new JsonObject();
        for (String key : List.of("id", "name", "task_status_id", "task_type_id", "entity_id",
                "project_id", "created_at", "updated_at")) {
            if (task.has(key) && task.get(key).isJsonPrimitive()) view.add(key, task.get(key).deepCopy());
        }
        return view;
    }

    private static JsonObject sanitizeComment(JsonObject comment) {
        var view = new JsonObject();
        for (String key : List.of("id", "text", "comment", "created_at", "person_id",
                "task_status_id", "for_client")) {
            if (comment.has(key) && comment.get(key).isJsonPrimitive()) view.add(key, comment.get(key).deepCopy());
        }
        var files = previewArray(comment);
        if (files.size() > 0) {
            view.addProperty("previewCount", files.size());
            var previews = new JsonArray();
            for (var raw : files) {
                if (!raw.isJsonObject()) continue;
                var file = raw.getAsJsonObject();
                var row = new JsonObject();
                for (String key : List.of("id", "revision", "status", "extension",
                        "validation_status", "original_name")) {
                    if (file.has(key) && file.get(key).isJsonPrimitive()) row.add(key, file.get(key).deepCopy());
                }
                if (file.has("annotations")) row.add("annotations", file.get("annotations").deepCopy());
                previews.add(row);
            }
            view.add("previewFiles", previews);
        }
        return view;
    }

    private static JsonObject uiLinks(JsonObject binding, String localShotId, String taskId) {
        String projectId = ProductionScript.string(binding, "projectId");
        String shotId = ProductionScript.string(binding, "shotId");
        String episodeId = ProductionScript.string(binding, "episodeId");
        var links = new JsonObject();
        links.addProperty("projectId", projectId);
        links.addProperty("shotId", shotId);
        links.addProperty("localShotId", localShotId);
        links.addProperty("taskId", taskId);
        links.addProperty("path", episodeId.isEmpty()
                ? "/productions/" + projectId + "/shots/" + shotId
                : "/productions/" + projectId + "/episodes/" + episodeId + "/shots/" + shotId);
        return links;
    }

    private JsonArray compareFields(JsonObject shot, JsonObject remote, JsonObject mapping) {
        var changes = new JsonArray();
        compare(changes, "action", ProductionScript.string(shot, "action"), ProductionScript.string(remote, "description"));
        compare(changes, "framing", ProductionScript.string(shot, "framing"), ProductionScript.string(remote, "shot_type"));
        compare(changes, "prompt", ProductionScript.string(shot, "prompt"), ProductionScript.string(remote, "video_prompt"));
        long localDuration = numberLong(shot, "durationMs");
        double remoteSeconds = seconds(remote, "duration");
        long remoteDuration = Math.round(remoteSeconds * 1000);
        if (remoteDuration > 0) {
            int projected = mapping == null ? 0 : number(mapping, "projectedDurationSeconds");
            boolean unchangedProjection = projected > 0 && Math.abs(remoteSeconds - projected) < 0.001;
            if (!unchangedProjection && localDuration != remoteDuration) {
                var change = new JsonObject();
                change.addProperty("field", "durationMs");
                change.addProperty("local", localDuration);
                change.addProperty("remote", remoteDuration);
                changes.add(change);
            }
        }
        return changes;
    }

    private static void compare(JsonArray rows, String field, String local, String remote) {
        if (remote == null || remote.isBlank() || remote.equals(local)) return;
        var row = new JsonObject();
        row.addProperty("field", field);
        row.addProperty("local", local);
        row.addProperty("remote", remote);
        rows.add(row);
    }

    private static JsonObject remoteView(JsonObject remote) {
        var view = new JsonObject();
        for (String key : List.of("id", "storyboard_number", "title", "description", "shot_type",
                "duration", "video_prompt", "image_prompt", "location", "time", "atmosphere",
                "angle", "movement", "bgm_prompt", "sound_effect", "result", "status",
                "video_url", "composed_video_url")) {
            if (remote.has(key) && remote.get(key).isJsonPrimitive()) view.add(key, remote.get(key).deepCopy());
        }
        if (remote.has("character_ids")) view.add("character_ids", remote.get("character_ids").deepCopy());
        if (remote.has("prop_ids")) view.add("prop_ids", remote.get("prop_ids").deepCopy());
        if (remote.has("scene_id")) view.add("scene_id", remote.get("scene_id").deepCopy());
        return view;
    }

    private static void mergeRemote(JsonObject shot, JsonObject remote, JsonObject mapping) {
        String description = ProductionScript.string(remote, "description");
        String framing = ProductionScript.string(remote, "shot_type");
        String prompt = ProductionScript.string(remote, "video_prompt");
        double remoteSeconds = seconds(remote, "duration");
        long remoteDuration = Math.round(remoteSeconds * 1000);
        if (!description.isBlank()) shot.addProperty("action", description);
        if (!framing.isBlank()) shot.addProperty("framing", framing);
        if (!prompt.isBlank()) shot.addProperty("prompt", prompt);
        else shot.remove("prompt");
        int projected = mapping == null ? 0 : number(mapping, "projectedDurationSeconds");
        boolean unchangedProjection = projected > 0 && Math.abs(remoteSeconds - projected) < 0.001;
        if (remoteDuration > 0 && !unchangedProjection) shot.addProperty("durationMs", remoteDuration);
    }

    private static JsonObject newShot(JsonObject remote, JsonObject newShots) {
        String remoteId = markerId(remote, "id");
        String number = String.valueOf(number(remote, "storyboard_number"));
        JsonObject supplied = newShots.has(remoteId) && newShots.get(remoteId).isJsonObject()
                ? newShots.getAsJsonObject(remoteId)
                : newShots.has(number) && newShots.get(number).isJsonObject()
                ? newShots.getAsJsonObject(number) : null;
        if (supplied == null) throw new BusinessException(409, "火宝新增镜头 " + remoteId + " 缺少必要字段，请先补齐再应用");
        var shot = new JsonObject();
        shot.addProperty("id", text(supplied, "id"));
        shot.addProperty("action", text(supplied, "action"));
        shot.addProperty("framing", text(supplied, "framing"));
        shot.addProperty("source", text(supplied, "source"));
        shot.addProperty("transition", text(supplied, "transition"));
        long duration = positiveLong(supplied, "durationMs", "新增镜头时长");
        shot.addProperty("durationMs", duration);
        String prompt = optional(supplied, "prompt", 10000);
        if (!prompt.isBlank()) shot.addProperty("prompt", prompt);
        shot.add("dialogue", new JsonArray());
        if (supplied.has("dialogue") && supplied.get("dialogue").isJsonArray()) {
            shot.add("dialogue", supplied.get("dialogue").deepCopy());
        }
        if (supplied.has("performance") && supplied.get("performance").isJsonArray()) {
            shot.add("performance", supplied.get("performance").deepCopy());
        }
        if (supplied.has("productionSpec") && supplied.get("productionSpec").isJsonObject()) {
            shot.add("productionSpec", supplied.get("productionSpec").deepCopy());
        }
        return shot;
    }

    private static JsonObject partialBody(JsonObject shot, int number, int projectedSeconds, JsonObject fields, String episodeId) {
        var body = new JsonObject();
        body.addProperty("episode_id", Long.parseLong(episodeId));
        body.addProperty("storyboard_number", number);
        body.addProperty("title", ProductionScript.string(shot, "id"));
        body.addProperty("description", ProductionScript.string(shot, "action"));
        body.addProperty("duration", projectedSeconds);
        copyBindings(body, fields);
        return body;
    }

    private static JsonObject remoteBody(JsonObject shot, int projectedSeconds, JsonObject fields) {
        var body = new JsonObject();
        body.addProperty("title", ProductionScript.string(shot, "id"));
        body.addProperty("description", ProductionScript.string(shot, "action"));
        body.addProperty("shot_type", ProductionScript.string(shot, "framing"));
        body.addProperty("duration", projectedSeconds);
        String prompt = ProductionScript.string(shot, "prompt");
        if (!prompt.isBlank()) {
            body.addProperty("video_prompt", prompt.length() > 10000 ? prompt.substring(0, 10000) : prompt);
            body.addProperty("image_prompt", prompt.length() > 10000 ? prompt.substring(0, 10000) : prompt);
        }
        copyBindings(body, fields);
        return body;
    }

    private static void copyBindings(JsonObject body, JsonObject fields) {
        if (fields.has("sceneId") && fields.get("sceneId").isJsonPrimitive()) body.add("scene_id", fields.get("sceneId").deepCopy());
        if (fields.has("characterIds") && fields.get("characterIds").isJsonArray()) body.add("character_ids", fields.get("characterIds").deepCopy());
        if (fields.has("propIds") && fields.get("propIds").isJsonArray()) body.add("prop_ids", fields.get("propIds").deepCopy());
    }

    private static String applyToken(String output, JsonObject binding, JsonArray remote) {
        var rows = new ArrayList<JsonObject>();
        for (var raw : remote) if (raw.isJsonObject()) rows.add(raw.getAsJsonObject());
        rows.sort(Comparator.comparingInt(row -> number(row, "storyboard_number")));
        var canonical = new StringBuilder(output).append('\n')
                .append(ProductionScript.string(binding, "dramaId")).append('|')
                .append(ProductionScript.string(binding, "episodeId")).append('\n');
        if (binding.has("shots") && binding.get("shots").isJsonObject()) {
            var mapping = binding.getAsJsonObject("shots");
            var keys = new ArrayList<>(mapping.keySet());
            keys.sort(String::compareTo);
            for (String key : keys) {
                var value = mapping.getAsJsonObject(key);
                canonical.append(key).append('=')
                        .append(ProductionScript.string(value, "storyboardId")).append(':')
                        .append(number(value, "projectedDurationSeconds")).append('\n');
            }
        }
        for (var row : rows) {
            canonical.append(markerId(row, "id")).append('|')
                    .append(number(row, "storyboard_number")).append('|')
                    .append(ProductionScript.string(row, "title")).append('|')
                    .append(ProductionScript.string(row, "description")).append('|')
                    .append(ProductionScript.string(row, "shot_type")).append('|')
                    .append(seconds(row, "duration")).append('|')
                    .append(ProductionScript.string(row, "video_prompt")).append('\n');
        }
        return WorkspaceService.shaText(canonical.toString());
    }

    private static String markerId(JsonObject row, String key) {
        var value = row.get(key);
        if (value == null || value.isJsonNull() || !value.isJsonPrimitive()) return "";
        return value.getAsString();
    }

    private static int projectedSeconds(long durationMs) {
        long rounded = Math.round(durationMs / 1000.0);
        return (int) Math.max(2, Math.min(30, rounded));
    }

    private static double seconds(JsonObject row, String key) {
        var value = row.get(key);
        if (value == null || !value.isJsonPrimitive() || !value.getAsJsonPrimitive().isNumber()) return 0;
        try {
            return value.getAsBigDecimal().doubleValue();
        } catch (NumberFormatException e) {
            return 0;
        }
    }

    private static int number(JsonObject row, String key) {
        var value = row.get(key);
        if (value == null || !value.isJsonPrimitive()) return 0;
        try {
            return value.getAsBigDecimal().intValueExact();
        } catch (ArithmeticException | NumberFormatException e) {
            return 0;
        }
    }

    private static long numberLong(JsonObject row, String key) {
        var value = row.get(key);
        if (value == null || !value.isJsonPrimitive() || !value.getAsJsonPrimitive().isNumber()) return 0;
        try {
            return value.getAsBigDecimal().longValueExact();
        } catch (ArithmeticException | NumberFormatException e) {
            return 0;
        }
    }

    private static long positiveLong(JsonObject row, String key, String label) {
        long value = numberLong(row, key);
        if (value <= 0) throw new BusinessException(400, label + "必须为正整数");
        return value;
    }

    private byte[] bytes(MediaRecord record) {
        try (InputStream in = media.resource(record).getInputStream()) {
            byte[] value = in.readNBytes(50 * 1024 * 1024 + 1);
            if (value.length > 50 * 1024 * 1024) throw new BusinessException(413, "送审原件超过 50MB");
            return value;
        } catch (IOException e) {
            throw new BusinessException(503, "送审原件读取失败");
        }
    }

    private static String fileId(String fileRef) {
        if (fileRef == null || !fileRef.matches("/api/v1/files/[A-Za-z0-9_-]+")) {
            throw new BusinessException(409, "送审原件引用无效");
        }
        return fileRef.substring(fileRef.lastIndexOf('/') + 1);
    }

    private static String sha(byte[] bytes) {
        try {
            return HexFormat.of().formatHex(java.security.MessageDigest.getInstance("SHA-256").digest(bytes));
        } catch (java.security.NoSuchAlgorithmException e) {
            throw new IllegalStateException(e);
        }
    }

    private static long expectedVersion(JsonObject request) {
        var value = request.get("expectedVersion");
        if (value == null || !value.isJsonPrimitive() || !value.getAsJsonPrimitive().isNumber()) {
            throw new BusinessException(400, "缺少 expectedVersion");
        }
        try {
            long number = value.getAsBigDecimal().longValueExact();
            if (number < 0) throw new BusinessException(400, "expectedVersion 无效");
            return number;
        } catch (ArithmeticException e) {
            throw new BusinessException(400, "expectedVersion 无效");
        }
    }

    private static String text(JsonObject row, String key) {
        String value = optional(row, key, 10000);
        if (value.isBlank()) throw new BusinessException(400, "缺少 " + key);
        return value;
    }

    private static String optional(JsonObject row, String key, int max) {
        var value = row.get(key);
        if (value == null || value.isJsonNull()) return "";
        if (!value.isJsonPrimitive() || !value.getAsJsonPrimitive().isString()) {
            throw new BusinessException(400, key + " 必须为字符串");
        }
        String result = value.getAsString().strip();
        if (result.length() > max) throw new BusinessException(400, key + " 过长");
        return result;
    }

    private static String optionalId(JsonObject row, String key) {
        var value = row.get(key);
        if (value == null || value.isJsonNull()) return "";
        return idValue(value.getAsString(), key);
    }

    private static String id(JsonObject row, String key, String label) {
        return idValue(text(row, key), label);
    }

    private static String idValue(String value, String label) {
        if (value == null || !value.matches("[A-Za-z0-9_-]{1,100}")) {
            throw new BusinessException(400, label + "编号无效");
        }
        return value;
    }

    private static String now() {
        return Instant.now().toString();
    }
}
