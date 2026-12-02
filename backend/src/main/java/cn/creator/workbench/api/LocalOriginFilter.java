package cn.creator.workbench.api;

/*
 * 文件职责：本机单用户版的请求来源限制过滤器（Host 校验 + 写请求 Origin 校验 + nosniff 响应头）。
 * 关键依赖：workbench.allowed-origins、workbench.test-instance-id 两个配置项。
 * 被谁调用：Spring Boot 过滤器链，作用于所有进入 Controller 的请求（含文件下载）。
 * 重要边界：
 *   1) 这不是身份认证：它只防 DNS 重绑定与跨站写请求，不能替代登录鉴权；
 *      服务仍必须只监听回环地址（server.address=127.0.0.1）。
 *   2) 只对非 GET/HEAD/OPTIONS 的请求校验 Origin；浏览器对简单 GET 不发送 Origin 头。
 *   3) 校验失败直接写 403 并终止链路，不进入业务层，也不返回 JSON，避免与业务错误混淆。
 *   4) 过滤器只读请求头、不改请求内容，可以安全地对同一请求重复执行。
 */
import jakarta.servlet.*;
import jakarta.servlet.http.*;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;
import org.springframework.web.filter.OncePerRequestFilter;
import java.io.IOException;
import java.util.*;

// 【为什么需要】仅绑定 127.0.0.1 并不能阻止 DNS 重绑定：恶意域名解析到本机后，
// 浏览器会把它当作同源站点读取本机接口，因此必须显式校验 Host，再对写请求校验 Origin。
/** 本地单用户版：限制 Host 与写请求来源；不等同于多用户身份认证。 */
@Component
public class LocalOriginFilter extends OncePerRequestFilter {
    // 允许的前端来源来自配置，逗号分隔；覆盖开发端口 5178/4178 与直接访问 8088 的场景。
    private final Set<String> allowed;
    // 测试实例标识：非空时回写响应头，便于自动化测试确认命中的是哪个实例；生产默认为空。
    @Value("${workbench.test-instance-id:}") private String testInstanceId="";
    /**
     * 构造器：一次性解析允许来源列表。
     *
     * @param origins 逗号分隔的完整来源（scheme://host:port）；这里不做去空格处理，
     *                因此配置项中不要留空格
     */
    public LocalOriginFilter(@Value("${workbench.allowed-origins}") String origins){allowed=new HashSet<>(Arrays.asList(origins.split(",")));}
    /**
     * 过滤器主体。
     *
     * @param request 当前请求
     * @param response 当前响应
     * @param chain 后续过滤器链
     *              <p>副作用：可能直接写出 403 并终止链路；放行时追加 X-Content-Type-Options 头。</p>
     */
    @Override protected void doFilterInternal(HttpServletRequest request,HttpServletResponse response,FilterChain chain)throws ServletException,IOException{
        if(!testInstanceId.isBlank())response.setHeader("X-Workbench-Test-Instance",testInstanceId);
        // 监听回环地址并不能阻止 DNS 重绑定；未经检查的 Host 可能让其他站点同源读取本机数据。
        String host=request.getHeader("Host");
        if(host==null)host=request.getServerName(); // HTTP/1.0 客户端可能没有 Host 头。
        // 正则只允许 localhost / 127.0.0.1 / ::1，且端口必须是纯数字；其余主机名一律拒绝，
        // 从而阻断「恶意域名 → 127.0.0.1」的 DNS 重绑定读请求。
        if(host==null||!host.toLowerCase(Locale.ROOT).matches("(?:localhost|127\\.0\\.0\\.1)(?::[0-9]{1,5})?|\\[::1\\](?::[0-9]{1,5})?|::1")){
            response.sendError(403,"请求主机未获允许");return;
        }
        // 写请求（POST/PUT/PATCH/DELETE）才校验 Origin；Origin 缺失（如 curl、同源表单提交）时放行，
        // 因为跨站请求必然带 Origin，真正的防护对象就是浏览器发起的跨站写操作。
        String origin=request.getHeader("Origin");
        if(!Set.of("GET","HEAD","OPTIONS").contains(request.getMethod())&&origin!=null&&!allowed.contains(origin)){response.sendError(403,"请求来源未获允许");return;}
        // nosniff：禁止浏览器把 JSON 或上传文件嗅探成其它可执行类型，配合 CSP 降低 XSS 面。
        response.setHeader("X-Content-Type-Options","nosniff");chain.doFilter(request,response);
    }
}
