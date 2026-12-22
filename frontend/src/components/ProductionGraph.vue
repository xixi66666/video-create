<script setup lang="ts">
import {computed,nextTick,onBeforeUnmount,onMounted,ref,watch} from 'vue'
import {stages,statusNames,type Catalog,type NodeDefinition,type NodeStatus,type Project} from '../lib/domain'

const props=withDefaults(defineProps<{catalog:Catalog;project?:Project;selectedId?:string}>(),{selectedId:''})
const emit=defineEmits<{select:[id:string]}>()

const VIEW_W=1280
const VIEW_H=456
const MARGIN_X=16
const COL_W=96
const COL_GAP=48
const CENTER_Y=253
const ROW_STEP=43
const RULER_Y=34
const TOP_BUS=[42,49,56] as const
const LANE_MIN=60
const LANE_MAX=82.5
const CORNER_RADIUS=7
const FLOW_SPACING=28
const FLOW_CYCLE=0.54
const HOVER_DELAY=240

// 节点内简明动作名，完整名称保留在目录与可访问名称中；未知编号回退为原名并省略显示。
const SHORT_NAMES:Record<string,string>={
 N02:'盘点条件',N03:'确定观众',N04:'账号定位',N05:'设计栏目',N06:'建立主页',N07:'制作规范',
 N08:'捕捉想法',N09:'解释来源',N10:'观众问题',N11:'验证需求',N12:'分析内容',N13:'选择切口',N14:'评估选题',N15:'写选题卡',
 N16:'收集案例',N17:'实际验证',N18:'确定结论',N19:'选择形式',N20:'写内容大纲',N21:'写开头',N22:'写完整脚本',N23:'口语试读',N24:'分镜清单',
 N25:'准备拍摄',N26:'准备演示',N27:'拍摄主体',N28:'录制旁白',N29:'补充画面',N30:'整理备份',
 N31:'粗剪',N32:'精剪',N33:'制作字幕',N34:'说明画面',N35:'处理声音',N36:'调整画面',N37:'导出母版',
 N38:'写标题',N39:'做封面',N40:'写配文',N41:'发布检查',N42:'上传设置',N43:'确认发布',N44:'检查结果',
 N45:'收集反馈',N46:'记录数据',N47:'分析表现',N48:'下次改进',N49:'沉淀资产',N50:'副业价值',
}

const VISUAL_BY_STATUS:Record<NodeStatus,string>={
 NOT_STARTED:'not-started',DRAFT:'draft',COMPLETED:'completed',SKIPPED:'skipped',NEEDS_REVALIDATION:'revalidation',
}

interface NodeLayout {id:string;name:string;def:NodeDefinition;stage:string;col:number;row:number;cx:number;cy:number;leftPct:string;topPct:string;topPctNum:number}
interface ColumnLayout {id:string;label:string;code:string;cx:number;index:number;leftPct:string;nodes:NodeLayout[]}
interface ChevronLayout {x:number;y:number;angle:number}
interface EdgeLayout {id:string;from:string;to:string;kind:'vertical'|'inter'|'lane'|'skip';d:string;length:number;chevron:ChevronLayout}
interface TickLayout {key:string;x:number;y1:number;y2:number;major:boolean}
interface GraphLayout {columns:ColumnLayout[];nodes:NodeLayout[];byId:Map<string,NodeLayout>;edges:EdgeLayout[];ticks:TickLayout[]}
interface EdgeSeed {id:string;from:string;to:string;kind:EdgeLayout['kind'];s:NodeLayout;t:NodeLayout;order:number;lane?:number;riseLane?:number;dropLane?:number;topLane?:number}
interface LaneRequest {gap:number;y0:number;y1:number;order:number;apply:(lane:number)=>void}

const fmt=(value:number)=>Number(value.toFixed(2)).toString()

function roundedPath(points:{x:number;y:number}[],radius:number):string{
 const pts=points.filter((point,index)=>index===0||Math.hypot(point.x-points[index-1].x,point.y-points[index-1].y)>0.01)
 if(pts.length<2)return ''
 let d=`M${fmt(pts[0].x)} ${fmt(pts[0].y)}`
 for(let i=1;i<pts.length-1;i++){
  const prev=pts[i-1],cur=pts[i],next=pts[i+1]
  const inLen=Math.hypot(cur.x-prev.x,cur.y-prev.y),outLen=Math.hypot(next.x-cur.x,next.y-cur.y)
  const r=Math.min(radius,inLen/2,outLen/2)
  const ax=cur.x-((cur.x-prev.x)/inLen)*r,ay=cur.y-((cur.y-prev.y)/inLen)*r
  const bx=cur.x+((next.x-cur.x)/outLen)*r,by=cur.y+((next.y-cur.y)/outLen)*r
  d+=`L${fmt(ax)} ${fmt(ay)}Q${fmt(cur.x)} ${fmt(cur.y)} ${fmt(bx)} ${fmt(by)}`
 }
 const last=pts[pts.length-1]
 return `${d}L${fmt(last.x)} ${fmt(last.y)}`
}

function laneOffset(index:number,count:number):number{
 if(count<=1)return 72
 if(count===2)return 66+index*12
 if(count===3)return 64+index*8
 return LANE_MIN+((LANE_MAX-LANE_MIN)*index)/Math.max(1,count-1)
}

function buildLayout(catalog:Catalog):GraphLayout{
 const stageOrder=Object.keys(stages)
 const grouped=new Map<string,NodeDefinition[]>()
 for(const id of stageOrder)grouped.set(id,[])
 for(const node of catalog.nodes??[]){
  if(!grouped.has(node.stage)){stageOrder.push(node.stage);grouped.set(node.stage,[])}
  grouped.get(node.stage)!.push(node)
 }
 const colCount=stageOrder.length
 const step=colCount>1?(VIEW_W-MARGIN_X*2-COL_W)/(colCount-1):0
 const columns:ColumnLayout[]=[]
 stageOrder.forEach((stageId,index)=>{
  const cx=colCount>1?MARGIN_X+COL_W/2+step*index:VIEW_W/2
  const defs=grouped.get(stageId)??[]
  const nodes:NodeLayout[]=defs.map((def,row)=>{
   const cy=CENTER_Y+(row-(defs.length-1)/2)*ROW_STEP
   const topPctNum=(cy/VIEW_H)*100
   return {id:def.id,name:def.name,def,stage:stageId,col:index,row,cx,cy,leftPct:`${((cx/VIEW_W)*100).toFixed(4)}%`,topPct:`${topPctNum.toFixed(4)}%`,topPctNum}
  })
  columns.push({id:stageId,label:stages[stageId]??stageId,code:String(index+1).padStart(2,'0'),cx,index,leftPct:`${((cx/VIEW_W)*100).toFixed(4)}%`,nodes})
 })
 const nodes=columns.flatMap(column=>column.nodes)
 const byId=new Map(nodes.map(node=>[node.id,node]))
 const colCenters=columns.map(column=>column.cx)

 const seeds:EdgeSeed[]=[]
 const requests:LaneRequest[]=[]
 const skipSeeds:EdgeSeed[]=[]
 let order=0
 for(const column of columns){
  for(const target of column.nodes){
   for(const dep of target.def.dependsOn){
    const source=byId.get(dep)
    if(!source)continue
    order++
    const id=`${source.id}->${target.id}`
    if(source.col===target.col){
     if(target.row<=source.row)continue
     if(target.row-source.row===1){
      seeds.push({id,from:source.id,to:target.id,kind:'vertical',s:source,t:target,order})
     }else{
      const seed:EdgeSeed={id,from:source.id,to:target.id,kind:'lane',s:source,t:target,order}
      seeds.push(seed)
      requests.push({gap:source.col,y0:source.cy,y1:target.cy,order,apply:lane=>{seed.lane=lane}})
     }
    }else if(target.col>source.col){
     if(target.col-source.col===1){
      seeds.push({id,from:source.id,to:target.id,kind:'inter',s:source,t:target,order})
     }else{
      // 跨阶段依赖统一走顶部总线分道，底部留白用于节点呼吸与箭头可见。
      const seed:EdgeSeed={id,from:source.id,to:target.id,kind:'skip',s:source,t:target,order}
      seeds.push(seed);skipSeeds.push(seed)
     }
    }
   }
  }
 }

 const groups=new Map<string,{riseGap:number;dropGap:number;seeds:EdgeSeed[]}>()
 for(const seed of skipSeeds){
  const riseGap=seed.s.col,dropGap=seed.t.col-1
  const key=`${seed.s.id}|${riseGap}|${dropGap}|${seed.t.col}`
  let group=groups.get(key)
  if(!group){const created={riseGap,dropGap,seeds:[] as EdgeSeed[]};groups.set(key,created);group=created}
  group.seeds.push(seed)
 }
 // 同一源节点发往同一目标列的跨阶段依赖共用一条顶部总线与升降分道。
 const topEnds:number[]=[]
 for(const group of [...groups.values()].sort((a,b)=>a.riseGap-b.riseGap||a.dropGap-b.dropGap||a.seeds[0].order-b.seeds[0].order)){
  let lane=topEnds.findIndex(last=>last<group.riseGap)
  if(lane<0){lane=topEnds.length;topEnds.push(group.dropGap)}else topEnds[lane]=group.dropGap
  const topLane=Math.min(lane,TOP_BUS.length-1)
  for(const seed of group.seeds)seed.topLane=topLane
 }
 for(const group of groups.values()){
  const first=group.seeds[0]
  const busY=TOP_BUS[first.topLane??0]
  const sy=first.s.cy,targetYs=group.seeds.map(item=>item.t.cy)
  const groupOrder=Math.min(...group.seeds.map(item=>item.order))
  requests.push({gap:group.riseGap,y0:Math.min(sy,busY),y1:Math.max(sy,busY),order:groupOrder,apply:lane=>{for(const item of group.seeds)item.riseLane=lane}})
  requests.push({gap:group.dropGap,y0:Math.min(busY,...targetYs),y1:Math.max(busY,...targetYs),order:groupOrder+0.5,apply:lane=>{for(const item of group.seeds)item.dropLane=lane}})
 }

 const gapCount=Math.max(0,columns.length-1)
 const laneEnds:number[][]=Array.from({length:gapCount},()=>[])
 for(const request of [...requests].sort((a,b)=>a.y0-b.y0||a.y1-b.y1||a.order-b.order)){
  const ends=laneEnds[request.gap]
  if(!ends)continue
  let lane=ends.findIndex(last=>last<=request.y0+0.01)
  if(lane<0){lane=ends.length;ends.push(request.y1)}else ends[lane]=request.y1
  request.apply(lane)
 }
 const laneCounts=laneEnds.map(ends=>Math.max(1,ends.length))
 const laneX=(gap:number,lane:number)=>{
  const base=colCenters[gap]??0
  return base+laneOffset(lane,laneCounts[gap]??1)
 }

 const edges:EdgeLayout[]=seeds.map(seed=>{
  const s=seed.s,t=seed.t
  if(seed.kind==='vertical'){
   return {id:seed.id,from:seed.from,to:seed.to,kind:'vertical',d:`M${fmt(s.cx)} ${fmt(s.cy)}L${fmt(t.cx)} ${fmt(t.cy)}`,length:Math.abs(t.cy-s.cy),chevron:{x:s.cx,y:(s.cy+t.cy)/2,angle:90}}
  }
  if(seed.kind==='inter'){
   const k=(t.cx-s.cx)*0.5
   const d=`M${fmt(s.cx)} ${fmt(s.cy)}C${fmt(s.cx+k)} ${fmt(s.cy)} ${fmt(t.cx-k)} ${fmt(t.cy)} ${fmt(t.cx)} ${fmt(t.cy)}`
   return {id:seed.id,from:seed.from,to:seed.to,kind:'inter',d,length:Math.hypot(t.cx-s.cx,t.cy-s.cy)*1.04,chevron:{x:(s.cx+t.cx)/2,y:(s.cy+t.cy)/2,angle:Math.atan2(t.cy-s.cy,t.cx-s.cx)*180/Math.PI}}
  }
  if(seed.kind==='lane'){
   const laneXValue=laneX(s.col,seed.lane??0)
   const d=roundedPath([{x:s.cx,y:s.cy},{x:laneXValue,y:s.cy},{x:laneXValue,y:t.cy},{x:s.cx,y:t.cy}],CORNER_RADIUS)
   return {id:seed.id,from:seed.from,to:seed.to,kind:'lane',d,length:Math.abs(laneXValue-s.cx)*2+Math.abs(t.cy-s.cy),chevron:{x:laneXValue,y:(s.cy+t.cy)/2,angle:90}}
  }
  const riseX=laneX(s.col,seed.riseLane??0)
  const dropX=laneX(t.col-1,seed.dropLane??0)
  const laneY=TOP_BUS[seed.topLane??0]
  const d=roundedPath([{x:s.cx,y:s.cy},{x:riseX,y:s.cy},{x:riseX,y:laneY},{x:dropX,y:laneY},{x:dropX,y:t.cy},{x:t.cx,y:t.cy}],CORNER_RADIUS)
  const length=Math.abs(riseX-s.cx)+Math.abs(laneY-s.cy)+Math.abs(dropX-riseX)+Math.abs(t.cy-laneY)+Math.abs(t.cx-dropX)
  const upLength=Math.abs(laneY-s.cy),downLength=Math.abs(t.cy-laneY)
  const chevron:ChevronLayout=upLength>=downLength?{x:riseX,y:(s.cy+laneY)/2,angle:laneY<s.cy?-90:90}:{x:dropX,y:(laneY+t.cy)/2,angle:t.cy<laneY?-90:90}
  return {id:seed.id,from:seed.from,to:seed.to,kind:'skip',d,length,chevron}
 })

 const ticks:TickLayout[]=[]
 for(let x=MARGIN_X+6;x<=VIEW_W-MARGIN_X-6;x+=12){
  if(columns.some(column=>Math.abs(column.cx-x)<8))continue
  ticks.push({key:`minor-${x}`,x,y1:RULER_Y-1.4,y2:RULER_Y+1.4,major:false})
 }
 for(const column of columns)ticks.push({key:`major-${column.id}`,x:column.cx,y1:RULER_Y-2.8,y2:RULER_Y+3.4,major:true})

 return {columns,nodes,byId,edges,ticks}
}

const layout=computed(()=>buildLayout(props.catalog))

const selectedNode=computed(()=>layout.value.byId.get(props.selectedId)??null)

const related=computed(()=>{
 const id=selectedNode.value?.id
 if(!id)return null
 const map=layout.value.byId
 const upNodes=new Set((map.get(id)?.def.dependsOn??[]).filter(dep=>map.has(dep)))
 const downNodes=new Set(layout.value.edges.filter(edge=>edge.from===id).map(edge=>edge.to))
 return {id,upNodes,downNodes}
})

const activeEdges=computed(()=>{
 const rel=related.value
 if(!rel)return [] as {edge:EdgeLayout;rel:'is-upstream'|'is-downstream'}[]
 const list:{edge:EdgeLayout;rel:'is-upstream'|'is-downstream'}[]=[]
 for(const edge of layout.value.edges)if(edge.to===rel.id)list.push({edge,rel:'is-upstream'})
 for(const edge of layout.value.edges)if(edge.from===rel.id)list.push({edge,rel:'is-downstream'})
 return list
})

function edgeRelation(edge:EdgeLayout):string{
 const rel=related.value
 if(!rel)return ''
 if(edge.to===rel.id)return 'is-upstream'
 if(edge.from===rel.id)return 'is-downstream'
 return ''
}

function flowStyle(edge:EdgeLayout,index:number):Record<string,string>{
 const gap=Math.min(88,(FLOW_SPACING/Math.max(FLOW_SPACING,edge.length))*100)
 return {'--flow-gap':`${gap.toFixed(2)}px`,animationDelay:`-${((index*0.31)%FLOW_CYCLE).toFixed(3)}s`}
}

function nodeVisual(id:string):string{
 const project=props.project
 if(!project)return 'generic'
 const status=project.nodes?.[id]?.status??'NOT_STARTED'
 return VISUAL_BY_STATUS[status]??'not-started'
}

function relationClass(id:string):string{
 const rel=related.value
 if(!rel)return ''
 if(id===rel.id)return 'is-selected'
 if(rel.upNodes.has(id))return 'is-upstream'
 if(rel.downNodes.has(id))return 'is-downstream'
 return ''
}

function nodeStatusLabel(id:string):string{
 const project=props.project
 if(!project)return '通用流程（未关联作品，无状态）'
 const status=project.nodes?.[id]?.status??'NOT_STARTED'
 return `${statusNames[status]??status} · ${stages[layout.value.byId.get(id)?.stage??'']??''}`.replace(/ · $/,'')
}

function nodeAriaLabel(node:NodeLayout):string{
 const project=props.project
 if(!project)return `${node.id} ${node.name}，通用流程`
 const status=project.nodes?.[node.id]?.status??'NOT_STARTED'
 return `${node.id} ${node.name}，${statusNames[status]??status}`
}

function nodeShortName(node:NodeLayout):string{
 return SHORT_NAMES[node.id]??node.name
}

const focusId=ref('')
const scrollerEl=ref<HTMLElement|null>(null)
const canvasEl=ref<HTMLElement|null>(null)
const helpId=`production-graph-help-${Math.random().toString(36).slice(2,9)}`

// 悬停需短暂停留才出提示；鼠标点选不会把提示固定在节点上遮挡邻居，键盘焦点则即时显示。
const hoverTipId=ref('')
const focusTipId=ref('')
let hoverTimer:ReturnType<typeof setTimeout>|undefined
let keyboardNav=false

function clearHover(){
 if(hoverTimer!==undefined){clearTimeout(hoverTimer);hoverTimer=undefined}
 hoverTipId.value=''
}

function onNodeHoverStart(event:PointerEvent,id:string){
 if(event.pointerType==='touch')return
 clearHover()
 hoverTimer=setTimeout(()=>{hoverTimer=undefined;hoverTipId.value=id},HOVER_DELAY)
}

function onNodeHoverEnd(){clearHover()}

const tipInfo=computed(()=>layout.value.byId.get(hoverTipId.value)??layout.value.byId.get(focusTipId.value)??null)
const tipShown=ref<NodeLayout|null>(null)
watch(tipInfo,value=>{if(value)tipShown.value=value},{immediate:true})

const tipStyle=computed<Record<string,string>>(()=>{
 const node=tipShown.value
 if(!node)return {}
 const below=node.topPctNum<30
 const style:Record<string,string>={left:`clamp(122px, ${node.leftPct}, calc(100% - 122px))`}
 if(below)style.top=`calc(${node.topPct} + 27px)`
 else style.bottom=`calc(${(100-node.topPctNum).toFixed(4)}% + 27px)`
 return style
})

const highlightColumn=computed(()=>{
 const node=tipInfo.value??selectedNode.value
 return node?node.col:-1
})
const highlightColumnStyle=computed<Record<string,string>>(()=>{
 const column=layout.value.columns[highlightColumn.value]
 return {left:column?.leftPct??'0%'}
})
const auraStyle=computed<Record<string,string>>(()=>{
 const node=selectedNode.value
 const style:Record<string,string>={}
 if(node){style.left=node.leftPct;style.top=node.topPct}
 return style
})

const tabStopId=computed(()=>{
 const map=layout.value.byId
 if(focusId.value&&map.has(focusId.value))return focusId.value
 if(selectedNode.value)return selectedNode.value.id
 return layout.value.nodes[0]?.id??''
})

const summary=computed(()=>{
 const current=layout.value
 if(!current.nodes.length)return '当前没有可浏览的流程节点。'
 const base=`共 ${current.nodes.length} 个节点，${current.columns.length} 个阶段`
 const node=selectedNode.value,rel=related.value
 if(!node||!rel)return `${base}。`
 const names=(ids:Iterable<string>)=>[...ids].map(id=>current.byId.get(id)).filter((item):item is NodeLayout=>!!item).map(item=>`${item.id} ${item.name}`)
 const upstream=names(rel.upNodes),downstream=names(rel.downNodes)
 const head=props.project?`已选 ${node.id} ${node.name}，${nodeStatusLabel(node.id)}`:`已选 ${node.id} ${node.name}`
 return `${base}。${head}；${upstream.length?`直接上游 ${upstream.length} 个：${upstream.join('、')}`:'没有直接上游'}；${downstream.length?`直接下游 ${downstream.length} 个：${downstream.join('、')}`:'没有直接下游'}。`
})

const reduceMotion=ref(false)
let motionQuery:MediaQueryList|null=null
let resizeObserver:ResizeObserver|null=null
let revealFrame=0

const onMotionChange=()=>{if(motionQuery)reduceMotion.value=motionQuery.matches}
const scrollBehavior=():ScrollBehavior=>reduceMotion.value?'auto':'smooth'

function pageQuery(id:string):HTMLButtonElement|null{
 return canvasEl.value?.querySelector<HTMLButtonElement>(`button[data-flow-node="${id}"]`)??null
}

function ensureVisible(node:NodeLayout,mode:'center'|'nearest',behavior:ScrollBehavior){
 const scroller=scrollerEl.value,canvas=canvasEl.value
 if(!scroller||!canvas)return
 if(scroller.scrollWidth<=scroller.clientWidth+1)return
 const canvasWidth=canvas.clientWidth||scroller.scrollWidth
 const center=(node.cx/VIEW_W)*canvasWidth
 const half=44
 const maxScroll=Math.max(0,scroller.scrollWidth-scroller.clientWidth)
 let target:number|null=null
 if(mode==='center'){
  target=center-scroller.clientWidth/2
 }else{
  const pad=Math.min(72,scroller.clientWidth*0.2)
  const left=scroller.scrollLeft
  if(center-half<left+pad)target=center-half-pad
  else if(center+half>left+scroller.clientWidth-pad)target=center+half-scroller.clientWidth+pad
 }
 if(target===null)return
 const next=Math.max(0,Math.min(maxScroll,target))
 if(Math.abs(next-scroller.scrollLeft)<1)return
 scroller.scrollTo({left:next,behavior})
}

function revealSelected(behavior:ScrollBehavior){
 const node=selectedNode.value
 if(node)ensureVisible(node,'center',behavior)
}

function choose(id:string){
 clearHover()
 focusTipId.value=''
 emit('select',id)
}

function focusNode(id:string){
 const element=pageQuery(id)
 if(!element)return
 keyboardNav=true
 element.focus({preventScroll:true})
 keyboardNav=false
 const node=layout.value.byId.get(id)
 if(node)ensureVisible(node,'nearest',scrollBehavior())
}

function onNodeFocus(event:FocusEvent,id:string){
 focusId.value=id
 const element=event.currentTarget as HTMLElement|null
 focusTipId.value=keyboardNav||!!element?.matches?.(':focus-visible')?id:''
}

function onNodeBlur(event:FocusEvent){
 const next=event.relatedTarget as Element|null
 if(next&&next.closest?.('.graph-nodes'))return
 focusId.value=''
 focusTipId.value=''
}

function neighborInColumn(node:NodeLayout,direction:number):NodeLayout|undefined{
 const column=layout.value.columns[node.col+direction]
 if(!column||!column.nodes.length)return undefined
 let best:NodeLayout|undefined,bestDistance=Infinity
 for(const candidate of column.nodes){
  const distance=Math.abs(candidate.cy-node.cy)
  if(distance<bestDistance){best=candidate;bestDistance=distance}
 }
 return best
}

function onNodeKeydown(event:KeyboardEvent,node:NodeLayout){
 const key=event.key
 if(key!=='ArrowUp'&&key!=='ArrowDown'&&key!=='ArrowLeft'&&key!=='ArrowRight'&&key!=='Home'&&key!=='End')return
 if(event.altKey)return
 event.preventDefault()
 const columnNodes=layout.value.columns[node.col]?.nodes??[]
 const all=layout.value.nodes
 let target:NodeLayout|undefined
 if(key==='ArrowUp')target=columnNodes[node.row-1]
 else if(key==='ArrowDown')target=columnNodes[node.row+1]
 else if(key==='ArrowLeft')target=neighborInColumn(node,-1)
 else if(key==='ArrowRight')target=neighborInColumn(node,1)
 else if(key==='Home')target=event.ctrlKey||event.metaKey?all[0]:columnNodes[0]
 else if(key==='End')target=event.ctrlKey||event.metaKey?all[all.length-1]:columnNodes[columnNodes.length-1]
 if(target&&target.id!==node.id)focusNode(target.id)
}

function scheduleReveal(){
 if(revealFrame)return
 revealFrame=requestAnimationFrame(()=>{
  revealFrame=0
  const scroller=scrollerEl.value
  if(!scroller||scroller.scrollWidth<=scroller.clientWidth+1)return
  const node=selectedNode.value??layout.value.byId.get(focusId.value)
  if(node)ensureVisible(node,'center','auto')
 })
}

watch(()=>props.selectedId,async()=>{
 await nextTick()
 revealSelected(scrollBehavior())
})

watch(()=>layout.value.nodes.length,async()=>{
 await nextTick()
 revealSelected('auto')
})

onMounted(()=>{
 motionQuery=window.matchMedia('(prefers-reduced-motion: reduce)')
 reduceMotion.value=motionQuery.matches
 motionQuery.addEventListener?.('change',onMotionChange)
 if(typeof ResizeObserver!=='undefined'&&scrollerEl.value){
  resizeObserver=new ResizeObserver(scheduleReveal)
  resizeObserver.observe(scrollerEl.value)
 }
 nextTick(()=>revealSelected('auto'))
})

onBeforeUnmount(()=>{
 motionQuery?.removeEventListener?.('change',onMotionChange)
 resizeObserver?.disconnect()
 resizeObserver=null
 clearHover()
 if(revealFrame)cancelAnimationFrame(revealFrame)
})
</script>

<template>
 <div class="production-graph" :class="{'has-selection':!!selectedNode,'is-generic':!project}" role="group" aria-label="流程依赖拓扑图" :aria-describedby="helpId">
  <div ref="scrollerEl" class="graph-scroller" @pointerleave="clearHover">
   <div ref="canvasEl" class="graph-canvas">
    <div class="graph-atmosphere" aria-hidden="true"></div>
    <div class="graph-column-glow" :class="{'is-on':highlightColumn>=0}" :style="highlightColumnStyle" aria-hidden="true"></div>
    <div class="graph-aura" :class="{'is-on':!!selectedNode}" :style="auraStyle" aria-hidden="true"></div>
    <svg class="graph-links" :viewBox="`0 0 ${VIEW_W} ${VIEW_H}`" preserveAspectRatio="none" aria-hidden="true" focusable="false">
     <g class="graph-brackets">
      <path d="M10 24V10H24"/>
      <path :d="`M${VIEW_W-24} 10H${VIEW_W-10}V24`"/>
      <path :d="`M10 ${VIEW_H-24}V${VIEW_H-10}H24`"/>
      <path :d="`M${VIEW_W-24} ${VIEW_H-10}H${VIEW_W-10}V${VIEW_H-24}`"/>
     </g>
     <g class="graph-ruler">
      <line class="ruler-base" :x1="MARGIN_X" :y1="RULER_Y" :x2="VIEW_W-MARGIN_X" :y2="RULER_Y"/>
      <line v-for="tick in layout.ticks" :key="tick.key" class="ruler-tick" :class="{'is-major':tick.major}" :x1="tick.x" :y1="tick.y1" :x2="tick.x" :y2="tick.y2"/>
      <circle v-for="column in layout.columns" :key="`ruler-${column.id}`" class="ruler-node" :cx="column.cx" :cy="RULER_Y" r="1.6"/>
     </g>
     <g class="graph-edges">
      <path v-for="edge in layout.edges" :key="edge.id" class="flow-edge" :class="edgeRelation(edge)" :d="edge.d" :data-flow-edge="edge.id" :data-from="edge.from" :data-to="edge.to" vector-effect="non-scaling-stroke"/>
     </g>
     <g v-if="activeEdges.length" class="graph-flow">
      <path v-for="(item,index) in activeEdges" :key="item.edge.id" class="flow-edge-flow" :class="item.rel" :d="item.edge.d" pathLength="100" vector-effect="non-scaling-stroke" :style="flowStyle(item.edge,index)"/>
     </g>
     <g v-if="activeEdges.length" class="graph-chevrons">
      <path v-for="item in activeEdges" :key="`chevron-${item.edge.id}`" class="flow-chevron" :class="item.rel" d="M-3 -2.2L3.2 0L-3 2.2Z" :transform="`translate(${item.edge.chevron.x} ${item.edge.chevron.y}) rotate(${item.edge.chevron.angle})`"/>
     </g>
    </svg>
    <div class="graph-stages" aria-hidden="true">
     <div v-for="column in layout.columns" :key="column.id" class="graph-stage" :class="{'is-active':highlightColumn===column.index}" :style="{left:column.leftPct}">
      <span class="stage-index">{{ column.code }}</span>
      <span class="stage-name">{{ column.label }}</span>
     </div>
    </div>
    <div class="graph-nodes">
     <button v-for="node in layout.nodes" :key="node.id" type="button" class="flow-node" :class="[`is-${nodeVisual(node.id)}`,relationClass(node.id),{'is-tip':tipInfo?.id===node.id}]" :data-flow-node="node.id" :aria-pressed="selectedNode?.id===node.id?'true':'false'" :aria-label="nodeAriaLabel(node)" :tabindex="node.id===tabStopId?0:-1" :style="{left:node.leftPct,top:node.topPct}" @click="choose(node.id)" @pointerenter="onNodeHoverStart($event,node.id)" @pointerleave="onNodeHoverEnd" @focus="onNodeFocus($event,node.id)" @blur="onNodeBlur" @keydown="onNodeKeydown($event,node)">
      <span class="node-top"><span class="node-dot" aria-hidden="true"></span><span class="node-code">{{ node.id }}</span></span>
      <span class="node-short">{{ nodeShortName(node) }}</span>
     </button>
    </div>
    <div v-if="tipShown" class="graph-tip" :class="{'is-open':!!tipInfo}" :style="tipStyle" aria-hidden="true">
     <strong>{{ tipShown.id }} · {{ tipShown.name }}</strong>
     <span class="tip-status" :class="`is-${nodeVisual(tipShown.id)}`"><i class="tip-dot"></i>{{ nodeStatusLabel(tipShown.id) }}</span>
    </div>
    <p v-if="!layout.nodes.length" class="graph-empty" role="status">暂无可浏览的流程节点</p>
   </div>
  </div>
  <p :id="helpId" class="sr-graph">流程依赖拓扑图按阶段从左到右排列节点，连线由上游指向下游。用 Tab 进入后，可用方向键在节点间移动，Home 与 End 到当前阶段首尾，按住 Ctrl 加 Home 或 End 到全图首尾，按 Enter 或空格选中节点。</p>
  <p class="sr-graph" aria-live="polite" aria-atomic="true">{{ summary }}</p>
 </div>
</template>

<style scoped>
.production-graph{position:relative;container-type:inline-size;width:100%;max-width:100%;min-width:0;margin:0;overflow:hidden;border:1px solid rgba(102,170,214,.22);border-radius:16px;background:#091321;color:#dbe9f7;box-shadow:inset 0 1px 0 rgba(190,235,255,.06),0 16px 40px rgba(4,12,23,.26);-webkit-tap-highlight-color:transparent}
.production-graph *,.production-graph *::before,.production-graph *::after{box-sizing:border-box}
.graph-scroller{width:100%;max-width:100%;overflow-x:auto;overflow-y:hidden;overscroll-behavior-x:contain;border-radius:inherit;scrollbar-width:thin;scrollbar-color:rgba(79,228,239,.34) rgba(8,20,35,.55)}
.graph-scroller::-webkit-scrollbar{height:8px}
.graph-scroller::-webkit-scrollbar-track{background:rgba(8,20,35,.6)}
.graph-scroller::-webkit-scrollbar-thumb{border-radius:999px;background:linear-gradient(90deg,rgba(79,228,239,.5),rgba(79,228,239,.22))}
.graph-canvas{position:relative;width:100%;min-width:960px;height:clamp(452px,34vw,470px);overflow:hidden;isolation:isolate;background-color:#091321;background-image:radial-gradient(circle at 1px 1px,rgba(124,178,224,.18) 1px,transparent 1.35px),radial-gradient(circle at 1px 1px,rgba(79,228,239,.13) 1.35px,transparent 1.7px);background-size:18px 18px,90px 90px;background-position:0 0,9px 9px}
.graph-atmosphere{position:absolute;inset:0;z-index:0;pointer-events:none;background:radial-gradient(60% 80% at 12% 0%,rgba(40,116,160,.18),transparent 62%),radial-gradient(52% 70% at 92% 8%,rgba(42,88,160,.16),transparent 64%),linear-gradient(180deg,rgba(8,19,33,0) 55%,rgba(5,13,24,.4) 100%)}
.graph-column-glow{position:absolute;top:36px;bottom:6px;z-index:0;width:9.6%;border-radius:14px;background:linear-gradient(180deg,rgba(79,228,239,.08),rgba(79,228,239,.02) 55%,rgba(79,228,239,0) 92%);box-shadow:inset 1px 0 rgba(79,228,239,.06),inset -1px 0 rgba(79,228,239,.06);opacity:0;transform:translateX(-50%);pointer-events:none;transition:left .4s cubic-bezier(.22,.8,.24,1),opacity .3s ease}
.graph-column-glow.is-on{opacity:1}
.graph-aura{position:absolute;z-index:0;width:clamp(170px,16vw,225px);aspect-ratio:1;border-radius:50%;background:radial-gradient(circle,rgba(79,228,239,.22) 0%,rgba(79,228,239,.09) 34%,rgba(79,228,239,0) 68%);filter:blur(2px);opacity:0;transform:translate(-50%,-50%);pointer-events:none;transition:left .46s cubic-bezier(.22,.8,.24,1),top .46s cubic-bezier(.22,.8,.24,1),opacity .32s ease}
.graph-aura.is-on{opacity:1}
.graph-links{position:absolute;inset:0;z-index:1;width:100%;height:100%;overflow:visible;pointer-events:none}
.graph-links line,.graph-links path{vector-effect:non-scaling-stroke}
.graph-brackets path{fill:none;stroke:rgba(79,228,239,.42);stroke-width:1.2;stroke-linecap:square}
.ruler-base{stroke:rgba(143,187,226,.34);stroke-width:1}
.ruler-tick{stroke:rgba(143,187,226,.42);stroke-width:1}
.ruler-tick.is-major{stroke:rgba(131,229,246,.72)}
.ruler-node{fill:#7df0f6;opacity:.9}
.flow-edge{fill:none;stroke:#7ea3c8;stroke-width:1.2;stroke-linecap:round;stroke-linejoin:round;opacity:.55;transition:opacity .28s ease,stroke .28s ease,stroke-width .28s ease}
.has-selection .flow-edge{opacity:.28}
.flow-edge.is-upstream{stroke:#93daff;stroke-width:1.7;opacity:1;filter:drop-shadow(0 0 2px rgba(124,208,255,.4))}
.flow-edge.is-downstream{stroke:#72f3e0;stroke-width:1.7;opacity:1;filter:drop-shadow(0 0 2px rgba(99,240,221,.36))}
.flow-edge-flow{fill:none;stroke-width:2.4;stroke-linecap:round;stroke-linejoin:round;stroke-dasharray:.1px var(--flow-gap,28px);opacity:.95;pointer-events:none;animation:graph-flow .54s linear infinite}
.flow-edge-flow.is-upstream{stroke:#e2f5ff;filter:drop-shadow(0 0 3px rgba(124,208,255,.8))}
.flow-edge-flow.is-downstream{stroke:#e0fff8;filter:drop-shadow(0 0 3px rgba(99,240,221,.75))}
@keyframes graph-flow{from{stroke-dashoffset:0}to{stroke-dashoffset:calc(-1 * var(--flow-gap,28px))}}
.flow-chevron{opacity:1;pointer-events:none}
.flow-chevron.is-upstream{fill:#bde7ff}
.flow-chevron.is-downstream{fill:#b1f9ed}
.graph-stages{position:absolute;inset:0;z-index:2;pointer-events:none}
.graph-stage{position:absolute;top:5px;display:flex;flex-direction:column;align-items:center;gap:0;width:126px;margin-left:-63px;text-align:center}
.stage-index{font:600 9px/10px ui-monospace,SFMono-Regular,Consolas,monospace;letter-spacing:.2em;color:#7596b9;transition:color .25s ease}
.stage-name{margin-top:1px;font-size:12.5px;font-weight:600;line-height:15px;letter-spacing:.03em;color:#c3d7ec;white-space:nowrap;transition:color .25s ease}
.graph-stage.is-active .stage-index{color:#8af4f8}
.graph-stage.is-active .stage-name{color:#f3fcff}
.graph-nodes{position:absolute;inset:0;z-index:3;pointer-events:none}
.flow-node{--st-rgb:139,163,192;--node-bg:#11253c;--node-ink:#e3eefb;--node-code:#b6cde4;position:absolute;display:inline-flex;flex-direction:column;align-items:center;justify-content:center;gap:2px;width:88px;height:36px;margin:0;padding:3px 6px;border:1px solid rgba(var(--st-rgb),.6);border-radius:10px;background-color:var(--node-bg);color:var(--node-ink);font-family:inherit;text-align:center;cursor:pointer;pointer-events:auto;touch-action:manipulation;user-select:none;overflow:hidden;transform:translate(-50%,-50%);transform-origin:50% 50%;box-shadow:inset 0 1px 0 rgba(255,255,255,.07),0 2px 7px rgba(2,9,18,.42);transition:transform .22s cubic-bezier(.2,.75,.25,1),border-color .26s ease,background-color .26s ease,color .26s ease,box-shadow .26s ease}
.flow-node.is-not-started{--st-rgb:139,163,192;--node-bg:#11253c;--node-ink:#e3eefb;--node-code:#b6cde4}
.flow-node.is-generic{--st-rgb:139,163,192;--node-bg:#102135;--node-ink:#e3eefb;--node-code:#b6cde4}
.flow-node.is-completed{--st-rgb:95,230,176;--node-bg:#0d2a2b;--node-ink:#e9fcf3;--node-code:#a9e9d2}
.flow-node.is-draft{--st-rgb:247,186,82;--node-bg:#2a2317;--node-ink:#fff0d6;--node-code:#f3cd93}
.flow-node.is-revalidation{--st-rgb:255,127,116;--node-bg:#2e1a1f;--node-ink:#ffe7e2;--node-code:#f6b1a9}
.flow-node.is-skipped{--st-rgb:169,163,212;--node-bg:#1f1c2e;--node-ink:#e3def2;--node-code:#c3bcdc;border-style:dashed}
.node-top{display:inline-flex;align-items:center;justify-content:center;gap:5px;max-width:100%;height:11px}
.node-dot{flex:none;width:6px;height:6px;border-radius:50%;background:rgb(var(--st-rgb));box-shadow:0 0 6px rgba(var(--st-rgb),.75);transition:background-color .26s ease,box-shadow .26s ease}
.flow-node.is-generic .node-dot{background:transparent;box-shadow:inset 0 0 0 1.4px rgba(var(--st-rgb),.95)}
.node-code{display:inline-block;font:700 10.5px/11px ui-monospace,SFMono-Regular,Consolas,'Liberation Mono',monospace;letter-spacing:.06em;color:var(--node-code);font-variant-numeric:tabular-nums;white-space:nowrap}
.node-short{display:block;max-width:100%;overflow:hidden;font-size:11.5px;font-weight:600;line-height:14px;letter-spacing:.01em;color:var(--node-ink);white-space:nowrap;text-overflow:ellipsis}
.flow-node:hover{z-index:3;transform:translate(-50%,-50%) scale(1.03);border-color:rgba(var(--st-rgb),.92);box-shadow:inset 0 1px 0 rgba(255,255,255,.09),0 0 0 1px rgba(var(--st-rgb),.34),0 4px 14px rgba(2,9,18,.5)}
.flow-node.is-upstream{box-shadow:inset 0 1px 0 rgba(255,255,255,.08),0 0 0 1.5px rgba(143,216,255,.86),0 0 16px rgba(96,170,235,.32)}
.flow-node.is-downstream{box-shadow:inset 0 1px 0 rgba(255,255,255,.08),0 0 0 1.5px rgba(111,242,223,.86),0 0 16px rgba(79,228,239,.28)}
.flow-node.is-tip:not(.is-selected):not(.is-upstream):not(.is-downstream){box-shadow:inset 0 1px 0 rgba(255,255,255,.07),0 0 0 1px rgba(206,234,255,.62),0 4px 12px rgba(2,9,18,.45)}
.flow-node.is-selected{border-style:solid;border-color:rgba(79,228,239,.98);background-color:#0f3547;color:#f4fdff;z-index:4;transform:translate(-50%,-50%) scale(1.04);box-shadow:0 0 0 1px rgba(79,228,239,.78),0 0 16px rgba(79,228,239,.46),0 0 36px rgba(79,228,239,.2),inset 0 1px 0 rgba(255,255,255,.2)}
.flow-node.is-selected .node-code{color:#a9f3f8}
.flow-node.is-selected .node-short{color:#f4fdff}
.flow-node.is-selected:hover{transform:translate(-50%,-50%) scale(1.05);border-color:#8ff5fa}
.flow-node:focus-visible{outline:2px solid #b5f8ff;outline-offset:2px;z-index:5}
.graph-tip{position:absolute;z-index:7;display:flex;flex-direction:column;gap:3px;max-width:240px;padding:8px 12px 9px;border:1px solid rgba(126,196,230,.38);border-radius:11px;background:rgba(7,18,32,.97);box-shadow:0 14px 34px rgba(2,8,16,.62),0 0 0 1px rgba(5,13,24,.7),0 0 22px rgba(79,228,239,.12);opacity:0;visibility:hidden;pointer-events:none;transform:translateX(-50%) translateY(4px);transition:opacity .14s ease,transform .14s ease,visibility 0s linear .14s;text-align:left;white-space:nowrap}
.graph-tip.is-open{opacity:1;visibility:visible;transform:translateX(-50%) translateY(0);transition:opacity .14s ease,transform .14s ease,visibility 0s linear 0s}
.graph-tip strong{display:block;max-width:210px;overflow:hidden;font-size:12.5px;font-weight:650;line-height:1.4;letter-spacing:.01em;color:#f2fbff;text-overflow:ellipsis}
.tip-status{display:inline-flex;align-items:center;gap:6px;font-size:11.5px;font-weight:500;line-height:1.4;color:#c3d7ec}
.tip-dot{flex:none;width:6px;height:6px;border-radius:50%;background:rgb(var(--st-rgb));box-shadow:0 0 6px rgba(var(--st-rgb),.7)}
.tip-status.is-not-started,.tip-status.is-generic{--st-rgb:139,163,192}
.tip-status.is-completed{--st-rgb:95,230,176}
.tip-status.is-draft{--st-rgb:247,186,82}
.tip-status.is-revalidation{--st-rgb:255,127,116}
.tip-status.is-skipped{--st-rgb:169,163,212}
.graph-empty{position:absolute;left:50%;top:52%;z-index:4;margin:0;padding:10px 16px;border:1px dashed rgba(130,165,200,.5);border-radius:12px;background:rgba(9,19,33,.86);color:#c3d7ec;font-size:13px;transform:translate(-50%,-50%)}
.sr-graph{position:absolute!important;width:1px!important;height:1px!important;margin:-1px!important;padding:0!important;overflow:hidden!important;clip:rect(0 0 0 0)!important;clip-path:inset(50%)!important;white-space:nowrap!important;border:0!important}
@container (max-width:1120px){
 .flow-node{width:76px;padding:3px 5px}
}
@media (prefers-reduced-motion:reduce){
 .production-graph,.production-graph *{animation:none!important;transition:none!important;scroll-behavior:auto!important}
 .flow-edge-flow{display:none!important}
}
</style>
