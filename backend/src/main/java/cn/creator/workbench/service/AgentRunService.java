package cn.creator.workbench.service;

import cn.creator.workbench.api.WorkspaceCommand;
import cn.creator.workbench.persistence.*;
import com.google.gson.*;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Service;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.time.Instant;
import java.util.*;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicBoolean;

/** 业务快照、命令 outbox、采纳事务与模型继承规则。Agent 无权直接修改业务状态。 */
@Service
public class AgentRunService {
    private static final int MAX_INPUT_BYTES=400_000;
    private static final Logger LOG=LoggerFactory.getLogger(AgentRunService.class);
    private volatile long lastAutomationErrorAt=0L;
    private final WorkspaceService workspace;
    private final AgentRunMapper mapper;
    private final AgentRuntimeClient runtime;
    private final MediaQualityService quality;
    private final TransactionTemplate transaction;
    private final Gson gson=new Gson();
    private final AtomicBoolean dispatching=new AtomicBoolean();
    private final AtomicBoolean automating=new AtomicBoolean();
    private final ExecutorService automationExecutor=Executors.newSingleThreadExecutor(r->{var thread=new Thread(r,"expert-automation");thread.setDaemon(true);return thread;});
    // 同一运行的投递和控制操作必须串行；固定分段锁避免逐运行永久占用内存。
    private final Object[] runLocks=new Object[64];
    public AgentRunService(WorkspaceService workspace,AgentRunMapper mapper,AgentRuntimeClient runtime,PlatformTransactionManager manager,MediaQualityService quality){this.workspace=workspace;this.mapper=mapper;this.runtime=runtime;this.transaction=new TransactionTemplate(manager);this.quality=quality;Arrays.setAll(runLocks,i->new Object());}
    private Object runLock(String id){return runLocks[(id.hashCode()&0x7fffffff)%runLocks.length];}

    public JsonObject readiness(){
        var data=new JsonObject();data.addProperty("online",false);data.addProperty("liveModelsEnabled",false);
        try{var health=runtime.get("/health").getAsJsonObject();health.entrySet().forEach(e->data.add(e.getKey(),e.getValue()));data.addProperty("online",true);data.add("profiles",runtime.get("/profiles"));}
        catch(BusinessException e){data.addProperty("message",e.getMessage());}
        return data;
    }

    public JsonObject create(JsonObject request){
        String assetId = request.has("mediaAssetId") ? text(request, "mediaAssetId", 100) : "";
        String id = text(request, "id", 100);
        if (!id.matches("run_[a-zA-Z0-9_-]{8,90}")) throw bad("运行 ID 无效");
        if (ExpertAutomationConfig.isAutoId(id)) throw bad("自动调度运行 ID 为保留前缀，不能由客户端创建");
        JsonObject evidence = null;
        var requestedFrames=frameSelection(request,assetId);
        var frames=new JsonArray();
        if (!assetId.isEmpty() && mapper.find(id) == null) {
            String projectId = text(request, "projectId", 90);
            String nodeId = text(request, "nodeId", 5);
            String mode = text(request, "mode", 10);
            if (!Set.of("FIXTURE", "LIVE").contains(mode)) throw bad("运行模式无效");
            var state = workspace.load();
            var project = find(state.getAsJsonArray("projects"), projectId);
            if (project == null || find(workspace.catalog().getAsJsonArray("nodes"), nodeId) == null) throw bad("作品或节点不存在");
            workspace.requireExecutable(project, nodeId);
            evidence = "N28".equals(nodeId)?quality.inspect(state,projectId,assetId,true):quality.inspect(state, projectId, assetId);
            for(var raw:requestedFrames){
                var frame=raw.getAsJsonObject();
                frames.add(quality.frame(state,projectId,frame.get("assetId").getAsString(),frame.get("atMs").getAsInt()));
            }
        }
        var snapshot = evidence;
        JsonObject liveReady = null;
        if ("LIVE".equals(stringValue(request, "mode", "")) && mapper.find(id) == null) liveReady = readiness();
        JsonObject readySnapshot = liveReady;
        // 事务需在同步锁内提交，否则相同 ID 的请求可能在提交前读取不到记录。
        synchronized (this) { return transaction.execute(status->createInTransaction(request, assetId, snapshot,requestedFrames,frames,false,readySnapshot)); }
    }
    private JsonObject createInTransaction(JsonObject request, String assetId, JsonObject evidence, JsonArray requestedFrames,JsonArray frames){
        return createInTransaction(request,assetId,evidence,requestedFrames,frames,false,null);
    }
    private JsonObject createInTransaction(JsonObject request, String assetId, JsonObject evidence, JsonArray requestedFrames,JsonArray frames,boolean automation,JsonObject liveReady){
        String id=automation?null:text(request,"id",100),projectId=text(request,"projectId",90),nodeId=text(request,"nodeId",5),mode=text(request,"mode",10);
        if(!automation&&!id.matches("run_[a-zA-Z0-9_-]{8,90}"))throw bad("运行 ID 无效");
        if(!automation&&ExpertAutomationConfig.isAutoId(id))throw bad("自动调度运行 ID 为保留前缀，不能由客户端创建");
        if(!Set.of("FIXTURE","LIVE").contains(mode))throw bad("运行模式无效");
        var consultationRoles=consultationRoles(request);
        if(!automation){
            var existing=mapper.find(id);
            if(existing!=null){var saved=JsonParser.parseString(existing.getPayload()).getAsJsonObject();var previous=saved.has("consultationRoles")?saved.getAsJsonArray("consultationRoles"):new JsonArray();if(!existing.getProjectId().equals(projectId)||!existing.getNodeId().equals(nodeId)||!saved.get("mode").getAsString().equals(mode)||!previous.equals(consultationRoles)||!mediaAssetId(saved).equals(assetId)||!frameDescriptors(saved,false).equals(requestedFrames))throw new BusinessException(409,"运行 ID 已用于不同请求");return summary(existing);}
        }
        if(mode.equals("LIVE")){
            var ready=liveReady!=null?liveReady:readiness();if(!ready.get("online").getAsBoolean()||!ready.get("liveModelsEnabled").getAsBoolean())throw new BusinessException(409,"真实模型调用已关闭，本轮只允许测试模型验收。");
        }
        var state=workspace.load();var project=find(state.getAsJsonArray("projects"),projectId);var node=find(workspace.catalog().getAsJsonArray("nodes"),nodeId);
        if(project==null||node==null)throw bad("作品或节点不存在");
        // 工作流 NODE 步骤可以覆盖主责角色与模型；限制在引擎内校验，不能借换角色绕过 N17 或媒体质检。
        String effectiveRole=workspace.workflowEffectiveRole(project,node);
        for(var item:consultationRoles){String role=item.getAsString();if(role.equals(effectiveRole)||find(workspace.catalog().getAsJsonArray("agents"),role)==null)throw bad("会诊角色无效或与主责角色重复");}
        workspace.requireExecutable(project,nodeId);
        var input=input(state,project,node);
        addMediaEvidence(state, projectId, nodeId, input, evidence);
        if(input.toString().getBytes(StandardCharsets.UTF_8).length>MAX_INPUT_BYTES)throw new BusinessException(413,"节点输入过大，请缩减依赖产物或材料后再运行。");
        if(automation){
            String fingerprint=sha(input);
            id=ExpertAutomationPlanner.autoId(projectId,nodeId,mode,fingerprint);
            var existing=mapper.find(id);
            if(existing!=null){
                var saved=JsonParser.parseString(existing.getPayload()).getAsJsonObject();
                var previous=saved.has("consultationRoles")?saved.getAsJsonArray("consultationRoles"):new JsonArray();
                if(!existing.getProjectId().equals(projectId)||!existing.getNodeId().equals(nodeId)||!saved.get("mode").getAsString().equals(mode)||!previous.equals(consultationRoles)||!fingerprint.equals(existing.getInputFingerprint()))throw new BusinessException(409,"自动运行 ID 已用于不同请求");
                return summary(existing);
            }
        }
        var effectiveNode=node.deepCopy();
        if(!effectiveRole.equals(node.get("agentRole").getAsString()))effectiveNode.addProperty("agentRole",effectiveRole);
        var payload=new JsonObject();payload.addProperty("id",id);payload.addProperty("projectId",projectId);payload.addProperty("mode",mode);
        payload.add("consultationRoles",consultationRoles);
        if(consultationRoles.size()>=2)payload.addProperty("consultationComparison",true);
        payload.add("node",effectiveNode);payload.add("input",input);payload.addProperty("inputFingerprint",sha(input));
        payload.addProperty("executionMode",planOnly(node)?"PLAN_ONLY":"GENERATE_TEXT");
        var workflowModel=workspace.workflowWorkerModel(state,project,node);
        var models=new JsonObject();models.add("worker",workflowModel!=null?workflowModel:resolveModel(state,project,effectiveRole,nodeId));
        models.add("supervisor",resolveModel(state,project,"PRODUCER",null));models.add("reviewer",resolveModel(state,project,"QUALITY",null));
        // 每位会诊专家按其角色继承绑定，固定独立快照；节点专属覆盖仅用于主责节点。
        for(var item:consultationRoles){String consultant=item.getAsString();models.add("consultant_"+consultant,resolveModel(state,project,consultant,null));}
        payload.add("models",models);
        if(!frames.isEmpty()){
            var worker=models.getAsJsonObject("worker");
            if(!worker.has("capabilities")||!worker.getAsJsonArray("capabilities").contains(new JsonPrimitive("VISION_UNDERSTANDING")))
                throw bad("请为画面专家绑定同时支持文字推理与视觉理解的已授权模型");
            payload.add("reviewFrames",frames);
            input.add("reviewFrameSources",frameDescriptors(payload,true));
            payload.addProperty("inputFingerprint",sha(input));
        }
        if(mode.equals("LIVE")){
            // 白名单是操作者对供应商工具能力、数据边界与费用的明确授权，不冒充系统验证。
            var authorized=new HashSet<>(Arrays.asList(System.getenv().getOrDefault("CREATOR_APPROVED_AGENT_MODELS","").split(",")));
            for(var entry:models.entrySet()){
                var model=entry.getValue().getAsJsonObject();
                if(!model.has("id")||!authorized.contains(model.get("id").getAsString()))throw new BusinessException(409,"主管、主责专家、会诊专家和评审模型都必须配置，并由服务器白名单明确授权。");
                if(!Set.of("CHAT_COMPLETIONS_COMPATIBLE","RESPONSES").contains(model.get("protocol").getAsString()))throw new BusinessException(409,"所选协议尚无 Agent 调用适配器。");
                ModelParameterPolicy.validateLiveAgent(model.get("parameters"),model.get("protocol").getAsString());
            }
        }
        var limits=JsonParser.parseString("{\"maxModelCalls\":30,\"maxSeconds\":180,\"maxReworks\":1}").getAsJsonObject();
        // 会诊串行增加多轮模型调用，同时放宽运行时间，避免在预算未耗尽时被旧时限截断。
        if(!consultationRoles.isEmpty()){limits.addProperty("maxModelCalls",60);limits.addProperty("maxSeconds",300);}
        payload.add("limits",limits);
        var record=new AgentRunRecord();record.setId(id);record.setProjectId(projectId);record.setNodeId(nodeId);record.setPayload(payload.toString());record.setInputFingerprint(sha(input));record.setState("PENDING_SUBMISSION");record.setCreatedAt(Instant.now().toString());record.setDispatchAttempts(0);mapper.insert(record);
        return summary(record);
    }

    /** 事务提交后再投递。超时重投相同 run ID，由运行服务持久幂等，不新建计费任务。 */
    @Scheduled(fixedDelayString="${workbench.agent.dispatch-ms:2000}")
    public void dispatch(){
        // 调度器本身是单线程；这里再防止测试或手工调用重叠。HTTP 调用不再持有 create/decide 的锁。
        if(!dispatching.compareAndSet(false,true))return;
        try{
            for(var listed:mapper.pending()){
                synchronized(runLock(listed.getId())) {
                // 列表快照可能已过期，必须在锁内重新读取当前状态。
                var record=mapper.find(listed.getId());
                if(record==null)continue;
                try{
                    if(record.getState().equals("PENDING_SUBMISSION")){
                        if(ExpertAutomationConfig.isAutoId(record.getId())){
                            String decision=autoDispatchGuard(record);
                            if("EXPIRE".equals(decision)){mapper.state(record.getId(),"CANCELLED");continue;}
                            if(!"OK".equals(decision))continue;
                        }
                        // 发送之前持久记录尝试：服务端受理后本进程崩溃，取消也不能误判为从未投递。
                        String at=Instant.now().toString();
                        if(mapper.bumpDispatch(record.getId(),"投递结果尚未确认",at)==0)mapper.insertDispatch(record.getId(),"投递结果尚未确认",at);
                        runtime.post("/runs",JsonParser.parseString(record.getPayload()).getAsJsonObject());mapper.state(record.getId(),"SUBMITTED");mapper.clearDispatch(record.getId(),Instant.now().toString());
                    }
                    else if(record.getState().equals("CANCEL_PENDING_SYNC")){
                        runtime.post("/runs/"+record.getId()+"/cancel",new JsonObject());mapper.state(record.getId(),"CANCELLED");mapper.clearDispatch(record.getId(),Instant.now().toString());
                    }
                    else if(Set.of("ACCEPT_PENDING_SYNC","REJECT_PENDING_SYNC").contains(record.getState())){
                        var command=new JsonObject();command.addProperty("decision",record.getState().startsWith("ACCEPT")?"ACCEPT":"REJECT");
                        runtime.post("/runs/"+record.getId()+"/decision",command);mapper.state(record.getId(),record.getState().startsWith("ACCEPT")?"ADOPTED":"REJECTED");mapper.clearDispatch(record.getId(),Instant.now().toString());
                    }
                }catch(BusinessException failure){
                    // 记录最后一次真实原因；永久错误停止重投，避免每 2 秒重复撞同一面墙。
                    String message=failure.getMessage()==null?"投递失败":failure.getMessage();if(message.length()>500)message=message.substring(0,500);
                    String at=Instant.now().toString();
                    if(record.getState().equals("PENDING_SUBMISSION"))mapper.noteDispatchFailure(record.getId(),message,at);
                    else if(mapper.bumpDispatch(record.getId(),message,at)==0)mapper.insertDispatch(record.getId(),message,at);
                    if(permanent(failure.getStatus())){
                        String next=switch(record.getState()){
                            case "PENDING_SUBMISSION"->"SUBMISSION_FAILED";
                            case "ACCEPT_PENDING_SYNC"->"ADOPTED_SYNC_FAILED";
                            case "REJECT_PENDING_SYNC"->"REJECTED_SYNC_FAILED";
                            case "CANCEL_PENDING_SYNC"->"CANCEL_SYNC_FAILED";
                            default->null;
                        };
                        if(next!=null)mapper.state(record.getId(),next);
                    }
                }
                }
            }
        }finally{dispatching.set(false);}
    }
    private static boolean permanent(int status){return Set.of(400,401,403,404,409,413,422).contains(status);}

    @Scheduled(fixedDelayString="${workbench.automation.poll-ms:2000}",initialDelayString="${workbench.automation.initial-delay-ms:0}")
    public void automationPump(){
        if(workspace==null||mapper==null)return;
        if(!automating.compareAndSet(false,true))return;
        try{automationExecutor.submit(()->{try{automationTick();}catch(Throwable error){logAutomationFailure(error);}finally{automating.set(false);}});}
        catch(RuntimeException e){logAutomationFailure(e);automating.set(false);}
    }

    private void logAutomationFailure(Throwable error){
        long now=System.currentTimeMillis();
        if(now-lastAutomationErrorAt<60_000)return;
        lastAutomationErrorAt=now;
        String name=error==null?"unknown":error.getClass().getSimpleName();
        if(name.isEmpty())name=error.getClass().getName();
        LOG.warn("专家自动调度扫描异常：{}",name);
    }

    void automationTick(){
        if(workspace==null||mapper==null)return;
        if(mapper.smartAutomationMarkers()==0)return;
        var state=workspace.load();
        var catalog=workspace.catalog();
        JsonObject liveReady=null;
        for(var rawProject:state.getAsJsonArray("projects")){
            if(rawProject==null||!rawProject.isJsonObject())continue;
            var project=rawProject.getAsJsonObject();
            var config=ExpertAutomationConfig.read(project);
            if(!config.smart()||config.paused)continue;
            if(boolValue(project,"sample",false)||!activeProject(project))continue;
            String projectId=stringValue(project,"id","");
            if(projectId.isEmpty())continue;
            var runs=mapper.byProject(projectId);if(runs==null)runs=List.of();
            int used=Math.max(mapper.countAutoRuns(projectId),countAuto(runs));
            if(used>=config.maxRuns)continue;
            var runtimeCache=new HashMap<String,JsonObject>();
            int active=countActiveRuns(runs,runtimeCache,true);
            if(active>=2)continue;
            if("LIVE".equals(config.runMode)){
                if(!liveSwitchOn())continue;
                if(liveReady==null)liveReady=readiness();
                if(!boolValue(liveReady,"online",false)||!boolValue(liveReady,"liveModelsEnabled",false))continue;
            }
            for(var rawDefinition:catalog.getAsJsonArray("nodes")){
                if(active>=2||used>=config.maxRuns)break;
                if(rawDefinition==null||!rawDefinition.isJsonObject())continue;
                var definition=rawDefinition.getAsJsonObject();
                String nodeId=stringValue(definition,"id","");
                if(nodeId.isEmpty()||ExpertAutomationPlanner.hasConflictingRun(runs,nodeId,config.runMode))continue;
                var nodeState=nodeState(project,nodeId);
                if(!freshNode(nodeState))continue;
                String role;
                JsonArray consultationRoles;
                try{
                    role=workspace.workflowEffectiveRole(project,definition);
                    consultationRoles=ExpertAutomationPlanner.consultants(catalog,definition,role);
                    workspace.requireExecutable(project,nodeId);
                }catch(BusinessException e){continue;}
                if("LIVE".equals(config.runMode)&&liveNodeUnavailableReason(state,project,definition,role,consultationRoles)!=null)continue;
                if(launchAutoRun(projectId,nodeId,config.runMode,consultationRoles,liveReady,runtimeCache)){
                    active++;used++;
                }
            }
        }
    }

    private boolean launchAutoRun(String projectId,String nodeId,String mode,JsonArray consultationRoles,JsonObject liveReady,Map<String,JsonObject> runtimeCache){
        synchronized(this){
            try{
                Boolean created=transaction.execute(status->{
                    var state=workspace.load();
                    var project=find(state.getAsJsonArray("projects"),projectId);
                    if(project==null)return false;
                    var config=ExpertAutomationConfig.read(project);
                    if(!config.smart()||config.paused||!config.runMode.equals(mode))return false;
                    if(boolValue(project,"sample",false)||!activeProject(project))return false;
                    var runs=mapper.byProject(projectId);if(runs==null)runs=List.of();
                    int used=Math.max(mapper.countAutoRuns(projectId),countAuto(runs));
                    if(used>=config.maxRuns)return false;
                    if(countActiveRuns(runs,runtimeCache,false)>=2)return false;
                    if(ExpertAutomationPlanner.hasConflictingRun(runs,nodeId,mode)||!freshNode(nodeState(project,nodeId)))return false;
                    var request=new JsonObject();
                    request.addProperty("projectId",projectId);
                    request.addProperty("nodeId",nodeId);
                    request.addProperty("mode",mode);
                    request.add("consultationRoles",consultationRoles.deepCopy());
                    try{createInTransaction(request,"",null,new JsonArray(),new JsonArray(),true,liveReady);return true;}
                    catch(BusinessException e){return false;}
                });
                return Boolean.TRUE.equals(created);
            }catch(BusinessException e){return false;}
        }
    }

    private String autoDispatchGuard(AgentRunRecord record){
        try{
            var state=workspace.load();
            var project=find(state.getAsJsonArray("projects"),record.getProjectId());
            if(project==null)return "EXPIRE";
            var config=ExpertAutomationConfig.read(project);
            if(!config.smart()||config.paused)return "DEFER";
            if(boolValue(project,"sample",false)||!activeProject(project))return "DEFER";
            var saved=JsonParser.parseString(record.getPayload()).getAsJsonObject();
            String mode=stringValue(saved,"mode","");
            if(!config.runMode.equals(mode))return "EXPIRE";
            if("LIVE".equals(mode)&&(!liveSwitchOn()||liveModelsUnavailableReason(saved.get("models"))!=null))return "DEFER";
            var catalog=workspace.catalog();
            var definition=find(catalog.getAsJsonArray("nodes"),record.getNodeId());
            if(definition==null||nodeState(project,record.getNodeId())==null)return "EXPIRE";
            String role;
            JsonArray roles;
            try{
                role=workspace.workflowEffectiveRole(project,definition);
                roles=ExpertAutomationPlanner.consultants(catalog,definition,role);
            }catch(BusinessException e){return "EXPIRE";}
            var savedRoles=saved.has("consultationRoles")&&saved.get("consultationRoles").isJsonArray()?saved.getAsJsonArray("consultationRoles"):new JsonArray();
            if(!savedRoles.equals(roles))return "EXPIRE";
            if(!saved.has("node")||!saved.get("node").isJsonObject()||!role.equals(stringValue(saved.getAsJsonObject("node"),"agentRole","")))return "EXPIRE";
            workspace.requireExecutable(project,record.getNodeId());
            var input=input(state,project,definition);
            if(input.toString().getBytes(StandardCharsets.UTF_8).length>MAX_INPUT_BYTES)return "EXPIRE";
            if(!sha(input).equals(record.getInputFingerprint()))return "EXPIRE";
            return "OK";
        }catch(BusinessException e){return "EXPIRE";}
        catch(RuntimeException e){return "DEFER";}
    }

    public JsonObject automation(String projectId){
        if(projectId==null||projectId.isBlank()||projectId.length()>90)throw bad("作品 ID 无效");
        var state=workspace.load();
        var project=find(state.getAsJsonArray("projects"),projectId);
        if(project==null)throw new BusinessException(404,"作品不存在");
        var catalog=workspace.catalog();
        var config=ExpertAutomationConfig.read(project);
        var runs=mapper.byProject(projectId);if(runs==null)runs=List.of();
        int used=Math.max(mapper.countAutoRuns(projectId),countAuto(runs));
        var result=new JsonObject();result.addProperty("used",used);
        var items=new JsonArray();result.add("items",items);
        var runtimeCache=new HashMap<String,JsonObject>();
        String globalStatus=null,globalReason=null;
        if(!config.smart()){globalStatus="MANUAL";globalReason=config.malformed?"自动调度配置无效或不完整，已按手动处理":"未启用智能自动调度";}
        else if(boolValue(project,"sample",false)){globalStatus="BLOCKED";globalReason="示例作品不参与智能自动调度";}
        else if(config.paused){globalStatus="PAUSED";globalReason="自动调度已暂停";}
        else if(!activeProject(project)){globalStatus="PAUSED";globalReason="作品当前不是进行中";}
        String liveGlobalReason=null;
        if(globalStatus==null&&"LIVE".equals(config.runMode))liveGlobalReason=liveGlobalUnavailableReason();
        int activeCount=globalStatus==null?countActiveRuns(runs,runtimeCache,true):0;
        for(var rawDefinition:catalog.getAsJsonArray("nodes")){
            if(rawDefinition==null||!rawDefinition.isJsonObject())continue;
            var definition=rawDefinition.getAsJsonObject();
            String nodeId=stringValue(definition,"id","");
            String role=stringValue(definition,"agentRole","");
            JsonArray consultations=new JsonArray();
            String roleError=null;
            try{
                role=workspace.workflowEffectiveRole(project,definition);
                consultations=ExpertAutomationPlanner.consultants(catalog,definition,role);
            }catch(BusinessException e){roleError=e.getMessage();}
            var item=new JsonObject();
            item.addProperty("nodeId",nodeId);
            item.addProperty("role",role);
            item.add("consultationRoles",consultations);
            if(globalStatus!=null){addAutomationStatus(item,globalStatus,globalReason,null);items.add(item);continue;}
            if(roleError!=null){addAutomationStatus(item,"BLOCKED",roleError,null);items.add(item);continue;}
            var nodeState=nodeState(project,nodeId);
            String nodeStatus=nodeState==null?"":stringValue(nodeState,"status","");
            if("COMPLETED".equals(nodeStatus)||"SKIPPED".equals(nodeStatus)){
                addAutomationStatus(item,"DONE","COMPLETED".equals(nodeStatus)?"节点已完成":"节点已跳过",null);items.add(item);continue;
            }
            AgentRunRecord latestAuto=null,latestAutoAny=null,latestManual=null;
            for(var run:runs){
                if(run==null||!nodeId.equals(run.getNodeId()))continue;
                String runMode=ExpertAutomationPlanner.runMode(run);
                if(ExpertAutomationConfig.isAutoId(run.getId())){
                    if(latestAutoAny==null||compareRunOrder(run,latestAutoAny)>0)latestAutoAny=run;
                    if(config.runMode.equals(runMode)&&(latestAuto==null||compareRunOrder(run,latestAuto)>0))latestAuto=run;
                }else if(run.getDeletedAt()==null&&config.runMode.equals(runMode)){
                    if(latestManual==null||compareRunOrder(run,latestManual)>0)latestManual=run;
                }
            }
            if(latestAuto==null)latestAuto=latestAutoAny;
            if(latestAuto!=null){
                var view=runView(latestAuto,true,state,project,definition,runtimeCache);
                String status=view.status,reason=view.reason;
                if("QUEUED".equals(status)&&"LIVE".equals(config.runMode)){
                    String liveReason=liveGlobalReason!=null?liveGlobalReason:liveNodeUnavailableReason(state,project,definition,role,consultations);
                    if(liveReason!=null){status="BLOCKED";reason=liveReason;}
                }
                addAutomationStatus(item,status,reason,latestAuto.getId());items.add(item);continue;
            }
            if(latestManual!=null){
                var view=runView(latestManual,false,state,project,definition,runtimeCache);
                addAutomationStatus(item,view.status,view.reason,latestManual.getId());items.add(item);continue;
            }
            if(!freshNode(nodeState)){addAutomationStatus(item,"BLOCKED","节点已有草稿、产物或需人工处理",null);items.add(item);continue;}
            try{workspace.requireExecutable(project,nodeId);}catch(BusinessException e){addAutomationStatus(item,"BLOCKED",e.getMessage(),null);items.add(item);continue;}
            if("LIVE".equals(config.runMode)){
                String liveReason=liveGlobalReason!=null?liveGlobalReason:liveNodeUnavailableReason(state,project,definition,role,consultations);
                if(liveReason!=null){addAutomationStatus(item,"BLOCKED",liveReason,null);items.add(item);continue;}
            }
            if(used>=config.maxRuns){addAutomationStatus(item,"BLOCKED","已达到自动运行累计上限",null);items.add(item);continue;}
            if(activeCount>=2){addAutomationStatus(item,"READY","项目并发已满，等待调度空位",null);items.add(item);continue;}
            addAutomationStatus(item,"READY",null,null);items.add(item);
        }
        return result;
    }

    private record RunView(String status,String reason){}

    private static void addAutomationStatus(JsonObject item,String status,String reason,String runId){
        item.addProperty("status",status==null||status.isBlank()?"BLOCKED":status);
        if(runId!=null&&!runId.isBlank())item.addProperty("runId",runId);
        String cleaned=reasonOr(reason,"");
        if(!cleaned.isEmpty())item.addProperty("reason",cleaned);
    }

    private RunView runView(AgentRunRecord run,boolean auto,JsonObject state,JsonObject project,JsonObject definition,Map<String,JsonObject> runtimeCache){
        String st=run.getState()==null?"":run.getState();
        if(run.getDeletedAt()!=null){
            if(Set.of("ACCEPT_PENDING_SYNC","ADOPTED","ADOPTED_SYNC_FAILED").contains(st))return new RunView("DONE","候选已采纳为草稿，请人工核对");
            return new RunView("STALE","自动运行记录已删除，请到协作页核对或手动处理");
        }
        if(auto&&("PENDING_SUBMISSION".equals(st)||"SUBMITTED".equals(st))){
            var config=ExpertAutomationConfig.read(project);
            String savedMode="";
            try{savedMode=stringValue(JsonParser.parseString(run.getPayload()).getAsJsonObject(),"mode","");}catch(RuntimeException ignored){}
            if(!config.runMode.equals(savedMode))return new RunView("STALE","自动运行模式已变化，请到协作页手动处理");
            String fingerprint=currentFingerprint(state,project,definition);
            if(fingerprint==null||!fingerprint.equals(run.getInputFingerprint()))return new RunView("STALE","输入已变化，自动候选已过期，请到协作页手动处理");
        }
        if("PENDING_SUBMISSION".equals(st))return new RunView("QUEUED","");
        if("SUBMISSION_FAILED".equals(st))return new RunView("FAILED",reasonOr(run.getDispatchError(),"投递失败，请到协作页手动处理"));
        if("SUBMITTED".equals(st)){
            var snapshot=runtimeSnapshot(run.getId(),runtimeCache,true);
            if(snapshot==null)return new RunView("RUNNING","运行状态暂不可达，请稍后刷新或到协作页核对");
            String status=stringValue(snapshot,"status","");
            return switch(status){
                case "QUEUED","RUNNING" -> new RunView("RUNNING","");
                case "WAITING_ACCEPTANCE" -> new RunView("WAITING_ACCEPTANCE","");
                case "ACCEPTED" -> new RunView("DONE","候选已采纳为草稿，请人工核对");
                case "CANCELLED" -> new RunView("STALE","运行已取消，请到协作页手动处理");
                case "REJECTED" -> new RunView("FAILED","候选已拒绝，请到协作页手动处理");
                case "REWORK_EXHAUSTED" -> new RunView("FAILED","返工次数已用完，请到协作页手动处理");
                case "FAILED","UNKNOWN" -> new RunView("FAILED",reasonOr(stringValue(snapshot,"error",""),"运行失败或结果未知，请到协作页手动处理"));
                default -> new RunView("RUNNING","运行状态待核对");
            };
        }
        if(Set.of("ACCEPT_PENDING_SYNC","ADOPTED","ADOPTED_SYNC_FAILED").contains(st))return new RunView("DONE","候选已采纳为草稿，请人工核对");
        if(Set.of("REJECT_PENDING_SYNC","REJECTED","REJECTED_SYNC_FAILED").contains(st))return new RunView("FAILED","候选已拒绝，请到协作页手动处理");
        if(Set.of("CANCEL_PENDING_SYNC","CANCELLED","CANCEL_SYNC_FAILED").contains(st))return new RunView("STALE",auto?"自动运行已过期或已取消，请到协作页手动处理":"运行已取消，请到协作页手动处理");
        return new RunView("FAILED","运行状态需在协作页人工核对");
    }

    private String currentFingerprint(JsonObject state,JsonObject project,JsonObject node){
        try{return sha(input(state,project,node));}catch(RuntimeException e){return null;}
    }

    private static String reasonOr(String value,String fallback){
        if(value==null||value.isBlank())return fallback==null?"":fallback;
        String trimmed=value.trim();
        return trimmed.length()>500?trimmed.substring(0,500):trimmed;
    }

    private int countAuto(List<AgentRunRecord> runs){
        int count=0;
        for(var run:runs)if(run!=null&&ExpertAutomationConfig.isAutoId(run.getId()))count++;
        return count;
    }

    private int countActiveRuns(List<AgentRunRecord> runs,Map<String,JsonObject> runtimeCache,boolean allowHttp){
        int count=0;
        for(var run:runs){
            if(run==null||run.getDeletedAt()!=null)continue;
            String st=run.getState();
            if("PENDING_SUBMISSION".equals(st)){count++;continue;}
            if(!"SUBMITTED".equals(st))continue;
            var snapshot=runtimeSnapshot(run.getId(),runtimeCache,allowHttp);
            if(snapshot!=null){
                String remoteStatus=stringValue(snapshot,"status","");
                if(Set.of("WAITING_ACCEPTANCE","ACCEPTED","REJECTED","FAILED","UNKNOWN","REWORK_EXHAUSTED","CANCELLED").contains(remoteStatus))continue;
            }
            count++;
        }
        return count;
    }

    private JsonObject runtimeSnapshot(String runId,Map<String,JsonObject> cache,boolean allowHttp){
        if(cache!=null&&cache.containsKey(runId))return cache.get(runId);
        if(!allowHttp){if(cache!=null)cache.put(runId,null);return null;}
        JsonObject result=null;
        try{
            var value=runtime.get("/runs/"+runId);
            if(value!=null&&value.isJsonObject())result=value.getAsJsonObject();
        }catch(BusinessException ignored){}
        if(cache!=null)cache.put(runId,result);
        return result;
    }

    private static boolean liveSwitchOn(){
        return "true".equalsIgnoreCase(System.getenv().getOrDefault("CREATOR_ENABLE_LIVE_MODELS","false"));
    }

    private String liveGlobalUnavailableReason(){
        if(!liveSwitchOn())return "真实模型调用已关闭：需要 CREATOR_ENABLE_LIVE_MODELS=true";
        var ready=readiness();
        if(!boolValue(ready,"online",false))return "协作运行服务不可用，无法启用 LIVE 自动运行";
        if(!boolValue(ready,"liveModelsEnabled",false))return "真实模型调用已关闭：运行服务未开启 LIVE";
        return null;
    }

    private String liveNodeUnavailableReason(JsonObject state,JsonObject project,JsonObject definition,String role,JsonArray consultationRoles){
        try{
            var workflowModel=workspace.workflowWorkerModel(state,project,definition);
            var models=new JsonObject();
            models.add("worker",workflowModel!=null?workflowModel:resolveModel(state,project,role,stringValue(definition,"id","")));
            models.add("supervisor",resolveModel(state,project,"PRODUCER",null));
            models.add("reviewer",resolveModel(state,project,"QUALITY",null));
            for(var item:consultationRoles)models.add("consultant_"+item.getAsString(),resolveModel(state,project,item.getAsString(),null));
            return liveModelsUnavailableReason(models);
        }catch(BusinessException e){return e.getMessage();}
    }

    private static String liveModelsUnavailableReason(JsonElement modelsValue){
        if(modelsValue==null||!modelsValue.isJsonObject())return "模型配置无效";
        var authorized=new HashSet<>(Arrays.asList(System.getenv().getOrDefault("CREATOR_APPROVED_AGENT_MODELS","").split(",")));
        for(var entry:modelsValue.getAsJsonObject().entrySet()){
            var modelValue=entry.getValue();
            if(modelValue==null||!modelValue.isJsonObject())return "模型配置无效";
            var model=modelValue.getAsJsonObject();
            if(!model.has("id")||!model.get("id").isJsonPrimitive()||!model.get("id").getAsJsonPrimitive().isString()||!authorized.contains(model.get("id").getAsString()))return "模型未获操作者白名单授权："+entry.getKey();
            String protocol=stringValue(model,"protocol","");
            if(!Set.of("CHAT_COMPLETIONS_COMPATIBLE","RESPONSES").contains(protocol))return "所选协议尚无 Agent 调用适配器。";
            try{ModelParameterPolicy.validateLiveAgent(model.get("parameters"),protocol);}catch(BusinessException e){return e.getMessage();}
        }
        return null;
    }

    private static boolean activeProject(JsonObject project){
        if(project==null||!project.has("status"))return true;
        var value=project.get("status");
        return value==null||value.isJsonNull()||(value.isJsonPrimitive()&&value.getAsJsonPrimitive().isString()&&"ACTIVE".equals(value.getAsString()));
    }

    private static JsonObject nodeState(JsonObject project,String nodeId){
        if(project==null||!project.has("nodes")||!project.get("nodes").isJsonObject())return null;
        var nodes=project.getAsJsonObject("nodes");
        var raw=nodes.get(nodeId);
        return raw!=null&&raw.isJsonObject()?raw.getAsJsonObject():null;
    }

    private static boolean freshNode(JsonObject node){
        if(node==null||!node.isJsonObject())return false;
        String status=stringValue(node,"status","");
        if(!status.isEmpty()&&!"NOT_STARTED".equals(status))return false;
        if(!stringValue(node,"draft","").isEmpty())return false;
        if(!stringValue(node,"output","").isEmpty())return false;
        if(node.has("agentDraftReview")&&!node.get("agentDraftReview").isJsonNull())return false;
        return true;
    }

    private static int compareRunOrder(AgentRunRecord a,AgentRunRecord b){
        String ca=a.getCreatedAt()==null?"":a.getCreatedAt(),cb=b.getCreatedAt()==null?"":b.getCreatedAt();
        int compared=ca.compareTo(cb);
        if(compared!=0)return compared;
        return (a.getId()==null?"":a.getId()).compareTo(b.getId()==null?"":b.getId());
    }

    private static String stringValue(JsonObject object,String key,String fallback){
        if(object==null||!object.has(key))return fallback;
        var value=object.get(key);
        return value!=null&&value.isJsonPrimitive()&&value.getAsJsonPrimitive().isString()?value.getAsString():fallback;
    }

    private static boolean boolValue(JsonObject object,String key,boolean fallback){
        if(object==null||!object.has(key))return fallback;
        var value=object.get(key);
        return value!=null&&value.isJsonPrimitive()&&value.getAsJsonPrimitive().isBoolean()?value.getAsBoolean():fallback;
    }

    public JsonArray list(){var list=new JsonArray();mapper.list().forEach(r->list.add(summary(r)));return list;}
    public JsonObject detail(String id){var record=require(id);var result=summary(record);var evidence=mediaEvidence(JsonParser.parseString(record.getPayload()).getAsJsonObject());if(evidence!=null)result.add("mediaEvidence",evidence);try{result.add("runtime",runtime.get("/runs/"+id));result.add("events",runtime.get("/runs/"+id+"/events"));}catch(BusinessException e){result.addProperty("runtimeMessage",e.getMessage());}return result;}

    public synchronized JsonObject decide(String id,JsonObject body){
        return transaction.execute(status->decideInTransaction(id,body));
    }
    private JsonObject decideInTransaction(String id,JsonObject body){
        var record=require(id);String choice=text(body,"decision",10);
        if(record.getDeletedAt()!=null)throw new BusinessException(409,"运行已删除，请先恢复后再处理候选");
        if(!Set.of("ACCEPT","REJECT").contains(choice))throw bad("采纳决定无效");
        if((choice.equals("ACCEPT")&&Set.of("ADOPTED","ACCEPT_PENDING_SYNC").contains(record.getState()))||(choice.equals("REJECT")&&Set.of("REJECTED","REJECT_PENDING_SYNC").contains(record.getState())))return summary(record);
        if(!record.getState().equals("SUBMITTED"))throw new BusinessException(409,"当前不能处理候选");
        var remote=runtime.get("/runs/"+id).getAsJsonObject();if(!remote.get("status").getAsString().equals("WAITING_ACCEPTANCE"))throw new BusinessException(409,"请等待评审通过后再采纳");
        if(choice.equals("ACCEPT")){
            var state=workspace.load();var project=find(state.getAsJsonArray("projects"),record.getProjectId());var node=find(workspace.catalog().getAsJsonArray("nodes"),record.getNodeId());
            if(project==null)throw new BusinessException(409,"作品不存在，候选已过期。");
            var saved=JsonParser.parseString(record.getPayload()).getAsJsonObject();
            var current=input(state,project,node);
            addMediaEvidence(state, record.getProjectId(), record.getNodeId(), current, mediaEvidence(saved));
            if(saved.has("reviewFrames")){
                var sources=frameDescriptors(saved,true);
                for(var raw:sources){var frame=raw.getAsJsonObject();var item=MediaQualityService.projectAsset(state,record.getProjectId(),frame.get("assetId").getAsString());
                    if(!quality.assetFile(item).getSha256().equals(frame.get("sha256").getAsString()))throw new BusinessException(409,"送审参考画面已更换");}
                current.add("reviewFrameSources",sources);
            }
            if(!sha(current).equals(record.getInputFingerprint()))throw new BusinessException(409,"输入或草稿已变化，候选已过期，请按新版本重新运行。");
            workspace.requireExecutable(project,record.getNodeId());
            JsonObject candidate=null;for(var a:remote.getAsJsonArray("artifacts")){var item=a.getAsJsonObject();if(item.get("kind").getAsString().equals("CANDIDATE"))candidate=item.getAsJsonObject("content");}
            if(candidate==null)throw new BusinessException(409,"没有可采纳产物");
            String candidateBody=candidate.get("body").getAsString();
            var pretty=new GsonBuilder().setPrettyPrinting().create();
            // N23 草稿必须直接是 ProductionScript 可解析的顶层制作稿 JSON；旧节点与旧候选仍保留正文加候选信封。
            boolean n23FieldsDraft="N23".equals(record.getNodeId())&&candidate.has("fields")&&candidate.get("fields").isJsonObject();
            String draft=n23FieldsDraft?pretty.toJson(candidate.getAsJsonObject("fields")):candidateBody+"\n\n"+pretty.toJson(candidate);
            var provenance=new JsonObject();provenance.addProperty("runId",record.getId());
            boolean fixture="FIXTURE".equals(JsonParser.parseString(record.getPayload()).getAsJsonObject().get("mode").getAsString());
            provenance.addProperty("fixture",fixture);
            if(n23FieldsDraft){
                // 原正文仍保留在运行历史和溯源；纯字段草稿不再拼接正文，测试保护的比对文本改为该草稿本身。
                provenance.addProperty("candidateBody",candidateBody);
                if(fixture)provenance.addProperty("fixtureBody",draft);
            }else if(fixture){
                provenance.addProperty("fixtureBody",candidateBody);
            }
            if(candidate.has("version")&&candidate.get("version").isJsonPrimitive()&&candidate.getAsJsonPrimitive("version").isNumber())provenance.add("candidateVersion",candidate.get("version"));
            if(candidate.has("sha256")&&candidate.get("sha256").isJsonPrimitive()&&candidate.getAsJsonPrimitive("sha256").isString())provenance.add("candidateHash",candidate.get("sha256"));
            provenance.add("uncertainties",candidate.has("uncertainties")&&candidate.get("uncertainties").isJsonArray()?candidate.getAsJsonArray("uncertainties").deepCopy():new JsonArray());
            workspace.saveAgentDraft(record.getProjectId(),record.getNodeId(),draft,provenance,state.get("version").getAsLong());
        }
        mapper.state(id,choice.equals("ACCEPT")?"ACCEPT_PENDING_SYNC":"REJECT_PENDING_SYNC");
        return summary(require(id));
    }

    public synchronized JsonObject control(String id,JsonObject body){
        synchronized(runLock(id)) {
        var record=require(id);String action=text(body,"action",20);
        switch(action){
            case "CANCEL" -> {
                if(record.getState().equals("CANCEL_PENDING_SYNC"))return summary(record);
                if(!Set.of("PENDING_SUBMISSION","SUBMITTED","SUBMISSION_FAILED").contains(record.getState()))throw new BusinessException(409,"此任务不能取消");
                // 投递曾失败时远端可能已受理。先持久化取消意图，之后只重试取消而不再投递运行。
                if(Set.of("SUBMITTED","SUBMISSION_FAILED").contains(record.getState())||(record.getDispatchAttempts()!=null&&record.getDispatchAttempts()>0)){
                    mapper.state(id,"CANCEL_PENDING_SYNC");
                    try{runtime.post("/runs/"+id+"/cancel",new JsonObject());mapper.state(id,"CANCELLED");mapper.clearDispatch(id,Instant.now().toString());}
                    catch(BusinessException failure){
                        String message=failure.getMessage()==null?"远端取消未确认":failure.getMessage();if(message.length()>500)message=message.substring(0,500);
                        String at=Instant.now().toString();if(mapper.bumpDispatch(id,message,at)==0)mapper.insertDispatch(id,message,at);
                        if(permanent(failure.getStatus()))mapper.state(id,"CANCEL_SYNC_FAILED");
                    }
                }else mapper.state(id,"CANCELLED");
            }
            case "DELETE" -> {if(Set.of("PENDING_SUBMISSION","SUBMISSION_FAILED","CANCEL_PENDING_SYNC","CANCEL_SYNC_FAILED").contains(record.getState()))throw new BusinessException(409,"请先确认取消结果再删除记录");if(record.getState().equals("SUBMITTED")){String status=runtime.get("/runs/"+id).getAsJsonObject().get("status").getAsString();if(Set.of("QUEUED","RUNNING").contains(status))throw new BusinessException(409,"请先取消运行再删除记录");}mapper.visibility(id,Instant.now().toString());}
            case "RESTORE" -> mapper.visibility(id,null);
            case "RETRY" -> {
                String next=switch(record.getState()){
                    case "SUBMISSION_FAILED"->"PENDING_SUBMISSION";
                    case "ADOPTED_SYNC_FAILED"->"ACCEPT_PENDING_SYNC";
                    case "REJECTED_SYNC_FAILED"->"REJECT_PENDING_SYNC";
                    case "CANCEL_SYNC_FAILED"->"CANCEL_PENDING_SYNC";
                    default->throw new BusinessException(409,"当前状态不能重试投递");
                };
                if(record.getState().equals("SUBMISSION_FAILED")&&(record.getDispatchAttempts()==null||record.getDispatchAttempts()==0)){
                    // 兼容旧数据：失败状态表明曾尝试，不能因缺少历史计数而误判未投递。
                    String at=Instant.now().toString();if(mapper.bumpDispatch(id,"投递历史待核对",at)==0)mapper.insertDispatch(id,"投递历史待核对",at);
                }
                mapper.state(id,next);
                // 提交重试不能抹去曾经发出请求的证据；此后取消仍须与远端确认。
                if(record.getState().equals("SUBMISSION_FAILED"))mapper.clearDispatchError(id,Instant.now().toString());
                else mapper.clearDispatch(id,Instant.now().toString());
            }
            default -> throw bad("控制命令无效");
        }
        return summary(require(id));
        }
    }

    private JsonObject summary(AgentRunRecord r){var result=gson.toJsonTree(r).getAsJsonObject();result.remove("payload");var p=JsonParser.parseString(r.getPayload()).getAsJsonObject();result.add("mode",p.get("mode"));result.add("executionMode",p.get("executionMode"));result.add("models",p.get("models"));result.add("limits",p.get("limits"));result.add("consultationRoles",p.has("consultationRoles")?p.get("consultationRoles"):new JsonArray());return result;}
    private static JsonArray consultationRoles(JsonObject request){
        var result=new JsonArray();if(!request.has("consultationRoles"))return result;
        var value=request.get("consultationRoles");if(!value.isJsonArray()||value.getAsJsonArray().size()>6)throw bad("会诊角色须为最多六个角色的数组");
        var seen=new HashSet<String>();for(var item:value.getAsJsonArray()){
            if(!item.isJsonPrimitive()||!item.getAsJsonPrimitive().isString())throw bad("会诊角色必须是角色标识");
            String role=item.getAsString();if(role.isBlank()||!seen.add(role))throw bad("会诊角色不能为空或重复");result.add(role);
        }return result;
    }
    private static JsonArray frameSelection(JsonObject request,String primary) {
        var selected=new JsonArray();
        if(!request.has("frameSelection"))return selected;
        if(primary.isEmpty()||!"N36".equals(text(request,"nodeId",5))||!"LIVE".equals(text(request,"mode",10)))throw bad("实图送审仅用于已选原件的画面专家真实运行");
        var frames=request.get("frameSelection");
        if(!frames.isJsonArray()||frames.getAsJsonArray().isEmpty()||frames.getAsJsonArray().size()>2)throw bad("请选一到两张送审帧");
        for(var raw:frames.getAsJsonArray()){
            if(!raw.isJsonObject())throw bad("送审帧格式无效");
            var frame=raw.getAsJsonObject();String id=text(frame,"assetId",100);
            if(selected.isEmpty()&&!primary.equals(id))throw bad("第一张帧须来自送审原件");
            var n=frame.get("atMs");
            if(n==null||!n.isJsonPrimitive()||!n.getAsJsonPrimitive().isNumber())throw bad("送审时间无效");
            int ms;try{ms=n.getAsBigDecimal().intValueExact();}catch(ArithmeticException e){throw bad("送审时间无效");}
            if(ms<0||ms>86400000)throw bad("送审时间超出范围");
            var pair=new JsonObject();pair.addProperty("assetId",id);pair.addProperty("atMs",ms);selected.add(pair);
        }
        return selected;
    }
    private static JsonArray frameDescriptors(JsonObject saved,boolean hashes){
        var result=new JsonArray();
        if(saved.has("reviewFrames"))for(var raw:saved.getAsJsonArray("reviewFrames")){
            var descriptor=raw.getAsJsonObject().deepCopy();descriptor.remove("jpeg");if(!hashes)descriptor.remove("sha256");result.add(descriptor);
        }
        return result;
    }

    private static String mediaAssetId(JsonObject payload) {
        var evidence = mediaEvidence(payload);
        return evidence == null ? "" : evidence.get("assetId").getAsString();
    }
    private static JsonObject mediaEvidence(JsonObject payload) {
        var input = payload.getAsJsonObject("input");
        return input == null ? null : input.getAsJsonObject("mediaEvidence");
    }
    private void addMediaEvidence(JsonObject state, String projectId,String nodeId, JsonObject input, JsonObject evidence) {
        if (evidence == null) return;
        var asset = MediaQualityService.projectAsset(state, projectId, evidence.get("assetId").getAsString());
        if (!quality.assetFile(asset).getSha256().equals(evidence.get("sha256").getAsString())) {
            throw new BusinessException(409, "送审媒体已更换，请重新测量");
        }
        input.add("mediaEvidence", evidence);
        if("N28".equals(nodeId) && asset.has("expectedScript"))input.add("expectedScript",asset.get("expectedScript"));
        if (MediaReview.NODES.contains(nodeId)) {
            var project=find(state.getAsJsonArray("projects"),projectId);
            var reviews=project.getAsJsonObject("nodes").getAsJsonObject(nodeId).getAsJsonObject("mediaReviews");
            var review=reviews==null?null:reviews.getAsJsonObject(evidence.get("assetId").getAsString());
            if(review!=null && review.getAsJsonObject("report").get("sha256").equals(evidence.get("sha256"))
                    && review.get("context").equals(MediaReview.context(project,find(workspace.catalog().getAsJsonArray("nodes"),nodeId)))){
                var opinion=review.deepCopy();
                var measured=opinion.remove("report").getAsJsonObject();
                if(measured.has("speechSegments"))opinion.add("speechSegments",measured.get("speechSegments"));
                opinion.remove("context");
                input.add("mediaReview",opinion);
            }
        }
    }
    private AgentRunRecord require(String id){if(!id.matches("run_[a-zA-Z0-9_-]{8,90}"))throw bad("运行 ID 无效");var r=mapper.find(id);if(r==null)throw new BusinessException(404,"运行不存在");return r;}
    private JsonObject input(JsonObject state,JsonObject project,JsonObject node){
        var result=new JsonObject();for(String k:List.of("id","title","brief","template","platforms"))result.add(k,project.get(k));result.add("creatorProfile",state.get("profile"));
        var deps=new JsonObject();for(var d:node.getAsJsonArray("dependsOn"))deps.add(d.getAsString(),project.getAsJsonObject("nodes").get(d.getAsString()));for(var dep:deps.entrySet()){var snapshot=dep.getValue().getAsJsonObject().deepCopy();snapshot.remove("mediaReviews");dep.setValue(snapshot);}result.add("dependencies",deps);
        String nodeId = node.get("id").getAsString();
        var currentNode=project.getAsJsonObject("nodes").getAsJsonObject(nodeId).deepCopy();currentNode.remove("mediaReviews");result.add("currentNode",currentNode);result.add("approvals",project.get("approvals"));
        if ("N37".equals(nodeId)) result.add("reviewTimeline",ReviewTimeline.from(project));
        var visuals=VisualCandidateService.inputs(project,nodeId);if(visuals!=null)result.add("visualInputs",visuals);
        if("N27".equals(nodeId)){var castingReference=CastingReference.from(project);if(castingReference!=null)result.add("castingReference",castingReference);}
        if (Set.of("N12", "N24").contains(nodeId) && project.has("referenceVideo")) {
            result.add("referenceVideo", project.get("referenceVideo").deepCopy());
        }
        // 工作流按图提供上游证据、版本、来源、制作要求与角色/模型提示，并随输入一起进入受理/采纳指纹。
        var workflow=workspace.workflowAgentInput(state,project,node);if(workflow!=null)result.add("workflow",workflow);
        return result;
    }
    static JsonObject resolveModel(JsonObject state,JsonObject project,String role,String nodeId){
        var maps=new ArrayList<JsonObject>();if(nodeId!=null)maps.add(object(project.getAsJsonObject("nodeBindings"),nodeId));maps.add(project.getAsJsonObject("bindings"));maps.add(object(state.getAsJsonObject("agentBindings"),role));maps.add(state.getAsJsonObject("globalBindings"));
        for(var map:maps)for(String key:List.of("TEXT_REASONING","$default")){if(map.has(key)){var model=find(state.getAsJsonArray("models"),map.get(key).getAsString());if(model!=null&&model.getAsJsonArray("capabilities").asList().stream().anyMatch(c->c.getAsString().equals("TEXT_REASONING")))return model.deepCopy();}}
        return new JsonObject();
    }
    static boolean planOnly(JsonObject node){var kind=node.get("executorKind");return kind!=null&&!"AGENT".equals(kind.getAsString());}
    private static JsonObject object(JsonObject parent,String key){return parent.has(key)?parent.getAsJsonObject(key):new JsonObject();}
    private static JsonObject find(JsonArray array,String id){for(var item:array){var o=item.getAsJsonObject();if(o.get("id").getAsString().equals(id))return o;}return null;}
    private static String sha(JsonObject value){try{return HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(value.toString().getBytes(StandardCharsets.UTF_8)));}catch(Exception e){throw new IllegalStateException(e);}}
    private static String text(JsonObject o,String key,int max){try{String s=o.get(key).getAsString();if(s.isBlank()||s.length()>max)throw bad("请求字段无效："+key);return s;}catch(NullPointerException|IllegalStateException e){throw bad("缺少请求字段："+key);}}
    private static BusinessException bad(String s){return new BusinessException(400,s);}
}
