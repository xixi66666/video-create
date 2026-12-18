package cn.creator.workbench.service;

import com.google.gson.*;
import org.junit.jupiter.api.Test;

import java.io.IOException;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

import static org.junit.jupiter.api.Assertions.*;

class VisualEffectsComfyTest {
    @Test
    void reportsMissingNodesWeightsAndInvalidParamsSeparately() {
        var comfy = new VisualEffectsComfy("http://127.0.0.1:8192");
        var graph = JsonParser.parseString("""
            {"1":{"class_type":"UNETLoader","inputs":{"unet_name":"missing.safetensors","weight_dtype":"default"}},
             "2":{"class_type":"GhostNode","inputs":{}},
             "3":{"class_type":"KSamplerSelect","inputs":{"sampler_name":"bad_sampler"}}}
            """).getAsJsonObject();
        var info = JsonParser.parseString("""
            {"UNETLoader":{"input":{"required":{"unet_name":[["real.safetensors"]],"weight_dtype":[["default"]]}}},
             "KSamplerSelect":{"input":{"required":{"sampler_name":[["euler","res_multistep"]]}}}}
            """).getAsJsonObject();
        Map<String, String> weights = new LinkedHashMap<>();
        weights.put("1/unet_name", "FLUX.2 Klein UNet 权重");
        var check = comfy.validate(graph, info, weights);
        assertFalse(check.empty());
        assertEquals(List.of("GhostNode"), check.missingNodes());
        assertEquals(1, check.missingWeights().size());
        assertTrue(check.missingWeights().getFirst().contains("FLUX.2 Klein UNet 权重"));
        assertTrue(check.missingWeights().getFirst().contains("missing.safetensors"));
        assertEquals(List.of("KSamplerSelect / sampler_name"), check.invalidParams());
    }

    @Test
    void acceptsGraphWhenNodesAndWeightsMatchObjectInfo() {
        var comfy = new VisualEffectsComfy("http://127.0.0.1:8192");
        var graph = JsonParser.parseString("""
            {"1":{"class_type":"ModelPatchLoader","inputs":{"name":"h3-fun.safetensors"}}}
            """).getAsJsonObject();
        var info = JsonParser.parseString("""
            {"ModelPatchLoader":{"input":{"required":{"name":[["h3-fun.safetensors","other.safetensors"]]}}}}
            """).getAsJsonObject();
        var check = comfy.validate(graph, info, Map.of("1/name", "H3 Fun ControlNet 权重"));
        assertTrue(check.empty());
    }

    @Test
    void preUploadSkipsOnlyTrustedUploadSlotsAndPostUploadRequiresThem() {
        var comfy = new VisualEffectsComfy("http://127.0.0.1:8192");
        String filename = "creator-ref-" + "a".repeat(64) + ".png";
        String video = "creator-ref-" + "b".repeat(64) + ".mp4";
        var graph = JsonParser.parseString("""
            {"1":{"class_type":"LoadImage","inputs":{"image":"%s"}},
             "2":{"class_type":"LoadVideo","inputs":{"file":"%s"}},
             "3":{"class_type":"ModelPatchLoader","inputs":{"name":"missing-patch.safetensors"}}}
            """.formatted(filename, video)).getAsJsonObject();
        var beforeUpload = JsonParser.parseString("""
            {"LoadImage":{"input":{"required":{"image":[["existing.png"]]}}},
             "LoadVideo":{"input":{"required":{"file":[["existing.mp4"]]}}},
             "ModelPatchLoader":{"input":{"required":{"name":[["real.safetensors"]]}}}}
            """).getAsJsonObject();
        Map<String, String> weights = Map.of("3/name", "MiniMax H3 Fun ControlNet 权重");
        var pre = comfy.validatePreUpload(graph, beforeUpload, weights);
        assertTrue(pre.invalidParams().isEmpty());
        assertTrue(pre.missingNodes().isEmpty());
        assertEquals(1, pre.missingWeights().size());
        assertTrue(pre.missingWeights().getFirst().contains("missing-patch.safetensors"));
        var strict = comfy.validate(graph, beforeUpload, weights);
        assertEquals(2, strict.invalidParams().size());
        assertTrue(strict.invalidParams().contains("LoadImage / image"));
        assertTrue(strict.invalidParams().contains("LoadVideo / file"));
        var afterUpload = JsonParser.parseString("""
            {"LoadImage":{"input":{"required":{"image":[["existing.png","%s"]]}}},
             "LoadVideo":{"input":{"required":{"file":[["existing.mp4","%s"]]}}},
             "ModelPatchLoader":{"input":{"required":{"name":[["missing-patch.safetensors"]]}}}}
            """.formatted(filename, video)).getAsJsonObject();
        assertTrue(comfy.validate(graph, afterUpload, weights).empty());
        var unsafe = JsonParser.parseString("""
            {"1":{"class_type":"LoadImage","inputs":{"image":"../secret.png"}}}
            """).getAsJsonObject();
        assertFalse(comfy.validatePreUpload(unsafe, beforeUpload, Map.of()).invalidParams().isEmpty());
    }

    @Test
    void onlyLoopbackHttpEndpointAndSafePngPathsAreAccepted() throws Exception {
        assertThrows(IllegalArgumentException.class, () -> new VisualEffectsComfy("http://example.com:8188"));
        assertThrows(IllegalArgumentException.class, () -> new VisualEffectsComfy("https://127.0.0.1:8188"));
        assertThrows(IllegalArgumentException.class, () -> new VisualEffectsComfy("http://127.0.0.1:8188/?x=1"));
        var comfy = new VisualEffectsComfy("http://127.0.0.1:9");
        for (String name : List.of("../secret.png", "a/b.png", "out.jpg", "a.png.exe")) {
            assertThrows(IOException.class, () -> comfy.downloadPng(name, "", 100));
        }
        for (String sub : List.of("..\\x", "/x", "a/../b", "a/./b")) {
            assertThrows(IOException.class, () -> comfy.downloadPng("out.png", sub, 100));
        }
    }
}
