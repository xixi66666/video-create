package cn.creator.workbench.service;

/*
 * 文件职责：项目级专家自动协作设置（expertAutomation）的校验与规范化。
 * 关键依赖：WorkspaceService（CREATE_PROJECT 与 SET_EXPERT_AUTOMATION 在同一工作区事务和版本 CAS 内调用）；
 *           BusinessException；Gson；进程环境变量 CREATOR_ENABLE_LIVE_MODELS / CREATOR_APPROVED_AGENT_MODELS。
 * 重要边界：
 *   1) 只持久化 {mode, paused, runMode, maxRuns} 四个字段；confirmLive 仅本次校验使用，绝不写入项目或工作区。
 *   2) 缺省或旧作品没有 expertAutomation 视为手动（MANUAL），load 不自动补写字段；新增作品可选项仅允许 SMART FIXTURE。
 *   3) LIVE 新启用、暂停后恢复、提高 maxRuns 或切换到有效 LIVE 时，需本次 confirmLive 严格为 true，
 *      且服务端 LIVE 开关开启、已授权模型白名单非空；暂停、关停或切回 FIXTURE 不需要。
 *   4) 示例作品或未进行中作品不能启用有效智能自动协作；校验失败不修改项目，存储不包含确认标记或隐私信息。
 */
import com.google.gson.*;

import java.util.*;

final class ExpertAutomationSettings {
    static final String PROJECT_FIELD = "expertAutomation";
    static final int DEFAULT_MAX_RUNS = 10;
    static final int MIN_MAX_RUNS = 1;
    static final int MAX_MAX_RUNS = 49;
    private static final Set<String> SETTING_FIELDS = Set.of("mode", "paused", "runMode", "maxRuns");
    private static final Set<String> COMMAND_FIELDS = Set.of("projectId", "mode", "paused", "runMode", "maxRuns", "confirmLive");
    private static final Set<String> MODES = Set.of("MANUAL", "SMART");
    private static final Set<String> RUN_MODES = Set.of("FIXTURE", "LIVE");

    private ExpertAutomationSettings() {}

    /**
     * 校验 CREATE_PROJECT 的可选 expertAutomation 对象。
     * 缺省或 null 返回 null（保持手动，不写入字段）；仅接受 SMART + FIXTURE。
     */
    static JsonObject fromCreateProject(JsonObject data) {
        if (data == null || !data.has(PROJECT_FIELD) || data.get(PROJECT_FIELD).isJsonNull()) return null;
        var value = data.get(PROJECT_FIELD);
        if (!value.isJsonObject()) throw bad("expertAutomation 须为对象");
        var input = value.getAsJsonObject();
        for (String key : input.keySet()) {
            if (!SETTING_FIELDS.contains(key)) throw bad("自动协作设置包含未知字段：" + key);
        }
        String mode = strictEnum(input, "mode", MODES);
        boolean paused = strictBoolean(input, "paused", true);
        String runMode = strictEnum(input, "runMode", RUN_MODES);
        int maxRuns = strictMaxRuns(input);
        if (!"SMART".equals(mode) || !"FIXTURE".equals(runMode)) {
            throw bad("创建作品时自动协作仅支持 SMART FIXTURE");
        }
        return normalized(mode, paused, runMode, maxRuns);
    }

    /** SET_EXPERT_AUTOMATION：按当前进程环境核对 LIVE 开关与白名单。 */
    static JsonObject apply(JsonObject project, JsonObject payload) {
        return apply(project, payload,
                System.getenv("CREATOR_ENABLE_LIVE_MODELS"),
                System.getenv("CREATOR_APPROVED_AGENT_MODELS"));
    }

    /** 可注入环境值的内部重载，供离线单测覆盖 LIVE 开关与白名单分支；不读取或写入真实凭据。 */
    static JsonObject apply(JsonObject project, JsonObject payload, String liveSwitch, String approvedModels) {
        if (project == null || payload == null) throw bad("命令参数无效");
        for (String key : payload.keySet()) {
            if (!COMMAND_FIELDS.contains(key)) throw bad("自动协作设置包含未知字段：" + key);
        }
        String mode = strictEnum(payload, "mode", MODES);
        boolean paused = strictBoolean(payload, "paused", true);
        String runMode = strictEnum(payload, "runMode", RUN_MODES);
        int maxRuns = strictMaxRuns(payload);
        boolean confirmLive = false;
        if (payload.has("confirmLive") && !payload.get("confirmLive").isJsonNull()) {
            confirmLive = strictBoolean(payload, "confirmLive", true);
        }

        // 仅有效启用（SMART 且未暂停）才禁止示例或未活动作品，暂停与关停保持可用。
        if ("SMART".equals(mode) && !paused) {
            if (sample(project)) throw conflict("示例作品不能启用自动专家协作");
            if (!active(project)) throw conflict("作品当前不是进行中，不能启用自动专家协作");
        }

        var previous = read(project);
        boolean nextEffectiveLive = "SMART".equals(mode) && !paused && "LIVE".equals(runMode);
        // 有效 LIVE 的启用/恢复/切换（此前非有效 LIVE）或提高累计上限都需要本次重新确认。
        boolean liveApprovalRequired = nextEffectiveLive
                && (!previous.effectiveLive() || maxRuns > previous.maxRuns());
        if (liveApprovalRequired) {
            if (!confirmLive) throw conflict("启用、恢复、提高上限或切换到 LIVE 自动协作须显式确认");
            if (!liveServiceReady(liveSwitch, approvedModels)) {
                throw conflict("服务端未开启 LIVE 模型调用或未配置已授权模型白名单，不能启用 LIVE 自动协作");
            }
        }

        var normalized = normalized(mode, paused, runMode, maxRuns);
        project.add(PROJECT_FIELD, normalized);
        return normalized;
    }

    /** 服务端 LIVE 门禁：开关只接受 true，白名单至少包含一个非空模型 ID。 */
    static boolean liveServiceReady(String liveSwitch, String approvedModels) {
        if (liveSwitch == null || !"true".equalsIgnoreCase(liveSwitch.trim())) return false;
        if (approvedModels == null) return false;
        for (String item : approvedModels.split(",")) {
            if (!item.trim().isEmpty()) return true;
        }
        return false;
    }

    /**
     * 作品转为 PAUSED/ABANDONED 或从非活动状态恢复 ACTIVE 时，自动暂停已启用的 LIVE 智能协作，
     * 防止仅恢复作品状态就隐式恢复计费；恢复 LIVE 仍须经专用命令显式确认并通过服务端开关校验。
     * 只处理结构完整的 SMART+LIVE 设置，不新增字段，也不改写手动或 FIXTURE 配置。
     */
    static void pauseLiveForInactiveProject(JsonObject project) {
        if (project == null) return;
        var value = project.get(PROJECT_FIELD);
        if (value == null || value.isJsonNull() || !value.isJsonObject()) return;
        var settings = value.getAsJsonObject();
        var mode = settings.get("mode");
        if (mode == null || !mode.isJsonPrimitive() || !mode.getAsJsonPrimitive().isString()
                || !"SMART".equals(mode.getAsString())) return;
        var runMode = settings.get("runMode");
        if (runMode == null || !runMode.isJsonPrimitive() || !runMode.getAsJsonPrimitive().isString()
                || !"LIVE".equals(runMode.getAsString())) return;
        var paused = settings.get("paused");
        if (paused == null || !paused.isJsonPrimitive() || !paused.getAsJsonPrimitive().isBoolean()) return;
        if (!paused.getAsBoolean()) settings.addProperty("paused", true);
    }

    private record PreviousSettings(String mode, boolean paused, String runMode, int maxRuns) {
        boolean effectiveLive() {
            return "SMART".equals(mode) && !paused && "LIVE".equals(runMode);
        }
    }

    // 旧数据或旧版本字段容错读取：缺失/异常字段按最保守的手动设置处理，不自动改写原项目。
    private static PreviousSettings read(JsonObject project) {
        var value = project.get(PROJECT_FIELD);
        if (value == null || value.isJsonNull() || !value.isJsonObject()) {
            return new PreviousSettings("MANUAL", true, "FIXTURE", DEFAULT_MAX_RUNS);
        }
        var stored = value.getAsJsonObject();
        String mode = storedString(stored, "mode");
        if (!MODES.contains(mode)) mode = "MANUAL";
        boolean paused = true;
        var pausedValue = stored.get("paused");
        if (pausedValue != null && pausedValue.isJsonPrimitive() && pausedValue.getAsJsonPrimitive().isBoolean()) {
            paused = pausedValue.getAsBoolean();
        }
        String runMode = storedString(stored, "runMode");
        if (!RUN_MODES.contains(runMode)) runMode = "FIXTURE";
        int maxRuns = DEFAULT_MAX_RUNS;
        try {
            var maxValue = stored.get("maxRuns");
            if (maxValue != null && maxValue.isJsonPrimitive() && maxValue.getAsJsonPrimitive().isNumber()) {
                int parsed = maxValue.getAsBigDecimal().intValueExact();
                if (parsed >= MIN_MAX_RUNS && parsed <= MAX_MAX_RUNS) maxRuns = parsed;
            }
        } catch (ArithmeticException | NumberFormatException ignored) { }
        return new PreviousSettings(mode, paused, runMode, maxRuns);
    }

    private static String storedString(JsonObject object, String key) {
        var value = object.get(key);
        if (value == null || value.isJsonNull() || !value.isJsonPrimitive() || !value.getAsJsonPrimitive().isString()) return "";
        return value.getAsString();
    }

    private static String strictEnum(JsonObject input, String key, Set<String> allowed) {
        var value = input.get(key);
        if (value == null || value.isJsonNull()) throw bad("请填写 " + key);
        if (!value.isJsonPrimitive() || !value.getAsJsonPrimitive().isString()) throw bad(key + " 格式无效");
        String text = value.getAsString();
        if (!allowed.contains(text)) throw bad(key + " 无效");
        return text;
    }

    private static boolean strictBoolean(JsonObject input, String key, boolean required) {
        var value = input.get(key);
        if (value == null || value.isJsonNull()) {
            if (required) throw bad("请填写 " + key);
            return false;
        }
        if (!value.isJsonPrimitive() || !value.getAsJsonPrimitive().isBoolean()) throw bad(key + " 须为布尔值");
        return value.getAsBoolean();
    }

    private static int strictMaxRuns(JsonObject input) {
        var value = input.get("maxRuns");
        if (value == null || value.isJsonNull()) return DEFAULT_MAX_RUNS;
        if (!value.isJsonPrimitive() || !value.getAsJsonPrimitive().isNumber()) throw bad("maxRuns 须为 1-49 的整数");
        int maxRuns;
        try {
            maxRuns = value.getAsBigDecimal().intValueExact();
        } catch (ArithmeticException | NumberFormatException error) {
            throw bad("maxRuns 须为 1-49 的整数");
        }
        if (maxRuns < MIN_MAX_RUNS || maxRuns > MAX_MAX_RUNS) throw bad("maxRuns 须为 1-49 的整数");
        return maxRuns;
    }

    private static JsonObject normalized(String mode, boolean paused, String runMode, int maxRuns) {
        var result = new JsonObject();
        result.addProperty("mode", mode);
        result.addProperty("paused", paused);
        result.addProperty("runMode", runMode);
        result.addProperty("maxRuns", maxRuns);
        return result;
    }

    private static boolean sample(JsonObject project) {
        var value = project.get("sample");
        return value != null && value.isJsonPrimitive() && value.getAsJsonPrimitive().isBoolean() && value.getAsBoolean();
    }

    private static boolean active(JsonObject project) {
        var value = project.get("status");
        if (value == null || value.isJsonNull()) return true;
        return value.isJsonPrimitive() && value.getAsJsonPrimitive().isString() && "ACTIVE".equals(value.getAsString());
    }

    private static BusinessException bad(String message) {
        return new BusinessException(400, message);
    }

    private static BusinessException conflict(String message) {
        return new BusinessException(409, message);
    }
}
