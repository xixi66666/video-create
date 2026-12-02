/*
 * ============================================================================
 * 文件职责
 * ============================================================================
 * visual_generation_job 表的一行：一次远端画面生成任务（「抽卡」）的持久意图与执行状态。
 * 它把「提交给执行端的完整请求」冻结在 payload 里，把「执行到哪一步」单独放在 state 里，
 * 使得任务可以在进程重启后继续推进，而工作区文档只负责接收最终候选。
 *
 * 依赖
 *   - 纯 POJO；列名到属性映射依赖 map-underscore-to-camel-case=true。
 *   - payload 是 Gson 序列化的 JSON 文本，服务层用 JsonParser 读写；本类不解析它。
 *
 * 被谁调用
 *   - VisualJobMapper 填充；VisualGenerationService 在 create/dispatch/process/control
 *     中读写；detail/list 经由 summary 转成对外结构（不会直接序列化本类）。
 *
 * 线程 / 事务 / 并发模型
 *   - 无同步、非线程安全。字段是「上次读到的快照」，后台线程每轮都会重新读取；
 *     任何状态写入都必须带 expected 条件（VisualJobMapper#state），不能拿本对象直接覆盖。
 *   - 任务由单线程调度器（每 2.5 秒）推进，用户操作通过 control 并发进入，两者靠条件更新
 *     与分段锁协调。
 *
 * 失败与重试语义
 *   - state 与 payload 的生命周期不同：payload 一经写入即不可变（提交前只会被 remove
 *     "request" 这个内部签名键），而 state 会被反复更新。不要「为了重试」而改 payload，
 *     否则费用预留与幂等签名都会失真。
 *   - error 只是展示用的诊断信息（列宽 500），成功时为 null；它不影响状态机。
 *   - submittedAt 一旦写入就不再清空：它回答「是否已向执行端发出过请求」，是取消、
 *     费用预留与 UNKNOWN 判断的依据。
 * ============================================================================
 */
package cn.creator.workbench.persistence;

/** 不可变任务输入与独立执行状态，运行结果须另行采用。 */
public class VisualJobRecord {
    private String id,projectId,needId,batchId,state,payload,error,createdAt,updatedAt,submittedAt;
    /**
     * 任务 ID，形如 {@code draw_<抽取编号>_<序号>}（服务层限制为 draw_ 前缀、总长 ≤85）。
     *
     * <p>一次「抽卡」会创建 N 条任务，共享抽取编号、以序号区分；同一次抽取的重放靠
     * 前缀比对识别，因此序号是幂等语义的一部分，不能重复使用。</p>
     */
    public String getId(){return id;} public void setId(String value){id=value;}
    /** 所属作品 ID；用于按作品列出任务与进入工作区写入候选。 */
    public String getProjectId(){return projectId;} public void setProjectId(String value){projectId=value;}
    /**
     * 画面需求 ID（visualWorkbench.needs 中的条目）。
     *
     * <p>它决定这条任务属于哪个镜头/区间；生成完成时若需求的制作节点或镜头归属已变化，
     * 结果仍会保存为素材，但不会登记成该批次候选。</p>
     */
    public String getNeedId(){return needId;} public void setNeedId(String value){needId=value;}
    /** 候选批次 ID；同一批次的预留费用、参考图与提示词在 create 时被冻结进 payload。 */
    public String getBatchId(){return batchId;} public void setBatchId(String value){batchId=value;}
    /**
     * 执行状态：QUEUED、SUBMITTING、SUBMITTED、RUNNING、UNKNOWN、CANCEL_REQUESTED、
     * CANCELLED、SUCCEEDED、FAILED、COLLECTION_FAILED。
     *
     * <p>数据库不校验取值，未知字符串会让 pending() 永远选不中该行，任务就停在那里。</p>
     */
    public String getState(){return state;} public void setState(String value){state=value;}
    /**
     * 提交给执行端的完整请求快照（JSON）：协议头、需求与批次深拷贝、prompt、参数、参考图
     * 引用、maxCostCents、seed，以及用于幂等比对的 request 签名。
     *
     * <p>提交前会把 request 键移除；其余内容之后不再改变——执行端按它生成，恢复对账时
     * 也按它解释任务。</p>
     */
    public String getPayload(){return payload;} public void setPayload(String value){payload=value;}
    /**
     * 当前失败/提示原因（≤500 字符，面向操作者），成功时为 null。
     *
     * <p>每次状态变更都会覆盖它，所以看到的是「现在」的状态而不是历史；截断由服务层在
     * 写入前完成。</p>
     */
    public String getError(){return error;} public void setError(String value){error=value;}
    /** 创建时间（ISO-8601 字符串），列表按它倒序展示。 */
    public String getCreatedAt(){return createdAt;} public void setCreatedAt(String value){createdAt=value;}
    /**
     * 最近一次状态变更时间；pending() 按它升序排队，因此每次推进都会把该任务排到队尾，
     * 在积压时形成轮转（也顺带让持续失败的任务自然退避）。
     */
    public String getUpdatedAt(){return updatedAt;} public void setUpdatedAt(String value){updatedAt=value;}
    /**
     * 首次向执行端发出提交请求的时间；从未提交过时为 null。
     *
     * <p>这是「请求可能已经到达执行端」的持久证据：UNKNOWN 时不能重发、CANCEL 需要与远端
     * 确认、费用预留也要把它算在内，都依赖这个字段。它只在 QUEUED → SUBMITTING 那一次迁移
     * 时被写入，之后不会再被清空或覆盖。</p>
     */
    public String getSubmittedAt(){return submittedAt;} public void setSubmittedAt(String value){submittedAt=value;}
}
