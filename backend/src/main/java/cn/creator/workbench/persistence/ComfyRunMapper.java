/*
 * ============================================================================
 * 文件职责
 * ============================================================================
 * comfy_run 表的唯一访问边界：本机 ComfyUI 生成任务的持久记录与状态迁移。表里的每一
 * 行代表「一次已经登记、可能已经提交给 ComfyUI」的本机生成任务，而不是一次 HTTP 调用。
 * 因为请求一旦发出，ComfyUI 可能已经开工、可能已经在写磁盘，本地无法撤销，所以这里
 * 的所有状态迁移都写成带前一状态条件的 UPDATE（乐观并发），返回值即「是否抢到」。
 *
 * 依赖
 *   - MyBatis 注解 SQL；map-underscore-to-camel-case=true（prompt_id → promptId、
 *     input_fingerprint → inputFingerprint、file_ref → fileRef、byte_size → byteSize）。
 *   - 调用方 ComfyRunService 通过 TransactionTemplate 把「素材落库 + result 更新」放在
 *     同一事务里；本接口自身不开启也不提交事务。
 *   - find/insert/transition 等方法有的是单参数、未写 @Param，依赖 Spring Boot 父 POM
 *     默认的 -parameters 编译。
 *
 * 被谁调用
 *   - 只有 ComfyRunService（以及它的 @PostConstruct recover、@Scheduled poll）：
 *     create → insert；轮询提交前 → transition(QUEUED→SUBMITTING)；提交结果不确定时
 *     → transition(SUBMITTING→UNKNOWN)；对账 → transition(RUNNING/UNKNOWN→...)、
 *     claimCollect、result；采纳 → adopt。没有 Controller 直接使用。
 *
 * 线程 / 事务 / 并发模型
 *   - poll() 是 synchronized 的定时任务（默认 3 秒），但「本轮扫描到下一轮之间」仍可能
 *     有用户操作插入，所以状态迁移靠 WHERE state=#{previous} 保证最多一个执行者。
 *   - 本机单实例假设：没有租约表，也没有分布式锁；同一套数据库只应有工作台进程在跑。
 *   - active() 不带 LIMIT、也没有 state 索引（schema 只为 agent_run 建了 ix_run_state），
 *     是刻意以「小数据量 + 正确性优先」换取的简单实现；任务量增长后应先加索引再谈优化。
 *
 * 失败与重试语义（UNKNOWN 是核心）
 *   - 提交超时、连接中断或进程重启时，无法判断 ComfyUI 是否已受理，此时只能写 UNKNOWN，
 *     并继续用同一个 promptId 查询 /history 与 /queue 对账；**绝不重新提交**，否则可能
 *     生成两份、占用双倍显存与时间。
 *   - 迁移函数返回 0 表示「条件不成立或已被别人改走」，不是异常：调用方应当安静放弃
 *     本轮，等下一次轮询。只有 result 返回 0 会被调用方升级为 IllegalStateException，
 *     用来回滚同事务里已经写入的素材文件。
 *   - 所有 message 都是给操作者看的中文短句，列宽 VARCHAR(1000)；写入方需自行截断，
 *     不要把堆栈或内部地址写进去。
 * ============================================================================
 */
package cn.creator.workbench.persistence;

import java.util.List;
import org.apache.ibatis.annotations.*;

/**
 * comfy_run 的 MyBatis 映射器（状态机 + 乐观并发控制）。
 *
 * <p>状态迁移的合法路径：QUEUED → SUBMITTING → RUNNING → COLLECTING → SUCCEEDED；
 * 任何「已发出请求」的状态都可以落到 UNKNOWN，再凭同一个 prompt_id 恢复为 RUNNING
 * 或 FAILED；SUBMITTING 失败可落到 FAILED。数据库不校验这些取值，写入方必须只使用
 * 本注释列出的字符串，否则 active() 会选不中该行，任务就永远停在那里。</p>
 */
@Mapper
public interface ComfyRunMapper {
    /**
     * 按 ID 读取任务；不存在返回 {@code null}（由 ComfyRunService#require 转成 404）。
     *
     * @param id 任务 ID（comfy_ 前缀），正则校验在服务层完成
     */
    @Select("SELECT * FROM comfy_run WHERE id=#{id}") ComfyRunRecord find(String id);
    /** 全库最近 200 条任务，供无作品过滤的列表页使用；200 是展示窗口，不是对账范围。 */
    @Select("SELECT * FROM comfy_run ORDER BY created_at DESC LIMIT 200") List<ComfyRunRecord> list();
    /**
     * 某作品最近 200 条任务。作品删除后记录仍保留，用于追溯「这个分镜的候选从哪来」。
     *
     * @param projectId 作品 ID；调用方需保证非空，传 null 只会查不到
     */
    @Select("SELECT * FROM comfy_run WHERE project_id=#{projectId} ORDER BY created_at DESC LIMIT 200") List<ComfyRunRecord> byProject(String projectId);
    /**
     * 选出所有「还需要推进」的任务，是轮询与启动恢复的唯一入口。
     *
     * <p>包含 UNKNOWN 与 COLLECTING 是刻意的：它们都表示本地尚未掌握最终结果，
     * 必须继续对账或重试文件回收，而不是当作失败丢掉。不含 FAILED/SUCCEEDED，
     * 终态任务只能通过重新创建（新 ID）再次生成。</p>
     *
     * <p>按 created_at 升序（创建时间为 ISO-8601 字符串），保证先提交的先推进；
     * 这里不做 LIMIT，因为本机任务量级很小，且漏掉任何一条都会让任务停滞。</p>
     */
    @Select("SELECT * FROM comfy_run WHERE state IN ('QUEUED','SUBMITTING','RUNNING','UNKNOWN','COLLECTING') ORDER BY created_at") List<ComfyRunRecord> active();
    /**
     * 插入新任务，此时只有前九个字段有值（message/fileRef/sha256/byteSize/adopted 留给
     * 后续状态更新，adopted 列默认 FALSE）。
     *
     * <p>insert 不做幂等检查：同 ID 重复插入由主键冲突报错。幂等判断在
     * ComfyRunService#createInTransaction 里通过 find + 请求特征比较完成。</p>
     */
    @Insert("INSERT INTO comfy_run(id,project_id,node_id,template_id,prompt_id,payload,input_fingerprint,state,created_at) VALUES(#{id},#{projectId},#{nodeId},#{templateId},#{promptId},#{payload},#{inputFingerprint},#{state},#{createdAt})") void insert(ComfyRunRecord r);
    /**
     * 带前置状态的条件迁移，同时写一条面向操作者的说明。
     *
     * @param previous 期望的当前状态；与数据库不一致时不会更新，返回 0 表示本轮放弃
     * @param next     目标状态，必须是类注释里列出的已知取值
     * @param message  追加到 comfy_run.message 的中文原因（建议 ≤200 字，列宽 1000）
     * @return 1 表示抢到这次迁移；0 表示状态已被别人改走或行不存在——这不是异常，
     *         调用方应静默结束本轮，让下一轮轮询重新判断
     */
    @Update("UPDATE comfy_run SET state=#{next},message=#{message} WHERE id=#{id} AND state=#{previous}") int transition(@Param("id") String id,@Param("previous") String previous,@Param("next") String next,@Param("message") String message);
    /**
     * 抢占「回收候选素材」这一步：把任务从当前状态推到 COLLECTING，并预写目标文件引用。
     *
     * <p>两个设计点：</p>
     * <ul>
     *   <li>用条件更新抢占，保证即使两轮对账同时发现任务完成，也只有一个线程去下载文件；</li>
     *   <li>file_ref 先于下载写入。这样即使进程在下载途中崩溃，重启后也能看出「这个任务
     *       本该落到哪个文件 ID」，重试回收时复用同一标识，不会产生重复素材。</li>
     * </ul>
     *
     * @param previous 抢占前的状态（通常是 RUNNING 或 UNKNOWN）
     * @param fileRef  形如 /api/v1/files/{uuid}，uuid 由任务 ID 派生，天然稳定
     * @return 1 表示抢到回收权；0 表示别人正在收集或状态已变，调用方应直接返回
     */
    @Update("UPDATE comfy_run SET state='COLLECTING',file_ref=#{fileRef},message='正在回收候选素材' WHERE id=#{id} AND state=#{previous}") int claimCollect(@Param("id") String id,@Param("previous") String previous,@Param("fileRef") String fileRef);
    /**
     * 写入最终结果：只有处于 COLLECTING 时才能成功。
     *
     * <p>要求 state='COLLECTING' 是第二次乐观校验——万一在下载期间任务被人工处理过，
     * 这里会返回 0 而不是覆盖别人的状态。返回 0 时调用方抛 IllegalStateException 让整个
     * 事务回滚，从而连带撤销同一事务里刚落库的素材文件，避免出现「素材存在但任务未完成」。</p>
     *
     * @param fileRef 素材访问路径；与 claimCollect 写入的值相同
     * @param sha256  下载内容摘要，前端与采用流程用它校验原件未被替换
     * @param size    字节数，与 sha256 一起构成完整性双条件
     * @param message 收尾说明（含时长不足、分镜归属已变更等提示）
     * @return 1 表示成功进入 SUCCEEDED；0 表示状态冲突，调用方应回滚
     */
    @Update("UPDATE comfy_run SET state='SUCCEEDED',file_ref=#{fileRef},sha256=#{sha256},byte_size=#{size},message=#{message} WHERE id=#{id} AND state='COLLECTING'") int result(@Param("id") String id,@Param("fileRef") String fileRef,@Param("sha256") String sha256,@Param("size") long size,@Param("message") String message);
    /**
     * 一次性采纳闸门：只有 SUCCEEDED 且尚未采纳时才置 adopted=TRUE。
     *
     * <p>这是防重复采纳的最后一道锁：用户双击、前端重放或两个窗口同时点「采用」时，
     * 只有第一个请求能把候选写进作品素材库，其余请求拿到 0 并收到 409，
     * 避免同一文件被登记成两个素材。</p>
     *
     * @return 1 表示本次采纳成功；0 表示已采纳或任务尚未成功
     */
    @Update("UPDATE comfy_run SET adopted=TRUE WHERE id=#{id} AND adopted=FALSE AND state='SUCCEEDED'") int adopt(String id);
}
