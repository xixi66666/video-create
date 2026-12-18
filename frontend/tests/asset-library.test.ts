import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import {assetMetadata,assetTypeKind,buildAssetMetadataPayload,buildReuseAssetPayload,canReuseAsset,collectAssetTags,filterLibraryFolders,groupAssetsByProject,matchesAssetFilters,normalizeTags,parseTags,reuseBlockedReason,reuseDuplicateTarget,reuseTargetProjects,rightsStatusNames,rootAsset,RIGHTS_STATUSES,validateAssetMetadataDraft,MAX_ASSET_RIGHTS_NOTE,MAX_ASSET_TAG_LENGTH,MAX_ASSET_TAGS} from '../src/lib/asset-library.ts'
import type {Asset} from '../src/lib/domain.ts'

const asset=(overrides:Partial<Asset>={}):Asset=>({id:'asset_1',name:'镜头.mp4',type:'video/mp4',size:1024,source:'人工上传',fileRef:'/api/v1/files/file_1',projectId:'project_a',createdAt:'2026-12-01T00:00:00.000Z',...overrides})

test('旧素材缺少授权与标签字段时默认待核查并清空标签',()=>{
 assert.deepEqual(assetMetadata(asset()),{tags:[],rightsStatus:'PENDING',rightsNote:''})
 assert.equal(assetMetadata(asset({rightsStatus:'UNKNOWN' as never})).rightsStatus,'PENDING')
 assert.deepEqual(assetMetadata(asset({tags:[' 封面 ','封面','','古风',3 as never],rightsNote:'  仅工作区复用  '})).tags,['封面','古风'])
 assert.equal(assetMetadata(asset({rightsNote:'  仅工作区复用  '})).rightsNote,'仅工作区复用')
 assert.deepEqual(normalizeTags(undefined),[])
})

test('类型、标签、授权与关键词筛选可组合，旧记录按待核查参与筛选',()=>{
 const image=asset({id:'img',name:'封面.png',type:'image/png',source:'设计',tags:['封面','古风'],rightsStatus:'APPROVED',rightsNote:'仅本工作区跨作品复用',projectId:'p1'})
 const legacy=asset({id:'legacy',name:'旧片段.mp4',type:'video/mp4',source:'拍摄',projectId:'p1'})
 const audio=asset({id:'audio',name:'旁白.wav',type:'audio/wav',source:'配音',tags:['旁白'],rightsStatus:'RESTRICTED',rightsNote:'授权已撤回',projectId:'p2'})
 const doc=asset({id:'doc',name:'说明.pdf',type:'application/octet-stream',source:'下载',projectId:''})
 assert.equal(assetTypeKind(image),'IMAGE')
 assert.equal(assetTypeKind(legacy),'VIDEO')
 assert.equal(assetTypeKind(audio),'AUDIO')
 assert.equal(assetTypeKind(doc),'DOCUMENT')
 assert.equal(assetTypeKind(asset({name:'无扩展名',type:''})),'DOCUMENT')
 assert.equal(assetTypeKind(asset({name:'clip.MOV',type:''})),'VIDEO')
 assert.equal(matchesAssetFilters(legacy,{rights:'PENDING'}),true)
 assert.equal(matchesAssetFilters(legacy,{rights:'APPROVED'}),false)
 assert.equal(matchesAssetFilters(image,{type:'IMAGE',tag:'古风',rights:'APPROVED'}),true)
 assert.equal(matchesAssetFilters(image,{tag:'封面',type:'VIDEO'}),false)
 assert.equal(matchesAssetFilters(audio,{keyword:'撤回'}),true)
 assert.equal(matchesAssetFilters(image,{keyword:'古风'}),true)
 assert.equal(matchesAssetFilters(doc,{type:'DOCUMENT',keyword:'说明'}),true)
 assert.equal(matchesAssetFilters(legacy,{keyword:'不存在'}),false)
 assert.deepEqual(collectAssetTags([image,legacy,audio]),['古风','封面','旁白'].sort((a,b)=>a.localeCompare(b,'zh-CN')))
})

test('标签输入兼容中英文逗号、顿号与分号并去重',()=>{
 assert.deepEqual(parseTags('封面, 古风，封面、可复用；封面;  可复用 '),['封面','古风','可复用'])
 assert.deepEqual(parseTags(''),[])
 assert.deepEqual(parseTags('  ,，、 '),[])
})

test('更新素材元数据生成约定 payload，已授权必须填写授权用途说明',()=>{
 assert.deepEqual(buildAssetMetadataPayload(' asset_1 ',{tags:[' 封面 ','封面','古风'],rightsStatus:'APPROVED',rightsNote:' 仅本工作区跨作品复用 '}),{assetId:'asset_1',tags:['封面','古风'],rightsStatus:'APPROVED',rightsNote:'仅本工作区跨作品复用'})
 assert.deepEqual(buildAssetMetadataPayload('asset_1',{tags:[],rightsStatus:'RESTRICTED',rightsNote:'授权已撤回'}),{assetId:'asset_1',tags:[],rightsStatus:'RESTRICTED',rightsNote:'授权已撤回'})
 assert.deepEqual(buildAssetMetadataPayload('asset_1',{tags:[],rightsStatus:'PENDING',rightsNote:''}),{assetId:'asset_1',tags:[],rightsStatus:'PENDING',rightsNote:''})
 assert.throws(()=>buildAssetMetadataPayload('asset_1',{tags:[],rightsStatus:'APPROVED',rightsNote:'   '}),/已授权必须填写授权用途说明/)
 assert.throws(()=>buildAssetMetadataPayload('',{tags:[],rightsStatus:'PENDING',rightsNote:''}),/缺少素材 ID/)
 assert.throws(()=>buildAssetMetadataPayload('asset_1',{tags:[],rightsStatus:'UNKNOWN' as never,rightsNote:''}),/授权状态无效/)
 assert.throws(()=>buildAssetMetadataPayload('asset_1',{tags:'封面' as never,rightsStatus:'PENDING',rightsNote:''}),/标签格式无效/)
 assert.throws(()=>buildAssetMetadataPayload('asset_1',{tags:[1 as never],rightsStatus:'PENDING',rightsNote:''}),/标签格式无效/)
 assert.throws(()=>buildAssetMetadataPayload('asset_1',{tags:['x'.repeat(MAX_ASSET_TAG_LENGTH+1)],rightsStatus:'PENDING',rightsNote:''}),/单个标签不超过/)
 assert.throws(()=>buildAssetMetadataPayload('asset_1',{tags:Array.from({length:MAX_ASSET_TAGS+1},(_,i)=>'t'+i),rightsStatus:'PENDING',rightsNote:''}),/最多填写/)
 assert.throws(()=>buildAssetMetadataPayload('asset_1',{tags:[],rightsStatus:'PENDING',rightsNote:'n'.repeat(MAX_ASSET_RIGHTS_NOTE+1)}),/授权说明不超过/)
 const draft=validateAssetMetadataDraft('asset_9',{tagsText:'封面，古风',rightsStatus:'PENDING',rightsNote:'待核查'})
 assert.equal(draft.ok,true)
 if(draft.ok)assert.deepEqual(draft.value,{assetId:'asset_9',tags:['封面','古风'],rightsStatus:'PENDING',rightsNote:'待核查'})
 const invalid=validateAssetMetadataDraft('asset_9',{tagsText:'',rightsStatus:'APPROVED',rightsNote:''})
 assert.equal(invalid.ok,false)
 if(!invalid.ok)assert.match(invalid.error,/授权用途说明/)
})

test('跨作品复用生成约定 payload，仅已授权且说明齐全的来源链可复用',()=>{
 assert.deepEqual(buildReuseAssetPayload('asset_1','project_b'),{assetId:'asset_1',projectId:'project_b'})
 assert.throws(()=>buildReuseAssetPayload('asset_1',''),/请选择要复用的目标作品/)
 assert.throws(()=>buildReuseAssetPayload('','project_b'),/缺少素材 ID/)
 assert.equal(canReuseAsset(asset({rightsStatus:'APPROVED',rightsNote:'仅本工作区跨作品复用'})),true)
 assert.equal(canReuseAsset(asset({rightsStatus:'PENDING'})),false)
 assert.match(reuseBlockedReason(asset({rightsStatus:'PENDING'})),/尚未批准跨作品复用/)
 assert.match(reuseBlockedReason(asset({rightsStatus:'APPROVED'})),/授权用途说明缺失/)
 assert.equal(canReuseAsset(asset({rightsStatus:'RESTRICTED'})),false)
 assert.equal(reuseBlockedReason(asset({rightsStatus:'RESTRICTED'})),'来源素材授权已撤回（限制使用），不能跨作品复用。')
 assert.equal(reuseBlockedReason(asset({rightsStatus:'APPROVED',rightsNote:'仅本工作区跨作品复用'})),'')
 const root=asset({id:'root',rightsStatus:'RESTRICTED'})
 const reused=asset({id:'child',originAssetId:'root',rightsStatus:'APPROVED',rightsNote:'允许复用'})
 assert.equal(canReuseAsset(reused,[root,reused]),false)
 assert.equal(reuseBlockedReason(reused,[root,reused]),'根来源素材授权已撤回（限制使用），不能跨作品复用。')
 assert.equal(canReuseAsset(asset({id:'child2',originAssetId:'root',rightsStatus:'APPROVED',rightsNote:'允许复用'}),[asset({id:'root',rightsStatus:'APPROVED',rightsNote:'允许复用'}),asset({id:'child2',originAssetId:'root',rightsStatus:'APPROVED',rightsNote:'允许复用'})]),true)
 assert.match(reuseBlockedReason(asset({id:'orphan',originAssetId:'missing',rightsStatus:'APPROVED',rightsNote:'允许复用'}),[]),/./)
 assert.equal(canReuseAsset(asset({id:'cycle_a',originAssetId:'cycle_b',rightsStatus:'APPROVED',rightsNote:'允许复用'}),[{id:'cycle_a',originAssetId:'cycle_b',rightsStatus:'APPROVED',rightsNote:'允许复用'},{id:'cycle_b',originAssetId:'cycle_a',rightsStatus:'APPROVED',rightsNote:'允许复用'}]),false)
 assert.equal(rootAsset(asset({id:'child',originAssetId:'root'}),[{id:'root',rightsStatus:'APPROVED',rightsNote:'允许复用'},{id:'child',originAssetId:'root',rightsStatus:'APPROVED',rightsNote:'允许复用'}]).id,'root')
 const projects=[
  {id:'project_a',title:'来源作品',sample:false,status:'ACTIVE' as const},
  {id:'sample_1',title:'示例作品',sample:true,status:'ACTIVE' as const},
  {id:'paused',title:'暂停作品',sample:false,status:'PAUSED' as const},
  {id:'project_b',title:'目标作品',sample:false,status:'ACTIVE' as const},
 ]
 assert.deepEqual(reuseTargetProjects(projects,asset({projectId:'project_a'})).map(p=>p.id),['project_b'])
 assert.deepEqual(reuseTargetProjects(projects,asset({projectId:''})).map(p=>p.id),['project_a','project_b'])
 assert.equal(reuseDuplicateTarget(asset({fileRef:'/api/v1/files/f1'}),'project_b',[asset({id:'other',projectId:'project_b',fileRef:'/api/v1/files/f1'})]),true)
 assert.equal(reuseDuplicateTarget(asset({id:'child',fileRef:'/api/v1/files/f1',originAssetId:'root'}),'project_b',[asset({id:'root',projectId:'project_b',fileRef:'/api/v1/files/f9'})]),true)
 assert.equal(reuseDuplicateTarget(asset({fileRef:'/api/v1/files/f1'}),'project_c',[asset({id:'other',projectId:'project_b',fileRef:'/api/v1/files/f1'})]),false)
 assert.deepEqual(RIGHTS_STATUSES,['PENDING','APPROVED','RESTRICTED'])
 assert.equal(rightsStatusNames.RESTRICTED,'限制使用')
})

test('素材按作品文件夹分组，未关联或未知作品归入未关联作品并支持筛选',()=>{
 const projects=[{id:'p1',title:'同名'},{id:'p1_backup',title:'同名'},{id:'p2',title:'另一部'}]
 const assets=[
  asset({id:'a1',projectId:'p1',type:'image/png',tags:['封面']}),
  asset({id:'a2',projectId:'p1',type:'video/mp4',rightsStatus:'RESTRICTED'}),
  asset({id:'a3',projectId:'p2',type:'audio/wav',tags:['旁白']}),
  asset({id:'a4',projectId:''}),
  asset({id:'a5',projectId:'deleted_project'}),
 ]
 const groups=groupAssetsByProject(assets,projects)
 assert.deepEqual(groups.map(g=>g.id),['p1','p2','__none'])
 assert.equal(groups[0].title,'同名（p1）')
 assert.equal(groups[2].title,'未关联作品')
 assert.deepEqual(groups[0].assets.map(a=>a.id),['a1','a2'])
 assert.deepEqual(groups[2].assets.map(a=>a.id),['a4','a5'])
 const filtered=filterLibraryFolders(assets,projects,{type:'IMAGE'})
 assert.deepEqual(filtered.map(g=>g.id),['p1'])
 assert.deepEqual(filtered[0].assets.map(a=>a.id),['a1'])
 const rights=filterLibraryFolders(assets,projects,{rights:'RESTRICTED'})
 assert.deepEqual(rights.map(g=>g.id),['p1'])
 assert.deepEqual(rights[0].assets.map(a=>a.id),['a2'])
 assert.deepEqual(filterLibraryFolders(assets,projects,{keyword:'没有结果'}),[])
})

test('素材库页面与专家目录保留本次前端约束',()=>{
 const hub=fs.readFileSync(new URL('../src/pages/Hub.vue',import.meta.url),'utf8')
 const library=fs.readFileSync(new URL('../src/components/AssetLibrary.vue',import.meta.url),'utf8')
 const metadataDialog=fs.readFileSync(new URL('../src/components/AssetMetadataDialog.vue',import.meta.url),'utf8')
 const reuseDialog=fs.readFileSync(new URL('../src/components/AssetReuseDialog.vue',import.meta.url),'utf8')
 const domain=fs.readFileSync(new URL('../src/lib/domain.ts',import.meta.url),'utf8')
 assert.ok(hub.includes("import AssetLibrary from '../components/AssetLibrary.vue'"))
 assert.ok(!/19\s*个(独立)?专家包/.test(hub))
 assert.ok(hub.includes('store.catalog.agents.length'))
 assert.ok(hub.includes('负责节点')&&hub.includes('触发方式'))
 assert.ok(hub.includes('responsibleNodes(agent.id)')&&hub.includes('triggerSummary(agent)'))
 assert.ok(!hub.includes('外部媒体工具仍只提供接入文档'))
 assert.ok(!hub.includes('素材原件保存在本机'))
 assert.ok(library.includes('远端 MySQL'))
 assert.ok(!library.includes('素材原件保存在本机'))
 assert.ok(library.includes('UPDATE_ASSET_METADATA')&&library.includes('REUSE_ASSET'))
 assert.ok(library.includes('folder-card')&&library.includes('asset-card')&&library.includes('asset-preview'))
 assert.ok(library.includes('按类型筛选')&&library.includes('按标签筛选')&&library.includes('按授权筛选'))
 assert.ok(metadataDialog.includes('不等于声音克隆'))
 assert.ok(reuseDialog.includes('fileRef')&&reuseDialog.includes('根来源'))
 assert.match(domain,/tags\?:string\[\];rightsStatus\?:AssetRightsStatus;rightsNote\?:string;originAssetId\?:string/)
})
