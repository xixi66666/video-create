package cn.creator.workbench.api;

/*
 * 文件职责：素材技术质检接口（审查时间线、测量入库、只读检测）。
 * 关键依赖：WorkspaceService（版本与签收状态机）、MediaQualityService（本机只读解码测量）。
 * 被谁调用：前端「母版审查/媒体签收」面板；Agent 运行前的质检证据也来自同一服务。
 * 重要边界：
 *   1) measure 会写库：把服务端测量结果作为签收证据存入节点的 mediaReviews 并推进工作区版本，
 *      因此必须携带 expectedVersion，冲突时返回 409 而不是覆盖。
 *   2) 报告内容完全由服务端解码生成，不接受客户端上传的测量值（见 MediaReview 的约定）。
 *   3) inspect 是只读接口，用于页面预览与调试，不产生持久化副作用。
 */
import cn.creator.workbench.service.MediaQualityService;
import cn.creator.workbench.service.WorkspaceService;
import org.springframework.http.MediaType;
import org.springframework.web.bind.annotation.*;

/**
 * 媒体质检控制器。路径前缀 /api/v1/media-quality。
 *
 * <p>三个入口的差别：timeline 读审查时间线；measure 测量并入库；inspect 只返回本次测量结果。</p>
 */
@RestController
@RequestMapping(value = "/api/v1/media-quality", produces = MediaType.APPLICATION_JSON_VALUE)
public class MediaQualityController {
    private final WorkspaceService workspace;
    private final MediaQualityService quality;

    /**
     * 构造器。
     *
     * @param workspace 提供工作区读取与版本化写入
     * @param quality 提供只读测量能力
     */
    public MediaQualityController(WorkspaceService workspace, MediaQualityService quality) {
        this.workspace = workspace;
        this.quality = quality;
    }

    /**
     * 读取母版审查时间线。
     *
     * @param projectId 作品 id
     * @return 由已采用的剪辑交接记录构建的时间线，不包含未采用的草稿
     */
    @GetMapping("/timeline")
    public String timeline(@RequestParam String projectId) {
        return ApiController.ok(workspace.reviewTimeline(projectId));
    }

    /**
     * 测量素材并把结果写入节点签收证据。
     *
     * @param projectId 作品 id
     * @param nodeId 节点 id（N28 台词/配音、N36/N37 画面类节点之一）
     * @param assetId 素材 id，必须是本作品内的原件
     * @param expectedVersion 读取时的 workspace.version，用于冲突检测
     * @return 写入后的工作区快照
     * @throws cn.creator.workbench.service.BusinessException 作品或素材不存在时为 404；
     *         版本冲突、原件已更换时为 409
     *         <p>副作用：写库（mediaReviews）并推进工作区版本号。</p>
     */
    @PostMapping("/measure")
    public String measure(@RequestParam String projectId,@RequestParam String nodeId,@RequestParam String assetId,@RequestParam long expectedVersion) {
        // N28 是配音节点，需要额外的台词转写用于核对漏句，因此按节点 id 决定是否转写。
        var report=quality.inspect(workspace.load(),projectId,assetId,"N28".equals(nodeId));
        return ApiController.ok(workspace.recordMeasurement(projectId,nodeId,report,expectedVersion));
    }

    /**
     * 只读测量：返回技术参数（时长、分辨率、响度、转写等），不写库。
     *
     * @param projectId 作品 id
     * @param assetId 素材 id
     * @return 本次测量报告；不推进版本，可安全重复调用
     */
    @PostMapping
    public String inspect(@RequestParam String projectId, @RequestParam String assetId) {
        return ApiController.ok(quality.inspect(workspace.load(), projectId, assetId));
    }
}
