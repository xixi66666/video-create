<script setup lang="ts">
import {computed,onBeforeUnmount,reactive,ref,watch} from 'vue'
import type {Asset} from '../lib/domain'
import {useWorkbench} from '../stores/workbench'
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
    <h3>脸型几何参考（本机近似分析）</h3>
    <p class="fg-intro">只在你点击「分析」后读取该视图在本项目的素材原件，并在当前浏览器本机用 MediaPipe Face Landmarker 估算脸部比例；图片不会上传，不调用付费模型。分析完成后可横向对比有效视图，只有点击「采用此建议」才会把结果写入编辑中的脸型字段。</p>
   </div>
   <span class="fg-engine-badge" role="status">{{engineLabel}}</span>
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
.face-geometry-panel{border:1px solid #e6e9f0;border-radius:11px;padding:16px;display:flex;flex-direction:column;gap:12px;min-width:0;color:#293245;background:#fff}
.fg-head{display:flex;justify-content:space-between;gap:10px;align-items:flex-start;flex-wrap:wrap}
.fg-head>div{min-width:0;flex:1 1 220px}
.fg-head h3{margin:0;font-size:13px;color:#2f3848}
.fg-intro{margin:6px 0 0;font-size:11px;line-height:1.7;color:#647089;overflow-wrap:anywhere}
.fg-engine-badge{font-size:10px;line-height:1.5;padding:4px 8px;border-radius:6px;background:#f1f3f8;color:#5b657d;max-width:100%;overflow-wrap:anywhere}
.fg-disclaimer{margin:0;font-size:10px;line-height:1.7;color:#6f7869;background:#f7f8fb;border-radius:8px;padding:8px 10px;overflow-wrap:anywhere}
.fg-engine-error{margin:0;padding:8px 10px;border-radius:8px;background:#fff2ed;color:#a04428;font-size:10px;line-height:1.7;overflow-wrap:anywhere}
.fg-empty{margin:0;font-size:11px;line-height:1.7;color:#7a8291;overflow-wrap:anywhere}
.fg-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(230px,100%),1fr));gap:12px;min-width:0}
.fg-card{border:1px solid #e7eaf1;border-radius:10px;padding:12px;display:flex;flex-direction:column;gap:9px;min-width:0;background:#fcfcfe}
.fg-card-head{display:flex;justify-content:space-between;gap:8px;align-items:flex-start;flex-wrap:wrap}
.fg-view-name{min-width:0;flex:1 1 110px}
.fg-view-name b{display:block;font-size:12px;color:#2f3848}
.fg-view-name small{display:block;font-size:10px;color:#7a8291;margin-top:3px;overflow-wrap:anywhere}
.fg-badge{font-size:9px;line-height:1.5;padding:3px 7px;border-radius:5px;background:#eff1f5;color:#687180;white-space:nowrap}
.fg-badge.ok{background:#edf5ef;color:#45765c}
.fg-badge.info{background:#eef0fb;color:#525ab0}
.fg-badge.warn{background:#fff2ed;color:#a04428}
.fg-badge.idle{background:#f1f3f8;color:#67718a}
.fg-badge.empty{background:#f5f5f7;color:#8b93a3}
.fg-btn{width:100%;min-height:34px;padding:7px 10px;font-size:11px;white-space:normal;line-height:1.5;text-align:center}
.fg-pending{margin:0;font-size:10px;line-height:1.6;color:#525ab0;overflow-wrap:anywhere}
.fg-message{margin:0;font-size:11px;line-height:1.7;overflow-wrap:anywhere;padding:8px 9px;border-radius:8px;background:#f5f6fa;color:#4b5567}
.fg-message.ok{background:#edf5ef;color:#38634c}
.fg-message.issue{background:#fff5ef;color:#8c4a2e}
.fg-suggestion{display:flex;flex-direction:column;gap:6px;min-width:0}
.fg-suggestion-head{display:flex;justify-content:space-between;align-items:baseline;gap:8px;flex-wrap:wrap;font-size:11px;color:#647089}
.fg-suggestion-head b{font-size:13px;color:#293245}
.fg-value{margin:0;font-size:10px;line-height:1.7;color:#3c4557;background:#f3f4f9;border-radius:6px;padding:6px 8px;overflow-wrap:anywhere}
.fg-reasons{margin:0;padding-left:16px;display:flex;flex-direction:column;gap:3px;font-size:10px;line-height:1.65;color:#555d6c}
.fg-reasons li{overflow-wrap:anywhere}
.fg-alt{margin:0;font-size:10px;line-height:1.6;color:#7c8575;overflow-wrap:anywhere}
.fg-adopt-row{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.fg-adopt-row .fg-btn{width:auto;flex:1 1 120px}
.fg-adopted{font-size:10px;line-height:1.6;color:#38634c;overflow-wrap:anywhere}
.fg-tailnote{margin:0;font-size:9px;line-height:1.6;color:#7c8575;overflow-wrap:anywhere}
.fg-ratios{margin:0;display:grid;gap:4px}
.fg-ratios>div{display:flex;justify-content:space-between;gap:8px;font-size:10px;line-height:1.6;min-width:0}
.fg-ratios dt{color:#7a8291;min-width:0;overflow-wrap:anywhere}
.fg-ratios dd{margin:0;color:#3c4557;font-weight:500;text-align:right;overflow-wrap:anywhere;flex:0 0 auto}
.fg-warnings{margin:0;padding-left:16px;font-size:10px;line-height:1.65;color:#8b744e;overflow-wrap:anywhere}
.fg-compare{border-top:1px solid #e6e9f0;padding-top:12px;display:flex;flex-direction:column;gap:8px;min-width:0}
.fg-compare-head{display:flex;justify-content:space-between;gap:10px;align-items:flex-start;flex-wrap:wrap}
.fg-compare-head>div{min-width:0;flex:1 1 200px}
.fg-compare-head h4{margin:0;font-size:12px;color:#2f3848}
.fg-compare-head p{margin:4px 0 0;font-size:10px;line-height:1.6;color:#7a8291;overflow-wrap:anywhere}
.fg-compare-message{margin:0;font-size:11px;line-height:1.7;color:#3c4557;overflow-wrap:anywhere}
.fg-compare-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(160px,100%),1fr));gap:8px;min-width:0}
.fg-compare-card{border:1px solid #e7eaf1;border-radius:8px;padding:9px;min-width:0;background:#fafbfe}
.fg-compare-card b{font-size:11px;color:#2f3848;overflow-wrap:anywhere}
.fg-compare-card p{margin:4px 0 0;font-size:10px;line-height:1.6;color:#555d6c;overflow-wrap:anywhere}
.fg-invalid-list{font-size:10px;line-height:1.7;color:#7a6a55;overflow-wrap:anywhere}
.fg-invalid-list p{margin:0 0 2px;font-weight:500}
.fg-invalid-list ul{margin:0;padding-left:16px;display:flex;flex-direction:column;gap:2px}
.fg-invalid-list li{overflow-wrap:anywhere}
.fg-warning{margin:0;font-size:10px;line-height:1.65;color:#8b744e;overflow-wrap:anywhere}
@media(max-width:700px){
 .face-geometry-panel{padding:12px}
 .fg-adopt-row .fg-btn{flex:1 1 100%}
 .fg-suggestion-head b{font-size:12px}
}
</style>
