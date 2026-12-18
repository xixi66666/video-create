package cn.creator.workbench.service;

import cn.creator.workbench.persistence.MediaRecord;
import cn.creator.workbench.persistence.WorkspaceMapper;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Component;
import org.springframework.transaction.support.TransactionSynchronization;
import org.springframework.transaction.support.TransactionSynchronizationManager;

import java.io.IOException;
import java.nio.file.*;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.HexFormat;

/** 视觉特效回收原件的确定性落库：文件 ID 由作品与任务派生，重回收先读回核对 SHA，随事务回滚清理。 */
@Component
public class VisualEffectsMediaStore {
    private static final int MAX_BYTES = 50 * 1024 * 1024;
    private final Path root;
    private final WorkspaceMapper mapper;
    private final JdbcTemplate jdbc;
    private final boolean databaseStorage;

    public VisualEffectsMediaStore(@Value("${workbench.files-dir}") String root, WorkspaceMapper mapper,
                                   JdbcTemplate jdbc, @Value("${workbench.media-storage:filesystem}") String storage) {
        this.root = Path.of(root).toAbsolutePath().normalize();
        this.mapper = mapper;
        this.jdbc = jdbc;
        if (!"filesystem".equals(storage) && !"database".equals(storage)) throw new IllegalArgumentException("未知素材存储类型");
        this.databaseStorage = "database".equals(storage);
    }

    public MediaRecord savePng(byte[] bytes, String fileId, String originalName) throws IOException {
        validate(bytes, fileId, originalName);
        if (bytes.length < 8 || bytes[0] != (byte) 0x89 || bytes[1] != 'P' || bytes[2] != 'N' || bytes[3] != 'G'
                || bytes[4] != 0x0d || bytes[5] != 0x0a || bytes[6] != 0x1a || bytes[7] != 0x0a) {
            throw new BusinessException(400, "生成文件不是有效的 PNG 图片");
        }
        return saveGenerated(bytes, fileId, originalName, "image/png");
    }

    public MediaRecord saveMp4(byte[] bytes, String fileId, String originalName) throws IOException {
        validate(bytes, fileId, originalName);
        if (bytes.length < 12 || bytes[4] != 'f' || bytes[5] != 't' || bytes[6] != 'y' || bytes[7] != 'p') {
            throw new BusinessException(400, "生成文件不是有效的 MP4 容器");
        }
        return saveGenerated(bytes, fileId, originalName, "video/mp4");
    }

    private MediaRecord saveGenerated(byte[] bytes, String fileId, String originalName, String mediaType) throws IOException {
        String sha = sha(bytes);
        MediaRecord existing = mapper.findFile(fileId);
        if (databaseStorage) {
            if (existing != null) {
                verifyExisting(existing, sha, bytes.length);
                return existing;
            }
            MediaRecord record = record(fileId, originalName, mediaType, bytes, sha);
            mapper.insertFile(record);
            jdbc.update("INSERT INTO creator_media_content(file_id,content) VALUES(?,?)", fileId, bytes);
            return record;
        }
        Files.createDirectories(root);
        Path target = root.resolve(fileId).normalize();
        if (!target.startsWith(root)) throw new BusinessException(400, "文件路径无效");
        if (existing != null) {
            if (!sha.equals(existing.getSha256()) || existing.getByteSize() != bytes.length) {
                throw new BusinessException(409, "已存在的候选文件校验值与本次回收不一致，请人工核对");
            }
            verifyExisting(existing, sha, bytes.length);
            return existing;
        }
        if (Files.exists(target)) {
            verifyFile(target, sha, bytes.length);
        } else {
            Files.write(target, bytes, StandardOpenOption.CREATE_NEW);
            if (TransactionSynchronizationManager.isSynchronizationActive()) {
                TransactionSynchronizationManager.registerSynchronization(new TransactionSynchronization() {
                    @Override public void afterCompletion(int status) {
                        if (status == STATUS_ROLLED_BACK) try { Files.deleteIfExists(target); } catch (IOException ignored) { /* 保留回滚清理异常不覆盖原始失败 */ }
                    }
                });
            }
        }
        MediaRecord record = record(fileId, originalName, mediaType, bytes, sha);
        mapper.insertFile(record);
        return record;
    }

    public void verifyExisting(MediaRecord record, String expectedSha, long expectedSize) throws IOException {
        if (!expectedSha.matches("[a-f0-9]{64}") || !expectedSha.equals(record.getSha256()) || record.getByteSize() != expectedSize) {
            throw new BusinessException(409, "已存在的候选文件校验值与本次回收不一致，请人工核对");
        }
        if (databaseStorage) {
            var matches = jdbc.query("SELECT content FROM creator_media_content WHERE file_id=?", (rs, n) -> rs.getBytes(1), record.getId());
            if (matches.isEmpty() || matches.getFirst() == null) throw new BusinessException(404, "已存在的候选文件原件缺失，请人工核对");
            byte[] bytes = matches.getFirst();
            if (bytes.length != expectedSize || !expectedSha.equals(sha(bytes))) {
                throw new BusinessException(409, "已存在的候选文件原件校验值与记录不一致，请人工核对");
            }
            return;
        }
        Path path = root.resolve(record.getStorageName()).normalize();
        if (!path.startsWith(root) || !Files.isRegularFile(path)) throw new BusinessException(404, "已存在的候选文件原件缺失，请人工核对");
        verifyFile(path, expectedSha, expectedSize);
    }

    private void verifyFile(Path path, String expectedSha, long expectedSize) throws IOException {
        long size = Files.size(path);
        if (size != expectedSize) throw new BusinessException(409, "已存在的候选文件原件大小与记录不一致，请人工核对");
        String hash = sha(Files.readAllBytes(path));
        if (!expectedSha.equals(hash)) throw new BusinessException(409, "已存在的候选文件原件校验值与记录不一致，请人工核对");
    }

    private static void validate(byte[] bytes, String fileId, String originalName) {
        if (bytes == null || bytes.length == 0 || bytes.length > MAX_BYTES) throw new BusinessException(413, "生成素材超过 50MB 上限或为空");
        if (fileId == null || !fileId.matches("[a-f0-9-]{36}")) throw new BusinessException(400, "候选文件标识无效");
        if (originalName == null || originalName.isBlank() || originalName.length() > 240) throw new BusinessException(400, "候选文件名无效");
    }

    private static MediaRecord record(String id, String originalName, String mediaType, byte[] bytes, String sha) {
        var record = new MediaRecord();
        record.setId(id);
        record.setStorageName(id);
        record.setOriginalName(originalName.replace('\\', '/').replaceAll("[\\p{Cntrl}]", ""));
        record.setMediaType(mediaType);
        record.setByteSize(bytes.length);
        record.setSha256(sha);
        return record;
    }

    private static String sha(byte[] bytes) throws IOException {
        try {
            return HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(bytes));
        } catch (NoSuchAlgorithmException e) {
            throw new IllegalStateException(e);
        }
    }
}
