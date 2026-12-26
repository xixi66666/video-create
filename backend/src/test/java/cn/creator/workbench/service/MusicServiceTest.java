package cn.creator.workbench.service;

import cn.creator.workbench.api.WorkspaceCommand;
import cn.creator.workbench.persistence.MusicJobMapper;
import cn.creator.workbench.persistence.MusicJobRecord;
import com.google.gson.JsonArray;
import com.google.gson.JsonObject;
import com.google.gson.JsonParser;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.context.bean.override.mockito.MockitoBean;

import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.ArrayList;
import java.util.HexFormat;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import java.util.regex.Pattern;

import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.*;

@SpringBootTest(properties = {
        "spring.datasource.url=jdbc:h2:mem:musicservice;MODE=MySQL;DB_CLOSE_DELAY=-1",
        "workbench.media-storage=database"
})
class MusicServiceTest {
    @Autowired MusicService service;
    @Autowired WorkspaceService workspace;
    @Autowired MusicJobMapper mapper;
    @Autowired MediaService media;
    @Autowired JdbcTemplate jdbc;
    @MockitoBean MusicWorkerClient worker;

    @BeforeEach
    void prepare() {
        jdbc.execute("CREATE TABLE IF NOT EXISTS creator_media_content (file_id VARCHAR(64) PRIMARY KEY, content BLOB NOT NULL)");
        jdbc.update("DELETE FROM creator_media_content");
        jdbc.update("DELETE FROM media_file");
        jdbc.update("DELETE FROM music_generation_job");
        when(worker.configured()).thenReturn(true);
        when(worker.health()).thenReturn(json("{\"ready\":true,\"message\":\"ACE-Step 1.5 已就绪\"}"));
        when(worker.submit(any())).thenReturn("ace_worker_1");
        when(worker.status(anyString())).thenReturn(json("{\"status\":\"RUNNING\",\"message\":\"正在生成\"}"));
    }

    private static JsonObject json(String value) {
        return JsonParser.parseString(value).getAsJsonObject();
    }

    private String newProject() {
        String id = "music_project_" + UUID.randomUUID().toString().replace("-", "");
        var payload = new JsonObject();
        payload.addProperty("id", id);
        payload.addProperty("title", "音乐生成隔离测试");
        workspace.execute(new WorkspaceCommand("CREATE_PROJECT", payload, workspace.load().get("version").getAsLong()));
        return id;
    }

    private JsonObject body(String projectId, String prompt, boolean instrumental, String lyrics, int duration) {
        var body = new JsonObject();
        body.addProperty("projectId", projectId);
        body.addProperty("prompt", prompt);
        body.addProperty("instrumental", instrumental);
        if (lyrics != null) body.addProperty("lyrics", lyrics);
        body.addProperty("duration", duration);
        return body;
    }

    private JsonObject validBody(String projectId, boolean instrumental) {
        return body(projectId, "清晨古风配乐", instrumental, instrumental ? "" : "山月照人来", 30);
    }

    private JsonArray assets() {
        var state = workspace.load();
        return state.has("assets") && state.get("assets").isJsonArray() ? state.getAsJsonArray("assets") : new JsonArray();
    }

    private static String sha256(byte[] bytes) throws Exception {
        return HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(bytes));
    }

    private MusicJobRecord record(String projectId, String state) {
        String at = "2026-12-22T00:00:00.000000Z";
        var record = new MusicJobRecord();
        record.setId("music_" + UUID.randomUUID());
        record.setProjectId(projectId);
        record.setPrompt("手工登记任务");
        record.setLyrics("");
        record.setInstrumental(true);
        record.setDurationSeconds(30);
        record.setState(state);
        record.setMessage("测试前置状态");
        record.setCreatedAt(at);
        record.setUpdatedAt(at);
        return record;
    }

    @Test
    void disabledWorkerReportsNotReadyAndRejectsCreation() {
        when(worker.configured()).thenReturn(false);
        when(worker.health()).thenReturn(json("{\"ready\":false,\"message\":\"未配置本机音乐 Worker\"}"));
        String projectId = newProject();
        var health = service.health();
        assertFalse(health.get("ready").getAsBoolean());
        assertEquals("未配置本机音乐 Worker", health.get("message").getAsString());
        var error = assertThrows(BusinessException.class, () -> service.create(validBody(projectId, true)));
        assertEquals(503, error.getStatus());
        assertTrue(mapper.byProject(projectId).isEmpty());
        verify(worker, never()).submit(any());
        assertTrue(service.list(projectId).isEmpty());
    }

    @Test
    void validatesEveryParameterAndProjectOwnership() {
        String projectId = newProject();
        String missing = "music_project_missing";
        assertThrows(BusinessException.class, () -> service.create(json("{\"prompt\":\"x\",\"instrumental\":true,\"duration\":30}")));
        assertThrows(BusinessException.class, () -> service.create(body("bad id!", "x", true, null, 30)));
        assertEquals(404, assertThrows(BusinessException.class, () -> service.create(validBody(missing, true))).getStatus());
        assertThrows(BusinessException.class, () -> service.create(json("{\"projectId\":\"" + projectId + "\",\"instrumental\":true,\"duration\":30}")));
        assertThrows(BusinessException.class, () -> service.create(body(projectId, "   ", true, null, 30)));
        assertThrows(BusinessException.class, () -> service.create(body(projectId, "p".repeat(1001), true, null, 30)));
        assertThrows(BusinessException.class, () -> service.create(json("{\"projectId\":\"" + projectId + "\",\"prompt\":\"x\",\"instrumental\":\"true\",\"duration\":30}")));
        assertThrows(BusinessException.class, () -> service.create(json("{\"projectId\":\"" + projectId + "\",\"prompt\":\"x\",\"duration\":30}")));
        assertThrows(BusinessException.class, () -> service.create(body(projectId, "x", true, "纯音乐不能有词", 30)));
        assertThrows(BusinessException.class, () -> service.create(body(projectId, "x", false, null, 30)));
        assertThrows(BusinessException.class, () -> service.create(body(projectId, "x", false, "   ", 30)));
        assertThrows(BusinessException.class, () -> service.create(body(projectId, "x", false, "词".repeat(3001), 30)));
        assertThrows(BusinessException.class, () -> service.create(json("{\"projectId\":\"" + projectId + "\",\"prompt\":\"x\",\"instrumental\":false,\"lyrics\":12,\"duration\":30}")));
        assertThrows(BusinessException.class, () -> service.create(json("{\"projectId\":\"" + projectId + "\",\"prompt\":\"x\",\"instrumental\":true,\"duration\":\"30\"}")));
        assertThrows(BusinessException.class, () -> service.create(json("{\"projectId\":\"" + projectId + "\",\"prompt\":\"x\",\"instrumental\":true,\"duration\":10.5}")));
        assertThrows(BusinessException.class, () -> service.create(body(projectId, "x", true, null, 9)));
        assertThrows(BusinessException.class, () -> service.create(body(projectId, "x", true, null, 181)));
        verify(worker, never()).submit(any());
        assertTrue(mapper.byProject(projectId).isEmpty());

        when(worker.submit(any())).thenReturn("ace_min", "ace_max", "ace_10", "ace_20", "ace_180");
        assertEquals(10, service.create(body(projectId, "最短", true, null, 10)).get("duration").getAsInt());
        assertEquals(180, service.create(body(projectId, "最长", true, null, 180)).get("duration").getAsInt());
        var withLyrics = service.create(body(projectId, "带词", false, "山月照人来", 20));
        assertEquals("山月照人来", mapper.find(withLyrics.get("id").getAsString()).getLyrics());
        var p1000 = service.create(body(projectId, "p".repeat(1000), true, null, 20));
        assertEquals(1000, p1000.get("prompt").getAsString().length());
        var l3000 = service.create(body(projectId, "带词", false, "词".repeat(3000), 20));
        assertEquals(3000, mapper.find(l3000.get("id").getAsString()).getLyrics().length());
    }

    @Test
    void persistsBeforeSubmittingAndListsNewestFirst() {
        String projectId = newProject();
        var captured = new ArrayList<JsonObject>();
        when(worker.submit(any())).thenAnswer(call -> {
            int current = captured.size() + 1;
            var rows = mapper.byProject(projectId);
            assertEquals(current, rows.size());
            assertEquals("SUBMITTING", rows.get(0).getState());
            captured.add(call.getArgument(0));
            return "ace_" + current;
        });
        var first = service.create(body(projectId, "第一首", true, null, 30));
        var second = service.create(body(projectId, "第二首", false, "有词", 45));
        assertEquals("RUNNING", first.get("status").getAsString());
        assertEquals("RUNNING", second.get("status").getAsString());
        assertEquals(2, captured.size());
        for (var sent : captured) {
            assertEquals(java.util.Set.of("prompt", "lyrics", "instrumental", "duration"), sent.keySet());
        }
        var list = service.list(projectId);
        assertEquals(2, list.size());
        assertEquals(second.get("id").getAsString(), list.get(0).getAsJsonObject().get("id").getAsString());
        assertEquals(first.get("id").getAsString(), list.get(1).getAsJsonObject().get("id").getAsString());
        for (String field : List.of("id", "projectId", "prompt", "duration", "instrumental", "status", "message")) {
            assertTrue(second.has(field), field);
        }
        assertFalse(second.has("fileRef"));
        assertEquals("已提交本机音乐 Worker，正在生成", second.get("message").getAsString());
        var stored = mapper.find(second.get("id").getAsString());
        assertEquals("ace_2", stored.getWorkerJobId());
        assertEquals("RUNNING", stored.getState());
    }

    @Test
    void enforcesOwnershipOnListAndDetail() {
        String projectId = newProject();
        String otherProject = newProject();
        var created = service.create(validBody(projectId, true));
        String id = created.get("id").getAsString();
        assertEquals(404, assertThrows(BusinessException.class, () -> service.detail(id, otherProject)).getStatus());
        assertTrue(service.list(otherProject).isEmpty());
        assertThrows(BusinessException.class, () -> service.list(null));
        assertThrows(BusinessException.class, () -> service.list("bad id!"));
        assertEquals(404, assertThrows(BusinessException.class, () -> service.list("music_project_missing")).getStatus());
        assertThrows(BusinessException.class, () -> service.detail(id, null));
        assertThrows(BusinessException.class, () -> service.detail("bad id!", projectId));
        assertEquals(404, assertThrows(BusinessException.class, () -> service.detail("music_missing", projectId)).getStatus());
        verify(worker, never()).status(anyString());
    }

    @Test
    void refreshRunningShowsProgressAndWorkerFailureThenStopsPolling() {
        String projectId = newProject();
        when(worker.submit(any())).thenReturn("ace_progress");
        var created = service.create(validBody(projectId, true));
        String id = created.get("id").getAsString();
        when(worker.status("ace_progress"))
                .thenReturn(json("{\"status\":\"RUNNING\",\"message\":\"生成中 50%\"}"))
                .thenReturn(json("{\"status\":\"FAILED\",\"message\":\"显存不足\"}"));
        var running = service.detail(id, projectId);
        assertEquals("RUNNING", running.get("status").getAsString());
        assertEquals("生成中 50%", running.get("message").getAsString());
        var failed = service.detail(id, projectId);
        assertEquals("FAILED", failed.get("status").getAsString());
        assertEquals("显存不足", failed.get("message").getAsString());
        assertFalse(failed.has("fileRef"));
        var again = service.detail(id, projectId);
        assertEquals("FAILED", again.get("status").getAsString());
        verify(worker, times(2)).status("ace_progress");
        verify(worker, never()).audio(anyString());
    }

    @Test
    void successSavesOriginalThroughMediaServiceOnceAndDoesNotTouchWorkspace() throws Exception {
        String projectId = newProject();
        long versionBefore = workspace.load().get("version").getAsLong();
        int assetsBefore = assets().size();
        byte[] audio = "ID3\u0004\u0000\u0000\u0000\u0000\u0000\u0000fake-mp3-fixture".getBytes(StandardCharsets.ISO_8859_1);
        String expectedSha = sha256(audio);
        when(worker.submit(any())).thenReturn("ace_success");
        var created = service.create(body(projectId, "山间晨雾", false, "云深不知处", 60));
        String id = created.get("id").getAsString();
        when(worker.status("ace_success"))
                .thenReturn(json("{\"status\":\"RUNNING\",\"message\":\"75%\"}"))
                .thenReturn(json("{\"status\":\"SUCCEEDED\",\"message\":\"音频已生成\"}"));
        when(worker.audio("ace_success")).thenReturn(audio);

        var progress = service.detail(id, projectId);
        assertEquals("RUNNING", progress.get("status").getAsString());
        assertEquals("75%", progress.get("message").getAsString());

        var done = service.detail(id, projectId);
        assertEquals("SUCCEEDED", done.get("status").getAsString());
        assertEquals("audio/mpeg", done.get("type").getAsString());
        assertEquals(audio.length, done.get("size").getAsInt());
        assertEquals(expectedSha, done.get("sha256").getAsString());
        String fileRef = done.get("fileRef").getAsString();
        assertTrue(Pattern.matches("/api/v1/files/[a-f0-9-]{36}", fileRef), fileRef);
        String fileId = fileRef.substring("/api/v1/files/".length());
        assertArrayEquals(audio, jdbc.queryForObject("SELECT content FROM creator_media_content WHERE file_id=?", byte[].class, fileId));
        var record = media.find(fileId);
        assertEquals("audio/mpeg", record.getMediaType());
        assertEquals(expectedSha, record.getSha256());
        assertEquals(audio.length, record.getByteSize());
        assertArrayEquals(audio, media.resource(record).getContentAsByteArray());
        assertFalse(done.get("message").getAsString().isBlank());

        var repeated = service.detail(id, projectId);
        assertEquals(done, repeated);
        verify(worker, times(1)).submit(any());
        verify(worker, times(2)).status("ace_success");
        verify(worker, times(1)).audio("ace_success");
        assertEquals(versionBefore, workspace.load().get("version").getAsLong(), "音乐任务不得自动写工作区/节点/素材");
        assertEquals(assetsBefore, assets().size());
    }

    @Test
    void submissionAndExplicitStatusFailuresAreVisibleAndNeverCreateMedia() {
        String projectId = newProject();
        when(worker.submit(any())).thenThrow(new BusinessException(503, "本机音乐 Worker 提交失败（HTTP 500）"));
        var error = assertThrows(BusinessException.class, () -> service.create(validBody(projectId, true)));
        assertEquals(503, error.getStatus());
        assertTrue(error.getMessage().contains("HTTP 500"));
        var rows = mapper.byProject(projectId);
        assertEquals(1, rows.size());
        assertEquals("FAILED", rows.get(0).getState());
        assertTrue(rows.get(0).getMessage().contains("HTTP 500"));
        var listed = service.list(projectId).get(0).getAsJsonObject();
        assertEquals("FAILED", listed.get("status").getAsString());
        assertTrue(listed.get("message").getAsString().contains("HTTP 500"));
        assertFalse(listed.has("fileRef"));
        verify(worker, never()).status(anyString());
        verify(worker, never()).audio(anyString());

        doReturn("ace_status_down").when(worker).submit(any());
        var created = service.create(body(projectId, "第二首", true, null, 30));
        String id = created.get("id").getAsString();
        when(worker.status("ace_status_down")).thenThrow(new BusinessException(404, "本机音乐 Worker 状态查询失败（HTTP 404）"));
        var failed = service.detail(id, projectId);
        assertEquals("FAILED", failed.get("status").getAsString());
        assertTrue(failed.get("message").getAsString().contains("HTTP 404"));
        assertFalse(failed.has("fileRef"));
        service.detail(id, projectId);
        verify(worker, times(1)).status("ace_status_down");
        verify(worker, never()).audio("ace_status_down");
        assertEquals(0, jdbc.queryForObject("SELECT COUNT(*) FROM creator_media_content", Integer.class));
        assertEquals(0, jdbc.queryForObject("SELECT COUNT(*) FROM media_file", Integer.class));
    }

    @Test
    void audioFailureMarksTaskFailedWithoutRegisteringMedia() {
        String projectId = newProject();
        long versionBefore = workspace.load().get("version").getAsLong();
        when(worker.submit(any())).thenReturn("ace_audio_fail");
        var created = service.create(validBody(projectId, true));
        String id = created.get("id").getAsString();
        when(worker.status("ace_audio_fail")).thenReturn(json("{\"status\":\"SUCCEEDED\",\"message\":\"完成\"}"));
        when(worker.audio("ace_audio_fail")).thenThrow(new BusinessException(413, "音频超过 50MB 上限"));
        var failed = service.detail(id, projectId);
        assertEquals("FAILED", failed.get("status").getAsString());
        assertTrue(failed.get("message").getAsString().contains("音频超过 50MB"));
        assertFalse(failed.has("fileRef"));
        assertEquals("FAILED", mapper.find(id).getState());
        assertEquals(0, jdbc.queryForObject("SELECT COUNT(*) FROM creator_media_content", Integer.class));
        assertEquals(0, jdbc.queryForObject("SELECT COUNT(*) FROM media_file", Integer.class));
        assertEquals(versionBefore, workspace.load().get("version").getAsLong());
    }

    @Test
    void transientStatusOutageKeepsRunningAndRecoversWithSameWorkerId() {
        String projectId = newProject();
        when(worker.submit(any())).thenReturn("ace_retry_status");
        var created = service.create(validBody(projectId, true));
        String id = created.get("id").getAsString();
        byte[] audio = "ID3-retry-status-audio".getBytes(StandardCharsets.ISO_8859_1);
        when(worker.status("ace_retry_status"))
                .thenThrow(new BusinessException(503, "本机音乐 Worker 状态查询不可用或超时"))
                .thenThrow(new BusinessException(504, "本机音乐 Worker 状态查询超时"))
                .thenReturn(json("{\"status\":\"SUCCEEDED\",\"message\":\"音频已生成\"}"));
        when(worker.audio("ace_retry_status")).thenReturn(audio);

        var first = service.detail(id, projectId);
        assertEquals("RUNNING", first.get("status").getAsString());
        assertTrue(first.get("message").getAsString().contains("暂时"));
        assertTrue(first.get("message").getAsString().contains("重试"));
        assertFalse(first.has("fileRef"));
        var stored = mapper.find(id);
        assertEquals("RUNNING", stored.getState());
        assertEquals("ace_retry_status", stored.getWorkerJobId());
        assertTrue(stored.getMessage().contains("重试"));
        assertNull(stored.getFileId());

        var second = service.detail(id, projectId);
        assertEquals("RUNNING", second.get("status").getAsString());
        assertEquals("RUNNING", mapper.find(id).getState());
        assertEquals("ace_retry_status", mapper.find(id).getWorkerJobId());

        var recovered = service.detail(id, projectId);
        assertEquals("SUCCEEDED", recovered.get("status").getAsString());
        assertEquals("audio/mpeg", recovered.get("type").getAsString());
        assertTrue(recovered.has("fileRef"));
        assertEquals("ace_retry_status", mapper.find(id).getWorkerJobId());
        assertNotNull(mapper.find(id).getFileId());
        verify(worker, times(1)).submit(any());
        verify(worker, times(3)).status("ace_retry_status");
        verify(worker, times(1)).audio("ace_retry_status");
    }

    @Test
    void transientAudioDownloadKeepsCollectingAndRecoversWithoutStatusOrResubmit() {
        String projectId = newProject();
        when(worker.submit(any())).thenReturn("ace_retry_audio");
        var created = service.create(validBody(projectId, true));
        String id = created.get("id").getAsString();
        byte[] audio = "ID3-retry-audio".getBytes(StandardCharsets.ISO_8859_1);
        when(worker.status("ace_retry_audio")).thenReturn(json("{\"status\":\"SUCCEEDED\",\"message\":\"完成\"}"));
        when(worker.audio("ace_retry_audio"))
                .thenThrow(new BusinessException(503, "本机音乐 Worker 音频下载不可用或超时"))
                .thenReturn(audio);

        var first = service.detail(id, projectId);
        assertEquals("RUNNING", first.get("status").getAsString());
        assertTrue(first.get("message").getAsString().contains("暂时"));
        assertTrue(first.get("message").getAsString().contains("Worker 任务编号"));
        assertFalse(first.has("fileRef"));
        var stored = mapper.find(id);
        assertEquals("COLLECTING", stored.getState());
        assertEquals("ace_retry_audio", stored.getWorkerJobId());
        assertTrue(stored.getMessage().contains("重试"));
        assertNull(stored.getFileId());
        assertEquals(0, jdbc.queryForObject("SELECT COUNT(*) FROM media_file", Integer.class));

        var recovered = service.detail(id, projectId);
        assertEquals("SUCCEEDED", recovered.get("status").getAsString());
        assertEquals(audio.length, recovered.get("size").getAsInt());
        assertEquals("audio/mpeg", recovered.get("type").getAsString());
        assertEquals("ace_retry_audio", mapper.find(id).getWorkerJobId());
        assertEquals(1, jdbc.queryForObject("SELECT COUNT(*) FROM creator_media_content", Integer.class));
        verify(worker, times(1)).submit(any());
        verify(worker, times(1)).status("ace_retry_audio");
        verify(worker, times(2)).audio("ace_retry_audio");
    }

    @Test
    void transientStorageFailureKeepsCollectedResultAndRetriesSameFileId() {
        String projectId = newProject();
        when(worker.submit(any())).thenReturn("ace_retry_storage");
        var created = service.create(validBody(projectId, true));
        String id = created.get("id").getAsString();
        byte[] audio = "ID3-retry-storage-audio".getBytes(StandardCharsets.ISO_8859_1);
        when(worker.status("ace_retry_storage")).thenReturn(json("{\"status\":\"SUCCEEDED\",\"message\":\"完成\"}"));
        when(worker.audio("ace_retry_storage")).thenReturn(audio);

        jdbc.execute("DROP TABLE creator_media_content");
        JsonObject first;
        try {
            first = service.detail(id, projectId);
        } finally {
            jdbc.execute("CREATE TABLE IF NOT EXISTS creator_media_content (file_id VARCHAR(64) PRIMARY KEY, content BLOB NOT NULL)");
        }
        assertEquals("RUNNING", first.get("status").getAsString());
        assertTrue(first.get("message").getAsString().contains("保存音乐原件暂时失败"));
        assertTrue(first.get("message").getAsString().contains("重试"));
        assertFalse(first.has("fileRef"));
        var stored = mapper.find(id);
        assertEquals("COLLECTING", stored.getState());
        assertEquals("ace_retry_storage", stored.getWorkerJobId());
        assertTrue(stored.getMessage().contains("重试"));
        assertNull(stored.getFileId());
        assertEquals(0, jdbc.queryForObject("SELECT COUNT(*) FROM media_file", Integer.class));

        var recovered = service.detail(id, projectId);
        assertEquals("SUCCEEDED", recovered.get("status").getAsString());
        assertEquals("audio/mpeg", recovered.get("type").getAsString());
        assertEquals(audio.length, recovered.get("size").getAsInt());
        assertEquals("ace_retry_storage", mapper.find(id).getWorkerJobId());
        assertNotNull(mapper.find(id).getFileId());
        assertEquals(1, jdbc.queryForObject("SELECT COUNT(*) FROM media_file", Integer.class));
        assertEquals(1, jdbc.queryForObject("SELECT COUNT(*) FROM creator_media_content", Integer.class));
        verify(worker, times(1)).submit(any());
        verify(worker, times(1)).status("ace_retry_storage");
        verify(worker, times(2)).audio("ace_retry_storage");
    }

    @Test
    void concurrentDetailSubmitsAndCollectsOnlyOnce() throws Exception {
        String projectId = newProject();
        var existing = record(projectId, "PENDING");
        mapper.insert(existing);
        when(worker.submit(any())).thenAnswer(call -> {
            Thread.sleep(120);
            return "ace_pending";
        });
        when(worker.status("ace_pending")).thenReturn(json("{\"status\":\"RUNNING\",\"message\":\"已受理\"}"));
        var pool = Executors.newFixedThreadPool(6);
        try {
            var start = new CountDownLatch(1);
            var futures = new ArrayList<Future<JsonObject>>();
            for (int i = 0; i < 6; i++) {
                futures.add(pool.submit(() -> {
                    start.await();
                    return service.detail(existing.getId(), projectId);
                }));
            }
            start.countDown();
            for (var future : futures) {
                assertEquals("RUNNING", future.get(10, TimeUnit.SECONDS).get("status").getAsString());
            }
        } finally {
            pool.shutdownNow();
        }
        verify(worker, times(1)).submit(any());
        assertEquals("ace_pending", mapper.find(existing.getId()).getWorkerJobId());
        assertEquals("RUNNING", mapper.find(existing.getId()).getState());

        when(worker.submit(any())).thenReturn("ace_collect");
        when(worker.status("ace_collect")).thenReturn(json("{\"status\":\"SUCCEEDED\",\"message\":\"完成\"}"));
        byte[] audio = new byte[]{'I', 'D', '3', 1, 2, 3};
        var audioStarted = new CountDownLatch(1);
        var releaseAudio = new CountDownLatch(1);
        when(worker.audio("ace_collect")).thenAnswer(call -> {
            audioStarted.countDown();
            assertTrue(releaseAudio.await(5, TimeUnit.SECONDS));
            return audio;
        });
        var created = service.create(validBody(projectId, true));
        String id = created.get("id").getAsString();
        var pool2 = Executors.newFixedThreadPool(4);
        try {
            var futures = new ArrayList<Future<JsonObject>>();
            for (int i = 0; i < 4; i++) {
                futures.add(pool2.submit(() -> service.detail(id, projectId)));
            }
            assertTrue(audioStarted.await(5, TimeUnit.SECONDS));
            Thread.sleep(150);
            releaseAudio.countDown();
            for (var future : futures) {
                var result = future.get(10, TimeUnit.SECONDS);
                assertEquals("SUCCEEDED", result.get("status").getAsString());
                assertEquals("audio/mpeg", result.get("type").getAsString());
            }
        } finally {
            releaseAudio.countDown();
            pool2.shutdownNow();
        }
        verify(worker, times(1)).status("ace_collect");
        verify(worker, times(1)).audio("ace_collect");
        assertEquals(1, jdbc.queryForObject("SELECT COUNT(*) FROM creator_media_content", Integer.class));
        assertEquals(1, jdbc.queryForObject("SELECT COUNT(*) FROM media_file", Integer.class));
    }

    @Test
    void interruptedSubmittingIsFailedWithoutResubmitting() {
        String projectId = newProject();
        var interrupted = record(projectId, "SUBMITTING");
        mapper.insert(interrupted);
        var result = service.detail(interrupted.getId(), projectId);
        assertEquals("FAILED", result.get("status").getAsString());
        assertTrue(result.get("message").getAsString().contains("中断"));
        verify(worker, never()).submit(any());
        verify(worker, never()).status(anyString());
    }
}
