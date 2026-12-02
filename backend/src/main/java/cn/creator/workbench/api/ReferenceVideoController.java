package cn.creator.workbench.api;

/*
 * 文件职责：参考视频的上传、外链导入、选择与报告文件读取。
 * 关键依赖：ReferenceVideoService（本机单 worker 分析 + 报告入库）。
 * 被谁调用：前端「参考视频分析」页面；报告以 HTML/JSON 形式回放给浏览器。
 * 重要边界：
 *   1) 报告按 run id + 相对路径读取，路径先做字符白名单校验，避免目录穿越读到任意文件。
 *   2) 报告是第三方分析产物，按不可信内容下发：report.html 强制 sandbox CSP、no-store 缓存、
 *      no-referrer，禁止脚本、表单与外链请求。
 *   3) 上传与外链导入都可能触达外部网络，失败一律以业务异常返回，不在响应里回显上游细节。
 *   4) 选择参考视频是写操作，必须携带工作区版本号（expectedVersion）以做冲突检测。
 */
import cn.creator.workbench.service.BusinessException;
import cn.creator.workbench.service.ReferenceVideoService;
import org.springframework.core.io.ByteArrayResource;
import org.springframework.core.io.Resource;
import org.springframework.http.MediaType;
import org.springframework.http.MediaTypeFactory;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.*;
import org.springframework.web.multipart.MultipartFile;

import java.io.IOException;
import java.nio.charset.StandardCharsets;

/**
 * 参考视频控制器。路径前缀 /api/v1/reference-videos。
 *
 * <p>生命周期：上传或导入 → 本机分析产出报告 → 用户选择 → 写入作品的 referenceVideo 字段。</p>
 */
@RestController
@RequestMapping("/api/v1/reference-videos")
public class ReferenceVideoController {
    private final ReferenceVideoService service;

    /** 构造器：分析器与报告存储都在服务层封装，本类不直接接触临时文件。 */
    public ReferenceVideoController(ReferenceVideoService service) {
        this.service = service;
    }

    /** 就绪探测：本机分析器与存储是否可用。 */
    @GetMapping(value = "/readiness", produces = MediaType.APPLICATION_JSON_VALUE)
    public String readiness() {
        return ApiController.ok(service.readiness());
    }

    /**
     * 列出某作品的参考视频运行记录。
     *
     * @param projectId 作品 id；作品不存在时返回空列表（由服务层决定）
     */
    @GetMapping(produces = MediaType.APPLICATION_JSON_VALUE)
    public String list(@RequestParam String projectId) {
        return ApiController.ok(service.list(projectId));
    }

    /**
     * 上传视频并启动分析。
     *
     * @param projectId 作品 id
     * @param video 视频文件，大小受 multipart 配置限制
     *              <p>副作用：临时文件落盘、写入分析记录，成功后报告入库。</p>
     */
    @PostMapping(consumes = MediaType.MULTIPART_FORM_DATA_VALUE, produces = MediaType.APPLICATION_JSON_VALUE)
    public String create(@RequestParam String projectId, @RequestParam MultipartFile video) throws IOException {
        return ApiController.ok(service.create(projectId, video));
    }

    /**
     * 通过外链导入参考视频并启动分析。
     *
     * @param request 作品 id 与视频链接
     *                <p>只接受可解析的直链；下载或分析失败时整体失败，不保留半成品记录。</p>
     */
    @PostMapping(value = "/link", consumes = MediaType.APPLICATION_JSON_VALUE, produces = MediaType.APPLICATION_JSON_VALUE)
    public String createFromLink(@RequestBody LinkRequest request) throws IOException {
        // 作品 id 是后续查询与写入的分组键，格式与长度先在这一层兜住，避免脏值进入存储层。
        if (request.projectId() == null || request.projectId().isBlank() || request.projectId().length() > 90) {
            throw new BusinessException(400, "请选择要分析参考视频的作品。");
        }
        return ApiController.ok(service.createFromLink(request.projectId(), request.url()));
    }

    /**
     * 选择某个分析结果作为作品的参考视频。
     *
     * @param request 作品 id、运行 id 与工作区版本号
     *                <p>副作用：写入作品 referenceVideo 并推进工作区版本；版本不符时返回 409。</p>
     */
    @PostMapping(value = "/selection", consumes = MediaType.APPLICATION_JSON_VALUE, produces = MediaType.APPLICATION_JSON_VALUE)
    public String select(@RequestBody Selection request) {
        if (request.projectId() == null || request.expectedVersion() == null) {
            throw new BusinessException(400, "缺少作品或工作区版本。");
        }
        return ApiController.ok(service.select(request.projectId(), request.runId(), request.expectedVersion()));
    }

    /**
     * 读取分析报告目录下的单个文件。
     *
     * @param id 运行 id
     * @param artifact 通配路径（可能是多级相对路径，如 assets/frame-001.jpg）
     * @return 按文件类型设置 Content-Type 的字节流
     *         <p>副作用：只读；不存在的文件由服务层抛 404，避免泄露目录结构。</p>
     */
    @GetMapping("/{id}/report/{*artifact}")
    public ResponseEntity<Resource> report(@PathVariable String id, @PathVariable String artifact) {
        // 通配符捕获到的路径可能以 '/' 开头，先去掉再按白名单校验：只允许字母数字、下划线、
        // 点、斜杠与连字符。'..' 在此仍合法，因此服务层还会做一次路径规范化并限定在报告目录内。
        String name = artifact.startsWith("/") ? artifact.substring(1) : artifact;
        if (!name.matches("[a-zA-Z0-9_./-]+")) throw new BusinessException(404, "报告文件不存在。");
        Resource file = new ByteArrayResource(service.reportFile(id, name));
        // 报告一律不缓存：内容是本次运行的快照，避免浏览器复用过期结论。
        var response = ResponseEntity.ok().header("Cache-Control", "private, no-store");
        // HTML 报告按不可信内容处理：sandbox 禁止脚本执行，default-src 'none' 关闭所有资源加载，
        // 仅放行内联样式、同源图片/媒体与 data: 图片，防止报告里嵌入的链接被自动请求。
        if (name.equals("report.html")) {
            response.contentType(new MediaType("text", "html", StandardCharsets.UTF_8));
            response.header("Content-Security-Policy", "sandbox; default-src 'none'; style-src 'unsafe-inline'; "
                    + "img-src 'self' data:; media-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'");
            response.header("Referrer-Policy", "no-referrer");
        // JSON 明细强制下载而不是内联展示，避免浏览器把较大的 breakdown 当作页面渲染。
        } else if (name.equals("breakdown.json")) {
            response.contentType(MediaType.APPLICATION_JSON);
            response.header("Content-Disposition", "attachment; filename=breakdown.json");
        } else {
            // 其余文件按扩展名推断类型（如 png/jpg/webm），推断失败时按二进制流下载。
            response.contentType(MediaTypeFactory.getMediaType(name).orElse(MediaType.APPLICATION_OCTET_STREAM));
        }
        return response.body(file);
    }

    /**
     * 选择参考视频的请求体。
     *
     * @param projectId 作品 id
     * @param runId 参考视频运行 id
     * @param expectedVersion 工作区版本号（乐观锁）
     */
    public record Selection(String projectId, String runId, Long expectedVersion) {}

    /**
     * 外链导入的请求体。
     *
     * @param projectId 作品 id
     * @param url 参考视频链接，由服务层做协议与长度校验
     */
    public record LinkRequest(String projectId, String url) {}
}
