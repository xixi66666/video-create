package cn.creator.workbench.service;

import com.google.gson.*;
import org.junit.jupiter.api.Test;

import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;

import static org.junit.jupiter.api.Assertions.*;

class ComfyWorkflowConfigTest {
    private static final Path REGISTRY = Path.of("config/comfy-templates.json");

    @Test
    void landscapeDefaultsToAutoAndOnlyBoundTemplateUsesIsolatedOverride() throws Exception {
        Path dir = Files.createTempDirectory("comfy-device-");
        Path configFile = dir.resolve("model.local");
        var config = new ComfyWorkflowConfig(configFile.toString());
        var templates = new ComfyTemplates(REGISTRY.toString(), config);
        var landscape = templates.find("local-h3-landscape-v1");
        var portrait = templates.find("local-h3-video-v1");

        assertTrue(landscape.has("clipDeviceBinding"));
        assertFalse(portrait.has("clipDeviceBinding"));
        var landscapeGraph = templates.workflow(landscape);
        var portraitGraph = templates.workflow(portrait);
        assertEquals("default", device(landscapeGraph));
        assertEquals("cpu", device(portraitGraph));
        assertEquals("qwen3vl_32b_minimax_h3_int8_convrot.safetensors",
                landscapeGraph.getAsJsonObject("2").getAsJsonObject("inputs").get("clip_name").getAsString());

        Files.writeString(configFile, "{\"h3\":{\"landscapeClipDevice\":\"cpu\"}}", StandardCharsets.UTF_8);
        assertEquals("cpu", device(templates.workflow(landscape)));
        assertEquals("cpu", device(templates.workflow(portrait)));

        Files.writeString(configFile, "{\"h3\":{\"landscapeClipDevice\":\"default\"}}", StandardCharsets.UTF_8);
        assertEquals("default", device(templates.workflow(landscape)));
    }

    @Test
    void invalidOverrideValuesFailExplicitlyWithoutLeakingRawValue() throws Exception {
        Path dir = Files.createTempDirectory("comfy-device-");
        Path configFile = dir.resolve("model.local");
        var templates = new ComfyTemplates(REGISTRY.toString(), new ComfyWorkflowConfig(configFile.toString()));
        var landscape = templates.find("local-h3-landscape-v1");
        for (String raw : List.of(
                "{\"h3\":{\"landscapeClipDevice\":\"cuda\"}}",
                "{\"h3\":{\"landscapeClipDevice\":123}}",
                "{\"h3\":{\"landscapeClipDevice\":\"\"}}",
                "{\"h3\":\"bad\"}")) {
            Files.writeString(configFile, raw, StandardCharsets.UTF_8);
            var error = assertThrows(BusinessException.class, () -> templates.workflow(landscape));
            assertEquals(503, error.getStatus());
            assertTrue(error.getMessage().contains("h3.landscapeClipDevice"), error.getMessage());
            assertTrue(error.getMessage().contains("default") && error.getMessage().contains("cpu"), error.getMessage());
            assertFalse(error.getMessage().contains("cuda"));
        }
        Files.writeString(configFile, "{", StandardCharsets.UTF_8);
        var malformed = assertThrows(BusinessException.class, () -> templates.workflow(landscape));
        assertEquals(503, malformed.getStatus());
        assertTrue(malformed.getMessage().contains("model.local"));
    }

    @Test
    void missingConfigFileOrUnrelatedSectionFallsBackToAuto() throws Exception {
        Path dir = Files.createTempDirectory("comfy-device-");
        var missing = new ComfyTemplates(REGISTRY.toString(),
                new ComfyWorkflowConfig(dir.resolve("missing.local").toString()));
        assertEquals("default", device(missing.workflow(missing.find("local-h3-landscape-v1"))));

        Path unrelated = dir.resolve("unrelated.local");
        Files.writeString(unrelated, "{\"visualEffects\":{\"enabled\":false}}", StandardCharsets.UTF_8);
        var templates = new ComfyTemplates(REGISTRY.toString(), new ComfyWorkflowConfig(unrelated.toString()));
        assertEquals("default", device(templates.workflow(templates.find("local-h3-landscape-v1"))));
    }

    @Test
    void landscapeRawWorkflowKeepsDefaultDeviceAndBenchmarkOnActualNodes() throws Exception {
        Path dir = Files.createTempDirectory("comfy-raw-");
        var templates = new ComfyTemplates(REGISTRY.toString(),
                new ComfyWorkflowConfig(dir.resolve("missing.local").toString()));
        var template = templates.find("local-h3-landscape-v1");

        assertEquals("workflows/h3-landscape-api.json", template.get("workflowFile").getAsString());
        Path rawPath = REGISTRY.toAbsolutePath().normalize().getParent()
                .resolve(template.get("workflowFile").getAsString()).normalize();
        assertEquals(Path.of("config/workflows/h3-landscape-api.json").toAbsolutePath().normalize(), rawPath);
        var raw = JsonParser.parseString(Files.readString(rawPath, StandardCharsets.UTF_8)).getAsJsonObject();

        var clipBinding = template.getAsJsonObject("clipDeviceBinding");
        assertEquals("2", clipBinding.get("nodeId").getAsString());
        assertEquals("device", clipBinding.get("inputName").getAsString());
        assertEquals("h3.landscapeClipDevice", clipBinding.get("configKey").getAsString());
        var clip = raw.getAsJsonObject("2");
        assertEquals("CLIPLoader", clip.get("class_type").getAsString());
        assertEquals("default", clip.getAsJsonObject("inputs").get("device").getAsString());
        assertEquals("qwen3vl_32b_minimax_h3_int8_convrot.safetensors",
                clip.getAsJsonObject("inputs").get("clip_name").getAsString());

        var duration = template.getAsJsonObject("durationBinding");
        assertEquals("5", duration.get("nodeId").getAsString());
        assertEquals("length", duration.get("inputName").getAsString());
        assertEquals(24, duration.get("fps").getAsInt());
        assertEquals(124, duration.getAsJsonArray("frameOptions").get(0).getAsInt());
        var video = raw.getAsJsonObject("5");
        assertEquals("MiniMaxH3ReferenceToVideo", video.get("class_type").getAsString());
        assertEquals(768, video.getAsJsonObject("inputs").get("width").getAsInt());
        assertEquals(448, video.getAsJsonObject("inputs").get("height").getAsInt());
        assertEquals(124, video.getAsJsonObject("inputs").get("length").getAsInt());
        assertEquals("BasicScheduler", raw.getAsJsonObject("7").get("class_type").getAsString());
        assertEquals(12, raw.getAsJsonObject("7").getAsJsonObject("inputs").get("steps").getAsInt());
        assertEquals("9", template.getAsJsonObject("seedBinding").get("nodeId").getAsString());
        assertEquals("RandomNoise", raw.getAsJsonObject("9").get("class_type").getAsString());
        assertEquals("CreateVideo", raw.getAsJsonObject("13").get("class_type").getAsString());
        assertEquals(24, raw.getAsJsonObject("13").getAsJsonObject("inputs").get("fps").getAsInt());
        assertEquals("SaveVideo", raw.getAsJsonObject("14").get("class_type").getAsString());
        assertEquals("14", template.getAsJsonArray("outputNodeIds").get(0).getAsString());

        var effective = templates.workflow(template);
        assertEquals("CLIPLoader", effective.getAsJsonObject("2").get("class_type").getAsString());
        assertEquals("default", device(effective));
    }

    private static String device(JsonObject graph) {
        return graph.getAsJsonObject("2").getAsJsonObject("inputs").get("device").getAsString();
    }
}
