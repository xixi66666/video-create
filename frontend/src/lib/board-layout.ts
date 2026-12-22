/** 创作画布布局纯函数：坐标、参考连线、编组与整理布局。只处理布局数据，不触碰业务状态或持久化。 */

export const CARD_WIDTH=260
export const CARD_HEIGHT=196
export const GROUP_PADDING=18
export const GROUP_HEADER=34
export const GROUP_NODE_PREFIX='group-node:'
export const MIN_ZOOM=0.1
export const MAX_ZOOM=1.8
export const MAX_COORD=100000
export const MAX_POSITIONS=2000
export const MAX_LINKS=4000
export const MAX_GROUPS=200
export const MAX_GROUP_NAME=40
export const GROUP_ID_PATTERN=/^[A-Za-z0-9_-]{1,80}$/

const CONTROL_CHAR_PATTERN=/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/

export interface BoardPoint{x:number;y:number}
export interface BoardLink{source:string;target:string}
export interface BoardGroup{id:string;name:string;members:string[]}
export interface BoardLayoutState{positions:Record<string,BoardPoint>;links:BoardLink[];groups:BoardGroup[]}
export interface BoardItemLike{id:string;x:number;y:number}
export interface BoardLayoutPayload{version:1;positions:Array<{id:string;x:number;y:number}>;links:BoardLink[];groups:BoardGroup[]}
export interface BoardRect{x:number;y:number;width:number;height:number}
export type AddLinkResult={ok:true;state:BoardLayoutState}|{ok:false;reason:string}
export type CreateGroupResult={ok:true;state:BoardLayoutState;group:BoardGroup}|{ok:false;reason:string}

const isRecord=(value:unknown):value is Record<string,unknown>=>!!value&&typeof value==='object'&&!Array.isArray(value)

export function isFiniteNumber(value:unknown):value is number{return typeof value==='number'&&Number.isFinite(value)}

export function roundCoordinate(value:number):number{
 if(!Number.isFinite(value))return 0
 const clamped=Math.min(MAX_COORD,Math.max(-MAX_COORD,value))
 const rounded=Math.round(clamped*100)/100
 return rounded===0?0:rounded
}

export function pairKey(source:string,target:string):string{return `${source}\u0000${target}`}

export function isGroupNodeId(id:string):boolean{return id.startsWith(GROUP_NODE_PREFIX)}
export function groupNodeId(groupId:string):string{return `${GROUP_NODE_PREFIX}${groupId}`}
export function groupIdFromNode(nodeId:string):string{return nodeId.slice(GROUP_NODE_PREFIX.length)}

export function emptyBoardState():BoardLayoutState{return {positions:{},links:[],groups:[]}}

export function cloneBoardState(state:BoardLayoutState):BoardLayoutState{
 const positions:Record<string,BoardPoint>={}
 for(const id of Object.keys(state.positions)){
  const point=state.positions[id]
  positions[id]={x:point.x,y:point.y}
 }
 return {
  positions,
  links:state.links.map(link=>({source:link.source,target:link.target})),
  groups:state.groups.map(group=>({id:group.id,name:group.name,members:[...group.members]})),
 }
}

function sanitizeGroupName(value:unknown):string{
 if(typeof value!=='string')return ''
 const cleaned=value.replace(new RegExp(CONTROL_CHAR_PATTERN.source,'g'),' ').replace(/\s+/g,' ').trim()
 return Array.from(cleaned).slice(0,MAX_GROUP_NAME).join('').trim()
}

/** 清理参考连线：仅保留现存卡片之间的唯一有向连线，禁止自环与重复。 */
export function sanitizeLinks(raw:unknown,ids:Set<string>):BoardLink[]{
 const links:BoardLink[]=[]
 if(!Array.isArray(raw))return links
 const seen=new Set<string>()
 for(const entry of raw){
  if(links.length>=MAX_LINKS)break
  if(!isRecord(entry))continue
  const source=entry.source,target=entry.target
  if(typeof source!=='string'||typeof target!=='string')continue
  if(source===target||!ids.has(source)||!ids.has(target))continue
  const key=pairKey(source,target)
  if(seen.has(key))continue
  seen.add(key)
  links.push({source,target})
 }
 return links
}

/** 清理分组：组 id/名称合法、成员至少 2 个且全部存在、组间不重叠；引用失效卡片的分组整组忽略。 */
export function sanitizeGroups(raw:unknown,ids:Set<string>,limit=MAX_GROUPS):BoardGroup[]{
 const groups:BoardGroup[]=[]
 if(!Array.isArray(raw))return groups
 const usedIds=new Set<string>()
 const claimed=new Set<string>()
 for(const entry of raw){
  if(groups.length>=limit)break
  if(!isRecord(entry))continue
  const id=entry.id
  if(typeof id!=='string'||!GROUP_ID_PATTERN.test(id)||usedIds.has(id))continue
  const name=sanitizeGroupName(entry.name)
  if(!name)continue
  if(!Array.isArray(entry.members)||entry.members.length<2)continue
  const members:string[]=[]
  const local=new Set<string>()
  let valid=true
  for(const member of entry.members){
   if(typeof member!=='string'||!ids.has(member)||local.has(member)||claimed.has(member)){valid=false;break}
   local.add(member)
   members.push(member)
  }
  if(!valid||members.length<2)continue
  for(const member of members)claimed.add(member)
  usedIds.add(id)
  groups.push({id,name,members})
 }
 return groups
}

const NEW_CARD_GAP=12
const GRID_PITCH_X=CARD_WIDTH+32
const GRID_PITCH_Y=CARD_HEIGHT+52
const MAX_SEARCH_RING=48
const OCCUPANCY_CELL=320

/** 网格哈希：按单元记录已占卡片，新卡查空位均摊 O(1)，避免每次对齐都做全量平方扫描。 */
class CardOccupancy{
 private readonly cells=new Map<string,BoardRect[]>()
 minLeft=Infinity
 maxBottom=-Infinity
 add(rect:BoardRect){
  this.minLeft=Math.min(this.minLeft,rect.x)
  this.maxBottom=Math.max(this.maxBottom,rect.y+rect.height)
  const minX=Math.floor(rect.x/OCCUPANCY_CELL),maxX=Math.floor((rect.x+rect.width)/OCCUPANCY_CELL)
  const minY=Math.floor(rect.y/OCCUPANCY_CELL),maxY=Math.floor((rect.y+rect.height)/OCCUPANCY_CELL)
  for(let cx=minX;cx<=maxX;cx++)for(let cy=minY;cy<=maxY;cy++){
   const key=`${cx}:${cy}`
   const bucket=this.cells.get(key)
   if(bucket)bucket.push(rect)
   else this.cells.set(key,[rect])
  }
 }
 overlaps(x:number,y:number,gap:number):boolean{
  const right=x+CARD_WIDTH+gap,bottom=y+CARD_HEIGHT+gap
  const minX=Math.floor((x-gap)/OCCUPANCY_CELL),maxX=Math.floor(right/OCCUPANCY_CELL)
  const minY=Math.floor((y-gap)/OCCUPANCY_CELL),maxY=Math.floor(bottom/OCCUPANCY_CELL)
  for(let cx=minX;cx<=maxX;cx++)for(let cy=minY;cy<=maxY;cy++){
   const bucket=this.cells.get(`${cx}:${cy}`)
   if(!bucket)continue
   for(const rect of bucket){
    if(x<rect.x+rect.width+gap&&right>rect.x&&y<rect.y+rect.height+gap&&bottom>rect.y)return true
   }
  }
  return false
 }
}

function offsetScore(dx:number,dy:number):number{
 const row=dy>=0?dy:10000-dy
 const column=dx>=0?dx:5000-dx
 return row*1000+column
}

function findFreePosition(desired:BoardPoint,occupancy:CardOccupancy):BoardPoint{
 const start={x:roundCoordinate(desired.x),y:roundCoordinate(desired.y)}
 // 默认坐标不与任何已有卡片实际重叠时原样保留（兼容 B 的紧凑默认构图）
 if(!occupancy.overlaps(start.x,start.y,0))return start
 for(let ring=1;ring<=MAX_SEARCH_RING;ring++){
  const offsets:Array<{dx:number;dy:number;score:number}>=[]
  for(let dy=-ring;dy<=ring;dy++){
   for(let dx=-ring;dx<=ring;dx++){
    if(Math.max(Math.abs(dx),Math.abs(dy))!==ring)continue
    offsets.push({dx,dy,score:offsetScore(dx,dy)})
   }
  }
  offsets.sort((left,right)=>left.score-right.score||left.dy-right.dy||left.dx-right.dx)
  for(const offset of offsets){
   const x=roundCoordinate(start.x+offset.dx*GRID_PITCH_X)
   const y=roundCoordinate(start.y+offset.dy*GRID_PITCH_Y)
   if(!occupancy.overlaps(x,y,NEW_CARD_GAP))return {x,y}
  }
 }
 let baseLeft=Number.isFinite(occupancy.minLeft)?occupancy.minLeft:0
 let baseBottom=Number.isFinite(occupancy.maxBottom)?occupancy.maxBottom:0
 let y=roundCoordinate(baseBottom+GRID_PITCH_Y-CARD_HEIGHT)
 for(let row=0;row<8192;row++){
  for(let column=0;column<8;column++){
   const x=roundCoordinate(baseLeft+column*GRID_PITCH_X)
   if(!occupancy.overlaps(x,y,NEW_CARD_GAP))return {x,y}
  }
  y=roundCoordinate(y+GRID_PITCH_Y)
 }
 return start
}

/** 新卡默认坐标被占时，优先右移、下移，其次左移、上移，沿默认网格就近寻找不冲突的位置。 */
export function findFreeCardPosition(desired:BoardPoint,occupied:readonly BoardRect[]):BoardPoint{
 const occupancy=new CardOccupancy()
 for(const rect of occupied)occupancy.add(rect)
 return findFreePosition(desired,occupancy)
}

/** 与当前卡片对齐布局：先登记全部已存坐标，再按 items 顺序为新卡找空位；保留已有卡手动重叠与卡片顺序。 */
export function reconcileBoardState(state:BoardLayoutState,items:readonly BoardItemLike[]):BoardLayoutState{
 const ids=new Set<string>()
 const ordered:BoardItemLike[]=[]
 for(const item of items){
  if(!item||typeof item.id!=='string'||ids.has(item.id))continue
  ids.add(item.id)
  ordered.push(item)
 }
 const positions:Record<string,BoardPoint>={}
 const occupancy=new CardOccupancy()
 const storedIds=new Set<string>()
 // 第一遍只登记全部有效已存坐标：即使旧卡排在 items 后面，其位置也优先于前置新卡被占用
 for(const item of ordered){
  const existing=state?.positions?.[item.id]
  if(!existing||!isFiniteNumber(existing.x)||!isFiniteNumber(existing.y))continue
  const point={x:roundCoordinate(existing.x),y:roundCoordinate(existing.y)}
  positions[item.id]=point
  storedIds.add(item.id)
  occupancy.add({x:point.x,y:point.y,width:CARD_WIDTH,height:CARD_HEIGHT})
 }
 // 第二遍按 items 原顺序为缺少已存坐标的新卡寻找空位
 for(const item of ordered){
  if(storedIds.has(item.id))continue
  const point=findFreePosition({x:roundCoordinate(item.x),y:roundCoordinate(item.y)},occupancy)
  positions[item.id]=point
  occupancy.add({x:point.x,y:point.y,width:CARD_WIDTH,height:CARD_HEIGHT})
 }
 return {positions,links:sanitizeLinks(state?.links,ids),groups:sanitizeGroups(state?.groups,ids)}
}

export function boardStateFromLayout(layout:BoardLayoutPayload,items:readonly BoardItemLike[]):BoardLayoutState{
 const ids=new Set(items.map(item=>item.id))
 const positions:Record<string,BoardPoint>={}
 for(const entry of Array.isArray(layout?.positions)?layout.positions:[]){
  if(!isRecord(entry))continue
  const id=entry.id
  if(typeof id!=='string'||!ids.has(id)||positions[id])continue
  const x=entry.x,y=entry.y
  if(!isFiniteNumber(x)||!isFiniteNumber(y))continue
  if(Math.abs(x)>MAX_COORD||Math.abs(y)>MAX_COORD)continue
  positions[id]={x:roundCoordinate(x),y:roundCoordinate(y)}
 }
 return reconcileBoardState({positions,links:sanitizeLinks(layout?.links,ids),groups:sanitizeGroups(layout?.groups,ids)},items)
}

/** 读取 project.creativeCanvas：无效或缺失时回退默认布局；已消失卡片、无效连线与分组忽略。 */
export function parseSavedLayout(raw:unknown,items:readonly BoardItemLike[]):{state:BoardLayoutState;hasSaved:boolean}{
 if(!isRecord(raw)||raw.version!==1)return {state:reconcileBoardState(emptyBoardState(),items),hasSaved:false}
 const ids=new Set(items.map(item=>item.id))
 const positions:Record<string,BoardPoint>={}
 if(Array.isArray(raw.positions)){
  for(const entry of raw.positions){
   if(!isRecord(entry))continue
   const id=entry.id
   if(typeof id!=='string'||!ids.has(id)||positions[id])continue
   const x=entry.x,y=entry.y
   if(!isFiniteNumber(x)||!isFiniteNumber(y))continue
   if(Math.abs(x)>MAX_COORD||Math.abs(y)>MAX_COORD)continue
   positions[id]={x:roundCoordinate(x),y:roundCoordinate(y)}
  }
 }
 return {
  state:reconcileBoardState({positions,links:sanitizeLinks(raw.links,ids),groups:sanitizeGroups(raw.groups,ids)},items),
  hasSaved:true,
 }
}

/** 生成符合 SAVE_CREATIVE_CANVAS 合同的布局：保存全部当前卡片坐标及有效连线、分组。 */
export function serializeBoardLayout(state:BoardLayoutState,items:readonly BoardItemLike[]):BoardLayoutPayload{
 const reconciled=reconcileBoardState(state,items)
 const ids=new Set<string>()
 const positions:Array<{id:string;x:number;y:number}>=[]
 for(const item of items){
  if(!item||typeof item.id!=='string'||ids.has(item.id))continue
  if(positions.length>=MAX_POSITIONS)break
  const point=reconciled.positions[item.id]
  if(!point)continue
  ids.add(item.id)
  positions.push({id:item.id,x:roundCoordinate(point.x),y:roundCoordinate(point.y)})
 }
 return {
  version:1,
  positions,
  links:sanitizeLinks(reconciled.links,ids),
  groups:sanitizeGroups(reconciled.groups,ids),
 }
}

/** 布局指纹：用于区分未保存改动，数组按规范顺序比较，坐标按保存精度取整。 */
export function boardStateKey(state:BoardLayoutState,items?:readonly BoardItemLike[]):string{
 const source=items?reconcileBoardState(state,items):state
 const ids=Object.keys(source.positions).sort()
 const positions=ids.map(id=>[id,roundCoordinate(source.positions[id].x),roundCoordinate(source.positions[id].y)])
 const links=source.links
  .map(link=>[link.source,link.target] as [string,string])
  .sort((left,right)=>left[0]===right[0]?(left[1]<right[1]?-1:left[1]>right[1]?1:0):left[0]<right[0]?-1:1)
 const groups=source.groups
  .map(group=>({id:group.id,name:group.name,members:[...group.members].sort()}))
  .sort((left,right)=>left.id<right.id?-1:left.id>right.id?1:0)
 return JSON.stringify({positions,links,groups})
}

/** 分组背景包围盒：随成员位置实时变化，顶部预留组名栏。 */
export function groupBoundingBox(members:readonly string[],positions:Record<string,BoardPoint>):BoardRect|null{
 let minX=Infinity,minY=Infinity,maxX=-Infinity,maxY=-Infinity,count=0
 for(const id of members){
  const point=positions[id]
  if(!point||!isFiniteNumber(point.x)||!isFiniteNumber(point.y))continue
  count+=1
  minX=Math.min(minX,point.x)
  minY=Math.min(minY,point.y)
  maxX=Math.max(maxX,point.x+CARD_WIDTH)
  maxY=Math.max(maxY,point.y+CARD_HEIGHT)
 }
 if(!count)return null
 return {
  x:minX-GROUP_PADDING,
  y:minY-GROUP_PADDING-GROUP_HEADER,
  width:maxX-minX+GROUP_PADDING*2,
  height:maxY-minY+GROUP_PADDING*2+GROUP_HEADER,
 }
}

/** 将选中的卡片编为一组；若选区涉及已有分组，则把该组其余成员一并合入新组，保持组间不重叠。 */
export function createGroup(state:BoardLayoutState,selectedIds:readonly string[],ids:Set<string>,limit=MAX_GROUPS):CreateGroupResult{
 const selected:string[]=[]
 for(const id of selectedIds){
  if(ids.has(id)&&state.positions[id]&&!selected.includes(id))selected.push(id)
 }
 if(selected.length<2)return {ok:false,reason:'请先选中至少两张卡片再编组'}
 const selectedSet=new Set(selected)
 const absorbed:BoardGroup[]=[]
 const remaining:BoardGroup[]=[]
 for(const group of state.groups){
  if(group.members.some(member=>selectedSet.has(member)))absorbed.push(group)
  else remaining.push(group)
 }
 if(remaining.length>=limit)return {ok:false,reason:'分组数量已达上限'}
 const members=[...selected]
 for(const group of absorbed){
  for(const member of group.members){
   if(ids.has(member)&&state.positions[member]&&!members.includes(member))members.push(member)
  }
 }
 const usedIds=new Set(state.groups.map(group=>group.id))
 let index=1
 while(usedIds.has(`group-${index}`))index+=1
 const usedNames=new Set(remaining.map(group=>group.name))
 let nameIndex=index
 while(usedNames.has(`编组 ${nameIndex}`))nameIndex+=1
 const group:BoardGroup={id:`group-${index}`,name:sanitizeGroupName(`编组 ${nameIndex}`)||`编组 ${index}`,members}
 return {
  ok:true,
  group,
  state:{positions:{...state.positions},links:[...state.links],groups:[...remaining,group]},
 }
}

/** 解组：移除所有包含当前选中卡片的分组，卡片位置保持不变。 */
export function ungroupSelection(state:BoardLayoutState,selectedIds:readonly string[]):BoardLayoutState{
 const selected=new Set(selectedIds)
 const groups=state.groups.filter(group=>!group.members.some(member=>selected.has(member)))
 if(groups.length===state.groups.length)return state
 return {...state,links:state.links,groups}
}

/** 整理布局：一键恢复默认编排，即各卡片回到 buildCanvas 给出的 item.x/item.y，保留连线与分组。 */
export function arrangeBoard(state:BoardLayoutState,items:readonly BoardItemLike[]):BoardLayoutState{
 if(!items.length)return state
 const positions:Record<string,BoardPoint>={}
 for(const item of items){
  if(!item||typeof item.id!=='string'||positions[item.id])continue
  if(!state.positions[item.id])continue
  positions[item.id]={x:roundCoordinate(item.x),y:roundCoordinate(item.y)}
 }
 if(!Object.keys(positions).length)return state
 return {...state,positions,links:state.links,groups:state.groups}
}

export function canAddManualLink(state:BoardLayoutState,source:string,target:string,ids:Set<string>):{ok:true}|{ok:false;reason:string}{
 if(typeof source!=='string'||typeof target!=='string'||!ids.has(source)||!ids.has(target))return {ok:false,reason:'只能连接当前画布中的卡片'}
 if(source===target)return {ok:false,reason:'不能把卡片连接到自身'}
 if(state.links.some(link=>link.source===source&&link.target===target))return {ok:false,reason:'两张卡片之间已有参考连线'}
 if(state.links.length>=MAX_LINKS)return {ok:false,reason:'参考连线数量已达上限'}
 return {ok:true}
}

/** 手动参考连线：仅写入布局 links，不产生业务依赖，也不影响自动流程连线。 */
export function addManualLink(state:BoardLayoutState,source:string,target:string,ids:Set<string>):AddLinkResult{
 const check=canAddManualLink(state,source,target,ids)
 if(!check.ok)return check
 return {ok:true,state:{...state,positions:state.positions,links:[...state.links,{source,target}]}}
}

export function removeManualLinks(state:BoardLayoutState,targets:readonly BoardLink[]):BoardLayoutState{
 if(!targets.length)return state
 const keys=new Set(targets.map(link=>pairKey(link.source,link.target)))
 const links=state.links.filter(link=>!keys.has(pairKey(link.source,link.target)))
 if(links.length===state.links.length)return state
 return {...state,positions:state.positions,links}
}

export function manualLinkId(source:string,target:string):string{return `ref:${encodeURIComponent(source)}>${encodeURIComponent(target)}`}
export function businessEdgeId(source:string,target:string):string{return `biz:${encodeURIComponent(source)}>${encodeURIComponent(target)}`}
