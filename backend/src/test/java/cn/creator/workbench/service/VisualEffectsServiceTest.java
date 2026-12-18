package cn.creator.workbench.service;

import cn.creator.workbench.api.WorkspaceCommand;
import cn.creator.workbench.persistence.WorkspaceMapper;
import com.google.gson.*;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.mock.web.MockMultipartFile;
import org.springframework.test.context.bean.override.mockito.MockitoBean;

import java.io.IOException;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;

import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.ArgumentMatchers.*;
import static org.mockito.Mockito.*;

@SuppressWarnings({"unchecked", "rawtypes"})
@SpringBootTest(properties = {
        "spring.datasource.url=jdbc:h2:mem:visualeffectstest;MODE=MySQL;DB_CLOSE_DELAY=-1",
        "workbench.visual-effects.poll-ms=1000000",
        "workbench.visual-effects.model-config=target/vfx-test-model.local",
        "workbench.visual-effects.config-dir=config",
        "workbench.files-dir=target/vfx-test-files"
})
class VisualEffectsServiceTest {
    @Autowired VisualEffectsService service;
    @Autowired WorkspaceService workspace;
    @Autowired WorkspaceMapper workspaceMapper;
    @Autowired MediaService media;
    @Autowired JdbcTemplate jdbc;
    @MockitoBean ComfyClient client;
    @MockitoBean VisualEffectsComfy comfy;
    @MockitoBean VisualEffectsProbe probe;

    private final Path modelConfig = Path.of("target/vfx-test-model.local");

    @BeforeEach void prepare() throws Exception {
        Files.createDirectories(modelConfig.getParent());
        Files.writeString(modelConfig, """
            {"visualEffects":{"enabled":true,
             "fluxKlein":{"enabled":true,"unetName":"flux-klein.safetensors","clipName":"qwen3.safetensors","vaeName":"flux2-vae.safetensors","steps":20,"guidance":5.0},
             "sam3":{"enabled":true,"checkpointName":"sam3.safetensors","detectionThreshold":0.5,"refineIterations":2,"maxObjects":4,"detectInterval":1},
             "h3FunControl":{"enabled":true,"modelPatchName":"h3-fun.safetensors","unetName":"h3-unet.safetensors","clipName":"h3-clip.safetensors","videoVaeName":"h3-video-vae.safetensors","audioVaeName":"h3-audio-vae.safetensors","strength":1.0,"steps":12}}}
            """, StandardCharsets.UTF_8);
        jdbc.update("DELETE FROM workspace_document");
        when(client.get("/system_stats")).thenReturn(new JsonObject());
        when(client.get("/object_info")).thenReturn(new JsonObject());
        when(client.get("/queue")).thenReturn(JsonParser.parseString("{\"queue_running\":[],\"queue_pending\":[]}").getAsJsonObject());
        when(comfy.validate(any(), any(), any())).thenReturn(new VisualEffectsComfy.Validation(List.of(), List.of(), List.of()));
        when(comfy.validatePreUpload(any(), any(), any())).thenReturn(new VisualEffectsComfy.Validation(List.of(), List.of(), List.of()));
        doNothing().when(client).uploadReference(anyString(), any(byte[].class));
    }

    JsonObject json(String value) { return JsonParser.parseString(value).getAsJsonObject(); }

    JsonObject command(String projectId, String type, JsonObject data) {
        data.addProperty("projectId", projectId);
        return workspace.execute(new WorkspaceCommand(type, data, workspace.load().get("version").getAsLong()));
    }

    String prepareProject() {
        String projectId = "project_" + UUID.randomUUID();
        command(projectId, "CREATE_PROJECT", json("{\"id\":\"" + projectId + "\",\"title\":\"视觉特效隔离验收\"}"));
        command(projectId, "CREATE_VISUAL_NEED", json("{\"id\":\"n\",\"title\":\"视觉特效\",\"productionNodeId\":\"N27\"}"));
        command(projectId, "CREATE_VISUAL_BATCH", json("{\"id\":\"imgbatch\",\"needId\":\"n\",\"mediaKind\":\"IMAGE\",\"prompt\":\"角色定妆\",\"externalModel\":\"本机视觉特效\",\"parameters\":{},\"budgetCents\":0}"));
        command(projectId, "CREATE_VISUAL_BATCH", json("{\"id\":\"vidbatch\",\"needId\":\"n\",\"mediaKind\":\"VIDEO\",\"prompt\":\"局部重绘\",\"externalModel\":\"本机视觉特效\",\"parameters\":{},\"budgetCents\":0}"));
        var state = workspace.load();
        var project = state.getAsJsonArray("projects").asList().stream().map(JsonElement::getAsJsonObject)
                .filter(p -> projectId.equals(p.get("id").getAsString())).findFirst().orElseThrow();
        project.getAsJsonObject("nodes").entrySet().forEach(e -> {
            var n = e.getValue().getAsJsonObject();
            n.addProperty("status", "COMPLETED");
            n.addProperty("revision", 1);
            n.addProperty("draft", "已确认测试材料");
            n.addProperty("output", "已确认测试材料");
        });
        setScriptNode(project, "N22", """
            {"segments":[{"id":"S1","action":"人物转头看向窗外","transition":"开场","dialogue":[]}],"noDialogueReason":"动作独立叙事","sourceRefs":["原创"],"claims":[],"estimatedDurationMs":1000}
            """);
        setScriptNode(project, "N23", """
            {"spokenScript":"","noDialogueReason":"动作独立叙事","pronunciationGuide":[],"timingEstimate":1,"previewRefs":[]}
            """);
        setScriptNode(project, "N24", """
            {"shots":[{"id":"S1","action":"人物转头看向窗外","framing":"近景","durationMs":1000,"source":"原创","transition":"动作结束切黑","dialogue":[]}],"assetNeeds":[],"styleGuideRef":"自然光","animaticRef":"不适用：单镜测试片","hardShotTest":"不适用：单镜测试片"}
            """);
        for (var item : workspace.catalog().getAsJsonArray("gates")) {
            var gate = item.getAsJsonObject();
            boolean platform = gate.has("scope") && gate.get("scope").getAsString().equals("PLATFORM");
            var platforms = platform ? project.getAsJsonArray("platforms") : new JsonArray();
            if (!platform) platforms.add("");
            for (var value : platforms) {
                String key = value.getAsString();
                var parts = new ArrayList<String>();
                project.getAsJsonArray("platforms").forEach(x -> parts.add(x.getAsString()));
                var watched = new ArrayList<String>();
                gate.getAsJsonArray("watches").forEach(x -> watched.add(x.getAsString() + "@1:COMPLETED"));
                String fp = projectId + "|" + (key.isEmpty() ? "" : key + "|") + String.join(",", parts) + "|" + String.join("|", watched);
                var approval = new JsonObject();
                approval.addProperty("decision", "APPROVED");
                approval.addProperty("fingerprint", fp);
                project.getAsJsonObject("approvals").add(gate.get("id").getAsString() + (key.isEmpty() ? "" : ":" + key), approval);
            }
        }
        long v = state.get("version").getAsLong();
        state.addProperty("version", v + 1);
        assertEquals(1, workspaceMapper.updateWorkspace("local", state.toString(), v));
        return projectId;
    }

    private void setScriptNode(JsonObject project, String id, String output) {
        var node = project.getAsJsonObject("nodes").getAsJsonObject(id);
        node.addProperty("draft", output.strip());
        node.addProperty("output", output.strip());
    }

    String addAsset(String projectId, String name, String type, byte[] bytes) throws Exception {
        var record = media.save(new MockMultipartFile("file", name, type, bytes));
        String assetId = "asset_" + UUID.randomUUID();
        var asset = new JsonObject();
        asset.addProperty("id", assetId);
        asset.addProperty("name", name);
        asset.addProperty("type", type);
        asset.addProperty("size", bytes.length);
        asset.addProperty("source", "隔离测试");
        asset.addProperty("fileRef", "/api/v1/files/" + record.getId());
        asset.addProperty("sha256", record.getSha256());
        asset.addProperty("projectId", projectId);
        asset.addProperty("createdAt", "2026-12-16T00:00:00Z");
        var payload = new JsonObject();
        payload.add("asset", asset);
        command(projectId, "ADD_ASSET", payload);
        return assetId;
    }

    @SuppressWarnings("unchecked")
    HttpResponse<String> ok(String json) {
        HttpResponse<String> response = mock(HttpResponse.class);
        when(response.statusCode()).thenReturn(200);
        when(response.body()).thenReturn(json);
        return response;
    }

    void acceptSubmissions() throws Exception {
        when(client.submit(any())).thenAnswer(call -> {
            JsonObject body = call.getArgument(0);
            return ok("{\"prompt_id\":\"" + body.get("prompt_id").getAsString() + "\"}");
        });
    }

    JsonObject job(String projectId, String id) {
        var state = workspace.load();
        for (var rawProject : state.getAsJsonArray("projects")) {
            var project = rawProject.getAsJsonObject();
            if (!projectId.equals(project.get("id").getAsString())) continue;
            if (!project.has("productionTools") || !project.get("productionTools").isJsonObject()) break;
            var tools = project.getAsJsonObject("productionTools");
            if (!tools.has("visualEffects") || !tools.get("visualEffects").isJsonObject()) break;
            var vfx = tools.getAsJsonObject("visualEffects");
            if (!vfx.has("jobs") || !vfx.get("jobs").isJsonArray()) break;
            for (var raw : vfx.getAsJsonArray("jobs")) {
                var item = raw.getAsJsonObject();
                if (id.equals(item.get("id").getAsString())) return item;
            }
        }
        throw new AssertionError("job not found: " + id);
    }

    boolean hasAsset(String projectId, String assetId) {
        for (var raw : workspace.load().getAsJsonArray("assets")) {
            var a = raw.getAsJsonObject();
            if (assetId.equals(a.get("id").getAsString()) && projectId.equals(a.get("projectId").getAsString())) return true;
        }
        return false;
    }

    JsonObject project(String projectId) {
        for (var raw : workspace.load().getAsJsonArray("projects")) {
            var p = raw.getAsJsonObject();
            if (projectId.equals(p.get("id").getAsString())) return p;
        }
        throw new AssertionError("project not found");
    }

    @Test
    void readinessReportsMissingWeightsNodesAndOfflineSeparately() throws Exception {
        when(comfy.validatePreUpload(any(), any(), any())).thenAnswer(call -> {
            JsonObject graph = call.getArgument(0);
            if (graph.has("27")) {
                return new VisualEffectsComfy.Validation(List.of("SAM3_VideoTrack"),
                        List.of("MiniMax H3 Fun ControlNet 权重（missing.safetensors）"), List.of("SaveVideo / format"));
            }
            return new VisualEffectsComfy.Validation(List.of(), List.of(), List.of());
        });
        var ready = service.readiness();
        assertTrue(ready.get("online").getAsBoolean());
        var items = ready.getAsJsonArray("items");
        assertTrue(items.get(0).getAsJsonObject().get("ready").getAsBoolean());
        var track = items.get(1).getAsJsonObject();
        assertFalse(track.get("ready").getAsBoolean());
        var message = track.get("message").getAsString();
        assertTrue(message.contains("缺少节点：SAM3_VideoTrack"));
        assertTrue(message.contains("缺少权重或模型选项"));
        assertTrue(message.contains("missing.safetensors"));
        assertTrue(message.contains("工作流参数不可用"));

        Files.writeString(modelConfig, "{\"visualEffects\":{\"enabled\":true,\"fluxKlein\":{\"enabled\":true}}}", StandardCharsets.UTF_8);
        doReturn(new VisualEffectsComfy.Validation(List.of(), List.of(), List.of())).when(comfy).validatePreUpload(any(), any(), any());
        var configured = service.readiness().getAsJsonArray("items").get(0).getAsJsonObject();
        assertFalse(configured.get("ready").getAsBoolean());
        assertTrue(configured.get("message").getAsString().contains("fluxKlein.unetName"));

        when(client.get("/system_stats")).thenThrow(new IOException("offline"));
        var offline = service.readiness();
        assertFalse(offline.get("online").getAsBoolean());
        assertTrue(offline.get("message").getAsString().contains("未启动或不可达"));
        assertFalse(offline.getAsJsonArray("items").get(0).getAsJsonObject().get("ready").getAsBoolean());
        assertTrue(offline.getAsJsonArray("items").get(0).getAsJsonObject().get("message").getAsString().contains("未启动或不可达"));
    }

    @Test
    void offlineOrMissingCapabilityFailsCreateWithoutQueueingJob() throws Exception {
        String p = prepareProject();
        byte[] png = Files.readAllBytes(Path.of("../frontend/tests/fixtures/reference.png"));
        String image = addAsset(p, "ref.png", "image/png", png);
        String request = "{\"id\":\"vfx_" + UUID.randomUUID() + "\",\"projectId\":\"" + p + "\",\"kind\":\"FLUX_KLEIN\",\"prompt\":\"角色\",\"view\":\"FRONT\",\"seed\":42,\"references\":[{\"assetId\":\"" + image + "\"}]}";

        doThrow(new IOException("offline")).when(client).get("/system_stats");
        var offline = assertThrows(BusinessException.class, () -> service.create(json(request)));
        assertEquals(503, offline.getStatus());
        assertTrue(offline.getMessage().contains("ComfyUI"));
        assertTrue(service.list(p).isEmpty());

        doReturn(new JsonObject()).when(client).get("/system_stats");
        doReturn(new JsonObject()).when(client).get("/object_info");
        Files.writeString(modelConfig, "{\"visualEffects\":{\"enabled\":true,\"fluxKlein\":{\"enabled\":true,\"unetName\":\"u.safetensors\"}}}", StandardCharsets.UTF_8);
        var missing = assertThrows(BusinessException.class, () -> service.create(json(request)));
        assertEquals(409, missing.getStatus());
        assertTrue(missing.getMessage().contains("FLUX.2 Klein 不可用"));
        assertTrue(service.list(p).isEmpty());
        verify(client, never()).submit(any());
    }

    @Test
    void fluxKleinIsIdempotentSubmitsOnceCollectsNewAssetAndRegistersBatch() throws Exception {
        String p = prepareProject();
        byte[] png = Files.readAllBytes(Path.of("../frontend/tests/fixtures/reference.png"));
        String sourceAssetId = addAsset(p, "ref.png", "image/png", png);
        String sha = workspace.load().getAsJsonArray("assets").asList().stream().map(JsonElement::getAsJsonObject)
                .filter(a -> sourceAssetId.equals(a.get("id").getAsString())).findFirst().orElseThrow().get("sha256").getAsString();
        String id = "vfx_" + UUID.randomUUID();
        var request = json("{\"id\":\"" + id + "\",\"projectId\":\"" + p + "\",\"kind\":\"FLUX_KLEIN\",\"prompt\":\"古风青年，深青长袍\",\"view\":\"FRONT\",\"seed\":42,\"references\":[{\"assetId\":\"" + sourceAssetId + "\"}],\"batchId\":\"imgbatch\"}");
        var created = service.create(request);
        assertEquals("QUEUED", created.get("state").getAsString());
        assertEquals(created, service.create(request));
        verify(client, never()).submit(any());

        acceptSubmissions();
        service.poll();
        var running = service.detail(p, id);
        assertEquals("RUNNING", running.get("state").getAsString());
        String promptId = running.get("promptId").getAsString();
        verify(client, times(1)).uploadReference(eq("creator-ref-" + sha + ".png"), any(byte[].class));
        ArgumentCaptor<JsonObject> submitted = ArgumentCaptor.forClass(JsonObject.class);
        verify(client, times(1)).submit(submitted.capture());
        var graph = submitted.getValue().getAsJsonObject("prompt");
        assertEquals("flux-klein.safetensors", graph.getAsJsonObject("1").getAsJsonObject("inputs").get("unet_name").getAsString());
        assertEquals("qwen3.safetensors", graph.getAsJsonObject("2").getAsJsonObject("inputs").get("clip_name").getAsString());
        assertTrue(graph.getAsJsonObject("4").getAsJsonObject("inputs").get("text").getAsString().contains("角色定妆视图：正面"));
        assertEquals("creator-ref-" + sha + ".png", graph.getAsJsonObject("100").getAsJsonObject("inputs").get("image").getAsString());
        assertEquals("[\"103\",0]", graph.getAsJsonObject("8").getAsJsonObject("inputs").get("positive").toString());
        assertEquals("[\"104\",0]", graph.getAsJsonObject("8").getAsJsonObject("inputs").get("negative").toString());

        when(client.get("/history/" + promptId)).thenReturn(history(promptId, "13", "images", "flux.png"));
        when(comfy.downloadPng("flux.png", "", 50 * 1024 * 1024)).thenReturn(png);
        service.poll();
        var done = service.detail(p, id);
        assertEquals("SUCCEEDED", done.get("state").getAsString());
        var result = done.getAsJsonObject("result");
        String newAssetId = result.get("assetId").getAsString();
        assertNotEquals(sourceAssetId, newAssetId);
        assertEquals("image/png", result.get("mediaType").getAsString());
        assertTrue(result.get("fileRef").getAsString().matches("/api/v1/files/[A-Za-z0-9_-]+"));
        assertEquals(sha, result.get("sha256").getAsString());
        assertTrue(done.get("message").getAsString().contains("不覆盖原件"));
        assertEquals("imgbatch", done.get("registeredBatchId").getAsString());
        var project = project(p);
        assertTrue(hasAsset(p, sourceAssetId));
        assertTrue(hasAsset(p, newAssetId));
        var candidates = project.getAsJsonObject("visualWorkbench").getAsJsonArray("candidates");
        assertTrue(candidates.asList().stream().anyMatch(c -> "imgbatch".equals(c.getAsJsonObject().get("batchId").getAsString())
                && newAssetId.equals(c.getAsJsonObject().get("assetId").getAsString())));
        service.poll();
        verify(client, times(1)).submit(any());
        verify(comfy, times(1)).downloadPng(anyString(), anyString(), anyInt());
    }

    @Test
    void sam3TrackingAndH3InpaintValidateFramesDimensionAndCollectVideo() throws Exception {
        String p = prepareProject();
        byte[] video = {0, 0, 0, 12, 'f', 't', 'y', 'p', 'i', 's', 'o', 'm'};
        String sourceAssetId = addAsset(p, "source.mp4", "video/mp4", video);
        String sha = workspace.load().getAsJsonArray("assets").asList().stream().map(JsonElement::getAsJsonObject)
                .filter(a -> sourceAssetId.equals(a.get("id").getAsString())).findFirst().orElseThrow().get("sha256").getAsString();
        when(probe.probeVideo(any(), eq("mp4"))).thenReturn(new VisualEffectsProbe.VideoInfo(384, 640, 124, 24.0));
        when(client.video("redraw.mp4", "")).thenReturn(video);
        acceptSubmissions();
        String id = "vfx_" + UUID.randomUUID();
        var request = json("{\"id\":\"" + id + "\",\"projectId\":\"" + p + "\",\"kind\":\"TRACK_REDRAW\",\"prompt\":\"替换为青瓷茶杯\",\"target\":\"红色杯子\",\"source\":{\"assetId\":\"" + sourceAssetId + "\"},\"region\":{\"type\":\"BOX\",\"x\":10,\"y\":20,\"width\":100,\"height\":80},\"seed\":7,\"strength\":0.9,\"batchId\":\"vidbatch\"}");
        assertEquals("QUEUED", service.create(request).get("state").getAsString());
        service.poll();
        var running = service.detail(p, id);
        assertEquals("RUNNING", running.get("state").getAsString());
        String promptId = running.get("promptId").getAsString();
        ArgumentCaptor<JsonObject> submitted = ArgumentCaptor.forClass(JsonObject.class);
        verify(client, times(1)).submit(submitted.capture());
        var graph = submitted.getValue().getAsJsonObject("prompt");
        assertEquals("creator-ref-" + sha + ".mp4", graph.getAsJsonObject("20").getAsJsonObject("inputs").get("file").getAsString());
        var detect = graph.getAsJsonObject("25").getAsJsonObject("inputs");
        assertFalse(detect.has("conditioning"));
        assertEquals("[\"28\",0]", detect.get("bboxes").toString());
        assertEquals(20, graph.getAsJsonObject("28").getAsJsonObject("inputs").get("y").getAsInt());
        assertTrue(detect.get("individual_masks").getAsBoolean());
        var trackInputs = graph.getAsJsonObject("26").getAsJsonObject("inputs");
        assertEquals("[\"25\",0]", trackInputs.get("initial_mask").toString());
        assertEquals("[\"21\",0]", trackInputs.get("images").toString());
        assertFalse(trackInputs.has("conditioning"));
        assertEquals("0", graph.getAsJsonObject("27").getAsJsonObject("inputs").get("object_indices").getAsString());
        var apply = graph.getAsJsonObject("17").getAsJsonObject("inputs");
        assertEquals("[\"27\",0]", apply.get("mask").toString());
        assertEquals("[\"21\",0]", apply.get("source_video").toString());
        assertEquals(0.9, apply.get("strength").getAsDouble());
        var h3ref = graph.getAsJsonObject("5").getAsJsonObject("inputs");
        assertEquals(384, h3ref.get("width").getAsInt());
        assertEquals(640, h3ref.get("height").getAsInt());
        assertEquals(124, h3ref.get("length").getAsInt());
        assertEquals("h3-fun.safetensors", graph.getAsJsonObject("6").getAsJsonObject("inputs").get("name").getAsString());
        assertEquals("sam3.safetensors", graph.getAsJsonObject("22").getAsJsonObject("inputs").get("ckpt_name").getAsString());
        assertEquals("SaveVideo", graph.getAsJsonObject("16").get("class_type").getAsString());

        when(client.get("/history/" + promptId)).thenReturn(history(promptId, "16", "videos", "redraw.mp4"));
        service.poll();
        var done = service.detail(p, id);
        assertEquals("SUCCEEDED", done.get("state").getAsString());
        var result = done.getAsJsonObject("result");
        assertEquals("video/mp4", result.get("mediaType").getAsString());
        assertEquals(384, result.get("width").getAsInt());
        assertEquals(640, result.get("height").getAsInt());
        assertEquals(124, result.get("frames").getAsInt());
        assertEquals(5167, result.get("durationMs").getAsLong());
        assertEquals("vidbatch", done.get("registeredBatchId").getAsString());
        var project = project(p);
        assertTrue(hasAsset(p, sourceAssetId));
        assertTrue(hasAsset(p, result.get("assetId").getAsString()));
        var candidates = project.getAsJsonObject("visualWorkbench").getAsJsonArray("candidates");
        assertTrue(candidates.asList().stream().anyMatch(c -> "vidbatch".equals(c.getAsJsonObject().get("batchId").getAsString())
                && result.get("assetId").getAsString().equals(c.getAsJsonObject().get("assetId").getAsString())));
    }

    @Test
    void rejectsWrongFpsFrameCountSizeRegionForeignAssetAndRejectedCandidate() throws Exception {
        String p = prepareProject();
        byte[] video = {0, 0, 0, 12, 'f', 't', 'y', 'p', 'i', 's', 'o', 'm'};
        String source = addAsset(p, "source.mp4", "video/mp4", video);
        String base = "{\"id\":\"vfx_%s\",\"projectId\":\"" + p + "\",\"kind\":\"TRACK_REDRAW\",\"prompt\":\"改画面\",\"target\":\"人物\",\"source\":{\"assetId\":\"" + source + "\"},\"region\":{\"type\":\"POINT\",\"x\":10,\"y\":10},\"seed\":7}";
        when(probe.probeVideo(any(), eq("mp4"))).thenReturn(new VisualEffectsProbe.VideoInfo(384, 640, 125, 24.0));
        var frames = assertThrows(BusinessException.class, () -> service.create(json(String.format(base, UUID.randomUUID()))));
        assertEquals(400, frames.getStatus());
        assertTrue(frames.getMessage().contains("帧数"));

        when(probe.probeVideo(any(), eq("mp4"))).thenReturn(new VisualEffectsProbe.VideoInfo(384, 640, 124, 25.0));
        var fps = assertThrows(BusinessException.class, () -> service.create(json(String.format(base, UUID.randomUUID()))));
        assertTrue(fps.getMessage().contains("24fps"));

        when(probe.probeVideo(any(), eq("mp4"))).thenReturn(new VisualEffectsProbe.VideoInfo(384, 640, 124, 24.0));
        var outOfBounds = assertThrows(BusinessException.class, () -> service.create(json(String.format(base, UUID.randomUUID())
                .replace("\"x\":10,\"y\":10", "\"x\":999,\"y\":10"))));
        assertTrue(outOfBounds.getMessage().contains("超出"));

        byte[] png = Files.readAllBytes(Path.of("../frontend/tests/fixtures/reference.png"));
        String other = "project_" + UUID.randomUUID();
        command(other, "CREATE_PROJECT", json("{\"id\":\"" + other + "\",\"title\":\"foreign\"}"));
        String foreign = addAsset(other, "foreign.png", "image/png", png);
        String fluxBase = "{\"id\":\"vfx_%s\",\"projectId\":\"" + p + "\",\"kind\":\"FLUX_KLEIN\",\"prompt\":\"角色\",\"view\":\"FRONT\",\"seed\":42,\"references\":[{\"assetId\":\"%s\"}]}";
        var cross = assertThrows(BusinessException.class, () -> service.create(json(String.format(fluxBase, UUID.randomUUID(), foreign))));
        assertEquals(404, cross.getStatus());

        String own = addAsset(p, "own.png", "image/png", png);
        command(p, "IMPORT_VISUAL_CANDIDATE", json("{\"id\":\"c1\",\"batchId\":\"imgbatch\",\"assetId\":\"" + own + "\",\"costCents\":0,\"seed\":\"1\",\"note\":\"测试\"}"));
        command(p, "SET_VISUAL_CANDIDATE_STATUS", json("{\"candidateId\":\"c1\",\"status\":\"REJECTED\"}"));
        String rejectedReq = "{\"id\":\"vfx_" + UUID.randomUUID() + "\",\"projectId\":\"" + p + "\",\"kind\":\"FLUX_KLEIN\",\"prompt\":\"角色\",\"view\":\"FRONT\",\"seed\":42,\"references\":[{\"candidateId\":\"c1\"}]}";
        var rejected = assertThrows(BusinessException.class, () -> service.create(json(rejectedReq)));
        assertEquals(409, rejected.getStatus());
        assertTrue(rejected.getMessage().contains("淘汰"));
        assertTrue(service.list(p).isEmpty());
    }

    @Test
    void unknownSubmissionIsReconciledWithoutResubmitting() throws Exception {
        String p = prepareProject();
        byte[] png = Files.readAllBytes(Path.of("../frontend/tests/fixtures/reference.png"));
        String source = addAsset(p, "ref.png", "image/png", png);
        String id = "vfx_" + UUID.randomUUID();
        var request = json("{\"id\":\"" + id + "\",\"projectId\":\"" + p + "\",\"kind\":\"FLUX_KLEIN\",\"prompt\":\"角色\",\"view\":\"SIDE\",\"seed\":1,\"references\":[{\"assetId\":\"" + source + "\"}]}");
        service.create(request);
        when(client.submit(any())).thenThrow(new IOException("timeout"));
        service.poll();
        var unknown = service.detail(p, id);
        assertEquals("UNKNOWN", unknown.get("state").getAsString());
        assertTrue(unknown.get("message").getAsString().contains("不会自动重复提交"));
        String promptId = unknown.get("promptId").getAsString();
        when(client.get("/history/" + promptId)).thenReturn(new JsonObject());
        service.poll();
        service.poll();
        assertEquals("UNKNOWN", service.detail(p, id).get("state").getAsString());
        verify(client, times(1)).submit(any());

        when(client.get("/history/" + promptId)).thenReturn(history(promptId, "13", "images", "recovered.png"));
        when(comfy.downloadPng("recovered.png", "", 50 * 1024 * 1024)).thenReturn(png);
        service.poll();
        assertEquals("SUCCEEDED", service.detail(p, id).get("state").getAsString());
        verify(client, times(1)).submit(any());
    }

    private void setJobState(String projectId, String id, String state) {
        workspace.updateProductionTools(projectId, -1, tools -> {
            var jobs = tools.getAsJsonObject("visualEffects").getAsJsonArray("jobs");
            for (var raw : jobs) {
                var item = raw.getAsJsonObject();
                if (id.equals(item.get("id").getAsString())) {
                    item.addProperty("state", state);
                    item.addProperty("message", "测试重置状态");
                }
            }
        });
    }

    private int mediaFileCount() {
        return jdbc.queryForObject("SELECT count(*) FROM media_file", Integer.class);
    }

    private int assetCount() {
        return workspace.load().getAsJsonArray("assets").size();
    }

    @Test
    void recoveredCollectionVerifiesExistingShaAndDoesNotDuplicate() throws Exception {
        String p = prepareProject();
        byte[] png = Files.readAllBytes(Path.of("../frontend/tests/fixtures/reference.png"));
        String source = addAsset(p, "ref.png", "image/png", png);
        acceptSubmissions();
        String id = "vfx_" + UUID.randomUUID();
        service.create(json("{\"id\":\"" + id + "\",\"projectId\":\"" + p + "\",\"kind\":\"FLUX_KLEIN\",\"prompt\":\"角色\",\"view\":\"FRONT\",\"seed\":1,\"references\":[{\"assetId\":\"" + source + "\"}]}"));
        service.poll();
        String promptId = service.detail(p, id).get("promptId").getAsString();
        when(client.get("/history/" + promptId)).thenReturn(history(promptId, "13", "images", "flux.png"));
        when(comfy.downloadPng("flux.png", "", 50 * 1024 * 1024)).thenReturn(png);
        service.poll();
        var done = service.detail(p, id);
        assertEquals("SUCCEEDED", done.get("state").getAsString());
        int assets = assetCount(), files = mediaFileCount();
        String fileId = done.getAsJsonObject("result").get("fileRef").getAsString().substring("/api/v1/files/".length());
        setJobState(p, id, "UNKNOWN");
        service.poll();
        var recovered = service.detail(p, id);
        assertEquals("SUCCEEDED", recovered.get("state").getAsString());
        assertEquals(done.getAsJsonObject("result"), recovered.getAsJsonObject("result"));
        assertEquals(assets, assetCount());
        assertEquals(files, mediaFileCount());
        assertEquals(1, jdbc.queryForObject("SELECT count(*) FROM media_file WHERE id=?", Integer.class, fileId));
    }

    @Test
    void recoveredCollectionRejectsTamperedExistingFileWithoutDuplicating() throws Exception {
        String p = prepareProject();
        byte[] png = Files.readAllBytes(Path.of("../frontend/tests/fixtures/reference.png"));
        String source = addAsset(p, "ref.png", "image/png", png);
        acceptSubmissions();
        String id = "vfx_" + UUID.randomUUID();
        service.create(json("{\"id\":\"" + id + "\",\"projectId\":\"" + p + "\",\"kind\":\"FLUX_KLEIN\",\"prompt\":\"角色\",\"view\":\"FRONT\",\"seed\":1,\"references\":[{\"assetId\":\"" + source + "\"}]}"));
        service.poll();
        String promptId = service.detail(p, id).get("promptId").getAsString();
        when(client.get("/history/" + promptId)).thenReturn(history(promptId, "13", "images", "flux.png"));
        when(comfy.downloadPng("flux.png", "", 50 * 1024 * 1024)).thenReturn(png);
        service.poll();
        var done = service.detail(p, id);
        assertEquals("SUCCEEDED", done.get("state").getAsString());
        int assets = assetCount(), files = mediaFileCount();
        String fileId = done.getAsJsonObject("result").get("fileRef").getAsString().substring("/api/v1/files/".length());
        byte[] tampered = png.clone();
        tampered[tampered.length - 1] ^= 1;
        Files.write(Path.of("target/vfx-test-files", fileId), tampered);
        setJobState(p, id, "UNKNOWN");
        service.poll();
        var failed = service.detail(p, id);
        assertEquals("FAILED", failed.get("state").getAsString());
        assertTrue(failed.get("message").getAsString().contains("校验值"));
        assertEquals(assets, assetCount());
        assertEquals(files, mediaFileCount());
    }

    @Test
    void missingTargetBatchKeepsCollectedAssetWithBatchMessage() throws Exception {
        String p = prepareProject();
        byte[] png = Files.readAllBytes(Path.of("../frontend/tests/fixtures/reference.png"));
        String source = addAsset(p, "ref.png", "image/png", png);
        acceptSubmissions();
        String id = "vfx_" + UUID.randomUUID();
        service.create(json("{\"id\":\"" + id + "\",\"projectId\":\"" + p + "\",\"kind\":\"FLUX_KLEIN\",\"prompt\":\"角色\",\"view\":\"FRONT\",\"seed\":1,\"references\":[{\"assetId\":\"" + source + "\"}],\"batchId\":\"missingBatch\"}"));
        service.poll();
        String promptId = service.detail(p, id).get("promptId").getAsString();
        when(client.get("/history/" + promptId)).thenReturn(history(promptId, "13", "images", "flux.png"));
        when(comfy.downloadPng("flux.png", "", 50 * 1024 * 1024)).thenReturn(png);
        service.poll();
        var done = service.detail(p, id);
        assertEquals("SUCCEEDED", done.get("state").getAsString());
        assertTrue(hasAsset(p, done.getAsJsonObject("result").get("assetId").getAsString()));
        assertFalse(done.has("registeredBatchId"));
        assertTrue(done.get("batchMessage").getAsString().contains("目标批次已不存在"));
    }

    @Test
    void collectedVideoMustMatchSourceFrameRateSizeAndFrames() throws Exception {
        String p = prepareProject();
        byte[] video = {0, 0, 0, 12, 'f', 't', 'y', 'p', 'i', 's', 'o', 'm'};
        String source = addAsset(p, "source.mp4", "video/mp4", video);
        when(probe.probeVideo(any(), eq("mp4"))).thenReturn(
                new VisualEffectsProbe.VideoInfo(384, 640, 124, 24.0),
                new VisualEffectsProbe.VideoInfo(384, 640, 125, 24.0));
        when(client.video("redraw.mp4", "")).thenReturn(video);
        acceptSubmissions();
        String id = "vfx_" + UUID.randomUUID();
        service.create(json("{\"id\":\"" + id + "\",\"projectId\":\"" + p + "\",\"kind\":\"TRACK_REDRAW\",\"prompt\":\"改画面\",\"target\":\"人物\",\"source\":{\"assetId\":\"" + source + "\"},\"region\":{\"type\":\"POINT\",\"x\":10,\"y\":10},\"seed\":7}"));
        int before = assetCount();
        service.poll();
        String promptId = service.detail(p, id).get("promptId").getAsString();
        when(client.get("/history/" + promptId)).thenReturn(history(promptId, "16", "videos", "redraw.mp4"));
        service.poll();
        var failed = service.detail(p, id);
        assertEquals("FAILED", failed.get("state").getAsString());
        assertTrue(failed.get("message").getAsString().contains("回收视频实测"));
        assertEquals(before, assetCount());
    }

    @Test
    void sameJobIdInDifferentProjectsUsesDistinctFilesAndAssets() throws Exception {
        String p1 = prepareProject(), p2 = prepareProject();
        byte[] png = Files.readAllBytes(Path.of("../frontend/tests/fixtures/reference.png"));
        String a1 = addAsset(p1, "ref.png", "image/png", png), a2 = addAsset(p2, "ref.png", "image/png", png);
        acceptSubmissions();
        String id = "vfx_" + UUID.randomUUID();
        service.create(json("{\"id\":\"" + id + "\",\"projectId\":\"" + p1 + "\",\"kind\":\"FLUX_KLEIN\",\"prompt\":\"角色\",\"view\":\"FRONT\",\"seed\":1,\"references\":[{\"assetId\":\"" + a1 + "\"}]}"));
        service.create(json("{\"id\":\"" + id + "\",\"projectId\":\"" + p2 + "\",\"kind\":\"FLUX_KLEIN\",\"prompt\":\"角色\",\"view\":\"FRONT\",\"seed\":1,\"references\":[{\"assetId\":\"" + a2 + "\"}]}"));
        service.poll();
        String pid1 = service.detail(p1, id).get("promptId").getAsString(), pid2 = service.detail(p2, id).get("promptId").getAsString();
        when(client.get("/history/" + pid1)).thenReturn(history(pid1, "13", "images", "one.png"));
        when(client.get("/history/" + pid2)).thenReturn(history(pid2, "13", "images", "two.png"));
        when(comfy.downloadPng("one.png", "", 50 * 1024 * 1024)).thenReturn(png);
        when(comfy.downloadPng("two.png", "", 50 * 1024 * 1024)).thenReturn(png);
        service.poll();
        var r1 = service.detail(p1, id).getAsJsonObject("result");
        var r2 = service.detail(p2, id).getAsJsonObject("result");
        assertEquals("SUCCEEDED", service.detail(p1, id).get("state").getAsString());
        assertEquals("SUCCEEDED", service.detail(p2, id).get("state").getAsString());
        assertNotEquals(r1.get("fileRef").getAsString(), r2.get("fileRef").getAsString());
        assertNotEquals(r1.get("assetId").getAsString(), r2.get("assetId").getAsString());
    }

    @Test
    void submitRejectsCandidateOrDependencyChangesAfterCreate() throws Exception {
        String p = prepareProject();
        byte[] png = Files.readAllBytes(Path.of("../frontend/tests/fixtures/reference.png"));
        String image = addAsset(p, "ref.png", "image/png", png);
        command(p, "IMPORT_VISUAL_CANDIDATE", json("{\"id\":\"c1\",\"batchId\":\"imgbatch\",\"assetId\":\"" + image + "\",\"costCents\":0,\"seed\":\"1\",\"note\":\"测试\"}"));
        String id = "vfx_" + UUID.randomUUID();
        service.create(json("{\"id\":\"" + id + "\",\"projectId\":\"" + p + "\",\"kind\":\"FLUX_KLEIN\",\"prompt\":\"角色\",\"view\":\"FRONT\",\"seed\":1,\"references\":[{\"candidateId\":\"c1\"}]}"));
        command(p, "SET_VISUAL_CANDIDATE_STATUS", json("{\"candidateId\":\"c1\",\"status\":\"REJECTED\"}"));
        service.poll();
        var failed = service.detail(p, id);
        assertEquals("FAILED", failed.get("state").getAsString());
        assertTrue(failed.get("message").getAsString().contains("淘汰"));
        verify(client, never()).uploadReference(anyString(), any(byte[].class));
        verify(client, never()).submit(any());

        // c1 已淘汰时 create 本身就应拒绝；恢复后验证提交前依赖复验。
        var rejectedCreate = assertThrows(BusinessException.class, () -> service.create(json("{\"id\":\"vfx_" + UUID.randomUUID() + "\",\"projectId\":\"" + p + "\",\"kind\":\"FLUX_KLEIN\",\"prompt\":\"角色\",\"view\":\"FRONT\",\"seed\":3,\"references\":[{\"candidateId\":\"c1\"}]}")));
        assertEquals(409, rejectedCreate.getStatus());

        command(p, "SET_VISUAL_CANDIDATE_STATUS", json("{\"candidateId\":\"c1\",\"status\":\"KEPT\"}"));
        String id3 = "vfx_" + UUID.randomUUID();
        service.create(json("{\"id\":\"" + id3 + "\",\"projectId\":\"" + p + "\",\"kind\":\"FLUX_KLEIN\",\"prompt\":\"角色\",\"view\":\"FRONT\",\"seed\":4,\"references\":[{\"candidateId\":\"c1\"}]}"));
        var state = workspace.load();
        var project = state.getAsJsonArray("projects").asList().stream().map(JsonElement::getAsJsonObject)
                .filter(x -> p.equals(x.get("id").getAsString())).findFirst().orElseThrow();
        project.getAsJsonObject("nodes").getAsJsonObject("N25").addProperty("status", "NOT_STARTED");
        long version = state.get("version").getAsLong();
        state.addProperty("version", version + 1);
        workspaceMapper.updateWorkspace("local", state.toString(), version);
        service.poll();
        var dependencyFailed = service.detail(p, id3);
        assertEquals("FAILED", dependencyFailed.get("state").getAsString());
        assertTrue(dependencyFailed.get("message").getAsString().contains("N25"));
        verify(client, never()).submit(any());
    }

    @Test
    void submitRevalidatesConfigAndUploadedObjectInfoAfterUpload() throws Exception {
        String p = prepareProject();
        byte[] png = Files.readAllBytes(Path.of("../frontend/tests/fixtures/reference.png"));
        String source = addAsset(p, "ref.png", "image/png", png);
        String id = "vfx_" + UUID.randomUUID();
        service.create(json("{\"id\":\"" + id + "\",\"projectId\":\"" + p + "\",\"kind\":\"FLUX_KLEIN\",\"prompt\":\"角色\",\"view\":\"FRONT\",\"seed\":1,\"references\":[{\"assetId\":\"" + source + "\"}]}"));
        Files.writeString(modelConfig, "{\"visualEffects\":{\"enabled\":true,\"fluxKlein\":{\"enabled\":false}}}", StandardCharsets.UTF_8);
        service.poll();
        var configFailed = service.detail(p, id);
        assertEquals("FAILED", configFailed.get("state").getAsString());
        assertTrue(configFailed.get("message").getAsString().contains("配置或能力已失效"));
        verify(client, never()).submit(any());

        Files.writeString(modelConfig, """
            {"visualEffects":{"enabled":true,
             "fluxKlein":{"enabled":true,"unetName":"flux-klein.safetensors","clipName":"qwen3.safetensors","vaeName":"flux2-vae.safetensors","steps":20,"guidance":5.0},
             "sam3":{"enabled":true,"checkpointName":"sam3.safetensors"},"h3FunControl":{"enabled":false}}}
            """, StandardCharsets.UTF_8);
        when(comfy.validate(any(), any(), any())).thenReturn(new VisualEffectsComfy.Validation(List.of(), List.of(), List.of("LoadImage / image")));
        String id2 = "vfx_" + UUID.randomUUID();
        service.create(json("{\"id\":\"" + id2 + "\",\"projectId\":\"" + p + "\",\"kind\":\"FLUX_KLEIN\",\"prompt\":\"角色\",\"view\":\"FRONT\",\"seed\":2,\"references\":[{\"assetId\":\"" + source + "\"}]}"));
        service.poll();
        var uploadFailed = service.detail(p, id2);
        assertEquals("FAILED", uploadFailed.get("state").getAsString());
        assertTrue(uploadFailed.get("message").getAsString().contains("上传后核对失败"));
        assertTrue(uploadFailed.get("message").getAsString().contains("LoadImage / image"));
        verify(client, times(1)).uploadReference(anyString(), any(byte[].class));
        verify(client, never()).submit(any());
    }

    private JsonObject history(String promptId, String nodeId, String list, String filename) {
        var root = new JsonObject();
        var status = new JsonObject();
        status.addProperty("status_str", "success");
        status.addProperty("completed", true);
        var result = new JsonObject();
        result.add("status", status);
        var outputs = new JsonObject();
        var node = new JsonObject();
        var file = new JsonObject();
        file.addProperty("filename", filename);
        file.addProperty("subfolder", "");
        file.addProperty("type", "output");
        var files = new JsonArray();
        files.add(file);
        node.add(list, files);
        outputs.add(nodeId, node);
        result.add("outputs", outputs);
        root.add(promptId, result);
        return root;
    }
}
