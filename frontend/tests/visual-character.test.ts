import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import {initialState,applyCommand,type Catalog,type WorkspaceState} from '../src/lib/domain.ts'
import {buildImportProfileCharacterPayload,characterViewEntries,emptyCharacterDraft,importedCharacterStatus,profileImportActionState,profilePortraitViewEntries,resolveProfilePortraitViews,validateCharacterDraft,validateProfileForImport,type VisualCharacter} from '../src/lib/visual-character.ts'
import type {Asset} from '../src/lib/domain.ts'
import type {VisualCandidate} from '../src/lib/visual-candidates.ts'

const catalog=JSON.parse(fs.readFileSync(new URL('../src/data/catalog.json',import.meta.url),'utf8')) as Catalog
function fixture(){
 const s=initialState(catalog),p=s.projects[0]
 s.assets=['image/png','image/png','image/png','video/mp4'].map((type,i)=>({id:'a'+i,name:'asset'+i,type,size:100,sha256:String(i+1).repeat(64),fileRef:'indexeddb:a'+i,source:'fixture',projectId:p.id,createdAt:''}))
 return s
}
function run(s:WorkspaceState,type:string,p:Record<string,unknown>){return applyCommand(s,{type,payload:{projectId:s.projects[0].id,...p}},catalog)}
function withCandidates(){
 let s=fixture()
 s=run(s,'CREATE_VISUAL_NEED',{id:'n1',title:'角色设定',productionNodeId:'N27'})
 s=run(s,'CREATE_VISUAL_BATCH',{id:'b1',needId:'n1',mediaKind:'IMAGE',prompt:'角色设定图',externalModel:'image fixture',budgetCents:0})
 s=run(s,'IMPORT_VISUAL_CANDIDATE',{id:'c1',batchId:'b1',assetId:'a0',costCents:0})
 s=run(s,'IMPORT_VISUAL_CANDIDATE',{id:'c2',batchId:'b1',assetId:'a1',costCents:0})
 s=run(s,'IMPORT_VISUAL_CANDIDATE',{id:'c3',batchId:'b1',assetId:'a2',costCents:0})
 s=run(s,'CREATE_VISUAL_NEED',{id:'n2',title:'另一镜头',productionNodeId:'N29'})
 s=run(s,'CREATE_VISUAL_BATCH',{id:'b2',needId:'n2',mediaKind:'IMAGE',prompt:'镜头图',externalModel:'image fixture',budgetCents:0})
 s=run(s,'IMPORT_VISUAL_CANDIDATE',{id:'c4',batchId:'b2',assetId:'a2',costCents:0})
 return s
}

test('角色档案可保存五视图、同 id 更新递增版本、保留历史且不改编节点',()=>{
 let s=withCandidates(),before=JSON.stringify(s.projects[0].nodes)
 s=run(s,'SAVE_VISUAL_CHARACTER',{id:'char1',name:'林晚',description:'黑色长发，青蓝色外衣',views:{front:'c1',side:'c2',costume:'c4'}})
 const saved=s.projects[0].visualWorkbench!.characters!
 assert.equal(saved.length,1)
 assert.equal(saved[0].revision,0)
 assert.equal(saved[0].views.front,'c1')
 assert.equal(saved[0].views.costume,'c4')
 assert.ok(saved[0].updatedAt)
 assert.equal(JSON.stringify(s.projects[0].nodes),before)
 s=run(s,'SAVE_VISUAL_CHARACTER',{id:'char1',name:'林晚',description:'补充表情',views:{front:'c1',expression:'c2'}})
 const updated=s.projects[0].visualWorkbench!.characters!
 assert.equal(updated.length,1)
 assert.equal(updated[0].revision,1)
 assert.equal(updated[0].views.side,undefined)
 assert.equal(updated[0].views.expression,'c2')
 assert.equal(updated[0].description,'补充表情')
 s=run(s,'SAVE_VISUAL_CHARACTER',{id:'char2',name:'阿青',description:'',views:{fullBody:'c3'}})
 assert.equal(s.projects[0].visualWorkbench!.characters!.length,2)
 assert.equal(characterViewEntries(saved[0]).length,3)
})

test('角色名称、描述、视图数量、重复名称、淘汰图片与不同视图图片都受校验',()=>{
 let s=withCandidates()
 assert.throws(()=>run(s,'SAVE_VISUAL_CHARACTER',{id:'c',name:'',description:'',views:{front:'c1'}}),/名称/)
 assert.throws(()=>run(s,'SAVE_VISUAL_CHARACTER',{id:'c',name:'x'.repeat(81),description:'',views:{front:'c1'}}),/名称/)
 assert.throws(()=>run(s,'SAVE_VISUAL_CHARACTER',{id:'c',name:'林晚',description:'x'.repeat(2001),views:{front:'c1'}}),/描述/)
 assert.throws(()=>run(s,'SAVE_VISUAL_CHARACTER',{id:'c',name:'林晚',description:'',views:{}}),/至少/)
 assert.throws(()=>run(s,'SAVE_VISUAL_CHARACTER',{id:'c',name:'林晚',description:'',views:{front:'c1',side:'c1'}}),/同一张/)
 assert.throws(()=>run(s,'SAVE_VISUAL_CHARACTER',{id:'c',name:'林晚',description:'',views:{cover:'c1'}}),/视图类型/)
 assert.throws(()=>run(s,'SAVE_VISUAL_CHARACTER',{id:'c',name:'林晚',description:'',views:{front:''}}),/至少/)
 s=run(s,'SAVE_VISUAL_CHARACTER',{id:'char1',name:'林晚',description:'',views:{front:'c1'}})
 assert.throws(()=>run(s,'SAVE_VISUAL_CHARACTER',{id:'char2',name:'林晚',description:'',views:{front:'c2'}}),/重复/)
 s=run(s,'SAVE_VISUAL_CHARACTER',{id:'char1',name:'林晚',description:'更新',views:{front:'c2'}})
 assert.equal(s.projects[0].visualWorkbench!.characters!.length,1)
 s=run(s,'SET_VISUAL_CANDIDATE_STATUS',{candidateId:'c2',status:'REJECTED'})
 assert.throws(()=>run(s,'SAVE_VISUAL_CHARACTER',{id:'char1',name:'林晚',description:'',views:{front:'c2'}}),/未淘汰/)
 assert.throws(()=>run(s,'SAVE_VISUAL_CHARACTER',{id:'char1',name:'林晚',description:'',views:{front:'a0'}}),/图片候选/)
})

test('表单校验辅助与空草稿保持与命令同一规则',()=>{
 const s=withCandidates(),w=s.projects[0].visualWorkbench!
 const draft=emptyCharacterDraft()
 assert.equal(validateCharacterDraft({...draft,name:'林晚',views:{front:'c1'}},w.candidates,w.characters??[]).length,0)
 assert.match(validateCharacterDraft({...draft,name:'林晚',views:{front:'c1',side:'c1'}},w.candidates,w.characters??[])[0],/同一张/)
})

function asset(id:string,extra:Partial<Asset>={}):Asset{
 return {id,name:`${id}.png`,type:'image/png',size:100,sha256:'a'.repeat(64),fileRef:`/api/v1/files/${id}`,source:'fixture',projectId:'p1',createdAt:'',rightsStatus:'APPROVED',rightsNote:'已获授权用于隔离测试',...extra}
}
function approvedAssets(){return [asset('a_front'),asset('a_side'),asset('a_costume')]}
function profile(id:string,revision:number,extra:Record<string,unknown>={}){
 return {id,revision,name:'林晚',ageGroup:'青年女性',voiceTraits:[],faceShape:'鹅蛋脸',appearance:'青衫束发',tags:[],voiceRoleId:'',voiceVersion:'',portraitAssetId:'a_front',sourceUrl:'',rightsNote:'已获授权用于隔离测试',voiceAllowed:false,portraitAllowed:true,...extra} as any
}
function candidate(id:string,assetId:string,extra:Record<string,unknown>={}):VisualCandidate{
 const view=id.replace(/^c_/,'')
 const base:Record<string,unknown>={id,needId:'n1',batchId:'b1',assetId,fileRef:`/api/v1/files/${assetId}`,sha256:'a'.repeat(64),mediaKind:'IMAGE',seed:'',costCents:0,note:'',status:'PENDING',createdAt:''}
 if(!('profileOrigin' in extra))base.profileOrigin={profileId:'profile_1',profileRevision:1,profileAssetId:assetId,view}
 return {...base,...extra} as VisualCandidate
}
function imported(id:string,extra:Partial<VisualCharacter>={}):VisualCharacter{
 return {id,name:'林晚',description:'青衫束发',views:{front:'c_front',side:'c_side'},revision:1,updatedAt:'',profileId:'profile_1',profileRevision:1,...extra}
}

test('个人档案多视图兼容旧 portraitAssetId，并校验正面一致性和视图格式',()=>{
 assert.deepEqual(resolveProfilePortraitViews({portraitAssetId:'a_front'}),{views:{front:'a_front'},error:''})
 assert.deepEqual(resolveProfilePortraitViews({portraitAssetId:'a_front',portraitViews:{front:'a_front',side:'a_side'}}),{views:{front:'a_front',side:'a_side'},error:''})
 assert.deepEqual(resolveProfilePortraitViews({portraitAssetId:'a_front',portraitViews:{side:'a_side'}}),{views:{front:'a_front',side:'a_side'},error:''})
 assert.deepEqual(resolveProfilePortraitViews({portraitViews:{front:'a_front',costume:'a_costume'}}).views,{front:'a_front',costume:'a_costume'})
 assert.match(resolveProfilePortraitViews({portraitAssetId:'a_front',portraitViews:{front:'a_side'}}).error,/不一致/)
 assert.match(resolveProfilePortraitViews({portraitViews:{cover:'a_front'}}).error,/视图类型/)
 assert.match(resolveProfilePortraitViews({portraitViews:{front:'a_front',side:'a_front'}}).error,/同一张/)
 assert.match(resolveProfilePortraitViews({portraitViews:{front:'bad id!'}}).error,/素材编号/)
 assert.deepEqual(profilePortraitViewEntries({fullBody:'a_front',front:'a_side'}).map(item=>item.view),['front','fullBody'])
})

test('导入前校验肖像授权、授权说明、逐张 APPROVED 与根来源授权',()=>{
 const assets=approvedAssets()
 const ok=validateProfileForImport(profile('profile_1',1,{portraitViews:{front:'a_front',side:'a_side'}}),assets)
 assert.equal(ok.ok,true)
 assert.equal(ok.entries.length,2)
 assert.equal(validateProfileForImport(profile('profile_1',1),assets).ok,true)
 assert.match(validateProfileForImport(profile('profile_1',1,{portraitAllowed:false}),assets).reason,/未开启肖像复用授权/)
 assert.match(validateProfileForImport(profile('profile_1',1,{rightsNote:'  '}),assets).reason,/缺少肖像授权说明/)
 assert.match(validateProfileForImport(profile('profile_1',1,{portraitAssetId:'',portraitViews:{}}),assets).reason,/尚未绑定/)
 assert.match(validateProfileForImport(profile('profile_1',1,{portraitAssetId:'missing'}),assets).reason,/不存在/)
 assert.equal(validateProfileForImport(profile('profile_1',1,{portraitAssetId:'a_front',portraitViews:{front:'a_front',side:'a_side'}}),assets).ok,true)
 assert.match(validateProfileForImport(profile('profile_1',1,{portraitAssetId:'a_front',portraitViews:{front:'a_front',side:'a_side'}}),[asset('a_front'),asset('a_side',{rightsStatus:'PENDING'})]).reason,/尚未批准/)
 assert.match(validateProfileForImport(profile('profile_1',1,{portraitAssetId:'a_front',portraitViews:{front:'a_front',side:'a_side'}}),[asset('a_front'),asset('a_side',{rightsStatus:'RESTRICTED'})]).reason,/撤回/)
 assert.match(validateProfileForImport(profile('profile_1',1,{portraitAssetId:'a_front',portraitViews:{front:'a_front',side:'a_side'}}),[asset('a_front'),asset('a_side',{rightsNote:''})]).reason,/用途说明缺失/)
 assert.match(validateProfileForImport(profile('profile_1',1,{portraitAssetId:'a_front',portraitViews:{front:'a_front',side:'a_side'}}),[asset('a_front'),asset('a_side',{type:'text/plain'})]).reason,/不是 PNG、JPEG 或 WebP 图片/)
 assert.match(validateProfileForImport(profile('profile_1',1,{portraitAssetId:'a_front',portraitViews:{front:'a_front',side:'a_side'}}),[asset('a_front'),asset('a_side',{type:'image/gif'})]).reason,/不是 PNG、JPEG 或 WebP 图片/)
 assert.match(validateProfileForImport(profile('profile_1',1,{portraitAssetId:'a_front',portraitViews:{front:'a_front',side:'a_side'}}),[asset('a_front'),asset('a_side',{sha256:'not-a-sha'})]).reason,/缺少有效校验值/)
 const rootRestricted=[asset('root',{fileRef:'/api/v1/files/a_front',rightsStatus:'RESTRICTED'}),asset('a_front',{originAssetId:'root'})]
 assert.match(validateProfileForImport(profile('profile_1',1),rootRestricted).reason,/根来源素材授权已撤回/)
 const rootMissing=[asset('a_front',{originAssetId:'root'})]
 assert.match(validateProfileForImport(profile('profile_1',1),rootMissing).reason,/来源链无效/)
 const chainRefMismatch=[asset('root',{fileRef:'/api/v1/files/other'}),asset('a_front',{originAssetId:'root'})]
 assert.match(validateProfileForImport(profile('profile_1',1),chainRefMismatch).reason,/来源链原件不一致/)
 const cycle=[asset('a_front',{originAssetId:'a_side'}),asset('a_side',{fileRef:'/api/v1/files/a_front',originAssetId:'a_front'})]
 assert.match(validateProfileForImport({...profile('profile_1',1),portraitViews:{front:'a_front',side:'a_side'}},cycle).reason,/来源链存在循环/)
})

test('个人库档案导入动作区分可导入、已导入同版、显式更新与拒绝',()=>{
 const assets=approvedAssets(),p=profile('profile_1',1,{portraitViews:{front:'a_front',side:'a_side'}})
 const first=profileImportActionState(p,[],assets)
 assert.equal(first.action,'IMPORT');assert.equal(first.label,'导入 v1')
 const same=profileImportActionState(p,[imported('char_1')],assets)
 assert.equal(same.action,'IMPORTED');assert.equal(same.label,'已导入 v1')
 const updated=profileImportActionState({...p,revision:2},[imported('char_1')],assets)
 assert.equal(updated.action,'UPDATE');assert.equal(updated.label,'重新导入 v2')
 const blocked=profileImportActionState({...p,portraitAllowed:false},[imported('char_1')],assets)
 assert.equal(blocked.action,'BLOCKED');assert.match(blocked.reason,/未开启肖像复用授权/)
 assert.equal(profileImportActionState({...p,revision:1},[imported('char_1',{profileRevision:3})],assets).action,'BLOCKED')
})

test('已导入角色显示版本过期、撤权、视图变化或素材授权变化原因，旧角色保持兼容',()=>{
 const assets=approvedAssets(),candidates=[candidate('c_front','a_front'),candidate('c_side','a_side')]
 const current=profile('profile_1',1,{portraitViews:{front:'a_front',side:'a_side'}})
 assert.deepEqual(importedCharacterStatus(imported('legacy',{profileId:undefined,profileRevision:undefined,views:{front:'c1'}}),[current],assets,candidates),{imported:false,stale:false,reason:''})
 const valid=importedCharacterStatus(imported('char_1'),[current],assets,candidates)
 assert.equal(valid.imported,true);assert.equal(valid.stale,false)
 assert.match(importedCharacterStatus(imported('char_1'),[],assets,candidates).reason,/不存在或已删除/)
 assert.match(importedCharacterStatus(imported('char_1'),[{...current,revision:2}],assets,candidates).reason,/已更新到 v2/)
 assert.match(importedCharacterStatus(imported('char_1'),[{...current,portraitAllowed:false}],assets,candidates).reason,/未开启肖像复用授权/)
 assert.match(importedCharacterStatus(imported('char_1'),[{...current,rightsNote:''}],assets,candidates).reason,/缺少肖像授权说明/)
 assert.match(importedCharacterStatus(imported('char_1'),[current],[asset('a_front'),asset('a_side',{rightsStatus:'RESTRICTED'})],candidates).reason,/撤回/)
 assert.match(importedCharacterStatus(imported('char_1'),[current],assets,[candidate('c_front','a_front'),candidate('c_side','a_side',{status:'REJECTED'})]).reason,/已淘汰/)
 assert.match(importedCharacterStatus(imported('char_1',{views:{front:'c_front'}}),[current],assets,candidates).reason,/视图已变化/)
 assert.match(importedCharacterStatus(imported('char_1',{profileRevision:undefined}),[current],assets,candidates).reason,/缺少有效的来源档案版本/)
 const reject=(front:Record<string,unknown>,extraAssets:Asset[]=assets)=>importedCharacterStatus(imported('char_1'),[current],extraAssets,[candidate('c_front','a_front',front),candidate('c_side','a_side')])
 assert.match(reject({profileOrigin:null}).reason,/缺少档案来源.*冒用/)
 assert.match(reject({profileOrigin:{profileId:'other',profileRevision:1,profileAssetId:'a_front',view:'front'}}).reason,/与来源档案不一致.*冒用/)
 assert.match(reject({profileOrigin:{profileId:'profile_1',profileRevision:1,profileAssetId:'a_front',view:'side'}}).reason,/与来源档案不一致.*冒用/)
 assert.match(reject({profileOrigin:{profileId:'profile_1',profileRevision:1,profileAssetId:'a_side',view:'front'}}).reason,/与来源档案不一致.*冒用/)
 assert.match(reject({profileOrigin:{profileId:'profile_1',profileRevision:2,profileAssetId:'a_front',view:'front'}}).reason,/来源版本与档案 v1 不一致/)
 assert.match(reject({fileRef:'/api/v1/files/replaced'}).reason,/候选原件或哈希与来源档案不一致.*冒用/)
 assert.match(reject({sha256:'f'.repeat(64)}).reason,/候选原件或哈希与来源档案不一致.*冒用/)
 assert.match(reject({assetId:'missing_asset'}).reason,/对应的作品素材不存在/)
})

test('跨作品复用候选按本地复用素材ID校验来源链、原件哈希与授权，拒绝冒用和撤权',()=>{
 const source=asset('src_front',{projectId:'source',fileRef:'/api/v1/files/shared_front',sha256:'b'.repeat(64)})
 const side=asset('src_side',{projectId:'target',fileRef:'/api/v1/files/src_side'})
 const localReuse=asset('asset_local_front',{projectId:'target',fileRef:'/api/v1/files/shared_front',sha256:'b'.repeat(64),originAssetId:'src_front',rightsStatus:'APPROVED',rightsNote:'目标作品本地复用授权'})
 const crossProfile=profile('profile_1',1,{portraitAssetId:'src_front',portraitViews:{front:'src_front',side:'src_side'}})
 const crossCandidates=[
  candidate('c_front','asset_local_front',{fileRef:'/api/v1/files/shared_front',sha256:'b'.repeat(64),profileOrigin:{profileId:'profile_1',profileRevision:1,profileAssetId:'src_front',view:'front'}}),
  candidate('c_side','src_side'),
 ]
 const crossAssets=[source,side,localReuse]
 const valid=importedCharacterStatus(imported('char_1'),[crossProfile],crossAssets,crossCandidates)
 assert.equal(valid.stale,false)
 assert.match(importedCharacterStatus(imported('char_1'),[crossProfile],[source,side,asset('asset_local_front',{projectId:'target',fileRef:'/api/v1/files/shared_front',sha256:'b'.repeat(64),originAssetId:'src_front',rightsStatus:'RESTRICTED'})],crossCandidates).reason,/复用素材授权不可用.*撤回/)
 assert.match(importedCharacterStatus(imported('char_1'),[crossProfile],[source,side,asset('asset_local_front',{projectId:'target',fileRef:'/api/v1/files/shared_front',sha256:'b'.repeat(64),originAssetId:'missing_root'})],crossCandidates).reason,/复用素材授权不可用.*来源链无效/)
 assert.match(importedCharacterStatus(imported('char_1'),[crossProfile],[source,side,asset('asset_local_front',{projectId:'target',fileRef:'/api/v1/files/other',sha256:'b'.repeat(64),originAssetId:'src_front'})],crossCandidates).reason,/复用素材原件或哈希不一致.*冒用/)
 assert.match(importedCharacterStatus(imported('char_1'),[{...crossProfile,portraitAllowed:false}],crossAssets,crossCandidates).reason,/未开启肖像复用授权|撤销/)
 assert.match(importedCharacterStatus(imported('char_1'),[crossProfile],[{...source,rightsStatus:'RESTRICTED'},side,localReuse],crossCandidates).reason,/撤回/)
 assert.match(importedCharacterStatus(imported('char_1'),[crossProfile],crossAssets,[{...crossCandidates[0],profileOrigin:{profileId:'profile_1',profileRevision:1,profileAssetId:'src_front',view:'front'},assetId:'asset_local_front',fileRef:'/api/v1/files/shared_front',sha256:'b'.repeat(64)},{...crossCandidates[1],profileOrigin:{profileId:'other',profileRevision:1,profileAssetId:'src_side',view:'side'}}]).reason,/与来源档案不一致.*冒用/)
})

test('导入命令载荷仅接受合法作品编号、档案编号和版本',()=>{
 assert.deepEqual(buildImportProfileCharacterPayload({projectId:'p1',profileId:'profile_1',profileRevision:2}),{type:'IMPORT_PROFILE_CHARACTER',payload:{projectId:'p1',profileId:'profile_1',profileRevision:2}})
 assert.throws(()=>buildImportProfileCharacterPayload({projectId:'',profileId:'profile_1',profileRevision:1}),/作品编号/)
 assert.throws(()=>buildImportProfileCharacterPayload({projectId:'p 1',profileId:'profile_1',profileRevision:1}),/作品编号/)
 assert.throws(()=>buildImportProfileCharacterPayload({projectId:'p1',profileId:'bad id',profileRevision:1}),/人物档案编号/)
 assert.throws(()=>buildImportProfileCharacterPayload({projectId:'p1',profileId:'profile_1',profileRevision:0}),/版本/)
 assert.throws(()=>buildImportProfileCharacterPayload({projectId:'p1',profileId:'profile_1',profileRevision:1.5}),/版本/)
})
