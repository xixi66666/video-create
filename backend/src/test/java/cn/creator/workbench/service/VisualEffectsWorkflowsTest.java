package cn.creator.workbench.service;

import com.google.gson.*;
import org.junit.jupiter.api.Test;

import java.util.List;

import static org.junit.jupiter.api.Assertions.*;

class VisualEffectsWorkflowsTest {
    private final VisualEffectsWorkflows workflows = new VisualEffectsWorkflows("config");
    private final VisualEffectsConfig.FluxSettings flux = new VisualEffectsConfig.FluxSettings(true, null,
            "flux-2-klein-base-4b-fp8.safetensors", "qwen_3_4b.safetensors", "flux2-vae.safetensors", 20, 5.0);
    private final VisualEffectsConfig.Sam3Settings sam3 = new VisualEffectsConfig.Sam3Settings(true, null,
            "sam3.1_multiplex_fp16.safetensors", 0.5, 2, 4, 1);
    private final VisualEffectsConfig.H3Settings h3 = new VisualEffectsConfig.H3Settings(true, null,
            "h3-fun.safetensors", "minimax_h3_ref2va_pruned_int8_convrot.safetensors",
            "qwen3vl_32b_minimax_h3_int8_convrot.safetensors", "minimax_h3_video_vae_fp16.safetensors",
            "minimax_h3_audio_vae_fp32.safetensors", 1.0, 12);

    @Test
    void fluxKleinBuildsMultiReferenceChainsForPositiveAndNegative() {
        var graph = workflows.buildFlux(flux, "古风角色，深青长袍\n视图：正面", 42,
                List.of("creator-ref-" + "a".repeat(64) + ".png", "creator-ref-" + "b".repeat(64) + ".jpg"));
        assertFalse(graph.toString().contains("__"));
        assertEquals("flux-2-klein-base-4b-fp8.safetensors", graph.getAsJsonObject("1").getAsJsonObject("inputs").get("unet_name").getAsString());
        assertEquals("qwen_3_4b.safetensors", graph.getAsJsonObject("2").getAsJsonObject("inputs").get("clip_name").getAsString());
        assertEquals("flux2-vae.safetensors", graph.getAsJsonObject("3").getAsJsonObject("inputs").get("vae_name").getAsString());
        assertTrue(graph.getAsJsonObject("4").getAsJsonObject("inputs").get("text").getAsString().contains("视图：正面"));
        assertEquals(42, graph.getAsJsonObject("6").getAsJsonObject("inputs").get("noise_seed").getAsInt());
        assertEquals(5.0, graph.getAsJsonObject("8").getAsJsonObject("inputs").get("cfg").getAsDouble());
        // 两张参考各生成一组 LoadImage/Scale/VAEEncode，并分别按顺序串到正负条件上。
        assertTrue(graph.has("100") && graph.has("105"));
        assertEquals("LoadImage", graph.getAsJsonObject("100").get("class_type").getAsString());
        assertEquals("creator-ref-" + "a".repeat(64) + ".png", graph.getAsJsonObject("100").getAsJsonObject("inputs").get("image").getAsString());
        assertEquals("creator-ref-" + "b".repeat(64) + ".jpg", graph.getAsJsonObject("105").getAsJsonObject("inputs").get("image").getAsString());
        assertEquals("ReferenceLatent", graph.getAsJsonObject("103").get("class_type").getAsString());
        assertEquals("ReferenceLatent", graph.getAsJsonObject("108").get("class_type").getAsString());
        assertEquals("[" + "\"108\"" + ",0]", graph.getAsJsonObject("8").getAsJsonObject("inputs").get("positive").toString());
        assertEquals("[" + "\"109\"" + ",0]", graph.getAsJsonObject("8").getAsJsonObject("inputs").get("negative").toString());
        assertEquals("[\"25\",0]", graph.getAsJsonObject("9").getAsJsonObject("inputs").get("width").toString());
        assertEquals("[\"25\",1]", graph.getAsJsonObject("10").getAsJsonObject("inputs").get("height").toString());
        assertEquals("SaveImage", graph.getAsJsonObject(VisualEffectsWorkflows.FLUX_OUTPUT_NODE).get("class_type").getAsString());
    }

    @Test
    void inpaintBuildsSam3TrackMaskToH3FunControl() {
        var region = new JsonObject();
        region.addProperty("x", 10);
        region.addProperty("y", 20);
        region.addProperty("width", 100);
        region.addProperty("height", 80);
        var graph = workflows.buildInpaint(h3, sam3, "替换为青瓷茶杯", 7,
                "creator-ref-" + "c".repeat(64) + ".mp4", "红色杯子", "BOX", region,
                384, 640, 124, 0.9, 0.1, 0.9);
        assertFalse(graph.toString().contains("__"));
        var detect = graph.getAsJsonObject("25").getAsJsonObject("inputs");
        assertEquals(0.5, detect.get("threshold").getAsDouble());
        assertEquals(2, detect.get("refine_iterations").getAsInt());
        assertTrue(detect.get("individual_masks").getAsBoolean());
        assertFalse(detect.has("conditioning"));
        assertEquals("[\"28\",0]", detect.get("bboxes").toString());
        assertFalse(graph.has("23"));
        var box = graph.getAsJsonObject("28");
        assertEquals("PrimitiveBoundingBox", box.get("class_type").getAsString());
        assertEquals(10, box.getAsJsonObject("inputs").get("x").getAsInt());
        assertEquals(20, box.getAsJsonObject("inputs").get("y").getAsInt());
        assertEquals(100, box.getAsJsonObject("inputs").get("width").getAsInt());
        assertEquals(80, box.getAsJsonObject("inputs").get("height").getAsInt());
        var track = graph.getAsJsonObject("26").getAsJsonObject("inputs");
        assertEquals("[\"21\",0]", track.get("images").toString());
        assertEquals("[\"25\",0]", track.get("initial_mask").toString());
        assertFalse(track.has("conditioning"));
        assertEquals(4, track.get("max_objects").getAsInt());
        assertEquals("[\"26\",0]", graph.getAsJsonObject("27").getAsJsonObject("inputs").get("track_data").toString());
        assertEquals("0", graph.getAsJsonObject("27").getAsJsonObject("inputs").get("object_indices").getAsString());
        var apply = graph.getAsJsonObject("17").getAsJsonObject("inputs");
        assertEquals("[\"27\",0]", apply.get("mask").toString());
        assertEquals("[\"21\",0]", apply.get("source_video").toString());
        assertEquals("[\"1\",0]", apply.get("model").toString());
        assertEquals("[\"6\",0]", apply.get("model_patch").toString());
        assertEquals(0.9, apply.get("strength").getAsDouble());
        assertEquals("[\"17\",0]", graph.getAsJsonObject("8").getAsJsonObject("inputs").get("model").toString());
        assertEquals("[\"17\",0]", graph.getAsJsonObject("9").getAsJsonObject("inputs").get("model").toString());
        var h3ref = graph.getAsJsonObject("5").getAsJsonObject("inputs");
        assertEquals("替换为青瓷茶杯", h3ref.get("prompt").getAsString());
        assertEquals(384, h3ref.get("width").getAsInt());
        assertEquals(640, h3ref.get("height").getAsInt());
        assertEquals(124, h3ref.get("length").getAsInt());
        assertEquals("h3-fun.safetensors", graph.getAsJsonObject("6").getAsJsonObject("inputs").get("name").getAsString());
        assertEquals("sam3.1_multiplex_fp16.safetensors", graph.getAsJsonObject("22").getAsJsonObject("inputs").get("ckpt_name").getAsString());
        assertEquals("creator-ref-" + "c".repeat(64) + ".mp4", graph.getAsJsonObject("20").getAsJsonObject("inputs").get("file").getAsString());
        assertEquals(7, graph.getAsJsonObject("11").getAsJsonObject("inputs").get("noise_seed").getAsInt());
        assertEquals("SaveVideo", graph.getAsJsonObject(VisualEffectsWorkflows.INPAINT_OUTPUT_NODE).get("class_type").getAsString());
    }

    @Test
    void pointRegionUsesPositiveCoordsJsonAndUnknownRegionIsRejected() {
        var region = new JsonObject();
        region.addProperty("x", 120);
        region.addProperty("y", 80);
        var graph = workflows.buildInpaint(h3, sam3, "改表情", 1, "creator-ref-" + "d".repeat(64) + ".webm",
                "人物", "POINT", region, 384, 640, 124, 1.0, 0.0, 1.0);
        var detect = graph.getAsJsonObject("25").getAsJsonObject("inputs");
        assertFalse(detect.has("bboxes"));
        assertFalse(detect.has("conditioning"));
        assertEquals("[\"29\",0]", detect.get("positive_coords").toString());
        assertEquals("PrimitiveString", graph.getAsJsonObject("29").get("class_type").getAsString());
        assertEquals("[{\"x\":120,\"y\":80}]", graph.getAsJsonObject("29").getAsJsonObject("inputs").get("value").getAsString());
        assertFalse(graph.has("28"));
        var bad = new JsonObject();
        assertThrows(BusinessException.class, () -> workflows.buildInpaint(h3, sam3, "x", 1, "creator-ref.mp4",
                "目标", "MASK", bad, 384, 640, 124, 1.0, 0.0, 1.0));
    }
}
