package cn.creator.workbench.service;

import com.google.gson.*;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.*;
import java.util.*;
import java.util.concurrent.TimeUnit;

@Component
public class H3MediaProbe {
    public record VideoInfo(double durationSeconds, long durationMs, int frameCount, double fps) {}
    public record AudioInfo(double durationSeconds, long durationMs) {}

    private static final double MAX_VIDEO_SECONDS = 15.5;
    private final String ffprobe;

    public H3MediaProbe(@Value("${workbench.ffprobe:${CREATOR_FFPROBE_PATH:ffprobe}}") String ffprobe) {
        this.ffprobe = ffprobe;
    }

    public VideoInfo inspectVideo(byte[] bytes, String mediaType) {
        String extension = switch (mediaType) {
            case "video/mp4" -> ".mp4";
            case "video/webm" -> ".webm";
            default -> throw new BusinessException(400, "视频参考只支持 MP4 或 WebM");
        };
        String demuxer = mediaType.equals("video/mp4") ? "mov" : "matroska";
        checkBytes(bytes, "视频原件");
        var metadata = probeBytes(bytes, extension, demuxer, true,
                "stream=codec_type,avg_frame_rate,r_frame_rate,duration,nb_frames:format=duration", "视频参考");
        var video = firstVideo(metadata);
        double fps = videoFps(video);
        if (fps <= 0) throw new BusinessException(409, "视频参考缺少可验证的帧率");
        double duration = videoDuration(video, metadata, fps);
        long declaredFrames = frameCount(video);
        if (duration > MAX_VIDEO_SECONDS || declaredFrames > Math.round(MAX_VIDEO_SECONDS * fps))
            throw new BusinessException(409, "视频参考超过 15 秒上限，已停止解码");
        var counted = probeBytes(bytes, extension, demuxer, false,
                "stream=codec_type,avg_frame_rate,r_frame_rate,duration,nb_frames,nb_read_frames:format=duration", "视频参考");
        var actual = firstVideo(counted);
        double actualFps = videoFps(actual);
        if (actualFps <= 0) actualFps = fps;
        long frames = frameCount(actual);
        if (frames <= 0) frames = declaredFrames;
        double actualDuration = number(actual, "duration");
        if (actualDuration <= 0 && frames > 0) actualDuration = frames / actualFps;
        if (actualDuration <= 0) actualDuration = duration;
        if (frames <= 0) throw new BusinessException(409, "视频参考缺少可验证的实测帧数");
        if (actualDuration <= 0 || actualDuration > 86400) throw new BusinessException(409, "视频参考缺少可验证的时长");
        return new VideoInfo(actualDuration, Math.round(actualDuration * 1000),
                (int) Math.min(Integer.MAX_VALUE, frames), actualFps);
    }

    public AudioInfo inspectAudio(byte[] bytes, String mediaType) {
        String extension;
        String demuxer;
        switch (mediaType) {
            case "audio/wav", "audio/x-wav" -> { extension = ".wav"; demuxer = "wav"; }
            case "audio/mpeg" -> { extension = ".mp3"; demuxer = "mp3"; }
            case "audio/flac" -> { extension = ".flac"; demuxer = "flac"; }
            default -> throw new BusinessException(400, "音频引导只支持 WAV、MP3 或 FLAC");
        }
        checkBytes(bytes, "音频原件");
        var root = probeBytes(bytes, extension, demuxer, true, "format=duration:stream=codec_type,duration", "音频参考");
        double duration = 0;
        if (root.has("streams")) for (var raw : root.getAsJsonArray("streams")) {
            var stream = raw.getAsJsonObject();
            if ("audio".equals(string(stream, "codec_type"))) {
                duration = number(stream, "duration");
                if (duration > 0) break;
            }
        }
        if (duration <= 0) duration = number(root.has("format") ? root.getAsJsonObject("format") : null, "duration");
        if (duration <= 0 || duration > 86400) throw new BusinessException(409, "音频参考缺少可验证的时长");
        return new AudioInfo(duration, Math.round(duration * 1000));
    }

    private JsonObject probeBytes(byte[] bytes, String extension, String demuxer, boolean metadataOnly,
                                  String entries, String label) {
        Path input = null;
        Path output = null;
        Process process = null;
        try {
            input = Files.createTempFile("creator-h3-probe-", extension);
            output = Files.createTempFile("creator-h3-probe-", ".json");
            Files.write(input, bytes);
            var command = new ArrayList<String>();
            command.add(ffprobe);
            command.addAll(List.of("-v", "error", "-protocol_whitelist", "file", "-f", demuxer));
            if (entries.startsWith("format=duration") || entries.startsWith("stream=")) {
                command.addAll(List.of("-select_streams", metadataOnly && entries.startsWith("format") ? "a:0" : "v:0"));
            }
            if (!metadataOnly) command.add("-count_frames");
            command.addAll(List.of("-show_entries", entries, "-of", "json", input.toString()));
            var builder = new ProcessBuilder(command).redirectErrorStream(true).redirectOutput(output.toFile());
            process = builder.start();
            process.getOutputStream().close();
            if (!process.waitFor(35, TimeUnit.SECONDS)) throw new BusinessException(503, label + "测量超时");
            if (process.exitValue() != 0 || Files.size(output) > 2_000_000) throw new BusinessException(409, label + "无法解码或格式无效");
            return JsonParser.parseString(Files.readString(output, StandardCharsets.UTF_8)).getAsJsonObject();
        } catch (BusinessException e) {
            throw e;
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            throw new BusinessException(503, label + "测量已中断");
        } catch (IOException e) {
            throw new BusinessException(503, "无法运行本机媒体测量工具");
        } finally {
            if (process != null && process.isAlive()) process.destroyForcibly();
            for (Path file : Arrays.asList(input, output)) if (file != null) try { Files.deleteIfExists(file); } catch (IOException ignored) { }
        }
    }

    private static void checkBytes(byte[] bytes, String label) {
        if (bytes == null || bytes.length == 0) throw new BusinessException(409, label + "为空");
        if (bytes.length > 50 * 1024 * 1024) throw new BusinessException(413, label + "超过 50MB 素材上限");
    }

    private static JsonObject firstVideo(JsonObject root) {
        if (root.has("streams")) for (var raw : root.getAsJsonArray("streams")) {
            var stream = raw.getAsJsonObject();
            if ("video".equals(string(stream, "codec_type"))) return stream;
        }
        throw new BusinessException(409, "视频参考缺少画面轨");
    }

    private static double videoFps(JsonObject video) {
        double fps = fraction(video.has("avg_frame_rate") ? video.get("avg_frame_rate").getAsString() : "");
        if (fps <= 0) fps = fraction(video.has("r_frame_rate") ? video.get("r_frame_rate").getAsString() : "");
        return fps;
    }

    private static double videoDuration(JsonObject video, JsonObject root, double fps) {
        double duration = number(video, "duration");
        if (duration > 0) return duration;
        long frames = frameCount(video);
        if (frames > 0 && fps > 0) return frames / fps;
        return number(root.has("format") ? root.getAsJsonObject("format") : null, "duration");
    }

    private static long frameCount(JsonObject video) {
        long frames = integer(video.has("nb_read_frames") ? string(video, "nb_read_frames") : "");
        if (frames <= 0) frames = integer(video.has("nb_frames") ? string(video, "nb_frames") : "");
        return frames;
    }

    private static String string(JsonObject data, String key) {
        if (data == null || !data.has(key) || data.get(key).isJsonNull()) return "";
        try { return data.get(key).getAsString(); } catch (Exception e) { return ""; }
    }

    private static double number(JsonObject data, String key) {
        if (data == null || !data.has(key) || data.get(key).isJsonNull()) return 0;
        try { double value = data.get(key).getAsDouble(); return Double.isFinite(value) ? value : 0; }
        catch (Exception e) { return 0; }
    }

    private static long integer(String raw) {
        try { return Long.parseLong(raw.trim()); } catch (Exception e) { return 0; }
    }

    private static double fraction(String raw) {
        try {
            int slash = raw.indexOf('/');
            if (slash < 0) return Double.parseDouble(raw);
            double denominator = Double.parseDouble(raw.substring(slash + 1));
            return denominator == 0 ? 0 : Double.parseDouble(raw.substring(0, slash)) / denominator;
        } catch (Exception e) { return 0; }
    }
}
