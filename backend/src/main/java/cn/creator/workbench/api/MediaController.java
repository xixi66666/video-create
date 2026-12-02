package cn.creator.workbench.api;

/*
 * 文件职责：素材文件的统一上传与下载入口（/api/v1/files）。
 * 关键依赖：MediaService（落盘/入库/校验）、spring.servlet.multipart（单文件 50MB）。
 * 被谁调用：前端上传素材、生成任务回填候选、页面内预览与下载。
 * 重要边界：
 *   1) 上传只返回 fileRef（/api/v1/files/{id}）、sha256 与 size；字节内容落盘、元数据入库，
 *      客户端不能指定存储路径或最终文件名。
 *   2) 下载按白名单决定 inline 还是 attachment：图片/音视频可内联预览，其余强制下载，
 *      避免把未知类型当页面渲染。
 *   3) 同时下发 Content-Security-Policy: default-src 'none'; sandbox，把响应放进无脚本沙箱。
 *   4) 不受身份认证保护，仍由 LocalOriginFilter 限定为只接受本机 Host。
 */
import cn.creator.workbench.service.MediaService;
import com.google.gson.JsonObject;
import org.springframework.core.io.Resource;
import org.springframework.http.*;
import org.springframework.web.bind.annotation.*;
import org.springframework.web.multipart.MultipartFile;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.util.Set;

/**
 * 素材文件控制器：上传走 multipart，下载按 id 返回字节流。
 *
 * <p>Content-Disposition 用 UTF-8 编码文件名，兼容中文原始文件名。</p>
 */
@RestController
@RequestMapping("/api/v1/files")
public class MediaController {
    private final MediaService service;
    // 可安全内联展示的类型白名单；不在表内的（如 text/html、image/svg+xml、application/pdf）
    // 一律降级为 octet-stream + attachment 下载，防止同源脚本执行或插件渲染。
    private static final Set<String> INLINE=Set.of("image/png","image/jpeg","image/webp","image/gif","video/mp4","video/webm","audio/mpeg","audio/wav","audio/ogg");
    /** 构造器：MediaService 是唯一允许触碰素材存储目录的组件。 */
    public MediaController(MediaService service){this.service=service;}
    /**
     * 上传一个素材文件。
     *
     * @param file multipart 文件，大小上限由 spring.servlet.multipart 控制（50MB）
     * @return 统一响应，data 含 fileRef、sha256、size
     * @throws IOException 读流或落盘失败时抛出，由全局异常处理器转成 400
     *                     <p>副作用：写入素材目录并登记 media_file 记录。</p>
     */
    @PostMapping(consumes=MediaType.MULTIPART_FORM_DATA_VALUE,produces=MediaType.APPLICATION_JSON_VALUE)
    public String upload(@RequestParam("file")MultipartFile file)throws IOException{var record=service.save(file);var data=new JsonObject();data.addProperty("fileRef","/api/v1/files/"+record.getId());data.addProperty("sha256",record.getSha256());data.addProperty("size",record.getByteSize());return ApiController.ok(data);}
    /**
     * 按 id 下载或预览素材。
     *
     * @param id 服务端生成的素材 id（格式与存在性由 MediaService 校验）
     * @return 200 + 字节流；素材不存在时由服务层抛 404
     *         <p>响应组装约定：Content-Length 用库里记录的字节数；文件名以 UTF-8 回写；
     *         CSP sandbox 让浏览器把该响应当作独立沙箱文档，即使被直接打开也无法执行脚本。</p>
     *         <p>副作用：只读文件，不写库。</p>
     */
    @GetMapping("/{id}")
    public ResponseEntity<Resource> file(@PathVariable String id){var record=service.find(id);boolean inline=INLINE.contains(record.getMediaType());return ResponseEntity.ok().contentType(inline?MediaType.parseMediaType(record.getMediaType()):MediaType.APPLICATION_OCTET_STREAM).contentLength(record.getByteSize()).header(HttpHeaders.CONTENT_DISPOSITION,(inline?ContentDisposition.inline():ContentDisposition.attachment()).filename(record.getOriginalName(),StandardCharsets.UTF_8).build().toString()).header("Content-Security-Policy","default-src 'none'; sandbox").body(service.resource(record));}
}
