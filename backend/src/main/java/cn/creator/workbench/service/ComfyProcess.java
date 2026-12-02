package cn.creator.workbench.service;

import com.google.gson.JsonParser;
import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Duration;
import java.util.Locale;
import java.util.Set;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.core.env.Environment;
import org.springframework.stereotype.Component;

/** 只管理已在本地登记的独立 Windows 实例。脚本启动和退出都在调度轮询之外执行。 */
@Component
class ComfyProcess {
    private static final Logger log = LoggerFactory.getLogger(ComfyProcess.class);
    private static final Set<String> WINDOWS_ENV = Set.of("SYSTEMROOT", "WINDIR", "SYSTEMDRIVE", "PATH",
            "PATHEXT", "COMSPEC", "PROGRAMFILES", "PROGRAMFILES(X86)", "PROGRAMDATA", "USERPROFILE",
            "APPDATA", "LOCALAPPDATA", "TEMP", "TMP", "HIP_PATH", "ROCM_PATH", "HIP_VISIBLE_DEVICES");
    private final Path root;
    private final Path runDirectory;
    private final int port;
    private Process starting;
    private Process stopping;
    private boolean readyForBatch;
    private long nextStopProbe = System.nanoTime();

    ComfyProcess(ComfyClient client, Environment environment) {
        boolean isolatedStorage = environment.getProperty("workbench.allow-local-workspace", Boolean.class, false);
        boolean enabled = environment.getProperty("workbench.comfy.manage-local", Boolean.class, !isolatedStorage);
        Path current = Path.of("").toAbsolutePath().normalize();
        root = Files.isRegularFile(current.resolve("scripts/start-comfyui-local.ps1")) ? current : current.getParent();
        runDirectory = enabled && System.getProperty("os.name").startsWith("Windows") && root != null
                && Files.isRegularFile(root.resolve("scripts/start-comfyui-local.ps1"))
                ? root.resolve(".run/comfyui-video") : null;
        port = client.port();
    }

    boolean configured() {
        if (runDirectory == null) return false;
        try {
            var config = JsonParser.parseString(Files.readString(runDirectory.resolve("launch.json"))).getAsJsonObject();
            return config.get("port").getAsInt() == port;
        } catch (IOException | RuntimeException e) {
            return false;
        }
    }

    boolean ready() throws IOException {
        if (!stopFinished()) return false;
        if (readyForBatch) return true;
        if (starting == null) {
            starting = run("start-comfyui-local.ps1", "-Registered");
            return false;
        }
        if (starting.isAlive()) return false;
        int exitCode = starting.exitValue();
        starting = null;
        if (exitCode != 0) throw new IOException("ComfyUI launch script exited with code " + exitCode);
        readyForBatch = true;
        return true;
    }

    void stopWhenIdle() {
        readyForBatch = false;
        if (starting != null && starting.isAlive()) return;
        starting = null;
        if (!stopFinished() || System.nanoTime() - nextStopProbe < 0
                || !Files.isRegularFile(runDirectory.resolve("process.json"))) return;
        // 外部队列仍有工作时，每隔几秒复查。下一批工作台任务会等退出检查结束后再投递。
        nextStopProbe = System.nanoTime() + Duration.ofSeconds(10).toNanos();
        try {
            stopping = run("stop-comfyui-local.ps1", "-IfIdle");
        } catch (IOException e) {
            log.warn("无法启动本机 ComfyUI 退出检查");
        }
    }

    private boolean stopFinished() {
        if (stopping == null) return true;
        if (stopping.isAlive()) return false;
        if (stopping.exitValue() != 0) {
            log.warn("本机 ComfyUI 退出检查失败，请查看 lifecycle.log");
        }
        stopping = null;
        return true;
    }

    private Process run(String script, String mode) throws IOException {
        var builder = new ProcessBuilder("powershell.exe", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass",
                "-File", root.resolve("scripts").resolve(script).toString(), "-Port", Integer.toString(port), mode)
                .directory(root.toFile()).redirectErrorStream(true)
                .redirectOutput(ProcessBuilder.Redirect.appendTo(runDirectory.resolve("lifecycle.log").toFile()));
        builder.environment().keySet().removeIf(key -> !WINDOWS_ENV.contains(key.toUpperCase(Locale.ROOT)));
        return builder.start();
    }
}
