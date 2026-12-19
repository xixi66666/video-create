<script setup lang="ts">
import {computed,reactive,ref,watch} from 'vue'
import {uid,type Asset,type CharacterProfile} from '../lib/domain'
import {useWorkbench} from '../stores/workbench'
import Icon from './Icon.vue'
import Dialog from './Dialog.vue'
import {buildImportProfileCharacterPayload,characterViewEntries,characterViewNames,characterViews,emptyCharacterDraft,importedCharacterStatus,profileImportActionState,validateCharacterDraft,validateProfileForImport,type CharacterDraft,type CharacterView,type ProfileImportState,type VisualCharacter,type VisualCharacterViews} from '../lib/visual-character'
import type {VisualCandidate} from '../lib/visual-candidates'

const props=defineProps<{projectId:string;characters:VisualCharacter[];candidates:VisualCandidate[];assets:Asset[];urls:Record<string,string>}>()
const store=useWorkbench()
const editing=ref(false),error=ref(''),busy=ref(false)
const editingView=ref<CharacterView|null>(null)
const draft=reactive<CharacterDraft>(emptyCharacterDraft())
const importOpen=ref(false),importingId=ref(''),importError=ref('')

const imageCandidates=computed(()=>props.candidates.filter(candidate=>candidate.mediaKind==='IMAGE'&&candidate.status!=='REJECTED'))
const assetName=(candidateId:string|undefined)=>props.assets.find(asset=>asset.id===props.candidates.find(candidate=>candidate.id===candidateId)?.assetId)?.name??candidateId??''
const candidateName=(candidateId:string|undefined)=>props.assets.find(asset=>asset.id===props.candidates.find(candidate=>candidate.id===candidateId)?.assetId)?.name??candidateId??''
const draftErrors=computed(()=>validateCharacterDraft({id:draft.id,name:draft.name,description:draft.description,views:draft.views},props.candidates,props.characters))
const usedOtherViews=computed(()=>{
 const used=new Set(Object.entries(draft.views).filter(([view,value])=>value&&view!==editingView.value).map(([,value])=>value))
 return used
})

const profiles=computed<CharacterProfile[]>(()=>Array.isArray(store.state.characterProfiles)?store.state.characterProfiles:[])
const profileRows=computed(()=>profiles.value.map(profile=>({profile,...profileImportActionState(profile,props.characters,props.assets)})))
const characterStatuses=computed(()=>{
 const map:Record<string,ReturnType<typeof importedCharacterStatus>>={}
 for(const character of props.characters)map[character.id]=importedCharacterStatus(character,profiles.value,props.assets,props.candidates)
 return map
})
const importableCount=computed(()=>profileRows.value.filter(row=>row.action==='IMPORT'||row.action==='UPDATE').length)
function profileRowFor(character:VisualCharacter):(ProfileImportState&{profile:CharacterProfile})|undefined{
 return character.profileId?profileRows.value.find(row=>row.profile.id===character.profileId):undefined
}
function profileAsset(assetId:string|undefined){return assetId?props.assets.find(asset=>asset.id===assetId):undefined}
function profileAssetUrl(assetId:string|undefined){return profileAsset(assetId)?.fileRef??''}
function profileAssetName(assetId:string|undefined){return profileAsset(assetId)?.name??assetId??''}

function resetDraft(character?:VisualCharacter){
 Object.assign(draft,emptyCharacterDraft())
 draft.id=character?.id??''
 draft.name=character?.name??''
 draft.description=character?.description??''
 draft.views={...(character?.views??{})}
 error.value=''
}
function openNew(){resetDraft();editing.value=true}
function openEdit(character:VisualCharacter){resetDraft(character);editing.value=true}
function cloneCharacter(character:VisualCharacter){
 resetDraft(character)
 draft.id=''
 draft.name=`${character.name} 副本`.slice(0,80)
 editing.value=true
}
function close(){if(!busy.value){editing.value=false;error.value=''}}
function availableFor(view:CharacterView,candidateId:string|undefined){
 return imageCandidates.value.filter(candidate=>candidate.id===candidateId||!usedOtherViews.value.has(candidate.id)||draft.views[view]===candidate.id)
}
function setView(view:CharacterView,value:string){
 if(value)draft.views[view]=value
 else delete draft.views[view]
}
function moveOrEditView(view:CharacterView){
 editingView.value=view
}
async function save(){
 error.value=''
 const errors=validateCharacterDraft({id:draft.id,name:draft.name,description:draft.description,views:draft.views},props.candidates,props.characters)
 if(errors.length){error.value=errors[0];return}
 busy.value=true
 try{
  const payload={projectId:props.projectId,id:draft.id||uid('character'),name:draft.name.trim(),description:draft.description.trim(),views:{...draft.views} as VisualCharacterViews}
  if(await store.command({type:'SAVE_VISUAL_CHARACTER',payload},'角色档案已保存')){editing.value=false;resetDraft()}
 }finally{busy.value=false}
}

function openImport(){importError.value='';importOpen.value=true}
function closeImport(){if(!busy.value)importOpen.value=false}
async function runImport(profile:CharacterProfile){
 if(busy.value)return
 importError.value=''
 const validation=validateProfileForImport(profile,props.assets)
 if(!validation.ok){importError.value=validation.reason;return}
 let command:{type:'IMPORT_PROFILE_CHARACTER';payload:{projectId:string;profileId:string;profileRevision:number}}
 try{command=buildImportProfileCharacterPayload({projectId:props.projectId,profileId:profile.id,profileRevision:profile.revision})}
 catch(caught){importError.value=caught instanceof Error?caught.message:'导入参数无效';return}
 busy.value=true;importingId.value=profile.id
 try{
  const ok=await store.command({type:command.type,payload:{...command.payload}},'角色档案已导入作品')
  if(ok){importOpen.value=false;importError.value=''}
  else importError.value='导入失败，未写入作品角色库；请查看页面错误提示中的服务端原因。'
 }finally{busy.value=false;importingId.value=''}
}
function importProfile(profile:CharacterProfile){void runImport(profile)}
function resyncProfile(character:VisualCharacter){
 if(!character.profileId)return
 const profile=profiles.value.find(item=>item.id===character.profileId)
 if(!profile){importError.value='来源人物档案不存在或已删除，无法重新导入';return}
 void runImport(profile)
}

watch(()=>props.projectId,()=>{editing.value=false;error.value='';importOpen.value=false;importError.value='';importingId.value='';resetDraft()})
</script>

<template>
 <section class="character-panel" aria-label="作品角色库">
  <div class="character-heading">
   <div class="character-heading-main"><span class="character-heading-icon" aria-hidden="true"><Icon name="UserRoundCheck" :size="17"/></span><div><h2>作品角色库</h2><p>为角色独立建档并分配五视图图片，可跨画面需求与批次复用；也可从个人素材库导入已授权人物档案。同一作品内角色名不能重复，不删除历史。</p></div></div>
   <div class="character-heading-actions">
    <button class="btn" type="button" :disabled="busy" @click="openImport"><Icon name="UserRoundCheck" :size="14"/>从个人库导入角色</button>
    <button class="btn primary" type="button" @click="openNew"><Icon name="Plus" :size="15"/>新建角色</button>
   </div>
  </div>
  <p v-if="importError&&!importOpen" class="character-error" role="alert">{{importError}}</p>
  <p v-if="!characters.length" class="character-empty">还没有角色档案。先在画面需求中抽取图片候选并手工建档，或从个人素材库导入已授权人物档案。</p>
  <div v-else class="character-list">
   <article v-for="character in characters" :key="character.id" class="character-card" :data-character-id="character.id" :data-profile-id="character.profileId??''" :data-profile-revision="character.profileRevision??''">
    <div class="character-card-head">
     <div class="character-card-title"><b>{{character.name}}</b><small>版本 {{character.revision}}<template v-if="character.profileId"> · 个人档案 v{{character.profileRevision??'?'}}</template> · 更新于 {{character.updatedAt?new Date(character.updatedAt).toLocaleString('zh-CN'):'未记录'}}</small></div>
     <div class="character-actions"><button v-if="!character.profileId" class="btn" type="button" :disabled="busy" @click="openEdit(character)"><Icon name="Pencil" :size="13"/>编辑</button><button class="btn" type="button" :disabled="busy" @click="cloneCharacter(character)"><Icon name="Shapes" :size="13"/>复制为新角色</button></div>
    </div>
    <div v-if="character.profileId" class="character-origin">
     <span :class="['badge',characterStatuses[character.id]?.stale?'warning':'success']">个人档案 {{characterStatuses[character.id]?.profile?.name??character.profileId}} · v{{character.profileRevision??'?'}}</span>
     <span v-if="!characterStatuses[character.id]?.stale" class="character-origin-ok"><Icon name="ShieldCheck" :size="13"/>来源授权有效</span>
     <template v-else>
      <p class="character-stale-reason" role="status">{{characterStatuses[character.id]?.reason}}</p>
      <button v-if="profileRowFor(character)?.action==='UPDATE'" class="btn" type="button" :disabled="busy" @click="resyncProfile(character)">{{importingId===character.profileId?'导入中…':`重新导入 v${profileRowFor(character)!.profile.revision}`}}</button>
     </template>
    </div>
    <p v-if="character.description" class="character-description">{{character.description}}</p>
    <div class="character-views">
     <figure v-for="entry in characterViewEntries(character)" :key="entry.view" class="character-view">
      <img v-if="urls[entry.candidateId]" :src="urls[entry.candidateId]" :alt="`${character.name} ${entry.label}`"/>
      <div v-else class="character-view-placeholder">无预览</div>
      <figcaption>{{entry.label}} · {{candidateName(entry.candidateId)}}</figcaption>
     </figure>
     <span v-if="!characterViewEntries(character).length" class="character-empty">尚未分配视图</span>
    </div>
   </article>
  </div>
  <div v-if="editing" class="character-editor" role="dialog" aria-label="角色档案编辑">
   <div class="character-editor-head"><b><Icon name="Pencil" :size="14"/>{{draft.id?'编辑角色':'新建角色'}}</b><button class="text-link" type="button" :disabled="busy" @click="close">关闭</button></div>
   <p v-if="!imageCandidates.length" class="character-empty" role="status">本作品还没有未淘汰的图片候选，请先在画面需求中抽取并导入图片候选。</p>
   <div class="character-fields">
    <label>角色名称<input v-model="draft.name" aria-label="角色名称" maxlength="80" required placeholder="例如：林晚" :disabled="busy"></label>
    <label>人物特征与描述<textarea v-model="draft.description" aria-label="角色描述" maxlength="2000" rows="3" placeholder="可用于提示词的外貌、服装、气质特征" :disabled="busy"></textarea></label>
   </div>
   <div class="character-view-grid">
    <div v-for="view in characterViews" :key="view" class="character-view-field">
     <label>{{characterViewNames[view]}}视图图片
      <select :value="draft.views[view]??''" :aria-label="`${characterViewNames[view]}视图图片`" :disabled="busy" @change="setView(view,($event.target as HTMLSelectElement).value)" @focus="moveOrEditView(view)">
       <option value="">未分配</option>
       <option v-for="candidate in availableFor(view,draft.views[view])" :key="candidate.id" :value="candidate.id">{{assetName(candidate.id)}}</option>
      </select>
     </label>
     <img v-if="draft.views[view]&&urls[draft.views[view]!]" :src="urls[draft.views[view]!]" :alt="`${characterViewNames[view]}预览`" class="character-view-preview"/>
     <span v-else class="character-view-placeholder">未分配图片</span>
    </div>
   </div>
   <p class="character-hint">至少分配一个视图；不同视图须使用不同图片，图片必须来自本作品未淘汰的图片候选。</p>
   <p v-if="error" class="character-error" role="alert">{{error}}</p>
   <div class="character-editor-actions">
    <button class="btn" type="button" :disabled="busy" @click="close">取消</button>
    <button class="btn primary" type="button" :disabled="busy||!!draftErrors.length" @click="save">{{busy?'保存中…':'保存角色'}}</button>
   </div>
  </div>
  <Dialog :open="importOpen" title="从个人素材库导入角色档案" wide @close="closeImport">
   <div class="character-import">
    <p class="character-hint">只导入已开启肖像复用授权、授权说明完整且每张视图素材均已批准复用的个人人物档案。导入后会生成作品内图片候选并保留来源档案版本；同一版本重复导入不会重复创建，档案更新后需要在本页显式重新导入。</p>
    <p v-if="importError" class="character-error" role="alert">{{importError}}</p>
    <div v-if="!profiles.length" class="character-empty" role="status">个人素材库里还没有人物档案。请先在「素材库 → 人物档案」新建档案、绑定肖像视图并完成授权。</div>
    <div v-else class="character-import-list">
     <article v-for="row in profileRows" :key="row.profile.id" class="character-import-row" :data-import-profile-id="row.profile.id" :data-import-profile-revision="row.profile.revision">
      <div class="character-import-head">
       <div><b>{{row.profile.name}}</b><span class="badge neutral">档案 v{{row.profile.revision}}</span><span :class="['badge',row.profile.portraitAllowed?'success':'neutral']">{{row.profile.portraitAllowed?'已授权肖像复用':'未授权肖像复用'}}</span></div>
       <small class="muted">{{row.profile.ageGroup||'年龄感未填写'}}</small>
      </div>
      <p v-if="row.profile.appearance" class="character-description">{{row.profile.appearance}}</p>
      <div v-if="row.entries.length" class="character-import-views">
       <figure v-for="entry in row.entries" :key="entry.view" class="character-view">
        <img v-if="profileAssetUrl(entry.assetId)" :src="profileAssetUrl(entry.assetId)" :alt="`${row.profile.name} ${entry.label}视图`"/>
        <div v-else class="character-view-placeholder">素材缺失</div>
        <figcaption>{{entry.label}} · {{profileAssetName(entry.assetId)}}</figcaption>
       </figure>
      </div>
      <p v-else class="character-empty">尚未绑定可导入的肖像视图。</p>
      <p v-if="row.action==='BLOCKED'" class="character-import-reason" role="alert">{{row.reason}}</p>
      <p v-else-if="row.action==='IMPORTED'" class="character-import-note" role="status">当前作品已导入此版本（v{{row.profile.revision}}），不会重复创建。</p>
      <p v-else-if="row.action==='UPDATE'" class="character-import-note" role="status">作品已导入旧版 v{{row.existing?.profileRevision??'?'}}；如需更新到 v{{row.profile.revision}} 请点击显式重新导入。</p>
      <p v-else class="character-import-note" role="status">将导入正面等已绑定视图，并在本作品创建对应图片候选供 H3 角色参考使用。</p>
      <div class="character-import-actions">
       <button class="btn primary" type="button" :disabled="busy||row.action==='BLOCKED'||row.action==='IMPORTED'" @click="importProfile(row.profile)">{{importingId===row.profile.id?'导入中…':row.label}}</button>
      </div>
     </article>
    </div>
    <div class="character-editor-actions">
     <span class="character-hint">可导入 {{importableCount}} 个档案</span>
     <button class="btn" type="button" :disabled="busy" @click="closeImport">关闭</button>
    </div>
   </div>
  </Dialog>
 </section>
</template>

<style scoped>
.character-panel{min-width:0;padding:16px 18px;border:1px solid var(--line,#DFE5F0);border-radius:var(--radius,14px);background:var(--surface,#fff);color:var(--ink,#18213D);font-size:14px}
.character-panel *{box-sizing:border-box}
.character-heading{display:flex;justify-content:space-between;align-items:flex-start;gap:12px 16px;flex-wrap:wrap;min-width:0}
.character-heading-main{display:flex;align-items:flex-start;gap:10px;flex:1 1 300px;min-width:0}
.character-heading-icon{display:grid;place-items:center;flex:none;width:34px;height:34px;border-radius:10px;background:var(--soft,#EEEDFF);color:var(--accent,#5146E5)}
.character-heading-main>div{min-width:0}
.character-heading h2{margin:0 0 3px;font-size:17px;font-weight:650;line-height:1.35;color:var(--ink,#18213D)}
.character-heading p,.character-empty,.character-hint,.character-description{margin:0;font-size:12px;line-height:1.6;color:var(--muted,#596781);overflow-wrap:anywhere}
.character-heading-actions{display:flex;gap:8px;flex-wrap:wrap;min-width:0}
.character-panel .btn{display:inline-flex;align-items:center;justify-content:center;gap:6px;min-height:38px;margin:0;padding:0 13px;border:1px solid #DCE1EC;border-radius:10px;background:#fff;color:#2B3350;font-size:13px;font-weight:600;line-height:1.2;white-space:nowrap;cursor:pointer;box-shadow:none;transform:none;transition:background .15s,border-color .15s}
.character-panel .btn:hover:not(:disabled){background:#F5F6FB;border-color:#C7CDDE;transform:none}
.character-panel .btn.primary{background:var(--accent,#5146E5);border-color:var(--accent,#5146E5);color:#fff}
.character-panel .btn.primary:hover:not(:disabled){background:#4338D1;border-color:#4338D1}
.character-panel .btn:disabled{opacity:.48;cursor:not-allowed}
.character-panel .btn:focus-visible,.character-panel .text-link:focus-visible,.character-panel select:focus-visible,.character-panel input:focus-visible,.character-panel textarea:focus-visible{outline:2px solid var(--accent,#5146E5);outline-offset:2px}
.character-panel .text-link{display:inline-flex;align-items:center;min-height:34px;padding:0 4px;border:0;border-radius:4px;background:none;color:var(--accent,#5146E5);font-size:13px;font-weight:500;cursor:pointer}
.character-panel .text-link:hover{text-decoration:underline}
.character-panel .badge{display:inline-flex;align-items:center;flex:none;max-width:100%;padding:3px 8px;border-radius:999px;background:#F1F3F9;color:#4A536A;font-size:12px;font-weight:600;line-height:1.4;white-space:normal;overflow-wrap:anywhere}
.character-panel .badge.success{background:#E7F5EF;color:var(--green,#08775D)}
.character-panel .badge.warning{background:#FFF4E5;color:#8A5A14}
.character-panel .badge.neutral{background:#F1F3F9;color:#4A536A}
.character-panel .character-empty{display:block;padding:12px;border:1px dashed #D8DEEB;border-radius:10px;background:#FAFBFE}
.character-list{display:grid;grid-template-columns:repeat(auto-fill,minmax(min(100%,270px),1fr));gap:12px;margin-top:14px}
.character-card{display:flex;flex-direction:column;gap:8px;min-width:0;padding:12px;border:1px solid #E3E7F1;border-radius:12px;background:#FAFBFE}
.character-card-head{display:flex;justify-content:space-between;gap:8px;align-items:flex-start;flex-wrap:wrap;min-width:0}
.character-card-title{min-width:0;flex:1 1 140px}
.character-card-head b{display:block;font-size:14px;font-weight:650;line-height:1.4;color:var(--ink,#18213D);overflow-wrap:anywhere}
.character-card-head small{display:block;margin-top:3px;font-size:12px;line-height:1.5;color:var(--muted,#596781);overflow-wrap:anywhere}
.character-actions{display:flex;gap:6px;flex-wrap:wrap}
.character-actions .btn{min-height:34px;padding:0 9px;font-size:12px}
.character-origin{display:flex;align-items:center;gap:6px 8px;flex-wrap:wrap;min-width:0;padding:8px 10px;border:1px solid #E3E7F1;border-radius:9px;background:#fff;font-size:12px}
.character-origin-ok{display:inline-flex;align-items:center;gap:4px;color:var(--green,#08775D);font-size:12px;font-weight:500}
.character-stale-reason{flex:1 1 100%;margin:0;color:#8A5A14;font-size:12px;line-height:1.55;overflow-wrap:anywhere}
.character-origin .btn{min-height:32px;padding:0 9px;font-size:12px}
.character-description{margin-top:2px}
.character-views{display:flex;gap:8px;flex-wrap:wrap;margin-top:2px;min-width:0}
.character-view{margin:0;width:84px;min-width:0}
.character-view img,.character-view-placeholder{display:grid;place-items:center;width:84px;height:84px;object-fit:cover;border-radius:10px;background:#ECF0F7;border:1px solid #DFE5F0;color:#7B849B;font-size:11px;line-height:1.35;text-align:center;padding:4px;overflow:hidden}
.character-view figcaption{margin-top:4px;font-size:11px;line-height:1.4;color:var(--muted,#596781);overflow-wrap:anywhere}
.character-editor{margin-top:14px;padding-top:14px;border-top:1px solid #EEF1F7;min-width:0}
.character-editor-head{display:flex;justify-content:space-between;align-items:center;gap:10px;margin-bottom:10px}
.character-editor-head b{display:inline-flex;align-items:center;gap:6px;font-size:14px;font-weight:650;color:var(--ink,#18213D)}
.character-editor-head b svg{color:var(--accent,#5146E5)}
.character-fields{display:grid;grid-template-columns:minmax(0,1fr);gap:10px;min-width:0}
.character-fields label,.character-view-field label{display:grid;gap:5px;min-width:0;font-size:12px;font-weight:600;line-height:1.45;color:#2B3350}
.character-panel select,.character-panel input:not([type=checkbox]):not([type=radio]),.character-panel textarea{width:100%;min-width:0;min-height:40px;padding:8px 10px;border:1px solid #D9DEEB;border-radius:10px;font:inherit;font-size:13px;line-height:1.5;color:#1E2540;background:#fff;box-sizing:border-box}
.character-panel textarea{resize:vertical;min-height:80px;line-height:1.65}
.character-panel select:focus,.character-panel input:focus,.character-panel textarea:focus{outline:none;border-color:var(--accent,#5146E5);box-shadow:0 0 0 3px rgba(81,70,229,.14)}
.character-view-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,140px),1fr));gap:10px;margin-top:12px}
.character-view-field{display:grid;gap:6px;align-content:start;min-width:0}
.character-view-preview{width:100%;height:112px;object-fit:cover;border-radius:10px;background:#ECF0F7;border:1px solid #DFE5F0}
.character-hint{margin-top:10px}
.character-error{margin:10px 0;padding:9px 11px;border:1px solid #F5DAD2;border-radius:9px;background:#FFF3EF;color:#9A3A2A;font-size:12px;line-height:1.55;overflow-wrap:anywhere}
.character-editor-actions{display:flex;justify-content:flex-end;align-items:center;gap:8px;margin-top:12px;flex-wrap:wrap}
.character-editor-actions .character-hint{margin:0 auto 0 0}
.character-import{display:flex;flex-direction:column;gap:10px;min-width:0}
.character-import-list{display:grid;grid-template-columns:minmax(0,1fr);gap:10px;min-width:0}
.character-import-row{display:flex;flex-direction:column;gap:8px;min-width:0;padding:12px;border:1px solid #E3E7F1;border-radius:12px;background:#FAFBFE}
.character-import-head{display:flex;justify-content:space-between;align-items:flex-start;gap:6px 10px;flex-wrap:wrap;min-width:0}
.character-import-head>div{display:flex;align-items:center;gap:6px;flex-wrap:wrap;min-width:0}
.character-import-head b{font-size:14px;font-weight:650;color:var(--ink,#18213D);overflow-wrap:anywhere}
.character-import-head small{font-size:12px;color:var(--muted,#596781)}
.character-import-views{display:flex;gap:8px;flex-wrap:wrap;min-width:0}
.character-import-reason{margin:0;padding:8px 10px;border:1px solid #F5DAD2;border-radius:9px;background:#FFF3EF;color:#9A3A2A;font-size:12px;line-height:1.55;overflow-wrap:anywhere}
.character-import-note{margin:0;font-size:12px;line-height:1.55;color:var(--muted,#596781);overflow-wrap:anywhere}
.character-import-actions{display:flex;justify-content:flex-end;gap:8px;flex-wrap:wrap}
.character-import-actions .btn{min-height:38px}
/* 导入弹窗内容位于子组件插槽，按面板范围补充字段样式 */
.character-panel :deep(.dialog){border-radius:16px;color:var(--ink,#18213D)}
.character-panel :deep(.dialog-header){border-bottom-color:var(--line,#DFE5F0)}
.character-panel :deep(.dialog-header h2){font-size:17px;font-weight:650;color:var(--ink,#18213D)}
.character-panel :deep(.dialog-content){padding:16px 18px 18px}
.character-panel input[type=checkbox]:focus-visible,.character-panel input[type=radio]:focus-visible{outline:2px solid var(--accent,#5146E5);outline-offset:2px}
@media(max-width:700px){
 .character-panel{padding:14px}
 .character-heading-actions{width:100%}
 .character-heading-actions .btn{flex:1 1 auto;min-height:42px}
 .character-card-head{flex-direction:column}
 .character-actions{width:100%}
 .character-actions .btn{flex:1 1 auto;min-height:38px}
 .character-editor-actions .btn{flex:1 1 auto;min-height:42px}
 .character-import-row{padding:10px}
 .character-import-actions .btn{width:100%;min-height:42px}
 .character-panel select,.character-panel input:not([type=checkbox]):not([type=radio]),.character-panel textarea{min-height:44px;font-size:16px}
 .character-view-grid{grid-template-columns:repeat(auto-fit,minmax(min(100%,120px),1fr))}
}
@media(prefers-reduced-motion:reduce){.character-panel .btn{transition:none}}
</style>
