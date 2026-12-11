package cn.creator.workbench.service;

import com.google.gson.JsonParser;
import com.sun.net.httpserver.HttpServer;
import org.junit.jupiter.api.Test;

import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;

import static org.junit.jupiter.api.Assertions.*;

class HuobaoClientTest {
    @Test
    void officialEnvelopeRoutesAndVersionAreReadWithoutLeakingToken() throws Exception {
        var server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        var seen = new ArrayList<String>();
        byte[] mp4 = {0, 0, 0, 12, 'f', 't', 'y', 'p', 'i', 's', 'o', 'm'};
        server.createContext("/api/v1", exchange -> {
            String path = exchange.getRequestURI().getPath();
            String query = exchange.getRequestURI().getQuery();
            seen.add(exchange.getRequestMethod() + " " + path + (query == null ? "" : "?" + query)
                    + " " + exchange.getRequestHeaders().getFirst("Authorization"));
            byte[] body;
            if (path.equals("/api/v1/health")) {
                body = "{\"status\":\"ok\",\"version\":\"5.0.5\"}".getBytes(StandardCharsets.UTF_8);
            } else if (path.equals("/api/v1/dramas")) {
                body = "{\"code\":200,\"data\":{\"items\":[{\"id\":1,\"title\":\"测试剧本\"}]},\"message\":\"success\"}".getBytes(StandardCharsets.UTF_8);
            } else if (path.equals("/api/v1/dramas/1")) {
                body = "{\"code\":200,\"data\":{\"id\":1,\"episodes\":[{\"id\":10,\"episode_number\":2,\"title\":\"第二集\"}]}}".getBytes(StandardCharsets.UTF_8);
            } else if (path.equals("/api/v1/episodes/10/storyboards")) {
                body = "{\"code\":200,\"data\":[{\"id\":100,\"storyboard_number\":1,\"duration\":3,\"description\":\"动作\"}]}".getBytes(StandardCharsets.UTF_8);
            } else if (path.startsWith("/api/v1/episodes/10/")) {
                body = "{\"code\":200,\"data\":[]}".getBytes(StandardCharsets.UTF_8);
            } else if (path.equals("/api/v1/storyboards") && exchange.getRequestMethod().equals("POST")) {
                var request = JsonParser.parseString(new String(exchange.getRequestBody().readAllBytes(), StandardCharsets.UTF_8)).getAsJsonObject();
                assertEquals(10, request.get("episode_id").getAsInt());
                body = "{\"code\":201,\"data\":{\"id\":101,\"storyboard_number\":1},\"message\":\"created\"}".getBytes(StandardCharsets.UTF_8);
                exchange.sendResponseHeaders(201, body.length);
                exchange.getResponseBody().write(body);
                exchange.close();
                return;
            } else if (path.equals("/api/v1/storyboards/101")) {
                body = "{\"code\":200,\"data\":null,\"message\":\"success\"}".getBytes(StandardCharsets.UTF_8);
            } else if (path.equals("/static/clip.mp4")) {
                body = mp4;
            } else {
                body = "{\"code\":404,\"message\":\"missing\"}".getBytes(StandardCharsets.UTF_8);
                exchange.sendResponseHeaders(404, body.length);
                exchange.getResponseBody().write(body);
                exchange.close();
                return;
            }
            exchange.sendResponseHeaders(200, body.length);
            exchange.getResponseBody().write(body);
            exchange.close();
        });
        server.createContext("/static", exchange -> {
            exchange.getResponseHeaders().add("Content-Type", "video/mp4");
            exchange.sendResponseHeaders(200, mp4.length);
            exchange.getResponseBody().write(mp4);
            exchange.close();
        });
        server.start();
        try {
            var client = new HuobaoClient("http://127.0.0.1:" + server.getAddress().getPort(), true, "fixture-token");
            assertTrue(client.configured());
            assertEquals("5.0.5", client.health().get("version").getAsString());
            assertEquals(1, client.dramas().size());
            assertEquals(2, client.episodes("1").get(0).getAsJsonObject().get("episode_number").getAsInt());
            assertEquals(100, client.storyboards("10").get(0).getAsJsonObject().get("id").getAsInt());
            var create = new com.google.gson.JsonObject();
            create.addProperty("episode_id", 10);
            create.addProperty("storyboard_number", 1);
            assertEquals(101, client.createStoryboard(create).get("id").getAsInt());
            client.updateStoryboard("101", new com.google.gson.JsonObject());
            assertArrayEquals(mp4, client.downloadVideo("/static/clip.mp4"));
            assertThrows(BusinessException.class, () -> client.downloadVideo("https://evil.example/static/clip.mp4"));
            assertThrows(BusinessException.class, () -> client.downloadVideo("/api/v1/dramas"));
            assertTrue(seen.stream().allMatch(line -> line.endsWith("Bearer fixture-token")));
            assertFalse(seen.stream().anyMatch(line -> line.contains("fixture-token") && !line.endsWith("Bearer fixture-token")));
        } finally {
            server.stop(0);
        }
    }

    @Test
    void disabledClientAndUnsafeOriginsNeverPretendOnline() {
        var client = new HuobaoClient("", false, "");
        assertFalse(client.configured());
        assertThrows(BusinessException.class, client::health);
        assertThrows(IllegalArgumentException.class,
                () -> new HuobaoClient("https://name:secret@example.invalid", true, ""));
        assertThrows(IllegalArgumentException.class,
                () -> new HuobaoClient("https://example.invalid/subpath", true, ""));
    }
}
