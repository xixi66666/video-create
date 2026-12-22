package cn.creator.workbench.service;

import cn.creator.workbench.api.WorkspaceCommand;
import cn.creator.workbench.persistence.MediaRecord;
import com.google.gson.*;
import jakarta.annotation.PreDestroy;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Service;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;

import java.io.IOException;
import java.io.UncheckedIOException;
import java.time.Instant;
import java.util.*;
import java.util.concurrent.*;
import java.util.regex.Pattern;

/**
 * Remotion 模板渲染服务。
 *
 * <p>只面向 N33 制作字幕与 N34 制作说明画面提供固定模板渲染；模板和参数由服务端白名单
 * 与 Schema 校验，渲染任务持久化在作品 productionTools.remotion，单并发执行并限时。
 * 成功后成片经 MediaService 入库并 ADD_ASSET，记录模板版本与参数快照；不自动完成节点、
 * 不自动通过 N37、不发布。失败与中断保留原因，不产生素材。</p>
 */
@Service
public class RemotionService {
    private static final Logger LOG = LoggerFactory.getLogger(RemotionService.class);
    private static final Pattern ID = Pattern.compile("[A-Za-z0-9_-]{1,90}");
    private static final Pattern JOB_ID = Pattern.compile("rem_[a-f0-9-]{36}");
    private static final Pattern SHA = Pattern.compile("[a-f0-9]{64}");
    private static final Set<String> STAGES = Set.of("N33", "N34");
    private static final int MAX_JOBS = 200;

    private final WorkspaceService workspace;
    private final MediaService media;
    private final RemotionTemplates templates;
    private final RemotionTools tools;
    private final RemotionRenderer renderer;
    private final TransactionTemplate transactions;
    private final Semaphore slots = new Semaphore(1);
    private final Set<String> active = ConcurrentHashMap.newKeySet();
    private final ExecutorService worker = Executors.newSingleThreadExecutor(r -> {
        Thread thread = new Thread(r, "remotion-worker");
        thread.setDaemon(true);
        return thread;
    });

    public RemotionService(WorkspaceService workspace, MediaService media, RemotionTemplates templates,
                           RemotionTools tools, RemotionRenderer renderer, PlatformTransactionManager transactionManager) {
        this.workspace = workspace;
        this.media = media;
        this.templates = templates;
        this.tools = tools;
        this.renderer = renderer;
        this.transactions = new TransactionTemplate(transactionManager);
    }

    @PreDestroy
    void stop() {
        worker.shutdownNow();
    }

    // ---------------------------------------------------------------- readiness & jobs

    public JsonObject readiness() {
        var result = tools.status();
        var rules = new JsonObject();
        var stages = new JsonArray();
        stages.add("N33");
        stages.add("N34");
        rules.add("stages", stages);
        rules.addProperty("autoCompleteNode", false);
        rules.addProperty("outputContainer", "mp4");
        rules.addProperty("templateRequired", true);
        result.add("rules", rules);
        return result;
    }

    public JsonArray jobs(String projectId) {
        requireProjectId(projectId);
        reconcileInterrupted(projectId);
        var state = workspace.load();
        var project = findProject(state, projectId);
        var result = new JsonArray();
        var remotion = remotion(project.getAsJsonObject("productionTools"));
        if (remotion != null && remotion.has("jobs") && remotion.get("jobs").isJsonArray()) {
            for (var raw : remotion.getAsJsonArray("jobs")) {
                var job = raw.getAsJsonObject();
                if (projectId.equals(text(job, "projectId", ""))) result.add(job.deepCopy());
            }
        }
        return result;
    }

    private void reconcileInterrupted(String projectId) {
        var state = workspace.load();
        var project = findProject(state, projectId);
        var remotion = remotion(project.getAsJsonObject("productionTools"));
        if (remotion == null || !remotion.has("jobs") || !remotion.get("jobs").isJsonArray()) return;
        boolean stale = false;
        for (var raw : remotion.getAsJsonArray("jobs")) {
            var job = raw.getAsJsonObject();
            String stateName = text(job, "state", "");
            String id = text(job, "id", "");
            if ((stateName.equals("QUEUED") || stateName.equals("RUNNING")) && !active.contains(id)) {
                stale = true;
                break;
            }
        }
        if (!stale) return;
        try {
            workspace.updateProductionTools(projectId, -1, toolsState -> {
                var rt = ensureRemotion(toolsState);
                for (var raw : rt.getAsJsonArray("jobs")) {
                    var job = raw.getAsJsonObject();
                    String stateName = text(job, "state", "");
                    String id = text(job, "id", "");
                    if ((stateName.equals("QUEUED") || stateName.equals("RUNNING")) && !active.contains(id)) {
                        job.addProperty("state", "INTERRUPTED");
                        job.addProperty("message", "服务重启或任务中断，未生成成片；请核对后重新提交");
                        job.addProperty("updatedAt", now());
                        job.addProperty("interruptedAt", now());
                    }
                }
            });
        } catch (RuntimeException ignored) {
            // 读取列表时对账失败不隐藏已有任务记录
        }
    }

    // ---------------------------------------------------------------- create

    public JsonObject create(JsonObject body) {
        if (body == null) throw bad("请求体必须为对象");
        String id = requiredString(body, "id", 80);
        if (!JOB_ID.matcher(id).matches()) throw bad("任务编号须为 rem_ 加小写 UUID");
        String projectId = requireProjectId(requiredString(body, "projectId", 90));
        long expectedVersion = requiredLong(body, "expectedVersion", 0, Long.MAX_VALUE);
        String nodeId = requiredString(body, "nodeId", 4);
        if (!STAGES.contains(nodeId)) throw bad("Remotion 模板渲染只用于 N33 制作字幕或 N34 制作说明画面");
        String templateId = requiredString(body, "templateId", 64);
        tools.requireReady();
        var template = templates.require(templateId);
        var params = template.validateParams(body.has("params") ? body.get("params") : new JsonObject());
        var canonical = new JsonObject();
        canonical.addProperty("projectId", projectId);
        canonical.addProperty("nodeId", nodeId);
        canonical.addProperty("templateId", template.id());
        canonical.addProperty("templateRevision", template.revision());
        canonical.add("params", params.deepCopy());

        var state = workspace.load();
        var project = findProject(state, projectId);
        if (!project.has("nodes") || !project.getAsJsonObject("nodes").has(nodeId)) throw bad("作品缺少对应制作节点");
        var existing = findJob(project, id);
        if (existing != null) {
            if (canonical.equals(existing.get("request"))) return existing.deepCopy();
            throw new BusinessException(409, "任务编号已用于其他 Remotion 渲染参数");
        }
        if (!slots.tryAcquire()) throw new BusinessException(409, "已有 Remotion 渲染任务正在运行，请等待完成或失败后再提交");
        boolean handedOff = false;
        try {
            var job = new JsonObject();
            job.addProperty("id", id);
            job.addProperty("projectId", projectId);
            job.addProperty("nodeId", nodeId);
            job.addProperty("state", "QUEUED");
            job.addProperty("message", "已受理，等待 Remotion 渲染");
            job.addProperty("createdAt", now());
            job.addProperty("updatedAt", now());
            var templateInfo = template.publicJson();
            templateInfo.remove("params");
            job.add("template", templateInfo);
            job.add("request", canonical.deepCopy());
            try {
                workspace.updateProductionTools(projectId, expectedVersion, toolsState -> {
                    var rt = ensureRemotion(toolsState);
                    var jobs = rt.getAsJsonArray("jobs");
                    for (var raw : jobs) {
                        var row = raw.getAsJsonObject();
                        if (id.equals(text(row, "id", ""))) {
                            if (canonical.equals(row.get("request"))) throw new DuplicateJob();
                            throw new BusinessException(409, "任务编号已用于其他 Remotion 渲染参数");
                        }
                    }
                    if (jobs.size() >= MAX_JOBS) jobs.remove(jobs.size() - 1);
                    jobs.asList().add(0, job.deepCopy());
                });
            } catch (DuplicateJob duplicate) {
                var latest = workspace.load();
                var row = findJob(findProject(latest, projectId), id);
                if (row != null && canonical.equals(row.get("request"))) return row.deepCopy();
                throw new BusinessException(409, "任务编号已存在");
            }
            active.add(id);
            final var requestForWorker = canonical.deepCopy();
            final var templateForWorker = template;
            try {
                worker.submit(() -> runJob(projectId, id, requestForWorker, templateForWorker));
                handedOff = true;
            } catch (RejectedExecutionException e) {
                active.remove(id);
                markFailed(projectId, id, "渲染队列不可用，请稍后重新提交");
                throw new BusinessException(503, "Remotion 渲染队列不可用，请稍后重新提交");
            }
            return job.deepCopy();
        } finally {
            if (!handedOff) {
                active.remove(id);
                slots.release();
            }
        }
    }

    // ---------------------------------------------------------------- execution

    private void runJob(String projectId, String jobId, JsonObject request, RemotionTemplates.Template acceptedTemplate) {
        try {
            updateJob(projectId, jobId, job -> {
                job.addProperty("state", "RUNNING");
                job.addProperty("message", "正在启动 Remotion 渲染");
                job.addProperty("startedAt", now());
            });
            var current = templates.load();
            var template = current.byId().get(acceptedTemplate.id());
            if (template == null || !template.revision().equals(request.get("templateRevision").getAsString())) {
                throw new BusinessException(409, "Remotion 模板版本已变化或已停用，请重新提交任务");
            }
            updateJob(projectId, jobId, job -> job.addProperty("message", "正在渲染模板 " + template.name() + " v" + template.revision()));
            var rendered = renderer.render(template, request.getAsJsonObject("params"));
            persistSuccess(projectId, jobId, rendered, request, template);
        } catch (Throwable error) {
            String message = failureMessage(error);
            LOG.warn("Remotion job {} failed: {}", jobId, message);
            markFailed(projectId, jobId, message);
        } finally {
            active.remove(jobId);
            slots.release();
        }
    }

    private void persistSuccess(String projectId, String jobId, RemotionRenderer.RenderedVideo rendered,
                                JsonObject request, RemotionTemplates.Template template) {
        byte[] bytes = rendered.bytes();
        for (int attempt = 0; attempt < 3; attempt++) {
            try {
                transactions.executeWithoutResult(status -> {
                    var state = workspace.load();
                    long version = state.get("version").getAsLong();
                    var currentProject = findProject(state, projectId);
                    String nodeId = request.get("nodeId").getAsString();
                    if (!currentProject.has("nodes") || !currentProject.getAsJsonObject("nodes").has(nodeId)) {
                        throw new BusinessException(409, "作品已缺少对应制作节点，拒绝登记渲染结果");
                    }
                    String fileId = UUID.randomUUID().toString().toLowerCase(Locale.ROOT);
                    MediaRecord record;
                    try {
                        record = media.saveGeneratedVideo(bytes, fileId);
                    } catch (IOException e) {
                        throw new UncheckedIOException(e);
                    }
                    if (record.getByteSize() != bytes.length || !SHA.matcher(record.getSha256()).matches()) {
                        throw new BusinessException(409, "Remotion 渲染结果保存校验失败");
                    }
                    String assetId = "asset_" + UUID.randomUUID().toString().toLowerCase(Locale.ROOT);
                    var asset = new JsonObject();
                    asset.addProperty("id", assetId);
                    asset.addProperty("name", "Remotion-" + template.id() + "-" + jobId + ".mp4");
                    asset.addProperty("type", "video/mp4");
                    asset.addProperty("size", record.getByteSize());
                    asset.addProperty("source", "Remotion 模板渲染 · " + template.name() + " v" + template.revision());
                    asset.addProperty("fileRef", "/api/v1/files/" + fileId);
                    asset.addProperty("projectId", projectId);
                    asset.addProperty("createdAt", now());
                    asset.addProperty("sha256", record.getSha256());
                    var provenance = new JsonObject();
                    provenance.addProperty("jobId", jobId);
                    provenance.addProperty("nodeId", nodeId);
                    provenance.addProperty("templateId", template.id());
                    provenance.addProperty("templateName", template.name());
                    provenance.addProperty("revision", template.revision());
                    provenance.addProperty("compositionId", template.compositionId());
                    provenance.add("params", request.getAsJsonObject("params").deepCopy());
                    provenance.addProperty("width", rendered.width());
                    provenance.addProperty("height", rendered.height());
                    provenance.addProperty("fps", rendered.fps());
                    provenance.addProperty("durationMs", rendered.durationMs());
                    provenance.addProperty("renderer", "Remotion");
                    provenance.addProperty("generatedAt", now());
                    asset.add("remotion", provenance);
                    var add = new JsonObject();
                    add.add("asset", asset);
                    workspace.execute(new WorkspaceCommand("ADD_ASSET", add, version));
                    workspace.updateProductionTools(projectId, -1, toolsState -> {
                        var job = findJobInTools(toolsState, jobId);
                        if (job == null) throw new BusinessException(409, "任务记录不存在");
                        job.addProperty("state", "SUCCEEDED");
                        job.addProperty("message", "渲染完成，已加入作品素材；请人工核对，不会自动完成节点或通过 N37");
                        job.addProperty("fileRef", "/api/v1/files/" + fileId);
                        job.addProperty("assetId", assetId);
                        job.addProperty("sha256", record.getSha256());
                        job.addProperty("size", record.getByteSize());
                        job.addProperty("durationMs", rendered.durationMs());
                        job.addProperty("width", rendered.width());
                        job.addProperty("height", rendered.height());
                        job.addProperty("fps", rendered.fps());
                        var result = new JsonObject();
                        result.addProperty("fileRef", "/api/v1/files/" + fileId);
                        result.addProperty("assetId", assetId);
                        result.addProperty("sha256", record.getSha256());
                        result.addProperty("size", record.getByteSize());
                        result.addProperty("durationMs", rendered.durationMs());
                        result.addProperty("width", rendered.width());
                        result.addProperty("height", rendered.height());
                        result.addProperty("fps", rendered.fps());
                        result.addProperty("nodeId", nodeId);
                        result.addProperty("templateId", template.id());
                        result.addProperty("revision", template.revision());
                        result.addProperty("compositionId", template.compositionId());
                        job.add("result", result);
                        job.addProperty("updatedAt", now());
                        job.addProperty("completedAt", now());
                    });
                });
                return;
            } catch (RuntimeException error) {
                if (error instanceof UncheckedIOException) {
                    throw new BusinessException(503, "保存 Remotion 成片素材失败");
                }
                BusinessException business = findBusiness(error);
                if (business != null && business.getStatus() == 409 && isWorkspaceConflict(business) && attempt < 2) continue;
                throw error;
            }
        }
    }

    private void updateJob(String projectId, String jobId, java.util.function.Consumer<JsonObject> change) {
        workspace.updateProductionTools(projectId, -1, toolsState -> {
            var job = findJobInTools(toolsState, jobId);
            if (job == null) throw new IllegalStateException("任务记录不存在");
            change.accept(job);
            job.addProperty("updatedAt", now());
        });
    }

    private void markFailed(String projectId, String jobId, String message) {
        try {
            updateJob(projectId, jobId, job -> {
                if ("SUCCEEDED".equals(text(job, "state", ""))) return;
                job.addProperty("state", "FAILED");
                job.addProperty("message", message == null || message.isBlank() ? "Remotion 渲染失败" : VideoPostTools.shorten(message));
                job.addProperty("failedAt", now());
            });
        } catch (RuntimeException error) {
            LOG.warn("无法写入 Remotion 失败状态 {}: {}", jobId, error.getMessage());
        }
    }

    private static String failureMessage(Throwable error) {
        if (error instanceof BusinessException) return error.getMessage();
        if (error instanceof UncheckedIOException && error.getCause() != null) return "成片保存失败：" + error.getCause().getMessage();
        String message = error.getMessage();
        return "Remotion 渲染失败：" + (message == null || message.isBlank() ? error.getClass().getSimpleName() : message);
    }

    private static BusinessException findBusiness(Throwable error) {
        Throwable current = error;
        while (current != null) {
            if (current instanceof BusinessException business) return business;
            current = current.getCause();
        }
        return null;
    }

    private static boolean isWorkspaceConflict(BusinessException error) {
        String message = error.getMessage();
        return message != null && (message.contains("工作区已在其他窗口更新") || message.contains("保存冲突"));
    }

    // ---------------------------------------------------------------- helpers

    private String requireProjectId(String projectId) {
        if (projectId == null || !ID.matcher(projectId).matches()) throw bad("作品编号无效");
        return projectId;
    }

    private static JsonObject findProject(JsonObject state, String projectId) {
        if (state.has("projects") && state.get("projects").isJsonArray()) {
            for (var raw : state.getAsJsonArray("projects")) {
                if (raw.isJsonObject()) {
                    var project = raw.getAsJsonObject();
                    if (projectId.equals(text(project, "id", ""))) return project;
                }
            }
        }
        throw new BusinessException(404, "作品不存在");
    }

    private static JsonObject remotion(JsonObject tools) {
        if (tools == null || !tools.has("remotion") || !tools.get("remotion").isJsonObject()) return null;
        return tools.getAsJsonObject("remotion");
    }

    private static JsonObject ensureRemotion(JsonObject tools) {
        if (!tools.has("remotion") || !tools.get("remotion").isJsonObject()) {
            var rt = new JsonObject();
            rt.addProperty("schemaVersion", 1);
            rt.add("jobs", new JsonArray());
            tools.add("remotion", rt);
        }
        var rt = tools.getAsJsonObject("remotion");
        if (!rt.has("jobs") || !rt.get("jobs").isJsonArray()) rt.add("jobs", new JsonArray());
        return rt;
    }

    private static JsonObject findJob(JsonObject project, String jobId) {
        if (!project.has("productionTools") || !project.get("productionTools").isJsonObject()) return null;
        var rt = remotion(project.getAsJsonObject("productionTools"));
        if (rt == null) return null;
        return findJobInRemotion(rt, jobId);
    }

    private static JsonObject findJobInTools(JsonObject tools, String jobId) {
        var rt = remotion(tools);
        return rt == null ? null : findJobInRemotion(rt, jobId);
    }

    private static JsonObject findJobInRemotion(JsonObject rt, String jobId) {
        if (!rt.has("jobs") || !rt.get("jobs").isJsonArray()) return null;
        for (var raw : rt.getAsJsonArray("jobs")) {
            if (raw.isJsonObject()) {
                var job = raw.getAsJsonObject();
                if (jobId.equals(text(job, "id", ""))) return job;
            }
        }
        return null;
    }

    private static String requiredString(JsonObject body, String key, int max) {
        var value = body.get(key);
        if (value == null || value.isJsonNull() || !value.isJsonPrimitive() || !value.getAsJsonPrimitive().isString()) {
            throw bad("缺少或无效的 " + key);
        }
        String text = value.getAsString();
        if (text.isBlank() || text.length() > max) throw bad(key + " 为空或过长");
        return text;
    }

    private static long requiredLong(JsonObject body, String key, long min, long max) {
        var value = body.get(key);
        if (value == null || value.isJsonNull() || !value.isJsonPrimitive() || !value.getAsJsonPrimitive().isNumber()) {
            throw bad("缺少或无效的 " + key);
        }
        long number;
        try {
            number = value.getAsLong();
        } catch (RuntimeException e) {
            throw bad(key + " 须为整数");
        }
        if (number < min || number > max) throw bad(key + " 超出范围");
        return number;
    }

    private static String text(JsonObject object, String key, String defaultValue) {
        if (object == null || !object.has(key) || object.get(key).isJsonNull()) return defaultValue;
        var value = object.get(key);
        if (!value.isJsonPrimitive()) return defaultValue;
        try {
            return value.getAsString();
        } catch (RuntimeException e) {
            return defaultValue;
        }
    }

    private static BusinessException bad(String message) {
        return new BusinessException(400, message);
    }

    private static String now() {
        return Instant.now().toString();
    }

    private static final class DuplicateJob extends RuntimeException {}
}
