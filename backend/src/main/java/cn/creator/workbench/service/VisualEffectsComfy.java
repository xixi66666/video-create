package cn.creator.workbench.service;

import com.google.gson.*;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;

import java.io.IOException;
import java.net.URI;
import java.net.URLEncoder;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.util.*;

/** 视觉特效模块专用的受限本机 ComfyUI 适配：仅回环地址，PNG 输出按白名单读取并校验容器头。 */
@Component
public class VisualEffectsComfy {
    private final URI endpoint;
    private final HttpClient client = HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(2))
            .followRedirects(HttpClient.Redirect.NEVER).build();

    public VisualEffectsComfy(@Value("${workbench.comfy.url:http://127.0.0.1:8192}") String url) {
        try {
            URI candidate = URI.create(url);
            if (!"http".equals(candidate.getScheme()) || !"127.0.0.1".equals(candidate.getHost())
                    || candidate.getPort() < 1 || candidate.getPort() > 65535
                    || candidate.getUserInfo() != null || candidate.getQuery() != null || candidate.getFragment() != null
                    || !(candidate.getPath().isEmpty() || candidate.getPath().equals("/"))) throw new IllegalArgumentException();
            this.endpoint = candidate;
        } catch (Exception e) {
            throw new IllegalArgumentException("ComfyUI 地址必须为本机 HTTP 回环地址及端口");
        }
    }

    public byte[] downloadPng(String filename, String subfolder, int maxBytes) throws IOException, InterruptedException {
        if (filename == null || !filename.matches("[a-zA-Z0-9_. -]{1,200}\\.png") || filename.contains("..")
                || subfolder == null || subfolder.length() > 200 || subfolder.contains("\\") || subfolder.startsWith("/")
                || Arrays.stream(subfolder.split("/", -1)).anyMatch(s -> s.equals("..") || s.equals("."))) {
            throw new IOException("输出文件名无效");
        }
        String path = "/view?filename=" + enc(filename) + "&subfolder=" + enc(subfolder) + "&type=output";
        var request = HttpRequest.newBuilder(endpoint.resolve(path)).timeout(Duration.ofSeconds(60)).GET().build();
        var response = client.send(request, HttpResponse.BodyHandlers.ofInputStream());
        try (var in = response.body()) {
            if (response.statusCode() != 200) throw new IOException("候选图片暂不可读取");
            byte[] bytes = in.readNBytes(maxBytes + 1);
            if (bytes.length > maxBytes) throw new BusinessException(413, "生成图片超过 50MB 素材上限");
            if (bytes.length < 8 || bytes[0] != (byte) 0x89 || bytes[1] != 'P' || bytes[2] != 'N' || bytes[3] != 'G'
                    || bytes[4] != 0x0d || bytes[5] != 0x0a || bytes[6] != 0x1a || bytes[7] != 0x0a) {
                throw new BusinessException(400, "生成文件不是有效的 PNG 图片");
            }
            return bytes;
        }
    }

    private static String enc(String value) {
        return URLEncoder.encode(value, StandardCharsets.UTF_8);
    }

    /** 逐节点核对 /object_info：缺节点、缺权重与参数不可用分开报告，缺任何一项都不标为可用。 */
    public Validation validate(JsonObject graph, JsonObject info, Map<String, String> weights) {
        return validate(graph, info, weights, false);
    }

    /** 预检只跳过受信上传槽位（LoadImage.image / LoadVideo.file）的上传前枚举，权重与其余枚举仍严格核对。 */
    public Validation validatePreUpload(JsonObject graph, JsonObject info, Map<String, String> weights) {
        return validate(graph, info, weights, true);
    }

    private Validation validate(JsonObject graph, JsonObject info, Map<String, String> weights, boolean skipUploadSlots) {
        var missingNodes = new LinkedHashSet<String>();
        var missingWeights = new LinkedHashSet<String>();
        var invalidParams = new LinkedHashSet<String>();
        for (var entry : graph.entrySet()) {
            String nodeId = entry.getKey();
            if (!entry.getValue().isJsonObject()) continue;
            var node = entry.getValue().getAsJsonObject();
            if (!node.has("class_type") || !node.get("class_type").isJsonPrimitive()) continue;
            String type = node.get("class_type").getAsString();
            if (!info.has(type) || !info.get(type).isJsonObject()) {
                missingNodes.add(type);
                continue;
            }
            var spec = info.getAsJsonObject(type);
            if (!spec.has("input") || !spec.get("input").isJsonObject()) continue;
            var fields = spec.getAsJsonObject("input");
            var inputs = node.has("inputs") && node.get("inputs").isJsonObject() ? node.getAsJsonObject("inputs") : new JsonObject();
            for (String section : List.of("required", "optional")) {
                if (!fields.has(section) || !fields.get(section).isJsonObject()) continue;
                for (var prop : fields.getAsJsonObject(section).entrySet()) {
                    var value = inputs.get(prop.getKey());
                    if (value == null || !value.isJsonPrimitive() || !prop.getValue().isJsonArray()) continue;
                    var args = prop.getValue().getAsJsonArray();
                    if (args.isEmpty() || !args.get(0).isJsonArray()) continue;
                    var options = args.get(0).getAsJsonArray();
                    boolean found = false;
                    for (var option : options) if (option.equals(value)) { found = true; break; }
                    if (found) continue;
                    String label = weights.get(nodeId + "/" + prop.getKey());
                    if (label != null) {
                        missingWeights.add(label + "（" + value.getAsString() + "）");
                        continue;
                    }
                    if (skipUploadSlots && trustedUploadSlot(type, prop.getKey(), value)) continue;
                    invalidParams.add(type + " / " + prop.getKey());
                }
            }
        }
        return new Validation(List.copyOf(missingNodes), List.copyOf(missingWeights), List.copyOf(invalidParams));
    }

    private static boolean trustedUploadSlot(String type, String input, JsonElement value) {
        boolean slot = ("LoadImage".equals(type) && "image".equals(input)) || ("LoadVideo".equals(type) && "file".equals(input));
        if (!slot || value == null || !value.isJsonPrimitive() || !value.getAsJsonPrimitive().isString()) return false;
        return value.getAsString().matches("creator-ref-[a-f0-9]{64}\\.(png|jpg|webp|mp4|webm)");
    }

    public record Validation(List<String> missingNodes, List<String> missingWeights, List<String> invalidParams) {
        public boolean empty() {
            return missingNodes.isEmpty() && missingWeights.isEmpty() && invalidParams.isEmpty();
        }
    }
}
