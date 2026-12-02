package cn.creator.workbench;

/*
 * 文件职责：后端进程的启动入口与框架装配点（Spring Boot + MyBatis + 定时任务）。
 * 关键依赖：spring-boot-starter-web（内嵌 Tomcat）、mybatis-spring 的 @MapperScan、
 *           spring-context 的 @EnableScheduling；数据目录由 WorkbenchDataDirectory 提前注入。
 * 被谁调用：仅由 JVM 在本机启动时调用 main；集成测试通过 @SpringBootTest 复用同一配置类。
 * 重要边界：
 *   1) 本类不写任何业务初始化逻辑：建表由 spring.sql.init 执行 schema*.sql，
 *      示例数据导入与旧 JSON 迁移由 WorkspaceStore.bootstrap() 幂等完成。
 *   2) 默认只监听 127.0.0.1:8088（见 application.yml），配合 LocalOriginFilter 构成单用户本机边界，
 *      它不是多用户身份认证，不能直接暴露到公网。
 *   3) 命令行参数（--server.port 等）优先级高于 application.yml，便于调试多个实例。
 */
import org.springframework.boot.SpringApplication;
import org.springframework.boot.autoconfigure.SpringBootApplication;
import org.mybatis.spring.annotation.MapperScan;

/**
 * 工作台后端启动类。
 *
 * <p>三个注解的分工：@SpringBootApplication 开启自动配置并扫描 cn.creator.workbench 包；
 * @EnableScheduling 打开定时任务调度，供媒体任务轮询、Agent 运行投递等后台任务使用；
 * @MapperScan 声明 Mapper 接口所在包，因此 Mapper 接口本身不必再标注 @Mapper
 * （例如 WorkspaceMapper 依赖 resources/mapper 下的 XML 映射，就没有标 @Mapper）。</p>
 */
@SpringBootApplication
@org.springframework.scheduling.annotation.EnableScheduling
@MapperScan("cn.creator.workbench.persistence")
public class WorkbenchApplication {
    /**
     * 进程入口：启动内嵌容器并完成全部 Bean 初始化。
     *
     * @param args 命令行参数，可覆盖配置文件中的同名项（如 --server.port、--spring.profiles.active），
     *             允许为空数组
     *             <p>副作用：创建数据源连接池、启动 Web 容器与调度线程，并注册 JVM 关闭钩子。
     *             启动期失败（端口占用、数据库不可达、classpath 资源缺失）会抛出异常并终止进程，
     *             不会以半启动状态继续对外服务。</p>
     */
    public static void main(String[] args) { SpringApplication.run(WorkbenchApplication.class, args); }
}
