/*
 * ============================================================================
 * 文件职责
 * ============================================================================
 * comfy_run 表的一行：一次本机 ComfyUI 生成任务的全部持久状态。它把「提交给 ComfyUI
 * 的工作流快照」和「事后回收到的候选文件」保存在同一行里，使得进程重启后仍能凭
 * promptId 对账、凭 fileRef 回收，而不需要重新生成。
 *
 * 依赖
 *   - 纯 POJO，字段与列的对应依赖 application.yml 的 map-underscore-to-camel-case=true。
 *   - payload 中是 Gson 解析的 JSON 文本，服务层用 JsonParser 反序列化；本类不理解
 *     JSON 内容，也不做校验。
 *
 * 被谁调用
 *   - ComfyRunMapper 填充；ComfyRunService 读写（创建、提交、轮询对账、回收、采纳）。
 *   - 不会直接序列化成 API 响应：ComfyRunService#summary 手工挑选字段并改名
 *     （byteSize → size），所以真正的对外契约在 summary 里，而不是本类的属性名。
 *
 * 线程 / 事务 / 并发模型
 *   - 无同步、非线程安全；每次查询得到的是快照，不代表数据库当前状态。
 *   - 因为 poll 与其他入口可能并发，任何「读—判—写」流程都必须通过 Mapper 的
 *     条件更新重做一次判断，不能只依赖本对象里的 state 字段。
 *
 * 失败与重试语义
 *   - 状态字段是普通字符串而非枚举：数据库里可能留有历史取值，硬编码枚举会在反序列化
 *     时炸掉整次查询。合法性由服务层按集合判断。
 *   - 未完成的字段（message/fileRef/sha256/byteSize）允许为 null，读的时候要按状态判断，
 *     不要假设 SUCCEEDED 之外也有文件信息。
 * ============================================================================
 */
package cn.creator.workbench.persistence;

/**
 * 一次本机 ComfyUI 生成任务的持久记录。
 *
 * <p>状态取值：QUEUED（已登记待提交）、SUBMITTING（正在提交，结果未定）、RUNNING
 * （ComfyUI 已受理）、UNKNOWN（提交/查询中断，受理情况未知，只能对账）、COLLECTING
 * （已找到输出，正在下载）、SUCCEEDED（候选已入库）、FAILED（确定失败）。UNKNOWN 不是
 * 错误终态，而是「必须继续核对」的中间态——它存在的意义是避免把可能已经生成成功的任务
 * 再提交一次。</p>
 */
public class ComfyRunRecord {
    private String id,projectId,nodeId,templateId,promptId,payload,inputFingerprint,state,createdAt,message,fileRef,sha256;
    private Long byteSize;
    private boolean adopted;
    /**
     * 任务 ID，形如 {@code comfy_}+8..90 位 [a-zA-Z0-9_-]。
     *
     * <p>由前端生成并作为幂等键：同 ID 重复提交必须给出完全相同的项目、节点、模板、
     * 批次与 seed，否则 409；相同则原样返回旧记录，不会产生第二次生成。</p>
     */
    public String getId(){return id;} public void setId(String v){id=v;}
    /** 所属作品 ID；用于按作品列出任务、以及提交前重新加载作品校验拍板与依赖。 */
    public String getProjectId(){return projectId;} public void setProjectId(String v){projectId=v;}
    /**
     * 目标节点编号：目前只有 N27（分镜本机生成）与 N29（批次抽卡的本机模板分支）。
     *
     * <p>提交前会重新校验该节点是否仍可执行、输入指纹是否变化，防止用户改完草稿后
     * 旧任务偷偷提交。</p>
     */
    public String getNodeId(){return nodeId;} public void setNodeId(String v){nodeId=v;}
    /** 工作流模板 ID（登记在资源文件中），决定节点图、参考输入槽位与时长档位。 */
    public String getTemplateId(){return templateId;} public void setTemplateId(String v){templateId=v;}
    /**
     * 提交给 ComfyUI 的 prompt_id（UUID），创建任务时生成、之后永不改变。
     *
     * <p>它是对账的唯一钥匙：查 /history/{promptId} 判断是否完成，查 /queue 判断是否
     * 仍在排队或运行。因为 ComfyUI 端按 prompt_id 去重，用同一 ID 重放查询是安全的；
     * 反过来，重新生成必须换新任务 ID（也就换了 prompt_id）。</p>
     */
    public String getPromptId(){return promptId;} public void setPromptId(String v){promptId=v;}
    /**
     * 任务快照（JSON 文本）：完整工作流图（含已注入的提示词、seed、参考素材绑定与时长）、
     * outputs 白名单，以及在批次场景下额外写入的 batchId / needId / needScope。
     *
     * <p>保存工作流图而不是只保存模板 ID，是为了「恢复时提交/对账的内容与当初一致」：
     * 模板文件日后被改动，也不会改变已登记任务的含义。</p>
     */
    public String getPayload(){return payload;} public void setPayload(String v){payload=v;}
    /**
     * 提交前用于确认「制作输入没变」的 SHA-256（作品标题/简介/平台 + N24/N25/N26 + 本节点
     * + G03 拍板 + N29 场景下的 N27）。
     *
     * <p>与 agent_run 只对 input 求指纹不同，这里必须覆盖上游与拍板，因为本机生成一旦
     * 发出就无法撤回；指纹不一致时直接判 FAILED 并提示重新创建，比事后解释便宜得多。</p>
     */
    public String getInputFingerprint(){return inputFingerprint;} public void setInputFingerprint(String v){inputFingerprint=v;}
    /**
     * 当前状态（见类注释）。写入方只能使用已知集合，否则 active() 选不中该行，
     * 任务会永远停在库中且无人推进。
     */
    public String getState(){return state;} public void setState(String v){state=v;}
    /** 创建时间，ISO-8601 字符串（列类型 VARCHAR）；active() 按它升序推进，需保持 UTC 统一格式。 */
    public String getCreatedAt(){return createdAt;} public void setCreatedAt(String v){createdAt=v;}
    /**
     * 面向操作者的最新说明，例如「提交结果未知，正在对账」「ComfyUI 执行失败」。
     *
     * <p>每次状态迁移都会被覆盖，因此它描述的是「现在」，不是历史；列宽 1000。</p>
     */
    public String getMessage(){return message;} public void setMessage(String v){message=v;}
    /**
     * 候选文件的访问路径，形如 {@code /api/v1/files/<uuid>}，uuid 由任务 ID 派生。
     *
     * <p>在 COLLECTING 之前就写入（抢占时预写），从而在下载中途崩溃的情况下仍能知道
     * 目标文件 ID，重试回收不会产生第二份素材。</p>
     */
    public String getFileRef(){return fileRef;} public void setFileRef(String v){fileRef=v;}
    /** 下载内容的 SHA-256；与 byteSize 一起构成素材完整性双条件，采纳与送审前都要复核。 */
    public String getSha256(){return sha256;} public void setSha256(String v){sha256=v;}
    /**
     * 候选文件字节数（Long，允许 null）。
     *
     * <p>用包装类型而不是 long，是为了让「尚未下载」与「下载到 0 字节」在业务上可区分：
     * 0 字节文件会被素材层拒绝，而 null 表示还没有结果。</p>
     */
    public Long getByteSize(){return byteSize;} public void setByteSize(Long v){byteSize=v;}
    /**
     * 该候选是否已经被采纳进作品素材库。
     *
     * <p>用 boolean 而不是时间戳：采纳只关心「是否发生过」，具体时间可以从工作区
     * 素材记录里查。数据库列 NOT NULL DEFAULT FALSE，Mapper 的 adopt() 只在
     * SUCCEEDED 且 FALSE 时把它置真。</p>
     */
    public boolean isAdopted(){return adopted;} public void setAdopted(boolean v){adopted=v;}
}
