package cn.creator.workbench.service;

import com.google.gson.JsonObject;
import org.junit.jupiter.api.Test;
import org.springframework.transaction.PlatformTransactionManager;

import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.ArgumentMatchers.*;
import static org.mockito.Mockito.*;

class VisualEffectsPollTest {
    private final WorkspaceService workspace = mock(WorkspaceService.class);
    private final MediaService media = mock(MediaService.class);
    private final ComfyClient client = mock(ComfyClient.class);
    private final VisualEffectsConfig config = mock(VisualEffectsConfig.class);
    private final VisualEffectsWorkflows workflows = mock(VisualEffectsWorkflows.class);
    private final VisualEffectsComfy comfy = mock(VisualEffectsComfy.class);
    private final VisualEffectsProbe probe = mock(VisualEffectsProbe.class);
    private final VisualEffectsMediaStore store = mock(VisualEffectsMediaStore.class);
    private final VisualEffectsService service = new VisualEffectsService(workspace, media, client, config, workflows, comfy, probe, store,
            mock(PlatformTransactionManager.class));

    @Test
    void disabledConfigSkipsReadingWorkspaceOnEveryPoll() {
        when(config.load()).thenReturn(new VisualEffectsConfig.Loaded(false, "model.local 未启用 visualEffects", null));
        service.poll();
        service.poll();
        verify(workspace, never()).load();
        verifyNoInteractions(client, comfy, probe);
    }

    @Test
    void readinessWorkflowBuildFailureKeepsReadyFalse() throws Exception {
        when(client.get("/system_stats")).thenReturn(new JsonObject());
        when(client.get("/object_info")).thenReturn(new JsonObject());
        when(config.load()).thenReturn(new VisualEffectsConfig.Loaded(true, null, new JsonObject()));
        when(config.fluxKlein(any())).thenReturn(new VisualEffectsConfig.FluxSettings(true, null, "u.safetensors", "c.safetensors", "v.safetensors", 20, 5.0));
        when(config.sam3(any())).thenReturn(new VisualEffectsConfig.Sam3Settings(false, "未配置", null, 0.5, 2, 4, 1));
        when(config.h3FunControl(any())).thenReturn(new VisualEffectsConfig.H3Settings(false, "未配置", null, null, null, null, null, 1.0, 12));
        when(workflows.buildFlux(any(), anyString(), anyLong(), anyList())).thenThrow(new BusinessException(503, "模板无效"));
        var ready = service.readiness();
        assertTrue(ready.get("online").getAsBoolean());
        var flux = ready.getAsJsonArray("items").get(0).getAsJsonObject();
        assertFalse(flux.get("ready").getAsBoolean());
        assertTrue(flux.get("message").getAsString().contains("模板无效"));
        var inpaint = ready.getAsJsonArray("items").get(1).getAsJsonObject();
        assertFalse(inpaint.get("ready").getAsBoolean());
    }

    @Test
    void enabledConfigWithNullWorkspaceDoesNotThrow() {
        when(config.load()).thenReturn(new VisualEffectsConfig.Loaded(true, null, new JsonObject()));
        when(config.fluxKlein(any())).thenReturn(new VisualEffectsConfig.FluxSettings(true, null, "u.safetensors", "c.safetensors", "v.safetensors", 20, 5.0));
        when(config.sam3(any())).thenReturn(new VisualEffectsConfig.Sam3Settings(false, "未启用", null, 0.5, 2, 4, 1));
        when(config.h3FunControl(any())).thenReturn(new VisualEffectsConfig.H3Settings(false, "未启用", null, null, null, null, null, 1.0, 12));
        when(workspace.load()).thenReturn(null);
        assertDoesNotThrow(service::poll);
        verify(workspace, times(1)).load();
        verifyNoInteractions(client, comfy, probe);
    }
}
