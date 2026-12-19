import {test,expect,type Locator,type Page,type Route} from '@playwright/test'
import fs from 'node:fs'
import {initialState,type Catalog} from '../src/lib/domain'

const catalog=JSON.parse(fs.readFileSync(new URL('../src/data/catalog.json',import.meta.url),'utf8')) as Catalog
const ALPHA='mock_voice_alpha',BETA='mock_voice_beta'

interface SampleFixture{file:string;createdAt?:string}
interface RoleFixture{id:string;name:string;version:string|null;selected:number|null;clips:{start:number;end:number}[];samples:SampleFixture[]}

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

function ok(data:unknown){return {status:200,contentType:'application/json',body:JSON.stringify({data})}}
function fail(route:Route,status:number,message:string){return route.fulfill({status,contentType:'application/json',body:JSON.stringify({message})})}
function replyList(route:Route,roles:RoleFixture[]){return route.fulfill(ok({mimoConfigured:true,storage:'local',roles}))}
function replyAudio(route:Route){return route.fulfill(ok({audioBase64:WAV_BASE64}))}

function roleFixture(overrides:Partial<RoleFixture>&{id:string;name:string}):RoleFixture{
 return {version:'1.0.0',selected:1,clips:[{start:0,end:2}],samples:[],...overrides}
}

interface MockedApi{voiceRequests:any[];commandRequests:any[];unexpected:string[];nonLocal:string[]}

async function installApiMock(page:Page,onVoice:(body:any,route:Route)=>Promise<void>|void):Promise<MockedApi>{
 const voiceRequests:any[]=[],commandRequests:any[]=[],unexpected:string[]=[],nonLocal:string[]=[]
 page.on('request',event=>{
  const url=new URL(event.url())
  if((url.protocol==='http:'||url.protocol==='https:')&&!['127.0.0.1','localhost'].includes(url.hostname))nonLocal.push(event.url())
 })
 await page.route(/\/api\/v1\//,async route=>{
  const request=route.request()
  const url=new URL(request.url())
  if(request.method()==='GET'&&url.pathname==='/api/v1/workspace'){
   await route.fulfill(ok(initialState(catalog)))
   return
  }
  if(request.method()==='POST'&&url.pathname==='/api/v1/speech/voice'){
   const body=request.postDataJSON()
   voiceRequests.push(body)
   await onVoice(body,route)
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

async function openVoice(page:Page){
 await page.goto('/voice')
 await expect(page.locator('.workspace-note')).toContainText('远端存储已连接')
 await expect(page.getByRole('heading',{name:'配音工作台',exact:true})).toBeVisible()
 const audition=page.getByTestId('voice-audition')
 await expect(audition).toBeVisible()
 return audition
}

function voiceActions(api:MockedApi,action:string){return api.voiceRequests.filter(item=>item?.action===action)}

async function expectPlayerReady(audition:Locator){
 const player=audition.getByTestId('audition-player')
 await expect(player).toBeAttached()
 await expect(player).toHaveAttribute('src',/^blob:/,{timeout:10000})
 await expect(audition.getByRole('button',{name:/^(播放试听|暂停试听)$/})).toBeVisible()
 await expect(audition.getByRole('slider',{name:'试听进度'})).toBeVisible()
 const download=audition.getByRole('link',{name:/下载/})
 await expect(download).toBeVisible()
 await expect(download).toHaveAttribute('href',/^blob:/)
 await expect(download).toHaveAttribute('download',/\.wav$/)
}

function expectClean(api:MockedApi,allowedActions:string[]){
 expect(api.commandRequests).toEqual([])
 expect(api.unexpected).toEqual([])
 expect(api.nonLocal).toEqual([])
 for(const request of api.voiceRequests)expect(allowedActions).toContain(request.action)
}

test('试听原地进度、快速重复点击只提交一次 speak，done 按 sampleFile 取音并显示播放控件',async({page})=>{
 test.setTimeout(60000)
 const alpha=roleFixture({id:ALPHA,name:'模拟角色甲',samples:[{file:'old-a.wav',createdAt:'2026-12-18T01:00:00.000Z'}]})
 let listCalls=0,releaseSpeak!:()=>void
 const speakGate=new Promise<void>(resolve=>{releaseSpeak=resolve})
 const api=await installApiMock(page,async(body,route)=>{
  if(body.action==='list'){
   listCalls++
   const samples=listCalls===1?alpha.samples:[
    {file:'other-newer.wav',createdAt:'2026-12-19T05:00:00.000Z'},
    {file:'job-a-real.wav',createdAt:'2026-12-19T04:00:00.000Z'},
    ...alpha.samples,
   ]
   await replyList(route,[{...alpha,samples}])
   return
  }
  if(body.action==='speak'){
   await speakGate
   await route.fulfill(ok({id:'job-happy',role:ALPHA,status:'queued',message:'模拟合成排队中'}))
   return
  }
  if(body.action==='job'){
   await route.fulfill(ok({id:body.id,role:ALPHA,status:'done',message:'试听生成完成',sampleFile:'job-a-real.wav'}))
   return
  }
  if(body.action==='audio'){await replyAudio(route);return}
  await fail(route,400,'隔离用例未登记该声音动作')
 })
 const audition=await openVoice(page)
 const generate=audition.getByRole('button',{name:'生成试听',exact:true})
 await expect(generate).toBeEnabled()
 await audition.getByLabel('试听台词').fill('这是一次全新的试听台词。')
 await audition.getByLabel('语气与读法').fill('模拟平静语气')
 await generate.evaluate(node=>{const button=node as HTMLButtonElement;button.click();button.click()})
 await expect.poll(()=>voiceActions(api,'speak').length).toBe(1)
 await expect(generate).toBeDisabled()
 await expect(generate).toHaveAttribute('aria-busy','true')
 await expect(audition.getByRole('status')).toBeVisible()
 await page.waitForTimeout(150)
 expect(voiceActions(api,'speak')).toHaveLength(1)
 releaseSpeak()
 await expect(audition.getByRole('status')).toContainText('模拟合成排队中')
 await expectPlayerReady(audition)
 expect(voiceActions(api,'speak')).toEqual([{action:'speak',role:ALPHA,text:'这是一次全新的试听台词。',style:'模拟平静语气'}])
 expect(voiceActions(api,'audio')).toEqual([{action:'audio',role:ALPHA,kind:'sample',name:'job-a-real.wav'}])
 expect(listCalls).toBe(2)
 const history=audition.getByTestId('audition-history')
 await expect(history.getByRole('button')).toHaveCount(3)
 await expect(history.getByRole('button').nth(1)).toContainText('这是一次全新的试听台词。')
 await expect(generate).toBeEnabled()
 await expect(audition.getByRole('alert')).toHaveCount(0)
 expectClean(api,['list','speak','job','audio'])
})

test('历史回放直接读取已有样本，不重新提交付费 speak 请求',async({page})=>{
 const alpha=roleFixture({id:ALPHA,name:'模拟角色甲',samples:[
  {file:'newest.wav',createdAt:'2026-12-19T08:00:00.000Z'},
  {file:'older.wav',createdAt:'2026-12-18T08:00:00.000Z'},
 ]})
 const api=await installApiMock(page,async(body,route)=>{
  if(body.action==='list'){await replyList(route,[alpha]);return}
  if(body.action==='audio'){await replyAudio(route);return}
  await fail(route,400,'隔离用例不应发送该声音动作')
 })
 const audition=await openVoice(page)
 const history=audition.getByTestId('audition-history')
 await expect(history.getByRole('button')).toHaveCount(2)
 await history.getByRole('button').nth(0).click()
 await expectPlayerReady(audition)
 expect(voiceActions(api,'audio')).toEqual([{action:'audio',role:ALPHA,kind:'sample',name:'newest.wav'}])
 expect(voiceActions(api,'speak')).toEqual([])
 await history.getByRole('button').nth(1).click()
 await expect.poll(()=>voiceActions(api,'audio').length).toBe(2)
 await expectPlayerReady(audition)
 expect(voiceActions(api,'audio')[1]).toEqual({action:'audio',role:ALPHA,kind:'sample',name:'older.wav'})
 await history.getByRole('button').nth(1).click()
 await page.waitForTimeout(150)
 expect(voiceActions(api,'audio')).toHaveLength(2)
 expect(voiceActions(api,'speak')).toEqual([])
 await expect(audition.getByRole('alert')).toHaveCount(0)
 expectClean(api,['list','audio'])
})

test('旧服务缺少 sampleFile 与 createdAt 时按唯一新增样本兼容定位并播放',async({page})=>{
 test.setTimeout(60000)
 const legacy=roleFixture({id:ALPHA,name:'模拟旧服务角色',samples:[{file:'a-old.wav'}]})
 let listCalls=0
 const api=await installApiMock(page,async(body,route)=>{
  if(body.action==='list'){
   listCalls++
   const role=listCalls===1?legacy:{...legacy,samples:[{file:'a-old.wav'},{file:'z-new.wav'}]}
   await replyList(route,[role])
   return
  }
  if(body.action==='speak'){
   await route.fulfill(ok({id:'legacy-job',role:ALPHA,status:'queued',message:'等待处理'}))
   return
  }
  if(body.action==='job'){
   await route.fulfill(ok({id:body.id,role:ALPHA,status:'done',message:'处理完成'}))
   return
  }
  if(body.action==='audio'){await replyAudio(route);return}
  await fail(route,400,'隔离用例未登记该声音动作')
 })
 const audition=await openVoice(page)
 const history=audition.getByTestId('audition-history')
 await expect(history.getByRole('button')).toHaveCount(1)
 await audition.getByRole('button',{name:'生成试听',exact:true}).click()
 await expectPlayerReady(audition)
 expect(voiceActions(api,'audio')).toEqual([{action:'audio',role:ALPHA,kind:'sample',name:'z-new.wav'}])
 expect(voiceActions(api,'speak')).toHaveLength(1)
 expect(listCalls).toBe(2)
 await expect(history.getByRole('button')).toHaveCount(2)
 await expect(audition.getByRole('alert')).toHaveCount(0)
 expectClean(api,['list','speak','job','audio'])
})

test('试听失败与音频读取失败均可原地恢复，重试不重复提交 speak',async({page})=>{
 test.setTimeout(60000)
 let listCalls=0
 const api=await installApiMock(page,async(body,route)=>{
  if(body.action==='list'){
   listCalls++
   const samples=listCalls===1?[]:[{file:'recovered.wav',createdAt:'2026-12-19T11:00:00.000Z'}]
   await replyList(route,[roleFixture({id:ALPHA,name:'模拟角色甲',samples})])
   return
  }
  if(body.action==='speak'){
   const count=voiceActions(api,'speak').length
   const id=count===1?'job-fail':'job-recover'
   await route.fulfill(ok({id,role:ALPHA,status:'queued',message:'模拟生成中'}))
   return
  }
  if(body.action==='job'){
   if(body.id==='job-fail')await route.fulfill(ok({id:'job-fail',role:ALPHA,status:'failed',message:'模拟合成失败：参考音频不可用'}))
   else await route.fulfill(ok({id:body.id,role:ALPHA,status:'done',message:'处理完成',sampleFile:'recovered.wav'}))
   return
  }
  if(body.action==='audio'){
   const count=voiceActions(api,'audio').length
   if(count===1)await fail(route,400,'模拟音频读取失败')
   else await replyAudio(route)
   return
  }
  await fail(route,400,'隔离用例未登记该声音动作')
 })
 const audition=await openVoice(page)
 const generate=audition.getByRole('button',{name:'生成试听',exact:true})
 await generate.click()
 await expect(audition.getByRole('status')).toBeVisible()
 await expect(audition.getByRole('alert')).toContainText('模拟合成失败：参考音频不可用',{timeout:10000})
 await expect(generate).toBeEnabled()
 expect(voiceActions(api,'audio')).toHaveLength(0)
 await generate.click()
 await expect(audition.getByRole('alert')).toContainText('模拟音频读取失败',{timeout:10000})
 const retryAudio=audition.getByRole('button',{name:'重试获取音频',exact:true})
 await expect(retryAudio).toBeVisible()
 expect(voiceActions(api,'speak')).toHaveLength(2)
 expect(voiceActions(api,'audio')).toHaveLength(1)
 await retryAudio.click()
 await expectPlayerReady(audition)
 await expect(audition.getByRole('alert')).toHaveCount(0)
 await expect(generate).toBeEnabled()
 expect(voiceActions(api,'speak')).toHaveLength(2)
 expect(voiceActions(api,'audio')).toEqual([
  {action:'audio',role:ALPHA,kind:'sample',name:'recovered.wav'},
  {action:'audio',role:ALPHA,kind:'sample',name:'recovered.wav'},
 ])
 expectClean(api,['list','speak','job','audio'])
})

test('切换角色丢弃在途旧结果，已显示的试听不会留在新角色下',async({page})=>{
 test.setTimeout(60000)
 const alpha=roleFixture({id:ALPHA,name:'模拟角色甲',samples:[]})
 let beta=roleFixture({id:BETA,name:'模拟角色乙',samples:[]})
 let listCalls=0,releaseAlpha!:()=>void,alphaFulfilled=false
 const alphaGate=new Promise<void>(resolve=>{releaseAlpha=resolve})
 const api=await installApiMock(page,async(body,route)=>{
  if(body.action==='list'){
   listCalls++
   await replyList(route,[alpha,beta])
   return
  }
  if(body.action==='speak'){
   if(body.role===ALPHA){
    await alphaGate
    await route.fulfill(ok({id:'job-alpha-late',role:ALPHA,status:'done',message:'处理完成',sampleFile:'late-alpha.wav'}))
    alphaFulfilled=true
    return
   }
   if(body.role===BETA){
    beta={...beta,samples:[{file:'b-done.wav',createdAt:'2026-12-19T10:00:00.000Z'}]}
    await route.fulfill(ok({id:'job-beta',role:BETA,status:'done',message:'处理完成',sampleFile:'b-done.wav'}))
    return
   }
   await fail(route,400,'未知角色不应提交试听')
   return
  }
  if(body.action==='audio'){
   if(body.role===BETA&&body.name==='b-done.wav'){await replyAudio(route);return}
   await fail(route,400,'隔离用例不应读取旧角色音频')
   return
  }
  await fail(route,400,'隔离用例未登记该声音动作')
 })
 const audition=await openVoice(page)
 const generate=audition.getByRole('button',{name:'生成试听',exact:true})
 await expect(audition).toContainText('模拟角色甲')
 await generate.click()
 await expect.poll(()=>voiceActions(api,'speak').length).toBe(1)
 await expect(generate).toBeDisabled()
 await page.locator('aside.voice-library').getByRole('button',{name:/模拟角色乙/}).click()
 await expect(audition).toContainText('模拟角色乙')
 await expect(audition.getByRole('status')).toHaveCount(0)
 await expect(generate).toBeEnabled()
 releaseAlpha()
 await expect.poll(()=>alphaFulfilled).toBe(true)
 await page.waitForTimeout(200)
 expect(voiceActions(api,'speak')).toHaveLength(1)
 expect(voiceActions(api,'audio')).toHaveLength(0)
 expect(listCalls).toBe(1)
 await expect(audition.getByTestId('audition-player')).toHaveCount(0)
 await expect(audition.getByTestId('audition-history').getByRole('button')).toHaveCount(0)
 await expect(audition.getByRole('alert')).toHaveCount(0)
 await generate.click()
 await expectPlayerReady(audition)
 await expect(audition.getByTestId('audition-history').getByRole('button')).toHaveCount(1)
 expect(voiceActions(api,'speak')).toHaveLength(2)
 expect(voiceActions(api,'audio')).toEqual([{action:'audio',role:BETA,kind:'sample',name:'b-done.wav'}])
 await page.locator('aside.voice-library').getByRole('button',{name:/模拟角色甲/}).click()
 await expect(audition).toContainText('模拟角色甲')
 await expect(audition.getByTestId('audition-player')).toHaveCount(0)
 await expect(audition.getByTestId('audition-history').getByRole('button')).toHaveCount(0)
 await expect(audition.getByRole('status')).toHaveCount(0)
 await expect(generate).toBeEnabled()
 expect(voiceActions(api,'speak')).toHaveLength(2)
 expect(voiceActions(api,'audio')).toHaveLength(1)
 expectClean(api,['list','speak','audio'])
})

test('窄屏下试听容器、播放器与历史不产生横向溢出',async({page})=>{
 await page.setViewportSize({width:390,height:844})
 expect(page.viewportSize()?.width).toBe(390)
 const alpha=roleFixture({id:ALPHA,name:'模拟窄屏长角色名称用于验证布局不会横向溢出检查',samples:[
  {file:'mobile-new.wav',createdAt:'2026-12-19T08:00:00.000Z'},
  {file:'mobile-old.wav',createdAt:'2026-12-18T08:00:00.000Z'},
 ]})
 const api=await installApiMock(page,async(body,route)=>{
  if(body.action==='list'){await replyList(route,[alpha]);return}
  if(body.action==='audio'){await replyAudio(route);return}
  await fail(route,400,'隔离用例不应发送该声音动作')
 })
 const audition=await openVoice(page)
 const history=audition.getByTestId('audition-history')
 await expect(history.getByRole('button')).toHaveCount(2)
 await history.getByRole('button').nth(0).click()
 await expectPlayerReady(audition)
 await expect(audition.getByRole('button',{name:'生成试听',exact:true})).toBeVisible()
 expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth)).toBe(true)
 const play=audition.getByRole('button',{name:/^(播放试听|暂停试听)$/})
 const progress=audition.getByRole('slider',{name:'试听进度'})
 const download=audition.getByRole('link',{name:/下载/})
 const player=audition.locator('.va-player')
 async function expectControlsFit(width:number){
  expect(page.viewportSize()?.width).toBe(width)
  await expect(player).toBeVisible()
  await player.evaluate(node=>{node.scrollIntoView({block:'center',inline:'center',behavior:'instant'})})
  await expect.poll(async()=>{
   const box=await player.boundingBox()
   const viewport=page.viewportSize()
   if(!box||!viewport)return false
   const centerY=box.y+box.height/2
   return centerY>=0&&centerY<=viewport.height
  }).toBe(true)
  for(const control of [play,progress,download]){
   await expect(control).toBeVisible()
   const box=await control.boundingBox()
   expect(box,'试听控件应有可见布局盒').not.toBeNull()
   if(!box)continue
   expect(box.width).toBeGreaterThan(0)
   expect(box.height).toBeGreaterThan(0)
   expect(box.x).toBeGreaterThanOrEqual(0)
   expect(box.x+box.width).toBeLessThanOrEqual(width+0.5)
   const hits=await control.evaluate(el=>{
    const rect=el.getBoundingClientRect()
    const inset=Math.min(3,Math.max(0,rect.width/4))
    const y=rect.top+rect.height/2
    return [rect.left+inset,rect.left+rect.width/2,rect.right-inset].map(x=>{
     if(x<0||x>=window.innerWidth||y<0||y>=window.innerHeight)return false
     const target=document.elementFromPoint(x,y)
     return !!target&&(target===el||el.contains(target))
    })
   })
   expect(hits,'试听控件不能被overflow裁剪或其它元素遮挡').toEqual([true,true,true])
  }
  await download.click({trial:true})
 }
 await expectControlsFit(390)
 await page.setViewportSize({width:320,height:844})
 expect(page.viewportSize()?.width).toBe(320)
 await expect(audition).toBeVisible()
 await expect(audition.getByRole('button',{name:'生成试听',exact:true})).toBeVisible()
 expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth)).toBe(true)
 await expectControlsFit(320)
 expectClean(api,['list','audio'])
})
