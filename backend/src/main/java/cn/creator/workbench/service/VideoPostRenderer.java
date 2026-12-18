package cn.creator.workbench.service;

import cn.creator.workbench.persistence.MediaRecord;
import com.google.gson.JsonParser;
import org.springframework.stereotype.Component;

import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.file.*;
import java.security.DigestInputStream;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.*;

/**
 * FFmpeg / ffprobe 与选配增强工具的实际渲染层。
 *
 * <p>输入原件先复制到隔离临时目录并重算 SHA-256；所有滤镜与参数都在代码内固定生成，
 * 不拼接用户提供的路径、滤镜或命令行文本。输出文件大小、分辨率、帧率、时长和音轨
 * 都必须经过 ffprobe 实测，不满足预期即失败。</p>
 */
@Component
public class VideoPostRenderer {
    static final long MAX_OUTPUT_BYTES = 50L * 1024 * 1024;
    private final VideoPostTools tools;

    public VideoPostRenderer(VideoPostTools tools) {
        this.tools = tools;
    }

    public Path createTempDirectory(String prefix) {
        try {
            return Files.createTempDirectory(prefix);
        } catch (IOException e) {
            throw new BusinessException(503, "无法创建视频合成临时目录");
        }
    }

    public void deleteTree(Path directory) {
        if (directory == null) return;
        try {
            if (!Files.exists(directory)) return;
            try (var paths = Files.walk(directory)) {
                paths.sorted(Comparator.reverseOrder()).forEach(path -> {
                    try { Files.deleteIfExists(path); } catch (IOException ignored) { /* 清理失败不覆盖主错误 */ }
                });
            }
        } catch (IOException ignored) {
            // 临时目录清理失败保留系统清理
        }
    }

    public void copyVerified(MediaRecord record, MediaService media, Path destination) {
        try {
            MessageDigest digest = MessageDigest.getInstance("SHA-256");
            long total = 0;
            try (InputStream source = new DigestInputStream(media.resource(record).getInputStream(), digest);
                 OutputStream target = Files.newOutputStream(destination)) {
                byte[] buffer = new byte[8192];
                int count;
                while ((count = source.read(buffer)) != -1) {
                    target.write(buffer, 0, count);
                    total += count;
                }
            }
            if (total != record.getByteSize() || !HexFormat.of().formatHex(digest.digest()).equals(record.getSha256())) {
                Files.deleteIfExists(destination);
                throw new BusinessException(409, "原件读取校验失败，文件可能已变化");
            }
        } catch (IOException e) {
            throw new BusinessException(503, "无法读取原件内容，请检查作品素材存储");
        } catch (NoSuchAlgorithmException e) {
            throw new IllegalStateException(e);
        }
    }

    List<String> probeArgs(Path file) {
        return List.of("-v", "error",
                "-protocol_whitelist", "file",
                "-format_whitelist", VideoPostTools.FFMPEG_INPUT_FORMATS,
                "-show_entries", "format=duration:stream=index,codec_type,codec_name,width,height,avg_frame_rate,r_frame_rate,duration,sample_rate,channels",
                "-of", "json", file.toString());
    }

    public MediaInfo probe(Path file) {
        var result = tools.run(tools.ffprobe(), probeArgs(file), null, 30);
        if (result.exitCode() != 0) {
            throw new BusinessException(400, "无法解码媒体原件：" + VideoPostTools.shorten(result.output()));
        }
        try {
            var root = JsonParser.parseString(result.output()).getAsJsonObject();
            boolean hasVideo = false, hasAudio = false;
            double videoDuration = 0, audioDuration = 0, formatDuration = 0, fps = 0;
            int width = 0, height = 0, sampleRate = 0, channels = 0;
            if (root.has("format") && root.get("format").isJsonObject()) {
                formatDuration = number(root.getAsJsonObject("format"), "duration");
            }
            if (root.has("streams") && root.get("streams").isJsonArray()) {
                for (var raw : root.getAsJsonArray("streams")) {
                    var stream = raw.getAsJsonObject();
                    String type = string(stream, "codec_type");
                    if (type.equals("video") && !hasVideo) {
                        hasVideo = true;
                        width = (int) number(stream, "width");
                        height = (int) number(stream, "height");
                        double streamDuration = number(stream, "duration");
                        videoDuration = streamDuration > 0 ? streamDuration : 0;
                        fps = fraction(string(stream, "avg_frame_rate"));
                        if (fps <= 0) fps = fraction(string(stream, "r_frame_rate"));
                    } else if (type.equals("audio") && !hasAudio) {
                        hasAudio = true;
                        double streamDuration = number(stream, "duration");
                        audioDuration = streamDuration > 0 ? streamDuration : 0;
                        sampleRate = (int) number(stream, "sample_rate");
                        channels = (int) number(stream, "channels");
                    }
                }
            }
            if (videoDuration <= 0) videoDuration = formatDuration;
            if (audioDuration <= 0) audioDuration = formatDuration;
            return new MediaInfo(hasVideo, hasAudio, videoDuration, audioDuration, formatDuration,
                    width, height, fps, sampleRate, channels);
        } catch (RuntimeException e) {
            throw new BusinessException(400, "无法解析媒体探测结果");
        }
    }

    private static double number(com.google.gson.JsonObject object, String key) {
        if (!object.has(key) || !object.get(key).isJsonPrimitive()) return 0;
        try {
            String raw = object.get(key).getAsString();
            if (raw == null || raw.isBlank() || raw.equalsIgnoreCase("N/A")) return 0;
            return Double.parseDouble(raw);
        } catch (RuntimeException e) {
            return 0;
        }
    }

    private static String string(com.google.gson.JsonObject object, String key) {
        if (!object.has(key) || !object.get(key).isJsonPrimitive()) return "";
        return object.get(key).getAsString();
    }

    private static double fraction(String value) {
        if (value == null || value.isBlank()) return 0;
        try {
            int slash = value.indexOf('/');
            if (slash > 0) {
                double a = Double.parseDouble(value.substring(0, slash));
                double b = Double.parseDouble(value.substring(slash + 1));
                return b == 0 ? 0 : a / b;
            }
            return Double.parseDouble(value);
        } catch (RuntimeException e) {
            return 0;
        }
    }

    List<String> trimArgs(Path input, Path output, long sourceInMs, long sourceOutMs) {
        double start = sourceInMs / 1000.0;
        double duration = (sourceOutMs - sourceInMs) / 1000.0;
        return List.of(
                "-nostdin", "-hide_banner", "-loglevel", "error", "-y",
                "-protocol_whitelist", "file",
                "-format_whitelist", VideoPostTools.FFMPEG_VIDEO_FORMATS,
                "-i", input.toString(),
                "-ss", seconds(start), "-t", seconds(duration),
                "-map", "0:v:0", "-an", "-sn", "-dn",
                "-c:v", "libx264", "-preset", "veryfast", "-crf", "16", "-pix_fmt", "yuv420p",
                "-movflags", "+faststart", output.toString());
    }

    public void trim(Path input, Path output, long sourceInMs, long sourceOutMs) {
        var result = tools.run(tools.ffmpeg(), trimArgs(input, output, sourceInMs, sourceOutMs),
                output.getParent(), tools.renderTimeoutSeconds());
        requireProcess(result, "视频裁切失败");
        requireOutput(output, "视频裁切输出");
    }

    List<String> faceFusionArgs(Path audio, Path video, Path output, String model, String provider) {
        return List.of(
                "headless-run",
                "-s", audio.toString(),
                "-t", video.toString(),
                "-o", output.toString(),
                "--processors", "lip_syncer",
                "--lip-syncer-model", model,
                "--execution-providers", provider);
    }

    public void faceFusion(Path audio, Path video, Path output) {
        var tool = tools.facefusion();
        var result = tools.run(tool.executable(), faceFusionArgs(audio, video, output, tool.model(), tool.provider()),
                output.getParent(), tools.toolTimeoutSeconds());
        requireProcess(result, "FaceFusion 口型修正失败");
        requireOutput(output, "FaceFusion 输出");
    }

    List<String> realesrganArgs(Path input, Path output, String model) {
        return List.of(
                "-i", input.toString(),
                "-o", output.toString(),
                "-p", "realesrgan",
                "--realesrgan-model", model,
                "-s", "4");
    }

    public void realesrgan(Path input, Path output) {
        var tool = tools.realesrgan();
        var result = tools.run(tool.executable(), realesrganArgs(input, output, tool.model()),
                output.getParent(), tools.toolTimeoutSeconds());
        requireProcess(result, "Video2X Real-ESRGAN 超分失败");
        requireOutput(output, "Real-ESRGAN 输出");
    }

    List<String> rifeArgs(Path input, Path output, String model) {
        return List.of(
                "-i", input.toString(),
                "-o", output.toString(),
                "-p", "rife",
                "--rife-model", model,
                "-m", "2");
    }

    public void rife(Path input, Path output) {
        var tool = tools.rife();
        var result = tools.run(tool.executable(), rifeArgs(input, output, tool.model()),
                output.getParent(), tools.toolTimeoutSeconds());
        requireProcess(result, "Video2X RIFE 补帧失败");
        requireOutput(output, "RIFE 输出");
    }

    List<String> composeArgs(List<Path> clips, List<AudioInput> audio, Path output,
                             int width, int height, int fps, long totalDurationMs, boolean silent) {
        if (clips.isEmpty()) throw new BusinessException(400, "没有可合成的动态镜头");
        List<String> args = new ArrayList<>();
        args.addAll(List.of("-nostdin", "-hide_banner", "-loglevel", "error", "-y"));
        for (Path clip : clips) {
            args.addAll(List.of("-protocol_whitelist", "file",
                    "-format_whitelist", VideoPostTools.FFMPEG_VIDEO_FORMATS,
                    "-i", clip.toString()));
        }
        for (AudioInput input : audio) {
            args.addAll(List.of("-protocol_whitelist", "file",
                    "-format_whitelist", VideoPostTools.FFMPEG_INPUT_FORMATS,
                    "-i", input.path().toString()));
        }
        String filter = buildFilter(clips.size(), audio, width, height, fps, totalDurationMs, silent);
        args.addAll(List.of("-filter_complex", filter, "-map", "[vout]"));
        if (!silent) args.addAll(List.of("-map", "[aout]"));
        args.addAll(List.of("-c:v", "libx264", "-preset", "medium", "-crf", "18", "-pix_fmt", "yuv420p",
                "-r", String.valueOf(fps), "-movflags", "+faststart"));
        if (silent) {
            args.add("-an");
        } else {
            args.addAll(List.of("-c:a", "aac", "-b:a", "192k", "-ar", "48000", "-ac", "2"));
        }
        args.addAll(List.of("-t", seconds(totalDurationMs / 1000.0), "-sn", "-dn", output.toString()));
        return args;
    }

    public void compose(List<Path> clips, List<AudioInput> audio, Path output,
                        int width, int height, int fps, long totalDurationMs, boolean silent) {
        var result = tools.run(tools.ffmpeg(), composeArgs(clips, audio, output, width, height, fps, totalDurationMs, silent),
                output.getParent(), tools.renderTimeoutSeconds());
        requireProcess(result, "FFmpeg 合成失败");
        requireOutput(output, "成片输出");
    }

    String buildFilter(int clips, List<AudioInput> audio, int width, int height, int fps, long totalDurationMs, boolean silent) {
        int audioCount = audio.size();
        List<String> parts = new ArrayList<>();
        for (int i = 0; i < clips; i++) {
            parts.add("[" + i + ":v]fps=" + fps
                    + ",scale=" + width + ":" + height + ":force_original_aspect_ratio=increase:flags=lanczos"
                    + ",crop=" + width + ":" + height + ",setsar=1,format=yuv420p,setpts=PTS-STARTPTS[v" + i + "]");
        }
        if (clips == 1) {
            parts.add("[v0]null[vout]");
        } else {
            StringBuilder concat = new StringBuilder();
            for (int i = 0; i < clips; i++) concat.append("[v").append(i).append("]");
            concat.append("concat=n=").append(clips).append(":v=1:a=0[vout]");
            parts.add(concat.toString());
        }
        if (!silent) {
            for (int j = 0; j < audioCount; j++) {
                int inputIndex = clips + j;
                parts.add("[" + inputIndex + ":a]aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo"
                        + ",adelay=" + audio.get(j).startMs() + ":all=1[a" + j + "]");
            }
            String duration = seconds(totalDurationMs / 1000.0);
            if (audioCount == 1) {
                parts.add("[a0]apad=whole_dur=" + duration + ",atrim=duration=" + duration + ",asetpts=PTS-STARTPTS[aout]");
            } else {
                StringBuilder mix = new StringBuilder();
                for (int j = 0; j < audioCount; j++) mix.append("[a").append(j).append("]");
                mix.append("amix=inputs=").append(audioCount).append(":duration=longest:normalize=0")
                        .append(",apad=whole_dur=").append(duration)
                        .append(",atrim=duration=").append(duration).append(",asetpts=PTS-STARTPTS[aout]");
                parts.add(mix.toString());
            }
        }
        return String.join(";", parts);
    }

    public void verifyOutput(Path output, int expectedWidth, int expectedHeight, int expectedFps,
                             long expectedDurationMs, boolean silent) {
        long size;
        try {
            size = Files.size(output);
        } catch (IOException e) {
            throw new BusinessException(409, "成片输出不存在");
        }
        if (size <= 0) throw new BusinessException(409, "成片输出为空");
        if (size > MAX_OUTPUT_BYTES) throw new BusinessException(413, "成片输出超过 50MB 上限");
        var info = probe(output);
        if (!info.hasVideo()) throw new BusinessException(409, "成片缺少视频轨");
        if (info.width() != expectedWidth || info.height() != expectedHeight) {
            throw new BusinessException(409, "成片分辨率与目标不一致：" + info.width() + "x" + info.height());
        }
        if (Math.abs(info.fps() - expectedFps) > 0.05) {
            throw new BusinessException(409, "成片帧率与目标不一致：" + info.fps());
        }
        double toleranceMs = Math.max(120.0, 2000.0 / expectedFps + 20.0);
        if (Math.abs(info.videoDurationSeconds() * 1000.0 - expectedDurationMs) > toleranceMs) {
            throw new BusinessException(409, "成片时长与时间线不一致");
        }
        if (silent) {
            if (info.hasAudio()) throw new BusinessException(409, "无声成片不应包含音轨");
        } else {
            if (!info.hasAudio()) throw new BusinessException(409, "有声成片缺少音轨");
            if (Math.abs(info.audioDurationSeconds() * 1000.0 - expectedDurationMs) > toleranceMs + 100) {
                throw new BusinessException(409, "成片音轨时长与时间线不一致");
            }
        }
    }

    private void requireProcess(VideoPostTools.ProcessResult result, String prefix) {
        if (result.exitCode() != 0) {
            String detail = VideoPostTools.shorten(result.output());
            throw new BusinessException(409, prefix + (detail.isBlank() ? "" : "：" + detail));
        }
    }

    private static void requireOutput(Path output, String label) {
        try {
            if (!Files.isRegularFile(output) || Files.size(output) <= 0) {
                throw new BusinessException(409, label + "不存在或为空，工具未产生有效结果");
            }
            if (Files.size(output) > MAX_OUTPUT_BYTES) {
                throw new BusinessException(413, label + "超过 50MB 上限");
            }
        } catch (IOException e) {
            throw new BusinessException(409, label + "无法读取");
        }
    }

    private static String seconds(double value) {
        return String.format(Locale.ROOT, "%.3f", value);
    }

    public record MediaInfo(boolean hasVideo, boolean hasAudio, double videoDurationSeconds,
                            double audioDurationSeconds, double formatDurationSeconds,
                            int width, int height, double fps, int sampleRate, int channels) {}

    public record AudioInput(Path path, long startMs) {}
}
