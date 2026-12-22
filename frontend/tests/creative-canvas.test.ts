import test from 'node:test'
import assert from 'node:assert/strict'
import {
 CANVAS_CARD_HEIGHT,CANVAS_CARD_WIDTH,CANVAS_FIXED_IDS,CANVAS_MAX_COORD,
 buildCanvas,buildCanvasLayout,buildShotPreviews,canvasNodeId,emptyCanvasLayout,isSafeMediaRef,isValidCanvasNodeId,
 overlayCanvasLayout,pruneCanvasLayout,shotPhotoOptions,type CanvasItem,type CanvasLayout,type ShotPreview,
} from '../src/lib/creative-canvas.ts'
import type {Asset,Project} from '../src/lib/domain.ts'
import type {VisualBatch,VisualCandidate,VisualCharacter,VisualNeed} from '../src/lib/visual-candidates.ts'
import type {StoryboardShot} from '../src/lib/storyboard.ts'

type DraftNode={status:string;draft:string;output:string;revision:number;dependencies:Record<string,number>}

const node=(draft:string,output='',status='DRAFT'):DraftNode=>({status,draft,output,revision:1,dependencies:{}})

interface ProjectInput{
 id?:string
 n22?:string
 n22Out?:string
 n22Status?:string
 n23?:string
 n24?:string
 n24Out?:string
 n24Status?:string
 wb?:unknown
 voiceCast?:unknown
}

function makeProject(input:ProjectInput={}):Project{
 const nodes:Record<string,unknown>={}
 if(input.n22!==undefined||input.n22Out!==undefined)nodes.N22=node(input.n22??'',input.n22Out??'',input.n22Status??'DRAFT')
 if(input.n23!==undefined)nodes.N23=node(input.n23)
 if(input.n24!==undefined||input.n24Out!==undefined)nodes.N24=node(input.n24??'',input.n24Out??'',input.n24Status??'DRAFT')
 const project:Record<string,unknown>={
  id:input.id??'p1',title:'测试作品',brief:'',template:'SCREENCAST',platforms:['DOUYIN'],budget:0,sample:false,poster:'blue',
  createdAt:'2026-01-01T00:00:00.000Z',nodes,approvals:{},bindings:{},nodeBindings:{},
 }
 if(input.wb!==undefined)project.visualWorkbench=input.wb
 if(input.voiceCast!==undefined)project.voiceCast=input.voiceCast
 return project as unknown as Project
}

const workbench=(input:{needs?:unknown[];batches?:unknown[];candidates?:unknown[];characters?:unknown[];placements?:unknown[]}={})=>({
 schemaVersion:3,revision:1,needs:input.needs??[],batches:input.batches??[],candidates:input.candidates??[],
 placements:input.placements??[],uses:[],legacyAdoptions:[],characters:input.characters??[],
})

const asset=(id:string,projectId='p1',fileRef=`/api/v1/files/${id}`,type='image/png',name=`${id}.png`):Asset=>(
 {id,name,type,size:128,source:'测试上传',fileRef,projectId,createdAt:'2026-01-01T00:00:00.000Z'}
)

const need=(overrides:Partial<VisualNeed>&{id:string}):VisualNeed=>({
 title:`需求 ${overrides.id}`,description:'',productionNodeId:'N27',revision:1,createdAt:'2026-01-01T00:00:00.000Z',...overrides,
})

const batch=(overrides:Partial<VisualBatch>&{id:string;needId?:string}):VisualBatch=>({
 needId:'n1',mediaKind:'IMAGE',prompt:'雨夜灯塔',modelSnapshot:{name:'测试模型甲',provider:'MANUAL_IMPORT',remoteModelId:'m',protocol:'MOCK'},
 parameters:{},budgetCents:100,createdAt:'2026-01-01T00:00:00.000Z',...overrides,
})

const candidate=(overrides:Partial<VisualCandidate>&{id:string}):VisualCandidate=>({
 needId:'n1',batchId:'b1',assetId:'a1',fileRef:'/api/v1/files/a1',sha256:'a'.repeat(64),mediaKind:'IMAGE',seed:'',
 costCents:10,note:'',status:'PENDING',createdAt:'2026-01-01T00:00:00.000Z',...overrides,
})

const character=(overrides:Partial<VisualCharacter>&{id:string}):VisualCharacter=>(
 {name:`角色 ${overrides.id}`,description:'',views:{},revision:1,updatedAt:'2026-01-01T00:00:00.000Z',...overrides}
)

const json=(value:unknown)=>JSON.stringify(value)
const shotsDoc=(shots:unknown[])=>json({shots})
const itemById=(items:CanvasItem[],id:string)=>{const item=items.find(entry=>entry.id===id);assert.ok(item,`缺少卡片 ${id}`);return item}
const edgeKeys=(edges:{source:string;target:string}[])=>edges.map(edge=>`${edge.source}->${edge.target}`).sort()
const expectEdges=(edges:{source:string;target:string}[],expected:string[])=>assert.deepEqual(edgeKeys(edges),[...expected].sort())

function assertNoOverlap(items:CanvasItem[]){
 for(let i=0;i<items.length;i++)for(let j=i+1;j<items.length;j++){
  const a=items[i],b=items[j]
  const overlap=a.x<b.x+CANVAS_CARD_WIDTH&&b.x<a.x+CANVAS_CARD_WIDTH&&a.y<b.y+CANVAS_CARD_HEIGHT&&b.y<a.y+CANVAS_CARD_HEIGHT
  assert.equal(overlap,false,`${a.id} 与 ${b.id} 重叠`)
 }
}

function assertValidItems(items:CanvasItem[]){
 const ids=new Set<string>()
 for(const item of items){
  assert.ok(!ids.has(item.id),`重复卡片 ${item.id}`)
  ids.add(item.id)
  assert.ok(isValidCanvasNodeId(item.id),`非法节点 id：${item.id}`)
  assert.ok(Number.isFinite(item.x)&&Number.isFinite(item.y),`${item.id} 坐标非有限数`)
  assert.ok(Math.abs(item.x)<=CANVAS_MAX_COORD&&Math.abs(item.y)<=CANVAS_MAX_COORD,`${item.id} 坐标越界`)
  assert.ok(item.title.trim().length>0&&item.subtitle.trim().length>0,`${item.id} 缺少可读名称或副标题`)
  for(const media of item.media??[])assert.ok(isSafeMediaRef(media.src),`${item.id} 媒体引用不安全：${media.src}`)
  for(const frame of item.frames??[])if(frame.media)assert.ok(isSafeMediaRef(frame.media.src),`${item.id} 分镜预览引用不安全`)
 }
 return ids
}

function bounds(items:CanvasItem[]){
 const minX=Math.min(...items.map(item=>item.x)),maxX=Math.max(...items.map(item=>item.x+CANVAS_CARD_WIDTH))
 const minY=Math.min(...items.map(item=>item.y)),maxY=Math.max(...items.map(item=>item.y+CANVAS_CARD_HEIGHT))
 return {minX,maxX,minY,maxY,width:maxX-minX,height:maxY-minY}
}

test('空作品：固定五卡首行等宽排开，人物选型为空态，主线 script→spoken→storyboard',()=>{
 const result=buildCanvas(makeProject(),[])
 const fixed=result.items
 assert.equal(fixed.length,5)
 assert.deepEqual(fixed.map(item=>item.id),[...CANVAS_FIXED_IDS])
 assert.deepEqual(fixed.map(item=>item.kind),['script','spoken','storyboard','cast','lottery'])
 assert.deepEqual(fixed.map(item=>item.refId),['N22','N23','N24','',''])
 assert.deepEqual(fixed.map(item=>item.title),['完整剧本','口语稿','分镜表','人物选型','画面抽卡'])
 for(let index=0;index<fixed.length;index++){
  const item=fixed[index]
  assert.equal(item.y,40,`${item.id} 应在首行`)
  assert.equal(item.x,40+index*(CANVAS_CARD_WIDTH+24),`${item.id} 首行等宽连续`)
  assert.equal(item.empty,true)
  assert.deepEqual(item.lines,[])
  assert.equal(item.media,undefined)
  assert.equal(item.frames,undefined)
  assert.ok(item.hint&&item.hint.length>0,`${item.id} 缺少精简操作提示`)
  assert.equal(item.statusTone,'muted')
 }
 assert.equal(itemById(fixed,'cast').hint,'创建或导入人物')
 assert.equal(itemById(fixed,'cast').subtitle,'尚未创建人物')
 assert.equal(itemById(fixed,'cast').statusLabel,'未创建')
 assert.equal(itemById(fixed,'lottery').statusLabel,'未开始')
 expectEdges(result.edges,['script->spoken','spoken->storyboard'])
 assertValidItems(fixed)
 assertNoOverlap(fixed)
 assert.ok(bounds(fixed).maxX<=1440,'空项目首行应可在普通桌面宽度读清')

 const malformed=buildCanvas(makeProject({wb:{schemaVersion:3,needs:'bad',batches:null,candidates:[null,{id:''}],characters:[{id:'x'.repeat(121)},5]}}),[])
 assert.deepEqual(malformed.items.map(item=>item.id),[...CANVAS_FIXED_IDS])
 expectEdges(malformed.edges,['script->spoken','spoken->storyboard'])
})

test('人物选型卡读取本作品 characters 与可用人物图，不用 voiceCast 冒充',()=>{
 const assets=[
  asset('own1'),asset('own2'),asset('own3'),asset('own4'),
  asset('vid','p1','/api/v1/files/vid','video/mp4','clip.mp4'),
  asset('foreign','other'),
 ]
 const make=(characters:unknown[],voiceCast:unknown[]=[])=>buildCanvas(makeProject({
  wb:workbench({
   candidates:[
    candidate({id:'c1',assetId:'own1',fileRef:'/api/v1/files/own1'}),
    candidate({id:'c2',assetId:'own2',fileRef:'/api/v1/files/own2'}),
    candidate({id:'c3',assetId:'own3',fileRef:'/api/v1/files/own3'}),
    candidate({id:'c4',assetId:'own4',fileRef:'/api/v1/files/own4'}),
    candidate({id:'c_rej',assetId:'own1',fileRef:'/api/v1/files/own1',status:'REJECTED'}),
    candidate({id:'c_foreign',assetId:'foreign',fileRef:'/api/v1/files/foreign'}),
    candidate({id:'c_video',assetId:'vid',fileRef:'/api/v1/files/vid',mediaKind:'VIDEO'}),
   ],
   characters,
  }),
  voiceCast,
 }),assets)

 const voiceCast=[{speaker:'旁白',roleId:'narrator',name:'沉稳旁白',version:'1.2'},{speaker:'林夏',roleId:'linxia',name:'清亮女声',version:'2.0'}]
 const rich=make([
  character({id:'char_linxia',name:'林夏',description:'年轻守塔人',views:{front:'c1',fullBody:'c2'}}),
  character({id:'char_laozhou',name:'老周',description:'老守塔人',views:{front:'c2'}}),
 ],voiceCast)
 const cast=itemById(rich.items,'cast')
 assert.equal(cast.kind,'cast')
 assert.equal(cast.refId,'')
 assert.equal(cast.title,'人物选型')
 assert.equal(cast.statusLabel,'2 位人物')
 assert.equal(cast.subtitle,'林夏、老周')
 assert.equal(cast.statusTone,'blue')
 assert.equal(cast.empty,false)
 assert.equal(cast.hint,undefined)
 assert.deepEqual(cast.media?.map(media=>media.src),['/api/v1/files/own1','/api/v1/files/own2'])
 assert.deepEqual(cast.media?.map(media=>media.alt),['林夏','老周'])
 assert.ok(!JSON.stringify(cast).includes('配音')&&!JSON.stringify(cast).includes('旁白')&&!JSON.stringify(cast).includes('沉稳'))
 // 人物选型→角色 归属线
 assert.ok(edgeKeys(rich.edges).includes('cast->character:char_linxia'))
 assert.ok(edgeKeys(rich.edges).includes('cast->character:char_laozhou'))

 const many=make([
  character({id:'c_a',name:'甲',views:{front:'c1'}}),
  character({id:'c_b',name:'乙',views:{front:'c2'}}),
  character({id:'c_c',name:'丙',views:{front:'c3'}}),
  character({id:'c_d',name:'丁',views:{front:'c4'}}),
 ])
 const manyCast=itemById(many.items,'cast')
 assert.equal(manyCast.statusLabel,'4 位人物')
 assert.equal(manyCast.subtitle,'甲、乙 等 4 位')
 assert.equal(manyCast.media?.length,3)

 const noImage=make([
  character({id:'c_x',name:'无图',views:{front:'c_rej'}}),
  character({id:'c_y',name:'外作',views:{front:'c_foreign'}}),
  character({id:'c_z',name:'视频',views:{front:'c_video'}}),
 ],voiceCast)
 const noImageCast=itemById(noImage.items,'cast')
 assert.equal(noImageCast.statusLabel,'3 位人物')
 assert.equal(noImageCast.media,undefined)
 assert.equal(noImageCast.empty,false)
 assert.equal(noImageCast.hint,'打开人物档案补齐视图')
 // 即使有 voiceCast，没有 characters 时仍保持空态
 const onlyVoice=make([],voiceCast)
 const onlyVoiceCast=itemById(onlyVoice.items,'cast')
 assert.equal(onlyVoiceCast.empty,true)
 assert.equal(onlyVoiceCast.title,'人物选型')
 assert.equal(onlyVoiceCast.subtitle,'尚未创建人物')
 assert.equal(onlyVoiceCast.hint,'创建或导入人物')
 assert.equal(onlyVoiceCast.media,undefined)
 assert.equal(onlyVoiceCast.statusLabel,'未创建')
})

test('剧本/口语/分镜优先当前草稿，旧纯文本兼容且不丢真实内容',()=>{
 const draftScript=json({
  segments:[
   {id:'s1',action:'海雾漫过防波堤',dialogue:[{speaker:'旁白',text:'风起了。'}]},
   {id:'s2',action:'',dialogue:[{speaker:'林夏',text:'今晚由我守塔。'}]},
  ],
  claims:[],sourceRefs:['原创'],estimatedDurationMs:12000,
 })
 const script=buildCanvas(makeProject({n22:draftScript,n22Out:'旧输出不应出现',n22Status:'COMPLETED'}),[]).items[0]
 assert.equal(script.title,'完整剧本')
 assert.equal(script.subtitle,'N22 · 2 段 · 2 句对白 · 预计 12 秒')
 assert.equal(script.statusLabel,'已完成')
 assert.equal(script.statusTone,'mint')
 assert.equal(script.empty,false)
 assert.deepEqual(script.lines,[{lead:'旁白',text:'风起了。'},{lead:'林夏',text:'今晚由我守塔。'},{text:'海雾漫过防波堤'}])
 assert.ok(!script.lines.some(line=>line.text.includes('旧输出')))

 const legacyScript=buildCanvas(makeProject({n22:'',n22Out:'第一行旧剧本\n第二行旧剧本'}),[]).items[0]
 assert.equal(legacyScript.subtitle,'N22 · 文本 · 2 行')
 assert.deepEqual(legacyScript.lines,[{text:'第一行旧剧本'},{text:'第二行旧剧本'}])
 assert.equal(legacyScript.empty,false)

 const draftOverOutput=buildCanvas(makeProject({n22:'草稿旧文本一\n草稿旧文本二',n22Out:draftScript}),[]).items[0]
 assert.equal(draftOverOutput.subtitle,'N22 · 文本 · 2 行')
 assert.deepEqual(draftOverOutput.lines.map(line=>line.text),['草稿旧文本一','草稿旧文本二'])

 const spokenLegacy='第一集：灯塔守望者\n旁白：海雾漫过礁石。\n林夏：今晚由我守塔。\n旁白：雨声渐密。'
 const spoken=buildCanvas(makeProject({n23:spokenLegacy}),[]).items[1]
 assert.equal(spoken.title,'口语稿')
 assert.equal(spoken.subtitle,'N23 · 3 句')
 assert.equal(spoken.badge,'2 位说话人')
 assert.equal(spoken.empty,false)
 assert.deepEqual(spoken.lines.map(line=>line.lead),['旁白','林夏','旁白'])
 assert.ok(!spoken.lines.some(line=>line.text.includes('灯塔守望者')))

 const spokenStructured=json({
  spokenScript:'旁白：海雾漫过礁石。\n林夏：今晚由我守塔。\n老周：记住，灯是给人看的。',
  timingEstimate:45,pronunciationGuide:[],previewRefs:[],
 })
 const spokenJson=buildCanvas(makeProject({n23:spokenStructured}),[]).items[1]
 assert.equal(spokenJson.subtitle,'N23 · 3 句 · 约 45 秒')
 assert.equal(spokenJson.badge,'3 位说话人')
 assert.equal(spokenJson.lines.length,3)

 const noDialogue=buildCanvas(makeProject({n23:json({spokenScript:'',noDialogueReason:'全片为环境声，无对白。',timingEstimate:20})}),[]).items[1]
 assert.equal(noDialogue.empty,false)
 assert.equal(noDialogue.subtitle,'N23 · 全片无对白 · 约 20 秒')
 assert.equal(noDialogue.lines[0].lead,'无对白')

 const legacyBoard=buildCanvas(makeProject({n24:'镜头一：雨夜灯塔\n镜头二：清晨归航\n镜头三：尾声'}),[])
 assert.equal(legacyBoard.items.length,5)
 const board=itemById(legacyBoard.items,'storyboard')
 assert.equal(board.subtitle,'N24 · 文本 · 3 行')
 assert.equal(board.badge,'纯文本')
 assert.deepEqual(board.lines.map(line=>line.text),['镜头一：雨夜灯塔','镜头二：清晨归航','镜头三：尾声'])
 assert.equal(board.empty,false)
 expectEdges(legacyBoard.edges,['script->spoken','spoken->storyboard'])

 const draftBoard=shotsDoc([
  {id:'S01',action:'雨夜灯塔光束扫过防波堤',framing:'远景',durationMs:1000,source:'AI',transition:'',dialogue:[{line:1,speaker:'旁白',text:'海雾漫过礁石。'}],productionSpec:{keyShot:true}},
  {id:'S02',action:'老周把钥匙放进林夏掌心',framing:'中景',durationMs:2500,source:'AI',transition:'',dialogue:[]},
  {id:'S03',action:'渔船归航',framing:'全景',durationMs:500,source:'AI',transition:'',dialogue:[],productionSpec:{keyShot:true}},
 ])
 const story=buildCanvas(makeProject({n24:draftBoard,n24Out:'旧分镜文本不应出现'}),[])
 const storyboard=itemById(story.items,'storyboard')
 assert.equal(storyboard.subtitle,'N24 · 3 镜 · 4 秒')
 assert.equal(storyboard.badge,'2 个关键镜')
 assert.equal(storyboard.frames?.length,3)
 assert.deepEqual(storyboard.frames?.map(frame=>frame.label),['S01','S02','S03'])
 const s01=itemById(story.items,'shot:S01')
 assert.equal(s01.refId,'S01')
 assert.equal(s01.title,'S01')
 assert.equal(s01.subtitle,'远景')
 assert.equal(s01.statusLabel,'1 秒')
 assert.equal(s01.badge,'关键镜')
 assert.equal(s01.empty,false)
 assert.equal(s01.lines[0].text,'雨夜灯塔光束扫过防波堤')
 assert.equal(itemById(story.items,'shot:S02').badge,undefined)
 assert.equal(itemById(story.items,'shot:S02').statusLabel,'2.5 秒')
 assert.ok(!story.items.some(item=>JSON.stringify(item).includes('旧分镜文本不应出现')))
 expectEdges(story.edges,['script->spoken','spoken->storyboard','storyboard->shot:S01','storyboard->shot:S02','storyboard->shot:S03'])
})

test('重复或非法镜号安全降级：suffix 与后端字母数字_.- 对齐，跳过后不产生非法节点',()=>{
 const document=shotsDoc([
  {id:'S01',action:'合法首镜',framing:'远景',durationMs:1000,source:'AI',transition:''},
  {id:'S01',action:'重复镜号',framing:'中景',durationMs:2000,source:'AI',transition:''},
  {id:'',action:'空镜号',framing:'近景',durationMs:3000,source:'AI',transition:''},
  {action:'无镜号',framing:'特写',durationMs:4000,source:'AI',transition:''},
  {id:'S 02',action:'含空格非法',framing:'全景',durationMs:500,source:'AI',transition:''},
  {id:'镜头-1.A_2',action:'Unicode 字母数字合法',framing:'全景',durationMs:500,source:'AI',transition:''},
  {id:'bad\u0001id',action:'控制字符',framing:'远景',durationMs:600,source:'AI',transition:''},
  {id:'x'.repeat(121),action:'超长',framing:'远景',durationMs:700,source:'AI',transition:''},
  null,'oops',5,
 ])
 const wb=workbench({
  needs:[need({id:'n1',shotId:'S01'}),need({id:'n2',shotId:'S 02'}),need({id:'n3',shotId:'镜头-1.A_2'})],
  batches:[batch({id:'b1',needId:'n1'}),batch({id:'b2',needId:'n2'}),batch({id:'b3',needId:'n3'})],
 })
 const result=buildCanvas(makeProject({n24:document,wb}),[])
 assertValidItems(result.items)
 assertNoOverlap(result.items)
 const shotIds=result.items.filter(item=>item.kind==='shot').map(item=>item.id)
 assert.deepEqual(shotIds,['shot:S01','shot:镜头-1.A_2'])
 assert.equal(itemById(result.items,'shot:S01').title,'S01')
 assert.equal(itemById(result.items,'shot:S01').refId,'S01')
 assert.equal(itemById(result.items,'shot:镜头-1.A_2').title,'镜头-1.A_2')
 assert.equal(itemById(result.items,'shot:镜头-1.A_2').refId,'镜头-1.A_2')
 const board=itemById(result.items,'storyboard')
 assert.equal(board.subtitle,'N24 · 2 镜 · 1.5 秒')
 assert.deepEqual(board.frames?.map(frame=>frame.label),['S01','镜头-1.A_2'])
 expectEdges(result.edges,[
  'script->spoken','spoken->storyboard','storyboard->shot:S01','storyboard->shot:镜头-1.A_2',
  'lottery->need:n1','lottery->need:n2','lottery->need:n3',
  'shot:S01->need:n1','shot:镜头-1.A_2->need:n3',
  'need:n1->batch:b1','need:n2->batch:b2','need:n3->batch:b3',
 ])
 const invalidOnly=buildCanvas(makeProject({n24:shotsDoc([{id:''},{id:'S 01'},{id:'\u0007bad'},'bad',null])}),[])
 assert.deepEqual(invalidOnly.items.map(item=>item.id),[...CANVAS_FIXED_IDS])
 assert.equal(itemById(invalidOnly.items,'storyboard').empty,true)
 assert.equal(itemById(invalidOnly.items,'storyboard').subtitle,'N24 · 未找到有效分镜')
 assert.ok(itemById(invalidOnly.items,'storyboard').hint)
 const broken=buildCanvas(makeProject({n24:json({title:'坏分镜',shots:'not-array'})}),[])
 assert.equal(broken.items.length,5)
 assert.equal(itemById(broken.items,'storyboard').lines.length,0)
 assert.equal(itemById(broken.items,'storyboard').empty,true)
})

test('按实际引用生成连线并补充固定主线与归属线，过滤重复或错误连接',()=>{
 const wb=workbench({
  needs:[need({id:'n1',shotId:'S01'}),need({id:'n2',shotId:'S03'}),need({id:'n3',shotId:'S99'}),need({id:'n4'})],
  batches:[
   batch({id:'b1',needId:'n1'}),
   batch({id:'b2',needId:'n1',sourceBatchId:'b1',references:[{candidateId:'c1',role:'GENERAL',fileRef:'',sha256:''}]}),
   batch({id:'b3',needId:'n2'}),
   batch({id:'b4',needId:'missing'}),
   batch({id:'b5',needId:'n1',sourceBatchId:'b5'}),
   batch({id:'b6',needId:'n2',sourceBatchId:'missing-source',references:[{candidateId:'c3',role:'GENERAL'},{candidateId:'c6',role:'GENERAL'},{candidateId:'nope',role:'GENERAL'}],guides:[{kind:'IMAGE',candidateId:'c1'}]}),
  ],
  candidates:[
   candidate({id:'c1',needId:'n1',batchId:'b1'}),
   candidate({id:'c2',needId:'n1',batchId:'b1'}),
   candidate({id:'c3',needId:'n2',batchId:'b3'}),
   candidate({id:'c6',needId:'n2',batchId:'b6'}),
   candidate({id:'c_orphan',needId:'n1',batchId:'missing-batch'}),
   candidate({id:'c1',needId:'n1',batchId:'b1',note:'重复记录应被忽略'}),
  ],
  characters:[
   character({id:'ch1',views:{front:'c2',side:'c1',fullBody:'c2',expression:'missing'}}),
   character({id:'ch2',views:{front:'c_video'}}),
   character({id:'ch1',name:'重复角色'}),
  ],
 })
 const project=makeProject({
  n24:shotsDoc([
   {id:'S01',action:'一',framing:'远景',durationMs:1000,source:'AI',transition:''},
   {id:'S02',action:'二',framing:'中景',durationMs:1000,source:'AI',transition:''},
   {id:'S03',action:'三',framing:'全景',durationMs:1000,source:'AI',transition:''},
  ]),
  wb,
 })
 const result=buildCanvas(project,[])
 assertValidItems(result.items)
 assertNoOverlap(result.items)
 assert.equal(result.items.filter(item=>item.id==='candidate:c1').length,1)
 assert.equal(result.items.filter(item=>item.id==='character:ch1').length,1)
 assert.equal(itemById(result.items,'character:ch1').title,'角色 ch1')
 assert.equal(itemById(result.items,'need:n1').badge,'分镜 S01')
 assert.equal(itemById(result.items,'need:n2').statusLabel,'N27 主体')
 assert.equal(itemById(result.items,'batch:b6').badge,'续抽')
 const edges=edgeKeys(result.edges)
 assert.equal(new Set(edges).size,edges.length,'连线不得重复')
 const ids=new Set(result.items.map(item=>item.id))
 for(const key of edges){
  const [source,target]=key.split('->')
  assert.notEqual(source,target,`自环：${key}`)
  assert.ok(ids.has(source)&&ids.has(target),`连线引用不存在卡片：${key}`)
 }
 expectEdges(result.edges,[
  'script->spoken','spoken->storyboard',
  'storyboard->shot:S01','storyboard->shot:S02','storyboard->shot:S03',
  'cast->character:ch1','cast->character:ch2',
  'lottery->need:n1','lottery->need:n2','lottery->need:n3','lottery->need:n4',
  'shot:S01->need:n1','shot:S03->need:n2',
  'need:n1->batch:b1','need:n1->batch:b2','need:n1->batch:b5','need:n2->batch:b3','need:n2->batch:b6',
  'batch:b1->batch:b2',
  'batch:b1->candidate:c1','batch:b1->candidate:c2','batch:b3->candidate:c3','batch:b6->candidate:c6',
  'candidate:c1->batch:b2','candidate:c3->batch:b6','candidate:c1->batch:b6',
  'candidate:c1->character:ch1','candidate:c2->character:ch1',
 ])
 assert.ok(!edges.some(key=>key.includes('c_orphan')||(key.startsWith('candidate:')&&key.endsWith('->character:ch2'))))
 const extra=buildCanvas(makeProject({
  wb:workbench({
   needs:[need({id:'n1'})],batches:[batch({id:'b1',needId:'n1'}),batch({id:'b2',needId:'n1',videoReferences:[{candidateId:'cv',fileRef:'',sha256:''}],guides:[{kind:'TAIL',candidateId:'ct'}]})],
   candidates:[candidate({id:'cv',batchId:'b1',mediaKind:'VIDEO',fileRef:'/api/v1/files/cv'}),candidate({id:'ct',batchId:'b1'})],
  }),
 }),[])
 expectEdges(extra.edges,['script->spoken','spoken->storyboard','lottery->need:n1','need:n1->batch:b1','need:n1->batch:b2','batch:b1->candidate:cv','batch:b1->candidate:ct','candidate:cv->batch:b2','candidate:ct->batch:b2'])
})

test('媒体只取本作品 /api/v1/files/ 安全原件，择优预览、失败降级、抽卡叠片最多三张',()=>{
 const assets=[
  asset('own1'),asset('own2'),asset('own3'),asset('own4'),
  asset('vid','p1','/api/v1/files/vid','video/mp4','雨夜片段.mp4'),
  asset('foreign','other'),
  asset('unsafe','p1','https://evil.example/x.png'),
  asset('studio','p1','/studio/harbor.svg','image/svg+xml','雨夜港湾.svg'),
  asset('mismatch','p1','/api/v1/files/mismatch','image/png'),
  asset('mismatch2','p1','/api/v1/files/mismatch2','image/png'),
  asset('refMismatch','p1','/api/v1/files/other-ref'),
  asset('longref','p1',`/api/v1/files/${'a'.repeat(65)}`),
 ]
 const wb=workbench({
  needs:[need({id:'n1',shotId:'S01',description:'雨夜灯塔主视觉'})],
  batches:[batch({id:'b1',needId:'n1',prompt:'雨夜灯塔，暖橙光束',modelSnapshot:{name:'测试模型甲'}}),batch({id:'b2',needId:'n1',modelSnapshot:{name:'测试模型乙'}})],
  candidates:[
   candidate({id:'c_kept',batchId:'b1',assetId:'own1',fileRef:'/api/v1/files/own1',status:'KEPT',createdAt:'2026-01-01T00:00:00.000Z'}),
   candidate({id:'c_active',batchId:'b1',assetId:'own2',fileRef:'/api/v1/files/own2',status:'PENDING',createdAt:'2026-01-02T00:00:00.000Z'}),
   candidate({id:'c_new',batchId:'b1',assetId:'own3',fileRef:'/api/v1/files/own3',status:'PENDING',createdAt:'2026-01-05T00:00:00.000Z',note:'最新候选'}),
   candidate({id:'c_video',batchId:'b2',assetId:'vid',fileRef:'/api/v1/files/vid',mediaKind:'VIDEO',durationMs:5000,status:'PENDING',createdAt:'2026-01-03T00:00:00.000Z'}),
   candidate({id:'c_rejected',batchId:'b1',assetId:'studio',fileRef:'/studio/harbor.svg',status:'REJECTED',createdAt:'2026-01-06T00:00:00.000Z'}),
   candidate({id:'c_foreign',batchId:'b1',assetId:'foreign',fileRef:'/api/v1/files/foreign',createdAt:'2026-01-06T00:00:00.000Z'}),
   candidate({id:'c_unsafe',batchId:'b1',assetId:'unsafe',fileRef:'https://evil.example/x.png',createdAt:'2026-01-06T00:00:00.000Z'}),
   candidate({id:'c_studio',batchId:'b1',assetId:'studio',fileRef:'/studio/harbor.svg',createdAt:'2026-01-06T00:00:00.000Z'}),
   candidate({id:'c_mismatch',batchId:'b1',assetId:'mismatch',fileRef:'/api/v1/files/mismatch',mediaKind:'VIDEO',createdAt:'2026-01-06T00:00:00.000Z'}),
   candidate({id:'c_refmismatch',batchId:'b1',assetId:'refMismatch',fileRef:'/api/v1/files/mismatch2',createdAt:'2026-01-06T00:00:00.000Z'}),
   candidate({id:'c_toolong',batchId:'b1',assetId:'longref',fileRef:`/api/v1/files/${'a'.repeat(65)}`,createdAt:'2026-01-06T00:00:00.000Z'}),
   candidate({id:'c_onlyrejected',batchId:'b2',assetId:'own4',fileRef:'/api/v1/files/own4',status:'REJECTED'}),
  ],
  placements:[{id:'pl1',needId:'n1',candidateId:'c_active',purpose:'TIMELINE',reason:'采用',active:true,createdAt:'2026-01-02T00:00:00.000Z'}],
  characters:[
   character({id:'ch_good',name:'林夏',description:'年轻守塔人',views:{front:'c_foreign',side:'c_rejected',fullBody:'c_kept',expression:'c_active'}}),
   character({id:'ch_none',name:'老周',views:{front:'c_mismatch'}}),
  ],
 })
 const project=makeProject({n24:shotsDoc([{id:'S01',action:'雨夜灯塔',framing:'远景',durationMs:4200,source:'AI',transition:''}]),wb})
 const result=buildCanvas(project,assets)
 assertValidItems(result.items)

 const s01=itemById(result.items,'shot:S01')
 assert.deepEqual(s01.media,[{kind:'image',src:'/api/v1/files/own2',alt:'own2.png',assetId:'own2',origin:'adopted',candidateId:'c_active'}])
 assert.equal(s01.mediaOrigin,'adopted')
 assert.equal(s01.mediaOriginLabel,'已采用')
 assert.equal(s01.empty,false)
 const storyboard=itemById(result.items,'storyboard')
 assert.deepEqual(storyboard.frames?.[0].media,{kind:'image',src:'/api/v1/files/own2',alt:'own2.png',assetId:'own2',origin:'adopted',candidateId:'c_active'})
 assert.equal(storyboard.frames?.[0].origin,'adopted')
 assert.equal(storyboard.frames?.[0].originLabel,'采用')
 assert.equal(storyboard.subtitle,'N24 · 1 镜 · 4.2 秒')
 const n1=itemById(result.items,'need:n1')
 assert.equal(n1.media?.[0].src,'/api/v1/files/own2')
 assert.equal(n1.badge,'分镜 S01')
 assert.equal(n1.statusLabel,'N27 主体')
 assert.equal(n1.subtitle,'2 个批次 · 12 个候选')
 const b1=itemById(result.items,'batch:b1')
 assert.equal(b1.title,'测试模型甲')
 assert.equal(b1.media?.[0].src,'/api/v1/files/own2')
 assert.equal(b1.statusLabel,'10 个候选')
 const b2=itemById(result.items,'batch:b2')
 assert.deepEqual(b2.media?.[0],{kind:'video',src:'/api/v1/files/vid',alt:'雨夜片段.mp4',durationMs:5000})
 assert.equal(b2.statusLabel,'2 个候选')

 const chGood=itemById(result.items,'character:ch_good')
 assert.deepEqual(chGood.media?.[0],{kind:'image',src:'/api/v1/files/own1',alt:'own1.png'})
 assert.equal(chGood.statusLabel,'4 视图')
 const chNone=itemById(result.items,'character:ch_none')
 assert.equal(chNone.media,undefined)
 assert.equal(chNone.empty,true)
 assert.equal(chNone.hint,'暂无可用角色图')

 const lottery=itemById(result.items,'lottery')
 assert.equal(lottery.media?.length,3)
 assert.deepEqual(lottery.media?.map(media=>media.src),['/api/v1/files/own2','/api/v1/files/own1','/api/v1/files/own3'])
 assert.equal(lottery.statusLabel,'保留 1')
 assert.equal(lottery.subtitle,'1 需求 · 2 批次 · 12 候选')

 const rejected=itemById(result.items,'candidate:c_rejected')
 assert.equal(rejected.statusLabel,'已淘汰')
 assert.equal(rejected.statusTone,'danger')
 assert.equal(rejected.media,undefined)
 assert.equal(rejected.hint,'原件暂无法预览')
 const video=itemById(result.items,'candidate:c_video')
 assert.equal(video.media?.[0].kind,'video')
 assert.equal(video.media?.[0].durationMs,5000)
 assert.equal(video.badge,'5 秒')
 for(const id of ['candidate:c_rejected','candidate:c_foreign','candidate:c_unsafe','candidate:c_studio','candidate:c_mismatch','candidate:c_refmismatch','candidate:c_toolong']){
  const item=itemById(result.items,id)
  assert.equal(item.media,undefined,`${id} 不应展示不安全、超长或跨作品媒体`)
  assert.equal(item.empty,true)
  assert.equal(item.hint,'原件暂无法预览')
 }
 assert.ok(edgeKeys(result.edges).includes('batch:b2->candidate:c_onlyrejected'))

 const keptFirst=buildCanvas(makeProject({
  n24:shotsDoc([{id:'S01',action:'一',framing:'远景',durationMs:1000,source:'AI',transition:''}]),
  wb:workbench({
   needs:[need({id:'n1',shotId:'S01'})],batches:[batch({id:'b1',needId:'n1'}),batch({id:'b2',needId:'n1'})],
   candidates:[
    candidate({id:'c_pending',batchId:'b1',assetId:'own2',fileRef:'/api/v1/files/own2',createdAt:'2026-01-09T00:00:00.000Z'}),
    candidate({id:'c_kept',batchId:'b1',assetId:'own1',fileRef:'/api/v1/files/own1',status:'KEPT',createdAt:'2026-01-01T00:00:00.000Z'}),
    candidate({id:'c_rejected',batchId:'b2',assetId:'own3',fileRef:'/api/v1/files/own3',status:'REJECTED'}),
   ],
  }),
 }),assets)
 assert.equal(itemById(keptFirst.items,'shot:S01').media?.[0].src,'/api/v1/files/own1')
 assert.equal(itemById(keptFirst.items,'need:n1').media?.[0].src,'/api/v1/files/own1')
 assert.equal(itemById(keptFirst.items,'batch:b2').media,undefined)
 assert.ok(itemById(keptFirst.items,'batch:b2').lines[0].text.includes('雨夜灯塔'))

 const rejectedOnly=buildCanvas(makeProject({
  n24:shotsDoc([{id:'S01',action:'一',framing:'远景',durationMs:1000,source:'AI',transition:''}]),
  wb:workbench({needs:[need({id:'n1',shotId:'S01'})],batches:[batch({id:'b1',needId:'n1'})],candidates:[candidate({id:'c1',batchId:'b1',assetId:'own1',fileRef:'/api/v1/files/own1',status:'REJECTED'})]}),
 }),assets)
 assert.equal(itemById(rejectedOnly.items,'shot:S01').media,undefined)
 assert.equal(itemById(rejectedOnly.items,'need:n1').media,undefined)
 assert.equal(itemById(rejectedOnly.items,'batch:b1').media,undefined)
 assert.equal(itemById(rejectedOnly.items,'candidate:c1').media?.[0].src,'/api/v1/files/own1')
})

test('分镜卡只连拍前三镜，媒体失效与非法素材时优雅回退',()=>{
 const assets=[asset('own1'),asset('own2')]
 const wb=workbench({
  needs:[need({id:'n1',shotId:'S01'}),need({id:'n2',shotId:'S02'}),need({id:'n3',shotId:'S04'})],
  batches:[batch({id:'b1',needId:'n1'}),batch({id:'b2',needId:'n2'}),batch({id:'b3',needId:'n3'})],
  candidates:[
   candidate({id:'c1',batchId:'b1',needId:'n1',assetId:'own1',fileRef:'/api/v1/files/own1'}),
   candidate({id:'c2',batchId:'b2',needId:'n2',assetId:'own2',fileRef:'/api/v1/files/own2'}),
   candidate({id:'c4',batchId:'b3',needId:'n3',assetId:'own1',fileRef:'/api/v1/files/own1'}),
  ],
 })
 const project=makeProject({
  n24:shotsDoc([
   {id:'S01',action:'一',framing:'远景',durationMs:1000,source:'AI',transition:''},
   {id:'S02',action:'二',framing:'中景',durationMs:1000,source:'AI',transition:''},
   {id:'S03',action:'三',framing:'近景',durationMs:1000,source:'AI',transition:''},
   {id:'S04',action:'四',framing:'特写',durationMs:1000,source:'AI',transition:''},
  ]),
  wb,
 })
 const result=buildCanvas(project,assets)
 const board=itemById(result.items,'storyboard')
 assert.equal(board.frames?.length,3)
 assert.deepEqual(board.frames?.map(frame=>frame.label),['S01','S02','S03'])
 assert.equal(board.frames?.[0].media?.src,'/api/v1/files/own1')
 assert.equal(board.frames?.[1].media?.src,'/api/v1/files/own2')
 assert.equal(board.frames?.[2].media,undefined)
 assert.equal(itemById(result.items,'shot:S03').media,undefined)
 assert.equal(itemById(result.items,'shot:S03').empty,false)
 assert.equal(itemById(result.items,'shot:S03').lines[0].text,'三')
 assert.equal(itemById(result.items,'shot:S04').media?.[0].src,'/api/v1/files/own1')
 const isolated=buildCanvas(project,[asset('own1','other')])
 assert.equal(itemById(isolated.items,'shot:S01').media,undefined)
 assert.equal(itemById(isolated.items,'lottery').media,undefined)
 assert.equal(itemById(isolated.items,'storyboard').subtitle,'N24 · 4 镜 · 4 秒')
})

test('安全媒体引用与节点 id 校验符合后端合同',()=>{
 for(const value of ['/api/v1/files/a','/api/v1/files/abc_DEF-123',`/api/v1/files/${'a'.repeat(64)}`]){
  assert.equal(isSafeMediaRef(value),true,`应允许安全媒体：${value}`)
 }
 for(const value of ['/studio/harbor.svg','/studio/a1-b.svg','/api/v1/files/../secret',`/api/v1/files/${'a'.repeat(65)}`,'/api/v1/files/a/b','//evil.example/a.png','https://evil.example/a.png','javascript:alert(1)','indexeddb:a','data:image/png;base64,xx','/api/v1/files/','',null,undefined,5]){
  assert.equal(isSafeMediaRef(value),false,`应拒绝媒体：${String(value)}`)
 }
 for(const value of ['script','cast','shot:S01','shot:镜头-1.A_2','need:a','batch:b-1','candidate:c_1.2',`candidate:${'x'.repeat(120)}`]){
  assert.equal(isValidCanvasNodeId(value),true,`应允许节点 id：${value}`)
 }
 for(const value of ['', 'shot:', ':S01', 'unknown:x', 'script:x', 'cast:x', 'lottery:1', 'shot', 'shot:S 01', 'shot:a~2', 'shot:a:b', 'shot:a/b', `shot:${'x'.repeat(121)}`, 'shot:a\u0000b', 'shot:a\nb', null, 12]){
  assert.equal(isValidCanvasNodeId(value),false,`应拒绝节点 id：${String(value)}`)
 }
 assert.equal(canvasNodeId('script',''),'script')
 assert.equal(canvasNodeId('cast',''),'cast')
 assert.equal(canvasNodeId('shot','S01'),'shot:S01')
 assert.equal(canvasNodeId('character','char_1'),'character:char_1')
 assert.equal(canvasNodeId('candidate',''),null)
 assert.equal(canvasNodeId('need','bad\u0007'),null)
 assert.equal(canvasNodeId('need','bad id'),null)
})

test('布局过滤与保存快照：忽略消失卡片、无效坐标、连线与分组',()=>{
 const current=['script','spoken','storyboard','cast','lottery','shot:S01','need:n1','batch:b1','candidate:c1','character:ch1']
 const raw:CanvasLayout={
  version:1,
  positions:[
   {id:'script',x:10,y:20},{id:'spoken',x:-5.5,y:30},{id:'storyboard',x:100001,y:0},{id:'cast',x:Number.NaN,y:0},
   {id:'lottery',x:100000,y:-100000},{id:'shot:S01',x:'10' as unknown as number,y:0},{id:'shot:S01',x:300,y:40},
   {id:'shot:S01',x:400,y:50},{id:'need:gone',x:1,y:2},null as unknown as {id:string;x:number;y:number},
   5 as unknown as {id:string;x:number;y:number},
  ],
  links:[
   {source:'script',target:'shot:S01'},{source:'script',target:'shot:S01'},{source:'script',target:'script'},
   {source:'script',target:'missing'},{source:'missing',target:'need:n1'},{source:'shot:S01',target:'need:gone'},
   {source:5 as unknown as string,target:'need:n1'},
  ],
  groups:[
   {id:'g_ok',name:'  第一幕  ',members:['script','shot:S01']},
   {id:'g_overlap',name:'重叠组',members:['shot:S01','need:n1']},
   {id:'bad id',name:'非法编号',members:['need:n1','batch:b1']},
   {id:'g_dup',name:'',members:['need:n1','batch:b1']},
   {id:'g_long',name:'长'.repeat(41),members:['need:n1','batch:b1']},
   {id:'g_single',name:'单人',members:['need:n1']},
   {id:'g_missing',name:'消失成员',members:['need:n1','need:gone']},
   {id:'g_localdup',name:'组内重复',members:['need:n1','need:n1']},
   {id:'g_ok',name:'重复编号',members:['need:n1','batch:b1']},
   {id:'g_second',name:'第二组',members:['batch:b1','candidate:c1','character:ch1']},
  ],
 }
 const layout=pruneCanvasLayout(raw,current)
 assert.deepEqual(Object.keys(layout).sort(),['groups','links','positions','version'])
 assert.equal(layout.version,1)
 assert.deepEqual(layout.positions,[{id:'script',x:10,y:20},{id:'spoken',x:-5.5,y:30},{id:'lottery',x:100000,y:-100000},{id:'shot:S01',x:300,y:40}])
 assert.deepEqual(layout.links,[{source:'script',target:'shot:S01'}])
 assert.deepEqual(layout.groups,[{id:'g_ok',name:'第一幕',members:['script','shot:S01']}])
 assert.deepEqual(pruneCanvasLayout({version:2,positions:[],links:[],groups:[]},current),emptyCanvasLayout())
 assert.deepEqual(pruneCanvasLayout(null,current),emptyCanvasLayout())
 assert.deepEqual(pruneCanvasLayout({version:1,positions:'x',links:'y',groups:'z'},current),emptyCanvasLayout())

 const result=buildCanvas(makeProject({n22:'正文'}),[])
 const snapshot=buildCanvasLayout(result.items,[{source:'script',target:'missing'},{source:'script',target:'spoken'}],[{id:'g1',name:'文本',members:['script','spoken']},{id:'g2',name:'不存在',members:['script','missing']}])
 assert.deepEqual(snapshot.positions,result.items.map(item=>({id:item.id,x:item.x,y:item.y})))
 assert.deepEqual(snapshot.links,[{source:'script',target:'spoken'}])
 assert.deepEqual(snapshot.groups,[{id:'g1',name:'文本',members:['script','spoken']}])
 const overlay={version:1 as const,positions:[{id:'script',x:999,y:888},{id:'spoken',x:5,y:6},{id:'need:gone',x:1,y:1}],links:[],groups:[]}
 const applied=overlayCanvasLayout(result.items,overlay)
 assert.equal(applied.length,result.items.length)
 assert.equal(itemById(applied,'script').x,999)
 assert.equal(itemById(applied,'spoken').y,6)
 assert.equal(itemById(applied,'storyboard').x,result.items.find(item=>item.id==='storyboard')!.x)
 assert.equal(result.items[0].x,40)
 assert.ok(!applied.some(item=>item.id==='need:gone'))
 const twoPositions=[{id:'shot:a',x:1,y:2},{id:'shot:b',x:300,y:2}]
 const capped=pruneCanvasLayout({version:1,positions:twoPositions,links:Array.from({length:4005},(_,index)=>({source:'shot:a',target:index%2?'shot:b':'shot:a'})),groups:[]},[...current,'shot:a','shot:b'])
 assert.deepEqual(capped.links,[{source:'shot:a',target:'shot:b'}])
})

test('默认编排：有素材时按关系横向分栏接近16:10，主线/归属线局部、无重叠、固定五卡居中',()=>{
 const assets=['harbor','apricot','aurora','sage','dunes','dawn'].map(name=>asset(`asset_${name}`,'p1',`/api/v1/files/asset_${name}`))
 const wb=workbench({
  needs:[
   need({id:'need_lighthouse',title:'雨夜灯塔主视觉',productionNodeId:'N27',shotId:'S01'}),
   need({id:'need_dawn',title:'晨雾归航',productionNodeId:'N29',shotId:'S03'}),
  ],
  batches:[
   batch({id:'batch_a',needId:'need_lighthouse'}),
   batch({id:'batch_b',needId:'need_lighthouse',sourceBatchId:'batch_a',modelSnapshot:{name:'模型乙'}}),
   batch({id:'batch_c',needId:'need_dawn'}),
  ],
  candidates:[
   candidate({id:'cand_harbor',needId:'need_lighthouse',batchId:'batch_a',assetId:'asset_harbor',fileRef:'/api/v1/files/asset_harbor',status:'KEPT'}),
   candidate({id:'cand_apricot',needId:'need_lighthouse',batchId:'batch_a',assetId:'asset_apricot',fileRef:'/api/v1/files/asset_apricot'}),
   candidate({id:'cand_aurora',needId:'need_lighthouse',batchId:'batch_a',assetId:'asset_aurora',fileRef:'/api/v1/files/asset_aurora'}),
   candidate({id:'cand_sage',needId:'need_lighthouse',batchId:'batch_b',assetId:'asset_sage',fileRef:'/api/v1/files/asset_sage'}),
   candidate({id:'cand_dunes',needId:'need_lighthouse',batchId:'batch_b',assetId:'asset_dunes',fileRef:'/api/v1/files/asset_dunes',status:'REJECTED'}),
   candidate({id:'cand_dawn',needId:'need_dawn',batchId:'batch_c',assetId:'asset_dawn',fileRef:'/api/v1/files/asset_dawn'}),
  ],
  characters:[
   character({id:'char_linxia',name:'林夏',views:{front:'cand_apricot',fullBody:'cand_harbor'}}),
   character({id:'char_laozhou',name:'老周',views:{front:'cand_aurora'}}),
  ],
 })
 const draftBoard=shotsDoc([
  {id:'S01',action:'雨夜灯塔',framing:'远景',durationMs:4200,source:'AI',transition:'',productionSpec:{keyShot:true}},
  {id:'S02',action:'交付钥匙',framing:'中景',durationMs:3600,source:'AI',transition:''},
  {id:'S03',action:'渔船归航',framing:'全景',durationMs:5000,source:'AI',transition:'',productionSpec:{keyShot:true}},
 ])
 const project=makeProject({n22:json({segments:[{id:'s1',text:'海雾漫过防波堤'}],sourceRefs:['原创'],estimatedDurationMs:65000}),n23:'旁白：海雾漫过礁石。\n林夏：今晚由我守塔。',n24:draftBoard,wb})
 const result=buildCanvas(project,assets)
 assert.equal(result.items.length,21)
 assertValidItems(result.items)
 assertNoOverlap(result.items)

 // 固定五卡同行首行，且相对整幅内容居中（左右留白相等）
 const fixed=result.items.slice(0,5)
 assert.deepEqual(fixed.map(item=>item.id),[...CANVAS_FIXED_IDS])
 for(let index=0;index<fixed.length;index++){
  assert.equal(fixed[index].y,40)
  if(index>0)assert.equal(fixed[index].x-fixed[index-1].x,CANVAS_CARD_WIDTH+24)
 }
 const box=bounds(result.items)
 const leftGap=fixed[0].x-box.minX
 const rightGap=box.maxX-(fixed[4].x+CANVAS_CARD_WIDTH)
 assert.ok(Math.abs(leftGap-rightGap)<=1,`固定卡应居中：左 ${leftGap} 右 ${rightGap}`)
 // 后续卡片都在固定卡下方，按镜头/人物/需求/批次/候选分栏，行数紧凑
 for(const item of result.items.slice(5))assert.ok(item.y>=fixed[0].y+CANVAS_CARD_HEIGHT+24,`${item.id} 应在固定卡下方`)
 const rows=new Set(result.items.map(item=>item.y))
 assert.ok(rows.size<=5,`行数应紧凑，当前 ${rows.size}`)
 const aspect=(box.width+80)/(box.height+80)
 assert.ok(aspect>=1.3&&aspect<=2.1,`包围盒应接近16:10，当前 ${aspect.toFixed(2)}`)
 const shots=result.items.filter(item=>item.kind==='shot')
 const characters=result.items.filter(item=>item.kind==='character')
 const secondRow=[...shots,...characters]
 assert.equal(new Set(secondRow.map(item=>item.y)).size,1,'镜头与人物卡应共排第二行')
 const secondRowByX=[...secondRow].sort((a,b)=>a.x-b.x)
 assert.deepEqual(secondRowByX.map(item=>item.id),['shot:S01','shot:S02','shot:S03','character:char_linxia','character:char_laozhou'],'第二行按镜头后人物从左至右排开')
 assert.deepEqual(secondRowByX.map(item=>item.x),fixed.map(item=>item.x),'第二行五张卡应与首行五张主卡 x 一一对齐（允许半列）')
 for(let index=1;index<secondRowByX.length;index++)assert.equal(secondRowByX[index].x-secondRowByX[index-1].x,CANVAS_CARD_WIDTH+24)
 const needRow=result.items.filter(item=>item.kind==='need')
 assert.equal(new Set(needRow.map(item=>item.y)).size,1,'需求卡应横向排在同一行')
 const batchRow=result.items.filter(item=>item.kind==='batch')
 assert.equal(new Set(batchRow.map(item=>item.y)).size,1,'批次卡应横向排在同一行')
 const candidateRow=result.items.filter(item=>item.kind==='candidate')
 assert.equal(new Set(candidateRow.map(item=>item.y)).size,1,'候选卡应横向排在同一行')
 assert.ok(Math.min(...candidateRow.map(item=>item.y))>Math.min(...batchRow.map(item=>item.y)),'候选行应在批次行之后')
 assert.ok(Math.min(...batchRow.map(item=>item.y))>Math.min(...needRow.map(item=>item.y)),'批次行应在需求行之后')
 // 需求与批次按精确 (columns-count)/2 居中（允许半列）：行中心与内容中心严格对齐
 const contentCenter=(box.minX+box.maxX)/2
 const rowCenter=(list:CanvasItem[])=>(Math.min(...list.map(item=>item.x))+Math.max(...list.map(item=>item.x))+CANVAS_CARD_WIDTH)/2
 assert.ok(Math.abs(rowCenter(needRow)-contentCenter)<=0.01,`需求行应精确居中：${rowCenter(needRow)} vs ${contentCenter}`)
 assert.ok(Math.abs(rowCenter(batchRow)-contentCenter)<=0.01,`批次行应精确居中：${rowCenter(batchRow)} vs ${contentCenter}`)
 // 主线与归属线局部可达：相邻、横向延伸而非长距离回绕
 const byId=new Map(result.items.map(item=>[item.id,item]))
 const backOf=(source:string,target:string)=>{
  const from=byId.get(source),to=byId.get(target)
  assert.ok(from&&to,`连线端点应存在：${source}->${target}`)
  return to.x-(from.x+CANVAS_CARD_WIDTH)
 }
 assert.ok(backOf('script','spoken')>=-260)
 assert.ok(backOf('spoken','storyboard')>=-260)
 assert.ok(backOf('storyboard','shot:S01')>=-1000)
 assert.ok(backOf('storyboard','shot:S02')>=-720)
 assert.ok(backOf('storyboard','shot:S03')>=-440)
 for(const characterId of ['character:char_linxia','character:char_laozhou'])assert.ok(backOf('cast',characterId)>=-440,`人物选型→${characterId} 不应长距离回绕`)
 assert.ok(backOf('lottery','need:need_lighthouse')>=-1000)
 assert.ok(backOf('lottery','need:need_dawn')>=-720)
 assert.ok(backOf('need:need_lighthouse','batch:batch_b')>=-300)
 assert.ok(backOf('need:need_dawn','batch:batch_c')>=-300)
 assert.ok(backOf('shot:S01','need:need_lighthouse')>=-300)
 assert.ok(backOf('shot:S03','need:need_dawn')>=-300)
 // 固定业务线一并存在
 for(const key of ['script->spoken','spoken->storyboard','storyboard->shot:S01','storyboard->shot:S02','storyboard->shot:S03','cast->character:char_linxia','cast->character:char_laozhou','lottery->need:need_lighthouse','lottery->need:need_dawn'])assert.ok(edgeKeys(result.edges).includes(key),`缺少 ${key}`)
 // 画布不依赖保存布局，不产生越界值
 for(const item of result.items)assert.ok(Math.abs(item.x)<=CANVAS_MAX_COORD&&Math.abs(item.y)<=CANVAS_MAX_COORD)
})

test('大规模数据：卡片总数不超过 2000、坐标不越界、连线无重复且无重叠',()=>{
 const candidates:VisualCandidate[]=[]
 for(let index=0;index<2005;index++)candidates.push(candidate({id:`c${String(index).padStart(4,'0')}`,batchId:'b1',needId:'n1',assetId:'a1',createdAt:`2026-01-01T00:00:${String(index%60).padStart(2,'0')}.000Z`}))
 const project=makeProject({
  wb:workbench({needs:[need({id:'n1'})],batches:[batch({id:'b1',needId:'n1'})],candidates}),
 })
 const started=performance.now()
 const result=buildCanvas(project,[asset('a1')])
 const firstElapsed=performance.now()-started
 assert.ok(firstElapsed<1200,`2000 卡首次排布耗时 ${firstElapsed.toFixed(1)}ms 过高，列数估算不应逐列仿真`)
 assert.equal(result.items.length,2000)
 assert.deepEqual(result.items.slice(0,5).map(item=>item.id),[...CANVAS_FIXED_IDS])
 assertValidItems(result.items)
 assertNoOverlap(result.items)
 const box=bounds(result.items)
 assert.ok(box.maxX<=CANVAS_MAX_COORD&&box.maxY<=CANVAS_MAX_COORD,`坐标越界：${box.maxX},${box.maxY}`)
 const candidateItems=result.items.filter(item=>item.kind==='candidate')
 assert.equal(candidateItems.length,2000-5-1-1)
 assert.equal(Math.min(...candidateItems.map(item=>item.x)),40,'超过整行的分栏应从第 0 列开始换行')
 const keys=edgeKeys(result.edges)
 assert.equal(new Set(keys).size,keys.length)
 assert.ok(result.edges.length<=4000)
 const ids=new Set(result.items.map(item=>item.id))
 for(const edge of result.edges)assert.ok(ids.has(edge.source)&&ids.has(edge.target))
 // 内存可观：2000 卡时整体仍接近 16:10 并保持有界
 const aspect=(box.width+80)/(box.height+80)
 assert.ok(aspect>=1.2&&aspect<=2.2,`大规模布局比例应接近16:10，当前 ${aspect.toFixed(2)}`)
 // 模拟草稿变化后的重建（同一大数据量），应保持快速且结果稳定无重叠
 for(let round=0;round<3;round++){
  const edited=makeProject({
   n22:`第 ${round} 次编辑：雨夜灯塔，海雾漫过防波堤。`,
   wb:workbench({needs:[need({id:'n1'})],batches:[batch({id:'b1',needId:'n1'})],candidates}),
  })
  const before=performance.now()
  const rebuilt=buildCanvas(edited,[asset('a1')])
  const elapsed=performance.now()-before
  assert.ok(elapsed<1200,`2000 卡第 ${round+1} 次重建耗时 ${elapsed.toFixed(1)}ms 过高`)
  assert.equal(rebuilt.items.length,2000)
  assertValidItems(rebuilt.items)
  const rebuiltBox=bounds(rebuilt.items)
  assert.ok(rebuiltBox.maxX<=CANVAS_MAX_COORD&&rebuiltBox.maxY<=CANVAS_MAX_COORD)
 }
})

test('镜头预览优先级：手动指定→已采用→已保留→候选→参考；同级图片优先再按新旧，首项即封面',()=>{
 const assets:Asset[]=[
  asset('a_manual','p1','/api/v1/files/a_manual','image/png','手动照片.png'),
  asset('a_adopt','p1','/api/v1/files/a_adopt','image/png','采用图片.png'),
  asset('a_adopt_vid','p1','/api/v1/files/a_adopt_vid','video/mp4','采用视频.mp4'),
  asset('a_keep','p1','/api/v1/files/a_keep','image/png','保留图片.png'),
  asset('a_keep_vid','p1','/api/v1/files/a_keep_vid','video/mp4','保留视频.mp4'),
  asset('a_new','p1','/api/v1/files/a_new','image/png','新候选.png'),
  asset('a_old','p1','/api/v1/files/a_old','image/png','旧候选.png'),
  asset('a_vid_new','p1','/api/v1/files/a_vid_new','video/mp4','新视频.mp4'),
  asset('a_vid_old','p1','/api/v1/files/a_vid_old','video/mp4','旧视频.mp4'),
  asset('a_ref','p1','/api/v1/files/a_ref','image/png','参考图.png'),
  asset('a_guide','p1','/api/v1/files/a_guide','image/png','引导图.png'),
  asset('a_rej','p1','/api/v1/files/a_rej','image/png','淘汰图.png'),
  asset('a_other','other','/api/v1/files/a_other','image/png','外作.png'),
 ]
 const guides=[
  {kind:'IMAGE',candidateId:'c_guide',frameIndex:0,fileRef:'',sha256:''},
  {kind:'TAIL',candidateId:'c_vid_old',frameIndex:0,clipFrames:5,fileRef:'',sha256:''},
  {kind:'IMAGE',candidateId:'c_vid_old',frameIndex:0,fileRef:'',sha256:''},
  {kind:'IMAGE',candidateId:'c_rejected',frameIndex:1,fileRef:'',sha256:''},
  {kind:'AUDIO',assetId:'a_manual',frameIndex:0,fileRef:'',sha256:''},
  {kind:'IMAGE',candidateId:'missing',frameIndex:0,fileRef:'',sha256:''},
 ]
 const wb=workbench({
  needs:[need({id:'n1',shotId:'S01',title:'需求一'}),need({id:'n2',shotId:'S02',title:'需求二'})],
  batches:[
   batch({
    id:'b1',needId:'n1',mediaKind:'IMAGE',
    references:[
     {candidateId:'c_ref',role:'GENERAL',fileRef:'',sha256:''},
     {candidateId:'c_ref',role:'GENERAL',fileRef:'',sha256:''},
     {candidateId:'c_keep_img',role:'FIRST_FRAME',fileRef:'',sha256:''},
     {candidateId:'c_rejected',role:'STYLE',fileRef:'',sha256:''},
     {candidateId:'missing',role:'GENERAL',fileRef:'',sha256:''},
    ],
    guides:guides as never,
   }),
   batch({id:'b2',needId:'n1',mediaKind:'VIDEO',references:[{candidateId:'c_ref',role:'STYLE',fileRef:'',sha256:''}]}),
   batch({id:'b3',needId:'n2',mediaKind:'IMAGE'}),
  ],
  candidates:[
   candidate({id:'c_adopt_img',batchId:'b1',needId:'n1',assetId:'a_adopt',fileRef:'/api/v1/files/a_adopt',createdAt:'2026-01-02T00:00:00.000Z'}),
   candidate({id:'c_adopt_vid',batchId:'b2',needId:'n1',mediaKind:'VIDEO',assetId:'a_adopt_vid',fileRef:'/api/v1/files/a_adopt_vid',durationMs:4200,createdAt:'2026-01-10T00:00:00.000Z'}),
   candidate({id:'c_keep_img',batchId:'b1',needId:'n1',assetId:'a_keep',fileRef:'/api/v1/files/a_keep',status:'KEPT',createdAt:'2026-01-01T00:00:00.000Z'}),
   candidate({id:'c_keep_vid',batchId:'b2',needId:'n1',mediaKind:'VIDEO',assetId:'a_keep_vid',fileRef:'/api/v1/files/a_keep_vid',durationMs:3000,status:'KEPT',createdAt:'2026-01-11T00:00:00.000Z'}),
   candidate({id:'c_new',batchId:'b1',needId:'n1',assetId:'a_new',fileRef:'/api/v1/files/a_new',createdAt:'2026-01-05T00:00:00.000Z'}),
   candidate({id:'c_old',batchId:'b1',needId:'n1',assetId:'a_old',fileRef:'/api/v1/files/a_old',createdAt:'2026-01-01T00:00:00.000Z'}),
   candidate({id:'c_vid_new',batchId:'b2',needId:'n1',mediaKind:'VIDEO',assetId:'a_vid_new',fileRef:'/api/v1/files/a_vid_new',durationMs:5100,createdAt:'2026-01-03T00:00:00.000Z'}),
   candidate({id:'c_vid_old',batchId:'b2',needId:'n1',mediaKind:'VIDEO',assetId:'a_vid_old',fileRef:'/api/v1/files/a_vid_old',durationMs:4000,createdAt:'2026-01-01T00:00:00.000Z'}),
   candidate({id:'c_rejected',batchId:'b1',needId:'n1',assetId:'a_rej',fileRef:'/api/v1/files/a_rej',status:'REJECTED'}),
   candidate({id:'c_ref',batchId:'b3',needId:'n2',assetId:'a_ref',fileRef:'/api/v1/files/a_ref',createdAt:'2026-02-01T00:00:00.000Z'}),
   candidate({id:'c_guide',batchId:'b3',needId:'n2',assetId:'a_guide',fileRef:'/api/v1/files/a_guide',createdAt:'2025-12-01T00:00:00.000Z'}),
  ],
  placements:[
   {id:'pl1',needId:'n1',candidateId:'c_adopt_img',purpose:'TIMELINE',reason:'采用',active:true,createdAt:''},
   {id:'pl2',needId:'n1',candidateId:'c_adopt_vid',purpose:'TIMELINE',reason:'采用',active:true,createdAt:''},
   // 采用记录的需求与候选不一致时不得提升为“已采用”
   {id:'pl_wrong',needId:'n2',candidateId:'c_new',purpose:'REFERENCE',reason:'错误归属',active:true,createdAt:''},
  ],
 })
 const shots=[
  {id:'S01',action:'雨夜灯塔光束扫过防波堤',framing:'远景',durationMs:4000,source:'AI',transition:'',previewAssetId:'a_manual'},
  {id:'S02',action:'老周交付黄铜钥匙',framing:'中景',durationMs:3000,source:'AI',transition:''},
  {id:'S03',action:'清晨渔船归航',framing:'全景',durationMs:5000,source:'AI',transition:''},
  {id:'S04',action:'',framing:'特写',durationMs:1200,source:'AI',transition:''},
 ] as unknown as StoryboardShot[]
 const project=makeProject({n24:shotsDoc(shots),wb})
 const snapshot=JSON.stringify(shots)
 const previews=buildShotPreviews(project,assets,shots)
 assert.equal(JSON.stringify(shots),snapshot,'buildShotPreviews 不得改写分镜草稿（含 previewAssetId）')
 assert.deepEqual([...previews.keys()],['S01','S02','S03','S04'])

 const s01=previews.get('S01')!
 assert.deepEqual(s01.map(item=>item.assetId),['a_manual','a_adopt','a_adopt_vid','a_keep','a_keep_vid','a_new','a_old','a_vid_new','a_vid_old','a_ref','a_guide'])
 assert.deepEqual(s01.map(item=>item.origin),['manual','adopted','adopted','kept','kept','candidate','candidate','candidate','candidate','reference','reference'])
 assert.deepEqual(s01[0],{kind:'image',src:'/api/v1/files/a_manual',alt:'手动照片.png',assetId:'a_manual',origin:'manual'})
 assert.ok(!('candidateId' in s01[0]))
 assert.deepEqual(s01[1],{kind:'image',src:'/api/v1/files/a_adopt',alt:'采用图片.png',assetId:'a_adopt',origin:'adopted',candidateId:'c_adopt_img'})
 assert.deepEqual(s01[2],{kind:'video',src:'/api/v1/files/a_adopt_vid',alt:'采用视频.mp4',durationMs:4200,assetId:'a_adopt_vid',origin:'adopted',candidateId:'c_adopt_vid'})
 assert.equal(s01[3].candidateId,'c_keep_img')
 assert.equal(s01[4].candidateId,'c_keep_vid')
 assert.equal(s01[4].durationMs,3000)
 assert.deepEqual(s01.slice(5,9).map(item=>[item.assetId,item.kind,item.candidateId]),[
  ['a_new','image','c_new'],['a_old','image','c_old'],['a_vid_new','video','c_vid_new'],['a_vid_old','video','c_vid_old'],
 ])
 assert.equal(s01[7].durationMs,5100)
 assert.equal(s01[8].durationMs,4000)
 assert.deepEqual(s01.slice(9).map(item=>[item.assetId,item.origin,item.kind,item.candidateId]),[
  ['a_ref','reference','image','c_ref'],['a_guide','reference','image','c_guide'],
 ])
 assert.ok(!s01.some(item=>item.assetId==='a_rej'||item.assetId==='a_other'))
 // S02 自己的候选（无手动指定），参考候选在 S01 仅作参考；S03 无图；S04 空
 assert.deepEqual(previews.get('S02')!.map(item=>[item.assetId,item.origin,item.kind]),[['a_ref','candidate','image'],['a_guide','candidate','image']])
 assert.deepEqual(previews.get('S03'),[])
 assert.deepEqual(previews.get('S04'),[])

 const result=buildCanvas(project,assets)
 const items=new Map(result.items.map(item=>[item.id,item]))
 const shot1=items.get('shot:S01')!
 assert.deepEqual(shot1.media,[s01[0]])
 assert.equal(shot1.mediaOrigin,'manual')
 assert.equal(shot1.mediaOriginLabel,'手动参考')
 assert.equal(shot1.hint,undefined)
 const board=items.get('storyboard')!
 assert.equal(board.frames?.length,3)
 assert.deepEqual(board.frames?.[0].media,s01[0])
 assert.equal(board.frames?.[0].origin,'manual')
 assert.equal(board.frames?.[0].originLabel,'手动')
 const s02Cover=previews.get('S02')![0]
 const shot2=items.get('shot:S02')!
 assert.deepEqual(shot2.media,[previews.get('S02')![0]])
 assert.equal(shot2.mediaOrigin,'candidate')
 assert.equal(shot2.mediaOriginLabel,'候选')
 assert.deepEqual(board.frames?.[1].media,s02Cover)
 assert.equal(board.frames?.[1].origin,'candidate')
 assert.equal(board.frames?.[1].originLabel,'候选')
 assert.deepEqual(board.frames?.[0].media,shot1.media?.[0],'分镜卡首张与镜头卡封面须同源')
 assert.deepEqual(board.frames?.[1].media,shot2.media?.[0],'分镜卡第二张与镜头卡封面须同源')
 assert.equal(board.frames?.[2].media,undefined)
 const shot3=items.get('shot:S03')!
 assert.equal(shot3.media,undefined)
 assert.equal(shot3.hint,'待配图')
 assert.equal(shot3.empty,false)
 assert.ok(shot3.lines[0].text.includes('渔船归航'))
 assert.equal(shot3.mediaOrigin,undefined)
 const shot4=items.get('shot:S04')!
 assert.equal(shot4.media,undefined)
 assert.equal(shot4.hint,'待配图')
 assert.equal(shot4.empty,true)
 assert.deepEqual(shot4.lines,[])

 // 仅指定审片参考照片，不改变默认布局坐标
 const withoutManual=makeProject({n24:shotsDoc(shots.map(shot=>{const {previewAssetId,...rest}=shot as unknown as Record<string,unknown>;return rest})),wb})
 const base=buildCanvas(withoutManual,assets)
 assert.deepEqual(result.items.map(item=>[item.id,item.x,item.y]),base.items.map(item=>[item.id,item.x,item.y]))
})

test('严格核实候选/批次/需求/资产关系并匹配快照镜号：冲突或错链不串图',()=>{
 const assets:Asset[]=[
  asset('a_match'),asset('a_old'),asset('a_conflict'),asset('a_ambig'),asset('a_match2'),asset('a_snap_only'),
  asset('a_s04'),asset('a_conflict2'),asset('a_ref_ok'),asset('a_video','p1','/api/v1/files/a_video','video/mp4','视频.mp4'),
  asset('a_rej'),asset('a_restricted'),asset('a_other','other'),
 ]
 const restricted:Asset={...asset('a_restricted'),rightsStatus:'RESTRICTED'}
 const finalAssets=assets.map(item=>item.id==='a_restricted'?restricted:item)
 const wb=workbench({
  needs:[
   need({id:'n1',shotId:'S01'}),need({id:'n_empty',shotId:''}),need({id:'n4',shotId:'S04'}),need({id:'n5',shotId:'S05'}),need({id:'n2',shotId:''}),
  ],
  batches:[
   batch({id:'b_snap_match',needId:'n1',mediaKind:'IMAGE',storyboardShotId:'S01'}),
   batch({
    id:'b_old',needId:'n1',mediaKind:'IMAGE',
    references:[
     {candidateId:'c_bad_need',role:'GENERAL',fileRef:'',sha256:''},
     {candidateId:'c_rej',role:'GENERAL',fileRef:'',sha256:''},
     {candidateId:'c_restricted',role:'GENERAL',fileRef:'',sha256:''},
     {candidateId:'c_vid_valid',role:'STYLE',fileRef:'',sha256:''},
     {candidateId:'c_ref_ok',role:'CHARACTER',fileRef:'',sha256:''},
    ],
    guides:[
     {kind:'IMAGE',candidateId:'c_ref_ok',frameIndex:0,fileRef:'',sha256:''},
     {kind:'IMAGE',candidateId:'c_bad_need',frameIndex:1,fileRef:'',sha256:''},
     {kind:'TAIL',candidateId:'c_vid_valid',frameIndex:0,clipFrames:22,fileRef:'',sha256:''},
     {kind:'IMAGE',candidateId:'missing',frameIndex:0,fileRef:'',sha256:''},
    ] as never,
   }),
   // 快照镜号与需求当前镜号冲突、快照字段互相冲突 => 不串用
   batch({id:'b_conflict',needId:'n1',mediaKind:'IMAGE',storyboardShotId:'S02'}),
   batch({id:'b_ambig',needId:'n1',mediaKind:'IMAGE',storyboardShotId:'S01',storyboardShot:{id:'S03'} as never}),
   batch({id:'b_snap_match2',needId:'n1',mediaKind:'IMAGE',storyboardShot:{id:'S01'} as never}),
   batch({id:'b_snap_only',needId:'n_empty',mediaKind:'IMAGE',storyboardShotId:'S02'}),
   batch({id:'b_old4',needId:'n4',mediaKind:'IMAGE'}),
   batch({id:'b_conflict2',needId:'n5',mediaKind:'IMAGE',storyboardShotId:'S04'}),
   batch({id:'b_ref',needId:'n2',mediaKind:'IMAGE'}),
   batch({id:'b_video',needId:'n1',mediaKind:'VIDEO'}),
  ],
  candidates:[
   candidate({id:'c_snap1',batchId:'b_snap_match',needId:'n1',assetId:'a_match',fileRef:'/api/v1/files/a_match'}),
   candidate({id:'c_old1',batchId:'b_old',needId:'n1',assetId:'a_old',fileRef:'/api/v1/files/a_old'}),
   candidate({id:'c_conf',batchId:'b_conflict',needId:'n1',assetId:'a_conflict',fileRef:'/api/v1/files/a_conflict'}),
   candidate({id:'c_ambig',batchId:'b_ambig',needId:'n1',assetId:'a_ambig',fileRef:'/api/v1/files/a_ambig'}),
   candidate({id:'c_snap2',batchId:'b_snap_match2',needId:'n1',assetId:'a_match2',fileRef:'/api/v1/files/a_match2'}),
   candidate({id:'c_snaponly',batchId:'b_snap_only',needId:'n_empty',assetId:'a_snap_only',fileRef:'/api/v1/files/a_snap_only'}),
   candidate({id:'c_s04',batchId:'b_old4',needId:'n4',assetId:'a_s04',fileRef:'/api/v1/files/a_s04'}),
   candidate({id:'c_conf2',batchId:'b_conflict2',needId:'n5',assetId:'a_conflict2',fileRef:'/api/v1/files/a_conflict2'}),
   candidate({id:'c_vid_valid',batchId:'b_video',needId:'n1',mediaKind:'VIDEO',assetId:'a_video',fileRef:'/api/v1/files/a_video',durationMs:2000}),
   candidate({id:'c_wrongkind',batchId:'b_video',needId:'n1',mediaKind:'IMAGE',assetId:'a_old',fileRef:'/api/v1/files/a_old'}),
   candidate({id:'c_bad_batch',batchId:'missing',needId:'n1',assetId:'a_old',fileRef:'/api/v1/files/a_old'}),
   candidate({id:'c_bad_need',batchId:'b_old',needId:'n_other',assetId:'a_old',fileRef:'/api/v1/files/a_old'}),
   candidate({id:'c_bad_type',batchId:'b_old',needId:'n1',mediaKind:'VIDEO',assetId:'a_old',fileRef:'/api/v1/files/a_old'}),
   candidate({id:'c_bad_asset',batchId:'b_old',needId:'n1',assetId:'a_other',fileRef:'/api/v1/files/a_other'}),
   candidate({id:'c_bad_ref',batchId:'b_old',needId:'n1',assetId:'a_old',fileRef:'/api/v1/files/a_match'}),
   candidate({id:'c_rej',batchId:'b_old',needId:'n1',assetId:'a_rej',fileRef:'/api/v1/files/a_rej',status:'REJECTED'}),
   candidate({id:'c_restricted',batchId:'b_old',needId:'n1',assetId:'a_restricted',fileRef:'/api/v1/files/a_restricted'}),
   candidate({id:'c_ref_ok',batchId:'b_ref',needId:'n2',assetId:'a_ref_ok',fileRef:'/api/v1/files/a_ref_ok'}),
  ],
 })
 const shots=[
  {id:'S01',action:'第一镜',framing:'远景',durationMs:1000,source:'AI',transition:''},
  {id:'S02',action:'第二镜',framing:'中景',durationMs:1000,source:'AI',transition:''},
  {id:'S03',action:'第三镜',framing:'近景',durationMs:1000,source:'AI',transition:''},
  {id:'S04',action:'第四镜',framing:'全景',durationMs:1000,source:'AI',transition:''},
  {id:'S05',action:'第五镜',framing:'特写',durationMs:1000,source:'AI',transition:''},
 ] as unknown as StoryboardShot[]
 const project=makeProject({n24:shotsDoc(shots),wb})
 const previews=buildShotPreviews(project,finalAssets,shots)
 assert.deepEqual(previews.get('S01')!.map(item=>[item.assetId,item.origin,item.kind]),[
  ['a_match','candidate','image'],
  ['a_old','candidate','image'],
  ['a_match2','candidate','image'],
  ['a_video','candidate','video'],
  ['a_ref_ok','reference','image'],
 ])
 assert.equal(previews.get('S01')![3].durationMs,2000)
 assert.equal(previews.get('S01')![3].candidateId,'c_vid_valid')
 assert.equal(previews.get('S01')![4].candidateId,'c_ref_ok')
 // 仅快照指定 S02 的批次（需求无镜号）；S01 的冲突批次不得串到 S02
 assert.deepEqual(previews.get('S02')!.map(item=>[item.assetId,item.origin,item.candidateId]),[['a_snap_only','candidate','c_snaponly']])
 assert.deepEqual(previews.get('S03'),[])
 // 旧批次无快照按需求归属 S04；冲突批次 b_conflict2 不串到 S04/S05
 assert.deepEqual(previews.get('S04')!.map(item=>[item.assetId,item.origin]),[['a_s04','candidate']])
 assert.deepEqual(previews.get('S05'),[])
 const result=buildCanvas(project,finalAssets)
 const board=result.items.find(item=>item.id==='storyboard')!
 const s01=result.items.find(item=>item.id==='shot:S01')!
 const s02=result.items.find(item=>item.id==='shot:S02')!
 assert.deepEqual(s01.media?.[0],previews.get('S01')![0])
 assert.deepEqual(s02.media?.[0],previews.get('S02')![0])
 assert.deepEqual(board.frames?.[0].media,s01.media?.[0])
 assert.deepEqual(board.frames?.[1].media,s02.media?.[0])
 assert.equal(board.frames?.[2].media,undefined)
})

test('手动照片可选项与指定校验：仅本作品安全图片，排除受限/仅淘汰/非图片/跨作品/非法引用',()=>{
 const assets:Asset[]=[
  asset('photo_plain','p1','/api/v1/files/photo_plain','image/png','空镜照片.png'),
  asset('photo_pending','p1','/api/v1/files/photo_pending','image/jpeg','候选照片.jpg'),
  asset('photo_shared','p1','/api/v1/files/photo_shared','image/webp','共用照片.webp'),
  asset('photo_rejected_only','p1','/api/v1/files/photo_rejected_only','image/png','淘汰照片.png'),
  asset('photo_video','p1','/api/v1/files/photo_video','video/mp4','视频.mp4'),
  asset('photo_doc','p1','/api/v1/files/photo_doc','application/pdf','文档.pdf'),
  {...asset('photo_restricted','p1','/api/v1/files/photo_restricted'),rightsStatus:'RESTRICTED'},
  {...asset('photo_approved','p1','/api/v1/files/photo_approved','image/png','已授权.png'),rightsStatus:'APPROVED',rightsNote:'本作品内审片'},
  asset('photo_unsafe','p1','/studio/harbor.svg','image/svg+xml','外链.svg'),
  asset('photo_unsafe2','p1','https://evil.example/x.png','image/png','外部.png'),
  asset('photo_long','p1',`/api/v1/files/${'a'.repeat(65)}`,'image/png','过长.png'),
  asset('photo_other','other','/api/v1/files/photo_other','image/png','外作.png'),
  {...asset('photo_root','p1','/api/v1/files/photo_root'),rightsStatus:'RESTRICTED'},
  {...asset('photo_child','p1','/api/v1/files/photo_child','image/png','受限子素材.png'),originAssetId:'photo_root'},
  asset('photo_plain','p1','/api/v1/files/photo_plain','image/png','空镜照片.png'),
 ]
 const wb=workbench({
  batches:[batch({id:'b1',needId:'n1'})],
  candidates:[
   candidate({id:'c_pending',batchId:'b1',needId:'n1',assetId:'photo_pending',fileRef:'/api/v1/files/photo_pending'}),
   candidate({id:'c_shared_rej',batchId:'b1',needId:'n1',assetId:'photo_shared',fileRef:'/api/v1/files/photo_shared',status:'REJECTED'}),
   candidate({id:'c_shared_ok',batchId:'b1',needId:'n1',assetId:'photo_shared',fileRef:'/api/v1/files/photo_shared'}),
   candidate({id:'c_rej',batchId:'b1',needId:'n1',assetId:'photo_rejected_only',fileRef:'/api/v1/files/photo_rejected_only',status:'REJECTED'}),
  ],
 })
 const project=makeProject({wb})
 const options=shotPhotoOptions(project,assets)
 assert.deepEqual(options.map(item=>item.assetId),['photo_plain','photo_pending','photo_shared','photo_approved'])
 assert.ok(options.every(item=>item.kind==='image'&&item.origin==='manual'&&!('candidateId' in item)))
 assert.deepEqual(options[0],{kind:'image',src:'/api/v1/files/photo_plain',alt:'空镜照片.png',assetId:'photo_plain',origin:'manual'})
 assert.equal(options[1].alt,'候选照片.jpg')
 assert.equal(options[2].alt,'共用照片.webp')
 assert.equal(options[3].alt,'已授权.png')
 assert.deepEqual(shotPhotoOptions(project,[]),[])
 assert.deepEqual(shotPhotoOptions({...project,id:'p2'} as Project,assets),[])

 // 无效的 previewAssetId（缺失/视频/淘汰/跨作品/受限/非安全）一律忽略
 const invalidAssets:Asset[]=[
  asset('pic_ok','p1','/api/v1/files/pic_ok','image/png','正常.png'),
  asset('vid','p1','/api/v1/files/vid','video/mp4','视频.mp4'),
  asset('rej_only','p1','/api/v1/files/rej_only','image/png','淘汰.png'),
  asset('other_pic','other','/api/v1/files/other_pic','image/png','外作.png'),
  {...asset('limited','p1','/api/v1/files/limited','image/png','受限.png'),rightsStatus:'RESTRICTED'},
 ]
 const invalidWb=workbench({
  batches:[batch({id:'bb',needId:'nn',mediaKind:'IMAGE'})],
  candidates:[candidate({id:'cr',batchId:'bb',needId:'nn',assetId:'rej_only',fileRef:'/api/v1/files/rej_only',status:'REJECTED'})],
 })
 const invalidShots=[
  {id:'S01',action:'一',framing:'远景',durationMs:1000,source:'AI',transition:'',previewAssetId:'missing'},
  {id:'S02',action:'二',framing:'远景',durationMs:1000,source:'AI',transition:'',previewAssetId:'vid'},
  {id:'S03',action:'三',framing:'远景',durationMs:1000,source:'AI',transition:'',previewAssetId:'rej_only'},
  {id:'S04',action:'四',framing:'远景',durationMs:1000,source:'AI',transition:'',previewAssetId:'other_pic'},
  {id:'S05',action:'五',framing:'远景',durationMs:1000,source:'AI',transition:'',previewAssetId:'limited'},
  {id:'S06',action:'六',framing:'远景',durationMs:1000,source:'AI',transition:'',previewAssetId:5 as never},
 ] as unknown as StoryboardShot[]
 const invalidProject=makeProject({n24:shotsDoc(invalidShots),wb:invalidWb})
 const map=buildShotPreviews(invalidProject,invalidAssets,invalidShots)
 for(const shot of invalidShots)assert.deepEqual(map.get(shot.id),[],`无效指定 ${shot.id} 不应产生预览`)
 // 合法手动指定指向普通照片（含无候选关联）时成为封面
 const goodShots=[{id:'S01',action:'有动作',framing:'远景',durationMs:1000,source:'AI',transition:'',previewAssetId:'pic_ok'}] as unknown as StoryboardShot[]
 const goodProject=makeProject({n24:shotsDoc(goodShots),wb:invalidWb})
 const goodMap=buildShotPreviews(goodProject,invalidAssets,goodShots)
 assert.deepEqual(goodMap.get('S01'),[{kind:'image',src:'/api/v1/files/pic_ok',alt:'正常.png',assetId:'pic_ok',origin:'manual'}])
 const built=buildCanvas(goodProject,invalidAssets)
 const cover=built.items.find(item=>item.id==='shot:S01')!
 assert.equal(cover.mediaOrigin,'manual')
 assert.equal(cover.mediaOriginLabel,'手动参考')
 assert.deepEqual(cover.media?.[0],goodMap.get('S01')![0])
})

test('镜头预览避免按镜头重扫素材：多镜头多候选保持线性',()=>{
 const assets:Asset[]=[]
 const candidates:VisualCandidate[]=[]
 for(let index=0;index<1200;index++){
  const id=`p${index}`
  assets.push(asset(id,'p1',`/api/v1/files/${id}`,'image/png',`照片${index}.png`))
  candidates.push(candidate({id:`c${index}`,batchId:'b1',needId:'n1',assetId:id,fileRef:`/api/v1/files/${id}`,createdAt:`2026-01-01T00:00:${String(index%60).padStart(2,'0')}.000Z`}))
 }
 const wb=workbench({needs:[need({id:'n1'})],batches:[batch({id:'b1',needId:'n1',storyboardShotId:'S001'})],candidates})
 const shots=Array.from({length:300},(_,index)=>({id:`S${String(index+1).padStart(3,'0')}`,action:'镜头动作',framing:'远景',durationMs:1000,source:'AI',transition:''})) as unknown as StoryboardShot[]
 const project=makeProject({n24:shotsDoc(shots),wb})
 const started=performance.now()
 const previews=buildShotPreviews(project,assets,shots)
 const elapsed=performance.now()-started
 assert.equal(previews.size,300)
 assert.equal(previews.get('S001')?.length,1200)
 assert.equal(previews.get('S002')?.length,0)
 assert.ok(elapsed<800,`300 镜×1200 候选应线性处理，当前 ${elapsed.toFixed(1)}ms`)
})

test('参考/引导快照与原件一致性：fileRef/sha256 冲突丢弃、空值兼容旧作、不直出快照地址',()=>{
 const sha=(ch:string)=>ch.repeat(64)
 const assets:Asset[]=[
  {...asset('a_ok','p1','/api/v1/files/a_ok','image/png','合格.png'),sha256:sha('a')},
  {...asset('a_nosha','p1','/api/v1/files/a_nosha','image/png','仅候选校验.png')},
  {...asset('a_asset_sha','p1','/api/v1/files/a_asset_sha','image/png','仅素材校验.png'),sha256:sha('1')},
  {...asset('a_bad_sha','p1','/api/v1/files/a_bad_sha','image/png','校验冲突.png'),sha256:sha('d')},
  {...asset('a_ref','p1','/api/v1/files/a_ref','image/png','参考匹配.png'),sha256:sha('b')},
  {...asset('a_ref_file','p1','/api/v1/files/a_ref_file','image/png','参考地址冲突.png'),sha256:sha('b')},
  {...asset('a_ref_sha','p1','/api/v1/files/a_ref_sha','image/png','参考哈希冲突.png'),sha256:sha('b')},
  {...asset('a_ref_legacy','p1','/api/v1/files/a_ref_legacy','image/png','旧参考空快照.png'),sha256:sha('5')},
  {...asset('a_ref_missing','p1','/api/v1/files/a_ref_missing','image/png','参考空哈希.png'),sha256:sha('6')},
  {...asset('a_ref_nofile','p1','/api/v1/files/a_ref_nofile','image/png','参考缺地址.png'),sha256:sha('7')},
  {...asset('a_ref_badcand','p1','/api/v1/files/a_ref_badcand','image/png','候选哈希冲突.png'),sha256:sha('2')},
  {...asset('a_ref_trim','p1','/api/v1/files/a_ref_trim','image/png','参考带空白.png'),sha256:sha('9')},
  {...asset('a_guide','p1','/api/v1/files/a_guide','image/png','引导匹配.png'),sha256:sha('c')},
  {...asset('a_guide_file','p1','/api/v1/files/a_guide_file','image/png','引导地址冲突.png'),sha256:sha('c')},
  {...asset('a_guide_sha','p1','/api/v1/files/a_guide_sha','image/png','引导哈希冲突.png'),sha256:sha('c')},
  {...asset('a_guide_legacy','p1','/api/v1/files/a_guide_legacy','image/png','旧引导空快照.png'),sha256:sha('8')},
 ]
 const wb=workbench({
  needs:[need({id:'n1',shotId:'S01'}),need({id:'n2',shotId:''})],
  batches:[
   batch({id:'b_own',needId:'n1',mediaKind:'IMAGE'}),
   batch({
    id:'b_refs',needId:'n1',mediaKind:'IMAGE',
    references:[
     {candidateId:'c_ref',role:'GENERAL',fileRef:'/api/v1/files/a_ref',sha256:sha('b')},
     {candidateId:'c_ref_file',role:'GENERAL',fileRef:'/api/v1/files/a_ref_file_other',sha256:sha('b')},
     {candidateId:'c_ref_sha',role:'STYLE',fileRef:'/api/v1/files/a_ref_sha',sha256:sha('f')},
     {candidateId:'c_ref_legacy',role:'GENERAL',fileRef:'',sha256:''},
     {candidateId:'c_ref_missing',role:'GENERAL',fileRef:'/api/v1/files/a_ref_missing',sha256:''},
     {candidateId:'c_ref_nofile',role:'CHARACTER',sha256:sha('7')},
     {candidateId:'c_ref_badcand',role:'GENERAL',fileRef:'/api/v1/files/a_ref_badcand',sha256:sha('3')},
     {candidateId:'c_ref_trim',role:'FIRST_FRAME',fileRef:`  /api/v1/files/a_ref_trim  `,sha256:`  ${sha('9')}  `},
     {candidateId:'c_ref_missing',role:'GENERAL',fileRef:'/api/v1/files/a_ref_missing',sha256:sha('6')},
    ] as never,
    guides:[
     {kind:'IMAGE',candidateId:'c_guide',frameIndex:0,fileRef:'/api/v1/files/a_guide',sha256:sha('c')},
     {kind:'IMAGE',candidateId:'c_guide_file',frameIndex:0,fileRef:'/api/v1/files/other',sha256:sha('c')},
     {kind:'IMAGE',candidateId:'c_guide_sha',frameIndex:0,fileRef:'/api/v1/files/a_guide_sha',sha256:sha('e')},
     {kind:'IMAGE',candidateId:'c_guide_legacy',frameIndex:0,fileRef:'',sha256:''},
     {kind:'TAIL',candidateId:'c_ref',frameIndex:0,clipFrames:5,fileRef:'/api/v1/files/a_ref',sha256:sha('b')},
    ] as never,
   }),
   batch({id:'b_src',needId:'n2',mediaKind:'IMAGE'}),
  ],
  candidates:[
   candidate({id:'c_ok',batchId:'b_own',needId:'n1',assetId:'a_ok',fileRef:'/api/v1/files/a_ok',sha256:sha('a')}),
   candidate({id:'c_bad_sha',batchId:'b_own',needId:'n1',assetId:'a_bad_sha',fileRef:'/api/v1/files/a_bad_sha',sha256:sha('e')}),
   candidate({id:'c_cand_sha_only',batchId:'b_own',needId:'n1',assetId:'a_nosha',fileRef:'/api/v1/files/a_nosha',sha256:sha('f')}),
   candidate({id:'c_asset_sha_only',batchId:'b_own',needId:'n1',assetId:'a_asset_sha',fileRef:'/api/v1/files/a_asset_sha',sha256:''}),
   candidate({id:'c_ref',batchId:'b_src',needId:'n2',assetId:'a_ref',fileRef:'/api/v1/files/a_ref',sha256:sha('b')}),
   candidate({id:'c_ref_file',batchId:'b_src',needId:'n2',assetId:'a_ref_file',fileRef:'/api/v1/files/a_ref_file',sha256:sha('b')}),
   candidate({id:'c_ref_sha',batchId:'b_src',needId:'n2',assetId:'a_ref_sha',fileRef:'/api/v1/files/a_ref_sha',sha256:sha('b')}),
   candidate({id:'c_ref_legacy',batchId:'b_src',needId:'n2',assetId:'a_ref_legacy',fileRef:'/api/v1/files/a_ref_legacy',sha256:sha('5')}),
   candidate({id:'c_ref_missing',batchId:'b_src',needId:'n2',assetId:'a_ref_missing',fileRef:'/api/v1/files/a_ref_missing',sha256:sha('6')}),
   candidate({id:'c_ref_nofile',batchId:'b_src',needId:'n2',assetId:'a_ref_nofile',fileRef:'/api/v1/files/a_ref_nofile',sha256:sha('7')}),
   candidate({id:'c_ref_badcand',batchId:'b_src',needId:'n2',assetId:'a_ref_badcand',fileRef:'/api/v1/files/a_ref_badcand',sha256:sha('3')}),
   candidate({id:'c_ref_trim',batchId:'b_src',needId:'n2',assetId:'a_ref_trim',fileRef:'/api/v1/files/a_ref_trim',sha256:sha('9')}),
   candidate({id:'c_guide',batchId:'b_src',needId:'n2',assetId:'a_guide',fileRef:'/api/v1/files/a_guide',sha256:sha('c')}),
   candidate({id:'c_guide_file',batchId:'b_src',needId:'n2',assetId:'a_guide_file',fileRef:'/api/v1/files/a_guide_file',sha256:sha('c')}),
   candidate({id:'c_guide_sha',batchId:'b_src',needId:'n2',assetId:'a_guide_sha',fileRef:'/api/v1/files/a_guide_sha',sha256:sha('c')}),
   candidate({id:'c_guide_legacy',batchId:'b_src',needId:'n2',assetId:'a_guide_legacy',fileRef:'/api/v1/files/a_guide_legacy',sha256:sha('8')}),
  ],
 })
 const shots=[{id:'S01',action:'灯塔扫过防波堤',framing:'远景',durationMs:3000,source:'AI',transition:''}] as unknown as StoryboardShot[]
 const project=makeProject({n24:shotsDoc(shots),wb})
 const previews=buildShotPreviews(project,assets,shots)
 assert.deepEqual(previews.get('S01')!.map(item=>item.assetId),[
  'a_ok','a_nosha','a_asset_sha',
  'a_ref','a_ref_legacy','a_ref_missing','a_ref_nofile','a_ref_trim','a_guide','a_guide_legacy',
 ])
 assert.deepEqual(previews.get('S01')!.map(item=>item.origin),[
  'candidate','candidate','candidate','reference','reference','reference','reference','reference','reference','reference',
 ])
 // 候选与素材 sha256 同时非空且不一致：不进入镜头自动预览（候选卡本身仍保留原语义）
 assert.ok(!previews.get('S01')!.some(item=>item.assetId==='a_bad_sha'))
 // 参考/引导快照的地址或哈希与原件冲突：逐条丢弃；空值/缺失兼容保留
 for(const rejected of ['a_ref_file','a_ref_sha','a_ref_badcand','a_guide_file','a_guide_sha']){
  assert.ok(!previews.get('S01')!.some(item=>item.assetId===rejected),`冲突快照不应展示：${rejected}`)
 }
 const trim=previews.get('S01')!.find(item=>item.assetId==='a_ref_trim')!
 assert.equal(trim.src,'/api/v1/files/a_ref_trim','预览地址必须取已验证原件而非快照原文')
 assert.equal(trim.origin,'reference')
 const result=buildCanvas(project,assets)
 const items=new Map(result.items.map(item=>[item.id,item]))
 const shot=items.get('shot:S01')!
 assert.equal(shot.media?.[0].assetId,'a_ok')
 const board=items.get('storyboard')!
 assert.deepEqual(board.frames?.[0].media,shot.media?.[0])
 const badCandidate=items.get('candidate:c_bad_sha')!
 assert.equal(badCandidate.media?.[0].src,'/api/v1/files/a_bad_sha','普通候选卡仍展示自身原件，不受镜头自动预览排除影响')
 assert.equal(badCandidate.statusLabel,'待选')
})

test('预演帧：46 镜按明确 animaticRef 与合法起止时间取中点帧，镜头卡与分镜卡前三格同源且不改布局',()=>{
 const durations=Array.from({length:46},(_,index)=>index<20?3631:3630)
 let cursor=0
 const shots=durations.map((duration,index)=>{
  const shot={id:`S${String(index+1).padStart(2,'0')}`,action:`镜头动作 ${index+1}`,framing:'中景',durationMs:duration,source:'AI',transition:'',sourceInMs:cursor,sourceOutMs:cursor+duration}
  cursor+=duration
  return shot
 }) as unknown as StoryboardShot[]
 assert.equal(cursor,167000)
 const assets:Asset[]=[
  asset('animatic_v4','p1','/api/v1/files/animatic_v4','video/mp4','预演第四版.mp4'),
  asset('animatic_v3','p1','/api/v1/files/animatic_v3','video/mp4','预演第三版.mp4'),
  asset('still','p1','/api/v1/files/still','image/png','静帧.png'),
 ]
 const doc={shots,assetNeeds:[],styleGuideRef:'',animaticRef:'/api/v1/files/animatic_v4',hardShotTest:'不适用'}
 const project=makeProject({n24:JSON.stringify(doc)})
 const before=JSON.stringify(project)
 const explicit=buildShotPreviews(project,assets,shots,doc.animaticRef)
 assert.equal(explicit.size,46)
 let expectedCursor=0
 for(let index=0;index<46;index++){
  const id=shots[index].id
  const list=explicit.get(id)!
  assert.equal(list.length,1,`${id} 应只有一帧预演回退`)
  const out=expectedCursor+durations[index]
  const frameMs=expectedCursor+Math.floor((out-expectedCursor)/2)
  assert.deepEqual(list[0],{kind:'video',src:'/api/v1/files/animatic_v4',alt:'预演第四版.mp4',assetId:'animatic_v4',origin:'animatic',frameMs})
  expectedCursor=out
 }
 // 不传第四参时不自动读 N24，避免编辑中的临时文档与已存草稿串用
 for(const list of buildShotPreviews(project,assets,shots).values())assert.deepEqual(list,[])
 const result=buildCanvas(project,assets)
 assert.equal(JSON.stringify(project),before,'buildCanvas/buildShotPreviews 不得修改草稿或预演引用')
 const items=new Map(result.items.map(item=>[item.id,item]))
 const first=items.get('shot:S01')!
 assert.deepEqual(first.media,explicit.get('S01'))
 assert.equal(first.mediaOrigin,'animatic')
 assert.equal(first.mediaOriginLabel,'预演帧')
 assert.equal(first.media?.[0].frameMs,1815)
 const last=items.get('shot:S46')!
 assert.deepEqual(last.media,explicit.get('S46'))
 assert.equal(last.media?.[0].frameMs,167000-3630+Math.floor(3630/2))
 const board=items.get('storyboard')!
 assert.deepEqual(board.frames?.map(frame=>frame.label),['S01','S02','S03'])
 for(let index=0;index<3;index++){
  assert.deepEqual(board.frames?.[index].media,items.get(`shot:S${String(index+1).padStart(2,'0')}`)!.media?.[0],`分镜第 ${index+1} 格须与镜头卡同源`)
  assert.equal(board.frames?.[index].origin,'animatic')
  assert.equal(board.frames?.[index].originLabel,'预演帧')
 }
 // 增加预演帧不改变任何卡片位置、数量与连线
 const {animaticRef:removed,...withoutDoc}=doc
 void removed
 const withoutAnimatic=makeProject({n24:JSON.stringify(withoutDoc)})
 const baseline=buildCanvas(withoutAnimatic,assets)
 assert.deepEqual(result.items.map(item=>[item.id,item.kind,item.x,item.y,item.title,item.subtitle]),baseline.items.map(item=>[item.id,item.kind,item.x,item.y,item.title,item.subtitle]))
 assert.deepEqual(result.edges,baseline.edges)
 const baseItems=new Map(baseline.items.map(item=>[item.id,item]))
 assert.equal(baseItems.get('shot:S01')!.media,undefined)
 assert.equal(baseItems.get('shot:S01')!.hint,'待配图')
})

test('预演帧优先级：手动/采用/保留/候选优先，预演先于通用图片参考且仅作缺图回退',()=>{
 const assets:Asset[]=[
  asset('a_manual','p1','/api/v1/files/a_manual','image/png','手动.png'),
  asset('a_adopt','p1','/api/v1/files/a_adopt','image/png','采用.png'),
  asset('a_keep','p1','/api/v1/files/a_keep','image/png','保留.png'),
  asset('a_cand','p1','/api/v1/files/a_cand','image/png','候选.png'),
  asset('a_ref','p1','/api/v1/files/a_ref','image/png','参考.png'),
  asset('anim','p1','/api/v1/files/anim','video/mp4','预演.mp4'),
 ]
 const wb=workbench({
  needs:[need({id:'n1',shotId:'S01'}),need({id:'n2',shotId:'S02'}),need({id:'n3',shotId:'S03'}),need({id:'n_ref',shotId:''})],
  batches:[
   batch({id:'b1',needId:'n1',mediaKind:'IMAGE',references:[{candidateId:'c_ref',role:'STYLE',fileRef:'',sha256:''}]}),
   batch({id:'b2',needId:'n2',mediaKind:'IMAGE',references:[{candidateId:'c_ref',role:'STYLE',fileRef:'',sha256:''}]}),
   batch({id:'b3',needId:'n3',mediaKind:'IMAGE',references:[{candidateId:'c_ref',role:'STYLE',fileRef:'',sha256:''}]}),
   batch({id:'b_src',needId:'n_ref',mediaKind:'IMAGE'}),
  ],
  candidates:[
   candidate({id:'c_adopt',batchId:'b1',needId:'n1',assetId:'a_adopt',fileRef:'/api/v1/files/a_adopt'}),
   candidate({id:'c_keep',batchId:'b1',needId:'n1',assetId:'a_keep',fileRef:'/api/v1/files/a_keep',status:'KEPT'}),
   candidate({id:'c_cand',batchId:'b1',needId:'n1',assetId:'a_cand',fileRef:'/api/v1/files/a_cand'}),
   candidate({id:'c_ref',batchId:'b_src',needId:'n_ref',assetId:'a_ref',fileRef:'/api/v1/files/a_ref'}),
  ],
  placements:[{id:'pl',needId:'n1',candidateId:'c_adopt',purpose:'TIMELINE',reason:'采用',active:true,createdAt:''}],
 })
 const shots=[
  {id:'S01',action:'有手动与候选',framing:'远景',durationMs:2000,source:'AI',transition:'',previewAssetId:'a_manual',sourceInMs:100,sourceOutMs:301},
  {id:'S02',action:'仅参考图与预演',framing:'远景',durationMs:2000,source:'AI',transition:'',sourceInMs:0,sourceOutMs:100},
  {id:'S03',action:'参考图但预演时间非法',framing:'远景',durationMs:2000,source:'AI',transition:'',sourceInMs:100,sourceOutMs:100},
  {id:'S04',action:'仅预演且合法时间',framing:'远景',durationMs:2000,source:'AI',transition:'',sourceInMs:2000,sourceOutMs:2401},
  {id:'S05',action:'无图无合法时间',framing:'远景',durationMs:2000,source:'AI',transition:'',sourceInMs:5000},
 ] as unknown as StoryboardShot[]
 const project=makeProject({n24:JSON.stringify({shots,animaticRef:'/api/v1/files/anim'}),wb})
 const previews=buildShotPreviews(project,assets,shots,'/api/v1/files/anim')
 assert.deepEqual(previews.get('S01')!.map(item=>[item.assetId,item.origin,item.frameMs]),[
  ['a_manual','manual',undefined],
  ['a_adopt','adopted',undefined],
  ['a_keep','kept',undefined],
  ['a_cand','candidate',undefined],
  ['anim','animatic',200],
  ['a_ref','reference',undefined],
 ])
 assert.ok(!('frameMs' in previews.get('S01')![0]))
 // 仅有参考图时预演帧排在参考之前成为封面；时间非法则不出现预演
 assert.deepEqual(previews.get('S02')!.map(item=>[item.assetId,item.origin,item.frameMs]),[
  ['anim','animatic',50],['a_ref','reference',undefined],
 ])
 assert.deepEqual(previews.get('S03')!.map(item=>[item.assetId,item.origin]),[['a_ref','reference']])
 // 无有效候选/参考时预演作为唯一缺图回退
 assert.deepEqual(previews.get('S04')!.map(item=>[item.assetId,item.origin,item.frameMs]),[['anim','animatic',2200]])
 assert.deepEqual(previews.get('S05'),[])
 const result=buildCanvas(project,assets)
 const items=new Map(result.items.map(item=>[item.id,item]))
 assert.equal(items.get('shot:S01')!.media?.[0].assetId,'a_manual')
 assert.equal(items.get('shot:S02')!.media?.[0].origin,'animatic')
 assert.equal(items.get('shot:S02')!.mediaOriginLabel,'预演帧')
 assert.equal(items.get('shot:S03')!.media?.[0].assetId,'a_ref')
 assert.equal(items.get('shot:S04')!.media?.[0].origin,'animatic')
 assert.equal(items.get('shot:S04')!.media?.[0].frameMs,2200)
 assert.equal(items.get('shot:S05')!.media,undefined)
 assert.equal(items.get('shot:S05')!.hint,'待配图')
 // 分镜前三格：S01 仍用第一优先级手动图，S02 用预演帧，S03 用参考图
 const board=items.get('storyboard')!
 assert.equal(board.frames?.[0].media?.assetId,'a_manual')
 assert.equal(board.frames?.[1].media?.origin,'animatic')
 assert.equal(board.frames?.[1].media?.frameMs,50)
 assert.equal(board.frames?.[1].originLabel,'预演帧')
 assert.equal(board.frames?.[2].media?.assetId,'a_ref')
})

test('预演引用与时间校验：错项目/歧义/受限/非视频/无效引用不匹配，坏时间镜头不取帧且不猜素材',()=>{
 const assets:Asset[]=[
  asset('anim_video','p1','/api/v1/files/anim_video','video/mp4','预演.mp4'),
  asset('anim_image','p1','/api/v1/files/anim_image','image/png','图片.png'),
  {...asset('anim_restricted','p1','/api/v1/files/anim_restricted','video/mp4','受限.mp4'),rightsStatus:'RESTRICTED'},
  {...asset('anim_root','p1','/api/v1/files/anim_root','video/mp4','受限根.mp4'),rightsStatus:'RESTRICTED'},
  {...asset('anim_child','p1','/api/v1/files/anim_child','video/mp4','受限子.mp4'),originAssetId:'anim_root'},
  asset('anim_other','other','/api/v1/files/anim_other','video/mp4','外作.mp4'),
  asset('anim_dup_a','p1','/api/v1/files/anim_dup','video/mp4','重复甲.mp4'),
  asset('anim_dup_b','p1','/api/v1/files/anim_dup','video/mp4','重复乙.mp4'),
  asset('anim_latest','p1','/api/v1/files/anim_latest','video/mp4','animatic-final-newest.mp4'),
 ]
 const project=makeProject()
 const shot=[{id:'S01',action:'动作',framing:'远景',durationMs:2000,source:'AI',transition:'',sourceInMs:0,sourceOutMs:2000}] as unknown as StoryboardShot[]
 const frameOf=(animaticRef:unknown)=>{
  const previews=buildShotPreviews(project,assets,shot,animaticRef)
  return previews.get('S01')!
 }
 assert.deepEqual(frameOf('/api/v1/files/anim_video').map(item=>[item.assetId,item.origin,item.kind,item.frameMs]),[['anim_video','animatic','video',1000]])
 for(const invalid of [undefined,null,'','   ',42,{},['/api/v1/files/anim_video'],'/api/v1/files/anim_image','/api/v1/files/anim_restricted','/api/v1/files/anim_child','/api/v1/files/anim_other','/api/v1/files/anim_dup','/api/v1/files/missing','https://evil.example/anim.mp4','/studio/anim.svg','anim_video','/api/v1/files/anim_video/extra',`/api/v1/files/${'a'.repeat(65)}`]){
  assert.deepEqual(frameOf(invalid),[],`无效/不可用预演引用不应匹配：${String(invalid)}`)
 }
 // animaticRef 只按显式 fileRef 匹配，绝不按文件名/最新素材猜测
 const previewsGuess=buildShotPreviews(project,[...assets,asset('anim_named','p1','/api/v1/files/anim_named','video/mp4','animatic.mp4')],shot,'/api/v1/files/missing')
 assert.deepEqual(previewsGuess.get('S01'),[])

 // 时间合法性：仅非负整数起止且终点更大；中点向下取整
 const timeShots=[
  {id:'T01',durationMs:1000,sourceInMs:0,sourceOutMs:1},
  {id:'T02',durationMs:1000,sourceInMs:10,sourceOutMs:21},
  {id:'T03',durationMs:1000,sourceInMs:10,sourceOutMs:22},
  {id:'T04',durationMs:1000,sourceInMs:0,sourceOutMs:Number.MAX_SAFE_INTEGER},
  {id:'T05',durationMs:1000,sourceInMs:-1,sourceOutMs:100},
  {id:'T06',durationMs:1000,sourceInMs:100,sourceOutMs:100},
  {id:'T07',durationMs:1000,sourceInMs:200,sourceOutMs:100},
  {id:'T08',durationMs:1000,sourceInMs:0.5,sourceOutMs:10},
  {id:'T09',durationMs:1000,sourceInMs:0,sourceOutMs:10.5},
  {id:'T10',durationMs:1000,sourceInMs:'0',sourceOutMs:'100'},
  {id:'T11',durationMs:1000,sourceInMs:Number.NaN,sourceOutMs:100},
  {id:'T12',durationMs:1000,sourceInMs:0,sourceOutMs:Number.POSITIVE_INFINITY},
  {id:'T13',durationMs:1000,sourceInMs:0,sourceOutMs:Number.MAX_SAFE_INTEGER+1},
  {id:'T14',durationMs:1000,sourceOutMs:100},
  {id:'T15',durationMs:1000,sourceInMs:0},
  {id:'T16',durationMs:1000,sourceInMs:null,sourceOutMs:100},
  {id:'T17',durationMs:1000,sourceInMs:0,sourceOutMs:null},
 ] as unknown as StoryboardShot[]
 const timePreviews=buildShotPreviews(project,assets,timeShots,'/api/v1/files/anim_video')
 const expectedFrames:Record<string,number|undefined>={
  T01:0,T02:15,T03:16,T04:(Number.MAX_SAFE_INTEGER-1)/2,
  T05:undefined,T06:undefined,T07:undefined,T08:undefined,T09:undefined,T10:undefined,
  T11:undefined,T12:undefined,T13:undefined,T14:undefined,T15:undefined,T16:undefined,T17:undefined,
 }
 for(const [id,frameMs] of Object.entries(expectedFrames)){
  const list=timePreviews.get(id)!
  if(frameMs===undefined)assert.deepEqual(list,[],`${id} 时间非法不应取预演帧`)
  else{
   assert.equal(list.length,1,`${id} 应取帧`)
   assert.equal(list[0].frameMs,frameMs,`${id} 中点帧应为 ${frameMs}`)
   assert.equal(list[0].origin,'animatic')
  }
 }
})

test('剧本同步角色：待选型状态、台词与镜头数、去重真实业务边，旧角色与手工资料保持兼容',()=>{
 const assets=[asset('own1')]
 const wb=workbench({
  needs:[
   need({id:'need_cast_linxia',title:'人物选型 · 林夏',description:'',productionNodeId:'N27',motionIntent:'STILL'}),
   need({id:'n1',title:'雨夜灯塔',productionNodeId:'N27',shotId:'S01'}),
  ],
  candidates:[candidate({id:'c1',batchId:'b1',needId:'n1',assetId:'own1',fileRef:'/api/v1/files/own1'})],
  characters:[
   character({id:'char_linxia',name:'林夏',description:'',views:{},scriptRole:{name:'林夏',shotIds:['S02','S01','S02','bad id',5 as unknown as string,''],lineCount:3,needId:'need_cast_linxia'}}),
   character({id:'char_laozhou',name:'老周',description:'老守塔人',views:{},scriptRole:{name:'老周',shotIds:[],lineCount:0,needId:'missing_need'}}),
   character({id:'char_manual',name:'船夫',description:'旧角色描述',views:{front:'c_missing'},scriptRole:{name:'',shotIds:'S01',lineCount:'3'} as never}),
   character({id:'char_wan',name:'阿九',description:'',views:{},scriptRole:{name:'阿九',shotIds:['S03','S99'],lineCount:2,needId:'bad need'}}),
  ],
 })
 const shots=shotsDoc([
  {id:'S01',action:'一',framing:'远景',durationMs:1000,source:'AI',transition:''},
  {id:'S02',action:'二',framing:'中景',durationMs:1000,source:'AI',transition:''},
  {id:'S03',action:'三',framing:'全景',durationMs:1000,source:'AI',transition:''},
 ])
 const project=makeProject({n24:shots,wb})
 const before=JSON.stringify(project)
 const result=buildCanvas(project,assets)
 assert.equal(JSON.stringify(project),before,'读取剧本角色与生成边不得改写作品')
 assertValidItems(result.items)
 assertNoOverlap(result.items)

 const linxia=itemById(result.items,'character:char_linxia')
 assert.equal(linxia.title,'林夏')
 assert.equal(linxia.statusLabel,'待选型')
 assert.equal(linxia.statusTone,'amber')
 assert.equal(linxia.badge,'3 句台词 · 2 个镜头')
 assert.equal(linxia.subtitle,'3 句台词 · 2 个镜头')
 assert.equal(linxia.media,undefined)
 assert.equal(linxia.mediaOrigin,undefined)
 assert.equal(linxia.mediaOriginLabel,undefined)
 assert.equal(linxia.empty,true)
 assert.equal(linxia.hint,'待选型：打开人物档案选择视图')

 const laozhou=itemById(result.items,'character:char_laozhou')
 assert.equal(laozhou.statusLabel,'待选型')
 assert.equal(laozhou.subtitle,'老守塔人')
 assert.equal(laozhou.badge,'0 句台词 · 0 个镜头')
 assert.equal(laozhou.empty,true)
 assert.equal(laozhou.hint,'待选型：打开人物档案选择视图')

 const manual=itemById(result.items,'character:char_manual')
 assert.equal(manual.statusLabel,'1 视图')
 assert.equal(manual.statusTone,'blue')
 assert.equal(manual.subtitle,'旧角色描述')
 assert.equal(manual.badge,undefined)
 assert.equal(manual.media,undefined)
 assert.equal(manual.empty,true)
 assert.equal(manual.hint,'暂无可用角色图')

 const wan=itemById(result.items,'character:char_wan')
 assert.equal(wan.statusLabel,'待选型')
 assert.equal(wan.badge,'2 句台词 · 2 个镜头')
 assert.equal(wan.empty,true)

 const keys=edgeKeys(result.edges)
 assert.equal(new Set(keys).size,keys.length,'连线不得重复')
 const ids=new Set(result.items.map(item=>item.id))
 for(const edge of result.edges){
  assert.ok(ids.has(edge.source)&&ids.has(edge.target),`连线引用不存在卡片：${edge.source}->${edge.target}`)
  assert.notEqual(edge.source,edge.target)
 }
 expectEdges(result.edges,[
  'script->spoken','spoken->storyboard',
  'storyboard->shot:S01','storyboard->shot:S02','storyboard->shot:S03',
  'cast->character:char_linxia','cast->character:char_laozhou','cast->character:char_manual','cast->character:char_wan',
  'lottery->need:need_cast_linxia','lottery->need:n1',
  'shot:S01->need:n1',
  'character:char_linxia->shot:S02','character:char_linxia->shot:S01','character:char_linxia->need:need_cast_linxia',
  'character:char_wan->shot:S03',
 ])
 assert.ok(!keys.includes('character:char_linxia->shot:S99'))
 assert.ok(!keys.some(key=>key.includes('missing_need')||key.includes('bad need')))
})

test('无人物视图安全复用关联镜头预览：真实视图优先、图片与预演帧复用、跳过普通视频、无图占位且不重复取视频',()=>{
 const restricted={...asset('a_restricted','p1','/api/v1/files/a_restricted','image/png','受限画面.png'),rightsStatus:'RESTRICTED' as const}
 const assets:Asset[]=[
  asset('a1','p1','/api/v1/files/a1','image/png','手动分镜一.png'),
  asset('a3','p1','/api/v1/files/a3','image/png','手动分镜三.png'),
  asset('img_real','p1','/api/v1/files/img_real','image/png','林夏剧照.png'),
  asset('animatic','p1','/api/v1/files/animatic','video/mp4','预演.mp4'),
  asset('video5','p1','/api/v1/files/video5','video/mp4','镜头视频.mp4'),
  restricted,
 ]
 const wb=workbench({
  needs:[
   need({id:'need_cast_img',title:'人物选型 · 林夏',description:'',productionNodeId:'N27',motionIntent:'STILL'}),
   need({id:'n5',title:'镜头五视频',productionNodeId:'N27',shotId:'S05',motionIntent:'ACTION'}),
  ],
  batches:[batch({id:'b5',needId:'n5',mediaKind:'VIDEO',prompt:'镜头五动态'})],
  candidates:[
   candidate({id:'c_img',batchId:'b_img',needId:'n_img',assetId:'img_real',fileRef:'/api/v1/files/img_real'}),
   candidate({id:'cv5',batchId:'b5',needId:'n5',assetId:'video5',fileRef:'/api/v1/files/video5',mediaKind:'VIDEO',durationMs:2000}),
  ],
  characters:[
   character({id:'char_real',name:'林夏',description:'已有真实角色视图',views:{front:'c_img'},scriptRole:{name:'林夏',shotIds:['S01'],lineCount:2,needId:'need_cast_img'}}),
   character({id:'char_img',name:'阿夏',description:'',views:{},scriptRole:{name:'林夏',shotIds:['S02','S01','S03'],lineCount:3}}),
   character({id:'char_anim',name:'守塔人',description:'',views:{},scriptRole:{name:'守塔人',shotIds:['S04'],lineCount:1}}),
   character({id:'char_video',name:'提灯人',description:'',views:{},scriptRole:{name:'提灯人',shotIds:['S05','S01'],lineCount:1}}),
   character({id:'char_video_only',name:'远景人',description:'',views:{},scriptRole:{name:'远景人',shotIds:['S05'],lineCount:0}}),
   character({id:'char_safe',name:'受限角色',description:'',views:{},scriptRole:{name:'受限角色',shotIds:['S06'],lineCount:0}}),
  ],
 })
 const shots=[
  {id:'S01',action:'一',framing:'远景',durationMs:1000,source:'AI',transition:'',previewAssetId:'a1'},
  {id:'S02',action:'二',framing:'中景',durationMs:1000,source:'AI',transition:''},
  {id:'S03',action:'三',framing:'全景',durationMs:1000,source:'AI',transition:'',previewAssetId:'a3'},
  {id:'S04',action:'四',framing:'特写',durationMs:1000,source:'AI',transition:'',sourceInMs:1000,sourceOutMs:3001},
  {id:'S05',action:'五',framing:'远景',durationMs:1000,source:'AI',transition:''},
  {id:'S06',action:'六',framing:'近景',durationMs:1000,source:'AI',transition:'',previewAssetId:'a_restricted'},
 ]
 const project=makeProject({n24:JSON.stringify({shots,animaticRef:'/api/v1/files/animatic'}),wb})
 const before=JSON.stringify(project)
 const result=buildCanvas(project,assets)
 assert.equal(JSON.stringify(project),before,'生成关联镜头预览不得改写 N24 草稿或预演引用')
 assertValidItems(result.items)
 assertNoOverlap(result.items)

 const shot1=itemById(result.items,'shot:S01')
 const s01Preview:ShotPreview={kind:'image',src:'/api/v1/files/a1',alt:'手动分镜一.png',assetId:'a1',origin:'manual'}
 assert.deepEqual(shot1.media?.[0],s01Preview)
 const shot4=itemById(result.items,'shot:S04')
 const animaticPreview:ShotPreview={kind:'video',src:'/api/v1/files/animatic',alt:'预演.mp4',assetId:'animatic',origin:'animatic',frameMs:2000}
 assert.deepEqual(shot4.media?.[0],animaticPreview)
 const shot5=itemById(result.items,'shot:S05')
 assert.equal(shot5.media?.[0].kind,'video')
 assert.equal(shot5.media?.[0].origin,'candidate')
 assert.equal(shot5.media?.[0].frameMs,undefined)
 const shot6=itemById(result.items,'shot:S06')
 assert.equal(shot6.media,undefined)

 // 真实人物视图优先，不因有关联镜头而改标为“关联镜头”
 const real=itemById(result.items,'character:char_real')
 assert.deepEqual(real.media?.[0],{kind:'image',src:'/api/v1/files/img_real',alt:'林夏剧照.png'})
 assert.equal(real.mediaOrigin,undefined)
 assert.equal(real.mediaOriginLabel,undefined)
 assert.equal(real.statusLabel,'1 视图')
 assert.equal(real.badge,'2 句台词 · 1 个镜头')
 assert.equal(real.subtitle,'已有真实角色视图')
 assert.equal(real.empty,false)
 assert.ok(!JSON.stringify(real).includes('关联镜头'))

 // 无人物视图：按 scriptRole.shotIds 顺序跳过无图镜头，复用第一幅关联镜头图片并明确标注
 const img=itemById(result.items,'character:char_img')
 assert.equal(img.statusLabel,'待选型')
 assert.equal(img.statusTone,'amber')
 assert.equal(img.badge,'3 句台词 · 3 个镜头')
 assert.equal(img.subtitle,'3 句台词 · 3 个镜头')
 assert.deepEqual(img.media,[s01Preview])
 assert.equal(img.mediaOrigin,'manual')
 assert.equal(img.mediaOriginLabel,'关联镜头')
 assert.equal(img.empty,false)
 assert.equal(img.hint,undefined)
 assert.ok(img.media?.[0].alt!=='阿夏','关联镜头不得冒用角色名作为人物视图')

 // 兼容预演帧：复用同一预演预览与取帧时间，不新增普通视频取流
 const anim=itemById(result.items,'character:char_anim')
 assert.deepEqual(anim.media,[animaticPreview])
 assert.equal(anim.media?.[0].frameMs,2000)
 assert.equal(anim.mediaOrigin,'animatic')
 assert.equal(anim.mediaOriginLabel,'关联镜头')
 assert.equal(anim.empty,false)

 // 跳过普通视频预览：继续找下一幅可用关联镜头；只有视频时降级为精美占位
 const video=itemById(result.items,'character:char_video')
 assert.deepEqual(video.media,[s01Preview])
 assert.equal(video.mediaOriginLabel,'关联镜头')
 const videoOnly=itemById(result.items,'character:char_video_only')
 assert.equal(videoOnly.statusLabel,'待选型')
 assert.equal(videoOnly.media,undefined)
 assert.equal(videoOnly.mediaOrigin,undefined)
 assert.equal(videoOnly.mediaOriginLabel,undefined)
 assert.equal(videoOnly.empty,true)
 assert.equal(videoOnly.hint,'待选型：打开人物档案选择视图')
 assert.ok(result.items.filter(item=>item.kind==='character').every(item=>!JSON.stringify(item).includes('/api/v1/files/video5')),'无人物视图时不应把普通视频再次放进角色卡')

 // 受限/无效镜头预览不被角色卡复用
 const safe=itemById(result.items,'character:char_safe')
 assert.equal(safe.media,undefined)
 assert.equal(safe.empty,true)
 assert.equal(safe.hint,'待选型：打开人物档案选择视图')
 assert.ok(!JSON.stringify(result.items).includes('/api/v1/files/a_restricted'))

 // 人物选型卡仍只展示真实角色视图，不把关联镜头当成人物
 const cast=itemById(result.items,'cast')
 assert.deepEqual(cast.media?.map(media=>media.src),['/api/v1/files/img_real'])
 assert.ok(!cast.media?.some(media=>media.src==='/api/v1/files/a1'||media.src==='/api/v1/files/animatic'))

 const keys=edgeKeys(result.edges)
 assert.equal(new Set(keys).size,keys.length,'连线不得重复')
 expectEdges(result.edges,[
  'script->spoken','spoken->storyboard',
  'storyboard->shot:S01','storyboard->shot:S02','storyboard->shot:S03','storyboard->shot:S04','storyboard->shot:S05','storyboard->shot:S06',
  'cast->character:char_real','cast->character:char_img','cast->character:char_anim','cast->character:char_video','cast->character:char_video_only','cast->character:char_safe',
  'lottery->need:need_cast_img','lottery->need:n5',
  'shot:S05->need:n5',
  'need:n5->batch:b5',
  'batch:b5->candidate:cv5',
  'candidate:c_img->character:char_real',
  'character:char_real->shot:S01','character:char_real->need:need_cast_img',
  'character:char_img->shot:S02','character:char_img->shot:S01','character:char_img->shot:S03',
  'character:char_anim->shot:S04',
  'character:char_video->shot:S05','character:char_video->shot:S01',
  'character:char_video_only->shot:S05',
  'character:char_safe->shot:S06',
 ])
})

test('buildCanvas 只从当前 N24 读 animaticRef，编辑中的显式引用与已存草稿互不串用',()=>{
 const shots=[{id:'S01',action:'动作',framing:'远景',durationMs:2000,source:'AI',transition:'',sourceInMs:0,sourceOutMs:2000}] as unknown as StoryboardShot[]
 const assets:Asset[]=[
  asset('good','p1','/api/v1/files/good','video/mp4','预演A.mp4'),
  asset('other','p1','/api/v1/files/other','video/mp4','预演B.mp4'),
 ]
 const docGood=JSON.stringify({shots,animaticRef:'/api/v1/files/good'})
 const docOther=JSON.stringify({shots,animaticRef:'/api/v1/files/other'})
 const docNoRef=JSON.stringify({shots})
 const mediaSrcOf=(project:Project)=>{
  const shot=buildCanvas(project,assets).items.find(item=>item.id==='shot:S01')!
  return shot.media?.[0]?.src
 }
 // 当前草稿优先于旧输出
 assert.equal(mediaSrcOf(makeProject({n24:docGood,n24Out:docOther})),'/api/v1/files/good')
 // 当前草稿无 animaticRef 时，不回退旧输出中的预演引用
 assert.equal(mediaSrcOf(makeProject({n24:docNoRef,n24Out:docGood})),undefined)
 // 当前草稿为空时按现有规则读取输出（旧兼容）
 assert.equal(mediaSrcOf(makeProject({n23:'台词：你好',n24:'',n24Out:docGood})),'/api/v1/files/good')
 // C 可直接把正在编辑的 animaticRef 作为第四参传入，而不依赖已存草稿
 const edited=makeProject({n24:docNoRef})
 const previews=buildShotPreviews(edited,assets,shots,'/api/v1/files/other')
 assert.deepEqual(previews.get('S01')!.map(item=>[item.src,item.origin,item.frameMs]),[['/api/v1/files/other','animatic',1000]])
 // 未传第四参的 buildShotPreviews 不读取项目草稿里的引用
 assert.deepEqual(buildShotPreviews(makeProject({n24:docGood}),assets,shots).get('S01'),[])
})
