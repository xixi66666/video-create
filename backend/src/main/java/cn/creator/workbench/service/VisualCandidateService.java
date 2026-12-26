package cn.creator.workbench.service;

import cn.creator.workbench.persistence.WorkspaceMapper;
import com.google.gson.*;
import org.springframework.stereotype.Service;
import java.time.Instant;
import java.util.*;

/** 通用画面需求与采用决定。采用记录不等于渲染结果，也不完成业务节点。 */
@Service
public class VisualCandidateService {
    private static final Set<String> VIEW_KEYS=Set.of("front","side","fullBody","expression","costume");
    private final WorkspaceMapper mapper;
    private final MediaService media;
    private final MimoTrackVerifier mimoTracks;
    public VisualCandidateService(WorkspaceMapper mapper,MediaService media,MimoTrackVerifier mimoTracks){this.mapper=mapper;this.media=media;this.mimoTracks=mimoTracks;}

    public Set<String> execute(JsonObject state,JsonObject project,String type,JsonObject p,JsonObject catalog){
        var w=workbench(project);
        return switch(type){
            case "CREATE_VISUAL_NEED", "UPDATE_VISUAL_NEED" -> saveNeed(w,p,catalog,type.equals("CREATE_VISUAL_NEED"));
            case "REMOVE_EMPTY_VISUAL_NEED" -> {var need=find(w,"needs",string(p,"needId",100,true));if(has(w,"batches","needId",need.get("id"))||has(w,"placements","needId",need.get("id")))throw bad("已有批次或采用历史的需求不能删除");w.getAsJsonArray("needs").remove(need);yield Set.of();}
            case "CREATE_VISUAL_BATCH" -> {createBatch(state,project,w,p);yield Set.of();}
            case "SAVE_VISUAL_CHARACTER" -> {saveCharacter(w,p);yield Set.of();}
            case "IMPORT_PROFILE_CHARACTER" -> {importProfileCharacter(state,project,w,p);yield Set.of();}
            case "IMPORT_VISUAL_CANDIDATE" -> {importCandidate(state,project,w,p);yield Set.of();}
            case "SET_VISUAL_CANDIDATE_STATUS" -> {var candidate=find(w,"candidates",string(p,"candidateId",100,true));String status=string(p,"status",20,true);if(!Set.of("PENDING","KEPT","REJECTED").contains(status))throw bad("候选状态无效");if(status.equals("REJECTED")&&hasActive(w,"candidateId",candidate.get("id")))throw bad("正在使用的候选不能淘汰，请先撤销或替换采用");candidate.addProperty("status",status);yield Set.of();}
            case "ADOPT_VISUAL_CANDIDATE" -> adopt(w,p);
            case "USE_VISUAL_PLAN" -> usePlan(w,p);
            case "REMOVE_VISUAL_PLACEMENT" -> {var placement=find(w,"placements",string(p,"placementId",100,true));if(!placement.get("active").getAsBoolean())yield Set.of();placement.addProperty("removeReason",string(p,"reason",2000,true));placement.addProperty("removedAt",now());placement.addProperty("active",false);yield changed(w,find(w,"needs",placement.get("needId").getAsString()));}
            default -> throw bad("不支持的画面操作");
        };
    }

    private Set<String> saveNeed(JsonObject w,JsonObject p,JsonObject catalog,boolean create){
        var value=new JsonObject();value.addProperty("title",string(p,"title",120,true));value.addProperty("description",string(p,"description",10000,false));
        if(p.has("sourceNodeId")||p.has("consumerNodeIds"))throw bad("请使用制作任务归属，不再接受任意节点绑定");
        String owner=owner(string(p,"productionNodeId",5,true));value.addProperty("productionNodeId",owner);String shot=string(p,"shotId",100,false);if(!shot.isEmpty())value.addProperty("shotId",shot);
        if(p.has("desiredStartMs")||p.has("desiredEndMs")){var range=range(p,"desiredStartMs","desiredEndMs","目标范围");value.addProperty("desiredStartMs",range[0]);value.addProperty("desiredEndMs",range[1]);}
        if (p.has("motionIntent")) {
            String intent=string(p,"motionIntent",10,true);
            if (!Set.of("ACTION","STILL").contains(intent)) throw bad("画面意图无效");
            value.addProperty("motionIntent",intent);
        }
        if(create){value.addProperty("id",identifier(p,"id"));value.addProperty("revision",0);value.addProperty("createdAt",now());insert(w,"needs",value,300);return Set.of();}
        var need=find(w,"needs",string(p,"needId",100,true));if(need.has("productionNodeId")&&!need.get("productionNodeId").getAsString().equals(owner)&&hasActive(w,"needId",need.get("id")))throw bad("已有采用时不能更换归属，请先撤销采用");
        if(value.has("desiredStartMs"))for(var item:w.getAsJsonArray("placements")){var x=item.getAsJsonObject();if(active(x)&&x.get("needId").equals(need.get("id"))&&x.get("purpose").getAsString().equals("TIMELINE")&&(x.get("targetStartMs").getAsLong()<value.get("desiredStartMs").getAsLong()||x.get("targetEndMs").getAsLong()>value.get("desiredEndMs").getAsLong()))throw bad("新目标范围不能排除已有采用，请先调整采用区间");}
        need.remove("shotId");need.remove("desiredStartMs");need.remove("desiredEndMs");value.entrySet().forEach(e->need.add(e.getKey(),e.getValue()));
        boolean used=hasActive(w,"needId",need.get("id"));var current=changed(w,need);return used?current:Set.of();
    }

    private void createBatch(JsonObject state,JsonObject project,JsonObject w,JsonObject p){
        var need=find(w,"needs",string(p,"needId",100,true));owner(string(need,"productionNodeId",5,true));String kind=string(p,"mediaKind",10,true);if(!Set.of("IMAGE","VIDEO").contains(kind))throw bad("候选类型无效");
        JsonElement parameters=p.has("parameters")?p.get("parameters"):new JsonObject();ModelParameterPolicy.validateRecordingParameters(parameters);if(parameters.toString().length()>20000)throw bad("参数过长");
        String localTemplate=parameters.isJsonObject()&&parameters.getAsJsonObject().has("localComfyTemplateId")&&parameters.getAsJsonObject().get("localComfyTemplateId").isJsonPrimitive()&&parameters.getAsJsonObject().get("localComfyTemplateId").getAsJsonPrimitive().isString()?parameters.getAsJsonObject().get("localComfyTemplateId").getAsString().trim():"";
        boolean local="VIDEO".equals(kind)&&!localTemplate.isEmpty();
        if(!local&&(p.has("videoReferences")||p.has("audioReferences")||p.has("guides")))throw bad("视频参考、音频参考和时间引导仅支持本机视频批次");
        var batch=new JsonObject();batch.addProperty("id",identifier(p,"id"));batch.add("needId",need.get("id").deepCopy());batch.addProperty("mediaKind",kind);batch.add("parameters",parameters.deepCopy());batch.addProperty("budgetCents",number(p,"budgetCents",100000000));batch.addProperty("createdAt",now());
        String shotId=string(need,"shotId",100,false);
        String instructions=string(p,"prompt",10000,shotId.isEmpty());
        String prompt=instructions;
        if(!shotId.isEmpty()){
            var shot=ProductionScript.shot(project,shotId);
            prompt=ProductionScript.shotPrompt(shot)+(instructions.isEmpty()?"":"\n补充要求："+instructions);
            if(prompt.length()>10000)throw bad("完整分镜与补充提示词合计不能超过 10000 字符");
            batch.addProperty("storyboardShotId",shotId);
            batch.addProperty("storyboardHash",ProductionScript.storyboardHash(project));
            batch.add("storyboardShot",shot.deepCopy());
            batch.addProperty("promptSupplement",instructions);
        }
        batch.addProperty("prompt",prompt);
        var snapshot=new JsonObject();String modelId=string(p,"modelId",100,false);
        if (p.has("apiModel")) {
            if (!p.get("apiModel").isJsonObject() || !modelId.isEmpty()
                    || parameters.getAsJsonObject().has("localComfyTemplateId") || !kind.equals("VIDEO")) {
                throw bad("API 视频批次须单独选择一个已登记的模型");
            }
            snapshot = MediaApiProfiles.snapshot(p.getAsJsonObject("apiModel"));
            batch.addProperty("generationSource", snapshot.get("provider").getAsString());
        }
        else if(!modelId.isEmpty()){var model=find(state,"models",modelId);if(!contains(model.getAsJsonArray("capabilities"),kind.equals("IMAGE")?"IMAGE_GENERATION":"VIDEO_GENERATION"))throw bad("模型不支持此候选类型");for(String key:List.of("id","name","provider","remoteModelId","protocol"))snapshot.addProperty(key,string(model,key,200,false));}
        else{snapshot.addProperty("name",string(p,"externalModel",200,true));snapshot.addProperty("provider","MANUAL_IMPORT");}
        var references=new JsonArray();
        if(p.has("references")){
            if(!p.get("references").isJsonArray())throw bad("参考图格式无效");
            if(p.getAsJsonArray("references").size()>(local?9:8))throw bad(local?"参考图最多9张":"参考图最多8张");
            int cameraReferences=0;
            for(var raw:p.getAsJsonArray("references")){
                if(raw==null||!raw.isJsonObject())throw bad("参考图格式无效");
                var ref=raw.getAsJsonObject();
                if(!local&&(ref.has("characterId")||ref.has("view")))throw bad("角色库引用仅支持本机视频批次");
                if(local)rejectUnknown(ref,Set.of("candidateId","role","characterId","view","fileRef","sha256","characterSnapshot","durationMs"),"参考图");
                var c=find(w,"candidates",string(ref,"candidateId",100,true));
                if(!"IMAGE".equals(c.get("mediaKind").getAsString())||"REJECTED".equals(c.get("status").getAsString()))throw bad("请选择未淘汰的图片参考");
                if(local)validateCandidate(c,"IMAGE");
                String role=string(ref,"role",30,true);
                if(local?!H3ReferenceBuilder.isLocalImageRole(role):!Set.of("FIRST_FRAME","LAST_FRAME","CHARACTER","STYLE","GENERAL").contains(role))throw bad("参考用途无效");
                var frozen=new JsonObject();
                JsonObject referenceSnapshot=null;
                if(!local&&hasProfileOrigin(c))throw bad("来自角色档案的候选仅支持本机角色视图引用");
                if(local){
                    Set<String> seen=new HashSet<>();for(var previous:references)seen.add(previous.getAsJsonObject().get("candidateId").getAsString());
                    if(!seen.add(c.get("id").getAsString()))throw bad("参考候选不能重复");
                    boolean hasCharacter=ref.has("characterId")&&!ref.get("characterId").isJsonNull(),hasView=ref.has("view")&&!ref.get("view").isJsonNull(),hasSnapshot=ref.has("characterSnapshot")&&!ref.get("characterSnapshot").isJsonNull();
                    if(hasCharacter!=hasView)throw bad("角色库选用须同时填写角色和视图");
                    if(hasSnapshot&&!hasCharacter)throw bad("角色快照只能随角色视图引用");
                    if("CAMERA".equals(role)&&++cameraReferences>1)throw bad("机位参考每批最多1张");
                    if(hasCharacter){
                        if(!role.equals("CHARACTER"))throw bad("只有人物参考可以使用角色库视图");
                        String characterId=string(ref,"characterId",100,true);
                        String view=string(ref,"view",20,true);
                        if(!VIEW_KEYS.contains(view))throw bad("角色视图类型无效");
                        var character=findCharacter(w,characterId);
                        JsonElement chosen=character.has("views")&&character.get("views").isJsonObject()?character.getAsJsonObject("views").get(view):null;
                        if(chosen==null||!chosen.isJsonPrimitive()||!chosen.getAsJsonPrimitive().isString()||!c.get("id").getAsString().equals(chosen.getAsString()))throw bad("所选图片不是该角色对应视图");
                        CharacterProfileService.requireProfileReference(state,w,project.get("id").getAsString(),character,view,c,mapper,"");
                        frozen.addProperty("characterId",characterId);
                        frozen.addProperty("view",view);
                        referenceSnapshot=characterSnapshot(character);
                    }else if(hasProfileOrigin(c)){
                        throw bad("来自角色档案的候选须通过角色库视图引用，不能直接使用候选编号");
                    }
                }
                frozen.add("candidateId",c.get("id").deepCopy());
                frozen.add("fileRef",c.get("fileRef").deepCopy());
                frozen.add("sha256",c.get("sha256").deepCopy());
                frozen.addProperty("role",role);
                if(referenceSnapshot!=null)frozen.add("characterSnapshot",referenceSnapshot);
                references.add(frozen);
            }
        }
        batch.add("references",references);
        if(local){
            JsonElement legacyAudio=parameters.getAsJsonObject().get("dialogueAudioAssetId");
            String legacyAudioId="";
            if(legacyAudio!=null&&!legacyAudio.isJsonNull()){
                if(!legacyAudio.isJsonPrimitive()||!legacyAudio.getAsJsonPrimitive().isString())throw bad("旧台词音轨编号无效");
                legacyAudioId=legacyAudio.getAsString().trim();
            }
            JsonArray rawAudio=optionalArray(p,"audioReferences","音频参考");
            if(!legacyAudioId.isEmpty()&&!rawAudio.isEmpty())throw bad("旧台词单音轨不能与新音频参考同时使用");
            batch.add("videoReferences",freezeVideoReferences(w,p));
            batch.add("audioReferences",freezeAudioReferences(state,project,rawAudio));
            batch.add("guides",freezeGuides(state,project,w,p));
        }
        String audioAssetId=string(p,"audioAssetId",100,false);
        if(!audioAssetId.isEmpty()){
            var asset=find(state,"assets",audioAssetId);
            if(!project.get("id").equals(asset.get("projectId"))||!Set.of("audio/wav","audio/x-wav","audio/mpeg","audio/flac").contains(string(asset,"type",120,true)))throw bad("音频参考必须是本作品已入库的音轨");
            String ref=string(asset,"fileRef",150,true);if(!ref.matches("/api/v1/files/[A-Za-z0-9_-]+"))throw bad("音频参考原件引用无效");
            var audio=new JsonObject();audio.add("assetId",asset.get("id").deepCopy());audio.addProperty("fileRef",ref);audio.addProperty("sha256",string(asset,"sha256",64,true));audio.addProperty("role","AUDIO");
            batch.add("audioReference",audio);
        }
        batch.add("modelSnapshot",snapshot);String source=string(p,"sourceBatchId",100,false);if(!source.isEmpty()){if(!find(w,"batches",source).get("needId").equals(need.get("id")))throw bad("来源批次不属于当前需求");batch.addProperty("sourceBatchId",source);}insert(w,"batches",batch,600);
    }

    private void importCandidate(JsonObject state,JsonObject project,JsonObject w,JsonObject p){
        var batch=find(w,"batches",string(p,"batchId",100,true));owner(string(find(w,"needs",batch.get("needId").getAsString()),"productionNodeId",5,true));var asset=find(state,"assets",string(p,"assetId",100,true));String type=string(asset,"type",120,true),kind=kind(type);
        if(!project.get("id").equals(asset.get("projectId"))||kind.isEmpty()||!kind.equals(batch.get("mediaKind").getAsString()))throw bad("请选择本作品且与批次类型一致的图片或视频");
        String ref=string(asset,"fileRef",150,true);if(!ref.matches("/api/v1/files/[A-Za-z0-9_-]+"))throw bad("只接受本机上传文件引用");var file=mapper.findFile(ref.substring(ref.lastIndexOf('/')+1));if(file==null||!file.getMediaType().equals(type))throw bad("素材原件不存在或类型不一致");media.resource(file);
        long spent=0;for(var item:w.getAsJsonArray("candidates")){var c=item.getAsJsonObject();if(c.get("batchId").equals(batch.get("id"))){if(c.get("assetId").equals(asset.get("id")))throw bad("素材已登记到此批次");spent+=c.get("costCents").getAsLong();}}
        long cost=number(p,"costCents",100000000);if(spent+cost>batch.get("budgetCents").getAsLong())throw bad("登记费用超过批次预算");
        var candidate=new JsonObject();candidate.addProperty("id",identifier(p,"id"));candidate.add("needId",batch.get("needId").deepCopy());candidate.add("batchId",batch.get("id").deepCopy());candidate.add("assetId",asset.get("id").deepCopy());candidate.addProperty("fileRef",ref);candidate.addProperty("sha256",file.getSha256());candidate.addProperty("mediaKind",kind);candidate.addProperty("seed",string(p,"seed",100,false));candidate.addProperty("costCents",cost);candidate.addProperty("note",string(p,"note",2000,false));candidate.addProperty("status","PENDING");candidate.addProperty("createdAt",now());
        if (MediaApiProfiles.isApiBatch(batch) && new JsonPrimitive("RESERVED").equals(p.get("costBasis"))) {
            candidate.addProperty("costBasis", "RESERVED");
        }
        if(p.has("durationMs")){long duration=number(p,"durationMs",86400000);if(duration==0)throw bad("素材时长必须大于零");candidate.addProperty("durationMs",duration);}insert(w,"candidates",candidate,2000);
    }

    private Set<String> adopt(JsonObject w,JsonObject p){
        JsonObject candidate=find(w,"candidates",string(p,"candidateId",100,true)),need=find(w,"needs",candidate.get("needId").getAsString());if(candidate.get("status").getAsString().equals("REJECTED"))throw bad("请先恢复已淘汰候选");
        owner(string(need,"productionNodeId",5,true));String purpose=string(p,"purpose",20,true);if(!Set.of("TIMELINE","REFERENCE").contains(purpose))throw bad("请指定采用用途和片段范围");
        var value=new JsonObject();value.addProperty("id",identifier(p,"id"));value.add("needId",need.get("id").deepCopy());value.add("candidateId",candidate.get("id").deepCopy());value.addProperty("purpose",purpose);value.addProperty("reason",string(p,"reason",2000,true));
        if(candidate.get("mediaKind").getAsString().equals("VIDEO")){var source=range(p,"sourceInMs","sourceOutMs","素材范围");long duration=candidate.has("durationMs")?candidate.get("durationMs").getAsLong():number(p,"sourceDurationMs",86400000);if(source[1]>duration)throw bad("素材出点超过素材时长");value.addProperty("sourceInMs",source[0]);value.addProperty("sourceOutMs",source[1]);value.addProperty("sourceDurationMs",duration);}
        if(purpose.equals("TIMELINE")){
            var target=range(p,"targetStartMs","targetEndMs","成片范围");if(need.has("desiredStartMs")&&(target[0]<need.get("desiredStartMs").getAsLong()||target[1]>need.get("desiredEndMs").getAsLong()))throw bad("采用位置超出此需求的目标范围");
            if(value.has("sourceInMs")&&target[1]-target[0]!=value.get("sourceOutMs").getAsLong()-value.get("sourceInMs").getAsLong())throw bad("原速采用时，成片时长须与素材片段时长一致");
            value.addProperty("targetStartMs",target[0]);value.addProperty("targetEndMs",target[1]);value.addProperty("trackId",p.has("trackId")?identifier(p,"trackId"):"V1");
        }else{String reference=p.has("referenceRole")?string(p,"referenceRole",30,true):"GENERAL";if(!Set.of("GENERAL","FIRST_FRAME","LAST_FRAME","CHARACTER","STYLE").contains(reference))throw bad("参考用途无效");value.addProperty("referenceRole",reference);}
        JsonObject replaced=null;String replace=string(p,"replacesId",100,false);if(!replace.isEmpty()){replaced=find(w,"placements",replace);value.addProperty("replacesId",replace);}
        for(var item:w.getAsJsonArray("placements")){var existing=item.getAsJsonObject();if(existing.get("id").equals(value.get("id"))){if(!active(existing)||value.entrySet().stream().anyMatch(e->!e.getValue().equals(existing.get(e.getKey()))))throw new BusinessException(409,"采用编号已用于其他决定");return Set.of();}}
        if(replaced!=null&&(!active(replaced)||!replaced.get("needId").equals(need.get("id"))))throw bad("只能替换此需求下仍在使用的采用记录");
        if(purpose.equals("TIMELINE"))for(var item:w.getAsJsonArray("placements")){var x=item.getAsJsonObject();if(active(x)&&x!=replaced&&x.get("purpose").getAsString().equals("TIMELINE")&&x.get("trackId").equals(value.get("trackId"))&&x.get("targetStartMs").getAsLong()<value.get("targetEndMs").getAsLong()&&value.get("targetStartMs").getAsLong()<x.get("targetEndMs").getAsLong())throw bad("同一画面轨道已有重叠采用，请替换现有记录或调整范围");}
        String ref=candidate.get("fileRef").getAsString();var file=media.find(ref.substring(ref.lastIndexOf('/')+1));media.verify(file);if(!file.getSha256().equals(candidate.get("sha256").getAsString()))throw new BusinessException(409,"候选文件校验值已变化，请重新登记");
        value.addProperty("active",true);value.addProperty("createdAt",now());insert(w,"placements",value,2000);if(replaced!=null){replaced.addProperty("active",false);replaced.add("supersededBy",value.get("id").deepCopy());}candidate.addProperty("status","KEPT");return changed(w,need);
    }

    private void importProfileCharacter(JsonObject state,JsonObject project,JsonObject w,JsonObject p){
        String projectId=project.get("id").getAsString();
        String profileId=string(p,"profileId",100,true);
        if(!profileId.matches("[A-Za-z0-9_-]+"))throw bad("人物档案编号无效");
        long profileRevision=validProfileRevision(p.get("profileRevision"));
        var profile=CharacterProfileService.requireProfile(state,profileId,profileRevision,"");
        var views=CharacterProfileService.requireAuthorizedProfileViews(state,profile,mapper,"");
        String name=CharacterProfileService.importProfileName(profile);
        String description=CharacterProfileService.importProfileDescription(profile);
        if(!w.has("characters")||!w.get("characters").isJsonArray())w.add("characters",new JsonArray());
        JsonArray characters=w.getAsJsonArray("characters");
        JsonObject existing=null;
        boolean pendingExisting=false;
        for(var item:characters){
            if(!item.isJsonObject())throw bad("角色记录格式异常");
            var character=item.getAsJsonObject();
            String boundProfileId=optionalStoredText(character,"profileId");
            if(profileId.equals(boundProfileId)){
                if(existing!=null)throw new BusinessException(409,"作品内存在重复的导入角色记录，请先核对");
                existing=character;
                pendingExisting=false;
            }else if(profileId.equals(optionalStoredText(character,"id"))&&boundProfileId.isEmpty()){
                if(isPendingScriptCharacter(character)&&name.equals(optionalStoredText(character,"name"))){
                    if(existing!=null)throw new BusinessException(409,"作品内存在重复的导入角色记录，请先核对");
                    existing=character;
                    pendingExisting=true;
                }else{
                    throw new BusinessException(409,"角色编号与现有作品角色冲突，无法导入该人物档案");
                }
            }
        }
        if(existing==null){
            for(var item:characters){
                if(!item.isJsonObject())continue;
                var character=item.getAsJsonObject();
                if(!name.equals(optionalStoredText(character,"name")))continue;
                if(!isPendingScriptCharacter(character))throw bad("同一作品内角色名称不能重复");
                if(existing!=null)throw bad("同一作品内角色名称不能重复");
                existing=character;
                pendingExisting=true;
            }
        }
        for(var item:characters){
            if(!item.isJsonObject())continue;
            var character=item.getAsJsonObject();
            if(character==existing)continue;
            if(name.equals(optionalStoredText(character,"name")))throw bad("同一作品内角色名称不能重复");
        }
        if(existing!=null&&!pendingExisting){
            long existingRevision=storedProfileRevision(existing);
            if(existingRevision>profileRevision)throw new BusinessException(409,"作品已导入更高版本 v"+existingRevision+"，不能用旧版 v"+profileRevision+" 覆盖");
            if(existingRevision==profileRevision&&CharacterProfileService.profileCharacterMatches(state,w,projectId,existing,views))return;
        }
        var assetsValue=state.get("assets");
        if(assetsValue==null||!assetsValue.isJsonArray())throw new BusinessException(409,"素材数据异常，请刷新后重试");
        var sourceAssets=new ArrayList<JsonObject>();
        var sourceFiles=new ArrayList<cn.creator.workbench.persistence.MediaRecord>();
        for(var entry:views.entrySet()){
            var sourceAsset=CharacterProfileService.findAsset(assetsValue.getAsJsonArray(),entry.getValue());
            sourceAssets.add(sourceAsset);
            sourceFiles.add(CharacterProfileService.requireImportablePortrait(state,sourceAsset,mapper));
        }
        var importBatch=ensureProfileImportBatch(w);
        var newViews=new JsonObject();
        int index=0;
        for(var entry:views.entrySet()){
            String view=entry.getKey(),sourceAssetId=entry.getValue();
            var sourceAsset=sourceAssets.get(index);
            var sourceFile=sourceFiles.get(index);
            index++;
            var localAsset=ensureLocalProfileAsset(state,projectId,sourceAsset,mapper);
            var localFile=CharacterProfileService.requireImportablePortrait(state,localAsset,mapper);
            if(!localFile.getSha256().equals(sourceFile.getSha256())
                    ||!CharacterProfileService.assetText(localAsset,"fileRef",150).equals(CharacterProfileService.assetText(sourceAsset,"fileRef",150))){
                throw new BusinessException(409,"肖像素材已替换，请重新导入");
            }
            CharacterProfileService.requireSamePortraitSource(state,sourceAsset,localAsset,"视图「"+viewLabel(view)+"」");
            String candidateId=uniqueCandidateId(w);
            var candidate=new JsonObject();
            candidate.addProperty("id",candidateId);
            candidate.add("needId",importBatch.get("needId").deepCopy());
            candidate.add("batchId",importBatch.get("id").deepCopy());
            candidate.add("assetId",localAsset.get("id").deepCopy());
            candidate.addProperty("fileRef",CharacterProfileService.assetText(localAsset,"fileRef",150));
            candidate.addProperty("sha256",localFile.getSha256());
            candidate.addProperty("mediaKind","IMAGE");
            candidate.addProperty("seed","");
            candidate.addProperty("costCents",0);
            candidate.addProperty("note","从个人角色档案 "+profileId+" v"+profileRevision+" 导入的"+viewLabel(view)+"视图");
            candidate.addProperty("status","PENDING");
            candidate.addProperty("createdAt",now());
            var origin=new JsonObject();
            origin.addProperty("profileId",profileId);
            origin.addProperty("profileRevision",profileRevision);
            origin.addProperty("profileAssetId",sourceAssetId);
            origin.addProperty("view",view);
            candidate.add("profileOrigin",origin);
            validateCandidate(candidate,"IMAGE");
            insert(w,"candidates",candidate,2000);
            newViews.addProperty(view,candidateId);
        }
        if(existing==null){
            var character=new JsonObject();
            character.addProperty("id",profileId);
            character.addProperty("name",name);
            character.addProperty("description",description);
            character.add("views",newViews);
            character.addProperty("revision",0);
            character.addProperty("updatedAt",now());
            character.addProperty("profileId",profileId);
            character.addProperty("profileRevision",profileRevision);
            characters.add(character);
        }else{
            long revision=existing.has("revision")&&existing.get("revision").isJsonPrimitive()&&existing.get("revision").getAsJsonPrimitive().isNumber()?existing.get("revision").getAsLong():0;
            existing.addProperty("name",name);
            existing.addProperty("description",description);
            existing.add("views",newViews);
            existing.addProperty("revision",revision+1);
            existing.addProperty("updatedAt",now());
            existing.addProperty("profileId",profileId);
            existing.addProperty("profileRevision",profileRevision);
        }
    }

    private JsonObject ensureLocalProfileAsset(JsonObject state,String projectId,JsonObject source,WorkspaceMapper mapper){
        var assetsValue=state.get("assets");
        if(assetsValue==null||!assetsValue.isJsonArray())throw new BusinessException(409,"素材数据异常，请刷新后重试");
        String sourceFileRef=CharacterProfileService.assetText(source,"fileRef",150);
        if(projectId.equals(CharacterProfileService.assetText(source,"projectId",90)))return source;
        var existing=findProjectAssetByFileRef(assetsValue.getAsJsonArray(),projectId,sourceFileRef);
        if(existing!=null)return existing;
        var payload=new JsonObject();
        payload.addProperty("assetId",CharacterProfileService.assetText(source,"id",100));
        payload.addProperty("projectId",projectId);
        AssetLibrary.apply(state,"REUSE_ASSET",payload,mapper);
        var reused=findProjectAssetByFileRef(state.getAsJsonArray("assets"),projectId,sourceFileRef);
        if(reused==null)throw new BusinessException(409,"肖像素材复用失败，请重新导入");
        return reused;
    }

    private static JsonObject findProjectAssetByFileRef(JsonArray assets,String projectId,String fileRef){
        JsonObject found=null;
        for(var raw:assets){
            if(raw==null||!raw.isJsonObject())continue;
            var asset=raw.getAsJsonObject();
            if(!projectId.equals(CharacterProfileService.assetText(asset,"projectId",90)))continue;
            if(!fileRef.equals(CharacterProfileService.assetText(asset,"fileRef",150)))continue;
            if(found!=null)throw new BusinessException(409,"目标作品存在重复原件素材，请先核对");
            found=asset;
        }
        return found;
    }

    private JsonObject ensureProfileImportBatch(JsonObject w){
        JsonObject need=null;
        for(var raw:w.getAsJsonArray("needs")){
            if(raw!=null&&raw.isJsonObject()&&isTrue(raw.getAsJsonObject().get("profileImport"))){need=raw.getAsJsonObject();break;}
        }
        if(need==null){
            need=new JsonObject();
            need.addProperty("id",uniqueWorkbenchId(w,"needs","profile_import_need"));
            need.addProperty("title","角色档案导入（非生成任务）");
            need.addProperty("description","从个人角色档案导入的肖像视图候选；不是生成任务，不自动完成节点。");
            need.addProperty("productionNodeId","N27");
            need.addProperty("revision",0);
            need.addProperty("createdAt",now());
            need.addProperty("profileImport",true);
            insert(w,"needs",need,300);
        }
        String needId=need.get("id").getAsString();
        JsonObject batch=null;
        for(var raw:w.getAsJsonArray("batches")){
            if(raw==null||!raw.isJsonObject())continue;
            var item=raw.getAsJsonObject();
            if(isTrue(item.get("profileImport"))&&item.has("needId")&&needId.equals(string(item,"needId",100,false))){batch=item;break;}
        }
        if(batch==null){
            batch=new JsonObject();
            batch.addProperty("id",uniqueWorkbenchId(w,"batches","profile_import_batch"));
            batch.add("needId",new JsonPrimitive(needId));
            batch.addProperty("mediaKind","IMAGE");
            batch.addProperty("prompt","个人角色档案肖像视图导入");
            var snapshot=new JsonObject();snapshot.addProperty("name","个人角色档案导入");snapshot.addProperty("provider","PROFILE_IMPORT");
            batch.add("modelSnapshot",snapshot);
            batch.add("parameters",new JsonObject());
            batch.addProperty("budgetCents",0);
            batch.add("references",new JsonArray());
            batch.addProperty("createdAt",now());
            batch.addProperty("profileImport",true);
            insert(w,"batches",batch,600);
        }
        return batch;
    }

    private static String uniqueWorkbenchId(JsonObject w,String list,String base){
        Set<String> ids=new HashSet<>();
        for(var raw:w.getAsJsonArray(list))if(raw!=null&&raw.isJsonObject()){var item=raw.getAsJsonObject();if(item.has("id")&&item.get("id").isJsonPrimitive())ids.add(item.get("id").getAsString());}
        if(!ids.contains(base))return base;
        for(int i=2;i<10000;i++){String next=base+"_"+i;if(!ids.contains(next))return next;}
        return base+"_"+UUID.randomUUID().toString().replace("-","");
    }

    private static String uniqueCandidateId(JsonObject w){
        Set<String> ids=new HashSet<>();
        for(var raw:w.getAsJsonArray("candidates"))if(raw!=null&&raw.isJsonObject())ids.add(raw.getAsJsonObject().get("id").getAsString());
        String id;
        do{id="candidate_"+UUID.randomUUID().toString().replace("-","");}while(!ids.add(id));
        return id;
    }

    private static long validProfileRevision(JsonElement value){
        if(value==null||value.isJsonNull()||!value.isJsonPrimitive()||!value.getAsJsonPrimitive().isNumber())throw bad("人物档案版本须为有效整数");
        try{long revision=value.getAsBigDecimal().longValueExact();if(revision<1||revision>1000000000L)throw new ArithmeticException();return revision;}
        catch(ArithmeticException e){throw bad("人物档案版本须为有效整数");}
    }

    private static long storedProfileRevision(JsonObject character){
        var value=character.get("profileRevision");
        if(value==null||!value.isJsonPrimitive()||!value.getAsJsonPrimitive().isNumber())throw new BusinessException(409,"导入记录缺少有效的来源档案版本，请重新导入");
        try{long revision=value.getAsBigDecimal().longValueExact();if(revision<1||revision>1000000000L)throw new ArithmeticException();return revision;}
        catch(ArithmeticException e){throw new BusinessException(409,"导入记录缺少有效的来源档案版本，请重新导入");}
    }

    private static boolean isPendingScriptCharacter(JsonObject character){
        if(character==null||!optionalStoredText(character,"profileId").isEmpty())return false;
        var views=character.get("views");
        return views!=null&&views.isJsonObject()&&views.getAsJsonObject().size()==0;
    }

    private static String optionalStoredText(JsonObject obj,String key){
        var value=obj.get(key);
        if(value==null||value.isJsonNull()||!value.isJsonPrimitive()||!value.getAsJsonPrimitive().isString())return "";
        return value.getAsString().trim();
    }

    private static String viewLabel(String view){
        return switch(view){
            case "front"->"正面";
            case "side"->"侧面";
            case "fullBody"->"全身";
            case "expression"->"表情";
            case "costume"->"服装";
            default->view;
        };
    }

    private static boolean hasProfileOrigin(JsonObject candidate){
        return candidate!=null&&candidate.has("profileOrigin")&&!candidate.get("profileOrigin").isJsonNull();
    }

    private static boolean isTrue(JsonElement value){
        return value!=null&&value.isJsonPrimitive()&&value.getAsJsonPrimitive().isBoolean()&&value.getAsBoolean();
    }

    private void saveCharacter(JsonObject w,JsonObject p){
        String id=identifier(p,"id");
        String name=string(p,"name",80,true);
        String description=string(p,"description",2000,false);
        JsonElement rawViews=p.get("views");
        if(rawViews==null||!rawViews.isJsonObject())throw bad("角色视图须为对象且至少包含一项");
        var input=rawViews.getAsJsonObject();
        for(String key:input.keySet())if(!VIEW_KEYS.contains(key))throw bad("角色视图类型无效");
        var views=new JsonObject();Set<String> images=new HashSet<>();int count=0;
        for(String key:List.of("front","side","fullBody","expression","costume")){
            if(!input.has(key))continue;
            String candidateId=string(input,key,100,true);
            if(!images.add(candidateId))throw bad("不同视图不能使用同一张图片");
            var candidate=find(w,"candidates",candidateId);
            if(!"IMAGE".equals(candidate.get("mediaKind").getAsString())||"REJECTED".equals(candidate.get("status").getAsString()))throw bad("角色视图必须选择本作品未淘汰的图片候选");
            validateCandidate(candidate,"IMAGE");
            views.addProperty(key,candidateId);count++;
        }
        if(count==0)throw bad("角色视图须为对象且至少包含一项");
        if(!w.has("characters")||!w.get("characters").isJsonArray())w.add("characters",new JsonArray());
        JsonArray characters=w.getAsJsonArray("characters");
        JsonObject existing=null;
        for(var item:characters){
            if(!item.isJsonObject())throw bad("角色记录格式异常");
            var character=item.getAsJsonObject();
            if(id.equals(string(character,"id",100,false)))existing=character;
            else if(name.equals(string(character,"name",80,false)))throw bad("同一作品内角色名称不能重复");
        }
        if(existing==null){
            var character=new JsonObject();character.addProperty("id",id);character.addProperty("name",name);character.addProperty("description",description);character.add("views",views);character.addProperty("revision",0);character.addProperty("updatedAt",now());characters.add(character);
        }else{
            long revision=existing.has("revision")&&existing.get("revision").isJsonPrimitive()&&existing.get("revision").getAsJsonPrimitive().isNumber()?existing.get("revision").getAsLong():0;
            existing.addProperty("name",name);existing.addProperty("description",description);existing.add("views",views);existing.addProperty("revision",revision+1);existing.addProperty("updatedAt",now());
        }
    }
    private static JsonObject findCharacter(JsonObject w,String id){
        JsonElement value=w.get("characters");
        if(value!=null&&value.isJsonArray())for(var item:value.getAsJsonArray())if(item.isJsonObject()&&id.equals(string(item.getAsJsonObject(),"id",100,false)))return item.getAsJsonObject();
        throw bad("找不到对应的角色记录");
    }
    private static JsonObject characterSnapshot(JsonObject character){
        var snapshot=new JsonObject();
        snapshot.addProperty("id",string(character,"id",100,true));
        snapshot.addProperty("name",string(character,"name",80,true));
        snapshot.addProperty("description",string(character,"description",2000,false));
        snapshot.add("revision",character.has("revision")?character.get("revision").deepCopy():new JsonPrimitive(0));
        if(character.has("profileId")&&!character.get("profileId").isJsonNull()){
            snapshot.addProperty("profileId",string(character,"profileId",100,true));
            var profileRevision=character.get("profileRevision");
            if(profileRevision==null||!profileRevision.isJsonPrimitive()||!profileRevision.getAsJsonPrimitive().isNumber())throw bad("角色档案版本数据异常");
            try{long revision=profileRevision.getAsBigDecimal().longValueExact();if(revision<1)throw new ArithmeticException();snapshot.addProperty("profileRevision",revision);}catch(ArithmeticException e){throw bad("角色档案版本数据异常");}
        }
        return snapshot;
    }
    private void validateCandidate(JsonObject candidate,String kind){
        String ref=string(candidate,"fileRef",150,true);
        if(!ref.matches("/api/v1/files/[A-Za-z0-9_-]+"))throw bad("候选原件引用无效");
        String sha=string(candidate,"sha256",64,true);
        if(!sha.matches("[a-f0-9]{64}"))throw bad("候选校验值无效");
        var file=media.find(ref.substring(ref.lastIndexOf('/')+1));
        if(file.getByteSize()<=0||file.getByteSize()>50L*1024*1024)throw bad("候选原件大小超过限制");
        if(!file.getSha256().equals(sha))throw bad("候选原件校验值不匹配");
        if("IMAGE".equals(kind)?!Set.of("image/png","image/jpeg","image/webp").contains(file.getMediaType()):!Set.of("video/mp4","video/webm").contains(file.getMediaType()))throw bad("候选原件类型无效");
        media.verify(file);
    }
    private static void addVideoDuration(JsonObject frozen,JsonObject candidate){
        if(!candidate.has("durationMs")||candidate.get("durationMs").isJsonNull())return;
        JsonElement value=candidate.get("durationMs");
        if(!value.isJsonPrimitive()||!value.getAsJsonPrimitive().isNumber())throw bad("视频候选时长无效");
        try{long duration=value.getAsBigDecimal().longValueExact();if(duration<=0)throw bad("视频候选时长无效");frozen.addProperty("durationMs",duration);}catch(ArithmeticException e){throw bad("视频候选时长无效");}
    }
    private static JsonArray optionalArray(JsonObject p,String key,String label){
        if(!p.has(key))return new JsonArray();
        if(!p.get(key).isJsonArray())throw bad(label+"须为数组");
        return p.getAsJsonArray(key);
    }
    private static void rejectUnknown(JsonObject item,Set<String> allowed,String label){
        for(String key:item.keySet())if(!allowed.contains(key))throw bad(label+"包含不支持的字段");
    }

    private JsonArray freezeVideoReferences(JsonObject w,JsonObject p){
        JsonArray input=optionalArray(p,"videoReferences","视频参考");
        if(input.size()>3)throw bad("视频参考最多3个");
        var result=new JsonArray();Set<String> seen=new HashSet<>();
        for(var raw:input){
            if(raw==null||!raw.isJsonObject())throw bad("视频参考格式无效");
            var ref=raw.getAsJsonObject();
            rejectUnknown(ref,Set.of("candidateId","fileRef","sha256","durationMs"),"视频参考");
            String id=string(ref,"candidateId",100,true);
            if(!seen.add(id))throw bad("视频参考不能重复");
            var candidate=find(w,"candidates",id);
            if(!"VIDEO".equals(candidate.get("mediaKind").getAsString())||"REJECTED".equals(candidate.get("status").getAsString()))throw bad("请选择本作品未淘汰的视频候选");
            validateCandidate(candidate,"VIDEO");
            if(hasProfileOrigin(candidate))throw bad("来自角色档案的候选须通过角色库视图引用");
            var frozen=new JsonObject();
            frozen.addProperty("candidateId",id);frozen.add("fileRef",candidate.get("fileRef").deepCopy());frozen.add("sha256",candidate.get("sha256").deepCopy());addVideoDuration(frozen,candidate);
            result.add(frozen);
        }
        return result;
    }
    private JsonObject validatedAudioAsset(JsonObject state,JsonObject project,String assetId,String label){
        var asset=find(state,"assets",assetId);
        if(!project.get("id").equals(asset.get("projectId")))throw bad(label+"必须是本作品已入库的音轨");
        String type=string(asset,"type",120,true);
        if(!Set.of("audio/wav","audio/x-wav","audio/mpeg","audio/flac").contains(type))throw bad(label+"须为已入库音频");
        String ref=string(asset,"fileRef",150,true);
        if(!ref.matches("/api/v1/files/[A-Za-z0-9_-]+"))throw bad(label+"原件引用无效");
        String sha=string(asset,"sha256",64,true);
        if(!sha.matches("[a-f0-9]{64}"))throw bad(label+"缺少有效校验值，请重新上传");
        var file=media.find(ref.substring(ref.lastIndexOf('/')+1));
        if(!file.getMediaType().equals(type))throw bad(label+"原件类型不一致");
        if(file.getByteSize()<=0||file.getByteSize()>50L*1024*1024)throw bad(label+"原件超过50MB上限");
        if(!file.getSha256().equals(sha))throw bad(label+"原件校验值不匹配");
        return asset;
    }
    private JsonArray freezeAudioReferences(JsonObject state,JsonObject project,JsonArray input){
        if(input.size()>3)throw bad("音频参考最多3个");
        var result=new JsonArray();Set<String> seen=new HashSet<>();
        for(var raw:input){
            if(raw==null||!raw.isJsonObject())throw bad("音频参考格式无效");
            var ref=raw.getAsJsonObject();
            rejectUnknown(ref,Set.of("assetId","fileRef","sha256"),"音频参考");
            String assetId=string(ref,"assetId",100,true);
            if(!seen.add(assetId))throw bad("音频参考不能重复");
            var asset=validatedAudioAsset(state,project,assetId,"音频参考");
            var frozen=new JsonObject();frozen.addProperty("assetId",assetId);frozen.add("fileRef",asset.get("fileRef").deepCopy());frozen.add("sha256",asset.get("sha256").deepCopy());
            result.add(frozen);
        }
        return result;
    }
    private JsonArray freezeGuides(JsonObject state,JsonObject project,JsonObject w,JsonObject p){
        JsonArray input=optionalArray(p,"guides","时间引导");
        if(input.size()>9)throw bad("时间引导最多9个");
        var result=new JsonArray();Set<Long> audioFrames=new HashSet<>();var visualIntervals=new ArrayList<long[]>();
        for(var raw:input){
            if(raw==null||!raw.isJsonObject())throw bad("时间引导格式无效");
            var guide=raw.getAsJsonObject();
            String kind=string(guide,"kind",10,true);
            long frameIndex=number(guide,"frameIndex",100000000L);
            var frozen=new JsonObject();
            long length=0;
            switch(kind){
                case "IMAGE" -> {
                    rejectUnknown(guide,Set.of("kind","candidateId","frameIndex","fileRef","sha256"),"图片引导");
                    String id=string(guide,"candidateId",100,true);
                    var candidate=find(w,"candidates",id);
                    if(!"IMAGE".equals(candidate.get("mediaKind").getAsString())||"REJECTED".equals(candidate.get("status").getAsString()))throw bad("请选择本作品未淘汰的图片候选");
                    validateCandidate(candidate,"IMAGE");
                    if(hasProfileOrigin(candidate))throw bad("来自角色档案的候选须通过角色库视图引用，不能直接作为图片引导");
                    frozen.addProperty("kind","IMAGE");frozen.addProperty("frameIndex",frameIndex);frozen.addProperty("candidateId",id);frozen.add("fileRef",candidate.get("fileRef").deepCopy());frozen.add("sha256",candidate.get("sha256").deepCopy());
                    length=1;
                }
                case "TAIL" -> {
                    rejectUnknown(guide,Set.of("kind","candidateId","frameIndex","clipFrames","fileRef","sha256","durationMs"),"视频尾帧引导");
                    String id=string(guide,"candidateId",100,true);
                    long clipFrames=number(guide,"clipFrames",39);
                    if(!Set.of(5L,22L,39L).contains(clipFrames))throw bad("视频尾帧引导的连续帧数无效");
                    var candidate=find(w,"candidates",id);
                    if(!"VIDEO".equals(candidate.get("mediaKind").getAsString())||"REJECTED".equals(candidate.get("status").getAsString()))throw bad("请选择本作品未淘汰的视频候选");
                    validateCandidate(candidate,"VIDEO");
                    if(hasProfileOrigin(candidate))throw bad("来自角色档案的候选须通过角色库视图引用");
                    frozen.addProperty("kind","TAIL");frozen.addProperty("frameIndex",frameIndex);frozen.addProperty("clipFrames",clipFrames);frozen.addProperty("candidateId",id);frozen.add("fileRef",candidate.get("fileRef").deepCopy());frozen.add("sha256",candidate.get("sha256").deepCopy());addVideoDuration(frozen,candidate);
                    length=clipFrames;
                }
                case "AUDIO" -> {
                    rejectUnknown(guide,Set.of("kind","assetId","frameIndex","fileRef","sha256"),"音频引导");
                    if(!audioFrames.add(frameIndex))throw bad("同一轨道同一帧只能有一个时间引导");
                    String assetId=string(guide,"assetId",100,true);
                    var asset=validatedAudioAsset(state,project,assetId,"音频引导");
                    String sha=asset.get("sha256").getAsString();
                    mimoTracks.requireCurrent(project,asset,sha);
                    frozen.addProperty("kind","AUDIO");frozen.addProperty("frameIndex",frameIndex);frozen.addProperty("assetId",assetId);frozen.add("fileRef",asset.get("fileRef").deepCopy());frozen.add("sha256",asset.get("sha256").deepCopy());
                }
                default -> throw bad("时间引导类型无效");
            }
            if(length>0){
                long end=frameIndex+length;
                for(var interval:visualIntervals)if(frameIndex<interval[1]&&interval[0]<end)throw bad("同一画面轨道的时间引导区间不能重叠");
                visualIntervals.add(new long[]{frameIndex,end});
            }
            result.add(frozen);
        }
        return result;
    }

    /** 旧绑定归档；迁移不修改节点状态与产物。 */
    public static boolean migrate(JsonObject state){boolean changed=false;for(var raw:state.getAsJsonArray("projects")){var project=raw.getAsJsonObject();
        if(!project.has("visualWorkbench")&&project.has("videoWorkbench")){var old=project.getAsJsonObject("videoWorkbench");var w=empty();for(var x:old.getAsJsonArray("shots")){var shot=x.getAsJsonObject();var n=new JsonObject();for(String k:List.of("id","title","createdAt"))n.add(k,shot.get(k).deepCopy());n.addProperty("description","");n.add("revision",shot.get("selectionRevision").deepCopy());if(shot.has("selectedCandidateId"))n.add("legacySelectedCandidateId",shot.get("selectedCandidateId").deepCopy());var binding=new JsonObject();binding.add("sourceNodeId",shot.get("nodeId").deepCopy());binding.add("consumerNodeIds",new JsonArray());n.add("legacyBinding",binding);if(isOwner(shot.get("nodeId").getAsString()))n.add("productionNodeId",shot.get("nodeId").deepCopy());w.getAsJsonArray("needs").add(n);}for(String k:List.of("batches","candidates"))for(var x:old.getAsJsonArray(k)){var c=x.getAsJsonObject().deepCopy();c.add("needId",c.get("shotId").deepCopy());c.addProperty("mediaKind","VIDEO");w.getAsJsonArray(k).add(c);}w.add("legacyAdoptions",old.get("adoptions").deepCopy());project.add("visualWorkbench",w);changed=true;}
        if(project.has("visualWorkbench")){var w=project.getAsJsonObject("visualWorkbench");if(w.get("schemaVersion").getAsInt()!=3){for(var x:w.getAsJsonArray("needs")){var n=x.getAsJsonObject();var binding=new JsonObject();for(String k:List.of("sourceNodeId","consumerNodeIds"))if(n.has(k))binding.add(k,n.get(k).deepCopy());String source=n.has("sourceNodeId")?n.get("sourceNodeId").getAsString():"";n.add("legacyBinding",binding);if(isOwner(source))n.addProperty("productionNodeId",source);n.remove("sourceNodeId");n.remove("consumerNodeIds");}w.addProperty("schemaVersion",3);w.add("uses",new JsonArray());changed=true;}}
    }return changed;}
    public static JsonObject inputs(JsonObject project,String nodeId){if(!project.has("visualWorkbench"))return null;var w=project.getAsJsonObject("visualWorkbench");var result=new JsonObject();var needs=new JsonArray();var placements=new JsonArray();var candidates=new JsonArray();var ids=new HashSet<String>();var selected=new HashSet<String>();for(var raw:w.getAsJsonArray("uses")){var u=raw.getAsJsonObject();if(u.get("nodeId").getAsString().equals(nodeId))for(var id:u.getAsJsonArray("placementIds"))selected.add(id.getAsString());}for(var x:w.getAsJsonArray("placements")){var p=x.getAsJsonObject();if(selected.contains(p.get("id").getAsString()))ids.add(p.get("needId").getAsString());}for(var x:w.getAsJsonArray("needs")){var n=x.getAsJsonObject();if(ids.contains(n.get("id").getAsString())||nodeId.equals(n.has("productionNodeId")?n.get("productionNodeId").getAsString():"")){needs.add(n.deepCopy());ids.add(n.get("id").getAsString());}}if(needs.isEmpty())return null;var candidateIds=new HashSet<String>();for(var raw:w.getAsJsonArray("placements")){var p=raw.getAsJsonObject();if(selected.contains(p.get("id").getAsString())||(isOwner(nodeId)&&active(p)&&ids.contains(p.get("needId").getAsString()))){placements.add(p.deepCopy());candidateIds.add(p.get("candidateId").getAsString());}}for(var raw:w.getAsJsonArray("candidates"))if(candidateIds.contains(raw.getAsJsonObject().get("id").getAsString()))candidates.add(raw.deepCopy());result.add("needs",needs);result.add("placements",placements);result.add("candidates",candidates);return result;}
    static JsonObject empty(){var w=new JsonObject();w.addProperty("schemaVersion",3);w.addProperty("revision",0);for(String key:List.of("needs","batches","candidates","placements","uses","legacyAdoptions","characters"))w.add(key,new JsonArray());return w;}
    private static JsonObject workbench(JsonObject project){if(!project.has("visualWorkbench"))project.add("visualWorkbench",empty());return project.getAsJsonObject("visualWorkbench");}
    private static Set<String> changed(JsonObject w,JsonObject need){need.addProperty("revision",need.get("revision").getAsLong()+1);w.addProperty("revision",w.get("revision").getAsLong()+1);var result=new LinkedHashSet<String>();if(need.has("productionNodeId"))result.add(owner(need.get("productionNodeId").getAsString()));for(var raw:w.getAsJsonArray("uses")){var u=raw.getAsJsonObject();for(var id:u.getAsJsonArray("placementIds"))if(find(w,"placements",id.getAsString()).get("needId").equals(need.get("id")))result.add(u.get("nodeId").getAsString());}return result;}
    private static Set<String> usePlan(JsonObject w,JsonObject p){String nodeId=string(p,"nodeId",5,true);if(!Set.of("N31","N32").contains(nodeId))throw bad("采用方案只能交给粗剪或精剪");if(!p.has("placementIds")||!p.get("placementIds").isJsonArray()||p.getAsJsonArray("placementIds").isEmpty()||p.getAsJsonArray("placementIds").size()>2000)throw bad("请选择实际使用的成片画面");var ids=new JsonArray();var unique=new HashSet<String>();for(var id:p.getAsJsonArray("placementIds")){var x=find(w,"placements",id.getAsString());if(!active(x)||!x.get("purpose").getAsString().equals("TIMELINE"))throw bad("只能交接有效成片画面");owner(string(find(w,"needs",x.get("needId").getAsString()),"productionNodeId",5,true));if(unique.add(id.getAsString()))ids.add(id.deepCopy());}var uses=w.getAsJsonArray("uses");uses.asList().removeIf(x->x.getAsJsonObject().get("nodeId").getAsString().equals(nodeId));var use=new JsonObject();use.addProperty("nodeId",nodeId);use.add("placementIds",ids);uses.add(use);return Set.of(nodeId);}
    private static boolean isOwner(String id){return Set.of("N27","N29").contains(id);}
    private static String owner(String id){if(!isOwner(id))throw bad("画面需求只能归属主体内容 N27 或辅助画面 N29");return id;}
    private static boolean active(JsonObject p){return p.get("active").getAsBoolean();}
    private static boolean has(JsonObject w,String list,String key,JsonElement id){for(var item:w.getAsJsonArray(list))if(id.equals(item.getAsJsonObject().get(key)))return true;return false;}
    private static boolean hasActive(JsonObject w,String key,JsonElement id){for(var item:w.getAsJsonArray("placements")){var x=item.getAsJsonObject();if(active(x)&&id.equals(x.get(key)))return true;}return false;}
    private static String kind(String type){return Set.of("image/png","image/jpeg","image/webp").contains(type)?"IMAGE":Set.of("video/mp4","video/webm").contains(type)?"VIDEO":"";}
    private static boolean contains(JsonArray values,String value){for(var item:values)if(item.getAsString().equals(value))return true;return false;}
    private static JsonObject find(JsonObject parent,String list,String id){for(var item:parent.getAsJsonArray(list))if(item.getAsJsonObject().get("id").getAsString().equals(id))return item.getAsJsonObject();throw bad("找不到对应的"+list+"记录");}
    private static void insert(JsonObject w,String list,JsonObject item,int limit){var values=w.getAsJsonArray(list);if(values.size()>=limit)throw bad("当前记录数量已达上限");for(var x:values)if(x.getAsJsonObject().get("id").equals(item.get("id")))throw bad("编号已存在");values.add(item);}
    private static String identifier(JsonObject p,String key){String value=string(p,key,100,true);if(!value.matches("[A-Za-z0-9_-]+"))throw bad("编号格式无效");return value;}
    private static String string(JsonObject p,String key,int max,boolean required){var value=p.get(key);if(value==null||value.isJsonNull()){if(required)throw bad(key+"不能为空");return "";}if(!value.isJsonPrimitive()||!value.getAsJsonPrimitive().isString())throw bad(key+"格式无效");String result=value.getAsString().trim();if(result.length()>max||(required&&result.isEmpty()))throw bad(key+"为空或过长");return result;}
    private static long number(JsonObject p,String key,long max){try{var value=p.get(key);if(value==null||!value.isJsonPrimitive()||!value.getAsJsonPrimitive().isNumber())throw bad(key+"须为有效整数");long n=value.getAsBigDecimal().longValueExact();if(n<0||n>max)throw bad(key+"超出范围");return n;}catch(ArithmeticException e){throw bad(key+"须为有效整数");}}
    private static long[] range(JsonObject p,String start,String end,String label){long a=number(p,start,86400000),b=number(p,end,86400000);if(b<=a)throw bad(label+"终点必须晚于起点");return new long[]{a,b};}
    private static String now(){return Instant.now().toString();}
    private static BusinessException bad(String message){return new BusinessException(400,message);}
}
