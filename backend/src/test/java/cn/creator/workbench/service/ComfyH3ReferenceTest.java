package cn.creator.workbench.service;

import cn.creator.workbench.persistence.ComfyRunMapper;
import com.google.gson.*;
import java.io.IOException;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.nio.file.*;
import java.util.*;
import org.junit.jupiter.api.*;
import org.mockito.ArgumentCaptor;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.mock.web.MockMultipartFile;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.ArgumentMatchers.*;
import static org.mockito.Mockito.*;

@SpringBootTest(properties={"spring.datasource.url=jdbc:h2:mem:comfyh3test;MODE=MySQL;DB_CLOSE_DELAY=-1","workbench.comfy.poll-ms=1000000","workbench.files-dir=target/comfy-h3-test-files","workbench.comfy.model-config=target/comfy-h3-test-model.local"})
class ComfyH3ReferenceTest {
    @Autowired ComfyRunService service;
    @Autowired ComfyRunMapper mapper;
    @Autowired ComfyTemplates templates;
    @Autowired JdbcTemplate jdbc;
    @Autowired MediaService media;
    @MockitoBean ComfyClient client;
    @MockitoBean ComfyProcess process;
    @MockitoBean WorkspaceService workspace;
    @MockitoBean MediaQualityService quality;
    @MockitoBean H3MediaProbe probe;
    @MockitoBean MimoTrackVerifier mimoTracks;
    JsonObject state, project, workbench, info;
    String id;

    @BeforeEach void prepare() throws Exception {
        Files.deleteIfExists(Path.of("target/comfy-h3-test-model.local"));
        jdbc.update("DELETE FROM comfy_run");
        id = "comfy_" + UUID.randomUUID();
        project = JsonParser.parseString("""
          {"id":"project_test","title":"test","brief":"brief","template":"AI_STORY","platforms":[],
           "nodes":{"N24":{"revision":1,"status":"COMPLETED"},"N25":{"revision":1,"status":"SKIPPED"},"N26":{"revision":1,"status":"SKIPPED"},"N28":{"revision":0,"status":"NOT_STARTED"},"N27":{"revision":0,"status":"NOT_STARTED"}},"approvals":{"G03":{"decision":"APPROVED"}}}
          """).getAsJsonObject();
        workbench = new JsonObject();
        workbench.addProperty("schemaVersion", 3);
        workbench.addProperty("revision", 1);
        workbench.add("needs", JsonParser.parseString("[{\"id\":\"need_one\",\"productionNodeId\":\"N27\",\"desiredStartMs\":0,\"desiredEndMs\":5000}]").getAsJsonArray());
        workbench.add("batches", new JsonArray());
        workbench.add("candidates", new JsonArray());
        workbench.add("characters", new JsonArray());
        workbench.add("placements", new JsonArray());
        workbench.add("uses", new JsonArray());
        workbench.add("legacyAdoptions", new JsonArray());
        project.add("visualWorkbench", workbench);
        state = new JsonObject();
        state.addProperty("version", 1);
        var projects = new JsonArray(); projects.add(project); state.add("projects", projects);
        state.add("assets", new JsonArray());
        when(workspace.load()).thenReturn(state);
        info = objectInfo();
        when(client.get("/object_info")).thenReturn(info);
        when(client.get("/system_stats")).thenReturn(new JsonObject());
        when(probe.inspectVideo(any(byte[].class), anyString())).thenReturn(new H3MediaProbe.VideoInfo(5.0, 5000, 120, 24.0));
        when(probe.inspectAudio(any(byte[].class), eq("audio/wav"))).thenReturn(new H3MediaProbe.AudioInfo(5.0, 5000));
    }

    @Test void readinessExposesH3ReferenceAndGuideCapabilities() throws Exception {
        var readiness = service.readiness();
        var rows = readiness.getAsJsonArray("templates");
        assertEquals(2, rows.size());
        for (var raw : rows) {
            var item = raw.getAsJsonObject();
            assertEquals(9, item.get("maxImageReferences").getAsInt());
            assertEquals(3, item.get("maxVideoReferences").getAsInt());
            assertEquals(3, item.get("maxAudioReferences").getAsInt());
            assertTrue(item.get("supportsGuides").getAsBoolean());
            assertEquals(24, item.get("fps").getAsInt());
            assertEquals("[124,175,226,277]", item.getAsJsonArray("frameOptions").toString());
        }
    }

    @Test void submitsOrderedImagesVideoAudioAndCharacterSnapshot() throws Exception {
        var img1 = mediaAsset("img1", "a.png", "image/png", "img1", "人工上传");
        var img2 = mediaAsset("img2", "b.jpg", "image/jpeg", "img2", "人工上传");
        var video = mediaAsset("vid1", "c.mp4", "video/mp4", "vid1", "人工上传");
        var voice = mediaAsset("voice", "d.wav", "audio/wav", "voice", "MiMo 配音 0123456789abcdef0123456789abcdef/combined.wav");
        candidate("cand_img1", "IMAGE", img1);
        candidate("cand_img2", "IMAGE", img2);
        candidate("cand_vid", "VIDEO", video);
        addCharacter("char1", "山君", "role", "front", "cand_img1", 2);

        var batch = addBatch("人物 <Picture 1>，风格 <Picture 2>，动作 <Video 1>，声音 <Audio 1>");
        batch.add("references", JsonParser.parseString("""
          [{"candidateId":"cand_img1","role":"CHARACTER","characterId":"char1","view":"front","characterSnapshot":{"id":"char1","name":"山君","description":"role","revision":2},"fileRef":"%s","sha256":"%s"},
           {"candidateId":"cand_img2","role":"STYLE","fileRef":"%s","sha256":"%s"}]
          """.formatted(field(img1, "fileRef"), field(img1, "sha256"), field(img2, "fileRef"), field(img2, "sha256"))).getAsJsonArray());
        batch.add("videoReferences", JsonParser.parseString("""
          [{"candidateId":"cand_vid","fileRef":"%s","sha256":"%s","durationMs":5000}]
          """.formatted(field(video, "fileRef"), field(video, "sha256"))).getAsJsonArray());
        batch.add("audioReferences", JsonParser.parseString("""
          [{"assetId":"voice","fileRef":"%s","sha256":"%s"}]
          """.formatted(field(voice, "fileRef"), field(voice, "sha256"))).getAsJsonArray());

        assertEquals("QUEUED", service.create(request()).get("state").getAsString());
        accepted();
        service.poll();
        assertEquals("RUNNING", mapper.find(id).getState());
        verify(mimoTracks, atLeastOnce()).requireCurrent(project, voice, field(voice, "sha256"));

        var graph = submittedGraph();
        var inputs = graph.getAsJsonObject("5").getAsJsonObject("inputs");
        assertFalse(inputs.has("ref_video_audios"));
        var image0 = linkTarget(inputs.get("ref_images.ref_image_0"));
        var image1 = linkTarget(inputs.get("ref_images.ref_image_1"));
        var videoSplit = linkTarget(inputs.get("ref_videos.ref_video_0"));
        var audio0 = linkTarget(inputs.get("ref_audios.ref_audio_0"));
        assertEquals("LoadImage", className(graph, image0));
        assertEquals("creator-ref-" + field(img1, "sha256") + ".png", loaderInput(graph, image0, "image"));
        assertEquals("LoadImage", className(graph, image1));
        assertEquals("creator-ref-" + field(img2, "sha256") + ".jpg", loaderInput(graph, image1, "image"));
        assertEquals("GetVideoComponents", className(graph, videoSplit));
        var videoLoader = linkTarget(graph.getAsJsonObject(videoSplit).getAsJsonObject("inputs").get("video"));
        assertEquals("LoadVideo", className(graph, videoLoader));
        assertEquals("creator-ref-" + field(video, "sha256") + ".mp4", loaderInput(graph, videoLoader, "file"));
        assertEquals("LoadAudio", className(graph, audio0));
        assertEquals("creator-ref-" + field(voice, "sha256") + ".wav", loaderInput(graph, audio0, "audio"));
        assertUniqueNodeIds(graph);
        verify(client, times(3)).uploadReference(argThat(name -> name.endsWith(".png") || name.endsWith(".mp4") || name.endsWith(".wav")), any());
    }

    @Test void chainsGuidesInOrderAndCropsRealTailFrames() throws Exception {
        var img = mediaAsset("gimg", "g.png", "image/png", "gimg", "人工上传");
        var video = mediaAsset("gvid", "g.mp4", "video/mp4", "gvid", "人工上传");
        var voice = mediaAsset("gvoice", "g.wav", "audio/wav", "gvoice", "MiMo 配音 0123456789abcdef0123456789abcdef/combined.wav");
        candidate("cand_gimg", "IMAGE", img);
        candidate("cand_gvid", "VIDEO", video);
        when(probe.inspectVideo(any(byte[].class), eq("video/mp4"))).thenReturn(new H3MediaProbe.VideoInfo(5.0, 5000, 120, 24.0));
        when(probe.inspectAudio(any(byte[].class), eq("audio/wav"))).thenReturn(new H3MediaProbe.AudioInfo(3.0, 3000));
        var batch = addBatch("保持角色一致并自然运动");
        batch.add("guides", JsonParser.parseString("""
          [{"kind":"IMAGE","candidateId":"cand_gimg","frameIndex":0},
           {"kind":"TAIL","candidateId":"cand_gvid","frameIndex":10,"clipFrames":22},
           {"kind":"AUDIO","assetId":"gvoice","frameIndex":24},
           {"kind":"IMAGE","candidateId":"cand_gimg","frameIndex":100}]
          """).getAsJsonArray());
        assertEquals("QUEUED", service.create(request()).get("state").getAsString());
        accepted();
        service.poll();
        assertEquals("RUNNING", mapper.find(id).getState());
        var graph = submittedGraph();
        assertEquals(4, countClass(graph, "MiniMaxH3AddGuide"));
        var chain = new ArrayList<String>();
        JsonArray cursor = link("5", 0);
        while (true) {
            String next = null;
            for (var entry : graph.entrySet()) {
                var node = entry.getValue().getAsJsonObject();
                if (!"MiniMaxH3AddGuide".equals(node.get("class_type").getAsString())) continue;
                var positive = node.getAsJsonObject("inputs").get("positive");
                if (linkEquals(positive, cursor)) { next = entry.getKey(); break; }
            }
            if (next == null) break;
            chain.add(next);
            cursor = link(next, 0);
        }
        assertEquals(4, chain.size());
        assertEquals(cursor.toString(), graph.getAsJsonObject("6").getAsJsonObject("inputs").get("conditioning").toString());
        int[] expectedFrames = {0, 10, 24, 100};
        for (int i = 0; i < chain.size(); i++) {
            var guide = graph.getAsJsonObject(chain.get(i)).getAsJsonObject("inputs");
            assertEquals(expectedFrames[i], guide.get("frame_idx").getAsInt());
            assertEquals("5", linkTarget(guide.get("latent")));
            assertEquals("[\"5\",1]", guide.get("latent").toString());
        }
        var first = graph.getAsJsonObject(chain.get(0)).getAsJsonObject("inputs");
        assertEquals("3", linkTarget(first.get("vae")));
        assertEquals("LoadImage", className(graph, linkTarget(first.get("image"))));
        var tail = graph.getAsJsonObject(chain.get(1)).getAsJsonObject("inputs");
        var sliceId = linkTarget(tail.get("image"));
        assertEquals("ImageFromBatch", className(graph, sliceId));
        var slice = graph.getAsJsonObject(sliceId).getAsJsonObject("inputs");
        assertEquals(-22, slice.get("batch_index").getAsInt());
        assertEquals(22, slice.get("length").getAsInt());
        var splitId = linkTarget(slice.get("image"));
        assertEquals("GetVideoComponents", className(graph, splitId));
        var videoLoader = linkTarget(graph.getAsJsonObject(splitId).getAsJsonObject("inputs").get("video"));
        assertEquals("LoadVideo", className(graph, videoLoader));
        var audioGuide = graph.getAsJsonObject(chain.get(2)).getAsJsonObject("inputs");
        assertEquals("4", linkTarget(audioGuide.get("audio_vae")));
        assertEquals("LoadAudio", className(graph, linkTarget(audioGuide.get("audio"))));
        var fourth = graph.getAsJsonObject(chain.get(3)).getAsJsonObject("inputs");
        assertEquals("LoadImage", className(graph, linkTarget(fourth.get("image"))));
        assertUniqueNodeIds(graph);
        verify(client, times(3)).uploadReference(anyString(), any());
        verify(mimoTracks, atLeastOnce()).requireCurrent(project, voice, field(voice, "sha256"));
    }

    @Test void rejectsBadTagsLimitsTimingAndCharacterStale() throws Exception {
        var img = mediaAsset("img", "a.png", "image/png", "img", "人工上传");
        var video = mediaAsset("vid", "a.mp4", "video/mp4", "vid", "人工上传");
        candidate("cand_img", "IMAGE", img);
        candidate("cand_vid", "VIDEO", video);
        addCharacter("char1", "山君", "role", "front", "cand_img", 2);

        var batch = addBatch("没有标签");
        batch.add("references", JsonParser.parseString("""
          [{"candidateId":"cand_img","role":"CHARACTER","fileRef":"%s","sha256":"%s"}]
          """.formatted(field(img, "fileRef"), field(img, "sha256"))).getAsJsonArray());
        assertEquals(400, assertThrows(BusinessException.class, () -> service.create(request())).getStatus());

        batch.addProperty("prompt", "看 <Picture 1>");
        batch.add("references", new JsonArray()); batch.add("references", JsonParser.parseString("""
          [{"candidateId":"cand_img","role":"STYLE","fileRef":"%s","sha256":"%s"}]
          """.formatted(field(img, "fileRef"), field(img, "sha256"))).getAsJsonArray());
        batch.add("videoReferences", JsonParser.parseString("""
          [{"candidateId":"cand_vid","fileRef":"%s","sha256":"%s"}]
          """.formatted(field(video, "fileRef"), field(video, "sha256"))).getAsJsonArray());
        when(probe.inspectVideo(any(byte[].class), eq("video/mp4"))).thenReturn(new H3MediaProbe.VideoInfo(5.0, 5000, 120, 30.0));
        assertEquals(400, assertThrows(BusinessException.class, () -> service.create(request())).getStatus());
        when(probe.inspectVideo(any(byte[].class), eq("video/mp4"))).thenReturn(new H3MediaProbe.VideoInfo(1.5, 1500, 36, 24.0));
        assertEquals(400, assertThrows(BusinessException.class, () -> service.create(request())).getStatus());
        when(probe.inspectVideo(any(byte[].class), eq("video/mp4"))).thenReturn(new H3MediaProbe.VideoInfo(5.0, 5000, 120, 24.0));

        batch.add("videoReferences", new JsonArray());
        batch.addProperty("prompt", "角色 <Picture 1>");
        batch.add("references", JsonParser.parseString("""
          [{"candidateId":"cand_img","role":"CHARACTER","characterId":"char1","view":"front","characterSnapshot":{"id":"char1","name":"山君","description":"role","revision":1},"fileRef":"%s","sha256":"%s"}]
          """.formatted(field(img, "fileRef"), field(img, "sha256"))).getAsJsonArray());
        assertEquals(409, assertThrows(BusinessException.class, () -> service.create(request())).getStatus());

        batch.add("references", new JsonArray());
        batch.addProperty("prompt", "无参考");
        batch.add("guides", JsonParser.parseString("""
          [{"kind":"TAIL","candidateId":"cand_vid","frameIndex":100,"clipFrames":39}]
          """).getAsJsonArray());
        assertEquals(400, assertThrows(BusinessException.class, () -> service.create(request())).getStatus());
        batch.add("guides", JsonParser.parseString("""
          [{"kind":"IMAGE","candidateId":"cand_img","frameIndex":0},{"kind":"TAIL","candidateId":"cand_vid","frameIndex":0,"clipFrames":5}]
          """).getAsJsonArray());
        assertEquals(400, assertThrows(BusinessException.class, () -> service.create(request())).getStatus());
        batch.add("guides", JsonParser.parseString("""
          [{"kind":"IMAGE","candidateId":"cand_img","frameIndex":0},{"kind":"IMAGE","candidateId":"cand_img","frameIndex":0}]
          """).getAsJsonArray());
        assertEquals(400, assertThrows(BusinessException.class, () -> service.create(request())).getStatus());
        batch.add("guides", JsonParser.parseString("""
          [{"kind":"TAIL","candidateId":"cand_vid","frameIndex":0,"clipFrames":40}]
          """).getAsJsonArray());
        assertEquals(400, assertThrows(BusinessException.class, () -> service.create(request())).getStatus());
    }

    @Test void queuedRunsFailOnRejectedCandidateChangedCharacterAndStaleMimo() throws Exception {
        var img = mediaAsset("img", "a.png", "image/png", "img", "人工上传");
        var voice = mediaAsset("voice", "a.wav", "audio/wav", "voice", "MiMo 配音 0123456789abcdef0123456789abcdef/combined.wav");
        var cand = candidate("cand_img", "IMAGE", img);
        addCharacter("char1", "山君", "role", "front", "cand_img", 2);
        var batch = addBatch("角色 <Picture 1> 和声音 <Audio 1>");
        batch.add("references", JsonParser.parseString("""
          [{"candidateId":"cand_img","role":"CHARACTER","characterId":"char1","view":"front","characterSnapshot":{"id":"char1","name":"山君","description":"role","revision":2},"fileRef":"%s","sha256":"%s"}]
          """.formatted(field(img, "fileRef"), field(img, "sha256"))).getAsJsonArray());
        batch.add("audioReferences", JsonParser.parseString("""
          [{"assetId":"voice","fileRef":"%s","sha256":"%s"}]
          """.formatted(field(voice, "fileRef"), field(voice, "sha256"))).getAsJsonArray());
        service.create(request());
        cand.addProperty("status", "REJECTED");
        service.poll();
        assertEquals("FAILED", mapper.find(id).getState());
        verify(client, never()).uploadReference(anyString(), any());
        verify(client, never()).submit(any());

        id = "comfy_" + UUID.randomUUID();
        cand.addProperty("status", "PENDING");
        service.create(request());
        workbench.getAsJsonArray("characters").get(0).getAsJsonObject().addProperty("revision", 3);
        service.poll();
        assertEquals("FAILED", mapper.find(id).getState());
        verify(client, never()).submit(any());

        id = "comfy_" + UUID.randomUUID();
        workbench.getAsJsonArray("characters").get(0).getAsJsonObject().addProperty("revision", 2);
        batch.add("references", new JsonArray());
        batch.add("audioReferences", new JsonArray());
        batch.addProperty("prompt", "只使用引导");
        batch.add("guides", JsonParser.parseString("""
          [{"kind":"AUDIO","assetId":"voice","frameIndex":0}]
          """).getAsJsonArray());
        service.create(request());
        doThrow(new BusinessException(409, "配音已变化")).when(mimoTracks).requireCurrent(any(), any(), any());
        service.poll();
        assertEquals("FAILED", mapper.find(id).getState());
        verify(client, never()).submit(any());
    }

    @Test void checksAudioGuideRealDurationTargetBoundsAndOverlap() throws Exception {
        var voice = mediaAsset("voice", "a.wav", "audio/wav", "voice", "MiMo 配音 0123456789abcdef0123456789abcdef/combined.wav");
        var batch = addBatch("无标签音频引导");
        batch.add("guides", JsonParser.parseString("""
          [{"kind":"AUDIO","assetId":"voice","frameIndex":0}]
          """).getAsJsonArray());
        when(probe.inspectAudio(any(byte[].class), eq("audio/wav"))).thenReturn(new H3MediaProbe.AudioInfo(5.1, 5100));
        assertEquals(400, assertThrows(BusinessException.class, () -> service.create(request())).getStatus());
        when(probe.inspectAudio(any(byte[].class), eq("audio/wav"))).thenReturn(new H3MediaProbe.AudioInfo(5.2, 5200));
        assertEquals(400, assertThrows(BusinessException.class, () -> service.create(request())).getStatus());
        when(probe.inspectAudio(any(byte[].class), eq("audio/wav"))).thenReturn(new H3MediaProbe.AudioInfo(2.0, 2000));
        batch.add("guides", JsonParser.parseString("""
          [{"kind":"AUDIO","assetId":"voice","frameIndex":0},{"kind":"AUDIO","assetId":"voice","frameIndex":24}]
          """).getAsJsonArray());
        assertEquals(400, assertThrows(BusinessException.class, () -> service.create(request())).getStatus());
        when(probe.inspectAudio(any(byte[].class), eq("audio/wav"))).thenReturn(new H3MediaProbe.AudioInfo(5.0, 5000));
        batch.add("guides", JsonParser.parseString("""
          [{"kind":"AUDIO","assetId":"voice","frameIndex":0}]
          """).getAsJsonArray());
        assertEquals("QUEUED", service.create(request()).get("state").getAsString());
    }

    @Test void missingGuideNodeFailsBeforeUpload() throws Exception {
        var img = mediaAsset("img", "a.png", "image/png", "img", "人工上传");
        candidate("cand_img", "IMAGE", img);
        var batch = addBatch("无标签引导");
        batch.add("guides", JsonParser.parseString("""
          [{"kind":"IMAGE","candidateId":"cand_img","frameIndex":0}]
          """).getAsJsonArray());
        info.remove("MiniMaxH3AddGuide");
        service.create(request());
        service.poll();
        assertEquals("FAILED", mapper.find(id).getState());
        verify(client, never()).uploadReference(anyString(), any());
        verify(client, never()).submit(any());
    }

    @Test void sceneAndCameraRolesBindInOrderAndRejectTamperedRolesOrDuplicateCamera() throws Exception {
        var scene = mediaAsset("scene", "scene.png", "image/png", "scene", "人工上传");
        var camera = mediaAsset("camera", "camera.png", "image/png", "camera", "人工上传");
        var front = mediaAsset("front", "front.png", "image/png", "front", "人工上传");
        var style = mediaAsset("style", "style.png", "image/png", "style", "人工上传");
        var general = mediaAsset("general", "general.png", "image/png", "general", "人工上传");
        candidate("cand_scene", "IMAGE", scene);
        candidate("cand_camera", "IMAGE", camera);
        candidate("cand_front", "IMAGE", front);
        candidate("cand_style", "IMAGE", style);
        candidate("cand_general", "IMAGE", general);
        addCharacter("char1", "山君", "role", "front", "cand_front", 2);
        var batch = addBatch("场景 <Picture 1> 人物 <Picture 2> 机位 <Picture 3> 风格 <Picture 4> 一般 <Picture 5>");
        batch.add("references", JsonParser.parseString("""
          [{"candidateId":"cand_scene","role":"SCENE","fileRef":"%s","sha256":"%s"},
           {"candidateId":"cand_front","role":"CHARACTER","characterId":"char1","view":"front","characterSnapshot":{"id":"char1","name":"山君","description":"role","revision":2},"fileRef":"%s","sha256":"%s"},
           {"candidateId":"cand_camera","role":"CAMERA","fileRef":"%s","sha256":"%s"},
           {"candidateId":"cand_style","role":"STYLE","fileRef":"%s","sha256":"%s"},
           {"candidateId":"cand_general","role":"GENERAL","fileRef":"%s","sha256":"%s"}]
          """.formatted(field(scene, "fileRef"), field(scene, "sha256"), field(front, "fileRef"), field(front, "sha256"),
                field(camera, "fileRef"), field(camera, "sha256"), field(style, "fileRef"), field(style, "sha256"),
                field(general, "fileRef"), field(general, "sha256"))).getAsJsonArray());
        var original = batch.getAsJsonArray("references").deepCopy();

        batch.getAsJsonArray("references").get(0).getAsJsonObject().addProperty("role", "BACKGROUND");
        assertEquals(400, assertThrows(BusinessException.class, () -> service.create(request())).getStatus());
        batch.add("references", original.deepCopy());
        batch.getAsJsonArray("references").get(0).getAsJsonObject().addProperty("role", "CAMERA");
        assertEquals(400, assertThrows(BusinessException.class, () -> service.create(request())).getStatus());
        batch.add("references", original.deepCopy());
        batch.getAsJsonArray("references").get(0).getAsJsonObject().addProperty("characterId", "char1");
        batch.getAsJsonArray("references").get(0).getAsJsonObject().addProperty("view", "front");
        assertEquals(400, assertThrows(BusinessException.class, () -> service.create(request())).getStatus());
        batch.add("references", original.deepCopy());
        batch.getAsJsonArray("references").get(2).getAsJsonObject().add("characterSnapshot", JsonParser.parseString("{\"id\":\"char1\",\"name\":\"山君\",\"description\":\"role\",\"revision\":2}"));
        assertEquals(400, assertThrows(BusinessException.class, () -> service.create(request())).getStatus());
        batch.add("references", original.deepCopy());

        id = "comfy_" + UUID.randomUUID();
        assertEquals("QUEUED", service.create(request()).get("state").getAsString());
        var replayed = service.create(request());
        assertEquals(id, replayed.get("id").getAsString());
        assertEquals("QUEUED", replayed.get("state").getAsString());
        assertEquals(mapper.find(id).getPromptId(), replayed.get("promptId").getAsString());
        assertEquals(1, mapper.byProject("project_test").size());

        var payload = JsonParser.parseString(mapper.find(id).getPayload()).getAsJsonObject();
        var refs = payload.getAsJsonArray("references");
        assertEquals(5, refs.size());
        String[] roles = {"SCENE", "CHARACTER", "CAMERA", "STYLE", "GENERAL"};
        for (int i = 0; i < roles.length; i++) {
            var ref = refs.get(i).getAsJsonObject();
            assertEquals(roles[i], ref.get("role").getAsString());
            assertEquals(i, ref.get("slot").getAsInt());
            assertEquals("<Picture " + (i + 1) + ">", ref.getAsJsonObject("binding").get("tag").getAsString());
            assertEquals("ref_images.ref_image_" + i, ref.getAsJsonObject("binding").get("inputName").getAsString());
            if (i == 1) {
                assertEquals("char1", ref.get("characterId").getAsString());
                assertEquals("front", ref.get("view").getAsString());
                assertEquals("山君", ref.getAsJsonObject("characterSnapshot").get("name").getAsString());
            } else {
                assertFalse(ref.has("characterId"));
                assertFalse(ref.has("view"));
                assertFalse(ref.has("characterSnapshot"));
            }
        }
        assertDoesNotThrow(() -> H3ReferenceBuilder.revalidate(state, project, payload.deepCopy(), media, mimoTracks));

        var badRole = payload.deepCopy();
        badRole.getAsJsonArray("references").get(0).getAsJsonObject().addProperty("role", "BACKGROUND");
        assertEquals(409, assertThrows(BusinessException.class,
                () -> H3ReferenceBuilder.revalidate(state, project, badRole, media, mimoTracks)).getStatus());
        var duplicateCamera = payload.deepCopy();
        duplicateCamera.getAsJsonArray("references").get(0).getAsJsonObject().addProperty("role", "CAMERA");
        assertEquals(409, assertThrows(BusinessException.class,
                () -> H3ReferenceBuilder.revalidate(state, project, duplicateCamera, media, mimoTracks)).getStatus());
        var sceneWithCharacter = payload.deepCopy();
        sceneWithCharacter.getAsJsonArray("references").get(0).getAsJsonObject().addProperty("characterId", "char1");
        sceneWithCharacter.getAsJsonArray("references").get(0).getAsJsonObject().addProperty("view", "front");
        assertEquals(409, assertThrows(BusinessException.class,
                () -> H3ReferenceBuilder.revalidate(state, project, sceneWithCharacter, media, mimoTracks)).getStatus());
        var cameraWithSnapshot = payload.deepCopy();
        cameraWithSnapshot.getAsJsonArray("references").get(2).getAsJsonObject().add("characterSnapshot",
                JsonParser.parseString("{\"id\":\"char1\",\"name\":\"山君\",\"description\":\"role\",\"revision\":2}"));
        assertEquals(409, assertThrows(BusinessException.class,
                () -> H3ReferenceBuilder.revalidate(state, project, cameraWithSnapshot, media, mimoTracks)).getStatus());
        var sceneWithoutView = payload.deepCopy();
        sceneWithoutView.getAsJsonArray("references").get(0).getAsJsonObject().addProperty("characterId", "char1");
        assertEquals(409, assertThrows(BusinessException.class,
                () -> H3ReferenceBuilder.revalidate(state, project, sceneWithoutView, media, mimoTracks)).getStatus());
        var missingRole = payload.deepCopy();
        missingRole.getAsJsonArray("references").get(0).getAsJsonObject().remove("role");
        assertEquals(409, assertThrows(BusinessException.class,
                () -> H3ReferenceBuilder.revalidate(state, project, missingRole, media, mimoTracks)).getStatus());

        accepted();
        service.poll();
        assertEquals("RUNNING", mapper.find(id).getState());
        var replayedAfterSubmit = service.create(request());
        assertEquals("RUNNING", replayedAfterSubmit.get("state").getAsString());
        var graph = submittedGraph();
        var inputs = graph.getAsJsonObject("5").getAsJsonObject("inputs");
        String[] expectedSha = {field(scene, "sha256"), field(front, "sha256"), field(camera, "sha256"), field(style, "sha256"), field(general, "sha256")};
        for (int i = 0; i < expectedSha.length; i++) {
            String loader = linkTarget(inputs.get("ref_images.ref_image_" + i));
            assertEquals("LoadImage", className(graph, loader));
            assertEquals("creator-ref-" + expectedSha[i] + ".png", loaderInput(graph, loader, "image"));
        }
        assertFalse(inputs.has("ref_images.ref_image_5"));
        assertUniqueNodeIds(graph);
        verify(client, times(5)).uploadReference(anyString(), any());
        verify(client, times(1)).submit(any());
    }

    @Test void legacyBatchWithoutExtensionsStillSubmits() throws Exception {
        var batch = addBatch("legacy forest prompt");
        batch.remove("references");
        batch.remove("videoReferences");
        batch.remove("audioReferences");
        batch.remove("guides");
        service.create(request());
        accepted();
        service.poll();
        assertEquals("RUNNING", mapper.find(id).getState());
        var graph = submittedGraph();
        assertEquals("legacy forest prompt", graph.getAsJsonObject("5").getAsJsonObject("inputs").get("prompt").getAsString());
    }

    private JsonObject request() {
        var request = new JsonObject();
        request.addProperty("id", id);
        request.addProperty("projectId", "project_test");
        request.addProperty("nodeId", "N27");
        request.addProperty("templateId", "local-h3-video-v1");
        request.addProperty("batchId", "batch_one");
        request.addProperty("seed", 42);
        return request;
    }

    private void accepted() throws Exception {
        @SuppressWarnings("unchecked")
        HttpResponse<String> response = mock(HttpResponse.class);
        when(response.statusCode()).thenReturn(200);
        when(response.body()).thenAnswer(a -> "{\"prompt_id\":\"" + mapper.find(id).getPromptId() + "\"}");
        when(client.submit(any())).thenReturn(response);
    }

    private JsonObject submittedGraph() throws Exception {
        var captor = ArgumentCaptor.forClass(JsonObject.class);
        verify(client).submit(captor.capture());
        return captor.getValue().getAsJsonObject("prompt");
    }

    private JsonObject addBatch(String prompt) {
        var batch = new JsonObject();
        batch.addProperty("id", "batch_one");
        batch.addProperty("needId", "need_one");
        batch.addProperty("mediaKind", "VIDEO");
        batch.addProperty("prompt", prompt);
        var parameters = new JsonObject();
        parameters.addProperty("localComfyTemplateId", "local-h3-video-v1");
        batch.add("parameters", parameters);
        batch.addProperty("budgetCents", 0);
        batch.add("references", new JsonArray());
        batch.add("videoReferences", new JsonArray());
        batch.add("audioReferences", new JsonArray());
        batch.add("guides", new JsonArray());
        workbench.getAsJsonArray("batches").add(batch);
        return batch;
    }

    private JsonObject mediaAsset(String key, String name, String type, String bytesText, String source) throws IOException {
        var record = media.save(new MockMultipartFile("file", name, type, bytesText.getBytes(StandardCharsets.UTF_8)));
        var asset = new JsonObject();
        asset.addProperty("id", key);
        asset.addProperty("projectId", "project_test");
        asset.addProperty("name", name);
        asset.addProperty("type", type);
        asset.addProperty("size", record.getByteSize());
        asset.addProperty("source", source);
        asset.addProperty("fileRef", "/api/v1/files/" + record.getId());
        asset.addProperty("sha256", record.getSha256());
        state.getAsJsonArray("assets").add(asset);
        return asset;
    }

    private JsonObject candidate(String candidateId, String mediaKind, JsonObject asset) {
        var candidate = new JsonObject();
        candidate.addProperty("id", candidateId);
        candidate.addProperty("projectId", "project_test");
        candidate.addProperty("assetId", asset.get("id").getAsString());
        candidate.addProperty("mediaKind", mediaKind);
        candidate.addProperty("fileRef", asset.get("fileRef").getAsString());
        candidate.addProperty("sha256", asset.get("sha256").getAsString());
        candidate.addProperty("status", "PENDING");
        workbench.getAsJsonArray("candidates").add(candidate);
        return candidate;
    }

    private void addCharacter(String idValue, String name, String description, String view, String candidateId, long revision) {
        var character = new JsonObject();
        character.addProperty("id", idValue);
        character.addProperty("name", name);
        character.addProperty("description", description);
        character.addProperty("revision", revision);
        var views = new JsonObject();
        views.addProperty(view, candidateId);
        character.add("views", views);
        workbench.getAsJsonArray("characters").add(character);
    }

    private static String field(JsonObject object, String key) {
        return object.get(key).getAsString();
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

    private static JsonArray link(String nodeId, int output) {
        var link = new JsonArray();
        link.add(nodeId);
        link.add(output);
        return link;
    }

    private static String linkTarget(JsonElement value) {
        return value.getAsJsonArray().get(0).getAsString();
    }

    private static boolean linkEquals(JsonElement value, JsonArray expected) {
        return value != null && value.equals(expected);
    }

    private static String className(JsonObject graph, String id) {
        return graph.getAsJsonObject(id).get("class_type").getAsString();
    }

    private static String loaderInput(JsonObject graph, String id, String input) {
        return graph.getAsJsonObject(id).getAsJsonObject("inputs").get(input).getAsString();
    }

    private static int countClass(JsonObject graph, String className) {
        int count = 0;
        for (var entry : graph.entrySet()) if (className.equals(entry.getValue().getAsJsonObject().get("class_type").getAsString())) count++;
        return count;
    }

    private static void assertUniqueNodeIds(JsonObject graph) {
        var ids = new HashSet<String>();
        for (var entry : graph.entrySet()) {
            assertTrue(ids.add(entry.getKey()), "duplicate node id " + entry.getKey());
            for (var linkEntry : entry.getValue().getAsJsonObject().getAsJsonObject("inputs").entrySet()) {
                var value = linkEntry.getValue();
                if (value.isJsonArray() && value.getAsJsonArray().size() == 2
                        && value.getAsJsonArray().get(0).isJsonPrimitive() && value.getAsJsonArray().get(1).isJsonPrimitive()
                        && value.getAsJsonArray().get(1).getAsJsonPrimitive().isNumber()) {
                    assertTrue(graph.has(value.getAsJsonArray().get(0).getAsString()),
                            "dangling link " + value + " from " + entry.getKey() + "." + linkEntry.getKey());
                }
            }
        }
    }
}
