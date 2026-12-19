package cn.creator.workbench.api;

/*
 * 文件职责：Agent 协作运行的 HTTP 入口（就绪探测、列表、创建、详情、人工决定、运行控制）。
 * 关键依赖：AgentRunService（持久化 + 事务 + 投递到 agent-runtime）。
 * 被谁调用：前端「多 Agent 协作」面板；运行本体由 agent-runtime（LangGraph + Deep Agents）执行。
 * 重要边界：
 *   1) 本类不直接访问远端运行时，所有网络调用都在服务层，失败按业务异常返回。
 *   2) 请求体限制 4KB 并强制为 JSON 对象，防止把任意大 payload 直接转发给运行时。
 *   3) 创建/决定/控制都可能改变外部调用与费用状态，本类不做幂等，幂等由服务层按 run id 保证。
 *   4) 单用户本机版：调用方身份不被校验，安全边界仍由 LocalOriginFilter 承担。
 */
import cn.creator.workbench.service.*;
import com.google.gson.*;
import org.springframework.http.MediaType;
import org.springframework.web.bind.annotation.*;

/**
 * Agent 运行控制器。路径前缀 /api/v1/agent-runs。
 *
 * <p>所有响应经 ApiController.ok 包装为统一结构，produces 固定 JSON，
 * 避免浏览器按 text/plain 处理导致前端解析失败。</p>
 */
@RestController
@RequestMapping(value="/api/v1/agent-runs",produces=MediaType.APPLICATION_JSON_VALUE)
public class AgentRunController {
    private final AgentRunService service;
    public AgentRunController(AgentRunService service){this.service=service;}
    /** 就绪探测：反映运行时通道与配置是否可用，不代表会真正调用模型或产生费用。 */
    @GetMapping("/readiness") public String readiness(){return ApiController.ok(service.readiness());}
    /** 列出本机 Agent 运行摘要（排序由服务层决定），用于面板列表。 */
    @GetMapping public String list(){return ApiController.ok(service.list());}
    /** 创建一次协作运行；请求体必须是 JSON 对象，超长或格式错误直接拒绝。 */
    @PostMapping(consumes=MediaType.APPLICATION_JSON_VALUE) public String create(@RequestBody String body){return ApiController.ok(service.create(parse(body)));}
    /** 专家自动调度状态与节点清单；不返回 payload 或输入快照。 */
    @GetMapping("/automation") public String automation(@RequestParam(required=false) String projectId){return ApiController.ok(service.automation(projectId));}
    /** 运行详情：本地记录摘要 + 远端 runtime/events 快照；远端不可达时降级为提示信息而非报错。 */
    @GetMapping("/{id}") public String detail(@PathVariable String id){return ApiController.ok(service.detail(id));}
    /** 记录人工决定（采纳/驳回等），会推进运行状态并可能触发新的投递。 */
    @PostMapping(value="/{id}/decision",consumes=MediaType.APPLICATION_JSON_VALUE) public String decide(@PathVariable String id,@RequestBody String body){return ApiController.ok(service.decide(id,parse(body)));}
    /** 运行控制（取消/重试等），以路径中的 id 为幂等键。 */
    @PostMapping(value="/{id}/control",consumes=MediaType.APPLICATION_JSON_VALUE) public String control(@PathVariable String id,@RequestBody String body){return ApiController.ok(service.control(id,parse(body)));}
    // 解析前先限长：4000 字符足够表达运行参数，超出直接拒绝，避免远端收到异常大的请求。
    private JsonObject parse(String body){if(body.length()>4000)throw new BusinessException(413,"请求过长");var data=JsonParser.parseString(body);if(!data.isJsonObject())throw new BusinessException(400,"请求必须为 JSON 对象");return data.getAsJsonObject();}
}
