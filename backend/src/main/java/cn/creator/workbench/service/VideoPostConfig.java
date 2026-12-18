package cn.creator.workbench.service;

import com.google.gson.*;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;

import java.nio.charset.StandardCharsets;
import java.nio.file.*;
import java.util.ArrayList;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Set;
import java.util.regex.Pattern;

/**
 * 视频后期选配增强工具的启用开关与白名单模型配置。
 *
 * <p>只读取项目根目录 model.local 可选 videoPost 段；缺省、未启用或缺少白名单模型时
 * 一律不可用。FFmpeg/ffprobe 基础路径仍由既有配置/环境变量提供。配置内容不会回传浏览器路径。</p>
 */
@Component
public class VideoPostConfig {
    private static final Pattern MODEL_NAME = Pattern.compile("[A-Za-z0-9_.-]{1,100}");
    private static final Set<String> PROVIDERS = Set.of("directml");
    private final Path overrideConfig;

    public VideoPostConfig(@Value("${workbench.video-post.model-config:}") String modelConfig) {
        this.overrideConfig = modelConfig == null || modelConfig.isBlank() ? null : Path.of(modelConfig).toAbsolutePath().normalize();
    }

    public Path modelConfigPath() {
        if (overrideConfig != null) return overrideConfig;
        Path base = Path.of("").toAbsolutePath().normalize();
        Path config = base.resolve("model.local");
        if (!Files.isRegularFile(config) && base.getFileName().toString().equals("backend")) config = base.resolveSibling("model.local");
        return config;
    }

    public Loaded load() {
        Path path = modelConfigPath();
        if (!Files.isRegularFile(path)) {
            String problem = "未找到项目 model.local 的 videoPost 配置，选配增强默认关闭";
            return new Loaded(false, problem, Video2x.disabled(problem), Facefusion.disabled(problem));
        }
        try {
            var parsed = JsonParser.parseString(Files.readString(path, StandardCharsets.UTF_8));
            if (!parsed.isJsonObject()) {
                String problem = "model.local 格式无效，选配增强默认关闭";
                return new Loaded(false, problem, Video2x.disabled(problem), Facefusion.disabled(problem));
            }
            var root = parsed.getAsJsonObject();
            if (!root.has("videoPost") || !root.get("videoPost").isJsonObject()) {
                String problem = "model.local 未配置 videoPost，选配增强默认关闭";
                return new Loaded(false, problem, Video2x.disabled(problem), Facefusion.disabled(problem));
            }
            var videoPost = root.getAsJsonObject("videoPost");
            if (!bool(videoPost, "enabled")) {
                String problem = "model.local 的 videoPost 未启用，选配增强默认关闭";
                return new Loaded(false, problem, Video2x.disabled(problem), Facefusion.disabled(problem));
            }
            var video2x = parseVideo2x(videoPost);
            var facefusion = parseFacefusion(videoPost);
            String problem = video2x.enabled() || facefusion.enabled() ? null : "model.local 的 videoPost 未启用任何选配工具";
            return new Loaded(problem == null, problem, video2x, facefusion);
        } catch (Exception e) {
            String problem = "model.local 无法读取或不是有效 JSON，选配增强默认关闭";
            return new Loaded(false, problem, Video2x.disabled(problem), Facefusion.disabled(problem));
        }
    }

    private Video2x parseVideo2x(JsonObject videoPost) {
        var item = obj(videoPost, "video2x");
        if (item == null) return Video2x.disabled("model.local 未配置 videoPost.video2x");
        if (!bool(item, "enabled")) return Video2x.disabled("model.local 的 videoPost.video2x 未启用");
        var problems = new ArrayList<String>();
        String executable = executable(item, problems, "videoPost.video2x.executable");
        List<String> realesrgan = whitelist(item, "realesrganModels", problems, "videoPost.video2x.realesrganModels");
        List<String> rife = whitelist(item, "rifeModels", problems, "videoPost.video2x.rifeModels");
        String problem = problems.isEmpty() ? null : String.join("；", problems);
        return new Video2x(problem == null, problem, executable, realesrgan, rife);
    }

    private Facefusion parseFacefusion(JsonObject videoPost) {
        var item = obj(videoPost, "facefusion");
        if (item == null) return Facefusion.disabled("model.local 未配置 videoPost.facefusion");
        if (!bool(item, "enabled")) return Facefusion.disabled("model.local 的 videoPost.facefusion 未启用");
        var problems = new ArrayList<String>();
        String executable = executable(item, problems, "videoPost.facefusion.executable");
        List<String> lipModels = whitelist(item, "lipSyncerModels", problems, "videoPost.facefusion.lipSyncerModels");
        List<String> providers = whitelist(item, "executionProviders", problems, "videoPost.facefusion.executionProviders", true);
        String provider = null;
        if (!providers.isEmpty()) {
            if (!providers.contains("directml")) {
                problems.add("videoPost.facefusion.executionProviders 白名单须包含 directml");
            } else {
                provider = "directml";
            }
        }
        String problem = problems.isEmpty() ? null : String.join("；", problems);
        return new Facefusion(problem == null, problem, executable, lipModels, provider);
    }

    private static String executable(JsonObject item, List<String> problems, String path) {
        if (!item.has("executable") || item.get("executable").isJsonNull()) return null;
        var value = item.get("executable");
        if (!value.isJsonPrimitive() || !value.getAsJsonPrimitive().isString()) {
            problems.add("配置无效：" + path + " 须为字符串");
            return null;
        }
        String text = value.getAsString().strip();
        if (text.isEmpty() || text.length() > 400 || text.chars().anyMatch(ch -> ch < 32 || ch == 127)) {
            problems.add("配置无效：" + path);
            return null;
        }
        return text;
    }

    private static List<String> whitelist(JsonObject item, String key, List<String> problems, String path) {
        return whitelist(item, key, problems, path, false);
    }

    private static List<String> whitelist(JsonObject item, String key, List<String> problems, String path, boolean lowercase) {
        if (!item.has(key) || item.get(key).isJsonNull()) {
            problems.add("缺少白名单配置：" + path);
            return List.of();
        }
        var value = item.get(key);
        if (!value.isJsonArray() || value.getAsJsonArray().isEmpty() || value.getAsJsonArray().size() > 20) {
            problems.add("配置无效：" + path + " 须为非空白名单数组");
            return List.of();
        }
        var result = new LinkedHashSet<String>();
        for (var raw : value.getAsJsonArray()) {
            if (!raw.isJsonPrimitive() || !raw.getAsJsonPrimitive().isString()) {
                problems.add("配置无效：" + path + " 仅接受模型/选项名称字符串");
                return List.of();
            }
            String name = raw.getAsString().strip();
            if (lowercase) name = name.toLowerCase(java.util.Locale.ROOT);
            if (!MODEL_NAME.matcher(name).matches() || name.contains("..")) {
                problems.add("配置无效：" + path + " 仅接受英文字母、数字、点、横杠和下划线");
                return List.of();
            }
            if (lowercase && !PROVIDERS.contains(name)) {
                problems.add("配置无效：" + path + " 仅支持 directml");
                return List.of();
            }
            result.add(name);
        }
        return List.copyOf(result);
    }

    private static JsonObject obj(JsonObject parent, String key) {
        if (parent == null || !parent.has(key) || !parent.get(key).isJsonObject()) return null;
        return parent.getAsJsonObject(key);
    }

    private static boolean bool(JsonObject item, String key) {
        var value = item.get(key);
        return value != null && value.isJsonPrimitive() && value.getAsJsonPrimitive().isBoolean() && value.getAsBoolean();
    }

    public record Loaded(boolean usable, String problem, Video2x video2x, Facefusion facefusion) {}

    public record Video2x(boolean enabled, String problem, String executable,
                          List<String> realesrganModels, List<String> rifeModels) {
        static Video2x disabled(String problem) {
            return new Video2x(false, problem, null, List.of(), List.of());
        }
    }

    public record Facefusion(boolean enabled, String problem, String executable,
                             List<String> lipSyncerModels, String executionProvider) {
        static Facefusion disabled(String problem) {
            return new Facefusion(false, problem, null, List.of(), null);
        }
    }
}
