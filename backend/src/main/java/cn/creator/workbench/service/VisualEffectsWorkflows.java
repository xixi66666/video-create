package cn.creator.workbench.service;

import com.google.gson.*;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;

import java.nio.charset.StandardCharsets;
import java.nio.file.*;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/** 内置视觉特效 API 工作流模板与绑定；所有可变参数在服务端注入，不接受浏览器直传工作流。 */
@Component
public class VisualEffectsWorkflows {
    public static final String FLUX_FILE = "effects-flux-klein.json";
    public static final String INPAINT_FILE = "effects-sam3-h3-inpaint.json";
    public static final String FLUX_OUTPUT_NODE = "13";
    public static final String INPAINT_OUTPUT_NODE = "16";
    private final Path configBase;

    public VisualEffectsWorkflows(@Value("${workbench.visual-effects.config-dir:config}") String configDir) {
        this.configBase = Path.of(configDir).toAbsolutePath().normalize();
    }

    public JsonObject buildFlux(VisualEffectsConfig.FluxSettings settings, String prompt, long seed, List<String> referenceFilenames) {
        if (referenceFilenames == null || referenceFilenames.isEmpty() || referenceFilenames.size() > 4) {
            throw new BusinessException(400, "FLUX.2 Klein 多参考需要 1 至 4 张本作品图片");
        }
        JsonObject graph = read("workflows/" + FLUX_FILE);
        try {
            inputs(graph, "1").addProperty("unet_name", required(settings.unetName()));
            inputs(graph, "2").addProperty("clip_name", required(settings.clipName()));
            inputs(graph, "3").addProperty("vae_name", required(settings.vaeName()));
            inputs(graph, "4").addProperty("text", prompt);
            inputs(graph, "5").addProperty("text", "");
            inputs(graph, "6").addProperty("noise_seed", seed);
            inputs(graph, "8").addProperty("cfg", settings.guidance());
            inputs(graph, "9").addProperty("steps", settings.steps());
            for (String id : List.of("15", "16", "17", "18", "19", "25")) graph.remove(id);
            JsonElement positive = link("4", 0);
            JsonElement negative = link("5", 0);
            String firstScale = null;
            for (int i = 0; i < referenceFilenames.size(); i++) {
                int base = 100 + i * 5;
                String loadId = String.valueOf(base), scaleId = String.valueOf(base + 1), encodeId = String.valueOf(base + 2),
                        posId = String.valueOf(base + 3), negId = String.valueOf(base + 4);
                JsonObject load = node("LoadImage");
                load.getAsJsonObject("inputs").addProperty("image", referenceFilenames.get(i));
                graph.add(loadId, load);
                JsonObject scale = node("ImageScaleToTotalPixels");
                var scaleInputs = scale.getAsJsonObject("inputs");
                scaleInputs.add("image", link(loadId, 0));
                scaleInputs.addProperty("upscale_method", "nearest-exact");
                scaleInputs.addProperty("megapixels", 1.0);
                scaleInputs.addProperty("resolution_steps", 1);
                graph.add(scaleId, scale);
                JsonObject encode = node("VAEEncode");
                encode.getAsJsonObject("inputs").add("pixels", link(scaleId, 0));
                encode.getAsJsonObject("inputs").add("vae", link("3", 0));
                graph.add(encodeId, encode);
                JsonObject pos = node("ReferenceLatent");
                pos.getAsJsonObject("inputs").add("conditioning", positive);
                pos.getAsJsonObject("inputs").add("latent", link(encodeId, 0));
                graph.add(posId, pos);
                JsonObject neg = node("ReferenceLatent");
                neg.getAsJsonObject("inputs").add("conditioning", negative);
                neg.getAsJsonObject("inputs").add("latent", link(encodeId, 0));
                graph.add(negId, neg);
                positive = link(posId, 0);
                negative = link(negId, 0);
                if (firstScale == null) firstScale = scaleId;
            }
            inputs(graph, "8").add("positive", positive);
            inputs(graph, "8").add("negative", negative);
            JsonObject size = node("GetImageSize");
            size.getAsJsonObject("inputs").add("image", link(firstScale, 0));
            graph.add("25", size);
            inputs(graph, "9").add("width", link("25", 0));
            inputs(graph, "9").add("height", link("25", 1));
            inputs(graph, "10").add("width", link("25", 0));
            inputs(graph, "10").add("height", link("25", 1));
            return graph;
        } catch (BusinessException e) {
            throw e;
        } catch (Exception e) {
            throw new BusinessException(503, "FLUX.2 Klein 工作流模板或参数绑定无效");
        }
    }

    public JsonObject buildInpaint(VisualEffectsConfig.H3Settings h3, VisualEffectsConfig.Sam3Settings sam3,
                                   String prompt, long seed, String sourceFilename, String target,
                                   String regionType, JsonObject region, int width, int height, int length,
                                   double strength, double startPercent, double endPercent) {
        JsonObject graph = read("workflows/" + INPAINT_FILE);
        try {
            inputs(graph, "1").addProperty("unet_name", required(h3.unetName()));
            inputs(graph, "2").addProperty("clip_name", required(h3.clipName()));
            inputs(graph, "3").addProperty("vae_name", required(h3.videoVaeName()));
            inputs(graph, "4").addProperty("vae_name", required(h3.audioVaeName()));
            inputs(graph, "6").addProperty("name", required(h3.modelPatchName()));
            var ref = inputs(graph, "5");
            ref.addProperty("prompt", prompt);
            ref.addProperty("width", width);
            ref.addProperty("height", height);
            ref.addProperty("length", length);
            inputs(graph, "9").addProperty("steps", h3.steps());
            inputs(graph, "11").addProperty("noise_seed", seed);
            var apply = inputs(graph, "17");
            apply.addProperty("strength", strength);
            apply.addProperty("start_percent", startPercent);
            apply.addProperty("end_percent", endPercent);
            inputs(graph, "20").addProperty("file", sourceFilename);
            inputs(graph, "22").addProperty("ckpt_name", required(sam3.checkpointName()));
            var detect = inputs(graph, "25");
            detect.addProperty("threshold", sam3.threshold());
            detect.addProperty("refine_iterations", sam3.refineIterations());
            detect.addProperty("individual_masks", true);
            graph.remove("28");
            graph.remove("29");
            if ("BOX".equals(regionType)) {
                var box = node("PrimitiveBoundingBox");
                var boxInputs = box.getAsJsonObject("inputs");
                boxInputs.addProperty("x", region.get("x").getAsInt());
                boxInputs.addProperty("y", region.get("y").getAsInt());
                boxInputs.addProperty("width", region.get("width").getAsInt());
                boxInputs.addProperty("height", region.get("height").getAsInt());
                graph.add("28", box);
                detect.add("bboxes", link("28", 0));
            } else if ("POINT".equals(regionType)) {
                var points = new JsonArray();
                var point = new JsonObject();
                point.addProperty("x", region.get("x").getAsInt());
                point.addProperty("y", region.get("y").getAsInt());
                points.add(point);
                var value = node("PrimitiveString");
                value.getAsJsonObject("inputs").addProperty("value", points.toString());
                graph.add("29", value);
                detect.add("positive_coords", link("29", 0));
            } else {
                throw new BusinessException(400, "请提供框选或点选区域");
            }
            var track = inputs(graph, "26");
            track.addProperty("detection_threshold", sam3.threshold());
            track.addProperty("max_objects", sam3.maxObjects());
            track.addProperty("detect_interval", sam3.detectInterval());
            return graph;
        } catch (BusinessException e) {
            throw e;
        } catch (Exception e) {
            throw new BusinessException(503, "SAM3 与 H3 Fun ControlNet 工作流模板或参数绑定无效");
        }
    }

    public Map<String, String> fluxWeights() {
        Map<String, String> map = new LinkedHashMap<>();
        map.put("1/unet_name", "FLUX.2 Klein UNet 权重");
        map.put("2/clip_name", "FLUX.2 Klein 文本编码器权重");
        map.put("3/vae_name", "FLUX.2 Klein VAE 权重");
        return map;
    }

    public Map<String, String> inpaintWeights() {
        Map<String, String> map = new LinkedHashMap<>();
        map.put("1/unet_name", "MiniMax H3 UNet 权重");
        map.put("2/clip_name", "MiniMax H3 文本编码器权重");
        map.put("3/vae_name", "MiniMax H3 视频 VAE 权重");
        map.put("4/vae_name", "MiniMax H3 音频 VAE 权重");
        map.put("6/name", "MiniMax H3 Fun ControlNet 权重");
        map.put("22/ckpt_name", "SAM3 权重");
        return map;
    }

    private JsonObject read(String relative) {
        try {
            Path path = configBase.resolve(relative).normalize();
            if (!path.startsWith(configBase) || !Files.isRegularFile(path) || Files.size(path) > 1_000_000) throw new IllegalArgumentException();
            var parsed = JsonParser.parseString(Files.readString(path, StandardCharsets.UTF_8));
            if (!parsed.isJsonObject() || parsed.getAsJsonObject().isEmpty() || parsed.getAsJsonObject().size() > 100) throw new IllegalArgumentException();
            return parsed.getAsJsonObject();
        } catch (Exception e) {
            throw new BusinessException(503, "视觉特效工作流模板文件缺失或无效");
        }
    }

    private static JsonObject inputs(JsonObject graph, String id) {
        if (!graph.has(id) || !graph.get(id).isJsonObject()) throw new IllegalStateException();
        var node = graph.getAsJsonObject(id);
        if (!node.has("inputs") || !node.get("inputs").isJsonObject()) throw new IllegalStateException();
        return node.getAsJsonObject("inputs");
    }

    private static JsonObject node(String type) {
        var node = new JsonObject();
        node.addProperty("class_type", type);
        node.add("inputs", new JsonObject());
        return node;
    }

    private static JsonArray link(String nodeId, int slot) {
        var link = new JsonArray();
        link.add(nodeId);
        link.add(slot);
        return link;
    }

    private static String required(String value) {
        if (value == null || value.isBlank()) throw new IllegalStateException();
        return value;
    }
}
