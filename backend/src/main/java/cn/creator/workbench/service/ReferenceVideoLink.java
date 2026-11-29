package cn.creator.workbench.service;

import com.google.gson.JsonObject;
import com.google.gson.JsonParser;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;

import java.io.IOException;
import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Locale;
import java.util.Set;
import java.util.concurrent.TimeUnit;
import java.util.regex.Pattern;

@Component
public class ReferenceVideoLink {
    private static final Pattern SHARE_LINK = Pattern.compile("(?i)https?://[^\\s<>\"“”‘’。，！？；]+");
    private static final Set<String> CHILD_ENV = Set.of("PATH", "SYSTEMROOT", "WINDIR", "COMSPEC", "PATHEXT", "TEMP", "TMP");
    private static final long LIMIT = 50L * 1024 * 1024;
    private final Path script;

    public ReferenceVideoLink(@Value("${workbench.reference-video.download-script:../scripts/download-reference-video.py}") String script) {
        this.script = Path.of(script).toAbsolutePath().normalize();
    }

    URI parse(String text) {
        if (text != null && text.length() <= 4096) {
            var match = SHARE_LINK.matcher(text);
            if (match.find()) {
                try {
                    URI url = URI.create(match.group().replaceFirst("[）】、，,]+$", ""));
                    String host = url.getHost();
                    int port = url.getScheme().equalsIgnoreCase("https") ? 443 : 80;
                    if (host != null && host.contains(".") && !host.contains(":") && !host.matches("[0-9.]+")
                            && url.getRawUserInfo() == null && (url.getPort() == -1 || url.getPort() == port)) {
                        return url;
                    }
                } catch (IllegalArgumentException ignored) {
                    // 不把链接内容写到异常或日志。
                }
            }
        }
        throw new BusinessException(400, "请粘贴可公开访问的 HTTP 或 HTTPS 视频链接。");
    }

    boolean available(Path executable) {
        return Files.isRegularFile(python(executable)) && Files.isRegularFile(script);
    }

    Result download(Path run, URI url, Path executable, Path cache) throws IOException, InterruptedException {
        Path directory = Files.createDirectory(run.resolve("download"));
        Path result = directory.resolve("result.json");
        var builder = new ProcessBuilder(python(executable).toString(), "-I", "-X", "utf8", script.toString())
                .directory(directory.toFile()).redirectOutput(result.toFile()).redirectError(ProcessBuilder.Redirect.DISCARD);
        var env = builder.environment();
        env.keySet().removeIf(key -> !CHILD_ENV.contains(key.toUpperCase(Locale.ROOT)));
        env.put("HOME", cache.toString());
        env.put("USERPROFILE", cache.toString());

        Process process = builder.start();
        int exit;
        try {
            try (var stdin = process.getOutputStream()) {
                stdin.write(url.toASCIIString().getBytes(StandardCharsets.UTF_8));
            }
            if (!process.waitFor(75, TimeUnit.SECONDS)) {
                throw new BusinessException(400, "链接视频下载超时，请尝试较短的公开视频。");
            }
            exit = process.exitValue();
        } finally {
            if (process.isAlive()) {
                process.descendants().forEach(ProcessHandle::destroyForcibly);
                process.destroyForcibly();
                process.waitFor(2, TimeUnit.SECONDS);
            }
        }

        JsonObject response;
        try (var reader = Files.newBufferedReader(result)) {
            response = JsonParser.parseReader(reader).getAsJsonObject();
        } catch (RuntimeException e) {
            throw new BusinessException(400, "链接下载失败，请检查链接或尝试其他公开视频。");
        }
        if (response.has("error")) throw new BusinessException(400, response.get("error").getAsString());
        if (exit != 0 || !response.has("file")) throw new BusinessException(400, "没有下载到可分析的视频。");
        String name = response.get("file").getAsString();
        if (!name.matches("source\\.(mp4|mov|m4v|mkv|webm)")) throw new IOException("视频文件名无效");
        Path file = directory.resolve(name);
        if (!Files.isRegularFile(file) || Files.size(file) == 0 || Files.size(file) > LIMIT) {
            throw new BusinessException(400, "链接视频为空或超过 50 MB。");
        }
        var title = response.get("title");
        return new Result(file, title == null || title.isJsonNull() || title.getAsString().isBlank() ? null : title.getAsString());
    }

    private static Path python(Path executable) {
        return executable.resolveSibling(System.getProperty("os.name").startsWith("Windows") ? "python.exe" : "python");
    }

    record Result(Path file, String title) {}
}
