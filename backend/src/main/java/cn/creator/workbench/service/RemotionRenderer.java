package cn.creator.workbench.service;

import org.springframework.stereotype.Component;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.*;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.List;

/**
 * Remotion 模板渲染执行层。
 *
 * <p>固定使用 Node + Remotion CLI 渲染已登记模板；参数先写入任务临时目录的 props.json，
 * 子进程 TEMP/TMP 也固定到同一任务目录。输出必须经过 ffprobe 校验分辨率、帧率、时长与
 * 大小后才交给服务层入库；任何缺项或异常都明确失败，不静默回退。</p>
 */
@Component
public class RemotionRenderer {
    private static final long HARD_OUTPUT_LIMIT = 50L * 1024 * 1024;

    private final RemotionConfig config;
    private final RemotionTools tools;
    private final VideoPostRenderer videoPostRenderer;

    public RemotionRenderer(RemotionConfig config, RemotionTools tools, VideoPostRenderer videoPostRenderer) {
        this.config = config;
        this.tools = tools;
        this.videoPostRenderer = videoPostRenderer;
    }

    public RenderedVideo render(RemotionTemplates.Template template, com.google.gson.JsonObject params) {
        var cfg = config.load();
        if (!cfg.enabled() || cfg.projectDir() == null || cfg.workDir() == null) {
            throw new BusinessException(503, VideoPostTools.shorten(cfg.problem() == null ? "Remotion 未启用" : cfg.problem()));
        }
        tools.requireReady();
        Path node = tools.nodePath(cfg);
        Path cli = tools.cliPath(cfg);
        Path entry = tools.entryPath(cfg);
        if (entry == null || !Files.isRegularFile(entry)) {
            throw new BusinessException(503, "未找到 Remotion 入口文件，请检查 remotion.entry");
        }
        Path temp = null;
        try {
            Files.createDirectories(cfg.workDir());
            temp = Files.createTempDirectory(cfg.workDir(), "remotion-job-");
            Path props = temp.resolve("props.json");
            Files.writeString(props, params.toString(), StandardCharsets.UTF_8);
            Path output = temp.resolve("output.mp4");
            List<String> args = new ArrayList<>();
            args.add(cli.toString());
            args.add("render");
            args.add(entry.toString());
            args.add(template.compositionId());
            args.add(output.toString());
            args.add("--props=" + props);
            args.add("--codec=h264");
            args.add("--concurrency=1");
            args.add("--overwrite");
            args.add("--log=error");
            if (cfg.chromeExecutable() != null) args.add("--browser-executable=" + cfg.chromeExecutable());
            var result = tools.run(node, args, cfg.projectDir(), temp, cfg.timeoutSeconds());
            if (result.exitCode() != 0) {
                String detail = VideoPostTools.shorten(result.output());
                throw new BusinessException(409, "Remotion 渲染失败" + (detail.isBlank() ? "" : "：" + detail));
            }
            if (!Files.isRegularFile(output)) throw new BusinessException(409, "Remotion 渲染未产生输出文件");
            long size = Files.size(output);
            if (size <= 0) throw new BusinessException(409, "Remotion 渲染输出为空");
            if (size > cfg.maxOutputBytes() || size > HARD_OUTPUT_LIMIT) {
                throw new BusinessException(413, "Remotion 渲染输出超过大小上限");
            }
            var info = videoPostRenderer.probe(output);
            if (!info.hasVideo() || info.width() <= 0 || info.height() <= 0) {
                throw new BusinessException(409, "Remotion 渲染输出没有有效视频轨");
            }
            if (info.width() != template.width() || info.height() != template.height()) {
                throw new BusinessException(409, "Remotion 输出分辨率与模板不一致：" + info.width() + "x" + info.height());
            }
            if (Math.abs(info.fps() - template.fps()) > 0.5) {
                throw new BusinessException(409, "Remotion 输出帧率与模板不一致：" + info.fps());
            }
            long expectedMs = template.durationMs();
            long measuredMs = Math.round(info.videoDurationSeconds() * 1000.0);
            double tolerance = Math.max(250.0, 2000.0 / template.fps() + 100.0);
            if (Math.abs(measuredMs - expectedMs) > tolerance) {
                throw new BusinessException(409, "Remotion 输出时长与模板不一致");
            }
            byte[] bytes = Files.readAllBytes(output);
            return new RenderedVideo(bytes, template.width(), template.height(), template.fps(), measuredMs);
        } catch (IOException e) {
            throw new BusinessException(503, "Remotion 渲染临时目录或输出无法读写");
        } finally {
            deleteTree(temp);
        }
    }

    private static void deleteTree(Path directory) {
        if (directory == null) return;
        try {
            if (!Files.exists(directory)) return;
            try (var paths = Files.walk(directory)) {
                paths.sorted(Comparator.reverseOrder()).forEach(path -> {
                    try { Files.deleteIfExists(path); } catch (IOException ignored) { /* 临时目录清理失败不覆盖主错误 */ }
                });
            }
        } catch (IOException ignored) {
            // 临时目录清理失败保留系统清理
        }
    }

    public record RenderedVideo(byte[] bytes, int width, int height, int fps, long durationMs) {}
}
