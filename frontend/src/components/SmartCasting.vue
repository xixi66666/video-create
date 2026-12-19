<script setup lang="ts">
import {computed,nextTick,onBeforeUnmount,provide,reactive,ref,watch} from 'vue'
import {useWorkbench} from '../stores/workbench'
import Icon from './Icon.vue'
import CharacterLibrary from './CharacterLibrary.vue'
import CastingPlanPanel from './CastingPlanPanel.vue'
import type {Asset} from '../lib/domain'
import {
 buildSmartCasting,
 buildVoiceCastCommand,
 checkCastApplication,
 mergeCastEntry,
 queryPrivacyWarnings,
 type LoadedScriptRef,
 type PortraitProfileMatch,
 type SmartCastingInput,
 type SmartProjectContext,
 type SpeakerAnalysis,
 type VoiceProfileMatch,
 type VoiceRole,
} from '../lib/smart-casting'
import {safeCandidateLink,type CharacterSearchCandidate} from '../lib/character-library'

type SearchKind='voice'|'portrait'
interface ActiveSearch {key:string;speaker:string;kind:SearchKind}
interface LibraryHandoff {key:string;kind:SearchKind;query:string;candidate:CharacterSearchCandidate}
interface QueueUse {speaker:string;kind:SearchKind;query:string;candidate:CharacterSearchCandidate}
interface PortraitPreview {snapshotKey:string;revision:number;assetId:string;url:string;owned:boolean;loading:boolean;error:string}
interface PortraitTarget {profileId:string;revision:number;assetId:string;asset:Asset}

const props=withDefaults(defineProps<{
 projectId:string
 scriptText:string
 loadedScript?:LoadedScriptRef|null
 voices?:VoiceRole[]
 loadingScript?:boolean
 scriptStatus?:string
 nodeId?:string
}>(),{loadedScript:null,voices:()=>[],loadingScript:false,scriptStatus:'',nodeId:''})
const emit=defineEmits<{
 'load-script':[]
 preview:[roleId:string,roleName:string]
 mimo:[payload:{roleId:string;roleName:string;text:string;speaker:string}]
}>()

const store=useWorkbench()
const libraryRef=ref<HTMLElement|null>(null)
const applyingId=ref('')
const activeSearch=ref<ActiveSearch|null>(null)
const libraryHandoff=ref<LibraryHandoff|null>(null)
provide('casting-library-handoff',libraryHandoff)
const queryDrafts=reactive<Record<string,string>>({})
const portraitPreviews=reactive<Record<string,PortraitPreview>>({})
let handoffSerial=0

const project=computed(()=>store.state.projects.find(item=>item.id===props.projectId)||null)
const castingInput=computed<SmartCastingInput>(()=>{
 const current=project.value
 const context:SmartProjectContext|null=current?{id:current.id,voiceCast:current.voiceCast,nodes:current.nodes}:null
 return {
  projectId:props.projectId,
  scriptText:props.scriptText,
  loaded:props.loadedScript??null,
  project:context,
  voices:props.voices??[],
  profiles:store.state.characterProfiles??[],
  assets:store.state.assets??[],
 }
})
const analysis=computed(()=>buildSmartCasting(castingInput.value))
const planNodeId=computed(()=>{
 const requested=typeof props.nodeId==='string'?props.nodeId.trim():''
 const loadedNode=props.loadedScript?.nodeId??''
 const fallback=loadedNode&&store.catalog.nodes.some(node=>node.id===loadedNode)?loadedNode:'N23'
 return requested&&store.catalog.nodes.some(node=>node.id===requested)?requested:fallback
})
const loadedSourceLabel=computed(()=>{
 const loaded=props.loadedScript
 if(loaded&&loaded.projectId===props.projectId)return `已读入 ${loaded.nodeId} 台词`
 if(props.scriptText.trim())return '当前台词（手动编辑或未标记来源）'
 return ''
})
const sourceSummary=computed(()=>{
 const speakers=analysis.value.speakers
 const model=speakers.filter(item=>item.source.kind==='n23-model')
 const simulated=model.filter(item=>item.source.simulated).length
 const rule=speakers.length-model.length
 const parts:string[]=[]
 if(model.length-simulated)parts.push(`${model.length-simulated} 位 N23 模型建议`)
 if(simulated)parts.push(`${simulated} 位 N23 模拟建议（需核实）`)
 if(rule)parts.push(`${rule} 位台词规则估算`)
 return parts.join(' + ')||'—'
})

const activeTarget=computed(()=>{
 const target=activeSearch.value
 if(!target||target.key!==analysis.value.key)return null
 const speaker=analysis.value.speakers.find(item=>item.speaker===target.speaker)
 return speaker?{kind:target.kind,speaker}:null
})
const libraryQuery=computed(()=>activeTarget.value?queryFor(activeTarget.value.speaker,activeTarget.value.kind):'')
const libraryKind=computed<SearchKind|undefined>(()=>activeTarget.value?.kind)

const portraitTargets=computed<{key:string;items:PortraitTarget[]}>(()=>{
 const key=analysis.value.key
 const items:PortraitTarget[]=[],seen=new Set<string>()
 for(const speaker of analysis.value.speakers){
  for(const match of speaker.portraitMatches){
   if(!match.eligible)continue
   const signature=previewSignature(match.profileId,match.profileRevision,match.assetId)
   if(seen.has(signature))continue
   const asset=(store.state.assets??[]).find(item=>item.id===match.assetId)
   if(!asset)continue
   seen.add(signature)
   items.push({profileId:match.profileId,revision:match.profileRevision,assetId:match.assetId,asset})
  }
 }
 return {key,items}
})

function queryKey(key:string,speaker:string,kind:SearchKind){return `${key}|${speaker}|${kind}`}
function queryFor(speaker:SpeakerAnalysis,kind:SearchKind){
 const saved=queryDrafts[queryKey(analysis.value.key,speaker.speaker,kind)]
 return saved!==undefined?saved:(kind==='voice'?speaker.generatedQueries.voice:speaker.generatedQueries.portrait)
}
function setQuery(speaker:SpeakerAnalysis,kind:SearchKind,value:string){queryDrafts[queryKey(analysis.value.key,speaker.speaker,kind)]=value}
function resetQuery(speaker:SpeakerAnalysis,kind:SearchKind){delete queryDrafts[queryKey(analysis.value.key,speaker.speaker,kind)]}
function useQuery(speaker:SpeakerAnalysis,kind:SearchKind){
 libraryHandoff.value=null
 activeSearch.value={key:analysis.value.key,speaker:speaker.speaker,kind}
 void nextTick(()=>libraryRef.value?.scrollIntoView({behavior:'smooth',block:'start'}))
}
function onPlanQueueUse(payload:QueueUse){
 const kind=payload?.kind
 if(kind!=='voice'&&kind!=='portrait'){store.toast('准备队列候选类型无效，未转交素材库预览','error');return}
 const candidate=payload?.candidate
 const safeUrl=candidate?safeCandidateLink(candidate.safeUrl):''
 if(!candidate||!safeUrl){store.toast('准备队列候选缺少安全来源链接，未转交素材库预览','error');return}
 const title=typeof candidate.title==='string'&&candidate.title.trim()?candidate.title.trim():'未命名来源'
 libraryHandoff.value={
  key:`${analysis.value.key}|${kind}|${++handoffSerial}`,
  kind,
  query:typeof payload.query==='string'?payload.query.trim().slice(0,300):'',
  candidate:{...candidate,title,safeUrl,url:safeUrl},
 }
 store.toast('已转交安全候选到素材库预览；不会重复检索，请单独确认取图、提取或保存')
 void nextTick(()=>libraryRef.value?.scrollIntoView({behavior:'smooth',block:'start'}))
}
function queryWarnings(speaker:SpeakerAnalysis,kind:SearchKind){
 return queryPrivacyWarnings(queryFor(speaker,kind),{speaker:speaker.speaker,allSpeakers:analysis.value.speakers.map(item=>item.speaker),dialogueTexts:analysis.value.lines.map(line=>line.text)})
}
function eligibleVoices(speaker:SpeakerAnalysis){return speaker.voiceMatches.filter(match=>match.eligible)}
function blockedVoices(speaker:SpeakerAnalysis){return speaker.voiceMatches.filter(match=>!match.eligible)}
function eligiblePortraits(speaker:SpeakerAnalysis){return speaker.portraitMatches.filter(match=>match.eligible)}
function blockedPortraits(speaker:SpeakerAnalysis){return speaker.portraitMatches.filter(match=>!match.eligible)}

function matchKey(speaker:SpeakerAnalysis,match:VoiceProfileMatch){return `${analysis.value.key}|${speaker.speaker}|${match.profileId}|${match.profileRevision}`}
function isApplying(speaker:SpeakerAnalysis,match:VoiceProfileMatch){return applyingId.value===matchKey(speaker,match)}
function isApplied(speaker:SpeakerAnalysis,match:VoiceProfileMatch){
 const cast=speaker.cast
 return !!cast&&cast.roleId===match.roleId&&cast.version===match.version&&cast.profileId===match.profileId&&cast.profileRevision===match.profileRevision&&speaker.castStatus.tone==='ok'
}
async function applyMatch(speaker:SpeakerAnalysis,match:VoiceProfileMatch){
 if(store.saving||applyingId.value||!match.eligible)return
 const ownerId=props.projectId,snapshotKey=analysis.value.key
 const guard=checkCastApplication({
  projectId:analysis.value.projectId,expectedProjectId:ownerId,key:snapshotKey,expectedKey:snapshotKey,
  profileId:match.profileId,profileRevision:match.profileRevision,speaker:speaker.speaker,
  profiles:store.state.characterProfiles??[],voices:props.voices??[],
 })
 if(!guard.ok||!guard.entry){store.toast(guard.error||'当前匹配已过期，请重新确认后再应用选角','error');return}
 const target=store.state.projects.find(item=>item.id===ownerId)
 if(!target){store.toast('作品已切换，请重新分析后再应用选角','error');return}
 const cast=mergeCastEntry(target.voiceCast,guard.entry)
 const command=buildVoiceCastCommand(ownerId,cast)
 const id=matchKey(speaker,match)
 applyingId.value=id
 try{
  const saved=await store.command(command,'已应用选角（SET_VOICE_CAST）')
  if(saved&&props.projectId!==ownerId)store.toast('作品已切换，选角已保存到原作品','success')
 }finally{if(applyingId.value===id)applyingId.value=''}
}
function previewMatch(match:VoiceProfileMatch){emit('preview',match.roleId,match.roleName||match.name)}
function mimoMatch(speaker:SpeakerAnalysis,match:VoiceProfileMatch){
 emit('mimo',{roleId:match.roleId,roleName:match.roleName||match.name,text:speaker.firstLine,speaker:speaker.speaker})
}

function previewSignature(profileId:string,revision:number,assetId:string){return `${profileId}|${revision}|${assetId}`}
function removePortraitPreview(profileId:string){
 const entry=portraitPreviews[profileId]
 if(!entry)return
 if(entry.owned&&entry.url)URL.revokeObjectURL(entry.url)
 delete portraitPreviews[profileId]
}
function clearPortraitPreviews(){for(const id of Object.keys(portraitPreviews))removePortraitPreview(id)}
async function loadPortrait(target:PortraitTarget,entry:PortraitPreview){
 try{
  const url=await store.assetUrl(target.asset)
  if(portraitPreviews[target.profileId]!==entry||entry.snapshotKey!==analysis.value.key){
   if(typeof url==='string'&&url.startsWith('blob:'))URL.revokeObjectURL(url)
   return
  }
  if(!url){entry.loading=false;entry.error='肖像素材地址为空';return}
  entry.url=url;entry.owned=url.startsWith('blob:');entry.loading=false;entry.error=''
 }catch(error){
  if(portraitPreviews[target.profileId]!==entry)return
  entry.loading=false;entry.url='';entry.error=error instanceof Error?error.message:'肖像预览加载失败'
 }
}
function portraitState(match:PortraitProfileMatch):PortraitPreview|undefined{
 const entry=portraitPreviews[match.profileId]
 if(!entry)return undefined
 return entry.snapshotKey===analysis.value.key&&entry.revision===match.profileRevision&&entry.assetId===match.assetId?entry:undefined
}

watch(()=>analysis.value.key,()=>{
 for(const key of Object.keys(queryDrafts))delete queryDrafts[key]
 activeSearch.value=null
 libraryHandoff.value=null
})
watch([()=>analysis.value.key,portraitTargets],()=>{
 const key=analysis.value.key,targets=portraitTargets.value
 const wanted=new Set(targets.items.map(item=>previewSignature(item.profileId,item.revision,item.assetId)))
 for(const [profileId,entry] of Object.entries(portraitPreviews)){
  if(entry.snapshotKey!==key||entry.snapshotKey!==targets.key||!wanted.has(previewSignature(profileId,entry.revision,entry.assetId)))removePortraitPreview(profileId)
 }
 if(targets.key!==key)return
 for(const target of targets.items){
  const existing=portraitPreviews[target.profileId]
  if(existing&&existing.snapshotKey===key&&existing.revision===target.revision&&existing.assetId===target.assetId&&(existing.loading||existing.url||existing.error))continue
  const entry:PortraitPreview={snapshotKey:key,revision:target.revision,assetId:target.assetId,url:'',owned:false,loading:true,error:''}
  portraitPreviews[target.profileId]=entry
  void loadPortrait(target,entry)
 }
},{immediate:true})
onBeforeUnmount(clearPortraitPreviews)
</script>

<template>
 <section class="sc-section" aria-labelledby="smart-casting-heading">
  <header class="sc-head">
   <div>
    <h2 id="smart-casting-heading">智能选角</h2>
    <p>对当前读入的作品台词按说话人自动分析与汇总；只匹配当前稿的 N23 角色建议，无建议时基于台词规则估算并标注来源，不猜测年龄。</p>
   </div>
   <div class="sc-head-actions">
    <span class="sc-tag">本库 {{ analysis.profilesCount }} 份档案 · {{ analysis.voiceRolesCount }} 个声音角色</span>
    <button v-if="projectId" type="button" class="btn" :disabled="loadingScript" @click="emit('load-script')"><Icon name="RotateCcw" :size="14"/>{{ loadingScript ? '读取中…' : '读取当前台词' }}</button>
   </div>
  </header>

  <p v-if="!projectId" class="sc-hint">请先在上方「为作品选角」选择作品，再读取当前 N23/N22 台词或手动填写台词。</p>
  <template v-else>
   <div class="sc-source-bar">
    <span><Icon name="FileText" :size="14"/> 当前作品：{{ project?.title || projectId }}</span>
    <span v-if="loadedSourceLabel">{{ loadedSourceLabel }} · {{ analysis.lineCount }} 句 · {{ analysis.speakerCount }} 位说话人</span>
    <span v-else-if="scriptStatus">{{ scriptStatus }}</span>
    <span v-else class="sc-muted">尚未读入或填写台词</span>
   </div>
   <p v-if="scriptStatus&&loadedSourceLabel" class="sc-hint" role="status">{{ scriptStatus }}</p>
   <div v-if="analysis.notes.length" class="sc-notices" role="status">
    <p v-for="(note,index) in analysis.notes" :key="index" class="sc-notice"><Icon name="Info" :size="14"/><span>{{ note }}</span></p>
   </div>

   <div v-if="!analysis.lineCount" class="sc-empty">
    <p>还没有可分析的台词。请点右上角「读取当前台词」，或在下方「作品自动配音」读取作品脚本；读取后会自动按说话人分析汇总。</p>
    <p v-if="!scriptText.trim()" class="sc-muted">当前台词框为空；手动填写并保存到台词框后，也会基于台词规则分析并标注来源。</p>
    <p v-else class="sc-muted">当前台词没有可识别内容。</p>
   </div>

   <template v-else>
    <div class="sc-summary-chips">
     <span class="sc-chip">{{ analysis.lineCount }} 句台词</span>
     <span class="sc-chip">{{ analysis.speakerCount }} 位说话人</span>
     <span class="sc-chip">特征来源：{{ sourceSummary }}</span>
    </div>
    <p class="sc-ops-note"><Icon name="ShieldCheck" :size="14"/><span>应用选角会调用作品命令 <code>SET_VOICE_CAST</code>，保留原 roleId / version / name / speaker 并记录档案 ID 与版本；每项应用都需要你点击。试听与 MiMo 复用页面既有入口，本面板不会自动合成、自动配音、自动检索或下载。</span></p>

    <CastingPlanPanel :project-id="projectId" :input="castingInput" :node-id="planNodeId" @use="onPlanQueueUse"/>

    <article v-for="(speaker,speakerIndex) in analysis.speakers" :key="speaker.speaker" class="sc-speaker">
     <header class="sc-speaker-head">
      <div>
       <h3>{{ speaker.speaker }}</h3>
       <p class="sc-muted">{{ speaker.lineCount }} 句 · {{ speaker.charCount }} 字 · 首句：{{ speaker.firstLine }}</p>
      </div>
      <span :class="['sc-source-badge',speaker.source.kind,{simulated:speaker.source.simulated}]">{{ speaker.source.label }}<template v-if="speaker.source.simulated"> · 模拟需核实</template></span>
     </header>
     <p :class="['sc-source-note',{simulated:speaker.source.simulated}]">{{ speaker.source.note }}</p>

     <div class="sc-feature-grid">
      <div class="sc-feature-block">
       <h4>角色特征与依据</h4>
       <dl class="sc-feature-list">
        <div><dt>年龄感</dt><dd>{{ speaker.features.ageGroup || '未注明（不猜测）' }}</dd></div>
        <div><dt>声音特质</dt><dd>{{ speaker.features.voiceTraits.length ? speaker.features.voiceTraits.join('、') : '未注明' }}</dd></div>
        <div><dt>脸型</dt><dd>{{ speaker.features.faceShape || '未注明' }}</dd></div>
        <div><dt>外观</dt><dd>{{ speaker.features.appearance || '未注明' }}</dd></div>
       </dl>
       <ul v-if="speaker.explanations.length" class="sc-explain-list">
        <li v-for="(item,index) in speaker.explanations" :key="index"><b>{{ item.value }}</b>：{{ item.reason }}</li>
       </ul>
       <p v-if="speaker.features.evidence" class="sc-evidence">依据 / 证据片段：{{ speaker.features.evidence }}</p>
       <p v-if="speaker.features.uncertainties.length" class="sc-uncertain">待核实：{{ speaker.features.uncertainties.join('；') }}</p>
      </div>
      <div class="sc-feature-block">
       <h4>作品当前选角</h4>
       <p :class="['sc-cast-state',speaker.castStatus.tone]">{{ speaker.castStatus.message }}</p>
       <p v-if="speaker.cast" class="sc-muted sc-cast-detail">角色 {{ speaker.cast.name }} · {{ speaker.cast.roleId }} · v{{ speaker.cast.version }}<span v-if="speaker.cast.profileId"> · 档案 {{ speaker.cast.profileId }} v{{ speaker.cast.profileRevision }}</span></p>
       <h4 class="sc-gap-title">缺口与提醒</h4>
       <ul class="sc-gap-list">
        <li v-for="gap in speaker.gaps" :key="gap.code" :class="['sc-gap',gap.code]">{{ gap.text }}</li>
        <li v-if="!speaker.gaps.length" class="sc-gap ok">暂无缺口。</li>
       </ul>
      </div>
     </div>

     <section class="sc-match-section" aria-label="声音匹配">
      <div class="sc-subhead"><h4><Icon name="AudioLines" :size="15"/> 声音匹配（{{ eligibleVoices(speaker).length }} 个可用 / 共 {{ speaker.voiceMatches.length }} 份档案）</h4><span class="sc-muted">仅将允许克隆、有授权说明、角色库真实 selected 且版本一致的档案列为可用</span></div>
      <p v-if="!speaker.voiceMatches.length" class="sc-empty-inline">本库暂无角色档案。可在下方「个人角色素材库」添加角色档案并绑定已定档声音。</p>
      <template v-else>
       <div v-if="eligibleVoices(speaker).length" class="sc-card-grid">
        <article v-for="match in eligibleVoices(speaker)" :key="match.profileId" class="sc-match-card eligible">
         <header>
          <div><b>{{ match.name }}</b><small>档案 v{{ match.profileRevision }} · {{ match.roleName }}（{{ match.roleId }}）v{{ match.version }}</small></div>
          <span class="sc-score">匹配分 {{ match.score }}</span>
         </header>
         <ul class="sc-explain-list">
          <li v-for="(line,index) in match.explanations" :key="index">{{ line }}</li>
         </ul>
         <div class="sc-actions">
          <button type="button" class="btn" :title="'在左侧角色详面试听 ' + match.roleName" @click="previewMatch(match)"><Icon name="Play" :size="14"/>试听</button>
          <button type="button" class="btn" :title="'复用页面 MiMo 入口并预填「' + speaker.speaker + '」首句，不会自动合成'" @click="mimoMatch(speaker,match)"><Icon name="Sparkles" :size="14"/>MiMo 试听</button>
          <button type="button" class="btn primary" :disabled="store.saving||isApplied(speaker,match)" :title="'通过 SET_VOICE_CAST 为「' + speaker.speaker + '」应用 ' + match.name + '（档案 v' + match.profileRevision + '）'" @click="applyMatch(speaker,match)">
           <Icon name="UserRoundCheck" :size="14"/>{{ isApplying(speaker,match) ? '保存中…' : isApplied(speaker,match) ? '已应用' : '应用到选角' }}
          </button>
         </div>
         <p class="sc-hint">「试听」复用左侧既有样本 / 参考片段入口；「MiMo 试听」只选中角色并预填首句，须由你在 MiMo 入口手动生成。应用选角会写入「{{ speaker.speaker }}」并记录档案 v{{ match.profileRevision }}，不自动合成。</p>
        </article>
       </div>
       <p v-else class="sc-empty-inline">本库档案均暂不可用于声音，请查看下方不可用原因或到角色素材库补充授权、定档与版本绑定。</p>
       <div v-if="blockedVoices(speaker).length" class="sc-blocked-list">
        <p class="sc-blocked-title">暂不可用的声音档案（{{ blockedVoices(speaker).length }}）</p>
        <ul>
         <li v-for="match in blockedVoices(speaker)" :key="match.profileId"><b>{{ match.name }}</b>（档案 v{{ match.profileRevision }}）：{{ match.blockers.join('；') }}</li>
        </ul>
       </div>
      </template>
     </section>

     <section class="sc-match-section" aria-label="人物匹配">
      <div class="sc-subhead"><h4><Icon name="Image" :size="15"/> 人物匹配（{{ eligiblePortraits(speaker).length }} 个可用 / 共 {{ speaker.portraitMatches.length }} 份档案）</h4><span class="sc-muted">仅显示已授权肖像复用且素材可用的预览；肖像授权检查档案自身设置</span></div>
      <p v-if="!speaker.portraitMatches.length" class="sc-empty-inline">本库暂无角色档案，无法显示可用肖像预览。</p>
      <template v-else>
       <div v-if="eligiblePortraits(speaker).length" class="sc-card-grid portrait">
        <article v-for="match in eligiblePortraits(speaker)" :key="match.profileId" class="sc-match-card eligible portrait">
         <div class="sc-portrait-media">
          <img v-if="portraitState(match)?.url" :src="portraitState(match)?.url || ''" :alt="match.name + ' 肖像预览'" loading="lazy">
          <span v-else-if="portraitState(match)?.loading" class="sc-muted">正在加载肖像…</span>
          <span v-else class="sc-muted">{{ portraitState(match)?.error || '暂无可用肖像预览' }}</span>
         </div>
         <header>
          <div><b>{{ match.name }}</b><small>档案 v{{ match.profileRevision }} · 肖像素材 {{ match.assetName || match.assetId }}</small></div>
          <span class="sc-score">匹配分 {{ match.score }}</span>
         </header>
         <ul class="sc-explain-list">
          <li v-for="(line,index) in match.explanations" :key="index">{{ line }}</li>
         </ul>
         <p class="sc-hint">已核对档案肖像授权、授权说明与肖像素材可用性；预览仅读取本作品素材库。</p>
        </article>
       </div>
       <p v-else class="sc-empty-inline">本库人物档案暂无可用肖像授权，请查看下方不可用原因。</p>
       <div v-if="blockedPortraits(speaker).length" class="sc-blocked-list">
        <p class="sc-blocked-title">暂不可用的人物档案（{{ blockedPortraits(speaker).length }}）</p>
        <ul>
         <li v-for="match in blockedPortraits(speaker)" :key="match.profileId"><b>{{ match.name }}</b>（档案 v{{ match.profileRevision }}）：{{ match.blockers.join('；') }}</li>
        </ul>
       </div>
      </template>
     </section>

     <section class="sc-query-section" aria-label="通用检索词">
      <div class="sc-subhead"><h4><Icon name="FolderSearch" :size="15"/> 通用检索词（可修改）</h4><span class="sc-muted">只从受控通用词库提取，不拼接任意自由文本，不包含姓名与台词原文</span></div>
      <p class="sc-hint">自动检索词仅由受控通用词组成；你可以手动修改后再传入下方角色素材库。传入只会预填，只有你在素材库中核对并确认后才会搜索或提取，外部搜索与提取不会自动执行。</p>
      <div class="sc-query-grid">
       <div class="sc-query-field">
        <label :for="'sc-query-voice-'+speakerIndex">声音检索词</label>
        <input :id="'sc-query-voice-'+speakerIndex" :value="queryFor(speaker,'voice')" maxlength="200" placeholder="通用声音特征" @input="setQuery(speaker,'voice',($event.target as HTMLInputElement).value)">
        <div class="sc-query-actions">
         <button type="button" class="btn" @click="useQuery(speaker,'voice')"><Icon name="Search" :size="14"/>带入声音检索</button>
         <button type="button" class="btn" :disabled="queryFor(speaker,'voice')===speaker.generatedQueries.voice" @click="resetQuery(speaker,'voice')">恢复默认</button>
        </div>
        <p class="sc-muted sc-default-query">默认：{{ speaker.generatedQueries.voice }}</p>
        <ul v-if="queryWarnings(speaker,'voice').length" class="sc-query-warning" role="alert"><li v-for="(warning,index) in queryWarnings(speaker,'voice')" :key="index">{{ warning }}。请删除后再确认搜索。</li></ul>
       </div>
       <div class="sc-query-field">
        <label :for="'sc-query-portrait-'+speakerIndex">人物检索词</label>
        <input :id="'sc-query-portrait-'+speakerIndex" :value="queryFor(speaker,'portrait')" maxlength="200" placeholder="通用人物特征" @input="setQuery(speaker,'portrait',($event.target as HTMLInputElement).value)">
        <div class="sc-query-actions">
         <button type="button" class="btn" @click="useQuery(speaker,'portrait')"><Icon name="Search" :size="14"/>带入人物检索</button>
         <button type="button" class="btn" :disabled="queryFor(speaker,'portrait')===speaker.generatedQueries.portrait" @click="resetQuery(speaker,'portrait')">恢复默认</button>
        </div>
        <p class="sc-muted sc-default-query">默认：{{ speaker.generatedQueries.portrait }}</p>
        <ul v-if="queryWarnings(speaker,'portrait').length" class="sc-query-warning" role="alert"><li v-for="(warning,index) in queryWarnings(speaker,'portrait')" :key="index">{{ warning }}。请删除后再确认搜索。</li></ul>
       </div>
      </div>
     </section>
    </article>
   </template>
  </template>

  <div ref="libraryRef" class="sc-library">
   <div class="sc-subhead"><h4><Icon name="FolderHeart" :size="15"/> 个人角色素材库</h4><span class="sc-muted">可在此查看、添加、授权与绑定角色档案；档案变化后上方匹配会立即更新</span></div>
   <p v-if="libraryHandoff" class="sc-library-prefill" role="status">已转交「{{ libraryHandoff.candidate.title }}」到来源搜索候选预览（{{ libraryHandoff.kind==='voice'?'声音':'肖像' }}）；未重新发起检索，仍需在素材库内单独确认取图、提取或保存。</p>
   <p v-else-if="activeTarget" class="sc-library-prefill" role="status">已预填「{{ activeTarget.speaker.speaker }}」的{{ activeTarget.kind==='voice'?'声音':'人物' }}检索词；修改检索词只更新预填，需在素材库内确认后才会搜索。</p>
   <p v-else class="sc-hint">可直接在下方管理角色档案；点击上方「带入声音检索 / 带入人物检索」可预填通用检索词，搜索和提取仍需你在素材库内确认。</p>
   <CharacterLibrary :query="libraryQuery" :kind="libraryKind"/>
  </div>
 </section>
</template>

<style scoped>
.sc-section{background:#fff;border:1px solid #e4e7ef;border-radius:14px;padding:22px;min-width:0}
.sc-head{display:flex;align-items:flex-start;justify-content:space-between;gap:16px;margin-bottom:16px}
.sc-head h2{font-size:17px;margin:0 0 6px;color:#262d3d}
.sc-head p{margin:0;color:#667084;font-size:13px;line-height:1.65;max-width:82ch}
.sc-head-actions{display:flex;align-items:center;justify-content:flex-end;gap:10px;flex-wrap:wrap;flex:none}
.sc-tag{font-size:11px;color:#605390;background:#f1eef9;border-radius:20px;padding:4px 9px;white-space:nowrap}
.sc-hint{margin:8px 0 0;font-size:12px;line-height:1.7;color:#6f788b}
.sc-muted{color:#7b8496;font-size:12px}
.sc-source-bar{display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;padding:10px 12px;border-radius:9px;background:#f6f7fb;color:#4d566b;font-size:12px;line-height:1.6}
.sc-source-bar span{display:inline-flex;align-items:center;gap:6px;min-width:0;overflow-wrap:anywhere}
.sc-notices{display:grid;gap:8px;margin-top:12px}
.sc-notice{display:flex;align-items:flex-start;gap:7px;margin:0;padding:10px 12px;border-radius:8px;background:#fff7e8;color:#825b22;font-size:12px;line-height:1.7}
.sc-notice svg{margin-top:2px;flex:none}
.sc-empty{padding:16px;border:1px dashed #d9deea;border-radius:10px;background:#fafbfd;margin-top:14px;font-size:13px;color:#4d566b;line-height:1.75}
.sc-empty p{margin:0 0 6px}
.sc-empty p:last-child{margin-bottom:0}
.sc-summary-chips{display:flex;gap:8px;flex-wrap:wrap;margin:14px 0 10px}
.sc-chip{font-size:11px;color:#49536a;background:#f3f5fa;border:1px solid #e7eaf2;border-radius:20px;padding:4px 10px}
.sc-ops-note{display:flex;align-items:flex-start;gap:8px;margin:0 0 16px;padding:11px 13px;border-radius:9px;background:#f4f3fb;border:1px solid #e8e4f4;color:#4f4a70;font-size:12px;line-height:1.75}
.sc-ops-note svg{margin-top:2px;flex:none}
.sc-ops-note code{font-family:Consolas,monospace;font-size:11px;background:#fff;border:1px solid #e4e0f1;border-radius:4px;padding:1px 5px;color:#4d407c}
.sc-speaker{border:1px solid #e6e9f1;border-radius:12px;padding:18px;margin-bottom:18px;background:#fff;min-width:0}
.sc-speaker:last-of-type{margin-bottom:14px}
.sc-speaker-head{display:flex;align-items:flex-start;justify-content:space-between;gap:12px;flex-wrap:wrap}
.sc-speaker-head h3{margin:0 0 5px;font-size:16px;color:#242c3d}
.sc-speaker-head p{margin:0;line-height:1.6;overflow-wrap:anywhere}
.sc-source-badge{font-size:11px;border-radius:20px;padding:4px 9px;white-space:nowrap;background:#eef3fb;color:#3f5f8a;border:1px solid #dce6f6}
.sc-source-badge.rule{background:#f6f3ec;color:#7b6234;border-color:#ece3d1}
.sc-source-badge.simulated{background:#fff1e8;color:#9b4a22;border-color:#f4dccb;font-weight:600}
.sc-source-note{margin:9px 0 0;font-size:12px;line-height:1.7;color:#667084}
.sc-source-note.simulated{color:#9b4a22;font-weight:500}
.sc-feature-grid{display:grid;grid-template-columns:minmax(0,1.25fr) minmax(0,1fr);gap:14px;margin-top:14px}
.sc-feature-block{border:1px solid #edf0f5;border-radius:10px;padding:14px;background:#fafbfd;min-width:0}
.sc-feature-block h4{margin:0 0 10px;font-size:13px;color:#343c50}
.sc-feature-list{margin:0 0 10px;display:grid;gap:6px}
.sc-feature-list>div{display:flex;gap:8px;font-size:12px;line-height:1.65}
.sc-feature-list dt{flex:none;width:58px;color:#7b8496}
.sc-feature-list dd{margin:0;color:#333b4e;overflow-wrap:anywhere;min-width:0}
.sc-explain-list{margin:0;padding-left:17px;display:grid;gap:5px;font-size:12px;line-height:1.7;color:#4d566b}
.sc-explain-list b{color:#2f3850;font-weight:600}
.sc-evidence,.sc-uncertain{margin:9px 0 0;font-size:12px;line-height:1.7;color:#596376;overflow-wrap:anywhere}
.sc-uncertain{color:#8a642d}
.sc-cast-state{margin:0;font-size:12px;line-height:1.7;padding:9px 11px;border-radius:8px;background:#f2f5fa;color:#4c5870;overflow-wrap:anywhere}
.sc-cast-state.ok{background:#eaf5ef;color:#2f6450}
.sc-cast-state.warning{background:#fff2e8;color:#96471f}
.sc-cast-detail{margin:8px 0 0;line-height:1.7;overflow-wrap:anywhere}
.sc-gap-title{margin-top:14px!important}
.sc-gap-list{margin:0;padding-left:17px;display:grid;gap:6px;font-size:12px;line-height:1.7;color:#596376}
.sc-gap{overflow-wrap:anywhere}
.sc-gap.cast-stale,.sc-gap.features-simulated{color:#96471f}
.sc-gap.ok{color:#356b56;list-style:none;margin-left:-17px}
.sc-match-section{margin-top:16px;padding-top:14px;border-top:1px solid #edf0f5;min-width:0}
.sc-subhead{display:flex;align-items:baseline;justify-content:space-between;gap:10px;flex-wrap:wrap;margin-bottom:8px}
.sc-subhead h4{display:flex;align-items:center;gap:7px;margin:0;font-size:13px;color:#30384c}
.sc-subhead .sc-muted{line-height:1.6}
.sc-empty-inline{margin:6px 0 0;font-size:12px;line-height:1.7;color:#6f788b}
.sc-card-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:12px;margin-top:10px}
.sc-card-grid.portrait{grid-template-columns:repeat(auto-fill,minmax(250px,1fr))}
.sc-match-card{border:1px solid #e3e7f0;border-radius:11px;padding:14px;background:#fff;display:flex;flex-direction:column;gap:10px;min-width:0}
.sc-match-card.eligible{border-color:#d9e2f2;box-shadow:0 1px 0 #f1f4fb}
.sc-match-card header{display:flex;align-items:flex-start;justify-content:space-between;gap:10px}
.sc-match-card header>div{display:flex;flex-direction:column;gap:4px;min-width:0}
.sc-match-card header b{font-size:13px;color:#262e40;overflow-wrap:anywhere}
.sc-match-card header small{font-size:11px;line-height:1.6;color:#727b8e;overflow-wrap:anywhere}
.sc-score{flex:none;font-size:11px;color:#4e5d7c;background:#eef2fa;border-radius:20px;padding:3px 8px;white-space:nowrap}
.sc-actions{display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-top:2px}
.sc-actions .btn{display:inline-flex;align-items:center;gap:6px;min-height:34px;padding:7px 11px;font-size:12px}
.sc-hint{margin:0;font-size:11px;line-height:1.7;color:#747d8f}
.sc-portrait-media{width:100%;aspect-ratio:4/3;border-radius:9px;overflow:hidden;background:#f2f4f9;display:grid;place-items:center;border:1px solid #e7eaf1}
.sc-portrait-media img{width:100%;height:100%;object-fit:cover;display:block}
.sc-portrait-media span{padding:10px;text-align:center;font-size:11px;line-height:1.6}
.sc-blocked-list{margin-top:12px;border:1px solid #f2e4d5;border-radius:10px;background:#fffaf5;padding:12px 14px}
.sc-blocked-title{margin:0 0 7px;font-size:12px;font-weight:600;color:#8a5a2d}
.sc-blocked-list ul{margin:0;padding-left:17px;display:grid;gap:5px}
.sc-blocked-list li{font-size:12px;line-height:1.7;color:#7c5a3d;overflow-wrap:anywhere}
.sc-blocked-list b{color:#5f4022}
.sc-query-section{margin-top:16px;padding-top:14px;border-top:1px solid #edf0f5;min-width:0}
.sc-query-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:12px;margin-top:10px}
.sc-query-field{border:1px solid #e8ebf2;border-radius:10px;padding:13px;background:#fafbfd;display:flex;flex-direction:column;gap:8px;min-width:0}
.sc-query-field label{font-size:12px;font-weight:600;color:#3d4659}
.sc-query-field input{width:100%;border:1px solid #dce0ea;border-radius:8px;padding:9px 11px;font:inherit;font-size:13px;color:#262d3d;background:#fff;min-width:0}
.sc-query-actions{display:flex;gap:8px;flex-wrap:wrap}
.sc-query-actions .btn{display:inline-flex;align-items:center;gap:6px;min-height:32px;padding:6px 10px;font-size:12px}
.sc-default-query{margin:0;font-size:11px;line-height:1.65;overflow-wrap:anywhere}
.sc-query-warning{margin:0;padding:8px 10px 8px 24px;border-radius:7px;background:#fff2e8;color:#96471f;font-size:11px;line-height:1.7}
.sc-library{margin-top:16px;padding-top:14px;border-top:1px solid #edf0f5;scroll-margin-top:20px;min-width:0}
.sc-library-prefill{margin:0 0 10px;padding:9px 12px;border-radius:8px;background:#eef4fb;color:#3e5f86;font-size:12px;line-height:1.7}
@media(max-width:900px){
 .sc-feature-grid{grid-template-columns:1fr}
 .sc-card-grid{grid-template-columns:1fr}
}
@media(max-width:560px){
 .sc-section{padding:18px}
 .sc-head{flex-direction:column;align-items:stretch}
 .sc-head-actions{justify-content:flex-start}
 .sc-speaker{padding:14px}
 .sc-query-grid{grid-template-columns:1fr}
 .sc-actions .btn{flex:1 1 auto;justify-content:center}
 .sc-card-grid.portrait{grid-template-columns:1fr}
}
</style>
