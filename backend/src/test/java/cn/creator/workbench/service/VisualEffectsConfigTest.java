package cn.creator.workbench.service;

import org.junit.jupiter.api.Test;

import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;

import static org.junit.jupiter.api.Assertions.*;

class VisualEffectsConfigTest {
    @Test
    void missingOrDisabledConfigIsNeverReportedReady() throws Exception {
        Path dir = Files.createTempDirectory("vfx-config-");
        Path file = dir.resolve("model.local");
        var config = new VisualEffectsConfig(file.toString(), "config");
        var missing = config.load();
        assertFalse(missing.usable());
        assertTrue(missing.problem().contains("model.local"));
        assertFalse(config.fluxKlein(missing).readyConfig());
        assertFalse(config.sam3(missing).readyConfig());

        Files.writeString(file, "{\"visualEffects\":{\"enabled\":false}}", StandardCharsets.UTF_8);
        var disabled = config.load();
        assertFalse(disabled.usable());
        assertTrue(disabled.problem().contains("未启用"));
        assertFalse(config.h3FunControl(disabled).readyConfig());
    }

    @Test
    void weightsAndSettingsComeFromVisualEffectsSection() throws Exception {
        Path dir = Files.createTempDirectory("vfx-config-");
        Path file = dir.resolve("model.local");
        Files.writeString(file, """
            {"visualEffects":{"enabled":true,
             "fluxKlein":{"enabled":true,"unetName":"klein.safetensors","clipName":"qwen3.safetensors","vaeName":"flux2-vae.safetensors","steps":12,"guidance":4.5},
             "sam3":{"enabled":true,"checkpointName":"sam3.safetensors","detectionThreshold":0.6,"refineIterations":1,"maxObjects":2,"detectInterval":2},
             "h3FunControl":{"enabled":true,"modelPatchName":"h3-fun.safetensors","unetName":"h3-unet.safetensors","clipName":"h3-clip.safetensors","videoVaeName":"h3-video-vae.safetensors","audioVaeName":"h3-audio-vae.safetensors","strength":0.7,"steps":8}}}
            """, StandardCharsets.UTF_8);
        var config = new VisualEffectsConfig(file.toString(), "config");
        var loaded = config.load();
        assertTrue(loaded.usable());
        var flux = config.fluxKlein(loaded);
        assertTrue(flux.readyConfig());
        assertEquals("klein.safetensors", flux.unetName());
        assertEquals(12, flux.steps());
        assertEquals(4.5, flux.guidance());
        var sam3 = config.sam3(loaded);
        assertTrue(sam3.readyConfig());
        assertEquals("sam3.safetensors", sam3.checkpointName());
        assertEquals(0.6, sam3.threshold());
        assertEquals(2, sam3.maxObjects());
        var h3 = config.h3FunControl(loaded);
        assertTrue(h3.readyConfig());
        assertEquals("h3-fun.safetensors", h3.modelPatchName());
        assertEquals("h3-unet.safetensors", h3.unetName());
        assertEquals("h3-clip.safetensors", h3.clipName());
        assertEquals("h3-video-vae.safetensors", h3.videoVaeName());
        assertEquals("h3-audio-vae.safetensors", h3.audioVaeName());
        assertEquals(0.7, h3.strength());
        assertEquals(8, h3.steps());
    }

    @Test
    void invalidWeightNamesAndRangesAreRejectedWithChineseHints() throws Exception {
        Path dir = Files.createTempDirectory("vfx-config-");
        Path file = dir.resolve("model.local");
        Files.writeString(file, """
            {"visualEffects":{"enabled":true,
             "fluxKlein":{"enabled":true,"unetName":"../escape.safetensors","clipName":"","vaeName":"vae.safetensors"},
             "sam3":{"enabled":true,"checkpointName":"sam3.safetensors","detectionThreshold":2,"refineIterations":6},
             "h3FunControl":{"enabled":true}}}
            """, StandardCharsets.UTF_8);
        var config = new VisualEffectsConfig(file.toString(), "config");
        var loaded = config.load();
        var flux = config.fluxKlein(loaded);
        assertFalse(flux.readyConfig());
        assertTrue(flux.problem().contains("fluxKlein.unetName"));
        assertTrue(flux.problem().contains("fluxKlein.clipName"));
        var sam3 = config.sam3(loaded);
        assertFalse(sam3.readyConfig());
        assertTrue(sam3.problem().contains("detectionThreshold"));
        assertTrue(sam3.problem().contains("refineIterations"));
        var h3 = config.h3FunControl(loaded);
        assertFalse(h3.readyConfig());
        assertTrue(h3.problem().contains("h3FunControl.modelPatchName"));
        assertTrue(h3.problem().contains("h3FunControl.unetName"));
        assertTrue(h3.problem().contains("h3FunControl.clipName"));
        assertTrue(h3.problem().contains("h3FunControl.videoVaeName"));
        assertTrue(h3.problem().contains("h3FunControl.audioVaeName"));
    }
}
