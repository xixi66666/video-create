import {test,expect,type Locator,type Page,type Route} from '@playwright/test'
import fs from 'node:fs'
import {initialState,type Catalog} from '../src/lib/domain'

const catalog=JSON.parse(fs.readFileSync(new URL('../src/data/catalog.json',import.meta.url),'utf8')) as Catalog

interface SampleFixture{file:string;createdAt?:string}
interface RoleFixture{id:string;name:string;version:string|null;selected:number|null;clips:{start:number;end:number}[];samples:SampleFixture[]}

const ROLES:RoleFixture[]=[
 {id:'mock_voice_mist',name:'晨雾旁白',version:'1.0.0',selected:1,clips:[{start:0,end:2}],samples:[]},
 {id:'mock_voice_pine',name:'松风少年',version:'1.0.0',selected:1,clips:[{start:0,end:2}],samples:[]},
 {id:'mock_voice_moon',name:'月港少女',version:'1.0.0',selected:1,clips:[{start:0,end:2}],samples:[]},
 {id:'mock_voice_frost',name:'霜林老者',version:'1.0.0',selected:1,clips:[{start:0,end:2}],samples:[]},
 {id:'mock_voice_tide',name:'潮汐女声',version:'1.0.0',selected:1,clips:[{start:0,end:2}],samples:[]},
 {id:'mock_voice_bamboo',name:'竹影书生',version:'1.0.0',selected:1,clips:[{start:0,end:2}],samples:[]},
 {id:'mock_voice_star',name:'星野旅人',version:'1.0.0',selected:1,clips:[{start:0,end:2}],samples:[]},
 {id:'mock_voice_cloud',name:'云岫琴师',version:'1.0.0',selected:1,clips:[{start:0,end:2}],samples:[]},
]
const FIRST_ROLE=ROLES[0]
const KEYBOARD_ROLE=ROLES[2]
const MOBILE_ROLE=ROLES[4]

const SYNTH_SAMPLE_FILE='studio-synth-pcm.wav'
const SYNTH_SAMPLE_CREATED_AT='2026-12-19T09:00:00.000Z'
const WAVEFORM_ROLES:RoleFixture[]=ROLES.map((role,index)=>index===0
 ? {...role,samples:[{file:SYNTH_SAMPLE_FILE,createdAt:SYNTH_SAMPLE_CREATED_AT}]}
 : {...role})

function makeSyntheticPcmWavBase64():string{
 const sampleRate=16000,durationSeconds=3,sampleCount=Math.floor(sampleRate*durationSeconds),dataSize=sampleCount*2
 const buffer=Buffer.alloc(44+dataSize)
 buffer.write('RIFF',0)
 buffer.writeUInt32LE(36+dataSize,4)
 buffer.write('WAVE',8)
 buffer.write('fmt ',12)
 buffer.writeUInt32LE(16,16)
 buffer.writeUInt16LE(1,20)
 buffer.writeUInt16LE(1,22)
 buffer.writeUInt32LE(sampleRate,24)
 buffer.writeUInt32LE(sampleRate*2,28)
 buffer.writeUInt16LE(2,32)
 buffer.writeUInt16LE(16,34)
 buffer.write('data',36)
 buffer.writeUInt32LE(dataSize,40)
 for(let index=0;index<sampleCount;index++){
  const time=index/sampleRate
  const envelope=0.56+0.24*Math.sin(2*Math.PI*1.3*time+0.35)+0.12*Math.sin(2*Math.PI*2.9*time+0.7)
  const carrier=0.62*Math.sin(2*Math.PI*220*time+0.4)+0.28*Math.sin(2*Math.PI*660*time+1.1)
  const sample=Math.max(-1,Math.min(1,carrier*envelope))
  buffer.writeInt16LE(Math.round(sample*18000),44+index*2)
 }
 return buffer.toString('base64')
}
const SYNTH_WAV_BASE64=makeSyntheticPcmWavBase64()

function ok(data:unknown){return {status:200,contentType:'application/json',body:JSON.stringify({data})}}
function fail(route:Route,status:number,message:string){return route.fulfill({status,contentType:'application/json',body:JSON.stringify({message})})}

interface MockedApi{voiceRequests:any[];commandRequests:any[];unexpected:string[];nonLocal:string[]}
interface ApiMockOptions{roles?:RoleFixture[];audioBase64?:string}

async function installApiMock(page:Page,options:ApiMockOptions={}):Promise<MockedApi>{
 const mockedRoles=options.roles??ROLES
 const voiceRequests:any[]=[],commandRequests:any[]=[],unexpected:string[]=[],nonLocal:string[]=[]
 page.on('request',event=>{
  const url=new URL(event.url())
  if((url.protocol==='http:'||url.protocol==='https:')&&!['127.0.0.1','localhost'].includes(url.hostname))nonLocal.push(event.url())
 })
 await page.route('**/api/**',async route=>{
  const request=route.request()
  const url=new URL(request.url())
  if(request.method()==='GET'&&url.pathname==='/api/v1/workspace'){
   await route.fulfill(ok(initialState(catalog)))
   return
  }
  if(request.method()==='GET'&&url.pathname==='/api/v1/agent-runs'){
   await route.fulfill(ok([]))
   return
  }
  if(request.method()==='POST'&&url.pathname==='/api/v1/speech/voice'){
   const body=request.postDataJSON()
   voiceRequests.push(body)
   if(body?.action==='list'){
    await route.fulfill(ok({mimoConfigured:true,storage:'local',roles:mockedRoles}))
    return
   }
   if(body?.action==='audio'&&options.audioBase64){
    await route.fulfill(ok({audioBase64:options.audioBase64}))
    return
   }
   if(body?.action==='dub_list'){
    await route.fulfill(ok({runs:[]}))
    return
   }
   await fail(route,400,'隔离用例禁止该配音动作，不应自动发送')
   return
  }
  if(url.pathname==='/api/v1/commands'){
   commandRequests.push(request.postDataJSON())
   await fail(route,400,'隔离用例禁止写入正式工作区')
   return
  }
  unexpected.push(`${request.method()} ${url.pathname}`)
  await fail(route,404,'隔离用例未登记该接口')
 })
 return {voiceRequests,commandRequests,unexpected,nonLocal}
}

function voiceActions(api:MockedApi,action:string){return api.voiceRequests.filter(item=>item?.action===action)}

function expectNoAutoSpeech(api:MockedApi,allowedActions:string[]){
 expect(api.commandRequests).toEqual([])
 expect(api.unexpected).toEqual([])
 expect(api.nonLocal).toEqual([])
 expect(voiceActions(api,'speak')).toEqual([])
 expect(voiceActions(api,'audio')).toEqual([])
 for(const request of api.voiceRequests)expect(allowedActions).toContain(request?.action)
}

async function waitVoiceReady(page:Page){
 await expect(page.locator('.workspace-note')).toContainText('远端存储已连接')
 await expect(page.getByRole('heading',{name:'配音工作台',exact:true})).toBeVisible()
 const audition=page.getByTestId('voice-audition')
 await expect(audition).toBeVisible()
 await expect(audition.getByRole('button',{name:'生成试听',exact:true})).toBeEnabled()
 return audition
}

async function openVoice(page:Page){
 await page.goto('/voice')
 return waitVoiceReady(page)
}

async function openFromProject(page:Page){
 await page.goto('/projects/sample_focus?node=N28')
 await expect(page.locator('.workspace-note')).toContainText('远端存储已连接')
 await expect(page.locator('.node-id')).toHaveText('N28')
 const link=page.locator('.workspace-heading .heading-actions').getByRole('link',{name:'配音工作台',exact:true})
 await expect(link).toBeVisible()
 await link.click()
 await expect.poll(()=>{
  const url=new URL(page.url())
  return `${url.pathname}|${url.searchParams.get('projectId')}|${url.searchParams.get('node')}`
 }).toBe('/voice|sample_focus|N28')
 return waitVoiceReady(page)
}

function roleButton(library:Locator,role:RoleFixture){
 return library.getByRole('button',{name:new RegExp(role.name)})
}

async function expectGenerateInFirstScreen(page:Page,generate:Locator){
 const viewport=page.viewportSize()
 expect(viewport).not.toBeNull()
 if(!viewport)return
 await expect(generate).toBeVisible()
 await expect(generate).toBeEnabled()
 const box=await generate.boundingBox()
 expect(box,'生成试听应有可见布局盒').not.toBeNull()
 if(!box)return
 expect(box.x).toBeGreaterThanOrEqual(0)
 expect(box.y).toBeGreaterThanOrEqual(0)
 expect(box.x+box.width).toBeLessThanOrEqual(viewport.width+0.5)
 expect(box.y+box.height).toBeLessThanOrEqual(viewport.height+0.5)
 const hits=await generate.evaluate(el=>{
  const rect=el.getBoundingClientRect()
  const inset=Math.min(6,Math.max(0,rect.width/4))
  const points=[[rect.left+inset,rect.top+rect.height/2],[rect.left+rect.width/2,rect.top+rect.height/2],[rect.right-inset,rect.top+rect.height/2]]
  return points.map(([x,y])=>{
   if(x<0||y<0||x>=window.innerWidth||y>=window.innerHeight)return false
   const target=document.elementFromPoint(x,y)
   return !!target&&(target===el||el.contains(target))
  })
 })
 expect(hits,'首屏生成试听不能被裁切或遮挡').toEqual([true,true,true])
}

async function expectNoHorizontalOverflow(page:Page){
 expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth)).toBe(true)
}

test('桌面 1366x850 从作品打开首屏可见生成试听，角色搜索过滤、清空保留选中且键盘选择不自动试听',async({page})=>{
 await page.setViewportSize({width:1366,height:850})
 const api=await installApiMock(page)
 const audition=await openFromProject(page)
 await page.evaluate(()=>window.scrollTo(0,0))
 await page.waitForTimeout(250)
 const generate=audition.getByRole('button',{name:'生成试听',exact:true})
 await expectGenerateInFirstScreen(page,generate)
 await expectNoHorizontalOverflow(page)
 await expect.poll(()=>voiceActions(api,'list').length).toBe(1)
 await expect.poll(()=>voiceActions(api,'dub_list').length).toBe(1)

 const library=page.locator('aside.voice-library')
 await expect(library).toBeVisible()
 for(const role of ROLES)await expect(roleButton(library,role)).toBeVisible()
 await expect(audition).toContainText(FIRST_ROLE.name)
 await expect(page.getByRole('heading',{name:FIRST_ROLE.name,exact:true})).toBeVisible()

 const search=page.getByLabel('搜索声音角色',{exact:true})
 await expect(search).toBeVisible()
 const requestsAtReady=api.voiceRequests.length

 await search.fill('松风')
 await expect(roleButton(library,ROLES[1])).toBeVisible()
 for(const role of ROLES.filter(item=>item.id!==ROLES[1].id))await expect(roleButton(library,role)).toBeHidden()
 await expect(audition).toContainText(FIRST_ROLE.name)

 await search.fill('')
 for(const role of ROLES)await expect(roleButton(library,role)).toBeVisible()
 await expect(audition).toContainText(FIRST_ROLE.name)
 await expect(page.getByRole('heading',{name:FIRST_ROLE.name,exact:true})).toBeVisible()

 await search.fill('月港')
 await expect(roleButton(library,KEYBOARD_ROLE)).toBeVisible()
 await search.press('ArrowDown')
 await search.press('Enter')
 await expect(audition).toContainText(KEYBOARD_ROLE.name)
 await expect(page.getByRole('heading',{name:KEYBOARD_ROLE.name,exact:true})).toBeVisible()

 await search.fill('')
 for(const role of ROLES)await expect(roleButton(library,role)).toBeVisible()
 await expect(audition).toContainText(KEYBOARD_ROLE.name)
 await expect(page.getByRole('heading',{name:KEYBOARD_ROLE.name,exact:true})).toBeVisible()
 await expect(audition.getByTestId('audition-player')).toHaveCount(0)
 expect(api.voiceRequests.length).toBe(requestsAtReady)
 await page.waitForTimeout(150)
 expectNoAutoSpeech(api,['list','dub_list'])
})

for(const width of [390,320]){
 test(`手机 ${width}x844 默认折叠角色列表且切换选择不自动试听、不横向溢出`,async({page})=>{
  await page.setViewportSize({width,height:844})
  const api=await installApiMock(page)
  const audition=await openVoice(page)
  await expectNoHorizontalOverflow(page)

  const toggle=page.getByRole('button',{name:'切换声音角色',exact:true})
  await expect(toggle).toBeVisible()
  await expect(toggle).toHaveAttribute('aria-expanded','false')
  const search=page.getByLabel('搜索声音角色',{exact:true})
  const library=page.locator('aside.voice-library')
  await expect(search).toBeHidden()
  for(const role of ROLES)await expect(roleButton(library,role)).toBeHidden()

  await toggle.click()
  await expect(toggle).toHaveAttribute('aria-expanded','true')
  await expect(search).toBeVisible()
  for(const role of ROLES)await expect(roleButton(library,role)).toBeVisible()
  await expectNoHorizontalOverflow(page)
  const box=await library.boundingBox()
  expect(box,'展开的声音角色面板应有可见布局盒').not.toBeNull()
  if(box){
   expect(box.x).toBeGreaterThanOrEqual(-0.5)
   expect(box.x+box.width).toBeLessThanOrEqual(width+0.5)
  }

  await roleButton(library,MOBILE_ROLE).click()
  await expect(audition).toContainText(MOBILE_ROLE.name)
  await expect(page.getByRole('heading',{name:MOBILE_ROLE.name,exact:true})).toBeVisible()
  await expectNoHorizontalOverflow(page)
  await expect(audition.getByTestId('audition-player')).toHaveCount(0)
  await page.waitForTimeout(150)
  expect(api.voiceRequests).toHaveLength(1)
  expect(api.voiceRequests[0]?.action).toBe('list')
  expectNoAutoSpeech(api,['list'])
 })
}

const WAVE_PIXEL_TOLERANCE=2

interface Box{left:number;right:number;top:number;bottom:number;width:number;height:number;centerX:number;centerY:number}
interface WaveformGeometry{wave:Box|null;progress:Box|null;track:Box|null;head:Box|null;baseBars:Box[];fillBars:Box[];fallback:boolean}

async function installAudioContextProbe(page:Page){
 await page.addInitScript(()=>{
  const state={created:0,closed:0}
  ;(window as unknown as {__voiceStudioAudioProbe?:{created:number;closed:number}}).__voiceStudioAudioProbe=state
  const Native=window.AudioContext
  if(!Native)return
  class TrackedAudioContext extends Native{
   constructor(contextOptions?:AudioContextOptions){
    super(contextOptions)
    state.created+=1
   }
   close(){
    state.closed+=1
    return super.close()
   }
  }
  ;(window as unknown as {AudioContext:typeof AudioContext}).AudioContext=TrackedAudioContext
 })
}

async function readAudioProbe(page:Page){
 return page.evaluate(()=>{
  const state=(window as unknown as {__voiceStudioAudioProbe?:{created:number;closed:number}}).__voiceStudioAudioProbe
  return state?{created:state.created,closed:state.closed}:{created:0,closed:0}
 })
}

async function readWaveformGeometry(audition:Locator):Promise<WaveformGeometry>{
 return audition.evaluate((root):WaveformGeometry=>{
  const rectOf=(el:Element):Box=>{
   const rect=el.getBoundingClientRect()
   return {left:rect.left,right:rect.right,top:rect.top,bottom:rect.bottom,width:rect.width,height:rect.height,centerX:rect.left+rect.width/2,centerY:rect.top+rect.height/2}
  }
  const boxOf=(selector:string):Box|null=>{
   const el=root.querySelector(selector)
   return el?rectOf(el):null
  }
  const barsOf=(selector:string):Box[]=>Array.from(root.querySelectorAll(selector)).map(rectOf)
  return {
   wave:boxOf('.va-wave'),
   progress:boxOf('.va-progress'),
   track:boxOf('.aw-track'),
   head:boxOf('.aw-head'),
   baseBars:barsOf('.aw-base i'),
   fillBars:barsOf('.aw-fill i'),
   fallback:!!root.querySelector('.aw-fallback'),
  }
 })
}

async function expectWaveformAligned(audition:Locator,viewportWidth:number){
 await expect.poll(async()=>{
  const geometry=await readWaveformGeometry(audition)
  if(geometry.fallback||!geometry.wave||!geometry.track||geometry.baseBars.length<2)return false
  const first=geometry.baseBars[0],last=geometry.baseBars[geometry.baseBars.length-1]
  return Math.abs(first.left-geometry.track.left)<=WAVE_PIXEL_TOLERANCE
   &&Math.abs(last.right-geometry.track.right)<=WAVE_PIXEL_TOLERANCE
   &&geometry.wave.left>=-WAVE_PIXEL_TOLERANCE
   &&geometry.wave.right<=viewportWidth+WAVE_PIXEL_TOLERANCE
 },{timeout:5000}).toBe(true)
 const geometry=await readWaveformGeometry(audition)
 expect(geometry.fallback,'应显示真实解码音柱而非回退进度条').toBe(false)
 expect(geometry.wave).not.toBeNull()
 expect(geometry.progress).not.toBeNull()
 expect(geometry.track).not.toBeNull()
 if(!geometry.wave||!geometry.progress||!geometry.track)return
 const first=geometry.baseBars[0],last=geometry.baseBars[geometry.baseBars.length-1]
 expect(geometry.baseBars.length).toBeGreaterThanOrEqual(16)
 expect(geometry.fillBars.length).toBe(geometry.baseBars.length)
 expect(first.width).toBeGreaterThan(0)
 expect(last.width).toBeGreaterThan(0)
 expect(first.height).toBeGreaterThan(1)
 expect(last.height).toBeGreaterThan(1)
 expect(new Set(geometry.baseBars.map(bar=>Math.round(bar.height*10)/10)).size).toBeGreaterThan(1)
 expect(Math.abs(first.left-geometry.track.left)).toBeLessThanOrEqual(WAVE_PIXEL_TOLERANCE)
 expect(Math.abs(last.right-geometry.track.right)).toBeLessThanOrEqual(WAVE_PIXEL_TOLERANCE)
 expect(geometry.track.left).toBeGreaterThanOrEqual(geometry.wave.left-WAVE_PIXEL_TOLERANCE)
 expect(geometry.track.right).toBeLessThanOrEqual(geometry.wave.right+WAVE_PIXEL_TOLERANCE)
 expect(geometry.track.width).toBeGreaterThanOrEqual(geometry.progress.width*0.88)
 const leftGap=geometry.track.left-geometry.progress.left
 const rightGap=geometry.progress.right-geometry.track.right
 expect(leftGap).toBeGreaterThanOrEqual(-WAVE_PIXEL_TOLERANCE)
 expect(rightGap).toBeGreaterThanOrEqual(-WAVE_PIXEL_TOLERANCE)
 expect(Math.abs(leftGap-rightGap)).toBeLessThanOrEqual(WAVE_PIXEL_TOLERANCE)
}

async function expectPlayheadCenteredAtHalf(audition:Locator){
 await expect.poll(async()=>{
  const geometry=await readWaveformGeometry(audition)
  if(!geometry.head||!geometry.track||!geometry.progress||!geometry.wave)return 999
  return Math.max(
   Math.abs(geometry.head.centerX-geometry.track.centerX),
   Math.abs(geometry.head.centerX-geometry.progress.centerX),
   Math.abs(geometry.head.centerX-geometry.wave.centerX),
  )
 },{timeout:5000}).toBeLessThanOrEqual(WAVE_PIXEL_TOLERANCE)
 const geometry=await readWaveformGeometry(audition)
 expect(geometry.head).not.toBeNull()
 if(!geometry.head||!geometry.track)return
 expect(geometry.head.width).toBeGreaterThan(0)
 expect(geometry.head.height).toBeGreaterThan(0)
 expect(geometry.head.left).toBeGreaterThanOrEqual(geometry.track.left-WAVE_PIXEL_TOLERANCE)
 expect(geometry.head.right).toBeLessThanOrEqual(geometry.track.right+WAVE_PIXEL_TOLERANCE)
}

async function pauseAndSeekHalf(page:Page,audition:Locator){
 const player=audition.getByTestId('audition-player')
 const playPause=audition.getByRole('button',{name:/^(播放试听|暂停试听)$/})
 await page.waitForTimeout(120)
 if(await playPause.getAttribute('aria-label')==='暂停试听'){
  await playPause.click()
  await expect(playPause).toHaveAttribute('aria-label','播放试听')
 }
 await player.evaluate(el=>{(el as HTMLAudioElement).pause()})
 await page.waitForTimeout(80)
 await expect.poll(async()=>player.evaluate(el=>(el as HTMLAudioElement).paused),{timeout:5000}).toBe(true)
 const slider=audition.getByRole('slider',{name:'试听进度'})
 await expect(slider).toBeEnabled()
 const max=Number(await slider.getAttribute('max'))
 expect(max).toBeGreaterThan(0)
 await slider.evaluate((el,value)=>{
  const input=el as HTMLInputElement
  input.value=String(value)
  input.dispatchEvent(new Event('input',{bubbles:true}))
 },max/2)
 await expect.poll(async()=>Math.abs(Number(await slider.inputValue())-max/2)).toBeLessThanOrEqual(0.02)
 await expect.poll(async()=>player.evaluate(el=>{
  const audio=el as HTMLAudioElement
  return audio.paused&&Number.isFinite(audio.duration)&&audio.duration>0&&Math.abs(audio.currentTime-audio.duration/2)<=Math.max(0.05,audio.duration*0.02)
 })).toBe(true)
 await expectPlayheadCenteredAtHalf(audition)
}

test('合成 PCM 波形音柱与轨道对齐，暂停 50% 播放指针居中且切角色释放资源',async({page})=>{
 test.setTimeout(60000)
 await page.setViewportSize({width:1366,height:850})
 await installAudioContextProbe(page)
 const api=await installApiMock(page,{roles:WAVEFORM_ROLES,audioBase64:SYNTH_WAV_BASE64})
 const audition=await openVoice(page)
 const history=audition.getByTestId('audition-history')
 await expect(history.getByRole('button')).toHaveCount(1)
 expect(voiceActions(api,'audio')).toEqual([])
 expect(voiceActions(api,'speak')).toEqual([])
 await history.getByRole('button').first().click()

 const player=audition.getByTestId('audition-player')
 await expect(player).toBeAttached()
 await expect(player).toHaveAttribute('src',/^blob:/)
 await expect(audition.locator('audio')).toHaveCount(1)
 await expect(audition.locator('.aw-fallback')).toHaveCount(0)
 await expect(audition.locator('.aw-track')).toBeVisible()
 await expect.poll(async()=>audition.locator('.aw-base i').count()).toBeGreaterThan(1)
 await expect.poll(async()=>player.evaluate(el=>{
  const audio=el as HTMLAudioElement
  return Number.isFinite(audio.duration)&&audio.duration>0
 })).toBe(true)
 await expect.poll(async()=>audition.locator('.va-wave').isVisible()).toBe(true)
 expect(voiceActions(api,'list')).toHaveLength(1)
 expect(voiceActions(api,'audio')).toEqual([{action:'audio',role:ROLES[0].id,kind:'sample',name:SYNTH_SAMPLE_FILE}])
 expect(voiceActions(api,'speak')).toEqual([])

 await expectWaveformAligned(audition,1366)
 await pauseAndSeekHalf(page,audition)
 await expectWaveformAligned(audition,1366)

 const oldSrc=await player.getAttribute('src')
 expect(oldSrc).toMatch(/^blob:/)
 await page.setViewportSize({width:320,height:844})
 expect(page.viewportSize()?.width).toBe(320)
 await expectNoHorizontalOverflow(page)
 await expect.poll(async()=>{
  const geometry=await readWaveformGeometry(audition)
  return !!geometry.wave&&geometry.wave.width>0&&geometry.wave.right<=320+WAVE_PIXEL_TOLERANCE
 }).toBe(true)
 await expectWaveformAligned(audition,320)
 await expectPlayheadCenteredAtHalf(audition)
 await expect.poll(async()=>player.evaluate(el=>(el as HTMLAudioElement).paused)).toBe(true)

 const toggle=page.getByRole('button',{name:'切换声音角色',exact:true})
 await expect(toggle).toBeVisible()
 await toggle.click()
 const library=page.locator('aside.voice-library')
 const nextRole=roleButton(library,ROLES[1])
 await expect(nextRole).toBeVisible()
 await nextRole.click()
 await expect(audition).toContainText(ROLES[1].name)
 await expect(page.getByRole('heading',{name:ROLES[1].name,exact:true})).toBeVisible()
 await expect(audition.locator('.va-result')).toHaveCount(0)
 await expect(audition.locator('audio')).toHaveCount(0)
 await expect(audition.locator('.aw-track')).toHaveCount(0)
 await expect(audition.locator('.aw-head')).toHaveCount(0)
 await expect(audition.locator('.aw-fallback')).toHaveCount(0)
 const revoked=await page.evaluate(async url=>{
  try{await fetch(url);return false}catch{return true}
 },oldSrc as string)
 expect(revoked).toBe(true)
 await expect.poll(async()=>{
  const probe=await readAudioProbe(page)
  return probe.created>=1&&probe.closed>=probe.created
 },{timeout:5000}).toBe(true)
 expect(api.voiceRequests).toHaveLength(2)
 expect(voiceActions(api,'list')).toHaveLength(1)
 expect(voiceActions(api,'audio')).toEqual([{action:'audio',role:ROLES[0].id,kind:'sample',name:SYNTH_SAMPLE_FILE}])
 expect(voiceActions(api,'speak')).toEqual([])
 expect(api.commandRequests).toEqual([])
 expect(api.unexpected).toEqual([])
 expect(api.nonLocal).toEqual([])
})
