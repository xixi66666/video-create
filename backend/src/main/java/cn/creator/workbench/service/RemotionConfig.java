package cn.creator.workbench.service;

import com.google.gson.*;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;

import java.nio.charset.StandardCharsets;
import java.nio.file.*;
import java.util.*;
import java.util.regex.Pattern;

/**
 * Remotion 模板渲染的本机配置。
 *
 * <p>只读取项目根目录 model.local 的可选 remotion 段；缺省、未启用或配置不完整时
 * 一律视为不可用，不静默安装依赖、不下载浏览器、不访问网络。所有路径只在服务端使用，
 * 不返回浏览器。配置中的模板白名单与 templates.json 中的模板必须同时存在。</p>
 */
@Component
public class RemotionConfig {
    private static final Pattern ID = Pattern.compile("[a-z0-9][a-z0-9-]{0,63}");
    private static final Pattern RELATIVE_ENTRY = Pattern.compile("[A-Za-z0-9_./-]{1,160}");
    private static final int MAX_TEMPLATES = 30;
    private static final long MAX_OUTPUT_LIMIT = 50L * 1024 * 1024;

    private final Path overrideConfig;

    public RemotionConfig(@Value("${workbench.remotion.model-config:}") String modelConfig) {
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
        Path base = path.getParent() == null ? Path.of("").toAbsolutePath().normalize() : path.getParent();
        if (!Files.isRegularFile(path)) {
            return disabled(base, "未找到项目 model.local 的 remotion 配置，Remotion 默认关闭");
        }
        try {
            String raw = Files.readString(path, StandardCharsets.UTF_8);
            if (raw.startsWith("\uFEFF")) raw = raw.substring(1);
            var parsed = JsonParser.parseString(raw);
            if (!parsed.isJsonObject()) return disabled(base, "model.local 格式无效，Remotion 默认关闭");
            var root = parsed.getAsJsonObject();
            if (!root.has("remotion") || !root.get("remotion").isJsonObject()) {
                return disabled(base, "model.local 未配置 remotion，Remotion 默认关闭");
            }
            var remotion = root.getAsJsonObject("remotion");
            if (!bool(remotion, "enabled")) return disabled(base, "model.local 的 remotion 未启用，Remotion 默认关闭");
            var problems = new ArrayList<String>();
            String nodeExecutable = optionalString(remotion, "nodeExecutable", "node", problems, "remotion.nodeExecutable");
            String projectDirText = requiredString(remotion, "projectDir", problems, "remotion.projectDir");
            String entry = optionalString(remotion, "entry", "src/index.jsx", problems, "remotion.entry");
            String manifest = optionalString(remotion, "manifest", "templates.json", problems, "remotion.manifest");
            String workDirText = optionalString(remotion, "workDir", ".run/remotion-work", problems, "remotion.workDir");
            String chromeText = optionalNullableString(remotion, "chromeExecutable", problems, "remotion.chromeExecutable");
            List<String> templates = stringList(remotion, "templates", problems, "remotion.templates", ID);
            int timeoutSeconds = intValue(remotion, "timeoutSeconds", 300, 30, 3600, problems, "remotion.timeoutSeconds");
            long maxOutputBytes = longValue(remotion, "maxOutputBytes", MAX_OUTPUT_LIMIT, 1024L * 1024, MAX_OUTPUT_LIMIT, problems, "remotion.maxOutputBytes");
            if (!RELATIVE_ENTRY.matcher(entry).matches() || entry.contains("..") || entry.startsWith("/") || entry.startsWith("\\")) {
                problems.add("remotion.entry 须为模板工程内的相对路径");
            }
            if (!RELATIVE_ENTRY.matcher(manifest).matches() || manifest.contains("..") || manifest.startsWith("/") || manifest.startsWith("\\")) {
                problems.add("remotion.manifest 须为模板工程内的相对路径");
            }
            if (projectDirText == null || workDirText == null) {
                return new Loaded(true, String.join("；", problems), nodeExecutable, null, entry, null, manifest,
                        templates, null, timeoutSeconds, maxOutputBytes);
            }
            Path projectDir = resolvePath(base, projectDirText);
            Path workDir = resolvePath(base, workDirText);
            Path chrome = chromeText == null || chromeText.isBlank() ? null : resolvePath(base, chromeText);
            if (projectDir == null) problems.add("remotion.projectDir 路径无效");
            if (workDir == null) problems.add("remotion.workDir 路径无效");
            if (chrome != null && !Files.isRegularFile(chrome)) problems.add("remotion.chromeExecutable 未找到可执行文件");
            String problem = problems.isEmpty() ? null : String.join("；", problems);
            return new Loaded(true, problem, nodeExecutable, projectDir, entry, workDir, manifest, templates, chrome, timeoutSeconds, maxOutputBytes);
        } catch (Exception e) {
            return disabled(base, "model.local 无法读取或不是有效 JSON，Remotion 默认关闭");
        }
    }

    private static Loaded disabled(Path base, String problem) {
        return new Loaded(false, problem, "node", base.resolve("integrations/remotion").normalize(), "src/index.jsx",
                base.resolve(".run/remotion-work").normalize(), "templates.json", List.of(), null, 300, MAX_OUTPUT_LIMIT);
    }

    private static Path resolvePath(Path base, String value) {
        try {
            Path path = Path.of(value.strip());
            if (!path.isAbsolute()) path = base.resolve(path);
            return path.toAbsolutePath().normalize();
        } catch (InvalidPathException e) {
            return null;
        }
    }

    private static boolean bool(JsonObject object, String key) {
        if (!object.has(key) || object.get(key).isJsonNull()) return false;
        var value = object.get(key);
        return value.isJsonPrimitive() && value.getAsJsonPrimitive().isBoolean() && value.getAsBoolean();
    }

    private static String requiredString(JsonObject object, String key, List<String> problems, String path) {
        if (!object.has(key) || object.get(key).isJsonNull()) {
            problems.add("缺少配置：" + path);
            return null;
        }
        return optionalNullableString(object, key, problems, path);
    }

    private static String optionalString(JsonObject object, String key, String fallback, List<String> problems, String path) {
        if (!object.has(key) || object.get(key).isJsonNull()) return fallback;
        String value = optionalNullableString(object, key, problems, path);
        return value == null ? fallback : value;
    }

    private static String optionalNullableString(JsonObject object, String key, List<String> problems, String path) {
        if (!object.has(key) || object.get(key).isJsonNull()) return null;
        var raw = object.get(key);
        if (!raw.isJsonPrimitive() || !raw.getAsJsonPrimitive().isString()) {
            problems.add("配置无效：" + path + " 须为字符串");
            return null;
        }
        String value = raw.getAsString().strip();
        if (value.isEmpty() || value.length() > 400 || value.chars().anyMatch(ch -> ch < 32 || ch == 127)) {
            problems.add("配置无效：" + path);
            return null;
        }
        return value;
    }

    private static List<String> stringList(JsonObject object, String key, List<String> problems, String path, Pattern pattern) {
        if (!object.has(key) || !object.get(key).isJsonArray() || object.getAsJsonArray(key).isEmpty()) {
            problems.add("缺少白名单配置：" + path);
            return List.of();
        }
        var array = object.getAsJsonArray(key);
        if (array.size() > MAX_TEMPLATES) {
            problems.add("配置无效：" + path + " 数量过多");
            return List.of();
        }
        var result = new LinkedHashSet<String>();
        for (var raw : array) {
            if (!raw.isJsonPrimitive() || !raw.getAsJsonPrimitive().isString()) {
                problems.add("配置无效：" + path + " 仅接受模板编号字符串");
                return List.of();
            }
            String value = raw.getAsString().strip();
            if (!pattern.matcher(value).matches()) {
                problems.add("配置无效：" + path + " 包含非法模板编号");
                return List.of();
            }
            result.add(value);
        }
        return List.copyOf(result);
    }

    private static int intValue(JsonObject object, String key, int fallback, int min, int max, List<String> problems, String path) {
        long value = longValue(object, key, fallback, min, max, problems, path);
        return (int) value;
    }

    private static long longValue(JsonObject object, String key, long fallback, long min, long max, List<String> problems, String path) {
        if (!object.has(key) || object.get(key).isJsonNull()) return fallback;
        try {
            var raw = object.get(key);
            if (!raw.isJsonPrimitive() || !raw.getAsJsonPrimitive().isNumber()) throw new IllegalArgumentException();
            long value = raw.getAsLong();
            if (value < min || value > max) throw new IllegalArgumentException();
            return value;
        } catch (RuntimeException e) {
            problems.add("配置无效：" + path + " 须为 " + min + " 至 " + max + " 的整数");
            return fallback;
        }
    }

    public record Loaded(boolean enabled, String problem, String nodeExecutable, Path projectDir, String entry,
                         Path workDir, String manifest, List<String> templates, Path chromeExecutable,
                         int timeoutSeconds, long maxOutputBytes) {
        public boolean readyConfig() {
            return enabled && problem == null && projectDir != null && workDir != null && !templates.isEmpty();
        }
    }
}
