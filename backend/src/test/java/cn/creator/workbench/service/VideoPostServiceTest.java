package cn.creator.workbench.service;

import cn.creator.workbench.WorkbenchApplication;
import cn.creator.workbench.api.WorkspaceCommand;
import cn.creator.workbench.persistence.MediaRecord;
import cn.creator.workbench.persistence.WorkspaceMapper;
import com.google.gson.*;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.mock.web.MockMultipartFile;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import org.springframework.test.context.bean.override.mockito.MockitoSpyBean;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.*;
import java.util.*;
import java.util.concurrent.TimeUnit;
import java.util.regex.Pattern;

import static org.junit.jupiter.api.Assertions.*;
import static org.junit.jupiter.api.Assumptions.assumeTrue;
import static org.mockito.ArgumentMatchers.*;
import static org.mockito.Mockito.*;

@SpringBootTest(webEnvironment = SpringBootTest.WebEnvironment.NONE,
        properties = {"spring.datasource.url=jdbc:h2:mem:videopost;MODE=MySQL;DB_CLOSE_DELAY=-1"})
class VideoPostServiceTest {
    private static final Pattern UUID_ID = Pattern.compile("vpost_[a-f0-9-]{36}");
    private static final Path TEST_MODEL_CONFIG = writeTestModelConfig();
    @TempDir static Path files;
    @TempDir Path work;

    private static Path writeTestModelConfig() {
        try {
            Path config = Files.createTempFile("videopost-test-model-", ".local");
            Files.writeString(config, """
                    {"videoPost":{"enabled":true,
                      "video2x":{"enabled":true,"executable":"C:/nonexistent-video2x-for-test/video2x.exe",
                        "realesrganModels":["realesrgan-plus"],"rifeModels":["rife-v4.6"]},
                      "facefusion":{"enabled":true,"executable":"C:/nonexistent-facefusion-for-test/facefusion.exe",
                        "lipSyncerModels":["edtalk_256"],"executionProviders":["directml"]}}}
                    """);
            config.toFile().deleteOnExit();
            return config;
        } catch (IOException e) {
            throw new IllegalStateException(e);
        }
    }

    @DynamicPropertySource
    static void properties(DynamicPropertyRegistry registry) {
        registry.add("workbench.files-dir", () -> files.toString());
        registry.add("workbench.video-post.model-config", () -> TEST_MODEL_CONFIG.toString());
    }

    @Autowired WorkspaceService workspace;
    @Autowired WorkspaceMapper mapper;
    @Autowired MediaService media;
    @Autowired VideoPostService service;
    @Autowired VideoPostRenderer renderer;
    @MockitoSpyBean VideoPostRenderer rendererSpy;
    @MockitoBean MimoTrackVerifier mimoTracks;

    @BeforeEach
    void resetMock() {
        reset(mimoTracks);
    }

    @Test
    void portraitSilentTrimCropPersistsAssetAndIsIdempotent() throws Exception {
        assumeTrue(toolsAvailable(), "Requires local FFmpeg/ffprobe");
        Path source = work.resolve("portrait-source.mp4");
        generateVideo(source, 384, 640, 3.0, 24, true);
        String projectId = newProject("portrait");
        String assetId = addAsset(projectId, "video-a", source, "video/mp4", "测试镜头");
        addN27Shot(projectId, "need1", "p1", assetId, 300, 2800, 0, 2500, 3000);
        // N27 下纯角色参考需求（无时间范围、无交接 V1、仅图片候选）不应阻塞成片合成。
        Path referencePng = work.resolve("portrait-role-ref.png");
        Files.write(referencePng, new byte[]{(byte) 0x89, 'P', 'N', 'G', 13, 10, 26, 10, 9, 8, 7});
        String referenceAsset = addAsset(projectId, "role-ref", referencePng, "image/png", "角色参考图");
        command(projectId, "CREATE_VISUAL_NEED", json("{\"id\":\"needRef\",\"title\":\"角色参考\",\"productionNodeId\":\"N27\"}"));
        command(projectId, "CREATE_VISUAL_BATCH", json("{\"id\":\"batchRef\",\"needId\":\"needRef\",\"mediaKind\":\"IMAGE\",\"prompt\":\"角色定妆\",\"externalModel\":\"fixture\",\"budgetCents\":0,\"parameters\":{}}"));
        command(projectId, "IMPORT_VISUAL_CANDIDATE", json("{\"id\":\"candRef\",\"batchId\":\"batchRef\",\"assetId\":\"" + referenceAsset + "\",\"costCents\":0}"));
        command(projectId, "ADOPT_VISUAL_CANDIDATE", json("{\"id\":\"pRef\",\"candidateId\":\"candRef\",\"purpose\":\"REFERENCE\",\"referenceRole\":\"CHARACTER\",\"reason\":\"角色参考\"}"));
        // 同时交接粗剪与精剪时，以 N32 精剪为准
        command(projectId, "USE_VISUAL_PLAN", json("{\"nodeId\":\"N32\",\"placementIds\":[\"p1\"]}"));

        long planVersion = workspace.load().get("version").getAsLong();
        var plan = service.plan(projectId);
        assertTrue(plan.getAsJsonObject("timeline").get("valid").getAsBoolean(), plan.toString());
        assertEquals("N32", plan.getAsJsonObject("timeline").get("sourceNode").getAsString());
        assertEquals(1, plan.getAsJsonObject("timeline").getAsJsonArray("segments").size());
        assertEquals(2500, plan.getAsJsonObject("timeline").get("totalDurationMs").getAsLong());
        assertEquals(planVersion, plan.get("workspaceVersion").getAsLong());

        String jobId = "vpost_" + UUID.randomUUID();
        assertTrue(UUID_ID.matcher(jobId).matches());
        var body = jobBody(projectId, jobId, "PORTRAIT", "SILENT", "全片无对白", List.of());
        var created = service.create(body);
        assertEquals("QUEUED", created.get("state").getAsString());
        var done = awaitJob(projectId, jobId);
        assertEquals("SUCCEEDED", done.get("state").getAsString(), done.toString());
        var result = done.getAsJsonObject("result");
        assertEquals(360, result.get("width").getAsInt());
        assertEquals(640, result.get("height").getAsInt());
        assertEquals(24, result.get("fps").getAsInt());
        assertFalse(result.get("hasAudio").getAsBoolean());
        assertEquals("SILENT", result.get("audioMode").getAsString());
        assertTrue(result.get("durationMs").getAsLong() >= 2400 && result.get("durationMs").getAsLong() <= 2600);

        String fileRef = result.get("fileRef").getAsString();
        assertTrue(fileRef.matches("/api/v1/files/[a-f0-9-]{36}"));
        var record = media.find(fileRef.substring(fileRef.lastIndexOf('/') + 1));
        assertEquals(result.get("sha256").getAsString(), record.getSha256());
        assertTrue(record.getByteSize() <= 50L * 1024 * 1024);
        Path output = work.resolve("portrait-output.mp4");
        try (var in = media.resource(record).getInputStream()) { Files.copy(in, output, StandardCopyOption.REPLACE_EXISTING); }
        var info = renderer.probe(output);
        assertTrue(info.hasVideo());
        assertFalse(info.hasAudio(), "无声成片不应包含 H3 等其他音轨");
        assertEquals(360, info.width());
        assertEquals(640, info.height());
        assertEquals(24, info.fps(), 0.05);
        assertTrue(Math.abs(info.videoDurationSeconds() - 2.5) < 0.15, "duration=" + info.videoDurationSeconds());

        var state = workspace.load();
        var project = project(state, projectId);
        var savedAsset = findAsset(state, projectId, result.get("assetId").getAsString());
        assertNotNull(savedAsset);
        assertEquals("video/mp4", savedAsset.get("type").getAsString());
        assertEquals(result.get("sha256").getAsString(), savedAsset.get("sha256").getAsString());
        assertTrue(savedAsset.get("source").getAsString().contains("VideoPost"));
        var provenance = savedAsset.getAsJsonObject("videoPost");
        assertEquals(jobId, provenance.get("jobId").getAsString());
        assertEquals("SILENT", provenance.getAsJsonObject("parameters").getAsJsonObject("audio").get("mode").getAsString());
        assertEquals(1, provenance.getAsJsonArray("segments").size());
        assertEquals(assetId, provenance.getAsJsonArray("segments").get(0).getAsJsonObject().get("assetId").getAsString());
        assertTrue(project.getAsJsonObject("productionTools").getAsJsonObject("videoPost").getAsJsonArray("jobs").size() >= 1);
        assertNotEquals("COMPLETED", project.getAsJsonObject("nodes").getAsJsonObject("N37").get("status").getAsString());
        assertEquals(0, project.getAsJsonObject("approvals").size());

        int assetsBefore = state.getAsJsonArray("assets").size();
        var replay = service.create(jobBody(projectId, jobId, "PORTRAIT", "SILENT", "全片无对白", List.of()));
        assertEquals(jobId, replay.get("id").getAsString());
        assertEquals("SUCCEEDED", replay.get("state").getAsString());
        Thread.sleep(150);
        assertEquals(assetsBefore, workspace.load().getAsJsonArray("assets").size(), "幂等重放不应重复生成素材");
        assertEquals(replay.get("result").getAsJsonObject(), done.getAsJsonObject("result"));

        var other = jobBody(projectId, jobId, "LANDSCAPE", "SILENT", "全片无对白", List.of());
        assertEquals(409, assertThrows(BusinessException.class, () -> service.create(other)).getStatus());
        var staleVersion = jobBody(projectId, "vpost_" + UUID.randomUUID(), "PORTRAIT", "SILENT", "全片无对白", List.of());
        staleVersion.addProperty("expectedVersion", 0L);
        assertEquals(409, assertThrows(BusinessException.class, () -> service.create(staleVersion)).getStatus());
    }

    @Test
    void landscapeMimoMultiTracksMixWithoutModelAudioAndKeepDialogue() throws Exception {
        assumeTrue(toolsAvailable(), "Requires local FFmpeg/ffprobe");
        Path sourceA = work.resolve("landscape-a.mp4");
        Path sourceB = work.resolve("landscape-b.mp4");
        generateVideo(sourceA, 768, 448, 2.4, 24, true);
        generateVideo(sourceB, 768, 448, 2.4, 24, true);
        Path audio1 = work.resolve("line1.wav");
        Path audio2 = work.resolve("line2.wav");
        generateWav(audio1, 1.2, true);
        generateWav(audio2, 1.8, true);
        String projectId = newProject("landscape");
        String videoA = addAsset(projectId, "video-a", sourceA, "video/mp4", "镜头 A");
        String videoB = addAsset(projectId, "video-b", sourceB, "video/mp4", "镜头 B");
        String audioAsset1 = addAsset(projectId, "mimo-1", audio1, "audio/wav",
                "MiMo 配音 0123456789abcdef0123456789abcdef/001.wav");
        String audioAsset2 = addAsset(projectId, "mimo-2", audio2, "audio/wav",
                "MiMo 配音 0123456789abcdef0123456789abcdef/002.wav");
        addN27Shot(projectId, "needA", "pA", videoA, 0, 2000, 0, 2000, 2400);
        addN27Shot(projectId, "needB", "pB", videoB, 100, 2100, 2000, 4000, 2400);

        var plan = service.plan(projectId);
        assertTrue(plan.getAsJsonObject("timeline").get("valid").getAsBoolean(), plan.toString());
        assertEquals("N31", plan.getAsJsonObject("timeline").get("sourceNode").getAsString());
        assertEquals(2, plan.getAsJsonArray("audioAssets").size());
        assertTrue(plan.getAsJsonArray("audioAssets").asList().stream()
                .allMatch(item -> item.getAsJsonObject().get("mimoHint").getAsBoolean()));
        assertTrue(plan.getAsJsonArray("audioAssets").asList().stream()
                .allMatch(item -> item.getAsJsonObject().get("durationMs").getAsLong() > 0));

        String jobId = "vpost_" + UUID.randomUUID();
        var tracks = new ArrayList<JsonObject>();
        tracks.add(audioTrack(audioAsset1, 100));
        tracks.add(audioTrack(audioAsset2, 2100));
        var body = jobBody(projectId, jobId, "LANDSCAPE", "MIMO", "", tracks);
        var created = service.create(body);
        assertEquals("QUEUED", created.get("state").getAsString());
        var done = awaitJob(projectId, jobId);
        assertEquals("SUCCEEDED", done.get("state").getAsString(), done.toString());
        verify(mimoTracks, atLeast(2)).requireCurrent(any(), any(), any());
        var result = done.getAsJsonObject("result");
        assertEquals(768, result.get("width").getAsInt());
        assertEquals(432, result.get("height").getAsInt());
        assertEquals(24, result.get("fps").getAsInt());
        assertTrue(result.get("hasAudio").getAsBoolean());
        assertEquals("MIMO", result.get("audioMode").getAsString());
        assertEquals(4000, result.get("durationMs").getAsLong());
        var audioSnapshot = done.getAsJsonObject("audio").getAsJsonArray("tracks");
        assertEquals(2, audioSnapshot.size());
        assertEquals(1200, audioSnapshot.get(0).getAsJsonObject().get("durationMs").getAsLong());
        assertEquals(3900, audioSnapshot.get(1).getAsJsonObject().get("endMs").getAsLong());

        Path output = work.resolve("landscape-output.mp4");
        var record = media.find(result.get("fileRef").getAsString().substring("/api/v1/files/".length()));
        try (var in = media.resource(record).getInputStream()) { Files.copy(in, output, StandardCopyOption.REPLACE_EXISTING); }
        var info = renderer.probe(output);
        assertTrue(info.hasVideo());
        assertTrue(info.hasAudio());
        assertEquals(768, info.width());
        assertEquals(432, info.height());
        assertEquals(24, info.fps(), 0.05);
        assertTrue(Math.abs(info.videoDurationSeconds() - 4.0) < 0.15, "duration=" + info.videoDurationSeconds());
        assertTrue(Math.abs(info.audioDurationSeconds() - 4.0) < 0.2);
        double maxVolume = maxVolumeDb(output);
        assertTrue(maxVolume < -50, "MiMo 轨为静音测试素材，成片不应混入源视频的响亮正弦音轨；实测 max_volume=" + maxVolume);
    }

    @Test
    void rejectsStillImageMissingAssetShortSourceBadAudioAndMissingTools() throws Exception {
        assumeTrue(toolsAvailable(), "Requires local FFmpeg/ffprobe");
        Path oneSecond = work.resolve("short.mp4");
        generateVideo(oneSecond, 384, 640, 1.2, 24, true);
        Path longAudio = work.resolve("long.wav");
        generateWav(longAudio, 2.0, true);
        String projectId = newProject("negatives");
        String video = addAsset(projectId, "short-video", oneSecond, "video/mp4", "短镜头");
        String audio = addAsset(projectId, "mimo-long", longAudio, "audio/wav",
                "MiMo 配音 abcdef0123456789abcdef0123456789/combined.wav");
        // 视觉采用接口只核对登记时长；实测长度不足由 VideoPost 的 ffprobe 拒绝。
        addN27Shot(projectId, "needShort", "pShort", video, 0, 2500, 0, 2500, 3000);
        var plan = service.plan(projectId);
        assertFalse(plan.getAsJsonObject("timeline").get("valid").getAsBoolean());
        assertTrue(plan.getAsJsonObject("timeline").getAsJsonArray("errors").toString().contains("超过实测视频长度"),
                plan.toString());

        // 图片与静态意图（静帧补时）均被拒绝
        Path png = work.resolve("still.png");
        Files.write(png, new byte[]{(byte) 0x89, 'P', 'N', 'G', 13, 10, 26, 10, 1, 2, 3});
        String stillProject = newProject("still");
        String imageAsset = addAsset(stillProject, "still-image", png, "image/png", "静态图片");
        command(stillProject, "CREATE_VISUAL_NEED", json("{\"id\":\"needStill\",\"title\":\"静帧\",\"productionNodeId\":\"N29\",\"desiredStartMs\":0,\"desiredEndMs\":1000,\"motionIntent\":\"STILL\"}"));
        command(stillProject, "CREATE_VISUAL_BATCH", json("{\"id\":\"batchStill\",\"needId\":\"needStill\",\"mediaKind\":\"IMAGE\",\"prompt\":\"静帧\",\"externalModel\":\"fixture\",\"budgetCents\":0,\"parameters\":{}}"));
        command(stillProject, "IMPORT_VISUAL_CANDIDATE", json("{\"id\":\"candStill\",\"batchId\":\"batchStill\",\"assetId\":\"" + imageAsset + "\",\"costCents\":0}"));
        command(stillProject, "ADOPT_VISUAL_CANDIDATE", json("{\"id\":\"pStill\",\"candidateId\":\"candStill\",\"purpose\":\"TIMELINE\",\"targetStartMs\":0,\"targetEndMs\":1000,\"trackId\":\"V1\",\"reason\":\"静帧测试\"}"));
        command(stillProject, "USE_VISUAL_PLAN", json("{\"nodeId\":\"N31\",\"placementIds\":[\"pStill\"]}"));
        var stillPlan = service.plan(stillProject);
        assertFalse(stillPlan.getAsJsonObject("timeline").get("valid").getAsBoolean());
        assertTrue(stillPlan.getAsJsonObject("timeline").getAsJsonArray("errors").toString().contains("静态画面"),
                stillPlan.toString());

        // 同一作品改用正常动态视频后测试音轨越界、伪配音、人工确认、缺工具与请求校验
        String validProject = newProject("valid-negative");
        String shortVideo = addAsset(validProject, "video-ok", oneSecond, "video/mp4", "动态视频");
        String longMimo = addAsset(validProject, "mimo-long", longAudio, "audio/wav",
                "MiMo 配音 abcdef0123456789abcdef0123456789/combined.wav");
        addN27Shot(validProject, "needOk", "pOk", shortVideo, 0, 1000, 0, 1000, 1200);
        assertTrue(service.plan(validProject).getAsJsonObject("timeline").get("valid").getAsBoolean());
        // 音轨 2s 放进 1s 成片，会裁掉台词
        var tooLong = jobBody(validProject, "vpost_" + UUID.randomUUID(), "PORTRAIT", "MIMO", "",
                new ArrayList<>(List.of(audioTrack(longMimo, 0))));
        BusinessException overrun = assertThrows(BusinessException.class, () -> service.create(tooLong));
        assertEquals(400, overrun.getStatus());
        assertTrue(overrun.getMessage().contains("裁掉台词"), overrun.getMessage());
        // 定位过晚越界
        var late = jobBody(validProject, "vpost_" + UUID.randomUUID(), "PORTRAIT", "MIMO", "",
                new ArrayList<>(List.of(audioTrack(longMimo, 500))));
        assertTrue(assertThrows(BusinessException.class, () -> service.create(late)).getMessage().contains("裁掉台词"));
        // 伪配音（非 MiMo 原轨）被 verifier 拒绝，任务不落库
        doThrow(new BusinessException(409, "配音待处理：所选音轨不是配音工作台保存的 MiMo 配音"))
                .when(mimoTracks).requireCurrent(any(), any(), any());
        // 该音轨 2s 大于片长，改用 0.8s 音轨覆盖 verifier 拒绝路径。
        Path shortAudio = work.resolve("short-mimo.wav");
        generateWav(shortAudio, 0.8, true);
        String shortMimo = addAsset(validProject, "mimo-short", shortAudio, "audio/wav",
                "MiMo 配音 abcdef0123456789abcdef0123456789/001.wav");
        var staleVoice = jobBody(validProject, "vpost_" + UUID.randomUUID(), "PORTRAIT", "MIMO", "",
                new ArrayList<>(List.of(audioTrack(shortMimo, 0))));
        BusinessException stale = assertThrows(BusinessException.class, () -> service.create(staleVoice));
        assertEquals(409, stale.getStatus());
        assertTrue(stale.getMessage().contains("配音待处理"));
        reset(mimoTracks);

        var noMotion = jobBody(validProject, "vpost_" + UUID.randomUUID(), "PORTRAIT", "SILENT", "无对白", List.of());
        noMotion.addProperty("motionConfirmed", false);
        assertEquals(400, assertThrows(BusinessException.class, () -> service.create(noMotion)).getStatus());
        var noReason = jobBody(validProject, "vpost_" + UUID.randomUUID(), "PORTRAIT", "SILENT", "  ", List.of());
        assertTrue(assertThrows(BusinessException.class, () -> service.create(noReason)).getMessage().contains("明确原因"));
        long videoPostAssetsBefore = workspace.load().getAsJsonArray("assets").asList().stream()
                .filter(a -> a.getAsJsonObject().get("source").getAsString().contains("VideoPost")).count();
        var missingEnhancer = jobBody(validProject, "vpost_" + UUID.randomUUID(), "PORTRAIT", "SILENT", "无对白", List.of());
        missingEnhancer.getAsJsonObject("enhance").addProperty("rife", true);
        missingEnhancer.addProperty("fps", 48);
        BusinessException toolMissing = assertThrows(BusinessException.class, () -> service.create(missingEnhancer));
        assertEquals(503, toolMissing.getStatus());
        assertTrue(toolMissing.getMessage().contains("Video2X"));
        assertFalse(toolMissing.getMessage().contains("nonexistent-video2x"));
        String readinessText = service.readiness().toString();
        assertFalse(readinessText.contains("nonexistent"));
        assertFalse(readinessText.contains("\"executable\""));
        assertEquals(videoPostAssetsBefore, workspace.load().getAsJsonArray("assets").asList().stream()
                .filter(a -> a.getAsJsonObject().get("source").getAsString().contains("VideoPost")).count());

        // FaceFusion 未确认与缺工具明确失败
        var faceNoConfirm = jobBody(validProject, "vpost_" + UUID.randomUUID(), "PORTRAIT", "MIMO", "",
                new ArrayList<>(List.of(audioTrack(shortMimo, 0))));
        faceNoConfirm.getAsJsonObject("enhance").addProperty("facefusion", true);
        BusinessException faceError = assertThrows(BusinessException.class, () -> service.create(faceNoConfirm));
        assertTrue(faceError.getStatus() == 503 || faceError.getStatus() == 400);
        assertTrue(faceError.getMessage().contains("FaceFusion"));
    }

    @Test
    void timelineRejectsGapsOverlapUnconfirmedAndStaleMissingAsset() throws Exception {
        assumeTrue(toolsAvailable(), "Requires local FFmpeg/ffprobe");
        Path video = work.resolve("motion.mp4");
        generateVideo(video, 384, 640, 2.5, 24, true);
        String projectId = newProject("coverage");
        String asset = addAsset(projectId, "video-a", video, "video/mp4", "动态");
        addN27Shot(projectId, "needCover", "pCover", asset, 0, 1000, 0, 1000, 2500);
        assertTrue(service.plan(projectId).getAsJsonObject("timeline").get("valid").getAsBoolean());
        // 目标 0-2000 但只采用 0-1000：缺口
        updateNeedRange(projectId, "needCover", 0, 2000);
        var gapPlan = service.plan(projectId);
        assertFalse(gapPlan.getAsJsonObject("timeline").get("valid").getAsBoolean());
        assertTrue(gapPlan.getAsJsonObject("timeline").getAsJsonArray("errors").toString().contains("缺口"),
                gapPlan.toString());
        // 移除素材登记：同作品失效素材拒绝
        removeAssetFromWorkspace(projectId, asset);
        var missingPlan = service.plan(projectId);
        assertFalse(missingPlan.getAsJsonObject("timeline").get("valid").getAsBoolean());
        assertTrue(missingPlan.getAsJsonObject("timeline").getAsJsonArray("errors").toString().contains("不属于本作品"),
                missingPlan.toString());
        // 已交接的 V1 被撤销/替换不能静默跳过，也不能继续合成
        command(projectId, "REMOVE_VISUAL_PLACEMENT", json("{\"placementId\":\"pCover\",\"reason\":\"撤销动态镜头\"}"));
        var revokedPlan = service.plan(projectId);
        assertFalse(revokedPlan.getAsJsonObject("timeline").get("valid").getAsBoolean());
        assertTrue(revokedPlan.getAsJsonObject("timeline").getAsJsonArray("errors").toString().contains("已撤销"),
                revokedPlan.toString());
        var revokedJob = jobBody(projectId, "vpost_" + UUID.randomUUID(), "PORTRAIT", "SILENT", "无对白", List.of());
        BusinessException revoked = assertThrows(BusinessException.class, () -> service.create(revokedJob));
        assertEquals(400, revoked.getStatus());
        assertTrue(revoked.getMessage().contains("已撤销"), revoked.getMessage());
    }

    @Test
    void persistRejectsOldRenderWhenAudioScriptChangesDuringRendering() throws Exception {
        assumeTrue(toolsAvailable(), "Requires local FFmpeg/ffprobe");
        Path video = work.resolve("audio-stale.mp4");
        Path audio = work.resolve("audio-stale.wav");
        generateVideo(video, 384, 640, 1.4, 24, true);
        generateWav(audio, 0.8, true);
        String projectId = newProject("audio-stale");
        String videoAsset = addAsset(projectId, "video-a", video, "video/mp4", "动态镜头");
        String audioAsset = addAsset(projectId, "mimo-a", audio, "audio/wav",
                "MiMo 配音 abcdef0123456789abcdef0123456789/001.wav");
        addN27Shot(projectId, "needA", "pA", videoAsset, 0, 1000, 0, 1000, 1400);
        long before = workspace.load().getAsJsonArray("assets").asList().stream()
                .filter(a -> a.getAsJsonObject().get("source").getAsString().contains("VideoPost")).count();
        // 创建校验、执行开始校验通过；持久化短事务内第三次校验发现台词/选角已变化。
        doNothing().doNothing().doThrow(new BusinessException(409, "配音待处理：当前作品台词已变化，请按当前脚本重新生成配音"))
                .when(mimoTracks).requireCurrent(any(), any(), any());
        String jobId = "vpost_" + UUID.randomUUID();
        var body = jobBody(projectId, jobId, "PORTRAIT", "MIMO", "",
                new ArrayList<>(List.of(audioTrack(audioAsset, 0))));
        service.create(body);
        var done = awaitJob(projectId, jobId);
        assertEquals("FAILED", done.get("state").getAsString(), done.toString());
        assertTrue(done.get("message").getAsString().contains("旧版"), done.toString());
        assertTrue(done.get("message").getAsString().contains("台词已变化"), done.toString());
        long after = workspace.load().getAsJsonArray("assets").asList().stream()
                .filter(a -> a.getAsJsonObject().get("source").getAsString().contains("VideoPost")).count();
        assertEquals(before, after, "旧版成片不应登记为作品素材");
    }

    @Test
    void persistRejectsOldRenderWhenHandoffRevokedDuringRendering() throws Exception {
        assumeTrue(toolsAvailable(), "Requires local FFmpeg/ffprobe");
        Path video = work.resolve("handoff-stale.mp4");
        generateVideo(video, 384, 640, 1.4, 24, true);
        String projectId = newProject("handoff-stale");
        String videoAsset = addAsset(projectId, "video-a", video, "video/mp4", "动态镜头");
        addN27Shot(projectId, "needA", "pA", videoAsset, 0, 1000, 0, 1000, 1400);
        long before = workspace.load().getAsJsonArray("assets").asList().stream()
                .filter(a -> a.getAsJsonObject().get("source").getAsString().contains("VideoPost")).count();
        String beforeHandoff = VideoPostService.handoffKey(project(workspace.load(), projectId));
        final String pid = projectId;
        doAnswer(invocation -> {
            var payload = new JsonObject();
            payload.addProperty("projectId", pid);
            payload.addProperty("placementId", "pA");
            payload.addProperty("reason", "渲染期间撤销");
            workspace.execute(new WorkspaceCommand("REMOVE_VISUAL_PLACEMENT", payload,
                    workspace.load().get("version").getAsLong()));
            return invocation.callRealMethod();
        }).doCallRealMethod().when(rendererSpy).compose(any(), any(), any(), anyInt(), anyInt(), anyInt(), anyLong(), anyBoolean());
        String jobId = "vpost_" + UUID.randomUUID();
        var body = jobBody(projectId, jobId, "PORTRAIT", "SILENT", "全片无对白", List.of());
        service.create(body);
        var done = awaitJob(projectId, jobId);
        assertEquals("FAILED", done.get("state").getAsString(), done.toString());
        assertTrue(done.get("message").getAsString().contains("旧版"), done.toString());
        assertTrue(done.get("message").getAsString().contains("剪辑交接"), done.toString());
        long after = workspace.load().getAsJsonArray("assets").asList().stream()
                .filter(a -> a.getAsJsonObject().get("source").getAsString().contains("VideoPost")).count();
        assertEquals(before, after, "渲染期间被撤销的旧版成片不应登记为作品素材");
        // handoffKey 能区分撤销前后的交接版本（轻量、无探测）
        assertNotEquals(beforeHandoff, VideoPostService.handoffKey(project(workspace.load(), projectId)));
    }

    // ---------------------------------------------------------------- fixtures & helpers

    private String newProject(String label) {
        String id = "vp_" + label + "_" + UUID.randomUUID().toString().substring(0, 8);
        var p = new JsonObject();
        p.addProperty("id", id);
        p.addProperty("title", "视频后期测试 " + label);
        workspace.execute(new WorkspaceCommand("CREATE_PROJECT", p, workspace.load().get("version").getAsLong()));
        return id;
    }

    private String addAsset(String projectId, String assetId, Path file, String type, String source) throws IOException {
        var record = media.save(new MockMultipartFile("file", file.getFileName().toString(), type, Files.readAllBytes(file)));
        String storedId = projectId + "_" + assetId;
        var asset = new JsonObject();
        asset.addProperty("id", storedId);
        asset.addProperty("name", file.getFileName().toString());
        asset.addProperty("type", type);
        asset.addProperty("size", record.getByteSize());
        asset.addProperty("fileRef", "/api/v1/files/" + record.getId());
        asset.addProperty("sha256", record.getSha256());
        asset.addProperty("projectId", projectId);
        asset.addProperty("source", source);
        asset.addProperty("createdAt", "2026-12-16T00:00:00Z");
        var payload = new JsonObject();
        payload.add("asset", asset);
        command(projectId, "ADD_ASSET", payload);
        return storedId;
    }

    private void addN27Shot(String projectId, String needId, String placementId, String assetId,
                            long sourceIn, long sourceOut, long targetStart, long targetEnd, long durationMs) {
        command(projectId, "CREATE_VISUAL_NEED", json("{\"id\":\"" + needId + "\",\"title\":\"" + needId
                + "\",\"productionNodeId\":\"N27\",\"desiredStartMs\":" + targetStart + ",\"desiredEndMs\":" + targetEnd
                + ",\"motionIntent\":\"ACTION\"}"));
        command(projectId, "CREATE_VISUAL_BATCH", json("{\"id\":\"batch_" + needId + "\",\"needId\":\"" + needId
                + "\",\"mediaKind\":\"VIDEO\",\"prompt\":\"真实动态镜头\",\"externalModel\":\"fixture\",\"budgetCents\":0,\"parameters\":{}}"));
        command(projectId, "IMPORT_VISUAL_CANDIDATE", json("{\"id\":\"cand_" + needId + "\",\"batchId\":\"batch_" + needId
                + "\",\"assetId\":\"" + assetId + "\",\"durationMs\":" + durationMs + ",\"costCents\":0}"));
        command(projectId, "ADOPT_VISUAL_CANDIDATE", json("{\"id\":\"" + placementId + "\",\"candidateId\":\"cand_" + needId
                + "\",\"purpose\":\"TIMELINE\",\"sourceInMs\":" + sourceIn + ",\"sourceOutMs\":" + sourceOut
                + ",\"targetStartMs\":" + targetStart + ",\"targetEndMs\":" + targetEnd
                + ",\"trackId\":\"V1\",\"reason\":\"人工确认有可见运动\"}"));
        // 每次重建采用方案，包含该作品全部 active V1 placement
        var state = workspace.load();
        var project = project(state, projectId);
        var ids = new JsonArray();
        for (var raw : project.getAsJsonObject("visualWorkbench").getAsJsonArray("placements")) {
            var placement = raw.getAsJsonObject();
            if (placement.get("active").getAsBoolean() && "V1".equals(placement.get("trackId").getAsString())) {
                ids.add(placement.get("id").getAsString());
            }
        }
        var use = new JsonObject();
        use.addProperty("nodeId", "N31");
        use.add("placementIds", ids);
        command(projectId, "USE_VISUAL_PLAN", use);
    }

    private void updateNeedRange(String projectId, String needId, long start, long end) {
        var state = workspace.load();
        var project = project(state, projectId);
        for (var raw : project.getAsJsonObject("visualWorkbench").getAsJsonArray("needs")) {
            var need = raw.getAsJsonObject();
            if (needId.equals(need.get("id").getAsString())) {
                need.addProperty("desiredStartMs", start);
                need.addProperty("desiredEndMs", end);
            }
        }
        long version = state.get("version").getAsLong();
        state.addProperty("version", version + 1);
        // 测试直接通过 Mapper 改变需求目标用于验证缺口检测。
        assertEquals(1, mapper.updateWorkspace("local", state.toString(), version));
    }

    private void removeAssetFromWorkspace(String projectId, String assetId) {
        var state = workspace.load();
        state.getAsJsonArray("assets").asList().removeIf(raw -> raw.getAsJsonObject().get("id").getAsString().equals(assetId));
        long version = state.get("version").getAsLong();
        state.addProperty("version", version + 1);
        assertEquals(1, mapper.updateWorkspace("local", state.toString(), version));
    }

    private void command(String projectId, String type, JsonObject payload) {
        payload.addProperty("projectId", projectId);
        workspace.execute(new WorkspaceCommand(type, payload, workspace.load().get("version").getAsLong()));
    }

    private JsonObject jobBody(String projectId, String jobId, String orientation, String mode,
                               String silentReason, List<JsonObject> tracks) {
        var body = new JsonObject();
        body.addProperty("id", jobId);
        body.addProperty("projectId", projectId);
        body.addProperty("expectedVersion", workspace.load().get("version").getAsLong());
        body.addProperty("motionConfirmed", true);
        body.addProperty("orientation", orientation);
        var enhance = new JsonObject();
        enhance.addProperty("realesrgan", false);
        enhance.addProperty("rife", false);
        enhance.addProperty("facefusion", false);
        enhance.addProperty("facefusionConfirmed", false);
        body.add("enhance", enhance);
        var audio = new JsonObject();
        audio.addProperty("mode", mode);
        audio.addProperty("silentReason", silentReason);
        var list = new JsonArray();
        for (var track : tracks) list.add(track.deepCopy());
        audio.add("tracks", list);
        body.add("audio", audio);
        return body;
    }

    private JsonObject json(String value) {
        return JsonParser.parseString(value).getAsJsonObject();
    }

    private JsonObject audioTrack(String assetId, long startMs) {
        var state = workspace.load();
        String sha = null;
        for (var raw : state.getAsJsonArray("assets")) {
            var asset = raw.getAsJsonObject();
            if (assetId.equals(asset.get("id").getAsString())) sha = asset.get("sha256").getAsString();
        }
        assertNotNull(sha, "缺少音轨素材 " + assetId);
        var track = new JsonObject();
        track.addProperty("assetId", assetId);
        track.addProperty("sha256", sha);
        track.addProperty("targetStartMs", startMs);
        return track;
    }

    private JsonObject awaitJob(String projectId, String jobId) throws InterruptedException {
        long deadline = System.currentTimeMillis() + 120_000;
        JsonObject last = null;
        while (System.currentTimeMillis() < deadline) {
            for (var raw : service.jobs(projectId)) {
                var job = raw.getAsJsonObject();
                if (jobId.equals(job.get("id").getAsString())) {
                    last = job;
                    if (Set.of("SUCCEEDED", "FAILED", "INTERRUPTED").contains(job.get("state").getAsString())) {
                        return job;
                    }
                }
            }
            Thread.sleep(100);
        }
        fail("等待合成任务超时，最后状态：" + last);
        return null;
    }

    private JsonObject project(JsonObject state, String projectId) {
        for (var raw : state.getAsJsonArray("projects")) {
            var project = raw.getAsJsonObject();
            if (projectId.equals(project.get("id").getAsString())) return project;
        }
        throw new AssertionError("project not found");
    }

    private JsonObject findAsset(JsonObject state, String projectId, String assetId) {
        for (var raw : state.getAsJsonArray("assets")) {
            var asset = raw.getAsJsonObject();
            if (assetId.equals(asset.get("id").getAsString()) && projectId.equals(asset.get("projectId").getAsString())) return asset;
        }
        return null;
    }

    private static boolean toolsAvailable() {
        try {
            var a = new ProcessBuilder("ffmpeg", "-version").redirectErrorStream(true).redirectOutput(ProcessBuilder.Redirect.DISCARD).start();
            var b = new ProcessBuilder("ffprobe", "-version").redirectErrorStream(true).redirectOutput(ProcessBuilder.Redirect.DISCARD).start();
            return a.waitFor(5, TimeUnit.SECONDS) && a.exitValue() == 0 && b.waitFor(5, TimeUnit.SECONDS) && b.exitValue() == 0;
        } catch (Exception e) {
            return false;
        }
    }

    private static void generateVideo(Path output, int width, int height, double seconds, int fps, boolean withAudio) throws Exception {
        List<String> args = new ArrayList<>(List.of("ffmpeg", "-nostdin", "-v", "error", "-y",
                "-f", "lavfi", "-i", "testsrc2=size=" + width + "x" + height + ":rate=" + fps + ":duration=" + seconds));
        if (withAudio) {
            args.addAll(List.of("-f", "lavfi", "-i", "sine=frequency=880:sample_rate=48000:duration=" + seconds));
        }
        args.addAll(List.of("-vf", "format=yuv420p", "-c:v", "libx264", "-preset", "ultrafast", "-crf", "28"));
        if (withAudio) args.addAll(List.of("-c:a", "aac", "-b:a", "96k", "-shortest"));
        args.add(output.toString());
        var process = new ProcessBuilder(args).redirectErrorStream(true).start();
        String logs = new String(process.getInputStream().readAllBytes(), StandardCharsets.UTF_8);
        assertTrue(process.waitFor(30, TimeUnit.SECONDS), "ffmpeg generate timeout");
        assertEquals(0, process.exitValue(), logs);
    }

    private static void generateWav(Path output, double seconds, boolean silence) throws Exception {
        var args = new ArrayList<>(List.of("ffmpeg", "-nostdin", "-v", "error", "-y", "-f", "lavfi", "-i",
                silence ? "anullsrc=r=48000:cl=mono" : "sine=frequency=660:sample_rate=48000",
                "-t", String.valueOf(seconds), "-c:a", "pcm_s16le", output.toString()));
        var process = new ProcessBuilder(args).redirectErrorStream(true).start();
        String logs = new String(process.getInputStream().readAllBytes(), StandardCharsets.UTF_8);
        assertTrue(process.waitFor(30, TimeUnit.SECONDS), "ffmpeg wav timeout");
        assertEquals(0, process.exitValue(), logs);
    }

    private static double maxVolumeDb(Path file) throws Exception {
        var process = new ProcessBuilder("ffmpeg", "-hide_banner", "-nostdin", "-i", file.toString(),
                "-vn", "-af", "volumedetect", "-f", "null", "-").redirectErrorStream(true).start();
        String output = new String(process.getInputStream().readAllBytes(), StandardCharsets.UTF_8);
        assertTrue(process.waitFor(30, TimeUnit.SECONDS));
        var matcher = Pattern.compile("max_volume: (-?[0-9.]+) dB").matcher(output);
        assertTrue(matcher.find(), output);
        return Double.parseDouble(matcher.group(1));
    }
}
