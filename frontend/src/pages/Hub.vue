<script setup lang="ts">
import {computed,reactive,ref,watch} from 'vue'
import {useRoute,useRouter} from 'vue-router'
import {useWorkbench} from '../stores/workbench'
import {stages,statusNames,validApproval,fingerprint,projectActive,blockingReasons,templateNode,uid,type NodeDefinition,type Task} from '../lib/domain'
import Icon from '../components/Icon.vue'
import Dialog from '../components/Dialog.vue'
import AssetLibrary from '../components/AssetLibrary.vue'
import ModelDefaultSelect from '../components/ModelDefaultSelect.vue'
import ProductionMonitor from '../components/ProductionMonitor.vue'
import type {ComfyReadiness} from '../lib/comfy-api'
import type {RemotionReadiness} from '../lib/remotion'
import {componentKindNames,stepComponent,workflowStatusNames} from '../lib/project-flow'
import {stepStatus} from '../lib/workflows'
const emit=defineEmits<{create:[]}>(),route=useRoute(),router=useRouter(),store=useWorkbench(),query=ref(''),idea=ref(''),taskFilter=ref('ALL'),taskToDelete=ref<Task|null>(null),libraryRef=ref<InstanceType<typeof AssetLibrary>|null>(null)
const section=computed(()=>String(route.params.section)),meta:Record<string,{title:string;subtitle:string;eyebrow:string}>={ideas:{title:'灵感收件箱',subtitle:'先收下那些转瞬即逝的念头，再慢慢找到表达。',eyebrow:'好作品，常常从一个小问题开始'},workflow:{title:'制作流程',subtitle:'49 个活动节点，一张动态图谱看清真实进度、上下游与阻塞。',eyebrow:'完整的创作地图'},library:{title:'你的创作资产',subtitle:'个人素材库：留下可复用的素材、参考与完成过的表达，管理标签、授权与跨作品复用。',eyebrow:'每一次创作，都在积累'},agents:{title:'一个人，也有团队',subtitle:'',eyebrow:'角色协作，模型自由选择'},tools:{title:'连接你的制作现场',subtitle:'控制台管理全流程，外部工具在合适的机器上执行。',eyebrow:'工具与执行环境'},tasks:{title:'让每一步都可追溯',subtitle:'查看计划检查、执行前提和需要你处理的问题。',eyebrow:'任务中心'},approvals:{title:'重要的事，由你决定',subtitle:'在关键阶段确认确定版本，其他重复工作交给流程。',eyebrow:'六个阶段拍板'},business:{title:'让创作，持续下去',subtitle:'看清真实投入与回报，再决定下一步怎么走。',eyebrow:'副业经营'},settings:{title:'属于你的工作空间',subtitle:'管理数据保存、备份和当前版本的能力边界。',eyebrow:'工作区设置'},'creator-profile':{title:'先认识创作者自己',subtitle:'真实的经历与清晰的方向，是每个作品的起点。',eyebrow:'创作档案'}}
const agentCount=computed(()=>store.catalog.agents.length),current=computed(()=>section.value==='agents'?{...meta.agents,subtitle:`${agentCount.value} 个独立专家包；主管在节点协作中真实委派，独立评审把关。当前默认用测试模型验收执行链路。`}:meta[section.value]??meta.settings),profile=reactive<Record<string,string>>({...store.state.profile}),entry=reactive({label:'',amount:0,kind:'cost'})
watch(()=>store.state.profile,p=>Object.assign(profile,p),{deep:true});watch(section,()=>query.value='')
interface MediaToolStatus {available?:boolean;message?:string;version?:string}
interface VideoPostReadiness {ffmpeg?:MediaToolStatus;ffprobe?:MediaToolStatus}
const comfyReadiness=ref<ComfyReadiness>({enabled:false,online:false,templates:[]})
const videoPostReadiness=ref<VideoPostReadiness|null>(null)
const remotionReadiness=ref<RemotionReadiness|null>(null)
const toolProbe=reactive({checked:false,loading:false,comfyFailed:false,videoPostFailed:false,remotionFailed:false})
async function readReadiness<T>(path:string):Promise<T>{
 const response=await fetch(path,{signal:AbortSignal.timeout(12000)})
 const result=await response.json()
 if(!response.ok)throw new Error(result?.message??'就绪检查失败')
 return result.data as T
}
async function refreshToolReadiness(){
 if(store.connection!=='server'){toolProbe.checked=true;toolProbe.comfyFailed=true;toolProbe.videoPostFailed=true;toolProbe.remotionFailed=true;return}
 toolProbe.loading=true
 try{
  const [comfy,post,remotion]=await Promise.allSettled([readReadiness<ComfyReadiness>('/api/v1/comfy-runs/readiness'),readReadiness<VideoPostReadiness>('/api/v1/video-post/readiness'),readReadiness<RemotionReadiness>('/api/v1/remotion/readiness')])
  toolProbe.comfyFailed=comfy.status==='rejected'
  toolProbe.videoPostFailed=post.status==='rejected'
  toolProbe.remotionFailed=remotion.status==='rejected'
  if(comfy.status==='fulfilled')comfyReadiness.value={...comfy.value,templates:comfy.value.templates??[]}
  if(post.status==='fulfilled')videoPostReadiness.value=post.value
  if(remotion.status==='fulfilled')remotionReadiness.value={...remotion.value,templates:remotion.value.templates??[]}
 }finally{toolProbe.loading=false;toolProbe.checked=true}
}
watch([section,()=>store.connection],async([current,connection])=>{if(current!=='tools')return;if(connection!=='server'){toolProbe.checked=true;toolProbe.comfyFailed=true;toolProbe.videoPostFailed=true;toolProbe.remotionFailed=true;return}await refreshToolReadiness()},{immediate:true})
const profileFields=[['resources','能力、经历与可用资源'],['audience','希望帮助的观众'],['positioning','我的账号定位'],['pillars','计划持续创作的栏目'],['account','平台账号与主页说明'],['standard','视觉、声音和制作规范']]
const selectedProject=computed(()=>store.state.projects.find(p=>p.id===route.query.projectId))
const explicitWorkflowNode=computed(()=>store.catalog.nodes.find(n=>n.id===route.query.node))
// 未显式指定 node 时：通用流程默认 N22；作品优先需复查、草稿、可做节点。
const defaultWorkflowNodeId=computed(()=>{
 const project=selectedProject.value,nodes=store.catalog.nodes
 if(!project)return 'N22'
 const stateOf=(node:NodeDefinition)=>project.nodes[node.id]?.status??'NOT_STARTED'
 const first=(predicate:(node:NodeDefinition)=>boolean)=>nodes.find(predicate)?.id
 const reviewing=first(node=>stateOf(node)==='NEEDS_REVALIDATION')
 if(reviewing)return reviewing
 const drafting=first(node=>stateOf(node)==='DRAFT')
 if(drafting)return drafting
 const active=projectActive(project)
 const doable=first(node=>stateOf(node)==='NOT_STARTED'&&active&&blockingReasons(project,templateNode(store.catalog,project.template,node),store.catalog).length===0)
 if(doable)return doable
 return first(node=>stateOf(node)==='NOT_STARTED')??first(node=>!['COMPLETED','SKIPPED'].includes(stateOf(node)))??nodes[0]?.id??''
})
const selectedWorkflowNode=computed(()=>explicitWorkflowNode.value??store.catalog.nodes.find(n=>n.id===defaultWorkflowNodeId.value))
const selectedWorkflowSteps=computed(()=>{
 const project=selectedProject.value,node=selectedWorkflowNode.value
 if(!project?.workflow||!node)return []
 return project.workflow.steps.filter(step=>stepComponent(step)?.nodeId===node.id).map(step=>({step,component:stepComponent(step),status:stepStatus(project,step)}))
})
const stageFilter=computed(()=>String(route.query.stage??''))
const filteredNodes=computed(()=>store.catalog.nodes.filter(n=>(!stageFilter.value||n.stage===stageFilter.value)&&(n.id+n.name).toLowerCase().includes(query.value.trim().toLowerCase())))
const hasNodeFilter=computed(()=>!!stageFilter.value||!!query.value.trim())
const responsibilityCounts=computed(()=>({A:store.catalog.nodes.filter(n=>n.responsibility==='A').length,B:store.catalog.nodes.filter(n=>n.responsibility==='B').length,C:store.catalog.nodes.filter(n=>n.responsibility==='C').length}))
function workflowProject(value:string){router.replace({query:{...route.query,projectId:value||undefined}})}
function selectWorkflowNode(id:string){if(route.query.node===id||!store.catalog.nodes.some(n=>n.id===id))return;router.replace({query:{...route.query,node:id}})}
function openWorkflowNode(id:string){if(selectedProject.value)router.push('/projects/'+selectedProject.value.id+'?node='+id);else router.replace({query:{...route.query,node:id}})}
function clearNodeFilters(){query.value='';if(!stageFilter.value)return;const next={...route.query};delete next.stage;router.replace({query:next})}
async function deleteTask(){if(taskToDelete.value&&await store.command({type:'DELETE_TASK',payload:{id:taskToDelete.value.id}},'任务已移到已删除，可随时恢复'))taskToDelete.value=null}

const approvals=computed(()=>store.state.projects.filter(projectActive).flatMap(p=>store.catalog.gates.filter(g=>g.after.every(id=>p.nodes[id].status==='COMPLETED')&&!validApproval(p,g)).map(g=>({project:p,gate:g}))))
const tasks=computed(()=>store.state.tasks.filter(t=>taskFilter.value==='DELETED'?!!t.deletedAt:!t.deletedAt&&(taskFilter.value==='ALL'||t.status===taskFilter.value)))
const taskTabs=[{id:'ALL',name:'全部任务'},{id:'BLOCKED',name:'等待处理'},{id:'COMPLETED',name:'检查完成'},{id:'DELETED',name:'已删除'}]
const income=computed(()=>store.state.ledger.filter(e=>e.kind==='income').reduce((s,e)=>s+e.amount,0)),cost=computed(()=>store.state.ledger.filter(e=>e.kind==='cost').reduce((s,e)=>s+e.amount,0))
const tools=[{name:'ComfyUI',icon:'Workflow',description:'节点式图像、视频与声音素材工作流',kind:'生成式素材'},{name:'FFmpeg / ffprobe',icon:'Film',description:'转码、合成、媒体参数与技术检查',kind:'媒体处理'},{name:'Remotion',icon:'PanelsTopLeft',description:'程序化图文、字幕动画与视频模板',kind:'模板渲染'},{name:'OBS / 浏览器录屏',icon:'MonitorPlay',description:'真实操作、窗口、画面与声音采集',kind:'录屏与实测'},{name:'人工剪辑软件',icon:'Scissors',description:'精剪、调色、声音后期与工程交接',kind:'人工编辑'},{name:'抖音 / 小红书',icon:'Send',description:'发布包交付、真实发布状态与数据导入',kind:'平台交付'}]
interface ToolState {label:string;tone:'success'|'warning'|'neutral';detail:string}
function toolState(name:string):ToolState{
 if(name==='ComfyUI'){
  if(!toolProbe.checked)return {label:'检测中',tone:'neutral',detail:'正在读取本机 ComfyUI 就绪状态…'}
  if(toolProbe.comfyFailed)return {label:'检测失败',tone:'warning',detail:'无法读取 ComfyUI 就绪状态，请检查后端服务'}
  const c=comfyReadiness.value,ready=c.templates.filter(t=>t.ready).length
  if(c.online)return {label:'本机已连接',tone:'success',detail:`工作流就绪 ${ready}/${c.templates.length} 个`}
  if(c.enabled)return {label:c.onDemand?'未连接 · 可按需启动':'未连接',tone:'warning',detail:c.message||(c.onDemand?'提交任务后启动 ComfyUI 并检查模型。':'本机 ComfyUI 未启动或不可达。')}
  return {label:'未接入',tone:'neutral',detail:c.message||'未登记工作流模板'}
 }
 if(name==='FFmpeg / ffprobe'){
  if(!toolProbe.checked)return {label:'检测中',tone:'neutral',detail:'正在检测本机媒体工具…'}
  if(toolProbe.videoPostFailed||!videoPostReadiness.value)return {label:'检测失败',tone:'warning',detail:'无法读取媒体工具就绪状态，请检查后端服务'}
  const f=videoPostReadiness.value.ffmpeg,g=videoPostReadiness.value.ffprobe
  if(f?.available&&g?.available)return {label:'本机可用',tone:'success',detail:[f.version,g.version].filter(Boolean).join(' / ')||'转码、合成与媒体探测可用'}
  if(f?.available||g?.available)return {label:'部分可用',tone:'warning',detail:!f?.available?(f?.message??'FFmpeg 不可用'):(g?.message??'FFprobe 不可用')}
  return {label:'不可用',tone:'warning',detail:f?.message??g?.message??'未检测到本机 FFmpeg / ffprobe'}
 }
 if(name==='OBS / 浏览器录屏')return {label:'人工流程',tone:'neutral',detail:'按录制规范人工采集，完成后上传素材'}
 if(name==='人工剪辑软件')return {label:'人工流程',tone:'neutral',detail:'按交付要求人工剪辑，回传工程与成片'}
 if(name==='Remotion'){
  if(!toolProbe.checked)return {label:'检测中',tone:'neutral',detail:'正在读取 Remotion 就绪状态…'}
  if(toolProbe.remotionFailed)return {label:'检测失败',tone:'warning',detail:'无法读取 Remotion 就绪状态，请检查后端服务'}
  const r=remotionReadiness.value
  if(!r)return {label:'未配置',tone:'neutral',detail:'未在 model.local 中启用 Remotion'}
  if(!r.enabled)return {label:'未配置',tone:'neutral',detail:r.message||'未在 model.local 中启用 Remotion'}
  if(r.available)return {label:'本机可用',tone:'success',detail:`模板 ${r.templates?.length??0} 个${r.remotionVersion?` · Remotion ${r.remotionVersion}`:''}`}
  return {label:'未就绪',tone:'warning',detail:r.message||'Remotion 配置未就绪'}
 }
 return {label:'未接入',tone:'neutral',detail:'当前仅支持发布包交付与人工登记，不自动发布'}
}
const filteredIdeas=computed(()=>{const q=query.value.trim().toLowerCase();return store.state.ideas.filter(i=>!q||i.text.toLowerCase().includes(q))})
async function capture(){if(await store.command({type:'ADD_IDEA',payload:{text:idea.value}},'已存入灵感收件箱'))idea.value=''}
async function fromIdea(text:string){const id=uid('project');if(await store.command({type:'CREATE_PROJECT',payload:{id,title:text.slice(0,28),brief:text,template:'SCREENCAST'}},'已创建作品，选题立项仍需你确认'))router.push('/projects/'+id+'?node=N08')}
const platformNames:Record<string,string>={DOUYIN:'抖音',XIAOHONGSHU:'小红书'}
const platformName=(id:string)=>platformNames[id]??id
async function approve(projectId:string,gateId:string,platform?:string){const p=store.state.projects.find(p=>p.id===projectId)!,g=store.catalog.gates.find(g=>g.id===gateId)!;await store.command({type:'APPROVE_GATE',payload:{projectId,gateId,platform,fingerprint:fingerprint(p,g,platform)}},platform?`${platformName(platform)}平台已确认`:'当前版本已确认')}
type CatalogNode=NodeDefinition&{executorKind?:string}
function openLibraryUpload(){libraryRef.value?.openUpload()}
function responsibleNodes(agentId:string){return (store.catalog.nodes as CatalogNode[]).filter(node=>node.agentRole===agentId)}
const agentUnits=computed(()=>[...new Set(store.catalog.agents.map(a=>a.workUnit))])
function agentsInUnit(unit:string){return store.catalog.agents.filter(a=>a.workUnit===unit)}
function triggerSummary(agent:{id:string}){
 const nodes=responsibleNodes(agent.id),notes:string[]=[]
 if(agent.id==='PRODUCER')notes.push('同时作为协作主管，使用角色模型配置负责统筹')
 if(agent.id==='QUALITY')notes.push('同时作为独立评审，使用角色模型配置给出评审结论')
 if(nodes.length)notes.push('在负责的作品节点点击「启动 Agent 协作」后由主管委派')
 if(nodes.some(node=>node.executorKind&&node.executorKind!=='AGENT'))notes.push('负责节点含人工、工具或外部执行环节，专家仅交付方案或检查清单')
 notes.push('任意节点协作中可选为会诊专家（最多 6 位，串行执行）')
 return notes.join('；')
}
</script>
<template>
 <div :class="['page-content','hub-page','hub-'+section]">
  <header class="page-heading hub-heading">
   <div class="hub-heading-title">
    <span class="page-eyebrow">{{current.eyebrow}}</span>
    <h1>{{current.title}}<span class="heading-dot">.</span></h1>
    <p>{{current.subtitle}}</p>
   </div>
   <button v-if="section==='library'" class="btn primary hub-head-action" @click="openLibraryUpload"><Icon name="Upload" :size="16"/>上传素材</button>
   <button v-if="section==='settings'" class="btn primary hub-head-action" @click="store.exportState()"><Icon name="Download" :size="16"/>导出工作区</button>
  </header>

  <template v-if="section==='ideas'">
   <div class="idea-toolbar">
    <div class="idea-toolbar-info"><span class="count-label">{{store.state.ideas.length}}</span><span>条已收下的想法</span></div>
    <div class="inline-search">
     <Icon name="Search" :size="16"/>
     <input v-model="query" placeholder="搜索灵感内容" aria-label="搜索灵感">
     <button v-if="query" type="button" class="search-clear" aria-label="清空搜索" @click="query=''"><Icon name="X" :size="15"/></button>
    </div>
   </div>
   <section class="idea-composer">
    <span class="idea-composer-icon" aria-hidden="true"><Icon name="Lightbulb" :size="20"/></span>
    <textarea v-model="idea" placeholder="一个问题、一段经历，或者一个还没想清楚的念头……" rows="3" maxlength="2000"/>
    <div class="idea-composer-actions">
     <span class="muted small">{{idea.length}} / 2000 · 仅保存，不调用模型</span>
     <button type="button" class="btn primary" :disabled="!idea.trim()" @click="capture"><Icon name="Plus" :size="16"/>收下这个想法</button>
    </div>
   </section>
   <div class="idea-list">
    <article v-for="i in filteredIdeas" :key="i.id">
     <span class="idea-marker" aria-hidden="true"><Icon name="Sparkles" :size="17"/></span>
     <div><p>{{i.text}}</p><small class="muted">{{new Date(i.createdAt).toLocaleString('zh-CN')}}</small></div>
     <button type="button" class="btn" @click="fromIdea(i.text)">以此开始<Icon name="ArrowUpRight" :size="15"/></button>
    </article>
    <div v-if="!store.state.ideas.length" class="empty-state small-empty">
     <span class="empty-icon" aria-hidden="true"><Icon name="Inbox" :size="26"/></span>
     <h3>给下一个好想法，留个位置</h3>
     <p>在上方写下第一条灵感，它会一直保存在这里。</p>
    </div>
    <div v-else-if="!filteredIdeas.length" class="empty-state small-empty">
     <span class="empty-icon" aria-hidden="true"><Icon name="FolderSearch" :size="26"/></span>
     <h3>没有匹配的灵感</h3>
     <p>换个关键词，或清空搜索查看全部想法。</p>
     <button type="button" class="btn" @click="query=''"><Icon name="RotateCcw" :size="15"/>清空搜索</button>
    </div>
   </div>
  </template>

  <template v-else-if="section==='workflow'">
   <section class="workflow-context">
    <label>流程所属作品
     <select aria-label="流程所属作品" :value="selectedProject?.id??''" @change="workflowProject(($event.target as HTMLSelectElement).value)">
      <option value="">通用流程 · 先查看节点说明</option>
      <optgroup label="我的作品"><option v-for="p in store.state.projects.filter(p=>!p.sample)" :key="p.id" :value="p.id">{{p.title}}</option></optgroup>
      <optgroup label="示例作品"><option v-for="p in store.state.projects.filter(p=>p.sample)" :key="p.id" :value="p.id">{{p.title}} · 示例</option></optgroup>
     </select>
    </label>
    <div class="workflow-context-copy">
     <b>{{selectedProject?'正在查看：'+selectedProject.title:'当前是通用流程，不属于任何作品'}}</b>
     <p>{{selectedProject?'点图查看依赖。通过详情按钮或下方列表进入编辑。':'点图查看节点说明。选择作品后可查看进度。'}}</p>
     <p v-if="selectedProject?.workflow" class="workflow-context-flow">固定工作流：{{selectedProject.workflow.name}} · v{{selectedProject.workflow.version}}（{{selectedProject.workflow.steps.length}} 个步骤）。专业步骤前置材料在作品工作台内按依赖图处理。</p>
    </div>
    <button type="button" class="btn" @click="emit('create')"><Icon name="Plus" :size="15"/>新建作品</button>
   </section>
   <ProductionMonitor :catalog="store.catalog" :project="selectedProject" :selected-id="selectedWorkflowNode?.id??''" @select="selectWorkflowNode">
    <div v-if="selectedWorkflowNode" class="workflow-node-preview">
     <span class="badge neutral">{{selectedWorkflowNode.id}} · 节点说明</span>
     <h2>{{selectedWorkflowNode.name}}</h2>
     <p>{{selectedWorkflowNode.inputDescription}}</p>
     <p><b>完成标准：</b>{{selectedWorkflowNode.acceptanceCriteria}}</p>
     <p v-if="selectedProject?.workflow&&selectedWorkflowSteps.length" class="workflow-node-prereq"><b>此节点的工作流步骤：</b><span v-for="item in selectedWorkflowSteps" :key="item.step.id" class="workflow-node-step">{{item.step.name}}（{{item.component?componentKindNames[item.component.kind]:''}} · {{workflowStatusNames[item.status]}}）</span><template v-if="selectedWorkflowNode.id==='N28'"> 配音工作台入口保持原样。</template><template v-else-if="selectedWorkflowNode.id==='N27'"> 动态画面沿用画面抽卡入口，只使用动态镜头。</template></p>
     <button type="button" class="btn primary" :disabled="!selectedProject" @click="openWorkflowNode(selectedWorkflowNode.id)">{{selectedProject?'在所选作品中打开此节点':'先在上方选择作品'}}</button>
    </div>
   </ProductionMonitor>
   <div class="filter-bar workflow-filter-bar">
    <span class="muted small">{{responsibilityCounts.A}} 个可独立执行 · {{responsibilityCounts.B}} 个人机协作 · {{responsibilityCounts.C}} 个人工主导</span>
    <div class="workflow-filters">
     <select class="filter-select" aria-label="流程阶段" :value="stageFilter" @change="router.replace({query:{...route.query,stage:($event.target as HTMLSelectElement).value||undefined}})">
      <option value="">全部阶段</option>
      <option v-for="(name,id) in stages" :key="id" :value="id">{{name}}</option>
     </select>
     <div class="inline-search">
      <Icon name="Search" :size="15"/>
      <input v-model="query" placeholder="搜索节点或编号" aria-label="搜索流程节点">
      <button v-if="query" type="button" class="search-clear" aria-label="清空节点搜索" @click="query=''"><Icon name="X" :size="15"/></button>
     </div>
    </div>
   </div>
   <div class="workflow-stage" v-for="(name,id) in stages" :key="id" v-show="filteredNodes.some(n=>n.stage===id)">
    <div class="workflow-stage-heading"><span>{{name}}</span><small>{{filteredNodes.filter(n=>n.stage===id).length}} 个节点</small></div>
    <button type="button" class="workflow-row" v-for="node in filteredNodes.filter(n=>n.stage===id)" :key="node.id" @click="openWorkflowNode(node.id)"><code>{{node.id}}</code><b>{{node.name}}</b><span>{{selectedProject?statusNames[selectedProject.nodes[node.id].status]:node.responsibility==='A'?'条件明确可自动执行':node.responsibility==='B'?'人机协作':'人工主导'}}</span><small>{{store.catalog.agents.find(a=>a.id===node.agentRole)?.name}}</small><Icon name="ArrowUpRight" :size="16"/></button>
   </div>
   <div v-if="!filteredNodes.length" class="empty-state workflow-empty">
    <span class="empty-icon" aria-hidden="true"><Icon name="FolderSearch" :size="26"/></span>
    <h2>没有匹配的节点</h2>
    <p>试试其他阶段或关键词，也可以清除筛选查看全部节点。</p>
    <button v-if="hasNodeFilter" type="button" class="btn" @click="clearNodeFilters"><Icon name="RotateCcw" :size="15"/>清除筛选</button>
   </div>
  </template>

  <template v-else-if="section==='agents'">
   <div class="info-strip"><Icon name="Info"/><span>当前是 {{agentCount}} 个角色的目录与模型继承配置，独立专家包已加载到真实协作运行服务。当前使用测试模型（默认）验证执行链路；专业能力尚未通过领域验收。</span></div>
   <section class="agent-runtime-explainer">
    <h2>这些角色现在如何工作？</h2>
    <p>Java 固定业务输入与模型配置 → LangGraph 调度 → Deep Agents 主管通过 task 委派专家 → 专家读取独立 Skill、知识与输入 → 提交候选 → 独立评审 → 返工或等待你采纳。</p>
    <p>协作运行页保存实际工具调用、候选版本、评审和交接记录。{{agentCount}} 个专家包已配置；领域专业能力仍需真实模型与人工样本评估。付费模型默认关闭，真实调用须服务端显式授权白名单；ComfyUI、MiMo 配音等独立工具入口已提供，专用远程媒体 Worker 仍需另行部署配置。</p>
    <a class="text-link" href="/guides/agent-runtime.md" target="_blank" rel="noopener">阅读实际代码与完整协作设计<Icon name="ArrowUpRight" :size="14"/></a>
   </section>
   <section class="agent-unit" v-for="unit in agentUnits" :key="unit">
    <div class="section-heading"><h2>{{unit}}<span class="count-label">{{agentsInUnit(unit).length}}</span></h2></div>
    <div class="agent-grid">
     <article v-for="agent in agentsInUnit(unit)" :key="agent.id" class="agent-card">
      <div class="agent-card-head">
       <span class="agent-avatar"><Icon name="Bot" :size="21"/></span>
       <div class="agent-card-title"><h3>{{agent.name}}</h3><small class="muted">{{agent.id}}</small></div>
      </div>
      <p class="agent-responsibility">{{agent.responsibility}}</p>
      <div class="agent-nodes">
       <span class="agent-meta-label">负责节点</span>
       <div v-if="responsibleNodes(agent.id).length" class="agent-node-list"><span v-for="node in responsibleNodes(agent.id)" :key="node.id" class="agent-node-chip" :title="node.name">{{node.id}} {{node.name}}</span></div>
       <small v-else class="muted agent-none">无固定负责节点，可作为会诊专家参与协作</small>
      </div>
      <div class="agent-trigger">
       <span class="agent-meta-label">触发方式</span>
       <p>{{triggerSummary(agent)}}</p>
      </div>
      <div class="agent-model">
       <ModelDefaultSelect scope="AGENT" :agent-id="agent.id" label="角色默认模型"/>
       <label>语言能力单独覆盖<select :value="store.state.agentBindings[agent.id]?.TEXT_REASONING??''" @change="store.command({type:'SET_BINDING',payload:{scope:'AGENT',agentId:agent.id,capability:'TEXT_REASONING',modelId:($event.target as HTMLSelectElement).value}},'Agent 默认模型已保存')"><option value="">继承全局默认</option><option v-for="m in store.state.models.filter(m=>m.capabilities.includes('TEXT_REASONING'))" :key="m.id" :value="m.id">{{m.name}}</option></select></label>
      </div>
     </article>
    </div>
   </section>
  </template>

  <template v-else-if="section==='tools'">
   <div class="info-strip">
    <Icon name="Laptop"/>
    <span>本机 ComfyUI：{{ toolState('ComfyUI').label }}；工作流就绪 {{ comfyReadiness.templates.filter(t=>t.ready).length }} 个。工具状态由服务端检测，可随时重新检测。</span>
    <button type="button" class="text-link tool-refresh" :disabled="toolProbe.loading" @click="refreshToolReadiness">{{toolProbe.loading?'检测中…':'重新检测'}}</button>
   </div>
   <div class="info-strip"><Icon name="Info"/><span>「人工流程」按规范人工制作后导入；「未接入」的环节不提供自动执行入口，可先导出制作包或手工上传结果。</span></div>
   <div class="tools-grid">
    <article class="tool-card" v-for="tool in tools" :key="tool.name">
     <div class="tool-top">
      <span class="tool-icon"><Icon :name="tool.icon" :size="24"/></span>
      <span :class="['badge',toolState(tool.name).tone]">{{toolState(tool.name).label}}</span>
     </div>
     <span class="muted small tool-kind">{{tool.kind}}</span>
     <h2>{{tool.name}}</h2>
     <p>{{tool.description}}</p>
     <small class="tool-state-detail">{{toolState(tool.name).detail}}</small>
     <a class="text-link" href="/guides/external-integration.md" target="_blank" rel="noopener">查看接入说明<Icon name="ArrowUpRight" :size="15"/></a>
    </article>
   </div>
  </template>

  <template v-else-if="section==='approvals'">
   <div class="approval-list">
    <article v-for="item in approvals" :key="item.project.id+item.gate.id" class="approval-card">
     <span class="approval-step">{{item.gate.id}}</span>
     <div class="approval-body">
      <div class="flex-line"><h2>{{item.gate.name}}</h2><span v-if="item.project.sample" class="badge neutral">示例</span></div>
      <p>{{item.project.title}}</p>
      <small>{{item.gate.decision}}</small>
     </div>
     <div class="approval-actions">
      <RouterLink class="btn" :to="'/projects/'+item.project.id+'?gate='+item.gate.id">打开材料</RouterLink>
      <template v-if="item.gate.scope==='PLATFORM'"><button v-for="p in item.project.platforms" :key="p" class="btn primary" :disabled="validApproval(item.project,item.gate,p)" @click="approve(item.project.id,item.gate.id,p)"><Icon name="Check" :size="15"/>{{platformName(p)}}{{validApproval(item.project,item.gate,p)?'已确认':'确认'}}</button></template>
      <button v-else class="btn primary" @click="approve(item.project.id,item.gate.id)"><Icon name="Check" :size="15"/>确认当前版本</button>
     </div>
    </article>
    <div v-if="!approvals.length" class="empty-state">
     <span class="empty-icon" aria-hidden="true"><Icon name="CheckCheck" :size="28"/></span>
     <h2>暂时没有待拍板事项</h2>
     <p>完成对应阶段的材料后，确认请求会出现在这里。</p>
    </div>
   </div>
   <div class="gate-explainer">
    <h2>你的六个关键决定</h2>
    <div class="gate-list"><span v-for="g in store.catalog.gates" :key="g.id"><small>{{g.id}}</small>{{g.name}}</span></div>
   </div>
  </template>

  <template v-else-if="section==='tasks'">
   <div class="info-strip"><Icon name="GitBranch"/><span>下面保留制作计划检查记录。真实 Agent 执行、评审与产物版本在协作运行中查看。</span><RouterLink class="text-link" to="/runs">打开协作运行<Icon name="ArrowUpRight" :size="14"/></RouterLink></div>
   <div class="filter-bar task-filter-bar">
    <div class="segmented" role="group" aria-label="筛选任务">
     <button v-for="f in taskTabs" :key="f.id" type="button" :class="{selected:taskFilter===f.id}" :aria-pressed="taskFilter===f.id" @click="taskFilter=f.id">{{f.name}}</button>
    </div>
    <span class="muted small task-note">只有实际操作产生的任务会出现在这里</span>
   </div>
   <div class="task-list">
    <article v-for="task in tasks" :key="task.id">
     <span :class="['task-status-icon',task.status]"><Icon :name="task.status==='BLOCKED'?'CirclePause':'CheckCircle2'" :size="20"/></span>
     <div class="task-body">
      <h3>{{task.title}}<span :class="['badge',task.status==='BLOCKED'?'warning':'success']">{{task.status==='BLOCKED'?'等待处理':'检查完成'}}</span></h3>
      <p>{{task.detail}}</p>
      <small>{{store.state.projects.find(p=>p.id===task.projectId)?.title}} · {{new Date(task.createdAt).toLocaleString('zh-CN')}}</small>
     </div>
     <div class="task-actions">
      <button v-if="task.deletedAt" type="button" class="btn" @click="store.command({type:'RESTORE_TASK',payload:{id:task.id}},'任务已恢复')"><Icon name="RotateCcw" :size="15"/>恢复任务</button>
      <button v-else type="button" class="icon-btn danger-text" :aria-label="'删除任务：'+task.title" @click="taskToDelete=task"><Icon name="Trash2" :size="17"/></button>
      <RouterLink v-if="!task.deletedAt" class="icon-btn" :to="'/projects/'+task.projectId+(task.nodeId?'?node='+task.nodeId:'')" aria-label="返回任务节点"><Icon name="ArrowUpRight" :size="17"/></RouterLink>
     </div>
    </article>
    <div v-if="!tasks.length" class="empty-state">
     <span class="empty-icon" aria-hidden="true"><Icon name="ListTodo" :size="28"/></span>
     <h2>{{taskFilter==='DELETED'?'没有已删除任务':'制作记录，会在这里发生'}}</h2>
     <p>在作品中点击“检查下一步”或“自动推进”，查看真实的前提检查结果。</p>
     <RouterLink class="btn" to="/projects">返回作品</RouterLink>
    </div>
   </div>
  </template>

  <template v-else-if="section==='library'"><AssetLibrary ref="libraryRef"/></template>

  <template v-else-if="section==='business'">
   <div class="business-summary">
    <div><span>已记录收入</span><strong>¥{{income.toFixed(2)}}</strong></div>
    <div><span>已记录成本</span><strong>¥{{cost.toFixed(2)}}</strong></div>
    <div><span>记录净额</span><strong>¥{{(income-cost).toFixed(2)}}</strong></div>
   </div>
   <div class="info-strip"><Icon name="Info"/><span>这里仅统计你实际登记的账目，不包含未登记的模型费用。咨询和播放量不会自动计为收入。</span></div>
   <form class="ledger-form" @submit.prevent="store.command({type:'ADD_LEDGER',payload:{...entry}},'账目已记录')">
    <label>项目说明<input v-model="entry.label" placeholder="例如：本月配音服务" required></label>
    <label>类型<select v-model="entry.kind"><option value="cost">成本</option><option value="income">收入</option></select></label>
    <label>金额（元）<input type="number" v-model.number="entry.amount" required min="0" step="0.01"></label>
    <button class="btn primary"><Icon name="Plus" :size="15"/>记录一笔</button>
   </form>
   <div class="ledger-list">
    <article v-for="e in store.state.ledger" :key="e.id">
     <span :class="['ledger-icon',{income:e.kind==='income'}]"><Icon :name="e.kind==='income'?'ArrowDownLeft':'ArrowUpRight'" :size="18"/></span>
     <div><b>{{e.label}}</b><small>{{new Date(e.createdAt).toLocaleDateString('zh-CN')}}</small></div>
     <strong :class="{positive:e.kind==='income'}">{{e.kind==='income'?'+':'−'}} ¥{{e.amount.toFixed(2)}}</strong>
    </article>
    <p v-if="!store.state.ledger.length" class="empty-copy">还没有账目，从第一笔真实投入开始记录。</p>
   </div>
  </template>

  <template v-else-if="section==='creator-profile'">
   <form class="profile-form form-stack" @submit.prevent="store.command({type:'SAVE_PROFILE',payload:{profile:{...profile}}},'创作档案已保存')">
    <label v-for="[key,label] in profileFields" :key="key">{{label}}<textarea v-model="profile[key]" rows="3" :placeholder="'记录你的'+label+'，不需要一次想清楚。'"/></label>
    <div class="form-hint"><Icon name="Info" :size="16"/><span>此处保存创作档案。项目内的节点产物与阶段确认独立记录。</span></div>
    <button class="btn primary" :disabled="store.saving"><Icon name="Save" :size="16"/>保存创作档案</button>
   </form>
  </template>

  <template v-else>
   <div class="settings-panel">
    <h2>数据与保存</h2>
    <div class="setting-row">
     <div><b>当前保存方式</b><p>{{store.connection==='server'?'远端 MySQL 数据库':'数据库未连接，无法保存'}}</p></div>
     <span :class="['badge',store.connection==='server'?'success':'warning']">{{store.connection==='server'?'可用':'不可用'}}</span>
    </div>
    <div class="setting-row">
     <div><b>导出工作区数据</b><p>包含作品、节点、模型档案与记录；不包含素材原件或真实密钥。</p></div>
     <button type="button" class="btn" @click="store.exportState()"><Icon name="Download" :size="15"/>导出 JSON</button>
    </div>
    <div class="setting-row">
     <div><b>后端连接</b><p>API 默认 127.0.0.1:8088，通过 Vite 代理。启动服务后刷新页面重新连接。</p></div>
     <span class="badge neutral">{{store.connection==='server'?'已连接':'未连接'}}</span>
    </div>
   </div>
   <div class="settings-panel">
    <h2>当前版本 · 0.2</h2>
    <p>已实现全流程管理、模型档案与四级绑定、人工产物、版本依赖、阶段确认、任务前提检查、素材上传和基础账目。</p>
    <p>已增加 LangGraph + Deep Agents 真实协作、独立 Skill 与知识、评审返工、持久检查点和人工采纳。模型默认使用测试模式，真实调用须服务端显式授权白名单且尚未完成供应商验收；本机 ComfyUI 连接器、配音工作台、视觉特效与视频后期合成已提供独立入口，远程媒体 Worker、真实平台发布与指标读取尚未接入。</p>
    <a class="text-link" href="/guides/external-integration.md" target="_blank" rel="noopener">阅读外部接入说明<Icon name="ArrowUpRight" :size="15"/></a>
   </div>
  </template>

  <Dialog :open="!!taskToDelete" title="删除这条任务记录？" @close="taskToDelete=null">
   <p>“{{taskToDelete?.title}}”将移到已删除列表，可以恢复。作品、节点产物与素材不会删除。</p>
   <div class="dialog-actions"><button type="button" class="btn" @click="taskToDelete=null">保留任务</button><button type="button" class="btn primary" :disabled="store.saving" @click="deleteTask">删除任务记录</button></div>
  </Dialog>
 </div>
</template>
<style scoped>
.hub-page{--bg:#F4F6FA;--ink:#18213D;--surface:#fff;--muted:#596781;--line:#DFE5F0;--accent:#5146E5;--soft:#EEEDFF;--green:#08775D;--radius:14px;max-width:1440px;margin:auto;padding-top:18px;padding-bottom:56px;font-size:14px;color:#2B3350;min-width:0}

/* 页头与通用控件 */
.hub-page .hub-heading{display:flex;align-items:flex-end;justify-content:space-between;gap:10px 16px;flex-wrap:wrap;margin-bottom:18px}
.hub-page.hub-workflow{padding-top:10px}
.hub-page.hub-workflow .hub-heading{margin-bottom:12px;align-items:center}
.hub-page.hub-workflow .hub-heading h1{margin:2px 0 4px;font-size:25px}
.hub-page .hub-heading-title{flex:1 1 320px;min-width:0}
.hub-page .page-eyebrow{display:block;margin-bottom:2px;font-size:12px;font-weight:600;line-height:1.5;letter-spacing:.06em;color:#6D66C9}
.hub-page .hub-heading h1{margin:4px 0 6px;font-size:26px;line-height:1.28;letter-spacing:-.02em;font-weight:650;color:var(--ink);overflow-wrap:anywhere}
.hub-page .hub-heading p{margin:0;max-width:72ch;font-size:14px;line-height:1.6;color:var(--muted)}
.hub-page .heading-dot{color:var(--accent);margin-left:2px}
.hub-page .hub-head-action{flex:none;min-height:42px;padding:0 18px;border-radius:11px}
.hub-page .btn{display:inline-flex;align-items:center;justify-content:center;gap:7px;min-height:40px;padding:0 15px;border:1px solid #DCE1EC;border-radius:10px;background:#fff;color:#2B3350;font-size:14px;font-weight:600;line-height:1.2;white-space:nowrap;text-decoration:none;transition:background .15s ease,border-color .15s ease,box-shadow .15s ease}
.hub-page .btn:hover:not(:disabled){background:#F5F6FB;border-color:#C7CDDE;transform:none}
.hub-page .btn.primary{background:var(--accent);border-color:var(--accent);color:#fff;box-shadow:0 4px 12px rgba(81,70,229,.2)}
.hub-page .btn.primary:hover:not(:disabled){background:#4338D1;border-color:#4338D1}
.hub-page .btn.primary:disabled{box-shadow:none}
.hub-page .btn:disabled{opacity:.5}
.hub-page .btn:focus-visible{outline:2px solid var(--accent);outline-offset:2px}
.hub-page .icon-btn{display:inline-flex;align-items:center;justify-content:center;flex:none;width:36px;height:36px;padding:0;border:0;border-radius:9px;background:transparent;color:#596781;transition:background .15s ease,color .15s ease}
.hub-page .icon-btn:hover{background:#EEF1F7;color:var(--ink)}
.hub-page .icon-btn.danger-text{color:#B0463C}
.hub-page .icon-btn.danger-text:hover{background:#FFF1EE;color:#9A3A2A}
.hub-page .icon-btn:focus-visible{outline:2px solid var(--accent);outline-offset:2px}
.hub-page .text-link{display:inline-flex;align-items:center;gap:5px;padding:0;border:0;border-radius:4px;background:none;font-size:13px;font-weight:600;line-height:1.5;color:var(--accent);text-decoration:none;cursor:pointer}
.hub-page .text-link:hover{color:#3B30C7;text-decoration:underline}
.hub-page .text-link:focus-visible{outline:2px solid var(--accent);outline-offset:2px}
.hub-page .badge{display:inline-flex;align-items:center;gap:4px;padding:3px 9px;border-radius:999px;font-size:12px;font-weight:600;line-height:1.45;white-space:nowrap}
.hub-page .badge.neutral{background:#EEF1F7;color:#46526E}
.hub-page .badge.success{background:#E4F5EE;color:var(--green)}
.hub-page .badge.warning{background:#FFF3E0;color:#8A5210}
.hub-page .muted{color:#6B7387}
.hub-page .small{font-size:12px}
.hub-page .count-label{display:inline-flex;align-items:center;justify-content:center;min-width:24px;padding:1px 8px;border-radius:999px;background:#ECEEF6;color:#46526E;font-size:12px;font-weight:600;line-height:1.5;font-variant-numeric:tabular-nums}
.hub-page .info-strip{display:flex;align-items:flex-start;gap:8px;flex-wrap:wrap;margin-bottom:16px;padding:11px 14px;border:1px solid #E1E6F3;border-radius:12px;background:#F1F3FA;font-size:13px;line-height:1.65;color:#46526E}
.hub-page .info-strip>svg{flex:none;margin-top:2px;color:var(--accent)}
.hub-page .info-strip>span{flex:1 1 260px;min-width:0;overflow-wrap:anywhere}
.hub-page .info-strip>.text-link{flex:none;margin-left:auto;white-space:nowrap}
.hub-page .empty-state{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:8px;padding:44px 20px;text-align:center;color:#6B7387}
.hub-page .empty-icon{display:grid;place-items:center;width:56px;height:56px;margin-bottom:4px;border-radius:16px;background:var(--soft);color:var(--accent)}
.hub-page .empty-state h2,.hub-page .empty-state h3{margin:0;font-size:18px;font-weight:650;line-height:1.4;color:var(--ink)}
.hub-page .empty-state h3{font-size:16px}
.hub-page .empty-state p{max-width:46ch;margin:0;font-size:13px;line-height:1.65;color:#6B7387}
.hub-page .empty-state .btn{margin-top:8px}
.hub-page .empty-copy{margin:0;padding:22px 12px;font-size:13px;line-height:1.6;color:#6B7387;text-align:center}
.hub-page .filter-bar{display:flex;align-items:center;justify-content:space-between;gap:10px 16px;flex-wrap:wrap;margin-bottom:14px}
.hub-page .segmented{display:inline-flex;align-items:center;gap:2px;flex-wrap:wrap;padding:4px;border-radius:10px;background:#E8ECF4}
.hub-page .segmented button{border:0;background:transparent;color:#596781;font-size:14px;font-weight:500;line-height:1.4;padding:7px 14px;min-height:36px;border-radius:8px;white-space:nowrap;transition:background .15s ease,color .15s ease,box-shadow .15s ease}
.hub-page .segmented button:hover{color:var(--ink)}
.hub-page .segmented button.selected{background:#fff;color:var(--ink);font-weight:600;box-shadow:0 1px 2px rgba(24,33,61,.1)}
.hub-page .segmented button:focus-visible{outline:2px solid var(--accent);outline-offset:2px}
.hub-page select{min-height:40px;padding:8px 30px 8px 12px;border:1px solid #DCE1EC;border-radius:10px;background:#fff;color:var(--ink);font-size:14px;line-height:1.4}
.hub-page select:focus{outline:none;border-color:var(--accent);box-shadow:0 0 0 3px rgba(81,70,229,.12)}
.hub-page .inline-search{display:flex;align-items:center;gap:6px;width:260px;max-width:100%;min-width:0;padding:0 8px 0 11px;border:1px solid #DCE1EC;border-radius:10px;background:#fff;transition:border-color .15s ease,box-shadow .15s ease}
.hub-page .inline-search:focus-within{border-color:var(--accent);box-shadow:0 0 0 3px rgba(81,70,229,.12)}
.hub-page .inline-search>svg{flex:none;color:#7A84A0}
.hub-page .inline-search input{flex:1;min-width:0;min-height:38px;margin:0;padding:6px 0;border:0;border-radius:0;background:transparent;outline:none;box-shadow:none;font-size:14px;line-height:1.5;color:var(--ink)}
.hub-page .inline-search input:focus{outline:none;border-color:transparent;box-shadow:none}
.hub-page .inline-search input::placeholder{color:#8A93A8}
.hub-page .search-clear{display:grid;place-items:center;flex:none;width:30px;height:30px;padding:0;border:0;border-radius:8px;background:transparent;color:#6B7387}
.hub-page .search-clear:hover{background:#EEF1F7;color:var(--ink)}
.hub-page .search-clear:focus-visible{outline:2px solid var(--accent);outline-offset:1px}

/* 灵感收件箱 */
.hub-page .idea-toolbar{display:flex;align-items:center;justify-content:space-between;gap:10px 14px;flex-wrap:wrap;margin-bottom:12px}
.hub-page .idea-toolbar-info{display:inline-flex;align-items:center;gap:8px;font-size:13px;line-height:1.5;color:#596781}
.hub-page .idea-toolbar .inline-search{width:min(280px,100%)}
.hub-page .idea-composer{display:grid;grid-template-columns:40px minmax(0,1fr);gap:4px 12px;align-items:start;margin-bottom:16px;padding:14px 16px 14px 14px;border:1px solid var(--line);border-radius:16px;background:#fff;box-shadow:0 1px 2px rgba(24,33,61,.04);transition:border-color .15s ease,box-shadow .15s ease}
.hub-page .idea-composer:focus-within{border-color:#B7B2F2;box-shadow:0 0 0 3px rgba(81,70,229,.1)}
.hub-page .idea-composer-icon{display:grid;place-items:center;width:40px;height:40px;margin-top:2px;border-radius:11px;background:var(--soft);color:var(--accent)}
.hub-page .idea-composer textarea{width:100%;min-width:0;min-height:82px;margin:0;padding:6px 0 4px;border:0;border-radius:0;background:transparent;outline:none;box-shadow:none;resize:vertical;font-size:16px;line-height:1.7;color:var(--ink)}
.hub-page .idea-composer textarea:focus{outline:none;border-color:transparent;box-shadow:none}
.hub-page .idea-composer textarea::placeholder{color:#8A93A8}
.hub-page .idea-composer-actions{grid-column:2;display:flex;align-items:center;justify-content:space-between;gap:8px 12px;flex-wrap:wrap}
.hub-page .idea-composer-actions .small{font-size:12px;line-height:1.5;color:#7A84A0}
.hub-page .idea-composer .btn{min-height:38px;padding:0 14px}
.hub-page .idea-list{display:flex;flex-direction:column;border:1px solid var(--line);border-radius:16px;background:#fff;box-shadow:0 1px 2px rgba(24,33,61,.04);overflow:hidden}
.hub-page .idea-list article{display:flex;align-items:flex-start;gap:12px;padding:14px 16px;border-bottom:1px solid #EEF1F6;min-width:0;transition:background .15s ease}
.hub-page .idea-list article:last-of-type{border-bottom:0}
.hub-page .idea-list article:hover{background:#FAFBFE}
.hub-page .idea-marker{display:grid;place-items:center;flex:none;width:38px;height:38px;border-radius:11px;background:#FFF5E4;color:#A06A1E}
.hub-page .idea-list article>div{flex:1 1 200px;min-width:0}
.hub-page .idea-list p{margin:0 0 4px;font-size:15px;line-height:1.7;color:var(--ink);white-space:pre-wrap;overflow-wrap:anywhere}
.hub-page .idea-list small{display:block;font-size:12px;line-height:1.5;color:#7A84A0}
.hub-page .idea-list article>.btn{flex:none;align-self:center;min-height:36px;padding:0 12px;font-size:13px}
.hub-page .idea-list .empty-state{border-bottom:0}

/* 制作流程 */
.hub-page .workflow-context{display:flex;align-items:center;gap:10px 16px;flex-wrap:wrap;margin-bottom:12px;padding:12px 16px;border:1px solid var(--line);border-radius:14px;background:#fff;box-shadow:0 1px 2px rgba(24,33,61,.04)}
.hub-page .workflow-context>label{display:flex;flex-direction:column;gap:4px;flex:1 1 230px;max-width:320px;min-width:0;font-size:12px;font-weight:600;line-height:1.5;color:#4B5875}
.hub-page .workflow-context select{width:100%;min-height:38px;padding:7px 30px 7px 12px;border:1px solid #DCE1EC;border-radius:10px;background:#fff;color:var(--ink);font-size:14px;font-weight:500;line-height:1.4}
.hub-page .workflow-context-copy{flex:1 1 260px;min-width:0}
.hub-page .workflow-context-copy b{display:block;font-size:14px;font-weight:600;line-height:1.45;color:var(--ink);overflow-wrap:anywhere}
.hub-page .workflow-context p{margin:2px 0 0;font-size:12.5px;line-height:1.55;color:var(--muted);overflow-wrap:anywhere}
.hub-page .workflow-context .workflow-context-flow{margin-top:3px!important;color:#4B45B8!important}
.hub-page .workflow-context>.btn{flex:none}
.hub-page .workflow-node-preview{margin-bottom:16px;padding:16px 18px;border:1px solid #D5D9F2;border-radius:16px;background:#fff;box-shadow:0 6px 18px rgba(24,33,61,.05);min-width:0}
.hub-page .workflow-node-preview>.badge{background:var(--soft);color:#4036C4}
.hub-page .workflow-node-preview h2{margin:8px 0 6px;font-size:18px;font-weight:650;line-height:1.4;color:var(--ink);overflow-wrap:anywhere}
.hub-page .workflow-node-preview p{margin:4px 0 0;font-size:13px;line-height:1.7;color:#4B5875;overflow-wrap:anywhere}
.hub-page .workflow-node-preview p b{font-weight:600;color:var(--ink)}
.hub-page .workflow-node-prereq{display:flex;align-items:center;gap:6px;flex-wrap:wrap;margin-top:8px!important}
.hub-page .workflow-node-step{display:inline-flex;align-items:center;padding:3px 8px;border-radius:6px;background:#F0F1FA;color:#4B45B8;font-size:12px;line-height:1.5;overflow-wrap:anywhere}
.hub-page .workflow-node-preview>.btn{margin-top:12px;min-height:38px;padding:0 14px}
.hub-page .workflow-filters{display:flex;align-items:center;gap:8px;flex-wrap:wrap;min-width:0}
.hub-page .workflow-filter-bar .small{font-size:13px;line-height:1.5;color:#6B7387}
.hub-page .filter-select{width:140px;min-width:0;min-height:40px;padding:8px 28px 8px 12px;border:1px solid #DCE1EC;border-radius:10px;background:#fff;color:var(--ink);font-size:14px;line-height:1.4}
.hub-page .workflow-filters .inline-search{width:240px}
.hub-page .workflow-stage{margin-bottom:12px;border:1px solid var(--line);border-radius:16px;background:#fff;overflow:hidden;box-shadow:0 1px 2px rgba(24,33,61,.04)}
.hub-page .workflow-stage-heading{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:11px 16px;border-bottom:1px solid #EEF1F6;background:#F8F9FC;font-size:14px;font-weight:650;line-height:1.5;color:var(--ink)}
.hub-page .workflow-stage-heading small{font-size:12px;font-weight:500;color:#6B7387}
.hub-page .workflow-row{display:grid;grid-template-columns:52px minmax(0,1fr) minmax(0,150px) minmax(0,120px) 18px;align-items:center;gap:10px;width:100%;min-height:48px;margin:0;padding:11px 16px;border:0;border-bottom:1px solid #F0F2F7;background:#fff;color:#2B3350;text-align:left;transition:background .12s ease}
.hub-page .workflow-row:last-child{border-bottom:0}
.hub-page .workflow-row:hover{background:#F7F7FF}
.hub-page .workflow-row:focus-visible{outline:2px solid var(--accent);outline-offset:-2px}
.hub-page .workflow-row code{justify-self:start;padding:2px 7px;border-radius:6px;background:#F0EFFF;color:#463CCB;font-family:ui-monospace,SFMono-Regular,Consolas,monospace;font-size:12px;font-weight:600;line-height:1.5;white-space:nowrap}
.hub-page .workflow-row b{min-width:0;font-size:14px;font-weight:600;line-height:1.45;color:var(--ink);overflow-wrap:anywhere}
.hub-page .workflow-row>span{min-width:0;font-size:13px;line-height:1.45;color:#596781;overflow-wrap:anywhere}
.hub-page .workflow-row>small{min-width:0;font-size:13px;line-height:1.45;color:#6B7387;overflow-wrap:anywhere}
.hub-page .workflow-row>svg{justify-self:end;color:#98A1B8}
.hub-page .workflow-row:hover>svg{color:var(--accent)}
.hub-page .workflow-empty{margin-top:4px;border:1px dashed #C9D1E3;border-radius:16px;background:#FAFBFE}
/* Agent 团队 */
.hub-page .agent-runtime-explainer{margin:0 0 20px;padding:16px 18px;border:1px solid var(--line);border-radius:16px;background:#fff;box-shadow:0 1px 2px rgba(24,33,61,.04);min-width:0}
.hub-page .agent-runtime-explainer h2{margin:0 0 6px;font-size:16px;font-weight:650;line-height:1.4;color:var(--ink)}
.hub-page .agent-runtime-explainer p{margin:4px 0 0;max-width:96ch;font-size:13px;line-height:1.75;color:#4B5875;overflow-wrap:anywhere}
.hub-page .agent-runtime-explainer .text-link{margin-top:10px}
.hub-page .agent-unit{margin-top:20px;min-width:0}
.hub-page .agent-unit .section-heading{display:flex;align-items:center;justify-content:space-between;gap:10px;margin-bottom:10px}
.hub-page .agent-unit .section-heading h2{display:flex;align-items:center;gap:8px;margin:0;font-size:16px;font-weight:650;line-height:1.4;color:var(--ink)}
.hub-page .agent-grid{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:14px}
.hub-page .agent-card{display:flex;flex-direction:column;min-width:0;padding:16px 16px 14px;border:1px solid var(--line);border-radius:16px;background:#fff;box-shadow:0 1px 2px rgba(24,33,61,.04);transition:border-color .15s ease,box-shadow .15s ease}
.hub-page .agent-card:hover{border-color:#C9D0E4;box-shadow:0 8px 22px rgba(24,33,61,.06)}
.hub-page .agent-card-head{display:flex;align-items:center;gap:10px;min-width:0}
.hub-page .agent-avatar{display:grid;place-items:center;flex:none;width:40px;height:40px;border-radius:11px;background:var(--soft);color:var(--accent)}
.hub-page .agent-card-title{min-width:0}
.hub-page .agent-card-head h3{margin:0;font-size:15px;font-weight:650;line-height:1.4;color:var(--ink);overflow-wrap:anywhere}
.hub-page .agent-card-head small{display:block;margin-top:1px;font-family:ui-monospace,SFMono-Regular,Consolas,monospace;font-size:12px;font-weight:500;line-height:1.45;color:#7A84A0;overflow-wrap:anywhere}
.hub-page .agent-responsibility{margin:10px 0 12px;min-height:0;font-size:13px;line-height:1.65;color:#4B5875;overflow-wrap:anywhere}
.hub-page .agent-nodes,.hub-page .agent-trigger{margin-bottom:10px;min-width:0}
.hub-page .agent-meta-label{display:block;margin-bottom:5px;font-size:12px;font-weight:600;line-height:1.5;letter-spacing:.02em;color:#6B7387}
.hub-page .agent-node-list{display:flex;flex-wrap:wrap;gap:5px;min-width:0}
.hub-page .agent-node-chip{max-width:100%;padding:2px 8px;border-radius:6px;background:#F1F3F9;color:#46526E;font-size:12px;line-height:1.55;overflow-wrap:anywhere}
.hub-page .agent-none{display:block;font-size:12px;line-height:1.6;color:#7A84A0}
.hub-page .agent-trigger p{margin:0;min-height:0;font-size:13px;line-height:1.65;color:#596781;overflow-wrap:anywhere}
.hub-page .agent-model{display:grid;gap:8px;margin-top:auto;padding-top:12px;border-top:1px solid #EEF1F6;min-width:0}
.hub-page .agent-model :deep(.default-model-field){display:flex;flex-direction:column;gap:6px;margin:0;min-width:0;font-size:12px;font-weight:600;line-height:1.5;color:#6B7387}
.hub-page .agent-model :deep(.default-model-field select){width:100%;min-width:0;min-height:38px;padding:8px 28px 8px 10px;border:1px solid #DCE1EC;border-radius:9px;background:#fff;color:var(--ink);font-size:13px;font-weight:500;line-height:1.4}
.hub-page .agent-model :deep(.default-model-field small){font-size:12px;font-weight:400;line-height:1.6;color:#7A84A0}
.hub-page .agent-model>label{display:flex;flex-direction:column;gap:6px;margin:0;min-width:0;font-size:12px;font-weight:600;line-height:1.5;color:#6B7387}
.hub-page .agent-model>label>select{width:100%;min-width:0;min-height:38px;padding:8px 28px 8px 10px;border:1px solid #DCE1EC;border-radius:9px;background:#fff;color:var(--ink);font-size:13px;font-weight:500;line-height:1.4}

/* 工具与环境 */
.hub-page .tools-grid{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:14px}
.hub-page .tool-card{display:flex;flex-direction:column;align-items:stretch;min-width:0;padding:16px 18px;border:1px solid var(--line);border-radius:16px;background:#fff;box-shadow:0 1px 2px rgba(24,33,61,.04);transition:border-color .15s ease,box-shadow .15s ease}
.hub-page .tool-card:hover{border-color:#C9D0E4;box-shadow:0 8px 22px rgba(24,33,61,.06)}
.hub-page .tool-top{display:flex;align-items:flex-start;justify-content:space-between;gap:10px;margin-bottom:14px}
.hub-page .tool-icon{display:grid;place-items:center;flex:none;width:44px;height:44px;border-radius:12px;background:var(--soft);color:var(--accent)}
.hub-page .tool-kind{display:block;margin-bottom:4px;font-size:12px;font-weight:600;line-height:1.5;letter-spacing:.02em;color:#6B7387}
.hub-page .tool-card h2{margin:0 0 6px;font-size:17px;font-weight:650;line-height:1.4;color:var(--ink);overflow-wrap:anywhere}
.hub-page .tool-card p{flex:1;margin:0;min-height:0;font-size:13px;line-height:1.65;color:#596781;overflow-wrap:anywhere}
.hub-page .tool-state-detail{display:block;margin-top:8px;font-size:12px;line-height:1.55;color:#6B7387;overflow-wrap:anywhere}
.hub-page .tool-refresh{flex:none;margin-left:auto;white-space:nowrap}
.hub-page .tool-refresh:disabled{opacity:.6;cursor:default}
.hub-page .tool-card .text-link{align-self:flex-start;margin-top:12px;font-size:13px}

/* 待我确认 */
.hub-page .approval-list{display:flex;flex-direction:column;gap:12px;margin-bottom:18px}
.hub-page .approval-list>.empty-state{border:1px solid var(--line);border-radius:16px;background:#fff}
.hub-page .approval-card{display:flex;align-items:flex-start;gap:14px;min-width:0;padding:16px 18px;border:1px solid var(--line);border-radius:16px;background:#fff;box-shadow:0 1px 2px rgba(24,33,61,.04)}
.hub-page .approval-step{display:grid;place-items:center;flex:none;min-width:48px;height:48px;padding:0 8px;border:1px solid #F3E2C6;border-radius:12px;background:#FFF5E4;color:#8A5A14;font-size:13px;font-weight:650;line-height:1;font-variant-numeric:tabular-nums}
.hub-page .approval-body{flex:1;min-width:0}
.hub-page .flex-line{display:flex;align-items:center;gap:8px;flex-wrap:wrap;min-width:0}
.hub-page .approval-card h2{margin:0;font-size:16px;font-weight:650;line-height:1.4;color:var(--ink);overflow-wrap:anywhere}
.hub-page .approval-card p{margin:3px 0 2px;font-size:13px;line-height:1.55;color:#4B5875;overflow-wrap:anywhere}
.hub-page .approval-card small{display:block;font-size:12px;line-height:1.6;color:#6B7387;overflow-wrap:anywhere}
.hub-page .approval-actions{display:flex;align-items:center;justify-content:flex-end;gap:8px;flex-wrap:wrap;flex:none;max-width:100%}
.hub-page .approval-actions .btn{min-height:36px;padding:0 12px;font-size:13px}
.hub-page .gate-explainer{margin-top:4px;padding:16px 18px;border:1px solid var(--line);border-radius:16px;background:#fff;box-shadow:0 1px 2px rgba(24,33,61,.04);min-width:0}
.hub-page .gate-explainer h2{margin:0 0 10px;font-size:15px;font-weight:650;line-height:1.4;color:var(--ink)}
.hub-page .gate-list{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:8px}
.hub-page .gate-list>span{display:flex;align-items:center;gap:7px;min-width:0;padding:8px 10px;border:1px solid #EDF0F6;border-radius:10px;background:#F8F9FC;font-size:13px;line-height:1.5;color:#46526E;overflow-wrap:anywhere}
.hub-page .gate-list small{display:inline-flex;align-items:center;flex:none;padding:1px 6px;border-radius:5px;background:var(--soft);color:#463CCB;font-size:12px;font-weight:650;line-height:1.5}

/* 任务中心 */
.hub-page .task-filter-bar{margin-bottom:12px}
.hub-page .task-note{font-size:12px;line-height:1.5;color:#6B7387}
.hub-page .task-list{border:1px solid var(--line);border-radius:16px;background:#fff;overflow:hidden;box-shadow:0 1px 2px rgba(24,33,61,.04)}
.hub-page .task-list article{display:flex;align-items:flex-start;gap:12px;min-width:0;padding:14px 16px;border-bottom:1px solid #EEF1F6;transition:background .15s ease}
.hub-page .task-list article:last-of-type{border-bottom:0}
.hub-page .task-list article:hover{background:#FAFBFE}
.hub-page .task-status-icon{display:grid;place-items:center;flex:none;width:38px;height:38px;border-radius:11px;background:#E6F5EF;color:var(--green)}
.hub-page .task-status-icon.BLOCKED{background:#FFF4E3;color:#A0641A}
.hub-page .task-body{flex:1;min-width:0}
.hub-page .task-list h3{display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin:0;font-size:15px;font-weight:650;line-height:1.45;color:var(--ink);overflow-wrap:anywhere}
.hub-page .task-list h3 .badge{flex:none}
.hub-page .task-list p{margin:4px 0;font-size:13px;line-height:1.6;color:#596781;overflow-wrap:anywhere}
.hub-page .task-list small{display:block;font-size:12px;line-height:1.5;color:#7A84A0;overflow-wrap:anywhere}
.hub-page .task-actions{display:flex;align-items:center;gap:4px;flex:none}
.hub-page .task-actions .btn{min-height:36px;padding:0 12px;font-size:13px}
.hub-page .task-list>.empty-state{border-bottom:0}

/* 经营与复盘 */
.hub-page .business-summary{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:12px;margin-bottom:16px}
.hub-page .business-summary>div{display:flex;flex-direction:column;gap:4px;min-width:0;padding:14px 16px;border:1px solid var(--line);border-radius:16px;background:#fff;box-shadow:0 1px 2px rgba(24,33,61,.04)}
.hub-page .business-summary span{font-size:13px;font-weight:500;line-height:1.5;color:#6B7387}
.hub-page .business-summary strong{margin-top:2px;font-size:26px;font-weight:650;line-height:1.25;letter-spacing:-.02em;color:var(--ink);font-variant-numeric:tabular-nums;overflow-wrap:anywhere}
.hub-page .business-summary>div:last-child{background:#18213D;border-color:#18213D}
.hub-page .business-summary>div:last-child span{color:#A9AEFF}
.hub-page .business-summary>div:last-child strong{color:#fff}
.hub-page .ledger-form{display:grid;grid-template-columns:minmax(0,1.6fr) minmax(120px,.7fr) minmax(130px,.8fr) auto;gap:12px;align-items:end;margin-bottom:16px;padding:16px 18px;border:1px solid var(--line);border-radius:16px;background:#fff;box-shadow:0 1px 2px rgba(24,33,61,.04)}
.hub-page .ledger-form>label{display:flex;flex-direction:column;gap:6px;min-width:0;font-size:13px;font-weight:600;line-height:1.5;color:#4B5875}
.hub-page .ledger-form input,.hub-page .ledger-form select{display:block;width:100%;min-width:0;min-height:40px;margin:0;padding:8px 12px;border:1px solid #DCE1EC;border-radius:10px;background:#FAFBFD;color:var(--ink);font-size:14px;font-weight:400;line-height:1.4}
.hub-page .ledger-form select{padding-right:28px;background:#fff}
.hub-page .ledger-form input:focus,.hub-page .ledger-form select:focus{outline:none;border-color:var(--accent);background:#fff;box-shadow:0 0 0 3px rgba(81,70,229,.12)}
.hub-page .ledger-form .btn{min-height:40px}
.hub-page .ledger-list{border:1px solid var(--line);border-radius:16px;background:#fff;overflow:hidden;box-shadow:0 1px 2px rgba(24,33,61,.04)}
.hub-page .ledger-list article{display:flex;align-items:center;gap:12px;min-width:0;padding:12px 16px;border-bottom:1px solid #EEF1F6}
.hub-page .ledger-list article:last-of-type{border-bottom:0}
.hub-page .ledger-icon{display:grid;place-items:center;flex:none;width:38px;height:38px;border-radius:11px;background:#EEF1F7;color:#5A6A8E}
.hub-page .ledger-icon.income{background:#E6F5EF;color:var(--green)}
.hub-page .ledger-list article>div{flex:1;min-width:0}
.hub-page .ledger-list b{display:block;font-size:14px;font-weight:600;line-height:1.45;color:var(--ink);overflow-wrap:anywhere}
.hub-page .ledger-list small{display:block;margin-top:1px;font-size:12px;line-height:1.5;color:#7A84A0}
.hub-page .ledger-list strong{flex:none;margin-left:auto;font-size:15px;font-weight:650;line-height:1.4;color:var(--ink);white-space:nowrap;font-variant-numeric:tabular-nums}
.hub-page .ledger-list strong.positive{color:var(--green)}
.hub-page .ledger-list .empty-copy{border-bottom:0}

/* 创作档案 */
.hub-page .profile-form{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:16px 18px;max-width:920px;margin:0;padding:18px 20px;border:1px solid var(--line);border-radius:16px;background:#fff;box-shadow:0 1px 2px rgba(24,33,61,.04)}
.hub-page .profile-form>label{display:flex;flex-direction:column;gap:6px;min-width:0;font-size:13px;font-weight:600;line-height:1.5;color:var(--ink)}
.hub-page .profile-form textarea{display:block;width:100%;min-width:0;min-height:88px;margin:0;padding:9px 12px;border:1px solid #DCE1EC;border-radius:10px;background:#FAFBFD;color:var(--ink);font-size:14px;font-weight:400;line-height:1.65;resize:vertical}
.hub-page .profile-form textarea:focus{outline:none;border-color:var(--accent);background:#fff;box-shadow:0 0 0 3px rgba(81,70,229,.12)}
.hub-page .profile-form textarea::placeholder{color:#8A93A8}
.hub-page .profile-form .form-hint{grid-column:1/-1;display:flex;align-items:flex-start;gap:8px;margin:0;padding:10px 12px;border-radius:10px;background:#F5F6FB;font-size:13px;line-height:1.55;color:#596781}
.hub-page .profile-form .form-hint svg{flex:none;margin-top:2px;color:var(--accent)}
.hub-page .profile-form>.btn{grid-column:1/-1;justify-self:start}

/* 工作区设置 */
.hub-page .settings-panel{max-width:920px;margin-bottom:16px;padding:18px 20px;border:1px solid var(--line);border-radius:16px;background:#fff;box-shadow:0 1px 2px rgba(24,33,61,.04)}
.hub-page .settings-panel h2{margin:0 0 6px;font-size:17px;font-weight:650;line-height:1.4;color:var(--ink)}
.hub-page .settings-panel>p{margin:8px 0 0;max-width:78ch;font-size:13px;line-height:1.7;color:#596781;overflow-wrap:anywhere}
.hub-page .settings-panel>.text-link{margin-top:10px}
.hub-page .setting-row{display:flex;align-items:center;justify-content:space-between;gap:12px 16px;padding:13px 0;border-bottom:1px solid #EEF1F6}
.hub-page .setting-row:last-child{border-bottom:0;padding-bottom:2px}
.hub-page .setting-row>div{min-width:0;flex:1}
.hub-page .setting-row b{display:block;font-size:14px;font-weight:600;line-height:1.45;color:var(--ink)}
.hub-page .setting-row p{margin:3px 0 0;font-size:13px;line-height:1.6;color:var(--muted);overflow-wrap:anywhere}
.hub-page .setting-row>.btn,.hub-page .setting-row>.badge{flex:none}
.hub-page .setting-row>.btn{min-height:36px;padding:0 12px;font-size:13px}

/* 响应式：1366 桌面、平板与 390/320 手机均不产生整页横向溢出 */
@media(max-width:1020px){
 .hub-page .agent-grid{grid-template-columns:repeat(2,minmax(0,1fr))}
 .hub-page .tools-grid{grid-template-columns:repeat(2,minmax(0,1fr))}
 .hub-page .gate-list{grid-template-columns:repeat(2,minmax(0,1fr))}
}
@media(max-width:900px){
 .hub-page .workflow-row{grid-template-columns:48px minmax(0,1fr) minmax(0,120px) 18px;gap:8px}
 .hub-page .workflow-row>small{display:none}
 .hub-page .ledger-form{grid-template-columns:minmax(0,1fr) minmax(0,1fr)}
 .hub-page .ledger-form>.btn{grid-column:1/-1;justify-self:start}
}
@media(max-width:700px){
 .hub-page{padding-top:8px;padding-bottom:40px}
 .hub-page .hub-heading h1{font-size:24px}
 .hub-page.hub-workflow .hub-heading{margin-bottom:10px}
 .hub-page.hub-workflow .hub-heading h1{margin:0;font-size:22px}
 .hub-page.hub-workflow .hub-heading .page-eyebrow,.hub-page.hub-workflow .hub-heading p{display:none}
 .hub-page .hub-head-action{width:100%}
 .hub-page .agent-grid,.hub-page .tools-grid{grid-template-columns:minmax(0,1fr);gap:12px}
 .hub-page .idea-composer{grid-template-columns:minmax(0,1fr);gap:6px;padding:12px}
 .hub-page .idea-composer textarea{grid-column:1;min-height:78px}
 .hub-page .idea-composer-actions{grid-column:1}
 .hub-page .idea-toolbar .inline-search{width:100%}
 .hub-page .workflow-context{display:grid;grid-template-columns:minmax(0,1fr) auto;grid-template-areas:"pick action" "copy copy";align-items:end;gap:8px 10px;padding:10px 12px;border-radius:12px}
 .hub-page .workflow-context>label{grid-area:pick;flex:none;max-width:none;width:100%;min-width:0}
 .hub-page .workflow-context-copy{grid-area:copy;flex:none;width:100%;min-width:0}
 .hub-page .workflow-context-copy b{font-size:13px}
 .hub-page .workflow-context p{font-size:12px;line-height:1.5}
 .hub-page .workflow-context .workflow-context-flow{margin-top:2px!important}
 .hub-page .workflow-context>.btn{grid-area:action;align-self:end;min-height:44px;padding:0 12px}
 .hub-page .workflow-node-preview{padding:14px}
 .hub-page .workflow-filter-bar{align-items:stretch}
 .hub-page .workflow-filters{width:100%}
 .hub-page .filter-select{flex:1 1 130px;width:auto}
 .hub-page .workflow-filters .inline-search{flex:2 1 180px;width:auto}
 .hub-page .workflow-row{grid-template-columns:44px minmax(0,1fr) 16px;grid-template-areas:"code name arrow" "code status arrow";gap:2px 8px;padding:10px 12px}
 .hub-page .workflow-row code{grid-area:code;align-self:start;margin-top:1px}
 .hub-page .workflow-row b{grid-area:name}
 .hub-page .workflow-row>span{grid-area:status;font-size:12px}
 .hub-page .workflow-row>small{display:none}
 .hub-page .workflow-row>svg{grid-area:arrow}
 .hub-page .workflow-stage-heading{padding:10px 12px}
 .hub-page .approval-card{display:grid;grid-template-columns:48px minmax(0,1fr);gap:10px 12px;padding:14px}
 .hub-page .approval-actions{grid-column:2;justify-content:flex-start}
 .hub-page .gate-explainer{padding:14px}
 .hub-page .segmented button{min-height:40px}
 .hub-page .task-filter-bar .segmented{width:100%}
 .hub-page .task-filter-bar .segmented button{flex:1 1 auto}
 .hub-page .task-list article{display:grid;grid-template-columns:38px minmax(0,1fr);gap:8px 12px;padding:12px}
 .hub-page .task-status-icon{grid-column:1;grid-row:1}
 .hub-page .task-body{grid-column:2;grid-row:1}
 .hub-page .task-actions{grid-column:2;grid-row:2;justify-content:flex-start}
 .hub-page .business-summary{grid-template-columns:repeat(2,minmax(0,1fr));gap:10px}
 .hub-page .business-summary>div{padding:12px 14px}
 .hub-page .business-summary strong{font-size:22px}
 .hub-page .business-summary>div:last-child{grid-column:1/-1}
 .hub-page .ledger-form{padding:14px}
 .hub-page .profile-form{grid-template-columns:minmax(0,1fr);gap:14px;padding:14px}
 .hub-page .profile-form>.btn{justify-self:stretch}
 .hub-page .settings-panel{padding:14px}
 .hub-page .setting-row{flex-wrap:wrap;align-items:flex-start}
 .hub-page .info-strip>.text-link{margin-left:0}
}
@media(max-width:640px){
 .hub-page .inline-search input,.hub-page .idea-composer textarea,.hub-page .workflow-context select,.hub-page .filter-select,.hub-page .ledger-form input,.hub-page .ledger-form select,.hub-page .profile-form textarea{min-height:44px;font-size:16px}
 .hub-page .inline-search input{min-height:42px}
 .hub-page .ledger-form{grid-template-columns:minmax(0,1fr)}
 .hub-page .ledger-form>.btn{grid-column:auto;justify-self:stretch;min-height:44px}
 .hub-page .btn{min-height:42px}
 .hub-page .icon-btn{width:40px;height:40px}
 .hub-page .approval-card{grid-template-columns:44px minmax(0,1fr)}
 .hub-page .approval-step{width:44px;min-width:44px;height:44px}
 .hub-page .idea-list article{flex-wrap:wrap;padding:12px}
 .hub-page .idea-marker{width:34px;height:34px}
 .hub-page .idea-list article>div{flex:1 1 calc(100% - 48px)}
 .hub-page .idea-list article>.btn{margin-left:46px;align-self:flex-start;min-height:40px}
 .hub-page .ledger-list article{gap:10px;padding:11px 12px;flex-wrap:wrap}
 .hub-page .ledger-list article>div{flex:1 1 130px}
 .hub-page .agent-model>label>select,.hub-page .agent-model :deep(.default-model-field select){min-height:44px;font-size:16px}
 .hub-page .task-actions .btn,.hub-page .approval-actions .btn{min-height:40px}
}
@media(max-width:420px){
 .hub-page .gate-list{grid-template-columns:minmax(0,1fr)}
 .hub-page .business-summary{grid-template-columns:minmax(0,1fr)}
 .hub-page .business-summary>div:last-child{grid-column:auto}
 .hub-page .segmented button{padding:7px 10px;font-size:13px}
 .hub-page .idea-composer-actions{justify-content:center}
 .hub-page .idea-composer .btn{width:100%;justify-content:center}
 .hub-page .approval-card{grid-template-columns:minmax(0,1fr);gap:10px}
 .hub-page .approval-actions{grid-column:1}
}
@media(prefers-reduced-motion:reduce){
 .hub-page .btn,.hub-page .icon-btn,.hub-page .segmented button,.hub-page .inline-search,.hub-page .idea-composer,.hub-page .idea-list article,.hub-page .workflow-row,.hub-page .agent-card,.hub-page .tool-card,.hub-page .task-list article{transition:none}
}
</style>
