package cn.creator.workbench.persistence;

/*
 * 文件职责：workspace_document 表的一行映射对象，承载整份工作区 JSON 与其版本号。
 * 关键依赖：MyBatis 用无参构造 + setter 赋值（resultType 直接映射），因此必须是可变 POJO。
 * 被谁调用：WorkspaceMapper.findWorkspace 的返回类型；WorkspaceService 解析 getPayload()，
 *           并用 getRevision() 做乐观锁比对。
 * 重要边界：
 *   1) payload 可能很大（整份工作区 JSON），不要在多处重复解析，也不要整体打进日志。
 *   2) revision 单调递增，只由 SQL 的 revision+1 推进；Java 侧不要自行累加后写回。
 *   3) 这里用私有字段 + getter/setter，是因为 XML 映射显式列出列名；Rows.* 的公开字段风格不同，
 *      改表结构时不要混用两种约定。
 */
/**
 * 工作区文档记录：id（本机固定 "local"）、payload（整份 JSON 文本）、revision（版本号）。
 */
public class WorkspaceRecord {
    /** 主键，本机版本固定为 "local"，为将来多工作区留出扩展位。 */
    private String id;
    /** 整份工作区 JSON 文本；解析后即前端看到的 workspace 视图。 */
    private String payload;
    /** 乐观锁版本号：提交命令时携带，更新时作为 WHERE 条件。 */
    private long revision;
    // getter/setter 是 MyBatis 反射映射所需；不要在 setter 里做校验或改写，
    // 否则会把持久层的类型转换问题变成难以定位的业务异常。
    public String getId() { return id; }
    public void setId(String id) { this.id = id; }
    public String getPayload() { return payload; }
    public void setPayload(String payload) { this.payload = payload; }
    public long getRevision() { return revision; }
    public void setRevision(long revision) { this.revision = revision; }
}
