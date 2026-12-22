package cn.creator.workbench.service;

import cn.creator.workbench.WorkbenchApplication;
import cn.creator.workbench.api.WorkspaceCommand;
import com.google.gson.*;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.springframework.test.context.bean.override.mockito.MockitoBean;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Set;
import java.util.UUID;

import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.*;

@SpringBootTest(webEnvironment = SpringBootTest.WebEnvironment.NONE,
        properties = {"spring.datasource.url=jdbc:h2:mem:remotion;MODE=MySQL;DB_CLOSE_DELAY=-1"})
class RemotionServiceTest {
    private static final Path TEST_MODEL_CONFIG = writeTestModelConfig();
    @TempDir static Path files;

    private static final String MANIFEST = """
            {"templates":[
              {"id":"data-card","name":"数据卡片","description":"数字动画","revision":"1.0.0","compositionId":"DataCard",
               "width":1080,"height":1920,"fps":30,"durationInFrames":120,
               "params":[
                 {"key":"title","label":"标题","type":"text","required":true,"default":"完播率提升","maxLength":30},
                 {"key":"value","label":"数值","type":"text","required":true,"default":"38","maxLength":12},
                 {"key":"note","label":"说明","type":"text","required":false,"default":"对比上期","maxLength":60},
                 {"key":"accent","label":"强调色","type":"enum","required":true,"default":"indigo","options":["indigo","amber","emerald"]}
               ]}
            ]}
            """;

    private static Path writeTestModelConfig() {
        try {
            Path project = Files.createTempDirectory("remotion-test-project-");
            Files.writeString(project.resolve("templates.json"), MANIFEST);
            Files.createDirectories(project.resolve("src"));
            Files.writeString(project.resolve("src/index.jsx"), "// fixture\n");
            Files.createDirectories(project.resolve("node_modules/@remotion/cli"));
            Files.writeString(project.resolve("node_modules/@remotion/cli/remotion-cli.js"), "// fixture\n");
            Path work = Files.createTempDirectory("remotion-test-work-");
            Path config = Files.createTempFile("remotion-test-model-", ".local");
            String json = "{\"remotion\":{\"enabled\":true,\"nodeExecutable\":\"node\",\"projectDir\":\""
                    + project.toString().replace("\\", "/") + "\",\"entry\":\"src/index.jsx\",\"workDir\":\""
                    + work.toString().replace("\\", "/") + "\",\"templates\":[\"data-card\"],\"timeoutSeconds\":120}}";
            Files.writeString(config, json);
            config.toFile().deleteOnExit();
            return config;
        } catch (IOException e) {
            throw new IllegalStateException(e);
        }
    }

    @DynamicPropertySource
    static void properties(DynamicPropertyRegistry registry) {
        registry.add("workbench.files-dir", () -> files.toString());
        registry.add("workbench.remotion.model-config", () -> TEST_MODEL_CONFIG.toString());
    }

    @Autowired WorkspaceService workspace;
    @Autowired RemotionService service;
    @Autowired RemotionTemplates templates;
    @MockitoBean RemotionTools tools;
    @MockitoBean RemotionRenderer renderer;

    private static final byte[] FAKE_MP4 = new byte[]{0, 0, 0, 24, 'f', 't', 'y', 'p', 'm', 'p', '4', '2', 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0};

    @BeforeEach
    void setUp() {
        reset(tools, renderer);
        var status = new JsonObject();
        status.addProperty("enabled", true);
        status.addProperty("available", true);
        status.addProperty("message", "Remotion 已就绪");
        status.add("templates", templates.load().templates().deepCopy());
        when(tools.status()).thenReturn(status);
        when(tools.requireReady()).thenReturn(status);
        when(renderer.render(any(), any())).thenReturn(new RemotionRenderer.RenderedVideo(FAKE_MP4, 1080, 1920, 30, 4000));
    }

    @Test
    void readinessIncludesStageRulesAndTemplates() {
        var ready = service.readiness();
        assertTrue(ready.get("available").getAsBoolean());
        assertEquals(1, ready.getAsJsonArray("templates").size());
        var stages = ready.getAsJsonObject("rules").getAsJsonArray("stages");
        assertEquals("N33", stages.get(0).getAsString());
        assertEquals("N34", stages.get(1).getAsString());
        assertFalse(ready.getAsJsonObject("rules").get("autoCompleteNode").getAsBoolean());
    }

    @Test
    void renderPersistsAssetWithTemplateProvenanceAndIsIdempotent() throws Exception {
        String projectId = newProject("remotion");
        String jobId = "rem_" + UUID.randomUUID();
        var body = jobBody(projectId, jobId, "N34", "data-card",
                "{\"title\":\"新数据卡\",\"value\":\"42\",\"accent\":\"amber\"}");
        var created = service.create(body);
        assertEquals("QUEUED", created.get("state").getAsString());
        var done = awaitJob(projectId, jobId);
        assertEquals("SUCCEEDED", done.get("state").getAsString(), done.toString());
        var result = done.getAsJsonObject("result");
        assertEquals("N34", result.get("nodeId").getAsString());
        assertEquals("data-card", result.get("templateId").getAsString());
        assertEquals("1.0.0", result.get("revision").getAsString());
        assertEquals(1080, result.get("width").getAsInt());
        assertEquals(1920, result.get("height").getAsInt());
        assertEquals(30, result.get("fps").getAsInt());
        assertEquals(4000, result.get("durationMs").getAsLong());

        var state = workspace.load();
        var asset = findAsset(state, projectId, result.get("assetId").getAsString());
        assertNotNull(asset);
        assertTrue(asset.get("source").getAsString().contains("Remotion 模板渲染"));
        var provenance = asset.getAsJsonObject("remotion");
        assertEquals(jobId, provenance.get("jobId").getAsString());
        assertEquals("data-card", provenance.get("templateId").getAsString());
        assertEquals("1.0.0", provenance.get("revision").getAsString());
        assertEquals("amber", provenance.getAsJsonObject("params").get("accent").getAsString());
        assertEquals("对比上期", provenance.getAsJsonObject("params").get("note").getAsString());
        assertFalse(asset.get("fileRef").getAsString().contains("remotion-test-project"));
        // 不自动完成节点
        var project = project(state, projectId);
        assertEquals("NOT_STARTED", project.getAsJsonObject("nodes").getAsJsonObject("N34").get("status").getAsString());

        // 相同编号与参数幂等返回，不重复渲染或登记素材
        var replay = service.create(body);
        assertEquals(jobId, replay.get("id").getAsString());
        assertEquals("SUCCEEDED", replay.get("state").getAsString());
        verify(renderer, times(1)).render(any(), any());
        long assetCount = workspace.load().getAsJsonArray("assets").size();
        assertEquals(assetCount, workspace.load().getAsJsonArray("assets").size());

        var changed = jobBody(projectId, jobId, "N34", "data-card",
                "{\"title\":\"另一个标题\",\"value\":\"42\",\"accent\":\"amber\"}");
        var conflict = assertThrows(BusinessException.class, () -> service.create(changed));
        assertEquals(409, conflict.getStatus());
    }

    @Test
    void rejectsInvalidStageTemplateAndParams() {
        String projectId = newProject("invalid");
        var badStage = assertThrows(BusinessException.class, () -> service.create(jobBody(projectId,
                "rem_" + UUID.randomUUID(), "N27", "data-card", "{\"title\":\"a\",\"value\":\"1\"}")));
        assertEquals(400, badStage.getStatus());
        assertTrue(badStage.getMessage().contains("N33"));

        var badTemplate = assertThrows(BusinessException.class, () -> service.create(jobBody(projectId,
                "rem_" + UUID.randomUUID(), "N34", "not-registered", "{\"title\":\"a\",\"value\":\"1\"}")));
        assertEquals(400, badTemplate.getStatus());

        var badParam = assertThrows(BusinessException.class, () -> service.create(jobBody(projectId,
                "rem_" + UUID.randomUUID(), "N34", "data-card", "{\"title\":\"a\",\"value\":\"1\",\"evil\":\"x\"}")));
        assertEquals(400, badParam.getStatus());
        assertTrue(badParam.getMessage().contains("未登记字段"));

        var blank = assertThrows(BusinessException.class, () -> service.create(jobBody(projectId,
                "rem_" + UUID.randomUUID(), "N34", "data-card", "{\"title\":\" \",\"value\":\"1\"}")));
        assertTrue(blank.getMessage().contains("不能为空"));
        verifyNoInteractions(renderer);
    }

    @Test
    void unavailableToolRejectsWith503() {
        when(tools.requireReady()).thenThrow(new BusinessException(503, "model.local 的 remotion 未启用，Remotion 默认关闭"));
        String projectId = newProject("disabled");
        var error = assertThrows(BusinessException.class, () -> service.create(jobBody(projectId,
                "rem_" + UUID.randomUUID(), "N34", "data-card", "{\"title\":\"a\",\"value\":\"1\"}")));
        assertEquals(503, error.getStatus());
        assertTrue(error.getMessage().contains("默认关闭"));
        verifyNoInteractions(renderer);
    }

    @Test
    void failedRenderKeepsJobFailureAndDoesNotCreateAsset() throws Exception {
        when(renderer.render(any(), any())).thenThrow(new BusinessException(409, "Remotion 渲染失败：fixture"));
        String projectId = newProject("failed");
        String jobId = "rem_" + UUID.randomUUID();
        long assetsBefore = workspace.load().getAsJsonArray("assets").size();
        service.create(jobBody(projectId, jobId, "N33", "data-card", "{\"title\":\"a\",\"value\":\"1\"}"));
        var done = awaitJob(projectId, jobId);
        assertEquals("FAILED", done.get("state").getAsString());
        assertTrue(done.get("message").getAsString().contains("Remotion 渲染失败"));
        assertEquals(assetsBefore, workspace.load().getAsJsonArray("assets").size());
        assertEquals(1, service.jobs(projectId).size());
    }

    private String newProject(String label) {
        String id = "rm_" + label + "_" + UUID.randomUUID().toString().substring(0, 8);
        var p = new JsonObject();
        p.addProperty("id", id);
        p.addProperty("title", "Remotion 测试 " + label);
        workspace.execute(new WorkspaceCommand("CREATE_PROJECT", p, workspace.load().get("version").getAsLong()));
        return id;
    }

    private JsonObject jobBody(String projectId, String jobId, String nodeId, String templateId, String paramsJson) {
        var body = new JsonObject();
        body.addProperty("id", jobId);
        body.addProperty("projectId", projectId);
        body.addProperty("expectedVersion", workspace.load().get("version").getAsLong());
        body.addProperty("nodeId", nodeId);
        body.addProperty("templateId", templateId);
        body.add("params", JsonParser.parseString(paramsJson));
        return body;
    }

    private JsonObject awaitJob(String projectId, String jobId) throws InterruptedException {
        long deadline = System.currentTimeMillis() + 10_000;
        JsonObject last = null;
        while (System.currentTimeMillis() < deadline) {
            for (var raw : service.jobs(projectId)) {
                var job = raw.getAsJsonObject();
                if (jobId.equals(job.get("id").getAsString())) {
                    last = job;
                    if (Set.of("SUCCEEDED", "FAILED", "INTERRUPTED").contains(job.get("state").getAsString())) return job;
                }
            }
            Thread.sleep(50);
        }
        fail("等待 Remotion 任务超时，最后状态：" + last);
        return null;
    }

    private JsonObject project(JsonObject state, String projectId) {
        for (var raw : state.getAsJsonArray("projects")) {
            var project = raw.getAsJsonObject();
            if (projectId.equals(project.get("id").getAsString())) return project;
        }
        throw new AssertionError("project not found");
    }

    private JsonObject findAsset(JsonObject state, String projectId, String assetId) {
        for (var raw : state.getAsJsonArray("assets")) {
            var asset = raw.getAsJsonObject();
            if (assetId.equals(asset.get("id").getAsString()) && projectId.equals(asset.get("projectId").getAsString())) return asset;
        }
        return null;
    }
}
