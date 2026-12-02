package cn.creator.workbench;

/*
 * 文件职责：Spring Boot 的 EnvironmentPostProcessor，在配置解析早期把「程序所在位置」换算成
 *           默认数据目录，并以 workbench.default-data-dir 属性交给 application.yml 引用。
 * 关键依赖：ApplicationHome（Spring Boot 的程序位置探测）、ConfigurableEnvironment。
 * 被谁调用：由 META-INF/spring.factories 的 EnvironmentPostProcessor 条目自动注册，在
 *           SpringApplication.run 的环境准备阶段执行，早于任何业务 Bean 创建；业务代码不要 new 它。
 * 重要边界：
 *   1) 只要显式设置了环境变量 CREATOR_DATA_DIR 就完全不介入，部署侧始终能覆盖默认值。
 *   2) 属性以 addLast 追加为最低优先级，绝不覆盖用户在配置文件或环境变量里给出的值。
 *   3) 只做只读探测（Files.isRegularFile），不创建目录、不写文件。
 *   4) 推断失败时抛 IllegalStateException 让启动直接失败，而不是静默回退到进程工作目录，
 *      避免把正式作品写进临时目录（参见 docs/30-workspace-storage.md）。
 *   5) 数据库与素材目录都派生自该路径：H2 文件为 data/workbench.mv.db，素材在 data/files。
 */
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Map;
import org.springframework.boot.EnvironmentPostProcessor;
import org.springframework.boot.SpringApplication;
import org.springframework.boot.system.ApplicationHome;
import org.springframework.core.env.ConfigurableEnvironment;
import org.springframework.core.env.MapPropertySource;

// 【行为约定】只认一个显式开关 CREATOR_DATA_DIR；其余场景都靠程序位置推断，保证 IDE 运行、
// java -jar 运行、打包后部署三种方式默认落到同一个 backend/data 目录。
/** 根据程序位置确定默认数据目录，避免启动工作目录改变数据源。 */
public class WorkbenchDataDirectory implements EnvironmentPostProcessor {
    /**
     * 环境准备回调：必要时向环境追加默认数据目录属性。
     *
     * @param environment 即将生效的可配置环境，允许追加 PropertySource；本方法只追加不修改
     * @param application 当前应用实例，本实现不读取其状态
     *                    <p>副作用：注入名为 workbenchDataDirectory 的 MapPropertySource，
     *                    其中只有 workbench.default-data-dir 一个键（路径分隔符统一替换为 '/'）。
     *                    已配置 CREATOR_DATA_DIR 时直接返回，环境保持原样。</p>
     * @throws IllegalStateException 程序位置无法推断且用户未显式配置目录时抛出，属于启动期硬失败
     */
    @Override
    public void postProcessEnvironment(ConfigurableEnvironment environment, SpringApplication application) {
        String configured = environment.getProperty("CREATOR_DATA_DIR");
        if (configured != null && !configured.isBlank()) return;
        var source = new ApplicationHome(WorkbenchApplication.class).getSource();
        Path location;
        // 位置来源有两条：JAR 部署用 ApplicationHome（能拿到 jar 文件本身），
        // IDE / 单元测试里 code source 是 target/classes，getSource() 可能为 null，需回退到保护域。
        try {
            // IDE 和测试中的 classes 目录不是 JAR，ApplicationHome 可能返回 null。
            location = source != null ? source.toPath()
                    : Path.of(WorkbenchApplication.class.getProtectionDomain().getCodeSource().getLocation().toURI());
        } catch (Exception e) {
            throw new IllegalStateException("无法确定应用位置，请设置 CREATOR_DATA_DIR", e);
        }
        Path data = resolve(location);
        // addLast：作为兜底属性优先级最低，application.yml 里写死的路径或环境变量都能覆盖它。
        environment.getPropertySources().addLast(new MapPropertySource("workbenchDataDirectory",
                Map.of("workbench.default-data-dir", data.toString().replace('\\', '/'))));
    }

    /**
     * 从程序位置向上定位 backend 模块，并返回其下的 data 目录。
     *
     * @param source 程序位置（JAR 文件或 classes 目录），不能为 null
     * @return backend/data 或 上级目录/backend/data 的绝对路径；JAR 部署且找不到源码树时
     *         返回 JAR 同级的 data 目录
     * @throws IllegalStateException 一直遍历到文件系统根仍未发现 backend 标记，且不是 JAR 部署时
     *         <p>纯函数：只读文件系统，不创建目录、不修改环境。</p>
     */
    static Path resolve(Path source) {
        Path absolute = source.toAbsolutePath().normalize();
        boolean jar = absolute.getFileName().toString().endsWith(".jar");
        Path directory = jar ? absolute.getParent() : absolute;
        // 由近及远逐级向上：先判断自身是否是 backend（在 backend 目录内运行），
        // 再看它的 backend 子目录（在仓库根或 IDE 模块根运行），两条判断的顺序不能互换。
        for (Path current = directory; current != null; current = current.getParent()) {
            if (isBackend(current)) return current.resolve("data");
            if (isBackend(current.resolve("backend"))) return current.resolve("backend/data");
        }
        // JAR 无法回溯到源码树时的兜底：放在 jar 同级 data 目录，便于整包搬迁。
        if (jar && directory != null) return directory.resolve("data");
        throw new IllegalStateException("无法定位 backend 目录，请设置 CREATOR_DATA_DIR");
    }

    /**
     * 判断目录是否为后端模块根。
     *
     * @param path 待检查目录，允许不存在（此时返回 false）
     * @return 同时存在 pom.xml 与入口类源文件时为 true
     *         <p>用两个标记文件共同确认而不是只看 pom.xml，避免把前端或其它 Maven 模块误判成 backend。</p>
     */
    private static boolean isBackend(Path path) {
        return Files.isRegularFile(path.resolve("pom.xml")) && Files.isRegularFile(path.resolve(
                "src/main/java/cn/creator/workbench/WorkbenchApplication.java"));
    }
}
