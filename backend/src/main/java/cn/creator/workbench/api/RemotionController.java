package cn.creator.workbench.api;

import cn.creator.workbench.service.BusinessException;
import cn.creator.workbench.service.RemotionService;
import com.google.gson.JsonObject;
import com.google.gson.JsonParser;
import org.springframework.http.MediaType;
import org.springframework.web.bind.annotation.*;

/**
 * Remotion 模板渲染接口（/api/v1/remotion）。
 *
 * <p>请求只包含作品编号、N33/N34 节点、白名单模板编号、模板参数与 expectedVersion；
 * 不接受路径、命令、任意代码或 React 模板。服务端重新校验模板与参数，并把任务、
 * 成片素材和状态持久化到远端数据库。</p>
 */
@RestController
@RequestMapping(value = "/api/v1/remotion", produces = MediaType.APPLICATION_JSON_VALUE)
public class RemotionController {
    private final RemotionService service;

    public RemotionController(RemotionService service) {
        this.service = service;
    }

    @GetMapping("/readiness")
    public String readiness() {
        return ApiController.ok(service.readiness());
    }

    @GetMapping("/jobs")
    public String jobs(@RequestParam String projectId) {
        return ApiController.ok(service.jobs(projectId));
    }

    @PostMapping(value = "/jobs", consumes = MediaType.APPLICATION_JSON_VALUE)
    public String create(@RequestBody String body) {
        if (body == null || body.length() > 100_000) throw new BusinessException(413, "请求内容过大");
        JsonObject parsed;
        try {
            var value = JsonParser.parseString(body);
            if (!value.isJsonObject()) throw new BusinessException(400, "请求体必须为对象");
            parsed = value.getAsJsonObject();
        } catch (BusinessException e) {
            throw e;
        } catch (RuntimeException e) {
            throw new BusinessException(400, "请求体不是有效的 JSON");
        }
        return ApiController.ok(service.create(parsed));
    }
}
