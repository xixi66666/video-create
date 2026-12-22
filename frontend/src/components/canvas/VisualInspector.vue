<script setup lang="ts">
import {computed,onBeforeUnmount,reactive,ref,useId,watch} from 'vue'
import {RouterLink,useRouter} from 'vue-router'
import {
 ArrowLeft,AudioLines,Check,ChevronRight,Copy,ExternalLink,Film,Image as ImageIcon,ImageOff,Images,LoaderCircle,Maximize2,PanelsTopLeft,Pencil,Plus,RefreshCw,RotateCcw,ScrollText,ShieldAlert,ShieldCheck,Star,UserPlus,UsersRound,X,
} from 'lucide-vue-next'
import {uid,type Project} from '../../lib/domain'
import {useWorkbench} from '../../stores/workbench'
import type {CanvasItem} from '../../lib/creative-canvas'
import {parseStoryboard,type StoryboardShot} from '../../lib/storyboard'
import type {VisualCandidate,VisualNeed,VisualPlacement} from '../../lib/visual-candidates'
import {
 buildImportProfileCharacterPayload,characterViewNames,characterViews,emptyCharacterDraft,importedCharacterStatus,validateCharacterDraft,validateProfileForImport,
 type CharacterDraft,type CharacterView,type VisualCharacter,
} from '../../lib/visual-character'
import {
 activePlacements,activePlacementsForNeed,assignedViewSlots,availableViewCandidates,batchSource,batchSummary,batchesForNeed,buildAdoptPayload,buildCreateNeedCommand,buildSaveCharacterCommand,buildSyncScriptCharactersCommand,
 candidatePreviewMap,candidateState,candidatesLink,characterDraftKey,characterImportRows,characterSourceLabel,characterViewSlots,coverageGapsForNeed,formatDateTime,formatMoney,formatSeconds,importableProfileCount,
 isCharacterPendingCasting,isProfileImportBatch,isProfileImportCandidate,isProfileImportNeed,isSafePreviewRef,matchVoiceCast,msFromSeconds,needStats,placementLocation,productionNodeNames,profilePreviewEntries,queryCandidates,resolveCandidatePreview,scriptRoleOf,scriptRoleSummary,toggleCompareIds,usedCount,userNeedsNewestFirst,voiceCastMatchName,voiceWorkbenchLink,workbenchOf,
 type AdoptFormValues,type CandidateSourceKey,type CandidateStatusFilter,type CharacterImportProfile,type CharacterScriptRole,
} from '../../lib/canvas-visual'
import VisualOverlay from './VisualOverlay.vue'
import VisualMedia from './VisualMedia.vue'
import VisualAdoptDialog from './VisualAdoptDialog.vue'

const props=defineProps<{project:Project;item:CanvasItem}>()
const emit=defineEmits<{dirty:[value:boolean];select:[id:string]}>()
const store=useWorkbench(),router=useRouter()
const storyboardListId=useId()
const sourceOrder:CandidateSourceKey[]=['local','api','ltx','manual','profile','other']

const wb=computed(()=>workbenchOf(props.project))
const characters=computed(()=>wb.value.characters??[])
const profiles=computed(()=>Array.isArray(store.state.characterProfiles)?store.state.characterProfiles:[])
const projectAssets=computed(()=>store.state.assets.filter(asset=>asset.projectId===props.project.id))
const projectAssetMap=computed(()=>new Map(projectAssets.value.map(asset=>[asset.id,asset])))
const libraryAssetMap=computed(()=>new Map(store.state.assets.map(asset=>[asset.id,asset])))
const candidateMap=computed(()=>new Map(wb.value.candidates.map(candidate=>[candidate.id,candidate])))
const batchMap=computed(()=>new Map(wb.value.batches.map(batch=>[batch.id,batch])))
const needMap=computed(()=>new Map(wb.value.needs.map(need=>[need.id,need])))

const kind=computed(()=>props.item.kind)
const currentCharacter=computed(()=>kind.value==='character'?characters.value.find(character=>character.id===props.item.refId):undefined)
const currentNeed=computed(()=>kind.value==='need'?needMap.value.get(props.item.refId):undefined)
const currentBatch=computed(()=>kind.value==='batch'?batchMap.value.get(props.item.refId):undefined)
const currentCandidate=computed(()=>kind.value==='candidate'?candidateMap.value.get(props.item.refId):undefined)

/* 剧本同步角色、来源与配音匹配展示 */
const scriptRoleMap=computed(()=>{
 const map:Record<string,CharacterScriptRole|undefined>={}
 for(const character of characters.value)map[character.id]=scriptRoleOf(character)
 return map
})
const pendingCharacterCount=computed(()=>characters.value.filter(character=>isCharacterPendingCasting(character)).length)
const currentScriptRole=computed(()=>currentCharacter.value?scriptRoleOf(currentCharacter.value):undefined)
const currentPending=computed(()=>currentCharacter.value?isCharacterPendingCasting(currentCharacter.value):false)
const currentSourceLabel=computed(()=>characterSourceLabel(currentCharacter.value))
const currentRoleNeed=computed(()=>currentScriptRole.value?.needId?needMap.value.get(currentScriptRole.value.needId):undefined)
const currentVoiceCastEntry=computed(()=>matchVoiceCast(currentCharacter.value,props.project.voiceCast))
const currentVoiceCastSummary=computed(()=>{
 const entry=currentVoiceCastEntry.value
 if(!entry)return ''
 const speaker=typeof entry.speaker==='string'?entry.speaker.trim():''
 const role=typeof entry.name==='string'&&entry.name.trim()?entry.name.trim():typeof entry.roleId==='string'&&entry.roleId.trim()?entry.roleId.trim():'已有选角'
 const meta=[entry.roleId,entry.version?`v${entry.version}`:''].filter(Boolean).join(' · ')
 return `说话人「${speaker}」→ ${role}${meta?`（${meta}）`:''}`
})
const currentVoiceMatchName=computed(()=>voiceCastMatchName(currentCharacter.value))
const voiceLink=computed(()=>voiceWorkbenchLink(props.project.id))
function roleFor(character:VisualCharacter){return scriptRoleMap.value[character.id]}
function roleSummary(character:VisualCharacter){const role=roleFor(character);return role?scriptRoleSummary(role):''}
function openRoleNeed(){const needId=currentScriptRole.value?.needId;if(needId)emit('select',`need:${needId}`)}
function openShot(shotId:string){if(shotId)emit('select',`shot:${shotId}`)}

/* 候选预览：仅当前作品 assetMap 中 fileRef 一致、种类匹配且引用为合法 /api/v1/files/ID 的候选可预览；失败后不允许采用。 */
const previews=computed(()=>candidatePreviewMap(wb.value.candidates,projectAssetMap.value,props.project.id))
const urls=computed<Record<string,string>>(()=>{
 const map:Record<string,string>={}
 for(const [id,preview] of Object.entries(previews.value))map[id]=preview.url
 return map
})
const failedPreviewUrls=ref<Record<string,true>>({})
function markPreviewFailed(candidateId:string|undefined){
 if(!candidateId)return
 const preview=previews.value[candidateId]
 if(preview)failedPreviewUrls.value[preview.url]=true
}
function isPreviewable(candidate:Pick<VisualCandidate,'id'>|null|undefined){
 if(!candidate)return false
 const preview=previews.value[candidate.id]
 return !!preview&&!failedPreviewUrls.value[preview.url]
}
function isPreviewableById(candidateId:string|undefined){return !!candidateId&&isPreviewable({id:candidateId})}

function candidateName(candidate:VisualCandidate|undefined){if(!candidate)return '未知候选';return projectAssetMap.value.get(candidate.assetId)?.name||candidate.id}
function candidateNameById(id:string){return candidateName(candidateMap.value.get(id))}
const candidateNames=computed(()=>{
 const map:Record<string,string>={}
 for(const candidate of wb.value.candidates)map[candidate.id]=candidateName(candidate)
 return map
})
function batchOf(candidate:VisualCandidate){return batchMap.value.get(candidate.batchId)}
function needName(id:string){return needMap.value.get(id)?.title||'需求不存在'}
function used(candidate:VisualCandidate){return usedCount(wb.value,candidate.id)}
const mediaDurations=ref<Record<string,number>>({})
function onMetadata(candidateId:string,ms:number){if(Number.isFinite(ms)&&ms>0)mediaDurations.value[candidateId]=ms}

/* 人物库与导入 */
const characterStatuses=computed(()=>{
 const map:Record<string,ReturnType<typeof importedCharacterStatus>>={}
 for(const character of characters.value)map[character.id]=importedCharacterStatus(character,profiles.value,store.state.assets,wb.value.candidates)
 return map
})
const importRows=computed(()=>characterImportRows(profiles.value,characters.value,store.state.assets))
const importableCount=computed(()=>importableProfileCount(importRows.value))
function slotsFor(character:VisualCharacter){return characterViewSlots(character,wb.value.candidates,projectAssets.value)}
function assignedSlotsFor(character:VisualCharacter){return assignedViewSlots(character,wb.value.candidates,projectAssets.value)}
function profileRowFor(character:VisualCharacter){return character.profileId?importRows.value.find(row=>row.profile.id===character.profileId):undefined}
const importModalRows=computed(()=>importOpen.value?importRows.value.map(row=>({...row,previews:profilePreviewEntries(row.profile,store.state.assets)})):[])
function importPreviewBlocked(row:{previews:Array<{url?:string}>}){return row.previews.some(entry=>!entry.url)}
function profileAssetName(assetId:string){return libraryAssetMap.value.get(assetId)?.name??assetId}

/* 人物对比、放大、编辑与导入弹层 */
const characterCompareId=ref('')
const compareCharacter=computed(()=>characterCompareId.value?characters.value.find(character=>character.id===characterCompareId.value):undefined)
const compareCharacterSlots=computed(()=>compareCharacter.value?assignedSlotsFor(compareCharacter.value):[])
function openCharacterCompare(character:VisualCharacter){if(!assignedSlotsFor(character).length)return;characterCompareId.value=character.id}
const lightbox=ref<{src:string;kind:'IMAGE'|'VIDEO';label:string}|null>(null)
const lightboxTitle=computed(()=>lightbox.value?.kind==='VIDEO'?'播放视频':'查看大图')
const lightboxLinkAllowed=computed(()=>isSafePreviewRef(lightbox.value?.src??''))
function openLightbox(kindValue:'IMAGE'|'VIDEO',src:string,label:string){if(!src)return;lightbox.value={src,kind:kindValue,label}}
function openSlotLightbox(characterName:string,label:string,candidateId?:string){if(!candidateId)return;openLightbox('IMAGE',urls.value[candidateId]??'',`${characterName} · ${label}视图`)}

const charEditorOpen=ref(false),charEditorMode=ref<'new'|'edit'|'clone'>('new'),charError=ref(''),charSaving=ref(false),charTouched=ref(false)
const charDraft=reactive<CharacterDraft>(emptyCharacterDraft())
const charBaseline=ref('')
const charEditorTitle=computed(()=>charEditorMode.value==='edit'?'编辑人物':charEditorMode.value==='clone'?'复制为新人物':'新建人物')
const charDirty=computed(()=>charEditorOpen.value&&characterDraftKey({id:charDraft.id,name:charDraft.name,description:charDraft.description,views:charDraft.views})!==charBaseline.value)
const imageCandidates=computed(()=>wb.value.candidates.filter(candidate=>candidate.mediaKind==='IMAGE'&&candidate.status!=='REJECTED'))
const charErrors=computed(()=>validateCharacterDraft({id:charDraft.id,name:charDraft.name,description:charDraft.description,views:{...charDraft.views}},wb.value.candidates,characters.value))
function prepareCharacterEditor(mode:'new'|'edit'|'clone',character?:VisualCharacter){
 charEditorMode.value=mode;charError.value='';charTouched.value=false
 Object.assign(charDraft,emptyCharacterDraft())
 charDraft.id=mode==='edit'?character?.id??'':''
 charDraft.name=character?(mode==='clone'?`${character.name} 副本`.slice(0,80):character.name):''
 charDraft.description=character?.description??''
 charDraft.views={...(character?.views??{})}
 charBaseline.value=characterDraftKey({id:charDraft.id,name:charDraft.name,description:charDraft.description,views:charDraft.views})
 charEditorOpen.value=true
}
function openNewCharacter(){importOpen.value=false;importError.value='';prepareCharacterEditor('new')}
function openEditCharacter(character:VisualCharacter){prepareCharacterEditor('edit',character)}
function openCloneCharacter(character:VisualCharacter){prepareCharacterEditor('clone',character)}
function closeCharacterEditor(force=false){if(charSaving.value&&!force)return;charEditorOpen.value=false;charError.value='';charTouched.value=false}
function availableForView(view:CharacterView){return availableViewCandidates(wb.value.candidates,charDraft,view)}
function setCharacterView(view:CharacterView,value:string){if(value)charDraft.views[view]=value;else delete charDraft.views[view];charTouched.value=true}
function candidateOptionLabel(candidate:VisualCandidate){return projectAssetMap.value.get(candidate.assetId)?.name||candidate.id}
async function saveCharacter(){
 if(charSaving.value||store.saving)return
 charError.value='';charTouched.value=true
 const isNew=!charDraft.id
 let command
 try{command=buildSaveCharacterCommand({projectId:props.project.id,draft:{id:charDraft.id,name:charDraft.name,description:charDraft.description,views:{...charDraft.views}},candidates:wb.value.candidates,characters:characters.value,newId:uid('character')})}
 catch(error){charError.value=error instanceof Error?error.message:'人物信息无效';return}
 charSaving.value=true
 try{
  const ok=await store.command({type:command.type,payload:command.payload},isNew?'人物已保存':'人物已更新')
  if(ok){
   const savedId=command.payload.id
   charEditorOpen.value=false;charError.value='';charTouched.value=false
   emit('dirty',false)
   if(props.item.kind==='cast'||props.item.refId!==savedId)emit('select',`character:${savedId}`)
  }else charError.value=store.notice||'人物保存失败，请重试'
 }finally{charSaving.value=false}
}

const importOpen=ref(false),importError=ref(''),importingId=ref(''),importSaving=ref(false)
function openImport(){actionError.value='';importError.value='';charEditorOpen.value=false;importOpen.value=true}
function closeImport(force=false){if(importSaving.value&&!force)return;importOpen.value=false;importError.value=''}
async function runProfileImport(profile:CharacterImportProfile,rowAction?:string,stay=false){
 if(importSaving.value||store.saving)return
 if(rowAction==='BLOCKED'||rowAction==='IMPORTED')return
 importError.value=''
 if(!importOpen.value)actionError.value=''
 const fail=(message:string)=>{importError.value=message;if(!importOpen.value)actionError.value=message}
 const validation=validateProfileForImport(profile,store.state.assets)
 if(!validation.ok){fail(validation.reason);return}
 let command
 try{command=buildImportProfileCharacterPayload({projectId:props.project.id,profileId:profile.id,profileRevision:profile.revision})}
 catch(error){fail(error instanceof Error?error.message:'导入参数无效');return}
 importSaving.value=true;importingId.value=profile.id
 try{
  const ok=await store.command({type:command.type,payload:{...command.payload}},'角色档案已导入作品')
  if(ok){
   const targetId=command.payload.profileId,navigate=!stay&&(props.item.kind==='cast'||props.item.refId!==targetId)
   importOpen.value=false;importError.value='';importingId.value='';actionError.value=''
   if(navigate)emit('select',`character:${targetId}`)
  }else fail(store.notice||'导入失败，未写入作品角色库；请查看提示中的服务端原因。')
 }finally{importSaving.value=false;importingId.value=''}
}
function resyncCharacter(character:VisualCharacter){
 if(!character.profileId)return
 const row=importRows.value.find(item=>item.profile.id===character.profileId)
 const profile=row?.profile??profiles.value.find(item=>item.id===character.profileId)
 if(!profile){actionError.value='来源人物档案不存在或已删除，无法重新导入';return}
 void runProfileImport({...profile,id:profile.id,revision:profile.revision},row?.action,true)
}

/* 手动同步剧本角色：仅显式点击才写入，不重置未保存草稿，失败后可重试 */
const scriptSyncing=ref(false),scriptSyncError=ref(''),scriptSyncNotice=ref('')
async function syncScriptCharacters(){
 if(scriptSyncing.value||store.saving)return
 let command
 try{command=buildSyncScriptCharactersCommand(props.project.id)}
 catch(error){scriptSyncError.value=error instanceof Error?error.message:'作品编号无效';scriptSyncNotice.value='';return}
 const projectId=props.project.id,beforeCharacters=characters.value.length,beforeNeeds=wb.value.needs.length
 scriptSyncing.value=true;scriptSyncError.value='';scriptSyncNotice.value=''
 try{
  const ok=await store.command({type:command.type,payload:command.payload},'')
  if(!ok){
   if(props.project.id===projectId)scriptSyncError.value=`${store.noticeKind==='error'&&store.notice?store.notice:'同步剧本角色失败'}；请检查后重试。`
   return
  }
  if(props.project.id!==projectId)return
  const addedCharacters=Math.max(0,characters.value.length-beforeCharacters)
  const addedNeeds=Math.max(0,wb.value.needs.length-beforeNeeds)
  scriptSyncNotice.value=`同步完成：新增 ${addedCharacters} 位角色、${addedNeeds} 条人物选型需求。`
 }catch(error){
  if(props.project.id===projectId)scriptSyncError.value=`${error instanceof Error&&error.message?error.message:'同步剧本角色失败'}；请检查后重试。`
 }finally{scriptSyncing.value=false}
}

/* 候选浏览与对比 */
const filterBatchId=ref(''),filterSource=ref<CandidateSourceKey|'ALL'>('ALL'),filterStatus=ref<CandidateStatusFilter>('ALL')
const compareIds=ref<string[]>([]),compareOpen=ref(false),compareNotice=ref(''),actionError=ref('')
const browserMode=computed<'none'|'need'|'batch'>(()=>{
 if(props.item.kind==='need'&&currentNeed.value)return 'need'
 if(props.item.kind==='batch'&&currentBatch.value)return 'batch'
 return 'none'
})
const browserNeed=computed<VisualNeed|undefined>(()=>{
 if(browserMode.value==='need')return currentNeed.value
 if(browserMode.value==='batch'&&currentBatch.value)return needMap.value.get(currentBatch.value.needId)
 return undefined
})
const browserBatches=computed(()=>browserMode.value==='need'&&currentNeed.value?batchesForNeed(wb.value,currentNeed.value.id):browserMode.value==='batch'&&currentBatch.value?[currentBatch.value]:[])
const browserBase=computed<VisualCandidate[]>(()=>{
 if(browserMode.value==='batch'&&currentBatch.value)return queryCandidates(wb.value,{batchId:currentBatch.value.id})
 if(browserMode.value==='need'&&currentNeed.value)return queryCandidates(wb.value,{needId:currentNeed.value.id,includeProfileImport:true})
 return []
})
const browserCandidates=computed<VisualCandidate[]>(()=>{
 if(browserMode.value==='none')return []
 return queryCandidates(wb.value,{
  ...(browserMode.value==='need'&&currentNeed.value?{needId:currentNeed.value.id}:{}),
  ...(browserMode.value==='batch'&&currentBatch.value?{batchId:currentBatch.value.id}:browserMode.value==='need'&&filterBatchId.value?{batchId:filterBatchId.value}:{}),
  source:filterSource.value,status:filterStatus.value,
 })
})
const browserSourceOptions=computed(()=>{
 const seen=new Map<CandidateSourceKey,string>()
 for(const candidate of browserBase.value){const source=batchSource(batchMap.value.get(candidate.batchId));if(!seen.has(source.key))seen.set(source.key,source.label)}
 return sourceOrder.filter(key=>seen.has(key)).map(key=>({key,label:seen.get(key)!}))
})
const hasActiveFilter=computed(()=>filterBatchId.value!==''||filterSource.value!=='ALL'||filterStatus.value!=='ALL')
function resetFilters(){filterBatchId.value='';filterSource.value='ALL';filterStatus.value='ALL'}
const browserPlacements=computed(()=>browserNeed.value?activePlacementsForNeed(wb.value,browserNeed.value.id):[])
const browserHistory=computed(()=>browserNeed.value?wb.value.placements.filter(placement=>placement.needId===browserNeed.value!.id).slice().reverse():[])
function isLegacyStaticTimeline(placement:VisualPlacement){return candidateMap.value.get(placement.candidateId)?.mediaKind==='IMAGE'&&placement.purpose==='TIMELINE'}
const siblings=computed<VisualCandidate[]>(()=>props.item.kind==='candidate'&&currentCandidate.value?queryCandidates(wb.value,{batchId:currentCandidate.value.batchId,excludeCandidateId:currentCandidate.value.id}):[])
const compareAvailableIds=computed(()=>props.item.kind==='candidate'&&currentCandidate.value?[currentCandidate.value.id,...siblings.value.map(candidate=>candidate.id)]:browserBase.value.map(candidate=>candidate.id))
const showCompareTray=computed(()=>browserMode.value!=='none'||(props.item.kind==='candidate'&&!!currentCandidate.value&&siblings.value.length>0))
const compareSelected=computed(()=>compareIds.value.map(id=>candidateMap.value.get(id)).filter((candidate):candidate is VisualCandidate=>!!candidate))
function toggleCompare(id:string){
 const result=toggleCompareIds(compareIds.value,id,compareAvailableIds.value)
 compareIds.value=result.ids;compareNotice.value=result.error
}
function toggleSiblingCompare(siblingId:string){
 const anchor=currentCandidate.value
 if(!anchor)return
 if(!compareIds.value.length){compareIds.value=[anchor.id,siblingId];compareNotice.value='';return}
 toggleCompare(siblingId)
}
function clearCompare(){compareIds.value=[];compareNotice.value='';compareOpen.value=false}
function openCompare(){if(compareSelected.value.length>=2)compareOpen.value=true}
function openCandidateCard(id:string){compareOpen.value=false;emit('select',`candidate:${id}`)}
function lightboxCandidate(candidate:VisualCandidate){openLightbox(candidate.mediaKind,urls.value[candidate.id]??'',candidateName(candidate))}

/* 保留与采用 */
const adoptTarget=ref<VisualCandidate|null>(null),adoptNeed=computed(()=>adoptTarget.value?needMap.value.get(adoptTarget.value.needId):undefined)
const adoptReplaceId=ref(''),adoptError=ref(''),adoptSaving=ref(false),adoptKey=ref(0)
const adoptKnownDurationMs=computed(()=>{const candidate=adoptTarget.value;if(!candidate)return undefined;return typeof candidate.durationMs==='number'&&candidate.durationMs>0?candidate.durationMs:mediaDurations.value[candidate.id]})
const adoptSrc=computed(()=>adoptTarget.value?urls.value[adoptTarget.value.id]??'':'')
function requestAdopt(candidate:VisualCandidate,replace?:VisualPlacement){
 actionError.value=''
 if(!needMap.value.has(candidate.needId)){actionError.value='候选所属画面需求不存在，无法采用';return}
 if(!isPreviewable(candidate)||!resolveCandidatePreview(candidate,projectAssetMap.value,props.project.id)){actionError.value='未找到本作品一致的有效原件，原件不可预览，不能采用。';return}
 if(candidate.mediaKind==='IMAGE'&&replace&&replace.purpose!=='REFERENCE')replace=undefined
 adoptTarget.value=candidate;adoptReplaceId.value=replace?.id??'';adoptError.value='';adoptKey.value+=1
}
function requestAdoptById(candidateId:string,replace?:VisualPlacement){const candidate=candidateMap.value.get(candidateId);if(!candidate){actionError.value='候选不存在或已移除，无法采用';return}requestAdopt(candidate,replace)}
function closeAdopt(){if(adoptSaving.value)return;adoptTarget.value=null;adoptError.value='';adoptReplaceId.value=''}
async function confirmAdopt(form:AdoptFormValues){
 const target=adoptTarget.value
 if(!target||adoptSaving.value)return
 if(!isPreviewable(target)||!resolveCandidatePreview(target,projectAssetMap.value,props.project.id)){adoptError.value='候选原件不可预览或校验未通过，不能采用。';return}
 let payload
 try{payload=buildAdoptPayload({projectId:props.project.id,placementId:uid('placement'),candidate:target,need:adoptNeed.value,placements:activePlacements(wb.value),form})}
 catch(error){adoptError.value=error instanceof Error?error.message:'采用信息无效';return}
 adoptError.value='';adoptSaving.value=true
 try{
  const ok=await store.command({type:'ADOPT_VISUAL_CANDIDATE',payload},'采用决定已记录；制作步骤需单独验收')
  if(ok){adoptTarget.value=null;adoptReplaceId.value=''}else adoptError.value=store.notice||'采用保存失败，请重试'
 }finally{adoptSaving.value=false}
}
async function toggleKeep(candidate:VisualCandidate){
 if(store.saving)return
 if(used(candidate)>0){actionError.value='该候选已用于采用，请先在画面抽卡页撤销或替换采用后再变更保留状态';return}
 if(candidate.status==='REJECTED'){actionError.value='已淘汰候选需先在画面抽卡页恢复后才能保留';return}
 actionError.value=''
 const keep=candidate.status!=='KEPT'
 const ok=await store.command({type:'SET_VISUAL_CANDIDATE_STATUS',payload:{projectId:props.project.id,candidateId:candidate.id,status:keep?'KEPT':'PENDING'}},keep?'已保留候选':'已取消保留')
 if(!ok)actionError.value=store.notice||'候选状态保存失败，请重试'
}

/* 画面需求创建：分镜建议仅读取当前作品 N24 草稿/产物，不额外请求接口或改写节点 */
const storyboard=computed<StoryboardShot[]>(()=>{
 const node=props.project.nodes.N24
 const raw=(node?.output?.trim()||node?.draft?.trim()||'')
 if(!raw)return []
 const parsed=parseStoryboard(raw)
 return parsed.document?parsed.document.shots.filter(shot=>!!shot&&typeof shot.id==='string'&&!!shot.id.trim()):[]
})
interface NeedDraftValues{title:string;description:string;productionNodeId:'N27'|'N29';shotId:string;motionIntent:'ACTION'|'STILL';hasRange:boolean;start:number|string;end:number|string}
const needFormOpen=ref(false),needError=ref(''),needSaving=ref(false),needBaseline=ref('')
const needDraft=reactive<NeedDraftValues>({title:'',description:'',productionNodeId:'N27',shotId:'',motionIntent:'ACTION',hasRange:false,start:0,end:3})
function needDraftKey(){return JSON.stringify({title:needDraft.title,description:needDraft.description,productionNodeId:needDraft.productionNodeId,shotId:needDraft.shotId,motionIntent:needDraft.motionIntent,hasRange:needDraft.hasRange,start:needDraft.start,end:needDraft.end})}
const needDirty=computed(()=>needFormOpen.value&&needDraftKey()!==needBaseline.value)
function openNeedForm(){
 needError.value=''
 Object.assign(needDraft,{title:'',description:'',productionNodeId:'N27',shotId:'',motionIntent:'ACTION',hasRange:false,start:0,end:3})
 needBaseline.value=needDraftKey()
 needFormOpen.value=true
}
function closeNeedForm(force=false){if(needSaving.value&&!force)return;needFormOpen.value=false;needError.value=''}
async function saveNeed(){
 if(needSaving.value||store.saving)return
 needError.value=''
 let startMs:number|null=0,endMs:number|null=0
 if(needDraft.hasRange){
  startMs=msFromSeconds(needDraft.start);endMs=msFromSeconds(needDraft.end)
  if(startMs===null){needError.value='目标起点须为有效的非负秒数';return}
  if(endMs===null){needError.value='目标终点须为有效的非负秒数';return}
 }
 let command
 try{command=buildCreateNeedCommand({projectId:props.project.id,id:uid('need'),title:needDraft.title,description:needDraft.description,productionNodeId:needDraft.productionNodeId,shotId:needDraft.shotId,motionIntent:needDraft.motionIntent,hasRange:needDraft.hasRange,desiredStartMs:startMs,desiredEndMs:endMs})}
 catch(error){needError.value=error instanceof Error?error.message:'画面需求信息无效';return}
 needSaving.value=true
 try{
  const ok=await store.command({type:command.type,payload:command.payload},'画面需求已保存')
  if(ok){const id=command.payload.id;needFormOpen.value=false;needError.value='';emit('dirty',false);emit('select',`need:${id}`)}else needError.value=store.notice||'画面需求保存失败，请重试'
 }finally{needSaving.value=false}
}

/* 抽卡总览与需求信息 */
const needsNewest=computed(()=>userNeedsNewestFirst(wb.value))
const needStatsMap=computed(()=>{const map:Record<string,{batches:number;candidates:number;used:number}>={};for(const need of needsNewest.value)map[need.id]=needStats(wb.value,need.id);return map})
const allActive=computed(()=>activePlacements(wb.value))
const keptCount=computed(()=>wb.value.candidates.filter(candidate=>candidate.status==='KEPT').length)
const recentCandidates=computed(()=>queryCandidates(wb.value,{status:'ALL'}).filter(candidate=>candidate.status!=='REJECTED').slice(0,4))
const latestNeedId=computed(()=>needsNewest.value[0]?.id)
const currentNeedActive=computed(()=>currentNeed.value?activePlacementsForNeed(wb.value,currentNeed.value.id):[])
const currentNeedGaps=computed(()=>currentNeed.value?coverageGapsForNeed(wb.value,currentNeed.value):[])
const currentNeedGapText=computed(()=>currentNeedGaps.value.map(gap=>`${formatSeconds(gap.startMs)}–${formatSeconds(gap.endMs)} 秒`).join('，'))
const candidateNeed=computed(()=>currentCandidate.value?needMap.value.get(currentCandidate.value.needId):undefined)
const candidateBatch=computed(()=>currentCandidate.value?batchMap.value.get(currentCandidate.value.batchId):undefined)

function openNeedFromBrowser(){openNeedForm()}
function openNeedFromCandidate(){openNeedForm()}
function openNeedFromLottery(){openNeedForm()}
function openCharacterLibrary(){emit('select','cast')}
function selectCharacter(id:string){emit('select',`character:${id}`)}
function selectNeed(id:string){emit('select',`need:${id}`)}
function selectBatch(id:string){emit('select',`batch:${id}`)}
function selectLottery(){emit('select','lottery')}
function goCandidates(needId?:string){if(dirty.value)return;void router.push(candidatesLink(props.project.id,needId))}

const dirty=computed(()=>charDirty.value||needDirty.value)
watch(dirty,value=>emit('dirty',value),{immediate:true})
const contextKey=computed(()=>JSON.stringify([props.project.id,props.item.id]))
watch(contextKey,()=>{
 closeCharacterEditor(true);closeNeedForm(true);closeImport(true);lightbox.value=null;characterCompareId.value=''
 compareOpen.value=false;compareIds.value=[];compareNotice.value='';actionError.value='';adoptTarget.value=null;adoptError.value='';adoptReplaceId.value=''
 filterBatchId.value='';filterSource.value='ALL';filterStatus.value='ALL'
 scriptSyncError.value='';scriptSyncNotice.value=''
})
onBeforeUnmount(()=>emit('dirty',false))
</script>

<template>
 <section class="visual-inspector" :data-inspector-kind="props.item.kind" :data-inspector-ref="props.item.refId">
  <!-- 人物库 -->
  <template v-if="kind==='cast'">
   <header class="vi-toolbar">
    <div class="vi-counts">
     <span><UsersRound :size="14"/>人物 <b>{{characters.length}}</b></span>
     <span><Star :size="14"/>可导入档案 <b>{{importableCount}}</b></span>
     <span v-if="pendingCharacterCount"><ImageOff :size="14"/>待选型 <b>{{pendingCharacterCount}}</b></span>
    </div>
    <div class="vi-toolbar-actions">
     <button type="button" class="vi-btn small primary-ghost" :disabled="store.saving||scriptSyncing" :aria-busy="scriptSyncing" @click="syncScriptCharacters"><LoaderCircle v-if="scriptSyncing" class="vi-spin" :size="13" aria-hidden="true"/><RefreshCw v-else :size="13" aria-hidden="true"/><span>同步剧本角色</span></button>
     <button type="button" class="vi-btn small" :disabled="store.saving" @click="openImport"><UserPlus :size="14"/>从个人库导入</button>
     <button type="button" class="vi-btn small primary" @click="openNewCharacter"><Plus :size="14"/>新建人物</button>
    </div>
   </header>
   <p class="vi-hint vi-sync-hint">从已保存的稿件同步：优先读取 N22 剧本、N23 口语稿与 N24 分镜的草稿，草稿为空时回退正式产物；为缺失角色建档，并新增人物选型的画面需求。只补齐角色与选型需求，无生成，不自动授权、选角或配音，已有角色资料与历史保留；只读取已保存稿件，未保存的编辑内容不参与同步。</p>
   <p v-if="scriptSyncing" class="vi-alert info" role="status">正在同步剧本角色，请稍候…</p>
   <p v-else-if="scriptSyncNotice" class="vi-alert info" role="status">{{scriptSyncNotice}}</p>
   <p v-if="scriptSyncError" class="vi-alert error" role="alert">{{scriptSyncError}}</p>
   <p v-if="actionError" class="vi-alert error" role="alert">{{actionError}}</p>
   <div v-if="!characters.length" class="vi-empty">
    <b>还没有人物档案</b>
    <p>可点击上方「同步剧本角色」从已保存稿件补齐角色与人物选型需求，或使用「新建人物」「从个人库导入」手工建档；同步只建档，不生成图片或配音。</p>
   </div>
   <ul v-else class="vi-character-list">
    <li v-for="character in characters" :key="character.id">
     <article class="vi-character-card" :data-character-id="character.id">
      <div class="vi-character-card-head">
       <button type="button" class="vi-title-btn" @click="selectCharacter(character.id)">{{character.name}}<ChevronRight :size="15"/></button>
       <span class="vi-badge" :class="character.profileId?'tone-violet':'tone-neutral'">{{character.profileId?'个人档案导入':'手工建档'}}</span>
       <span v-if="roleFor(character)" class="vi-badge tone-mint">剧本角色</span>
       <span v-if="isCharacterPendingCasting(character)" class="vi-badge tone-warn">待选型</span>
      </div>
      <p class="vi-meta">版本 {{character.revision}} · {{assignedSlotsFor(character).length}} / 5 视图<template v-if="character.profileId"> · 档案 v{{character.profileRevision??'?'}}</template></p>
      <p v-if="roleFor(character)" class="vi-meta">{{roleSummary(character)}}</p>
      <p v-if="character.description" class="vi-desc">{{character.description}}</p>
      <p v-if="characterStatuses[character.id]?.stale" class="vi-alert warn" role="status">{{characterStatuses[character.id].reason}}</p>
      <div v-if="assignedSlotsFor(character).length" class="vi-view-strip">
       <div v-for="slot in assignedSlotsFor(character)" :key="slot.view" class="vi-view-thumb" :title="`${slot.label} · ${slot.assetName}`">
        <VisualMedia v-if="slot.candidate" :src="urls[slot.candidateId!]??''" kind="IMAGE" :label="`${character.name} ${slot.label}视图`" fit="cover" @error="markPreviewFailed(slot.candidateId)"/>
        <div v-else class="vi-view-none"><ImageOff :size="14"/></div>
        <span class="vi-thumb-label">{{slot.label}}</span>
       </div>
      </div>
      <p v-else-if="isCharacterPendingCasting(character)" class="vi-hint">待选型：尚未补图，打开人物后可用「编辑人物」补全视图，或从个人库导入。</p>
      <p v-else class="vi-hint">尚未分配视图图片。</p>
      <div class="vi-btn-row">
       <button type="button" class="vi-btn small" @click="selectCharacter(character.id)">打开人物</button>
       <button type="button" class="vi-btn small" :disabled="!assignedSlotsFor(character).length" @click="openCharacterCompare(character)"><PanelsTopLeft :size="13"/>多视角对比</button>
      </div>
     </article>
    </li>
   </ul>
  </template>

  <!-- 人物详情 -->
  <template v-else-if="kind==='character'">
   <template v-if="currentCharacter">
    <header class="vi-toolbar">
     <button type="button" class="vi-btn small ghost" @click="openCharacterLibrary"><ArrowLeft :size="14"/>人物库</button>
     <div class="vi-toolbar-actions">
      <button type="button" class="vi-btn small" :disabled="store.saving" @click="openImport"><UserPlus :size="13"/>从个人库导入</button>
      <button v-if="!currentCharacter.profileId" type="button" class="vi-btn small" :disabled="store.saving" @click="openEditCharacter(currentCharacter)"><Pencil :size="13"/>编辑人物</button>
      <button type="button" class="vi-btn small" :disabled="store.saving" @click="openCloneCharacter(currentCharacter)"><Copy :size="13"/>复制为新人物</button>
      <button type="button" class="vi-btn small" :disabled="!assignedSlotsFor(currentCharacter).length" @click="openCharacterCompare(currentCharacter)"><PanelsTopLeft :size="13"/>多视角对比</button>
     </div>
    </header>
    <div class="vi-section-head">
     <h3>{{currentCharacter.name}}</h3>
     <span class="vi-badge" :class="characterStatuses[currentCharacter.id]?.stale?'tone-warn':currentCharacter.profileId?'tone-violet':'tone-neutral'">{{currentCharacter.profileId?'个人档案导入':'手工建档'}}</span>
     <span v-if="currentScriptRole" class="vi-badge tone-mint">剧本角色</span>
     <span v-if="currentPending" class="vi-badge tone-warn">待选型</span>
     <span class="vi-badge tone-neutral">版本 {{currentCharacter.revision}}</span>
    </div>
    <p v-if="currentCharacter.description" class="vi-desc">{{currentCharacter.description}}</p>
    <p class="vi-meta">更新于 {{formatDateTime(currentCharacter.updatedAt)}}</p>
    <div class="vi-origin-box vi-character-origin" data-character-origin>
     <div class="vi-origin-line">
      <ScrollText :size="15"/><span>来源：{{currentSourceLabel}}</span>
     </div>
     <template v-if="currentScriptRole">
      <dl class="vi-facts">
       <div><dt>初始剧本名</dt><dd>{{currentScriptRole.name}}</dd></div>
       <div><dt>台词数</dt><dd>{{currentScriptRole.lineCount}} 句</dd></div>
       <div><dt>来源稿件</dt><dd>已保存稿件（草稿优先，空回退产物）</dd></div>
       <div><dt>选型需求</dt><dd class="vi-role-need-cell"><button v-if="currentScriptRole.needId" type="button" class="vi-btn small primary-ghost vi-role-need-btn" @click="openRoleNeed">查看选型需求</button><span v-else>未关联选型需求</span><span v-if="currentScriptRole.needId" class="vi-role-need-title">{{currentRoleNeed?currentRoleNeed.title:'需求卡片不存在'}}</span></dd></div>
      </dl>
      <div class="vi-role-shots">
       <span class="vi-role-shots-label">关联镜号</span>
       <div v-if="currentScriptRole.shotIds.length" class="vi-shot-links">
        <button v-for="shotId in currentScriptRole.shotIds" :key="shotId" type="button" class="vi-shot-chip" :title="`查看分镜卡片 ${shotId}`" @click="openShot(shotId)">{{shotId}}</button>
       </div>
       <span v-else class="vi-hint">未关联镜号</span>
      </div>
      <p v-if="currentPending" class="vi-alert warn" role="status">待选型：该角色由剧本同步建立，尚未补图。请使用「编辑人物」选择本作品图片候选补全视图，或从个人库导入；不会自动生成图片。</p>
      <p class="vi-hint">初始剧本名用于改名后继续复用与配音同名匹配；当前人物名称可继续编辑，不会改写剧本来源。</p>
     </template>
     <p v-else-if="currentPending" class="vi-alert warn" role="status">待选型：尚未补图。请使用「编辑人物」补全视图，或从个人库导入；不会自动生成图片。</p>
    </div>
    <div v-if="currentCharacter.profileId" class="vi-origin-box">
     <div class="vi-origin-line">
      <ShieldCheck v-if="!characterStatuses[currentCharacter.id]?.stale" :size="15"/><ShieldAlert v-else :size="15"/>
      <span>个人档案 {{characterStatuses[currentCharacter.id]?.profile?.name??currentCharacter.profileId}} · v{{currentCharacter.profileRevision??'?'}}</span>
     </div>
     <p v-if="!characterStatuses[currentCharacter.id]?.stale" class="vi-ok"><ShieldCheck :size="13"/>来源授权有效</p>
     <template v-else>
      <p class="vi-alert warn" role="status">{{characterStatuses[currentCharacter.id]?.reason}}</p>
      <div v-if="profileRowFor(currentCharacter)?.action==='UPDATE'" class="vi-btn-row">
       <button type="button" class="vi-btn small" :disabled="importSaving||store.saving" @click="resyncCharacter(currentCharacter)">{{importingId===currentCharacter.profileId?'导入中…':profileRowFor(currentCharacter)!.label}}</button>
      </div>
     </template>
    </div>
    <div class="vi-origin-box vi-voice-match" data-voice-match :data-voice-matched="currentVoiceCastEntry?'true':'false'">
     <div class="vi-origin-line">
      <AudioLines :size="15"/><span>配音匹配状态</span>
      <span class="vi-badge" :class="currentVoiceCastEntry?'tone-mint':'tone-neutral'">{{currentVoiceCastEntry?'已匹配':'未匹配'}}</span>
     </div>
     <template v-if="currentVoiceCastEntry">
      <p class="vi-desc">已匹配 {{currentVoiceCastSummary}}</p>
      <p v-if="currentVoiceCastEntry.profileId" class="vi-hint">该选角绑定人物档案 {{currentVoiceCastEntry.profileId}} · v{{currentVoiceCastEntry.profileRevision??'?'}}。</p>
     </template>
     <p v-else class="vi-meta">当前作品 voiceCast 中还没有与「{{currentVoiceMatchName}}」同名的说话人。</p>
     <p class="vi-hint">按{{currentScriptRole?'初始剧本名':'角色名称'}}「{{currentVoiceMatchName}}」只读核对现有选角；不会自动应用、改写或生成配音。</p>
     <div class="vi-btn-row">
      <RouterLink class="vi-btn small primary-ghost vi-voice-entry" :to="voiceLink" data-voice-workbench-link><AudioLines :size="13" aria-hidden="true"/><span>配音工作台</span></RouterLink>
     </div>
    </div>
    <p v-if="actionError" class="vi-alert error" role="alert">{{actionError}}</p>
    <div class="vi-section-label"><span>人物视图</span><span>{{assignedSlotsFor(currentCharacter).length}} / 5 已分配</span></div>
    <div class="vi-view-grid">
     <figure v-for="slot in slotsFor(currentCharacter)" :key="slot.view" class="vi-view-card">
      <div class="vi-view-media">
       <VisualMedia v-if="slot.candidate" :src="urls[slot.candidateId!]??''" kind="IMAGE" :label="`${currentCharacter.name} ${slot.label}视图`" fit="cover" @error="markPreviewFailed(slot.candidateId)"/>
       <div v-else class="vi-view-none"><ImageOff :size="16"/><span>{{slot.candidateId?'候选不存在':'未分配'}}</span></div>
       <button v-if="slot.candidate && urls[slot.candidateId!] && isPreviewableById(slot.candidateId)" type="button" class="vi-zoom-btn" :aria-label="`查看大图：${slot.label}视图`" @click="openSlotLightbox(currentCharacter.name,slot.label,slot.candidateId)"><Maximize2 :size="14"/></button>
      </div>
      <figcaption><b>{{slot.label}}</b><span>{{slot.candidateId?slot.assetName:'尚未分配'}}</span></figcaption>
      <p v-if="slot.candidate && !slot.available" class="vi-inline-warn">候选已淘汰或不可用，请重新编辑或重新导入</p>
     </figure>
    </div>
    <p class="vi-hint">视图只能来自本作品未淘汰的图片候选；不同视图不可复用同一张图片，已冻结的参考快照不会被改写。</p>
   </template>
   <div v-else class="vi-empty">
    <b>人物不存在或已移除</b>
    <p>该人物可能已不在当前作品人物库中。</p>
    <button type="button" class="vi-btn small primary" @click="openCharacterLibrary">返回人物库</button>
   </div>
  </template>

  <!-- 画面抽卡总览 -->
  <template v-else-if="kind==='lottery'">
   <header class="vi-toolbar">
    <div class="vi-counts">
     <span><Images :size="14"/>画面需求 <b>{{needsNewest.length}}</b></span>
     <span><Check :size="14"/>已采用 <b>{{allActive.length}}</b></span>
     <span><Star :size="14"/>已保留候选 <b>{{keptCount}}</b></span>
    </div>
   </header>
   <div class="vi-action-row">
    <button type="button" class="vi-btn primary" @click="openNeedFromLottery"><Plus :size="14"/>新建画面需求</button>
    <button type="button" class="vi-btn" @click="goCandidates(latestNeedId)"><ExternalLink :size="14"/>前往抽卡</button>
   </div>
   <p class="vi-hint">在这里整理画面需求、并排对比真实候选并记录参考或成片片段采用；生成与复杂批次参数在画面抽卡页完成。</p>
   <p v-if="actionError" class="vi-alert error" role="alert">{{actionError}}</p>
   <div class="vi-section-label"><span>画面需求</span><span>{{needsNewest.length}} 个</span></div>
   <ul v-if="needsNewest.length" class="vi-need-list">
    <li v-for="need in needsNewest" :key="need.id">
     <article class="vi-need-row" :data-need-id="need.id">
      <button type="button" class="vi-need-open" @click="selectNeed(need.id)">
       <span class="vi-need-title"><b>{{need.title}}</b><ChevronRight :size="15"/></span>
       <span class="vi-need-meta">{{productionNodeNames[need.productionNodeId??'']??'待归类'}} · {{need.shotId?`分镜 ${need.shotId}`:'未关联分镜'}} · {{need.desiredStartMs!==undefined?`${formatSeconds(need.desiredStartMs)}–${formatSeconds(need.desiredEndMs)} 秒`:'位置待定'}}</span>
       <span class="vi-need-stats"><span>{{needStatsMap[need.id]?.batches??0}} 批</span><span>{{needStatsMap[need.id]?.candidates??0}} 候选</span><span>{{needStatsMap[need.id]?.used??0}} 处采用</span></span>
      </button>
      <button type="button" class="vi-icon-btn" :aria-label="`在抽卡页查看：${need.title}`" title="在抽卡页查看" @click="goCandidates(need.id)"><ExternalLink :size="15"/></button>
     </article>
    </li>
   </ul>
   <div v-else class="vi-empty">
    <b>还没有画面需求</b>
    <p>使用上方「新建画面需求」创建第一个需求，再按批次或来源收集、对比真实候选。</p>
   </div>
   <template v-if="recentCandidates.length">
    <div class="vi-section-label"><span>最近候选</span><span>{{recentCandidates.length}} 条</span></div>
    <div class="vi-recent-grid">
     <button v-for="candidate in recentCandidates" :key="candidate.id" type="button" class="vi-recent-card" :aria-label="`打开候选：${candidateName(candidate)}`" @click="emit('select',`candidate:${candidate.id}`)">
      <span class="vi-recent-media"><VisualMedia :src="urls[candidate.id]??''" :kind="candidate.mediaKind" :label="candidateName(candidate)" fit="cover" :controls="false" @error="markPreviewFailed(candidate.id)"/><span class="vi-media-kind"><Film v-if="candidate.mediaKind==='VIDEO'" :size="10"/><ImageIcon v-else :size="10"/>{{candidate.mediaKind==='VIDEO'?'视频':'图片'}}</span></span>
      <span class="vi-recent-name">{{candidateName(candidate)}}</span>
      <span class="vi-recent-meta">{{batchSource(batchOf(candidate)).label}} · {{candidateState(wb,candidate).label}}</span>
     </button>
    </div>
   </template>
   <div class="vi-section-label"><span>人物选型</span><span>{{characters.length}} 人</span></div>
   <div class="vi-action-row"><button type="button" class="vi-btn small" @click="openCharacterLibrary"><UsersRound :size="14"/>打开人物库</button></div>
  </template>

  <!-- 画面需求详情 -->
  <template v-else-if="kind==='need'">
   <template v-if="currentNeed">
    <header class="vi-toolbar">
     <button type="button" class="vi-btn small ghost" @click="selectLottery"><ArrowLeft :size="14"/>抽卡总览</button>
     <div class="vi-toolbar-actions">
      <button type="button" class="vi-btn small" @click="openNeedFromBrowser"><Plus :size="14"/>新建画面需求</button>
      <button type="button" class="vi-btn small primary-ghost" @click="goCandidates(currentNeed.id)"><ExternalLink :size="14"/>前往抽卡</button>
     </div>
    </header>
    <div class="vi-section-head">
     <h3>{{currentNeed.title}}</h3>
     <span class="vi-badge tone-neutral">{{productionNodeNames[currentNeed.productionNodeId??'']??'待归类（旧需求）'}}</span>
     <span class="vi-badge tone-neutral">{{currentNeed.motionIntent==='STILL'?'有意静止':'动态镜头'}}</span>
    </div>
    <p v-if="currentNeed.description" class="vi-desc">{{currentNeed.description}}</p>
    <dl class="vi-facts">
     <div><dt>制作任务</dt><dd>{{productionNodeNames[currentNeed.productionNodeId??'']??'待归类（旧需求）'}}</dd></div>
     <div><dt>关联分镜</dt><dd>{{currentNeed.shotId||'未关联'}}</dd></div>
     <div><dt>目标区间</dt><dd>{{currentNeed.desiredStartMs!==undefined?`${formatSeconds(currentNeed.desiredStartMs)}–${formatSeconds(currentNeed.desiredEndMs)} 秒`:'位置待定 / 参考画面'}}</dd></div>
     <div><dt>已采用</dt><dd>{{currentNeedActive.length}} 处</dd></div>
    </dl>
    <p v-if="isProfileImportNeed(currentNeed)" class="vi-alert info" role="note">此需求由人物档案导入自动建立，用来存放已授权的人物视图候选，不是生成任务。</p>
    <p v-if="currentNeedGaps.length" class="vi-alert warn" role="status">已选动态片段未覆盖：{{currentNeedGapText}}。可补抽动态镜头，或缩短目标时间。</p>
   </template>
   <div v-else class="vi-empty">
    <b>画面需求不存在或已移除</b>
    <p>可返回抽卡总览查看当前作品的其他需求。</p>
    <button type="button" class="vi-btn small primary" @click="selectLottery">返回抽卡总览</button>
   </div>
  </template>

  <!-- 候选批次详情 -->
  <template v-else-if="kind==='batch'">
   <template v-if="currentBatch">
    <header class="vi-toolbar">
     <button type="button" class="vi-btn small ghost" @click="selectLottery"><ArrowLeft :size="14"/>抽卡总览</button>
     <div class="vi-toolbar-actions">
      <button type="button" class="vi-btn small" @click="openNeedFromBrowser"><Plus :size="14"/>新建画面需求</button>
      <button type="button" class="vi-btn small primary-ghost" @click="goCandidates(currentBatch.needId)"><ExternalLink :size="14"/>前往抽卡</button>
     </div>
    </header>
    <div class="vi-section-head">
     <h3>{{batchSummary(currentBatch)}}</h3>
     <span class="vi-badge" :class="batchSource(currentBatch).key==='profile'?'tone-violet':'tone-neutral'">{{batchSource(currentBatch).label}}</span>
    </div>
    <p class="vi-meta">模型 {{currentBatch.modelSnapshot?.name||'未记录'}} · 登记上限 ¥{{formatMoney(currentBatch.budgetCents)}} · {{formatDateTime(currentBatch.createdAt)}}</p>
    <p class="vi-meta">所属需求：<button type="button" class="vi-link" @click="selectNeed(currentBatch.needId)">{{needName(currentBatch.needId)}}</button><template v-if="currentBatch.sourceBatchId"> · 沿用批次 {{currentBatch.sourceBatchId}}</template></p>
    <p v-if="isProfileImportBatch(currentBatch)" class="vi-alert info" role="note">此批次由人物档案导入自动建立，仅存放已授权人物视图图片，不是生成任务。</p>
    <details v-if="currentBatch.prompt" class="vi-details"><summary>批次提示词</summary><p>{{currentBatch.prompt}}</p></details>
   </template>
   <div v-else class="vi-empty">
    <b>批次不存在或已移除</b>
    <p>可返回抽卡总览查看当前作品的其他批次。</p>
    <button type="button" class="vi-btn small primary" @click="selectLottery">返回抽卡总览</button>
   </div>
  </template>

  <!-- 候选详情 -->
  <template v-else-if="kind==='candidate'">
   <template v-if="currentCandidate">
    <header class="vi-toolbar">
     <button type="button" class="vi-btn small ghost" :disabled="!candidateNeed" @click="candidateNeed && selectNeed(candidateNeed.id)"><ArrowLeft :size="14"/>所属需求</button>
     <div class="vi-toolbar-actions">
      <button type="button" class="vi-btn small" @click="openNeedFromCandidate"><Plus :size="14"/>新建画面需求</button>
      <button type="button" class="vi-btn small primary-ghost" @click="goCandidates(currentCandidate.needId)"><ExternalLink :size="14"/>前往抽卡</button>
     </div>
    </header>
    <div class="vi-detail-stage">
     <VisualMedia :src="urls[currentCandidate.id]??''" :kind="currentCandidate.mediaKind" :label="candidateName(currentCandidate)" fit="contain" @metadata="ms=>onMetadata(currentCandidate!.id,ms)" @error="markPreviewFailed(currentCandidate.id)"/>
     <button v-if="urls[currentCandidate.id] && isPreviewable(currentCandidate)" type="button" class="vi-zoom-float" @click="lightboxCandidate(currentCandidate)"><Maximize2 :size="14"/>{{currentCandidate.mediaKind==='VIDEO'?'放大播放':'查看大图'}}</button>
     <span class="vi-media-kind"><Film v-if="currentCandidate.mediaKind==='VIDEO'" :size="11"/><ImageIcon v-else :size="11"/>{{currentCandidate.mediaKind==='VIDEO'?'动态视频':'静态图片'}}</span>
    </div>
    <div class="vi-section-head">
     <h3>{{candidateName(currentCandidate)}}</h3>
     <span class="vi-badge" :class="`tone-${candidateState(wb,currentCandidate).tone}`">{{candidateState(wb,currentCandidate).label}}</span>
    </div>
    <p v-if="currentCandidate.mediaKind==='VIDEO'" class="vi-hint">可直接播放核对动态片段；采用只记录片段方案，不渲染成片，也不会自动完成制作节点。</p>
    <p v-else class="vi-hint">静态图片只能作为参考素材采用，不能当作成片片段。</p>
    <p v-if="!isPreviewable(currentCandidate)" class="vi-alert warn" role="status">未找到本作品一致的有效原件或原件加载失败，原件不可预览；为避免盲选，不能采用。</p>
    <dl class="vi-facts">
     <div><dt>来源</dt><dd>{{batchSource(candidateBatch).label}}</dd></div>
     <div><dt>生成批次</dt><dd><button v-if="candidateBatch" type="button" class="vi-link" @click="candidateBatch && selectBatch(candidateBatch.id)">{{batchSummary(candidateBatch)}}</button><span v-else>批次不存在</span></dd></div>
     <div><dt>所属需求</dt><dd><button v-if="candidateNeed" type="button" class="vi-link" @click="candidateNeed && selectNeed(candidateNeed.id)">{{candidateNeed.title}}</button><span v-else>需求不存在</span></dd></div>
     <div><dt>seed</dt><dd>{{currentCandidate.seed||'未记录'}}</dd></div>
     <div><dt>登记费用</dt><dd>¥{{formatMoney(currentCandidate.costCents)}}{{currentCandidate.costBasis==='RESERVED'?' · 预留待核账':''}}</dd></div>
     <div v-if="currentCandidate.mediaKind==='VIDEO'"><dt>素材时长</dt><dd>{{(currentCandidate.durationMs??mediaDurations[currentCandidate.id])?`${formatSeconds(currentCandidate.durationMs??mediaDurations[currentCandidate.id])} 秒`:'待读取或未记录'}}</dd></div>
     <div><dt>创建时间</dt><dd>{{formatDateTime(currentCandidate.createdAt)}}</dd></div>
    </dl>
    <p v-if="currentCandidate.note" class="vi-meta">备注：{{currentCandidate.note}}</p>
    <details v-if="candidateBatch?.prompt" class="vi-details"><summary>批次提示词</summary><p>{{candidateBatch.prompt}}</p></details>
    <p v-if="isProfileImportCandidate(wb,currentCandidate)" class="vi-alert info" role="note">该候选由已授权人物档案导入，可回到人物库查看对应角色视图。</p>
    <p v-if="actionError" class="vi-alert error" role="alert">{{actionError}}</p>
    <div class="vi-btn-row main-actions">
     <button type="button" class="vi-btn" :disabled="store.saving||used(currentCandidate)>0||currentCandidate.status==='REJECTED'" @click="toggleKeep(currentCandidate)"><RotateCcw v-if="currentCandidate.status==='KEPT'" :size="14"/><Check v-else :size="14"/>{{currentCandidate.status==='KEPT'?'取消保留':'保留'}}</button>
     <button type="button" class="vi-btn primary" :disabled="store.saving||currentCandidate.status==='REJECTED'||!isPreviewable(currentCandidate)" @click="requestAdopt(currentCandidate)"><Check :size="14"/>{{currentCandidate.mediaKind==='IMAGE'?'采用为参考':'选择采用范围'}}</button>
    </div>
    <p v-if="used(currentCandidate)>0" class="vi-hint">该候选已用于 {{used(currentCandidate)}} 处采用；如需取消保留或调整状态，请先在画面抽卡页撤销或替换采用。</p>
    <p v-if="currentCandidate.status==='REJECTED'" class="vi-hint">该候选已淘汰，需先在画面抽卡页恢复后才能保留或采用。</p>
    <template v-if="siblings.length">
     <div class="vi-section-label"><span>同批候选对比</span><span>{{siblings.length}} 个</span></div>
     <p class="vi-hint">选择同批候选并排核对；首次点选会带上当前候选，最多同时对比 2 个。</p>
     <div class="vi-sibling-list">
      <button v-for="sibling in siblings" :key="sibling.id" type="button" class="vi-sibling" :class="{selected:compareIds.includes(sibling.id)}" :aria-pressed="compareIds.includes(sibling.id)" :aria-label="`${compareIds.includes(sibling.id)?'移出对比':'加入对比'}：${candidateName(sibling)}`" @click="toggleSiblingCompare(sibling.id)">
       <span class="vi-sibling-thumb"><VisualMedia :src="urls[sibling.id]??''" :kind="sibling.mediaKind" :label="candidateName(sibling)" fit="cover" :controls="false" @error="markPreviewFailed(sibling.id)"/></span>
       <span class="vi-sibling-body"><b>{{candidateName(sibling)}}</b><span>{{sibling.mediaKind==='VIDEO'?'视频':'图片'}} · seed {{sibling.seed||'未记录'}} · {{candidateState(wb,sibling).label}}</span></span>
       <span class="vi-sibling-state">{{compareIds.includes(sibling.id)?'移出对比':'加入对比'}}</span>
      </button>
     </div>
    </template>
   </template>
   <div v-else class="vi-empty">
    <b>候选不存在或已移除</b>
    <p>可返回抽卡总览查看当前作品的其他候选。</p>
    <button type="button" class="vi-btn small primary" @click="selectLottery">返回抽卡总览</button>
   </div>
  </template>

  <template v-else>
   <div class="vi-empty"><b>此卡片由剧本分镜侧栏处理</b><p>当前侧栏只处理人物选型与画面抽卡相关卡片。</p></div>
  </template>

  <!-- 对比栏（候选详情同批对比 / 需求与批次候选列表共用） -->
  <div v-if="showCompareTray && compareSelected.length" class="vi-compare-tray" role="region" aria-label="候选对比栏">
   <div class="vi-compare-chips">
    <span v-for="item in compareSelected" :key="item.id" class="vi-compare-chip">
     <span class="vi-compare-thumb"><img v-if="isPreviewable(item) && urls[item.id] && item.mediaKind==='IMAGE'" :src="urls[item.id]" alt=""><Film v-else :size="14"/></span>
     <b>{{candidateName(item)}}</b>
     <button type="button" :aria-label="`移出对比：${candidateName(item)}`" @click="toggleCompare(item.id)"><X :size="13"/></button>
    </span>
    <span v-if="compareSelected.length<2" class="vi-hint">再选 1 个候选即可并排对比</span>
   </div>
   <p v-if="compareNotice" class="vi-alert warn" role="alert">{{compareNotice}}</p>
   <div class="vi-btn-row">
    <button type="button" class="vi-btn small" @click="clearCompare">清空</button>
    <button type="button" class="vi-btn small primary" :disabled="compareSelected.length<2" @click="openCompare"><PanelsTopLeft :size="13"/>开始对比（{{compareSelected.length}}/2）</button>
   </div>
  </div>

  <!-- 候选浏览（需求 / 批次） -->
  <section v-if="browserMode!=='none'" class="vi-browser" aria-label="候选筛选与对比">
   <div class="vi-filter-bar">
    <label v-if="browserMode==='need'" class="vi-field">批次
     <select v-model="filterBatchId" aria-label="按批次筛选">
      <option value="">全部批次</option>
      <option v-for="(item,index) in browserBatches" :key="item.id" :value="item.id">第 {{browserBatches.length-index}} 批 · {{batchSummary(item)}}</option>
     </select>
    </label>
    <label class="vi-field">来源
     <select v-model="filterSource" aria-label="按来源筛选">
      <option value="ALL">全部来源</option>
      <option v-for="option in browserSourceOptions" :key="option.key" :value="option.key">{{option.label}}</option>
     </select>
    </label>
    <label class="vi-field">状态
     <select v-model="filterStatus" aria-label="按候选状态筛选">
      <option value="ALL">全部候选</option><option value="PENDING">待选</option><option value="KEPT">已保留</option><option value="REJECTED">已淘汰</option><option value="USED">使用中</option>
     </select>
    </label>
   </div>
   <div class="vi-filter-summary">
    <span>显示 {{browserCandidates.length}} / {{browserBase.length}} 条真实候选</span>
    <button v-if="hasActiveFilter" type="button" class="vi-btn small ghost" @click="resetFilters">清除筛选</button>
   </div>
   <p v-if="actionError" class="vi-alert error" role="alert">{{actionError}}</p>
   <div v-if="!browserCandidates.length" class="vi-empty">
    <b>{{browserBase.length?'没有符合筛选条件的候选':'还没有候选'}}</b>
    <p v-if="browserBase.length">调整批次、来源或状态筛选即可查看其他候选。</p>
    <template v-else>
     <p>{{browserMode==='batch' && currentBatch && isProfileImportBatch(currentBatch)?'该档案导入批次暂无候选。':'此需求还没有候选。可通过上方「前往抽卡」进入画面抽卡页生成、批量排队或导入候选。'}}</p>
    </template>
   </div>
   <div v-else class="vi-candidate-grid">
    <article v-for="candidate in browserCandidates" :key="candidate.id" class="vi-candidate-card" :class="{used:used(candidate)>0,selected:compareIds.includes(candidate.id)}" :data-candidate-id="candidate.id">
     <div class="vi-candidate-stage">
      <VisualMedia :src="urls[candidate.id]??''" :kind="candidate.mediaKind" :label="candidateName(candidate)" fit="cover" @metadata="ms=>onMetadata(candidate.id,ms)" @error="markPreviewFailed(candidate.id)"/>
      <span class="vi-media-kind"><Film v-if="candidate.mediaKind==='VIDEO'" :size="10"/><ImageIcon v-else :size="10"/>{{candidate.mediaKind==='VIDEO'?'动态视频':'静态图片'}}</span>
     </div>
     <div class="vi-candidate-info">
      <div class="vi-candidate-title"><b>{{candidateName(candidate)}}</b><span class="vi-badge" :class="`tone-${candidateState(wb,candidate).tone}`">{{candidateState(wb,candidate).label}}</span></div>
      <p class="vi-meta">{{batchSource(batchOf(candidate)).label}} · {{batchOf(candidate)?.modelSnapshot?.name||'批次缺失'}} · seed {{candidate.seed||'未记录'}}</p>
      <p class="vi-meta">¥{{formatMoney(candidate.costCents)}}{{candidate.mediaKind==='VIDEO' && (candidate.durationMs??mediaDurations[candidate.id])?` · ${formatSeconds(candidate.durationMs??mediaDurations[candidate.id])} 秒`:''}}<template v-if="candidate.mediaKind==='IMAGE'"> · 仅参考</template></p>
     </div>
     <div class="vi-card-actions">
      <button type="button" class="vi-btn small" :aria-pressed="compareIds.includes(candidate.id)" @click="toggleCompare(candidate.id)"><PanelsTopLeft :size="13"/>{{compareIds.includes(candidate.id)?'移出对比':'加入对比'}}</button>
      <button type="button" class="vi-btn small" :disabled="store.saving||used(candidate)>0||candidate.status==='REJECTED'" @click="toggleKeep(candidate)"><RotateCcw v-if="candidate.status==='KEPT'" :size="13"/><Check v-else :size="13"/>{{candidate.status==='KEPT'?'取消保留':'保留'}}</button>
      <button type="button" class="vi-btn small primary-ghost" :disabled="store.saving||candidate.status==='REJECTED'||!isPreviewable(candidate)" @click="requestAdopt(candidate)">{{candidate.mediaKind==='IMAGE'?'采用为参考':'选择采用'}}</button>
      <button type="button" class="vi-btn small ghost" @click="emit('select',`candidate:${candidate.id}`)">打开卡片</button>
     </div>
     <p v-if="!isPreviewable(candidate)" class="vi-hint">原件不可预览或校验未通过，不能采用。</p>
     <p v-if="used(candidate)>0" class="vi-hint">使用中：如需取消保留，请先在画面抽卡页撤销或替换采用。</p>
     <p v-else-if="candidate.status==='REJECTED'" class="vi-hint">已淘汰：需先在画面抽卡页恢复后才能保留或采用。</p>
    </article>
   </div>
   <section v-if="browserNeed && browserPlacements.length" class="vi-placement-section" aria-label="此需求已采用">
    <div class="vi-section-label"><span>此需求已采用</span><span>{{browserPlacements.length}} 处使用中</span></div>
    <ul class="vi-placement-list">
     <li v-for="placement in browserPlacements" :key="placement.id" :data-placement-id="placement.id">
      <div class="vi-placement-head"><b>{{placementLocation(placement)}}</b><span class="vi-badge tone-mint">使用中</span><span v-if="isLegacyStaticTimeline(placement)" class="vi-badge tone-warn">旧记录 · 静态图不作成片</span><span v-if="!isPreviewableById(placement.candidateId)" class="vi-badge tone-warn">原件不可预览</span></div>
      <p class="vi-meta">{{candidateNameById(placement.candidateId)}}<template v-if="placement.sourceInMs!==undefined"> · 取素材 {{formatSeconds(placement.sourceInMs)}}–{{formatSeconds(placement.sourceOutMs)}} 秒</template></p>
      <p class="vi-reason">{{placement.reason}}</p>
      <p v-if="isLegacyStaticTimeline(placement)" class="vi-hint">该旧采用把静态图放入成片区间，本侧栏不允许沿用；请前往画面抽卡页撤销或替换为动态片段。</p>
      <div v-else class="vi-btn-row"><button type="button" class="vi-btn small" :disabled="store.saving||!isPreviewableById(placement.candidateId)" @click="requestAdoptById(placement.candidateId,placement)">调整范围</button></div>
     </li>
    </ul>
   </section>
   <details v-if="browserHistory.length" class="vi-details vi-history">
    <summary>采用历史 · {{browserHistory.length}} 条</summary>
    <ul class="vi-history-list">
     <li v-for="item in browserHistory" :key="item.id" :data-placement-history-id="item.id">
      <b>{{item.active?'使用中':item.supersededBy?'已替换':'已撤销'}} · {{placementLocation(item)}}</b>
      <p>{{candidateNameById(item.candidateId)}} · {{item.reason}}</p>
      <p v-if="item.removeReason">撤销原因：{{item.removeReason}}</p>
     </li>
    </ul>
   </details>
  </section>

  <!-- 采用确认 -->
  <VisualAdoptDialog v-if="adoptTarget" :key="adoptKey" :candidate="adoptTarget" :need="adoptNeed" :placements="allActive" :src="adoptSrc" :name="candidateName(adoptTarget)" :known-duration-ms="adoptKnownDurationMs" :initial-replace-id="adoptReplaceId" :candidate-names="candidateNames" :saving="adoptSaving||store.saving" :error="adoptError" @close="closeAdopt" @confirm="confirmAdopt"/>

  <!-- 候选全屏对比 -->
  <VisualOverlay v-if="compareOpen" title="候选对比" :eyebrow="`${compareSelected.length} 个真实候选并排核对`" size="full" @close="compareOpen=false">
   <p v-if="actionError" class="vi-alert error compare-alert" role="alert">{{actionError}}</p>
   <div v-if="compareSelected.length>=2" class="vi-compare-grid">
    <article v-for="candidate in compareSelected" :key="candidate.id" class="vi-compare-card" :data-compare-id="candidate.id">
     <div class="vi-compare-stage">
      <VisualMedia :src="urls[candidate.id]??''" :kind="candidate.mediaKind" :label="candidateName(candidate)" fit="contain" @metadata="ms=>onMetadata(candidate.id,ms)" @error="markPreviewFailed(candidate.id)"/>
     </div>
     <div class="vi-compare-meta">
      <div class="vi-candidate-title"><h3>{{candidateName(candidate)}}</h3><span class="vi-badge" :class="`tone-${candidateState(wb,candidate).tone}`">{{candidateState(wb,candidate).label}}</span></div>
      <p class="vi-meta">{{candidate.mediaKind==='VIDEO'?'动态视频':'静态图片'}} · {{batchSource(batchOf(candidate)).label}} · {{batchOf(candidate)?.modelSnapshot?.name||'批次缺失'}} · seed {{candidate.seed||'未记录'}}</p>
      <p class="vi-meta">需求：{{needName(candidate.needId)}} · 登记费用 ¥{{formatMoney(candidate.costCents)}}{{candidate.mediaKind==='VIDEO' && (candidate.durationMs??mediaDurations[candidate.id])?` · ${formatSeconds(candidate.durationMs??mediaDurations[candidate.id])} 秒`:''}}</p>
      <p v-if="candidate.mediaKind==='IMAGE'" class="vi-hint">静态图片仅可作为参考素材，不能当作成片片段。</p>
      <p v-if="!isPreviewable(candidate)" class="vi-hint">原件不可预览或校验未通过，不能采用。</p>
      <p v-if="used(candidate)>0" class="vi-hint">已用于 {{used(candidate)}} 处采用；如需变更请先在画面抽卡页撤销或替换。</p>
      <p v-if="batchOf(candidate)?.prompt" class="vi-reason vi-clamp">提示词：{{batchOf(candidate)!.prompt}}</p>
      <p v-if="candidate.note" class="vi-meta">备注：{{candidate.note}}</p>
      <div class="vi-card-actions">
       <button type="button" class="vi-btn" :disabled="!urls[candidate.id]||!isPreviewable(candidate)" @click="lightboxCandidate(candidate)"><Maximize2 :size="14"/>{{candidate.mediaKind==='VIDEO'?'放大播放':'查看大图'}}</button>
       <button type="button" class="vi-btn" :disabled="store.saving||used(candidate)>0||candidate.status==='REJECTED'" @click="toggleKeep(candidate)"><RotateCcw v-if="candidate.status==='KEPT'" :size="14"/><Check v-else :size="14"/>{{candidate.status==='KEPT'?'取消保留':'保留'}}</button>
       <button type="button" class="vi-btn primary" :disabled="store.saving||candidate.status==='REJECTED'||!isPreviewable(candidate)" @click="requestAdopt(candidate)"><Check :size="14"/>{{candidate.mediaKind==='IMAGE'?'采用为参考':'选择采用范围'}}</button>
       <button type="button" class="vi-btn" @click="openCandidateCard(candidate.id)">打开候选卡片</button>
      </div>
      <p v-if="candidate.status==='REJECTED'" class="vi-hint">已淘汰候选不可保留或采用。</p>
     </div>
    </article>
   </div>
   <div v-else class="vi-empty"><b>请选择 2 个候选</b><p>关闭对比层后在候选列表继续加入对比。</p></div>
  </VisualOverlay>

  <!-- 大图与视频播放 -->
  <VisualOverlay v-if="lightbox" :title="lightboxTitle" :eyebrow="lightbox.label" size="full" @close="lightbox=null">
   <div class="vi-lightbox">
    <div class="vi-lightbox-stage"><VisualMedia :src="lightbox.src" :kind="lightbox.kind" :label="lightbox.label" fit="contain"/></div>
    <div class="vi-modal-actions">
     <a v-if="lightbox.kind==='IMAGE' && lightboxLinkAllowed" class="vi-link" :href="lightbox.src" target="_blank" rel="noopener">在新标签打开原件</a>
     <button type="button" class="vi-btn" @click="lightbox=null">关闭</button>
    </div>
   </div>
  </VisualOverlay>

  <!-- 人物多视角对比 -->
  <VisualOverlay v-if="compareCharacter" :title="`${compareCharacter.name} · 多视角对比`" :eyebrow="`${compareCharacterSlots.length} 个已分配视图`" size="full" @close="characterCompareId=''">
   <p v-if="compareCharacter.description" class="vi-desc compare-desc">{{compareCharacter.description}}</p>
   <div class="vi-char-compare">
    <figure v-for="slot in compareCharacterSlots" :key="slot.view">
     <div class="vi-char-compare-stage">
      <VisualMedia v-if="slot.candidate" :src="urls[slot.candidateId!]??''" kind="IMAGE" :label="`${compareCharacter.name} ${slot.label}视图`" fit="contain" @error="markPreviewFailed(slot.candidateId)"/>
      <div v-else class="vi-view-none"><ImageOff :size="20"/><span>候选不存在或已移除</span></div>
     </div>
     <figcaption>
      <b>{{slot.label}}视图</b>
      <span>{{slot.assetName||'未记录素材名'}}</span>
      <span v-if="slot.candidate && !slot.available" class="vi-alert warn" role="status">对应候选已淘汰或不可用，请重新编辑或重新导入。</span>
     </figcaption>
    </figure>
   </div>
   <div class="vi-modal-actions"><button type="button" class="vi-btn" @click="characterCompareId=''">关闭对比</button></div>
  </VisualOverlay>

  <!-- 人物档案导入 -->
  <VisualOverlay v-if="importOpen" title="从个人库导入人物" eyebrow="仅导入已开启肖像复用授权、授权说明完整且逐张素材已授权的人物档案" size="wide" @close="closeImport()">
   <div class="vi-import">
    <p class="vi-hint">导入会生成作品内图片候选并保留来源档案版本；同一版本重复导入不会重复创建，档案更新后需在此显式重新导入。</p>
    <p v-if="importError" class="vi-alert error" role="alert">{{importError}}</p>
    <div v-if="!importModalRows.length" class="vi-empty"><b>个人素材库还没有人物档案</b><p>请先在「素材库 → 人物档案」新建档案、绑定肖像视图并完成授权。</p></div>
    <ul v-else class="vi-import-list">
     <li v-for="row in importModalRows" :key="row.profile.id" class="vi-import-row" :data-import-profile-id="row.profile.id" :data-import-profile-revision="row.profile.revision">
      <div class="vi-import-head">
       <div><b>{{row.profile.name||row.profile.id}}</b><span class="vi-badge tone-neutral">档案 v{{row.profile.revision}}</span><span class="vi-badge" :class="row.profile.portraitAllowed?'tone-mint':'tone-muted'">{{row.profile.portraitAllowed?'已授权肖像复用':'未授权肖像复用'}}</span></div>
       <small class="vi-meta">{{row.profile.ageGroup||'年龄感未填写'}}</small>
      </div>
      <p v-if="row.profile.appearance" class="vi-desc">{{row.profile.appearance}}</p>
      <div v-if="row.previews.length" class="vi-import-views">
       <figure v-for="entry in row.previews" :key="entry.view" class="vi-import-view">
        <div class="vi-import-thumb"><VisualMedia v-if="entry.url" :src="entry.url" kind="IMAGE" :label="`${row.profile.name||row.profile.id} ${entry.label}视图`" fit="cover"/><div v-else class="vi-view-none"><ImageOff :size="16"/><span>不可预览</span></div></div>
        <figcaption>{{entry.label}} · {{profileAssetName(entry.assetId)}}</figcaption>
       </figure>
      </div>
      <p v-else class="vi-hint">尚未绑定可导入的肖像视图。</p>
      <p v-if="row.action==='BLOCKED'" class="vi-alert error" role="alert">{{row.reason}}</p>
      <p v-else-if="row.action==='IMPORTED'" class="vi-hint" role="status">当前作品已导入此版本（v{{row.profile.revision}}），不会重复创建。</p>
      <p v-else-if="row.action==='UPDATE'" class="vi-hint" role="status">作品已导入旧版 v{{row.existing?.profileRevision??'?'}}；更新到 v{{row.profile.revision}} 需显式重新导入。</p>
      <p v-else class="vi-hint" role="status">将导入已绑定视图，并在本作品创建对应图片候选供本机角色视图参考使用。</p>
      <p v-if="row.action!=='BLOCKED' && importPreviewBlocked(row)" class="vi-alert warn" role="status">存在不可预览或引用不安全的肖像视图，不能导入。</p>
      <div class="vi-btn-row"><button type="button" class="vi-btn primary" :disabled="importSaving||store.saving||row.action==='BLOCKED'||row.action==='IMPORTED'||importPreviewBlocked(row)" @click="runProfileImport(row.profile,row.action)">{{importingId===row.profile.id?'导入中…':row.label}}</button></div>
     </li>
    </ul>
    <div class="vi-modal-actions"><span class="vi-hint">可导入 {{importableCount}} 个档案</span><button type="button" class="vi-btn" :disabled="importSaving" @click="closeImport()">关闭</button></div>
   </div>
  </VisualOverlay>

  <!-- 新建 / 编辑 / 复制人物 -->
  <VisualOverlay v-if="charEditorOpen" :title="charEditorTitle" :eyebrow="charEditorMode==='edit'?'更新人物档案会递增版本并保留历史参考快照':'人物视图来自本作品未淘汰的图片候选'" size="wide" @close="closeCharacterEditor()">
   <form class="vi-form" novalidate @submit.prevent="saveCharacter">
    <p v-if="!imageCandidates.length" class="vi-alert warn" role="status">本作品还没有未淘汰的图片候选，请先在画面抽卡页导入候选后再来分配视图。</p>
    <div class="vi-form-grid two">
     <label class="vi-field">人物名称<input v-model="charDraft.name" data-autofocus maxlength="80" required placeholder="例如：林晚" :disabled="charSaving"></label>
     <label class="vi-field">人物特征与描述<textarea v-model="charDraft.description" maxlength="2000" rows="3" placeholder="外貌、服装、气质等可用于提示词的特征" :disabled="charSaving"></textarea></label>
    </div>
    <div class="vi-section-label"><span>五视图图片</span><span>{{Object.values(charDraft.views).filter(Boolean).length}} / 5 已选择</span></div>
    <div class="vi-editor-views">
     <div v-for="view in characterViews" :key="view" class="vi-editor-view" :class="{chosen:!!charDraft.views[view]}">
      <div class="vi-editor-view-media">
       <VisualMedia v-if="charDraft.views[view]" :src="urls[charDraft.views[view]!]??''" kind="IMAGE" :label="`${characterViewNames[view]}预览`" fit="cover" @error="markPreviewFailed(charDraft.views[view]!)"/>
       <div v-else class="vi-view-none"><ImageOff :size="16"/><span>未选择图片</span></div>
      </div>
      <label class="vi-field">{{characterViewNames[view]}}视图
       <select :value="charDraft.views[view]??''" :aria-label="`${characterViewNames[view]}视图图片`" :disabled="charSaving" @change="setCharacterView(view,($event.target as HTMLSelectElement).value)">
        <option value="">未分配</option>
        <option v-for="candidate in availableForView(view)" :key="candidate.id" :value="candidate.id">{{candidateOptionLabel(candidate)}}</option>
       </select>
      </label>
     </div>
    </div>
    <p class="vi-hint">至少分配一个视图；不同视图须使用不同图片，图片仅可来自本作品未淘汰的图片候选。移除视图不会删除候选或历史。</p>
    <p v-if="charError" class="vi-alert error" role="alert">{{charError}}</p>
    <p v-else-if="(charTouched||charDirty) && charErrors.length" class="vi-alert warn" role="status">{{charErrors[0]}}</p>
    <div class="vi-modal-actions">
     <button type="button" class="vi-btn" :disabled="charSaving" @click="closeCharacterEditor()">取消</button>
     <button type="submit" class="vi-btn primary" :disabled="charSaving||store.saving">{{charSaving?'保存中…':'保存人物'}}</button>
    </div>
   </form>
  </VisualOverlay>

  <!-- 新建画面需求 -->
  <VisualOverlay v-if="needFormOpen" title="新建画面需求" eyebrow="生成与复杂批次参数请前往画面抽卡页完成" size="wide" @close="closeNeedForm()">
   <form class="vi-form" novalidate @submit.prevent="saveNeed">
    <label class="vi-field">画面需求名称<input v-model="needDraft.title" data-autofocus maxlength="120" required placeholder="例如：开场雨夜街口" :disabled="needSaving"></label>
    <label class="vi-field">画面描述<textarea v-model="needDraft.description" maxlength="10000" rows="3" placeholder="描述主体、动作、构图与氛围" :disabled="needSaving"></textarea></label>
    <div class="vi-form-grid two">
     <label class="vi-field">所属制作任务
      <select v-model="needDraft.productionNodeId" :disabled="needSaving"><option value="N27">主体内容 · N27</option><option value="N29">辅助画面 · N29</option></select>
     </label>
     <label class="vi-field">画面意图
      <select v-model="needDraft.motionIntent" :disabled="needSaving"><option value="ACTION">动态镜头</option><option value="STILL">有意静止（如标题卡）</option></select>
     </label>
    </div>
    <label class="vi-field">分镜编号（可选）
     <input v-model="needDraft.shotId" aria-label="分镜编号（可选）" :list="storyboardListId" maxlength="100" placeholder="不按分镜组织时留空" :disabled="needSaving">
     <datalist :id="storyboardListId"><option v-for="shot in storyboard" :key="shot.id" :value="shot.id">{{shot.action??''}}</option></datalist>
     <small v-if="storyboard.length">已从 N24 草稿或产物读取 {{storyboard.length}} 个分镜建议，也可手动填写编号或留空。</small>
     <small v-else>当前 N24 草稿或产物未提供分镜列表，可留空或手动填写编号。</small>
    </label>
    <label class="vi-check"><input v-model="needDraft.hasRange" type="checkbox" :disabled="needSaving"><span>已确定成片中的目标时间范围</span></label>
    <div v-if="needDraft.hasRange" class="vi-form-grid two">
     <label class="vi-field">目标起点（秒）<input v-model.number="needDraft.start" type="number" min="0" step="0.001" required :disabled="needSaving"></label>
     <label class="vi-field">目标终点（秒）<input v-model.number="needDraft.end" type="number" min="0.001" step="0.001" required :disabled="needSaving"></label>
    </div>
    <p class="vi-hint">新建后可在需求卡片继续对比候选；复杂生成参数与批量排队通过「前往抽卡」进入原有流程。</p>
    <p v-if="needError" class="vi-alert error" role="alert">{{needError}}</p>
    <div class="vi-modal-actions">
     <button type="button" class="vi-btn" :disabled="needSaving" @click="closeNeedForm()">取消</button>
     <button type="submit" class="vi-btn primary" :disabled="needSaving||store.saving">{{needSaving?'保存中…':'保存画面需求'}}</button>
    </div>
   </form>
  </VisualOverlay>
 </section>
</template>

<style scoped>
.visual-inspector{display:flex;flex-direction:column;gap:12px;min-width:0;max-width:100%;color:#f4f5f7;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI','PingFang SC','Hiragino Sans GB','Microsoft YaHei',sans-serif;font-size:13px;line-height:1.55;overflow-wrap:anywhere;box-sizing:border-box}
.visual-inspector *,.visual-inspector *::before,.visual-inspector *::after{box-sizing:border-box;min-width:0}
.visual-inspector svg,.vi-btn svg,.vi-link svg{flex:none}
.vi-toolbar{display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;min-width:0}
.vi-toolbar-actions,.vi-action-row,.vi-btn-row{display:flex;align-items:center;gap:8px;flex-wrap:wrap;min-width:0}
.vi-counts{display:flex;align-items:center;gap:6px 12px;flex-wrap:wrap;min-width:0;font-size:12px;color:#a4a9b6}
.vi-counts span{display:inline-flex;align-items:center;gap:5px;min-width:0}
.vi-counts b{color:#f4f5f7;font-weight:650;font-variant-numeric:tabular-nums}
.vi-btn{display:inline-flex;align-items:center;justify-content:center;gap:6px;min-height:36px;max-width:100%;margin:0;padding:0 12px;border:1px solid #3a3e49;border-radius:10px;background:#232730;color:#f4f5f7;font:inherit;font-size:13px;font-weight:600;line-height:1.2;white-space:nowrap;cursor:pointer;transition:background .15s,border-color .15s,color .15s}
.vi-btn:hover:not(:disabled){background:#2c313c;border-color:#4a4f5d}
.vi-btn.primary{border-color:#62e6d1;background:#62e6d1;color:#0c1b18}
.vi-btn.primary:hover:not(:disabled){background:#7cead9;border-color:#7cead9}
.vi-btn.primary-ghost{border-color:rgba(98,230,209,.42);background:rgba(98,230,209,.08);color:#8ef0e2}
.vi-btn.primary-ghost:hover:not(:disabled){background:rgba(98,230,209,.16);border-color:rgba(98,230,209,.62)}
.vi-btn.ghost{border-color:transparent;background:transparent;color:#c9ced9}
.vi-btn.ghost:hover:not(:disabled){background:#232730;border-color:#33363f;color:#f4f5f7}
.vi-btn.small{min-height:32px;padding:0 10px;font-size:12px;border-radius:9px}
.vi-btn:focus-visible,.vi-icon-btn:focus-visible,.vi-link:focus-visible,.vi-title-btn:focus-visible,.vi-need-open:focus-visible,.vi-recent-card:focus-visible,.vi-sibling:focus-visible,.vi-zoom-float:focus-visible,.vi-zoom-btn:focus-visible,.vi-compare-chip button:focus-visible{outline:2px solid #62e6d1;outline-offset:2px}
.vi-btn:disabled{opacity:.45;cursor:not-allowed}
.vi-icon-btn{display:grid;place-items:center;flex:none;width:34px;min-height:34px;padding:0;border:1px solid #3a3e49;border-radius:10px;background:#232730;color:#f4f5f7;cursor:pointer;transition:background .15s,border-color .15s}
.vi-icon-btn:hover{background:#2c313c;border-color:#4a4f5d}
.vi-link{display:inline-flex;align-items:center;gap:4px;max-width:100%;margin:0;padding:0;border:0;border-radius:4px;background:none;color:#8ef0e2;font:inherit;font-size:inherit;font-weight:600;line-height:1.45;text-align:left;text-decoration:underline;text-decoration-color:rgba(98,230,209,.4);text-underline-offset:3px;cursor:pointer;overflow-wrap:anywhere}
.vi-link:hover{color:#b9f5eb;text-decoration-color:currentColor}
.vi-link:focus-visible{border-radius:4px}
.vi-section-head{display:flex;align-items:center;gap:6px 8px;flex-wrap:wrap;min-width:0}
.vi-section-head h3{margin:0;font-size:15px;font-weight:650;line-height:1.45;color:#f4f5f7;overflow-wrap:anywhere}
.vi-section-label{display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;min-width:0;margin-top:2px;font-size:11px;font-weight:600;line-height:1.5;letter-spacing:.04em;color:#a4a9b6}
.vi-section-label span:last-child:not(:first-child){flex:none;font-weight:500;letter-spacing:0;font-variant-numeric:tabular-nums}
.vi-meta{margin:0;font-size:12px;line-height:1.55;color:#a4a9b6;overflow-wrap:anywhere}
.vi-desc{margin:0;font-size:13px;line-height:1.65;color:#dfe2ea;white-space:pre-wrap;overflow-wrap:anywhere}
.vi-hint{margin:0;font-size:11.5px;line-height:1.55;color:#a4a9b6;overflow-wrap:anywhere}
.vi-badge{display:inline-flex;align-items:center;flex:none;max-width:100%;padding:2px 8px;border:1px solid #3a3e49;border-radius:999px;background:#262a33;color:#c9ced9;font-size:11px;font-weight:600;line-height:1.5;white-space:normal;overflow-wrap:anywhere}
.vi-badge.tone-mint{border-color:rgba(98,230,209,.3);background:rgba(98,230,209,.12);color:#8ef0e2}
.vi-badge.tone-neutral{border-color:#3a3e49;background:#262a33;color:#c9ced9}
.vi-badge.tone-warn{border-color:rgba(240,190,100,.34);background:rgba(240,190,100,.1);color:#f4d191}
.vi-badge.tone-muted{border-color:#30333c;background:#1f2229;color:#8b91a0}
.vi-badge.tone-violet{border-color:rgba(160,140,255,.34);background:rgba(160,140,255,.14);color:#cfc4ff}
.vi-alert{margin:0;padding:9px 11px;border:1px solid #3a3e49;border-radius:10px;font-size:12px;line-height:1.55;overflow-wrap:anywhere}
.vi-alert.error{border-color:rgba(255,120,110,.45);background:rgba(255,90,80,.1);color:#ffb4ab}
.vi-alert.warn{border-color:rgba(240,190,100,.36);background:rgba(240,190,100,.08);color:#f4d191}
.vi-alert.info{border-color:rgba(98,230,209,.3);background:rgba(98,230,209,.07);color:#b9f5eb}
.compare-alert{margin-bottom:10px}
.vi-inline-warn{margin:0;font-size:10.5px;line-height:1.45;color:#f4d191;overflow-wrap:anywhere}
.vi-empty{display:flex;flex-direction:column;align-items:center;gap:8px;min-width:0;padding:18px 14px;border:1px dashed #383c47;border-radius:13px;background:#14161b;text-align:center;color:#a4a9b6;font-size:12.5px;line-height:1.6;overflow-wrap:anywhere}
.vi-empty b{color:#f4f5f7;font-size:13.5px;font-weight:650}
.vi-empty p{margin:0;max-width:42ch}
.vi-view-none{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:5px;width:100%;height:100%;min-height:56px;padding:8px;background:#121419;color:#7f8695;font-size:11px;line-height:1.45;text-align:center;overflow-wrap:anywhere}
.vi-form{display:flex;flex-direction:column;gap:12px;min-width:0}
.vi-form-grid{display:grid;gap:10px;min-width:0}
.vi-form-grid.two{grid-template-columns:repeat(2,minmax(0,1fr))}
.vi-field{display:flex;flex-direction:column;gap:5px;min-width:0;font-size:12px;font-weight:600;line-height:1.45;color:#d7dbe5;overflow-wrap:anywhere}
.vi-field small{font-size:11px;font-weight:400;line-height:1.5;color:#a4a9b6;overflow-wrap:anywhere}
.vi-field input,.vi-field select,.vi-field textarea{width:100%;min-width:0;max-width:100%;min-height:38px;padding:8px 10px;border:1px solid #33363f;border-radius:9px;background:#121419;color:#f4f5f7;font:inherit;font-size:13px;font-weight:400;line-height:1.5;outline:none;box-shadow:none;transition:border-color .15s}
.vi-field select{padding-right:28px}
.vi-field textarea{resize:vertical;min-height:76px;line-height:1.6}
.vi-field input:hover:not(:disabled),.vi-field select:hover:not(:disabled),.vi-field textarea:hover:not(:disabled){border-color:#454a56}
.vi-field input:focus-visible,.vi-field select:focus-visible,.vi-field textarea:focus-visible{outline:2px solid #62e6d1;outline-offset:1px;border-color:#62e6d1;box-shadow:none}
.vi-field input::placeholder,.vi-field textarea::placeholder{color:#7c8290}
.vi-field input:disabled,.vi-field select:disabled,.vi-field textarea:disabled{border-color:#2b2e37;background:#171a20;color:#8b91a0;box-shadow:none;opacity:.78;cursor:not-allowed}
.vi-check{display:flex;align-items:flex-start;gap:8px;min-width:0;font-size:12.5px;line-height:1.5;color:#dfe2ea;cursor:pointer}
.vi-check input[type=checkbox]{flex:none;width:16px;height:16px;min-height:16px;margin:2px 0 0;padding:0;accent-color:#62e6d1}
.vi-check input:focus-visible{outline:2px solid #62e6d1;outline-offset:2px}
.vi-check span{min-width:0;overflow-wrap:anywhere}
.vi-modal-actions{display:flex;justify-content:flex-end;align-items:center;gap:8px;flex-wrap:wrap;min-width:0;margin-top:2px}
.vi-modal-actions .vi-hint{margin-right:auto}
.vi-facts{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,128px),1fr));gap:8px;margin:0}
.vi-facts>div{min-width:0;padding:8px 10px;border:1px solid #2b2e37;border-radius:10px;background:#17191f}
.vi-facts dt{margin:0 0 2px;font-size:10.5px;line-height:1.45;color:#a4a9b6}
.vi-facts dd{margin:0;font-size:12.5px;font-weight:500;line-height:1.5;color:#f4f5f7;overflow-wrap:anywhere}
.vi-details{min-width:0;padding:8px 10px;border:1px solid #2b2e37;border-radius:10px;background:#17191f;font-size:12px;line-height:1.6;color:#c9ced9}
.vi-details summary{border-radius:4px;color:#dfe2ea;font-weight:600;cursor:pointer;overflow-wrap:anywhere}
.vi-details summary:focus-visible{outline:2px solid #62e6d1;outline-offset:2px}
.vi-details p{margin:6px 0 0;white-space:pre-wrap;overflow-wrap:anywhere}
.vi-media-kind{position:absolute;left:8px;top:8px;display:inline-flex;align-items:center;gap:4px;max-width:calc(100% - 16px);padding:2px 7px;border:1px solid rgba(255,255,255,.1);border-radius:999px;background:rgba(10,12,16,.8);color:#f4f5f7;font-size:10.5px;font-weight:600;line-height:1.5;pointer-events:none}
.vi-compare-tray{display:flex;flex-direction:column;gap:8px;min-width:0;padding:10px;border:1px solid rgba(98,230,209,.28);border-radius:13px;background:rgba(98,230,209,.06)}
.vi-compare-chips{display:flex;align-items:center;gap:6px;flex-wrap:wrap;min-width:0}
.vi-compare-chip{display:inline-flex;align-items:center;gap:6px;min-width:0;max-width:100%;padding:3px 4px;border:1px solid #33363f;border-radius:10px;background:#14161b;font-size:11.5px;line-height:1.4;color:#f4f5f7}
.vi-compare-chip b{min-width:0;font-weight:600;overflow-wrap:anywhere}
.vi-compare-thumb{display:grid;place-items:center;flex:none;width:26px;height:26px;overflow:hidden;border-radius:7px;background:#0b0d12;color:#a4a9b6}
.vi-compare-thumb img{display:block;width:100%;height:100%;object-fit:cover}
.vi-compare-chip button{display:grid;place-items:center;flex:none;width:24px;height:24px;padding:0;border:0;border-radius:7px;background:transparent;color:#a4a9b6;cursor:pointer}
.vi-compare-chip button:hover{background:#262a33;color:#f4f5f7}
.vi-character-list{display:flex;flex-direction:column;gap:10px;margin:0;padding:0;list-style:none}
.vi-character-card{display:flex;flex-direction:column;gap:8px;min-width:0;padding:12px;border:1px solid #33363f;border-radius:14px;background:#181a20}
.vi-character-card-head{display:flex;align-items:flex-start;justify-content:space-between;gap:6px 8px;flex-wrap:wrap;min-width:0}
.vi-title-btn{display:inline-flex;align-items:center;gap:3px;max-width:100%;padding:0;border:0;border-radius:4px;background:none;color:#f4f5f7;font:inherit;font-size:14px;font-weight:650;line-height:1.45;text-align:left;cursor:pointer;overflow-wrap:anywhere;transition:color .15s}
.vi-title-btn:hover{color:#8ef0e2}
.vi-title-btn svg{color:#a4a9b6}
.vi-view-strip{display:grid;grid-template-columns:repeat(auto-fill,minmax(58px,1fr));gap:6px;min-width:0}
.vi-view-thumb{position:relative;aspect-ratio:1/1;overflow:hidden;border:1px solid #30343d;border-radius:9px;background:#0b0d12}
.vi-thumb-label{position:absolute;left:0;right:0;bottom:0;padding:6px 3px 2px;background:linear-gradient(transparent,rgba(0,0,0,.78));color:#f4f5f7;font-size:10px;line-height:1.35;text-align:center;pointer-events:none}
.vi-origin-box{display:flex;flex-direction:column;gap:6px;min-width:0;padding:10px;border:1px solid #33363f;border-radius:12px;background:#181a20;font-size:12px;line-height:1.55}
.vi-origin-line{display:flex;align-items:center;gap:6px;flex-wrap:wrap;min-width:0;color:#e6e8ee}
.vi-origin-line span{min-width:0;overflow-wrap:anywhere}
.vi-ok{display:inline-flex;align-items:center;gap:4px;margin:0;color:#8ef0e2;font-size:11.5px;line-height:1.5}
.vi-view-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(min(100%,98px),1fr));gap:8px;min-width:0}
.vi-view-card{display:flex;flex-direction:column;gap:5px;min-width:0;margin:0}
.vi-view-media{position:relative;width:100%;aspect-ratio:3/4;overflow:hidden;border:1px solid #30343d;border-radius:11px;background:#0b0d12}
.vi-zoom-btn{position:absolute;right:5px;top:5px;display:grid;place-items:center;width:28px;height:28px;padding:0;border:1px solid rgba(255,255,255,.16);border-radius:8px;background:rgba(10,12,16,.74);color:#f4f5f7;cursor:pointer;transition:background .15s}
.vi-zoom-btn:hover{background:rgba(28,32,40,.92)}
.vi-view-card figcaption{display:flex;flex-direction:column;gap:1px;min-width:0;font-size:11.5px;line-height:1.4}
.vi-view-card figcaption b{color:#f4f5f7;font-weight:600;overflow-wrap:anywhere}
.vi-view-card figcaption span{color:#a4a9b6;font-size:10.5px;overflow-wrap:anywhere}
.vi-browser{display:flex;flex-direction:column;gap:10px;min-width:0}
.vi-filter-bar{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,100px),1fr));gap:8px;align-items:end;min-width:0}
.vi-filter-bar .vi-field{font-size:11px}
.vi-filter-bar select{min-height:36px;padding:6px 8px;font-size:12px}
.vi-filter-summary{display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;min-width:0;font-size:11.5px;color:#a4a9b6}
.vi-candidate-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,210px),1fr));gap:10px;min-width:0}
.vi-candidate-card{display:flex;flex-direction:column;gap:8px;min-width:0;padding:10px;border:1px solid #33363f;border-radius:14px;background:#181a20;transition:border-color .15s}
.vi-candidate-card.used{border-color:rgba(98,230,209,.34)}
.vi-candidate-card.selected{border-color:rgba(98,230,209,.72)}
.vi-candidate-stage{position:relative;width:100%;aspect-ratio:16/10;overflow:hidden;border:1px solid #2b2e37;border-radius:11px;background:#0b0d12}
.vi-candidate-info{display:flex;flex-direction:column;gap:3px;min-width:0}
.vi-candidate-title{display:flex;align-items:flex-start;justify-content:space-between;gap:6px;flex-wrap:wrap;min-width:0}
.vi-candidate-title b{font-size:13px;font-weight:650;line-height:1.45;color:#f4f5f7;overflow-wrap:anywhere}
.vi-candidate-title h3{margin:0;font-size:15px;font-weight:650;line-height:1.45;color:#f4f5f7;overflow-wrap:anywhere}
.vi-card-actions{display:flex;align-items:center;gap:6px;flex-wrap:wrap;min-width:0}
.vi-card-actions .vi-btn{flex:1 1 84px;min-height:34px;padding:0 9px;font-size:12px}
.vi-placement-section{display:flex;flex-direction:column;gap:8px;min-width:0;margin-top:2px}
.vi-placement-list{display:flex;flex-direction:column;gap:8px;margin:0;padding:0;list-style:none}
.vi-placement-list>li{display:flex;flex-direction:column;gap:5px;min-width:0;padding:10px;border:1px solid #33363f;border-radius:12px;background:#181a20}
.vi-placement-head{display:flex;align-items:center;gap:6px;flex-wrap:wrap;min-width:0}
.vi-placement-head b{font-size:12.5px;font-weight:650;color:#f4f5f7;overflow-wrap:anywhere}
.vi-reason{margin:0;font-size:12px;line-height:1.55;color:#c9ced9;white-space:pre-wrap;overflow-wrap:anywhere}
.vi-history-list{display:flex;flex-direction:column;gap:6px;margin:6px 0 0;padding:0;list-style:none}
.vi-history-list li{display:flex;flex-direction:column;gap:2px;min-width:0;padding:6px 8px;border:1px solid #2b2e37;border-radius:8px;background:#121419}
.vi-history-list b{font-size:11.5px;font-weight:600;line-height:1.5;color:#dfe2ea;overflow-wrap:anywhere}
.vi-history-list p{margin:0;font-size:11.5px;line-height:1.55;color:#a4a9b6;white-space:pre-wrap;overflow-wrap:anywhere}
.vi-clamp{display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:4;overflow:hidden}
.vi-need-list{display:flex;flex-direction:column;gap:8px;margin:0;padding:0;list-style:none}
.vi-need-row{display:flex;align-items:stretch;gap:4px;min-width:0;padding:5px;border:1px solid #33363f;border-radius:13px;background:#181a20;transition:border-color .15s}
.vi-need-row:hover{border-color:#454a56}
.vi-need-open{display:flex;flex:1;flex-direction:column;align-items:flex-start;gap:4px;min-width:0;padding:6px 8px;border:0;border-radius:9px;background:none;color:inherit;font:inherit;text-align:left;cursor:pointer}
.vi-need-open:hover{background:#20232b}
.vi-need-title{display:flex;align-items:center;justify-content:space-between;gap:6px;width:100%;min-width:0;font-size:13.5px;line-height:1.45;color:#f4f5f7}
.vi-need-title b{min-width:0;font-weight:650;overflow-wrap:anywhere}
.vi-need-title svg{color:#a4a9b6}
.vi-need-meta{font-size:11.5px;line-height:1.5;color:#a4a9b6;overflow-wrap:anywhere}
.vi-need-stats{display:flex;align-items:center;gap:4px 6px;flex-wrap:wrap;font-size:11px;line-height:1.5;color:#c9ced9}
.vi-need-stats span{padding:1px 7px;border-radius:999px;background:#22252d;font-variant-numeric:tabular-nums}
.vi-recent-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(min(100%,88px),1fr));gap:8px;min-width:0}
.vi-recent-card{display:flex;flex-direction:column;gap:3px;min-width:0;padding:0;border:0;border-radius:11px;background:none;color:inherit;font:inherit;text-align:left;cursor:pointer}
.vi-recent-media{position:relative;display:block;width:100%;aspect-ratio:1/1;overflow:hidden;border:1px solid #30343d;border-radius:10px;background:#0b0d12}
.vi-recent-card:hover .vi-recent-media{border-color:#4a4f5d}
.vi-recent-name{font-size:11.5px;font-weight:600;line-height:1.4;color:#f4f5f7;overflow-wrap:anywhere;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
.vi-recent-meta{font-size:10.5px;line-height:1.4;color:#a4a9b6;overflow-wrap:anywhere}
.vi-detail-stage{position:relative;width:100%;aspect-ratio:4/3;max-height:360px;overflow:hidden;border:1px solid #33363f;border-radius:14px;background:#0b0d12}
.vi-zoom-float{position:absolute;right:8px;bottom:8px;display:inline-flex;align-items:center;gap:5px;min-height:32px;max-width:calc(100% - 16px);padding:0 10px;border:1px solid #414653;border-radius:9px;background:rgba(12,14,19,.84);color:#f4f5f7;font:inherit;font-size:11.5px;font-weight:600;line-height:1.2;cursor:pointer;transition:background .15s}
.vi-zoom-float:hover{background:#1c2028}
.vi-btn-row.main-actions .vi-btn{flex:1 1 120px;min-height:40px}
.vi-sibling-list{display:flex;flex-direction:column;gap:6px;min-width:0}
.vi-sibling{display:flex;align-items:center;gap:8px;width:100%;min-width:0;padding:6px;border:1px solid #33363f;border-radius:11px;background:#181a20;color:inherit;font:inherit;text-align:left;cursor:pointer;transition:background .15s,border-color .15s}
.vi-sibling:hover{background:#20232b;border-color:#454a56}
.vi-sibling.selected{border-color:rgba(98,230,209,.6);background:rgba(98,230,209,.06)}
.vi-sibling-thumb{display:block;flex:none;width:44px;height:44px;overflow:hidden;border:1px solid #2b2e37;border-radius:8px;background:#0b0d12}
.vi-sibling-body{display:flex;flex:1;flex-direction:column;gap:1px;min-width:0}
.vi-sibling-body b{font-size:12px;font-weight:600;line-height:1.4;color:#f4f5f7;overflow-wrap:anywhere}
.vi-sibling-body span{font-size:11px;line-height:1.4;color:#a4a9b6;overflow-wrap:anywhere}
.vi-sibling-state{flex:none;font-size:11px;font-weight:600;line-height:1.4;color:#8ef0e2}
.vi-compare-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:14px;min-width:0}
.vi-compare-card{display:flex;flex-direction:column;gap:10px;min-width:0;padding:12px;border:1px solid #33363f;border-radius:14px;background:#17191f}
.vi-compare-stage{width:100%;aspect-ratio:16/10;max-height:48vh;overflow:hidden;border:1px solid #2b2e37;border-radius:11px;background:#0b0d12}
.vi-compare-meta{display:flex;flex-direction:column;gap:6px;min-width:0}
.vi-compare-meta .vi-card-actions .vi-btn{flex:1 1 110px;min-height:38px}
.vi-lightbox{display:flex;flex-direction:column;gap:10px;min-width:0}
.vi-lightbox-stage{width:100%;height:min(72dvh,860px);overflow:hidden;border:1px solid #33363f;border-radius:12px;background:#0b0d12}
.vi-lightbox .vi-modal-actions{padding-top:2px}
.compare-desc{max-width:78ch;margin-bottom:12px}
.vi-char-compare{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,220px),1fr));gap:14px;min-width:0}
.vi-char-compare figure{display:flex;flex-direction:column;gap:8px;min-width:0;margin:0;padding:10px;border:1px solid #33363f;border-radius:14px;background:#17191f}
.vi-char-compare-stage{width:100%;aspect-ratio:4/5;max-height:56vh;overflow:hidden;border:1px solid #2b2e37;border-radius:11px;background:#0b0d12}
.vi-char-compare figcaption{display:flex;flex-direction:column;gap:3px;min-width:0;font-size:12px;line-height:1.45;color:#a4a9b6}
.vi-char-compare figcaption b{font-size:13px;font-weight:650;color:#f4f5f7;overflow-wrap:anywhere}
.vi-char-compare figcaption span{overflow-wrap:anywhere}
.vi-char-compare+.vi-modal-actions{margin-top:14px}
.vi-import{display:flex;flex-direction:column;gap:12px;min-width:0}
.vi-import-list{display:flex;flex-direction:column;gap:10px;margin:0;padding:0;list-style:none}
.vi-import-row{display:flex;flex-direction:column;gap:8px;min-width:0;padding:12px;border:1px solid #33363f;border-radius:13px;background:#17191f}
.vi-import-head{display:flex;align-items:flex-start;justify-content:space-between;gap:6px 10px;flex-wrap:wrap;min-width:0}
.vi-import-head>div{display:flex;align-items:center;gap:6px;flex-wrap:wrap;min-width:0}
.vi-import-head b{font-size:13.5px;font-weight:650;line-height:1.45;color:#f4f5f7;overflow-wrap:anywhere}
.vi-import-views{display:grid;grid-template-columns:repeat(auto-fill,minmax(min(100%,92px),1fr));gap:8px;min-width:0}
.vi-import-view{display:flex;flex-direction:column;gap:4px;min-width:0;margin:0}
.vi-import-thumb{width:100%;aspect-ratio:1/1;overflow:hidden;border:1px solid #2b2e37;border-radius:9px;background:#0b0d12}
.vi-import-view figcaption{font-size:11px;line-height:1.45;color:#a4a9b6;overflow-wrap:anywhere}
.vi-editor-views{display:grid;grid-template-columns:repeat(auto-fill,minmax(min(100%,150px),1fr));gap:10px;min-width:0}
.vi-editor-view{display:flex;flex-direction:column;gap:6px;min-width:0;padding:8px;border:1px solid #2f333c;border-radius:12px;background:#17191f}
.vi-editor-view.chosen{border-color:rgba(98,230,209,.4)}
.vi-editor-view-media{width:100%;aspect-ratio:4/3;overflow:hidden;border:1px solid #2b2e37;border-radius:9px;background:#0b0d12}
.vi-editor-view .vi-field{font-size:11.5px}
.vi-editor-view .vi-field select{min-height:36px;padding:6px 8px;font-size:12px}
.vi-sync-hint{color:#a4a9b6}
.vi-character-origin .vi-facts{margin-top:2px}
.vi-character-origin .vi-facts dd.vi-role-need-cell{display:flex;align-items:center;flex-wrap:wrap;gap:6px;min-width:0}
.vi-btn.small.vi-role-need-btn{min-height:36px;padding:6px 12px;border-radius:10px;font-size:12px;line-height:1.25;white-space:normal;text-align:center;scroll-margin-block:16px}
.vi-role-shots{display:flex;align-items:flex-start;gap:6px 8px;flex-wrap:wrap;min-width:0;font-size:12px;line-height:1.5;color:#a4a9b6}
.vi-role-shots-label{flex:none;font-size:11px;font-weight:600;line-height:1.6;color:#a4a9b6}
.vi-shot-links{display:flex;align-items:center;gap:6px;flex-wrap:wrap;flex:1 1 120px;min-width:0}
.vi-shot-chip{display:inline-flex;align-items:center;justify-content:center;max-width:100%;min-height:34px;padding:5px 12px;border:1px solid rgba(98,230,209,.32);border-radius:9px;background:rgba(98,230,209,.08);color:#8ef0e2;font:inherit;font-size:12px;font-weight:600;line-height:1.3;cursor:pointer;overflow-wrap:anywhere;scroll-margin-block:16px;transition:background .15s,border-color .15s}
.vi-shot-chip:hover{background:rgba(98,230,209,.16);border-color:rgba(98,230,209,.55)}
.vi-shot-chip:focus-visible{outline:2px solid #62e6d1;outline-offset:2px}
.vi-role-need-title{min-width:0;color:#a4a9b6;font-weight:400;overflow-wrap:anywhere}
.vi-character-origin .vi-btn,.vi-voice-match .vi-btn{text-decoration:none;margin-top:2px}
.vi-voice-match .vi-btn.vi-voice-entry{min-height:36px;padding:6px 14px;line-height:1.25;scroll-margin-block:16px}
.vi-voice-match .vi-desc{font-size:12.5px}
.vi-spin{animation:vi-spin .9s linear infinite}
@keyframes vi-spin{to{transform:rotate(360deg)}}
@media(max-width:640px){
 .vi-form-grid.two{grid-template-columns:minmax(0,1fr)}
 .vi-compare-grid{grid-template-columns:minmax(0,1fr)}
 .vi-compare-stage{max-height:38vh}
 .vi-view-grid{grid-template-columns:repeat(auto-fill,minmax(min(100%,92px),1fr))}
 .vi-editor-views{grid-template-columns:repeat(auto-fill,minmax(min(100%,132px),1fr))}
 .vi-field input,.vi-field select,.vi-field textarea{font-size:16px}
 .vi-editor-view .vi-field select,.vi-filter-bar select{font-size:16px}
 .vi-lightbox-stage{height:min(66dvh,720px)}
 .vi-char-compare-stage{max-height:none}
}
@media(max-width:420px){
 .vi-btn{white-space:normal;padding-top:5px;padding-bottom:5px}
 .vi-btn.small{min-height:34px}
 .vi-toolbar{align-items:flex-start}
 .vi-toolbar-actions{width:100%}
 .vi-toolbar-actions .vi-btn{flex:1 1 auto}
 .vi-modal-actions .vi-btn{flex:1 1 120px;min-height:40px}
 .vi-modal-actions .vi-hint{flex:1 1 100%;margin-right:0}
 .vi-filter-bar{grid-template-columns:repeat(auto-fit,minmax(min(100%,92px),1fr))}
 .vi-form-grid.two{grid-template-columns:minmax(0,1fr)}
}
@media(prefers-reduced-motion:reduce){
 .vi-btn,.vi-icon-btn,.vi-title-btn,.vi-need-row,.vi-need-open,.vi-sibling,.vi-zoom-btn,.vi-zoom-float,.vi-candidate-card,.vi-shot-chip{transition:none}
 .vi-spin{animation:none!important}
}
</style>
