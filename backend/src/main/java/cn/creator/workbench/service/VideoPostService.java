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
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Instant;
import java.util.*;
import java.util.concurrent.*;
import java.util.regex.Pattern;

/**
 * 视频后期实际剪辑合成服务。
 *
 * <p>时间线只读取 {@link ReviewTimeline} 中 N32 优先 N31 的实际 V1 采用记录；所有原件从
 * MediaService 读取并重新校验归属、类型、SHA-256 与实测长度。配音只接受通过
 * {@link MimoTrackVerifier} 校验的当前 MiMo 原轨，输出永远不混入镜头原声。任务状态保存在
 * 作品 productionTools.videoPost，长任务在后台执行，只短暂加工作区锁；成片与 ADD_ASSET
 * 在同一事务提交。不会自动完成 N37 或发布。</p>
 */
@Service
public class VideoPostService {
    private static final Logger LOG = LoggerFactory.getLogger(VideoPostService.class);
    private static final Pattern FILE_REF = Pattern.compile("/api/v1/files/[A-Za-z0-9_-]{1,64}");
    private static final Pattern SHA = Pattern.compile("[a-f0-9]{64}");
    private static final Pattern ID = Pattern.compile("[A-Za-z0-9_-]{1,90}");
    private static final Pattern JOB_ID = Pattern.compile("vpost_[a-f0-9-]{36}");
    private static final Set<String> VIDEO_TYPES = Set.of("video/mp4", "video/webm");
    private static final Set<String> AUDIO_TYPES = Set.of("audio/wav", "audio/x-wav", "audio/mpeg", "audio/mp4", "audio/ogg", "audio/flac");
    private static final int MAX_SEGMENTS = 200;
    private static final int MAX_JOBS = 200;
    private static final long MAX_DURATION_MS = 1_800_000;

    private final WorkspaceService workspace;
    private final MediaService media;
    private final MimoTrackVerifier mimoTracks;
    private final VideoPostTools tools;
    private final VideoPostRenderer renderer;
    private final TransactionTemplate transactions;
    private final Semaphore slots = new Semaphore(1);
    private final Set<String> active = ConcurrentHashMap.newKeySet();
    private final ExecutorService worker = Executors.newSingleThreadExecutor(r -> {
        Thread thread = new Thread(r, "video-post-worker");
        thread.setDaemon(true);
        return thread;
    });

    public VideoPostService(WorkspaceService workspace, MediaService media, MimoTrackVerifier mimoTracks,
                            VideoPostTools tools, VideoPostRenderer renderer, PlatformTransactionManager transactionManager) {
        this.workspace = workspace;
        this.media = media;
        this.mimoTracks = mimoTracks;
        this.tools = tools;
        this.renderer = renderer;
        this.transactions = new TransactionTemplate(transactionManager);
    }

    @PreDestroy
    void stop() {
        worker.shutdownNow();
    }

    // ---------------------------------------------------------------- readiness & plan

    public JsonObject readiness() {
        var result = tools.readiness();
        var rules = new JsonObject();
        rules.addProperty("motionConfirmationRequired", true);
        rules.addProperty("audioModes", "SILENT,MIMO");
        rules.addProperty("defaultOrientation", "PORTRAIT");
        rules.addProperty("portraitBase", "360x640");
        rules.addProperty("landscapeBase", "768x432");
        rules.addProperty("portraitUpscale", "1080x1920");
        rules.addProperty("landscapeUpscale", "1920x1080");
        rules.addProperty("neverReuseClipAudio", true);
        rules.addProperty("autoCompleteN37", false);
        result.add("rules", rules);
        return result;
    }

    public JsonObject plan(String projectId) {
        requireProjectId(projectId);
        var state = workspace.load();
        var project = findProject(state, projectId);
        Path temp = renderer.createTempDirectory("creator-vpost-plan-");
        try {
            var timeline = analyzeTimeline(state, project, temp);
            var result = new JsonObject();
            result.add("timeline", timeline.toJson());
            result.add("audioAssets", listAudioAssets(state, projectId));
            var defaults = new JsonObject();
            defaults.addProperty("orientation", "PORTRAIT");
            defaults.addProperty("fps", 24);
            defaults.addProperty("audioMode", "MIMO");
            result.add("defaults", defaults);
            result.addProperty("workspaceVersion", state.get("version").getAsLong());
            return result;
        } finally {
            renderer.deleteTree(temp);
        }
    }

    public JsonArray jobs(String projectId) {
        requireProjectId(projectId);
        reconcileInterrupted(projectId);
        var state = workspace.load();
        var project = findProject(state, projectId);
        var result = new JsonArray();
        var videoPost = videoPost(project.getAsJsonObject("productionTools"));
        if (videoPost != null && videoPost.has("jobs") && videoPost.get("jobs").isJsonArray()) {
            for (var raw : videoPost.getAsJsonArray("jobs")) {
                var job = raw.getAsJsonObject();
                if (projectId.equals(text(job, "projectId", ""))) result.add(job.deepCopy());
            }
        }
        return result;
    }

    private void reconcileInterrupted(String projectId) {
        var state = workspace.load();
        var project = findProject(state, projectId);
        var videoPost = videoPost(project.getAsJsonObject("productionTools"));
        if (videoPost == null || !videoPost.has("jobs") || !videoPost.get("jobs").isJsonArray()) return;
        boolean stale = false;
        for (var raw : videoPost.getAsJsonArray("jobs")) {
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
            workspace.updateProductionTools(projectId, -1, tools -> {
                var vp = ensureVideoPost(tools);
                for (var raw : vp.getAsJsonArray("jobs")) {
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
        if (!JOB_ID.matcher(id).matches()) throw bad("任务编号须为 vpost_ 加小写 UUID");
        String projectId = requireProjectId(requiredString(body, "projectId", 90));
        long expectedVersion = requiredLong(body, "expectedVersion", 0, Long.MAX_VALUE);
        JsonObject canonical = normalizeRequest(body, projectId);

        var state = workspace.load();
        var project = findProject(state, projectId);
        var existing = findJob(project, id);
        if (existing != null) {
            if (canonical.equals(existing.get("request"))) return existing.deepCopy();
            throw new BusinessException(409, "任务编号已用于其他合成参数");
        }
        if (!canonical.get("motionConfirmed").getAsBoolean()) {
            throw bad("请先人工确认所选动态 V1 镜头均有主体、道具或环境的可见运动，禁止静帧补时");
        }
        boolean realesrgan = canonical.getAsJsonObject("enhance").get("realesrgan").getAsBoolean();
        boolean rife = canonical.getAsJsonObject("enhance").get("rife").getAsBoolean();
        boolean facefusion = canonical.getAsJsonObject("enhance").get("facefusion").getAsBoolean();
        boolean faceConfirmed = canonical.getAsJsonObject("enhance").get("facefusionConfirmed").getAsBoolean();
        if (facefusion && !faceConfirmed) throw bad("FaceFusion 口型修正需确认片段为单人已审核，并接受本机实测结果");
        if (realesrgan) tools.realesrgan();
        if (rife) tools.rife();
        if (facefusion) tools.facefusion();
        if (!slots.tryAcquire()) throw new BusinessException(409, "已有视频合成任务正在运行，请等待完成或失败后再提交");
        boolean handedOff = false;
        Path temp = null;
        try {
            temp = renderer.createTempDirectory("creator-vpost-submit-");
            var timeline = analyzeTimeline(state, project, temp);
            if (!timeline.errors.isEmpty()) throw bad(timeline.errors.get(0));
            var audio = validateAudio(state, project, canonical.getAsJsonObject("audio"), timeline.totalDurationMs, temp);
            if (facefusion && (timeline.segments.size() != 1 || audio.tracks.size() != 1
                    || audio.tracks.get(0).targetStartMs != 0)) {
                throw bad("FaceFusion 只允许单人已审核的单片段，且必须搭配一条从 0ms 开始的 MiMo 对白音轨");
            }
            String snapshotKey = timeline.snapshotKey();
            String handoffKey = handoffKey(project);
            var job = new JsonObject();
            job.addProperty("id", id);
            job.addProperty("projectId", projectId);
            job.addProperty("state", "QUEUED");
            job.addProperty("message", "已受理，等待本机合成");
            job.addProperty("createdAt", now());
            job.addProperty("updatedAt", now());
            job.addProperty("sourceNode", timeline.sourceNode);
            job.addProperty("totalDurationMs", timeline.totalDurationMs);
            job.add("request", canonical.deepCopy());
            job.add("timeline", timeline.toJson());
            job.add("audio", audio.toJson());
            job.addProperty("snapshotKey", snapshotKey);
            job.addProperty("handoffKey", handoffKey);
            var selectedTools = new JsonObject();
            selectedTools.addProperty("realesrgan", realesrgan);
            selectedTools.addProperty("rife", rife);
            selectedTools.addProperty("facefusion", facefusion);
            selectedTools.addProperty("facefusionRequiresRealTest", facefusion);
            job.add("tools", selectedTools);
            try {
                workspace.updateProductionTools(projectId, expectedVersion, toolState -> {
                    var vp = ensureVideoPost(toolState);
                    var jobs = vp.getAsJsonArray("jobs");
                    for (var raw : jobs) {
                        var row = raw.getAsJsonObject();
                        if (id.equals(text(row, "id", ""))) {
                            if (canonical.equals(row.get("request"))) throw new DuplicateJob();
                            throw new BusinessException(409, "任务编号已用于其他合成参数");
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
            final JsonObject canonicalForWorker = canonical.deepCopy();
            final String snapshotForWorker = snapshotKey;
            final String handoffForWorker = handoffKey;
            try {
                worker.submit(() -> runJob(projectId, id, canonicalForWorker, snapshotForWorker, handoffForWorker));
                handedOff = true;
            } catch (RejectedExecutionException e) {
                active.remove(id);
                markFailed(projectId, id, "合成队列不可用，请稍后重新提交");
                throw new BusinessException(503, "视频合成队列不可用，请稍后重新提交");
            }
            return job.deepCopy();
        } finally {
            renderer.deleteTree(temp);
            if (!handedOff) {
                active.remove(id);
                slots.release();
            }
        }
    }

    // ---------------------------------------------------------------- execution

    private void runJob(String projectId, String jobId, JsonObject request, String expectedSnapshot, String expectedHandoff) {
        Path temp = null;
        try {
            updateJob(projectId, jobId, job -> {
                job.addProperty("state", "RUNNING");
                job.addProperty("message", "正在校验原件并合成");
                job.addProperty("startedAt", now());
            });
            var state = workspace.load();
            var project = findProject(state, projectId);
            temp = renderer.createTempDirectory("creator-vpost-run-");
            var timeline = analyzeTimeline(state, project, temp);
            if (!timeline.errors.isEmpty()) throw new BusinessException(409, timeline.errors.get(0));
            if (!expectedSnapshot.equals(timeline.snapshotKey())) {
                throw new BusinessException(409, "剪辑交接、采用范围或素材已变化，请重新提交合成任务");
            }
            var audio = validateAudio(state, project, request.getAsJsonObject("audio"), timeline.totalDurationMs, temp);
            var enhance = request.getAsJsonObject("enhance");
            boolean realesrgan = enhance.get("realesrgan").getAsBoolean();
            boolean rife = enhance.get("rife").getAsBoolean();
            boolean facefusion = enhance.get("facefusion").getAsBoolean();
            boolean silent = "SILENT".equals(request.getAsJsonObject("audio").get("mode").getAsString());
            boolean portrait = "PORTRAIT".equals(request.get("orientation").getAsString());
            int fps = request.get("fps").getAsInt();
            int width = realesrgan ? (portrait ? 1080 : 1920) : (portrait ? 360 : 768);
            int height = realesrgan ? (portrait ? 1920 : 1080) : (portrait ? 640 : 432);

            Map<String, Path> sourceCache = new LinkedHashMap<>();
            List<Path> clips = new ArrayList<>();
            for (int i = 0; i < timeline.segments.size(); i++) {
                var segment = timeline.segments.get(i);
                Path source = sourceCache.get(segment.assetId);
                if (source == null) {
                    String fileId = segment.fileRef.substring(segment.fileRef.lastIndexOf('/') + 1);
                    var record = media.find(fileId);
                    if (!record.getSha256().equals(segment.sha256)) throw new BusinessException(409, "素材原件哈希已变化，请重新提交");
                    source = temp.resolve("video-" + sourceCache.size() + ".media");
                    renderer.copyVerified(record, media, source);
                    sourceCache.put(segment.assetId, source);
                }
                Path clip = temp.resolve("clip-" + i + ".mp4");
                String progressMessage = "正在裁切镜头 " + (i + 1) + "/" + timeline.segments.size();
                updateJob(projectId, jobId, job -> job.addProperty("message", progressMessage));
                renderer.trim(source, clip, segment.sourceInMs, segment.sourceOutMs);
                if (facefusion) {
                    Path faceOut = temp.resolve("face-" + i + ".mp4");
                    updateJob(projectId, jobId, job -> job.addProperty("message", "正在执行 FaceFusion 口型修正（需实测）"));
                    renderer.faceFusion(audio.tracks.get(0).path, clip, faceOut);
                    verifyFaceFusionOutput(clip, faceOut, segment.targetEndMs - segment.targetStartMs);
                    clip = faceOut;
                }
                clips.add(clip);
            }
            List<Path> processed = new ArrayList<>();
            for (int i = 0; i < clips.size(); i++) {
                Path current = clips.get(i);
                if (realesrgan) {
                    Path upscaled = temp.resolve("esrgan-" + i + ".mp4");
                    updateJob(projectId, jobId, job -> job.addProperty("message", "正在执行 Real-ESRGAN 4x 超分"));
                    var before = renderer.probe(current);
                    renderer.realesrgan(current, upscaled);
                    var after = renderer.probe(upscaled);
                    if (!after.hasVideo() || after.width() != before.width() * 4 || after.height() != before.height() * 4) {
                        throw new BusinessException(409, "Real-ESRGAN 输出尺寸异常：期望为源片段 4 倍，拒绝继续缩放");
                    }
                    if (Math.abs(after.videoDurationSeconds() - before.videoDurationSeconds()) > 0.25) {
                        throw new BusinessException(409, "Real-ESRGAN 输出时长异常，拒绝继续合成");
                    }
                    current = upscaled;
                }
                if (rife) {
                    Path interpolated = temp.resolve("rife-" + i + ".mp4");
                    updateJob(projectId, jobId, job -> job.addProperty("message", "正在执行 RIFE 48fps 补帧"));
                    var before = renderer.probe(current);
                    renderer.rife(current, interpolated);
                    var after = renderer.probe(interpolated);
                    if (!after.hasVideo() || Math.abs(after.fps() - 48.0) > 0.5) {
                        throw new BusinessException(409, "RIFE 插帧中间产物帧率异常：未达到 48fps，拒绝由 FFmpeg 复制帧冒充补帧");
                    }
                    if (Math.abs(after.videoDurationSeconds() - before.videoDurationSeconds()) > 0.25) {
                        throw new BusinessException(409, "RIFE 插帧中间产物时长异常，拒绝继续合成");
                    }
                    current = interpolated;
                }
                processed.add(current);
            }
            List<VideoPostRenderer.AudioInput> inputs = new ArrayList<>();
            if (!silent) {
                for (var track : audio.tracks) inputs.add(new VideoPostRenderer.AudioInput(track.path, track.targetStartMs));
            }
            Path output = temp.resolve("output.mp4");
            updateJob(projectId, jobId, job -> job.addProperty("message", "正在拼接画面并混回选定 MiMo 对白"));
            renderer.compose(processed, inputs, output, width, height, fps, timeline.totalDurationMs, silent);
            renderer.verifyOutput(output, width, height, fps, timeline.totalDurationMs, silent);
            byte[] bytes = Files.readAllBytes(output);
            if (bytes.length == 0 || bytes.length > VideoPostRenderer.MAX_OUTPUT_BYTES) {
                throw new BusinessException(413, "成片输出超过 50MB 上限");
            }
            persistSuccess(projectId, jobId, bytes, request, timeline, audio, width, height, fps, silent,
                    realesrgan, rife, facefusion, expectedHandoff);
        } catch (Throwable error) {
            String message = failureMessage(error);
            LOG.warn("VideoPost job {} failed: {}", jobId, message);
            markFailed(projectId, jobId, message);
        } finally {
            renderer.deleteTree(temp);
            active.remove(jobId);
            slots.release();
        }
    }

    private void verifyFaceFusionOutput(Path clip, Path faceOut, long expectedDurationMs) {
        var result = renderer.probe(faceOut);
        if (!result.hasVideo() || result.width() <= 0 || result.height() <= 0 || !(result.fps() > 0)) {
            throw new BusinessException(409, "FaceFusion 输出异常：未检测到有效视频轨");
        }
        if (Math.abs(result.videoDurationSeconds() * 1000.0 - expectedDurationMs) > 300) {
            throw new BusinessException(409, "FaceFusion 输出时长异常：与所选片段不一致，拒绝当作成功");
        }
    }

    private void persistSuccess(String projectId, String jobId, byte[] bytes, JsonObject request,
                                TimelineResult timeline, AudioResult audio, int width, int height, int fps,
                                boolean silent, boolean realesrgan, boolean rife, boolean facefusion,
                                String expectedHandoff) {
        for (int attempt = 0; attempt < 3; attempt++) {
            try {
                transactions.executeWithoutResult(status -> {
                    var state = workspace.load();
                    long version = state.get("version").getAsLong();
                    var currentProject = findProject(state, projectId);
                    // 短事务内只做轻量 JSON/数据库核对，不执行 ffprobe、解码或外部工具；确认渲染期间交接与配音依据未变化。
                    if (!expectedHandoff.equals(handoffKey(currentProject))) {
                        throw staleRender("渲染期间剪辑交接已撤销、替换或素材范围变化，成片属于旧版，已拒绝登记为当前成片，请重新提交");
                    }
                    for (Segment segment : timeline.segments) {
                        var currentAsset = findProjectAsset(state, projectId, segment.assetId);
                        if (currentAsset == null || !segment.sha256.equals(text(currentAsset, "sha256", ""))
                                || !segment.fileRef.equals(text(currentAsset, "fileRef", ""))) {
                            throw staleRender("渲染期间镜头素材已失效或更换，成片属于旧版，已拒绝登记为当前成片，请重新提交");
                        }
                    }
                    if ("MIMO".equals(request.getAsJsonObject("audio").get("mode").getAsString())) {
                        for (var rawTrack : request.getAsJsonObject("audio").getAsJsonArray("tracks")) {
                            var track = rawTrack.getAsJsonObject();
                            String audioAssetId = text(track, "assetId", "");
                            String audioSha = text(track, "sha256", "");
                            var currentAudio = findProjectAsset(state, projectId, audioAssetId);
                            if (currentAudio == null || !audioSha.equals(text(currentAudio, "sha256", ""))) {
                                throw staleRender("渲染期间所选 MiMo 音轨已失效或更换，成片属于旧版，已拒绝登记为当前成片，请重新提交");
                            }
                            try {
                                mimoTracks.requireCurrent(currentProject, currentAudio, audioSha);
                            } catch (BusinessException e) {
                                throw new BusinessException(409, "渲染期间配音依据（台词稿、选角或音轨）已变化，成片属于旧版，已拒绝登记为当前成片：" + e.getMessage());
                            }
                        }
                    }
                    String fileId = UUID.randomUUID().toString().toLowerCase(Locale.ROOT);
                    MediaRecord record;
                    try {
                        record = media.saveGeneratedVideo(bytes, fileId);
                    } catch (IOException e) {
                        throw new UncheckedIOException(e);
                    }
                    if (record.getByteSize() != bytes.length || !SHA.matcher(record.getSha256()).matches()) {
                        throw new BusinessException(409, "成片原件保存校验失败");
                    }
                    var asset = new JsonObject();
                    String assetId = "asset_" + UUID.randomUUID().toString().toLowerCase(Locale.ROOT);
                    asset.addProperty("id", assetId);
                    asset.addProperty("name", "剪辑合成-" + jobId + ".mp4");
                    asset.addProperty("type", "video/mp4");
                    asset.addProperty("size", record.getByteSize());
                    asset.addProperty("source", "VideoPost 剪辑合成");
                    asset.addProperty("fileRef", "/api/v1/files/" + fileId);
                    asset.addProperty("projectId", projectId);
                    asset.addProperty("createdAt", now());
                    asset.addProperty("sha256", record.getSha256());
                    var provenance = new JsonObject();
                    provenance.addProperty("jobId", jobId);
                    provenance.addProperty("sourceNode", timeline.sourceNode);
                    provenance.add("parameters", request.deepCopy());
                    provenance.add("segments", timeline.segmentsJson());
                    provenance.add("audio", audio.tracksJson());
                    provenance.addProperty("silent", silent);
                    provenance.addProperty("width", width);
                    provenance.addProperty("height", height);
                    provenance.addProperty("fps", fps);
                    provenance.addProperty("tools", toolNames(realesrgan, rife, facefusion));
                    provenance.addProperty("generatedAt", now());
                    asset.add("videoPost", provenance);
                    var add = new JsonObject();
                    add.add("asset", asset);
                    workspace.execute(new WorkspaceCommand("ADD_ASSET", add, version));
                    workspace.updateProductionTools(projectId, -1, toolState -> {
                        var job = findJobInTools(toolState, jobId);
                        if (job == null) throw new BusinessException(409, "任务记录不存在");
                        job.addProperty("state", "SUCCEEDED");
                        job.addProperty("message", "合成完成，已加入作品素材；请人工核对，不会自动通过 N37 或发布");
                        job.addProperty("fileRef", "/api/v1/files/" + fileId);
                        job.addProperty("assetId", assetId);
                        job.addProperty("sha256", record.getSha256());
                        job.addProperty("size", record.getByteSize());
                        job.addProperty("durationMs", timeline.totalDurationMs);
                        job.addProperty("width", width);
                        job.addProperty("height", height);
                        job.addProperty("fps", fps);
                        job.addProperty("silent", silent);
                        var result = new JsonObject();
                        result.addProperty("fileRef", "/api/v1/files/" + fileId);
                        result.addProperty("assetId", assetId);
                        result.addProperty("sha256", record.getSha256());
                        result.addProperty("size", record.getByteSize());
                        result.addProperty("durationMs", timeline.totalDurationMs);
                        result.addProperty("width", width);
                        result.addProperty("height", height);
                        result.addProperty("fps", fps);
                        result.addProperty("hasAudio", !silent);
                        result.addProperty("audioMode", audio.mode);
                        result.addProperty("sourceNode", timeline.sourceNode);
                        result.addProperty("tools", toolNames(realesrgan, rife, facefusion));
                        job.add("result", result);
                        job.addProperty("updatedAt", now());
                        job.addProperty("completedAt", now());
                    });
                });
                return;
            } catch (RuntimeException error) {
                if (error instanceof UncheckedIOException) {
                    throw new BusinessException(503, "保存成片素材失败：" + VideoPostTools.shorten(error.getCause() == null ? error.getMessage() : error.getCause().getMessage()));
                }
                BusinessException business = findBusiness(error);
                if (business != null && business.getStatus() == 409 && isWorkspaceConflict(business) && attempt < 2) continue;
                throw error;
            }
        }
    }

    private static String toolNames(boolean realesrgan, boolean rife, boolean facefusion) {
        List<String> names = new ArrayList<>();
        names.add("FFmpeg");
        if (facefusion) names.add("FaceFusion-EDTalk-DirectML");
        if (realesrgan) names.add("Video2X-RealESRGAN-4x");
        if (rife) names.add("Video2X-RIFE-48fps");
        return String.join("+", names);
    }

    private void updateJob(String projectId, String jobId, java.util.function.Consumer<JsonObject> change) {
        workspace.updateProductionTools(projectId, -1, toolState -> {
            var job = findJobInTools(toolState, jobId);
            if (job == null) throw new IllegalStateException("任务记录不存在");
            change.accept(job);
            job.addProperty("updatedAt", now());
        });
    }

    private void markFailed(String projectId, String jobId, String message) {
        try {
            updateJob(projectId, jobId, job -> {
                String state = text(job, "state", "");
                if ("SUCCEEDED".equals(state)) return;
                job.addProperty("state", "FAILED");
                job.addProperty("message", message == null || message.isBlank() ? "合成失败" : VideoPostTools.shorten(message));
                job.addProperty("failedAt", now());
            });
        } catch (RuntimeException error) {
            LOG.warn("无法写入 VideoPost 失败状态 {}: {}", jobId, error.getMessage());
        }
    }

    private static String failureMessage(Throwable error) {
        if (error instanceof BusinessException) return error.getMessage();
        if (error instanceof UncheckedIOException && error.getCause() != null) return "成片保存失败：" + error.getCause().getMessage();
        String message = error.getMessage();
        return "合成失败：" + (message == null || message.isBlank() ? error.getClass().getSimpleName() : message);
    }

    // ---------------------------------------------------------------- timeline validation

    private static BusinessException staleRender(String message) {
        return new BusinessException(409, message);
    }

    private static boolean isWorkspaceConflict(BusinessException error) {
        String message = error.getMessage();
        return message != null && (message.contains("工作区已在其他窗口更新") || message.contains("保存冲突"));
    }

    /** 不含探测的轻量交接指纹：持久化短事务内用来确认渲染期间采用方案没有撤销、替换或改范围。 */
    static String handoffKey(JsonObject project) {
        var timeline = ReviewTimeline.from(project);
        var rows = new ArrayList<JsonObject>();
        for (var rawShot : timeline.getAsJsonArray("shots")) {
            var shot = rawShot.getAsJsonObject();
            for (var rawSegment : shot.getAsJsonArray("segments")) {
                var item = rawSegment.getAsJsonObject();
                if (!bool(item, "active", false) || !"V1".equals(text(item, "trackId", ""))) continue;
                var row = new JsonObject();
                for (String key : List.of("id", "needId", "assetId", "fileRef", "sha256", "mediaKind",
                        "targetStartMs", "targetEndMs", "sourceInMs", "sourceOutMs")) {
                    if (item.has(key)) row.add(key, item.get(key).deepCopy());
                }
                rows.add(row);
            }
        }
        rows.sort(Comparator
                .comparingLong((JsonObject row) -> optionalLongStatic(row, "targetStartMs"))
                .thenComparingLong(row -> optionalLongStatic(row, "targetEndMs"))
                .thenComparing(row -> text(row, "id", "")));
        var key = new JsonObject();
        key.addProperty("sourceNode", text(timeline, "sourceNode", ""));
        var segments = new JsonArray();
        for (JsonObject row : rows) segments.add(row);
        key.add("segments", segments);
        return key.toString();
    }

    private static long optionalLongStatic(JsonObject object, String key) {
        try {
            return requiredLong(object, key, 0, MAX_DURATION_MS);
        } catch (BusinessException e) {
            return -1;
        }
    }

    private TimelineResult analyzeTimeline(JsonObject state, JsonObject project, Path temp) {
        String projectId = project.get("id").getAsString();
        var timeline = ReviewTimeline.from(project);
        String sourceNode = text(timeline, "sourceNode", "");
        var errors = new ArrayList<String>();
        if (!"N32".equals(sourceNode) && !"N31".equals(sourceNode)) {
            errors.add("尚未在 N32 精剪或 N31 粗剪交接实际采用的 V1 动态画面");
        }
        Map<String, JsonObject> needs = new HashMap<>();
        var work = project.getAsJsonObject("visualWorkbench");
        if (work != null && work.has("needs") && work.get("needs").isJsonArray()) {
            for (var raw : work.getAsJsonArray("needs")) {
                var need = raw.getAsJsonObject();
                needs.put(text(need, "id", ""), need);
            }
        }
        Map<String, FileProbe> probes = new HashMap<>();
        List<Segment> all = new ArrayList<>();
        int probeIndex = 0;
        for (var rawShot : timeline.getAsJsonArray("shots")) {
            var shot = rawShot.getAsJsonObject();
            String needId = text(shot, "id", "");
            var need = needs.get(needId);
            String productionNode = need == null ? "" : text(need, "productionNodeId", "");
            String label = text(shot, "shotId", "");
            if (label.isBlank()) label = text(shot, "title", needId);
            else if (shot.has("title")) label = label + " " + text(shot, "title", "");
            boolean isN27 = "N27".equals(productionNode);
            boolean still = "STILL".equals(text(need == null ? shot : need, "motionIntent", ""));
            List<Segment> shotSegments = new ArrayList<>();
            boolean sawV1 = false;
            for (var rawSegment : shot.getAsJsonArray("segments")) {
                var item = rawSegment.getAsJsonObject();
                boolean v1 = "V1".equals(text(item, "trackId", ""));
                if (!bool(item, "active", false)) {
                    if (v1) {
                        sawV1 = true;
                        errors.add("镜头 " + label + " 的 V1 采用记录 " + text(item, "id", needId)
                                + " 已撤销或替换，不能静默跳过，请重新交接后再合成");
                    }
                    continue;
                }
                if (!v1) continue;
                sawV1 = true;
                if (still) {
                    errors.add("镜头 " + label + " 标记为静态画面，禁止用静帧或图片补时");
                    continue;
                }
                try {
                    FileProbe probe = probes.get(text(item, "assetId", ""));
                    Path probeFile = null;
                    if (probe == null) {
                        probeFile = temp.resolve("probe-" + (probeIndex++) + ".media");
                    }
                    Segment segment = validateSegment(state, projectId, item, probeFile, probes, temp);
                    shotSegments.add(segment);
                    all.add(segment);
                } catch (BusinessException e) {
                    errors.add("镜头 " + label + "：" + e.getMessage());
                }
            }
            boolean anyRange = shot.has("desiredStartMs") || shot.has("desiredEndMs");
            boolean hasDesired = shot.has("desiredStartMs") && shot.has("desiredEndMs");
            if (isN27 && !anyRange && !sawV1) {
                // 纯角色参考/图片参考需求可以归属 N27，但没有时间范围和交接 V1 时不属于成片时间线。
                continue;
            }
            if (isN27 || hasDesired) {
                Long start = optionalLong(shot, "desiredStartMs");
                Long end = optionalLong(shot, "desiredEndMs");
                if (start == null || end == null) {
                    if (isN27) errors.add("N27 镜头 " + label + " 缺少目标区间，无法核对覆盖");
                    continue;
                }
                if (end <= start || start < 0) {
                    errors.add("N27 镜头 " + label + " 目标区间无效");
                    continue;
                }
                checkCoverage(shotSegments, start, end, "镜头 " + label, errors);
            }
        }
        all.sort(Comparator.comparingLong((Segment s) -> s.targetStartMs).thenComparingLong(s -> s.targetEndMs));
        if (all.isEmpty()) {
            errors.add("没有可合成的动态 V1 画面");
        } else {
            if (all.get(0).targetStartMs != 0) {
                errors.add("成片时间线必须从 0ms 开始，当前首段为 " + all.get(0).targetStartMs + "ms");
            }
            long cursor = all.get(0).targetEndMs;
            for (int i = 1; i < all.size(); i++) {
                Segment current = all.get(i);
                if (current.targetStartMs > cursor) {
                    errors.add("成片时间线在 " + cursor + "–" + current.targetStartMs + "ms 存在缺口");
                } else if (current.targetStartMs < cursor) {
                    errors.add("成片时间线在 " + current.targetStartMs + "–" + Math.min(cursor, current.targetEndMs) + "ms 存在重叠");
                }
                cursor = Math.max(cursor, current.targetEndMs);
            }
            if (all.size() > MAX_SEGMENTS) errors.add("镜头片段超过 " + MAX_SEGMENTS + " 个上限");
            if (all.isEmpty() || all.get(all.size() - 1).targetEndMs > MAX_DURATION_MS) {
                errors.add("合成时长超过 30 分钟上限");
            }
        }
        long total = all.isEmpty() ? 0 : all.stream().mapToLong(s -> s.targetEndMs).max().orElse(0);
        return new TimelineResult(sourceNode, total, all, errors);
    }

    private Segment validateSegment(JsonObject state, String projectId, JsonObject item, Path probeFile,
                                    Map<String, FileProbe> probes, Path temp) {
        String mediaKind = text(item, "mediaKind", "");
        if (!"VIDEO".equals(mediaKind)) throw bad("只接受动态视频素材，拒绝图片或静帧采用");
        String assetId = text(item, "assetId", "");
        if (assetId.isBlank()) throw bad("采用记录缺少素材编号");
        JsonObject asset = findProjectAsset(state, projectId, assetId);
        if (asset == null) throw bad("素材不属于本作品或已从素材库移除");
        String type = text(asset, "type", "");
        if (!VIDEO_TYPES.contains(type)) throw bad("原件类型不是受支持的视频，拒绝图片或静帧素材");
        String fileRef = text(asset, "fileRef", "");
        if (!FILE_REF.matcher(fileRef).matches()) throw bad("视频原件引用无效");
        if (item.has("fileRef") && !fileRef.equals(text(item, "fileRef", ""))) throw bad("候选文件引用与作品素材不一致");
        String sha = text(item, "sha256", "");
        if (!SHA.matcher(sha).matches()) throw bad("采用记录缺少有效的原件 SHA-256");
        String assetSha = text(asset, "sha256", "");
        if (!assetSha.equals(sha)) throw bad("原件哈希与作品素材登记不一致，可能已失效");
        String fileId = fileRef.substring(fileRef.lastIndexOf('/') + 1);
        MediaRecord record = media.find(fileId);
        if (!record.getSha256().equals(sha)) throw bad("原件哈希与素材库不一致，可能已失效");
        if (!record.getMediaType().equals(type)) throw bad("原件类型与素材记录不一致");
        FileProbe probe = probes.get(assetId);
        if (probe == null) {
            renderer.copyVerified(record, media, probeFile);
            var info = renderer.probe(probeFile);
            if (!info.hasVideo() || info.width() <= 0 || info.height() <= 0) throw bad("原件没有可解码的视频轨");
            if (!(info.videoDurationSeconds() > 0)) throw bad("无法实测视频原件长度");
            probe = new FileProbe(info, sha);
            probes.put(assetId, probe);
            try { Files.deleteIfExists(probeFile); } catch (IOException ignored) { /* 临时文件由目录统一清理 */ }
        } else if (!probe.sha256.equals(sha)) {
            throw bad("同一素材的原件哈希不一致");
        }
        long sourceIn = requiredLong(item, "sourceInMs", 0, MAX_DURATION_MS);
        long sourceOut = requiredLong(item, "sourceOutMs", 0, MAX_DURATION_MS);
        long targetStart = requiredLong(item, "targetStartMs", 0, MAX_DURATION_MS);
        long targetEnd = requiredLong(item, "targetEndMs", 0, MAX_DURATION_MS);
        if (sourceOut <= sourceIn) throw bad("源区间无效，出点必须晚于入点");
        if (targetEnd <= targetStart) throw bad("目标区间无效，终点必须晚于起点");
        if (sourceOut - sourceIn != targetEnd - targetStart) throw bad("源区间与目标区间长度不一致，禁止变速补时");
        double measuredMs = probe.info.videoDurationSeconds() * 1000.0;
        if (sourceOut > measuredMs + 0.5) {
            throw bad("源区间出点 " + sourceOut + "ms 超过实测视频长度 " + Math.round(measuredMs) + "ms，素材不够长");
        }
        return new Segment(text(item, "id", ""), text(item, "shotId", text(item, "needId", "")),
                text(item, "title", ""), assetId, fileRef, sha, targetStart, targetEnd, sourceIn, sourceOut,
                Math.round(measuredMs), probe.info.width(), probe.info.height(), probe.info.fps(), probe.info.hasAudio());
    }

    private static void checkCoverage(List<Segment> segments, long start, long end, String label, List<String> errors) {
        if (segments.isEmpty()) {
            errors.add(label + " 在 " + start + "–" + end + "ms 没有已交接的动态 V1 画面");
            return;
        }
        var sorted = new ArrayList<>(segments);
        sorted.sort(Comparator.comparingLong(s -> s.targetStartMs));
        long cursor = start;
        for (Segment segment : sorted) {
            if (segment.targetStartMs > cursor) {
                errors.add(label + " 在 " + cursor + "–" + segment.targetStartMs + "ms 存在缺口");
            } else if (segment.targetStartMs < cursor) {
                errors.add(label + " 在 " + segment.targetStartMs + "–" + Math.min(cursor, segment.targetEndMs) + "ms 存在重叠");
            }
            if (segment.targetEndMs > end) {
                errors.add(label + " 采用超出目标区间 " + start + "–" + end + "ms");
            }
            cursor = Math.max(cursor, segment.targetEndMs);
        }
        if (cursor < end) errors.add(label + " 在 " + cursor + "–" + end + "ms 存在缺口");
    }

    // ---------------------------------------------------------------- audio validation

    private AudioResult validateAudio(JsonObject state, JsonObject project, JsonObject audio, long totalDurationMs, Path temp) {
        String projectId = project.get("id").getAsString();
        String mode = audio.get("mode").getAsString();
        if ("SILENT".equals(mode)) {
            String reason = text(audio, "silentReason", "").strip();
            if (reason.isEmpty()) throw bad("零对白无声合成必须填写明确原因");
            if (reason.length() > 500) throw bad("无声原因过长");
            if (audio.has("tracks") && audio.getAsJsonArray("tracks").size() > 0) throw bad("无声模式不能同时选择配音音轨");
            return new AudioResult("SILENT", reason, List.of());
        }
        if (!"MIMO".equals(mode)) throw bad("配音模式无效");
        var tracks = audio.getAsJsonArray("tracks");
        if (tracks == null || tracks.isEmpty()) throw bad("请选择至少一条作品 MiMo 音轨，或选择无声并填写原因");
        List<AudioTrack> result = new ArrayList<>();
        for (int i = 0; i < tracks.size(); i++) {
            var item = tracks.get(i).getAsJsonObject();
            String assetId = requiredString(item, "assetId", 100);
            String sha = requiredString(item, "sha256", 64);
            if (!SHA.matcher(sha).matches()) throw bad("音轨原件哈希格式无效");
            long targetStart = requiredLong(item, "targetStartMs", 0, MAX_DURATION_MS);
            JsonObject asset = findProjectAsset(state, projectId, assetId);
            if (asset == null) throw bad("配音音轨不属于本作品或已从素材库移除");
            String type = text(asset, "type", "");
            if (!AUDIO_TYPES.contains(type)) throw bad("所选原件不是受支持的音频轨道");
            String assetSha = text(asset, "sha256", "");
            if (!assetSha.equals(sha)) throw bad("音轨原件哈希与作品素材不一致，可能已失效");
            String fileRef = text(asset, "fileRef", "");
            if (!FILE_REF.matcher(fileRef).matches()) throw bad("音轨原件引用无效");
            String fileId = fileRef.substring(fileRef.lastIndexOf('/') + 1);
            MediaRecord record = media.find(fileId);
            if (!record.getSha256().equals(sha)) throw bad("音轨原件哈希与素材库不一致");
            if (!AUDIO_TYPES.contains(record.getMediaType())) throw bad("音轨原件类型无效");
            Path path = temp.resolve("audio-" + i + ".wav");
            renderer.copyVerified(record, media, path);
            var info = renderer.probe(path);
            if (!info.hasAudio() || !(info.audioDurationSeconds() > 0) || info.audioDurationSeconds() > 86_400) {
                throw bad("无法解码测量音轨长度");
            }
            double durationExactMs = info.audioDurationSeconds() * 1000.0;
            long durationMs = Math.round(durationExactMs);
            long endMs = targetStart + durationMs;
            if (targetStart + durationExactMs > totalDurationMs + 0.5) {
                throw bad("音轨「" + text(asset, "name", assetId) + "」定位到 " + targetStart + "ms 后于 "
                        + endMs + "ms 结束，超过成片 " + totalDurationMs + "ms，会裁掉台词");
            }
            mimoTracks.requireCurrent(project, asset, sha);
            result.add(new AudioTrack(assetId, text(asset, "name", assetId), sha, targetStart, durationMs, endMs, path));
        }
        return new AudioResult("MIMO", "", result);
    }

    private JsonArray listAudioAssets(JsonObject state, String projectId) {
        var result = new JsonArray();
        Path temp = renderer.createTempDirectory("creator-vpost-audio-list-");
        try {
            int index = 0;
            for (var raw : state.getAsJsonArray("assets")) {
                var asset = raw.getAsJsonObject();
                if (!projectId.equals(text(asset, "projectId", ""))) continue;
                String type = text(asset, "type", "");
                if (!AUDIO_TYPES.contains(type)) continue;
                var option = new JsonObject();
                option.addProperty("id", text(asset, "id", ""));
                option.addProperty("name", text(asset, "name", ""));
                option.addProperty("source", text(asset, "source", ""));
                option.addProperty("type", type);
                option.addProperty("sha256", text(asset, "sha256", ""));
                option.addProperty("size", asset.has("size") && asset.get("size").isJsonPrimitive() ? asset.get("size").getAsLong() : 0);
                String hint = (text(asset, "source", "") + " " + text(asset, "name", "")).toLowerCase(Locale.ROOT);
                option.addProperty("mimoHint", hint.contains("mimo") || hint.contains("配音"));
                String fileRef = text(asset, "fileRef", "");
                if (FILE_REF.matcher(fileRef).matches()) {
                    try {
                        var record = media.find(fileRef.substring(fileRef.lastIndexOf('/') + 1));
                        if (!record.getSha256().equals(text(asset, "sha256", ""))) {
                            option.addProperty("durationError", "原件哈希不一致，可能已失效");
                        } else {
                            Path path = temp.resolve("audio-option-" + (index++) + ".wav");
                            renderer.copyVerified(record, media, path);
                            var info = renderer.probe(path);
                            if (!info.hasAudio() || !(info.audioDurationSeconds() > 0)) {
                                option.addProperty("durationError", "未解码到有效音轨");
                            } else {
                                option.addProperty("durationMs", Math.round(info.audioDurationSeconds() * 1000.0));
                            }
                        }
                    } catch (BusinessException e) {
                        option.addProperty("durationError", e.getMessage());
                    }
                } else {
                    option.addProperty("durationError", "原件引用无效");
                }
                result.add(option);
            }
        } finally {
            renderer.deleteTree(temp);
        }
        return result;
    }

    // ---------------------------------------------------------------- request normalization

    private JsonObject normalizeRequest(JsonObject body, String projectId) {
        boolean motion = optionalBoolean(body, "motionConfirmed", false);
        String orientation = requiredString(body, "orientation", 20);
        if (!Set.of("PORTRAIT", "LANDSCAPE").contains(orientation)) throw bad("请选择竖屏或横屏");
        JsonObject enhanceBody = optionalObject(body, "enhance");
        boolean realesrgan = optionalBoolean(enhanceBody, "realesrgan", false);
        boolean rife = optionalBoolean(enhanceBody, "rife", false);
        boolean face = optionalBoolean(enhanceBody, "facefusion", false);
        boolean faceConfirmed = optionalBoolean(enhanceBody, "facefusionConfirmed", false);
        int defaultFps = rife ? 48 : 24;
        int fps = defaultFps;
        if (body.has("fps") && !body.get("fps").isJsonNull()) {
            long value = requiredLong(body, "fps", 1, 120);
            if (value != 24 && value != 48) throw bad("输出帧率只支持 24fps 或启用 RIFE 时的 48fps");
            fps = (int) value;
        }
        if (rife && fps != 48) throw bad("启用 RIFE 补帧时输出帧率必须为 48fps");
        if (!rife && fps != 24) throw bad("未启用 RIFE 时输出帧率只能为 24fps");
        if (!body.has("audio") || !body.get("audio").isJsonObject()) throw bad("缺少配音设置");
        JsonObject audioBody = body.getAsJsonObject("audio");
        String mode = requiredString(audioBody, "mode", 20);
        if (!Set.of("SILENT", "MIMO").contains(mode)) throw bad("配音模式只能为 SILENT 或 MIMO");
        String silentReason = "";
        if (audioBody.has("silentReason") && !audioBody.get("silentReason").isJsonNull()) {
            if (!audioBody.get("silentReason").isJsonPrimitive() || !audioBody.get("silentReason").getAsJsonPrimitive().isString()) {
                throw bad("无声原因格式无效");
            }
            silentReason = audioBody.get("silentReason").getAsString().strip();
            if (silentReason.length() > 500) throw bad("无声原因过长");
        }
        var tracksOut = new JsonArray();
        if (audioBody.has("tracks") && !audioBody.get("tracks").isJsonNull()) {
            if (!audioBody.get("tracks").isJsonArray()) throw bad("音轨列表格式无效");
            var tracks = audioBody.getAsJsonArray("tracks");
            if (tracks.size() > 20) throw bad("音轨最多 20 条");
            for (var raw : tracks) {
                if (!raw.isJsonObject()) throw bad("音轨条目格式无效");
                var item = raw.getAsJsonObject();
                String assetId = requiredString(item, "assetId", 100);
                String sha = requiredString(item, "sha256", 64);
                long start = requiredLong(item, "targetStartMs", 0, MAX_DURATION_MS);
                var track = new JsonObject();
                track.addProperty("assetId", assetId);
                track.addProperty("sha256", sha);
                track.addProperty("targetStartMs", start);
                tracksOut.add(track);
            }
        }
        if ("SILENT".equals(mode)) {
            if (silentReason.isEmpty()) throw bad("零对白无声合成必须填写明确原因");
            if (!tracksOut.isEmpty()) throw bad("无声模式不能同时选择配音音轨");
        } else if (tracksOut.isEmpty()) {
            throw bad("请选择至少一条作品 MiMo 音轨");
        }
        var canonical = new JsonObject();
        canonical.addProperty("projectId", projectId);
        canonical.addProperty("motionConfirmed", motion);
        canonical.addProperty("orientation", orientation);
        canonical.addProperty("fps", fps);
        var enhance = new JsonObject();
        enhance.addProperty("realesrgan", realesrgan);
        enhance.addProperty("rife", rife);
        enhance.addProperty("facefusion", face);
        enhance.addProperty("facefusionConfirmed", faceConfirmed);
        canonical.add("enhance", enhance);
        var audio = new JsonObject();
        audio.addProperty("mode", mode);
        audio.addProperty("silentReason", "SILENT".equals(mode) ? silentReason : "");
        audio.add("tracks", tracksOut);
        canonical.add("audio", audio);
        return canonical;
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

    private static JsonObject findProjectAsset(JsonObject state, String projectId, String assetId) {
        if (!state.has("assets") || !state.get("assets").isJsonArray()) return null;
        for (var raw : state.getAsJsonArray("assets")) {
            var asset = raw.getAsJsonObject();
            if (assetId.equals(text(asset, "id", "")) && projectId.equals(text(asset, "projectId", ""))) return asset;
        }
        return null;
    }

    private static JsonObject videoPost(JsonObject tools) {
        if (tools == null || !tools.has("videoPost") || !tools.get("videoPost").isJsonObject()) return null;
        return tools.getAsJsonObject("videoPost");
    }

    private static JsonObject ensureVideoPost(JsonObject tools) {
        if (!tools.has("videoPost") || !tools.get("videoPost").isJsonObject()) {
            var vp = new JsonObject();
            vp.addProperty("schemaVersion", 1);
            vp.add("jobs", new JsonArray());
            tools.add("videoPost", vp);
        }
        var vp = tools.getAsJsonObject("videoPost");
        if (!vp.has("jobs") || !vp.get("jobs").isJsonArray()) vp.add("jobs", new JsonArray());
        return vp;
    }

    private static JsonObject findJob(JsonObject project, String jobId) {
        var tools = project.getAsJsonObject("productionTools");
        var vp = videoPost(tools);
        if (vp == null) return null;
        return findJobInVideoPost(vp, jobId);
    }

    private static JsonObject findJobInTools(JsonObject tools, String jobId) {
        var vp = videoPost(tools);
        return vp == null ? null : findJobInVideoPost(vp, jobId);
    }

    private static JsonObject findJobInVideoPost(JsonObject vp, String jobId) {
        if (!vp.has("jobs") || !vp.get("jobs").isJsonArray()) return null;
        for (var raw : vp.getAsJsonArray("jobs")) {
            if (raw.isJsonObject()) {
                var job = raw.getAsJsonObject();
                if (jobId.equals(text(job, "id", ""))) return job;
            }
        }
        return null;
    }

    private static JsonObject optionalObject(JsonObject body, String key) {
        if (!body.has(key) || body.get(key).isJsonNull()) return new JsonObject();
        if (!body.get(key).isJsonObject()) throw bad(key + " 必须为对象");
        return body.getAsJsonObject(key);
    }

    private static boolean optionalBoolean(JsonObject body, String key, boolean defaultValue) {
        if (!body.has(key) || body.get(key).isJsonNull()) return defaultValue;
        var value = body.get(key);
        if (!value.isJsonPrimitive() || !value.getAsJsonPrimitive().isBoolean()) throw bad(key + " 必须为布尔值");
        return value.getAsBoolean();
    }

    private static boolean bool(JsonObject body, String key, boolean defaultValue) {
        if (!body.has(key) || body.get(key).isJsonNull()) return defaultValue;
        var value = body.get(key);
        if (!value.isJsonPrimitive() || !value.getAsJsonPrimitive().isBoolean()) return defaultValue;
        return value.getAsBoolean();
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

    private static long requiredLong(JsonObject body, String key, long min, long max) {
        var value = body.get(key);
        if (value == null || value.isJsonNull() || !value.isJsonPrimitive() || !value.getAsJsonPrimitive().isNumber()) {
            throw bad(key + " 须为有效整数");
        }
        try {
            long result = value.getAsBigDecimal().longValueExact();
            if (result < min || result > max) throw bad(key + " 超出范围");
            return result;
        } catch (ArithmeticException e) {
            throw bad(key + " 须为有效整数");
        }
    }

    private static Long optionalLong(JsonObject object, String key) {
        try {
            return requiredLong(object, key, 0, MAX_DURATION_MS);
        } catch (BusinessException e) {
            return null;
        }
    }

    private static BusinessException bad(String message) {
        return new BusinessException(400, message);
    }

    private static BusinessException findBusiness(Throwable error) {
        Throwable current = error;
        while (current != null) {
            if (current instanceof BusinessException business) return business;
            current = current.getCause();
        }
        return null;
    }

    private static String now() {
        return Instant.now().toString();
    }

    private static final class DuplicateJob extends RuntimeException {}

    private record FileProbe(VideoPostRenderer.MediaInfo info, String sha256) {}

    private record Segment(String placementId, String shotId, String title, String assetId, String fileRef,
                           String sha256, long targetStartMs, long targetEndMs, long sourceInMs, long sourceOutMs,
                           long measuredDurationMs, int width, int height, double fps, boolean sourceHasAudio) {
        JsonObject toJson() {
            var json = new JsonObject();
            json.addProperty("placementId", placementId);
            json.addProperty("shotId", shotId);
            json.addProperty("title", title);
            json.addProperty("assetId", assetId);
            json.addProperty("fileRef", fileRef);
            json.addProperty("sha256", sha256);
            json.addProperty("targetStartMs", targetStartMs);
            json.addProperty("targetEndMs", targetEndMs);
            json.addProperty("sourceInMs", sourceInMs);
            json.addProperty("sourceOutMs", sourceOutMs);
            json.addProperty("measuredDurationMs", measuredDurationMs);
            json.addProperty("width", width);
            json.addProperty("height", height);
            json.addProperty("fps", Math.round(fps * 1000.0) / 1000.0);
            json.addProperty("sourceHasAudio", sourceHasAudio);
            return json;
        }
    }

    private static final class TimelineResult {
        final String sourceNode;
        final long totalDurationMs;
        final List<Segment> segments;
        final List<String> errors;

        TimelineResult(String sourceNode, long totalDurationMs, List<Segment> segments, List<String> errors) {
            this.sourceNode = sourceNode;
            this.totalDurationMs = totalDurationMs;
            this.segments = segments;
            this.errors = errors;
        }

        JsonArray segmentsJson() {
            var array = new JsonArray();
            for (Segment segment : segments) array.add(segment.toJson());
            return array;
        }

        JsonObject toJson() {
            var json = new JsonObject();
            json.addProperty("sourceNode", sourceNode);
            json.addProperty("totalDurationMs", totalDurationMs);
            json.addProperty("valid", errors.isEmpty() && !segments.isEmpty());
            json.add("segments", segmentsJson());
            var list = new JsonArray();
            for (String error : errors) list.add(error);
            json.add("errors", list);
            return json;
        }

        String snapshotKey() {
            var json = new JsonObject();
            json.addProperty("sourceNode", sourceNode);
            json.addProperty("totalDurationMs", totalDurationMs);
            json.add("segments", segmentsJson());
            return json.toString();
        }
    }

    private record AudioTrack(String assetId, String name, String sha256, long targetStartMs,
                              long durationMs, long endMs, Path path) {}

    private static final class AudioResult {
        final String mode;
        final String silentReason;
        final List<AudioTrack> tracks;

        AudioResult(String mode, String silentReason, List<AudioTrack> tracks) {
            this.mode = mode;
            this.silentReason = silentReason;
            this.tracks = tracks;
        }

        JsonArray tracksJson() {
            var array = new JsonArray();
            for (AudioTrack track : tracks) {
                var item = new JsonObject();
                item.addProperty("assetId", track.assetId);
                item.addProperty("name", track.name);
                item.addProperty("sha256", track.sha256);
                item.addProperty("targetStartMs", track.targetStartMs);
                item.addProperty("durationMs", track.durationMs);
                item.addProperty("endMs", track.endMs);
                array.add(item);
            }
            return array;
        }

        JsonObject toJson() {
            var json = new JsonObject();
            json.addProperty("mode", mode);
            json.addProperty("silentReason", silentReason);
            json.add("tracks", tracksJson());
            return json;
        }
    }
}
