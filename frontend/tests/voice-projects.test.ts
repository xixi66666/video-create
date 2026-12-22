import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import {applyCommand,initialState,migrateWorkspace,type Catalog,type CharacterProfile,type WorkspaceState} from '../src/lib/domain.ts'
import {parseVoiceScript,validateVoiceScript,MAX_VOICE_PROJECT_LINES,MAX_VOICE_SCRIPT_TOTAL} from '../src/lib/voice-projects.ts'

const catalog=JSON.parse(fs.readFileSync(new URL('../src/data/catalog.json',import.meta.url),'utf8')) as Catalog

const profile=(overrides:Partial<CharacterProfile>={}):CharacterProfile=>({
 id:'profile_vp',revision:1,name:'孙悟空',ageGroup:'青年',voiceTraits:['清亮'],faceShape:'猴脸',appearance:'金甲',
 tags:['古风'],voiceRoleId:'monkey_voice',voiceVersion:'1.0.0',portraitAssetId:'',sourceUrl:'',
 rightsNote:'本人授权克隆声音',voiceAllowed:true,portraitAllowed:false,...overrides,
})

function withProfile(state:WorkspaceState,data:CharacterProfile,revision=0):WorkspaceState{
 return applyCommand(state,{type:'SAVE_CHARACTER_PROFILE',payload:{profile:{...data,revision}}},catalog)
}

test('台词解析与校验与运行端一致：无前缀按旁白并限制句数/单句/总字数',()=>{
 assert.deepEqual(parseVoiceScript('旁白：夜色渐深。\n\n  没写说话人  \n孙悟空：师父。'),[
  {speaker:'旁白',text:'夜色渐深。'},
  {speaker:'旁白',text:'没写说话人'},
  {speaker:'孙悟空',text:'师父。'},
 ])
 assert.deepEqual(validateVoiceScript(''),[])
 assert.throws(()=>validateVoiceScript(Array.from({length:MAX_VOICE_PROJECT_LINES+1},(_,i)=>`旁白：第${i+1}句`).join('\n')),/最多 100 句/)
 assert.throws(()=>validateVoiceScript('旁白：'+'字'.repeat(1001)),/1000/)
 assert.throws(()=>validateVoiceScript(Array.from({length:13},()=>'旁白：'+'长'.repeat(1000)).join('\n')),/12000/)
 assert.doesNotThrow(()=>validateVoiceScript(Array.from({length:12},()=>'旁白：'+'边'.repeat(1000)).join('\n')))
 assert.ok(MAX_VOICE_SCRIPT_TOTAL===12000)
})

test('旧工作区缺省 voiceProjects 由迁移补齐空数组，不搬移视频作品',()=>{
 const state=initialState(catalog)
 assert.deepEqual(state.voiceProjects,[])
 const legacy={...state} as Partial<WorkspaceState>
 delete legacy.voiceProjects
 const migrated=migrateWorkspace(legacy as WorkspaceState)
 assert.deepEqual(migrated.voiceProjects,[])
 assert.equal(migrated.projects.length,state.projects.length)
 assert.equal(migrated.projects[0].id,state.projects[0].id)
})

test('创建配音项目独立保存且不触碰视频作品与版本外字段；默认值/编号规则生效',()=>{
 const state=initialState(catalog),projectsBefore=JSON.stringify(state.projects)
 const next=applyCommand(state,{type:'CREATE_VOICE_PROJECT',payload:{
  id:'vp_wukong',title:'  花果山 · 孙悟空试音 ',note:'试音备注',script:'孙悟空：师父。\n白龙马：等等我。',
  cast:[{speaker:'孙悟空',roleId:'monkey_voice',name:'悟空音色',version:'1.0.0'}],
 }},catalog)
 assert.equal(next.version,state.version+1)
 assert.equal(JSON.stringify(next.projects),projectsBefore)
 assert.equal(next.voiceProjects.length,1)
 const created=next.voiceProjects[0]
 assert.equal(created.id,'vp_wukong')
 assert.equal(created.title,'花果山 · 孙悟空试音')
 assert.equal(created.note,'试音备注')
 assert.equal(created.script,'孙悟空：师父。\n白龙马：等等我。')
 assert.deepEqual(created.cast,[{speaker:'孙悟空',roleId:'monkey_voice',name:'悟空音色',version:'1.0.0'}])
 assert.deepEqual(created.takes,[])
 assert.ok(created.createdAt&&created.updatedAt)
 assert.equal(state.voiceProjects.length,0,'失败或成功都不就地修改入参')
 const generated=applyCommand(state,{type:'CREATE_VOICE_PROJECT',payload:{title:'自动编号'}},catalog).voiceProjects[0]
 assert.match(generated.id,/^vp_[0-9a-f-]{36}$/)
 assert.equal(generated.note,'')
 assert.equal(generated.script,'')
 assert.deepEqual(generated.cast,[])
})

test('更新配音项目只改出现字段、兼容 voiceProjectId 并保留未指定字段',()=>{
 const base=applyCommand(initialState(catalog),{type:'CREATE_VOICE_PROJECT',payload:{
  id:'vp_edit',title:'原标题',note:'原备注',script:'孙悟空：师父。',
  cast:[{speaker:'孙悟空',roleId:'monkey_voice',name:'悟空音色',version:'1.0.0'}],
 }},catalog)
 const renamed=applyCommand(base,{type:'UPDATE_VOICE_PROJECT',payload:{id:'vp_edit',title:' 新标题 '}},catalog)
 assert.equal(renamed.voiceProjects[0].title,'新标题')
 assert.equal(renamed.voiceProjects[0].note,'原备注')
 assert.equal(renamed.voiceProjects[0].script,'孙悟空：师父。')
 assert.deepEqual(renamed.voiceProjects[0].cast,base.voiceProjects[0].cast)
 const compat=applyCommand(renamed,{type:'UPDATE_VOICE_PROJECT',payload:{voiceProjectId:'vp_edit',note:'新备注',script:'旁白：夜色渐深。'}},catalog)
 assert.equal(compat.voiceProjects[0].note,'新备注')
 assert.equal(compat.voiceProjects[0].script,'旁白：夜色渐深。')
 assert.equal(compat.voiceProjects[0].title,'新标题')
 assert.throws(()=>applyCommand(compat,{type:'UPDATE_VOICE_PROJECT',payload:{id:'vp_missing',title:'x'}},catalog),/配音项目不存在/)
})

test('配音项目拒绝非法标题/备注/台词/编号/选角且不推进版本',()=>{
 const state=initialState(catalog),version=state.version
 const reject=(payload:Record<string,unknown>)=>{assert.throws(()=>applyCommand(state,{type:'CREATE_VOICE_PROJECT',payload},catalog),/./);assert.equal(state.version,version)}
 reject({title:''})
 reject({title:'  '})
 reject({title:'题'.repeat(101)})
 reject({title:'备注过长',note:'备'.repeat(10001)})
 reject({title:'编号非法',id:'bad id!'})
 reject({title:'与作品冲突',id:'sample_focus'})
 reject({title:'台词非法',script:Array.from({length:101},(_,i)=>`旁白：第${i+1}句`).join('\n')})
 reject({title:'单句超长',script:'旁白：'+'字'.repeat(1001)})
 reject({title:'总长超限',script:Array.from({length:13},()=>'旁白：'+'长'.repeat(1000)).join('\n')})
 reject({title:'台词类型',script:123})
 reject({title:'重复说话人',cast:[
  {speaker:'孙悟空',roleId:'monkey_voice',name:'悟空音色',version:'1.0.0'},
  {speaker:'孙悟空',roleId:'other_voice',name:'其他音色',version:'1.0.0'},
 ]})
 reject({title:'角色编号非法',cast:[{speaker:'孙悟空',roleId:'Bad',name:'悟空音色',version:'1.0.0'}]})
 reject({title:'无档案却给版本',cast:[{speaker:'孙悟空',roleId:'monkey_voice',name:'悟空音色',version:'1.0.0',profileRevision:1}]})
 const created=applyCommand(state,{type:'CREATE_VOICE_PROJECT',payload:{title:'已有项目',id:'vp_exists',script:'孙悟空：师父。'}},catalog)
 assert.throws(()=>applyCommand(created,{type:'CREATE_VOICE_PROJECT',payload:{title:'重复编号',id:'vp_exists'}},catalog),/已存在/)
 // 更新失败不改动已有项目与版本
 assert.throws(()=>applyCommand(created,{type:'UPDATE_VOICE_PROJECT',payload:{id:'vp_exists',title:' ',script:'旁白：新台词。'}},catalog),/请填写配音项目名称/)
 assert.equal(created.voiceProjects[0].title,'已有项目')
 assert.equal(created.voiceProjects[0].script,'孙悟空：师父。')
 assert.throws(()=>applyCommand(created,{type:'UPDATE_VOICE_PROJECT',payload:{id:'vp_exists',script:'旁白：'+'字'.repeat(1001)}},catalog),/1000/)
})

test('配音项目选角复用档案绑定与授权校验，纯移除过期绑定可用，新角色不伪造绑定',()=>{
 const base=withProfile(initialState(catalog),profile({id:'profile_vp',revision:0}))
 const bound={speaker:'孙悟空',roleId:'monkey_voice',name:'悟空音色',version:'1.0.0',profileId:'profile_vp',profileRevision:1}
 const created=applyCommand(base,{type:'CREATE_VOICE_PROJECT',payload:{id:'vp_cast',title:'绑定试音',script:'孙悟空：师父。',cast:[bound]}},catalog)
 assert.deepEqual(created.voiceProjects[0].cast,[bound])
 // 过期版本/缺失档案/未授权拒绝
 assert.throws(()=>applyCommand(base,{type:'CREATE_VOICE_PROJECT',payload:{title:'过期',cast:[{...bound,profileRevision:2}]}},catalog),/已更新/)
 assert.throws(()=>applyCommand(base,{type:'CREATE_VOICE_PROJECT',payload:{title:'缺档案',cast:[{...bound,profileId:'missing'}]}},catalog),/不存在或已失效/)
 assert.throws(()=>applyCommand(base,{type:'CREATE_VOICE_PROJECT',payload:{title:'非法编号',cast:[{...bound,profileId:'bad id'}]}},catalog),/档案编号无效/)
 const revoked=withProfile(created,profile({id:'profile_vp',voiceAllowed:false,rightsNote:'',revision:1}),1)
 assert.throws(()=>applyCommand(revoked,{type:'CREATE_VOICE_PROJECT',payload:{title:'撤销',cast:[{...bound,profileRevision:2}]}},catalog),/未授权|已撤销/)
 // 纯移除过期绑定
 const removed=applyCommand(revoked,{type:'UPDATE_VOICE_PROJECT',payload:{id:'vp_cast',cast:[]}},catalog)
 assert.deepEqual(removed.voiceProjects[0].cast,[])
 // 选择新角色时不保留旧档案字段
 const changed=applyCommand(created,{type:'UPDATE_VOICE_PROJECT',payload:{id:'vp_cast',cast:[
  {speaker:'孙悟空',roleId:'other_voice',name:'其他音色',version:'1.0.0'},
 ]}},catalog)
 assert.deepEqual(changed.voiceProjects[0].cast,[{speaker:'孙悟空',roleId:'other_voice',name:'其他音色',version:'1.0.0'}])
})
