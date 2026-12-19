<script setup lang="ts">
import {computed,inject,onMounted,onUnmounted,ref,watch,type Ref} from 'vue'
import {useWorkbench} from '../stores/workbench'
import Icon from './Icon.vue'
import Dialog from './Dialog.vue'
import CharacterSearchPanel from './CharacterSearchPanel.vue'
import CharacterProfileCard from './CharacterProfileCard.vue'
import CharacterProfileDialog from './CharacterProfileDialog.vue'
import PortraitViewsPreview from './PortraitViewsPreview.vue'
import type {Asset,CharacterProfile} from '../lib/domain'
import {CHARACTER_AUTHORIZATION_FILTERS,MAX_CHARACTER_PROFILES,buildSaveCharacterProfilePayload,characterFormFromProfile,collectCharacterTags,filterCharacterProfiles,parseVoiceList,profilePortraitViews,revokeCharacterProfile,safeCandidateLink,speechVoiceRequest,type CharacterAuthorizationFilter,type CharacterSearchCandidate,type CharacterSearchKind,type VoiceListRole} from '../lib/character-library'

interface LibraryHandoff {key:string;kind:CharacterSearchKind;query:string;candidate:CharacterSearchCandidate}
const props=defineProps<{query?:string;kind?:CharacterSearchKind}>()
const store=useWorkbench()
const libraryHandoff=inject<Ref<LibraryHandoff|null>|null>('casting-library-handoff',null)
const searchPanelRef=ref<InstanceType<typeof CharacterSearchPanel>|null>(null)
watch(()=>libraryHandoff?.value??null,value=>{searchPanelRef.value?.applyHandoff(value)},{flush:'post'})
onMounted(()=>{searchPanelRef.value?.applyHandoff(libraryHandoff?.value??null)})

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
  <div class="character-heading-copy">
   <h2><Icon name="UserRoundCheck" :size="18"/>人物档案</h2>
   <p>统一管理可复用的人物脸型、外观、声音特质与授权来源；支持正面、侧面、全身、表情、服装五视图编辑与预览。未授权可先存草稿，授权绑定具体素材，跨作品复用前会核对最新版本。</p>
  </div>
  <button type="button" class="btn primary character-create-btn" :disabled="!serverReady||busy" @click="openCreate"><Icon name="Plus" :size="15"/>新建人物档案</button>
 </div>
 <div class="info-strip character-storage-note"><Icon name="ShieldCheck"/><span>{{serverReady?'人物档案保存在远端 MySQL 数据库，跨作品共享；正式合成前会核对最新档案版本、授权与角色版本。':'远端数据库未连接，不能保存人物档案；不会改用浏览器本地存储。'}} 声音克隆只绑定配音工作台真实已选版本；肖像授权覆盖全部已绑定视图，每张都需现有图片为已授权且根授权有效，旧的跨作品素材授权不能替代人物档案自身的授权说明。Commons 免费图片需明确确认获取并在浏览器核对哈希后由你点击保存素材，不自动授权或生成。</span></div>
 <CharacterSearchPanel ref="searchPanelRef" :query="query" :kind="kind" @select="onSourceSelected" @extracted="onExtracted" @clear-source="clearSourceDraft" @portrait-saved="onPortraitSaved"/>
 <div v-if="sourceDraft" class="character-source-draft" role="status">
  <span class="draft-icon" aria-hidden="true"><Icon name="CheckCircle2" :size="16"/></span>
  <span class="draft-copy">来源已保存到草稿：<code>{{sourceDraft}}</code>。新建人物档案时会自动填入来源链接，保存档案后才会写入远端数据库。</span>
  <div class="draft-actions">
   <button type="button" class="btn" :disabled="!serverReady||busy" @click="openCreate"><Icon name="Plus" :size="13"/>用此来源新建人物档案</button>
   <button type="button" class="text-link" @click="sourceDraft=''">清除</button>
  </div>
 </div>
 <div v-if="savedPortrait" class="character-source-draft saved" role="status">
  <span class="draft-icon" aria-hidden="true"><Icon name="CheckCircle2" :size="16"/></span>
  <span class="draft-copy">公开图片已保存为素材「{{savedPortrait.asset.name}}」（{{savedPortrait.asset.id}}）：许可 {{savedPortrait.license}} · 署名 {{savedPortrait.author}}。不会自动授权声音克隆或肖像复用，也不会自动提交生成。</span>
  <div class="draft-actions">
   <button type="button" class="btn" :disabled="!serverReady||busy" @click="openCreateFromSavedPortrait"><Icon name="Plus" :size="13"/>用此图片新建人物档案</button>
   <button type="button" class="text-link" @click="savedPortrait=null">关闭</button>
  </div>
 </div>
 <div class="character-toolbar">
  <div class="inline-search character-search-input"><Icon name="Search" :size="16"/><input v-model="keyword" placeholder="搜索人物名称、年龄感、脸型、外观、标签或来源" aria-label="搜索人物档案"></div>
  <label class="character-filter"><span>授权</span><select v-model="authorizationFilter" aria-label="按授权筛选"><option v-for="item in CHARACTER_AUTHORIZATION_FILTERS" :key="item.id" :value="item.id">{{item.label}}</option></select></label>
  <label class="character-filter"><span>标签</span><select v-model="tagFilter" aria-label="按人物标签筛选"><option value="">全部标签</option><option v-for="tag in tagOptions" :key="tag" :value="tag">{{tag}}</option></select></label>
  <button v-if="filtersActive" type="button" class="btn character-clear" @click="clearFilters"><Icon name="RotateCcw" :size="14"/>清空筛选</button>
 </div>
 <div class="character-summary muted small">
  <span>{{profiles.length}} 个人物档案<template v-if="filtersActive"> · 筛选后 {{filteredProfiles.length}} 个</template><template v-if="profiles.length>=MAX_CHARACTER_PROFILES"> · 已达上限 {{MAX_CHARACTER_PROFILES}} 个</template></span>
  <span v-if="store.saving" role="status">正在保存人物档案…</span>
 </div>
 <div v-if="filteredProfiles.length" class="character-grid">
  <CharacterProfileCard v-for="profile in filteredProfiles" :key="profile.id" :profile="profile" :assets="store.state.assets" :voices="voices" :projects="store.state.projects" :server-ready="serverReady" :busy="busy" @preview="previewPortrait" @edit="openEdit" @revoke="openRevoke"/>
 </div>
 <div v-else-if="profiles.length" class="empty-state small-empty character-empty">
  <Icon name="FolderSearch" :size="30"/>
  <h3>没有匹配的人物档案</h3>
  <p>当前搜索或筛选条件下没有人物档案，清空筛选后再试。</p>
  <button type="button" class="btn" @click="clearFilters"><Icon name="RotateCcw" :size="14"/>清空筛选</button>
 </div>
 <div v-else class="empty-state small-empty character-empty">
  <Icon name="UserRoundCheck" :size="32"/>
  <h2>还没有人物档案</h2>
  <p>先新建人物档案保存脸型、外观、声音特质与真实素材；未授权也可以存草稿，授权后再复用到作品选角。</p>
  <button type="button" class="btn primary" :disabled="!serverReady||busy" @click="openCreate"><Icon name="Plus" :size="15"/>新建人物档案</button>
 </div>
 <CharacterProfileDialog :open="editorOpen" :profile="editingProfile" :prefill-source="prefillSource" :prefill-portrait-asset-id="prefillPortraitAssetId" :assets="store.state.assets" :voices="voices" :voices-loading="voicesLoading" :voices-error="voicesError" :saving="savingProfile" :error="editorError" @close="closeEditor" @save="saveProfile" @refresh-voices="refreshVoices"/>
 <Dialog :open="revokeOpen" title="撤销人物授权" @close="closeRevoke">
  <div class="character-revoke">
   <p v-if="revokeTarget" class="character-revoke-lead">将撤销人物档案「{{revokeTarget.name}}」的声音克隆与肖像复用授权（肖像授权覆盖全部已绑定视图，视图素材记录保留）。撤销后会同时关闭「允许克隆声音」和「允许肖像复用」，把档案版本从 v{{revokeTarget.revision}} 提升到 v{{revokeTarget.revision+1}}。</p>
   <p>作品里已绑定的旧选角不会自动删除，但正式合成前会因授权已撤销或版本过期而被明确拒绝，需要重新授权并应用选角，或移除过期绑定。档案草稿、来源链接与历史素材本身不会被删除。</p>
   <p v-if="revokeError" class="character-alert" role="alert">{{revokeError}}</p>
   <div class="dialog-actions character-revoke-actions">
    <button type="button" class="btn" :disabled="revoking" @click="closeRevoke"><Icon name="X" :size="14"/>保留授权</button>
    <button type="button" class="btn primary" :disabled="revoking" @click="confirmRevoke"><Icon name="ShieldCheck" :size="14"/>{{revoking?'撤销中…':'确认撤销授权'}}</button>
   </div>
  </div>
 </Dialog>
 <Dialog :open="!!preview" :title="preview?('肖像预览：'+preview.asset.name):'肖像预览'" wide @close="closePreview">
  <template v-if="preview">
   <img :src="preview.url" class="character-preview" :alt="preview.asset.name">
   <p class="muted small character-preview-meta">素材来源：{{preview.asset.source}} · {{(preview.asset.size/1024/1024).toFixed(2)}} MB<template v-if="preview.asset.projectId"> · 关联作品：{{store.state.projects.find(project=>project.id===preview?.asset.projectId)?.title??preview.asset.projectId}}</template><template v-if="previewProfile"> · 人物档案：{{previewProfile.name}}</template></p>
   <div v-if="previewProfile" class="character-preview-views">
    <PortraitViewsPreview :profile="previewProfile" :assets="store.state.assets" @preview="previewPortrait"/>
   </div>
  </template>
 </Dialog>
</div>
</template>
<style scoped>
.character-library{--cl-ink:var(--ink,#18213D);--cl-muted:var(--muted,#596781);--cl-line:var(--line,#DFE5F0);--cl-accent:var(--accent,#5146E5);--cl-soft:var(--soft,#EEEDFF);display:flex;flex-direction:column;min-width:0;max-width:100%;margin-bottom:28px;color:var(--cl-ink)}
.character-heading{display:flex;align-items:flex-start;justify-content:space-between;gap:14px 20px;flex-wrap:wrap;min-width:0;margin-bottom:14px}
.character-heading-copy{flex:1 1 340px;min-width:0}
.character-heading h2{display:flex;align-items:center;gap:10px;margin:0;font-size:22px;font-weight:650;line-height:1.35;letter-spacing:-.015em;color:var(--cl-ink)}
.character-heading h2 svg{width:36px;height:36px;padding:9px;border-radius:11px;background:var(--cl-soft);color:var(--cl-accent);box-sizing:border-box;flex:none}
.character-heading p{margin:7px 0 0;max-width:78ch;font-size:13px;line-height:1.75;color:var(--cl-muted);overflow-wrap:anywhere}
.character-storage-note{display:flex;align-items:flex-start;gap:10px;margin:0 0 16px;padding:11px 14px;border:1px solid #E6EAF3;border-radius:12px;background:#fff;color:var(--cl-muted);font-size:13px;line-height:1.7}
.character-storage-note svg{width:18px;height:18px;margin-top:2px;flex:none;color:var(--cl-accent)}
.character-storage-note span{flex:1;min-width:0;overflow-wrap:anywhere}
.character-source-draft{display:flex;align-items:flex-start;gap:10px;flex-wrap:wrap;min-width:0;margin:0 0 14px;padding:12px 14px;border:1px solid #D7D3FA;border-radius:12px;background:#F5F4FF;color:#3F4490;font-size:13px;line-height:1.7}
.character-source-draft.saved{border-color:#C9E6DB;background:#F1FAF6;color:#24624E}
.draft-icon{display:grid;place-items:center;width:28px;height:28px;flex:none;border-radius:9px;background:#fff;color:var(--cl-accent);box-shadow:0 1px 2px rgba(24,33,61,.05)}
.character-source-draft.saved .draft-icon{color:var(--green,#08775D)}
.draft-copy{flex:1 1 180px;min-width:0;overflow-wrap:anywhere}
.character-source-draft code{display:inline;padding:1px 5px;border-radius:5px;background:#fff;border:1px solid #DFDCF8;color:#343A85;font-family:ui-monospace,SFMono-Regular,Consolas,monospace;font-size:12px;overflow-wrap:anywhere;word-break:break-all}
.character-source-draft.saved code{border-color:#CFE7DD}
.draft-actions{display:flex;align-items:center;gap:8px;flex-wrap:wrap;flex:none;max-width:100%}
.character-source-draft .text-link{display:inline-flex;align-items:center;min-height:36px;padding:0 4px;border:0;border-radius:6px;background:transparent;color:inherit;font:inherit;font-size:13px;font-weight:600;text-decoration:underline;text-underline-offset:2px;cursor:pointer}
.character-source-draft .text-link:hover{opacity:.78}
.character-source-draft .text-link:focus-visible{outline:2px solid var(--cl-accent);outline-offset:2px}
.character-toolbar{display:flex;align-items:center;gap:8px 10px;flex-wrap:wrap;min-width:0;margin-bottom:10px;padding:10px 12px;border:1px solid #E6EAF3;border-radius:12px;background:#fff}
.character-library .character-search-input{display:flex;align-items:center;gap:8px;flex:1 1 250px;width:auto;min-width:190px;min-height:40px;padding:0 11px;border:1px solid var(--cl-line);border-radius:10px;background:#F8F9FC;color:#7B859C;transition:border-color .15s,background .15s,box-shadow .15s}
.character-library .character-search-input:focus-within{border-color:var(--cl-accent);background:#fff;box-shadow:0 0 0 3px rgba(81,70,229,.13);color:var(--cl-accent)}
.character-library .character-search-input input{flex:1;width:100%;min-width:0;min-height:36px;margin:0;padding:0;border:0;border-radius:0;background:transparent;color:var(--cl-ink);font:inherit;font-size:14px;line-height:1.45;outline:none;box-shadow:none}
.character-library .character-search-input input::placeholder{color:#858FA4}
.character-filter{display:flex;align-items:center;gap:6px;min-width:0;margin:0;font-size:12px;font-weight:600;color:#66728A;white-space:nowrap}
.character-filter select{width:auto;min-width:116px;max-width:184px;min-height:38px;margin:0;padding:6px 26px 6px 9px;border:1px solid var(--cl-line);border-radius:9px;background:#fff;color:var(--cl-ink);font:inherit;font-size:13px;font-weight:500}
.character-filter select:focus-visible{outline:none;border-color:var(--cl-accent);box-shadow:0 0 0 3px rgba(81,70,229,.14)}
.character-summary{display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;margin:0 0 14px;font-size:13px;line-height:1.6;color:var(--cl-muted)}
.character-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(min(100%,292px),1fr));gap:16px;align-items:stretch;min-width:0}
.character-empty{padding:36px 20px;margin:0;border:1px dashed #CFD7E7;border-radius:14px;background:#F8F9FC;color:#7C87A0}
.character-empty>svg{width:52px;height:52px;padding:13px;border-radius:15px;background:var(--cl-soft);color:var(--cl-accent);box-sizing:border-box}
.character-empty h2{font-size:19px;font-weight:650;line-height:1.4;color:var(--cl-ink);margin:0}
.character-empty h3{font-size:17px;font-weight:650;line-height:1.4;color:var(--cl-ink);margin:0}
.character-empty p{max-width:42ch;margin:0;font-size:13px;line-height:1.7;color:var(--cl-muted)}
.character-library .btn{display:inline-flex;align-items:center;justify-content:center;gap:6px;min-height:40px;padding:0 15px;border:1px solid var(--cl-line);border-radius:10px;background:#fff;color:#35415C;font:inherit;font-size:14px;font-weight:600;line-height:1.3;white-space:nowrap;cursor:pointer;box-sizing:border-box;transition:background .15s,border-color .15s,box-shadow .15s}
.character-library .btn:hover:not(:disabled){border-color:#C5CCDE;background:#F5F7FB}
.character-library .btn.primary{border-color:var(--cl-accent);background:var(--cl-accent);color:#fff;box-shadow:0 4px 12px rgba(81,70,229,.18)}
.character-library .btn.primary:hover:not(:disabled){border-color:#4338D1;background:#4338D1}
.character-library .btn:disabled{opacity:.48;cursor:not-allowed;box-shadow:none}
.character-library .btn:focus-visible{outline:2px solid var(--cl-accent);outline-offset:2px}
.character-create-btn{flex:none;min-height:42px;padding:0 16px;font-size:14px!important}
.character-clear{margin-left:auto;min-height:40px!important;font-size:14px!important}
.character-revoke{display:flex;flex-direction:column;gap:12px;min-width:0}
.character-revoke p{margin:0;font-size:14px;line-height:1.85;color:#4F5C74;overflow-wrap:anywhere}
.character-revoke .character-revoke-lead{padding:12px 14px;border:1px solid #F0DCC0;border-radius:11px;background:#FFF9EF;color:#6E4B1E;font-size:13.5px;line-height:1.8}
.character-revoke .character-alert{margin:0;padding:10px 12px;border:1px solid #F4D4CB;border-radius:10px;background:#FDF3EF;color:#963A29;font-size:13px;line-height:1.65}
.character-revoke-actions{display:flex;align-items:center;justify-content:flex-end;gap:10px;flex-wrap:wrap;padding-top:2px}
.character-revoke-actions .btn{flex:0 1 auto}
.character-preview{display:block;width:100%;max-height:55vh;margin-bottom:12px;object-fit:contain;border-radius:12px;background:#111A31}
.character-preview-meta{margin:0 0 12px;font-size:13px;line-height:1.7;color:var(--cl-muted)!important;overflow-wrap:anywhere}
.character-preview-views{padding:12px;border:1px solid #E6EAF3;border-radius:12px;background:#F8F9FC}
@media(max-width:700px){
 .character-heading{align-items:stretch}
 .character-create-btn{width:100%;min-height:44px}
 .character-storage-note{padding:11px 12px}
 .character-source-draft{padding:12px}
 .draft-actions{width:100%}
 .draft-actions .btn{flex:1 1 auto;min-height:44px}
 .character-toolbar{align-items:stretch;flex-direction:column;padding:10px}
 .character-library .character-search-input{flex:1 1 auto;width:100%;min-width:0;min-height:44px}
 .character-library .character-search-input input{font-size:16px;min-height:40px}
 .character-filter{justify-content:space-between;width:100%}
 .character-filter select{flex:1;min-width:0;max-width:none;min-height:44px;font-size:14px}
 .character-clear{width:100%;min-height:44px!important;margin-left:0}
 .character-grid{grid-template-columns:minmax(0,1fr);gap:12px}
 .character-empty{padding:30px 16px}
 .character-revoke-actions{flex-direction:column-reverse;align-items:stretch}
 .character-revoke-actions .btn{width:100%;min-height:44px}
 .character-preview-views{padding:10px}
}
@media(max-width:420px){
 .character-heading h2{font-size:20px}
 .character-heading h2 svg{width:33px;height:33px;padding:8px}
 .character-empty{padding:26px 14px}
 .character-preview{max-height:48vh}
}
@media(prefers-reduced-motion:reduce){
 .character-library .btn,.character-library .character-search-input{transition:none}
}
</style>
