package cn.creator.workbench.service;

import cn.creator.workbench.persistence.ReferenceVideoStore;
import com.google.gson.JsonArray;
import com.google.gson.JsonObject;
import com.google.gson.JsonParser;
import jakarta.annotation.PreDestroy;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Service;
import org.springframework.web.multipart.MultipartFile;

import java.io.IOException;
import java.net.URI;
import java.nio.file.*;
import java.time.Instant;
import java.util.*;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import java.util.regex.Pattern;

/** 本机单 worker。分析输入走临时文件，正式报告入库后才对外标记成功。 */
@Service
public class ReferenceVideoService {
    private static final Logger LOG = LoggerFactory.getLogger(ReferenceVideoService.class);
    private static final long MAX_UPLOAD = 50L * 1024 * 1024;
    private static final Set<String> VIDEO_TYPES = Set.of("mp4", "mov", "m4v", "mkv", "webm");
    private static final Set<String> REPORT_MEDIA = Set.of("jpg", "jpeg", "png", "webp", "gif", "mp4", "wav", "mp3");
    private static final Pattern REPORT_SRC = Pattern.compile("\\bsrc\\s*=\\s*['\"]([a-zA-Z0-9_./-]{1,512})['\"]");
    private static final Set<String> CHILD_ENV = Set.of("PATH", "SYSTEMROOT", "WINDIR", "COMSPEC", "PATHEXT",
            "TEMP", "TMP", "LANG", "LC_ALL", "HTTP_PROXY", "HTTPS_PROXY", "NO_PROXY");
    private final WorkspaceService workspace;
    private final ReferenceVideoStore store;
    private final Path executable;
    private final Path cache;
    private final ReferenceVideoLink links;
    private final ExecutorService worker = Executors.newSingleThreadExecutor();
    private boolean busy;

    public ReferenceVideoService(WorkspaceService workspace, ReferenceVideoStore store,
            @Value("${workbench.reference-video.executable:../.tools/rea-video/Scripts/rea-video.exe}") String executable,
            @Value("${workbench.reference-video.cache:../.tools/rea-video/cache}") String cache, ReferenceVideoLink links) {
        this.workspace = workspace;
        this.store = store;
        this.executable = absolute(executable);
        this.cache = absolute(cache);
        this.links = links;
    }

    @PreDestroy
    void stop() {
        worker.shutdownNow();
    }

    public JsonObject readiness() {
        JsonObject result = new JsonObject();
        String missing = missingDependency();
        result.addProperty("ready", missing == null);
        result.addProperty("linkReady", missing == null && links.available(executable));
        if (missing != null) result.addProperty("message", missing);
        return result;
    }

    public JsonArray list(String projectId) {
        workspace.requireProject(projectId);
        JsonArray result = new JsonArray();
        for (JsonObject record : store.list(projectId)) {
            String state = record.get("state").getAsString();
            Instant started = Instant.parse(record.get("createdAt").getAsString());
            if (state.equals("RUNNING") && started.plusSeconds(840).isBefore(Instant.now())) {
                record.addProperty("state", "FAILED");
                record.addProperty("message", "分析未在规定时间内完成，或服务已中断，请重新选择视频。");
            }
            result.add(record);
        }
        return result;
    }

    public synchronized JsonObject create(String projectId, MultipartFile video) throws IOException {
        workspace.requireProject(projectId);
        if (video.isEmpty()) throw new BusinessException(400, "请选择一个视频文件。");
        if (video.getSize() > MAX_UPLOAD) throw new BusinessException(413, "参考视频最大 50 MB。");
        String name = Objects.toString(video.getOriginalFilename(), "").replace('\\', '/');
        name = name.substring(name.lastIndexOf('/') + 1).replaceAll("[\\p{Cntrl}]", "");
        String extension = extension(name);
        if (!VIDEO_TYPES.contains(extension) || name.length() > 200) {
            throw new BusinessException(400, "请选择 MP4、MOV、M4V、MKV 或 WebM 视频。");
        }
        return start(projectId, name, extension, video, null);
    }

    public synchronized JsonObject createFromLink(String projectId, String value) throws IOException {
        workspace.requireProject(projectId);
        URI link = links.parse(value);
        if (!links.available(executable)) throw new BusinessException(503, "未找到链接工具，请运行 scripts/install-rea-video.ps1。");
        return start(projectId, link.getHost() + " · 链接视频", null, null, link);
    }

    private JsonObject start(String projectId, String name, String extension, MultipartFile video, URI link) throws IOException {
        if (busy) throw new BusinessException(409, "本机已有参考视频正在分析，请稍后再试。");
        String missing = missingDependency();
        if (missing != null) throw new BusinessException(503, missing);

        String id = "ref_" + UUID.randomUUID();
        Path run = Files.createTempDirectory("creator-" + id + "-");
        Path source = video == null ? null : run.resolve("source." + extension);
        JsonObject metadata = new JsonObject();
        metadata.addProperty("id", id);
        metadata.addProperty("projectId", projectId);
        metadata.addProperty("fileName", name);
        if (link != null) metadata.addProperty("inputKind", "LINK");
        metadata.addProperty("createdAt", Instant.now().toString());
        metadata.addProperty("state", "RUNNING");
        try {
            if (video != null) video.transferTo(source);
            store.create(metadata);
        } catch (IOException | RuntimeException e) {
            cleanTemp(run);
            throw e;
        }
        busy = true;
        worker.submit(() -> analyze(run, source, link, metadata.deepCopy()));
        return metadata;
    }

    public JsonObject select(String projectId, String id, long expectedVersion) {
        if (id == null) return workspace.selectReferenceVideo(projectId, null, expectedVersion);
        JsonObject metadata = completed(id);
        if (!projectId.equals(metadata.get("projectId").getAsString())) {
            throw new BusinessException(404, "这个作品没有该分析记录。");
        }
        return workspace.selectReferenceVideo(projectId, store.evidence(id), expectedVersion);
    }

    public byte[] reportFile(String id, String relativePath) {
        completed(id);
        if (!Set.of("report.html", "breakdown.json").contains(relativePath)
                && !REPORT_MEDIA.contains(extension(relativePath))) {
            throw new BusinessException(404, "报告文件不存在。");
        }
        return store.artifact(id, relativePath);
    }

    private void analyze(Path run, Path source, URI link, JsonObject metadata) {
        try {
            Files.createDirectories(cache.resolve("models"));
            if (link != null) {
                var result = links.download(run, link, executable, cache);
                source = result.file();
                if (result.title() != null) metadata.addProperty("fileName", result.title());
            }
            Path probeLog = run.resolve("probe.json");
            int probe = runProcess(run, probeLog, 20, "ffprobe", "-v", "error",
                    "-format_whitelist", "mov,matroska,webm", "-protocol_whitelist", "file",
                    "-select_streams", "v:0", "-show_entries", "stream=codec_type", "-of", "json", source.toString());
            if (probe != 0 || read(probeLog).getAsJsonArray("streams").isEmpty()) {
                fail(metadata, "无法读取视频画面，请确认文件可播放后重试。");
                return;
            }
            Path output = run.resolve("output");
            int exit = runProcess(run, run.resolve("worker.log"), 600, executable.toString(), "decompose",
                    source.toString(), "-o", output.toString(), "--lang", "zh", "--no-vlm",
                    "--no-asr", "--no-speakers", "--no-moments");
            if (exit != 0 || !Files.isRegularFile(output.resolve("report.html"))) {
                fail(metadata, exit == -1 ? "分析超时，请尝试较短的视频。" : "rea-video 未能生成报告，请检查视频或本机工具。");
                return;
            }
            JsonObject evidence = ReferenceVideoEvidence.from(read(output.resolve("breakdown.json")), metadata);
            metadata.add("shotCount", evidence.get("shotCount"));
            metadata.add("durationSeconds", evidence.get("durationSeconds"));
            metadata.add("verdict", evidence.get("inferredProduction"));
            metadata.addProperty("state", "SUCCEEDED");
            store.complete(metadata, evidence, reportArtifacts(output));
        } catch (InterruptedException e) {
            fail(metadata, "分析随服务停止中断，请重新选择视频。");
            Thread.currentThread().interrupt();
        } catch (BusinessException e) {
            fail(metadata, e.getMessage());
        } catch (IOException | RuntimeException e) {
            LOG.warn("参考视频分析失败 {} ({})", metadata.get("id"), e.getClass().getSimpleName());
            fail(metadata, "无法读取或保存分析结果，请检查本机工具和工作区存储后重试。");
        } finally {
            cleanTemp(run);
            synchronized (this) {
                busy = false;
            }
        }
    }

    private int runProcess(Path directory, Path log, long seconds, String... command) throws IOException, InterruptedException {
        ProcessBuilder builder = new ProcessBuilder(command).directory(directory.toFile())
                .redirectErrorStream(true).redirectOutput(log.toFile());
        var env = builder.environment();
        env.keySet().removeIf(key -> !CHILD_ENV.contains(key.toUpperCase(Locale.ROOT)));
        env.put("PYTHONUTF8", "1");
        env.put("USERPROFILE", cache.toString());
        env.put("HOME", cache.toString());
        env.put("REA_VIDEO_HOME", cache.toString());
        env.put("REA_VIDEO_MODELS", cache.resolve("models").toString());
        Process process = builder.start();
        try {
            return process.waitFor(seconds, TimeUnit.SECONDS) ? process.exitValue() : -1;
        } finally {
            if (process.isAlive()) {
                process.descendants().forEach(ProcessHandle::destroyForcibly);
                process.destroyForcibly();
            }
        }
    }

    private JsonObject completed(String id) {
        if (!id.matches("ref_[0-9a-f-]{36}")) throw new BusinessException(404, "分析记录不存在。");
        JsonObject metadata = store.metadata(id);
        if (!"SUCCEEDED".equals(metadata.get("state").getAsString())) {
            throw new BusinessException(409, "报告还未生成。");
        }
        return metadata;
    }

    private Map<String, Path> reportArtifacts(Path directory) throws IOException {
        Path output = directory.toRealPath();
        Map<String, Path> assets = new LinkedHashMap<>();
        Path html = output.resolve("report.html");
        if (Files.size(html) > 50L * 1024 * 1024) throw new IOException("报告超过存储上限");
        assets.put("report.html", html);
        assets.put("breakdown.json", output.resolve("breakdown.json"));
        var sources = REPORT_SRC.matcher(Files.readString(html));
        while (sources.find()) {
            String name = sources.group(1);
            if (!REPORT_MEDIA.contains(extension(name))) continue;
            Path file = output.resolve(name).normalize();
            if (file.startsWith(output) && Files.isRegularFile(file) && file.toRealPath().startsWith(output)) {
                assets.putIfAbsent(name, file);
            }
        }
        return assets;
    }

    private static void cleanTemp(Path run) {
        try (var paths = Files.walk(run)) {
            for (Path path : paths.sorted(Comparator.reverseOrder()).toList()) Files.deleteIfExists(path);
        } catch (IOException e) {
            LOG.warn("无法清理参考视频临时文件 {}", run.getFileName());
        }
    }

    private String missingDependency() {
        if (!Files.isRegularFile(executable)) return "请先运行 scripts/install-rea-video.ps1 安装本地分析工具。";
        if (!onPath("ffmpeg") || !onPath("ffprobe")) return "未找到 FFmpeg 或 FFprobe，请安装后重启工作台。";
        return null;
    }

    private static boolean onPath(String name) {
        String binary = System.getProperty("os.name").startsWith("Windows") ? name + ".exe" : name;
        return Arrays.stream(Objects.toString(System.getenv("PATH"), "").split(java.io.File.pathSeparator))
                .map(s -> s.strip().replace("\"", "")).filter(s -> !s.isBlank())
                .anyMatch(s -> Files.isRegularFile(Path.of(s).resolve(binary)));
    }

    private static Path absolute(String path) {
        return Path.of(path).toAbsolutePath().normalize();
    }

    private static String extension(String name) {
        int dot = name.lastIndexOf('.');
        return dot < 0 ? "" : name.substring(dot + 1).toLowerCase(Locale.ROOT);
    }

    private static JsonObject read(Path path) throws IOException {
        try (var reader = Files.newBufferedReader(path)) {
            return JsonParser.parseReader(reader).getAsJsonObject();
        }
    }

    private void fail(JsonObject record, String message) {
        record.addProperty("state", "FAILED");
        record.addProperty("message", message);
        try {
            store.fail(record);
        } catch (RuntimeException e) {
            LOG.warn("无法保存参考视频分析状态 {}", record.get("id"));
        }
    }
}
