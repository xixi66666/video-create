import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import {
 MAX_CASTING_SEARCH_BATCH,
 buildCastingSearchQueue,
 castingQueryIssue,
 castingSearchProvider,
 castingSearchRequest,
 isRateLimitError,
 isRateLimitMessage,
 legalSearchCandidates,
 runCastingSearchBatch,
 toggleCastingBatchGap,
 toggleCastingGapSpeaker,
 type CastingBatchGap,
} from '../src/lib/casting-search.ts'
import {parseCharacterSearchResponse,speechVoiceRequest} from '../src/lib/character-library.ts'
import {generateSearchQueries} from '../src/lib/smart-casting.ts'

const gap=(key:string,speaker:string,kind:'voice'|'portrait',query:string):CastingBatchGap=>({key,kind,query,speakers:[speaker]})
const voiceGap=gap('v1','林青','voice','青年 温柔 中文配音 音色')
const portraitGap=gap('p1','旁白','portrait','古风 青年 肖像')
const secondVoiceGap=gap('v2','林青','voice','青年 清亮 中文配音 音色')

test('缺口按 kind/query 去重并合并角色，voice 用 trusted、portrait 用 commons，只允许受控通用词',()=>{
 const queue=buildCastingSearchQueue([
  {speaker:'林青',kind:'voice',query:'青年 温柔 中文配音 音色'},
  {speaker:'旁白',kind:'voice',query:'  青年   温柔 中文配音 音色 '},
  {speaker:'林青',kind:'voice',query:'青年 温柔 中文配音 音色'},
  {speaker:'林青',kind:'portrait',query:'青年 温柔 中文配音 音色'},
  {speaker:'旁白',kind:'portrait',query:'古风 青年 肖像'},
  {speaker:'旁白',kind:'voice',query:'林青 温柔 中文配音 音色'},
  null,
  {speaker:'',kind:'voice',query:'温柔 音色'},
  {speaker:'甲',kind:'other',query:'温柔'},
 ])
 assert.equal(queue.gaps.length,4)
 assert.equal(queue.warnings.length,3)
 const voice=queue.gaps[0]
 assert.equal(voice.kind,'voice')
 assert.equal(voice.query,'青年 温柔 中文配音 音色')
 assert.deepEqual(voice.speakers,['林青','旁白'])
 assert.equal(voice.provider,'trusted')
 assert.equal(voice.issue,'')
 assert.deepEqual(voice.request,{action:'character_search',query:'青年 温柔 中文配音 音色',kind:'voice',confirmed:true})
 assert.equal('provider' in voice.request!,false)
 const portraitSameQuery=queue.gaps[1]
 assert.equal(portraitSameQuery.kind,'portrait')
 assert.deepEqual(portraitSameQuery.speakers,['林青'])
 assert.equal(portraitSameQuery.provider,'commons')
 assert.deepEqual(portraitSameQuery.request,{action:'character_search',query:'青年 温柔 中文配音 音色',kind:'portrait',confirmed:true,provider:'commons'})
 const commons=queue.gaps[2]
 assert.equal(commons.provider,'commons')
 assert.deepEqual(commons.request,{action:'character_search',query:'古风 青年 肖像',kind:'portrait',confirmed:true,provider:'commons'})
 const blocked=queue.gaps[3]
 assert.equal(blocked.request,null)
 assert.match(blocked.issue,/姓名/)
 assert.match(blocked.issue,/不会外发/)

 assert.equal(castingSearchProvider('voice'),'trusted')
 assert.equal(castingSearchProvider('portrait'),'commons')
 assert.deepEqual(castingSearchRequest('温柔 女声','voice',true),{action:'character_search',query:'温柔 女声',kind:'voice',confirmed:true})
 assert.deepEqual(castingSearchRequest('古风 青年 肖像','portrait',true),{action:'character_search',query:'古风 青年 肖像',kind:'portrait',confirmed:true,provider:'commons'})

 assert.equal(castingQueryIssue('温柔 女声','voice',[]),'')
 assert.equal(castingQueryIssue('古风 青年 肖像','portrait',[]),'')
 assert.equal(castingQueryIssue('温柔青年女声','voice',['林青']),'')
 assert.match(castingQueryIssue('今晚月色真好','voice',[]),/非通用词/)
 assert.match(castingQueryIssue('山君 古风 肖像','portrait',[]),/非通用词/)
 assert.match(castingQueryIssue('青年：今晚月色真好','voice',[]),/标点|通用词/)
 assert.match(castingQueryIssue('a\nb','voice',[]),/控制字符/)
 assert.match(castingQueryIssue('温'.repeat(301),'voice',[]),/1–300/)
 assert.match(castingQueryIssue('林青 青年 中文配音 音色','voice',['林青']),/姓名/)
 assert.match(castingQueryIssue('青年 中文配音 音色','voice',['青']),/姓名/)
 assert.equal(castingQueryIssue('温柔','其他',[]),'检索类型无效')

 // 与现有 smart-casting 生成的通用检索词保持兼容。
 const generated=generateSearchQueries(
  {ageGroup:'青年',voiceTraits:['温柔','清亮'],faceShape:'鹅蛋脸',appearance:'青色长衫',evidence:'',uncertainties:[]},
  {speaker:'林青',dialogueTexts:['今晚月色真好'],allSpeakers:['林青','旁白']},
 )
 assert.equal(castingQueryIssue(generated.voice,'voice',['林青','旁白']),'')
 assert.equal(castingQueryIssue(generated.portrait,'portrait',['林青','旁白']),'')
})

test('本批最多 6 个不同查询，可选择或取消缺口内的具体角色',()=>{
 let selected:string[]=[]
 for(let index=0;index<MAX_CASTING_SEARCH_BATCH;index++){
  const result=toggleCastingBatchGap(selected,`k${index}`)
  assert.equal(result.warning,'')
  selected=result.selected
 }
 assert.equal(selected.length,6)
 const over=toggleCastingBatchGap(selected,'k6')
 assert.deepEqual(over.selected,selected)
 assert.match(over.warning,/最多 6 个/)
 const removed=toggleCastingBatchGap(selected,'k0')
 assert.equal(removed.warning,'')
 assert.equal(removed.selected.length,5)
 assert.equal(removed.selected.includes('k0'),false)

 assert.deepEqual(toggleCastingGapSpeaker(['林青','旁白'],'旁白',['林青','旁白']),['林青'])
 assert.deepEqual(toggleCastingGapSpeaker(['林青'],'旁白',['林青','旁白']),['林青','旁白'])
 assert.deepEqual(toggleCastingGapSpeaker(['旁白'],'林青',['林青','旁白']),['林青','旁白'])
})

test('未确认不发送；确认后按顺序串行发送、使用现有安全解析并只展示合法候选',async()=>{
 const unconfirmedCalls:unknown[]=[]
 const unconfirmed=await runCastingSearchBatch({
  gaps:[voiceGap,portraitGap],
  confirmed:false,
  send:async request=>{unconfirmedCalls.push(request);return {results:[],note:''}},
 })
 assert.equal(unconfirmedCalls.length,0)
 assert.equal(unconfirmed.ok,false)
 assert.equal(unconfirmed.stopReason,'blocked')
 assert.match(unconfirmed.error,/确认/)
 assert.deepEqual(unconfirmed.pendingKeys,['v1','p1'])

 const empty=await runCastingSearchBatch({gaps:[],confirmed:true,send:async()=>({results:[],note:''})})
 assert.equal(empty.ok,false)
 assert.match(empty.error,/选择/)

 const seven=Array.from({length:7},(_,index)=>gap(`g${index}`,'林青','voice',`青年 ${['温柔','清亮','低沉','浑厚','磁性','甜美','开朗'][index]} 中文配音 音色`))
 const tooManyCalls:unknown[]=[]
 const tooMany=await runCastingSearchBatch({gaps:seven,confirmed:true,send:async request=>{tooManyCalls.push(request);return {results:[],note:''}}})
 assert.equal(tooManyCalls.length,0)
 assert.equal(tooMany.ok,false)
 assert.equal(tooMany.stopReason,'limit')
 assert.match(tooMany.error,/最多 6 个/)

 const calls:any[]=[]
 let inFlight=0,peak=0
 const outcome=await runCastingSearchBatch({
  gaps:[voiceGap,portraitGap,secondVoiceGap],
  confirmed:true,
  knownSpeakers:['林青','旁白'],
  send:async request=>{
   calls.push(request)
   inFlight++;peak=Math.max(peak,inFlight)
   await Promise.resolve()
   inFlight--
   if(request.kind==='voice'&&request.query===voiceGap.query){
    return parseSafeResponse({
     results:[
      {title:'声音来源甲',url:'https://example.com/voice-a',snippet:'线索',license:'未核验',author:'匿名'},
      {title:'不安全链接',url:'http://127.0.0.1/private',snippet:'应隐藏',license:'CC0 1.0'},
     ],
     note:'声音候选未核验',
    })
   }
   if(request.kind==='portrait'){
    return {
     results:[
      {title:'石雕肖像甲',url:'https://commons.wikimedia.org/wiki/File:Ok.jpg',snippet:'公开候选',pageId:900001,license:'CC0 1.0',author:'Roman Sculptor'},
      {title:'受限许可肖像',url:'https://commons.wikimedia.org/wiki/File:Bad.jpg',snippet:'应隐藏',pageId:900002,license:'CC BY-SA 4.0',author:'Other'},
      {title:'危险来源',url:'http://localhost/private.jpg',snippet:'应隐藏',pageId:900003,license:'Public domain',author:'Hidden'},
     ],
     note:'Commons 公开候选需人工核对来源与许可',
    }
   }
   return {results:[],note:''}
  },
 })
 assert.deepEqual(calls,[
  {action:'character_search',query:'青年 温柔 中文配音 音色',kind:'voice',confirmed:true},
  {action:'character_search',query:'古风 青年 肖像',kind:'portrait',confirmed:true,provider:'commons'},
  {action:'character_search',query:'青年 清亮 中文配音 音色',kind:'voice',confirmed:true},
 ])
 assert.equal(peak,1)
 assert.equal(outcome.ok,true)
 assert.equal(outcome.sent,3)
 assert.equal(outcome.stopReason,'')
 assert.deepEqual(outcome.failures,[])
 assert.equal(outcome.results.length,3)
 const voiceResult=outcome.results[0]
 assert.equal(voiceResult.kind,'voice')
 assert.deepEqual(voiceResult.speakers,['林青'])
 assert.equal(voiceResult.candidates.length,1)
 assert.equal(voiceResult.candidates[0].safeUrl,'https://example.com/voice-a')
 assert.equal(voiceResult.hiddenCandidates,1)
 assert.equal(voiceResult.note,'声音候选未核验')
 const portraitResult=outcome.results[1]
 assert.deepEqual(portraitResult.speakers,['旁白'])
 assert.equal(portraitResult.candidates.length,1)
 assert.equal(portraitResult.candidates[0].license,'CC0 1.0')
 assert.equal(portraitResult.candidates[0].author,'Roman Sculptor')
 assert.equal(portraitResult.candidates[0].safeUrl,'https://commons.wikimedia.org/wiki/File:Ok.jpg')
 assert.equal(portraitResult.hiddenCandidates,2)
 const emptyResult=outcome.results[2]
 assert.equal(emptyResult.candidates.length,0)

 // 引擎防御性去重：相同 kind/query 合并角色，不重复发送。
 const duplicateCalls:any[]=[]
 const duplicate=await runCastingSearchBatch({
  gaps:[voiceGap,{...voiceGap,key:'v1-dup',speakers:['旁白']}],
  confirmed:true,
  send:async request=>{duplicateCalls.push(request);return {results:[],note:''}},
 })
 assert.equal(duplicateCalls.length,1)
 assert.deepEqual(duplicate.results[0].speakers,['林青','旁白'])

 const parsed=parseCharacterSearchResponse({results:[{title:'受限许可',url:'https://commons.wikimedia.org/wiki/File:Bad.jpg',license:'CC BY 4.0'},{title:'无许可',url:'https://commons.wikimedia.org/wiki/File:None.jpg'}]})
 assert.deepEqual(legalSearchCandidates('portrait',parsed.results),{candidates:[],hidden:2})
 assert.equal(legalSearchCandidates('voice',parsed.results).candidates.length,2)
})

function parseSafeResponse(data:unknown){return data}

test('限流立即停止后续且失败可见；其他失败继续但不自动重试',async()=>{
 const calls:any[]=[]
 const limited=await runCastingSearchBatch({
  gaps:[voiceGap,portraitGap,secondVoiceGap],
  confirmed:true,
  send:async request=>{
   calls.push(request)
   if(calls.length===2)throw new Error('Wikimedia Commons 限流，已停止请求')
   return {results:[{title:'候选',url:'https://example.com/a',snippet:'',license:'CC0 1.0',author:'A'}],note:'未核验'}
  },
 })
 assert.equal(calls.length,2)
 assert.deepEqual(calls.map(item=>item.kind),['voice','portrait'])
 assert.equal(limited.ok,true)
 assert.equal(limited.sent,2)
 assert.equal(limited.stopReason,'rate-limit')
 assert.equal(limited.results.length,1)
 assert.equal(limited.failures.length,1)
 assert.equal(limited.failures[0].rateLimited,true)
 assert.equal(limited.failures[0].kind,'portrait')
 assert.match(limited.failures[0].message,/限流/)
 assert.deepEqual(limited.pendingKeys,['v2'])

 const calls2:any[]=[]
 const failed=await runCastingSearchBatch({
  gaps:[voiceGap,portraitGap,secondVoiceGap],
  confirmed:true,
  send:async request=>{
   calls2.push(request)
   if(request.kind==='portrait')throw new Error('上游 HTTP 502')
   return {results:[],note:''}
  },
 })
 assert.equal(calls2.length,3)
 assert.deepEqual(calls2.map(item=>item.kind),['voice','portrait','voice'])
 assert.equal(failed.stopReason,'')
 assert.equal(failed.sent,3)
 assert.equal(failed.failures.length,1)
 assert.equal(failed.failures[0].rateLimited,false)
 assert.match(failed.failures[0].message,/502/)
 assert.equal(failed.results.length,2)
 assert.equal(isRateLimitMessage('Wikimedia Commons 限流，已停止请求'),true)
 assert.equal(isRateLimitMessage('HTTP 429 Too Many Requests'),true)
 assert.equal(isRateLimitMessage('上游 HTTP 502'),false)
 assert.equal(isRateLimitError(Object.assign(new Error('服务暂时不可用'),{status:429})),true)
 assert.equal(isRateLimitError(new Error('Wikimedia Commons 限流，已停止请求')),true)
 assert.equal(isRateLimitError(Object.assign(new Error('上游 HTTP 502'),{status:502})),false)
})

test('maxQueries 与批量选择函数不能放大 6 个不同查询硬上限',async()=>{
 const seven=Array.from({length:7},(_,index)=>gap(`m${index}`,'林青','voice',`青年 ${['温柔','清亮','低沉','浑厚','磁性','甜美','开朗'][index]} 中文配音 音色`))
 let calls=0
 const raised=await runCastingSearchBatch({
  gaps:seven,
  confirmed:true,
  maxQueries:99,
  send:async()=>{calls++;return {results:[],note:''}},
 })
 assert.equal(calls,0)
 assert.equal(raised.ok,false)
 assert.equal(raised.stopReason,'limit')
 assert.match(raised.error,/最多 6 个/)

 let tightenedCalls=0
 const tightened=await runCastingSearchBatch({
  gaps:[voiceGap,portraitGap,secondVoiceGap],
  confirmed:true,
  maxQueries:2,
  send:async()=>{tightenedCalls++;return {results:[],note:''}},
 })
 assert.equal(tightenedCalls,0)
 assert.equal(tightened.ok,false)
 assert.equal(tightened.stopReason,'limit')
 assert.match(tightened.error,/最多 2 个/)

 let selected:string[]=[]
 for(let index=0;index<8;index++){
  const result=toggleCastingBatchGap(selected,`t${index}`,99)
  selected=result.selected
 }
 assert.equal(selected.length,MAX_CASTING_SEARCH_BATCH)
})

test('speechVoiceRequest 保留原文案并在失败 Error 上携带 HTTP status',async()=>{
 const okFetcher=async()=>new Response(JSON.stringify({data:{results:[],note:'ok'}}),{status:200,headers:{'Content-Type':'application/json'}})
 assert.deepEqual(await speechVoiceRequest({action:'list'},okFetcher),{results:[],note:'ok'})
 const nonJson=async()=>new Response('<html>Too Many Requests</html>',{status:429,headers:{'Content-Type':'text/html'}})
 await assert.rejects(
  ()=>speechVoiceRequest({action:'character_search',query:'青年 温柔 中文配音 音色',kind:'voice',confirmed:true},nonJson),
  (error:any)=>{assert.equal(error instanceof Error,true);assert.equal(error.message,'配音服务请求失败');assert.equal(error.status,429);return true},
 )
 const ordinary=async()=>new Response(JSON.stringify({message:'服务暂时不可用，请稍后再试'}),{status:429,headers:{'Content-Type':'application/json'}})
 await assert.rejects(
  ()=>speechVoiceRequest({action:'character_search',query:'青年 温柔 中文配音 音色',kind:'voice',confirmed:true},ordinary),
  (error:any)=>{assert.equal(error instanceof Error,true);assert.equal(error.message,'服务暂时不可用，请稍后再试');assert.equal(error.status,429);return true},
 )
 const badRequest=async()=>new Response(JSON.stringify({message:'参数无效'}),{status:400,headers:{'Content-Type':'application/json'}})
 await assert.rejects(
  ()=>speechVoiceRequest({action:'character_search',query:'x',kind:'voice',confirmed:true},badRequest),
  (error:any)=>{assert.equal(error.message,'参数无效');assert.equal(error.status,400);return true},
 )
 const broken=async()=>new Response('not json',{status:503,headers:{'Content-Type':'text/plain'}})
 await assert.rejects(
  ()=>speechVoiceRequest({action:'list'},broken),
  (error:any)=>{assert.equal(error.message,'配音服务请求失败');assert.equal(error.status,503);return true},
 )
})

test('真实 Response 429（非JSON或普通消息）使队列立即停止后续且不重试',async()=>{
 const cases=[
  {name:'非JSON',make:()=>new Response('<html>Too Many Requests</html>',{status:429,headers:{'Content-Type':'text/html'}}),pattern:/配音服务请求失败/},
  {name:'普通消息',make:()=>new Response(JSON.stringify({message:'服务暂时不可用'}),{status:429,headers:{'Content-Type':'application/json'}}),pattern:/服务暂时不可用/},
 ]
 for(const item of cases){
  const calls:any[]=[]
  const fetcher=async(_url:string,init:RequestInit)=>{
   const request=JSON.parse(String(init.body))
   calls.push(request)
   if(calls.length===1){
    return new Response(JSON.stringify({data:{results:[{title:'首条合法候选',url:'https://example.com/a',snippet:''}],note:'未核验'}}),{status:200,headers:{'Content-Type':'application/json'}})
   }
   return item.make()
  }
  const outcome=await runCastingSearchBatch({
   gaps:[voiceGap,portraitGap,secondVoiceGap],
   confirmed:true,
   send:request=>speechVoiceRequest(request,fetcher),
  })
  assert.equal(calls.length,2,item.name)
  assert.deepEqual(calls.map(request=>request.kind),['voice','portrait'],item.name)
  assert.equal(outcome.sent,2,item.name)
  assert.equal(outcome.stopReason,'rate-limit',item.name)
  assert.equal(outcome.results.length,1,item.name)
  assert.equal(outcome.failures.length,1,item.name)
  assert.equal(outcome.failures[0].rateLimited,true,item.name)
  assert.match(outcome.failures[0].message,item.pattern,item.name)
  assert.deepEqual(outcome.pendingKeys,['v2'],item.name)
 }
})

test('切换计划或卸载时停止后续、丢弃在途旧结果',async()=>{
 let release!: (value: unknown)=>void
 const gate=new Promise(resolve=>{release=resolve})
 let active=true
 const calls:any[]=[]
 const pending=runCastingSearchBatch({
  gaps:[voiceGap,portraitGap],
  confirmed:true,
  isActive:()=>active,
  send:async request=>{
   calls.push(request)
   if(request.query===voiceGap.query)return await gate
   return {results:[],note:''}
  },
 })
 assert.equal(calls.length,1)
 active=false
 release({results:[{title:'旧计划结果',url:'https://example.com/old',snippet:''}],note:'旧'})
 const cancelled=await pending
 assert.equal(calls.length,1)
 assert.equal(cancelled.ok,true)
 assert.equal(cancelled.stopReason,'cancelled')
 assert.equal(cancelled.sent,1)
 assert.deepEqual(cancelled.results,[])
 assert.deepEqual(cancelled.failures,[])
 assert.deepEqual(cancelled.pendingKeys,['p1'])

 let idleCalls=0
 const idle=await runCastingSearchBatch({
  gaps:[voiceGap],
  confirmed:true,
  isActive:()=>false,
  send:async()=>{idleCalls++;return {results:[],note:''}},
 })
 assert.equal(idleCalls,0)
 assert.equal(idle.stopReason,'cancelled')
 assert.deepEqual(idle.pendingKeys,['v1'])
})

test('组件遵守统一接口、显式确认、取消与不下载不入库约束',()=>{
 const source=fs.readFileSync(new URL('../src/components/CastingSearchQueue.vue',import.meta.url),'utf8')
 const lib=fs.readFileSync(new URL('../src/lib/casting-search.ts',import.meta.url),'utf8')
 const characterLib=fs.readFileSync(new URL('../src/lib/character-library.ts',import.meta.url),'utf8')
 assert.ok(source.includes('defineProps<{planKey:string;searches:CastingSearch[]}>()'))
 assert.ok(source.includes('defineEmits<{use:[payload:CastingSearchUsePayload]}>()'))
 assert.ok(source.includes("import {speechVoiceRequest,type CharacterSearchCandidate} from '../lib/character-library'"))
 assert.ok(source.includes("from '../lib/casting-search'"))
 assert.ok(source.includes('runCastingSearchBatch')&&source.includes('send:request=>speechVoiceRequest(request)'))
 assert.ok(source.includes('watch(()=>props.planKey')&&source.includes('watch(queueSignature'))
 assert.ok(source.includes('function resetPlanState()'))
 assert.ok(source.includes('onBeforeUnmount(()=>{alive=false;runToken++})'))
 assert.ok(source.includes('consent.value=false')&&source.includes('selectedKeys.value=[]')&&source.includes('results.value=[]'))
 assert.ok(source.includes("emit('use',{speaker,kind:result.kind,query:result.query,candidate})"))
 assert.ok(source.includes('v-model="consent"')&&source.includes('确认搜索本批'))
 assert.ok(source.includes('JSON.stringify(item.request,null,2)'))
 assert.ok(source.includes('candidate.safeUrl')&&source.includes('candidate.license')&&source.includes('candidate.author'))
 assert.ok(source.includes('rel="noopener noreferrer"'))
 assert.ok(source.includes('限流立即停止'))
 assert.ok(!source.includes('v-html'))
 assert.ok(!source.includes('fetch('))
 assert.ok(!source.includes('store.addAsset')&&!source.includes('portrait_fetch')&&!source.includes('character_extract')&&!source.includes('localStorage'))
 assert.ok(!lib.includes("from './casting-plan"))
 assert.ok(lib.includes('MAX_CASTING_SEARCH_BATCH = 6'))
 assert.ok(lib.includes('parseCharacterSearchResponse')&&lib.includes('buildCharacterSearchRequest')&&lib.includes('isAllowedPortraitLicense'))
 assert.ok(lib.includes('isRateLimitError')&&lib.includes('errorStatus(error) === 429'))
 assert.ok(characterLib.includes("{status:response.status}"))
 assert.ok(!lib.includes('localStorage'))
})
