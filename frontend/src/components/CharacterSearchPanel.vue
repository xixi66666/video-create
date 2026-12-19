<script setup lang="ts">
import {computed,onUnmounted,ref,watch} from 'vue'
import {useWorkbench} from '../stores/workbench'
import Icon from './Icon.vue'
import type {Asset} from '../lib/domain'
import {CHARACTER_SEARCH_KINDS,MAX_CHARACTER_SEARCH_QUERY,PORTRAIT_USAGE_RESTRICTION,buildCharacterExtractRequest,buildCharacterSearchRequest,buildPortraitAssetMetadata,buildPortraitFetchRequest,findPortraitAssetDuplicate,parseCharacterSearchResponse,parseSpeechJob,previewCharacterSearch,safeCandidateLink,speechVoiceRequest,verifyPortraitImagePayload,type CharacterSearchCandidate,type CharacterSearchKind,type CharacterSearchPreview,type CharacterSearchProvider,type CharacterVoiceJob,type VerifiedPortraitImage} from '../lib/character-library'

interface SearchHandoff {key:string;kind:CharacterSearchKind;query:string;candidate:CharacterSearchCandidate}
const props=defineProps<{query?:string;kind?:CharacterSearchKind}>()
const emit=defineEmits<{select:[candidate:CharacterSearchCandidate];extracted:[role:string];clearSource:[];portraitSaved:[asset:Asset,meta:{sourceUrl:string;license:string;author:string;title:string}]}>()
const store=useWorkbench()

const open=ref(false)
const kindState=ref<CharacterSearchKind>('voice')
const providerState=ref<CharacterSearchProvider>('trusted')
const queryText=ref('')
const preview=ref<CharacterSearchPreview|null>(null)
const previewError=ref('')
const consent=ref(false)
const searching=ref(false)
const searchError=ref('')
const results=ref<CharacterSearchCandidate[]>([])
const note=ref('')
const searched=ref(false)
const selectedCandidate=ref<CharacterSearchCandidate|null>(null)
const candidateKey=ref(-1)
const jobKey=ref(-1)
const extractRole=ref('')
const extractRightsNote=ref('')
const extractVoiceAllowed=ref(false)
const extracting=ref(false)
const extractError=ref('')
const job=ref<CharacterVoiceJob|null>(null)
const jobSource=ref('')
const lastExtractedSource=ref('')
const detachedError=ref('')
const fetchConsent=ref(false)
const fetchingPortrait=ref(false)
const fetchError=ref('')
const fetchedPortrait=ref<VerifiedPortraitImage|null>(null)
const savingPortrait=ref(false)
const saveError=ref('')
const saveWarning=ref('')
const savedPortraitAsset=ref<Asset|null>(null)
let timer:ReturnType<typeof setTimeout>|undefined
let alive=true
let searchToken=0
let contextToken=0
let candidateSerial=0
let fetchToken=0
let applyingHandoff=false
let lastHandoffKey:string|null=null

const previewPayload=computed(()=>preview.value?JSON.stringify(preview.value.request,null,2):'')
const canSearch=computed(()=>!!preview.value&&consent.value&&!searching.value)
const serverReady=computed(()=>store.connection==='server')
const extractBusy=computed(()=>extracting.value||job.value?.status==='queued'||job.value?.status==='running')
const jobMatchesCandidate=computed(()=>!!selectedCandidate.value?.safeUrl&&candidateKey.value>=0&&jobKey.value===candidateKey.value&&!!jobSource.value&&jobSource.value===selectedCandidate.value.safeUrl)
const duplicateExtraction=computed(()=>jobMatchesCandidate.value&&job.value?.status==='done'&&job.value.role===extractRole.value.trim()&&lastExtractedSource.value===selectedCandidate.value?.safeUrl)
const canExtract=computed(()=>!!selectedCandidate.value?.safeUrl&&extractVoiceAllowed.value===true&&!!extractRole.value.trim()&&!!extractRightsNote.value.trim()&&!extractBusy.value&&!duplicateExtraction.value)
const selectedCommons=computed(()=>!!selectedCandidate.value&&typeof selectedCandidate.value.pageId==='number')
const canFetchPortrait=computed(()=>!!selectedCandidate.value&&selectedCommons.value&&fetchConsent.value===true&&!fetchingPortrait.value)
const duplicateAsset=computed(()=>fetchedPortrait.value?findPortraitAssetDuplicate(store.state.assets??[],fetchedPortrait.value.sha256):undefined)
const portraitPreviewSrc=computed(()=>fetchedPortrait.value?`data:${fetchedPortrait.value.mime};base64,${fetchedPortrait.value.imageBase64}`:'')
const canSavePortrait=computed(()=>!!fetchedPortrait.value&&!duplicateAsset.value&&!savedPortraitAsset.value&&!savingPortrait.value&&serverReady.value)
const detachedNotice=computed(()=>{
 if(detachedError.value)return detachedError.value
 if(job.value&&jobSource.value&&!jobMatchesCandidate.value){
  const status=job.value.status==='queued'?'排队中':job.value.status==='running'?'正在提取':job.value.status==='done'?'已完成':'失败'
  return `上一来源（已不再选用）的提取任务：角色 ${job.value.role||'处理中'} · ${status} · ${job.value.message||job.value.id}。状态继续保留，但不会归到当前候选或新来源。`
 }
 if(extracting.value&&!jobMatchesCandidate.value)return '上一来源的提取请求正在提交，状态继续保留，但不会归到当前候选或新来源。'
 return ''
})

function message(error:unknown){return error instanceof Error?error.message:'操作失败，请重试'}
function jobIsActive(){return extracting.value||job.value?.status==='queued'||job.value?.status==='running'}

function resetPortraitFetchState(){
 fetchToken++
 fetchConsent.value=false
 fetchingPortrait.value=false
 fetchError.value=''
 fetchedPortrait.value=null
 saveError.value=''
 saveWarning.value=''
 savedPortraitAsset.value=null
}

function resetSearch(){
 searchToken++
 contextToken++
 preview.value=null
 previewError.value=''
 consent.value=false
 searchError.value=''
 results.value=[]
 note.value=''
 searched.value=false
 selectedCandidate.value=null
 candidateKey.value=-1
 extractRole.value=''
 extractRightsNote.value=''
 extractVoiceAllowed.value=false
 extractError.value=''
 detachedError.value=''
 resetPortraitFetchState()
 if(!jobIsActive()){
  clearJobTimer()
  job.value=null
  jobKey.value=-1
  jobSource.value=''
  lastExtractedSource.value=''
 }
 emit('clearSource')
}

watch(()=>props.query,value=>{
 const next=typeof value==='string'?value:''
 if(queryText.value!==next)queryText.value=next
},{immediate:true})

watch(()=>props.kind,value=>{
 const next=value==='portrait'?'portrait':'voice'
 if(kindState.value!==next)kindState.value=next
 if(next!=='portrait'&&providerState.value==='commons')providerState.value='trusted'
},{immediate:true})

watch([queryText,kindState],()=>{if(applyingHandoff)return;resetSearch()},{flush:'sync'})
watch(kindState,value=>{if(applyingHandoff)return;if(value!=='portrait'&&providerState.value==='commons')providerState.value='trusted'},{flush:'sync'})
watch(providerState,()=>{if(applyingHandoff)return;resetSearch()},{flush:'sync'})

function applyHandoff(handoff:SearchHandoff|null){
 if(!handoff||!handoff.key){
  if(lastHandoffKey!==null){
   lastHandoffKey=null
   resetSearch()
   open.value=false
  }
  return
 }
 if(handoff.key===lastHandoffKey)return
 lastHandoffKey=handoff.key
 const kind:CharacterSearchKind=handoff.kind==='portrait'?'portrait':'voice'
 const candidate=handoff.candidate
 const safeUrl=candidate&&typeof candidate.safeUrl==='string'?safeCandidateLink(candidate.safeUrl):''
 if(!candidate||!safeUrl){
  resetSearch()
  searchError.value='准备队列候选缺少安全来源链接，已清除且不能选用'
  return
 }
 const safeCandidate:CharacterSearchCandidate={
  ...candidate,
  title:typeof candidate.title==='string'&&candidate.title.trim()?candidate.title.trim():'未命名来源',
  url:safeUrl,
  safeUrl,
 }
 const query=typeof handoff.query==='string'?handoff.query.trim().slice(0,MAX_CHARACTER_SEARCH_QUERY):''
 resetSearch()
 applyingHandoff=true
 try{
  kindState.value=kind
  providerState.value=kind==='portrait'&&typeof safeCandidate.pageId==='number'?'commons':'trusted'
  queryText.value=query
 }finally{applyingHandoff=false}
 open.value=true
 results.value=[safeCandidate]
 note.value='已从整部作品准备队列转入该候选，未重新发起检索；请核对来源页、许可与署名，并在下方单独确认取图、提取或保存。'
 searched.value=true
 preview.value=null
 previewError.value=''
 selectCandidate(safeCandidate)
}

defineExpose({applyHandoff})

function makePreview(){
 previewError.value=''
 try{
  preview.value=previewCharacterSearch(queryText.value,kindState.value,providerState.value)
  consent.value=false
 }catch(error){preview.value=null;previewError.value=message(error)}
}

async function search(){
 if(searching.value)return
 searchError.value=''
 let request
 try{request=buildCharacterSearchRequest({query:queryText.value,kind:kindState.value,confirmed:consent.value,provider:providerState.value})}
 catch(error){searchError.value=message(error);return}
 if(!preview.value||preview.value.request.query!==request.query||preview.value.request.kind!==request.kind||preview.value.request.provider!==request.provider){searchError.value='检索条件已变化，请先重新预览并确认';return}
 const token=++searchToken
 searching.value=true
 try{
  const outcome=parseCharacterSearchResponse(await speechVoiceRequest(request))
  if(token!==searchToken)return
  results.value=outcome.results
  note.value=outcome.note
  searched.value=true
 }catch(error){if(token!==searchToken)return;searchError.value=message(error);results.value=[];note.value='';searched.value=false}
 finally{searching.value=false}
}

function selectCandidate(candidate:CharacterSearchCandidate){
 if(!candidate.safeUrl){searchError.value='来源链接含敏感参数、片段或不安全，已隐藏，不能选用或保存';return}
 if(!selectedCandidate.value||selectedCandidate.value.safeUrl!==candidate.safeUrl){
  contextToken++
  candidateKey.value=++candidateSerial
  extractRole.value=''
  extractRightsNote.value=''
  extractVoiceAllowed.value=false
  extractError.value=''
  detachedError.value=''
  resetPortraitFetchState()
  if(job.value&&!jobIsActive()){
   clearJobTimer()
   job.value=null
   jobKey.value=-1
   jobSource.value=''
  }
 }
 selectedCandidate.value=candidate
 searchError.value=''
 emit('select',candidate)
}

function clearJobTimer(){if(timer!==undefined){clearTimeout(timer);timer=undefined}}

function handleJob(next:CharacterVoiceJob){
 job.value=next
 if(next.status==='done'){extracting.value=false;extractError.value='';lastExtractedSource.value=jobSource.value;emit('extracted',next.role)}
 else if(next.status==='failed'){extracting.value=false}
 else{clearJobTimer();if(alive)timer=setTimeout(()=>{void pollJob(next.id)},1800)}
}

async function pollJob(id:string){
 if(!alive)return
 try{
  const next=parseSpeechJob(await speechVoiceRequest({action:'job',id}))
  if(!alive)return
  if(next.status==='done'||next.status==='failed')handleJob(next)
  else{job.value=next;clearJobTimer();timer=setTimeout(()=>{void pollJob(id)},1800)}
 }catch(error){
  if(!alive)return
  const matched=jobMatchesCandidate.value
  const text=`任务状态不可用：${message(error)}。请稍后刷新声音库确认结果，不要立即重复提交。`
  extracting.value=false
  job.value=null
  jobKey.value=-1
  jobSource.value=''
  if(matched)extractError.value=text
  else detachedError.value=`上一来源提取${text}`
 }
}

async function startExtract(){
 if(extractBusy.value)return
 extractError.value=''
 detachedError.value=''
 const candidate=selectedCandidate.value
 if(!candidate){extractError.value='请先选择来源候选';return}
 let request
 try{request=buildCharacterExtractRequest({role:extractRole.value,source:candidate.safeUrl||candidate.url,rightsNote:extractRightsNote.value,voiceAllowed:extractVoiceAllowed.value})}
 catch(error){extractError.value=message(error);return}
 const context=contextToken
 const source=candidate.safeUrl||candidate.url
 jobSource.value=source
 jobKey.value=candidateKey.value
 extracting.value=true
 job.value=null
 try{handleJob(parseSpeechJob(await speechVoiceRequest(request)))}
 catch(error){
  extracting.value=false
  if(context===contextToken&&selectedCandidate.value?.safeUrl===source)extractError.value=message(error)
  else{jobSource.value='';detachedError.value=`上一来源提取请求失败：${message(error)}`}
 }
}

async function startPortraitFetch(){
 if(fetchingPortrait.value)return
 fetchError.value=''
 saveError.value=''
 saveWarning.value=''
 const candidate=selectedCandidate.value
 if(!candidate||!selectedCommons.value){fetchError.value='请先选择 Commons 图片候选';return}
 let request
 try{request=buildPortraitFetchRequest({pageId:candidate.pageId,confirmed:fetchConsent.value})}
 catch(error){fetchError.value=message(error);return}
 const token=++fetchToken
 fetchingPortrait.value=true
 fetchedPortrait.value=null
 savedPortraitAsset.value=null
 try{
  const data=await speechVoiceRequest(request)
  if(token!==fetchToken)return
  const verified=await verifyPortraitImagePayload(data)
  if(token!==fetchToken)return
  fetchedPortrait.value=verified
 }catch(error){if(token!==fetchToken)return;fetchedPortrait.value=null;fetchError.value=message(error)}
 finally{if(token===fetchToken)fetchingPortrait.value=false}
}

async function savePortraitAsset(){
 if(savingPortrait.value)return
 saveError.value=''
 saveWarning.value=''
 const portrait=fetchedPortrait.value
 if(!portrait){saveError.value='请先获取并核对公开图片';return}
 if(!serverReady.value){saveError.value='远端数据库未连接，不能保存素材；不会改用浏览器本地存储。';return}
 const duplicate=findPortraitAssetDuplicate(store.state.assets??[],portrait.sha256)
 if(duplicate){saveError.value=`素材库中已存在相同内容（${duplicate.name}），不重复保存`;return}
 const saveContext=contextToken
 const saveSearchToken=searchToken
 const saveFetchToken=fetchToken
 const savePageId=selectedCandidate.value?.pageId
 const isCurrent=()=>alive&&contextToken===saveContext&&searchToken===saveSearchToken&&fetchToken===saveFetchToken
 savingPortrait.value=true
 try{
  const meta=buildPortraitAssetMetadata({title:portrait.title,sourceUrl:portrait.sourceUrl,license:portrait.license,author:portrait.author,mime:portrait.mime,pageId:savePageId})
  const bytes=new Uint8Array(portrait.bytes)
  const file=new File([bytes.buffer.slice(bytes.byteOffset,bytes.byteOffset+bytes.byteLength) as ArrayBuffer],meta.name,{type:portrait.mime})
  const asset=await store.addAsset(file,'',meta.source)
  if(!asset){if(isCurrent())saveError.value='素材保存失败，未写入远端数据库。请查看页面提示后重试。';return}
  let metadataSaved=true
  try{
   metadataSaved=await store.command({type:'UPDATE_ASSET_METADATA',payload:{assetId:asset.id,tags:meta.tags,rightsStatus:'PENDING',rightsNote:meta.rightsNote}},'公开图片素材已保存，来源与许可信息已记录')
  }catch{metadataSaved=false}
  if(!isCurrent())return
  const savedAsset=(store.state.assets??[]).find(item=>item.id===asset.id)??asset
  savedPortraitAsset.value=savedAsset
  emit('portraitSaved',savedAsset,{sourceUrl:portrait.sourceUrl,license:portrait.license,author:portrait.author,title:portrait.title})
  if(!metadataSaved)saveWarning.value='素材已保存，但来源与许可标签未写入；来源信息已保留在素材来源字段中，请在素材库中补全标签与授权说明。'
 }catch(error){if(isCurrent())saveError.value=message(error)}
 finally{savingPortrait.value=false}
}

onUnmounted(()=>{alive=false;fetchToken++;clearJobTimer()})
</script>
<template>
<section class="character-search">
 <div class="character-search-head">
  <div class="character-search-title">
   <span class="character-search-icon" aria-hidden="true"><Icon name="Search" :size="18"/></span>
   <div class="character-search-title-copy">
    <h3>来源搜索</h3>
    <p>搜索默认关闭；仅在预览检索内容并明确同意后才会提交，用于查找声音或肖像来源候选。肖像检索可显式选择 Wikimedia Commons 免费公开图片来源。</p>
   </div>
  </div>
  <button type="button" class="btn character-search-toggle" :aria-expanded="open" @click="open=!open"><Icon name="Search" :size="14"/>{{open?'收起来源搜索':'打开来源搜索'}}</button>
 </div>
 <p v-if="!open&&query" class="character-search-prefill muted small">已预填检索词，搜索默认关闭；点击打开并确认后才会提交。</p>
 <div v-if="open" class="character-search-body">
  <div class="character-search-fields">
   <label>检索类型<select v-model="kindState" aria-label="检索类型" :disabled="searching"><option v-for="item in CHARACTER_SEARCH_KINDS" :key="item.id" :value="item.id">{{item.label}}</option></select></label>
   <label>检索来源<select v-model="providerState" aria-label="检索来源" :disabled="searching">
    <option value="trusted">可信研究服务（现有）</option>
    <option value="commons" :disabled="kindState!=='portrait'">Wikimedia Commons 免费公开图片（免费来源）</option>
   </select><small>Commons 仅支持肖像检索；需明确选择后才会使用免费公开图片来源，返回来源页、许可与作者。</small></label>
   <label class="character-search-query">检索词<input v-model="queryText" maxlength="300" placeholder="例如：温柔青年女声 或 古风青年男性肖像" aria-label="检索词" :disabled="searching"><small>最多 300 字；不要填写隐私信息或未获授权的个人资料。</small></label>
    <button type="button" class="btn character-preview-trigger" :disabled="searching" @click="makePreview"><Icon name="Search" :size="14"/>预览检索请求</button>
  </div>
  <p v-if="previewError" class="character-alert" role="alert">{{previewError}}</p>
  <div v-if="preview" class="character-preview-box">
   <b>即将提交到 POST /api/v1/speech/voice</b>
   <pre>{{previewPayload}}</pre>
   <p v-if="preview.request.provider==='commons'">已选择 Wikimedia Commons 免费公开图片源：搜索只返回候选来源页、许可与作者，不会自动下载图片；选择候选后仍需单独确认才会取图。</p>
   <p v-else>提交后由服务端在已启用的可信研究服务中检索，只返回公开来源候选；不会自动下载、提取或发送到其他服务。未启用研究服务时会明确失败，不会伪造结果。</p>
   <label class="character-check"><input v-model="consent" type="checkbox"> 我确认由我主动发起本次外部素材搜索，并同意提交上述检索词</label>
   <div class="character-actions">
    <button type="button" class="btn primary" :disabled="!canSearch" @click="search"><Icon name="Search" :size="14"/>{{searching?'搜索中…':'确认搜索'}}</button>
    <span class="muted small">不勾选确认不会发送请求。</span>
   </div>
  </div>
  <p v-if="searchError" class="character-alert" role="alert">{{searchError}}</p>
  <p v-if="searching" class="muted small" role="status">正在请求素材来源搜索服务，请稍候…</p>
  <div v-if="searched&&!searching" class="character-results">
   <p v-if="note" class="character-note"><Icon name="Info" :size="14"/><span>{{note}}</span></p>
   <p v-if="!results.length" class="muted small">没有返回可用候选。请检查搜索服务或 Commons 开关配置，或更换检索词后再试。</p>
   <div v-else class="character-result-list">
    <article v-for="(candidate,index) in results" :key="candidate.safeUrl||index" class="character-result">
     <div class="character-result-main">
      <b>{{candidate.title}}</b>
      <p v-if="candidate.snippet">{{candidate.snippet}}</p>
      <div v-if="candidate.license||candidate.author||candidate.pageId" class="character-result-tags">
       <span v-if="candidate.license" class="badge success">许可：{{candidate.license}}</span>
       <span v-if="candidate.author" class="character-result-author">署名：{{candidate.author}}</span>
       <span v-if="candidate.pageId" class="muted small">Commons #{{candidate.pageId}}</span>
      </div>
      <a v-if="candidate.safeUrl" :href="candidate.safeUrl" target="_blank" rel="noopener noreferrer" class="text-link"><Icon name="ExternalLink" :size="13"/>打开来源网页</a>
      <span v-else class="character-unsafe"><Icon name="AlertCircle" :size="13"/>链接含临时敏感参数、片段或不安全，已隐藏，不可选用。</span>
     </div>
     <button type="button" class="btn character-result-select" :disabled="!candidate.safeUrl" @click="selectCandidate(candidate)">{{selectedCandidate?.safeUrl===candidate.safeUrl?'已选用为来源':'选用为来源'}}</button>
    </article>
   </div>
  </div>
  <div v-if="detachedNotice" :class="['character-job','character-detached',{failed:!!detachedError}]" :role="detachedError?'alert':'status'">
   <Icon :name="detachedError||job?.status==='failed'?'AlertCircle':job?.status==='done'?'CheckCircle2':'Clock3'" :size="15"/>
   <span>{{detachedNotice}}</span>
  </div>
  <div v-if="selectedCandidate" class="character-extract">
   <template v-if="selectedCommons">
    <h4><Icon name="Images" :size="15"/>Commons 免费公开图片获取</h4>
    <p class="character-selected-source">来源页：<span>{{selectedCandidate.safeUrl}}</span></p>
    <p class="muted small">已选择 Wikimedia Commons 免费公开图片。取图前需再次明确确认；服务端会重新核实文件、许可、类型与大小，仅支持 JPEG/PNG 且不超过 2 MB，只取允许许可的公开图片。不会自动授权声音克隆或肖像复用，也不会自动提交生成。</p>
    <dl class="character-commons-meta">
     <div><dt>标题</dt><dd>{{selectedCandidate.title}}</dd></div>
     <div><dt>许可</dt><dd>{{selectedCandidate.license||'未注明'}}</dd></div>
     <div><dt>署名</dt><dd>{{selectedCandidate.author||'未注明'}}</dd></div>
     <div v-if="selectedCandidate.pageId"><dt>文件编号</dt><dd>{{selectedCandidate.pageId}}</dd></div>
    </dl>
    <label class="character-check"><input v-model="fetchConsent" type="checkbox" :disabled="fetchingPortrait||!!fetchedPortrait"> 我确认由我主动获取该 Wikimedia Commons 公开图片，并在浏览器核对 SHA-256；不自动申请授权或提交生成</label>
    <p v-if="fetchError" class="character-alert" role="alert">{{fetchError}}</p>
    <div class="character-actions">
     <button type="button" class="btn primary" :disabled="!canFetchPortrait" @click="startPortraitFetch"><Icon name="Download" :size="14"/>{{fetchingPortrait?'正在获取并核对…':fetchedPortrait?'已获取并核对':'确认获取公开图片'}}</button>
     <span class="muted small">未勾选确认或未选择 Commons 候选时不会发送取图请求。</span>
    </div>
    <template v-if="fetchedPortrait">
     <div class="character-fetched">
      <img :src="portraitPreviewSrc" class="character-fetched-image" :alt="fetchedPortrait.title">
      <div class="character-fetched-copy">
       <b>{{fetchedPortrait.title}}</b>
       <p>来源页：<a :href="fetchedPortrait.sourceUrl" target="_blank" rel="noopener noreferrer" class="text-link"><Icon name="ExternalLink" :size="12"/>打开来源页</a> <span class="character-fetched-url">{{fetchedPortrait.sourceUrl}}</span></p>
       <p>许可：{{fetchedPortrait.license}} · 署名：{{fetchedPortrait.author}}</p>
       <p class="small">类型：{{fetchedPortrait.mime}} · {{(fetchedPortrait.bytes.length/1024).toFixed(1)}} KB（上限 2 MB）</p>
       <p class="character-hash">浏览器 SHA-256 核对：<code>{{fetchedPortrait.sha256}}</code><span class="badge success">哈希一致</span></p>
       <p class="muted small">{{PORTRAIT_USAGE_RESTRICTION}}</p>
      </div>
     </div>
     <p v-if="!serverReady" class="character-alert" role="alert">远端数据库未连接，不能保存素材；不会改用浏览器本地存储。</p>
     <p v-if="duplicateAsset&&savedPortraitAsset?.id!==duplicateAsset.id" class="character-note"><Icon name="Info" :size="14"/><span>素材库中已存在相同内容（{{duplicateAsset.name}} · {{duplicateAsset.id}}，SHA-256 相同），不重复保存。可直接在人物档案五视图选图中使用已有素材。</span></p>
     <p v-if="saveError" class="character-alert" role="alert">{{saveError}}</p>
     <p v-if="saveWarning" class="character-note"><Icon name="Info" :size="14"/><span>{{saveWarning}}</span></p>
     <p v-if="savedPortraitAsset" class="character-success"><Icon name="CheckCircle2" :size="14"/>已保存为素材「{{savedPortraitAsset.name}}」（{{savedPortraitAsset.id}}），保留来源页、许可与署名信息；未自动开启声音克隆或肖像复用授权。可在人物档案五视图选图中选用。</p>
     <div class="character-actions">
      <button type="button" class="btn primary" :disabled="!canSavePortrait" @click="savePortraitAsset"><Icon name="Save" :size="14"/>{{savingPortrait?'保存中…':savedPortraitAsset?'已保存':duplicateAsset?'已存在相同素材':'保存为素材'}}</button>
      <span class="muted small">只有明确点击才会通过 store.addAsset 保存到远端素材库；不会自动授权克隆或肖像，也不会自动提交生成。</span>
     </div>
    </template>
   </template>
   <template v-else>
    <h4><Icon name="ShieldCheck" :size="15"/>来源草稿与授权提取</h4>
    <p class="character-selected-source">已保存来源到草稿：<span>{{selectedCandidate.safeUrl}}</span></p>
    <p class="muted small">仅支持服务端允许列表中的公开 HTTPS 音视频直链；其他网页仅作为候选，不会被下载。授权提取只会创建声音提取任务，不会自动合成或对外发送。</p>
    <p v-if="extractBusy&&!jobMatchesCandidate" class="muted small">上一来源的提取任务仍在进行，完毕后才能对当前候选发起提取；该任务状态会保留，但不会归到当前候选。</p>
    <label>新声音角色编号<span class="required">*</span><input v-model="extractRole" maxlength="32" placeholder="例如 gentle_narrator" :disabled="extractBusy" aria-label="提取声音角色编号"><small>3–32 位小写字母、数字或下划线，以字母开头；不能与已有角色重复。</small></label>
    <label>授权说明<span class="required">*</span><textarea v-model="extractRightsNote" rows="3" maxlength="1000" placeholder="例如：已获得原声作者授权，仅用于本项目声音角色提取与制作" :disabled="extractBusy" aria-label="提取授权说明"/></label>
    <label class="character-check"><input v-model="extractVoiceAllowed" type="checkbox" :disabled="extractBusy"> 我确认已获得该来源合法用于声音角色提取与克隆的授权（voiceAllowed）</label>
    <p v-if="extractError||(jobMatchesCandidate&&job?.status==='failed')" class="character-alert" role="alert">{{extractError||job?.message}}</p>
    <div v-if="jobMatchesCandidate&&job&&job.status!=='failed'" class="character-job" role="status">
     <Icon :name="job.status==='done'?'CheckCircle2':'Clock3'" :size="15"/>
     <span>{{job.status==='queued'?'提取任务排队中':job.status==='running'?'正在提取声音，较长素材可能需要几分钟':'提取任务已完成'}} · {{job.message||job.id}}</span>
    </div>
    <p v-if="jobMatchesCandidate&&job?.status==='done'" class="character-success"><Icon name="CheckCircle2" :size="14"/>声音角色 {{job.role}} 已创建。请到配音工作台试听候选并选定参考版本后再绑定人物档案；本页只绑定声音库中真实已选版本。</p>
    <p v-if="duplicateExtraction" class="muted small">该来源已成功提取角色 {{job?.role}}；为避免重复创建，同一来源和角色编号不会重复提交。如需新角色请修改角色编号或更换来源。</p>
    <div class="character-actions">
     <button type="button" class="btn primary" :disabled="!canExtract" @click="startExtract"><Icon name="AudioLines" :size="14"/>{{extractBusy?(jobMatchesCandidate?'提取处理中…':'上一任务处理中…'):duplicateExtraction?'已提取完成':'授权提取声音'}}</button>
     <span class="muted small">未勾选授权或未填写授权说明时不会发起提取；处理中禁止重复提交。</span>
    </div>
   </template>
  </div>
 </div>
</section>
</template>
<style scoped>
.character-search{--cs-ink:var(--ink,#18213D);--cs-muted:var(--muted,#596781);--cs-line:var(--line,#DFE5F0);--cs-accent:var(--accent,#5146E5);--cs-soft:var(--soft,#EEEDFF);min-width:0;max-width:100%;margin-bottom:22px;overflow:hidden;border:1px solid var(--cs-line);border-radius:14px;background:#fff;color:var(--cs-ink)}
.character-search-head{display:flex;align-items:flex-start;justify-content:space-between;gap:14px 18px;flex-wrap:wrap;min-width:0;padding:18px 20px;background:#18213D;color:#fff}
.character-search-title{display:flex;flex:1 1 320px;align-items:flex-start;gap:12px;min-width:0}
.character-search-icon{display:grid;place-items:center;width:38px;height:38px;flex:none;border-radius:11px;background:rgba(255,255,255,.1);color:#C9C5FF;box-shadow:inset 0 0 0 1px rgba(255,255,255,.08)}
.character-search-title-copy{flex:1;min-width:0}
.character-search-title h3{display:block;margin:0 0 4px;font-size:18px;font-weight:650;line-height:1.35;letter-spacing:-.01em;color:#fff}
.character-search-title p{margin:0;max-width:78ch;font-size:12.5px;line-height:1.7;color:#BEC8E0;overflow-wrap:anywhere}
.character-search .character-search-head .character-search-toggle{display:inline-flex;align-items:center;justify-content:center;gap:7px;flex:none;min-height:40px;padding:0 14px;border:1px solid rgba(255,255,255,.24);border-radius:10px;background:#fff;color:#18213D;font:inherit;font-size:14px;font-weight:650;line-height:1.3;white-space:nowrap;cursor:pointer;box-sizing:border-box;transition:background .15s,border-color .15s}
.character-search-toggle svg{color:#5146E5}
.character-search .character-search-head .character-search-toggle:hover:not(:disabled){border-color:#D5D1FB;background:#F3F2FF}
.character-search .character-search-head .character-search-toggle:focus-visible{outline:2px solid #B9B4FF;outline-offset:2px}
.character-search-prefill{margin:0;padding:12px 20px;border-top:1px solid #EEF1F6;background:#fff;font-size:13px;line-height:1.65;color:var(--cs-muted)}
.character-search-body{display:flex;flex-direction:column;gap:16px;min-width:0;padding:18px 20px 20px;background:#fff}
.character-search-fields{display:grid;grid-template-columns:minmax(130px,.72fr) minmax(170px,1fr) minmax(230px,1.5fr) auto;gap:12px;align-items:start;min-width:0}
.character-search-fields label{display:flex;flex-direction:column;gap:6px;min-width:0;margin:0;font-size:14px;font-weight:600;line-height:1.45;color:#33405B}
.character-search-fields .character-search-query{min-width:0}
.character-search-fields label>small,.character-extract label>small{display:block;margin:0;font-size:12px;font-weight:400;line-height:1.65;color:#69758C;overflow-wrap:anywhere}
.character-search-fields select,.character-search-fields input,.character-extract input,.character-extract textarea{display:block;width:100%;min-width:0;max-width:100%;min-height:42px;margin:0;padding:9px 12px;border:1px solid var(--cs-line);border-radius:10px;background:#fff;color:var(--cs-ink);font:inherit;font-size:14px;font-weight:400;line-height:1.5;box-sizing:border-box;transition:border-color .15s,box-shadow .15s}
.character-search-fields input::placeholder,.character-extract input::placeholder,.character-extract textarea::placeholder{color:#8B94A7}
.character-search-fields select:focus-visible,.character-search-fields input:focus-visible,.character-extract input:focus-visible,.character-extract textarea:focus-visible{outline:none;border-color:var(--cs-accent);box-shadow:0 0 0 3px rgba(81,70,229,.15)}
.character-search-fields select:disabled,.character-search-fields input:disabled,.character-extract input:disabled,.character-extract textarea:disabled{background:#F4F6FA;color:#8A93A7;cursor:not-allowed}
.character-extract textarea{min-height:92px;resize:vertical;line-height:1.65}
.character-search .btn{display:inline-flex;align-items:center;justify-content:center;gap:6px;min-height:40px;padding:0 14px;border:1px solid var(--cs-line);border-radius:10px;background:#fff;color:#35415C;font:inherit;font-size:14px;font-weight:600;line-height:1.3;white-space:nowrap;cursor:pointer;box-sizing:border-box;transition:background .15s,border-color .15s,box-shadow .15s}
.character-search .btn:hover:not(:disabled){border-color:#C5CCDE;background:#F5F7FB}
.character-search .btn.primary{border-color:var(--cs-accent);background:var(--cs-accent);color:#fff;box-shadow:0 4px 12px rgba(81,70,229,.18)}
.character-search .btn.primary:hover:not(:disabled){border-color:#4338D1;background:#4338D1}
.character-search .btn:disabled{opacity:.48;cursor:not-allowed;box-shadow:none}
.character-search .btn:focus-visible{outline:2px solid var(--cs-accent);outline-offset:2px}
.character-search .character-search-fields .character-preview-trigger{align-self:start;justify-self:start;min-height:42px;margin-top:25px}
.character-preview-box{display:flex;flex-direction:column;gap:12px;min-width:0;padding:16px;border:1px solid #D7D3FA;border-radius:12px;background:#F6F5FF}
.character-preview-box b{font-size:14px;font-weight:650;line-height:1.5;color:#2F3675;overflow-wrap:anywhere}
.character-preview-box p{margin:0;font-size:13px;line-height:1.7;color:#525F7A;overflow-wrap:anywhere}
.character-preview-box pre{max-width:100%;margin:0;padding:12px 14px;overflow:auto;border:1px solid rgba(255,255,255,.08);border-radius:10px;background:#18213D;color:#E7ECFA;font-family:ui-monospace,SFMono-Regular,Consolas,monospace;font-size:12px;line-height:1.65;white-space:pre-wrap;overflow-wrap:anywhere}
.character-check{display:flex!important;flex-direction:row!important;align-items:flex-start;gap:9px;min-width:0;margin:0;padding:10px 12px;border:1px solid var(--cs-line);border-radius:10px;background:#fff;font-size:14px;font-weight:400;line-height:1.65;color:#3F4B64;cursor:pointer;overflow-wrap:anywhere}
.character-check input{width:17px;height:17px;min-height:17px;margin:2px 0 0!important;flex:none;accent-color:var(--cs-accent)}
.character-check:has(input:checked){border-color:#C5BFF6;background:#F7F6FF}
.character-actions{display:flex;align-items:center;gap:10px;flex-wrap:wrap;min-width:0}
.character-results{display:flex;flex-direction:column;gap:12px;min-width:0}
.character-note{display:flex;align-items:flex-start;gap:8px;margin:0;padding:10px 12px;border:1px solid #E3E8F3;border-radius:10px;background:#F7F8FC;color:#5A6680;font-size:13px;line-height:1.65;overflow-wrap:anywhere}
.character-note>svg{margin-top:2px;flex:none;color:var(--cs-accent)}
.character-search-body .muted.small{font-size:12px;line-height:1.7}
.character-result-list{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:12px;min-width:0}
.character-result{display:flex;align-items:flex-start;justify-content:space-between;gap:12px;min-width:0;padding:14px;border:1px solid #E6EAF3;border-radius:12px;background:#FAFBFE;transition:border-color .15s,background .15s}
.character-result:hover{border-color:#D2D9EA;background:#fff}
.character-result-main{display:flex;flex:1;flex-direction:column;gap:7px;min-width:0}
.character-result-main b{font-size:14px;font-weight:650;line-height:1.5;color:var(--cs-ink);overflow-wrap:anywhere}
.character-result-main p{margin:0;font-size:13px;line-height:1.65;color:#5E6A82;overflow-wrap:anywhere;display:-webkit-box;-webkit-line-clamp:3;-webkit-box-orient:vertical;overflow:hidden}
.character-result-tags{display:flex;align-items:center;gap:6px;flex-wrap:wrap;min-width:0}
.character-result-tags .badge{font-size:12px;line-height:1.45;padding:3px 8px;border-radius:6px}
.character-result-author{font-size:12px;line-height:1.5;color:#5D6980;overflow-wrap:anywhere}
.character-result-main .text-link{display:inline-flex;align-items:center;gap:5px;font-size:13px;font-weight:600;color:var(--cs-accent);text-decoration:none}
.character-result-main .text-link:hover{text-decoration:underline}
.character-result-main .text-link:focus-visible{outline:2px solid var(--cs-accent);outline-offset:2px;border-radius:5px}
.character-unsafe{display:inline-flex;align-items:flex-start;gap:5px;font-size:12px;line-height:1.6;color:#8B5B22;overflow-wrap:anywhere}
.character-unsafe svg{margin-top:2px;flex:none}
.character-search .character-result-select{flex:none;min-height:38px}
.character-detached{display:flex;align-items:flex-start;gap:8px;min-width:0;margin:0;padding:10px 12px;border:1px solid #E3E8F3;border-radius:10px;background:#F7F8FC;color:#54617B;font-size:13px;line-height:1.65;overflow-wrap:anywhere}
.character-detached svg{margin-top:2px;flex:none}
.character-detached.failed{border-color:#F4D4CB;background:#FDF3EF;color:#963A29}
.character-extract{display:flex;flex-direction:column;gap:13px;min-width:0;padding:16px;border:1px solid var(--cs-line);border-radius:14px;background:#FAFBFE}
.character-extract h4{display:flex;align-items:center;gap:8px;margin:0;font-size:15px;font-weight:650;line-height:1.45;color:var(--cs-ink)}
.character-extract h4 svg{color:var(--cs-accent)}
.character-extract>label:not(.character-check){display:flex;flex-direction:column;gap:6px;min-width:0;margin:0;font-size:14px;font-weight:600;line-height:1.45;color:#33405B}
.character-extract .required{margin-left:2px;color:#B23E2B}
.character-extract .character-check{background:#fff}
.character-selected-source{margin:0;font-size:13px;line-height:1.65;color:#4C5872;overflow-wrap:anywhere}
.character-selected-source span{font-family:ui-monospace,SFMono-Regular,Consolas,monospace;font-size:12px;color:#2E3B56;overflow-wrap:anywhere;word-break:break-all}
.character-commons-meta{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px;margin:0;min-width:0}
.character-commons-meta>div{display:flex;gap:8px;min-width:0;padding:8px 10px;border:1px solid #E6EAF3;border-radius:9px;background:#fff;font-size:13px;line-height:1.6}
.character-commons-meta dt{flex:none;width:58px;color:#78839A;font-size:12px;font-weight:600}
.character-commons-meta dd{flex:1;min-width:0;margin:0;color:#35425D;overflow-wrap:anywhere}
.character-fetched{display:flex;align-items:flex-start;gap:14px;min-width:0;padding:12px;border:1px solid #D7E5DF;border-radius:12px;background:#fff}
.character-fetched-image{width:156px;max-width:100%;max-height:200px;flex:none;object-fit:contain;border:1px solid #E4E9F1;border-radius:10px;background:#F1F4F9}
.character-fetched-copy{display:flex;flex:1;flex-direction:column;gap:6px;min-width:0}
.character-fetched-copy>b{font-size:14px;font-weight:650;line-height:1.5;color:var(--cs-ink);overflow-wrap:anywhere}
.character-fetched-copy p{margin:0;font-size:12px;line-height:1.65;color:#57647D;overflow-wrap:anywhere}
.character-fetched-url{font-family:ui-monospace,SFMono-Regular,Consolas,monospace;font-size:12px;color:#6B778D;overflow-wrap:anywhere;word-break:break-all}
.character-hash{display:flex;align-items:center;gap:6px;flex-wrap:wrap;min-width:0}
.character-hash code{padding:2px 6px;border-radius:6px;background:#F0F3F8;color:#34415C;font-family:ui-monospace,SFMono-Regular,Consolas,monospace;font-size:12px;overflow-wrap:anywhere;word-break:break-all}
.character-alert{margin:0;padding:10px 12px;border:1px solid #F4D4CB;border-radius:10px;background:#FDF3EF;color:#963A29;font-size:13px;line-height:1.65;overflow-wrap:anywhere}
.character-success{display:flex;align-items:flex-start;gap:7px;margin:0;padding:10px 12px;border:1px solid #C9E6DB;border-radius:10px;background:#F1FAF6;color:#24624E;font-size:13px;line-height:1.65;overflow-wrap:anywhere}
.character-success svg,.character-job svg{margin-top:2px;flex:none}
.character-job{display:flex;align-items:flex-start;gap:7px;min-width:0;margin:0;font-size:13px;line-height:1.65;color:#55627B;overflow-wrap:anywhere}
@media(max-width:880px){
 .character-search-fields{grid-template-columns:repeat(2,minmax(0,1fr))}
 .character-search-fields .character-search-query{grid-column:1/-1}
 .character-search .character-search-fields .character-preview-trigger{grid-column:1/-1;justify-self:start;margin-top:0}
 .character-result-list{grid-template-columns:minmax(0,1fr)}
}
@media(max-width:700px){
 .character-search-head{padding:16px}
 .character-search-title{flex-basis:100%}
 .character-search-icon{width:34px;height:34px}
 .character-search-title h3{font-size:17px}
 .character-search .character-search-head .character-search-toggle{width:100%;min-height:44px}
 .character-search-prefill{padding:12px 16px}
 .character-search-body{gap:14px;padding:16px}
 .character-search-fields{grid-template-columns:minmax(0,1fr);gap:12px}
 .character-search-fields .character-search-query{grid-column:auto}
 .character-search .character-search-fields .character-preview-trigger{grid-column:auto;justify-self:stretch;width:100%;min-height:44px}
 .character-search-fields select,.character-search-fields input,.character-extract input,.character-extract textarea{font-size:16px;min-height:44px}
 .character-preview-box{padding:14px}
 .character-result{flex-direction:column}
 .character-search .character-result-select{width:100%;min-height:44px}
 .character-commons-meta{grid-template-columns:minmax(0,1fr)}
 .character-fetched{flex-direction:column}
 .character-fetched-image{width:100%;max-height:240px}
 .character-actions{align-items:stretch;flex-direction:column}
 .character-actions .btn{width:100%;min-height:44px}
 .character-extract{padding:14px}
 .character-check{min-height:44px}
}
@media(max-width:420px){
 .character-search-title{gap:9px}
 .character-result{padding:12px}
 .character-commons-meta>div{padding:8px}
 .character-search-body{padding:14px}
}
@media(prefers-reduced-motion:reduce){
 .character-result,.character-search .btn,.character-search-fields select,.character-search-fields input,.character-extract input,.character-extract textarea{transition:none}
}
</style>
