package cn.creator.workbench.service;

import cn.creator.workbench.api.WorkspaceCommand;
import cn.creator.workbench.persistence.MediaRecord;
import cn.creator.workbench.persistence.WorkspaceMapper;
import cn.creator.workbench.persistence.WorkspaceRecord;
import com.google.gson.*;
import org.junit.jupiter.api.Test;

import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.Mockito.*;

class VoiceProjectTest {
    private static JsonObject json(String value) {
        return JsonParser.parseString(value).getAsJsonObject();
    }

    private static JsonArray arr(String value) {
        return JsonParser.parseString(value).getAsJsonArray();
    }

    private static final class MemoryMapper implements WorkspaceMapper {
        String payload;
        long revision;

        @Override public WorkspaceRecord findWorkspace(String id) {
            if (payload == null) return null;
            var record = new WorkspaceRecord();
            record.setId(id);
            record.setPayload(payload);
            record.setRevision(revision);
            return record;
        }
        @Override public int insertWorkspace(String id, String value) {
            payload = value;
            revision = 0;
            return 1;
        }
        @Override public int updateWorkspace(String id, String value, long expectedRevision) {
            if (expectedRevision != revision) return 0;
            payload = value;
            revision++;
            return 1;
        }
        @Override public int insertFile(MediaRecord record) {
            throw new UnsupportedOperationException();
        }
        @Override public MediaRecord findFile(String id) {
            return null;
        }
    }

    private static final class Fixture {
        final MemoryMapper mapper = new MemoryMapper();
        final WorkspaceService workspace;

        Fixture() throws Exception {
            workspace = new WorkspaceService(mapper, mock(VisualCandidateService.class));
        }

        long version() {
            return workspace.load().get("version").getAsLong();
        }

        JsonObject state() {
            return workspace.load();
        }

        JsonObject exec(String type, JsonObject payload) {
            return workspace.execute(new WorkspaceCommand(type, payload, version()));
        }

        BusinessException rejected(String type, JsonObject payload) {
            long before = version();
            String beforeState = workspace.load().toString();
            var error = assertThrows(BusinessException.class,
                    () -> workspace.execute(new WorkspaceCommand(type, payload, before)));
            assertEquals(before, version(), "失败的命令不得推进版本");
            assertEquals(beforeState, workspace.load().toString(), "失败的命令不得改动工作区");
            return error;
        }

        JsonObject saveProfile(String id, int revision, String voiceRoleId, String voiceVersion, boolean allowed) {
            var profile = json("""
                    {"id":"%s","revision":%d,"name":"测试角色","ageGroup":"青年","voiceTraits":["清亮"],
                     "faceShape":"鹅蛋脸","appearance":"青衫","tags":["古风"],"voiceRoleId":"%s","voiceVersion":"%s",
                     "portraitAssetId":"","sourceUrl":"","rightsNote":"%s","voiceAllowed":%s,"portraitAllowed":false}
                    """.formatted(id, revision, voiceRoleId, voiceVersion, allowed ? "本人授权克隆" : "", allowed));
            var payload = new JsonObject();
            payload.add("profile", profile);
            exec("SAVE_CHARACTER_PROFILE", payload);
            return profile;
        }

        JsonObject createVoiceProject(String id, String title, String script, JsonArray cast) {
            var payload = new JsonObject();
            if (id != null) payload.addProperty("id", id);
            payload.addProperty("title", title);
            payload.addProperty("script", script);
            payload.add("cast", cast == null ? new JsonArray() : cast);
            return exec("CREATE_VOICE_PROJECT", payload);
        }

        JsonObject voiceProject(String id) {
            for (var raw : workspace.load().getAsJsonArray("voiceProjects")) {
                var item = raw.getAsJsonObject();
                if (id.equals(item.get("id").getAsString())) return item;
            }
            throw new AssertionError("配音项目不存在：" + id);
        }
    }

    private static JsonObject castRow(String speaker, String roleId, String name, String version) {
        var row = new JsonObject();
        row.addProperty("speaker", speaker);
        row.addProperty("roleId", roleId);
        row.addProperty("name", name);
        row.addProperty("version", version);
        return row;
    }

    private static JsonObject boundRow(String speaker, String roleId, String name, String version,
                                       String profileId, long profileRevision) {
        var row = castRow(speaker, roleId, name, version);
        row.addProperty("profileId", profileId);
        row.addProperty("profileRevision", profileRevision);
        return row;
    }

    private static JsonArray rows(JsonObject... rows) {
        var array = new JsonArray();
        for (var row : rows) array.add(row.deepCopy());
        return array;
    }

    private static JsonObject dubRequest(String id, JsonArray lines, JsonArray cast) {
        var request = new JsonObject();
        request.addProperty("action", "dub_start");
        request.addProperty("scope", "voiceProject");
        request.addProperty("projectId", id);
        request.add("lines", lines);
        request.add("cast", cast);
        return request;
    }

    @Test
    void createAndUpdateVoiceProjectPersistsWithoutTouchingVideoProjects() throws Exception {
        var fixture = new Fixture();
        var before = fixture.state();
        String projectsBefore = before.getAsJsonArray("projects").toString();
        var payload = json("""
                {"id":"vp_test_1","title":"  孙悟空试音  ","note":"试音备注",
                 "script":"孙悟空：师父。\\n无前缀台词",
                 "cast":[{"speaker":"孙悟空","roleId":"monkey_voice","name":"悟空音色","version":"1.0.0"}]}
                """);
        var created = fixture.exec("CREATE_VOICE_PROJECT", payload);
        assertEquals(before.get("version").getAsLong() + 1, created.get("version").getAsLong());
        assertEquals(projectsBefore, created.getAsJsonArray("projects").toString());
        assertEquals(1, created.getAsJsonArray("voiceProjects").size());
        var project = created.getAsJsonArray("voiceProjects").get(0).getAsJsonObject();
        assertEquals("vp_test_1", project.get("id").getAsString());
        assertEquals("孙悟空试音", project.get("title").getAsString());
        assertEquals("试音备注", project.get("note").getAsString());
        assertEquals("孙悟空：师父。\n无前缀台词", project.get("script").getAsString());
        assertEquals(1, project.getAsJsonArray("cast").size());
        var cast = project.getAsJsonArray("cast").get(0).getAsJsonObject();
        assertEquals("孙悟空", cast.get("speaker").getAsString());
        assertEquals("monkey_voice", cast.get("roleId").getAsString());
        assertFalse(cast.has("profileId"));
        assertEquals(0, project.getAsJsonArray("takes").size());
        assertTrue(project.get("createdAt").getAsString().length() > 10);
        assertEquals(project.get("createdAt").getAsString(), project.get("updatedAt").getAsString());

        // 自动生成 vp_ 前缀编号；未提供备注/台词/选角时写入默认值。
        var minimal = new JsonObject();
        minimal.addProperty("title", "自动编号");
        var second = fixture.exec("CREATE_VOICE_PROJECT", minimal).getAsJsonArray("voiceProjects").get(0).getAsJsonObject();
        assertTrue(second.get("id").getAsString().matches("vp_[a-f0-9-]{36}"), second.get("id").getAsString());
        assertEquals("", second.get("note").getAsString());
        assertEquals("", second.get("script").getAsString());
        assertEquals(0, second.getAsJsonArray("cast").size());

        // 只更新出现的字段，其余保持原值。
        var update = new JsonObject();
        update.addProperty("id", "vp_test_1");
        update.addProperty("title", "  新标题  ");
        update.addProperty("note", "更新备注");
        var updated = fixture.exec("UPDATE_VOICE_PROJECT", update);
        JsonObject afterUpdate = null;
        for (var raw : updated.getAsJsonArray("voiceProjects")) {
            var item = raw.getAsJsonObject();
            if ("vp_test_1".equals(item.get("id").getAsString())) afterUpdate = item;
        }
        assertNotNull(afterUpdate);
        assertEquals("新标题", afterUpdate.get("title").getAsString());
        assertEquals("更新备注", afterUpdate.get("note").getAsString());
        assertEquals("孙悟空：师父。\n无前缀台词", afterUpdate.get("script").getAsString());
        assertEquals(1, afterUpdate.getAsJsonArray("cast").size());
        assertEquals(projectsBefore, updated.getAsJsonArray("projects").toString());

        // 兼容 voiceProjectId，且允许更新台词。
        var compat = new JsonObject();
        compat.addProperty("voiceProjectId", "vp_test_1");
        compat.addProperty("script", "旁白：夜色渐深。");
        var compatState = fixture.exec("UPDATE_VOICE_PROJECT", compat);
        assertEquals("旁白：夜色渐深。", fixture.voiceProject("vp_test_1").get("script").getAsString());
        assertEquals(2, compatState.getAsJsonArray("voiceProjects").size());
    }

    @Test
    void createAndUpdateRejectInvalidFieldsScriptAndIdsWithoutMutatingState() throws Exception {
        var fixture = new Fixture();

        var emptyTitle = new JsonObject();
        emptyTitle.addProperty("title", "   ");
        assertEquals(400, fixture.rejected("CREATE_VOICE_PROJECT", emptyTitle).getStatus());
        var longTitle = new JsonObject();
        longTitle.addProperty("title", "题".repeat(101));
        assertEquals(400, fixture.rejected("CREATE_VOICE_PROJECT", longTitle).getStatus());
        var longNote = new JsonObject();
        longNote.addProperty("title", "备注过长");
        longNote.addProperty("note", "备".repeat(10001));
        assertEquals(400, fixture.rejected("CREATE_VOICE_PROJECT", longNote).getStatus());
        var badId = new JsonObject();
        badId.addProperty("id", "bad id!");
        badId.addProperty("title", "无效编号");
        assertEquals(400, fixture.rejected("CREATE_VOICE_PROJECT", badId).getStatus());
        var conflictId = new JsonObject();
        conflictId.addProperty("id", "sample_focus");
        conflictId.addProperty("title", "与视频作品冲突");
        assertEquals(400, fixture.rejected("CREATE_VOICE_PROJECT", conflictId).getStatus());

        var future = new StringBuilder();
        for (int i = 1; i <= 101; i++) future.append("旁白：第").append(i).append("句\n");
        var tooMany = new JsonObject();
        tooMany.addProperty("title", "句数超限");
        tooMany.addProperty("script", future.toString());
        var manyError = fixture.rejected("CREATE_VOICE_PROJECT", tooMany);
        assertEquals(400, manyError.getStatus());
        assertTrue(manyError.getMessage().contains("最多 100 句"), manyError.getMessage());

        var longLine = new JsonObject();
        longLine.addProperty("title", "单句超长");
        longLine.addProperty("script", "旁白：" + "字".repeat(1001));
        var lineError = fixture.rejected("CREATE_VOICE_PROJECT", longLine);
        assertEquals(400, lineError.getStatus());
        assertTrue(lineError.getMessage().contains("1000"), lineError.getMessage());

        var totalLines = new StringBuilder();
        for (int i = 0; i < 13; i++) totalLines.append("旁白：").append("长".repeat(1000)).append("\n");
        var tooLongTotal = new JsonObject();
        tooLongTotal.addProperty("title", "总长超限");
        tooLongTotal.addProperty("script", totalLines.toString());
        var totalError = fixture.rejected("CREATE_VOICE_PROJECT", tooLongTotal);
        assertEquals(400, totalError.getStatus());
        assertTrue(totalError.getMessage().contains("12000"), totalError.getMessage());

        var nonStringScript = new JsonObject();
        nonStringScript.addProperty("title", "类型错误");
        nonStringScript.add("script", new JsonPrimitive(1));
        assertEquals(400, fixture.rejected("CREATE_VOICE_PROJECT", nonStringScript).getStatus());

        // 合法边界：100 句、单句 1000 字、总正文 12000 字以内。
        var boundary = new JsonObject();
        boundary.addProperty("id", "vp_boundary");
        boundary.addProperty("title", "边界");
        var boundaryScript = new StringBuilder();
        for (int i = 0; i < 12; i++) boundaryScript.append("旁白：").append("边".repeat(1000)).append("\n");
        boundary.addProperty("script", boundaryScript.toString());
        fixture.exec("CREATE_VOICE_PROJECT", boundary);
        assertEquals(400, fixture.rejected("CREATE_VOICE_PROJECT", boundary).getStatus());

        var missingUpdate = new JsonObject();
        missingUpdate.addProperty("id", "vp_missing");
        missingUpdate.addProperty("title", "不存在");
        var notFound = fixture.rejected("UPDATE_VOICE_PROJECT", missingUpdate);
        assertEquals(404, notFound.getStatus());
        assertEquals("配音项目不存在", notFound.getMessage());

        var badTitle = new JsonObject();
        badTitle.addProperty("id", "vp_boundary");
        badTitle.addProperty("title", " ");
        assertEquals(400, fixture.rejected("UPDATE_VOICE_PROJECT", badTitle).getStatus());
        var badScript = new JsonObject();
        badScript.addProperty("id", "vp_boundary");
        badScript.addProperty("script", "旁白：" + "字".repeat(1001));
        assertEquals(400, fixture.rejected("UPDATE_VOICE_PROJECT", badScript).getStatus());
        var stored = fixture.voiceProject("vp_boundary");
        assertEquals(0, stored.getAsJsonArray("cast").size());
        assertTrue(stored.get("script").getAsString().contains("边".repeat(1000)));
    }

    @Test
    void castValidationReusesManagedProfilesAndAllowsRemovingExpiredBinding() throws Exception {
        var fixture = new Fixture();
        var badCast = new JsonArray();
        badCast.add(castRow("孙悟空", "Bad", "音色", "1.0.0"));
        var badCastPayload = new JsonObject();
        badCastPayload.addProperty("title", "非法角色编号");
        badCastPayload.add("cast", badCast);
        assertEquals(400, fixture.rejected("CREATE_VOICE_PROJECT", badCastPayload).getStatus());

        var duplicateCast = rows(
                castRow("孙悟空", "monkey_voice", "悟空音色", "1.0.0"),
                castRow("孙悟空", "other_voice", "其他音色", "1.0.0"));
        var dupPayload = new JsonObject();
        dupPayload.addProperty("title", "重复说话人");
        dupPayload.add("cast", duplicateCast);
        assertEquals(400, fixture.rejected("CREATE_VOICE_PROJECT", dupPayload).getStatus());

        // 绑定角色档案：版本/授权有效时保存规范化绑定。
        fixture.saveProfile("profile_vp", 0, "monkey_voice", "1.0.0", true);
        var boundPayload = new JsonObject();
        boundPayload.addProperty("id", "vp_bound");
        boundPayload.addProperty("title", "绑定档案");
        boundPayload.addProperty("script", "孙悟空：师父。");
        boundPayload.add("cast", rows(boundRow("孙悟空", "monkey_voice", "悟空音色", "1.0.0", "profile_vp", 1)));
        fixture.exec("CREATE_VOICE_PROJECT", boundPayload);
        var storedCast = fixture.voiceProject("vp_bound").getAsJsonArray("cast").get(0).getAsJsonObject();
        assertEquals("profile_vp", storedCast.get("profileId").getAsString());
        assertEquals(1, storedCast.get("profileRevision").getAsInt());

        // 绑定到已变更版本被拒绝，版本不变。
        var staleBound = new JsonObject();
        staleBound.addProperty("id", "vp_bound");
        staleBound.add("cast", rows(boundRow("孙悟空", "monkey_voice", "悟空音色", "1.0.0", "profile_vp", 2)));
        assertEquals(409, fixture.rejected("UPDATE_VOICE_PROJECT", staleBound).getStatus());

        // 档案更新并撤销授权；新绑定被拒绝，但纯移除过期绑定允许保留其余条目。
        fixture.saveProfile("profile_vp", 1, "monkey_voice", "1.0.0", false);
        var revokedBound = new JsonObject();
        revokedBound.addProperty("id", "vp_bound");
        revokedBound.add("cast", rows(boundRow("孙悟空", "monkey_voice", "悟空音色", "1.0.0", "profile_vp", 2)));
        var revokedError = fixture.rejected("UPDATE_VOICE_PROJECT", revokedBound);
        assertEquals(409, revokedError.getStatus());
        assertTrue(revokedError.getMessage().contains("撤销") || revokedError.getMessage().contains("未授权"),
                revokedError.getMessage());

        var removeStale = new JsonObject();
        removeStale.addProperty("id", "vp_bound");
        removeStale.add("cast", rows(
                castRow("白龙马", "horse_voice", "龙马音色", "1.0.0")));
        fixture.exec("UPDATE_VOICE_PROJECT", removeStale);
        var remaining = fixture.voiceProject("vp_bound").getAsJsonArray("cast");
        assertEquals(1, remaining.size());
        assertEquals("白龙马", remaining.get(0).getAsJsonObject().get("speaker").getAsString());

        // 新增选角不携带档案绑定，且传入新角色时不伪造旧档案字段。
        var unbound = rows(castRow("孙悟空", "other_voice", "其他音色", "1.0.0"));
        var update = new JsonObject();
        update.addProperty("id", "vp_bound");
        update.add("cast", unbound);
        fixture.exec("UPDATE_VOICE_PROJECT", update);
        var cast = fixture.voiceProject("vp_bound").getAsJsonArray("cast").get(0).getAsJsonObject();
        assertEquals("other_voice", cast.get("roleId").getAsString());
        assertFalse(cast.has("profileId"));
        assertFalse(cast.has("profileRevision"));
    }

    @Test
    void checkVoiceRequestValidatesVoiceProjectLinesCastAndAuthorization() throws Exception {
        var fixture = new Fixture();
        fixture.saveProfile("profile_dub", 0, "monkey_voice", "1.0.0", true);
        var cast = rows(
                boundRow("孙悟空", "monkey_voice", "悟空音色", "1.0.0", "profile_dub", 1),
                castRow("白龙马", "horse_voice", "龙马音色", "1.0.0"));
        var createPayload = new JsonObject();
        createPayload.addProperty("id", "vp_dub");
        createPayload.addProperty("title", "孙悟空配音");
        createPayload.addProperty("script", "孙悟空：师父。\n白龙马：等等我。");
        createPayload.add("cast", cast);
        fixture.exec("CREATE_VOICE_PROJECT", createPayload);
        var storedCast = fixture.voiceProject("vp_dub").getAsJsonArray("cast");

        var lines = arr("[{\"speaker\":\"孙悟空\",\"text\":\"师父。\"},{\"speaker\":\"白龙马\",\"text\":\"等等我。\"}]");

        // 正常匹配：无需存在任何视频作品；注入服务端 blockedVoicePairs 并移除伪造字段。
        var valid = dubRequest("vp_dub", lines, storedCast.deepCopy());
        valid.addProperty("blockedVoicePairs", "forged");
        assertDoesNotThrow(() -> fixture.workspace.checkVoiceRequest(valid));
        assertTrue(valid.get("blockedVoicePairs").isJsonArray());
        assertEquals("voiceProject", valid.get("scope").getAsString());
        assertEquals("vp_dub", valid.get("projectId").getAsString());

        // 未写说话人的台词按旁白解析。
        var plainPayload = new JsonObject();
        plainPayload.addProperty("id", "vp_plain");
        plainPayload.addProperty("title", "无前缀台词");
        plainPayload.addProperty("script", "夜色渐深。");
        fixture.exec("CREATE_VOICE_PROJECT", plainPayload);
        var plainRequest = dubRequest("vp_plain", arr("[{\"speaker\":\"旁白\",\"text\":\"夜色渐深。\"}]"), new JsonArray());
        assertDoesNotThrow(() -> fixture.workspace.checkVoiceRequest(plainRequest));

        // 台词变化 -> 409。
        var changedText = dubRequest("vp_dub",
                arr("[{\"speaker\":\"孙悟空\",\"text\":\"师父！\"},{\"speaker\":\"白龙马\",\"text\":\"等等我。\"}]"),
                storedCast.deepCopy());
        var textError = assertThrows(BusinessException.class, () -> fixture.workspace.checkVoiceRequest(changedText));
        assertEquals(409, textError.getStatus());
        assertTrue(textError.getMessage().contains("配音项目台词已变化"), textError.getMessage());

        var changedSpeaker = dubRequest("vp_dub",
                arr("[{\"speaker\":\"唐僧\",\"text\":\"师父。\"},{\"speaker\":\"白龙马\",\"text\":\"等等我。\"}]"),
                storedCast.deepCopy());
        assertEquals(409, assertThrows(BusinessException.class,
                () -> fixture.workspace.checkVoiceRequest(changedSpeaker)).getStatus());

        assertEquals(400, assertThrows(BusinessException.class,
                () -> fixture.workspace.checkVoiceRequest(dubRequest("vp_dub", new JsonArray(), storedCast.deepCopy()))).getStatus());
        assertEquals(400, assertThrows(BusinessException.class,
                () -> fixture.workspace.checkVoiceRequest(dubRequest("vp_dub",
                        arr("[{\"speaker\":\"孙悟空\"}]"), storedCast.deepCopy()))).getStatus());

        // 选角变化 -> 409；缺失/非数组 -> 400。
        var changedCast = rows(
                boundRow("孙悟空", "monkey_voice", "悟空音色", "1.0.0", "profile_dub", 1),
                castRow("白龙马", "other_horse", "龙马音色", "1.0.0"));
        var castError = assertThrows(BusinessException.class,
                () -> fixture.workspace.checkVoiceRequest(dubRequest("vp_dub", lines, changedCast)));
        assertEquals(409, castError.getStatus());
        assertTrue(castError.getMessage().contains("配音项目选角已更新"), castError.getMessage());
        assertEquals(409, assertThrows(BusinessException.class,
                () -> fixture.workspace.checkVoiceRequest(dubRequest("vp_dub", lines, new JsonArray()))).getStatus());
        var noCast = dubRequest("vp_dub", lines, storedCast.deepCopy());
        noCast.remove("cast");
        assertEquals(400, assertThrows(BusinessException.class, () -> fixture.workspace.checkVoiceRequest(noCast)).getStatus());

        // 不存在的配音项目、视频作品编号、非法范围与自动生成动作均拒绝。
        var missing = assertThrows(BusinessException.class,
                () -> fixture.workspace.checkVoiceRequest(dubRequest("vp_missing", lines, new JsonArray())));
        assertEquals(404, missing.getStatus());
        assertEquals("配音项目不存在", missing.getMessage());
        assertEquals(404, assertThrows(BusinessException.class,
                () -> fixture.workspace.checkVoiceRequest(dubRequest("sample_focus", lines, new JsonArray()))).getStatus());

        var autoRequest = dubRequest("vp_dub", lines, storedCast.deepCopy());
        autoRequest.addProperty("action", "dub_auto_start");
        var autoError = assertThrows(BusinessException.class, () -> fixture.workspace.checkVoiceRequest(autoRequest));
        assertEquals(400, autoError.getStatus());

        var badScope = dubRequest("vp_dub", lines, storedCast.deepCopy());
        badScope.addProperty("scope", "project");
        var scopeError = assertThrows(BusinessException.class, () -> fixture.workspace.checkVoiceRequest(badScope));
        assertEquals(400, scopeError.getStatus());
        assertTrue(scopeError.getMessage().contains("配音范围无效"), scopeError.getMessage());

        // 授权撤销/档案版本变化后，即使台词和选角与保存一致也拒绝。
        fixture.saveProfile("profile_dub", 1, "monkey_voice", "1.0.0", false);
        var revokedError = assertThrows(BusinessException.class,
                () -> fixture.workspace.checkVoiceRequest(dubRequest("vp_dub", lines, storedCast.deepCopy())));
        assertEquals(409, revokedError.getStatus());
        assertTrue(revokedError.getMessage().contains("配音待处理"), revokedError.getMessage());
    }

    @Test
    void videoProjectVoiceRequestsKeepExistingBehaviorWithoutScope() throws Exception {
        var fixture = new Fixture();
        var cast = new JsonObject();
        cast.addProperty("projectId", "sample_focus");
        cast.add("cast", rows(castRow("旁白", "narrator_one", "朗诵声", "1.0.0")));
        fixture.exec("SET_VOICE_CAST", cast);

        var request = new JsonObject();
        request.addProperty("action", "dub_start");
        request.addProperty("projectId", "sample_focus");
        request.add("lines", arr("[{\"speaker\":\"旁白\",\"text\":\"天亮了。\"}]"));
        request.add("cast", rows(castRow("旁白", "narrator_one", "朗诵声", "1.0.0")));
        assertDoesNotThrow(() -> fixture.workspace.checkVoiceRequest(request));
        assertFalse(request.has("scope"));

        var missing = new JsonObject();
        missing.addProperty("action", "dub_start");
        missing.addProperty("projectId", "missing_project");
        missing.add("lines", arr("[{\"speaker\":\"旁白\",\"text\":\"天亮了。\"}]"));
        var error = assertThrows(BusinessException.class, () -> fixture.workspace.checkVoiceRequest(missing));
        assertEquals(404, error.getStatus());
        assertEquals("作品不存在", error.getMessage());

        var scopedToVideo = new JsonObject();
        scopedToVideo.addProperty("action", "dub_start");
        scopedToVideo.addProperty("scope", "voiceProject");
        scopedToVideo.addProperty("projectId", "sample_focus");
        scopedToVideo.add("lines", arr("[{\"speaker\":\"旁白\",\"text\":\"天亮了。\"}]"));
        scopedToVideo.add("cast", rows(castRow("旁白", "narrator_one", "朗诵声", "1.0.0")));
        var missingVoice = assertThrows(BusinessException.class, () -> fixture.workspace.checkVoiceRequest(scopedToVideo));
        assertEquals(404, missingVoice.getStatus());
        assertEquals("配音项目不存在", missingVoice.getMessage());
    }
}
