package cn.creator.workbench.persistence;

import cn.creator.workbench.service.BusinessException;
import com.google.gson.JsonObject;
import com.google.gson.JsonParser;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Repository;
import org.springframework.transaction.annotation.Transactional;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import java.util.Map;

@Repository
public class ReferenceVideoStore {
    private static final long MAX_ARTIFACT = 50L * 1024 * 1024;
    private static final long MAX_REPORT = 250L * 1024 * 1024;
    private final JdbcTemplate jdbc;

    public ReferenceVideoStore(JdbcTemplate jdbc) {
        this.jdbc = jdbc;
    }

    public void create(JsonObject run) {
        jdbc.update("INSERT INTO creator_reference_run(id,project_id,created_at,state,metadata) VALUES(?,?,?,?,?)",
                id(run), run.get("projectId").getAsString(), run.get("createdAt").getAsString(), "RUNNING", run.toString());
    }

    public List<JsonObject> list(String projectId) {
        return jdbc.query("SELECT metadata FROM creator_reference_run WHERE project_id=? ORDER BY created_at DESC LIMIT 20",
                (rs, index) -> parse(rs.getString(1)), projectId);
    }

    public JsonObject metadata(String id) {
        return jdbc.query("SELECT metadata FROM creator_reference_run WHERE id=?",
                (rs, index) -> parse(rs.getString(1)), id).stream().findFirst()
                .orElseThrow(() -> new BusinessException(404, "分析记录不存在。"));
    }

    public JsonObject evidence(String id) {
        return jdbc.query("SELECT evidence FROM creator_reference_run WHERE id=? AND state='SUCCEEDED'",
                (rs, index) -> parse(rs.getString(1)), id).stream().findFirst()
                .orElseThrow(() -> new BusinessException(409, "报告还未生成。"));
    }

    public byte[] artifact(String id, String name) {
        return jdbc.query("SELECT content FROM creator_reference_artifact WHERE run_id=? AND artifact_path=?",
                (rs, index) -> rs.getBytes(1), id, name).stream().findFirst()
                .orElseThrow(() -> new BusinessException(404, "报告文件不存在。"));
    }

    @Transactional(rollbackFor = IOException.class)
    public void complete(JsonObject run, JsonObject evidence, Map<String, Path> artifacts) throws IOException {
        long total = 0;
        for (var artifact : artifacts.entrySet()) {
            long size = Files.size(artifact.getValue());
            total += size;
            if (size > MAX_ARTIFACT || total > MAX_REPORT) throw new IOException("报告超过存储上限");
            jdbc.update("INSERT INTO creator_reference_artifact(run_id,artifact_path,content) VALUES(?,?,?)",
                    id(run), artifact.getKey(), Files.readAllBytes(artifact.getValue()));
        }
        if (update(run, "SUCCEEDED", evidence.toString()) != 1) throw new IOException("分析记录状态已变化");
    }

    public void fail(JsonObject run) {
        update(run, "FAILED", null);
    }

    private int update(JsonObject run, String state, String evidence) {
        return jdbc.update("UPDATE creator_reference_run SET state=?,metadata=?,evidence=? WHERE id=? AND state='RUNNING'",
                state, run.toString(), evidence, id(run));
    }

    private static String id(JsonObject run) {
        return run.get("id").getAsString();
    }

    private static JsonObject parse(String json) {
        return JsonParser.parseString(json).getAsJsonObject();
    }
}
