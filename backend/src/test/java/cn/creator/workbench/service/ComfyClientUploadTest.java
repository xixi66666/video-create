package cn.creator.workbench.service;

import com.sun.net.httpserver.HttpServer;
import java.io.IOException;
import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import java.util.regex.Pattern;
import org.junit.jupiter.api.Test;
import static org.junit.jupiter.api.Assertions.*;

class ComfyClientUploadTest {
    @Test void acceptsImageAudioAndVideoReferenceExtensions() throws Exception {
        var server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        try {
            server.createContext("/upload/image", exchange -> {
                String body = new String(exchange.getRequestBody().readAllBytes(), StandardCharsets.ISO_8859_1);
                var matcher = Pattern.compile("filename=\"([^\"]+)\"").matcher(body);
                String name = matcher.find() ? matcher.group(1) : "";
                byte[] reply = ("{\"name\":\"" + name + "\",\"type\":\"input\",\"subfolder\":\"\"}").getBytes(StandardCharsets.UTF_8);
                exchange.getResponseHeaders().add("Content-Type", "application/json");
                exchange.sendResponseHeaders(200, reply.length);
                exchange.getResponseBody().write(reply);
                exchange.close();
            });
            server.start();
            var client = new ComfyClient("http://127.0.0.1:" + server.getAddress().getPort());
            String sha = "a".repeat(64);
            client.uploadReference("creator-ref-" + sha + ".mp4", new byte[]{1, 2, 3});
            client.uploadReference("creator-ref-" + sha + ".webm", new byte[]{4, 5, 6});
            assertThrows(IOException.class, () -> client.uploadReference("creator-ref-" + sha + ".txt", new byte[]{7}));
        } finally {
            server.stop(0);
        }
    }
}
