/*
 * ============================================================================
 * 文件职责
 * ============================================================================
 * media_file 表的一行：素材「元数据」。它只描述原件的身份、类型、大小与摘要，
 * 不包含内容本身。内容的落点取决于存储模式（见下），因此本类刻意不暴露路径：
 * 谁需要读取原件，必须通过 MediaService#resource 走同一套定位规则。
 *
 * 依赖
 *   - 纯 POJO；列名到属性的映射依赖 map-underscore-to-camel-case=true
 *     （original_name → originalName、storage_name → storageName、media_type →
 *     mediaType、byte_size → byteSize）。
 *   - 由 MediaService 构造并交给 WorkspaceMapper 的 insertFile/findFile
 *     （SQL 在 resources/mapper/WorkspaceMapper.xml）。
 *
 * 被谁调用
 *   - 写：MediaService.save（用户上传）、MediaService.saveGeneratedVideo（ComfyUI 候选）、
 *     MediaService.record（内存字节登记）；
 *   - 读：MediaService.find/resource/verify、MediaQualityService（测量与送审帧）、
 *     ComfyRunService（参考素材校验）、VisualGenerationService（参考图上传）、
 *     VisualCandidateService（候选采用前复核）。
 *
 * 线程 / 事务 / 并发模型
 *   - 无状态、非线程安全，但只在单次请求内流转，配合 MediaService 的 @Transactional 使用。
 *   - 数据库行与原件必须同生共死：filesystem 模式下先落盘再插行，插行失败即删文件；
 *     database 模式下两者在同一事务（media_file + creator_media_content）里提交。
 *
 * 失败与重试语义
 *   - 本类不做任何校验。id 的正则、大小上限、MIME 白名单都在 MediaService 里判断；
 *     直接构造并落库会绕过全部约束。
 *   - 记录一旦写入就视为不可变：素材不允许原地覆盖。内容需要变化时必须换新 id
 *     （MediaService 用 UUID），否则 sha256 与 byteSize 会与原件不一致，
 *     verify() 会在采用或送审时报 409。
 *
 * 存储双模式（workbench.media-storage）
 *   - filesystem（默认）：原件位于 workbench.files-dir 下的 storageName 文件，
 *     media_file 只是索引；适合本机开发与隔离测试。
 *   - database（mysql profile）：原件字节存入 creator_media_content，与元数据同库同事务；
 *     这是正式作品的权威存储，数据库不可用时必须失败，不能静默退回本地目录。
 *   - createdAt 列存在但本类不映射：它由数据库默认值填充，只用于运维排查，
 *     业务上不依赖它排序（排序用工作区版本或任务 createdAt）。
 * ============================================================================
 */
package cn.creator.workbench.persistence;

/**
 * 素材元数据记录（media_file 行）。
 *
 * <p>身份由两个互相独立的部分组成：{@code id} 决定「记录是谁」（不可变、用于引用路径
 * {@code /api/v1/files/{id}}），{@code sha256} 决定「内容是什么」（用于校验原件未被替换或
 * 损坏）。任何把候选、参考图、配音音轨接入工作区的流程，都会同时核对这两者。</p>
 */
public class MediaRecord {
    private String id, originalName, storageName, mediaType, sha256;
    private long byteSize;
    /**
     * 素材 ID（UUID 字符串，36 字符）。同时是文件访问路径的最后一段，
     * 因此必须满足 [a-zA-Z0-9_-]{1,64}；<b>不要</b>用用户提供的文件名充当 ID。
     */
    public String getId(){return id;} public void setId(String v){id=v;}
    /**
     * 原始文件名，仅用于展示与下载建议名。
     *
     * <p>写入前已被裁剪：反斜杠转正斜杠、只取最后一段、去掉控制字符、限长 240。
     * 它不是路径，也不参与文件定位，所以即使含中文、空格、括号也无妨。</p>
     */
    public String getOriginalName(){return originalName;} public void setOriginalName(String v){originalName=v;}
    /**
     * 物理存储名：filesystem 模式下是 files-dir 内的文件名（当前实现等于 id，
     * 不含扩展名，类型由 mediaType 决定）；database 模式下不使用。
     *
     * <p>用独立列而不是复用 id，是为了保留「迁移时把旧文件重命名为不同布局」的空间；
     * 读取时 MediaService 会把 root.resolve(storageName) 归一化并校验仍在 root 之下，
     * 防止路径穿越。</p>
     */
    public String getStorageName(){return storageName;} public void setStorageName(String v){storageName=v;}
    /**
     * MIME 类型（≤120 字符），未知时写 application/octet-stream。
     *
     * <p>它是能力判断的依据而非信任来源：ComfyUI 的参考图/参考音频按它决定扩展名与是否
     * 允许上传，媒体质检按它决定用图片、视频还是音频流程。因此不能把任意字符串写进来。</p>
     */
    public String getMediaType(){return mediaType;} public void setMediaType(String v){mediaType=v;}
    /**
     * 原件的 SHA-256（64 位十六进制小写）。
     *
     * <p>工作区里的候选、参考图、配音清单都会再存一份同样的期望值；使用时重新计算并比对，
     * 不一致即说明原件被外部改动或未完整上传，直接拒绝而不是「尽量使用」。</p>
     */
    public String getSha256(){return sha256;} public void setSha256(String v){sha256=v;}
    /**
     * 原件字节数；与 sha256 一起构成完整性双条件（长度相同但内容不同也能被摘要发现）。
     *
     * <p>用 long 而非 Long：0 字节文件在业务上无意义且会被上游拒绝，因此不存在
     * 「未知大小」的合法状态。</p>
     */
    public long getByteSize(){return byteSize;} public void setByteSize(long v){byteSize=v;}
}
