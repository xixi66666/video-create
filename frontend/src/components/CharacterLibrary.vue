<script setup lang="ts">
import {computed,onUnmounted,ref} from 'vue'
import {useWorkbench} from '../stores/workbench'
import Icon from './Icon.vue'
import Dialog from './Dialog.vue'
import CharacterSearchPanel from './CharacterSearchPanel.vue'
import CharacterProfileCard from './CharacterProfileCard.vue'
import CharacterProfileDialog from './CharacterProfileDialog.vue'
import PortraitViewsPreview from './PortraitViewsPreview.vue'
import type {Asset,CharacterProfile} from '../lib/domain'
import {CHARACTER_AUTHORIZATION_FILTERS,MAX_CHARACTER_PROFILES,buildSaveCharacterProfilePayload,characterFormFromProfile,collectCharacterTags,filterCharacterProfiles,parseVoiceList,profilePortraitViews,revokeCharacterProfile,safeCandidateLink,speechVoiceRequest,type CharacterAuthorizationFilter,type CharacterSearchCandidate,type CharacterSearchKind,type VoiceListRole} from '../lib/character-library'

const props=defineProps<{query?:string;kind?:CharacterSearchKind}>()
const store=useWorkbench()

const keyword=ref(''),tagFilter=ref(''),authorizationFilter=ref<CharacterAuthorizationFilter>('ALL')
const sourceDraft=ref('')
const voices=ref<VoiceListRole[]>([])
const voicesLoaded=ref(false),voicesLoading=ref(false),voicesError=ref('')
const editorOpen=ref(false),editingProfile=ref<CharacterProfile|null>(null),prefillSource=ref(''),prefillPortraitAssetId=ref(''),editorError=ref(''),savingProfile=ref(false)
const savedPortrait=ref<{asset:Asset;sourceUrl:string;license:string;author:string;title:string}|null>(null)
const revokeOpen=ref(false),revokeTarget=ref<CharacterProfile|null>(null),revokeError=ref(''),revoking=ref(false)
const preview=ref<{url:string;asset:Asset}|null>(null)

const profiles=computed(()=>Array.isArray(store.state.characterProfiles)?store.state.characterProfiles:[])
const serverReady=computed(()=>store.connection==='server')
const filtersActive=computed(()=>!!keyword.value.trim()||authorizationFilter.value!=='ALL'||!!tagFilter.value)
const filteredProfiles=computed(()=>filterCharacterProfiles(profiles.value,{keyword:keyword.value,tag:tagFilter.value,authorization:authorizationFilter.value}))
const tagOptions=computed(()=>{
 const tags=collectCharacterTags(profiles.value)
 if(tagFilter.value&&!tags.includes(tagFilter.value))tags.push(tagFilter.value)
 return tags.sort((a,b)=>a.localeCompare(b,'zh-CN'))
})
const busy=computed(()=>savingProfile.value||revoking.value)
const previewProfile=computed(()=>preview.value?profiles.value.find(profile=>Object.values(profilePortraitViews(profile)).includes(preview.value!.asset.id))??null:null)

function message(error:unknown){return error instanceof Error?error.message:'操作失败，请重试'}
function clearFilters(){keyword.value='';authorizationFilter.value='ALL';tagFilter.value=''}

async function loadVoices(force=false){
 if(voicesLoading.value)return
 if(voicesLoaded.value&&!force)return
 voicesLoading.value=true;voicesError.value=''
 try{const outcome=parseVoiceList(await speechVoiceRequest({action:'list'}));voices.value=outcome.roles;voicesLoaded.value=true}
 catch(error){voicesError.value=message(error)}
 finally{voicesLoading.value=false}
}

function openCreateWith(prefill:{assetId?:string;source?:string}={}){
 if(!serverReady.value){store.toast('远端数据库未连接，不能保存人物档案','error');return}
 editingProfile.value=null
 prefillSource.value=prefill.source??sourceDraft.value
 prefillPortraitAssetId.value=prefill.assetId??''
 editorError.value=''
 editorOpen.value=true
 void loadVoices()
}
function openCreate(){openCreateWith()}
function openCreateFromSavedPortrait(){
 if(!savedPortrait.value)return
 openCreateWith({assetId:savedPortrait.value.asset.id,source:savedPortrait.value.sourceUrl})
}
function openEdit(profile:CharacterProfile){
 if(!serverReady.value){store.toast('远端数据库未连接，不能修改人物档案','error');return}
 editingProfile.value=profile
 prefillSource.value=''
 prefillPortraitAssetId.value=''
 editorError.value=''
 editorOpen.value=true
 void loadVoices()
}
function closeEditor(){if(savingProfile.value)return;editorOpen.value=false;editingProfile.value=null;prefillPortraitAssetId.value='';editorError.value=''}
async function saveProfile(profile:CharacterProfile){
 if(savingProfile.value)return
 const wasCreate=!editingProfile.value
 savingProfile.value=true;editorError.value=''
 try{
  const ok=await store.command({type:'SAVE_CHARACTER_PROFILE',payload:{profile}},'人物档案已保存')
  if(ok){if(wasCreate)sourceDraft.value='';editorOpen.value=false;editingProfile.value=null;prefillPortraitAssetId.value=''}
  else editorError.value='保存失败，未写入数据库。请查看页面提示后重试。'
 }finally{savingProfile.value=false}
}

function onSourceSelected(candidate:CharacterSearchCandidate){
 const safe=safeCandidateLink(candidate.safeUrl)
 if(!safe){store.toast('来源链接含敏感参数、片段或不安全，不能保存到草稿','error');return}
 sourceDraft.value=safe
 store.toast('来源已保存到草稿')
}
function clearSourceDraft(){sourceDraft.value=''}
function onPortraitSaved(asset:Asset,meta:{sourceUrl:string;license:string;author:string;title:string}){
 savedPortrait.value={asset,...meta}
 store.toast('公开图片已保存为素材，可在人物档案五视图选图中选用')
}
function onExtracted(role:string){
 store.toast(`声音角色 ${role} 已创建，请到配音工作台试听候选并选定参考版本`)
 void loadVoices(true)
}
function refreshVoices(){void loadVoices(true)}

async function previewPortrait(asset:Asset){
 try{closePreview();const url=await store.assetUrl(asset);preview.value={url,asset}}
 catch{store.toast('无法读取肖像原件，请检查存储位置','error')}
}
function closePreview(){if(preview.value?.url.startsWith('blob:'))URL.revokeObjectURL(preview.value.url);preview.value=null}

function openRevoke(profile:CharacterProfile){
 if(!serverReady.value){store.toast('远端数据库未连接，不能修改人物档案','error');return}
 revokeTarget.value=profile;revokeError.value='';revokeOpen.value=true
}
function closeRevoke(){if(revoking.value)return;revokeOpen.value=false;revokeTarget.value=null;revokeError.value=''}
async function confirmRevoke(){
 const target=revokeTarget.value
 if(!target||revoking.value)return
 revoking.value=true;revokeError.value=''
 try{
  const form=revokeCharacterProfile(characterFormFromProfile(target))
  const built=buildSaveCharacterProfilePayload({form,existing:target,assets:store.state.assets??[]})
  const ok=await store.command({type:'SAVE_CHARACTER_PROFILE',payload:{profile:built.profile}},'人物授权已撤销')
  if(ok){revokeOpen.value=false;revokeTarget.value=null}
  else revokeError.value='撤销失败，授权未变更。请查看页面提示后重试。'
 }catch(error){revokeError.value=message(error)}
 finally{revoking.value=false}
}

onUnmounted(closePreview)
</script>
<template>
<div class="character-library">
 <div class="character-heading">
  <div>
   <h2><Icon name="UserRoundCheck" :size="18"/>人物档案</h2>
   <p>统一管理可复用的人物脸型、外观、声音特质与授权来源；支持正面、侧面、全身、表情、服装五视图编辑与预览。未授权可先存草稿，授权绑定具体素材，跨作品复用前会核对最新版本。</p>
  </div>
  <button type="button" class="btn primary" :disabled="!serverReady||busy" @click="openCreate"><Icon name="Plus" :size="15"/>新建人物档案</button>
 </div>
 <div class="info-strip"><Icon name="ShieldCheck"/><span>{{serverReady?'人物档案保存在远端 MySQL 数据库，跨作品共享；正式合成前会核对最新档案版本、授权与角色版本。':'远端数据库未连接，不能保存人物档案；不会改用浏览器本地存储。'}} 声音克隆只绑定配音工作台真实已选版本；肖像授权覆盖全部已绑定视图，每张都需现有图片为已授权且根授权有效，旧的跨作品素材授权不能替代人物档案自身的授权说明。Commons 免费图片需明确确认获取并在浏览器核对哈希后由你点击保存素材，不自动授权或生成。</span></div>
 <CharacterSearchPanel :query="query" :kind="kind" @select="onSourceSelected" @extracted="onExtracted" @clear-source="clearSourceDraft" @portrait-saved="onPortraitSaved"/>
 <div v-if="sourceDraft" class="character-source-draft" role="status">
  <Icon name="CheckCircle2" :size="14"/>
  <span>来源已保存到草稿：<code>{{sourceDraft}}</code>。新建人物档案时会自动填入来源链接，保存档案后才会写入远端数据库。</span>
  <button type="button" class="btn" :disabled="!serverReady||busy" @click="openCreate"><Icon name="Plus" :size="13"/>用此来源新建人物档案</button>
  <button type="button" class="text-link" @click="sourceDraft=''">清除</button>
 </div>
 <div v-if="savedPortrait" class="character-source-draft" role="status">
  <Icon name="CheckCircle2" :size="14"/>
  <span>公开图片已保存为素材「{{savedPortrait.asset.name}}」（{{savedPortrait.asset.id}}）：许可 {{savedPortrait.license}} · 署名 {{savedPortrait.author}}。不会自动授权声音克隆或肖像复用，也不会自动提交生成。</span>
  <button type="button" class="btn" :disabled="!serverReady||busy" @click="openCreateFromSavedPortrait"><Icon name="Plus" :size="13"/>用此图片新建人物档案</button>
  <button type="button" class="text-link" @click="savedPortrait=null">关闭</button>
 </div>
 <div class="character-toolbar">
  <div class="inline-search"><Icon name="Search" :size="15"/><input v-model="keyword" placeholder="搜索人物名称、年龄感、脸型、外观、标签或来源" aria-label="搜索人物档案"></div>
  <label class="character-filter"><span>授权</span><select v-model="authorizationFilter" aria-label="按授权筛选"><option v-for="item in CHARACTER_AUTHORIZATION_FILTERS" :key="item.id" :value="item.id">{{item.label}}</option></select></label>
  <label class="character-filter"><span>标签</span><select v-model="tagFilter" aria-label="按人物标签筛选"><option value="">全部标签</option><option v-for="tag in tagOptions" :key="tag" :value="tag">{{tag}}</option></select></label>
  <button v-if="filtersActive" type="button" class="btn" @click="clearFilters"><Icon name="RotateCcw" :size="14"/>清空筛选</button>
 </div>
 <div class="character-summary muted small">
  <span>{{profiles.length}} 个人物档案<template v-if="filtersActive"> · 筛选后 {{filteredProfiles.length}} 个</template><template v-if="profiles.length>=MAX_CHARACTER_PROFILES"> · 已达上限 {{MAX_CHARACTER_PROFILES}} 个</template></span>
  <span v-if="store.saving" role="status">正在保存人物档案…</span>
 </div>
 <div v-if="filteredProfiles.length" class="character-grid">
  <CharacterProfileCard v-for="profile in filteredProfiles" :key="profile.id" :profile="profile" :assets="store.state.assets" :voices="voices" :projects="store.state.projects" :server-ready="serverReady" :busy="busy" @preview="previewPortrait" @edit="openEdit" @revoke="openRevoke"/>
 </div>
 <div v-else-if="profiles.length" class="empty-state small-empty">
  <Icon name="FolderSearch" :size="30"/>
  <h3>没有匹配的人物档案</h3>
  <p>当前搜索或筛选条件下没有人物档案，清空筛选后再试。</p>
  <button type="button" class="btn" @click="clearFilters"><Icon name="RotateCcw" :size="14"/>清空筛选</button>
 </div>
 <div v-else class="empty-state small-empty">
  <Icon name="UserRoundCheck" :size="32"/>
  <h2>还没有人物档案</h2>
  <p>先新建人物档案保存脸型、外观、声音特质与真实素材；未授权也可以存草稿，授权后再复用到作品选角。</p>
  <button type="button" class="btn primary" :disabled="!serverReady||busy" @click="openCreate"><Icon name="Plus" :size="15"/>新建人物档案</button>
 </div>
 <CharacterProfileDialog :open="editorOpen" :profile="editingProfile" :prefill-source="prefillSource" :prefill-portrait-asset-id="prefillPortraitAssetId" :assets="store.state.assets" :voices="voices" :voices-loading="voicesLoading" :voices-error="voicesError" :saving="savingProfile" :error="editorError" @close="closeEditor" @save="saveProfile" @refresh-voices="refreshVoices"/>
 <Dialog :open="revokeOpen" title="撤销人物授权" @close="closeRevoke">
  <div class="character-revoke">
   <p v-if="revokeTarget">将撤销人物档案「{{revokeTarget.name}}」的声音克隆与肖像复用授权（肖像授权覆盖全部已绑定视图，视图素材记录保留）。撤销后会同时关闭「允许克隆声音」和「允许肖像复用」，把档案版本从 v{{revokeTarget.revision}} 提升到 v{{revokeTarget.revision+1}}。</p>
   <p>作品里已绑定的旧选角不会自动删除，但正式合成前会因授权已撤销或版本过期而被明确拒绝，需要重新授权并应用选角，或移除过期绑定。档案草稿、来源链接与历史素材本身不会被删除。</p>
   <p v-if="revokeError" class="character-alert" role="alert">{{revokeError}}</p>
   <div class="dialog-actions">
    <button type="button" class="btn" :disabled="revoking" @click="closeRevoke"><Icon name="X" :size="14"/>保留授权</button>
    <button type="button" class="btn primary" :disabled="revoking" @click="confirmRevoke"><Icon name="ShieldCheck" :size="14"/>{{revoking?'撤销中…':'确认撤销授权'}}</button>
   </div>
  </div>
 </Dialog>
 <Dialog :open="!!preview" :title="preview?('肖像预览：'+preview.asset.name):'肖像预览'" wide @close="closePreview">
  <template v-if="preview">
   <img :src="preview.url" class="character-preview" :alt="preview.asset.name">
   <p class="muted small">素材来源：{{preview.asset.source}} · {{(preview.asset.size/1024/1024).toFixed(2)}} MB<template v-if="preview.asset.projectId"> · 关联作品：{{store.state.projects.find(project=>project.id===preview?.asset.projectId)?.title??preview.asset.projectId}}</template><template v-if="previewProfile"> · 人物档案：{{previewProfile.name}}</template></p>
   <div v-if="previewProfile" class="character-preview-views">
    <PortraitViewsPreview :profile="previewProfile" :assets="store.state.assets" @preview="previewPortrait"/>
   </div>
  </template>
 </Dialog>
</div>
</template>
<style scoped>
.character-library{display:flex;flex-direction:column;min-width:0;margin-bottom:26px}
.character-heading{display:flex;align-items:flex-start;justify-content:space-between;gap:16px;flex-wrap:wrap;margin-bottom:14px}
.character-heading h2{display:flex;align-items:center;gap:8px;font-size:18px;color:#252d2a}
.character-heading p{margin:8px 0 0;font-size:11px;line-height:1.8;color:#707684;max-width:78ch}
.character-source-draft{display:flex;align-items:flex-start;gap:8px;margin:0 0 16px;padding:10px 12px;border-radius:8px;background:#edf5ef;color:#356b56;font-size:11px;line-height:1.7;overflow-wrap:anywhere}
.character-source-draft svg{margin-top:2px}
.character-source-draft code{font-family:Consolas,monospace;font-size:10px;background:#fff;padding:2px 5px;border-radius:4px;border:1px solid #dbe8de;overflow-wrap:anywhere}
.character-source-draft .btn{min-height:30px;padding:6px 10px;font-size:10px;flex:none}
.character-source-draft .text-link{flex:none;color:#4d7a64}
.character-toolbar{display:flex;align-items:center;gap:10px;flex-wrap:wrap;margin-bottom:10px}
.character-toolbar .inline-search{flex:1 1 260px;width:auto;min-width:200px}
.character-filter{display:flex;align-items:center;gap:6px;font-size:10px;color:var(--muted);white-space:nowrap}
.character-filter select{width:auto;min-width:128px;min-height:34px;padding:6px 26px 6px 9px;font-size:11px}
.character-summary{display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;margin-bottom:14px}
.character-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(300px,1fr));gap:16px}
.character-revoke{display:flex;flex-direction:column;gap:12px}
.character-revoke p{margin:0;font-size:12px;line-height:1.85;color:#566074}
.character-alert{margin:0;padding:10px 12px;border-radius:7px;background:#fff2ed;color:#a04428;font-size:11px;line-height:1.7;overflow-wrap:anywhere}
.character-preview{display:block;width:100%;max-height:55vh;object-fit:contain;background:#f6f7fa;margin-bottom:14px;border-radius:8px}
.character-preview-views{padding:12px;border:1px solid #e6e9f0;border-radius:9px;background:#fbfcfe}
@media(max-width:700px){
 .character-heading{align-items:stretch}
 .character-heading .btn{width:100%}
 .character-toolbar{align-items:stretch;flex-direction:column}
 .character-toolbar .inline-search,.character-filter{width:100%;min-width:0}
 .character-filter{justify-content:space-between}
 .character-filter select{flex:1;min-width:0}
 .character-grid{grid-template-columns:1fr}
 .character-source-draft{flex-wrap:wrap}
 .character-source-draft .btn{width:100%}
}
@media(max-width:1020px) and (min-width:701px){.character-grid{grid-template-columns:repeat(2,minmax(0,1fr))}}
</style>
