package cn.creator.workbench.service;

import com.google.gson.*;
import java.util.*;

final class H3GraphBuilder {
    static List<JsonObject> referenceItems(JsonObject payload) {
        var result = new ArrayList<JsonObject>();
        for (String key : List.of("references", "videoReferences", "audioReferences")) {
            if (!payload.has(key) || payload.get(key).isJsonNull()) continue;
            var array = payload.getAsJsonArray(key);
            for (var raw : array) if (raw.isJsonObject()) result.add(raw.getAsJsonObject());
        }
        return result;
    }

    static List<JsonObject> guideItems(JsonObject payload) {
        var result = new ArrayList<JsonObject>();
        if (payload.has("guides") && payload.get("guides").isJsonArray()) {
            for (var raw : payload.getAsJsonArray("guides")) if (raw.isJsonObject()) result.add(raw.getAsJsonObject());
        }
        return result;
    }

    static List<JsonObject> fileItems(JsonObject payload) {
        var result = new ArrayList<JsonObject>(referenceItems(payload));
        result.addAll(guideItems(payload));
        return result;
    }

    static void apply(JsonObject graph, JsonObject payload) {
        var refs = referenceItems(payload);
        var ids = new Ids(graph, refs);
        for (var item : refs) {
            var binding = requiredObject(item.get("binding"), "参考绑定");
            String filename = requiredString(item.get("filename"), "参考文件名");
            if (item.has("kind") && item.has("slot")) applySlot(graph, binding, item, filename, ids);
            else applyLegacy(graph, binding, filename);
        }
        var guides = guideItems(payload);
        if (!guides.isEmpty()) applyGuides(graph, payload, guides, ids);
    }

    private static void applyLegacy(JsonObject graph, JsonObject binding, String filename) {
        String nodeId = requiredString(binding.get("nodeId"), "参考节点");
        String inputName = requiredString(binding.get("inputName"), "参考输入");
        String loaderId = requiredString(binding.get("loaderId"), "参考加载节点");
        addLoader(graph, loaderId, requiredString(binding.get("loaderClass"), "参考加载类型"),
                requiredString(binding.get("loaderInput"), "参考加载输入"), filename);
        graph.getAsJsonObject(nodeId).getAsJsonObject("inputs").add(inputName, link(loaderId, 0));
    }

    private static void applySlot(JsonObject graph, JsonObject binding, JsonObject item, String filename, Ids ids) {
        int slot = item.get("slot").getAsInt();
        String nodeId = requiredString(binding.get("nodeId"), "参考节点");
        String inputName = requiredString(binding.get("inputName"), "参考输入");
        String loaderClass = requiredString(binding.get("loaderClass"), "参考加载类型");
        String loaderInput = requiredString(binding.get("loaderInput"), "参考加载输入");
        String loaderId;
        if (slot == 0 && binding.has("loaderId") && !binding.get("loaderId").isJsonNull()) {
            loaderId = binding.get("loaderId").getAsString();
        } else {
            loaderId = ids.alloc();
        }
        if (graph.has(loaderId)) throw new BusinessException(409, "工作流加载节点编号冲突");
        addLoader(graph, loaderId, loaderClass, loaderInput, filename);
        JsonArray output;
        if (binding.has("splitClass") && !binding.get("splitClass").isJsonNull()) {
            String splitId = ids.alloc();
            var split = new JsonObject();
            split.addProperty("class_type", binding.get("splitClass").getAsString());
            var inputs = new JsonObject();
            inputs.add("video", link(loaderId, 0));
            split.add("inputs", inputs);
            graph.add(splitId, split);
            int outputIndex = binding.has("videoOutputIndex") ? binding.get("videoOutputIndex").getAsInt() : 0;
            output = link(splitId, outputIndex);
        } else {
            output = link(loaderId, 0);
        }
        graph.getAsJsonObject(nodeId).getAsJsonObject("inputs").add(inputName, output);
    }

    private static void applyGuides(JsonObject graph, JsonObject payload, List<JsonObject> guides, Ids ids) {
        var binding = requiredObject(payload.get("guideBinding"), "时间引导绑定");
        String positiveNodeId = requiredString(binding.get("nodeId"), "引导节点");
        int positiveOutput = binding.has("positiveOutputIndex") ? binding.get("positiveOutputIndex").getAsInt() : 0;
        int latentOutput = binding.has("latentOutputIndex") ? binding.get("latentOutputIndex").getAsInt() : 1;
        String vaeNodeId = requiredString(binding.get("vaeNodeId"), "视频 VAE 节点");
        String audioVaeNodeId = requiredString(binding.get("audioVaeNodeId"), "音频 VAE 节点");
        String guiderNodeId = requiredString(binding.get("guiderNodeId"), "引导器节点");
        String guiderInput = requiredString(binding.get("guiderInput"), "引导器输入");
        String guideClass = requiredString(binding.get("class"), "引导节点类型");
        JsonArray positive = link(positiveNodeId, positiveOutput);
        for (var guide : guides) {
            String kind = requiredString(guide.get("kind"), "引导类型");
            String filename = requiredString(guide.get("filename"), "引导文件名");
            int frameIndex = guide.get("frameIndex").getAsInt();
            JsonArray image = null;
            JsonArray audio = null;
            switch (kind) {
                case "IMAGE" -> {
                    String loaderId = ids.alloc();
                    addLoader(graph, loaderId, requiredString(binding.get("imageLoaderClass"), "图片加载类型"),
                            requiredString(binding.get("imageLoaderInput"), "图片加载输入"), filename);
                    image = link(loaderId, 0);
                }
                case "TAIL" -> {
                    int clipFrames = guide.get("clipFrames").getAsInt();
                    int frameCount = guide.get("frameCount").getAsInt();
                    if (clipFrames < 1 || frameCount < clipFrames) throw new BusinessException(409, "视频尾部引导帧数超出视频长度");
                    String loaderId = ids.alloc();
                    addLoader(graph, loaderId, requiredString(binding.get("videoLoaderClass"), "视频加载类型"),
                            requiredString(binding.get("videoLoaderInput"), "视频加载输入"), filename);
                    String splitId = ids.alloc();
                    var split = new JsonObject();
                    split.addProperty("class_type", requiredString(binding.get("videoSplitClass"), "视频拆解类型"));
                    var splitInputs = new JsonObject();
                    splitInputs.add("video", link(loaderId, 0));
                    split.add("inputs", splitInputs);
                    graph.add(splitId, split);
                    String sliceId = ids.alloc();
                    var slice = new JsonObject();
                    slice.addProperty("class_type", requiredString(binding.get("frameSliceClass"), "视频切片类型"));
                    var sliceInputs = new JsonObject();
                    sliceInputs.add("image", link(splitId, 0));
                    sliceInputs.addProperty("batch_index", -clipFrames);
                    sliceInputs.addProperty("length", clipFrames);
                    slice.add("inputs", sliceInputs);
                    graph.add(sliceId, slice);
                    image = link(sliceId, 0);
                }
                case "AUDIO" -> {
                    String loaderId = ids.alloc();
                    addLoader(graph, loaderId, requiredString(binding.get("audioLoaderClass"), "音频加载类型"),
                            requiredString(binding.get("audioLoaderInput"), "音频加载输入"), filename);
                    audio = link(loaderId, 0);
                }
                default -> throw new BusinessException(409, "时间引导类型无效");
            }
            String guideId = ids.alloc();
            var node = new JsonObject();
            node.addProperty("class_type", guideClass);
            var inputs = new JsonObject();
            inputs.add("positive", positive);
            inputs.add("latent", link(positiveNodeId, latentOutput));
            inputs.addProperty("frame_idx", frameIndex);
            if (image != null) {
                inputs.add("vae", link(vaeNodeId, 0));
                inputs.add("image", image);
            }
            if (audio != null) {
                inputs.add("audio_vae", link(audioVaeNodeId, 0));
                inputs.add("audio", audio);
            }
            node.add("inputs", inputs);
            graph.add(guideId, node);
            positive = link(guideId, 0);
        }
        graph.getAsJsonObject(guiderNodeId).getAsJsonObject("inputs").add(guiderInput, positive);
    }

    private static void addLoader(JsonObject graph, String id, String loaderClass, String loaderInput, String filename) {
        var loader = new JsonObject();
        loader.addProperty("class_type", loaderClass);
        var inputs = new JsonObject();
        inputs.addProperty(loaderInput, filename);
        loader.add("inputs", inputs);
        graph.add(id, loader);
    }

    private static JsonArray link(String nodeId, int output) {
        var link = new JsonArray();
        link.add(nodeId);
        link.add(output);
        return link;
    }

    private static JsonObject requiredObject(JsonElement value, String label) {
        if (value == null || !value.isJsonObject()) throw new BusinessException(409, label + "无效");
        return value.getAsJsonObject();
    }

    private static String requiredString(JsonElement value, String label) {
        if (value == null || !value.isJsonPrimitive() || !value.getAsJsonPrimitive().isString())
            throw new BusinessException(409, label + "无效");
        String result = value.getAsString();
        if (result.isBlank()) throw new BusinessException(409, label + "无效");
        return result;
    }

    private static final class Ids {
        private final Set<String> used = new HashSet<>();
        private long next = 1;

        Ids(JsonObject graph, List<JsonObject> refs) {
            long max = 0;
            for (var entry : graph.entrySet()) {
                used.add(entry.getKey());
                max = Math.max(max, numeric(entry.getKey()));
            }
            for (var item : refs) {
                if (item.has("binding") && item.get("binding").isJsonObject()) {
                    var binding = item.getAsJsonObject("binding");
                    if (binding.has("loaderId") && binding.get("loaderId").isJsonPrimitive()) {
                        String id = binding.get("loaderId").getAsString();
                        used.add(id);
                        max = Math.max(max, numeric(id));
                    }
                }
            }
            next = max + 1;
            if (next < 1) next = 1;
        }

        String alloc() {
            while (used.contains(Long.toString(next))) next++;
            String id = Long.toString(next);
            used.add(id);
            next++;
            return id;
        }

        private static long numeric(String id) {
            try { return Long.parseLong(id); } catch (NumberFormatException e) { return 0; }
        }
    }
}
