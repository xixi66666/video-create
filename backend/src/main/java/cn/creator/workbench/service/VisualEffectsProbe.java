package cn.creator.workbench.service;

import com.google.gson.*;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;

import java.io.File;
import java.io.IOException;
import java.nio.file.*;
import java.util.List;
import java.util.concurrent.TimeUnit;

/** 只读探测视觉特效输入的帧率、尺寸和实际解码帧数，用于拒绝尺寸或帧数不匹配与补静帧。 */
@Component
public class VisualEffectsProbe {
    private final String ffprobe;

    public VisualEffectsProbe(@Value("${workbench.ffprobe:${CREATOR_FFPROBE_PATH:ffprobe}}") String ffprobe) {
        this.ffprobe = ffprobe;
    }

    public VideoInfo probeVideo(byte[] bytes, String extension) {
        if (bytes == null || bytes.length == 0 || bytes.length > 50 * 1024 * 1024) {
            throw new BusinessException(413, "视频原件为空或超过 50MB 素材上限");
        }
        String ext = switch (extension.toLowerCase()) {
            case "mp4" -> ".mp4";
            case "webm" -> ".webm";
            default -> throw new BusinessException(400, "只支持 MP4 或 WebM 视频原件");
        };
        Path input = null;
        Path log = null;
        Process process = null;
        try {
            input = Files.createTempFile("creator-vfx-probe-", ext);
            log = Files.createTempFile("creator-vfx-probe-", ".json");
            Files.write(input, bytes);
            var command = List.of(ffprobe, "-v", "error", "-protocol_whitelist", "file", "-count_frames",
                    "-show_entries", "format=duration:stream=codec_type,width,height,avg_frame_rate,r_frame_rate,nb_frames,nb_read_frames",
                    "-of", "json", input.toString());
            process = new ProcessBuilder(command).redirectErrorStream(true).redirectOutput(log.toFile()).start();
            process.getOutputStream().close();
            if (!process.waitFor(25, TimeUnit.SECONDS)) throw new BusinessException(503, "视频探测超时，请缩短输入或检查本机 ffprobe");
            if (process.exitValue() != 0 || Files.size(log) > 2_000_000) throw new BusinessException(409, "视频原件无法解码，无法校验帧率、尺寸与帧数");
            var parsed = JsonParser.parseString(Files.readString(log, java.nio.charset.StandardCharsets.UTF_8)).getAsJsonObject();
            if (!parsed.has("streams") || !parsed.get("streams").isJsonArray()) throw new BusinessException(409, "视频原件缺少可验证的视频轨");
            JsonObject video = null;
            for (var raw : parsed.getAsJsonArray("streams")) {
                var stream = raw.getAsJsonObject();
                if ("video".equals(text(stream, "codec_type"))) { video = stream; break; }
            }
            if (video == null) throw new BusinessException(409, "视频原件缺少可验证的视频轨");
            int width = integer(video, "width");
            int height = integer(video, "height");
            if (width < 32 || height < 32 || width > 4096 || height > 4096) throw new BusinessException(409, "视频尺寸超出本机局部重绘支持范围");
            double fps = fps(text(video, "avg_frame_rate"), text(video, "r_frame_rate"));
            int frames = integer(video, "nb_read_frames");
            if (frames <= 0) frames = integer(video, "nb_frames");
            if (frames <= 0) {
                double duration = number(parsed.has("format") && parsed.get("format").isJsonObject() ? parsed.getAsJsonObject("format") : null, "duration");
                if (duration > 0 && fps > 0) frames = (int) Math.round(duration * fps);
            }
            if (fps <= 0 || frames <= 0) throw new BusinessException(409, "视频原件缺少可信的帧率或帧数信息");
            return new VideoInfo(width, height, frames, fps);
        } catch (BusinessException e) {
            throw e;
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            throw new BusinessException(503, "视频探测已中断");
        } catch (IOException e) {
            throw new BusinessException(503, "无法运行本机 ffprobe 探测视频，请检查媒体工具配置");
        } finally {
            if (process != null && process.isAlive()) process.destroyForcibly();
            delete(input);
            delete(log);
        }
    }

    private static double fps(String avg, String r) {
        double a = rational(avg);
        return a > 0 ? a : rational(r);
    }

    private static double rational(String value) {
        if (value == null || value.isBlank()) return 0;
        try {
            int slash = value.indexOf('/');
            if (slash < 0) return Double.parseDouble(value);
            double num = Double.parseDouble(value.substring(0, slash));
            double den = Double.parseDouble(value.substring(slash + 1));
            return den > 0 ? num / den : 0;
        } catch (NumberFormatException e) {
            return 0;
        }
    }

    private static int integer(JsonObject obj, String key) {
        if (obj == null || !obj.has(key) || obj.get(key).isJsonNull()) return 0;
        try {
            return obj.get(key).getAsInt();
        } catch (Exception e) {
            try {
                return Integer.parseInt(obj.get(key).getAsString());
            } catch (Exception ignored) {
                return 0;
            }
        }
    }

    private static double number(JsonObject obj, String key) {
        if (obj == null || !obj.has(key) || obj.get(key).isJsonNull()) return 0;
        try {
            double value = obj.get(key).getAsDouble();
            return Double.isFinite(value) ? value : 0;
        } catch (Exception e) {
            return 0;
        }
    }

    private static String text(JsonObject obj, String key) {
        if (obj == null || !obj.has(key) || obj.get(key).isJsonNull()) return "";
        try {
            return obj.get(key).getAsString();
        } catch (Exception e) {
            return "";
        }
    }

    private static void delete(Path path) {
        if (path != null) try { Files.deleteIfExists(path); } catch (IOException ignored) { /* 临时文件由系统回收。 */ }
    }

    public record VideoInfo(int width, int height, int frames, double fps) {}
}
