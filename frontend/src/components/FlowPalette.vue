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
.flow-palette{display:flex;flex-direction:column;min-height:0;height:100%;background:#fff;border:1px solid var(--line);border-radius:12px;overflow:hidden}
.palette-head{display:flex;align-items:center;justify-content:space-between;padding:16px 16px 11px;color:#5a6182}
.palette-head h2{font-size:14px;color:#232838}
.palette-head small{display:block;font-size:11px;color:var(--muted);margin-top:4px;line-height:1.5}
.palette-search{display:flex;align-items:center;gap:7px;margin:0 12px 10px;padding:0 10px;border:1px solid var(--line);border-radius:8px;background:#f8f9fc;color:var(--muted);min-height:40px}
.palette-search input{border:0;background:transparent;min-height:36px;padding:4px 0;font-size:12px;outline:none;min-width:0}
.palette-scroll{overflow:auto;padding:0 10px 10px;flex:1;min-height:0;scrollbar-width:thin}
.palette-group{margin-bottom:10px}
.palette-group h3{display:flex;justify-content:space-between;font-size:11px;font-weight:550;color:#778096;padding:8px 4px 6px;letter-spacing:.2px}
.palette-group h3 span{color:#9aa1b3;font-weight:400}
.palette-item{display:flex;flex-direction:column;gap:4px;width:100%;text-align:left;border:1px solid #e4e7f0;background:#fcfcfe;border-radius:9px;padding:10px 11px;margin-bottom:7px;cursor:pointer;transition:border-color .15s,background .15s,transform .15s}
.palette-item:hover:not(:disabled){border-color:#b8bfe0;background:#f7f8ff;transform:translateY(-1px)}
.palette-item:active:not(:disabled){transform:translateY(0);background:#eff1fb}
.palette-item:focus-visible{outline:2px solid #a3a8ee;outline-offset:1px}
.palette-item.disabled{opacity:.55;cursor:not-allowed}
.palette-item-top{display:flex;align-items:center;justify-content:space-between;gap:6px}
.palette-item-meta{display:inline-flex;align-items:center;gap:5px;flex-shrink:0}
.palette-item b{font-size:12px;font-weight:600;color:#262c3c;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.palette-item code{font-size:10px;font-family:Consolas,monospace;color:#8a90a5}
.palette-item em{font-style:normal;font-size:10px;color:#5057ce;background:#eef0fd;border-radius:4px;padding:1px 5px;white-space:nowrap}
.palette-item>small{font-size:11px;color:#7c8397;line-height:1.55;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
.palette-item.input{border-left:3px solid #6b9b86}
.palette-item.program{border-left:3px solid #7c82dc}
.palette-item.review{border-left:3px solid #c39a58}
.palette-item.node{border-left:3px solid #565e76}
.palette-empty{display:flex;flex-direction:column;align-items:center;gap:8px;padding:28px 10px;color:#9299ad;text-align:center}
.palette-empty p{font-size:11px;margin:0}
@media(max-width:1020px){.flow-palette{height:auto;max-height:none}.palette-scroll{max-height:260px}.palette-head{padding:14px 14px 10px}.palette-item{padding:11px 12px}}
</style>
