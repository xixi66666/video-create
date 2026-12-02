/*
 * ============================================================================
 * 文件职责
 * ============================================================================
 * visual_generation_job 表的唯一访问边界：远端媒体执行端（creator-media-v1 协议）的
 * 「画面抽卡」任务。每行是一次异步生成任务的持久意图 + 独立执行状态，与作品工作区解耦：
 * 作品文档只记录候选结果，任务本身由这张表推进，因此进程重启不会丢任务。
 *
 * 依赖
 *   - MyBatis 注解 SQL；map-underscore-to-camel-case=true（project_id → projectId、
 *     need_id → needId、batch_id → batchId、submitted_at → submittedAt）。
 *   - 由 VisualGenerationService 从 Spring 事务（TransactionTemplate）中调用，本接口不
 *     自己开启事务。
 *   - find/list 是单参数方法且未写 @Param，依赖 Spring Boot 父 POM 默认的 -parameters 编译。
 *
 * 被谁调用
 *   - 只有 VisualGenerationService：create（insert）、dispatch（pending）、process（state）、
 *     control（state）、detail/list（find/list）。没有 Controller 直接访问。
 *
 * 线程 / 事务 / 并发模型
 *   - dispatch 是每 2.5 秒一次的 @Scheduled 定时任务，用 AtomicBoolean 防止重入；
 *     但用户操作（取消/恢复）与后台线程仍可能并发，所以状态写入必须是
 *     带 expected 的条件更新（见 {@link #state}），成功返回 1、竞争失败返回 0。
 *   - 单进程单调度器假设：没有租约表。docs/26 明确「一套任务库只运行一个调度实例」，
 *     多副本会重复提交同一任务。
 *   - pending() 用 ORDER BY updated_at + LIMIT 50 控制单轮工作量：每处理一次都会刷新
 *     updated_at，把该任务排到队尾，从而在积压时形成轮转，不会让前 50 条饿死后面的任务。
 *
 * 失败与重试语义
 *   - 本层不判断可重试性。提交结果未知时由服务层把状态写成 UNKNOWN，之后每轮只查询原任务
 *     （不重新提交）；人工 RECOVER 会把它改回 SUBMITTED 继续查询/回收，仍然不会再生成一次。
 *   - 条件更新返回 0 是正常结果（状态已被别人改走），不是异常；服务层据此静默结束本轮。
 *   - error 列宽 500，写入方负责截断；它只是诊断信息，不参与状态判断。
 * ============================================================================
 */
package cn.creator.workbench.persistence;

import org.apache.ibatis.annotations.*;
import java.util.List;

/**
 * visual_generation_job 的 MyBatis 映射器。
 *
 * <p>状态取值：QUEUED（已登记待提交）→ SUBMITTING（正在提交，结果未定）→
 * SUBMITTED（执行端已受理）→ RUNNING（执行中）→ SUCCEEDED / FAILED / CANCELLED；
 * 旁路还有 UNKNOWN（提交或查询中断，受理情况未知）、CANCEL_REQUESTED（已请求取消、
 * 等待执行端确认）、COLLECTION_FAILED（生成成功但文件回收失败，需人工恢复）。</p>
 */
@Mapper
public interface VisualJobMapper {
    /**
     * 按 ID 读取任务；不存在返回 {@code null}（服务层转 404）。
     *
     * @param id 任务 ID，形如 {@code draw_..._<序号>}，正则校验在服务层完成
     */
    @Select("SELECT * FROM visual_generation_job WHERE id=#{id}") VisualJobRecord find(String id);
    /**
     * 列出某作品的全部任务（按创建时间倒序，无分页）。
     *
     * <p>注意这是本映射器最重的查询：create() 会用它统计批次已预留的费用、判断作品是否
     * 达到 4000 条上限，接口层再用 stream().limit(200) 截断展示。任务量增长后应改为
     * SQL 聚合，而不是继续全量拉取。</p>
     *
     * @param projectId 作品 ID；传 null 会返回空列表而不是全部任务（SQL 用 = 比较）
     */
    @Select("SELECT * FROM visual_generation_job WHERE project_id=#{projectId} ORDER BY created_at DESC") List<VisualJobRecord> list(String projectId);
    /**
     * 选取本轮需要推进的任务，是唯一的后台扫描入口。
     *
     * <p>七个状态被纳入的理由各不相同：QUEUED 待提交；SUBMITTING 结果未知需对账；
     * SUBMITTED/RUNNING 轮询执行端；UNKNOWN 只能继续查询原任务（绝不重发）；
     * CANCEL_REQUESTED 需反复通知执行端取消，直到确认；COLLECTION_FAILED 虽然不会再生成，
     * 但要让轮询持续携带它的错误原因，避免状态扫描把它遗忘（真正恢复由人工 RECOVER 触发）。</p>
     *
     * <p>排序为 updated_at 升序：最久未被处理的任务优先，刚失败过的任务因 updated_at
     * 被刷新而排到队尾，形成自然的退避与轮转公平。</p>
     *
     * @return 至多 50 条；积压留到 2.5 秒后的下一轮
     */
    @Select("SELECT * FROM visual_generation_job WHERE state IN ('QUEUED','SUBMITTING','SUBMITTED','RUNNING','UNKNOWN','CANCEL_REQUESTED','COLLECTION_FAILED') ORDER BY updated_at LIMIT 50") List<VisualJobRecord> pending();
    /**
     * 插入一条任务；不做幂等检查，重复 ID 由主键冲突报错。
     *
     * <p>幂等由服务层完成：一次抽取会生成 N 条行（id 后缀 _0.._N-1），重放时先 find
     * id+"_0" 并比对请求签名，一致就返回已存在的记录，不一致则 409。</p>
     *
     * @param record 必须填好 id、projectId、needId、batchId、state、payload、error（可为 null）、
     *               createdAt、updatedAt；submittedAt 由 {@link #state} 在首次提交时补写
     * @return 影响行数，正常为 1；调用方通常不检查，插入失败会以异常形式冒泡
     */
    @Insert("INSERT INTO visual_generation_job(id,project_id,need_id,batch_id,state,payload,error,created_at,updated_at) VALUES(#{id},#{projectId},#{needId},#{batchId},#{state},#{payload},#{error},#{createdAt},#{updatedAt})") int insert(VisualJobRecord record);
    /**
     * 带前置状态的条件更新（乐观锁），同时补写首次提交时间。
     *
     * <p>三点约定：</p>
     * <ul>
     *   <li>{@code WHERE id=#{id} AND state=#{expected}}：只有状态仍等于调用方上次读到的值
     *       才会生效，避免后台线程与用户取消互相覆盖；</li>
     *   <li>{@code submitted_at} 只在 QUEUED → SUBMITTING 这一次迁移时写入（CASE 判断的是
     *       行的原 state），它是「是否真的向执行端发出过请求」的持久证据：后续费用预留、
     *       取消判断（{@code getSubmittedAt()==null}）都依赖它，绝不能被普通状态变更覆盖；</li>
     *   <li>error 每次都会被写入（成功时为 null），因此它描述的是当前失败原因，不是历史。</li>
     * </ul>
     *
     * @param expected 调用方读到的当前状态；与数据库不一致时不更新
     * @param state    目标状态，必须是类注释中的已知取值
     * @param error    当前错误原因（由服务层截断到 500 字符）；成功时传 null
     * @param at       本次变更时间（ISO-8601），同时驱动 pending() 的轮转公平
     * @return 1 表示更新成功；0 表示状态已变化或记录不存在，调用方应放弃本轮而不是重试
     */
    @Update("UPDATE visual_generation_job SET submitted_at=CASE WHEN state='QUEUED' AND #{state}='SUBMITTING' THEN #{at} ELSE submitted_at END,state=#{state},error=#{error},updated_at=#{at} WHERE id=#{id} AND state=#{expected}") int state(@Param("id")String id,@Param("expected")String expected,@Param("state")String state,@Param("error")String error,@Param("at")String at);
}
