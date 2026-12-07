package cn.creator.workbench.api;

/*
 * 文件职责：视觉生成任务接口（就绪、列表、详情、创建、控制）。
 * 关键依赖：VisualGenerationService（任务持久化 + 异步投递 + 候选回收）。
 * 被谁调用：前端「画面工作台」；真实执行由远程媒体 Worker 承接（默认关闭）。
 * 重要边界：
 *   1) 请求体限 8000 字符并强制 JSON 对象；参考图等大对象必须先走素材上传拿到引用。
 *   2) 浏览器只操作本机任务，不接触远端认证信息；远端地址与开关都在服务端配置。
 *   3) 创建与控制都是写操作且可能触发外部调用，服务层会再次校验项目状态与拍板门。
 */
import cn.creator.workbench.service.*;
import com.google.gson.*;
import org.springframework.http.MediaType;
import org.springframework.web.bind.annotation.*;

// 【类职责】视觉生成控制器，路径前缀 /api/v1/visual-jobs，负责就绪探测、列表、详情、创建与控制。
// 【边界】依赖 workbench.media-executor-* 配置；未配置或关闭时 readiness 会明确报告不可用，
// 创建请求被拒绝，而不是静默排队等待。
/** 浏览器仅操作本地任务，不接收或保存远端认证信息。 */
@RestController
@RequestMapping(value="/api/v1/visual-jobs",produces=MediaType.APPLICATION_JSON_VALUE)
public class VisualGenerationController {
    private final VisualGenerationService service;
    /** 构造器。 */
    public VisualGenerationController(VisualGenerationService service){this.service=service;}
    /** 就绪状态包含 Worker 可用性与可公开的 API 模型能力。 */
    @GetMapping("/readiness") public String readiness(){return ApiController.ok(service.readiness());}
    /**
     * 按作品列出视觉生成任务。
     *
     * @param projectId 作品 id，必填；服务层会校验作品存在
     */
    @GetMapping public String list(@RequestParam String projectId){return ApiController.ok(service.list(projectId));}
    /** 任务详情：状态、错误与产物引用等。 */
    @GetMapping("/{id}") public String detail(@PathVariable String id){return ApiController.ok(service.detail(id));}
    /** 创建生成任务；请求体必须是不超过 8KB 的 JSON 对象。 */
    @PostMapping(consumes=MediaType.APPLICATION_JSON_VALUE) public String create(@RequestBody String body){return ApiController.ok(service.create(parse(body)));}
    /** 任务控制（取消等）；对已结束任务的重复控制应保持幂等。 */
    @PostMapping(value="/{id}/control",consumes=MediaType.APPLICATION_JSON_VALUE) public String control(@PathVariable String id,@RequestBody String body){return ApiController.ok(service.control(id,parse(body)));}
    // 与其它控制器一致的防御式解析：先限长，再确认是 JSON 对象，避免把数组或标量当成请求。
    private JsonObject parse(String body){if(body.length()>8000)throw new BusinessException(413,"请求过长");var parsed=JsonParser.parseString(body);if(!parsed.isJsonObject())throw new BusinessException(400,"请求必须为对象");return parsed.getAsJsonObject();}
}
