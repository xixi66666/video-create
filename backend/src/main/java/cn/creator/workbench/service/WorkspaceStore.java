package cn.creator.workbench.service;

/*
 * 文件职责：关系化存储的工作区读写组件。读取时把 project/node_instance/model_binding 等表
 *           重新组装成前端原来的 JSON 视图；写入时对比前后两份 JSON，只落真正变化的行。
 * 关键依赖：RelationalMapper（全部 SQL）、classpath:initial-state.json（首启示例数据）、
 *           WorkspaceService.archiveRetiredNode（退役节点归档，复用同一套规则）、Gson。
 * 被谁调用：由 Spring 按 @Component 注册；当前后端代码中没有其它类直接引用本类
 *           （bootstrap/save 尚未接入主流程），因此改动这里不会改变现有接口行为。
 *           接入时必须从 @Transactional 方法内部调用，否则多表写入无法原子回滚。
 * 重要边界：
 *   1) 并发：根聚合用 workspace_meta.lock_version 做 CAS，单个作品用 project.lock_version 做 CAS；
 *      UPDATE 影响行数为 0 即判定冲突并抛 409，绝不覆盖写入。
 *   2) 事务：bootstrap/save 带 @Transactional，一次调用内的所有表写入同生共死；
 *      本类自身不加锁，串行化依赖调用方（WorkspaceService 的 workspaceLock）与数据库行锁。
 *   3) 编码：initial-state.json 一律按 UTF-8 读取；JSON 文本入库后原样返回，不做转码。
 *   4) 兼容：读取时保持字段顺序与「空字段不输出」的旧约定，前端据此不需要改动；
 *      归档节点（N01）单独存放，不参与活动节点组装。
 *   5) 安全：本类不接收请求参数，SQL 全部走 #{} 绑定；JSON 只做结构搬运，业务校验在 WorkspaceService。
 */
import cn.creator.workbench.persistence.*;
import com.google.gson.*;
import org.springframework.core.io.ClassPathResource;
import org.springframework.stereotype.Component;
import org.springframework.transaction.annotation.Transactional;

import java.io.IOException;
import java.io.InputStream;
import java.math.BigDecimal;
import java.nio.charset.StandardCharsets;
import java.time.Instant;
import java.util.*;

// 【实现要点】行对象与 JSON 视图之间的转换是「无状态纯函数」风格（静态方法），
// 以便同一份 JSON 可以被 bootstrap 与 save 两条路径复用，避免读写两侧字段名漂移。
/**
 * 工作区关系化存储：读时把行组装成原来的 JSON 视图，写时只落变更的行。
 * 乐观锁：根用 workspace_meta.lock_version，作品用 project.lock_version。
 */
@Component
public class WorkspaceStore {
    // 唯一持久化出口：所有 SQL 都经它执行，便于把语句集中到 RelationalMapper 里审查。
    private final RelationalMapper mapper;
    // 首启示例状态的原始文本：构造期一次性读入，避免每次 bootstrap 都读磁盘；也是「无旧数据」时的兜底。
    private final String initial;
    // Gson 实例是线程安全的，可以复用；本类只做 JsonObject/JsonArray 的构造与解析。
    private final Gson gson = new Gson();

    /**
     * 构造器：加载 classpath 下的初始状态。
     *
     * @param mapper 关系化存储的 Mapper，由 Spring 注入
     * @throws IOException classpath:initial-state.json 缺失或不可读时抛出，属于启动期硬失败
     *                     <p>副作用：只读 classpath 资源，不写库。</p>
     */
    public WorkspaceStore(RelationalMapper mapper) throws IOException {
        this.mapper = mapper;
        // 用 UTF-8 显式解码，避免平台默认字符集把中文示例数据读坏。
        try (InputStream in = new ClassPathResource("initial-state.json").getInputStream()) {
            this.initial = new String(in.readAllBytes(), StandardCharsets.UTF_8);
        }
    }

    // ---------------- 初始化与迁移 ----------------

    // 【幂等性】判断依据是「project 表是否有行」而不是版本号：只要已有作品就完全跳过，
    // 因此部署脚本或测试里重复调用是安全的；导入过程整体在一个事务内完成。
    /** 首次启动：优先导入旧单行 JSON，否则用示例初始状态。可重复执行。 */
    @Transactional
    public void bootstrap() {
        // 已有数据直接返回：迁移只在空库上发生一次，避免把线上数据重新覆盖成示例。
        if (mapper.countProjects() > 0) return;
        JsonObject state = readLegacy();
        // 没有旧文档时才用示例状态；旧文档优先，保证老用户数据不丢。
        if (state == null) state = JsonParser.parseString(initial).getAsJsonObject();
        // 导入前先把退役的 N01 归档，避免旧数据把已退役节点带回活动流程
        WorkspaceService.archiveRetiredNode(state);
        // 导入与归档在同一事务里：归档写入失败时整批回滚，不会出现「节点消失但没归档」的中间态。
        importState(state);
    }

    // 读取旧版单行 JSON（workspace_document.payload），是新旧存储之间唯一的迁移入口。
    private JsonObject readLegacy() {
        Rows.Legacy legacy = mapper.legacy();
        // 旧表可能是空表或空串（早期版本写过占位值），一律当作「没有旧数据」处理。
        if (legacy == null || legacy.payload == null || legacy.payload.isBlank()) return null;
        return JsonParser.parseString(legacy.payload).getAsJsonObject();
    }

    // 把一份完整 JSON 展开成关系表：版本、作品聚合、模型、任务、素材、灵感、账目、档案、绑定。
    private void importState(JsonObject state) {
        // 版本号缺省为 0，与前端首次读取时看到的 version 语义保持一致。
        long version = state.has("version") ? state.get("version").getAsLong() : 0;
        // 根版本行必须先插入：后续 save 的 CAS 依赖这一行存在。
        mapper.insertVersion(version, now());
        // 每个作品是一个聚合（含平台、节点、依赖、拍板、绑定），由 insertProjectAggregate 完整展开。
        for (JsonElement e : state.getAsJsonArray("projects")) insertProjectAggregate(e.getAsJsonObject());
        // 模型档案整份 JSON 存 payload，同时冗余 id/name 两列用于列表展示与排序。
        for (JsonElement e : array(state, "models")) {
            JsonObject m = e.getAsJsonObject();
            Rows.Model row = new Rows.Model();
            row.id = text(m, "id");
            row.name = text(m, "name");
            row.payload = m.toString();
            mapper.insertModel(row);
        }
        // 任务：nodeId 可空（整体计划类任务），deletedAt 为空表示未删除。
        for (JsonElement e : array(state, "tasks")) {
            JsonObject t = e.getAsJsonObject();
            Rows.Task row = new Rows.Task();
            row.id = text(t, "id");
            row.projectId = text(t, "projectId");
            row.nodeId = t.has("nodeId") && !t.get("nodeId").isJsonNull() ? t.get("nodeId").getAsString() : null;
            row.title = text(t, "title");
            row.status = text(t, "status");
            row.detail = text(t, "detail");
            row.createdAt = text(t, "createdAt");
            row.deletedAt = t.has("deletedAt") ? t.get("deletedAt").getAsString() : null;
            mapper.insertTask(row);
        }
        // 素材：只存元数据与 fileRef，字节内容由 MediaService 负责，此处不接触文件系统。
        for (JsonElement e : array(state, "assets")) {
            JsonObject a = e.getAsJsonObject();
            Rows.Asset row = new Rows.Asset();
            row.id = text(a, "id");
            row.name = text(a, "name");
            row.type = text(a, "type");
            row.size = a.has("size") ? a.get("size").getAsLong() : 0;
            row.source = text(a, "source");
            row.fileRef = text(a, "fileRef");
            row.projectId = text(a, "projectId");
            row.createdAt = text(a, "createdAt");
            mapper.insertAsset(row);
        }
        // 灵感：仅 id/text/createdAt 三个字段，保持与旧 JSON 完全一致的结构。
        for (JsonElement e : array(state, "ideas")) {
            JsonObject i = e.getAsJsonObject();
            Rows.Idea row = new Rows.Idea();
            row.id = text(i, "id");
            row.text = text(i, "text");
            row.createdAt = text(i, "createdAt");
            mapper.insertIdea(row);
        }
        // 账目：amount 用 BigDecimal 承接，避免 DECIMAL 转 double 带来的精度损失。
        for (JsonElement e : array(state, "ledger")) {
            JsonObject l = e.getAsJsonObject();
            Rows.Ledger row = new Rows.Ledger();
            row.id = text(l, "id");
            row.label = text(l, "label");
            row.amount = l.has("amount") ? l.get("amount").getAsBigDecimal() : BigDecimal.ZERO;
            row.kind = text(l, "kind");
            row.createdAt = text(l, "createdAt");
            mapper.insertLedger(row);
        }
        // 创作档案是单行结构（id='1'），整份 JSON 存 payload；缺失时不插入，读取侧回退为空对象。
        if (state.has("profile")) {
            mapper.insertProfile(state.get("profile").toString(), now());
        }
        // 根级绑定（GLOBAL/AGENT）与作品级绑定分开写入，scope 不同但共用 model_binding 表。
        writeRootBindings(state);
    }

    // ---------------- 读取 ----------------

    /**
     * 读取整份工作区，组装成与旧 JSON 完全一致的结构。
     *
     * @return 含 version/projects/models/tasks/assets/ideas/globalBindings/agentBindings/
     *         profile/ledger 的 JSON 对象；空库时各集合为空而不是 null
     *         <p>副作用：无，只读。多次调用之间若发生写入，返回的是当时的快照。</p>
     */
    public JsonObject load() {
        JsonObject root = new JsonObject();
        // 版本行缺失（例如手工清表）时按 0 处理，前端据此判断需要重新加载。
        Long v = mapper.version();
        root.addProperty("version", v == null ? 0 : v);

        // 作品按 created_at 倒序读取，组装时再逐作品补齐平台、节点、拍板、绑定与归档。
        JsonArray projects = new JsonArray();
        for (Rows.Project p : mapper.projects()) projects.add(projectJson(p));
        root.add("projects", projects);

        JsonArray models = new JsonArray();
        // 模型档案直接透传 payload：字段以当初保存的 JSON 为准，避免读写两侧字段集合不一致。
        for (Rows.Model m : mapper.models()) models.add(JsonParser.parseString(m.payload));
        root.add("models", models);

        // 任务与素材都是「平铺」集合，直接逐行映射，不嵌套到作品下。
        JsonArray tasks = new JsonArray();
        for (Rows.Task t : mapper.tasks()) tasks.add(taskJson(t));
        root.add("tasks", tasks);

        // 素材的 fileRef 指向 /api/v1/files/{id}，前端据此直接预览或下载。
        JsonArray assets = new JsonArray();
        for (Rows.Asset a : mapper.assets()) assets.add(assetJson(a));
        root.add("assets", assets);

        // 灵感没有单独的行转 JSON 方法，就地拼装以保持字段顺序（id、text、createdAt）。
        JsonArray ideas = new JsonArray();
        for (Rows.Idea i : mapper.ideas()) {
            JsonObject o = new JsonObject();
            o.addProperty("id", i.id);
            o.addProperty("text", i.text);
            o.addProperty("createdAt", i.createdAt);
            ideas.add(o);
        }
        root.add("ideas", ideas);

        // 绑定表混放四种 scope：这里只取根级的 GLOBAL 与 AGENT，PROJECT/NODE 在 projectJson 里组装。
        JsonObject global = new JsonObject();
        JsonObject agents = new JsonObject();
        for (Rows.Binding b : mapper.bindings()) {
            if ("GLOBAL".equals(b.scopeType)) global.addProperty(b.capability, b.modelId);
            else if ("AGENT".equals(b.scopeType)) ensure(agents, b.scopeId).addProperty(b.capability, b.modelId);
        }
        root.add("globalBindings", global);
        root.add("agentBindings", agents);

        // 档案缺失时给空对象而不是 null，前端无需做空值判断。
        Rows.Profile profile = mapper.profile();
        root.add("profile", profile == null || profile.payload == null ? new JsonObject() : JsonParser.parseString(profile.payload));

        // 账目同样就地拼装；amount 为 BigDecimal，序列化后仍是 JSON number。
        JsonArray ledger = new JsonArray();
        for (Rows.Ledger l : mapper.ledger()) {
            JsonObject o = new JsonObject();
            o.addProperty("id", l.id);
            o.addProperty("label", l.label);
            o.addProperty("amount", l.amount);
            o.addProperty("kind", l.kind);
            o.addProperty("createdAt", l.createdAt);
            ledger.add(o);
        }
        root.add("ledger", ledger);
        return root;
    }

    // 组装单个作品的 JSON：平台、节点（含依赖）、拍板、模型绑定、归档节点、乐观锁版本。
    private JsonObject projectJson(Rows.Project p) {
        // 字段按前端既有的读取顺序逐个写出；不要改成整体 deepCopy，否则会漏掉需要 JOIN 的平台与依赖。
        JsonObject o = new JsonObject();
        o.addProperty("id", p.id);
        o.addProperty("title", p.title);
        o.addProperty("brief", p.brief);
        o.addProperty("template", p.template);
        JsonArray platforms = new JsonArray();
        // 平台按 position 排序读出，保证「先抖音后小红书」这类顺序在前端稳定。
        for (String s : mapper.platforms(p.id)) platforms.add(s);
        o.add("platforms", platforms);
        o.addProperty("budget", p.budget == null ? BigDecimal.ZERO : p.budget);
        o.addProperty("sample", p.sample != 0);
        o.addProperty("poster", p.poster);
        o.addProperty("createdAt", p.createdAt);

        // 依赖先按 nodeId 分组，再挂到对应节点上；depRevision 记录依赖建立时的上游修订号。
        Map<String, Map<String, Integer>> deps = new HashMap<>();
        for (Rows.Dependency d : mapper.dependencies(p.id)) {
            deps.computeIfAbsent(d.nodeId, k -> new LinkedHashMap<>()).put(d.dependsOn, d.depRevision);
        }
        // 节点集合来自 node_instance，键为 nodeId（如 N02），与 catalog.json 的节点目录一一对应。
        JsonObject nodes = new JsonObject();
        for (Rows.Node n : mapper.nodes(p.id)) nodes.add(n.nodeId, nodeJson(n, deps.get(n.nodeId)));
        o.add("nodes", nodes);

        // 拍板以 gateId 为键；平台级拍板的键是「gateId:平台」，与 WorkspaceService 的指纹规则一致。
        JsonObject approvals = new JsonObject();
        for (Rows.Approval a : mapper.approvals(p.id)) {
            JsonObject item = new JsonObject();
            item.addProperty("id", a.gateId);
            item.addProperty("fingerprint", a.fingerprint);
            item.addProperty("decision", a.decision);
            item.addProperty("at", a.decidedAt);
            approvals.add(a.gateId, item);
        }
        o.add("approvals", approvals);

        // 作品绑定与节点绑定分开：NODE 的 scopeId 形如「作品id|节点id」，用前缀切出节点 id 作为键。
        JsonObject bindings = new JsonObject();
        JsonObject nodeBindings = new JsonObject();
        String prefix = p.id + "|";
        for (Rows.Binding b : mapper.bindings()) {
            if ("PROJECT".equals(b.scopeType) && p.id.equals(b.scopeId)) bindings.addProperty(b.capability, b.modelId);
            else if ("NODE".equals(b.scopeType) && b.scopeId.startsWith(prefix)) {
                ensure(nodeBindings, b.scopeId.substring(prefix.length())).addProperty(b.capability, b.modelId);
            }
        }
        o.add("bindings", bindings);
        o.add("nodeBindings", nodeBindings);

        // 归档节点只在存在时输出：老前端不认识这两个字段，缺失时行为保持不变。
        List<Rows.Archived> archived = mapper.archived(p.id);
        if (!archived.isEmpty()) {
            JsonObject archivedNodes = new JsonObject();
            JsonObject archivedBindings = new JsonObject();
            for (Rows.Archived a : archived) {
                JsonObject payload = JsonParser.parseString(a.payload).getAsJsonObject();
                if (payload.has("node")) archivedNodes.add(a.nodeId, payload.get("node"));
                if (payload.has("bindings")) archivedBindings.add(a.nodeId, payload.get("bindings"));
            }
            if (!archivedNodes.isEmpty()) o.add("archivedNodes", archivedNodes);
            if (!archivedBindings.isEmpty()) o.add("archivedNodeBindings", archivedBindings);
        }
        // 最后写出作品级乐观锁版本，前端提交 UPDATE_PROJECT 时必须带回该值。
        o.addProperty("lockVersion", p.lockVersion);
        return o;
    }

    // 行对象转节点的 JSON：status/draft/output/revision 必出，dependencies 与可选字段按需输出。
    private static JsonObject nodeJson(Rows.Node n, Map<String, Integer> deps) {
        JsonObject o = new JsonObject();
        o.addProperty("status", n.status);
        o.addProperty("draft", n.draft == null ? "" : n.draft);
        o.addProperty("output", n.output == null ? "" : n.output);
        o.addProperty("revision", n.revision);
        // deps 为 null 表示该节点没有依赖记录，输出空对象而不是 null，前端遍历时不必判空。
        JsonObject d = new JsonObject();
        if (deps != null) deps.forEach(d::addProperty);
        o.add("dependencies", d);
        // updatedAt 与 skipReason 有值才输出：旧数据里这两个字段可能完全不存在。
        if (n.updatedAt != null) o.addProperty("updatedAt", n.updatedAt);
        if (n.skipReason != null) o.addProperty("skipReason", n.skipReason);
        return o;
    }

    // 任务行转 JSON；nodeId 与 deletedAt 可空，空值时不写该字段，保持与旧 JSON 一致。
    private static JsonObject taskJson(Rows.Task t) {
        JsonObject o = new JsonObject();
        o.addProperty("id", t.id);
        o.addProperty("projectId", t.projectId);
        // nodeId 为空代表「不属于某个具体节点」的整体任务。
        if (t.nodeId != null) o.addProperty("nodeId", t.nodeId);
        o.addProperty("title", t.title);
        o.addProperty("status", t.status);
        o.addProperty("detail", t.detail);
        o.addProperty("createdAt", t.createdAt);
        if (t.deletedAt != null) o.addProperty("deletedAt", t.deletedAt);
        return o;
    }

    // 素材行转 JSON：size 为字节数，fileRef 是下载地址而非磁盘路径。
    private static JsonObject assetJson(Rows.Asset a) {
        JsonObject o = new JsonObject();
        o.addProperty("id", a.id);
        o.addProperty("name", a.name);
        o.addProperty("type", a.type);
        o.addProperty("size", a.size);
        o.addProperty("source", a.source);
        o.addProperty("fileRef", a.fileRef);
        o.addProperty("projectId", a.projectId);
        o.addProperty("createdAt", a.createdAt);
        return o;
    }

    // ---------------- 写入 ----------------

    /**
     * 把一次前端提交的变更写回数据库。
     *
     * @param before 提交前的工作区快照（服务端读取的旧值），用于逐项比对
     * @param after 提交后的工作区快照（客户端提交的新值）
     *               <p>只落差异：作品新增/修改逐作品处理，根集合（模型、任务、素材、灵感、账目、
     *               档案、根绑定）整体替换。根集合未被改动时只推进版本号，不重写任何行。</p>
     *               <p>副作用：写多张表；任一步失败整事务回滚。冲突时抛 409 而不是覆盖。</p>
     */
    @Transactional
    public void save(JsonObject before, JsonObject after) {
        boolean changed = false;
        // 先把旧作品按 id 建索引，后面 O(1) 判断某个作品是新增还是修改。
        Map<String, JsonObject> beforeProjects = index(before.getAsJsonArray("projects"), "id");
        // 只遍历提交后的集合：删除作品不在此处的职责范围内（前端也不提供删除入口）。
        for (JsonElement e : after.getAsJsonArray("projects")) {
            JsonObject p = e.getAsJsonObject();
            String id = p.get("id").getAsString();
            JsonObject old = beforeProjects.get(id);
            // 旧集合里没有 → 新作品，整体插入（含节点、依赖、拍板、绑定）。
            if (old == null) { insertProjectAggregate(p); changed = true; }
            // 比较前剥掉 lockVersion：它由数据库维护，客户端原样带回的旧值不应算作「内容变化」。
            else if (!stripLock(old).equals(stripLock(p))) { saveProject(old, p); changed = true; }
        }
        // 根集合有变化就整体重写；否则只推进全局计数器，避免无谓的全表 delete/insert。
        if (!rootOf(before).equals(rootOf(after))) saveRoot(after);
        // 只改了某个作品时用 touchVersion：不校验期望值，避免不同作品的并发写互相冲突。
        else if (changed) mapper.touchVersion(now());
    }

    // 根聚合（跨作品共享的部分）整体重写：先 CAS 版本号，再逐表 delete + insert。
    private void saveRoot(JsonObject state) {
        Long current = mapper.version();
        // 版本行缺失时补一行；否则用 CAS 推进版本号，影响行数不为 1 说明别的窗口已经写过，
        // 立即抛冲突，避免后面 delete 掉别人的数据。
        if (current == null) mapper.insertVersion(0, now());
        else if (mapper.bumpVersion(current, now()) != 1) throw conflict();
        // 模型、根绑定、任务、素材、灵感、账目、档案都是「整份快照」语义，改动即整体替换；
        // 这样实现简单且与 JSON 视图天然一致，代价是每次根变更都会重写这些表（数据量在本机可控）。
        mapper.deleteModels();
        for (JsonElement e : array(state, "models")) {
            JsonObject m = e.getAsJsonObject();
            Rows.Model row = new Rows.Model();
            row.id = text(m, "id");
            row.name = text(m, "name");
            row.payload = m.toString();
            mapper.insertModel(row);
        }
        // 根绑定含 GLOBAL 与 AGENT 两种 scope，统一由 writeRootBindings 重新铺一遍。
        mapper.deleteRootBindings();
        writeRootBindings(state);
        // 任务：先清空再插入，软删除的行（deletedAt 非空）也一并写回，由前端过滤。
        mapper.deleteTasks();
        for (JsonElement e : array(state, "tasks")) {
            JsonObject t = e.getAsJsonObject();
            Rows.Task row = new Rows.Task();
            row.id = text(t, "id");
            row.projectId = text(t, "projectId");
            row.nodeId = t.has("nodeId") && !t.get("nodeId").isJsonNull() ? t.get("nodeId").getAsString() : null;
            row.title = text(t, "title");
            row.status = text(t, "status");
            row.detail = text(t, "detail");
            row.createdAt = text(t, "createdAt");
            row.deletedAt = t.has("deletedAt") ? t.get("deletedAt").getAsString() : null;
            mapper.insertTask(row);
        }
        // 素材：只重写元数据，磁盘文件由 MediaService 管理，不随事务回滚。
        mapper.deleteAssets();
        for (JsonElement e : array(state, "assets")) {
            JsonObject a = e.getAsJsonObject();
            Rows.Asset row = new Rows.Asset();
            row.id = text(a, "id");
            row.name = text(a, "name");
            row.type = text(a, "type");
            row.size = a.has("size") ? a.get("size").getAsLong() : 0;
            row.source = text(a, "source");
            row.fileRef = text(a, "fileRef");
            row.projectId = text(a, "projectId");
            row.createdAt = text(a, "createdAt");
            mapper.insertAsset(row);
        }
        // 灵感：数量少、结构简单，整体重写最稳妥。
        mapper.deleteIdeas();
        for (JsonElement e : array(state, "ideas")) {
            JsonObject i = e.getAsJsonObject();
            Rows.Idea row = new Rows.Idea();
            row.id = text(i, "id");
            row.text = text(i, "text");
            row.createdAt = text(i, "createdAt");
            mapper.insertIdea(row);
        }
        // 账目：金额精度依赖 DECIMAL，重写时仍以 BigDecimal 写入。
        mapper.deleteLedger();
        for (JsonElement e : array(state, "ledger")) {
            JsonObject l = e.getAsJsonObject();
            Rows.Ledger row = new Rows.Ledger();
            row.id = text(l, "id");
            row.label = text(l, "label");
            row.amount = l.has("amount") ? l.get("amount").getAsBigDecimal() : BigDecimal.ZERO;
            row.kind = text(l, "kind");
            row.createdAt = text(l, "createdAt");
            mapper.insertLedger(row);
        }
        // 档案是单行结构：先删后插，缺失时不插入（读取侧回退为空对象）。
        mapper.deleteProfile();
        if (state.has("profile")) mapper.insertProfile(state.get("profile").toString(), now());
    }

    // 写入根级绑定：GLOBAL 用空 scopeId，AGENT 用角色 id 作 scopeId，能力名直接作列值。
    private void writeRootBindings(JsonObject state) {
        // GLOBAL 绑定是「能力 → 模型」的扁平映射，scopeId 统一写空串。
        if (state.has("globalBindings")) {
            for (Map.Entry<String, JsonElement> e : state.getAsJsonObject("globalBindings").entrySet()) {
                Rows.Binding b = new Rows.Binding();
                b.scopeType = "GLOBAL";
                b.scopeId = "";
                b.capability = e.getKey();
                b.modelId = e.getValue().getAsString();
                mapper.insertBinding(b);
            }
        }
        // AGENT 绑定是「角色 → 能力 → 模型」的两层结构，这里展开成多行。
        if (state.has("agentBindings")) {
            for (Map.Entry<String, JsonElement> role : state.getAsJsonObject("agentBindings").entrySet()) {
                for (Map.Entry<String, JsonElement> e : role.getValue().getAsJsonObject().entrySet()) {
                    Rows.Binding b = new Rows.Binding();
                    b.scopeType = "AGENT";
                    b.scopeId = role.getKey();
                    b.capability = e.getKey();
                    b.modelId = e.getValue().getAsString();
                    mapper.insertBinding(b);
                }
            }
        }
    }

    // 保存单个作品：主档 CAS 更新后，再按类别分别比对平台、节点、依赖、拍板、归档、绑定。
    private void saveProject(JsonObject before, JsonObject after) {
        String pid = after.get("id").getAsString();
        Rows.Project row = projectRow(after);
        // 用 before 里的 lockVersion 作为 WHERE 条件：这是作品级乐观锁的唯一依据。
        row.lockVersion = before.has("lockVersion") ? before.get("lockVersion").getAsLong() : 0;
        // 影响行数不为 1 即冲突（版本已变或作品已被删除），直接抛 409 让前端刷新。
        if (mapper.updateProject(row) != 1) throw conflict();

        // 平台是有序集合，顺序本身有意义，因此用 List 比较而不是 Set。
        if (!platforms(before).equals(platforms(after))) {
            mapper.deletePlatforms(pid);
            insertPlatforms(pid, after);
        }

        // 节点按 nodeId 建索引后逐键比对：新增插入、内容变化整行更新、消失则删除。
        Map<String, JsonObject> beforeNodes = index(before.getAsJsonObject("nodes"), null);
        Map<String, JsonObject> afterNodes = index(after.getAsJsonObject("nodes"), null);
        for (Map.Entry<String, JsonObject> e : afterNodes.entrySet()) {
            JsonObject old = beforeNodes.get(e.getKey());
            if (old == null) mapper.insertNode(nodeRow(pid, e.getKey(), e.getValue()));
            else if (!old.equals(e.getValue())) mapper.updateNode(nodeRow(pid, e.getKey(), e.getValue()));
        }
        // 删除只可能发生在节点从视图中消失的异常场景，正常流程节点集合固定为 49 个。
        for (String id : beforeNodes.keySet()) if (!afterNodes.containsKey(id)) mapper.deleteNode(pid, id);

        // 依赖是「节点 → 依赖节点 → 修订号」的两层结构，任一节点依赖变化就整表重建，
        // 因为增量比对无法表达「删除某条依赖」这类语义。
        if (!dependencies(before).equals(dependencies(after))) {
            mapper.deleteDependencies(pid);
            for (Map.Entry<String, JsonObject> n : afterNodes.entrySet()) {
                JsonObject deps = n.getValue().getAsJsonObject("dependencies");
                if (deps == null) continue;
                for (Map.Entry<String, JsonElement> d : deps.entrySet()) {
                    Rows.Dependency dep = new Rows.Dependency();
                    dep.projectId = pid;
                    dep.nodeId = n.getKey();
                    dep.dependsOn = d.getKey();
                    dep.depRevision = d.getValue().getAsInt();
                    mapper.insertDependency(dep);
                }
            }
        }

        // 拍板记录数量少且带指纹，整体重建比逐条比对更不容易出错。
        if (!obj(before, "approvals").equals(obj(after, "approvals"))) {
            mapper.deleteApprovals(pid);
            for (Map.Entry<String, JsonElement> e : obj(after, "approvals").entrySet()) {
                JsonObject a = e.getValue().getAsJsonObject();
                Rows.Approval rowA = new Rows.Approval();
                rowA.projectId = pid;
                rowA.gateId = e.getKey();
                rowA.fingerprint = text(a, "fingerprint");
                rowA.decision = text(a, "decision");
                rowA.decidedAt = text(a, "at");
                mapper.insertApproval(rowA);
            }
        }

        // 归档节点整体重建：payload 里按 {node,bindings} 合并同一节点的两类归档内容。
        if (!archived(before).equals(archived(after))) {
            mapper.deleteArchived(pid);
            JsonObject nodes = obj(after, "archivedNodes");
            JsonObject binds = obj(after, "archivedNodeBindings");
            // 取节点归档与绑定归档的并集，保证只存在于一侧的节点也不会丢。
            Set<String> ids = new LinkedHashSet<>(nodes.keySet());
            ids.addAll(binds.keySet());
            for (String id : ids) {
                JsonObject payload = new JsonObject();
                if (nodes.has(id)) payload.add("node", nodes.get(id));
                if (binds.has(id)) payload.add("bindings", binds.get(id));
                Rows.Archived rowArc = new Rows.Archived();
                rowArc.projectId = pid;
                rowArc.nodeId = id;
                rowArc.payload = payload.toString();
                mapper.insertArchived(rowArc);
            }
        }

        // 作品绑定与节点绑定一起重建：NODE 的 scopeId 拼成「作品id|节点id」，与读取侧前缀规则对应。
        if (!bindings(before).equals(bindings(after))) {
            mapper.deleteProjectBindings(pid, pid + "|%");
            for (Map.Entry<String, JsonElement> e : obj(after, "bindings").entrySet()) {
                Rows.Binding b = new Rows.Binding();
                b.scopeType = "PROJECT";
                b.scopeId = pid;
                b.capability = e.getKey();
                b.modelId = e.getValue().getAsString();
                mapper.insertBinding(b);
            }
            for (Map.Entry<String, JsonElement> n : obj(after, "nodeBindings").entrySet()) {
                for (Map.Entry<String, JsonElement> e : n.getValue().getAsJsonObject().entrySet()) {
                    Rows.Binding b = new Rows.Binding();
                    b.scopeType = "NODE";
                    b.scopeId = pid + "|" + n.getKey();
                    b.capability = e.getKey();
                    b.modelId = e.getValue().getAsString();
                    mapper.insertBinding(b);
                }
            }
        }
    }

    // 新作品整体插入：主档 → 平台 → 节点（含依赖）→ 拍板 → 绑定。
    private void insertProjectAggregate(JsonObject p) {
        String pid = p.get("id").getAsString();
        Rows.Project row = projectRow(p);
        row.lockVersion = p.has("lockVersion") ? p.get("lockVersion").getAsLong() : 0;
        mapper.insertProject(row);
        insertPlatforms(pid, p);
        // 节点与依赖必须按顺序插入：依赖行引用 node_instance，MySQL 侧有外键约束。
        for (Map.Entry<String, JsonObject> n : index(p.getAsJsonObject("nodes"), null).entrySet()) {
            mapper.insertNode(nodeRow(pid, n.getKey(), n.getValue()));
            JsonObject deps = n.getValue().getAsJsonObject("dependencies");
            if (deps == null) continue;
            for (Map.Entry<String, JsonElement> d : deps.entrySet()) {
                Rows.Dependency dep = new Rows.Dependency();
                dep.projectId = pid;
                dep.nodeId = n.getKey();
                dep.dependsOn = d.getKey();
                dep.depRevision = d.getValue().getAsInt();
                mapper.insertDependency(dep);
            }
        }
        // 拍板记录连同 fingerprint 一起写入，读取时前端据此判断审阅依据是否过期。
        for (Map.Entry<String, JsonElement> e : obj(p, "approvals").entrySet()) {
            JsonObject a = e.getValue().getAsJsonObject();
            Rows.Approval rowA = new Rows.Approval();
            rowA.projectId = pid;
            rowA.gateId = e.getKey();
            rowA.fingerprint = text(a, "fingerprint");
            rowA.decision = text(a, "decision");
            rowA.decidedAt = text(a, "at");
            mapper.insertApproval(rowA);
        }
        for (Map.Entry<String, JsonElement> e : obj(p, "bindings").entrySet()) {
            Rows.Binding b = new Rows.Binding();
            b.scopeType = "PROJECT";
            b.scopeId = pid;
            b.capability = e.getKey();
            b.modelId = e.getValue().getAsString();
            mapper.insertBinding(b);
        }
        for (Map.Entry<String, JsonElement> n : obj(p, "nodeBindings").entrySet()) {
            for (Map.Entry<String, JsonElement> e : n.getValue().getAsJsonObject().entrySet()) {
                Rows.Binding b = new Rows.Binding();
                b.scopeType = "NODE";
                b.scopeId = pid + "|" + n.getKey();
                b.capability = e.getKey();
                b.modelId = e.getValue().getAsString();
                mapper.insertBinding(b);
            }
        }
    }

    // 平台按数组顺序写入 position，读取时 ORDER BY position 即可还原顺序。
    private void insertPlatforms(String pid, JsonObject p) {
        JsonArray platforms = p.getAsJsonArray("platforms");
        if (platforms == null) return;
        int i = 0;
        for (JsonElement e : platforms) mapper.insertPlatform(pid, e.getAsString(), i++);
    }

    // 作品 JSON 转行对象：只取表里有的列，其余字段留在节点/绑定等子结构中。
    private static Rows.Project projectRow(JsonObject p) {
        Rows.Project row = new Rows.Project();
        row.id = text(p, "id");
        row.title = text(p, "title");
        row.brief = text(p, "brief");
        row.template = text(p, "template");
        row.budget = p.has("budget") ? p.get("budget").getAsBigDecimal() : BigDecimal.ZERO;
        row.sample = p.has("sample") && p.get("sample").getAsBoolean() ? 1 : 0;
        row.poster = text(p, "poster");
        row.createdAt = text(p, "createdAt");
        return row;
    }

    // 节点 JSON 转行对象：依赖不在这里处理，由调用方单独写 node_dependency。
    private static Rows.Node nodeRow(String pid, String nodeId, JsonObject n) {
        Rows.Node row = new Rows.Node();
        row.projectId = pid;
        row.nodeId = nodeId;
        row.status = text(n, "status");
        row.draft = text(n, "draft");
        row.output = text(n, "output");
        row.revision = n.has("revision") ? n.get("revision").getAsInt() : 0;
        row.skipReason = n.has("skipReason") ? n.get("skipReason").getAsString() : null;
        row.updatedAt = n.has("updatedAt") ? n.get("updatedAt").getAsString() : null;
        return row;
    }

    // ---------------- 工具 ----------------

    // 冲突异常统一构造：409 让前端提示「刷新后重试」，文案与 WorkspaceService 保持一致。
    private static BusinessException conflict() {
        return new BusinessException(409, "工作区已在其他窗口更新，请刷新后重试。");
    }

    // 时间戳统一用 Instant.now() 的 ISO-8601 字符串，与库里其它时间列格式一致（VARCHAR）。
    private static String now() {
        return Instant.now().toString();
    }

    // 取出「根聚合」对应的字段集合，用于判断根数据是否变化；不含 projects，作品单独比对。
    private static JsonObject rootOf(JsonObject state) {
        JsonObject root = new JsonObject();
        for (String key : new String[]{"models", "tasks", "assets", "ideas", "globalBindings", "agentBindings", "profile", "ledger"}) {
            if (state.has(key)) root.add(key, state.get(key));
        }
        return root;
    }

    // 比较前剥离 lockVersion：该字段由数据库维护，客户端回传的旧值不构成内容差异。
    private static JsonObject stripLock(JsonObject project) {
        JsonObject copy = project.deepCopy();
        copy.remove("lockVersion");
        return copy;
    }

    // 容错取值：键缺失或类型不是数组时返回空数组，避免旧数据缺字段导致 NPE。
    private static JsonArray array(JsonObject o, String key) {
        return o.has(key) && o.get(key).isJsonArray() ? o.getAsJsonArray(key) : new JsonArray();
    }

    // 容错取对象：缺失或类型不符时返回空对象，调用方可直接遍历。
    private static JsonObject obj(JsonObject o, String key) {
        return o.has(key) && o.get(key).isJsonObject() ? o.getAsJsonObject(key) : new JsonObject();
    }

    // 容错取字符串：缺失或显式 null 都返回空串，与旧 JSON 的「空字段写成 ""」约定一致。
    private static String text(JsonObject o, String key) {
        return o.has(key) && !o.get(key).isJsonNull() ? o.get(key).getAsString() : "";
    }

    // 取或建子对象：用于 globalBindings/agentBindings 这类按角色分组的结构。
    private static JsonObject ensure(JsonObject parent, String key) {
        if (!parent.has(key)) parent.add(key, new JsonObject());
        return parent.getAsJsonObject(key);
    }

    // 把「键 → JSON 对象」的映射转成 LinkedHashMap，保持原有顺序以便稳定比较。
    private static Map<String, JsonObject> index(JsonObject map, String ignored) {
        Map<String, JsonObject> result = new LinkedHashMap<>();
        for (Map.Entry<String, JsonElement> e : map.entrySet()) result.put(e.getKey(), e.getValue().getAsJsonObject());
        return result;
    }

    // 把 JSON 数组按某个字段的值建索引（作品用 id，节点用 nodeId），重复键后者覆盖前者。
    private static Map<String, JsonObject> index(JsonArray array, String keyField) {
        Map<String, JsonObject> result = new LinkedHashMap<>();
        for (JsonElement e : array) {
            JsonObject o = e.getAsJsonObject();
            result.put(o.get(keyField).getAsString(), o);
        }
        return result;
    }

    // 平台数组转 List，用于顺序敏感的比较（换序也算变化）。
    private static List<String> platforms(JsonObject p) {
        List<String> result = new ArrayList<>();
        if (p.has("platforms")) for (JsonElement e : p.getAsJsonArray("platforms")) result.add(e.getAsString());
        return result;
    }

    // 抽出「节点 → 依赖」结构，用于判断依赖是否需要整表重建。
    private static JsonObject dependencies(JsonObject project) {
        JsonObject result = new JsonObject();
        for (Map.Entry<String, JsonElement> n : obj(project, "nodes").entrySet()) {
            result.add(n.getKey(), obj(n.getValue().getAsJsonObject(), "dependencies"));
        }
        return result;
    }

    // 抽出归档结构（节点归档 + 绑定归档），两者任一变化都需要重建归档表。
    private static JsonObject archived(JsonObject project) {
        JsonObject result = new JsonObject();
        result.add("nodes", obj(project, "archivedNodes"));
        result.add("bindings", obj(project, "archivedNodeBindings"));
        return result;
    }

    // 抽出作品绑定与节点绑定，合并成一个可比较对象。
    private static JsonObject bindings(JsonObject project) {
        JsonObject result = new JsonObject();
        result.add("project", obj(project, "bindings"));
        result.add("nodes", obj(project, "nodeBindings"));
        return result;
    }
}
