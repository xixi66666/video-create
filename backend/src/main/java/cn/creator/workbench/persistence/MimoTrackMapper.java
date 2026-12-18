package cn.creator.workbench.persistence;

import org.apache.ibatis.annotations.Mapper;
import org.apache.ibatis.annotations.Param;
import org.apache.ibatis.annotations.Select;

/** 作品配音清单与音轨的只读参数绑定查询；缺少表或不可用时由服务层转成待处理提示。 */
@Mapper
public interface MimoTrackMapper {
    @Select("SELECT manifest_json FROM creator_dub_run WHERE id=#{runId} AND project_id=#{projectId}")
    String findManifest(@Param("runId") String runId, @Param("projectId") String projectId);

    @Select("SELECT sha256 FROM creator_dub_audio WHERE run_id=#{runId} AND file_name=#{fileName}")
    String findAudioSha256(@Param("runId") String runId, @Param("fileName") String fileName);
}
