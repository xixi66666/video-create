package cn.creator.workbench.service;

import com.google.gson.*;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.net.URI;
import java.net.URLEncoder;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.util.Set;
import java.util.UUID;

/**
 * Kitsu 1.0.83 / Zou 1.1.8 官方 REST API 客户端。
 *
 * <p>认证优先使用进程环境中的 CREATOR_KITSU_TOKEN；否则用 CREATOR_KITSU_EMAIL /
 * CREATOR_KITSU_PASSWORD 登录并只在内存保留 access token。令牌不会返回浏览器或写库。</p>
 */
@Component
public class KitsuApiClient {
    static final String KITSU_VERSION = "1.0.83";
    static final String ZOU_VERSION = "1.1.8";
    private static final int MAX_BYTES = 2 * 1024 * 1024;
    private static final int MAX_UPLOAD_BYTES = 50 * 1024 * 1024;
    private final HttpClient http = HttpClient.newBuilder()
            .connectTimeout(Duration.ofSeconds(3))
            .followRedirects(HttpClient.Redirect.NEVER)
            .build();
    private final String apiBase;
    private final boolean enabled;
    private final String email;
    private final String password;
    private String accessToken;
    private String tokenSource;

    @Autowired
    public KitsuApiClient(@Value("${workbench.kitsu-url:}") String url,
                          @Value("${workbench.kitsu-enabled:false}") boolean enabled,
                          @Value("${workbench.kitsu-email:}") String email,
                          @Value("${workbench.kitsu-password:}") String password) {
        this(url, enabled,
                System.getenv().getOrDefault("CREATOR_KITSU_EMAIL", email),
                System.getenv().getOrDefault("CREATOR_KITSU_PASSWORD", password),
                System.getenv().getOrDefault("CREATOR_KITSU_TOKEN", ""));
    }

    KitsuApiClient(String url, boolean enabled, String email, String password, String token) {
        String configured = System.getenv().getOrDefault("CREATOR_KITSU_URL", url == null ? "" : url);
        this.apiBase = normalize(configured);
        this.enabled = enabled && !this.apiBase.isBlank();
        this.email = email == null ? "" : email.strip();
        this.password = password == null ? "" : password;
        this.accessToken = token == null ? "" : token.strip();
        this.tokenSource = accessToken.isBlank() ? "" : "ENV";
    }

    private static String normalize(String value) {
        if (value == null || value.isBlank()) return "";
        var uri = URI.create(value.strip().replaceAll("/+$", ""));
        if (!Set.of("http", "https").contains(uri.getScheme()) || uri.getHost() == null
                || uri.getUserInfo() != null || uri.getQuery() != null || uri.getFragment() != null) {
            throw new IllegalArgumentException("Kitsu 地址必须是部署者登记的 HTTP(S) origin");
        }
        String base = uri.toString().replaceAll("/+$", "");
        return base.endsWith("/api") ? base : base + "/api";
    }

    public boolean configured() {
        return enabled;
    }

    public String apiBase() {
        return apiBase;
    }

    public String uiBase() {
        return apiBase.endsWith("/api") ? apiBase.substring(0, apiBase.length() - 4) : apiBase;
    }

    public JsonObject version() {
        requireConfigured();
        login();
        var value = send(requestBuilder(URI.create(apiBase + "/")).GET().build());
        if (!value.isJsonObject()) throw new BusinessException(503, "Kitsu API root response is invalid");
        return value.getAsJsonObject();
    }

    public JsonArray projects() {
        return list("data/projects?limit=200");
    }

    public JsonArray shots(String projectId) {
        return list("data/projects/" + id(projectId, "Kitsu 项目") + "/shots?limit=500");
    }

    public JsonArray tasks(String projectId, String entityId) {
        return list("data/tasks?project_id=" + id(projectId, "Kitsu 项目")
                + "&entity_id=" + id(entityId, "Kitsu 镜头") + "&limit=200");
    }

    public JsonArray taskStatuses() {
        return list("data/task-status?limit=200");
    }

    public JsonArray comments(String taskId) {
        var value = get("data/tasks/" + id(taskId, "Kitsu 任务") + "/comments");
        if (!value.isJsonArray()) throw new BusinessException(503, "Kitsu comments response is invalid");
        return value.getAsJsonArray();
    }

    public JsonObject task(String taskId) {
        return get("data/tasks/" + id(taskId, "Kitsu 任务") + "/full").getAsJsonObject();
    }

    public JsonObject addComment(String taskId, String taskStatusId, String text) {
        var body = new JsonObject();
        body.addProperty("task_status_id", taskStatusId);
        body.addProperty("comment", text);
        body.add("checklist", new JsonArray());
        body.add("links", new JsonArray());
        return post("actions/tasks/" + id(taskId, "Kitsu 任务") + "/comment", body).getAsJsonObject();
    }

    public JsonObject createPreview(String taskId, String commentId, Integer revision) {
        var body = new JsonObject();
        if (revision != null) body.addProperty("revision", revision);
        return post("actions/tasks/" + id(taskId, "Kitsu 任务") + "/comments/"
                + id(commentId, "Kitsu 评论") + "/add-preview", body).getAsJsonObject();
    }

    /** 上传到已创建的原版 preview-file；no_job=true 让 Zou 在请求内完成转码，便于立即读回。 */
    public JsonObject uploadPreview(String previewId, byte[] bytes, String fileName, String mediaType) {
        requireConfigured();
        if (bytes.length == 0 || bytes.length > MAX_UPLOAD_BYTES) throw new BusinessException(413, "送审原件超过 50MB");
        String boundary = "----creator" + UUID.randomUUID().toString().replace("-", "");
        byte[] body = multipart(boundary, bytes, safeFileName(fileName), mediaType);
        var request = requestBuilder(URI.create(apiBase + "/pictures/preview-files/"
                + id(previewId, "Kitsu 预览") + "?no_job=true"))
                .header("Content-Type", "multipart/form-data; boundary=" + boundary)
                .POST(HttpRequest.BodyPublishers.ofByteArray(body))
                .build();
        return send(request).getAsJsonObject();
    }

    public JsonObject readiness() {
        var result = new JsonObject();
        result.addProperty("configured", configured());
        result.addProperty("online", false);
        result.addProperty("expectedKitsuVersion", KITSU_VERSION);
        result.addProperty("expectedZouVersion", ZOU_VERSION);
        if (configured()) result.addProperty("uiBase", uiBase());
        if (!configured()) {
            result.addProperty("message", "Kitsu/Zou 未配置或未启用，请按部署说明登记地址与认证");
            return result;
        }
        try {
            login();
            var version = version();
            if (version.has("version") && version.get("version").isJsonPrimitive()) {
                result.addProperty("zouVersion", version.get("version").getAsString());
            }
            projects();
            result.addProperty("online", true);
            result.addProperty("message", "Kitsu/Zou 已连接，可显式送审");
        } catch (BusinessException e) {
            result.addProperty("message", e.getMessage());
        } catch (RuntimeException e) {
            result.addProperty("message", "Kitsu/Zou 响应无法解析，请核对原服务");
        }
        return result;
    }

    private void login() {
        if (!accessToken.isBlank()) return;
        if (email.isBlank() || password.isBlank()) {
            throw new BusinessException(503, "Kitsu 认证缺失，请在部署环境提供令牌或账号环境变量");
        }
        var body = new JsonObject();
        body.addProperty("email", email);
        body.addProperty("password", password);
        var response = send(requestBuilder(URI.create(apiBase + "/auth/login"))
                .header("Content-Type", "application/json")
                .POST(HttpRequest.BodyPublishers.ofString(body.toString(), StandardCharsets.UTF_8)).build(), true)
                .getAsJsonObject();
        var token = response.get("access_token");
        if (token == null || !token.isJsonPrimitive() || token.getAsString().isBlank()) {
            throw new BusinessException(503, "Kitsu 登录未返回访问令牌");
        }
        accessToken = token.getAsString();
        tokenSource = "LOGIN";
    }

    private JsonElement get(String path) {
        login();
        var request = requestBuilder(URI.create(url(path))).GET().build();
        return send(request);
    }

    private JsonElement post(String path, JsonObject body) {
        login();
        var request = requestBuilder(URI.create(url(path)))
                .header("Content-Type", "application/json")
                .POST(HttpRequest.BodyPublishers.ofString(body.toString(), StandardCharsets.UTF_8)).build();
        return send(request);
    }

    private String url(String path) {
        String suffix = path.replaceAll("^/+", "");
        return suffix.isEmpty() ? apiBase : apiBase + "/" + suffix;
    }

    private JsonElement send(HttpRequest request) {
        return send(request, false);
    }

    private JsonElement send(HttpRequest request, boolean authAttempt) {
        requireConfigured();
        try {
            var response = http.send(request, HttpResponse.BodyHandlers.ofInputStream());
            try (var in = response.body()) {
                int status = response.statusCode();
                byte[] bytes = in.readNBytes(MAX_BYTES + 1);
                if (bytes.length > MAX_BYTES) throw new BusinessException(413, "Kitsu 响应过大");
                if (status == 401 && authAttempt) {
                    throw new BusinessException(503, "Kitsu login rejected; check the server-side account or token");
                }
                if (status == 401 && !"ENV".equals(tokenSource)) {
                    accessToken = "";
                    login();
                    throw new BusinessException(503, "Kitsu authentication was refreshed once; retry the operation");
                }
                if (status == 401 || status == 403) throw new BusinessException(503, "Kitsu 认证失败，请核对服务器凭据");
                if (status == 404) throw new BusinessException(404, "Kitsu 资源不存在或已删除");
                if (status == 413) throw new BusinessException(413, "Kitsu 拒绝超过大小限制的送审原件");
                if (status < 200 || status >= 300) {
                    throw new BusinessException(503, "Kitsu 接口暂不可用，请核对原服务");
                }
                if (bytes.length == 0) return JsonNull.INSTANCE;
                return JsonParser.parseString(new String(bytes, StandardCharsets.UTF_8));
            }
        } catch (BusinessException e) {
            throw e;
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            throw new BusinessException(503, "Kitsu 请求被中断，请核对原任务");
        } catch (IOException | JsonParseException e) {
            throw new BusinessException(503, "Kitsu 连接或响应失败，请核对原服务");
        }
    }

    private HttpRequest.Builder requestBuilder(URI uri) {
        var builder = HttpRequest.newBuilder(uri).timeout(Duration.ofSeconds(20));
        if (!accessToken.isBlank()) builder.header("Authorization", "Bearer " + accessToken);
        return builder;
    }

    private JsonArray list(String path) {
        JsonElement value;
        try {
            value = get(path);
        } catch (BusinessException e) {
            if (e.getStatus() != 404) throw e;
            return new JsonArray();
        }
        if (!value.isJsonArray()) {
            if (value.isJsonObject() && value.getAsJsonObject().has("data")
                    && value.getAsJsonObject().get("data").isJsonArray()) {
                return value.getAsJsonObject().getAsJsonArray("data");
            }
            throw new BusinessException(503, "Kitsu 列表响应格式无效");
        }
        return value.getAsJsonArray();
    }

    private static byte[] multipart(String boundary, byte[] bytes, String fileName, String mediaType) {
        try {
            var out = new ByteArrayOutputStream();
            out.write(("--" + boundary + "\r\n").getBytes(StandardCharsets.ISO_8859_1));
            out.write(("Content-Disposition: form-data; name=\"file\"; filename=\"" + fileName + "\"\r\n")
                    .getBytes(StandardCharsets.UTF_8));
            out.write(("Content-Type: " + mediaType + "\r\n\r\n").getBytes(StandardCharsets.ISO_8859_1));
            out.write(bytes);
            out.write(("\r\n--" + boundary + "--\r\n").getBytes(StandardCharsets.ISO_8859_1));
            return out.toByteArray();
        } catch (IOException e) {
            throw new IllegalStateException(e);
        }
    }

    private static String safeFileName(String value) {
        String name = value == null ? "preview.mp4" : value.replaceAll("[\\r\\n\"\\\\/]", "_");
        return name.isBlank() ? "preview.mp4" : name;
    }

    private void requireConfigured() {
        if (!enabled) throw new BusinessException(503, "Kitsu/Zou 未配置或未启用，请按部署说明登记地址与认证");
    }

    static String id(String value, String label) {
        if (value == null || !value.matches("[A-Za-z0-9_-]{1,100}")) {
            throw new BusinessException(400, label + "编号无效");
        }
        return URLEncoder.encode(value, StandardCharsets.UTF_8).replace("+", "%20");
    }
}
