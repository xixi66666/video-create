package cn.creator.workbench.service;

import cn.creator.workbench.api.WorkspaceCommand;
import cn.creator.workbench.persistence.ComfyRunMapper;
import cn.creator.workbench.persistence.MediaRecord;
import cn.creator.workbench.persistence.WorkspaceMapper;
import com.google.gson.*;
import com.sun.net.httpserver.HttpExchange;
import com.sun.net.httpserver.HttpServer;
import org.junit.jupiter.api.*;
import org.junit.jupiter.api.io.TempDir;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.mock.web.MockMultipartFile;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;

import java.io.IOException;
import java.net.InetSocketAddress;
import java.net.URLDecoder;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.*;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

import static org.junit.jupiter.api.Assertions.*;
import static org.junit.jupiter.api.Assumptions.assumeTrue;

/**
 * H3 视频制作跨模块集成验收：
 * 真实 Spring Boot + 隔离 H2 + 本机回环模拟 ComfyUI（记录上传与收到的 POST 工作流）+
 * 真实 FFmpeg/ffprobe 生成的动态素材和模拟 MiMo 配音清单。
 */
@SpringBootTest(webEnvironment = SpringBootTest.WebEnvironment.NONE, properties = {
        "spring.datasource.url=jdbc:h2:mem:shotproduction;MODE=MySQL;DB_CLOSE_DELAY=-1",
        "workbench.comfy.poll-ms=3600000",
        "workbench.comfy.manage-local=false",
        "workbench.allow-local-workspace=true"
})
class ShotProductionIntegrationTest {
    private static final Pattern PNG_SIGNATURE = Pattern.compile("filename=\"([^\"]+)\"");
    private static final String RUN_ID = "0123456789abcdef0123456789abcdef";
    private static final String SPEAKER = "燕道士";
    private static final String LINE = "师父。";
    private static final byte[] PNG_FRONT = Base64.getDecoder().decode(
            "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9Z4xQAAAAASUVORK5CYII=");
    private static final byte[] PNG_SIDE = Base64.getDecoder().decode(
            "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=");

    @TempDir static Path files;
    private static final Path TEST_MODEL_CONFIG = writeConfig();
    private static final Path TEST_COMFY_CONFIG = writeConfig();
    private static MockComfy comfy;
    private static byte[] videoBytes;
    private static byte[] voiceBytes;
    private static byte[] outputBytes;
    private String assetPrefix;

    private static Path writeConfig() {
        try {
            Path config = Files.createTempFile("shot-production-model-", ".local");
            Files.writeString(config, "{}");
            config.toFile().deleteOnExit();
            return config;
        } catch (IOException e) {
            throw new IllegalStateException(e);
        }
    }

    @DynamicPropertySource
    static void properties(DynamicPropertyRegistry registry) throws IOException {
        if (comfy == null) comfy = new MockComfy();
        registry.add("workbench.files-dir", () -> files.toString());
        registry.add("workbench.video-post.model-config", () -> TEST_MODEL_CONFIG.toString());
        registry.add("workbench.visual-effects.model-config", () -> TEST_MODEL_CONFIG.toString());
        registry.add("workbench.comfy.model-config", () -> TEST_COMFY_CONFIG.toString());
        registry.add("workbench.comfy.url", () -> "http://127.0.0.1:" + comfy.port());
    }

    @Autowired WorkspaceService workspace;
    @Autowired WorkspaceMapper workspaceMapper;
    @Autowired MediaService media;
    @Autowired MimoTrackVerifier mimoTracks;
    @Autowired ComfyRunService comfyRuns;
    @Autowired ComfyRunMapper comfyRunMapper;
    @Autowired VideoPostService videoPost;
    @Autowired JdbcTemplate jdbc;

    @BeforeAll
    static void generateMedia() throws Exception {
        assumeTrue(toolsAvailable(), "需要本机 FFmpeg/ffprobe 生成并探测动态素材");
        Path dir = Files.createTempDirectory("shot-production-media-");
        try {
            videoBytes = generateVideo(dir.resolve("dynamic-ref.mp4"), 384, 640, 3.0, 24, true);
            voiceBytes = generateWav(dir.resolve("voice.wav"), 1.2, true);
            outputBytes = generateVideo(dir.resolve("generated.mp4"), 384, 640, 3.0, 24, false);
        } finally {
            try (var walk = Files.walk(dir)) {
                walk.sorted(Comparator.reverseOrder()).forEach(path -> {
                    try { Files.deleteIfExists(path); } catch (IOException ignored) { }
                });
            }
        }
    }

    @AfterAll
    static void stopComfy() {
        if (comfy != null) comfy.stop();
    }

    @BeforeEach
    void reset() {
        assetPrefix = "asset_" + UUID.randomUUID().toString().replace("-", "").substring(0, 12) + "_";
        jdbc.update("DELETE FROM comfy_run");
        jdbc.execute("CREATE TABLE IF NOT EXISTS creator_dub_run (id VARCHAR(32) PRIMARY KEY, project_id VARCHAR(90) NOT NULL, manifest_json LONGTEXT NOT NULL, updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP)");
        jdbc.execute("CREATE TABLE IF NOT EXISTS creator_dub_audio (run_id VARCHAR(32) NOT NULL, file_name VARCHAR(20) NOT NULL, sha256 CHAR(64) NOT NULL, content BLOB NOT NULL, PRIMARY KEY (run_id,file_name))");
        jdbc.update("DELETE FROM creator_dub_audio");
        jdbc.update("DELETE FROM creator_dub_run");
        comfy.reset();
    }

    @Test
    void characterArchiveToMultiReferenceGuidesLotteryCandidateAndPostHandoff() throws Exception {
        String projectId = newProject("h3_main");
        completeProduction(projectId, SPEAKER, LINE);
        String frontAsset = assetId("asset_front");
        String sideAsset = assetId("asset_side");
        String styleAsset = assetId("asset_style");
        String videoAsset = assetId("asset_video");
        String voiceAsset = assetId("asset_voice");

        String frontSha = addAsset(projectId, frontAsset, "front.png", "image/png", PNG_FRONT, "人工上传", null);
        String sideSha = addAsset(projectId, sideAsset, "side.png", "image/png", PNG_SIDE, "人工上传", null);
        String styleSha = addAsset(projectId, styleAsset, "style.png", "image/png", PNG_SIDE, "人工上传", null);
        String videoSha = addAsset(projectId, videoAsset, "action.mp4", "video/mp4", videoBytes, "人工上传", null);
        String voiceSha = addMimoAsset(projectId, voiceAsset, voiceBytes);

        createNeed(projectId, "need_images", "角色设定", null, null);
        createBatch(projectId, "batch_images", "need_images", "IMAGE", "角色设定图", "fixture", new JsonObject());
        importCandidate(projectId, "batch_images", "cand_front", frontAsset, null);
        importCandidate(projectId, "batch_images", "cand_side", sideAsset, null);
        importCandidate(projectId, "batch_images", "cand_style", styleAsset, null);

        createNeed(projectId, "need_refvideo", "动作参考", null, null);
        createBatch(projectId, "batch_refvideo", "need_refvideo", "VIDEO", "动作参考", "fixture", new JsonObject());
        importCandidate(projectId, "batch_refvideo", "cand_video", videoAsset, 3000L);

        // A：角色建档，冻结角色与视图对应关系。
        command(projectId, "SAVE_VISUAL_CHARACTER", json("""
                {"id":"char1","name":"燕道士","description":"青灰长袍，束发","views":{"front":"cand_front","side":"cand_side"}}
                """));
        var character = project(projectId).getAsJsonObject("visualWorkbench").getAsJsonArray("characters").get(0).getAsJsonObject();
        assertEquals(0, character.get("revision").getAsInt());

        // B：本机 H3 批次冻结角色快照、多参考、视频/音轨参考和三类时间引导。
        createNeed(projectId, "need_main", "洞底认师", 0L, 2500L);
        var parameters = new JsonObject();
        parameters.addProperty("localComfyTemplateId", "local-h3-video-v1");
        var create = baseBatch("batch_main", "need_main", "VIDEO", "按<Picture 1>角色、<Picture 2>风格、<Video 1>动作与<Audio 1>台词生成动态镜头", "本机 H3", parameters);
        create.add("references", arr("""
                [{"candidateId":"cand_front","role":"CHARACTER","characterId":"char1","view":"front"},
                 {"candidateId":"cand_style","role":"STYLE"}]
                """));
        create.add("videoReferences", arr("""
                [{"candidateId":"cand_video"}]
                """));
        create.add("audioReferences", arr("""
                [{"assetId":"%s"}]
                """.formatted(voiceAsset)));
        create.add("guides", arr("""
                [{"kind":"IMAGE","candidateId":"cand_style","frameIndex":0},
                 {"kind":"TAIL","candidateId":"cand_video","frameIndex":24,"clipFrames":22},
                 {"kind":"AUDIO","assetId":"%s","frameIndex":24}]
                """.formatted(voiceAsset)));
        command(projectId, "CREATE_VISUAL_BATCH", create);
        var batch = findBatch(projectId, "batch_main");
        assertEquals("燕道士", batch.getAsJsonArray("references").get(0).getAsJsonObject()
                .getAsJsonObject("characterSnapshot").get("name").getAsString());
        assertEquals(voiceSha, batch.getAsJsonArray("audioReferences").get(0).getAsJsonObject().get("sha256").getAsString());
        assertEquals("AUDIO", batch.getAsJsonArray("guides").get(2).getAsJsonObject().get("kind").getAsString());

        String runId = "comfy_" + UUID.randomUUID();
        var request = new JsonObject();
        request.addProperty("id", runId);
        request.addProperty("projectId", projectId);
        request.addProperty("nodeId", "N27");
        request.addProperty("templateId", "local-h3-video-v1");
        request.addProperty("batchId", "batch_main");
        request.addProperty("seed", 42);
        assertEquals("QUEUED", comfyRuns.create(request).get("state").getAsString());
        int uploadsBefore = comfy.uploads.size();
        comfyRuns.poll();
        assertEquals("RUNNING", comfyRunMapper.find(runId).getState());
        assertEquals(uploadsBefore + 4, comfy.uploads.size(), "4 份去重原件应各上传一次");

        // 模拟 ComfyUI 收到的工作流：上传文件按 SHA 命名，节点按角色/顺序接线并挂载三类引导。
        assertArrayEquals(PNG_FRONT, comfy.uploads.get("creator-ref-" + frontSha + ".png"));
        assertArrayEquals(PNG_SIDE, comfy.uploads.get("creator-ref-" + styleSha + ".png"));
        assertArrayEquals(videoBytes, comfy.uploads.get("creator-ref-" + videoSha + ".mp4"));
        assertArrayEquals(voiceBytes, comfy.uploads.get("creator-ref-" + voiceSha + ".wav"));
        var payload = JsonParser.parseString(comfyRunMapper.find(runId).getPayload()).getAsJsonObject();
        assertEquals("燕道士", payload.getAsJsonArray("references").get(0).getAsJsonObject()
                .getAsJsonObject("characterSnapshot").get("name").getAsString());
        assertEquals(3, payload.getAsJsonArray("guides").size());

        String promptId = comfyRunMapper.find(runId).getPromptId();
        var graph = comfy.submitted.get(promptId);
        assertNotNull(graph, "模拟 ComfyUI 应收到 /prompt 提交");
        var node5 = graph.getAsJsonObject("5").getAsJsonObject("inputs");
        assertEquals("按<Picture 1>角色、<Picture 2>风格、<Video 1>动作与<Audio 1>台词生成动态镜头", node5.get("prompt").getAsString());
        assertEquals(124, node5.get("length").getAsInt());
        assertEquals(42, graph.getAsJsonObject("9").getAsJsonObject("inputs").get("noise_seed").getAsInt());
        assertEquals("LoadImage", className(graph, linkTarget(node5.get("ref_images.ref_image_0"))));
        assertEquals("LoadImage", className(graph, linkTarget(node5.get("ref_images.ref_image_1"))));
        assertEquals("GetVideoComponents", className(graph, linkTarget(node5.get("ref_videos.ref_video_0"))));
        assertEquals("LoadAudio", className(graph, linkTarget(node5.get("ref_audios.ref_audio_0"))));
        assertEquals("creator-ref-" + frontSha + ".png",
                loaderInput(graph, linkTarget(node5.get("ref_images.ref_image_0")), "image"));
        assertEquals("creator-ref-" + videoSha + ".mp4",
                loaderInput(graph, linkTarget(graph.getAsJsonObject(linkTarget(node5.get("ref_videos.ref_video_0")))
                        .getAsJsonObject("inputs").get("video")), "file"));
        assertEquals("creator-ref-" + voiceSha + ".wav",
                loaderInput(graph, linkTarget(node5.get("ref_audios.ref_audio_0")), "audio"));
        assertEquals(3, countClass(graph, "MiniMaxH3AddGuide"));
        assertEquals(1, countClass(graph, "ImageFromBatch"));
        assertEquals(2, countClass(graph, "GetVideoComponents"));
        assertEquals(3, countClass(graph, "LoadImage"));
        assertEquals(2, countClass(graph, "LoadAudio"));
        assertUniqueNodeIds(graph);
        var guideChain = guideChain(graph);
        assertEquals(3, guideChain.size());
        int[] guideFrames = {0, 24, 24};
        for (int i = 0; i < guideChain.size(); i++) {
            assertEquals(guideFrames[i], graph.getAsJsonObject(guideChain.get(i)).getAsJsonObject("inputs").get("frame_idx").getAsInt());
        }
        var tailGuide = graph.getAsJsonObject(guideChain.get(1)).getAsJsonObject("inputs");
        var slice = graph.getAsJsonObject(linkTarget(tailGuide.get("image"))).getAsJsonObject("inputs");
        assertEquals(-22, slice.get("batch_index").getAsInt());
        assertEquals(22, slice.get("length").getAsInt());
        var audioGuide = graph.getAsJsonObject(guideChain.get(2)).getAsJsonObject("inputs");
        assertEquals("4", linkTarget(audioGuide.get("audio_vae")));
        assertEquals("LoadAudio", className(graph, linkTarget(audioGuide.get("audio"))));

        // 回收真实动态 MP4，生成批次候选与作品原件。
        comfy.complete(promptId, "creator-h3.mp4", outputBytes);
        comfyRuns.poll();
        var done = comfyRuns.detail(runId);
        assertEquals("SUCCEEDED", done.get("state").getAsString(), done.toString());
        var candidate = candidate(projectId, "batch_main");
        assertNotNull(candidate, "生成完成应登记到批次候选");
        assertTrue(candidate.get("id").getAsString().startsWith("candidate_"));
        long measured = candidate.get("durationMs").getAsLong();
        assertTrue(measured >= 2800 && measured <= 3200, "实测视频轨时长应接近 3 秒，实际 " + measured);
        String fileId = done.get("fileRef").getAsString().substring("/api/v1/files/".length());
        MediaRecord stored = media.find(fileId);
        assertEquals(done.get("sha256").getAsString(), stored.getSha256());
        assertEquals("video/mp4", stored.getMediaType());
        try (var input = media.resource(stored).getInputStream()) {
            assertArrayEquals(outputBytes, input.readAllBytes());
        }

        // 抽卡采用并交给 N32；节点仍保持未完成，由人验收。
        command(projectId, "ADOPT_VISUAL_CANDIDATE", json("""
                {"id":"placement_main","candidateId":"%s","purpose":"TIMELINE","sourceInMs":0,"sourceOutMs":2500,
                 "sourceDurationMs":%d,"targetStartMs":0,"targetEndMs":2500,"trackId":"V1","reason":"人工确认有可见运动"}
                """.formatted(candidate.get("id").getAsString(), measured)));
        command(projectId, "USE_VISUAL_PLAN", json("""
                {"nodeId":"N32","placementIds":["placement_main"]}
                """));
        assertEquals("NOT_STARTED", project(projectId).getAsJsonObject("nodes").getAsJsonObject("N27").get("status").getAsString());
        assertEquals("KEPT", candidate(projectId, "batch_main").get("status").getAsString());

        // 联动后期检查：N32 交接的候选原件可被视频后期读取为有效动态 V1 时间线。
        var plan = videoPost.plan(projectId);
        assertTrue(plan.getAsJsonObject("timeline").get("valid").getAsBoolean(), plan.toString());
        assertEquals("N32", plan.getAsJsonObject("timeline").get("sourceNode").getAsString());
        assertEquals(2500, plan.getAsJsonObject("timeline").get("totalDurationMs").getAsLong());
        assertEquals(1, plan.getAsJsonObject("timeline").getAsJsonArray("segments").size());
    }

    @Test
    void legacyBatchWithoutExtendedArraysStillSubmitsAndCollects() throws Exception {
        String projectId = newProject("h3_legacy");
        completeProduction(projectId, SPEAKER, LINE);
        String frontAsset = assetId("asset_front");
        String voiceAsset = assetId("asset_voice");
        addAsset(projectId, frontAsset, "front.png", "image/png", PNG_FRONT, "人工上传", null);
        addMimoAsset(projectId, voiceAsset, voiceBytes);
        createNeed(projectId, "need_images", "角色设定", null, null);
        createBatch(projectId, "batch_images", "need_images", "IMAGE", "角色设定图", "fixture", new JsonObject());
        importCandidate(projectId, "batch_images", "cand_front", frontAsset, null);

        createNeed(projectId, "need_legacy", "旧批次镜头", 0L, 2500L);
        var parameters = new JsonObject();
        parameters.addProperty("localComfyTemplateId", "local-h3-video-v1");
        parameters.addProperty("dialogueAudioAssetId", voiceAsset);
        var create = baseBatch("batch_legacy", "need_legacy", "VIDEO", "旧版 <Picture 1> 与 <Audio 1>", "本机 H3", parameters);
        create.add("references", arr("""
                [{"candidateId":"cand_front","role":"CHARACTER"}]
                """));
        command(projectId, "CREATE_VISUAL_BATCH", create);

        // 模拟升级前持久化的旧批次：没有 videoReferences/audioReferences/guides 扩展字段。
        var state = workspace.load();
        for (var raw : project(state, projectId).getAsJsonObject("visualWorkbench").getAsJsonArray("batches")) {
            var batch = raw.getAsJsonObject();
            if ("batch_legacy".equals(batch.get("id").getAsString())) {
                batch.remove("videoReferences");
                batch.remove("audioReferences");
                batch.remove("guides");
            }
        }
        long version = state.get("version").getAsLong();
        state.addProperty("version", version + 1);
        assertEquals(1, workspaceMapper.updateWorkspace("local", state.toString(), version));

        String runId = "comfy_" + UUID.randomUUID();
        var request = new JsonObject();
        request.addProperty("id", runId);
        request.addProperty("projectId", projectId);
        request.addProperty("nodeId", "N27");
        request.addProperty("templateId", "local-h3-video-v1");
        request.addProperty("batchId", "batch_legacy");
        request.addProperty("seed", 7);
        assertEquals("QUEUED", comfyRuns.create(request).get("state").getAsString());
        comfyRuns.poll();
        assertEquals("RUNNING", comfyRunMapper.find(runId).getState(), comfyRunMapper.find(runId).getMessage());
        String promptId = comfyRunMapper.find(runId).getPromptId();
        var graph = comfy.submitted.get(promptId);
        assertNotNull(graph);
        var node5 = graph.getAsJsonObject("5").getAsJsonObject("inputs");
        assertEquals("LoadImage", className(graph, linkTarget(node5.get("ref_images.ref_image_0"))));
        assertEquals("LoadAudio", className(graph, linkTarget(node5.get("ref_audios.ref_audio_0"))));
        assertEquals(0, countClass(graph, "MiniMaxH3AddGuide"));

        comfy.complete(promptId, "legacy.mp4", outputBytes);
        comfyRuns.poll();
        assertEquals("SUCCEEDED", comfyRuns.detail(runId).get("state").getAsString());
        assertNotNull(candidate(projectId, "batch_legacy"));
    }

    @Test
    void crossProjectCandidatesAssetsCharactersAndBatchesAreRejected() throws Exception {
        String projectA = newProject("h3_scope_a");
        completeProduction(projectA, SPEAKER, LINE);
        String frontAsset = assetId("asset_front");
        String videoAsset = assetId("asset_video");
        String voiceAsset = assetId("asset_voice");
        addAsset(projectA, frontAsset, "front.png", "image/png", PNG_FRONT, "人工上传", null);
        addAsset(projectA, videoAsset, "action.mp4", "video/mp4", videoBytes, "人工上传", null);
        addMimoAsset(projectA, voiceAsset, voiceBytes);
        createNeed(projectA, "need_images", "角色设定", null, null);
        createBatch(projectA, "batch_images", "need_images", "IMAGE", "角色设定图", "fixture", new JsonObject());
        importCandidate(projectA, "batch_images", "cand_front", frontAsset, null);
        createNeed(projectA, "need_refvideo", "动作参考", null, null);
        createBatch(projectA, "batch_refvideo", "need_refvideo", "VIDEO", "动作参考", "fixture", new JsonObject());
        importCandidate(projectA, "batch_refvideo", "cand_video", videoAsset, 3000L);
        command(projectA, "SAVE_VISUAL_CHARACTER", json("""
                {"id":"char1","name":"燕道士","description":"","views":{"front":"cand_front"}}
                """));
        createNeed(projectA, "need_main", "主体镜头", 0L, 2500L);
        var params = new JsonObject();
        params.addProperty("localComfyTemplateId", "local-h3-video-v1");
        command(projectA, "CREATE_VISUAL_BATCH", baseBatch("batch_main", "need_main", "VIDEO", "镜头", "本机 H3", params));

        String projectB = newProject("h3_scope_b");
        completeProduction(projectB, SPEAKER, LINE);

        // 跨作品音频参考/引导、候选参考、角色视图和视频参考均拒绝。
        var crossAudio = baseBatch("batch_cross_audio", "need_images", "VIDEO", "用 <Audio 1>", "本机 H3", params);
        crossAudio.getAsJsonObject("parameters").addProperty("localComfyTemplateId", "local-h3-video-v1");
        crossAudio.add("audioReferences", arr("[{\"assetId\":\"" + voiceAsset + "\"}]"));
        createNeed(projectB, "need_images", "辅助需求", null, null);
        assertEquals(400, fails(projectB, "CREATE_VISUAL_BATCH", crossAudio).getStatus());

        var crossGuide = baseBatch("batch_cross_guide", "need_images", "VIDEO", "镜头", "本机 H3", params.deepCopy());
        crossGuide.add("guides", arr("[{\"kind\":\"AUDIO\",\"assetId\":\"" + voiceAsset + "\",\"frameIndex\":0}]"));
        assertEquals(400, fails(projectB, "CREATE_VISUAL_BATCH", crossGuide).getStatus());

        var crossImage = baseBatch("batch_cross_image", "need_images", "VIDEO", "用 <Picture 1>", "本机 H3", params.deepCopy());
        crossImage.add("references", arr("[{\"candidateId\":\"cand_front\",\"role\":\"STYLE\"}]"));
        assertEquals(400, fails(projectB, "CREATE_VISUAL_BATCH", crossImage).getStatus());

        var crossVideo = baseBatch("batch_cross_video", "need_images", "VIDEO", "用 <Video 1>", "本机 H3", params.deepCopy());
        crossVideo.add("videoReferences", arr("[{\"candidateId\":\"cand_video\"}]"));
        assertEquals(400, fails(projectB, "CREATE_VISUAL_BATCH", crossVideo).getStatus());

        var crossCharacter = json("""
                {"id":"char_b","name":"复用角色","description":"","views":{"front":"cand_front"}}
                """);
        assertEquals(400, fails(projectB, "SAVE_VISUAL_CHARACTER", crossCharacter).getStatus());

        // 用另一个作品的批次编号创建任务，必须找不到该作品内的批次。
        command(projectB, "CREATE_VISUAL_BATCH", baseBatch("batch_own", "need_images", "VIDEO", "自有批次", "本机 H3", params.deepCopy()));
        var crossRun = new JsonObject();
        crossRun.addProperty("id", "comfy_" + UUID.randomUUID());
        crossRun.addProperty("projectId", projectB);
        crossRun.addProperty("nodeId", "N27");
        crossRun.addProperty("templateId", "local-h3-video-v1");
        crossRun.addProperty("batchId", "batch_main");
        crossRun.addProperty("seed", 1);
        BusinessException error = assertThrows(BusinessException.class, () -> comfyRuns.create(crossRun));
        assertEquals(404, error.getStatus());
        assertTrue(project(projectB).getAsJsonObject("visualWorkbench").getAsJsonArray("candidates").isEmpty());
    }

    @Test
    void sceneAndCameraReferencesBindInOrderRejectInvalidUseAndKeepLegacyBatches() throws Exception {
        String projectId = newProject("h3_scene_camera");
        completeProduction(projectId, SPEAKER, LINE);
        String sceneAsset = assetId("asset_scene");
        String cameraAsset = assetId("asset_camera");
        String secondCameraAsset = assetId("asset_camera2");
        String frontAsset = assetId("asset_front");
        String styleAsset = assetId("asset_style");
        String generalAsset = assetId("asset_general");
        byte[] sceneBytes = {(byte) 0x89, 0x50, 0x4e, 0x47, 1};
        byte[] cameraBytes = {(byte) 0x89, 0x50, 0x4e, 0x47, 2};
        byte[] secondCameraBytes = {(byte) 0x89, 0x50, 0x4e, 0x47, 3};
        byte[] frontBytes = {(byte) 0x89, 0x50, 0x4e, 0x47, 4};
        byte[] styleBytes = {(byte) 0x89, 0x50, 0x4e, 0x47, 5};
        byte[] generalBytes = {(byte) 0x89, 0x50, 0x4e, 0x47, 6};
        String sceneSha = addAsset(projectId, sceneAsset, "scene.png", "image/png", sceneBytes, "人工上传", null);
        String cameraSha = addAsset(projectId, cameraAsset, "camera.png", "image/png", cameraBytes, "人工上传", null);
        addAsset(projectId, secondCameraAsset, "camera2.png", "image/png", secondCameraBytes, "人工上传", null);
        String frontSha = addAsset(projectId, frontAsset, "front.png", "image/png", frontBytes, "人工上传", null);
        String styleSha = addAsset(projectId, styleAsset, "style.png", "image/png", styleBytes, "人工上传", null);
        String generalSha = addAsset(projectId, generalAsset, "general.png", "image/png", generalBytes, "人工上传", null);

        createNeed(projectId, "need_images", "角色设定", null, null);
        createBatch(projectId, "batch_images", "need_images", "IMAGE", "角色设定图", "fixture", new JsonObject());
        importCandidate(projectId, "batch_images", "cand_scene", sceneAsset, null);
        importCandidate(projectId, "batch_images", "cand_camera", cameraAsset, null);
        importCandidate(projectId, "batch_images", "cand_camera2", secondCameraAsset, null);
        importCandidate(projectId, "batch_images", "cand_front", frontAsset, null);
        importCandidate(projectId, "batch_images", "cand_style", styleAsset, null);
        importCandidate(projectId, "batch_images", "cand_general", generalAsset, null);
        command(projectId, "SAVE_VISUAL_CHARACTER", json("""
                {"id":"char1","name":"燕道士","description":"青灰长袍","views":{"front":"cand_front"}}
                """));
        createNeed(projectId, "need_main", "角色场景机位镜头", 0L, 2500L);
        var parameters = new JsonObject();
        parameters.addProperty("localComfyTemplateId", "local-h3-video-v1");

        var duplicateCamera = baseBatch("batch_dup_camera", "need_main", "VIDEO", "场景 <Picture 1> 机位 <Picture 2>", "本机 H3", parameters);
        duplicateCamera.add("references", arr("""
                [{"candidateId":"cand_camera","role":"CAMERA"},
                 {"candidateId":"cand_camera2","role":"CAMERA"}]
                """));
        assertEquals(400, fails(projectId, "CREATE_VISUAL_BATCH", duplicateCamera).getStatus());

        var cameraWithCharacter = baseBatch("batch_camera_character", "need_main", "VIDEO", "机位 <Picture 1>", "本机 H3", parameters);
        cameraWithCharacter.add("references", arr("""
                [{"candidateId":"cand_camera","role":"CAMERA","characterId":"char1","view":"front"}]
                """));
        assertEquals(400, fails(projectId, "CREATE_VISUAL_BATCH", cameraWithCharacter).getStatus());

        var sceneWithView = baseBatch("batch_scene_view", "need_main", "VIDEO", "场景 <Picture 1>", "本机 H3", parameters);
        sceneWithView.add("references", arr("""
                [{"candidateId":"cand_scene","role":"SCENE","characterId":"char1","view":"front"}]
                """));
        assertEquals(400, fails(projectId, "CREATE_VISUAL_BATCH", sceneWithView).getStatus());

        var sceneWithSnapshot = baseBatch("batch_scene_snapshot", "need_main", "VIDEO", "场景 <Picture 1>", "本机 H3", parameters);
        sceneWithSnapshot.add("references", arr("""
                [{"candidateId":"cand_scene","role":"SCENE","characterSnapshot":{"id":"char1","name":"燕道士","description":"","revision":0}}]
                """));
        assertEquals(400, fails(projectId, "CREATE_VISUAL_BATCH", sceneWithSnapshot).getStatus());

        var nonLocalScene = baseBatch("batch_nonlocal_scene", "need_main", "VIDEO", "场景 <Picture 1>", "fixture", new JsonObject());
        nonLocalScene.add("references", arr("[{\"candidateId\":\"cand_scene\",\"role\":\"SCENE\"}]"));
        assertEquals(400, fails(projectId, "CREATE_VISUAL_BATCH", nonLocalScene).getStatus());
        var nonLocalCamera = baseBatch("batch_nonlocal_camera", "need_main", "VIDEO", "机位 <Picture 1>", "fixture", new JsonObject());
        nonLocalCamera.add("references", arr("[{\"candidateId\":\"cand_camera\",\"role\":\"CAMERA\"}]"));
        assertEquals(400, fails(projectId, "CREATE_VISUAL_BATCH", nonLocalCamera).getStatus());

        var adoptScene = json("""
                {"id":"placement_scene","candidateId":"cand_front","purpose":"REFERENCE","referenceRole":"SCENE","reason":"不扩宽采用用途"}
                """);
        assertEquals(400, fails(projectId, "ADOPT_VISUAL_CANDIDATE", adoptScene).getStatus());
        var adoptCamera = json("""
                {"id":"placement_camera","candidateId":"cand_front","purpose":"REFERENCE","referenceRole":"CAMERA","reason":"不扩宽采用用途"}
                """);
        assertEquals(400, fails(projectId, "ADOPT_VISUAL_CANDIDATE", adoptCamera).getStatus());

        var create = baseBatch("batch_roles", "need_main", "VIDEO",
                "场景 <Picture 1> 人物 <Picture 2> 机位 <Picture 3> 风格 <Picture 4> 一般 <Picture 5>", "本机 H3", parameters);
        create.add("references", arr("""
                [{"candidateId":"cand_scene","role":"SCENE"},
                 {"candidateId":"cand_front","role":"CHARACTER","characterId":"char1","view":"front"},
                 {"candidateId":"cand_camera","role":"CAMERA"},
                 {"candidateId":"cand_style","role":"STYLE"},
                 {"candidateId":"cand_general","role":"GENERAL"}]
                """));
        command(projectId, "CREATE_VISUAL_BATCH", create);
        var batch = findBatch(projectId, "batch_roles");
        var refs = batch.getAsJsonArray("references");
        assertEquals(5, refs.size());
        String[] roles = {"SCENE", "CHARACTER", "CAMERA", "STYLE", "GENERAL"};
        for (int i = 0; i < roles.length; i++) {
            var ref = refs.get(i).getAsJsonObject();
            assertEquals(roles[i], ref.get("role").getAsString());
            if (i == 1) {
                assertEquals("char1", ref.get("characterId").getAsString());
                assertEquals("front", ref.get("view").getAsString());
                assertEquals("燕道士", ref.getAsJsonObject("characterSnapshot").get("name").getAsString());
            } else {
                assertFalse(ref.has("characterId"));
                assertFalse(ref.has("view"));
                assertFalse(ref.has("characterSnapshot"));
            }
        }
        assertEquals(sceneSha, refs.get(0).getAsJsonObject().get("sha256").getAsString());
        assertEquals(frontSha, refs.get(1).getAsJsonObject().get("sha256").getAsString());
        assertEquals(cameraSha, refs.get(2).getAsJsonObject().get("sha256").getAsString());
        assertEquals(styleSha, refs.get(3).getAsJsonObject().get("sha256").getAsString());
        assertEquals(generalSha, refs.get(4).getAsJsonObject().get("sha256").getAsString());

        // 提交前复核：篡改持久化 payload 为重复机位，必须在任何上传/提交前失败。
        String tamperedId = "comfy_" + UUID.randomUUID();
        var tamperedRequest = new JsonObject();
        tamperedRequest.addProperty("id", tamperedId);
        tamperedRequest.addProperty("projectId", projectId);
        tamperedRequest.addProperty("nodeId", "N27");
        tamperedRequest.addProperty("templateId", "local-h3-video-v1");
        tamperedRequest.addProperty("batchId", "batch_roles");
        tamperedRequest.addProperty("seed", 11);
        assertEquals("QUEUED", comfyRuns.create(tamperedRequest).get("state").getAsString());
        var tamperedPayload = JsonParser.parseString(comfyRunMapper.find(tamperedId).getPayload()).getAsJsonObject();
        tamperedPayload.getAsJsonArray("references").get(0).getAsJsonObject().addProperty("role", "CAMERA");
        jdbc.update("UPDATE comfy_run SET payload=? WHERE id=?", tamperedPayload.toString(), tamperedId);
        comfyRuns.poll();
        assertEquals("FAILED", comfyRunMapper.find(tamperedId).getState());
        assertTrue(comfyRunMapper.find(tamperedId).getMessage().contains("机位参考"));
        assertTrue(comfy.uploads.isEmpty());
        assertTrue(comfy.submitted.isEmpty());

        String runId = "comfy_" + UUID.randomUUID();
        var request = new JsonObject();
        request.addProperty("id", runId);
        request.addProperty("projectId", projectId);
        request.addProperty("nodeId", "N27");
        request.addProperty("templateId", "local-h3-video-v1");
        request.addProperty("batchId", "batch_roles");
        request.addProperty("seed", 42);
        assertEquals("QUEUED", comfyRuns.create(request).get("state").getAsString());
        var replay = comfyRuns.create(request);
        assertEquals(runId, replay.get("id").getAsString());
        assertEquals("QUEUED", replay.get("state").getAsString());
        assertEquals(comfyRunMapper.find(runId).getPromptId(), replay.get("promptId").getAsString());
        assertEquals(1, comfyRunMapper.byProject(projectId).stream().filter(row -> runId.equals(row.getId())).count());
        comfyRuns.poll();
        assertEquals("RUNNING", comfyRunMapper.find(runId).getState(), comfyRunMapper.find(runId).getMessage());
        assertEquals(5, comfy.uploads.size());
        assertArrayEquals(sceneBytes, comfy.uploads.get("creator-ref-" + sceneSha + ".png"));
        assertArrayEquals(frontBytes, comfy.uploads.get("creator-ref-" + frontSha + ".png"));
        assertArrayEquals(cameraBytes, comfy.uploads.get("creator-ref-" + cameraSha + ".png"));
        assertArrayEquals(styleBytes, comfy.uploads.get("creator-ref-" + styleSha + ".png"));
        assertArrayEquals(generalBytes, comfy.uploads.get("creator-ref-" + generalSha + ".png"));
        String promptId = comfyRunMapper.find(runId).getPromptId();
        var graph = comfy.submitted.get(promptId);
        assertNotNull(graph);
        var node5 = graph.getAsJsonObject("5").getAsJsonObject("inputs");
        String[] expectedSha = {sceneSha, frontSha, cameraSha, styleSha, generalSha};
        for (int i = 0; i < expectedSha.length; i++) {
            var loader = linkTarget(node5.get("ref_images.ref_image_" + i));
            assertEquals("LoadImage", className(graph, loader));
            assertEquals("creator-ref-" + expectedSha[i] + ".png", loaderInput(graph, loader, "image"));
        }
        assertFalse(node5.has("ref_images.ref_image_5"));
        assertUniqueNodeIds(graph);
        var payload = JsonParser.parseString(comfyRunMapper.find(runId).getPayload()).getAsJsonObject();
        var payloadRefs = payload.getAsJsonArray("references");
        assertEquals(5, payloadRefs.size());
        for (int i = 0; i < roles.length; i++) {
            var ref = payloadRefs.get(i).getAsJsonObject();
            assertEquals(roles[i], ref.get("role").getAsString());
            assertEquals(i, ref.get("slot").getAsInt());
            assertEquals("<Picture " + (i + 1) + ">", ref.getAsJsonObject("binding").get("tag").getAsString());
            assertEquals("ref_images.ref_image_" + i, ref.getAsJsonObject("binding").get("inputName").getAsString());
            if (i == 1) assertEquals("char1", ref.get("characterId").getAsString());
            else assertFalse(ref.has("characterId"));
        }

        comfy.complete(promptId, "scene-camera.mp4", outputBytes);
        comfyRuns.poll();
        assertEquals("SUCCEEDED", comfyRuns.detail(runId).get("state").getAsString());
        assertNotNull(candidate(projectId, "batch_roles"));

        // 旧批次兼容：升级前持久化的旧角色批次（无扩展数组、无 SCENE/CAMERA）仍可提交与回收。
        var legacyCreate = baseBatch("batch_old_roles", "need_main", "VIDEO",
                "旧参考 <Picture 1> 与 <Picture 2>", "本机 H3", parameters);
        legacyCreate.add("references", arr("""
                [{"candidateId":"cand_front","role":"CHARACTER","characterId":"char1","view":"front"},
                 {"candidateId":"cand_style","role":"STYLE"}]
                """));
        command(projectId, "CREATE_VISUAL_BATCH", legacyCreate);
        var state = workspace.load();
        for (var raw : project(state, projectId).getAsJsonObject("visualWorkbench").getAsJsonArray("batches")) {
            var old = raw.getAsJsonObject();
            if ("batch_old_roles".equals(old.get("id").getAsString())) {
                old.remove("videoReferences");
                old.remove("audioReferences");
                old.remove("guides");
            }
        }
        long version = state.get("version").getAsLong();
        state.addProperty("version", version + 1);
        assertEquals(1, workspaceMapper.updateWorkspace("local", state.toString(), version));
        String legacyRunId = "comfy_" + UUID.randomUUID();
        var legacyRequest = new JsonObject();
        legacyRequest.addProperty("id", legacyRunId);
        legacyRequest.addProperty("projectId", projectId);
        legacyRequest.addProperty("nodeId", "N27");
        legacyRequest.addProperty("templateId", "local-h3-video-v1");
        legacyRequest.addProperty("batchId", "batch_old_roles");
        legacyRequest.addProperty("seed", 7);
        assertEquals("QUEUED", comfyRuns.create(legacyRequest).get("state").getAsString());
        comfyRuns.poll();
        assertEquals("RUNNING", comfyRunMapper.find(legacyRunId).getState(), comfyRunMapper.find(legacyRunId).getMessage());
        var legacyGraph = comfy.submitted.get(comfyRunMapper.find(legacyRunId).getPromptId());
        assertNotNull(legacyGraph);
        var legacyNode5 = legacyGraph.getAsJsonObject("5").getAsJsonObject("inputs");
        assertEquals("creator-ref-" + frontSha + ".png",
                loaderInput(legacyGraph, linkTarget(legacyNode5.get("ref_images.ref_image_0")), "image"));
        assertEquals("creator-ref-" + styleSha + ".png",
                loaderInput(legacyGraph, linkTarget(legacyNode5.get("ref_images.ref_image_1")), "image"));
        assertFalse(legacyNode5.has("ref_images.ref_image_2"));
        assertEquals(0, countClass(legacyGraph, "MiniMaxH3AddGuide"));
        assertEquals(7, comfy.uploadOrder.size());
        comfy.complete(comfyRunMapper.find(legacyRunId).getPromptId(), "legacy-roles.mp4", outputBytes);
        comfyRuns.poll();
        assertEquals("SUCCEEDED", comfyRuns.detail(legacyRunId).get("state").getAsString());
        assertNotNull(candidate(projectId, "batch_old_roles"));
    }

    @Test
    void landscapeClipDeviceOverrideIsFrozenIntoMockComfySubmission() throws Exception {
        String projectId = newProject("h3_landscape_device");
        completeProduction(projectId, SPEAKER, LINE);
        Files.writeString(TEST_COMFY_CONFIG, "{\"h3\":{\"landscapeClipDevice\":\"cpu\"}}", StandardCharsets.UTF_8);
        try {
            String runId = "comfy_" + UUID.randomUUID();
            var request = new JsonObject();
            request.addProperty("id", runId);
            request.addProperty("projectId", projectId);
            request.addProperty("nodeId", "N27");
            request.addProperty("templateId", "local-h3-landscape-v1");
            request.addProperty("prompt", "landscape forest");
            request.addProperty("seed", 42);
            assertEquals("QUEUED", comfyRuns.create(request).get("state").getAsString());
            Files.writeString(TEST_COMFY_CONFIG, "{\"h3\":{\"landscapeClipDevice\":\"cuda\"}}", StandardCharsets.UTF_8);
            comfyRuns.poll();
            assertEquals("RUNNING", comfyRunMapper.find(runId).getState(), comfyRunMapper.find(runId).getMessage());
            var graph = comfy.submitted.get(comfyRunMapper.find(runId).getPromptId());
            assertNotNull(graph);
            var clip = graph.getAsJsonObject("2").getAsJsonObject("inputs");
            assertEquals("cpu", clip.get("device").getAsString());
            assertEquals("qwen3vl_32b_minimax_h3_int8_convrot.safetensors", clip.get("clip_name").getAsString());
            assertEquals(768, graph.getAsJsonObject("5").getAsJsonObject("inputs").get("width").getAsInt());
        } finally {
            Files.writeString(TEST_COMFY_CONFIG, "{}", StandardCharsets.UTF_8);
        }
    }

    // ---------------------------------------------------------------- helpers

    private String assetId(String name) {
        return assetPrefix + name;
    }

    private String newProject(String label) {
        String id = "proj_" + label + "_" + UUID.randomUUID().toString().substring(0, 8);
        var p = new JsonObject();
        p.addProperty("id", id);
        p.addProperty("title", "H3 集成验收 " + label);
        command(id, "CREATE_PROJECT", p);
        return id;
    }

    private void completeProduction(String projectId, String speaker, String line) {
        var state = workspace.load();
        var project = project(state, projectId);
        var nodes = project.getAsJsonObject("nodes");
        String script = """
                {"segments":[{"id":"S01","action":"洞底认师。","transition":"接下一镜。","dialogue":[{"speaker":"%s","text":"%s"}]}],
                 "claims":[],"sourceRefs":["虚构隔离测试"],"estimatedDurationMs":2000}
                """.formatted(speaker, line);
        String spoken = """
                {"spokenScript":"%s：%s","pronunciationGuide":[],"timingEstimate":1,"previewRefs":[]}
                """.formatted(speaker, line);
        String storyboard = """
                {"shots":[{"id":"S01","action":"洞底认师。","framing":"中景","source":"AI 生成","transition":"接下一镜。",
                 "durationMs":3000,"dialogue":[{"line":1,"speaker":"%s","text":"%s"}],"prompt":"洞底认师"}],
                 "assetNeeds":[],"styleGuideRef":"古风青灰","animaticRef":"不适用：测试隔离未预演","hardShotTest":"不适用：测试隔离未试做"}
                """.formatted(speaker, line);
        for (int i = 16; i <= 21; i++) completeNode(nodes, "N" + i, "{\"ok\":true}");
        completeNode(nodes, "N22", script);
        completeNode(nodes, "N23", spoken);
        completeNode(nodes, "N24", storyboard);
        for (String skipped : List.of("N25", "N26")) {
            var node = nodes.getAsJsonObject(skipped);
            node.addProperty("status", "SKIPPED");
            node.addProperty("skipReason", "隔离测试不需要现场或演示");
            node.addProperty("revision", 1);
            node.addProperty("draft", "");
            node.addProperty("output", "");
            node.add("dependencies", new JsonObject());
        }
        // 使用当前作品状态按公开规则计算并写入 G03 指纹，避免绕过审批校验。
        var gate = workspace.catalog().getAsJsonArray("gates").asList().stream()
                .map(JsonElement::getAsJsonObject).filter(g -> "G03".equals(g.get("id").getAsString())).findFirst().orElseThrow();
        var versions = new ArrayList<String>();
        for (var raw : gate.getAsJsonArray("watches")) {
            String key = raw.getAsString();
            var node = nodes.getAsJsonObject(key);
            String extra = node.has("visualInputRevision") && node.get("visualInputRevision").getAsLong() > 0
                    ? "~v" + node.get("visualInputRevision").getAsLong() : "";
            versions.add(key + "@" + node.get("revision").getAsInt() + ":" + node.get("status").getAsString() + extra);
        }
        var platforms = new ArrayList<String>();
        project.getAsJsonArray("platforms").forEach(value -> platforms.add(value.getAsString()));
        String fingerprint = projectId + "|" + String.join(",", platforms) + "|" + String.join("|", versions);
        var approval = new JsonObject();
        approval.addProperty("id", "G03");
        approval.addProperty("gateId", "G03");
        approval.addProperty("scope", "PROJECT");
        approval.addProperty("fingerprint", fingerprint);
        approval.addProperty("decision", "APPROVED");
        approval.addProperty("at", "2026-12-16T00:00:00Z");
        project.getAsJsonObject("approvals").add("G03", approval);
        long version = state.get("version").getAsLong();
        state.addProperty("version", version + 1);
        assertEquals(1, workspaceMapper.updateWorkspace("local", state.toString(), version));
        command(projectId, "SET_VOICE_CAST", json("""
                {"cast":[{"speaker":"%s","roleId":"role_a","name":"青灰音色","version":"1.0.0"}]}
                """.formatted(speaker)));
    }

    private static void completeNode(JsonObject nodes, String id, String text) {
        var node = nodes.getAsJsonObject(id);
        node.addProperty("status", "COMPLETED");
        node.addProperty("draft", text);
        node.addProperty("output", text);
        node.addProperty("revision", 1);
        node.add("dependencies", new JsonObject());
    }

    private String addAsset(String projectId, String assetId, String fileName, String type, byte[] bytes,
                            String source, String expectedScript) throws Exception {
        MediaRecord record = media.save(new MockMultipartFile("file", fileName, type, bytes));
        var asset = new JsonObject();
        asset.addProperty("id", assetId);
        asset.addProperty("name", fileName);
        asset.addProperty("type", type);
        asset.addProperty("size", record.getByteSize());
        asset.addProperty("fileRef", "/api/v1/files/" + record.getId());
        asset.addProperty("sha256", record.getSha256());
        asset.addProperty("projectId", projectId);
        asset.addProperty("source", source);
        if (expectedScript != null) asset.addProperty("expectedScript", expectedScript);
        asset.addProperty("createdAt", "2026-12-16T00:00:00Z");
        var payload = new JsonObject();
        payload.add("asset", asset);
        command(projectId, "ADD_ASSET", payload);
        return record.getSha256();
    }

    private String addMimoAsset(String projectId, String assetId, byte[] wav) throws Exception {
        String sha = addAsset(projectId, assetId, "mimo-line.wav", "audio/wav", wav,
                "MiMo 配音 " + RUN_ID + "/combined.wav", LINE);
        var line = new JsonObject();
        line.addProperty("speaker", SPEAKER);
        line.addProperty("text", LINE);
        line.addProperty("roleId", "role_a");
        line.addProperty("version", "1.0.0");
        line.addProperty("audio", "001.wav");
        line.addProperty("sha256", sha);
        var manifest = new JsonObject();
        manifest.addProperty("id", RUN_ID);
        manifest.addProperty("projectId", projectId);
        manifest.addProperty("status", "done");
        manifest.addProperty("audio", "combined.wav");
        manifest.addProperty("sha256", sha);
        var lines = new JsonArray();
        lines.add(line);
        manifest.add("lines", lines);
        jdbc.update("INSERT INTO creator_dub_run(id,project_id,manifest_json) VALUES(?,?,?)", RUN_ID, projectId, manifest.toString());
        jdbc.update("INSERT INTO creator_dub_audio(run_id,file_name,sha256,content) VALUES(?,?,?,?)", RUN_ID, "001.wav", sha, wav);
        jdbc.update("INSERT INTO creator_dub_audio(run_id,file_name,sha256,content) VALUES(?,?,?,?)", RUN_ID, "combined.wav", sha, wav);
        return sha;
    }

    private void createNeed(String projectId, String id, String title, Long start, Long end) {
        var payload = new JsonObject();
        payload.addProperty("id", id);
        payload.addProperty("title", title);
        payload.addProperty("description", title + "（隔离验收）");
        payload.addProperty("productionNodeId", "N27");
        payload.addProperty("motionIntent", "ACTION");
        if (start != null) payload.addProperty("desiredStartMs", start);
        if (end != null) payload.addProperty("desiredEndMs", end);
        command(projectId, "CREATE_VISUAL_NEED", payload);
    }

    private JsonObject baseBatch(String id, String needId, String kind, String prompt, String model, JsonObject parameters) {
        var payload = new JsonObject();
        payload.addProperty("id", id);
        payload.addProperty("needId", needId);
        payload.addProperty("mediaKind", kind);
        payload.addProperty("prompt", prompt);
        payload.addProperty("externalModel", model);
        payload.add("parameters", parameters.deepCopy());
        payload.addProperty("budgetCents", 0);
        return payload;
    }

    private void createBatch(String projectId, String id, String needId, String kind, String prompt, String model, JsonObject parameters) {
        command(projectId, "CREATE_VISUAL_BATCH", baseBatch(id, needId, kind, prompt, model, parameters));
    }

    private void importCandidate(String projectId, String batchId, String id, String assetId, Long durationMs) {
        var payload = new JsonObject();
        payload.addProperty("id", id);
        payload.addProperty("batchId", batchId);
        payload.addProperty("assetId", assetId);
        payload.addProperty("costCents", 0);
        if (durationMs != null) payload.addProperty("durationMs", durationMs);
        command(projectId, "IMPORT_VISUAL_CANDIDATE", payload);
    }

    private void command(String projectId, String type, JsonObject payload) {
        payload.addProperty("projectId", projectId);
        workspace.execute(new WorkspaceCommand(type, payload, workspace.load().get("version").getAsLong()));
    }

    private BusinessException fails(String projectId, String type, JsonObject payload) {
        payload.addProperty("projectId", projectId);
        return assertThrows(BusinessException.class,
                () -> workspace.execute(new WorkspaceCommand(type, payload, workspace.load().get("version").getAsLong())));
    }

    private JsonObject project(String projectId) {
        return project(workspace.load(), projectId);
    }

    private static JsonObject project(JsonObject state, String projectId) {
        for (var raw : state.getAsJsonArray("projects")) {
            var project = raw.getAsJsonObject();
            if (projectId.equals(project.get("id").getAsString())) return project;
        }
        throw new AssertionError("未找到作品 " + projectId);
    }

    private JsonObject findBatch(String projectId, String batchId) {
        for (var raw : project(projectId).getAsJsonObject("visualWorkbench").getAsJsonArray("batches")) {
            var batch = raw.getAsJsonObject();
            if (batchId.equals(batch.get("id").getAsString())) return batch;
        }
        throw new AssertionError("未找到批次 " + batchId);
    }

    private JsonObject candidate(String projectId, String batchId) {
        for (var raw : project(projectId).getAsJsonObject("visualWorkbench").getAsJsonArray("candidates")) {
            var candidate = raw.getAsJsonObject();
            if (batchId.equals(candidate.get("batchId").getAsString())) return candidate;
        }
        return null;
    }

    private static JsonObject json(String value) {
        return JsonParser.parseString(value).getAsJsonObject();
    }

    private static JsonArray arr(String value) {
        return JsonParser.parseString(value).getAsJsonArray();
    }

    private static List<String> guideChain(JsonObject graph) {
        var chain = new ArrayList<String>();
        JsonArray cursor = new JsonArray();
        cursor.add("5");
        cursor.add(0);
        while (true) {
            String next = null;
            for (var entry : graph.entrySet()) {
                var node = entry.getValue().getAsJsonObject();
                if (!"MiniMaxH3AddGuide".equals(node.get("class_type").getAsString())) continue;
                if (node.getAsJsonObject("inputs").get("positive").equals(cursor)) {
                    next = entry.getKey();
                    break;
                }
            }
            if (next == null) break;
            chain.add(next);
            cursor = new JsonArray();
            cursor.add(next);
            cursor.add(0);
        }
        assertEquals(cursor.toString(), graph.getAsJsonObject("6").getAsJsonObject("inputs").get("conditioning").toString());
        return chain;
    }

    private static int countClass(JsonObject graph, String className) {
        int count = 0;
        for (var entry : graph.entrySet()) {
            if (className.equals(entry.getValue().getAsJsonObject().get("class_type").getAsString())) count++;
        }
        return count;
    }

    private static String className(JsonObject graph, String id) {
        return graph.getAsJsonObject(id).get("class_type").getAsString();
    }

    private static String linkTarget(JsonElement value) {
        return value.getAsJsonArray().get(0).getAsString();
    }

    private static String loaderInput(JsonObject graph, String id, String input) {
        return graph.getAsJsonObject(id).getAsJsonObject("inputs").get(input).getAsString();
    }

    private static void assertUniqueNodeIds(JsonObject graph) {
        for (var entry : graph.entrySet()) {
            for (var linkEntry : entry.getValue().getAsJsonObject().getAsJsonObject("inputs").entrySet()) {
                var value = linkEntry.getValue();
                if (value.isJsonArray() && value.getAsJsonArray().size() == 2
                        && value.getAsJsonArray().get(0).isJsonPrimitive()
                        && value.getAsJsonArray().get(1).isJsonPrimitive()
                        && value.getAsJsonArray().get(1).getAsJsonPrimitive().isNumber()) {
                    assertTrue(graph.has(value.getAsJsonArray().get(0).getAsString()),
                            "悬空连接 " + value + " from " + entry.getKey() + "." + linkEntry.getKey());
                }
            }
        }
    }

    // ---------------------------------------------------------------- 模拟 ComfyUI

    /** 只在本机回环端口模拟 ComfyUI 上传、object_info、prompt、history 与产物下载。 */
    static final class MockComfy {
        final HttpServer server;
        final Map<String, byte[]> uploads = new ConcurrentHashMap<>();
        final List<String> uploadOrder = Collections.synchronizedList(new ArrayList<>());
        final Map<String, JsonObject> submitted = new ConcurrentHashMap<>();
        final Map<String, JsonObject> histories = new ConcurrentHashMap<>();
        final Map<String, byte[]> outputs = new ConcurrentHashMap<>();

        MockComfy() throws IOException {
            server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
            server.createContext("/system_stats", exchange -> respond(exchange, 200, "{}", "application/json"));
            server.createContext("/object_info", exchange -> respond(exchange, 200, objectInfo().toString(), "application/json"));
            server.createContext("/upload/image", this::upload);
            server.createContext("/prompt", this::prompt);
            server.createContext("/history/", this::history);
            server.createContext("/queue", exchange -> respond(exchange, 200, "{\"queue_running\":[],\"queue_pending\":[]}", "application/json"));
            server.createContext("/view", this::view);
            server.setExecutor(Executors.newCachedThreadPool(r -> {
                Thread thread = new Thread(r, "mock-comfyui");
                thread.setDaemon(true);
                return thread;
            }));
            server.start();
        }

        int port() {
            return server.getAddress().getPort();
        }

        void reset() {
            uploads.clear();
            uploadOrder.clear();
            submitted.clear();
            histories.clear();
            outputs.clear();
        }

        void stop() {
            server.stop(0);
        }

        void complete(String promptId, String filename, byte[] bytes) {
            outputs.put(filename, bytes.clone());
            var file = new JsonObject();
            file.addProperty("filename", filename);
            file.addProperty("subfolder", "");
            file.addProperty("type", "output");
            var list = new JsonArray();
            list.add(file);
            var node = new JsonObject();
            node.add("images", list);
            var outputsNode = new JsonObject();
            outputsNode.add("14", node);
            var status = new JsonObject();
            status.addProperty("status_str", "success");
            status.addProperty("completed", true);
            var history = new JsonObject();
            history.add("status", status);
            history.add("outputs", outputsNode);
            histories.put(promptId, history);
        }

        private void upload(HttpExchange exchange) throws IOException {
            try {
                byte[] body = exchange.getRequestBody().readAllBytes();
                String contentType = exchange.getRequestHeaders().getFirst("Content-Type");
                String boundary = boundary(contentType);
                String encoded = new String(body, StandardCharsets.ISO_8859_1);
                String delimiter = "--" + boundary;
                if (encoded.indexOf(delimiter) < 0) throw new IOException("multipart boundary missing");
                Matcher matcher = PNG_SIGNATURE.matcher(encoded);
                if (!matcher.find()) throw new IOException("filename missing");
                String filename = matcher.group(1);
                int partStart = encoded.lastIndexOf(delimiter, matcher.start());
                int headerEnd = encoded.indexOf("\r\n\r\n", partStart);
                int bodyStart = headerEnd + 4;
                int bodyEnd = encoded.indexOf("\r\n" + delimiter, bodyStart);
                if (bodyEnd < 0) throw new IOException("multipart body missing");
                byte[] data = Arrays.copyOfRange(body, bodyStart, bodyEnd);
                uploads.put(filename, data);
                uploadOrder.add(filename);
                var reply = new JsonObject();
                reply.addProperty("name", filename);
                reply.addProperty("subfolder", "");
                reply.addProperty("type", "input");
                respond(exchange, 200, reply.toString(), "application/json");
            } catch (Exception error) {
                respond(exchange, 500, "{\"error\":\"" + error.getMessage() + "\"}", "application/json");
            }
        }

        private void prompt(HttpExchange exchange) throws IOException {
            try {
                var body = JsonParser.parseString(new String(exchange.getRequestBody().readAllBytes(), StandardCharsets.UTF_8)).getAsJsonObject();
                String promptId = body.has("prompt_id") && body.get("prompt_id").isJsonPrimitive()
                        ? body.get("prompt_id").getAsString() : UUID.randomUUID().toString();
                submitted.put(promptId, body.getAsJsonObject("prompt"));
                var reply = new JsonObject();
                reply.addProperty("prompt_id", promptId);
                reply.addProperty("number", 1);
                respond(exchange, 200, reply.toString(), "application/json");
            } catch (Exception error) {
                respond(exchange, 400, "{\"error\":\"" + error.getMessage() + "\"}", "application/json");
            }
        }

        private void history(HttpExchange exchange) throws IOException {
            String path = exchange.getRequestURI().getPath();
            String promptId = path.substring("/history/".length());
            var root = new JsonObject();
            if (histories.containsKey(promptId)) root.add(promptId, histories.get(promptId));
            respond(exchange, 200, root.toString(), "application/json");
        }

        private void view(HttpExchange exchange) throws IOException {
            String filename = query(exchange, "filename");
            byte[] data = filename == null ? null : outputs.get(filename);
            if (data == null) {
                respond(exchange, 404, "not found", "text/plain");
                return;
            }
            exchange.getResponseHeaders().add("Content-Type", "video/mp4");
            exchange.sendResponseHeaders(200, data.length);
            try (var out = exchange.getResponseBody()) {
                out.write(data);
            }
        }

        private static String boundary(String contentType) {
            if (contentType == null) throw new IllegalArgumentException("content-type missing");
            for (String part : contentType.split(";")) {
                String trimmed = part.trim();
                if (trimmed.startsWith("boundary=")) return trimmed.substring("boundary=".length());
            }
            throw new IllegalArgumentException("boundary missing");
        }

        private static String query(HttpExchange exchange, String key) {
            String query = exchange.getRequestURI().getRawQuery();
            if (query == null) return null;
            for (String pair : query.split("&")) {
                int split = pair.indexOf('=');
                if (split < 0) continue;
                if (key.equals(URLDecoder.decode(pair.substring(0, split), StandardCharsets.UTF_8))) {
                    return URLDecoder.decode(pair.substring(split + 1), StandardCharsets.UTF_8);
                }
            }
            return null;
        }

        private static void respond(HttpExchange exchange, int status, String body, String type) throws IOException {
            byte[] bytes = body.getBytes(StandardCharsets.UTF_8);
            exchange.getResponseHeaders().add("Content-Type", type);
            exchange.sendResponseHeaders(status, bytes.length);
            try (var out = exchange.getResponseBody()) {
                out.write(bytes);
            }
        }

        private static JsonObject objectInfo() {
            var info = new JsonObject();
            for (String type : List.of("UNETLoader", "CLIPLoader", "VAELoader", "BasicGuider", "BasicScheduler", "KSamplerSelect",
                    "RandomNoise", "SamplerCustomAdvanced", "VAEDecodeTiled", "VAEDecodeAudio", "CreateVideo", "SaveVideo",
                    "LoadImage", "LoadAudio", "LoadVideo", "GetVideoComponents", "ImageFromBatch", "MiniMaxH3AddGuide")) {
                var spec = new JsonObject();
                spec.add("input", new JsonObject());
                info.add(type, spec);
            }
            var minimax = new JsonObject();
            var input = new JsonObject();
            var optional = new JsonObject();
            for (String key : List.of("ref_images", "ref_videos", "ref_audios")) {
                var array = new JsonArray();
                array.add("COMFY_AUTOGROW_V3");
                array.add(new JsonObject());
                optional.add(key, array);
            }
            input.add("optional", optional);
            minimax.add("input", input);
            info.add("MiniMaxH3ReferenceToVideo", minimax);
            return info;
        }
    }

    // ---------------------------------------------------------------- 动态素材

    private static boolean toolsAvailable() {
        try {
            var ffmpeg = new ProcessBuilder("ffmpeg", "-version").redirectErrorStream(true).redirectOutput(ProcessBuilder.Redirect.DISCARD).start();
            var ffprobe = new ProcessBuilder("ffprobe", "-version").redirectErrorStream(true).redirectOutput(ProcessBuilder.Redirect.DISCARD).start();
            return ffmpeg.waitFor(5, TimeUnit.SECONDS) && ffmpeg.exitValue() == 0
                    && ffprobe.waitFor(5, TimeUnit.SECONDS) && ffprobe.exitValue() == 0;
        } catch (Exception e) {
            return false;
        }
    }

    private static byte[] generateVideo(Path output, int width, int height, double seconds, int fps, boolean withAudio) throws Exception {
        var args = new ArrayList<>(List.of("ffmpeg", "-nostdin", "-v", "error", "-y",
                "-f", "lavfi", "-i", "testsrc2=size=" + width + "x" + height + ":rate=" + fps + ":duration=" + seconds));
        if (withAudio) args.addAll(List.of("-f", "lavfi", "-i", "sine=frequency=880:sample_rate=48000:duration=" + seconds));
        args.addAll(List.of("-vf", "format=yuv420p", "-c:v", "libx264", "-preset", "ultrafast", "-crf", "28"));
        if (withAudio) args.addAll(List.of("-c:a", "aac", "-b:a", "64k", "-shortest"));
        args.add(output.toString());
        var process = new ProcessBuilder(args).redirectErrorStream(true).start();
        String logs = new String(process.getInputStream().readAllBytes(), StandardCharsets.UTF_8);
        assertTrue(process.waitFor(60, TimeUnit.SECONDS), "ffmpeg 生成动态视频超时");
        assertEquals(0, process.exitValue(), logs);
        return Files.readAllBytes(output);
    }

    private static byte[] generateWav(Path output, double seconds, boolean silence) throws Exception {
        var args = List.of("ffmpeg", "-nostdin", "-v", "error", "-y", "-f", "lavfi", "-i",
                silence ? "anullsrc=r=48000:cl=mono" : "sine=frequency=660:sample_rate=48000",
                "-t", String.valueOf(seconds), "-c:a", "pcm_s16le", output.toString());
        var process = new ProcessBuilder(args).redirectErrorStream(true).start();
        String logs = new String(process.getInputStream().readAllBytes(), StandardCharsets.UTF_8);
        assertTrue(process.waitFor(60, TimeUnit.SECONDS), "ffmpeg 生成音频超时");
        assertEquals(0, process.exitValue(), logs);
        return Files.readAllBytes(output);
    }
}
