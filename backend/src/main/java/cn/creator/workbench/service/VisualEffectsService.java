package cn.creator.workbench.service;

import cn.creator.workbench.api.WorkspaceCommand;
import cn.creator.workbench.persistence.MediaRecord;
import com.google.gson.*;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Service;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;

import java.io.*;
import java.math.BigDecimal;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.time.Instant;
import java.util.*;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicReference;

/**
 * 视觉特效任务：FLUX.2 Klein 多参考角色定妆与 SAM3 视频跟踪 + MiniMax H3 Fun ControlNet 局部重绘。
 * 只提交服务端内置工作流快照，幂等任务与结果保存在作品 productionTools.visualEffects；
 * 受理未知只对账不重投，回收结果是新增素材，不覆盖来源原件。
 */
@Service
public class VisualEffectsService {
    private static final int MAX_MEDIA_BYTES = 50 * 1024 * 1024;
    private static final int MAX_JOBS = 500;
    private static final int MAX_ACTIVE = 8;
    private static final int FPS = 24;
    private static final Set<Integer> FRAME_OPTIONS = Set.of(124, 175, 226, 277);
    private static final Map<String, String> VIEWS = Map.of(
            "FRONT", "正面", "SIDE", "侧面", "BACK", "背面", "THREE_QUARTER", "四分之三侧面");
    private static final Map<String, String> IMAGE_EXT = Map.of("image/png", "png", "image/jpeg", "jpg", "image/webp", "webp");
    private static final Map<String, String> VIDEO_EXT = Map.of("video/mp4", "mp4", "video/webm", "webm");
    private static final Set<String> ACTIVE_STATES = Set.of("QUEUED", "SUBMITTING", "RUNNING", "UNKNOWN", "COLLECTING");

    private final WorkspaceService workspace;
    private final MediaService media;
    private final ComfyClient client;
    private final VisualEffectsConfig config;
    private final VisualEffectsWorkflows workflows;
    private final VisualEffectsComfy comfy;
    private final VisualEffectsProbe probe;
    private final VisualEffectsMediaStore mediaStore;
    private final TransactionTemplate tx;

    public VisualEffectsService(WorkspaceService workspace, MediaService media, ComfyClient client,
                                VisualEffectsConfig config, VisualEffectsWorkflows workflows,
                                VisualEffectsComfy comfy, VisualEffectsProbe probe,
                                VisualEffectsMediaStore mediaStore, PlatformTransactionManager transactionManager) {
        this.workspace = workspace;
        this.media = media;
        this.client = client;
        this.config = config;
        this.workflows = workflows;
        this.comfy = comfy;
        this.probe = probe;
        this.mediaStore = mediaStore;
        this.tx = new TransactionTemplate(transactionManager);
    }

    public JsonObject readiness() {
        var out = new JsonObject();
        boolean online = false;
        JsonObject info = null;
        try {
            client.get("/system_stats");
            info = client.get("/object_info");
            online = true;
        } catch (Exception ignored) {
            /* 离线不暴露内部地址和异常详情。 */
        }
        out.addProperty("online", online);
        out.addProperty("message", online ? "本机 ComfyUI 已连接（仅使用显式启用的本机回环实例）"
                : "本机 ComfyUI 未启动或不可达；视觉特效不会自动启动实例");
        out.addProperty("fps", FPS);
        var frames = new JsonArray();
        FRAME_OPTIONS.stream().sorted().forEach(frames::add);
        out.add("frameOptions", frames);
        out.addProperty("maxMediaBytes", MAX_MEDIA_BYTES);
        var loaded = config.load();
        var items = new JsonArray();
        items.add(fluxReadiness(loaded, online, info));
        items.add(inpaintReadiness(loaded, online, info));
        out.add("items", items);
        return out;
    }

    private JsonObject fluxReadiness(VisualEffectsConfig.Loaded loaded, boolean online, JsonObject info) {
        var settings = config.fluxKlein(loaded);
        var item = baseItem("flux-klein", "FLUX.2 Klein 4B 定妆/多图编辑", "FLUX_KLEIN", VisualEffectsWorkflows.FLUX_FILE, settings.enabled());
        var problems = new ArrayList<String>();
        if (settings.problem() != null) problems.add(settings.problem());
        var nodes = new JsonArray();
        var weights = new JsonArray();
        var params = new JsonArray();
        boolean graphOk = true;
        if (settings.readyConfig() && online) {
            try {
                var graph = workflows.buildFlux(settings, "readiness", 0, List.of("creator-ref-" + "0".repeat(64) + ".png"));
                var check = comfy.validatePreUpload(graph, info, workflows.fluxWeights());
                check.missingNodes().forEach(nodes::add);
                check.missingWeights().forEach(weights::add);
                check.invalidParams().forEach(params::add);
                appendValidationProblems(problems, check);
            } catch (Exception e) {
                graphOk = false;
                problems.add(e instanceof BusinessException ? e.getMessage() : "FLUX.2 Klein 工作流构建失败");
            }
        } else if (!online) {
            problems.add("本机 ComfyUI 未启动或不可达，未检查节点与权重");
        }
        item.addProperty("ready", settings.readyConfig() && online && graphOk && nodes.isEmpty() && weights.isEmpty() && params.isEmpty());
        item.addProperty("configured", settings.readyConfig());
        item.add("missingNodes", nodes);
        item.add("missingWeights", weights);
        item.add("invalidParams", params);
        item.addProperty("message", problems.isEmpty() ? "工作流节点及权重可用" : String.join("；", problems));
        return item;
    }

    private JsonObject inpaintReadiness(VisualEffectsConfig.Loaded loaded, boolean online, JsonObject info) {
        var sam3 = config.sam3(loaded);
        var h3 = config.h3FunControl(loaded);
        var item = baseItem("sam3-h3-inpaint", "SAM3 视频跟踪 + H3 Fun ControlNet 局部重绘", "TRACK_REDRAW",
                VisualEffectsWorkflows.INPAINT_FILE, sam3.enabled() || h3.enabled());
        var problems = new ArrayList<String>();
        if (sam3.problem() != null) problems.add(sam3.problem());
        if (h3.problem() != null) problems.add(h3.problem());
        var nodes = new JsonArray();
        var weights = new JsonArray();
        var params = new JsonArray();
        boolean configured = sam3.readyConfig() && h3.readyConfig();
        boolean graphOk = true;
        if (configured && online) {
            try {
                var region = new JsonObject();
                region.addProperty("x", 1);
                region.addProperty("y", 1);
                var graph = workflows.buildInpaint(h3, sam3, "readiness", 0, "creator-ref-" + "0".repeat(64) + ".mp4",
                        "目标", "POINT", region, 384, 640, 124, 1.0, 0.0, 1.0);
                var check = comfy.validatePreUpload(graph, info, workflows.inpaintWeights());
                check.missingNodes().forEach(nodes::add);
                check.missingWeights().forEach(weights::add);
                check.invalidParams().forEach(params::add);
                appendValidationProblems(problems, check);
            } catch (Exception e) {
                graphOk = false;
                problems.add(e instanceof BusinessException ? e.getMessage() : "SAM3/H3 工作流构建失败");
            }
        } else if (!online) {
            problems.add("本机 ComfyUI 未启动或不可达，未检查节点与权重");
        }
        item.addProperty("ready", configured && online && graphOk && nodes.isEmpty() && weights.isEmpty() && params.isEmpty());
        item.addProperty("configured", configured);
        item.add("missingNodes", nodes);
        item.add("missingWeights", weights);
        item.add("invalidParams", params);
        item.addProperty("message", problems.isEmpty() ? "工作流节点及权重可用" : String.join("；", problems));
        return item;
    }

    private static JsonObject baseItem(String id, String name, String kind, String workflow, boolean enabled) {
        var item = new JsonObject();
        item.addProperty("id", id);
        item.addProperty("name", name);
        item.addProperty("kind", kind);
        item.addProperty("workflow", workflow);
        item.addProperty("enabled", enabled);
        item.addProperty("ready", false);
        return item;
    }

    private static void appendValidationProblems(List<String> problems, VisualEffectsComfy.Validation check) {
        if (!check.missingNodes().isEmpty()) problems.add("缺少节点：" + String.join("、", check.missingNodes()));
        if (!check.missingWeights().isEmpty()) problems.add("缺少权重或模型选项：" + String.join("、", check.missingWeights()) + "，请在 model.local 的 visualEffects 中配置本机实际存在的权重文件名");
        if (!check.invalidParams().isEmpty()) problems.add("工作流参数不可用：" + String.join("、", check.invalidParams()));
    }

    public JsonArray list(String projectId) {
        var state = workspace.load();
        var project = project(state, projectId);
        var result = new JsonArray();
        var jobs = jobsOf(project, false);
        if (jobs == null) return result;
        for (int i = jobs.size() - 1; i >= 0; i--) result.add(summary(jobs.get(i).getAsJsonObject()));
        return result;
    }

    public JsonObject detail(String projectId, String id) {
        var state = workspace.load();
        var project = project(state, projectId);
        return summary(requireJob(project, id));
    }

    public synchronized JsonObject create(JsonObject request) {
        String id = text(request, "id", 100);
        if (!id.matches("vfx_[a-zA-Z0-9_-]{8,90}")) throw bad("任务编号无效");
        String projectId = text(request, "projectId", 90);
        String kind = text(request, "kind", 40);
        if (!Set.of("FLUX_KLEIN", "TRACK_REDRAW").contains(kind)) throw bad("视觉特效类型无效");
        String batchId = optionalText(request, "batchId", 100);
        if (!batchId.isEmpty() && !batchId.matches("[A-Za-z0-9_-]{1,100}")) throw bad("目标批次编号无效");
        long seed = seed(request);

        var state = workspace.load();
        var project = project(state, projectId);
        var existing = findJob(project, id);
        if (existing != null) {
            var canonical = canonical(kind, request, projectId, seed, batchId, state, project, false);
            if (projectId.equals(existing.get("projectId").getAsString()) && canonical.equals(existing.getAsJsonObject("request"))) {
                return summary(existing);
            }
            throw new BusinessException(409, "任务 ID 已用于不同请求");
        }
        var productionNodes = productionNodeIds(project, request, kind, batchId);
        for (String nodeId : productionNodes) workspace.requireExecutable(project, nodeId);

        var loaded = config.load();
        JsonObject info;
        try {
            client.get("/system_stats");
            info = client.get("/object_info");
        } catch (Exception e) {
            throw new BusinessException(503, "本机 ComfyUI 未启动或不可达，视觉特效暂不可用");
        }

        var canonical = canonical(kind, request, projectId, seed, batchId, state, project, true);
        JsonObject job = new JsonObject();
        job.addProperty("id", id);
        job.addProperty("projectId", projectId);
        job.addProperty("kind", kind);
        job.addProperty("state", "QUEUED");
        job.addProperty("promptId", UUID.randomUUID().toString());
        job.addProperty("createdAt", now());
        job.addProperty("updatedAt", now());
        job.addProperty("seed", seed);
        job.addProperty("message", "已排队，等待提交本机 ComfyUI");
        job.add("request", canonical);
        var productionNodeArray = new JsonArray();
        productionNodes.forEach(productionNodeArray::add);
        job.add("productionNodeIds", productionNodeArray);
        if (!batchId.isEmpty()) job.addProperty("batchId", batchId);

        var references = new JsonArray();
        var inputChecks = new JsonArray();
        if ("FLUX_KLEIN".equals(kind)) {
            var flux = config.fluxKlein(loaded);
            if (!flux.readyConfig()) throw new BusinessException(409, "FLUX.2 Klein 不可用：" + flux.problem());
            var prompt = text(request, "prompt", 4000);
            String view = text(request, "view", 30);
            String viewLabel = VIEWS.get(view);
            if (viewLabel == null) throw bad("角色视图无效");
            String finalPrompt = prompt + "\n\n角色定妆视图：" + viewLabel + "。保持同一角色身份、服饰与比例一致，生成清晰可用的角色参考图。";
            job.addProperty("prompt", prompt);
            job.addProperty("finalPrompt", finalPrompt);
            job.addProperty("view", view);
            var refs = request.get("references");
            if (refs == null || !refs.isJsonArray() || refs.getAsJsonArray().size() < 1 || refs.getAsJsonArray().size() > 4) {
                throw bad("FLUX.2 Klein 多参考需要选择 1 至 4 张本作品图片");
            }
            var filenames = new ArrayList<String>();
            for (var raw : refs.getAsJsonArray()) {
                var resolved = resolveRef(state, project, projectId, raw, IMAGE_EXT, false);
                String ext = IMAGE_EXT.get(resolved.mediaType);
                String filename = "creator-ref-" + resolved.sha256 + "." + ext;
                references.add(reference(resolved, filename));
                filenames.add(filename);
                inputChecks.add(inputCheck(resolved, "IMAGE"));
            }
            job.add("references", references);
            job.add("inputs", inputChecks);
            job.addProperty("outputMedia", "image/png");
            job.addProperty("extension", "png");
            var outputs = new JsonArray();
            outputs.add(VisualEffectsWorkflows.FLUX_OUTPUT_NODE);
            job.add("outputNodeIds", outputs);
            var graph = workflows.buildFlux(flux, finalPrompt, seed, filenames);
            validateOrThrow(graph, info, workflows.fluxWeights(), "FLUX.2 Klein");
            job.add("workflow", graph);
        } else {
            var sam3 = config.sam3(loaded);
            if (!sam3.readyConfig()) throw new BusinessException(409, "SAM3 不可用：" + sam3.problem());
            var h3 = config.h3FunControl(loaded);
            if (!h3.readyConfig()) throw new BusinessException(409, "H3 Fun ControlNet 不可用：" + h3.problem());
            var source = resolveRef(state, project, projectId, request.get("source"), VIDEO_EXT, true);
            var infoVideo = probe.probeVideo(source.bytes, VIDEO_EXT.get(source.mediaType));
            if (Math.abs(infoVideo.fps() - FPS) > 0.001) throw bad("源视频帧率须为 24fps，实际为 " + trimNumber(infoVideo.fps()) + "fps；不自动重采样或补静帧");
            if (!FRAME_OPTIONS.contains(infoVideo.frames())) throw bad("源视频帧数须为 124、175、226 或 277 帧之一（与 24fps 时长档位严格一致），实际为 " + infoVideo.frames() + " 帧；不补静帧或截断");
            if (infoVideo.width() % 32 != 0 || infoVideo.height() % 32 != 0 || infoVideo.width() > 2048 || infoVideo.height() > 2048) {
                throw bad("源视频尺寸须为不超过 2048 且为 32 倍数的宽高，实际为 " + infoVideo.width() + "×" + infoVideo.height());
            }
            var region = parseRegion(request.get("region"), infoVideo.width(), infoVideo.height());
            String target = text(request, "target", 200);
            String prompt = text(request, "prompt", 10000);
            double strength = number(request, "strength", h3.strength(), 0.01, 10.0, "重绘强度");
            double startPercent = number(request, "startPercent", 0.0, 0.0, 1.0, "开始百分比");
            double endPercent = number(request, "endPercent", 1.0, 0.0, 1.0, "结束百分比");
            if (startPercent >= endPercent) throw bad("结束百分比必须大于开始百分比");
            String ext = VIDEO_EXT.get(source.mediaType);
            String filename = "creator-ref-" + source.sha256 + "." + ext;
            references.add(reference(source, filename));
            job.add("references", references);
            inputChecks.add(inputCheck(source, "VIDEO"));
            job.add("inputs", inputChecks);
            job.addProperty("prompt", prompt);
            job.addProperty("target", target);
            job.add("region", region.deepCopy());
            job.addProperty("width", infoVideo.width());
            job.addProperty("height", infoVideo.height());
            job.addProperty("frames", infoVideo.frames());
            job.addProperty("fps", FPS);
            job.addProperty("strength", strength);
            job.addProperty("startPercent", startPercent);
            job.addProperty("endPercent", endPercent);
            job.addProperty("outputMedia", "video/mp4");
            job.addProperty("extension", "mp4");
            var outputs = new JsonArray();
            outputs.add(VisualEffectsWorkflows.INPAINT_OUTPUT_NODE);
            job.add("outputNodeIds", outputs);
            var graph = workflows.buildInpaint(h3, sam3, prompt, seed, filename, target,
                    region.get("type").getAsString(), region, infoVideo.width(), infoVideo.height(), infoVideo.frames(),
                    strength, startPercent, endPercent);
            validateOrThrow(graph, info, workflows.inpaintWeights(), "SAM3/H3 Fun ControlNet");
            job.add("workflow", graph);
        }

        var saved = new AtomicReference<JsonObject>();
        workspace.updateProductionTools(projectId, -1, tools -> {
            var vfx = ensureObject(tools, "visualEffects");
            var jobs = ensureJobs(vfx);
            if (findJobInArray(jobs, id) != null) throw new BusinessException(409, "任务编号已存在，请刷新");
            long active = 0;
            for (var raw : jobs) if (ACTIVE_STATES.contains(raw.getAsJsonObject().get("state").getAsString())) active++;
            if (active >= MAX_ACTIVE) throw new BusinessException(409, "视觉特效进行中或待对账任务已达上限，请先处理现有任务");
            if (jobs.size() >= MAX_JOBS) throw new BusinessException(409, "视觉特效任务记录已达上限，请先归档核对历史");
            jobs.add(job.deepCopy());
            saved.set(job.deepCopy());
        });
        return summary(saved.get());
    }

    private void validateOrThrow(JsonObject graph, JsonObject info, Map<String, String> weights, String label) {
        var check = comfy.validatePreUpload(graph, info, weights);
        if (!check.empty()) {
            var problems = new ArrayList<String>();
            appendValidationProblems(problems, check);
            throw new BusinessException(409, label + " 不可用：" + String.join("；", problems));
        }
    }

    private JsonObject canonical(String kind, JsonObject request, String projectId, long seed, String batchId,
                                 JsonObject state, JsonObject project, boolean loadBytes) {
        var canonical = new JsonObject();
        canonical.addProperty("projectId", projectId);
        canonical.addProperty("kind", kind);
        canonical.addProperty("seed", seed);
        if (!batchId.isEmpty()) canonical.addProperty("batchId", batchId);
        if ("FLUX_KLEIN".equals(kind)) {
            canonical.addProperty("prompt", text(request, "prompt", 4000));
            canonical.addProperty("view", text(request, "view", 30));
            var refs = resolveRequestList(request.get("references"), state, project, projectId, IMAGE_EXT, loadBytes);
            canonical.add("references", refs);
            if (batchId.isEmpty()) return canonical;
        } else {
            canonical.addProperty("prompt", text(request, "prompt", 10000));
            canonical.addProperty("target", text(request, "target", 200));
            var source = resolveRef(state, project, projectId, request.get("source"), VIDEO_EXT, loadBytes);
            var sourceInfo = new JsonObject();
            sourceInfo.addProperty("sha256", source.sha256);
            sourceInfo.addProperty("mediaType", source.mediaType);
            sourceInfo.addProperty("assetId", source.assetId);
            if (source.candidateId != null && !source.candidateId.isEmpty()) sourceInfo.addProperty("candidateId", source.candidateId);
            canonical.add("source", sourceInfo);
            canonical.add("region", regionCanonical(request.get("region")));
            canonical.addProperty("strength", number(request, "strength", 1.0, 0.01, 10.0, "重绘强度"));
            canonical.addProperty("startPercent", number(request, "startPercent", 0.0, 0.0, 1.0, "开始百分比"));
            canonical.addProperty("endPercent", number(request, "endPercent", 1.0, 0.0, 1.0, "结束百分比"));
        }
        return canonical;
    }

    private JsonArray resolveRequestList(JsonElement rawList, JsonObject state, JsonObject project, String projectId,
                                         Map<String, String> types, boolean loadBytes) {
        if (rawList == null || !rawList.isJsonArray() || rawList.getAsJsonArray().size() < 1 || rawList.getAsJsonArray().size() > 4) {
            throw bad("参考图片须为 1 至 4 张本作品素材");
        }
        var result = new JsonArray();
        for (var raw : rawList.getAsJsonArray()) {
            var resolved = resolveRef(state, project, projectId, raw, types, loadBytes);
            var item = new JsonObject();
            item.addProperty("sha256", resolved.sha256);
            item.addProperty("mediaType", resolved.mediaType);
            item.addProperty("assetId", resolved.assetId);
            if (resolved.candidateId != null && !resolved.candidateId.isEmpty()) item.addProperty("candidateId", resolved.candidateId);
            result.add(item);
        }
        return result;
    }

    private JsonObject regionCanonical(JsonElement raw) {
        if (raw == null || !raw.isJsonObject()) throw bad("请提供框选或点选区域");
        var region = raw.getAsJsonObject();
        String type = text(region, "type", 10);
        var out = new JsonObject();
        out.addProperty("type", type);
        if ("BOX".equals(type)) {
            out.addProperty("x", integer(region, "x", 0, 4096, "区域 x"));
            out.addProperty("y", integer(region, "y", 0, 4096, "区域 y"));
            out.addProperty("width", integer(region, "width", 1, 4096, "区域宽度"));
            out.addProperty("height", integer(region, "height", 1, 4096, "区域高度"));
        } else if ("POINT".equals(type)) {
            out.addProperty("x", integer(region, "x", 0, 4096, "点 x"));
            out.addProperty("y", integer(region, "y", 0, 4096, "点 y"));
        } else {
            throw bad("区域类型须为 BOX 或 POINT");
        }
        return out;
    }

    private JsonObject parseRegion(JsonElement raw, int width, int height) {
        var region = regionCanonical(raw);
        String type = region.get("type").getAsString();
        if ("BOX".equals(type)) {
            int x = region.get("x").getAsInt(), y = region.get("y").getAsInt();
            int w = region.get("width").getAsInt(), h = region.get("height").getAsInt();
            if ((long) x + w > width || (long) y + h > height) throw bad("框选区域超出源视频尺寸 " + width + "×" + height);
        } else {
            int x = region.get("x").getAsInt(), y = region.get("y").getAsInt();
            if (x >= width || y >= height) throw bad("点选区域超出源视频尺寸 " + width + "×" + height);
        }
        return region;
    }

    private ResolvedMedia resolveRef(JsonObject state, JsonObject project, String projectId, JsonElement raw,
                                     Map<String, String> allowedTypes, boolean loadBytes) {
        if (raw == null || !raw.isJsonObject()) throw bad("请选择本作品的素材或候选");
        var ref = raw.getAsJsonObject();
        String assetId = optionalText(ref, "assetId", 100);
        String candidateId = optionalText(ref, "candidateId", 100);
        if (assetId.isEmpty() == candidateId.isEmpty()) throw bad("素材引用须提供 assetId 或 candidateId 之一");
        String expectedSha = null, expectedFileRef = null;
        if (!candidateId.isEmpty()) {
            var workbench = project.has("visualWorkbench") && project.get("visualWorkbench").isJsonObject()
                    ? project.getAsJsonObject("visualWorkbench") : null;
            JsonObject candidate = workbench == null ? null : findInArray(workbench.getAsJsonArray("candidates"), candidateId);
            if (candidate == null) throw new BusinessException(404, "找不到候选记录");
            if ("REJECTED".equals(candidate.has("status") ? candidate.get("status").getAsString() : "")) {
                throw new BusinessException(409, "候选已淘汰，不能作为视觉特效输入");
            }
            String kind = candidate.has("mediaKind") ? candidate.get("mediaKind").getAsString() : "";
            boolean imageCandidate = "IMAGE".equals(kind);
            boolean videoCandidate = "VIDEO".equals(kind);
            if ((allowedTypes == IMAGE_EXT && !imageCandidate) || (allowedTypes == VIDEO_EXT && !videoCandidate)) {
                throw bad("候选素材类型与视觉特效输入不匹配");
            }
            assetId = candidate.has("assetId") ? candidate.get("assetId").getAsString() : "";
            expectedSha = candidate.has("sha256") ? candidate.get("sha256").getAsString() : "";
            expectedFileRef = candidate.has("fileRef") ? candidate.get("fileRef").getAsString() : "";
        }
        var asset = assetId.isEmpty() ? null : findProjectAsset(state, projectId, assetId);
        if (asset == null) throw new BusinessException(404, "找不到本作品的素材");
        String fileRef = asset.has("fileRef") ? asset.get("fileRef").getAsString() : "";
        if (!fileRef.matches("/api/v1/files/[A-Za-z0-9_-]{1,64}")) throw bad("素材原件引用无效");
        String assetSha = asset.has("sha256") ? asset.get("sha256").getAsString() : "";
        if (!assetSha.matches("[a-f0-9]{64}")) throw new BusinessException(409, "素材缺少校验值，请重新上传");
        if (expectedSha != null && (!assetSha.equals(expectedSha) || !fileRef.equals(expectedFileRef))) {
            throw new BusinessException(409, "候选素材已变化，请重新核对");
        }
        String fileId = fileRef.substring(fileRef.lastIndexOf('/') + 1);
        var record = media.find(fileId);
        if (!assetSha.equals(record.getSha256())) throw new BusinessException(409, "素材原件校验值不匹配");
        String mediaType = record.getMediaType();
        if (!allowedTypes.containsKey(mediaType)) {
            throw bad(allowedTypes == IMAGE_EXT ? "参考素材须为 PNG、JPEG 或 WebP 图片" : "源素材须为 MP4 或 WebM 视频");
        }
        if (record.getByteSize() <= 0 || record.getByteSize() > MAX_MEDIA_BYTES) {
            throw new BusinessException(413, "素材超过 50MB 上限或为空");
        }
        byte[] bytes = null;
        try {
            if (loadBytes) {
                bytes = readVerified(record);
            } else {
                media.verify(record);
            }
        } catch (BusinessException e) {
            throw e;
        } catch (Exception e) {
            throw new BusinessException(409, "素材原件无法读取或已变化");
        }
        return new ResolvedMedia(assetId, candidateId.isEmpty() ? null : candidateId, fileId, fileRef, assetSha, mediaType, record.getByteSize(), bytes);
    }

    private byte[] readVerified(MediaRecord record) throws IOException {
        try (var input = media.resource(record).getInputStream()) {
            byte[] bytes = input.readNBytes(MAX_MEDIA_BYTES + 1);
            if (bytes.length > MAX_MEDIA_BYTES) throw new BusinessException(413, "素材超过 50MB 上限");
            String hash = HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(bytes));
            if (bytes.length != record.getByteSize() || !hash.equals(record.getSha256())) {
                throw new BusinessException(409, "素材原件校验值不匹配或已变化");
            }
            return bytes;
        } catch (java.security.NoSuchAlgorithmException e) {
            throw new IllegalStateException(e);
        }
    }

    private static JsonObject reference(ResolvedMedia resolved, String filename) {
        var ref = new JsonObject();
        ref.addProperty("fileId", resolved.fileId);
        ref.addProperty("sha256", resolved.sha256);
        ref.addProperty("mediaType", resolved.mediaType);
        ref.addProperty("filename", filename);
        ref.addProperty("size", resolved.size);
        return ref;
    }

    @Scheduled(fixedDelayString = "${workbench.visual-effects.poll-ms:3000}")
    public synchronized void poll() {
        JsonObject state;
        try {
            var loaded = config.load();
            if (!loaded.usable()) return;
            state = workspace.load();
        } catch (Exception e) {
            return;
        }
        if (state == null || !state.has("projects") || !state.get("projects").isJsonArray()) return;
        for (var rawProject : state.getAsJsonArray("projects")) {
            if (rawProject == null || !rawProject.isJsonObject()) continue;
            var project = rawProject.getAsJsonObject();
            if (!project.has("id") || !project.get("id").isJsonPrimitive()) continue;
            if (!project.has("productionTools") || !project.get("productionTools").isJsonObject()) continue;
            var tools = project.getAsJsonObject("productionTools");
            if (!tools.has("visualEffects") || !tools.get("visualEffects").isJsonObject()) continue;
            var vfx = tools.getAsJsonObject("visualEffects");
            if (!vfx.has("jobs") || !vfx.get("jobs").isJsonArray()) continue;
            String projectId = project.get("id").getAsString();
            for (var rawJob : new ArrayList<>(vfx.getAsJsonArray("jobs").asList())) {
                if (!rawJob.isJsonObject()) continue;
                var job = rawJob.getAsJsonObject();
                String id = job.has("id") ? job.get("id").getAsString() : "";
                String stateName = job.has("state") ? job.get("state").getAsString() : "";
                try {
                    if ("SUBMITTING".equals(stateName) || "COLLECTING".equals(stateName)) {
                        transition(projectId, id, stateName, "UNKNOWN", "上次处理中断，已转为待对账；不会重复提交。");
                    } else if ("QUEUED".equals(stateName)) {
                        submit(projectId, id);
                    } else if ("RUNNING".equals(stateName) || "UNKNOWN".equals(stateName)) {
                        reconcile(projectId, id);
                    }
                } catch (Exception ignored) {
                    /* 单个任务异常不影响其他任务；安全状态由下一次对账推进。 */
                }
            }
        }
    }

    private void submit(String projectId, String id) {
        var claimed = new AtomicBoolean();
        var job = updateJob(projectId, id, fresh -> {
            if (!"QUEUED".equals(fresh.get("state").getAsString())) return;
            fresh.addProperty("state", "SUBMITTING");
            fresh.addProperty("message", "正在提交本地视觉特效任务");
            fresh.addProperty("updatedAt", now());
            claimed.set(true);
        });
        if (!claimed.get() || job == null) return;
        JsonObject graph = job.getAsJsonObject("workflow");
        String kind = job.get("kind").getAsString();
        Map<String, String> weights = "FLUX_KLEIN".equals(kind) ? workflows.fluxWeights() : workflows.inpaintWeights();
        try {
            checkSubmissionPrerequisites(projectId, kind, job);
            var info = client.get("/object_info");
            var check = comfy.validatePreUpload(graph, info, weights);
            if (!check.empty()) {
                var problems = new ArrayList<String>();
                appendValidationProblems(problems, check);
                transition(projectId, id, "SUBMITTING", "FAILED", "提交前核对失败：" + String.join("；", problems) + "；任务未提交。");
                return;
            }
        } catch (BusinessException e) {
            transition(projectId, id, "SUBMITTING", "FAILED", e.getMessage() + "；任务未提交。");
            return;
        } catch (Exception e) {
            transition(projectId, id, "SUBMITTING", "FAILED", "本机 ComfyUI 不可用，任务未提交。");
            return;
        }
        try {
            if (job.has("references")) {
                for (var raw : job.getAsJsonArray("references")) {
                    var ref = raw.getAsJsonObject();
                    var record = media.find(ref.get("fileId").getAsString());
                    byte[] bytes = readVerified(record);
                    if (!HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(bytes)).equals(ref.get("sha256").getAsString())) {
                        throw new BusinessException(409, "参考素材原件已变化");
                    }
                    client.uploadReference(ref.get("filename").getAsString(), bytes);
                }
            }
        } catch (Exception e) {
            String message = e instanceof BusinessException ? e.getMessage() : "参考素材不可用";
            transition(projectId, id, "SUBMITTING", "FAILED", message + "；任务未提交。");
            return;
        }
        try {
            var info = client.get("/object_info");
            var check = comfy.validate(graph, info, weights);
            if (!check.empty()) {
                var problems = new ArrayList<String>();
                appendValidationProblems(problems, check);
                transition(projectId, id, "SUBMITTING", "FAILED", "上传后核对失败：" + String.join("；", problems) + "；任务未提交。");
                return;
            }
        } catch (Exception e) {
            String message = e instanceof BusinessException ? e.getMessage() : "上传后无法重新核对本机 ComfyUI";
            transition(projectId, id, "SUBMITTING", "FAILED", message + "，任务未提交。");
            return;
        }
        try {
            checkSubmissionPrerequisites(projectId, kind, job);
        } catch (BusinessException e) {
            transition(projectId, id, "SUBMITTING", "FAILED", e.getMessage() + "；任务未提交。");
            return;
        } catch (Exception e) {
            transition(projectId, id, "SUBMITTING", "FAILED", "提交前复核作品或输入失败，任务未提交。");
            return;
        }
        try {
            var body = new JsonObject();
            body.add("prompt", graph.deepCopy());
            body.addProperty("prompt_id", job.get("promptId").getAsString());
            body.addProperty("client_id", UUID.randomUUID().toString());
            var response = client.submit(body);
            if (response.statusCode() == 400) {
                transition(projectId, id, "SUBMITTING", "FAILED", "工作流被 ComfyUI 拒绝，请检查节点及参数。");
                return;
            }
            if (response.statusCode() >= 200 && response.statusCode() < 300) {
                var reply = JsonParser.parseString(response.body()).getAsJsonObject();
                if (reply.has("prompt_id") && job.get("promptId").getAsString().equals(reply.get("prompt_id").getAsString())) {
                    transition(projectId, id, "SUBMITTING", "RUNNING", "已受理，等待生成完成。");
                    return;
                }
            }
            transition(projectId, id, "SUBMITTING", "UNKNOWN", "提交回执不匹配，结果未知，正在对账；不会重复提交。");
        } catch (Exception e) {
            transition(projectId, id, "SUBMITTING", "UNKNOWN", "提交结果未知，正在对账；不会自动重复提交。");
        }
    }

    private void reconcile(String projectId, String id) throws Exception {
        var project = project(workspace.load(), projectId);
        var job = requireJob(project, id);
        String promptId = job.get("promptId").getAsString();
        JsonObject history;
        try {
            history = client.get("/history/" + promptId);
        } catch (Exception e) {
            if ("RUNNING".equals(job.get("state").getAsString())) {
                transition(projectId, id, "RUNNING", "UNKNOWN", "连接中断，等待对账；不会重复提交。");
            }
            return;
        }
        if (history.has(promptId) && history.get(promptId).isJsonObject()) {
            var result = history.getAsJsonObject(promptId);
            var status = result.has("status") && result.get("status").isJsonObject() ? result.getAsJsonObject("status") : new JsonObject();
            if (status.has("status_str") && "error".equals(status.get("status_str").getAsString())) {
                transition(projectId, id, job.get("state").getAsString(), "FAILED", "ComfyUI 执行失败，请检查服务日志。");
                return;
            }
            if (status.has("completed") && status.get("completed").getAsBoolean()) {
                var file = findOutput(result, job);
                if (file == null) {
                    String expected = "FLUX_KLEIN".equals(job.get("kind").getAsString()) ? "PNG" : "MP4";
                    transition(projectId, id, job.get("state").getAsString(), "FAILED", "任务完成但未找到登记的 " + expected + " 输出。");
                    return;
                }
                collect(projectId, id, job, file);
                return;
            }
        }
        try {
            if (inQueue(client.get("/queue"), promptId)) {
                if ("UNKNOWN".equals(job.get("state").getAsString())) {
                    transition(projectId, id, "UNKNOWN", "RUNNING", "已在队列或运行中找到原任务。");
                }
                return;
            }
        } catch (Exception ignored) {
            /* 队列暂时不可读时保持原状态等待下一轮。 */
        }
        if ("RUNNING".equals(job.get("state").getAsString())) {
            transition(projectId, id, "RUNNING", "UNKNOWN", "未找到任务记录，等待对账；不会自动重试。");
        }
    }

    private void collect(String projectId, String id, JsonObject job, JsonObject file) {
        var claimed = new AtomicBoolean();
        updateJob(projectId, id, fresh -> {
            String current = fresh.get("state").getAsString();
            if (!Set.of("RUNNING", "UNKNOWN").contains(current)) return;
            fresh.addProperty("state", "COLLECTING");
            fresh.addProperty("message", "正在回收候选素材");
            fresh.addProperty("updatedAt", now());
            fresh.add("outputFile", file.deepCopy());
            claimed.set(true);
        });
        if (!claimed.get()) return;
        byte[] bytes;
        try {
            String filename = file.get("filename").getAsString();
            String subfolder = file.has("subfolder") && !file.get("subfolder").isJsonNull() ? file.get("subfolder").getAsString() : "";
            if ("FLUX_KLEIN".equals(job.get("kind").getAsString())) {
                bytes = comfy.downloadPng(filename, subfolder, MAX_MEDIA_BYTES);
            } else {
                bytes = client.video(filename, subfolder);
            }
        } catch (BusinessException e) {
            if (e.getStatus() == 503) transition(projectId, id, "COLLECTING", "UNKNOWN", e.getMessage() + "；修复后可继续回收原任务。");
            else transition(projectId, id, "COLLECTING", "FAILED", e.getMessage());
            return;
        } catch (Exception e) {
            transition(projectId, id, "COLLECTING", "UNKNOWN", "候选素材回收暂不可用，将继续对账。");
            return;
        }
        if (!"FLUX_KLEIN".equals(job.get("kind").getAsString())) {
            try {
                var measured = probe.probeVideo(bytes, "mp4");
                int expectWidth = job.get("width").getAsInt();
                int expectHeight = job.get("height").getAsInt();
                int expectFrames = job.get("frames").getAsInt();
                int expectFps = job.has("fps") ? job.get("fps").getAsInt() : FPS;
                if (measured.width() != expectWidth || measured.height() != expectHeight || measured.frames() != expectFrames
                        || Math.abs(measured.fps() - expectFps) > 0.001) {
                    throw new BusinessException(409, "回收视频实测为 " + measured.width() + "×" + measured.height() + "、"
                            + measured.frames() + " 帧 @" + trimNumber(measured.fps()) + "fps，与源视频要求的 "
                            + expectWidth + "×" + expectHeight + "、" + expectFrames + " 帧 @" + expectFps + "fps 不一致，已拒绝入库。");
                }
            } catch (BusinessException e) {
                if (e.getStatus() == 503) transition(projectId, id, "COLLECTING", "UNKNOWN", e.getMessage() + "；修复后可继续回收原任务。");
                else transition(projectId, id, "COLLECTING", "FAILED", e.getMessage());
                return;
            } catch (Exception e) {
                transition(projectId, id, "COLLECTING", "FAILED", "回收视频无法实测帧率、尺寸与帧数，已拒绝入库。");
                return;
            }
        }
        try {
            finalizeCollection(projectId, id, job, bytes);
        } catch (BusinessException e) {
            if (e.getStatus() == 503) transition(projectId, id, "COLLECTING", "UNKNOWN", e.getMessage() + "；修复后可继续回收原任务。");
            else transition(projectId, id, "COLLECTING", "FAILED", e.getMessage());
        } catch (Exception e) {
            transition(projectId, id, "COLLECTING", "UNKNOWN", "候选素材入库暂不可用，将继续对账。");
        }
    }

    private List<String> productionNodeIds(JsonObject project, JsonObject request, String kind, String batchId) {
        var owners = new LinkedHashSet<String>();
        var workbench = project.has("visualWorkbench") && project.get("visualWorkbench").isJsonObject()
                ? project.getAsJsonObject("visualWorkbench") : null;
        if (workbench != null) {
            if (!batchId.isEmpty()) {
                var batch = findInArray(workbench.getAsJsonArray("batches"), batchId);
                if (batch != null) addBatchOwner(workbench, batch, owners);
            }
            if ("FLUX_KLEIN".equals(kind)) {
                var refs = request.get("references");
                if (refs != null && refs.isJsonArray()) {
                    for (var raw : refs.getAsJsonArray()) {
                        if (raw == null || !raw.isJsonObject()) continue;
                        String candidateId = optionalText(raw.getAsJsonObject(), "candidateId", 100);
                        if (!candidateId.isEmpty()) addCandidateOwner(workbench, candidateId, owners);
                    }
                }
            } else {
                var source = request.get("source");
                if (source != null && source.isJsonObject()) {
                    String candidateId = optionalText(source.getAsJsonObject(), "candidateId", 100);
                    if (!candidateId.isEmpty()) addCandidateOwner(workbench, candidateId, owners);
                }
            }
        }
        if (owners.isEmpty()) owners.add("N27");
        return List.copyOf(owners);
    }

    private static void addCandidateOwner(JsonObject workbench, String candidateId, Set<String> owners) {
        var candidate = findInArray(workbench.getAsJsonArray("candidates"), candidateId);
        if (candidate == null || !candidate.has("batchId")) return;
        var batch = findInArray(workbench.getAsJsonArray("batches"), candidate.get("batchId").getAsString());
        if (batch != null) addBatchOwner(workbench, batch, owners);
    }

    private static void addBatchOwner(JsonObject workbench, JsonObject batch, Set<String> owners) {
        if (!batch.has("needId")) return;
        var need = findInArray(workbench.getAsJsonArray("needs"), batch.get("needId").getAsString());
        if (need == null || !need.has("productionNodeId")) return;
        String owner = need.get("productionNodeId").getAsString();
        if (Set.of("N27", "N29").contains(owner)) owners.add(owner);
    }

    private static JsonObject inputCheck(ResolvedMedia media, String mediaKind) {
        var check = new JsonObject();
        check.addProperty("mediaKind", mediaKind);
        check.addProperty("assetId", media.assetId);
        if (media.candidateId != null && !media.candidateId.isEmpty()) check.addProperty("candidateId", media.candidateId);
        check.addProperty("sha256", media.sha256);
        check.addProperty("mediaType", media.mediaType);
        return check;
    }

    private void checkSubmissionPrerequisites(String projectId, String kind, JsonObject job) {
        var state = workspace.load();
        if (state == null) throw new BusinessException(503, "作品工作区暂不可用");
        var project = project(state, projectId);
        if (job.has("productionNodeIds") && job.get("productionNodeIds").isJsonArray()) {
            for (var raw : job.getAsJsonArray("productionNodeIds")) workspace.requireExecutable(project, raw.getAsString());
        } else {
            workspace.requireExecutable(project, "N27");
        }
        var loaded = config.load();
        if ("FLUX_KLEIN".equals(kind)) {
            var flux = config.fluxKlein(loaded);
            if (!flux.readyConfig()) throw new BusinessException(409, "FLUX.2 Klein 配置或能力已失效：" + flux.problem());
        } else {
            var sam3 = config.sam3(loaded);
            if (!sam3.readyConfig()) throw new BusinessException(409, "SAM3 配置或能力已失效：" + sam3.problem());
            var h3 = config.h3FunControl(loaded);
            if (!h3.readyConfig()) throw new BusinessException(409, "H3 Fun ControlNet 配置或能力已失效：" + h3.problem());
        }
        if (!job.has("inputs") || !job.get("inputs").isJsonArray()) return;
        for (var raw : job.getAsJsonArray("inputs")) {
            if (!raw.isJsonObject()) continue;
            var item = raw.getAsJsonObject();
            String assetId = item.get("assetId").getAsString();
            String sha = item.get("sha256").getAsString();
            String mediaType = item.get("mediaType").getAsString();
            var asset = findProjectAsset(state, projectId, assetId);
            if (asset == null) throw new BusinessException(409, "输入素材归属已变化，任务未提交");
            String assetSha = asset.has("sha256") ? asset.get("sha256").getAsString() : "";
            String fileRef = asset.has("fileRef") ? asset.get("fileRef").getAsString() : "";
            if (!sha.equals(assetSha)) throw new BusinessException(409, "输入素材校验值已变化，任务未提交");
            if (!fileRef.matches("/api/v1/files/[A-Za-z0-9_-]{1,64}")) throw new BusinessException(409, "输入素材原件引用无效，任务未提交");
            var record = media.find(fileRef.substring(fileRef.lastIndexOf('/') + 1));
            if (!sha.equals(record.getSha256()) || !mediaType.equals(record.getMediaType())) {
                throw new BusinessException(409, "输入素材原件已变化，任务未提交");
            }
            if (item.has("candidateId")) {
                String candidateId = item.get("candidateId").getAsString();
                var workbench = project.has("visualWorkbench") && project.get("visualWorkbench").isJsonObject()
                        ? project.getAsJsonObject("visualWorkbench") : null;
                var candidate = workbench == null ? null : findInArray(workbench.getAsJsonArray("candidates"), candidateId);
                if (candidate == null) throw new BusinessException(409, "输入候选已不存在，任务未提交");
                if ("REJECTED".equals(candidate.has("status") ? candidate.get("status").getAsString() : "")) {
                    throw new BusinessException(409, "输入候选已淘汰，任务未提交");
                }
                String candidateSha = candidate.has("sha256") ? candidate.get("sha256").getAsString() : "";
                String candidateRef = candidate.has("fileRef") ? candidate.get("fileRef").getAsString() : "";
                String candidateAsset = candidate.has("assetId") ? candidate.get("assetId").getAsString() : "";
                if (!sha.equals(candidateSha) || !fileRef.equals(candidateRef) || !assetId.equals(candidateAsset)) {
                    throw new BusinessException(409, "输入候选归属或原件已变化，任务未提交");
                }
            }
        }
    }

    private void finalizeCollection(String projectId, String id, JsonObject job, byte[] bytes) {
        final String kind = job.get("kind").getAsString();
        final String fileId = UUID.nameUUIDFromBytes(("visual-effects-file:" + projectId + ":" + id).getBytes(StandardCharsets.UTF_8)).toString();
        final String assetId = "asset_" + UUID.nameUUIDFromBytes(("visual-effects-asset:" + projectId + ":" + id).getBytes(StandardCharsets.UTF_8));
        final String mediaType = "FLUX_KLEIN".equals(kind) ? "image/png" : "video/mp4";
        final String extension = "FLUX_KLEIN".equals(kind) ? ".png" : ".mp4";
        final String originalName = ("FLUX_KLEIN".equals(kind) ? "角色定妆参考-" : "局部重绘-") + id + extension;
        final String sha;
        try {
            sha = HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(bytes));
        } catch (java.security.NoSuchAlgorithmException e) {
            throw new IllegalStateException(e);
        }
        final long size = bytes.length;
        final String expectedFileRef = "/api/v1/files/" + fileId;
        tx.executeWithoutResult(status -> {
            JsonObject state = workspace.load();
            if (state == null) throw new BusinessException(503, "作品工作区暂不可用");
            JsonObject project = project(state, projectId);
            JsonObject existingAsset = findProjectAsset(state, projectId, assetId);
            if (existingAsset != null) {
                String assetSha = existingAsset.has("sha256") ? existingAsset.get("sha256").getAsString() : "";
                String assetRef = existingAsset.has("fileRef") ? existingAsset.get("fileRef").getAsString() : "";
                long assetSize = existingAsset.has("size") ? existingAsset.get("size").getAsLong() : -1;
                if (!expectedFileRef.equals(assetRef) || !sha.equals(assetSha) || size != assetSize) {
                    throw new BusinessException(409, "已登记结果与本次回收不一致，请人工核对");
                }
                MediaRecord record = media.find(fileId);
                try {
                    mediaStore.verifyExisting(record, sha, size);
                } catch (IOException e) {
                    throw new BusinessException(503, "已存在候选素材核验暂不可用，将继续对账");
                }
            } else {
                MediaRecord record;
                try {
                    if ("FLUX_KLEIN".equals(kind)) record = mediaStore.savePng(bytes, fileId, originalName);
                    else record = mediaStore.saveMp4(bytes, fileId, originalName);
                } catch (IOException e) {
                    throw new BusinessException(503, "生成原件保存失败，将继续回收原任务");
                }
                if (!sha.equals(record.getSha256()) || size != record.getByteSize() || !fileId.equals(record.getId())) {
                    throw new IllegalStateException("候选原件标识或摘要不一致");
                }
                var asset = new JsonObject();
                asset.addProperty("id", assetId);
                asset.addProperty("name", originalName);
                asset.addProperty("type", mediaType);
                asset.addProperty("size", size);
                asset.addProperty("source", "FLUX_KLEIN".equals(kind) ? "本机 FLUX.2 Klein 多参考" : "本机 SAM3 跟踪 + H3 Fun ControlNet 局部重绘");
                asset.addProperty("fileRef", expectedFileRef);
                asset.addProperty("sha256", sha);
                asset.addProperty("projectId", projectId);
                asset.addProperty("createdAt", now());
                var payload = new JsonObject();
                payload.add("asset", asset);
                state = workspace.execute(new WorkspaceCommand("ADD_ASSET", payload.deepCopy(), state.get("version").getAsLong()));
            }

            var result = new JsonObject();
            result.addProperty("assetId", assetId);
            result.addProperty("fileRef", expectedFileRef);
            result.addProperty("sha256", sha);
            result.addProperty("size", size);
            result.addProperty("mediaType", mediaType);
            if ("FLUX_KLEIN".equals(kind)) {
                int[] dimensions = pngSize(bytes);
                if (dimensions != null) {
                    result.addProperty("imageWidth", dimensions[0]);
                    result.addProperty("imageHeight", dimensions[1]);
                }
            } else {
                result.addProperty("width", job.get("width").getAsInt());
                result.addProperty("height", job.get("height").getAsInt());
                result.addProperty("frames", job.get("frames").getAsInt());
                result.addProperty("fps", FPS);
                result.addProperty("durationMs", Math.round(job.get("frames").getAsInt() * 1000.0 / FPS));
            }
            BatchOutcome outcome = BatchOutcome.none();
            if (job.has("batchId") && !job.get("batchId").getAsString().isEmpty()) {
                outcome = registerBatchCandidate(projectId, id, job, assetId, result, state);
            }
            String message = "FLUX_KLEIN".equals(kind)
                    ? "定妆图已生成并保存到本作品素材库；不覆盖原件，可作为角色参考从已有素材导入。"
                    : "局部重绘已完成并保存到本作品素材库；不覆盖原件，请检查动态镜头后再决定是否采用。";
            if (!outcome.registeredBatchId().isEmpty()) message = message.substring(0, message.length() - 1) + "，并已登记到批次 " + outcome.registeredBatchId() + "。";
            else if (!outcome.message().isEmpty()) message = outcome.message();
            final String finalMessage = message;
            final String finalRegisteredBatch = outcome.registeredBatchId();
            final String finalBatchMessage = outcome.message();
            updateJob(projectId, id, fresh -> {
                if (!"COLLECTING".equals(fresh.get("state").getAsString())) {
                    throw new BusinessException(409, "任务状态已变化，请刷新核对结果");
                }
                fresh.addProperty("state", "SUCCEEDED");
                fresh.addProperty("message", finalMessage);
                fresh.addProperty("updatedAt", now());
                fresh.add("result", result.deepCopy());
                if (!finalRegisteredBatch.isEmpty()) fresh.addProperty("registeredBatchId", finalRegisteredBatch);
                if (!finalBatchMessage.isEmpty()) fresh.addProperty("batchMessage", finalBatchMessage);
            });
        });
    }

    private BatchOutcome registerBatchCandidate(String projectId, String id, JsonObject job, String assetId, JsonObject result, JsonObject state) {
        String batchId = job.get("batchId").getAsString();
        String mediaKind = "FLUX_KLEIN".equals(job.get("kind").getAsString()) ? "IMAGE" : "VIDEO";
        String candidateId = "candidate_" + id;
        var project = project(state, projectId);
        var workbench = project.has("visualWorkbench") && project.get("visualWorkbench").isJsonObject()
                ? project.getAsJsonObject("visualWorkbench") : null;
        if (workbench == null) return BatchOutcome.mismatch("作品没有画面抽卡工作区");
        JsonObject batch = findInArray(workbench.getAsJsonArray("batches"), batchId);
        if (batch == null) return BatchOutcome.mismatch("目标批次已不存在");
        if (!mediaKind.equals(batch.has("mediaKind") ? batch.get("mediaKind").getAsString() : "")) return BatchOutcome.mismatch("目标批次素材类型不匹配");
        var need = findInArray(workbench.getAsJsonArray("needs"), batch.has("needId") ? batch.get("needId").getAsString() : "");
        if (need == null || !need.has("productionNodeId") || !Set.of("N27", "N29").contains(need.get("productionNodeId").getAsString())) {
            return BatchOutcome.mismatch("目标批次的制作归属不可用");
        }
        var candidates = workbench.getAsJsonArray("candidates");
        for (var raw : candidates) {
            var existing = raw.getAsJsonObject();
            if (batchId.equals(existing.get("batchId").getAsString()) && assetId.equals(existing.get("assetId").getAsString())) {
                return new BatchOutcome(batchId, "");
            }
        }
        if (candidateId.length() > 100 || findInArray(candidates, candidateId) != null) return BatchOutcome.mismatch("候选编号已存在");
        var candidate = new JsonObject();
        candidate.addProperty("projectId", projectId);
        candidate.addProperty("id", candidateId);
        candidate.addProperty("batchId", batchId);
        candidate.addProperty("assetId", assetId);
        candidate.addProperty("seed", Long.toString(job.get("seed").getAsLong()));
        candidate.addProperty("costCents", 0);
        candidate.addProperty("note", "来自视觉特效任务 " + id);
        if ("VIDEO".equals(mediaKind)) candidate.addProperty("durationMs", result.has("durationMs") ? result.get("durationMs").getAsLong() : sourceDuration(job));
        workspace.execute(new WorkspaceCommand("IMPORT_VISUAL_CANDIDATE", candidate, state.get("version").getAsLong()));
        return new BatchOutcome(batchId, "");
    }

    private record BatchOutcome(String registeredBatchId, String message) {
        static BatchOutcome none() { return new BatchOutcome("", ""); }
        static BatchOutcome mismatch(String reason) {
            return new BatchOutcome("", "结果已保存到本作品素材库，但未自动登记到目标批次：" + reason + "；可从已有素材导入角色或视频候选。");
        }
    }

    private static long sourceDuration(JsonObject job) {
        if (job.has("frames") && job.has("fps")) return Math.round(job.get("frames").getAsInt() * 1000.0 / job.get("fps").getAsInt());
        return 0;
    }

    private static int[] pngSize(byte[] bytes) {
        if (bytes == null || bytes.length < 24) return null;
        try {
            int w = ((bytes[16] & 0xff) << 24) | ((bytes[17] & 0xff) << 16) | ((bytes[18] & 0xff) << 8) | (bytes[19] & 0xff);
            int h = ((bytes[20] & 0xff) << 24) | ((bytes[21] & 0xff) << 16) | ((bytes[22] & 0xff) << 8) | (bytes[23] & 0xff);
            return w > 0 && h > 0 ? new int[]{w, h} : null;
        } catch (Exception e) {
            return null;
        }
    }

    private static JsonObject findOutput(JsonObject result, JsonObject job) {
        if (!result.has("outputs") || !result.get("outputs").isJsonObject()) return null;
        var outputs = result.getAsJsonObject("outputs");
        String extension = "." + job.get("extension").getAsString();
        if (!job.has("outputNodeIds") || !job.get("outputNodeIds").isJsonArray()) return null;
        for (var rawId : job.getAsJsonArray("outputNodeIds")) {
            String nodeId = rawId.getAsString();
            if (!outputs.has(nodeId) || !outputs.get(nodeId).isJsonObject()) continue;
            var node = outputs.getAsJsonObject(nodeId);
            for (String list : List.of("images", "videos")) {
                if (!node.has(list) || !node.get(list).isJsonArray()) continue;
                for (var raw : node.getAsJsonArray(list)) {
                    if (!raw.isJsonObject()) continue;
                    var file = raw.getAsJsonObject();
                    if (file.has("filename") && file.get("filename").isJsonPrimitive()
                            && file.get("filename").getAsString().toLowerCase(Locale.ROOT).endsWith(extension)
                            && file.has("type") && "output".equals(file.get("type").getAsString())) return file;
                }
            }
        }
        return null;
    }

    private static boolean inQueue(JsonObject queue, String id) {
        for (String name : List.of("queue_running", "queue_pending")) {
            if (!queue.has(name) || !queue.get(name).isJsonArray()) continue;
            for (var raw : queue.getAsJsonArray(name)) {
                if (!raw.isJsonArray()) continue;
                var entry = raw.getAsJsonArray();
                if (entry.size() > 1 && id.equals(entry.get(1).getAsString())) return true;
            }
        }
        return false;
    }

    private JsonObject updateJob(String projectId, String id, java.util.function.Consumer<JsonObject> mutation) {
        var updated = new AtomicReference<JsonObject>();
        workspace.updateProductionTools(projectId, -1, tools -> {
            if (!tools.has("visualEffects") || !tools.get("visualEffects").isJsonObject()) return;
            var vfx = tools.getAsJsonObject("visualEffects");
            if (!vfx.has("jobs") || !vfx.get("jobs").isJsonArray()) return;
            var job = findJobInArray(vfx.getAsJsonArray("jobs"), id);
            if (job == null) return;
            mutation.accept(job);
            updated.set(job.deepCopy());
        });
        return updated.get();
    }

    private void transition(String projectId, String id, String previous, String next, String message) {
        updateJob(projectId, id, job -> {
            if (!previous.equals(job.get("state").getAsString())) return;
            job.addProperty("state", next);
            job.addProperty("message", message);
            job.addProperty("updatedAt", now());
        });
    }

    private static JsonArray jobsOf(JsonObject project, boolean create) {
        if (!project.has("productionTools") || !project.get("productionTools").isJsonObject()) {
            if (!create) return null;
            project.add("productionTools", new JsonObject());
        }
        var tools = project.getAsJsonObject("productionTools");
        if (!tools.has("visualEffects") || !tools.get("visualEffects").isJsonObject()) {
            if (!create) return null;
            tools.add("visualEffects", new JsonObject());
        }
        var vfx = tools.getAsJsonObject("visualEffects");
        if (!vfx.has("jobs") || !vfx.get("jobs").isJsonArray()) {
            if (!create) return null;
            vfx.add("jobs", new JsonArray());
        }
        return vfx.getAsJsonArray("jobs");
    }

    private static JsonObject ensureObject(JsonObject parent, String key) {
        if (!parent.has(key) || !parent.get(key).isJsonObject()) parent.add(key, new JsonObject());
        return parent.getAsJsonObject(key);
    }

    private static JsonArray ensureJobs(JsonObject vfx) {
        if (!vfx.has("jobs") || !vfx.get("jobs").isJsonArray()) vfx.add("jobs", new JsonArray());
        if (!vfx.has("schemaVersion")) vfx.addProperty("schemaVersion", 1);
        return vfx.getAsJsonArray("jobs");
    }

    private static JsonObject requireJob(JsonObject project, String id) {
        if (id == null || !id.matches("vfx_[a-zA-Z0-9_-]{8,90}")) throw bad("任务编号无效");
        var job = findJob(project, id);
        if (job == null) throw new BusinessException(404, "视觉特效任务不存在");
        return job;
    }

    private static JsonObject findJob(JsonObject project, String id) {
        var jobs = jobsOf(project, false);
        return jobs == null ? null : findJobInArray(jobs, id);
    }

    private static JsonObject findJobInArray(JsonArray jobs, String id) {
        for (var raw : jobs) {
            if (raw.isJsonObject() && id.equals(raw.getAsJsonObject().get("id").getAsString())) return raw.getAsJsonObject();
        }
        return null;
    }

    private static JsonObject findInArray(JsonArray array, String id) {
        if (array == null) return null;
        for (var raw : array) {
            if (raw.isJsonObject() && raw.getAsJsonObject().has("id") && id.equals(raw.getAsJsonObject().get("id").getAsString())) return raw.getAsJsonObject();
        }
        return null;
    }

    private static JsonObject findProjectAsset(JsonObject state, String projectId, String id) {
        if (!state.has("assets") || !state.get("assets").isJsonArray()) return null;
        for (var raw : state.getAsJsonArray("assets")) {
            if (!raw.isJsonObject()) continue;
            var asset = raw.getAsJsonObject();
            if (id.equals(asset.has("id") ? asset.get("id").getAsString() : "")
                    && projectId.equals(asset.has("projectId") ? asset.get("projectId").getAsString() : "")) return asset;
        }
        return null;
    }

    private static JsonObject summary(JsonObject job) {
        var o = new JsonObject();
        for (String key : List.of("id", "projectId", "kind", "state", "promptId", "createdAt", "updatedAt", "message",
                "seed", "prompt", "view", "target", "region", "batchId", "width", "height", "frames", "fps",
                "strength", "startPercent", "endPercent", "registeredBatchId", "batchMessage")) {
            if (job.has(key)) o.add(key, job.get(key).deepCopy());
        }
        if (job.has("result")) o.add("result", job.get("result").deepCopy());
        return o;
    }

    private static JsonObject project(JsonObject state, String projectId) {
        if (state.has("projects") && state.get("projects").isJsonArray()) {
            for (var raw : state.getAsJsonArray("projects")) {
                if (raw.isJsonObject() && projectId.equals(raw.getAsJsonObject().has("id") ? raw.getAsJsonObject().get("id").getAsString() : "")) {
                    return raw.getAsJsonObject();
                }
            }
        }
        throw new BusinessException(404, "作品不存在");
    }

    private static long seed(JsonObject request) {
        try {
            var value = request.get("seed");
            String raw;
            if (value == null || value.isJsonNull()) throw new IllegalArgumentException();
            if (value.isJsonPrimitive() && value.getAsJsonPrimitive().isNumber()) raw = value.getAsBigDecimal().toBigIntegerExact().toString();
            else if (value.isJsonPrimitive() && value.getAsJsonPrimitive().isString()) raw = value.getAsString();
            else throw new IllegalArgumentException();
            if (!raw.matches("[0-9]{1,16}")) throw new IllegalArgumentException();
            long seed = Long.parseLong(raw);
            if (seed > 9007199254740991L) throw new IllegalArgumentException();
            return seed;
        } catch (Exception e) {
            throw bad("随机种子必须为 0 至 9007199254740991 的整数");
        }
    }

    private static String text(JsonObject data, String key, int max) {
        try {
            var value = data.get(key);
            if (value == null || !value.isJsonPrimitive() || !value.getAsJsonPrimitive().isString()) throw bad("缺少请求字段：" + key);
            String s = value.getAsString().trim();
            if (s.isEmpty() || s.length() > max) throw bad("请求字段无效：" + key);
            return s;
        } catch (BusinessException e) {
            throw e;
        } catch (Exception e) {
            throw bad("请求字段无效：" + key);
        }
    }

    private static String optionalText(JsonObject data, String key, int max) {
        var value = data.get(key);
        if (value == null || value.isJsonNull()) return "";
        if (!value.isJsonPrimitive() || !value.getAsJsonPrimitive().isString()) throw bad("请求字段无效：" + key);
        String s = value.getAsString().trim();
        if (s.length() > max) throw bad("请求字段过长：" + key);
        return s;
    }

    private static int integer(JsonObject data, String key, int min, int max, String label) {
        try {
            var value = data.get(key);
            if (value == null || !value.isJsonPrimitive() || !value.getAsJsonPrimitive().isNumber()) throw new IllegalArgumentException();
            int n = value.getAsBigDecimal().intValueExact();
            if (n < min || n > max) throw new IllegalArgumentException();
            return n;
        } catch (Exception e) {
            throw bad(label + "须为 " + min + " 至 " + max + " 的整数");
        }
    }

    private static double number(JsonObject data, String key, double fallback, double min, double max, String label) {
        var value = data.get(key);
        if (value == null || value.isJsonNull()) return fallback;
        try {
            if (!value.isJsonPrimitive() || !value.getAsJsonPrimitive().isNumber()) throw new IllegalArgumentException();
            double n = value.getAsDouble();
            if (!Double.isFinite(n) || n < min || n > max) throw new IllegalArgumentException();
            return n;
        } catch (Exception e) {
            throw bad(label + "须为 " + min + " 至 " + max + " 的数值");
        }
    }

    private static String trimNumber(double value) {
        return BigDecimal.valueOf(value).stripTrailingZeros().toPlainString();
    }

    private static String now() {
        return Instant.now().toString();
    }

    private static BusinessException bad(String message) {
        return new BusinessException(400, message);
    }

    private record ResolvedMedia(String assetId, String candidateId, String fileId, String fileRef, String sha256, String mediaType, long size, byte[] bytes) {}

}
