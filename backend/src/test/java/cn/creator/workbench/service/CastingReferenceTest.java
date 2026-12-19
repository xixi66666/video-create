package cn.creator.workbench.service;

import cn.creator.workbench.api.WorkspaceCommand;
import cn.creator.workbench.persistence.AgentRunMapper;
import cn.creator.workbench.persistence.WorkspaceMapper;
import com.google.gson.*;
import org.junit.jupiter.api.*;
import org.junit.jupiter.api.io.TempDir;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.springframework.test.context.bean.override.mockito.MockitoBean;

import java.nio.charset.StandardCharsets;
import java.nio.file.Path;
import java.security.MessageDigest;
import java.util.ArrayList;
import java.util.HexFormat;
import java.util.List;
import java.util.Set;
import java.util.UUID;
import java.util.function.Consumer;

import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.*;

@SpringBootTest(properties = {"spring.datasource.url=jdbc:h2:mem:castingreferencetest;MODE=MySQL;DB_CLOSE_DELAY=-1"})
class CastingReferenceTest {
    private static final Gson PRETTY = new GsonBuilder().setPrettyPrinting().create();
    private static final String SPOKEN = "第1集：隔离测试\n甲：你好。\n乙：再见。";
    private static final String N22_OUTPUT = """
            {"segments":[{"id":"S01","action":"甲转身。","transition":"切黑。","dialogue":[{"speaker":"甲","text":"你好。"},{"speaker":"乙","text":"再见。"}]}],
             "claims":[],"sourceRefs":["隔离测试原创"],"estimatedDurationMs":3000}
            """;
    private static final String N24_OUTPUT = """
            {"shots":[{"id":"S01","action":"甲转身。","framing":"中景","source":"AI 生成","transition":"切黑。",
             "durationMs":3000,"dialogue":[{"line":1,"speaker":"甲","text":"你好。"},{"line":2,"speaker":"乙","text":"再见。"}]}],
             "assetNeeds":[],"styleGuideRef":"隔离测试风格","animaticRef":"不适用：隔离测试未预演","hardShotTest":"不适用：隔离测试未试做"}
            """;

    @TempDir static Path files;

    @DynamicPropertySource static void properties(DynamicPropertyRegistry registry) {
        registry.add("workbench.files-dir", () -> files.toString());
    }

    @Autowired AgentRunService service;
    @Autowired WorkspaceService workspace;
    @Autowired AgentRunMapper runMapper;
    @Autowired WorkspaceMapper workspaceMapper;
    @MockitoBean AgentRuntimeClient runtime;

    @BeforeEach
    void prepare() {
        when(runtime.post(anyString(), any())).thenReturn(new JsonObject());
        when(runtime.get(anyString())).thenThrow(new BusinessException(503, "隔离测试通道"));
    }

    private static String sha(String text) {
        try {
            return HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(text.getBytes(StandardCharsets.UTF_8)));
        } catch (Exception e) {
            throw new IllegalStateException(e);
        }
    }

    private static JsonObject json(String text) {
        return JsonParser.parseString(text).getAsJsonObject();
    }

    private static JsonObject characterNeed(String speaker, String evidence) {
        var item = new JsonObject();
        item.addProperty("speaker", speaker);
        item.addProperty("ageGroup", "");
        item.add("voiceTraits", new JsonArray());
        item.addProperty("faceShape", "");
        item.addProperty("appearance", "");
        item.addProperty("evidence", evidence);
        item.add("uncertainties", new JsonArray());
        return item;
    }

    private static String n23Text(String spokenScript, JsonArray needs, String noDialogueReason) {
        var fields = new JsonObject();
        fields.addProperty("spokenScript", spokenScript);
        fields.add("pronunciationGuide", new JsonArray());
        fields.addProperty("timingEstimate", 4);
        fields.add("previewRefs", new JsonArray());
        fields.add("characterNeeds", needs == null ? new JsonArray() : needs.deepCopy());
        if (noDialogueReason != null) fields.addProperty("noDialogueReason", noDialogueReason);
        return PRETTY.toJson(fields);
    }

    private static String n23Output(String firstAppearance) {
        var needs = new JsonArray();
        var first = characterNeed("甲", "你好。");
        first.addProperty("appearance", firstAppearance);
        needs.add(first);
        needs.add(characterNeed("乙", "再见。"));
        return n23Text(SPOKEN, needs, null);
    }

    private static JsonObject n23Node(String output, boolean withProvenance) {
        var node = new JsonObject();
        node.addProperty("status", "COMPLETED");
        node.addProperty("revision", 1);
        node.addProperty("draft", output);
        node.addProperty("output", output);
        setReviews(node, output, withProvenance);
        return node;
    }

    private static void setReviews(JsonObject node, String output, boolean withProvenance) {
        String hash = sha(output);
        var review = new JsonObject();
        review.addProperty("textSha256", hash);
        node.add("scriptReview", review);
        if (withProvenance) {
            var provenance = new JsonObject();
            provenance.addProperty("runId", "run_n23_real_12345678");
            provenance.addProperty("fixture", false);
            provenance.addProperty("reviewedByHuman", true);
            provenance.addProperty("reviewedTextSha256", hash);
            node.add("agentDraftReview", provenance);
        } else {
            node.remove("agentDraftReview");
        }
    }

    private static JsonObject projectWith(JsonObject n23) {
        var project = new JsonObject();
        project.addProperty("id", "p_unit");
        var nodes = new JsonObject();
        if (n23 != null) nodes.add("N23", n23);
        project.add("nodes", nodes);
        return project;
    }

    @Test
    void trustedN23BuildsLeanReferenceWithSevenFieldNeedsOnly() {
        String output = n23Output("青色长衫");
        var project = projectWith(n23Node(output, true));
        var before = project.deepCopy();
        var reference = CastingReference.from(project);
        assertNotNull(reference);
        assertEquals(Set.of("nodeId", "sourceSha256", "spokenScript", "characterNeeds"), reference.keySet());
        assertEquals("N23", reference.get("nodeId").getAsString());
        assertEquals(sha(output), reference.get("sourceSha256").getAsString());
        assertTrue(reference.get("sourceSha256").getAsString().matches("[0-9a-f]{64}"));
        assertEquals(SPOKEN, reference.get("spokenScript").getAsString());
        assertEquals(2, reference.getAsJsonArray("characterNeeds").size());
        assertEquals("青色长衫", reference.getAsJsonArray("characterNeeds").get(0).getAsJsonObject().get("appearance").getAsString());
        for (var item : reference.getAsJsonArray("characterNeeds")) {
            assertEquals(Set.of("speaker", "ageGroup", "voiceTraits", "faceShape", "appearance", "evidence", "uncertainties"),
                    item.getAsJsonObject().keySet());
        }
        assertFalse(reference.has("draft"));
        assertFalse(reference.has("output"));
        assertFalse(reference.has("scriptReview"));
        assertFalse(reference.has("agentDraftReview"));
        assertFalse(reference.toString().contains("timingEstimate"));
        assertFalse(reference.toString().contains("pronunciationGuide"));
        assertEquals(before, project);
    }

    @Test
    void noDialogueReferenceKeepsReasonAndAllowsEmptyNeeds() {
        var empty = new JsonArray();
        String output = n23Text("", empty, "全片无对白，以环境动态叙事。");
        var reference = CastingReference.from(projectWith(n23Node(output, false)));
        assertNotNull(reference);
        assertEquals(Set.of("nodeId", "sourceSha256", "spokenScript", "characterNeeds", "noDialogueReason"), reference.keySet());
        assertEquals("", reference.get("spokenScript").getAsString());
        assertEquals(0, reference.getAsJsonArray("characterNeeds").size());
        assertEquals("全片无对白，以环境动态叙事。", reference.get("noDialogueReason").getAsString());
        assertNull(CastingReference.from(projectWith(n23Node(n23Text("", empty, null), false))));
        assertNull(CastingReference.from(projectWith(n23Node(n23Text("第1集：只有标题", empty, "全片无对白"), false))));
        var oneNeed = new JsonArray();
        oneNeed.add(characterNeed("甲", "你好。"));
        assertNull(CastingReference.from(projectWith(n23Node(n23Text("", oneNeed, "全片无对白"), false))));
    }

    @Test
    void untrustedOrIncompleteN23IsOmittedWithoutThrowing() {
        String output = n23Output("青色长衫");
        assertNull(CastingReference.from(projectWith(null)));
        assertNull(CastingReference.from(null));
        var wrongStatus = n23Node(output, true);
        wrongStatus.addProperty("status", "NEEDS_REVALIDATION");
        assertNull(CastingReference.from(projectWith(wrongStatus)));
        var wrongDraft = n23Node(output, true);
        wrongDraft.addProperty("draft", output + " ");
        assertNull(CastingReference.from(projectWith(wrongDraft)));
        var staleScriptReview = n23Node(output, true);
        staleScriptReview.getAsJsonObject("scriptReview").addProperty("textSha256", "0".repeat(64));
        assertNull(CastingReference.from(projectWith(staleScriptReview)));
        var missingScriptReview = n23Node(output, true);
        missingScriptReview.remove("scriptReview");
        assertNull(CastingReference.from(projectWith(missingScriptReview)));
        var fixtureProvenance = n23Node(output, true);
        fixtureProvenance.getAsJsonObject("agentDraftReview").addProperty("fixture", true);
        assertNull(CastingReference.from(projectWith(fixtureProvenance)));
        var unreviewed = n23Node(output, true);
        unreviewed.getAsJsonObject("agentDraftReview").addProperty("reviewedByHuman", false);
        assertNull(CastingReference.from(projectWith(unreviewed)));
        var stringReviewed = n23Node(output, true);
        stringReviewed.getAsJsonObject("agentDraftReview").addProperty("reviewedByHuman", "true");
        assertNull(CastingReference.from(projectWith(stringReviewed)));
        var staleAgentReview = n23Node(output, true);
        staleAgentReview.getAsJsonObject("agentDraftReview").addProperty("reviewedTextSha256", "0".repeat(64));
        assertNull(CastingReference.from(projectWith(staleAgentReview)));
        var missingAgentReviewHash = n23Node(output, true);
        missingAgentReviewHash.getAsJsonObject("agentDraftReview").remove("reviewedTextSha256");
        assertNull(CastingReference.from(projectWith(missingAgentReviewHash)));
        var badProvenance = n23Node(output, true);
        badProvenance.addProperty("agentDraftReview", "bad");
        assertNull(CastingReference.from(projectWith(badProvenance)));
        var nodeFixture = n23Node(output, true);
        nodeFixture.addProperty("fixture", true);
        assertNull(CastingReference.from(projectWith(nodeFixture)));
        var fixtureFields = json(output);
        fixtureFields.addProperty("fixture", true);
        assertNull(CastingReference.from(projectWith(n23Node(PRETTY.toJson(fixtureFields), false))));
        assertNull(CastingReference.from(projectWith(n23Node("不是 JSON", false))));
        assertNull(CastingReference.from(projectWith(n23Node("专家正文\n\n" + output, false))));
        assertNull(CastingReference.from(projectWith(n23Node("{\"spokenScript\":", false))));
        assertNotNull(CastingReference.from(projectWith(n23Node(output, false))));
    }

    @Test
    void characterNeedsEnforcesSevenFieldWhitelistAndTrustedEvidence() {
        var fields = json(n23Output("青色长衫"));
        var extra = fields.deepCopy();
        extra.getAsJsonArray("characterNeeds").get(0).getAsJsonObject().addProperty("roleId", "voice_1");
        assertNull(CastingReference.from(projectWith(n23Node(PRETTY.toJson(extra), false))));
        var missing = fields.deepCopy();
        missing.getAsJsonArray("characterNeeds").get(0).getAsJsonObject().remove("uncertainties");
        assertNull(CastingReference.from(projectWith(n23Node(PRETTY.toJson(missing), false))));
        var legacy = fields.deepCopy();
        legacy.remove("characterNeeds");
        assertNull(CastingReference.from(projectWith(n23Node(PRETTY.toJson(legacy), false))));
        var wrongType = fields.deepCopy();
        wrongType.getAsJsonArray("characterNeeds").get(0).getAsJsonObject().addProperty("voiceTraits", "清亮");
        assertNull(CastingReference.from(projectWith(n23Node(PRETTY.toJson(wrongType), false))));
        var blankTrait = fields.deepCopy();
        var traits = new JsonArray();
        traits.add(" ");
        blankTrait.getAsJsonArray("characterNeeds").get(0).getAsJsonObject().add("voiceTraits", traits);
        assertNull(CastingReference.from(projectWith(n23Node(PRETTY.toJson(blankTrait), false))));
        var fabricated = fields.deepCopy();
        fabricated.getAsJsonArray("characterNeeds").get(0).getAsJsonObject().addProperty("evidence", "捏造台词");
        assertNull(CastingReference.from(projectWith(n23Node(PRETTY.toJson(fabricated), false))));
        var otherSpeaker = fields.deepCopy();
        otherSpeaker.getAsJsonArray("characterNeeds").get(0).getAsJsonObject().addProperty("evidence", "再见。");
        assertNull(CastingReference.from(projectWith(n23Node(PRETTY.toJson(otherSpeaker), false))));
        var incomplete = fields.deepCopy();
        incomplete.getAsJsonArray("characterNeeds").remove(1);
        assertNull(CastingReference.from(projectWith(n23Node(PRETTY.toJson(incomplete), false))));
        var duplicate = fields.deepCopy();
        duplicate.getAsJsonArray("characterNeeds").get(1).getAsJsonObject().addProperty("speaker", "甲");
        assertNull(CastingReference.from(projectWith(n23Node(PRETTY.toJson(duplicate), false))));
        var unknownSpeaker = fields.deepCopy();
        unknownSpeaker.getAsJsonArray("characterNeeds").get(0).getAsJsonObject().addProperty("speaker", "丙");
        assertNull(CastingReference.from(projectWith(n23Node(PRETTY.toJson(unknownSpeaker), false))));
        assertNotNull(CastingReference.from(projectWith(n23Node(PRETTY.toJson(fields), false))));
    }

    private String createProject(String prefix) {
        String projectId = prefix + "_" + UUID.randomUUID().toString().replace("-", "").substring(0, 10);
        var payload = new JsonObject();
        payload.addProperty("id", projectId);
        payload.addProperty("title", "选角参考隔离测试");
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

    private static JsonObject completeNode(JsonObject nodes, String id, String text) {
        var node = nodes.getAsJsonObject(id);
        node.addProperty("status", "COMPLETED");
        node.addProperty("draft", text);
        node.addProperty("output", text);
        node.addProperty("revision", 1);
        node.add("dependencies", new JsonObject());
        return node;
    }

    private static void skipNode(JsonObject nodes, String id) {
        var node = nodes.getAsJsonObject(id);
        node.addProperty("status", "SKIPPED");
        node.addProperty("skipReason", "隔离测试不需要现场或演示");
        node.addProperty("revision", 1);
        node.addProperty("draft", "");
        node.addProperty("output", "");
        node.add("dependencies", new JsonObject());
    }

    private static void setN23(JsonObject node, String output, boolean withProvenance) {
        node.addProperty("status", "COMPLETED");
        node.addProperty("draft", output);
        node.addProperty("output", output);
        node.addProperty("revision", 1);
        setReviews(node, output, withProvenance);
    }

    private void approveG03(JsonObject project) {
        var gate = workspace.catalog().getAsJsonArray("gates").asList().stream()
                .map(JsonElement::getAsJsonObject)
                .filter(g -> "G03".equals(g.get("id").getAsString()))
                .findFirst().orElseThrow();
        var nodes = project.getAsJsonObject("nodes");
        var versions = new ArrayList<String>();
        for (var raw : gate.getAsJsonArray("watches")) {
            String key = raw.getAsString();
            var node = nodes.getAsJsonObject(key);
            String extra = node.has("visualInputRevision") && node.get("visualInputRevision").getAsLong() > 0
                    ? "~v" + node.get("visualInputRevision").getAsLong() : "";
            versions.add(key + "@" + node.get("revision").getAsInt() + ":" + node.get("status").getAsString() + extra);
        }
        var platforms = new ArrayList<String>();
        project.getAsJsonArray("platforms").forEach(value -> platforms.add(value.getAsString()));
        String fingerprint = project.get("id").getAsString() + "|" + String.join(",", platforms) + "|" + String.join("|", versions);
        var approval = new JsonObject();
        approval.addProperty("id", "G03");
        approval.addProperty("gateId", "G03");
        approval.addProperty("scope", "PROJECT");
        approval.addProperty("fingerprint", fingerprint);
        approval.addProperty("decision", "APPROVED");
        approval.addProperty("at", "2026-12-16T00:00:00Z");
        project.getAsJsonObject("approvals").add("G03", approval);
    }

    private String prepareN27Project(String n23Output) {
        String projectId = createProject("p_cast");
        mutateProject(projectId, project -> {
            var nodes = project.getAsJsonObject("nodes");
            completeNode(nodes, "N19", "{\"ok\":true}");
            completeNode(nodes, "N22", N22_OUTPUT);
            var n23 = completeNode(nodes, "N23", n23Output);
            setReviews(n23, n23Output, true);
            completeNode(nodes, "N24", N24_OUTPUT);
            skipNode(nodes, "N25");
            skipNode(nodes, "N26");
            approveG03(project);
        });
        return projectId;
    }

    private String createRun(String projectId, String nodeId) {
        String runId = "run_" + UUID.randomUUID().toString().replace("-", "").substring(0, 20);
        var request = new JsonObject();
        request.addProperty("id", runId);
        request.addProperty("projectId", projectId);
        request.addProperty("nodeId", nodeId);
        request.addProperty("mode", "FIXTURE");
        service.create(request);
        return runId;
    }

    private JsonObject payload(String runId) {
        return JsonParser.parseString(runMapper.find(runId).getPayload()).getAsJsonObject();
    }

    private JsonObject input(String runId) {
        return payload(runId).getAsJsonObject("input");
    }

    private void waiting(String runId) {
        runMapper.state(runId, "SUBMITTED");
        var remote = json("""
                {"status":"WAITING_ACCEPTANCE","artifacts":[{"kind":"CANDIDATE","content":{
                 "body":"隔离测试候选正文","fields":{},"fixture":false,"uncertainties":[],
                 "version":1,"sha256":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
                 "artifactType":"PRIMARY_FOOTAGE"}}]}
                """);
        doReturn(remote).when(runtime).get("/runs/" + runId);
    }

    private void accept(String runId) {
        var decision = new JsonObject();
        decision.addProperty("decision", "ACCEPT");
        service.decide(runId, decision);
    }

    private BusinessException decideError(String runId) {
        var decision = new JsonObject();
        decision.addProperty("decision", "ACCEPT");
        return assertThrows(BusinessException.class, () -> service.decide(runId, decision));
    }

    @Test
    void n27InputReadsTrustedReferenceOnlyFromItsOwnProjectWithoutChangingDependencies() {
        String output = n23Output("青色长衫");
        String projectId = prepareN27Project(output);
        String otherId = createProject("p_other");
        String otherOutput = n23Output("白色长衫");
        mutateProject(otherId, project -> {
            var node = completeNode(project.getAsJsonObject("nodes"), "N23", otherOutput);
            setReviews(node, otherOutput, true);
        });

        String runId = createRun(projectId, "N27");
        var saved = payload(runId);
        var input = saved.getAsJsonObject("input");
        var reference = input.getAsJsonObject("castingReference");
        assertNotNull(reference);
        assertEquals(Set.of("nodeId", "sourceSha256", "spokenScript", "characterNeeds"), reference.keySet());
        assertEquals("N23", reference.get("nodeId").getAsString());
        assertEquals(sha(output), reference.get("sourceSha256").getAsString());
        assertNotEquals(sha(otherOutput), reference.get("sourceSha256").getAsString());
        assertEquals(SPOKEN, reference.get("spokenScript").getAsString());
        assertEquals("青色长衫", reference.getAsJsonArray("characterNeeds").get(0).getAsJsonObject().get("appearance").getAsString());
        assertFalse(reference.has("draft"));
        assertFalse(reference.has("output"));
        assertFalse(reference.has("scriptReview"));
        assertFalse(reference.has("agentDraftReview"));
        assertEquals(Set.of("N25", "N26"), input.getAsJsonObject("dependencies").keySet());
        assertFalse(input.getAsJsonObject("dependencies").has("N23"));

        var n27 = workspace.catalog().getAsJsonArray("nodes").asList().stream()
                .map(JsonElement::getAsJsonObject)
                .filter(node -> "N27".equals(node.get("id").getAsString()))
                .findFirst().orElseThrow();
        assertEquals(JsonParser.parseString("[\"N25\",\"N26\"]"), n27.get("dependsOn"));
        assertEquals(sha(input.toString()), saved.get("inputFingerprint").getAsString());
        assertEquals(sha(input.toString()), runMapper.find(runId).getInputFingerprint());
    }

    private void expectOmittedRunStillAccepted(String projectId, Consumer<JsonObject> sabotage) {
        mutateProject(projectId, project -> {
            var node = project.getAsJsonObject("nodes").getAsJsonObject("N23");
            setN23(node, n23Output("青色长衫"), true);
            sabotage.accept(node);
        });
        String runId = createRun(projectId, "N27");
        assertFalse(input(runId).has("castingReference"));
    }

    @Test
    void untrustedOrLegacyN23OmitsReferenceButN27RunIsStillAccepted() {
        String projectId = prepareN27Project(n23Output("青色长衫"));
        expectOmittedRunStillAccepted(projectId, node -> node.remove("scriptReview"));
        expectOmittedRunStillAccepted(projectId, node -> node.getAsJsonObject("agentDraftReview").addProperty("fixture", true));
        expectOmittedRunStillAccepted(projectId, node -> node.getAsJsonObject("agentDraftReview").addProperty("reviewedByHuman", false));
        expectOmittedRunStillAccepted(projectId, node -> node.getAsJsonObject("agentDraftReview").addProperty("reviewedTextSha256", "0".repeat(64)));
        expectOmittedRunStillAccepted(projectId, node -> {
            var legacy = json(n23Output("青色长衫"));
            legacy.remove("characterNeeds");
            String text = PRETTY.toJson(legacy);
            setN23(node, text, true);
        });
        mutateProject(projectId, project -> {
            var node = project.getAsJsonObject("nodes").getAsJsonObject("N23");
            setN23(node, n23Output("青色长衫"), true);
        });
        assertTrue(input(createRun(projectId, "N27")).has("castingReference"));
    }

    @Test
    void n27AdoptionFingerprintCoversReferenceAndStalesAfterN23RewriteOrDraftChange() {
        String output = n23Output("青色长衫");
        String projectId = prepareN27Project(output);
        String firstRun = createRun(projectId, "N27");
        assertEquals(sha(output), input(firstRun).getAsJsonObject("castingReference").get("sourceSha256").getAsString());
        waiting(firstRun);
        assertDoesNotThrow(() -> accept(firstRun));
        assertEquals("ACCEPT_PENDING_SYNC", runMapper.find(firstRun).getState());

        String staleRun = createRun(projectId, "N27");
        waiting(staleRun);
        String rewritten = n23Output("白色长衫");
        mutateProject(projectId, project -> setN23(project.getAsJsonObject("nodes").getAsJsonObject("N23"), rewritten, true));
        var stale = decideError(staleRun);
        assertEquals(409, stale.getStatus());
        assertEquals("SUBMITTED", runMapper.find(staleRun).getState());

        String freshRun = createRun(projectId, "N27");
        var fresh = input(freshRun).getAsJsonObject("castingReference");
        assertEquals(sha(rewritten), fresh.get("sourceSha256").getAsString());
        assertNotEquals(sha(output), fresh.get("sourceSha256").getAsString());
        assertEquals("白色长衫", fresh.getAsJsonArray("characterNeeds").get(0).getAsJsonObject().get("appearance").getAsString());

        String draftRun = createRun(projectId, "N27");
        waiting(draftRun);
        mutateProject(projectId, project -> project.getAsJsonObject("nodes").getAsJsonObject("N23").addProperty("draft", "人工新草稿"));
        var draftStale = decideError(draftRun);
        assertEquals(409, draftStale.getStatus());
        assertEquals("SUBMITTED", runMapper.find(draftRun).getState());
    }

    @Test
    void nonN27NodesDoNotReceiveCastingReferenceEvenWithTrustedN23() {
        String projectId = prepareN27Project(n23Output("青色长衫"));
        for (String nodeId : List.of("N23", "N24", "N28")) {
            var input = input(createRun(projectId, nodeId));
            assertFalse(input.has("castingReference"), nodeId);
            if (List.of("N24", "N28").contains(nodeId)) {
                assertTrue(input.getAsJsonObject("dependencies").has("N23"), nodeId);
            }
        }
        assertTrue(input(createRun(projectId, "N27")).has("castingReference"));
    }
}
