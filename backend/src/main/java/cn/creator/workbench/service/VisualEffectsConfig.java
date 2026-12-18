package cn.creator.workbench.service;

import com.google.gson.*;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;

import java.nio.charset.StandardCharsets;
import java.nio.file.*;
import java.util.ArrayList;
import java.util.List;
import java.util.regex.Pattern;

/** 视觉特效模型与开关只从项目本地 model.local 的可选 visualEffects 读取，不写死权重。 */
@Component
public class VisualEffectsConfig {
    static final Pattern WEIGHT_NAME = Pattern.compile("[A-Za-z0-9_.-]{1,200}");

    private final Path overrideConfig;
    private final Path configDir;

    public VisualEffectsConfig(@Value("${workbench.visual-effects.model-config:}") String modelConfig,
                               @Value("${workbench.visual-effects.config-dir:config}") String configDir) {
        this.overrideConfig = modelConfig == null || modelConfig.isBlank() ? null : Path.of(modelConfig).toAbsolutePath().normalize();
        this.configDir = Path.of(configDir).toAbsolutePath().normalize();
    }

    public Path configDir() {
        return configDir;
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
        if (!Files.isRegularFile(path)) return new Loaded(false, "未找到 model.local，请在项目的 model.local 中配置 visualEffects", null);
        try {
            var parsed = JsonParser.parseString(Files.readString(path, StandardCharsets.UTF_8));
            if (!parsed.isJsonObject()) return new Loaded(false, "model.local 格式无效", null);
            var root = parsed.getAsJsonObject();
            if (!root.has("visualEffects") || !root.get("visualEffects").isJsonObject()) {
                return new Loaded(false, "model.local 未配置 visualEffects", null);
            }
            var vfx = root.getAsJsonObject("visualEffects");
            if (!bool(vfx, "enabled")) return new Loaded(false, "model.local 的 visualEffects 未启用", vfx);
            return new Loaded(true, null, vfx);
        } catch (Exception e) {
            return new Loaded(false, "model.local 无法读取或不是有效 JSON", null);
        }
    }

    public FluxSettings fluxKlein(Loaded loaded) {
        if (!loaded.usable()) return FluxSettings.disabled(loaded.problem());
        var item = obj(loaded.vfx(), "fluxKlein");
        if (item == null) return FluxSettings.disabled("未配置 visualEffects.fluxKlein");
        if (!bool(item, "enabled")) return FluxSettings.disabled("visualEffects.fluxKlein 未启用");
        var problems = new ArrayList<String>();
        String unet = weight(item, "unetName", problems, "fluxKlein.unetName");
        String clip = weight(item, "clipName", problems, "fluxKlein.clipName");
        String vae = weight(item, "vaeName", problems, "fluxKlein.vaeName");
        int steps = integer(item, "steps", 20, 1, 100, problems, "fluxKlein.steps");
        double guidance = number(item, "guidance", 5.0, 0.0, 100.0, problems, "fluxKlein.guidance");
        String problem = problems.isEmpty() ? null : String.join("；", problems);
        return new FluxSettings(true, problem, unet, clip, vae, steps, guidance);
    }

    public Sam3Settings sam3(Loaded loaded) {
        if (!loaded.usable()) return Sam3Settings.disabled(loaded.problem());
        var item = obj(loaded.vfx(), "sam3");
        if (item == null) return Sam3Settings.disabled("未配置 visualEffects.sam3");
        if (!bool(item, "enabled")) return Sam3Settings.disabled("visualEffects.sam3 未启用");
        var problems = new ArrayList<String>();
        String checkpoint = weight(item, "checkpointName", problems, "sam3.checkpointName");
        double threshold = number(item, "detectionThreshold", 0.5, 0.0, 1.0, problems, "sam3.detectionThreshold");
        int refine = integer(item, "refineIterations", 2, 0, 5, problems, "sam3.refineIterations");
        int maxObjects = integer(item, "maxObjects", 4, 0, 64, problems, "sam3.maxObjects");
        int detectInterval = integer(item, "detectInterval", 1, 1, 60, problems, "sam3.detectInterval");
        String problem = problems.isEmpty() ? null : String.join("；", problems);
        return new Sam3Settings(true, problem, checkpoint, threshold, refine, maxObjects, detectInterval);
    }

    public H3Settings h3FunControl(Loaded loaded) {
        if (!loaded.usable()) return H3Settings.disabled(loaded.problem());
        var item = obj(loaded.vfx(), "h3FunControl");
        if (item == null) return H3Settings.disabled("未配置 visualEffects.h3FunControl");
        if (!bool(item, "enabled")) return H3Settings.disabled("visualEffects.h3FunControl 未启用");
        var problems = new ArrayList<String>();
        String patch = weight(item, "modelPatchName", problems, "h3FunControl.modelPatchName");
        String unet = weight(item, "unetName", problems, "h3FunControl.unetName");
        String clip = weight(item, "clipName", problems, "h3FunControl.clipName");
        String videoVae = weight(item, "videoVaeName", problems, "h3FunControl.videoVaeName");
        String audioVae = weight(item, "audioVaeName", problems, "h3FunControl.audioVaeName");
        double strength = number(item, "strength", 1.0, 0.0, 10.0, problems, "h3FunControl.strength");
        int steps = integer(item, "steps", 12, 1, 100, problems, "h3FunControl.steps");
        String problem = problems.isEmpty() ? null : String.join("；", problems);
        return new H3Settings(true, problem, patch, unet, clip, videoVae, audioVae, strength, steps);
    }

    private static String weight(JsonObject item, String key, List<String> problems, String path) {
        String value = text(item, key);
        if (value == null || !WEIGHT_NAME.matcher(value).matches() || value.startsWith(".") || value.contains("..")) {
            problems.add("缺少或无效配置：visualEffects." + path);
            return null;
        }
        return value;
    }

    private static int integer(JsonObject item, String key, int fallback, int min, int max, List<String> problems, String path) {
        if (!item.has(key) || item.get(key).isJsonNull()) return fallback;
        try {
            var value = item.get(key);
            if (!value.isJsonPrimitive() || !value.getAsJsonPrimitive().isNumber()) throw new NumberFormatException();
            int n = value.getAsBigDecimal().intValueExact();
            if (n < min || n > max) throw new NumberFormatException();
            return n;
        } catch (Exception e) {
            problems.add("配置超出范围：visualEffects." + path + " 应为 " + min + " 至 " + max + " 的整数");
            return fallback;
        }
    }

    private static double number(JsonObject item, String key, double fallback, double min, double max, List<String> problems, String path) {
        if (!item.has(key) || item.get(key).isJsonNull()) return fallback;
        try {
            double value = item.get(key).getAsDouble();
            if (!Double.isFinite(value) || value < min || value > max) throw new NumberFormatException();
            return value;
        } catch (Exception e) {
            problems.add("配置超出范围：visualEffects." + path + " 应为 " + min + " 至 " + max + " 的数值");
            return fallback;
        }
    }

    private static JsonObject obj(JsonObject parent, String key) {
        if (parent == null || !parent.has(key) || !parent.get(key).isJsonObject()) return null;
        return parent.getAsJsonObject(key);
    }

    private static String text(JsonObject item, String key) {
        var value = item.get(key);
        if (value == null || !value.isJsonPrimitive() || !value.getAsJsonPrimitive().isString()) return null;
        String s = value.getAsString().trim();
        return s.isEmpty() ? null : s;
    }

    private static boolean bool(JsonObject item, String key) {
        var value = item.get(key);
        return value != null && value.isJsonPrimitive() && value.getAsJsonPrimitive().isBoolean() && value.getAsBoolean();
    }

    public record Loaded(boolean usable, String problem, JsonObject vfx) {}
    public record FluxSettings(boolean enabled, String problem, String unetName, String clipName, String vaeName, int steps, double guidance) {
        static FluxSettings disabled(String problem) { return new FluxSettings(false, problem, null, null, null, 20, 5.0); }
        boolean readyConfig() { return enabled && problem == null; }
    }
    public record Sam3Settings(boolean enabled, String problem, String checkpointName, double threshold, int refineIterations, int maxObjects, int detectInterval) {
        static Sam3Settings disabled(String problem) { return new Sam3Settings(false, problem, null, 0.5, 2, 4, 1); }
        boolean readyConfig() { return enabled && problem == null; }
    }
    public record H3Settings(boolean enabled, String problem, String modelPatchName, String unetName, String clipName, String videoVaeName, String audioVaeName, double strength, int steps) {
        static H3Settings disabled(String problem) { return new H3Settings(false, problem, null, null, null, null, null, 1.0, 12); }
        boolean readyConfig() { return enabled && problem == null; }
    }
}
