package cn.creator.workbench.service;

import cn.creator.workbench.api.WorkspaceCommand;
import cn.creator.workbench.persistence.MediaRecord;
import cn.creator.workbench.persistence.WorkspaceMapper;
import cn.creator.workbench.persistence.WorkspaceRecord;
import com.google.gson.*;
import org.junit.jupiter.api.Test;

import java.util.List;
import java.util.Map;

import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.Mockito.*;

class WorkspaceAssetGuardTest {
    private static final String SHA = "a".repeat(64);
    private static final String SHA_TWO = "b".repeat(64);
    private static final String SHA_THREE = "c".repeat(64);

    private static JsonObject json(String value) {
        return JsonParser.parseString(value).getAsJsonObject();
    }

    private static MediaRecord media(String id, String name, String type, long size, String sha) {
        var record = new MediaRecord();
        record.setId(id);
        record.setOriginalName(name);
        record.setStorageName(id);
        record.setMediaType(type);
        record.setByteSize(size);
        record.setSha256(sha);
        return record;
    }

    private static final class MemoryMapper implements WorkspaceMapper {
        String payload;
        long revision;
        final Map<String, MediaRecord> files;

        MemoryMapper(Map<String, MediaRecord> files) {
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
            return files.get(id);
        }
    }

    private static final class Fixture {
        final MemoryMapper mapper = new MemoryMapper(Map.of(
                "file_one", media("file_one", "原始素材.png", "image/png", 128, SHA),
                "file_two", media("file_two", "第二素材.mp4", "video/mp4", 256, SHA_TWO),
                "file_three", media("file_three", "第三素材.wav", "audio/wav", 64, SHA_THREE)));
        final WorkspaceService workspace;

        Fixture() throws Exception {
            workspace = new WorkspaceService(mapper, mock(VisualCandidateService.class));
        }

        long version() {
            return workspace.load().get("version").getAsLong();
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

        void createProject(String id) {
            var payload = new JsonObject();
            payload.addProperty("id", id);
            payload.addProperty("title", "素材测试 " + id);
            exec("CREATE_PROJECT", payload);
        }

        JsonObject assetAddPayload(JsonObject asset) {
            var payload = new JsonObject();
            payload.add("asset", asset);
            return payload;
        }

        JsonObject asset(String id) {
            for (var raw : workspace.load().getAsJsonArray("assets")) {
                var asset = raw.getAsJsonObject();
                if (id.equals(asset.get("id").getAsString())) return asset;
            }
            throw new AssertionError("素材不存在：" + id);
        }
    }

    private static JsonObject legacyAsset(String id, String projectId, String fileId) {
        var asset = new JsonObject();
        asset.addProperty("id", id);
        asset.addProperty("name", "原始素材.png");
        asset.addProperty("type", "image/png");
        asset.addProperty("size", 128);
        asset.addProperty("sha256", SHA);
        asset.addProperty("fileRef", "/api/v1/files/" + fileId);
        asset.addProperty("projectId", projectId);
        asset.addProperty("source", "人工上传");
        asset.addProperty("createdAt", "2026-12-18T00:00:00Z");
        return asset;
    }

    private static JsonObject metadataPayload(String id, String status, String note) {
        var payload = new JsonObject();
        payload.addProperty("assetId", id);
        var tags = new JsonArray();
        tags.add("古风");
        tags.add(" reusable ");
        payload.add("tags", tags);
        payload.addProperty("rightsStatus", status);
        payload.addProperty("rightsNote", note);
        return payload;
    }

    @Test
    void addAssetRejectsForgedRightsAndOriginFieldsWithoutMutatingWorkspace() throws Exception {
        var f = new Fixture();
        f.createProject("p_one");
        f.createProject("p_two");
        var legacy = legacyAsset("asset_legacy", "p_one", "file_one");
        legacy.addProperty("expectedScript", "台词样本");
        var added = f.exec("ADD_ASSET", f.assetAddPayload(legacy));
        assertEquals(1, added.getAsJsonArray("assets").size());
        assertEquals("台词样本", f.asset("asset_legacy").get("expectedScript").getAsString());
        assertFalse(f.asset("asset_legacy").has("rightsStatus"));
        assertFalse(f.asset("asset_legacy").has("originAssetId"));

        String before = f.workspace.load().toString();
        var duplicate = legacyAsset("asset_legacy", "p_one", "file_two");
        var duplicateError = f.rejected("ADD_ASSET", f.assetAddPayload(duplicate));
        assertEquals(400, duplicateError.getStatus());
        assertTrue(duplicateError.getMessage().contains("已存在"));
        assertEquals(before, f.workspace.load().toString());

        var forgedCases = new JsonObject[]{
                legacyAsset("asset_tags", "p_one", "file_two"),
                legacyAsset("asset_rights", "p_one", "file_two"),
                legacyAsset("asset_note", "p_one", "file_two"),
                legacyAsset("asset_origin", "p_one", "file_two")
        };
        forgedCases[0].add("tags", json("{\"tags\":[\"伪造\"]}").get("tags"));
        forgedCases[1].addProperty("rightsStatus", "APPROVED");
        forgedCases[1].addProperty("rightsNote", "允许复用");
        forgedCases[2].addProperty("rightsNote", "允许复用");
        forgedCases[3].addProperty("originAssetId", "asset_root");
        for (var forged : forgedCases) {
            var error = f.rejected("ADD_ASSET", f.assetAddPayload(forged));
            assertEquals(400, error.getStatus());
            assertEquals(before, f.workspace.load().toString());
        }

        var badRef = legacyAsset("asset_badref", "p_one", "missing");
        assertEquals(400, f.rejected("ADD_ASSET", f.assetAddPayload(badRef)).getStatus());
        assertEquals(before, f.workspace.load().toString());
    }

    @Test
    void addAssetBlocksDuplicateFileRefAcrossProjectsEvenAfterRightsRevocation() throws Exception {
        var f = new Fixture();
        f.createProject("p_one");
        f.createProject("p_two");
        var forged = legacyAsset("asset_authority", "p_one", "file_one");
        forged.addProperty("type", "video/mp4");
        forged.addProperty("sha256", "f".repeat(64));
        forged.addProperty("size", 999);
        f.exec("ADD_ASSET", f.assetAddPayload(forged));
        var stored = f.asset("asset_authority");
        assertEquals("image/png", stored.get("type").getAsString());
        assertEquals(SHA, stored.get("sha256").getAsString());
        assertEquals(128, stored.get("size").getAsInt());
        assertEquals("人工上传", stored.get("source").getAsString());

        String before = f.workspace.load().toString();
        var crossProject = legacyAsset("asset_new_id", "p_two", "file_one");
        var crossError = f.rejected("ADD_ASSET", f.assetAddPayload(crossProject));
        assertEquals(400, crossError.getStatus());
        assertTrue(crossError.getMessage().contains("原件"));
        assertEquals(before, f.workspace.load().toString());

        var sameProject = legacyAsset("asset_other_id", "p_one", "file_one");
        assertEquals(400, f.rejected("ADD_ASSET", f.assetAddPayload(sameProject)).getStatus());
        assertEquals(before, f.workspace.load().toString());

        f.exec("UPDATE_ASSET_METADATA", metadataPayload("asset_authority", "RESTRICTED", "撤回跨作品授权"));
        long versionAfterRevoke = f.version();
        var bypass = legacyAsset("asset_bypass", "p_two", "file_one");
        var bypassError = f.rejected("ADD_ASSET", f.assetAddPayload(bypass));
        assertEquals(400, bypassError.getStatus());
        assertEquals(versionAfterRevoke, f.version());
        assertEquals(1, f.workspace.load().getAsJsonArray("assets").size());
        assertFalse(f.workspace.load().getAsJsonArray("assets").get(0).getAsJsonObject().get("id").getAsString().equals("asset_bypass"));
    }

    @Test
    void addAssetRejectsDuplicateIdAcrossProjectsEvenWithDifferentFileRef() throws Exception {
        var f = new Fixture();
        f.createProject("p_one");
        f.createProject("p_two");
        f.exec("ADD_ASSET", f.assetAddPayload(legacyAsset("asset_shared_id", "p_one", "file_two")));
        String before = f.workspace.load().toString();
        var crossProject = legacyAsset("asset_shared_id", "p_two", "file_three");
        var error = f.rejected("ADD_ASSET", f.assetAddPayload(crossProject));
        assertEquals(400, error.getStatus());
        assertTrue(error.getMessage().contains("ID 已存在"));
        assertEquals(before, f.workspace.load().toString());
        assertEquals(1, f.workspace.load().getAsJsonArray("assets").size());

        var globalCollision = legacyAsset("asset_shared_id", "", "file_three");
        error = f.rejected("ADD_ASSET", f.assetAddPayload(globalCollision));
        assertEquals(400, error.getStatus());
        assertTrue(error.getMessage().contains("ID 已存在"));
        assertEquals(before, f.workspace.load().toString());
    }

    @Test
    void addAssetValidatesProjectAndIdRulesButAllowsEmptyProjectGlobalUpload() throws Exception {
        var f = new Fixture();
        f.createProject("p_one");

        var missingProject = legacyAsset("asset_missing_project", "missing_project", "file_two");
        var missingError = f.rejected("ADD_ASSET", f.assetAddPayload(missingProject));
        assertEquals(404, missingError.getStatus());
        var spacedProject = legacyAsset("asset_spaced_project", " p_one ", "file_two");
        assertEquals(400, f.rejected("ADD_ASSET", f.assetAddPayload(spacedProject)).getStatus());

        for (String badId : List.of(" ", " asset_ws", "asset_ws ", "bad/id", "bad id", "a".repeat(101))) {
            var bad = legacyAsset(badId, "p_one", "file_two");
            var error = f.rejected("ADD_ASSET", f.assetAddPayload(bad));
            assertEquals(400, error.getStatus());
            assertTrue(error.getMessage().contains("ID"));
        }
        var numericId = legacyAsset("placeholder", "p_one", "file_two");
        numericId.addProperty("id", 123);
        assertEquals(400, f.rejected("ADD_ASSET", f.assetAddPayload(numericId)).getStatus());
        assertEquals(0, f.workspace.load().getAsJsonArray("assets").size());

        var global = legacyAsset("asset_global", "", "file_two");
        global.addProperty("type", "text/plain");
        global.addProperty("sha256", "f".repeat(64));
        global.addProperty("size", 1);
        f.exec("ADD_ASSET", f.assetAddPayload(global));
        var stored = f.asset("asset_global");
        assertEquals("", stored.get("projectId").getAsString());
        assertEquals("video/mp4", stored.get("type").getAsString());
        assertEquals(SHA_TWO, stored.get("sha256").getAsString());
        assertEquals(256, stored.get("size").getAsInt());
    }

    @Test
    void assetLibraryCommandsRouteThroughWorkspaceServiceWithCasAndPersistResults() throws Exception {
        var f = new Fixture();
        f.createProject("p_one");
        f.createProject("p_two");
        var legacy = legacyAsset("asset_legacy", "p_one", "file_one");
        f.exec("ADD_ASSET", f.assetAddPayload(legacy));
        long before = f.version();

        var updated = f.exec("UPDATE_ASSET_METADATA", metadataPayload("asset_legacy", "APPROVED", "允许本工作区跨作品复用"));
        assertEquals(before + 1, updated.get("version").getAsLong());
        var root = f.asset("asset_legacy");
        assertEquals("APPROVED", root.get("rightsStatus").getAsString());
        assertEquals("允许本工作区跨作品复用", root.get("rightsNote").getAsString());
        assertEquals("[\"古风\",\"reusable\"]", root.getAsJsonArray("tags").toString());
        assertFalse(root.has("originAssetId"));

        var reuse = new JsonObject();
        reuse.addProperty("assetId", "asset_legacy");
        reuse.addProperty("projectId", "p_two");
        var afterReuse = f.exec("REUSE_ASSET", reuse);
        assertEquals(before + 2, afterReuse.get("version").getAsLong());
        assertEquals(2, afterReuse.getAsJsonArray("assets").size());
        var reused = afterReuse.getAsJsonArray("assets").get(0).getAsJsonObject();
        String reusedId = reused.get("id").getAsString();
        assertNotEquals("asset_legacy", reusedId);
        assertEquals("p_two", reused.get("projectId").getAsString());
        assertEquals("/api/v1/files/file_one", reused.get("fileRef").getAsString());
        assertEquals("asset_legacy", reused.get("originAssetId").getAsString());

        var duplicate = f.rejected("REUSE_ASSET", reuse);
        assertEquals(409, duplicate.getStatus());
        assertEquals(before + 2, f.version());

        var badUpdate = f.rejected("UPDATE_ASSET_METADATA", metadataPayload("asset_legacy", "APPROVED", " "));
        assertEquals(400, badUpdate.getStatus());
        assertEquals(before + 2, f.version());
    }
}
