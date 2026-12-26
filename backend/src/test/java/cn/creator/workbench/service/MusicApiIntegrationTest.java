package cn.creator.workbench.service;

import cn.creator.workbench.api.WorkspaceCommand;
import com.google.gson.JsonObject;
import com.google.gson.JsonParser;
import com.sun.net.httpserver.HttpExchange;
import com.sun.net.httpserver.HttpServer;
import org.junit.jupiter.api.AfterAll;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;

import java.io.IOException;
import java.net.InetSocketAddress;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.HexFormat;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicReference;

import static org.junit.jupiter.api.Assertions.*;

@SpringBootTest(webEnvironment = SpringBootTest.WebEnvironment.RANDOM_PORT)
class MusicApiIntegrationTest {
    private static final AtomicReference<String> statusResponse = new AtomicReference<>("{\"status\":\"RUNNING\",\"message\":\"正在生成\"}");
    private static final AtomicReference<byte[]> audioBytes = new AtomicReference<>(new byte[0]);
    private static final AtomicInteger statusHttpStatus = new AtomicInteger(200);
    private static final AtomicInteger audioHttpStatus = new AtomicInteger(200);
    private static final AtomicInteger statusCalls = new AtomicInteger();
    private static final AtomicInteger audioCalls = new AtomicInteger();
    private static final AtomicInteger submitCount = new AtomicInteger();
    private static final AtomicReference<String> lastSubmitBody = new AtomicReference<>("");
    private static final HttpServer WORKER = startWorker();

    private static HttpServer startWorker() {
        try {
            var server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
            server.createContext("/health", exchange -> respond(exchange, 200, "{\"ready\":true,\"message\":\"ACE-Step 1.5 已就绪\"}"));
            server.createContext("/jobs", exchange -> {
                String path = exchange.getRequestURI().getPath();
                if (exchange.getRequestMethod().equals("POST") && path.equals("/jobs")) {
                    submitCount.incrementAndGet();
                    lastSubmitBody.set(new String(exchange.getRequestBody().readAllBytes(), StandardCharsets.UTF_8));
                    respond(exchange, 200, "{\"id\":\"ace_http_1\"}");
                } else if (path.equals("/jobs/ace_http_1")) {
                    statusCalls.incrementAndGet();
                    respond(exchange, statusHttpStatus.get(), statusResponse.get());
                } else if (path.equals("/jobs/ace_http_1/audio")) {
                    audioCalls.incrementAndGet();
                    if (audioHttpStatus.get() != 200) {
                        respond(exchange, audioHttpStatus.get(), "{\"detail\":\"暂时不可用\"}");
                    } else {
                        byte[] bytes = audioBytes.get();
                        exchange.getResponseHeaders().add("Content-Type", "audio/mpeg");
                        exchange.sendResponseHeaders(200, bytes.length);
                        try (var out = exchange.getResponseBody()) {
                            out.write(bytes);
                        }
                    }
                } else {
                    respond(exchange, 404, "{\"message\":\"not found\"}");
                }
                exchange.close();
            });
            server.start();
            return server;
        } catch (IOException e) {
            throw new ExceptionInInitializerError(e);
        }
    }

    private static void respond(HttpExchange exchange, int status, String body) throws IOException {
        byte[] bytes = body.getBytes(StandardCharsets.UTF_8);
        exchange.getResponseHeaders().add("Content-Type", "application/json");
        exchange.sendResponseHeaders(status, bytes.length);
        try (var out = exchange.getResponseBody()) {
            out.write(bytes);
        }
    }

    @DynamicPropertySource
    static void properties(DynamicPropertyRegistry registry) {
        registry.add("spring.datasource.url", () -> "jdbc:h2:mem:musicapi;MODE=MySQL;DB_CLOSE_DELAY=-1");
        registry.add("workbench.media-storage", () -> "database");
        registry.add("workbench.music-worker-url", () -> "http://127.0.0.1:" + WORKER.getAddress().getPort());
    }

    @AfterAll
    static void stopWorker() {
        WORKER.stop(0);
    }

    @Value("${local.server.port}")
    int port;
    @Autowired
    WorkspaceService workspace;
    @Autowired
    JdbcTemplate jdbc;
    final HttpClient http = HttpClient.newHttpClient();

    @BeforeEach
    void schema() {
        jdbc.execute("CREATE TABLE IF NOT EXISTS creator_media_content (file_id VARCHAR(64) PRIMARY KEY, content BLOB NOT NULL)");
        statusResponse.set("{\"status\":\"RUNNING\",\"message\":\"正在生成\"}");
        audioBytes.set(new byte[0]);
        statusHttpStatus.set(200);
        audioHttpStatus.set(200);
        statusCalls.set(0);
        audioCalls.set(0);
        submitCount.set(0);
        lastSubmitBody.set("");
    }

    private HttpResponse<String> get(String path) throws Exception {
        return http.send(HttpRequest.newBuilder(URI.create("http://127.0.0.1:" + port + path)).GET().build(), HttpResponse.BodyHandlers.ofString());
    }

    private HttpResponse<String> post(String path, String body) throws Exception {
        return http.send(HttpRequest.newBuilder(URI.create("http://127.0.0.1:" + port + path))
                .header("Content-Type", "application/json")
                .POST(HttpRequest.BodyPublishers.ofString(body)).build(), HttpResponse.BodyHandlers.ofString());
    }

    private static JsonObject json(String value) {
        return JsonParser.parseString(value).getAsJsonObject();
    }

    private String newProject() {
        String id = "music_api_" + UUID.randomUUID().toString().replace("-", "");
        var payload = new JsonObject();
        payload.addProperty("id", id);
        payload.addProperty("title", "音乐接口隔离测试");
        workspace.execute(new WorkspaceCommand("CREATE_PROJECT", payload, workspace.load().get("version").getAsLong()));
        return id;
    }

    @Test
    void exposesHealthAndRunsTheFullJobLifecycleOverHttp() throws Exception {
        String projectId = newProject();
        long versionBefore = workspace.load().get("version").getAsLong();
        int assetsBefore = workspace.load().getAsJsonArray("assets").size();
        int contentBefore = jdbc.queryForObject("SELECT COUNT(*) FROM creator_media_content", Integer.class);

        var health = get("/api/v1/music/health");
        assertEquals(200, health.statusCode(), health.body());
        var healthBody = json(health.body());
        assertEquals("OK", healthBody.get("code").getAsString());
        assertTrue(healthBody.getAsJsonObject("data").get("ready").getAsBoolean());
        assertEquals("ACE-Step 1.5 已就绪", healthBody.getAsJsonObject("data").get("message").getAsString());

        submitCount.set(0);
        statusResponse.set("{\"status\":\"RUNNING\",\"message\":\"正在生成\"}");
        var create = post("/api/v1/music/jobs", """
                {"projectId":"%s","prompt":"山间晨雾","lyrics":"云深不知处","instrumental":false,"duration":60}
                """.formatted(projectId));
        assertEquals(200, create.statusCode(), create.body());
        var createBody = json(create.body());
        assertEquals("OK", createBody.get("code").getAsString());
        var job = createBody.getAsJsonObject("data");
        String jobId = job.get("id").getAsString();
        assertTrue(jobId.startsWith("music_"));
        assertEquals(projectId, job.get("projectId").getAsString());
        assertEquals("山间晨雾", job.get("prompt").getAsString());
        assertEquals(60, job.get("duration").getAsInt());
        assertFalse(job.get("instrumental").getAsBoolean());
        assertEquals("RUNNING", job.get("status").getAsString());
        assertTrue(job.get("message").getAsString().length() > 0);
        assertEquals(1, submitCount.get());
        var sent = json(lastSubmitBody.get());
        assertEquals(Set.of("prompt", "lyrics", "instrumental", "duration"), sent.keySet());
        assertEquals("云深不知处", sent.get("lyrics").getAsString());
        assertEquals(60, sent.get("duration").getAsInt());

        var list = get("/api/v1/music/jobs?projectId=" + projectId);
        assertEquals(200, list.statusCode(), list.body());
        var listed = json(list.body()).getAsJsonArray("data");
        assertEquals(1, listed.size());
        assertEquals(jobId, listed.get(0).getAsJsonObject().get("id").getAsString());

        statusResponse.set("{\"status\":\"RUNNING\",\"message\":\"生成中 30%\"}");
        var running = get("/api/v1/music/jobs/" + jobId + "?projectId=" + projectId);
        assertEquals(200, running.statusCode(), running.body());
        assertEquals("RUNNING", json(running.body()).getAsJsonObject("data").get("status").getAsString());
        assertEquals("生成中 30%", json(running.body()).getAsJsonObject("data").get("message").getAsString());

        byte[] audio = "ID3integration-audio-fixture".getBytes(StandardCharsets.ISO_8859_1);
        String sha = HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(audio));
        audioBytes.set(audio);
        statusResponse.set("{\"status\":\"SUCCEEDED\",\"message\":\"生成完成\"}");
        var done = get("/api/v1/music/jobs/" + jobId + "?projectId=" + projectId);
        assertEquals(200, done.statusCode(), done.body());
        var doneJob = json(done.body()).getAsJsonObject("data");
        assertEquals("SUCCEEDED", doneJob.get("status").getAsString());
        assertEquals("audio/mpeg", doneJob.get("type").getAsString());
        assertEquals(audio.length, doneJob.get("size").getAsInt());
        assertEquals(sha, doneJob.get("sha256").getAsString());
        String fileRef = doneJob.get("fileRef").getAsString();
        String fileId = fileRef.substring("/api/v1/files/".length());
        assertArrayEquals(audio, jdbc.queryForObject("SELECT content FROM creator_media_content WHERE file_id=?", byte[].class, fileId));

        var file = get(fileRef);
        assertEquals(200, file.statusCode());
        assertTrue(file.headers().firstValue("Content-Type").orElse("").startsWith("audio/mpeg"));
        assertEquals("ID3integration-audio-fixture", file.body());

        var repeated = get("/api/v1/music/jobs/" + jobId + "?projectId=" + projectId);
        assertEquals(doneJob, json(repeated.body()).getAsJsonObject("data"));
        assertEquals(1, submitCount.get());
        assertEquals(versionBefore, workspace.load().get("version").getAsLong());
        assertEquals(assetsBefore, workspace.load().getAsJsonArray("assets").size());

        int mediaFilesBeforeBind = jdbc.queryForObject("SELECT COUNT(*) FROM media_file", Integer.class);
        String boundAssetId = "music_" + jobId.replace("-", "_") + "_asset";
        var boundAssetInput = new JsonObject();
        boundAssetInput.addProperty("id", boundAssetId);
        boundAssetInput.addProperty("name", "音乐-山间晨雾-" + jobId.substring(0, 12) + ".mp3");
        boundAssetInput.addProperty("type", "audio/mpeg");
        boundAssetInput.addProperty("size", audio.length);
        boundAssetInput.addProperty("source", "ACE-Step 1.5 音乐 · 任务 " + jobId);
        boundAssetInput.addProperty("fileRef", fileRef);
        boundAssetInput.addProperty("projectId", projectId);
        boundAssetInput.addProperty("createdAt", "2026-12-22T00:00:00.000000Z");
        boundAssetInput.addProperty("sha256", sha);
        var addPayload = new JsonObject();
        addPayload.add("asset", boundAssetInput);
        var addCommand = new JsonObject();
        addCommand.addProperty("type", "ADD_ASSET");
        addCommand.add("payload", addPayload);
        addCommand.addProperty("expectedVersion", versionBefore);
        var bind = post("/api/v1/commands", addCommand.toString());
        assertEquals(200, bind.statusCode(), bind.body());
        var boundState = json(bind.body()).getAsJsonObject("data");
        assertEquals(versionBefore + 1, boundState.get("version").getAsLong());
        JsonObject boundAsset = null;
        for (var raw : boundState.getAsJsonArray("assets")) {
            if (raw.getAsJsonObject().get("id").getAsString().equals(boundAssetId)) boundAsset = raw.getAsJsonObject();
        }
        assertNotNull(boundAsset, "ADD_ASSET 应把音乐原件绑定为作品素材");
        assertEquals("audio/mpeg", boundAsset.get("type").getAsString());
        assertEquals(audio.length, boundAsset.get("size").getAsInt());
        assertEquals(sha, boundAsset.get("sha256").getAsString());
        assertEquals(fileRef, boundAsset.get("fileRef").getAsString());
        assertEquals(projectId, boundAsset.get("projectId").getAsString());
        assertEquals(boundAssetInput.get("name").getAsString(), boundAsset.get("name").getAsString());
        assertEquals(boundAssetInput.get("source").getAsString(), boundAsset.get("source").getAsString());
        assertEquals(assetsBefore + 1, boundState.getAsJsonArray("assets").size());
        assertEquals(mediaFilesBeforeBind, jdbc.queryForObject("SELECT COUNT(*) FROM media_file", Integer.class));
        assertEquals(contentBefore + 1, jdbc.queryForObject("SELECT COUNT(*) FROM creator_media_content", Integer.class));

        var duplicateCommand = addCommand.deepCopy();
        duplicateCommand.addProperty("expectedVersion", versionBefore + 1);
        var duplicate = post("/api/v1/commands", duplicateCommand.toString());
        assertEquals(400, duplicate.statusCode(), duplicate.body());
        assertEquals(versionBefore + 1, workspace.load().get("version").getAsLong());
        assertEquals(1, submitCount.get());
    }

    @Test
    void returnsStructuredErrorsForInvalidRequestsAndForeignProjects() throws Exception {
        String projectId = newProject();
        String otherProject = newProject();
        assertEquals(400, get("/api/v1/music/jobs").statusCode());
        var missing = get("/api/v1/music/jobs/not-a-job?projectId=" + projectId);
        assertEquals(404, missing.statusCode());
        assertFalse(json(missing.body()).get("data").isJsonObject());

        var badJson = post("/api/v1/music/jobs", "{not-json");
        assertEquals(400, badJson.statusCode());
        assertEquals("REQUEST_ERROR", json(badJson.body()).get("code").getAsString());
        assertTrue(json(badJson.body()).get("data").isJsonNull());

        var invalid = post("/api/v1/music/jobs", """
                {"projectId":"%s","prompt":"x","lyrics":"纯音乐不该有词","instrumental":true,"duration":30}
                """.formatted(projectId));
        assertEquals(400, invalid.statusCode());
        assertTrue(json(invalid.body()).get("message").getAsString().contains("lyrics"));

        submitCount.set(0);
        statusResponse.set("{\"status\":\"RUNNING\",\"message\":\"正在生成\"}");
        var created = post("/api/v1/music/jobs", """
                {"projectId":"%s","prompt":"局部测试","instrumental":true,"duration":10}
                """.formatted(projectId));
        assertEquals(200, created.statusCode(), created.body());
        String jobId = json(created.body()).getAsJsonObject("data").get("id").getAsString();
        var foreign = get("/api/v1/music/jobs/" + jobId + "?projectId=" + otherProject);
        assertEquals(404, foreign.statusCode());
        var missingProject = get("/api/v1/music/jobs/" + jobId);
        assertEquals(400, missingProject.statusCode());
    }

    @Test
    void transientWorkerOutagesKeepJobRetryableThenRecoverWithoutResubmitting() throws Exception {
        String projectId = newProject();
        int contentBefore = jdbc.queryForObject("SELECT COUNT(*) FROM creator_media_content", Integer.class);
        int mediaFilesBefore = jdbc.queryForObject("SELECT COUNT(*) FROM media_file", Integer.class);
        statusHttpStatus.set(500);
        var create = post("/api/v1/music/jobs", """
                {"projectId":"%s","prompt":"断线恢复配乐","instrumental":true,"duration":30}
                """.formatted(projectId));
        assertEquals(200, create.statusCode(), create.body());
        String jobId = json(create.body()).getAsJsonObject("data").get("id").getAsString();
        assertEquals(1, submitCount.get());

        var statusOutage = get("/api/v1/music/jobs/" + jobId + "?projectId=" + projectId);
        assertEquals(200, statusOutage.statusCode(), statusOutage.body());
        var afterStatusOutage = json(statusOutage.body()).getAsJsonObject("data");
        assertEquals("RUNNING", afterStatusOutage.get("status").getAsString());
        assertTrue(afterStatusOutage.get("message").getAsString().contains("暂时"));
        assertTrue(afterStatusOutage.get("message").getAsString().contains("重试"));
        assertFalse(afterStatusOutage.has("fileRef"));
        assertEquals("RUNNING", jdbc.queryForObject("SELECT state FROM music_generation_job WHERE id=?", String.class, jobId));
        assertEquals("ace_http_1", jdbc.queryForObject("SELECT worker_job_id FROM music_generation_job WHERE id=?", String.class, jobId));
        assertEquals(1, statusCalls.get());
        assertEquals(0, audioCalls.get());

        byte[] audio = "ID3http-transient-recovery".getBytes(StandardCharsets.ISO_8859_1);
        String sha = HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(audio));
        statusHttpStatus.set(200);
        statusResponse.set("{\"status\":\"SUCCEEDED\",\"message\":\"生成完成\"}");
        audioBytes.set(audio);
        audioHttpStatus.set(500);

        var audioOutage = get("/api/v1/music/jobs/" + jobId + "?projectId=" + projectId);
        assertEquals(200, audioOutage.statusCode(), audioOutage.body());
        var afterAudioOutage = json(audioOutage.body()).getAsJsonObject("data");
        assertEquals("RUNNING", afterAudioOutage.get("status").getAsString());
        assertTrue(afterAudioOutage.get("message").getAsString().contains("暂时"));
        assertTrue(afterAudioOutage.get("message").getAsString().contains("重试"));
        assertFalse(afterAudioOutage.has("fileRef"));
        assertEquals("COLLECTING", jdbc.queryForObject("SELECT state FROM music_generation_job WHERE id=?", String.class, jobId));
        assertEquals("ace_http_1", jdbc.queryForObject("SELECT worker_job_id FROM music_generation_job WHERE id=?", String.class, jobId));
        assertNull(jdbc.queryForObject("SELECT file_id FROM music_generation_job WHERE id=?", String.class, jobId));
        assertEquals(contentBefore, jdbc.queryForObject("SELECT COUNT(*) FROM creator_media_content", Integer.class));
        assertEquals(mediaFilesBefore, jdbc.queryForObject("SELECT COUNT(*) FROM media_file", Integer.class));
        assertEquals(2, statusCalls.get());
        assertEquals(1, audioCalls.get());

        audioHttpStatus.set(200);
        var recovered = get("/api/v1/music/jobs/" + jobId + "?projectId=" + projectId);
        assertEquals(200, recovered.statusCode(), recovered.body());
        var recoveredJob = json(recovered.body()).getAsJsonObject("data");
        assertEquals("SUCCEEDED", recoveredJob.get("status").getAsString());
        assertEquals("audio/mpeg", recoveredJob.get("type").getAsString());
        assertEquals(audio.length, recoveredJob.get("size").getAsInt());
        assertEquals(sha, recoveredJob.get("sha256").getAsString());
        assertTrue(recoveredJob.get("fileRef").getAsString().startsWith("/api/v1/files/"));
        assertEquals("ace_http_1", jdbc.queryForObject("SELECT worker_job_id FROM music_generation_job WHERE id=?", String.class, jobId));
        assertEquals(contentBefore + 1, jdbc.queryForObject("SELECT COUNT(*) FROM creator_media_content", Integer.class));
        assertEquals(mediaFilesBefore + 1, jdbc.queryForObject("SELECT COUNT(*) FROM media_file", Integer.class));
        assertEquals(1, submitCount.get(), "暂时断线恢复后不得重新提交生成任务");
        assertEquals(2, statusCalls.get());
        assertEquals(2, audioCalls.get());
    }
}
