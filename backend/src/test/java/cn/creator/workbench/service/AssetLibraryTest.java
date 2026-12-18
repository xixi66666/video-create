package cn.creator.workbench.service;

import cn.creator.workbench.persistence.MediaRecord;
import cn.creator.workbench.persistence.WorkspaceMapper;
import cn.creator.workbench.persistence.WorkspaceRecord;
import com.google.gson.*;
import org.junit.jupiter.api.Test;

import java.util.Set;

import static org.junit.jupiter.api.Assertions.*;

class AssetLibraryTest {
    private static JsonObject workspace() {
        return JsonParser.parseString("""
                {"version":5,"projects":[{"id":"p1","status":"ACTIVE"},{"id":"p2","status":"ACTIVE"},{"id":"p3","status":"ACTIVE"},{"id":"paused","status":"PAUSED"},{"id":"sample","status":"ACTIVE","sample":true}],"assets":[]}
                """).getAsJsonObject();
    }

    private static JsonObject legacyAsset(String id, String projectId, String fileId) {
        return JsonParser.parseString("""
                {"id":"%s","name":"原始素材.png","type":"image/png","size":12,"sha256":"%s","fileRef":"/api/v1/files/%s","projectId":"%s","source":"人工上传","createdAt":"2026-01-01T00:00:00Z"}
                """.formatted(id, "a".repeat(64), fileId, projectId)).getAsJsonObject();
    }

    private static JsonObject approvedAsset(String id, String projectId, String fileId, String origin) {
        var asset = legacyAsset(id, projectId, fileId);
        var tags = new JsonArray();
        tags.add("古风");
        asset.add("tags", tags);
        asset.addProperty("rightsStatus", "APPROVED");
        asset.addProperty("rightsNote", "允许本工作区跨作品复用");
        if (origin != null) asset.addProperty("originAssetId", origin);
        return asset;
    }

    private static void add(JsonObject state, JsonObject asset) {
        state.getAsJsonArray("assets").add(asset);
    }

    private static JsonObject updatePayload(String assetId, JsonArray tags, String status, String note) {
        var payload = new JsonObject();
        payload.addProperty("assetId", assetId);
        payload.add("tags", tags);
        payload.addProperty("rightsStatus", status);
        payload.addProperty("rightsNote", note);
        return payload;
    }

    private static JsonObject updatePayload(String assetId, String status, String note) {
        var tags = new JsonArray();
        tags.add("授权标签");
        return updatePayload(assetId, tags, status, note);
    }

    private static JsonObject reusePayload(String assetId, String projectId) {
        var payload = new JsonObject();
        payload.addProperty("assetId", assetId);
        payload.addProperty("projectId", projectId);
        return payload;
    }

    private static JsonObject asset(JsonObject state, String id) {
        for (var raw : state.getAsJsonArray("assets")) {
            var item = raw.getAsJsonObject();
            if (id.equals(item.get("id").getAsString())) return item;
        }
        throw new AssertionError("素材不存在：" + id);
    }

    private static WorkspaceMapper mapperWithFiles(String... ids) {
        var files = Set.of(ids);
        return new WorkspaceMapper() {
            public WorkspaceRecord findWorkspace(String id) { return null; }
            public int insertWorkspace(String id, String payload) { throw new AssertionError("不应写入工作区"); }
            public int updateWorkspace(String id, String payload, long expectedRevision) { throw new AssertionError("不应直接写入工作区"); }
            public int insertFile(MediaRecord record) { throw new AssertionError("不应写入素材记录"); }
            public MediaRecord findFile(String id) {
                if (!files.contains(id)) return null;
                var record = new MediaRecord();
                record.setId(id);
                return record;
            }
        };
    }

    private static BusinessException fails(String type, JsonObject state, JsonObject payload, WorkspaceMapper mapper, int status) {
        String before = state.toString();
        int version = state.get("version").getAsInt();
        var error = assertThrows(BusinessException.class, () -> AssetLibrary.apply(state, type, payload, mapper));
        assertEquals(status, error.getStatus());
        assertEquals(before, state.toString());
        assertEquals(version, state.get("version").getAsInt());
        return error;
    }

    @Test
    void legacyAssetDefaultsToPendingAndMetadataUpdateValidatesInput() {
        var state = workspace();
        add(state, legacyAsset("a1", "p1", "f1"));
        var mapper = mapperWithFiles("f1");

        fails("REUSE_ASSET", state, reusePayload("a1", "p2"), mapper, 409);
        fails("UPDATE_ASSET_METADATA", state, updatePayload("a1", "APPROVED", "   "), mapper, 400);
        fails("UPDATE_ASSET_METADATA", state, updatePayload("a1", "UNKNOWN", "说明"), mapper, 400);
        fails("UPDATE_ASSET_METADATA", state, updatePayload("missing", "APPROVED", "说明"), mapper, 404);
        var badTags = new JsonArray();
        badTags.add(1);
        fails("UPDATE_ASSET_METADATA", state, updatePayload("a1", badTags, "APPROVED", "说明"), mapper, 400);
        var missingTags = new JsonObject();
        missingTags.addProperty("assetId", "a1");
        missingTags.addProperty("rightsStatus", "APPROVED");
        missingTags.addProperty("rightsNote", "说明");
        fails("UPDATE_ASSET_METADATA", state, missingTags, mapper, 400);

        var normalized = new JsonArray();
        normalized.add(" 古风 ");
        normalized.add("授权");
        normalized.add("古风");
        AssetLibrary.apply(state, "UPDATE_ASSET_METADATA", updatePayload("a1", normalized, "APPROVED", "  仅限本工作区跨作品复用  "), mapper);
        var updated = asset(state, "a1");
        assertEquals("[\"古风\",\"授权\"]", updated.getAsJsonArray("tags").toString());
        assertEquals("APPROVED", updated.get("rightsStatus").getAsString());
        assertEquals("仅限本工作区跨作品复用", updated.get("rightsNote").getAsString());
        assertEquals(5, state.get("version").getAsInt());
    }

    @Test
    void reuseCreatesIndependentAssetWithSharedFileRootOriginAndMetadataSnapshot() {
        var state = workspace();
        add(state, legacyAsset("a1", "p1", "f1"));
        var mapper = mapperWithFiles("f1");
        AssetLibrary.apply(state, "UPDATE_ASSET_METADATA", updatePayload("a1", "APPROVED", "允许本工作区跨作品复用"), mapper);
        var root = asset(state, "a1");
        var rootTags = new JsonArray();
        rootTags.add("古风");
        rootTags.add("授权");
        root.add("tags", rootTags);
        root.addProperty("expectedScript", "台词样本");

        AssetLibrary.apply(state, "REUSE_ASSET", reusePayload("a1", "p2"), mapper);
        assertEquals(2, state.getAsJsonArray("assets").size());
        assertEquals(5, state.get("version").getAsInt());
        var reused = state.getAsJsonArray("assets").get(0).getAsJsonObject();
        String reusedId = reused.get("id").getAsString();
        assertNotEquals("a1", reusedId);
        assertTrue(reusedId.matches("asset_[a-zA-Z0-9-]+"));
        assertEquals("p2", reused.get("projectId").getAsString());
        assertEquals("/api/v1/files/f1", reused.get("fileRef").getAsString());
        assertEquals("a1", reused.get("originAssetId").getAsString());
        assertEquals("原始素材.png", reused.get("name").getAsString());
        assertEquals("image/png", reused.get("type").getAsString());
        assertEquals(12, reused.get("size").getAsInt());
        assertEquals("a".repeat(64), reused.get("sha256").getAsString());
        assertEquals("人工上传", reused.get("source").getAsString());
        assertEquals("台词样本", reused.get("expectedScript").getAsString());
        assertEquals("[\"古风\",\"授权\"]", reused.getAsJsonArray("tags").toString());
        assertEquals("APPROVED", reused.get("rightsStatus").getAsString());
        assertEquals("允许本工作区跨作品复用", reused.get("rightsNote").getAsString());
        assertNotEquals("2026-01-01T00:00:00Z", reused.get("createdAt").getAsString());

        AssetLibrary.apply(state, "UPDATE_ASSET_METADATA", updatePayload(reusedId, "APPROVED", "二级复用说明"), mapper);
        AssetLibrary.apply(state, "REUSE_ASSET", reusePayload(reusedId, "p3"), mapper);
        assertEquals(3, state.getAsJsonArray("assets").size());
        var second = state.getAsJsonArray("assets").get(0).getAsJsonObject();
        assertNotEquals(reusedId, second.get("id").getAsString());
        assertEquals("p3", second.get("projectId").getAsString());
        assertEquals("/api/v1/files/f1", second.get("fileRef").getAsString());
        assertEquals("a1", second.get("originAssetId").getAsString());
        assertEquals("二级复用说明", second.get("rightsNote").getAsString());
        assertEquals("APPROVED", second.get("rightsStatus").getAsString());
        assertEquals("[\"授权标签\"]", second.getAsJsonArray("tags").toString());
        assertEquals(5, state.get("version").getAsInt());
    }

    @Test
    void revocationOnRootOrSourceBlocksSubsequentReuse() {
        var state = workspace();
        add(state, approvedAsset("a1", "p1", "f1", null));
        var mapper = mapperWithFiles("f1");
        AssetLibrary.apply(state, "REUSE_ASSET", reusePayload("a1", "p2"), mapper);
        var derived = state.getAsJsonArray("assets").get(0).getAsJsonObject();
        String derivedId = derived.get("id").getAsString();
        assertEquals("APPROVED", derived.get("rightsStatus").getAsString());

        AssetLibrary.apply(state, "UPDATE_ASSET_METADATA", updatePayload("a1", "RESTRICTED", "撤回跨作品授权"), mapper);
        fails("REUSE_ASSET", state, reusePayload(derivedId, "p3"), mapper, 409);
        fails("REUSE_ASSET", state, reusePayload("a1", "p3"), mapper, 409);
        assertEquals("APPROVED", asset(state, derivedId).get("rightsStatus").getAsString());

        AssetLibrary.apply(state, "UPDATE_ASSET_METADATA", updatePayload("a1", "APPROVED", "恢复跨作品授权"), mapper);
        AssetLibrary.apply(state, "UPDATE_ASSET_METADATA", updatePayload(derivedId, "RESTRICTED", "撤回该来源复用"), mapper);
        fails("REUSE_ASSET", state, reusePayload(derivedId, "p3"), mapper, 409);

        AssetLibrary.apply(state, "UPDATE_ASSET_METADATA", updatePayload(derivedId, "APPROVED", "恢复该来源复用"), mapper);
        AssetLibrary.apply(state, "REUSE_ASSET", reusePayload(derivedId, "p3"), mapper);
        var second = state.getAsJsonArray("assets").get(0).getAsJsonObject();
        assertEquals("p3", second.get("projectId").getAsString());
        assertEquals("a1", second.get("originAssetId").getAsString());
    }

    @Test
    void reuseValidatesTargetInputFileAndDeduplicatesWithoutSideEffects() {
        var state = workspace();
        add(state, approvedAsset("a1", "p1", "f1", null));
        var mapper = mapperWithFiles("f1");

        fails("REUSE_ASSET", state, reusePayload("a1", "paused"), mapper, 409);
        fails("REUSE_ASSET", state, reusePayload("a1", "missing"), mapper, 404);
        fails("REUSE_ASSET", state, reusePayload("missing", "p2"), mapper, 404);
        fails("REUSE_ASSET", state, reusePayload("a1", "p1"), mapper, 400);
        var badPayload = new JsonObject();
        badPayload.addProperty("assetId", "a1");
        badPayload.addProperty("projectId", 1);
        fails("REUSE_ASSET", state, badPayload, mapper, 400);

        AssetLibrary.apply(state, "REUSE_ASSET", reusePayload("a1", "p2"), mapper);
        fails("REUSE_ASSET", state, reusePayload("a1", "p2"), mapper, 409);

        add(state, approvedAsset("clone", "p3", "f1", null));
        fails("REUSE_ASSET", state, reusePayload("a1", "p3"), mapper, 409);

        var missingFileState = workspace();
        add(missingFileState, approvedAsset("x", "p1", "nofile", null));
        fails("REUSE_ASSET", missingFileState, reusePayload("x", "p2"), mapper, 400);

        var badRefState = workspace();
        var badRef = approvedAsset("badref", "p1", "f1", null);
        badRef.addProperty("fileRef", "file:///tmp/a.png");
        add(badRefState, badRef);
        fails("REUSE_ASSET", badRefState, reusePayload("badref", "p2"), mapper, 400);
    }

    @Test
    void forgedOriginChainCyclesAndMissingAncestorAreRejectedWithoutSideEffects() {
        var state = workspace();
        add(state, approvedAsset("a1", "p1", "f1", null));
        add(state, approvedAsset("ghost", "p1", "f1", "missing_origin"));
        add(state, approvedAsset("forged", "p1", "f2", "a1"));
        add(state, approvedAsset("cycle1", "p1", "f1", "cycle2"));
        add(state, approvedAsset("cycle2", "p1", "f1", "cycle1"));
        add(state, approvedAsset("self", "p1", "f1", "self"));
        var mapper = mapperWithFiles("f1", "f2");

        fails("REUSE_ASSET", state, reusePayload("ghost", "p2"), mapper, 400);
        fails("REUSE_ASSET", state, reusePayload("forged", "p2"), mapper, 400);
        fails("REUSE_ASSET", state, reusePayload("cycle1", "p2"), mapper, 400);
        fails("REUSE_ASSET", state, reusePayload("self", "p2"), mapper, 400);
    }

    @Test
    void duplicateAssetIdsAreRejectedWithConflictAndNoSideEffects() {
        var state = workspace();
        add(state, approvedAsset("dup", "p1", "f1", null));
        add(state, approvedAsset("dup", "p2", "f2", null));
        var mapper = mapperWithFiles("f1", "f2");

        fails("UPDATE_ASSET_METADATA", state, updatePayload("dup", "APPROVED", "更新授权"), mapper, 409);
        fails("REUSE_ASSET", state, reusePayload("dup", "p3"), mapper, 409);

        var chainState = workspace();
        add(chainState, approvedAsset("root", "p1", "f1", null));
        add(chainState, approvedAsset("root", "p2", "f1", null));
        add(chainState, approvedAsset("child", "p1", "f1", "root"));
        fails("REUSE_ASSET", chainState, reusePayload("child", "p3"), mapper, 409);
    }

    @Test
    void sampleTargetProjectIsRejectedWithoutSideEffects() {
        var state = workspace();
        add(state, approvedAsset("a1", "p1", "f1", null));
        var mapper = mapperWithFiles("f1");

        fails("REUSE_ASSET", state, reusePayload("a1", "sample"), mapper, 409);

        AssetLibrary.apply(state, "REUSE_ASSET", reusePayload("a1", "p2"), mapper);
        assertEquals("p2", state.getAsJsonArray("assets").get(0).getAsJsonObject().get("projectId").getAsString());
    }
}
