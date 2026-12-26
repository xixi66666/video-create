package cn.creator.workbench.service;

import cn.creator.workbench.persistence.MediaRecord;
import cn.creator.workbench.persistence.MusicJobMapper;
import cn.creator.workbench.persistence.MusicJobRecord;
import com.google.gson.JsonArray;
import com.google.gson.JsonObject;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.dao.DataAccessException;
import org.springframework.stereotype.Service;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.TransactionException;
import org.springframework.transaction.support.TransactionTemplate;

import java.io.IOException;
import java.io.UncheckedIOException;
import java.nio.charset.StandardCharsets;
import java.time.Instant;
import java.time.ZoneOffset;
import java.time.format.DateTimeFormatter;
import java.util.Arrays;
import java.util.Locale;
import java.util.UUID;
import java.util.concurrent.atomic.AtomicLong;
import java.util.regex.Pattern;

/**
 * 本机 ACE-Step 音乐生成任务服务。
 *
 * <p>POST 先校验并落库 PENDING，再提交 Worker；GET 详情按任务查询刷新状态，成功后经
 * MediaService 将音频原件写入素材库同一事务内标记 SUCCEEDED；不自动 ADD_ASSET、
 * 不修改作品节点或 MiMo。所有 Worker 交互都带超时；暂时断线、超时或服务不可用时
 * 保留 RUNNING/COLLECTING 状态与原 Worker 任务编号并写入重试提示，不回退重提生成；
 * 明确失败、拒绝或无效响应才写入 FAILED。</p>
 */
@Service
public class MusicService {
    private static final Logger LOG = LoggerFactory.getLogger(MusicService.class);
    private static final Pattern PROJECT_ID = Pattern.compile("[A-Za-z0-9_-]{1,90}");
    private static final Pattern JOB_ID = Pattern.compile("[A-Za-z0-9_-]{1,100}");
    private static final Pattern SHA256 = Pattern.compile("[a-f0-9]{64}");
    private static final DateTimeFormatter TIMESTAMP = DateTimeFormatter.ofPattern("yyyy-MM-dd'T'HH:mm:ss.SSSSSS'Z'").withZone(ZoneOffset.UTC);
    private static final AtomicLong LAST_TIMESTAMP = new AtomicLong();
    private static final int MESSAGE_LIMIT = 500;
    private static final int MAX_AUDIO_BYTES = 50 * 1024 * 1024;
    private static final String AUDIO_TYPE = "audio/mpeg";

    private final MusicJobMapper jobs;
    private final WorkspaceService workspace;
    private final MediaService media;
    private final MusicWorkerClient worker;
    private final TransactionTemplate transactions;
    private final Object[] locks = new Object[64];

    public MusicService(MusicJobMapper jobs, WorkspaceService workspace, MediaService media,
                        MusicWorkerClient worker, PlatformTransactionManager transactionManager) {
        this.jobs = jobs;
        this.workspace = workspace;
        this.media = media;
        this.worker = worker;
        this.transactions = new TransactionTemplate(transactionManager);
        Arrays.setAll(locks, index -> new Object());
    }

    public JsonObject health() {
        return worker.health();
    }

    public JsonArray list(String projectId) {
        requireProjectId(projectId);
        workspace.requireProject(projectId);
        var result = new JsonArray();
        for (var job : jobs.byProject(projectId)) result.add(summary(job));
        return result;
    }

    public JsonObject create(JsonObject body) {
        var request = validateCreate(body);
        if (!worker.configured()) {
            throw new BusinessException(503, "本机音乐 Worker 未配置或未启用，无法创建音乐任务");
        }
        workspace.requireProject(request.projectId());
        String id = "music_" + UUID.randomUUID().toString().toLowerCase(Locale.ROOT);
        String at = now();
        var record = new MusicJobRecord();
        record.setId(id);
        record.setProjectId(request.projectId());
        record.setPrompt(request.prompt());
        record.setLyrics(request.lyrics());
        record.setInstrumental(request.instrumental());
        record.setDurationSeconds(request.duration());
        record.setState("PENDING");
        record.setMessage("已受理，等待提交本机音乐 Worker");
        record.setCreatedAt(at);
        record.setUpdatedAt(at);
        // 先提交任务记录，再调用本机 Worker；Worker 调用失败不会留下未记录的任务。
        transactions.executeWithoutResult(status -> jobs.insert(record));
        synchronized (lockFor(id)) {
            var current = jobs.find(id);
            if (current != null && "PENDING".equals(current.getState())) submitPending(current);
            return summary(require(id));
        }
    }

    public JsonObject detail(String id, String projectId) {
        requireJobId(id);
        requireProjectId(projectId);
        workspace.requireProject(projectId);
        synchronized (lockFor(id)) {
            var job = jobs.find(id);
            if (job == null || !projectId.equals(job.getProjectId())) {
                throw new BusinessException(404, "音乐任务不存在");
            }
            if (terminal(job.getState()) || !worker.configured()) return summary(job);
            switch (job.getState()) {
                case "PENDING" -> {
                    try {
                        submitPending(job);
                    } catch (BusinessException e) {
                        // 提交失败已写入任务记录，详情查询返回 FAILED 状态与原因。
                    }
                }
                case "SUBMITTING" -> fail(job.getId(), "SUBMITTING",
                        "上次提交被中断，无法确认本机音乐 Worker 是否受理；请重新创建音乐任务");
                case "RUNNING" -> refreshRunning(job);
                case "COLLECTING" -> collect(job.getId(), job.getWorkerJobId());
                default -> fail(job.getId(), job.getState(), "任务状态异常，请重新创建音乐任务");
            }
            return summary(require(id));
        }
    }

    private void submitPending(MusicJobRecord job) {
        String id = job.getId();
        if (jobs.claimSubmit(id, "正在提交本机音乐 Worker", now()) != 1) return;
        var parameters = new JsonObject();
        parameters.addProperty("prompt", job.getPrompt());
        parameters.addProperty("lyrics", job.getLyrics());
        parameters.addProperty("instrumental", job.isInstrumental());
        parameters.addProperty("duration", job.getDurationSeconds());
        String workerJobId;
        try {
            workerJobId = worker.submit(parameters);
        } catch (BusinessException e) {
            String message = reason("提交音乐任务失败：", e.getMessage(), "提交音乐任务失败");
            fail(id, "SUBMITTING", message);
            throw new BusinessException(e.getStatus() >= 400 ? e.getStatus() : 503, message);
        } catch (RuntimeException e) {
            String message = "提交音乐任务失败，请检查本机音乐 Worker 是否可用";
            fail(id, "SUBMITTING", message);
            throw new BusinessException(503, message);
        }
        if (!MusicWorkerClient.isValidJobId(workerJobId)) {
            String message = "提交音乐任务失败：本机音乐 Worker 返回的任务编号无效";
            fail(id, "SUBMITTING", message);
            throw new BusinessException(503, message);
        }
        int updated = 0;
        try {
            updated = jobs.submitted(id, workerJobId, "已提交本机音乐 Worker，正在生成", now());
        } catch (RuntimeException e) {
            LOG.warn("无法保存音乐 Worker 任务编号 {}: {}", id, e.getMessage());
        }
        if (updated != 1) {
            String message = "提交结果无法保存，本机音乐 Worker 可能已受理；请核对后重新创建任务";
            fail(id, "SUBMITTING", message);
            throw new BusinessException(503, message);
        }
    }

    private void refreshRunning(MusicJobRecord job) {
        String id = job.getId();
        String workerJobId = job.getWorkerJobId();
        if (!MusicWorkerClient.isValidJobId(workerJobId)) {
            fail(id, "RUNNING", "任务缺少有效的本机音乐 Worker 编号，无法查询生成结果");
            return;
        }
        JsonObject state;
        try {
            state = worker.status(workerJobId);
        } catch (BusinessException e) {
            if (MusicWorkerClient.retryable(e)) {
                keepRetryable(id, "RUNNING", reason(
                        "查询暂时失败，任务保持运行中，下次刷新自动重试：",
                        e.getMessage(), "查询暂时失败，任务保持运行中，下次刷新自动重试"));
            } else {
                fail(id, "RUNNING", reason("查询音乐生成状态失败：", e.getMessage(), "查询音乐生成状态失败"));
            }
            return;
        } catch (RuntimeException e) {
            keepRetryable(id, "RUNNING", "查询本机音乐 Worker 暂时异常，任务保持运行中，下次刷新自动重试");
            return;
        }
        String status = optionalText(state, "status");
        String message = optionalText(state, "message");
        if (status.isEmpty()) {
            fail(id, "RUNNING", "本机音乐 Worker 返回了无效的任务状态");
            return;
        }
        switch (status) {
            case "RUNNING" -> {
                String text = message.isBlank() ? "本机音乐 Worker 正在生成" : message;
                try {
                    jobs.updateMessage(id, "RUNNING", clean(text, "本机音乐 Worker 正在生成"), now());
                } catch (RuntimeException e) {
                    LOG.warn("无法更新音乐任务进度 {}: {}", id, e.getMessage());
                }
            }
            case "FAILED" -> fail(id, "RUNNING", message.isBlank() ? "本机音乐 Worker 生成失败" : message);
            case "SUCCEEDED" -> {
                if (jobs.claimCollect(id, "音乐生成完成，正在保存原件", now()) == 1) collect(id, workerJobId);
            }
            default -> fail(id, "RUNNING", "本机音乐 Worker 返回了无效的任务状态");
        }
    }

    private void collect(String jobId, String workerJobId) {
        if (!MusicWorkerClient.isValidJobId(workerJobId)) {
            fail(jobId, "COLLECTING", "任务缺少有效的本机音乐 Worker 编号，无法回收音频原件");
            return;
        }
        byte[] bytes;
        try {
            bytes = worker.audio(workerJobId);
        } catch (BusinessException e) {
            if (MusicWorkerClient.retryable(e)) {
                keepRetryable(jobId, "COLLECTING", reason(
                        "下载暂时失败，已保留 Worker 任务编号，下次刷新自动重试：",
                        e.getMessage(), "下载暂时失败，已保留 Worker 任务编号，下次刷新自动重试"));
            } else {
                fail(jobId, "COLLECTING", reason("下载音乐原件失败：", e.getMessage(), "下载音乐原件失败"));
            }
            return;
        } catch (RuntimeException e) {
            keepRetryable(jobId, "COLLECTING", "下载音乐原件暂时异常，已保留 Worker 任务编号，下次刷新自动重试");
            return;
        }
        if (bytes.length == 0) {
            fail(jobId, "COLLECTING", "下载音乐原件失败：音频内容为空");
            return;
        }
        if (bytes.length > MAX_AUDIO_BYTES) {
            fail(jobId, "COLLECTING", "下载音乐原件失败：音频超过 50MB 上限");
            return;
        }
        String fileId = UUID.nameUUIDFromBytes(("music:" + jobId).getBytes(StandardCharsets.UTF_8)).toString();
        String fileRef = "/api/v1/files/" + fileId;
        try {
            transactions.executeWithoutResult(status -> {
                var current = jobs.find(jobId);
                if (current == null || !"COLLECTING".equals(current.getState())) {
                    throw new BusinessException(409, "任务状态已变化，放弃重复保存音乐原件");
                }
                MediaRecord record;
                try {
                    record = media.saveGeneratedAudio(bytes, fileId);
                } catch (IOException e) {
                    throw new UncheckedIOException(e);
                }
                if (record.getByteSize() != bytes.length || record.getSha256() == null
                        || !SHA256.matcher(record.getSha256()).matches()) {
                    throw new BusinessException(409, "音乐原件保存校验失败");
                }
                if (jobs.succeed(jobId, fileId, fileRef, record.getSha256(), record.getByteSize(),
                        "音乐生成完成，原件已入库；请使用素材命令绑定作品", now()) != 1) {
                    throw new BusinessException(409, "任务状态已变化，放弃重复完成音乐任务");
                }
            });
        } catch (RuntimeException error) {
            MusicJobRecord latest;
            try {
                latest = jobs.find(jobId);
            } catch (RuntimeException lookupError) {
                LOG.warn("无法读取音乐任务状态 {}: {}", jobId, lookupError.getMessage());
                return;
            }
            if (latest == null || !"COLLECTING".equals(latest.getState())) return;
            String detail = failureDetail(error);
            if (retryableStorageFailure(error)) {
                keepRetryable(jobId, "COLLECTING", reason(
                        "保存音乐原件暂时失败，已保留生成结果，下次刷新自动重试：",
                        detail, "保存音乐原件暂时失败，已保留生成结果，下次刷新自动重试"));
            } else {
                fail(jobId, "COLLECTING", reason("保存音乐原件失败：", detail, "保存音乐原件失败"));
            }
        }
    }

    private void keepRetryable(String id, String expectedState, String message) {
        try {
            jobs.updateMessage(id, expectedState,
                    clean(message, "本机音乐 Worker 暂时不可用，任务已保留，将在下次刷新时重试"), now());
        } catch (RuntimeException e) {
            LOG.warn("无法记录音乐任务重试提示 {}: {}", id, e.getMessage());
        }
    }

    private static boolean retryableStorageFailure(RuntimeException error) {
        if (error instanceof BusinessException business) return MusicWorkerClient.retryable(business);
        return error instanceof UncheckedIOException
                || error instanceof DataAccessException
                || error instanceof TransactionException;
    }

    private static String failureDetail(RuntimeException error) {
        if (error instanceof BusinessException) return error.getMessage();
        if (error instanceof UncheckedIOException && error.getCause() != null) return error.getCause().getMessage();
        if (error instanceof DataAccessException || error instanceof TransactionException) return "数据库暂不可用";
        return "音乐原件保存异常";
    }

    private void fail(String id, String expectedState, String message) {
        try {
            jobs.fail(id, expectedState, clean(message, "音乐任务失败"), now());
        } catch (RuntimeException e) {
            LOG.warn("无法记录音乐任务失败状态 {}: {}", id, e.getMessage());
        }
    }

    private MusicJobRecord require(String id) {
        var job = jobs.find(id);
        if (job == null) throw new BusinessException(404, "音乐任务不存在");
        return job;
    }

    private Object lockFor(String id) {
        return locks[(id.hashCode() & 0x7fffffff) % locks.length];
    }

    private static boolean terminal(String state) {
        return "SUCCEEDED".equals(state) || "FAILED".equals(state);
    }

    private JsonObject summary(MusicJobRecord job) {
        var result = new JsonObject();
        result.addProperty("id", job.getId());
        result.addProperty("projectId", job.getProjectId());
        result.addProperty("prompt", job.getPrompt());
        result.addProperty("duration", job.getDurationSeconds() == null ? 0 : job.getDurationSeconds());
        result.addProperty("instrumental", job.isInstrumental());
        String status = publicStatus(job.getState());
        result.addProperty("status", status);
        result.addProperty("message", job.getMessage() == null ? "" : job.getMessage());
        if ("SUCCEEDED".equals(status)) {
            result.addProperty("fileRef", job.getFileRef());
            result.addProperty("sha256", job.getSha256());
            result.addProperty("size", job.getByteSize() == null ? 0L : job.getByteSize());
            result.addProperty("type", AUDIO_TYPE);
        }
        return result;
    }

    private static String publicStatus(String state) {
        return switch (state == null ? "" : state) {
            case "PENDING", "SUBMITTING" -> "PENDING";
            case "SUCCEEDED" -> "SUCCEEDED";
            case "FAILED" -> "FAILED";
            default -> "RUNNING";
        };
    }

    private static MusicRequest validateCreate(JsonObject body) {
        if (body == null) throw bad("请求体必须为对象");
        String projectId = requiredString(body, "projectId", 90);
        if (!PROJECT_ID.matcher(projectId).matches()) throw bad("作品编号无效");
        String prompt = requiredString(body, "prompt", 1000);
        if (prompt.trim().isEmpty()) throw bad("prompt 不能为空");
        var instrumentalValue = body.get("instrumental");
        if (instrumentalValue == null || !instrumentalValue.isJsonPrimitive()
                || !instrumentalValue.getAsJsonPrimitive().isBoolean()) {
            throw bad("instrumental 必须为布尔值");
        }
        boolean instrumental = instrumentalValue.getAsBoolean();
        String lyrics = optionalLyrics(body, 3000);
        if (instrumental) {
            if (!lyrics.isEmpty()) throw bad("纯音乐时 lyrics 须为空");
        } else if (lyrics.trim().isEmpty()) {
            throw bad("非纯音乐时 lyrics 必填");
        }
        var durationValue = body.get("duration");
        if (durationValue == null || !durationValue.isJsonPrimitive() || !durationValue.getAsJsonPrimitive().isNumber()) {
            throw bad("duration 须为整数秒");
        }
        long duration;
        try {
            var decimal = durationValue.getAsBigDecimal().stripTrailingZeros();
            if (decimal.scale() > 0) throw new ArithmeticException();
            duration = decimal.longValueExact();
        } catch (RuntimeException e) {
            throw bad("duration 须为整数秒");
        }
        if (duration < 10 || duration > 180) throw bad("duration 须在 10 至 180 秒之间");
        return new MusicRequest(projectId, prompt, lyrics, instrumental, (int) duration);
    }

    private static String requiredString(JsonObject body, String key, int max) {
        var value = body.get(key);
        if (value == null || value.isJsonNull() || !value.isJsonPrimitive() || !value.getAsJsonPrimitive().isString()) {
            throw bad("缺少或无效的 " + key);
        }
        String text = value.getAsString();
        if (text.length() > max) throw bad(key + " 超过最大长度 " + max);
        return text;
    }

    private static String optionalLyrics(JsonObject body, int max) {
        var value = body.get("lyrics");
        if (value == null || value.isJsonNull()) return "";
        if (!value.isJsonPrimitive() || !value.getAsJsonPrimitive().isString()) throw bad("lyrics 必须为字符串");
        String text = value.getAsString();
        if (text.length() > max) throw bad("lyrics 超过最大长度 " + max);
        return text;
    }

    private static String optionalText(JsonObject object, String key) {
        var value = object == null ? null : object.get(key);
        if (value == null || value.isJsonNull() || !value.isJsonPrimitive() || !value.getAsJsonPrimitive().isString()) return "";
        return value.getAsString();
    }

    private static String requireProjectId(String projectId) {
        if (projectId == null || projectId.isBlank()) throw bad("缺少 projectId");
        if (!PROJECT_ID.matcher(projectId).matches()) throw bad("作品编号无效");
        return projectId;
    }

    private static String requireJobId(String id) {
        if (id == null || !JOB_ID.matcher(id).matches()) throw bad("音乐任务编号无效");
        return id;
    }

    private static String reason(String prefix, String detail, String fallback) {
        String suffix = detail == null ? "" : detail.trim();
        return clean(suffix.isEmpty() ? fallback : prefix + suffix, fallback);
    }

    private static String clean(String raw, String fallback) {
        return MusicWorkerClient.clean(raw, fallback);
    }

    private static BusinessException bad(String message) {
        return new BusinessException(400, message);
    }

    private static String now() {
        Instant instant = Instant.now();
        long micros = instant.getEpochSecond() * 1_000_000L + instant.getNano() / 1000L;
        long value = LAST_TIMESTAMP.updateAndGet(previous -> Math.max(previous + 1, micros));
        return TIMESTAMP.format(Instant.ofEpochSecond(value / 1_000_000L, (value % 1_000_000L) * 1000L));
    }

    private record MusicRequest(String projectId, String prompt, String lyrics, boolean instrumental, int duration) {
    }
}
