package cn.creator.workbench.service;

/*
 * 文件职责：工作区聚合服务。负载整份工作区 JSON、执行命令、推进版本号，并承担全部业务校验
 *           （节点状态机、依赖与拍板门、媒体签收、模型档案与绑定、素材/账目等）。
 * 关键依赖：WorkspaceMapper（workspace_document 单行 JSON 与 media_file）、classpath:catalog.json
 *           （节点目录、拍板门、能力与模板定义）、classpath:initial-state.json（首启示例）、
 *           VisualCandidateService（画面需求与候选）、MediaReview / MediaQualityService（媒体签收）。
 * 被谁调用：ApiController（/commands 唯一写入口、/workspace 读）、MediaQualityController（时间线与测量）、
 *           AgentRunService、ComfyRunService、ReferenceVideoService、VisualGenerationService
 *           （都要通过本服务读写工作区，不直接碰数据库）。
 * 重要边界：
 *   1) 并发：进程内用 ReentrantLock 串行化「读-改-写」，数据库侧用 workspace_document.revision
 *      做 CAS；两者同时存在，任何一方失败都返回 409 而不是重试覆盖。
 *   2) 事务：public 写方法标 @Transactional；锁在事务活跃时延迟到 afterCompletion 才释放，
 *      避免别的线程在提交前读到未提交状态。
 *   3) 校验双份：前端可以做体验校验，但节点完成、跳过、拍板、签收、模型地址与凭据引用
 *      都以本服务为准，直接调接口不能绕过。
 *   4) 安全：credentialRef 只接受环境变量名（正则 [A-Z][A-Z0-9_]*），模型地址禁止携带凭据；
 *      fileRef 只接受本服务生成的文件 id，不接受客户端给出的路径。
 *   5) 编码：catalog/initial 一律 UTF-8 读取；文本产物里的 sha256 用 UTF-8 字节计算。
 */
import cn.creator.workbench.api.WorkspaceCommand;
import cn.creator.workbench.persistence.WorkspaceMapper;
import com.google.gson.*;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.core.io.ClassPathResource;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.transaction.support.TransactionSynchronization;
import org.springframework.transaction.support.TransactionSynchronizationManager;
import java.io.IOException;
import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.time.Instant;
import java.util.*;
import java.util.concurrent.locks.ReentrantLock;
import java.util.function.Consumer;
import java.util.function.Supplier;

// 【读法提示】本类把工作区当成一份可变 JSON 文档：命令进来 → load 快照 → 就地改 → 整体写回。
// 因此每个 case 分支都必须自己完成「参数校验 + 状态机校验 + 副作用」，并在 switch 之后统一提版本。
/** 单人工作区聚合：命令校验、版本控制、人工产物与拍板均在服务端再次检查。 */
@Service
public class WorkspaceService {
    // 【字段职责】mapper 只读写一条 JSON 文档与素材记录；catalog/definitions 是只读的节点目录快照；
    // initial 是首启兜底数据；workspaceLock 负责进程内互斥。
    private final WorkspaceMapper mapper;
    private final VisualCandidateService visualCandidates;
    // 工作流权威引擎：组件目录、DAG 校验、步骤执行与失效传播都在聚合事务内复用同一实例。
    private final WorkflowEngine workflowEngine;
    // 节点目录快照（catalog.json）：节点依赖、拍板门、能力、模板与结构化字段要求都以它为准，
    // 运行期只读，catalog() 返回深拷贝以防调用方改坏共享实例。
    private final JsonObject catalog;
    private final String initial;
    // 以节点 id 为键的目录索引：execute/blocking 需要 O(1) 取节点定义，避免每次线性查找。
    private final Map<String,JsonObject> definitions=new LinkedHashMap<>();
    // 进程内互斥锁：保证同一进程内「读-改-写」不交叉；ReentrantLock 允许 load 内部再次进入。
    private static final Logger LOG=LoggerFactory.getLogger(WorkspaceService.class);
    private final ReentrantLock workspaceLock=new ReentrantLock();
    /**
     * 构造器：加载节点目录与初始状态，并建立节点索引。
     *
     * @param mapper 工作区与素材的 Mapper
     * @param visualCandidates 画面需求/候选处理器，execute 的视觉类命令会转交给它
     * @throws IOException classpath 下 catalog.json 或 initial-state.json 缺失时抛出，
     *                     属于启动期硬失败（配置不全不应带着半套目录启动）
     *                     <p>副作用：只读 classpath 资源，不访问数据库。</p>
     */
    @Autowired
    public WorkspaceService(WorkspaceMapper mapper,VisualCandidateService visualCandidates) throws IOException {
        this(mapper,visualCandidates,null);
    }
    // 隔离测试可注入带固定组件库的 WorkflowEngine；生产构造器仍延迟读取 classpath 资源并保持签名不变。
    WorkspaceService(WorkspaceMapper mapper,VisualCandidateService visualCandidates,WorkflowEngine workflowEngine) throws IOException {
        this.visualCandidates=visualCandidates;
        this.mapper=mapper;
        // 目录是节点/拍板/能力定义的唯一来源，缺失或格式错误会直接让启动失败，避免运行期才发现。
        try(var input=new ClassPathResource("catalog.json").getInputStream()){catalog=JsonParser.parseString(new String(input.readAllBytes(),StandardCharsets.UTF_8)).getAsJsonObject();}
        // 初始状态只在工作区为空时使用一次，之后以数据库里的 JSON 为准。
        try(var input=new ClassPathResource("initial-state.json").getInputStream()){initial=new String(input.readAllBytes(),StandardCharsets.UTF_8);}
        // 建立 id → 节点定义 的索引；LinkedHashMap 保留目录顺序，plan() 依赖该顺序挑选下一个节点。
        catalog.getAsJsonArray("nodes").forEach(n->definitions.put(n.getAsJsonObject().get("id").getAsString(),n.getAsJsonObject()));
        this.workflowEngine=workflowEngine==null?new WorkflowEngine(catalog):workflowEngine;
    }

    // 供 AgentRunService 在同一权威引擎上组装工作流输入、解析节点角色与模型覆盖。
    JsonObject workflowAgentInput(JsonObject state,JsonObject project,JsonObject node){
        return workflowEngine.agentInput(state,project,node);
    }
    String workflowEffectiveRole(JsonObject project,JsonObject node){
        return workflowEngine.effectiveRole(project,node);
    }
    JsonObject workflowWorkerModel(JsonObject state,JsonObject project,JsonObject node){
        return workflowEngine.workerModelOverride(state,project,node);
    }
    // 【为什么延迟释放】若调用方已经开启事务（例如另一个 @Transactional 服务进来），此时解锁会让
    // 其它线程在事务提交前读到未提交的数据，因此把 unlock 交给事务完成回调，由同一线程在提交/回滚后执行。
    // 加锁范围只包住 action：真正的数据库写在 action 内完成，锁不覆盖 HTTP 或文件 IO。
    /** 外层事务也可能持有工作区变更：必须等事务完成后再释放锁。 */
    private <T> T withWorkspaceLock(Supplier<T> action){
        // deferred 标记是否已经把解锁责任交给事务回调，finally 里据此决定是否需要自己解锁，保证不会漏放锁。
        workspaceLock.lock();boolean deferred=false;
        try {
            // 仅当「确实有事务」且「同步机制已激活」时才注册回调；否则回调不会触发，必须走 finally 解锁。
            if(TransactionSynchronizationManager.isActualTransactionActive()&&TransactionSynchronizationManager.isSynchronizationActive()){
                // afterCompletion 在提交或回滚后都会执行，因此事务失败时锁也能释放，不会永久占住工作区。
                TransactionSynchronizationManager.registerSynchronization(new TransactionSynchronization(){
                    @Override public void afterCompletion(int status){workspaceLock.unlock();}
                });
                deferred=true;
            }
            return action.get();
        // 无事务时的正常路径：action 抛异常也在这里解锁（finally 无条件执行）。
        } finally {if(!deferred)workspaceLock.unlock();}
    }
    /**
     * 读取整份工作区（首次访问会用示例数据初始化）。
     *
     * @return 工作区 JSON 快照，含 version 与全部集合
     *         <p>副作用：首次调用会插入初始文档；若触发退役节点或候选结构迁移，
     *         会在同一事务内推进版本号并写回。</p>
     * @throws BusinessException 迁移写回时版本被其它请求改动，返回 409
     */
    @Transactional
    public JsonObject load(){return withWorkspaceLock(this::loadInternal);}
    // 内部实现：先取既有文档，没有就写入初始状态，再执行幂等迁移。
    private JsonObject loadInternal(){
        var record=mapper.findWorkspace("local");
        // 首启：直接把 initial-state.json 原样落库并返回，避免多一次解析造成两份不一致的对象。
        if(record==null){mapper.insertWorkspace("local",initial);return JsonParser.parseString(initial).getAsJsonObject();}
        var state=JsonParser.parseString(record.getPayload()).getAsJsonObject();
        // 两类迁移都是幂等的：N01 归档（archiveRetiredNode）与旧画面绑定迁移（VisualCandidateService.migrate）。
        boolean migrated=archiveRetiredNode(state);migrated=VisualCandidateService.migrate(state)||migrated;
        if(migrated){
            // 迁移改变了内容就必须推进版本号，否则前端拿着旧 expectedVersion 会继续提交过期快照。
            state.addProperty("version",record.getRevision()+1);
            // 迁移写回同样走 CAS：并发下另一个请求已经写过时直接冲突，不能覆盖。
            if(mapper.updateWorkspace("local",state.toString(),record.getRevision())!=1)throw new BusinessException(409,"工作区迁移冲突，请刷新后重试。");
        }
        return state;
    }
    // 【为什么在服务层】WorkspaceStore 的 bootstrap 也要用同一套归档规则，因此做成静态方法复用，
    // 避免「旧 JSON 迁移」和「关系化导入」两处规则不一致。
    // 迁移只改数据、不改节点编号：N02—N50 的 ID 保持稳定，N01 的产物与绑定转存到归档字段。
    /** N01 已退役：保存历史产物与绑定，保留其余节点编号，迁移可重复执行。 */
    static boolean archiveRetiredNode(JsonObject state){
        boolean changed=false;
        // 逐作品处理：归档字段按作品保存，跨作品不会互相影响。
        for(var item:state.getAsJsonArray("projects")){
            var project=item.getAsJsonObject();var nodes=project.getAsJsonObject("nodes");
            // 节点产物归档到 archivedNodes：前端据此展示「已退役节点」的历史内容，但不再参与流程。
            if(nodes.has("N01")){ensureObject(project,"archivedNodes").add("N01",nodes.remove("N01"));changed=true;}
            var bindings=project.getAsJsonObject("nodeBindings");
            // 节点级模型绑定也要一起归档，否则重新启用同名节点时会继承到过期绑定。
            if(bindings.has("N01")){ensureObject(project,"archivedNodeBindings").add("N01",bindings.remove("N01"));changed=true;}
            // 关键一步：把 N01 从所有依赖里摘掉，否则下游节点会永远等一个不存在的上游。
            for(var node:nodes.entrySet())if(node.getValue().getAsJsonObject().getAsJsonObject("dependencies").remove("N01")!=null)changed=true;
        }
        return changed;
    }
    /**
     * 返回节点目录的深拷贝。
     *
     * @return 节点、拍板门、能力、模板定义的副本；调用方修改不会影响服务内部状态
     */
    public JsonObject catalog(){return catalog.deepCopy();}
    /**
     * 校验节点当前是否具备执行/提交产物前提（项目进行中、上游完成、拍板门已过）。
     *
     * @param project 作品 JSON
     * @param nodeId 节点 id，必须在目录中存在
     * @throws BusinessException 409，消息为第一条阻塞原因（直接展示给用户）
     */
    public void requireExecutable(JsonObject project,String nodeId){var reasons=blocking(project,definition(nodeId));if(!reasons.isEmpty())throw new BusinessException(409,reasons.getFirst());}

    @Transactional
    public JsonObject voiceScript(String projectId){return ProductionScript.voiceScript(projectById(projectId));}

    @Transactional
    public JsonArray storyboard(String projectId){return ProductionScript.completed(projectById(projectId),"N24").getAsJsonArray("shots");}

    @Transactional
    public void checkVoiceRequest(JsonObject request){
        String action=ProductionScript.string(request,"action");
        boolean speak="speak".equals(action);
        if(!speak&&!Set.of("dub_start","dub_auto_start").contains(action))return;
        var state=load();
        // 清除客户端伪造的同名字段，确保合成运行端只收到服务端计算的受管待过滤声音配对名单。
        request.remove("blockedVoicePairs");
        if(speak){
            request.add("blockedVoicePairs",CharacterProfileService.blockedVoicePairs(state,""));
            return;
        }
        request.add("blockedVoicePairs",CharacterProfileService.blockedVoicePairs(state,"配音待处理："));
        if(request.has("scope")){
            var scope=request.get("scope");
            if(scope==null||!scope.isJsonPrimitive()||!scope.getAsJsonPrimitive().isString()||!"voiceProject".equals(scope.getAsString())){
                throw bad("配音范围无效");
            }
            if(!"dub_start".equals(action))throw bad("配音项目仅支持手动确认生成");
            String voiceProjectId=required(request,"projectId",90);
            var voiceProject=findVoiceProject(state,voiceProjectId);
            if(voiceProject==null)throw new BusinessException(404,"配音项目不存在");
            checkVoiceProjectRequest(state,voiceProject,request);
            return;
        }
        var project=find(state.getAsJsonArray("projects"),required(request,"projectId",90));
        if(project==null)throw new BusinessException(404,"作品不存在");
        ProductionScript.checkDub(project,request);
        // 正式合成前复核已保存选角与本次请求里绑定角色档案的条目，授权撤销或档案更新后明确拒绝。
        CharacterProfileService.checkVoiceRequest(state,project,request);
    }

    /** 配音项目生成配音前核对台词与选角仍与已保存内容一致，并复核角色档案/受管声音授权。 */
    private void checkVoiceProjectRequest(JsonObject state,JsonObject voiceProject,JsonObject request){
        var savedLines=ProductionScript.parseVoiceScript(ProductionScript.string(voiceProject,"script"));
        var requestedLines=ProductionScript.normalizedVoiceLines(request.get("lines"));
        if(!savedLines.equals(requestedLines)||savedLines.isEmpty()){
            throw new BusinessException(409,"配音项目台词已变化，请先保存配音项目再生成");
        }
        var savedCast=normalizeVoiceProjectCast(voiceProject.get("cast"),false);
        var requestedCast=normalizeVoiceProjectCast(request.get("cast"),true);
        if(!savedCast.equals(requestedCast)){
            throw new BusinessException(409,"配音项目选角已更新，请刷新后重试");
        }
        var context=new JsonObject();
        context.add("voiceCast",savedCast.deepCopy());
        CharacterProfileService.checkVoiceRequest(state,context,request);
    }

    /** 规范化保存/请求中的选角条目，供配音项目对比与授权校验；仅保留已知字段并按说话人排序。 */
    private static JsonArray normalizeVoiceProjectCast(JsonElement value,boolean request){
        if(value==null||value.isJsonNull()){
            if(request)throw bad("选角信息无效");
            return new JsonArray();
        }
        if(!value.isJsonArray()){
            if(request)throw bad("选角信息无效");
            throw new BusinessException(409,"配音项目选角数据异常，请重新保存");
        }
        var rows=new ArrayList<JsonObject>();
        for(var item:value.getAsJsonArray()){
            if(item==null||!item.isJsonObject()){
                if(request)throw bad("选角信息无效");
                throw new BusinessException(409,"配音项目选角数据异常，请重新保存");
            }
            var raw=item.getAsJsonObject();
            var row=new JsonObject();
            for(String key:List.of("speaker","roleId","name","version")){
                var field=raw.get(key);
                if(field==null||!field.isJsonPrimitive()||!field.getAsJsonPrimitive().isString()){
                    if(request)throw bad("选角信息无效");
                    throw new BusinessException(409,"配音项目选角数据异常，请重新保存");
                }
                String text=field.getAsString().strip();
                if(text.isEmpty()){
                    if(request)throw bad("选角信息无效");
                    throw new BusinessException(409,"配音项目选角数据异常，请重新保存");
                }
                row.addProperty(key,text);
            }
            var profileValue=raw.get("profileId");
            boolean hasProfile=profileValue!=null&&!profileValue.isJsonNull();
            String profileId="";
            if(hasProfile){
                if(!profileValue.isJsonPrimitive()||!profileValue.getAsJsonPrimitive().isString()){
                    if(request)throw bad("选角信息无效");
                    throw new BusinessException(409,"配音项目选角数据异常，请重新保存");
                }
                profileId=profileValue.getAsString().strip();
            }
            var revisionValue=raw.get("profileRevision");
            boolean hasRevision=revisionValue!=null&&!revisionValue.isJsonNull();
            if(!profileId.isEmpty()){
                if(!hasRevision){
                    if(request)throw bad("选角信息无效");
                    throw new BusinessException(409,"配音项目选角数据异常，请重新保存");
                }
                long revision;
                try{
                    if(!revisionValue.isJsonPrimitive()||!revisionValue.getAsJsonPrimitive().isNumber())throw new ArithmeticException();
                    revision=revisionValue.getAsBigDecimal().longValueExact();
                }catch(ArithmeticException|NumberFormatException error){
                    if(request)throw bad("选角信息无效");
                    throw new BusinessException(409,"配音项目选角数据异常，请重新保存");
                }
                if(revision<1){
                    if(request)throw bad("选角信息无效");
                    throw new BusinessException(409,"配音项目选角数据异常，请重新保存");
                }
                row.addProperty("profileId",profileId);
                row.addProperty("profileRevision",revision);
            }else if(hasRevision){
                if(request)throw bad("选角信息无效");
                throw new BusinessException(409,"配音项目选角数据异常，请重新保存");
            }
            rows.add(row);
        }
        rows.sort(Comparator.comparing(item->item.get("speaker").getAsString()));
        var result=new JsonArray();
        for(var row:rows)result.add(row);
        return result;
    }

    private static JsonObject findVoiceProject(JsonObject state,String id){
        var value=state.get("voiceProjects");
        if(value==null||value.isJsonNull())return null;
        if(!value.isJsonArray())throw new BusinessException(409,"配音项目数据结构无效，请刷新后重试");
        for(var item:value.getAsJsonArray()){
            if(item==null||!item.isJsonObject())continue;
            var project=item.getAsJsonObject();
            var idValue=project.get("id");
            if(idValue!=null&&idValue.isJsonPrimitive()&&idValue.getAsJsonPrimitive().isString()&&id.equals(idValue.getAsString()))return project;
        }
        return null;
    }

    private JsonObject projectById(String id){
        var project=find(load().getAsJsonArray("projects"),id);
        if(project==null)throw new BusinessException(404,"作品不存在");
        return project;
    }

    /**
     * 校验作品存在。
     *
     * @param projectId 作品 id
     * @throws BusinessException 404 作品不存在
     *                           <p>注意：这里会执行一次 load()，属于只读校验，不推进版本。</p>
     */
    public void requireProject(String projectId) {
        if (find(load().getAsJsonArray("projects"), projectId) == null) throw new BusinessException(404, "作品不存在");
    }

    /**
     * 选择参考视频（写入作品的 referenceVideo 字段）。
     *
     * @param projectId 作品 id
     * @param evidence 参考视频证据对象；传 null 表示清除选择
     * @param expectedVersion 前端读取时的版本号
     * @return 更新后的工作区快照
     * @throws BusinessException 409 版本不符或写回冲突；404 作品不存在
     *                          <p>副作用：写库并把版本号 +1。</p>
     */
    @Transactional
    public JsonObject selectReferenceVideo(String projectId, JsonObject evidence, long expectedVersion) {
        // 整段在锁内完成：读版本 → 比对 → 修改 → CAS 写回，中间不允许别的写请求插入。
        return withWorkspaceLock(() -> {
            var state = loadInternal();
            long version = state.get("version").getAsLong();
            // 先比对版本再改内容：版本不符说明用户看到的快照已过期，直接拒绝，不做自动合并。
            if (version != expectedVersion) throw new BusinessException(409, "工作区已在其他窗口更新，请刷新后重试。");
            var project = find(state.getAsJsonArray("projects"), projectId);
            if (project == null) throw new BusinessException(404, "作品不存在");
            // 内容未变化时直接返回旧快照，避免无意义的版本推进（前端会因此收到同样的 version）。
            if (Objects.equals(project.get("referenceVideo"), evidence)) return state;
            // evidence 为 null 表示取消选择，用 remove 而不是写 null，保持 JSON 里不出现空字段。
            if (evidence == null) project.remove("referenceVideo");
            else project.add("referenceVideo", evidence.deepCopy());
            if (project.has("workflow")) workflowEngine.reconcile(project);
            // 版本号与内容在同一事务里更新，revision 是数据库侧的乐观锁列。
            state.addProperty("version", version + 1);
            // CAS 失败（另一个窗口刚写过）时抛 409，由前端提示刷新。
            if (mapper.updateWorkspace("local", state.toString(), version) != 1) {
                throw new BusinessException(409, "保存冲突，请刷新后重试。");
            }
            return state;
        });
    }

    /**
     * 构建母版审查时间线。
     *
     * @param projectId 作品 id
     * @return 只由「已采用的剪辑交接记录」推导出的时间线，不含未采用草稿
     * @throws BusinessException 404 作品不存在
     */
    public JsonObject reviewTimeline(String projectId){
        // 时间线是派生视图，不落库：每次按当前作品快照重新计算，避免和采用状态不同步。
        var project=find(load().getAsJsonArray("projects"),projectId);
        if(project==null)throw new BusinessException(404,"作品不存在");
        return ReviewTimeline.from(project);
    }

    /**
     * 记录一次媒体技术测量结果（签收证据）。
     *
     * @param projectId 作品 id
     * @param nodeId 节点 id，必须属于 N28/N36/N37 这类接受媒体签收的节点
     * @param report 服务端测量报告，必须含 mediaType、assetId、sha256 等字段
     * @param expectedVersion 前端读取时的版本号
     * @return 本次写入的签收记录（未变化时返回已有记录）
     * @throws BusinessException 409 项目非进行中、版本冲突、原件已更换或类型不符
     *                          <p>副作用：写库（node.mediaReviews）并推进版本号。</p>
     */
    @Transactional
    public JsonObject recordMeasurement(String projectId,String nodeId,JsonObject report,long expectedVersion) {
        // 锁 + 版本比对：测量结果必须写到「用户当时看到的那一版工作区」上。
        return withWorkspaceLock(()->{
            var state=loadInternal();
            long version=state.get("version").getAsLong();
            // 版本不一致时用 MediaReview 的统一冲突文案，前端据此提示刷新。
            if(version!=expectedVersion)throw MediaReview.conflict("工作区已更新，请刷新后重试");
            var project=find(state.getAsJsonArray("projects"),projectId);
            // 只有进行中的作品才允许签收：暂停/废弃的作品不接受新的验收证据。
            if(project==null || !active(project))throw MediaReview.conflict("请先打开进行中的作品");
            // 节点与媒体类型必须匹配（例如 N28 只接受音频），否则视为接口被错误调用。
            MediaReview.requireType(nodeId,report.get("mediaType").getAsString());
            // 素材 id 由客户端给出，后续会核对它是否属于本作品、原件是否被替换。
            String id=report.get("assetId").getAsString();
            // 核对原件 sha256：文件被重新上传或替换后，旧测量结论不能再复用。
            verifyReviewFile(state,projectId,id,report);
            // 节点在节点集合中必然存在（目录固定），这里直接取用。
            var node=project.getAsJsonObject("nodes").getAsJsonObject(nodeId);
            // 首次签收时惰性创建 mediaReviews 容器，避免初始状态里塞入 49 个空对象。
            if(!node.has("mediaReviews"))node.add("mediaReviews",new JsonObject());
            var reviews=node.getAsJsonObject("mediaReviews");
            // 上一次同一原件的记录：用于保留人工结论（如已确认/已驳回）而不是每次重来。
            var previous=reviews.getAsJsonObject(id);
            // 合并服务端测量与人工结论；该函数保证技术字段只能来自服务端报告。
            var record=MediaReview.measurement(previous,report,MediaReview.context(project,definition(nodeId)));
            // 记录没有变化就不写库：避免「重复点击测量」导致版本号狂涨。
            if(record==previous)return record;
            // 写回记录并按原件 id 索引，一个节点可以签收多个候选原件。
            reviews.add(id,record);
            // 新测量意味着依据变化，原来基于旧数据的「完成」状态要作废。
            invalidateMediaSignoff(project,nodeId,id);
            if(project.has("workflow"))workflowEngine.reconcile(project);
            // 与其它写命令一致：内容变更后版本 +1，再走 CAS。
            state.addProperty("version",version+1);
            // CAS 失败说明期间有人写过，放弃本次写入（测量结果可重算，不需要合并）。
            if(mapper.updateWorkspace("local",state.toString(),version)!=1)throw MediaReview.conflict("保存质检证据时发生版本冲突");
            return record;
        });
    }

    // 核对测量报告对应的原件：从作品素材拿 fileRef，再用文件名回查 media_file 的 sha256。
    private void verifyReviewFile(JsonObject state,String projectId,String id,JsonObject report){
        // projectAsset 会同时校验「素材存在」与「属于该作品」，防止跨作品引用。
        var asset=MediaQualityService.projectAsset(state,projectId,id);
        // fileRef 形如 /api/v1/files/{id}，长度上限 150 与服务层的文件 id 规则一致。
        String ref=required(asset,"fileRef",150);
        // 只取路径最后一段作为文件 id，避免把前端传入的路径当数据库键。
        var file=mapper.findFile(ref.substring(ref.lastIndexOf('/')+1));
        // sha256 必须与库中记录完全一致；不一致说明原件已被替换，旧测量作废。
        if(file==null || !new JsonPrimitive(file.getSha256()).equals(report.get("sha256")))throw MediaReview.conflict("原件已更换，请重新测量");
    }

    // 当某个原件的测量更新后，把「基于该原件的完成状态」打回待复核，并向下游传播。
    private void invalidateMediaSignoff(JsonObject project,String key,String assetId){
        var node=project.getAsJsonObject("nodes").getAsJsonObject(key);
        // 仅当节点当前完成状态正是由这个原件支撑时，才需要撤销；否则不必打扰用户。
        if(new JsonPrimitive(assetId).equals(node.get("acceptedMediaAssetId")) && "COMPLETED".equals(node.get("status").getAsString())){
            // NEEDS_REVALIDATION 是「已完成但依据过期」的显式状态，前端据此提示重新签收。
            node.addProperty("status","NEEDS_REVALIDATION");
            // 撤销会连带影响下游已完成的节点（invalidate 负责广度传播）。
            invalidate(project,key);
        }
    }

    // 每次作品级写操作后调用：把签收依据已变化的媒体记录标记为 STALE。
    // 只检查 N28/N36/N37 三个媒体节点，其它节点没有 mediaReviews 结构。
    private void markStaleMedia(JsonObject project){
        for(String key:List.of("N28","N36","N37")){
            // 逐个媒体节点检查其签收记录：context 是一组「制作依据」的快照（脚本文本、模板、配置等）。
            var node=project.getAsJsonObject("nodes").getAsJsonObject(key);
            var reviews=node.getAsJsonObject("mediaReviews");
            // 没有签收记录就跳过，绝大多数节点都是这种情况。
            if(reviews==null)continue;
            // 当前作品重新计算的依据快照，与记录里保存的快照比对。
            var context=MediaReview.context(project,definition(key));
            for(var entry:reviews.entrySet()){
                var record=entry.getValue().getAsJsonObject();
                // 依据不一致 → 测量结论过期，但仍保留数值与人工结论，便于用户对比。
                if(!context.equals(record.get("context"))){
                    record.addProperty("status","STALE");
                    // 同时撤销依赖该原件的完成状态，保证「完成」永远对应当前依据。
                    invalidateMediaSignoff(project,key,entry.getKey());
                }
            }
        }
    }

    // 取当前有效的测量记录：不存在、原件被替换、依据变化都视为「需要重新测量」。
    private JsonObject currentMeasurement(JsonObject state,JsonObject project,String key,String id) {
        var node=project.getAsJsonObject("nodes").getAsJsonObject(key);
        var reviews=node.getAsJsonObject("mediaReviews");
        // 记录以原件 id 为键；没有记录说明用户还没测过这个原件。
        var review=reviews==null?null:reviews.getAsJsonObject(id);
        // 明确报错而不是静默创建一条空记录：签收必须基于服务端真实测量。
        if(review==null)throw MediaReview.conflict("请先选择并测量本次验收的原件");
        // 再次核对原件指纹，避免测量后原件被替换。
        verifyReviewFile(state,project.get("id").getAsString(),id,review.getAsJsonObject("report"));
        // 依据必须与当前一致，否则旧报告不能作为本次签收的证据。
        if(!MediaReview.context(project,definition(key)).equals(review.get("context")))throw MediaReview.conflict("制作依据已变化，请重新测量和复核");
        return review;
    }

    // 处理 SAVE_MEDIA_REVIEW 命令：在已有测量基础上记录人工结论（确认/驳回）。
    private void saveMediaReview(JsonObject state,JsonObject payload){
        // 先定位作品：所有后续校验都以作品为单位。
        var project=project(state,payload);
        // nodeId 上限 5 字符（N02—N50），assetId 上限 100 与服务层文件 id 一致。
        String key=required(payload,"nodeId",5),id=required(payload,"assetId",100);
        // 只允许三个媒体节点，且项目必须进行中，防止对已暂停作品补签。
        if(!MediaReview.NODES.contains(key)||!active(project))throw MediaReview.conflict("当前节点无法签收媒体");
        // 必须已经测量过且依据仍有效，才能在此基础上做人工判断。
        var previous=currentMeasurement(state,project,key,id);
        // 生成新的签收记录（保留服务端测量字段，只更新人工决定）。
        var updated=MediaReview.decision(key,project,previous,payload);
        // N28 的特殊校验：确认配音时必须核对台词是否漏句。
        if(key.equals("N28") && "CONFIRMED".equals(updated.get("status").getAsString())){
            var asset=MediaQualityService.projectAsset(state,project.get("id").getAsString(),id);
            if(asset.has("expectedScript") && !asset.get("expectedScript").getAsString().isBlank()){
                // 把复核后的逐行台词拼起来，与素材保存的完整原稿比较（忽略空白与全半角差异）。
                var checkedText=new StringBuilder();
                for(var line:updated.getAsJsonArray("lines")) checkedText.append(line.getAsJsonObject().get("expected").getAsString());
                // 不一致直接拒绝：漏句属于内容错误，不能用「确认」覆盖。
                if(!MediaReview.normalized(checkedText.toString()).equals(MediaReview.normalized(asset.get("expectedScript").getAsString())))
                    throw MediaReview.conflict("复核台词与此音轨保存的完整原稿不一致，请检查漏句");
            }
        }
        // 参考画面只能引用同作品内的其它图片/视频素材，防止跨作品或自引用造成循环依据。
        String reference=updated.get("referenceAssetId").getAsString();
        if(!reference.isEmpty()){
            var ref=MediaQualityService.projectAsset(state,project.get("id").getAsString(),reference);
            if(id.equals(reference)||!key.equals("N36")||!required(ref,"type",100).matches("(image|video)/.+"))throw MediaReview.conflict("请选择同作品的其他参考画面");
        }
        // 写回节点下的签收记录（按原件 id 索引）。
        var node=project.getAsJsonObject("nodes").getAsJsonObject(key);
        node.getAsJsonObject("mediaReviews").add(id,updated);
        // 人工结论变化同样会让「完成」状态失效，需要重新走签收。
        invalidateMediaSignoff(project,key,id);
    }

    // 【事务边界】写草稿与写来源信息必须在同一次版本检查 + 同一次 UPDATE 中完成，
    // 否则可能出现「草稿落了库但溯源丢失」的记录，人工复核时就无法判断内容来源。
    /** 仅供服务内部采纳专家候选：草稿与来源在同一次版本检查和数据库更新中写入。 */
    @Transactional
    public JsonObject saveAgentDraft(String projectId,String nodeId,String text,JsonObject provenance,long expectedVersion){
        return withWorkspaceLock(()->saveAgentDraftInternal(projectId,nodeId,text,provenance,expectedVersion));
    }
    // 内部实现：复用 load() 拿到快照，因此与其它写命令共享同一把锁与同一套版本语义。
    private JsonObject saveAgentDraftInternal(String projectId,String nodeId,String text,JsonObject provenance,long expectedVersion){
        // 通过公开的 load() 取快照（可重入锁），保证返回的是当前已提交状态。
        var state=load();long version=state.get("version").getAsLong();
        // 版本校验与其它命令一致：客户端必须基于最新快照提交。
        if(expectedVersion!=version)throw new BusinessException(409,"工作区已在其他窗口更新，请刷新后重试。");
        // 构造一个「未完成」的 SAVE_NODE 载荷，交给共用的 saveNode 逻辑落草稿。
        var p=new JsonObject();p.addProperty("projectId",projectId);p.addProperty("nodeId",nodeId);p.addProperty("text",text);p.addProperty("complete",false);
        // 只写草稿不置完成，节点状态机（DRAFT/NOT_STARTED）由 saveNode 负责。
        saveNode(state,p);
        // 溯源信息（runId、模型、fixture 标记等）单独挂在节点上，供人工复核时判断来源。
        var project=project(state,p);
        project.getAsJsonObject("nodes").getAsJsonObject(nodeId).add("agentDraftReview",provenance.deepCopy());
        if(project.has("workflow"))workflowEngine.reconcile(project);
        // 草稿变化也算内容变化，版本号必须 +1。
        state.addProperty("version",version+1);
        // 与所有写命令相同的 CAS 收尾。
        if(mapper.updateWorkspace("local",state.toString(),version)!=1)throw new BusinessException(409,"保存冲突，请刷新后重试。");
        return state;
    }
    /**
     * 更新作品内的外部制作工具绑定/审片回传记录。
     *
     * <p>只允许服务端集成层调用：仍使用同一把工作区锁与 version CAS，客户端可传入读取时的
     * expectedVersion 以拒绝过期写入；传 -1 表示服务端内部读回（例如 Kitsu 评论轮询）。</p>
     */
    @Transactional
    public JsonObject updateProductionTools(String projectId,long expectedVersion,Consumer<JsonObject> mutation){
        return withWorkspaceLock(()->{
            var state=load();long version=state.get("version").getAsLong();
            if(expectedVersion>=0&&expectedVersion!=version)throw new BusinessException(409,"工作区已在其他窗口更新，请刷新后重试。");
            var project=find(state.getAsJsonArray("projects"),projectId);
            if(project==null)throw new BusinessException(404,"作品不存在");
            var tools=ensureObject(project,"productionTools");
            mutation.accept(tools);
            tools.addProperty("updatedAt",now());
            if(project.has("workflow"))workflowEngine.reconcile(project);
            state.addProperty("version",version+1);
            if(mapper.updateWorkspace("local",state.toString(),version)!=1)throw new BusinessException(409,"保存冲突，请刷新后重试。");
            return state;
        });
    }
    /**
     * 执行一条工作区命令（唯一写入口）。
     *
     * @param command 命令类型、参数与前端读取时的版本号
     * @return 执行后的工作区快照（version 已 +1）
     * @throws BusinessException 400 参数或状态不合法；404 作品/节点不存在；
     *                           409 版本冲突或业务前提不满足
     *                           <p>副作用：可能写库、推进版本号；不会直接调用外部模型或媒体服务
     *                           （那些由各自的服务在事务提交后异步投递）。</p>
     */
    @Transactional
    public JsonObject execute(WorkspaceCommand command){return withWorkspaceLock(()->executeInternal(command));}
    // 命令分发器：所有分支共享「锁 → 版本比对 → 改内存 → 提版本 → CAS 写回」的骨架。
    private JsonObject executeInternal(WorkspaceCommand command){
        // 严格相等而不是「大于等于」：客户端必须基于最新快照提交，避免把已撤销的决定再写回来。
        var state=load();long version=state.get("version").getAsLong();if(command.expectedVersion()!=version)throw new BusinessException(409,"工作区已在其他窗口更新，请刷新后重试。");
        var p=command.payload();
        JsonObject touched=null;
        // 画布布局只保存纯布局字段，不参与媒体签收过期或工作流协调等业务副作用。
        boolean layoutOnly="SAVE_CREATIVE_CANVAS".equals(command.type());
        // 手动同步剧本角色只读写视觉角色与选型需求，不触发节点、工作流或媒体签收的其它流程副作用。
        boolean manualCharacterSync="SYNC_SCRIPT_CHARACTERS".equals(command.type());
        // 用字符串 switch 而不是枚举：命令集合随前端演进，未知类型统一落到 default 报 400，便于灰度。
        switch(command.type()){
            // 视觉类命令整组交给 VisualCandidateService，它返回受影响的节点 id，用于做失效传播。
            case "CREATE_VISUAL_NEED", "UPDATE_VISUAL_NEED", "REMOVE_EMPTY_VISUAL_NEED", "CREATE_VISUAL_BATCH", "SAVE_VISUAL_CHARACTER", "IMPORT_PROFILE_CHARACTER", "IMPORT_VISUAL_CANDIDATE", "SET_VISUAL_CANDIDATE_STATUS", "ADOPT_VISUAL_CANDIDATE", "REMOVE_VISUAL_PLACEMENT", "USE_VISUAL_PLAN" -> {
                var project=project(state,p);
                // 返回的是「本次改动到的节点」，而不是全部节点，避免无谓地把所有完成状态打成待复核。
                for(String nodeId:visualCandidates.execute(state,project,command.type(),p,catalog)){
                    var node=project.getAsJsonObject("nodes").getAsJsonObject(nodeId);
                    // 画面输入变化 → 节点的视觉输入修订号 +1，作为后续指纹与失效判断的依据。
                    node.addProperty("visualInputRevision",(node.has("visualInputRevision")?node.get("visualInputRevision").getAsLong():0)+1);
                    // 已完成的节点其画面依据已变，降级为 NEEDS_REVALIDATION。
                    if(node.get("status").getAsString().equals("COMPLETED"))node.addProperty("status","NEEDS_REVALIDATION");
                    // 继续把失效传播到下游节点。
                    invalidate(project,nodeId);
                }
            }
            // 新建作品：生成 49 个节点骨架、默认平台与预算，并置于列表最前。
            case "CREATE_PROJECT" -> touched=createProject(state,p);
            // 新建配音项目：独立于视频作品保存，不写入 projects 也不触发 N28 失效。
            case "CREATE_VOICE_PROJECT" -> createVoiceProject(state,p);
            // 更新配音项目：仅更新出现的字段，台词/选角复用角色档案与授权校验。
            case "UPDATE_VOICE_PROJECT" -> updateVoiceProject(state,p);
            // 保存自建工作流：版本化追加，不改历史与预设。
            case "SAVE_WORKFLOW" -> workflowEngine.saveWorkflow(state,p);
            // 运行工作流专业步骤：仅 INPUT/REVIEW/PROGRAM，固定 NODE 必须回工作台完成。
            case "RUN_WORKFLOW_STEP" -> {var project=project(state,p);workflowEngine.runStep(state,project,p);touched=project;}
            // 更新作品元信息：标题、简介、预算、平台（不含节点与拍板）。
            case "UPDATE_PROJECT" -> updateProject(state,p);
            // 设置配音选角：说话人 ↔ 角色 ↔ 音色版本，可选绑定个人素材库角色档案，变化时让 N28 的完成状态失效。
            case "SET_VOICE_CAST" -> {
                var project=project(state,p);
                var castElement=p.get("cast");
                // 上限 50 条：一部作品的主要角色不会超过这个量级，超出直接拒绝。
                if(castElement==null||!castElement.isJsonArray()||castElement.getAsJsonArray().size()>50)throw bad("选角列表无效");
                // 结构化校验、角色编号/说话人去重、角色档案绑定与受管声音核对统一由角色档案服务完成并返回规范化列表。
                var previous=project.getAsJsonArray("voiceCast");
                var cast=CharacterProfileService.voiceCast(state,castElement.getAsJsonArray(),previous);
                // 只有内容真的变化才写回并失效 N28，避免前端重复提交相同选角推进版本。
                if(previous==null||!previous.equals(cast)){
                    project.add("voiceCast",cast);
                    var node=project.getAsJsonObject("nodes").getAsJsonObject("N28");
                    // 选角变化会改变配音输入，已完成的 N28 需要重新确认。
                    if(node.get("status").getAsString().equals("COMPLETED"))node.addProperty("status","NEEDS_REVALIDATION");
                    invalidate(project,"N28");
                }
            }
            // 保存个人素材库角色档案：新增 revision=0，更新按当前 revision 乐观锁递增，跨作品共享。
            case "SAVE_CHARACTER_PROFILE" -> CharacterProfileService.save(state,p,mapper);
            // 保存项目级专家自动协作设置：严格类型、LIVE 显式确认与服务端门禁，只持久化四项设置，不含确认标记。
            case "SET_EXPERT_AUTOMATION" -> ExpertAutomationSettings.apply(project(state,p),p);
            // 项目状态：ACTIVE/PAUSED/ABANDONED，非 ACTIVE 时多数写命令会被拒绝。
            case "SET_PROJECT_STATUS" -> setProjectStatus(state,p);
            // 保存节点草稿或产物（最核心的节点写路径，含完成校验）。
            case "SAVE_NODE" -> saveNode(state,p);
            // 记录/更新媒体签收结论（人工确认或驳回）。
            case "SAVE_MEDIA_REVIEW" -> saveMediaReview(state,p);
            // 保存作品专属创作画布布局：只写入 project.creativeCanvas，不触碰节点与业务状态。
            case "SAVE_CREATIVE_CANVAS" -> CreativeCanvas.save(project(state,p),p);
            // 手动同步剧本角色：仅接受 projectId，从已保存草稿优先、空则回退正式产物补建选型角色与需求。
            case "SYNC_SCRIPT_CHARACTERS" -> syncScriptCharacters(state,p);
            // 跳过节点：仅允许模板声明为 CONDITIONAL 的节点。
            case "SKIP_NODE" -> skipNode(state,p);
            // 人工拍板：校验拍板门前置条件与内容指纹，写入 approval 记录。
            case "APPROVE_GATE" -> approve(state,p);
            // 保存模型档案：字段白名单、协议白名单、地址与凭据引用校验。
            case "SAVE_MODEL" -> saveModel(state,p);
            // 删除模型：同时清理所有层级里指向它的绑定。
            case "DELETE_MODEL" -> deleteModel(state,p);
            // 设置能力绑定：能力 → 模型的四层作用域（GLOBAL/AGENT/PROJECT/NODE）。
            case "SET_BINDING" -> bind(state,p);
            // 设置默认模型：$default 键的绑定，供未显式指定能力的场景使用。
            case "SET_DEFAULT_MODEL" -> bindDefault(state,p);
            // 任务软删除/恢复：只改 deletedAt，不物理删除，保留历史。
            case "DELETE_TASK", "RESTORE_TASK" -> updateTaskVisibility(state,p,command.type().equals("DELETE_TASK"));
            // 灵感速记：直接 prepend 到列表最前，id 由服务端生成。
            case "ADD_IDEA" -> {var idea=new JsonObject();idea.addProperty("id",id("idea"));idea.addProperty("text",required(p,"text",2000));idea.addProperty("createdAt",now());prepend(state,"ideas",idea);}
            // 创作档案：整体替换，长度上限 50KB 防止把工作区文档撑爆。
            case "SAVE_PROFILE" -> {var profile=p.getAsJsonObject("profile");if(profile==null||profile.toString().length()>50000)throw bad("档案内容无效或过长");state.add("profile",profile.deepCopy());}
            // 新增素材：只接受本服务生成的文件引用，且文件必须已存在于 media_file。
            case "ADD_ASSET" -> addAsset(state,p);
            // 素材库元数据与跨作品复用：由独立处理器校验授权链、保留根来源并在事务内写回。
            case "UPDATE_ASSET_METADATA", "REUSE_ASSET" -> AssetLibrary.apply(state, command.type(), p, mapper);
            // 新增账目：金额必须是数字且非负，类型只允许 income/cost。
            case "ADD_LEDGER" -> {var amountElement=p.get("amount");if(amountElement==null||!amountElement.isJsonPrimitive()||!amountElement.getAsJsonPrimitive().isNumber())throw bad("金额无效");var amount=amountElement.getAsBigDecimal();if(amount.signum()<0||amount.doubleValue()>1e12)throw bad("金额无效");String kind=required(p,"kind",10);if(!Set.of("income","cost").contains(kind))throw bad("账目类型无效");var entry=new JsonObject();entry.addProperty("id",id("entry"));entry.addProperty("label",required(p,"label",200));entry.addProperty("amount",amount);entry.addProperty("kind",kind);entry.addProperty("createdAt",now());prepend(state,"ledger",entry);}
            // 生成制作计划任务：计算下一个可推进节点或待拍板门，并把结论写进任务列表。
            case "PLAN_PROJECT" -> plan(state,p);
            // 未知命令直接拒绝，不做「尽力而为」的兼容处理。
            default -> throw bad("不支持的操作");
        }
        if(!layoutOnly&&!manualCharacterSync){
            // 任何涉及作品内容的命令结束后，都检查媒体签收依据是否已过期。
            if(touched==null&&p.has("projectId"))touched=find(state.getAsJsonArray("projects"),p.get("projectId").getAsString());
            if(touched!=null){
                markStaleMedia(touched);
                // 工作流结果、平台条件与固定节点状态在同一聚合事务内协调，避免旧结果被重复使用。
                if(touched.has("workflow"))workflowEngine.reconcile(touched);
            }
        }
        // 统一提版本：所有分支成功执行到这里，才允许写回数据库。
        state.addProperty("version",version+1);
        // CAS 写回失败即冲突：说明期间有别的窗口提交过，前端需要重新加载。
        if(mapper.updateWorkspace("local",state.toString(),version)!=1)throw new BusinessException(409,"保存冲突，请刷新后重试。");
        return state;
    }
    // 新建作品：id 可由调用方指定（便于导入/测试），否则由服务端生成。
    private JsonObject createProject(JsonObject s,JsonObject data){
        // 反过来注入流程快照与结果属于伪造，一律拒绝；只能由服务端按 ID 与版本解析。
        if(data.has("workflow")||data.has("workflowResults"))throw bad("不能直接提交工作流快照或结果");
        // 新建作品可选仅 SMART FIXTURE 自动协作设置；缺省保持手动且不写入字段，失败在改动状态前抛出。
        var expertAutomation=ExpertAutomationSettings.fromCreateProject(data);
        // id 规则与前端路由、文件引用保持一致；重复 id 直接拒绝而不是覆盖。
        var p=new JsonObject();String projectId=data.has("id")?required(data,"id",90):id("project");if(!projectId.matches("[a-zA-Z0-9_-]+"))throw bad("作品 ID 无效");if(find(s.getAsJsonArray("projects"),projectId)!=null)throw bad("作品 ID 已存在");
        // 解析可选工作流：必须同时给出 ID 与版本，预置/自建历史均可选，复制后与库解耦。
        String workflowId="";boolean hasWorkflowVersion=false;JsonElement versionElement=null;
        if(data.has("workflowId")&&!data.get("workflowId").isJsonNull()){
            JsonElement item=data.get("workflowId");if(!item.isJsonPrimitive()||!item.getAsJsonPrimitive().isString())throw bad("工作流 ID 无效");
            workflowId=item.getAsString();if(workflowId.length()>64)throw bad("工作流 ID 无效");
        }
        if(data.has("workflowVersion")&&!data.get("workflowVersion").isJsonNull()){
            hasWorkflowVersion=true;versionElement=data.get("workflowVersion");
        }
        JsonObject selectedWorkflow=null;
        if(!workflowId.isBlank()){
            if(!hasWorkflowVersion)throw bad("选择工作流须同时指定版本");
            if(versionElement==null||!versionElement.isJsonPrimitive()||!versionElement.getAsJsonPrimitive().isNumber())throw bad("工作流版本无效");
            int workflowVersion;try{workflowVersion=new java.math.BigDecimal(versionElement.toString()).intValueExact();}catch(RuntimeException e){throw bad("工作流版本无效");}
            selectedWorkflow=workflowEngine.resolveWorkflowForCreate(s,workflowId,workflowVersion);
        }else if(hasWorkflowVersion){throw bad("选择工作流须同时指定 ID 与版本");}
        // 制作路线决定默认节点集与拍板门，只接受三种既定模板；选择工作流时以 baseTemplate 为准。
        boolean hasTemplate=data.has("template")&&!data.get("template").isJsonNull();
        if(hasTemplate&&(!data.get("template").isJsonPrimitive()||!data.get("template").getAsJsonPrimitive().isString()))throw bad("制作路线无效");
        String template=hasTemplate?data.get("template").getAsString():selectedWorkflow==null?"SCREENCAST":selectedWorkflow.get("baseTemplate").getAsString();
        if(!Set.of("SCREENCAST","REAL_PERSON","AI_STORY").contains(template))throw bad("制作路线无效");
        if(selectedWorkflow!=null){
            String baseTemplate=selectedWorkflow.get("baseTemplate").getAsString();
            if(hasTemplate&&!baseTemplate.equals(template))throw bad("制作路线须与工作流模板一致");
            template=baseTemplate;
        }
        p.addProperty("id",projectId);p.addProperty("title",required(data,"title",100));p.addProperty("brief",optional(data,"brief",10000));p.addProperty("template",template);
        // 平台至少一个，且只能是抖音/小红书：平台会影响拍板门（PLATFORM scope）与指纹。
        var platforms=data.has("platforms")?data.getAsJsonArray("platforms"):JsonParser.parseString("[\"DOUYIN\",\"XIAOHONGSHU\"]").getAsJsonArray();if(platforms==null||platforms.isEmpty())throw bad("至少选择一个发布平台");for(var platform:platforms)if(!Set.of("DOUYIN","XIAOHONGSHU").contains(platform.getAsString()))throw bad("平台无效");p.add("platforms",platforms.deepCopy());
        // 预算默认 100，范围 0—100 万；新建作品一律标记为非示例、蓝色海报、进行中。
        double budget=data.has("budget")?data.get("budget").getAsDouble():100;if(!Double.isFinite(budget)||budget<0||budget>1_000_000)throw bad("预算无效");p.addProperty("budget",budget);p.addProperty("sample",false);p.addProperty("poster","blue");p.addProperty("status","ACTIVE");p.addProperty("createdAt",now());
        // 节点骨架来自 catalog.json：49 个节点全部初始化为 NOT_STARTED，依赖在执行时再快照。
        var nodes=new JsonObject();for(String key:definitions.keySet()){var n=new JsonObject();n.addProperty("status","NOT_STARTED");n.addProperty("draft","");n.addProperty("output","");n.addProperty("revision",0);n.add("dependencies",new JsonObject());nodes.add(key,n);}p.add("nodes",nodes);p.add("approvals",new JsonObject());p.add("bindings",new JsonObject());p.add("nodeBindings",new JsonObject());
        if(selectedWorkflow!=null){p.add("workflow",selectedWorkflow.deepCopy());p.add("workflowResults",new JsonObject());p.add("workflowHistory",new JsonObject());}
        if(expertAutomation!=null)p.add("expertAutomation",expertAutomation);
        prepend(s,"projects",p);
        return p;
    }
    // 新建配音项目：独立保存名称、备注、台词、选角与试音素材，绝不触碰视频作品集合。
    private void createVoiceProject(JsonObject s,JsonObject p){
        String projectId;
        if(p.has("id")&&!p.get("id").isJsonNull()){
            var idValue=p.get("id");
            if(!idValue.isJsonPrimitive()||!idValue.getAsJsonPrimitive().isString())throw bad("配音项目 ID 无效");
            projectId=idValue.getAsString().strip();
            if(!projectId.matches("[a-zA-Z0-9_-]{1,90}"))throw bad("配音项目 ID 无效");
        }else{
            do{projectId=id("vp");}while(findVoiceProject(s,projectId)!=null);
        }
        String title=voiceProjectTitle(p);
        String note=voiceProjectNote(p);
        String script=voiceProjectScript(p);
        var cast=voiceProjectCast(s,p,null,true);
        var projectsValue=s.get("projects");
        if(projectsValue!=null&&projectsValue.isJsonArray()&&find(projectsValue.getAsJsonArray(),projectId)!=null)throw bad("配音项目 ID 与作品 ID 冲突");
        if(findVoiceProject(s,projectId)!=null)throw bad("配音项目 ID 已存在");
        var projects=ensureVoiceProjects(s);
        var created=new JsonObject();
        String timestamp=now();
        created.addProperty("id",projectId);
        created.addProperty("title",title);
        created.addProperty("note",note);
        created.addProperty("script",script);
        created.add("cast",cast);
        created.add("takes",new JsonArray());
        created.addProperty("createdAt",timestamp);
        created.addProperty("updatedAt",timestamp);
        var merged=new JsonArray();
        merged.add(created);
        for(var item:projects)merged.add(item);
        s.add("voiceProjects",merged);
    }

    // 更新配音项目：未出现字段保持原值，选角传入上一版以保留“纯移除过期绑定”语义。
    private void updateVoiceProject(JsonObject s,JsonObject p){
        String projectId=p.has("id")&&!p.get("id").isJsonNull()?required(p,"id",90):required(p,"voiceProjectId",90);
        if(!projectId.matches("[a-zA-Z0-9_-]{1,90}"))throw bad("配音项目 ID 无效");
        var project=findVoiceProject(s,projectId);
        if(project==null)throw new BusinessException(404,"配音项目不存在");
        String title=p.has("title")?voiceProjectTitle(p):null;
        String note=p.has("note")?voiceProjectNote(p):null;
        String script=p.has("script")?voiceProjectScript(p):null;
        JsonArray cast=null;
        if(p.has("cast")){
            var value=p.get("cast");
            if(value==null||!value.isJsonArray()||value.getAsJsonArray().size()>50)throw bad("选角列表无效");
            var previous=project.has("cast")&&project.get("cast").isJsonArray()?project.getAsJsonArray("cast"):null;
            cast=CharacterProfileService.voiceCast(s,value.getAsJsonArray(),previous);
        }
        if(title!=null)project.addProperty("title",title);
        if(note!=null)project.addProperty("note",note);
        if(script!=null)project.addProperty("script",script);
        if(cast!=null)project.add("cast",cast);
        project.addProperty("updatedAt",now());
    }

    private static JsonArray ensureVoiceProjects(JsonObject s){
        var value=s.get("voiceProjects");
        if(value==null||value.isJsonNull()){var created=new JsonArray();s.add("voiceProjects",created);return created;}
        if(!value.isJsonArray())throw new BusinessException(409,"配音项目数据结构无效，请刷新后重试");
        return value.getAsJsonArray();
    }

    private static String voiceProjectTitle(JsonObject p){
        var value=p.get("title");
        if(value==null||value.isJsonNull()||!value.isJsonPrimitive()||!value.getAsJsonPrimitive().isString())throw bad("请填写配音项目名称");
        String title=value.getAsString().strip();
        if(title.isEmpty())throw bad("请填写配音项目名称");
        if(title.length()>100)throw bad("配音项目名称须为 1–100 个字符");
        return title;
    }

    private static String voiceProjectNote(JsonObject p){
        var value=p.get("note");
        if(value==null||value.isJsonNull())return "";
        if(!value.isJsonPrimitive()||!value.getAsJsonPrimitive().isString())throw bad("配音项目备注须为文本");
        String note=value.getAsString();
        if(note.length()>10000)throw bad("配音项目备注不能超过 10000 字");
        return note;
    }

    private static String voiceProjectScript(JsonObject p){
        var value=p.get("script");
        if(value==null||value.isJsonNull())return "";
        if(!value.isJsonPrimitive()||!value.getAsJsonPrimitive().isString())throw bad("项目台词须为文本");
        String script=value.getAsString();
        if(script.length()>200000)throw bad("项目台词内容过长");
        ProductionScript.parseVoiceScript(script);
        return script;
    }

    private JsonArray voiceProjectCast(JsonObject s,JsonObject p,JsonArray previous,boolean optional){
        var value=p.get("cast");
        if(value==null||value.isJsonNull()){
            if(optional)return new JsonArray();
            throw bad("选角列表无效");
        }
        if(!value.isJsonArray()||value.getAsJsonArray().size()>50)throw bad("选角列表无效");
        return CharacterProfileService.voiceCast(s,value.getAsJsonArray(),previous);
    }

    // 更新作品元信息：只处理请求里出现的字段，未出现的保持原值。
    private void updateProject(JsonObject s,JsonObject p){
        // 自动协作设置只能经专用命令或新建作品校验写入，拒绝从通用项目更新注入。
        if(p.has("expertAutomation")||p.has("confirmLive")||p.has("mode")||p.has("paused")||p.has("runMode")||p.has("maxRuns"))throw bad("自动协作设置须通过专用命令修改");
        var project=project(s,p);
        if(p.has("title"))project.addProperty("title",required(p,"title",100));
        if(p.has("brief"))project.addProperty("brief",optional(p,"brief",10000));
        if(p.has("budget")){double budget=p.get("budget").getAsDouble();if(!Double.isFinite(budget)||budget<0||budget>1_000_000)throw bad("预算无效");project.addProperty("budget",budget);}
        if(p.has("platforms")){var platforms=p.getAsJsonArray("platforms");if(platforms==null||platforms.isEmpty())throw bad("至少选择一个发布平台");for(var platform:platforms)if(!Set.of("DOUYIN","XIAOHONGSHU").contains(platform.getAsString()))throw bad("平台无效");project.add("platforms",platforms.deepCopy());}
        project.addProperty("updatedAt",now());
    }
    // 切换项目状态：暂停/废弃后，节点完成、拍板、签收等写操作都会被 blocking 拦下。
    private void setProjectStatus(JsonObject s,JsonObject p){
        var project=project(s,p);String status=required(p,"status",20);
        if(!Set.of("ACTIVE","PAUSED","ABANDONED").contains(status))throw bad("项目状态无效");
        boolean wasActive=active(project);
        project.addProperty("status",status);project.addProperty("updatedAt",now());
        // 转为暂停/放弃，或从非活动状态恢复时，自动暂停已启用的 LIVE 自动协作；恢复 LIVE 仍须显式确认与开关校验。
        if(!status.equals("ACTIVE")||!wasActive)ExpertAutomationSettings.pauseLiveForInactiveProject(project);
    }
    // 手动同步剧本角色：payload 仅接受 projectId，仅活动作品可用，由执行器统一走 lock/version/CAS。
    private void syncScriptCharacters(JsonObject s,JsonObject p){
        for(String key:p.keySet())if(!"projectId".equals(key))throw bad("同步剧本角色仅接受 projectId");
        ScriptCharacters.sync(project(s,p),true);
    }
    // 完成 N22—N24 时在同一事务内自动补齐角色与选型需求；仅容忍已知业务冲突并记录简明警告，其它异常不得吞掉。
    private static void autoSyncScriptCharacters(JsonObject project){
        try{ScriptCharacters.sync(project,false);}
        catch(BusinessException error){
            if(error.getStatus()!=409)throw error;
            String projectId=project.has("id")&&project.get("id").isJsonPrimitive()&&project.get("id").getAsJsonPrimitive().isString()?project.get("id").getAsString():"";
            LOG.warn("剧本角色自动同步因业务冲突已跳过（projectId={}, status={}）：{}",projectId,error.getStatus(),error.getMessage());
        }
    }
    // 保存节点：complete=false 只存草稿；complete=true 需要满足全部业务前提才允许置为完成。
    private void saveNode(JsonObject s,JsonObject p){
        // 读取节点定义与当前节点；text 上限 200KB，足以容纳长脚本与结构化 JSON。
        var project=project(s,p);String key=required(p,"nodeId",5);var definition=definition(key);var node=project.getAsJsonObject("nodes").getAsJsonObject(key);String text=optional(p,"text",200000);boolean complete=bool(p,"complete");
        boolean productionScript=ProductionScript.NODES.contains(key);
        // 草稿可随时本地保存；同锚点专业步骤与 NODE 图依赖只在完成/启动协作时由 blocking 强制。
        // 完成前必须无阻塞原因、产物非空，且结构化产物包含目录要求的必填字段。
        if(complete){var reasons=blocking(project,definition);if(!reasons.isEmpty())throw new BusinessException(409,reasons.getFirst());if(text.isBlank())throw bad("请先填写或导入本节点产物");
            if(productionScript){
                ProductionScript.validate(project,key,text);
                reviewProductionDraft(node,p,text);
            }else{
                if(!alreadyReviewed(node,text))reviewAgentDraft(node,p,text);
                NodeArtifactValidator.validate(definition,text);
            }
            // 媒体类节点（N28/N36/N37）额外要求已完成人工签收，除非内容未变且没有换原件。
            if(MediaReview.NODES.contains(key) && (!alreadyReviewed(node,text) || p.has("mediaAssetId"))){
                String id=MediaReview.field(p,"mediaAssetId",100);
                // 取当前有效测量：未测量、原件被替换或依据变化都会在这里抛 409。
                var review=currentMeasurement(s,project,key,id);
                // 只有 CONFIRMED 的签收才允许节点完成，未确认/已驳回一律拒绝。
                if(!new JsonPrimitive("CONFIRMED").equals(review.get("status")))throw MediaReview.conflict("原件尚未完成人工签收");
                // 核对产物内容与原件是否一致（例如台词是否来自该音轨、分镜数量是否匹配）。
                MediaReview.matchOutput(key,text,MediaQualityService.projectAsset(s,project.get("id").getAsString(),id),review.getAsJsonObject("report"));
                // 换了签收原件且节点原本已完成 → 需要重新确认，避免「换了素材仍是完成」。
                if(node.has("acceptedMediaAssetId") && !new JsonPrimitive(id).equals(node.get("acceptedMediaAssetId")) && "COMPLETED".equals(node.get("status").getAsString()))node.addProperty("status","NEEDS_REVALIDATION");
                node.addProperty("acceptedMediaAssetId",id);
            }
            // 若本次内容来自专家草稿，必须已完成人工复核，否则把「未复核的 AI 文本」置为完成。
            if(productionScript && !alreadyReviewed(node,text))reviewAgentDraft(node,p,text);}
        // 状态机：先写草稿；完成时写 output、revision+1、快照依赖修订号，并让下游失效。
        // 仅当「已完成的产物内容与本次完全一致」时才提前返回，避免重复完成把修订号推高。
        node.addProperty("draft",text);if(complete&&node.get("status").getAsString().equals("COMPLETED")&&node.get("output").getAsString().equals(text)){if(productionScript&&active(project))autoSyncScriptCharacters(project);return;}if(complete){node.addProperty("output",text);node.addProperty("status","COMPLETED");node.addProperty("revision",node.get("revision").getAsInt()+1);var dependencies=new JsonObject();for(var dependency:definition.getAsJsonArray("dependsOn")){String dep=dependency.getAsString();dependencies.addProperty(dep,project.getAsJsonObject("nodes").getAsJsonObject(dep).get("revision").getAsInt());}node.add("dependencies",dependencies);workflowEngine.snapshotNodeDependencies(project,key);invalidate(project,key);}else if(node.get("status").getAsString().equals("NOT_STARTED"))node.addProperty("status","DRAFT");
        else if(productionScript&&"COMPLETED".equals(node.get("status").getAsString())&&!node.get("output").getAsString().equals(text)){
            node.addProperty("status","NEEDS_REVALIDATION");
            invalidate(project,key);
            // N27 还可能经由已跳过的 N25/N26 使用 G03，不能只按已完成节点的依赖传播。
            for(var target:gate("G03").getAsJsonArray("blocks")){
                String id=target.getAsString();
                var downstream=project.getAsJsonObject("nodes").getAsJsonObject(id);
                if("COMPLETED".equals(downstream.get("status").getAsString())) downstream.addProperty("status","NEEDS_REVALIDATION");
                invalidate(project,id);
            }
        }
        if(complete&&productionScript&&active(project))autoSyncScriptCharacters(project);
        node.addProperty("updatedAt",now());
    }

    private static void reviewProductionDraft(JsonObject node,JsonObject payload,String text){
        String hash=shaText(text);
        var prior=node.getAsJsonObject("scriptReview");
        if("COMPLETED".equals(node.get("status").getAsString())&&node.get("output").getAsString().equals(text)
                &&prior!=null&&hash.equals(ProductionScript.string(prior,"textSha256")))return;
        if(!node.get("draft").getAsString().equals(text))throw new BusinessException(409,"请先保存当前草稿，再复核并标记完成");
        if(!isTrue(payload,"scriptReviewed"))throw new BusinessException(409,"请确认已人工复核这份制作稿");
        var review=new JsonObject();review.addProperty("textSha256",hash);review.addProperty("reviewedAt",now());
        node.add("scriptReview",review);
    }
    // 判断「这次提交是否等价于上次已完成的内容」：状态与 output 文本都一致，
    // 且若存在专家溯源，则要求人工已复核并且复核的文本 sha256 与本次一致。
    private static boolean alreadyReviewed(JsonObject node,String text){
        if(!node.get("status").getAsString().equals("COMPLETED")||!node.get("output").getAsString().equals(text))return false;
        if(!node.has("agentDraftReview")||!node.get("agentDraftReview").isJsonObject())return true;
        var provenance=node.getAsJsonObject("agentDraftReview");
        return isTrue(provenance,"reviewedByHuman")&&provenance.has("reviewedTextSha256")&&provenance.get("reviewedTextSha256").isJsonPrimitive()&&shaText(text).equals(provenance.get("reviewedTextSha256").getAsString());
    }
    // 【语义边界】reviewedByHuman 只表示「用户看过并认可这段文字」，不代表内容已被机器核实；
    // 它记录的是复核动作与文本指纹，用于防止「草稿被悄悄替换后仍算已复核」。
    /** 人工确认只记录用户对本次内容的复核，并不证明事实或文件已被机器验证。 */
    // 记录人工复核：要求前端回传 runId 与 acknowledged，并拒绝原样提交测试产物（fixture）。
    private static void reviewAgentDraft(JsonObject node,JsonObject payload,String text){
        // 没有溯源信息（不是 Agent 生成的）就不需要复核流程。
        if(!node.has("agentDraftReview")||!node.get("agentDraftReview").isJsonObject())return;
        var provenance=node.getAsJsonObject("agentDraftReview");
        // 复核声明从 payload 读取：缺省或类型不是对象时按「未复核」处理。
        var review=payload.has("agentReview")&&payload.get("agentReview").isJsonObject()?payload.getAsJsonObject("agentReview"):null;
        // 未声明、未确认、runId 与溯源不一致，任一情况都拒绝；否则等于允许拿另一次运行的确认覆盖当前草稿。
        if(review==null||!isTrue(review,"acknowledged")||!provenance.has("runId")||!review.has("runId")||!review.get("runId").isJsonPrimitive()||!review.get("runId").getAsString().equals(provenance.get("runId").getAsString()))
            throw new BusinessException(409,"请先复核专家草稿及待核对事项，再确认当前内容。");
        // 测试夹具产物：必须被替换（fixtureReplaced=true），且正文中不能再包含原始夹具文本。
        if(isTrue(provenance,"fixture")){
            String original=provenance.has("fixtureBody")?provenance.get("fixtureBody").getAsString().trim():"";
            if(!isTrue(review,"fixtureReplaced")||(!original.isEmpty()&&text.contains(original)))
                throw new BusinessException(409,"测试产物不能作为完成结果，请替换为人工提供的真实内容后再确认。");
        }
        // 通过校验后记录复核时间与文本指纹，作为后续 alreadyReviewed 的判断依据。
        provenance.addProperty("reviewedAt",now());
        provenance.addProperty("reviewedTextSha256",shaText(text));
        provenance.addProperty("reviewedByHuman",true);
    }
    // 严格判断 JSON 布尔值为 true：类型不符一律按 false 处理，避免字符串 "true" 被误认。
    private static boolean isTrue(JsonObject obj,String key){
        var value=obj.get(key);return value!=null&&value.isJsonPrimitive()&&value.getAsJsonPrimitive().isBoolean()&&value.getAsBoolean();
    }
    // 文本指纹：UTF-8 字节 + SHA-256 十六进制，用于判断复核后内容是否被改过。
    static String shaText(String value){
        try{return HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(value.getBytes(StandardCharsets.UTF_8)));}
        catch(Exception e){throw new IllegalStateException(e);}
    }
    // 新增素材：拒绝客户端伪造授权/标签/根来源字段、重复 ID/原件与非法关联作品，并以 media_file 为准。
    private void addAsset(JsonObject state,JsonObject p){
        var element=p.get("asset");if(element==null||!element.isJsonObject())throw bad("缺少素材信息");
        var asset=element.getAsJsonObject();
        for(String key:asset.keySet())if(Set.of("tags","rightsStatus","rightsNote","originAssetId").contains(key))throw bad("素材授权、标签或来源字段只能通过素材库命令维护："+key);
        var idElement=asset.get("id");if(idElement==null||!idElement.isJsonPrimitive()||!idElement.getAsJsonPrimitive().isString())throw bad("素材 ID 无效");
        String assetId=idElement.getAsString();if(!assetId.matches("[a-zA-Z0-9_-]{1,100}"))throw bad("素材 ID 格式无效");
        String projectId="";
        var projectElement=asset.get("projectId");
        if(projectElement!=null&&!projectElement.isJsonNull()){
            if(!projectElement.isJsonPrimitive()||!projectElement.getAsJsonPrimitive().isString())throw bad("素材所属作品无效");
            String rawProject=projectElement.getAsString();if(!rawProject.equals(rawProject.trim()))throw bad("素材所属作品无效");
            projectId=rawProject;
            if(!projectId.isEmpty()&&find(state.getAsJsonArray("projects"),projectId)==null)throw new BusinessException(404,"作品不存在");
        }
        var fileElement=asset.get("fileRef");if(fileElement==null||!fileElement.isJsonPrimitive()||!fileElement.getAsJsonPrimitive().isString())throw bad("缺少 fileRef");
        String fileRef=required(asset,"fileRef",150);if(!fileRef.matches("/api/v1/files/[a-zA-Z0-9_-]+"))throw bad("只接受本机已上传文件引用");
        for(var raw:state.getAsJsonArray("assets")){
            if(raw==null||!raw.isJsonObject())continue;
            var existing=raw.getAsJsonObject();
            var existingId=existing.get("id");
            if(existingId!=null&&existingId.isJsonPrimitive()&&existingId.getAsJsonPrimitive().isString()&&assetId.equals(existingId.getAsString().trim()))throw bad("素材 ID 已存在，不能重复添加");
            var existingRef=existing.get("fileRef");
            if(existingRef!=null&&existingRef.isJsonPrimitive()&&existingRef.getAsJsonPrimitive().isString()&&fileRef.equals(existingRef.getAsString().trim()))throw bad("该素材原件已登记，不能更换 ID 重复添加");
        }
        String fileId=fileRef.substring(fileRef.lastIndexOf('/')+1);
        var file=mapper.findFile(fileId);if(file==null)throw bad("素材原件不存在");
        var copy=asset.deepCopy();
        copy.addProperty("type",file.getMediaType()==null||file.getMediaType().isBlank()?"application/octet-stream":file.getMediaType());
        if(file.getSha256()==null||file.getSha256().isBlank())copy.remove("sha256");else copy.addProperty("sha256",file.getSha256());
        copy.addProperty("size",file.getByteSize());
        prepend(state,"assets",copy);
    }
    // 失效传播：从变更节点出发，沿依赖关系把「已完成」的下游节点逐个降级为 NEEDS_REVALIDATION。
    // 用定点迭代而不是递归，避免环形依赖导致栈溢出；已处理的节点不会重复入队。
    private void invalidate(JsonObject project,String key){var changed=new HashSet<String>();changed.add(key);boolean again=true;while(again){again=false;for(var e:project.getAsJsonObject("nodes").entrySet()){var n=e.getValue().getAsJsonObject();if(changed.contains(e.getKey())||!n.get("status").getAsString().equals("COMPLETED"))continue;boolean affected=n.getAsJsonObject("dependencies").keySet().stream().anyMatch(changed::contains);if(affected){n.addProperty("status","NEEDS_REVALIDATION");changed.add(e.getKey());again=true;}}}}
    // 跳过节点：必须是非进行中项目之外的合法场景，且模板为该节点声明了 CONDITIONAL 覆盖。
    private void skipNode(JsonObject s,JsonObject p){String key=required(p,"nodeId",5);var project=project(s,p);if(!active(project))throw new BusinessException(409,"项目当前不是进行中，恢复或重新开始后才能继续");var definition=definition(key);if(!canSkip(project,definition))throw bad("该节点不能直接跳过，请提交替代产物");var node=project.getAsJsonObject("nodes").getAsJsonObject(key);node.addProperty("status","SKIPPED");node.addProperty("skipReason",required(p,"reason",1000));node.addProperty("revision",node.get("revision").getAsInt()+1);invalidate(project,key);}
    // 是否允许跳过取决于模板覆盖：只有 overrides[node].mode == CONDITIONAL 的节点可以跳过。
    private boolean canSkip(JsonObject project,JsonObject definition){
        var template=find(catalog.getAsJsonArray("templates"),project.get("template").getAsString());
        if(template==null||!template.has("overrides"))return false;
        var override=template.getAsJsonObject("overrides").getAsJsonObject(definition.get("id").getAsString());
        return override!=null&&"CONDITIONAL".equals(override.get("mode").getAsString());
    }
    // 人工拍板：校验门前置节点、审阅材料一致性，再按指纹落一条 approval 记录。
    private void approve(JsonObject s,JsonObject p){
        var project=project(s,p);if(!active(project))throw new BusinessException(409,"项目当前不是进行中，恢复或重新开始后才能拍板");
        // 拍板门 scope 为 PROJECT 或 PLATFORM；平台级拍板必须指定当前作品已有的平台。
        var gate=gate(required(p,"gateId",5));String scope=gate.has("scope")?gate.get("scope").getAsString():"PROJECT";String platform=optional(p,"platform",20);
        if("PLATFORM".equals(scope)){if(platform.isEmpty()||!contains(project.getAsJsonArray("platforms"),platform))throw bad("平台拍板必须指定当前作品的平台");}else platform="";
        // 门的所有前置节点必须已完成，保证拍板时审阅材料齐全。
        for(var after:gate.getAsJsonArray("after"))if(!project.getAsJsonObject("nodes").getAsJsonObject(after.getAsString()).get("status").getAsString().equals("COMPLETED"))throw new BusinessException(409,"请先完成对应阶段的审阅材料");
        // 被审阅的节点若存在「草稿与产物不一致」，说明用户还没决定最终版本，不允许拍板。
        for(var watched:gate.getAsJsonArray("watches")){var n=project.getAsJsonObject("nodes").getAsJsonObject(watched.getAsString());if(n.get("status").getAsString().equals("COMPLETED")&&!n.get("draft").getAsString().equals(n.get("output").getAsString()))throw new BusinessException(409,"审阅材料含未采用草稿，请先标记完成或恢复当前产物");}
        if("G03".equals(gate.get("id").getAsString()))ProductionScript.completed(project,"N24");
        // 指纹由作品、平台与各审阅节点的 revision/status 组成；内容一变指纹就变，旧确认自动失效。
        String fp=fingerprint(project,gate,platform.isEmpty()?null:platform);if(!fp.equals(required(p,"fingerprint",20000)))throw new BusinessException(409,"内容版本已变化，请刷新后重新审阅");
        // 拍板记录保留指纹，读取侧（approvedFor）会重新计算并比对，从而识别「内容已更新」。
        var approval=new JsonObject();approval.addProperty("id",gate.get("id").getAsString());approval.addProperty("gateId",gate.get("id").getAsString());if(!platform.isEmpty())approval.addProperty("platform",platform);approval.addProperty("scope",scope);approval.addProperty("fingerprint",fp);approval.addProperty("decision","APPROVED");approval.addProperty("at",now());
        // 平台级拍板用 gateId:平台 作为键，与 WorkspaceStore 的读取规则一致。
        project.getAsJsonObject("approvals").add(platform.isEmpty()?gate.get("id").getAsString():gate.get("id").getAsString()+":"+platform,approval);
    }
    // 保存模型档案：字段白名单 + 协议/地址/凭据引用校验，并强制把 verified/enabled 置为 false。
    private void saveModel(JsonObject s,JsonObject p){var model=p.getAsJsonObject("model");if(model==null)throw bad("缺少模型信息");for(var key:model.keySet())if(!Set.of("id","name","provider","protocol","baseUrl","remoteModelId","credentialRef","capabilities","parameters","enabled","verified").contains(key))throw bad("模型档案包含未知字段："+key);required(model,"id",90);required(model,"name",80);required(model,"remoteModelId",200);String protocol=required(model,"protocol",80);if(!Set.of("CHAT_COMPLETIONS_COMPATIBLE","RESPONSES","ANTHROPIC_MESSAGES","GEMINI_GENERATE_CONTENT","CUSTOM_HTTP","LOCAL_GATEWAY").contains(protocol))throw bad("协议无效");
        // 地址只接受不含用户信息的 http(s)；带查询或片段可能夹带凭据，一律拒绝。
        URI uri;try{uri=URI.create(required(model,"baseUrl",1000));}catch(Exception e){throw bad("模型地址无效");}if(!Set.of("http","https").contains(uri.getScheme())||uri.getHost()==null||uri.getUserInfo()!=null)throw bad("模型地址须为不含凭据的 HTTP(S) 地址");if(!required(model,"credentialRef",120).matches("[A-Z][A-Z0-9_]*"))throw bad("认证引用须为环境变量名称，请勿输入密钥");var caps=model.getAsJsonArray("capabilities");if(caps==null||caps.isEmpty())throw bad("至少选择一种能力");for(var c:caps)if(find(catalog.getAsJsonArray("capabilities"),c.getAsString())==null)throw bad("未知模型能力");if(model.get("parameters")==null||!model.get("parameters").isJsonObject())throw bad("参数必须为 JSON 对象");ModelParameterPolicy.validate(model.get("parameters"));if(uri.getQuery()!=null||uri.getFragment()!=null)throw bad("服务地址不能包含查询凭据或片段");model=model.deepCopy();model.addProperty("verified",false);model.addProperty("enabled",false);replace(s,"models",model);}
    // 删除模型：先移出模型数组，再清空四个层级里指向它的绑定，避免出现悬空引用。
    private void deleteModel(JsonObject s,JsonObject p){String key=required(p,"id",90);var array=s.getAsJsonArray("models");for(int i=array.size()-1;i>=0;i--)if(array.get(i).getAsJsonObject().get("id").getAsString().equals(key))array.remove(i);clearBindings(s.getAsJsonObject("globalBindings"),key);for(var e:s.getAsJsonObject("agentBindings").entrySet())clearBindings(e.getValue().getAsJsonObject(),key);for(var pr:s.getAsJsonArray("projects")){var project=pr.getAsJsonObject();clearBindings(project.getAsJsonObject("bindings"),key);for(var e:project.getAsJsonObject("nodeBindings").entrySet())clearBindings(e.getValue().getAsJsonObject(),key);}}
    // 清理一个「能力 → 模型」映射里所有指向指定模型的键。
    private void clearBindings(JsonObject map,String id){new ArrayList<>(map.keySet()).forEach(k->{if(map.get(k).getAsString().equals(id))map.remove(k);});}
    // 设置默认模型：scope 决定写到 globalBindings/agentBindings/作品绑定/节点绑定。
    private void bindDefault(JsonObject state,JsonObject payload){
        // 空 modelId 表示清除默认值；非空时必须指向已存在的模型。
        String modelId=optional(payload,"modelId",90);
        if(!modelId.isEmpty()&&find(state.getAsJsonArray("models"),modelId)==null)throw bad("所选模型不存在");
        JsonObject target;
        switch(required(payload,"scope",20)){
            case "GLOBAL" -> target=state.getAsJsonObject("globalBindings");
            case "AGENT" -> {String role=required(payload,"agentId",80);if(find(catalog.getAsJsonArray("agents"),role)==null)throw bad("角色不存在");target=ensureObject(state.getAsJsonObject("agentBindings"),role);}
            case "PROJECT" -> target=project(state,payload).getAsJsonObject("bindings");
            case "NODE" -> {String node=required(payload,"nodeId",5);definition(node);target=ensureObject(project(state,payload).getAsJsonObject("nodeBindings"),node);}
            default -> throw bad("模型配置范围无效");
        }
        if(modelId.isEmpty())target.remove("$default");else target.addProperty("$default",modelId);
    }
    // 任务可见性：软删除只写 deletedAt，恢复时移除该字段，历史记录始终保留。
    private void updateTaskVisibility(JsonObject state,JsonObject payload,boolean deleted){
        var task=find(state.getAsJsonArray("tasks"),required(payload,"id",90));
        if(task==null)throw new BusinessException(404,"任务不存在");
        if(deleted){if(!task.has("deletedAt"))task.addProperty("deletedAt",now());}else task.remove("deletedAt");
    }
    // 能力绑定：校验能力存在、模型存在且确实声明了该能力，再按作用域写入对应容器。
    private void bind(JsonObject s,JsonObject p){String cap=required(p,"capability",80),model=optional(p,"modelId",90);if(find(catalog.getAsJsonArray("capabilities"),cap)==null)throw bad("能力无效");if(!model.isEmpty()){var m=find(s.getAsJsonArray("models"),model);if(m==null||!contains(m.getAsJsonArray("capabilities"),cap))throw bad("所选模型不支持该能力");}JsonObject target;switch(required(p,"scope",20)){case "GLOBAL"->target=s.getAsJsonObject("globalBindings");case "AGENT"->{String agent=required(p,"agentId",80);if(find(catalog.getAsJsonArray("agents"),agent)==null)throw bad("角色无效");target=ensureObject(s.getAsJsonObject("agentBindings"),agent);}case "PROJECT"->target=project(s,p).getAsJsonObject("bindings");case "NODE"->{String node=required(p,"nodeId",5);definition(node);target=ensureObject(project(s,p).getAsJsonObject("nodeBindings"),node);}default->throw bad("绑定范围无效");}if(model.isEmpty())target.remove(cap);else target.addProperty(cap,model);}
    // 制定计划：优先找「依赖与拍板都已满足」的节点，否则提示需要人工拍板。
    private void plan(JsonObject s,JsonObject p){var project=project(s,p);String detail="当前没有可自动推进的节点，请检查待审阅或依赖。";String nextId=null;for(var n:definitions.values()){var status=project.getAsJsonObject("nodes").getAsJsonObject(n.get("id").getAsString()).get("status").getAsString();if(!Set.of("COMPLETED","SKIPPED").contains(status)&&blocking(project,n).isEmpty()){nextId=n.get("id").getAsString();detail=nextId+" "+n.get("name").getAsString()+" 已具备业务前提。"+(bool(p,"execute")?"当前版本尚未接入自动执行器，请手工提交产物；没有调用模型或产生费用。":"可继续填写产物或配置该节点模型。");break;}}
        for(var g:catalog.getAsJsonArray("gates")){var gate=g.getAsJsonObject();boolean ready=true;for(var after:gate.getAsJsonArray("after"))ready&=project.getAsJsonObject("nodes").getAsJsonObject(after.getAsString()).get("status").getAsString().equals("COMPLETED");if(ready&&!approved(project,gate)){detail="下一步需要人工拍板："+gate.get("name").getAsString()+"。";break;}}
        var task=new JsonObject();task.addProperty("id",id("task"));task.addProperty("projectId",project.get("id").getAsString());if(nextId!=null)task.addProperty("nodeId",nextId);task.addProperty("title",bool(p,"execute")?"自动推进检查":"制作计划检查");task.addProperty("status",bool(p,"execute")?"BLOCKED":"COMPLETED");task.addProperty("detail",detail);task.addProperty("createdAt",now());prepend(s,"tasks",task);}
    // 阻塞原因收集：项目状态、上游节点状态、拍板门三条规则，返回第一条给用户看。
    private List<String> blocking(JsonObject project,JsonObject node){
        var reasons=new ArrayList<String>();
        if(!active(project))reasons.add("项目当前不是进行中，请恢复项目后再继续");
        for(var dep:node.getAsJsonArray("dependsOn")){
            String key=dep.getAsString(),status=project.getAsJsonObject("nodes").getAsJsonObject(key).get("status").getAsString();
            if(!Set.of("COMPLETED","SKIPPED").contains(status))reasons.add("等待 "+key+" "+definitions.get(key).get("name").getAsString());
        }
        for(var g:catalog.getAsJsonArray("gates")){
            var gate=g.getAsJsonObject();
            if(!contains(gate.getAsJsonArray("blocks"),node.get("id").getAsString()))continue;
            if(!approved(project,gate))reasons.add("等待"+gate.get("name").getAsString()+"（"+gate.get("id").getAsString()+"）");
            else if("G03".equals(gate.get("id").getAsString())){
                try{ProductionScript.completed(project,"N24");}
                catch(BusinessException e){reasons.add(e.getMessage());}
            }
        }
        // 同锚点专业材料与 NODE 额外图依赖只追加阻塞；旧作品没有 workflow 时保持原行为。
        if(project.has("workflow"))reasons.addAll(workflowEngine.blockers(project,node.get("id").getAsString()));
        return reasons;
    }
    // 判断拍板门是否已通过：平台级要求所有平台都通过；其余按项目级判断。
    private boolean approved(JsonObject project,JsonObject gate){
        String scope=gate.has("scope")?gate.get("scope").getAsString():"PROJECT";
        if("PLATFORM".equals(scope)){
            var platforms=project.getAsJsonArray("platforms");if(platforms==null||platforms.isEmpty())return false;
            for(var item:platforms)if(!approvedFor(project,gate,item.getAsString()))return false;
            return true;
        }
        return approvedFor(project,gate,null);
    }
    // 单个作用域的拍板校验：记录存在、决定为 APPROVED，且指纹与当前内容一致。
    private boolean approvedFor(JsonObject project,JsonObject gate,String platform){
        String key=platform==null?gate.get("id").getAsString():gate.get("id").getAsString()+":"+platform;
        var a=project.getAsJsonObject("approvals").getAsJsonObject(key);
        return a!=null&&"APPROVED".equals(a.get("decision").getAsString())&&fingerprint(project,gate,platform).equals(a.get("fingerprint").getAsString());
    }
    // 计算拍板指纹：作品 id + 平台 + 平台集合 + 各被审阅节点的 revision/status/视觉输入修订号。
    private String fingerprint(JsonObject project,JsonObject gate,String platform){var parts=new ArrayList<String>();project.getAsJsonArray("platforms").forEach(p->parts.add(p.getAsString()));StringBuilder b=new StringBuilder(project.get("id").getAsString()+"|"+(platform==null?"":platform+"|")+String.join(",",parts)+"|");var versions=new ArrayList<String>();gate.getAsJsonArray("watches").forEach(k->{var n=project.getAsJsonObject("nodes").getAsJsonObject(k.getAsString());versions.add(k.getAsString()+"@"+n.get("revision").getAsInt()+":"+n.get("status").getAsString()+(n.has("visualInputRevision")&&n.get("visualInputRevision").getAsLong()>0?"~v"+n.get("visualInputRevision").getAsLong():""));});return b+String.join("|",versions);}
    // 取出命令载荷 projectId 对应的作品，不存在时 404。
    private JsonObject project(JsonObject s,JsonObject p){var project=find(s.getAsJsonArray("projects"),required(p,"projectId",90));if(project==null)throw new BusinessException(404,"作品不存在");return project;}
    // 按 id 取节点定义，不存在说明命令里的节点编号非法。
    private JsonObject definition(String id){var node=definitions.get(id);if(node==null)throw bad("节点不存在");return node;}
    // 按 id 取拍板门定义，未知门直接拒绝。
    private JsonObject gate(String id){var found=find(catalog.getAsJsonArray("gates"),id);if(found==null)throw bad("确认节点不存在");return found;}
    // 线性查找 id：集合很小（49 节点、数个门），无需额外索引。
    private static JsonObject find(JsonArray list,String id){for(var e:list){var o=e.getAsJsonObject();if(o.get("id").getAsString().equals(id))return o;}return null;}
    // 判断字符串数组是否包含某个值，用于平台/能力/门列表。
    private static boolean contains(JsonArray list,String value){for(var e:list)if(e.getAsString().equals(value))return true;return false;}
    // 取或创建子对象：用于 agentBindings[role]、nodeBindings[node] 等惰性容器。
    private static JsonObject ensureObject(JsonObject obj,String key){if(!obj.has(key))obj.add(key,new JsonObject());return obj.getAsJsonObject(key);}
    // 头插：新元素排在最前，与前端「最新在上」的展示顺序一致。
    private static void prepend(JsonObject s,String key,JsonObject value){var array=new JsonArray();array.add(value);s.getAsJsonArray(key).forEach(array::add);s.add(key,array);}
    // 按 id 覆盖或追加：用于 models 数组，保证同一模型只有一条记录。
    private static void replace(JsonObject s,String key,JsonObject value){var arr=s.getAsJsonArray(key);for(int i=0;i<arr.size();i++)if(arr.get(i).getAsJsonObject().get("id").equals(value.get("id"))){arr.set(i,value);return;}arr.add(value);}

    // 必填字符串：先按 optional 校验类型与长度，再拒绝空白值，返回去首尾空格的文本。
    private static String required(JsonObject p,String key,int max){String value=optional(p,key,max);if(value.isBlank())throw bad("请填写 "+key);return value.trim();}
    // 可选字符串：缺失或 null 返回空串；非字符串类型直接拒绝，长度超限也拒绝。
    private static String optional(JsonObject p,String key,int max){var element=p.get(key);if(element==null||element.isJsonNull())return "";if(!element.isJsonPrimitive())throw bad(key+" 格式无效");String value=element.getAsString();if(value.length()>max)throw bad(key+" 内容过长");return value;}
    // 严格布尔：只有真正的 JSON 布尔值才接受，字符串/数字一律视为格式错误。
    private static boolean bool(JsonObject p,String key){var element=p.get(key);if(element==null||element.isJsonNull())return false;if(!element.isJsonPrimitive()||!element.getAsJsonPrimitive().isBoolean())throw bad(key+" 格式无效");return element.getAsBoolean();}
    // 生成带前缀的随机 id（idea_/task_/project_/entry_），避免客户端自造主键。
    private static String id(String prefix){return prefix+"_"+UUID.randomUUID();}
    // 统一时间戳：Instant 的 ISO-8601 字符串，与库中其它时间列格式一致。
    private static String now(){return Instant.now().toString();}
    // 进行中判定：老数据可能没有 status 字段，缺失按 ACTIVE 处理以保持兼容。
    private static boolean active(JsonObject project){return !project.has("status")||"ACTIVE".equals(project.get("status").getAsString());}
    // 400 业务异常的统一构造，配合 ApiExceptionHandler 转成固定错误体。
    private static BusinessException bad(String message){return new BusinessException(400,message);}
}
