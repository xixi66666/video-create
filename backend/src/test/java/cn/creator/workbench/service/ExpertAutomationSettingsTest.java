package cn.creator.workbench.service;

import com.google.gson.*;
import org.junit.jupiter.api.Test;

import java.util.ArrayList;
import java.util.List;

import static org.junit.jupiter.api.Assertions.*;

class ExpertAutomationSettingsTest {
    private static JsonObject json(String value) {
        return JsonParser.parseString(value).getAsJsonObject();
    }

    private static JsonObject project() {
        return json("""
                {"id":"p_auto","title":"自动协作测试","status":"ACTIVE","sample":false,"template":"SCREENCAST","existingKey":"keep"}
                """);
    }

    private static JsonObject command(String mode, boolean paused, String runMode, Integer maxRuns) {
        var payload = new JsonObject();
        payload.addProperty("projectId", "p_auto");
        payload.addProperty("mode", mode);
        payload.addProperty("paused", paused);
        payload.addProperty("runMode", runMode);
        if (maxRuns != null) payload.addProperty("maxRuns", maxRuns);
        return payload;
    }

    private static JsonObject withConfirm(JsonObject payload, boolean confirm) {
        payload.addProperty("confirmLive", confirm);
        return payload;
    }

    @Test
    void createOnlyAllowsSmartFixtureAndDefaultsMaxRuns() {
        assertNull(ExpertAutomationSettings.fromCreateProject(json("{\"title\":\"无设置\"}")));
        assertNull(ExpertAutomationSettings.fromCreateProject(json("{\"expertAutomation\":null}")));

        var created = ExpertAutomationSettings.fromCreateProject(json("""
                {"expertAutomation":{"mode":"SMART","paused":false,"runMode":"FIXTURE"}}
                """));
        assertNotNull(created);
        assertEquals(4, created.size());
        assertEquals("SMART", created.get("mode").getAsString());
        assertFalse(created.get("paused").getAsBoolean());
        assertEquals("FIXTURE", created.get("runMode").getAsString());
        assertEquals(10, created.get("maxRuns").getAsInt());
        assertFalse(created.has("confirmLive"));

        var paused = ExpertAutomationSettings.fromCreateProject(json("""
                {"expertAutomation":{"mode":"SMART","paused":true,"runMode":"FIXTURE","maxRuns":49}}
                """));
        assertEquals(49, paused.get("maxRuns").getAsInt());
        assertTrue(paused.get("paused").getAsBoolean());

        var minimum = ExpertAutomationSettings.fromCreateProject(json("""
                {"expertAutomation":{"mode":"SMART","paused":false,"runMode":"FIXTURE","maxRuns":1}}
                """));
        assertEquals(1, minimum.get("maxRuns").getAsInt());

        List<String> invalid = List.of(
                "{\"expertAutomation\":{\"mode\":\"SMART\",\"paused\":false,\"runMode\":\"LIVE\"}}",
                "{\"expertAutomation\":{\"mode\":\"MANUAL\",\"paused\":true,\"runMode\":\"FIXTURE\"}}",
                "{\"expertAutomation\":{\"mode\":\"smart\",\"paused\":false,\"runMode\":\"FIXTURE\"}}",
                "{\"expertAutomation\":{\"mode\":\"SMART\",\"paused\":false,\"runMode\":\"live\"}}",
                "{\"expertAutomation\":{\"mode\":\"SMART\",\"paused\":false,\"runMode\":\"FIXTURE\",\"maxRuns\":0}}",
                "{\"expertAutomation\":{\"mode\":\"SMART\",\"paused\":false,\"runMode\":\"FIXTURE\",\"maxRuns\":50}}",
                "{\"expertAutomation\":{\"mode\":\"SMART\",\"paused\":false,\"runMode\":\"FIXTURE\",\"maxRuns\":10.5}}",
                "{\"expertAutomation\":{\"mode\":\"SMART\",\"paused\":false,\"runMode\":\"FIXTURE\",\"maxRuns\":\"10\"}}",
                "{\"expertAutomation\":{\"mode\":\"SMART\",\"paused\":\"false\",\"runMode\":\"FIXTURE\"}}",
                "{\"expertAutomation\":{\"mode\":\"SMART\",\"runMode\":\"FIXTURE\"}}",
                "{\"expertAutomation\":{\"paused\":false,\"runMode\":\"FIXTURE\"}}",
                "{\"expertAutomation\":{\"mode\":\"SMART\",\"paused\":false}}",
                "{\"expertAutomation\":{\"mode\":\"SMART\",\"paused\":false,\"runMode\":\"FIXTURE\",\"confirmLive\":true}}",
                "{\"expertAutomation\":{\"mode\":\"SMART\",\"paused\":false,\"runMode\":\"FIXTURE\",\"used\":0}}",
                "{\"expertAutomation\":[]}",
                "{\"expertAutomation\":\"SMART\"}",
                "{\"expertAutomation\":1}"
        );
        for (String raw : invalid) {
            var error = assertThrows(BusinessException.class, () -> ExpertAutomationSettings.fromCreateProject(json(raw)), raw);
            assertEquals(400, error.getStatus(), raw);
        }
    }

    @Test
    void setPersistsNormalizedFourFieldsWithoutConfirmAndRejectsMalformedInput() {
        var project = project();
        var stored = ExpertAutomationSettings.apply(project, command("SMART", false, "FIXTURE", null), "false", "");
        assertEquals(4, stored.size());
        assertEquals("SMART", stored.get("mode").getAsString());
        assertFalse(stored.get("paused").getAsBoolean());
        assertEquals("FIXTURE", stored.get("runMode").getAsString());
        assertEquals(10, stored.get("maxRuns").getAsInt());
        assertFalse(stored.has("confirmLive"));
        assertFalse(project.toString().contains("confirmLive"));
        assertEquals(stored, project.getAsJsonObject("expertAutomation"));
        assertEquals("keep", project.get("existingKey").getAsString());

        var manualPayload = withConfirm(command("MANUAL", true, "FIXTURE", 49), true);
        var manual = ExpertAutomationSettings.apply(project, manualPayload, "false", "");
        assertEquals(4, manual.size());
        assertEquals("MANUAL", manual.get("mode").getAsString());
        assertTrue(manual.get("paused").getAsBoolean());
        assertEquals(49, manual.get("maxRuns").getAsInt());
        assertFalse(manual.has("confirmLive"));
        assertFalse(project.toString().contains("confirmLive"));

        List<JsonObject> invalid = new ArrayList<>();
        invalid.add(json("{\"projectId\":\"p_auto\",\"mode\":\"smart\",\"paused\":false,\"runMode\":\"FIXTURE\"}"));
        invalid.add(json("{\"projectId\":\"p_auto\",\"mode\":\"AUTO\",\"paused\":false,\"runMode\":\"FIXTURE\"}"));
        invalid.add(json("{\"projectId\":\"p_auto\",\"mode\":\"SMART\",\"paused\":false,\"runMode\":\"FIXTURE\",\"extra\":1}"));
        invalid.add(json("{\"projectId\":\"p_auto\",\"paused\":false,\"runMode\":\"FIXTURE\"}"));
        invalid.add(json("{\"projectId\":\"p_auto\",\"mode\":1,\"paused\":false,\"runMode\":\"FIXTURE\"}"));
        invalid.add(json("{\"projectId\":\"p_auto\",\"mode\":\"SMART\",\"paused\":\"false\",\"runMode\":\"FIXTURE\"}"));
        invalid.add(json("{\"projectId\":\"p_auto\",\"mode\":\"SMART\",\"paused\":1,\"runMode\":\"FIXTURE\"}"));
        invalid.add(json("{\"projectId\":\"p_auto\",\"mode\":\"SMART\",\"runMode\":\"FIXTURE\"}"));
        invalid.add(json("{\"projectId\":\"p_auto\",\"mode\":\"SMART\",\"paused\":false,\"runMode\":\"fixture\"}"));
        invalid.add(json("{\"projectId\":\"p_auto\",\"mode\":\"SMART\",\"paused\":false,\"runMode\":\"REMOTE\"}"));
        invalid.add(json("{\"projectId\":\"p_auto\",\"mode\":\"SMART\",\"paused\":false,\"runMode\":1}"));
        invalid.add(json("{\"projectId\":\"p_auto\",\"mode\":\"SMART\",\"paused\":false}"));
        invalid.add(json("{\"projectId\":\"p_auto\",\"mode\":\"SMART\",\"paused\":true,\"runMode\":\"FIXTURE\",\"maxRuns\":0}"));
        invalid.add(json("{\"projectId\":\"p_auto\",\"mode\":\"SMART\",\"paused\":true,\"runMode\":\"FIXTURE\",\"maxRuns\":50}"));
        invalid.add(json("{\"projectId\":\"p_auto\",\"mode\":\"SMART\",\"paused\":true,\"runMode\":\"FIXTURE\",\"maxRuns\":2.5}"));
        invalid.add(json("{\"projectId\":\"p_auto\",\"mode\":\"SMART\",\"paused\":true,\"runMode\":\"FIXTURE\",\"maxRuns\":\"10\"}"));
        invalid.add(json("{\"projectId\":\"p_auto\",\"mode\":\"SMART\",\"paused\":true,\"runMode\":\"FIXTURE\",\"maxRuns\":true}"));
        invalid.add(json("{\"projectId\":\"p_auto\",\"mode\":\"MANUAL\",\"paused\":true,\"runMode\":\"FIXTURE\",\"confirmLive\":\"true\"}"));
        invalid.add(json("{\"projectId\":\"p_auto\",\"mode\":\"MANUAL\",\"paused\":true,\"runMode\":\"FIXTURE\",\"confirmLive\":1}"));
        invalid.add(json("{\"projectId\":\"p_auto\",\"mode\":\"SMART\",\"paused\":true,\"runMode\":\"FIXTURE\",\"used\":1}"));
        invalid.add(json("{\"projectId\":\"p_auto\",\"mode\":\"SMART\",\"paused\":true,\"runMode\":\"FIXTURE\",\"enabled\":true}"));
        invalid.add(json("{\"projectId\":\"p_auto\",\"mode\":\"SMART\",\"paused\":true,\"runMode\":\"FIXTURE\",\"expertAutomation\":{}}"));
        invalid.add(json("{\"projectId\":\"p_auto\",\"mode\":\"SMART\",\"paused\":true,\"runMode\":\"FIXTURE\",\"sample\":false}"));
        for (var payload : invalid) {
            var before = project.toString();
            var error = assertThrows(BusinessException.class, () -> ExpertAutomationSettings.apply(project, payload, "true", "model_a"), payload.toString());
            assertEquals(400, error.getStatus(), payload.toString());
            assertEquals(before, project.toString());
        }
        var beforeNull = project.toString();
        assertEquals(400, assertThrows(BusinessException.class, () -> ExpertAutomationSettings.apply(project, null)).getStatus());
        assertEquals(beforeNull, project.toString());
    }

    @Test
    void liveRequiresFreshConfirmSwitchRaiseAndServerGateButPauseAndShutdownDoNot() {
        var project = project();
        var untouched = project.toString();
        var live = command("SMART", false, "LIVE", 10);
        assertEquals(409, assertThrows(BusinessException.class, () -> ExpertAutomationSettings.apply(project, live.deepCopy(), "true", "model_a")).getStatus());
        assertEquals(untouched, project.toString());
        assertEquals(409, assertThrows(BusinessException.class, () -> ExpertAutomationSettings.apply(project, withConfirm(live.deepCopy(), false), "true", "model_a")).getStatus());
        assertEquals(untouched, project.toString());
        var wrongConfirm = live.deepCopy();
        wrongConfirm.addProperty("confirmLive", "true");
        assertEquals(400, assertThrows(BusinessException.class, () -> ExpertAutomationSettings.apply(project, wrongConfirm, "true", "model_a")).getStatus());
        assertEquals(untouched, project.toString());

        var confirmed = withConfirm(live.deepCopy(), true);
        assertEquals(409, assertThrows(BusinessException.class, () -> ExpertAutomationSettings.apply(project, confirmed.deepCopy(), "false", "model_a")).getStatus());
        assertEquals(409, assertThrows(BusinessException.class, () -> ExpertAutomationSettings.apply(project, confirmed.deepCopy(), "true", "")).getStatus());
        assertEquals(409, assertThrows(BusinessException.class, () -> ExpertAutomationSettings.apply(project, confirmed.deepCopy(), "true", " , ")).getStatus());
        assertEquals(409, assertThrows(BusinessException.class, () -> ExpertAutomationSettings.apply(project, confirmed.deepCopy(), null, "model_a")).getStatus());
        assertEquals(409, assertThrows(BusinessException.class, () -> ExpertAutomationSettings.apply(project, confirmed.deepCopy(), "true", null)).getStatus());
        assertEquals(untouched, project.toString());

        var enabled = ExpertAutomationSettings.apply(project, confirmed.deepCopy(), " TRUE ", " model_a , model_b ");
        assertEquals(4, enabled.size());
        assertEquals("LIVE", enabled.get("runMode").getAsString());
        assertEquals(10, enabled.get("maxRuns").getAsInt());
        assertFalse(enabled.has("confirmLive"));
        assertFalse(project.toString().contains("confirmLive"));

        // 相同有效 LIVE 配置没有启用/恢复/提额/切换，不要求重新确认。
        assertDoesNotThrow(() -> ExpertAutomationSettings.apply(project, command("SMART", false, "LIVE", 10), "false", ""));
        // 暂停不需要确认或服务端开关。
        var paused = ExpertAutomationSettings.apply(project, command("SMART", true, "LIVE", 10), "false", "");
        assertTrue(paused.get("paused").getAsBoolean());
        assertEquals("LIVE", paused.get("runMode").getAsString());

        // 恢复暂停的 LIVE 须重新确认并满足服务端门禁。
        var resume = command("SMART", false, "LIVE", 10);
        assertEquals(409, assertThrows(BusinessException.class, () -> ExpertAutomationSettings.apply(project, resume.deepCopy(), "true", "model_a")).getStatus());
        assertEquals(409, assertThrows(BusinessException.class, () -> ExpertAutomationSettings.apply(project, withConfirm(resume.deepCopy(), true), "false", "model_a")).getStatus());
        assertDoesNotThrow(() -> ExpertAutomationSettings.apply(project, withConfirm(resume.deepCopy(), true), "true", "model_a"));
        assertFalse(project.getAsJsonObject("expertAutomation").get("paused").getAsBoolean());

        // 有效 LIVE 提额须重新确认；降额不要求。
        var raise = command("SMART", false, "LIVE", 11);
        assertEquals(409, assertThrows(BusinessException.class, () -> ExpertAutomationSettings.apply(project, raise.deepCopy(), "true", "model_a")).getStatus());
        assertEquals(409, assertThrows(BusinessException.class, () -> ExpertAutomationSettings.apply(project, withConfirm(raise.deepCopy(), true), "false", "model_a")).getStatus());
        assertEquals(11, ExpertAutomationSettings.apply(project, withConfirm(raise.deepCopy(), true), "true", "model_a").get("maxRuns").getAsInt());
        assertDoesNotThrow(() -> ExpertAutomationSettings.apply(project, command("SMART", false, "LIVE", 5), "false", ""));
        assertEquals(5, project.getAsJsonObject("expertAutomation").get("maxRuns").getAsInt());

        // 从 LIVE 切回 FIXTURE 或关停到 MANUAL 不需开关；再次进入有效 LIVE 需重新确认。
        assertEquals("FIXTURE", ExpertAutomationSettings.apply(project, command("SMART", false, "FIXTURE", 5), "false", "").get("runMode").getAsString());
        var toLive = command("SMART", false, "LIVE", 5);
        assertEquals(409, assertThrows(BusinessException.class, () -> ExpertAutomationSettings.apply(project, toLive.deepCopy(), "true", "model_a")).getStatus());
        assertEquals(409, assertThrows(BusinessException.class, () -> ExpertAutomationSettings.apply(project, withConfirm(toLive.deepCopy(), true), "false", "model_a")).getStatus());
        assertDoesNotThrow(() -> ExpertAutomationSettings.apply(project, withConfirm(toLive.deepCopy(), true), "true", "model_a"));

        var shutdown = command("MANUAL", false, "LIVE", 5);
        assertEquals("MANUAL", ExpertAutomationSettings.apply(project, shutdown, "false", "").get("mode").getAsString());
        var reenable = command("SMART", false, "LIVE", 5);
        assertEquals(409, assertThrows(BusinessException.class, () -> ExpertAutomationSettings.apply(project, reenable.deepCopy(), "true", "model_a")).getStatus());
        assertDoesNotThrow(() -> ExpertAutomationSettings.apply(project, withConfirm(reenable.deepCopy(), true), "true", "model_a"));

        // 暂停状态下可保存 LIVE 配置但不需开关，之后恢复仍需确认。
        var draft = project();
        assertDoesNotThrow(() -> ExpertAutomationSettings.apply(draft, command("SMART", true, "LIVE", 10), "false", ""));
        assertEquals(409, assertThrows(BusinessException.class, () -> ExpertAutomationSettings.apply(draft, command("SMART", false, "LIVE", 10), "true", "model_a")).getStatus());
        assertDoesNotThrow(() -> ExpertAutomationSettings.apply(draft, withConfirm(command("SMART", false, "LIVE", 10), true), "true", "model_a"));

        // 无有效 LIVE 配置时提高上限（FIXTURE）不要求确认。
        var fixture = project();
        assertDoesNotThrow(() -> ExpertAutomationSettings.apply(fixture, command("SMART", false, "FIXTURE", 49), "false", ""));

        assertTrue(ExpertAutomationSettings.liveServiceReady("true", " model_a "));
        assertTrue(ExpertAutomationSettings.liveServiceReady(" TRUE ", "a,b"));
        assertFalse(ExpertAutomationSettings.liveServiceReady("false", "model_a"));
        assertFalse(ExpertAutomationSettings.liveServiceReady("1", "model_a"));
        assertFalse(ExpertAutomationSettings.liveServiceReady("true", ""));
        assertFalse(ExpertAutomationSettings.liveServiceReady("true", " , "));
        assertFalse(ExpertAutomationSettings.liveServiceReady("true", null));
        assertFalse(ExpertAutomationSettings.liveServiceReady(null, "model_a"));
    }

    @Test
    void inactiveProjectStatusAutoPausesLiveAndRestoringNeedsFreshConfirmation() {
        var project = project();
        var live = withConfirm(command("SMART", false, "LIVE", 12), true);
        var enabled = ExpertAutomationSettings.apply(project, live, "true", "model_a");
        assertFalse(enabled.get("paused").getAsBoolean());

        // 作品转为 PAUSED/ABANDONED 或从非活动状态恢复时由 WorkspaceService 调用：LIVE 自动暂停且保留其余字段。
        ExpertAutomationSettings.pauseLiveForInactiveProject(project);
        var settings = project.getAsJsonObject("expertAutomation");
        assertTrue(settings.get("paused").getAsBoolean());
        assertEquals(4, settings.size());
        assertEquals("SMART", settings.get("mode").getAsString());
        assertEquals("LIVE", settings.get("runMode").getAsString());
        assertEquals(12, settings.get("maxRuns").getAsInt());
        assertFalse(project.toString().contains("confirmLive"));
        var pausedSnapshot = project.toString();
        ExpertAutomationSettings.pauseLiveForInactiveProject(project);
        assertEquals(pausedSnapshot, project.toString());

        // 仅恢复作品 ACTIVE 不会解除暂停；恢复 LIVE 必须重新显式确认并通过开关校验。
        var resume = command("SMART", false, "LIVE", 12);
        assertEquals(409, assertThrows(BusinessException.class, () -> ExpertAutomationSettings.apply(project, resume.deepCopy(), "true", "model_a")).getStatus());
        assertEquals(409, assertThrows(BusinessException.class, () -> ExpertAutomationSettings.apply(project, withConfirm(resume.deepCopy(), true), "false", "model_a")).getStatus());
        assertEquals(pausedSnapshot, project.toString());
        assertDoesNotThrow(() -> ExpertAutomationSettings.apply(project, withConfirm(resume.deepCopy(), true), "true", "model_a"));
        assertFalse(project.getAsJsonObject("expertAutomation").get("paused").getAsBoolean());

        // 非 LIVE 配置不被自动暂停修改；仅在暂停状态且期间提额，也仍需恢复确认。
        var fixture = project();
        ExpertAutomationSettings.apply(fixture, command("SMART", false, "FIXTURE", 20), "false", "");
        ExpertAutomationSettings.pauseLiveForInactiveProject(fixture);
        assertFalse(fixture.getAsJsonObject("expertAutomation").get("paused").getAsBoolean());
        var manual = project();
        ExpertAutomationSettings.apply(manual, command("MANUAL", false, "LIVE", 20), "false", "");
        ExpertAutomationSettings.pauseLiveForInactiveProject(manual);
        assertFalse(manual.getAsJsonObject("expertAutomation").get("paused").getAsBoolean());
        var pausedLive = project();
        ExpertAutomationSettings.apply(pausedLive, command("SMART", true, "LIVE", 15), "false", "");
        var pausedLiveBefore = pausedLive.toString();
        ExpertAutomationSettings.pauseLiveForInactiveProject(pausedLive);
        assertEquals(pausedLiveBefore, pausedLive.toString());

        // 旧作/异常数据不因状态切换而新增字段或被改写。
        var legacy = json("{\"id\":\"p_legacy\",\"status\":\"PAUSED\"}");
        var legacyBefore = legacy.toString();
        ExpertAutomationSettings.pauseLiveForInactiveProject(legacy);
        assertEquals(legacyBefore, legacy.toString());
        var malformed = json("{\"id\":\"p_bad\",\"expertAutomation\":{\"mode\":\"SMART\",\"runMode\":\"LIVE\",\"paused\":\"false\"}}");
        var malformedBefore = malformed.toString();
        ExpertAutomationSettings.pauseLiveForInactiveProject(malformed);
        assertEquals(malformedBefore, malformed.toString());
        ExpertAutomationSettings.pauseLiveForInactiveProject(null);
    }

    @Test
    void sampleInactiveAndLegacyProjectsRespectEnableBoundary() {
        var sample = json("{\"id\":\"p_sample\",\"status\":\"ACTIVE\",\"sample\":true}");
        var sampleBefore = sample.toString();
        var sampleError = assertThrows(BusinessException.class, () -> ExpertAutomationSettings.apply(sample, command("SMART", false, "FIXTURE", 10), "false", ""));
        assertEquals(409, sampleError.getStatus());
        assertTrue(sampleError.getMessage().contains("示例"));
        assertEquals(sampleBefore, sample.toString());
        // 暂停配置或手动关停不视为启用。
        assertEquals("SMART", ExpertAutomationSettings.apply(sample, command("SMART", true, "FIXTURE", 10), "false", "").get("mode").getAsString());
        assertEquals("MANUAL", ExpertAutomationSettings.apply(sample, command("MANUAL", true, "FIXTURE", 10), "false", "").get("mode").getAsString());

        var pausedProject = json("{\"id\":\"p_paused\",\"status\":\"PAUSED\",\"sample\":false}");
        var pausedBefore = pausedProject.toString();
        var inactiveError = assertThrows(BusinessException.class, () -> ExpertAutomationSettings.apply(pausedProject, command("SMART", false, "FIXTURE", 10), "false", ""));
        assertEquals(409, inactiveError.getStatus());
        assertTrue(inactiveError.getMessage().contains("进行中"));
        assertEquals(pausedBefore, pausedProject.toString());
        pausedProject.add("expertAutomation", json("{\"mode\":\"SMART\",\"paused\":false,\"runMode\":\"FIXTURE\",\"maxRuns\":10}"));
        assertTrue(ExpertAutomationSettings.apply(pausedProject, command("SMART", true, "FIXTURE", 10), "false", "").get("paused").getAsBoolean());
        assertEquals("MANUAL", ExpertAutomationSettings.apply(pausedProject, command("MANUAL", false, "FIXTURE", 10), "false", "").get("mode").getAsString());

        var abandoned = json("{\"id\":\"p_abandoned\",\"status\":\"ABANDONED\"}");
        var abandonedBefore = abandoned.toString();
        assertEquals(409, assertThrows(BusinessException.class, () -> ExpertAutomationSettings.apply(abandoned, command("SMART", false, "FIXTURE", 10), "false", "")).getStatus());
        assertEquals(abandonedBefore, abandoned.toString());

        // 无 status 与 expertAutomation 的旧作按进行中手动处理；失败不写入，成功后只新增规范字段并保留旧数据。
        var legacy = json("{\"id\":\"p_legacy\",\"title\":\"旧作\",\"legacyData\":{\"keep\":true}}");
        var legacyBefore = legacy.toString();
        assertEquals(400, assertThrows(BusinessException.class, () -> ExpertAutomationSettings.apply(legacy,
                json("{\"projectId\":\"p_legacy\",\"mode\":\"SMART\",\"paused\":false,\"runMode\":\"FIXTURE\",\"maxRuns\":50}"), "false", "")).getStatus());
        assertEquals(legacyBefore, legacy.toString());
        assertFalse(legacy.has("expertAutomation"));
        var stored = ExpertAutomationSettings.apply(legacy, command("SMART", false, "FIXTURE", null), "false", "");
        assertEquals(10, stored.get("maxRuns").getAsInt());
        assertTrue(legacy.has("expertAutomation"));
        assertEquals(4, legacy.getAsJsonObject("expertAutomation").size());
        assertEquals("旧作", legacy.get("title").getAsString());
        assertTrue(legacy.getAsJsonObject("legacyData").get("keep").getAsBoolean());
    }
}
