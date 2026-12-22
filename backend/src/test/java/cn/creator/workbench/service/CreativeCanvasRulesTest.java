package cn.creator.workbench.service;

import cn.creator.workbench.api.WorkspaceCommand;
import cn.creator.workbench.persistence.MediaRecord;
import cn.creator.workbench.persistence.WorkspaceMapper;
import cn.creator.workbench.persistence.WorkspaceRecord;
import com.google.gson.*;
import org.junit.jupiter.api.Test;

import java.math.BigDecimal;
import java.util.List;
import java.util.Set;
import java.util.UUID;

import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.Mockito.*;

class CreativeCanvasRulesTest {
    private static final class MemoryMapper implements WorkspaceMapper {
        String payload;
        long revision;
        boolean rejectNextUpdate;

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
            if (rejectNextUpdate) {
                rejectNextUpdate = false;
                return 0;
            }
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

        String createProject() {
            String id = "rules_" + UUID.randomUUID().toString().replace("-", "").substring(0, 10);
            var payload = new JsonObject();
            payload.addProperty("id", id);
            payload.addProperty("title", "画布规则测试");
            workspace.execute(new WorkspaceCommand("CREATE_PROJECT", payload, version()));
            return id;
        }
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

    private static JsonObject emptyLayout() {
        return layout(new JsonArray(), new JsonArray(), new JsonArray());
    }

    private static JsonObject withVersion(JsonObject layout, JsonElement version) {
        var copy = layout.deepCopy();
        copy.add("version", version.deepCopy());
        return copy;
    }

    private static void assertInvalid(String message, JsonElement layout) {
        var error = assertThrows(BusinessException.class, () -> CreativeCanvas.validate(layout), message);
        assertEquals(400, error.getStatus(), message);
    }

    @Test
    void acceptsEmptyLayoutAndExactContractBoundaries() {
        var normalized = CreativeCanvas.validate(emptyLayout());
        assertEquals(1, normalized.get("version").getAsInt());
        assertEquals(0, normalized.getAsJsonArray("positions").size());
        assertEquals(0, normalized.getAsJsonArray("links").size());
        assertEquals(0, normalized.getAsJsonArray("groups").size());
        assertEquals(Set.of("version", "positions", "links", "groups"), normalized.keySet());

        var coordinates = CreativeCanvas.validate(layout(
                array(position("script", 100000, -100000), position("shot:" + "a".repeat(120), -100000, 100000)),
                new JsonArray(), new JsonArray()));
        assertEquals(2, coordinates.getAsJsonArray("positions").size());

        var name40 = "画".repeat(40);
        var groupBoundary = CreativeCanvas.validate(layout(
                array(position("script", 0, 0), position("spoken", 0, 0)),
                new JsonArray(),
                array(group("g".repeat(80), name40, "script", "spoken"))));
        assertEquals(name40, groupBoundary.getAsJsonArray("groups").get(0).getAsJsonObject().get("name").getAsString());
    }

    @Test
    void acceptsMaximumPositionsLinksAndGroupsButRejectsOneOver() {
        var positions = new JsonArray();
        for (int i = 0; i < 2000; i++) positions.add(position("shot:p" + i, i - 1000, 1000 - i));
        var links = new JsonArray();
        for (int i = 0; i < 2000; i++) {
            links.add(link("shot:p" + i, "shot:p" + ((i + 1) % 2000)));
            links.add(link("shot:p" + i, "shot:p" + ((i + 2) % 2000)));
        }
        var normalized = CreativeCanvas.validate(layout(positions, links, new JsonArray()));
        assertEquals(2000, normalized.getAsJsonArray("positions").size());
        assertEquals(4000, normalized.getAsJsonArray("links").size());

        links.add(link("shot:p0", "shot:p3"));
        assertInvalid("超过 4000 条连线", layout(positions, links, new JsonArray()));

        positions.add(position("shot:p2000", 0, 0));
        assertInvalid("超过 2000 张卡片", layout(positions, new JsonArray(), new JsonArray()));

        var groupPositions = new JsonArray();
        for (int i = 0; i < 402; i++) groupPositions.add(position("shot:g" + i, 0, 0));
        var groups = new JsonArray();
        for (int i = 0; i < 200; i++) groups.add(group("group_" + i, "分组" + i, "shot:g" + (2 * i), "shot:g" + (2 * i + 1)));
        var grouped = CreativeCanvas.validate(layout(groupPositions, new JsonArray(), groups));
        assertEquals(200, grouped.getAsJsonArray("groups").size());

        groups.add(group("group_200", "额外组", "shot:g400", "shot:g401"));
        assertInvalid("超过 200 组", layout(groupPositions, new JsonArray(), groups));
    }

    @Test
    void rejectsMalformedVersionsCoordinatesIdsAndGroupBounds() {
        var base = emptyLayout();

        assertInvalid("版本 2", withVersion(base, new JsonPrimitive(2)));
        assertInvalid("版本 1.5", withVersion(base, new JsonPrimitive(1.5)));
        assertInvalid("版本 1.0", withVersion(base, new JsonPrimitive(1.0)));
        assertInvalid("版本字符串", withVersion(base, new JsonPrimitive("1")));
        assertInvalid("版本布尔", withVersion(base, new JsonPrimitive(true)));
        var noVersion = emptyLayout();
        noVersion.remove("version");
        assertInvalid("缺少版本", noVersion);

        var extraField = emptyLayout();
        extraField.addProperty("viewport", 1);
        assertInvalid("布局包含未知字段", extraField);
        var missingField = emptyLayout();
        missingField.remove("groups");
        assertInvalid("布局缺少字段", missingField);

        assertInvalid("x 超上限", layout(array(position("script", 100000.01, 0)), new JsonArray(), new JsonArray()));
        assertInvalid("y 超下限", layout(array(position("script", 0, -100000.01)), new JsonArray(), new JsonArray()));
        var nan = position("script", 0, 0);
        nan.addProperty("x", Double.NaN);
        assertInvalid("坐标 NaN", layout(array(nan), new JsonArray(), new JsonArray()));
        var infinite = position("script", 0, 0);
        infinite.addProperty("y", Double.POSITIVE_INFINITY);
        assertInvalid("坐标 Infinity", layout(array(infinite), new JsonArray(), new JsonArray()));
        var huge = position("script", 0, 0);
        huge.addProperty("x", new BigDecimal("1e999"));
        assertInvalid("坐标超出范围", layout(array(huge), new JsonArray(), new JsonArray()));

        for (String badId : List.of("", "Unknown", "script:extra", "shot:", "shot:" + "a".repeat(121),
                "shot:a\u0001b", "shot:a\nb", "shot:a b", "shot:a/b", "shot:http://example.com",
                "shot:a:b", "shot:<script>", "shot:../other")) {
            assertInvalid("非法卡片 ID", layout(array(position(badId, 0, 0)), new JsonArray(), new JsonArray()));
        }

        var pairPositions = array(position("script", 0, 0), position("spoken", 0, 0));
        assertInvalid("分组名称 41 字", layout(pairPositions, new JsonArray(),
                array(group("g1", "画".repeat(41), "script", "spoken"))));
        assertInvalid("分组名称为空白", layout(pairPositions, new JsonArray(),
                array(group("g1", "   ", "script", "spoken"))));
        assertInvalid("分组 ID 81 字符", layout(pairPositions, new JsonArray(),
                array(group("g".repeat(81), "组", "script", "spoken"))));
        assertInvalid("分组仅一个成员", layout(pairPositions, new JsonArray(),
                array(group("g1", "组", "script"))));
        assertInvalid("分组成员重复", layout(pairPositions, new JsonArray(),
                array(group("g1", "组", "script", "script"))));
        assertInvalid("分组成员不存在", layout(pairPositions, new JsonArray(),
                array(group("g1", "组", "script", "shot:ghost"))));
        assertInvalid("分组跨组重叠", layout(pairPositions, new JsonArray(),
                array(group("g1", "甲", "script", "spoken"), group("g2", "乙", "spoken", "script"))));
    }

    @Test
    void casWriteFailureRejectsWith409AndLeavesStoredDocumentUnchanged() throws Exception {
        var fixture = new Fixture();
        String projectId = fixture.createProject();
        long beforeVersion = fixture.version();
        String beforePayload = fixture.mapper.payload;
        long beforeRevision = fixture.mapper.revision;
        var payload = new JsonObject();
        payload.addProperty("projectId", projectId);
        payload.add("layout", layout(array(position("script", 1, 2)), new JsonArray(), new JsonArray()));
        fixture.mapper.rejectNextUpdate = true;

        var error = assertThrows(BusinessException.class,
                () -> fixture.workspace.execute(new WorkspaceCommand("SAVE_CREATIVE_CANVAS", payload, beforeVersion)));
        assertEquals(409, error.getStatus());
        assertEquals(beforePayload, fixture.mapper.payload);
        assertEquals(beforeRevision, fixture.mapper.revision);
        assertEquals(beforeVersion, fixture.version());
        assertFalse(fixture.workspace.load().toString().contains("creativeCanvas"));

        var saved = fixture.workspace.execute(new WorkspaceCommand("SAVE_CREATIVE_CANVAS", payload, fixture.version()));
        assertEquals(beforeVersion + 1, saved.get("version").getAsLong());
        assertEquals(beforeRevision + 1, fixture.mapper.revision);
    }
}
