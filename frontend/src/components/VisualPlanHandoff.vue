<script setup lang="ts">
import {computed,ref,watch} from 'vue'
import {useWorkbench} from '../stores/workbench'
import {videoCoverageGaps} from '../lib/visual-candidates'
const props=defineProps<{projectId:string;nodeId:string}>(),store=useWorkbench(),selected=ref<string[]>([])
const w=computed(()=>store.state.projects.find(p=>p.id===props.projectId)?.visualWorkbench),placements=computed(()=>w.value?.placements.filter(p=>p.active&&p.purpose==='TIMELINE'&&w.value?.needs.find(n=>n.id===p.needId)?.productionNodeId)??[])
const used=computed(()=>w.value?.uses.find(u=>u.nodeId===props.nodeId)?.placementIds??[]),stale=computed(()=>used.value.some(id=>!placements.value.some(p=>p.id===id)))
const gaps=computed(()=>w.value?.needs.filter(n=>n.productionNodeId==='N27').flatMap(n=>videoCoverageGaps(n,placements.value.filter(p=>selected.value.includes(p.id))).map(range=>({...range,title:n.title})))??[])
watch([()=>props.nodeId,()=>props.projectId,()=>used.value.join('|')],()=>{selected.value=used.value.filter(id=>placements.value.some(p=>p.id===id))},{immediate:true})
async function save(){await store.command({type:'USE_VISUAL_PLAN',payload:{projectId:props.projectId,nodeId:props.nodeId,placementIds:selected.value}},'已记录本步骤实际使用的画面；核对后单独完成剪辑产物')}
</script>
<template><section class="visual-handoff"><h3>制作画面交接</h3><p>勾选本次剪辑实际使用的画面。之后这些采用变化时，本步骤及其实际下游需复查。</p><p v-if="stale" role="status">之前使用的画面已被替换或撤销，请重新选择。</p><label v-for="p in placements" :key="p.id" class="checkbox-label"><input v-model="selected" type="checkbox" :value="p.id">{{w?.needs.find(n=>n.id===p.needId)?.title}} · {{p.trackId}} · {{(p.targetStartMs??0)/1000}}–{{(p.targetEndMs??0)/1000}} 秒</label><ul v-if="gaps.length" role="status"><li v-for="gap in gaps" :key="gap.title+gap.startMs">{{gap.title}}缺已选视频 {{gap.startMs/1000}}–{{gap.endMs/1000}} 秒</li></ul><p v-if="!placements.length">主体内容或辅助画面尚未提供成片采用。</p><button class="btn" :disabled="store.saving||!selected.length" @click="save">使用所选画面</button><RouterLink :to="{path:'/candidates',query:{projectId}}" class="text-link">查看制作素材</RouterLink></section></template>
<style scoped>
.visual-handoff{--ink:#18213D;--muted:#596781;--line:#DFE5F0;--accent:#5146E5;min-width:0;margin:16px 0 0;padding:16px 18px;border:1px solid var(--line);border-radius:14px;background:#FAFBFE;color:var(--ink);font-size:14px;overflow-wrap:anywhere}
.visual-handoff h3{margin:0 0 5px;font-size:15px;font-weight:650;line-height:1.4;color:var(--ink)}
.visual-handoff p{margin:5px 0 0;font-size:12.5px;line-height:1.6;color:var(--muted)}
.visual-handoff label{display:flex;align-items:flex-start;gap:9px;margin:10px 0 0;padding:10px 12px;border:1px solid #E2E7F1;border-radius:10px;background:#fff;color:#2B3854;font-size:13px;line-height:1.55;cursor:pointer;transition:border-color .15s,box-shadow .15s}
.visual-handoff label:hover{border-color:#BDB7F2}
.visual-handoff label:focus-within{border-color:#A9A2F2;box-shadow:0 0 0 3px rgba(81,70,229,.12)}
.visual-handoff input{flex:none;width:16px;height:16px;min-height:16px;margin-top:2px;padding:0;accent-color:var(--accent)}
.visual-handoff ul{margin:10px 0 0;padding:9px 12px 9px 28px;border:1px solid #F0D2CC;border-radius:10px;background:#FFF7F5;color:#8A3B31;font-size:12.5px;line-height:1.65}
.visual-handoff ul li{margin:2px 0}
.visual-handoff .btn{display:inline-flex;align-items:center;justify-content:center;min-height:40px;margin-top:12px;padding:0 15px;border:1px solid var(--accent);border-radius:10px;background:var(--accent);color:#fff;font-size:13px;font-weight:600;line-height:1.2;cursor:pointer;box-shadow:0 4px 12px rgba(81,70,229,.2);transition:background .15s,border-color .15s}
.visual-handoff .btn:hover:not(:disabled){border-color:#4338D1;background:#4338D1}
.visual-handoff .btn:focus-visible{outline:2px solid var(--accent);outline-offset:2px}
.visual-handoff .btn:disabled{opacity:.48;box-shadow:none;cursor:not-allowed}
.visual-handoff .text-link{display:inline-flex;align-items:center;min-height:36px;margin-left:12px;padding:2px 4px;border-radius:6px;color:#4F46B8;font-size:12.5px;font-weight:600;text-decoration:none}
.visual-handoff .text-link:hover{text-decoration:underline}
.visual-handoff .text-link:focus-visible{outline:2px solid var(--accent);outline-offset:2px}
@media(max-width:700px){
  .visual-handoff{margin-top:14px;padding:14px 13px}
  .visual-handoff label{padding:10px 11px}
  .visual-handoff .btn{width:100%;min-height:44px}
  .visual-handoff .text-link{justify-content:center;width:100%;min-height:40px;margin-left:0}
}
@media(prefers-reduced-motion:reduce){
  .visual-handoff label,.visual-handoff .btn{transition:none}
}
</style>
