package cn.creator.workbench.service;

import cn.creator.workbench.api.WorkspaceCommand;
import cn.creator.workbench.persistence.*;
import com.google.gson.*;
import org.springframework.stereotype.Service;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.transaction.support.TransactionTemplate;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.web.multipart.MultipartFile;
import java.io.*;
import java.nio.file.*;
import java.time.Instant;
import java.security.MessageDigest;
import java.util.*;
import java.util.concurrent.atomic.AtomicBoolean;

/** 生成意图持久化、异步投递、原任务恢复与候选回收；不执行自动采用。 */
@Service
public class VisualGenerationService {
    private final VisualJobMapper jobs;
    private final WorkspaceService workspace;
    private final MediaExecutorClient executor;
    private final MediaService media;
    private final MediaQualityService quality;
    private final TransactionTemplate transaction;
    private final AtomicBoolean dispatching=new AtomicBoolean();
    private final Object[] jobLocks=new Object[64];
    public VisualGenerationService(VisualJobMapper jobs,WorkspaceService workspace,MediaExecutorClient executor,
                                   MediaService media,MediaQualityService quality,PlatformTransactionManager manager) {
        this.jobs=jobs;
        this.workspace=workspace;
        this.executor=executor;
        this.media=media;
        this.quality=quality;
        transaction=new TransactionTemplate(manager);
        Arrays.setAll(jobLocks,i->new Object());
    }
    private Object jobLock(String id){return jobLocks[(id.hashCode()&0x7fffffff)%jobLocks.length];}
    public JsonObject detail(String id){return summary(require(id));}
    public JsonObject readiness(){return executor.readiness();}
    public JsonArray list(String projectId){find(workspace.load(),"projects",projectId);var result=new JsonArray();for(var job:jobs.list(projectId).stream().limit(200).toList())result.add(summary(job));return result;}

    public synchronized JsonArray create(JsonObject request){
        return transaction.execute(status->createInTransaction(request));
    }
    private JsonArray createInTransaction(JsonObject request){
        String id=text(request,"id"),projectId=text(request,"projectId"),batchId=text(request,"batchId");if(!id.matches("draw_[A-Za-z0-9_-]{8,70}"))throw bad("抽取编号无效");
        int count=(int)number(request,"count",8);if(count<1)throw bad("每次生成1至8条候选");long ceiling=number(request,"maxCostCents",100000000);Long seed=request.has("seedStart")?number(request,"seedStart",2147483639):null;
        boolean authorized = new JsonPrimitive(true).equals(request.get("authorizeProviderCall"));
        var signature=new JsonObject();signature.addProperty("projectId",projectId);signature.addProperty("batchId",batchId);signature.addProperty("count",count);signature.addProperty("maxCostCents",ceiling);if(seed!=null)signature.addProperty("seedStart",seed);
        if (authorized) signature.addProperty("authorizeProviderCall", true);
        var first=jobs.find(id+"_0");if(first!=null){if(!JsonParser.parseString(first.getPayload()).getAsJsonObject().get("request").equals(signature))throw new BusinessException(409,"抽取编号已用于其他请求");var existing=new JsonArray();for(int i=0;i<count;i++){var saved=jobs.find(id+"_"+i);if(saved==null)throw new BusinessException(409,"抽取记录不完整，请核对任务");existing.add(summary(saved));}return existing;}
        if(jobs.list(projectId).size()+count>4000)throw bad("作品生成任务已达上限，请先归档核对历史");
        // 网络健康检查在获取工作区事务锁前执行，避免等待远端时阻塞整个工作区。
        var ready=executor.readiness();if(!ready.get("online").getAsBoolean())throw new BusinessException(503,ready.get("message").getAsString());
        var state=workspace.load();if(number(request,"expectedVersion",Long.MAX_VALUE)!=state.get("version").getAsLong())throw new BusinessException(409,"工作区已变化，请刷新后重试");var project=find(state,"projects",projectId);var w=project.getAsJsonObject("visualWorkbench");if(w==null)throw bad("请先建立制作需求与候选批次");var batch=find(w,"batches",batchId);var need=find(w,"needs",batch.get("needId").getAsString());String owner=text(need,"productionNodeId");if(!Set.of("N27","N29").contains(owner))throw bad("请先将需求归类到视频制作任务");workspace.requireExecutable(project,owner);
        ProductionScript.checkBatch(project,need,batch);
        if (batch.getAsJsonObject("parameters").has("localComfyTemplateId")) throw bad("本机模板批次请使用本机镜头抽卡");
        String kind = text(batch, "mediaKind");
        boolean apiBatch = MediaApiProfiles.isApiBatch(batch);
        boolean cloudBatch = MediaApiProfiles.isCloudBatch(batch);
        if (!apiBatch && ready.has("profiles")) throw bad("当前执行端需要在新批次中选择已登记的模型");
        var profile = apiBatch ? MediaApiProfiles.require(ready, batch) : ready;
        if (MediaApiProfiles.isLtxBatch(batch) && !MediaApiProfiles.LTX_PROTOCOL.equals(text(profile, "protocol"))) {
            throw bad("自托管批次必须绑定 LTX 官方管线档案");
        }
        if (MediaApiProfiles.isCloudBatch(batch) && MediaApiProfiles.LTX_PROTOCOL.equals(text(profile, "protocol"))) {
            throw bad("云端批次不能绑定自托管 LTX 档案；请重建批次");
        }
        if (apiBatch && !authorized) {
            throw bad(cloudBatch ? "请确认提示词和首帧参考将发送至云端并可能计费"
                    : "请确认将使用已登记的本机/自托管 LTX 运行端");
        }
        if (!ready.has("mediaKinds") || !ready.getAsJsonArray("mediaKinds").contains(new JsonPrimitive(kind))) {
            throw bad("执行端不支持此素材类型");
        }
        if (seed != null && !new JsonPrimitive(true).equals(profile.get("supportsSeed"))) throw bad("此执行端不支持指定 seed");
        var batchReferences = batch.has("references") ? batch.getAsJsonArray("references") : new JsonArray();
        var audioReference = batch.has("audioReference") && batch.get("audioReference").isJsonObject()
                ? batch.getAsJsonObject("audioReference").deepCopy() : null;
        var validationReferences = batchReferences.deepCopy();
        if (audioReference != null) validationReferences.add(audioReference);
        long apiReferenceLimit = apiBatch ? MediaApiProfiles.validate(profile, batch, validationReferences, count, ceiling) : 0;
        long reserved=0;for(var item:w.getAsJsonArray("candidates")){var c=item.getAsJsonObject();if(batch.get("id").equals(c.get("batchId")))reserved+=c.get("costCents").getAsLong();}for(var job:jobs.list(projectId))if(job.getBatchId().equals(batchId)&&!job.getState().equals("SUCCEEDED")&&!(Set.of("FAILED","CANCELLED").contains(job.getState())&&job.getSubmittedAt()==null))reserved+=JsonParser.parseString(job.getPayload()).getAsJsonObject().get("maxCostCents").getAsLong();if(reserved+ceiling*count>batch.get("budgetCents").getAsLong())throw bad("已登记费用与待执行预留超过批次预算");
        var references = new JsonArray();
        for (var raw : batchReferences) {
            var ref = raw.getAsJsonObject();
            var candidate = find(w, "candidates", text(ref, "candidateId"));
            if ("REJECTED".equals(text(candidate, "status"))) throw bad("参考候选已淘汰，请重新建立批次");
            var file = media.find(fileId(text(ref, "fileRef")));
            if (apiBatch && (!Set.of("image/png", "image/jpeg").contains(file.getMediaType())
                    || file.getByteSize() > apiReferenceLimit)) throw bad("首帧参考须为模型大小限制内的 PNG 或 JPEG");
            media.verify(file);
            if (!file.getSha256().equals(text(ref, "sha256"))) throw bad("参考原件校验值不匹配");
            references.add(ref.deepCopy());
        }
        if (audioReference != null) {
            if (!apiBatch || !MediaApiProfiles.LTX_PROTOCOL.equals(text(profile, "protocol"))) {
                throw bad("只有登记为 LTX 自托管模式的批次可以使用音频驱动");
            }
            var file = media.find(fileId(text(audioReference, "fileRef")));
            if (!Set.of("audio/wav", "audio/x-wav", "audio/mpeg", "audio/flac").contains(file.getMediaType())
                    || file.getByteSize() > 50L * 1024 * 1024) {
                throw bad("音频驱动参考须为不超过 50MB 的 WAV/MP3/FLAC 音轨");
            }
            media.verify(file);
            if (!file.getSha256().equals(text(audioReference, "sha256"))) throw bad("音频参考原件校验值不匹配");
            references.add(audioReference);
        }
        if (apiBatch) {
            media.requireDatabaseStorage();
            quality.requireVideoProbe();
        }
        var created=new JsonArray();for(int i=0;i<count;i++){var payload=new JsonObject();payload.addProperty("protocol","creator-media-v1");payload.addProperty("id",id+"_"+i);payload.addProperty("projectId",projectId);payload.addProperty("productionNodeId",owner);payload.add("need",need.deepCopy());payload.add("batch",batch.deepCopy());payload.addProperty("mediaKind",kind);payload.addProperty("prompt",text(batch,"prompt"));payload.add("parameters",batch.get("parameters").deepCopy());payload.add("references",references.deepCopy());payload.addProperty("maxCostCents",ceiling);if(seed!=null)payload.addProperty("seed",seed+i);payload.add("request",signature.deepCopy());
            if (apiBatch) {
                payload.addProperty("authorizeProviderCall", true);
                payload.addProperty("apiReferenceLimit", apiReferenceLimit);
            }
            var job=new VisualJobRecord();job.setId(id+"_"+i);job.setProjectId(projectId);job.setBatchId(batchId);job.setNeedId(text(need,"id"));job.setPayload(payload.toString());job.setState("QUEUED");job.setCreatedAt(now());job.setUpdatedAt(now());jobs.insert(job);created.add(summary(job));}
        return created;
    }

    public synchronized JsonObject control(String id,JsonObject request){
        synchronized(jobLock(id)){
        String action=text(request,"action");
        for(int attempt=0;attempt<4;attempt++){
            var job=require(id);String next;
            if(action.equals("CANCEL")){
                if(Set.of("SUCCEEDED","FAILED","CANCELLED","CANCEL_REQUESTED").contains(job.getState()))return summary(job);
                if (!"QUEUED".equals(job.getState()) && MediaApiProfiles.isCloudJob(payload(job))) {
                    throw new BusinessException(409, "云端 API 无法撤销已提交的生成任务，可继续查询原任务");
                }
                next=job.getState().equals("QUEUED")?"CANCELLED":"CANCEL_REQUESTED";
            }else if(action.equals("RECOVER")){
                if(!Set.of("UNKNOWN","COLLECTION_FAILED","SUBMITTING").contains(job.getState()))throw bad("当前任务不需要恢复");
                next="SUBMITTED";
            }else throw bad("支持 CANCEL 或 RECOVER；继续抽取请创建新任务");
            // 后台线程可能刚刚改变状态；重新读取并重试，不能静默丢失取消请求。
            if(change(job,next,null))return summary(require(id));
        }
        throw new BusinessException(409,"任务状态正在变化，请刷新后重试");
        }
    }

    @Scheduled(fixedDelay=2500)
    public void dispatch(){if(!executor.configured()||!dispatching.compareAndSet(false,true))return;try{for(var job:jobs.pending())process(job);}finally{dispatching.set(false);}}
    void process(VisualJobRecord job){
        boolean apiJob = false;
        boolean ltxJob = false;
        boolean sent = false;
        try{
            var payload = payload(job);
            apiJob = MediaApiProfiles.isApiJob(payload);
            ltxJob = MediaApiProfiles.isLtxJob(payload);
            if(job.getState().equals("QUEUED")){
                // 正式执行前再次检查项目状态、制作依赖与 G03，后台不会跨过人工拍板。
                var project=find(workspace.load(),"projects",job.getProjectId());
                workspace.requireExecutable(project,payload.get("productionNodeId").getAsString());
                if(payload.has("need")&&payload.has("batch")){
                    var workbench=project.getAsJsonObject("visualWorkbench");
                    ProductionScript.checkBatch(project,find(workbench,"needs",job.getNeedId()),payload.getAsJsonObject("batch"));
                }
                var references=payload.getAsJsonArray("references");
                if (apiJob) {
                    int limit = payload.remove("apiReferenceLimit").getAsInt();
                    int index = 0;
                    for (var raw : references) {
                        var ref = raw.getAsJsonObject();
                        if (ltxJob) {
                            // LTX 使用 Worker 的二进制 input 协议，避免把 50MB 音频塞进 8MB JSON。
                            int referenceLimit = "AUDIO".equals(text(ref, "role")) ? 50 * 1024 * 1024 : limit;
                            String inputId = ltxInputId(ref, index++);
                            executor.uploadInput(job.getId(), inputId, referenceBytes(ref, referenceLimit));
                            ref.remove("fileRef");
                            ref.addProperty("inputId", inputId);
                        } else {
                            ref.addProperty("dataBase64", Base64.getEncoder().encodeToString(referenceBytes(ref, limit)));
                            ref.remove("fileRef");
                        }
                    }
                    var options = payload.getAsJsonObject("parameters");
                    options.addProperty("durationSeconds", options.get("durationSeconds").getAsInt());
                }
                if(jobs.state(job.getId(),"QUEUED","SUBMITTING",null,now())!=1)return;job.setState("SUBMITTING");
                if(stopBeforeSubmit(job))return;
                if (!apiJob) for(var raw:references){
                    if(stopBeforeSubmit(job))return;
                    var ref=raw.getAsJsonObject();byte[] bytes=referenceBytes(ref,50*1024*1024);String inputId=text(ref,"candidateId");executor.uploadInput(job.getId(),inputId,bytes);ref.remove("fileRef");ref.addProperty("inputId",inputId);
                }
                synchronized(jobLock(job.getId())){
                    // 与取消操作串行：取消先到时绝不发送生成请求；提交已开始则随后同步远端取消。
                    if(stopBeforeSubmit(job))return;
                    payload.remove("request");
                    sent = true;
                    var accepted = executor.submit(payload);
                    requireResultId(job, accepted);
                    if (apiJob && (new JsonPrimitive("FAILED").equals(accepted.get("state"))
                            || new JsonPrimitive("UNKNOWN").equals(accepted.get("state")))) {
                        change(job, text(accepted, "state"), remoteMessage(accepted, "云端受理需核对"));
                    } else {
                        change(job,"SUBMITTED",null);
                    }
                }
                return;
            }
            if(job.getState().equals("COLLECTION_FAILED")){change(job,"COLLECTION_FAILED",job.getError());return;} // 人工恢复文件回收，不重新生成。
            if(job.getState().equals("CANCEL_REQUESTED"))try{executor.cancel(job.getId());}catch(BusinessException unsupported){change(job,"CANCEL_REQUESTED","执行端尚未确认取消，继续查询原任务");}
            var remote=executor.status(job.getId());requireResultId(job, remote);String state=text(remote,"state");
            if(state.equals("SUCCEEDED")){collect(job,remote);return;}
            if (state.equals("FAILED") || state.equals("CANCELLED") || (apiJob && state.equals("UNKNOWN"))) {
                String fallback = state.equals("UNKNOWN") ? "云端受理情况未知，请查询原任务" : "执行端生成失败，请核对原任务";
                String message = state.equals("CANCELLED") ? null : apiJob ? remoteMessage(remote, fallback) : fallback;
                change(job, state, message);
                return;
            }
            if (!Set.of("QUEUED","RUNNING").contains(state)) throw bad("执行端状态无效");
            if (!job.getState().equals("CANCEL_REQUESTED")) {
                change(job,state.equals("RUNNING")?"RUNNING":"SUBMITTED",
                        apiJob && remote.has("message") ? remoteMessage(remote, null) : null);
            }
        } catch (Exception failure) {
            boolean submitting = job.getState().equals("SUBMITTING");
            boolean rejected = apiJob && sent && failure instanceof BusinessException error && error.getStatus() == 422;
            if (rejected || job.getState().equals("QUEUED")) {
                change(job, "FAILED", failureMessage(failure));
            } else if (submitting || apiJob && failure instanceof BusinessException error && error.getStatus() == 404) {
                change(job, "UNKNOWN", "提交结果未知，请查询原任务，系统不会自动重发生成请求");
            } else {
                change(job, job.getState(), failureMessage(failure));
            }
        }
    }
    private static String ltxInputId(JsonObject ref, int index) {
        for (String key : List.of("candidateId", "assetId")) {
            var value = ref.get(key);
            if (value != null && value.isJsonPrimitive() && value.getAsJsonPrimitive().isString()
                    && value.getAsString().matches("[A-Za-z0-9_-]{1,100}")) return value.getAsString();
        }
        return "ref_" + index;
    }

    private byte[] referenceBytes(JsonObject ref, int limit) throws IOException {
        var file = media.find(fileId(text(ref, "fileRef")));
        if (file.getByteSize() > limit || !file.getSha256().equals(text(ref, "sha256"))) {
            throw bad("参考原件过大或校验值不匹配");
        }
        media.verify(file);
        try (var input = media.resource(file).getInputStream()) {
            byte[] bytes = input.readNBytes(limit + 1);
            if (bytes.length > limit) throw bad("参考素材过大");
            return bytes;
        }
    }

    private static void requireResultId(VisualJobRecord job, JsonObject remote) {
        if (!job.getId().equals(text(remote, "id"))) throw new BusinessException(503, "执行端任务编号不匹配");
    }

    private static String remoteMessage(JsonObject remote, String fallback) {
        var message = remote.get("message");
        String reason = message != null && message.isJsonPrimitive() && message.getAsJsonPrimitive().isString()
                ? message.getAsString() : fallback;
        var externalId = remote.get("externalId");
        if (reason != null && externalId != null && externalId.isJsonPrimitive()
                && externalId.getAsString().matches("[A-Za-z0-9_-]{1,128}")) {
            return reason + " · 供应商任务 " + externalId.getAsString();
        }
        return reason;
    }

    private static String failureMessage(Exception failure) {
        return failure instanceof BusinessException ? failure.getMessage() : "执行端处理失败，请查询原任务";
    }
    private boolean stopBeforeSubmit(VisualJobRecord job){
        var fresh=require(job.getId());
        if(fresh.getState().equals("CANCEL_REQUESTED")){
            // 尚未提交生成请求，可确认本机任务已取消；已上传的参考文件由执行端处理。
            if(change(fresh,"CANCELLED",null))job.setState("CANCELLED");
            return true;
        }
        return !fresh.getState().equals("SUBMITTING");
    }
    private void collect(VisualJobRecord job,JsonObject remote){
        try {
            var outputs = remote.getAsJsonArray("outputs");
            if (outputs == null || outputs.size() != 1) throw bad("每个生成任务必须返回一个原件");
            var output = outputs.get(0).getAsJsonObject();
            var payload = payload(job);
            boolean apiJob = MediaApiProfiles.isApiJob(payload);
            if (apiJob) media.requireDatabaseStorage();
            String type = text(output, "mediaType");
            boolean image = payload.get("mediaKind").getAsString().equals("IMAGE");
            if (!(image ? Set.of("image/png","image/jpeg","image/webp") : Set.of("video/mp4","video/webm")).contains(type)) {
                throw bad("执行端输出类型不匹配");
            }
            boolean verifyLocally = apiJob && type.equals("video/mp4")
                    && new JsonPrimitive("WORKBENCH").equals(output.get("verification"));
            long ceiling = payload.get("maxCostCents").getAsLong();
            boolean reserved = apiJob && remote.has("costCents") && remote.get("costCents").isJsonNull();
            long reported = number(remote, reserved ? "estimatedCostCents" : "costCents", 100000000);
            if (reported > ceiling || (reserved && reported == 0)) throw bad("执行端报告的费用预留异常，请人工核对");
            long cost = reserved ? ceiling : reported;

            String outputId = text(output, "id");
            byte[] bytes = apiJob ? executor.apiOutput(job.getId(), outputId) : executor.output(job.getId(), outputId);
            String checksum = HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(bytes));
            if (!verifyLocally && !checksum.equals(text(output, "sha256"))) throw bad("执行端输出校验失败");
            long duration = image ? 0 : verifyLocally ? quality.videoDurationMs(bytes) : number(output, "durationMs", 86400000);
            var file = new GeneratedFile(text(output, "fileName"), type, bytes);
            synchronized (jobLock(job.getId())) {
                transaction.executeWithoutResult(status -> {
                    var fresh = require(job.getId());
                    if (Set.of("SUCCEEDED", "CANCELLED").contains(fresh.getState())) return;
                    saveCandidate(fresh, payload, file, checksum, duration, cost, reserved);
                    if (!change(fresh, "SUCCEEDED", null)) throw new BusinessException(409, "任务状态已变化，请恢复原任务");
                });
            }
        } catch (Exception failure) {
            synchronized (jobLock(job.getId())) {
                var fresh = require(job.getId());
                if (!Set.of("SUCCEEDED", "CANCELLED").contains(fresh.getState())) {
                    String reason = failure instanceof BusinessException
                            ? failure.getMessage() : "文件回收失败，可恢复原任务；不会再次生成";
                    change(fresh,"COLLECTION_FAILED",MediaApiProfiles.isApiJob(payload(job)) ? remoteMessage(remote, reason) : reason);
                }
            }
        }
    }

    private void saveCandidate(VisualJobRecord job, JsonObject payload, GeneratedFile source, String checksum,
                               long duration, long cost, boolean reserved) {
        var state = workspace.load();
        var project = find(state, "projects", job.getProjectId());
        var candidates = project.getAsJsonObject("visualWorkbench").getAsJsonArray("candidates");
        String candidateId = "generated_" + job.getId();
        if (candidates.asList().stream().anyMatch(item -> new JsonPrimitive(candidateId).equals(item.getAsJsonObject().get("id")))) return;

        MediaRecord file;
        try {
            file = media.save(source);
        } catch (IOException e) {
            throw new BusinessException(503, "生成原件保存失败，可恢复原任务回收");
        }
        var asset = new JsonObject();
        asset.addProperty("id", "asset_" + job.getId());
        asset.addProperty("name", file.getOriginalName());
        asset.addProperty("type", file.getMediaType());
        asset.addProperty("size", file.getByteSize());
        asset.addProperty("projectId", job.getProjectId());
        asset.addProperty("fileRef", "/api/v1/files/" + file.getId());
        asset.addProperty("sha256", checksum);
        asset.addProperty("source", "远程生成任务 " + job.getId());
        asset.addProperty("createdAt", now());
        var add = new JsonObject();
        add.add("asset", asset);
        state = workspace.execute(new WorkspaceCommand("ADD_ASSET", add, state.get("version").getAsLong()));

        var candidate = new JsonObject();
        candidate.addProperty("projectId", job.getProjectId());
        candidate.addProperty("id", candidateId);
        candidate.addProperty("batchId", job.getBatchId());
        candidate.addProperty("assetId", asset.get("id").getAsString());
        candidate.addProperty("costCents", cost);
        if (reserved) candidate.addProperty("costBasis", "RESERVED");
        candidate.addProperty("note", "来自生成任务 " + job.getId());
        candidate.addProperty("seed", payload.has("seed") ? payload.get("seed").getAsString() : "");
        if (!file.getMediaType().startsWith("image/")) candidate.addProperty("durationMs", duration);
        workspace.execute(new WorkspaceCommand("IMPORT_VISUAL_CANDIDATE", candidate, state.get("version").getAsLong()));
    }
    private static JsonObject payload(VisualJobRecord job) {
        return JsonParser.parseString(job.getPayload()).getAsJsonObject();
    }
    private boolean change(VisualJobRecord job,String state,String error){if(error!=null&&error.length()>500)error=error.substring(0,500);if(jobs.state(job.getId(),job.getState(),state,error,now())==1){job.setState(state);job.setError(error);return true;}return false;}
    private VisualJobRecord require(String id){if(!id.matches("draw_[A-Za-z0-9_-]{8,85}"))throw bad("任务编号无效");var job=jobs.find(id);if(job==null)throw new BusinessException(404,"生成任务不存在");return job;}
    private static JsonObject summary(VisualJobRecord job){var d=new JsonObject();d.addProperty("id",job.getId());d.addProperty("projectId",job.getProjectId());d.addProperty("needId",job.getNeedId());d.addProperty("batchId",job.getBatchId());d.addProperty("state",job.getState());d.addProperty("createdAt",job.getCreatedAt());if(job.getError()!=null)d.addProperty("error",job.getError());var p=payload(job);d.addProperty("maxCostCents",p.get("maxCostCents").getAsLong());if(p.has("seed"))d.add("seed",p.get("seed"));if (MediaApiProfiles.isCloudJob(p)) d.addProperty("supportsCancel", "QUEUED".equals(job.getState()));else if (MediaApiProfiles.isLtxBatch(p.getAsJsonObject("batch"))) d.addProperty("supportsCancel", Set.of("QUEUED","SUBMITTED","RUNNING").contains(job.getState()));return d;}
    private static JsonObject find(JsonObject parent,String key,String id){for(var raw:parent.getAsJsonArray(key)){var x=raw.getAsJsonObject();if(id.equals(x.get("id").getAsString()))return x;}throw bad("对应的"+key+"记录不存在");}
    private static String text(JsonObject p,String key){var v=p.get(key);if(v==null||!v.isJsonPrimitive()||!v.getAsJsonPrimitive().isString()||v.getAsString().isBlank()||v.getAsString().length()>10000)throw bad(key+"无效");return v.getAsString();}
    private static long number(JsonObject p,String key,long max){try{var v=p.get(key);if(v==null||!v.isJsonPrimitive()||!v.getAsJsonPrimitive().isNumber())throw bad(key+"须为整数");long n=v.getAsBigDecimal().longValueExact();if(n<0||n>max)throw bad(key+"超出范围");return n;}catch(ArithmeticException e){throw bad(key+"须为整数");}}
    private static String fileId(String ref){if(!ref.matches("/api/v1/files/[A-Za-z0-9_-]+"))throw bad("参考原件引用无效");return ref.substring(ref.lastIndexOf('/')+1);}
    private static String now(){return Instant.now().toString();}
    private static BusinessException bad(String message){return new BusinessException(400,message);}
    private record GeneratedFile(String name,String type,byte[] bytes) implements MultipartFile {
        public String getName(){return "file";}public String getOriginalFilename(){return name;}public String getContentType(){return type;}public boolean isEmpty(){return bytes.length==0;}public long getSize(){return bytes.length;}public byte[] getBytes(){return bytes;}public InputStream getInputStream(){return new ByteArrayInputStream(bytes);}public void transferTo(File file)throws IOException{Files.write(file.toPath(),bytes);}
    }
}
