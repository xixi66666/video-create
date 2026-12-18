package cn.creator.workbench.api;

import cn.creator.workbench.service.BusinessException;
import cn.creator.workbench.service.VisualEffectsService;
import com.google.gson.JsonParser;
import org.springframework.http.MediaType;
import org.springframework.web.bind.annotation.*;

/** 视觉特效控制器：就绪、任务列表、详情与提交；工作流与参数绑定由服务端内置模板生成。 */
@RestController
@RequestMapping(value = "/api/v1/visual-effects", produces = MediaType.APPLICATION_JSON_VALUE)
public class VisualEffectsController {
    private final VisualEffectsService service;

    public VisualEffectsController(VisualEffectsService service) {
        this.service = service;
    }

    @GetMapping("/readiness")
    public String readiness() {
        return ApiController.ok(service.readiness());
    }

    @GetMapping("/jobs")
    public String list(@RequestParam String projectId) {
        return ApiController.ok(service.list(projectId));
    }

    @GetMapping("/jobs/{id}")
    public String detail(@PathVariable String id, @RequestParam String projectId) {
        return ApiController.ok(service.detail(projectId, id));
    }

    @PostMapping(value = "/jobs", consumes = MediaType.APPLICATION_JSON_VALUE)
    public String create(@RequestBody String body) {
        if (body.length() > 20000) throw new BusinessException(413, "请求过长");
        var parsed = JsonParser.parseString(body);
        if (!parsed.isJsonObject()) throw new BusinessException(400, "请求必须为 JSON 对象");
        return ApiController.ok(service.create(parsed.getAsJsonObject()));
    }
}
