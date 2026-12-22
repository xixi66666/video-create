package cn.creator.workbench.service;

import cn.creator.workbench.api.WorkspaceCommand;
import cn.creator.workbench.persistence.WorkspaceMapper;
import com.google.gson.*;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;

import java.math.BigDecimal;
import java.nio.file.Path;
import java.util.List;
import java.util.Set;
import java.util.UUID;

import static org.junit.jupiter.api.Assertions.*;

/** 隔离 H2 集成测试：验证创作画布布局持久化、版本冲突、失败原子性与历史数据保护。 */
@SpringBootTest(webEnvironment = SpringBootTest.WebEnvironment.NONE, properties = {
        "spring.datasource.url=jdbc:h2:mem:creativecanvasit;MODE=MySQL;DB_CLOSE_DELAY=-1",
        "workbench.allow-local-workspace=true"
})
class CreativeCanvasIntegrationTest {
    @TempDir static Path files;

    @DynamicPropertySource
    static void properties(DynamicPropertyRegistry registry) {
        registry.add("workbench.files-dir", () -> files.toString());
    }

    @Autowired WorkspaceService workspace;
    @Autowired WorkspaceMapper mapper;

    private static JsonObject json(String value) {
        return JsonParser.parseString(value).getAsJsonObject();
    }

    private long version() {
        return workspace.load().get("version").getAsLong();
    }

    private String createProject(String prefix) {
        String id = prefix + "_" + UUID.randomUUID().toString().replace("-", "").substring(0, 10);
        var payload = new JsonObject();
        payload.addProperty("id", id);
        payload.addProperty("title", "画布集成测试 " + id);
        workspace.execute(new WorkspaceCommand("CREATE_PROJECT", payload, version()));
        return id;
    }

    private JsonObject project(JsonObject state, String id) {
        for (JsonElement raw : state.getAsJsonArray("projects")) {
            var item = raw.getAsJsonObject();
            if (id.equals(item.get("id").getAsString())) return item;
        }
        throw new AssertionError("作品不存在：" + id);
    }

    private JsonObject project(String id) {
        return project(workspace.load(), id);
    }

    private JsonObject storedLayout(String projectId) {
        return project(projectId).getAsJsonObject("creativeCanvas");
    }

    private static JsonObject savePayload(String projectId, JsonElement layout) {
        var payload = new JsonObject();
        payload.addProperty("projectId", projectId);
        if (layout != null) payload.add("layout", layout.deepCopy());
        return payload;
    }

    private static JsonArray array(JsonElement... items) {
        var result = new JsonArray();
        for (var item : items) result.add(item.deepCopy());
        return result;
    }

    private static JsonObject position(String id, double x, double y) {
        var item = new JsonObject();
        item.addProperty("id", id);
        item.addProperty("x", x);
        item.addProperty("y", y);
        return item;
    }

    private static JsonObject link(String source, String target) {
        var item = new JsonObject();
        item.addProperty("source", source);
        item.addProperty("target", target);
        return item;
    }

    private static JsonObject group(String id, String name, String... members) {
        var item = new JsonObject();
        item.addProperty("id", id);
        item.addProperty("name", name);
        var list = new JsonArray();
        for (String member : members) list.add(member);
        item.add("members", list);
        return item;
    }

    private static JsonObject layout(JsonElement version, JsonElement positions, JsonElement links, JsonElement groups) {
        var layout = new JsonObject();
        layout.add("version", version);
        layout.add("positions", positions);
        layout.add("links", links);
        layout.add("groups", groups);
        return layout;
    }

    private static JsonObject layout(JsonElement positions, JsonElement links, JsonElement groups) {
        return layout(new JsonPrimitive(1), positions, links, groups);
    }

    private static JsonObject validLayout() {
        return json("""
                {
                  "version": 1,
                  "positions": [
                    {"id": "script", "x": -100000, "y": 100000},
                    {"id": "spoken", "x": 0, "y": 0},
                    {"id": "storyboard", "x": 12.5, "y": -24.25},
                    {"id": "cast", "x": 1, "y": 2},
                    {"id": "lottery", "x": 3, "y": 4},
                    {"id": "shot:第一镜", "x": 100, "y": 200},
                    {"id": "shot:S01.2", "x": 300, "y": 400},
                    {"id": "character:char_1", "x": 500, "y": 600},
                    {"id": "need:need-1", "x": 700, "y": 800},
                    {"id": "batch:batch_1", "x": 900, "y": 1000},
                    {"id": "candidate:cand_1", "x": 1100, "y": 1200}
                  ],
                  "links": [
                    {"source": "shot:第一镜", "target": "character:char_1"},
                    {"source": "character:char_1", "target": "shot:第一镜"},
                    {"source": "need:need-1", "target": "batch:batch_1"},
                    {"source": "batch:batch_1", "target": "candidate:cand_1"}
                  ],
                  "groups": [
                    {"id": "group_1", "name": "人物与镜头", "members": ["shot:第一镜", "character:char_1"]},
                    {"id": "G2-ok", "name": "抽卡组", "members": ["need:need-1", "batch:batch_1", "candidate:cand_1"]}
                  ]
                }
                """);
    }

    private BusinessException rejected(String label, JsonObject payload, long expectedVersion, int expectedStatus) {
        var recordBefore = mapper.findWorkspace("local");
        long versionBefore = workspace.load().get("version").getAsLong();
        var error = assertThrows(BusinessException.class,
                () -> workspace.execute(new WorkspaceCommand("SAVE_CREATIVE_CANVAS", payload.deepCopy(), expectedVersion)), label);
        assertEquals(expectedStatus, error.getStatus(), label + " 状态码");
        assertEquals(versionBefore, workspace.load().get("version").getAsLong(), label + " 不得推进版本");
        var recordAfter = mapper.findWorkspace("local");
        assertEquals(recordBefore.getRevision(), recordAfter.getRevision(), label + " 不得推进数据库 revision");
        assertEquals(recordBefore.getPayload(), recordAfter.getPayload(), label + " 不得改写 workspace_document");
        return error;
    }

    private void rejectedLayout(String label, String projectId, JsonElement layout, long expectedVersion) {
        rejected(label, savePayload(projectId, layout), expectedVersion, 400);
    }

    @Test
    void roundTripPersistsOnlyLayoutAndLeavesHistoryAndOtherProjectsUntouched() {
        String projectA = createProject("canvas_a");
        String projectB = createProject("canvas_b");
        var before = workspace.load();
        assertFalse(project(before, projectA).has("creativeCanvas"));
        assertFalse(project(before, projectB).has("creativeCanvas"));
        long beforeVersion = before.get("version").getAsLong();
        long beforeRevision = mapper.findWorkspace("local").getRevision();
        var layout = validLayout();

        var saved = workspace.execute(new WorkspaceCommand("SAVE_CREATIVE_CANVAS", savePayload(projectA, layout), beforeVersion));
        assertEquals(beforeVersion + 1, saved.get("version").getAsLong());
        assertEquals(layout, project(saved, projectA).getAsJsonObject("creativeCanvas"));
        assertEquals(beforeVersion + 1, version());
        var record = mapper.findWorkspace("local");
        assertEquals(beforeRevision + 1, record.getRevision());
        var raw = JsonParser.parseString(record.getPayload()).getAsJsonObject();
        assertEquals(layout, project(raw, projectA).getAsJsonObject("creativeCanvas"));

        var after = workspace.load();
        var projectAAfter = project(after, projectA).deepCopy();
        assertEquals(layout, projectAAfter.getAsJsonObject("creativeCanvas"));
        projectAAfter.remove("creativeCanvas");
        assertEquals(project(before, projectA), projectAAfter, "除 creativeCanvas 外不得改动作品字段");
        assertEquals(project(before, projectB), project(after, projectB), "其他作品不得被改动");
        assertEquals(project(before, projectA).getAsJsonObject("nodes"), project(after, projectA).getAsJsonObject("nodes"));
        assertEquals(project(before, projectA).getAsJsonObject("approvals"), project(after, projectA).getAsJsonObject("approvals"));
        for (String key : before.keySet()) {
            if (Set.of("version", "projects").contains(key)) continue;
            assertEquals(before.get(key), after.get(key), "顶层字段不得被画布保存改动：" + key);
        }
        var beforeProjects = before.getAsJsonArray("projects");
        var afterProjects = after.getAsJsonArray("projects");
        assertEquals(beforeProjects.size(), afterProjects.size());
        for (int i = 0; i < beforeProjects.size(); i++) {
            var oldProject = beforeProjects.get(i).getAsJsonObject();
            var newProject = afterProjects.get(i).getAsJsonObject();
            if (projectA.equals(oldProject.get("id").getAsString())) continue;
            assertEquals(oldProject, newProject, "未修改作品不得被改动：" + oldProject.get("id").getAsString());
        }

        var second = layout(array(position("script", 1, 2), position("lottery", 3, 4)), array(link("script", "lottery")), new JsonArray());
        long versionBeforeSecond = after.get("version").getAsLong();
        var snapshot = project(after, projectA).deepCopy();
        snapshot.remove("creativeCanvas");
        workspace.execute(new WorkspaceCommand("SAVE_CREATIVE_CANVAS", savePayload(projectA, second), versionBeforeSecond));
        var projectASecond = project(projectA).deepCopy();
        assertEquals(second, projectASecond.getAsJsonObject("creativeCanvas"));
        projectASecond.remove("creativeCanvas");
        assertEquals(snapshot, projectASecond);
        assertEquals(versionBeforeSecond + 1, version());
    }

    @Test
    void legacyProjectWithoutStatusOrCreativeCanvasLoadsAndSavesCompatibly() {
        var state = workspace.load();
        JsonObject legacy = null;
        for (JsonElement raw : state.getAsJsonArray("projects")) {
            var item = raw.getAsJsonObject();
            if (!item.has("status") && !item.has("creativeCanvas")) {
                legacy = item;
                break;
            }
        }
        assertNotNull(legacy, "初始旧格式作品应缺少 status 与 creativeCanvas");
        String legacyId = legacy.get("id").getAsString();
        var legacyBefore = legacy.deepCopy();
        var canvas = json("""
                {"version":1,"positions":[{"id":"script","x":0,"y":0}],"links":[],"groups":[]}
                """);
        long beforeVersion = state.get("version").getAsLong();
        workspace.execute(new WorkspaceCommand("SAVE_CREATIVE_CANVAS", savePayload(legacyId, canvas), beforeVersion));
        var legacyAfter = project(legacyId).deepCopy();
        assertEquals(canvas, legacyAfter.getAsJsonObject("creativeCanvas"));
        legacyAfter.remove("creativeCanvas");
        assertEquals(legacyBefore, legacyAfter, "旧项目缺字段兼容且不产生其它字段变化");

        String fresh = createProject("canvas_legacy_fresh");
        assertFalse(project(fresh).has("creativeCanvas"), "未保存画布的旧/新项目不应被自动补字段");
    }

    @Test
    void staleOrFutureExpectedVersionIsRejectedAndKeepsSavedLayout() {
        String projectId = createProject("canvas_conflict");
        long start = version();
        var first = validLayout();
        workspace.execute(new WorkspaceCommand("SAVE_CREATIVE_CANVAS", savePayload(projectId, first), start));
        long saved = version();
        assertEquals(start + 1, saved);
        var recordBefore = mapper.findWorkspace("local");
        var second = layout(array(position("script", 5, 6)), new JsonArray(), new JsonArray());

        var stale = assertThrows(BusinessException.class,
                () -> workspace.execute(new WorkspaceCommand("SAVE_CREATIVE_CANVAS", savePayload(projectId, second), start)));
        assertEquals(409, stale.getStatus());
        assertEquals(saved, version());
        assertEquals(first, storedLayout(projectId));
        assertEquals(recordBefore.getRevision(), mapper.findWorkspace("local").getRevision());
        assertEquals(recordBefore.getPayload(), mapper.findWorkspace("local").getPayload());

        var future = assertThrows(BusinessException.class,
                () -> workspace.execute(new WorkspaceCommand("SAVE_CREATIVE_CANVAS", savePayload(projectId, second), saved + 1)));
        assertEquals(409, future.getStatus());
        assertEquals(first, storedLayout(projectId));

        createProject("canvas_conflict_other");
        long advanced = version();
        assertTrue(advanced > saved);
        var behind = assertThrows(BusinessException.class,
                () -> workspace.execute(new WorkspaceCommand("SAVE_CREATIVE_CANVAS", savePayload(projectId, second), saved)));
        assertEquals(409, behind.getStatus());
        assertEquals(first, storedLayout(projectId));
        var recordAfterOther = mapper.findWorkspace("local");
        assertEquals(recordBefore.getRevision() + 1, recordAfterOther.getRevision());

        var third = layout(array(position("script", 7, 8), position("lottery", 9, 10)), array(link("script", "lottery")), new JsonArray());
        workspace.execute(new WorkspaceCommand("SAVE_CREATIVE_CANVAS", savePayload(projectId, third), advanced));
        assertEquals(third, storedLayout(projectId));
        var replay = assertThrows(BusinessException.class,
                () -> workspace.execute(new WorkspaceCommand("SAVE_CREATIVE_CANVAS", savePayload(projectId, second), advanced)));
        assertEquals(409, replay.getStatus());
        assertEquals(third, storedLayout(projectId));
    }

    @Test
    void invalidInputsAndInactiveProjectsFailAtomically() {
        String projectId = createProject("canvas_invalid");
        var baseline = validLayout();
        workspace.execute(new WorkspaceCommand("SAVE_CREATIVE_CANVAS", savePayload(projectId, baseline), version()));
        var baselineProject = project(projectId).deepCopy();
        var baselineRecord = mapper.findWorkspace("local");
        long current = version();
        var emptyPositions = new JsonArray();
        var emptyLinks = new JsonArray();
        var emptyGroups = new JsonArray();

        rejected("缺少 layout", savePayload(projectId, null), current, 400);
        var nullLayout = savePayload(projectId, null);
        nullLayout.add("layout", JsonNull.INSTANCE);
        rejected("layout 为 null", nullLayout, current, 400);
        var arrayLayout = savePayload(projectId, null);
        arrayLayout.add("layout", new JsonArray());
        rejected("layout 非对象", arrayLayout, current, 400);
        var extraPayload = savePayload(projectId, baseline);
        extraPayload.addProperty("viewport", 1);
        rejected("payload 包含未知字段", extraPayload, current, 400);
        var noProject = new JsonObject();
        noProject.add("layout", baseline.deepCopy());
        rejected("缺少 projectId", noProject, current, 400);
        rejected("作品不存在", savePayload("missing_project", baseline), current, 404);

        var missingGroups = layout(emptyPositions, emptyLinks, emptyGroups);
        missingGroups.remove("groups");
        rejectedLayout("布局缺字段", projectId, missingGroups, current);
        var extraLayoutField = layout(emptyPositions, emptyLinks, emptyGroups);
        extraLayoutField.addProperty("viewport", 1);
        rejectedLayout("布局含未知字段", projectId, extraLayoutField, current);
        var noVersion = layout(emptyPositions, emptyLinks, emptyGroups);
        noVersion.remove("version");
        rejectedLayout("缺少版本", projectId, noVersion, current);
        for (JsonElement badVersion : List.of(new JsonPrimitive(2), new JsonPrimitive(0),
                new JsonPrimitive(1.5), new JsonPrimitive(1.0), new JsonPrimitive("1"), new JsonPrimitive(true))) {
            rejectedLayout("非法版本：" + badVersion, projectId, layout(badVersion, emptyPositions, emptyLinks, emptyGroups), current);
        }
        rejectedLayout("positions 非数组", projectId, layout(new JsonPrimitive("x"), emptyLinks, emptyGroups), current);
        rejectedLayout("positions 为 null", projectId, layout(JsonNull.INSTANCE, emptyLinks, emptyGroups), current);
        rejectedLayout("links 非数组", projectId, layout(array(position("script", 0, 0)), new JsonObject(), emptyGroups), current);
        rejectedLayout("groups 非数组", projectId, layout(array(position("script", 0, 0)), emptyLinks, new JsonPrimitive(1)), current);

        rejectedLayout("位置项非对象", projectId, layout(array(new JsonPrimitive("script")), emptyLinks, emptyGroups), current);
        var missingY = position("script", 0, 0);
        missingY.remove("y");
        rejectedLayout("位置缺少 y", projectId, layout(array(missingY), emptyLinks, emptyGroups), current);
        var extraPositionField = position("script", 0, 0);
        extraPositionField.addProperty("kind", "script");
        rejectedLayout("位置含额外字段", projectId, layout(array(extraPositionField), emptyLinks, emptyGroups), current);
        var stringX = position("script", 0, 0);
        stringX.addProperty("x", "0");
        rejectedLayout("x 为字符串", projectId, layout(array(stringX), emptyLinks, emptyGroups), current);
        var nullY = position("script", 0, 0);
        nullY.add("y", JsonNull.INSTANCE);
        rejectedLayout("y 为 null", projectId, layout(array(nullY), emptyLinks, emptyGroups), current);
        var booleanX = position("script", 0, 0);
        booleanX.addProperty("x", true);
        rejectedLayout("x 为布尔", projectId, layout(array(booleanX), emptyLinks, emptyGroups), current);
        rejectedLayout("x 超出上限", projectId, layout(array(position("script", 100000.01, 0)), emptyLinks, emptyGroups), current);
        rejectedLayout("y 超出下限", projectId, layout(array(position("script", 0, -100000.01)), emptyLinks, emptyGroups), current);
        var nan = position("script", 0, 0);
        nan.addProperty("x", Double.NaN);
        rejectedLayout("坐标为 NaN", projectId, layout(array(nan), emptyLinks, emptyGroups), current);
        var infinite = position("script", 0, 0);
        infinite.addProperty("y", Double.NEGATIVE_INFINITY);
        rejectedLayout("坐标为 Infinity", projectId, layout(array(infinite), emptyLinks, emptyGroups), current);
        var huge = position("script", 0, 0);
        huge.addProperty("x", new BigDecimal("1e999"));
        rejectedLayout("坐标超出有限范围", projectId, layout(array(huge), emptyLinks, emptyGroups), current);

        var missingId = new JsonObject();
        missingId.addProperty("x", 0);
        missingId.addProperty("y", 0);
        rejectedLayout("位置缺少 ID", projectId, layout(array(missingId), emptyLinks, emptyGroups), current);
        var numericId = new JsonObject();
        numericId.addProperty("id", 5);
        numericId.addProperty("x", 0);
        numericId.addProperty("y", 0);
        rejectedLayout("位置 ID 非字符串", projectId, layout(array(numericId), emptyLinks, emptyGroups), current);
        for (String badId : List.of("", "Script", "unknown:x", "node:N02", "script:extra", "shot:",
                "shot:" + "a".repeat(121), "shot:a\u0001b", "shot:a\nb", "shot:a b", "shot:a/b",
                "shot:http://example.com", "shot:a:b", "shot:<script>", "shot:../other")) {
            rejectedLayout("非法卡片 ID：" + badId.replace("\n", "\\n"), projectId,
                    layout(array(position(badId, 0, 0)), emptyLinks, emptyGroups), current);
        }
        rejectedLayout("卡片 ID 重复", projectId,
                layout(array(position("script", 0, 0), position("script", 5, 5)), emptyLinks, emptyGroups), current);
        var tooManyPositions = new JsonArray();
        for (int i = 0; i < 2001; i++) tooManyPositions.add(position("shot:s" + i, 0, 0));
        rejectedLayout("位置超过 2000", projectId, layout(tooManyPositions, emptyLinks, emptyGroups), current);

        var pairPositions = array(position("script", 0, 0), position("shot:s1", 1, 1));
        rejectedLayout("连线项非对象", projectId, layout(pairPositions, array(new JsonPrimitive("x")), emptyGroups), current);
        var missingTarget = link("script", "shot:s1");
        missingTarget.remove("target");
        rejectedLayout("连线缺少目标", projectId, layout(pairPositions, array(missingTarget), emptyGroups), current);
        var extraLinkField = link("script", "shot:s1");
        extraLinkField.addProperty("label", "dep");
        rejectedLayout("连线含额外字段", projectId, layout(pairPositions, array(extraLinkField), emptyGroups), current);
        var numericSource = link("script", "shot:s1");
        numericSource.addProperty("source", 7);
        rejectedLayout("连线源非字符串", projectId, layout(pairPositions, array(numericSource), emptyGroups), current);
        rejectedLayout("连线源不存在", projectId, layout(pairPositions, array(link("shot:ghost", "script")), emptyGroups), current);
        rejectedLayout("连线目标不存在", projectId, layout(pairPositions, array(link("script", "shot:ghost")), emptyGroups), current);
        rejectedLayout("连线自环", projectId, layout(pairPositions, array(link("script", "script")), emptyGroups), current);
        rejectedLayout("连线重复", projectId,
                layout(pairPositions, array(link("script", "shot:s1"), link("script", "shot:s1")), emptyGroups), current);
        rejectedLayout("连线 ID 非法", projectId, layout(pairPositions, array(link("bad:x", "script")), emptyGroups), current);
        var linkPositions = new JsonArray();
        for (int i = 0; i < 70; i++) linkPositions.add(position("shot:p" + i, 0, 0));
        var tooManyLinks = new JsonArray();
        for (int i = 0; i < 70 && tooManyLinks.size() < 4001; i++) {
            for (int j = 0; j < 70 && tooManyLinks.size() < 4001; j++) {
                if (i != j) tooManyLinks.add(link("shot:p" + i, "shot:p" + j));
            }
        }
        assertEquals(4001, tooManyLinks.size());
        rejectedLayout("连线超过 4000", projectId, layout(linkPositions, tooManyLinks, emptyGroups), current);

        var groupPositions = array(position("script", 0, 0), position("spoken", 1, 1), position("cast", 2, 2), position("lottery", 3, 3));
        rejectedLayout("分组项非对象", projectId, layout(groupPositions, emptyLinks, array(new JsonPrimitive("g"))), current);
        var missingGroupName = group("g1", "ok", "script", "spoken");
        missingGroupName.remove("name");
        rejectedLayout("分组缺少名称", projectId, layout(groupPositions, emptyLinks, array(missingGroupName)), current);
        var extraGroupField = group("g1", "ok", "script", "spoken");
        extraGroupField.addProperty("color", "#fff");
        rejectedLayout("分组含额外字段", projectId, layout(groupPositions, emptyLinks, array(extraGroupField)), current);
        var missingMembers = group("g1", "ok", "script", "spoken");
        missingMembers.remove("members");
        rejectedLayout("分组缺少成员", projectId, layout(groupPositions, emptyLinks, array(missingMembers)), current);
        for (String badGroupId : List.of("", "g 1", "组一", "g:1", "a".repeat(81))) {
            rejectedLayout("非法分组 ID：" + badGroupId, projectId,
                    layout(groupPositions, emptyLinks, array(group(badGroupId, "组", "script", "spoken"))), current);
        }
        rejectedLayout("分组名称为空", projectId, layout(groupPositions, emptyLinks, array(group("g1", "", "script", "spoken"))), current);
        rejectedLayout("分组名称为空白", projectId, layout(groupPositions, emptyLinks, array(group("g1", "   ", "script", "spoken"))), current);
        rejectedLayout("分组名称超过 40 字", projectId,
                layout(groupPositions, emptyLinks, array(group("g1", "字".repeat(41), "script", "spoken"))), current);
        var numericName = group("g1", "ok", "script", "spoken");
        numericName.addProperty("name", 12);
        rejectedLayout("分组名称非字符串", projectId, layout(groupPositions, emptyLinks, array(numericName)), current);
        var notArrayMembers = group("g1", "ok", "script", "spoken");
        notArrayMembers.addProperty("members", "script,spoken");
        rejectedLayout("分组成员非数组", projectId, layout(groupPositions, emptyLinks, array(notArrayMembers)), current);
        var nonStringMember = group("g1", "ok", "script", "spoken");
        var mixedMembers = new JsonArray();
        mixedMembers.add("script");
        mixedMembers.add(1);
        nonStringMember.add("members", mixedMembers);
        rejectedLayout("分组成员非字符串", projectId, layout(groupPositions, emptyLinks, array(nonStringMember)), current);
        rejectedLayout("分组仅一个成员", projectId,
                layout(groupPositions, emptyLinks, array(group("g1", "ok", "script"))), current);
        rejectedLayout("分组成员重复", projectId,
                layout(groupPositions, emptyLinks, array(group("g1", "ok", "script", "script"))), current);
        rejectedLayout("分组成员不存在", projectId,
                layout(groupPositions, emptyLinks, array(group("g1", "ok", "script", "shot:ghost"))), current);
        rejectedLayout("分组成员 ID 非法", projectId,
                layout(groupPositions, emptyLinks, array(group("g1", "ok", "script", "bad:x"))), current);
        rejectedLayout("分组 ID 重复", projectId,
                layout(groupPositions, emptyLinks, array(group("g1", "甲", "script", "spoken"), group("g1", "乙", "cast", "lottery"))), current);
        rejectedLayout("分组成员跨组重叠", projectId,
                layout(groupPositions, emptyLinks, array(group("g1", "甲", "script", "spoken"), group("g2", "乙", "spoken", "cast"))), current);
        var tooManyGroups = new JsonArray();
        for (int i = 0; i < 201; i++) tooManyGroups.add(group("g" + i, "组" + i, "script", "spoken"));
        rejectedLayout("分组超过 200", projectId, layout(groupPositions, emptyLinks, tooManyGroups), current);

        assertEquals(baseline, storedLayout(projectId));
        assertEquals(baselineProject, project(projectId));
        assertEquals(baselineRecord.getRevision(), mapper.findWorkspace("local").getRevision());
        assertEquals(baselineRecord.getPayload(), mapper.findWorkspace("local").getPayload());

        String pausedId = createProject("canvas_paused");
        var statusPayload = new JsonObject();
        statusPayload.addProperty("projectId", pausedId);
        statusPayload.addProperty("status", "PAUSED");
        workspace.execute(new WorkspaceCommand("SET_PROJECT_STATUS", statusPayload, version()));
        long pausedVersion = version();
        var pausedRecord = mapper.findWorkspace("local");
        var pausedProjectBefore = project(pausedId).deepCopy();
        rejected("非活动作品不得保存布局", savePayload(pausedId, layout(array(position("script", 0, 0)), emptyLinks, emptyGroups)), pausedVersion, 409);
        assertFalse(project(pausedId).has("creativeCanvas"));
        assertEquals(pausedProjectBefore, project(pausedId));
        assertEquals(pausedRecord.getPayload(), mapper.findWorkspace("local").getPayload());
        assertEquals(pausedRecord.getRevision(), mapper.findWorkspace("local").getRevision());
    }
}
