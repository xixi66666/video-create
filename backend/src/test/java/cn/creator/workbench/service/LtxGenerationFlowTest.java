package cn.creator.workbench.service;

import cn.creator.workbench.WorkbenchApplication;
import cn.creator.workbench.api.WorkspaceCommand;
import cn.creator.workbench.persistence.VisualJobMapper;
import cn.creator.workbench.persistence.WorkspaceMapper;
import com.google.gson.*;
import com.sun.net.httpserver.HttpServer;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.mock.web.MockMultipartFile;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.springframework.test.context.bean.override.mockito.MockitoBean;

import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.*;

import static org.junit.jupiter.api.Assertions.*;

@SpringBootTest(webEnvironment = SpringBootTest.WebEnvironment.NONE,
        properties = {"spring.datasource.url=jdbc:h2:mem:ltxflow;MODE=MySQL;DB_CLOSE_DELAY=-1",
                "workbench.media-storage=database"})
class LtxGenerationFlowTest {
    private static final List<JsonObject> SUBMITTED = Collections.synchronizedList(new ArrayList<>());
    private static final List<String> INPUTS = Collections.synchronizedList(new ArrayList<>());
    private static final byte[] VIDEO = {0, 0, 0, 12, 'f', 't', 'y', 'p', 'i', 's', 'o', 'm'};
    private static final HttpServer FIXTURE = fixture();

    static HttpServer fixture() {
        try {
            var server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
            server.createContext("/", exchange -> {
                String path = exchange.getRequestURI().getPath();
                String method = exchange.getRequestMethod();
                byte[] body;
                int status = 200;
                if (path.equals("/v1/health")) {
                    body = ("{\"protocol\":\"creator-media-v1\",\"mediaKinds\":[\"VIDEO\"],\"supportsSeed\":true,"
                            + "\"referenceRoles\":[\"FIRST_FRAME\",\"AUDIO\"],\"profiles\":[{"
                            + "\"id\":\"ltx-fixture\",\"name\":\"LTX fixture\",\"protocol\":\"LTX_PIPELINE\","
                            + "\"remoteModelId\":\"ltx_pipelines.distilled\",\"mediaKind\":\"VIDEO\",\"maxCount\":1,"
                            + "\"supportsSeed\":true,\"supportsCancel\":true,\"maxPromptChars\":10000,"
                            + "\"maxReferenceBytes\":4700000,\"referenceRoles\":[\"FIRST_FRAME\",\"AUDIO\"],"
                            + "\"durationSeconds\":[1],\"aspectRatios\":[\"9:16\"],\"maxCentsPerSecond\":0}]}")
                            .getBytes(StandardCharsets.UTF_8);
                } else if (path.contains("/inputs/")) {
                    INPUTS.add(path.substring(path.lastIndexOf('/') + 1));
                    exchange.getRequestBody().readAllBytes();
                    body = "{\"id\":\"ref_0\"}".getBytes(StandardCharsets.UTF_8);
                } else if (path.equals("/v1/jobs") && method.equals("POST")) {
                    var job = JsonParser.parseString(new String(exchange.getRequestBody().readAllBytes(), StandardCharsets.UTF_8)).getAsJsonObject();
                    SUBMITTED.add(job.deepCopy());
                    body = ("{\"id\":\"" + ProductionScript.string(job, "id") + "\",\"state\":\"RUNNING\"}").getBytes(StandardCharsets.UTF_8);
                } else if (path.endsWith("/outputs/main")) {
                    body = VIDEO;
                } else if (path.startsWith("/v1/jobs/")) {
                    String id = path.substring("/v1/jobs/".length());
                    String hash;
                    try {
                        hash = HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(VIDEO));
                    } catch (Exception e) {
                        throw new IllegalStateException(e);
                    }
                    body = ("{\"id\":\"" + id + "\",\"state\":\"SUCCEEDED\",\"costCents\":0,\"outputs\":[{"
                            + "\"id\":\"main\",\"fileName\":\"main.mp4\",\"mediaType\":\"video/mp4\","
                            + "\"durationMs\":1000,\"sha256\":\"" + hash + "\"}]}").getBytes(StandardCharsets.UTF_8);
                } else {
                    status = 404;
                    body = "{\"detail\":\"missing\"}".getBytes(StandardCharsets.UTF_8);
                }
                exchange.sendResponseHeaders(status, body.length);
                exchange.getResponseBody().write(body);
                exchange.close();
            });
            server.start();
            return server;
        } catch (Exception e) {
            throw new IllegalStateException(e);
        }
    }

    @DynamicPropertySource
    static void properties(DynamicPropertyRegistry registry) {
        String base = "http://127.0.0.1:" + FIXTURE.getAddress().getPort();
        registry.add("workbench.media-executor-url", () -> base);
        registry.add("workbench.media-executor-enabled", () -> true);
    }

    @Autowired WorkspaceService workspace;
    @Autowired VisualGenerationService generation;
    @Autowired WorkspaceMapper mapper;
    @Autowired MediaService media;
    @Autowired VisualJobMapper jobs;
    @Autowired JdbcTemplate jdbc;
    @MockitoBean MediaQualityService quality;

    @Test
    void createVisualBatchDerivesSelfHostedSourceAndSubmitHasNoSeedOrCloudCost() throws Exception {
        SUBMITTED.clear();
        INPUTS.clear();
        jdbc.execute("CREATE TABLE IF NOT EXISTS creator_media_content (file_id VARCHAR(64) PRIMARY KEY, content BLOB NOT NULL)");
        String projectId = newProject("t2v");
        long version = workspace.load().get("version").getAsLong();
        var need = new JsonObject();
        need.addProperty("projectId", projectId);
        need.addProperty("id", "need_t2v");
        need.addProperty("title", "need");
        need.addProperty("productionNodeId", "N27");
        workspace.execute(new WorkspaceCommand("CREATE_VISUAL_NEED", need, version));
        var batch = new JsonObject();
        batch.addProperty("projectId", projectId);
        batch.addProperty("id", "batch_t2v");
        batch.addProperty("needId", "need_t2v");
        batch.addProperty("mediaKind", "VIDEO");
        batch.addProperty("prompt", "dynamic shot");
        batch.addProperty("budgetCents", 0);
        var model = new JsonObject();
        model.addProperty("id", "ltx-fixture");
        model.addProperty("name", "LTX fixture");
        model.addProperty("protocol", "LTX_PIPELINE");
        model.addProperty("remoteModelId", "ltx_pipelines.distilled");
        batch.add("apiModel", model);
        var parameters = new JsonObject();
        parameters.addProperty("durationSeconds", 1);
        parameters.addProperty("aspectRatio", "9:16");
        batch.add("parameters", parameters);
        workspace.execute(new WorkspaceCommand("CREATE_VISUAL_BATCH", batch, workspace.load().get("version").getAsLong()));
        var project = project(projectId);
        var created = project.getAsJsonObject("visualWorkbench").getAsJsonArray("batches").get(0).getAsJsonObject();
        assertEquals("SELF_HOSTED_LTX", created.get("generationSource").getAsString());
        assertEquals("SELF_HOSTED_LTX", created.getAsJsonObject("modelSnapshot").get("provider").getAsString());

        var request = new JsonObject();
        request.addProperty("id", "draw_ltx_flow");
        request.addProperty("projectId", projectId);
        request.addProperty("batchId", "batch_t2v");
        request.addProperty("count", 1);
        request.addProperty("maxCostCents", 0);
        request.addProperty("authorizeProviderCall", true);
        request.addProperty("expectedVersion", workspace.load().get("version").getAsLong());
        generation.create(request);
        var job = jobs.find("draw_ltx_flow_0");
        assertNotNull(job);
        generation.process(job);
        assertEquals("SUBMITTED", jobs.find(job.getId()).getState());
        assertEquals(1, SUBMITTED.size());
        var submitted = SUBMITTED.get(0);
        assertFalse(submitted.has("seed"));
        assertEquals("SELF_HOSTED_LTX", submitted.getAsJsonObject("batch").get("generationSource").getAsString());
        assertTrue(submitted.getAsJsonArray("references").isEmpty());
        generation.process(jobs.find(job.getId()));
        assertEquals("SUCCEEDED", jobs.find(job.getId()).getState());
        var candidates = project(projectId).getAsJsonObject("visualWorkbench").getAsJsonArray("candidates");
        assertEquals(1, candidates.size());
        assertEquals(0, candidates.get(0).getAsJsonObject().get("costCents").getAsLong());
    }

    @Test
    void audioReferenceUsesBinaryInputAndNoBase64() throws Exception {
        SUBMITTED.clear();
        INPUTS.clear();
        jdbc.execute("CREATE TABLE IF NOT EXISTS creator_media_content (file_id VARCHAR(64) PRIMARY KEY, content BLOB NOT NULL)");
        String projectId = newProject("a2v");
        var file = media.save(new MockMultipartFile("file", "voice.wav", "audio/wav", new byte[]{1, 2, 3, 4}));
        var asset = new JsonObject();
        asset.addProperty("id", "audio-ref");
        asset.addProperty("name", "voice.wav");
        asset.addProperty("type", "audio/wav");
        asset.addProperty("size", 4);
        asset.addProperty("projectId", projectId);
        asset.addProperty("fileRef", "/api/v1/files/" + file.getId());
        asset.addProperty("sha256", file.getSha256());
        asset.addProperty("source", "fixture");
        asset.addProperty("createdAt", "2026-12-08");
        var add = new JsonObject();
        add.add("asset", asset);
        workspace.execute(new WorkspaceCommand("ADD_ASSET", add, workspace.load().get("version").getAsLong()));
        var need = new JsonObject();
        need.addProperty("projectId", projectId);
        need.addProperty("id", "need_a2v");
        need.addProperty("title", "audio need");
        need.addProperty("productionNodeId", "N27");
        workspace.execute(new WorkspaceCommand("CREATE_VISUAL_NEED", need, workspace.load().get("version").getAsLong()));
        var batch = new JsonObject();
        batch.addProperty("projectId", projectId);
        batch.addProperty("id", "batch_a2v");
        batch.addProperty("needId", "need_a2v");
        batch.addProperty("mediaKind", "VIDEO");
        batch.addProperty("prompt", "audio conditioned shot");
        batch.addProperty("budgetCents", 0);
        batch.addProperty("audioAssetId", "audio-ref");
        var model = new JsonObject();
        model.addProperty("id", "ltx-fixture");
        model.addProperty("name", "LTX fixture");
        model.addProperty("protocol", "LTX_PIPELINE");
        model.addProperty("remoteModelId", "ltx_pipelines.distilled");
        batch.add("apiModel", model);
        var parameters = new JsonObject();
        parameters.addProperty("durationSeconds", 1);
        parameters.addProperty("aspectRatio", "9:16");
        batch.add("parameters", parameters);
        workspace.execute(new WorkspaceCommand("CREATE_VISUAL_BATCH", batch, workspace.load().get("version").getAsLong()));
        var request = new JsonObject();
        request.addProperty("id", "draw_ltx_audio");
        request.addProperty("projectId", projectId);
        request.addProperty("batchId", "batch_a2v");
        request.addProperty("count", 1);
        request.addProperty("maxCostCents", 0);
        request.addProperty("authorizeProviderCall", true);
        request.addProperty("expectedVersion", workspace.load().get("version").getAsLong());
        generation.create(request);
        var job = jobs.find("draw_ltx_audio_0");
        assertNotNull(job);
        generation.process(job);
        assertTrue(INPUTS.contains("audio-ref") || INPUTS.contains("ref_0"));
        var submitted = SUBMITTED.get(SUBMITTED.size() - 1);
        var reference = submitted.getAsJsonArray("references").get(0).getAsJsonObject();
        assertTrue(reference.has("inputId"));
        assertFalse(reference.has("dataBase64"));
        generation.process(jobs.find(job.getId()));
        assertEquals("SUCCEEDED", jobs.find(job.getId()).getState());
        assertEquals(1, project(projectId).getAsJsonObject("visualWorkbench").getAsJsonArray("candidates").size());
    }

    private String newProject(String prefix) {
        var payload = new JsonObject();
        String id = prefix + "_" + UUID.randomUUID();
        payload.addProperty("id", id);
        payload.addProperty("title", "LTX flow");
        workspace.execute(new WorkspaceCommand("CREATE_PROJECT", payload, workspace.load().get("version").getAsLong()));
        long revision = workspace.load().get("version").getAsLong();
        var state = JsonParser.parseString(mapper.findWorkspace("local").getPayload()).getAsJsonObject();
        var project = state.getAsJsonArray("projects").asList().stream().map(JsonElement::getAsJsonObject)
                .filter(item -> id.equals(item.get("id").getAsString())).findFirst().orElseThrow();
        project.getAsJsonObject("nodes").entrySet().forEach(entry -> {
            var node = entry.getValue().getAsJsonObject();
            node.addProperty("status", "COMPLETED");
            node.addProperty("revision", 1);
            node.addProperty("draft", "fixture");
            node.addProperty("output", "fixture");
        });
        setNode(project, "N22", """
                {"segments":[{"id":"S1","action":"action","transition":"cut","dialogue":[]}],"noDialogueReason":"none","sourceRefs":["source"],"claims":[],"estimatedDurationMs":1000}
                """);
        setNode(project, "N23", """
                {"spokenScript":"","noDialogueReason":"none","pronunciationGuide":[],"timingEstimate":1,"previewRefs":[]}
                """);
        setNode(project, "N24", """
                {"shots":[{"id":"S1","action":"action","framing":"wide","durationMs":1000,"source":"source","transition":"cut","dialogue":[]}],"assetNeeds":[],"styleGuideRef":"style","animaticRef":"animatic","hardShotTest":"test"}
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
                String fingerprint = id + "|" + (key.isEmpty() ? "" : key + "|") + String.join(",", parts) + "|" + String.join("|", watched);
                var approval = new JsonObject();
                approval.addProperty("decision", "APPROVED");
                approval.addProperty("fingerprint", fingerprint);
                project.getAsJsonObject("approvals").add(gate.get("id").getAsString() + (key.isEmpty() ? "" : ":" + key), approval);
            }
        }
        state.addProperty("version", revision + 1);
        assertEquals(1, mapper.updateWorkspace("local", state.toString(), revision));
        return id;
    }

    private static void setNode(JsonObject project, String id, String text) {
        var node = project.getAsJsonObject("nodes").getAsJsonObject(id);
        node.addProperty("draft", text);
        node.addProperty("output", text);
    }

    private JsonObject project(String projectId) {
        for (var raw : workspace.load().getAsJsonArray("projects")) {
            if (projectId.equals(raw.getAsJsonObject().get("id").getAsString())) return raw.getAsJsonObject();
        }
        throw new AssertionError("project missing");
    }
}
