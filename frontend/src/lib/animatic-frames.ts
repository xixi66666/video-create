/** 预演（animatic）帧内存取帧器：同源整段 blob 只下载一次，单 video 串行 seeked + canvas 取帧，仅内存短期复用。 */
import {isSafeMediaRef} from './creative-canvas.ts'

export const ANIMATIC_MAX_EDGE=1280
export const ANIMATIC_MAX_FRAMES_PER_SOURCE=64

const MAX_SOURCES=4
// 真视频原件由远端 MySQL 整段读出，首字节可能超过两分钟；读取整段 blob 的超时单独放宽到 6 分钟，解码与 seek 另有独立时限
const FETCH_TIMEOUT_MS=360000
const VIDEO_LOAD_TIMEOUT_MS=30000
const SEEK_TIMEOUT_MS=10000
const SEEK_TOLERANCE_SECONDS=0.25
const MEDIA_IDLE_MS=2000
const JPEG_QUALITY=0.86

export type AnimaticFramePhase='reading'|'seeking'

export type AnimaticFrameErrorCode=
 |'invalid-src'|'invalid-ms'|'unsupported'|'fetch'|'fetch-timeout'|'load-timeout'
 |'decode'|'duration'|'out-of-range'|'seek-timeout'|'seek-mismatch'|'export'

export interface AnimaticFrameSuccess{status:'ok';ms:number;dataUrl:string;width:number;height:number}
export interface AnimaticFrameFailure{status:'error';code:AnimaticFrameErrorCode;message:string}
export interface AnimaticFrameCancelled{status:'cancelled'}
export type AnimaticFrameResult=AnimaticFrameSuccess|AnimaticFrameFailure|AnimaticFrameCancelled

export interface AnimaticFrameHandle{
 promise:Promise<AnimaticFrameResult>
 /** 组件卸载或切换帧时调用：取消无人等待的过时任务，并在无人订阅后安排释放资源。 */
 release:()=>void
}

/** 取帧时间必须是有限的非负毫秒数，向下取整为整数毫秒。 */
export function normalizeFrameMs(value:unknown):number|null{
 if(typeof value!=='number'||!Number.isFinite(value)||value<0)return null
 const ms=Math.floor(value)
 return Number.isFinite(ms)&&ms>=0?ms:null
}

/** 仅接受现有 isSafeMediaRef 白名单内的本域源。 */
export function isAnimaticSourceAllowed(value:unknown):value is string{
 if(!isSafeMediaRef(value))return false
 if(typeof window==='undefined'||!window.location)return true
 try{
  const target=new URL(value,window.location.origin)
  return target.origin===window.location.origin
 }catch{
  return false
 }
}

/** 导出尺寸：不超过原视频尺寸且最长边不超过 1280px，便于卡片、列表和放大共用清晰帧。 */
export function targetFrameSize(width:number,height:number,maxEdge=ANIMATIC_MAX_EDGE):{width:number;height:number}|null{
 if(typeof width!=='number'||typeof height!=='number'||!Number.isFinite(width)||!Number.isFinite(height))return null
 const sourceWidth=Math.floor(width),sourceHeight=Math.floor(height)
 if(sourceWidth<=0||sourceHeight<=0)return null
 const limit=Math.max(1,Math.floor(maxEdge))
 const longest=Math.max(sourceWidth,sourceHeight)
 if(longest<=limit)return {width:sourceWidth,height:sourceHeight}
 const scale=limit/longest
 let outWidth=Math.max(1,Math.round(sourceWidth*scale))
 let outHeight=Math.max(1,Math.round(sourceHeight*scale))
 if(Math.max(outWidth,outHeight)>limit){
  const fix=limit/Math.max(outWidth,outHeight)
  outWidth=Math.max(1,Math.floor(outWidth*fix))
  outHeight=Math.max(1,Math.floor(outHeight*fix))
 }
 return {width:outWidth,height:outHeight}
}

/** 缓存去重键：src + 整数毫秒时间。 */
export function animaticFrameKey(src:string,frameMs:number):string|null{
 if(!isAnimaticSourceAllowed(src))return null
 const ms=normalizeFrameMs(frameMs)
 return ms===null?null:`${src}\u0000${ms}`
}

class AnimaticCancelError extends Error{
 constructor(){super('animatic-cancelled');this.name='AnimaticCancelError'}
}
const CANCELLED=new AnimaticCancelError()

function isAnimaticCancel(error:unknown):boolean{return error instanceof AnimaticCancelError}
function cancelError(reason:unknown):Error{return reason instanceof Error?reason:CANCELLED}

class FrameError extends Error{
 readonly code:AnimaticFrameErrorCode
 readonly fatal:boolean
 constructor(code:AnimaticFrameErrorCode,message:string,fatal=false){
  super(message);this.name='FrameError';this.code=code;this.fatal=fatal
 }
}

/** 可取消令牌：取消时同步通知全部等待者（用于立即终止过时的排队/seek/加载等待）。 */
class Cancellation{
 cancelled=false
 reason:unknown=CANCELLED
 private hooks=new Set<(reason:unknown)=>void>()
 cancel(reason:unknown=CANCELLED){
  if(this.cancelled)return
  this.cancelled=true
  this.reason=reason
  const pending=[...this.hooks]
  this.hooks.clear()
  for(const hook of pending)hook(reason)
 }
 onCancel(hook:(reason:unknown)=>void):()=>void{
  if(this.cancelled){hook(this.reason);return ()=>{}}
  this.hooks.add(hook)
  return ()=>{this.hooks.delete(hook)}
 }
}

function raceCancel<T>(cancel:Cancellation,promise:Promise<T>):Promise<T>{
 if(cancel.cancelled)return Promise.reject(cancelError(cancel.reason))
 return new Promise<T>((resolve,reject)=>{
  let settled=false
  const off=cancel.onCancel(reason=>{
   if(settled)return
   settled=true
   reject(cancelError(reason))
  })
  promise.then(value=>{
   if(settled)return
   settled=true
   off()
   resolve(value)
  },error=>{
   if(settled)return
   settled=true
   off()
   reject(error)
  })
 })
}

function withTimeout<T>(cancel:Cancellation,promise:Promise<T>,timeoutMs:number,onTimeout:()=>FrameError):Promise<T>{
 if(cancel.cancelled)return Promise.reject(cancelError(cancel.reason))
 return new Promise<T>((resolve,reject)=>{
  let settled=false
  let timer:ReturnType<typeof setTimeout>|undefined
  let off=cancel.onCancel(reason=>finish(()=>reject(cancelError(reason))))
  function finish(act:()=>void){
   if(settled)return
   settled=true
   if(timer!==undefined)clearTimeout(timer)
   off()
   act()
  }
  timer=setTimeout(()=>finish(()=>reject(onTimeout())),timeoutMs)
  promise.then(value=>finish(()=>resolve(value)),error=>finish(()=>reject(error)))
 })
}

interface Task{
 ms:number
 waiters:number
 settled:boolean
 cancel:Cancellation
 resolve:(result:AnimaticFrameResult)=>void
 promise:Promise<AnimaticFrameResult>
 observers:Set<(phase:AnimaticFramePhase)=>void>
}

interface CachedFrame{
 ms:number
 dataUrl:string
 width:number
 height:number
 lastUsed:number
}

interface SourceMedia{
 src:string
 cancel:Cancellation
 controller:AbortController
 video:HTMLVideoElement|null
 objectUrl:string|null
 durationMs:number
 ready:boolean
}

interface Session{
 src:string
 subscribers:number
 lastUsed:number
 frames:Map<number,CachedFrame>
 tasks:Map<number,Task>
 queue:Task[]
 running:boolean
 disposed:boolean
 media:SourceMedia|null
 mediaPromise:Promise<SourceMedia>|null
 fatalError:FrameError|null
 mediaIdleTimer:ReturnType<typeof setTimeout>|null
}

const sessions=new Map<string,Session>()
let pageHideAttached=false

function now(){return Date.now()}

function createSession(src:string):Session{
 return {
  src,subscribers:0,lastUsed:now(),frames:new Map(),tasks:new Map(),queue:[],running:false,disposed:false,
  media:null,mediaPromise:null,fatalError:null,mediaIdleTimer:null,
 }
}

function clearMediaIdleTimer(session:Session){
 if(session.mediaIdleTimer){clearTimeout(session.mediaIdleTimer);session.mediaIdleTimer=null}
}

function touchSession(session:Session){
 session.lastUsed=now()
}

function notifyPhase(task:Task,phase:AnimaticFramePhase){
 for(const observer of [...task.observers]){
  try{observer(phase)}catch{/* 观察者异常不影响取帧队列 */}
 }
}

function failTask(session:Session,task:Task,result:AnimaticFrameResult){
 if(task.settled)return
 task.settled=true
 task.observers.clear()
 if(session.tasks.get(task.ms)===task)session.tasks.delete(task.ms)
 task.resolve(result)
}

function teardownVideo(video:HTMLVideoElement){
 try{video.pause()}catch{/* 忽略释放阶段错误 */}
 try{video.removeAttribute('src');video.load()}catch{/* 忽略释放阶段错误 */}
}

function releaseMediaObject(media:SourceMedia){
 if(media.video){
  teardownVideo(media.video)
  media.video=null
 }
 if(media.objectUrl&&typeof URL!=='undefined'&&typeof URL.revokeObjectURL==='function'){
  try{URL.revokeObjectURL(media.objectUrl)}catch{/* 忽略释放阶段错误 */}
 }
 media.objectUrl=null
 media.ready=false
}

function cancelSourceMedia(media:SourceMedia){
 media.cancel.cancel(CANCELLED)
 try{media.controller.abort()}catch{/* 忽略释放阶段错误 */}
 releaseMediaObject(media)
}

function releaseSessionMedia(session:Session){
 clearMediaIdleTimer(session)
 const media=session.media
 session.media=null
 session.mediaPromise=null
 if(media)cancelSourceMedia(media)
}

function disposeSession(session:Session){
 if(session.disposed)return
 session.disposed=true
 clearMediaIdleTimer(session)
 for(const task of [...session.tasks.values()]){
  task.cancel.cancel(CANCELLED)
  failTask(session,task,{status:'cancelled'})
 }
 session.tasks.clear()
 for(const task of session.queue.splice(0))failTask(session,task,{status:'cancelled'})
 releaseSessionMedia(session)
 session.fatalError=null
 session.frames.clear()
 if(sessions.get(session.src)===session)sessions.delete(session.src)
 if(sessions.size===0&&pageHideAttached&&typeof window!=='undefined'){
  window.removeEventListener('pagehide',disposeAllAnimaticFrames)
  pageHideAttached=false
 }
}

function disposeAllInternal(removeListener:boolean){
 for(const session of [...sessions.values()])disposeSession(session)
 sessions.clear()
 if(removeListener&&pageHideAttached&&typeof window!=='undefined'){
  window.removeEventListener('pagehide',disposeAllAnimaticFrames)
  pageHideAttached=false
 }
}

/** 立即释放全部预演帧缓存、视频播放器与 object URL；页面卸载或测试清理时使用。 */
export function disposeAllAnimaticFrames():void{
 disposeAllInternal(true)
}

function ensurePageHideListener(){
 if(typeof window==='undefined'||pageHideAttached)return
 window.addEventListener('pagehide',disposeAllAnimaticFrames)
 pageHideAttached=true
}

function getOrCreateSession(src:string):Session{
 const existing=sessions.get(src)
 if(existing)return existing
 ensurePageHideListener()
 while(sessions.size>=MAX_SOURCES){
  const idle=[...sessions.values()].filter(session=>session.subscribers===0).sort((left,right)=>left.lastUsed-right.lastUsed)
  if(!idle.length)break
  disposeSession(idle[0])
 }
 const session=createSession(src)
 sessions.set(src,session)
 return session
}

/** 已挂载组件会持有订阅；只有全部卸载（订阅归零）后才释放整个会话与帧缓存。 */
function releaseSessionIfUnused(session:Session){
 if(session.disposed||session.subscribers>0)return
 disposeSession(session)
}

function scheduleMediaIdleRelease(session:Session){
 if(session.disposed||session.running||session.queue.length||!session.media)return
 if(session.mediaIdleTimer)return
 session.mediaIdleTimer=setTimeout(()=>{
  session.mediaIdleTimer=null
  if(session.disposed||session.running||session.queue.length)return
  // 队列空闲后及时释放整段 blob 与播放器；已提取的帧仍在内存短期复用
  releaseSessionMedia(session)
 },MEDIA_IDLE_MS)
}

function rememberFrame(session:Session,ms:number,frame:{dataUrl:string;width:number;height:number}){
 session.frames.set(ms,{ms,dataUrl:frame.dataUrl,width:frame.width,height:frame.height,lastUsed:now()})
 while(session.frames.size>ANIMATIC_MAX_FRAMES_PER_SOURCE){
  let oldestKey:number|null=null,oldestTime=Infinity
  for(const [key,entry] of session.frames){
   if(entry.lastUsed<oldestTime){oldestTime=entry.lastUsed;oldestKey=key}
  }
  if(oldestKey===null)break
  session.frames.delete(oldestKey)
 }
}

async function fetchSourceBlob(media:SourceMedia):Promise<Blob>{
 if(typeof fetch!=='function'||typeof document==='undefined'||typeof URL==='undefined'||typeof URL.createObjectURL!=='function'){
  throw new FrameError('unsupported','当前环境不支持取帧',true)
 }
 const offAbort=media.cancel.onCancel(()=>{try{media.controller.abort()}catch{/* 忽略取消阶段错误 */}})
 try{
  return await withTimeout(media.cancel,(async()=>{
   const response=await fetch(media.src,{credentials:'same-origin',signal:media.controller.signal})
   if(!response.ok)throw new FrameError('fetch',`预演视频读取失败（HTTP ${response.status}）`,true)
   const blob=await response.blob()
   if(!blob||blob.size<=0)throw new FrameError('fetch','预演视频内容为空',true)
   return blob
  })(),FETCH_TIMEOUT_MS,()=>{
   try{media.controller.abort()}catch{/* 忽略超时阶段错误 */}
   return new FrameError('fetch-timeout','预演视频读取超时',true)
  })
 }finally{
  offAbort()
 }
}

function loadVideoElement(media:SourceMedia,objectUrl:string):Promise<HTMLVideoElement>{
 return new Promise<HTMLVideoElement>((resolve,reject)=>{
  let video:HTMLVideoElement
  try{video=document.createElement('video')}catch{reject(new FrameError('decode','预演视频无法解码',true));return}
  video.preload='auto'
  video.muted=true
  video.defaultMuted=true
  video.playsInline=true
  video.setAttribute('playsinline','')
  video.setAttribute('aria-hidden','true')
  video.tabIndex=-1
  let settled=false
  let timer:ReturnType<typeof setTimeout>|undefined
  let offCancel=()=>{}
  const cleanup=()=>{
   if(timer!==undefined)clearTimeout(timer)
   offCancel()
   video.removeEventListener('loadedmetadata',check)
   video.removeEventListener('loadeddata',check)
   video.removeEventListener('canplay',check)
   video.removeEventListener('durationchange',check)
   video.removeEventListener('error',onError)
  }
  const finish=(error?:Error)=>{
   if(settled)return
   settled=true
   cleanup()
   if(error){
    teardownVideo(video)
    reject(error)
   }else resolve(video)
  }
  const check=()=>{
   if(settled)return
   const duration=video.duration
   if(video.readyState>=2&&Number.isFinite(duration)&&duration>0){finish();return}
   if(Number.isFinite(duration)&&duration<=0&&video.readyState>=1)finish(new FrameError('duration','预演视频缺少有效时长',true))
  }
  const onError=()=>finish(new FrameError('decode','预演视频无法解码，请确认是浏览器支持的 MP4（H.264）',true))
  offCancel=media.cancel.onCancel(reason=>finish(cancelError(reason)))
  timer=setTimeout(()=>finish(new FrameError('load-timeout','预演视频加载超时',true)),VIDEO_LOAD_TIMEOUT_MS)
  video.addEventListener('loadedmetadata',check)
  video.addEventListener('loadeddata',check)
  video.addEventListener('canplay',check)
  video.addEventListener('durationchange',check)
  video.addEventListener('error',onError)
  try{
   video.src=objectUrl
   video.load()
  }catch{
   finish(new FrameError('decode','预演视频无法解码，请确认是浏览器支持的 MP4（H.264）',true))
  }
 })
}

async function loadSourceMedia(media:SourceMedia):Promise<SourceMedia>{
 const blob=await fetchSourceBlob(media)
 if(media.cancel.cancelled)throw cancelError(media.cancel.reason)
 let objectUrl=''
 try{objectUrl=URL.createObjectURL(blob)}catch{throw new FrameError('fetch','预演视频读取失败',true)}
 media.objectUrl=objectUrl
 const video=await loadVideoElement(media,objectUrl)
 if(media.cancel.cancelled){teardownVideo(video);throw cancelError(media.cancel.reason)}
 const duration=video.duration
 if(!Number.isFinite(duration)||duration<=0){
  teardownVideo(video)
  throw new FrameError('duration','预演视频缺少有效时长',true)
 }
 media.video=video
 media.durationMs=Math.round(duration*1000)
 media.ready=true
 return media
}

function ensureMedia(session:Session):Promise<SourceMedia>{
 if(session.fatalError)return Promise.reject(session.fatalError)
 if(session.media?.ready)return Promise.resolve(session.media)
 if(!session.mediaPromise){
  const media:SourceMedia={
   src:session.src,cancel:new Cancellation(),controller:new AbortController(),
   video:null,objectUrl:null,durationMs:0,ready:false,
  }
  session.media=media
  session.mediaPromise=loadSourceMedia(media).then(loaded=>{
   if(session.disposed||session.media!==media)throw CANCELLED
   return loaded
  }).catch(error=>{
   if(session.media===media)session.media=null
   session.mediaPromise=null
   cancelSourceMedia(media)
   throw error
  })
 }
 return session.mediaPromise
}

function seekVideo(video:HTMLVideoElement,media:SourceMedia,task:Task,targetSeconds:number):Promise<void>{
 return new Promise<void>((resolve,reject)=>{
  if(task.cancel.cancelled){reject(cancelError(task.cancel.reason));return}
  if(media.cancel.cancelled){reject(cancelError(media.cancel.reason));return}
  let settled=false
  let timer:ReturnType<typeof setTimeout>|undefined
  let offTask=()=>{}
  let offMedia=()=>{}
  const cleanup=()=>{
   if(timer!==undefined)clearTimeout(timer)
   offTask()
   offMedia()
   video.removeEventListener('seeked',onSeeked)
   video.removeEventListener('error',onError)
  }
  const finish=(error?:Error)=>{
   if(settled)return
   settled=true
   cleanup()
   if(error)reject(error)
   else resolve()
  }
  const onSeeked=()=>{
   if(settled)return
   if(Math.abs(video.currentTime-targetSeconds)>SEEK_TOLERANCE_SECONDS){
    finish(new FrameError('seek-mismatch','预演视频无法定位到该时间',true));return
   }
   if(video.readyState<2){finish(new FrameError('decode','预演视频无法解码，请确认是浏览器支持的 MP4（H.264）',true));return}
   finish()
  }
  const onError=()=>finish(new FrameError('decode','预演视频无法解码，请确认是浏览器支持的 MP4（H.264）',true))
  offTask=task.cancel.onCancel(reason=>finish(cancelError(reason)))
  offMedia=media.cancel.onCancel(reason=>finish(cancelError(reason)))
  timer=setTimeout(()=>finish(new FrameError('seek-timeout','预演取帧超时，请重试',true)),SEEK_TIMEOUT_MS)
  video.addEventListener('seeked',onSeeked)
  video.addEventListener('error',onError)
  const before=video.currentTime
  try{
   video.currentTime=targetSeconds
  }catch{
   finish(new FrameError('decode','预演视频无法解码，请确认是浏览器支持的 MP4（H.264）',true));return
  }
  // 浏览器对相同时间点不会触发 seeked：仅当赋值前已在目标时间且已有可绘制帧时才直接完成
  if(!video.seeking&&Math.abs(before-targetSeconds)<=0.001&&video.readyState>=2)finish()
 })
}

async function extractFrame(session:Session,task:Task):Promise<{dataUrl:string;width:number;height:number}>{
 if(session.fatalError)throw session.fatalError
 const media=await raceCancel(task.cancel,ensureMedia(session))
 if(task.cancel.cancelled)throw cancelError(task.cancel.reason)
 if(media.cancel.cancelled)throw cancelError(media.cancel.reason)
 const {video,durationMs,src}=media
 if(!video)throw new FrameError('decode','预演视频无法解码',true)
 if(!isAnimaticSourceAllowed(src))throw new FrameError('invalid-src','预演源无效')
 const ms=task.ms
 if(ms>durationMs+1){
  throw new FrameError('out-of-range',`取帧时间超出预演时长（${(ms/1000).toFixed(2)}s / ${(durationMs/1000).toFixed(2)}s）`)
 }
 if(video.error)throw new FrameError('decode','预演视频无法解码，请确认是浏览器支持的 MP4（H.264）',true)
 const targetSeconds=ms>=durationMs?Math.max(0,(durationMs/1000)-0.02):ms/1000
 notifyPhase(task,'seeking')
 await seekVideo(video,media,task,targetSeconds)
 if(task.cancel.cancelled)throw cancelError(task.cancel.reason)
 if(video.error)throw new FrameError('decode','预演视频无法解码，请确认是浏览器支持的 MP4（H.264）',true)
 if(video.readyState<2)throw new FrameError('decode','预演视频无法解码，请确认是浏览器支持的 MP4（H.264）',true)
 const size=targetFrameSize(video.videoWidth,video.videoHeight)
 if(!size)throw new FrameError('decode','预演视频缺少有效画面尺寸',true)
 let canvas:HTMLCanvasElement
 try{canvas=document.createElement('canvas')}catch{throw new FrameError('export','预演帧导出失败')}
 canvas.width=size.width
 canvas.height=size.height
 try{
  const context=canvas.getContext('2d',{alpha:false})
  if(!context)throw new FrameError('export','预演帧导出失败')
  context.drawImage(video,0,0,size.width,size.height)
  const dataUrl=canvas.toDataURL('image/jpeg',JPEG_QUALITY)
  if(!dataUrl||!dataUrl.startsWith('data:image/'))throw new FrameError('export','预演帧导出失败')
  return {dataUrl,width:size.width,height:size.height}
 }catch(error){
  if(error instanceof FrameError)throw error
  throw new FrameError('export','预演帧导出失败')
 }finally{
  canvas.width=0
  canvas.height=0
 }
}

function toFrameError(error:unknown):FrameError{
 if(error instanceof FrameError)return error
 return new FrameError('fetch','预演视频读取失败',true)
}

function pump(session:Session){
 if(session.running||session.disposed)return
 session.running=true
 clearMediaIdleTimer(session)
 void (async()=>{
  try{
   while(!session.disposed){
    const task=session.queue.shift()
    if(!task)break
    if(task.settled)continue
    if(task.cancel.cancelled||task.waiters<=0){failTask(session,task,{status:'cancelled'});continue}
    let result:AnimaticFrameResult
    try{
     const frame=await extractFrame(session,task)
     if(session.disposed||task.cancel.cancelled||task.waiters<=0){
      result={status:'cancelled'}
     }else{
      rememberFrame(session,task.ms,frame)
      result={status:'ok',ms:task.ms,dataUrl:frame.dataUrl,width:frame.width,height:frame.height}
     }
    }catch(error){
     if(session.disposed||task.cancel.cancelled||isAnimaticCancel(error)){
      result={status:'cancelled'}
     }else{
      const frameError=toFrameError(error)
      result={status:'error',code:frameError.code,message:frameError.message}
      if(frameError.fatal){
       if(!session.fatalError)session.fatalError=frameError
       // 同一坏视频/超时：排队的其余任务一并失败，避免重复请求与重复等待
       for(const queued of session.queue.splice(0)){
        if(queued===task)continue
        if(queued.cancel.cancelled||queued.waiters<=0)failTask(session,queued,{status:'cancelled'})
        else failTask(session,queued,{status:'error',code:frameError.code,message:frameError.message})
       }
       releaseSessionMedia(session)
      }
     }
    }
    failTask(session,task,result)
   }
  }finally{
   session.running=false
   if(!session.disposed){
    if(session.queue.length)pump(session)
    else{
     scheduleMediaIdleRelease(session)
     releaseSessionIfUnused(session)
    }
   }
  }
 })()
}

function immediateFailure(code:AnimaticFrameErrorCode,message:string):AnimaticFrameHandle{
 return {promise:Promise.resolve({status:'error',code,message}),release:()=>{}}
}

/**
 * 获取某预演视频在指定毫秒的真实帧。
 * 同 src 共享一次整段下载与单个 video 串行队列；结果按 src + 时间缓存复用。
 * 组件必须在切换或卸载时 release；成功挂载期间保持订阅可复用已有帧，全部释放后立即释放会话。
 */
export function requestAnimaticFrame(src:string,frameMs:number,onPhase?:(phase:AnimaticFramePhase)=>void):AnimaticFrameHandle{
 const ms=normalizeFrameMs(frameMs)
 if(!isAnimaticSourceAllowed(src))return immediateFailure('invalid-src','预演源无效')
 if(ms===null)return immediateFailure('invalid-ms','取帧时间无效')
 const session=getOrCreateSession(src)
 session.subscribers+=1
 touchSession(session)
 // 失败后的首次新请求重试一次（同批挂载的任务已在失败时统一结束，不会造成重复下载）
 if(session.fatalError&&!session.running&&session.queue.length===0&&session.tasks.size===0){
  session.fatalError=null
  releaseSessionMedia(session)
 }
 let task:Task|null=null
 let promise:Promise<AnimaticFrameResult>
 const cached=session.frames.get(ms)
 if(cached){
  cached.lastUsed=now()
  promise=Promise.resolve({status:'ok',ms,dataUrl:cached.dataUrl,width:cached.width,height:cached.height})
 }else{
  task=session.tasks.get(ms)??null
  if(!task){
   let resolveFn!:(result:AnimaticFrameResult)=>void
   const pending=new Promise<AnimaticFrameResult>(resolve=>{resolveFn=resolve})
   task={ms,waiters:0,settled:false,cancel:new Cancellation(),resolve:resolveFn,promise:pending,observers:new Set()}
   session.tasks.set(ms,task)
   session.queue.push(task)
  }
  task.waiters+=1
  if(onPhase)task.observers.add(onPhase)
  promise=task.promise
  clearMediaIdleTimer(session)
  pump(session)
 }
 let released=false
 const handleTask=task
 return {
  promise,
  release(){
   if(released)return
   released=true
   session.subscribers=Math.max(0,session.subscribers-1)
   session.lastUsed=now()
   if(handleTask){
    if(onPhase)handleTask.observers.delete(onPhase)
    if(!handleTask.settled){
     handleTask.waiters=Math.max(0,handleTask.waiters-1)
     if(handleTask.waiters===0){
      handleTask.cancel.cancel(CANCELLED)
      if(session.tasks.get(ms)===handleTask)session.tasks.delete(ms)
      if(!session.running&&!session.disposed)pump(session)
     }
    }
   }
   releaseSessionIfUnused(session)
  },
 }
}
