<script setup lang="ts">
import {computed,ref} from 'vue'
import {useWorkbench} from '../stores/workbench'
import {projectActive} from '../lib/domain'
import ProjectCard from '../components/ProjectCard.vue'
import Icon from '../components/Icon.vue'
type ProjectFilter='all'|'real'|'sample'
const emit=defineEmits<{create:[]}>(),store=useWorkbench(),query=ref(''),filter=ref<ProjectFilter>('all')
const filterTabs=[{id:'all' as const,name:'全部作品'},{id:'real' as const,name:'我的创作'},{id:'sample' as const,name:'示例项目'}]
const keyword=computed(()=>query.value.trim().toLowerCase())
const filtered=computed(()=>store.state.projects.filter(p=>{
  const inFilter=filter.value==='all'||(filter.value==='real'?!p.sample:p.sample)
  if(!inFilter)return false
  if(!keyword.value)return true
  return `${p.title} ${p.brief} ${p.id}`.toLowerCase().includes(keyword.value)
}))
const mineCount=computed(()=>store.state.projects.filter(p=>!p.sample).length)
const sampleCount=computed(()=>store.state.projects.filter(p=>p.sample).length)
const activeCount=computed(()=>store.state.projects.filter(projectActive).length)
const hasFilter=computed(()=>filter.value!=='all'||!!keyword.value)
function clearFilters(){query.value='';filter.value='all'}
</script>
<template>
 <div class="page-content projects-page">
  <header class="page-heading projects-heading">
   <div class="projects-title">
    <span class="page-eyebrow">你的表达，持续发生</span>
    <h1>我的作品<span class="heading-dot">.</span></h1>
    <p>让每一个想法，都有自己的制作现场。</p>
   </div>
   <button class="btn primary projects-create" @click="emit('create')"><Icon name="Plus" :size="17"/>新建作品</button>
  </header>

  <div class="projects-summary" aria-label="作品概览">
   <div><span>全部作品</span><b>{{store.state.projects.length}}</b></div>
   <div><span>我的创作</span><b>{{mineCount}}</b></div>
   <div><span>进行中</span><b>{{activeCount}}</b></div>
   <div><span>示例项目</span><b>{{sampleCount}}</b></div>
  </div>

  <div class="projects-toolbar">
   <div class="segmented" role="group" aria-label="筛选作品">
    <button v-for="f in filterTabs" :key="f.id" type="button" :class="{selected:filter===f.id}" :aria-pressed="filter===f.id" @click="filter=f.id">{{f.name}}</button>
   </div>
   <div class="toolbar-right">
    <div class="inline-search">
     <Icon name="Search" :size="16"/>
     <input v-model="query" placeholder="搜索作品" aria-label="搜索作品">
     <button v-if="query" type="button" class="search-clear" aria-label="清空搜索" @click="query=''"><Icon name="X" :size="15"/></button>
    </div>
   </div>
  </div>
  <div v-if="hasFilter" class="projects-result">
   <p class="result-note" role="status">筛选结果 <b>{{filtered.length}}</b> 部作品<button type="button" class="text-link" @click="clearFilters">清除筛选</button></p>
  </div>

  <div v-if="filtered.length" class="project-grid">
   <ProjectCard v-for="p in filtered" :key="p.id" :project="p"/>
   <button class="new-project-tile" @click="emit('create')">
    <span class="tile-icon"><Icon name="Plus" :size="24"/></span>
    <strong>下一条作品，从这里开始</strong>
    <small>文字、录屏、实拍，选择适合你的路线。</small>
   </button>
  </div>
  <div v-else class="empty-state projects-empty">
   <span class="empty-icon"><Icon :name="store.state.projects.length?'FolderSearch':'Clapperboard'" :size="28"/></span>
   <template v-if="!store.state.projects.length">
    <h2>下一条作品，从这里开始</h2>
    <p>文字、录屏、实拍，选择适合你的路线。</p>
    <button class="btn primary" @click="emit('create')"><Icon name="Plus" :size="16"/>开始第一条作品</button>
   </template>
   <template v-else>
    <h2>没有找到匹配的作品</h2>
    <p>换个关键词，或清除筛选查看全部作品。</p>
    <button class="btn" @click="clearFilters"><Icon name="RotateCcw" :size="15"/>清除筛选</button>
   </template>
  </div>
 </div>
</template>
<style scoped>
.projects-page{--bg:#F4F6FA;--ink:#18213D;--surface:#fff;--muted:#596781;--line:#DFE5F0;--accent:#5146E5;--soft:#EEEDFF;--green:#08775D;--radius:14px;max-width:1360px;margin:auto;padding-top:18px;padding-bottom:56px;font-size:14px;color:#2B3350;min-width:0}

/* 页头与概览 */
.projects-page .projects-heading{display:flex;align-items:flex-end;justify-content:space-between;gap:12px 20px;flex-wrap:wrap;margin-bottom:16px}
.projects-page .projects-title{flex:1 1 320px;min-width:0}
.projects-page .page-eyebrow{display:block;margin-bottom:2px;font-size:12px;font-weight:600;line-height:1.5;letter-spacing:.06em;color:#6D66C9}
.projects-page .projects-heading h1{margin:4px 0 6px;font-size:26px;line-height:1.3;letter-spacing:-.02em;font-weight:650;color:var(--ink)}
.projects-page .projects-heading p{margin:0;font-size:14px;line-height:1.6;color:var(--muted)}
.projects-page .heading-dot{color:var(--accent);margin-left:2px}
.projects-page .btn{display:inline-flex;align-items:center;justify-content:center;gap:7px;min-height:40px;padding:0 16px;border:1px solid #DCE1EC;border-radius:10px;background:#fff;color:#2B3350;font-size:14px;font-weight:600;line-height:1.2;white-space:nowrap;text-decoration:none;transition:background .15s ease,border-color .15s ease,box-shadow .15s ease}
.projects-page .btn:hover:not(:disabled){background:#F5F6FB;border-color:#C7CDDE;transform:none}
.projects-page .btn.primary{background:var(--accent);border-color:var(--accent);color:#fff;box-shadow:0 4px 12px rgba(81,70,229,.2)}
.projects-page .btn.primary:hover:not(:disabled){background:#4338D1;border-color:#4338D1}
.projects-page .btn.primary:disabled{box-shadow:none}
.projects-page .btn:focus-visible{outline:2px solid var(--accent);outline-offset:2px}
.projects-page .projects-create{min-height:42px;padding:0 18px;border-radius:11px}

.projects-page .projects-summary{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:0;margin-bottom:18px;border:1px solid var(--line);border-radius:var(--radius);background:var(--surface);overflow:hidden;box-shadow:0 1px 2px rgba(24,33,61,.04)}
.projects-page .projects-summary>div{display:flex;align-items:baseline;justify-content:space-between;gap:10px;padding:12px 16px;border-left:1px solid #EEF1F6;min-width:0}
.projects-page .projects-summary>div:first-child{border-left:0}
.projects-page .projects-summary span{font-size:13px;line-height:1.5;color:var(--muted);white-space:nowrap}
.projects-page .projects-summary b{font-size:20px;font-weight:650;line-height:1.2;color:var(--ink);font-variant-numeric:tabular-nums}

/* 筛选与搜索 */
.projects-page .projects-toolbar{display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;margin-bottom:14px}
.projects-page .segmented{display:inline-flex;align-items:center;gap:2px;padding:4px;border-radius:10px;background:#E8ECF4}
.projects-page .segmented button{border:0;background:transparent;color:#596781;font-size:14px;font-weight:500;line-height:1.4;padding:7px 14px;min-height:36px;border-radius:8px;white-space:nowrap;transition:background .15s ease,color .15s ease,box-shadow .15s ease}
.projects-page .segmented button:hover{color:#18213D}
.projects-page .segmented button.selected{background:#fff;color:#18213D;font-weight:600;box-shadow:0 1px 2px rgba(24,33,61,.1)}
.projects-page .segmented button:focus-visible{outline:2px solid var(--accent);outline-offset:2px}
.projects-page .toolbar-right{display:flex;align-items:center;justify-content:flex-end;gap:8px;flex:1 1 220px;min-width:0}
.projects-page .inline-search{display:flex;align-items:center;gap:6px;width:min(300px,100%);padding:0 8px 0 11px;border:1px solid #DCE1EC;border-radius:10px;background:#fff;transition:border-color .15s ease,box-shadow .15s ease}
.projects-page .inline-search:focus-within{border-color:var(--accent);box-shadow:0 0 0 3px rgba(81,70,229,.12)}
.projects-page .inline-search>svg{color:#7A84A0}
.projects-page .inline-search input{flex:1;min-width:0;min-height:40px;margin:0;padding:6px 0;border:0;border-radius:0;background:transparent;outline:none;box-shadow:none;font-size:14px;line-height:1.5;color:var(--ink)}
.projects-page .inline-search input:focus{outline:none;border-color:transparent;box-shadow:none}
.projects-page .inline-search input::placeholder{color:#8A93A8}
.projects-page .search-clear{display:grid;place-items:center;flex:none;width:30px;height:30px;padding:0;border:0;border-radius:8px;background:transparent;color:#6B7387}
.projects-page .search-clear:hover{background:#EEF1F7;color:var(--ink)}
.projects-page .search-clear:focus-visible{outline:2px solid var(--accent);outline-offset:1px}
.projects-page .projects-result{margin:-4px 0 12px}
.projects-page .result-note{display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin:0;font-size:13px;line-height:1.5;color:#596781}
.projects-page .result-note b{color:var(--ink);font-weight:650}
.projects-page .result-note .text-link{padding:2px 0;border:0;border-radius:4px;background:none;font-size:13px;font-weight:600;color:var(--accent);cursor:pointer}
.projects-page .result-note .text-link:hover{color:#3B30C7}
.projects-page .result-note .text-link:focus-visible{outline:2px solid var(--accent);outline-offset:2px}

/* 作品网格与新建入口 */
.projects-page .project-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(252px,1fr));gap:18px;align-items:stretch}
.projects-page .new-project-tile{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:10px;min-height:260px;height:100%;padding:20px;border:1.5px dashed #C3CBE0;border-radius:var(--radius);background:#FAFBFE;color:#4A5570;text-align:center;transition:border-color .15s ease,background .15s ease,color .15s ease}
.projects-page .new-project-tile:hover{border-color:var(--accent);background:#F5F4FF;color:var(--accent)}
.projects-page .tile-icon{display:grid;place-items:center;width:48px;height:48px;border-radius:13px;border:1px solid #DCE2EF;background:#fff;color:var(--accent);box-shadow:0 2px 6px rgba(24,33,61,.05)}
.projects-page .new-project-tile strong{font-size:15px;font-weight:600;line-height:1.45;color:var(--ink);overflow-wrap:anywhere}
.projects-page .new-project-tile small{font-size:13px;line-height:1.5;color:var(--muted)}
.projects-page .new-project-tile:focus-visible{outline:2px solid var(--accent);outline-offset:2px}
.projects-page .projects-empty{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:8px;padding:48px 20px;border:1px dashed #C9D1E3;border-radius:16px;background:#FAFBFE;text-align:center;color:var(--muted)}
.projects-page .empty-icon{display:grid;place-items:center;width:56px;height:56px;margin-bottom:4px;border-radius:16px;background:var(--soft);color:var(--accent)}
.projects-page .projects-empty h2{margin:0;font-size:18px;font-weight:650;line-height:1.4;color:var(--ink)}
.projects-page .projects-empty p{margin:0;font-size:13px;line-height:1.6;color:var(--muted)}
.projects-page .projects-empty .btn{margin-top:8px}

@media(max-width:700px){
 .projects-page{padding-top:8px;padding-bottom:40px}
 .projects-page .projects-heading h1{font-size:24px}
 .projects-page .projects-heading .projects-create{width:100%}
 .projects-page .projects-summary{grid-template-columns:repeat(2,minmax(0,1fr))}
 .projects-page .projects-summary>div{padding:10px 14px}
 .projects-page .projects-summary>div:nth-child(odd){border-left:0}
 .projects-page .projects-summary>div:nth-child(n+3){border-top:1px solid #EEF1F6}
 .projects-page .toolbar-right{flex-basis:100%;justify-content:stretch}
 .projects-page .inline-search{width:100%}
 .projects-page .inline-search input{min-height:44px;font-size:16px}
 .projects-page .segmented button{min-height:40px}
 .projects-page .project-grid{grid-template-columns:repeat(auto-fill,minmax(250px,1fr));gap:14px}
 .projects-page .new-project-tile{min-height:200px}
}
@media(max-width:380px){
 .projects-page .projects-create{width:100%}
 .projects-page .segmented{width:100%;justify-content:space-between}
 .projects-page .segmented button{flex:1 1 0;padding:7px 8px;font-size:13px}
}
@media(prefers-reduced-motion:reduce){
 .projects-page .btn,.projects-page .segmented button,.projects-page .new-project-tile,.projects-page .inline-search{transition:none}
}
</style>
