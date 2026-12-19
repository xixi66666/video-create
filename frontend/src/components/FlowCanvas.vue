<script setup lang="ts">
import {computed,nextTick,onMounted,onUnmounted,ref} from 'vue'
import Icon from './Icon.vue'
import {CARD_HEIGHT,CARD_WIDTH,clampCoord,clampZoom,componentMap,ensureStepVisible,fitView,flowEdges,keyboardMove,nextDropPosition,screenToCanvas,zoomAt,type FlowView} from '../lib/flow-editor'
import type {WorkflowComponent,WorkflowStep} from '../lib/workflows'

const props=withDefaults(defineProps<{components:WorkflowComponent[];steps:WorkflowStep[];selectedId?:string|null;readonly?:boolean;disabled?:boolean;height?:number}>(),{selectedId:null,readonly:false,disabled:false,height:520})
const emit=defineEmits<{select:[id:string|null];move:[id:string,x:number,y:number];connect:[from:string,to:string];disconnect:[from:string,to:string];drop:[componentId:string,x:number,y:number];delete:[id:string]}>()
const wrap=ref<HTMLDivElement>(),viewport=ref<HTMLDivElement>(),view=ref<FlowView>({x:24,y:24,zoom:0.85}),pendingFrom=ref(''),hint=ref('')
const byComponent=computed(()=>componentMap(props.components))
const edges=computed(()=>flowEdges(props.steps))
const zoomPercent=computed(()=>Math.round(view.value.zoom*100))
const kindNames:Record<string,string>={INPUT:'输入材料',PROGRAM:'专业计算',REVIEW:'人工审核',NODE:'制作节点'}
const categoryTone:Record<string,string>={INPUT:'input',PROGRAM:'program',REVIEW:'review',NODE:'node'}
const worldStyle=computed(()=>({transform:`translate(${view.value.x}px, ${view.value.y}px) scale(${view.value.zoom})`}))
const wrapStyle=computed(()=>({height:props.height+'px'}))
const editLocked=computed(()=>props.readonly||props.disabled)
let drag: {id:string;startX:number;startY:number;originX:number;originY:number;zoom:number;moved:boolean}|null=null
let pan: {startX:number;startY:number;originX:number;originY:number}|null=null
let feedbackTimer:ReturnType<typeof setTimeout>|undefined
let userAdjusted=false
function feedback(message:string){hint.value=message;clearTimeout(feedbackTimer);feedbackTimer=setTimeout(()=>hint.value='',2600)}
function componentOf(step:WorkflowStep){return byComponent.value[step.componentId]}
function fits(){const rect=viewport.value?.getBoundingClientRect();if(!rect?.width||!rect.height)return;const padding=Math.max(14,Math.min(48,Math.min(rect.width,rect.height)*0.06));view.value=fitView(props.steps,rect.width,rect.height,padding);userAdjusted=false}
function zoomBy(delta:number){userAdjusted=true;const rect=viewport.value?.getBoundingClientRect();const center={x:(rect?.width??600)/2,y:(rect?.height??400)/2};view.value=zoomAt(view.value,view.value.zoom+delta,center)}
function onWheel(e:WheelEvent){if(!e.ctrlKey&&!e.metaKey)return;e.preventDefault();userAdjusted=true;const rect=viewport.value?.getBoundingClientRect();const center=rect?{x:e.clientX-rect.left,y:e.clientY-rect.top}:{x:300,y:200};view.value=zoomAt(view.value,view.value.zoom+(e.deltaY<0?0.1:-0.1),center)}
function selectStep(id:string|null){if(id)emit('select',id);else if(!pendingFrom.value)emit('select',null)}
function startConnect(stepId:string){if(editLocked.value)return;pendingFrom.value=stepId;feedback('请选择下游步骤左侧的连接点，然后点击空白处取消')}
function finishConnect(toId:string){if(editLocked.value)return;if(!pendingFrom.value){feedback('先点击上游步骤右侧的连接点，再点击这里');return}const from=pendingFrom.value;pendingFrom.value='';if(from===toId){feedback('步骤不能依赖自己');return}emit('connect',from,toId)}
function cancelConnect(){if(pendingFrom.value){pendingFrom.value='';feedback('已取消连线')}}
function edgePath(edge:{from:string;to:string}){const from=props.steps.find(s=>s.id===edge.from),to=props.steps.find(s=>s.id===edge.to);if(!from||!to)return '';const x1=from.x+CARD_WIDTH,y1=from.y+CARD_HEIGHT/2,x2=to.x,y2=to.y+CARD_HEIGHT/2;const dx=Math.max(40,Math.abs(x2-x1)/2);const bend=x2<x1?Math.max(70,Math.abs(y2-y1)/2+40):dx;return `M ${x1} ${y1} C ${x1+bend} ${y1}, ${x2-bend} ${y2}, ${x2} ${y2}`}
function selectEdge(edge:{from:string;to:string}){if(editLocked.value)return;emit('disconnect',edge.from,edge.to);feedback('已移除这条依赖')}
function startDrag(e:PointerEvent,step:WorkflowStep){if(editLocked.value||(e.target as HTMLElement).closest('button'))return;if(e.button!==0)return;emit('select',step.id);drag={id:step.id,startX:e.clientX,startY:e.clientY,originX:step.x,originY:step.y,zoom:view.value.zoom,moved:false};window.addEventListener('pointermove',onDragMove);window.addEventListener('pointerup',endDrag)}
function onDragMove(e:PointerEvent){if(!drag)return;const dx=(e.clientX-drag.startX)/drag.zoom,dy=(e.clientY-drag.startY)/drag.zoom;if(Math.abs(dx)>1||Math.abs(dy)>1)drag.moved=true;emit('move',drag.id,clampCoord(drag.originX+dx),clampCoord(drag.originY+dy))}
function endDrag(){drag=null;window.removeEventListener('pointermove',onDragMove);window.removeEventListener('pointerup',endDrag)}
function startPan(e:PointerEvent){if(e.button!==0)return;if((e.target as HTMLElement).closest('.flow-card,.flow-edge,button'))return;emit('select',null);pan={startX:e.clientX,startY:e.clientY,originX:view.value.x,originY:view.value.y};window.addEventListener('pointermove',onPanMove);window.addEventListener('pointerup',endPan)}
function onPanMove(e:PointerEvent){if(!pan)return;userAdjusted=true;view.value={...view.value,x:pan.originX+(e.clientX-pan.startX),y:pan.originY+(e.clientY-pan.startY)}}
function endPan(){pan=null;window.removeEventListener('pointermove',onPanMove);window.removeEventListener('pointerup',endPan)}
function onDrop(e:DragEvent){if(editLocked.value)return;e.preventDefault();const componentId=e.dataTransfer?.getData('application/x-workflow-component')||e.dataTransfer?.getData('text/plain')||'';if(!componentId||!byComponent.value[componentId])return;const rect=viewport.value?.getBoundingClientRect();if(!rect)return;const point=screenToCanvas({x:e.clientX,y:e.clientY},rect,view.value);emit('drop',componentId,clampCoord(point.x-CARD_WIDTH/2),clampCoord(point.y-CARD_HEIGHT/2))}
function onDragOver(e:DragEvent){if(editLocked.value)return;e.preventDefault()}
function onKeydown(e:KeyboardEvent){if(editLocked.value)return;if(e.key==='Escape'){cancelConnect();return}if(!props.selectedId)return;const target=e.target as HTMLElement;if(target!==viewport.value&&!target.closest('.flow-card'))return;if(e.key==='Delete'||e.key==='Backspace'){e.preventDefault();emit('delete',props.selectedId);return}const step=props.steps.find(s=>s.id===props.selectedId);if(!step)return;const next=keyboardMove({x:step.x,y:step.y},e.key,e.shiftKey);if(next){e.preventDefault();emit('move',step.id,next.x,next.y)}}
function addAtCenter(componentId:string){if(editLocked.value)return;const rect=viewport.value?.getBoundingClientRect();const width=rect?.width??600,height=rect?.height??400;const point=nextDropPosition(props.steps,view.value,width,height);emit('drop',componentId,point.x,point.y)}
/** 新增步骤后平移视图，保证卡片完整可见。 */
function revealStep(stepId:string){
 const step=props.steps.find(s=>s.id===stepId);const rect=viewport.value?.getBoundingClientRect();if(!step||!rect?.width||!rect.height)return
 const next=ensureStepVisible(view.value,{x:step.x,y:step.y},rect.width,rect.height)
 if(next!==view.value){view.value=next;userAdjusted=true}
}
/** 将指定步骤居中并放大到可读比例，便于从全图快速定位。 */
function focusStep(stepId:string,readableZoom=0.8){
 const step=props.steps.find(s=>s.id===stepId);const rect=viewport.value?.getBoundingClientRect();if(!step||!rect?.width||!rect.height)return
 const zoom=clampZoom(Math.max(view.value.zoom,readableZoom))
 const centered={x:rect.width/2-(step.x+CARD_WIDTH/2)*zoom,y:rect.height/2-(step.y+CARD_HEIGHT/2)*zoom,zoom}
 view.value=ensureStepVisible(centered,{x:step.x,y:step.y},rect.width,rect.height,12);userAdjusted=true
}
function focusSelected(){if(props.selectedId)focusStep(props.selectedId)}
defineExpose({fits,addAtCenter,revealStep,focusStep})
let resizeObserver:ResizeObserver|undefined
onMounted(async()=>{await nextTick();fits();if(typeof ResizeObserver!=='undefined'&&viewport.value){resizeObserver=new ResizeObserver(()=>{if(!userAdjusted)fits()});resizeObserver.observe(viewport.value)}})
onUnmounted(()=>{endDrag();endPan();clearTimeout(feedbackTimer);resizeObserver?.disconnect()})
</script>
<template>
 <div ref="wrap" class="flow-canvas-wrap" :style="wrapStyle">
  <div class="flow-canvas-toolbar" v-if="!readonly">
   <button class="flow-tool-btn" type="button" aria-label="缩小画布" :disabled="zoomPercent<=5" @click="zoomBy(-0.1)">−</button>
   <span class="flow-zoom-label" aria-live="polite">缩放 {{zoomPercent}}%</span>
   <button class="flow-tool-btn" type="button" aria-label="放大画布" @click="zoomBy(0.1)">+</button>
   <button v-if="selectedId" class="flow-tool-btn text" type="button" aria-label="定位选中步骤" @click="focusSelected">定位选中</button>
   <button class="flow-tool-btn text" type="button" @click="fits">返回全图</button>
  </div>
  <div v-else class="flow-canvas-toolbar">
   <span class="flow-readonly-tag"><Icon name="ShieldCheck" :size="13"/>只读预览</span>
   <button class="flow-tool-btn" type="button" aria-label="缩小画布" :disabled="zoomPercent<=5" @click="zoomBy(-0.1)">−</button>
   <span class="flow-zoom-label" aria-live="polite">缩放 {{zoomPercent}}%</span>
   <button class="flow-tool-btn" type="button" aria-label="放大画布" @click="zoomBy(0.1)">+</button>
   <button class="flow-tool-btn text" type="button" @click="fits">返回全图</button>
  </div>
  <div class="canvas-feedback" v-if="hint" role="status">{{hint}}</div>
  <div ref="viewport" class="flow-canvas" :class="{connecting:!!pendingFrom,readonly,disabled:disabled}" tabindex="0" :aria-label="readonly?'工作流只读画布':'工作流编辑画布，方向键移动选中步骤，Delete 移除选中步骤，Esc 取消连线'" @wheel="onWheel" @pointerdown="startPan" @dragover="onDragOver" @drop="onDrop" @keydown="onKeydown">
   <div class="flow-world" :style="worldStyle">
    <svg class="flow-edges" width="1" height="1" aria-hidden="true">
     <defs>
      <marker id="flow-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M 0 1 L 9 5 L 0 9 z" fill="currentColor"/></marker>
     </defs>
     <path v-for="edge in edges" :key="edge.id" :d="edgePath(edge)" class="flow-edge" :class="{removable:!editLocked}" :style="{color:!editLocked&&selectedId===edge.to&&steps.find(s=>s.id===edge.to)?.dependsOn.includes(edge.from)?'#5146E5':'#B4BED2'}" marker-end="url(#flow-arrow)" @click.stop="selectEdge(edge)"><title>{{editLocked?edge.from+' → '+edge.to:edge.from+' → '+edge.to+'（点击移除依赖）'}}</title></path>
    </svg>
    <div v-for="step in steps" :key="step.id" class="flow-card" :class="[categoryTone[componentOf(step)?.kind??'NODE'],{selected:selectedId===step.id,pending:pendingFrom===step.id}]" :style="{left:step.x+'px',top:step.y+'px',width:CARD_WIDTH+'px',height:CARD_HEIGHT+'px'}" tabindex="0" role="button" :aria-label="`${step.name}，${kindNames[componentOf(step)?.kind??'NODE']}，制作节点 ${componentOf(step)?.nodeId??'未知'}`" :aria-pressed="selectedId===step.id" @pointerdown="startDrag($event,step)" @click.stop="selectStep(step.id)" @keydown.enter.prevent="selectStep(step.id)" @keydown.space.prevent="selectStep(step.id)">
     <button v-if="!editLocked" type="button" class="flow-port left" :aria-label="`把连线接到 ${step.name}`" :title="pendingFrom?'点击完成连线':'先点击上游右侧连接点'" @click.stop="finishConnect(step.id)"/>
     <div class="flow-card-head"><span class="flow-kind">{{kindNames[componentOf(step)?.kind??'NODE']}}</span><code>{{componentOf(step)?.nodeId??'—'}}</code></div>
     <b class="flow-card-title">{{step.name}}</b>
     <small class="flow-card-meta">{{componentOf(step)?.name??step.componentId}}<template v-if="step.condition&&step.condition!=='ALWAYS'"> · {{step.condition==='DOUYIN'?'仅抖音':'仅小红书'}}</template></small>
     <button v-if="!editLocked" type="button" class="flow-port right" :class="{active:pendingFrom===step.id}" :aria-label="`从 ${step.name} 连出依赖`" title="点击后选择下游左侧连接点" @click.stop="startConnect(step.id)"/>
    </div>
   </div>
   <div v-if="!steps.length" class="flow-canvas-empty">
    <Icon name="Workflow" :size="30"/>
    <b>画布还是空的</b>
    <p>{{readonly?'这个流程没有步骤。':'从左侧组件库点击或拖入组件，开始搭建流程。'}}</p>
   </div>
  </div>
 </div>
</template>
<style scoped>
.flow-canvas-wrap{position:relative;min-width:0;border:1px solid #DFE5F0;border-radius:14px;background:#F8F9FC;overflow:hidden}
.flow-canvas-toolbar{position:absolute;right:10px;top:10px;z-index:6;display:flex;align-items:center;gap:2px;max-width:calc(100% - 20px);padding:4px;border:1px solid #DCE2EE;border-radius:11px;background:rgba(255,255,255,.94);box-shadow:0 8px 20px -14px rgba(24,33,61,.4);backdrop-filter:blur(6px)}
.flow-tool-btn{display:inline-flex;align-items:center;justify-content:center;min-width:32px;height:32px;padding:0 8px;border:0;border-radius:8px;background:transparent;color:#4A5670;font-size:16px;font-weight:600;line-height:1;cursor:pointer;transition:background .12s,color .12s}
.flow-tool-btn.text{font-size:12px;font-weight:600;padding:0 10px;white-space:nowrap}
.flow-tool-btn:hover:not(:disabled){background:#F0F2FA;color:#18213D}
.flow-tool-btn:focus-visible{outline:2px solid #5146E5;outline-offset:1px}
.flow-tool-btn:disabled{opacity:.4;cursor:not-allowed}
.flow-zoom-label{min-width:62px;text-align:center;font-size:12px;font-weight:600;color:#596781;white-space:nowrap;font-variant-numeric:tabular-nums}
.flow-readonly-tag{display:inline-flex;align-items:center;gap:5px;padding:0 7px;font-size:12px;font-weight:600;color:#4F46B8;white-space:nowrap}
.flow-readonly-tag svg{color:#5146E5}
.canvas-feedback{position:absolute;left:50%;top:12px;z-index:7;max-width:82%;padding:8px 13px;border-radius:10px;background:#18213D;color:#fff;font-size:12px;line-height:1.5;text-align:center;transform:translateX(-50%);box-shadow:0 10px 24px -14px rgba(24,33,61,.6);pointer-events:none}
.flow-canvas{position:relative;width:100%;height:100%;overflow:hidden;outline:none;cursor:grab;touch-action:none;background-color:#F8F9FC;background-image:radial-gradient(#D5DCEB 1.2px,transparent 1.2px);background-size:20px 20px}
.flow-canvas:focus-visible{box-shadow:inset 0 0 0 2px #5146E5;border-radius:13px}
.flow-canvas.connecting{cursor:crosshair}
.flow-canvas.readonly,.flow-canvas.disabled{cursor:grab}
.flow-world{position:absolute;left:0;top:0;transform-origin:0 0;will-change:transform}
.flow-edges{position:absolute;left:0;top:0;overflow:visible;pointer-events:none}
.flow-edge{fill:none;stroke:currentColor;stroke-width:1.8;stroke-linecap:round;pointer-events:stroke;cursor:default;transition:stroke .15s}
.flow-edge.removable{cursor:pointer}
.flow-edge.removable:hover{stroke:#B4473D!important;stroke-width:2.4}
.flow-card{position:absolute;box-sizing:border-box;display:flex;flex-direction:column;justify-content:center;gap:5px;padding:12px 10px 12px 14px;border:1px solid #DCE2EE;border-radius:12px;background:#fff;box-shadow:0 8px 18px -16px rgba(24,33,61,.45);cursor:grab;user-select:none;overflow:visible;transition:border-color .15s,box-shadow .15s,transform .15s}
.flow-canvas.disabled .flow-card{cursor:default}
.flow-card:hover{border-color:#B9C3DB;box-shadow:0 12px 24px -18px rgba(24,33,61,.5)}
.flow-card.selected{border-color:#5146E5;box-shadow:0 0 0 2px rgba(81,70,229,.22),0 12px 24px -18px rgba(24,33,61,.5)}
.flow-card.pending{border-color:#7A70EE;box-shadow:0 0 0 2px rgba(122,112,238,.28)}
.flow-card:focus-visible{outline:2px solid #5146E5;outline-offset:3px}
.flow-card::before{content:'';position:absolute;left:-1px;top:14px;bottom:14px;width:4px;border-radius:0 4px 4px 0;background:#8A96AB}
.flow-card.input::before{background:#2E9C7C}
.flow-card.program::before{background:#5146E5}
.flow-card.review::before{background:#D4952B}
.flow-card.node::before{background:#3A4A6B}
.flow-card-head{display:flex;align-items:center;justify-content:space-between;gap:6px;min-width:0}
.flow-kind{flex:none;padding:2px 5px;border-radius:5px;background:#F1F4FA;color:#5A6780;font-size:12px;font-weight:600;line-height:1.35;white-space:nowrap}
.flow-card.node .flow-kind{background:#E7EBF4;color:#2F3C58}
.flow-card.program .flow-kind{background:#EEEDFF;color:#463CD4}
.flow-card.input .flow-kind{background:#E3F4ED;color:#08775D}
.flow-card.review .flow-kind{background:#FDF1DF;color:#8A5A12}
.flow-card-head code{font-family:ui-monospace,SFMono-Regular,Consolas,monospace;font-size:12px;font-weight:600;color:#7C89A3}
.flow-card-title{font-size:13.5px;font-weight:650;line-height:1.35;color:#18213D;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.flow-card-meta{font-size:12px;line-height:1.4;color:#7C89A3;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.flow-port{position:absolute;top:50%;width:16px;height:16px;margin-top:-8px;padding:0;border:2px solid #fff;border-radius:50%;background:#9AA7BE;box-shadow:0 0 0 1.5px #C7D0E0;cursor:pointer;transition:transform .15s,background .15s,box-shadow .15s}
.flow-port::after{content:'';position:absolute;inset:-8px;border-radius:50%}
.flow-port:hover{background:#5146E5;box-shadow:0 0 0 1.5px #5146E5;transform:scale(1.2)}
.flow-port:focus-visible{outline:2px solid #5146E5;outline-offset:3px}
.flow-port.left{left:-8px}
.flow-port.right{right:-8px}
.flow-port.right.active{background:#5146E5;box-shadow:0 0 0 4px rgba(81,70,229,.22)}
.flow-canvas-empty{position:absolute;inset:0;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:8px;padding:20px;color:#8491A8;text-align:center;pointer-events:none}
.flow-canvas-empty svg{color:#A6B0C4}
.flow-canvas-empty b{font-size:14px;font-weight:650;color:#2B3854}
.flow-canvas-empty p{max-width:32ch;margin:0;font-size:12px;line-height:1.6;color:#6B7890}
@media(max-width:700px){
  .flow-canvas-wrap{height:min(620px,60vh)!important;min-height:340px}
  .flow-canvas-toolbar{right:8px;top:8px;max-width:calc(100% - 16px);gap:1px;padding:3px}
  .flow-tool-btn{min-width:32px;height:34px;font-size:17px;padding:0 4px}
  .flow-tool-btn.text{font-size:12px;padding:0 5px}
  .flow-card{padding:10px 9px 10px 12px}
  .canvas-feedback{top:52px;font-size:12px}
  .flow-zoom-label{min-width:42px;font-size:12px;padding:0 1px}
  .flow-readonly-tag{gap:4px;padding:0 4px;font-size:12px}
}
@media(prefers-reduced-motion:reduce){
  .flow-tool-btn,.flow-card,.flow-edge,.flow-port{transition:none}
}
</style>
