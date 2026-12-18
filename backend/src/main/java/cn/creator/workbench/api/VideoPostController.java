package cn.creator.workbench.api;

import cn.creator.workbench.service.BusinessException;
import cn.creator.workbench.service.VideoPostService;
import com.google.gson.JsonObject;
import com.google.gson.JsonParser;
import org.springframework.http.MediaType;
import org.springframework.web.bind.annotation.*;

/**
 * 视频后期剪辑合成接口（/api/v1/video-post）。
 *
 * <p>请求只包含作品编号、人工确认和受控的合成选项；服务端重新读取作品当前剪辑交接、
 * 校验原件与 MiMo 音轨，并把任务、成片素材和状态持久化到远端数据库。</p>
 */
@RestController
@RequestMapping(value = "/api/v1/video-post", produces = MediaType.APPLICATION_JSON_VALUE)
public class VideoPostController {
    private final VideoPostService service;

    public VideoPostController(VideoPostService service) {
        this.service = service;
    }

    @GetMapping("/readiness")
    public String readiness() {
        return ApiController.ok(service.readiness());
    }

    @GetMapping("/plan")
    public String plan(@RequestParam String projectId) {
        return ApiController.ok(service.plan(projectId));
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
