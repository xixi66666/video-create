package cn.creator.workbench.service;

import com.google.gson.*;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;

import java.nio.charset.StandardCharsets;
import java.nio.file.*;
import java.util.Set;
import java.util.regex.Pattern;

/**
 * 本机 ComfyUI 工作流的可选设备覆盖配置。
 *
 * <p>只从项目根目录 model.local 读取受信任模板绑定的配置键；缺省返回 null（沿用工作流登记），
 * 仅接受 default/cpu，非法值明确报错。测试可通过 workbench.comfy.model-config 指向临时文件。</p>
 */
@Component
public class ComfyWorkflowConfig {
    static final Set<String> CLIP_DEVICES = Set.of("default", "cpu");
    static final Pattern CONFIG_KEY = Pattern.compile("[A-Za-z][A-Za-z0-9]*(\\.[A-Za-z][A-Za-z0-9]*){0,3}");
    private final Path overrideConfig;

    public ComfyWorkflowConfig(@Value("${workbench.comfy.model-config:}") String modelConfig) {
        this.overrideConfig = modelConfig == null || modelConfig.isBlank() ? null : Path.of(modelConfig).toAbsolutePath().normalize();
    }

    public Path modelConfigPath() {
        if (overrideConfig != null) return overrideConfig;
        Path base = Path.of("").toAbsolutePath().normalize();
        Path config = base.resolve("model.local");
        if (!Files.isRegularFile(config) && base.getFileName().toString().equals("backend")) config = base.resolveSibling("model.local");
        return config;
    }

    /** 返回 null 表示未配置覆盖（自动）；返回 default/cpu 表示显式值。 */
    public String clipDeviceOverride(String configKey) {
        if (configKey == null || !CONFIG_KEY.matcher(configKey).matches()) {
            throw new BusinessException(503, "工作流设备绑定配置键无效");
        }
        Path path = modelConfigPath();
        if (!Files.isRegularFile(path)) return null;
        JsonObject root;
        try {
            var parsed = JsonParser.parseString(Files.readString(path, StandardCharsets.UTF_8));
            if (!parsed.isJsonObject()) throw new IllegalArgumentException();
            root = parsed.getAsJsonObject();
        } catch (Exception e) {
            throw new BusinessException(503, "model.local 格式无效，无法读取 H3 工作流设备配置");
        }
        JsonElement current = root;
        String[] parts = configKey.split("\\.");
        for (int i = 0; i < parts.length; i++) {
            if (!current.isJsonObject()) throw new BusinessException(503, "model.local 的 " + configKey + " 配置无效，仅支持 default 或 cpu");
            var object = current.getAsJsonObject();
            if (!object.has(parts[i])) return null;
            current = object.get(parts[i]);
            if (current == null || current.isJsonNull()) return null;
            if (i < parts.length - 1 && !current.isJsonObject()) {
                throw new BusinessException(503, "model.local 的 " + configKey + " 配置无效，仅支持 default 或 cpu");
            }
        }
        if (!current.isJsonPrimitive() || !current.getAsJsonPrimitive().isString()) {
            throw new BusinessException(503, "model.local 的 " + configKey + " 配置无效，仅支持 default 或 cpu");
        }
        String value = current.getAsString().trim();
        if (!CLIP_DEVICES.contains(value)) {
            throw new BusinessException(503, "model.local 的 " + configKey + " 配置无效，仅支持 default 或 cpu");
        }
        return value;
    }
}
