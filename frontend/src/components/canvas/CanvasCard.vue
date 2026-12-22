<script setup lang="ts">
import {computed,onBeforeUnmount,onMounted,ref,watch,type Component} from 'vue'
import {AudioLines,Clapperboard,FileText,Frame,ImagePlus,Images,Layers,Sparkles,UserRound,Users} from 'lucide-vue-next'
import AnimaticFrame from './AnimaticFrame.vue'
import {CANVAS_KIND_LABELS,isSafeMediaRef,type CanvasItem,type CanvasKind,type CanvasMedia} from '../../lib/creative-canvas'

const props=defineProps<{item:CanvasItem;selected:boolean}>()

const KIND_ICONS:Record<CanvasKind,Component>={
 script:FileText,spoken:AudioLines,storyboard:Clapperboard,shot:Frame,cast:Users,character:UserRound,lottery:Sparkles,need:ImagePlus,batch:Layers,candidate:Images,
}
const PANEL_KINDS=new Set<CanvasKind>(['script','spoken','storyboard','shot','need','batch'])

const root=ref<HTMLElement|null>(null)
const failed=ref<Record<string,boolean>>({})
const videosReady=ref(false)
let observer:IntersectionObserver|undefined

const kindLabel=computed(()=>CANVAS_KIND_LABELS[props.item.kind]??props.item.kind)
const kindIcon=computed(()=>KIND_ICONS[props.item.kind])
const safeMedia=computed<CanvasMedia[]>(()=>(props.item.media??[]).filter(media=>isSafeMediaRef(media.src)&&!failed.value[media.src]))
const primary=computed<CanvasMedia|undefined>(()=>safeMedia.value[0])
const hasMedia=computed(()=>!!primary.value)
const isStackKind=computed(()=>props.item.kind==='lottery'||props.item.kind==='cast')
const hasCover=computed(()=>hasMedia.value&&!isStackKind.value)
const stackMedia=computed<CanvasMedia[]>(()=>isStackKind.value?safeMedia.value.slice(0,3):[])
const hasStack=computed(()=>stackMedia.value.length>0)
const mediaFailed=computed(()=>!hasMedia.value&&(props.item.media?.length??0)>0)
const frames=computed(()=>{
 if(props.item.kind!=='storyboard'||hasStack.value)return []
 return (props.item.frames??[]).slice(0,3).map(frame=>{
  const media=frame.media
  const broken=!!media&&(!isSafeMediaRef(media.src)||!!failed.value[media.src])
  return {...frame,media:media&&!broken?media:undefined,failed:broken}
 })
})
const hasFrames=computed(()=>props.item.kind==='storyboard'&&frames.value.length>0)
const visibleLines=computed(()=>props.item.lines.slice(0,3))
const showsPanel=computed(()=>!hasMedia.value&&!hasFrames.value&&visibleLines.value.length>0&&PANEL_KINDS.has(props.item.kind))
const hint=computed(()=>props.item.hint||(mediaFailed.value?(props.item.kind==='shot'?'画面载入失败':'原件暂无法预览'):''))
const isRejected=computed(()=>props.item.kind==='candidate'&&props.item.statusTone==='danger')
const isCharacter=computed(()=>props.item.kind==='character')
const isRelatedShot=computed(()=>isCharacter.value&&props.item.mediaOriginLabel==='关联镜头')
const isPendingCharacter=computed(()=>isCharacter.value&&props.item.statusLabel==='待选型')
const characterMonogram=computed(()=>Array.from(props.item.title.trim())[0]??'角')
const characterStats=computed(()=>isCharacter.value?props.item.badge??'':'')
const characterDescription=computed(()=>{
 if(!isCharacter.value)return ''
 const excerpt=props.item.excerpt.trim()
 if(excerpt)return excerpt
 const subtitle=props.item.subtitle.trim()
 return subtitle&&subtitle!==characterStats.value&&subtitle!=='尚未填写角色描述'?subtitle:''
})
const characterTitle=computed(()=>isCharacter.value?characterDescription.value||undefined:undefined)
const displaySubtitle=computed(()=>characterStats.value||props.item.subtitle)
const showOrigin=computed(()=>!!props.item.mediaOriginLabel&&!isRelatedShot.value)
const showBadge=computed(()=>!isCharacter.value&&!!props.item.badge)

function videoSrc(src:string){return `${src}#t=0.05`}
function markFailed(src:string){failed.value={...failed.value,[src]:true}}
function failMedia(media:CanvasMedia|undefined){if(media)markFailed(media.src)}

function stopObserver(){observer?.disconnect();observer=undefined}
function needsVideo(){
 // 预演帧由 AnimaticFrame 直接取帧显示，无需等待普通视频的懒加载观察器。
 const direct=(props.item.media??[]).some(media=>media.kind==='video'&&media.frameMs==null&&isSafeMediaRef(media.src))
 const framed=(props.item.frames??[]).some(frame=>frame.media?.kind==='video'&&frame.media.frameMs==null&&isSafeMediaRef(frame.media.src))
 return direct||framed
}
function observeVideo(){
 stopObserver()
 if(videosReady.value)return
 if(typeof IntersectionObserver==='undefined'){videosReady.value=true;return}
 if(!needsVideo()||!root.value)return
 observer=new IntersectionObserver(entries=>{
  if(entries.some(entry=>entry.isIntersecting)){videosReady.value=true;stopObserver()}
 },{rootMargin:'280px'})
 observer.observe(root.value)
}
onMounted(observeVideo)
watch(()=>[props.item.id,(props.item.media??[]).map(media=>media.src).join('|'),(props.item.frames??[]).map(frame=>frame.media?.src??'').join('|')],()=>{
 failed.value={}
 videosReady.value=false
 observeVideo()
})
onBeforeUnmount(stopObserver)
</script>

<template>
 <article ref="root" class="cc-card" :class="[`kind-${item.kind}`,`tone-${item.statusTone}`,{'is-selected':selected,'has-media':hasCover,'is-rejected':isRejected,'has-related-media':isRelatedShot}]" :data-preview-origin="item.mediaOrigin??undefined" :data-related-shot="isRelatedShot?'true':undefined" :title="characterTitle" :aria-label="`${kindLabel}：${item.title}`">
  <div v-if="isStackKind&&hasStack" class="cc-stack" :data-count="stackMedia.length" aria-hidden="true">
   <div v-for="media in stackMedia" :key="media.src" class="cc-stack-item">
    <img v-if="media.kind==='image'" :src="media.src" alt="" loading="lazy" decoding="async" draggable="false" @error="markFailed(media.src)">
    <video v-else-if="videosReady" class="cc-media-el" :src="videoSrc(media.src)" muted playsinline preload="metadata" aria-hidden="true" @error="markFailed(media.src)"></video>
    <span v-else class="cc-media-pending" aria-hidden="true"></span>
   </div>
  </div>

  <div v-else-if="hasMedia&&primary" class="cc-media-bg">
   <AnimaticFrame v-if="primary.frameMs!=null" :src="primary.src" :frame-ms="primary.frameMs" :alt="primary.alt"/>
   <img v-else-if="primary.kind==='image'" :src="primary.src" :alt="primary.alt" loading="lazy" decoding="async" draggable="false" @error="markFailed(primary.src)">
   <video v-else-if="videosReady" class="cc-media-el" :src="videoSrc(primary.src)" muted playsinline preload="metadata" :aria-label="primary.alt" @error="markFailed(primary.src)"></video>
   <span v-else class="cc-media-pending" aria-hidden="true"></span>
  </div>

  <div v-else-if="hasFrames" class="cc-preview cc-preview-frames">
   <div class="cc-frames" :data-count="frames.length">
    <div v-for="(frame,index) in frames" :key="`${index}-${frame.label}`" class="cc-frame" :class="{'has-origin':!!frame.originLabel}">
     <AnimaticFrame v-if="frame.media&&frame.media.frameMs!=null" :src="frame.media.src" :frame-ms="frame.media.frameMs" :alt="frame.media.alt"/>
     <img v-else-if="frame.media&&frame.media.kind==='image'" :src="frame.media.src" :alt="`${frame.label} 镜头预览`" loading="lazy" decoding="async" draggable="false" @error="failMedia(frame.media)">
     <video v-else-if="frame.media&&frame.media.kind==='video'&&videosReady" class="cc-media-el" :src="videoSrc(frame.media.src)" muted playsinline preload="metadata" :aria-label="`${frame.label} 镜头预览`" @error="failMedia(frame.media)"></video>
     <span v-else-if="frame.media&&frame.media.kind==='video'" class="cc-media-pending" aria-hidden="true"></span>
     <svg v-else class="cc-frame-art" viewBox="0 0 80 46" aria-hidden="true">
      <rect x="15" y="7" width="50" height="32" rx="4"/>
      <path d="M23 31l9-9 6 6 4-4 8 7"/>
      <circle cx="54" cy="15" r="2.4"/>
     </svg>
     <span v-if="frame.failed" class="cc-frame-fail">载入失败</span>
     <span class="cc-frame-label">{{ frame.label }}</span>
     <span v-if="frame.originLabel" class="cc-frame-origin">{{ frame.originLabel }}</span>
    </div>
   </div>
  </div>

  <div v-else-if="showsPanel" class="cc-preview cc-preview-panel">
   <div class="cc-panel" :class="`cc-panel-${item.kind}`">
    <svg v-if="item.kind==='spoken'" class="cc-wave" viewBox="0 0 76 12" aria-hidden="true">
     <path d="M2 7v-2M7 9V3M12 10V2M17 8V4M22 11V1M27 9V3M32 7V5M37 10V2M42 8V4M47 11V1M52 9V3M57 7V5M62 10V2M67 8V4M72 7v-2"/>
    </svg>
    <p v-for="(line,index) in visibleLines" :key="index" class="cc-line">
     <span v-if="line.lead" class="cc-lead">{{ line.lead }}</span><span class="cc-line-text">{{ line.text }}</span>
    </p>
    <span v-if="item.kind==='shot'&&hint" class="cc-panel-hint" :class="{'is-fail':mediaFailed}">{{ hint }}</span>
   </div>
  </div>

  <div v-else class="cc-preview cc-preview-empty">
   <svg v-if="item.kind==='script'" class="cc-illo" viewBox="0 0 140 72" aria-hidden="true">
    <rect x="38" y="7" width="50" height="58" rx="5" fill="var(--accent-soft)" stroke="currentColor" stroke-width="1.6"/>
    <path d="M74 7l14 14H80a6 6 0 0 1-6-6V7Z" fill="rgba(16,17,21,.45)" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/>
    <path d="M47 29h20M47 37h30M47 45h24M47 53h15" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" opacity=".8"/>
    <path d="M98 44c6-9 14-15 25-18-2 10-9 18-19 23l-8 2 2-7Z" fill="var(--accent-soft)" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/>
    <path d="M98 51l7-7M22 16h9M18 24h13M24 56h10" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" opacity=".45"/>
   </svg>
   <svg v-else-if="item.kind==='spoken'" class="cc-illo" viewBox="0 0 140 72" aria-hidden="true">
    <path d="M18 12h58a10 10 0 0 1 10 10v15a10 10 0 0 1-10 10H48L34 59V47H18a10 10 0 0 1-10-10V22a10 10 0 0 1 10-10Z" fill="var(--accent-soft)" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/>
    <path d="M23 33v-5M30 36V25M37 39V22M44 35V26M51 38V23M58 34V27M65 33v-5" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/>
    <rect x="98" y="14" width="14" height="24" rx="7" fill="none" stroke="currentColor" stroke-width="1.6"/>
    <path d="M92 32c0 8 6 13 13 13s13-5 13-13M105 45v9M97 54h16" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/>
    <circle cx="28" cy="55" r="2" fill="currentColor" opacity=".45"/>
    <circle cx="37" cy="59" r="1.5" fill="currentColor" opacity=".3"/>
   </svg>
   <svg v-else-if="item.kind==='storyboard'" class="cc-illo" viewBox="0 0 140 72" aria-hidden="true">
    <rect x="16" y="24" width="50" height="34" rx="5" fill="rgba(16,17,21,.35)" stroke="currentColor" stroke-width="1.5" opacity=".5"/>
    <rect x="44" y="12" width="52" height="36" rx="5" fill="#1b1d23" stroke="currentColor" stroke-width="1.6"/>
    <path d="M52 40l9-10 7 7 5-5 10 8" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" opacity=".75"/>
    <circle cx="82" cy="23" r="3" stroke="currentColor" stroke-width="1.4" opacity=".75"/>
    <rect x="74" y="24" width="52" height="36" rx="5" fill="var(--accent-soft)" stroke="currentColor" stroke-width="1.6"/>
    <path d="M83 52l10-11 7 7 5-5 11 9" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/>
    <circle cx="113" cy="35" r="3.2" stroke="currentColor" stroke-width="1.4"/>
    <path d="M38 10l7-5h13" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" opacity=".5"/>
   </svg>
   <svg v-else-if="item.kind==='cast'" class="cc-illo" viewBox="0 0 140 72" aria-hidden="true">
    <g transform="rotate(-8 42 39)">
     <rect x="24" y="15" width="36" height="48" rx="6" fill="rgba(16,17,21,.35)" stroke="currentColor" stroke-width="1.5" opacity=".6"/>
     <circle cx="42" cy="30" r="5" stroke="currentColor" stroke-width="1.5" opacity=".7"/>
     <path d="M32 52c2-7 6-10 10-10s8 3 10 10" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" opacity=".7"/>
    </g>
    <rect x="46" y="9" width="38" height="52" rx="6" fill="#1b1d23" stroke="currentColor" stroke-width="1.6"/>
    <circle cx="65" cy="27" r="6" stroke="currentColor" stroke-width="1.5"/>
    <path d="M53 50c2-8 7-11 12-11s10 3 12 11" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/>
    <g transform="rotate(8 93 40)">
     <rect x="74" y="15" width="38" height="50" rx="6" fill="var(--accent-soft)" stroke="currentColor" stroke-width="1.6"/>
     <circle cx="93" cy="32" r="5.5" stroke="currentColor" stroke-width="1.5"/>
     <path d="M82 54c2-7 6-10 11-10s9 3 11 10" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/>
    </g>
    <path d="M34 10h8M104 8l3 6" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" opacity=".5"/>
   </svg>
   <svg v-else-if="item.kind==='lottery'" class="cc-illo" viewBox="0 0 140 72" aria-hidden="true">
    <g transform="rotate(-12 44 38)">
     <rect x="22" y="22" width="44" height="32" rx="5" fill="rgba(16,17,21,.35)" stroke="currentColor" stroke-width="1.5" opacity=".6"/>
    </g>
    <g transform="rotate(12 96 38)">
     <rect x="76" y="22" width="44" height="32" rx="5" fill="rgba(16,17,21,.35)" stroke="currentColor" stroke-width="1.5" opacity=".6"/>
    </g>
    <rect x="48" y="16" width="46" height="36" rx="5" fill="var(--accent-soft)" stroke="currentColor" stroke-width="1.6"/>
    <path d="M57 42l9-9 6 6 5-4 8 7" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/>
    <circle cx="82" cy="26" r="2.8" stroke="currentColor" stroke-width="1.4"/>
    <path d="M120 8l2.2 5.8 5.8 2.2-5.8 2.2L120 24l-2.2-5.8-5.8-2.2 5.8-2.2Z" fill="#1b1d23" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"/>
    <path d="M22 12l1.6 4 4 1.6-4 1.6L22 23l-1.6-3.8-4-1.6 4-1.6Z" stroke="currentColor" stroke-width="1.3" opacity=".6"/>
   </svg>
   <svg v-else-if="item.kind==='shot'" class="cc-illo" viewBox="0 0 140 72" aria-hidden="true">
    <path d="M36 12h-8v8M104 12h8v8M36 60h-8v-8M104 60h8v-8" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" opacity=".55"/>
    <rect x="34" y="14" width="72" height="44" rx="6" fill="var(--accent-soft)" stroke="currentColor" stroke-width="1.6"/>
    <path d="M45 47l12-13 8 8 6-6 12 11" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/>
    <circle cx="88" cy="27" r="4" stroke="currentColor" stroke-width="1.5"/>
    <path d="M16 26h8M16 36h10M16 46h7" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" opacity=".4"/>
   </svg>
   <div v-else-if="item.kind==='character'" class="cc-character-placeholder" :class="{'is-pending':isPendingCharacter}">
    <div class="cc-portrait-stage" aria-hidden="true">
     <span class="cc-portrait-beam"></span>
     <span class="cc-portrait-mono">{{ characterMonogram }}</span>
     <svg class="cc-portrait-figure" viewBox="0 0 120 60">
      <path class="cc-portrait-frame" d="M8 15V8h7M112 15V8h-7M8 45v7h7M112 45v7h-7"/>
      <circle class="cc-portrait-halo" cx="60" cy="23" r="15"/>
      <circle class="cc-portrait-head" cx="60" cy="23" r="8.5"/>
      <path class="cc-portrait-bust" d="M37 55c3-12 11-18 23-18s20 6 23 18"/>
      <path class="cc-portrait-rim" d="M51.5 20c1.5-4.5 4.7-7.2 8.5-7.2s7 2.7 8.5 7.2"/>
      <path class="cc-portrait-ticks" d="M15 24h5M15 30h8M15 36h4M99 24h6M97 30h8M101 36h4"/>
     </svg>
     <span class="cc-portrait-grain"></span>
    </div>
    <div class="cc-character-placeholder-foot">
     <span class="cc-character-state">{{ isPendingCharacter?'待选型':'待补视图' }}</span>
     <span v-if="hint" class="cc-hint">{{ hint }}</span>
    </div>
   </div>
   <svg v-else-if="item.kind==='need'" class="cc-illo" viewBox="0 0 140 72" aria-hidden="true">
    <rect x="26" y="12" width="76" height="48" rx="7" fill="var(--accent-soft)" stroke="currentColor" stroke-width="1.6"/>
    <circle cx="46" cy="28" r="4" stroke="currentColor" stroke-width="1.5"/>
    <path d="M36 48l12-13 8 8 7-6 10 11" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/>
    <circle cx="108" cy="46" r="11" fill="var(--accent-soft)" stroke="currentColor" stroke-width="1.6"/>
    <path d="M108 41v10M103 46h10" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/>
   </svg>
   <svg v-else-if="item.kind==='batch'" class="cc-illo" viewBox="0 0 140 72" aria-hidden="true">
    <rect x="42" y="8" width="56" height="22" rx="5" stroke="currentColor" stroke-width="1.5" opacity=".45"/>
    <rect x="34" y="20" width="62" height="24" rx="5" fill="rgba(16,17,21,.35)" stroke="currentColor" stroke-width="1.5" opacity=".7"/>
    <rect x="26" y="32" width="68" height="28" rx="6" fill="var(--accent-soft)" stroke="currentColor" stroke-width="1.6"/>
    <path d="M37 46h20M37 52h32" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" opacity=".8"/>
    <path d="M104 24l4 8M112 40h-6" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" opacity=".45"/>
   </svg>
   <svg v-else class="cc-illo" viewBox="0 0 140 72" aria-hidden="true">
    <g transform="rotate(-7 52 38)">
     <rect x="30" y="18" width="46" height="38" rx="6" fill="rgba(16,17,21,.35)" stroke="currentColor" stroke-width="1.5" opacity=".6"/>
    </g>
    <rect x="48" y="16" width="50" height="40" rx="6" fill="var(--accent-soft)" stroke="currentColor" stroke-width="1.6"/>
    <path d="M58 45l10-11 7 7 5-5 9 9" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/>
    <circle cx="84" cy="27" r="3.2" stroke="currentColor" stroke-width="1.4"/>
    <path d="M114 25l9 9-3 3-9-9v-4h3Z" fill="#1b1d23" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"/>
   </svg>
   <span v-if="hint" class="cc-hint">{{ hint }}</span>
  </div>

  <span v-if="isRelatedShot&&hasMedia" class="cc-related-tag">关联镜头</span>

  <header class="cc-head">
   <span class="cc-kind"><component :is="kindIcon" :size="13" :stroke-width="2" aria-hidden="true"/><span>{{ kindLabel }}</span></span>
   <span class="cc-status"><i class="cc-dot" aria-hidden="true"></i><span class="cc-status-text">{{ item.statusLabel }}</span></span>
  </header>

  <footer class="cc-foot">
   <div class="cc-title-row">
    <h3 class="cc-title">{{ item.title }}</h3>
    <span v-if="showOrigin" class="cc-origin" :data-origin="item.mediaOrigin">{{ item.mediaOriginLabel }}</span>
    <span v-if="showBadge" class="cc-badge">{{ item.badge }}</span>
   </div>
   <p class="cc-subtitle" :title="characterTitle">{{ displaySubtitle }}</p>
  </footer>
 </article>
</template>

<style scoped>
.cc-card{
 --accent:#a4a9b6;--accent-soft:rgba(164,169,182,.12);--accent-line:rgba(164,169,182,.28);--accent-glow:rgba(164,169,182,.1);
 position:relative;display:block;flex:none;width:260px;height:196px;box-sizing:border-box;overflow:hidden;
 border-radius:14px;border:1px solid #33363f;color:#f4f5f7;
 font-family:-apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Hiragino Sans GB","Microsoft YaHei","Noto Sans CJK SC",sans-serif;
 background:radial-gradient(120% 100% at 0% 0%,var(--accent-glow),transparent 58%),linear-gradient(158deg,#20232b 0%,#1b1d23 52%,#171920 100%);
 box-shadow:0 10px 24px -18px rgba(0,0,0,.9),inset 0 1px 0 rgba(255,255,255,.045);
 user-select:none;-webkit-user-select:none;contain:layout paint style;
 transition:border-color .16s ease,box-shadow .16s ease;
}
.cc-card *,.cc-card *::before,.cc-card *::after{box-sizing:border-box}
.cc-card > *{pointer-events:none}
.cc-card.kind-script{--accent:#a78bfa;--accent-soft:rgba(167,139,250,.14);--accent-line:rgba(167,139,250,.34);--accent-glow:rgba(167,139,250,.15)}
.cc-card.kind-spoken{--accent:#c896ff;--accent-soft:rgba(200,150,255,.13);--accent-line:rgba(200,150,255,.32);--accent-glow:rgba(200,150,255,.13)}
.cc-card.kind-storyboard,.cc-card.kind-shot{--accent:#f2b36b;--accent-soft:rgba(242,179,107,.13);--accent-line:rgba(242,179,107,.32);--accent-glow:rgba(242,179,107,.12)}
.cc-card.kind-cast,.cc-card.kind-character{--accent:#7cb8ff;--accent-soft:rgba(124,184,255,.14);--accent-line:rgba(124,184,255,.32);--accent-glow:rgba(124,184,255,.13)}
.cc-card.kind-lottery,.cc-card.kind-need,.cc-card.kind-batch,.cc-card.kind-candidate{--accent:#62e6d1;--accent-soft:rgba(98,230,209,.12);--accent-line:rgba(98,230,209,.3);--accent-glow:rgba(98,230,209,.11)}
.cc-card.is-selected{border-color:#62e6d1;box-shadow:0 14px 28px -18px rgba(0,0,0,.95),inset 0 0 0 1px rgba(98,230,209,.32)}
.cc-card.has-media{background:#0e1014}
.cc-card.has-media::before{content:'';position:absolute;top:0;left:0;right:0;height:66px;z-index:3;pointer-events:none;background:linear-gradient(180deg,rgba(12,13,17,.74),rgba(12,13,17,0))}

.cc-media-bg{position:absolute;inset:0;z-index:1;background:#0e1014}
.cc-media-el,.cc-media-bg img,.cc-stack-item img,.cc-stack-item video,.cc-frame img,.cc-frame video{display:block;width:100%;height:100%;object-fit:cover}
.cc-media-pending{display:block;width:100%;height:100%;background:linear-gradient(135deg,#1d2028,#12141a)}
.cc-card.kind-shot.has-media{background:#0b0c10}
.cc-card.kind-shot.has-media .cc-media-bg img,.cc-card.kind-shot.has-media .cc-media-bg video{object-fit:contain;background:#0b0c10}

.cc-stack{position:absolute;top:38px;left:12px;right:12px;bottom:64px;z-index:2}
.cc-stack-item{position:absolute;top:50%;left:50%;width:140px;height:76px;margin:-38px 0 0 -70px;border-radius:9px;overflow:hidden;background:#12141a;border:1px solid rgba(255,255,255,.16);box-shadow:0 10px 20px -10px rgba(0,0,0,.95)}
.cc-stack[data-count="1"] .cc-stack-item{width:172px;height:86px;margin:-43px 0 0 -86px}
.cc-stack[data-count="2"] .cc-stack-item:nth-child(1){transform:translate(-20px,-4px) rotate(-5deg)}
.cc-stack[data-count="2"] .cc-stack-item:nth-child(2){transform:translate(20px,5px) rotate(5deg)}
.cc-stack[data-count="3"] .cc-stack-item:nth-child(1){transform:translate(-28px,-4px) rotate(-6deg)}
.cc-stack[data-count="3"] .cc-stack-item:nth-child(2){transform:translate(0,-3px) rotate(0deg);z-index:2}
.cc-stack[data-count="3"] .cc-stack-item:nth-child(3){transform:translate(28px,5px) rotate(6deg)}

.cc-preview{position:absolute;top:38px;left:12px;right:12px;bottom:64px;z-index:2;display:flex;align-items:center;justify-content:center;min-width:0}

.cc-preview-frames{align-items:center}
.cc-frames{display:grid;gap:6px;width:100%;align-items:center}
.cc-frames[data-count="1"]{grid-template-columns:minmax(0,160px);justify-content:center}
.cc-frames[data-count="2"]{grid-template-columns:repeat(2,minmax(0,1fr))}
.cc-frames[data-count="3"]{grid-template-columns:repeat(3,minmax(0,1fr))}
.cc-frame{position:relative;overflow:hidden;border-radius:7px;background:#0e1014;border:1px solid rgba(255,255,255,.1);aspect-ratio:16/10}
.cc-frame img,.cc-frame video{object-fit:contain;background:#0e1014}
.cc-frames[data-count="1"] .cc-frame{aspect-ratio:16/9}
.cc-frames[data-count="3"] .cc-frame{aspect-ratio:16/11}
.cc-frame-art{position:absolute;inset:0;width:100%;height:100%;padding:5px;color:var(--accent);fill:none;stroke:currentColor;stroke-width:1.6;stroke-linecap:round;stroke-linejoin:round;opacity:.72}
.cc-frame-label{position:absolute;left:4px;bottom:4px;z-index:1;max-width:calc(100% - 8px);padding:1px 4px;border-radius:4px;background:rgba(16,17,21,.74);font-size:9px;font-weight:600;line-height:1.45;color:#eef0f4;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.cc-frame.has-origin .cc-frame-label{max-width:46%}
.cc-frame-origin{position:absolute;right:4px;bottom:4px;z-index:1;max-width:50%;padding:1px 4px;border-radius:4px;background:rgba(12,13,17,.8);font-size:8.5px;font-weight:600;line-height:1.45;color:#8ef0e3;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.cc-frame-fail{position:absolute;left:0;right:0;top:50%;transform:translateY(-50%);z-index:1;padding:2px 0;text-align:center;background:rgba(12,13,17,.62);font-size:9px;font-weight:600;line-height:1.3;color:#f6bcbc}

.cc-preview-panel{align-items:stretch}
.cc-panel{position:relative;display:flex;flex-direction:column;justify-content:center;gap:4px;width:100%;height:100%;padding:8px 10px 8px 12px;border-radius:9px;overflow:hidden;background:linear-gradient(155deg,rgba(255,255,255,.055),rgba(255,255,255,.02));border:1px solid rgba(255,255,255,.07)}
.cc-panel-script{padding-left:14px;border-color:var(--accent-line);background:linear-gradient(155deg,rgba(167,139,250,.15),rgba(27,29,35,.5) 55%,rgba(23,25,32,.72))}
.cc-panel-script::before,.cc-panel-shot::before{content:'';position:absolute;left:0;top:0;bottom:0;width:3px;background:var(--accent);opacity:.85}
.cc-panel-script::after{content:'';position:absolute;top:0;right:0;border-top:11px solid rgba(167,139,250,.3);border-left:11px solid transparent}
.cc-panel-spoken{border-color:var(--accent-line);background:linear-gradient(155deg,rgba(200,150,255,.14),rgba(27,29,35,.5) 58%,rgba(23,25,32,.72))}
.cc-panel-storyboard{border-color:var(--accent-line);background:linear-gradient(155deg,rgba(242,179,107,.13),rgba(27,29,35,.5) 58%,rgba(23,25,32,.72))}
.cc-panel-shot{border-color:var(--accent-line);background:linear-gradient(155deg,rgba(242,179,107,.12),rgba(27,29,35,.5) 58%,rgba(23,25,32,.72))}
.cc-panel-need,.cc-panel-batch{border-color:var(--accent-line);background:linear-gradient(155deg,rgba(98,230,209,.1),rgba(27,29,35,.5) 58%,rgba(23,25,32,.72))}
.cc-wave{flex:none;width:76px;height:12px;margin-bottom:1px;color:var(--accent);fill:none;stroke:currentColor;stroke-width:2.2;stroke-linecap:round;opacity:.72}
.cc-line{margin:0;display:flex;gap:5px;min-width:0;font-size:10.5px;line-height:1.55;color:#dfe2ea;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.cc-lead{flex:none;max-width:44%;color:var(--accent);font-weight:650;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.cc-line-text{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.cc-panel-need .cc-line,.cc-panel-batch .cc-line{display:-webkit-box;-webkit-line-clamp:3;-webkit-box-orient:vertical;white-space:normal;overflow:hidden;line-height:1.62}
.cc-panel-hint{align-self:flex-start;flex:none;margin-top:2px;padding:2px 6px;border-radius:5px;background:rgba(242,179,107,.14);border:1px solid rgba(242,179,107,.3);font-size:9.5px;font-weight:600;line-height:1.25;color:#f4c88f;white-space:nowrap}
.cc-panel-hint.is-fail{background:rgba(240,138,138,.14);border-color:rgba(240,138,138,.32);color:#f6bcbc}
.cc-panel-need .cc-line-text,.cc-panel-batch .cc-line-text,.cc-panel-storyboard .cc-line-text{white-space:normal;overflow:visible;text-overflow:clip}
.cc-panel-shot .cc-line{display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;white-space:normal;overflow:hidden;line-height:1.6}
.cc-panel-shot .cc-line-text{white-space:normal;overflow:visible;text-overflow:clip}

.cc-preview-empty{flex-direction:column;gap:4px;color:var(--accent)}
.cc-illo{display:block;width:132px;height:auto;max-height:58px;color:var(--accent);overflow:visible;filter:drop-shadow(0 6px 12px rgba(0,0,0,.35))}
.cc-hint{display:inline-flex;align-items:center;height:20px;max-width:100%;padding:0 8px;border-radius:999px;background:rgba(16,17,21,.62);border:1px solid rgba(255,255,255,.08);font-size:10px;line-height:1;color:#b9bec9;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}

.cc-character-placeholder{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:5px;width:100%;height:100%;min-width:0}
.cc-portrait-stage{position:relative;flex:none;width:100%;height:62px;border-radius:9px;overflow:hidden;border:1px solid rgba(124,184,255,.2);background:radial-gradient(120% 150% at 50% 0%,rgba(124,184,255,.16),transparent 58%),linear-gradient(160deg,#1b2230 0%,#121620 55%,#0b0e14 100%);box-shadow:inset 0 1px 0 rgba(255,255,255,.05),0 8px 16px -12px rgba(0,0,0,.9)}
.cc-portrait-stage::before{content:'';position:absolute;inset:0;z-index:1;pointer-events:none;background:repeating-linear-gradient(180deg,rgba(255,255,255,.045) 0 1px,transparent 1px 3px);opacity:.5}
.cc-portrait-beam{position:absolute;left:50%;top:-24px;width:104px;height:84px;transform:translateX(-50%);background:radial-gradient(50% 50% at 50% 50%,rgba(124,184,255,.3),transparent 70%);filter:blur(1px)}
.cc-portrait-mono{position:absolute;right:12px;top:50%;transform:translateY(-54%);font-family:Georgia,"Times New Roman",serif;font-size:38px;font-weight:700;line-height:1;color:rgba(124,184,255,.17);text-shadow:0 1px 0 rgba(255,255,255,.06);pointer-events:none}
.cc-portrait-figure{position:relative;z-index:2;display:block;width:112px;height:100%;margin:0 auto;fill:none;stroke:#9cc6ff;stroke-width:1.4;stroke-linecap:round;stroke-linejoin:round;filter:drop-shadow(0 4px 8px rgba(0,0,0,.45))}
.cc-portrait-frame{opacity:.38;stroke-width:1.2}
.cc-portrait-halo{fill:rgba(124,184,255,.07);stroke:rgba(124,184,255,.32);stroke-dasharray:3 4;stroke-width:1}
.cc-portrait-head,.cc-portrait-bust{fill:rgba(15,21,32,.88);stroke-width:1.5}
.cc-portrait-rim{opacity:.85;stroke:#cfe4ff;stroke-width:1.2}
.cc-portrait-ticks{opacity:.4;stroke-width:1.1}
.cc-portrait-grain{position:absolute;inset:0;z-index:2;pointer-events:none;background:radial-gradient(90% 120% at 50% 110%,rgba(0,0,0,.55),transparent 55%)}
.cc-character-placeholder.is-pending .cc-portrait-stage{border-color:rgba(242,179,107,.3);background:radial-gradient(120% 150% at 50% 0%,rgba(242,179,107,.14),transparent 58%),linear-gradient(160deg,#24202a 0%,#16151d 55%,#0b0c11 100%)}
.cc-character-placeholder.is-pending .cc-portrait-beam{background:radial-gradient(50% 50% at 50% 50%,rgba(242,179,107,.26),transparent 70%)}
.cc-character-placeholder.is-pending .cc-portrait-mono{color:rgba(242,179,107,.17)}
.cc-character-placeholder.is-pending .cc-portrait-figure{stroke:#f2c99f}
.cc-character-placeholder.is-pending .cc-portrait-rim{stroke:#ffe4c2}
.cc-character-placeholder.is-pending .cc-portrait-halo{fill:rgba(242,179,107,.06);stroke:rgba(242,179,107,.32)}
.cc-character-placeholder-foot{display:flex;align-items:center;justify-content:center;gap:5px;width:100%;min-width:0}
.cc-character-state{flex:none;display:inline-flex;align-items:center;height:20px;padding:0 7px;border-radius:999px;background:rgba(16,17,21,.62);border:1px solid rgba(124,184,255,.28);font-size:9.5px;font-weight:650;line-height:1;letter-spacing:.03em;color:#dbeaff;white-space:nowrap}
.cc-character-placeholder.is-pending .cc-character-state{background:rgba(242,179,107,.14);border-color:rgba(242,179,107,.36);color:#f6d0a0}
.cc-character-placeholder-foot .cc-hint{flex:0 1 auto;min-width:0}

.cc-related-tag{position:absolute;top:39px;right:12px;z-index:4;display:inline-flex;align-items:center;height:19px;padding:0 7px;border-radius:5px;background:rgba(12,13,17,.84);border:1px solid rgba(242,179,107,.48);font-size:9.5px;font-weight:650;letter-spacing:.04em;line-height:1;color:#f6d0a0;backdrop-filter:blur(6px);box-shadow:0 5px 12px -8px rgba(0,0,0,.9);pointer-events:none}

.cc-head{position:absolute;top:10px;left:10px;right:10px;z-index:5;display:flex;align-items:center;justify-content:space-between;gap:8px;pointer-events:none}
.cc-kind{display:inline-flex;align-items:center;gap:5px;flex:none;height:22px;padding:0 8px 0 6px;border-radius:7px;background:rgba(16,17,21,.72);border:1px solid rgba(255,255,255,.08);font-size:10.5px;font-weight:600;letter-spacing:.02em;line-height:1;color:#eef0f4;backdrop-filter:blur(6px)}
.cc-kind svg{flex:none;color:var(--accent)}
.cc-status{display:inline-flex;align-items:center;gap:5px;min-width:0;max-width:118px;height:22px;padding:0 8px;border-radius:999px;background:rgba(16,17,21,.72);border:1px solid rgba(255,255,255,.07);font-size:10.5px;line-height:1;color:#c6cad6;backdrop-filter:blur(6px)}
.cc-status-text{min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.cc-dot{flex:none;width:6px;height:6px;border-radius:50%;background:#8b90a0}
.tone-mint .cc-dot{background:#62e6d1;box-shadow:0 0 0 3px rgba(98,230,209,.15)}
.tone-mint .cc-status{color:#d9fbf6}
.tone-amber .cc-dot{background:#f2b36b}
.tone-violet .cc-dot{background:#b79cff}
.tone-blue .cc-dot{background:#7cb8ff}
.tone-blue .cc-status{color:#dbeaff}
.tone-danger .cc-dot{background:#f08a8a}
.tone-danger .cc-status{color:#f6bcbc;border-color:rgba(240,138,138,.3)}
.tone-muted .cc-dot{background:#5f6472}

.cc-foot{position:absolute;left:0;right:0;bottom:0;z-index:5;padding:16px 12px 10px;pointer-events:none;background:linear-gradient(180deg,rgba(16,17,21,0) 0%,rgba(16,17,21,.78) 40%,rgba(16,17,21,.95) 100%)}
.cc-card.has-media .cc-foot{padding-top:22px;background:linear-gradient(180deg,rgba(12,13,17,0) 0%,rgba(12,13,17,.8) 26%,rgba(12,13,17,.96) 54%,rgba(12,13,17,.98) 100%)}
.cc-title-row{display:flex;align-items:center;gap:6px;min-width:0}
.cc-title{flex:1 1 auto;min-width:0;margin:0;font-size:13.5px;font-weight:650;line-height:1.3;letter-spacing:.01em;color:#f4f5f7;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.cc-badge{flex:none;max-width:88px;padding:4px 6px;border-radius:6px;background:var(--accent-soft);border:1px solid var(--accent-line);font-size:10px;font-weight:600;line-height:1;color:var(--accent);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.cc-origin{flex:none;max-width:84px;padding:3px 6px;border-radius:6px;background:rgba(98,230,209,.13);border:1px solid rgba(98,230,209,.3);font-size:9.5px;font-weight:650;line-height:1;color:#a9f6eb;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.cc-origin[data-origin="manual"]{background:#62e6d1;border-color:#62e6d1;color:#0c1615}
.cc-origin[data-origin="adopted"]{background:rgba(124,184,255,.16);border-color:rgba(124,184,255,.36);color:#cfe4ff}
.cc-origin[data-origin="reference"]{background:rgba(167,139,250,.15);border-color:rgba(167,139,250,.36);color:#ddd0ff}
.cc-origin[data-origin="animatic"]{background:rgba(242,179,107,.16);border-color:rgba(242,179,107,.36);color:#f6d0a0}
.cc-subtitle{margin:3px 0 0;font-size:11px;line-height:1.35;color:#a4a9b6;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}

.cc-card.is-rejected .cc-media-bg img,.cc-card.is-rejected .cc-media-bg video{filter:grayscale(.72) brightness(.62)}

@media (prefers-reduced-motion:reduce){
 .cc-card{transition:none}
}
</style>
