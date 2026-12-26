package cn.creator.workbench.service;

import cn.creator.workbench.api.WorkspaceCommand;
import cn.creator.workbench.persistence.*;
import com.google.gson.*;
import jakarta.annotation.PostConstruct;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Service;
import org.springframework.transaction.support.TransactionTemplate;
import org.springframework.transaction.PlatformTransactionManager;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.time.Instant;
import java.util.*;

/** 本机媒体任务与 Agent 文本任务分开持久跟踪，不自动重投受理未知的请求。 */
@Service
public class ComfyRunService {
    private final WorkspaceService workspace;
    private final ComfyRunMapper mapper;
    private final ComfyClient client;
    private final ComfyProcess process;
    private final ComfyTemplates templates;
    private final MediaService media;
    private final MediaQualityService quality;
    private final H3MediaProbe probe;
    private final MimoTrackVerifier mimoTracks;
    private final TransactionTemplate tx;
    public ComfyRunService(WorkspaceService workspace,ComfyRunMapper mapper,ComfyClient client,ComfyProcess process,ComfyTemplates templates,MediaService media,PlatformTransactionManager tm,MediaQualityService quality,H3MediaProbe probe,MimoTrackVerifier mimoTracks){this.workspace=workspace;this.mapper=mapper;this.client=client;this.process=process;this.templates=templates;this.media=media;this.tx=new TransactionTemplate(tm);this.quality=quality;this.probe=probe;this.mimoTracks=mimoTracks;}

    @PostConstruct public void recover(){
        // 单机版本：崩溃点可能处于网络提交或文件落库之间，必须对账。
        for(var r:mapper.active())if(Set.of("SUBMITTING","COLLECTING").contains(r.getState()))mapper.transition(r.getId(),r.getState(),"UNKNOWN","服务重启后状态待对账，不会重复提交。");
    }

    public JsonObject readiness(){
        var out=new JsonObject();var list=new JsonArray();boolean online=false;JsonObject info=null;
        boolean onDemand=process.configured();
        List<JsonObject> configured;
        try{configured=templates.all();}catch(BusinessException e){out.addProperty("enabled",false);out.addProperty("online",false);out.addProperty("message",e.getMessage());out.add("templates",list);return out;}
        try{client.get("/system_stats");info=client.get("/object_info");online=true;}catch(Exception ignored){/* 服务未启动，不暴露内部地址和异常详情 */}
        for(var t:configured){
            var item=new JsonObject();item.add("id",t.get("id"));item.add("name",t.get("name"));boolean ready=false;String message="ComfyUI 未连接";
            boolean startable=false;
            try{var graph=templates.workflow(t);if(online){message=validate(graph,info);ready=message.isEmpty();if(ready)message="工作流节点及模型可用";}else if(onDemand){startable=true;message="提交任务后启动 ComfyUI 并检查模型。";}}
            catch(BusinessException e){message=e.getMessage();}
            catch(Exception e){message="工作流登记或绑定无效";}
            item.addProperty("ready",ready);item.addProperty("startable",startable);item.addProperty("message",message);
            item.addProperty("supportsAudioReference", t.has("audioReference"));
            item.addProperty("supportsImageReference", t.has("imageReference"));
            item.addProperty("supportsVideoReference", t.has("videoReference"));
            item.addProperty("maxImageReferences", t.has("imageReference") ? ComfyTemplates.maxReferences(t, "imageReference", 1) : 0);
            item.addProperty("maxVideoReferences", t.has("videoReference") ? ComfyTemplates.maxReferences(t, "videoReference", 1) : 0);
            item.addProperty("maxAudioReferences", t.has("audioReference") ? ComfyTemplates.maxReferences(t, "audioReference", 1) : 0);
            item.addProperty("supportsGuides", t.has("guideBinding"));
            if (t.has("durationBinding")) {
                var duration = t.getAsJsonObject("durationBinding");
                item.addProperty("fps", duration.get("fps").getAsInt());
                item.add("frameOptions", duration.getAsJsonArray("frameOptions").deepCopy());
            }
            list.add(item);
        }
        out.addProperty("enabled",!configured.isEmpty());out.addProperty("online",online);out.addProperty("onDemand",onDemand);out.addProperty("message",configured.isEmpty()?"未登记工作流模板":online?"本机 ComfyUI 已连接":onDemand?"本机 ComfyUI 将按需启动，任务处理完毕后自动退出。":"本机 ComfyUI 未启动或不可达");out.add("templates",list);return out;
    }

    public synchronized JsonObject create(JsonObject request){
        return tx.execute(status->createInTransaction(request));
    }
    private JsonObject createInTransaction(JsonObject request){
        String id=text(request,"id",100),projectId=text(request,"projectId",90),nodeId=text(request,"nodeId",5),templateId=text(request,"templateId",100);
        String batchId=request.has("batchId")?text(request,"batchId",100):"";
        String legacyPrompt=batchId.isEmpty()?text(request,"prompt",2000):"";
        if(!batchId.isEmpty()&&request.has("prompt"))throw bad("抽卡提示词由批次提供");
        if(!id.matches("comfy_[a-zA-Z0-9_-]{8,90}"))throw bad("任务 ID 无效");
        if(!"N27".equals(nodeId)&&!("N29".equals(nodeId)&&!batchId.isEmpty()))throw bad("请选择 N27 或 N29 的本机视频批次");
        long seed;try{String s=request.get("seed").getAsString();if(!s.matches("[0-9]{1,16}"))throw new IllegalArgumentException();seed=Long.parseLong(s);if(seed>9007199254740991L)throw new IllegalArgumentException();}catch(Exception e){throw bad("随机种子必须为 0 至 9007199254740991 的整数");}
        var existing=mapper.find(id);
        if(existing!=null){var old=payload(existing);if(!existing.getProjectId().equals(projectId)||!existing.getNodeId().equals(nodeId)||!existing.getTemplateId().equals(templateId)||!batchId.equals(old.has("batchId")?old.get("batchId").getAsString():"")||(batchId.isEmpty()&&!old.get("prompt").getAsString().equals(legacyPrompt))||old.get("seed").getAsLong()!=seed)throw new BusinessException(409,"任务 ID 已用于不同请求");return summary(existing);}
        if(mapper.active().stream().anyMatch(r->projectId.equals(r.getProjectId())&&nodeId.equals(r.getNodeId())))throw new BusinessException(409,"此节点已有运行中或待对账的任务，请先等待处理。");
        var state=workspace.load();var project=project(state,projectId);workspace.requireExecutable(project,nodeId);
        var template=templates.find(templateId);var graph=templates.workflow(template);
        var payload=new JsonObject();
        String prompt = batchId.isEmpty() ? legacyPrompt : configureBatch(state, project, nodeId, batchId, template, graph, payload);
        templates.apply(graph,template,"promptBinding",new JsonPrimitive(prompt));templates.apply(graph,template,"seedBinding",new JsonPrimitive(seed));
        if(!process.configured()){
            try{validateRemote(graph);}catch(BusinessException e){throw e;}catch(Exception e){throw new BusinessException(503,"ComfyUI 不可达，未提交任务");}
        }
        payload.addProperty("prompt",prompt);payload.addProperty("seed",seed);payload.add("workflow",graph);payload.add("outputs",template.getAsJsonArray("outputNodeIds").deepCopy());
        var r=new ComfyRunRecord();r.setId(id);r.setProjectId(projectId);r.setNodeId(nodeId);r.setTemplateId(templateId);r.setPromptId(UUID.randomUUID().toString());r.setPayload(payload.toString());r.setInputFingerprint(fingerprint(project,nodeId));r.setState("QUEUED");r.setCreatedAt(Instant.now().toString());mapper.insert(r);return summary(r);
    }

    private String configureBatch(JsonObject state, JsonObject project, String nodeId, String batchId, JsonObject template, JsonObject graph, JsonObject payload) {
        var workbench = project.getAsJsonObject("visualWorkbench");
        var batch = visualItem(workbench, "batches", batchId);
        var need = visualItem(workbench, "needs", batch.get("needId").getAsString());
        ProductionScript.checkBatch(project, need, batch);
        if (!batch.has("parameters") || !batch.get("parameters").isJsonObject()) throw bad("批次参数无效");
        var parameters = batch.getAsJsonObject("parameters");
        if (!new JsonPrimitive(nodeId).equals(need.get("productionNodeId")) || !new JsonPrimitive("VIDEO").equals(batch.get("mediaKind"))
                || !template.get("id").equals(parameters.get("localComfyTemplateId"))) throw bad("工作流与本机视频批次不匹配");
        long duration = need.has("desiredEndMs") ? need.get("desiredEndMs").getAsLong() - need.get("desiredStartMs").getAsLong() : 0;
        if(duration==0 && need.has("shotId"))duration=ProductionScript.shot(project,need.get("shotId").getAsString()).get("durationMs").getAsLong();
        if (parameters.has("shotDurationMs")) {
            String raw = parameters.get("shotDurationMs").isJsonPrimitive() ? parameters.get("shotDurationMs").getAsString() : "";
            if (!raw.matches("[1-9][0-9]{0,5}")) throw bad("片段目标时长应为正整数毫秒");
            duration = Long.parseLong(raw);
        }
        if (duration > 0) templates.applyDuration(graph, template, duration);
        long targetFrames = targetFrames(template, graph);
        double fps = template.has("durationBinding") ? template.getAsJsonObject("durationBinding").get("fps").getAsDouble() : 24.0;
        long selectedDurationMs = duration > 0 ? duration : Math.round(targetFrames * 1000.0 / fps);
        var plan = H3ReferenceBuilder.build(state, project, batch, template, targetFrames, fps, selectedDurationMs, media, probe, mimoTracks);
        String prompt = text(batch, "prompt", 10000);
        requirePromptTags(prompt, plan.images.size(), plan.videos.size(), plan.audios.size());
        payload.addProperty("batchId", batchId);
        payload.add("needId", need.get("id"));
        payload.add("needOwner", need.get("productionNodeId"));
        var scope = new JsonObject();
        for (String key : List.of("shotId", "desiredStartMs", "desiredEndMs")) if (need.has(key)) scope.add(key, need.get(key));
        payload.add("needScope", scope);
        if (duration > 0) payload.addProperty("targetDurationMs", duration);
        payload.addProperty("targetFrames", targetFrames);
        payload.addProperty("fps", fps);
        payload.add("references", plan.images);
        payload.add("videoReferences", plan.videos);
        payload.add("audioReferences", plan.audios);
        payload.add("guides", plan.guides);
        if (!plan.guides.isEmpty()) payload.add("guideBinding", template.getAsJsonObject("guideBinding").deepCopy());
        return prompt;
    }

    private static long targetFrames(JsonObject template, JsonObject graph) {
        if (!template.has("durationBinding")) return 0;
        var binding = template.getAsJsonObject("durationBinding");
        var value = graph.getAsJsonObject(binding.get("nodeId").getAsString()).getAsJsonObject("inputs").get(binding.get("inputName").getAsString());
        return value == null || !value.isJsonPrimitive() ? 0 : value.getAsLong();
    }

    private static void requirePromptTags(String prompt, int images, int videos, int audios) {
        requireTagGroup(prompt, "Picture", images);
        requireTagGroup(prompt, "Video", videos);
        requireTagGroup(prompt, "Audio", audios);
    }

    private static void requireTagGroup(String prompt, String type, int count) {
        int previous = -1;
        for (int index = 1; index <= count; index++) {
            String tag = "<" + type + " " + index + ">";
            int position = prompt.indexOf(tag);
            if (position < 0) throw bad("提示词需包含 " + tag + " 并说明如何使用该参考");
            if (position < previous) throw bad("提示词中的 <" + type + "> 标签须按编号顺序出现");
            previous = position;
        }
    }

    private void requireRequiredClasses(JsonObject graph, JsonObject info) {
        for (var entry : graph.entrySet()) {
            String type = entry.getValue().getAsJsonObject().get("class_type").getAsString();
            if (!info.has(type)) throw new BusinessException(409, "缺少工作流节点：" + type);
        }
    }

    private void uploadPayloadFiles(JsonObject payload) throws Exception {
        var uploaded = new HashSet<String>();
        for (var item : H3GraphBuilder.fileItems(payload)) {
            String fileId = item.get("fileId").getAsString();
            String sha = item.get("sha256").getAsString();
            String name = item.get("filename").getAsString();
            if (!name.matches("creator-ref-[a-f0-9]{64}\\.(png|jpg|webp|wav|mp3|flac|mp4|webm)") || !name.contains(sha))
                throw new BusinessException(409, "参考素材文件名无效");
            var file = media.find(fileId);
            if (file == null) throw new BusinessException(409, "参考素材原件不存在");
            byte[] bytes;
            try (var input = media.resource(file).getInputStream()) { bytes = input.readNBytes(50 * 1024 * 1024 + 1); }
            if (bytes.length > 50 * 1024 * 1024) throw new BusinessException(413, "参考素材超过 50MB 素材上限");
            if (bytes.length != file.getByteSize() || !HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(bytes)).equals(sha)) {
                throw new BusinessException(409, "参考素材原件已变化");
            }
            if (uploaded.add(name)) client.uploadReference(name, bytes);
        }
    }

    public JsonArray list(String projectId){var result=new JsonArray();for(var r:projectId==null?mapper.list():mapper.byProject(projectId))result.add(summary(r));return result;}
    public JsonObject detail(String id){return summary(require(id));}

    @Scheduled(fixedDelayString="${workbench.comfy.poll-ms:3000}")
    public synchronized void poll(){
        boolean managed=process.configured();
        var runs=mapper.active();
        for(var r:runs){
            try{
                if(r.getState().equals("QUEUED")){
                    if(!managed||readyToSubmit(r))submit(r,managed);
                }
                else if(Set.of("RUNNING","UNKNOWN").contains(r.getState()))reconcile(r);
            }catch(Exception ignored){/* 任务本身保存安全状态，后续只对账不盲目提交 */}
        }
        if(managed&&(runs.isEmpty()||mapper.active().isEmpty()))process.stopWhenIdle();
    }
    private boolean readyToSubmit(ComfyRunRecord r){
        try{return process.ready();}
        catch(java.io.IOException e){
            mapper.transition(r.getId(),"QUEUED","FAILED","本机 ComfyUI 启动失败，任务未提交。请检查 .run/comfyui-video/lifecycle.log 和 stderr.log。");
            return false;
        }
    }
    private void submit(ComfyRunRecord r,boolean managed){
        if(mapper.transition(r.getId(),"QUEUED","SUBMITTING","正在提交本地任务")!=1)return;
        var p=payload(r);
        try{
            var state=workspace.load();var project=project(state,r.getProjectId());workspace.requireExecutable(project,r.getNodeId());
            if(!fingerprint(project,r.getNodeId()).equals(r.getInputFingerprint()))throw new BusinessException(409,"输入已变化");
            if(p.has("batchId")){
                requireBatchScope(project,p);
                H3ReferenceBuilder.revalidate(state,project,p,media,mimoTracks);
            }
        }
        catch(BusinessException e){mapper.transition(r.getId(),"SUBMITTING","FAILED",e.getMessage());return;}
        var graph=p.getAsJsonObject("workflow");
        if(managed||p.has("batchId")){
            try{
                var refs = H3GraphBuilder.referenceItems(p);
                var guides = H3GraphBuilder.guideItems(p);
                if (!refs.isEmpty() || !guides.isEmpty()) {
                    H3GraphBuilder.apply(graph, p);
                    var initialInfo = client.get("/object_info");
                    requireRequiredClasses(graph, initialInfo);
                    for (var ref : refs) requireReferenceSlot(graph, initialInfo, ref.getAsJsonObject("binding"));
                    uploadPayloadFiles(p);
                    var info = client.get("/object_info");
                    for (var ref : refs) requireReferenceSlot(graph, info, ref.getAsJsonObject("binding"));
                    String problem = validate(graph, info);
                    if (!problem.isEmpty()) throw new BusinessException(409, problem);
                } else validateRemote(graph);
            }
            catch(BusinessException e){mapper.transition(r.getId(),"SUBMITTING","FAILED",e.getMessage());return;}
            catch(Exception e){mapper.transition(r.getId(),"SUBMITTING","FAILED","ComfyUI 或参考素材不可用，生成任务未提交。");return;}
        }
        try{
            var body=new JsonObject();body.add("prompt",graph);body.addProperty("prompt_id",r.getPromptId());body.addProperty("client_id",UUID.randomUUID().toString());
            var response=client.submit(body);
            if(response.statusCode()==400){mapper.transition(r.getId(),"SUBMITTING","FAILED","工作流被 ComfyUI 拒绝，请检查节点及参数。");return;}
            if(response.statusCode()>=200&&response.statusCode()<300){var reply=JsonParser.parseString(response.body()).getAsJsonObject();if(reply.has("prompt_id")&&r.getPromptId().equals(reply.get("prompt_id").getAsString())){mapper.transition(r.getId(),"SUBMITTING","RUNNING","已受理，等待生成完成。");return;}}
        }catch(Exception ignored){ }
        mapper.transition(r.getId(),"SUBMITTING","UNKNOWN","提交结果未知，正在对账；不会自动重复提交。");
    }

    private void validateRemote(JsonObject graph)throws Exception{
        String error=validate(graph,client.get("/object_info"));
        if(!error.isEmpty())throw new BusinessException(409,error);
    }
    private static void requireReferenceSlot(JsonObject graph, JsonObject info, JsonObject binding) {
        String type = graph.getAsJsonObject(binding.get("nodeId").getAsString()).get("class_type").getAsString();
        String name = binding.get("inputName").getAsString();
        String group = name.substring(0, name.indexOf('.'));
        var node = info.getAsJsonObject(type);
        var inputs = node == null ? null : node.getAsJsonObject("input");
        var optional = inputs == null ? null : inputs.getAsJsonObject("optional");
        var slot = optional == null ? null : optional.getAsJsonArray(group);
        if (optional == null || (!optional.has(name) && (slot == null || slot.isEmpty() || !"COMFY_AUTOGROW_V3".equals(slot.get(0).getAsString())))) {
            throw new BusinessException(409, "当前 ComfyUI 未声明所需的参考输入，已停止生成");
        }
    }
    private void reconcile(ComfyRunRecord r)throws Exception{
        JsonObject history;
        try{history=client.get("/history/"+r.getPromptId());}catch(Exception e){if(r.getState().equals("RUNNING"))mapper.transition(r.getId(),"RUNNING","UNKNOWN","连接中断，等待对账；不会重复提交。");return;}
        if(history.has(r.getPromptId())){
            var result=history.getAsJsonObject(r.getPromptId());var status=result.has("status")?result.getAsJsonObject("status"):new JsonObject();
            if(status.has("status_str")&&"error".equals(status.get("status_str").getAsString())){mapper.transition(r.getId(),r.getState(),"FAILED","ComfyUI 执行失败，请检查服务日志。");return;}
            if(status.has("completed")&&status.get("completed").getAsBoolean()){
                var file=output(r,result);if(file==null){mapper.transition(r.getId(),r.getState(),"FAILED","任务完成但未找到登记的 MP4 输出。");return;}
                String fileId=UUID.nameUUIDFromBytes(("comfy:"+r.getId()).getBytes(StandardCharsets.UTF_8)).toString();
                if(mapper.claimCollect(r.getId(),r.getState(),"/api/v1/files/"+fileId)!=1)return;
                try{
                    byte[] bytes=client.video(file.get("filename").getAsString(),file.has("subfolder")?file.get("subfolder").getAsString():"");
                    var p=payload(r);
                    long duration = p.has("batchId") ? quality.videoDurationMs(bytes) : 0;
                    tx.executeWithoutResult(s->{
                        try {
                            var m=media.saveGeneratedVideo(bytes,fileId);
                            String message = "生成完成；请检查候选后决定是否采纳。";
                            if (p.has("batchId")) {
                                if (!registerBatchCandidate(r, p, m, duration)) {
                                    message = "生成期间分镜归属已变更，视频已保存到作品素材库，请核对后重新登记。";
                                } else {
                                    message = p.has("targetDurationMs") && duration < p.get("targetDurationMs").getAsLong()
                                            ? "候选已入批次，实测视频轨短于目标；请补拍或调整剪辑区间。" : "候选已入批次；请比较后选择采用区间。";
                                }
                            }
                            if(mapper.result(r.getId(),"/api/v1/files/"+m.getId(),m.getSha256(),m.getByteSize(),message)!=1)throw new IllegalStateException();
                        } catch(java.io.IOException e){throw new IllegalStateException(e);}
                    });
                }catch(BusinessException e){
                    if (e.getStatus() == 503) mapper.transition(r.getId(),"COLLECTING","UNKNOWN",e.getMessage()+"；修复后可重新回收原任务。");
                    else mapper.transition(r.getId(),"COLLECTING","FAILED",e.getMessage());
                }catch(Exception e){mapper.transition(r.getId(),"COLLECTING","UNKNOWN","候选素材回收暂不可用，将继续对账。");}
                return;
            }
        }
        try{if(inQueue(client.get("/queue"),r.getPromptId())){if(r.getState().equals("UNKNOWN"))mapper.transition(r.getId(),"UNKNOWN","RUNNING","已在队列或运行中找到原任务。");return;}}catch(Exception ignored){ }
        if(r.getState().equals("RUNNING"))mapper.transition(r.getId(),"RUNNING","UNKNOWN","未找到任务记录，等待对账；不会自动重试。");
    }
    private JsonObject output(ComfyRunRecord r,JsonObject result){
        if(!result.has("outputs"))return null;var outputs=result.getAsJsonObject("outputs");var allowed=JsonParser.parseString(r.getPayload()).getAsJsonObject().getAsJsonArray("outputs");
        for(var key:allowed){String id=key.getAsString();if(!outputs.has(id))continue;var node=outputs.getAsJsonObject(id);for(String list:List.of("images","videos")){if(!node.has(list)||!node.get(list).isJsonArray())continue;for(var e:node.getAsJsonArray(list)){var f=e.getAsJsonObject();if(f.has("filename")&&f.get("filename").getAsString().toLowerCase(Locale.ROOT).endsWith(".mp4")&&f.has("type")&&"output".equals(f.get("type").getAsString()))return f;}}}return null;
    }
    private static boolean inQueue(JsonObject queue,String id){for(String name:List.of("queue_running","queue_pending"))if(queue.has(name)&&queue.get(name).isJsonArray())for(var e:queue.getAsJsonArray(name)){var a=e.getAsJsonArray();if(a.size()>1&&id.equals(a.get(1).getAsString()))return true;}return false;}

    public synchronized JsonObject adopt(String id){
        return tx.execute(status->adoptInTransaction(id));
    }
    private JsonObject adoptInTransaction(String id){
        var r=require(id);if(payload(r).has("batchId"))throw new BusinessException(409,"请到画面抽卡中选择候选的采用区间");if(r.isAdopted())return summary(r);if(!r.getState().equals("SUCCEEDED")||r.getFileRef()==null)throw new BusinessException(409,"候选尚未生成完成");
        var state=workspace.load();var project=project(state,r.getProjectId());workspace.requireExecutable(project,r.getNodeId());if(!fingerprint(project,r.getNodeId()).equals(r.getInputFingerprint()))throw new BusinessException(409,"制作输入或节点已变化，候选已过期，请重新生成。");
        var asset=new JsonObject();asset.addProperty("id","asset_"+UUID.randomUUID());asset.addProperty("name","ComfyUI 生成候选.mp4");asset.addProperty("type","video/mp4");asset.addProperty("size",r.getByteSize());asset.addProperty("source","ComfyUI 本机生成（候选采纳）");asset.addProperty("fileRef",r.getFileRef());asset.addProperty("projectId",r.getProjectId());asset.addProperty("createdAt",Instant.now().toString());
        var payload=new JsonObject();payload.add("asset",asset);workspace.execute(new WorkspaceCommand("ADD_ASSET",payload,state.get("version").getAsLong()));if(mapper.adopt(id)!=1)throw new BusinessException(409,"候选已被处理，请刷新。");return summary(require(id));
    }

    private boolean registerBatchCandidate(ComfyRunRecord run, JsonObject payload, MediaRecord file, long duration) {
        var state = workspace.load();
        var project = project(state, run.getProjectId());
        var needs = project.getAsJsonObject("visualWorkbench");
        var need = visualItem(needs, "needs", payload.get("needId").getAsString());
        var asset = new JsonObject();
        asset.addProperty("id", "asset_" + file.getId());
        asset.addProperty("name", "本机候选 · seed " + payload.get("seed").getAsString() + ".mp4");
        asset.addProperty("type", "video/mp4");
        asset.addProperty("size", file.getByteSize());
        asset.addProperty("source", "本机 ComfyUI 任务 " + run.getId());
        asset.addProperty("fileRef", "/api/v1/files/" + file.getId());
        asset.addProperty("sha256", file.getSha256());
        asset.addProperty("projectId", run.getProjectId());
        asset.addProperty("createdAt", Instant.now().toString());
        var add = new JsonObject();
        add.add("asset", asset);
        state = workspace.execute(new WorkspaceCommand("ADD_ASSET", add, state.get("version").getAsLong()));
        // 生成过程中换了镜头归属时保留原件，避免旧镜头候选塞进新分镜。
        if (!payload.get("needOwner").equals(need.get("productionNodeId"))
                || (payload.has("needScope") && !Objects.equals(payload.getAsJsonObject("needScope").get("shotId"), need.get("shotId")))) return false;
        var candidate = new JsonObject();
        candidate.addProperty("projectId", run.getProjectId());
        candidate.addProperty("id", "candidate_" + file.getId());
        candidate.add("batchId", payload.get("batchId"));
        candidate.add("assetId", asset.get("id"));
        candidate.add("seed", new JsonPrimitive(payload.get("seed").getAsString()));
        candidate.addProperty("durationMs", duration);
        candidate.addProperty("costCents", 0);
        candidate.addProperty("note", "来自本机任务 " + run.getId() + " · " + run.getTemplateId());
        workspace.execute(new WorkspaceCommand("IMPORT_VISUAL_CANDIDATE", candidate, state.get("version").getAsLong()));
        return true;
    }

    private static void requireBatchScope(JsonObject project, JsonObject payload) {
        var w = project.getAsJsonObject("visualWorkbench");
        var need = visualItem(w, "needs", payload.get("needId").getAsString());
        if (!payload.get("needOwner").equals(need.get("productionNodeId"))) throw new BusinessException(409, "画面需求已变更归属");
        if (payload.has("needScope")) {
            var scope = payload.getAsJsonObject("needScope");
            for (String key : List.of("shotId", "desiredStartMs", "desiredEndMs")) {
                if (!Objects.equals(scope.get(key), need.get(key))) throw new BusinessException(409, "画面需求区间已更新");
            }
        }
    }

    private static JsonObject visualItem(JsonObject w, String list, String id) {
        if (w != null) for (var raw : w.getAsJsonArray(list)) {
            var item = raw.getAsJsonObject();
            if (new JsonPrimitive(id).equals(item.get("id"))) return item;
        }
        throw new BusinessException(404, "找不到此作品的画面需求或批次");
    }

    private static JsonObject payload(ComfyRunRecord run) { return JsonParser.parseString(run.getPayload()).getAsJsonObject(); }

    private static String validate(JsonObject workflow,JsonObject info){
        for(var entry:workflow.entrySet()){
            var node=entry.getValue().getAsJsonObject();String type=node.get("class_type").getAsString();if(!info.has(type))return "缺少工作流节点："+type;
            var spec=info.getAsJsonObject(type);if(!spec.has("input"))continue;var fields=spec.getAsJsonObject("input");var inputs=node.getAsJsonObject("inputs");
            for(String section:List.of("required","optional"))if(fields.has(section))for(var prop:fields.getAsJsonObject(section).entrySet()){
                if(!inputs.has(prop.getKey())||!inputs.get(prop.getKey()).isJsonPrimitive()||!prop.getValue().isJsonArray())continue;var args=prop.getValue().getAsJsonArray();if(args.isEmpty()||!args.get(0).isJsonArray())continue;
                boolean found=false;for(var option:args.get(0).getAsJsonArray())if(option.equals(inputs.get(prop.getKey()))){found=true;break;}if(!found)return "节点参数或模型不可用："+type+" / "+prop.getKey();
            }
        }return "";
    }
    private JsonObject summary(ComfyRunRecord r){var o=new JsonObject();o.addProperty("id",r.getId());o.addProperty("projectId",r.getProjectId());o.addProperty("nodeId",r.getNodeId());o.addProperty("templateId",r.getTemplateId());o.addProperty("state",r.getState());o.addProperty("promptId",r.getPromptId());o.addProperty("createdAt",r.getCreatedAt());o.addProperty("message",r.getMessage());o.addProperty("fileRef",r.getFileRef());o.addProperty("sha256",r.getSha256());o.addProperty("size",r.getByteSize());o.addProperty("adopted",r.isAdopted());var p=payload(r);if(p.has("batchId")){o.add("batchId",p.get("batchId"));o.add("needId",p.get("needId"));o.add("seed",p.get("seed"));}return o;}
    private ComfyRunRecord require(String id){if(id==null||!id.matches("comfy_[a-zA-Z0-9_-]{8,90}"))throw bad("任务 ID 无效");var r=mapper.find(id);if(r==null)throw new BusinessException(404,"任务不存在");return r;}
    private static JsonObject project(JsonObject state,String id){for(var e:state.getAsJsonArray("projects"))if(id.equals(e.getAsJsonObject().get("id").getAsString()))return e.getAsJsonObject();throw new BusinessException(404,"作品不存在");}
    private static String fingerprint(JsonObject project,String nodeId){
        var snapshot=new JsonObject();for(String key:List.of("id","title","brief","template","platforms"))snapshot.add(key,project.get(key));var nodes=project.getAsJsonObject("nodes");for(String key:List.of("N24","N25","N26",nodeId))snapshot.add(key,nodes.get(key));if("N29".equals(nodeId))snapshot.add("N27",nodes.get("N27"));snapshot.add("G03",project.getAsJsonObject("approvals").get("G03"));
        try{return HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(snapshot.toString().getBytes(StandardCharsets.UTF_8)));}catch(Exception e){throw new IllegalStateException(e);}
    }
    private static String text(JsonObject data,String key,int max){try{String s=data.get(key).getAsString().trim();if(s.isEmpty()||s.length()>max)throw bad("请求字段无效："+key);return s;}catch(NullPointerException|IllegalStateException e){throw bad("缺少请求字段："+key);}}
    private static BusinessException bad(String message){return new BusinessException(400,message);}
}
