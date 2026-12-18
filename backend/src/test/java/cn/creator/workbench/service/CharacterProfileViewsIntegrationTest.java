package cn.creator.workbench.service;

import cn.creator.workbench.api.WorkspaceCommand;
import cn.creator.workbench.persistence.MediaRecord;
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

import static org.junit.jupiter.api.Assertions.*;

@SpringBootTest(properties = {"spring.datasource.url=jdbc:h2:mem:characterprofileviews;MODE=MySQL;DB_CLOSE_DELAY=-1"})
class CharacterProfileViewsIntegrationTest {
    @TempDir static Path files;
    @DynamicPropertySource static void properties(DynamicPropertyRegistry registry) { registry.add("workbench.files-dir", () -> files.toString()); }
    @Autowired WorkspaceService workspace;
    @Autowired MediaService media;
    @Autowired WorkspaceMapper mapper;
    @Autowired ComfyTemplates templates;

    private static JsonObject json(String value) { return JsonParser.parseString(value).getAsJsonObject(); }
    private static JsonArray arr(String value) { return JsonParser.parseString(value).getAsJsonArray(); }
    private long version() { return workspace.load().get("version").getAsLong(); }

    private void command(String type, JsonObject payload) {
        workspace.execute(new WorkspaceCommand(type, payload, version()));
    }

    private BusinessException fails(String type, JsonObject payload) {
        long before = version();
        var error = assertThrows(BusinessException.class, () -> workspace.execute(new WorkspaceCommand(type, payload.deepCopy(), before)));
        assertEquals(before, version(), "失败的命令不得推进工作区版本");
        return error;
    }

    private String createProject(String prefix) {
        String id = prefix + "_" + UUID.randomUUID().toString().replace("-", "").substring(0, 12);
        var payload = new JsonObject();
        payload.addProperty("id", id);
        payload.addProperty("title", "角色视图测试 " + id);
        command("CREATE_PROJECT", payload);
        return id;
    }

    private JsonObject project(String id) {
        for (var raw : workspace.load().getAsJsonArray("projects")) {
            var item = raw.getAsJsonObject();
            if (id.equals(item.get("id").getAsString())) return item;
        }
        throw new AssertionError("作品不存在：" + id);
    }

    private String addAsset(String projectId, String assetId, String name, String type, byte[] bytes) throws Exception {
        var record = media.save(new MockMultipartFile("file", name, type, bytes));
        var asset = new JsonObject();
        asset.addProperty("id", assetId);
        asset.addProperty("name", name);
        asset.addProperty("type", type);
        asset.addProperty("size", record.getByteSize());
        asset.addProperty("fileRef", "/api/v1/files/" + record.getId());
        asset.addProperty("sha256", record.getSha256());
        asset.addProperty("projectId", projectId);
        asset.addProperty("source", "人工上传");
        asset.addProperty("createdAt", "2026-12-18T00:00:00Z");
        var payload = new JsonObject();
        payload.add("asset", asset);
        command("ADD_ASSET", payload);
        return record.getSha256();
    }

    private void updateAsset(String assetId, String status, String note) {
        var payload = new JsonObject();
        payload.addProperty("assetId", assetId);
        payload.add("tags", new JsonArray());
        payload.addProperty("rightsStatus", status);
        payload.addProperty("rightsNote", note);
        command("UPDATE_ASSET_METADATA", payload);
    }

    private String reuseAsset(String assetId, String projectId) {
        var before = new HashSet<String>();
        for (var raw : workspace.load().getAsJsonArray("assets")) before.add(raw.getAsJsonObject().get("id").getAsString());
        var payload = new JsonObject();
        payload.addProperty("assetId", assetId);
        payload.addProperty("projectId", projectId);
        command("REUSE_ASSET", payload);
        String sourceRef = assetById(assetId).get("fileRef").getAsString();
        for (var raw : workspace.load().getAsJsonArray("assets")) {
            var item = raw.getAsJsonObject();
            if (projectId.equals(item.get("projectId").getAsString())
                    && sourceRef.equals(item.get("fileRef").getAsString())
                    && !before.contains(item.get("id").getAsString())) return item.get("id").getAsString();
        }
        throw new AssertionError("未找到复用后的本地素材");
    }

    private JsonObject assetById(String assetId) {
        for (var raw : workspace.load().getAsJsonArray("assets")) {
            var item = raw.getAsJsonObject();
            if (assetId.equals(item.get("id").getAsString())) return item;
        }
        throw new AssertionError("素材不存在：" + assetId);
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

    private static JsonObject views(String... pairs) {
        var object = new JsonObject();
        for (int i = 0; i < pairs.length; i += 2) object.addProperty(pairs[i], pairs[i + 1]);
        return object;
    }

    private void saveProfile(JsonObject profile) {
        var payload = new JsonObject();
        payload.add("profile", profile);
        command("SAVE_CHARACTER_PROFILE", payload);
    }

    private JsonObject storedProfile(String id) {
        for (var raw : workspace.load().getAsJsonArray("characterProfiles")) {
            var item = raw.getAsJsonObject();
            if (id.equals(item.get("id").getAsString())) return item;
        }
        throw new AssertionError("角色档案不存在：" + id);
    }

    private static JsonObject importPayload(String projectId, String profileId, long profileRevision) {
        var payload = new JsonObject();
        payload.addProperty("projectId", projectId);
        payload.addProperty("profileId", profileId);
        payload.addProperty("profileRevision", profileRevision);
        return payload;
    }

    private JsonObject workbench(String projectId) { return project(projectId).getAsJsonObject("visualWorkbench"); }

    private JsonObject findById(JsonArray list, String id) {
        for (var raw : list) {
            var item = raw.getAsJsonObject();
            if (id.equals(item.get("id").getAsString())) return item;
        }
        throw new AssertionError("记录不存在：" + id);
    }

    private JsonObject findCandidate(String projectId, String id) { return findById(workbench(projectId).getAsJsonArray("candidates"), id); }

    private void mutateState(java.util.function.Consumer<JsonObject> mutation) {
        var state = workspace.load();
        long stateVersion = state.get("version").getAsLong();
        mutation.accept(state);
        state.addProperty("version", stateVersion + 1);
        assertEquals(1, mapper.updateWorkspace("local", state.toString(), stateVersion));
    }

    @Test
    void profileViewsSaveValidationPreservesViewsAndAuthorizationBoundaries() throws Exception {
        String projectId = createProject("pv_src");
        String prefix = "pv_" + UUID.randomUUID().toString().replace("-", "").substring(0, 8) + "_";
        String root1 = prefix + "root1", root2 = prefix + "root2", pending = prefix + "pending", restricted = prefix + "restricted";
        addAsset(projectId, root1, "root1.png", "image/png", new byte[]{1, 2, 3, 4});
        addAsset(projectId, root2, "root2.jpg", "image/jpeg", new byte[]{5, 6, 7, 8});
        addAsset(projectId, pending, "pending.png", "image/png", new byte[]{9, 10, 11});
        addAsset(projectId, restricted, "restricted.png", "image/png", new byte[]{12, 13, 14});
        updateAsset(root1, "APPROVED", "允许本项目跨作品复用");
        updateAsset(root2, "APPROVED", "允许本项目跨作品复用");
        updateAsset(restricted, "RESTRICTED", "已撤回");

        String profileId = prefix + "profile";
        var create = baseProfile(profileId, 0, "多视图角色", "青灰长袍");
        create.addProperty("portraitAssetId", root1);
        create.add("portraitViews", views("front", root1, "side", root2));
        create.addProperty("portraitAllowed", true);
        create.addProperty("rightsNote", "本人授权全部肖像视图复用");
        saveProfile(create);
        var saved = storedProfile(profileId);
        assertEquals(1, saved.get("revision").getAsInt());
        assertEquals(root1, saved.get("portraitAssetId").getAsString());
        assertEquals(2, saved.getAsJsonObject("portraitViews").size());
        assertEquals(root1, saved.getAsJsonObject("portraitViews").get("front").getAsString());
        assertEquals(root2, saved.getAsJsonObject("portraitViews").get("side").getAsString());

        // 只修改原有属性且不提交 portraitViews 时，既有视图不能丢失。
        var rename = baseProfile(profileId, 1, "多视图角色改", "青灰长袍");
        rename.addProperty("portraitAssetId", root1);
        rename.addProperty("portraitAllowed", true);
        rename.addProperty("rightsNote", "本人授权全部肖像视图复用");
        saveProfile(rename);
        var renamed = storedProfile(profileId);
        assertEquals(2, renamed.get("revision").getAsInt());
        assertEquals("多视图角色改", renamed.get("name").getAsString());
        assertEquals(2, renamed.getAsJsonObject("portraitViews").size());
        assertEquals(root2, renamed.getAsJsonObject("portraitViews").get("side").getAsString());

        var partial = baseProfile(profileId, 2, "多视图角色改二", "青灰长袍");
        partial.remove("portraitAssetId");
        partial.addProperty("portraitAllowed", true);
        partial.addProperty("rightsNote", "本人授权全部肖像视图复用");
        saveProfile(partial);
        var partialSaved = storedProfile(profileId);
        assertEquals(3, partialSaved.get("revision").getAsInt());
        assertEquals(root1, partialSaved.get("portraitAssetId").getAsString());
        assertEquals(root1, partialSaved.getAsJsonObject("portraitViews").get("front").getAsString());
        assertEquals(root2, partialSaved.getAsJsonObject("portraitViews").get("side").getAsString());

        var mismatch = baseProfile(profileId, 3, "正面不一致", "青灰长袍");
        mismatch.addProperty("portraitAssetId", root1);
        mismatch.add("portraitViews", views("front", root2));
        mismatch.addProperty("portraitAllowed", true);
        mismatch.addProperty("rightsNote", "授权");
        assertEquals(400, fails("SAVE_CHARACTER_PROFILE", payload(mismatch)).getStatus());
        assertEquals(3, storedProfile(profileId).get("revision").getAsInt());

        var duplicate = baseProfile(profileId, 3, "重复视图", "青灰长袍");
        duplicate.addProperty("portraitAssetId", root1);
        duplicate.add("portraitViews", views("front", root1, "side", root1));
        duplicate.addProperty("portraitAllowed", true);
        duplicate.addProperty("rightsNote", "授权");
        assertEquals(400, fails("SAVE_CHARACTER_PROFILE", payload(duplicate)).getStatus());

        var pendingView = baseProfile(profileId, 3, "待授权视图", "青灰长袍");
        pendingView.addProperty("portraitAssetId", root1);
        pendingView.add("portraitViews", views("front", root1, "side", pending));
        pendingView.addProperty("portraitAllowed", true);
        pendingView.addProperty("rightsNote", "授权全部视图");
        assertEquals(409, fails("SAVE_CHARACTER_PROFILE", payload(pendingView)).getStatus());

        var restrictedView = baseProfile(profileId, 3, "已撤回视图", "青灰长袍");
        restrictedView.addProperty("portraitAssetId", root1);
        restrictedView.add("portraitViews", views("front", root1, "side", restricted));
        restrictedView.addProperty("portraitAllowed", true);
        restrictedView.addProperty("rightsNote", "授权全部视图");
        assertEquals(409, fails("SAVE_CHARACTER_PROFILE", payload(restrictedView)).getStatus());

        updateAsset(root1, "RESTRICTED", "根素材撤回");
        var rootRevoked = baseProfile(profileId, 3, "根素材撤回", "青灰长袍");
        rootRevoked.addProperty("portraitAssetId", root1);
        rootRevoked.add("portraitViews", views("front", root1));
        rootRevoked.addProperty("portraitAllowed", true);
        rootRevoked.addProperty("rightsNote", "授权");
        assertEquals(409, fails("SAVE_CHARACTER_PROFILE", payload(rootRevoked)).getStatus());
        updateAsset(root1, "APPROVED", "允许本项目跨作品复用");

        for (String field : List.of("faceLandmarks", "identityEmbedding")) {
            var badField = baseProfile(prefix + "bad_" + field, 0, "禁止字段", "描述");
            badField.addProperty(field, "raw-data");
            assertEquals(400, fails("SAVE_CHARACTER_PROFILE", payload(badField)).getStatus());
        }

        String sideProfileId = prefix + "side_profile";
        var sideOnly = baseProfile(sideProfileId, 0, "仅侧面角色", "青衣");
        sideOnly.add("portraitViews", views("side", root2));
        sideOnly.addProperty("portraitAllowed", true);
        sideOnly.addProperty("rightsNote", "仅侧面视图授权");
        saveProfile(sideOnly);
        var sideSaved = storedProfile(sideProfileId);
        assertEquals("", sideSaved.get("portraitAssetId").getAsString());
        assertEquals(root2, sideSaved.getAsJsonObject("portraitViews").get("side").getAsString());
    }

    private static JsonObject payload(JsonObject profile) {
        var payload = new JsonObject();
        payload.add("profile", profile);
        return payload;
    }

    @Test
    void importProfileCharacterCreatesLocalAssetsAndCandidatesIdempotently() throws Exception {
        String source = createProject("imp_src"), target = createProject("imp_dst");
        String prefix = "imp_" + UUID.randomUUID().toString().replace("-", "").substring(0, 8) + "_";
        String frontId = prefix + "front", sideId = prefix + "side";
        String frontSha = addAsset(source, frontId, "front.png", "image/png", new byte[]{21, 22, 23});
        String sideSha = addAsset(source, sideId, "side.jpg", "image/jpeg", new byte[]{24, 25, 26});
        updateAsset(frontId, "APPROVED", "允许跨作品复用");
        updateAsset(sideId, "APPROVED", "允许跨作品复用");
        String profileId = prefix + "profile";
        var profile = baseProfile(profileId, 0, "燕道士", "青灰长袍，束发");
        profile.addProperty("portraitAssetId", frontId);
        profile.add("portraitViews", views("front", frontId, "side", sideId));
        profile.addProperty("portraitAllowed", true);
        profile.addProperty("rightsNote", "本人授权全部视图跨作品复用");
        saveProfile(profile);

        long beforeVersion = version();
        var beforeProject = project(target).deepCopy();
        int beforeTasks = workspace.load().getAsJsonArray("tasks").size();
        command("IMPORT_PROFILE_CHARACTER", importPayload(target, profileId, 1));
        assertEquals(beforeVersion + 1, version());
        var after = project(target);
        assertEquals(beforeProject.getAsJsonObject("nodes"), after.getAsJsonObject("nodes"), "导入不得修改节点状态");
        assertEquals(beforeTasks, workspace.load().getAsJsonArray("tasks").size(), "导入不得伪造任务");
        var w = after.getAsJsonObject("visualWorkbench");
        assertEquals(1, w.getAsJsonArray("characters").size());
        var character = w.getAsJsonArray("characters").get(0).getAsJsonObject();
        assertEquals(profileId, character.get("id").getAsString());
        assertEquals("燕道士", character.get("name").getAsString());
        assertEquals("青灰长袍，束发", character.get("description").getAsString());
        assertEquals(profileId, character.get("profileId").getAsString());
        assertEquals(1, character.get("profileRevision").getAsInt());
        assertEquals(0, character.get("revision").getAsInt());
        var characterViews = character.getAsJsonObject("views");
        assertEquals(2, characterViews.size());
        String frontCandidateId = characterViews.get("front").getAsString();
        String sideCandidateId = characterViews.get("side").getAsString();
        assertNotEquals(frontCandidateId, sideCandidateId);
        for (String[] pair : List.of(new String[]{"front", frontId, frontSha, frontCandidateId}, new String[]{"side", sideId, sideSha, sideCandidateId})) {
            String view = pair[0], sourceAssetId = pair[1], sha = pair[2], candidateId = pair[3];
            var candidate = findCandidate(target, candidateId);
            assertEquals("IMAGE", candidate.get("mediaKind").getAsString());
            assertEquals("PENDING", candidate.get("status").getAsString());
            assertEquals(0, candidate.get("costCents").getAsLong());
            assertEquals(sha, candidate.get("sha256").getAsString());
            var origin = candidate.getAsJsonObject("profileOrigin");
            assertEquals(profileId, origin.get("profileId").getAsString());
            assertEquals(1, origin.get("profileRevision").getAsInt());
            assertEquals(sourceAssetId, origin.get("profileAssetId").getAsString());
            assertEquals(view, origin.get("view").getAsString());
            var sourceAsset = assetById(sourceAssetId);
            assertEquals(sourceAsset.get("fileRef").getAsString(), candidate.get("fileRef").getAsString());
            var localAsset = assetById(candidate.get("assetId").getAsString());
            assertEquals(target, localAsset.get("projectId").getAsString(), "候选应引用目标作品的本地素材");
            assertEquals(sourceAssetId, localAsset.get("originAssetId").getAsString());
            assertEquals(sourceAsset.get("fileRef").getAsString(), localAsset.get("fileRef").getAsString());
            assertEquals(sha, localAsset.get("sha256").getAsString());
            assertEquals("APPROVED", localAsset.get("rightsStatus").getAsString());
        }
        assertEquals(source, assetById(frontId).get("projectId").getAsString(), "来源素材归属不变");

        int characterCount = w.getAsJsonArray("characters").size();
        int candidateCount = w.getAsJsonArray("candidates").size();
        int assetCount = workspace.load().getAsJsonArray("assets").size();
        int batchCount = w.getAsJsonArray("batches").size();
        int needCount = w.getAsJsonArray("needs").size();
        command("IMPORT_PROFILE_CHARACTER", importPayload(target, profileId, 1));
        var repeated = project(target).getAsJsonObject("visualWorkbench");
        assertEquals(characterCount, repeated.getAsJsonArray("characters").size(), "重复导入同版不得重复创建角色");
        assertEquals(candidateCount, repeated.getAsJsonArray("candidates").size(), "重复导入同版不得重复创建候选");
        assertEquals(assetCount, workspace.load().getAsJsonArray("assets").size(), "重复导入同版不得重复创建素材");
        assertEquals(batchCount, repeated.getAsJsonArray("batches").size());
        assertEquals(needCount, repeated.getAsJsonArray("needs").size());
        assertEquals(0, repeated.getAsJsonArray("characters").get(0).getAsJsonObject().get("revision").getAsInt());

        assertEquals(409, fails("IMPORT_PROFILE_CHARACTER", importPayload(target, profileId, 2)).getStatus());
        assertEquals(409, fails("IMPORT_PROFILE_CHARACTER", importPayload(target, "missing_profile", 1)).getStatus());
        var invalidRevision = importPayload(target, profileId, 0);
        assertEquals(400, fails("IMPORT_PROFILE_CHARACTER", invalidRevision).getStatus());
        var stringRevision = importPayload(target, profileId, 1);
        stringRevision.addProperty("profileRevision", "1");
        assertEquals(400, fails("IMPORT_PROFILE_CHARACTER", stringRevision).getStatus());

        String draftProfileId = prefix + "draft";
        var draft = baseProfile(draftProfileId, 0, "未授权档案", "青衣");
        draft.addProperty("portraitAssetId", frontId);
        saveProfile(draft);
        assertEquals(409, fails("IMPORT_PROFILE_CHARACTER", importPayload(target, draftProfileId, 1)).getStatus());

        String duplicateNameId = prefix + "duplicate_name";
        var duplicateName = baseProfile(duplicateNameId, 0, "燕道士", "同名角色");
        duplicateName.addProperty("portraitAssetId", frontId);
        duplicateName.addProperty("portraitAllowed", true);
        duplicateName.addProperty("rightsNote", "授权复用");
        saveProfile(duplicateName);
        assertEquals(400, fails("IMPORT_PROFILE_CHARACTER", importPayload(target, duplicateNameId, 1)).getStatus());
        assertEquals(characterCount, project(target).getAsJsonObject("visualWorkbench").getAsJsonArray("characters").size());
    }

    @Test
    void batchCreationAndSubmissionValidateFrozenProfileVersionRightsAndAssets() throws Exception {
        String source = createProject("h3p_src"), target = createProject("h3p_dst");
        String prefix = "h3p_" + UUID.randomUUID().toString().replace("-", "").substring(0, 8) + "_";
        String frontId = prefix + "front", sideId = prefix + "side", expressionId = prefix + "expression";
        addAsset(source, frontId, "front.png", "image/png", new byte[]{31, 32, 33});
        addAsset(source, sideId, "side.png", "image/png", new byte[]{34, 35, 36});
        addAsset(source, expressionId, "expression.png", "image/png", new byte[]{37, 38, 39});
        for (String assetId : List.of(frontId, sideId, expressionId)) updateAsset(assetId, "APPROVED", "允许跨作品复用");
        String profileId = prefix + "profile";
        var profile = baseProfile(profileId, 0, "燕道士", "青灰长袍");
        profile.addProperty("portraitAssetId", frontId);
        profile.add("portraitViews", views("front", frontId, "side", sideId));
        profile.addProperty("portraitAllowed", true);
        profile.addProperty("rightsNote", "授权全部视图");
        saveProfile(profile);

        var needPayload = new JsonObject();
        needPayload.addProperty("projectId", target);
        needPayload.addProperty("id", "need_profile");
        needPayload.addProperty("title", "角色镜头");
        needPayload.addProperty("productionNodeId", "N27");
        command("CREATE_VISUAL_NEED", needPayload);
        command("IMPORT_PROFILE_CHARACTER", importPayload(target, profileId, 1));
        var character = workbench(target).getAsJsonArray("characters").get(0).getAsJsonObject();
        String characterId = character.get("id").getAsString();
        String frontCandidate = character.getAsJsonObject("views").get("front").getAsString();
        String sideCandidate = character.getAsJsonObject("views").get("side").getAsString();

        command("CREATE_VISUAL_BATCH", localBatchPayload(target, "batch_p1", frontCandidate, characterId));
        var batch1 = findById(workbench(target).getAsJsonArray("batches"), "batch_p1");
        var snapshot = batch1.getAsJsonArray("references").get(0).getAsJsonObject().getAsJsonObject("characterSnapshot");
        assertEquals(profileId, snapshot.get("profileId").getAsString());
        assertEquals(1, snapshot.get("profileRevision").getAsInt());

        // 不能裸 candidateId 绕过角色视图与档案校验。
        var bare = localBatchPayload(target, "batch_bare", frontCandidate, null);
        assertEquals(400, fails("CREATE_VISUAL_BATCH", bare).getStatus());
        var bareGuide = localBatchPayload(target, "batch_guide", null, null);
        bareGuide.add("references", new JsonArray());
        bareGuide.add("guides", arr("[{\"kind\":\"IMAGE\",\"candidateId\":\"" + frontCandidate + "\",\"frameIndex\":0}]"));
        assertEquals(400, fails("CREATE_VISUAL_BATCH", bareGuide).getStatus());
        var nonLocal = new JsonObject();
        nonLocal.addProperty("projectId", target);
        nonLocal.addProperty("id", "batch_api");
        nonLocal.addProperty("needId", "need_profile");
        nonLocal.addProperty("mediaKind", "VIDEO");
        nonLocal.addProperty("prompt", "裸候选引用");
        nonLocal.addProperty("externalModel", "fixture");
        nonLocal.add("parameters", new JsonObject());
        nonLocal.addProperty("budgetCents", 0);
        nonLocal.add("references", arr("[{\"candidateId\":\"" + frontCandidate + "\",\"role\":\"FIRST_FRAME\"}]"));
        assertEquals(400, fails("CREATE_VISUAL_BATCH", nonLocal).getStatus());

        var plan1 = buildPlan(target, "batch_p1");
        assertNotNull(plan1);
        var planPayload1 = new JsonObject();
        planPayload1.add("references", plan1.images.deepCopy());
        assertDoesNotThrow(() -> H3ReferenceBuilder.revalidate(workspace.load(), project(target), planPayload1.deepCopy(), media, null));

        // 档案升版未显式重导：新批次、排队提交前复核都必须拒绝。
        var upgraded = baseProfile(profileId, 1, "燕道士·新", "青灰长袍");
        upgraded.addProperty("portraitAssetId", frontId);
        upgraded.add("portraitViews", views("front", frontId, "side", sideId, "expression", expressionId));
        upgraded.addProperty("portraitAllowed", true);
        upgraded.addProperty("rightsNote", "授权全部视图");
        saveProfile(upgraded);
        assertEquals(409, fails("CREATE_VISUAL_BATCH", localBatchPayload(target, "batch_stale", frontCandidate, characterId)).getStatus());
        assertEquals(409, assertThrows(BusinessException.class, () -> buildPlan(target, "batch_p1")).getStatus());
        assertEquals(409, assertThrows(BusinessException.class,
                () -> H3ReferenceBuilder.revalidate(workspace.load(), project(target), planPayload1.deepCopy(), media, null)).getStatus());
        assertEquals(409, fails("IMPORT_PROFILE_CHARACTER", importPayload(target, profileId, 1)).getStatus());

        // 显式重新导入新版本：更新原角色、保留旧候选与旧批次，旧批次快照失效。
        command("IMPORT_PROFILE_CHARACTER", importPayload(target, profileId, 2));
        var updatedCharacter = workbench(target).getAsJsonArray("characters").get(0).getAsJsonObject();
        assertEquals(1, workbench(target).getAsJsonArray("characters").size());
        assertEquals(2, updatedCharacter.get("profileRevision").getAsInt());
        assertEquals(1, updatedCharacter.get("revision").getAsInt());
        assertEquals(3, updatedCharacter.getAsJsonObject("views").size());
        String newFrontCandidate = updatedCharacter.getAsJsonObject("views").get("front").getAsString();
        assertNotEquals(frontCandidate, newFrontCandidate);
        assertNotNull(findCandidate(target, frontCandidate), "旧候选必须保留");
        assertNotNull(findById(workbench(target).getAsJsonArray("batches"), "batch_p1"), "旧批次必须保留");
        assertEquals(409, assertThrows(BusinessException.class, () -> buildPlan(target, "batch_p1")).getStatus());

        command("CREATE_VISUAL_BATCH", localBatchPayload(target, "batch_p2", newFrontCandidate, characterId));
        var plan2 = buildPlan(target, "batch_p2");
        var planPayload2 = new JsonObject();
        planPayload2.add("references", plan2.images.deepCopy());
        assertDoesNotThrow(() -> H3ReferenceBuilder.revalidate(workspace.load(), project(target), planPayload2.deepCopy(), media, null));

        // 素材授权撤回后：新建批次和提交前复核都拒绝。
        updateAsset(frontId, "RESTRICTED", "撤回授权");
        assertEquals(409, fails("CREATE_VISUAL_BATCH", localBatchPayload(target, "batch_revoked", newFrontCandidate, characterId)).getStatus());
        assertEquals(409, assertThrows(BusinessException.class, () -> buildPlan(target, "batch_p2")).getStatus());
        assertEquals(409, assertThrows(BusinessException.class,
                () -> H3ReferenceBuilder.revalidate(workspace.load(), project(target), planPayload2.deepCopy(), media, null)).getStatus());
        updateAsset(frontId, "APPROVED", "允许跨作品复用");

        // 来源素材记录被替换（校验值变化）同样必须拒绝。
        String originalFrontSha = assetById(frontId).get("sha256").getAsString();
        mutateState(state -> {
            for (var raw : state.getAsJsonArray("assets")) {
                var asset = raw.getAsJsonObject();
                if (frontId.equals(asset.get("id").getAsString())) asset.addProperty("sha256", "f".repeat(64));
            }
        });
        assertEquals(409, fails("CREATE_VISUAL_BATCH", localBatchPayload(target, "batch_replaced", newFrontCandidate, characterId)).getStatus());
        assertEquals(409, assertThrows(BusinessException.class, () -> buildPlan(target, "batch_p2")).getStatus());
        assertEquals(409, assertThrows(BusinessException.class,
                () -> H3ReferenceBuilder.revalidate(workspace.load(), project(target), planPayload2.deepCopy(), media, null)).getStatus());
        mutateState(state -> {
            for (var raw : state.getAsJsonArray("assets")) {
                var asset = raw.getAsJsonObject();
                if (frontId.equals(asset.get("id").getAsString())) asset.addProperty("sha256", originalFrontSha);
            }
        });
        assertDoesNotThrow(() -> H3ReferenceBuilder.revalidate(workspace.load(), project(target), planPayload2.deepCopy(), media, null));

        // 淘汰导入候选后不可再引用。
        var rejectPayload = new JsonObject();
        rejectPayload.addProperty("projectId", target);
        rejectPayload.addProperty("candidateId", newFrontCandidate);
        rejectPayload.addProperty("status", "REJECTED");
        command("SET_VISUAL_CANDIDATE_STATUS", rejectPayload);
        assertEquals(400, fails("CREATE_VISUAL_BATCH", localBatchPayload(target, "batch_rejected", newFrontCandidate, characterId)).getStatus());
        var restorePayload = rejectPayload.deepCopy();
        restorePayload.addProperty("status", "PENDING");
        command("SET_VISUAL_CANDIDATE_STATUS", restorePayload);

        // 旧角色编辑仍可保存且保留档案来源；已冻结的旧批次快照不变，需新建批次。
        var oldSnapshotBefore = findById(workbench(target).getAsJsonArray("batches"), "batch_p2")
                .getAsJsonArray("references").get(0).getAsJsonObject().get("characterSnapshot").deepCopy();
        var edit = new JsonObject();
        edit.addProperty("projectId", target);
        edit.addProperty("id", characterId);
        edit.addProperty("name", "燕道士·编辑");
        edit.addProperty("description", "编辑后的特征");
        edit.add("views", updatedCharacter.getAsJsonObject("views").deepCopy());
        command("SAVE_VISUAL_CHARACTER", edit);
        var edited = workbench(target).getAsJsonArray("characters").get(0).getAsJsonObject();
        assertEquals("燕道士·编辑", edited.get("name").getAsString());
        assertEquals(2, edited.get("revision").getAsInt());
        assertEquals(profileId, edited.get("profileId").getAsString());
        assertEquals(2, edited.get("profileRevision").getAsInt());
        assertEquals(oldSnapshotBefore, findById(workbench(target).getAsJsonArray("batches"), "batch_p2")
                .getAsJsonArray("references").get(0).getAsJsonObject().get("characterSnapshot"));
        assertEquals(409, assertThrows(BusinessException.class,
                () -> H3ReferenceBuilder.revalidate(workspace.load(), project(target), planPayload2.deepCopy(), media, null)).getStatus());

        command("CREATE_VISUAL_BATCH", localBatchPayload(target, "batch_p3", newFrontCandidate, characterId));
        var plan3 = buildPlan(target, "batch_p3");
        assertNotNull(plan3);
    }

    private static JsonObject localBatchPayload(String projectId, String id, String candidateId, String characterId) {
        var payload = new JsonObject();
        payload.addProperty("projectId", projectId);
        payload.addProperty("id", id);
        payload.addProperty("needId", "need_profile");
        payload.addProperty("mediaKind", "VIDEO");
        payload.addProperty("prompt", "角色 <Picture 1> 镜头");
        payload.addProperty("externalModel", "本机 H3");
        var parameters = new JsonObject();
        parameters.addProperty("localComfyTemplateId", "local-h3-video-v1");
        payload.add("parameters", parameters);
        payload.addProperty("budgetCents", 0);
        var references = new JsonArray();
        if (candidateId != null) {
            var ref = new JsonObject();
            ref.addProperty("candidateId", candidateId);
            ref.addProperty("role", "CHARACTER");
            if (characterId != null) {
                ref.addProperty("characterId", characterId);
                ref.addProperty("view", "front");
            }
            references.add(ref);
        }
        payload.add("references", references);
        return payload;
    }

    private H3ReferenceBuilder.Plan buildPlan(String projectId, String batchId) {
        var state = workspace.load();
        var projectJson = project(projectId);
        var batchJson = findById(projectJson.getAsJsonObject("visualWorkbench").getAsJsonArray("batches"), batchId);
        var template = templates.find("local-h3-video-v1");
        return H3ReferenceBuilder.build(state, projectJson, batchJson, template, 124, 24.0, 0, media, null, null);
    }

    @Test
    void importRejectsUnauthorizedLocalCopiesAndRollsBackFailures() throws Exception {
        String source = createProject("rb_src"), target = createProject("rb_dst");
        String prefix = "rb_" + UUID.randomUUID().toString().replace("-", "").substring(0, 8) + "_";
        String frontId = prefix + "front", sideId = prefix + "side";
        addAsset(source, frontId, "front.png", "image/png", new byte[]{41, 42, 43});
        addAsset(source, sideId, "side.png", "image/png", new byte[]{44, 45, 46});
        updateAsset(frontId, "APPROVED", "允许跨作品复用");
        updateAsset(sideId, "APPROVED", "允许跨作品复用");
        String profileId = prefix + "profile";
        var profile = baseProfile(profileId, 0, "回滚角色", "青衣");
        profile.addProperty("portraitAssetId", frontId);
        profile.add("portraitViews", views("front", frontId, "side", sideId));
        profile.addProperty("portraitAllowed", true);
        profile.addProperty("rightsNote", "授权全部视图");
        saveProfile(profile);

        // 来源链损坏时导入失败且目标作品、素材、版本均不产生半成品。
        mutateState(state -> {
            for (var raw : state.getAsJsonArray("assets")) {
                var asset = raw.getAsJsonObject();
                if (sideId.equals(asset.get("id").getAsString())) asset.addProperty("originAssetId", "missing_origin_root");
            }
        });
        var projectBefore = project(target).deepCopy();
        var assetsBefore = workspace.load().getAsJsonArray("assets").deepCopy();
        var chainError = fails("IMPORT_PROFILE_CHARACTER", importPayload(target, profileId, 1));
        assertEquals(400, chainError.getStatus());
        assertEquals(projectBefore, project(target));
        assertEquals(assetsBefore, workspace.load().getAsJsonArray("assets"));
        mutateState(state -> {
            for (var raw : state.getAsJsonArray("assets")) {
                var asset = raw.getAsJsonObject();
                if (sideId.equals(asset.get("id").getAsString())) asset.remove("originAssetId");
            }
        });

        // 目标作品已有同原件但授权未批准的本地素材：不得绕过本地素材权利校验。
        String reuseTarget = createProject("rb_reuse");
        String localFront = reuseAsset(frontId, reuseTarget);
        String localSide = reuseAsset(sideId, reuseTarget);
        updateAsset(localFront, "PENDING", "");
        var reuseProjectBefore = project(reuseTarget).deepCopy();
        var reuseAssetsBefore = workspace.load().getAsJsonArray("assets").deepCopy();
        var pendingError = fails("IMPORT_PROFILE_CHARACTER", importPayload(reuseTarget, profileId, 1));
        assertEquals(409, pendingError.getStatus());
        assertEquals(reuseProjectBefore, project(reuseTarget));
        assertEquals(reuseAssetsBefore, workspace.load().getAsJsonArray("assets"));

        // 批准后直接复用目标作品已有素材，不再重复创建本地素材与候选。
        updateAsset(localFront, "APPROVED", "本地复用授权");
        int assetCount = workspace.load().getAsJsonArray("assets").size();
        command("IMPORT_PROFILE_CHARACTER", importPayload(reuseTarget, profileId, 1));
        assertEquals(assetCount, workspace.load().getAsJsonArray("assets").size());
        var character = workbench(reuseTarget).getAsJsonArray("characters").get(0).getAsJsonObject();
        String frontCandidateId = character.getAsJsonObject("views").get("front").getAsString();
        String sideCandidateId = character.getAsJsonObject("views").get("side").getAsString();
        assertEquals(localFront, findCandidate(reuseTarget, frontCandidateId).get("assetId").getAsString());
        assertEquals(localSide, findCandidate(reuseTarget, sideCandidateId).get("assetId").getAsString());
        assertEquals(frontId, assetById(localFront).get("originAssetId").getAsString());
        assertEquals(sideId, assetById(localSide).get("originAssetId").getAsString());
    }

    @Test
    void localReusedAssetAuthorizationSourceAndIdempotentRepairAreEnforced() throws Exception {
        String source = createProject("lr_src"), target = createProject("lr_dst");
        String prefix = "lr_" + UUID.randomUUID().toString().replace("-", "").substring(0, 8) + "_";
        String frontId = prefix + "front";
        addAsset(source, frontId, "front.png", "image/png", new byte[]{51, 52, 53});
        updateAsset(frontId, "APPROVED", "允许跨作品复用");
        String profileId = prefix + "profile";
        var profile = baseProfile(profileId, 0, "本地授权角色", "青衣");
        profile.addProperty("portraitAssetId", frontId);
        profile.add("portraitViews", views("front", frontId));
        profile.addProperty("portraitAllowed", true);
        profile.addProperty("rightsNote", "授权肖像视图");
        saveProfile(profile);

        var need = new JsonObject();
        need.addProperty("projectId", target);
        need.addProperty("id", "need_profile");
        need.addProperty("title", "角色镜头");
        need.addProperty("productionNodeId", "N27");
        command("CREATE_VISUAL_NEED", need);
        command("IMPORT_PROFILE_CHARACTER", importPayload(target, profileId, 1));
        var character = workbench(target).getAsJsonArray("characters").get(0).getAsJsonObject();
        String characterId = character.get("id").getAsString();
        String frontCandidateId = character.getAsJsonObject("views").get("front").getAsString();
        String localAssetId = findCandidate(target, frontCandidateId).get("assetId").getAsString();
        assertEquals(target, assetById(localAssetId).get("projectId").getAsString());
        command("CREATE_VISUAL_BATCH", localBatchPayload(target, "batch_lr1", frontCandidateId, characterId));
        var plan = buildPlan(target, "batch_lr1");
        var planPayload = new JsonObject();
        planPayload.add("references", plan.images.deepCopy());
        assertDoesNotThrow(() -> H3ReferenceBuilder.revalidate(workspace.load(), project(target), planPayload.deepCopy(), media, null));

        // 跨作品本地复用副本撤权或暂停授权：新批次、排队提交前复核与显式重导都拒绝。
        updateAsset(localAssetId, "RESTRICTED", "本地副本撤回");
        assertEquals(409, fails("CREATE_VISUAL_BATCH", localBatchPayload(target, "batch_lr_revoked", frontCandidateId, characterId)).getStatus());
        assertEquals(409, assertThrows(BusinessException.class, () -> buildPlan(target, "batch_lr1")).getStatus());
        assertEquals(409, assertThrows(BusinessException.class,
                () -> H3ReferenceBuilder.revalidate(workspace.load(), project(target), planPayload.deepCopy(), media, null)).getStatus());
        assertEquals(409, fails("IMPORT_PROFILE_CHARACTER", importPayload(target, profileId, 1)).getStatus());
        updateAsset(localAssetId, "PENDING", "本地副本待复核");
        assertEquals(409, fails("CREATE_VISUAL_BATCH", localBatchPayload(target, "batch_lr_pending", frontCandidateId, characterId)).getStatus());
        updateAsset(localAssetId, "APPROVED", "恢复本地副本授权");
        assertDoesNotThrow(() -> H3ReferenceBuilder.revalidate(workspace.load(), project(target), planPayload.deepCopy(), media, null));

        // 候选指向来源不符的其他本地素材：新批次与提交前复核拒绝。
        String otherAsset = prefix + "other";
        addAsset(target, otherAsset, "other.png", "image/png", new byte[]{61, 62, 63});
        updateAsset(otherAsset, "APPROVED", "其他图片授权");
        mutateState(state -> {
            for (var raw : state.getAsJsonArray("projects")) {
                var item = raw.getAsJsonObject();
                if (!target.equals(item.get("id").getAsString())) continue;
                for (var c : item.getAsJsonObject("visualWorkbench").getAsJsonArray("candidates")) {
                    var candidate = c.getAsJsonObject();
                    if (frontCandidateId.equals(candidate.get("id").getAsString())) candidate.addProperty("assetId", otherAsset);
                }
            }
        });
        assertEquals(409, fails("CREATE_VISUAL_BATCH", localBatchPayload(target, "batch_lr_mismatch", frontCandidateId, characterId)).getStatus());
        assertEquals(409, assertThrows(BusinessException.class, () -> buildPlan(target, "batch_lr1")).getStatus());
        assertEquals(409, assertThrows(BusinessException.class,
                () -> H3ReferenceBuilder.revalidate(workspace.load(), project(target), planPayload.deepCopy(), media, null)).getStatus());
        mutateState(state -> {
            for (var raw : state.getAsJsonArray("projects")) {
                var item = raw.getAsJsonObject();
                if (!target.equals(item.get("id").getAsString())) continue;
                for (var c : item.getAsJsonObject("visualWorkbench").getAsJsonArray("candidates")) {
                    var candidate = c.getAsJsonObject();
                    if (frontCandidateId.equals(candidate.get("id").getAsString())) candidate.addProperty("assetId", localAssetId);
                }
            }
        });
        assertDoesNotThrow(() -> H3ReferenceBuilder.revalidate(workspace.load(), project(target), planPayload.deepCopy(), media, null));

        // 根来源、复用素材或候选原件校验值不一致：新批次和提交前复核都必须拒绝。
        String originalSourceSha = assetById(frontId).get("sha256").getAsString();
        mutateState(state -> setAssetSha(state, frontId, "e".repeat(64)));
        assertEquals(409, fails("CREATE_VISUAL_BATCH", localBatchPayload(target, "batch_lr_rootsrc", frontCandidateId, characterId)).getStatus());
        assertEquals(409, assertThrows(BusinessException.class, () -> buildPlan(target, "batch_lr1")).getStatus());
        assertEquals(409, assertThrows(BusinessException.class,
                () -> H3ReferenceBuilder.revalidate(workspace.load(), project(target), planPayload.deepCopy(), media, null)).getStatus());
        mutateState(state -> setAssetSha(state, frontId, originalSourceSha));
        String originalLocalSha = assetById(localAssetId).get("sha256").getAsString();
        mutateState(state -> setAssetSha(state, localAssetId, "d".repeat(64)));
        assertEquals(409, fails("CREATE_VISUAL_BATCH", localBatchPayload(target, "batch_lr_localsha", frontCandidateId, characterId)).getStatus());
        assertEquals(409, assertThrows(BusinessException.class, () -> buildPlan(target, "batch_lr1")).getStatus());
        assertEquals(409, assertThrows(BusinessException.class,
                () -> H3ReferenceBuilder.revalidate(workspace.load(), project(target), planPayload.deepCopy(), media, null)).getStatus());
        mutateState(state -> setAssetSha(state, localAssetId, originalLocalSha));

        // 本地副本缺失后显式重导可修复，并保持同版再次导入幂等、不重复角色。
        String repairTarget = createProject("lr_repair");
        command("IMPORT_PROFILE_CHARACTER", importPayload(repairTarget, profileId, 1));
        var repairChar = workbench(repairTarget).getAsJsonArray("characters").get(0).getAsJsonObject();
        String repairCharId = repairChar.get("id").getAsString();
        String oldRepairCandidate = repairChar.getAsJsonObject("views").get("front").getAsString();
        String missingLocalAsset = findCandidate(repairTarget, oldRepairCandidate).get("assetId").getAsString();
        mutateState(state -> {
            var assets = state.getAsJsonArray("assets");
            for (int i = assets.size() - 1; i >= 0; i--) {
                if (missingLocalAsset.equals(assets.get(i).getAsJsonObject().get("id").getAsString())) assets.remove(i);
            }
        });
        int candidatesBeforeRepair = workbench(repairTarget).getAsJsonArray("candidates").size();
        command("IMPORT_PROFILE_CHARACTER", importPayload(repairTarget, profileId, 1));
        assertEquals(1, workbench(repairTarget).getAsJsonArray("characters").size());
        var repairedChar = workbench(repairTarget).getAsJsonArray("characters").get(0).getAsJsonObject();
        assertEquals(1, repairedChar.get("profileRevision").getAsInt());
        assertEquals(1, repairedChar.get("revision").getAsInt());
        String repairedCandidate = repairedChar.getAsJsonObject("views").get("front").getAsString();
        assertNotEquals(oldRepairCandidate, repairedCandidate);
        assertEquals(candidatesBeforeRepair + 1, workbench(repairTarget).getAsJsonArray("candidates").size());
        String repairedLocalAsset = findCandidate(repairTarget, repairedCandidate).get("assetId").getAsString();
        assertEquals(repairTarget, assetById(repairedLocalAsset).get("projectId").getAsString());
        assertEquals(frontId, assetById(repairedLocalAsset).get("originAssetId").getAsString());
        int candidatesAfterRepair = workbench(repairTarget).getAsJsonArray("candidates").size();
        int assetsAfterRepair = workspace.load().getAsJsonArray("assets").size();
        command("IMPORT_PROFILE_CHARACTER", importPayload(repairTarget, profileId, 1));
        assertEquals(1, workbench(repairTarget).getAsJsonArray("characters").size());
        assertEquals(1, workbench(repairTarget).getAsJsonArray("characters").get(0).getAsJsonObject().get("revision").getAsInt());
        assertEquals(candidatesAfterRepair, workbench(repairTarget).getAsJsonArray("candidates").size());
        assertEquals(assetsAfterRepair, workspace.load().getAsJsonArray("assets").size());

        var repairNeed = new JsonObject();
        repairNeed.addProperty("projectId", repairTarget);
        repairNeed.addProperty("id", "need_profile");
        repairNeed.addProperty("title", "角色镜头");
        repairNeed.addProperty("productionNodeId", "N27");
        command("CREATE_VISUAL_NEED", repairNeed);
        command("CREATE_VISUAL_BATCH", localBatchPayload(repairTarget, "batch_lr_repaired", repairedCandidate, repairCharId));
        var repairedPlan = buildPlan(repairTarget, "batch_lr_repaired");
        var repairedPayload = new JsonObject();
        repairedPayload.add("references", repairedPlan.images.deepCopy());
        assertDoesNotThrow(() -> H3ReferenceBuilder.revalidate(workspace.load(), project(repairTarget), repairedPayload.deepCopy(), media, null));

        // 候选引用的本地素材记录重复时：新批次、提交前复核和幂等重导均拒绝，不产生半成品。
        mutateState(state -> {
            var assets = state.getAsJsonArray("assets");
            JsonObject copy = null;
            for (var raw : assets) {
                var asset = raw.getAsJsonObject();
                if (repairedLocalAsset.equals(asset.get("id").getAsString())) copy = asset.deepCopy();
            }
            assets.add(copy);
        });
        assertEquals(409, fails("CREATE_VISUAL_BATCH", localBatchPayload(repairTarget, "batch_lr_duplicate", repairedCandidate, repairCharId)).getStatus());
        assertEquals(409, assertThrows(BusinessException.class, () -> buildPlan(repairTarget, "batch_lr_repaired")).getStatus());
        assertEquals(409, assertThrows(BusinessException.class,
                () -> H3ReferenceBuilder.revalidate(workspace.load(), project(repairTarget), repairedPayload.deepCopy(), media, null)).getStatus());
        assertEquals(409, fails("IMPORT_PROFILE_CHARACTER", importPayload(repairTarget, profileId, 1)).getStatus());
        mutateState(state -> {
            var assets = state.getAsJsonArray("assets");
            for (int i = assets.size() - 1; i >= 0; i--) {
                if (repairedLocalAsset.equals(assets.get(i).getAsJsonObject().get("id").getAsString())) {
                    assets.remove(i);
                    break;
                }
            }
        });
        // 同原件存在不同 ID 的重复本地素材记录时同样拒绝，不猜测选用哪一条。
        String duplicateAssetId = repairedLocalAsset + "_dup";
        mutateState(state -> {
            var assets = state.getAsJsonArray("assets");
            for (var raw : assets) {
                var asset = raw.getAsJsonObject();
                if (repairedLocalAsset.equals(asset.get("id").getAsString())) {
                    var copy = asset.deepCopy();
                    copy.addProperty("id", duplicateAssetId);
                    assets.add(copy);
                    break;
                }
            }
        });
        assertEquals(409, fails("CREATE_VISUAL_BATCH", localBatchPayload(repairTarget, "batch_lr_duplicate2", repairedCandidate, repairCharId)).getStatus());
        assertEquals(409, assertThrows(BusinessException.class, () -> buildPlan(repairTarget, "batch_lr_repaired")).getStatus());
        assertEquals(409, assertThrows(BusinessException.class,
                () -> H3ReferenceBuilder.revalidate(workspace.load(), project(repairTarget), repairedPayload.deepCopy(), media, null)).getStatus());
        assertEquals(409, fails("IMPORT_PROFILE_CHARACTER", importPayload(repairTarget, profileId, 1)).getStatus());
    }

    private static void setAssetSha(JsonObject state, String assetId, String sha) {
        for (var raw : state.getAsJsonArray("assets")) {
            var asset = raw.getAsJsonObject();
            if (assetId.equals(asset.get("id").getAsString())) asset.addProperty("sha256", sha);
        }
    }
}
