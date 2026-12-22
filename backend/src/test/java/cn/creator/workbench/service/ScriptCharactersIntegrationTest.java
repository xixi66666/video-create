package cn.creator.workbench.service;

import cn.creator.workbench.api.WorkspaceCommand;
import cn.creator.workbench.persistence.WorkspaceMapper;
import com.google.gson.*;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.mock.web.MockMultipartFile;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;

import java.nio.file.Path;
import java.util.*;
import java.util.function.Consumer;

import static org.junit.jupiter.api.Assertions.*;

@SpringBootTest(properties = {"spring.datasource.url=jdbc:h2:mem:scriptcharacters;MODE=MySQL;DB_CLOSE_DELAY=-1"})
class ScriptCharactersIntegrationTest {
    @TempDir static Path files;

    @DynamicPropertySource
    static void properties(DynamicPropertyRegistry registry) {
        registry.add("workbench.files-dir", () -> files.toString());
    }

    @Autowired WorkspaceService workspace;
    @Autowired MediaService media;
    @Autowired WorkspaceMapper mapper;

    private static JsonObject json(String value) {
        return JsonParser.parseString(value).getAsJsonObject();
    }

    private long version() {
        return workspace.load().get("version").getAsLong();
    }

    private JsonObject command(String type, JsonObject payload) {
        return workspace.execute(new WorkspaceCommand(type, payload.deepCopy(), version()));
    }

    private BusinessException fails(String type, JsonObject payload) {
        long before = version();
        var error = assertThrows(BusinessException.class, () -> workspace.execute(new WorkspaceCommand(type, payload.deepCopy(), before)));
        assertEquals(before, version(), "失败命令不得推进版本");
        return error;
    }

    private String createProject(String prefix) {
        String id = prefix + "_" + UUID.randomUUID().toString().replace("-", "").substring(0, 12);
        var payload = new JsonObject();
        payload.addProperty("id", id);
        payload.addProperty("title", "剧本角色测试 " + id);
        command("CREATE_PROJECT", payload);
        return id;
    }

    private JsonObject findProject(JsonObject state, String id) {
        for (var raw : state.getAsJsonArray("projects")) {
            var project = raw.getAsJsonObject();
            if (id.equals(project.get("id").getAsString())) return project;
        }
        throw new AssertionError("作品不存在：" + id);
    }

    private JsonObject project(String id) {
        return findProject(workspace.load(), id);
    }

    private JsonObject workbench(String projectId) {
        var value = project(projectId).get("visualWorkbench");
        assertNotNull(value, "作品应有 visualWorkbench");
        return value.getAsJsonObject();
    }

    private JsonObject findById(JsonArray array, String id) {
        for (var raw : array) {
            if (raw != null && raw.isJsonObject() && id.equals(raw.getAsJsonObject().get("id").getAsString())) return raw.getAsJsonObject();
        }
        throw new AssertionError("记录不存在：" + id);
    }

    private JsonObject characterByName(String projectId, String name) {
        for (var raw : workbench(projectId).getAsJsonArray("characters")) {
            var item = raw.getAsJsonObject();
            if (name.equals(item.get("name").getAsString())) return item;
        }
        throw new AssertionError("角色不存在：" + name);
    }

    private void mutateState(Consumer<JsonObject> mutation) {
        var state = workspace.load();
        long stateVersion = state.get("version").getAsLong();
        mutation.accept(state);
        state.addProperty("version", stateVersion + 1);
        assertEquals(1, mapper.updateWorkspace("local", state.toString(), stateVersion));
    }

    private void setNodeText(String projectId, String nodeId, String draft, String output) {
        mutateState(state -> {
            var node = findProject(state, projectId).getAsJsonObject("nodes").getAsJsonObject(nodeId);
            node.addProperty("draft", draft);
            node.addProperty("output", output);
        });
    }

    private void markPrerequisites(String projectId, String... nodeIds) {
        mutateState(state -> {
            var nodes = findProject(state, projectId).getAsJsonObject("nodes");
            for (String nodeId : nodeIds) {
                var node = nodes.getAsJsonObject(nodeId);
                node.addProperty("status", "COMPLETED");
                node.addProperty("draft", "{}");
                node.addProperty("output", "{}");
                node.addProperty("revision", 1);
            }
        });
    }

    private void saveDraft(String projectId, String nodeId, String text) {
        var payload = new JsonObject();
        payload.addProperty("projectId", projectId);
        payload.addProperty("nodeId", nodeId);
        payload.addProperty("text", text);
        payload.addProperty("complete", false);
        command("SAVE_NODE", payload);
    }

    private JsonObject completeSaved(String projectId, String nodeId, String text) {
        var payload = new JsonObject();
        payload.addProperty("projectId", projectId);
        payload.addProperty("nodeId", nodeId);
        payload.addProperty("text", text);
        payload.addProperty("complete", true);
        payload.addProperty("scriptReviewed", true);
        return command("SAVE_NODE", payload);
    }

    private void completeNode(String projectId, String nodeId, String text) {
        saveDraft(projectId, nodeId, text);
        completeSaved(projectId, nodeId, text);
    }

    private void syncCharacters(String projectId) {
        var payload = new JsonObject();
        payload.addProperty("projectId", projectId);
        command("SYNC_SCRIPT_CHARACTERS", payload);
    }

    private void failSyncCharacters(String projectId, int status) {
        var payload = new JsonObject();
        payload.addProperty("projectId", projectId);
        assertEquals(status, fails("SYNC_SCRIPT_CHARACTERS", payload).getStatus());
    }

    private String addAsset(String projectId, String id, String name, String type, byte[] bytes) throws Exception {
        var record = media.save(new MockMultipartFile("file", name, type, bytes));
        var asset = new JsonObject();
        asset.addProperty("id", id);
        asset.addProperty("name", name);
        asset.addProperty("type", type);
        asset.addProperty("size", record.getByteSize());
        asset.addProperty("fileRef", "/api/v1/files/" + record.getId());
        asset.addProperty("sha256", record.getSha256());
        asset.addProperty("projectId", projectId);
        asset.addProperty("source", "人工上传");
        asset.addProperty("createdAt", "2026-12-20T00:00:00Z");
        var payload = new JsonObject();
        payload.add("asset", asset);
        command("ADD_ASSET", payload);
        return id;
    }

    private void updateAsset(String assetId, String status, String note) {
        var payload = new JsonObject();
        payload.addProperty("assetId", assetId);
        payload.add("tags", new JsonArray());
        payload.addProperty("rightsStatus", status);
        payload.addProperty("rightsNote", note);
        command("UPDATE_ASSET_METADATA", payload);
    }

    private String createImageCandidate(String projectId) throws Exception {
        String suffix = UUID.randomUUID().toString().replace("-", "").substring(0, 8);
        String needId = "img_need_" + suffix, batchId = "img_batch_" + suffix, assetId = "img_asset_" + suffix, candidateId = "img_cand_" + suffix;
        var need = new JsonObject();
        need.addProperty("projectId", projectId);
        need.addProperty("id", needId);
        need.addProperty("title", "角色视图素材");
        need.addProperty("productionNodeId", "N29");
        command("CREATE_VISUAL_NEED", need);
        var batch = new JsonObject();
        batch.addProperty("projectId", projectId);
        batch.addProperty("id", batchId);
        batch.addProperty("needId", needId);
        batch.addProperty("mediaKind", "IMAGE");
        batch.addProperty("prompt", "角色视图素材");
        batch.addProperty("externalModel", "fixture");
        batch.add("parameters", new JsonObject());
        batch.addProperty("budgetCents", 100);
        command("CREATE_VISUAL_BATCH", batch);
        addAsset(projectId, assetId, "portrait.png", "image/png", new byte[]{41, 42, 43, 44, (byte) suffix.hashCode()});
        var candidate = new JsonObject();
        candidate.addProperty("projectId", projectId);
        candidate.addProperty("id", candidateId);
        candidate.addProperty("batchId", batchId);
        candidate.addProperty("assetId", assetId);
        candidate.addProperty("costCents", 0);
        command("IMPORT_VISUAL_CANDIDATE", candidate);
        return candidateId;
    }

    private static JsonObject baseProfile(String id, long revision, String name, String appearance) {
        var profile = new JsonObject();
        profile.addProperty("id", id);
        profile.addProperty("revision", revision);
        profile.addProperty("name", name);
        profile.addProperty("ageGroup", "青年");
        profile.add("voiceTraits", new JsonArray());
        profile.addProperty("faceShape", "鹅蛋脸");
        profile.addProperty("appearance", appearance);
        profile.add("tags", new JsonArray());
        profile.addProperty("voiceRoleId", "");
        profile.addProperty("voiceVersion", "");
        profile.addProperty("portraitAssetId", "");
        profile.addProperty("sourceUrl", "");
        profile.addProperty("rightsNote", "");
        profile.addProperty("voiceAllowed", false);
        profile.addProperty("portraitAllowed", false);
        return profile;
    }

    private void saveProfile(JsonObject profile) {
        var payload = new JsonObject();
        payload.add("profile", profile);
        command("SAVE_CHARACTER_PROFILE", payload);
    }

    private static JsonObject importPayload(String projectId, String profileId, long profileRevision) {
        var payload = new JsonObject();
        payload.addProperty("projectId", projectId);
        payload.addProperty("profileId", profileId);
        payload.addProperty("profileRevision", profileRevision);
        return payload;
    }

    @Test
    void completingScriptNodesAutoCreatesAndUpdatesCharactersNeedsAndShotAssociations() {
        String projectId = createProject("auto_script");
        markPrerequisites(projectId, "N19", "N20", "N21");
        int assetsBefore = workspace.load().getAsJsonArray("assets").size();
        String n22 = """
                {"segments":[
                  {"id":"SEG01","action":"洞底认师，人物先看后拜。","dialogue":[{"speaker":"燕道士","text":"师父。"},{"speaker":"旁白","text":"山风穿洞。"}],"transition":"切到林青。"},
                  {"id":"SEG02","action":"林青提醒。","dialogue":[{"speaker":"林青","text":"小心。"},{"speaker":"燕道士","text":"走吧。"}],"transition":"切到远景。"}
                ],"claims":[],"sourceRefs":["原创"],"estimatedDurationMs":3000}
                """.strip();
        String n23 = """
                {"spokenScript":"第1集：洞底认师\\n燕道士：师父。\\n旁白：山风穿洞。\\n林青：小心。\\n燕道士：走吧。","pronunciationGuide":[],"timingEstimate":4,"previewRefs":[]}
                """.strip();
        String n24 = """
                {"shots":[
                  {"id":"S01","action":"燕道士抬头。","framing":"中景","durationMs":1200,"source":"生成","transition":"切到林青","prompt":"洞底冷光。","dialogue":[{"line":1,"speaker":"燕道士","text":"师父。"},{"line":2,"speaker":"旁白","text":"山风穿洞。"}],"performance":[{"actor":"老周","cue":"听到脚步","action":"从暗处转身"}]},
                  {"id":"S02","action":"林青提醒。","framing":"近景","durationMs":1600,"source":"生成","transition":"切到远景","prompt":"洞口微光。","dialogue":[{"line":3,"speaker":"林青","text":"小心。"},{"line":4,"speaker":"燕道士","text":"走吧。"}],"performance":[{"actor":"燕道士","cue":"林青说完","action":"收剑转身"},{"actor":"老周","cue":"听到动静","action":"抬手示意"}]}
                ],"assetNeeds":[],"styleGuideRef":"洞底冷光","animaticRef":"不适用：隔离测试","hardShotTest":"不适用：隔离测试"}
                """.strip();

        saveDraft(projectId, "N22", n22);
        long beforeN22Complete = version();
        var afterN22 = completeSaved(projectId, "N22", n22);
        assertEquals(beforeN22Complete + 1, afterN22.get("version").getAsLong());
        var savedProject = findProject(afterN22, projectId);
        assertEquals("COMPLETED", savedProject.getAsJsonObject("nodes").getAsJsonObject("N22").get("status").getAsString());
        assertEquals(n22, savedProject.getAsJsonObject("nodes").getAsJsonObject("N22").get("output").getAsString());
        var w22 = savedProject.getAsJsonObject("visualWorkbench");
        assertNotNull(w22);
        assertEquals(2, w22.getAsJsonArray("characters").size());
        assertEquals(2, w22.getAsJsonArray("needs").size());
        var yan = characterByName(projectId, "燕道士");
        String yanId = yan.get("id").getAsString();
        assertEquals("燕道士", yan.get("name").getAsString());
        assertEquals("", yan.get("description").getAsString());
        assertEquals(0, yan.get("revision").getAsInt());
        assertTrue(yan.getAsJsonObject("views").size() == 0);
        var yanRole = yan.getAsJsonObject("scriptRole");
        assertEquals("燕道士", yanRole.get("name").getAsString());
        assertEquals(0, yanRole.get("lineCount").getAsInt());
        assertTrue(yanRole.getAsJsonArray("shotIds").isEmpty());
        String yanNeedId = yanRole.get("needId").getAsString();
        var yanNeed = findById(w22.getAsJsonArray("needs"), yanNeedId);
        assertEquals("人物选型 · 燕道士", yanNeed.get("title").getAsString());
        assertEquals("", yanNeed.get("description").getAsString());
        assertEquals("N27", yanNeed.get("productionNodeId").getAsString());
        assertEquals("STILL", yanNeed.get("motionIntent").getAsString());
        assertEquals(0, yanNeed.get("revision").getAsInt());
        assertFalse(yanNeed.get("createdAt").getAsString().isBlank());
        assertFalse(yan.has("profileId"));
        assertFalse(yan.has("portraitAllowed"));
        assertFalse(yan.has("voiceAllowed"));
        var lin = characterByName(projectId, "林青");
        String linId = lin.get("id").getAsString();
        assertEquals(0, lin.getAsJsonObject("scriptRole").get("lineCount").getAsInt());
        assertTrue(lin.getAsJsonObject("scriptRole").getAsJsonArray("shotIds").isEmpty());
        String linNeedId = lin.getAsJsonObject("scriptRole").get("needId").getAsString();
        assertEquals("人物选型 · 林青", findById(w22.getAsJsonArray("needs"), linNeedId).get("title").getAsString());
        assertNull(findByName(w22.getAsJsonArray("characters"), "旁白"));
        assertFalse(savedProject.has("voiceCast"));
        assertEquals(assetsBefore, afterN22.getAsJsonArray("assets").size());
        assertTrue(w22.getAsJsonArray("batches").isEmpty());
        assertTrue(w22.getAsJsonArray("candidates").isEmpty());
        assertTrue(w22.getAsJsonArray("placements").isEmpty());
        assertTrue(w22.getAsJsonArray("uses").isEmpty());
        assertFalse(savedProject.getAsJsonObject("nodes").getAsJsonObject("N27").has("visualInputRevision"));

        saveDraft(projectId, "N23", n23);
        long beforeN23Complete = version();
        var afterN23 = completeSaved(projectId, "N23", n23);
        assertEquals(beforeN23Complete + 1, afterN23.get("version").getAsLong());
        var w23 = findProject(afterN23, projectId).getAsJsonObject("visualWorkbench");
        assertEquals(2, w23.getAsJsonArray("characters").size());
        assertEquals(2, w23.getAsJsonArray("needs").size());
        yan = characterByName(projectId, "燕道士");
        assertEquals(yanId, yan.get("id").getAsString());
        assertEquals(yanNeedId, yan.getAsJsonObject("scriptRole").get("needId").getAsString());
        assertEquals(2, yan.getAsJsonObject("scriptRole").get("lineCount").getAsInt());
        assertTrue(yan.getAsJsonObject("scriptRole").getAsJsonArray("shotIds").isEmpty());
        assertEquals(0, yan.get("revision").getAsInt());
        lin = characterByName(projectId, "林青");
        assertEquals(linId, lin.get("id").getAsString());
        assertEquals(linNeedId, lin.getAsJsonObject("scriptRole").get("needId").getAsString());
        assertEquals("林青", lin.getAsJsonObject("scriptRole").get("name").getAsString());
        assertEquals(1, lin.getAsJsonObject("scriptRole").get("lineCount").getAsInt());
        assertTrue(lin.getAsJsonObject("scriptRole").getAsJsonArray("shotIds").isEmpty());
        assertNull(findByName(w23.getAsJsonArray("characters"), "旁白"));

        saveDraft(projectId, "N24", n24);
        long beforeN24Complete = version();
        var afterN24 = completeSaved(projectId, "N24", n24);
        assertEquals(beforeN24Complete + 1, afterN24.get("version").getAsLong());
        var w24 = findProject(afterN24, projectId).getAsJsonObject("visualWorkbench");
        assertEquals(3, w24.getAsJsonArray("characters").size());
        assertEquals(3, w24.getAsJsonArray("needs").size());
        yan = characterByName(projectId, "燕道士");
        assertEquals(yanId, yan.get("id").getAsString());
        assertEquals(2, yan.getAsJsonObject("scriptRole").get("lineCount").getAsInt());
        assertEquals(jsonArray("S01", "S02"), yan.getAsJsonObject("scriptRole").getAsJsonArray("shotIds"));
        assertEquals(yanNeedId, yan.getAsJsonObject("scriptRole").get("needId").getAsString());
        lin = characterByName(projectId, "林青");
        assertEquals(linId, lin.get("id").getAsString());
        assertEquals(1, lin.getAsJsonObject("scriptRole").get("lineCount").getAsInt());
        assertEquals(jsonArray("S02"), lin.getAsJsonObject("scriptRole").getAsJsonArray("shotIds"));
        assertEquals(linNeedId, lin.getAsJsonObject("scriptRole").get("needId").getAsString());
        var zhou = characterByName(projectId, "老周");
        assertEquals(0, zhou.getAsJsonObject("scriptRole").get("lineCount").getAsInt());
        assertEquals(jsonArray("S01", "S02"), zhou.getAsJsonObject("scriptRole").getAsJsonArray("shotIds"));
        assertTrue(zhou.getAsJsonObject("views").size() == 0);
        String zhouNeedId = zhou.getAsJsonObject("scriptRole").get("needId").getAsString();
        assertEquals("人物选型 · 老周", findById(w24.getAsJsonArray("needs"), zhouNeedId).get("title").getAsString());
        assertNull(findByName(w24.getAsJsonArray("characters"), "旁白"));
        assertNull(findByName(w24.getAsJsonArray("characters"), "画外音"));

        long beforeRepeat = version();
        var repeated = completeSaved(projectId, "N24", n24);
        assertEquals(beforeRepeat + 1, repeated.get("version").getAsLong());
        var repeatedW = findProject(repeated, projectId).getAsJsonObject("visualWorkbench");
        assertEquals(w24, repeatedW, "重复完成与自动同步必须幂等");
        assertEquals(assetsBefore, repeated.getAsJsonArray("assets").size());
        assertFalse(findProject(repeated, projectId).has("voiceCast"));
    }

    @Test
    void manualSyncPrefersDraftOverOutputFallsBackOnlyWhenBlankAndHasNoFlowSideEffects() {
        String projectId = createProject("manual_script");
        String n22Draft = "旧稿角色甲：草稿优先。\n旁白：风声。";
        String n22Output = "{\"segments\":[{\"id\":\"SEG01\",\"action\":\"动作\",\"transition\":\"转场\",\"dialogue\":[{\"speaker\":\"输出角色乙\",\"text\":\"不应读取。\"}]}]}";
        String n23Draft = "旧稿角色甲：第一句。\n旧稿角色甲：第二句。\n旁白：噪音。";
        String n23Output = "{\"spokenScript\":\"输出角色乙：不应采用。\",\"pronunciationGuide\":[],\"timingEstimate\":1,\"previewRefs\":[]}";
        String n24Output = """
                {"shots":[
                  {"id":"S02","dialogue":[{"line":1,"speaker":"旧稿角色甲","text":"第一句。"}],
                   "performance":[{"actor":"旧稿角色甲","cue":"cue","action":"动作"},{"actor":"无台词角色丙","cue":"cue","action":"动作"}]}
                ]}
                """.strip();
        mutateState(state -> {
            var nodes = findProject(state, projectId).getAsJsonObject("nodes");
            var n22 = nodes.getAsJsonObject("N22");
            n22.addProperty("draft", n22Draft);
            n22.addProperty("output", n22Output);
            var n23 = nodes.getAsJsonObject("N23");
            n23.addProperty("draft", n23Draft);
            n23.addProperty("output", n23Output);
            var n24 = nodes.getAsJsonObject("N24");
            n24.addProperty("draft", "");
            n24.addProperty("output", n24Output);
            var n27 = nodes.getAsJsonObject("N27");
            n27.addProperty("status", "COMPLETED");
            n27.addProperty("draft", "旧产物");
            n27.addProperty("output", "旧产物");
            n27.addProperty("revision", 3);
        });
        var beforeState = workspace.load();
        int assetsBefore = beforeState.getAsJsonArray("assets").size();
        int tasksBefore = beforeState.getAsJsonArray("tasks").size();
        int ledgerBefore = beforeState.getAsJsonArray("ledger").size();
        var beforeProject = findProject(beforeState, projectId);
        var nodesBefore = beforeProject.getAsJsonObject("nodes").deepCopy();
        var approvalsBefore = beforeProject.getAsJsonObject("approvals").deepCopy();
        assertFalse(beforeProject.has("voiceCast"));
        long beforeVersion = version();
        syncCharacters(projectId);
        var afterState = workspace.load();
        assertEquals(beforeVersion + 1, afterState.get("version").getAsLong());
        assertEquals(assetsBefore, afterState.getAsJsonArray("assets").size());
        assertEquals(tasksBefore, afterState.getAsJsonArray("tasks").size());
        assertEquals(ledgerBefore, afterState.getAsJsonArray("ledger").size());
        var afterProject = findProject(afterState, projectId);
        assertEquals(nodesBefore, afterProject.getAsJsonObject("nodes"), "手动同步不得改写节点、状态或完成结果");
        assertEquals(approvalsBefore, afterProject.getAsJsonObject("approvals"));
        assertFalse(afterProject.has("voiceCast"));
        var w = afterProject.getAsJsonObject("visualWorkbench");
        assertEquals(2, w.getAsJsonArray("characters").size());
        assertEquals(2, w.getAsJsonArray("needs").size());
        var jia = characterByName(projectId, "旧稿角色甲");
        assertEquals(2, jia.getAsJsonObject("scriptRole").get("lineCount").getAsInt());
        assertEquals(jsonArray("S02"), jia.getAsJsonObject("scriptRole").getAsJsonArray("shotIds"));
        assertTrue(jia.getAsJsonObject("scriptRole").has("needId"));
        var bing = characterByName(projectId, "无台词角色丙");
        assertEquals(0, bing.getAsJsonObject("scriptRole").get("lineCount").getAsInt());
        assertEquals(jsonArray("S02"), bing.getAsJsonObject("scriptRole").getAsJsonArray("shotIds"));
        assertNull(findByName(w.getAsJsonArray("characters"), "输出角色乙"));
        assertNull(findByName(w.getAsJsonArray("characters"), "旁白"));
        assertTrue(w.getAsJsonArray("batches").isEmpty());
        assertTrue(w.getAsJsonArray("candidates").isEmpty());
        assertTrue(w.getAsJsonArray("placements").isEmpty());
        assertTrue(w.getAsJsonArray("uses").isEmpty());
        assertEquals("人物选型 · 旧稿角色甲", findById(w.getAsJsonArray("needs"), jia.getAsJsonObject("scriptRole").get("needId").getAsString()).get("title").getAsString());

        var workbenchBefore = workbench(projectId).deepCopy();
        var extra = new JsonObject();
        extra.addProperty("projectId", projectId);
        extra.addProperty("nodeId", "N22");
        assertEquals(400, fails("SYNC_SCRIPT_CHARACTERS", extra).getStatus(), "payload 仅接受 projectId");
        assertEquals(workbenchBefore, workbench(projectId));
        long staleVersion = version();
        var syncPayload = new JsonObject();
        syncPayload.addProperty("projectId", projectId);
        assertThrows(BusinessException.class, () -> workspace.execute(new WorkspaceCommand("SYNC_SCRIPT_CHARACTERS", syncPayload, staleVersion - 1)));
        assertEquals(workbenchBefore, workbench(projectId));

        var pause = new JsonObject();
        pause.addProperty("projectId", projectId);
        pause.addProperty("status", "PAUSED");
        command("SET_PROJECT_STATUS", pause);
        var pausedWorkbench = workbench(projectId).deepCopy();
        failSyncCharacters(projectId, 409);
        assertEquals(pausedWorkbench, workbench(projectId), "非活动作品不得同步");

        var missing = new JsonObject();
        missing.addProperty("projectId", "missing_" + UUID.randomUUID());
        assertEquals(404, fails("SYNC_SCRIPT_CHARACTERS", missing).getStatus());

        String emptyProject = createProject("empty_script");
        long emptyBefore = version();
        syncCharacters(emptyProject);
        assertEquals(emptyBefore + 1, version());
        assertFalse(project(emptyProject).has("visualWorkbench"), "没有可识别脚本角色时不得凭空创建视觉工作区");
    }

    @Test
    void existingManualAndRenamedCharactersAreReusedWithoutOverwritingManualData() throws Exception {
        String projectId = createProject("reuse_script");
        String frontCandidate = createImageCandidate(projectId);
        var manual = new JsonObject();
        manual.addProperty("projectId", projectId);
        manual.addProperty("id", "manual_yan");
        manual.addProperty("name", "燕道士");
        manual.addProperty("description", "手工角色描述");
        manual.add("views", json("{\"front\":\"" + frontCandidate + "\"}"));
        command("SAVE_VISUAL_CHARACTER", manual);
        String initialDraft = "燕道士：师父。\n林青：小心。";
        setNodeText(projectId, "N22", initialDraft, "");
        int needsBeforeSync = workbench(projectId).getAsJsonArray("needs").size();
        syncCharacters(projectId);
        var w = workbench(projectId);
        assertEquals(2, w.getAsJsonArray("characters").size());
        assertEquals(needsBeforeSync + 1, w.getAsJsonArray("needs").size());
        for (var raw : w.getAsJsonArray("needs")) {
            assertNotEquals("人物选型 · 燕道士", raw.getAsJsonObject().get("title").getAsString(), "既有手工角色不自动补建需求");
        }
        var manualChar = findById(w.getAsJsonArray("characters"), "manual_yan");
        assertEquals("手工角色描述", manualChar.get("description").getAsString());
        assertEquals(frontCandidate, manualChar.getAsJsonObject("views").get("front").getAsString());
        assertEquals(0, manualChar.get("revision").getAsInt());
        assertEquals("燕道士", manualChar.getAsJsonObject("scriptRole").get("name").getAsString());
        assertFalse(manualChar.getAsJsonObject("scriptRole").has("needId"), "既有手工角色不自动补建需求");
        var lin = characterByName(projectId, "林青");
        String linId = lin.get("id").getAsString();
        String linNeedId = lin.getAsJsonObject("scriptRole").get("needId").getAsString();
        assertEquals("人物选型 · 林青", findById(w.getAsJsonArray("needs"), linNeedId).get("title").getAsString());

        var rename = new JsonObject();
        rename.addProperty("projectId", projectId);
        rename.addProperty("id", linId);
        rename.addProperty("name", "林青·改名");
        rename.addProperty("description", "用户改写描述");
        rename.add("views", json("{\"front\":\"" + frontCandidate + "\"}"));
        command("SAVE_VISUAL_CHARACTER", rename);
        var renamed = findById(workbench(projectId).getAsJsonArray("characters"), linId);
        assertEquals("林青·改名", renamed.get("name").getAsString());
        assertEquals(1, renamed.get("revision").getAsInt());
        assertEquals("林青", renamed.getAsJsonObject("scriptRole").get("name").getAsString());

        String updatedN23 = "{\"spokenScript\":\"林青：第一句。\\n林青：第二句。\",\"pronunciationGuide\":[],\"timingEstimate\":2,\"previewRefs\":[]}";
        String updatedN24 = """
                {"shots":[
                  {"id":"S02","dialogue":[{"line":1,"speaker":"林青","text":"第一句。"},{"line":2,"speaker":"林青","text":"第二句。"}],
                   "performance":[{"actor":"林青","cue":"cue","action":"动作"}]}
                ]}
                """.strip();
        setNodeText(projectId, "N22", initialDraft, "");
        setNodeText(projectId, "N23", updatedN23, "");
        setNodeText(projectId, "N24", updatedN24, "");
        syncCharacters(projectId);
        var w2 = workbench(projectId);
        assertEquals(2, w2.getAsJsonArray("characters").size(), "改名后按 scriptRole.name 复用，不新建重复角色");
        assertEquals(needsBeforeSync + 1, w2.getAsJsonArray("needs").size(), "已有角色不重复建需求");
        var renamedAfter = findById(w2.getAsJsonArray("characters"), linId);
        assertEquals("林青·改名", renamedAfter.get("name").getAsString());
        assertEquals("用户改写描述", renamedAfter.get("description").getAsString());
        assertEquals(frontCandidate, renamedAfter.getAsJsonObject("views").get("front").getAsString());
        assertEquals(1, renamedAfter.get("revision").getAsInt(), "同步 scriptRole 不推高角色版本");
        assertEquals("林青", renamedAfter.getAsJsonObject("scriptRole").get("name").getAsString());
        assertEquals(2, renamedAfter.getAsJsonObject("scriptRole").get("lineCount").getAsInt());
        assertEquals(jsonArray("S02"), renamedAfter.getAsJsonObject("scriptRole").getAsJsonArray("shotIds"));
        assertEquals(linNeedId, renamedAfter.getAsJsonObject("scriptRole").get("needId").getAsString());
        var manualAfter = findById(w2.getAsJsonArray("characters"), "manual_yan");
        assertEquals("手工角色描述", manualAfter.get("description").getAsString());
        assertEquals(0, manualAfter.get("revision").getAsInt());
    }

    @Test
    void importProfileReusesPendingScriptCharacterAndKeepsAuthorizationAndViewValidation() throws Exception {
        String source = createProject("profile_src");
        String target = createProject("profile_dst");
        String prefix = "pr_" + UUID.randomUUID().toString().replace("-", "").substring(0, 8) + "_";
        String frontAsset = prefix + "front";
        addAsset(source, frontAsset, "front.png", "image/png", new byte[]{51, 52, 53, 54});
        updateAsset(frontAsset, "APPROVED", "允许跨作品复用");
        String profileId = prefix + "profile";
        var profile = baseProfile(profileId, 0, "燕道士", "青灰长袍");
        profile.addProperty("portraitAssetId", frontAsset);
        profile.add("portraitViews", json("{\"front\":\"" + frontAsset + "\"}"));
        profile.addProperty("portraitAllowed", true);
        profile.addProperty("rightsNote", "本人授权全部视图复用");
        saveProfile(profile);

        setNodeText(target, "N22", "燕道士：师父。\n旁白：山风。", "");
        syncCharacters(target);
        var pendingW = workbench(target);
        assertEquals(1, pendingW.getAsJsonArray("characters").size());
        var pending = pendingW.getAsJsonArray("characters").get(0).getAsJsonObject();
        String pendingId = pending.get("id").getAsString();
        String pendingNeedId = pending.getAsJsonObject("scriptRole").get("needId").getAsString();
        assertTrue(pending.getAsJsonObject("views").size() == 0);

        var invalidEmpty = new JsonObject();
        invalidEmpty.addProperty("projectId", target);
        invalidEmpty.addProperty("id", pendingId);
        invalidEmpty.addProperty("name", "燕道士");
        invalidEmpty.addProperty("description", "");
        invalidEmpty.add("views", new JsonObject());
        assertEquals(400, fails("SAVE_VISUAL_CHARACTER", invalidEmpty).getStatus(), "视图仍须通过原有非空与候选校验");
        assertEquals(pendingW, workbench(target), "视图校验失败不得改动待选型角色");

        var importedState = command("IMPORT_PROFILE_CHARACTER", importPayload(target, profileId, 1));
        var importedW = findProject(importedState, target).getAsJsonObject("visualWorkbench");
        assertEquals(1, importedW.getAsJsonArray("characters").size(), "同名个人档案应复用待选型角色而不是新建");
        assertNotNull(findById(importedW.getAsJsonArray("needs"), pendingNeedId), "待选型需求保留");
        assertTrue(importedW.getAsJsonArray("needs").size() >= 1);
        var imported = importedW.getAsJsonArray("characters").get(0).getAsJsonObject();
        assertEquals(pendingId, imported.get("id").getAsString(), "导入复用同一角色 ID");
        assertEquals("燕道士", imported.get("name").getAsString());
        assertEquals("青灰长袍", imported.get("description").getAsString());
        assertEquals(profileId, imported.get("profileId").getAsString());
        assertEquals(1, imported.get("profileRevision").getAsInt());
        assertEquals(1, imported.get("revision").getAsInt());
        String importedCandidate = imported.getAsJsonObject("views").get("front").getAsString();
        assertFalse(importedCandidate.isBlank());
        assertEquals(pendingNeedId, imported.getAsJsonObject("scriptRole").get("needId").getAsString());
        assertEquals("燕道士", imported.getAsJsonObject("scriptRole").get("name").getAsString());
        assertFalse(imported.has("portraitAllowed"));
        assertFalse(imported.has("voiceAllowed"));

        var invalidAuthorized = new JsonObject();
        invalidAuthorized.addProperty("projectId", target);
        invalidAuthorized.addProperty("id", pendingId);
        invalidAuthorized.addProperty("name", "燕道士·改");
        invalidAuthorized.addProperty("description", "人工另存");
        invalidAuthorized.add("views", json("{\"front\":\"" + importedCandidate + "\"}"));
        command("SAVE_VISUAL_CHARACTER", invalidAuthorized);
        var edited = findById(workbench(target).getAsJsonArray("characters"), pendingId);
        assertEquals("燕道士·改", edited.get("name").getAsString());
        assertEquals(2, edited.get("revision").getAsInt());
        assertEquals(pendingNeedId, edited.getAsJsonObject("scriptRole").get("needId").getAsString());
        assertEquals(profileId, edited.get("profileId").getAsString());

        int needsAfterImport = workbench(target).getAsJsonArray("needs").size();
        int assetsCount = workspace.load().getAsJsonArray("assets").size();
        int candidatesCount = workbench(target).getAsJsonArray("candidates").size();
        var repeat = command("IMPORT_PROFILE_CHARACTER", importPayload(target, profileId, 1));
        var repeatedW = findProject(repeat, target).getAsJsonObject("visualWorkbench");
        assertEquals(1, repeatedW.getAsJsonArray("characters").size());
        assertEquals(needsAfterImport, repeatedW.getAsJsonArray("needs").size());
        assertEquals(candidatesCount, repeatedW.getAsJsonArray("candidates").size());
        assertEquals(assetsCount, repeat.getAsJsonArray("assets").size());

        String unauthorizedTarget = createProject("profile_denied");
        String deniedProfileId = prefix + "denied";
        var denied = baseProfile(deniedProfileId, 0, "燕道士", "青衣");
        denied.addProperty("portraitAssetId", frontAsset);
        denied.add("portraitViews", json("{\"front\":\"" + frontAsset + "\"}"));
        denied.addProperty("portraitAllowed", false);
        saveProfile(denied);
        setNodeText(unauthorizedTarget, "N22", "燕道士：师父。", "");
        syncCharacters(unauthorizedTarget);
        var deniedBefore = workbench(unauthorizedTarget).deepCopy();
        assertEquals(409, fails("IMPORT_PROFILE_CHARACTER", importPayload(unauthorizedTarget, deniedProfileId, 1)).getStatus());
        assertEquals(deniedBefore, workbench(unauthorizedTarget), "授权不足时待选型角色保持不变");
    }

    @Test
    void legacyExplicitLinesAndInvalidStructuresAreConservative() {
        String projectId = createProject("legacy_script");
        String n22 = """
                第1集：旧稿
                场景：洞底
                旁白：山风呼啸。
                画外音：远处回声。
                音效：水声。
                - 列表角色：不要识别
                https://example.com：链接噪声
                林青：小心脚下。
                老周：天黑前回来。
                """.strip();
        String n23 = """
                第1集：旧稿
                林青：第一句。
                林青：第二句。
                旁白：旁白不算。
                老周：一句。
                """.strip();
        String n24 = "无台词客串：点了点头。\n场景：洞口";
        setNodeText(projectId, "N22", n22, "");
        setNodeText(projectId, "N23", n23, "");
        setNodeText(projectId, "N24", n24, "");
        syncCharacters(projectId);
        var w = workbench(projectId);
        Set<String> names = new HashSet<>();
        for (var raw : w.getAsJsonArray("characters")) names.add(raw.getAsJsonObject().get("name").getAsString());
        assertEquals(Set.of("林青", "老周", "无台词客串"), names);
        assertEquals(3, w.getAsJsonArray("needs").size());
        assertEquals(2, characterByName(projectId, "林青").getAsJsonObject("scriptRole").get("lineCount").getAsInt());
        assertEquals(1, characterByName(projectId, "老周").getAsJsonObject("scriptRole").get("lineCount").getAsInt());
        assertEquals(0, characterByName(projectId, "无台词客串").getAsJsonObject("scriptRole").get("lineCount").getAsInt());
        for (var raw : w.getAsJsonArray("characters")) {
            assertTrue(raw.getAsJsonObject().getAsJsonObject("scriptRole").getAsJsonArray("shotIds").isEmpty(),
                    "旧稿纯文本没有 N24 分镜结构时不得臆造镜头关联");
        }

        var beforeInvalid = workbench(projectId).deepCopy();
        setNodeText(projectId, "N22", "{\"segments\":[{\"id\":\"S01\",\"dialogue\":[{\"speaker\":7,\"text\":\"bad\"}]}]}", "");
        setNodeText(projectId, "N23", "{\"spokenScript\":123}", "");
        setNodeText(projectId, "N24", "{\"shots\":[{\"id\":\"S01\",\"dialogue\":[{\"speaker\":\"新角色\",\"text\":\"x\"}],\"performance\":[{\"actor\":7,\"cue\":\"c\",\"action\":\"a\"}]}]}", "");
        syncCharacters(projectId);
        assertEquals(beforeInvalid, workbench(projectId), "非法结构不得误建、覆盖或清空既有数据");

        setNodeText(projectId, "N22", "林青：再来一句。\n老周：再来一句。", "");
        setNodeText(projectId, "N23", "完全无效的草稿\n没有冒号", "");
        setNodeText(projectId, "N24", "{\"shots\":[{\"id\":\"S01\",\"dialogue\":\"bad\"}]}", "");
        syncCharacters(projectId);
        var afterInvalid = workbench(projectId);
        assertEquals(beforeInvalid, afterInvalid, "非法/空内容草稿不得抹掉既有行数或镜头关联");
    }

    @Test
    void deduplicatesSpeakersFiltersNarrationNoiseAndEnforcesLimits() {
        String projectId = createProject("limit_script");
        String longName = "长".repeat(81);
        StringBuilder script = new StringBuilder("第1集：限制测试\n");
        for (String noise : List.of("旁白", "画外音", "O.S.", "音效", "环境声", "字幕", "场景")) {
            script.append(noise).append("：过滤。\n");
        }
        script.append(longName).append("：过长角色。\n");
        script.append("角色01：第一句。\n角色01：第二句。\n 角色01 ：第三句。\n");
        for (int i = 2; i <= 60; i++) script.append(String.format(Locale.ROOT, "角色%02d：台词%d。\n", i, i));
        var n23 = new JsonObject();
        n23.addProperty("spokenScript", script.toString());
        n23.add("pronunciationGuide", new JsonArray());
        n23.addProperty("timingEstimate", 10);
        n23.add("previewRefs", new JsonArray());
        setNodeText(projectId, "N23", n23.toString(), "");
        syncCharacters(projectId);
        var w = workbench(projectId);
        assertEquals(ScriptCharacters.MAX_ROLES, w.getAsJsonArray("characters").size());
        assertEquals(ScriptCharacters.MAX_ROLES, w.getAsJsonArray("needs").size());
        Set<String> names = new HashSet<>();
        for (var raw : w.getAsJsonArray("characters")) names.add(raw.getAsJsonObject().get("name").getAsString());
        assertFalse(names.contains("旁白"));
        assertFalse(names.contains("画外音"));
        assertFalse(names.contains("O.S."));
        assertFalse(names.contains("音效"));
        assertFalse(names.contains("环境声"));
        assertFalse(names.contains("字幕"));
        assertFalse(names.contains("场景"));
        assertFalse(names.contains(longName));
        assertFalse(names.contains("角色51"));
        assertTrue(names.contains("角色01"));
        assertTrue(names.contains("角色50"));
        assertEquals(3, characterByName(projectId, "角色01").getAsJsonObject("scriptRole").get("lineCount").getAsInt());
        assertEquals(1, characterByName(projectId, "角色50").getAsJsonObject("scriptRole").get("lineCount").getAsInt());
        Set<String> ids = new HashSet<>();
        for (var raw : w.getAsJsonArray("characters")) ids.add(raw.getAsJsonObject().get("id").getAsString());
        assertEquals(ScriptCharacters.MAX_ROLES, ids.size());
        var before = workbench(projectId).deepCopy();
        syncCharacters(projectId);
        assertEquals(before, workbench(projectId), "重复同步必须幂等");
    }

    @Test
    void conflictsFailManualSyncButDoNotBreakAutomaticCompletion() {
        String conflicted = createProject("conflict_script");
        mutateState(state -> {
            var project = findProject(state, conflicted);
            var w = new JsonObject();
            w.addProperty("schemaVersion", 3);
            w.addProperty("revision", 0);
            w.add("needs", new JsonArray());
            w.add("batches", new JsonArray());
            w.add("candidates", new JsonArray());
            w.add("placements", new JsonArray());
            w.add("uses", new JsonArray());
            w.add("legacyAdoptions", new JsonArray());
            var chars = new JsonArray();
            for (String id : List.of("dup1", "dup2")) {
                var c = new JsonObject();
                c.addProperty("id", id);
                c.addProperty("name", "重复角色");
                c.addProperty("description", "");
                c.add("views", new JsonObject());
                c.addProperty("revision", 0);
                c.addProperty("updatedAt", "2026-12-20T00:00:00Z");
                chars.add(c);
            }
            w.add("characters", chars);
            project.add("visualWorkbench", w);
        });
        setNodeText(conflicted, "N22", "重复角色：台词。", "");
        var beforeConflict = workbench(conflicted).deepCopy();
        failSyncCharacters(conflicted, 409);
        assertEquals(beforeConflict, workbench(conflicted));

        markPrerequisites(conflicted, "N20", "N21");
        String validScript = "{\"segments\":[{\"id\":\"S01\",\"action\":\"角色抬头。\",\"dialogue\":[{\"speaker\":\"重复角色\",\"text\":\"台词。\"}],\"transition\":\"切镜。\"}],\"claims\":[],\"sourceRefs\":[\"原创\"],\"estimatedDurationMs\":1000}";
        saveDraft(conflicted, "N22", validScript);
        var completed = completeSaved(conflicted, "N22", validScript);
        var projectAfter = findProject(completed, conflicted);
        assertEquals("COMPLETED", projectAfter.getAsJsonObject("nodes").getAsJsonObject("N22").get("status").getAsString());
        assertEquals(validScript, projectAfter.getAsJsonObject("nodes").getAsJsonObject("N22").get("output").getAsString());
        assertEquals(beforeConflict, projectAfter.getAsJsonObject("visualWorkbench"), "自动同步冲突不得破坏完成保存或覆盖角色库");

        String renamedConflict = createProject("rename_conflict");
        mutateState(state -> {
            var project = findProject(state, renamedConflict);
            var w = new JsonObject();
            w.addProperty("schemaVersion", 3);
            w.addProperty("revision", 0);
            w.add("needs", new JsonArray());
            w.add("batches", new JsonArray());
            w.add("candidates", new JsonArray());
            w.add("placements", new JsonArray());
            w.add("uses", new JsonArray());
            w.add("legacyAdoptions", new JsonArray());
            var chars = new JsonArray();
            var c = new JsonObject();
            c.addProperty("id", "renamed");
            c.addProperty("name", "新名");
            c.addProperty("description", "");
            c.add("views", new JsonObject());
            c.addProperty("revision", 0);
            c.addProperty("updatedAt", "2026-12-20T00:00:00Z");
            var sr = new JsonObject();
            sr.addProperty("name", "旧名");
            sr.add("shotIds", new JsonArray());
            sr.addProperty("lineCount", 0);
            c.add("scriptRole", sr);
            chars.add(c);
            w.add("characters", chars);
            project.add("visualWorkbench", w);
        });
        setNodeText(renamedConflict, "N22", "新名：台词。", "");
        var beforeRenameConflict = workbench(renamedConflict).deepCopy();
        failSyncCharacters(renamedConflict, 409);
        assertEquals(beforeRenameConflict, workbench(renamedConflict));

        String invalidComplete = createProject("invalid_complete");
        markPrerequisites(invalidComplete, "N20", "N21");
        long beforeInvalidComplete = version();
        var invalidPayload = new JsonObject();
        invalidPayload.addProperty("projectId", invalidComplete);
        invalidPayload.addProperty("nodeId", "N22");
        invalidPayload.addProperty("text", "{\"segments\":[]}");
        invalidPayload.addProperty("complete", true);
        invalidPayload.addProperty("scriptReviewed", true);
        assertEquals(400, fails("SAVE_NODE", invalidPayload).getStatus());
        assertEquals(beforeInvalidComplete, version());
        assertFalse(project(invalidComplete).has("visualWorkbench"), "完成校验失败时不得自动建角色");
    }

    @Test
    void manualSyncCapacityFullFailsAtomicallyAndAutoConflictAllowsCompletion() {
        String needsFull = createProject("capacity_needs");
        markPrerequisites(needsFull, "N20", "N21");
        mutateState(state -> {
            var project = findProject(state, needsFull);
            var w = new JsonObject();
            w.addProperty("schemaVersion", 3);
            w.addProperty("revision", 0);
            var needs = new JsonArray();
            for (int i = 0; i < ScriptCharacters.MAX_NEEDS; i++) {
                var need = new JsonObject();
                need.addProperty("id", "cap_need_" + i);
                need.addProperty("title", "已有需求 " + i);
                need.addProperty("description", "");
                need.addProperty("productionNodeId", "N29");
                need.addProperty("revision", 0);
                need.addProperty("createdAt", "2026-12-20T00:00:00Z");
                needs.add(need);
            }
            w.add("needs", needs);
            w.add("batches", new JsonArray());
            w.add("candidates", new JsonArray());
            w.add("placements", new JsonArray());
            w.add("uses", new JsonArray());
            w.add("legacyAdoptions", new JsonArray());
            var chars = new JsonArray();
            var old = new JsonObject();
            old.addProperty("id", "cap_old_char");
            old.addProperty("name", "旧角色");
            old.addProperty("description", "手工资料");
            old.add("views", new JsonObject());
            old.addProperty("revision", 0);
            old.addProperty("updatedAt", "2026-12-20T00:00:00Z");
            chars.add(old);
            w.add("characters", chars);
            project.add("visualWorkbench", w);
        });
        setNodeText(needsFull, "N22", "旧角色：台词。\n新角色：台词。", "");
        var beforeNeedsFull = workbench(needsFull).deepCopy();
        long beforeManualFailure = version();
        var payload = new JsonObject();
        payload.addProperty("projectId", needsFull);
        var capacityError = assertThrows(BusinessException.class,
                () -> workspace.execute(new WorkspaceCommand("SYNC_SCRIPT_CHARACTERS", payload, beforeManualFailure)));
        assertEquals(409, capacityError.getStatus());
        assertTrue(capacityError.getMessage().contains("上限"));
        assertEquals(beforeManualFailure, version(), "容量不足失败不得推进版本");
        assertEquals(beforeNeedsFull, workbench(needsFull), "容量不足失败必须保持原子性，不能留下部分角色更新或新需求");

        String validScript = "{\"segments\":[{\"id\":\"S01\",\"action\":\"新角色抬头。\",\"dialogue\":[{\"speaker\":\"新角色\",\"text\":\"台词。\"}],\"transition\":\"切镜。\"}],\"claims\":[],\"sourceRefs\":[\"原创\"],\"estimatedDurationMs\":1000}";
        saveDraft(needsFull, "N22", validScript);
        var completed = completeSaved(needsFull, "N22", validScript);
        var projectAfter = findProject(completed, needsFull);
        assertEquals("COMPLETED", projectAfter.getAsJsonObject("nodes").getAsJsonObject("N22").get("status").getAsString());
        assertEquals(validScript, projectAfter.getAsJsonObject("nodes").getAsJsonObject("N22").get("output").getAsString());
        assertEquals(beforeNeedsFull, projectAfter.getAsJsonObject("visualWorkbench"),
                "自动同步容量冲突必须跳过且不得破坏完成保存或产生部分写入");

        String charsFull = createProject("capacity_chars");
        mutateState(state -> {
            var project = findProject(state, charsFull);
            var w = new JsonObject();
            w.addProperty("schemaVersion", 3);
            w.addProperty("revision", 0);
            w.add("needs", new JsonArray());
            w.add("batches", new JsonArray());
            w.add("candidates", new JsonArray());
            w.add("placements", new JsonArray());
            w.add("uses", new JsonArray());
            w.add("legacyAdoptions", new JsonArray());
            var chars = new JsonArray();
            for (int i = 0; i < ScriptCharacters.MAX_CHARACTERS; i++) {
                var c = new JsonObject();
                c.addProperty("id", "cap_char_" + i);
                c.addProperty("name", "占位角色" + i);
                c.addProperty("description", "");
                c.add("views", new JsonObject());
                c.addProperty("revision", 0);
                c.addProperty("updatedAt", "2026-12-20T00:00:00Z");
                chars.add(c);
            }
            w.add("characters", chars);
            project.add("visualWorkbench", w);
        });
        setNodeText(charsFull, "N22", "新角色：台词。", "");
        var beforeCharsFull = workbench(charsFull).deepCopy();
        failSyncCharacters(charsFull, 409);
        assertEquals(beforeCharsFull, workbench(charsFull), "角色库容量已满时不得静默成功或部分写入");
    }

    @Test
    void automaticSyncSkipsOverlongActorWithoutBreakingCompletion() {
        String projectId = createProject("long_actor");
        markPrerequisites(projectId, "N19", "N20", "N21");
        String n22 = "{\"segments\":[{\"id\":\"S01\",\"action\":\"角色抬头。\",\"dialogue\":[{\"speaker\":\"甲\",\"text\":\"你好。\"}],\"transition\":\"切镜。\"}],\"claims\":[],\"sourceRefs\":[\"原创\"],\"estimatedDurationMs\":1000}";
        String n23 = "{\"spokenScript\":\"甲：你好。\",\"pronunciationGuide\":[],\"timingEstimate\":1,\"previewRefs\":[]}";
        String longActor = "长".repeat(85);
        String n24 = "{\"shots\":[{\"id\":\"S01\",\"action\":\"甲抬头。\",\"framing\":\"中景\",\"durationMs\":1000,\"source\":\"生成\",\"transition\":\"切镜\",\"prompt\":\"冷光。\",\"dialogue\":[{\"line\":1,\"speaker\":\"甲\",\"text\":\"你好。\"}],\"performance\":[{\"actor\":\"" + longActor + "\",\"cue\":\"cue\",\"action\":\"动作\"}]}],\"assetNeeds\":[],\"styleGuideRef\":\"冷光\",\"animaticRef\":\"不适用：隔离测试\",\"hardShotTest\":\"不适用：隔离测试\"}";
        completeNode(projectId, "N22", n22);
        completeNode(projectId, "N23", n23);
        completeNode(projectId, "N24", n24);
        var p = project(projectId);
        assertEquals("COMPLETED", p.getAsJsonObject("nodes").getAsJsonObject("N24").get("status").getAsString());
        assertEquals(n24, p.getAsJsonObject("nodes").getAsJsonObject("N24").get("output").getAsString());
        var w = p.getAsJsonObject("visualWorkbench");
        assertEquals(1, w.getAsJsonArray("characters").size());
        var jia = characterByName(projectId, "甲");
        assertEquals(1, jia.getAsJsonObject("scriptRole").get("lineCount").getAsInt());
        assertEquals(jsonArray("S01"), jia.getAsJsonObject("scriptRole").getAsJsonArray("shotIds"));
        assertNull(findByName(w.getAsJsonArray("characters"), longActor));
    }

    private static JsonArray jsonArray(String... values) {
        var array = new JsonArray();
        for (String value : values) array.add(value);
        return array;
    }

    private static JsonObject findByName(JsonArray characters, String name) {
        for (var raw : characters) {
            if (raw != null && raw.isJsonObject() && name.equals(raw.getAsJsonObject().get("name").getAsString())) return raw.getAsJsonObject();
        }
        return null;
    }
}
