package cn.creator.workbench.persistence;

import org.apache.ibatis.annotations.Insert;
import org.apache.ibatis.annotations.Mapper;
import org.apache.ibatis.annotations.Param;
import org.apache.ibatis.annotations.Select;
import org.apache.ibatis.annotations.Update;
import java.util.List;

/**
 * music_generation_job 表的状态机访问边界。
 *
 * <p>所有状态迁移都带前置 state 条件，返回 0 表示竞争失败或状态已变；服务层不依赖
 * 内存快照，而是在每轮处理前重新读取，并以条件更新决定唯一执行者。</p>
 */
@Mapper
public interface MusicJobMapper {
    @Select("SELECT * FROM music_generation_job WHERE id=#{id}")
    MusicJobRecord find(@Param("id") String id);

    @Select("SELECT * FROM music_generation_job WHERE project_id=#{projectId} ORDER BY created_at DESC, id DESC")
    List<MusicJobRecord> byProject(@Param("projectId") String projectId);

    @Insert("INSERT INTO music_generation_job(id,project_id,prompt,lyrics,instrumental,duration_seconds,state,message,worker_job_id,file_id,file_ref,sha256,byte_size,created_at,updated_at) VALUES(#{id},#{projectId},#{prompt},#{lyrics},#{instrumental},#{durationSeconds},#{state},#{message},#{workerJobId},#{fileId},#{fileRef},#{sha256},#{byteSize},#{createdAt},#{updatedAt})")
    int insert(MusicJobRecord record);

    /** 提交前抢占：只有 PENDING 能进入 SUBMITTING，防止并发重复提交。 */
    @Update("UPDATE music_generation_job SET state='SUBMITTING',message=#{message},updated_at=#{at} WHERE id=#{id} AND state='PENDING'")
    int claimSubmit(@Param("id") String id, @Param("message") String message, @Param("at") String at);

    /** 保存 Worker 任务编号并进入 RUNNING。 */
    @Update("UPDATE music_generation_job SET state='RUNNING',worker_job_id=#{workerJobId},message=#{message},updated_at=#{at} WHERE id=#{id} AND state='SUBMITTING'")
    int submitted(@Param("id") String id, @Param("workerJobId") String workerJobId, @Param("message") String message, @Param("at") String at);

    /** 只更新当前状态下的提示消息，不改状态或 Worker 任务编号。 */
    @Update("UPDATE music_generation_job SET message=#{message},updated_at=#{at} WHERE id=#{id} AND state=#{expected}")
    int updateMessage(@Param("id") String id, @Param("expected") String expected, @Param("message") String message, @Param("at") String at);

    /** 回收前抢占：只有 RUNNING 且已有 Worker 编号的任务能进入 COLLECTING。 */
    @Update("UPDATE music_generation_job SET state='COLLECTING',message=#{message},updated_at=#{at} WHERE id=#{id} AND state='RUNNING' AND worker_job_id IS NOT NULL")
    int claimCollect(@Param("id") String id, @Param("message") String message, @Param("at") String at);

    @Update("UPDATE music_generation_job SET state='FAILED',message=#{message},updated_at=#{at} WHERE id=#{id} AND state=#{expected}")
    int fail(@Param("id") String id, @Param("expected") String expected, @Param("message") String message, @Param("at") String at);

    /** 原件入库与任务成功在同一事务提交；只有仍处于 COLLECTING 的任务能完成。 */
    @Update("UPDATE music_generation_job SET state='SUCCEEDED',file_id=#{fileId},file_ref=#{fileRef},sha256=#{sha256},byte_size=#{byteSize},message=#{message},updated_at=#{at} WHERE id=#{id} AND state='COLLECTING'")
    int succeed(@Param("id") String id, @Param("fileId") String fileId, @Param("fileRef") String fileRef,
                @Param("sha256") String sha256, @Param("byteSize") long byteSize,
                @Param("message") String message, @Param("at") String at);
}
