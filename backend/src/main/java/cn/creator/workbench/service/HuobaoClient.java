package cn.creator.workbench.service;

import com.google.gson.*;
import org.springframework.beans.factory.annotation.Autowired;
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
import java.util.Set;

/**
 * 火宝短剧 v5.0.5 官方 HTTP API 客户端。
 *
 * <p>只访问部署者登记的单一 origin；认证令牌仅从进程环境读取，不写入工作区、日志或响应。
 * 端点和 envelope 以官方 backend/src/routes 与 utils/response.ts 为准：
 * {code,data,message}，健康检查为 {status,version}。</p>
 */
@Component
public class HuobaoClient {
    static final String EXPECTED_VERSION = "5.0.5";
    private static final int MAX_BYTES = 2 * 1024 * 1024;
    private static final int MAX_MEDIA_BYTES = 50 * 1024 * 1024;
    private final HttpClient http = HttpClient.newBuilder()
            .connectTimeout(Duration.ofSeconds(3))
            .followRedirects(HttpClient.Redirect.NEVER)
            .build();
    private final String endpoint;
    private final boolean enabled;
    private final String token;

    @Autowired
    public HuobaoClient(@Value("${workbench.huobao-url:}") String endpoint,
                        @Value("${workbench.huobao-enabled:false}") boolean enabled) {
        this(endpoint, enabled, System.getenv().getOrDefault("CREATOR_HUOBAO_TOKEN", ""));
    }

    HuobaoClient(String endpoint, boolean enabled, String token) {
        String configured = System.getenv().getOrDefault("CREATOR_HUOBAO_URL", endpoint == null ? "" : endpoint);
        this.endpoint = normalize(configured);
        this.enabled = enabled && !this.endpoint.isBlank();
        this.token = token == null ? "" : token.strip();
    }

    private static String normalize(String value) {
        if (value == null || value.isBlank()) return "";
        var uri = URI.create(value.strip().replaceAll("/+$", ""));
        if (!Set.of("http", "https").contains(uri.getScheme()) || uri.getHost() == null
                || uri.getUserInfo() != null || uri.getQuery() != null || uri.getFragment() != null
                || !(uri.getPath() == null || uri.getPath().isEmpty() || uri.getPath().equals("/"))) {
            throw new IllegalArgumentException("火宝地址必须是部署者登记的 HTTP(S) origin");
        }
        return uri.toString().replaceAll("/+$", "");
    }

    public boolean configured() {
        return enabled;
    }

    public String endpoint() {
        return endpoint;
    }

    public JsonObject health() {
        requireConfigured();
        return raw("GET", "/api/v1/health", null).getAsJsonObject();
    }

    /** 只读就绪探测：上游创建剧集要求至少一项启用的图片和视频配置。 */
    public JsonArray aiConfigs(String serviceType) {
        return callArray("GET", "/api/v1/ai-configs?service_type=" + id(serviceType, "服务类型"), null);
    }

    public JsonArray dramas() {
        var data = callObject("GET", "/api/v1/dramas?page=1&page_size=200", null);
        var items = data.getAsJsonArray("items");
        return items == null ? new JsonArray() : items.deepCopy();
    }

    /** 官方没有 GET /episodes 列表；剧集随 GET /dramas/{id} 的 data.episodes 返回。 */
    public JsonArray episodes(String dramaId) {
        var data = callObject("GET", "/api/v1/dramas/" + id(dramaId, "剧集所属剧本"), null);
        var episodes = data.getAsJsonArray("episodes");
        return episodes == null ? new JsonArray() : episodes.deepCopy();
    }

    public JsonObject drama(String dramaId) {
        return callObject("GET", "/api/v1/dramas/" + id(dramaId, "剧本"), null);
    }

    public JsonArray storyboards(String episodeId) {
        return callArray("GET", "/api/v1/episodes/" + id(episodeId, "剧集") + "/storyboards", null);
    }

    public JsonArray characters(String episodeId) {
        return callArray("GET", "/api/v1/episodes/" + id(episodeId, "剧集") + "/characters", null);
    }

    public JsonArray scenes(String episodeId) {
        return callArray("GET", "/api/v1/episodes/" + id(episodeId, "剧集") + "/scenes", null);
    }

    public JsonArray props(String episodeId) {
        return callArray("GET", "/api/v1/episodes/" + id(episodeId, "剧集") + "/props", null);
    }

    /** 上游 POST 只接受部分字段；丰富字段须随后 PUT 到同一镜头。 */
    public JsonObject createStoryboard(JsonObject body) {
        return callObject("POST", "/api/v1/storyboards", body);
    }

    public void updateStoryboard(String storyboardId, JsonObject body) {
        var root = raw("PUT", "/api/v1/storyboards/" + id(storyboardId, "分镜"), body);
        if (!root.isJsonObject() || !root.getAsJsonObject().has("code")
                || root.getAsJsonObject().get("code").getAsInt() != 200) {
            throw new BusinessException(503, "火宝更新分镜未返回成功 envelope");
        }
    }

    /** 仅允许同源 /static 媒体或部署者登记 origin 下的绝对地址，拒绝任意 URL 下载。 */
    public void updateEpisode(String episodeId, JsonObject body) {
        var root = raw("PUT", "/api/v1/episodes/" + id(episodeId, "剧集"), body);
        if (!root.isJsonObject() || !root.getAsJsonObject().has("code")
                || root.getAsJsonObject().get("code").getAsInt() != 200) {
            throw new BusinessException(503, "火宝更新剧集脚本未返回成功 envelope");
        }
    }

    public byte[] downloadVideo(String rawUrl) {
        requireConfigured();
        URI url = mediaUri(rawUrl);
        try {
            var request = requestBuilder(url).GET().build();
            var response = http.send(request, HttpResponse.BodyHandlers.ofInputStream());
            try (var in = response.body()) {
                if (response.statusCode() == 401 || response.statusCode() == 403) {
                    throw new BusinessException(503, "火宝媒体认证失败，请核对部署令牌");
                }
                if (response.statusCode() < 200 || response.statusCode() >= 300) {
                    throw new BusinessException(503, "火宝媒体下载失败，请核对原始镜头");
                }
                var type = response.headers().firstValue("Content-Type").orElse("").split(";")[0].toLowerCase();
                if (!Set.of("video/mp4", "application/octet-stream").contains(type)) {
                    throw new BusinessException(409, "火宝返回的原件不是 MP4 视频");
                }
                byte[] bytes = in.readNBytes(MAX_MEDIA_BYTES + 1);
                if (bytes.length > MAX_MEDIA_BYTES) throw new BusinessException(413, "火宝视频超过 50MB 素材上限");
                if (bytes.length < 12 || bytes[4] != 'f' || bytes[5] != 't' || bytes[6] != 'y' || bytes[7] != 'p') {
                    throw new BusinessException(409, "火宝返回的原件不是有效 MP4");
                }
                return bytes;
            }
        } catch (BusinessException e) {
            throw e;
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            throw new BusinessException(503, "火宝媒体下载被中断，请核对原镜头");
        } catch (IOException | IllegalArgumentException e) {
            throw new BusinessException(503, "火宝媒体下载失败，请核对原镜头");
        }
    }

    private URI mediaUri(String rawUrl) {
        if (rawUrl == null || rawUrl.isBlank()) throw new BusinessException(409, "火宝镜头没有可导入的视频地址");
        URI base = URI.create(endpoint);
        URI value = URI.create(rawUrl);
        URI resolved = value.isAbsolute() ? value : base.resolve(value);
        int basePort = base.getPort() >= 0 ? base.getPort() : "https".equalsIgnoreCase(base.getScheme()) ? 443 : 80;
        int resolvedPort = resolved.getPort() >= 0 ? resolved.getPort()
                : "https".equalsIgnoreCase(resolved.getScheme()) ? 443 : 80;
        boolean sameOrigin = resolved.getScheme() != null && resolved.getScheme().equalsIgnoreCase(base.getScheme())
                && resolved.getHost() != null && resolved.getHost().equalsIgnoreCase(base.getHost())
                && resolvedPort == basePort;
        if (!sameOrigin || resolved.getUserInfo() != null || resolved.getFragment() != null
                || !resolved.getPath().startsWith("/static/")) {
            throw new BusinessException(409, "火宝镜头地址不在登记的媒体源内");
        }
        return resolved;
    }

    private HttpRequest.Builder requestBuilder(URI uri) {
        var builder = HttpRequest.newBuilder(uri).timeout(Duration.ofSeconds(15));
        if (!token.isBlank()) builder.header("Authorization", "Bearer " + token);
        return builder;
    }

    private JsonObject callObject(String method, String path, JsonObject body) {
        var value = call(method, path, body);
        if (!value.isJsonObject()) throw new BusinessException(503, "火宝响应格式无效");
        return value.getAsJsonObject();
    }

    private JsonArray callArray(String method, String path, JsonObject body) {
        var value = call(method, path, body);
        if (!value.isJsonArray()) throw new BusinessException(503, "火宝响应格式无效");
        return value.getAsJsonArray();
    }

    private JsonElement call(String method, String path, JsonObject body) {
        var root = raw(method, path, body);
        if (!root.isJsonObject()) throw new BusinessException(503, "火宝响应格式无效");
        var object = root.getAsJsonObject();
        if (object.has("code") && object.has("data")) return object.get("data");
        throw new BusinessException(503, "火宝响应缺少统一 envelope");
    }

    private JsonElement raw(String method, String path, JsonObject body) {
        requireConfigured();
        var uri = URI.create(endpoint + path);
        var builder = requestBuilder(uri).header("Accept", "application/json");
        if (body != null) builder.header("Content-Type", "application/json");
        builder.method(method, body == null ? HttpRequest.BodyPublishers.noBody()
                : HttpRequest.BodyPublishers.ofString(body.toString(), StandardCharsets.UTF_8));
        try {
            var response = http.send(builder.build(), HttpResponse.BodyHandlers.ofInputStream());
            try (var in = response.body()) {
                int status = response.statusCode();
                byte[] bytes = in.readNBytes(MAX_BYTES + 1);
                if (bytes.length > MAX_BYTES) throw new BusinessException(413, "火宝响应过大");
                if (status == 401 || status == 403) throw new BusinessException(503, "火宝认证失败，请核对部署令牌");
                if (status == 404) throw new BusinessException(404, "火宝资源不存在或未绑定");
                if (status < 200 || status >= 300) throw new BusinessException(503, "火宝接口暂不可用，请核对原服务");
                return JsonParser.parseString(new String(bytes, StandardCharsets.UTF_8));
            }
        } catch (BusinessException e) {
            throw e;
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            throw new BusinessException(503, "火宝请求被中断，请核对原服务");
        } catch (IOException | JsonParseException e) {
            throw new BusinessException(503, "火宝连接或响应失败，请核对原服务");
        }
    }

    private void requireConfigured() {
        if (!configured()) throw new BusinessException(503, "火宝短剧未配置或未启用，请按部署说明登记地址与令牌");
    }

    static String id(String value, String label) {
        if (value == null || !value.matches("[A-Za-z0-9_-]{1,100}")) {
            throw new BusinessException(400, label + "编号无效");
        }
        return URLEncoder.encode(value, StandardCharsets.UTF_8).replace("+", "%20");
    }
}
