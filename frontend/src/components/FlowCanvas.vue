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
     <path v-for="edge in edges" :key="edge.id" :d="edgePath(edge)" class="flow-edge" :class="{removable:!editLocked}" :style="{color:!editLocked&&selectedId===edge.to&&steps.find(s=>s.id===edge.to)?.dependsOn.includes(edge.from)?'#5057ce':'#aeb4c8'}" marker-end="url(#flow-arrow)" @click.stop="selectEdge(edge)"><title>{{editLocked?edge.from+' → '+edge.to:edge.from+' → '+edge.to+'（点击移除依赖）'}}</title></path>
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
.flow-canvas-wrap{position:relative;border:1px solid var(--line);border-radius:12px;background:#fbfbfd;overflow:hidden;min-width:0}
.flow-canvas-toolbar{position:absolute;right:10px;top:8px;z-index:6;display:flex;align-items:center;gap:3px;background:#fffffff2;border:1px solid var(--line);border-radius:9px;padding:3px;box-shadow:0 6px 16px -12px #1d2340;max-width:calc(100% - 16px)}
.flow-tool-btn{border:0;background:transparent;min-width:30px;height:30px;border-radius:6px;font-size:15px;color:#5d6477;display:inline-flex;align-items:center;justify-content:center;padding:0 7px}
.flow-tool-btn.text{font-size:11px;padding:0 9px;white-space:nowrap}
.flow-tool-btn:hover:not(:disabled){background:#eff1f8;color:#303649}
.flow-zoom-label{font-size:11px;color:var(--muted);min-width:54px;text-align:center;white-space:nowrap}
.flow-readonly-tag{display:inline-flex;align-items:center;gap:5px;font-size:11px;color:#5a6288;padding:0 6px;white-space:nowrap}
.canvas-feedback{position:absolute;left:50%;top:10px;transform:translateX(-50%);z-index:7;background:#292d3b;color:#fff;border-radius:7px;padding:7px 12px;font-size:11px;max-width:80%;text-align:center;box-shadow:0 8px 20px -12px #111}
.flow-canvas{position:relative;width:100%;height:100%;overflow:hidden;background-image:radial-gradient(#dfe3ef 1px,transparent 1px);background-size:20px 20px;cursor:grab;outline:none;touch-action:none}
.flow-canvas:focus-visible{box-shadow:inset 0 0 0 2px #a3a8ee}
.flow-canvas.connecting{cursor:crosshair}
.flow-canvas.readonly,.flow-canvas.disabled{cursor:grab}
.flow-world{position:absolute;left:0;top:0;transform-origin:0 0;will-change:transform}
.flow-edges{position:absolute;left:0;top:0;overflow:visible;pointer-events:none}
.flow-edge{fill:none;stroke:currentColor;stroke-width:1.6;pointer-events:stroke;cursor:default;transition:stroke .15s}
.flow-edge.removable{cursor:pointer}
.flow-edge.removable:hover{stroke:#b3564f!important;stroke-width:2.2}
.flow-card{position:absolute;box-sizing:border-box;display:flex;flex-direction:column;justify-content:center;gap:5px;padding:11px 14px;background:#fff;border:1px solid #dfe3ee;border-radius:11px;box-shadow:0 6px 16px -14px #1d2440;cursor:grab;user-select:none;transition:border-color .15s,box-shadow .15s,transform .15s;overflow:visible}
.flow-canvas.disabled .flow-card{cursor:default}
.flow-card:hover{border-color:#b8c0dc;box-shadow:0 10px 22px -16px #1d2440}
.flow-card.selected{border-color:#5057ce;box-shadow:0 0 0 2px #5057ce2e,0 12px 24px -16px #1d2440}
.flow-card.pending{border-color:#8c92e8;box-shadow:0 0 0 2px #8c92e83a}
.flow-card:focus-visible{outline:2px solid #5057ce;outline-offset:3px}
.flow-card::before{content:'';position:absolute;left:0;top:13px;bottom:13px;width:3px;border-radius:0 3px 3px 0;background:#8e95b5}
.flow-card.input::before{background:#5d8f7c}
.flow-card.program::before{background:#6a70d6}
.flow-card.review::before{background:#b58b4b}
.flow-card.node::before{background:#3b4256}
.flow-card-head{display:flex;align-items:center;justify-content:space-between;gap:8px}
.flow-kind{font-size:10px;color:#6a7185;background:#f1f3f9;border-radius:4px;padding:1px 5px}
.flow-card.node .flow-kind{background:#e9ebf2;color:#3e4558}
.flow-card-head code{font-size:10px;color:#8a90a5;font-family:Consolas,monospace}
.flow-card-title{font-size:13px;font-weight:600;color:#232838;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.flow-card-meta{font-size:10px;color:#7c8397;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.flow-port{position:absolute;top:50%;width:14px;height:14px;margin-top:-7px;border-radius:50%;border:2px solid #fff;background:#9aa2c2;box-shadow:0 0 0 1px #c3c9de;padding:0;cursor:pointer;transition:transform .15s,background .15s}
.flow-port:hover{transform:scale(1.25);background:#5057ce}
.flow-port.left{left:-7px}
.flow-port.right{right:-7px}
.flow-port.right.active{background:#5057ce;box-shadow:0 0 0 3px #5057ce33}
.flow-canvas-empty{position:absolute;inset:0;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:8px;color:#8a91a8;pointer-events:none;text-align:center;padding:20px}
.flow-canvas-empty b{font-size:13px;color:#4d556d}
.flow-canvas-empty p{font-size:11px;margin:0;color:#7f879d}
@media(max-width:700px){.flow-canvas-wrap{height:min(620px,58vh)!important;min-height:320px}.flow-canvas-toolbar{right:7px;top:7px}.flow-tool-btn{min-width:32px;height:32px;font-size:16px}.flow-tool-btn.text{font-size:12px;padding:0 8px}.flow-card{padding:9px 11px}.canvas-feedback{top:52px}}
</style>
