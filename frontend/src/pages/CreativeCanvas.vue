<script setup lang="ts">
import {computed,nextTick,onBeforeUnmount,onMounted,reactive,ref,watch,type Component} from 'vue'
import {RouterLink,onBeforeRouteLeave,onBeforeRouteUpdate,useRoute,type RouteLocationNormalized} from 'vue-router'
import {MarkerType,VueFlow,useVueFlow,type Connection,type Edge as FlowEdge,type EdgeMouseEvent,type GraphNode,type Node as FlowNode,type NodeDragEvent,type NodeMouseEvent,type ViewportTransform} from '@vue-flow/core'
import '@vue-flow/core/dist/style.css'
import {ArrowLeft,AudioLines,Check,CircleAlert,Clapperboard,FileText,FolderSearch,Group as GroupIcon,LayoutGrid,LoaderCircle,Maximize2,Minus,Plus,Redo2,Save,Search,Sparkles,Undo2,Ungroup as UngroupIcon,Unlink,UserRound,X} from 'lucide-vue-next'
import {useWorkbench} from '../stores/workbench'
import type {Project} from '../lib/domain'
import {buildCanvas,type CanvasItem,type CanvasKind,type CanvasLayout} from '../lib/creative-canvas'
import {CARD_HEIGHT,CARD_WIDTH,MAX_ZOOM,MIN_ZOOM,addManualLink,arrangeBoard,boardStateFromLayout,boardStateKey,businessEdgeId,canAddManualLink,cloneBoardState,createGroup,emptyBoardState,groupBoundingBox,groupIdFromNode,groupNodeId,isGroupNodeId,manualLinkId,parseSavedLayout,pairKey,reconcileBoardState,removeManualLinks,roundCoordinate,serializeBoardLayout,ungroupSelection,type BoardLayoutState,type BoardPoint,type BoardRect} from '../lib/board-layout'
import BoardCardNode from '../components/canvas/BoardCardNode.vue'
import BoardGroupNode from '../components/canvas/BoardGroupNode.vue'
import ScriptInspector from '../components/canvas/ScriptInspector.vue'
import VisualInspector from '../components/canvas/VisualInspector.vue'

type CanvasProject=Project&{creativeCanvas?:CanvasLayout}
type CategoryId='script'|'spoken'|'storyboard'|'cast'|'lottery'
interface CategoryDef{id:CategoryId;label:string;title:string;kinds:CanvasKind[];primary:string;icon:Component}
interface GuardState{open:boolean;kind:'leave'|'switch'|'close';message:string;targetId:string|null}
interface DragSession{before:BoardLayoutState;groupId?:string;startGroup?:BoardPoint;startMembers?:Map<string,BoardPoint>}

const KIND_LABELS:Record<CanvasKind,string>={script:'剧本',spoken:'台词配音',storyboard:'分镜脚本',shot:'分镜镜头',cast:'角色选角',character:'角色档案',lottery:'画面抽卡',need:'画面需求',batch:'抽卡批次',candidate:'画面候选'}
const SCRIPT_KINDS:CanvasKind[]=['script','spoken','storyboard','shot']
const CORE_IDS=['script','spoken','storyboard','cast','lottery']
const HISTORY_LIMIT=60
const MOBILE_SHEET_RATIO=0.56
const categories:CategoryDef[]=[
 {id:'script',label:'剧本',title:'定位到剧本卡片',kinds:['script'],primary:'script',icon:FileText},
 {id:'spoken',label:'配音',title:'定位到台词配音卡片',kinds:['spoken'],primary:'spoken',icon:AudioLines},
 {id:'storyboard',label:'分镜',title:'定位到分镜与镜头卡片',kinds:['storyboard','shot'],primary:'storyboard',icon:Clapperboard},
 {id:'cast',label:'选角',title:'定位到角色与选角卡片',kinds:['cast','character'],primary:'cast',icon:UserRound},
 {id:'lottery',label:'抽卡',title:'定位到画面抽卡卡片',kinds:['lottery','need','batch','candidate'],primary:'lottery',icon:Sparkles},
]

const route=useRoute(),store=useWorkbench()
const projectId=computed(()=>String(route.params.id??''))
const project=computed<CanvasProject|undefined>(()=>store.state.projects.find(item=>item.id===projectId.value) as CanvasProject|undefined)
const built=computed(()=>{
 const current=project.value
 if(!current)return {items:[] as CanvasItem[],edges:[] as Array<{source:string;target:string}>}
 const result=buildCanvas(current,store.state.assets)
 return {items:result.items,edges:result.edges}
})
const items=computed(()=>built.value.items)
const itemIds=computed(()=>new Set(items.value.map(item=>item.id)))
const itemMap=computed(()=>new Map(items.value.map(item=>[item.id,item])))

const layoutState=ref<BoardLayoutState>(emptyBoardState())
const baselineState=ref<BoardLayoutState>(emptyBoardState())
const hasSavedLayout=ref(false)
const layoutError=ref(false)
const savingLayout=ref(false)
const undoStack=ref<BoardLayoutState[]>([])
const redoStack=ref<BoardLayoutState[]>([])
let loaded=false

const inspectedId=ref<string|null>(null)
const inspectorDirty=ref(false)
const inspectedItem=computed<CanvasItem|null>(()=>inspectedId.value?itemMap.value.get(inspectedId.value)??null:null)
const isScriptKind=(kind:CanvasKind)=>SCRIPT_KINDS.includes(kind)
const kindLabel=(kind:CanvasKind)=>KIND_LABELS[kind]??kind

const searchQuery=ref(''),searchOpen=ref(false),searchInput=ref<HTMLInputElement|null>(null),searchWrap=ref<HTMLElement|null>(null)
const coarsePointer=ref(false),spaceHeld=ref(false),narrowScreen=ref(false)
let coarseQuery:MediaQueryList|undefined,narrowQuery:MediaQueryList|undefined
const compactLayout=computed(()=>coarsePointer.value||narrowScreen.value)

const flow=useVueFlow()
const {findNode,getSelectedNodes,getSelectedEdges,updateNode,updateNodeData,addSelectedNodes,removeSelectedNodes,removeSelectedEdges,viewport,dimensions,setViewport,zoomIn,zoomOut}=flow

const selectedCardIds=computed(()=>{
 const ids=itemIds.value,result:string[]=[]
 for(const node of getSelectedNodes.value)if(ids.has(node.id)&&!result.includes(node.id))result.push(node.id)
 return result
})
const selectedManualEdges=computed(()=>getSelectedEdges.value.filter(edge=>edge.data?.manual===true))
const currentKey=computed(()=>boardStateKey(layoutState.value,items.value))
const baselineKey=computed(()=>boardStateKey(baselineState.value,items.value))
const layoutDirty=computed(()=>currentKey.value!==baselineKey.value)

let selectedCache=new Set<string>()
watch(selectedCardIds,ids=>{selectedCache=new Set(ids)},{immediate:true,flush:'sync'})

const flowNodes=computed<FlowNode[]>(()=>{
 const state=layoutState.value,list=items.value
 const nodes:FlowNode[]=[]
 for(const group of state.groups){
  const rect=groupBoundingBox(group.members,state.positions)
  if(!rect)continue
  const selected=group.members.some(member=>selectedCache.has(member))
  nodes.push({id:groupNodeId(group.id),type:'board-group',position:{x:rect.x,y:rect.y},width:rect.width,height:rect.height,draggable:true,selectable:false,connectable:false,deletable:false,focusable:false,zIndex:-10,data:{groupId:group.id,name:group.name,count:group.members.length,selected}})
 }
 for(const item of list){
  const point=state.positions[item.id]??{x:item.x,y:item.y}
  nodes.push({id:item.id,type:'card',position:{x:point.x,y:point.y},width:CARD_WIDTH,height:CARD_HEIGHT,draggable:true,selectable:true,connectable:true,deletable:false,focusable:false,zIndex:0,data:{item}})
 }
 return nodes
})

const flowEdges=computed<FlowEdge[]>(()=>{
 const ids=itemIds.value,edges:FlowEdge[]=[]
 const businessSeen=new Set<string>()
 for(const edge of built.value.edges){
  if(!ids.has(edge.source)||!ids.has(edge.target)||edge.source===edge.target)continue
  const key=pairKey(edge.source,edge.target)
  if(businessSeen.has(key))continue
  businessSeen.add(key)
  edges.push({id:businessEdgeId(edge.source,edge.target),source:edge.source,target:edge.target,type:'default',class:'edge-business',selectable:false,focusable:false,deletable:false,updatable:false,interactionWidth:4,markerEnd:{type:MarkerType.ArrowClosed,color:'#4c5160',width:14,height:14},data:{manual:false}})
 }
 const linkSeen=new Set<string>()
 for(const link of layoutState.value.links){
  if(!ids.has(link.source)||!ids.has(link.target)||link.source===link.target)continue
  const key=pairKey(link.source,link.target)
  if(linkSeen.has(key))continue
  linkSeen.add(key)
  edges.push({id:manualLinkId(link.source,link.target),source:link.source,target:link.target,type:'default',class:'edge-reference',selectable:true,focusable:false,deletable:false,updatable:false,interactionWidth:22,markerEnd:{type:MarkerType.ArrowClosed,color:'#62e6d1',width:14,height:14},data:{manual:true}})
 }
 return edges
})

const canGroup=computed(()=>{
 const selected=selectedCardIds.value
 if(selected.length<2)return false
 return !layoutState.value.groups.some(group=>group.members.length===selected.length&&selected.every(id=>group.members.includes(id)))
})
const canUngroup=computed(()=>{
 const selected=selectedCardIds.value
 if(!selected.length)return false
 return layoutState.value.groups.some(group=>group.members.some(member=>selected.includes(member)))
})
const activeCategoryId=computed<CategoryId|null>(()=>{
 const kind=inspectedItem.value?.kind
 if(!kind)return null
 return categories.find(category=>category.kinds.includes(kind))?.id??null
})

function initFromProject(){
 if(loaded||!project.value)return
 loaded=true
 const parsed=parseSavedLayout(project.value.creativeCanvas,items.value)
 layoutState.value=parsed.state
 baselineState.value=cloneBoardState(parsed.state)
 hasSavedLayout.value=parsed.hasSaved
 undoStack.value=[]
 redoStack.value=[]
 layoutError.value=false
}
initFromProject()
watch(()=>project.value?.id,id=>{if(id&&!loaded)initFromProject()})

watch(items,next=>{
 if(!loaded||!project.value)return
 layoutState.value=reconcileBoardState(layoutState.value,next)
 baselineState.value=reconcileBoardState(baselineState.value,next)
 undoStack.value=undoStack.value.map(snapshot=>reconcileBoardState(snapshot,next))
 redoStack.value=redoStack.value.map(snapshot=>reconcileBoardState(snapshot,next))
 if(inspectedId.value&&!next.some(item=>item.id===inspectedId.value)){inspectedId.value=null;inspectorDirty.value=false}
})

function applyLayout(next:BoardLayoutState,before?:BoardLayoutState){
 const base=before??layoutState.value
 undoStack.value.push(cloneBoardState(reconcileBoardState(base,items.value)))
 if(undoStack.value.length>HISTORY_LIMIT)undoStack.value.splice(0,undoStack.value.length-HISTORY_LIMIT)
 redoStack.value=[]
 layoutState.value=reconcileBoardState(next,items.value)
 layoutError.value=false
}
function undoLayout(){
 if(!undoStack.value.length)return
 const previous=undoStack.value.pop()!
 redoStack.value.push(cloneBoardState(layoutState.value))
 layoutState.value=reconcileBoardState(previous,items.value)
 layoutError.value=false
}
function redoLayout(){
 if(!redoStack.value.length)return
 const next=redoStack.value.pop()!
 undoStack.value.push(cloneBoardState(layoutState.value))
 layoutState.value=reconcileBoardState(next,items.value)
 layoutError.value=false
}

async function saveLayout():Promise<boolean>{
 const current=project.value
 if(!current||savingLayout.value)return false
 savingLayout.value=true
 layoutError.value=false
 const snapshot=reconcileBoardState(layoutState.value,items.value)
 const payload:CanvasLayout=serializeBoardLayout(snapshot,items.value)
 try{
  const ok=await store.command({type:'SAVE_CREATIVE_CANVAS',payload:{projectId:current.id,layout:payload}},'画布布局已保存')
  if(ok){
   baselineState.value=boardStateFromLayout(payload,items.value)
   hasSavedLayout.value=true
   layoutError.value=false
  }else{
   layoutError.value=true
  }
  return ok
 }finally{
  savingLayout.value=false
 }
}

const statusTone=computed<'saving'|'error'|'dirty'|'saved'|'idle'>(()=>{
 if(savingLayout.value)return 'saving'
 if(layoutError.value)return 'error'
 if(layoutDirty.value)return 'dirty'
 if(hasSavedLayout.value)return 'saved'
 return 'idle'
})
const statusText=computed(()=>{
 switch(statusTone.value){
  case 'saving':return '正在保存布局…'
  case 'error':return '布局保存失败，可重试'
  case 'dirty':return '布局有未保存更改'
  case 'saved':return '布局已保存'
  default:return '尚未保存布局'
 }
})

function reducedMotion(){return typeof window!=='undefined'&&(window.matchMedia?.('(prefers-reduced-motion: reduce)').matches??false)}
function syncCoarsePointer(){coarsePointer.value=coarseQuery?.matches??false}
function syncNarrowScreen(){narrowScreen.value=narrowQuery?.matches??false}

function boundsOf(ids:readonly string[],includeGroups=false):BoardRect|null{
 let minX=Infinity,minY=Infinity,maxX=-Infinity,maxY=-Infinity,found=false
 for(const id of ids){
  const point=layoutState.value.positions[id]
  if(!point)continue
  found=true
  minX=Math.min(minX,point.x);minY=Math.min(minY,point.y)
  maxX=Math.max(maxX,point.x+CARD_WIDTH);maxY=Math.max(maxY,point.y+CARD_HEIGHT)
 }
 if(includeGroups){
  const listed=new Set(ids)
  for(const group of layoutState.value.groups){
   if(!group.members.some(member=>listed.has(member)))continue
   const rect=groupBoundingBox(group.members,layoutState.value.positions)
   if(!rect)continue
   found=true
   minX=Math.min(minX,rect.x);minY=Math.min(minY,rect.y)
   maxX=Math.max(maxX,rect.x+rect.width);maxY=Math.max(maxY,rect.y+rect.height)
  }
 }
 if(!found)return null
 return {x:minX,y:minY,width:Math.max(1,maxX-minX),height:Math.max(1,maxY-minY)}
}
function usableRect(){
 const width=dimensions.value.width||0,height=dimensions.value.height||0
 if(narrowScreen.value){
  const bottom=inspectedId.value?Math.round(height*MOBILE_SHEET_RATIO)+8:76
  return {left:68,top:10,width:Math.max(0,width-76),height:Math.max(0,height-10-bottom)}
 }
 const left=78,right=inspectedId.value?396:18,top=18,bottom=74
 return {left,top,width:Math.max(0,width-left-right),height:Math.max(0,height-top-bottom)}
}
function viewportForBounds(bounds:BoardRect,maxZoom:number,minZoom:number):ViewportTransform|null{
 const usable=usableRect()
 if(usable.width<=0||usable.height<=0)return null
 const zoom=Math.min(maxZoom,Math.max(minZoom,Math.min(usable.width/bounds.width,usable.height/bounds.height)))
 return {x:usable.left+(usable.width-bounds.width*zoom)/2-bounds.x*zoom,y:usable.top+(usable.height-bounds.height*zoom)/2-bounds.y*zoom,zoom}
}
function focusCard(id:string,zoom:number,duration=140){
 const point=layoutState.value.positions[id]
 if(!point)return
 const usable=usableRect()
 if(usable.width<=0||usable.height<=0)return
 void setViewport({x:usable.left+usable.width/2-(point.x+CARD_WIDTH/2)*zoom,y:usable.top+usable.height/2-(point.y+CARD_HEIGHT/2)*zoom,zoom},{duration:reducedMotion()?0:duration})
}
function focusZoom(){const current=viewport.value.zoom||1;return Math.min(1.1,Math.max(0.9,current))}
function fitAll(duration=160){
 const bounds=boundsOf(items.value.map(item=>item.id),true)
 if(!bounds)return
 const transform=viewportForBounds(bounds,1,MIN_ZOOM)
 if(transform)void setViewport(transform,{duration:reducedMotion()?0:duration})
}
function initialFocus(){
 if(!project.value||!items.value.length)return
 if(!dimensions.value.width||!dimensions.value.height)return
 const total=boundsOf(items.value.map(item=>item.id))
 if(!total)return
 const usable=usableRect()
 if(usable.width<=0||usable.height<=0)return
 if(compactLayout.value){
  const targetId=layoutState.value.positions.script?'script':items.value[0].id
  const point=layoutState.value.positions[targetId]
  if(!point)return
  const zoom=0.9
  void setViewport({x:usable.left+usable.width/2-(point.x+CARD_WIDTH/2)*zoom,y:usable.top+usable.height*0.4-(point.y+CARD_HEIGHT/2)*zoom,zoom},{duration:0})
  return
 }
 const allZoom=Math.min(usable.width/total.width,usable.height/total.height)
 if(allZoom>=0.78){
  const transform=viewportForBounds(total,1,0.78)
  if(transform)void setViewport(transform,{duration:0})
  return
 }
 const coreIds=CORE_IDS.filter(id=>Boolean(layoutState.value.positions[id]))
 const core=boundsOf(coreIds.length?coreIds:items.value.map(item=>item.id))??total
 const fitZoom=Math.min(usable.width/core.width,usable.height/core.height)
 const zoom=Math.max(0.78,Math.min(1,fitZoom))
 const x=usable.left+(usable.width-core.width*zoom)/2-core.x*zoom
 // 未保存布局的多卡作品：五卡保持水平居中，主卡顶边落在可用高度约 8% 处，首屏完整露出第二、三行；
 // 有历史保存坐标的布局与仅五卡的空项目仍保持垂直居中。
 const topAligned=!hasSavedLayout.value&&items.value.length>CORE_IDS.length
 const y=topAligned
  ?usable.top+usable.height*0.08-core.y*zoom
  :usable.top+(usable.height-core.height*zoom)/2-core.y*zoom
 void setViewport({x,y,zoom},{duration:0})
}
let initialViewDone=false
function handlePaneReady(){
 if(initialViewDone||!project.value)return
 initialViewDone=true
 if(typeof window!=='undefined'&&typeof window.requestAnimationFrame==='function')window.requestAnimationFrame(()=>window.requestAnimationFrame(initialFocus))
 else void nextTick(initialFocus)
}
function doZoomIn(){void zoomIn({duration:reducedMotion()?0:120})}
function doZoomOut(){void zoomOut({duration:reducedMotion()?0:120})}
const zoomPercent=computed(()=>Math.round((viewport.value.zoom||1)*100))

let dragSession:DragSession|null=null
function syncGroupGeometry(ids:string[]){
 const moved=new Set(ids)
 for(const group of layoutState.value.groups){
  if(!group.members.some(member=>moved.has(member)))continue
  const positions:Record<string,BoardPoint>={}
  for(const member of group.members){const node=findNode(member);if(node)positions[member]={x:node.position.x,y:node.position.y}}
  const rect=groupBoundingBox(group.members.filter(member=>positions[member]),positions)
  if(!rect)continue
  const node=findNode(groupNodeId(group.id))
  if(!node)continue
  if(Math.abs(node.position.x-rect.x)<0.01&&Math.abs(node.position.y-rect.y)<0.01&&node.width===rect.width&&node.height===rect.height)continue
  updateNode(node.id,{position:{x:rect.x,y:rect.y},width:rect.width,height:rect.height})
 }
}
function syncGroupSelection(){
 const selected=new Set(selectedCardIds.value)
 for(const group of layoutState.value.groups){
  const node=findNode(groupNodeId(group.id))
  if(!node)continue
  const active=group.members.some(member=>selected.has(member))
  if(Boolean(node.data?.selected)!==active)updateNodeData(node.id,{selected:active})
 }
}
watch([selectedCardIds,()=>layoutState.value.groups],()=>{syncGroupSelection();void nextTick(syncGroupSelection)},{flush:'post'})

function onNodeDragStart(event:NodeDragEvent){
 if(!event?.node)return
 const before=cloneBoardState(layoutState.value)
 if(isGroupNodeId(event.node.id)){
  const groupId=groupIdFromNode(event.node.id)
  const group=layoutState.value.groups.find(item=>item.id===groupId)
  if(!group){dragSession=null;return}
  const startMembers=new Map<string,BoardPoint>()
  for(const member of group.members){
   const node=findNode(member)
   const point=node?{x:node.position.x,y:node.position.y}:layoutState.value.positions[member]
   if(point)startMembers.set(member,{x:point.x,y:point.y})
  }
  dragSession={before,groupId,startGroup:{x:event.node.position.x,y:event.node.position.y},startMembers}
  if(getSelectedEdges.value.length)removeSelectedEdges([...getSelectedEdges.value])
  const keep=new Set(group.members)
  const others=getSelectedNodes.value.filter(node=>!keep.has(node.id))
  if(others.length)removeSelectedNodes(others)
  const members=group.members.map(member=>findNode(member)).filter((node):node is GraphNode=>!!node)
  if(members.length)addSelectedNodes(members)
  return
 }
 dragSession={before}
}
function onNodeDrag(event:NodeDragEvent){
 if(!event?.node)return
 if(dragSession?.groupId&&isGroupNodeId(event.node.id)){
  const start=dragSession.startGroup,startMembers=dragSession.startMembers
  if(!start||!startMembers)return
  const dx=event.node.position.x-start.x,dy=event.node.position.y-start.y
  for(const [member,point] of startMembers){
   const node=findNode(member)
   if(!node)continue
   const x=point.x+dx,y=point.y+dy
   if(Math.abs(node.position.x-x)>0.001||Math.abs(node.position.y-y)>0.001)updateNode(member,{position:{x,y}})
  }
  return
 }
 const dragged=event.nodes?.length?event.nodes:[event.node]
 const moved=dragged.map(node=>node.id).filter(id=>itemIds.value.has(id))
 if(moved.length)syncGroupGeometry(moved)
}
function onNodeDragStop(event:NodeDragEvent){
 const session=dragSession
 dragSession=null
 if(!session||!event?.node)return
 const moved=new Set<string>()
 for(const node of event.nodes?.length?event.nodes:[event.node])if(node&&itemIds.value.has(node.id))moved.add(node.id)
 if(session.startMembers)for(const member of session.startMembers.keys())moved.add(member)
 if(!moved.size)return
 const positions={...layoutState.value.positions}
 let changed=false
 for(const id of moved){
  const node=findNode(id)
  if(!node)continue
  const point={x:roundCoordinate(node.position.x),y:roundCoordinate(node.position.y)}
  const current=positions[id]
  if(!current||current.x!==point.x||current.y!==point.y){positions[id]=point;changed=true}
 }
 if(!changed)return
 applyLayout({...layoutState.value,positions,links:layoutState.value.links,groups:layoutState.value.groups},session.before)
}

function clearEdgeSelection(){if(getSelectedEdges.value.length)removeSelectedEdges([...getSelectedEdges.value])}
function selectGroupMembers(groupId:string){
 const group=layoutState.value.groups.find(item=>item.id===groupId)
 if(!group)return
 clearEdgeSelection()
 const keep=new Set(group.members)
 const others=getSelectedNodes.value.filter(node=>!keep.has(node.id))
 if(others.length)removeSelectedNodes(others)
 const members=group.members.map(member=>findNode(member)).filter((node):node is GraphNode=>!!node)
 if(members.length)addSelectedNodes(members)
}
function selectOnlyCard(id:string){
 const node=findNode(id)
 clearEdgeSelection()
 const others=getSelectedNodes.value.filter(item=>item.id!==id)
 if(others.length)removeSelectedNodes(others)
 if(node&&!node.selected)addSelectedNodes([node])
}
function onNodeClick(event:NodeMouseEvent){
 const node=event.node
 if(!node)return
 if(isGroupNodeId(node.id)){selectGroupMembers(groupIdFromNode(node.id));return}
 if(!itemIds.value.has(node.id))return
 clearEdgeSelection()
 void requestOpenItem(node.id).then(opened=>{if(!opened&&inspectedId.value)selectOnlyCard(inspectedId.value)})
}
/** 卡片键盘入口：Enter/Space 打开详情；如需放弃未保存详情由弹框确认。 */
function activateCard(id:string){
 if(!itemIds.value.has(id))return
 selectOnlyCard(id)
 void requestOpenItem(id).then(opened=>{if(!opened&&inspectedId.value)selectOnlyCard(inspectedId.value)})
}
function onEdgeClick(event:EdgeMouseEvent){
 if(event.edge?.data?.manual!==true)return
 const selected=getSelectedNodes.value
 if(selected.length)removeSelectedNodes([...selected])
}
function onPaneClick(){searchOpen.value=false}

function isValidConnection(connection:Connection):boolean{
 // Vue Flow 校验既用于手柄连线，也用于重放现有边；已有边按端点有效放行，新连线才检查重复与自环。
 const existing=(connection as Connection&{id?:unknown}).id
 if(typeof existing==='string')return connection.source!==connection.target&&itemIds.value.has(connection.source)&&itemIds.value.has(connection.target)
 return canAddManualLink(layoutState.value,connection.source,connection.target,itemIds.value).ok
}
function onConnect(connection:Connection){
 const result=addManualLink(layoutState.value,connection.source,connection.target,itemIds.value)
 if(!result.ok){store.toast(result.reason,'error');return}
 applyLayout(result.state)
}
function disconnectSelectedEdges(){
 const edges=selectedManualEdges.value
 if(!edges.length)return
 const next=removeManualLinks(layoutState.value,edges.map(edge=>({source:edge.source,target:edge.target})))
 if(next===layoutState.value)return
 applyLayout(next)
}
function createGroupFromSelection(){
 const result=createGroup(layoutState.value,selectedCardIds.value,itemIds.value)
 if(!result.ok){store.toast(result.reason,'error');return}
 applyLayout(result.state)
 clearEdgeSelection()
 const members=result.group.members.map(member=>findNode(member)).filter((node):node is GraphNode=>!!node)
 const others=getSelectedNodes.value.filter(node=>!result.group.members.includes(node.id))
 if(others.length)removeSelectedNodes(others)
 if(members.length)addSelectedNodes(members)
 void nextTick(syncGroupSelection)
}
function ungroupFromSelection(){
 const next=ungroupSelection(layoutState.value,selectedCardIds.value)
 if(next===layoutState.value)return
 applyLayout(next)
}
function arrangeAll(){
 const next=arrangeBoard(layoutState.value,items.value)
 if(boardStateKey(next,items.value)!==currentKey.value)applyLayout(next)
 const duration=reducedMotion()?0:200
 void nextTick(()=>fitAll(duration))
}

function onInspectorDirty(value:boolean){
 if(!inspectedId.value){inspectorDirty.value=false;return}
 inspectorDirty.value=value
}

const guard=reactive<GuardState>({open:false,kind:'leave',message:'',targetId:null})
let guardResolve:((proceed:boolean)=>void)|undefined
const guardCancelButton=ref<HTMLButtonElement|null>(null)
function openGuard(kind:GuardState['kind'],targetId:string|null,message:string):Promise<boolean>{
 if(guardResolve)return Promise.resolve(false)
 guard.kind=kind;guard.targetId=targetId;guard.message=message;guard.open=true
 void nextTick(()=>guardCancelButton.value?.focus())
 return new Promise<boolean>(resolve=>{guardResolve=resolve})
}
function settleGuard(proceed:boolean){
 const resolve=guardResolve
 guardResolve=undefined
 guard.open=false
 resolve?.(proceed)
}
function discardAndContinue(){if(savingLayout.value)return;settleGuard(true)}
function cancelGuard(){if(savingLayout.value)return;settleGuard(false)}
async function saveLayoutAndContinue(){if(savingLayout.value)return;const ok=await saveLayout();if(ok)settleGuard(true)}
async function saveLayoutOnly(){
 if(savingLayout.value)return
 const ok=await saveLayout()
 if(ok&&inspectorDirty.value)guard.message='当前卡片详情有未保存的修改。请先在详情中保存，或放弃修改后继续。'
}
const guardTitle=computed(()=>{
 if(inspectorDirty.value)return guard.kind==='leave'?'离开创作画布？':'详情尚未保存'
 return guard.kind==='leave'?'布局尚未保存':'放弃当前修改？'
})
const guardDiscardLabel=computed(()=>guard.kind==='leave'?(inspectorDirty.value?'放弃修改并离开':'放弃布局并离开'):'放弃修改并继续')
const guardCanSaveAndLeave=computed(()=>guard.kind==='leave'&&layoutDirty.value&&!inspectorDirty.value)
const guardCanSaveLayoutOnly=computed(()=>inspectorDirty.value&&layoutDirty.value)

/** 保持当前缩放，仅平移画布，让选中的卡片完整落在侧栏/底部详情之外的可见区域。 */
function revealCardInView(id:string,duration=160){
 const point=layoutState.value.positions[id]
 const width=dimensions.value.width||0,height=dimensions.value.height||0
 if(!point||!width||!height)return
 const usable=usableRect()
 if(usable.width<=0||usable.height<=0)return
 const zoom=viewport.value.zoom||1
 const x=viewport.value.x+point.x*zoom,y=viewport.value.y+point.y*zoom
 const cardW=CARD_WIDTH*zoom,cardH=CARD_HEIGHT*zoom
 const left=usable.left,top=usable.top,right=usable.left+usable.width,bottom=usable.top+usable.height
 const pad=8
 let dx=0,dy=0
 if(cardW>=right-left-pad*2)dx=(left+right)/2-(x+cardW/2)
 else if(x<left+pad)dx=left+pad-x
 else if(x+cardW>right-pad)dx=right-pad-(x+cardW)
 if(cardH>=bottom-top-pad*2)dy=(top+bottom)/2-(y+cardH/2)
 else if(y<top+pad)dy=top+pad-y
 else if(y+cardH>bottom-pad)dy=bottom-pad-(y+cardH)
 if(Math.abs(dx)<0.5&&Math.abs(dy)<0.5)return
 void setViewport({x:viewport.value.x+dx,y:viewport.value.y+dy,zoom},{duration:reducedMotion()?0:duration})
}

async function requestOpenItem(id:string,reveal=true):Promise<boolean>{
 if(!itemIds.value.has(id))return false
 if(inspectedId.value===id)return true
 if(inspectedId.value&&inspectorDirty.value){
  const proceed=await openGuard('switch',id,'当前卡片详情有未保存的修改。请先保存详情，或放弃修改后继续。')
  if(!proceed)return false
  inspectorDirty.value=false
 }
 inspectedId.value=id
 inspectorDirty.value=false
 if(reveal)void nextTick(()=>revealCardInView(id))
 return true
}
async function requestCloseInspector(){
 if(!inspectedId.value)return
 if(inspectorDirty.value){
  const proceed=await openGuard('close',null,'当前卡片详情有未保存的修改。请先保存详情，或放弃修改后继续。')
  if(!proceed)return
  inspectorDirty.value=false
 }
 inspectedId.value=null
}
async function selectFromInspector(id:string){
 // 详情保存成功后先发 select、脏标记随后才刷新；等一个微任务再判断是否真的需要拦截。
 await nextTick()
 await openAndFocusCard(id)
}

async function openAndFocusCard(id:string){
 const opened=await requestOpenItem(id,false)
 if(!opened)return
 searchQuery.value=''
 searchOpen.value=false
 selectOnlyCard(id)
 await nextTick()
 focusCard(id,focusZoom(),140)
}
async function locateCategory(category:CategoryDef){
 const fallback=items.value.find(item=>category.kinds.includes(item.kind))?.id
 const target=itemIds.value.has(category.primary)?category.primary:fallback
 if(!target)return
 await openAndFocusCard(target)
}
function requestLeaveGuard(to:RouteLocationNormalized):Promise<boolean>|boolean{
 if(!project.value||to.fullPath===route.fullPath)return true
 if(!inspectorDirty.value&&!layoutDirty.value)return true
 const message=inspectorDirty.value
  ?'当前卡片详情有未保存的修改，画布布局也可能尚未保存。请先保存详情；也可以仅保存布局，或放弃修改后离开。'
  :'画布布局有未保存的修改。保存布局后即可继续，或放弃本次修改。'
 return openGuard('leave',null,message)
}
onBeforeRouteLeave(to=>requestLeaveGuard(to))
onBeforeRouteUpdate((to,from)=>to.fullPath===from.fullPath?true:requestLeaveGuard(to))

const searchResults=computed(()=>{
 const query=searchQuery.value.trim().toLowerCase()
 if(!query)return [] as CanvasItem[]
 return items.value.filter(item=>`${item.title} ${item.subtitle} ${kindLabel(item.kind)} ${item.id} ${item.refId}`.toLowerCase().includes(query)).slice(0,8)
})
const showSearchResults=computed(()=>searchOpen.value&&searchQuery.value.trim().length>0)
function onSearchFocus(){if(searchQuery.value.trim())searchOpen.value=true}
function onSearchInput(){searchOpen.value=true}
function onSearchKeydown(event:KeyboardEvent){
 if(event.key==='Escape'){searchOpen.value=false;(event.target as HTMLInputElement).blur();return}
 if(event.key==='Enter'){const first=searchResults.value[0];if(first){event.preventDefault();void openAndFocusCard(first.id)}}
}
function clearSearch(){searchQuery.value='';searchOpen.value=false;searchInput.value?.focus()}
function onDocPointerDown(event:PointerEvent){
 if(!searchWrap.value||!searchOpen.value)return
 if(!searchWrap.value.contains(event.target as Node))searchOpen.value=false
}

function isEditableTarget(target:EventTarget|null):boolean{
 const element=target as HTMLElement|null
 if(!element||typeof element.tagName!=='string')return false
 const tag=element.tagName.toLowerCase()
 return tag==='input'||tag==='textarea'||tag==='select'||element.isContentEditable===true
}
function onKeyup(event:KeyboardEvent){
 if(event.code==='Space'||event.key===' ')spaceHeld.value=false
}
function onWindowBlur(){spaceHeld.value=false}
function onKeydown(event:KeyboardEvent){
 if(guard.open)return
 const editable=isEditableTarget(event.target)||isEditableTarget(document.activeElement)
 if(!editable&&(event.code==='Space'||event.key===' '))spaceHeld.value=true
 const modifier=event.ctrlKey||event.metaKey
 if(!editable&&modifier&&!event.altKey&&event.key.toLowerCase()==='z'){
  event.preventDefault()
  if(event.shiftKey)redoLayout();else undoLayout()
  return
 }
 if(!editable&&modifier&&!event.altKey&&!event.shiftKey&&event.key.toLowerCase()==='y'){
  event.preventDefault()
  redoLayout()
  return
 }
 if(!editable&&!modifier&&!event.altKey&&(event.key==='Delete'||event.key==='Backspace')){
  if(selectedManualEdges.value.length){event.preventDefault();disconnectSelectedEdges()}
 }
}
function onBeforeUnload(event:BeforeUnloadEvent){
 if(project.value&&(inspectorDirty.value||layoutDirty.value)){event.preventDefault();event.returnValue=''}
}

onMounted(()=>{
 window.addEventListener('keydown',onKeydown)
 window.addEventListener('keyup',onKeyup)
 window.addEventListener('blur',onWindowBlur)
 window.addEventListener('beforeunload',onBeforeUnload)
 document.addEventListener('pointerdown',onDocPointerDown)
 if(typeof window.matchMedia==='function'){
  coarseQuery=window.matchMedia('(pointer: coarse)')
  coarsePointer.value=coarseQuery.matches
  coarseQuery.addEventListener?.('change',syncCoarsePointer)
  narrowQuery=window.matchMedia('(max-width: 720px)')
  narrowScreen.value=narrowQuery.matches
  narrowQuery.addEventListener?.('change',syncNarrowScreen)
 }
})
onBeforeUnmount(()=>{
 window.removeEventListener('keydown',onKeydown)
 window.removeEventListener('keyup',onKeyup)
 window.removeEventListener('blur',onWindowBlur)
 window.removeEventListener('beforeunload',onBeforeUnload)
 document.removeEventListener('pointerdown',onDocPointerDown)
 coarseQuery?.removeEventListener?.('change',syncCoarsePointer)
 narrowQuery?.removeEventListener?.('change',syncNarrowScreen)
 dragSession=null
 if(guardResolve){const resolve=guardResolve;guardResolve=undefined;guard.open=false;resolve(false)}
})
</script>

<template>
<div class="creative-canvas">
 <template v-if="project">
  <header class="canvas-topbar">
   <RouterLink class="back-link" :to="'/projects/'+project.id" aria-label="返回作品" title="返回作品工作区"><ArrowLeft :size="18" aria-hidden="true"/><span>返回作品</span></RouterLink>
   <span class="topbar-sep" aria-hidden="true"/>
   <h1 class="project-title" :title="project.title">{{ project.title }}</h1>
   <div class="status-group" role="status" aria-live="polite">
    <span :class="['status-pill','is-'+statusTone]">
     <LoaderCircle v-if="savingLayout" class="spin" :size="13" aria-hidden="true"/>
     <Check v-else-if="statusTone==='saved'" :size="13" aria-hidden="true"/>
     <CircleAlert v-else-if="statusTone==='error'" :size="13" aria-hidden="true"/>
     <i v-else class="status-dot" aria-hidden="true"/>
     {{ statusText }}
    </span>
    <span v-if="inspectorDirty" class="status-pill is-warn">详情未保存</span>
   </div>
   <div ref="searchWrap" class="board-search">
    <Search :size="15" aria-hidden="true"/>
    <input ref="searchInput" v-model="searchQuery" type="search" aria-label="搜索画布卡片" placeholder="搜索卡片…" autocomplete="off" @focus="onSearchFocus" @input="onSearchInput" @keydown="onSearchKeydown">
    <button v-if="searchQuery" type="button" class="search-clear" aria-label="清空搜索" @click="clearSearch"><X :size="13" aria-hidden="true"/></button>
    <div v-if="showSearchResults" class="search-pop" role="listbox" aria-label="卡片搜索结果">
     <button v-for="item in searchResults" :key="item.id" type="button" role="option" class="search-item" @click="openAndFocusCard(item.id)">
      <span class="search-kind">{{ kindLabel(item.kind) }}</span>
      <span class="search-text"><b>{{ item.title }}</b><small>{{ item.subtitle || '暂无补充说明' }}</small></span>
     </button>
     <p v-if="!searchResults.length" class="search-empty">没有匹配的卡片，试试其他关键词。</p>
    </div>
   </div>
   <button type="button" class="save-btn" :disabled="savingLayout" @click="saveLayout()">
    <LoaderCircle v-if="savingLayout" class="spin" :size="16" aria-hidden="true"/><Save v-else :size="16" aria-hidden="true"/><span>保存布局</span>
   </button>
  </header>

  <div :class="['canvas-stage',{'is-pan-mode':coarsePointer||spaceHeld}]">
   <VueFlow
    :nodes="flowNodes"
    :edges="flowEdges"
    :min-zoom="MIN_ZOOM"
    :max-zoom="MAX_ZOOM"
    :pan-on-drag="coarsePointer||spaceHeld?true:[1,2]"
    :selection-key-code="coarsePointer||spaceHeld?'Shift':true"
    :delete-key-code="null"
    :zoom-on-scroll="true"
    :zoom-on-pinch="true"
    :zoom-on-double-click="false"
    :pan-on-scroll="false"
    :nodes-draggable="true"
    :nodes-connectable="true"
    :elements-selectable="true"
    :select-nodes-on-drag="true"
    :nodes-focusable="false"
    :edges-focusable="false"
    :disable-keyboard-a11y="true"
    :apply-default="true"
    :fit-view-on-init="false"
    :connect-on-click="true"
    :connection-radius="26"
    :is-valid-connection="isValidConnection"
    @pane-ready="handlePaneReady"
    @pane-click="onPaneClick"
    @node-click="onNodeClick"
    @node-drag-start="onNodeDragStart"
    @node-drag="onNodeDrag"
    @node-drag-stop="onNodeDragStop"
    @edge-click="onEdgeClick"
    @connect="onConnect"
   >
    <template #node-card="nodeProps">
     <BoardCardNode :item="nodeProps.data.item" :selected="nodeProps.selected" :connectable="nodeProps.connectable" @open="activateCard(nodeProps.id)"/>
    </template>
    <template #node-board-group="nodeProps">
     <BoardGroupNode :name="nodeProps.data.name" :count="nodeProps.data.count" :selected="nodeProps.data.selected===true"/>
    </template>
   </VueFlow>

   <nav v-if="!(inspectedItem&&narrowScreen)" class="canvas-rail" aria-label="快速定位">
    <button v-for="category in categories" :key="category.id" type="button" :class="['rail-btn',{active:activeCategoryId===category.id}]" :aria-label="category.title" :title="category.title" @click="locateCategory(category)">
     <component :is="category.icon" :size="18" aria-hidden="true"/>
     <span>{{ category.label }}</span>
    </button>
   </nav>

   <div class="canvas-toolbar" role="toolbar" aria-label="画布工具">
    <button type="button" class="tool-btn sq" aria-label="缩小" title="缩小" @click="doZoomOut"><Minus :size="16" aria-hidden="true"/></button>
    <span class="zoom-readout" title="当前缩放">{{ zoomPercent }}%</span>
    <button type="button" class="tool-btn sq" aria-label="放大" title="放大" @click="doZoomIn"><Plus :size="16" aria-hidden="true"/></button>
    <span class="tool-divider" aria-hidden="true"/>
    <button type="button" class="tool-btn" aria-label="适应画布" title="适应画布：查看全部卡片" @click="fitAll()"><Maximize2 :size="15" aria-hidden="true"/><span>适应画布</span></button>
    <button type="button" class="tool-btn" aria-label="整理布局" title="整理布局：按顺序整齐排列卡片" @click="arrangeAll"><LayoutGrid :size="15" aria-hidden="true"/><span>整理布局</span></button>
    <span class="tool-divider" aria-hidden="true"/>
    <button type="button" class="tool-btn sq" aria-label="撤销" :title="undoStack.length?'撤销 (Ctrl+Z)':'没有可撤销的布局操作'" :disabled="!undoStack.length" @click="undoLayout"><Undo2 :size="16" aria-hidden="true"/></button>
    <button type="button" class="tool-btn sq" aria-label="重做" :title="redoStack.length?'重做 (Ctrl+Shift+Z)':'没有可重做的布局操作'" :disabled="!redoStack.length" @click="redoLayout"><Redo2 :size="16" aria-hidden="true"/></button>
    <template v-if="canGroup||canUngroup||selectedManualEdges.length">
     <span class="tool-divider" aria-hidden="true"/>
     <button v-if="canGroup" type="button" class="tool-btn" aria-label="编组" title="把选中的卡片编为一组" @click="createGroupFromSelection"><GroupIcon :size="15" aria-hidden="true"/><span>编组</span></button>
     <button v-if="canUngroup" type="button" class="tool-btn" aria-label="解组" title="解散选中的分组" @click="ungroupFromSelection"><UngroupIcon :size="15" aria-hidden="true"/><span>解组</span></button>
     <button v-if="selectedManualEdges.length" type="button" class="tool-btn danger" aria-label="断开连线" title="断开选中的参考连线（Delete）" @click="disconnectSelectedEdges"><Unlink :size="15" aria-hidden="true"/><span>断开连线</span></button>
    </template>
   </div>

   <aside v-if="inspectedItem" class="canvas-inspector" aria-label="卡片详情">
    <header class="inspector-head">
     <div class="inspector-heading">
      <span :class="['kind-badge',{script:isScriptKind(inspectedItem.kind)}]">{{ kindLabel(inspectedItem.kind) }}</span>
      <h2 class="inspector-title" :title="inspectedItem.title">{{ inspectedItem.title }}</h2>
      <span v-if="inspectorDirty" class="dirty-dot" title="详情有未保存修改" aria-label="详情有未保存修改"/>
     </div>
     <button type="button" class="inspector-close" aria-label="关闭详情" title="关闭详情" @click="requestCloseInspector"><X :size="18" aria-hidden="true"/></button>
    </header>
    <div class="inspector-body">
     <ScriptInspector v-if="isScriptKind(inspectedItem.kind)" :key="inspectedItem.id" :project="project" :item="inspectedItem" @dirty="onInspectorDirty" @select="selectFromInspector"/>
     <VisualInspector v-else :key="inspectedItem.id" :project="project" :item="inspectedItem" @dirty="onInspectorDirty" @select="selectFromInspector"/>
    </div>
   </aside>
  </div>
 </template>
 <div v-else class="canvas-missing" role="alert">
  <FolderSearch :size="34" aria-hidden="true"/>
  <h1>找不到这条作品</h1>
  <p>作品可能已被移除，或当前工作区没有访问权限。</p>
  <RouterLink to="/projects" class="missing-link">返回我的作品</RouterLink>
 </div>

 <Transition name="canvas-fade">
  <div v-if="guard.open" class="canvas-modal-backdrop" @click.self="cancelGuard">
   <div class="canvas-modal" role="alertdialog" aria-modal="true" aria-labelledby="canvas-guard-title" aria-describedby="canvas-guard-message" @keydown.esc.stop="cancelGuard">
    <h2 id="canvas-guard-title">{{ guardTitle }}</h2>
    <p id="canvas-guard-message">{{ guard.message }}</p>
    <p v-if="layoutError" class="guard-error" role="alert">布局保存失败，请重试或检查远端数据库连接。</p>
    <div class="guard-actions">
     <button ref="guardCancelButton" type="button" class="guard-btn" :disabled="savingLayout" @click="cancelGuard">取消</button>
     <button v-if="guardCanSaveLayoutOnly" type="button" class="guard-btn" :disabled="savingLayout" @click="saveLayoutOnly">保存布局</button>
     <button type="button" class="guard-btn danger" :disabled="savingLayout" @click="discardAndContinue">{{ guardDiscardLabel }}</button>
     <button v-if="guardCanSaveAndLeave" type="button" class="guard-btn primary" :disabled="savingLayout" @click="saveLayoutAndContinue">{{ savingLayout?'正在保存…':'保存布局并继续' }}</button>
    </div>
   </div>
  </div>
 </Transition>
</div>
</template>

<style scoped>
.creative-canvas{--cv-bg:#101115;--cv-panel:#1b1d23;--cv-input:#121419;--cv-line:#33363f;--cv-ink:#f4f5f7;--cv-muted:#a4a9b6;--cv-accent:#62e6d1;--cv-accent-ink:#0c1615;--cv-purple:#a78bfa;--cv-danger:#ff8f7a;--cv-warn:#f2c46d;position:relative;display:flex;flex-direction:column;width:100%;height:100vh;height:100dvh;min-height:0;overflow:hidden;background:var(--cv-bg);color:var(--cv-ink);font-family:-apple-system,BlinkMacSystemFont,'Segoe UI','PingFang SC','Hiragino Sans GB','Microsoft YaHei',sans-serif;font-size:13px;line-height:1.45;isolation:isolate}
.creative-canvas button{font-family:inherit}
.creative-canvas .back-link:focus-visible,.creative-canvas .save-btn:focus-visible,.creative-canvas .rail-btn:focus-visible,.creative-canvas .tool-btn:focus-visible,.creative-canvas .inspector-close:focus-visible,.creative-canvas .search-item:focus-visible,.creative-canvas .guard-btn:focus-visible,.creative-canvas .missing-link:focus-visible{outline:2px solid var(--cv-accent);outline-offset:2px}

/* 顶栏 */
.canvas-topbar{position:relative;z-index:40;flex:none;display:flex;align-items:center;gap:8px 10px;min-height:56px;padding:8px 14px;background:var(--cv-panel);border-bottom:1px solid var(--cv-line)}
.back-link{display:inline-flex;align-items:center;gap:5px;flex:none;min-height:36px;padding:0 8px 0 4px;border-radius:9px;color:var(--cv-muted);font-size:13px;font-weight:500;white-space:nowrap;text-decoration:none;transition:color .15s,background .15s}
.back-link:hover{color:var(--cv-ink);background:rgba(255,255,255,.06)}
.topbar-sep{flex:none;width:1px;height:20px;background:var(--cv-line)}
.project-title{flex:1 1 80px;min-width:0;margin:0;color:var(--cv-ink);font-size:15px;font-weight:600;line-height:1.3;letter-spacing:.01em;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.status-group{flex:none;display:flex;align-items:center;flex-wrap:wrap;gap:6px;min-width:0}
.status-pill{display:inline-flex;align-items:center;gap:5px;min-height:26px;padding:0 9px;border:1px solid var(--cv-line);border-radius:999px;background:var(--cv-input);color:var(--cv-muted);font-size:12px;line-height:1;white-space:nowrap}
.status-dot{display:inline-block;flex:none;width:6px;height:6px;border-radius:50%;background:currentColor}
.status-pill.is-saved{color:var(--cv-accent);border-color:rgba(98,230,209,.28)}
.status-pill.is-dirty,.status-pill.is-warn{color:var(--cv-warn);border-color:rgba(242,196,109,.3)}
.status-pill.is-error{color:var(--cv-danger);border-color:rgba(255,143,122,.36)}
.status-pill.is-saving{color:#c2c9d6}
.board-search{position:relative;flex:0 1 216px;min-width:150px;margin-left:auto;display:flex;align-items:center;gap:6px;height:36px;padding:0 8px 0 10px;border:1px solid var(--cv-line);border-radius:10px;background:var(--cv-input);color:var(--cv-muted);transition:border-color .15s,box-shadow .15s}
.board-search:focus-within{border-color:rgba(98,230,209,.6);box-shadow:0 0 0 3px rgba(98,230,209,.12)}
.board-search>svg{flex:none}
.creative-canvas .board-search input{flex:1;width:100%;min-width:0;height:32px;min-height:32px;padding:0;border:0;border-radius:0;background:transparent;color:var(--cv-ink);font-size:13px;line-height:1.4;outline:none;box-shadow:none;appearance:none;-webkit-appearance:none}
.creative-canvas .board-search input::placeholder{color:#7c8291}
.creative-canvas .board-search input:focus{border:0;box-shadow:none;outline:none}
.creative-canvas .board-search input::-webkit-search-cancel-button{display:none}
.search-clear{display:inline-flex;align-items:center;justify-content:center;flex:none;width:22px;height:22px;padding:0;border:0;border-radius:6px;background:transparent;color:var(--cv-muted)}
.search-clear:hover{background:rgba(255,255,255,.08);color:var(--cv-ink)}
.search-pop{position:absolute;top:calc(100% + 8px);right:0;z-index:60;display:flex;flex-direction:column;gap:2px;width:min(320px,calc(100vw - 20px));max-height:min(340px,60dvh);overflow-y:auto;padding:6px;border:1px solid var(--cv-line);border-radius:12px;background:var(--cv-panel);box-shadow:0 18px 44px rgba(0,0,0,.45)}
.search-item{display:flex;align-items:flex-start;gap:8px;width:100%;padding:8px;border:0;border-radius:9px;background:transparent;text-align:left;color:var(--cv-ink)}
.search-item:hover,.search-item:focus-visible{background:rgba(255,255,255,.06)}
.search-kind{flex:none;margin-top:1px;padding:2px 6px;border-radius:6px;background:rgba(255,255,255,.07);color:var(--cv-muted);font-size:11px;line-height:1.4;white-space:nowrap}
.search-text{display:flex;flex-direction:column;gap:2px;min-width:0}
.search-text b{font-size:13px;font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.search-text small{font-size:12px;color:var(--cv-muted);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.search-empty{padding:12px 10px;color:var(--cv-muted);font-size:12px;text-align:center}
.save-btn{display:inline-flex;align-items:center;justify-content:center;gap:6px;flex:none;min-height:36px;padding:0 14px;border:1px solid transparent;border-radius:10px;background:var(--cv-accent);color:var(--cv-accent-ink);font-size:13px;font-weight:650;line-height:1;white-space:nowrap;transition:filter .15s,transform .15s}
.save-btn:hover:not(:disabled){filter:brightness(1.06)}
.save-btn:active:not(:disabled){transform:translateY(1px)}
.save-btn:disabled{opacity:.62;cursor:not-allowed}

/* 画布与 Vue Flow 覆盖 */
.canvas-stage{position:relative;flex:1;min-width:0;min-height:0;overflow:hidden;background-color:var(--cv-bg);background-image:radial-gradient(rgba(255,255,255,.075) 1px,transparent 1.2px);background-size:24px 24px}
.canvas-stage :deep(.vue-flow){background:transparent;font-family:inherit}
.canvas-stage.is-pan-mode :deep(.vue-flow__pane){cursor:grab}
.canvas-stage :deep(.vue-flow__pane.dragging){cursor:grabbing}
.canvas-stage :deep(.vue-flow__node){color:var(--cv-ink);font-family:inherit;touch-action:none}
.canvas-stage :deep(.vue-flow__pane),.canvas-stage :deep(.vue-flow__handle){touch-action:none}
.canvas-stage :deep(.vue-flow__node-card){width:260px;height:196px;padding:0;border:0;background:none}
.canvas-stage :deep(.vue-flow__node-board-group){padding:0;border:0;background:none}
.canvas-stage :deep(.vue-flow__node-board-group.draggable){cursor:grab}
.canvas-stage :deep(.vue-flow__node-board-group.draggable.dragging){cursor:grabbing}
.canvas-stage :deep(.vue-flow__handle){width:10px;height:10px;min-width:10px;min-height:10px;border:1.5px solid #6b7280;border-radius:50%;background:var(--cv-panel);transition:background .15s,border-color .15s,box-shadow .15s}
.canvas-stage :deep(.vue-flow__handle)::after{content:'';position:absolute;inset:-9px;border-radius:50%}
.canvas-stage :deep(.vue-flow__node-card:hover .vue-flow__handle),.canvas-stage :deep(.vue-flow__node-card.selected .vue-flow__handle){border-color:var(--cv-accent);background:var(--cv-input)}
.canvas-stage :deep(.vue-flow__handle:hover),.canvas-stage :deep(.vue-flow__handle.connecting){border-color:var(--cv-accent);background:var(--cv-accent);box-shadow:0 0 0 4px rgba(98,230,209,.22)}
.canvas-stage :deep(.vue-flow__edge-path){stroke:#4c5160;stroke-width:1.4}
.canvas-stage :deep(.vue-flow__connection-path){stroke:var(--cv-accent);stroke-width:1.6;stroke-dasharray:5 4}
.canvas-stage :deep(.vue-flow__edge.edge-business){pointer-events:none}
.canvas-stage :deep(.vue-flow__edge.edge-reference){cursor:pointer}
.canvas-stage :deep(.vue-flow__edge.edge-reference .vue-flow__edge-path){stroke:var(--cv-accent);stroke-width:1.6;stroke-dasharray:6 5;opacity:.85}
.canvas-stage :deep(.vue-flow__edge.edge-reference:hover .vue-flow__edge-path){stroke-width:2;opacity:1}
.canvas-stage :deep(.vue-flow__edge.edge-reference.selected .vue-flow__edge-path){stroke:#b8fff4;stroke-width:2.4;opacity:1}
.canvas-stage :deep(.vue-flow__selection){border:1px solid rgba(98,230,209,.6);border-radius:4px;background:rgba(98,230,209,.08)}
.canvas-stage :deep(.vue-flow__nodesselection-rect){border:1px dashed rgba(98,230,209,.55);border-radius:10px;background:transparent}

/* 左侧快速定位条 */
.canvas-rail{position:absolute;left:14px;top:50%;z-index:10;display:flex;flex-direction:column;gap:4px;padding:6px;border:1px solid var(--cv-line);border-radius:14px;background:rgba(27,29,35,.94);box-shadow:0 14px 34px rgba(0,0,0,.38);transform:translateY(-50%);backdrop-filter:blur(6px)}
.rail-btn{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:3px;width:48px;min-height:48px;padding:5px 2px;border:0;border-radius:10px;background:transparent;color:var(--cv-muted);font-size:11px;line-height:1.2;transition:background .15s,color .15s}
.rail-btn:hover{background:rgba(255,255,255,.06);color:var(--cv-ink)}
.rail-btn.active{background:rgba(98,230,209,.12);color:var(--cv-accent)}
.rail-btn span{white-space:nowrap}

/* 底部工具栏 */
.canvas-toolbar{position:absolute;left:50%;bottom:14px;z-index:12;display:flex;align-items:center;justify-content:center;flex-wrap:wrap;gap:2px;width:max-content;max-width:calc(100% - 20px);padding:5px 6px;border:1px solid var(--cv-line);border-radius:13px;background:rgba(27,29,35,.96);box-shadow:0 14px 34px rgba(0,0,0,.4);transform:translateX(-50%)}
.tool-btn{display:inline-flex;align-items:center;justify-content:center;gap:5px;min-height:34px;padding:0 9px;border:0;border-radius:8px;background:transparent;color:var(--cv-muted);font-size:12px;font-weight:550;line-height:1;white-space:nowrap;transition:background .15s,color .15s}
.tool-btn.sq{width:34px;padding:0}
.tool-btn:hover:not(:disabled){background:rgba(255,255,255,.07);color:var(--cv-ink)}
.tool-btn:disabled{opacity:.36}
.tool-btn.danger{color:var(--cv-danger)}
.tool-btn.danger:hover:not(:disabled){background:rgba(255,143,122,.12);color:var(--cv-danger)}
.zoom-readout{min-width:42px;text-align:center;color:var(--cv-muted);font-size:12px;line-height:1;font-variant-numeric:tabular-nums}
.tool-divider{flex:none;width:1px;height:18px;margin:0 3px;background:var(--cv-line)}

/* 详情抽屉壳 */
.canvas-inspector{position:absolute;top:12px;right:12px;bottom:12px;z-index:20;display:flex;flex-direction:column;width:368px;max-width:calc(100% - 24px);overflow:hidden;border:1px solid var(--cv-line);border-radius:16px;background:var(--cv-panel);color:var(--cv-ink);box-shadow:0 24px 60px rgba(0,0,0,.5)}
.inspector-head{flex:none;display:flex;align-items:center;justify-content:space-between;gap:8px;min-height:50px;padding:8px 8px 8px 14px;border-bottom:1px solid var(--cv-line);background:var(--cv-panel)}
.inspector-heading{display:flex;align-items:center;gap:8px;flex:1;min-width:0}
.kind-badge{flex:none;padding:2px 7px;border-radius:6px;background:rgba(255,255,255,.07);color:var(--cv-muted);font-size:11px;font-weight:600;line-height:1.5;white-space:nowrap}
.kind-badge.script{background:rgba(167,139,250,.16);color:#c9b8ff}
.inspector-title{min-width:0;margin:0;color:var(--cv-ink);font-size:14px;font-weight:600;line-height:1.35;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.dirty-dot{flex:none;width:7px;height:7px;border-radius:50%;background:var(--cv-warn);box-shadow:0 0 0 3px rgba(242,196,109,.18)}
.inspector-close{display:inline-flex;align-items:center;justify-content:center;flex:none;width:36px;height:36px;padding:0;border:0;border-radius:9px;background:transparent;color:var(--cv-muted);transition:background .15s,color .15s}
.inspector-close:hover{background:rgba(255,255,255,.07);color:var(--cv-ink)}
.inspector-body{flex:1;min-height:0;overflow-x:hidden;overflow-y:auto;padding:14px 14px 20px;color:var(--cv-ink);scrollbar-width:thin;scrollbar-color:#3a3e48 transparent;overscroll-behavior:contain}

/* 失效项目回退 */
.canvas-missing{flex:1;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:10px;padding:32px 20px;text-align:center;color:var(--cv-muted)}
.canvas-missing>svg{color:#7d8391}
.canvas-missing h1{margin:0;color:var(--cv-ink);font-size:20px;font-weight:650}
.canvas-missing p{margin:0;max-width:36ch;color:var(--cv-muted);font-size:13px;line-height:1.65}
.missing-link{display:inline-flex;align-items:center;justify-content:center;min-height:38px;margin-top:6px;padding:0 16px;border-radius:10px;background:var(--cv-accent);color:var(--cv-accent-ink);font-size:13px;font-weight:650;text-decoration:none}

/* 脏保护弹框 */
.canvas-modal-backdrop{position:fixed;inset:0;z-index:80;display:flex;align-items:center;justify-content:center;padding:16px;background:rgba(6,8,12,.68);backdrop-filter:blur(3px)}
.canvas-modal{width:min(420px,100%);max-height:calc(100vh - 32px);max-height:calc(100dvh - 32px);overflow:auto;padding:18px;border:1px solid var(--cv-line);border-radius:16px;background:var(--cv-panel);color:var(--cv-ink);box-shadow:0 28px 70px rgba(0,0,0,.55)}
.canvas-modal h2{margin:0 0 8px;color:var(--cv-ink);font-size:16px;font-weight:650;line-height:1.4}
.canvas-modal p{margin:0 0 16px;color:var(--cv-muted);font-size:13px;line-height:1.65;overflow-wrap:anywhere}
.canvas-modal .guard-error{margin:-6px 0 14px;padding:8px 10px;border:1px solid rgba(255,143,122,.36);border-radius:9px;background:rgba(255,143,122,.09);color:var(--cv-danger);font-size:12px;line-height:1.55}
.guard-actions{display:flex;align-items:center;justify-content:flex-end;flex-wrap:wrap;gap:8px}
.guard-btn{display:inline-flex;align-items:center;justify-content:center;min-height:36px;padding:0 13px;border:1px solid var(--cv-line);border-radius:10px;background:var(--cv-input);color:var(--cv-ink);font-size:13px;font-weight:600;white-space:nowrap;transition:background .15s,border-color .15s,filter .15s}
.guard-btn:hover:not(:disabled){background:#242732}
.guard-btn.primary{border-color:transparent;background:var(--cv-accent);color:var(--cv-accent-ink)}
.guard-btn.primary:hover:not(:disabled){filter:brightness(1.06)}
.guard-btn.danger{border-color:rgba(255,143,122,.35);color:var(--cv-danger)}
.guard-btn.danger:hover:not(:disabled){background:rgba(255,143,122,.1)}
.guard-btn:disabled{opacity:.5}
.canvas-fade-enter-active,.canvas-fade-leave-active{transition:opacity .15s ease}
.canvas-fade-enter-from,.canvas-fade-leave-to{opacity:0}
.spin{animation:canvas-spin .9s linear infinite}
@keyframes canvas-spin{to{transform:rotate(360deg)}}

@media (max-width:720px){
 .canvas-topbar{flex-wrap:wrap;gap:6px 8px;min-height:0;padding:8px 10px}
 .back-link{order:1;padding:0 6px 0 2px}
 .topbar-sep{display:none}
 .project-title{order:2;flex:1 1 60px;font-size:14px}
 .save-btn{order:3;min-height:34px;margin-left:auto;padding:0 12px}
 .status-group{order:4;flex:0 1 auto}
 .board-search{order:5;flex:1 1 110px;min-width:90px;height:36px;margin-left:0}
 .search-pop{left:0;right:0;width:auto}
 .status-pill{min-height:24px;padding:0 7px;font-size:11px}
 .canvas-rail{left:8px;top:44%;padding:5px;border-radius:12px}
 .rail-btn{width:44px;min-height:44px;padding:4px 1px;font-size:10px}
 .canvas-toolbar{bottom:10px;border-radius:12px}
 .canvas-inspector{inset:auto 0 0 0;width:100%;max-width:none;height:56%;max-height:none;border:0;border-top:1px solid var(--cv-line);border-radius:16px 16px 0 0;box-shadow:0 -18px 44px rgba(0,0,0,.5);z-index:30}
 .inspector-head{border-radius:16px 16px 0 0}
 .inspector-body{padding:12px 12px 24px}
}
@media (max-width:560px){
 .canvas-toolbar{max-width:calc(100% - 12px);padding:4px}
 .canvas-toolbar .tool-btn{width:34px;padding:0}
 .canvas-toolbar .tool-btn span{display:none}
}
@media (max-width:360px){
 .save-btn{padding:0 10px}
 .status-group{gap:4px}
 .status-pill{padding:0 6px}
}
@media (prefers-reduced-motion:reduce){
 .creative-canvas *,.creative-canvas *::before,.creative-canvas *::after{animation-duration:.001ms!important;animation-iteration-count:1!important;transition-duration:.001ms!important;scroll-behavior:auto!important}
 .spin{animation:none!important}
}
</style>
