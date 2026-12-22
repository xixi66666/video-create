package cn.creator.workbench.service;

import cn.creator.workbench.WorkbenchApplication;
import cn.creator.workbench.api.WorkspaceCommand;
import cn.creator.workbench.persistence.MediaRecord;
import com.google.gson.*;
import org.junit.jupiter.api.AfterAll;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;

import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Set;
import java.util.UUID;

import static org.junit.jupiter.api.Assertions.*;
import static org.junit.jupiter.api.Assumptions.assumeTrue;

/** 可选实机联调：真实 Node/Remotion/FFprobe 渲染一条数据卡片并回收为作品素材。 */
@SpringBootTest(webEnvironment = SpringBootTest.WebEnvironment.NONE,
        properties = {"spring.datasource.url=jdbc:h2:mem:remotion_it;MODE=MySQL;DB_CLOSE_DELAY=-1"})
class RemotionIntegrationTest {
    private static final Path PROJECT = Path.of("..", "integrations", "remotion").toAbsolutePath().normalize();
    private static final Path TEST_WORK = Path.of("..", ".runtime-check", "remotion-it-work-" + UUID.randomUUID().toString().substring(0, 8)).toAbsolutePath().normalize();
    private static final Path TEST_MODEL_CONFIG = writeConfig();
    @TempDir static Path files;

    private static Path writeConfig() {
        try {
            Files.createDirectories(TEST_WORK);
            Path config = Files.createTempFile("remotion-it-model-", ".local");
            String json = "{\"remotion\":{\"enabled\":true,\"nodeExecutable\":\"node\",\"projectDir\":\""
                    + PROJECT.toString().replace("\\", "/") + "\",\"entry\":\"src/index.jsx\",\"workDir\":\""
                    + TEST_WORK.toString().replace("\\", "/") + "\",\"templates\":[\"data-card\"],\"timeoutSeconds\":300}}";
            Files.writeString(config, json);
            config.toFile().deleteOnExit();
            return config;
        } catch (Exception e) {
            throw new IllegalStateException(e);
        }
    }

    @DynamicPropertySource
    static void properties(DynamicPropertyRegistry registry) {
        registry.add("workbench.files-dir", () -> files.toString());
        registry.add("workbench.remotion.model-config", () -> TEST_MODEL_CONFIG.toString());
    }

    @Autowired WorkspaceService workspace;
    @Autowired MediaService media;
    @Autowired RemotionService service;

    @Test
    void rendersTemplateAndStoresAssetWhenLocalRemotionAvailable() throws Exception {
        assumeTrue(Files.isRegularFile(PROJECT.resolve("node_modules/@remotion/cli/remotion-cli.js")),
                "未安装 integrations/remotion 依赖，跳过实机联调");
        var ready = service.readiness();
        assumeTrue(ready.get("available").getAsBoolean(), "本机 Remotion 未就绪：" + ready.get("message").getAsString());
        String projectId = "rm_it_" + UUID.randomUUID().toString().substring(0, 8);
        var p = new JsonObject();
        p.addProperty("id", projectId);
        p.addProperty("title", "Remotion 实机联调");
        workspace.execute(new WorkspaceCommand("CREATE_PROJECT", p, workspace.load().get("version").getAsLong()));

        String jobId = "rem_" + UUID.randomUUID();
        var body = new JsonObject();
        body.addProperty("id", jobId);
        body.addProperty("projectId", projectId);
        body.addProperty("expectedVersion", workspace.load().get("version").getAsLong());
        body.addProperty("nodeId", "N34");
        body.addProperty("templateId", "data-card");
        body.add("params", JsonParser.parseString("{\"title\":\"实机渲染\",\"value\":\"42\",\"accent\":\"emerald\"}"));
        service.create(body);
        JsonObject done = awaitJob(projectId, jobId);
        assertEquals("SUCCEEDED", done.get("state").getAsString(), done.toString());
        var result = done.getAsJsonObject("result");
        assertEquals(1080, result.get("width").getAsInt());
        assertEquals(1920, result.get("height").getAsInt());
        assertEquals(30, result.get("fps").getAsInt());
        assertEquals(4000, result.get("durationMs").getAsLong());
        String fileRef = result.get("fileRef").getAsString();
        MediaRecord record = media.find(fileRef.substring(fileRef.lastIndexOf('/') + 1));
        assertEquals(result.get("sha256").getAsString(), record.getSha256());
        byte[] bytes = media.resource(record).getInputStream().readAllBytes();
        assertEquals('f', bytes[4]);
        assertEquals('t', bytes[5]);
        assertEquals('y', bytes[6]);
        assertEquals('p', bytes[7]);

        var state = workspace.load();
        JsonObject asset = null;
        for (var raw : state.getAsJsonArray("assets")) {
            var candidate = raw.getAsJsonObject();
            if (result.get("assetId").getAsString().equals(candidate.get("id").getAsString())) asset = candidate;
        }
        assertNotNull(asset);
        assertEquals("emerald", asset.getAsJsonObject("remotion").getAsJsonObject("params").get("accent").getAsString());
    }

    @AfterAll
    static void cleanupWork() {
        try (var paths = Files.walk(TEST_WORK)) {
            paths.sorted(java.util.Comparator.reverseOrder()).forEach(path -> {
                try { Files.deleteIfExists(path); } catch (Exception ignored) { /* 临时目录清理 */ }
            });
        } catch (Exception ignored) {
            // 临时目录清理失败不影响测试结论
        }
    }

    private JsonObject awaitJob(String projectId, String jobId) throws InterruptedException {
        long deadline = System.currentTimeMillis() + 180_000;
        JsonObject last = null;
        while (System.currentTimeMillis() < deadline) {
            for (var raw : service.jobs(projectId)) {
                var job = raw.getAsJsonObject();
                if (jobId.equals(job.get("id").getAsString())) {
                    last = job;
                    if (Set.of("SUCCEEDED", "FAILED", "INTERRUPTED").contains(job.get("state").getAsString())) return job;
                }
            }
            Thread.sleep(100);
        }
        fail("等待 Remotion 实机联调超时，最后状态：" + last);
        return null;
    }
}
