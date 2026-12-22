import {test,expect,type Locator,type Page,type Route} from '@playwright/test'
import fs from 'node:fs'
import {applyCommand,initialState,type Catalog,type CharacterProfile,type VoiceProject,type VoiceTake,type WorkspaceState} from '../src/lib/domain'

const catalog=JSON.parse(fs.readFileSync(new URL('../src/data/catalog.json',import.meta.url),'utf8')) as Catalog
const MIGRATED_ID='proj_wukong_1797609472743'
const PROFILE_ID='profile_voice_narrator'

function makeWavBase64():string{
 const sampleRate=8000,samples=1200,dataSize=samples
 const buffer=Buffer.alloc(44+dataSize)
 buffer.write('RIFF',0);buffer.writeUInt32LE(36+dataSize,4);buffer.write('WAVE',8)
 buffer.write('fmt ',12);buffer.writeUInt32LE(16,16);buffer.writeUInt16LE(1,20);buffer.writeUInt16LE(1,22)
 buffer.writeUInt32LE(sampleRate,24);buffer.writeUInt32LE(sampleRate,28);buffer.writeUInt16LE(1,32);buffer.writeUInt16LE(8,34)
 buffer.write('data',36);buffer.writeUInt32LE(dataSize,40)
 for(let i=0;i<dataSize;i++)buffer[44+i]=128+Math.round(36*Math.sin(i/9))
 return buffer.toString('base64')
}
const WAV_BASE64=makeWavBase64()
const WAV_BYTES=Buffer.from(WAV_BASE64,'base64')

interface RoleFixture{id:string;name:string;version:string|null;selected:number|null;clips:{start:number;end:number}[];samples:{file:string;createdAt?:string}[]}
const ROLES:RoleFixture[]=[
 {id:'origin86_1797613519095',name:'孙悟空',version:'1.0.0',selected:1,clips:[{start:0,end:2}],samples:[]},
 {id:'narrator_one',name:'古诗旁白',version:'1.0.0',selected:1,clips:[{start:0,end:2}],samples:[]},
 {id:'alt_monkey',name:'齐天音色',version:'1.0.0',selected:1,clips:[{start:0,end:2}],samples:[]},
 {id:'draft_unselected',name:'未定档音色',version:null,selected:null,clips:[],samples:[]},
]

function makeTakes():VoiceTake[]{
 return [
  {id:'asset_take_1',name:'孙悟空-完成配音-一.wav',type:'audio/wav',size:2048,source:'MiMo 配音 run_done_1/001.wav',fileRef:'/api/v1/files/file_take_1',sha256:'a'.repeat(64),createdAt:'2026-12-18T16:01:00Z'},
  {id:'asset_take_2',name:'孙悟空-完成配音-二.wav',type:'audio/wav',size:2048,source:'MiMo 配音 run_done_1/002.wav',fileRef:'/api/v1/files/file_take_2',sha256:'b'.repeat(64),createdAt:'2026-12-18T16:02:00Z'},
  {id:'asset_take_3',name:'孙悟空-失败配音.wav',type:'audio/wav',size:1024,source:'MiMo 配音 run_failed/001.wav',fileRef:'/api/v1/files/file_take_3',sha256:'c'.repeat(64),createdAt:'2026-12-18T16:03:00Z'},
  {id:'asset_take_4',name:'原剧参考片段.wav',type:'audio/wav',size:4096,source:'原剧参考片段',fileRef:'/api/v1/files/file_take_4',sha256:'d'.repeat(64),createdAt:'2026-12-18T16:04:00Z'},
  {id:'asset_take_5',name:'原创声线样本.wav',type:'audio/wav',size:3072,source:'原创声线样本',fileRef:'/api/v1/files/file_take_5',sha256:'e'.repeat(64),createdAt:'2026-12-18T16:05:00Z'},
 ]
}

const PROFILE:CharacterProfile={
 id:PROFILE_ID,revision:1,name:'古诗旁白',ageGroup:'青年',voiceTraits:['沉稳'],faceShape:'',appearance:'',tags:[],
 voiceRoleId:'narrator_one',voiceVersion:'1.0.0',portraitAssetId:'',sourceUrl:'',rightsNote:'本人授权克隆声音',voiceAllowed:true,portraitAllowed:false,
}

function makeProject(overrides:Partial<VoiceProject>={}):VoiceProject{
 return {
  id:MIGRATED_ID,title:'花果山 · 孙悟空试音',note:'旧视频作品迁移的试音',script:'孙悟空：师父，俺老孙来也。\n旁白：夜色渐深。',
  cast:[
   {speaker:'孙悟空',roleId:'origin86_1797613519095',name:'孙悟空',version:'1.0.0'},
   {speaker:'旁白',roleId:'narrator_one',name:'古诗旁白',version:'1.0.0',profileId:PROFILE_ID,profileRevision:1},
  ],
  takes:makeTakes(),migratedFrom:MIGRATED_ID,createdAt:'2026-12-18T16:00:58Z',updatedAt:'2026-12-18T16:10:00Z',
  ...overrides,
 }
}

function makeState(options:{projects?:VoiceProject[]}={}):WorkspaceState{
 const state=initialState(catalog)
 state.characterProfiles=[PROFILE]
 state.voiceProjects=options.projects??[makeProject()]
 return state
}

function ok(data:unknown){return {status:200,contentType:'application/json',body:JSON.stringify({data})}}
function fail(route:Route,status:number,message:string){return route.fulfill({status,contentType:'application/json',body:JSON.stringify({message})})}

interface MockOptions{mimoConfigured?:boolean;failUpdateMessage?:string;projects?:VoiceProject[]}
interface MockControl{
 state:WorkspaceState
 voiceRequests:any[]
 commandRequests:any[]
 unexpected:string[]
 fileGets:string[]
 started:any[]
 failNextUpdate:(message:string)=>void
}
interface DubRunFixture{id:string;status:string;message:string;completed:number;audio?:string;lines:{speaker:string;text:string;audio?:string}[]}

function defaultRuns():DubRunFixture[]{
 return [
  {id:'run_done_1',status:'done',message:'配音已生成',completed:2,audio:'combined.wav',lines:[
   {speaker:'孙悟空',text:'师父，俺老孙来也。',audio:'001.wav'},
   {speaker:'旁白',text:'夜色渐深。',audio:'002.wav'},
  ]},
  {id:'run_failed_1',status:'failed',message:'第 2 段合成失败',completed:1,lines:[
   {speaker:'孙悟空',text:'师父，俺老孙来也。',audio:'001.wav'},
  ]},
 ]
}

async function installMock(page:Page,options:MockOptions={}):Promise<MockControl>{
 let state=makeState({projects:options.projects})
 let failMessage=options.failUpdateMessage??''
 const control:MockControl={state,voiceRequests:[],commandRequests:[],unexpected:[],fileGets:[],started:[],failNextUpdate(message:string){failMessage=message}}
 await page.route('**/api/**',async route=>{
  const request=route.request(),url=new URL(request.url())
  if(request.method()==='GET'&&url.pathname==='/api/v1/workspace'){await route.fulfill(ok(control.state));return}
  if(request.method()==='GET'&&url.pathname.startsWith('/api/v1/files/')){
   control.fileGets.push(url.pathname)
   await route.fulfill({status:200,contentType:'audio/wav',body:WAV_BYTES})
   return
  }
  if(request.method()==='POST'&&url.pathname==='/api/v1/speech/voice'){
   const body=request.postDataJSON();control.voiceRequests.push(body)
   if(body.action==='list'){
    await route.fulfill(ok({mimoConfigured:options.mimoConfigured??true,storage:'mysql',roles:ROLES}))
    return
   }
   if(body.action==='dub_list'){
    const runs=defaultRuns()
    if(body.projectId===MIGRATED_ID&&control.started.length){
     const started=control.started.find(item=>item.projectId===body.projectId)
     if(started)runs.unshift({id:'job_vp_1',status:'done',message:'配音已生成',completed:started.lines.length,audio:'combined.wav',lines:started.lines.map((line:any,index:number)=>({...line,audio:String(index+1).padStart(3,'0')+'.wav'}))})
    }
    await route.fulfill(ok({runs:body.projectId===MIGRATED_ID?runs:[]}))
    return
   }
   if(body.action==='dub_start'){
    control.started.push(body)
    await route.fulfill(ok({id:'job_vp_1',role:'',status:'queued',message:'等待处理'}))
    return
   }
   if(body.action==='job'){
    await route.fulfill(ok({id:body.id,role:'',status:'done',message:'配音已生成'}))
    return
   }
   if(body.action==='dub_audio'){
    await route.fulfill(ok({audioBase64:WAV_BASE64}))
    return
   }
   await fail(route,400,'隔离用例禁止该配音动作')
   return
  }
  if(request.method()==='POST'&&url.pathname==='/api/v1/commands'){
   const body=request.postDataJSON();control.commandRequests.push(body)
   if(body.type==='UPDATE_VOICE_PROJECT'&&failMessage){
    const message=failMessage;failMessage=''
    await fail(route,400,message)
    return
   }
   try{
    const expectedVersion=body.expectedVersion
    if(expectedVersion!==undefined&&expectedVersion!==control.state.version){await fail(route,409,'工作区已在其他窗口更新，请刷新后重试。');return}
    const next=applyCommand(control.state,{type:body.type,payload:body.payload??{}},catalog)
    control.state=next
    await route.fulfill(ok(next))
   }catch(error){
    await fail(route,400,error instanceof Error?error.message:'操作失败')
   }
   return
  }
  control.unexpected.push(`${request.method()} ${url.pathname}`)
  await fail(route,404,'隔离用例未登记该接口')
 })
 return control
}

async function openVoice(page:Page,query=''){
 await page.goto('/voice'+query)
 await expect(page.locator('.workspace-note')).toContainText('远端存储已连接')
 await expect(page.getByRole('heading',{name:'配音工作台',exact:true})).toBeVisible()
}

function projectsSection(page:Page):Locator{
 return page.locator('section').filter({has:page.getByRole('heading',{name:'配音项目',exact:true})})
}

test('配音项目独立展示迁移项目的台词、选角、试音素材与配音记录，不写视频作品或素材',async({page})=>{
 const api=await installMock(page)
 await openVoice(page)
 const section=projectsSection(page)
 await expect(section).toBeVisible()
 await expect(section.getByRole('heading',{name:'配音项目',exact:true})).toBeVisible()
 await expect(page.getByRole('heading',{name:'为作品选角',exact:true})).toBeVisible()
 await expect(page.getByRole('heading',{name:'作品自动配音',exact:true})).toBeVisible()
 await expect(page.getByText('不要为此新建视频作品').first()).toBeVisible()
 // 打开空查询不额外调用 dub_list。
 await expect.poll(()=>api.voiceRequests.filter(item=>item.action==='list').length).toBe(1)
 expect(api.voiceRequests.filter(item=>item.action==='dub_list')).toEqual([])
 expect(api.commandRequests).toEqual([])

 // 视频作品的选角下拉不包含配音项目。
 const videoSelect=page.locator('section').filter({has:page.getByRole('heading',{name:'为作品选角',exact:true})}).locator('select')
 const optionTexts=await videoSelect.locator('option').allTextContents()
 expect(optionTexts.join('|')).not.toContain('花果山')
 expect(optionTexts).toContain('把时间，留给重要的事')

 // 点击配音项目后加载该项目台词、选角与配音记录。
 const tab=section.getByRole('button',{name:/花果山 · 孙悟空试音/})
 await expect(tab).toBeVisible()
 await expect(section.getByText('已从视频作品迁移')).toBeVisible()
 await tab.click()
 await expect.poll(()=>api.voiceRequests.filter(item=>item.action==='dub_list').length).toBe(1)
 expect(api.voiceRequests.find(item=>item.action==='dub_list')).toEqual({action:'dub_list',projectId:MIGRATED_ID})
 await expect(section.getByLabel('配音项目名称')).toHaveValue('花果山 · 孙悟空试音')
 await expect(section.getByLabel('配音项目备注')).toHaveValue('旧视频作品迁移的试音')
 await expect(section.getByLabel('项目台词')).toHaveValue('孙悟空：师父，俺老孙来也。\n旁白：夜色渐深。')
 await expect(section.getByLabel('为「孙悟空」选择声音')).toHaveValue('origin86_1797613519095')
 await expect(section.getByLabel('为「旁白」选择声音')).toHaveValue('narrator_one')
 await expect(section.getByText('当前内容已保存')).toBeVisible()

 // 5 条试音素材：音频播放器 + 下载链接。
 const takeItems=section.locator('.voice-take')
 await expect(takeItems).toHaveCount(5)
 await expect(takeItems.locator('strong').first()).toHaveText('孙悟空-完成配音-一.wav')
 await expect(takeItems.locator('audio')).toHaveCount(5)
 await expect(takeItems.locator('audio').first()).toHaveAttribute('src','/api/v1/files/file_take_1')
 const downloads=takeItems.getByRole('link',{name:'下载'})
 await expect(downloads).toHaveCount(5)
 await expect(downloads.first()).toHaveAttribute('href','/api/v1/files/file_take_1')
 await expect(downloads.first()).toHaveAttribute('download','孙悟空-完成配音-一.wav')

 // 原有配音记录：完整音轨与逐句音轨。
 await expect(section.getByText('配音已生成', {exact:false}).first()).toBeVisible()
 await expect(section.getByText('生成失败', {exact:false}).first()).toBeVisible()
 await section.getByRole('button',{name:'试听完整音轨'}).click()
 await expect.poll(()=>api.voiceRequests.filter(item=>item.action==='dub_audio').length).toBe(1)
 expect(api.voiceRequests.find(item=>item.action==='dub_audio')).toEqual({action:'dub_audio',projectId:MIGRATED_ID,id:'run_done_1',name:'combined.wav'})
 const player=section.locator('.voice-player')
 await expect(player).toBeVisible()
 await expect(player.locator('audio')).toHaveAttribute('src',/^blob:/)
 await expect(player.getByRole('link',{name:'下载'})).toHaveAttribute('href',/^blob:/)
 await expect(page.getByRole('button',{name:'加入作品素材'})).toHaveCount(0)
 await section.locator('details summary').first().click()
 const lineButton=section.locator('.voice-project-run-line').first().getByRole('button',{name:'试听'})
 await lineButton.click()
 await expect.poll(()=>api.voiceRequests.filter(item=>item.action==='dub_audio').length).toBe(2)
 expect(api.voiceRequests.filter(item=>item.action==='dub_audio')[1]).toEqual({action:'dub_audio',projectId:MIGRATED_ID,id:'run_done_1',name:'001.wav'})

 expect(api.commandRequests).toEqual([])
 expect(api.unexpected).toEqual([])
})

test('新建、编辑、选角并保存配音项目，失败保留编辑内容并展示后端错误',async({page})=>{
 const api=await installMock(page,{projects:[]})
 await openVoice(page)
 const section=projectsSection(page)
 await expect(section.getByText('还没有配音项目')).toBeVisible()
 await expect(section.getByText(/不会出现在视频作品列表/)).toBeVisible()
 const beforeProjects=api.state.projects.length
 await section.getByRole('button',{name:'新建配音项目'}).click()
 await expect(section.getByLabel('配音项目名称')).toBeVisible()
 await section.getByLabel('配音项目名称').fill('新试音项目')
 await section.getByLabel('配音项目备注').fill('备注 A')
 await section.getByRole('button',{name:'创建配音项目'}).click()
 await expect.poll(()=>api.commandRequests.length).toBe(1)
 const createCommand=api.commandRequests[0]
 expect(createCommand.type).toBe('CREATE_VOICE_PROJECT')
 expect(createCommand.payload.id).toMatch(/^vp_[0-9a-f-]{36}$/)
 expect(createCommand.payload).toMatchObject({title:'新试音项目',note:'备注 A'})
 await expect(page.getByText('配音项目已创建')).toBeVisible()
 await expect(section.getByLabel('配音项目名称')).toHaveValue('新试音项目')
 expect(api.state.projects.length).toBe(beforeProjects)
 expect(api.state.voiceProjects.length).toBe(1)
 expect(api.state.projects.some(project=>project.title==='新试音项目')).toBe(false)

 // 编辑台词后按说话人出现选角框，未定档声音不可选。
 await section.getByLabel('项目台词').fill('孙悟空：师父。\n白龙马：等等我。')
 await expect(section.getByLabel('为「孙悟空」选择声音')).toBeVisible()
 await expect(section.getByLabel('为「白龙马」选择声音')).toBeVisible()
 const options=await section.getByLabel('为「孙悟空」选择声音').locator('option').allTextContents()
 expect(options).toContain('孙悟空 · v1.0.0')
 expect(options).toContain('齐天音色 · v1.0.0')
 expect(options.join('|')).not.toContain('未定档音色')
 await section.getByLabel('为「孙悟空」选择声音').selectOption('origin86_1797613519095')
 await section.getByLabel('为「白龙马」选择声音').selectOption('alt_monkey')
 await section.getByLabel('配音项目名称').fill('新试音项目改名')
 await expect(section.getByText('有未保存修改',{exact:true})).toBeVisible()
 await expect(section.getByRole('button',{name:'生成配音'})).toBeDisabled()

 // 保存失败保留用户编辑并显示后端错误。
 api.failNextUpdate('配音项目名称已存在，请修改后再保存')
 const titleBeforeFailure=await section.getByLabel('配音项目名称').inputValue()
 await section.getByRole('button',{name:'保存配音项目'}).click()
 await expect(section.getByRole('alert').filter({hasText:'配音项目名称已存在，请修改后再保存'})).toBeVisible()
 await expect(section.getByLabel('配音项目名称')).toHaveValue(titleBeforeFailure)
 await expect(section.getByLabel('项目台词')).toHaveValue('孙悟空：师父。\n白龙马：等等我。')
 await expect(section.getByText('有未保存修改',{exact:true})).toBeVisible()

 // 重新保存成功，payload 不含伪造档案绑定。
 await section.getByRole('button',{name:'保存配音项目'}).click()
 await expect.poll(()=>api.commandRequests.filter(item=>item.type==='UPDATE_VOICE_PROJECT').length).toBe(2)
 const updateCommand=api.commandRequests.filter(item=>item.type==='UPDATE_VOICE_PROJECT')[1]
 expect(updateCommand.payload).toMatchObject({title:'新试音项目改名',note:'备注 A',script:'孙悟空：师父。\n白龙马：等等我。'})
 expect(updateCommand.payload.cast).toEqual([
  {speaker:'孙悟空',roleId:'origin86_1797613519095',name:'孙悟空',version:'1.0.0'},
  {speaker:'白龙马',roleId:'alt_monkey',name:'齐天音色',version:'1.0.0'},
 ])
 await expect(page.getByText('配音项目已保存')).toBeVisible()
 await expect(section.getByText('当前内容已保存')).toBeVisible()
 expect(api.state.projects.length).toBe(beforeProjects)
 const savedId=api.state.voiceProjects[0].id as string

 // 刷新后以服务端保存内容为准。
 await page.reload()
 await expect(page.locator('.workspace-note')).toContainText('远端存储已连接')
 const reloaded=projectsSection(page)
 await reloaded.getByRole('button',{name:/新试音项目改名/}).click()
 await expect(reloaded.getByLabel('配音项目名称')).toHaveValue('新试音项目改名')
 await expect(reloaded.getByLabel('项目台词')).toHaveValue('孙悟空：师父。\n白龙马：等等我。')
 await expect(reloaded.getByLabel('为「孙悟空」选择声音')).toHaveValue('origin86_1797613519095')
 await expect(reloaded.getByLabel('为「白龙马」选择声音')).toHaveValue('alt_monkey')
 expect(api.state.voiceProjects[0].id).toBe(savedId)
 expect(api.unexpected).toEqual([])
})

test('保存同一角色版本时保留原档案绑定，改选新角色时不伪造绑定',async({page})=>{
 const api=await installMock(page)
 await openVoice(page,`?voiceProjectId=${MIGRATED_ID}`)
 const section=projectsSection(page)
 await expect(section.getByLabel('配音项目名称')).toHaveValue('花果山 · 孙悟空试音')
 // 只改标题保存：旁白的 profileId/profileRevision 应随同角色版本保留。
 await section.getByLabel('配音项目名称').fill('花果山 · 孙悟空试音（改）')
 await section.getByRole('button',{name:'保存配音项目'}).click()
 await expect.poll(()=>api.commandRequests.length).toBe(1)
 const first=api.commandRequests[0]
 expect(first.type).toBe('UPDATE_VOICE_PROJECT')
 const cast=first.payload.cast as any[]
 expect(cast.find(item=>item.speaker==='旁白')).toEqual({speaker:'旁白',roleId:'narrator_one',name:'古诗旁白',version:'1.0.0',profileId:PROFILE_ID,profileRevision:1})
 expect(cast.find(item=>item.speaker==='孙悟空')).toEqual({speaker:'孙悟空',roleId:'origin86_1797613519095',name:'孙悟空',version:'1.0.0'})

 // 改选孙悟空的新角色：新角色不携带原档案字段，旁白绑定保持。
 await section.getByLabel('为「孙悟空」选择声音').selectOption('alt_monkey')
 await section.getByRole('button',{name:'保存配音项目'}).click()
 await expect.poll(()=>api.commandRequests.length).toBe(2)
 const second=api.commandRequests[1]
 const secondCast=second.payload.cast as any[]
 expect(secondCast.find(item=>item.speaker==='孙悟空')).toEqual({speaker:'孙悟空',roleId:'alt_monkey',name:'齐天音色',version:'1.0.0'})
 expect(secondCast.find(item=>item.speaker==='孙悟空').profileId).toBeUndefined()
 expect(secondCast.find(item=>item.speaker==='旁白')).toEqual({speaker:'旁白',roleId:'narrator_one',name:'古诗旁白',version:'1.0.0',profileId:PROFILE_ID,profileRevision:1})
})

test('生成配音仅在已保存、选角完整且 MiMo 配置时可用，提交 voiceProject 范围并刷新记录',async({page})=>{
 const api=await installMock(page,{mimoConfigured:true})
 await openVoice(page,`?voiceProjectId=${MIGRATED_ID}`)
 const section=projectsSection(page)
 await expect.poll(()=>api.voiceRequests.filter(item=>item.action==='dub_list').length).toBe(1)
 const generate=section.getByRole('button',{name:'生成配音'})
 await expect(generate).toBeEnabled()
 await expect(section.getByText('共 2 段台词')).toBeVisible()
 const projectsBefore=api.state.projects.length

 // 未保存修改时禁用且不发送 dub_start。
 await section.getByLabel('配音项目备注').fill('先改一下备注')
 await expect(section.getByText('有未保存修改',{exact:true})).toBeVisible()
 await expect(generate).toBeDisabled()
 await expect(section.getByText('请先保存配音项目后再生成配音')).toBeVisible()
 expect(api.voiceRequests.filter(item=>item.action==='dub_start')).toEqual([])
 await section.getByLabel('配音项目备注').fill('旧视频作品迁移的试音')
 await expect(generate).toBeEnabled()

 await generate.click()
 await expect.poll(()=>api.voiceRequests.filter(item=>item.action==='dub_start').length).toBe(1)
 const start=api.voiceRequests.find(item=>item.action==='dub_start')
 expect(start).toEqual({
  action:'dub_start',scope:'voiceProject',projectId:MIGRATED_ID,
  lines:[{speaker:'孙悟空',text:'师父，俺老孙来也。'},{speaker:'旁白',text:'夜色渐深。'}],
  cast:[
   {speaker:'孙悟空',roleId:'origin86_1797613519095',name:'孙悟空',version:'1.0.0'},
   {speaker:'旁白',roleId:'narrator_one',name:'古诗旁白',version:'1.0.0',profileId:PROFILE_ID,profileRevision:1},
  ],
 })
 await expect.poll(()=>api.voiceRequests.filter(item=>item.action==='job').length).toBe(1)
 expect(api.voiceRequests.find(item=>item.action==='job')).toEqual({action:'job',id:'job_vp_1'})
 await expect.poll(()=>api.voiceRequests.filter(item=>item.action==='dub_list').length).toBe(2)
 await expect(section.getByText('配音已生成').first()).toBeVisible()
 expect(api.commandRequests).toEqual([])
 expect(api.state.projects.length).toBe(projectsBefore)
 expect(api.state.projects.some(item=>item.title.includes('配音'))).toBe(false)
 expect(api.state.assets.length).toBe(0)
 await expect(page.getByRole('button',{name:'加入作品素材'})).toHaveCount(0)
 expect(api.unexpected).toEqual([])
})

test('缺少选角或未配置 MiMo 时禁用生成配音并提示缺失说话人',async({page})=>{
 const missingCastProject=makeProject({
  id:'vp_missing_cast',title:'缺选角项目',script:'孙悟空：师父。\n唐僧：悟空。',
  cast:[{speaker:'孙悟空',roleId:'origin86_1797613519095',name:'孙悟空',version:'1.0.0'}],
 })
 const api=await installMock(page,{mimoConfigured:false,projects:[missingCastProject]})
 await openVoice(page,`?voiceProjectId=${missingCastProject.id}`)
 const section=projectsSection(page)
 await expect(section.getByLabel('配音项目名称')).toHaveValue('缺选角项目')
 await expect(section.getByRole('alert').filter({hasText:'尚未选角：唐僧'})).toBeVisible()
 await expect(section.getByText('MiMo 尚未配置')).toBeVisible()
 await expect(section.getByRole('button',{name:'生成配音'})).toBeDisabled()
 expect(api.voiceRequests.filter(item=>item.action==='dub_start')).toEqual([])
 expect(api.commandRequests).toEqual([])
})

test('视频作品联动区域保留 N28 交付说明且不因配音项目增加 dub_list 调用',async({page})=>{
 const api=await installMock(page)
 await openVoice(page,'?projectId=sample_focus&node=N28')
 await expect.poll(()=>api.voiceRequests.filter(item=>item.action==='list').length).toBe(1)
 await expect.poll(()=>api.voiceRequests.filter(item=>item.action==='dub_list').length).toBe(1)
 expect(api.voiceRequests.find(item=>item.action==='dub_list')).toEqual({action:'dub_list',projectId:'sample_focus'})
 await expect(page.getByText('这是给视频作品 N28 交付用的联动区域；纯试音或配音请使用上方「配音项目」，不要为此新建视频作品。')).toBeVisible()
 await expect(page.getByText('以下为视频作品交付用的联动区域（N23/N27/N28）：纯试音或配音请使用上方「配音项目」，不要为此新建视频作品。')).toBeVisible()
 const casting=page.locator('section').filter({has:page.getByRole('heading',{name:'为作品选角',exact:true})})
 await expect(casting.locator('select')).toHaveValue('sample_focus')
 const videoOptionTexts=(await casting.locator('select option').allTextContents()).join('|')
 expect(videoOptionTexts).toContain('把时间，留给重要的事')
 expect(videoOptionTexts).toContain('普通人的 AI 使用手册')
 expect(videoOptionTexts).toContain('一个人的工作室')
 expect(videoOptionTexts).not.toContain('花果山 · 孙悟空试音')
 expect(api.commandRequests).toEqual([])
 expect(api.voiceRequests.some(item=>item.action==='dub_start')).toBe(false)
 expect(api.unexpected).toEqual([])
})


test('窄屏下配音项目内容与试听播放器不横向溢出',async({page})=>{
 await page.setViewportSize({width:320,height:844})
 const api=await installMock(page)
 await openVoice(page,`?voiceProjectId=${MIGRATED_ID}`)
 const section=projectsSection(page)
 await expect(section.getByLabel('配音项目名称')).toBeVisible()
 await expect(section.locator('.voice-take')).toHaveCount(5)
 await section.getByRole('button',{name:'试听完整音轨'}).click()
 await expect(section.locator('.voice-player audio')).toHaveAttribute('src',/^blob:/)
 expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth)).toBe(true)
 expect(api.unexpected).toEqual([])
})
