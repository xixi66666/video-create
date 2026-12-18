package cn.creator.workbench.service;

import cn.creator.workbench.api.WorkspaceCommand;
import cn.creator.workbench.persistence.WorkspaceMapper;
import com.google.gson.*;
import org.junit.jupiter.api.*;
import org.junit.jupiter.api.io.TempDir;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.mock.web.MockMultipartFile;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import java.nio.file.*;
import java.util.*;
import static org.junit.jupiter.api.Assertions.*;

@SpringBootTest(properties={"spring.datasource.url=jdbc:h2:mem:visualneeds;MODE=MySQL;DB_CLOSE_DELAY=-1"})
class VisualCandidateServiceTest {
    @TempDir static Path files;
    @DynamicPropertySource static void properties(DynamicPropertyRegistry registry){registry.add("workbench.files-dir",()->files.toString());}
    @Autowired WorkspaceService workspace;
    @Autowired MediaService media;
    @Autowired WorkspaceMapper mapper;
    String projectId;
    String assetPrefix;
    JsonObject json(String value){return JsonParser.parseString(value).getAsJsonObject();}
    JsonObject project(){return workspace.load().getAsJsonArray("projects").asList().stream().map(JsonElement::getAsJsonObject).filter(p->p.get("id").getAsString().equals(projectId)).findFirst().orElseThrow();}
    void command(String type,JsonObject p){p.addProperty("projectId",projectId);workspace.execute(new WorkspaceCommand(type,p,workspace.load().get("version").getAsLong()));}
    @BeforeEach void prepare(){projectId="visual_"+UUID.randomUUID();assetPrefix=projectId+"_";var p=new JsonObject();p.addProperty("id",projectId);p.addProperty("title","通用画面需求测试");command("CREATE_PROJECT",p);}
    String assetId(String id){return assetPrefix+id;}
    void video()throws Exception{command("CREATE_VISUAL_NEED",json("{\"id\":\"n\",\"title\":\"第12秒表情\",\"productionNodeId\":\"N27\",\"desiredStartMs\":12000,\"desiredEndMs\":15000}"));batch("b","VIDEO");asset("a","video/webm",projectId);command("IMPORT_VISUAL_CANDIDATE",json("{\"id\":\"c\",\"batchId\":\"b\",\"assetId\":\""+assetId("a")+"\",\"durationMs\":10000,\"costCents\":20}"));}
    void batch(String id,String kind){command("CREATE_VISUAL_BATCH",json("{\"id\":\""+id+"\",\"needId\":\"n\",\"mediaKind\":\""+kind+"\",\"prompt\":\"测试画面\",\"externalModel\":\"fixture-v1\",\"parameters\":{},\"budgetCents\":100}"));}
    String asset(String id,String type,String owner)throws Exception{var record=media.save(new MockMultipartFile("file","fixture",type,new byte[]{26,69,-33,-93,1,2,3,4}));var asset=new JsonObject();asset.addProperty("id",assetId(id));asset.addProperty("name",id);asset.addProperty("type",type);asset.addProperty("size",8);asset.addProperty("fileRef","/api/v1/files/"+record.getId());asset.addProperty("sha256",record.getSha256());asset.addProperty("projectId",owner);var p=new JsonObject();p.add("asset",asset);command("ADD_ASSET",p);return record.getId();}
    JsonObject adopt(){return json("{\"id\":\"p1\",\"candidateId\":\"c\",\"purpose\":\"TIMELINE\",\"sourceInMs\":2400,\"sourceOutMs\":3600,\"targetStartMs\":12000,\"targetEndMs\":13200,\"trackId\":\"V1\",\"reason\":\"表情自然\"}");}
    @Test void storyboardPerformanceIsValidatedAndCopiedIntoBatchPromptSnapshot() throws Exception {
        completeStoryboardNodes();
        command("CREATE_VISUAL_NEED",json("{\"id\":\"shotneed\",\"title\":\"洞底认师\",\"productionNodeId\":\"N27\",\"shotId\":\"S02\"}"));
        command("CREATE_VISUAL_BATCH",json("{\"id\":\"shotbatch\",\"needId\":\"shotneed\",\"mediaKind\":\"VIDEO\",\"prompt\":\"洞底冷光\",\"externalModel\":\"fixture\",\"parameters\":{},\"budgetCents\":0}"));
        var saved=project().getAsJsonObject("visualWorkbench").getAsJsonArray("batches").get(0).getAsJsonObject();
        String prompt=saved.get("prompt").getAsString();
        assertTrue(prompt.startsWith("洞底冷光"));
        assertTrue(prompt.contains("动作：抱拳、低头，轻唤师父。"));
        assertTrue(prompt.contains("景别：中景"));
        assertTrue(prompt.contains("接点（剪辑参考"));
        assertTrue(prompt.contains("人物表演（严格按以下顺序执行"));
        assertTrue(prompt.contains("1. 人物：燕道士；触发时机：听到对方说完；可见动作：先看向来人停半拍，抱拳，低头后轻唤师父"));
        assertTrue(prompt.contains("镜头任务：确认拜师"));
        assertTrue(prompt.contains("机位与角度：洞穴低机位略仰"));
        assertTrue(prompt.contains("构图与取景：人物居中，留出洞口微光"));
        assertTrue(prompt.contains("运镜：固定机位，不推拉"));
        assertTrue(prompt.contains("连续性：保持右肩朝洞口，袖口破损位置不变"));
        assertTrue(prompt.contains("起始画面：燕道士双手垂在身侧，视线落在来人脸上"));
        assertTrue(prompt.contains("结束画面：双手抱拳停在胸前，低头，嘴唇合拢"));
        assertTrue(prompt.contains("接点（剪辑参考；本镜生成描述以该镜结束画面为止，不要求生成下一镜）：接下一场"));
        assertTrue(prompt.contains("机位、动作顺序和结束画面以本镜制作要求为准。"));
        assertTrue(prompt.indexOf("起始画面：")<prompt.indexOf("动作："));
        assertTrue(prompt.indexOf("1. 人物：")<prompt.indexOf("结束画面："));
        var shot=saved.getAsJsonObject("storyboardShot");
        assertEquals("S02",shot.get("id").getAsString());
        assertEquals("抱拳、低头，轻唤师父。",shot.get("action").getAsString());
        assertEquals("中景",shot.get("framing").getAsString());
        assertEquals("洞底冷光。",shot.get("prompt").getAsString());
        assertEquals(1,shot.getAsJsonArray("performance").size());
        assertEquals("燕道士",shot.getAsJsonArray("performance").get(0).getAsJsonObject().get("actor").getAsString());
        var savedSpec=shot.getAsJsonObject("productionSpec");
        assertTrue(savedSpec.get("keyShot").getAsBoolean());
        assertEquals("双手抱拳停在胸前，低头，嘴唇合拢",savedSpec.get("endState").getAsString());
        command("CREATE_VISUAL_NEED",json("{\"id\":\"shotneed29\",\"title\":\"辅助镜头\",\"productionNodeId\":\"N29\",\"shotId\":\"S02\"}"));
        command("CREATE_VISUAL_BATCH",json("{\"id\":\"shotbatch29\",\"needId\":\"shotneed29\",\"mediaKind\":\"VIDEO\",\"prompt\":\"辅助冷光\",\"externalModel\":\"fixture\",\"parameters\":{},\"budgetCents\":0}"));
        var saved29=project().getAsJsonObject("visualWorkbench").getAsJsonArray("batches").asList().stream().map(JsonElement::getAsJsonObject).filter(item->item.get("id").getAsString().equals("shotbatch29")).findFirst().orElseThrow();
        assertTrue(saved29.get("prompt").getAsString().contains("结束画面：双手抱拳停在胸前，低头，嘴唇合拢"));
        var plain=json("{\"action\":\"动作\",\"framing\":\"景别\",\"transition\":\"接点\"}");
        assertEquals("动作：动作\n景别：景别\n接点：接点",ProductionScript.shotPrompt(plain));
        var prompted=json("{\"prompt\":\"旧提示\",\"action\":\"动作\",\"framing\":\"景别\",\"transition\":\"接点\"}");
        assertEquals("旧提示\n动作：动作\n景别：景别\n接点：接点",ProductionScript.shotPrompt(prompted));

        var invalid=JsonParser.parseString(n24Text()).getAsJsonObject();
        var entry=invalid.getAsJsonArray("shots").get(1).getAsJsonObject().getAsJsonArray("performance").get(0).getAsJsonObject();
        entry.addProperty("actor",7);
        var error=assertThrows(BusinessException.class,()->ProductionScript.validate(project(),"N24",invalid.toString()));
        assertEquals(400,error.getStatus());
        assertTrue(error.getMessage().contains("actor"));
        entry.addProperty("actor","燕道士");entry.addProperty("cue"," ");
        assertTrue(assertThrows(BusinessException.class,()->ProductionScript.validate(project(),"N24",invalid.toString())).getMessage().contains("cue"));
    }

    @Test void productionSpecTypeErrorsAndKeyShotEndStateAreReportedByShotAndField() {
        completeStoryboardNodes();
        var body=json(n24Text());
        var shot=body.getAsJsonArray("shots").get(1).getAsJsonObject();
        var spec=shot.getAsJsonObject("productionSpec");
        spec.addProperty("endState"," ");
        var error=assertThrows(BusinessException.class,()->ProductionScript.validate(project(),"N24",body.toString()));
        assertEquals(400,error.getStatus());
        assertTrue(error.getMessage().contains("N24 镜头 S02"));
        assertTrue(error.getMessage().contains("productionSpec.endState"));
        spec.addProperty("endState","手停在胸前");
        assertDoesNotThrow(()->{ProductionScript.validate(project(),"N24",body.toString());});
        spec.addProperty("keyShot","true");
        error=assertThrows(BusinessException.class,()->ProductionScript.validate(project(),"N24",body.toString()));
        assertTrue(error.getMessage().contains("productionSpec.keyShot"));
        spec.addProperty("keyShot",true);
        spec.addProperty("cameraMovement",7);
        error=assertThrows(BusinessException.class,()->ProductionScript.validate(project(),"N24",body.toString()));
        assertTrue(error.getMessage().contains("N24 镜头 S02"));
        assertTrue(error.getMessage().contains("productionSpec.cameraMovement"));
        spec.addProperty("cameraMovement","固定");
        shot.addProperty("productionSpec","bad");
        error=assertThrows(BusinessException.class,()->ProductionScript.validate(project(),"N24",body.toString()));
        assertTrue(error.getMessage().contains("N24 镜头 S02"));
        assertTrue(error.getMessage().contains("productionSpec"));
        spec=json("{\"keyShot\":false,\"purpose\":\"\",\"endState\":\" \"}");
        shot.add("productionSpec",spec);
        assertDoesNotThrow(()->{ProductionScript.validate(project(),"N24",body.toString());});
        shot.add("productionSpec",new JsonObject());
        assertDoesNotThrow(()->{ProductionScript.validate(project(),"N24",body.toString());});
        spec=json("{\"keyShot\":true,\"endState\":\"待补\"}");
        shot.add("productionSpec",spec);
        error=assertThrows(BusinessException.class,()->ProductionScript.validate(project(),"N24",body.toString()));
        assertTrue(error.getMessage().contains("productionSpec.endState"));
    }

    private void completeStoryboardNodes(){
        var state=workspace.load();
        var project=state.getAsJsonArray("projects").asList().stream().map(JsonElement::getAsJsonObject).filter(p->p.get("id").getAsString().equals(projectId)).findFirst().orElseThrow();
        var nodes=project.getAsJsonObject("nodes");
        completeNode(nodes,"N22","""
            {"segments":[{"id":"S01","action":"洞底认师，人物先看后拜。","dialogue":[{"speaker":"燕道士","text":"师父。"}],"transition":"接下一镜。"}],"claims":[],"sourceRefs":["虚构隔离测试"],"estimatedDurationMs":2200}
            """.strip());
        completeNode(nodes,"N23","""
            {"spokenScript":"燕道士：师父。","pronunciationGuide":[],"timingEstimate":1,"previewRefs":[]}
            """.strip());
        completeNode(nodes,"N24",n24Text());
        long version=state.get("version").getAsLong();
        state.addProperty("version",version+1);
        assertEquals(1,mapper.updateWorkspace("local",state.toString(),version));
    }
    private static void completeNode(JsonObject nodes,String id,String output){
        var node=nodes.getAsJsonObject(id);
        node.addProperty("status","COMPLETED");node.addProperty("draft",output);node.addProperty("output",output);node.addProperty("revision",1);
    }
    private static String n24Text(){
        return """
            {"shots":[{"id":"S01","action":"眼神停半拍。","framing":"近景","durationMs":800,"source":"生成","transition":"切到抱拳","prompt":"洞底微光。","dialogue":[],"performance":[]},{"id":"S02","action":"抱拳、低头，轻唤师父。","framing":"中景","durationMs":1400,"source":"生成","transition":"接下一场","prompt":"洞底冷光。","dialogue":[{"line":1,"speaker":"燕道士","text":"师父。"}],"performance":[{"actor":"燕道士","cue":"听到对方说完","action":"先看向来人停半拍，抱拳，低头后轻唤师父"}],"productionSpec":{"keyShot":true,"purpose":"确认拜师","cameraPosition":"洞穴低机位略仰","composition":"人物居中，留出洞口微光","cameraMovement":"固定机位，不推拉","continuity":"保持右肩朝洞口，袖口破损位置不变","startState":"燕道士双手垂在身侧，视线落在来人脸上","endState":"双手抱拳停在胸前，低头，嘴唇合拢"}}],"assetNeeds":[],"styleGuideRef":"洞底冷光","animaticRef":"不适用：隔离测试","hardShotTest":"不适用：隔离测试"}
            """.strip();
    }

    @Test void masterUsesFineCutAndReportsMissingOrWithdrawnFootage() throws Exception {
        video();
        command("ADOPT_VISUAL_CANDIDATE",adopt());
        var use=json("{\"nodeId\":\"N31\",\"placementIds\":[\"p1\"]}");
        command("USE_VISUAL_PLAN",use);
        assertEquals("N31",workspace.reviewTimeline(projectId).get("sourceNode").getAsString());
        use.addProperty("nodeId","N32");
        command("USE_VISUAL_PLAN",use);
        var plan=workspace.reviewTimeline(projectId);
        var shot=plan.getAsJsonArray("shots").get(0).getAsJsonObject();
        assertEquals("N32",plan.get("sourceNode").getAsString());
        assertEquals(13200,shot.getAsJsonArray("gaps").get(0).getAsJsonObject().get("startMs").getAsInt());
        assertEquals(2400,shot.getAsJsonArray("segments").get(0).getAsJsonObject().get("sourceInMs").getAsInt());
        command("REMOVE_VISUAL_PLACEMENT",json("{\"placementId\":\"p1\",\"reason\":\"撤销\"}"));
        var stale=workspace.reviewTimeline(projectId).getAsJsonArray("shots").get(0).getAsJsonObject();
        assertFalse(stale.getAsJsonArray("segments").get(0).getAsJsonObject().get("active").getAsBoolean());
        assertEquals(12000,stale.getAsJsonArray("gaps").get(0).getAsJsonObject().get("startMs").getAsInt());
    }

    @Test void productionOwnershipIsRequiredAndSelectionDoesNotCompleteNode()throws Exception{
        video();var before=project().get("nodes").deepCopy();command("CREATE_VISUAL_NEED",json("{\"id\":\"independent\",\"title\":\"待定画面\",\"productionNodeId\":\"N29\"}"));command("ADOPT_VISUAL_CANDIDATE",adopt());var second=adopt();second.addProperty("id","p2");second.addProperty("sourceInMs",4000);second.addProperty("sourceOutMs",5800);second.addProperty("targetStartMs",13200);second.addProperty("targetEndMs",15000);command("ADOPT_VISUAL_CANDIDATE",second);assertEquals(before.getAsJsonObject().getAsJsonObject("N27").get("output"),project().getAsJsonObject("nodes").getAsJsonObject("N27").get("output"));assertEquals("NOT_STARTED",project().getAsJsonObject("nodes").getAsJsonObject("N27").get("status").getAsString());assertEquals(2,project().getAsJsonObject("visualWorkbench").getAsJsonArray("placements").size());
    }
    @Test void rangeOverlapReplacementIdempotencyAndRemovalAreEnforced()throws Exception{
        video();var invalid=adopt();invalid.addProperty("sourceOutMs",11000);assertEquals(400,assertThrows(BusinessException.class,()->command("ADOPT_VISUAL_CANDIDATE",invalid)).getStatus());command("ADOPT_VISUAL_CANDIDATE",adopt());command("ADOPT_VISUAL_CANDIDATE",adopt());assertEquals(1,project().getAsJsonObject("visualWorkbench").getAsJsonArray("placements").size());var overlap=adopt();overlap.addProperty("id","overlap");assertEquals(400,assertThrows(BusinessException.class,()->command("ADOPT_VISUAL_CANDIDATE",overlap)).getStatus());
        var replacement=adopt();replacement.addProperty("id","p2");replacement.addProperty("replacesId","p1");command("ADOPT_VISUAL_CANDIDATE",replacement);command("ADOPT_VISUAL_CANDIDATE",replacement);command("REMOVE_VISUAL_PLACEMENT",json("{\"placementId\":\"p2\",\"reason\":\"换其他画面\"}"));var placements=project().getAsJsonObject("visualWorkbench").getAsJsonArray("placements");assertEquals(2,placements.size());assertFalse(placements.get(0).getAsJsonObject().get("active").getAsBoolean());assertFalse(placements.get(1).getAsJsonObject().get("active").getAsBoolean());
    }
    @Test void imagesCanBeReferencesOrTimedStillsAndKindsCannotBeMixed()throws Exception{
        video();batch("images","IMAGE");asset("pic","image/png",projectId);command("IMPORT_VISUAL_CANDIDATE",json("{\"id\":\"image\",\"batchId\":\"images\",\"assetId\":\""+assetId("pic")+"\",\"costCents\":0}"));command("ADOPT_VISUAL_CANDIDATE",json("{\"id\":\"ref\",\"candidateId\":\"image\",\"purpose\":\"REFERENCE\",\"referenceRole\":\"FIRST_FRAME\",\"reason\":\"人物一致\"}"));command("ADOPT_VISUAL_CANDIDATE",json("{\"id\":\"still\",\"candidateId\":\"image\",\"purpose\":\"TIMELINE\",\"targetStartMs\":12000,\"targetEndMs\":13000,\"reason\":\"静态画面\"}"));assertEquals(400,assertThrows(BusinessException.class,()->command("IMPORT_VISUAL_CANDIDATE",json("{\"id\":\"wrong\",\"batchId\":\"images\",\"assetId\":\""+assetId("a")+"\",\"costCents\":0}"))).getStatus());assertEquals(2,project().getAsJsonObject("visualWorkbench").getAsJsonArray("placements").size());
    }
    @Test void actualEditingUseInvalidatesWithoutOverwritingOutputs()throws Exception{
        video();command("ADOPT_VISUAL_CANDIDATE",adopt());command("USE_VISUAL_PLAN",json("{\"nodeId\":\"N31\",\"placementIds\":[\"p1\"]}"));var state=workspace.load();var p=state.getAsJsonArray("projects").asList().stream().map(JsonElement::getAsJsonObject).filter(x->x.get("id").getAsString().equals(projectId)).findFirst().orElseThrow();for(var entry:p.getAsJsonObject("nodes").entrySet()){var node=entry.getValue().getAsJsonObject();node.addProperty("status","COMPLETED");node.addProperty("revision",1);node.addProperty("draft","原草稿");node.addProperty("output","原产物");}p.getAsJsonObject("nodes").getAsJsonObject("N37").add("dependencies",json("{\"N31\":1}"));long version=state.get("version").getAsLong();state.addProperty("version",version+1);assertEquals(1,mapper.updateWorkspace("local",state.toString(),version));
        var replacement=adopt();replacement.addProperty("id","replacement");replacement.addProperty("replacesId","p1");replacement.addProperty("sourceInMs",3000);replacement.addProperty("sourceOutMs",4200);command("ADOPT_VISUAL_CANDIDATE",replacement);var nodes=project().getAsJsonObject("nodes");assertEquals("NEEDS_REVALIDATION",nodes.getAsJsonObject("N31").get("status").getAsString());assertEquals("NEEDS_REVALIDATION",nodes.getAsJsonObject("N37").get("status").getAsString());assertEquals("COMPLETED",nodes.getAsJsonObject("N29").get("status").getAsString());assertEquals("原草稿",nodes.getAsJsonObject("N31").get("draft").getAsString());assertEquals("原产物",nodes.getAsJsonObject("N31").get("output").getAsString());assertEquals(1,nodes.getAsJsonObject("N31").get("revision").getAsInt());assertEquals(2,nodes.getAsJsonObject("N31").get("visualInputRevision").getAsInt());assertEquals(1,VisualCandidateService.inputs(project(),"N31").getAsJsonArray("placements").size());assertNull(VisualCandidateService.inputs(project(),"N08"));assertEquals("COMPLETED",nodes.getAsJsonObject("N08").get("status").getAsString());
    }
    @Test void legacyMigrationPreservesOriginalDataAndPersistsExactlyOnce(){
        var state=workspace.load();var p=state.getAsJsonArray("projects").get(0).getAsJsonObject();var legacy=json("{\"shots\":[{\"id\":\"old\",\"title\":\"旧镜头\",\"nodeId\":\"N29\",\"selectionRevision\":2,\"selectedCandidateId\":\"old-c\",\"createdAt\":\"\"}],\"batches\":[],\"candidates\":[],\"adoptions\":[{\"previousOutput\":\"旧产物\",\"previousDraft\":\"旧草稿\"}]}");p.add("videoWorkbench",legacy);var before=p.get("nodes").deepCopy();long version=state.get("version").getAsLong();state.addProperty("version",version+1);assertEquals(1,mapper.updateWorkspace("local",state.toString(),version));var migrated=workspace.load();assertEquals(version+2,migrated.get("version").getAsLong());var next=migrated.getAsJsonArray("projects").get(0).getAsJsonObject();assertEquals(legacy,next.get("videoWorkbench"));assertEquals(before,next.get("nodes"));assertEquals(0,next.getAsJsonObject("visualWorkbench").getAsJsonArray("placements").size());assertEquals("old-c",next.getAsJsonObject("visualWorkbench").getAsJsonArray("needs").get(0).getAsJsonObject().get("legacySelectedCandidateId").getAsString());assertEquals(migrated,workspace.load());
    }
    @Test void fileIntegrityBudgetAndCredentialsRemainProtected()throws Exception{
        video();String other=asset("extra","video/webm",projectId);assertEquals(400,assertThrows(BusinessException.class,()->command("IMPORT_VISUAL_CANDIDATE",json("{\"id\":\"over\",\"batchId\":\"b\",\"assetId\":\""+assetId("extra")+"\",\"costCents\":81}"))).getStatus());assertEquals(400,assertThrows(BusinessException.class,()->command("CREATE_VISUAL_BATCH",json("{\"id\":\"bad\",\"needId\":\"n\",\"mediaKind\":\"VIDEO\",\"prompt\":\"x\",\"externalModel\":\"x\",\"budgetCents\":0,\"parameters\":{\"token\":\"EXAMPLE_ONLY\"}}"))).getStatus());
        String ref=project().getAsJsonObject("visualWorkbench").getAsJsonArray("candidates").get(0).getAsJsonObject().get("fileRef").getAsString();Files.write(files.resolve(ref.substring(ref.lastIndexOf('/')+1)),new byte[]{0});assertEquals(409,assertThrows(BusinessException.class,()->command("ADOPT_VISUAL_CANDIDATE",adopt())).getStatus());assertEquals(0,project().getAsJsonObject("visualWorkbench").getAsJsonArray("placements").size());assertNotNull(other);
    }
}
