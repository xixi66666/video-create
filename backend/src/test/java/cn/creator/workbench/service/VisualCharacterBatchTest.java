package cn.creator.workbench.service;

import cn.creator.workbench.api.WorkspaceCommand;
import cn.creator.workbench.persistence.WorkspaceMapper;
import com.google.gson.*;
import org.junit.jupiter.api.*;
import org.junit.jupiter.api.io.TempDir;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.mock.web.MockMultipartFile;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;

import java.nio.file.*;
import java.util.*;

import static org.junit.jupiter.api.Assertions.*;

@SpringBootTest(properties={"spring.datasource.url=jdbc:h2:mem:visualcharacters;MODE=MySQL;DB_CLOSE_DELAY=-1"})
class VisualCharacterBatchTest {
    @TempDir static Path files;
    @DynamicPropertySource static void properties(DynamicPropertyRegistry registry){registry.add("workbench.files-dir",()->files.toString());}
    @Autowired WorkspaceService workspace;
    @Autowired MediaService media;
    @Autowired MimoTrackVerifier mimoTracks;
    @Autowired WorkspaceMapper mapper;
    @Autowired JdbcTemplate jdbc;
    String projectId;
    String assetPrefix;
    String runId="0123456789abcdef0123456789abcdef";
    static final byte[] WAV={'R','I','F','F',0,0,0,0,'W','A','V','E'};

    JsonObject json(String value){return JsonParser.parseString(value).getAsJsonObject();}
    JsonArray arr(String value){return JsonParser.parseString(value).getAsJsonArray();}
    JsonObject project(){return workspace.load().getAsJsonArray("projects").asList().stream().map(JsonElement::getAsJsonObject).filter(p->p.get("id").getAsString().equals(projectId)).findFirst().orElseThrow();}
    JsonObject workbench(){return project().getAsJsonObject("visualWorkbench");}
    void command(String type,JsonObject p){p.addProperty("projectId",projectId);workspace.execute(new WorkspaceCommand(type,p,workspace.load().get("version").getAsLong()));}
    BusinessException fails(String type,JsonObject p){p.addProperty("projectId",projectId);return assertThrows(BusinessException.class,()->workspace.execute(new WorkspaceCommand(type,p,workspace.load().get("version").getAsLong())));}

    @BeforeEach void prepare()throws Exception{
        jdbc.execute("CREATE TABLE IF NOT EXISTS creator_dub_run (id VARCHAR(32) PRIMARY KEY, project_id VARCHAR(90) NOT NULL, manifest_json LONGTEXT NOT NULL, updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP)");
        jdbc.execute("CREATE TABLE IF NOT EXISTS creator_dub_audio (run_id VARCHAR(32) NOT NULL, file_name VARCHAR(20) NOT NULL, sha256 CHAR(64) NOT NULL, content BLOB NOT NULL, PRIMARY KEY (run_id,file_name))");
        jdbc.update("DELETE FROM creator_dub_audio");
        jdbc.update("DELETE FROM creator_dub_run");
        projectId="visual_"+UUID.randomUUID().toString().replace("-","");
        assetPrefix=projectId+"_";
        var p=new JsonObject();p.addProperty("id",projectId);p.addProperty("title","角色与批次测试");command("CREATE_PROJECT",p);
        command("CREATE_VISUAL_NEED",json("{\"id\":\"n\",\"title\":\"角色镜头\",\"productionNodeId\":\"N27\"}"));
    }

    String storedAssetId(String id){return assetPrefix+id;}
    String addAsset(String id,String type,String source,String expected)throws Exception{
        String storedId=storedAssetId(id);
        var record=media.save(new MockMultipartFile("file",id,type,"image/png".equals(type)||"video/webm".equals(type)?new byte[]{1,2,3,4,5,6,7,8}:WAV));
        var asset=new JsonObject();asset.addProperty("id",storedId);asset.addProperty("name",id);asset.addProperty("type",type);asset.addProperty("size",record.getByteSize());asset.addProperty("fileRef","/api/v1/files/"+record.getId());asset.addProperty("sha256",record.getSha256());asset.addProperty("projectId",projectId);asset.addProperty("source",source);if(expected!=null)asset.addProperty("expectedScript",expected);asset.addProperty("createdAt","2026-12-16T00:00:00Z");
        var p=new JsonObject();p.add("asset",asset);command("ADD_ASSET",p);
        return record.getSha256();
    }
    String imageCandidate(String batchId,String id)throws Exception{
        String assetId=storedAssetId("asset_"+id);addAsset("asset_"+id,"image/png","人工上传",null);
        command("IMPORT_VISUAL_CANDIDATE",json("{\"id\":\""+id+"\",\"batchId\":\""+batchId+"\",\"assetId\":\""+assetId+"\",\"costCents\":0}"));
        return assetId;
    }
    String videoCandidate(String batchId,String id,long duration)throws Exception{
        String assetId=storedAssetId("asset_"+id);addAsset("asset_"+id,"video/webm","人工上传",null);
        command("IMPORT_VISUAL_CANDIDATE",json("{\"id\":\""+id+"\",\"batchId\":\""+batchId+"\",\"assetId\":\""+assetId+"\",\"costCents\":0,\"durationMs\":"+duration+"}"));
        return assetId;
    }
    void imageBatch(String id){command("CREATE_VISUAL_BATCH",json("{\"id\":\""+id+"\",\"needId\":\"n\",\"mediaKind\":\"IMAGE\",\"prompt\":\"角色设定\",\"externalModel\":\"fixture\",\"parameters\":{},\"budgetCents\":0}"));}
    void videoBatch(String id){command("CREATE_VISUAL_BATCH",json("{\"id\":\""+id+"\",\"needId\":\"n\",\"mediaKind\":\"VIDEO\",\"prompt\":\"镜头\",\"externalModel\":\"fixture\",\"parameters\":{},\"budgetCents\":0}"));}
    JsonObject localBatch(String id){
        return json("{\"id\":\""+id+"\",\"needId\":\"n\",\"mediaKind\":\"VIDEO\",\"prompt\":\"使用<Picture 1>、<Video 1>、<Audio 1>\",\"externalModel\":\"本机 H3\",\"parameters\":{\"localComfyTemplateId\":\"local-h3-video-v1\"},\"budgetCents\":0}");
    }
    JsonObject latestBatch(){var batches=workbench().getAsJsonArray("batches");return batches.get(batches.size()-1).getAsJsonObject();}

    void completeVoiceScript(String speaker,String line) {
        var state=workspace.load();
        var p=state.getAsJsonArray("projects").asList().stream().map(JsonElement::getAsJsonObject).filter(x->x.get("id").getAsString().equals(projectId)).findFirst().orElseThrow();
        var nodes=p.getAsJsonObject("nodes");
        String n22="{\"segments\":[{\"id\":\"S01\",\"action\":\"洞底认师。\",\"transition\":\"接下一镜。\",\"dialogue\":[{\"speaker\":\""+speaker+"\",\"text\":\""+line+"\"}]}],\"claims\":[],\"sourceRefs\":[\"虚构隔离测试\"],\"estimatedDurationMs\":2000}";
        String n23="{\"spokenScript\":\""+speaker+"："+line+"\",\"pronunciationGuide\":[],\"timingEstimate\":1,\"previewRefs\":[]}";
        for(var pair:List.of(Map.entry("N22",n22),Map.entry("N23",n23))){
            var node=nodes.getAsJsonObject(pair.getKey());node.addProperty("status","COMPLETED");node.addProperty("draft",pair.getValue());node.addProperty("output",pair.getValue());node.addProperty("revision",1);
        }
        long version=state.get("version").getAsLong();state.addProperty("version",version+1);
        assertEquals(1,mapper.updateWorkspace("local",state.toString(),version));
    }
    void cast(String speaker,String roleId,String version){
        command("SET_VOICE_CAST",json("{\"cast\":[{\"speaker\":\""+speaker+"\",\"roleId\":\""+roleId+"\",\"name\":\"音色\",\"version\":\""+version+"\"}]}"));
    }
    String addMimoAsset(String id,String fileName,String speaker,String text,String roleId,String version)throws Exception{
        String sha=addAsset(id,"audio/wav","MiMo 配音 "+runId+"/"+fileName,text);
        var line=new JsonObject();line.addProperty("speaker",speaker);line.addProperty("text",text);line.addProperty("roleId",roleId);line.addProperty("version",version);line.addProperty("audio","001.wav");line.addProperty("sha256",sha);
        var manifest=new JsonObject();manifest.addProperty("id",runId);manifest.addProperty("projectId",projectId);manifest.addProperty("status","done");manifest.addProperty("audio","combined.wav");manifest.addProperty("sha256",sha);var lines=new JsonArray();lines.add(line);manifest.add("lines",lines);
        jdbc.update("INSERT INTO creator_dub_run(id,project_id,manifest_json) VALUES(?,?,?)",runId,projectId,manifest.toString());
        jdbc.update("INSERT INTO creator_dub_audio(run_id,file_name,sha256,content) VALUES(?,?,?,?)",runId,"001.wav",sha,WAV);
        jdbc.update("INSERT INTO creator_dub_audio(run_id,file_name,sha256,content) VALUES(?,?,?,?)",runId,"combined.wav",sha,WAV);
        return sha;
    }

    @Test void characterSaveValidatesNamesCandidatesViewsAndKeepsSnapshots()throws Exception{
        imageBatch("images");imageCandidate("images","front1");imageCandidate("images","front2");imageCandidate("images","side1");
        videoBatch("videos");videoCandidate("videos","v1",5000);
        command("SAVE_VISUAL_CHARACTER",json("{\"id\":\"char1\",\"name\":\"燕道士\",\"description\":\"青灰长袍\",\"views\":{\"front\":\"front1\",\"side\":\"side1\"}}"));
        var characters=workbench().getAsJsonArray("characters");
        assertEquals(1,characters.size());
        var saved=characters.get(0).getAsJsonObject();
        assertEquals("燕道士",saved.get("name").getAsString());
        assertEquals(0,saved.get("revision").getAsInt());
        assertEquals("front1",saved.getAsJsonObject("views").get("front").getAsString());
        assertTrue(saved.has("updatedAt"));

        assertEquals(400,fails("SAVE_VISUAL_CHARACTER",json("{\"id\":\"char2\",\"name\":\"燕道士\",\"description\":\"\",\"views\":{\"front\":\"front1\"}}")).getStatus());
        assertEquals(400,fails("SAVE_VISUAL_CHARACTER",json("{\"id\":\"char2\",\"name\":\"重复图片\",\"description\":\"\",\"views\":{\"front\":\"front1\",\"side\":\"front1\"}}")).getStatus());
        assertEquals(400,fails("SAVE_VISUAL_CHARACTER",json("{\"id\":\"char2\",\"name\":\"空视图\",\"description\":\"\",\"views\":{}}")).getStatus());
        assertEquals(400,fails("SAVE_VISUAL_CHARACTER",json("{\"id\":\"char2\",\"name\":\"未知视图\",\"description\":\"\",\"views\":{\"back\":\"front1\"}}")).getStatus());
        assertEquals(400,fails("SAVE_VISUAL_CHARACTER",json("{\"id\":\"char2\",\"name\":\"视频视图\",\"description\":\"\",\"views\":{\"front\":\"v1\"}}")).getStatus());
        assertEquals(400,fails("SAVE_VISUAL_CHARACTER",json("{\"id\":\"char2\",\"name\":\"过长\",\"description\":\"\",\"views\":{\"front\":\""+"x".repeat(80)+"\"}}")).getStatus());
        command("SET_VISUAL_CANDIDATE_STATUS",json("{\"candidateId\":\"front2\",\"status\":\"REJECTED\"}"));
        assertEquals(400,fails("SAVE_VISUAL_CHARACTER",json("{\"id\":\"char2\",\"name\":\"淘汰图\",\"description\":\"\",\"views\":{\"front\":\"front2\"}}")).getStatus());
        imageCandidate("images","front3");

        var batch=localBatch("local_char");
        batch.add("references",arr("[{\"candidateId\":\"front1\",\"role\":\"CHARACTER\",\"characterId\":\"char1\",\"view\":\"front\"}]"));
        command("CREATE_VISUAL_BATCH",batch);
        var snapshot=latestBatch().getAsJsonArray("references").get(0).getAsJsonObject().getAsJsonObject("characterSnapshot");
        assertEquals("char1",snapshot.get("id").getAsString());
        assertEquals("燕道士",snapshot.get("name").getAsString());
        assertEquals(0,snapshot.get("revision").getAsInt());

        command("SAVE_VISUAL_CHARACTER",json("{\"id\":\"char1\",\"name\":\"燕道士改\",\"description\":\"新设定\",\"views\":{\"front\":\"front3\"}}"));
        var updated=workbench().getAsJsonArray("characters").get(0).getAsJsonObject();
        assertEquals("燕道士改",updated.get("name").getAsString());
        assertEquals(1,updated.get("revision").getAsInt());
        assertEquals("front3",updated.getAsJsonObject("views").get("front").getAsString());
        assertEquals(1,workbench().getAsJsonArray("characters").size());
        var oldSnapshot=workbench().getAsJsonArray("batches").asList().stream().map(JsonElement::getAsJsonObject).filter(x->x.get("id").getAsString().equals("local_char")).findFirst().orElseThrow().getAsJsonArray("references").get(0).getAsJsonObject().getAsJsonObject("characterSnapshot");
        assertEquals("燕道士",oldSnapshot.get("name").getAsString());
        assertEquals(0,oldSnapshot.get("revision").getAsInt());
    }

    @Test void localBatchFreezesExtendedArraysInOrderAndRejectsSpoofedValues()throws Exception{
        imageBatch("images");imageCandidate("images","front1");imageCandidate("images","style1");
        videoBatch("videos");videoCandidate("videos","v1",5000);videoCandidate("videos","v2",7000);
        addAsset("voice","audio/wav","人工上传",null);
        command("SAVE_VISUAL_CHARACTER",json("{\"id\":\"char1\",\"name\":\"燕道士\",\"description\":\"青衣\",\"views\":{\"front\":\"front1\"}}"));
        var batch=localBatch("local_full");
        batch.add("references",arr("[{\"candidateId\":\"front1\",\"role\":\"CHARACTER\",\"characterId\":\"char1\",\"view\":\"front\",\"fileRef\":\"/api/v1/files/forged\",\"sha256\":\"0000000000000000000000000000000000000000000000000000000000000000\"},{\"candidateId\":\"style1\",\"role\":\"STYLE\"}]"));
        batch.add("videoReferences",arr("[{\"candidateId\":\"v1\",\"fileRef\":\"/api/v1/files/forged\",\"sha256\":\"forged\"},{\"candidateId\":\"v2\"}]"));
        batch.add("audioReferences",arr("[{\"assetId\":\""+storedAssetId("voice")+"\",\"fileRef\":\"/api/v1/files/forged\"}]"));
        batch.add("guides",arr("[{\"kind\":\"IMAGE\",\"candidateId\":\"front1\",\"frameIndex\":0},{\"kind\":\"TAIL\",\"candidateId\":\"v1\",\"frameIndex\":24,\"clipFrames\":22}]"));
        command("CREATE_VISUAL_BATCH",batch);
        var saved=latestBatch();
        var references=saved.getAsJsonArray("references");
        assertEquals(2,references.size());
        var first=references.get(0).getAsJsonObject();
        assertEquals("front1",first.get("candidateId").getAsString());
        assertEquals("char1",first.get("characterId").getAsString());
        assertEquals("front",first.get("view").getAsString());
        assertTrue(first.get("fileRef").getAsString().matches("/api/v1/files/[A-Za-z0-9_-]+"));
        assertFalse(first.get("fileRef").getAsString().contains("forged"));
        assertNotEquals("0".repeat(64),first.get("sha256").getAsString());
        assertEquals("char1",first.getAsJsonObject("characterSnapshot").get("id").getAsString());
        var candidate=findCandidate("front1");
        assertEquals(candidate.get("fileRef").getAsString(),first.get("fileRef").getAsString());
        assertEquals(candidate.get("sha256").getAsString(),first.get("sha256").getAsString());
        assertEquals("style1",references.get(1).getAsJsonObject().get("candidateId").getAsString());

        var videos=saved.getAsJsonArray("videoReferences");
        assertEquals("v1",videos.get(0).getAsJsonObject().get("candidateId").getAsString());
        assertEquals(5000,videos.get(0).getAsJsonObject().get("durationMs").getAsLong());
        assertEquals(7000,videos.get(1).getAsJsonObject().get("durationMs").getAsLong());
        assertEquals(findCandidate("v1").get("sha256").getAsString(),videos.get(0).getAsJsonObject().get("sha256").getAsString());
        var audios=saved.getAsJsonArray("audioReferences");
        assertEquals(storedAssetId("voice"),audios.get(0).getAsJsonObject().get("assetId").getAsString());
        assertTrue(audios.get(0).getAsJsonObject().get("sha256").getAsString().matches("[a-f0-9]{64}"));
        var guides=saved.getAsJsonArray("guides");
        assertEquals(2,guides.size());
        assertEquals("IMAGE",guides.get(0).getAsJsonObject().get("kind").getAsString());
        assertEquals(0,guides.get(0).getAsJsonObject().get("frameIndex").getAsInt());
        assertEquals("TAIL",guides.get(1).getAsJsonObject().get("kind").getAsString());
        assertEquals(22,guides.get(1).getAsJsonObject().get("clipFrames").getAsInt());
        assertEquals(5000,guides.get(1).getAsJsonObject().get("durationMs").getAsLong());
    }

    @Test void sceneAndCameraRolesFreezeInOrderAndRejectInvalidCameraAndCharacterFields()throws Exception{
        imageBatch("images");
        for(String id:List.of("scene1","scene2","front1","style1","general1","camera1","camera2","extra1","extra2","extra3"))imageCandidate("images",id);
        command("SAVE_VISUAL_CHARACTER",json("{\"id\":\"char1\",\"name\":\"燕道士\",\"description\":\"青衣\",\"views\":{\"front\":\"front1\"}}"));
        var batch=localBatch("scene_camera");
        batch.add("references",arr("""
          [{"candidateId":"scene1","role":"SCENE"},
           {"candidateId":"front1","role":"CHARACTER","characterId":"char1","view":"front","fileRef":"/api/v1/files/forged","sha256":"forged","characterSnapshot":{"id":"char1","name":"伪造","description":"伪造","revision":99}},
           {"candidateId":"camera1","role":"CAMERA"},
           {"candidateId":"style1","role":"STYLE"},
           {"candidateId":"general1","role":"GENERAL"}]
          """));
        command("CREATE_VISUAL_BATCH",batch);
        var references=latestBatch().getAsJsonArray("references");
        assertEquals(5,references.size());
        List<String> roles=List.of("SCENE","CHARACTER","CAMERA","STYLE","GENERAL");
        for(int i=0;i<roles.size();i++){
            var ref=references.get(i).getAsJsonObject();
            assertEquals(roles.get(i),ref.get("role").getAsString());
            var candidate=findCandidate(ref.get("candidateId").getAsString());
            assertEquals(candidate.get("fileRef").getAsString(),ref.get("fileRef").getAsString());
            assertEquals(candidate.get("sha256").getAsString(),ref.get("sha256").getAsString());
            if("CHARACTER".equals(roles.get(i))){
                assertEquals("char1",ref.get("characterId").getAsString());
                assertEquals("front",ref.get("view").getAsString());
                assertEquals("燕道士",ref.getAsJsonObject("characterSnapshot").get("name").getAsString());
                assertEquals(0,ref.getAsJsonObject("characterSnapshot").get("revision").getAsInt());
            }else{
                assertFalse(ref.has("characterId"));
                assertFalse(ref.has("view"));
                assertFalse(ref.has("characterSnapshot"));
            }
        }

        var sceneOnly=localBatch("scene_only");
        sceneOnly.add("references",arr("[{\"candidateId\":\"scene1\",\"role\":\"SCENE\"},{\"candidateId\":\"camera1\",\"role\":\"CAMERA\"}]"));
        command("CREATE_VISUAL_BATCH",sceneOnly);
        assertEquals(2,latestBatch().getAsJsonArray("references").size());

        var nine=localBatch("scene_camera_nine");
        nine.add("references",arr("""
          [{"candidateId":"scene1","role":"SCENE"},{"candidateId":"scene2","role":"SCENE"},
           {"candidateId":"front1","role":"CHARACTER","characterId":"char1","view":"front"},
           {"candidateId":"camera1","role":"CAMERA"},{"candidateId":"style1","role":"STYLE"},
           {"candidateId":"general1","role":"GENERAL"},{"candidateId":"extra1","role":"GENERAL"},
           {"candidateId":"extra2","role":"GENERAL"},{"candidateId":"extra3","role":"GENERAL"}]
          """));
        command("CREATE_VISUAL_BATCH",nine);
        assertEquals(9,latestBatch().getAsJsonArray("references").size());

        var ten=localBatch("scene_camera_ten");
        ten.add("references",arr("""
          [{"candidateId":"scene1","role":"SCENE"},{"candidateId":"scene2","role":"SCENE"},
           {"candidateId":"front1","role":"CHARACTER","characterId":"char1","view":"front"},
           {"candidateId":"camera1","role":"CAMERA"},{"candidateId":"style1","role":"STYLE"},
           {"candidateId":"general1","role":"GENERAL"},{"candidateId":"extra1","role":"GENERAL"},
           {"candidateId":"extra2","role":"GENERAL"},{"candidateId":"extra3","role":"GENERAL"},
           {"candidateId":"camera2","role":"CAMERA"}]
          """));
        assertEquals(400,fails("CREATE_VISUAL_BATCH",ten).getStatus());

        var duplicateCamera=localBatch("duplicate_camera").deepCopy();
        duplicateCamera.add("references",arr("[{\"candidateId\":\"camera1\",\"role\":\"CAMERA\"},{\"candidateId\":\"camera2\",\"role\":\"CAMERA\"}]"));
        assertEquals(400,fails("CREATE_VISUAL_BATCH",duplicateCamera).getStatus());
        var sameCamera=localBatch("same_camera").deepCopy();
        sameCamera.add("references",arr("[{\"candidateId\":\"camera1\",\"role\":\"CAMERA\"},{\"candidateId\":\"camera1\",\"role\":\"CAMERA\"}]"));
        assertEquals(400,fails("CREATE_VISUAL_BATCH",sameCamera).getStatus());

        var invalidCases=List.of(
                "[{\"candidateId\":\"camera1\",\"role\":\"CAMERA\",\"characterId\":\"char1\",\"view\":\"front\"}]",
                "[{\"candidateId\":\"scene1\",\"role\":\"SCENE\",\"characterId\":\"char1\",\"view\":\"front\"}]",
                "[{\"candidateId\":\"scene1\",\"role\":\"SCENE\",\"characterSnapshot\":{\"id\":\"char1\",\"name\":\"燕道士\",\"description\":\"\",\"revision\":0}}]",
                "[{\"candidateId\":\"camera1\",\"role\":\"CAMERA\",\"characterSnapshot\":{\"id\":\"char1\",\"name\":\"燕道士\",\"description\":\"\",\"revision\":0}}]",
                "[{\"candidateId\":\"front1\",\"role\":\"CHARACTER\",\"characterSnapshot\":{\"id\":\"char1\",\"name\":\"燕道士\",\"description\":\"\",\"revision\":0}}]",
                "[{\"candidateId\":\"scene1\",\"role\":\"BACKGROUND\"}]");
        int index=0;
        for(var raw:invalidCases){
            var invalid=localBatch("invalid_role_"+(index++)).deepCopy();
            invalid.add("references",arr(raw));
            assertEquals(400,fails("CREATE_VISUAL_BATCH",invalid).getStatus(),raw);
        }

        var nonLocal=json("{\"id\":\"nonlocal_scene\",\"needId\":\"n\",\"mediaKind\":\"VIDEO\",\"prompt\":\"x\",\"externalModel\":\"fixture\",\"parameters\":{},\"budgetCents\":0}");
        nonLocal.add("references",arr("[{\"candidateId\":\"scene1\",\"role\":\"SCENE\"}]"));
        assertEquals(400,fails("CREATE_VISUAL_BATCH",nonLocal).getStatus());
        var nonLocalCamera=json("{\"id\":\"nonlocal_camera\",\"needId\":\"n\",\"mediaKind\":\"VIDEO\",\"prompt\":\"x\",\"externalModel\":\"fixture\",\"parameters\":{},\"budgetCents\":0}");
        nonLocalCamera.add("references",arr("[{\"candidateId\":\"camera1\",\"role\":\"CAMERA\"}]"));
        assertEquals(400,fails("CREATE_VISUAL_BATCH",nonLocalCamera).getStatus());

        var adoptScene=json("{\"id\":\"placement_scene\",\"candidateId\":\"front1\",\"purpose\":\"REFERENCE\",\"referenceRole\":\"SCENE\",\"reason\":\"不扩宽\"}");
        assertEquals(400,fails("ADOPT_VISUAL_CANDIDATE",adoptScene).getStatus());
        var adoptCamera=json("{\"id\":\"placement_camera\",\"candidateId\":\"front1\",\"purpose\":\"REFERENCE\",\"referenceRole\":\"CAMERA\",\"reason\":\"不扩宽\"}");
        assertEquals(400,fails("ADOPT_VISUAL_CANDIDATE",adoptCamera).getStatus());
    }

    JsonObject findCandidate(String id){for(var raw:workbench().getAsJsonArray("candidates"))if(id.equals(raw.getAsJsonObject().get("id").getAsString()))return raw.getAsJsonObject();throw new IllegalArgumentException(id);}

    @Test void limitsTypesOwnershipHashGuidesAndLegacyAudioRulesAreEnforced()throws Exception{
        imageBatch("images");
        for(int i=0;i<10;i++)imageCandidate("images","img"+i);
        videoBatch("videos");
        for(int i=0;i<4;i++)videoCandidate("videos","vid"+i,5000);
        addAsset("voice","audio/wav","人工上传",null);
        addAsset("voice2","audio/wav","人工上传",null);
        addAsset("other","audio/wav","人工上传",null);
        String voiceId=storedAssetId("voice"),voice2Id=storedAssetId("voice2"),otherId=storedAssetId("other");
        var state=workspace.load();
        for(var raw:state.getAsJsonArray("assets"))if(otherId.equals(raw.getAsJsonObject().get("id").getAsString()))raw.getAsJsonObject().addProperty("projectId","foreign_project");
        long version=state.get("version").getAsLong();state.addProperty("version",version+1);assertEquals(1,mapper.updateWorkspace("local",state.toString(),version));

        var overImages=localBatch("over_images").deepCopy();
        var refs=new JsonArray();for(int i=0;i<10;i++){var r=new JsonObject();r.addProperty("candidateId","img"+i);r.addProperty("role","STYLE");refs.add(r);}overImages.add("references",refs);
        assertEquals(400,fails("CREATE_VISUAL_BATCH",overImages).getStatus());

        var overVideos=localBatch("over_videos").deepCopy();var vrefs=new JsonArray();for(int i=0;i<4;i++){var r=new JsonObject();r.addProperty("candidateId","vid"+i);vrefs.add(r);}overVideos.add("videoReferences",vrefs);
        assertEquals(400,fails("CREATE_VISUAL_BATCH",overVideos).getStatus());
        var overAudios=localBatch("over_audios").deepCopy();var arefs=new JsonArray();for(String id:List.of(voiceId,voice2Id,voiceId,voice2Id)){var r=new JsonObject();r.addProperty("assetId",id);arefs.add(r);}overAudios.add("audioReferences",arefs);
        assertEquals(400,fails("CREATE_VISUAL_BATCH",overAudios).getStatus());
        var overGuides=localBatch("over_guides").deepCopy();var guides=new JsonArray();for(int i=0;i<10;i++){var g=new JsonObject();g.addProperty("kind","IMAGE");g.addProperty("candidateId","img0");g.addProperty("frameIndex",i);guides.add(g);}overGuides.add("guides",guides);
        assertEquals(400,fails("CREATE_VISUAL_BATCH",overGuides).getStatus());

        var nonLocal=json("{\"id\":\"nonlocal\",\"needId\":\"n\",\"mediaKind\":\"VIDEO\",\"prompt\":\"x\",\"externalModel\":\"fixture\",\"parameters\":{},\"budgetCents\":0}");
        nonLocal.add("videoReferences",arr("[{\"candidateId\":\"vid0\"}]"));
        assertEquals(400,fails("CREATE_VISUAL_BATCH",nonLocal).getStatus());

        var wrongView=localBatch("wrong_view").deepCopy();
        wrongView.add("references",arr("[{\"candidateId\":\"img0\",\"role\":\"CHARACTER\",\"characterId\":\"missing\",\"view\":\"front\"}]"));
        assertEquals(400,fails("CREATE_VISUAL_BATCH",wrongView).getStatus());
        command("SAVE_VISUAL_CHARACTER",json("{\"id\":\"char1\",\"name\":\"燕道士\",\"description\":\"\",\"views\":{\"front\":\"img0\"}}"));
        wrongView=localBatch("wrong_view2").deepCopy();
        wrongView.add("references",arr("[{\"candidateId\":\"img1\",\"role\":\"CHARACTER\",\"characterId\":\"char1\",\"view\":\"front\"}]"));
        assertEquals(400,fails("CREATE_VISUAL_BATCH",wrongView).getStatus());
        var unpaired=localBatch("unpaired").deepCopy();
        unpaired.add("references",arr("[{\"candidateId\":\"img0\",\"role\":\"CHARACTER\",\"characterId\":\"char1\"}]"));
        assertEquals(400,fails("CREATE_VISUAL_BATCH",unpaired).getStatus());
        var wrongRole=localBatch("wrong_role").deepCopy();
        wrongRole.add("references",arr("[{\"candidateId\":\"img0\",\"role\":\"STYLE\",\"characterId\":\"char1\",\"view\":\"front\"}]"));
        assertEquals(400,fails("CREATE_VISUAL_BATCH",wrongRole).getStatus());

        var duplicateGuide=localBatch("dup_guide").deepCopy();
        duplicateGuide.add("guides",arr("[{\"kind\":\"IMAGE\",\"candidateId\":\"img0\",\"frameIndex\":0},{\"kind\":\"TAIL\",\"candidateId\":\"vid0\",\"frameIndex\":0,\"clipFrames\":5}]"));
        assertEquals(400,fails("CREATE_VISUAL_BATCH",duplicateGuide).getStatus());
        var overlapTailImage=localBatch("overlap_tail_image").deepCopy();
        overlapTailImage.add("guides",arr("[{\"kind\":\"TAIL\",\"candidateId\":\"vid0\",\"frameIndex\":0,\"clipFrames\":5},{\"kind\":\"IMAGE\",\"candidateId\":\"img0\",\"frameIndex\":4}]"));
        assertEquals(400,fails("CREATE_VISUAL_BATCH",overlapTailImage).getStatus());
        var overlapImageTail=localBatch("overlap_image_tail").deepCopy();
        overlapImageTail.add("guides",arr("[{\"kind\":\"IMAGE\",\"candidateId\":\"img0\",\"frameIndex\":4},{\"kind\":\"TAIL\",\"candidateId\":\"vid0\",\"frameIndex\":0,\"clipFrames\":5}]"));
        assertEquals(400,fails("CREATE_VISUAL_BATCH",overlapImageTail).getStatus());
        var overlapTailTail=localBatch("overlap_tail_tail").deepCopy();
        overlapTailTail.add("guides",arr("[{\"kind\":\"TAIL\",\"candidateId\":\"vid0\",\"frameIndex\":10,\"clipFrames\":22},{\"kind\":\"TAIL\",\"candidateId\":\"vid1\",\"frameIndex\":30,\"clipFrames\":5}]"));
        assertEquals(400,fails("CREATE_VISUAL_BATCH",overlapTailTail).getStatus());
        var overlapTailTailReverse=localBatch("overlap_tail_tail_reverse").deepCopy();
        overlapTailTailReverse.add("guides",arr("[{\"kind\":\"TAIL\",\"candidateId\":\"vid1\",\"frameIndex\":30,\"clipFrames\":5},{\"kind\":\"TAIL\",\"candidateId\":\"vid0\",\"frameIndex\":10,\"clipFrames\":22}]"));
        assertEquals(400,fails("CREATE_VISUAL_BATCH",overlapTailTailReverse).getStatus());
        var adjacentGuides=localBatch("adjacent_guides").deepCopy();
        adjacentGuides.add("guides",arr("[{\"kind\":\"TAIL\",\"candidateId\":\"vid0\",\"frameIndex\":0,\"clipFrames\":5},{\"kind\":\"IMAGE\",\"candidateId\":\"img0\",\"frameIndex\":5},{\"kind\":\"TAIL\",\"candidateId\":\"vid1\",\"frameIndex\":6,\"clipFrames\":22},{\"kind\":\"IMAGE\",\"candidateId\":\"img0\",\"frameIndex\":28}]"));
        command("CREATE_VISUAL_BATCH",adjacentGuides);
        assertEquals(4,latestBatch().getAsJsonArray("guides").size());
        var badFrame=localBatch("bad_frame").deepCopy();
        badFrame.add("guides",arr("[{\"kind\":\"IMAGE\",\"candidateId\":\"img0\",\"frameIndex\":-1}]"));
        assertEquals(400,fails("CREATE_VISUAL_BATCH",badFrame).getStatus());
        var badClip=localBatch("bad_clip").deepCopy();
        badClip.add("guides",arr("[{\"kind\":\"TAIL\",\"candidateId\":\"vid0\",\"frameIndex\":0,\"clipFrames\":10}]"));
        assertEquals(400,fails("CREATE_VISUAL_BATCH",badClip).getStatus());
        var badTailType=localBatch("bad_tail_type").deepCopy();
        badTailType.add("guides",arr("[{\"kind\":\"TAIL\",\"candidateId\":\"img0\",\"frameIndex\":0,\"clipFrames\":5}]"));
        assertEquals(400,fails("CREATE_VISUAL_BATCH",badTailType).getStatus());
        var unknownGuide=localBatch("unknown_guide").deepCopy();
        unknownGuide.add("guides",arr("[{\"kind\":\"MIDDLE\",\"candidateId\":\"img0\",\"frameIndex\":0}]"));
        assertEquals(400,fails("CREATE_VISUAL_BATCH",unknownGuide).getStatus());

        var otherProject=localBatch("other_project").deepCopy();
        otherProject.add("audioReferences",arr("[{\"assetId\":\""+otherId+"\"}]"));
        assertEquals(400,fails("CREATE_VISUAL_BATCH",otherProject).getStatus());
        var tampered=workspace.load();
        for(var raw:tampered.getAsJsonArray("assets"))if(voiceId.equals(raw.getAsJsonObject().get("id").getAsString()))raw.getAsJsonObject().addProperty("sha256","0".repeat(64));
        version=tampered.get("version").getAsLong();tampered.addProperty("version",version+1);assertEquals(1,mapper.updateWorkspace("local",tampered.toString(),version));
        var badHash=localBatch("bad_hash").deepCopy();
        badHash.add("audioReferences",arr("[{\"assetId\":\""+voiceId+"\"}]"));
        assertEquals(400,fails("CREATE_VISUAL_BATCH",badHash).getStatus());

        var legacy=localBatch("legacy_audio").deepCopy();
        legacy.getAsJsonObject("parameters").addProperty("dialogueAudioAssetId",voice2Id);
        command("CREATE_VISUAL_BATCH",legacy);
        assertEquals(voice2Id,latestBatch().getAsJsonObject("parameters").get("dialogueAudioAssetId").getAsString());
        var conflict=localBatch("conflict_audio").deepCopy();
        conflict.getAsJsonObject("parameters").addProperty("dialogueAudioAssetId",voice2Id);
        conflict.add("audioReferences",arr("[{\"assetId\":\""+voice2Id+"\"}]"));
        assertEquals(400,fails("CREATE_VISUAL_BATCH",conflict).getStatus());

        var old=json("{\"id\":\"old_refs\",\"needId\":\"n\",\"mediaKind\":\"VIDEO\",\"prompt\":\"旧批次\",\"externalModel\":\"fixture\",\"parameters\":{},\"budgetCents\":0}");
        var oldRefs=new JsonArray();for(int i=0;i<8;i++){var r=new JsonObject();r.addProperty("candidateId","img"+i);r.addProperty("role",i==0?"FIRST_FRAME":"STYLE");oldRefs.add(r);}old.add("references",oldRefs);
        command("CREATE_VISUAL_BATCH",old);
        assertEquals(8,latestBatch().getAsJsonArray("references").size());
        var tooMany=old.deepCopy();tooMany.addProperty("id","old_refs9");tooMany.getAsJsonArray("references").add(oldRefs.get(0).deepCopy());
        assertEquals(400,fails("CREATE_VISUAL_BATCH",tooMany).getStatus());
    }

    @Test void mimoVerifierAndAudioGuideFollowCurrentScriptAndCast()throws Exception{
        completeVoiceScript("燕道士","师父。");
        cast("燕道士","role_a","1.0.0");
        String mimoId=storedAssetId("mimo");
        String sha=addMimoAsset("mimo","combined.wav","燕道士","师父。","role_a","1.0.0");
        var asset=findAsset("mimo");
        assertDoesNotThrow(()->mimoTracks.requireCurrent(project(),asset,sha));
        assertEquals(409,assertThrows(BusinessException.class,()->mimoTracks.requireCurrent(project(),asset,"0".repeat(64))).getStatus());
        assertTrue(assertThrows(BusinessException.class,()->mimoTracks.requireCurrent(project(),asset,"0".repeat(64))).getMessage().contains("待处理"));
        var spoof=asset.deepCopy();spoof.addProperty("source","人工上传");
        BusinessException spoofError=assertThrows(BusinessException.class,()->mimoTracks.requireCurrent(project(),spoof,sha));
        assertEquals(409,spoofError.getStatus());
        assertTrue(spoofError.getMessage().contains("待处理"));

        imageBatch("images");imageCandidate("images","img0");
        videoBatch("videos");videoCandidate("videos","vid0",5000);
        var batch=localBatch("mimo_local").deepCopy();
        batch.add("guides",arr("[{\"kind\":\"IMAGE\",\"candidateId\":\"img0\",\"frameIndex\":0},{\"kind\":\"AUDIO\",\"assetId\":\""+mimoId+"\",\"frameIndex\":0,\"fileRef\":\"/api/v1/files/forged\"}]"));
        command("CREATE_VISUAL_BATCH",batch);
        var mixedGuides=latestBatch().getAsJsonArray("guides");
        assertEquals(2,mixedGuides.size());
        assertEquals("img0",mixedGuides.get(0).getAsJsonObject().get("candidateId").getAsString());
        var guide=mixedGuides.get(1).getAsJsonObject();
        assertEquals(mimoId,guide.get("assetId").getAsString());
        assertEquals(asset.get("sha256").getAsString(),guide.get("sha256").getAsString());
        assertEquals(asset.get("fileRef").getAsString(),guide.get("fileRef").getAsString());

        var duplicateAudio=localBatch("dup_audio").deepCopy();
        duplicateAudio.add("guides",arr("[{\"kind\":\"AUDIO\",\"assetId\":\""+mimoId+"\",\"frameIndex\":0},{\"kind\":\"AUDIO\",\"assetId\":\""+mimoId+"\",\"frameIndex\":0}]"));
        assertEquals(400,fails("CREATE_VISUAL_BATCH",duplicateAudio).getStatus());
        cast("燕道士","role_a","1.0.1");
        var staleCast=localBatch("stale_cast");
        staleCast.add("guides",arr("[{\"kind\":\"AUDIO\",\"assetId\":\""+mimoId+"\",\"frameIndex\":0}]"));
        BusinessException castError=fails("CREATE_VISUAL_BATCH",staleCast);
        assertEquals(409,castError.getStatus());
        assertTrue(castError.getMessage().contains("待处理"));

        cast("燕道士","role_a","1.0.0");
        completeVoiceScript("燕道士","师父请起。");
        var staleScript=localBatch("stale_script");
        staleScript.add("guides",arr("[{\"kind\":\"AUDIO\",\"assetId\":\""+mimoId+"\",\"frameIndex\":0}]"));
        BusinessException scriptError=fails("CREATE_VISUAL_BATCH",staleScript);
        assertEquals(409,scriptError.getStatus());
        assertTrue(scriptError.getMessage().contains("待处理"));
    }

    JsonObject findAsset(String id){String storedId=storedAssetId(id);for(var raw:workspace.load().getAsJsonArray("assets"))if(storedId.equals(raw.getAsJsonObject().get("id").getAsString()))return raw.getAsJsonObject();throw new IllegalArgumentException(id);}

    @Test void missingDubTableReportsPendingWithoutDatabaseDetails()throws Exception{
        completeVoiceScript("燕道士","师父。");
        cast("燕道士","role_a","1.0.0");
        String mimoId=storedAssetId("mimo");
        String sha=addMimoAsset("mimo","combined.wav","燕道士","师父。","role_a","1.0.0");
        var asset=findAsset("mimo");
        jdbc.execute("DROP TABLE creator_dub_audio");
        BusinessException error=assertThrows(BusinessException.class,()->mimoTracks.requireCurrent(project(),asset,sha));
        assertEquals(503,error.getStatus());
        assertTrue(error.getMessage().contains("待处理"));
        assertFalse(error.getMessage().toLowerCase(Locale.ROOT).contains("creator_dub"));
        assertFalse(error.getMessage().toLowerCase(Locale.ROOT).contains("select"));
        assertFalse(error.getMessage().toLowerCase(Locale.ROOT).contains("jdbc"));
        var noTable=localBatch("no_table").deepCopy();
        noTable.add("guides",arr("[{\"kind\":\"AUDIO\",\"assetId\":\""+mimoId+"\",\"frameIndex\":0}]"));
        assertEquals(503,fails("CREATE_VISUAL_BATCH",noTable).getStatus());
    }
}
