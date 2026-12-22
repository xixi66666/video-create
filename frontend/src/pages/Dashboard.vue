<script setup lang="ts">
import {computed,nextTick,ref} from 'vue'
import {useWorkbench} from '../stores/workbench'
import {progress,validApproval,projectActive} from '../lib/domain'
import Icon from '../components/Icon.vue'
import ProjectCard from '../components/ProjectCard.vue'

type ComposerMode='create'|'inspiration'
const emit=defineEmits<{create:[brief:string]}>()
const store=useWorkbench()
const textarea=ref<HTMLTextAreaElement|null>(null)
const mode=ref<ComposerMode>('create')
const draft=ref('')
const appliedPrompt=ref('')
const saving=ref(false)
const totalNodes=computed(()=>store.catalog.nodes.length)
const gateCount=computed(()=>store.catalog.gates.length)
const completed=computed(()=>store.state.projects.reduce((sum,p)=>sum+progress(p),0))
const activeCount=computed(()=>store.state.projects.filter(projectActive).length)
const pendingAll=computed(()=>store.state.projects.filter(projectActive).flatMap(p=>store.catalog.gates.filter(g=>g.after.every(id=>p.nodes[id]?.status==='COMPLETED')&&!validApproval(p,g)).map(g=>({project:p,gate:g}))))
const pending=computed(()=>pendingAll.value.slice(0,2))
const featured=computed(()=>store.state.projects.find(p=>projectActive(p)&&!p.sample)??store.state.projects.find(projectActive)??store.state.projects[0]??null)
const featuredNext=computed(()=>{const project=featured.value;return project?store.catalog.nodes.find(n=>!['COMPLETED','SKIPPED'].includes(project.nodes[n.id]?.status))??null:null})
const featuredDone=computed(()=>featured.value?progress(featured.value):0)
const featuredPercent=computed(()=>featured.value&&totalNodes.value?Math.round(featuredDone.value/totalNodes.value*100):0)
const featuredLink=computed(()=>{const project=featured.value;if(!project)return '/projects';return '/projects/'+project.id+(featuredNext.value?'?node='+featuredNext.value.id:'')})
const recentProjects=computed(()=>[...store.state.projects.filter(p=>!p.sample),...store.state.projects.filter(p=>p.sample)].slice(0,3))
const hasSamples=computed(()=>store.state.projects.some(p=>p.sample))
const isInspiration=computed(()=>mode.value==='inspiration')
const hasCustomDraft=computed(()=>{const current=draft.value.trim();return current.length>0&&current!==appliedPrompt.value})
const submitLabel=computed(()=>isInspiration.value?'保存灵感':'新建作品')
const submitDisabled=computed(()=>isInspiration.value&&(saving.value||!draft.value.trim()))
const quickStages=[{name:'灵感与选题',note:'找到值得表达的事',icon:'Lightbulb',stage:'IDEATION'},{name:'脚本与分镜',note:'把想法讲清楚',icon:'FileText',stage:'PREPRODUCTION'},{name:'素材与制作',note:'让画面发生',icon:'Clapperboard',stage:'PRODUCTION'},{name:'剪辑与包装',note:'认真打磨每一帧',icon:'Scissors',stage:'POSTPRODUCTION'},{name:'发布与复盘',note:'让作品遇见观众',icon:'Send',stage:'DELIVERY'}]
const prompts=['普通人的 AI 使用手册','一个人的工作室日常','把每周三小时变成作品','记录一次深夜对话']
const studioTools=[
 {to:'/candidates',title:'画面抽卡',desc:'为镜头挑选画面',image:'/studio/story.svg',tone:'story'},
 {to:'/voice',title:'角色配音',desc:'按角色试听声音',image:'/studio/voice.svg',tone:'voice'},
 {to:'/flows',title:'流程编排',desc:'编排可复用的流程',image:'/studio/flow.svg',tone:'flow'},
 {to:'/library',title:'素材库',desc:'管理素材授权复用',image:'/studio/library.svg',tone:'library'},
]
function setMode(next:ComposerMode){mode.value=next}
function markDraftEdited(){if(appliedPrompt.value)appliedPrompt.value=''}
function openCreate(){emit('create',draft.value.trim())}
function fillPrompt(text:string){
 if(hasCustomDraft.value)return
 draft.value=text
 appliedPrompt.value=text
 void nextTick(()=>{const el=textarea.value;if(!el)return;el.focus();el.setSelectionRange(text.length,text.length)})
}
async function saveIdea(){
 if(saving.value)return
 const text=draft.value.trim()
 if(!text)return
 saving.value=true
 let saved=false
 try{saved=await store.command({type:'ADD_IDEA',payload:{text}},'想法已收好，去灵感收件箱继续整理')}
 catch{saved=false}
 finally{saving.value=false}
 if(saved&&mode.value==='inspiration'&&draft.value.trim()===text){
  draft.value=''
  appliedPrompt.value=''
 }
}
function submit(){if(mode.value==='create'){openCreate();return}void saveIdea()}
</script>

<template>
 <div class="dashboard page-content">
  <header class="page-heading dashboard-heading hero">
   <div class="hero-atmosphere" aria-hidden="true"></div>
   <div class="hero-title-block">
    <h1>今天想创作什么？</h1>
   </div>
   <div class="mode-switch" role="group" aria-label="记录方式">
    <button type="button" class="mode-btn" :aria-pressed="mode==='create'?'true':'false'" @click="setMode('create')">创作</button>
    <button type="button" class="mode-btn" :aria-pressed="mode==='inspiration'?'true':'false'" @click="setMode('inspiration')">灵感</button>
   </div>
   <form class="composer" @submit.prevent="submit">
    <textarea ref="textarea" v-model="draft" aria-label="记录灵感" maxlength="2000" :placeholder="isInspiration?'记下此刻的灵感、一个问题，或一段还没想清楚的念头…':'描述你想做的作品，比如：做一条关于普通人如何开始副业的故事…'" @input="markDraftEdited"></textarea>
    <div class="composer-foot">
     <span class="composer-note"><Icon name="Sparkles" :size="14"/>{{isInspiration?'灵感会收进收件箱，之后再慢慢整理。':'先把想法记下来，细节可以在作品里逐步补全。'}}</span>
     <div class="composer-actions">
      <RouterLink to="/ideas" class="inbox-link"><Icon name="Inbox" :size="15"/>收件箱</RouterLink>
      <button type="submit" class="btn primary submit-btn" :disabled="submitDisabled" :aria-busy="isInspiration&&saving?'true':'false'">
       <span>{{submitLabel}}</span><span class="submit-arrow" aria-hidden="true"><Icon :name="isInspiration&&saving?'RotateCcw':'ArrowUpRight'" :size="16"/></span>
      </button>
     </div>
    </div>
   </form>
   <div class="prompt-row" role="group" aria-label="灵感提示">
    <span class="prompt-label"><Icon name="Lightbulb" :size="13"/>灵感提示</span>
    <button v-for="prompt in prompts" :key="prompt" type="button" class="prompt-pill" :disabled="hasCustomDraft" :title="hasCustomDraft?'已保留你输入的内容，清空后可填入示例':undefined" @click="fillPrompt(prompt)">{{prompt}}</button>
   </div>
  </header>

  <section class="studio-tools" aria-label="快捷工具">
   <RouterLink v-for="tool in studioTools" :key="tool.to" :to="tool.to" :class="['tool-entry','tone-'+tool.tone]">
    <span class="tool-copy">
     <strong>{{tool.title}}</strong>
     <small>{{tool.desc}}</small>
    </span>
    <span class="tool-art" aria-hidden="true"><img :src="tool.image" alt="" draggable="false"></span>
   </RouterLink>
  </section>

  <section class="projects-section" aria-labelledby="projects-heading">
   <div class="section-heading">
    <div class="section-heading-copy">
     <h2 id="projects-heading">正在创作<span class="count-label">{{store.state.projects.length}}</span></h2>
    </div>
    <RouterLink to="/projects" class="text-link">全部作品<Icon name="ArrowRight" :size="16"/></RouterLink>
   </div>
   <div :class="['project-grid',{'is-empty':!store.state.projects.length}]">
    <ProjectCard v-for="project in recentProjects" :key="project.id" :project="project"/>
    <button v-if="!store.state.projects.length" type="button" class="new-project-tile" @click="openCreate">
     <span><Icon name="Plus" :size="24"/></span>
     <strong>你的第一条作品</strong>
     <small>不需要完美的计划，从一个想法开始。</small>
    </button>
   </div>
   <p class="sample-note" v-if="hasSamples"><Icon name="Info" :size="14"/>带“示例”标记的作品仅用于体验流程。新建作品将独立保存。</p>
  </section>

  <div class="dashboard-lower">
   <section v-if="featured" class="continue-panel" aria-label="继续创作">
    <div class="continue-head">
     <p class="continue-kicker"><span class="continue-dot" aria-hidden="true"></span>继续创作<span v-if="featured.sample" class="continue-sample">示例</span></p>
     <span class="continue-progress-text">{{featuredDone}} / {{totalNodes}} 个节点 · {{featuredPercent}}%</span>
    </div>
    <div class="continue-main">
     <p class="continue-title">{{featured.title}}</p>
     <p v-if="featuredNext" class="continue-node"><span class="continue-node-id">{{featuredNext.id}}</span><span class="continue-node-name">{{featuredNext.name}}</span></p>
     <p v-else class="continue-node"><Icon name="CheckCircle2" :size="15"/><span>全部节点已完成，可以去复盘结果。</span></p>
     <div class="continue-progress"><div class="continue-bar" aria-hidden="true"><span :style="{width:featuredPercent+'%'}"></span></div></div>
     <div class="continue-actions">
      <RouterLink class="btn primary continue-go" :to="featuredLink"><Icon :name="featuredNext?'Play':'ArrowRight'" :size="15"/>{{featured.sample?'体验示例作品':'继续创作'}}</RouterLink>
     </div>
    </div>
    <dl class="continue-stats">
     <div><dt>进行中作品</dt><dd>{{activeCount}}</dd></div>
     <div><dt>已完成节点</dt><dd>{{completed}}</dd></div>
     <div><dt>待拍板</dt><dd>{{pendingAll.length}}</dd></div>
    </dl>
   </section>
   <section v-else class="continue-panel continue-panel-empty" aria-label="开始创作">
    <div class="continue-head">
     <p class="continue-kicker"><span class="continue-dot" aria-hidden="true"></span>创作工作台</p>
    </div>
    <div class="continue-main">
     <p class="continue-title">从一个好想法开始</p>
     <p class="continue-node"><span>写下想表达的内容，制作步骤会在作品里逐步展开。</span></p>
    </div>
    <dl class="continue-stats">
     <div><dt>进行中作品</dt><dd>{{activeCount}}</dd></div>
     <div><dt>已完成节点</dt><dd>{{completed}}</dd></div>
     <div><dt>待拍板</dt><dd>{{pendingAll.length}}</dd></div>
    </dl>
   </section>

   <section class="attention-box" aria-labelledby="attention-heading">
    <div class="section-heading compact">
     <div class="section-heading-copy">
      <h2 id="attention-heading">待拍板</h2>
     </div>
     <RouterLink to="/approvals" class="text-link">查看全部<Icon name="ArrowUpRight" :size="14"/></RouterLink>
    </div>
    <div v-for="item in pending" :key="item.project.id+item.gate.id" class="attention-row">
     <span class="attention-icon"><Icon name="CheckCheck" :size="17"/></span>
     <div class="attention-copy"><b>{{item.gate.name}}</b><small>{{item.project.title}}<span v-if="item.project.sample"> · 示例</span></small></div>
     <RouterLink :to="'/projects/'+item.project.id+'?gate='+item.gate.id" class="icon-btn" :aria-label="'审阅'+item.gate.name"><Icon name="ArrowUpRight" :size="17"/></RouterLink>
    </div>
    <p class="empty-copy" v-if="!pending.length">暂时没有待拍板事项，安心创作。</p>
   </section>
  </div>

  <section class="journey" aria-label="完整制作流程">
   <div class="section-top">
    <span class="section-kicker"><Icon name="Route" :size="15"/>你的创作旅程</span>
    <RouterLink to="/workflow" class="text-link">查看全部 {{totalNodes}} 个节点<Icon name="ArrowUpRight" :size="15"/></RouterLink>
   </div>
   <div class="journey-stops">
    <RouterLink v-for="(stage,i) in quickStages" :key="stage.name" :to="{path:'/workflow',query:{stage:stage.stage}}" class="journey-stop">
     <span class="journey-icon"><Icon :name="stage.icon" :size="19"/></span>
     <span class="journey-index">0{{i+1}}</span>
     <strong>{{stage.name}}</strong>
     <small>{{stage.note}}</small>
    </RouterLink>
   </div>
   <div class="journey-caption"><span><Icon name="Bot" :size="14"/>流程管理已就绪，节点支持 Agent 协作</span><span>{{gateCount}} 个阶段拍板<Icon name="CheckCheck" :size="14"/></span></div>
  </section>

  <div class="dashboard-footnote">
   <RouterLink to="/models">配置你的模型团队<Icon name="ArrowRight" :size="14"/></RouterLink>
  </div>
 </div>
</template>

<style scoped>
.dashboard.page-content{--d-bg:#121214;--d-ink:#f5f6f8;--d-muted:#abb1bc;--d-cyan:#77ddff;--d-line:rgba(255,255,255,.09);width:100%;max-width:1560px;margin:0 auto;padding:28px 32px 48px;min-width:0;font-size:14px;color:var(--d-ink);background:var(--d-bg);color-scheme:dark}

.dashboard .page-heading.dashboard-heading{position:relative;isolation:isolate;display:block;margin:0 0 20px;min-width:0;text-align:center}
.dashboard .page-heading.dashboard-heading>div{flex:none;min-width:0}
.hero-atmosphere{position:absolute;top:-20px;right:0;left:0;z-index:0;height:300px;overflow:hidden;pointer-events:none;-webkit-mask-image:linear-gradient(180deg,transparent 0%,#000 12%,#000 68%,transparent 100%);mask-image:linear-gradient(180deg,transparent 0%,#000 12%,#000 68%,transparent 100%)}
.hero-atmosphere::before{content:"";position:absolute;top:-40px;left:50%;width:min(1060px,100%);height:330px;transform:translateX(-50%);background:radial-gradient(ellipse 44% 48% at 36% 46%,rgba(52,205,211,.13) 0%,rgba(52,205,211,0) 70%),radial-gradient(ellipse 40% 50% at 64% 40%,rgba(119,221,255,.11) 0%,rgba(119,221,255,0) 72%),radial-gradient(ellipse 34% 42% at 50% 22%,rgba(86,142,255,.06) 0%,rgba(86,142,255,0) 74%);filter:blur(14px)}
.hero-atmosphere::after{content:"";position:absolute;top:-4px;left:50%;width:min(820px,94%);height:244px;transform:translateX(-50%);background-image:radial-gradient(circle,rgba(160,236,255,.55) 1px,transparent 1.4px);background-size:20px 20px;opacity:.24;-webkit-mask-image:radial-gradient(ellipse 56% 58% at 50% 30%,#000 0%,rgba(0,0,0,.6) 42%,transparent 76%);mask-image:radial-gradient(ellipse 56% 58% at 50% 30%,#000 0%,rgba(0,0,0,.6) 42%,transparent 76%)}
.hero-title-block{position:relative;z-index:1;min-width:0}
.dashboard .dashboard-heading h1{margin:0;font-size:32px;line-height:1.2;font-weight:700;letter-spacing:-.02em;color:var(--d-ink);overflow-wrap:anywhere}

.mode-switch{position:relative;z-index:1;display:flex;align-items:center;gap:4px;width:min(300px,100%);margin:24px auto 18px;padding:4px;border:1px solid rgba(255,255,255,.08);border-radius:999px;background:rgba(255,255,255,.055);box-shadow:inset 0 1px 0 rgba(255,255,255,.05)}
.mode-btn{flex:1;min-width:0;min-height:36px;padding:0 18px;border:0;border-radius:999px;background:transparent;color:var(--d-muted);font-size:14px;font-weight:600;line-height:1.2;transition:color .18s ease,background .18s ease,box-shadow .18s ease}
.mode-btn:not([aria-pressed="true"]):hover{color:var(--d-ink)}
.mode-btn[aria-pressed="true"]{color:#12161d;background:linear-gradient(135deg,#fff1e4 0%,#fff 46%,#ddf6ff 100%);box-shadow:0 0 0 1px rgba(255,255,255,.72),0 6px 20px -8px rgba(119,221,255,.85),0 2px 12px -4px rgba(255,196,150,.55)}
.mode-btn:focus-visible{outline:2px solid var(--d-cyan);outline-offset:2px}

.composer{position:relative;z-index:1;display:flex;flex-direction:column;width:min(940px,100%);min-height:155px;margin:0 auto;padding:14px 16px 12px 20px;border:1px solid rgba(125,226,255,.34);border-radius:22px;background:linear-gradient(180deg,#232a36 0%,#171b23 100%);box-shadow:inset 0 1px 0 rgba(255,255,255,.08),0 22px 48px -28px rgba(0,0,0,.9),0 0 38px -20px rgba(119,221,255,.5);transition:border-color .18s ease,box-shadow .18s ease}
.composer:focus-within{border-color:rgba(119,221,255,.72);box-shadow:inset 0 1px 0 rgba(255,255,255,.1),0 24px 50px -28px rgba(0,0,0,.95),0 0 0 3px rgba(119,221,255,.1),0 0 44px -16px rgba(119,221,255,.45)}
.composer textarea{flex:1 1 auto;width:100%;min-width:0;min-height:74px;margin:0;padding:2px 4px 8px 0;border:0;border-radius:0;background:transparent;color:var(--d-ink);font-size:16px;line-height:1.65;resize:none;box-shadow:none;outline:none;caret-color:var(--d-cyan)}
.composer textarea:focus{border:0;box-shadow:none;outline:none}
.composer textarea::placeholder{color:#8b95a3}
.composer-foot{display:flex;align-items:center;justify-content:space-between;gap:8px 12px;flex-wrap:wrap;min-height:38px;margin-top:4px}
.composer-note{display:inline-flex;align-items:center;gap:6px;min-width:0;font-size:12px;line-height:1.5;color:#8f99a7}
.composer-note svg{flex:none;color:var(--d-cyan)}
.composer-actions{display:flex;align-items:center;justify-content:flex-end;gap:8px;flex-wrap:wrap;margin-left:auto}
.inbox-link{display:inline-flex;align-items:center;gap:6px;min-height:38px;padding:0 13px;border:1px solid rgba(255,255,255,.08);border-radius:999px;background:rgba(255,255,255,.045);color:#cbd4df;font-size:13px;font-weight:600;line-height:1.2;white-space:nowrap;text-decoration:none;transition:border-color .15s ease,background .15s ease,color .15s ease}
.inbox-link:hover{border-color:rgba(119,221,255,.35);background:rgba(119,221,255,.1);color:#fff}
.inbox-link:focus-visible{outline:2px solid var(--d-cyan);outline-offset:2px}

.dashboard .btn{display:inline-flex;align-items:center;justify-content:center;gap:7px;min-height:40px;padding:0 16px;border:1px solid rgba(255,255,255,.13);border-radius:11px;background:rgba(255,255,255,.055);color:var(--d-ink);font-size:14px;font-weight:600;line-height:1.2;white-space:nowrap;text-decoration:none;box-shadow:none;transition:background .18s ease,border-color .18s ease,color .18s ease,box-shadow .18s ease,transform .18s ease}
.dashboard .btn:hover:not(:disabled){background:rgba(255,255,255,.1);border-color:rgba(255,255,255,.22);color:#fff}
.dashboard .btn.primary{border-color:rgba(255,255,255,.55);background:linear-gradient(135deg,#fff2e4 0%,#fff 45%,#c9f2ff 100%);color:#111820;font-weight:700;box-shadow:0 10px 26px -14px rgba(119,221,255,.8),0 4px 14px -8px rgba(255,193,143,.5)}
.dashboard .btn.primary:hover:not(:disabled){border-color:#fff;background:linear-gradient(135deg,#fff7ef 0%,#fff 45%,#d8f7ff 100%);color:#0b1117;box-shadow:0 12px 30px -12px rgba(119,221,255,.95),0 4px 16px -8px rgba(255,193,143,.6)}
.dashboard .btn.primary:disabled{border-color:rgba(255,255,255,.16);background:rgba(255,255,255,.08);color:#7f8b99;box-shadow:none;opacity:1}
.dashboard .btn:focus-visible{outline:2px solid var(--d-cyan);outline-offset:2px}
.dashboard .btn.submit-btn{gap:10px;min-height:38px;padding:0 8px 0 16px;border-radius:999px}
.dashboard .submit-btn .submit-arrow{display:grid;place-items:center;flex:none;width:24px;height:24px;border-radius:50%;background:#101820;color:#f4fbff;transition:transform .18s ease}
.dashboard .submit-btn:hover:not(:disabled) .submit-arrow{transform:translate(1px,-1px)}
.dashboard .submit-btn:disabled .submit-arrow{background:rgba(255,255,255,.1);color:#8b96a4}

.prompt-row{position:relative;z-index:1;display:flex;align-items:center;justify-content:center;flex-wrap:wrap;gap:6px 8px;max-width:940px;margin:12px auto 0}
.prompt-label{display:inline-flex;align-items:center;gap:5px;font-size:12px;font-weight:600;line-height:1.4;color:#8f99a7;white-space:nowrap}
.prompt-label svg{color:var(--d-cyan)}
.prompt-pill{display:inline-flex;align-items:center;min-height:30px;max-width:100%;padding:4px 12px;border:1px solid rgba(255,255,255,.09);border-radius:999px;background:rgba(255,255,255,.04);color:var(--d-muted);font-size:12px;font-weight:500;line-height:1.35;text-align:left;overflow-wrap:anywhere;transition:border-color .15s ease,background .15s ease,color .15s ease}
.prompt-pill:hover:not(:disabled){border-color:rgba(119,221,255,.36);background:rgba(119,221,255,.09);color:var(--d-ink)}
.prompt-pill:focus-visible{outline:2px solid var(--d-cyan);outline-offset:2px}
.prompt-pill:disabled{cursor:not-allowed;border-color:rgba(255,255,255,.055);background:rgba(255,255,255,.022);color:#6f7885;opacity:1}

.studio-tools{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:12px;margin:0 0 22px;min-width:0}
.tool-entry{--tool-glow:rgba(119,221,255,.5);--tool-fallback:#1d3340;position:relative;display:flex;align-items:center;min-height:90px;padding:14px 10px 14px 14px;border:1px solid rgba(255,255,255,.08);border-radius:16px;background:linear-gradient(135deg,#1b1f28 0%,#14171d 100%);color:var(--d-ink);overflow:hidden;isolation:isolate;min-width:0;text-decoration:none;box-shadow:inset 0 1px 0 rgba(255,255,255,.045),0 12px 26px -24px rgba(0,0,0,.9);transition:transform .2s ease,border-color .2s ease,box-shadow .2s ease}
.tool-entry:hover{transform:translateY(-2px);border-color:rgba(255,255,255,.2);box-shadow:inset 0 1px 0 rgba(255,255,255,.08),0 18px 34px -24px rgba(0,0,0,.95),0 0 28px -18px var(--tool-glow)}
.tool-entry:focus-visible{outline:2px solid var(--d-cyan);outline-offset:2px}
.tool-entry.tone-story{--tool-glow:rgba(104,170,255,.5);--tool-fallback:#1a2a3d}
.tool-entry.tone-voice{--tool-glow:rgba(86,214,181,.42);--tool-fallback:#152b2b}
.tool-entry.tone-flow{--tool-glow:rgba(155,133,255,.42);--tool-fallback:#24213d}
.tool-entry.tone-library{--tool-glow:rgba(255,178,104,.36);--tool-fallback:#2c241d}
.tool-entry::before{content:"";position:absolute;inset:0;z-index:0;pointer-events:none;background:radial-gradient(90% 140% at 14% 50%,var(--tool-glow),transparent 68%);opacity:.42}
.tool-copy{position:relative;z-index:2;display:flex;flex-direction:column;gap:3px;width:55%;margin-left:auto;padding-left:8px;min-width:0}
.tool-copy strong{margin:0;font-size:16px;font-weight:650;line-height:1.35;letter-spacing:-.01em;color:var(--d-ink);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.tool-copy small{display:block;margin:0;font-size:12px;line-height:1.45;color:#9fa8b6;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.tool-art{position:absolute;top:0;left:0;bottom:0;z-index:1;width:52%;overflow:hidden;pointer-events:none;background:radial-gradient(100% 120% at 0% 50%,var(--tool-fallback) 0%,rgba(20,23,29,0) 76%)}
.tool-art img{display:block;width:100%;height:100%;object-fit:cover;opacity:.95;mix-blend-mode:screen}
.tool-art::after{content:"";position:absolute;inset:0;background:linear-gradient(270deg,#191d25 0%,rgba(25,29,37,.72) 22%,rgba(25,29,37,0) 68%)}

.projects-section{margin:0 0 22px;min-width:0}
.dashboard .section-heading{display:flex;align-items:center;justify-content:space-between;gap:10px 16px;flex-wrap:wrap;margin:0 0 12px;min-width:0}
.section-heading-copy{min-width:0}
.dashboard .section-heading h2{display:flex;align-items:center;gap:8px;margin:0;font-size:20px;font-weight:650;line-height:1.35;letter-spacing:-.01em;color:var(--d-ink)}
.dashboard .count-label{display:inline-flex;align-items:center;justify-content:center;min-width:24px;padding:1px 8px;border-radius:999px;background:rgba(255,255,255,.08);color:#d9e1eb;font-size:12px;font-weight:600;line-height:1.5;font-variant-numeric:tabular-nums}
.dashboard .text-link{display:inline-flex;align-items:center;gap:5px;min-height:30px;border-radius:6px;color:var(--d-cyan);font-size:13px;font-weight:600;line-height:1.4;white-space:nowrap;text-decoration:none;transition:color .15s ease}
.dashboard .text-link:hover{color:#b6efff;text-decoration:none}
.dashboard .text-link:focus-visible{outline:2px solid var(--d-cyan);outline-offset:2px}
.dashboard .project-grid{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:18px;min-width:0}
.dashboard .project-grid.is-empty{grid-template-columns:minmax(0,1fr)}
.new-project-tile{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:9px;min-height:240px;padding:24px 20px;border:1.5px dashed rgba(255,255,255,.17);border-radius:18px;background:rgba(255,255,255,.03);color:var(--d-muted);text-align:center;transition:border-color .15s ease,background .15s ease,color .15s ease}
.new-project-tile:hover{border-color:rgba(119,221,255,.45);background:rgba(119,221,255,.06);color:var(--d-ink)}
.new-project-tile>span{display:grid;place-items:center;width:48px;height:48px;border:1px solid rgba(119,221,255,.25);border-radius:14px;background:rgba(119,221,255,.09);color:var(--d-cyan)}
.new-project-tile strong{font-size:15px;font-weight:650;color:var(--d-ink)}
.new-project-tile small{font-size:13px;line-height:1.5;color:var(--d-muted)}
.new-project-tile:focus-visible{outline:2px solid var(--d-cyan);outline-offset:2px}
.sample-note{display:flex;align-items:flex-start;gap:6px;margin:10px 0 0;font-size:12px;line-height:1.6;color:#8f99a7}
.sample-note svg{flex:none;margin-top:2px}

.dashboard-lower{display:grid;grid-template-columns:minmax(0,1.32fr) minmax(0,1fr);gap:16px;align-items:stretch;margin:0 0 16px;min-width:0}
.continue-panel,.attention-box{min-width:0;padding:18px 20px;border:1px solid var(--d-line);border-radius:18px;background:linear-gradient(160deg,#1a1d25 0%,#15171c 100%);box-shadow:inset 0 1px 0 rgba(255,255,255,.04)}
.continue-panel{position:relative;isolation:isolate;display:flex;flex-direction:column;gap:12px;overflow:hidden}
.continue-panel::before{content:"";position:absolute;top:-80px;right:-60px;z-index:-1;width:260px;height:220px;pointer-events:none;background:radial-gradient(ellipse at center,rgba(119,221,255,.16) 0%,rgba(119,221,255,0) 70%)}
.continue-head{display:flex;align-items:center;justify-content:space-between;gap:8px 12px;flex-wrap:wrap;min-width:0}
.continue-kicker{display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin:0;font-size:12px;font-weight:600;line-height:1.5;letter-spacing:.06em;color:#a9e9fb}
.continue-dot{flex:none;width:6px;height:6px;border-radius:50%;background:var(--d-cyan);box-shadow:0 0 0 3px rgba(119,221,255,.16)}
.continue-sample{padding:1px 8px;border:1px solid rgba(255,209,158,.28);border-radius:999px;background:rgba(255,209,158,.12);color:#ffd7ab;font-size:11px;font-weight:600;line-height:1.5;letter-spacing:0}
.continue-progress-text{flex:none;font-size:12px;line-height:1.4;color:#9fa9b7;white-space:nowrap;font-variant-numeric:tabular-nums}
.continue-main{min-width:0}
.continue-title{display:-webkit-box;margin:0;font-size:21px;font-weight:650;line-height:1.35;letter-spacing:-.01em;color:var(--d-ink);overflow-wrap:anywhere;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
.continue-node{display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin:6px 0 0;font-size:13px;line-height:1.55;color:#c3ccd8;min-width:0}
.continue-node-id{flex:none;padding:2px 8px;border-radius:6px;background:rgba(119,221,255,.1);color:#bcefff;font-family:ui-monospace,SFMono-Regular,Consolas,monospace;font-size:12px;font-weight:600;line-height:1.5}
.continue-node-name{min-width:0;overflow-wrap:anywhere}
.continue-node>svg{color:#8ce8cf}
.continue-progress{margin-top:11px}
.continue-bar{height:6px;border-radius:999px;background:rgba(255,255,255,.09);overflow:hidden}
.continue-bar span{display:block;height:100%;border-radius:inherit;background:linear-gradient(90deg,#6fd6f5,#a7f0df);transition:width .5s ease}
.continue-actions{display:flex;align-items:center;gap:9px;flex-wrap:wrap;margin-top:14px}
.continue-panel .btn{min-height:38px;padding:0 14px;border-radius:10px;font-size:13px}
.continue-stats{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:0;margin:auto 0 0;border:1px solid rgba(255,255,255,.08);border-radius:13px;background:rgba(255,255,255,.035);overflow:hidden;min-width:0}
.continue-stats>div{padding:10px 14px;border-left:1px solid rgba(255,255,255,.08);min-width:0}
.continue-stats>div:first-child{border-left:0}
.continue-stats dt{margin:0;font-size:12px;line-height:1.5;color:#9aa4b2;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.continue-stats dd{margin:3px 0 0;font-size:23px;font-weight:650;line-height:1.2;color:var(--d-ink);font-variant-numeric:tabular-nums}

.attention-box{display:flex;flex-direction:column}
.dashboard .section-heading.compact{align-items:center;margin-bottom:8px}
.dashboard .section-heading.compact h2{font-size:16px;gap:7px}
.attention-row{display:flex;align-items:center;gap:10px;padding:9px 0;border-bottom:1px solid rgba(255,255,255,.07)}
.attention-row:last-of-type{border-bottom:0;padding-bottom:2px}
.attention-icon{display:grid;place-items:center;flex:none;width:34px;height:34px;border-radius:10px;background:rgba(255,201,128,.11);color:#ffd19e}
.attention-copy{display:flex;flex-direction:column;gap:1px;flex:1;min-width:0}
.attention-copy b{font-size:14px;font-weight:600;line-height:1.45;color:var(--d-ink);overflow-wrap:anywhere}
.attention-copy small{display:block;font-size:12px;line-height:1.5;color:var(--d-muted);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.dashboard .icon-btn{display:inline-flex;align-items:center;justify-content:center;flex:none;width:36px;height:36px;padding:0;border:0;border-radius:10px;background:transparent;color:#a8b2c0;transition:background .15s ease,color .15s ease}
.dashboard .icon-btn:hover{background:rgba(255,255,255,.08);color:var(--d-ink)}
.dashboard .icon-btn:focus-visible{outline:2px solid var(--d-cyan);outline-offset:2px}
.dashboard .empty-copy{margin:0;padding:14px 0 4px;font-size:13px;line-height:1.6;color:var(--d-muted);text-align:left}

.dashboard .journey{margin:0 0 16px;padding:14px 16px 0;border:1px solid var(--d-line);border-radius:18px;background:linear-gradient(160deg,#191c23 0%,#14161b 100%);box-shadow:inset 0 1px 0 rgba(255,255,255,.04);min-width:0}
.section-top{display:flex;align-items:center;justify-content:space-between;gap:8px 12px;flex-wrap:wrap}
.section-kicker{display:inline-flex;align-items:center;gap:7px;font-size:13px;font-weight:600;line-height:1.5;color:var(--d-ink)}
.section-kicker svg{color:var(--d-cyan)}
.journey-stops{display:grid;grid-template-columns:repeat(5,minmax(0,1fr));gap:4px;margin-top:8px;padding:0}
.journey-stop{display:grid;grid-template-columns:38px minmax(0,1fr);grid-template-rows:auto auto auto;column-gap:10px;align-items:center;padding:8px 10px 8px 8px;border-radius:12px;min-width:0;color:inherit;text-align:left;text-decoration:none;transition:background .15s ease}
.journey-stop:hover{background:rgba(255,255,255,.045)}
.journey-stop:focus-visible{outline:2px solid var(--d-cyan);outline-offset:-2px}
.journey-icon{grid-column:1;grid-row:1/4;display:grid;place-items:center;width:38px;height:38px;border-radius:11px;background:rgba(119,221,255,.09);color:var(--d-cyan);box-sizing:border-box;transition:background .15s ease}
.journey-stop:hover .journey-icon{background:rgba(119,221,255,.15)}
.journey-index{display:block;grid-column:2;font-size:11px;font-weight:600;line-height:1.3;letter-spacing:.04em;color:#7f8a99;font-variant-numeric:tabular-nums}
.journey-stop strong{grid-column:2;margin:0;font-size:14px;font-weight:600;line-height:1.4;color:var(--d-ink);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.journey-stop small{grid-column:2;display:block;margin:0;font-size:12px;line-height:1.4;color:var(--d-muted);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.journey-caption{display:flex;align-items:center;justify-content:space-between;gap:6px 12px;flex-wrap:wrap;margin-top:6px;padding:9px 2px;border-top:1px solid rgba(255,255,255,.07);font-size:12px;line-height:1.5;color:#929caa}
.journey-caption span{display:inline-flex;align-items:center;gap:6px;min-width:0}
.journey-caption svg{flex:none;color:#8c98a8}

.dashboard-footnote{display:flex;align-items:center;justify-content:flex-end;gap:8px 16px;flex-wrap:wrap;padding-top:14px;border-top:1px solid rgba(255,255,255,.07);font-size:13px;line-height:1.5;color:#8f99a8}
.dashboard-footnote>a{display:inline-flex;align-items:center;gap:6px}
.dashboard .dashboard-footnote>a{color:var(--d-cyan);font-weight:600;border-radius:6px}
.dashboard .dashboard-footnote>a:hover{color:#b8f0ff}
.dashboard .dashboard-footnote>a:focus-visible{outline:2px solid var(--d-cyan);outline-offset:2px}

@media(max-width:1180px){
 .studio-tools{grid-template-columns:repeat(2,minmax(0,1fr))}
}
@media(max-width:1040px){
 .dashboard-lower{grid-template-columns:minmax(0,1fr)}
 .dashboard .project-grid{grid-template-columns:repeat(2,minmax(0,1fr))}
}
@media(max-width:700px){
 .dashboard.page-content{padding:16px 16px 36px}
 .dashboard .page-heading.dashboard-heading{margin-bottom:18px}
 .dashboard .dashboard-heading h1{font-size:28px}
 .mode-switch{margin:20px auto 16px}
 .composer{padding:12px 12px 10px 14px;border-radius:18px;min-height:155px}
 .composer textarea{min-height:80px}
 .composer-note{display:none}
 .prompt-row{gap:5px 6px;margin-top:10px}
 .prompt-label{display:none}
 .prompt-pill{min-height:28px;padding:3px 10px;line-height:1.3}
 .studio-tools{grid-template-columns:repeat(2,minmax(0,1fr));gap:8px;margin-bottom:18px}
 .tool-entry{min-height:68px;padding:8px 8px 8px 10px;border-radius:14px}
 .tool-art{width:50%}
 .tool-copy{gap:0;width:56%;padding-left:2px;justify-content:center}
 .tool-copy strong{font-size:14px;line-height:1.3}
 .tool-copy small{display:none}
 .projects-section{margin-bottom:18px}
 .dashboard .section-heading h2{font-size:18px}
 .dashboard .project-grid{grid-template-columns:minmax(0,1fr);gap:14px}
 .new-project-tile{min-height:200px}
 .continue-panel,.attention-box{padding:16px}
 .dashboard .journey{padding:12px 12px 0}
 .journey-stops{grid-template-columns:repeat(2,minmax(0,1fr));gap:2px}
}
@media(max-width:420px){
 .dashboard.page-content{padding:14px 12px 32px}
 .dashboard .dashboard-heading h1{font-size:27px}
 .composer{padding:12px 12px 10px}
 .continue-panel,.attention-box{padding:14px}
 .continue-title{font-size:19px}
 .continue-stats>div{padding:9px 10px}
 .continue-stats dd{font-size:21px}
 .dashboard .journey{padding:12px 10px 0}
 .journey-stop strong{font-size:13px}
}
@media(max-width:380px){
 .journey-stops{grid-template-columns:minmax(0,1fr)}
 .continue-actions .btn{flex:1 1 auto}
 .continue-stats dt{font-size:11px}
 .inbox-link{padding:0 11px}
 .dashboard .btn.submit-btn{padding:0 8px 0 13px}
}
@media(prefers-reduced-motion:reduce){
 .dashboard *,.dashboard *::before,.dashboard *::after{transition:none!important;animation:none!important;scroll-behavior:auto!important}
 .tool-entry:hover{transform:none}
 .dashboard .submit-btn:hover:not(:disabled) .submit-arrow{transform:none}
}
</style>
