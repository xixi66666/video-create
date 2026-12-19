package cn.creator.workbench.service;

import cn.creator.workbench.api.WorkspaceCommand;
import cn.creator.workbench.persistence.AgentRunMapper;
import cn.creator.workbench.persistence.AgentRunRecord;
import cn.creator.workbench.persistence.WorkspaceMapper;
import com.google.gson.*;
import org.junit.jupiter.api.*;
import org.junit.jupiter.api.io.TempDir;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.springframework.test.context.bean.override.mockito.MockitoBean;

import java.nio.file.Path;
import java.time.Instant;
import java.util.*;
import java.util.function.Consumer;

import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.ArgumentMatchers.*;
import static org.mockito.Mockito.*;

@SpringBootTest(properties={
        "spring.datasource.url=jdbc:h2:mem:expertautomationtest;MODE=MySQL;DB_CLOSE_DELAY=-1",
        "workbench.agent.dispatch-ms=3600000",
        "workbench.automation.poll-ms=3600000",
        "workbench.automation.initial-delay-ms=3600000"
})
class ExpertAutomationTest {
    @TempDir static Path files;

    @DynamicPropertySource static void properties(DynamicPropertyRegistry registry) {
        registry.add("workbench.files-dir", () -> files.toString());
    }

    @Autowired AgentRunService service;
    @Autowired WorkspaceService workspace;
    @Autowired AgentRunMapper mapper;
    @Autowired WorkspaceMapper workspaceMapper;
    @Autowired JdbcTemplate jdbc;
    @MockitoBean AgentRuntimeClient runtime;

    @BeforeEach
    void prepare() throws java.sql.SQLException {
        // 仅允许在本测试专用的内存库里重置工作区和运行记录。
        try (var connection = Objects.requireNonNull(jdbc.getDataSource()).getConnection()) {
            var url = connection.getMetaData().getURL();
            assertTrue(url != null && "jdbc:h2:mem:expertautomationtest".equals(url.split(";", 2)[0]),
                    "自动协作测试必须使用专用 H2 内存库");
        }
        workspace.load();
        var record = workspaceMapper.findWorkspace("local");
        var state = JsonParser.parseString(record.getPayload()).getAsJsonObject();
        state.add("projects", new JsonArray());
        state.addProperty("version", record.getRevision() + 1);
        assertEquals(1, workspaceMapper.updateWorkspace("local", state.toString(), record.getRevision()));
        jdbc.update("DELETE FROM agent_run_dispatch");
        jdbc.update("DELETE FROM agent_run");
        clearInvocations(runtime);
        when(runtime.post(anyString(), any())).thenReturn(new JsonObject());
        when(runtime.get(anyString())).thenThrow(new BusinessException(503, "隔离测试通道"));
    }

    private static JsonObject json(String text) {
        return JsonParser.parseString(text).getAsJsonObject();
    }

    private String createProject() {
        String projectId = "auto_" + UUID.randomUUID().toString().replace("-", "").substring(0, 12);
        var payload = new JsonObject();
        payload.addProperty("id", projectId);
        payload.addProperty("title", "自动调度隔离测试");
        workspace.execute(new WorkspaceCommand("CREATE_PROJECT", payload, workspace.load().get("version").getAsLong()));
        return projectId;
    }

    private static JsonObject findProject(JsonObject state, String projectId) {
        for (var raw : state.getAsJsonArray("projects")) {
            var project = raw.getAsJsonObject();
            if (projectId.equals(project.get("id").getAsString())) return project;
        }
        throw new AssertionError("作品不存在：" + projectId);
    }

    private void mutateProject(String projectId, Consumer<JsonObject> mutation) {
        var state = workspace.load();
        long version = state.get("version").getAsLong();
        mutation.accept(findProject(state, projectId));
        state.addProperty("version", version + 1);
        assertEquals(1, workspaceMapper.updateWorkspace("local", state.toString(), version));
    }

    private void configure(String projectId, String mode, boolean paused, String runMode, int maxRuns) {
        mutateProject(projectId, project -> {
            var config = new JsonObject();
            config.addProperty("mode", mode);
            config.addProperty("paused", paused);
            config.addProperty("runMode", runMode);
            config.addProperty("maxRuns", maxRuns);
            project.add("expertAutomation", config);
        });
    }

    private void markNode(String projectId, String nodeId, String status, String output) {
        mutateProject(projectId, project -> {
            var node = project.getAsJsonObject("nodes").getAsJsonObject(nodeId);
            node.addProperty("status", status);
            node.addProperty("draft", output);
            node.addProperty("output", output);
            node.addProperty("revision", 1);
        });
    }

    private List<AgentRunRecord> autoRuns(String projectId) {
        var runs = mapper.byProject(projectId);
        if (runs == null) return List.of();
        var result = new ArrayList<AgentRunRecord>();
        for (var run : runs) if (ExpertAutomationConfig.isAutoId(run.getId())) result.add(run);
        return result;
    }

    private AgentRunRecord autoRunFor(String projectId, String nodeId) {
        for (var run : autoRuns(projectId)) if (nodeId.equals(run.getNodeId())) return run;
        return null;
    }

    private JsonObject statusItem(JsonObject status, String nodeId) {
        for (var raw : status.getAsJsonArray("items")) {
            var item = raw.getAsJsonObject();
            if (nodeId.equals(item.get("nodeId").getAsString())) return item;
        }
        throw new AssertionError("状态缺少节点：" + nodeId);
    }

    private String createManualRun(String projectId, String nodeId, String mode) {
        String id = "run_manual_" + UUID.randomUUID().toString().replace("-", "").substring(0, 16);
        var request = new JsonObject();
        request.addProperty("id", id);
        request.addProperty("projectId", projectId);
        request.addProperty("nodeId", nodeId);
        request.addProperty("mode", mode);
        service.create(request);
        return id;
    }

    @Test
    void manualModeNeverAutoLaunchesAndRejectsReservedPrefix() {
        String projectId = createProject();
        service.automationTick();
        assertTrue(autoRuns(projectId).isEmpty());
        var status = service.automation(projectId);
        assertEquals(0, status.get("used").getAsInt());
        assertEquals(49, status.getAsJsonArray("items").size());
        for (var raw : status.getAsJsonArray("items")) {
            assertEquals("MANUAL", raw.getAsJsonObject().get("status").getAsString());
        }
        var n02 = statusItem(status, "N02");
        assertEquals("POSITIONING", n02.get("role").getAsString());
        assertEquals(JsonParser.parseString("[\"QUALITY\",\"PRODUCER\"]"), n02.get("consultationRoles"));
        assertFalse(n02.has("payload"));
        assertFalse(status.toString().contains("inputFingerprint"));

        var forged = new JsonObject();
        forged.addProperty("id", "run_auto_forged_12345678");
        forged.addProperty("projectId", projectId);
        forged.addProperty("nodeId", "N02");
        forged.addProperty("mode", "FIXTURE");
        var error = assertThrows(BusinessException.class, () -> service.create(forged));
        assertEquals(400, error.getStatus());
        assertNull(mapper.find(forged.get("id").getAsString()));

        assertDoesNotThrow(() -> createManualRun(projectId, "N02", "FIXTURE"));
        assertEquals(400, assertThrows(BusinessException.class, () -> service.automation(" ")).getStatus());
        assertEquals(404, assertThrows(BusinessException.class, () -> service.automation("missing_project")).getStatus());
    }

    @Test
    void smartFixtureLaunchesRootNodesOnceWithDefaultsAndSafeStatus() {
        String projectId = createProject();
        configure(projectId, "SMART", false, "FIXTURE", 10);
        service.automationTick();
        service.automationTick();
        var runs = autoRuns(projectId);
        assertEquals(2, runs.size());
        var nodeIds = new HashSet<String>();
        for (var run : runs) {
            assertTrue(run.getId().startsWith("run_auto_"));
            nodeIds.add(run.getNodeId());
            assertTrue(run.getState().equals("PENDING_SUBMISSION"));
        }
        assertEquals(Set.of("N02", "N08"), nodeIds);
        var n02Run = autoRunFor(projectId, "N02");
        assertNotNull(n02Run);
        var payload = json(n02Run.getPayload());
        assertEquals("FIXTURE", payload.get("mode").getAsString());
        assertEquals(JsonParser.parseString("[\"QUALITY\",\"PRODUCER\"]"), payload.get("consultationRoles"));
        assertTrue(payload.get("consultationRoles").getAsJsonArray().size() == 2);
        assertEquals("POSITIONING", payload.getAsJsonObject("node").get("agentRole").getAsString());

        var status = service.automation(projectId);
        assertEquals(Set.of("used", "items"), status.keySet());
        assertEquals(2, status.get("used").getAsInt());
        var n02 = statusItem(status, "N02");
        assertEquals("QUEUED", n02.get("status").getAsString());
        assertEquals(n02Run.getId(), n02.get("runId").getAsString());
        assertEquals(Set.of("nodeId", "role", "consultationRoles", "status", "runId"), n02.keySet());
        assertEquals("QUEUED", statusItem(status, "N08").get("status").getAsString());
        var n03 = statusItem(status, "N03");
        assertEquals("BLOCKED", n03.get("status").getAsString());
        assertTrue(n03.has("reason"));
        String serialized = status.toString();
        assertFalse(serialized.contains("payload"));
        assertFalse(serialized.contains("input"));
        assertFalse(serialized.contains("models"));
    }

    @Test
    void plannerDeduplicatesConsultantsAgainstWorkflowEffectiveRole() {
        var catalog = json("""
                {"agents":[{"id":"A"},{"id":"B"},{"id":"C"},{"id":"D"}]}
                """);
        var node = json("""
                {"id":"N99","agentRole":"A","reviewPolicy":{"risk":"HIGH","consultants":[
                 {"role":"B","reason":"r"},{"role":"B","reason":"r"},{"role":"A","reason":"r"},
                 {"role":"MISSING","reason":"r"},{"role":"C","reason":"r"},{"role":"D","reason":"r"}]}}
                """);
        assertEquals(JsonParser.parseString("[\"B\",\"C\"]"), ExpertAutomationPlanner.consultants(catalog, node, "A"));
        var standard = node.deepCopy();
        standard.getAsJsonObject("reviewPolicy").addProperty("risk", "STANDARD");
        assertEquals(JsonParser.parseString("[\"B\"]"), ExpertAutomationPlanner.consultants(catalog, standard, "A"));
        assertEquals(JsonParser.parseString("[\"A\",\"C\"]"), ExpertAutomationPlanner.consultants(catalog, node, "B"));
    }

    @Test
    void pausedBlocksLaunchAndPendingDispatchUntilResumed() {
        String projectId = createProject();
        configure(projectId, "SMART", false, "FIXTURE", 10);
        service.automationTick();
        assertEquals(2, autoRuns(projectId).size());
        configure(projectId, "SMART", true, "FIXTURE", 10);
        service.automationTick();
        assertEquals(2, autoRuns(projectId).size());
        var status = service.automation(projectId);
        assertEquals(2, status.get("used").getAsInt());
        assertEquals("PAUSED", statusItem(status, "N02").get("status").getAsString());
        service.dispatch();
        verify(runtime, never()).post(anyString(), any());
        for (var run : autoRuns(projectId)) assertEquals("PENDING_SUBMISSION", mapper.find(run.getId()).getState());

        configure(projectId, "SMART", false, "FIXTURE", 10);
        service.dispatch();
        verify(runtime, times(2)).post(eq("/runs"), any());
        for (var run : autoRuns(projectId)) assertEquals("SUBMITTED", mapper.find(run.getId()).getState());
        var running = service.automation(projectId);
        assertEquals("RUNNING", statusItem(running, "N02").get("status").getAsString());
        assertTrue(statusItem(running, "N02").has("reason"));
    }

    @Test
    void changedInputAndModeExpirePendingRunsBeforeDispatch() {
        String projectId = createProject();
        configure(projectId, "SMART", false, "FIXTURE", 10);
        service.automationTick();
        var runs = autoRuns(projectId);
        assertEquals(2, runs.size());
        var update = new JsonObject();
        update.addProperty("projectId", projectId);
        update.addProperty("title", "改写后的提案名称");
        workspace.execute(new WorkspaceCommand("UPDATE_PROJECT", update, workspace.load().get("version").getAsLong()));
        service.dispatch();
        verify(runtime, never()).post(anyString(), any());
        for (var run : runs) assertEquals("CANCELLED", mapper.find(run.getId()).getState());
        var status = service.automation(projectId);
        assertEquals("STALE", statusItem(status, "N02").get("status").getAsString());
        assertTrue(statusItem(status, "N02").get("reason").getAsString().contains("过期"));
        assertEquals("STALE", statusItem(status, "N08").get("status").getAsString());
        service.automationTick();
        assertEquals(2, autoRuns(projectId).size());

        String modeProject = createProject();
        configure(modeProject, "SMART", false, "FIXTURE", 10);
        service.automationTick();
        assertEquals(2, autoRuns(modeProject).size());
        configure(modeProject, "SMART", false, "LIVE", 10);
        var liveStatus = service.automation(modeProject);
        assertEquals("STALE", statusItem(liveStatus, "N02").get("status").getAsString());
        assertTrue(statusItem(liveStatus, "N02").get("reason").getAsString().contains("模式"));
        service.dispatch();
        for (var run : autoRuns(modeProject)) assertEquals("CANCELLED", mapper.find(run.getId()).getState());
        verify(runtime, never()).post(anyString(), any());
    }

    @Test
    void failedSubmissionAndRuntimeFailureNeverAutoRetry() {
        String projectId = createProject();
        configure(projectId, "SMART", false, "FIXTURE", 10);
        service.automationTick();
        var runs = autoRuns(projectId);
        assertEquals(2, runs.size());
        when(runtime.post(eq("/runs"), any())).thenThrow(new BusinessException(400, "隔离永久失败"));
        service.dispatch();
        for (var run : runs) {
            assertEquals("SUBMISSION_FAILED", mapper.find(run.getId()).getState());
            assertEquals(1, mapper.find(run.getId()).getDispatchAttempts());
        }
        var status = service.automation(projectId);
        var n02 = statusItem(status, "N02");
        assertEquals("FAILED", n02.get("status").getAsString());
        assertTrue(n02.get("reason").getAsString().contains("隔离永久失败"));
        service.automationTick();
        assertEquals(2, autoRuns(projectId).size());
        var update = new JsonObject();
        update.addProperty("projectId", projectId);
        update.addProperty("title", "失败后修改输入也不自动重跑");
        workspace.execute(new WorkspaceCommand("UPDATE_PROJECT", update, workspace.load().get("version").getAsLong()));
        service.automationTick();
        assertEquals(2, autoRuns(projectId).size());
        clearInvocations(runtime);
        service.dispatch();
        verify(runtime, never()).post(anyString(), any());

        String runtimeProject = createProject();
        configure(runtimeProject, "SMART", false, "FIXTURE", 10);
        service.automationTick();
        when(runtime.post(eq("/runs"), any())).thenReturn(new JsonObject());
        service.dispatch();
        assertTrue(autoRuns(runtimeProject).stream().allMatch(run -> "SUBMITTED".equals(mapper.find(run.getId()).getState())));
        var failedRun = autoRunFor(runtimeProject, "N02");
        assertNotNull(failedRun);
        doReturn(json("{\"status\":\"FAILED\",\"error\":\"隔离执行失败\"}")).when(runtime).get("/runs/" + failedRun.getId());
        var failedStatus = service.automation(runtimeProject);
        var failedItem = statusItem(failedStatus, "N02");
        assertEquals("FAILED", failedItem.get("status").getAsString());
        assertTrue(failedItem.get("reason").getAsString().contains("隔离执行失败"));
        service.automationTick();
        assertEquals(2, autoRuns(runtimeProject).size());
    }

    @Test
    void projectConcurrencyIncludesManualRunsAndWaitingAcceptanceFreesSlots() {
        String projectId = createProject();
        markNode(projectId, "N02", "COMPLETED", "已完成前置");
        markNode(projectId, "N03", "COMPLETED", "已完成前置");
        markNode(projectId, "N04", "COMPLETED", "已完成前置");
        configure(projectId, "SMART", false, "FIXTURE", 10);
        String manualRun = createManualRun(projectId, "N05", "FIXTURE");
        service.automationTick();
        var runs = autoRuns(projectId);
        assertEquals(1, runs.size());
        assertEquals("N06", runs.getFirst().getNodeId());
        assertNull(autoRunFor(projectId, "N05"));
        assertNull(autoRunFor(projectId, "N08"));
        var status = service.automation(projectId);
        assertEquals(1, status.get("used").getAsInt());
        assertEquals("QUEUED", statusItem(status, "N05").get("status").getAsString());
        assertEquals(manualRun, statusItem(status, "N05").get("runId").getAsString());
        assertEquals("QUEUED", statusItem(status, "N06").get("status").getAsString());
        assertEquals("READY", statusItem(status, "N08").get("status").getAsString());

        service.dispatch();
        assertEquals("SUBMITTED", mapper.find(manualRun).getState());
        assertEquals("SUBMITTED", mapper.find(runs.getFirst().getId()).getState());
        doReturn(json("{\"status\":\"WAITING_ACCEPTANCE\"}")).when(runtime).get("/runs/" + manualRun);
        doReturn(json("{\"status\":\"WAITING_ACCEPTANCE\"}")).when(runtime).get("/runs/" + runs.getFirst().getId());
        var waitingStatus = service.automation(projectId);
        assertEquals("WAITING_ACCEPTANCE", statusItem(waitingStatus, "N05").get("status").getAsString());
        assertEquals("WAITING_ACCEPTANCE", statusItem(waitingStatus, "N06").get("status").getAsString());
        service.automationTick();
        var after = autoRuns(projectId);
        assertEquals(2, after.size());
        assertNotNull(autoRunFor(projectId, "N08"));
        assertEquals("QUEUED", statusItem(service.automation(projectId), "N08").get("status").getAsString());
        assertEquals(2, service.automation(projectId).get("used").getAsInt());
    }

    @Test
    void liveModeFailsClosedWithReasonAndNeverDispatchesPendingWithoutSwitch() {
        String projectId = createProject();
        configure(projectId, "SMART", false, "LIVE", 10);
        service.automationTick();
        assertTrue(autoRuns(projectId).isEmpty());
        var status = service.automation(projectId);
        var n02 = statusItem(status, "N02");
        assertEquals("BLOCKED", n02.get("status").getAsString());
        assertTrue(n02.get("reason").getAsString().contains("CREATOR_ENABLE_LIVE_MODELS"));
        verify(runtime, never()).post(anyString(), any());

        String pendingProject = createProject();
        configure(pendingProject, "SMART", false, "LIVE", 10);
        var record = new AgentRunRecord();
        record.setId("run_auto_live_pending_123456");
        record.setProjectId(pendingProject);
        record.setNodeId("N02");
        record.setPayload("{\"mode\":\"LIVE\",\"consultationRoles\":[]}");
        record.setInputFingerprint("0".repeat(64));
        record.setState("PENDING_SUBMISSION");
        record.setCreatedAt(Instant.now().toString());
        mapper.insert(record);
        service.dispatch();
        verify(runtime, never()).post(anyString(), any());
        assertEquals("PENDING_SUBMISSION", mapper.find(record.getId()).getState());
    }

    @Test
    void malformedPersistedConfigFallsBackToManualWithoutExecution() {
        String projectId = createProject();
        List<String> malformed = List.of(
                "{\"mode\":\"SMART\",\"runMode\":\"FIXTURE\",\"maxRuns\":10}",
                "{\"mode\":\"SMART\",\"paused\":\"false\",\"runMode\":\"FIXTURE\",\"maxRuns\":10}",
                "{\"mode\":\"AUTO\",\"paused\":false,\"runMode\":\"FIXTURE\",\"maxRuns\":10}",
                "{\"mode\":\"SMART\",\"paused\":false,\"runMode\":\"AUTO\",\"maxRuns\":10}",
                "{\"mode\":\"SMART\",\"paused\":false,\"runMode\":\"FIXTURE\",\"maxRuns\":99}",
                "{\"mode\":\"SMART\",\"paused\":false,\"runMode\":\"FIXTURE\",\"maxRuns\":0}",
                "{\"mode\":\"SMART\",\"paused\":false,\"runMode\":\"FIXTURE\",\"maxRuns\":\"10\"}",
                "{\"mode\":\"SMART\",\"paused\":false,\"runMode\":\"FIXTURE\",\"maxRuns\":2.5}",
                "{\"mode\":\"SMART\",\"paused\":false,\"runMode\":\"FIXTURE\"}",
                "{\"mode\":\"SMART\",\"paused\":false,\"runMode\":\"FIXTURE\",\"maxRuns\":10,\"extra\":true}"
        );
        for (String raw : malformed) {
            mutateProject(projectId, project -> project.add("expertAutomation", JsonParser.parseString(raw)));
            var config = ExpertAutomationConfig.read(findProject(workspace.load(), projectId));
            assertTrue(config.malformed, raw);
            assertFalse(config.smart(), raw);
            assertEquals(1, config.maxRuns, raw);
            service.automationTick();
            assertTrue(autoRuns(projectId).isEmpty(), raw);
            var status = service.automation(projectId);
            var item = statusItem(status, "N02");
            assertEquals("MANUAL", item.get("status").getAsString(), raw);
            assertTrue(item.get("reason").getAsString().contains("无效"), raw);
        }
        mutateProject(projectId, project -> project.remove("expertAutomation"));
        service.automationTick();
        assertTrue(autoRuns(projectId).isEmpty());
        var old = service.automation(projectId);
        assertEquals("MANUAL", statusItem(old, "N02").get("status").getAsString());
        assertFalse(statusItem(old, "N02").get("reason").getAsString().contains("无效"));
    }

    @Test
    void autoIdsAndRunDedupAreScopedByMode() {
        String fixtureId = ExpertAutomationPlanner.autoId("p", "N02", "FIXTURE", "fp");
        String liveId = ExpertAutomationPlanner.autoId("p", "N02", "LIVE", "fp");
        assertNotEquals(fixtureId, liveId);
        assertNotEquals(fixtureId, ExpertAutomationPlanner.autoId("p", "N02", "FIXTURE", "other"));
        assertEquals(fixtureId, ExpertAutomationPlanner.autoId("p", "N02", "FIXTURE", "fp"));
        var fixture = new AgentRunRecord();
        fixture.setId(fixtureId);
        fixture.setNodeId("N02");
        fixture.setPayload("{\"mode\":\"FIXTURE\"}");
        var live = new AgentRunRecord();
        live.setId(liveId);
        live.setNodeId("N02");
        live.setPayload("{\"mode\":\"LIVE\"}");
        assertFalse(ExpertAutomationPlanner.hasConflictingRun(List.of(fixture), "N02", "LIVE"));
        assertTrue(ExpertAutomationPlanner.hasConflictingRun(List.of(fixture), "N02", "FIXTURE"));
        assertFalse(ExpertAutomationPlanner.hasConflictingRun(List.of(live), "N02", "FIXTURE"));
        assertTrue(ExpertAutomationPlanner.hasConflictingRun(List.of(live), "N02", "LIVE"));
        var manualFixture = new AgentRunRecord();
        manualFixture.setId("run_manual_fixture_123");
        manualFixture.setNodeId("N02");
        manualFixture.setPayload("{\"mode\":\"FIXTURE\"}");
        assertTrue(ExpertAutomationPlanner.hasConflictingRun(List.of(manualFixture), "N02", "FIXTURE"));
        assertFalse(ExpertAutomationPlanner.hasConflictingRun(List.of(manualFixture), "N02", "LIVE"));
        manualFixture.setDeletedAt("2026-01-01T00:00:00Z");
        assertFalse(ExpertAutomationPlanner.hasConflictingRun(List.of(manualFixture), "N02", "FIXTURE"));
        var hiddenFixture = new AgentRunRecord();
        hiddenFixture.setId("run_auto_deleted_fixture_123");
        hiddenFixture.setNodeId("N02");
        hiddenFixture.setPayload("{\"mode\":\"FIXTURE\"}");
        hiddenFixture.setDeletedAt("2026-01-01T00:00:00Z");
        assertTrue(ExpertAutomationPlanner.hasConflictingRun(List.of(hiddenFixture), "N02", "FIXTURE"));
        assertFalse(ExpertAutomationPlanner.hasConflictingRun(List.of(hiddenFixture), "N02", "LIVE"));

        String projectId = createProject();
        configure(projectId, "SMART", false, "LIVE", 10);
        var record = new AgentRunRecord();
        record.setId("run_auto_fixture_only_123456");
        record.setProjectId(projectId);
        record.setNodeId("N02");
        record.setPayload("{\"mode\":\"FIXTURE\"}");
        record.setInputFingerprint("0".repeat(64));
        record.setState("PENDING_SUBMISSION");
        record.setCreatedAt(Instant.now().toString());
        mapper.insert(record);
        var status = service.automation(projectId);
        var item = statusItem(status, "N02");
        assertEquals("STALE", item.get("status").getAsString());
        assertTrue(item.get("reason").getAsString().contains("模式"));
        assertNotEquals("QUEUED", item.get("status").getAsString());
    }

    @Test
    void usedCountsHistoryIncludingDeletedBeyondListLimit() {
        String projectId = createProject();
        for (int i = 0; i < 205; i++) {
            var record = new AgentRunRecord();
            record.setId("run_auto_history_" + String.format("%03d", i));
            record.setProjectId(projectId);
            record.setNodeId("N02");
            record.setPayload("{}");
            record.setInputFingerprint("0".repeat(64));
            record.setState("ADOPTED");
            record.setCreatedAt("2020-01-01T00:00:00Z");
            mapper.insert(record);
            if (i % 2 == 0) mapper.visibility(record.getId(), "2026-01-01T00:00:00Z");
        }
        assertTrue(mapper.list().size() <= 200);
        var status = service.automation(projectId);
        assertEquals(205, status.get("used").getAsInt());
        assertEquals("MANUAL", statusItem(status, "N02").get("status").getAsString());
    }

    @Test
    void maxRunsLimitCountsHistoryAndSkipsExistingOrSampleNodes() {
        String projectId = createProject();
        configure(projectId, "SMART", false, "FIXTURE", 1);
        service.automationTick();
        assertEquals(1, autoRuns(projectId).size());
        assertEquals("N02", autoRuns(projectId).getFirst().getNodeId());
        var status = service.automation(projectId);
        assertEquals(1, status.get("used").getAsInt());
        assertEquals("QUEUED", statusItem(status, "N02").get("status").getAsString());
        var n08 = statusItem(status, "N08");
        assertEquals("BLOCKED", n08.get("status").getAsString());
        assertTrue(n08.get("reason").getAsString().contains("上限"));

        String draftProject = createProject();
        configure(draftProject, "SMART", false, "FIXTURE", 10);
        var save = new JsonObject();
        save.addProperty("projectId", draftProject);
        save.addProperty("nodeId", "N02");
        save.addProperty("text", "人工草稿");
        save.addProperty("complete", false);
        workspace.execute(new WorkspaceCommand("SAVE_NODE", save, workspace.load().get("version").getAsLong()));
        markNode(draftProject, "N08", "COMPLETED", "已完成");
        service.automationTick();
        assertNull(autoRunFor(draftProject, "N02"));
        assertNull(autoRunFor(draftProject, "N08"));
        var draftStatus = service.automation(draftProject);
        assertEquals("BLOCKED", statusItem(draftStatus, "N02").get("status").getAsString());
        assertEquals("DONE", statusItem(draftStatus, "N08").get("status").getAsString());

        String sampleProject = createProject();
        mutateProject(sampleProject, project -> project.addProperty("sample", true));
        configure(sampleProject, "SMART", false, "FIXTURE", 10);
        service.automationTick();
        assertTrue(autoRuns(sampleProject).isEmpty());
        assertEquals("BLOCKED", statusItem(service.automation(sampleProject), "N02").get("status").getAsString());
    }
}
