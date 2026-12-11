package cn.creator.workbench.api;

import cn.creator.workbench.service.BusinessException;
import cn.creator.workbench.service.ProductionToolService;
import com.google.gson.JsonObject;
import com.google.gson.JsonParser;
import org.springframework.http.MediaType;
import org.springframework.web.bind.annotation.*;

/**
 * 制作工具集成入口：火宝短剧官方 API、Kitsu/Zou 官方 API、LTX 自托管运行端就绪。
 *
 * <p>所有外部调用默认关闭，只能在部署端登记单一 origin 后启用。请求体只接受项目内引用，
 * 不接受任意 URL、路径或命令；真实令牌只从服务器环境读取。</p>
 */
@RestController
@RequestMapping(value = "/api/v1/production-tools", produces = MediaType.APPLICATION_JSON_VALUE)
public class ProductionToolController {
    private final ProductionToolService service;

    public ProductionToolController(ProductionToolService service) {
        this.service = service;
    }

    @GetMapping("/readiness")
    public String readiness() {
        return ApiController.ok(service.readiness());
    }

    @GetMapping("/bindings")
    public String bindings(@RequestParam String projectId) {
        return ApiController.ok(service.bindings(projectId));
    }

    @GetMapping("/huobao/dramas")
    public String huobaoDramas() {
        return ApiController.ok(service.huobaoDramas());
    }

    @GetMapping("/huobao/episodes")
    public String huobaoEpisodes(@RequestParam String dramaId) {
        return ApiController.ok(service.huobaoEpisodes(dramaId));
    }

    @GetMapping("/huobao/storyboards")
    public String huobaoStoryboards(@RequestParam String projectId) {
        return ApiController.ok(service.huobaoStoryboards(projectId));
    }

    @PostMapping(value = "/huobao/bind", consumes = MediaType.APPLICATION_JSON_VALUE)
    public String huobaoBind(@RequestBody String body) {
        return ApiController.ok(service.bindHuobao(parse(body)));
    }

    @PostMapping(value = "/huobao/push", consumes = MediaType.APPLICATION_JSON_VALUE)
    public String huobaoPush(@RequestBody String body) {
        return ApiController.ok(service.huobaoPush(parse(body)));
    }

    @PostMapping(value = "/huobao/diff", consumes = MediaType.APPLICATION_JSON_VALUE)
    public String huobaoDiff(@RequestBody String body) {
        return ApiController.ok(service.huobaoDiff(text(parse(body), "projectId")));
    }

    @PostMapping(value = "/huobao/apply", consumes = MediaType.APPLICATION_JSON_VALUE)
    public String huobaoApply(@RequestBody String body) {
        return ApiController.ok(service.huobaoApply(parse(body)));
    }

    @PostMapping(value = "/huobao/import-video", consumes = MediaType.APPLICATION_JSON_VALUE)
    public String huobaoImportVideo(@RequestBody String body) {
        return ApiController.ok(service.huobaoImportVideo(parse(body)));
    }

    @GetMapping("/kitsu/projects")
    public String kitsuProjects() {
        return ApiController.ok(service.kitsuProjects());
    }

    @GetMapping("/kitsu/shots")
    public String kitsuShots(@RequestParam String projectId) {
        return ApiController.ok(service.kitsuShots(projectId));
    }

    @GetMapping("/kitsu/tasks")
    public String kitsuTasks(@RequestParam String projectId, @RequestParam String entityId) {
        return ApiController.ok(service.kitsuTasks(projectId, entityId));
    }

    @GetMapping("/kitsu/statuses")
    public String kitsuStatuses() {
        return ApiController.ok(service.kitsuStatuses());
    }

    @PostMapping(value = "/kitsu/bind", consumes = MediaType.APPLICATION_JSON_VALUE)
    public String kitsuBind(@RequestBody String body) {
        return ApiController.ok(service.bindKitsu(parse(body)));
    }

    @PostMapping(value = "/kitsu/send", consumes = MediaType.APPLICATION_JSON_VALUE)
    public String kitsuSend(@RequestBody String body) {
        return ApiController.ok(service.kitsuSend(parse(body)));
    }

    @PostMapping(value = "/kitsu/retry", consumes = MediaType.APPLICATION_JSON_VALUE)
    public String kitsuRetry(@RequestBody String body) {
        return ApiController.ok(service.kitsuRetry(parse(body)));
    }

    @PostMapping(value = "/kitsu/refresh", consumes = MediaType.APPLICATION_JSON_VALUE)
    public String kitsuRefresh(@RequestBody String body) {
        return ApiController.ok(service.kitsuRefresh(parse(body)));
    }

    @GetMapping("/kitsu/reviews")
    public String kitsuReviews(@RequestParam String projectId) {
        return ApiController.ok(service.kitsuReviews(projectId));
    }

    private static JsonObject parse(String body) {
        if (body.length() > 100_000) throw new BusinessException(413, "请求内容过大");
        var value = JsonParser.parseString(body);
        if (!value.isJsonObject()) throw new BusinessException(400, "请求体必须为对象");
        return value.getAsJsonObject();
    }

    private static String text(JsonObject body, String key) {
        var value = body.get(key);
        if (value == null || !value.isJsonPrimitive() || !value.getAsJsonPrimitive().isString()) {
            throw new BusinessException(400, "缺少 " + key);
        }
        return value.getAsString();
    }
}
