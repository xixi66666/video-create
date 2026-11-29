package cn.creator.workbench.api;

import cn.creator.workbench.service.BusinessException;
import cn.creator.workbench.service.ReferenceVideoService;
import org.springframework.core.io.ByteArrayResource;
import org.springframework.core.io.Resource;
import org.springframework.http.MediaType;
import org.springframework.http.MediaTypeFactory;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.*;
import org.springframework.web.multipart.MultipartFile;

import java.io.IOException;
import java.nio.charset.StandardCharsets;

@RestController
@RequestMapping("/api/v1/reference-videos")
public class ReferenceVideoController {
    private final ReferenceVideoService service;

    public ReferenceVideoController(ReferenceVideoService service) {
        this.service = service;
    }

    @GetMapping(value = "/readiness", produces = MediaType.APPLICATION_JSON_VALUE)
    public String readiness() {
        return ApiController.ok(service.readiness());
    }

    @GetMapping(produces = MediaType.APPLICATION_JSON_VALUE)
    public String list(@RequestParam String projectId) {
        return ApiController.ok(service.list(projectId));
    }

    @PostMapping(consumes = MediaType.MULTIPART_FORM_DATA_VALUE, produces = MediaType.APPLICATION_JSON_VALUE)
    public String create(@RequestParam String projectId, @RequestParam MultipartFile video) throws IOException {
        return ApiController.ok(service.create(projectId, video));
    }

    @PostMapping(value = "/link", consumes = MediaType.APPLICATION_JSON_VALUE, produces = MediaType.APPLICATION_JSON_VALUE)
    public String createFromLink(@RequestBody LinkRequest request) throws IOException {
        if (request.projectId() == null || request.projectId().isBlank() || request.projectId().length() > 90) {
            throw new BusinessException(400, "请选择要分析参考视频的作品。");
        }
        return ApiController.ok(service.createFromLink(request.projectId(), request.url()));
    }

    @PostMapping(value = "/selection", consumes = MediaType.APPLICATION_JSON_VALUE, produces = MediaType.APPLICATION_JSON_VALUE)
    public String select(@RequestBody Selection request) {
        if (request.projectId() == null || request.expectedVersion() == null) {
            throw new BusinessException(400, "缺少作品或工作区版本。");
        }
        return ApiController.ok(service.select(request.projectId(), request.runId(), request.expectedVersion()));
    }

    @GetMapping("/{id}/report/{*artifact}")
    public ResponseEntity<Resource> report(@PathVariable String id, @PathVariable String artifact) {
        String name = artifact.startsWith("/") ? artifact.substring(1) : artifact;
        if (!name.matches("[a-zA-Z0-9_./-]+")) throw new BusinessException(404, "报告文件不存在。");
        Resource file = new ByteArrayResource(service.reportFile(id, name));
        var response = ResponseEntity.ok().header("Cache-Control", "private, no-store");
        if (name.equals("report.html")) {
            response.contentType(new MediaType("text", "html", StandardCharsets.UTF_8));
            response.header("Content-Security-Policy", "sandbox; default-src 'none'; style-src 'unsafe-inline'; "
                    + "img-src 'self' data:; media-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'");
            response.header("Referrer-Policy", "no-referrer");
        } else if (name.equals("breakdown.json")) {
            response.contentType(MediaType.APPLICATION_JSON);
            response.header("Content-Disposition", "attachment; filename=breakdown.json");
        } else {
            response.contentType(MediaTypeFactory.getMediaType(name).orElse(MediaType.APPLICATION_OCTET_STREAM));
        }
        return response.body(file);
    }

    public record Selection(String projectId, String runId, Long expectedVersion) {}

    public record LinkRequest(String projectId, String url) {}
}
