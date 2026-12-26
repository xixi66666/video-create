package cn.creator.workbench.service;

import com.google.gson.JsonObject;
import com.google.gson.JsonParser;
import com.sun.net.httpserver.HttpExchange;
import com.sun.net.httpserver.HttpServer;
import org.junit.jupiter.api.Test;

import java.io.IOException;
import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;
import java.util.Set;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicReference;

import static org.junit.jupiter.api.Assertions.*;

class MusicWorkerClientTest {
    private static JsonObject params() {
        return JsonParser.parseString("""
            {"prompt":"古风配乐","lyrics":"","instrumental":true,"duration":30}
            """).getAsJsonObject();
    }

    private static void respond(HttpExchange exchange, int status, String body) throws IOException {
        byte[] bytes = body.getBytes(StandardCharsets.UTF_8);
        exchange.sendResponseHeaders(status, bytes.length);
        try (var out = exchange.getResponseBody()) {
            out.write(bytes);
        }
    }

    @Test void disabledConfigurationIsSafeAndRejectsDirectRequests() {
        var client = new MusicWorkerClient("", 1000, 1000, 1000);
        assertFalse(client.configured());
        var health = client.health();
        assertFalse(health.get("ready").getAsBoolean());
        assertFalse(health.get("message").getAsString().isBlank());
        assertEquals(503, assertThrows(BusinessException.class, () -> client.submit(params())).getStatus());
        assertEquals(503, assertThrows(BusinessException.class, () -> client.status("job_1")).getStatus());
        assertEquals(503, assertThrows(BusinessException.class, () -> client.audio("job_1")).getStatus());
        assertThrows(IllegalArgumentException.class, () -> new MusicWorkerClient("https://user:secret@example.invalid", 1000, 1000, 1000));
        assertThrows(IllegalArgumentException.class, () -> new MusicWorkerClient("ftp://127.0.0.1:8197", 1000, 1000, 1000));
        assertThrows(IllegalArgumentException.class, () -> new MusicWorkerClient("http://127.0.0.1:8197/?x=1", 1000, 1000, 1000));
        assertThrows(IllegalArgumentException.class, () -> new MusicWorkerClient("http://", 1000, 1000, 1000));
    }

    @Test void healthPropagatesWorkerStateAndNeverThrows() throws Exception {
        var body = new AtomicReference<>("{\"ready\":true,\"message\":\"ACE-Step 1.5 已就绪\"}");
        var status = new AtomicInteger(200);
        var server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        server.createContext("/health", exchange -> respond(exchange, status.get(), body.get()));
        server.start();
        try {
            var client = new MusicWorkerClient("http://127.0.0.1:" + server.getAddress().getPort() + "/", 1000, 1000, 1000);
            assertTrue(client.configured());
            var ready = client.health();
            assertTrue(ready.get("ready").getAsBoolean());
            assertEquals("ACE-Step 1.5 已就绪", ready.get("message").getAsString());
            body.set("{\"ready\":false,\"message\":\"模型尚未就绪\"}");
            var notReady = client.health();
            assertFalse(notReady.get("ready").getAsBoolean());
            assertEquals("模型尚未就绪", notReady.get("message").getAsString());
            status.set(500);
            var failed = client.health();
            assertFalse(failed.get("ready").getAsBoolean());
            assertTrue(failed.get("message").getAsString().contains("500"));
            status.set(200);
            body.set("not-json");
            assertFalse(client.health().get("ready").getAsBoolean());
            body.set("{\"ready\":\"yes\"}");
            assertFalse(client.health().get("ready").getAsBoolean());
        } finally {
            server.stop(0);
        }
    }

    @Test void submitSendsOnlyFourParametersAndValidatesWorkerId() throws Exception {
        var seen = new ArrayList<String>();
        var response = new AtomicReference<>("{\"id\":\"ace_job-1\"}");
        var status = new AtomicInteger(200);
        var server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        server.createContext("/jobs", exchange -> {
            String body = new String(exchange.getRequestBody().readAllBytes(), StandardCharsets.UTF_8);
            seen.add(exchange.getRequestMethod() + " " + exchange.getRequestURI().getPath());
            seen.add(exchange.getRequestHeaders().getFirst("Content-Type"));
            seen.add(body);
            respond(exchange, status.get(), response.get());
        });
        server.start();
        try {
            var client = new MusicWorkerClient("http://127.0.0.1:" + server.getAddress().getPort(), 1000, 1000, 1000);
            var input = params().deepCopy();
            input.addProperty("projectId", "project_x");
            input.addProperty("lyrics", "");
            assertEquals("ace_job-1", client.submit(input));
            assertTrue(seen.get(0).equals("POST /jobs"));
            assertTrue(seen.get(1).startsWith("application/json"));
            var sent = JsonParser.parseString(seen.get(2)).getAsJsonObject();
            assertEquals(Set.of("prompt", "lyrics", "instrumental", "duration"), sent.keySet());
            assertEquals("古风配乐", sent.get("prompt").getAsString());
            assertEquals("", sent.get("lyrics").getAsString());
            assertTrue(sent.get("instrumental").getAsBoolean());
            assertEquals(30, sent.get("duration").getAsInt());

            for (String bad : List.of("{\"id\":\"../bad\"}", "{\"id\":\"\"}", "{\"id\":\"a b\"}", "{\"id\":123}", "{}", "[]")) {
                response.set(bad);
                assertEquals(502, assertThrows(BusinessException.class, () -> client.submit(params())).getStatus(), bad);
            }
            response.set("{\"id\":\"" + "a".repeat(129) + "\"}");
            assertEquals(502, assertThrows(BusinessException.class, () -> client.submit(params())).getStatus());
            response.set("{\"id\":\"ok\"}");
            status.set(500);
            assertEquals(503, assertThrows(BusinessException.class, () -> client.submit(params())).getStatus());
        } finally {
            server.stop(0);
        }
    }

    @Test void statusAndAudioAreValidatedBoundedAndRejectUnsafeIds() throws Exception {
        var jobStatus = new AtomicReference<>("{\"status\":\"RUNNING\",\"message\":\"正在合成\"}");
        var jobStatusCode = new AtomicInteger(200);
        var audio = new AtomicReference<>(new byte[]{'I', 'D', '3', 1, 2, 3});
        var audioCode = new AtomicInteger(200);
        var requests = new AtomicInteger();
        var server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        server.createContext("/jobs/", exchange -> {
            requests.incrementAndGet();
            String path = exchange.getRequestURI().getPath();
            if (path.equals("/jobs/ace_1/audio")) {
                byte[] bytes = audio.get();
                exchange.sendResponseHeaders(audioCode.get(), bytes.length == 0 ? -1 : bytes.length);
                try (var out = exchange.getResponseBody()) {
                    if (bytes.length > 0) out.write(bytes);
                }
                exchange.close();
            } else if (path.equals("/jobs/ace_1")) {
                respond(exchange, jobStatusCode.get(), jobStatus.get());
            } else {
                respond(exchange, 404, "{}");
            }
        });
        server.start();
        try {
            var client = new MusicWorkerClient("http://127.0.0.1:" + server.getAddress().getPort(), 1000, 2000, 5000);
            var running = client.status("ace_1");
            assertEquals("RUNNING", running.get("status").getAsString());
            assertEquals("正在合成", running.get("message").getAsString());
            jobStatus.set("{\"status\":\"FAILED\"}");
            assertEquals("FAILED", client.status("ace_1").get("status").getAsString());
            jobStatus.set("{\"status\":\"PENDING\",\"message\":\"x\"}");
            assertEquals(502, assertThrows(BusinessException.class, () -> client.status("ace_1")).getStatus());
            jobStatus.set("{\"status\":\"RUNNING\",\"message\":123}");
            assertEquals(502, assertThrows(BusinessException.class, () -> client.status("ace_1")).getStatus());
            jobStatus.set("{\"status\":\"RUNNING\"}");
            jobStatusCode.set(500);
            assertEquals(503, assertThrows(BusinessException.class, () -> client.status("ace_1")).getStatus());

            assertArrayEquals(audio.get(), client.audio("ace_1"));
            audio.set(new byte[0]);
            assertEquals(502, assertThrows(BusinessException.class, () -> client.audio("ace_1")).getStatus());
            audioCode.set(404);
            audio.set(new byte[]{1});
            assertEquals(404, assertThrows(BusinessException.class, () -> client.audio("ace_1")).getStatus());

            int before = requests.get();
            for (String unsafe : List.of("", "../other", "a/b", "a b", "a".repeat(129), "id?x=1")) {
                assertThrows(BusinessException.class, () -> client.status(unsafe), unsafe);
                assertThrows(BusinessException.class, () -> client.audio(unsafe), unsafe);
            }
            assertEquals(before, requests.get(), "非法 Worker 编号不得发起 HTTP 请求");

            audioCode.set(200);
            audio.set(new byte[50 * 1024 * 1024 + 1]);
            assertEquals(413, assertThrows(BusinessException.class, () -> client.audio("ace_1")).getStatus());
        } finally {
            server.stop(0);
        }
    }

    @Test void redirectsAreRejectedAndRequestsAreTimeBounded() throws Exception {
        var redirectTargetHits = new AtomicInteger();
        var target = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        target.createContext("/", exchange -> {
            redirectTargetHits.incrementAndGet();
            respond(exchange, 200, "{\"id\":\"redirected\"}");
        });
        target.start();
        var redirect = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        redirect.createContext("/", exchange -> {
            exchange.getResponseHeaders().add("Location", "http://127.0.0.1:" + target.getAddress().getPort() + "/jobs");
            exchange.sendResponseHeaders(302, -1);
            exchange.close();
        });
        redirect.start();
        var slow = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        slow.createContext("/", exchange -> {
            try {
                Thread.sleep(1500);
            } catch (InterruptedException ignored) {
                Thread.currentThread().interrupt();
            }
            respond(exchange, 200, "{\"ready\":true,\"status\":\"RUNNING\",\"message\":\"ok\"}");
        });
        slow.start();
        try {
            var redirectClient = new MusicWorkerClient("http://127.0.0.1:" + redirect.getAddress().getPort(), 1000, 1000, 1000);
            assertEquals(502, assertThrows(BusinessException.class, () -> redirectClient.submit(params())).getStatus());
            assertEquals(0, redirectTargetHits.get(), "302 重定向不得被跟随");

            var slowClient = new MusicWorkerClient("http://127.0.0.1:" + slow.getAddress().getPort(), 500, 300, 300);
            long started = System.nanoTime();
            var health = slowClient.health();
            long healthElapsedMs = (System.nanoTime() - started) / 1_000_000;
            assertFalse(health.get("ready").getAsBoolean());
            assertTrue(healthElapsedMs < 1200, "健康检查须限时，实际 " + healthElapsedMs + "ms");
            started = System.nanoTime();
            assertThrows(BusinessException.class, () -> slowClient.status("ace_1"));
            long statusElapsedMs = (System.nanoTime() - started) / 1_000_000;
            assertTrue(statusElapsedMs < 1200, "状态查询须限时，实际 " + statusElapsedMs + "ms");
        } finally {
            redirect.stop(0);
            target.stop(0);
            slow.stop(0);
        }
    }

    @Test void separatesTemporaryOutagesFromDefinitiveWorkerFailures() throws Exception {
        var code = new AtomicInteger(200);
        var body = new AtomicReference<>("{\"status\":\"RUNNING\",\"message\":\"生成中\"}");
        var server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        server.createContext("/jobs/ace_1", exchange -> respond(exchange, code.get(), body.get()));
        server.start();
        try {
            var client = new MusicWorkerClient("http://127.0.0.1:" + server.getAddress().getPort(), 500, 1000, 1000);
            for (int status : new int[]{408, 429, 500, 502, 503, 504}) {
                code.set(status);
                var error = assertThrows(BusinessException.class, () -> client.status("ace_1"));
                assertTrue(MusicWorkerClient.retryable(error), "HTTP " + status + " 应视为暂时故障");
            }
            for (int status : new int[]{302, 400, 404, 409, 413, 422}) {
                code.set(status);
                var error = assertThrows(BusinessException.class, () -> client.status("ace_1"));
                assertFalse(MusicWorkerClient.retryable(error), "HTTP " + status + " 应视为明确失败");
            }
            code.set(200);
            body.set("not-json");
            assertFalse(MusicWorkerClient.retryable(assertThrows(BusinessException.class, () -> client.status("ace_1"))));
            body.set("{\"status\":\"PENDING\",\"message\":\"未知状态\"}");
            assertFalse(MusicWorkerClient.retryable(assertThrows(BusinessException.class, () -> client.status("ace_1"))));
        } finally {
            server.stop(0);
        }
        int closedPort;
        try (var socket = new java.net.ServerSocket(0)) {
            closedPort = socket.getLocalPort();
        }
        var offline = new MusicWorkerClient("http://127.0.0.1:" + closedPort, 300, 300, 300);
        assertTrue(MusicWorkerClient.retryable(assertThrows(BusinessException.class, () -> offline.status("ace_1"))), "连接失败应可重试");
        assertTrue(MusicWorkerClient.retryable(new BusinessException(503, "模拟网络超时")));
        assertTrue(MusicWorkerClient.retryable(new BusinessException(504, "模拟网关超时")));
        assertTrue(MusicWorkerClient.retryable(new BusinessException(500, "模拟上游错误")));
        assertFalse(MusicWorkerClient.retryable(new BusinessException(400, "模拟参数错误")));
        assertFalse(MusicWorkerClient.retryable(new BusinessException(404, "模拟未知任务")));
        assertFalse(MusicWorkerClient.retryable(new BusinessException(413, "模拟超限")));
    }
}
