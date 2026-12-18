package cn.creator.workbench.service;

import cn.creator.workbench.api.WorkspaceCommand;
import cn.creator.workbench.persistence.AgentRunMapper;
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
import java.util.UUID;

import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.*;

@SpringBootTest(properties = {"spring.datasource.url=jdbc:h2:mem:n23adoptiontest;MODE=MySQL;DB_CLOSE_DELAY=-1"})
class N23AdoptionTest {
    private static final Gson PRETTY = new GsonBuilder().setPrettyPrinting().create();
    private static final String N22_DIALOGUE = """
            {"segments":[{"id":"S01","action":"甲转身。","dialogue":[{"speaker":"甲","text":"你好。"},{"speaker":"乙","text":"再见。"}],"transition":"切黑"}],
             "claims":[],"sourceRefs":["隔离测试原创"],"estimatedDurationMs":3000}
            """;
    private static final String N22_NO_DIALOGUE = """
            {"segments":[{"id":"S01","action":"风雨拂过空院。","dialogue":[],"transition":"切黑"}],
             "noDialogueReason":"全片无对白，以环境动态叙事。","claims":[],"sourceRefs":["隔离测试原创"],"estimatedDurationMs":2000}
            """;

    @TempDir static Path files;

    @DynamicPropertySource static void properties(DynamicPropertyRegistry registry) {
        registry.add("workbench.files-dir", () -> files.toString());
    }

    @Autowired AgentRunService service;
    @Autowired WorkspaceService workspace;
    @Autowired AgentRunMapper runMapper;
    @Autowired WorkspaceMapper workspaceMapper;
    @Autowired JdbcTemplate jdbc;
    @MockitoBean AgentRuntimeClient runtime;

    @BeforeEach
    void prepare() {
        when(runtime.post(anyString(), any())).thenReturn(new JsonObject());
        when(runtime.get(anyString())).thenThrow(new BusinessException(503, "隔离测试通道"));
    }

    private static JsonObject json(String text) {
        return JsonParser.parseString(text).getAsJsonObject();
    }

    private static JsonArray strings(String... values) {
        var result = new JsonArray();
        for (String value : values) result.add(value);
        return result;
    }

    private static JsonObject characterNeed(String speaker, String evidence, String trait) {
        var item = new JsonObject();
        item.addProperty("speaker", speaker);
        item.addProperty("ageGroup", "");
        item.add("voiceTraits", trait.isEmpty() ? new JsonArray() : strings(trait));
        item.addProperty("faceShape", "");
        item.addProperty("appearance", "");
        item.addProperty("evidence", evidence);
        item.add("uncertainties", new JsonArray());
        return item;
    }

    private static JsonObject dialogueFields() {
        var fields = new JsonObject();
        fields.addProperty("spokenScript", "第1集：隔离测试\n甲：你好。\n乙：再见。");
        fields.add("pronunciationGuide", new JsonArray());
        fields.addProperty("timingEstimate", 4);
        fields.add("previewRefs", new JsonArray());
        var needs = new JsonArray();
        needs.add(characterNeed("甲", "你好", "清亮"));
        needs.add(characterNeed("乙", "再见", ""));
        fields.add("characterNeeds", needs);
        return fields;
    }

    private static JsonObject candidateJson(JsonObject fields, String body, boolean fixture) {
        var candidate = new JsonObject();
        candidate.add("fields", fields.deepCopy());
        candidate.addProperty("body", body);
        candidate.add("sources", new JsonArray());
        candidate.add("uncertainties", strings(fixture ? "FIXTURE测试模型模拟数据。" : "测试待核对事项。"));
        candidate.addProperty("fixture", fixture);
        candidate.addProperty("executionMode", "GENERATE_TEXT");
        candidate.addProperty("version", 2);
        candidate.addProperty("sha256", "a".repeat(64));
        candidate.addProperty("artifactType", "READTHROUGH");
        return candidate;
    }

    private static JsonObject review(String runId, boolean acknowledged, Boolean fixtureReplaced) {
        var review = new JsonObject();
        review.addProperty("runId", runId);
        review.addProperty("acknowledged", acknowledged);
        if (fixtureReplaced != null) review.addProperty("fixtureReplaced", fixtureReplaced);
        return review;
    }

    private String createProject(String prefix) {
        String projectId = prefix + "_" + UUID.randomUUID().toString().replace("-", "").substring(0, 10);
        var payload = new JsonObject();
        payload.addProperty("id", projectId);
        payload.addProperty("title", "N23采纳测试 " + projectId);
        workspace.execute(new WorkspaceCommand("CREATE_PROJECT", payload, workspace.load().get("version").getAsLong()));
        return projectId;
    }

    private void markCompleted(String projectId, String nodeId, String text) {
        var state = workspace.load();
        long version = state.get("version").getAsLong();
        var project = findProject(state, projectId);
        var node = project.getAsJsonObject("nodes").getAsJsonObject(nodeId);
        node.addProperty("status", "COMPLETED");
        node.addProperty("draft", text);
        node.addProperty("output", text);
        node.addProperty("revision", 1);
        state.addProperty("version", version + 1);
        assertEquals(1, workspaceMapper.updateWorkspace("local", state.toString(), version));
    }

    private String prepareN23Project(String n22Output) {
        String projectId = createProject("p_n23");
        markCompleted(projectId, "N20", "{}");
        markCompleted(projectId, "N21", "{}");
        markCompleted(projectId, "N22", n22Output);
        return projectId;
    }

    private static JsonObject findProject(JsonObject state, String projectId) {
        for (var raw : state.getAsJsonArray("projects")) {
            var project = raw.getAsJsonObject();
            if (projectId.equals(project.get("id").getAsString())) return project;
        }
        throw new AssertionError("作品不存在：" + projectId);
    }

    private JsonObject project(String projectId) {
        return findProject(workspace.load(), projectId);
    }

    private JsonObject node(String projectId, String nodeId) {
        return project(projectId).getAsJsonObject("nodes").getAsJsonObject(nodeId);
    }

    private String createRun(String projectId, String nodeId, String mode) {
        String runId = "run_" + UUID.randomUUID().toString().replace("-", "").substring(0, 20);
        var request = new JsonObject();
        request.addProperty("id", runId);
        request.addProperty("projectId", projectId);
        request.addProperty("nodeId", nodeId);
        request.addProperty("mode", "FIXTURE");
        service.create(request);
        if ("LIVE".equals(mode)) {
            var record = runMapper.find(runId);
            var payload = JsonParser.parseString(record.getPayload()).getAsJsonObject();
            payload.addProperty("mode", "LIVE");
            jdbc.update("UPDATE agent_run SET payload=? WHERE id=?", payload.toString(), runId);
        }
        runMapper.state(runId, "SUBMITTED");
        return runId;
    }

    private void adopt(String runId, JsonObject candidate) {
        var remote = new JsonObject();
        remote.addProperty("status", "WAITING_ACCEPTANCE");
        var artifact = new JsonObject();
        artifact.addProperty("kind", "CANDIDATE");
        artifact.add("content", candidate);
        var artifacts = new JsonArray();
        artifacts.add(artifact);
        remote.add("artifacts", artifacts);
        doReturn(remote).when(runtime).get("/runs/" + runId);
        var decision = new JsonObject();
        decision.addProperty("decision", "ACCEPT");
        service.decide(runId, decision);
    }

    private void saveNode(String projectId, String nodeId, String text, boolean complete,
                          JsonObject agentReview, boolean scriptReviewed) {
        var payload = new JsonObject();
        payload.addProperty("projectId", projectId);
        payload.addProperty("nodeId", nodeId);
        payload.addProperty("text", text);
        payload.addProperty("complete", complete);
        if (agentReview != null) payload.add("agentReview", agentReview);
        if (scriptReviewed) payload.addProperty("scriptReviewed", true);
        workspace.execute(new WorkspaceCommand("SAVE_NODE", payload, workspace.load().get("version").getAsLong()));
    }

    @Test
    void n23AdoptionSavesPureFieldsJsonAndPassesProductionScriptWithHumanReview() {
        String projectId = prepareN23Project(N22_DIALOGUE);
        var fields = dialogueFields();
        String body = "专家正文：只用于历史运行，不应拼接进 N23 草稿。";
        var candidate = candidateJson(fields, body, false);
        var original = candidate.deepCopy();
        String runId = createRun(projectId, "N23", "LIVE");
        adopt(runId, candidate);

        var node = node(projectId, "N23");
        String draft = node.get("draft").getAsString();
        assertEquals("DRAFT", node.get("status").getAsString());
        assertEquals("", node.get("output").getAsString());
        assertEquals(PRETTY.toJson(fields), draft);
        assertTrue(draft.stripLeading().startsWith("{"));
        assertFalse(draft.contains(body));
        assertEquals(fields.getAsJsonArray("characterNeeds"),
                JsonParser.parseString(draft).getAsJsonObject().getAsJsonArray("characterNeeds"));

        var source = node.getAsJsonObject("agentDraftReview");
        assertEquals(runId, source.get("runId").getAsString());
        assertFalse(source.get("fixture").getAsBoolean());
        assertEquals(body, source.get("candidateBody").getAsString());
        assertEquals(candidate.get("uncertainties"), source.get("uncertainties"));
        assertEquals(2, source.get("candidateVersion").getAsInt());
        assertEquals(candidate.get("sha256"), source.get("candidateHash"));
        assertFalse(source.has("fixtureBody"));
        assertEquals(original, candidate);

        assertDoesNotThrow(() -> ProductionScript.validate(project(projectId), "N23", draft));
        var missingReview = assertThrows(BusinessException.class,
                () -> saveNode(projectId, "N23", draft, true, null, true));
        assertEquals(409, missingReview.getStatus());
        assertEquals("DRAFT", node(projectId, "N23").get("status").getAsString());

        assertDoesNotThrow(() -> saveNode(projectId, "N23", draft, true,
                review(runId, true, null), true));
        var completed = node(projectId, "N23");
        assertEquals("COMPLETED", completed.get("status").getAsString());
        assertEquals(draft, completed.get("output").getAsString());
        assertTrue(completed.getAsJsonObject("agentDraftReview").get("reviewedByHuman").getAsBoolean());
    }

    @Test
    void n23FixtureAdoptionKeepsFixtureBodyCheckAndAllowsHumanReplacement() {
        String projectId = prepareN23Project(N22_DIALOGUE);
        var fields = dialogueFields();
        String body = "【测试模型产物，不可直接发布】\nN23 测试正文\n仅验证链路。";
        var candidate = candidateJson(fields, body, true);
        String runId = createRun(projectId, "N23", "FIXTURE");
        adopt(runId, candidate);

        var node = node(projectId, "N23");
        String draft = node.get("draft").getAsString();
        assertEquals(PRETTY.toJson(fields), draft);
        assertFalse(draft.contains(body));
        var source = node.getAsJsonObject("agentDraftReview");
        assertTrue(source.get("fixture").getAsBoolean());
        assertEquals(draft, source.get("fixtureBody").getAsString());
        assertEquals(body, source.get("candidateBody").getAsString());
        assertEquals(candidate.get("uncertainties"), source.get("uncertainties"));

        var notReplaced = assertThrows(BusinessException.class,
                () -> saveNode(projectId, "N23", draft, true, review(runId, true, false), true));
        assertEquals(409, notReplaced.getStatus());
        var unchanged = assertThrows(BusinessException.class,
                () -> saveNode(projectId, "N23", draft, true, review(runId, true, true), true));
        assertEquals(409, unchanged.getStatus());
        assertTrue(unchanged.getMessage().contains("测试产物") || unchanged.getMessage().contains("替换"));
        assertEquals("DRAFT", node(projectId, "N23").get("status").getAsString());

        var replacementFields = dialogueFields();
        replacementFields.addProperty("spokenScript", "第1集：人工替换\n甲：这是人工核对后的台词。\n乙：已替换测试内容。");
        replacementFields.getAsJsonArray("characterNeeds").get(0).getAsJsonObject().addProperty("evidence", "这是人工核对后的台词");
        replacementFields.getAsJsonArray("characterNeeds").get(1).getAsJsonObject().addProperty("evidence", "已替换测试内容");
        String replacement = PRETTY.toJson(replacementFields);
        assertFalse(replacement.contains(draft));
        saveNode(projectId, "N23", replacement, false, null, false);
        assertDoesNotThrow(() -> saveNode(projectId, "N23", replacement, true,
                review(runId, true, true), true));
        var completed = node(projectId, "N23");
        assertEquals("COMPLETED", completed.get("status").getAsString());
        assertEquals(replacement, completed.get("output").getAsString());
        assertDoesNotThrow(() -> ProductionScript.validate(project(projectId), "N23", replacement));
    }

    @Test
    void n23NoDialogueAdoptionPreservesNoDialogueReasonRequiredBySpokenLines() {
        String projectId = prepareN23Project(N22_NO_DIALOGUE);
        var fields = new JsonObject();
        fields.addProperty("spokenScript", "");
        fields.addProperty("noDialogueReason", "全片无对白，以环境动态叙事。");
        fields.add("pronunciationGuide", new JsonArray());
        fields.addProperty("timingEstimate", 3);
        fields.add("previewRefs", new JsonArray());
        fields.add("characterNeeds", new JsonArray());
        String runId = createRun(projectId, "N23", "LIVE");
        adopt(runId, candidateJson(fields, "无对白专家正文", false));

        var node = node(projectId, "N23");
        String draft = node.get("draft").getAsString();
        assertEquals(PRETTY.toJson(fields), draft);
        var parsed = JsonParser.parseString(draft).getAsJsonObject();
        assertEquals("全片无对白，以环境动态叙事。", parsed.get("noDialogueReason").getAsString());
        assertDoesNotThrow(() -> ProductionScript.validate(project(projectId), "N23", draft));

        var missingReason = fields.deepCopy();
        missingReason.remove("noDialogueReason");
        var error = assertThrows(BusinessException.class,
                () -> ProductionScript.validate(project(projectId), "N23", PRETTY.toJson(missingReason)));
        assertEquals(400, error.getStatus());
        assertTrue(error.getMessage().contains("noDialogueReason"));

        assertDoesNotThrow(() -> saveNode(projectId, "N23", draft, true,
                review(runId, true, null), true));
        assertEquals("COMPLETED", node(projectId, "N23").get("status").getAsString());
    }

    @Test
    void nonN23NodesKeepLegacyBodyPlusCandidateDraft() {
        String projectId = createProject("p_legacy");
        var fields = new JsonObject();
        fields.addProperty("idea", "旧节点字段");
        var candidate = new JsonObject();
        candidate.add("fields", fields);
        candidate.addProperty("body", "旧节点正文，不可发布");
        candidate.add("uncertainties", new JsonArray());
        String runId = createRun(projectId, "N08", "FIXTURE");
        adopt(runId, candidate);
        var node = node(projectId, "N08");
        String expected = "旧节点正文，不可发布\n\n" + PRETTY.toJson(candidate);
        assertEquals(expected, node.get("draft").getAsString());
        var source = node.getAsJsonObject("agentDraftReview");
        assertTrue(source.get("fixture").getAsBoolean());
        assertEquals("旧节点正文，不可发布", source.get("fixtureBody").getAsString());
        assertFalse(source.has("candidateBody"));

        String n22Project = createProject("p_n22_legacy");
        markCompleted(n22Project, "N20", "{}");
        markCompleted(n22Project, "N21", "{}");
        var n22Fields = json("""
                {"segments":[{"id":"S01","action":"甲转身。","dialogue":[{"speaker":"甲","text":"你好。"}],"transition":"切黑"}],
                 "claims":[],"sourceRefs":["隔离测试原创"],"estimatedDurationMs":3000}
                """);
        var n22Candidate = new JsonObject();
        n22Candidate.add("fields", n22Fields);
        n22Candidate.addProperty("body", "旧N22正文");
        n22Candidate.add("uncertainties", new JsonArray());
        String n22Run = createRun(n22Project, "N22", "FIXTURE");
        adopt(n22Run, n22Candidate);
        var n22Node = node(n22Project, "N22");
        assertEquals("旧N22正文\n\n" + PRETTY.toJson(n22Candidate), n22Node.get("draft").getAsString());
        assertEquals("旧N22正文", n22Node.getAsJsonObject("agentDraftReview").get("fixtureBody").getAsString());
        assertFalse(n22Node.getAsJsonObject("agentDraftReview").has("candidateBody"));
    }

    @Test
    void n23HistoricalCandidateWithoutObjectFieldsFallsBackToEnvelopeDraft() {
        String projectId = prepareN23Project(N22_DIALOGUE);
        var candidate = new JsonObject();
        candidate.addProperty("fields", "旧候选字段不是对象");
        candidate.addProperty("body", "旧N23候选正文");
        candidate.add("uncertainties", new JsonArray());
        String runId = createRun(projectId, "N23", "FIXTURE");
        adopt(runId, candidate);
        var node = node(projectId, "N23");
        assertEquals("旧N23候选正文\n\n" + PRETTY.toJson(candidate), node.get("draft").getAsString());
        var source = node.getAsJsonObject("agentDraftReview");
        assertTrue(source.get("fixture").getAsBoolean());
        assertEquals("旧N23候选正文", source.get("fixtureBody").getAsString());
        assertFalse(source.has("candidateBody"));
    }
}
