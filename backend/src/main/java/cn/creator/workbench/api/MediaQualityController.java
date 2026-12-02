package cn.creator.workbench.api;

import cn.creator.workbench.service.MediaQualityService;
import cn.creator.workbench.service.WorkspaceService;
import org.springframework.http.MediaType;
import org.springframework.web.bind.annotation.*;

@RestController
@RequestMapping(value = "/api/v1/media-quality", produces = MediaType.APPLICATION_JSON_VALUE)
public class MediaQualityController {
    private final WorkspaceService workspace;
    private final MediaQualityService quality;

    public MediaQualityController(WorkspaceService workspace, MediaQualityService quality) {
        this.workspace = workspace;
        this.quality = quality;
    }

    @GetMapping("/timeline")
    public String timeline(@RequestParam String projectId) {
        return ApiController.ok(workspace.reviewTimeline(projectId));
    }

    @PostMapping("/measure")
    public String measure(@RequestParam String projectId,@RequestParam String nodeId,@RequestParam String assetId,@RequestParam long expectedVersion) {
        var report=quality.inspect(workspace.load(),projectId,assetId,"N28".equals(nodeId));
        return ApiController.ok(workspace.recordMeasurement(projectId,nodeId,report,expectedVersion));
    }

    @PostMapping
    public String inspect(@RequestParam String projectId, @RequestParam String assetId) {
        return ApiController.ok(quality.inspect(workspace.load(), projectId, assetId));
    }
}
