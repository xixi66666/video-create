package cn.creator.workbench.service;

import cn.creator.workbench.persistence.MimoTrackMapper;
import com.google.gson.*;
import org.springframework.stereotype.Service;

import java.util.*;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/** 核对所选作品音轨是否为当前脚本、当前选角对应的已完成 MiMo 配音。 */
@Service
public class MimoTrackVerifier {
    private static final Pattern SOURCE = Pattern.compile("^MiMo 配音 ([a-f0-9]{32})/((?:combined|[0-9]{3})\\.wav)$");
    private static final Pattern SHA256 = Pattern.compile("[a-f0-9]{64}");
    private final MimoTrackMapper mapper;

    public MimoTrackVerifier(MimoTrackMapper mapper) {
        this.mapper = mapper;
    }

    public void requireCurrent(JsonObject project, JsonObject asset, String sha256) {
        if (project == null || asset == null || sha256 == null || !SHA256.matcher(sha256).matches()) {
            throw stale("所选音轨缺少有效的 MiMo 配音校验值，请重新从配音工作台保存");
        }
        String projectId = text(project, "id");
        if (projectId.isEmpty() || !projectId.equals(text(asset, "projectId")) || !sha256.equals(text(asset, "sha256"))) {
            throw stale("所选音轨不属于当前作品或校验值已变化，请重新从配音工作台保存");
        }
        Matcher matcher = SOURCE.matcher(text(asset, "source"));
        if (!matcher.matches()) {
            throw stale("所选音轨不是配音工作台保存的 MiMo 配音，请重新选择或保存");
        }
        String runId = matcher.group(1);
        String fileName = matcher.group(2);

        JsonArray currentLines;
        try {
            var script = ProductionScript.voiceScript(project);
            currentLines = script.has("lines") && script.get("lines").isJsonArray()
                    ? script.getAsJsonArray("lines") : new JsonArray();
        } catch (BusinessException error) {
            throw new BusinessException(409, "配音待处理：请先完成当前作品台词稿（" + error.getMessage() + "）");
        }
        if (currentLines.isEmpty()) {
            throw stale("当前作品脚本没有可核对的台词，请重新生成配音");
        }

        String manifestJson;
        String storedSha256;
        try {
            manifestJson = mapper.findManifest(runId, projectId);
            storedSha256 = mapper.findAudioSha256(runId, fileName);
        } catch (RuntimeException error) {
            throw new BusinessException(503, "配音待处理：本机配音库不可用或尚未初始化，请稍后在配音工作台核对音轨");
        }
        if (manifestJson == null || manifestJson.isBlank() || storedSha256 == null) {
            throw stale("配音待处理：所选音轨未在当前作品已完成的配音记录中，请重新从配音工作台保存");
        }
        if (!sha256.equals(storedSha256)) {
            throw stale("配音待处理：所选音轨与已入库录音校验值不一致，请重新从配音工作台保存");
        }

        JsonObject manifest;
        try {
            var parsed = JsonParser.parseString(manifestJson);
            if (!parsed.isJsonObject()) throw new IllegalArgumentException();
            manifest = parsed.getAsJsonObject();
        } catch (RuntimeException error) {
            throw stale("配音待处理：配音记录格式异常，请在配音工作台重新生成");
        }
        if (!projectId.equals(text(manifest, "projectId")) || !runId.equals(text(manifest, "id"))
                || !"done".equals(text(manifest, "status"))) {
            throw stale("配音待处理：所选配音尚未完成或不属于当前作品，请重新生成");
        }
        JsonElement linesValue = manifest.get("lines");
        if (linesValue == null || !linesValue.isJsonArray() || linesValue.getAsJsonArray().isEmpty()) {
            throw stale("配音待处理：配音清单没有可核对的台词，请重新生成");
        }
        JsonArray manifestLines = linesValue.getAsJsonArray();
        if (manifestLines.size() != currentLines.size()) {
            throw stale("配音待处理：当前作品台词已变化，请按当前脚本重新生成配音");
        }

        Map<String, JsonObject> cast = currentCast(project);
        String expectedScript;
        for (int i = 0; i < manifestLines.size(); i++) {
            if (!manifestLines.get(i).isJsonObject() || !currentLines.get(i).isJsonObject()) {
                throw stale("配音待处理：配音清单或当前台词格式异常，请重新生成配音");
            }
            JsonObject line = manifestLines.get(i).getAsJsonObject();
            JsonObject current = currentLines.get(i).getAsJsonObject();
            String speaker = text(line, "speaker");
            String text = text(line, "text");
            if (!speaker.equals(text(current, "speaker")) || !text.equals(text(current, "text"))) {
                throw stale("配音待处理：当前作品台词已变化，请按当前脚本重新生成配音");
            }
            String roleId = text(line, "roleId");
            String version = text(line, "version");
            JsonObject binding = cast.get(speaker);
            if (roleId.isEmpty() || version.isEmpty() || binding == null
                    || !roleId.equals(text(binding, "roleId")) || !version.equals(text(binding, "version"))) {
                throw stale("配音待处理：当前作品选角或声音版本已变化，请重新选角并生成配音");
            }
        }
        if (fileName.equals("combined.wav")) {
            if (!fileName.equals(text(manifest, "audio")) || !sha256.equals(text(manifest, "sha256"))) {
                throw stale("配音待处理：合并音轨与已完成配音清单不一致，请重新从配音工作台保存");
            }
            expectedScript = joinTexts(manifestLines);
        } else {
            int index = Integer.parseInt(fileName.substring(0, 3));
            if (index < 1 || index > manifestLines.size()) {
                throw stale("配音待处理：所选单句音轨不在已完成配音清单中，请重新从配音工作台保存");
            }
            JsonObject line = manifestLines.get(index - 1).getAsJsonObject();
            if (!fileName.equals(text(line, "audio")) || !sha256.equals(text(line, "sha256"))) {
                throw stale("配音待处理：所选单句音轨与已完成配音清单不一致，请重新从配音工作台保存");
            }
            expectedScript = text(line, "text");
        }
        String declared = text(asset, "expectedScript");
        if (!declared.isEmpty() && !declared.equals(expectedScript)) {
            throw stale("配音待处理：音轨原稿与已完成配音清单不一致，请重新从配音工作台保存");
        }
    }

    private static Map<String, JsonObject> currentCast(JsonObject project) {
        var result = new LinkedHashMap<String, JsonObject>();
        JsonElement value = project.get("voiceCast");
        if (value == null || !value.isJsonArray()) {
            throw stale("配音待处理：当前作品尚未保存选角，请先在配音工作台选角并生成配音");
        }
        for (var raw : value.getAsJsonArray()) {
            if (!raw.isJsonObject()) throw stale("配音待处理：当前作品选角格式异常，请重新选角");
            var entry = raw.getAsJsonObject();
            String speaker = text(entry, "speaker");
            String roleId = text(entry, "roleId");
            String version = text(entry, "version");
            if (speaker.isEmpty() || roleId.isEmpty() || version.isEmpty() || result.put(speaker, entry) != null) {
                throw stale("配音待处理：当前作品选角无效或说话人重复，请重新选角");
            }
        }
        return result;
    }

    private static String joinTexts(JsonArray lines) {
        var result = new StringBuilder();
        for (int i = 0; i < lines.size(); i++) {
            if (i > 0) result.append('\n');
            result.append(text(lines.get(i).getAsJsonObject(), "text"));
        }
        return result.toString();
    }

    private static String text(JsonObject row, String key) {
        JsonElement value = row == null ? null : row.get(key);
        return value != null && value.isJsonPrimitive() && value.getAsJsonPrimitive().isString()
                ? value.getAsString().strip() : "";
    }

    private static BusinessException stale(String message) {
        return new BusinessException(409, message.startsWith("配音待处理") ? message : "配音待处理：" + message);
    }
}
