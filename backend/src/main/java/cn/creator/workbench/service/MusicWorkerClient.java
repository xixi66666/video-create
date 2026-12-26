package cn.creator.workbench.service;

import com.google.gson.JsonObject;
import com.google.gson.JsonParser;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;

import java.io.IOException;
import java.io.InputStream;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.util.Set;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.FutureTask;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;
import java.util.regex.Pattern;

/**
 * 本机 ACE-Step 音乐媒体 Worker 的固定地址 HTTP 客户端。
 *
 * <p>地址只来自服务端配置，不接受请求方传入；不跟随重定向；所有请求限时；
 * 音频响应最多读取 50MiB；Worker 返回的任务编号必须满足安全字符与长度限制。
 * 失败按可重试性区分：连接失败、超时、中断与 Worker 5xx/408/429 为暂时故障，
 * 其余 4xx、重定向、无效响应、超限与空音频为明确拒绝。</p>
 */
@Component
public class MusicWorkerClient {
    private static final Pattern WORKER_JOB_ID = Pattern.compile("[A-Za-z0-9_-]{1,128}");
    private static final Pattern CONTROL = Pattern.compile("[\\p{Cntrl}]");
    private static final Set<String> STATUSES = Set.of("RUNNING", "SUCCEEDED", "FAILED");
    private static final int MAX_JSON_BYTES = 1024 * 1024;
    private static final int MAX_MESSAGE_LENGTH = 500;
    static final int MAX_AUDIO_BYTES = 50 * 1024 * 1024;

    private final HttpClient http;
    private final String endpoint;
    private final boolean configured;
    private final Duration requestTimeout;
    private final Duration healthTimeout;
    private final Duration audioTimeout;

    public MusicWorkerClient(
            @Value("${workbench.music-worker-url:${CREATOR_MUSIC_WORKER_URL:}}") String endpoint,
            @Value("${workbench.music-connect-timeout-ms:2000}") long connectTimeoutMs,
            @Value("${workbench.music-request-timeout-ms:5000}") long requestTimeoutMs,
            @Value("${workbench.music-audio-timeout-ms:20000}") long audioTimeoutMs) {
        String raw = endpoint == null ? "" : endpoint.trim();
        if (raw.isEmpty()) {
            this.endpoint = "";
            this.configured = false;
        } else {
            String normalized = raw.replaceAll("/+$", "");
            URI uri;
            try {
                uri = URI.create(normalized);
            } catch (RuntimeException e) {
                throw new IllegalArgumentException("本机音乐 Worker 地址无效");
            }
            String scheme = uri.getScheme() == null ? "" : uri.getScheme().toLowerCase(java.util.Locale.ROOT);
            if (!Set.of("http", "https").contains(scheme) || uri.getHost() == null
                    || uri.getUserInfo() != null || uri.getQuery() != null || uri.getFragment() != null) {
                throw new IllegalArgumentException("本机音乐 Worker 须配置为不含凭据、查询参数或片段的 HTTP(S) 地址");
            }
            this.endpoint = normalized;
            this.configured = true;
        }
        if (connectTimeoutMs <= 0 || requestTimeoutMs <= 0 || audioTimeoutMs <= 0) {
            throw new IllegalArgumentException("本机音乐 Worker 超时配置须为正数");
        }
        this.http = HttpClient.newBuilder()
                .connectTimeout(Duration.ofMillis(connectTimeoutMs))
                .followRedirects(HttpClient.Redirect.NEVER)
                .build();
        this.requestTimeout = Duration.ofMillis(requestTimeoutMs);
        this.healthTimeout = Duration.ofMillis(Math.min(requestTimeoutMs, 3000));
        this.audioTimeout = Duration.ofMillis(audioTimeoutMs);
    }

    public boolean configured() {
        return configured;
    }

    public static boolean isValidJobId(String id) {
        return id != null && WORKER_JOB_ID.matcher(id).matches();
    }

    /** 判断 Worker 调用失败是否只是暂时不可用，可保留任务按原 Worker 编号重试。 */
    static boolean retryable(BusinessException error) {
        if (error == null) return false;
        if (error instanceof MusicWorkerFailure failure) return failure.retryable();
        int status = error.getStatus();
        return status == 408 || status == 429 || (status >= 500 && status < 600);
    }

    /** 健康检查始终返回公开结构 {ready,message}，不向调用方抛出连接细节。 */
    public JsonObject health() {
        if (!configured) {
            return healthResult(false, "未配置本机音乐 Worker（CREATOR_MUSIC_WORKER_URL），音乐生成未启用");
        }
        try {
            var response = parseJson(send("GET", "/health", null, healthTimeout, MAX_JSON_BYTES, "健康检查"), "健康检查");
            var ready = response.get("ready");
            if (ready == null || !ready.isJsonPrimitive() || !ready.getAsJsonPrimitive().isBoolean()) {
                throw new MusicWorkerFailure(false, 502, "本机音乐 Worker 健康检查响应格式无效");
            }
            boolean ok = ready.getAsBoolean();
            String message = optionalMessage(response);
            return healthResult(ok, message.isEmpty() ? (ok ? "本机音乐 Worker 已就绪" : "本机音乐 Worker 尚未就绪") : message);
        } catch (BusinessException e) {
            return healthResult(false, clean(e.getMessage(), "本机音乐 Worker 不可用"));
        } catch (RuntimeException e) {
            return healthResult(false, "本机音乐 Worker 不可用");
        }
    }

    /** 提交四个生成参数，返回满足安全字符限制的 Worker 任务编号。 */
    public String submit(JsonObject parameters) {
        requireConfigured();
        if (parameters == null) throw new BusinessException(400, "缺少音乐生成参数");
        var body = new JsonObject();
        body.addProperty("prompt", parameters.get("prompt").getAsString());
        body.addProperty("lyrics", parameters.get("lyrics").getAsString());
        body.addProperty("instrumental", parameters.get("instrumental").getAsBoolean());
        body.addProperty("duration", parameters.get("duration").getAsInt());
        var response = parseJson(send("POST", "/jobs", body.toString(), requestTimeout, MAX_JSON_BYTES, "提交"), "提交");
        var id = response.get("id");
        if (id == null || !id.isJsonPrimitive() || !id.getAsJsonPrimitive().isString()) {
            throw new MusicWorkerFailure(false, 502, "本机音乐 Worker 返回的任务编号无效");
        }
        String value = id.getAsString();
        if (!isValidJobId(value)) throw new MusicWorkerFailure(false, 502, "本机音乐 Worker 返回的任务编号无效");
        return value;
    }

    /** 查询 Worker 任务状态，返回 {status,message}；只接受 RUNNING/SUCCEEDED/FAILED。 */
    public JsonObject status(String workerJobId) {
        requireConfigured();
        String id = requireJobId(workerJobId);
        var response = parseJson(send("GET", "/jobs/" + id, null, requestTimeout, MAX_JSON_BYTES, "状态查询"), "状态查询");
        var status = response.get("status");
        if (status == null || !status.isJsonPrimitive() || !status.getAsJsonPrimitive().isString()
                || !STATUSES.contains(status.getAsString())) {
            throw new MusicWorkerFailure(false, 502, "本机音乐 Worker 返回了无效的任务状态");
        }
        var result = new JsonObject();
        result.addProperty("status", status.getAsString());
        result.addProperty("message", optionalMessage(response));
        return result;
    }

    /** 下载原始 audio/mpeg，最多 50MiB。 */
    public byte[] audio(String workerJobId) {
        requireConfigured();
        String id = requireJobId(workerJobId);
        byte[] bytes = send("GET", "/jobs/" + id + "/audio", null, audioTimeout, MAX_AUDIO_BYTES, "音频下载");
        if (bytes.length == 0) throw new MusicWorkerFailure(false, 502, "本机音乐 Worker 返回的音频为空");
        return bytes;
    }

    private void requireConfigured() {
        if (!configured) throw new BusinessException(503, "本机音乐 Worker 未配置或未启用");
    }

    private static String requireJobId(String id) {
        if (!isValidJobId(id)) throw new BusinessException(400, "本机音乐 Worker 任务编号无效");
        return id;
    }

    private byte[] send(String method, String path, String body, Duration timeout, int maxBytes, String action) {
        HttpRequest request;
        try {
            var builder = HttpRequest.newBuilder(URI.create(endpoint + path)).timeout(timeout);
            if (body == null) {
                builder.method(method, HttpRequest.BodyPublishers.noBody());
            } else {
                builder.header("Content-Type", "application/json; charset=utf-8")
                        .method(method, HttpRequest.BodyPublishers.ofString(body, StandardCharsets.UTF_8));
            }
            request = builder.build();
        } catch (RuntimeException e) {
            throw new MusicWorkerFailure(false, 503, "本机音乐 Worker " + action + "请求无效");
        }
        try {
            var response = http.send(request, HttpResponse.BodyHandlers.ofInputStream());
            int status = response.statusCode();
            try (var input = response.body()) {
                if (status < 200 || status >= 300) {
                    boolean temporary = status >= 500 || status == 408 || status == 429;
                    int code = temporary ? 503 : (status >= 400 && status < 500 ? status : 502);
                    throw new MusicWorkerFailure(temporary, code, "本机音乐 Worker " + action + "失败（HTTP " + status + "）");
                }
                byte[] bytes = readLimited(input, maxBytes, timeout);
                if (bytes.length > maxBytes) {
                    throw new MusicWorkerFailure(false, 413, "本机音乐 Worker " + action + "响应超过 50MB 上限");
                }
                return bytes;
            }
        } catch (BusinessException e) {
            throw e;
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            throw new MusicWorkerFailure(true, 503, "本机音乐 Worker " + action + "请求被中断");
        } catch (TimeoutException e) {
            throw new MusicWorkerFailure(true, 503, "本机音乐 Worker " + action + "超时");
        } catch (IOException e) {
            throw new MusicWorkerFailure(true, 503, "本机音乐 Worker " + action + "不可用或超时");
        }
    }

    private static byte[] readLimited(InputStream input, int maxBytes, Duration timeout)
            throws IOException, InterruptedException, TimeoutException {
        var task = new FutureTask<>(() -> {
            try (input) {
                return input.readNBytes(maxBytes + 1);
            }
        });
        Thread.ofVirtual().name("music-worker-read").start(task);
        try {
            return task.get(timeout.toMillis(), TimeUnit.MILLISECONDS);
        } catch (TimeoutException e) {
            try { input.close(); } catch (IOException ignored) { /* 超时后关闭流即可 */ }
            task.cancel(true);
            throw e;
        } catch (ExecutionException e) {
            Throwable cause = e.getCause();
            if (cause instanceof IOException io) throw io;
            if (cause instanceof RuntimeException runtime) throw runtime;
            throw new IOException(cause);
        } catch (InterruptedException e) {
            try { input.close(); } catch (IOException ignored) { /* 中断后关闭流即可 */ }
            task.cancel(true);
            throw e;
        }
    }

    private static JsonObject parseJson(byte[] bytes, String action) {
        try {
            var parsed = JsonParser.parseString(new String(bytes, StandardCharsets.UTF_8));
            if (!parsed.isJsonObject()) throw new IllegalArgumentException();
            return parsed.getAsJsonObject();
        } catch (RuntimeException e) {
            throw new MusicWorkerFailure(false, 502, "本机音乐 Worker " + action + "响应格式无效");
        }
    }

    private static String optionalMessage(JsonObject response) {
        var value = response.get("message");
        if (value == null || value.isJsonNull()) return "";
        if (!value.isJsonPrimitive() || !value.getAsJsonPrimitive().isString()) {
            throw new MusicWorkerFailure(false, 502, "本机音乐 Worker 响应消息格式无效");
        }
        return clean(value.getAsString(), "");
    }

    private static JsonObject healthResult(boolean ready, String message) {
        var data = new JsonObject();
        data.addProperty("ready", ready);
        data.addProperty("message", message);
        return data;
    }

    static String clean(String raw, String fallback) {
        String text = raw == null ? "" : CONTROL.matcher(raw).replaceAll(" ").trim();
        if (text.isEmpty()) text = fallback == null ? "" : fallback;
        return text.length() > MAX_MESSAGE_LENGTH ? text.substring(0, MAX_MESSAGE_LENGTH) : text;
    }

    /** 携带可重试标记的 Worker 调用失败，避免把暂时断线误判为生成终态。 */
    static final class MusicWorkerFailure extends BusinessException {
        private final boolean retryable;

        MusicWorkerFailure(boolean retryable, int status, String message) {
            super(status, message);
            this.retryable = retryable;
        }

        boolean retryable() {
            return retryable;
        }
    }
}
