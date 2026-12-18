package cn.creator.workbench.service;

import cn.creator.workbench.api.WorkspaceCommand;
import cn.creator.workbench.persistence.MediaRecord;
import cn.creator.workbench.persistence.WorkspaceMapper;
import cn.creator.workbench.persistence.WorkspaceRecord;
import com.google.gson.*;
import org.junit.jupiter.api.Test;
import org.springframework.core.io.ClassPathResource;

import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Set;

import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.Mockito.*;

class NodeArtifactValidatorTest {
    private static final JsonObject CATALOG = load("catalog.json");

    private static JsonObject load(String path) {
        try (var input = new ClassPathResource(path).getInputStream()) {
            return JsonParser.parseString(new String(input.readAllBytes(), StandardCharsets.UTF_8)).getAsJsonObject();
        } catch (Exception e) {
            throw new IllegalStateException(e);
        }
    }

    private static JsonObject json(String value) {
        return JsonParser.parseString(value).getAsJsonObject();
    }

    private static JsonObject definition(String id) {
        for (var raw : CATALOG.getAsJsonArray("nodes")) {
            var node = raw.getAsJsonObject();
            if (id.equals(node.get("id").getAsString())) return node;
        }
        throw new AssertionError("节点不存在：" + id);
    }

    private static JsonObject completeFields(JsonObject definition) {
        var object = new JsonObject();
        for (var field : definition.getAsJsonObject("output").getAsJsonArray("requiredFields")) {
            object.addProperty(field.getAsString(), "材料");
        }
        return object;
    }

    private static BusinessException rejected(JsonObject definition, String text) {
        var error = assertThrows(BusinessException.class, () -> NodeArtifactValidator.validate(definition, text));
        assertEquals(400, error.getStatus());
        return error;
    }

    private static String pretty(JsonObject value) {
        return new GsonBuilder().setPrettyPrinting().create().toJson(value);
    }

    @Test
    void catalogHas49ActiveNodesAndEveryNodeValidatesRequiredFields() {
        assertEquals(49, CATALOG.getAsJsonArray("nodes").size());
        var ids = new ArrayList<String>();
        for (var raw : CATALOG.getAsJsonArray("nodes")) {
            var definition = raw.getAsJsonObject();
            ids.add(definition.get("id").getAsString());
            var valid = completeFields(definition);
            assertDoesNotThrow(() -> NodeArtifactValidator.validate(definition, valid.toString()));
            for (var field : definition.getAsJsonObject("output").getAsJsonArray("requiredFields")) {
                String key = field.getAsString();
                var missing = valid.deepCopy();
                missing.remove(key);
                assertTrue(rejected(definition, missing.toString()).getMessage().contains(key));
                var nullValue = valid.deepCopy();
                nullValue.add(key, JsonNull.INSTANCE);
                assertTrue(rejected(definition, nullValue.toString()).getMessage().contains(key));
                var blank = valid.deepCopy();
                blank.addProperty(key, "   ");
                assertTrue(rejected(definition, blank.toString()).getMessage().contains(key));
                var emptyArray = valid.deepCopy();
                emptyArray.add(key, new JsonArray());
                assertTrue(rejected(definition, emptyArray.toString()).getMessage().contains(key));
                var emptyObject = valid.deepCopy();
                emptyObject.add(key, new JsonObject());
                assertTrue(rejected(definition, emptyObject.toString()).getMessage().contains(key));
            }
        }
        assertEquals("N02", ids.getFirst());
        assertEquals("N50", ids.getLast());
        assertEquals(49, Set.copyOf(ids).size());
    }

    @Test
    void plainProseAndUnrelatedJsonExamplesRemainAllowed() {
        var definition = definition("N02");
        assertDoesNotThrow(() -> NodeArtifactValidator.validate(definition, "我的真实资源"));
        assertDoesNotThrow(() -> NodeArtifactValidator.validate(definition, "## 说明\n\n{占位} 不是结构化交付"));
        assertDoesNotThrow(() -> NodeArtifactValidator.validate(definition, "以下是示例说明：\n\n{\"note\":\"普通文档里的示例\"}"));
        assertDoesNotThrow(() -> NodeArtifactValidator.validate(definition, "[镜头] 普通文稿，不是 JSON 数组"));
        assertDoesNotThrow(() -> NodeArtifactValidator.validate(definition, "{\"skills\":[\"拍摄\"],\"experiences\":[\"经历\"],\"resources\":[\"相机\"],\"privacyBoundaries\":[\"边界\"],\"extra\":true}"));
    }

    @Test
    void malformedExplicitStructuredJsonIsRejectedWithRepairDetail() {
        var definition = definition("N02");
        var error = rejected(definition, "{\"skills\":\"a\",}");
        assertTrue(error.getMessage().contains("JSON"));
        assertTrue(error.getMessage().contains("格式有误"));
        assertTrue(rejected(definition, "{\"skills\":\"a\"").getMessage().contains("JSON"));
        assertTrue(rejected(definition, "专家正文\n\n{\"fields\":{\"skills\":\"a\",}}").getMessage().contains("JSON"));
        assertTrue(rejected(definition, "[1,2]").getMessage().contains("JSON 对象"));
        assertTrue(rejected(definition, "[{\"skills\":}]").getMessage().contains("JSON"));
    }

    @Test
    void blankEmptyCollectionsNestedEmptyValuesAndZeroFalseAreHandled() {
        var definition = definition("N02");
        var nested = completeFields(definition);
        nested.add("skills", JsonParser.parseString("[{\"name\":\"拍摄\",\"note\":null}]"));
        var error = rejected(definition, nested.toString());
        assertTrue(error.getMessage().contains("skills[0].note"));
        assertTrue(error.getMessage().contains("空值"));

        var nestedBlank = completeFields(definition);
        nestedBlank.add("skills", JsonParser.parseString("{\"primary\":\"  \"}"));
        assertTrue(rejected(definition, nestedBlank.toString()).getMessage().contains("skills.primary"));

        var nestedEmpty = completeFields(definition);
        nestedEmpty.add("skills", JsonParser.parseString("{\"primary\":[]}"));
        assertTrue(rejected(definition, nestedEmpty.toString()).getMessage().contains("skills.primary"));

        var zeroAndFalse = json("{\"output\":{\"requiredFields\":[\"count\",\"enabled\",\"nested\"]}}");
        assertDoesNotThrow(() -> NodeArtifactValidator.validate(zeroAndFalse, "{\"count\":0,\"enabled\":false,\"nested\":{\"zero\":0,\"flag\":false}}"));
        assertTrue(rejected(zeroAndFalse, "{\"count\":0,\"enabled\":\"  \"}").getMessage().contains("enabled"));
    }

    @Test
    void candidateEnvelopeWorksAsWholeJsonAndAfterSingleNewlineIndent() {
        var definition = definition("N02");
        var valid = completeFields(definition);
        var envelope = json("{\"fields\":%s,\"body\":\"说明\",\"sources\":[],\"artifactType\":\"RESOURCE_PROFILE\"}".formatted(valid));
        assertDoesNotThrow(() -> NodeArtifactValidator.validate(definition, pretty(envelope)));
        var invalid = completeFields(definition);
        invalid.add("skills", new JsonArray());
        var badEnvelope = json("{\"fields\":%s,\"body\":\"说明\"}".formatted(invalid));
        assertTrue(rejected(definition, pretty(badEnvelope)).getMessage().contains("skills"));
        assertTrue(rejected(definition, "说明正文\n  " + invalid).getMessage().contains("skills"));
    }

    static final class MemoryMapper implements WorkspaceMapper {
        String payload;
        long revision;
        final Set<String> files;

        MemoryMapper() {
            this(Set.of("file_one", "file_two"));
        }

        MemoryMapper(Set<String> files) {
            this.files = files;
        }

        public WorkspaceRecord findWorkspace(String id) {
            if (payload == null) return null;
            var record = new WorkspaceRecord();
            record.setId(id);
            record.setPayload(payload);
            record.setRevision(revision);
            return record;
        }

        public int insertWorkspace(String id, String value) {
            payload = value;
            revision = 0;
            return 1;
        }

        public int updateWorkspace(String id, String value, long expectedRevision) {
            if (expectedRevision != revision) return 0;
            payload = value;
            revision++;
            return 1;
        }

        public int insertFile(MediaRecord record) {
            throw new UnsupportedOperationException();
        }

        public MediaRecord findFile(String id) {
            if (!files.contains(id)) return null;
            var record = new MediaRecord();
            record.setId(id);
            return record;
        }
    }

    static final class Fixture {
        final MemoryMapper mapper = new MemoryMapper();
        final WorkspaceService workspace;

        Fixture() throws Exception {
            workspace = new WorkspaceService(mapper, mock(VisualCandidateService.class));
        }

        long version() {
            return workspace.load().get("version").getAsLong();
        }

        JsonObject createProject(String id, String template) {
            var payload = new JsonObject();
            payload.addProperty("id", id);
            payload.addProperty("title", "节点校验测试 " + id);
            payload.addProperty("template", template);
            return workspace.execute(new WorkspaceCommand("CREATE_PROJECT", payload, version()));
        }

        JsonObject exec(String type, JsonObject payload) {
            return workspace.execute(new WorkspaceCommand(type, payload, version()));
        }

        BusinessException rejected(String type, JsonObject payload) {
            long before = version();
            var error = assertThrows(BusinessException.class, () -> workspace.execute(new WorkspaceCommand(type, payload, before)));
            assertEquals(before, version());
            return error;
        }

        JsonObject project(String id) {
            for (var raw : workspace.load().getAsJsonArray("projects")) {
                var project = raw.getAsJsonObject();
                if (id.equals(project.get("id").getAsString())) return project;
            }
            throw new AssertionError("作品不存在：" + id);
        }

        JsonObject node(String projectId, String nodeId) {
            return project(projectId).getAsJsonObject("nodes").getAsJsonObject(nodeId);
        }

        void markCompleted(String projectId, String nodeId) {
            var state = workspace.load();
            long version = state.get("version").getAsLong();
            for (var raw : state.getAsJsonArray("projects")) {
                var project = raw.getAsJsonObject();
                if (!projectId.equals(project.get("id").getAsString())) continue;
                var node = project.getAsJsonObject("nodes").getAsJsonObject(nodeId);
                node.addProperty("status", "COMPLETED");
                node.addProperty("draft", "已准备");
                node.addProperty("output", "已准备");
                node.addProperty("revision", 1);
            }
            state.addProperty("version", version + 1);
            assertEquals(1, mapper.updateWorkspace("local", state.toString(), version));
        }
    }

    private static JsonObject saveNodePayload(String projectId, String nodeId, String text, boolean complete) {
        var payload = new JsonObject();
        payload.addProperty("projectId", projectId);
        payload.addProperty("nodeId", nodeId);
        payload.addProperty("text", text);
        payload.addProperty("complete", complete);
        return payload;
    }

    private static String candidateDraft(String body, JsonObject fields) {
        var candidate = new JsonObject();
        candidate.add("fields", fields);
        candidate.addProperty("body", body);
        candidate.add("sources", new JsonArray());
        candidate.add("uncertainties", new JsonArray());
        candidate.addProperty("artifactType", "RESOURCE_PROFILE");
        candidate.addProperty("executionMode", "GENERATE_TEXT");
        candidate.addProperty("fixture", false);
        candidate.addProperty("version", 1);
        return body + "\n\n" + pretty(candidate);
    }

    @Test
    void manualCompletionValidatesStructuredJsonAndPreservesZeroFalseAndPlainText() throws Exception {
        var f = new Fixture();
        f.createProject("p_manual", "SCREENCAST");
        var valid = completeFields(definition("N02"));
        assertDoesNotThrow(() -> f.exec("SAVE_NODE", saveNodePayload("p_manual", "N02", valid.toString(), true)));
        assertEquals("COMPLETED", f.node("p_manual", "N02").get("status").getAsString());

        f.createProject("p_manual_blank", "SCREENCAST");
        var invalid = valid.deepCopy();
        invalid.addProperty("resources", "  ");
        var error = f.rejected("SAVE_NODE", saveNodePayload("p_manual_blank", "N02", invalid.toString(), true));
        assertEquals(400, error.getStatus());
        assertTrue(error.getMessage().contains("resources"));
        assertEquals("NOT_STARTED", f.node("p_manual_blank", "N02").get("status").getAsString());

        f.createProject("p_manual_prose", "SCREENCAST");
        assertDoesNotThrow(() -> f.exec("SAVE_NODE", saveNodePayload("p_manual_prose", "N02", "我实际整理的自由文稿", true)));
        assertEquals("COMPLETED", f.node("p_manual_prose", "N02").get("status").getAsString());

        f.createProject("p_manual_zero", "SCREENCAST");
        f.markCompleted("p_manual_zero", "N18");
        f.markCompleted("p_manual_zero", "N07");
        var n19 = json("{\"contentMode\":\"口播\",\"format\":\"竖屏\",\"aspectRatio\":\"9:16\",\"targetDurationMs\":0}");
        assertDoesNotThrow(() -> f.exec("SAVE_NODE", saveNodePayload("p_manual_zero", "N19", n19.toString(), true)));
    }

    @Test
    void agentAdoptionBodyPlusStructuredFieldsCannotBypassValidation() throws Exception {
        var f = new Fixture();
        String projectId = "p_agent";
        f.createProject(projectId, "SCREENCAST");
        var fields = completeFields(definition("N02"));
        fields.add("experiences", new JsonArray());
        String draft = candidateDraft("专家正文第一版", fields);
        var provenance = json("{\"runId\":\"run_live_12345678\",\"fixture\":false,\"uncertainties\":[]}");
        f.workspace.saveAgentDraft(projectId, "N02", draft, provenance, f.version());

        var complete = saveNodePayload(projectId, "N02", draft, true);
        complete.add("agentReview", json("{\"runId\":\"run_live_12345678\",\"acknowledged\":true}"));
        var error = f.rejected("SAVE_NODE", complete);
        assertEquals(400, error.getStatus());
        assertTrue(error.getMessage().contains("experiences"));
        assertTrue(error.getMessage().contains("空集合"));
        assertEquals("DRAFT", f.node(projectId, "N02").get("status").getAsString());

        var fixedFields = completeFields(definition("N02"));
        String fixed = candidateDraft("专家正文修订版", fixedFields);
        f.workspace.saveAgentDraft(projectId, "N02", fixed, provenance, f.version());
        var fixedComplete = saveNodePayload(projectId, "N02", fixed, true);
        fixedComplete.add("agentReview", json("{\"runId\":\"run_live_12345678\",\"acknowledged\":true}"));
        assertDoesNotThrow(() -> f.exec("SAVE_NODE", fixedComplete));
        var node = f.node(projectId, "N02");
        assertEquals("COMPLETED", node.get("status").getAsString());
        assertEquals(fixed, node.get("output").getAsString());
        assertTrue(node.getAsJsonObject("agentDraftReview").get("reviewedByHuman").getAsBoolean());
    }

    @Test
    void agentAdoptionMalformedOrRawAppendedJsonAndHumanReplacementAreHandled() throws Exception {
        var f = new Fixture();
        String projectId = "p_agent_edges";
        f.createProject(projectId, "SCREENCAST");
        var provenance = json("{\"runId\":\"run_live_abcdef12\",\"fixture\":false,\"uncertainties\":[]}");

        String malformed = "专家正文\n\n{\"fields\":{\"skills\":\"摄影\",}}";
        f.workspace.saveAgentDraft(projectId, "N02", malformed, provenance, f.version());
        var complete = saveNodePayload(projectId, "N02", malformed, true);
        complete.add("agentReview", json("{\"runId\":\"run_live_abcdef12\",\"acknowledged\":true}"));
        var malformedError = f.rejected("SAVE_NODE", complete);
        assertTrue(malformedError.getMessage().contains("JSON"));

        var fields = completeFields(definition("N02"));
        fields.add("skills", new JsonArray());
        String rawAppended = "专家正文\n\n" + fields;
        f.workspace.saveAgentDraft(projectId, "N02", rawAppended, provenance, f.version());
        var rawComplete = saveNodePayload(projectId, "N02", rawAppended, true);
        rawComplete.add("agentReview", json("{\"runId\":\"run_live_abcdef12\",\"acknowledged\":true}"));
        var rawError = f.rejected("SAVE_NODE", rawComplete);
        assertTrue(rawError.getMessage().contains("skills"));

        String replacement = "人工重新整理并确认的普通文稿";
        f.workspace.saveAgentDraft(projectId, "N02", replacement, provenance, f.version());
        var replacementComplete = saveNodePayload(projectId, "N02", replacement, true);
        replacementComplete.add("agentReview", json("{\"runId\":\"run_live_abcdef12\",\"acknowledged\":true}"));
        assertDoesNotThrow(() -> f.exec("SAVE_NODE", replacementComplete));
        assertEquals("COMPLETED", f.node(projectId, "N02").get("status").getAsString());
    }

    @Test
    void productionReviewAndConditionalSkipConstraintsArePreserved() throws Exception {
        var f = new Fixture();
        f.createProject("p_prod", "SCREENCAST");
        f.markCompleted("p_prod", "N20");
        f.markCompleted("p_prod", "N21");

        var malformed = saveNodePayload("p_prod", "N22", "{\"segments\":", true);
        var parseError = f.rejected("SAVE_NODE", malformed);
        assertTrue(parseError.getMessage().contains("N22 的 JSON 格式有误"));

        String script = "{\"segments\":[{\"id\":\"S01\",\"action\":\"人物转身。\",\"dialogue\":[],\"transition\":\"切黑\"}],\"noDialogueReason\":\"全片无对白\",\"claims\":[],\"sourceRefs\":[\"原创\"],\"estimatedDurationMs\":2000}";
        assertDoesNotThrow(() -> f.exec("SAVE_NODE", saveNodePayload("p_prod", "N22", script, false)));
        var missingReview = f.rejected("SAVE_NODE", saveNodePayload("p_prod", "N22", script, true));
        assertEquals(409, missingReview.getStatus());
        assertTrue(missingReview.getMessage().contains("制作稿"));
        var reviewed = saveNodePayload("p_prod", "N22", script, true);
        reviewed.addProperty("scriptReviewed", true);
        assertDoesNotThrow(() -> f.exec("SAVE_NODE", reviewed));
        assertEquals("COMPLETED", f.node("p_prod", "N22").get("status").getAsString());

        f.createProject("p_skip", "REAL_PERSON");
        var skip = new JsonObject();
        skip.addProperty("projectId", "p_skip");
        skip.addProperty("nodeId", "N25");
        skip.addProperty("reason", "不拍摄");
        assertEquals(400, f.rejected("SKIP_NODE", skip).getStatus());
        skip.addProperty("nodeId", "N26");
        assertDoesNotThrow(() -> f.exec("SKIP_NODE", skip));
        assertEquals("SKIPPED", f.node("p_skip", "N26").get("status").getAsString());
    }
}
