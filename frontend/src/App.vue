<script setup lang="ts">
import {computed,nextTick,onMounted,onUnmounted,ref,watch} from 'vue'
import {useRoute,useRouter} from 'vue-router'
import {useWorkbench} from './stores/workbench'
import Icon from './components/Icon.vue'
import Dialog from './components/Dialog.vue'
import NewProject from './components/NewProject.vue'
import ModelDefaultSelect from './components/ModelDefaultSelect.vue'
const store=useWorkbench(),route=useRoute(),router=useRouter(),createOpen=ref(false),createBrief=ref(''),searchOpen=ref(false),query=ref(''),sidebarOpen=ref(false)
const modelMenu=ref<HTMLDetailsElement>()
const menuButton=ref<HTMLButtonElement|null>(null),sidebarClose=ref<HTMLButtonElement|null>(null)
const isHome=computed(()=>route.path==='/')
const isCanvas=computed(()=>route.meta.canvas===true)
let narrowScreen:MediaQueryList|undefined
watch(()=>route.fullPath,()=>{if(modelMenu.value)modelMenu.value.open=false;if(sidebarOpen.value)sidebarOpen.value=false})
watch(sidebarOpen,open=>{document.body.classList.toggle('nav-open',open);if(open)void nextTick(()=>sidebarClose.value?.focus())})
watch(isHome,home=>{document.documentElement.classList.toggle('home-route',home);document.body.classList.toggle('home-route',home)},{immediate:true})
function openCreate(brief?: unknown){createBrief.value=typeof brief==='string'?brief:'';createOpen.value=true}
function closeCreate(){createOpen.value=false;createBrief.value=''}
function toggleSidebar(){const next=!sidebarOpen.value;if(next&&modelMenu.value)modelMenu.value.open=false;sidebarOpen.value=next}
function closeSidebar(restoreFocus=true){if(!sidebarOpen.value)return;sidebarOpen.value=false;if(restoreFocus)void nextTick(()=>menuButton.value?.focus())}
function openSearch(){if(modelMenu.value)modelMenu.value.open=false;sidebarOpen.value=false;searchOpen.value=true}
function outsideMenu(e:PointerEvent){if(modelMenu.value?.open&&!modelMenu.value.contains(e.target as Node))modelMenu.value.open=false}
function onScreenChange(e:MediaQueryListEvent){if(!e.matches)closeSidebar(false)}
const navigation=[{label:'创作工作台',path:'/',icon:'LayoutDashboard'},{label:'我的作品',path:'/projects',icon:'FolderOpen'},{label:'灵感收件箱',path:'/ideas',icon:'Lightbulb'},{label:'制作流程',path:'/workflow',icon:'Workflow'},{label:'工作流中心',path:'/flows',icon:'Route'},{label:'素材与资产',path:'/library',icon:'Images'}]
const tools=[{label:'配音工作台',path:'/voice',icon:'AudioLines'},{label:'音乐工作台',path:'/music',icon:'Music'},{label:'模型中心',path:'/models',icon:'Boxes'},{label:'Agent 团队',path:'/agents',icon:'Bot'},{label:'协作运行',path:'/runs',icon:'GitBranch'},{label:'工具与环境',path:'/tools',icon:'Plug'},{label:'任务中心',path:'/tasks',icon:'ListTodo'},{label:'待我确认',path:'/approvals',icon:'CheckCheck'},{label:'经营与复盘',path:'/business',icon:'ChartNoAxesCombined'}]
const title=computed(()=>[...navigation,...tools,{path:'/flows',label:'工作流中心'},{path:'/candidates',label:'画面抽卡'},{path:'/settings',label:'工作区设置'},{path:'/creator-profile',label:'创作档案'}].find(n=>n.path===route.path)?.label??'作品工作区')
const results=computed(()=>{const q=query.value.trim().toLowerCase();if(!q)return [];return [...store.state.projects.filter(p=>p.title.toLowerCase().includes(q)).map(p=>({title:p.title,note:'作品',path:'/projects/'+p.id})),...(store.state.voiceProjects??[]).filter(p=>p.title.toLowerCase().includes(q)).map(p=>({title:p.title,note:'配音项目',path:'/voice?voiceProjectId='+encodeURIComponent(p.id)})),...store.catalog.nodes.filter(n=>(n.id+n.name).toLowerCase().includes(q)).slice(0,8).map(n=>({title:n.id+' '+n.name,note:'制作节点',path:'/workflow?node='+n.id}))]})
function isActive(path:string){return path==='/'?route.path==='/':route.path.startsWith(path)}
function keyboard(e:KeyboardEvent){
 if((e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==='k'){e.preventDefault();if(modelMenu.value)modelMenu.value.open=false;sidebarOpen.value=false;searchOpen.value=!searchOpen.value;return}
 if(e.key!=='Escape')return
 if(modelMenu.value?.open)modelMenu.value.open=false
 if(sidebarOpen.value){e.preventDefault();closeSidebar()}
}
onMounted(()=>{store.init();window.addEventListener('keydown',keyboard);document.addEventListener('pointerdown',outsideMenu);narrowScreen=window.matchMedia('(max-width:760px)');narrowScreen.addEventListener('change',onScreenChange)})
onUnmounted(()=>{window.removeEventListener('keydown',keyboard);document.removeEventListener('pointerdown',outsideMenu);narrowScreen?.removeEventListener('change',onScreenChange);document.body.classList.remove('nav-open');document.documentElement.classList.remove('home-route');document.body.classList.remove('home-route')})
</script>
<template>
 <div :class="['app-shell',{'is-home':isHome,'is-canvas':isCanvas}]">
  <a class="skip-link" href="#main-content">跳到主要内容</a>
  <template v-if="!isCanvas">
  <div v-if="sidebarOpen" class="sidebar-backdrop" aria-hidden="true" @click="closeSidebar(false)"/>
  <aside id="app-sidebar" :class="['sidebar',{expanded:sidebarOpen}]" aria-label="侧边导航">
   <RouterLink to="/" class="brand">
    <span class="brand-symbol" aria-hidden="true"><i/><i/><i/></span>
    <span>帧序<span class="brand-en">FRAME</span></span>
   </RouterLink>
   <button ref="sidebarClose" type="button" class="icon-btn sidebar-close" aria-label="关闭菜单" @click="closeSidebar()"><Icon name="X" :size="18"/></button>
   <button type="button" class="workspace-switch" @click="router.push('/creator-profile')">
    <span class="workspace-avatar" aria-hidden="true">我</span>
    <span><b>我的创作空间</b><small>独立创作者工作台</small></span>
    <Icon name="ChevronsUpDown" :size="15"/>
   </button>
   <nav aria-label="主导航">
    <span class="nav-caption">创作空间</span>
    <RouterLink v-for="n in navigation" :key="n.path" :to="n.path" :class="['nav-item',{active:isActive(n.path)}]" :aria-current="isActive(n.path)?'page':undefined" @click="sidebarOpen=false">
     <Icon :name="n.icon"/><span>{{n.label}}</span>
     <span class="nav-count" v-if="n.path==='/projects'">{{store.state.projects.length}}</span>
     <span class="new-dot" v-if="n.path==='/ideas'&&store.state.ideas.length" aria-hidden="true"/>
    </RouterLink>
    <span class="nav-caption second">制作与协作</span>
    <RouterLink v-for="n in tools" :key="n.path" :to="n.path" :class="['nav-item',{active:route.path===n.path}]" :aria-current="route.path===n.path?'page':undefined" @click="sidebarOpen=false">
     <Icon :name="n.icon"/><span>{{n.label}}</span>
     <span class="nav-count" v-if="n.path==='/tasks'&&store.state.tasks.some(t=>!t.deletedAt&&t.status==='BLOCKED')">{{store.state.tasks.filter(t=>!t.deletedAt&&t.status==='BLOCKED').length}}</span>
    </RouterLink>
   </nav>
   <div class="sidebar-bottom">
    <div :class="['workspace-note',store.connection==='server'?'is-online':'is-offline']"><span class="status-dot" aria-hidden="true"/>{{store.connection==='server'?'远端存储已连接':'数据库未连接'}}<small>{{store.connection==='server'?'作品和素材保存在数据库':'连接后才能保存作品'}}</small></div>
    <RouterLink to="/settings" :class="['nav-item',{active:route.path==='/settings'}]" :aria-current="route.path==='/settings'?'page':undefined" @click="sidebarOpen=false"><Icon name="Settings2"/><span>工作区设置</span></RouterLink>
   </div>
  </aside>
  </template>
  <div class="main-shell">
   <header v-if="!isCanvas" class="topbar">
    <div class="breadcrumb">
     <button ref="menuButton" type="button" class="icon-btn mobile-menu" aria-label="打开菜单" aria-controls="app-sidebar" :aria-expanded="sidebarOpen" @click="toggleSidebar"><Icon name="Menu"/></button>
     <template v-if="!isHome">
      <span class="breadcrumb-home">工作空间</span>
      <Icon name="ChevronRight" :size="13"/>
      <b>{{title}}</b>
     </template>
    </div>
    <div class="topbar-actions">
     <details ref="modelMenu" class="global-model-control">
      <summary aria-label="选择全局默认模型">
       <Icon name="Boxes" :size="16"/>
       <span>全局模型</span>
       <b>{{store.state.models.find(m=>m.id===store.state.globalBindings.$default)?.name??'未选择'}}</b>
       <Icon name="ChevronsUpDown" :size="12"/>
      </summary>
      <div class="global-model-popover">
       <ModelDefaultSelect scope="GLOBAL" label="全局默认模型"/>
       <p>未单独覆盖的角色、作品和节点自动继承。仅用于模型已声明支持的能力；TTS、图像等可另设能力默认。</p>
       <RouterLink to="/models" class="text-link">管理模型与能力默认<Icon name="ArrowUpRight" :size="13"/></RouterLink>
      </div>
     </details>
     <button type="button" class="global-search" aria-label="搜索作品、节点" aria-keyshortcuts="Control+K Meta+K" @click="openSearch">
      <Icon name="Search" :size="16"/>
      <span>搜索作品、节点…</span>
      <kbd>⌘ K</kbd>
     </button>
     <span class="topbar-divider" aria-hidden="true"/>
     <button type="button" class="icon-btn" aria-label="查看待确认事项" @click="router.push('/approvals')"><Icon name="Bell" :size="19"/></button>
     <button type="button" class="user-avatar" aria-label="创作档案" @click="router.push('/creator-profile')">我</button>
    </div>
   </header>
   <main id="main-content" tabindex="-1">
    <div v-if="!store.ready" class="page-content empty-state">
     <Icon name="RotateCcw" :size="30"/>
     <h1>连接作品数据库</h1>
     <p class="muted">{{ store.notice || '正在连接远端数据库，请稍候。' }}</p>
     <button class="btn" @click="store.init()">重新连接</button>
    </div>
    <RouterView v-else v-slot="{Component}">
     <Transition name="page" mode="out-in">
      <component :is="Component" :key="route.path" @create="openCreate"/>
     </Transition>
    </RouterView>
   </main>
   <footer v-if="!isHome&&!isCanvas" class="main-footer">
    <span><i aria-hidden="true"/>让创作顺畅一点，让表达自由一点。</span>
    <span>{{store.catalog.nodes.length}} 个制作节点 · 人机协作</span>
   </footer>
  </div>
  <NewProject :open="createOpen" :initial-brief="createBrief" @close="closeCreate"/>
  <Dialog :open="searchOpen" title="找到下一步" @close="searchOpen=false">
   <div class="search-input">
    <Icon name="Search"/>
    <input v-model="query" aria-label="搜索作品、节点" placeholder="作品名称、N24、脚本、模型…" autofocus>
   </div>
   <div class="search-results">
    <button v-for="r in results" :key="r.path+r.title" type="button" @click="router.push(r.path);searchOpen=false">
     <Icon name="ArrowUpRight"/>
     <span>{{r.title}}<small>{{r.note}}</small></span>
     <Icon name="ChevronRight"/>
    </button>
    <p v-if="query&&!results.length" class="empty-copy">没有找到匹配内容，试试节点编号或关键词。</p>
    <p v-if="!query" class="empty-copy">输入作品名称或节点关键词，快速返回创作现场。</p>
   </div>
  </Dialog>
  <Transition name="toast">
   <div v-if="store.notice" role="status" :class="['toast',store.noticeKind]"><Icon :name="store.noticeKind==='error'?'AlertCircle':'CheckCircle2'"/>{{store.notice}}</div>
  </Transition>
 </div>
</template>

<style>
/* 创作画布全屏外壳：仅隐藏旧侧栏、顶栏与页脚，保留全局提示。 */
.app-shell.is-canvas{height:100vh;height:100dvh;min-height:0;background:#101115;color:#f4f5f7}
.app-shell.is-canvas .main-shell{height:100vh;height:100dvh;min-height:0;margin-left:0;background:#101115}
.app-shell.is-canvas .main-shell>main{display:flex;flex-direction:column;height:100%;min-height:0;overflow:hidden;background:#101115}
.app-shell.is-canvas .main-shell>main>.empty-state{flex:1;min-height:0;justify-content:center;color:#a4a9b6}
.app-shell.is-canvas .main-shell>main>.empty-state h1{color:#f4f5f7}
.app-shell.is-canvas .main-shell>main>.empty-state .btn{border-color:#33363f;background:#1b1d23;color:#f4f5f7}
.app-shell.is-canvas .toast{left:50%;bottom:74px}
@media(max-width:720px){.app-shell.is-canvas .toast{bottom:76px}}
</style>
