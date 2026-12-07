package cn.creator.workbench.api;

/*
 * 文件职责：工作区主接口（读取工作区、节点目录、健康检查、提交命令）。
 * 关键依赖：WorkspaceService（业务校验与持久化）、jakarta.validation.Validator、Gson（解析请求体）。
 * 被谁调用：前端 Vue 工作台；响应统一包装成 {code,message,data,requestId} 的 JSON 文本。
 * 重要边界：
 *   1) 请求体先按字符长度设上限再解析，避免超大 JSON 占用内存（2MB）。
 *   2) 本类不做业务判断：版本冲突、节点状态机、产物校验都在 WorkspaceService 内完成；
 *      这里只保证 DTO 字段非空且版本号非负。
 *   3) 关闭 HTML 转义是安全的：响应 Content-Type 固定为 application/json，且 LocalOriginFilter
 *      设置了 X-Content-Type-Options: nosniff，浏览器不会按 HTML 解析。
 *   4) 单用户本机版没有身份认证，边界由 LocalOriginFilter 的 Host/Origin 校验承担。
 */
import cn.creator.workbench.service.BusinessException;
import cn.creator.workbench.service.WorkspaceService;
import com.google.gson.*;
import jakarta.validation.Validator;
import org.springframework.http.MediaType;
import org.springframework.web.bind.annotation.*;
import java.util.UUID;

/**
 * 工作区 REST 入口。
 *
 * <p>统一结构：成功时 code="OK"、data 为内容；失败由 ApiExceptionHandler 输出同构结构，
 * 因此前端只需按 HTTP 状态码分支。所有方法都返回已序列化的 JSON 字符串，
 * 避免 Spring 再对 Gson 的 JsonObject 做一次泛化序列化。</p>
 */
@RestController
@RequestMapping(value="/api/v1",produces=MediaType.APPLICATION_JSON_VALUE)
public class ApiController {
    private final WorkspaceService service;
    private final Validator validator;
    // 关闭 HTML 转义：中文与 <>& 等字符原样输出，避免前端展示被转义；不做 pretty printing 以省带宽。
    private final Gson gson=new GsonBuilder().disableHtmlEscaping().create();
    /** 构造器：service 负责全部状态变更，validator 负责命令 DTO 的声明式校验。 */
    public ApiController(WorkspaceService service,Validator validator){this.service=service;this.validator=validator;}
    /** 读取整份工作区快照（作品、节点、素材、绑定等）；首次访问会触发初始化。 */
    @GetMapping("/workspace") public String workspace(){return ok(service.load());}
    @GetMapping("/projects/{projectId}/voice-script") public String voiceScript(@PathVariable("projectId") String projectId){return ok(service.voiceScript(projectId));}
    @GetMapping("/projects/{projectId}/storyboard") public String storyboard(@PathVariable("projectId") String projectId){return ok(service.storyboard(projectId));}
    /** 读取节点目录（49 个活动节点、拍板门与能力定义），供前端渲染流程与前置校验。 */
    @GetMapping("/catalog") public String catalog(){return ok(service.catalog());}
    /** 健康检查：只反映进程存活、版本号与开关状态，不代表远端模型或媒体工具可用。 */
    @GetMapping("/health") public String health(){var data=new JsonObject();data.addProperty("status","UP");data.addProperty("version","0.2.0");data.addProperty("externalExecutionEnabled",false);data.addProperty("localComfyConnectorImplemented",true);return ok(data);}
    /**
     * 提交一条工作区命令（唯一写入口）。
     *
     * @param body 原始 JSON 文本，形如 {type,payload,expectedVersion}
     *             <p>副作用：可能写库并推进工作区版本号；冲突时返回 409。</p>
     */
    @PostMapping(value="/commands",consumes=MediaType.APPLICATION_JSON_VALUE)
    public String command(@RequestBody String body){
        // 先限长再解析：Gson 解析超大 JSON 会带来明显内存与 CPU 开销，属于拒绝服务面。
        if(body.length()>2_000_000)throw new BusinessException(413,"请求内容过长");
        // 解析失败会抛 JsonParseException，由 ApiExceptionHandler 统一转成 400，不向调用方泄露堆栈。
        var dto=gson.fromJson(body,WorkspaceCommand.class);
        // DTO 上的 @NotBlank/@NotNull/@PositiveOrZero 在这里显式执行；校验不过就不进业务层，避免半校验状态。
        if(dto==null||!validator.validate(dto).isEmpty())throw new BusinessException(400,"操作类型、参数和工作区版本不能为空");
        return ok(service.execute(dto));
    }
    /**
     * 构造成功响应。
     *
     * @param data 响应数据，允许为 JsonNull
     * @return 含 code/message/data/requestId 的 JSON 文本；requestId 每次随机生成，便于对照日志排查
     */
    public static String ok(JsonElement data){var response=new JsonObject();response.addProperty("code","OK");response.addProperty("message","成功");response.add("data",data);response.addProperty("requestId",UUID.randomUUID().toString());return response.toString();}
}
