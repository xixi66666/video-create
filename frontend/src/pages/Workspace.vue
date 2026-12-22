<script setup lang="ts">
import {computed,nextTick,reactive,ref,watch,onMounted,onBeforeUnmount} from 'vue'
import {useRoute,useRouter,onBeforeRouteLeave,onBeforeRouteUpdate,type RouteLocationNormalized} from 'vue-router'
import {useWorkbench} from '../stores/workbench'
import {stages,statusNames,progress,blockingReasons,resolveModel,validApproval,fingerprint,templateNode,canSkipNode,projectActive} from '../lib/domain'
import Icon from '../components/Icon.vue'
import Dialog from '../components/Dialog.vue'
import VisualPlanHandoff from '../components/VisualPlanHandoff.vue'
import RemotionPanel from '../components/RemotionPanel.vue'
import ComfyPanel from '../components/ComfyPanel.vue'
import MediaQualityPanel from '../components/MediaQualityPanel.vue'
import {mediaQualityNodes} from '../lib/media-quality'
import ReferenceVideoPanel from '../components/ReferenceVideoPanel.vue'
import ModelDefaultSelect from '../components/ModelDefaultSelect.vue'
import StoryboardEditor from '../components/StoryboardEditor.vue'
import HuobaoPanel from '../components/HuobaoPanel.vue'
import KitsuReviewPanel from '../components/KitsuReviewPanel.vue'
import ExpertReviewPanel from '../components/ExpertReviewPanel.vue'
import {parseSpokenLines,parseStoryboard} from '../lib/storyboard'
import ProjectFlowPanel from '../components/ProjectFlowPanel.vue'
import ExpertAutomationPanel from '../components/ExpertAutomationPanel.vue'
import {nodeWorkflowOverride,type NodeWorkflowOverride} from '../lib/project-flow'
const store=useWorkbench(),route=useRoute(),router=useRouter(),search=ref(''),text=ref(''),savedText=ref(''),skipReason=ref('')
const flowDraftDirty=ref(false),editorSection=ref<HTMLElement|null>(null),gateReview=ref<HTMLElement|null>(null)
const project=computed(()=>store.state.projects.find(p=>p.id===route.params.id))
const reviewGate=computed(()=>store.catalog.gates.find(g=>g.id===route.query.gate))
const platformNames:Record<string,string>={DOUYIN:'抖音',XIAOHONGSHU:'小红书'}
const platformName=(id:string)=>platformNames[id]??id
const projectStatusNames:Record<string,string>={ACTIVE:'进行中',PAUSED:'已暂停',ABANDONED:'已放弃'}
const projectStatus=computed(()=>project.value?.status??'ACTIVE')
const gatePlatforms=computed(()=>reviewGate.value?.scope==='PLATFORM'?project.value?.platforms??[]:[])
const settingsOpen=ref(false)
const settings=reactive({title:'',brief:'',budget:0,platforms:[] as string[]})
const selectedId=computed(()=>String(route.query.node??reviewGate.value?.after[0]??store.catalog.nodes[0].id))
const selected=computed(()=>store.catalog.nodes.find(n=>n.id===selectedId.value)??store.catalog.nodes[0])
const reviewAsset=ref(''),mediaSigned=ref(false)
const nodeState=computed(()=>project.value?.nodes[selected.value.id])
const dirty=computed(()=>text.value!==savedText.value)
const agentReview=computed(()=>nodeState.value?.agentDraftReview)
const reviewAcknowledged=ref(false),fixtureReplaced=ref(false)
const scriptReviewed=ref(false)
const isProductionScript=computed(()=>['N22','N23','N24'].includes(selected.value.id))
const needsScriptReview=computed(()=>isProductionScript.value&&!(nodeState.value?.status==='COMPLETED'&&nodeState.value?.output===text.value&&nodeState.value.scriptReview))
const scriptReady=computed(()=>!needsScriptReview.value||(!dirty.value&&scriptReviewed.value))
const storyboardState=computed(()=>selected.value.id==='N24'?parseStoryboard(text.value):undefined)
const dialogueHints=computed(()=>selected.value.id==='N24'?parseSpokenLines(project.value?.nodes.N23?.output??''):[])
const storyboardSourceOpen=ref(false)
watch([()=>project.value?.id,()=>selected.value.id],()=>{storyboardSourceOpen.value=selected.value.id==='N24'&&!parseStoryboard(nodeState.value?.draft??'').document},{immediate:true,flush:'sync'})
watch(storyboardState,value=>{if(value&&!value.document)storyboardSourceOpen.value=true},{immediate:true})
const reviewRequired=computed(()=>!!agentReview.value&&!(nodeState.value?.status==='COMPLETED'&&nodeState.value?.output===text.value&&agentReview.value.reviewedByHuman===true&&(store.connection==='server'||agentReview.value.localReviewedText===text.value)))
const reviewReady=computed(()=>!reviewRequired.value||(reviewAcknowledged.value&&(!agentReview.value?.fixture||fixtureReplaced.value)))
const groups=computed(()=>Object.entries(stages).map(([id,name])=>({id,name,nodes:store.catalog.nodes.filter(n=>n.stage===id&&(n.id+n.name).toLowerCase().includes(search.value.toLowerCase()))})).filter(g=>g.nodes.length))
const reasons=computed(()=>project.value?blockingReasons(project.value,selected.value,store.catalog):[])
const effectiveSelected=computed(()=>project.value?templateNode(store.catalog,project.value.template,selected.value):selected.value)
const canSkipSelected=computed(()=>!!project.value&&canSkipNode(project.value,selected.value,store.catalog))
const emptyOverride:NodeWorkflowOverride={role:undefined,modelId:undefined,roleOverridden:false,modelOverridden:false}
const workflowOverride=computed<NodeWorkflowOverride>(()=>project.value?nodeWorkflowOverride(project.value,selected.value.id):emptyOverride)
const effectiveRoleId=computed(()=>workflowOverride.value.role??selected.value.agentRole)
const effectiveRoleName=computed(()=>store.catalog.agents.find(a=>a.id===effectiveRoleId.value)?.name??effectiveRoleId.value)
const workflowModelLabel=computed(()=>{const id=workflowOverride.value.modelId;if(!id)return '';return store.state.models.find(m=>m.id===id)?.name??id})
const workflowModelMissing=computed(()=>!!workflowOverride.value.modelId&&!store.state.models.some(m=>m.id===workflowOverride.value.modelId))
const pendingGates=computed(()=>project.value?store.catalog.gates.filter(g=>g.after.every(id=>project.value!.nodes[id].status==='COMPLETED')&&!validApproval(project.value!,g)):[])
const reviewMaterials=computed(()=>reviewGate.value?.watches.map(id=>({definition:store.catalog.nodes.find(n=>n.id===id)!,state:project.value?.nodes[id]}))??[])
function approvalProblem(id:string){
 const pr=project.value,g=store.catalog.gates.find(g=>g.id===id)
 if(!pr||!g)return '找不到拍板材料'
 if(!projectActive(pr))return '项目当前不是进行中，请先恢复项目'
 if(dirty.value)return '请先保存或放弃当前未保存的修改'
 if(g.after.some(id=>pr.nodes[id].status!=='COMPLETED'))return '请先完成对应阶段的审阅材料'
 if(g.watches.some(id=>pr.nodes[id].status==='COMPLETED'&&pr.nodes[id].draft!==pr.nodes[id].output))return '材料含未采用草稿，请先标记完成或恢复已采用产物'
 return ''
}
function loadText(){text.value=nodeState.value?.draft??'';savedText.value=text.value;skipReason.value=''}
watch([()=>project.value?.id,()=>selected.value.id],loadText,{immediate:true,flush:'sync'})
// 任何内容或候选版本变化都要求重新确认，避免沿用旧版本的勾选。
watch([text,()=>selected.value.id,()=>agentReview.value?.runId,()=>agentReview.value?.candidateHash],()=>{reviewAcknowledged.value=false;fixtureReplaced.value=false;scriptReviewed.value=false},{flush:'sync'})
// 外部更新不覆盖正在编辑的缓冲区，保存成功后再更新基线。
watch(()=>nodeState.value?.draft,()=>{if(!dirty.value)loadText()})
function nextNode(currentId:string){
 const nodes=store.catalog.nodes,index=nodes.findIndex(n=>n.id===currentId)
 return nodes.slice(index+1).find(n=>!['COMPLETED','SKIPPED'].includes(project.value?.nodes[n.id]?.status??'NOT_STARTED'))
}
const blockedAction=computed(()=>{
 const pr=project.value
 if(!pr||!reasons.value.length||!projectActive(pr))return
 const missing=selected.value.dependsOn.find(id=>!['COMPLETED','SKIPPED'].includes(pr.nodes[id]?.status??'NOT_STARTED'))
 if(missing)return {label:`去完成 ${missing}`,nodeId:missing}
 const gate=store.catalog.gates.find(g=>g.blocks.includes(selected.value.id)&&!validApproval(pr,g))
 if(!gate)return
 const awaiting=gate.after.find(id=>pr.nodes[id]?.status!=='COMPLETED')
 if(awaiting)return {label:`去完成 ${awaiting}`,nodeId:awaiting}
 return {label:`去确认 ${gate.id}`,gateId:gate.id}
})
function followBlockedAction(){
 const action=blockedAction.value
 if(action?.nodeId)choose(action.nodeId)
 else if(action?.gateId)openGate(action.gateId)
}
async function locateGateReview(){
 await nextTick()
 const section=gateReview.value
 if(!section||!reviewGate.value||typeof window==='undefined')return
 const reduced=window.matchMedia?.('(prefers-reduced-motion: reduce)').matches??false
 section.scrollIntoView({behavior:reduced?'auto':'smooth',block:'start'})
 section.focus({preventScroll:true})
}
async function openGate(id:string){
 if(String(route.query.gate??'')===id){await locateGateReview();return}
 await router.push({query:{...route.query,gate:id}})
}
watch([()=>route.params.id,()=>route.query.gate],()=>{if(route.query.gate)void locateGateReview()})
async function save(complete=false){
 if(!project.value)return false
 const content=text.value
 if(complete&&['N28','N36','N37'].includes(selected.value.id)&&!mediaSigned.value){store.toast('请先在原件质检中保存人工签收记录','error');return false}
 if(complete&&!scriptReady.value){store.toast('请先保存并复核当前制作稿','error');return false}
 if(complete&&!reviewReady.value){store.toast('请先核对专家草稿并完成确认','error');return false}
 const next=complete?nextNode(selected.value.id):undefined
 const confirmation=complete&&reviewRequired.value&&agentReview.value?{agentReview:{runId:agentReview.value.runId,acknowledged:true,fixtureReplaced:fixtureReplaced.value}}:{}
 const ok=await store.command({type:'SAVE_NODE',payload:{projectId:project.value.id,nodeId:selected.value.id,text:content,complete,...(complete&&reviewAsset.value&&['N28','N36','N37'].includes(selected.value.id)?{mediaAssetId:reviewAsset.value}:{}),...confirmation,...(complete&&scriptReviewed.value?{scriptReviewed:true}:{})}},complete?(next?`节点产物已完成，已进入 ${next.id} ${next.name}`:'节点产物已完成'):'草稿已保存')
 if(ok){savedText.value=content;if(complete&&next)router.push({query:{node:next.id}})}
 return ok
}
const changePrompt=ref(''),changeKind=ref<'leave'|'replace'|'flow'>('leave'),changeOpen=ref(false),resolving=ref(false)
let decide:((proceed:boolean)=>void)|undefined
function finishChange(proceed:boolean){if(resolving.value)return;const resolve=decide;decide=undefined;changeOpen.value=false;resolve?.(proceed)}
function confirmChange(message:string,kind:'leave'|'replace'|'flow'){
 if(decide)return Promise.resolve(false)
 changePrompt.value=message;changeKind.value=kind;changeOpen.value=true
 return new Promise<boolean>(resolve=>{decide=resolve})
}
async function saveAndContinue(){resolving.value=true;let ok=false;try{ok=await save(false)}finally{resolving.value=false}if(ok&&!dirty.value)finishChange(true)}
async function guard(to:RouteLocationNormalized){
 if(dirty.value&&!(await confirmChange('当前节点有未保存的修改。保存草稿后继续，或明确放弃修改。','leave')))return false
 const sameProject=to.params.id===route.params.id
 if(flowDraftDirty.value&&!sameProject&&!(await confirmChange('专业制作流程有未提交的草稿。离开或切换作品会丢弃这些草稿，是否继续？','flow')))return false
 return true
}
onBeforeRouteLeave(to=>guard(to))
onBeforeRouteUpdate((to,from)=>to.fullPath===from.fullPath||guard(to))
function beforeUnload(event:BeforeUnloadEvent){if(dirty.value||flowDraftDirty.value){event.preventDefault();event.returnValue=''}}
onMounted(()=>{window.addEventListener('beforeunload',beforeUnload);if(route.query.gate)void locateGateReview()})
onBeforeUnmount(()=>{window.removeEventListener('beforeunload',beforeUnload);decide?.(false)})
async function approve(id:string,platform?:string){
 const pr=project.value,g=store.catalog.gates.find(x=>x.id===id)
 if(!pr||!g||approvalProblem(id))return
 if(g.scope==='PLATFORM'&&!platform)return
 await store.command({type:'APPROVE_GATE',payload:{projectId:pr.id,gateId:id,platform,fingerprint:fingerprint(pr,g,platform)}},platform?`${platformName(platform)}平台已确认`:'阶段已确认，后续节点可以继续')
}
function platformApproved(id:string,platform:string){const pr=project.value,g=store.catalog.gates.find(x=>x.id===id);return !!pr&&!!g&&validApproval(pr,g,platform)}
function openSettings(){if(!project.value)return;settings.title=project.value.title;settings.brief=project.value.brief;settings.budget=project.value.budget;settings.platforms=[...project.value.platforms];settingsOpen.value=true}
async function saveSettings(){
 if(!project.value)return
 const nextPlatforms=[...settings.platforms].sort().join(',')
 const currentPlatforms=[...project.value.platforms].sort().join(',')
 if(flowDraftDirty.value&&nextPlatforms!==currentPlatforms){
  const proceed=await confirmChange('修改发布平台可能使专业步骤不适用，并丢弃未提交的行情或材料草稿。是否继续保存？','flow')
  if(!proceed)return
 }
 if(await store.command({type:'UPDATE_PROJECT',payload:{projectId:project.value.id,title:settings.title,brief:settings.brief,budget:settings.budget,platforms:[...settings.platforms]}},'项目设置已保存'))settingsOpen.value=false
}
async function setProjectStatus(status:'ACTIVE'|'PAUSED'|'ABANDONED'){if(!project.value)return;if(status==='ABANDONED'&&!window.confirm('放弃后仍保留历史，但不能继续完成节点或发起协作。确定放弃这个项目？'))return;await store.command({type:'SET_PROJECT_STATUS',payload:{projectId:project.value.id,status}},`项目已标记为${projectStatusNames[status]}`)}
function choose(id:string){if(id!==selected.value.id)router.push({query:{...route.query,node:id}})}
async function followFlowNode(id:string){
 if(!id)return
 if(id!==selectedId.value||route.query.node!==id){
  const failure=await router.push({query:{...route.query,node:id}})
  if(failure)return
 }
 await nextTick()
 if(typeof window!=='undefined'){
  const reduced=window.matchMedia?.('(prefers-reduced-motion: reduce)').matches??false
  editorSection.value?.scrollIntoView({behavior:reduced?'auto':'smooth',block:'start'})
 }
}
function setBinding(capability:string,modelId:string,scope='NODE'){store.command({type:'SET_BINDING',payload:{projectId:project.value!.id,nodeId:selected.value.id,capability,modelId,scope}},'模型绑定已更新')}
async function replaceText(content:string){
 if(text.value&&!(await confirmChange('此操作会替换编辑区的全部文字。你可以先保存当前草稿。','replace')))return false
 text.value=content;return true
}
async function template(){
 const fields=Object.fromEntries(selected.value.output.requiredFields.map(k=>[k,'']))
 const productionFields:Record<string,object>={
  N22:{segments:[{id:'S01',action:'',dialogue:[{speaker:'',text:''}],transition:''}],claims:[],sourceRefs:[''],estimatedDurationMs:0},
  N23:{spokenScript:'',pronunciationGuide:[],timingEstimate:0,previewRefs:[]},
  N24:{shots:[{id:'S01',action:'',framing:'',durationMs:0,dialogue:[{line:1,speaker:'',text:''}],source:'',transition:'',performance:[]}],assetNeeds:[],styleGuideRef:'',animaticRef:'',hardShotTest:''}
 }
 await replaceText(JSON.stringify(productionFields[selected.value.id]??fields,null,2))
}
async function importText(e:Event){
 const input=e.target as HTMLInputElement,file=input.files?.[0];input.value='';if(!file)return
 if(file.size>2_000_000){store.toast('文字产物请控制在 2MB 内，大文件请上传到素材库','error');return}
 const projectId=project.value?.id,nodeId=selected.value.id
 try{const content=await file.text();if(project.value?.id!==projectId||selected.value.id!==nodeId)return
 if(content.length>200000){store.toast('文字产物最多 200,000 字符，请缩短后重新导入','error');return}
 if(await replaceText(content))store.toast('文本已读取，请检查后保存')
 }catch{store.toast('文本读取失败，请重新选择文件','error')}
}
</script>

<template>
<div v-if="project" class="page-content workspace-page">
  <header class="workspace-heading">
    <div class="workspace-heading-main">
      <RouterLink to="/projects" class="back-link"><Icon name="ArrowLeft" :size="14"/>我的作品</RouterLink>
      <div class="workspace-title">
        <h1>{{project.title}}</h1>
        <span v-if="project.sample" class="badge neutral">示例作品</span>
      </div>
      <p>{{project.brief||'把你的创作想法，逐步变成一条作品。'}}</p>
    </div>
    <div class="heading-actions">
      <RouterLink class="btn" :to="'/projects/'+project.id+'/canvas'" title="打开作品专属创作画布"><Icon name="PanelsTopLeft" :size="15"/>创作画布</RouterLink>
      <RouterLink v-if="['N27','N29'].includes(selected.id)" class="btn" :to="{path:'/candidates',query:{projectId:project.id,node:selected.id}}"><Icon name="Film" :size="15"/>画面抽卡</RouterLink>
      <RouterLink v-if="['N23','N27','N28'].includes(selected.id)" class="btn" :to="{path:'/voice',query:{projectId:project.id,node:selected.id}}" title="前往配音工作台，按当前作品准备整部 AI 素材"><Icon name="AudioLines" :size="15"/>配音工作台</RouterLink>
      <button class="btn" @click="store.command({type:'PLAN_PROJECT',payload:{projectId:project.id}},'下一步计划已记录到任务中心')"><Icon name="Route" :size="15"/>检查下一步</button>
      <button class="btn" @click="openSettings"><Icon name="Settings2" :size="15"/>项目设置</button>
      <RouterLink class="btn primary" :to="{path:'/runs',query:{projectId:project.id,node:selected.id}}"><Icon name="Play" :size="15"/>启动 Agent 协作</RouterLink>
    </div>
  </header>

  <section class="project-context" aria-label="作品上下文">
    <div class="project-model-default">
      <ModelDefaultSelect scope="PROJECT" :project-id="project.id" label="作品默认模型"/>
      <label class="project-status">项目状态<select :value="projectStatus" @change="setProjectStatus(($event.target as HTMLSelectElement).value as 'ACTIVE'|'PAUSED'|'ABANDONED')">
        <option value="ACTIVE">进行中</option>
        <option value="PAUSED">已暂停</option>
        <option value="ABANDONED">已放弃</option>
      </select></label>
      <RouterLink :to="{path:'/workflow',query:{projectId:project.id}}" class="text-link"><Icon name="Workflow" :size="14"/>查看此作品的完整流程</RouterLink>
    </div>
    <div class="workspace-summary">
      <span><Icon name="Workflow" :size="15"/>{{progress(project)}} / {{store.catalog.nodes.length}} 个节点</span>
      <div class="progress-line"><span :style="{transform:'scaleX('+progress(project)/store.catalog.nodes.length+')'}"/></div>
      <span :class="{paused:projectStatus!=='ACTIVE'}"><i class="status-dot"/>{{projectStatusNames[projectStatus]}}</span>
      <span><i class="status-dot"/>{{store.connection==='server'?'数据库保存':'浏览器保存'}}</span>
      <span>预算 ¥{{project.budget.toFixed(2)}}</span>
    </div>
  </section>

  <ExpertAutomationPanel v-if="!project.sample" :project="project"/>

  <ProjectFlowPanel v-if="project.workflow" :project="project" @open-node="followFlowNode" @dirty-change="flowDraftDirty=$event"/>

  <section v-if="reviewGate" ref="gateReview" class="gate-review" tabindex="-1" aria-label="拍板审阅材料">
    <div class="gate-review-heading">
      <div>
        <h2>{{reviewGate.id}} · {{reviewGate.name}}</h2>
        <p>{{reviewGate.decision}}</p>
        <p>确认针对已采用产物；逐项核对材料状态与版本后再拍板。</p>
      </div>
      <button v-if="reviewGate.scope!=='PLATFORM'" class="btn primary" :disabled="store.saving||!!approvalProblem(reviewGate.id)||validApproval(project,reviewGate)" @click="approve(reviewGate.id)">{{validApproval(project,reviewGate)?'当前版本已确认':'确认当前版本'}}</button>
      <span v-else class="badge neutral">{{validApproval(project,reviewGate)?'全部平台已确认':'按平台分别确认'}}</span>
    </div>
    <p v-if="approvalProblem(reviewGate.id)" class="gate-review-warning" role="status">{{approvalProblem(reviewGate.id)}}</p>
    <p v-if="reviewGate.id==='G01'" class="gate-review-warning" role="status">当前版本账号基础 N02—N07 仍按项目保存；跨作品复用尚未实现，请在本项目完成后再确认。</p>
    <div class="gate-materials">
      <button v-for="material in reviewMaterials" :key="material.definition.id" :class="['gate-material',{selected:selected.id===material.definition.id}]" @click="choose(material.definition.id)">
        <span>{{material.definition.id}} {{material.definition.name}}</span>
        <small>{{statusNames[material.state?.status??'NOT_STARTED']}} · 版本 {{material.state?.revision??0}}<span v-if="material.state?.draft!==material.state?.output"> · 有草稿</span></small>
      </button>
    </div>
    <div v-if="reviewGate.scope==='PLATFORM'" class="gate-platforms">
      <p>当前发布节点仍按项目保存；以下按平台分别记录确认，全部平台完成后才放行。</p>
      <div v-for="p in gatePlatforms" :key="p" class="gate-platform-row">
        <b>{{platformName(p)}}</b>
        <span class="muted small">{{platformApproved(reviewGate.id,p)?'已确认':'未确认'}}</span>
        <button class="btn" :disabled="store.saving||!!approvalProblem(reviewGate.id)||platformApproved(reviewGate.id,p)" @click="approve(reviewGate.id,p)">{{platformApproved(reviewGate.id,p)?'已确认':'确认'+platformName(p)}}</button>
      </div>
    </div>
    <div v-if="reviewGate.id==='G02'" class="gate-lifecycle">
      <button class="btn" :disabled="store.saving" @click="setProjectStatus('PAUSED')">暂存项目</button>
      <button class="btn danger-text" :disabled="store.saving" @click="setProjectStatus('ABANDONED')">放弃项目</button>
      <button v-if="projectStatus!=='ACTIVE'" class="btn" :disabled="store.saving" @click="setProjectStatus('ACTIVE')">恢复制作</button>
    </div>
  </section>
  <p v-else-if="route.query.gate" class="gate-review-warning" role="alert">找不到此拍板事项，请返回待拍板列表重新打开。</p>

  <div class="gate-banner" v-for="gate in pendingGates.filter(g=>g.id!==reviewGate?.id)" :key="gate.id">
    <span class="gate-symbol"><Icon name="CheckCheck" :size="19"/></span>
    <div>
      <b>{{gate.name}} · 等你拍板</b>
      <p>{{gate.decision}}</p>
    </div>
    <button v-if="gate.scope!=='PLATFORM'" class="btn" :disabled="store.saving||!!approvalProblem(gate.id)" :title="approvalProblem(gate.id)" @click="approve(gate.id)">确认当前版本<Icon name="ArrowRight" :size="14"/></button>
    <RouterLink v-else class="btn" :to="{query:{...route.query,gate:gate.id}}">按平台确认<Icon name="ArrowRight" :size="14"/></RouterLink>
  </div>

  <div class="workspace-grid">
    <aside class="node-sidebar" aria-label="制作节点导航">
      <div class="node-sidebar-title">
        <b>制作流程</b>
        <span>{{store.catalog.nodes.length}}</span>
      </div>
      <div class="node-search">
        <Icon name="Search" :size="14"/>
        <input v-model="search" placeholder="搜索节点" aria-label="搜索制作节点">
      </div>
      <div class="node-groups">
        <section v-for="group in groups" :key="group.id" class="node-group">
          <h3><span>{{group.name}}</span><small>{{group.nodes.filter(n=>project?.nodes[n.id]?.status==='COMPLETED').length}}/{{group.nodes.length}}</small></h3>
          <button v-for="node in group.nodes" :key="node.id" :class="['node-item',{selected:selected.id===node.id}]" @click="choose(node.id)">
            <span :class="['node-indicator',project.nodes[node.id].status]">
              <Icon v-if="project.nodes[node.id].status==='COMPLETED'" name="Check" :size="11"/>
              <Icon v-else-if="project.nodes[node.id].status==='NEEDS_REVALIDATION'" name="RotateCcw" :size="10"/>
            </span>
            <span>{{node.name}}</span>
            <small>{{node.id}}</small>
          </button>
        </section>
        <p v-if="!groups.length" class="node-empty">没有匹配的「{{search}}」节点，换个关键词试试。</p>
      </div>
    </aside>

    <section ref="editorSection" class="node-editor">
      <div class="editor-top">
        <span class="node-id">{{selected.id}}</span>
        <span :class="['badge',nodeState?.status==='COMPLETED'?'success':'neutral']">{{statusNames[nodeState?.status??'NOT_STARTED']}}</span>
        <span class="muted small editor-revision">版本 {{nodeState?.revision??0}}</span>
      </div>
      <h2>{{selected.name}}</h2>
      <p class="node-description">{{selected.inputDescription}}</p>
      <div class="node-role">
        <Icon name="Bot" :size="15"/>{{effectiveRoleName}}
        <span v-if="workflowOverride.roleOverridden" class="workflow-override-tag">工作流覆盖角色</span>
        <span/>{{effectiveSelected.responsibility==='A'?'规则明确后可自动执行':effectiveSelected.responsibility==='B'?'人机协作':'由你主导'}}<span v-if="effectiveSelected.templateMode"> · 模板模式 {{effectiveSelected.templateMode}}</span>
      </div>

      <div class="input-requirements">
        <span class="field-heading">需要的输入</span>
        <div class="dependency-tags">
          <button v-for="dep in selected.dependsOn" :key="dep" @click="choose(dep)" :class="{done:project.nodes[dep].status==='COMPLETED'}">
            <Icon :name="project.nodes[dep].status==='COMPLETED'?'CheckCircle2':'Circle'" :size="13"/><span>{{dep}} {{store.catalog.nodes.find(n=>n.id===dep)?.name}}</span>
          </button>
          <span v-if="!selected.dependsOn.length" class="muted small">从你的真实想法开始，无前置依赖。</span>
        </div>
      </div>

      <ExpertReviewPanel :project-id="project.id" :node-id="selected.id" :draft="text"/>

      <section v-if="agentReview" class="agent-review" aria-labelledby="agent-review-heading">
        <h3 id="agent-review-heading">{{agentReview.fixture?'测试产物 · 仅供流程验证':'专家草稿 · 请人工核对'}}</h3>
        <p v-if="agentReview.fixture && reviewRequired">这份草稿来自测试模型，不能作为真实产物。请在下方编辑区替换测试正文和占位内容，填入你核实过的材料。</p>
        <p v-else-if="agentReview.fixture">这份草稿最初来自测试模型；当前完成版本已记录你对真实材料的确认。</p>
        <p v-else>草稿由专家生成，完成前请核对事实、来源及适用条件。</p>
        <p v-if="agentReview.candidateVersion">候选第 {{agentReview.candidateVersion}} 版</p>
        <template v-if="agentReview.uncertainties?.length">
          <p><b>待核实事项</b></p>
          <ul><li v-for="(item,index) in agentReview.uncertainties" :key="index">{{item}}</li></ul>
        </template>
        <p v-else class="review-help">专家未列出待核实事项；仍需检查草稿及其依据。</p>
        <fieldset v-if="reviewRequired">
          <legend>完成前的人工确认</legend>
          <label><input type="checkbox" v-model="reviewAcknowledged"><span>我已核对草稿和待核实事项，并已处理或明确记录仍未解决的问题。</span></label>
          <label v-if="agentReview.fixture"><input type="checkbox" v-model="fixtureReplaced"><span>我已移除测试正文与占位内容，并填入真实材料。</span></label>
          <p class="review-help">修改内容或更换候选后需要重新确认。确认是人工判断，并不表示系统验证了事实。</p>
        </fieldset>
        <p v-else class="review-help">当前完成版本已记录人工确认；修改后需重新确认。</p>
      </section>

      <p class="editor-save-state" :class="{dirty}" role="status">{{dirty?'有未保存的修改':'内容已保存'}}</p>
      <div class="editor-label">
        <label for="node-output">本节点产物</label>
        <div>
          <button class="text-link" @click="template"><Icon name="Braces" :size="13"/>插入字段模板</button>
          <label class="text-link import-label"><Icon name="Upload" :size="13"/>导入文本<input type="file" accept=".txt,.md,.json" hidden @change="importText"></label>
        </div>
      </div>

      <StoryboardEditor v-if="selected.id==='N24'" v-model="text" :dialogue-lines="dialogueHints" @request-template="template"/>
      <HuobaoPanel v-if="selected.id==='N24'" :key="project.id+'huobao'" :project-id="project.id"/>
      <div v-if="selected.id==='N24'" class="storyboard-source">
        <button type="button" class="source-toggle" :aria-expanded="storyboardSourceOpen" aria-controls="storyboard-source-editor" @click="storyboardSourceOpen=!storyboardSourceOpen">{{storyboardSourceOpen?'收起原文编辑（JSON）':'展开原文编辑（JSON）'}}</button>
        <div v-show="storyboardSourceOpen" id="storyboard-source-editor">
          <p class="small muted">分镜与表演编辑区会改写下面这份 N24 制作稿；只切换页签或镜头不会改动原文。原文不是可用 JSON 时，在这里继续编辑或显式插入模板/导入。</p>
          <textarea id="node-output" v-model="text" class="artifact-editor" :placeholder="'在这里整理'+selected.name+'的结果，也可以导入你在其他工具完成的文本。\n\n没有执行器时，手工交付同样可以继续完整流程。'" spellcheck="false"/>
        </div>
      </div>
      <textarea v-else id="node-output" v-model="text" class="artifact-editor" :placeholder="'在这里整理'+selected.name+'的结果，也可以导入你在其他工具完成的文本。\n\n没有执行器时，手工交付同样可以继续完整流程。'" spellcheck="false"/>

      <ReferenceVideoPanel v-if="selected.id==='N12'" :key="project.id" :project-id="project.id" :selection="project.referenceVideo"/>
      <ComfyPanel v-if="selected.id==='N27'" :key="project.id" :project-id="project.id" :reasons="reasons"/>
      <RemotionPanel v-if="['N33','N34'].includes(selected.id)" :key="project.id+selected.id+'-remotion'" :project-id="project.id" :node-id="selected.id"/>
      <MediaQualityPanel @ready="mediaSigned=$event" @select="reviewAsset=$event" v-if="mediaQualityNodes.includes(selected.id)" :key="project.id+selected.id" :project-id="project.id" :node-id="selected.id"/>
      <VisualPlanHandoff v-if="['N31','N32'].includes(selected.id)" :project-id="project.id" :node-id="selected.id"/>
      <KitsuReviewPanel v-if="selected.id==='N37'&&reviewAsset" :key="project.id+'kitsu'" :project-id="project.id" node-id="N37" kind="ASSET" :source-id="reviewAsset" local-shot-id="MASTER" label="Kitsu 审片" />

      <div class="required-fields">
        <span>交付字段</span>
        <code v-for="field in selected.output.requiredFields" :key="field">{{field}}</code>
      </div>
      <div class="blocked-note" v-if="reasons.length">
        <Icon name="Info" :size="16"/>
        <span>{{reasons[0]}}<small>可以先保存草稿，满足依赖后再标记完成。</small>
          <button v-if="blockedAction" class="text-link" @click="followBlockedAction">{{blockedAction.label}}<Icon name="ArrowRight" :size="12"/></button>
        </span>
      </div>
      <fieldset v-if="needsScriptReview" class="agent-draft-review">
        <legend>制作稿复核</legend>
        <p v-if="dirty || !text.trim()">先保存草稿，再确认当前内容。</p>
        <label v-else><input type="checkbox" v-model="scriptReviewed">我已核对当前草稿的正文与制作依据。</label>
      </fieldset>
      <div class="editor-actions">
        <button class="btn" @click="save(false)" :disabled="store.saving"><Icon name="Save" :size="16"/>保存草稿</button>
        <button class="btn primary" @click="save(true)" :disabled="store.saving||!text.trim()||!!reasons.length||!reviewReady||!scriptReady||(['N28','N36','N37'].includes(selected.id)&&!mediaSigned)"><Icon name="Check" :size="16"/>标记产物完成</button>
      </div>
      <details class="skip-control" v-if="canSkipSelected">
        <summary>该步骤不适用于当前制作路线？</summary>
        <input v-model="skipReason" placeholder="说明原因及替代方式">
        <button class="btn" @click="store.command({type:'SKIP_NODE',payload:{projectId:project.id,nodeId:selected.id,reason:skipReason}},'已记录不适用原因')">记录并跳过</button>
      </details>
    </section>

    <aside class="node-inspector" aria-label="节点执行配置">
      <section>
        <h3><Icon name="SlidersHorizontal" :size="16"/>执行配置</h3>
        <p class="small muted">未单独配置时继承作品、角色或全局模型。</p>
        <ModelDefaultSelect scope="NODE" :project-id="project.id" :node-id="selected.id" label="本节点默认模型"/>
        <p v-if="workflowOverride.modelId" class="inspector-note workflow-model-note">工作流指定模型：{{workflowModelLabel}}（{{workflowOverride.modelId}}）<template v-if="workflowModelMissing">；模型档案中不存在，启动协作会被拒绝</template>。该指定优先于本节点模型绑定，不改变全局配置。</p>
        <div v-for="cap in effectiveSelected.recommendedCapabilities" :key="cap" class="model-binding">
          <label>{{store.catalog.capabilities.find(c=>c.id===cap)?.name}}</label>
          <select :value="project.nodeBindings[selected.id]?.[cap]??''" @change="setBinding(cap,($event.target as HTMLSelectElement).value)">
            <option value="">继承上级配置</option>
            <option v-for="m in store.state.models.filter(m=>m.capabilities.includes(cap))" :key="m.id" :value="m.id">{{m.name}} · 未验证</option>
          </select>
          <small>{{resolveModel(store.state,project,selected,cap).source}} · {{resolveModel(store.state,project,selected,cap).model?.name??'未配置'}}</small>
          <details>
            <summary>项目级默认</summary>
            <select :value="project.bindings[cap]??''" @change="setBinding(cap,($event.target as HTMLSelectElement).value,'PROJECT')">
              <option value="">继承 Agent / 全局</option>
              <option v-for="m in store.state.models.filter(m=>m.capabilities.includes(cap))" :key="m.id" :value="m.id">{{m.name}}</option>
            </select>
          </details>
        </div>
        <p v-if="!effectiveSelected.recommendedCapabilities.length" class="inspector-note">该步骤优先使用确定性工具或手工操作，无需强行选择大模型。</p>
        <RouterLink to="/models" class="text-link">管理模型<Icon name="ArrowUpRight" :size="14"/></RouterLink>
      </section>
      <section>
        <h3><Icon name="ShieldCheck" :size="16"/>完成标准</h3>
        <p>{{selected.acceptanceCriteria}}</p>
      </section>
      <section>
        <h3><Icon name="UserRoundCheck" :size="16"/>你的决定</h3>
        <p>{{selected.humanAction}}</p>
      </section>
      <section>
        <h3><Icon name="RotateCcw" :size="16"/>需要返工时</h3>
        <p>{{selected.reworkAction}}</p>
      </section>
      <div class="inspector-info">
        <Icon name="Info" :size="16"/>
        <p>支持手工交付和流程管理。LIVE 模型调用可能产生费用；外部执行能力取决于当前配置和服务状态。</p>
      </div>
    </aside>
  </div>
</div>

<div v-else class="page-content empty-state">
  <Icon name="FolderSearch" :size="40"/>
  <h1>找不到这条作品</h1>
  <p>作品可能位于另一个工作区。</p>
  <RouterLink to="/projects" class="btn primary">返回我的作品</RouterLink>
</div>

<Dialog :open="settingsOpen" title="项目设置" @close="settingsOpen=false">
  <form class="form-stack" @submit.prevent="saveSettings">
    <label>作品名称<input v-model="settings.title" required maxlength="100"></label>
    <label>最初的想法<textarea v-model="settings.brief" rows="4" maxlength="10000"/></label>
    <div class="form-row">
      <label>项目预算（元）<input v-model.number="settings.budget" type="number" min="0" max="1000000" step="0.01"></label>
      <fieldset class="platform-field">
        <legend>发布平台</legend>
        <label class="checkbox-label"><input type="checkbox" value="DOUYIN" v-model="settings.platforms">抖音</label>
        <label class="checkbox-label"><input type="checkbox" value="XIAOHONGSHU" v-model="settings.platforms">小红书</label>
      </fieldset>
    </div>
    <p class="form-hint">修改平台会使对应平台的发布授权失效，需要重新确认。</p>
    <div class="dialog-actions">
      <button type="button" class="btn" @click="settingsOpen=false">取消</button>
      <button class="btn primary" :disabled="store.saving||!settings.title.trim()||!settings.platforms.length">保存设置</button>
    </div>
  </form>
</Dialog>
<Dialog :open="changeOpen" title="保护当前编辑内容" @close="finishChange(false)">
  <p class="change-copy">{{changePrompt}}</p>
  <div class="dialog-actions">
    <button class="btn" :disabled="resolving" @click="finishChange(false)">取消</button>
    <button class="btn danger-text" :disabled="resolving" @click="finishChange(true)">{{changeKind==='replace'?'替换当前内容':changeKind==='flow'?'放弃专业草稿并继续':'放弃修改并继续'}}</button>
    <button v-if="dirty&&changeKind!=='flow'" class="btn primary" :disabled="resolving||store.saving" @click="saveAndContinue">保存草稿并继续</button>
  </div>
</Dialog>
</template>

<style scoped>
.workspace-page{--ink:#18213D;--muted:#596781;--line:#DFE5F0;--accent:#5146E5;--soft:#EEEDFF;--green:#08775D;--bg:#F4F6FA;padding-top:22px;padding-bottom:56px;color:var(--ink);font-size:14px;min-width:0}

.workspace-page .btn{display:inline-flex;align-items:center;justify-content:center;gap:6px;min-height:40px;padding:0 14px;border:1px solid #D9DEEB;border-radius:10px;background:#fff;color:#2B3350;font-size:13px;font-weight:600;line-height:1.2;text-align:center;text-decoration:none;white-space:normal;cursor:pointer;transition:background .15s,border-color .15s,box-shadow .15s}
.workspace-page .btn:hover:not(:disabled){background:#F5F7FC;border-color:#C3CBE0}
.workspace-page .btn:focus-visible{outline:2px solid var(--accent);outline-offset:2px}
.workspace-page .btn.primary{background:var(--accent);border-color:var(--accent);color:#fff;box-shadow:0 4px 12px rgba(81,70,229,.22)}
.workspace-page .btn.primary:hover:not(:disabled){background:#4338D1;border-color:#4338D1}
.workspace-page .btn.primary:disabled{box-shadow:none}
.workspace-page .btn.danger-text{color:#A23D34;border-color:#EFD3CE;background:#fff}
.workspace-page .btn.danger-text:hover:not(:disabled){background:#FFF6F4;border-color:#E2B6AF}

/* 作品标题与快捷动作 */
.workspace-heading{display:flex;align-items:flex-start;justify-content:space-between;gap:14px 20px;flex-wrap:wrap;margin-bottom:16px}
.workspace-heading-main{flex:1 1 300px;min-width:0}
.back-link{display:inline-flex;align-items:center;gap:6px;margin:0 0 6px;padding:4px 0;font-size:12px;font-weight:600;color:var(--muted);text-decoration:none}
.back-link:hover{color:var(--accent)}
.workspace-title{display:flex;align-items:center;gap:8px 10px;flex-wrap:wrap;min-width:0}
.workspace-title h1{margin:0;font-size:26px;line-height:1.25;font-weight:650;letter-spacing:-.02em;color:var(--ink);overflow-wrap:anywhere;min-width:0}
.workspace-heading p{display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;max-width:74ch;margin:6px 0 0;font-size:13px;line-height:1.6;color:var(--muted);overflow-wrap:anywhere}
.heading-actions{display:flex;align-items:center;justify-content:flex-end;gap:8px;flex:0 1 auto;flex-wrap:wrap;min-width:0;padding-top:20px}
.heading-actions .btn{min-height:40px;padding:0 13px;white-space:nowrap}

/* 作品上下文：模型、状态与进度 */
.project-context{display:block;margin:0 0 16px;border:1px solid var(--line);border-radius:14px;background:#fff;box-shadow:0 1px 2px rgba(24,33,61,.04);overflow:hidden}
.project-model-default{display:flex;align-items:flex-end;gap:10px 18px;flex-wrap:wrap;margin:0;padding:12px 16px;border-bottom:1px solid var(--line);background:#FBFCFE}
.project-model-default .default-model-field{flex:1 1 190px;min-width:0;max-width:300px;gap:5px;font-size:12px;font-weight:600;color:var(--muted)}
.project-model-default :deep(.default-model-field select){width:100%;min-height:38px;padding:7px 28px 7px 10px;border:1px solid #D9DEEB;border-radius:9px;background:#fff;color:var(--ink);font-size:13px}
.project-model-default :deep(.default-model-field small){font-size:12px;color:var(--muted);line-height:1.5}
.project-status{display:flex;flex:none;flex-direction:column;gap:5px;margin:0;font-size:12px;font-weight:600;color:var(--muted)}
.project-status select{width:auto;min-width:112px;min-height:38px;padding:7px 28px 7px 10px;border:1px solid #D9DEEB;border-radius:9px;background:#fff;color:var(--ink);font-size:13px}
.project-model-default .text-link{display:inline-flex;align-items:center;gap:6px;align-self:flex-end;min-height:38px;margin-left:auto;font-size:13px;font-weight:600;color:var(--accent);text-decoration:none;white-space:nowrap}
.project-model-default .text-link:hover{text-decoration:underline}
.workspace-summary{display:flex;align-items:center;gap:8px 18px;flex-wrap:wrap;margin:0;padding:11px 16px;font-size:12px;line-height:1.4;color:var(--muted)}
.workspace-summary>span{display:inline-flex;align-items:center;gap:6px;white-space:nowrap}
.workspace-summary>span:first-child{font-size:13px;font-weight:650;color:var(--ink);font-variant-numeric:tabular-nums}
.workspace-summary>span:first-child svg{color:var(--accent)}
.workspace-summary .progress-line{flex:1 1 140px;min-width:80px;height:6px;margin:0;border-radius:999px;background:#E8ECF5;overflow:hidden}
.workspace-summary .progress-line>span{display:block;width:100%;height:100%;border-radius:999px;background:var(--accent);transform-origin:left center;transition:transform .3s ease}
.workspace-summary .status-dot{display:inline-block;width:6px;height:6px;border-radius:50%;background:var(--green);flex:none}
.workspace-summary>.paused{color:#946200}
.workspace-summary>.paused .status-dot{background:#C98A12}

/* 拍板审阅 */
.gate-review{margin:0 0 16px;padding:18px 20px;border:1px solid #D5D1F5;border-radius:14px;background:#FBFAFF;box-shadow:0 1px 2px rgba(24,33,61,.04);scroll-margin-top:90px}
.gate-review-heading{display:flex;align-items:flex-start;justify-content:space-between;gap:12px 20px;flex-wrap:wrap}
.gate-review-heading>div{flex:1 1 260px;min-width:0}
.gate-review h2{margin:0 0 6px;font-size:17px;line-height:1.35;font-weight:650;color:var(--ink);overflow-wrap:anywhere}
.gate-review p{margin:4px 0;font-size:13px;line-height:1.65;color:var(--muted)}
.gate-review-heading .btn{flex:none;min-height:40px;padding:0 16px;border-radius:10px;font-size:13px}
.gate-review-warning{margin:10px 0 0!important;padding:9px 11px;border:1px solid #F0DFC2;border-radius:9px;background:#FFFAF2;color:#7A5312!important;font-size:12.5px!important;line-height:1.6!important}
.gate-materials{display:grid;grid-template-columns:repeat(auto-fill,minmax(190px,1fr));gap:8px;margin-top:14px}
.gate-material{display:flex;flex-direction:column;gap:4px;min-width:0;padding:10px 12px;border:1px solid #DDE2EE;border-radius:10px;background:#fff;color:var(--ink);font-size:13px;font-weight:600;line-height:1.45;text-align:left;overflow-wrap:anywhere;cursor:pointer;transition:border-color .15s,background .15s,box-shadow .15s}
.gate-material:hover{border-color:#B9B3F0;background:#F8F7FF}
.gate-material.selected{border-color:var(--accent);background:var(--soft);box-shadow:inset 0 0 0 1px var(--accent)}
.gate-material small{font-size:12px;font-weight:400;color:var(--muted);line-height:1.5}
.gate-material.selected small{color:#4F46B8}
.gate-material:focus-visible{outline:2px solid var(--accent);outline-offset:2px}
.gate-platforms{margin-top:14px;padding-top:12px;border-top:1px solid #E4E2F5}
.gate-platforms>p{font-size:12.5px!important;color:var(--muted)!important}
.gate-platform-row{display:flex;align-items:center;gap:10px;flex-wrap:wrap;padding:8px 0;font-size:13px}
.gate-platform-row b{min-width:64px;color:var(--ink)}
.gate-platform-row .btn{margin-left:auto;min-height:36px;padding:0 12px;font-size:12.5px}
.gate-lifecycle{display:flex;gap:8px;flex-wrap:wrap;margin-top:14px;padding-top:12px;border-top:1px solid #E4E2F5}
.gate-banner{display:flex;align-items:center;gap:12px;flex-wrap:wrap;margin:0 0 14px;padding:13px 15px;border:1px solid #D5D1F5;border-radius:14px;background:#FBFAFF}
.gate-symbol{display:inline-flex;align-items:center;justify-content:center;flex:none;width:36px;height:36px;border-radius:10px;background:var(--soft);color:var(--accent)}
.gate-banner>div{flex:1 1 220px;min-width:0}
.gate-banner b{display:block;font-size:13.5px;font-weight:650;color:var(--ink);overflow-wrap:anywhere}
.gate-banner p{margin:2px 0 0;font-size:12.5px;line-height:1.6;color:var(--muted);overflow-wrap:anywhere}
.gate-banner .btn{flex:none;min-height:38px;padding:0 14px;font-size:13px}

/* 三栏编辑器：节点导航 / 中央编辑 / 执行配置 */
.workspace-grid{display:grid;grid-template-columns:236px minmax(0,1fr) 286px;gap:14px;align-items:start;min-height:0;margin:0;border:0;border-radius:0;background:transparent;overflow:visible}
.node-sidebar{position:sticky;top:76px;display:flex;flex-direction:column;gap:10px;height:auto;max-height:calc(100vh - 92px);min-width:0;min-height:0;padding:14px 12px;border:1px solid var(--line);border-radius:14px;background:#fff;box-shadow:0 1px 2px rgba(24,33,61,.04);overflow:hidden}
.node-sidebar-title{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:0 3px}
.node-sidebar-title b{font-size:14px;font-weight:650;color:var(--ink)}
.node-sidebar-title span{display:inline-flex;align-items:center;justify-content:center;min-width:28px;height:22px;padding:0 8px;border-radius:999px;background:var(--soft);color:var(--accent);font-size:12px;font-weight:650;font-variant-numeric:tabular-nums}
.node-search{display:flex;align-items:center;gap:7px;min-height:38px;margin:0;padding:0 10px;border:1px solid #D9DEEB;border-radius:10px;background:#F8F9FC;color:var(--muted);transition:border-color .15s,box-shadow .15s}
.node-search:focus-within{border-color:var(--accent);background:#fff;box-shadow:0 0 0 3px rgba(81,70,229,.12)}
.node-search input{width:100%;min-width:0;min-height:36px;padding:4px 0;border:0;background:transparent;color:var(--ink);font-size:13px;outline:none;box-shadow:none}
.node-groups{display:flex;flex:1;flex-direction:column;gap:12px;min-height:0;overflow:auto;padding:0 2px 2px 0;scrollbar-width:thin}
.node-group h3{display:flex;align-items:center;justify-content:space-between;gap:6px;margin:0 0 4px;padding:0 6px;font-size:12px;font-weight:600;letter-spacing:.02em;color:#7A8699}
.node-group h3 small{font-size:12px;font-weight:500;color:#9AA5B8;font-variant-numeric:tabular-nums}
.node-item{position:relative;display:flex;align-items:center;gap:8px;width:100%;min-width:0;min-height:36px;margin:0 0 2px;padding:7px 9px;border:0;border-radius:9px;background:transparent;color:#3A4660;font-size:13px;line-height:1.4;text-align:left;cursor:pointer;transition:background .12s,color .12s}
.node-item>span:nth-child(2){flex:1;min-width:0;overflow-wrap:anywhere}
.node-item small{flex:none;font-family:ui-monospace,SFMono-Regular,Consolas,monospace;font-size:12px;font-weight:600;color:#8A96AB}
.node-item:hover{background:#F4F6FB;color:var(--ink)}
.node-item.selected{background:var(--soft);color:#352CA8;font-weight:650}
.node-item.selected::before{content:'';position:absolute;left:0;top:8px;bottom:8px;width:3px;border-radius:0 3px 3px 0;background:var(--accent)}
.node-item.selected small{color:var(--accent)}
.node-item:focus-visible{outline:2px solid var(--accent);outline-offset:-2px}
.node-indicator{display:inline-flex;align-items:center;justify-content:center;flex:none;width:16px;height:16px;border:1.5px solid #C9D2E2;border-radius:50%;background:#fff;color:var(--green)}
.node-indicator.COMPLETED{border-color:transparent;background:#E4F4EE;color:var(--green)}
.node-indicator.NEEDS_REVALIDATION{border-color:transparent;background:#FDF1DC;color:#946200}
.node-indicator.DRAFT{border-color:#B9B4F0;background:var(--soft);color:var(--accent)}
.node-indicator.SKIPPED{border-color:#D9DEEB;background:#F1F3F8;color:#8090A8}
.node-empty{margin:8px 4px;font-size:12px;line-height:1.6;color:var(--muted);overflow-wrap:anywhere}

.node-editor{min-width:0;padding:22px 24px 24px;border:1px solid var(--line);border-radius:14px;background:#fff;box-shadow:0 1px 2px rgba(24,33,61,.04);scroll-margin-top:90px}
.editor-top{display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:10px}
.node-id{display:inline-flex;align-items:center;justify-content:center;min-height:26px;margin:0;padding:2px 9px;border-radius:7px;background:var(--soft);color:var(--accent);font-family:ui-monospace,SFMono-Regular,Consolas,monospace;font-size:12px;font-weight:700;letter-spacing:.02em}
.editor-top .badge{font-size:12px}
.editor-top .editor-revision{margin:0 0 0 auto;font-size:12px;color:var(--muted)}
.node-editor>h2{margin:0 0 6px;font-size:23px;line-height:1.3;font-weight:650;letter-spacing:-.015em;color:var(--ink);overflow-wrap:anywhere}
.node-description{margin:0;font-size:13px;line-height:1.65;color:var(--muted);overflow-wrap:anywhere}
.node-role{display:flex;align-items:center;gap:7px;flex-wrap:wrap;margin:12px 0 0;font-size:12px;line-height:1.5;color:#4A5670}
.node-role>span:empty{width:1px;height:11px;margin:0 1px;background:#D9DEEB}
.node-role>svg{color:var(--accent)}
.workflow-override-tag{display:inline-flex;align-items:center;padding:2px 7px;border-radius:999px;background:#FDF1DC;color:#8A5A12;font-size:12px;font-weight:600;white-space:nowrap}
.input-requirements{margin:14px 0 0;padding:11px 13px;border:1px solid #E7EBF3;border-radius:12px;background:#F8F9FC}
.input-requirements .field-heading{display:block;margin-bottom:7px;font-size:12px;font-weight:600;color:#6B7890}
.dependency-tags{display:flex;gap:6px;flex-wrap:wrap;margin:0}
.dependency-tags button{display:inline-flex;align-items:center;gap:5px;min-width:0;max-width:100%;min-height:30px;padding:4px 10px;border:1px solid #DDE2EE;border-radius:999px;background:#fff;color:#46536B;font-size:12px;font-weight:500;line-height:1.35;text-align:left;overflow-wrap:anywhere;cursor:pointer;transition:border-color .15s,color .15s,background .15s}
.dependency-tags button:hover{border-color:#BDB7F2;background:#F7F6FF;color:var(--accent)}
.dependency-tags button.done{border-color:#CBE7DD;background:#F2FAF7;color:var(--green)}
.dependency-tags button:focus-visible{outline:2px solid var(--accent);outline-offset:2px}
.dependency-tags svg{flex:none}

/* 专家草稿与人工确认 */
.agent-review{margin:14px 0;padding:14px 16px;border:1px solid #F0DFC2;border-radius:12px;background:#FFFAF2;color:#3D3423;overflow-wrap:anywhere}
.agent-review h3{margin:0 0 6px;font-size:13px;font-weight:650;color:#6E4A12}
.agent-review p,.agent-review li{font-size:13px;line-height:1.65;color:#5B5240}
.agent-review p{margin:4px 0}
.agent-review ul{margin:6px 0 8px;padding-left:20px}
.agent-review fieldset{margin-top:10px;padding:0;border:0}
.agent-review legend{margin-bottom:6px;font-size:12px;font-weight:650;color:#6E4A12}
.agent-review label{display:flex;align-items:flex-start;gap:9px;min-height:28px;margin-top:8px;font-size:13px;line-height:1.55;color:#4A4130;cursor:pointer}
.agent-review label input{flex:none;width:16px;height:16px;min-height:16px;margin-top:2px}
.agent-review .review-help{margin-top:8px;font-size:12px;color:#7A705C}

/* 编辑区与主操作 */
.editor-save-state{display:inline-flex;align-items:center;gap:6px;margin:16px 0 8px;font-size:12px;font-weight:600;color:var(--green);line-height:1.5}
.editor-save-state::before{content:'';width:6px;height:6px;border-radius:50%;background:currentColor}
.editor-save-state.dirty{color:#946200}
.editor-label{display:flex;align-items:center;justify-content:space-between;gap:8px 12px;flex-wrap:wrap;margin:0 0 8px}
.editor-label>label{font-size:14px;font-weight:650;color:var(--ink)}
.editor-label>div{display:flex;align-items:center;gap:6px;flex-wrap:wrap}
.editor-label .text-link{display:inline-flex;align-items:center;gap:5px;min-height:34px;margin:0;padding:4px 10px;border:1px solid #E1E6F0;border-radius:9px;background:#fff;color:#3F4A64;font-size:12px;font-weight:600;cursor:pointer;transition:border-color .15s,color .15s,background .15s}
.editor-label .text-link:hover{border-color:#C5BFF3;background:#F7F6FF;color:var(--accent)}
.editor-label .text-link:focus-within,.editor-label .text-link:focus-visible{outline:2px solid var(--accent);outline-offset:2px}
.artifact-editor{width:100%;min-height:300px;padding:14px 15px;border:1px solid #D9DEEB;border-radius:12px;background:#FCFCFE;color:#1E2742;font-size:13.5px;line-height:1.85;box-shadow:inset 0 1px 2px rgba(24,33,61,.03);resize:vertical}
.artifact-editor::placeholder{color:#8A96AB}
.artifact-editor:focus{outline:none;border-color:var(--accent);background:#fff;box-shadow:0 0 0 3px rgba(81,70,229,.12)}
.storyboard-source{margin:12px 0 0;padding:12px 14px;border:1px solid var(--line);border-radius:12px;background:#F8F9FC}
.storyboard-source .source-toggle{display:inline-flex;align-items:center;min-height:34px;padding:2px 0;border:0;background:none;color:var(--accent);font-size:12px;font-weight:650;cursor:pointer}
.storyboard-source .source-toggle:hover{color:#3D33C7}
.storyboard-source .source-toggle:focus-visible{outline:2px solid var(--accent);outline-offset:2px;border-radius:4px}
.storyboard-source p{margin:8px 0 10px;font-size:12px;line-height:1.6;color:var(--muted)}
.storyboard-source .artifact-editor{min-height:220px;margin-bottom:4px}

.required-fields{display:flex;align-items:center;gap:6px;flex-wrap:wrap;margin:0;padding:14px 0 2px;font-size:12px;color:var(--muted)}
.required-fields>span{font-weight:600;color:#6B7890}
.required-fields code{padding:2px 7px;border-radius:6px;background:#F1F4FA;color:#44516B;font-family:ui-monospace,SFMono-Regular,Consolas,monospace;font-size:12px;overflow-wrap:anywhere}
.blocked-note{display:flex;align-items:flex-start;gap:9px;margin:10px 0 0;padding:11px 13px;border:1px solid #F0DFC2;border-radius:12px;background:#FFFAF2;color:#7A5312;font-size:13px;line-height:1.6}
.blocked-note>svg{flex:none;margin-top:2px;color:#C1851B}
.blocked-note>span{min-width:0;overflow-wrap:anywhere}
.blocked-note small{display:block;margin-top:3px;font-size:12px;color:#8A7450}
.blocked-note .text-link{display:inline-flex;align-items:center;gap:4px;min-height:32px;margin-top:7px;padding:5px 10px;border:1px solid #E7D3AE;border-radius:8px;background:#fff;color:#8A5310;font-size:12px;font-weight:650;cursor:pointer}
.blocked-note .text-link:hover{border-color:#D3B27B;background:#FFFDF8}
.agent-draft-review{margin:12px 0 0;padding:12px 14px;border:1px solid var(--line);border-radius:12px;background:#F8F9FC}
.agent-draft-review legend{padding:0 6px;font-size:12px;font-weight:650;color:var(--ink)}
.agent-draft-review p{margin:0;font-size:13px;line-height:1.6;color:var(--muted)}
.agent-draft-review label{display:flex;align-items:flex-start;gap:8px;font-size:13px;line-height:1.55;color:#2B3350;cursor:pointer}
.agent-draft-review input{flex:none;width:16px;height:16px;min-height:16px;margin-top:2px}
.editor-actions{display:flex;align-items:center;justify-content:flex-end;gap:10px;flex-wrap:wrap;margin-top:16px;padding-top:16px;border-top:1px solid #EDF0F6}
.editor-actions .btn{min-height:44px;padding:0 18px;font-size:14px}
.editor-actions .btn.primary{min-width:168px;box-shadow:0 6px 16px rgba(81,70,229,.24)}
.skip-control{margin:16px 0 0;padding:0 12px 10px;border:1px dashed #D9DEEB;border-radius:12px;background:#FAFBFD;font-size:12px;color:var(--muted)}
.skip-control summary{display:flex;align-items:center;min-height:38px;padding:6px 0;font-size:12.5px;font-weight:600;color:#4A5670;cursor:pointer}
.skip-control[open] summary{margin-bottom:8px}
.skip-control input{min-height:40px;margin-bottom:8px;border-radius:9px;font-size:13px}
.skip-control .btn{min-height:38px;font-size:13px}

/* 右侧执行配置 */
.node-inspector{position:sticky;top:76px;display:block;min-width:0;min-height:0;max-height:calc(100vh - 92px);overflow:auto;padding:16px 16px 14px;border:1px solid var(--line);border-left:1px solid var(--line);border-radius:14px;background:#FAFBFE;box-shadow:0 1px 2px rgba(24,33,61,.04);scrollbar-width:thin}
.node-inspector>section{margin:0 0 14px;padding:0 0 14px;border-bottom:1px solid #E7EBF3}
.node-inspector h3{display:flex;align-items:center;gap:7px;margin:0 0 6px;font-size:13px;font-weight:650;color:var(--ink)}
.node-inspector h3 svg{color:var(--accent)}
.node-inspector p{margin:0 0 8px;font-size:12.5px;line-height:1.65;color:var(--muted);overflow-wrap:anywhere}
.node-inspector :deep(.default-model-field){display:flex;flex-direction:column;gap:5px;min-width:0;margin:0 0 12px;font-size:12px;font-weight:600;color:#4A5670}
.node-inspector :deep(.default-model-field select){width:100%;min-height:38px;padding:7px 28px 7px 10px;border:1px solid #D9DEEB;border-radius:9px;background:#fff;color:var(--ink);font-size:13px}
.node-inspector :deep(.default-model-field small){font-size:12px;font-weight:400;line-height:1.5;color:var(--muted)}
.inspector-note{margin:0 0 10px!important;font-size:12px!important;line-height:1.6!important;color:var(--muted)}
.workflow-model-note{margin:0 0 12px!important;padding:9px 10px;border-radius:9px;background:#FDF6E8;color:#7A5312!important;font-size:12px;line-height:1.6;overflow-wrap:anywhere}
.model-binding{min-width:0;margin:0 0 12px}
.model-binding>label{display:block;margin-bottom:5px;font-size:12px;font-weight:600;color:#4A5670}
.model-binding select{width:100%;min-height:38px;margin:0 0 5px;padding:7px 28px 7px 10px;border:1px solid #D9DEEB;border-radius:9px;background:#fff;color:var(--ink);font-size:13px}
.model-binding>small{display:block;font-size:12px;line-height:1.5;color:var(--muted);overflow-wrap:anywhere}
.model-binding details{margin-top:6px;font-size:12px;color:var(--muted)}
.model-binding summary{display:flex;align-items:center;min-height:30px;font-weight:600;color:#4A5670;cursor:pointer}
.node-inspector .text-link{display:inline-flex;align-items:center;gap:4px;min-height:32px;font-size:12px;font-weight:600;color:var(--accent);text-decoration:none}
.node-inspector .text-link:hover{text-decoration:underline}
.inspector-info{display:flex;align-items:flex-start;gap:8px;padding:10px 11px;border-radius:10px;background:#F1F4FA;color:#5A6780}
.inspector-info svg{flex:none;margin-top:1px;color:#7C89A3}
.inspector-info p{margin:0!important;font-size:12px!important;line-height:1.55!important}

/* 项目设置与离开确认 */
.form-stack{display:flex;flex-direction:column;gap:12px}
.form-stack label{display:flex;flex-direction:column;gap:6px;min-width:0;font-size:13px;font-weight:600;color:#2B3350}
.form-stack input,.form-stack textarea,.form-stack select{width:100%;min-width:0;min-height:42px;padding:9px 12px;border:1px solid #D9DEEB;border-radius:10px;background:#fff;color:var(--ink);font-size:14px}
.form-stack textarea{min-height:96px;resize:vertical}
.form-row{display:grid;grid-template-columns:1fr 1fr;gap:12px;align-items:start}
.platform-field{display:flex;flex-direction:column;gap:4px;min-width:0;padding:0;border:0}
.platform-field legend{margin:0 0 2px;padding:0;font-size:13px;font-weight:600;color:#2B3350}
.form-stack .checkbox-label{flex-direction:row;align-items:center;gap:8px;min-height:36px;font-size:13.5px;font-weight:500;color:#2B3350;cursor:pointer}
.form-stack .checkbox-label input{flex:none;width:16px;height:16px;min-height:16px;margin:0;padding:0}
.form-hint{margin:0;font-size:12px;line-height:1.6;color:var(--muted)}
.change-copy{margin:0 0 14px;font-size:13.5px;line-height:1.7;color:#3D4860}
.dialog-actions .btn{min-height:40px;padding:0 14px;border:1px solid #D9DEEB;border-radius:10px;background:#fff;color:#2B3350;font-size:13px;font-weight:600;cursor:pointer}
.dialog-actions .btn.primary{background:var(--accent);border-color:var(--accent);color:#fff}
.dialog-actions .btn.danger-text{color:#A23D34;border-color:#EFD3CE}
.dialog-actions .btn:disabled{opacity:.48;cursor:not-allowed}

@media(max-width:1320px){
  .workspace-grid{grid-template-columns:208px minmax(0,1fr) 256px}
}
@media(max-width:1180px){
  .workspace-grid{grid-template-columns:200px minmax(0,1fr);gap:12px 14px}
  .node-sidebar{grid-column:1;grid-row:1}
  .node-editor{grid-column:2;grid-row:1}
  .node-inspector{grid-column:1/-1;grid-row:2;position:static;display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:12px 14px;align-items:start;max-height:none;overflow:visible;padding:0;border:0;border-radius:0;background:transparent;box-shadow:none}
  .node-inspector>section{grid-column:auto;margin:0;padding:14px;border:1px solid var(--line);border-radius:12px;background:#fff}
  .node-inspector>section:first-child,.node-inspector>section:last-of-type,.node-inspector>.inspector-info{grid-column:1/-1}
  .node-inspector>.inspector-info{margin:0}
}
@media(max-width:900px){
  .workspace-grid{grid-template-columns:minmax(0,1fr);gap:12px}
  .node-sidebar{grid-column:auto;grid-row:auto;position:static;max-height:280px}
  .node-editor{grid-column:auto;grid-row:auto}
  .node-inspector{grid-column:auto;grid-row:auto;grid-template-columns:minmax(0,1fr)}
}
@media(max-width:700px){
  .workspace-page{padding-top:16px;padding-bottom:40px}
  .project-model-default :deep(.default-model-field select),.project-status select{min-height:44px;font-size:16px}
  .node-search{min-height:42px}
  .node-search input{min-height:40px;font-size:16px}
  .artifact-editor{font-size:16px}
  .skip-control input{min-height:44px;font-size:16px}
  .node-inspector select,.node-inspector :deep(.default-model-field select){min-height:44px;font-size:16px}
  .form-stack input,.form-stack textarea{min-height:44px;font-size:16px}
  .workspace-title h1{font-size:22px}
  .heading-actions{width:100%;justify-content:flex-start;padding-top:0}
  .heading-actions .btn{flex:1 1 auto;min-height:42px;padding:0 11px}
  .heading-actions .btn.primary{flex:1 1 100%}
  .project-model-default{align-items:stretch;gap:10px 12px;padding:12px}
  .project-model-default .default-model-field{flex:1 1 100%;max-width:none}
  .project-status{flex:1 1 auto}
  .project-status select{width:100%}
  .project-model-default .text-link{align-self:flex-start;margin-left:0}
  .workspace-summary{padding:10px 12px;gap:8px 12px}
  .workspace-summary .progress-line{flex:1 1 100%;order:5}
  .workspace-summary>span:first-child{flex:1 1 100%}
  .node-sidebar{max-height:260px;padding:12px 10px}
  .node-editor{padding:18px 15px}
  .node-editor>h2{font-size:20px}
  .editor-actions .btn{flex:1 1 140px;min-height:46px;padding:0 12px}
  .gate-review,.gate-banner{padding:14px}
  .gate-review-heading .btn{width:100%}
  .gate-materials{grid-template-columns:repeat(2,minmax(0,1fr))}
  .gate-platform-row .btn{margin-left:0}
  .gate-banner .btn{width:100%}
  .form-row{grid-template-columns:1fr}
  .editor-label .text-link{min-height:40px}
  .editor-label>div{width:100%}
  .editor-label .text-link{flex:1 1 auto;justify-content:center}
  .storyboard-source{padding:10px 12px}
}
@media(max-width:380px){
  .gate-materials{grid-template-columns:1fr}
  .editor-actions .btn{flex-basis:100%}
}
@media(max-width:760px){
  .gate-review{scroll-margin-top:78px}
  .gate-review-heading>div{flex:none;width:auto;min-width:0;max-width:100%}
}
@media(prefers-reduced-motion:reduce){
  .workspace-summary .progress-line>span,.heading-actions .btn,.gate-material,.node-item{transition:none}
}
</style>
