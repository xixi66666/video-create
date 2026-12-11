package cn.creator.workbench.service;

import cn.creator.workbench.WorkbenchApplication;
import cn.creator.workbench.api.WorkspaceCommand;
import cn.creator.workbench.persistence.MediaRecord;
import cn.creator.workbench.persistence.WorkspaceMapper;
import com.google.gson.*;
import com.sun.net.httpserver.HttpServer;
import org.junit.jupiter.api.MethodOrderer;
import org.junit.jupiter.api.Order;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.TestMethodOrder;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.mock.web.MockMultipartFile;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;

import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import java.time.Instant;
import java.util.*;

import static org.junit.jupiter.api.Assertions.*;

@SpringBootTest(webEnvironment = SpringBootTest.WebEnvironment.NONE,
        properties = {"spring.datasource.url=jdbc:h2:mem:productiontools;MODE=MySQL;DB_CLOSE_DELAY=-1",
                "workbench.files-dir=${java.io.tmpdir}/creator-production-tools-files"})
@TestMethodOrder(MethodOrderer.OrderAnnotation.class)
class ProductionToolServiceTest {
    private static final Gson JSON = new Gson();
    private static final List<JsonObject> REMOTE = Collections.synchronizedList(new ArrayList<>());
    private static final List<JsonObject> KITSU_COMMENTS = Collections.synchronizedList(new ArrayList<>());
    private static final java.util.concurrent.atomic.AtomicInteger COMMENT_COUNT = new java.util.concurrent.atomic.AtomicInteger();
    private static final java.util.concurrent.atomic.AtomicInteger PREVIEW_COUNT = new java.util.concurrent.atomic.AtomicInteger();
    private static final java.util.concurrent.atomic.AtomicInteger UPLOAD_COUNT = new java.util.concurrent.atomic.AtomicInteger();
    private static final java.util.concurrent.atomic.AtomicInteger FAIL_UPLOADS = new java.util.concurrent.atomic.AtomicInteger();
    private static final java.util.concurrent.atomic.AtomicInteger DROP_COMMENT_RESPONSES = new java.util.concurrent.atomic.AtomicInteger();
    private static final HttpServer FIXTURE = fixture();

    static HttpServer fixture() {
        try {
            var server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
            server.createContext("/", exchange -> {
                String path = exchange.getRequestURI().getPath();
                String method = exchange.getRequestMethod();
                byte[] body;
                int status = 200;
                synchronized (REMOTE) {
                    if (path.equals("/api/v1/health")) {
                        body = "{\"status\":\"ok\",\"version\":\"5.0.5\"}".getBytes(StandardCharsets.UTF_8);
                    } else if (path.startsWith("/api/v1/ai-configs")) {
                        String type = exchange.getRequestURI().getQuery() != null
                                && exchange.getRequestURI().getQuery().contains("video") ? "video" : "image";
                        body = ("{\"code\":200,\"data\":[{\"id\":1,\"service_type\":\"" + type
                                + "\",\"is_active\":true,\"has_api_key\":false}]}").getBytes(StandardCharsets.UTF_8);
                    } else if (path.equals("/api/v1/dramas")) {
                        body = envelope(new JsonArray(), null).getBytes(StandardCharsets.UTF_8);
                    } else if (path.equals("/api/v1/dramas/1")) {
                        var data = new JsonObject();
                        var episodes = new JsonArray();
                        var episode = new JsonObject();
                        episode.addProperty("id", 10);
                        episode.addProperty("episode_number", 2);
                        episode.addProperty("title", "第二集");
                        episodes.add(episode);
                        var secondEpisode = episode.deepCopy();
                        secondEpisode.addProperty("id", 11);
                        secondEpisode.addProperty("episode_number", 3);
                        episodes.add(secondEpisode);
                        data.add("episodes", episodes);
                        body = envelope(data, null).getBytes(StandardCharsets.UTF_8);
                    } else if (path.startsWith("/api/v1/episodes/10/") && path.endsWith("/storyboards")) {
                        var rows = new JsonArray();
                        REMOTE.forEach(row -> rows.add(row.deepCopy()));
                        body = envelope(rows, null).getBytes(StandardCharsets.UTF_8);
                    } else if (path.startsWith("/api/v1/episodes/10/")) {
                        body = envelope(new JsonArray(), null).getBytes(StandardCharsets.UTF_8);
                    } else if (path.equals("/api/v1/episodes/10") && method.equals("PUT")) {
                        var request = JsonParser.parseString(read(exchange)).getAsJsonObject();
                        assertTrue(request.has("script_content"));
                        body = "{\"code\":200,\"data\":null,\"message\":\"success\"}".getBytes(StandardCharsets.UTF_8);
                    } else if (path.equals("/api/v1/storyboards") && method.equals("POST")) {
                        var request = JsonParser.parseString(read(exchange)).getAsJsonObject();
                        var row = new JsonObject();
                        row.addProperty("id", 100 + REMOTE.size());
                        row.addProperty("episode_id", request.get("episode_id").getAsInt());
                        row.addProperty("storyboard_number", request.get("storyboard_number").getAsInt());
                        for (String key : List.of("title", "description", "duration", "scene_id")) {
                            if (request.has(key)) row.add(key, request.get(key).deepCopy());
                        }
                        REMOTE.add(row);
                        body = envelope(row.deepCopy(), "created").getBytes(StandardCharsets.UTF_8);
                        status = 201;
                    } else if (path.startsWith("/api/v1/storyboards/") && method.equals("PUT")) {
                        int id = Integer.parseInt(path.substring(path.lastIndexOf('/') + 1));
                        var request = JsonParser.parseString(read(exchange)).getAsJsonObject();
                        REMOTE.stream().filter(row -> row.get("id").getAsInt() == id).findFirst().ifPresent(row -> {
                            request.entrySet().forEach(entry -> row.add(entry.getKey(), entry.getValue().deepCopy()));
                        });
                        body = "{\"code\":200,\"data\":null,\"message\":\"success\"}".getBytes(StandardCharsets.UTF_8);
                    } else if (path.equals("/api/") && method.equals("GET")) {
                        body = "{\"version\":\"1.1.8\"}".getBytes(StandardCharsets.UTF_8);
                    } else if (path.equals("/api/auth/login")) {
                        body = "{\"access_token\":\"fixture-jwt\"}".getBytes(StandardCharsets.UTF_8);
                    } else if (path.equals("/api/data/projects")) {
                        body = "[{\"id\":\"project-1\",\"name\":\"Fixture\"}]".getBytes(StandardCharsets.UTF_8);
                    } else if (path.equals("/api/data/projects/project-1/shots")) {
                        body = "[{\"id\":\"shot-1\",\"name\":\"S01\"}]".getBytes(StandardCharsets.UTF_8);
                    } else if (path.equals("/api/data/tasks")) {
                        body = "[{\"id\":\"task-1\",\"name\":\"main\",\"task_status_id\":\"status-1\"}]".getBytes(StandardCharsets.UTF_8);
                    } else if (path.equals("/api/data/task-status")) {
                        body = "[{\"id\":\"status-1\",\"name\":\"WFA\"}]".getBytes(StandardCharsets.UTF_8);
                    } else if (path.equals("/api/actions/tasks/task-1/comment")) {
                        COMMENT_COUNT.incrementAndGet();
                        var request = JsonParser.parseString(read(exchange)).getAsJsonObject();
                        var comment = new JsonObject();
                        comment.addProperty("id", "comment-" + COMMENT_COUNT.get());
                        comment.addProperty("text", ProductionScript.string(request, "comment"));
                        comment.addProperty("created_at", "2026-12-08T00:00:00Z");
                        comment.add("previews", new JsonArray());
                        KITSU_COMMENTS.add(comment);
                        if (DROP_COMMENT_RESPONSES.getAndUpdate(value -> Math.max(0, value - 1)) > 0) {
                            status = 500;
                            body = "{\"message\":\"fixture comment response lost\"}".getBytes(StandardCharsets.UTF_8);
                        } else {
                            body = comment.toString().getBytes(StandardCharsets.UTF_8);
                        }
                    } else if (path.startsWith("/api/actions/tasks/task-1/comments/") && path.endsWith("/add-preview")) {
                        int preview = PREVIEW_COUNT.incrementAndGet();
                        body = ("{\"id\":\"preview-" + preview + "\",\"status\":\"processing\"}").getBytes(StandardCharsets.UTF_8);
                    } else if (path.startsWith("/api/pictures/preview-files/")) {
                        if (FAIL_UPLOADS.getAndUpdate(value -> Math.max(0, value - 1)) > 0) {
                            status = 500;
                            body = "{\"message\":\"fixture upload interrupted\"}".getBytes(StandardCharsets.UTF_8);
                        } else {
                            UPLOAD_COUNT.incrementAndGet();
                            exchange.getRequestBody().readAllBytes();
                            String previewId = path.substring(path.lastIndexOf('/') + 1);
                            if (!KITSU_COMMENTS.isEmpty()) {
                                var comment = KITSU_COMMENTS.get(KITSU_COMMENTS.size() - 1).getAsJsonObject();
                                var previews = comment.getAsJsonArray("previews");
                                var item = new JsonObject();
                                item.addProperty("id", previewId);
                                item.addProperty("revision", previews.size() + 1);
                                item.add("annotations", new JsonArray());
                                previews.add(item);
                            }
                            body = ("{\"id\":\"" + previewId + "\",\"status\":\"ready\"}").getBytes(StandardCharsets.UTF_8);
                        }
                    } else if (path.equals("/api/data/tasks/task-1/comments")) {
                        var rows = new JsonArray();
                        KITSU_COMMENTS.forEach(row -> rows.add(row.deepCopy()));
                        body = rows.toString().getBytes(StandardCharsets.UTF_8);
                    } else if (path.equals("/api/data/tasks/task-1/full")) {
                        body = "{\"id\":\"task-1\",\"task_status_id\":\"status-1\"}".getBytes(StandardCharsets.UTF_8);
                    } else {
                        status = 404;
                        body = "{\"code\":404,\"message\":\"missing\"}".getBytes(StandardCharsets.UTF_8);
                    }
                }
                exchange.sendResponseHeaders(status, body.length);
                exchange.getResponseBody().write(body);
                exchange.close();
            });
            server.createContext("/static", exchange -> {
                String path = exchange.getRequestURI().getPath();
                byte[] body = path.endsWith("clip2.mp4")
                        ? new byte[]{0, 0, 0, 12, 'f', 't', 'y', 'p', 'm', 'p', '4', '2'}
                        : new byte[]{0, 0, 0, 12, 'f', 't', 'y', 'p', 'i', 's', 'o', 'm'};
                exchange.getResponseHeaders().add("Content-Type", "video/mp4");
                exchange.sendResponseHeaders(200, body.length);
                exchange.getResponseBody().write(body);
                exchange.close();
            });
            server.start();
            return server;
        } catch (Exception e) {
            throw new IllegalStateException(e);
        }
    }

    private static String read(com.sun.net.httpserver.HttpExchange exchange) {
        try {
            return new String(exchange.getRequestBody().readAllBytes(), StandardCharsets.UTF_8);
        } catch (Exception e) {
            throw new IllegalStateException(e);
        }
    }

    private static String envelope(JsonElement data, String message) {
        var root = new JsonObject();
        root.addProperty("code", "created".equals(message) ? 201 : 200);
        root.add("data", data.deepCopy());
        root.addProperty("message", message == null ? "success" : message);
        return root.toString();
    }

    @DynamicPropertySource
    static void properties(DynamicPropertyRegistry registry) {
        String base = "http://127.0.0.1:" + FIXTURE.getAddress().getPort();
        registry.add("workbench.huobao-url", () -> base);
        registry.add("workbench.huobao-enabled", () -> true);
        registry.add("workbench.kitsu-url", () -> base + "/api");
        registry.add("workbench.kitsu-enabled", () -> true);
        registry.add("workbench.kitsu-email", () -> "fixture@example.invalid");
        registry.add("workbench.kitsu-password", () -> "fixture-password");
    }

    @Autowired WorkspaceService workspace;
    @Autowired ProductionToolService tools;
    @Autowired WorkspaceMapper mapper;
    @Autowired MediaService media;

    @Test
    @Order(1)
    void huobaoPushDiffRejectsStaleTokenAndAppliesWithoutLosingLocalFields() throws Exception {
        String projectId = projectWithCompletedStoryboard("huobao");
        long version = workspace.load().get("version").getAsLong();
        tools.bindHuobao(bind(projectId, version));
        REMOTE.clear();
        version = workspace.load().get("version").getAsLong();
        var pushed = tools.huobaoPush(push(projectId, version));
        assertEquals(1, pushed.get("created").getAsInt());
        assertEquals(1, REMOTE.size());
        assertEquals("旧动作", REMOTE.get(0).get("description").getAsString());
        assertEquals(2, REMOTE.get(0).get("duration").getAsInt());
        assertTrue(pushed.get("lossyDurationProjection").getAsBoolean());
        var baseline = tools.huobaoDiff(projectId);
        assertFalse(baseline.toString().contains("\"field\":\"durationMs\""));

        setRemote(1, "火宝修改动作", 4);
        addRemote(2, 2000);
        var first = tools.huobaoDiff(projectId);
        String stale = first.get("applyToken").getAsString();
        assertTrue(first.getAsJsonArray("rows").toString().contains("CHANGED"));
        assertTrue(first.getAsJsonArray("rows").toString().contains("REMOTE_ONLY"));

        setRemote(1, "火宝最终动作", 5);
        var request = new JsonObject();
        request.addProperty("projectId", projectId);
        request.addProperty("expectedVersion", workspace.load().get("version").getAsLong());
        request.addProperty("applyToken", stale);
        var staleResponse = assertThrows(BusinessException.class, () -> tools.huobaoApply(request));
        assertEquals(409, staleResponse.getStatus());

        var fresh = tools.huobaoDiff(projectId);
        var apply = new JsonObject();
        apply.addProperty("projectId", projectId);
        apply.addProperty("expectedVersion", workspace.load().get("version").getAsLong());
        apply.addProperty("applyToken", fresh.get("applyToken").getAsString());
        var supplied = new JsonObject();
        supplied.addProperty("id", "S02");
        supplied.addProperty("action", "新增动作");
        supplied.addProperty("framing", "全景");
        supplied.addProperty("source", "火宝补充");
        supplied.addProperty("transition", "切");
        supplied.addProperty("durationMs", 2000);
        var newShots = new JsonObject();
        newShots.add("2", supplied);
        apply.add("newShots", newShots);
        tools.huobaoApply(apply);

        var project = project(projectId);
        var n24 = project.getAsJsonObject("nodes").getAsJsonObject("N24");
        assertEquals("NEEDS_REVALIDATION", n24.get("status").getAsString());
        var draft = JsonParser.parseString(n24.get("draft").getAsString()).getAsJsonObject();
        assertEquals(2, draft.getAsJsonArray("shots").size());
        var firstShot = draft.getAsJsonArray("shots").get(0).getAsJsonObject();
        assertEquals("火宝最终动作", firstShot.get("action").getAsString());
        assertEquals(5000, firstShot.get("durationMs").getAsInt());
        assertEquals(1, firstShot.getAsJsonArray("dialogue").size());
        assertEquals(1, firstShot.getAsJsonArray("performance").size());
        assertTrue(firstShot.getAsJsonObject("productionSpec").has("cameraMovement"));
        assertTrue(firstShot.getAsJsonObject("localUnknown").get("keep").getAsBoolean());
        assertEquals("旧动作", JsonParser.parseString(n24.get("output").getAsString())
                .getAsJsonObject().getAsJsonArray("shots").get(0).getAsJsonObject().get("action").getAsString());
    }

    @Test
    @Order(2)
    void kitsuDeduplicatesSameContentResumesInterruptedUploadAndReadsBack() throws Exception {
        String projectId = projectWithCompletedStoryboard("kitsu");
        var file = media.save(new MockMultipartFile("file", "clip.mp4", "video/mp4",
                new byte[]{0, 0, 0, 12, 'f', 't', 'y', 'p', 'i', 's', 'o', 'm'}));
        addAsset(projectId, "asset-kitsu", file);
        long version = workspace.load().get("version").getAsLong();
        tools.bindKitsu(bindKitsu(projectId, version));

        FAIL_UPLOADS.set(1);
        int beforeComments = COMMENT_COUNT.get();
        version = workspace.load().get("version").getAsLong();
        var request = kitsuRequest(projectId, "asset-kitsu", version);
        var failure = assertThrows(BusinessException.class, () -> tools.kitsuSend(request));
        assertEquals(503, failure.getStatus());
        assertEquals(beforeComments + 1, COMMENT_COUNT.get());
        var interrupted = tools.kitsuReviews(projectId).getAsJsonArray("reviews").get(0).getAsJsonObject();
        assertEquals("UPLOAD_INTERRUPTED", interrupted.get("state").getAsString());
        String reviewId = interrupted.get("id").getAsString();

        var retried = tools.kitsuRetry(retry(projectId, reviewId));
        assertEquals("SUBMITTED", retried.get("state").getAsString());
        assertEquals(beforeComments + 1, COMMENT_COUNT.get());
        assertEquals(1, UPLOAD_COUNT.get());

        var duplicate = tools.kitsuSend(kitsuRequest(projectId, "asset-kitsu",
                workspace.load().get("version").getAsLong()));
        assertTrue(duplicate.get("reused").getAsBoolean());
        assertEquals(beforeComments + 1, COMMENT_COUNT.get());

        var secondFile = media.save(new MockMultipartFile("file", "clip2.mp4", "video/mp4",
                new byte[]{0, 0, 0, 12, 'f', 't', 'y', 'p', 'm', 'p', '4', '2'}));
        addAsset(projectId, "asset-kitsu-2", secondFile);
        var second = tools.kitsuSend(kitsuRequest(projectId, "asset-kitsu-2",
                workspace.load().get("version").getAsLong()));
        assertEquals(beforeComments + 2, COMMENT_COUNT.get());
        assertNotEquals(reviewId, second.get("id").getAsString());

        var refreshed = tools.kitsuRefresh(refresh(projectId));
        assertEquals(2, refreshed.getAsJsonArray("reviews").size());
        var latest = tools.kitsuReviews(projectId).getAsJsonArray("reviews");
        for (var item : latest) {
            var readback = item.getAsJsonObject().getAsJsonObject("readback");
            assertEquals(1, readback.getAsJsonArray("versionComments").size());
            assertTrue(readback.has("previewRevision"));
            assertTrue(readback.has("annotations"));
        }
        assertTrue(latest.toString().contains("Creator Workbench review"));
        assertFalse(latest.toString().contains("fixture-jwt"));
    }

    @Test
    @Order(5)
    void kitsuKeepsSeparateBindingsForDifferentLocalShots() throws Exception {
        String projectId = projectWithCompletedStoryboard("kitsu_bindings");
        long version = workspace.load().get("version").getAsLong();
        var first = new JsonObject();
        first.addProperty("projectId", projectId);
        first.addProperty("kitsuProjectId", "project-1");
        first.addProperty("shotId", "shot-1");
        first.addProperty("taskId", "task-1");
        first.addProperty("taskStatusId", "status-1");
        first.addProperty("localShotId", "S01");
        first.addProperty("expectedVersion", version);
        tools.bindKitsu(first);
        var second = first.deepCopy();
        second.addProperty("localShotId", "S02");
        second.addProperty("expectedVersion", workspace.load().get("version").getAsLong());
        tools.bindKitsu(second);
        var binding = tools.kitsuReviews(projectId).getAsJsonObject("binding");
        assertEquals(2, binding.getAsJsonArray("bindings").size());
    }

    @Test
    @Order(4)
    void kitsuUnknownCommentResponseIsReconciledBeforeAnyRetry() throws Exception {
        String projectId = projectWithCompletedStoryboard("kitsu_unknown");
        var file = media.save(new MockMultipartFile("file", "clip.mp4", "video/mp4",
                new byte[]{0, 0, 0, 12, 'f', 't', 'y', 'p', 'i', 's', 'o', 'm'}));
        addAsset(projectId, "asset-unknown", file);
        tools.bindKitsu(bindKitsu(projectId, workspace.load().get("version").getAsLong()));
        DROP_COMMENT_RESPONSES.set(1);
        int beforeComments = COMMENT_COUNT.get();
        var failure = assertThrows(BusinessException.class, () -> tools.kitsuSend(kitsuRequest(projectId,
                "asset-unknown", workspace.load().get("version").getAsLong())));
        assertEquals(503, failure.getStatus());
        var records = tools.kitsuReviews(projectId).getAsJsonArray("reviews");
        var record = records.get(0).getAsJsonObject();
        assertEquals("UNKNOWN", record.get("state").getAsString());
        var retried = tools.kitsuRetry(retry(projectId, record.get("id").getAsString()));
        assertEquals("SUBMITTED", retried.get("state").getAsString());
        assertEquals(beforeComments + 1, COMMENT_COUNT.get());
    }

    @Test
    @Order(3)
    void huobaoImportVideoUsesSourceIdAndSha256ToDeduplicate() throws Exception {
        String projectId = projectWithCompletedStoryboard("huobao_import");
        REMOTE.clear();
        long version = workspace.load().get("version").getAsLong();
        tools.bindHuobao(bind(projectId, version));
        tools.huobaoPush(push(projectId, workspace.load().get("version").getAsLong()));
        synchronized (REMOTE) {
            REMOTE.get(0).addProperty("video_url", "/static/clip.mp4");
        }
        var request = new JsonObject();
        request.addProperty("projectId", projectId);
        request.addProperty("storyboardId", "100");
        var imported = tools.huobaoImportVideo(request);
        assertFalse(imported.get("reused").getAsBoolean());
        String fileRef = imported.get("fileRef").getAsString();
        String sha = imported.get("sha256").getAsString();
        assertTrue(fileRef.startsWith("/api/v1/files/"));
        var state = workspace.load();
        long matches = state.getAsJsonArray("assets").asList().stream()
                .map(JsonElement::getAsJsonObject)
                .filter(asset -> projectId.equals(asset.get("projectId").getAsString())
                        && "100".equals(asset.get("huobaoStoryboardId").getAsString())
                        && sha.equals(asset.get("sha256").getAsString()))
                .count();
        assertEquals(1, matches);
        assertTrue(tools.huobaoImportVideo(request).get("reused").getAsBoolean());
        synchronized (REMOTE) {
            REMOTE.get(0).addProperty("video_url", "/static/clip2.mp4");
        }
        var second = tools.huobaoImportVideo(request);
        assertFalse(second.get("reused").getAsBoolean());
        assertNotEquals(fileRef, second.get("fileRef").getAsString());
        assertNotEquals(sha, second.get("sha256").getAsString());
        long versions = workspace.load().getAsJsonArray("assets").asList().stream()
                .map(JsonElement::getAsJsonObject)
                .filter(asset -> projectId.equals(asset.get("projectId").getAsString())
                        && "100".equals(asset.get("huobaoStoryboardId").getAsString()))
                .count();
        assertEquals(2, versions);
        var need = new JsonObject();
        need.addProperty("projectId", projectId);
        need.addProperty("id", "need_huobao");
        need.addProperty("title", "need");
        need.addProperty("productionNodeId", "N27");
        need.addProperty("shotId", "S01");
        workspace.execute(new WorkspaceCommand("CREATE_VISUAL_NEED", need, workspace.load().get("version").getAsLong()));
        var batch = new JsonObject();
        batch.addProperty("projectId", projectId);
        batch.addProperty("id", "batch_huobao");
        batch.addProperty("needId", "need_huobao");
        batch.addProperty("mediaKind", "VIDEO");
        batch.addProperty("prompt", "imported Huobao shot");
        batch.addProperty("externalModel", "fixture");
        batch.addProperty("budgetCents", 100);
        workspace.execute(new WorkspaceCommand("CREATE_VISUAL_BATCH", batch, workspace.load().get("version").getAsLong()));
        var withBatch = request.deepCopy();
        withBatch.addProperty("batchId", "batch_huobao");
        var candidate = tools.huobaoImportVideo(withBatch);
        assertTrue(candidate.has("candidateId"));
        var candidates = project(projectId).getAsJsonObject("visualWorkbench").getAsJsonArray("candidates");
        assertEquals(1, candidates.size());
        assertEquals(candidate.get("candidateId").getAsString(), candidates.get(0).getAsJsonObject().get("id").getAsString());
    }

    @Test
    @Order(0)
    void readinessDistinguishesEpisodeCreationFromProviderKey() {
        var huobao = tools.readiness().getAsJsonObject("huobao");
        assertTrue(huobao.get("episodeCreationReady").getAsBoolean());
        assertFalse(huobao.get("imageProviderReady").getAsBoolean());
        assertFalse(huobao.get("videoProviderReady").getAsBoolean());
    }

    @Test
    @Order(6)
    void rebindingAnotherEpisodeArchivesPriorShotMappings() {
        String projectId = projectWithCompletedStoryboard("huobao_rebind");
        REMOTE.clear();
        tools.bindHuobao(bind(projectId, workspace.load().get("version").getAsLong()));
        tools.huobaoPush(push(projectId, workspace.load().get("version").getAsLong()));
        tools.bindHuobao(bind(projectId, workspace.load().get("version").getAsLong(), "11"));
        var binding = tools.bindings(projectId).getAsJsonObject("huobao");
        assertEquals("11", binding.get("episodeId").getAsString());
        assertEquals(1, binding.getAsJsonArray("history").size());
        assertEquals(0, binding.getAsJsonObject("shots").size());
    }

    private long version() {
        return workspace.load().get("version").getAsLong();
    }

    private JsonObject project(String projectId) {
        for (var raw : workspace.load().getAsJsonArray("projects")) {
            if (projectId.equals(raw.getAsJsonObject().get("id").getAsString())) return raw.getAsJsonObject();
        }
        throw new AssertionError("project missing");
    }

    private String projectWithCompletedStoryboard(String prefix) {
        var payload = new JsonObject();
        String id = prefix + "_" + UUID.randomUUID();
        payload.addProperty("id", id);
        payload.addProperty("title", "制作工具测试");
        payload.addProperty("template", "AI_STORY");
        workspace.execute(new WorkspaceCommand("CREATE_PROJECT", payload, version()));
        long revision = version();
        var state = JsonParser.parseString(mapper.findWorkspace("local").getPayload()).getAsJsonObject();
        var project = state.getAsJsonArray("projects").asList().stream()
                .map(JsonElement::getAsJsonObject)
                .filter(item -> id.equals(item.get("id").getAsString())).findFirst().orElseThrow();
        var nodes = project.getAsJsonObject("nodes");
        complete(nodes, "N22", """
                {"segments":[{"id":"seg1","action":"旁白开场","transition":"切","dialogue":[{"speaker":"旁白","text":"第一句台词。"}]}],"sourceRefs":["测试来源"],"claims":[],"estimatedDurationMs":3000}
                """);
        complete(nodes, "N23", """
                {"spokenScript":"旁白：第一句台词。","timingEstimate":3000,"pronunciationGuide":[],"previewRefs":[]}
                """);
        complete(nodes, "N24", """
                {"shots":[{"id":"S01","action":"旧动作","framing":"近景","durationMs":1250,"source":"测试来源",
                "transition":"切","dialogue":[{"line":1,"speaker":"旁白","text":"第一句台词。"}],
                "performance":[{"actor":"主角","cue":"开场","action":"抬头"}],
                "productionSpec":{"purpose":"推进","cameraMovement":"推"},
                "localUnknown":{"keep":true}}],
                "assetNeeds":[],"styleGuideRef":"风格","animaticRef":"预演","hardShotTest":"实拍测试"}
                """);
        state.addProperty("version", revision + 1);
        assertEquals(1, mapper.updateWorkspace("local", state.toString(), revision));
        return id;
    }

    private static void complete(JsonObject nodes, String id, String text) {
        var node = nodes.getAsJsonObject(id);
        node.addProperty("status", "COMPLETED");
        node.addProperty("output", text);
        node.addProperty("draft", text);
        node.addProperty("revision", 1);
        node.add("dependencies", new JsonObject());
    }

    private void addAsset(String projectId, String assetId, MediaRecord file) {
        var asset = new JsonObject();
        asset.addProperty("id", assetId);
        asset.addProperty("name", file.getOriginalName());
        asset.addProperty("type", file.getMediaType());
        asset.addProperty("size", file.getByteSize());
        asset.addProperty("projectId", projectId);
        asset.addProperty("fileRef", "/api/v1/files/" + file.getId());
        asset.addProperty("sha256", file.getSha256());
        asset.addProperty("source", "测试");
        asset.addProperty("createdAt", Instant.now().toString());
        var payload = new JsonObject();
        payload.add("asset", asset);
        workspace.execute(new WorkspaceCommand("ADD_ASSET", payload, version()));
    }

    private static JsonObject bind(String projectId, long version) {
        return bind(projectId, version, "10");
    }

    private static JsonObject bind(String projectId, long version, String episodeId) {
        var body = new JsonObject();
        body.addProperty("projectId", projectId);
        body.addProperty("dramaId", "1");
        body.addProperty("episodeId", episodeId);
        body.addProperty("expectedVersion", version);
        return body;
    }

    private static JsonObject push(String projectId, long version) {
        var body = new JsonObject();
        body.addProperty("projectId", projectId);
        body.addProperty("expectedVersion", version);
        return body;
    }

    private static JsonObject bindKitsu(String projectId, long version) {
        var body = new JsonObject();
        body.addProperty("projectId", projectId);
        body.addProperty("kitsuProjectId", "project-1");
        body.addProperty("shotId", "shot-1");
        body.addProperty("taskId", "task-1");
        body.addProperty("taskStatusId", "status-1");
        body.addProperty("localShotId", "MASTER");
        body.addProperty("expectedVersion", version);
        return body;
    }

    private static JsonObject kitsuRequest(String projectId, String assetId, long version) {
        var body = new JsonObject();
        body.addProperty("projectId", projectId);
        body.addProperty("nodeId", "N37");
        body.addProperty("kind", "ASSET");
        body.addProperty("sourceId", assetId);
        body.addProperty("shotId", "shot-1");
        body.addProperty("taskStatusId", "status-1");
        body.addProperty("localShotId", "MASTER");
        body.addProperty("expectedVersion", version);
        return body;
    }

    private static JsonObject retry(String projectId, String reviewId) {
        var body = new JsonObject();
        body.addProperty("projectId", projectId);
        body.addProperty("reviewId", reviewId);
        return body;
    }

    private static JsonObject refresh(String projectId) {
        var body = new JsonObject();
        body.addProperty("projectId", projectId);
        return body;
    }

    private static void setRemote(int number, String description, int duration) {
        synchronized (REMOTE) {
            REMOTE.stream().filter(row -> row.get("storyboard_number").getAsInt() == number).findFirst()
                    .ifPresent(row -> {
                        row.addProperty("description", description);
                        row.addProperty("duration", duration);
                    });
        }
    }

    private static void addRemote(int number, int duration) {
        synchronized (REMOTE) {
            var row = new JsonObject();
            row.addProperty("id", 200 + number);
            row.addProperty("storyboard_number", number);
            row.addProperty("description", "火宝新增动作");
            row.addProperty("shot_type", "全景");
            row.addProperty("duration", duration / 1000);
            REMOTE.add(row);
        }
    }
}
