package cn.creator.workbench.persistence;

/*
 * 文件职责：关系化工作区的 MyBatis 注解 SQL 映射，把原先的一份 JSON 拆成
 *           workspace_meta / project / project_platform / node_instance / node_dependency /
 *           approval_decision / archived_node / model_profile / model_binding / task / asset /
 *           idea / ledger_entry / creator_profile 这些表来读写。
 * 关键依赖：MyBatis 注解 SQL 与 Rows.* 行对象；列名靠 map-underscore-to-camel-case 自动映射。
 * 被谁调用：WorkspaceStore（启动引导、读取聚合、写回变更）；不直接被 Controller 或前端调用。
 * 重要边界：
 *   1) 全部使用 #{} 参数绑定，禁止 ${} 拼接，既防注入，也避免隐式类型转换导致索引失效。
 *   2) 只使用 H2(MODE=MySQL) 与 MySQL 8 都支持的标准语法；换库或升级时需回归本文件全部语句。
 *   3) 乐观锁只体现在两处 UPDATE：workspace_meta.lock_version（根聚合）与 project.lock_version
 *      （单个作品）。返回值是受影响行数，0 表示冲突，调用方必须转成 409，不能覆盖写入。
 *   4) 本接口不做跨表事务；事务边界在 WorkspaceStore 的 @Transactional 方法上。
 *      node_dependency 等外键只在 MySQL schema 中声明，H2 侧不依赖级联。
 *   5) 「全量重写」风格的 DELETE（deleteModels/deleteTasks/deleteAssets/...）只允许在 saveRoot
 *      内调用，用于让根聚合写入保持幂等；不要在增量路径里复用。
 */
import org.apache.ibatis.annotations.*;
import java.util.List;

// 【读法约定】本接口只做两件事：按表取行、按表整体替换。任何「字段级局部更新」都是先读整行、
// 再整行 UPDATE 完成的，这样读写两侧与 JSON 视图的组装逻辑才能一一对应。
/** 关系化工作区读写。所有语句只用标准 SQL，H2(MySQL 模式) 与 MySQL 通用。 */
@Mapper
public interface RelationalMapper {

    // ---------- 根版本 ----------
    /** 读取根乐观锁版本；workspace_meta 永远只有 id='1' 一行，未初始化时返回 null。 */
    @Select("SELECT lock_version FROM workspace_meta WHERE id='1'")
    Long version();

    /** 首次初始化根版本行；只在 bootstrap 阶段调用一次。 */
    @Insert("INSERT INTO workspace_meta(id,lock_version,updated_at) VALUES('1',#{v},#{at})")
    void insertVersion(@Param("v") long v, @Param("at") String at);

    /**
     * 根聚合的 CAS 更新：版本号 +1，且要求当前值等于期望值。
     *
     * @param expected 调用方读到的版本号
     * @param at 更新时间戳（ISO-8601 字符串）
     * @return 1 成功；0 冲突（期望值已过期），调用方应抛出 409
     */
    @Update("UPDATE workspace_meta SET lock_version=lock_version+1, updated_at=#{at} WHERE id='1' AND lock_version=#{expected}")
    int bumpVersion(@Param("expected") long expected, @Param("at") String at);

    // 与 bumpVersion 的区别：这里只推进计数器、不校验期望值，用于「只改了某个作品」的场景，
    // 避免两个不同作品的写入因为根版本号互相冲突。
    /** 仅推进全局计数器，不参与根聚合的乐观锁，避免不同作品的写互相冲突。 */
    @Update("UPDATE workspace_meta SET lock_version=lock_version+1, updated_at=#{at} WHERE id='1'")
    int touchVersion(@Param("at") String at);

    // ---------- 作品 ----------
    /** 作品列表，按创建时间倒序，与前端列表展示顺序一致。 */
    @Select("SELECT * FROM project ORDER BY created_at DESC")
    List<Rows.Project> projects();

    /** 是否存在任何作品；bootstrap 用它判断是否需要导入初始数据。 */
    @Select("SELECT COUNT(*) FROM project")
    int countProjects();

    /** 单个作品的当前版本号，未找到返回 null；为按作品粒度做乐观锁预留。 */
    @Select("SELECT lock_version FROM project WHERE id=#{id}")
    Long projectVersion(@Param("id") String id);

    /** 插入作品主档；lockVersion 由调用方给出初始值（导入时来自 JSON，新建时为 0）。 */
    @Insert("INSERT INTO project(id,title,brief,template,budget,sample,poster,created_at,lock_version) " +
            "VALUES(#{id},#{title},#{brief},#{template},#{budget},#{sample},#{poster},#{createdAt},#{lockVersion})")
    void insertProject(Rows.Project p);

    /**
     * 以乐观锁更新作品主档（标题/简介/模板/预算/示例标记/海报）。
     *
     * <p>lock_version 自增 1，且要求等于入参里的旧值；id 不存在时同样返回 0。</p>
     *
     * @return 1 成功；0 说明已被其它事务改动或 id 不存在，调用方统一按冲突处理
     */
    @Update("UPDATE project SET title=#{title},brief=#{brief},template=#{template},budget=#{budget}," +
            "sample=#{sample},poster=#{poster},lock_version=lock_version+1 " +
            "WHERE id=#{id} AND lock_version=#{lockVersion}")
    int updateProject(Rows.Project p);

    // ---------- 平台 ----------
    /** 按 position 顺序读取发布平台，保证读回 JSON 时平台顺序稳定。 */
    @Select("SELECT platform FROM project_platform WHERE project_id=#{pid} ORDER BY position")
    List<String> platforms(@Param("pid") String pid);

    /** 清空作品平台，用于平台集合变化后的整体重建。 */
    @Delete("DELETE FROM project_platform WHERE project_id=#{pid}")
    void deletePlatforms(@Param("pid") String pid);

    /** 写入一个平台及顺序位；position 从 0 开始，由调用方递增。 */
    @Insert("INSERT INTO project_platform(project_id,platform,position) VALUES(#{pid},#{platform},#{pos})")
    void insertPlatform(@Param("pid") String pid, @Param("platform") String platform, @Param("pos") int pos);

    // ---------- 节点 ----------
    /** 读取作品的节点实例；节点集合固定，这里不排序，JSON 顺序由代码按目录顺序组装。 */
    @Select("SELECT * FROM node_instance WHERE project_id=#{pid}")
    List<Rows.Node> nodes(@Param("pid") String pid);

    /** 插入节点实例；主键是 (project_id,node_id)，重复插入会触发唯一键冲突。 */
    @Insert("INSERT INTO node_instance(project_id,node_id,status,draft,output,revision,skip_reason,updated_at) " +
            "VALUES(#{projectId},#{nodeId},#{status},#{draft},#{output},#{revision},#{skipReason},#{updatedAt})")
    void insertNode(Rows.Node n);

    /** 整行更新节点实例（状态、草稿、产物、修订号、跳过原因、更新时间），不做局部字段更新。 */
    @Update("UPDATE node_instance SET status=#{status},draft=#{draft},output=#{output},revision=#{revision}," +
            "skip_reason=#{skipReason},updated_at=#{updatedAt} WHERE project_id=#{projectId} AND node_id=#{nodeId}")
    void updateNode(Rows.Node n);

    /** 删除某个节点实例；仅在节点从 JSON 视图中消失时调用（正常流程不应发生）。 */
    @Delete("DELETE FROM node_instance WHERE project_id=#{pid} AND node_id=#{nid}")
    void deleteNode(@Param("pid") String pid, @Param("nid") String nid);

    // ---------- 依赖 ----------
    /** 读取依赖快照；依赖变化时按作品整表重建，因此不需要增量语句。 */
    @Select("SELECT * FROM node_dependency WHERE project_id=#{pid}")
    List<Rows.Dependency> dependencies(@Param("pid") String pid);

    /** 清空作品依赖，配合逐条插入实现「整表重写」。 */
    @Delete("DELETE FROM node_dependency WHERE project_id=#{pid}")
    void deleteDependencies(@Param("pid") String pid);

    /** 写入一条依赖：node_id 依赖 depends_on，dep_revision 记录建立时的上游修订号。 */
    @Insert("INSERT INTO node_dependency(project_id,node_id,depends_on,dep_revision) VALUES(#{projectId},#{nodeId},#{dependsOn},#{depRevision})")
    void insertDependency(Rows.Dependency d);

    // ---------- 拍板 ----------
    /** 按拍板时间读取人工拍板记录；同一 gate 可能有平台后缀键，因此按时间而非主键排序。 */
    @Select("SELECT * FROM approval_decision WHERE project_id=#{pid} ORDER BY decided_at")
    List<Rows.Approval> approvals(@Param("pid") String pid);

    /** 清空作品拍板记录，用于拍板集合变化后的整体重建。 */
    @Delete("DELETE FROM approval_decision WHERE project_id=#{pid}")
    void deleteApprovals(@Param("pid") String pid);

    /** 写入一条拍板记录；fingerprint 是当时的审阅依据指纹，用于判断内容是否已变化。 */
    @Insert("INSERT INTO approval_decision(project_id,gate_id,fingerprint,decision,decided_at) VALUES(#{projectId},#{gateId},#{fingerprint},#{decision},#{decidedAt})")
    void insertApproval(Rows.Approval a);

    // ---------- 归档节点 ----------
    /** 读取已退役节点的归档（如 N01），payload 为 {node,bindings} 结构。 */
    @Select("SELECT * FROM archived_node WHERE project_id=#{pid}")
    List<Rows.Archived> archived(@Param("pid") String pid);

    /** 清空作品归档，仅在归档集合变化时调用。 */
    @Delete("DELETE FROM archived_node WHERE project_id=#{pid}")
    void deleteArchived(@Param("pid") String pid);

    /** 写入一条归档；归档不出现在活动节点列表里，只用于追溯。 */
    @Insert("INSERT INTO archived_node(project_id,node_id,payload) VALUES(#{projectId},#{nodeId},#{payload})")
    void insertArchived(Rows.Archived a);

    // ---------- 模型 ----------
    /** 读取全部模型档案，按 id 排序保证前端列表稳定。 */
    @Select("SELECT * FROM model_profile ORDER BY id")
    List<Rows.Model> models();

    /** 清空模型档案；仅在根聚合（models 数组整体变化）写入时调用。 */
    @Delete("DELETE FROM model_profile")
    void deleteModels();

    /** 插入模型档案：name 是冗余列，供列表展示；payload 保存完整档案 JSON。 */
    @Insert("INSERT INTO model_profile(id,name,payload) VALUES(#{id},#{name},#{payload})")
    void insertModel(Rows.Model m);

    // ---------- 绑定 ----------
    /** 读取全部绑定（GLOBAL/AGENT/PROJECT/NODE 四种范围混在一张表）。 */
    @Select("SELECT * FROM model_binding")
    List<Rows.Binding> bindings();

    /** 删除根级绑定（GLOBAL 与 AGENT）；PROJECT/NODE 绑定随作品走，由 deleteProjectBindings 处理。 */
    @Delete("DELETE FROM model_binding WHERE scope_type IN ('GLOBAL','AGENT')")
    void deleteRootBindings();

    // LIKE 前缀匹配：scope_id 以 pid+'|' 开头正好命中该作品的 NODE 绑定。
    // 前缀中的特殊字符只能来自作品 id（服务层已限制为 [a-zA-Z0-9_-]），因此没有 % _ 通配符注入问题。
    @Delete("DELETE FROM model_binding WHERE (scope_type='PROJECT' AND scope_id=#{pid}) " +
            "OR (scope_type='NODE' AND scope_id LIKE #{prefix})")
    void deleteProjectBindings(@Param("pid") String pid, @Param("prefix") String prefix);

    /** 写入一条绑定；同一 (scope_type,scope_id,capability) 唯一，重复插入会冲突。 */
    @Insert("INSERT INTO model_binding(scope_type,scope_id,capability,model_id) VALUES(#{scopeType},#{scopeId},#{capability},#{modelId})")
    void insertBinding(Rows.Binding b);

    // ---------- 任务 / 素材 / 灵感 / 账目 ----------
    /** 任务列表，按创建时间倒序；软删除的行也会返回，由前端按 deletedAt 过滤。 */
    @Select("SELECT * FROM task ORDER BY created_at DESC")
    List<Rows.Task> tasks();

    /** 清空任务表；只在根聚合整体重写时使用。 */
    @Delete("DELETE FROM task")
    void deleteTasks();

    /** 插入任务；node_id 可为空（如整体计划类任务）。 */
    @Insert("INSERT INTO task(id,project_id,node_id,title,status,detail,created_at,deleted_at) VALUES(#{id},#{projectId},#{nodeId},#{title},#{status},#{detail},#{createdAt},#{deletedAt})")
    void insertTask(Rows.Task t);

    /** 素材列表，按创建时间倒序；file_ref 指向 /api/v1/files/{id}。 */
    @Select("SELECT * FROM asset ORDER BY created_at DESC")
    List<Rows.Asset> assets();

    /** 清空素材表；只在根聚合整体重写时使用（不删除磁盘上的文件）。 */
    @Delete("DELETE FROM asset")
    void deleteAssets();

    /** 插入素材元数据；size 为字节数，created_at 为 ISO-8601 字符串。 */
    @Insert("INSERT INTO asset(id,name,type,size,source,file_ref,project_id,created_at) VALUES(#{id},#{name},#{type},#{size},#{source},#{fileRef},#{projectId},#{createdAt})")
    void insertAsset(Rows.Asset a);

    /** 灵感列表，按创建时间倒序。 */
    @Select("SELECT * FROM idea ORDER BY created_at DESC")
    List<Rows.Idea> ideas();

    /** 清空灵感；根聚合整体重写时使用。 */
    @Delete("DELETE FROM idea")
    void deleteIdeas();

    /** 插入灵感；text 长度已在服务层限制。 */
    @Insert("INSERT INTO idea(id,text,created_at) VALUES(#{id},#{text},#{createdAt})")
    void insertIdea(Rows.Idea i);

    /** 账目列表，按创建时间倒序。 */
    @Select("SELECT * FROM ledger_entry ORDER BY created_at DESC")
    List<Rows.Ledger> ledger();

    /** 清空账目；根聚合整体重写时使用。 */
    @Delete("DELETE FROM ledger_entry")
    void deleteLedger();

    /** 插入账目；amount 为 DECIMAL，收入/支出由 kind 区分。 */
    @Insert("INSERT INTO ledger_entry(id,label,amount,kind,created_at) VALUES(#{id},#{label},#{amount},#{kind},#{createdAt})")
    void insertLedger(Rows.Ledger l);

    // ---------- 创作档案 ----------
    /** 读取创作档案单行（id='1'）；从未保存过时返回 null，调用方回退为空对象。 */
    @Select("SELECT * FROM creator_profile WHERE id='1'")
    Rows.Profile profile();

    /** 清空创作档案；根聚合整体重写时使用。 */
    @Delete("DELETE FROM creator_profile")
    void deleteProfile();

    /** 写入创作档案：主键固定 id='1'，payload 为整份档案 JSON。 */
    @Insert("INSERT INTO creator_profile(id,payload,updated_at) VALUES('1',#{payload},#{updatedAt})")
    void insertProfile(@Param("payload") String payload, @Param("updatedAt") String at);

    // ---------- 旧 JSON ----------
    /** 读取旧版单行工作区文档（迁移用）；新库中该行可能不存在，返回 null。 */
    @Select("SELECT id,payload,revision FROM workspace_document WHERE id='local'")
    Rows.Legacy legacy();

    /** 清空旧文档；bootstrap 目前不调用，保留用于显式清理。 */
    @Delete("DELETE FROM workspace_document")
    void clearLegacy();
}
