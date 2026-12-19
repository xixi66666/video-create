<script setup lang="ts">
import {computed,onBeforeUnmount,reactive,ref,watch} from 'vue'
import type {Asset} from '../lib/domain'
import {useWorkbench} from '../stores/workbench'
import Icon from './Icon.vue'
import {
  analyzeFaceGeometry,
  compareFaceGeometryViews,
  faceGeometryStatusLabels,
  faceGeometryViewLabels,
  faceGeometryViews,
  isAllowedFaceAssetRef,
  isFaceGeometryImageAsset,
  issueFaceGeometry,
  FACE_GEOMETRY_COMPARE_DISCLAIMER,
  FACE_GEOMETRY_DISCLAIMER,
  FACE_GEOMETRY_INSTALL_HINT,
  FACE_GEOMETRY_LIMITS,
  FACE_GEOMETRY_MAX_ANALYSIS_SIDE,
  type FaceGeometryAnalysis,
  type FaceGeometryView,
} from '../lib/face-geometry'
import {createFaceGeometryEngine,decodeFaceImage,FaceGeometryEngineUnavailableError,type DecodedFaceImage,type FaceGeometryEngine} from '../lib/face-geometry-runtime'

const props=defineProps<{assets:Partial<Record<FaceGeometryView,Asset>>}>()
const emit=defineEmits<{suggest:[value:string]}>()

const results=reactive<Partial<Record<FaceGeometryView,FaceGeometryAnalysis>>>({})
const pendingView=ref<FaceGeometryView|null>(null)
const stage=ref('')
const engineStatus=ref<'idle'|'loading'|'ready'|'unavailable'>('idle')
const engineMessage=ref('')
const adopted=ref<{view:FaceGeometryView;value:string}|null>(null)
let engine:FaceGeometryEngine|null=null
let enginePromise:Promise<FaceGeometryEngine>|null=null
let activeAbort:AbortController|null=null
let runToken=0
let unmounted=false

const hasAnyAsset=computed(()=>faceGeometryViews.some(view=>!!props.assets[view]))
const engineLabel=computed(()=>engineStatus.value==='loading'?'正在加载本机模型…':engineStatus.value==='ready'?'本机模型已就绪':engineStatus.value==='unavailable'?'本机模型未就绪':'点击分析后按需加载本机模型')

interface RatioRow {label:string;value:string}
interface CardModel {
  view:FaceGeometryView
  label:string
  hasAsset:boolean
  assetName:string
  statusText:string
  statusKind:'ok'|'info'|'warn'|'idle'|'empty'
  message:string
  ok:boolean
  primaryLabel:string
  reasons:string[]
  alternatives:string[]
  value:string
  ratioRows:RatioRow[]
  warnings:string[]
  adopted:boolean
  busy:boolean
  busyText:string
  buttonText:string
}

function ratioRowsOf(result:FaceGeometryAnalysis):RatioRow[] {
  const ratios=result.ratios
  if(!ratios) return []
  return [
    {label:'长宽比（额顶–下巴 / 颧骨宽）',value:ratios.lengthToWidth.toFixed(2)},
    {label:'额宽 / 颧骨宽',value:ratios.foreheadToCheek.toFixed(2)},
    {label:'下颌宽 / 颧骨宽',value:ratios.jawToCheek.toFixed(2)},
    {label:'下巴宽 / 下颌宽',value:ratios.chinToJaw.toFixed(2)},
    {label:'左右偏转差',value:`${Math.round(ratios.yawAsymmetry*100)}%`},
    {label:'双眼连线倾斜',value:`${ratios.rollDegrees.toFixed(1)}°`},
    ...(result.pose?[{label:'3D 姿态（俯仰 / 偏航 / 翻滚）',value:`${result.pose.pitchDegrees.toFixed(1)}° / ${result.pose.yawDegrees.toFixed(1)}° / ${result.pose.rollDegrees.toFixed(1)}°`}]:[{label:'俯仰核验',value:'未核验（历史输入未提供 3D 姿态矩阵）'}]),
    {label:'人脸高度',value:`${Math.round(ratios.faceHeightPx)}px（占画面 ${Math.round(ratios.faceHeightRatio*100)}%）`},
  ]
}

const cards=computed<CardModel[]>(()=>faceGeometryViews.map(view=>{
  const asset=props.assets[view]
  const result=results[view]
  const suggestion=result?.status==='OK'?result.suggestion:undefined
  const value=suggestion?.value??''
  const statusKind:CardModel['statusKind']=!asset?'empty':!result?'idle':result.status==='OK'?'ok':(result.status==='UNAVAILABLE'||result.status==='ERROR')?'warn':'info'
  const busy=pendingView.value===view
  const label=faceGeometryViewLabels[view]
  return {
    view,
    label,
    hasAsset:!!asset,
    assetName:asset?.name??'未关联素材',
    statusText:!asset?'无素材':result?faceGeometryStatusLabels[result.status]:'未分析',
    statusKind,
    message:result?.message??'',
    ok:result?.status==='OK',
    primaryLabel:suggestion?.primary.label??'',
    reasons:suggestion?.primary.reasons??[],
    alternatives:(suggestion?.alternatives??[]).map(item=>item.label),
    value,
    ratioRows:result?ratioRowsOf(result):[],
    warnings:result?.warnings??[],
    adopted:!!adopted.value&&adopted.value.view===view&&adopted.value.value===value,
    busy,
    busyText:stage.value||'分析中…',
    buttonText:busy?(stage.value||'分析中…'):result?`重新分析${label}视图`:`分析${label}视图`,
  }
}))

const comparison=computed(()=>compareFaceGeometryViews(results))
const validCards=computed(()=>comparison.value.validViews.map(view=>{
  const result=results[view]
  const ratios=result?.ratios
  return {
    view,
    label:faceGeometryViewLabels[view],
    shape:result?.suggestion?.primary.label??'',
    ratios:ratios?[
      {label:'长宽比',value:ratios.lengthToWidth.toFixed(2)},
      {label:'下颌/颧骨',value:ratios.jawToCheek.toFixed(2)},
      {label:'额/颧骨',value:ratios.foreheadToCheek.toFixed(2)},
      {label:'下巴/下颌',value:ratios.chinToJaw.toFixed(2)},
    ]:[]
  }
}))

async function ensureEngine():Promise<FaceGeometryEngine>{
  if(engine) return engine
  if(!enginePromise){
    engineStatus.value='loading'
    engineMessage.value='正在读取本机模型与 WASM（首次加载约需数秒，不联网，也不会上传素材）。'
    enginePromise=createFaceGeometryEngine().then(instance=>{
      if(unmounted){instance.close();throw new FaceGeometryEngineUnavailableError('分析已取消。')}
      engine=instance
      engineStatus.value='ready'
      engineMessage.value='本机模型与 WASM 已就绪，仅在当前浏览器本地计算。'
      return instance
    }).catch(error=>{
      enginePromise=null
      engineStatus.value='unavailable'
      engineMessage.value=error instanceof Error?error.message:FACE_GEOMETRY_INSTALL_HINT
      throw error
    })
  }
  return enginePromise
}

function disposeEngine(){
  const current=engine
  engine=null
  enginePromise=null
  if(current){
    try{current.close()}catch{}
  }
  engineStatus.value='idle'
  engineMessage.value=''
}

async function readAssetBlob(asset:Asset,signal:AbortSignal):Promise<{blob:Blob;revokeUrl:string}>{
  const ref=String(asset.fileRef??'')
  if(!isAllowedFaceAssetRef(ref)) throw new Error('仅支持读取本项目素材文件引用（/api/v1/files/… 或旧版 indexeddb 素材），已拒绝其他地址。')
  let url=ref
  let revokeUrl=''
  if(ref.startsWith('indexeddb:')){
    try{
      url=await useWorkbench().assetUrl(asset)
      if(url.startsWith('blob:')) revokeUrl=url
    }catch{
      throw new Error('旧版本地素材已丢失或无法读取，请重新上传该素材后再分析。')
    }
  }
  const release=()=>{if(revokeUrl){URL.revokeObjectURL(revokeUrl);revokeUrl=''}}
  let response:Response
  try{
    response=await fetch(url,{signal,cache:'no-store'})
  }catch(error){
    release()
    if(signal.aborted||(error instanceof DOMException&&error.name==='AbortError')) throw error
    throw new Error('无法读取该视图的素材原件，请检查素材是否仍保存在本项目存储中。')
  }
  if(!response.ok){
    release()
    throw new Error(`无法读取该视图的素材原件（HTTP ${response.status}），请检查素材是否仍保存在本项目存储中。`)
  }
  const contentType=response.headers.get('content-type')??''
  if(/text\/html/i.test(contentType)){
    release()
    throw new Error('素材地址返回的是页面而不是图片，已停止分析。')
  }
  let blob:Blob
  try{
    blob=await response.blob()
  }catch(error){
    release()
    if(signal.aborted) throw error
    throw new Error('读取素材原件中断，请重试。')
  }
  if(!blob.size){
    release()
    throw new Error('素材原件为空，无法分析。')
  }
  return {blob,revokeUrl}
}

function resetForAssetsChanged(){
  runToken++
  if(activeAbort){activeAbort.abort();activeAbort=null}
  pendingView.value=null
  stage.value=''
  for(const view of faceGeometryViews) delete results[view]
  adopted.value=null
}

watch(()=>faceGeometryViews.map(view=>props.assets[view]?.id??'').join('|'),(next,previous)=>{
  if(previous!==undefined&&next!==previous) resetForAssetsChanged()
})

onBeforeUnmount(()=>{
  unmounted=true
  runToken++
  if(activeAbort){activeAbort.abort();activeAbort=null}
  disposeEngine()
})

async function analyze(view:FaceGeometryView){
  if(pendingView.value) return
  const asset=props.assets[view]
  if(!asset) return
  if(!isFaceGeometryImageAsset(asset)){
    results[view]=issueFaceGeometry(view,'ERROR','仅支持分析图片素材（image/*）；当前素材类型不支持。')
    return
  }
  if(view==='side'){
    results[view]=issueFaceGeometry(view,'SIDE_VIEW','侧面视图不参与正面脸型比例分析，仅作侧面参考；请以正面视图为准。')
    return
  }
  if(!isAllowedFaceAssetRef(asset.fileRef)){
    results[view]=issueFaceGeometry(view,'ERROR','仅支持读取本项目素材文件引用（/api/v1/files/… 或旧版 indexeddb 素材），已拒绝其他地址。')
    return
  }
  const token=++runToken
  const controller=new AbortController()
  activeAbort=controller
  pendingView.value=view
  stage.value='正在读取素材原件…'
  let revokeUrl=''
  let decoded:DecodedFaceImage|null=null
  let canvas:HTMLCanvasElement|null=null
  try{
    const loaded=await readAssetBlob(asset,controller.signal)
    revokeUrl=loaded.revokeUrl
    if(token!==runToken) return
    const image=await decodeFaceImage(loaded.blob).catch(()=>null)
    if(!image){
      if(token!==runToken) return
      results[view]=issueFaceGeometry(view,'ERROR','素材原件不是可解析的图片，或图片已损坏，请换用有效的正脸图片。')
      return
    }
    decoded=image
    if(token!==runToken) return
    if(Math.min(image.width,image.height)<FACE_GEOMETRY_LIMITS.minImageSide){
      results[view]=analyzeFaceGeometry({view,faces:[],image:{width:image.width,height:image.height},original:{width:image.width,height:image.height}})
      return
    }
    stage.value='正在加载本机模型（首次约需数秒，不联网）…'
    const loadedEngine=await ensureEngine()
    if(token!==runToken) return
    const prepared=(()=>{try{return image.drawToCanvas(FACE_GEOMETRY_MAX_ANALYSIS_SIDE)}catch{return null}})()
    if(!prepared){
      results[view]=issueFaceGeometry(view,'ERROR','当前浏览器无法在本地准备图片画布，请换用支持 Canvas 的现代浏览器。')
      return
    }
    canvas=prepared.canvas
    stage.value='正在本地检测关键点与计算脸型比例…'
    await new Promise<void>(resolve=>setTimeout(resolve,0))
    if(token!==runToken) return
    const detection=(()=>{try{return loadedEngine.detect(prepared.canvas)}catch{return null}})()
    if(!detection){
      results[view]=issueFaceGeometry(view,'ERROR','本机人脸关键点推理失败，请重试；若仍失败请运行 node scripts/prepare-face-geometry.mjs --verify 校验本机模型与 WASM。')
      return
    }
    if(token!==runToken) return
    results[view]=analyzeFaceGeometry({view,faces:detection.faces,poseMatrices:detection.poseMatrices,image:{width:prepared.width,height:prepared.height},original:{width:image.width,height:image.height}})
  }catch(error){
    if(token!==runToken) return
    if(error instanceof DOMException&&error.name==='AbortError') return
    const message=error instanceof Error&&error.message?error.message:'分析失败，请重试。'
    results[view]=issueFaceGeometry(view,error instanceof FaceGeometryEngineUnavailableError?'UNAVAILABLE':'ERROR',message)
  }finally{
    if(canvas){canvas.width=0;canvas.height=0}
    if(decoded){decoded.close();decoded=null}
    if(revokeUrl){URL.revokeObjectURL(revokeUrl);revokeUrl=''}
    if(token===runToken){activeAbort=null;pendingView.value=null;stage.value=''}
  }
}

function adopt(view:FaceGeometryView){
  const result=results[view]
  const value=result?.status==='OK'?result.suggestion?.value:''
  if(!value) return
  emit('suggest',value)
  adopted.value={view,value}
}
</script>

<template>
 <section class="face-geometry-panel" aria-label="脸型几何参考">
  <div class="fg-head">
   <div>
    <h3><Icon name="Shapes" :size="16"/>脸型几何参考（本机近似分析）</h3>
    <p class="fg-intro">只在你点击「分析」后读取该视图在本项目的素材原件，并在当前浏览器本机用 MediaPipe Face Landmarker 估算脸部比例；图片不会上传，不调用付费模型。分析完成后可横向对比有效视图，只有点击「采用此建议」才会把结果写入编辑中的脸型字段。</p>
   </div>
   <span :class="['fg-engine-badge',engineStatus]" role="status">{{engineLabel}}</span>
  </div>
  <p class="fg-disclaimer" role="note">{{FACE_GEOMETRY_DISCLAIMER}}</p>
  <p v-if="engineStatus==='unavailable'&&engineMessage" class="fg-engine-error" role="alert">{{engineMessage}}</p>
  <p v-if="!hasAnyAsset" class="fg-empty" role="status">当前人物档案还没有关联任何视图素材。请先在人物档案中绑定正面、侧面等图片，再回到这里点击分析。</p>
  <div v-else class="fg-grid">
   <article v-for="card in cards" :key="card.view" class="fg-card" :data-geometry-view="card.view">
    <div class="fg-card-head">
     <div class="fg-view-name"><b>{{card.label}}视图</b><small>{{card.assetName}}</small></div>
     <span class="fg-badge" :class="card.statusKind">{{card.statusText}}</span>
    </div>
    <button type="button" class="btn fg-btn" :class="card.ok?'':'primary'" :disabled="!card.hasAsset||!!pendingView" :aria-label="card.buttonText" @click="analyze(card.view)">{{card.buttonText}}</button>
    <p v-if="card.busy" class="fg-pending" role="status">{{card.busyText}}</p>
    <template v-if="card.message">
     <p class="fg-message" :class="card.ok?'ok':'issue'">{{card.message}}</p>
     <template v-if="card.ok">
      <div class="fg-suggestion">
       <div class="fg-suggestion-head"><span>脸型建议</span><b>{{card.primaryLabel}}</b></div>
       <p class="fg-value">将写入脸型：{{card.value}}</p>
       <ul class="fg-reasons"><li v-for="(reason,index) in card.reasons" :key="index">{{reason}}</li></ul>
       <p v-if="card.alternatives.length" class="fg-alt">近似备选：{{card.alternatives.join('、')}}</p>
       <div class="fg-adopt-row">
        <button type="button" class="btn primary fg-btn" :aria-label="`采用${card.label}视图建议`" @click="adopt(card.view)">采用此建议</button>
        <span v-if="card.adopted" class="fg-adopted" role="status">已发送到编辑中的脸型字段，请保存人物档案后生效。</span>
       </div>
       <p class="fg-tailnote">只会填入编辑中的脸型字段，不会自动保存档案，也不会输出任何身份分。</p>
      </div>
      <dl class="fg-ratios">
       <div v-for="row in card.ratioRows" :key="row.label"><dt>{{row.label}}</dt><dd>{{row.value}}</dd></div>
      </dl>
      <ul v-if="card.warnings.length" class="fg-warnings"><li v-for="(warning,index) in card.warnings" :key="index">{{warning}}</li></ul>
     </template>
    </template>
   </article>
  </div>
  <section class="fg-compare" aria-label="有效视图横向对比">
   <div class="fg-compare-head">
    <div><h4>有效视图横向对比</h4><p>只统计通过单人正脸、清晰度、姿态与遮挡检查的视图；侧面视图不参与正面脸型比例。</p></div>
    <span class="fg-badge" :class="comparison.consistency==='CONSISTENT'?'ok':comparison.consistency==='MIXED'?'warn':'idle'">{{comparison.label}}</span>
   </div>
   <p class="fg-compare-message">{{comparison.message}}</p>
   <div v-if="validCards.length" class="fg-compare-grid">
    <article v-for="item in validCards" :key="item.view" class="fg-compare-card">
     <b>{{item.label}} · {{item.shape}}</b>
     <p v-for="row in item.ratios" :key="row.label">{{row.label}} {{row.value}}</p>
    </article>
   </div>
   <div v-if="comparison.invalidViews.length" class="fg-invalid-list">
    <p>未参与对比的视图：</p>
    <ul><li v-for="item in comparison.invalidViews" :key="item.view"><b>{{faceGeometryViewLabels[item.view]}}</b>：{{faceGeometryStatusLabels[item.status]}} —— {{item.message}}</li></ul>
   </div>
   <p v-for="(warning,index) in comparison.warnings" :key="index" class="fg-warning">{{warning}}</p>
   <p class="fg-disclaimer" role="note">{{FACE_GEOMETRY_COMPARE_DISCLAIMER}}</p>
  </section>
 </section>
</template>

<style scoped>
.face-geometry-panel{--fg-ink:var(--ink,#18213D);--fg-muted:var(--muted,#596781);--fg-line:var(--line,#DFE5F0);--fg-accent:var(--accent,#5146E5);--fg-soft:var(--soft,#EEEDFF);display:flex;flex-direction:column;gap:12px;min-width:0;max-width:100%;padding:16px;border:1px solid #E5E9F2;border-radius:14px;background:#FBFCFE;color:var(--fg-ink)}
.fg-head{display:flex;align-items:flex-start;justify-content:space-between;gap:10px 12px;flex-wrap:wrap;min-width:0}
.fg-head>div{flex:1 1 240px;min-width:0}
.fg-head h3{display:flex;align-items:center;gap:8px;margin:0;font-size:15px;font-weight:650;line-height:1.4;letter-spacing:-.005em;color:var(--fg-ink);overflow-wrap:anywhere}
.fg-head h3 svg{width:30px;height:30px;padding:7px;flex:none;border-radius:9px;background:var(--fg-soft);color:var(--fg-accent);box-sizing:border-box}
.fg-intro{margin:7px 0 0;font-size:13px;line-height:1.7;color:var(--fg-muted);overflow-wrap:anywhere}
.fg-engine-badge{display:inline-flex;align-items:center;gap:6px;flex:none;max-width:100%;padding:5px 10px;border:1px solid #E3E8F2;border-radius:999px;background:#fff;color:#52607A;font-size:12px;font-weight:600;line-height:1.45;overflow-wrap:anywhere}
.fg-engine-badge::before{content:"";width:7px;height:7px;flex:none;border-radius:50%;background:#A4AEC2}
.fg-engine-badge.ready{border-color:#C9E6DB;background:#F1FAF6;color:#24624E}
.fg-engine-badge.ready::before{background:var(--green,#08775D)}
.fg-engine-badge.loading{border-color:#D5D1FB;background:#F6F5FF;color:#423BA3}
.fg-engine-badge.loading::before{background:var(--fg-accent)}
.fg-engine-badge.unavailable{border-color:#F4D4CB;background:#FDF3EF;color:#963A29}
.fg-engine-badge.unavailable::before{background:#B54734}
.fg-disclaimer{margin:0;padding:9px 11px;border:1px solid #E8ECF3;border-radius:10px;background:#F4F6FA;color:#616D84;font-size:12px;line-height:1.7;overflow-wrap:anywhere}
.fg-engine-error{margin:0;padding:10px 12px;border:1px solid #F4D4CB;border-radius:10px;background:#FDF3EF;color:#963A29;font-size:13px;line-height:1.65;overflow-wrap:anywhere}
.fg-empty{margin:0;padding:12px;border:1px dashed #CFD7E7;border-radius:10px;background:#fff;color:var(--fg-muted);font-size:13px;line-height:1.7;overflow-wrap:anywhere}
.fg-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(240px,100%),1fr));gap:12px;min-width:0}
.fg-card{display:flex;flex-direction:column;gap:10px;min-width:0;padding:13px;border:1px solid var(--fg-line);border-radius:12px;background:#fff;box-shadow:0 1px 2px rgba(24,33,61,.03)}
.fg-card-head{display:flex;align-items:flex-start;justify-content:space-between;gap:8px;flex-wrap:wrap;min-width:0}
.fg-view-name{flex:1 1 110px;min-width:0}
.fg-view-name b{display:block;font-size:14px;font-weight:650;line-height:1.45;color:var(--fg-ink)}
.fg-view-name small{display:block;margin-top:3px;font-size:12px;line-height:1.5;color:#748097;overflow-wrap:anywhere}
.fg-badge{flex:none;padding:3px 8px;border-radius:6px;background:#EEF1F7;color:#5B6780;font-size:12px;font-weight:600;line-height:1.45;white-space:nowrap}
.fg-badge.ok{border:1px solid #C9E6DB;background:#F1FAF6;color:#24624E}
.fg-badge.info{border:1px solid #D5D1FB;background:#F5F4FF;color:#423BA3}
.fg-badge.warn{border:1px solid #F0DCC0;background:#FFF8ED;color:#85551F}
.fg-badge.idle{border:1px solid #E4E9F2;background:#F7F8FC;color:#5F6B83}
.fg-badge.empty{border:1px solid #E7EBF2;background:#F7F8FB;color:#818CA1}
.face-geometry-panel .btn{display:inline-flex;align-items:center;justify-content:center;gap:6px;min-height:38px;padding:0 13px;border:1px solid var(--fg-line);border-radius:10px;background:#fff;color:#35415C;font:inherit;font-size:13px;font-weight:600;line-height:1.35;white-space:normal;text-align:center;cursor:pointer;box-sizing:border-box;transition:background .15s,border-color .15s,box-shadow .15s}
.face-geometry-panel .btn:hover:not(:disabled){border-color:#C5CCDE;background:#F5F7FB}
.face-geometry-panel .btn.primary{border-color:var(--fg-accent);background:var(--fg-accent);color:#fff;box-shadow:0 4px 12px rgba(81,70,229,.16)}
.face-geometry-panel .btn.primary:hover:not(:disabled){border-color:#4338D1;background:#4338D1}
.face-geometry-panel .btn:disabled{opacity:.48;cursor:not-allowed;box-shadow:none}
.face-geometry-panel .btn:focus-visible{outline:2px solid var(--fg-accent);outline-offset:2px}
.face-geometry-panel .fg-btn{width:100%;min-height:38px;padding:8px 10px;font-size:13px;line-height:1.45}
.fg-pending{margin:0;font-size:13px;line-height:1.6;color:#4A459F;overflow-wrap:anywhere}
.fg-message{margin:0;padding:9px 11px;border:1px solid #E5EAF3;border-radius:9px;background:#F6F8FB;color:#4B576E;font-size:13px;line-height:1.65;overflow-wrap:anywhere}
.fg-message.ok{border-color:#CFE8DE;background:#F2FAF7;color:#22604D}
.fg-message.issue{border-color:#F0DCC0;background:#FFF8ED;color:#85551F}
.fg-suggestion{display:flex;flex-direction:column;gap:8px;min-width:0;padding-top:10px;border-top:1px solid #EEF1F6}
.fg-suggestion-head{display:flex;align-items:baseline;justify-content:space-between;gap:8px;flex-wrap:wrap;font-size:12px;color:#6E7A91}
.fg-suggestion-head b{font-size:15px;font-weight:650;line-height:1.4;color:var(--fg-ink)}
.fg-value{margin:0;padding:7px 9px;border-radius:8px;background:#F3F5FA;color:#39465F;font-size:13px;line-height:1.65;overflow-wrap:anywhere}
.fg-reasons{margin:0;padding-left:17px;display:flex;flex-direction:column;gap:4px;font-size:13px;line-height:1.65;color:#4F5B72}
.fg-reasons li{overflow-wrap:anywhere}
.fg-alt{margin:0;font-size:12px;line-height:1.6;color:#6F7B92;overflow-wrap:anywhere}
.fg-adopt-row{display:flex;align-items:center;gap:8px;flex-wrap:wrap;min-width:0}
.face-geometry-panel .fg-adopt-row .fg-btn{flex:0 1 auto;width:auto;min-height:40px;padding:0 14px}
.fg-adopted{font-size:12px;line-height:1.6;color:#22604D;overflow-wrap:anywhere}
.fg-tailnote{margin:0;font-size:12px;line-height:1.6;color:#748097;overflow-wrap:anywhere}
.fg-ratios{display:grid;gap:0;margin:0;min-width:0}
.fg-ratios>div{display:flex;align-items:baseline;justify-content:space-between;gap:8px;min-width:0;padding:5px 0;border-bottom:1px solid #F0F3F8;font-size:12px;line-height:1.55}
.fg-ratios>div:last-child{border-bottom:0;padding-bottom:0}
.fg-ratios dt{min-width:0;color:#6C7890;overflow-wrap:anywhere}
.fg-ratios dd{flex:0 0 auto;max-width:52%;margin:0;color:#2F3C57;font-weight:600;text-align:right;overflow-wrap:anywhere;font-variant-numeric:tabular-nums}
.fg-warnings{margin:0;padding-left:17px;font-size:12px;line-height:1.65;color:#85551F;overflow-wrap:anywhere}
.fg-compare{display:flex;flex-direction:column;gap:10px;min-width:0;padding:14px;border:1px solid #E5E9F2;border-radius:12px;background:#F6F8FC}
.fg-compare-head{display:flex;align-items:flex-start;justify-content:space-between;gap:8px 10px;flex-wrap:wrap;min-width:0}
.fg-compare-head>div{flex:1 1 220px;min-width:0}
.fg-compare-head h4{margin:0;font-size:14px;font-weight:650;line-height:1.45;color:var(--fg-ink)}
.fg-compare-head p{margin:4px 0 0;font-size:12px;line-height:1.65;color:#6C7890;overflow-wrap:anywhere}
.fg-compare-message{margin:0;font-size:13px;line-height:1.65;color:#3C4961;overflow-wrap:anywhere}
.fg-compare-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(156px,100%),1fr));gap:8px;min-width:0}
.fg-compare-card{min-width:0;padding:10px;border:1px solid #E4E9F2;border-radius:10px;background:#fff}
.fg-compare-card b{font-size:13px;font-weight:650;line-height:1.45;color:var(--fg-ink);overflow-wrap:anywhere}
.fg-compare-card p{margin:4px 0 0;font-size:12px;line-height:1.6;color:#55617A;overflow-wrap:anywhere}
.fg-invalid-list{font-size:12px;line-height:1.7;color:#744F24;overflow-wrap:anywhere}
.fg-invalid-list p{margin:0 0 2px;font-weight:600}
.fg-invalid-list ul{margin:0;padding-left:16px;display:flex;flex-direction:column;gap:3px}
.fg-invalid-list li{overflow-wrap:anywhere}
.fg-warning{margin:0;font-size:12px;line-height:1.65;color:#85551F;overflow-wrap:anywhere}
@media(max-width:700px){
 .face-geometry-panel{padding:12px}
 .fg-head h3{font-size:14px}
 .fg-intro{font-size:12.5px}
 .fg-btn,.face-geometry-panel .fg-adopt-row .fg-btn{width:100%;flex:1 1 100%;min-height:44px}
 .fg-ratios>div{flex-wrap:wrap}
 .fg-ratios dd{max-width:100%;text-align:left}
 .fg-compare{padding:12px}
}
@media(prefers-reduced-motion:reduce){
 .face-geometry-panel .btn{transition:none}
}
</style>
