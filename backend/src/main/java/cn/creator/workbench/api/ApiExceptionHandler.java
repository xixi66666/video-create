package cn.creator.workbench.api;

/*
 * 文件职责：把服务层与解析层抛出的异常统一转换成与成功响应同构的 JSON 错误体。
 * 关键依赖：BusinessException（携带业务状态码）、Gson。
 * 被谁调用：Spring MVC 的异常处理链自动调用，覆盖全部 @RestController。
 * 重要边界：
 *   1) 只回显业务消息；NPE、算术异常、JSON 解析异常等一律折叠成固定的 400 文案，
 *      避免把内部实现细节或堆栈暴露给浏览器。
 *   2) 409 专用于版本/状态冲突，前端据此提示「刷新后重试」，不能并入通用 400。
 *   3) 上传超限（MaxUploadSizeExceededException）在容器层抛出，必须在这里转成 413，
 *      否则响应格式与其它接口不一致，前端解析会失败。
 *   4) 本类只做映射：不记日志、不改状态、不重试。
 */
import cn.creator.workbench.service.BusinessException;
import com.google.gson.*;
import org.springframework.http.*;
import org.springframework.web.bind.annotation.*;
import org.springframework.web.multipart.MaxUploadSizeExceededException;
import java.util.UUID;

/**
 * 全局异常处理器：保证所有失败响应都带 {code,message,data:null,requestId}。
 *
 * <p>code 只有两个取值：VERSION_OR_STATE_CONFLICT（HTTP 409）与 REQUEST_ERROR（其它非成功状态），
 * 前端按 HTTP 状态码 + code 组合判断即可，不需要解析 message 文本。</p>
 */
@RestControllerAdvice
public class ApiExceptionHandler {
    /** 业务异常：保留服务层给定的状态码与中文提示，是唯一允许回显原始 message 的分支。 */
    @ExceptionHandler(BusinessException.class)
    public ResponseEntity<String> business(BusinessException e){return error(e.getStatus(),e.getMessage());}
    /**
     * 输入/解析类运行时异常：统一按 400 处理。
     *
     * <p>这些异常的 message 可能包含内部类名或字段路径，因此固定替换为通用文案，
     * 具体原因需要查服务端日志而不是回给浏览器。</p>
     */
    @ExceptionHandler({IllegalArgumentException.class,IllegalStateException.class,UnsupportedOperationException.class,NullPointerException.class,ArithmeticException.class,JsonParseException.class})
    public ResponseEntity<String> invalid(RuntimeException e){return error(400,"请求格式或字段类型无效，请检查输入。");}
    /** 上传体积超限：容器在进入 Controller 之前抛出，这里统一转成 413 并给出上限说明。 */
    @ExceptionHandler(MaxUploadSizeExceededException.class)
    public ResponseEntity<String> upload(){return error(413,"单个素材文件最大 50MB。");}
    // 统一错误体：data 固定为 null；requestId 让用户报障时能定位到单次请求。
    // 409 之外的失败一律用 REQUEST_ERROR，前端因此不需要枚举大量错误码。
    private ResponseEntity<String> error(int status,String message){var body=new JsonObject();body.addProperty("code",status==409?"VERSION_OR_STATE_CONFLICT":"REQUEST_ERROR");body.addProperty("message",message);body.add("data",JsonNull.INSTANCE);body.addProperty("requestId",UUID.randomUUID().toString());return ResponseEntity.status(status).contentType(MediaType.APPLICATION_JSON).body(body.toString());}
}
