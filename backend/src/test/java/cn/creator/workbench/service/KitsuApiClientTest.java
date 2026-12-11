package cn.creator.workbench.service;

import com.sun.net.httpserver.HttpServer;
import org.junit.jupiter.api.Test;

import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.concurrent.atomic.AtomicInteger;

import static org.junit.jupiter.api.Assertions.*;

class KitsuApiClientTest {
    @Test
    void officialLoginListsCommentsAndMultipartPreviewUploadWork() throws Exception {
        var server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        var seen = new ArrayList<String>();
        var uploads = new AtomicInteger();
        server.createContext("/api", exchange -> {
            String path = exchange.getRequestURI().getPath();
            String auth = exchange.getRequestHeaders().getFirst("Authorization");
            seen.add(exchange.getRequestMethod() + " " + path + " " + auth);
            byte[] body;
            if (path.equals("/api/auth/login")) {
                body = "{\"access_token\":\"fixture-jwt\",\"refresh_token\":\"fixture-refresh\"}".getBytes(StandardCharsets.UTF_8);
            } else if (path.equals("/api/")) {
                body = "{\"version\":\"1.1.8\"}".getBytes(StandardCharsets.UTF_8);
            } else if (path.equals("/api/data/projects")) {
                body = "[{\"id\":\"project-1\",\"name\":\"Fixture\"}]".getBytes(StandardCharsets.UTF_8);
            } else if (path.equals("/api/data/projects/project-1/shots")) {
                body = "[{\"id\":\"shot-1\",\"name\":\"S01\"}]".getBytes(StandardCharsets.UTF_8);
            } else if (path.equals("/api/data/tasks")) {
                body = "[{\"id\":\"task-1\",\"name\":\"main\",\"task_status_id\":\"status-1\"}]".getBytes(StandardCharsets.UTF_8);
            } else if (path.equals("/api/data/task-status")) {
                body = "[{\"id\":\"status-1\",\"name\":\"WFA\"}]".getBytes(StandardCharsets.UTF_8);
            } else if (path.equals("/api/actions/tasks/task-1/comment")) {
                body = "{\"id\":\"comment-1\",\"text\":\"review\"}".getBytes(StandardCharsets.UTF_8);
            } else if (path.equals("/api/actions/tasks/task-1/comments/comment-1/add-preview")) {
                body = "{\"id\":\"preview-1\",\"status\":\"processing\"}".getBytes(StandardCharsets.UTF_8);
            } else if (path.equals("/api/pictures/preview-files/preview-1")) {
                String type = exchange.getRequestHeaders().getFirst("Content-Type");
                assertTrue(type != null && type.startsWith("multipart/form-data"));
                byte[] request = exchange.getRequestBody().readAllBytes();
                assertTrue(new String(request, StandardCharsets.ISO_8859_1).contains("filename=\"clip.mp4\""));
                uploads.incrementAndGet();
                body = "{\"id\":\"preview-1\",\"status\":\"ready\"}".getBytes(StandardCharsets.UTF_8);
            } else if (path.equals("/api/data/tasks/task-1/comments")) {
                body = "[{\"id\":\"comment-1\",\"text\":\"画面通过\"}]".getBytes(StandardCharsets.UTF_8);
            } else if (path.equals("/api/data/tasks/task-1/full")) {
                body = "{\"id\":\"task-1\",\"task_status_id\":\"status-1\"}".getBytes(StandardCharsets.UTF_8);
            } else {
                body = "{\"message\":\"missing\"}".getBytes(StandardCharsets.UTF_8);
                exchange.sendResponseHeaders(404, body.length);
                exchange.getResponseBody().write(body);
                exchange.close();
                return;
            }
            exchange.sendResponseHeaders(200, body.length);
            exchange.getResponseBody().write(body);
            exchange.close();
        });
        server.start();
        try {
            var client = new KitsuApiClient("http://127.0.0.1:" + server.getAddress().getPort() + "/api", true,
                    "fixture@example.invalid", "fixture-password", "");
            assertTrue(client.configured());
            var ready = client.readiness();
            assertTrue(ready.get("online").getAsBoolean());
            assertEquals("1.1.8", ready.get("zouVersion").getAsString());
            assertEquals(1, client.projects().size());
            assertEquals(1, client.shots("project-1").size());
            assertEquals(1, client.tasks("project-1", "shot-1").size());
            assertEquals(1, client.taskStatuses().size());
            assertEquals("comment-1", client.addComment("task-1", "status-1", "review").get("id").getAsString());
            assertEquals("preview-1", client.createPreview("task-1", "comment-1", null).get("id").getAsString());
            var uploaded = client.uploadPreview("preview-1", new byte[]{0, 0, 0, 12, 'f', 't', 'y', 'p'},
                    "clip.mp4", "video/mp4");
            assertEquals("ready", uploaded.get("status").getAsString());
            assertEquals(1, uploads.get());
            assertEquals(1, client.comments("task-1").size());
            assertEquals("status-1", client.task("task-1").get("task_status_id").getAsString());
            assertTrue(seen.stream().filter(line -> line.startsWith("GET /api/data/projects"))
                    .allMatch(line -> line.endsWith("Bearer fixture-jwt")));
            assertFalse(ready.toString().contains("fixture-jwt"));
            assertFalse(seen.stream().anyMatch(line -> line.contains("fixture-password")));
        } finally {
            server.stop(0);
        }
    }

    @Test
    void commentsUseRealDataPathAnd404IsNotTreatedAsEmpty() throws Exception {
        var server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        var seen = new AtomicInteger();
        server.createContext("/api", exchange -> {
            String path = exchange.getRequestURI().getPath();
            byte[] body;
            if (path.equals("/api/auth/login")) {
                body = "{\"access_token\":\"fixture-jwt\"}".getBytes(StandardCharsets.UTF_8);
            } else if (path.equals("/api/")) {
                body = "{\"version\":\"1.1.8\"}".getBytes(StandardCharsets.UTF_8);
            } else if (path.equals("/api/data/tasks/task-1/comments")) {
                seen.incrementAndGet();
                exchange.sendResponseHeaders(404, 0);
                exchange.close();
                return;
            } else {
                exchange.sendResponseHeaders(404, 0);
                exchange.close();
                return;
            }
            exchange.sendResponseHeaders(200, body.length);
            exchange.getResponseBody().write(body);
            exchange.close();
        });
        server.start();
        try {
            var client = new KitsuApiClient("http://127.0.0.1:" + server.getAddress().getPort() + "/api", true,
                    "fixture@example.invalid", "fixture-password", "");
            assertEquals("1.1.8", client.version().get("version").getAsString());
            var error = assertThrows(BusinessException.class, () -> client.comments("task-1"));
            assertEquals(404, error.getStatus());
            assertEquals(1, seen.get());
        } finally {
            server.stop(0);
        }
    }

    @Test
    void unauthorizedLoginIsVisibleOnceAndDoesNotRecurse() throws Exception {
        var server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        var calls = new AtomicInteger();
        server.createContext("/api/auth/login", exchange -> {
            calls.incrementAndGet();
            byte[] body = "{\"message\":\"invalid credentials\"}".getBytes(StandardCharsets.UTF_8);
            exchange.sendResponseHeaders(401, body.length);
            exchange.getResponseBody().write(body);
            exchange.close();
        });
        server.start();
        try {
            var client = new KitsuApiClient("http://127.0.0.1:" + server.getAddress().getPort() + "/api", true,
                    "bad@example.invalid", "bad-password", "");
            var ready = client.readiness();
            assertFalse(ready.get("online").getAsBoolean());
            assertTrue(ready.get("message").getAsString().contains("login rejected")
                    || ready.get("message").getAsString().contains("Kitsu"));
            assertEquals(1, calls.get());
        } finally {
            server.stop(0);
        }
    }

    @Test
    void disabledClientNeverCallsUpstream() {
        var client = new KitsuApiClient("", false, "", "", "");
        assertFalse(client.configured());
        assertFalse(client.readiness().get("online").getAsBoolean());
        assertThrows(BusinessException.class, client::projects);
    }
}
