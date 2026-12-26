<script setup lang="ts">
import {computed,ref,watch,onBeforeUnmount,onMounted} from 'vue'
import {useRoute,useRouter,onBeforeRouteLeave} from 'vue-router'
import {useWorkbench} from '../stores/workbench'
import {blockingReasons,uid} from '../lib/domain'
import {emptyVisualWorkbench,mediaKind,videoCoverageGaps,type VisualNeed,type VisualBatch,type VisualCandidate,type VisualPlacement,type MediaKind} from '../lib/visual-candidates'
import {PRODUCTION_FIELD_LABELS,PRODUCTION_TEXT_FIELDS,isKeyShot,readText,shotPerformance,shotProductionSpec,type PerformanceEntry,type StoryboardShot} from '../lib/storyboard'
import Icon from '../components/Icon.vue'
import Dialog from '../components/Dialog.vue'
import VisualPreview from '../components/VisualPreview.vue'
import VisualGenerationPanel from '../components/VisualGenerationPanel.vue'
import KitsuReviewPanel from '../components/KitsuReviewPanel.vue'
import ComfyPanel from '../components/ComfyPanel.vue'
import VisualCharacterPanel from '../components/VisualCharacterPanel.vue'
import LocalReferencePanel from '../components/LocalReferencePanel.vue'
import ShotGuidePanel from '../components/ShotGuidePanel.vue'
import H3PromptPanel from '../components/H3PromptPanel.vue'
import H3ReferenceSummary from '../components/H3ReferenceSummary.vue'
import VideoPostPanel from '../components/VideoPostPanel.vue'
import VisualEffectsPanel from '../components/VisualEffectsPanel.vue'
import {comfyApi,type ComfyReadiness,type ComfyTemplate} from '../lib/comfy-api'
import {usesMediaApi,visualApi,type MediaApiProfile,type VisualReadiness} from '../lib/visual-api'
import {h3TemplateLimits,isH3Template} from '../lib/h3-template'
import {audioDraftsFromBatch,audioReferencePayload,imageDraftsFromBatch,imageReferencePayload,mimoAudioAssets,projectImageCandidates,projectVideoCandidates,validateH3ImageReferenceDrafts,videoDraftsFromBatch,videoReferencePayload,type AudioReferenceDraft,type ImageReferenceDraft,type VideoReferenceDraft} from '../lib/local-reference'
import {formatSeconds,framesToSeconds,guideInputPayload,guidesFromBatch,pickTemplateFrameOption,templateMaxDurationMs,validateGuideDrafts,type GuideDraft} from '../lib/shot-guide'
import {stripGeneratedPromptBlock} from '../lib/h3-prompt'

const store=useWorkbench(),route=useRoute(),router=useRouter()
const projectId=ref(String(route.query.projectId??'')),needId=ref(String(route.query.need??route.query.shot??'')),search=ref('')
const project=computed(()=>store.state.projects.find(p=>p.id===projectId.value)),workbench=computed(()=>project.value?.visualWorkbench??emptyVisualWorkbench())
const productionFilter=ref(['N27','N29'].includes(String(route.query.node))?String(route.query.node):'')
const needs=computed(()=>workbench.value.needs.filter(n=>(n.title+n.description).includes(search.value)&&(!productionFilter.value||(productionFilter.value==='UNASSIGNED'?!n.productionNodeId:n.productionNodeId===productionFilter.value))))
const need=computed(()=>needs.value.find(n=>n.id===needId.value)??needs.value[0])
const storyboard=ref<StoryboardShot[]>([])
const storyboardIssue=ref('')
const batchShot=computed(()=>storyboard.value.find(shot=>shot.id===need.value?.shotId))
function batchPerformance(value?:VisualBatch):PerformanceEntry[]{
 const performance=value?.storyboardShot?.performance
 return Array.isArray(performance)?performance.filter(entry=>entry&&typeof entry==='object') as PerformanceEntry[]:[]
}
function performanceSummary(value?:VisualBatch){
 return batchPerformance(value).map(entry=>`${entry.actor||''}（${entry.cue||''}）→ ${entry.action||''}`).join('；')
}
function specText(shot:StoryboardShot|undefined,key:string){
 const spec=shot?shotProductionSpec(shot):undefined
 return spec?readText(spec,key).trim():''
}
function specKeyShot(shot:StoryboardShot|undefined){return !!shot&&isKeyShot(shot)}
function productionRows(shot:StoryboardShot|undefined){
 if(!shot)return []
 return PRODUCTION_TEXT_FIELDS.filter(key=>key!=='startState'&&key!=='endState'&&specText(shot,key)!=='')
  .map(key=>({key,label:PRODUCTION_FIELD_LABELS[key],value:specText(shot,key)}))
}
watch(()=>[project.value?.id,project.value?.nodes.N24?.status,project.value?.nodes.N24?.revision],async([id],_,onCleanup)=>{
 const controller=new AbortController()
 onCleanup(()=>controller.abort())
 storyboard.value=[];storyboardIssue.value=''
 if(!id)return
 try{
  const response=await fetch(`/api/v1/projects/${encodeURIComponent(id)}/storyboard`,{signal:controller.signal})
  const result=await response.json()
  if(controller.signal.aborted)return
  if(!response.ok)throw new Error(result.message||'分镜读取失败')
  storyboard.value=result.data
 }catch(error){
  if(!controller.signal.aborted)storyboardIssue.value=error instanceof Error?error.message:'分镜读取失败'
 }
},{immediate:true})

const batches=computed(()=>workbench.value.batches.filter(b=>b.needId===need.value?.id).slice().reverse())
const batchId=ref(''),filter=ref('ALL'),compare=ref<string[]>([]),urls=ref<Record<string,string>>({}),durations=ref<Record<string,number>>({}),busy=ref(false)
const localBatches=computed(()=>batches.value.filter(b=>b.parameters.localComfyTemplateId))
const localBatchId=ref('')
const localBatch=computed(()=>localBatches.value.find(b=>b.id===localBatchId.value)??localBatches.value[0])
const remoteBatches=computed(()=>batches.value.filter(b=>!b.parameters.localComfyTemplateId))
const localReasons=computed(()=>{const node=store.catalog.nodes.find(n=>n.id===need.value?.productionNodeId);return project.value&&node?blockingReasons(project.value,node,store.catalog):[]})
const activePlacements=computed(()=>workbench.value.placements.filter(p=>p.active)),needPlacements=computed(()=>activePlacements.value.filter(p=>p.needId===need.value?.id))
const coverageGaps=computed(()=>need.value?.productionNodeId==='N27'?videoCoverageGaps(need.value,needPlacements.value):[])
const candidates=computed(()=>workbench.value.candidates.filter(c=>c.needId===need.value?.id&&(!batchId.value||c.batchId===batchId.value)&&(filter.value==='ALL'||(filter.value==='USED'?used(c):c.status===filter.value))).slice().reverse())
const compared=computed(()=>compare.value.map(id=>workbench.value.candidates.find(c=>c.id===id)).filter((c):c is VisualCandidate=>!!c))
const history=computed(()=>workbench.value.placements.filter(p=>p.needId===need.value?.id).slice().reverse())
const statusNames={PENDING:'待选',KEPT:'已保留',REJECTED:'已淘汰'},referenceNames:Record<string,string>={GENERAL:'一般参考',FIRST_FRAME:'首帧参考',LAST_FRAME:'尾帧参考',CHARACTER:'人物参考',STYLE:'风格参考'}
const money=(cents:number)=>(cents/100).toFixed(2),seconds=(ms?:number)=>((ms??0)/1000).toFixed(3).replace(/\.?0+$/,'')||'0'
const asset=(c:VisualCandidate)=>store.state.assets.find(a=>a.id===c.assetId),batch=(c:VisualCandidate)=>workbench.value.batches.find(b=>b.id===c.batchId)
const used=(c:VisualCandidate)=>activePlacements.value.filter(p=>p.candidateId===c.id).length
const candidate=(p:VisualPlacement)=>workbench.value.candidates.find(c=>c.id===p.candidateId)
const location=(p:VisualPlacement)=>p.purpose==='REFERENCE'?referenceNames[p.referenceRole??'GENERAL']:`${p.trackId} · ${seconds(p.targetStartMs)}–${seconds(p.targetEndMs)} 秒`
const projectImages=computed(()=>projectImageCandidates(workbench.value)),projectVideos=computed(()=>projectVideoCandidates(workbench.value))
const projectAssets=computed(()=>store.state.assets.filter(a=>a.projectId===projectId.value))
const projectAudioAssets=computed(()=>projectAssets.value.filter(a=>['audio/wav','audio/x-wav','audio/mpeg','audio/flac'].includes(a.type)))
const mimoAssets=computed(()=>mimoAudioAssets(projectAssets.value,projectId.value))
const projectCharacters=computed(()=>workbench.value.characters??[])
const candidateNames=computed(()=>{
 const map:Record<string,string>={}
 for(const item of workbench.value.candidates){const file=store.state.assets.find(a=>a.id===item.assetId);map[item.id]=file?.name??item.id}
 return map
})
const assetNames=computed(()=>{
 const map:Record<string,string>={}
 for(const item of store.state.assets)map[item.id]=item.name
 return map
})
async function command(type:string,payload:Record<string,unknown>,message:string){return await store.command({type,payload:{projectId:projectId.value,...payload}},message)}
function context(){needId.value='';compare.value=[];batchId.value='';localBatchId.value='';resetBatchDraft();router.replace({query:{projectId:projectId.value}})}
function chooseNeed(id:string){needId.value=id;compare.value=[];batchId.value='';localBatchId.value='';router.replace({query:{...route.query,need:id}})}
watch(()=>need.value?.id,()=>{compare.value=[];batchId.value='';localBatchId.value=''})
let epoch=0,disposed=false
function revoke(values:Record<string,string>){for(const url of Object.values(values))if(url.startsWith('blob:'))URL.revokeObjectURL(url)}
watch(()=>workbench.value.candidates.map(c=>c.assetId).join('|'),async()=>{
 const current=++epoch,next:Record<string,string>={}
 for(const c of workbench.value.candidates){const a=asset(c);if(a)try{next[c.id]=await store.assetUrl({...a,fileRef:c.fileRef})}catch{}}
 if(disposed||current!==epoch){revoke(next);return}const old=urls.value;urls.value=next;setTimeout(()=>revoke(old),0)
},{immediate:true})
let audioEpoch=0
const audioUrls=ref<Record<string,string>>({})
const toolsOpen=ref(false)

const stillShot=ref(false)
const needOpen=ref(false),editingNeed=ref(''),title=ref(''),description=ref(''),productionNodeId=ref<'N27'|'N29'>('N27'),shotId=ref(''),hasRange=ref(false),desiredStart=ref(0),desiredEnd=ref(3)
function editNeed(value?:VisualNeed){stillShot.value=value?.motionIntent==='STILL';editingNeed.value=value?.id??'';title.value=value?.title??'';description.value=value?.description??'';productionNodeId.value=value?.productionNodeId??(productionFilter.value==='N29'?'N29':'N27');shotId.value=value?.shotId??'';hasRange.value=value?.desiredStartMs!==undefined;desiredStart.value=(value?.desiredStartMs??0)/1000;desiredEnd.value=(value?.desiredEndMs??3000)/1000;needOpen.value=true}
async function saveNeed(){const id=editingNeed.value||uid('need');if(await command(editingNeed.value?'UPDATE_VISUAL_NEED':'CREATE_VISUAL_NEED',{...(editingNeed.value?{needId:id}:{id}),title:title.value,description:description.value,motionIntent:stillShot.value?'STILL':'ACTION',productionNodeId:productionNodeId.value,shotId:shotId.value,...(hasRange.value?{desiredStartMs:Math.round(desiredStart.value*1000),desiredEndMs:Math.round(desiredEnd.value*1000)}:{})},'画面需求已保存')){needOpen.value=false;needId.value=id;productionFilter.value=productionNodeId.value;router.replace({query:{projectId:projectId.value,need:id}})}}
async function removeEmpty(){if(need.value&&window.confirm('删除这个尚无批次的画面需求？')){if(await command('REMOVE_EMPTY_VISUAL_NEED',{needId:need.value.id},'空需求已删除'))needId.value=''}}
const referenceId=ref(''),referenceRoleForBatch=ref('FIRST_FRAME')
const referenceCandidates=computed(()=>workbench.value.candidates.filter(c=>c.mediaKind==='IMAGE'&&c.status!=='REJECTED'))
const batchOpen=ref(false),batchKind=ref<MediaKind>('VIDEO'),prompt=ref(''),externalModel=ref(''),modelId=ref(''),parameters=ref('{}'),budget=ref(0),sourceBatchId=ref('')
watch(()=>[batchOpen.value,projectAudioAssets.value.map(a=>a.id+'|'+a.fileRef).join('|')],async()=>{
 const current=++audioEpoch,next:Record<string,string>={}
 if(!batchOpen.value){revoke(audioUrls.value);audioUrls.value={};return}
 for(const a of projectAudioAssets.value){try{next[a.id]=await store.assetUrl({...a})}catch{}}
 if(disposed||current!==audioEpoch){revoke(next);return}const old=audioUrls.value;audioUrls.value=next;setTimeout(()=>revoke(old),0)
},{immediate:true})
const localTemplates=ref<ComfyTemplate[]>([]),generationChoice=ref(''),dialogueAssetId=ref(''),shotSeconds=ref<number|''>('')
const apiProfiles=ref<MediaApiProfile[]>([]),apiDuration=ref(5),apiAspect=ref('16:9')
const imageRefs=ref<ImageReferenceDraft[]>([]),videoRefs=ref<VideoReferenceDraft[]>([]),audioRefs=ref<AudioReferenceDraft[]>([]),guides=ref<GuideDraft[]>([])
const localTemplateId=computed(()=>generationChoice.value.startsWith('api:')?'':generationChoice.value)
const localTemplate=computed(()=>localTemplates.value.find(t=>t.id===localTemplateId.value))
const apiProfileId=computed(()=>generationChoice.value.startsWith('api:')?generationChoice.value.slice(4):'')
const apiProfile=computed(()=>apiProfiles.value.find(profile=>profile.id===apiProfileId.value))
const apiEstimate=computed(()=>(apiProfile.value?.maxCentsPerSecond??0)*apiDuration.value)
const extendedLocal=computed(()=>batchKind.value==='VIDEO'&&isH3Template(localTemplate.value))
const h3Limits=computed(()=>h3TemplateLimits(localTemplate.value))
const h3TargetMs=computed(()=>{
 if(typeof shotSeconds.value==='number'&&shotSeconds.value>0)return Math.round(shotSeconds.value*1000)
 if(need.value?.desiredStartMs!==undefined&&need.value?.desiredEndMs!==undefined)return need.value.desiredEndMs-need.value.desiredStartMs
 return 0
})
const h3TargetFrames=computed(()=>extendedLocal.value?pickTemplateFrameOption(h3Limits.value.frameOptions,h3TargetMs.value,h3Limits.value.fps):undefined)
const h3MaxDurationMs=computed(()=>extendedLocal.value?templateMaxDurationMs(h3Limits.value.frameOptions,h3Limits.value.fps):undefined)
const h3FrameHint=computed(()=>{
 if(!extendedLocal.value||!h3Limits.value.frameOptions.length)return ''
 const frames=h3TargetFrames.value
 return frames?`按目标时长将使用覆盖档位 ${frames} 帧（${formatSeconds(framesToSeconds(frames,h3Limits.value.fps))} 秒）。`:''
})
const eligibleReferences=computed(()=>{
 const profile=apiProfile.value
 if(!profile)return referenceCandidates.value
 return referenceCandidates.value.filter(candidate=>{
  const file=asset(candidate)
  return file&&['image/png','image/jpeg'].includes(file.type)&&file.size<=profile.maxReferenceBytes
 })
})
const dialogueAssets=computed(()=>store.state.assets.filter(a=>a.projectId===projectId.value&&['audio/wav','audio/x-wav','audio/mpeg','audio/flac'].includes(a.type)))
async function loadGenerationChoices(){
 if(store.connection!=='server')return
 const [local,remote]=await Promise.allSettled([comfyApi<ComfyReadiness>('/readiness'),visualApi<VisualReadiness>('/readiness')])
 localTemplates.value=local.status==='fulfilled'?local.value.templates:[]
 apiProfiles.value=remote.status==='fulfilled'?remote.value.profiles??[]:[]
}
const models=computed(()=>store.state.models.filter(m=>m.capabilities.includes(batchKind.value==='IMAGE'?'IMAGE_GENERATION':'VIDEO_GENERATION')))
function resetBatchSelections(){
 referenceId.value='';referenceRoleForBatch.value='FIRST_FRAME';dialogueAssetId.value=''
 imageRefs.value=[];videoRefs.value=[];audioRefs.value=[];guides.value=[]
}
function resetBatchDraft(){
 sourceBatchId.value='';batchKind.value='VIDEO';prompt.value='';externalModel.value='';modelId.value='';parameters.value='{}';budget.value=0
 generationChoice.value='';apiDuration.value=5;apiAspect.value='16:9';shotSeconds.value=''
 resetBatchSelections()
}
function onGenerationChange(){
 resetBatchSelections()
 prompt.value=stripGeneratedPromptBlock(prompt.value)
}
function setLegacyAudio(value:string){
 dialogueAssetId.value=value
 if(value)audioRefs.value=[]
}
watch(batchKind,()=>{if(batchKind.value==='IMAGE'){resetBatchSelections();generationChoice.value=''}if(!models.value.some(m=>m.id===modelId.value))modelId.value=''})
watch(localTemplateId,()=>{if(localTemplateId.value&&!['CHARACTER','STYLE','GENERAL'].includes(referenceRoleForBatch.value))referenceRoleForBatch.value='CHARACTER'})
watch(apiProfile,profile=>{
 if(!profile)return
 if(!profile.durationSeconds.includes(apiDuration.value))apiDuration.value=profile.durationSeconds[0]
 if(!profile.aspectRatios.includes(apiAspect.value))apiAspect.value=profile.aspectRatios[0]
 if(!eligibleReferences.value.some(candidate=>candidate.id===referenceId.value))referenceId.value=''
})
watch(()=>audioRefs.value.length,length=>{if(length&&dialogueAssetId.value)dialogueAssetId.value=''})
watch(()=>need.value?.id,()=>{if(batchOpen.value){batchOpen.value=false;resetBatchDraft()}})
function newBatch(source=''){
 const old=workbench.value.batches.find(b=>b.id===source)
 const fromApi=!!old&&usesMediaApi(old)
 const {localComfyTemplateId,dialogueAudioAssetId,shotDurationMs,...externalParameters}=old?.parameters??{}
 sourceBatchId.value=source;batchKind.value=old?.mediaKind??'VIDEO';prompt.value=need.value?.shotId?(old?.promptSupplement??''):(old?.prompt??need.value?.description??'')
 externalModel.value=old?.modelSnapshot.name??'';modelId.value=models.value.some(m=>m.id===old?.modelSnapshot.id)?old!.modelSnapshot.id:''
 parameters.value=JSON.stringify(fromApi?{}:externalParameters,null,2);referenceId.value=old?.references?.[0]?.candidateId??''
 referenceRoleForBatch.value=old?.references?.[0]?.role??'FIRST_FRAME';budget.value=(old?.budgetCents??0)/100
 generationChoice.value=fromApi?'api:'+old.modelSnapshot.id:typeof localComfyTemplateId==='string'?localComfyTemplateId:''
 apiDuration.value=fromApi&&typeof externalParameters.durationSeconds==='number'?externalParameters.durationSeconds:5
 apiAspect.value=fromApi&&typeof externalParameters.aspectRatio==='string'?externalParameters.aspectRatio:'16:9'
 dialogueAssetId.value=typeof dialogueAudioAssetId==='string'?dialogueAudioAssetId:typeof old?.audioReference?.assetId==='string'?old.audioReference.assetId:''
 imageRefs.value=imageDraftsFromBatch(old);videoRefs.value=videoDraftsFromBatch(old);audioRefs.value=audioDraftsFromBatch(old);guides.value=guidesFromBatch(old)
 shotSeconds.value=typeof shotDurationMs==='number'?shotDurationMs/1000:''
 batchOpen.value=true;void loadGenerationChoices()
}
async function saveBatch(){
 if(!need.value)return
 if(need.value.shotId&&!batchShot.value){store.toast(storyboardIssue.value||'请核对画面需求的分镜编号','error');return}
 const local=localTemplate.value
 const api=apiProfile.value
 if(localTemplateId.value&&!local){store.toast('请选择已登记的本机模板','error');return}
 if(apiProfileId.value&&!api){store.toast('该 API 模型暂不可用，请检查媒体 Worker','error');return}
 if(api&&referenceId.value&&!eligibleReferences.value.some(candidate=>candidate.id===referenceId.value)){
  store.toast('请选择大小符合要求的 PNG 或 JPEG 首帧','error');return
 }
 if(extendedLocal.value){
  const imageErrors=validateH3ImageReferenceDrafts(imageRefs.value,{maxImages:h3Limits.value.maxImageReferences,candidateIds:new Set(projectImages.value.map(candidate=>candidate.id))})
  if(imageErrors.length){store.toast(imageErrors[0],'error');return}
  if(videoRefs.value.length>h3Limits.value.maxVideoReferences){store.toast(`视频参考最多 ${h3Limits.value.maxVideoReferences} 条`,'error');return}
  if(audioRefs.value.length>h3Limits.value.maxAudioReferences){store.toast(`音轨参考最多 ${h3Limits.value.maxAudioReferences} 条`,'error');return}
  if(audioRefs.value.length&&dialogueAssetId.value){store.toast('历史单台词音轨和音轨参考不能同时使用','error');return}
  if(audioRefs.value.some(ref=>!projectAudioAssets.value.some(asset=>asset.id===ref.assetId))){store.toast('音轨参考须为本作品已入库的音频素材','error');return}
  const guideErrors=validateGuideDrafts(guides.value,{candidates:workbench.value.candidates,audioAssetIds:new Set(mimoAssets.value.map(asset=>asset.id)),fps:h3Limits.value.fps,maxFrames:h3TargetFrames.value})
  if(guideErrors.length){store.toast(guideErrors[0],'error');return}
  if(guides.value.length>9){store.toast('时间轴引导最多 9 条','error');return}
 }
 let config:Record<string,unknown>
 try{
  if(local)config={localComfyTemplateId:local.id,...(local.supportsAudioReference&&!audioRefs.value.length&&dialogueAssetId.value?{dialogueAudioAssetId:dialogueAssetId.value}:{}),...(shotSeconds.value!==''?{shotDurationMs:Math.round(shotSeconds.value*1000)}:{})}
  else if(api)config={durationSeconds:apiDuration.value,...(!referenceId.value?{aspectRatio:apiAspect.value}:{})}
  else config=JSON.parse(parameters.value)
 }
 catch{store.toast('参数必须为有效 JSON 对象','error');return}
 const id=uid('batch')
 const modelFields=api?{apiModel:{id:api.id,name:api.name,protocol:api.protocol,remoteModelId:api.remoteModelId},...(api.pipelineMode==='AUDIO_TO_VIDEO'&&dialogueAssetId.value?{audioAssetId:dialogueAssetId.value}:{})}
  :{externalModel:local?.name??externalModel.value,modelId:local?'':modelId.value}
 const referenceFields=extendedLocal.value?{
  references:imageReferencePayload(imageRefs.value),
  videoReferences:videoReferencePayload(videoRefs.value),
  audioReferences:audioReferencePayload(audioRefs.value),
  guides:guideInputPayload(guides.value),
 }:{references:batchKind.value==='VIDEO'&&referenceId.value&&(!local||local.supportsImageReference)?[{candidateId:referenceId.value,role:api?'FIRST_FRAME':referenceRoleForBatch.value}]:[]}
 if(await command('CREATE_VISUAL_BATCH',{id,needId:need.value.id,mediaKind:batchKind.value,prompt:prompt.value,...modelFields,parameters:config,budgetCents:local?0:Math.round(budget.value*100),...referenceFields,...(sourceBatchId.value?{sourceBatchId:sourceBatchId.value}:{})},'候选批次已保存')){
  batchId.value=id;if(local)localBatchId.value=id;batchOpen.value=false
 }
}
const importOpen=ref(false),importBatchId=ref(''),seed=ref(''),cost=ref(0),note=ref(''),files=ref<File[]>([]),results=ref<string[]>([]),libraryAssetId=ref('')
const importBatch=computed(()=>batches.value.find(b=>b.id===importBatchId.value)),libraryAssets=computed(()=>store.state.assets.filter(a=>a.projectId===projectId.value&&mediaKind(a.type)===importBatch.value?.mediaKind))
function newImport(){importBatchId.value=batchId.value||batches.value[0]?.id||'';seed.value='';cost.value=0;note.value='';files.value=[];results.value=[];importOpen.value=true}
function pickFiles(event:Event){files.value=Array.from((event.target as HTMLInputElement).files??[])}
async function duration(file:File):Promise<number|undefined>{if(mediaKind(file.type)!=='VIDEO')return;const url=URL.createObjectURL(file),v=document.createElement('video');return await new Promise(resolve=>{const finish=(value?:number)=>{clearTimeout(timer);v.removeAttribute('src');v.load();URL.revokeObjectURL(url);resolve(value)};const timer=setTimeout(()=>finish(),4000);v.onloadedmetadata=()=>finish(Number.isFinite(v.duration)&&v.duration>0?Math.round(v.duration*1000):undefined);v.onerror=()=>finish();v.preload='metadata';v.src=url})}
async function importFiles(){if(!project.value)return;busy.value=true;results.value=[];const remaining:File[]=[]
 try{for(const raw of files.value){const extension=raw.name.split('.').pop()?.toLowerCase(),type=({mp4:'video/mp4',webm:'video/webm',png:'image/png',jpg:'image/jpeg',jpeg:'image/jpeg',webp:'image/webp'} as Record<string,string>)[extension??''];if(!raw.size||raw.size>50*1024*1024||!type||mediaKind(type)!==importBatch.value?.mediaKind){results.value.push(raw.name+'：文件类型不匹配或超过 50MB');remaining.push(raw);continue}
  const file=new File([raw],raw.name,{type}),durationMs=await duration(file),uploaded=await store.addAsset(file,project.value.id)
  if(!uploaded){results.value.push(raw.name+'：上传失败');remaining.push(raw);continue}
  if(await command('IMPORT_VISUAL_CANDIDATE',{id:uid('candidate'),batchId:importBatchId.value,assetId:uploaded.id,seed:seed.value,costCents:Math.round(cost.value*100),note:note.value,...(durationMs?{durationMs}:{})},'候选已导入'))results.value.push(raw.name+'：导入成功');else results.value.push(raw.name+'：登记失败，原件已保留在素材库')
 }files.value=remaining}finally{busy.value=false}}
async function importExisting(){if(await command('IMPORT_VISUAL_CANDIDATE',{id:uid('candidate'),batchId:importBatchId.value,assetId:libraryAssetId.value,seed:seed.value,costCents:Math.round(cost.value*100),note:note.value},'现有素材已登记'))results.value.push('现有素材登记成功')}
async function status(c:VisualCandidate,value:string){await command('SET_VISUAL_CANDIDATE_STATUS',{candidateId:c.id,status:value},'候选状态已更新')}
function toggleCompare(id:string){if(compare.value.includes(id))compare.value=compare.value.filter(x=>x!==id);else if(compare.value.length<2)compare.value.push(id);else store.toast('请先移除一条对比候选','error')}
const adoptOpen=ref(false),adoption=ref<VisualCandidate>(),purpose=ref<'TIMELINE'|'REFERENCE'>('TIMELINE'),referenceRole=ref('GENERAL'),trackId=ref('V1'),sourceIn=ref(0),sourceOut=ref(0),sourceDuration=ref(0),targetStart=ref(0),targetEnd=ref(3),reason=ref(''),replacesId=ref('')
watch([targetStart,sourceIn,sourceOut],()=>{if(adoption.value?.mediaKind==='VIDEO')targetEnd.value=Math.round((targetStart.value+sourceOut.value-sourceIn.value)*1000)/1000})
function metadata(id:string,ms:number){durations.value[id]=ms;if(adoptOpen.value&&adoption.value?.id===id&&!sourceDuration.value){sourceDuration.value=ms/1000;sourceOut.value=Math.min(3,ms/1000)}}
function requestAdopt(c:VisualCandidate,replace?:VisualPlacement){adoption.value=c;purpose.value=replace?.purpose??(c.mediaKind==='IMAGE'?'REFERENCE':'TIMELINE');referenceRole.value=replace?.referenceRole??'GENERAL';trackId.value=replace?.trackId??'V1';sourceDuration.value=(c.durationMs??durations.value[c.id]??0)/1000;sourceIn.value=replace?.candidateId===c.id?(replace.sourceInMs??0)/1000:0;sourceOut.value=replace?.candidateId===c.id?(replace.sourceOutMs??0)/1000:Math.min(sourceDuration.value,(need.value?.desiredEndMs??3000)/1000-(need.value?.desiredStartMs??0)/1000);targetStart.value=(replace?.targetStartMs??need.value?.desiredStartMs??0)/1000;targetEnd.value=(replace?.targetEndMs??need.value?.desiredEndMs??3000)/1000;reason.value='';replacesId.value=replace?.id??'';adoptOpen.value=true}
function replacement(){const old=needPlacements.value.find(p=>p.id===replacesId.value);if(!old)return;purpose.value=old.purpose;referenceRole.value=old.referenceRole??'GENERAL';trackId.value=old.trackId??'V1';targetStart.value=(old.targetStartMs??0)/1000;targetEnd.value=(old.targetEndMs??3000)/1000;if(adoption.value?.mediaKind==='VIDEO'){sourceIn.value=0;sourceOut.value=Math.min(sourceDuration.value,targetEnd.value-targetStart.value)}}
async function adopt(){if(!adoption.value)return;const ms=(s:number)=>Math.round(s*1000);if(await command('ADOPT_VISUAL_CANDIDATE',{id:uid('placement'),candidateId:adoption.value.id,purpose:purpose.value,reason:reason.value,...(purpose.value==='TIMELINE'?{targetStartMs:ms(targetStart.value),targetEndMs:ms(targetEnd.value),trackId:trackId.value}:{referenceRole:referenceRole.value}),...(adoption.value.mediaKind==='VIDEO'?{sourceInMs:ms(sourceIn.value),sourceOutMs:ms(sourceOut.value),sourceDurationMs:ms(sourceDuration.value)}:{}),...(replacesId.value?{replacesId:replacesId.value}:{})},'采用决定已记录；制作步骤需单独验收'))adoptOpen.value=false}
const removeOpen=ref(false),removing=ref<VisualPlacement>(),removeReason=ref('')
function requestRemove(p:VisualPlacement){removing.value=p;removeReason.value='';removeOpen.value=true}
async function removePlacement(){if(removing.value&&await command('REMOVE_VISUAL_PLACEMENT',{placementId:removing.value.id,reason:removeReason.value},'已撤销采用，历史和原文件保留'))removeOpen.value=false}
function exportPlan(){if(!project.value)return;const plan={schemaVersion:3,projectId:project.value.id,revision:workbench.value.revision,needs:workbench.value.needs,placements:activePlacements.value,candidates:workbench.value.candidates.filter(c=>activePlacements.value.some(p=>p.candidateId===c.id))};const url=URL.createObjectURL(new Blob([JSON.stringify(plan,null,2)],{type:'application/json'})),a=document.createElement('a');a.href=url;a.download='visual-plan-'+project.value.id+'.json';a.click();URL.revokeObjectURL(url)}
watch(projectId,()=>{needId.value='';compare.value=[];batchId.value='';localBatchId.value='';needOpen.value=false;batchOpen.value=false;importOpen.value=false;adoptOpen.value=false;removeOpen.value=false;toolsOpen.value=false;resetBatchDraft()})
const openForm=computed(()=>needOpen.value||batchOpen.value||importOpen.value||adoptOpen.value||removeOpen.value)
onBeforeRouteLeave(()=>{if(busy.value){store.toast('请等待素材导入完成','error');return false}return !openForm.value||window.confirm('有尚未提交的画面资料，确定放弃并离开？')})
function unload(event:BeforeUnloadEvent){if(openForm.value||busy.value){event.preventDefault();event.returnValue=''}}
onMounted(()=>window.addEventListener('beforeunload',unload));onBeforeUnmount(()=>{disposed=true;epoch++;audioEpoch++;revoke(urls.value);revoke(audioUrls.value);window.removeEventListener('beforeunload',unload)})
</script>

<template><div class="page-content video-workbench">
 <header class="wb-heading">
  <div class="wb-heading-main">
   <p class="wb-kicker"><Icon name="Film" :size="13"/>视觉工作台</p>
   <div class="wb-heading-line"><h1>画面抽卡</h1><span v-if="project" class="wb-summary"><b>{{workbench.needs.length}}</b> 个画面需求<i aria-hidden="true"></i>{{activePlacements.length}} 处已采用</span></div>
   <p class="wb-subtitle">为主体内容和辅助画面抽取候选，选好后交给剪辑。</p>
  </div>
  <button class="btn primary" type="button" :disabled="!project" @click="editNeed()"><Icon name="Plus" :size="16"/>新建画面需求</button>
 </header>
 <section class="wb-context" aria-label="作品与制作任务">
  <label class="wb-field">作品<select v-model="projectId" aria-label="作品" @change="context"><option value="">选择作品</option><option v-for="p in store.state.projects" :key="p.id" :value="p.id">{{p.title}}</option></select></label>
  <label class="wb-field">制作任务<select v-model="productionFilter" aria-label="制作任务筛选"><option value="">全部制作任务</option><option value="N27">主体内容 · N27</option><option value="N29">辅助画面 · N29</option><option value="UNASSIGNED">旧需求 · 待归类</option></select></label>
  <label class="wb-field">查找画面需求<span class="wb-search-wrap"><Icon name="Search" :size="15"/><input v-model="search" aria-label="查找画面需求" placeholder="表情、开场、12 秒…"></span></label>
  <p class="wb-context-note">画面需求归属视频制作任务；支持远程执行接口和手工导入。成片任意时间区间都可单独选片。</p>
 </section>
 <div v-if="!project" class="empty-state"><span class="wb-empty-icon"><Icon name="Images" :size="28"/></span><h2>先选择作品，再描述你想要的画面</h2><p>可以先选参考图，也可以直接优化视频中的某个时间区间。</p></div>
 <template v-else>
  <section class="project-visual-tools" aria-label="作品级画面制作">
   <div class="project-tools-head">
    <div><h2><Icon name="UserRoundCheck" :size="17"/>作品角色与后期工具</h2><p>角色库、视频后期合成与视觉特效默认折叠，按需展开后再加载。</p></div>
    <button class="btn" type="button" :aria-expanded="toolsOpen" @click="toolsOpen=!toolsOpen"><Icon :name="toolsOpen?'ChevronsUpDown':'SlidersHorizontal'" :size="15"/>{{toolsOpen?'收起作品角色与后期工具':'展开作品角色与后期工具'}}</button>
   </div>
   <div v-if="toolsOpen" class="project-tools-body">
    <VisualCharacterPanel :key="'characters-'+project.id" :project-id="project.id" :characters="projectCharacters" :candidates="workbench.candidates" :assets="store.state.assets" :urls="urls"/>
    <div class="project-tool-mounts">
     <VideoPostPanel :key="'video-post-'+project.id" :project-id="project.id"/>
     <VisualEffectsPanel :key="'visual-effects-'+project.id" :project-id="project.id"/>
    </div>
   </div>
  </section>
  <p v-if="workbench.legacyAdoptions.length" class="candidate-notice"><Icon name="Info" :size="15"/><span>已保留旧版镜头、候选和采用历史；旧的整段采用未被猜测成时间区间，请按需要重新指定采用位置。</span></p>
  <div class="candidate-layout">
   <aside class="shot-list" aria-label="画面需求列表">
    <div class="shot-list-head"><h2>画面需求 <span>{{needs.length}}</span></h2></div>
    <div class="shot-list-items">
     <button v-for="n in needs" :key="n.id" type="button" :class="['shot-row',{active:n.id===need?.id}]" :aria-current="n.id===need?.id?'true':undefined" @click="chooseNeed(n.id)"><b>{{n.title}}</b><small>{{n.desiredStartMs!==undefined?seconds(n.desiredStartMs)+'–'+seconds(n.desiredEndMs)+' 秒':'位置待定 / 参考画面'}}</small></button>
     <p v-if="!needs.length" class="shot-list-empty">暂无匹配的画面需求。</p>
    </div>
   </aside>
   <section v-if="need" class="candidate-content">
    <div class="candidate-heading">
     <div class="candidate-heading-main">
      <div class="candidate-title-row"><h2>{{need.title}}</h2><span class="wb-pill">{{need.productionNodeId==='N27'?'主体内容 · N27':need.productionNodeId==='N29'?'辅助画面 · N29':'旧需求待归类'}}</span></div>
      <p class="candidate-desc">{{need.description||'先收集候选，再决定怎样使用。'}}</p>
      <div class="candidate-meta">
       <span><Icon name="Images" :size="13"/>{{need.productionNodeId==='N27'?'主体内容 · N27':need.productionNodeId==='N29'?'辅助画面 · N29':'旧需求待归类，请编辑归属'}}</span>
       <span><Icon name="CheckCircle2" :size="13"/>采用 {{needPlacements.length}} 处</span>
       <span><Icon name="Boxes" :size="13"/>候选批次 {{batches.length}}</span>
      </div>
     </div>
     <div class="heading-actions">
      <button class="btn" type="button" @click="editNeed(need)"><Icon name="Pencil" :size="14"/>编辑需求</button>
      <button class="btn" type="button" :disabled="!!batches.length" @click="removeEmpty"><Icon name="Trash2" :size="14"/>删除空需求</button>
      <button class="btn" type="button" @click="newBatch()"><Icon name="Plus" :size="15"/>新建候选批次</button>
      <button class="btn soft-accent" type="button" :disabled="!batches.length" @click="newImport"><Icon name="Upload" :size="15"/>导入候选</button>
     </div>
    </div>
    <p v-if="coverageGaps.length" class="candidate-notice" role="status"><Icon name="AlertCircle" :size="15"/><span>已选视频未覆盖：<span v-for="gap in coverageGaps" :key="gap.startMs"> {{seconds(gap.startMs)}}–{{seconds(gap.endMs)}} 秒。</span> 可补抽动态镜头，或缩短目标时间。</span></p>
    <div v-if="localBatches.length > 1" class="candidate-filters"><label>本机抽卡批次<select v-model="localBatchId"><option value="">最新本机批次</option><option v-for="b in localBatches" :key="b.id" :value="b.id">{{b.modelSnapshot.name}} · {{b.prompt.slice(0,30)}}</option></select></label></div>
    <ComfyPanel v-if="need.productionNodeId&&localBatch" :key="project.id+localBatch.id" :project-id="project.id" :node-id="need.productionNodeId" :batch="localBatch" :reasons="localReasons"/>
    <VisualGenerationPanel v-if="!localBatches.length||remoteBatches.length" :key="project.id+need.id" :project-id="project.id" :need="need" :batches="remoteBatches"/>
    <div class="candidate-filters candidate-filter-bar">
     <label>批次<select v-model="batchId" aria-label="批次"><option value="">全部批次</option><option v-for="(b,i) in batches" :key="b.id" :value="b.id">第 {{batches.length-i}} 批 · {{b.mediaKind==='IMAGE'?'图片':'视频'}} · {{b.modelSnapshot.name}}</option></select></label>
     <label>状态<select v-model="filter" aria-label="候选状态"><option value="ALL">全部候选</option><option value="PENDING">待选</option><option value="KEPT">已保留</option><option value="REJECTED">已淘汰</option><option value="USED">正在使用</option></select></label>
     <span class="candidate-count"><Icon name="Images" :size="14"/>当前显示 {{candidates.length}} 条</span>
    </div>
    <div v-if="compared.length" class="compare-panel">
     <div class="section-heading"><div><h3>候选对比 · {{compared.length}} / 2</h3><p class="section-sub">并排核对表情、动作与构图后再决定采用。</p></div><button class="text-link" type="button" @click="compare=[]">清空对比</button></div>
     <div class="compare-grid">
      <article v-for="c in compared" :key="c.id">
       <VisualPreview :src="urls[c.id]??''" :kind="c.mediaKind" :label="asset(c)?.name??'候选'" @metadata="ms=>metadata(c.id,ms)"/>
       <b>{{asset(c)?.name}}</b>
       <p>{{c.mediaKind==='IMAGE'?'图片':'视频'}} · seed {{c.seed||'未记录'}}</p>
      </article>
     </div>
    </div>
    <div class="video-candidate-grid">
     <article v-for="c in candidates" :key="c.id" :class="['video-candidate',{adopted:used(c)}]" :data-candidate-id="c.id">
      <div class="candidate-stage">
       <VisualPreview :src="urls[c.id]??''" :kind="c.mediaKind" :label="asset(c)?.name??'候选'" @metadata="ms=>metadata(c.id,ms)"/>
       <span class="candidate-media-tag"><Icon :name="c.mediaKind==='VIDEO'?'Film':'Image'" :size="12"/>{{c.mediaKind==='IMAGE'?'图片':'视频'}}</span>
      </div>
      <div class="candidate-description">
       <div class="candidate-name"><h3>{{asset(c)?.name}}</h3><span :class="['badge',used(c)?'success':c.status==='REJECTED'?'warning':c.status==='KEPT'?'accent':'neutral']">{{used(c)?'已用 '+used(c)+' 处':statusNames[c.status]}}</span></div>
       <p>{{c.mediaKind==='IMAGE'?'图片':'视频'}} · {{batch(c)?.modelSnapshot.name}} · seed {{c.seed||'未记录'}} · {{c.costBasis==='RESERVED'?'预留 ':''}}¥{{money(c.costCents)}}<template v-if="c.costBasis==='RESERVED'">（待核账单）</template></p>
       <p v-if="performanceSummary(batch(c))" class="candidate-performance">表演快照：{{performanceSummary(batch(c))}}</p>
       <details>
        <summary>提示词与生成记录</summary>
        <div class="candidate-details">
         <p>{{batch(c)?.prompt}}</p>
         <template v-if="batch(c)?.storyboardShot&&(batchPerformance(batch(c)).length||productionRows(batch(c)?.storyboardShot).length||specText(batch(c)?.storyboardShot,'startState')||specKeyShot(batch(c)?.storyboardShot))">
          <p><b>建立批次时的分镜快照 {{batch(c)?.storyboardShot?.id}} · 制作要求</b></p>
          <p v-if="specKeyShot(batch(c)?.storyboardShot)" class="key-shot-end"><b>关键镜 · 结束画面（选片核对）</b>{{specText(batch(c)?.storyboardShot,'endState')||'未记录'}}</p>
          <p v-if="specText(batch(c)?.storyboardShot,'startState')">起始画面：{{specText(batch(c)?.storyboardShot,'startState')}}</p>
          <p v-for="row in productionRows(batch(c)?.storyboardShot)" :key="row.key">{{row.label}}：{{row.value}}</p>
          <template v-if="batchPerformance(batch(c)).length">
           <p><b>表演要求（按记录顺序）</b></p>
           <ol class="shot-performance"><li v-for="(entry,index) in batchPerformance(batch(c))" :key="index">人物：{{entry.actor}}；触发时机：{{entry.cue}}；可见动作：{{entry.action}}</li></ol>
          </template>
         </template>
         <H3ReferenceSummary :batch="batch(c)" :candidate-names="candidateNames" :asset-names="assetNames" :fps="24"/>
         <pre>{{JSON.stringify(batch(c)?.parameters,null,2)}}</pre>
         <p class="file-checksum">SHA-256 {{c.sha256}}</p>
         <div class="candidate-detail-links">
          <a v-if="urls[c.id]" class="text-link" :href="urls[c.id]" :download="asset(c)?.name"><Icon name="Download" :size="13"/>下载原件</a>
          <button class="text-link" type="button" @click="newBatch(c.batchId)"><Icon name="RotateCcw" :size="13"/>沿用设置建立下一批</button>
         </div>
        </div>
       </details>
      </div>
      <div class="video-candidate-actions">
       <div class="candidate-secondary-actions">
        <button class="btn subtle" type="button" :aria-pressed="compare.includes(c.id)" @click="toggleCompare(c.id)"><Icon name="PanelsTopLeft" :size="14"/>{{compare.includes(c.id)?'移出对比':'加入对比'}}</button>
        <button class="btn subtle" type="button" :disabled="store.saving||!!used(c)" @click="status(c,c.status==='KEPT'?'PENDING':'KEPT')"><Icon :name="c.status==='KEPT'?'RotateCcw':'Check'" :size="14"/>{{c.status==='KEPT'?'取消保留':'保留'}}</button>
        <button class="btn subtle danger" type="button" :disabled="store.saving||!!used(c)" @click="status(c,c.status==='REJECTED'?'PENDING':'REJECTED')"><Icon :name="c.status==='REJECTED'?'RotateCcw':'Trash2'" :size="14"/>{{c.status==='REJECTED'?'恢复候选':'淘汰'}}</button>
       </div>
       <div class="candidate-primary-actions">
        <button class="btn primary" type="button" :disabled="store.saving||c.status==='REJECTED'" @click="requestAdopt(c)"><Icon name="CheckCircle2" :size="15"/>选择采用范围</button>
        <KitsuReviewPanel :project-id="project.id" :node-id="need?.productionNodeId||'N27'" kind="CANDIDATE" :source-id="c.id" :local-shot-id="need?.shotId||''" label="Kitsu 审片" compact/>
       </div>
      </div>
     </article>
    </div>
    <div v-if="!candidates.length" class="empty-state"><span class="wb-empty-icon"><Icon name="Images" :size="26"/></span><h3>为这幅画面积累选择</h3><p>新建图片或视频批次，导入候选后进行比较。</p></div>
    <section v-if="needPlacements.length" class="placement-section">
     <div class="section-heading"><div><h3>此需求的采用决定</h3><p class="section-sub">采用只记录方案和采用范围，不会直接渲染成片或完成制作步骤。</p></div><span class="wb-pill">{{needPlacements.length}} 处使用中</span></div>
     <div class="placement-list">
      <article v-for="p in needPlacements" :key="p.id" class="placement-row" :data-placement-id="p.id">
       <div class="placement-preview"><VisualPreview v-if="candidate(p)" :src="urls[p.candidateId]??''" :kind="candidate(p)!.mediaKind" :label="'采用片段 '+location(p)" :start-ms="p.sourceInMs" :end-ms="p.sourceOutMs"/></div>
       <div class="placement-body">
        <div class="placement-title"><b>{{location(p)}}</b><span class="badge success">使用中</span></div>
        <p>{{candidate(p)?asset(candidate(p)!)?.name:''}}<span v-if="p.sourceInMs!==undefined"> · 取素材 {{seconds(p.sourceInMs)}}–{{seconds(p.sourceOutMs)}} 秒</span></p>
        <p class="placement-reason">{{p.reason}}</p>
        <div class="placement-actions">
         <button class="btn subtle" type="button" @click="requestAdopt(candidate(p)!,p)"><Icon name="Pencil" :size="13"/>调整范围</button>
         <button class="btn subtle danger" type="button" @click="requestRemove(p)"><Icon name="Trash2" :size="13"/>撤销采用</button>
        </div>
       </div>
      </article>
     </div>
    </section>
    <details v-if="history.length" class="adoption-history"><summary>采用历史 · {{history.length}} 条</summary><article v-for="p in history" :key="p.id"><b>{{p.active?'使用中':p.supersededBy?'已替换':'已撤销'}} · {{location(p)}}</b><p>{{p.reason}}</p><p v-if="p.removeReason">撤销原因：{{p.removeReason}}</p></article></details>
   </section>
   <section v-else class="empty-state"><span class="wb-empty-icon"><Icon name="Images" :size="28"/></span><h2>从你想改善的画面开始</h2><p>例如人物表情、开场氛围，或成片第 12～15 秒。</p></section>
  </div>
  <section v-if="activePlacements.length" class="project-plan">
   <div class="section-heading"><div><h2>作品画面采用方案</h2><p>已记录素材与区间，尚未渲染为新成片。</p></div><button class="btn" type="button" @click="exportPlan"><Icon name="Download" :size="15"/>导出采用方案</button></div>
   <div class="plan-scroll"><table><thead><tr><th>画面需求</th><th>采用位置 / 用途</th><th>素材范围</th><th>候选</th></tr></thead><tbody><tr v-for="p in activePlacements" :key="p.id"><td>{{workbench.needs.find(n=>n.id===p.needId)?.title}}</td><td>{{location(p)}}</td><td>{{p.sourceInMs===undefined?'图片':seconds(p.sourceInMs)+'–'+seconds(p.sourceOutMs)+' 秒'}}</td><td>{{candidate(p)?asset(candidate(p)!)?.name:''}}</td></tr></tbody></table></div>
  </section>
 </template>
 <details v-if="workbench.legacyAdoptions.length" class="adoption-history"><summary>旧版整段采用归档 · {{workbench.legacyAdoptions.length}} 条</summary><pre>{{JSON.stringify(workbench.legacyAdoptions,null,2)}}</pre></details>
 <Dialog :open="needOpen" :title="editingNeed?'编辑画面需求':'新建画面需求'" @close="needOpen=false"><form class="form-stack" @submit.prevent="saveNeed"><label>画面需求名称<input v-model="title" required maxlength="120" placeholder="例如：第 12 秒的人物表情"></label><label>画面描述<textarea v-model="description" maxlength="10000" rows="3"/></label><label class="checkbox-label"><input v-model="stillShot" type="checkbox">有意静止（如标题卡）</label><label class="checkbox-label"><input v-model="hasRange" type="checkbox">已确定成片中的目标时间范围</label><div v-if="hasRange" class="form-row"><label>目标起点（秒）<input v-model.number="desiredStart" type="number" min="0" step="0.001" required></label><label>目标终点（秒）<input v-model.number="desiredEnd" type="number" min="0.001" step="0.001" required></label></div><label>所属制作任务<select v-model="productionNodeId" aria-label="所属制作任务"><option value="N27">主体内容 · N27</option><option value="N29">辅助画面 · N29</option></select></label><label>分镜编号（可选）<input v-model="shotId" list="storyboard-shot-ids" maxlength="100" placeholder="不按分镜组织时留空"><datalist id="storyboard-shot-ids"><option v-for="shot in storyboard" :key="shot.id" :value="shot.id">{{shot.action}}</option></datalist></label><div class="dialog-actions"><button class="btn primary" :disabled="store.saving">保存画面需求</button></div></form></Dialog>
 <Dialog :open="batchOpen" title="新建候选批次" @close="batchOpen=false"><form class="form-stack" @submit.prevent="saveBatch"><label>候选类型<select v-model="batchKind" aria-label="候选类型"><option value="VIDEO">视频片段</option><option value="IMAGE">图片 / 参考帧</option></select></label><template v-if="need?.shotId">
 <p v-if="!batchShot" role="alert">{{storyboardIssue || '请在 N24 核对这个分镜编号。'}}</p>
  <details v-else open><summary>{{batchShot.id}} · {{batchShot.durationMs/1000}} 秒 · {{batchShot.framing}}</summary>
   <p v-if="specKeyShot(batchShot)" class="key-shot-end"><b>关键镜 · 结束画面（选片核对）</b>{{specText(batchShot,'endState')||'未记录'}}</p>
   <p v-if="specText(batchShot,'startState')">起始画面：{{specText(batchShot,'startState')}}</p>
   <p v-for="row in productionRows(batchShot)" :key="row.key">{{row.label}}：{{row.value}}</p>
   <p>{{batchShot.action}}</p><p>来源 {{batchShot.source}}</p><p>接点 {{batchShot.transition}}</p>
   <ul v-if="batchShot.dialogue?.length"><li v-for="line in batchShot.dialogue??[]" :key="line.line">{{line.speaker}}：{{line.text}}</li></ul>
   <p v-else>本镜无对白</p><ol v-if="shotPerformance(batchShot).length" class="shot-performance" aria-label="分镜表演要求"><li v-for="(entry,index) in shotPerformance(batchShot)" :key="index">人物：{{entry.actor}}；触发时机：{{entry.cue}}；可见动作：{{entry.action}}</li></ol><p v-if="batchShot.prompt">{{batchShot.prompt}}</p>
  </details>
</template>
 <label v-if="batchKind==='VIDEO'&&(localTemplates.length||apiProfiles.length||generationChoice)">
  生成方式
  <select v-model="generationChoice" aria-label="生成方式" @change="onGenerationChange">
   <option value="">外部模型 / 手工导入</option>
   <option v-if="apiProfileId&&!apiProfile" :value="generationChoice">上批 API 模型暂不可用</option>
   <option v-for="t in localTemplates" :key="t.id" :value="t.id">{{t.name}}</option>
   <option v-for="profile in apiProfiles" :key="profile.id" :value="'api:'+profile.id">{{profile.name}}{{profile.provider==='SELF_HOSTED_LTX'?'（自托管 LTX）':'（云端 API）'}}</option>
  </select>
 </label>
 <p v-if="extendedLocal&&localTemplate&&!localTemplate.ready&&!localTemplate.startable" class="candidate-notice" role="status">模板当前未就绪：{{localTemplate.message||'请检查本机节点与模型'}}</p>
 <p v-if="extendedLocal" class="candidate-hint">本机模板能力：图片参考最多 {{h3Limits.maxImageReferences}} 张、视频参考最多 {{h3Limits.maxVideoReferences}} 条、音轨参考最多 {{h3Limits.maxAudioReferences}} 条<template v-if="h3Limits.supportsGuides">、支持时间轴引导（{{h3Limits.fps}}fps）</template>。{{h3FrameHint}}</p>
 <label>{{need?.shotId?'补充提示词（可选）':'提示词'}}<textarea v-model="prompt" :required="!need?.shotId" :maxlength="apiProfile?.maxPromptChars??10000" rows="3"/></label>
 <label v-if="localTemplateId">片段目标（秒，可选）<input v-model.number="shotSeconds" type="number" min="0.001" step="0.001" placeholder="默认按画面需求的目标区间"><small>目标超过模板档位时，可拆分动作后分别抽卡。<template v-if="h3FrameHint">{{h3FrameHint}}</template></small></label>
 <template v-if="extendedLocal">
  <LocalReferencePanel :key="'refs-'+projectId+localTemplateId" v-model:imageRefs="imageRefs" v-model:videoRefs="videoRefs" v-model:audioRefs="audioRefs" :urls="urls" :images="projectImages" :videos="projectVideos" :audio-assets="projectAudioAssets" :audio-urls="audioUrls" :characters="projectCharacters" :candidate-names="candidateNames" :max-images="h3Limits.maxImageReferences" :max-videos="h3Limits.maxVideoReferences" :max-audios="h3Limits.maxAudioReferences" :max-duration-ms="h3MaxDurationMs" :fps="h3Limits.fps" :legacy-audio="!!dialogueAssetId"/>
  <label v-if="localTemplate?.supportsAudioReference">历史单台词音轨（旧路径，可选）
   <select :value="dialogueAssetId" :disabled="audioRefs.length>0" aria-label="历史单台词音轨" @change="setLegacyAudio(($event.target as HTMLSelectElement).value)"><option value="">无历史单音轨</option><option v-for="a in dialogueAssets" :key="a.id" :value="a.id">{{a.name}}</option></select>
   <small>{{audioRefs.length?'已使用音轨参考，历史单音轨不可同时使用。':'保留旧批次 parameters.dialogueAudioAssetId 单音频路径；选择后会清空音轨参考。'}}</small>
  </label>
  <ShotGuidePanel v-if="h3Limits.supportsGuides" :key="'guides-'+projectId+localTemplateId" v-model:guides="guides" :candidates="workbench.candidates" :images="projectImages" :videos="projectVideos" :audio-assets="mimoAssets" :audio-urls="audioUrls" :candidate-names="candidateNames" :fps="h3Limits.fps" :max-duration-ms="h3MaxDurationMs" :target-frames="h3TargetFrames" :frame-options="h3Limits.frameOptions"/>
  <H3PromptPanel v-model:prompt="prompt" :references="imageRefs" :video-references="videoRefs" :audio-references="audioRefs" :guides="guides" :characters="projectCharacters" :legacy-audio="!!dialogueAssetId" :audio-names="assetNames" :candidate-names="candidateNames"/>
 </template>
 <template v-else>
 <label v-if="localTemplate?.supportsAudioReference">已入库的台词音轨（可选）<select v-model="dialogueAssetId"><option value="">无台词参考</option><option v-for="a in dialogueAssets" :key="a.id" :value="a.id">{{a.name}}</option></select><small v-if="dialogueAssetId">请在提示词中写 &lt;Audio 1&gt; 并标明说话人和台词。生成后逐句核对口型。</small></label>
 <template v-if="!generationChoice">
  <label>登记的生成模型<select v-model="modelId" aria-label="登记的生成模型"><option value="">填写外部模型</option><option v-for="m in models" :key="m.id" :value="m.id">{{m.name}}</option></select></label>
  <label v-if="!modelId">外部模型名称与版本<input v-model="externalModel" required maxlength="200"></label>
 </template>
 <label v-if="batchKind==='VIDEO'&&apiProfile?.pipelineMode!=='AUDIO_TO_VIDEO'&&(!localTemplateId||localTemplate?.supportsImageReference)">
  {{apiProfile?'首帧参考图（可选）':'视频参考图（可选）'}}
  <select v-model="referenceId" :aria-label="apiProfile?'首帧参考图':'视频参考图'">
   <option value="">直接文生视频</option>
   <option v-for="candidate in eligibleReferences" :key="candidate.id" :value="candidate.id">{{asset(candidate)?.name}}</option>
  </select>
  <small v-if="apiProfile">选用本作品已入库的 PNG 或 JPEG；画幅按首帧确定。</small>
  <small v-else-if="localTemplateId&&referenceId">在提示词中用 &lt;Picture 1&gt; 指明参考的角色或风格。</small>
 </label>
 <label v-if="referenceId&&!apiProfileId&&(!localTemplateId||localTemplate?.supportsImageReference)">
  参考图用途<select v-model="referenceRoleForBatch" aria-label="参考图用途"><option v-if="!localTemplateId" value="FIRST_FRAME">首帧</option><option v-if="!localTemplateId" value="LAST_FRAME">尾帧</option><option value="CHARACTER">人物</option><option value="STYLE">风格</option></select>
 </label>
 <template v-if="apiProfile">
  <label>生成时长<select v-model="apiDuration"><option v-for="value in apiProfile.durationSeconds" :key="value" :value="value">{{value}} 秒</option></select></label>
  <label v-if="!referenceId">画幅<select v-model="apiAspect"><option v-for="value in apiProfile.aspectRatios" :key="value" :value="value">{{value}}</option></select></label>
 </template>
 <label v-else-if="!generationChoice">生成参数（JSON）<textarea v-model="parameters" rows="3" spellcheck="false"/><small>仅记录生成选项，请勿填入密钥或认证头。</small></label>
 </template>
 <label v-if="!localTemplateId">
  批次登记费用上限（元）<input v-model.number="budget" type="number" :min="apiEstimate/100" step="0.01" required>
   <small v-if="apiProfile?.provider==='SELF_HOSTED_LTX'">自托管 LTX 运行端不产生云端费用；需权重、版本与可执行性检查通过。</small>
   <small v-else-if="apiProfile">当前模型一条预留 ¥{{money(apiEstimate)}}，实际扣费以供应商账单为准。</small>
   <small v-else>约束人工登记费用。</small>
 </label>
 <div class="dialog-actions"><button class="btn primary" :disabled="store.saving">保存批次</button></div></form></Dialog>
 <Dialog :open="importOpen" title="导入画面候选" wide @close="()=>{if(!busy)importOpen=false}"><form class="form-stack" @submit.prevent="importFiles"><label>导入到批次<select v-model="importBatchId" :disabled="busy" aria-label="导入到批次"><option v-for="(b,i) in batches" :key="b.id" :value="b.id">第 {{batches.length-i}} 批 · {{b.mediaKind==='IMAGE'?'图片':'视频'}} · {{b.modelSnapshot.name}}</option></select></label><div class="form-row"><label>seed<input v-model="seed" aria-label="seed" maxlength="100" :disabled="busy"></label><label>每条候选登记费用（元）<input v-model.number="cost" type="number" min="0" step="0.01" required :disabled="busy"></label></div><label>备注<input v-model="note" maxlength="2000" :disabled="busy"></label><label>选择候选文件<input type="file" :accept="importBatch?.mediaKind==='IMAGE'?'.png,.jpg,.jpeg,.webp':'.mp4,.webm'" multiple :disabled="busy" @change="pickFiles"><small>单文件不超过 50MB；批量登记的 seed 和费用会应用于所选文件。</small></label><div v-if="results.length" class="import-results" role="status"><p v-for="(line,i) in results" :key="i">{{line}}</p></div><div class="dialog-actions"><button class="btn" type="button" :disabled="busy" @click="importOpen=false">关闭</button><button class="btn primary" :disabled="busy||store.saving||!files.length">{{busy?'正在导入…':'上传并登记候选'}}</button></div></form><details class="existing-assets"><summary>从本作品素材库登记</summary><label>候选素材<select v-model="libraryAssetId" aria-label="候选素材"><option value="">选择现有素材</option><option v-for="a in libraryAssets" :key="a.id" :value="a.id">{{a.name}}</option></select></label><button class="btn" :disabled="busy||store.saving||!libraryAssetId" @click="importExisting">登记现有素材</button></details></Dialog>
 <Dialog :open="adoptOpen" title="选择采用范围" wide @close="adoptOpen=false"><form v-if="adoption" class="form-stack" @submit.prevent="adopt"><VisualPreview :src="urls[adoption.id]??''" :kind="adoption.mediaKind" :label="'片段预览'" :start-ms="Math.round(sourceIn*1000)" :end-ms="sourceOut>sourceIn?Math.round(sourceOut*1000):undefined" @metadata="ms=>metadata(adoption!.id,ms)"/><label>采用用途<select v-model="purpose" aria-label="采用用途"><option value="TIMELINE">用于成片的一段画面</option><option value="REFERENCE">参考图 / 参考片段</option></select></label><label v-if="needPlacements.length">替换现有采用（可选）<select v-model="replacesId" aria-label="替换现有采用" @change="replacement"><option value="">新增采用，保留其他区间</option><option v-for="p in needPlacements" :key="p.id" :value="p.id">{{location(p)}}</option></select></label><template v-if="adoption.mediaKind==='VIDEO'"><label>素材总时长（秒）<input v-model.number="sourceDuration" type="number" min="0.001" step="0.001" required :readonly="!!adoption.durationMs"><small>浏览器读取；无法读取时请核对原件后填写。</small></label><div class="form-row"><label>素材入点（秒）<input v-model.number="sourceIn" type="number" min="0" step="0.001" required></label><label>素材出点（秒）<input v-model.number="sourceOut" type="number" min="0.001" step="0.001" required></label></div></template><template v-if="purpose==='TIMELINE'"><div class="form-row"><label>成片起点（秒）<input v-model.number="targetStart" type="number" min="0" step="0.001" required></label><label>成片终点（秒）<input v-model.number="targetEnd" type="number" min="0.001" step="0.001" required :readonly="adoption.mediaKind==='VIDEO'"></label></div><label>画面轨道<input v-model="trackId" required pattern="[A-Za-z0-9_-]+" maxlength="100" placeholder="V1"><small>视频按原速采用；同一轨道不可重叠。叠加画面可使用 V2 等其他轨道。</small></label></template><label v-else>参考用途<select v-model="referenceRole" aria-label="参考用途"><option v-for="(name,key) in referenceNames" :key="key" :value="key">{{name}}</option></select></label><label>采用原因<textarea v-model="reason" required maxlength="2000" rows="2"/></label><p class="small">这里只记录采用方案，不直接渲染成片，也不会完成制作步骤。所属制作任务及已交接使用此画面的剪辑步骤会需复查。</p><div class="dialog-actions"><button class="btn" type="button" @click="adoptOpen=false">取消</button><button class="btn primary" :disabled="store.saving">确认采用</button></div></form></Dialog>
 <Dialog :open="removeOpen" title="撤销这条采用决定" @close="removeOpen=false"><form class="form-stack" @submit.prevent="removePlacement"><p>撤销后保留原件和完整历史，相关使用步骤可能需要复查。</p><label>撤销原因<textarea v-model="removeReason" required maxlength="2000" rows="2"/></label><div class="dialog-actions"><button class="btn primary" :disabled="store.saving">确认撤销</button></div></form></Dialog>
</div></template>

<style scoped>
.video-workbench{max-width:1440px;margin:0 auto;padding-top:18px;padding-bottom:56px;font-size:14px;color:var(--ink,#18213D);min-width:0}
.video-workbench *{min-width:0}
.video-workbench h1,.video-workbench h2,.video-workbench h3,.video-workbench h4{margin:0;color:var(--ink,#18213D)}

.wb-heading{display:flex;align-items:center;justify-content:space-between;gap:12px 16px;flex-wrap:wrap;margin-bottom:16px;min-width:0}
.wb-heading-main{flex:1;min-width:0}
.wb-kicker{display:inline-flex;align-items:center;gap:6px;margin:0 0 3px;font-size:12px;font-weight:600;letter-spacing:.06em;color:var(--accent,#5146E5)}
.wb-heading-line{display:flex;align-items:baseline;gap:6px 12px;flex-wrap:wrap;min-width:0}
.wb-heading h1{margin:0;font-size:26px;line-height:1.25;letter-spacing:-.02em;font-weight:650;color:var(--ink,#18213D)}
.wb-summary{display:inline-flex;align-items:center;gap:6px;flex-wrap:wrap;font-size:13px;line-height:1.4;color:var(--muted,#596781)}
.wb-summary b{font-size:14px;font-weight:700;color:var(--ink,#18213D);font-variant-numeric:tabular-nums}
.wb-summary i{display:inline-block;width:3px;height:3px;border-radius:50%;background:#B7BED0}
.wb-subtitle{margin:4px 0 0;font-size:13px;line-height:1.55;color:var(--muted,#596781);max-width:760px}

.video-workbench .btn{display:inline-flex;align-items:center;justify-content:center;gap:7px;min-height:40px;margin:0;padding:0 14px;border:1px solid #DCE1EC;border-radius:10px;background:var(--surface,#fff);color:#2B3350;font-size:14px;font-weight:600;line-height:1.2;white-space:nowrap;cursor:pointer;box-shadow:none;transform:none;transition:background .15s,border-color .15s,box-shadow .15s,color .15s}
.video-workbench .btn svg{flex:none}
.video-workbench .btn:hover:not(:disabled){background:#F5F6FB;border-color:#C7CDDE;transform:none}
.video-workbench .btn.primary{background:var(--accent,#5146E5);border-color:var(--accent,#5146E5);color:#fff;box-shadow:0 4px 12px rgba(81,70,229,.2)}
.video-workbench .btn.primary:hover:not(:disabled){background:#4338D1;border-color:#4338D1}
.video-workbench .btn.primary:disabled{box-shadow:none}
.video-workbench .btn.soft-accent{background:var(--soft,#EEEDFF);border-color:#D5D1FB;color:#3B30C7}
.video-workbench .btn.soft-accent:hover:not(:disabled){background:#E4E1FF;border-color:#C4BEF7}
.video-workbench .btn.subtle{min-height:36px;padding:0 11px;font-size:13px;font-weight:500;background:#F7F8FC;border-color:#E3E7F1;color:#3A4360}
.video-workbench .btn.subtle:hover:not(:disabled){background:#EEF0F8;border-color:#D4DAE8}
.video-workbench .btn.danger{color:#A23D34}
.video-workbench .btn.danger:hover:not(:disabled){background:#FFF3EF;border-color:#F2CFC6}
.video-workbench .btn:focus-visible,.video-workbench .text-link:focus-visible,.video-workbench .shot-row:focus-visible,.video-workbench summary:focus-visible{outline:2px solid var(--accent,#5146E5);outline-offset:2px}
.video-workbench .btn:disabled,.video-workbench .text-link:disabled{opacity:.48;cursor:not-allowed}
.video-workbench .text-link{display:inline-flex;align-items:center;gap:5px;min-height:32px;margin:0;padding:0 2px;border:0;border-radius:4px;background:none;color:var(--accent,#5146E5);font-size:13px;font-weight:500;line-height:1.4;cursor:pointer;text-decoration:none}
.video-workbench .text-link:hover{color:#3B30C7;text-decoration:underline}
.video-workbench select,.video-workbench input:not([type=checkbox]):not([type=radio]),.video-workbench textarea{width:100%;min-width:0;max-width:100%;min-height:40px;padding:9px 12px;border:1px solid #D9DEEB;border-radius:10px;background:var(--surface,#fff);color:#1E2540;font:inherit;font-size:14px;line-height:1.5;box-sizing:border-box;box-shadow:none;transition:border-color .15s,box-shadow .15s}
.video-workbench select{padding-right:30px}
.video-workbench textarea{resize:vertical;line-height:1.65}
.video-workbench select:focus,.video-workbench input:focus,.video-workbench textarea:focus{outline:none;border-color:var(--accent,#5146E5);box-shadow:0 0 0 3px rgba(81,70,229,.14)}
.video-workbench input::placeholder,.video-workbench textarea::placeholder{color:#8A92A6}
.video-workbench input:disabled,.video-workbench select:disabled,.video-workbench textarea:disabled{background:#F5F6FA;color:#8A92A6}

.wb-context{display:grid;grid-template-columns:minmax(160px,1fr) minmax(160px,1fr) minmax(180px,1.2fr);gap:12px 16px;align-items:end;padding:16px;margin-bottom:16px;border:1px solid var(--line,#DFE5F0);border-radius:var(--radius,14px);background:var(--surface,#fff);min-width:0}
.wb-field{display:grid;gap:6px;min-width:0;font-size:12px;font-weight:600;color:#2B3350}
.wb-search-wrap{position:relative;display:flex;align-items:center;min-width:0}
.wb-search-wrap>svg{position:absolute;left:12px;color:#8A93A6;pointer-events:none}
.wb-search-wrap input{padding-left:34px}
.wb-context-note{grid-column:1/-1;margin:0;font-size:12px;line-height:1.55;color:var(--muted,#596781)}

.project-visual-tools{display:grid;gap:12px;margin-bottom:16px;min-width:0}
.project-tools-head{display:flex;justify-content:space-between;align-items:center;gap:12px 16px;flex-wrap:wrap;min-width:0;padding:12px 16px;border:1px solid var(--line,#DFE5F0);border-radius:var(--radius,14px);background:var(--surface,#fff)}
.project-tools-head>div{flex:1 1 260px;min-width:0}
.project-tools-head h2{display:flex;align-items:center;gap:8px;margin:0 0 4px;font-size:16px;font-weight:650;color:var(--ink,#18213D)}
.project-tools-head h2 svg{color:var(--accent,#5146E5);flex:none}
.project-tools-head p{margin:0;font-size:12px;line-height:1.55;color:var(--muted,#596781)}
.project-tools-body{display:grid;grid-template-columns:minmax(0,1fr);gap:14px;min-width:0}
.project-tool-mounts{display:grid;grid-template-columns:minmax(0,1fr);gap:16px;min-width:0}

.candidate-notice{display:flex;align-items:flex-start;gap:8px;margin:0 0 12px;padding:10px 12px;border:1px solid #F0D9AE;border-radius:10px;background:#FFF8E8;color:#7A4E12;font-size:13px;line-height:1.55;overflow-wrap:anywhere}
.candidate-notice>svg{flex:none;margin-top:2px}
.candidate-notice>span{min-width:0}

.candidate-layout{display:grid;grid-template-columns:236px minmax(0,1fr);gap:20px;align-items:start;min-width:0}
.shot-list{position:sticky;top:16px;display:grid;gap:6px;min-width:0;max-height:calc(100vh - 32px);overflow:auto;padding:12px;border:1px solid var(--line,#DFE5F0);border-radius:var(--radius,14px);background:var(--surface,#fff)}
.shot-list-head{display:flex;align-items:center;justify-content:space-between;padding:2px 4px 4px}
.shot-list h2{display:flex;align-items:center;gap:6px;margin:0;font-size:14px;font-weight:650;color:var(--ink,#18213D)}
.shot-list h2 span{display:inline-grid;place-items:center;min-width:22px;height:22px;padding:0 6px;border-radius:999px;background:var(--soft,#EEEDFF);color:var(--accent,#5146E5);font-size:12px;font-weight:600;font-variant-numeric:tabular-nums}
.shot-list-items{display:grid;gap:4px;min-width:0}
.shot-row{display:grid;gap:4px;width:100%;padding:10px 12px;text-align:left;border:1px solid transparent;border-radius:10px;background:transparent;color:inherit;cursor:pointer;overflow-wrap:anywhere;transition:background .15s,border-color .15s}
.shot-row b{font-size:13px;font-weight:600;line-height:1.4;color:#2B3350}
.shot-row small{font-size:12px;line-height:1.4;color:var(--muted,#596781)}
.shot-row:hover{background:#F6F7FC}
.shot-row.active{background:var(--soft,#EEEDFF);border-color:#D6D2FA}
.shot-row.active b{color:#3B30C7}
.shot-list-empty{margin:0;padding:10px 8px;font-size:12px;line-height:1.55;color:var(--muted,#596781)}

.candidate-content{display:grid;grid-template-columns:minmax(0,1fr);gap:16px;min-width:0}
.candidate-heading{display:flex;justify-content:space-between;align-items:flex-start;gap:12px 16px;flex-wrap:wrap;padding:16px 18px;border:1px solid var(--line,#DFE5F0);border-radius:var(--radius,14px);background:var(--surface,#fff);min-width:0}
.candidate-heading-main{flex:1 1 280px;min-width:0}
.candidate-title-row{display:flex;align-items:center;gap:8px;flex-wrap:wrap;min-width:0}
.candidate-heading h2{margin:0;font-size:20px;font-weight:650;line-height:1.35;letter-spacing:-.01em;color:var(--ink,#18213D);overflow-wrap:anywhere}
.wb-pill{display:inline-flex;align-items:center;gap:5px;flex:none;padding:3px 9px;border-radius:999px;background:#F1F3F9;color:#4A536A;font-size:12px;font-weight:600;line-height:1.4;white-space:nowrap}
.candidate-desc{margin:6px 0 0;font-size:13px;line-height:1.6;color:var(--muted,#596781);overflow-wrap:anywhere}
.candidate-meta{display:flex;align-items:center;gap:6px 14px;flex-wrap:wrap;margin-top:10px;font-size:12px;line-height:1.45;color:#55607A}
.candidate-meta span{display:inline-flex;align-items:center;gap:5px;min-width:0;overflow-wrap:anywhere}
.candidate-meta svg{color:#7B849B;flex:none}
.candidate-heading .heading-actions{display:flex;flex-wrap:wrap;align-items:center;gap:8px;flex:0 1 auto}

.candidate-filters{display:flex;flex-wrap:wrap;align-items:end;gap:10px 14px;padding:12px 14px;border:1px solid var(--line,#DFE5F0);border-radius:12px;background:var(--surface,#fff);min-width:0}
.candidate-filters label{display:grid;gap:5px;min-width:150px;flex:1 1 160px;max-width:290px;font-size:12px;font-weight:600;color:#2B3350}
.candidate-filters select{min-height:38px;padding:7px 30px 7px 10px;font-size:13px}
.candidate-filter-bar{align-items:end}
.candidate-count{display:inline-flex;align-items:center;gap:6px;margin-left:auto;padding-bottom:9px;font-size:12px;line-height:1.4;color:var(--muted,#596781);white-space:nowrap}
.candidate-count svg{flex:none;color:#7B849B}

.section-heading{display:flex;align-items:center;justify-content:space-between;gap:10px 14px;flex-wrap:wrap;min-width:0}
.section-heading h2,.section-heading h3{margin:0;font-size:16px;font-weight:650;color:var(--ink,#18213D)}
.section-sub{margin:4px 0 0;font-size:12px;line-height:1.55;color:var(--muted,#596781);overflow-wrap:anywhere}

.compare-panel{padding:14px 16px;border:1px solid var(--line,#DFE5F0);border-radius:var(--radius,14px);background:var(--surface,#fff);min-width:0}
.compare-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:12px;margin-top:12px}
.compare-grid article{display:grid;gap:6px;min-width:0;padding:10px;border:1px solid #E6EAF3;border-radius:12px;background:#FAFBFE}
.compare-grid b{font-size:13px;font-weight:600;color:var(--ink,#18213D);overflow-wrap:anywhere}
.compare-grid p{margin:0;font-size:12px;line-height:1.5;color:var(--muted,#596781);overflow-wrap:anywhere}
.compare-grid :deep(.visual-preview){height:auto;max-height:none;aspect-ratio:16/9}

.video-candidate-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(min(100%,282px),1fr));gap:16px;align-items:stretch;min-width:0}
.video-candidate{display:flex;flex-direction:column;min-width:0;border:1px solid var(--line,#DFE5F0);border-radius:var(--radius,14px);background:var(--surface,#fff);overflow:hidden;box-shadow:0 1px 2px rgba(24,33,61,.04);transition:border-color .15s,box-shadow .15s}
.video-candidate:hover{border-color:#CDD5E6;box-shadow:0 6px 18px rgba(24,33,61,.06)}
.video-candidate.adopted{border-color:#B9DCCF;box-shadow:0 0 0 1px rgba(8,119,93,.08)}
.candidate-stage{position:relative;background:#0F1628;min-width:0;line-height:0}
.candidate-stage :deep(.visual-preview){border-radius:0;aspect-ratio:16/9;max-height:260px}
.candidate-media-tag{position:absolute;top:10px;left:10px;display:inline-flex;align-items:center;gap:4px;padding:3px 8px;border-radius:999px;background:rgba(15,22,40,.72);border:1px solid rgba(255,255,255,.14);color:#F2F4FB;font-size:12px;font-weight:600;line-height:1.4;pointer-events:none;backdrop-filter:blur(4px)}
.candidate-description{display:grid;grid-template-columns:minmax(0,1fr);gap:8px;padding:12px 14px 0;min-width:0}
.candidate-name{display:flex;align-items:flex-start;justify-content:space-between;gap:8px;min-width:0}
.candidate-name h3{margin:0;font-size:14px;font-weight:650;line-height:1.4;color:var(--ink,#18213D);overflow-wrap:anywhere}
.video-workbench .badge{display:inline-flex;align-items:center;gap:4px;flex:none;padding:3px 8px;border-radius:999px;background:#F1F3F9;color:#4A536A;font-size:12px;font-weight:600;line-height:1.4;white-space:nowrap}
.video-workbench .badge.success{background:#E7F5EF;color:var(--green,#08775D)}
.video-workbench .badge.warning{background:#FFF4E5;color:#8A5A14}
.video-workbench .badge.accent{background:var(--soft,#EEEDFF);color:var(--accent,#5146E5)}
.video-workbench .badge.neutral{background:#F1F3F9;color:#4A536A}
.candidate-description>p{margin:0;font-size:12px;line-height:1.55;color:var(--muted,#596781);overflow-wrap:anywhere}
.candidate-description .candidate-performance{padding:7px 9px;border-radius:8px;background:#F5F7FC;color:#4A536A;font-size:12px;line-height:1.55}
.candidate-description details{border-top:1px solid #EEF1F7;padding-top:6px;min-width:0}
.candidate-description summary{display:flex;align-items:center;gap:6px;min-height:32px;padding:4px 0;border-radius:6px;cursor:pointer;font-size:12px;font-weight:600;color:#4A536A}
.candidate-description summary:hover{color:var(--accent,#5146E5)}
.candidate-details{display:grid;grid-template-columns:minmax(0,1fr);gap:8px;margin:2px 0 2px;min-width:0}
.candidate-details p{margin:0;font-size:12px;line-height:1.6;color:var(--muted,#596781);overflow-wrap:anywhere}
.candidate-details p b{color:#3A4360;font-weight:600}
.candidate-details pre{margin:0;max-height:180px;overflow:auto;padding:8px 10px;border-radius:8px;background:#F5F7FC;font-size:11px;line-height:1.5;color:#3A4360;white-space:pre-wrap;word-break:break-word}
.candidate-details .key-shot-end{display:grid;gap:2px;padding:8px 10px;border:1px solid #EED9AE;border-radius:8px;background:#FFF9EC;color:#6F4D12;font-size:12px;line-height:1.6}
.candidate-details .key-shot-end b{font-size:12px;color:#9A5B1F}
.shot-performance{margin:0;padding-left:18px;font-size:12px;line-height:1.6;color:var(--muted,#596781)}
.candidate-details .file-checksum{font-family:ui-monospace,SFMono-Regular,Consolas,monospace;font-size:11px;line-height:1.5;color:#7B849B;word-break:break-all}
.candidate-detail-links{display:flex;flex-wrap:wrap;align-items:center;gap:6px 12px;padding-bottom:4px}
.video-candidate-actions{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:8px;margin-top:auto;padding:10px 14px 14px;border-top:1px solid #EEF1F7;background:#FCFDFF;min-width:0}
.candidate-secondary-actions{display:flex;flex-wrap:wrap;gap:6px;min-width:0}
.candidate-primary-actions{display:flex;flex-wrap:wrap;align-items:center;gap:6px 8px;min-width:0}
.candidate-primary-actions :deep(.kitsu-send-wrap){display:inline-flex;min-width:0}

.empty-state{display:grid;justify-items:center;gap:8px;padding:38px 20px;border:1px dashed #D8DEEB;border-radius:var(--radius,14px);background:var(--surface,#fff);text-align:center;color:var(--muted,#596781);min-width:0}
.video-workbench .empty-state h2,.video-workbench .empty-state h3{margin:0;font-size:16px;font-weight:650;color:var(--ink,#18213D)}
.video-workbench .empty-state p{margin:0;font-size:13px;line-height:1.6;color:var(--muted,#596781);max-width:440px}
.wb-empty-icon{display:grid;place-items:center;width:52px;height:52px;border-radius:14px;background:#F1F3F9;color:#7B849B}

.placement-section{display:grid;gap:12px;min-width:0}
.placement-section h3{margin:0;font-size:16px;font-weight:650;color:var(--ink,#18213D)}
.placement-list{display:grid;grid-template-columns:minmax(0,1fr);gap:10px;min-width:0}
.placement-row{display:grid;grid-template-columns:minmax(150px,190px) minmax(0,1fr);gap:14px;padding:12px;border:1px solid var(--line,#DFE5F0);border-radius:12px;background:var(--surface,#fff);font-size:13px;line-height:1.6;min-width:0}
.placement-preview{min-width:0;align-self:start}
.placement-preview :deep(.visual-preview){border-radius:10px}
.placement-body{display:grid;grid-template-columns:minmax(0,1fr);gap:6px;align-content:start;min-width:0}
.placement-title{display:flex;align-items:center;gap:8px;flex-wrap:wrap;min-width:0}
.placement-title b{min-width:0;font-size:14px;font-weight:650;color:var(--ink,#18213D);overflow-wrap:anywhere}
.placement-body p{margin:0;font-size:12px;line-height:1.6;color:var(--muted,#596781);overflow-wrap:anywhere}
.placement-body .placement-reason{color:#4A536A}
.placement-actions{display:flex;flex-wrap:wrap;gap:6px;margin-top:2px}

.adoption-history{margin-top:12px;padding:10px 14px;border:1px solid var(--line,#DFE5F0);border-radius:12px;background:var(--surface,#fff);font-size:13px;min-width:0}
.adoption-history summary{display:flex;align-items:center;min-height:32px;cursor:pointer;font-weight:600;color:#3A4360}
.adoption-history article{display:grid;gap:3px;padding:8px 0;border-top:1px solid #EEF1F7;min-width:0}
.adoption-history b{font-size:13px;font-weight:600;color:#2B3350;overflow-wrap:anywhere}
.adoption-history p{margin:0;font-size:12px;line-height:1.55;color:var(--muted,#596781);overflow-wrap:anywhere}
.adoption-history pre{max-height:300px;overflow:auto;margin:8px 0 0;padding:8px 10px;border-radius:8px;background:#F5F7FC;font-size:11px;line-height:1.5;color:#3A4360;white-space:pre-wrap;word-break:break-word}

.project-plan{display:grid;grid-template-columns:minmax(0,1fr);gap:12px;margin-top:20px;padding:16px 18px;border:1px solid var(--line,#DFE5F0);border-radius:var(--radius,14px);background:var(--surface,#fff);min-width:0}
.project-plan h2{margin:0 0 4px;font-size:17px;font-weight:650;color:var(--ink,#18213D)}
.project-plan .section-heading p{margin:0;font-size:12px;line-height:1.55;color:var(--muted,#596781)}
.plan-scroll{overflow-x:auto;border:1px solid #E6EAF3;border-radius:10px;min-width:0}
.project-plan table{width:100%;min-width:0;border-collapse:collapse;font-size:13px;text-align:left}
.project-plan th,.project-plan td{padding:10px 12px;border-bottom:1px solid #EEF1F7;vertical-align:top;text-align:left;overflow-wrap:anywhere}
.project-plan th{background:#F8F9FD;font-size:12px;font-weight:600;color:#59657D;white-space:normal}
.project-plan tbody tr:last-child td{border-bottom:0}

.video-workbench .form-stack{gap:14px}
.video-workbench .form-stack label{display:grid;gap:6px;margin:0;font-size:13px;font-weight:600;line-height:1.45;color:#2B3350}
.video-workbench .form-stack label.checkbox-label{display:flex;align-items:center;gap:8px;font-weight:500;color:#3A4360;min-height:32px}
.video-workbench .form-stack label.checkbox-label input{width:16px;height:16px;min-height:16px;margin:0;flex:none;accent-color:var(--accent,#5146E5)}
.video-workbench .form-stack input:not([type=checkbox]):not([type=radio]),.video-workbench .form-stack select,.video-workbench .form-stack textarea{width:100%;min-width:0;min-height:42px;margin:0;padding:9px 12px;border:1px solid #D9DEEB;border-radius:10px;background:#fff;color:#1E2540;font:inherit;font-size:14px;font-weight:400;line-height:1.5;box-sizing:border-box}
.video-workbench .form-stack textarea{min-height:84px;resize:vertical;line-height:1.65}
.video-workbench .form-stack input:focus,.video-workbench .form-stack select:focus,.video-workbench .form-stack textarea:focus{outline:none;border-color:var(--accent,#5146E5);box-shadow:0 0 0 3px rgba(81,70,229,.14)}
.video-workbench .form-stack small{display:block;margin:0;font-size:12px;font-weight:400;line-height:1.55;color:var(--muted,#596781)}
.video-workbench .form-stack .form-row{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:12px}
.video-workbench .form-stack p{margin:0;font-size:13px;line-height:1.6;color:var(--muted,#596781);overflow-wrap:anywhere}
.video-workbench .form-stack p[role=alert]{padding:9px 11px;border:1px solid #F5DAD2;border-radius:9px;background:#FFF3EF;color:#9A3A2A;font-size:12px}
.video-workbench .form-stack .key-shot-end{display:grid;gap:2px;padding:8px 10px;border:1px solid #EED9AE;border-radius:8px;background:#FFF9EC;color:#6F4D12;font-size:12px;line-height:1.6}
.video-workbench .form-stack .candidate-notice{display:flex;gap:8px;padding:9px 11px;margin:0;border:1px solid #F0D9AE;border-radius:9px;background:#FFF8E8;color:#7A4E12;font-size:12px;line-height:1.55}
.video-workbench .form-stack .candidate-hint{margin:0;font-size:12px;line-height:1.55;color:var(--muted,#596781)}
.video-workbench .form-stack details{border:1px solid #E6EAF3;border-radius:10px;padding:8px 10px;background:#FAFBFE;min-width:0}
.video-workbench .form-stack details summary{cursor:pointer;font-size:13px;font-weight:600;color:#3A4360;overflow-wrap:anywhere}
.video-workbench .form-stack details p,.video-workbench .form-stack details li{font-size:12px;line-height:1.6;color:var(--muted,#596781);overflow-wrap:anywhere;margin:5px 0 0}
.video-workbench .form-stack details ul,.video-workbench .form-stack details ol{margin:6px 0 0;padding-left:18px}
.video-workbench .form-stack details summary:focus-visible{outline:2px solid var(--accent,#5146E5);outline-offset:2px}
.video-workbench .form-stack .btn{min-height:40px;margin:0;padding:0 14px;border:1px solid #DCE1EC;border-radius:10px;background:#fff;color:#2B3350;font-size:14px;font-weight:600;box-shadow:none;transform:none}
.video-workbench .form-stack .btn:hover:not(:disabled){background:#F5F6FB;border-color:#C7CDDE;transform:none}
.video-workbench .form-stack .btn.primary{background:var(--accent,#5146E5);border-color:var(--accent,#5146E5);color:#fff}
.video-workbench .form-stack .btn.primary:hover:not(:disabled){background:#4338D1;border-color:#4338D1}
.video-workbench .form-stack .import-results{display:grid;gap:4px;padding:9px 11px;border:1px solid #CFEBE0;border-radius:9px;background:#F1FAF6;color:#1F6F58;font-size:12px;line-height:1.55}
.video-workbench .form-stack .import-results p{color:inherit;margin:0}
.video-workbench .form-stack .dialog-actions{display:flex;align-items:center;justify-content:flex-end;gap:8px;flex-wrap:wrap}
.video-workbench .existing-assets{margin-top:14px;padding:10px 12px;border:1px solid #E3E7F1;border-radius:10px;background:#F8F9FD;min-width:0}
.video-workbench .existing-assets summary{cursor:pointer;font-size:13px;font-weight:600;color:#3A4360}
.video-workbench .existing-assets label{display:grid;gap:5px;margin:10px 0 8px;font-size:12px;font-weight:600;color:#2B3350}
.video-workbench .existing-assets select{min-height:38px;font-size:13px}
.video-workbench .existing-assets .btn{width:100%;min-height:38px;font-size:13px}

.video-workbench input[type=checkbox]:focus-visible,.video-workbench input[type=radio]:focus-visible{outline:2px solid var(--accent,#5146E5);outline-offset:2px}
@media(max-width:1040px){
 .candidate-layout{grid-template-columns:200px minmax(0,1fr);gap:16px}
}
@media(max-width:860px){
 .wb-context{grid-template-columns:repeat(2,minmax(0,1fr))}
 .wb-field:last-of-type{grid-column:1/-1}
 .candidate-layout{grid-template-columns:minmax(0,1fr);gap:12px}
 .shot-list{position:static;max-height:none;overflow:visible;padding:10px}
 .shot-list-items{display:flex;gap:8px;overflow-x:auto;padding-bottom:2px}
 .shot-row{flex:0 0 auto;width:auto;min-width:148px;max-width:230px;border-color:#E6EAF3;background:#FBFCFE}
 .candidate-content{gap:12px}
 .wb-heading h1{font-size:24px}
}
@media(max-width:700px){
 .candidate-heading{padding:14px}
 .candidate-heading h2{font-size:18px}
 .candidate-heading .heading-actions{width:100%}
 .candidate-heading .heading-actions .btn{flex:1 1 calc(50% - 4px)}
 .candidate-filters{padding:10px 12px}
 .candidate-filters label{flex:1 1 100%;max-width:none}
 .candidate-count{margin-left:0;padding-bottom:0}
 .compare-grid{grid-template-columns:minmax(0,1fr)}
 .video-candidate-grid{grid-template-columns:minmax(0,1fr)}
 .candidate-primary-actions{flex-direction:column;align-items:stretch;width:100%}
 .candidate-primary-actions .btn,.candidate-primary-actions :deep(.kitsu-send-wrap),.candidate-primary-actions :deep(.kitsu-send-wrap>.btn){width:100%}
 .candidate-secondary-actions{width:100%}
 .candidate-secondary-actions .btn{flex:1 1 auto}
 .video-candidate-actions{padding:10px 12px 12px}
 .placement-row{grid-template-columns:minmax(0,1fr)}
 .placement-preview{max-width:260px}
 .project-plan{padding:14px}
 .project-tools-head{padding:12px}
}
@media(max-width:640px){
 .video-workbench{padding-top:14px;padding-bottom:40px}
 .video-workbench .btn{min-height:44px}
 .video-workbench .btn.subtle{min-height:40px}
 .wb-heading>.btn{width:100%}
 .wb-context{grid-template-columns:minmax(0,1fr);padding:14px}
 .wb-field:last-of-type{grid-column:auto}
 .candidate-heading .heading-actions .btn{flex:1 1 100%}
 .wb-context select,.wb-context input,.candidate-filters select{font-size:16px;min-height:44px}
 .project-tools-head>.btn{width:100%}
 .project-plan .section-heading .btn{width:100%}
 .candidate-detail-links .text-link{min-height:40px}
 .video-workbench .text-link{min-height:40px}
 .video-workbench .form-stack .form-row{grid-template-columns:minmax(0,1fr)}
 .video-workbench .form-stack label input,.video-workbench .form-stack label select,.video-workbench .form-stack label textarea{font-size:16px;min-height:44px}
 .video-workbench .form-stack .dialog-actions .btn{flex:1 1 auto}
 .wb-heading h1{font-size:23px}
 .video-candidate-actions{flex-direction:column;align-items:stretch}
}
@media(max-width:360px){
 .wb-heading h1{font-size:22px}
 .candidate-title-row h2{font-size:17px}
 .candidate-secondary-actions .btn{flex:1 1 100%}
 .wb-summary{font-size:12px}
}
@media(prefers-reduced-motion:reduce){
 .video-workbench .btn,.video-workbench .shot-row,.video-candidate,.candidate-filters select,.wb-context select{transition:none}
}
</style>
