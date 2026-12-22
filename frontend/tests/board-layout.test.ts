import test from 'node:test'
import assert from 'node:assert/strict'
import {
 CARD_HEIGHT,CARD_WIDTH,GROUP_HEADER,GROUP_PADDING,
 addManualLink,arrangeBoard,boardStateFromLayout,boardStateKey,businessEdgeId,
 canAddManualLink,cloneBoardState,createGroup,emptyBoardState,findFreeCardPosition,
 groupBoundingBox,groupIdFromNode,groupNodeId,isGroupNodeId,manualLinkId,
 parseSavedLayout,reconcileBoardState,removeManualLinks,roundCoordinate,
 serializeBoardLayout,ungroupSelection,type BoardLayoutState,type BoardRect,
} from '../src/lib/board-layout.ts'

const items=[
 {id:'script',x:40,y:40},{id:'spoken',x:332,y:40},{id:'storyboard',x:624,y:40},
 {id:'cast',x:916,y:40},{id:'lottery',x:1208,y:40},{id:'shot:s1',x:40,y:288},
]

function overlaps(a:{x:number;y:number},b:{x:number;y:number}){
 return Math.abs(a.x-b.x)<CARD_WIDTH&&Math.abs(a.y-b.y)<CARD_HEIGHT
}

function assertNoOverlap(positions:Record<string,{x:number;y:number}>,ids:string[]){
 for(let i=0;i<ids.length;i++)for(let j=i+1;j<ids.length;j++){
  assert.equal(overlaps(positions[ids[i]],positions[ids[j]]),false,`${ids[i]} 与 ${ids[j]} 不应重叠`)
 }
}

test('画布布局：缺失或非法保存布局回退默认坐标且互不重叠',()=>{
 for(const raw of [undefined,null,{}, {version:2,positions:[]},'x',[]]){
  const parsed=parseSavedLayout(raw,items)
  assert.equal(parsed.hasSaved,false)
  assert.deepEqual(parsed.state.positions.script,{x:40,y:40})
  assert.equal(parsed.state.links.length,0)
  assert.equal(parsed.state.groups.length,0)
  assertNoOverlap(parsed.state.positions,items.map(item=>item.id))
 }
})

test('画布布局：载入已保存坐标优先，忽略失效条目，缺坐标新卡避让已有卡片',()=>{
 const raw={version:1,positions:[
  {id:'script',x:100,y:200},{id:'script',x:999,y:999},{id:'ghost',x:5,y:5},
  {id:'spoken',x:null,y:1},{id:'storyboard',x:200000,y:1},
  {id:'cast',x:-50.555,y:12.345},{id:'lottery',x:0,y:-0},
 ],links:[
  {source:'script',target:'spoken'},{source:'script',target:'spoken'},{source:'script',target:'script'},
  {source:'script',target:'ghost'},{source:'cast',target:'lottery'},
 ],groups:[
  {id:'group-1',name:'  第一组  ',members:['script','spoken']},
  {id:'group-1',name:'重复编号',members:['storyboard','cast']},
  {id:'group-2',name:'重叠组',members:['spoken','cast']},
  {id:'bad id',name:'非法编号',members:['storyboard','cast']},
  {id:'group-3',name:'',members:['storyboard','cast']},
  {id:'group-4',name:'含失效成员',members:['storyboard','ghost']},
  {id:'group-5',name:'有效组二',members:['storyboard','cast']},
 ]}
 const parsed=parseSavedLayout(raw,items)
 assert.equal(parsed.hasSaved,true)
 // 已存在坐标原样保留（含取整与清理失效卡片）
 assert.deepEqual(parsed.state.positions.script,{x:100,y:200})
 assert.deepEqual(parsed.state.positions.cast,{x:-50.55,y:12.35})
 assert.deepEqual(parsed.state.positions.lottery,{x:0,y:0})
 assert.equal(parsed.state.positions['ghost'],undefined)
 // 缺坐标的新卡避开已有卡片，彼此也不重叠
 const existing=[{id:'script',x:100,y:200},{id:'cast',x:-50.55,y:12.35},{id:'lottery',x:0,y:0}]
 const fresh=['spoken','storyboard','shot:s1'].map(id=>({id,...parsed.state.positions[id]}))
 for(const card of fresh){
  for(const old of existing)assert.equal(overlaps(card,old),false,`新卡 ${card.id} 不应与已有卡片 ${old.id} 重叠`)
 }
 assertNoOverlap(parsed.state.positions,fresh.map(card=>card.id))
 assert.notDeepEqual(parsed.state.positions['shot:s1'],{x:40,y:288})
 assert.deepEqual(parsed.state.links,[{source:'script',target:'spoken'},{source:'cast',target:'lottery'}])
 assert.deepEqual(parsed.state.groups,[{id:'group-1',name:'第一组',members:['script','spoken']},{id:'group-5',name:'有效组二',members:['storyboard','cast']}])
 // 幂等：再次对齐保持全部坐标不变
 const again=reconcileBoardState(parsed.state,items)
 assert.deepEqual(again.positions,parsed.state.positions)
})

test('画布布局：移除消失卡片及关联连线与分组，新卡不压住保留卡片',()=>{
 const state={positions:{script:{x:1,y:2},'shot:s1':{x:3,y:4},'shot:s2':{x:5,y:6},cast:{x:7,y:8}},links:[{source:'shot:s1',target:'shot:s2'},{source:'script',target:'cast'}],groups:[{id:'g1',name:'a',members:['shot:s1','shot:s2']},{id:'g2',name:'b',members:['script','cast']}]}
 const next=reconcileBoardState(state,items.filter(item=>item.id!=='shot:s1'))
 assert.equal(next.positions['shot:s1'],undefined)
 assert.deepEqual(next.links,[{source:'script',target:'cast'}])
 assert.deepEqual(next.groups,[{id:'g2',name:'b',members:['script','cast']}])
 // 已有卡片（即便用户主动叠放）保持原坐标
 assert.deepEqual(next.positions.script,{x:1,y:2})
 assert.deepEqual(next.positions.cast,{x:7,y:8})
 for(const fresh of ['spoken','storyboard','lottery']){
  for(const id of ['script','cast'])assert.equal(overlaps(next.positions[fresh],next.positions[id]),false,`新卡 ${fresh} 不应压住已有卡片 ${id}`)
 }
})

test('画布布局：新卡排在旧卡之前也先避让旧卡已存坐标，保留旧卡重叠与序列化顺序',()=>{
 // 新镜头在 items 中排在旧角色卡之前，默认坐标还与旧卡已存位置完全相同
 const list=[
  {id:'shot:new',x:100,y:100},
  {id:'character:old',x:100,y:100},
  {id:'character:other',x:100,y:100},
 ]
 // 两张旧卡已存坐标相同（用户手动叠放），且与前置新卡默认位冲突
 const saved:BoardLayoutState={positions:{'character:old':{x:100,y:100},'character:other':{x:100,y:100}},links:[],groups:[]}
 const next=reconcileBoardState(saved,list)
 // 旧卡坐标原样保留，包括旧卡之间的手动重叠
 assert.deepEqual(next.positions['character:old'],{x:100,y:100})
 assert.deepEqual(next.positions['character:other'],{x:100,y:100})
 // 前置新卡必须避让排在后面的旧卡占位，不能压住任何旧卡
 assert.notDeepEqual(next.positions['shot:new'],{x:100,y:100})
 for(const oldId of ['character:old','character:other']){
  assert.equal(overlaps(next.positions['shot:new'],next.positions[oldId]),false,'新卡不应占用排在后面的旧卡已存位置')
 }
 // 再次对齐与保存重载幂等，序列化 positions 仍按 items 原始顺序
 const again=reconcileBoardState(next,list)
 assert.deepEqual(again.positions,next.positions)
 const layout=serializeBoardLayout(next,list)
 assert.deepEqual(layout.positions.map(position=>position.id),['shot:new','character:old','character:other'])
 assert.deepEqual(layout.positions.find(position=>position.id==='shot:new'),{id:'shot:new',...next.positions['shot:new']})
 const reloaded=boardStateFromLayout(layout,list)
 assert.deepEqual(reloaded.positions,next.positions)
 assert.equal(boardStateKey(reloaded,list),boardStateKey(next,list))
 // 旧卡默认位不同但已存位置恰好压住前置新卡默认位时，同样以旧卡占位优先
 const list2=[{id:'shot:a',x:0,y:0},{id:'character:z',x:500,y:500}]
 const saved2:BoardLayoutState={positions:{'character:z':{x:0,y:0}},links:[],groups:[]}
 const next2=reconcileBoardState(saved2,list2)
 assert.deepEqual(next2.positions['character:z'],{x:0,y:0})
 assert.notDeepEqual(next2.positions['shot:a'],{x:0,y:0})
 assert.equal(overlaps(next2.positions['shot:a'],{x:0,y:0}),false)
})

test('画布布局：新增卡片自动找空位、保留旧坐标且多次对齐结果一致',()=>{
 const defaults=[{id:'a',x:0,y:0},{id:'b',x:292,y:0},{id:'c',x:584,y:0},{id:'d',x:876,y:0}]
 // b 被移动到 c 的默认位置；后加入的 c、d 需要避让
 const saved:BoardLayoutState={positions:{a:{x:0,y:0},b:{x:584,y:0}},links:[],groups:[]}
 const next=reconcileBoardState(saved,defaults)
 assert.deepEqual(next.positions.a,{x:0,y:0})
 assert.deepEqual(next.positions.b,{x:584,y:0})
 assert.deepEqual(next.positions.c,{x:876,y:0})
 assert.notDeepEqual(next.positions.d,{x:876,y:0})
 assertNoOverlap(next.positions,['a','b','c','d'])
 const second=reconcileBoardState(next,defaults)
 assert.deepEqual(second.positions,next.positions)
 // 保存再载入保持同一坐标（保存、载入一致）
 const serialized=serializeBoardLayout(next,defaults)
 const reloaded=boardStateFromLayout(serialized,defaults)
 assert.deepEqual(reloaded.positions,next.positions)
 assert.equal(boardStateKey(reloaded,defaults),boardStateKey(next,defaults))
})

test('画布布局：新卡默认位置被多张旧卡占用时仍能找到不重叠空位',()=>{
 const cols=4,pitchX=292,pitchY=248,list:Array<{id:string;x:number;y:number}>=[]
 for(let i=0;i<12;i++)list.push({id:`n${i}`,x:40+(i%cols)*pitchX,y:40+Math.floor(i/cols)*pitchY})
 const saved:BoardLayoutState={positions:{},links:[],groups:[]}
 for(let i=0;i<8;i++)saved.positions[`n${i}`]={x:40+(i%cols)*pitchX,y:40+Math.floor(i/cols)*pitchY}
 // 用户把 n0..n3 移动到下一行默认位置，后加入的 n8..n11 必须避让
 for(let i=0;i<4;i++)saved.positions[`n${i}`]={x:40+(i%cols)*pitchX,y:40+2*pitchY}
 const next=reconcileBoardState(saved,list)
 for(let i=0;i<8;i++)assert.deepEqual(next.positions[`n${i}`],saved.positions[`n${i}`])
 assertNoOverlap(next.positions,list.map(item=>item.id))
})

test('画布布局：空位查找与暴力扫描结果一致且不重叠',()=>{
 // 用确定性的伪随机坐标覆盖网格哈希边界
 let seed=20261221
 const random=()=>{seed=(seed*1664525+1013904223)>>>0;return seed/4294967296}
 const occupied:BoardRect[]=[]
 for(let i=0;i<40;i++)occupied.push({x:Math.round((random()-0.5)*2400),y:Math.round((random()-0.5)*1600),width:CARD_WIDTH,height:CARD_HEIGHT})
 const collides=(p:{x:number;y:number},gap:number)=>occupied.some(rect=>
  p.x<rect.x+rect.width+gap&&p.x+CARD_WIDTH+gap>rect.x&&p.y<rect.y+rect.height+gap&&p.y+CARD_HEIGHT+gap>rect.y)
 for(let n=0;n<60;n++){
  const desired={x:Math.round((random()-0.5)*2400),y:Math.round((random()-0.5)*1600)}
  const found=findFreeCardPosition(desired,occupied)
  // 默认位不重叠时保持默认位；被占用时换到不冲突的空位
  if(!collides(desired,0))assert.deepEqual(found,desired)
  assert.equal(collides(found,0),false,'结果不应与任何已占卡片重叠')
  // 相同占用集合再次查找结果稳定
  assert.deepEqual(findFreeCardPosition(desired,occupied),found)
 }
 // 邻近默认位时右移优先，整行占满后落到下一行
 assert.deepEqual(findFreeCardPosition({x:100,y:0},[{x:0,y:0,width:CARD_WIDTH,height:CARD_HEIGHT}]),{x:392,y:0})
 const fullRow=[0,1,2,3].map(i=>({x:i*292,y:0,width:CARD_WIDTH,height:CARD_HEIGHT}))
 const below=findFreeCardPosition({x:0,y:0},fullRow)
 assert.equal(below.y>0,true)
 assert.equal(overlaps(below,{x:0,y:0}),false)
})

test('画布布局：1200 张卡片默认布局对齐保持稳定且无重复无重叠',()=>{
 const cols=4,pitchX=292,pitchY=248,list:Array<{id:string;x:number;y:number}>=[]
 const total=1200
 for(let i=0;i<total;i++)list.push({id:`card:${i}`,x:40+(i%cols)*pitchX,y:40+Math.floor(i/cols)*pitchY})
 const first=reconcileBoardState(emptyBoardState(),list)
 assert.equal(Object.keys(first.positions).length,total)
 assert.deepEqual(first.positions['card:0'],{x:40,y:40})
 assert.deepEqual(first.positions[`card:${total-1}`],{x:40+((total-1)%cols)*pitchX,y:40+Math.floor((total-1)/cols)*pitchY})
 assertNoOverlap(first.positions,['card:0','card:1','card:4','card:5',`card:${total-2}`,`card:${total-1}`])
 // 二次对齐与保存往返结果不变
 const second=reconcileBoardState(first,list)
 assert.equal(boardStateKey(second,list),boardStateKey(first,list))
 const layout=serializeBoardLayout(first,list)
 assert.equal(layout.positions.length,total)
 assert.equal(boardStateKey(boardStateFromLayout(layout,list),list),boardStateKey(first,list))
})

test('画布布局：保存序列化清理失效坐标、连线与分组且符合合同字段',()=>{
 const state={positions:{script:{x:10.123,y:20.126},spoken:{x:3,y:4}},links:[{source:'script',target:'spoken'},{source:'script',target:'spoken'},{source:'script',target:'ghost'},{source:'cast',target:'cast'}],groups:[{id:'g1',name:'x'.repeat(60),members:['script','spoken','ghost']},{id:'g2',name:'有效',members:['script','spoken']}]}
 const layout=serializeBoardLayout(state,items)
 assert.equal(layout.version,1)
 assert.equal(layout.positions.length,items.length)
 assert.deepEqual(layout.positions.find(position=>position.id==='script'),{id:'script',x:10.12,y:20.13})
 assert.deepEqual(layout.links,[{source:'script',target:'spoken'}])
 assert.deepEqual(layout.groups,[{id:'g2',name:'有效',members:['script','spoken']}])
 assert.deepEqual(Object.keys(layout).sort(),['groups','links','positions','version'])
 // 重复 id 不重复保存
 assert.equal(serializeBoardLayout(emptyBoardState(),[...items,items[0]]).positions.length,items.length)
})

test('画布布局：分组包围盒、编组吸并、解组与参考连线',()=>{
 const rect=groupBoundingBox(['a','b'],{a:{x:0,y:100},b:{x:300,y:50},c:{x:999,y:999}})
 assert.deepEqual(rect,{x:-GROUP_PADDING,y:50-GROUP_PADDING-GROUP_HEADER,width:300+CARD_WIDTH+GROUP_PADDING*2,height:100+CARD_HEIGHT-50+GROUP_PADDING*2+GROUP_HEADER})
 assert.equal(groupBoundingBox([],{}),null)

 const ids=new Set(items.map(item=>item.id))
 const base=reconcileBoardState(emptyBoardState(),items)
 assert.equal(createGroup(base,['script'],ids).ok,false)
 assert.equal(createGroup(base,['script','ghost'],ids).ok,false)
 const first=createGroup(base,['script','spoken'],ids)
 assert.equal(first.ok,true)
 if(!first.ok)return
 assert.equal(first.group.id,'group-1')
 assert.equal(first.group.name,'编组 1')
 assert.deepEqual(first.group.members,['script','spoken'])
 const second=createGroup(first.state,['storyboard','cast'],ids)
 assert.equal(second.ok,true)
 if(!second.ok)return
 const third=createGroup(second.state,['spoken','lottery'],ids)
 assert.equal(third.ok,true)
 if(!third.ok)return
 assert.equal(third.state.groups.length,2)
 assert.deepEqual(third.group.members,['spoken','lottery','script'])
 const flat=third.state.groups.flatMap(group=>group.members)
 assert.equal(new Set(flat).size,flat.length)
 assert.equal(ungroupSelection(third.state,['shot:s1']).groups.length,2)
 const ungrouped=ungroupSelection(third.state,['spoken','storyboard'])
 assert.equal(ungrouped.groups.length,0)
 assert.deepEqual(ungrouped.positions,third.state.positions)

 let linkState=base
 assert.equal(canAddManualLink(linkState,'script','script',ids).ok,false)
 assert.equal(canAddManualLink(linkState,'script','ghost',ids).ok,false)
 const added=addManualLink(linkState,'script','spoken',ids)
 assert.equal(added.ok,true)
 if(added.ok)linkState=added.state
 assert.equal(canAddManualLink(linkState,'script','spoken',ids).ok,false)
 const reverse=addManualLink(linkState,'spoken','script',ids)
 assert.equal(reverse.ok,true)
 if(reverse.ok)linkState=reverse.state
 assert.deepEqual(removeManualLinks(linkState,[{source:'script',target:'spoken'}]).links,[{source:'spoken',target:'script'}])
 assert.equal(removeManualLinks(linkState,[{source:'cast',target:'lottery'}]),linkState)
 assert.equal(manualLinkId('a','b'),'ref:a>b')
 assert.equal(businessEdgeId('a','b'),'biz:a>b')
 assert.equal(groupNodeId('group-1'),'group-node:group-1')
 assert.equal(groupIdFromNode('group-node:group-1'),'group-1')
 assert.equal(isGroupNodeId('group-node:group-1'),true)
 assert.equal(isGroupNodeId('script'),false)
})

test('画布布局：整理布局按 B 默认 item.x/y 恢复，保留连线与编组且可撤销',()=>{
 const custom=[{id:'script',x:10,y:20},{id:'spoken',x:300,y:20},{id:'storyboard',x:590,y:20},{id:'cast',x:880,y:20},{id:'lottery',x:10,y:260},{id:'shot:s1',x:300,y:260}]
 const ids=new Set(custom.map(item=>item.id))
 const base=reconcileBoardState(emptyBoardState(),custom)
 // 无分组：移开的卡片一键恢复默认坐标
 const moved:BoardLayoutState={...base,positions:{...base.positions,script:{x:999,y:888},'shot:s1':{x:-300,y:400}}}
 const arranged=arrangeBoard(moved,custom)
 assert.deepEqual(arranged.positions,{script:{x:10,y:20},spoken:{x:300,y:20},storyboard:{x:590,y:20},cast:{x:880,y:20},lottery:{x:10,y:260},'shot:s1':{x:300,y:260}})
 assert.deepEqual(reconcileBoardState(arranged,custom).positions,arranged.positions)
 // 有分组：保留编组、连线；撤销由调用方历史快照恢复
 const linked=addManualLink(moved,'script','shot:s1',ids)
 assert.equal(linked.ok,true)
 if(!linked.ok)return
 const grouped=createGroup(linked.state,['script','spoken'],ids)
 assert.equal(grouped.ok,true)
 if(!grouped.ok)return
 const tidy=arrangeBoard(grouped.state,custom)
 assert.deepEqual(tidy.groups,grouped.state.groups)
 assert.deepEqual(tidy.links,grouped.state.links)
 assert.deepEqual(tidy.positions.script,{x:10,y:20})
 // 恢复前的快照仍可复原移开后的坐标（撤销往返）
 const before=cloneBoardState(grouped.state)
 const undone=reconcileBoardState(before,custom)
 assert.deepEqual(undone.positions.script,{x:999,y:888})
 assert.deepEqual(undone.groups,grouped.state.groups)
})

test('画布布局：状态指纹与坐标取整稳定',()=>{
 const a={positions:{b:{x:1.004,y:2},a:{x:3,y:4}},links:[{source:'a',target:'b'},{source:'b',target:'a'}],groups:[{id:'g2',name:'二',members:['b','a']},{id:'g1',name:'一',members:['a','b']}]}
 const b={positions:{a:{x:3,y:4},b:{x:1.0,y:2.001}},links:[{source:'b',target:'a'},{source:'a',target:'b'}],groups:[{id:'g1',name:'一',members:['b','a']},{id:'g2',name:'二',members:['a','b']}]}
 assert.equal(boardStateKey(a),boardStateKey(b))
 const changed=cloneBoardState(a)
 changed.groups[0].name='改'
 assert.notEqual(boardStateKey(a),boardStateKey(changed))
 assert.equal(roundCoordinate(1e9),100000)
 assert.equal(roundCoordinate(-1e9),-100000)
 assert.equal(roundCoordinate(NaN),0)
 assert.equal(Object.is(roundCoordinate(-0.0001),0),true)
})
