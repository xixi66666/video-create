package cn.creator.workbench.api;

import cn.creator.workbench.service.BusinessException;
import cn.creator.workbench.service.MusicService;
import com.google.gson.JsonObject;
import com.google.gson.JsonParser;
import org.springframework.http.MediaType;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

/**
 * 本机 ACE-Step 音乐生成接口（/api/v1/music）。
 *
 * <p>成功响应沿用统一 {code,message,data,requestId} 结构；Worker 地址只在服务端配置，
 * 请求只提交提示词、歌词、是否纯音乐、时长与作品编号。</p>
 */
@RestController
@RequestMapping(value = "/api/v1/music", produces = MediaType.APPLICATION_JSON_VALUE)
public class MusicController {
    private final MusicService service;

    public MusicController(MusicService service) {
        this.service = service;
    }

    @GetMapping("/health")
    public String health() {
        return ApiController.ok(service.health());
    }

    @GetMapping("/jobs")
    public String jobs(@RequestParam(required = false) String projectId) {
        return ApiController.ok(service.list(projectId));
    }

    @PostMapping(value = "/jobs", consumes = MediaType.APPLICATION_JSON_VALUE)
    public String create(@RequestBody(required = false) String body) {
        if (body == null || body.isBlank()) throw new BusinessException(400, "请求体不能为空");
        if (body.length() > 100_000) throw new BusinessException(413, "请求内容过大");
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

    @GetMapping("/jobs/{id}")
    public String detail(@PathVariable String id, @RequestParam(required = false) String projectId) {
        return ApiController.ok(service.detail(id, projectId));
    }
}
