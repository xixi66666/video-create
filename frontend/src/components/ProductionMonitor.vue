<script setup lang="ts">
import {computed,onBeforeUnmount,onMounted,ref,watch} from 'vue'
import {useWorkbench} from '../stores/workbench'
import {blockingReasons,canSkipNode,projectActive,statusNames,templateNode,type Catalog,type NodeDefinition,type NodeStatus,type Project} from '../lib/domain'
import {componentKindNames,effectiveRoleForNode,stepComponent,workflowStatusNames} from '../lib/project-flow'
import {stepStatus} from '../lib/workflows'
import ProductionGraph from './ProductionGraph.vue'
import Icon from './Icon.vue'

const props=defineProps<{catalog:Catalog;project?:Project;selectedId:string}>()
const emit=defineEmits<{select:[id:string]}>()
const store=useWorkbench()

// 只读低频刷新：最多每 30 秒读取一次工作区，页面隐藏或组件卸载后不再发起。
const AUTO_REFRESH_MS=30_000
const AUTO_CHECK_MS=10_000
const refreshing=ref(false)
const stale=ref(false)
const lastUpdatedAt=ref<number|null>(null)
let timer:ReturnType<typeof setInterval>|undefined
let lastAttemptAt=0
let generation=0
let disposed=false

const projectId=computed(()=>props.project?.id??'')

function stopTimer(){if(timer!==undefined){clearInterval(timer);timer=undefined}}
function startTimer(){
 stopTimer()
 if(!projectId.value||typeof window==='undefined')return
 timer=setInterval(()=>{
  if(typeof document==='undefined'||document.visibilityState!=='visible')return
  if(refreshing.value||!projectId.value)return
  if(Date.now()-lastAttemptAt>=AUTO_REFRESH_MS)void refresh()
 },AUTO_CHECK_MS)
}
async function refresh(){
 const id=projectId.value
 if(disposed||refreshing.value||!id)return
 const currentGeneration=generation
 refreshing.value=true
 lastAttemptAt=Date.now()
 let ok=false
 try{ok=await store.init()}catch{ok=false}
 if(disposed)return
 refreshing.value=false
 // 切换作品或卸载后返回的结果只结束刷新状态，不把旧作品的失败标记写到新作品上。
 if(currentGeneration!==generation||projectId.value!==id)return
 if(ok){stale.value=false;lastUpdatedAt.value=Date.now()}
 else stale.value=true
}
function manualRefresh(){void refresh()}
function onVisibilityChange(){
 if(typeof document==='undefined'||document.visibilityState!=='visible')return
 if(refreshing.value||!projectId.value)return
 if(Date.now()-lastAttemptAt>=AUTO_REFRESH_MS)void refresh()
}
watch(projectId,()=>{
 generation+=1
 stale.value=false
 lastUpdatedAt.value=null
 lastAttemptAt=Date.now()
 startTimer()
})
onMounted(()=>{
 disposed=false
 lastAttemptAt=Date.now()
 document.addEventListener('visibilitychange',onVisibilityChange)
 startTimer()
})
onBeforeUnmount(()=>{
 disposed=true
 generation+=1
 stopTimer()
 document.removeEventListener('visibilitychange',onVisibilityChange)
})

const node=computed<NodeDefinition|undefined>(()=>props.catalog.nodes.find(item=>item.id===props.selectedId)??props.catalog.nodes.find(item=>item.id==='N22')??props.catalog.nodes[0])
// 按作品模板解析节点：协作方式、适用模式与阻塞判断都使用模板覆盖后的定义。
const effectiveNode=computed<NodeDefinition|undefined>(()=>{
 const def=node.value
 if(!def)return undefined
 return props.project?templateNode(props.catalog,props.project.template,def):def
})
const graphSelectedId=computed(()=>node.value?.id??'')
const nodeState=computed(()=>node.value&&props.project?props.project.nodes[node.value.id]:undefined)
const status=computed<NodeStatus>(()=>nodeState.value?.status??'NOT_STARTED')
const statusTones:Record<NodeStatus,string>={NOT_STARTED:'idle',DRAFT:'draft',COMPLETED:'completed',SKIPPED:'skipped',NEEDS_REVALIDATION:'review'}
const statusTone=computed(()=>statusTones[status.value])

const agentName=(id:string)=>props.catalog.agents.find(agent=>agent.id===id)?.name??id
const expert=computed(()=>{
 const def=node.value
 if(!def)return {id:'',name:'',overridden:false}
 if(props.project){
  const effective=effectiveRoleForNode(props.project,def.id,def.agentRole)
  return {id:effective.role,name:agentName(effective.role),overridden:effective.overridden}
 }
 return {id:def.agentRole,name:agentName(def.agentRole),overridden:false}
})
const responsibilityName=computed(()=>{
 const value=effectiveNode.value?.responsibility
 return value==='A'?'条件明确可自动执行':value==='B'?'人机协作':'人工主导'
})
const responsibilityOverridden=computed(()=>!!(props.project&&node.value&&effectiveNode.value&&effectiveNode.value.responsibility!==node.value.responsibility))
const templateName=computed(()=>props.project?props.catalog.templates.find(item=>item.id===props.project!.template)?.name??props.project.template:'')
const templateModeNames:Record<string,string>={HUMAN:'人工执行',CONDITIONAL:'按条件可不适用',SCREEN_CAPTURE:'录屏采集',EXTERNAL_OR_MANUAL:'外部生成或人工上传',HUMAN_OR_TTS:'人工配音或项目 TTS'}
const templateModeLabel=computed(()=>{const mode=effectiveNode.value?.templateMode;return mode?templateModeNames[mode]??mode:''})

interface LinkedNode{id:string;name:string}
const nameOf=(id:string)=>props.catalog.nodes.find(item=>item.id===id)?.name??id
const upstream=computed<LinkedNode[]>(()=>(node.value?.dependsOn??[]).map(id=>({id,name:nameOf(id)})))
const downstream=computed<LinkedNode[]>(()=>{
 const current=node.value
 if(!current)return []
 return props.catalog.nodes.filter(item=>item.dependsOn.includes(current.id)).map(item=>({id:item.id,name:item.name}))
})
function selectNode(id:string){if(id)emit('select',id)}

const blockers=computed(()=>{
 const def=effectiveNode.value
 return def&&props.project?blockingReasons(props.project,def,props.catalog):[]
})
const skipAllowed=computed(()=>{
 const def=effectiveNode.value
 return !!(def&&props.project&&canSkipNode(props.project,def,props.catalog))
})
const skipReasonText=computed(()=>nodeState.value?.skipReason?.trim()||'未记录原因')
const relatedSteps=computed(()=>{
 const project=props.project,current=node.value
 if(!project?.workflow||!current)return []
 return project.workflow.steps.filter(step=>stepComponent(step)?.nodeId===current.id).map(step=>({step,component:stepComponent(step),status:stepStatus(project,step)}))
})

const totalNodes=computed(()=>props.catalog.nodes.length)
const progressCounts=computed(()=>{
 const counts={completed:0,skipped:0,review:0,draft:0,notStarted:0,ready:0}
 const project=props.project
 if(!project)return counts
 const active=projectActive(project)
 for(const def of props.catalog.nodes){
  const value=project.nodes[def.id]?.status??'NOT_STARTED'
  if(value==='COMPLETED')counts.completed+=1
  else if(value==='SKIPPED')counts.skipped+=1
  else if(value==='NEEDS_REVALIDATION')counts.review+=1
  else if(value==='DRAFT')counts.draft+=1
  else{
   counts.notStarted+=1
   if(active&&blockingReasons(project,templateNode(props.catalog,project.template,def),props.catalog).length===0)counts.ready+=1
  }
 }
 return counts
})
function percent(count:number){return totalNodes.value?`${(count/totalNodes.value*100).toFixed(3)}%`:'0%'}
const progressText=computed(()=>`已完成 ${progressCounts.value.completed} 个，不适用 ${progressCounts.value.skipped} 个，共 ${totalNodes.value} 个活动节点`)

const refreshNote=computed(()=>{
 if(!props.project)return '选择作品后每 30 秒自动刷新'
 if(refreshing.value)return '正在刷新…'
 if(stale.value)return '刷新失败 · 当前显示旧数据'
 if(lastUpdatedAt.value)return `已更新 ${new Date(lastUpdatedAt.value).toLocaleTimeString('zh-CN',{hour12:false})} · 每 30 秒自动刷新`
 return '每 30 秒自动刷新 · 可手动刷新'
})

// 图例与项目状态计数合并：有作品时直接在对应状态后显示真实数量。
const legend=computed(()=>[
 {label:'当前选中',tone:'selected',count:null as number|null},
 {label:'已完成',tone:'completed',count:progressCounts.value.completed},
 {label:'草稿',tone:'draft',count:progressCounts.value.draft},
 {label:'需复查',tone:'review',count:progressCounts.value.review},
 {label:'不适用',tone:'skipped',count:progressCounts.value.skipped},
 {label:'未开始',tone:'idle',count:progressCounts.value.notStarted}
])
</script>
<template>
 <section class="production-monitor" aria-label="制作流程动态观察">
  <header class="monitor-top">
   <div class="monitor-title">
    <span class="monitor-eyebrow">Production Flow Monitor</span>
    <div class="monitor-title-row">
     <h2>流程动态观察</h2>
     <span :class="['monitor-mode',project?'has-project':'is-general']">{{project?'作品已关联 · 只读':'通用流程 · 只读'}}</span>
     <span class="monitor-node-count">{{totalNodes}} 个活动节点</span>
    </div>
   </div>
   <div class="monitor-refresh-wrap">
    <span :class="['monitor-refresh-note',{stale}]" role="status" aria-live="polite">{{refreshNote}}</span>
    <button type="button" class="monitor-refresh" :disabled="!project||refreshing" :aria-busy="refreshing" title="仅页面可见时每 30 秒自动读取工作区，也可随时手动刷新" @click="manualRefresh">
     <Icon name="RotateCcw" :size="14"/><span>刷新状态</span>
    </button>
   </div>
  </header>

  <div v-if="project" class="monitor-progress">
   <div class="monitor-progress-copy">
    <b class="monitor-project-name" :title="project.title">{{project.title}}</b>
    <span class="monitor-ready" title="统计未开始且无阻塞的节点；暂停的作品不计入"><i aria-hidden="true"/>可开始 <b>{{progressCounts.ready}}</b></span>
   </div>
   <div class="monitor-progress-bar" role="progressbar" aria-label="项目节点进度" :aria-valuemin="0" :aria-valuemax="totalNodes" :aria-valuenow="progressCounts.completed" :aria-valuetext="progressText">
    <span v-if="progressCounts.completed" class="seg completed" :style="{width:percent(progressCounts.completed)}"/>
    <span v-if="progressCounts.skipped" class="seg skipped" :style="{width:percent(progressCounts.skipped)}"/>
    <span v-if="progressCounts.review" class="seg review" :style="{width:percent(progressCounts.review)}"/>
    <span v-if="progressCounts.draft" class="seg draft" :style="{width:percent(progressCounts.draft)}"/>
    <span v-if="progressCounts.notStarted" class="seg idle" :style="{width:percent(progressCounts.notStarted)}"/>
   </div>
  </div>
  <p v-else class="monitor-general-note"><span class="monitor-pulse" aria-hidden="true"/>通用流程 · 未关联作品，不显示状态、进度与阻塞。</p>

  <ul class="monitor-legend" aria-label="节点状态图例">
   <li v-for="item in legend" :key="item.label" :class="[item.tone,{'has-count':project&&item.count!==null}]"><i :class="['swatch',item.tone]" aria-hidden="true"/><span class="legend-label">{{item.label}}<template v-if="project&&item.count!==null"> <b class="legend-count">{{item.count}}</b></template></span></li>
  </ul>

  <div class="monitor-graph">
   <ProductionGraph :catalog="catalog" :project="project" :selected-id="graphSelectedId" @select="selectNode"/>
  </div>

  <div v-if="node" :class="['selection-dock',{'has-preview':!!$slots.default}]">
   <div class="flow-inspector" aria-label="选中节点检查栏">
    <div class="inspector-overview">
     <div class="inspector-head">
      <code class="node-code">{{node.id}}</code>
      <h3>{{node.name}}</h3>
      <span v-if="project" :class="['state-chip',statusTone]">{{statusNames[status]}}</span>
      <span v-else class="state-chip general">通用模式</span>
     </div>
     <dl class="inspector-facts">
      <div><dt>负责专家</dt><dd>{{expert.name}}<span class="fact-sub">{{expert.id}}</span><em v-if="expert.overridden" class="fact-override">工作流覆盖</em></dd></div>
      <div><dt>协作方式</dt><dd>{{responsibilityName}}<em v-if="responsibilityOverridden" class="fact-override">模板覆盖</em></dd></div>
      <div>
       <dt>专业步骤</dt>
       <dd v-if="!project">选择作品后显示</dd>
       <dd v-else-if="!project.workflow">该作品未绑定专业工作流</dd>
       <dd v-else>{{relatedSteps.length?`${relatedSteps.length} 个`:'无关联专业步骤'}}</dd>
      </div>
     </dl>
     <p v-if="!project" class="inspector-hint">通用模式仅展示节点目录信息；选择作品后可查看节点状态、阻塞原因与关联专业步骤。</p>
    </div>

    <div class="inspector-state">
     <div class="dep-groups">
      <div class="inspector-block">
       <h4>上游依赖</h4>
       <div v-if="upstream.length" class="dep-list">
        <button v-for="dep in upstream" :key="dep.id" type="button" class="dep-chip" @click="selectNode(dep.id)"><code>{{dep.id}}</code><span>{{dep.name}}</span></button>
       </div>
       <p v-else class="muted-line">无上游节点。</p>
      </div>
      <div class="inspector-block">
       <h4>下游节点</h4>
       <div v-if="downstream.length" class="dep-list">
        <button v-for="dep in downstream" :key="dep.id" type="button" class="dep-chip" @click="selectNode(dep.id)"><code>{{dep.id}}</code><span>{{dep.name}}</span></button>
       </div>
       <p v-else class="muted-line">无下游节点，是本路线的收尾。</p>
      </div>
     </div>
     <div v-if="project?.workflow" class="inspector-block">
      <h4>相关专业步骤</h4>
      <div v-if="relatedSteps.length" class="dep-list">
       <span v-for="item in relatedSteps" :key="item.step.id" class="step-chip"><b>{{item.step.name}}</b><small>{{item.component?componentKindNames[item.component.kind]:'步骤'}} · {{workflowStatusNames[item.status]}}</small></span>
      </div>
      <p v-else class="muted-line">当前工作流没有挂接此节点的专业步骤。</p>
     </div>
     <template v-if="project">
      <div class="inspector-block">
       <h4>阻塞原因</h4>
       <ul v-if="blockers.length" class="reason-list"><li v-for="(reason,index) in blockers" :key="index">{{reason}}</li></ul>
       <p v-else class="muted-line ok">暂无阻塞。</p>
      </div>
      <div class="inspector-block">
       <h4>适用与不适用</h4>
       <p class="applicability-line"><b>目录适用：</b>{{effectiveNode?.applicability??node.applicability}}</p>
       <p v-if="templateModeLabel" class="applicability-line"><b>模板模式：</b>{{templateModeLabel}}<span class="fact-sub">{{templateName}}</span></p>
       <p v-if="status==='SKIPPED'" class="skip-reason"><b>不适用原因：</b>{{skipReasonText}}</p>
       <p v-else-if="skipAllowed" class="muted-line">当前作品模板下可按条件标记不适用并填写原因。</p>
      </div>
     </template>
    </div>
   </div>

   <div v-if="$slots.default" class="inspector-preview"><slot/></div>
  </div>
 </section>
</template>
<style scoped>
.production-monitor{
 --pm-cyan:#4fe4ef;
 --pm-mint:#63e6b0;
 --pm-amber:#f6b94a;
 --pm-coral:#ff7f76;
 --pm-graypurple:#a9a3d4;
 --pm-bluegray:#7f97b8;
 --pm-ink:#e8f2fc;
 --pm-ink-2:#c2d5e9;
 --pm-muted:#8ba3bf;
 --pm-line:rgba(112,160,204,.18);
 box-sizing:border-box;
 position:relative;
 min-width:0;
 max-width:100%;
 margin:0 0 14px;
 padding:16px 18px 16px;
 border:1px solid rgba(79,228,239,.2);
 border-radius:16px;
 background:
  radial-gradient(900px 300px at 92% -30%,rgba(79,228,239,.14),transparent 62%),
  radial-gradient(760px 280px at -8% 118%,rgba(63,115,196,.2),transparent 68%),
  linear-gradient(rgba(79,228,239,.032) 1px,transparent 1px),
  linear-gradient(90deg,rgba(79,228,239,.032) 1px,transparent 1px),
  #091321;
 background-size:auto,auto,26px 26px,26px 26px,auto;
 box-shadow:0 14px 34px rgba(6,15,28,.22),inset 0 1px 0 rgba(255,255,255,.05);
 color:var(--pm-ink);
 font-size:13px;
 line-height:1.5;
}
.production-monitor *{box-sizing:border-box}

/* 顶部：标题、真实进度、图例 */
.monitor-top{display:flex;align-items:flex-start;justify-content:space-between;gap:10px 16px;flex-wrap:wrap;margin-bottom:10px;min-width:0}
.monitor-title{flex:1 1 240px;min-width:0}
.monitor-eyebrow{display:inline-flex;align-items:center;gap:6px;font-family:ui-monospace,SFMono-Regular,Consolas,monospace;font-size:10px;font-weight:600;line-height:1.6;letter-spacing:.18em;text-transform:uppercase;color:#6fe9f2}
.monitor-eyebrow::before{content:'';flex:none;width:6px;height:6px;border-radius:50%;background:var(--pm-cyan);box-shadow:0 0 8px rgba(79,228,239,.75)}
.monitor-title-row{display:flex;align-items:center;gap:6px 10px;flex-wrap:wrap;margin-top:3px;min-width:0}
.monitor-title-row h2{margin:0;font-size:19px;font-weight:650;line-height:1.3;letter-spacing:.01em;color:#f4f9ff;overflow-wrap:anywhere}
.monitor-mode{display:inline-flex;align-items:center;padding:2px 9px;border:1px solid rgba(127,151,184,.3);border-radius:999px;background:rgba(127,151,184,.12);font-size:11.5px;font-weight:600;line-height:1.6;color:#bed2e8;white-space:nowrap}
.monitor-mode.has-project{border-color:rgba(79,228,239,.36);background:rgba(79,228,239,.1);color:#a8f3f8}
.monitor-node-count{font-size:11.5px;line-height:1.6;color:var(--pm-muted);white-space:nowrap;font-variant-numeric:tabular-nums}
.monitor-refresh-wrap{display:flex;align-items:center;justify-content:flex-end;gap:6px 10px;flex-wrap:wrap;flex:0 1 auto;min-width:0;max-width:100%}
.monitor-refresh-note{font-size:12px;line-height:1.5;color:var(--pm-muted);overflow-wrap:anywhere;max-width:100%}
.monitor-refresh-note.stale{color:#ffb7b1;font-weight:600}
.monitor-refresh{display:inline-flex;align-items:center;justify-content:center;gap:6px;min-height:34px;padding:0 12px;border:1px solid rgba(79,228,239,.42);border-radius:9px;background:rgba(79,228,239,.1);color:#c4f8fb;font-size:13px;font-weight:600;line-height:1.2;white-space:nowrap;cursor:pointer;transition:background .15s ease,border-color .15s ease,color .15s ease}
.monitor-refresh>svg{flex:none}
.monitor-refresh:hover:not(:disabled){background:rgba(79,228,239,.18);border-color:var(--pm-cyan)}
.monitor-refresh:focus-visible{outline:2px solid var(--pm-cyan);outline-offset:2px}
.monitor-refresh:disabled{opacity:.52;cursor:not-allowed;border-color:rgba(127,151,184,.26);background:rgba(127,151,184,.08);color:#9ab1cb}

.monitor-progress{display:grid;grid-template-columns:minmax(0,1fr);gap:7px;margin-bottom:9px;min-width:0}
.monitor-progress-copy{display:flex;align-items:center;gap:5px 7px;flex-wrap:wrap;min-width:0}
.monitor-project-name{min-width:0;max-width:100%;font-size:13px;font-weight:650;line-height:1.5;color:#eaf4fe;overflow-wrap:anywhere}
.monitor-ready{display:inline-flex;align-items:center;gap:5px;padding:2px 8px;border:1px solid rgba(79,228,239,.3);border-radius:999px;background:rgba(79,228,239,.08);font-size:11.5px;font-weight:600;line-height:1.55;color:#9eeef4;white-space:nowrap;font-variant-numeric:tabular-nums}
.monitor-ready i{flex:none;width:6px;height:6px;border-radius:50%;background:var(--pm-cyan)}
.monitor-ready b{font-weight:700;color:#e3fdff}
.monitor-progress-bar{display:flex;width:100%;height:8px;min-width:0;border-radius:999px;background:rgba(127,151,184,.2);overflow:hidden}
.monitor-progress-bar .seg{display:block;height:100%;min-width:0;transition:width .2s ease}
.monitor-progress-bar .seg.completed{background:var(--pm-mint)}
.monitor-progress-bar .seg.skipped{background:var(--pm-graypurple)}
.monitor-progress-bar .seg.review{background:var(--pm-coral)}
.monitor-progress-bar .seg.draft{background:var(--pm-amber)}
.monitor-progress-bar .seg.idle{background:repeating-linear-gradient(135deg,rgba(127,151,184,.55) 0 3px,rgba(127,151,184,.26) 3px 6px)}
.monitor-general-note{display:flex;align-items:flex-start;gap:7px;margin:0 0 9px;padding:7px 10px;border:1px solid rgba(127,151,184,.2);border-radius:9px;background:rgba(8,20,36,.5);font-size:12px;line-height:1.6;color:#a8bfd8;overflow-wrap:anywhere}
.monitor-pulse{flex:none;width:6px;height:6px;margin-top:6px;border-radius:50%;background:var(--pm-cyan);box-shadow:0 0 6px rgba(79,228,239,.6)}

.monitor-legend{display:flex;align-items:center;gap:4px 12px;flex-wrap:wrap;margin:0 0 8px;padding:0;list-style:none;min-width:0}
.monitor-legend li{display:inline-flex;align-items:center;gap:5px;font-size:11.5px;line-height:1.5;color:#a9c0da;white-space:nowrap}
.monitor-legend li.has-count{color:#c6d9ec}
.monitor-legend .legend-label{display:inline-flex;align-items:center;gap:4px}
.monitor-legend .legend-count{display:inline-flex;align-items:center;justify-content:center;min-width:18px;padding:0 5px;border-radius:999px;background:rgba(127,151,184,.18);font-size:11px;font-weight:700;line-height:1.55;color:#e6f3ff;font-variant-numeric:tabular-nums}
.monitor-legend li.completed .legend-count{background:rgba(99,230,176,.16);color:#8df0c4}
.monitor-legend li.draft .legend-count{background:rgba(246,185,74,.16);color:#fbc55f}
.monitor-legend li.review .legend-count{background:rgba(255,127,118,.16);color:#ffa29b}
.monitor-legend li.skipped .legend-count{background:rgba(169,163,212,.18);color:#cdc7f0}
.monitor-legend li.idle .legend-count{background:rgba(127,151,184,.2);color:#b8cdea}
.monitor-legend .swatch{flex:none;width:8px;height:8px;border-radius:2px;background:var(--pm-bluegray)}
.monitor-legend .swatch.selected{width:10px;height:10px;border-radius:50%;background:var(--pm-cyan);box-shadow:0 0 0 2px rgba(79,228,239,.28),0 0 8px rgba(79,228,239,.55)}
.monitor-legend .swatch.completed{background:var(--pm-mint)}
.monitor-legend .swatch.draft{background:var(--pm-amber)}
.monitor-legend .swatch.review{background:var(--pm-coral)}
.monitor-legend .swatch.skipped{background:var(--pm-graypurple)}
.monitor-legend .swatch.idle{background:var(--pm-bluegray)}

.monitor-graph{min-width:0;max-width:100%;margin:0 0 12px}

/* 选中检查栏：左侧状态详情（.flow-inspector）+ 右侧原节点说明与打开按钮 */
.selection-dock{
 position:relative;
 display:grid;
 grid-template-columns:minmax(0,1fr);
 align-items:stretch;
 min-width:0;
 border:1px solid rgba(79,228,239,.24);
 border-radius:13px;
 background:linear-gradient(180deg,rgba(15,32,54,.92),rgba(10,22,39,.94));
 box-shadow:inset 0 1px 0 rgba(255,255,255,.04);
}
.selection-dock.has-preview{grid-template-columns:minmax(0,1.58fr) minmax(0,1fr)}
.selection-dock::before{content:'';position:absolute;left:18px;right:18px;top:-1px;height:1px;background:linear-gradient(90deg,transparent,rgba(79,228,239,.7),transparent);pointer-events:none}
.flow-inspector{
 display:grid;
 grid-template-columns:minmax(0,.9fr) minmax(0,1.1fr);
 gap:12px 16px;
 align-items:start;
 min-width:0;
 padding:14px 16px;
}
.inspector-overview,.inspector-state,.inspector-preview{min-width:0}
.inspector-head{display:flex;align-items:center;gap:6px 8px;flex-wrap:wrap;min-width:0}
.node-code{display:inline-flex;align-items:center;padding:2px 7px;border:1px solid rgba(79,228,239,.34);border-radius:6px;background:rgba(79,228,239,.1);color:#8df1f7;font-family:ui-monospace,SFMono-Regular,Consolas,monospace;font-size:12px;font-weight:700;line-height:1.5;white-space:nowrap}
.inspector-head h3{margin:0;min-width:0;font-size:17px;font-weight:650;line-height:1.35;color:#f4f9ff;overflow-wrap:anywhere}
.state-chip{display:inline-flex;align-items:center;gap:5px;flex:none;padding:2px 9px;border:1px solid transparent;border-radius:999px;font-size:12px;font-weight:700;line-height:1.6;white-space:nowrap}
.state-chip::before{content:'';width:6px;height:6px;border-radius:50%;background:currentColor}
.state-chip.completed{color:#7df0c2;background:rgba(99,230,176,.12);border-color:rgba(99,230,176,.34)}
.state-chip.draft{color:#fbc55f;background:rgba(246,185,74,.12);border-color:rgba(246,185,74,.34)}
.state-chip.review{color:#ff9d96;background:rgba(255,127,118,.13);border-color:rgba(255,127,118,.38)}
.state-chip.skipped{color:#c3bde8;background:rgba(169,163,212,.13);border-color:rgba(169,163,212,.34)}
.state-chip.idle{color:#a4bad5;background:rgba(127,151,184,.13);border-color:rgba(127,151,184,.32)}
.state-chip.general{color:#a8c6e4;background:rgba(127,151,184,.12);border-color:rgba(127,151,184,.32)}

.inspector-facts{display:grid;gap:4px;margin:9px 0 0;min-width:0}
.inspector-facts>div{display:flex;align-items:baseline;gap:8px;min-width:0;font-size:12.5px;line-height:1.55}
.inspector-facts dt{flex:none;width:56px;color:#7f9cba;font-weight:600}
.inspector-facts dd{margin:0;min-width:0;color:#d5e5f6;overflow-wrap:anywhere}
.fact-sub{margin-left:5px;font-family:ui-monospace,SFMono-Regular,Consolas,monospace;font-size:11px;color:#7f9cba;word-break:break-all}
.fact-override{margin-left:5px;padding:0 5px;border-radius:4px;background:rgba(79,228,239,.13);color:#8df1f7;font-size:10.5px;font-style:normal;font-weight:600;white-space:nowrap}
.inspector-hint{margin:9px 0 0;padding:7px 9px;border:1px dashed rgba(127,151,184,.3);border-radius:8px;background:rgba(127,151,184,.07);font-size:12px;line-height:1.6;color:#a4bcd7;overflow-wrap:anywhere}

.inspector-state{display:grid;gap:10px}
.dep-groups{display:grid;grid-template-columns:repeat(auto-fit,minmax(126px,1fr));gap:10px 12px;min-width:0}
.inspector-block{min-width:0}
.inspector-block h4{margin:0 0 6px;font-size:11px;font-weight:700;line-height:1.5;letter-spacing:.07em;color:#85a3c2}
.dep-list{display:flex;flex-wrap:wrap;gap:5px;min-width:0}
.dep-chip{display:inline-flex;align-items:center;gap:5px;max-width:100%;min-width:0;min-height:28px;padding:3px 8px;border:1px solid rgba(112,160,204,.28);border-radius:7px;background:rgba(10,24,42,.78);color:#c9dcf0;font-size:12px;line-height:1.4;text-align:left;cursor:pointer;transition:border-color .15s ease,background .15s ease,color .15s ease}
.dep-chip:hover{border-color:rgba(79,228,239,.6);background:rgba(79,228,239,.11);color:#eafcff}
.dep-chip:focus-visible{outline:2px solid var(--pm-cyan);outline-offset:2px}
.dep-chip code{flex:none;font-family:ui-monospace,SFMono-Regular,Consolas,monospace;font-size:11px;font-weight:700;line-height:1.5;color:#8df1f7;white-space:nowrap}
.dep-chip span{min-width:0;overflow-wrap:anywhere}
.muted-line{margin:0;font-size:12px;line-height:1.6;color:#9db6d2;overflow-wrap:anywhere}
.muted-line.ok{color:#8fe6c1}
.applicability-line{margin:0;font-size:12px;line-height:1.6;color:#9db6d2;overflow-wrap:anywhere}
.applicability-line b{color:#cfe0f2;font-weight:650}
.reason-list{display:grid;gap:4px;margin:0;padding:0;list-style:none;min-width:0}
.reason-list li{position:relative;margin:0;padding:5px 8px 5px 20px;border:1px solid rgba(255,127,118,.22);border-radius:7px;background:rgba(255,127,118,.08);font-size:12px;line-height:1.55;color:#ffc7c2;overflow-wrap:anywhere}
.reason-list li::before{content:'';position:absolute;left:8px;top:10px;width:5px;height:5px;border-radius:50%;background:var(--pm-coral)}
.skip-reason{margin:5px 0 0;padding:6px 8px;border:1px solid rgba(169,163,212,.26);border-radius:7px;background:rgba(169,163,212,.1);font-size:12px;line-height:1.6;color:#dcd7f5;overflow-wrap:anywhere}
.skip-reason b{color:#f0ecff;font-weight:650}
.step-chip{display:inline-flex;align-items:baseline;gap:5px;flex-wrap:wrap;max-width:100%;min-width:0;padding:4px 8px;border:1px solid rgba(79,228,239,.22);border-radius:7px;background:rgba(79,228,239,.08);font-size:12px;line-height:1.5;color:#d9f6f9;overflow-wrap:anywhere}
.step-chip b{min-width:0;font-weight:650;color:#effcff;overflow-wrap:anywhere}
.step-chip small{font-size:11px;line-height:1.5;color:#93b4d0;overflow-wrap:anywhere}

.inspector-preview{display:flex;min-width:0;padding:12px 14px 12px 16px;border-left:1px solid rgba(79,228,239,.14)}
.production-monitor .inspector-preview :deep(.workflow-node-preview){width:100%;min-width:0;max-width:100%;margin:0;padding:12px 14px;border:1px solid rgba(79,228,239,.18);border-radius:11px;background:rgba(6,15,28,.68);box-shadow:none;color:#c9dcf0}
.production-monitor .inspector-preview :deep(.workflow-node-preview>.badge){padding:2px 8px;border:1px solid rgba(79,228,239,.26);background:rgba(79,228,239,.1);color:#93f2f7;font-size:11px}
.production-monitor .inspector-preview :deep(.workflow-node-preview h2){margin:7px 0 5px;font-size:16px;font-weight:650;line-height:1.4;color:#f4f9ff;overflow-wrap:anywhere}
.production-monitor .inspector-preview :deep(.workflow-node-preview p){margin:4px 0 0;font-size:12.5px;line-height:1.65;color:#b3c9e2;overflow-wrap:anywhere}
.production-monitor .inspector-preview :deep(.workflow-node-preview p b){color:#e8f2fc;font-weight:650}
.production-monitor .inspector-preview :deep(.workflow-node-preview .workflow-node-prereq){gap:5px;margin-top:7px!important}
.production-monitor .inspector-preview :deep(.workflow-node-step){max-width:100%;padding:2px 7px;border:1px solid rgba(79,228,239,.2);border-radius:6px;background:rgba(79,228,239,.09);color:#9fe9f0;font-size:11.5px;line-height:1.55;overflow-wrap:anywhere}
.production-monitor .inspector-preview :deep(.workflow-node-preview>.btn){margin-top:10px;min-height:36px;padding:0 13px;border:1px solid var(--pm-cyan);border-radius:9px;background:var(--pm-cyan);color:#04141f;font-size:13px;font-weight:700;line-height:1.3;white-space:normal;text-align:center;box-shadow:0 0 0 1px rgba(79,228,239,.18),0 8px 18px rgba(79,228,239,.14)}
.production-monitor .inspector-preview :deep(.workflow-node-preview>.btn:hover:not(:disabled)){background:#7deef5;border-color:#7deef5;transform:none}
.production-monitor .inspector-preview :deep(.workflow-node-preview>.btn:focus-visible){outline:2px solid #c7fbff;outline-offset:2px}
.production-monitor .inspector-preview :deep(.workflow-node-preview>.btn:disabled){opacity:1;border-color:rgba(127,151,184,.3);background:rgba(127,151,184,.12);color:#9ab2cc;box-shadow:none}

@media(max-width:1180px){
 .selection-dock.has-preview{grid-template-columns:minmax(0,1fr)}
 .inspector-preview{padding:12px 14px 14px;border-left:0;border-top:1px solid rgba(79,228,239,.14)}
}
@media(max-width:820px){
 .flow-inspector{grid-template-columns:minmax(0,1fr)}
}
@media(max-width:760px){
 .production-monitor{padding:12px;border-radius:14px}
 .monitor-eyebrow,.monitor-node-count{display:none}
 .monitor-top{gap:8px;margin-bottom:8px}
 .monitor-title-row{margin-top:0}
 .monitor-title-row h2{font-size:17px}
 .monitor-refresh-wrap{width:100%;justify-content:space-between}
 .monitor-refresh-note{font-size:11.5px}
 .monitor-refresh{min-height:38px}
 .monitor-progress{gap:6px;margin-bottom:7px}
 .monitor-general-note{margin-bottom:7px;padding:6px 8px;font-size:11.5px}
 .monitor-legend{gap:4px 10px;margin-bottom:7px}
 .monitor-graph{margin-bottom:10px}
 .flow-inspector{gap:11px;padding:12px}
 .inspector-head h3{font-size:16px}
 .inspector-preview{padding:11px 12px 12px}
 .production-monitor .inspector-preview :deep(.workflow-node-preview){padding:11px 12px}
 .production-monitor .inspector-preview :deep(.workflow-node-preview>.btn){min-height:40px}
 .dep-chip{min-height:32px}
}
@media(max-width:380px){
 .monitor-legend{gap:4px 9px}
 .monitor-refresh-wrap{justify-content:flex-start}
}
@media(prefers-reduced-motion:reduce){
 .production-monitor,
 .production-monitor :deep(*),
 .production-monitor :deep(*::before),
 .production-monitor :deep(*::after){animation:none!important;transition:none!important;scroll-behavior:auto!important}
}
</style>
