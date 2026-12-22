package cn.creator.workbench.service;

import com.google.gson.JsonParser;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import java.nio.file.Files;
import java.nio.file.Path;

import static org.junit.jupiter.api.Assertions.*;
import static org.junit.jupiter.api.Assumptions.assumeTrue;

/** 可选实机测试：仅当本机已安装 integrations/remotion 依赖与 FFprobe 时运行。 */
class RemotionRendererTest {
    @TempDir Path temp;

    @Test
    void rendersRegisteredTemplateWhenLocalRemotionInstalled() throws Exception {
        Path project = Path.of("..", "integrations", "remotion").toAbsolutePath().normalize();
        Path cli = project.resolve("node_modules/@remotion/cli/remotion-cli.js");
        assumeTrue(Files.isRegularFile(cli), "未安装 integrations/remotion 依赖，跳过实机渲染");
        Path work = Files.createDirectories(Path.of("..", ".runtime-check", "remotion-test-work-" + java.util.UUID.randomUUID().toString().substring(0, 8)).toAbsolutePath().normalize());
        Path model = temp.resolve("model.local");
        String json = "{\"remotion\":{\"enabled\":true,\"nodeExecutable\":\"node\",\"projectDir\":\""
                + project.toString().replace("\\", "/") + "\",\"entry\":\"src/index.jsx\",\"workDir\":\""
                + work.toString().replace("\\", "/") + "\",\"templates\":[\"title-card\"],\"timeoutSeconds\":300}}";
        Files.writeString(model, json);
        var config = new RemotionConfig(model.toString());
        var templates = new RemotionTemplates(config);
        var videoConfig = new VideoPostConfig(temp.resolve("missing-video-post.local").toString());
        var videoTools = new VideoPostTools(videoConfig, "ffmpeg", "ffprobe", "video2x", "facefusion", 1800, 900);
        var tools = new RemotionTools(config, templates, videoTools);
        var status = tools.status();
        assumeTrue(status.get("available").getAsBoolean(), "本机 Node/FFprobe 或 Remotion 依赖不可用：" + status.get("message").getAsString());
        var renderer = new RemotionRenderer(config, tools, new VideoPostRenderer(videoTools));
        var template = templates.require("title-card");
        var params = template.validateParams(JsonParser.parseString("{\"title\":\"真实渲染验证\",\"accent\":\"amber\"}"));
        var rendered = renderer.render(template, params);
        assertTrue(rendered.bytes().length > 12);
        assertEquals('f', rendered.bytes()[4]);
        assertEquals('t', rendered.bytes()[5]);
        assertEquals('y', rendered.bytes()[6]);
        assertEquals('p', rendered.bytes()[7]);
        assertEquals(1080, rendered.width());
        assertEquals(1920, rendered.height());
        assertEquals(30, rendered.fps());
        assertTrue(Math.abs(rendered.durationMs() - 3000) <= 250, "duration=" + rendered.durationMs());
        assertTrue(rendered.bytes().length < 50L * 1024 * 1024);
        deleteTree(work);
    }

    private static void deleteTree(Path directory) {
        try (var paths = Files.walk(directory)) {
            paths.sorted(java.util.Comparator.reverseOrder()).forEach(path -> {
                try { Files.deleteIfExists(path); } catch (java.io.IOException ignored) { /* 临时目录清理 */ }
            });
        } catch (java.io.IOException ignored) {
            // 临时目录清理失败不影响测试结论
        }
    }
}
