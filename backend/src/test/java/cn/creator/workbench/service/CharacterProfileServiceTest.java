package cn.creator.workbench.service;

import cn.creator.workbench.persistence.MediaRecord;
import cn.creator.workbench.persistence.WorkspaceMapper;
import cn.creator.workbench.persistence.WorkspaceRecord;
import com.google.gson.*;
import org.junit.jupiter.api.Test;

import java.util.Set;

import static org.junit.jupiter.api.Assertions.*;

class CharacterProfileServiceTest {
    private static JsonObject workspace() {
        return JsonParser.parseString("""
                {"version":7,"projects":[{"id":"p1","status":"ACTIVE"},{"id":"p2","status":"ACTIVE"}],"assets":[]}
                """).getAsJsonObject();
    }

    private static JsonObject json(String value) {
        return JsonParser.parseString(value).getAsJsonObject();
    }

    private static JsonArray array(String value) {
        return JsonParser.parseString(value).getAsJsonArray();
    }

    private static JsonObject payload(JsonObject profile) {
        var payload = new JsonObject();
        payload.add("profile", profile);
        return payload;
    }

    private static JsonObject profile(String id, long revision, String name) {
        var profile = new JsonObject();
        profile.addProperty("id", id);
        profile.addProperty("revision", revision);
        profile.addProperty("name", name);
        profile.addProperty("ageGroup", "");
        profile.add("voiceTraits", new JsonArray());
        profile.addProperty("faceShape", "");
        profile.addProperty("appearance", "");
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

    private static JsonObject asset(String id, String projectId, String type, String fileId, String status, String note, String origin) {
        var asset = new JsonObject();
        asset.addProperty("id", id);
        asset.addProperty("name", id + ".png");
        asset.addProperty("type", type);
        asset.addProperty("size", 12);
        asset.addProperty("sha256", "a".repeat(64));
        asset.addProperty("fileRef", "/api/v1/files/" + fileId);
        asset.addProperty("projectId", projectId);
        asset.addProperty("source", "人工上传");
        asset.addProperty("createdAt", "2026-12-18T00:00:00Z");
        if (status != null) asset.addProperty("rightsStatus", status);
        if (note != null) asset.addProperty("rightsNote", note);
        if (origin != null) asset.addProperty("originAssetId", origin);
        return asset;
    }

    private static WorkspaceMapper mapper(String... existingFiles) {
        var files = Set.of(existingFiles);
        return new WorkspaceMapper() {
            public WorkspaceRecord findWorkspace(String id) { return null; }
            public int insertWorkspace(String id, String payload) { throw new AssertionError("不应写入工作区"); }
            public int updateWorkspace(String id, String payload, long expectedRevision) { throw new AssertionError("不应直接写入工作区"); }
            public int insertFile(MediaRecord record) { throw new AssertionError("不应写入素材记录"); }
            public MediaRecord findFile(String id) {
                if (!files.contains(id)) return null;
                var record = new MediaRecord();
                record.setId(id);
                record.setMediaType(id.startsWith("video") ? "video/mp4" : "image/png");
                return record;
            }
        };
    }

    private static JsonObject save(JsonObject state, JsonObject profile, WorkspaceMapper mapper) {
        CharacterProfileService.save(state, payload(profile), mapper);
        return profile(state, profile.get("id").getAsString());
    }

    private static JsonObject profile(JsonObject state, String id) {
        for (var raw : state.getAsJsonArray("characterProfiles")) {
            var item = raw.getAsJsonObject();
            if (id.equals(item.get("id").getAsString())) return item;
        }
        throw new AssertionError("角色档案不存在：" + id);
    }

    private static BusinessException failsSave(JsonObject state, JsonObject profile, WorkspaceMapper mapper, int status) {
        String before = state.toString();
        var error = assertThrows(BusinessException.class, () -> CharacterProfileService.save(state, payload(profile), mapper));
        assertEquals(status, error.getStatus(), error.getMessage());
        assertEquals(before, state.toString(), "失败时不得改动工作区状态");
        return error;
    }

    @Test
    void saveCreatesWithRevisionOneAndUpdatesByOptimisticRevision() {
        var state = workspace();
        var mapper = mapper();
        assertFalse(state.has("characterProfiles"), "旧工作区未保存前不自动写入新字段");

        var input = profile("profile_alpha", 0, "  沈青  ");
        input.addProperty("ageGroup", " 青年 ");
        input.add("voiceTraits", array("[\" 清亮 \",\"低沉\",\"清亮\"]"));
        input.add("tags", array("[\"古风\",\" 古风 \",\"侠客\"]"));
        input.addProperty("faceShape", " 鹅蛋脸 ");
        input.addProperty("appearance", " 青灰长袍，束发。 ");
        var created = save(state, input, mapper);
        assertEquals(1, created.get("revision").getAsInt());
        assertEquals("沈青", created.get("name").getAsString());
        assertEquals("青年", created.get("ageGroup").getAsString());
        assertEquals("清亮", created.getAsJsonArray("voiceTraits").get(0).getAsString());
        assertEquals(2, created.getAsJsonArray("voiceTraits").size());
        assertEquals(2, created.getAsJsonArray("tags").size());
        assertEquals("古风", created.getAsJsonArray("tags").get(0).getAsString());
        assertEquals("鹅蛋脸", created.get("faceShape").getAsString());
        assertEquals("青灰长袍，束发。", created.get("appearance").getAsString());
        assertEquals("", created.get("voiceRoleId").getAsString());
        assertEquals("", created.get("voiceVersion").getAsString());
        assertEquals("", created.get("portraitAssetId").getAsString());
        assertEquals("", created.get("sourceUrl").getAsString());
        assertEquals("", created.get("rightsNote").getAsString());
        assertFalse(created.get("voiceAllowed").getAsBoolean());
        assertFalse(created.get("portraitAllowed").getAsBoolean());
        assertEquals(15, created.size());
        assertEquals(1, state.getAsJsonArray("characterProfiles").size());

        var replay = profile("profile_alpha", 0, "重复创建");
        var duplicate = failsSave(state, replay, mapper, 409);
        assertTrue(duplicate.getMessage().contains("已存在"));

        var update = profile("profile_alpha", 1, "沈青改");
        update.addProperty("ageGroup", "青年");
        var updated = save(state, update, mapper);
        assertEquals(2, updated.get("revision").getAsInt());
        assertEquals("沈青改", updated.get("name").getAsString());
        assertEquals(1, state.getAsJsonArray("characterProfiles").size());

        var stale = failsSave(state, profile("profile_alpha", 1, "旧版本重放"), mapper, 409);
        assertTrue(stale.getMessage().contains("更新"));
        failsSave(state, profile("profile_alpha", 3, "未来版本"), mapper, 409);
        failsSave(state, profile("profile_missing", 1, "不存在"), mapper, 409);

        var second = profile("profile_beta", 0, "苏晚");
        save(state, second, mapper);
        assertEquals(2, state.getAsJsonArray("characterProfiles").size());
        assertEquals("沈青改", state.getAsJsonArray("characterProfiles").get(0).getAsJsonObject().get("name").getAsString());
    }

    @Test
    void rejectsMalformedFieldsUnknownKeysAndSpoofedTypes() {
        var state = workspace();
        var mapper = mapper();

        String before = state.toString();
        var missing = assertThrows(BusinessException.class, () -> CharacterProfileService.save(state, new JsonObject(), mapper));
        assertEquals(400, missing.getStatus());
        var notObject = new JsonObject();
        notObject.addProperty("profile", "x");
        assertEquals(400, assertThrows(BusinessException.class, () -> CharacterProfileService.save(state, notObject, mapper)).getStatus());
        assertEquals(before, state.toString());

        var unknown = profile("p_unknown", 0, "未知字段");
        unknown.addProperty("projectId", "p1");
        failsSave(state, unknown, mapper, 400);
        var forged = profile("p_forged", 0, "伪造字段");
        forged.addProperty("rightsStatus", "APPROVED");
        failsSave(state, forged, mapper, 400);

        for (String id : new String[]{"", "bad id", "中文编号", "a".repeat(101)}) {
            failsSave(state, profile(id, 0, "编号"), mapper, 400);
        }
        for (Object revision : new Object[]{"1", 1.5, -1, true}) {
            var item = profile("p_rev", 0, "版本");
            if (revision instanceof String s) item.addProperty("revision", s);
            else if (revision instanceof Number n) item.addProperty("revision", n.doubleValue());
            else item.addProperty("revision", true);
            failsSave(state, item, mapper, 400);
        }
        var missingRevision = profile("p_rev", 0, "版本");
        missingRevision.remove("revision");
        failsSave(state, missingRevision, mapper, 400);

        var badName = profile("p_name", 0, "   ");
        failsSave(state, badName, mapper, 400);
        var longName = profile("p_name", 0, "名".repeat(101));
        failsSave(state, longName, mapper, 400);
        var numericName = profile("p_name", 0, "名字");
        numericName.addProperty("name", 123);
        failsSave(state, numericName, mapper, 400);

        var longAge = profile("p_age", 0, "年龄");
        longAge.addProperty("ageGroup", "青".repeat(51));
        failsSave(state, longAge, mapper, 400);
        var wrongAge = profile("p_age", 0, "年龄");
        wrongAge.addProperty("ageGroup", 20);
        failsSave(state, wrongAge, mapper, 400);

        var wrongTraits = profile("p_traits", 0, "特征");
        wrongTraits.addProperty("voiceTraits", "清亮");
        failsSave(state, wrongTraits, mapper, 400);
        var numericTrait = profile("p_traits", 0, "特征");
        numericTrait.add("voiceTraits", array("[1]"));
        failsSave(state, numericTrait, mapper, 400);
        var blankTrait = profile("p_traits", 0, "特征");
        blankTrait.add("voiceTraits", array("[\"  \"]"));
        failsSave(state, blankTrait, mapper, 400);
        var longTrait = profile("p_traits", 0, "特征");
        longTrait.add("voiceTraits", array("[\"" + "声".repeat(51) + "\"]"));
        failsSave(state, longTrait, mapper, 400);
        var manyTraits = profile("p_traits", 0, "特征");
        var traits = new JsonArray();
        for (int i = 0; i < 21; i++) traits.add("特征" + i);
        manyTraits.add("voiceTraits", traits);
        failsSave(state, manyTraits, mapper, 400);

        var wrongTags = profile("p_tags", 0, "标签");
        wrongTags.add("tags", new JsonObject());
        failsSave(state, wrongTags, mapper, 400);
        var manyTags = profile("p_tags", 0, "标签");
        var tags = new JsonArray();
        for (int i = 0; i < 51; i++) tags.add("标签" + i);
        manyTags.add("tags", tags);
        failsSave(state, manyTags, mapper, 400);

        var longFace = profile("p_face", 0, "脸型");
        longFace.addProperty("faceShape", "脸".repeat(201));
        failsSave(state, longFace, mapper, 400);
        var longAppearance = profile("p_appearance", 0, "外貌");
        longAppearance.addProperty("appearance", "衣".repeat(2001));
        failsSave(state, longAppearance, mapper, 400);
        var longNote = profile("p_note", 0, "说明");
        longNote.addProperty("rightsNote", "权".repeat(2001));
        failsSave(state, longNote, mapper, 400);

        var badRole = profile("p_role", 0, "角色");
        badRole.addProperty("voiceRoleId", "Role-A");
        badRole.addProperty("voiceVersion", "1.0.0");
        failsSave(state, badRole, mapper, 400);
        var halfRole = profile("p_role", 0, "角色");
        halfRole.addProperty("voiceRoleId", "role_a");
        failsSave(state, halfRole, mapper, 400);
        var halfVersion = profile("p_role", 0, "角色");
        halfVersion.addProperty("voiceVersion", "1.0.0");
        failsSave(state, halfVersion, mapper, 400);
        var longVersion = profile("p_role", 0, "角色");
        longVersion.addProperty("voiceRoleId", "role_a");
        longVersion.addProperty("voiceVersion", "1".repeat(31));
        failsSave(state, longVersion, mapper, 400);

        var stringBool = profile("p_bool", 0, "布尔");
        stringBool.addProperty("voiceAllowed", "true");
        failsSave(state, stringBool, mapper, 400);
        var numberBool = profile("p_bool", 0, "布尔");
        numberBool.addProperty("portraitAllowed", 1);
        failsSave(state, numberBool, mapper, 400);
    }

    @Test
    void authorizationRequiresNoteBoundMaterialsAndReusableRootPortrait() {
        var state = workspace();
        var mapper = mapper("f1", "f2", "video1");
        var assets = state.getAsJsonArray("assets");

        var voiceMissingNote = profile("p1", 0, "声音");
        voiceMissingNote.addProperty("voiceAllowed", true);
        voiceMissingNote.addProperty("voiceRoleId", "role_a");
        voiceMissingNote.addProperty("voiceVersion", "1.0.0");
        var noteError = failsSave(state, voiceMissingNote, mapper, 400);
        assertTrue(noteError.getMessage().contains("授权说明"));

        var voiceMissingRole = profile("p1", 0, "声音");
        voiceMissingRole.addProperty("voiceAllowed", true);
        voiceMissingRole.addProperty("rightsNote", "本人授权克隆");
        failsSave(state, voiceMissingRole, mapper, 400);

        var voiceDraft = profile("p_voice", 0, "声音");
        voiceDraft.addProperty("voiceAllowed", true);
        voiceDraft.addProperty("voiceRoleId", "role_a");
        voiceDraft.addProperty("voiceVersion", "1.0.0");
        voiceDraft.addProperty("rightsNote", "本人授权克隆");
        assertEquals(1, save(state, voiceDraft, mapper).get("revision").getAsInt());

        var portraitMissingAsset = profile("p_portrait", 0, "肖像");
        portraitMissingAsset.addProperty("portraitAllowed", true);
        portraitMissingAsset.addProperty("rightsNote", "本人授权肖像");
        failsSave(state, portraitMissingAsset, mapper, 400);

        assets.add(asset("root", "p1", "image/png", "f1", "APPROVED", "允许本工作区跨作品复用", null));
        assets.add(asset("reused", "p2", "image/png", "f1", "APPROVED", "跨作品复用", "root"));
        assets.add(asset("legacy", "p1", "image/png", "f1", null, null, null));
        assets.add(asset("restricted", "p1", "image/png", "f1", "RESTRICTED", "已撤回", null));
        assets.add(asset("emptyNote", "p1", "image/png", "f1", "APPROVED", "", null));
        assets.add(asset("video", "p1", "video/mp4", "video1", "APPROVED", "视频", null));
        assets.add(asset("fakeImage", "p1", "image/png", "video1", "APPROVED", "伪装图片", null));
        assets.add(asset("missingFile", "p1", "image/png", "f404", "APPROVED", "缺原件", null));
        assets.add(asset("badOrigin", "p1", "image/png", "f1", "APPROVED", "来源缺失", "missing_root"));
        assets.add(asset("orphan", "p1", "image/png", "f1", "APPROVED", "孤儿", "cycle"));
        assets.add(asset("cycle", "p1", "image/png", "f1", "APPROVED", "循环", "orphan"));

        for (String portraitId : new String[]{"missing", "video", "fakeImage", "missingFile"}) {
            var item = profile("p_portrait", 0, "肖像");
            item.addProperty("portraitAssetId", portraitId);
            var error = failsSave(state, item, mapper, 400);
            assertTrue(error.getMessage().contains("肖像"), error.getMessage());
        }

        var draftPending = profile("p_draft", 0, "草稿肖像");
        draftPending.addProperty("portraitAssetId", "legacy");
        assertEquals(1, save(state, draftPending, mapper).get("revision").getAsInt());

        for (String portraitId : new String[]{"legacy", "restricted", "emptyNote"}) {
            var item = profile("p_portrait", 0, "肖像授权");
            item.addProperty("portraitAssetId", portraitId);
            item.addProperty("portraitAllowed", true);
            item.addProperty("rightsNote", "本人授权肖像复用");
            failsSave(state, item, mapper, 409);
        }
        var restricted = profile("p_portrait", 0, "肖像授权");
        restricted.addProperty("portraitAssetId", "restricted");
        restricted.addProperty("portraitAllowed", true);
        restricted.addProperty("rightsNote", "本人授权肖像复用");
        assertTrue(failsSave(state, restricted, mapper, 409).getMessage().contains("撤回"));

        for (String portraitId : new String[]{"badOrigin"}) {
            var item = profile("p_portrait", 0, "来源错误");
            item.addProperty("portraitAssetId", portraitId);
            item.addProperty("portraitAllowed", true);
            item.addProperty("rightsNote", "本人授权肖像复用");
            failsSave(state, item, mapper, 400);
        }
        var cyclic = profile("p_portrait", 0, "循环");
        cyclic.addProperty("portraitAssetId", "cycle");
        cyclic.addProperty("portraitAllowed", true);
        cyclic.addProperty("rightsNote", "本人授权肖像复用");
        assertTrue(failsSave(state, cyclic, mapper, 400).getMessage().contains("循环"));

        var approvedRoot = profile("p_rootAllowed", 0, "批准根素材");
        approvedRoot.addProperty("portraitAssetId", "root");
        approvedRoot.addProperty("portraitAllowed", true);
        approvedRoot.addProperty("rightsNote", "本人授权肖像复用");
        assertEquals(1, save(state, approvedRoot, mapper).get("revision").getAsInt());

        var approvedReuse = profile("p_reuseAllowed", 0, "批准复用素材");
        approvedReuse.addProperty("portraitAssetId", "reused");
        approvedReuse.addProperty("portraitAllowed", true);
        approvedReuse.addProperty("rightsNote", "本人授权肖像复用");
        assertEquals(1, save(state, approvedReuse, mapper).get("revision").getAsInt());

        assets.get(1).getAsJsonObject().addProperty("rightsStatus", "PENDING");
        var oldReuse = profile("p_reuseAllowed", 1, "批准复用素材");
        oldReuse.addProperty("portraitAssetId", "reused");
        oldReuse.addProperty("portraitAllowed", true);
        oldReuse.addProperty("rightsNote", "本人授权肖像复用");
        var reuseError = failsSave(state, oldReuse, mapper, 409);
        assertTrue(reuseError.getMessage().contains("尚未批准"));

        assets.get(1).getAsJsonObject().addProperty("rightsStatus", "APPROVED");
        assets.get(0).getAsJsonObject().addProperty("rightsStatus", "RESTRICTED");
        failsSave(state, oldReuse, mapper, 409);
        assets.get(0).getAsJsonObject().addProperty("rightsStatus", "APPROVED");
        assets.get(0).getAsJsonObject().addProperty("rightsNote", "");
        failsSave(state, oldReuse, mapper, 409);

        var badChain = asset("mismatch", "p1", "image/png", "f2", "APPROVED", "原件不一致", "root");
        assets.add(badChain);
        var mismatch = profile("p_reuseAllowed", 1, "原件不一致");
        mismatch.addProperty("portraitAssetId", "mismatch");
        mismatch.addProperty("portraitAllowed", true);
        mismatch.addProperty("rightsNote", "本人授权肖像复用");
        assertTrue(failsSave(state, mismatch, mapper, 400).getMessage().contains("原件不一致"));

        assets.remove(1);
        var reused = asset("reused", "p2", "image/png", "f1", "APPROVED", "跨作品复用", "root");
        assets.add(reused);
        assets.add(asset("root", "p1", "image/png", "f1", "APPROVED", "重复记录", null));
        var dupPortrait = profile("p_dup", 0, "重复素材");
        dupPortrait.addProperty("portraitAssetId", "root");
        failsSave(state, dupPortrait, mapper, 409);
    }

    @Test
    void sourceUrlOnlyAcceptsSafeHttpLinks() {
        var state = workspace();
        var mapper = mapper();
        String[] valid = {
                "", "https://example.com/ref", "http://example.com:8080/path/角色?from=test",
                "https://example.com/watch?id=12345&videoId=abc&v=xyz&video_id=9",
                "https://www.douyin.com/video/7123456789?modal_id=7123456789&author_id=123&sec_uid=MS4w&from=web_code_link&timestamp=1700000000&u_code=xyz&aweme_id=7123456789",
                "https://example.com/watch?keynote=1&author=abc&redesign=2"
        };
        int index = 0;
        for (String url : valid) {
            var item = profile("p_url" + (index++), 0, "来源");
            item.addProperty("sourceUrl", url);
            var saved = save(state, item, mapper);
            assertEquals(url.trim(), saved.get("sourceUrl").getAsString());
        }
        String[] invalid = {
                "javascript:alert(1)", "data:text/html,<script>alert(1)</script>", "file:///C:/secret.txt",
                "ftp://example.com/a", "//example.com/a", "https://user:pass@example.com/a",
                "https://user@example.com/a", "https://", "https://exa mple.com/a", "https://example.com/a\nb",
                "https://example.com/a\\b", "https://example.com/" + "a".repeat(1001),
                "https://example.com/v#part"
        };
        for (String url : invalid) {
            var item = profile("p_badurl", 0, "来源");
            item.addProperty("sourceUrl", url);
            var error = failsSave(state, item, mapper, 400);
            assertTrue(error.getMessage().contains("来源链接") || error.getMessage().contains("sourceUrl"), error.getMessage() + " <- " + url);
        }

        String sensitiveValue = "SENSITIVE_VALUE_98765";
        String[] sensitiveUrls = {
                "https://example.com/v?token=" + sensitiveValue,
                "https://example.com/v?Token=" + sensitiveValue,
                "https://example.com/v?%74oken=" + sensitiveValue,
                "https://example.com/v?%2574oken=" + sensitiveValue,
                "https://example.com/v?signature=" + sensitiveValue,
                "https://example.com/v?X-Amz-Signature=" + sensitiveValue,
                "https://example.com/v?sig=" + sensitiveValue,
                "https://example.com/v?sign=" + sensitiveValue,
                "https://example.com/v?api_key=" + sensitiveValue,
                "https://example.com/v?API%5FKEY=" + sensitiveValue,
                "https://example.com/v?apiKey=" + sensitiveValue,
                "https://example.com/v?credential=" + sensitiveValue,
                "https://example.com/v?password=" + sensitiveValue,
                "https://example.com/v?passwd=" + sensitiveValue,
                "https://example.com/v?auth=" + sensitiveValue,
                "https://example.com/v?auth_key=" + sensitiveValue,
                "https://example.com/v?authorization=" + sensitiveValue,
                "https://example.com/v?expires=9999999999",
                "https://example.com/v?expires_at=9999999999",
                "https://example.com/v?AccessToken=" + sensitiveValue,
                "https://example.com/v?key=" + sensitiveValue,
                "https://example.com/v?session=" + sensitiveValue,
                "https://example.com/v?secret=" + sensitiveValue,
                "https://example.com/v?cookie=" + sensitiveValue,
                "https://example.com/v?bearer=" + sensitiveValue,
                "https://example.com/v?oauth=" + sensitiveValue,
                "https://example.com/v?next=https%3A%2F%2Fother.example%2F%3Ftoken%3D" + sensitiveValue,
                "https://example.com/v#" + sensitiveValue,
                "https://example.com/v%23access_token%3D" + sensitiveValue,
                "https://example.com/v?a=1;token=" + sensitiveValue,
                "https://example.com/v?a=1&to%6ben=" + sensitiveValue
        };
        for (String url : sensitiveUrls) {
            var item = profile("p_sensitive", 0, "来源");
            item.addProperty("sourceUrl", url);
            var error = failsSave(state, item, mapper, 400);
            assertTrue(error.getMessage().contains("敏感") || error.getMessage().contains("片段"), error.getMessage() + " <- " + url);
            assertFalse(error.getMessage().contains(sensitiveValue), "错误信息不得回显敏感值");
            assertFalse(error.getMessage().contains("example.com/v"), "错误信息不得回显原始链接");
        }
    }

    @Test
    void voiceCastValidatesProfileBindingsAndKeepsLegacyRows() {
        var state = workspace();
        var mapper = mapper();
        var legacy = array("""
                [{"speaker":"旁白","roleId":"narrator_one","name":"朗诵","version":"1.0.0","extra":"ignored"}]
                """);
        var normalized = CharacterProfileService.voiceCast(state, legacy);
        assertEquals(4, normalized.get(0).getAsJsonObject().size());
        assertEquals("narrator_one", normalized.get(0).getAsJsonObject().get("roleId").getAsString());
        assertEquals(0, CharacterProfileService.voiceCast(state, new JsonArray()).size());

        assertEquals(400, assertThrows(BusinessException.class, () -> CharacterProfileService.voiceCast(state, array("[1]"))).getStatus());
        assertEquals(400, assertThrows(BusinessException.class, () -> CharacterProfileService.voiceCast(state, array(
                "[{\"speaker\":\"旁白\",\"roleId\":\"role_a\",\"name\":\"甲\",\"version\":\"1\"},{\"speaker\":\"旁白\",\"roleId\":\"role_b\",\"name\":\"乙\",\"version\":\"1\"}]"))).getStatus());
        assertEquals(400, assertThrows(BusinessException.class, () -> CharacterProfileService.voiceCast(state, array(
                "[{\"speaker\":\"旁白\",\"roleId\":\"Bad\",\"name\":\"甲\",\"version\":\"1\"}]"))).getStatus());

        var profile = profile("profile_voice", 0, "燕道士");
        profile.addProperty("voiceRoleId", "role_a");
        profile.addProperty("voiceVersion", "1.0.0");
        profile.addProperty("voiceAllowed", true);
        profile.addProperty("rightsNote", "本人授权克隆");
        save(state, profile, mapper);

        String bound = "[{\"speaker\":\"燕道士\",\"roleId\":\"role_a\",\"name\":\"青灰音色\",\"version\":\"1.0.0\",\"profileId\":\"profile_voice\",\"profileRevision\":1}]";
        var cast = CharacterProfileService.voiceCast(state, array(bound));
        assertEquals("profile_voice", cast.get(0).getAsJsonObject().get("profileId").getAsString());
        assertEquals(1, cast.get(0).getAsJsonObject().get("profileRevision").getAsInt());

        assertEquals(409, assertThrows(BusinessException.class, () -> CharacterProfileService.voiceCast(state, array(
                bound.replace("\"profileRevision\":1", "\"profileRevision\":2")))).getStatus());
        assertEquals(409, assertThrows(BusinessException.class, () -> CharacterProfileService.voiceCast(state, array(
                bound.replace("role_a", "role_b")))).getStatus());
        assertEquals(409, assertThrows(BusinessException.class, () -> CharacterProfileService.voiceCast(state, array(
                bound.replace("1.0.0", "1.0.1")))).getStatus());
        assertEquals(409, assertThrows(BusinessException.class, () -> CharacterProfileService.voiceCast(state, array(
                bound.replace("profile_voice", "profile_missing")))).getStatus());
        assertEquals(400, assertThrows(BusinessException.class, () -> CharacterProfileService.voiceCast(state, array(
                bound.replace(",\"profileRevision\":1", "")))).getStatus());
        assertEquals(400, assertThrows(BusinessException.class, () -> CharacterProfileService.voiceCast(state, array(
                "[{\"speaker\":\"燕道士\",\"roleId\":\"role_a\",\"name\":\"青灰音色\",\"version\":\"1.0.0\",\"profileRevision\":1}]"))).getStatus());
        assertEquals(400, assertThrows(BusinessException.class, () -> CharacterProfileService.voiceCast(state, array(
                bound.replace("\"profileId\":\"profile_voice\"", "\"profileId\":1")))).getStatus());

        var legacyWithEmptyProfile = array("[{\"speaker\":\"旁白\",\"roleId\":\"narrator_one\",\"name\":\"朗诵\",\"version\":\"1.0.0\",\"profileId\":\"\"}]");
        assertEquals("narrator_one", CharacterProfileService.voiceCast(state, legacyWithEmptyProfile).get(0).getAsJsonObject().get("roleId").getAsString());

        var next = profile("profile_voice", 1, "燕道士新");
        next.addProperty("voiceRoleId", "role_a");
        next.addProperty("voiceVersion", "1.0.0");
        next.addProperty("voiceAllowed", true);
        next.addProperty("rightsNote", "本人授权克隆");
        save(state, next, mapper);
        var updatedError = assertThrows(BusinessException.class, () -> CharacterProfileService.voiceCast(state, array(bound)));
        assertEquals(409, updatedError.getStatus());
        assertTrue(updatedError.getMessage().contains("更新"));
        var rebound = CharacterProfileService.voiceCast(state, array(bound.replace("\"profileRevision\":1", "\"profileRevision\":2")));
        assertEquals(2, rebound.get(0).getAsJsonObject().get("profileRevision").getAsInt());

        var revoked = profile("profile_voice", 2, "燕道士撤回");
        revoked.addProperty("voiceAllowed", false);
        save(state, revoked, mapper);
        var revokedError = assertThrows(BusinessException.class, () -> CharacterProfileService.voiceCast(state, array(
                bound.replace("\"profileRevision\":1", "\"profileRevision\":3"))));
        assertEquals(409, revokedError.getStatus());
        assertTrue(revokedError.getMessage().contains("撤销") || revokedError.getMessage().contains("未授权"), revokedError.getMessage());

        var remaining = CharacterProfileService.voiceCast(state, array(
                "[{\"speaker\":\"旁白\",\"roleId\":\"narrator_one\",\"name\":\"朗诵\",\"version\":\"1.0.0\"}]"));
        assertEquals(1, remaining.size());
        assertEquals(0, CharacterProfileService.voiceCast(state, new JsonArray()).size());

        profile(state, "profile_voice").addProperty("voiceAllowed", true);
        assertEquals(409, assertThrows(BusinessException.class, () -> CharacterProfileService.voiceCast(state, array(
                bound.replace("\"profileRevision\":1", "\"profileRevision\":3")))).getStatus());
    }

    @Test
    void checkVoiceRequestRejectsStaleOrRevokedBindingsInStoredOrRequestedCast() {
        var state = workspace();
        var mapper = mapper();
        var profile = profile("profile_check", 0, "苏晚");
        profile.addProperty("voiceRoleId", "role_b");
        profile.addProperty("voiceVersion", "2.0.0");
        profile.addProperty("voiceAllowed", true);
        profile.addProperty("rightsNote", "本人授权克隆");
        save(state, profile, mapper);

        var project = new JsonObject();
        project.addProperty("id", "p1");
        String boundStored = "[{\"speaker\":\"苏晚\",\"roleId\":\"role_b\",\"name\":\"清冷\",\"version\":\"2.0.0\",\"profileId\":\"profile_check\",\"profileRevision\":1}]";
        String legacyStored = "[{\"speaker\":\"旁白\",\"roleId\":\"narrator_one\",\"name\":\"朗诵\",\"version\":\"1.0.0\"}]";

        project.add("voiceCast", array(legacyStored));
        assertDoesNotThrow(() -> CharacterProfileService.checkVoiceRequest(state, project, new JsonObject()));
        assertDoesNotThrow(() -> CharacterProfileService.checkVoiceRequest(state, project, json("{\"cast\":[]}")));

        project.add("voiceCast", array(boundStored));
        assertDoesNotThrow(() -> CharacterProfileService.checkVoiceRequest(state, project, new JsonObject()));
        assertDoesNotThrow(() -> CharacterProfileService.checkVoiceRequest(state, project, json("{\"cast\":" + boundStored + "}")));

        var badRequest = json("{\"cast\":[{\"speaker\":\"苏晚\",\"roleId\":\"role_b\",\"name\":\"清冷\",\"version\":\"2.0.0\",\"profileId\":\"profile_check\",\"profileRevision\":2}]}");
        assertEquals(409, assertThrows(BusinessException.class, () -> CharacterProfileService.checkVoiceRequest(state, project, badRequest)).getStatus());

        var next = profile("profile_check", 1, "苏晚");
        next.addProperty("voiceRoleId", "role_b");
        next.addProperty("voiceVersion", "2.0.0");
        next.addProperty("voiceAllowed", true);
        next.addProperty("rightsNote", "本人授权克隆");
        save(state, next, mapper);
        var stale = assertThrows(BusinessException.class, () -> CharacterProfileService.checkVoiceRequest(state, project, new JsonObject()));
        assertEquals(409, stale.getStatus());
        assertTrue(stale.getMessage().contains("配音待处理"));
        assertTrue(stale.getMessage().contains("更新"));

        var revoked = profile("profile_check", 2, "苏晚撤回");
        revoked.addProperty("voiceAllowed", false);
        save(state, revoked, mapper);
        var revokedError = assertThrows(BusinessException.class, () -> CharacterProfileService.checkVoiceRequest(state, project, new JsonObject()));
        assertEquals(409, revokedError.getStatus());
        assertTrue(revokedError.getMessage().contains("撤销") || revokedError.getMessage().contains("未授权"));
        var requestRevoked = json("{\"cast\":[{\"speaker\":\"苏晚\",\"roleId\":\"role_b\",\"name\":\"清冷\",\"version\":\"2.0.0\",\"profileId\":\"profile_check\",\"profileRevision\":3}]}");
        assertTrue(assertThrows(BusinessException.class, () -> CharacterProfileService.checkVoiceRequest(state, json("{\"id\":\"p1\"}"), requestRevoked)).getMessage().contains("配音待处理"));

        project.add("voiceCast", new JsonArray());
        assertDoesNotThrow(() -> CharacterProfileService.checkVoiceRequest(state, project, new JsonObject()));
        project.remove("voiceCast");

        var rebound = "{\"cast\":[{\"speaker\":\"苏晚\",\"roleId\":\"role_b\",\"name\":\"清冷\",\"version\":\"2.0.0\",\"profileId\":\"profile_check\",\"profileRevision\":3}]}";
        assertEquals(409, assertThrows(BusinessException.class, () -> CharacterProfileService.checkVoiceRequest(state, project, json(rebound))).getStatus());

        var reauthorized = profile("profile_check", 3, "苏晚恢复");
        reauthorized.addProperty("voiceRoleId", "role_b");
        reauthorized.addProperty("voiceVersion", "2.0.0");
        reauthorized.addProperty("voiceAllowed", true);
        reauthorized.addProperty("rightsNote", "重新授权");
        save(state, reauthorized, mapper);
        String current = "{\"cast\":[{\"speaker\":\"苏晚\",\"roleId\":\"role_b\",\"name\":\"清冷\",\"version\":\"2.0.0\",\"profileId\":\"profile_check\",\"profileRevision\":4}]}";
        assertDoesNotThrow(() -> CharacterProfileService.checkVoiceRequest(state, project, json(current)));
        var wrongRole = json(current.replace("role_b", "role_c"));
        assertTrue(assertThrows(BusinessException.class, () -> CharacterProfileService.checkVoiceRequest(state, project, wrongRole)).getMessage().contains("声音角色或版本"));
        var wrongVersion = json(current.replace("2.0.0", "2.0.1"));
        assertTrue(assertThrows(BusinessException.class, () -> CharacterProfileService.checkVoiceRequest(state, project, wrongVersion)).getMessage().contains("声音角色或版本"));
        var missingRevision = json(current.replace(",\"profileRevision\":4", ""));
        assertEquals(409, assertThrows(BusinessException.class, () -> CharacterProfileService.checkVoiceRequest(state, project, missingRevision)).getStatus());
        var malformed = json("{\"cast\":\"x\"}");
        assertEquals(400, assertThrows(BusinessException.class, () -> CharacterProfileService.checkVoiceRequest(state, project, malformed)).getStatus());
    }

    @Test
    void strippedProfileFieldsCannotReuseRevokedManagedVoiceAndLegacyStaysCompatible() {
        var state = workspace();
        var mapper = mapper();
        var managed = profile("profile_managed", 0, "受管角色");
        managed.addProperty("voiceRoleId", "role_managed");
        managed.addProperty("voiceVersion", "1.0.0");
        managed.addProperty("voiceAllowed", true);
        managed.addProperty("rightsNote", "本人授权克隆");
        save(state, managed, mapper);

        String legacyRow = "[{\"speaker\":\"旁白\",\"roleId\":\"role_old\",\"name\":\"旧音色\",\"version\":\"9.9.9\"}]";
        String stripped = "[{\"speaker\":\"燕道士\",\"roleId\":\"role_managed\",\"name\":\"青灰音色\",\"version\":\"1.0.0\"}]";
        assertEquals(1, CharacterProfileService.voiceCast(state, array(legacyRow), new JsonArray()).size());
        assertEquals(1, CharacterProfileService.voiceCast(state, array(stripped), new JsonArray()).size());
        var authorizedProject = new JsonObject();
        authorizedProject.addProperty("id", "p_auth");
        assertDoesNotThrow(() -> CharacterProfileService.checkVoiceRequest(state, authorizedProject, json("{\"cast\":" + stripped + "}")));

        var revoke = profile("profile_managed", 1, "受管角色");
        revoke.addProperty("voiceRoleId", "role_managed");
        revoke.addProperty("voiceVersion", "1.0.0");
        revoke.addProperty("voiceAllowed", false);
        save(state, revoke, mapper);

        var rejected = assertThrows(BusinessException.class, () -> CharacterProfileService.voiceCast(state, array(stripped), new JsonArray()));
        assertEquals(409, rejected.getStatus());
        assertTrue(rejected.getMessage().contains("角色档案"));
        assertTrue(rejected.getMessage().contains("授权"));
        assertTrue(rejected.getMessage().contains("撤销"));
        assertTrue(rejected.getMessage().contains("重新"));
        assertEquals(1, CharacterProfileService.voiceCast(state, array(legacyRow), new JsonArray()).size());

        var project = new JsonObject();
        project.addProperty("id", "p1");
        var requestError = assertThrows(BusinessException.class, () -> CharacterProfileService.checkVoiceRequest(state, project, json("{\"cast\":" + stripped + "}")));
        assertEquals(409, requestError.getStatus());
        assertTrue(requestError.getMessage().contains("配音待处理"));
        project.add("voiceCast", array(legacyRow));
        assertDoesNotThrow(() -> CharacterProfileService.checkVoiceRequest(state, project, new JsonObject()));
        project.add("voiceCast", array(stripped));
        assertEquals(409, assertThrows(BusinessException.class, () -> CharacterProfileService.checkVoiceRequest(state, project, new JsonObject())).getStatus());
        String boundRevoked = "[{\"speaker\":\"燕道士\",\"roleId\":\"role_managed\",\"name\":\"青灰音色\",\"version\":\"1.0.0\",\"profileId\":\"profile_managed\",\"profileRevision\":2}]";
        assertEquals(409, assertThrows(BusinessException.class, () -> CharacterProfileService.voiceCast(state, array(boundRevoked), array(stripped))).getStatus());

        // 即使作品旧绑定被移除，只要档案仍保留该声音角色与版本关联，也不得降级为无档案旧选角。
        state.getAsJsonArray("projects").get(0).getAsJsonObject().add("voiceCast", array(boundRevoked));
        state.getAsJsonArray("projects").get(0).getAsJsonObject().add("voiceCast", new JsonArray());
        assertEquals(409, assertThrows(BusinessException.class, () -> CharacterProfileService.voiceCast(state, array(stripped), new JsonArray())).getStatus());

        // 已撤销档案清空声音角色和版本后，只要其他作品仍有该档案绑定，相同声音角色与版本仍视为受管。
        var cleared = profile("profile_cleared", 0, "清空绑定角色");
        cleared.addProperty("voiceRoleId", "role_cleared");
        cleared.addProperty("voiceVersion", "2.0.0");
        cleared.addProperty("voiceAllowed", true);
        cleared.addProperty("rightsNote", "本人授权克隆");
        save(state, cleared, mapper);
        var clearedRevoke = profile("profile_cleared", 1, "清空绑定角色");
        clearedRevoke.addProperty("voiceAllowed", false);
        save(state, clearedRevoke, mapper);
        String clearedBound = "[{\"speaker\":\"苏晚\",\"roleId\":\"role_cleared\",\"name\":\"清冷\",\"version\":\"2.0.0\",\"profileId\":\"profile_cleared\",\"profileRevision\":2}]";
        String clearedStripped = "[{\"speaker\":\"苏晚\",\"roleId\":\"role_cleared\",\"name\":\"清冷\",\"version\":\"2.0.0\"}]";
        state.getAsJsonArray("projects").get(1).getAsJsonObject().add("voiceCast", array(clearedBound));
        assertEquals(409, assertThrows(BusinessException.class, () -> CharacterProfileService.voiceCast(state, array(clearedStripped), new JsonArray())).getStatus());

        // 同一声音角色与版本另有当前有效授权的档案时，不阻断无档案提交。
        var second = profile("profile_other_auth", 0, "同音色授权");
        second.addProperty("voiceRoleId", "role_managed");
        second.addProperty("voiceVersion", "1.0.0");
        second.addProperty("voiceAllowed", true);
        second.addProperty("rightsNote", "授权同一音色");
        save(state, second, mapper);
        assertDoesNotThrow(() -> CharacterProfileService.voiceCast(state, array(stripped), new JsonArray()));

        // 已撤销档案自身绑定仍被拒绝，不因另一档案授权而放行。
        assertEquals(409, assertThrows(BusinessException.class, () -> CharacterProfileService.voiceCast(state, array(boundRevoked), new JsonArray())).getStatus());
        // 修订号异常的授权档案不能算作当前有效授权。
        profile(state, "profile_other_auth").addProperty("revision", 0);
        assertEquals(409, assertThrows(BusinessException.class, () -> CharacterProfileService.voiceCast(state, array(stripped), new JsonArray())).getStatus());
    }

    @Test
    void multipleExpiredBindingsCanRemoveOneWithoutModifyingOthersAndStillRejectSynthesis() {
        var state = workspace();
        var mapper = mapper();
        var first = profile("profile_a", 0, "甲");
        first.addProperty("voiceRoleId", "role_a");
        first.addProperty("voiceVersion", "1.0.0");
        first.addProperty("voiceAllowed", true);
        first.addProperty("rightsNote", "授权甲");
        save(state, first, mapper);
        var second = profile("profile_b", 0, "乙");
        second.addProperty("voiceRoleId", "role_b");
        second.addProperty("voiceVersion", "1.0.0");
        second.addProperty("voiceAllowed", true);
        second.addProperty("rightsNote", "授权乙");
        save(state, second, mapper);

        String previousJson = "[{\"speaker\":\"甲\",\"roleId\":\"role_a\",\"name\":\"音色甲\",\"version\":\"1.0.0\",\"profileId\":\"profile_a\",\"profileRevision\":1},"
                + "{\"speaker\":\"乙\",\"roleId\":\"role_b\",\"name\":\"音色乙\",\"version\":\"1.0.0\",\"profileId\":\"profile_b\",\"profileRevision\":1,\"legacyExtra\":\"旧字段保留\"},"
                + "{\"speaker\":\"旁白\",\"roleId\":\"role_legacy\",\"name\":\"旧音色\",\"version\":\"3.0.0\"}]";
        var previous = array(previousJson);

        var revokeA = profile("profile_a", 1, "甲");
        revokeA.addProperty("voiceRoleId", "role_a");
        revokeA.addProperty("voiceVersion", "1.0.0");
        revokeA.addProperty("voiceAllowed", false);
        save(state, revokeA, mapper);
        var revokeB = profile("profile_b", 1, "乙");
        revokeB.addProperty("voiceRoleId", "role_b");
        revokeB.addProperty("voiceVersion", "1.0.0");
        revokeB.addProperty("voiceAllowed", false);
        save(state, revokeB, mapper);

        // 新增条目同时保留过期绑定：拒绝。
        var withNew = array(previousJson);
        withNew.add(json("{\"speaker\":\"新人\",\"roleId\":\"role_legacy\",\"name\":\"旧音色\",\"version\":\"3.0.0\"}"));
        assertEquals(409, assertThrows(BusinessException.class, () -> CharacterProfileService.voiceCast(state, withNew, previous)).getStatus());

        // 移除甲但同时把乙剥离档案字段：不是纯移除，拒绝。
        var changedB = array(previousJson);
        changedB.remove(0);
        var strippedB = changedB.get(0).getAsJsonObject();
        strippedB.remove("profileId");
        strippedB.remove("profileRevision");
        strippedB.remove("legacyExtra");
        assertEquals(409, assertThrows(BusinessException.class, () -> CharacterProfileService.voiceCast(state, changedB, previous)).getStatus());

        // 只移除甲，乙与旁白原样保留（含额外旧字段）。
        var removeA = array(previousJson);
        removeA.remove(0);
        var kept = CharacterProfileService.voiceCast(state, removeA, previous);
        assertEquals(2, kept.size());
        assertEquals(previous.get(1), kept.get(0));
        assertEquals(previous.get(2), kept.get(1));
        assertTrue(kept.get(0).getAsJsonObject().has("legacyExtra"));

        // 仍带过期绑定合成时拒绝。
        var project = new JsonObject();
        project.addProperty("id", "p1");
        project.add("voiceCast", kept);
        var synthError = assertThrows(BusinessException.class, () -> CharacterProfileService.checkVoiceRequest(state, project, new JsonObject()));
        assertEquals(409, synthError.getStatus());
        assertTrue(synthError.getMessage().contains("配音待处理"));

        // 合成请求里剥离乙的档案字段同样拒绝。
        var strippedRequest = json("{\"cast\":[{\"speaker\":\"乙\",\"roleId\":\"role_b\",\"name\":\"音色乙\",\"version\":\"1.0.0\"}]}");
        var strippedError = assertThrows(BusinessException.class, () -> CharacterProfileService.checkVoiceRequest(state, json("{\"id\":\"p2\"}"), strippedRequest));
        assertEquals(409, strippedError.getStatus());
        assertTrue(strippedError.getMessage().contains("配音待处理"));
        assertTrue(strippedError.getMessage().contains("授权"));

        // 再只移除乙，保留旁白旧选角，合成通过。
        var removeB = new JsonArray();
        removeB.add(previous.get(2).deepCopy());
        var kept2 = CharacterProfileService.voiceCast(state, removeB, kept);
        assertEquals(1, kept2.size());
        assertEquals(previous.get(2), kept2.get(0));
        project.add("voiceCast", kept2);
        assertDoesNotThrow(() -> CharacterProfileService.checkVoiceRequest(state, project, new JsonObject()));

        // 移除后仍不能把已撤销受管音色剥离档案字段重新加入。
        assertEquals(409, assertThrows(BusinessException.class, () -> CharacterProfileService.voiceCast(state,
                array("[{\"speaker\":\"甲\",\"roleId\":\"role_a\",\"name\":\"音色甲\",\"version\":\"1.0.0\"}]"), kept2)).getStatus());
        assertEquals(409, assertThrows(BusinessException.class, () -> CharacterProfileService.voiceCast(state,
                array("[{\"speaker\":\"乙\",\"roleId\":\"role_b\",\"name\":\"音色乙\",\"version\":\"1.0.0\"}]"), kept2)).getStatus());
    }

    @Test
    void replacedOrClearedVoicePairsPersistInDedupedHistoryAndCanBeReauthorized() {
        var state = workspace();
        var mapper = mapper();
        String legacy = "[{\"speaker\":\"旁白\",\"roleId\":\"role_free\",\"name\":\"自由音色\",\"version\":\"1.0.0\"}]";
        assertFalse(state.has("characterVoiceHistory"));
        assertEquals(0, CharacterProfileService.blockedVoicePairs(state, "").size());
        assertEquals(1, CharacterProfileService.voiceCast(state, array(legacy), new JsonArray()).size());

        var profileA = profile("profile_hist_a", 0, "甲");
        profileA.addProperty("voiceRoleId", "role_hist_a");
        profileA.addProperty("voiceVersion", "1.0.0");
        profileA.addProperty("voiceAllowed", true);
        profileA.addProperty("rightsNote", "隐私说明文字不可进入历史");
        save(state, profileA, mapper);
        assertFalse(state.has("characterVoiceHistory"), "首次创建不含旧配对，不写历史");
        assertEquals(0, CharacterProfileService.blockedVoicePairs(state, "").size());
        assertEquals(1, CharacterProfileService.voiceCast(state,
                array("[{\"speaker\":\"甲\",\"roleId\":\"role_hist_a\",\"name\":\"甲音色\",\"version\":\"1.0.0\"}]"), new JsonArray()).size());

        var replaceA = profile("profile_hist_a", 1, "甲");
        replaceA.addProperty("voiceRoleId", "role_hist_a2");
        replaceA.addProperty("voiceVersion", "2.0.0");
        replaceA.addProperty("voiceAllowed", true);
        replaceA.addProperty("rightsNote", "新说明");
        save(state, replaceA, mapper);
        var history = state.getAsJsonArray("characterVoiceHistory");
        assertEquals(1, history.size());
        assertEquals(2, history.get(0).getAsJsonObject().size());
        assertEquals("role_hist_a", history.get(0).getAsJsonObject().get("roleId").getAsString());
        assertEquals("1.0.0", history.get(0).getAsJsonObject().get("version").getAsString());
        assertFalse(history.toString().contains("隐私说明"));
        assertFalse(history.toString().contains("甲"));
        var blocked = CharacterProfileService.blockedVoicePairs(state, "");
        assertEquals(1, blocked.size());
        assertEquals("role_hist_a", blocked.get(0).getAsJsonObject().get("roleId").getAsString());
        assertEquals("1.0.0", blocked.get(0).getAsJsonObject().get("version").getAsString());
        var rejected = assertThrows(BusinessException.class, () -> CharacterProfileService.voiceCast(state,
                array("[{\"speaker\":\"甲\",\"roleId\":\"role_hist_a\",\"name\":\"甲音色\",\"version\":\"1.0.0\"}]"), new JsonArray()));
        assertEquals(409, rejected.getStatus());
        assertTrue(rejected.getMessage().contains("角色档案"));
        assertEquals(1, CharacterProfileService.voiceCast(state, array(legacy), new JsonArray()).size());

        var profileB = profile("profile_hist_b", 0, "乙");
        profileB.addProperty("voiceRoleId", "role_hist_a");
        profileB.addProperty("voiceVersion", "1.0.0");
        profileB.addProperty("voiceAllowed", true);
        profileB.addProperty("rightsNote", "乙授权");
        save(state, profileB, mapper);
        assertEquals(0, CharacterProfileService.blockedVoicePairs(state, "").size());
        assertDoesNotThrow(() -> CharacterProfileService.voiceCast(state,
                array("[{\"speaker\":\"甲\",\"roleId\":\"role_hist_a\",\"name\":\"甲音色\",\"version\":\"1.0.0\"}]"), new JsonArray()));
        var replaceB = profile("profile_hist_b", 1, "乙");
        replaceB.addProperty("voiceRoleId", "role_hist_b");
        replaceB.addProperty("voiceVersion", "1.0.0");
        save(state, replaceB, mapper);
        history = state.getAsJsonArray("characterVoiceHistory");
        assertEquals(1, history.size(), "相同旧配对只保留一条");

        var clearB = profile("profile_hist_b", 2, "乙");
        clearB.addProperty("voiceAllowed", false);
        save(state, clearB, mapper);
        history = state.getAsJsonArray("characterVoiceHistory");
        assertEquals(2, history.size());
        assertEquals("role_hist_a", history.get(0).getAsJsonObject().get("roleId").getAsString());
        assertEquals("role_hist_b", history.get(1).getAsJsonObject().get("roleId").getAsString());

        var reauthorize = profile("profile_hist_b", 3, "乙");
        reauthorize.addProperty("voiceRoleId", "role_hist_a");
        reauthorize.addProperty("voiceVersion", "1.0.0");
        reauthorize.addProperty("voiceAllowed", true);
        reauthorize.addProperty("rightsNote", "重新有效授权");
        save(state, reauthorize, mapper);
        var afterReauth = CharacterProfileService.blockedVoicePairs(state, "");
        assertEquals(1, afterReauth.size());
        assertEquals("role_hist_b", afterReauth.get(0).getAsJsonObject().get("roleId").getAsString());
        assertDoesNotThrow(() -> CharacterProfileService.voiceCast(state,
                array("[{\"speaker\":\"甲\",\"roleId\":\"role_hist_a\",\"name\":\"甲音色\",\"version\":\"1.0.0\"}]"), new JsonArray()));

        var revoke = profile("profile_hist_b", 4, "乙");
        revoke.addProperty("voiceRoleId", "role_hist_a");
        revoke.addProperty("voiceVersion", "1.0.0");
        revoke.addProperty("voiceAllowed", false);
        save(state, revoke, mapper);
        assertTrue(CharacterProfileService.blockedVoicePairs(state, "").toString().contains("role_hist_a"));

        var beforeFailure = state.toString();
        var badUpdate = profile("profile_hist_b", 5, "乙");
        badUpdate.addProperty("sourceUrl", "javascript:alert(1)");
        badUpdate.addProperty("voiceAllowed", false);
        failsSave(state, badUpdate, mapper, 400);
        assertEquals(beforeFailure, state.toString());
        var staleUpdate = profile("profile_hist_b", 4, "乙");
        staleUpdate.addProperty("voiceAllowed", false);
        failsSave(state, staleUpdate, mapper, 409);
        assertEquals(beforeFailure, state.toString());

        var corrupt = state.deepCopy();
        corrupt.addProperty("characterVoiceHistory", "not-array");
        var corruptProfile = profile("profile_hist_b", 5, "乙");
        corruptProfile.addProperty("voiceRoleId", "role_hist_c");
        corruptProfile.addProperty("voiceVersion", "1.0.0");
        corruptProfile.addProperty("voiceAllowed", true);
        corruptProfile.addProperty("rightsNote", "新授权");
        var beforeCorrupt = corrupt.toString();
        var corruptError = assertThrows(BusinessException.class, () -> CharacterProfileService.save(corrupt, payload(corruptProfile), mapper));
        assertEquals(409, corruptError.getStatus());
        assertEquals(beforeCorrupt, corrupt.toString());
    }

    @Test
    void duplicateAndCorruptStoredProfilesAreRejectedWithoutSideEffects() {
        var state = workspace();
        var mapper = mapper();
        save(state, profile("p_dup", 0, "甲"), mapper);
        state.getAsJsonArray("characterProfiles").add(profile("p_dup", 1, "乙"));
        var before = state.toString();
        assertEquals(409, failsSave(state, profile("p_dup", 1, "丙"), mapper, 409).getStatus());
        assertEquals(before, state.toString());

        var corrupt = workspace();
        var array = new JsonArray();
        array.add("not-object");
        corrupt.add("characterProfiles", array);
        assertEquals(409, failsSave(corrupt, profile("p_new", 0, "新"), mapper, 409).getStatus());
        assertEquals(409, assertThrows(BusinessException.class, () -> CharacterProfileService.voiceCast(corrupt, array(
                "[{\"speaker\":\"甲\",\"roleId\":\"role_a\",\"name\":\"音色\",\"version\":\"1\",\"profileId\":\"p_new\",\"profileRevision\":1}]"))).getStatus());
    }
}
