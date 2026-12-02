/*
 * ============================================================================
 * 文件职责
 * ============================================================================
 * 参考视频分析（N12 前置的参考片拆解）的持久层：creator_reference_run 存任务与结论，
 * creator_reference_artifact 存报告文件（report.html / breakdown.json / 报告内引用的图片、
 * 视频片段、音频）。分析本身在本机以子进程执行（rea-video），本类只负责「结果落到远端
 * MySQL 并且只在真正落库成功后才标记 SUCCEEDED」。
 *
 * 依赖
 *   - JdbcTemplate（Spring JDBC），直接写 SQL 而不用 MyBatis：这里的字段是整块 JSON 与
 *     LONGBLOB，用不上对象映射。
 *   - 事务依赖 Spring 的 @Transactional 代理，因此**必须**通过注入的 bean 调用（当前由
 *     ReferenceVideoService 注入），类内自调用不会开启事务。
 *   - 关闭依赖：异常类型 BusinessException（service 包）用于 404/409 语义。
 *
 * 被谁调用
 *   - 只有 ReferenceVideoService：start → create；list 页面 → list；select/报告下载前 →
 *     metadata / evidence / artifact；分析成功 → complete；分析失败 → fail。
 *   - HTTP 入口是 api/ReferenceVideoController，它经服务层间接使用本类，不直接访问。
 *
 * 线程 / 事务 / 并发模型
 *   - 写入来自单线程 worker（Executors.newSingleThreadExecutor），读取来自请求线程；
 *     JdbcTemplate 本身线程安全，多读单写不冲突。
 *   - 状态迁移只有一条有效路径：RUNNING → SUCCEEDED（complete）或 RUNNING → FAILED（fail）。
 *     两者都用 {@code WHERE id=? AND state='RUNNING'} 做条件更新，后到者影响 0 行，
 *     因此「迟到的失败」不会覆盖已成功的报告，反之亦然。
 *   - complete 是一个事务：先插报告分片，再改状态；任何一步失败都整体回滚，不会出现
 *     「状态成功但报告缺文件」的半成品。
 *
 * 失败与重试语义
 *   - 不自动重试。分析是重量级本机任务，重试由用户在界面重新发起（新的 ref_ ID）。
 *   - complete 用 IOException 表达「体积超限 / 状态已变」，因此显式声明
 *     rollbackFor=IOException.class——checked 异常默认不回滚，会导致分片残留。
 *   - 读取失败统一转成 BusinessException：记录不存在 404、报告未生成 409、文件缺失 404，
 *     让前端能区分「等一会」和「换一条记录」。
 *   - 体积上限是硬边界：单个报告文件 50MB、整份报告总量 250MB；超限直接失败而不是截断，
 *     因为截断的报告会误导后续 AI 分析。
 * ============================================================================
 */
package cn.creator.workbench.persistence;

import cn.creator.workbench.service.BusinessException;
import com.google.gson.JsonObject;
import com.google.gson.JsonParser;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Repository;
import org.springframework.transaction.annotation.Transactional;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import java.util.Map;

/**
 * 参考视频分析记录的 JDBC 存储。
 *
 * <p>两条不变量：</p>
 * <ol>
 *   <li>metadata 是权威的展示数据（fileName、createdAt、state、message、shotCount 等），
 *       每次状态变化都会整块覆盖写入；</li>
 *   <li>只有在所有报告文件都成功入库、且状态条件更新命中之后，记录才会变成 SUCCEEDED；
 *       在此之前任何读取证据/报告的请求都应被拒绝。</li>
 * </ol>
 */
@Repository
public class ReferenceVideoStore {
    /** 单个报告分片（含图片、视频片段）上限 50MB，与素材上传上限保持一致。 */
    private static final long MAX_ARTIFACT = 50L * 1024 * 1024;
    /** 整份报告（所有分片之和）上限 250MB；超过则整份分析失败，不做截断。 */
    private static final long MAX_REPORT = 250L * 1024 * 1024;
    private final JdbcTemplate jdbc;

    /**
     * @param jdbc 由 Spring 注入的数据源模板；本类不持有 DataSource，也不管理连接生命周期
     */
    public ReferenceVideoStore(JdbcTemplate jdbc) {
        this.jdbc = jdbc;
    }

    /**
     * 创建一条分析记录，状态固定为 RUNNING。
     *
     * <p>先落库再启动子进程：这样即使进程立刻崩溃，用户仍能在列表里看到一条 RUNNING
     * 记录（并在超时后被显示为失败），而不是「点了没反应」。</p>
     *
     * @param run 至少包含 id（ref_ 前缀）、projectId、createdAt；整个对象以 JSON 存入
     *            metadata，后续展示字段（fileName、shotCount 等）都从这里读取
     * @throws org.springframework.dao.DataAccessException 主键冲突或数据库不可用时抛出，
     *         调用方会清理临时目录后原样上抛
     */
    public void create(JsonObject run) {
        jdbc.update("INSERT INTO creator_reference_run(id,project_id,created_at,state,metadata) VALUES(?,?,?,?,?)",
                id(run), run.get("projectId").getAsString(), run.get("createdAt").getAsString(), "RUNNING", run.toString());
    }

    /**
     * 列出某作品最近 20 条分析记录（按创建时间倒序），只取 metadata 列。
     *
     * <p>不取 evidence 是刻意的：结论可能很大，列表页只需要状态与摘要。返回的是新建的
     * JsonObject，调用方可以安全改写（例如把超时的 RUNNING 在展示层改写成 FAILED）。</p>
     *
     * @param projectId 作品 ID；由服务层先校验作品存在
     * @return 最近 20 条 metadata；没有记录时为空列表（不抛异常）
     */
    public List<JsonObject> list(String projectId) {
        return jdbc.query("SELECT metadata FROM creator_reference_run WHERE project_id=? ORDER BY created_at DESC LIMIT 20",
                (rs, index) -> parse(rs.getString(1)), projectId);
    }

    /**
     * 读取一条记录的 metadata（含 state）。
     *
     * @param id 分析记录 ID，形如 ref_&lt;uuid&gt;；调用方负责先做正则校验
     * @return metadata 的独立副本
     * @throws BusinessException 404：记录不存在（或已被清理）
     */
    public JsonObject metadata(String id) {
        return jdbc.query("SELECT metadata FROM creator_reference_run WHERE id=?",
                (rs, index) -> parse(rs.getString(1)), id).stream().findFirst()
                .orElseThrow(() -> new BusinessException(404, "分析记录不存在。"));
    }

    /**
     * 读取分析结论（evidence），供「选用此参考」写进作品工作区。
     *
     * <p>SQL 里带 {@code state='SUCCEEDED'} 是第二道保险：即使 metadata 已被缓存成成功态，
     * 只有真正完成落库的记录才能提供结论。</p>
     *
     * @param id 分析记录 ID
     * @return evidence JSON
     * @throws BusinessException 404：记录不存在；409：记录仍在运行或已失败，报告尚未生成
     */
    public JsonObject evidence(String id) {
        return jdbc.query("SELECT evidence FROM creator_reference_run WHERE id=? AND state='SUCCEEDED'",
                (rs, index) -> parse(rs.getString(1)), id).stream().findFirst()
                .orElseThrow(() -> new BusinessException(409, "报告还未生成。"));
    }

    /**
     * 读取报告分片（report.html / breakdown.json / 报告引用的媒体文件）。
     *
     * <p>本方法<b>不做</b>文件名白名单或路径穿越检查：报告 HTML 里的相对路径由
     * ReferenceVideoService#reportFile 负责限定（只允许固定文件名与已知媒体扩展名），
     * 改动调用链时必须保留那层校验，否则会变成任意分片读取。</p>
     *
     * @param id   分析记录 ID
     * @param name 分片路径（相对报告目录，作为 artifact_path 主键的一部分）
     * @return 文件字节；调用方直接作为 HTTP 响应体输出
     * @throws BusinessException 404：该记录没有这个分片
     */
    public byte[] artifact(String id, String name) {
        return jdbc.query("SELECT content FROM creator_reference_artifact WHERE run_id=? AND artifact_path=?",
                (rs, index) -> rs.getBytes(1), id, name).stream().findFirst()
                .orElseThrow(() -> new BusinessException(404, "报告文件不存在。"));
    }

    /**
     * 原子地完成一次分析：写入全部报告分片，然后把记录从 RUNNING 迁到 SUCCEEDED。
     *
     * <p>执行顺序与失败语义：</p>
     * <ol>
     *   <li>逐个统计并校验体积，任一超限立即抛 IOException，此时尚未写入任何分片；</li>
     *   <li>逐个 INSERT 分片（LONGBLOB）；</li>
     *   <li>条件更新状态（WHERE state='RUNNING'）。影响 0 行说明状态已被改动
     *       （例如超时监控已把它标成失败），抛 IOException 触发整体回滚，
     *       避免留下「状态不是成功、却有孤立分片」的数据。</li>
     * </ol>
     *
     * <p>因为抛出的是 checked 的 IOException，所以必须显式声明 rollbackFor，
     * 否则 Spring 默认只在 RuntimeException 时回滚。</p>
     *
     * @param run       已更新为 SUCCEEDED 的 metadata（含 shotCount、durationSeconds 等摘要）
     * @param evidence  结论 JSON，写入 evidence 列
     * @param artifacts 分片路径 → 磁盘文件；键即 artifact_path，必须已由调用方限定在报告目录内
     * @throws IOException 体积超限、文件不可读，或状态已被其他写入者改变（用于触发回滚）
     * @throws org.springframework.dao.DataAccessException 数据库写入失败（同样触发回滚）
     */
    @Transactional(rollbackFor = IOException.class)
    public void complete(JsonObject run, JsonObject evidence, Map<String, Path> artifacts) throws IOException {
        long total = 0;
        for (var artifact : artifacts.entrySet()) {
            long size = Files.size(artifact.getValue());
            total += size;
            if (size > MAX_ARTIFACT || total > MAX_REPORT) throw new IOException("报告超过存储上限");
            jdbc.update("INSERT INTO creator_reference_artifact(run_id,artifact_path,content) VALUES(?,?,?)",
                    id(run), artifact.getKey(), Files.readAllBytes(artifact.getValue()));
        }
        if (update(run, "SUCCEEDED", evidence.toString()) != 1) throw new IOException("分析记录状态已变化");
    }

    /**
     * 标记分析失败（带原因），不写 evidence。
     *
     * <p>同样受 {@code state='RUNNING'} 条件保护：如果分析其实已经成功落库，迟到的失败
     * 不会把报告覆盖掉——这种情况下影响 0 行，静默丢弃即可。</p>
     *
     * @param run metadata，调用方需已写入 state=FAILED 与面向用户的 message
     */
    public void fail(JsonObject run) {
        update(run, "FAILED", null);
    }

    /**
     * 一次性状态迁移：只允许从 RUNNING 出发。
     *
     * @param state    目标状态（SUCCEEDED / FAILED）
     * @param evidence 成功时的结论 JSON；失败传 null（列允许为空）
     * @return 影响行数；0 表示记录不在 RUNNING，调用方据此判断「已被别人处理」
     */
    private int update(JsonObject run, String state, String evidence) {
        return jdbc.update("UPDATE creator_reference_run SET state=?,metadata=?,evidence=? WHERE id=? AND state='RUNNING'",
                state, run.toString(), evidence, id(run));
    }

    /**
     * 从 metadata 中取主键。
     *
     * @throws NullPointerException 调用方传入的对象缺少 id（属于编程错误，不做兜底）
     */
    private static String id(JsonObject run) {
        return run.get("id").getAsString();
    }

    /**
     * 把数据库里的 JSON 文本解析成新对象。
     *
     * <p>坏数据（手工改库、迁移截断）会抛 JsonSyntaxException，由 api/ApiExceptionHandler
     * 归到「请求格式无效」的 400；这里不做容错解析，避免把损坏的记录伪装成空对象。</p>
     */
    private static JsonObject parse(String json) {
        return JsonParser.parseString(json).getAsJsonObject();
    }
}
