<script setup lang="ts">
import {computed,ref} from 'vue'
import {useWorkbench} from '../stores/workbench'
import Icon from '../components/Icon.vue'
import Dialog from '../components/Dialog.vue'
import NewProject from '../components/NewProject.vue'
import FlowEditor from '../components/FlowEditor.vue'
import FlowPreview from '../components/FlowPreview.vue'
import {TEMPLATE_OPTIONS,copyAsPersonal,cloneFlow,flowMatches,latestPersonal,localUid,nextVersionDraft,selectableReasoningModels,versionsOf} from '../lib/flow-editor'
import {workflowComponents,workflowPresets} from '../lib/workflows'
import type {WorkflowDefinition} from '../lib/workflows'

const store=useWorkbench()
const search=ref('')
const tab=ref<'ALL'|'PRESET'|'MINE'>('ALL')
const previewFlow=ref<WorkflowDefinition|null>(null)
const historyId=ref('')
const editorDraft=ref<WorkflowDefinition|null>(null)
const editorKey=ref(0)
const editorSaving=ref(false)
const newProject=ref<{open:boolean;workflowId?:string;workflowVersion?:number}>({open:false})

const components=workflowComponents
const personalAll=computed<WorkflowDefinition[]>(()=>store.state.workflows??[])
const personalLatest=computed(()=>latestPersonal(personalAll.value))
const cards=computed(()=>{
 const presetCards=workflowPresets.map(flow=>({flow,preset:true}))
 const mine=personalLatest.value.map(flow=>({flow,preset:false}))
 return [...presetCards,...mine].filter(card=>(tab.value==='ALL'||(tab.value==='PRESET')===card.preset)&&flowMatches(card.flow,search.value))
})
const historyFlows=computed(()=>versionsOf(personalAll.value,historyId.value))
const historyLatest=computed(()=>historyFlows.value[0]?.version??0)
const models=computed(()=>selectableReasoningModels(store.state.models))
const agents=computed(()=>store.catalog.agents.map(a=>({id:a.id,name:a.name})))
const nodeDefaultAgents=computed(()=>Object.fromEntries(store.catalog.nodes.map(n=>[n.id,n.agentRole])))
const presetThemes:Record<string,{tone:string;icon:string;tagline:string}>={
 finance:{tone:'finance',icon:'ChartNoAxesCombined',tagline:'行情 · 指标 · 图表'},
 narrative:{tone:'narrative',icon:'Sparkles',tagline:'角色 · 美术 · 配音'},
 tech:{tone:'tech',icon:'Laptop',tagline:'实测 · 规格 · 评测'},
 history:{tone:'history',icon:'Film',tagline:'史料 · 时间线 · 科普'},
}
const cardTheme=(card:{flow:WorkflowDefinition;preset:boolean})=>card.preset?(presetThemes[card.flow.id]??{tone:'preset',icon:'Sparkles',tagline:'预设模板'}):{tone:'mine',icon:'Route',tagline:'个人流程'}
const templateName=(id:string)=>TEMPLATE_OPTIONS.find(t=>t.id===id)?.name??id
const nameOf=(flow:WorkflowDefinition,id:string)=>flow.steps.find(s=>s.id===id)?.name??id
function openPreview(flow:WorkflowDefinition){historyId.value='';previewFlow.value=cloneFlow(flow)}
function useFlow(flow:WorkflowDefinition){historyId.value='';previewFlow.value=null;newProject.value={open:true,workflowId:flow.id,workflowVersion:flow.version}}
function openEditor(draft:WorkflowDefinition){editorDraft.value=cloneFlow(draft);editorKey.value++;previewFlow.value=null;historyId.value=''}
function createBlank(){
 openEditor({id:localUid('wf'),name:'',description:'',version:0,baseTemplate:'SCREENCAST',steps:[]})
}
function editLatest(flow:WorkflowDefinition){openEditor(nextVersionDraft(flow.version,flow))}
function copyOldVersion(old:WorkflowDefinition){openEditor(nextVersionDraft(historyLatest.value,old))}
async function copyPersonal(flow:WorkflowDefinition){
 const copy=copyAsPersonal(flow)
 const payload={...cloneFlow(copy),version:0}
 const ok=await store.command({type:'SAVE_WORKFLOW',payload:{workflow:payload}},'已复制为我的流程')
 if(ok)tab.value='MINE'
}
async function saveEditor(flow:WorkflowDefinition){
 editorSaving.value=true
 const ok=await store.command({type:'SAVE_WORKFLOW',payload:{workflow:cloneFlow(flow)}},flow.version===0?'新流程已保存为版本 v1':`已另存为下一版本 v${flow.version+1}`)
 editorSaving.value=false
 if(ok){editorDraft.value=null;editorKey.value++;tab.value='MINE'}
}
function closeEditor(){editorDraft.value=null;editorKey.value++}
function openHistory(flow:WorkflowDefinition){previewFlow.value=null;historyId.value=flow.id}
function closeHistory(){historyId.value=''}
</script>
<template>
 <div class="page-content flows-page">
  <template v-if="editorDraft">
   <FlowEditor :key="editorKey" :initial="editorDraft" :components="components" :models="models" :agents="agents" :node-default-agents="nodeDefaultAgents" :saving="editorSaving" @save="saveEditor" @cancel="closeEditor"/>
  </template>
  <template v-else>
   <div class="page-heading flows-heading">
    <div>
     <span class="page-eyebrow">流程模板</span>
     <h1>工作流中心<span class="heading-dot">.</span></h1>
     <p>选择一套流程开始创作，也可以复制预设或从空白搭建自己的步骤。</p>
    </div>
    <button type="button" class="btn primary" @click="createBlank"><Icon name="Plus" :size="15"/>新建工作流</button>
   </div>

   <div class="filter-bar flows-filter">
    <div class="segmented" role="tablist" aria-label="流程范围">
     <button type="button" role="tab" :aria-selected="tab==='ALL'" :class="{selected:tab==='ALL'}" @click="tab='ALL'">全部流程</button>
     <button type="button" role="tab" :aria-selected="tab==='PRESET'" :class="{selected:tab==='PRESET'}" @click="tab='PRESET'">预设流程</button>
     <button type="button" role="tab" :aria-selected="tab==='MINE'" :class="{selected:tab==='MINE'}" @click="tab='MINE'">我的流程 {{personalLatest.length}}</button>
    </div>
    <div class="inline-search wide"><Icon name="Search" :size="15"/><input v-model="search" placeholder="搜索流程名称、步骤或说明" aria-label="搜索工作流"></div>
   </div>

   <div v-if="cards.length" class="flow-card-grid" :class="{'few-cards':cards.length<=4,'single-card':cards.length===1}">
    <article v-for="card in cards" :key="card.flow.id" class="flow-card-item" :class="[card.preset?'preset':'mine',`tone-${cardTheme(card).tone}`]">
     <div class="flow-card-top">
      <div class="flow-card-heading">
       <span class="flow-cover" :class="cardTheme(card).tone"><Icon :name="cardTheme(card).icon" :size="22"/></span>
       <div class="flow-card-title">
        <h2>{{card.flow.name}}</h2>
        <p v-if="card.preset" class="flow-card-tagline">{{cardTheme(card).tagline}}</p>
       </div>
      </div>
      <div class="flow-card-badges">
       <span class="badge" :class="card.preset?'neutral':'success'">{{card.preset?'预设流程':'我的流程'}}</span>
       <span class="badge neutral">v{{card.flow.version}}</span>
      </div>
     </div>
     <div class="flow-card-body">
      <p class="flow-card-desc">{{card.flow.description||'尚未填写流程说明。'}}</p>
      <div class="flow-card-facts">
       <span><Icon name="PanelsTopLeft" :size="13"/>{{templateName(card.flow.baseTemplate)}}</span>
       <span><Icon name="GitBranch" :size="13"/>{{card.flow.steps.length}} 个步骤</span>
      </div>
      <div class="flow-step-preview" v-if="card.flow.steps.length">
       <span v-for="step in card.flow.steps.slice(0,4)" :key="step.id">{{step.name}}</span>
       <em v-if="card.flow.steps.length>4">+{{card.flow.steps.length-4}}</em>
      </div>
      <div class="flow-step-preview empty" v-else><em>空白流程 · 打开编辑添加步骤</em></div>
     </div>
     <div class="flow-card-actions">
      <button type="button" class="btn primary" :disabled="!card.flow.steps.length" @click="useFlow(card.flow)"><Icon name="Play" :size="15"/>使用流程</button>
      <button type="button" class="btn" @click="openPreview(card.flow)"><Icon name="Search" :size="15"/>只读预览</button>
      <button v-if="!card.preset" type="button" class="btn" @click="editLatest(card.flow)"><Icon name="Pencil" :size="15"/>编辑最新版</button>
      <button v-if="!card.preset" type="button" class="btn" @click="openHistory(card.flow)"><Icon name="Clock3" :size="15"/>浏览历史</button>
      <button type="button" class="btn" @click="copyPersonal(card.flow)"><Icon name="FolderHeart" :size="15"/>复制为我的流程</button>
     </div>
    </article>
   </div>
   <div v-else class="empty-state flows-empty">
    <span class="empty-orbit"><Icon name="Workflow" :size="32"/></span>
    <h2>{{search?'没有匹配的工作流':'还没有个人流程'}}</h2>
    <p>{{search?'换一个关键词，或切换筛选范围。':'可以从空白新建，也可以把预设复制为我的流程后继续修改。'}}</p>
    <div class="flows-empty-actions">
     <button v-if="search" type="button" class="btn" @click="search='';tab='ALL'">清空搜索</button>
     <button type="button" class="btn primary" @click="createBlank"><Icon name="Plus" :size="15"/>新建工作流</button>
    </div>
   </div>
  </template>

  <Dialog :open="!!previewFlow" :title="previewFlow?`流程预览 · ${previewFlow.name}`:'流程预览'" wide @close="previewFlow=null">
   <template v-if="previewFlow">
    <FlowPreview :flow="previewFlow" :components="components"/>
    <div class="dialog-actions preview-actions">
     <button type="button" class="btn" @click="previewFlow=null">关闭</button>
     <button type="button" class="btn primary" :disabled="!previewFlow.steps.length" @click="useFlow(previewFlow)"><Icon name="Play" :size="14"/>使用流程</button>
    </div>
   </template>
  </Dialog>

  <Dialog :open="!!historyId" :title="`版本历史 · ${personalLatest.find(f=>f.id===historyId)?.name??''}`" wide @close="closeHistory">
   <div class="history-list">
    <article v-for="(flow,index) in historyFlows" :key="flow.id+flow.version" class="history-item">
     <div class="history-main">
      <div class="history-top"><b>v{{flow.version}}</b><span v-if="index===0" class="badge success">最新版</span><span class="badge neutral">{{templateName(flow.baseTemplate)}}</span><span class="muted small">{{flow.steps.length}} 步</span></div>
      <p>{{flow.name}}</p>
      <small v-if="flow.description">{{flow.description}}</small>
      <div class="history-deps"><span v-for="step in flow.steps.slice(0,4)" :key="step.id">{{step.name}}<template v-if="step.dependsOn.length"> ← {{step.dependsOn.map(id=>nameOf(flow,id)).join('、')}}</template></span><em v-if="flow.steps.length>4">+{{flow.steps.length-4}}</em></div>
     </div>
     <div class="history-actions">
      <button type="button" class="btn" @click="openPreview(flow)"><Icon name="Search" :size="14"/>只读预览</button>
      <button type="button" class="btn" :disabled="!flow.steps.length" @click="useFlow(flow)"><Icon name="Play" :size="14"/>使用此版</button>
      <button type="button" class="btn" @click="copyOldVersion(flow)"><Icon name="FolderHeart" :size="14"/>从旧版复制</button>
     </div>
    </article>
    <p v-if="!historyFlows.length" class="empty-copy">暂无历史版本。</p>
   </div>
   <p class="history-note"><Icon name="ShieldCheck" :size="13"/>历史版本只读保留。「从旧版复制」会以该版步骤为起点生成草稿，保存时追加为 v{{historyLatest+1}}，不会改写旧版。</p>
  </Dialog>

  <NewProject :open="newProject.open" :workflow-id="newProject.workflowId" :workflow-version="newProject.workflowVersion" @close="newProject.open=false"/>
 </div>
</template>
<style scoped>
.flows-page{display:flex;flex-direction:column}
.flows-heading{margin-bottom:22px}
.flows-heading p{max-width:760px}
.flows-filter{margin-bottom:18px}
.flow-card-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(320px,1fr));gap:18px}
.flow-card-grid.few-cards{grid-template-columns:repeat(2,minmax(0,1fr))}
.flow-card-grid.single-card{grid-template-columns:minmax(0,620px)}
.flow-card-item{display:flex;flex-direction:column;background:#fff;border:1px solid var(--line);border-radius:13px;overflow:hidden;transition:border-color .18s,box-shadow .18s,transform .18s;min-width:0}
.flow-card-item:hover{border-color:#c3c9dd;box-shadow:0 14px 30px -24px #1a2140;transform:translateY(-2px)}
.flow-card-top{display:flex;align-items:flex-start;justify-content:space-between;gap:12px;padding:17px 19px 4px}
.flow-card-heading{display:flex;align-items:center;gap:12px;min-width:0}
.flow-cover{display:inline-flex;align-items:center;justify-content:center;width:44px;height:44px;border-radius:11px;flex-shrink:0}
.flow-cover.finance{background:#e4efe8;color:#3f735d}
.flow-cover.narrative{background:#f4ebdc;color:#8f6a3d}
.flow-cover.tech{background:#e8ecf8;color:#4e5ba8}
.flow-cover.history{background:#f1eee6;color:#7a6d52}
.flow-cover.mine{background:#eef0fc;color:#5d64c4}
.flow-card-item.tone-finance{border-top:3px solid #8fb8a3}
.flow-card-item.tone-narrative{border-top:3px solid #c9a878}
.flow-card-item.tone-tech{border-top:3px solid #9ba6dd}
.flow-card-item.tone-history{border-top:3px solid #b3a88f}
.flow-card-item.tone-mine{border-top:3px solid #b3b8e8}
.flow-card-badges{display:flex;gap:5px;flex-shrink:0;padding-top:2px}
.flow-card-badges .badge{font-size:10px;padding:3px 8px}
.flow-card-title{min-width:0}
.flow-card-title h2{font-size:18px;line-height:1.35;overflow-wrap:anywhere}
.flow-card-tagline{font-size:12px;color:#7d8498;margin-top:4px;letter-spacing:.2px}
.flow-card-body{padding:8px 19px 14px;flex:1;display:flex;flex-direction:column}
.flow-card-desc{font-size:12px;line-height:1.75;color:#6f778c;margin:6px 0 11px;min-height:42px;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
.flow-card-facts{display:flex;align-items:center;gap:12px;flex-wrap:wrap;font-size:11px;color:#6c7489}
.flow-card-facts>span{display:inline-flex;align-items:center;gap:5px}
.flow-step-preview{display:flex;flex-wrap:wrap;gap:5px;margin-top:10px;min-height:24px;align-items:center}
.flow-step-preview span{font-size:11px;color:#5e6784;background:#f5f6fb;border:1px solid #eceef6;border-radius:5px;padding:3px 7px;max-width:130px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.flow-step-preview em{font-style:normal;font-size:11px;color:#8d94a7}
.flow-step-preview.empty em{color:#a0a6b5}
.flow-card-actions{display:flex;flex-wrap:wrap;gap:8px;padding:13px 19px 15px;border-top:1px solid #f0f1f5;background:#fcfcfe}
.flow-card-actions .btn{min-height:36px;padding:8px 13px;font-size:12px;gap:6px}
.flow-card-actions .btn.primary{background:#292d3b;color:#fff;padding-left:16px;padding-right:16px}
.flows-empty{border:1px dashed #d8dcea;border-radius:13px;background:#fafbfe;padding:48px 20px}
.flows-empty-actions{display:flex;gap:8px;flex-wrap:wrap;justify-content:center}
.preview-actions{margin-top:14px}
.history-list{display:flex;flex-direction:column;gap:10px;max-height:60vh;overflow:auto;padding-right:2px;scrollbar-width:thin}
.history-item{display:flex;gap:14px;align-items:center;justify-content:space-between;border:1px solid var(--line);border-radius:10px;padding:13px 15px;background:#fcfcfe}
.history-main{min-width:0;flex:1}
.history-top{display:flex;align-items:center;gap:6px;flex-wrap:wrap;font-size:12px}
.history-top b{color:#293046}
.history-main p{font-size:12px;color:#4c5468;margin:6px 0 0;overflow-wrap:anywhere}
.history-main>small{display:block;font-size:11px;color:#8b92a4;margin-top:4px;line-height:1.6}
.history-deps{display:flex;flex-wrap:wrap;gap:5px;margin-top:8px}
.history-deps span{font-size:10px;background:#f1f3f9;border-radius:4px;padding:3px 6px;color:#69718a}
.history-deps em{font-style:normal;font-size:10px;color:#8d94a7;align-self:center}
.history-actions{display:flex;flex-wrap:wrap;gap:7px;justify-content:flex-end;flex-shrink:0}
.history-actions .btn{min-height:34px;padding:7px 11px;font-size:11px}
.history-note{display:flex;gap:6px;align-items:flex-start;font-size:11px;line-height:1.7;color:#8a90a2;margin:12px 0 0}
@media(max-width:1200px){.flow-card-grid{grid-template-columns:repeat(auto-fill,minmax(300px,1fr))}.flow-card-grid.few-cards{grid-template-columns:repeat(2,minmax(0,1fr))}}
@media(max-width:860px){.history-item{flex-direction:column;align-items:flex-start}.history-actions{justify-content:flex-start}}
@media(max-width:760px){.flow-card-grid,.flow-card-grid.few-cards,.flow-card-grid.single-card{grid-template-columns:1fr}.flows-heading{align-items:flex-start}.flows-heading .btn{margin-top:6px}.flows-filter{align-items:stretch}.flows-filter .inline-search{width:100%}.flow-card-actions .btn{flex:1 1 calc(50% - 8px)}.flow-card-actions .btn.primary{flex:1 1 100%}.flow-card-top{padding:15px 15px 4px}.flow-card-body{padding:8px 15px 12px}.flow-card-actions{padding:12px 15px 14px}}
</style>
