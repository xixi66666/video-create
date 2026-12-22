<script lang="ts">
let scrollLocks=0
let savedBodyOverflow=''
function lockBodyScroll(){
 if(scrollLocks===0)savedBodyOverflow=document.body.style.overflow
 scrollLocks+=1
 document.body.style.overflow='hidden'
}
function unlockBodyScroll(){
 if(scrollLocks<=0)return
 scrollLocks-=1
 if(scrollLocks===0)document.body.style.overflow=savedBodyOverflow
}
</script>

<script setup lang="ts">
import {nextTick,onBeforeUnmount,onMounted,ref} from 'vue'
import {X} from 'lucide-vue-next'

const props=withDefaults(defineProps<{title:string;eyebrow?:string;size?:'compact'|'wide'|'full'}>(),{size:'wide'})
const emit=defineEmits<{close:[]}>()
const root=ref<HTMLElement>(),panel=ref<HTMLElement>()
let previous:HTMLElement|null=null
const focusableSelector='a[href],button:not([disabled]),input:not([disabled]),select:not([disabled]),textarea:not([disabled]),video[controls],[tabindex]:not([tabindex="-1"])'

function items(){
 const container=panel.value
 if(!container)return []
 return Array.from(container.querySelectorAll<HTMLElement>(focusableSelector)).filter(el=>el.getAttribute('aria-hidden')!=='true'&&(el.offsetWidth>0||el.offsetHeight>0||el===document.activeElement))
}

onMounted(async()=>{
 previous=document.activeElement instanceof HTMLElement?document.activeElement:null
 lockBodyScroll()
 window.addEventListener('keydown',onWindowKeydown,true)
 await nextTick()
 const preferred=panel.value?.querySelector<HTMLElement>('[data-autofocus]')
 if(preferred&&!preferred.hasAttribute('disabled')&&preferred.offsetParent!==null)preferred.focus({preventScroll:true})
 else (root.value??panel.value)?.focus({preventScroll:true})
})

onBeforeUnmount(()=>{
 window.removeEventListener('keydown',onWindowKeydown,true)
 unlockBodyScroll()
 const target=previous
 if(target&&target.isConnected)requestAnimationFrame(()=>{if(target.isConnected)target.focus({preventScroll:true})})
})

/** 仅最上层弹层响应键盘：后挂载的 Teleport 层在文档末尾，优先级更高。 */
function isTopLayer(){
 const layers=document.querySelectorAll('[data-visual-layer]')
 return !!root.value&&layers.length>0&&layers[layers.length-1]===root.value
}
function onWindowKeydown(event:KeyboardEvent){
 if(!isTopLayer())return
 const guard=document.querySelector('[role="alertdialog"]')
 if(guard&&!root.value?.contains(guard))return
 if(event.key==='Escape'){
  event.preventDefault();event.stopPropagation();emit('close');return
 }
 if(event.key!=='Tab')return
 const list=items()
 if(!list.length){event.preventDefault();root.value?.focus();return}
 const first=list[0],last=list[list.length-1],active=document.activeElement
 if(!panel.value?.contains(active)){event.preventDefault();(event.shiftKey?last:first).focus();return}
 if(event.shiftKey&&active===first){event.preventDefault();last.focus()}
 else if(!event.shiftKey&&active===last){event.preventDefault();first.focus()}
}
</script>

<template>
 <Teleport to="body">
  <div ref="root" :class="['visual-layer',`is-${props.size}`]" role="dialog" aria-modal="true" :aria-label="props.title" tabindex="-1" data-visual-layer @keydown.stop @mousedown.self="emit('close')">
   <div ref="panel" class="visual-layer-panel">
    <header class="visual-layer-head">
     <div class="visual-layer-titles">
      <span v-if="props.eyebrow" class="visual-layer-eyebrow">{{props.eyebrow}}</span>
      <h2>{{props.title}}</h2>
     </div>
     <div class="visual-layer-head-actions">
      <slot name="actions"/>
      <button type="button" class="visual-layer-close" aria-label="关闭" @click="emit('close')"><X :size="18" aria-hidden="true"/></button>
     </div>
    </header>
    <div class="visual-layer-body"><slot/></div>
    <footer v-if="$slots.footer" class="visual-layer-foot"><slot name="footer"/></footer>
   </div>
  </div>
 </Teleport>
</template>

<style scoped>
.visual-layer{position:fixed;inset:0;z-index:70;display:flex;align-items:center;justify-content:center;padding:20px;overflow:hidden;background:rgba(7,8,11,.76);backdrop-filter:blur(6px);color:#f4f5f7;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI','PingFang SC','Hiragino Sans GB','Microsoft YaHei',sans-serif;font-size:13px;line-height:1.55;outline:none;box-sizing:border-box}
.visual-layer *,.visual-layer *::before,.visual-layer *::after{box-sizing:border-box}
.visual-layer-panel{display:flex;flex-direction:column;width:min(720px,100%);max-height:calc(100dvh - 40px);min-width:0;overflow:hidden;border:1px solid #33363f;border-radius:16px;background:#1b1d23;box-shadow:0 28px 80px -24px rgba(0,0,0,.82)}
.visual-layer.is-wide .visual-layer-panel{width:min(920px,100%)}
.visual-layer.is-full .visual-layer-panel{width:min(1520px,100%);height:min(940px,calc(100dvh - 40px))}
.visual-layer-head{display:flex;align-items:center;justify-content:space-between;gap:12px;flex:none;min-width:0;padding:14px 16px 14px 20px;border-bottom:1px solid #2a2d36;background:#1b1d23}
.visual-layer-titles{min-width:0}
.visual-layer-eyebrow{display:block;margin-bottom:2px;font-size:11px;line-height:1.4;letter-spacing:.04em;color:#a4a9b6;overflow-wrap:anywhere}
.visual-layer-titles h2{margin:0;font-size:16px;font-weight:650;line-height:1.4;color:#f4f5f7;overflow-wrap:anywhere}
.visual-layer-head-actions{display:flex;align-items:center;gap:8px;flex:none}
.visual-layer-close{display:grid;place-items:center;width:36px;height:36px;padding:0;border:1px solid #33363f;border-radius:10px;background:#121419;color:#f4f5f7;cursor:pointer;transition:background .15s,border-color .15s}
.visual-layer-close:hover{background:#242832;border-color:#454a56}
.visual-layer-close:focus-visible{outline:2px solid #62e6d1;outline-offset:2px}
.visual-layer-body{flex:1;min-height:0;min-width:0;padding:18px 20px 20px;overflow:auto;overscroll-behavior:contain;scrollbar-width:thin;scrollbar-color:#3a3e48 transparent}
.visual-layer-foot{display:flex;justify-content:flex-end;align-items:center;gap:8px;flex:none;flex-wrap:wrap;padding:12px 20px;border-top:1px solid #2a2d36;background:#181a20}
@media(max-width:640px){
 .visual-layer{padding:8px}
 .visual-layer-panel{max-height:calc(100dvh - 16px);border-radius:14px}
 .visual-layer.is-full .visual-layer-panel{height:calc(100dvh - 16px)}
 .visual-layer-head{padding:12px 12px 12px 14px}
 .visual-layer-body{padding:14px}
 .visual-layer-foot{padding:10px 14px}
}
@media(prefers-reduced-motion:reduce){.visual-layer-close{transition:none}}
</style>
