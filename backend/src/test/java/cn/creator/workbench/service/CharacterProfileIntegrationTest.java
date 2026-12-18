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

import java.nio.file.Path;
import java.util.UUID;

import static org.junit.jupiter.api.Assertions.*;

@SpringBootTest(properties={"spring.datasource.url=jdbc:h2:mem:characterprofileit;MODE=MySQL;DB_CLOSE_DELAY=-1"})
@TestMethodOrder(MethodOrderer.OrderAnnotation.class)
class CharacterProfileIntegrationTest {
    @TempDir static Path files;
    @DynamicPropertySource static void properties(DynamicPropertyRegistry registry){registry.add("workbench.files-dir",()->files.toString());}
    @Autowired WorkspaceService workspace;
    @Autowired MediaService media;
    @Autowired WorkspaceMapper mapper;

    private static JsonObject json(String value){return JsonParser.parseString(value).getAsJsonObject();}
    private static JsonArray arr(String value){return JsonParser.parseString(value).getAsJsonArray();}
    private long version(){return workspace.load().get("version").getAsLong();}
    private void command(String type,JsonObject payload){workspace.execute(new WorkspaceCommand(type,payload,version()));}
    private BusinessException fails(String type,JsonObject payload){return fails(type,payload,version());}
    private BusinessException fails(String type,JsonObject payload,long expectedVersion){
        String identity=type+"|"+payload.toString()+"|"+expectedVersion;
        long before=version();
        var error=assertThrows(BusinessException.class,()->workspace.execute(new WorkspaceCommand(type,payload.deepCopy(),expectedVersion)));
        assertEquals(before,version(),"失败的命令不得推进工作区版本："+identity);
        return error;
    }

    private String createProject(String prefix) {
        String id=prefix+"_"+UUID.randomUUID().toString().replace("-","").substring(0,12);
        var p=new JsonObject();p.addProperty("id",id);p.addProperty("title","角色档案测试 "+id);
        command("CREATE_PROJECT",p);
        return id;
    }

    private JsonObject project(String id) {
        for (var raw:workspace.load().getAsJsonArray("projects")) {
            var p=raw.getAsJsonObject();
            if (id.equals(p.get("id").getAsString())) return p;
        }
        throw new AssertionError("作品不存在："+id);
    }

    private static JsonObject profile(String id,long revision,String name) {
        var profile=new JsonObject();
        profile.addProperty("id",id);
        profile.addProperty("revision",revision);
        profile.addProperty("name",name);
        profile.addProperty("ageGroup","青年");
        profile.add("voiceTraits",arr("[\"清亮\"]"));
        profile.addProperty("faceShape","鹅蛋脸");
        profile.addProperty("appearance","青灰长袍，束发。");
        profile.add("tags",arr("[\"古风\",\"道士\"]"));
        profile.addProperty("voiceRoleId","");
        profile.addProperty("voiceVersion","");
        profile.addProperty("portraitAssetId","");
        profile.addProperty("sourceUrl","");
        profile.addProperty("rightsNote","");
        profile.addProperty("voiceAllowed",false);
        profile.addProperty("portraitAllowed",false);
        return profile;
    }

    private static JsonObject savePayload(JsonObject profile) {
        var payload=new JsonObject();payload.add("profile",profile);return payload;
    }

    private JsonObject storedProfile(String id) {
        for (var raw:workspace.load().getAsJsonArray("characterProfiles")) {
            var item=raw.getAsJsonObject();
            if (id.equals(item.get("id").getAsString())) return item;
        }
        throw new AssertionError("角色档案不存在："+id);
    }

    private String addAsset(String projectId,String assetId,String name,String type,byte[] bytes) throws Exception {
        var record=media.save(new MockMultipartFile("file",name,type,bytes));
        var asset=new JsonObject();
        asset.addProperty("id",assetId);
        asset.addProperty("name",name);
        asset.addProperty("type",type);
        asset.addProperty("size",record.getByteSize());
        asset.addProperty("fileRef","/api/v1/files/"+record.getId());
        asset.addProperty("sha256",record.getSha256());
        asset.addProperty("projectId",projectId);
        asset.addProperty("source","人工上传");
        asset.addProperty("createdAt","2026-12-18T00:00:00Z");
        var payload=new JsonObject();payload.add("asset",asset);
        command("ADD_ASSET",payload);
        return assetId;
    }

    private void updateAsset(String assetId,String status,String note) {
        var payload=new JsonObject();
        payload.addProperty("assetId",assetId);
        payload.add("tags",arr("[\"古风\"]"));
        payload.addProperty("rightsStatus",status);
        payload.addProperty("rightsNote",note);
        command("UPDATE_ASSET_METADATA",payload);
    }

    private String reuseAsset(String assetId,String projectId) {
        String beforeId=null;
        var payload=new JsonObject();payload.addProperty("assetId",assetId);payload.addProperty("projectId",projectId);
        command("REUSE_ASSET",payload);
        for (var raw:workspace.load().getAsJsonArray("assets")) {
            var item=raw.getAsJsonObject();
            if (projectId.equals(item.get("projectId").getAsString())&&assetId.equals(item.get("originAssetId").getAsString())) {
                beforeId=item.get("id").getAsString();
            }
        }
        if (beforeId==null) throw new AssertionError("复用素材未生成");
        return beforeId;
    }

    private static JsonObject castRow(String speaker,String roleId,String name,String version) {
        var row=new JsonObject();
        row.addProperty("speaker",speaker);
        row.addProperty("roleId",roleId);
        row.addProperty("name",name);
        row.addProperty("version",version);
        return row;
    }

    private static JsonObject boundRow(String speaker,String roleId,String name,String version,String profileId,long profileRevision) {
        var row=castRow(speaker,roleId,name,version);
        row.addProperty("profileId",profileId);
        row.addProperty("profileRevision",profileRevision);
        return row;
    }

    private void setCast(String projectId,JsonObject... rows) {
        var cast=new JsonArray();
        for (var row:rows) cast.add(row);
        var payload=new JsonObject();payload.addProperty("projectId",projectId);payload.add("cast",cast);
        command("SET_VOICE_CAST",payload);
    }

    private static JsonObject dubRequest(String projectId,JsonObject... rows) {
        var request=new JsonObject();
        request.addProperty("action","dub_start");
        request.addProperty("projectId",projectId);
        var lines=new JsonArray();
        var line=new JsonObject();line.addProperty("speaker","燕道士");line.addProperty("text","师父。");lines.add(line);
        request.add("lines",lines);
        if (rows!=null&&rows.length>0) {
            var cast=new JsonArray();
            for (var row:rows) cast.add(row.deepCopy());
            request.add("cast",cast);
        }
        return request;
    }

    @Test @Order(1) void legacyWorkspaceWithoutProfilesKeepsOldCastAndDoesNotCreateProfileField() {
        var before=workspace.load();
        assertFalse(before.has("characterProfiles"),"旧工作区不应被自动写入 characterProfiles");
        String projectId=createProject("legacy");
        setCast(projectId,castRow("燕道士","role_a","青灰音色","1.0.0"));
        var stored=project(projectId).getAsJsonArray("voiceCast").get(0).getAsJsonObject();
        assertEquals("role_a",stored.get("roleId").getAsString());
        assertFalse(stored.has("profileId"));
        assertFalse(stored.has("profileRevision"));
        assertDoesNotThrow(()->workspace.checkVoiceRequest(dubRequest(projectId)));
        var legacyDub=dubRequest(projectId,castRow("燕道士","role_a","青灰音色","1.0.0"));
        legacyDub.addProperty("blockedVoicePairs","forged-string");
        assertDoesNotThrow(()->workspace.checkVoiceRequest(legacyDub));
        assertTrue(legacyDub.get("blockedVoicePairs").isJsonArray());
        assertEquals(0,legacyDub.getAsJsonArray("blockedVoicePairs").size());
        assertFalse(workspace.load().has("characterProfiles"));
        assertFalse(workspace.load().has("characterVoiceHistory"));

        // speak 无 projectId 也清除伪造同名字段并注入空的服务端名单。
        var speak=new JsonObject();
        speak.addProperty("action","speak");
        speak.addProperty("roleId","role_a");
        speak.addProperty("version","1.0.0");
        speak.addProperty("text","旧音色试听");
        speak.add("blockedVoicePairs",arr("[{\"roleId\":\"forged\",\"version\":\"9.9.9\"}]"));
        workspace.checkVoiceRequest(speak);
        assertTrue(speak.get("blockedVoicePairs").isJsonArray());
        assertEquals(0,speak.getAsJsonArray("blockedVoicePairs").size());
        assertEquals("role_a",speak.get("roleId").getAsString());
        assertEquals("旧音色试听",speak.get("text").getAsString());
        var untracked=new JsonObject();
        untracked.addProperty("action","list");
        untracked.addProperty("blockedVoicePairs","keep");
        workspace.checkVoiceRequest(untracked);
        assertEquals("keep",untracked.get("blockedVoicePairs").getAsString());

        long current=version();
        var invalid=savePayload(profile("bad profile",0,"无效"));
        var error=fails("SAVE_CHARACTER_PROFILE",invalid,current);
        assertEquals(400,error.getStatus());
        assertEquals(current,workspace.load().get("version").getAsLong());
        assertFalse(workspace.load().has("characterProfiles"));
    }

    @Test @Order(2) void sharedProfileVersioningAuthorizationReuseAndRevocationWorkEndToEnd() throws Exception {
        String projectA=createProject("prof_a");
        String projectB=createProject("prof_b");
        String prefix="it_"+UUID.randomUUID().toString().replace("-","").substring(0,8);
        String rootAsset=prefix+"_root";
        byte[] image={1,2,3,4,5,6,7,8};
        addAsset(projectA,rootAsset,"root.png","image/png",image);
        updateAsset(rootAsset,"APPROVED","允许本工作区跨作品复用");
        String reusedAsset=reuseAsset(rootAsset,projectB);

        String profileId=prefix+"_profile";
        var create=profile(profileId,0,"燕道士");
        create.addProperty("voiceRoleId","role_a");
        create.addProperty("voiceVersion","1.0.0");
        create.addProperty("voiceAllowed",true);
        create.addProperty("portraitAssetId",rootAsset);
        create.addProperty("portraitAllowed",true);
        create.addProperty("rightsNote","本人授权克隆声音并复用肖像");
        create.addProperty("sourceUrl","https://example.com/characters/yan");
        long beforeSave=version();
        command("SAVE_CHARACTER_PROFILE",savePayload(create));
        assertEquals(beforeSave+1,version());
        var saved=storedProfile(profileId);
        assertEquals(1,saved.get("revision").getAsInt());
        assertEquals("燕道士",saved.get("name").getAsString());
        assertEquals(rootAsset,saved.get("portraitAssetId").getAsString());
        assertTrue(saved.get("voiceAllowed").getAsBoolean());
        assertTrue(saved.get("portraitAllowed").getAsBoolean());
        assertFalse(saved.has("projectId"),"角色档案跨作品共享，不绑定单个作品");

        // 重复创建、重放与过期工作区版本都被拒绝，且不改变已保存档案。
        assertEquals(409,fails("SAVE_CHARACTER_PROFILE",savePayload(create)).getStatus());
        assertEquals(409,fails("SAVE_CHARACTER_PROFILE",savePayload(create),beforeSave).getStatus());
        var staleUpdate=profile(profileId,1,"陌生人");
        staleUpdate.addProperty("voiceRoleId","role_a");
        staleUpdate.addProperty("voiceVersion","1.0.0");
        staleUpdate.addProperty("voiceAllowed",true);
        staleUpdate.addProperty("rightsNote","本人授权");
        assertEquals(409,fails("SAVE_CHARACTER_PROFILE",savePayload(staleUpdate),beforeSave).getStatus());
        assertEquals("燕道士",storedProfile(profileId).get("name").getAsString());

        // 两个作品同时绑定同一档案与版本。
        setCast(projectA,boundRow("燕道士","role_a","青灰音色","1.0.0",profileId,1));
        setCast(projectB,boundRow("九尾","role_a","青灰音色","1.0.0",profileId,1));
        var castA=project(projectA).getAsJsonArray("voiceCast").get(0).getAsJsonObject();
        assertEquals(profileId,castA.get("profileId").getAsString());
        assertEquals(1,castA.get("profileRevision").getAsInt());
        assertEquals("role_a",castA.get("roleId").getAsString());
        assertEquals("青灰音色",castA.get("name").getAsString());
        assertEquals("1.0.0",castA.get("version").getAsString());
        assertDoesNotThrow(()->workspace.checkVoiceRequest(dubRequest(projectA)));
        assertDoesNotThrow(()->workspace.checkVoiceRequest(dubRequest(projectB)));

        // 档案更新为复用素材作为肖像，版本 +1；旧绑定保留但合成前被拒绝，重放旧版本也拒绝。
        var update=profile(profileId,1,"燕道士·新");
        update.addProperty("voiceRoleId","role_a");
        update.addProperty("voiceVersion","1.0.0");
        update.addProperty("voiceAllowed",true);
        update.addProperty("portraitAssetId",reusedAsset);
        update.addProperty("portraitAllowed",true);
        update.addProperty("rightsNote","本人授权克隆声音并复用肖像（复用素材）");
        command("SAVE_CHARACTER_PROFILE",savePayload(update));
        assertEquals(2,storedProfile(profileId).get("revision").getAsInt());
        assertEquals(reusedAsset,storedProfile(profileId).get("portraitAssetId").getAsString());
        assertEquals(1,project(projectA).getAsJsonArray("voiceCast").get(0).getAsJsonObject().get("profileRevision").getAsInt(),"旧绑定保留不自动清除");
        var staleVoiceA=assertThrows(BusinessException.class,()->workspace.checkVoiceRequest(dubRequest(projectA)));
        assertEquals(409,staleVoiceA.getStatus());
        assertTrue(staleVoiceA.getMessage().contains("更新"));
        var staleVoiceB=assertThrows(BusinessException.class,()->workspace.checkVoiceRequest(dubRequest(projectB)));
        assertEquals(409,staleVoiceB.getStatus());
        assertEquals(409,fails("SET_VOICE_CAST",castPayload(projectA,boundRow("燕道士","role_a","青灰音色","1.0.0",profileId,1))).getStatus());
        var replayUpdate=profile(profileId,1,"重放旧版本");
        replayUpdate.addProperty("voiceRoleId","role_a");
        replayUpdate.addProperty("voiceVersion","1.0.0");
        replayUpdate.addProperty("voiceAllowed",true);
        replayUpdate.addProperty("rightsNote","本人授权");
        assertEquals(409,fails("SAVE_CHARACTER_PROFILE",savePayload(replayUpdate)).getStatus());

        // 作品 A 重新应用最新版本，作品 B 仍保留过期绑定直到用户自行处理。
        setCast(projectA,boundRow("燕道士","role_a","青灰音色","1.0.0",profileId,2));
        assertDoesNotThrow(()->workspace.checkVoiceRequest(dubRequest(projectA)));
        assertEquals(409,assertThrows(BusinessException.class,()->workspace.checkVoiceRequest(dubRequest(projectB))).getStatus());

        // 旧跨作品授权不能替代当前链上的授权：复用素材自身暂停或根素材撤回时拒绝启用肖像授权。
        updateAsset(reusedAsset,"PENDING","");
        var pendingReuse=profile(profileId,2,"肖像授权失效");
        pendingReuse.addProperty("voiceRoleId","role_a");
        pendingReuse.addProperty("voiceVersion","1.0.0");
        pendingReuse.addProperty("voiceAllowed",true);
        pendingReuse.addProperty("portraitAssetId",reusedAsset);
        pendingReuse.addProperty("portraitAllowed",true);
        pendingReuse.addProperty("rightsNote","继续使用肖像");
        var pendingError=fails("SAVE_CHARACTER_PROFILE",savePayload(pendingReuse));
        assertEquals(409,pendingError.getStatus());
        assertEquals(2,storedProfile(profileId).get("revision").getAsInt());

        updateAsset(reusedAsset,"APPROVED","允许跨作品复用");
        updateAsset(rootAsset,"RESTRICTED","已撤回");
        var rootRevokedError=fails("SAVE_CHARACTER_PROFILE",savePayload(pendingReuse));
        assertEquals(409,rootRevokedError.getStatus());
        assertTrue(rootRevokedError.getMessage().contains("撤回")||rootRevokedError.getMessage().contains("根素材"));

        updateAsset(rootAsset,"APPROVED","允许本工作区跨作品复用");
        pendingReuse.addProperty("name","燕道士·肖像复核通过");
        command("SAVE_CHARACTER_PROFILE",savePayload(pendingReuse));
        assertEquals(3,storedProfile(profileId).get("revision").getAsInt());

        // 撤销声音克隆授权：版本更新后旧绑定与请求里的绑定都明确拒绝，但可移除过期绑定并保留旧选角。
        var revoke=profile(profileId,3,"燕道士·撤回授权");
        revoke.addProperty("portraitAssetId",rootAsset);
        revoke.addProperty("portraitAllowed",true);
        revoke.addProperty("rightsNote","仅保留肖像复用授权，声音克隆已撤回");
        command("SAVE_CHARACTER_PROFILE",savePayload(revoke));
        var revoked=storedProfile(profileId);
        assertEquals(4,revoked.get("revision").getAsInt());
        assertFalse(revoked.get("voiceAllowed").getAsBoolean());
        var revokedA=assertThrows(BusinessException.class,()->workspace.checkVoiceRequest(dubRequest(projectA)));
        assertEquals(409,revokedA.getStatus());
        assertTrue(revokedA.getMessage().contains("撤销")||revokedA.getMessage().contains("未授权"),revokedA.getMessage());
        var revokedRequest=assertThrows(BusinessException.class,()->workspace.checkVoiceRequest(dubRequest(projectA,boundRow("燕道士","role_a","青灰音色","1.0.0",profileId,2))));
        assertEquals(409,revokedRequest.getStatus());
        assertEquals(409,fails("SET_VOICE_CAST",castPayload(projectA,boundRow("燕道士","role_a","青灰音色","1.0.0","profile_missing",3))).getStatus());
        assertEquals(409,fails("SET_VOICE_CAST",castPayload(projectA,boundRow("燕道士","role_b","青灰音色","1.0.0",profileId,4))).getStatus());
        // 角色编号或版本与档案不一致时同样拒绝。
        assertEquals(409,fails("SET_VOICE_CAST",castPayload(projectA,boundRow("燕道士","role_a","青灰音色","1.0.1",profileId,4))).getStatus());

        // 移除过期绑定：作品 A 提交空选角，作品 B 换回旧选角均可保存，旧选角合成不受影响。
        setCast(projectA);
        assertEquals(0,project(projectA).getAsJsonArray("voiceCast").size());
        assertDoesNotThrow(()->workspace.checkVoiceRequest(dubRequest(projectA)));
        setCast(projectB,castRow("燕道士","role_c","朗诵","3.0.0"));
        assertDoesNotThrow(()->workspace.checkVoiceRequest(dubRequest(projectB)));
        var legacyB=project(projectB).getAsJsonArray("voiceCast").get(0).getAsJsonObject();
        assertEquals("role_c",legacyB.get("roleId").getAsString());
        assertFalse(legacyB.has("profileId"));

        // 旧选角重新绑定已撤销档案仍拒绝；档案恢复授权后必须使用最新版本。
        assertEquals(409,fails("SET_VOICE_CAST",castPayload(projectB,boundRow("燕道士","role_a","青灰音色","1.0.0",profileId,4))).getStatus());
        var restore=profile(profileId,4,"燕道士·恢复");
        restore.addProperty("voiceRoleId","role_a");
        restore.addProperty("voiceVersion","1.0.0");
        restore.addProperty("voiceAllowed",true);
        restore.addProperty("portraitAssetId",rootAsset);
        restore.addProperty("portraitAllowed",true);
        restore.addProperty("rightsNote","重新授权克隆与肖像复用");
        command("SAVE_CHARACTER_PROFILE",savePayload(restore));
        assertEquals(5,storedProfile(profileId).get("revision").getAsInt());
        setCast(projectB,boundRow("燕道士","role_a","青灰音色","1.0.0",profileId,5));
        assertDoesNotThrow(()->workspace.checkVoiceRequest(dubRequest(projectB)));
        assertDoesNotThrow(()->workspace.checkVoiceRequest(dubRequest(projectB,boundRow("燕道士","role_a","青灰音色","1.0.0",profileId,5))));
    }

    @Test @Order(3) void strippedManagedVoicesRejectAndMultiExpiredRemovalAvoidsDeadlock() {
        String project=createProject("prof_guard");
        String prefix="guard_"+UUID.randomUUID().toString().replace("-","").substring(0,8);
        String profileA=prefix+"_a",profileB=prefix+"_b",roleA=prefix+"_ra",roleB=prefix+"_rb";
        var a=profile(profileA,0,"燕道士");
        a.addProperty("voiceRoleId",roleA);
        a.addProperty("voiceVersion","1.0.0");
        a.addProperty("voiceAllowed",true);
        a.addProperty("rightsNote","本人授权克隆甲");
        command("SAVE_CHARACTER_PROFILE",savePayload(a));
        var b=profile(profileB,0,"苏晚");
        b.addProperty("voiceRoleId",roleB);
        b.addProperty("voiceVersion","2.0.0");
        b.addProperty("voiceAllowed",true);
        b.addProperty("rightsNote","本人授权克隆乙");
        command("SAVE_CHARACTER_PROFILE",savePayload(b));
        setCast(project,
                boundRow("燕道士",roleA,"青灰音色","1.0.0",profileA,1),
                boundRow("苏晚",roleB,"清冷音色","2.0.0",profileB,1),
                castRow("旁白","role_legacy","旧朗诵","3.0.0"));

        // 撤销两个档案但保留声音角色和版本关联。
        var revokeA=profile(profileA,1,"燕道士");
        revokeA.addProperty("voiceRoleId",roleA);
        revokeA.addProperty("voiceVersion","1.0.0");
        revokeA.addProperty("voiceAllowed",false);
        command("SAVE_CHARACTER_PROFILE",savePayload(revokeA));
        var revokeB=profile(profileB,1,"苏晚");
        revokeB.addProperty("voiceRoleId",roleB);
        revokeB.addProperty("voiceVersion","2.0.0");
        revokeB.addProperty("voiceAllowed",false);
        command("SAVE_CHARACTER_PROFILE",savePayload(revokeB));

        // 剥离 profileId/profileRevision 重新提交同一受管声音：拒绝且不改动已有选角。
        var strippedA=fails("SET_VOICE_CAST",castPayload(project,castRow("燕道士",roleA,"青灰音色","1.0.0")));
        assertEquals(409,strippedA.getStatus());
        assertTrue(strippedA.getMessage().contains("角色档案"));
        assertTrue(strippedA.getMessage().contains("重新"));
        var strippedB=fails("SET_VOICE_CAST",castPayload(project,castRow("苏晚",roleB,"清冷音色","2.0.0")));
        assertEquals(409,strippedB.getStatus());
        assertEquals(3,project(project).getAsJsonArray("voiceCast").size());
        // 合成请求中携带剥离档案字段的受管声音也拒绝。
        var strippedDub=assertThrows(BusinessException.class,()->workspace.checkVoiceRequest(dubRequest(project,castRow("旁白","role_legacy","旧朗诵","3.0.0"),castRow("燕道士",roleA,"青灰音色","1.0.0"))));
        assertEquals(409,strippedDub.getStatus());
        assertTrue(strippedDub.getMessage().contains("配音待处理"));

        // 含多个过期档案时只移除甲，乙与旁白旧条目原样保留。
        var before=project(project).getAsJsonArray("voiceCast");
        var rowB=before.get(1).getAsJsonObject().deepCopy();
        var rowLegacy=before.get(2).getAsJsonObject().deepCopy();
        setCast(project,rowB,rowLegacy);
        var afterOne=project(project).getAsJsonArray("voiceCast");
        assertEquals(2,afterOne.size());
        assertEquals(rowB,afterOne.get(0).getAsJsonObject());
        assertEquals(rowLegacy,afterOne.get(1).getAsJsonObject());
        assertTrue(afterOne.get(0).getAsJsonObject().has("profileId"));
        assertTrue(afterOne.get(0).getAsJsonObject().has("profileRevision"));
        // 仍带过期绑定合成时拒绝。
        var stillExpired=assertThrows(BusinessException.class,()->workspace.checkVoiceRequest(dubRequest(project)));
        assertEquals(409,stillExpired.getStatus());
        assertTrue(stillExpired.getMessage().contains("配音待处理"));
        // 再移除乙，保留旁白旧选角后合成通过。
        setCast(project,rowLegacy);
        assertEquals(1,project(project).getAsJsonArray("voiceCast").size());
        assertDoesNotThrow(()->workspace.checkVoiceRequest(dubRequest(project)));

        // 移除后仍不能把剥离档案字段的受管音色重新加入。
        assertEquals(409,fails("SET_VOICE_CAST",castPayload(project,castRow("苏晚",roleB,"清冷音色","2.0.0"))).getStatus());
        assertEquals(409,fails("SET_VOICE_CAST",castPayload(project,castRow("燕道士",roleA,"青灰音色","1.0.0"))).getStatus());
        // 未关联过任何档案的旧音色仍可新增并用于合成。
        setCast(project,rowLegacy,castRow("新人","role_never","新音色","1.0.0"));
        assertDoesNotThrow(()->workspace.checkVoiceRequest(dubRequest(project)));
    }

    @Test @Order(4) void checkVoiceRequestInjectsServerBlockedVoicePairsAndRemovesForgedLists() {
        String project=createProject("prof_pairs");
        String prefix="pairs_"+UUID.randomUUID().toString().replace("-","").substring(0,8);
        String roleOld=prefix+"_old",roleNew=prefix+"_new",roleRevoked=prefix+"_rev";
        var historyProfile=profile(prefix+"_h",0,"历史角色");
        historyProfile.addProperty("voiceRoleId",roleOld);
        historyProfile.addProperty("voiceVersion","1.0.0");
        historyProfile.addProperty("voiceAllowed",true);
        historyProfile.addProperty("rightsNote","历史授权说明不可外泄");
        command("SAVE_CHARACTER_PROFILE",savePayload(historyProfile));
        var replaced=profile(prefix+"_h",1,"历史角色");
        replaced.addProperty("voiceRoleId",roleNew);
        replaced.addProperty("voiceVersion","2.0.0");
        replaced.addProperty("voiceAllowed",true);
        replaced.addProperty("rightsNote","新授权");
        command("SAVE_CHARACTER_PROFILE",savePayload(replaced));
        var revokedProfile=profile(prefix+"_r",0,"撤销角色");
        revokedProfile.addProperty("voiceRoleId",roleRevoked);
        revokedProfile.addProperty("voiceVersion","3.0.0");
        revokedProfile.addProperty("voiceAllowed",true);
        revokedProfile.addProperty("rightsNote","本人授权");
        command("SAVE_CHARACTER_PROFILE",savePayload(revokedProfile));
        var revoked=profile(prefix+"_r",1,"撤销角色");
        revoked.addProperty("voiceRoleId",roleRevoked);
        revoked.addProperty("voiceVersion","3.0.0");
        revoked.addProperty("voiceAllowed",false);
        command("SAVE_CHARACTER_PROFILE",savePayload(revoked));

        // 顶层受管历史只保存旧配对的 roleId/version，不保存说明等隐私字段。
        var state=workspace.load();
        var history=state.getAsJsonArray("characterVoiceHistory");
        assertTrue(history.toString().contains(roleOld));
        assertFalse(history.toString().contains("历史授权说明不可外泄"));
        assertFalse(history.toString().contains("历史角色"));
        for (var raw:history) assertEquals(2,raw.getAsJsonObject().size());

        // speak 无 projectId：清除客户端伪造名单并注入服务端计算名单。
        var speak=new JsonObject();
        speak.addProperty("action","speak");
        speak.addProperty("roleId",roleOld);
        speak.addProperty("version","1.0.0");
        speak.addProperty("text","测试台词");
        speak.add("blockedVoicePairs",arr("[{\"roleId\":\"role_forged\",\"version\":\"9.9.9\"}]"));
        workspace.checkVoiceRequest(speak);
        var blocked=speak.getAsJsonArray("blockedVoicePairs");
        assertTrue(blocked.toString().contains(roleOld));
        assertTrue(blocked.toString().contains(roleRevoked));
        assertFalse(blocked.toString().contains("role_forged"));
        assertFalse(blocked.toString().contains(roleNew));
        assertFalse(blocked.toString().contains("历史授权说明不可外泄"));
        for (var raw:blocked) {
            var item=raw.getAsJsonObject();
            assertEquals(2,item.size());
            assertTrue(item.has("roleId")&&item.has("version"));
        }
        assertEquals("speak",speak.get("action").getAsString());
        assertEquals(roleOld,speak.get("roleId").getAsString());
        assertEquals("测试台词",speak.get("text").getAsString());

        // dub_start 与 dub_auto_start 同样清除伪造字段并注入。
        var cast=new JsonArray();
        cast.add(castRow("旁白","role_legacy_pairs","旧音色","1.0.0"));
        for (String action:java.util.List.of("dub_start","dub_auto_start")) {
            var request=new JsonObject();
            request.addProperty("action",action);
            request.addProperty("projectId",project);
            var lines=new JsonArray();
            var line=new JsonObject();line.addProperty("speaker","旁白");line.addProperty("text","测试");lines.add(line);
            request.add("lines",lines);
            request.add("cast",cast.deepCopy());
            request.addProperty("blockedVoicePairs","forged");
            workspace.checkVoiceRequest(request);
            var injected=request.getAsJsonArray("blockedVoicePairs");
            assertTrue(injected.toString().contains(roleOld));
            assertTrue(injected.toString().contains(roleRevoked));
            assertFalse(injected.toString().contains("forged"));
            assertFalse(injected.toString().contains(roleNew));
        }

        // 重新有效授权后，该历史配对不再出现在服务端阻断名单中。
        var reauthorized=profile(prefix+"_r",2,"撤销角色");
        reauthorized.addProperty("voiceRoleId",roleOld);
        reauthorized.addProperty("voiceVersion","1.0.0");
        reauthorized.addProperty("voiceAllowed",true);
        reauthorized.addProperty("rightsNote","重新授权历史配对");
        command("SAVE_CHARACTER_PROFILE",savePayload(reauthorized));
        var speakAgain=new JsonObject();
        speakAgain.addProperty("action","speak");
        speakAgain.addProperty("roleId",roleOld);
        speakAgain.addProperty("version","1.0.0");
        speakAgain.addProperty("text","重新授权");
        workspace.checkVoiceRequest(speakAgain);
        var blockedAgain=speakAgain.getAsJsonArray("blockedVoicePairs");
        assertFalse(blockedAgain.toString().contains(roleOld));
        assertTrue(blockedAgain.toString().contains(roleRevoked));
    }

    private static JsonObject castPayload(String projectId,JsonObject... rows) {
        var payload=new JsonObject();payload.addProperty("projectId",projectId);
        var cast=new JsonArray();for (var row:rows) cast.add(row);
        payload.add("cast",cast);return payload;
    }
}
