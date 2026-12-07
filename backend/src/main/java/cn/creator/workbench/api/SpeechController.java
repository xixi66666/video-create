package cn.creator.workbench.api;

/*
 * 文件职责：语音能力的前端代理入口（合成请求 mimo、声音克隆/转换 voice）。
 * 关键依赖：AgentRuntimeClient（内部回环通道，凭据只从进程环境读取）。
 * 被谁调用：前端配音面板。
 * 重要边界：
 *   1) 浏览器不接触供应商凭据，所有鉴权都在运行时的进程环境中完成。
 *   2) mimo 限 5KB；voice 允许携带音频 base64，上限放宽到 28MB，但仍受容器请求体限制。
 *   3) 语音合成属于可能计费的外部调用，服务层对超时不自动重试，避免重复计费
 *      （见 AgentRuntimeClient.speech 的约定）。
 */
import cn.creator.workbench.service.AgentRuntimeClient;
import cn.creator.workbench.service.BusinessException;
import cn.creator.workbench.service.WorkspaceService;
import com.google.gson.JsonParser;
import org.springframework.http.MediaType;
import org.springframework.web.bind.annotation.*;

/**
 * 语音控制器。路径前缀 /api/v1/speech。
 *
 * <p>配音请求先核对作品台词，再交给语音运行时。</p>
 */
@RestController
@RequestMapping(value="/api/v1/speech",produces=MediaType.APPLICATION_JSON_VALUE)
public class SpeechController {
    private final AgentRuntimeClient runtime;
    private final WorkspaceService workspace;
    /** 构造器：运行时客户端指向内部 Agent 运行时，而不是浏览器可直连的供应商地址。 */
    public SpeechController(AgentRuntimeClient runtime, WorkspaceService workspace){this.runtime=runtime;this.workspace=workspace;}
    /**
     * 语音合成请求。
     *
     * @param body 不超过 5KB 的 JSON 对象，原样转发给运行时
     * @return 运行时的 JSON 结果（音频地址、时长等）
     */
    @PostMapping(value="/mimo",consumes=MediaType.APPLICATION_JSON_VALUE)
    public String mimo(@RequestBody String body){
        if(body.length()>5000)throw new BusinessException(413,"语音请求过长");
        var request=JsonParser.parseString(body);
        if(!request.isJsonObject())throw new BusinessException(400,"请求必须为 JSON 对象");
        return ApiController.ok(runtime.speech(request.getAsJsonObject()));
    }
    /**
     * 声音克隆或转换请求。
     *
     * @param body 不超过 28MB 的 JSON 对象（含音频 base64 时体积较大）
     * @return 运行时的 JSON 结果
     */
    @PostMapping(value="/voice",consumes=MediaType.APPLICATION_JSON_VALUE)
    public String voice(@RequestBody String body){
        if(body.length()>28_000_000)throw new BusinessException(413,"上传文件过大");
        var request=JsonParser.parseString(body);
        if(!request.isJsonObject())throw new BusinessException(400,"请求必须为 JSON 对象");
        workspace.checkVoiceRequest(request.getAsJsonObject());
        return ApiController.ok(runtime.voice(request.getAsJsonObject()));
    }
}
