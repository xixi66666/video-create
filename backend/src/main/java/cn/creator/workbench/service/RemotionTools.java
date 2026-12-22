package cn.creator.workbench.service;

import com.google.gson.*;
import org.springframework.stereotype.Component;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.nio.file.*;
import java.util.*;
import java.util.concurrent.*;

/**
 * 本机 Remotion 渲染工具适配层。
 *
 * <p>只从 model.local 白名单读取模板工程与模板编号，使用固定参数通过 ProcessBuilder 直接启动
 * Node；不接受浏览器传入路径、命令、Shell 片段或任意模板代码。子进程使用最小环境变量，
 * TEMP/TMP 固定到任务临时目录；返回浏览器的状态与错误不包含本机路径或命令原文。</p>
 */
@Component
public class RemotionTools {
    private static final Set<String> ENV_KEYS = Set.of("PATH", "SYSTEMROOT", "WINDIR", "SYSTEMDRIVE", "COMSPEC",
            "PATHEXT", "LANG", "LC_ALL", "HOME", "USERPROFILE", "LOCALAPPDATA", "APPDATA", "PROGRAMDATA",
            "PROGRAMFILES", "PROGRAMFILES(X86)", "NUMBER_OF_PROCESSORS", "PROCESSOR_ARCHITECTURE", "OS");
    private static final int MAX_CAPTURE = 256 * 1024;

    private final RemotionConfig config;
    private final RemotionTemplates templates;
    private final VideoPostTools videoPostTools;

    public RemotionTools(RemotionConfig config, RemotionTemplates templates, VideoPostTools videoPostTools) {
        this.config = config;
        this.templates = templates;
        this.videoPostTools = videoPostTools;
    }

    public JsonObject status() {
        var cfg = config.load();
        var loaded = templates.load();
        var result = new JsonObject();
        result.addProperty("enabled", cfg.enabled());
        result.addProperty("available", false);
        result.add("templates", loaded.templates().deepCopy());
        var missing = new JsonArray();
        for (String id : loaded.missing()) missing.add(id);
        result.add("missing", missing);
        result.addProperty("maxOutputBytes", cfg.maxOutputBytes());
        result.addProperty("timeoutSeconds", cfg.timeoutSeconds());
        if (!cfg.enabled()) {
            result.addProperty("message", safeReason(cfg.problem(), "未在 model.local 中启用 Remotion"));
            return result;
        }
        var problems = new ArrayList<String>();
        if (cfg.problem() != null) problems.add(cfg.problem());
        Path node = resolveExecutable(cfg.nodeExecutable());
        if (node == null) {
            problems.add("未找到本机 Node 可执行文件，请检查本机安装或 remotion.nodeExecutable");
        } else {
            try {
                var version = run(node, List.of("--version"), cfg.projectDir(), cfg.workDir(), 10);
                if (version.exitCode() == 0 && !version.output().isBlank()) {
                    result.addProperty("nodeVersion", safeReason(version.output().strip().lines().findFirst().orElse(""), ""));
                } else {
                    problems.add("Node 无法启动，请检查本机安装");
                }
            } catch (BusinessException e) {
                problems.add("Node 无法启动，请检查本机安装");
            }
        }
        Path projectDir = cfg.projectDir();
        if (projectDir == null || !Files.isDirectory(projectDir)) {
            problems.add("未找到 Remotion 模板工程目录，请检查 remotion.projectDir");
        } else {
            Path cli = projectDir.resolve("node_modules/@remotion/cli/remotion-cli.js").normalize();
            if (!cli.startsWith(projectDir) || !Files.isRegularFile(cli)) {
                problems.add("Remotion CLI 未安装，请在模板工程执行 npm install");
            }
            Path entry = entryPath(cfg);
            if (entry == null || !Files.isRegularFile(entry)) {
                problems.add("未找到 Remotion 入口文件，请检查 remotion.entry");
            }
            String version = readPackageVersion(projectDir.resolve("node_modules/remotion/package.json"));
            if (!version.isBlank()) result.addProperty("remotionVersion", version);
        }
        boolean ffprobeAvailable = false;
        try {
            var videoPost = videoPostTools.readiness();
            var ffprobe = videoPost.getAsJsonObject("ffprobe");
            ffprobeAvailable = ffprobe != null && ffprobe.get("available").getAsBoolean();
        } catch (RuntimeException ignored) {
            // FFprobe 探测失败按不可用处理，不把内部错误返回浏览器
        }
        result.addProperty("ffprobeAvailable", ffprobeAvailable);
        if (!ffprobeAvailable) problems.add("未找到本机 FFprobe，无法校验 Remotion 渲染输出");
        if (loaded.problem() != null) problems.add(loaded.problem());
        if (loaded.templates().isEmpty() && loaded.problem() == null) problems.add("未登记可用的 Remotion 模板");
        boolean available = problems.isEmpty();
        result.addProperty("available", available);
        result.addProperty("message", available
                ? "Remotion 已就绪，可渲染 " + loaded.templates().size() + " 个模板；首次渲染会使用本机无头浏览器，请先实测一条"
                : safeReason(problems.get(0), "Remotion 未就绪"));
        return result;
    }

    public JsonObject requireReady() {
        var status = status();
        if (!status.get("available").getAsBoolean()) {
            throw new BusinessException(503, status.get("message").getAsString());
        }
        return status;
    }

    Path nodePath(RemotionConfig.Loaded cfg) {
        Path node = resolveExecutable(cfg.nodeExecutable());
        if (node == null) throw new BusinessException(503, "未找到本机 Node 可执行文件，请检查本机安装或 remotion.nodeExecutable");
        return node;
    }

    Path cliPath(RemotionConfig.Loaded cfg) {
        if (cfg.projectDir() == null) throw new BusinessException(503, "未找到 Remotion 模板工程目录");
        Path cli = cfg.projectDir().resolve("node_modules/@remotion/cli/remotion-cli.js").normalize();
        if (!cli.startsWith(cfg.projectDir()) || !Files.isRegularFile(cli)) {
            throw new BusinessException(503, "Remotion CLI 未安装，请在模板工程执行 npm install");
        }
        return cli;
    }

    Path entryPath(RemotionConfig.Loaded cfg) {
        if (cfg.projectDir() == null || cfg.entry() == null) return null;
        try {
            Path entry = cfg.projectDir().resolve(cfg.entry()).normalize();
            return entry.startsWith(cfg.projectDir()) ? entry : null;
        } catch (RuntimeException e) {
            return null;
        }
    }

    ProcessResult run(Path executable, List<String> arguments, Path workingDirectory, Path tempDir, int timeoutSeconds) {
        List<String> command = new ArrayList<>();
        command.add(executable.toString());
        command.addAll(arguments);
        ProcessBuilder builder = new ProcessBuilder(command);
        if (workingDirectory != null && Files.isDirectory(workingDirectory)) builder.directory(workingDirectory.toFile());
        builder.redirectErrorStream(true);
        Map<String, String> environment = builder.environment();
        Map<String, String> inherited = System.getenv();
        Map<String, String> kept = new HashMap<>();
        for (String key : ENV_KEYS) {
            String value = inherited.get(key);
            if (value != null && !value.isBlank()) kept.put(key, value);
        }
        if (tempDir != null) {
            String temp = tempDir.toAbsolutePath().normalize().toString();
            kept.put("TEMP", temp);
            kept.put("TMP", temp);
            kept.put("TMPDIR", temp);
        }
        environment.clear();
        environment.putAll(kept);
        Process process;
        try {
            process = builder.start();
            process.getOutputStream().close();
        } catch (IOException e) {
            throw new BusinessException(503, "无法启动本机 Remotion 渲染工具，请检查 Node 与模板工程");
        }
        ExecutorService reader = Executors.newSingleThreadExecutor(r -> {
            Thread thread = new Thread(r, "remotion-process-reader");
            thread.setDaemon(true);
            return thread;
        });
        Future<String> capture = reader.submit(() -> readLimited(process.getInputStream()));
        try {
            boolean finished = process.waitFor(timeoutSeconds, TimeUnit.SECONDS);
            if (!finished) {
                process.descendants().forEach(ProcessHandle::destroyForcibly);
                process.destroyForcibly();
                process.waitFor(5, TimeUnit.SECONDS);
                throw new BusinessException(504, "Remotion 渲染超时（" + timeoutSeconds + " 秒），已终止并停止渲染");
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
            process.descendants().forEach(ProcessHandle::destroyForcibly);
            process.destroyForcibly();
            throw new BusinessException(503, "Remotion 渲染被中断");
        } finally {
            reader.shutdownNow();
            try { process.getInputStream().close(); } catch (IOException ignored) { /* 流已关闭 */ }
        }
    }

    private static String readLimited(InputStream input) throws IOException {
        var output = new ByteArrayOutputStream();
        byte[] buffer = new byte[4096];
        int total = 0, count;
        while ((count = input.read(buffer)) != -1) {
            if (total < MAX_CAPTURE) {
                int take = Math.min(count, MAX_CAPTURE - total);
                output.write(buffer, 0, take);
                total += take;
            }
        }
        return output.toString(StandardCharsets.UTF_8);
    }

    private static String readPackageVersion(Path packageJson) {
        try {
            if (!Files.isRegularFile(packageJson) || Files.size(packageJson) > 64 * 1024) return "";
            var parsed = JsonParser.parseString(Files.readString(packageJson, StandardCharsets.UTF_8));
            if (!parsed.isJsonObject() || !parsed.getAsJsonObject().has("version")) return "";
            String version = parsed.getAsJsonObject().get("version").getAsString();
            return version.length() <= 40 && version.matches("[A-Za-z0-9._+-]+") ? version : "";
        } catch (Exception e) {
            return "";
        }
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

    private static String safeReason(String problem, String fallback) {
        if (problem == null || problem.isBlank()) return fallback;
        return VideoPostTools.shorten(problem);
    }

    record ProcessResult(int exitCode, String output) {}
}
