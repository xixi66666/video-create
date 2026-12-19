<script setup lang="ts">
import {computed,onMounted,onUnmounted,ref} from 'vue'
import {gsap} from 'gsap'
import {useWorkbench} from '../stores/workbench'
import {progress,validApproval,projectActive} from '../lib/domain'
import Icon from '../components/Icon.vue'
import ProjectCard from '../components/ProjectCard.vue'
const emit=defineEmits<{create:[]}>(),store=useWorkbench(),root=ref<HTMLElement>(),idea=ref('')
let context:gsap.Context|undefined
const totalNodes=computed(()=>store.catalog.nodes.length)
const completed=computed(()=>store.state.projects.reduce((sum,p)=>sum+progress(p),0))
const activeCount=computed(()=>store.state.projects.filter(projectActive).length)
const pendingAll=computed(()=>store.state.projects.filter(projectActive).flatMap(p=>store.catalog.gates.filter(g=>g.after.every(id=>p.nodes[id].status==='COMPLETED')&&!validApproval(p,g)).map(g=>({project:p,gate:g}))))
const pending=computed(()=>pendingAll.value.slice(0,2))
const featured=computed(()=>store.state.projects.find(p=>projectActive(p)&&!p.sample)??store.state.projects.find(projectActive)??store.state.projects[0]??null)
const featuredNext=computed(()=>{const project=featured.value;return project?store.catalog.nodes.find(n=>!['COMPLETED','SKIPPED'].includes(project.nodes[n.id]?.status))??null:null})
const featuredDone=computed(()=>featured.value?progress(featured.value):0)
const featuredPercent=computed(()=>featured.value&&totalNodes.value?Math.round(featuredDone.value/totalNodes.value*100):0)
const featuredLink=computed(()=>{const project=featured.value;if(!project)return '/projects';return '/projects/'+project.id+(featuredNext.value?'?node='+featuredNext.value.id:'')})
const recentProjects=computed(()=>[...store.state.projects.filter(p=>!p.sample),...store.state.projects.filter(p=>p.sample)].slice(0,3))
const hasSamples=computed(()=>store.state.projects.some(p=>p.sample))
const dateText=new Intl.DateTimeFormat('zh-CN',{month:'long',day:'numeric',weekday:'long',timeZone:'Asia/Shanghai'}).format(new Date())
const quickStages=[{name:'灵感与选题',note:'找到值得表达的事',icon:'Lightbulb',stage:'IDEATION'},{name:'脚本与分镜',note:'把想法讲清楚',icon:'FileText',stage:'PREPRODUCTION'},{name:'素材与制作',note:'让画面发生',icon:'Clapperboard',stage:'PRODUCTION'},{name:'剪辑与包装',note:'认真打磨每一帧',icon:'Scissors',stage:'POSTPRODUCTION'},{name:'发布与复盘',note:'让作品遇见观众',icon:'Send',stage:'DELIVERY'}]
async function capture(){if(await store.command({type:'ADD_IDEA',payload:{text:idea.value}},'想法已收好，去灵感收件箱继续整理'))idea.value=''}
onMounted(()=>{
  if(!root.value||window.matchMedia('(prefers-reduced-motion: reduce)').matches)return
  context=gsap.context(()=>{gsap.from('.journey-stop',{y:8,opacity:0,duration:.4,stagger:.05,ease:'power2.out',clearProps:'opacity,transform'})},root.value)
})
onUnmounted(()=>context?.revert())
</script>
<template>
 <div ref="root" class="page-content dashboard">
  <header class="page-heading dashboard-heading">
   <div class="dashboard-title">
    <div class="date-line"><span class="date-dot" aria-hidden="true"/><span>今天也是适合创作的一天</span><span class="date-separator" aria-hidden="true"/><span>{{dateText}}</span></div>
    <h1>让好想法，成为下一条作品<span class="heading-dot">.</span></h1>
    <p>从脑海里的灵光一闪，到被看见的那一刻。每一步，都在这里。</p>
   </div>
   <button class="btn primary dash-create" @click="emit('create')"><Icon name="Plus" :size="17"/>新建作品</button>
  </header>

  <section v-if="featured" class="continue-panel" aria-label="继续创作">
   <div class="continue-main">
    <p class="continue-kicker"><span class="continue-dot" aria-hidden="true"/>继续创作<span v-if="featured.sample" class="continue-sample">示例</span></p>
    <p class="continue-title">{{featured.title}}</p>
    <p v-if="featuredNext" class="continue-node"><span class="continue-node-id">{{featuredNext.id}}</span><span class="continue-node-name">{{featuredNext.name}}</span></p>
    <p v-else class="continue-node"><Icon name="CheckCircle2" :size="15"/><span>全部节点已完成，可以去复盘结果。</span></p>
    <div class="continue-progress">
     <div class="continue-bar" aria-hidden="true"><span :style="{width:featuredPercent+'%'}"/></div>
     <span class="continue-progress-text">{{featuredDone}} / {{totalNodes}} 个节点 · {{featuredPercent}}%</span>
    </div>
    <div class="continue-actions">
     <RouterLink class="btn primary continue-go" :to="featuredLink"><Icon :name="featuredNext?'Play':'ArrowRight'" :size="15"/>{{featured.sample?'体验示例作品':'继续创作'}}</RouterLink>
     <button type="button" class="btn continue-new" @click="emit('create')"><Icon name="Plus" :size="15"/>开始新作品</button>
    </div>
   </div>
   <dl class="continue-stats">
    <div><dt>进行中作品</dt><dd>{{activeCount}}</dd></div>
    <div><dt>已完成节点</dt><dd>{{completed}}</dd></div>
    <div><dt>待拍板</dt><dd>{{pendingAll.length}}</dd></div>
   </dl>
  </section>
  <section v-else class="continue-panel continue-panel-empty" aria-label="开始创作">
   <div class="continue-main">
    <p class="continue-kicker"><span class="continue-dot" aria-hidden="true"/>创作工作台</p>
    <p class="continue-title">从一个好想法开始</p>
    <p class="continue-node"><span>写下想表达的内容，制作步骤会在作品里逐步展开。</span></p>
    <div class="continue-actions">
     <button type="button" class="btn primary continue-go" @click="emit('create')"><Icon name="Plus" :size="15"/>开始新作品</button>
    </div>
   </div>
   <dl class="continue-stats">
    <div><dt>进行中作品</dt><dd>{{activeCount}}</dd></div>
    <div><dt>已完成节点</dt><dd>{{completed}}</dd></div>
    <div><dt>待拍板</dt><dd>{{pendingAll.length}}</dd></div>
   </dl>
  </section>

  <section class="projects-section">
   <div class="section-heading">
    <div>
     <h2>正在创作<span class="count-label">{{store.state.projects.length}}</span></h2>
     <p>每一份表达，都值得认真完成。</p>
    </div>
    <RouterLink to="/projects" class="text-link">全部作品<Icon name="ArrowRight" :size="16"/></RouterLink>
   </div>
   <div :class="['project-grid',{'is-empty':!store.state.projects.length}]">
    <ProjectCard v-for="project in recentProjects" :key="project.id" :project="project"/>
    <button v-if="!store.state.projects.length" class="new-project-tile" @click="emit('create')">
     <span><Icon name="Plus" :size="24"/></span>
     <strong>你的第一条作品</strong>
     <small>不需要完美的计划，从一个想法开始。</small>
    </button>
   </div>
   <p class="sample-note" v-if="hasSamples"><Icon name="Info" :size="14"/>带“示例”标记的作品仅用于体验流程。新建作品将独立保存。</p>
  </section>

  <section class="journey" aria-label="完整制作流程">
   <div class="section-top">
    <span class="section-kicker"><Icon name="Route" :size="15"/>你的创作旅程</span>
    <RouterLink to="/workflow" class="text-link">查看全部 {{store.catalog.nodes.length}} 个节点<Icon name="ArrowUpRight" :size="15"/></RouterLink>
   </div>
   <div class="journey-stops">
    <RouterLink v-for="(stage,i) in quickStages" :key="stage.name" :to="{path:'/workflow',query:{stage:stage.stage}}" class="journey-stop">
     <span class="journey-icon"><Icon :name="stage.icon" :size="19"/></span>
     <span class="journey-index">0{{i+1}}</span>
     <strong>{{stage.name}}</strong>
     <small>{{stage.note}}</small>
    </RouterLink>
   </div>
   <div class="journey-caption"><span><Icon name="Bot" :size="14"/>流程管理已就绪，节点支持 Agent 协作</span><span>6 个阶段拍板<Icon name="CheckCheck" :size="14"/></span></div>
  </section>

  <div class="dashboard-lower">
   <section class="capture-box">
    <div class="section-heading compact">
     <h2><Icon name="Lightbulb" :size="18"/>灵感，先收好</h2>
     <RouterLink to="/ideas" class="text-link">收件箱<Icon name="ArrowUpRight" :size="14"/></RouterLink>
    </div>
    <p>一个问题、一段经历，或者一个还没想清楚的念头。</p>
    <form class="capture-input" @submit.prevent="capture">
     <input v-model="idea" aria-label="记录灵感" placeholder="此刻，你想表达什么？" maxlength="2000">
     <button type="submit" class="icon-btn capture-submit" aria-label="保存灵感" :disabled="!idea.trim()"><Icon name="ArrowUp" :size="18"/></button>
    </form>
    <span class="capture-hint">不用整理好，先让它留下来。</span>
   </section>
   <section class="attention-box">
    <div class="section-heading compact">
     <h2>留一点时间，做决定<span class="attention-dot" aria-hidden="true"/></h2>
     <RouterLink to="/approvals" class="text-link">查看全部<Icon name="ArrowUpRight" :size="14"/></RouterLink>
    </div>
    <div v-for="item in pending" :key="item.project.id+item.gate.id" class="attention-row">
     <span class="attention-icon"><Icon name="CheckCheck" :size="17"/></span>
     <div><b>{{item.gate.name}}</b><small>{{item.project.title}}<span v-if="item.project.sample"> · 示例</span></small></div>
     <RouterLink :to="'/projects/'+item.project.id+'?gate='+item.gate.id" class="icon-btn" :aria-label="'审阅'+item.gate.name"><Icon name="ArrowUpRight" :size="17"/></RouterLink>
    </div>
    <p class="muted empty-copy" v-if="!pending.length">暂时没有待拍板事项，安心创作。</p>
   </section>
  </div>

  <div class="dashboard-footnote">
   <span><Icon name="FolderHeart" :size="15"/>{{completed}} 个已完成节点<span class="muted" v-if="hasSamples">（含示例）</span></span>
   <RouterLink to="/models">配置你的模型团队<Icon name="ArrowRight" :size="14"/></RouterLink>
  </div>
 </div>
</template>
<style scoped>
.dashboard{--bg:#F4F6FA;--ink:#18213D;--surface:#fff;--muted:#596781;--line:#DFE5F0;--accent:#5146E5;--soft:#EEEDFF;--green:#08775D;--radius:14px;max-width:1440px;margin:auto;padding-top:18px;padding-bottom:56px;font-size:14px;color:#2B3350;min-width:0}

/* 页头 */
.dashboard .dashboard-heading{display:flex;align-items:flex-end;justify-content:space-between;gap:12px 20px;flex-wrap:wrap;margin-bottom:18px}
.dashboard .dashboard-title{flex:1 1 320px;min-width:0}
.dashboard .date-line{display:flex;align-items:center;flex-wrap:wrap;gap:6px 8px;font-size:12px;font-weight:500;line-height:1.5;color:#6B7387}
.dashboard .date-dot{width:6px;height:6px;border-radius:50%;background:var(--accent);flex:none}
.dashboard .date-separator{width:1px;height:11px;background:#D5DBE8;margin:0 2px}
.dashboard .dashboard-heading h1{margin:8px 0 6px;font-size:26px;line-height:1.3;letter-spacing:-.02em;font-weight:650;color:var(--ink)}
.dashboard .dashboard-heading p{margin:0;font-size:14px;line-height:1.6;color:var(--muted);max-width:62ch}
.dashboard .heading-dot{color:var(--accent);margin-left:2px}
.dashboard .btn{display:inline-flex;align-items:center;justify-content:center;gap:7px;min-height:40px;padding:0 16px;border:1px solid #DCE1EC;border-radius:10px;background:#fff;color:#2B3350;font-size:14px;font-weight:600;line-height:1.2;white-space:nowrap;text-decoration:none;transition:background .15s ease,border-color .15s ease,box-shadow .15s ease}
.dashboard .btn:hover:not(:disabled){background:#F5F6FB;border-color:#C7CDDE;transform:none}
.dashboard .btn.primary{background:var(--accent);border-color:var(--accent);color:#fff;box-shadow:0 4px 12px rgba(81,70,229,.2)}
.dashboard .btn.primary:hover:not(:disabled){background:#4338D1;border-color:#4338D1}
.dashboard .btn.primary:disabled{box-shadow:none}
.dashboard .btn:focus-visible{outline:2px solid var(--accent);outline-offset:2px}
.dashboard .dash-create{min-height:42px;padding:0 18px;border-radius:11px}
.dashboard .icon-btn{display:inline-flex;align-items:center;justify-content:center;flex:none;width:36px;height:36px;padding:0;border:0;border-radius:9px;background:transparent;color:#596781;transition:background .15s ease,color .15s ease}
.dashboard .icon-btn:hover{background:#EEF1F7;color:var(--ink)}
.dashboard .icon-btn:focus-visible{outline:2px solid var(--accent);outline-offset:2px}

/* 继续创作控制台 */
.dashboard .continue-panel{position:relative;isolation:isolate;overflow:hidden;display:grid;grid-template-columns:minmax(0,1fr) auto;align-items:center;gap:18px 28px;margin-bottom:24px;padding:22px 24px;border-radius:18px;background:#18213D;color:#EDF0FF;box-shadow:0 10px 28px rgba(24,33,61,.16);min-width:0}
.dashboard .continue-panel::before{content:"";position:absolute;inset:0;z-index:-1;pointer-events:none;background:radial-gradient(120% 160% at 96% 0%,rgba(81,70,229,.3) 0%,rgba(81,70,229,0) 58%)}
.dashboard .continue-main{min-width:0}
.dashboard .continue-kicker{display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin:0 0 6px;font-size:12px;font-weight:600;line-height:1.5;letter-spacing:.08em;color:#A9AEFF}
.dashboard .continue-dot{flex:none;width:6px;height:6px;border-radius:50%;background:#7B73FF;box-shadow:0 0 0 3px rgba(123,115,255,.22)}
.dashboard .continue-sample{padding:1px 8px;border-radius:999px;border:1px solid rgba(255,196,107,.28);background:rgba(255,196,107,.12);color:#FFD08C;font-size:12px;font-weight:600;line-height:1.5;letter-spacing:0}
.dashboard .continue-title{margin:0;font-size:22px;font-weight:650;line-height:1.32;letter-spacing:-.01em;color:#fff;overflow-wrap:anywhere;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
.dashboard .continue-node{display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin:6px 0 0;font-size:14px;line-height:1.55;color:#C3CBEA;min-width:0}
.dashboard .continue-node-id{flex:none;padding:2px 8px;border-radius:6px;background:rgba(255,255,255,.1);color:#D6DAFF;font-family:ui-monospace,SFMono-Regular,Consolas,monospace;font-size:12px;font-weight:600;line-height:1.5}
.dashboard .continue-node-name{min-width:0;overflow-wrap:anywhere}
.dashboard .continue-node>svg{color:#7BE3C6}
.dashboard .continue-progress{display:flex;align-items:center;gap:12px;margin-top:14px;max-width:560px}
.dashboard .continue-bar{flex:1;height:6px;min-width:70px;border-radius:999px;background:rgba(255,255,255,.12);overflow:hidden}
.dashboard .continue-bar span{display:block;height:100%;border-radius:inherit;background:#8D87FF;transition:width .5s ease}
.dashboard .continue-progress-text{flex:none;font-size:13px;line-height:1.4;color:#C3CBEA;white-space:nowrap;font-variant-numeric:tabular-nums}
.dashboard .continue-actions{display:flex;align-items:center;gap:10px;flex-wrap:wrap;margin-top:16px}
.dashboard .continue-panel .btn{min-height:38px;padding:0 14px;border-radius:10px;font-size:14px}
.dashboard .continue-panel .btn.continue-go{background:var(--accent);border-color:var(--accent);color:#fff;box-shadow:0 4px 12px rgba(0,0,0,.24)}
.dashboard .continue-panel .btn.continue-go:hover:not(:disabled){background:#4338D1;border-color:#4338D1}
.dashboard .continue-panel .btn.continue-new{background:rgba(255,255,255,.08);border-color:rgba(255,255,255,.2);color:#F2F4FF}
.dashboard .continue-panel .btn.continue-new:hover:not(:disabled){background:rgba(255,255,255,.14);border-color:rgba(255,255,255,.32)}
.dashboard .continue-panel .btn:focus-visible{outline:2px solid #B7B4FF;outline-offset:2px}
.dashboard .continue-stats{display:grid;grid-template-columns:repeat(3,minmax(86px,1fr));gap:0;margin:0;min-width:0;border:1px solid rgba(255,255,255,.09);border-radius:14px;background:rgba(255,255,255,.05);overflow:hidden}
.dashboard .continue-stats>div{padding:12px 16px;border-left:1px solid rgba(255,255,255,.09);min-width:0}
.dashboard .continue-stats>div:first-child{border-left:0}
.dashboard .continue-stats dt{margin:0;font-size:12px;line-height:1.5;color:#9EA9D6;white-space:nowrap}
.dashboard .continue-stats dd{margin:4px 0 0;font-size:24px;font-weight:650;line-height:1.2;color:#fff;font-variant-numeric:tabular-nums}

/* 通用分区标题与链接 */
.dashboard .section-heading{display:flex;align-items:flex-end;justify-content:space-between;gap:10px 16px;flex-wrap:wrap;margin-bottom:14px}
.dashboard .section-heading h2{display:flex;align-items:center;gap:8px;margin:0;font-size:18px;font-weight:650;line-height:1.4;letter-spacing:-.01em;color:var(--ink)}
.dashboard .section-heading p{margin:3px 0 0;font-size:13px;line-height:1.5;color:var(--muted)}
.dashboard .section-heading.compact{align-items:center;margin-bottom:8px}
.dashboard .section-heading.compact h2{font-size:15px;gap:7px}
.dashboard .section-heading.compact h2>svg{color:#C08A2B}
.dashboard .count-label{display:inline-flex;align-items:center;justify-content:center;min-width:24px;padding:1px 8px;border-radius:999px;background:#ECEFF6;color:#46526E;font-size:12px;font-weight:600;line-height:1.5;font-variant-numeric:tabular-nums}
.dashboard .text-link{display:inline-flex;align-items:center;gap:4px;font-size:13px;font-weight:600;line-height:1.5;color:var(--accent);white-space:nowrap;border-radius:4px}
.dashboard .text-link:hover{color:#3B30C7}
.dashboard .text-link:focus-visible{outline:2px solid var(--accent);outline-offset:2px}

/* 最近作品 */
.dashboard .project-grid{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:18px}
.dashboard .project-grid.is-empty{grid-template-columns:minmax(0,1fr)}
.dashboard .new-project-tile{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:10px;min-height:290px;padding:20px;border:1.5px dashed #C3CBE0;border-radius:var(--radius);background:#FAFBFE;color:#4A5570;text-align:center;transition:border-color .15s ease,background .15s ease,color .15s ease}
.dashboard .new-project-tile:hover{border-color:var(--accent);background:#F5F4FF;color:var(--accent)}
.dashboard .new-project-tile>span{display:grid;place-items:center;width:48px;height:48px;border-radius:13px;border:1px solid #DCE2EF;background:#fff;color:var(--accent);box-shadow:0 2px 6px rgba(24,33,61,.05)}
.dashboard .new-project-tile strong{font-size:15px;font-weight:600;color:var(--ink)}
.dashboard .new-project-tile small{font-size:13px;line-height:1.5;color:var(--muted)}
.dashboard .new-project-tile:focus-visible{outline:2px solid var(--accent);outline-offset:2px}
.dashboard .project-grid.is-empty .new-project-tile{min-height:220px}
.dashboard .sample-note{display:flex;align-items:flex-start;gap:6px;margin:10px 0 0;font-size:12px;line-height:1.6;color:#6B7387}
.dashboard .sample-note svg{margin-top:2px}

/* 制作旅程 */
.dashboard .journey{margin:20px 0 0;padding:14px 16px 0;border:1px solid var(--line);border-radius:var(--radius);background:var(--surface);box-shadow:0 1px 2px rgba(24,33,61,.04)}
.dashboard .section-top{display:flex;align-items:center;justify-content:space-between;gap:8px 12px;flex-wrap:wrap}
.dashboard .section-kicker{display:inline-flex;align-items:center;gap:7px;font-size:13px;font-weight:600;line-height:1.5;color:var(--ink)}
.dashboard .section-kicker svg{color:var(--accent)}
.dashboard .journey-stops{display:grid;grid-template-columns:repeat(5,minmax(0,1fr));gap:4px;margin-top:8px;padding:0}
.dashboard .journey-stop{display:grid;grid-template-columns:38px minmax(0,1fr);grid-template-rows:auto auto auto;column-gap:10px;align-items:center;padding:8px 10px 8px 8px;border-radius:12px;min-width:0;color:inherit;text-align:left;text-decoration:none;transition:background .15s ease}
.dashboard .journey-stop:hover{background:#F6F7FC}
.dashboard .journey-stop:focus-visible{outline:2px solid var(--accent);outline-offset:-2px}
.dashboard .journey-icon{grid-column:1;grid-row:1/4;display:grid;place-items:center;width:38px;height:38px;border:0;border-radius:11px;background:var(--soft);color:var(--accent);box-shadow:none;box-sizing:border-box;transition:background .15s ease}
.dashboard .journey-stop:hover .journey-icon{background:#E2E0FF;color:var(--accent);box-shadow:none}
.dashboard .journey-index{display:block;grid-column:2;font-size:11px;font-weight:600;line-height:1.3;letter-spacing:.04em;color:#8A93A8;font-variant-numeric:tabular-nums}
.dashboard .journey-stop strong{grid-column:2;margin:0;font-size:14px;font-weight:600;line-height:1.4;color:var(--ink);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.dashboard .journey-stop small{grid-column:2;margin:0;display:block;font-size:12px;line-height:1.4;color:var(--muted);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.dashboard .journey-caption{display:flex;align-items:center;justify-content:space-between;gap:6px 12px;flex-wrap:wrap;height:auto;min-height:0;margin-top:6px;padding:9px 2px;border-top:1px solid #EEF1F6;font-size:12px;line-height:1.5;color:#6B7387}
.dashboard .journey-caption span{display:inline-flex;align-items:center;gap:6px;min-width:0}

/* 灵感与拍板 */
.dashboard .dashboard-lower{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:18px;margin-top:20px}
.dashboard .capture-box,.dashboard .attention-box{min-width:0;padding:16px 18px;border:1px solid var(--line);border-radius:var(--radius);background:var(--surface);box-shadow:0 1px 2px rgba(24,33,61,.04)}
.dashboard .capture-box>p{margin:0;font-size:13px;line-height:1.55;color:var(--muted)}
.dashboard .capture-input{display:flex;align-items:center;gap:6px;margin-top:12px;padding:3px 4px 3px 12px;border:1px solid #DCE1EC;border-radius:11px;background:#F8F9FC;transition:border-color .15s ease,box-shadow .15s ease,background .15s ease}
.dashboard .capture-input:focus-within{border-color:var(--accent);background:#fff;box-shadow:0 0 0 3px rgba(81,70,229,.12)}
.dashboard .capture-input input{flex:1;min-width:0;min-height:38px;margin:0;padding:4px 0;border:0;border-radius:0;background:transparent;outline:none;color:var(--ink);font-size:14px;line-height:1.5}
.dashboard .capture-input input:focus{outline:none;border-color:transparent;box-shadow:none}
.dashboard .capture-input input::placeholder{color:#8A93A8}
.dashboard .capture-submit{width:36px;height:36px;border-radius:9px;background:var(--accent);color:#fff}
.dashboard .capture-submit:hover:not(:disabled){background:#4338D1;color:#fff}
.dashboard .capture-submit:disabled{background:#E2E6F2;color:#98A1B8;opacity:1}
.dashboard .capture-hint{display:block;margin-top:8px;font-size:12px;line-height:1.5;color:#7A84A0}
.dashboard .attention-dot{display:inline-block;width:6px;height:6px;border-radius:50%;background:#D89A3A;margin-left:1px}
.dashboard .attention-row{display:flex;align-items:center;gap:10px;padding:9px 0;border-bottom:1px solid #EEF1F6}
.dashboard .attention-row:last-of-type{border-bottom:0;padding-bottom:2px}
.dashboard .attention-icon{display:grid;place-items:center;flex:none;width:34px;height:34px;border-radius:10px;background:#FFF4E3;color:#A0641A}
.dashboard .attention-row>div{display:flex;flex-direction:column;gap:1px;flex:1;min-width:0}
.dashboard .attention-row b{font-size:14px;font-weight:600;line-height:1.45;color:var(--ink);overflow-wrap:anywhere}
.dashboard .attention-row small{display:block;font-size:12px;line-height:1.5;color:var(--muted);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.dashboard .attention-row .icon-btn{width:34px;height:34px}
.dashboard .attention-box .empty-copy{margin:0;padding:16px 0 4px;font-size:13px;line-height:1.6;color:var(--muted);text-align:left}
.dashboard .dashboard-footnote{display:flex;align-items:center;justify-content:space-between;gap:8px 16px;flex-wrap:wrap;margin-top:16px;padding-top:14px;border-top:1px solid var(--line);font-size:13px;line-height:1.5;color:#6B7387}
.dashboard .dashboard-footnote>span,.dashboard .dashboard-footnote>a{display:inline-flex;align-items:center;gap:6px}
.dashboard .dashboard-footnote>a{color:var(--accent);font-weight:600;border-radius:4px}
.dashboard .dashboard-footnote>a:hover{color:#3B30C7}
.dashboard .dashboard-footnote>a:focus-visible{outline:2px solid var(--accent);outline-offset:2px}

@media(max-width:1040px){
 .dashboard .continue-panel{grid-template-columns:minmax(0,1fr);align-items:stretch;gap:16px}
 .dashboard .continue-stats{width:100%}
}
@media(max-width:940px){
 .dashboard .project-grid{grid-template-columns:repeat(2,minmax(0,1fr))}
 .dashboard .project-grid>.project-card:nth-child(3){display:flex}
 .dashboard .journey-stops{grid-template-columns:repeat(3,minmax(0,1fr))}
 .dashboard .dashboard-lower{grid-template-columns:minmax(0,1fr)}
}
@media(max-width:700px){
 .dashboard{padding-top:8px;padding-bottom:40px}
 .dashboard .dashboard-heading h1{font-size:24px}
 .dashboard .dashboard-heading .dash-create{width:100%}
 .dashboard .journey-stop small{display:block}
 .dashboard .continue-panel{padding:18px 16px;border-radius:16px;margin-bottom:22px}
 .dashboard .continue-title{font-size:20px}
 .dashboard .continue-stats>div{padding:10px 12px}
 .dashboard .continue-stats dd{font-size:21px}
 .dashboard .section-heading h2{font-size:17px}
 .dashboard .project-grid{grid-template-columns:minmax(0,1fr);gap:14px}
 .dashboard .journey{padding:12px 12px 0}
 .dashboard .journey-stops{grid-template-columns:repeat(2,minmax(0,1fr));gap:2px}
 .dashboard .dashboard-lower{grid-template-columns:minmax(0,1fr);gap:14px;margin-top:16px}
 .dashboard .capture-input input{min-height:42px;font-size:16px}
 .dashboard .capture-submit{width:40px;height:40px}
 .dashboard .icon-btn{width:40px;height:40px}
}
@media(max-width:380px){
 .dashboard .journey-stops{grid-template-columns:minmax(0,1fr)}
 .dashboard .dashboard-heading .dash-create{width:100%}
 .dashboard .continue-actions .btn{flex:1 1 auto}
 .dashboard .continue-stats>div{padding:9px 10px}
 .dashboard .continue-progress{flex-direction:column;align-items:flex-start;gap:6px}
}
@media(prefers-reduced-motion:reduce){
 .dashboard .btn,.dashboard .icon-btn,.dashboard .journey-stop,.dashboard .journey-icon,.dashboard .new-project-tile,.dashboard .continue-bar span,.dashboard .capture-input{transition:none}
}
</style>
