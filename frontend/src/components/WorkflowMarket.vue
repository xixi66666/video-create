<script setup lang="ts">
import {computed,nextTick,onBeforeUnmount,onMounted,ref,watch} from 'vue'
import {useWorkbench} from '../stores/workbench'
import {
  MARKET_CHART,
  MARKET_INDICATORS,
  MARKET_INPUT,
  MARKET_MAX_TEXT_LENGTH,
  buildMarketInputPayload,
  emptyMarketInputDraft,
  formatMarketNumber,
  formatMarketPct,
  importMarketCsv,
  isFictionalMarketData,
  isMarketInputDraftDirty,
  marketInputDraftFromFields,
  marketRange,
  marketRecordAssetSource,
  marketVideoExtension,
  normalizeMarketInput,
  parseChartText,
  parseIndicatorsText,
  parseMarketInputText,
  sameMarketInputFields,
  sameMarketRecordContext,
  sampleMarketInput,
  truncateCanvasText,
  wrapCanvasText,
  type MarketInput,
  type MarketInputDraftState,
  type MarketRecordContext,
  type MarketRow,
} from '../lib/workflow-market'

const props=defineProps<{
  componentId:string
  text:string
  busy:boolean
  disabled:boolean
  source?:string
  projectId:string
}>()
const emit=defineEmits<{
  (e:'submit',text:string,done?:(ok:boolean)=>void):void
  (e:'dirty-change',dirty:boolean):void
}>()
const store=useWorkbench()
const locked=computed(()=>props.busy||props.disabled)
let disposed=false

/* ---------- market.input：导入与保存行情 ---------- */
const sourceName=ref(''),symbolName=ref(''),rows=ref<MarketRow[]>([]),csvText=ref('')
const formError=ref(''),formNotice=ref(''),fileReading=ref(false),fileInput=ref<HTMLInputElement|null>(null)
const waiting=ref(false),saveFailed=ref(false),hasSaved=ref(false)
const savedBaseline=ref<MarketInputDraftState>(emptyMarketInputDraft())
let importSeq=0,editVersion=0,hydrating=false
interface InputSubmission {
  id:number
  projectId:string
  componentId:string
  source:string
  editVersion:number
  snapshot:MarketInput
  draft:MarketInputDraftState
  settled:boolean
}
let submissionSeq=0
let latestSubmission:InputSubmission|null=null
const draftState=computed<MarketInputDraftState>(()=>({source:sourceName.value,symbol:symbolName.value,rows:rows.value,csvText:csvText.value}))
const dirty=computed(()=>isMarketInputDraftDirty(draftState.value,savedBaseline.value))
const previewRange=computed(()=>marketRange(rows.value))
const payloadPreview=computed(()=>{
  try{return JSON.stringify({source:sourceName.value.trim(),symbol:symbolName.value.trim(),rows:rows.value},null,2)}
  catch{return ''}
})
const saveStateText=computed(()=>{
  if(waiting.value)return '正在保存行情，等待工作流结果…'
  if(saveFailed.value)return dirty.value?'保存未成功，当前修改尚未保存；可继续重新保存':'保存未成功，本次提交未生效'
  if(dirty.value)return '有未保存的修改'
  if(hasSaved.value)return '行情已保存'
  return '尚未保存行情'
})
function runHydration(action:()=>void){
  hydrating=true
  try{action()}finally{hydrating=false}
}
function setDraftFields(fields:{source:string;symbol:string;rows:MarketRow[]},csv=''){
  sourceName.value=fields.source;symbolName.value=fields.symbol
  rows.value=fields.rows.map(row=>({...row}));csvText.value=csv
}
function applySavedFields(fields:{source:string;symbol:string;rows:MarketRow[]},csv=''){
  runHydration(()=>{
    setDraftFields(fields,csv)
    savedBaseline.value=marketInputDraftFromFields(fields,csv)
    hasSaved.value=true
  })
}
function resetInputForm(){
  runHydration(()=>{
    setDraftFields({source:'',symbol:'',rows:[]},'')
    savedBaseline.value=emptyMarketInputDraft()
    hasSaved.value=false
  })
  formError.value='';formNotice.value='';fileReading.value=false
  waiting.value=false;saveFailed.value=false;latestSubmission=null
  if(fileInput.value)fileInput.value.value=''
}
function currentFields(){return {source:sourceName.value,symbol:symbolName.value,rows:rows.value}}
function submissionContextValid(submission:InputSubmission){
  return !disposed
    && props.projectId===submission.projectId
    && props.componentId===submission.componentId
    && (props.source??'')===submission.source
}
function handleSubmitDone(id:number,ok:boolean){
  const submission=latestSubmission
  if(!submission||submission.id!==id||submission.settled)return
  submission.settled=true
  if(!submissionContextValid(submission))return
  waiting.value=false
  if(ok){
    const unchanged=submission.editVersion===editVersion&&sameMarketInputFields(currentFields(),submission.snapshot)
    if(unchanged){
      runHydration(()=>{
        savedBaseline.value=marketInputDraftFromFields(submission.snapshot,csvText.value)
        hasSaved.value=true
      })
      saveFailed.value=false;formError.value='';formNotice.value='行情已保存。'
    }else{
      runHydration(()=>{
        savedBaseline.value=marketInputDraftFromFields(submission.snapshot,submission.draft.csvText)
        hasSaved.value=true
      })
      saveFailed.value=false;formError.value=''
      formNotice.value=dirty.value?'先前提交的行情已保存；当前仍有未保存的修改。':'行情已保存。'
    }
  }else{
    saveFailed.value=true
    formNotice.value=''
    formError.value='保存失败，本次提交未生效；当前填写尚未保存，可修改后继续提交。'
  }
}
// 本地编辑统一推进版本号，异步回执发现后续编辑时不会覆盖新内容。
watch([sourceName,symbolName,csvText,rows],()=>{
  if(hydrating)return
  editVersion++
  if(!waiting.value){
    saveFailed.value=false
    if(formError.value&&props.componentId===MARKET_INPUT)formError.value=''
    if(formNotice.value&&props.componentId===MARKET_INPUT)formNotice.value=''
  }
},{deep:true,flush:'sync'})
watch([dirty,()=>props.componentId],([value,componentId])=>{
  if(componentId===MARKET_INPUT)emit('dirty-change',value)
},{immediate:true})
watch(()=>props.componentId,(componentId,previous)=>{
  if(previous===MARKET_INPUT&&componentId!==MARKET_INPUT)emit('dirty-change',false)
})
watch([()=>props.text,()=>props.componentId,()=>props.projectId,()=>props.source],([value,componentId,projectId,source],previous)=>{
  importSeq++
  fileReading.value=false
  if(disposed)return
  if(componentId!==MARKET_INPUT){resetInputForm();return}
  const previousComponent=previous?.[1],previousProject=previous?.[2],previousSource=previous?.[3]
  if(previous&&(componentId!==previousComponent||projectId!==previousProject||(source??'')!==(previousSource??''))){
    latestSubmission=null;waiting.value=false;saveFailed.value=false
  }
  if(!value.trim()){resetInputForm();return}
  const parsed=parseMarketInputText(value)
  if(!parsed.value){
    resetInputForm()
    formError.value=parsed.error??'无法读取已保存行情，请核对来源、日期与收盘价。'
    return
  }
  const saved=parsed.value
  const submission=latestSubmission
  const echo=!!submission
    && submission.projectId===projectId
    && submission.componentId===componentId
    && submission.source===(source??'')
    && sameMarketInputFields(saved,submission.snapshot)
  if(echo&&submission){
    if(submission.editVersion===editVersion){
      applySavedFields(saved,'')
    }else{
      runHydration(()=>{
        savedBaseline.value=marketInputDraftFromFields(saved,submission.draft.csvText)
        hasSaved.value=true
      })
    }
    return
  }
  latestSubmission=null;waiting.value=false;saveFailed.value=false
  formError.value='';formNotice.value=''
  applySavedFields(saved,'')
  editVersion++
},{immediate:true})
function loadSampleInput(){
  importSeq++
  fileReading.value=false
  const sample=sampleMarketInput()
  sourceName.value=sample.source;symbolName.value=sample.symbol;rows.value=sample.rows
  csvText.value='';formError.value='';formNotice.value='已载入 20 条虚构样本（非真实行情），请核对后点击「保存行情」。'
  if(fileInput.value)fileInput.value.value=''
}
function applyCsvImport(content:string,label:string){
  const result=importMarketCsv(content,label)
  rows.value=result.rows
  if(result.ok){
    sourceName.value=''
    symbolName.value=''
    formError.value=''
    formNotice.value=result.notice
    return true
  }
  formError.value=result.error
  formNotice.value=''
  return false
}
function applyPaste(){
  importSeq++
  fileReading.value=false
  if(fileInput.value)fileInput.value.value=''
  applyCsvImport(csvText.value,'粘贴内容')
}
function onFile(event:Event){
  const input=event.target as HTMLInputElement
  const file=input.files?.[0]
  if(!file)return
  const seq=++importSeq
  const projectId=props.projectId
  if(file.size>MARKET_MAX_TEXT_LENGTH){
    fileReading.value=false
    rows.value=[]
    formError.value='CSV 文件过大，请控制在 365 条记录以内'
    formNotice.value=''
    input.value=''
    return
  }
  fileReading.value=true
  file.text().then(content=>{
    if(seq!==importSeq||disposed||props.componentId!==MARKET_INPUT||props.projectId!==projectId)return
    fileReading.value=false
    applyCsvImport(content,`文件 ${file.name}`)
    input.value=''
  }).catch(()=>{
    if(seq!==importSeq||disposed||props.componentId!==MARKET_INPUT||props.projectId!==projectId)return
    fileReading.value=false
    rows.value=[]
    formError.value='CSV 文件读取失败，请重试或改用粘贴导入'
    formNotice.value=''
    input.value=''
  })
}
function saveInput(){
  if(locked.value||waiting.value)return
  if(fileReading.value){
    formError.value='CSV 文件仍在读取，请稍候再保存'
    formNotice.value=''
    return
  }
  let snapshot:MarketInput
  try{snapshot=normalizeMarketInput({source:sourceName.value,symbol:symbolName.value,rows:rows.value})}
  catch(e){
    formError.value=e instanceof Error?e.message:'行情数据无效'
    formNotice.value=''
    return
  }
  const submission:InputSubmission={
    id:++submissionSeq,
    projectId:props.projectId,
    componentId:props.componentId,
    source:props.source??'',
    editVersion,
    snapshot,
    draft:{source:sourceName.value,symbol:symbolName.value,rows:rows.value.map(row=>({...row})),csvText:csvText.value},
    settled:false,
  }
  latestSubmission=submission
  waiting.value=true;saveFailed.value=false;formError.value=''
  formNotice.value='已提交保存，等待工作流结果。'
  const payload=buildMarketInputPayload(snapshot)
  emit('submit',payload,ok=>handleSubmitDone(submission.id,ok))
}

/* ---------- market.indicators：指标结果展示 ---------- */
const indicatorResult=computed(()=>parseIndicatorsText(props.text))
const indicators=computed(()=>indicatorResult.value.value)
const maLabel=computed(()=>`MA(${indicators.value?.period??5})`)
const methodItems=computed(()=>{
  const method=indicators.value?.method
  if(!method)return []
  return [method.dailyChangePct,method.intervalChange,method.movingAverage,...(method.volatility?[method.volatility]:[]),method.rounding]
})
function tone(value:number|null|undefined){return value===null||value===undefined?'':value>0?'up':value<0?'down':''}

/* ---------- market.chart：可重绘图表与显式录制素材 ---------- */
const chartResult=computed(()=>parseChartText(props.text))
const chart=computed(()=>chartResult.value.value)
const chartMaLabel=computed(()=>`MA(${chart.value?.period??5})`)
const canvasRef=ref<HTMLCanvasElement|null>(null)
const recording=ref(false),uploading=ref(false),chartMessage=ref(''),chartError=ref('')
const closeSeries=computed(()=>chart.value?.series.find(series=>series.key==='close'))
const maSeries=computed(()=>chart.value?.series.find(series=>series.key==='ma'))
const changeSeries=computed(()=>chart.value?.series.find(series=>series.key==='changePct'))
const chartRows=computed(()=>{
  const data=chart.value
  if(!data)return []
  return data.categories.map((date,index)=>({
    date,
    close:closeSeries.value?.points[index]?.value??null,
    ma:maSeries.value?.points[index]?.value??null,
    changePct:changeSeries.value?.points[index]?.value??null,
  }))
})
const canRecord=computed(()=>typeof MediaRecorder!=='undefined'&&typeof HTMLCanvasElement!=='undefined'&&typeof HTMLCanvasElement.prototype.captureStream==='function')
const webmSupported=computed(()=>supportedWebmMime()!=='')
const CANVAS_W=960,CANVAS_H=600
const PAD_L=64,PAD_R=28,TITLE_Y=26,SOURCE_Y1=50,SOURCE_Y2=72,LEGEND_Y=104
const PRICE_TOP=128,PRICE_BOTTOM=398,PCT_TOP=434,PCT_BOTTOM=522,DATE_Y=558
const FONT='system-ui, -apple-system, "Segoe UI", "Microsoft YaHei", sans-serif'
let raf=0,animResolve:((result:'completed'|'cancelled')=>void)|null=null,mediaQuery:MediaQueryList|undefined

type AnimationResult='completed'|'cancelled'
interface ActiveRecording {
  context:MarketRecordContext&{sourceSnapshotSha256:string;symbol:string}
  phase:'recording'|'uploading'
  cancelled:boolean
  cancelReason:string
  recorder:MediaRecorder|null
  stream:MediaStream|null
}
class RecordingCancelled extends Error{}
let recordingSession:ActiveRecording|null=null

function prefersReducedMotion(){return typeof window!=='undefined'&&typeof window.matchMedia==='function'&&window.matchMedia('(prefers-reduced-motion: reduce)').matches}
function cancelAnimation(){
  if(raf){cancelAnimationFrame(raf);raf=0}
  const resolve=animResolve
  animResolve=null
  if(resolve)resolve('cancelled')
}
function currentRecordingContext():(MarketRecordContext&{sourceSnapshotSha256:string;symbol:string})|null{
  if(disposed||props.componentId!==MARKET_CHART||!chart.value||!props.projectId)return null
  return {
    projectId:props.projectId,
    componentId:props.componentId,
    snapshotSha256:chart.value.snapshotSha256,
    sourceSnapshotSha256:chart.value.sourceSnapshotSha256,
    symbol:chart.value.symbol,
  }
}
function recordingContextMatches(context:MarketRecordContext){
  const current=currentRecordingContext()
  return !!current&&sameMarketRecordContext(current,context)
}
function recordingContextValid(context:MarketRecordContext){
  if(disposed||locked.value||store.connection!=='server')return false
  return recordingContextMatches(context)
}
function releaseCapture(session:ActiveRecording|null,stream?:MediaStream){
  const target=stream??session?.stream??undefined
  try{target?.getTracks().forEach(track=>track.stop())}catch{/* 流已释放 */}
  if(session&&session.stream===target)session.stream=null
}
function cancelActiveRecording(reason='录制已取消，未写入作品素材。'){
  const session=recordingSession
  if(!session||session.phase==='uploading')return
  if(!session.cancelled){session.cancelled=true;session.cancelReason=reason}
  cancelAnimation()
  try{if(session.recorder&&session.recorder.state!=='inactive')session.recorder.stop()}catch{/* 录制器已结束 */}
  releaseCapture(session)
}
function xAt(index:number,total:number){
  if(total<=1)return PAD_L
  return PAD_L+(CANVAS_W-PAD_L-PAD_R)*(index/(total-1))
}
function drawFrame(progress:number){
  const canvas=canvasRef.value,data=chart.value
  if(!canvas||!data)return
  const ctx=canvas.getContext('2d')
  if(!ctx)return
  const measure=(value:string)=>ctx.measureText(value).width
  const p=Math.max(0,Math.min(1,progress)),total=data.categories.length
  const close=closeSeries.value?.points??[],ma=maSeries.value?.points??[],change=changeSeries.value?.points??[]
  const priceValues:number[]=[]
  for(const list of [close,ma])for(const point of list)if(point.value!==null&&Number.isFinite(point.value))priceValues.push(point.value)
  let min=Math.min(...priceValues),max=Math.max(...priceValues)
  if(!Number.isFinite(min)||!Number.isFinite(max)){min=0;max=1}
  if(min===max){const pad=Math.abs(min)*0.02||1;min-=pad;max+=pad}
  const margin=(max-min)*0.08;min-=margin;max+=margin
  const yPrice=(value:number)=>PRICE_BOTTOM-((value-min)/(max-min))*(PRICE_BOTTOM-PRICE_TOP)
  const changes=change.map(point=>point.value).filter((value):value is number=>value!==null&&Number.isFinite(value))
  const maxAbs=Math.max(1e-9,...changes.map(value=>Math.abs(value)))
  const midPct=(PCT_TOP+PCT_BOTTOM)/2

  ctx.clearRect(0,0,CANVAS_W,CANVAS_H)
  ctx.fillStyle='#ffffff';ctx.fillRect(0,0,CANVAS_W,CANVAS_H)
  ctx.textBaseline='middle'

  // 顶部标识、出处与虚构样本标记分区绘制，避免长文本与图例重叠
  const fictional=isFictionalMarketData(data.source,data.symbol)
  let titleLeft=PAD_L
  if(fictional){
    const badge='虚构样本 · 非真实行情'
    ctx.font=`600 12px ${FONT}`
    const badgeWidth=Math.ceil(measure(badge))+18
    ctx.fillStyle='#fff4e5';ctx.fillRect(PAD_L,14,badgeWidth,24)
    ctx.strokeStyle='#e9b872';ctx.lineWidth=1;ctx.strokeRect(PAD_L+0.5,14.5,badgeWidth-1,23)
    ctx.fillStyle='#9a4a12';ctx.textAlign='left';ctx.fillText(badge,PAD_L+9,TITLE_Y)
    titleLeft=PAD_L+badgeWidth+12
  }
  const visibleIndex=Math.min(total-1,Math.floor(p*(total-1)))
  const dateText=`截至 ${data.categories[visibleIndex]}`
  ctx.font=`12px ${FONT}`;ctx.fillStyle='#6a7285';ctx.textAlign='right'
  const dateWidth=measure(dateText)
  ctx.fillText(dateText,CANVAS_W-PAD_R,TITLE_Y)
  ctx.font=`600 14px ${FONT}`;ctx.fillStyle='#1b2540';ctx.textAlign='left'
  const titleMax=CANVAS_W-PAD_R-dateWidth-titleLeft-16
  if(titleMax>24){
    const title=truncateCanvasText(`${data.symbol} · 收盘价 / ${chartMaLabel.value}`,titleMax,measure)
    if(title)ctx.fillText(title,titleLeft,TITLE_Y)
  }
  ctx.font=`12px ${FONT}`;ctx.fillStyle='#555d6c';ctx.textAlign='left'
  const sourceLines=wrapCanvasText(`来源：${data.source}`,CANVAS_W-PAD_L-PAD_R,measure,2)
  sourceLines.forEach((line,index)=>ctx.fillText(line,PAD_L,index===0?SOURCE_Y1:SOURCE_Y2))

  // 图例
  ctx.font=`12px ${FONT}`
  ctx.fillStyle='#1b2540';ctx.fillRect(PAD_L,LEGEND_Y-2,14,3)
  ctx.fillStyle='#555d6c';ctx.textAlign='left';ctx.fillText('收盘价',PAD_L+20,LEGEND_Y+1)
  ctx.fillStyle='#6261da';ctx.fillRect(PAD_L+84,LEGEND_Y-2,14,3)
  ctx.fillStyle='#555d6c';ctx.fillText(chartMaLabel.value,PAD_L+104,LEGEND_Y+1)
  ctx.textAlign='right';ctx.fillStyle='#6a7285';ctx.fillText('本机预览 · 非成片',CANVAS_W-PAD_R,LEGEND_Y+1)

  // 价格网格与刻度
  ctx.strokeStyle='#e8ecf3';ctx.lineWidth=1;ctx.textAlign='right'
  for(let line=0;line<=4;line++){
    const ratio=line/4,y=PRICE_TOP+(PRICE_BOTTOM-PRICE_TOP)*ratio,value=max-(max-min)*ratio
    ctx.beginPath();ctx.moveTo(PAD_L,y);ctx.lineTo(CANVAS_W-PAD_R,y);ctx.stroke()
    ctx.fillStyle='#6a7285';ctx.fillText(formatMarketNumber(value,2),PAD_L-8,y)
  }
  // 日期刻度
  const tickCount=Math.min(6,total),seen=new Set<number>()
  for(let tick=0;tick<tickCount;tick++){
    const index=tickCount===1?0:Math.round((total-1)*(tick/(tickCount-1)))
    if(seen.has(index))continue
    seen.add(index)
    const x=xAt(index,total)
    ctx.strokeStyle='#eef1f6';ctx.beginPath();ctx.moveTo(x,PRICE_TOP);ctx.lineTo(x,PCT_BOTTOM);ctx.stroke()
    ctx.fillStyle='#6a7285';ctx.textAlign=tick===0?'left':tick===tickCount-1?'right':'center'
    ctx.fillText(data.categories[index],x,DATE_Y)
  }

  const position=p*(total-1),lastIndex=Math.floor(position),fraction=position-lastIndex
  const drawSeries=(points:{value:number|null}[],color:string,lineWidth:number)=>{
    ctx.beginPath();ctx.strokeStyle=color;ctx.lineWidth=lineWidth;ctx.lineJoin='round';ctx.lineCap='round'
    let started=false
    for(let i=0;i<=lastIndex;i++){
      const value=points[i]?.value
      if(value===null||value===undefined||!Number.isFinite(value)){started=false;continue}
      const x=xAt(i,total),y=yPrice(value)
      if(started)ctx.lineTo(x,y);else{ctx.moveTo(x,y);started=true}
    }
    if(lastIndex<total-1&&fraction>0){
      const from=points[lastIndex]?.value,to=points[lastIndex+1]?.value
      if(from!==null&&from!==undefined&&to!==null&&to!==undefined&&Number.isFinite(from)&&Number.isFinite(to)){
        if(!started)ctx.moveTo(xAt(lastIndex,total),yPrice(from))
        const x=xAt(lastIndex,total)+(xAt(lastIndex+1,total)-xAt(lastIndex,total))*fraction
        ctx.lineTo(x,yPrice(from+(to-from)*fraction))
      }
    }
    ctx.stroke()
    for(let i=lastIndex;i>=0;i--){
      const value=points[i]?.value
      if(value===null||value===undefined||!Number.isFinite(value))continue
      const x=xAt(i,total),y=yPrice(value)
      ctx.beginPath();ctx.arc(x,y,3.5,0,Math.PI*2);ctx.fillStyle='#ffffff';ctx.fill();ctx.lineWidth=2;ctx.strokeStyle=color;ctx.stroke()
      break
    }
  }
  drawSeries(close,'#1b2540',3)
  drawSeries(ma,'#6261da',2.5)

  // 日涨跌幅柱
  ctx.textAlign='left';ctx.fillStyle='#6a7285';ctx.font=`12px ${FONT}`;ctx.fillText('日涨跌幅 (%)',PAD_L,PCT_TOP-10)
  ctx.strokeStyle='#e8ecf3';ctx.beginPath();ctx.moveTo(PAD_L,midPct);ctx.lineTo(CANVAS_W-PAD_R,midPct);ctx.stroke()
  const barStep=(CANVAS_W-PAD_L-PAD_R)/Math.max(1,total)
  const barWidth=Math.max(2,Math.min(16,barStep*0.56))
  for(let i=0;i<total;i++){
    const value=change[i]?.value
    if(value===null||value===undefined||!Number.isFinite(value))continue
    if(i>lastIndex&&!(i===lastIndex+1&&fraction>0))continue
    const scaled=i>lastIndex?value*fraction:value
    if(scaled===0)continue
    const height=Math.max(1,(Math.abs(scaled)/maxAbs)*(PCT_BOTTOM-PCT_TOP)/2)
    ctx.fillStyle=scaled>=0?'#2f7d5b':'#b24a3b'
    const x=xAt(i,total)-barWidth/2
    if(scaled>=0)ctx.fillRect(x,midPct-height,barWidth,height)
    else ctx.fillRect(x,midPct,barWidth,height)
  }
}
function playAnimation(force=false):Promise<AnimationResult>{
  cancelAnimation()
  const data=chart.value
  if(!data||disposed){drawFrame(1);return Promise.resolve('completed')}
  if(!force&&prefersReducedMotion()){drawFrame(1);return Promise.resolve('completed')}
  return new Promise(resolve=>{
    const canvas=canvasRef.value
    if(!canvas){drawFrame(1);resolve('completed');return}
    const duration=Math.min(6000,Math.max(2400,data.redraw.durationHintMs||2800))
    const start=performance.now()
    let settled=false
    const finish=(result:AnimationResult)=>{if(settled)return;settled=true;if(animResolve===finish)animResolve=null;resolve(result)}
    animResolve=finish
    const tick=(now:number)=>{
      if(settled)return
      const progress=Math.min(1,(now-start)/duration)
      drawFrame(progress)
      if(progress<1){raf=requestAnimationFrame(tick)}
      else{raf=0;finish('completed')}
    }
    raf=requestAnimationFrame(tick)
  })
}
function replayAnimation(){
  if(locked.value||recordingSession||!chart.value)return
  chartError.value='';chartMessage.value=''
  void playAnimation(true)
}
function supportedWebmMime(){
  if(typeof MediaRecorder==='undefined')return ''
  for(const mime of ['video/webm;codecs=vp9','video/webm;codecs=vp8','video/webm']){
    try{if(MediaRecorder.isTypeSupported(mime))return mime}catch{/* 忽略浏览器不支持的类型探测 */}
  }
  return ''
}
async function recordAnimation(){
  if(recordingSession||locked.value||!chart.value)return
  chartError.value='';chartMessage.value=''
  if(!props.projectId){chartError.value='缺少作品编号，无法加入本作品素材。';return}
  if(store.connection!=='server'){chartError.value='远端数据库未连接，无法写入本作品素材；请连接后端后重试。';return}
  const canvas=canvasRef.value
  if(!canvas){chartError.value='图表画布尚未就绪，请稍后重试。';return}
  if(!canRecord.value){chartError.value='当前浏览器不支持 Canvas 动画录制，可仅使用预览或重播。';return}
  const context=currentRecordingContext()
  if(!context){chartError.value='当前图表结果不完整，无法录制素材。';return}
  const mime=supportedWebmMime()
  if(!mime){chartError.value='当前浏览器不支持 WebM 录制，未生成素材。';return}
  let stream:MediaStream|undefined
  let active:MediaRecorder|undefined
  const chunks:Blob[]=[]
  const session:ActiveRecording={context,phase:'recording',cancelled:false,cancelReason:'录制已取消，未写入作品素材。',recorder:null,stream:null}
  recordingSession=session
  recording.value=true
  try{
    stream=canvas.captureStream(30)
    session.stream=stream
    active=mime?new MediaRecorder(stream,{mimeType:mime}):new MediaRecorder(stream)
    session.recorder=active
    const recorder=active
    const stopped=new Promise<void>((resolve,reject)=>{
      recorder.onstop=()=>resolve()
      recorder.onerror=()=>reject(new Error('浏览器录制中断'))
    })
    stopped.catch(()=>{/* 取消录制时可能不再等待 stop 事件 */})
    recorder.ondataavailable=event=>{if(event.data&&event.data.size>0)chunks.push(event.data)}
    recorder.start()
    const result=await playAnimation(true)
    if(result!=='completed'||session.cancelled||!recordingContextValid(context))throw new RecordingCancelled()
    if(recorder.state==='inactive')throw new Error('录制已意外停止，未写入作品素材')
    recorder.stop()
    await stopped
    releaseCapture(session,stream)
    if(session.cancelled||!recordingContextValid(context))throw new RecordingCancelled()
    const actualMime=recorder.mimeType||mime
    const extension=marketVideoExtension(actualMime)
    if(!extension)throw new Error(`录制封装 ${actualMime} 不受支持，未写入作品素材`)
    const blob=new Blob(chunks,{type:actualMime})
    if(!blob.size)throw new Error('录制结果为空，未写入作品素材')
    if(session.cancelled||!recordingContextValid(context))throw new RecordingCancelled()
    const stamp=new Date().toISOString().replace(/[:.]/g,'-')
    const safeSymbol=(context.symbol||'market').replace(/[^\w\u4e00-\u9fff-]+/g,'_').slice(0,32)||'market'
    const file=new File([blob],`市场图表动画-${safeSymbol}-${context.snapshotSha256.slice(0,8)}-${stamp}.${extension}`,{type:actualMime})
    // 上传开始后由 store.addAsset 自行触发 busy/saving，不再按录制取消处理；写入前已完成上下文复核。
    session.phase='uploading'
    uploading.value=true
    const asset=await store.addAsset(file,context.projectId,marketRecordAssetSource(context.snapshotSha256,context.sourceSnapshotSha256))
    if(!asset)throw new Error('远端素材写入失败，未加入本作品素材')
    if(!disposed&&props.componentId===MARKET_CHART&&recordingContextMatches(context)){
      chartMessage.value=`已加入本作品素材：${asset.name}。仅图表动画片段，未自动剪辑或替代成片。`
    }
  }catch(e){
    if(e instanceof RecordingCancelled||(session.cancelled&&session.phase!=='uploading')){
      if(!disposed&&props.componentId===MARKET_CHART)chartError.value=session.cancelReason||'录制已取消，未写入作品素材。'
    }else if(!disposed&&props.componentId===MARKET_CHART){
      chartError.value=`加入作品素材失败：${e instanceof Error?e.message:'未知错误'}`
    }
  }finally{
    uploading.value=false
    recording.value=false
    if(recordingSession===session)recordingSession=null
    try{if(active&&active.state!=='inactive')active.stop()}catch{/* 录制器已结束 */}
    releaseCapture(session,stream)
  }
}
function cancelRecording(){
  const session=recordingSession
  if(!session)return
  if(session.phase==='uploading'){
    chartError.value=''
    chartMessage.value='素材上传已开始，无法取消；请等待写入结果。'
    return
  }
  cancelActiveRecording('已取消录制，未写入作品素材。')
}
function handleMotionChange(){
  if(!recordingSession&&chart.value)drawFrame(prefersReducedMotion()?1:0)
}
function handleVisibilityChange(){
  if(typeof document!=='undefined'&&document.hidden&&recordingSession){
    cancelActiveRecording('页面已切到后台，录制已取消，未写入作品素材。')
  }
}
function handlePageLeave(){
  if(recordingSession)cancelActiveRecording('页面已离开，录制已取消，未写入作品素材。')
}
watch([()=>props.text,()=>props.componentId,()=>props.projectId,()=>props.busy,()=>props.disabled,()=>props.source,()=>store.connection],()=>{
  if(recordingSession&&recordingSession.phase!=='uploading'){
    cancelActiveRecording('上下文或状态已变化，录制已取消，未写入作品素材。')
  }
})
watch([()=>props.text,()=>props.componentId,()=>props.projectId],()=>{
  if(disposed)return
  if(props.componentId!==MARKET_CHART){cancelAnimation();return}
  chartError.value='';chartMessage.value=''
  nextTick(()=>{
    if(disposed||props.componentId!==MARKET_CHART){cancelAnimation();return}
    if(!chart.value){cancelAnimation();return}
    drawFrame(0)
    void playAnimation(false)
  })
})
onMounted(()=>{
  disposed=false
  if(typeof window!=='undefined'&&typeof window.matchMedia==='function'){
    mediaQuery=window.matchMedia('(prefers-reduced-motion: reduce)')
    mediaQuery.addEventListener?.('change',handleMotionChange)
  }
  if(typeof document!=='undefined')document.addEventListener('visibilitychange',handleVisibilityChange)
  if(typeof window!=='undefined'){
    window.addEventListener('pagehide',handlePageLeave)
    window.addEventListener('beforeunload',handlePageLeave)
  }
  if(props.componentId===MARKET_CHART&&chart.value){drawFrame(0);void playAnimation(false)}
})
onBeforeUnmount(()=>{
  disposed=true
  importSeq++
  if(props.componentId===MARKET_INPUT)emit('dirty-change',false)
  cancelActiveRecording('组件已离开页面，录制已取消，未写入作品素材。')
  cancelAnimation()
  mediaQuery?.removeEventListener?.('change',handleMotionChange)
  if(typeof document!=='undefined')document.removeEventListener('visibilitychange',handleVisibilityChange)
  if(typeof window!=='undefined'){
    window.removeEventListener('pagehide',handlePageLeave)
    window.removeEventListener('beforeunload',handlePageLeave)
  }
})
</script>

<template>
 <section class="workflow-market" aria-label="财经工作流组件">
  <template v-if="componentId===MARKET_INPUT">
   <header class="market-head">
    <div><span class="market-kicker">行情输入</span><h3>导入并核对行情</h3></div>
    <span class="badge neutral">本机解析</span>
   </header>
   <p class="market-note">提供 2–365 条真实日期、日期升序且收盘价为正的行情；来源由你填写，示例已标明虚构，不代表真实行情。行情在本机解析校验，点击保存后写入当前作品的工作区结果；不会自动请求外部行情接口。</p>
   <p v-if="source" class="market-hint">工作流说明：{{source}}</p>
   <form class="market-form" @submit.prevent="saveInput">
    <div class="market-grid-2">
     <label>来源说明<span class="required">*</span>
      <input v-model="sourceName" maxlength="300" :disabled="locked" placeholder="例如：虚构样本（非真实行情）或 用户提供的收盘价">
     </label>
     <label>标的代码/名称<span class="required">*</span>
      <input v-model="symbolName" maxlength="80" :disabled="locked" placeholder="例如：FRAME-DEMO">
     </label>
    </div>
    <div class="market-import-grid">
     <div class="market-import-box">
      <label for="market-csv-file">CSV 文件</label>
      <input id="market-csv-file" ref="fileInput" type="file" accept=".csv,text/csv,text/plain" :disabled="locked" @change="onFile">
      <small>两列：日期、收盘价（可含表头）；文件只在本机读取解析。</small>
     </div>
     <div class="market-import-box">
      <label for="market-csv-text">粘贴 CSV 数据</label>
      <textarea id="market-csv-text" v-model="csvText" rows="4" :disabled="locked" placeholder="date,close&#10;2026-01-05,100.00&#10;2026-01-06,101.20"></textarea>
      <button type="button" class="btn" :disabled="locked||!csvText.trim()" @click="applyPaste">解析粘贴内容</button>
     </div>
    </div>
    <div class="market-actions">
     <button type="button" class="btn" :disabled="locked" @click="loadSampleInput">载入示例数据</button>
     <button type="submit" class="btn primary" :disabled="locked||waiting||!rows.length||fileReading">保存行情</button>
    </div>
    <p class="market-hint" role="status" aria-live="polite">{{saveStateText}}</p>
    <p v-if="formError" role="alert" class="market-error">{{formError}}</p>
    <p v-if="formNotice" role="status" class="market-status">{{formNotice}}</p>
   </form>
   <div v-if="rows.length" class="market-preview">
    <div class="market-preview-head"><b>行情预览</b><span v-if="previewRange">{{previewRange.startDate}} 至 {{previewRange.endDate}} · {{previewRange.count}} 条</span></div>
    <div class="market-table-wrap">
     <table class="market-table">
      <thead><tr><th scope="col">日期</th><th scope="col">收盘价</th></tr></thead>
      <tbody><tr v-for="row in rows" :key="row.date"><td>{{row.date}}</td><td class="num">{{row.close}}</td></tr></tbody>
     </table>
    </div>
   </div>
   <p v-else class="market-empty">尚未载入行情。可选择一个 CSV 文件、粘贴两列数据，或点击「载入示例数据」。</p>
   <details v-if="rows.length" class="market-details">
    <summary>查看待保存的行情数据</summary>
    <pre>{{payloadPreview}}</pre>
   </details>
  </template>

  <template v-else-if="componentId===MARKET_INDICATORS">
   <header class="market-head">
    <div><span class="market-kicker">指标结果</span><h3>区间涨跌幅与移动均线</h3></div>
    <span class="badge neutral">服务端计算</span>
   </header>
   <p v-if="!text.trim()" class="market-empty">等待上游保存行情快照后，由工作流生成指标结果。</p>
   <p v-else-if="!indicators" role="alert" class="market-error">{{indicatorResult.error??'指标结果无法解析'}}</p>
   <template v-else>
    <dl class="market-meta">
     <div><dt>来源</dt><dd>{{indicators.source}}</dd></div>
     <div><dt>标的</dt><dd>{{indicators.symbol}}</dd></div>
     <div><dt>数据范围</dt><dd>{{indicators.range.startDate}} 至 {{indicators.range.endDate}} · {{indicators.range.count}} 条</dd></div>
     <div><dt>均线周期</dt><dd>{{maLabel}}</dd></div>
    </dl>
    <div class="market-summary-grid">
     <article><span>区间涨跌幅</span><strong :class="tone(indicators.summary.intervalChangePct)">{{formatMarketPct(indicators.summary.intervalChangePct)}}</strong><small>首 {{formatMarketNumber(indicators.summary.firstClose,4)}} → 末 {{formatMarketNumber(indicators.summary.lastClose,4)}}</small></article>
     <article><span>区间涨跌额</span><strong>{{formatMarketNumber(indicators.summary.intervalChangeAbs,4)}}</strong><small>{{indicators.summary.firstDate}} 至 {{indicators.summary.lastDate}}</small></article>
     <article><span>日均波动（平均绝对日涨跌幅）</span><strong>{{formatMarketPct(indicators.summary.volatilityPct)}}</strong><small>各日涨跌幅绝对值算术平均</small></article>
     <article><span>最新 {{maLabel}}</span><strong>{{indicators.summary.maReady?formatMarketNumber(indicators.summary.maLatest,4):'样本不足'}}</strong><small>{{indicators.summary.maReady?`有效均线 ${indicators.summary.maSampleCount} 个点`:`需至少 ${indicators.period} 条样本，未补值`}}</small></article>
    </div>
    <div class="market-table-wrap">
     <table class="market-table">
      <thead><tr><th scope="col">日期</th><th scope="col">收盘价</th><th scope="col">日涨跌幅</th><th scope="col">{{maLabel}}</th></tr></thead>
      <tbody>
       <tr v-for="row in indicators.rows" :key="row.date">
        <td>{{row.date}}</td>
        <td class="num">{{formatMarketNumber(row.close,4)}}</td>
        <td class="num" :class="tone(row.changePct)">{{formatMarketPct(row.changePct)}}</td>
        <td class="num">{{row.ma===null?'—':formatMarketNumber(row.ma,4)}}</td>
       </tr>
      </tbody>
     </table>
    </div>
    <details class="market-details">
     <summary>计算口径与限制</summary>
     <ul class="market-list"><li v-for="(item,index) in methodItems" :key="index">{{item}}</li></ul>
     <ul class="market-list market-limits"><li v-for="(item,index) in indicators.limitations" :key="index">{{item}}</li></ul>
    </details>
    <div class="market-hash">
     <span>行情快照校验 <code>{{indicators.inputSha256}}</code></span>
     <span>指标快照校验 <code>{{indicators.snapshotSha256}}</code></span>
    </div>
    <p class="market-note">指标由服务端只基于已保存行情快照计算，不构成投资建议。</p>
   </template>
  </template>

  <template v-else-if="componentId===MARKET_CHART">
   <header class="market-head">
    <div><span class="market-kicker">图表预览</span><h3>可重绘图表预览</h3></div>
    <span class="badge neutral">非成片</span>
   </header>
   <p v-if="!text.trim()" class="market-empty">等待上游保存指标结果后，由工作流生成图表数据。</p>
   <p v-else-if="!chart" role="alert" class="market-error">{{chartResult.error??'图表结果无法解析'}}</p>
   <template v-else>
    <dl class="market-meta">
     <div><dt>来源</dt><dd>{{chart.source}}</dd></div>
     <div><dt>标的</dt><dd>{{chart.symbol}}</dd></div>
     <div><dt>数据范围</dt><dd>{{chart.range.startDate}} 至 {{chart.range.endDate}} · {{chart.range.count}} 条</dd></div>
     <div><dt>均线周期</dt><dd>{{chartMaLabel}}</dd></div>
    </dl>
    <div class="market-summary-grid">
     <article><span>区间涨跌幅</span><strong :class="tone(chart.summary.intervalChangePct)">{{formatMarketPct(chart.summary.intervalChangePct)}}</strong><small>首 {{formatMarketNumber(chart.summary.firstClose,4)}} → 末 {{formatMarketNumber(chart.summary.lastClose,4)}}</small></article>
     <article><span>最新 {{chartMaLabel}}</span><strong>{{chart.summary.maReady?formatMarketNumber(chart.summary.maLatest,4):'样本不足'}}</strong><small>{{chart.summary.maReady?`有效均线 ${chart.summary.maSampleCount} 个点`:`需至少 ${chart.period} 条样本，未补值`}}</small></article>
     <article><span>日均波动</span><strong>{{formatMarketPct(chart.summary.volatilityPct)}}</strong><small>各日涨跌幅绝对值算术平均</small></article>
     <article><span>可重绘点数</span><strong>{{chart.redraw.pointCount}}</strong><small>{{chart.redraw.hasMovingAverage?'含均线序列':'均线样本不足，点值为空'}}</small></article>
    </div>
    <div class="market-chart-card">
     <canvas ref="canvasRef" class="market-canvas" width="960" height="600" role="img" :aria-label="`${chart.symbol} 收盘价与${chartMaLabel}逐点生长动画预览`"></canvas>
     <div class="market-actions">
      <button type="button" class="btn" :disabled="locked||recording" @click="replayAnimation">重播动画</button>
      <button v-if="projectId" type="button" class="btn primary" :disabled="locked||recording||!canRecord" @click="recordAnimation">{{uploading?'正在写入作品素材…':recording?'正在录制动画…':'录制动画并加入素材'}}</button>
      <button v-if="recording&&!uploading" type="button" class="btn" @click="cancelRecording">取消录制</button>
     </div>
     <p v-if="uploading" class="market-hint" role="status">正在上传并写入当前作品素材，上传开始后无法取消，请等待结果。</p>
     <p class="market-note">{{chart.notice}}</p>
     <p v-if="projectId&&!canRecord" class="market-hint">当前浏览器不支持 Canvas + MediaRecorder 录制；预览和重播仍可用。</p>
     <p v-else-if="projectId&&!webmSupported" class="market-hint">当前浏览器无法录制 WebM；点击录制会提示错误且不会写入素材。</p>
     <p v-if="chartError" role="alert" class="market-error">{{chartError}}</p>
     <p v-if="chartMessage" role="status" class="market-status">{{chartMessage}}</p>
    </div>
    <details class="market-details">
     <summary>逐日数据、口径与引用哈希</summary>
     <div class="market-table-wrap">
      <table class="market-table">
       <thead><tr><th scope="col">日期</th><th scope="col">收盘价</th><th scope="col">日涨跌幅</th><th scope="col">{{chartMaLabel}}</th></tr></thead>
       <tbody>
        <tr v-for="row in chartRows" :key="row.date">
         <td>{{row.date}}</td>
         <td class="num">{{formatMarketNumber(row.close,4)}}</td>
         <td class="num" :class="tone(row.changePct)">{{formatMarketPct(row.changePct)}}</td>
         <td class="num">{{row.ma===null?'—':formatMarketNumber(row.ma,4)}}</td>
        </tr>
       </tbody>
      </table>
     </div>
     <div class="market-hash">
      <span>指标快照校验 <code>{{chart.inputSha256}}</code></span>
      <span>行情快照校验 <code>{{chart.sourceSnapshotSha256}}</code></span>
      <span>图表快照校验 <code>{{chart.snapshotSha256}}</code></span>
     </div>
    </details>
   </template>
  </template>

  <p v-else role="alert" class="market-error">不支持的财经组件：{{componentId}}</p>
 </section>
</template>

<style scoped>
.workflow-market{--bg:#F4F6FA;--ink:#18213D;--surface:#fff;--muted:#596781;--line:#DFE5F0;--accent:#5146E5;--soft:#EEEDFF;--green:#08775D;--radius:14px;display:grid;gap:14px;min-width:0;font-size:14px;line-height:1.6;color:#2B3350}

/* 标题与说明 */
.workflow-market .market-head{display:flex;justify-content:space-between;align-items:flex-start;gap:10px 12px;flex-wrap:wrap}
.workflow-market .market-kicker{display:block;margin-bottom:2px;font-size:12px;font-weight:600;letter-spacing:.06em;color:#6D66C9}
.workflow-market .market-head h3{margin:0;font-size:18px;font-weight:650;line-height:1.4;letter-spacing:-.01em;color:var(--ink);overflow-wrap:anywhere}
.workflow-market .badge.neutral{display:inline-flex;align-items:center;flex:none;padding:3px 9px;border-radius:999px;background:#EEF1F7;color:#46526E;font-size:12px;font-weight:600;line-height:1.45;white-space:nowrap}
.workflow-market .market-note{margin:0;font-size:13px;line-height:1.7;color:#596781;overflow-wrap:anywhere}
.workflow-market .market-hint{margin:0;font-size:12px;line-height:1.6;color:#6B7387;overflow-wrap:anywhere}
.workflow-market .required{margin-left:2px;color:#C2412D}

/* 表单与按钮 */
.workflow-market .market-form{display:grid;gap:12px;min-width:0}
.workflow-market .market-grid-2{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:12px}
.workflow-market .market-form label,.workflow-market .market-import-box label{display:block;min-width:0;font-size:13px;font-weight:600;line-height:1.5;color:#3A4560}
.workflow-market input:not([type=checkbox]),.workflow-market textarea,.workflow-market select{display:block;width:100%;min-width:0;min-height:40px;margin:6px 0 0;padding:8px 12px;border:1px solid #DCE1EC;border-radius:10px;background:#FAFBFD;color:var(--ink);font:inherit;font-size:14px;font-weight:400;line-height:1.5;box-sizing:border-box;transition:border-color .15s ease,box-shadow .15s ease,background .15s ease}
.workflow-market input:not([type=checkbox]):hover,.workflow-market textarea:hover{border-color:#C7CDDE}
.workflow-market input:not([type=checkbox]):focus,.workflow-market textarea:focus,.workflow-market select:focus{outline:none;border-color:var(--accent);background:#fff;box-shadow:0 0 0 3px rgba(81,70,229,.12)}
.workflow-market input[type=file]{padding:6px 8px;background:#fff;font-size:13px;line-height:1.5;color:#4B5875}
.workflow-market input[type=file]::file-selector-button{margin-right:10px;padding:6px 10px;border:1px solid #DCE1EC;border-radius:8px;background:#fff;color:#2B3350;font:inherit;font-size:13px;font-weight:600;cursor:pointer}
.workflow-market textarea{resize:vertical;line-height:1.6}
.workflow-market input::placeholder,.workflow-market textarea::placeholder{color:#8A93A8}

.workflow-market .market-import-grid{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1.2fr);gap:12px}
.workflow-market .market-import-box{display:flex;flex-direction:column;align-items:flex-start;gap:6px;min-width:0;padding:12px 14px;border:1px solid #E3E8F2;border-radius:12px;background:#F8F9FC}
.workflow-market .market-import-box label{font-size:13px;font-weight:600;color:#3A4560}
.workflow-market .market-import-box input[type=file],.workflow-market .market-import-box textarea{width:100%;margin-top:0}
.workflow-market .market-import-box small{display:block;margin:0;font-size:12px;line-height:1.6;color:#6B7387;overflow-wrap:anywhere}
.workflow-market .market-import-box .btn{align-self:flex-start;margin-top:2px}

.workflow-market .btn{display:inline-flex;align-items:center;justify-content:center;gap:7px;min-height:40px;padding:0 15px;border:1px solid #DCE1EC;border-radius:10px;background:#fff;color:#2B3350;font-size:14px;font-weight:600;line-height:1.2;white-space:nowrap;transition:background .15s ease,border-color .15s ease,box-shadow .15s ease}
.workflow-market .btn:hover:not(:disabled){background:#F5F6FB;border-color:#C7CDDE;transform:none}
.workflow-market .btn.primary{background:var(--accent);border-color:var(--accent);color:#fff;box-shadow:0 4px 12px rgba(81,70,229,.2)}
.workflow-market .btn.primary:hover:not(:disabled){background:#4338D1;border-color:#4338D1}
.workflow-market .btn.primary:disabled{box-shadow:none}
.workflow-market .btn:focus-visible{outline:2px solid var(--accent);outline-offset:2px}
.workflow-market .market-actions{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.workflow-market .market-actions .btn{min-height:38px;padding:0 14px}

.workflow-market .market-error{display:block;margin:0;padding:10px 12px;border:1px solid #F5DAD2;border-radius:10px;background:#FFF3EF;color:#9A3A2A;font-size:13px;line-height:1.6;overflow-wrap:anywhere}
.workflow-market .market-status{display:block;margin:0;padding:10px 12px;border:1px solid #CFEBE0;border-radius:10px;background:#ECF8F3;color:#1F6F58;font-size:13px;line-height:1.6;overflow-wrap:anywhere}
.workflow-market .market-empty{margin:0;padding:18px 16px;border:1px dashed #C9D1E3;border-radius:12px;background:#FAFBFE;color:#6B7387;font-size:13px;line-height:1.7}

/* 行情预览与数据表 */
.workflow-market .market-preview{display:grid;gap:8px;min-width:0}
.workflow-market .market-preview-head{display:flex;align-items:center;justify-content:space-between;gap:6px 10px;flex-wrap:wrap;font-size:13px;line-height:1.5;color:#596781}
.workflow-market .market-preview-head b{font-weight:600;color:var(--ink)}
.workflow-market .market-table-wrap{max-width:100%;max-height:320px;overflow:auto;border:1px solid #E3E8F2;border-radius:12px;background:#fff;-webkit-overflow-scrolling:touch}
.workflow-market .market-table{width:100%;border-collapse:collapse;font-size:13px;line-height:1.5;font-variant-numeric:tabular-nums}
.workflow-market .market-table th{position:sticky;top:0;z-index:1;padding:9px 12px;border-bottom:1px solid #E3E8F2;background:#F5F7FB;color:#46526E;font-size:12px;font-weight:600;text-align:left;white-space:nowrap}
.workflow-market .market-table td{padding:8px 12px;border-bottom:1px solid #F0F2F7;color:#2B3350;white-space:nowrap}
.workflow-market .market-table tr:last-child td{border-bottom:0}
.workflow-market .market-table tbody tr:hover td{background:#FAFBFE}
.workflow-market .market-table .num{text-align:right}
.workflow-market .up{color:var(--green);font-weight:600}
.workflow-market .down{color:#B0463C;font-weight:600}

/* 指标与图表 */
.workflow-market .market-meta{display:grid;grid-template-columns:repeat(auto-fit,minmax(170px,1fr));gap:10px;margin:0}
.workflow-market .market-meta>div{min-width:0;padding:10px 12px;border:1px solid #E3E8F2;border-radius:12px;background:#F8F9FC}
.workflow-market .market-meta dt{margin:0 0 3px;font-size:12px;font-weight:500;line-height:1.5;color:#6B7387}
.workflow-market .market-meta dd{margin:0;font-size:13px;line-height:1.55;color:var(--ink);overflow-wrap:anywhere}
.workflow-market .market-summary-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(170px,1fr));gap:10px}
.workflow-market .market-summary-grid article{display:flex;flex-direction:column;gap:3px;min-width:0;padding:12px 14px;border:1px solid #E3E8F2;border-radius:12px;background:#fff}
.workflow-market .market-summary-grid span{font-size:12px;font-weight:500;line-height:1.5;color:#6B7387;overflow-wrap:anywhere}
.workflow-market .market-summary-grid strong{font-size:21px;font-weight:650;line-height:1.25;letter-spacing:-.01em;color:var(--ink);font-variant-numeric:tabular-nums;overflow-wrap:anywhere}
.workflow-market .market-summary-grid strong.up{color:var(--green)}
.workflow-market .market-summary-grid strong.down{color:#B0463C}
.workflow-market .market-summary-grid small{font-size:12px;line-height:1.55;color:#6B7387;overflow-wrap:anywhere}

.workflow-market .market-details{min-width:0;padding:10px 14px;border:1px solid #E3E8F2;border-radius:12px;background:#fff}
.workflow-market .market-details summary{cursor:pointer;border-radius:6px;font-size:13px;font-weight:600;line-height:1.5;color:#3A4560}
.workflow-market .market-details summary:hover{color:var(--accent)}
.workflow-market .market-details summary:focus-visible{outline:2px solid var(--accent);outline-offset:2px}
.workflow-market .market-details pre{max-height:220px;margin:10px 0 0;padding:10px 12px;border-radius:10px;background:#F5F7FB;font-size:12px;line-height:1.6;white-space:pre-wrap;overflow:auto;overflow-wrap:anywhere;color:#3A4560}
.workflow-market .market-details .market-table-wrap{margin-top:10px}
.workflow-market .market-list{margin:10px 0 0;padding-left:18px;font-size:13px;line-height:1.7;color:#596781}
.workflow-market .market-limits{color:#8A5A14}
.workflow-market .market-hash{display:grid;gap:4px;min-width:0;font-size:12px;line-height:1.6;color:#6B7387;overflow-wrap:anywhere}
.workflow-market .market-hash code{padding:1px 5px;border-radius:5px;background:#F1F3F9;color:#3A4560;font-family:ui-monospace,SFMono-Regular,Consolas,monospace;font-size:12px;word-break:break-all}

.workflow-market .market-chart-card{display:grid;gap:10px;min-width:0;padding:12px 14px;border:1px solid #E3E8F2;border-radius:16px;background:#fff;box-shadow:0 1px 2px rgba(24,33,61,.04)}
.workflow-market .market-canvas{display:block;width:100%;height:auto;max-width:100%;border:1px solid #E3E8F2;border-radius:10px;background:#FBFCFE}
.workflow-market .market-chart-card .market-status{margin:0}
.workflow-market .market-chart-card .market-note{padding:0}

/* 窄屏与减少动态 */
@media(max-width:700px){
 .workflow-market{gap:12px}
 .workflow-market .market-head{gap:8px}
 .workflow-market .market-head h3{font-size:17px}
 .workflow-market .market-grid-2,.workflow-market .market-import-grid{grid-template-columns:minmax(0,1fr)}
 .workflow-market input:not([type=checkbox]),.workflow-market textarea,.workflow-market select{min-height:44px;font-size:16px}
 .workflow-market input[type=file]{font-size:13px}
 .workflow-market .market-actions .btn{flex:1 1 auto;min-height:42px}
 .workflow-market .market-summary-grid{grid-template-columns:repeat(auto-fit,minmax(140px,1fr))}
 .workflow-market .market-summary-grid strong{font-size:19px}
 .workflow-market .market-meta{grid-template-columns:minmax(0,1fr)}
 .workflow-market .market-chart-card{padding:10px}
 .workflow-market .market-details{padding:10px 12px}
 .workflow-market .market-table th,.workflow-market .market-table td{padding:8px 10px}
}
@media(max-width:420px){
 .workflow-market .market-summary-grid{grid-template-columns:minmax(0,1fr)}
 .workflow-market .market-actions{flex-direction:column;align-items:stretch}
 .workflow-market .market-actions .btn{width:100%}
 .workflow-market .market-import-box .btn{align-self:stretch}
 .workflow-market .market-import-box{width:100%;box-sizing:border-box}
}
@media(prefers-reduced-motion:reduce){
 .workflow-market .btn,.workflow-market input,.workflow-market textarea{transition:none}
}
</style>
