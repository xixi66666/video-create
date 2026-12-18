package cn.creator.workbench.service;

/*
 * 文件职责：素材库命令处理器。负责更新素材标签与授权元数据，以及把已授权素材复用为其他作品中的独立素材记录。
 * 关键依赖：WorkspaceMapper（只读核对 media_file 原件是否存在）、WorkspaceService.execute（事务、锁、版本校验与 CAS 写回）。
 * 重要边界：
 *   1) 本类只修改传入的工作区 JSON，不直接写数据库、不推进 version；失败时在改动前抛出异常，不留半成品。
 *   2) 复用必须追溯根素材并校验整条来源链：原件一致、根授权未撤回、授权用途说明齐全，防止通过二次复用或伪造来源绕过授权。
 *   3) 复用生成服务端新 ID，共享原件的 fileRef，保留根来源 originAssetId 与来源素材的元数据快照。
 */
import cn.creator.workbench.persistence.WorkspaceMapper;
import com.google.gson.*;
import java.time.Instant;
import java.util.*;

final class AssetLibrary {
    private static final Set<String> RIGHTS_STATUSES = Set.of("PENDING", "APPROVED", "RESTRICTED");
    private static final int MAX_TAGS = 50;
    private static final int MAX_TAG_LENGTH = 50;
    private static final int MAX_RIGHTS_NOTE = 2000;
    private static final int MAX_CHAIN_DEPTH = 32;

    private AssetLibrary() {}

    static void apply(JsonObject state, String type, JsonObject p, WorkspaceMapper mapper) {
        if (state == null || p == null) throw bad("命令参数无效");
        if ("UPDATE_ASSET_METADATA".equals(type)) updateMetadata(state, p);
        else if ("REUSE_ASSET".equals(type)) reuse(state, p, mapper);
        else throw bad("不支持的操作");
    }

    private static void updateMetadata(JsonObject state, JsonObject p) {
        var assets = assets(state);
        String assetId = requiredText(p, "assetId", 100);
        var asset = findAsset(assets, assetId);
        if (asset == null) throw new BusinessException(404, "素材不存在");
        var tags = readTags(p);
        String status = requiredText(p, "rightsStatus", 20);
        if (!RIGHTS_STATUSES.contains(status)) throw bad("素材授权状态无效");
        String note = optionalText(p, "rightsNote", MAX_RIGHTS_NOTE);
        if ("APPROVED".equals(status) && note.isBlank()) throw bad("授权为 APPROVED 时必须填写授权用途说明");
        asset.add("tags", tags);
        asset.addProperty("rightsStatus", status);
        asset.addProperty("rightsNote", note);
    }

    private static void reuse(JsonObject state, JsonObject p, WorkspaceMapper mapper) {
        String assetId = requiredText(p, "assetId", 100);
        String projectId = requiredText(p, "projectId", 90);
        var assets = assets(state);
        var source = findAsset(assets, assetId);
        if (source == null) throw new BusinessException(404, "素材不存在");
        var projects = state.getAsJsonArray("projects");
        if (projects == null) throw bad("工作区作品结构无效");
        var target = findProject(projects, projectId);
        if (target == null) throw new BusinessException(404, "作品不存在");
        if (sample(target)) throw new BusinessException(409, "示例作品不能作为素材复用目标");
        if (!active(target)) throw new BusinessException(409, "目标作品不在进行中，不能复用素材");
        String sourceProject = optionalStoredText(source, "projectId", 90);
        if (!sourceProject.isEmpty() && sourceProject.equals(projectId)) throw bad("不能将素材复用回原作品");

        String fileRef = requiredStoredText(source, "fileRef", 150);
        if (!fileRef.matches("/api/v1/files/[a-zA-Z0-9_-]+")) throw bad("素材原件引用无效");
        if (mapper == null || mapper.findFile(fileRef.substring(fileRef.lastIndexOf('/') + 1)) == null) {
            throw bad("素材原件不存在");
        }

        var chain = new ArrayList<JsonObject>();
        var seen = new HashSet<String>();
        var current = source;
        while (true) {
            String currentId = requiredStoredText(current, "id", 100);
            if (!seen.add(currentId)) throw bad("素材来源链存在循环");
            chain.add(current);
            if (chain.size() > MAX_CHAIN_DEPTH) throw bad("素材来源链过长");
            String chainRef = requiredStoredText(current, "fileRef", 150);
            if (!chainRef.equals(fileRef)) throw bad("素材来源链原件不一致");
            String origin = originOf(current);
            if (origin.isEmpty()) break;
            var originAsset = findAsset(assets, origin);
            if (originAsset == null) throw bad("素材来源链无效或来源不存在");
            current = originAsset;
        }
        var root = chain.get(chain.size() - 1);
        for (var item : chain) requireReusable(item);

        String rootId = requiredStoredText(root, "id", 100);
        for (var raw : assets) {
            if (!raw.isJsonObject()) continue;
            var other = raw.getAsJsonObject();
            if (!projectId.equals(textOrEmpty(other.get("projectId")))) continue;
            if (fileRef.equals(textOrEmpty(other.get("fileRef")))
                    || rootId.equals(textOrEmpty(other.get("id")))
                    || rootId.equals(textOrEmpty(other.get("originAssetId")))) {
                throw new BusinessException(409, "目标作品已包含该原件素材，无需重复复用");
            }
        }

        String newId;
        do {
            newId = "asset_" + UUID.randomUUID();
        } while (findAsset(assets, newId) != null);
        var copy = source.deepCopy();
        copy.addProperty("id", newId);
        copy.addProperty("projectId", projectId);
        copy.addProperty("createdAt", Instant.now().toString());
        copy.addProperty("fileRef", fileRef);
        copy.add("tags", snapshotTags(source));
        copy.addProperty("rightsStatus", rightsStatusOf(source));
        copy.addProperty("rightsNote", rightsNoteOf(source));
        copy.addProperty("originAssetId", rootId);
        prepend(state, assets, copy);
    }

    private static void requireReusable(JsonObject asset) {
        String status = rightsStatusOf(asset);
        if (!RIGHTS_STATUSES.contains(status)) throw bad("素材授权状态无效");
        if (!"APPROVED".equals(status)) {
            throw new BusinessException(409, "RESTRICTED".equals(status)
                    ? "素材授权已撤回，不能用于跨作品复用"
                    : "素材尚未批准跨作品复用");
        }
        if (rightsNoteOf(asset).isEmpty()) throw new BusinessException(409, "素材授权用途说明缺失，不能用于跨作品复用");
    }

    private static JsonArray readTags(JsonObject p) {
        var raw = p.get("tags");
        if (raw == null || !raw.isJsonArray()) throw bad("tags 必须为字符串数组");
        var source = raw.getAsJsonArray();
        if (source.size() > MAX_TAGS) throw bad("标签数量过多");
        var tags = new JsonArray();
        var seen = new HashSet<String>();
        for (var item : source) {
            if (item == null || !item.isJsonPrimitive() || !item.getAsJsonPrimitive().isString()) {
                throw bad("标签格式无效");
            }
            String tag = item.getAsString().trim();
            if (tag.isEmpty()) throw bad("标签不能为空");
            if (tag.length() > MAX_TAG_LENGTH) throw bad("标签内容过长");
            if (seen.add(tag)) tags.add(tag);
        }
        return tags;
    }

    private static JsonArray snapshotTags(JsonObject source) {
        var raw = source.get("tags");
        if (raw == null || raw.isJsonNull()) return new JsonArray();
        if (!raw.isJsonArray()) throw bad("素材标签数据无效");
        var tags = new JsonArray();
        for (var item : raw.getAsJsonArray()) {
            if (item == null || !item.isJsonPrimitive() || !item.getAsJsonPrimitive().isString()) {
                throw bad("素材标签数据无效");
            }
            tags.add(item.getAsString().trim());
        }
        return tags;
    }

    private static String rightsStatusOf(JsonObject asset) {
        var raw = asset.get("rightsStatus");
        if (raw == null || raw.isJsonNull()) return "PENDING";
        if (!raw.isJsonPrimitive() || !raw.getAsJsonPrimitive().isString()) throw bad("素材授权状态无效");
        String status = raw.getAsString().trim();
        return status.isEmpty() ? "PENDING" : status;
    }

    private static String rightsNoteOf(JsonObject asset) {
        var raw = asset.get("rightsNote");
        if (raw == null || raw.isJsonNull()) return "";
        if (!raw.isJsonPrimitive() || !raw.getAsJsonPrimitive().isString()) throw bad("素材授权说明无效");
        String note = raw.getAsString().trim();
        if (note.length() > MAX_RIGHTS_NOTE) throw bad("素材授权说明过长");
        return note;
    }

    private static String originOf(JsonObject asset) {
        var raw = asset.get("originAssetId");
        if (raw == null || raw.isJsonNull()) return "";
        if (!raw.isJsonPrimitive() || !raw.getAsJsonPrimitive().isString()) throw bad("素材来源信息无效");
        String origin = raw.getAsString().trim();
        if (origin.isEmpty() || origin.length() > 100) throw bad("素材来源信息无效");
        return origin;
    }

    private static JsonArray assets(JsonObject state) {
        var value = state.get("assets");
        if (value == null || !value.isJsonArray()) throw bad("工作区素材结构无效");
        return value.getAsJsonArray();
    }

    private static JsonObject findAsset(JsonArray assets, String id) {
        JsonObject found = null;
        for (var raw : assets) {
            if (raw == null || !raw.isJsonObject()) continue;
            var asset = raw.getAsJsonObject();
            if (new JsonPrimitive(id).equals(asset.get("id"))) {
                if (found != null) throw new BusinessException(409, "素材 ID 存在重复记录，无法确定要操作的素材：" + id);
                found = asset;
            }
        }
        return found;
    }

    private static JsonObject findProject(JsonArray projects, String id) {
        for (var raw : projects) {
            if (raw == null || !raw.isJsonObject()) continue;
            var project = raw.getAsJsonObject();
            if (new JsonPrimitive(id).equals(project.get("id"))) return project;
        }
        return null;
    }

    private static void prepend(JsonObject state, JsonArray assets, JsonObject value) {
        var next = new JsonArray();
        next.add(value);
        for (var item : assets) next.add(item);
        state.add("assets", next);
    }

    private static boolean active(JsonObject project) {
        var value = project.get("status");
        if (value == null || value.isJsonNull()) return true;
        if (!value.isJsonPrimitive() || !value.getAsJsonPrimitive().isString()) return false;
        return "ACTIVE".equals(value.getAsString());
    }

    private static boolean sample(JsonObject project) {
        var value = project.get("sample");
        return value != null && value.isJsonPrimitive() && value.getAsJsonPrimitive().isBoolean() && value.getAsBoolean();
    }

    private static String requiredText(JsonObject obj, String key, int max) {
        var value = obj.get(key);
        if (value == null || !value.isJsonPrimitive() || !value.getAsJsonPrimitive().isString()) {
            throw bad("缺少或无效的 " + key);
        }
        String text = value.getAsString();
        if (text.length() > max) throw bad(key + " 内容过长");
        text = text.trim();
        if (text.isEmpty()) throw bad("请填写 " + key);
        return text;
    }

    private static String optionalText(JsonObject obj, String key, int max) {
        var value = obj.get(key);
        if (value == null || value.isJsonNull()) return "";
        if (!value.isJsonPrimitive() || !value.getAsJsonPrimitive().isString()) throw bad(key + " 格式无效");
        String text = value.getAsString();
        if (text.length() > max) throw bad(key + " 内容过长");
        return text.trim();
    }

    private static String requiredStoredText(JsonObject asset, String key, int max) {
        String text = optionalStoredText(asset, key, max);
        if (text.isEmpty()) throw bad("素材 " + key + " 数据无效");
        return text;
    }

    private static String optionalStoredText(JsonObject asset, String key, int max) {
        var value = asset.get(key);
        if (value == null || value.isJsonNull()) return "";
        if (!value.isJsonPrimitive() || !value.getAsJsonPrimitive().isString()) throw bad("素材 " + key + " 数据无效");
        String text = value.getAsString().trim();
        if (text.length() > max) throw bad("素材 " + key + " 内容过长");
        return text;
    }

    private static String textOrEmpty(JsonElement value) {
        if (value == null || value.isJsonNull() || !value.isJsonPrimitive() || !value.getAsJsonPrimitive().isString()) {
            return "";
        }
        return value.getAsString();
    }

    private static BusinessException bad(String message) {
        return new BusinessException(400, message);
    }
}
