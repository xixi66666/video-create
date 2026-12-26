package cn.creator.workbench.persistence;

/**
 * music_generation_job 表的一行：一次本机 ACE-Step 音乐生成任务的持久记录。
 *
 * <p>内部 state 取值：PENDING（已落库待提交）、SUBMITTING（正在提交 Worker，结果未定）、
 * RUNNING（Worker 已受理）、COLLECTING（Worker 已完成，正在保存音频原件）、SUCCEEDED、FAILED。
 * 对外 Job.status 只暴露 PENDING/RUNNING/SUCCEEDED/FAILED，由 MusicService 映射。</p>
 */
public class MusicJobRecord {
    private String id;
    private String projectId;
    private String prompt;
    private String lyrics;
    private boolean instrumental;
    private Integer durationSeconds;
    private String state;
    private String message;
    private String workerJobId;
    private String fileId;
    private String fileRef;
    private String sha256;
    private Long byteSize;
    private String createdAt;
    private String updatedAt;

    public String getId() { return id; }
    public void setId(String value) { id = value; }
    public String getProjectId() { return projectId; }
    public void setProjectId(String value) { projectId = value; }
    public String getPrompt() { return prompt; }
    public void setPrompt(String value) { prompt = value; }
    public String getLyrics() { return lyrics; }
    public void setLyrics(String value) { lyrics = value; }
    public boolean isInstrumental() { return instrumental; }
    public void setInstrumental(boolean value) { instrumental = value; }
    public Integer getDurationSeconds() { return durationSeconds; }
    public void setDurationSeconds(Integer value) { durationSeconds = value; }
    public String getState() { return state; }
    public void setState(String value) { state = value; }
    public String getMessage() { return message; }
    public void setMessage(String value) { message = value; }
    /** 本机音乐 Worker 返回的任务编号（满足 [A-Za-z0-9_-]{1,128}），未受理时为 null。 */
    public String getWorkerJobId() { return workerJobId; }
    public void setWorkerJobId(String value) { workerJobId = value; }
    public String getFileId() { return fileId; }
    public void setFileId(String value) { fileId = value; }
    public String getFileRef() { return fileRef; }
    public void setFileRef(String value) { fileRef = value; }
    public String getSha256() { return sha256; }
    public void setSha256(String value) { sha256 = value; }
    public Long getByteSize() { return byteSize; }
    public void setByteSize(Long value) { byteSize = value; }
    public String getCreatedAt() { return createdAt; }
    public void setCreatedAt(String value) { createdAt = value; }
    public String getUpdatedAt() { return updatedAt; }
    public void setUpdatedAt(String value) { updatedAt = value; }
}
