package cn.creator.workbench.api;

/*
 * 文件职责：本机 ComfyUI 媒体任务接口（就绪、列表、创建、详情、采用）。
 * 关键依赖：ComfyRunService（持久化 + 轮询 + 采用事务）。
 * 被谁调用：前端「视觉生成/媒体生产」面板，以及后台轮询任务。
 * 重要边界：
 *   1) 创建请求体限 5000 字符并强制 JSON 对象；工作流参数由服务端模板生成，不信任前端直传工作流。
 *   2) ComfyUI 未安装或未启用时，就绪接口会给出不可用原因，创建请求被拒绝而不是静默排队。
 *   3) adopt 会把生成结果登记为素材并可能推进节点，属于写操作，状态校验在服务层。
 */
import cn.creator.workbench.service.*;
import com.google.gson.*;
import org.springframework.http.MediaType;
import org.springframework.web.bind.annotation.*;

/**
 * ComfyUI 运行控制器。路径前缀 /api/v1/comfy-runs。
 *
 * <p>返回体沿用统一 {code,message,data,requestId} 结构，前端可复用同一套解析与提示逻辑。</p>
 */
@RestController
@RequestMapping(value="/api/v1/comfy-runs",produces=MediaType.APPLICATION_JSON_VALUE)
public class ComfyRunController {
    private final ComfyRunService service;
    public ComfyRunController(ComfyRunService service){this.service=service;}
    /** 就绪状态：说明本机 ComfyUI 连接器与模板是否可用。 */
    @GetMapping("/readiness") public String readiness(){return ApiController.ok(service.readiness());}
    /**
     * 按作品列出媒体任务。
     *
     * @param projectId 作品 id，可选；为空时返回全部（用于诊断）
     */
    @GetMapping public String list(@RequestParam(required=false) String projectId){return ApiController.ok(service.list(projectId));}
    /** 创建一次生成任务；请求体必须是不超过 5KB 的 JSON 对象。 */
    @PostMapping(consumes=MediaType.APPLICATION_JSON_VALUE) public String create(@RequestBody String body){if(body.length()>5000)throw new BusinessException(413,"请求过长");var data=JsonParser.parseString(body);if(!data.isJsonObject())throw new BusinessException(400,"请求必须为 JSON 对象");return ApiController.ok(service.create(data.getAsJsonObject()));}
    /** 任务详情：状态、消息与产物引用等。 */
    @GetMapping("/{id}") public String detail(@PathVariable String id){return ApiController.ok(service.detail(id));}
    /** 采用生成结果：把产物登记为素材；失败时不留下半采用的记录。 */
    @PostMapping("/{id}/adopt") public String adopt(@PathVariable String id){return ApiController.ok(service.adopt(id));}
}
