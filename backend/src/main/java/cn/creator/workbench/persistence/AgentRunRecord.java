/*
 * ============================================================================
 * 文件职责
 * ============================================================================
 * agent_run 表的一行，加上查询时从 agent_run_dispatch 表 JOIN 出来的两个只读字段
 * （dispatchAttempts / dispatchError）。它既是「运行意图」的持久快照，也是幂等、
 * 采纳和投递重试的判断依据。
 *
 * 依赖
 *   - 纯 POJO：不依赖 MyBatis，也不依赖 Jackson/Gson 注解；字段与列的对应靠
 *     application.yml 中的 map-underscore-to-camel-case=true。
 *   - 被 AgentRunService 直接交给 Gson 序列化成接口响应（summary 会先移除 payload），
 *     因此**属性名就是对外字段名**，改字段名等于改 API。
 *
 * 被谁调用
 *   - AgentRunMapper 负责填充；AgentRunService 读取后做状态判断、输入指纹比对与
 *     幂等比较。没有 Controller 直接操作它。
 *
 * 线程 / 事务 / 并发模型
 *   - 无同步、非线程安全；每个实例只在单个请求/单轮调度内使用，不跨线程共享。
 *   - 它只是「某一瞬间的读结果」，不代表数据库当前状态。任何要写入的决策都必须在
 *     锁内重新 find，否则会基于过期快照做决定（例如把已取消的运行重新投递）。
 *
 * 失败与重试语义
 *   - 本类不校验任何字段：id 的正则、payload 的 JSON 合法性、状态字符串是否属于已知
 *     集合，全部由 AgentRunService 在写库前检查。若直接构造并落库，脏数据不会被拦下。
 *
 * 字段契约（逐个说明见下方访问器注释）
 *   id / projectId / nodeId / payload / inputFingerprint / state / createdAt /
 *   deletedAt 属于 agent_run；dispatchAttempts / dispatchError 是查询别名，
 *   写回时会被忽略（INSERT/UPDATE 语句都不包含它们）。
 * ============================================================================
 */
package cn.creator.workbench.persistence;

/** Java 保存任务意图、业务输入快照和采纳状态；Python 保存执行 checkpoint。 */
public class AgentRunRecord {
    private String id, projectId, nodeId, payload, inputFingerprint, state, createdAt, deletedAt;
    private Integer dispatchAttempts;
    private String dispatchError;
    /**
     * 运行 ID，同时是前端生成、服务端校验的幂等键。
     *
     * <p>必须匹配 {@code run_[a-zA-Z0-9_-]{8,90}}；同一 ID 用不同请求特征再次提交会得到
     * 409 而不是第二次运行，这是「网络重试不会重复计费」的基础。</p>
     */
    public String getId(){return id;} public void setId(String v){id=v;}
    /**
     * 所属作品 ID（≤90 字符）。采纳前会用它重新加载工作区，作品被删则候选视为过期。
     */
    public String getProjectId(){return projectId;} public void setProjectId(String v){projectId=v;}
    /**
     * 目标制作节点编号（5 位，N02—N50）。决定主责 Agent 角色、可用依赖与是否需要 G03 拍板。
     */
    public String getNodeId(){return nodeId;} public void setNodeId(String v){nodeId=v;}
    /**
     * 完整运行请求快照（JSON 文本）：mode、node、input、models、limits 等。
     *
     * <p>写入后视为不可变；采纳时用它复算输入指纹、取候选产物元信息。可能有数百 KB，
     * 所以 AgentRunService#summary 返回给前端前会移除它。</p>
     */
    public String getPayload(){return payload;} public void setPayload(String v){payload=v;}
    /**
     * payload.input 的 SHA-256（十六进制）。
     *
     * <p>采纳候选前必须重算并与本字段比较：不一致说明依赖产物或草稿已变化，
     * 旧候选不能再写回节点，返回 409 让用户重跑。列宽 64，超长会被数据库拒绝。</p>
     */
    public String getInputFingerprint(){return inputFingerprint;} public void setInputFingerprint(String v){inputFingerprint=v;}
    /**
     * 运行状态机取值（字符串，数据库不校验）：
     * PENDING_SUBMISSION（意图已落库、待投递）→ SUBMITTED（本机运行时已受理）
     * → 等待人工 ACCEPT/REJECT → ACCEPT_PENDING_SYNC / REJECT_PENDING_SYNC
     * → ADOPTED / REJECTED；旁路还有 CANCELLED、CANCEL_PENDING_SYNC 与
     * SUBMISSION_FAILED、ADOPTED_SYNC_FAILED、REJECTED_SYNC_FAILED、CANCEL_SYNC_FAILED。
     * 未知字符串会让 pending() 永远选不中该行，等价于「卡住」，因此只能由
     * AgentRunService 的固定集合写入。
     */
    public String getState(){return state;} public void setState(String v){state=v;}
    /**
     * 创建时间，ISO-8601 字符串（列类型是 VARCHAR 而非 TIMESTAMP）。
     *
     * <p>列表与 pending() 用它排序，所以必须始终写 UTC、同一精度；混入本地时区会让
     * 排序错乱。选择字符串列是为了兼容旧数据与手工迁移。</p>
     */
    public String getCreatedAt(){return createdAt;} public void setCreatedAt(String v){createdAt=v;}
    /**
     * 软删除时间戳；null 表示正常可见。
     *
     * <p>运行行不物理删除：删掉的只是界面可见性，远端运行记录、事件与计费线索仍需可查。
     * 因此同一 ID 在软删期间不能重建。</p>
     */
    public String getDeletedAt(){return deletedAt;} public void setDeletedAt(String v){deletedAt=v;}
    /**
     * 投递尝试次数（来自 agent_run_dispatch，LEFT JOIN + COALESCE 保证有值时非 null）。
     *
     * <p>大于 0 表示「可能已经向远端发出过请求」，因此取消时必须先与远端确认，不能
     * 直接当作从未投递。手工构造对象时该字段为 null，写入前需要显式置 0。</p>
     */
    public Integer getDispatchAttempts(){return dispatchAttempts;} public void setDispatchAttempts(Integer v){dispatchAttempts=v;}
    /**
     * 最近一次投递失败或被截断的真实原因（≤500 字符，面向操作者）。
     *
     * <p>只作为诊断信息展示，不参与状态判断；成功同步后会被清空，避免旧错误被误读为
     * 当前问题。</p>
     */
    public String getDispatchError(){return dispatchError;} public void setDispatchError(String v){dispatchError=v;}
}
