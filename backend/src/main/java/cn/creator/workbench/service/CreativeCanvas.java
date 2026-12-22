package cn.creator.workbench.service;

/*
 * 文件职责：作品创作画布布局（project.creativeCanvas）的严格校验与保存。
 * 关键依赖：BusinessException（400 参数失败 / 409 项目状态冲突）、Gson JsonObject。
 * 被谁调用：WorkspaceService.executeInternal 的 SAVE_CREATIVE_CANVAS 命令。
 * 重要边界：
 *   1) 只保存布局（version、positions、links、groups），不读写节点、产物、审批或其它作品；
 *   2) 卡片 id 仅是不可信图形键：允许固定卡片 id 或受限前缀 + 无控制字符业务后缀，
 *      不据此访问业务数据，也不要求镜头等草稿实体仍然存在；
 *   3) 所有校验在写入 project 前完成，失败不产生任何字段改动，交由外层统一处理版本与 CAS。
 */
import com.google.gson.JsonArray;
import com.google.gson.JsonElement;
import com.google.gson.JsonObject;

import java.math.BigDecimal;
import java.util.HashSet;
import java.util.List;
import java.util.Set;
import java.util.regex.Pattern;

/** 创作画布布局校验器与写入器。 */
final class CreativeCanvas {
    static final int VERSION = 1;
    static final int MAX_POSITIONS = 2000;
    static final int MAX_LINKS = 4000;
    static final int MAX_GROUPS = 200;
    static final int MAX_GROUP_NAME_CHARS = 40;
    static final int MAX_ID_SUFFIX = 120;
    static final double MAX_COORDINATE = 100_000d;
    static final int MAX_LAYOUT_CHARS = 4_000_000;

    private static final Set<String> FIXED_IDS = Set.of("script", "spoken", "storyboard", "cast", "lottery");
    private static final List<String> ID_PREFIXES = List.of("shot:", "character:", "need:", "batch:", "candidate:");
    private static final Set<String> PAYLOAD_KEYS = Set.of("projectId", "layout");
    private static final Set<String> LAYOUT_KEYS = Set.of("version", "positions", "links", "groups");
    private static final Set<String> POSITION_KEYS = Set.of("id", "x", "y");
    private static final Set<String> LINK_KEYS = Set.of("source", "target");
    private static final Set<String> GROUP_KEYS = Set.of("id", "name", "members");
    private static final Pattern ID_SUFFIX = Pattern.compile("[\\p{L}\\p{N}_.-]{1," + MAX_ID_SUFFIX + "}");
    private static final Pattern GROUP_ID = Pattern.compile("[A-Za-z0-9_-]{1,80}");
    private static final BigDecimal MIN_COORDINATE = BigDecimal.valueOf(-MAX_COORDINATE);
    private static final BigDecimal MAX_COORDINATE_VALUE = BigDecimal.valueOf(MAX_COORDINATE);

    private CreativeCanvas() {}

    /** 校验并写入作品画布布局；失败时不会改动作品对象。 */
    static void save(JsonObject project, JsonObject payload) {
        for (String key : payload.keySet()) {
            if (!PAYLOAD_KEYS.contains(key)) throw bad("画布命令包含未知字段：" + key);
        }
        if (!active(project)) throw new BusinessException(409, "项目当前不是进行中，恢复后才能保存画布布局");
        project.add("creativeCanvas", validate(payload.get("layout")));
    }

    /** 严格校验 layout 并返回仅含合同字段的规范化副本。 */
    static JsonObject validate(JsonElement rawLayout) {
        if (rawLayout == null || rawLayout.isJsonNull() || !rawLayout.isJsonObject()) throw bad("画布布局格式无效");
        JsonObject layout = rawLayout.getAsJsonObject();
        if (layout.toString().length() > MAX_LAYOUT_CHARS) throw bad("画布布局过大");
        requireExactKeys(layout, LAYOUT_KEYS, "画布布局");
        requireVersion(layout.get("version"), "画布布局版本");

        JsonArray rawPositions = requireArray(layout.get("positions"), "画布位置列表");
        if (rawPositions.size() > MAX_POSITIONS) throw bad("画布卡片数量不能超过 " + MAX_POSITIONS);
        Set<String> positionIds = new HashSet<>();
        JsonArray positions = new JsonArray();
        int index = 0;
        for (JsonElement raw : rawPositions) {
            String label = "画布位置第 " + (++index) + " 项";
            JsonObject item = requireObject(raw, label);
            requireExactKeys(item, POSITION_KEYS, label);
            String id = requireCanvasId(item.get("id"), label);
            if (!positionIds.add(id)) throw bad("画布卡片 ID 重复：" + id);
            JsonObject normalized = new JsonObject();
            normalized.addProperty("id", id);
            normalized.add("x", requireCoordinate(item.get("x"), label));
            normalized.add("y", requireCoordinate(item.get("y"), label));
            positions.add(normalized);
        }

        JsonArray rawLinks = requireArray(layout.get("links"), "画布参考连线");
        if (rawLinks.size() > MAX_LINKS) throw bad("画布参考连线不能超过 " + MAX_LINKS + " 条");
        Set<String> linkKeys = new HashSet<>();
        JsonArray links = new JsonArray();
        index = 0;
        for (JsonElement raw : rawLinks) {
            String label = "画布参考连线第 " + (++index) + " 条";
            JsonObject item = requireObject(raw, label);
            requireExactKeys(item, LINK_KEYS, label);
            String source = requireCanvasId(item.get("source"), label);
            String target = requireCanvasId(item.get("target"), label);
            requireExisting(positionIds, source, label);
            requireExisting(positionIds, target, label);
            if (source.equals(target)) throw bad(label + " 不能连接自身");
            if (!linkKeys.add(source + "\u0000" + target)) throw bad(label + " 重复");
            JsonObject normalized = new JsonObject();
            normalized.addProperty("source", source);
            normalized.addProperty("target", target);
            links.add(normalized);
        }

        JsonArray rawGroups = requireArray(layout.get("groups"), "画布分组");
        if (rawGroups.size() > MAX_GROUPS) throw bad("画布分组不能超过 " + MAX_GROUPS + " 组");
        Set<String> groupIds = new HashSet<>();
        Set<String> groupedMembers = new HashSet<>();
        JsonArray groups = new JsonArray();
        index = 0;
        for (JsonElement raw : rawGroups) {
            String label = "画布分组第 " + (++index) + " 组";
            JsonObject item = requireObject(raw, label);
            requireExactKeys(item, GROUP_KEYS, label);
            String groupId = requireString(item.get("id"), label + " ID");
            if (!GROUP_ID.matcher(groupId).matches()) throw bad(label + " ID 无效");
            if (!groupIds.add(groupId)) throw bad("画布分组 ID 重复：" + groupId);
            String name = requireString(item.get("name"), label + " 名称");
            if (name.isBlank()) throw bad(label + " 名称不能为空");
            if (name.codePointCount(0, name.length()) > MAX_GROUP_NAME_CHARS) throw bad(label + " 名称不能超过 " + MAX_GROUP_NAME_CHARS + " 个字");
            if (name.chars().anyMatch(Character::isISOControl)) throw bad(label + " 名称包含非法字符");
            JsonArray rawMembers = requireArray(item.get("members"), label + " 成员列表");
            if (rawMembers.size() < 2) throw bad(label + " 至少需要 2 个成员");
            JsonArray members = new JsonArray();
            for (JsonElement rawMember : rawMembers) {
                String member = requireCanvasId(rawMember, label + " 成员");
                requireExisting(positionIds, member, label + " 成员");
                if (!groupedMembers.add(member)) throw bad(label + " 成员重复或与其他分组重叠");
                members.add(member);
            }
            JsonObject normalized = new JsonObject();
            normalized.addProperty("id", groupId);
            normalized.addProperty("name", name);
            normalized.add("members", members);
            groups.add(normalized);
        }

        JsonObject result = new JsonObject();
        result.addProperty("version", VERSION);
        result.add("positions", positions);
        result.add("links", links);
        result.add("groups", groups);
        return result;
    }

    private static boolean active(JsonObject project) {
        JsonElement status = project.get("status");
        if (status == null || status.isJsonNull()) return true;
        return status.isJsonPrimitive() && status.getAsJsonPrimitive().isString() && "ACTIVE".equals(status.getAsString());
    }

    private static void requireVersion(JsonElement element, String label) {
        if (element == null || element.isJsonNull() || !element.isJsonPrimitive() || !element.getAsJsonPrimitive().isNumber()) {
            throw bad(label + "须为整数 1");
        }
        String text = element.getAsString();
        if (!text.matches("-?[0-9]+")) throw bad(label + "须为整数 1");
        int value;
        try {
            value = new BigDecimal(text).intValueExact();
        } catch (RuntimeException error) {
            throw bad(label + "须为整数 1");
        }
        if (value != VERSION) throw bad(label + "不受支持");
    }

    private static String requireCanvasId(JsonElement element, String label) {
        String id = requireString(element, label + " 的卡片 ID");
        if (FIXED_IDS.contains(id)) return id;
        for (String prefix : ID_PREFIXES) {
            if (!id.startsWith(prefix)) continue;
            String suffix = id.substring(prefix.length());
            if (suffix.isEmpty() || suffix.length() > MAX_ID_SUFFIX || !ID_SUFFIX.matcher(suffix).matches()) {
                throw bad(label + " 的卡片 ID 无效");
            }
            return id;
        }
        throw bad(label + " 的卡片 ID 无效");
    }

    private static void requireExisting(Set<String> positionIds, String id, String label) {
        if (!positionIds.contains(id)) throw bad(label + " 引用了不存在的卡片：" + id);
    }

    private static JsonElement requireCoordinate(JsonElement element, String label) {
        if (element == null || element.isJsonNull() || !element.isJsonPrimitive() || !element.getAsJsonPrimitive().isNumber()) {
            throw bad(label + " 的坐标须为数字");
        }
        BigDecimal value;
        try {
            value = element.getAsBigDecimal();
        } catch (RuntimeException error) {
            throw bad(label + " 的坐标须为有限数字");
        }
        if (value == null || value.compareTo(MIN_COORDINATE) < 0 || value.compareTo(MAX_COORDINATE_VALUE) > 0) {
            throw bad(label + " 的坐标超出 ±100000 范围");
        }
        return element.deepCopy();
    }

    private static void requireExactKeys(JsonObject object, Set<String> allowed, String label) {
        if (object.size() != allowed.size() || !object.keySet().equals(allowed)) throw bad(label + " 字段无效");
    }

    private static JsonObject requireObject(JsonElement element, String label) {
        if (element == null || element.isJsonNull() || !element.isJsonObject()) throw bad(label + " 须为对象");
        return element.getAsJsonObject();
    }

    private static JsonArray requireArray(JsonElement element, String label) {
        if (element == null || element.isJsonNull() || !element.isJsonArray()) throw bad(label + " 须为数组");
        return element.getAsJsonArray();
    }

    private static String requireString(JsonElement element, String label) {
        if (element == null || element.isJsonNull() || !element.isJsonPrimitive() || !element.getAsJsonPrimitive().isString()) {
            throw bad(label + " 须为字符串");
        }
        return element.getAsString();
    }

    private static BusinessException bad(String message) {
        return new BusinessException(400, message);
    }
}
