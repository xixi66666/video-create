package cn.creator.workbench.service;

import com.google.gson.*;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.nio.file.*;
import java.util.*;
import java.util.concurrent.*;

/**
 * 视频后期合成使用的本机工具适配层。
 *
 * <p>所有外部命令都由固定白名单参数通过 ProcessBuilder 直接启动，不接受用户传入路径、
 * 滤镜表达式或 Shell 片段；子进程使用最小环境变量、受控临时目录和明确超时。
 * 选配工具开关与白名单模型只从 model.local 的 videoPost 段读取，默认关闭；
 * 返回浏览器的状态与错误信息不包含本机路径或命令原文。</p>
 */
@Component
public class VideoPostTools {
    static final String FFMPEG_INPUT_FORMATS = "mov,matroska,wav,mp3,ogg,flac,aac";
    static final String FFMPEG_VIDEO_FORMATS = "mov,matroska";
    private static final Set<String> ENV_KEYS = Set.of("PATH", "SYSTEMROOT", "WINDIR", "COMSPEC",
            "PATHEXT", "TEMP", "TMP", "LANG", "LC_ALL", "HOME", "USERPROFILE");
    private static final int MAX_CAPTURE = 256 * 1024;

    private final VideoPostConfig config;
    private final String ffmpeg;
    private final String ffprobe;
    private final String video2xFallback;
    private final String facefusionFallback;
    private final int renderTimeoutSeconds;
    private final int toolTimeoutSeconds;

    public VideoPostTools(
            VideoPostConfig config,
            @Value("${workbench.video-post.ffmpeg:${CREATOR_FFMPEG_PATH:ffmpeg}}") String ffmpeg,
            @Value("${workbench.video-post.ffprobe:${CREATOR_FFPROBE_PATH:ffprobe}}") String ffprobe,
            @Value("${workbench.video-post.video2x:${CREATOR_VIDEO2X_PATH:video2x}}") String video2x,
            @Value("${workbench.video-post.facefusion:${CREATOR_FACEFUSION_PATH:facefusion}}") String facefusion,
            @Value("${workbench.video-post.render-timeout-seconds:1800}") int renderTimeoutSeconds,
            @Value("${workbench.video-post.tool-timeout-seconds:900}") int toolTimeoutSeconds) {
        this.config = config;
        this.ffmpeg = ffmpeg;
        this.ffprobe = ffprobe;
        this.video2xFallback = video2x;
        this.facefusionFallback = facefusion;
        this.renderTimeoutSeconds = Math.max(30, Math.min(renderTimeoutSeconds, 7200));
        this.toolTimeoutSeconds = Math.max(30, Math.min(toolTimeoutSeconds, 7200));
    }

    public Path ffmpeg() {
        return required(ffmpeg, "FFmpeg");
    }

    public Path ffprobe() {
        return required(ffprobe, "FFprobe");
    }

    public Video2xTool realesrgan() {
        return video2xTool(true);
    }

    public Video2xTool rife() {
        return video2xTool(false);
    }

    public FacefusionTool facefusion() {
        var loaded = config.load();
        var face = loaded.facefusion();
        if (!face.enabled() || face.problem() != null) {
            throw new BusinessException(503, "FaceFusion 不可用：" + safeReason(face.problem(), "未在 model.local 的 videoPost 中启用"));
        }
        String configured = face.executable() == null || face.executable().isBlank() ? facefusionFallback : face.executable();
        Path resolved = resolveExecutable(configured);
        if (resolved == null) throw new BusinessException(503, "未找到本机 FaceFusion 可执行文件，请在本机受信配置中登记后重试");
        if (face.lipSyncerModels().isEmpty()) throw new BusinessException(503, "FaceFusion 未配置 lipSyncerModels 白名单模型");
        if (face.executionProvider() == null) throw new BusinessException(503, "FaceFusion 未配置 directml 执行提供程序白名单");
        return new FacefusionTool(resolved, face.lipSyncerModels().get(0), face.executionProvider());
    }

    private Video2xTool video2xTool(boolean upscale) {
        var loaded = config.load();
        var video2x = loaded.video2x();
        String feature = upscale ? "Real-ESRGAN" : "RIFE";
        if (!video2x.enabled() || video2x.problem() != null) {
            throw new BusinessException(503, "Video2X 不可用：" + safeReason(video2x.problem(), "未在 model.local 的 videoPost 中启用"));
        }
        String configured = video2x.executable() == null || video2x.executable().isBlank() ? video2xFallback : video2x.executable();
        Path resolved = resolveExecutable(configured);
        if (resolved == null) throw new BusinessException(503, "未找到本机 Video2X 可执行文件，请在本机受信配置中登记后重试");
        List<String> models = upscale ? video2x.realesrganModels() : video2x.rifeModels();
        if (models.isEmpty()) throw new BusinessException(503, "Video2X 未配置 " + feature + " 白名单模型");
        return new Video2xTool(resolved, models.get(0));
    }

    public int renderTimeoutSeconds() { return renderTimeoutSeconds; }
    public int toolTimeoutSeconds() { return toolTimeoutSeconds; }

    public JsonObject readiness() {
        var loaded = config.load();
        var ffmpegStatus = baseStatus("FFmpeg", ffmpeg, "基础裁切、拼接与音轨混合必需");
        var ffprobeStatus = baseStatus("FFprobe", ffprobe, "解码测量原件与成片必需");
        var video2xStatus = video2xStatus(loaded.video2x());
        var faceStatus = facefusionStatus(loaded.facefusion());
        var result = new JsonObject();
        result.add("ffmpeg", ffmpegStatus);
        result.add("ffprobe", ffprobeStatus);
        result.add("video2x", video2xStatus);
        result.add("facefusion", faceStatus);
        result.addProperty("defaultFps", 24);
        result.addProperty("maxOutputBytes", VideoPostRenderer.MAX_OUTPUT_BYTES);
        result.addProperty("maxConcurrent", 1);
        result.addProperty("renderTimeoutSeconds", renderTimeoutSeconds);
        result.addProperty("toolTimeoutSeconds", toolTimeoutSeconds);
        return result;
    }

    private JsonObject baseStatus(String name, String configured, String note) {
        var result = new JsonObject();
        result.addProperty("name", name);
        result.addProperty("enabled", true);
        result.addProperty("note", note);
        Path resolved = resolveExecutable(configured);
        boolean available = resolved != null;
        result.addProperty("available", available);
        if (resolved == null) {
            result.addProperty("message", "未找到本机 " + name + " 可执行文件，请检查本机安装或受信配置");
        } else {
            try {
                var version = runRaw(resolved, List.of("-version"), null, 5);
                if (version.exitCode != 0) {
                    result.addProperty("available", false);
                    result.addProperty("message", name + " 无法启动，请检查本机安装");
                } else {
                    String first = version.output.lines().findFirst().orElse(name).strip();
                    String safe = sanitize(first);
                    if (!safe.isBlank()) result.addProperty("version", safe.length() > 120 ? safe.substring(0, 120) : safe);
                    result.addProperty("message", name + " 可用");
                }
            } catch (BusinessException e) {
                result.addProperty("available", false);
                result.addProperty("message", name + " 无法启动，请检查本机安装");
            }
        }
        return result;
    }

    private JsonObject video2xStatus(VideoPostConfig.Video2x video2x) {
        var result = new JsonObject();
        result.addProperty("name", "Video2X");
        result.addProperty("enabled", video2x.enabled());
        result.addProperty("note", "选配 Real-ESRGAN 4x 超分和 RIFE 48fps 补帧；模型权重与模型选项需在 model.local 的 videoPost 中白名单登记并实测");
        result.addProperty("features", "REALESRGAN_4X,RIFE_48FPS");
        boolean enabled = video2x.enabled() && video2x.problem() == null;
        String configured = video2x.executable() == null || video2x.executable().isBlank() ? video2xFallback : video2x.executable();
        Path resolved = enabled ? resolveExecutable(configured) : null;
        boolean executableReady = enabled && resolved != null;
        var real = featureStatus("Real-ESRGAN", video2x, true, video2x.realesrganModels(), enabled, executableReady);
        var rife = featureStatus("RIFE", video2x, false, video2x.rifeModels(), enabled, executableReady);
        result.add("realesrgan", real);
        result.add("rife", rife);
        boolean available = real.get("available").getAsBoolean() || rife.get("available").getAsBoolean();
        result.addProperty("available", available);
        String message;
        if (!video2x.enabled() || video2x.problem() != null) {
            message = safeReason(video2x.problem(), "未在 model.local 的 videoPost 中启用");
        } else if (!executableReady) {
            message = "未找到本机 Video2X 可执行文件，请在本机受信配置中登记后重试";
        } else if (!available) {
            message = "Video2X 已启用但未配置可用白名单模型";
        } else {
            message = "Video2X 选配工具已配置；模型权重和实际效果仍需本机实测";
        }
        result.addProperty("message", message);
        return result;
    }

    private JsonObject featureStatus(String name, VideoPostConfig.Video2x video2x, boolean upscale,
                                     List<String> models, boolean enabled, boolean executableReady) {
        var feature = new JsonObject();
        feature.addProperty("name", name);
        boolean available = enabled && executableReady && !models.isEmpty();
        feature.addProperty("available", available);
        var options = new JsonArray();
        for (String model : models) options.add(model);
        feature.add("modelOptions", options);
        if (!models.isEmpty()) feature.addProperty("selectedModel", models.get(0));
        String message;
        if (!video2x.enabled() || video2x.problem() != null) {
            message = safeReason(video2x.problem(), "未在 model.local 的 videoPost 中启用");
        } else if (!executableReady) {
            message = "未找到本机 Video2X 可执行文件";
        } else if (models.isEmpty()) {
            message = "未配置 videoPost.video2x." + (upscale ? "realesrganModels" : "rifeModels") + " 白名单模型";
        } else {
            message = name + " 已配置，需本机实测";
        }
        feature.addProperty("message", message);
        return feature;
    }

    private JsonObject facefusionStatus(VideoPostConfig.Facefusion face) {
        var result = new JsonObject();
        result.addProperty("name", "FaceFusion");
        result.addProperty("enabled", face.enabled());
        result.addProperty("note", "选配 EDTalk DirectML 口型修正；仅限单人已审核片段，必须实测，缺工具或输出异常直接失败");
        String configured = face.executable() == null || face.executable().isBlank() ? facefusionFallback : face.executable();
        Path resolved = face.enabled() && face.problem() == null ? resolveExecutable(configured) : null;
        boolean available = face.enabled() && face.problem() == null && resolved != null;
        result.addProperty("available", available);
        result.addProperty("processor", "lip_syncer");
        result.addProperty("executionProvider", face.executionProvider() == null ? "" : face.executionProvider());
        result.addProperty("requiresRealTest", true);
        var options = new JsonArray();
        for (String model : face.lipSyncerModels()) options.add(model);
        result.add("modelOptions", options);
        if (available && !face.lipSyncerModels().isEmpty()) result.addProperty("selectedModel", face.lipSyncerModels().get(0));
        String message;
        if (!face.enabled() || face.problem() != null) {
            message = safeReason(face.problem(), "未在 model.local 的 videoPost 中启用");
        } else if (resolved == null) {
            message = "未找到本机 FaceFusion 可执行文件，请在本机受信配置中登记后重试";
        } else if (face.lipSyncerModels().isEmpty()) {
            message = "FaceFusion 未配置 lipSyncerModels 白名单模型";
        } else {
            message = "FaceFusion 选配工具已配置；模型权重与口型效果仍需本机实测";
        }
        result.addProperty("message", message);
        return result;
    }

    private static String safeReason(String problem, String fallback) {
        if (problem == null || problem.isBlank()) return fallback;
        return sanitize(problem);
    }

    Path resolveExecutable(String configured) {
        if (configured == null || configured.isBlank()) return null;
        String value = configured.strip();
        if (value.indexOf('/') >= 0 || value.indexOf('\\') >= 0) {
            try {
                Path path = Path.of(value).toAbsolutePath().normalize();
                return Files.isRegularFile(path) ? path : null;
            } catch (InvalidPathException e) {
                return null;
            }
        }
        String pathEnv = System.getenv("PATH");
        if (pathEnv == null || pathEnv.isBlank()) return null;
        List<String> names = new ArrayList<>();
        names.add(value);
        boolean windows = System.getProperty("os.name", "").toLowerCase(Locale.ROOT).contains("win");
        if (windows && !value.contains(".")) {
            String pathext = System.getenv("PATHEXT");
            List<String> exts = new ArrayList<>();
            if (pathext != null) for (String ext : pathext.split(";")) if (!ext.isBlank()) exts.add(ext.toLowerCase(Locale.ROOT));
            if (exts.isEmpty()) exts = List.of(".exe", ".cmd", ".bat", ".com");
            for (String ext : exts) names.add(value + ext);
        }
        for (String entry : pathEnv.split(java.io.File.pathSeparator)) {
            String clean = entry.strip().replace("\"", "");
            if (clean.isEmpty()) continue;
            for (String name : names) {
                try {
                    Path candidate = Path.of(clean, name);
                    if (Files.isRegularFile(candidate)) return candidate.toAbsolutePath().normalize();
                } catch (InvalidPathException ignored) {
                    // 忽略 PATH 中无效项
                }
            }
        }
        return null;
    }

    private Path required(String configured, String name) {
        Path resolved = resolveExecutable(configured);
        if (resolved == null) throw new BusinessException(503, "未找到本机 " + name + " 工具，请检查本机安装或受信配置");
        return resolved;
    }

    ProcessResult run(Path executable, List<String> arguments, Path workingDirectory, int timeoutSeconds) {
        return runRaw(executable, arguments, workingDirectory, timeoutSeconds);
    }

    private ProcessResult runRaw(Path executable, List<String> arguments, Path workingDirectory, int timeoutSeconds) {
        List<String> command = new ArrayList<>();
        command.add(executable.toString());
        command.addAll(arguments);
        ProcessBuilder builder = new ProcessBuilder(command);
        if (workingDirectory != null) builder.directory(workingDirectory.toFile());
        builder.redirectErrorStream(true);
        Map<String, String> environment = builder.environment();
        Map<String, String> inherited = System.getenv();
        Map<String, String> kept = new HashMap<>();
        for (String key : ENV_KEYS) {
            String value = inherited.get(key);
            if (value != null && !value.isBlank()) kept.put(key, value);
        }
        environment.clear();
        environment.putAll(kept);
        Process process;
        try {
            process = builder.start();
            process.getOutputStream().close();
        } catch (IOException e) {
            throw new BusinessException(503, "无法启动本机工具，请检查可执行文件与受信配置");
        }
        ExecutorService reader = Executors.newSingleThreadExecutor(r -> {
            Thread thread = new Thread(r, "video-post-process-reader");
            thread.setDaemon(true);
            return thread;
        });
        Future<String> capture = reader.submit(() -> readLimited(process.getInputStream()));
        try {
            boolean finished = process.waitFor(timeoutSeconds, TimeUnit.SECONDS);
            if (!finished) {
                process.destroyForcibly();
                process.waitFor(5, TimeUnit.SECONDS);
                throw new BusinessException(504, "本机工具执行超时（" + timeoutSeconds + " 秒），已终止并停止合成");
            }
            String output;
            try {
                output = capture.get(5, TimeUnit.SECONDS);
            } catch (Exception e) {
                output = "";
            }
            return new ProcessResult(process.exitValue(), output);
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            process.destroyForcibly();
            throw new BusinessException(503, "本机工具执行被中断");
        } finally {
            reader.shutdownNow();
            try { process.getInputStream().close(); } catch (IOException ignored) { /* 流已关闭 */ }
        }
    }

    private static String readLimited(InputStream input) throws IOException {
        var output = new ByteArrayOutputStream();
        byte[] buffer = new byte[4096];
        int total = 0;
        int count;
        while ((count = input.read(buffer)) != -1) {
            if (total < MAX_CAPTURE) {
                int take = Math.min(count, MAX_CAPTURE - total);
                output.write(buffer, 0, take);
                total += take;
            }
        }
        return output.toString(StandardCharsets.UTF_8);
    }

    /** 脱敏工具输出：移除本机路径/命令片段并限制长度，再返回给浏览器或任务记录。 */
    static String shorten(String value) {
        if (value == null) return "";
        String clean = value.replaceAll("[\\p{Cntrl}&&[^\\r\\n\\t]]", " ");
        clean = clean.replaceAll("(?i)\\b[a-z]:[\\\\/][^\\s'\"<>|,;]+", "<本机路径>");
        clean = clean.replaceAll("(?i)\\\\\\\\[^\\s'\"<>|,;]+", "<本机路径>");
        clean = clean.replaceAll("(?i)(?:[a-z0-9_.-]+[\\\\/]){2,}[^\\s'\"<>|,;]+", "<本机路径>");
        clean = clean.replaceAll("(?<![A-Za-z0-9_])/(?:[^\\s'\"<>|,;]+)", "<路径>");
        clean = clean.strip().replaceAll("\\s+", " ");
        return clean.length() > 300 ? clean.substring(0, 300) + "…" : clean;
    }

    static String sanitize(String value) {
        return shorten(value);
    }

    record ProcessResult(int exitCode, String output) {}

    public record Video2xTool(Path executable, String model) {}

    public record FacefusionTool(Path executable, String model, String provider) {}
}
