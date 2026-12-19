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
        <div class="inline-search wide">
          <Icon name="Search" :size="15"/>
          <input v-model="search" placeholder="搜索流程名称、步骤或说明" aria-label="搜索工作流">
        </div>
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
            <div class="history-top">
              <b>v{{flow.version}}</b>
              <span v-if="index===0" class="badge success">最新版</span>
              <span class="badge neutral">{{templateName(flow.baseTemplate)}}</span>
              <span class="muted small">{{flow.steps.length}} 步</span>
            </div>
            <p>{{flow.name}}</p>
            <small v-if="flow.description">{{flow.description}}</small>
            <div class="history-deps">
              <span v-for="step in flow.steps.slice(0,4)" :key="step.id">{{step.name}}<template v-if="step.dependsOn.length"> ← {{step.dependsOn.map(id=>nameOf(flow,id)).join('、')}}</template></span>
              <em v-if="flow.steps.length>4">+{{flow.steps.length-4}}</em>
            </div>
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
.flows-page{--ink:#18213D;--muted:#596781;--line:#DFE5F0;--accent:#5146E5;--soft:#EEEDFF;--green:#08775D;--bg:#F4F6FA;display:flex;flex-direction:column;padding-top:26px;padding-bottom:56px;color:var(--ink);font-size:14px;min-width:0}

.flows-page .btn{display:inline-flex;align-items:center;justify-content:center;gap:6px;min-height:40px;padding:0 14px;border:1px solid #D9DEEB;border-radius:10px;background:#fff;color:#2B3350;font-size:13px;font-weight:600;line-height:1.2;text-decoration:none;white-space:nowrap;cursor:pointer;transition:background .15s,border-color .15s,box-shadow .15s}
.flows-page .btn:hover:not(:disabled){background:#F5F7FC;border-color:#C3CBE0}
.flows-page .btn:focus-visible{outline:2px solid var(--accent);outline-offset:2px}
.flows-page .btn.primary{background:var(--accent);border-color:var(--accent);color:#fff;box-shadow:0 4px 12px rgba(81,70,229,.22)}
.flows-page .btn.primary:hover:not(:disabled){background:#4338D1;border-color:#4338D1}
.flows-page .btn.primary:disabled{box-shadow:none}

.flows-heading{display:flex;align-items:flex-end;justify-content:space-between;gap:14px 20px;flex-wrap:wrap;margin-bottom:16px}
.flows-heading>div{min-width:0;flex:1 1 320px}
.flows-heading .page-eyebrow{display:block;margin-bottom:4px;font-size:12px;font-weight:600;letter-spacing:.06em;color:var(--accent)}
.flows-heading h1{margin:0;font-size:26px;line-height:1.25;font-weight:650;letter-spacing:-.02em;color:var(--ink)}
.flows-heading .heading-dot{color:var(--accent)}
.flows-heading p{margin:6px 0 0;max-width:64ch;font-size:13px;line-height:1.6;color:var(--muted)}
.flows-heading .btn{flex:none;min-width:132px;min-height:42px}

.flows-filter{display:flex;align-items:center;justify-content:space-between;gap:10px 14px;flex-wrap:wrap;margin-bottom:18px;padding:8px;border:1px solid var(--line);border-radius:14px;background:#fff;box-shadow:0 1px 2px rgba(24,33,61,.04)}
.flows-filter .segmented{display:inline-flex;align-items:center;gap:2px;padding:3px;border-radius:10px;background:#EEF1F7}
.flows-filter .segmented button{min-height:36px;padding:0 14px;border:0;border-radius:8px;background:transparent;color:var(--muted);font-size:13px;font-weight:600;white-space:nowrap;cursor:pointer;transition:background .15s,color .15s,box-shadow .15s}
.flows-filter .segmented button:hover{color:var(--ink)}
.flows-filter .segmented button.selected{background:#fff;color:var(--accent);box-shadow:0 1px 3px rgba(24,33,61,.12)}
.flows-filter .segmented button:focus-visible{outline:2px solid var(--accent);outline-offset:1px}
.flows-filter .inline-search{display:flex;align-items:center;gap:7px;flex:0 1 320px;min-width:0;min-height:40px;padding:0 11px;border:1px solid #D9DEEB;border-radius:10px;background:#F8F9FC;color:var(--muted);transition:border-color .15s,box-shadow .15s}
.flows-filter .inline-search:focus-within{border-color:var(--accent);background:#fff;box-shadow:0 0 0 3px rgba(81,70,229,.12)}
.flows-filter .inline-search input{width:100%;min-width:0;min-height:38px;padding:4px 0;border:0;background:transparent;color:var(--ink);font-size:13px;outline:none;box-shadow:none}

.flow-card-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(320px,1fr));gap:16px}
.flow-card-grid.few-cards{grid-template-columns:repeat(2,minmax(0,1fr))}
.flow-card-grid.single-card{grid-template-columns:minmax(0,560px)}
.flow-card-item{display:flex;flex-direction:column;min-width:0;border:1px solid var(--line);border-radius:14px;background:#fff;overflow:hidden;box-shadow:0 1px 2px rgba(24,33,61,.04);transition:border-color .18s,box-shadow .18s,transform .18s}
.flow-card-item:hover{border-color:#C7CEEC;box-shadow:0 14px 30px -22px rgba(24,33,61,.35);transform:translateY(-2px)}
.flow-card-top{display:flex;align-items:flex-start;justify-content:space-between;gap:10px 12px;padding:18px 18px 4px}
.flow-card-heading{display:flex;align-items:center;gap:12px;min-width:0}
.flow-cover{display:inline-flex;align-items:center;justify-content:center;flex:none;width:46px;height:46px;border-radius:12px}
.flow-cover.finance{background:#E3F4ED;color:#08775D}
.flow-cover.narrative{background:#FDF1DF;color:#9A6413}
.flow-cover.tech{background:#EAE9FF;color:#463CD4}
.flow-cover.history{background:#EDF1F8;color:#4A5B7C}
.flow-cover.mine{background:var(--soft);color:var(--accent)}
.flow-cover.preset{background:var(--soft);color:var(--accent)}
.flow-card-title{min-width:0}
.flow-card-title h2{margin:0;font-size:17px;line-height:1.35;font-weight:650;letter-spacing:-.01em;color:var(--ink);overflow-wrap:anywhere}
.flow-card-tagline{margin:3px 0 0;font-size:12px;line-height:1.5;color:var(--muted)}
.flow-card-badges{display:flex;align-items:center;gap:5px;flex:none;flex-wrap:wrap;justify-content:flex-end;padding-top:2px}
.flow-card-badges .badge{padding:3px 8px;border-radius:999px;font-size:12px;font-weight:600;line-height:1.4;white-space:nowrap;background:#F1F4FA;color:#596781;border:0}
.flow-card-badges .badge.success{background:#E4F5EE;color:var(--green)}
.flow-card-body{display:flex;flex:1;flex-direction:column;padding:8px 18px 14px}
.flow-card-desc{display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;min-height:43px;margin:6px 0 10px;font-size:13px;line-height:1.65;color:var(--muted);overflow-wrap:anywhere}
.flow-card-facts{display:flex;align-items:center;gap:6px 14px;flex-wrap:wrap;font-size:12px;color:#5D6A84}
.flow-card-facts>span{display:inline-flex;align-items:center;gap:5px}
.flow-card-facts svg{color:#8491A8}
.flow-step-preview{display:flex;align-items:center;flex-wrap:wrap;gap:5px;min-height:24px;margin-top:10px}
.flow-step-preview span{max-width:140px;padding:3px 8px;border:1px solid #E6EAF3;border-radius:7px;background:#F5F7FB;color:#4A5670;font-size:12px;line-height:1.5;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.flow-step-preview em{font-style:normal;font-size:12px;color:#8491A8}
.flow-step-preview.empty em{color:#9AA5B8}
.flow-card-actions{display:flex;flex-wrap:wrap;gap:8px;padding:12px 18px 14px;border-top:1px solid #EEF1F6;background:#FBFCFE}
.flow-card-actions .btn{min-height:36px;padding:0 12px;font-size:12.5px}
.flow-card-actions .btn.primary{flex:1 1 100%;min-height:40px;font-size:13px;box-shadow:none}
.flow-card-actions .btn:not(.primary){flex:1 1 calc(50% - 4px);min-width:0}

.flows-empty{align-items:center;justify-items:center;gap:10px;padding:48px 20px;border:1px dashed #CFD6E6;border-radius:14px;background:#FAFBFE;text-align:center}
.flows-empty .empty-orbit{display:inline-flex;align-items:center;justify-content:center;width:64px;height:64px;border-radius:18px;background:var(--soft);color:var(--accent)}
.flows-empty h2{font-size:18px;font-weight:650;color:var(--ink)}
.flows-empty p{max-width:44ch;margin:0;font-size:13px;line-height:1.65;color:var(--muted)}
.flows-empty-actions{display:flex;flex-wrap:wrap;justify-content:center;gap:8px;margin-top:6px}

.preview-actions{margin-top:14px}
.history-list{display:flex;flex-direction:column;gap:10px;max-height:60vh;overflow:auto;padding-right:2px;scrollbar-width:thin}
.history-item{display:flex;align-items:center;justify-content:space-between;gap:12px 16px;padding:13px 15px;border:1px solid var(--line);border-radius:12px;background:#FBFCFE;min-width:0}
.history-main{flex:1;min-width:0}
.history-top{display:flex;align-items:center;gap:6px;flex-wrap:wrap;font-size:12px}
.history-top b{display:inline-flex;align-items:center;justify-content:center;min-height:24px;padding:0 8px;border-radius:7px;background:var(--soft);color:var(--accent);font-size:12px;font-weight:700;font-variant-numeric:tabular-nums}
.history-main p{margin:6px 0 0;font-size:13.5px;font-weight:600;color:var(--ink);overflow-wrap:anywhere}
.history-main>small{display:block;margin-top:4px;font-size:12px;line-height:1.6;color:var(--muted);overflow-wrap:anywhere}
.history-deps{display:flex;flex-wrap:wrap;gap:5px;margin-top:8px}
.history-deps span{padding:3px 7px;border-radius:6px;background:#F1F4FA;color:#5D6A84;font-size:12px;line-height:1.5;overflow-wrap:anywhere}
.history-deps em{font-style:normal;align-self:center;font-size:12px;color:#8491A8}
.history-actions{display:flex;flex-wrap:wrap;justify-content:flex-end;gap:7px;flex:none}
.history-actions .btn{min-height:36px;padding:0 11px;font-size:12.5px}
.history-note{display:flex;align-items:flex-start;gap:6px;margin:12px 0 0;font-size:12px;line-height:1.65;color:var(--muted)}
.history-note svg{flex:none;margin-top:2px;color:var(--accent)}
.empty-copy{margin:0;padding:18px 0;font-size:13px;color:var(--muted);text-align:center}

@media(max-width:1200px){
  .flow-card-grid{grid-template-columns:repeat(auto-fill,minmax(300px,1fr))}
  .flow-card-grid.few-cards{grid-template-columns:repeat(2,minmax(0,1fr))}
}
@media(max-width:860px){
  .history-item{flex-direction:column;align-items:flex-start}
  .history-actions{justify-content:flex-start}
}
@media(max-width:760px){
  .flows-page{padding-top:18px;padding-bottom:40px}
  .flows-heading{align-items:stretch;margin-bottom:14px}
  .flows-heading h1{font-size:23px}
  .flows-heading .btn{width:100%;align-self:stretch}
  .flow-card-grid,.flow-card-grid.few-cards,.flow-card-grid.single-card{grid-template-columns:minmax(0,1fr);gap:12px}
  .flows-filter{align-items:stretch;padding:8px}
  .flows-filter .segmented{display:flex;width:100%;overflow-x:auto;scrollbar-width:none}
  .flows-filter .segmented button{flex:1 1 auto;min-height:40px;padding:0 10px}
  .flows-filter .inline-search{flex:1 1 100%;width:100%;min-height:44px}
  .flow-card-top{padding:15px 15px 4px;flex-wrap:wrap}
  .flow-card-body{padding:8px 15px 12px}
  .flow-card-actions{padding:12px 15px 14px}
  .flow-card-actions .btn{min-height:42px;font-size:13px}
  .flow-card-actions .btn.primary{min-height:46px}
  .history-actions{width:100%}
  .history-actions .btn{flex:1 1 100%;min-height:40px}
}
@media(max-width:380px){
  .flow-card-badges{padding-top:0}
  .flow-card-top{gap:8px}
}
@media(prefers-reduced-motion:reduce){
  .flow-card-item,.flows-page .btn,.flows-filter .segmented button{transition:none}
  .flow-card-item:hover{transform:none}
}
</style>
