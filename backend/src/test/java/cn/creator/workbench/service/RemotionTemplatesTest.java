package cn.creator.workbench.service;

import com.google.gson.JsonObject;
import com.google.gson.JsonParser;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import java.nio.file.Files;
import java.nio.file.Path;

import static org.junit.jupiter.api.Assertions.*;

class RemotionTemplatesTest {
    @TempDir Path temp;

    private RemotionConfig config(String remotionJson, Path projectDir) throws Exception {
        Path model = temp.resolve("model.local");
        String project = projectDir.toString().replace("\\", "/");
        String json = remotionJson.replace("$PROJECT", project);
        Files.writeString(model, json);
        return new RemotionConfig(model.toString());
    }

    private Path project(String manifest) throws Exception {
        Path dir = Files.createDirectories(temp.resolve("remotion-project"));
        Files.writeString(dir.resolve("templates.json"), manifest);
        return dir;
    }

    private static final String MANIFEST = """
            {"templates":[
              {"id":"data-card","name":"数据卡片","description":"数字动画","revision":"1.0.0","compositionId":"DataCard",
               "width":1080,"height":1920,"fps":30,"durationInFrames":120,
               "params":[
                 {"key":"title","label":"标题","type":"text","required":true,"default":"完播率提升","maxLength":30},
                 {"key":"value","label":"数值","type":"text","required":true,"default":"38","maxLength":12},
                 {"key":"ratio","label":"比例","type":"number","required":false,"default":0.5,"min":0,"max":1},
                 {"key":"note","label":"说明","type":"text","required":false,"default":"对比上期","maxLength":60,"multiline":true},
                 {"key":"accent","label":"强调色","type":"enum","required":true,"default":"indigo","options":["indigo","amber","emerald"]},
                 {"key":"bold","label":"加粗","type":"boolean","required":false,"default":true}
               ]},
              {"id":"title-card","name":"标题卡","revision":"1.0.0","compositionId":"TitleCard",
               "width":1080,"height":1920,"fps":30,"durationInFrames":90,
               "params":[{"key":"title","label":"主标题","type":"text","required":true,"default":"开场标题","maxLength":24}]},
              {"id":"unlisted","name":"未登记模板","revision":"1.0.0","compositionId":"Unlisted",
               "width":1080,"height":1920,"fps":30,"durationInFrames":30,
               "params":[{"key":"title","label":"标题","type":"text","required":true,"default":"x","maxLength":10}]}
            ]}
            """;

    @Test
    void disabledConfigReturnsSafeProblemAndNoTemplates() throws Exception {
        var templates = new RemotionTemplates(config("{\"remotion\":{\"enabled\":false,\"projectDir\":\"$PROJECT\"}}", project(MANIFEST)));
        var loaded = templates.load();
        assertFalse(loaded.ok());
        assertTrue(loaded.templates().isEmpty());
        assertTrue(loaded.problem().contains("未启用"));
    }

    @Test
    void whitelistFiltersTemplatesAndExposesSchemaWithoutPaths() throws Exception {
        var cfg = config("""
                {"remotion":{"enabled":true,"projectDir":"$PROJECT","templates":["data-card","title-card"]}}
                """, project(MANIFEST));
        var loaded = new RemotionTemplates(cfg).load();
        assertTrue(loaded.ok(), loaded.problem());
        assertEquals(2, loaded.templates().size());
        assertEquals("data-card", loaded.templates().get(0).getAsJsonObject().get("id").getAsString());
        assertFalse(loaded.templates().toString().contains(temp.toString()));
        assertFalse(loaded.byId().containsKey("unlisted"));
        var template = loaded.byId().get("data-card");
        assertEquals(4000, template.durationMs());
        var canonical = template.validateParams(JsonParser.parseString("{\"title\":\" 新标题 \",\"value\":\"42\"}"));
        assertEquals("新标题", canonical.get("title").getAsString());
        assertEquals("42", canonical.get("value").getAsString());
        assertEquals("对比上期", canonical.get("note").getAsString());
        assertEquals("indigo", canonical.get("accent").getAsString());
        assertEquals(0.5, canonical.get("ratio").getAsDouble());
        assertTrue(canonical.get("bold").getAsBoolean());
        assertEquals(6, canonical.size());
    }

    @Test
    void validatesRequiredTypeRangeEnumAndUnknownFields() throws Exception {
        var cfg = config("""
                {"remotion":{"enabled":true,"projectDir":"$PROJECT","templates":["data-card"]}}
                """, project(MANIFEST));
        var template = new RemotionTemplates(cfg).load().byId().get("data-card");

        var blank = assertThrows(BusinessException.class, () -> template.validateParams(JsonParser.parseString("{\"title\":\" \",\"value\":\"1\"}")));
        assertEquals(400, blank.getStatus());
        assertTrue(blank.getMessage().contains("标题"));

        var unknown = assertThrows(BusinessException.class, () -> template.validateParams(JsonParser.parseString("{\"title\":\"a\",\"value\":\"1\",\"evil\":\"x\"}")));
        assertEquals(400, unknown.getStatus());
        assertTrue(unknown.getMessage().contains("未登记字段"));

        var tooLong = assertThrows(BusinessException.class, () -> template.validateParams(JsonParser.parseString("{\"title\":\"" + "长".repeat(31) + "\",\"value\":\"1\"}")));
        assertTrue(tooLong.getMessage().contains("最大长度"));

        var newline = assertThrows(BusinessException.class, () -> template.validateParams(JsonParser.parseString("{\"title\":\"a\\nb\",\"value\":\"1\"}")));
        assertTrue(newline.getMessage().contains("换行"));

        var range = assertThrows(BusinessException.class, () -> template.validateParams(JsonParser.parseString("{\"title\":\"a\",\"value\":\"1\",\"ratio\":2}")));
        assertTrue(range.getMessage().contains("超过最大值"));

        var type = assertThrows(BusinessException.class, () -> template.validateParams(JsonParser.parseString("{\"title\":123,\"value\":\"1\"}")));
        assertTrue(type.getMessage().contains("须为文本"));

        var badEnum = assertThrows(BusinessException.class, () -> template.validateParams(JsonParser.parseString("{\"title\":\"a\",\"value\":\"1\",\"accent\":\"red\"}")));
        assertTrue(badEnum.getMessage().contains("可选范围"));

        var multiline = template.validateParams(JsonParser.parseString("{\"title\":\"a\",\"value\":\"1\",\"note\":\"第一行\\n第二行\"}"));
        assertEquals("第一行\n第二行", multiline.get("note").getAsString());
    }

    @Test
    void missingWhitelistTemplateOrInvalidManifestMakesReadinessProblem() throws Exception {
        var missing = config("""
                {"remotion":{"enabled":true,"projectDir":"$PROJECT","templates":["data-card","missing"]}}
                """, project(MANIFEST));
        var loaded = new RemotionTemplates(missing).load();
        assertFalse(loaded.ok());
        assertEquals(1, loaded.templates().size());
        assertTrue(loaded.problem().contains("missing"));

        Path broken = Files.createDirectories(temp.resolve("broken"));
        Files.writeString(broken.resolve("templates.json"), "{\"templates\":[{\"id\":\"bad id\"}]}");
        var invalid = new RemotionTemplates(config("""
                {"remotion":{"enabled":true,"projectDir":"$PROJECT","templates":["data-card"]}}
                """, broken)).load();
        assertFalse(invalid.ok());
        assertTrue(invalid.problem().contains("无效模板"));
        assertFalse(invalid.problem().contains(temp.toString()));
    }

    @Test
    void acceptsUtf8BomInModelLocalAndManifest() throws Exception {
        Path dir = Files.createDirectories(temp.resolve("bom-project"));
        Files.writeString(dir.resolve("templates.json"), "\uFEFF" + MANIFEST);
        Path model = temp.resolve("bom.local");
        Files.writeString(model, "\uFEFF{\"remotion\":{\"enabled\":true,\"projectDir\":\""
                + dir.toString().replace("\\", "/") + "\",\"templates\":[\"title-card\"]}}");
        var loaded = new RemotionTemplates(new RemotionConfig(model.toString())).load();
        assertTrue(loaded.ok(), loaded.problem());
        assertEquals(1, loaded.templates().size());
    }

    @Test
    void duplicateParamKeyAndUnsafeIdsAreRejected() throws Exception {
        String manifest = """
                {"templates":[{"id":"data-card","name":"x","revision":"1","compositionId":"DataCard",
                 "width":1080,"height":1920,"fps":30,"durationInFrames":30,
                 "params":[
                   {"key":"title","label":"标题","type":"text","required":true,"default":"a","maxLength":10},
                   {"key":"title","label":"重复","type":"text","required":false,"default":"b","maxLength":10}
                 ]}]}
                """;
        var cfg = config("""
                {"remotion":{"enabled":true,"projectDir":"$PROJECT","templates":["data-card"]}}
                """, project(manifest));
        var loaded = new RemotionTemplates(cfg).load();
        assertFalse(loaded.ok());
        assertTrue(loaded.problem().contains("重复"));
    }
}
