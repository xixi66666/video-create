import {createHash} from 'node:crypto'
import {test,expect,type APIRequestContext} from '@playwright/test'
import {api,useIsolatedBackend} from './support/isolated-backend'

const commonsLive=process.env.PLAYWRIGHT_EXTERNAL_SERVER==='1'
 && !!process.env.PLAYWRIGHT_TEST_INSTANCE_ID
 && process.env.CREATOR_COMMONS_PORTRAITS_ENABLED==='true'
 && process.env.COMMONS_LIVE_TEST==='1'
const ALLOWED_LICENSES=['CC0 1.0','Public domain']
const PNG_SIGNATURE=Buffer.from([0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a])
const RETRYABLE_EXTERNAL_STATUSES=[502,504]

useIsolatedBackend()

test.beforeEach(()=>{
 test.skip(!commonsLive,'需要隔离后端并设置 CREATOR_COMMONS_PORTRAITS_ENABLED=true 与 COMMONS_LIVE_TEST=1 才运行真实 Commons 联调')
})

function endpoint(path:string):string{
 const base=new URL(api)
 if(base.protocol!=='http:'||base.hostname!=='127.0.0.1'||['5178','8088','8090'].includes(base.port))throw new Error('Commons 真实联调只允许连接隔离的本机 Java API')
 return new URL(path,base).toString()
}

function safeDiagnostic(text:string,limit=600):string{
 const stripped=text
  .replace(/("imageBase64"\s*:\s*")[^"]*"/g,'$1[已省略]')
  .replace(/[A-Za-z0-9+/]{80,}={0,2}/g,'[已省略疑似base64]')
 return stripped.length>limit?stripped.slice(0,limit)+'…':stripped
}

function expectNoImageData(text:string){
 expect(text).not.toContain('"imageBase64"')
 expect(text).not.toMatch(/[A-Za-z0-9+/]{2000,}={0,2}/)
}

async function postVoice(request:APIRequestContext,body:Record<string,unknown>,timeout=90000){
 const response=await request.post(endpoint('/api/v1/speech/voice'),{data:body,timeout})
 const text=await response.text()
 let payload:any
 try{payload=JSON.parse(text)}catch{payload=null}
 return {response,text,payload}
}

async function workspaceData(request:APIRequestContext){
 const response=await request.get(endpoint('/api/v1/workspace'))
 const text=await response.text()
 expect(response.status(),safeDiagnostic(text)).toBe(200)
 return JSON.parse(text).data
}

function validateFetched(fetched:any,candidate:any){
 expect(Object.keys(fetched).sort()).toEqual(['author','imageBase64','license','mime','sha256','sourceUrl','title'])
 expect(fetched.sourceUrl).toBe(candidate.url)
 expect(fetched.sourceUrl).toMatch(/^https:\/\/commons\.wikimedia\.org\/wiki\/File:/)
 expect(fetched.sourceUrl).not.toContain('?')
 expect(fetched.sourceUrl).not.toContain('utm_')
 expect(ALLOWED_LICENSES).toContain(fetched.license)
 expect(fetched.license).toBe(candidate.license)
 expect(['image/jpeg','image/png']).toContain(fetched.mime)
 expect(typeof fetched.title).toBe('string')
 expect(fetched.title.trim().length).toBeGreaterThan(0)
 expect(fetched.title).not.toMatch(/<[a-z]/i)
 expect(typeof fetched.author).toBe('string')
 expect(fetched.author.trim().length).toBeGreaterThan(0)
 expect(fetched.author).not.toMatch(/<[a-z]/i)
 expect(fetched.sha256).toMatch(/^[a-f0-9]{64}$/)
 expect(typeof fetched.imageBase64).toBe('string')
 const base64Valid=/^[A-Za-z0-9+/]+={0,2}$/.test(fetched.imageBase64)
 expect(base64Valid,`pageId=${candidate.pageId} imageBase64 格式无效（长度 ${typeof fetched.imageBase64==='string'?fetched.imageBase64.length:0}）`).toBe(true)
 const imageBytes=Buffer.from(fetched.imageBase64,'base64')
 expect(imageBytes.length).toBeGreaterThan(0)
 expect(imageBytes.length).toBeLessThanOrEqual(2*1024*1024)
 expect(createHash('sha256').update(imageBytes).digest('hex')).toBe(fetched.sha256)
 if(fetched.mime==='image/jpeg'){
  expect(imageBytes.length).toBeGreaterThan(2)
  expect(imageBytes[0]).toBe(0xff)
  expect(imageBytes[1]).toBe(0xd8)
 }else{
  expect(imageBytes.length).toBeGreaterThanOrEqual(PNG_SIGNATURE.length)
  expect(imageBytes.subarray(0,PNG_SIGNATURE.length).equals(PNG_SIGNATURE)).toBe(true)
 }
}

test('Commons 真实只读搜索与取图：未确认拒绝、许可/哈希/来源校验且工作区无写入',async({request})=>{
 test.setTimeout(180000)
 const before=await workspaceData(request)

 for(const body of [
  {action:'character_search',kind:'portrait',query:'portrait bust marble',provider:'commons'},
  {action:'character_search',kind:'portrait',query:'portrait bust marble',provider:'commons',confirmed:false},
  {action:'portrait_fetch',pageId:1},
  {action:'portrait_fetch',pageId:1,confirmed:false},
 ]){
  const {response,text,payload}=await postVoice(request,body)
  expect(response.status(),safeDiagnostic(text)).toBe(403)
  expect(payload?.code).toBe('REQUEST_ERROR')
  expect(payload?.data).toBeNull()
  expect(String(payload?.message)).toContain('确认')
  expectNoImageData(text)
 }

 const search=await postVoice(request,{
  action:'character_search',kind:'portrait',query:'portrait bust marble',provider:'commons',confirmed:true,
 })
 if(search.response.status()===429){
  expect(String(search.payload?.message),safeDiagnostic(search.text)).toContain('限流')
  throw new Error(`Commons 搜索 status=429 触发限流，已停止且未重试：${safeDiagnostic(search.text)}`)
 }
 expect(search.response.status(),safeDiagnostic(search.text)).toBe(200)
 expect(search.payload?.code).toBe('OK')
 expect(typeof search.payload?.data?.note).toBe('string')
 expect(search.payload.data.note).toContain('署名')
 expect(search.payload.data.note).toContain('肖像')
 const results=search.payload?.data?.results
 expect(Array.isArray(results)).toBe(true)
 expect(results.length).toBeGreaterThan(0)
 expect(results.length).toBeLessThanOrEqual(10)
 for(const item of results){
  expect(typeof item.title).toBe('string')
  expect(item.title.trim().length).toBeGreaterThan(0)
  expect(item.url).toMatch(/^https:\/\/commons\.wikimedia\.org\/wiki\/File:/)
  expect(item.url).not.toContain('?')
  expect(item.url).not.toContain('#')
  expect(item.url).not.toContain('utm_')
  expect(typeof item.snippet).toBe('string')
  expect(Number.isInteger(item.pageId)).toBe(true)
  expect(item.pageId).toBeGreaterThan(0)
  expect(ALLOWED_LICENSES).toContain(item.license)
  expect(typeof item.author).toBe('string')
  expect(item.author.trim().length).toBeGreaterThan(0)
 }
 expect(new Set(results.map((item:any)=>item.pageId)).size).toBe(results.length)
 expect(new Set(results.map((item:any)=>item.url)).size).toBe(results.length)

 const ordered=[...results].sort((left:any,right:any)=>left.pageId-right.pageId)
 const attempts=ordered.slice(0,3)
 const failures:string[]=[]
 let fetched:any=null

 for(const candidate of attempts){
  const result=await postVoice(request,{action:'portrait_fetch',pageId:candidate.pageId,confirmed:true})
  const status=result.response.status()
  const diagnostic=`pageId=${candidate.pageId} status=${status} ${safeDiagnostic(result.text)}`
  if(status===200){
   expect(result.payload?.code,diagnostic).toBe('OK')
   if(!result.payload?.data||typeof result.payload.data!=='object'||Array.isArray(result.payload.data)){
    throw new Error(`取图响应缺少有效 data：${diagnostic}`)
   }
   fetched=result.payload.data
   validateFetched(fetched,candidate)
   break
  }
  expectNoImageData(result.text)
  if(status===429){
   const message=String(result.payload?.message??'')
   expect(message,diagnostic).toContain('限流')
   throw new Error(`pageId=${candidate.pageId} status=429 触发 Wikimedia Commons 限流，已停止请求且未尝试其他候选；message=${message}`)
  }
  if(RETRYABLE_EXTERNAL_STATUSES.includes(status)){
   expect(result.payload?.code,diagnostic).toBe('REQUEST_ERROR')
   expect(result.payload?.data,diagnostic).toBeNull()
   const message=String(result.payload?.message??'')
   if(!message.includes('Wikimedia Commons')&&!message.includes('图片下载')){
    throw new Error(`pageId=${candidate.pageId} status=${status} 非外站 5xx 或超时错误，立即失败：${message}`)
   }
   failures.push(`pageId=${candidate.pageId} status=${status} message=${safeDiagnostic(message,200)}`)
   console.warn(`Commons 取图外部不可用，尝试下一候选（最多 3 张）：pageId=${candidate.pageId} status=${status} message=${safeDiagnostic(message,200)}`)
   continue
  }
  expect(status,diagnostic).toBe(200)
 }

 expect(fetched,failures.length
  ?`最多 3 个候选均遇 Wikimedia Commons 外部 5xx/超时，未取得可用图片：${failures.join(' | ')}`
  :`所有候选取图均未返回数据：${attempts.map((item:any)=>item.pageId).join(', ')}`).not.toBeNull()

 const after=await workspaceData(request)
 expect(after.version).toBe(before.version)
 expect(after).toEqual(before)
})
