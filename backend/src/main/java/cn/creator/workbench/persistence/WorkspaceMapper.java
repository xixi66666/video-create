package cn.creator.workbench.persistence;

/*
 * 文件职责：工作区「单行 JSON 文档」与素材文件元数据的 MyBatis 映射接口。
 *           在关系化存储（RelationalMapper）成为主路径之前/之外，工作区整体状态以一条 payload
 *           存在 workspace_document 表，本接口负责该行的读写；素材元数据写入 media_file。
 * 关键依赖：SQL 全部写在 resources/mapper/WorkspaceMapper.xml，由 mybatis.mapper-locations 装载；
 *           参数使用 #{} 绑定，不存在拼接注入面。
 * 被谁调用：WorkspaceService（工作区读取、迁移与乐观锁写入）、MediaService / MediaQualityService
 *           （素材落库与回查），以及需要按文件引用核对原件的其它服务。
 * 重要边界：
 *   1) 接口上没有 @Mapper 注解，依赖 WorkbenchApplication 的 @MapperScan 扫描注册。
 *   2) updateWorkspace 的 WHERE revision=#{expectedRevision} 是唯一并发保护：影响行数为 0 即版本冲突，
 *      调用方必须按 409 处理，不能重试覆盖（见 WorkspaceService.withWorkspaceLock）。
 *   3) payload 是整份 JSON 文本，读写都以字符串往返，不做字段级数据库约束；字段合法性由服务层校验。
 *   4) 表结构由 schema.sql 创建，MySQL 与 H2(MODE=MySQL) 都必须能执行。
 */
import org.apache.ibatis.annotations.Param;

/**
 * 工作区文档与素材元数据的 Mapper。
 *
 * <p>生命周期约定：工作区在首次读取时由 WorkspaceService 用 initial-state.json 初始化（revision=0），
 * 之后每次写入把 revision+1，该值即前端提交命令时携带的 expectedVersion。</p>
 */
public interface WorkspaceMapper {
    /** 按主键读取工作区文档；不存在时返回 null，由调用方决定是否初始化。 */
    WorkspaceRecord findWorkspace(@Param("id") String id);
    /** 插入初始工作区文档，revision 固定从 0 开始；主键冲突说明并发初始化，调用方需改走读取分支。 */
    int insertWorkspace(@Param("id") String id, @Param("payload") String payload);
    /**
     * 以乐观锁方式覆盖整份工作区 JSON。
     *
     * @param id 固定为 "local"（本机单工作区）
     * @param payload 新的完整 JSON 文本，调用方保证已通过业务校验
     * @param expectedRevision 读取时拿到的 revision，用作 CAS 条件
     * @return 1 表示更新成功；0 表示期间已被其它请求修改，调用方应返回 409 而不是重试
     *         <p>副作用：整份 payload 被覆盖写，数据库侧没有字段级合并。</p>
     */
    int updateWorkspace(@Param("id") String id, @Param("payload") String payload, @Param("expectedRevision") long expectedRevision);
    /** 登记已上传素材的元数据（不含字节内容），用于回查、去重与原件核对。 */
    int insertFile(MediaRecord record);
    /** 按 id 读取素材元数据；不存在返回 null。id 由服务端生成，调用前需先校验格式。 */
    MediaRecord findFile(@Param("id") String id);
}
