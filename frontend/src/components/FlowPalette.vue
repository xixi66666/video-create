<script setup lang="ts">
import {computed,ref} from 'vue'
import Icon from './Icon.vue'
import type {WorkflowComponent} from '../lib/workflows'

const props=defineProps<{components:WorkflowComponent[];usedComponentIds?:string[];disabled?:boolean}>()
const emit=defineEmits<{add:[componentId:string]}>()
const query=ref('')
const kindNames:Record<string,string>={INPUT:'输入材料',PROGRAM:'专业计算',REVIEW:'人工审核',NODE:'制作节点'}
const kindOrder=['INPUT','PROGRAM','REVIEW','NODE']
const filtered=computed(()=>{
 const q=query.value.trim().toLowerCase()
 return props.components.filter(c=>!q||[c.name,c.id,c.category,c.description,c.nodeId,c.output].join(' ').toLowerCase().includes(q))
})
const groups=computed(()=>{
 const map=new Map<string,WorkflowComponent[]>()
 for(const c of filtered.value){const key=c.category||kindNames[c.kind]||'其他';const list=map.get(key)??[];list.push(c);map.set(key,list)}
 return [...map.entries()].map(([category,items])=>({category,items:items.sort((a,b)=>kindOrder.indexOf(a.kind)-kindOrder.indexOf(b.kind)||a.name.localeCompare(b.name,'zh-CN'))}))
})
const usedCount=(id:string)=>(props.usedComponentIds??[]).filter(x=>x===id).length
function purposeOf(component:WorkflowComponent){
 if(component.kind==='NODE')return component.output.replace(/（[^）]*）/g,'').trim()
 const first=component.description.split(/[；;。]/)[0]?.trim()||component.output
 return first.replace(/\s*JSON\s*/g,'数据').replace(/按\s*period\s*计算/g,'按周期计算')
}
function dragStart(e:DragEvent,component:WorkflowComponent){if(props.disabled)return;e.dataTransfer?.setData('application/x-workflow-component',component.id);if(e.dataTransfer)e.dataTransfer.effectAllowed='copy'}
function add(component:WorkflowComponent){if(props.disabled)return;emit('add',component.id)}
</script>
<template>
 <aside class="flow-palette" aria-label="组件库">
  <div class="palette-head">
   <div><h2>组件库</h2><small>{{components.length}} 个组件 · 点击即可添加到画布</small></div>
   <Icon name="Shapes" :size="19"/>
  </div>
  <label class="palette-search"><Icon name="Search" :size="15"/><input v-model="query" placeholder="搜索组件或分类" aria-label="搜索组件库"></label>
  <div class="palette-scroll">
   <section v-for="group in groups" :key="group.category" class="palette-group">
    <h3>{{group.category}}<span>{{group.items.length}}</span></h3>
    <button v-for="item in group.items" :key="item.id" type="button" class="palette-item" :class="[item.kind.toLowerCase(),{disabled}]" :draggable="!disabled" :disabled="disabled" :aria-label="`添加组件 ${item.name}`" @click="add(item)" @dragstart="dragStart($event,item)">
     <span class="palette-item-top">
      <b>{{item.name}}</b>
      <span class="palette-item-meta"><em v-if="usedCount(item.id)">已用 {{usedCount(item.id)}}</em><code>{{item.nodeId}}</code></span>
     </span>
     <small>{{kindNames[item.kind]}} · {{purposeOf(item)}}</small>
    </button>
   </section>
   <div v-if="!groups.length" class="palette-empty"><Icon name="Search" :size="22"/><p>没有匹配的组件，换个关键词试试。</p></div>
  </div>
 </aside>
</template>
<style scoped>
.flow-palette{display:flex;flex-direction:column;height:100%;min-height:0;min-width:0;border:1px solid #DFE5F0;border-radius:14px;background:#fff;overflow:hidden;box-shadow:0 1px 2px rgba(24,33,61,.04)}
.palette-head{display:flex;align-items:flex-start;justify-content:space-between;gap:10px;padding:15px 15px 10px;color:#5146E5}
.palette-head h2{margin:0;font-size:14px;font-weight:650;color:#18213D;line-height:1.35}
.palette-head small{display:block;margin-top:3px;font-size:12px;line-height:1.5;color:#596781;font-weight:400}
.palette-head>svg{flex:none;margin-top:1px;padding:6px;box-sizing:content-box;width:18px;height:18px;border-radius:9px;background:#EEEDFF;color:#5146E5}
.palette-search{display:flex;align-items:center;gap:7px;min-height:38px;margin:0 12px 10px;padding:0 10px;border:1px solid #D9DEEB;border-radius:10px;background:#F8F9FC;color:#596781;transition:border-color .15s,box-shadow .15s}
.palette-search:focus-within{border-color:#5146E5;background:#fff;box-shadow:0 0 0 3px rgba(81,70,229,.12)}
.palette-search input{width:100%;min-width:0;min-height:36px;padding:4px 0;border:0;background:transparent;color:#18213D;font-size:13px;outline:none;box-shadow:none}
.palette-scroll{flex:1;min-height:0;overflow:auto;padding:0 10px 12px;scrollbar-width:thin}
.palette-group{margin-bottom:10px}
.palette-group h3{display:flex;align-items:center;justify-content:space-between;gap:8px;margin:0;padding:8px 4px 6px;font-size:12px;font-weight:600;letter-spacing:.02em;color:#6B7890}
.palette-group h3 span{display:inline-flex;align-items:center;justify-content:center;min-width:22px;height:20px;padding:0 6px;border-radius:999px;background:#F1F4FA;color:#6B7890;font-size:12px;font-weight:600;font-variant-numeric:tabular-nums}
.palette-item{display:flex;flex-direction:column;gap:4px;width:100%;margin:0 0 7px;padding:10px 11px 10px 12px;border:1px solid #E2E7F1;border-radius:10px;background:#FCFCFE;color:#18213D;text-align:left;cursor:pointer;transition:border-color .15s,background .15s,transform .15s,box-shadow .15s}
.palette-item:hover:not(:disabled){border-color:#BFB9F3;background:#F8F7FF;box-shadow:0 4px 12px -8px rgba(81,70,229,.35);transform:translateY(-1px)}
.palette-item:active:not(:disabled){transform:translateY(0);background:#F1F0FE}
.palette-item:focus-visible{outline:2px solid #5146E5;outline-offset:1px}
.palette-item.disabled,.palette-item:disabled{opacity:.55;cursor:not-allowed}
.palette-item-top{display:flex;align-items:center;justify-content:flex-start;gap:4px 6px;flex-wrap:wrap;min-width:0}
.palette-item-meta{display:inline-flex;align-items:center;gap:5px;flex:none;margin-left:auto;flex-wrap:wrap;justify-content:flex-end}
.palette-item b{flex:1 1 auto;min-width:0;font-size:13px;font-weight:600;line-height:1.4;color:#18213D;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.palette-item code{padding:1px 5px;border-radius:5px;background:#F1F4FA;color:#5D6A84;font-family:ui-monospace,SFMono-Regular,Consolas,monospace;font-size:12px;font-weight:600}
.palette-item em{font-style:normal;padding:1px 5px;border-radius:5px;background:#EEEDFF;color:#5146E5;font-size:12px;font-weight:600;white-space:nowrap}
.palette-item>small{display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;font-size:12px;line-height:1.5;color:#6B7890}
.palette-item.input{border-left:3px solid #2E9C7C}
.palette-item.program{border-left:3px solid #5146E5}
.palette-item.review{border-left:3px solid #D4952B}
.palette-item.node{border-left:3px solid #3A4A6B}
.palette-empty{display:flex;flex-direction:column;align-items:center;gap:8px;padding:28px 10px;color:#8491A8;text-align:center}
.palette-empty p{margin:0;font-size:12px;line-height:1.6;color:#596781}
@media(max-width:1020px){
  .flow-palette{height:auto;max-height:none}
  .palette-scroll{max-height:260px}
  .palette-head{padding:14px 14px 10px}
  .palette-item{padding:11px 12px}
}
@media(max-width:700px){
  .palette-search{min-height:42px}
  .palette-item{min-height:48px}
}
@media(prefers-reduced-motion:reduce){
  .palette-item{transition:none}
}
</style>
