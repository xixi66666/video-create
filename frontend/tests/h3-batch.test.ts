import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import {initialState,applyCommand,type Catalog,type WorkspaceState} from '../src/lib/domain.ts'
import {h3Roles,h3RoleNames,imageDraftsFromBatch,imageReferencePayload,isH3Role,validateH3ImageReferenceDrafts} from '../src/lib/local-reference.ts'

const catalog=JSON.parse(fs.readFileSync(new URL('../src/data/catalog.json',import.meta.url),'utf8')) as Catalog
const sha=(i:number)=>String(i).repeat(64)
function run(s:WorkspaceState,type:string,p:Record<string,unknown>){return applyCommand(s,{type,payload:{projectId:s.projects[0].id,...p}},catalog)}

function fixture(){
 let s=initialState(catalog)
 const p=s.projects[0]
 s.assets=[
  {id:'a0',name:'正面.png',type:'image/png',size:100,sha256:sha(1),fileRef:'indexeddb:a0',source:'fixture',projectId:p.id,createdAt:''},
  {id:'a1',name:'侧面.png',type:'image/png',size:100,sha256:sha(2),fileRef:'indexeddb:a1',source:'fixture',projectId:p.id,createdAt:''},
  {id:'a2',name:'场景.png',type:'image/png',size:100,sha256:sha(3),fileRef:'indexeddb:a2',source:'fixture',projectId:p.id,createdAt:''},
  {id:'v0',name:'动作.mp4',type:'video/mp4',size:100,sha256:sha(4),fileRef:'indexeddb:v0',source:'fixture',projectId:p.id,createdAt:''},
  {id:'v1',name:'表情.mp4',type:'video/mp4',size:100,sha256:sha(5),fileRef:'indexeddb:v1',source:'fixture',projectId:p.id,createdAt:''},
  {id:'m0',name:'林晚台词.wav',type:'audio/wav',size:100,sha256:sha(6),fileRef:'indexeddb:m0',source:'MiMo 配音 run1/line1',projectId:p.id,createdAt:'',expectedScript:'你好'},
  {id:'n0',name:'普通音轨.wav',type:'audio/wav',size:100,sha256:sha(7),fileRef:'indexeddb:n0',source:'人工上传',projectId:p.id,createdAt:''},
 ]
 s=run(s,'CREATE_VISUAL_NEED',{id:'n1',title:'主体镜头',productionNodeId:'N27',desiredStartMs:0,desiredEndMs:5000})
 s=run(s,'CREATE_VISUAL_BATCH',{id:'bi1',needId:'n1',mediaKind:'IMAGE',prompt:'角色图',externalModel:'image fixture',budgetCents:0})
 s=run(s,'IMPORT_VISUAL_CANDIDATE',{id:'c1',batchId:'bi1',assetId:'a0',costCents:0})
 s=run(s,'IMPORT_VISUAL_CANDIDATE',{id:'c2',batchId:'bi1',assetId:'a1',costCents:0})
 s=run(s,'IMPORT_VISUAL_CANDIDATE',{id:'c3',batchId:'bi1',assetId:'a2',costCents:0})
 s=run(s,'CREATE_VISUAL_NEED',{id:'n2',title:'辅助镜头',productionNodeId:'N29'})
 s=run(s,'CREATE_VISUAL_BATCH',{id:'bi2',needId:'n2',mediaKind:'IMAGE',prompt:'另一镜头角色',externalModel:'image fixture',budgetCents:0})
 s=run(s,'IMPORT_VISUAL_CANDIDATE',{id:'c4',batchId:'bi2',assetId:'a2',costCents:0})
 s=run(s,'CREATE_VISUAL_BATCH',{id:'bv1',needId:'n1',mediaKind:'VIDEO',prompt:'动作',externalModel:'video fixture',budgetCents:0})
 s=run(s,'IMPORT_VISUAL_CANDIDATE',{id:'vid1',batchId:'bv1',assetId:'v0',durationMs:5000,costCents:0})
 s=run(s,'IMPORT_VISUAL_CANDIDATE',{id:'vid2',batchId:'bv1',assetId:'v1',durationMs:4000,costCents:0})
 s=run(s,'SAVE_VISUAL_CHARACTER',{id:'char1',name:'林晚',description:'黑色长发，青蓝色外衣',views:{front:'c1',side:'c4'}})
 return s
}

function localBatch(s:WorkspaceState,id:string,extra:Record<string,unknown>={}){
 return run(s,'CREATE_VISUAL_BATCH',{id,needId:'n1',mediaKind:'VIDEO',prompt:'主体动作，人物回头。',externalModel:'本机 H3',parameters:{localComfyTemplateId:'local-h3-video-v1'},budgetCents:0,...extra})
}

test('本机视频批次按输入顺序冻结参考图、视频、音轨与引导，并补全角色快照和哈希',()=>{
 let s=fixture()
 s=localBatch(s,'vlocal',{
  references:[
   {candidateId:'c3',role:'GENERAL',fileRef:'/fake',sha256:sha(9)},
   {candidateId:'c1',role:'CHARACTER',characterId:'char1',view:'front',fileRef:'/fake',sha256:sha(9),characterSnapshot:{id:'char1',name:'伪造名',description:'伪造',revision:99}},
   {candidateId:'c4',role:'STYLE'},
  ],
  videoReferences:[{candidateId:'vid2',fileRef:'/fake'},{candidateId:'vid1',sha256:sha(9)}],
  audioReferences:[{assetId:'m0',fileRef:'/fake',sha256:sha(9)}],
  guides:[
   {kind:'AUDIO',assetId:'m0',frameIndex:12,fileRef:'/fake'},
   {kind:'IMAGE',candidateId:'c3',frameIndex:0,sha256:sha(9)},
   {kind:'TAIL',candidateId:'vid1',frameIndex:100,clipFrames:22},
  ],
 })
 const batch=s.projects[0].visualWorkbench!.batches.find(item=>item.id==='vlocal')!
 assert.deepEqual(batch.references!.map(item=>[item.candidateId,item.role]),[['c3','GENERAL'],['c1','CHARACTER'],['c4','STYLE']])
 assert.equal(batch.references![0].fileRef,'indexeddb:a2')
 assert.equal(batch.references![0].sha256,sha(3))
 assert.equal(batch.references![1].fileRef,'indexeddb:a0')
 assert.equal(batch.references![1].sha256,sha(1))
 assert.equal(batch.references![1].characterId,'char1')
 assert.equal(batch.references![1].view,'front')
 assert.deepEqual(batch.references![1].characterSnapshot,{id:'char1',name:'林晚',description:'黑色长发，青蓝色外衣',revision:0})
 assert.equal(batch.references![1].characterSnapshot!.revision,0)
 assert.equal('characterId' in batch.references![0],false)
 assert.deepEqual(batch.videoReferences!.map(item=>item.candidateId),['vid2','vid1'])
 assert.equal(batch.videoReferences![0].fileRef,'indexeddb:v1')
 assert.equal(batch.videoReferences![0].sha256,sha(5))
 assert.equal(batch.videoReferences![0].durationMs,4000)
 assert.equal(batch.videoReferences![1].durationMs,5000)
 assert.deepEqual(batch.audioReferences!.map(item=>item.assetId),['m0'])
 assert.equal(batch.audioReferences![0].fileRef,'indexeddb:m0')
 assert.equal(batch.audioReferences![0].sha256,sha(6))
 assert.deepEqual(batch.guides!.map(item=>item.kind),['AUDIO','IMAGE','TAIL'])
 assert.equal(batch.guides![0].fileRef,'indexeddb:m0')
 assert.equal(batch.guides![0].sha256,sha(6))
 assert.equal(batch.guides![1].candidateId,'c3')
 assert.equal(batch.guides![1].sha256,sha(3))
 assert.equal(batch.guides![2].clipFrames,22)
 assert.equal(batch.guides![2].fileRef,'indexeddb:v0')
 assert.equal(batch.guides![2].durationMs,5000)
 assert.equal(batch.prompt,'主体动作，人物回头。')
})

test('角色视图引用必须成对且匹配角色库，角色变更后新批次使用新快照',()=>{
 let s=fixture()
 s=run(s,'SAVE_VISUAL_CHARACTER',{id:'char1',name:'林晚',description:'更新后的特征',views:{front:'c1',side:'c4'}})
 s=localBatch(s,'ok',{references:[{candidateId:'c1',role:'CHARACTER',characterId:'char1',view:'front'}]})
 const okBatch=s.projects[0].visualWorkbench!.batches.at(-1)!
 assert.equal(okBatch.references![0].characterSnapshot!.revision,1)
 assert.equal(okBatch.references![0].characterSnapshot!.description,'更新后的特征')
 for(const ref of [
  {candidateId:'c1',role:'CHARACTER',characterId:'char1'},
  {candidateId:'c1',role:'CHARACTER',view:'front'},
  {candidateId:'c4',role:'CHARACTER',characterId:'char1',view:'front'},
  {candidateId:'c1',role:'STYLE',characterId:'char1',view:'front'},
  {candidateId:'c1',role:'CHARACTER',characterId:'missing',view:'front'},
  {candidateId:'c1',role:'FIRST_FRAME'},
 ])assert.throws(()=>localBatch(s,'bad',{references:[ref]}))
 assert.throws(()=>localBatch(s,'bad',{references:[{candidateId:'c1',role:'CHARACTER',characterId:'char1',view:'invalid'}]}))
})

test('本机视频参考与引导的数量、素材类型、MiMo 归属和同帧重复受校验',()=>{
 let s=fixture()
 const imageRefs=Array.from({length:10},()=>({candidateId:'c1',role:'GENERAL'}))
 assert.throws(()=>localBatch(s,'b1',{references:imageRefs}),/最多9/)
 assert.ok(localBatch(s,'b9',{references:imageRefs.slice(0,9)}))
 assert.throws(()=>localBatch(s,'bv',{videoReferences:[{candidateId:'vid1'},{candidateId:'vid2'},{candidateId:'vid1'},{candidateId:'vid2'}]}),/最多3/)
 assert.throws(()=>localBatch(s,'ba',{audioReferences:[{assetId:'m0'},{assetId:'m0'},{assetId:'m0'},{assetId:'m0'}]}),/最多3/)
 assert.throws(()=>localBatch(s,'bad',{references:[{candidateId:'vid1',role:'GENERAL'}]}),/图片参考/)
 assert.throws(()=>localBatch(s,'bad',{references:[{candidateId:'missing',role:'GENERAL'}]}),/参考/)
 s=run(s,'SET_VISUAL_CANDIDATE_STATUS',{candidateId:'c2',status:'REJECTED'})
 assert.throws(()=>localBatch(s,'bad',{references:[{candidateId:'c2',role:'GENERAL'}]}),/未淘汰/)
 assert.throws(()=>localBatch(s,'bad',{videoReferences:[{candidateId:'c1'}]}),/视频参考/)
 const generalAudio=localBatch(s,'audioRef',{audioReferences:[{assetId:'n0',fileRef:'/fake',sha256:sha(9)}]}).projects[0].visualWorkbench!.batches.at(-1)!
 assert.equal(generalAudio.audioReferences![0].assetId,'n0')
 assert.equal(generalAudio.audioReferences![0].fileRef,'indexeddb:n0')
 assert.equal(generalAudio.audioReferences![0].sha256,sha(7))
 assert.throws(()=>localBatch(s,'bad',{audioReferences:[{assetId:'a0'}]}),/音频/)
 assert.throws(()=>localBatch(s,'bad',{videoReferences:[{candidateId:'vid1'}],audioReferences:[{assetId:'m0'}],parameters:{localComfyTemplateId:'local-h3-video-v1',dialogueAudioAssetId:'m0'}}),/不能同时|同时使用/)
 const legacy=localBatch(s,'legacy',{parameters:{localComfyTemplateId:'local-h3-video-v1',dialogueAudioAssetId:'m0'}}).projects[0].visualWorkbench!.batches.at(-1)!
 assert.deepEqual(legacy.audioReferences,[])
 assert.equal(legacy.parameters.dialogueAudioAssetId,'m0')
 const guides=Array.from({length:10},(_,i)=>({kind:'IMAGE',candidateId:'c3',frameIndex:i}))
 assert.throws(()=>localBatch(s,'bg',{guides}),/最多9/)
 assert.throws(()=>localBatch(s,'bad',{guides:[{kind:'IMAGE',candidateId:'c3',frameIndex:1},{kind:'IMAGE',candidateId:'c3',frameIndex:1}]}),/重复/)
 assert.throws(()=>localBatch(s,'bad',{guides:[{kind:'IMAGE',candidateId:'c1',frameIndex:0},{kind:'IMAGE',candidateId:'c3',frameIndex:0}]}),/重复/)
 assert.throws(()=>localBatch(s,'bad',{guides:[{kind:'IMAGE',candidateId:'c1',frameIndex:10},{kind:'TAIL',candidateId:'vid1',frameIndex:0,clipFrames:22}]}),/重复/)
 const crossTrack=localBatch(s,'crossTrack',{guides:[{kind:'IMAGE',candidateId:'c1',frameIndex:0},{kind:'AUDIO',assetId:'m0',frameIndex:0}]}).projects[0].visualWorkbench!.batches.at(-1)!
 assert.deepEqual(crossTrack.guides!.map(item=>item.kind),['IMAGE','AUDIO'])
 assert.throws(()=>localBatch(s,'bad',{guides:[{kind:'IMAGE',candidateId:'c3',frameIndex:-1}]}),/非负整数/)
 assert.throws(()=>localBatch(s,'bad',{guides:[{kind:'IMAGE',candidateId:'c3',frameIndex:1.5}]}),/非负整数/)
 assert.throws(()=>localBatch(s,'bad',{guides:[{kind:'IMAGE',candidateId:'vid1',frameIndex:0}]}),/图片候选/)
 assert.throws(()=>localBatch(s,'bad',{guides:[{kind:'TAIL',candidateId:'c3',frameIndex:0,clipFrames:5}]}),/视频候选/)
 assert.throws(()=>localBatch(s,'bad',{guides:[{kind:'TAIL',candidateId:'vid1',frameIndex:0,clipFrames:10}]}),/5、22 或 39/)
 assert.throws(()=>localBatch(s,'bad',{guides:[{kind:'AUDIO',assetId:'n0',frameIndex:0}]}),/MiMo/)
 assert.throws(()=>localBatch(s,'bad',{guides:[{kind:'AUDIO',assetId:'m0',frameIndex:0},{kind:'AUDIO',assetId:'m0',frameIndex:0}]}),/重复/)
 assert.ok(localBatch(s,'bad',{guides:[{kind:'IMAGE',candidateId:'c3',frameIndex:1},{kind:'IMAGE',candidateId:'c3',frameIndex:2}]}))
})

test('本机 H3 图片用途支持角色、场景与目标机位分工，目标机位每批最多1张且保留顺序与原件归属',()=>{
 let s=fixture()
 s=localBatch(s,'roles',{
  references:[
   {candidateId:'c1',role:'CHARACTER',characterId:'char1',view:'front',fileRef:'/fake',sha256:sha(9),characterSnapshot:{id:'char1',name:'伪造名',description:'伪造',revision:99}},
   {candidateId:'c3',role:'SCENE',fileRef:'/fake',sha256:sha(9)},
   {candidateId:'c2',role:'CAMERA',fileRef:'/fake',sha256:sha(9)},
   {candidateId:'c4',role:'STYLE'},
   {candidateId:'c3',role:'GENERAL'},
  ],
 })
 const batch=s.projects[0].visualWorkbench!.batches.find(item=>item.id==='roles')!
 assert.deepEqual(batch.references!.map(item=>item.role),['CHARACTER','SCENE','CAMERA','STYLE','GENERAL'])
 assert.deepEqual(batch.references!.map(item=>[item.candidateId,item.fileRef,item.sha256]),[
  ['c1','indexeddb:a0',sha(1)],
  ['c3','indexeddb:a2',sha(3)],
  ['c2','indexeddb:a1',sha(2)],
  ['c4','indexeddb:a2',sha(3)],
  ['c3','indexeddb:a2',sha(3)],
 ])
 assert.deepEqual(batch.references![0].characterSnapshot,{id:'char1',name:'林晚',description:'黑色长发，青蓝色外衣',revision:0})
 assert.equal('characterId' in batch.references![1],false)
 assert.equal('characterId' in batch.references![2],false)
 assert.equal('characterSnapshot' in batch.references![2],false)
 const drafts=imageDraftsFromBatch(batch)
 assert.deepEqual(drafts.map(item=>item.role),['CHARACTER','SCENE','CAMERA','STYLE','GENERAL'])
 assert.deepEqual(imageReferencePayload(drafts),[
  {candidateId:'c1',role:'CHARACTER',characterId:'char1',view:'front'},
  {candidateId:'c3',role:'SCENE'},
  {candidateId:'c2',role:'CAMERA'},
  {candidateId:'c4',role:'STYLE'},
  {candidateId:'c3',role:'GENERAL'},
 ])
 assert.ok(h3Roles.includes('SCENE')&&h3Roles.includes('CAMERA'))
 assert.equal(h3RoleNames.SCENE,'场景参考')
 assert.equal(h3RoleNames.CAMERA,'目标机位参考')
 assert.equal(isH3Role('SCENE'),true)
 assert.equal(isH3Role('CAMERA'),true)
 assert.equal(isH3Role('FIRST_FRAME'),false)
 assert.equal(localBatch(s,'nine',{references:Array.from({length:9},(_,i)=>({candidateId:'c1',role:i===0?'CAMERA':i===1?'SCENE':'GENERAL'}))}).projects[0].visualWorkbench!.batches.at(-1)!.references!.length,9)
 assert.throws(()=>localBatch(s,'twoCameras',{references:[{candidateId:'c1',role:'CAMERA'},{candidateId:'c2',role:'CAMERA'}]}),/目标机位参考每批最多 1 张/)
 for(const role of ['SCENE','CAMERA','STYLE','GENERAL'])assert.throws(()=>localBatch(s,'badBinding',{references:[{candidateId:'c1',role,characterId:'char1',view:'front'}]}),/只有角色参考可以绑定角色视图/)
 assert.throws(()=>localBatch(s,'badSceneBinding',{references:[{candidateId:'c1',role:'SCENE',characterId:'char1'}]}),/角色引用须同时指定角色和视图/)
 assert.throws(()=>localBatch(s,'badSnapshot',{references:[{candidateId:'c1',role:'SCENE',characterSnapshot:{id:'char1',name:'伪造',description:'',revision:0}}]}),/角色快照只能随角色视图引用/)
 assert.throws(()=>localBatch(s,'badSnapshotManual',{references:[{candidateId:'c1',role:'CHARACTER',characterSnapshot:{id:'char1',name:'伪造',description:'',revision:0}}]}),/角色快照只能随角色视图引用/)
 assert.equal(validateH3ImageReferenceDrafts([{candidateId:'c1',role:'CHARACTER',characterId:'char1',view:'front'},{candidateId:'c2',role:'CAMERA'},{candidateId:'c3',role:'SCENE'}],{candidateIds:new Set(['c1','c2','c3'])}).length,0)
 assert.ok(validateH3ImageReferenceDrafts([{candidateId:'c1',role:'CAMERA'},{candidateId:'c2',role:'CAMERA'}],{candidateIds:new Set(['c1','c2'])}).some(message=>message.includes('目标机位参考每批最多 1 张')))
 assert.ok(validateH3ImageReferenceDrafts(Array.from({length:10},()=>({candidateId:'c1',role:'GENERAL' as const})),{candidateIds:new Set(['c1'])}).some(message=>message.includes('图片参考最多 9 条')))
 assert.ok(validateH3ImageReferenceDrafts([{candidateId:'c3',role:'SCENE',characterId:'char1',view:'front'}],{candidateIds:new Set(['c3'])}).some(message=>message.includes('只有角色参考')))
 assert.ok(validateH3ImageReferenceDrafts([{candidateId:'c1',role:'CHARACTER',characterId:'char1'}],{candidateIds:new Set(['c1'])}).some(message=>message.includes('同时指定角色和视图')))
})

test('旧批次只含 CHARACTER 参考可回读，未知或旧用途不破坏读取',()=>{
 let s=fixture()
 const oldBatch={id:'oldChar',needId:'n1',mediaKind:'VIDEO',prompt:'旧数据',modelSnapshot:{name:'旧模板'},parameters:{localComfyTemplateId:'local-h3-video-v1'},budgetCents:0,createdAt:'',references:[{candidateId:'c1',role:'CHARACTER',fileRef:'indexeddb:a0',sha256:sha(1)}]}
 const unknownBatch={...oldBatch,id:'oldUnknown',references:[{candidateId:'c1',role:'LEGACY_ROLE',fileRef:'indexeddb:a0',sha256:sha(1)}]}
 s.projects[0].visualWorkbench!.batches.push(oldBatch,unknownBatch)
 assert.deepEqual(imageDraftsFromBatch(oldBatch),[ {candidateId:'c1',role:'CHARACTER'} ])
 assert.deepEqual(imageDraftsFromBatch(unknownBatch),[ {candidateId:'c1',role:'GENERAL'} ])
 assert.equal(s.projects[0].visualWorkbench!.batches.find(item=>item.id==='oldUnknown')!.references![0].role,'LEGACY_ROLE')
})

test('非本机批次保持旧参考文献与上限，旧批次与旧字段继续可读',()=>{
 let s=fixture()
 const external=run(s,'CREATE_VISUAL_BATCH',{id:'ext',needId:'n1',mediaKind:'VIDEO',prompt:'旧视频批次',externalModel:'外部模型',budgetCents:0,references:[{candidateId:'c1',role:'FIRST_FRAME'},{candidateId:'c3',role:'LAST_FRAME'}],videoReferences:[{candidateId:'vid1'}],guides:[{kind:'IMAGE',candidateId:'c1',frameIndex:0}]})
 const batch=external.projects[0].visualWorkbench!.batches.find(item=>item.id==='ext')!
 assert.deepEqual(batch.references!.map(item=>item.role),['FIRST_FRAME','LAST_FRAME'])
 assert.equal(batch.videoReferences,undefined)
 assert.equal(batch.guides,undefined)
 const nine=Array.from({length:9},()=>({candidateId:'c1',role:'GENERAL'}))
 assert.throws(()=>run(s,'CREATE_VISUAL_BATCH',{id:'ext2',needId:'n1',mediaKind:'VIDEO',prompt:'x',externalModel:'外部模型',budgetCents:0,references:nine}),/最多8张/)
 const oldBatch={id:'old',needId:'n1',mediaKind:'VIDEO',prompt:'旧数据',modelSnapshot:{name:'旧模板'},parameters:{localComfyTemplateId:'local-h3-video-v1',dialogueAudioAssetId:'m0'},budgetCents:0,createdAt:'',references:[{candidateId:'c1',role:'CHARACTER',fileRef:'indexeddb:a0',sha256:sha(1)}]}
 s.projects[0].visualWorkbench!.batches.push(oldBatch)
 s=run(s,'IMPORT_VISUAL_CANDIDATE',{id:'oldc',batchId:'old',assetId:'v0',durationMs:5000,costCents:0})
 assert.equal(s.projects[0].visualWorkbench!.batches.find(item=>item.id==='old')!.references![0].role,'CHARACTER')
 assert.deepEqual(s.projects[0].visualWorkbench!.characters!.map(item=>item.id),['char1'])
})
