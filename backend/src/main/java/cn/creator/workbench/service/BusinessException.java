/*
 * ============================================================================
 * 文件职责
 * ============================================================================
 * 定义工作台唯一的「业务异常」类型，把业务上可预期的失败与 HTTP 语义绑定在一起。
 * 服务层因此只需要回答「为什么失败、该让操作者做什么」，不需要 import 任何
 * Servlet / Spring Web 类型；由 api/ApiExceptionHandler 统一翻译成响应体。
 *
 * 依赖
 *   - 仅依赖 JDK（继承 RuntimeException）。
 *   - 刻意不依赖 Spring 与数据访问组件：service/、persistence/、api/ 三层都能直接
 *     抛出它，不会制造反向依赖（persistence 引用 service 的这个异常是既有约定）。
 *
 * 被谁调用
 *   - 抛出方：service/ 下的业务组件（AgentRunService、ComfyRunService、
 *     VisualGenerationService、MediaService、MediaQualityService、
 *     ReferenceVideoService、WorkspaceService 等）以及 persistence/ReferenceVideoStore。
 *   - 捕获方：api/ApiExceptionHandler#business 将其转换为
 *     {"code","message","data","requestId"}；AgentRunService#dispatch 还会按
 *     getStatus() 区分永久错误与临时错误。
 *
 * 线程 / 事务 / 并发模型
 *   - 实例不可变（status 为 final），跨线程读取安全；但它描述的是「某一次请求的失败」，
 *     业务上不应把同一个实例缓存复用或跨请求共享。
 *   - 因为继承 RuntimeException，从 @Transactional 方法或 TransactionTemplate 回调里
 *     抛出会触发回滚。这是刻意设计的：例如 MediaService 在事务回滚的回调里清理刚落盘
 *     的原件，如果把失败改成「吞掉并返回错误码」，文件与数据库就会不一致。
 *   - 不要用它做正常控制流（例如在循环里靠 catch 判断分支）；唯一正当的例外是
 *     dispatch 这类「本轮失败、下轮再试」的调度循环。
 *
 * 失败与重试语义
 *   - 异常本身不携带 retryable 标志，是否重试由调用方按状态码判断：
 *     400/401/403/404/409/413/422 视为永久错误（重试只会再撞同一面墙），
 *     503/504 视为临时错误（意图已持久化，下一轮继续尝试或等待人工处理）。
 *   - message 会原样呈现给操作者，必须写清「发生了什么、下一步做什么」；
 *     不得拼接堆栈、SQL、内网地址、模型密钥或凭据。
 * ============================================================================
 */
package cn.creator.workbench.service;

/**
 * 业务异常：可预期的、面向操作者的失败。
 *
 * <p>与普通 RuntimeException 的唯一区别是额外携带一个 HTTP 状态码，使服务层在不
 * 依赖 Web 层的情况下也能精确表达「这个失败应当以什么状态返回」。</p>
 *
 * <p>状态码取值约定（全项目共用，新增代码请沿用）：</p>
 * <ul>
 *   <li>400 —— 请求字段缺失或格式非法（如运行 ID 不匹配 run_ 规则）；</li>
 *   <li>404 —— 目标实体不存在（作品、节点产物、素材、运行、生成任务）；</li>
 *   <li>409 —— 状态或版本冲突：输入指纹已变化、运行 ID 已用于其他请求、
 *       该节点已有运行中任务等。前端应提示刷新或重建，而不是原样重试；</li>
 *   <li>413 —— 请求体或素材超过容量上限（单素材 50MB、节点输入 400KB 等）；</li>
 *   <li>503 —— 依赖不可用：本机 Agent 运行时未启动、ComfyUI 不可达、远端媒体
 *       执行端未启用。AgentRuntimeClient 还会把内部的 401 改写为 503，避免浏览器
 *       弹出登录提示；</li>
 *   <li>504 —— 上游超时且上游是否已受理未知（如语音合成）。这类失败绝不能自动
 *       重试，否则可能重复计费。</li>
 * </ul>
 *
 * @see cn.creator.workbench.api.ApiExceptionHandler
 */
public class BusinessException extends RuntimeException {
    private final int status;
    /**
     * 构造一个业务失败。
     *
     * @param status  返回给调用方的 HTTP 状态码，请使用类注释中的取值约定；
     *                只应传 4xx/5xx，传 2xx 会让响应语义与「成功」混淆
     * @param message 面向操作者的中文说明，需说明原因与下一步动作。调用方可能把它
     *                截断到 500 字符后再落库（agent_run_dispatch.last_error、
     *                comfy_run.message 等列均为有长度上限的 VARCHAR），因此关键
     *                信息应放在前面，不要依赖长尾描述
     * @throws IllegalArgumentException 本构造器不主动抛出；传入 null message 时由
     *                 RuntimeException 接受，但下游展示会出现空原因，请勿这样做
     */
    public BusinessException(int status,String message){super(message);this.status=status;}
    /**
     * 读取该失败对应的 HTTP 状态码。
     *
     * <p>除了交给 api/ApiExceptionHandler 生成响应，唯一的程序化用途是决定重试策略：
     * AgentRunService#permanent 与各处的 catch 分支据此区分永久失败（停止重试并展示
     * 原因）与临时失败（保留意图、下一轮再试）。</p>
     *
     * @return 构造时传入的状态码，此后不再改变
     */
    public int getStatus(){return status;}
}
