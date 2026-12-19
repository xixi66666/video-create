/*
 * ============================================================================
 * 文件职责
 * ============================================================================
 * agent_run（运行意图 + 业务状态）与 agent_run_dispatch（投递账本）两张表的唯一
 * 数据访问边界。它只负责「把 SQL 映射成对象」，所有状态判断、永久/临时错误分类、
 * 加锁与事务都放在 AgentRunService 里；写在这里的注释解释的是「调用方必须怎样用」，
 * 而不是重复 SQL 字面。
 *
 * 依赖
 *   - MyBatis（@Mapper + 注解 SQL），由 mybatis-spring-boot-starter 扫描装配；
 *   - 运行在 Spring 管理的事务中（AgentRunService 通过 TransactionTemplate 调用，
 *     decide/control 的写操作要求与业务状态写入同一事务）；
 *   - 关系映射依赖 application.yml 的 mybatis.configuration.map-underscore-to-camel-case=true，
 *     所以 dispatch_attempts / dispatch_error 这两个别名必须与 AgentRunRecord 的属性名
 *     完全一致，改名会静默得到 null 而不是报错。
 *   - find/list/pending 三个方法只有一个参数，没有写 @Param，依赖 Spring Boot 父 POM
 *     默认开启的 -parameters 编译，让 MyBatis 能取到形参名 id。
 *
 * 被谁调用
 *   - 只有 AgentRunService：create（insert）、dispatch（pending/bumpDispatch/insertDispatch/
 *     noteDispatchFailure/clearDispatch/state）、list/detail（list/find）、
 *     decide/control（find/state/visibility/clearDispatchError）。
 *   - 没有任何 Controller 直接依赖它，因此查询窗口（下面提到的 200 条）是内部约定，
 *     不构成对外 API。
 *
 * 线程 / 事务 / 并发模型
 *   - 本接口不做锁，也不做「状态校验后再更新」的原子比较。state/visibility 是整行覆盖式
 *     写入，语义为「最后写入者生效」，因此调用方必须先持有 runLock 并在同一事务里
 *     「读—判—写」，否则两个调度轮次可能互相覆盖状态。
 *   - bumpDispatch 是自增操作，天然非幂等：同一请求被重放会多记一次尝试次数。调用方
 *     只在持有分段锁、且确实要发出一次 HTTP 尝试时才调用它。
 *   - dispatch 表用 run_id 主键且不设外键：投递历史要独立于运行记录存在（运行被软删后，
 *     账本仍需证明「曾经发出过请求」）。
 *   - pending() 每轮最多取 200 条，是单轮工作量的上限而不是业务上限；调度器
 *     AgentRunService#dispatch 每 2 秒跑一次，积压会分多轮消化。
 *
 * 失败与重试语义
 *   - 本层不捕获业务失败、不做重试。SQL 抛出的 DataAccessException 直接向上冒泡，
 *     由 Spring 决定事务回滚；业务重试策略完全由调用方按 BusinessException.getStatus()
 *     区分永久错误与临时错误。
 *   - dispatch 表是「可以重建」的派生数据：即使有人手工清空，运行记录仍能凭 state 恢复
 *     语义（只是丢失尝试次数与最近错误），所以这里的写操作不需要额外的幂等表。
 * ============================================================================
 */
package cn.creator.workbench.persistence;

import org.apache.ibatis.annotations.*;
import java.util.List;

/**
 * agent_run / agent_run_dispatch 的 MyBatis 映射器。
 *
 * <p>两张表的关系：agent_run 是「运行意图 + 业务状态」的权威记录，一次运行一行；
 * agent_run_dispatch 是「向本机 Python 运行时投递」的旁路账本，一次运行至多一行，
 * 在第一次真正尝试发送时惰性创建。因此所有查询都用 LEFT JOIN + COALESCE(attempts,0)，
 * 把「从未投递」和「投递 0 次」统一成同一个可判断的值。</p>
 *
 * <p>状态字符串（数据库不校验枚举，写入方负责）：PENDING_SUBMISSION、SUBMITTED、
 * ACCEPT_PENDING_SYNC、REJECT_PENDING_SYNC、CANCEL_PENDING_SYNC、ADOPTED、REJECTED、
 * CANCELLED、SUBMISSION_FAILED、ADOPTED_SYNC_FAILED、REJECTED_SYNC_FAILED、
 * CANCEL_SYNC_FAILED。其中四个 *_PENDING_SYNC 与 PENDING_SUBMISSION 是「意图已落库、
 * 尚未与远端确认」的 outbox 状态，也是 pending() 的选取条件。</p>
 */
@Mapper
public interface AgentRunMapper {
    /**
     * 按 ID 读取一次运行（含投递账本字段）。
     *
     * <p>这是唯一用于「写决策前重新读取」的方法：调度器拿到 pending() 的快照之后必须
     * 在锁内再调一次本方法，因为快照可能已经过期（例如用户刚好点了取消）。</p>
     *
     * @param id 运行 ID，必须已被调用方按 run_ 前缀与字符集校验；本方法不做校验，
     *           传任意字符串都只是查不到
     * @return 运行记录；不存在时返回 {@code null}（调用方 AgentRunService#require
     *         负责把它转成 404 BusinessException）
     */
    @Select("SELECT r.*,COALESCE(d.attempts,0) AS dispatch_attempts,d.last_error AS dispatch_error FROM agent_run r LEFT JOIN agent_run_dispatch d ON d.run_id=r.id WHERE r.id=#{id}")
    AgentRunRecord find(String id);
    /**
     * 列出最近 200 条运行（按创建时间倒序），供运行列表页展示。
     *
     * <p>200 是展示窗口，不是审计窗口：更早的运行仍然存在于表中，只是不会出现在列表里。
     * 因此不能用本方法做「待处理任务扫描」——那正是 pending() 存在的原因。</p>
     *
     * @return 运行摘要记录，按 createdAt 字典序倒序；createdAt 是 ISO-8601 字符串，
     *         只有全部写成同一时区（UTC）与同一格式时，字符串排序才等于时间排序
     */
    @Select("SELECT r.*,COALESCE(d.attempts,0) AS dispatch_attempts,d.last_error AS dispatch_error FROM agent_run r LEFT JOIN agent_run_dispatch d ON d.run_id=r.id ORDER BY r.created_at DESC LIMIT 200")
    List<AgentRunRecord> list();
    // 不能复用展示用的最近 200 条：更早的待投递任务也必须得到处理。
    /**
     * 选取本轮需要投递/同步的运行（outbox 扫描）。
     *
     * <p>排序键是 {@code COALESCE(d.updated_at, r.created_at)}，配合升序构成一种朴素的
     * 退避：每次投递失败都会刷新 updated_at，把该运行推到队尾，避免每 2 秒反复撞同一面墙；
     * 从未投递过的运行则以创建时间参与排序，保证先来先处理。第二排序键 r.id 保证同一
     * 时间戳下的顺序稳定，便于复现问题。</p>
     *
     * <p>不返回已进入终态（SUBMITTED/ADOPTED/REJECTED/CANCELLED/*_FAILED）的记录：
     * 那些状态的下一步动作必须由操作者触发 RETRY 才会重新进入集合。</p>
     *
     * @return 至多 200 条待处理运行；剩余积压留到下一轮（每 2 秒一次）
     */
    @Select("SELECT r.*,COALESCE(d.attempts,0) AS dispatch_attempts,d.last_error AS dispatch_error FROM agent_run r LEFT JOIN agent_run_dispatch d ON d.run_id=r.id WHERE r.state IN ('PENDING_SUBMISSION','ACCEPT_PENDING_SYNC','REJECT_PENDING_SYNC','CANCEL_PENDING_SYNC') ORDER BY COALESCE(d.updated_at,r.created_at),r.id LIMIT 200")
    List<AgentRunRecord> pending();
    /**
     * 插入一条新的运行记录。
     *
     * <p>只写创建时已知的列；deleted_at 留空，投递账本另行惰性创建。插入本身不做
     * 「同 ID 已存在」检查，重复插入会由主键冲突抛异常——幂等判断在
     * AgentRunService#createInTransaction 里，靠先 find 再比较请求特征完成。</p>
     *
     * @param record 必须已填好 id、projectId、nodeId、payload、inputFingerprint、
     *               state、createdAt；payload 是完整 JSON 快照，可能达到数百 KB
     */
    @Insert("INSERT INTO agent_run(id,project_id,node_id,payload,input_fingerprint,state,created_at) VALUES(#{id},#{projectId},#{nodeId},#{payload},#{inputFingerprint},#{state},#{createdAt})")
    void insert(AgentRunRecord record);
    /** 覆盖式更新业务状态；不做状态合法性校验，也不返回影响行数。 */
    @Update("UPDATE agent_run SET state=#{state} WHERE id=#{id}") void state(@Param("id") String id,@Param("state") String state);
    /**
     * 软删除/恢复：写入 deleted_at（null 表示恢复可见），运行行本身永不物理删除。
     *
     * <p>保留行是为了让远端运行、事件、计费线索仍可被审计；因此 id 会在软删期间
     * 继续占用，同一 ID 不能重新创建。</p>
     *
     * @param at 删除时间（ISO-8601）；传 {@code null} 即恢复可见
     */
    @Update("UPDATE agent_run SET deleted_at=#{at} WHERE id=#{id}") void visibility(@Param("id") String id,@Param("at") String at);
    /**
     * 投递尝试 +1，并记录本次的真实原因，返回影响行数。
     *
     * <p>返回值是判断「账本行是否已存在」的唯一手段：返回 0 说明该运行从未真正投递过，
     * 调用方随即调用 {@link #insertDispatch} 建行（其 attempts 初值为 1，与这次自增
     * 语义对齐）。因为这是自增，重放会多计数，调用方必须保证同一时刻只有一个线程在投递。</p>
     *
     * @param error 本次失败或「结果尚未确认」的原因，调用方负责截断到 500 字符
     * @param at    更新时间（ISO-8601），同时驱动 pending() 的退避排序
     * @return 1 表示账本行已存在并已自增；0 表示尚无账本行
     */
    @Update("UPDATE agent_run_dispatch SET attempts=attempts+1,last_error=#{error},updated_at=#{at} WHERE run_id=#{runId}")
    int bumpDispatch(@Param("runId") String runId,@Param("error") String error,@Param("at") String at);
    /**
     * 只记录最近一次失败原因，不计尝试次数。
     *
     * <p>用于 PENDING_SUBMISSION：发送前已经 bump 过一次（证明「可能已到达服务端」），
     * 失败时若再 bump 会把一次发送记成两次，导致取消判断误以为投递过两次。</p>
     */
    @Update("UPDATE agent_run_dispatch SET last_error=#{error},updated_at=#{at} WHERE run_id=#{runId}")
    void noteDispatchFailure(@Param("runId") String runId,@Param("error") String error,@Param("at") String at);
    /**
     * 清除错误但保留尝试次数。
     *
     * <p>SUBMISSION_FAILED 重试时使用：attempts 必须保持非零，否则后续 CANCEL 会误判
     * 「从未投递」而跳过与远端确认；过期的错误原因则要清掉，避免界面显示旧问题。</p>
     */
    @Update("UPDATE agent_run_dispatch SET last_error=NULL,updated_at=#{at} WHERE run_id=#{runId}")
    void clearDispatchError(@Param("runId") String runId,@Param("at") String at);
    /**
     * 为一次运行创建投递账本行，attempts 从 1 开始。
     *
     * <p>只在「已经决定发出一次请求」时调用（发送前），因此初值 1 表示`已经尝试过一次`；
     * 调用方先用 bumpDispatch 判定不存在，再落到这里，二者不会同时成功。</p>
     */
    @Insert("INSERT INTO agent_run_dispatch(run_id,attempts,last_error,updated_at) VALUES(#{runId},1,#{error},#{at})")
    void insertDispatch(@Param("runId") String runId,@Param("error") String error,@Param("at") String at);
    @Select("SELECT r.*,COALESCE(d.attempts,0) AS dispatch_attempts,d.last_error AS dispatch_error FROM agent_run r LEFT JOIN agent_run_dispatch d ON d.run_id=r.id WHERE r.project_id=#{projectId} ORDER BY r.created_at DESC,r.id DESC")
    List<AgentRunRecord> byProject(String projectId);
    @Select("SELECT COUNT(*) FROM agent_run WHERE project_id=#{projectId} AND SUBSTRING(id,1,9)='run_auto_'")
    int countAutoRuns(String projectId);
    @Select("SELECT COUNT(*) FROM workspace_document WHERE id='local' AND payload LIKE '%\"expertAutomation\"%' AND payload LIKE '%\"mode\":\"SMART\"%' AND payload LIKE '%\"paused\":false%'")
    int smartAutomationMarkers();
    /**
     * 清空账本（attempts 归零、错误清空）。
     *
     * <p>成功投递、取消已确认、采纳/拒绝已同步之后调用，表示「这一轮同步已经结束」，
     * 下次 pending() 扫描不会再把旧的失败原因显示成当前问题。历史尝试次数因此不保留；
     * 需要审计时应看运行事件而不是这张表。</p>
     */
    @Update("UPDATE agent_run_dispatch SET attempts=0,last_error=NULL,updated_at=#{at} WHERE run_id=#{runId}")
    void clearDispatch(@Param("runId") String runId,@Param("at") String at);
}
