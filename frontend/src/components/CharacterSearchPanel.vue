<script setup lang="ts">
import {computed,onUnmounted,ref,watch} from 'vue'
import {useWorkbench} from '../stores/workbench'
import Icon from './Icon.vue'
import type {Asset} from '../lib/domain'
import {CHARACTER_SEARCH_KINDS,PORTRAIT_USAGE_RESTRICTION,buildCharacterExtractRequest,buildCharacterSearchRequest,buildPortraitAssetMetadata,buildPortraitFetchRequest,findPortraitAssetDuplicate,parseCharacterSearchResponse,parseSpeechJob,previewCharacterSearch,speechVoiceRequest,verifyPortraitImagePayload,type CharacterSearchCandidate,type CharacterSearchKind,type CharacterSearchPreview,type CharacterSearchProvider,type CharacterVoiceJob,type VerifiedPortraitImage} from '../lib/character-library'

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

watch([queryText,kindState],()=>{resetSearch()})
watch(kindState,value=>{if(value!=='portrait'&&providerState.value==='commons')providerState.value='trusted'})
watch(providerState,()=>{resetSearch()})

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
   <h3><Icon name="Search" :size="16"/>来源搜索</h3>
   <p>搜索默认关闭；仅在预览检索内容并明确同意后才会提交，用于查找声音或肖像来源候选。肖像检索可显式选择 Wikimedia Commons 免费公开图片来源。</p>
  </div>
  <button type="button" class="btn" :aria-expanded="open" @click="open=!open"><Icon name="Search" :size="14"/>{{open?'收起来源搜索':'打开来源搜索'}}</button>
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
   <button type="button" class="btn" :disabled="searching" @click="makePreview"><Icon name="Search" :size="14"/>预览检索请求</button>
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
     <button type="button" class="btn" :disabled="!candidate.safeUrl" @click="selectCandidate(candidate)">{{selectedCandidate?.safeUrl===candidate.safeUrl?'已选用为来源':'选用为来源'}}</button>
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
.character-search{background:#fff;border:1px solid #e4e7ef;border-radius:14px;padding:20px;margin-bottom:22px;min-width:0}
.character-search-head{display:flex;align-items:flex-start;justify-content:space-between;gap:16px;flex-wrap:wrap}
.character-search-title h3{display:flex;align-items:center;gap:8px;font-size:15px;font-weight:600;color:#2c352b}
.character-search-title p{margin:7px 0 0;font-size:11px;line-height:1.8;color:#667084;max-width:72ch}
.character-search-prefill{margin:12px 0 0;font-size:11px;line-height:1.7}
.character-search-body{margin-top:18px;padding-top:18px;border-top:1px solid #eef0f4;display:flex;flex-direction:column;gap:14px;min-width:0}
.character-search-fields{display:flex;align-items:flex-end;gap:12px;flex-wrap:wrap}
.character-search-fields label{display:flex;flex-direction:column;gap:6px;font-size:11px;color:#596376;min-width:140px}
.character-search-fields .character-search-query{flex:1 1 260px;min-width:200px}
.character-search-fields label>small,.character-extract label>small{font-size:10px;line-height:1.7;color:#7c8575}
.character-preview-box{border:1px solid #e1e5f3;background:#f6f8fe;border-radius:10px;padding:14px;display:flex;flex-direction:column;gap:10px}
.character-preview-box b{font-size:12px;color:#3e4664}
.character-preview-box p{margin:0;font-size:11px;line-height:1.8;color:#5e6880}
.character-preview-box pre{margin:0;padding:10px 12px;border-radius:8px;background:#fff;border:1px solid #e7eaf5;font-size:10px;line-height:1.7;color:#414a63;overflow:auto;white-space:pre-wrap;overflow-wrap:anywhere}
.character-check{display:flex;align-items:flex-start;gap:8px;font-size:11px;line-height:1.7;color:#4f586c;font-weight:400}
.character-check input{margin-top:2px;flex:none}
.character-actions{display:flex;align-items:center;gap:10px;flex-wrap:wrap}
.character-results{display:flex;flex-direction:column;gap:10px;min-width:0}
.character-note{display:flex;align-items:flex-start;gap:7px;margin:0;padding:10px 12px;border-radius:8px;background:#f4f5fb;color:#5f6880;font-size:11px;line-height:1.7;overflow-wrap:anywhere}
.character-result-list{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:12px}
.character-result{border:1px solid #e6e8f0;border-radius:10px;padding:14px;display:flex;align-items:flex-start;justify-content:space-between;gap:12px;min-width:0;background:#fff}
.character-result-main{display:flex;flex-direction:column;gap:6px;min-width:0;flex:1}
.character-result-main b{font-size:12px;line-height:1.6;color:#2d3546;overflow-wrap:anywhere}
.character-result-main p{margin:0;font-size:11px;line-height:1.7;color:#667084;overflow-wrap:anywhere;display:-webkit-box;-webkit-line-clamp:4;-webkit-box-orient:vertical;overflow:hidden}
.character-result-tags{display:flex;align-items:center;gap:5px;flex-wrap:wrap;min-width:0}
.character-result-author{font-size:10px;line-height:1.5;color:#5f6880;overflow-wrap:anywhere}
.character-unsafe{display:inline-flex;align-items:flex-start;gap:5px;font-size:10px;line-height:1.6;color:#9a6332;overflow-wrap:anywhere}
.character-unsafe svg{margin-top:2px}
.character-detached{margin:0;padding:10px 12px;border-radius:8px;background:#f4f6fb;border:1px solid #e5e9f4;color:#56617a}
.character-detached.failed{background:#fff2ed;border-color:#f0d9d0;color:#a04428}
.character-extract{border:1px dashed #d7dfd0;background:#fafcf8;border-radius:11px;padding:16px;display:flex;flex-direction:column;gap:12px;min-width:0}
.character-extract h4{display:flex;align-items:center;gap:7px;margin:0;font-size:13px;color:#2f3a30}
.character-extract label{display:flex;flex-direction:column;gap:6px;font-size:11px;color:#596376}
.character-extract .character-check{flex-direction:row;align-items:flex-start;gap:8px}
.character-selected-source{margin:0;font-size:11px;line-height:1.7;color:#4d5a4f;overflow-wrap:anywhere}
.character-selected-source span{font-family:Consolas,monospace;font-size:10px;color:#2f3d33;overflow-wrap:anywhere}
.character-commons-meta{margin:0;display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px}
.character-commons-meta>div{display:flex;gap:7px;font-size:11px;line-height:1.65;min-width:0}
.character-commons-meta dt{flex:none;width:56px;color:#7d8675}
.character-commons-meta dd{margin:0;color:#3e4a3f;overflow-wrap:anywhere;min-width:0}
.character-fetched{display:flex;gap:14px;align-items:flex-start;border:1px solid #e1e7dd;border-radius:10px;background:#fff;padding:12px;min-width:0}
.character-fetched-image{width:150px;max-height:190px;object-fit:contain;border-radius:8px;background:#f2f4f8;border:1px solid #e6e9f0;flex:none}
.character-fetched-copy{display:flex;flex-direction:column;gap:6px;min-width:0;flex:1}
.character-fetched-copy>b{font-size:12px;color:#2e3a30;overflow-wrap:anywhere}
.character-fetched-copy p{margin:0;font-size:10px;line-height:1.65;color:#5d675f;overflow-wrap:anywhere}
.character-fetched-url{font-family:Consolas,monospace;font-size:9px;color:#6b746e;overflow-wrap:anywhere}
.character-hash{display:flex;align-items:center;gap:6px;flex-wrap:wrap}
.character-hash code{font-family:Consolas,monospace;font-size:9px;background:#f2f4f8;border-radius:4px;padding:2px 4px;overflow-wrap:anywhere}
.character-alert{margin:0;padding:10px 12px;border-radius:7px;background:#fff2ed;color:#a04428;font-size:11px;line-height:1.7;overflow-wrap:anywhere}
.character-success{display:flex;align-items:flex-start;gap:6px;margin:0;padding:9px 11px;border-radius:7px;background:#edf5ef;color:#356b56;font-size:11px;line-height:1.7}
.character-success svg,.character-job svg{margin-top:2px}
.character-job{display:flex;align-items:flex-start;gap:7px;font-size:11px;line-height:1.7;color:#5c657a}
@media(max-width:760px){
 .character-search{padding:16px}
 .character-search-fields{align-items:stretch;flex-direction:column}
 .character-search-fields label,.character-search-fields .character-search-query{min-width:0;width:100%}
 .character-result-list{grid-template-columns:1fr}
 .character-result{flex-direction:column}
 .character-result .btn{width:100%}
 .character-actions .btn{flex:1 1 auto}
 .character-commons-meta{grid-template-columns:1fr}
 .character-fetched{flex-direction:column}
 .character-fetched-image{width:100%;max-height:240px}
}
</style>
