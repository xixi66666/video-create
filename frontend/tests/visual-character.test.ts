import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import {initialState,applyCommand,type Catalog,type WorkspaceState} from '../src/lib/domain.ts'
import {characterViewEntries,emptyCharacterDraft,validateCharacterDraft} from '../src/lib/visual-character.ts'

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
