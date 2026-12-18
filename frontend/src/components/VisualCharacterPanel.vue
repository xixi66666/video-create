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
   <div><h2>作品角色库</h2><p>为角色独立建档并分配五视图图片，可跨画面需求与批次复用；也可从个人素材库导入已授权人物档案。同一作品内角色名不能重复，不删除历史。</p></div>
   <div class="character-heading-actions">
    <button class="btn" type="button" :disabled="busy" @click="openImport"><Icon name="UserRoundCheck" :size="14"/>从个人库导入角色</button>
    <button class="btn primary" type="button" @click="openNew">新建角色</button>
   </div>
  </div>
  <p v-if="importError&&!importOpen" class="character-error" role="alert">{{importError}}</p>
  <p v-if="!characters.length" class="character-empty">还没有角色档案。先在画面需求中抽取图片候选并手工建档，或从个人素材库导入已授权人物档案。</p>
  <div v-else class="character-list">
   <article v-for="character in characters" :key="character.id" class="character-card" :data-character-id="character.id" :data-profile-id="character.profileId??''" :data-profile-revision="character.profileRevision??''">
    <div class="character-card-head">
     <div><b>{{character.name}}</b><small>版本 {{character.revision}}<template v-if="character.profileId"> · 个人档案 v{{character.profileRevision??'?'}}</template> · 更新于 {{character.updatedAt?new Date(character.updatedAt).toLocaleString('zh-CN'):'未记录'}}</small></div>
     <div class="character-actions"><button v-if="!character.profileId" class="btn" type="button" :disabled="busy" @click="openEdit(character)">编辑</button><button class="btn" type="button" :disabled="busy" @click="cloneCharacter(character)">复制为新角色</button></div>
    </div>
    <div v-if="character.profileId" class="character-origin">
     <span :class="['badge',characterStatuses[character.id]?.stale?'warning':'success']">个人档案 {{characterStatuses[character.id]?.profile?.name??character.profileId}} · v{{character.profileRevision??'?'}}</span>
     <span v-if="!characterStatuses[character.id]?.stale" class="character-origin-ok">来源授权有效</span>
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
   <div class="character-editor-head"><b>{{draft.id?'编辑角色':'新建角色'}}</b><button class="text-link" type="button" :disabled="busy" @click="close">关闭</button></div>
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
.character-panel{border:1px solid var(--line,#e3e5ec);border-radius:14px;background:#fff;padding:18px;margin-bottom:20px;color:#293245}
.character-heading{display:flex;justify-content:space-between;align-items:flex-start;gap:14px;flex-wrap:wrap}
.character-heading h2{margin:0 0 6px;font-size:18px}.character-heading p,.character-empty,.character-hint,.character-description{font-size:12px;line-height:1.7;color:#555d6c;margin:0}
.character-heading-actions{display:flex;gap:8px;flex-wrap:wrap}
.character-list{display:grid;grid-template-columns:repeat(auto-fill,minmax(260px,1fr));gap:14px;margin-top:14px}
.character-card{border:1px solid #e4e6ee;border-radius:10px;padding:12px;min-width:0}
.character-card-head{display:flex;justify-content:space-between;gap:8px;align-items:flex-start;flex-wrap:wrap}
.character-card-head b{font-size:14px;overflow-wrap:anywhere}.character-card-head small{display:block;font-size:11px;color:#7a8291;margin-top:4px;overflow-wrap:anywhere}
.character-actions{display:flex;gap:6px;flex-wrap:wrap}.character-actions .btn{font-size:11px;padding:5px 8px}
.character-origin{display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-top:8px;padding:8px 10px;border-radius:8px;background:#f6f8fc;border:1px solid #e5eaf3;font-size:11px;min-width:0}
.character-origin .badge{white-space:normal;overflow-wrap:anywhere;max-width:100%}
.character-origin-ok{color:#2f5c38;font-size:11px}
.character-stale-reason{margin:0;flex:1 1 100%;color:#8a5a14;line-height:1.6;overflow-wrap:anywhere}
.character-origin .btn{font-size:11px;padding:5px 8px}
.character-description{margin-top:8px;overflow-wrap:anywhere}
.character-views{display:flex;gap:8px;flex-wrap:wrap;margin-top:10px}
.character-view{margin:0;width:82px}.character-view img,.character-view-placeholder{display:block;width:82px;height:82px;object-fit:cover;border-radius:8px;background:#f3f4f8}
.character-view figcaption{font-size:10px;line-height:1.4;color:#555d6c;margin-top:4px;overflow-wrap:anywhere}
.character-view-placeholder{display:grid;place-items:center;color:#8b93a3;font-size:10px;text-align:center;padding:4px}
.character-editor{border-top:1px solid #e4e6ee;margin-top:16px;padding-top:14px}
.character-editor-head{display:flex;justify-content:space-between;align-items:center;margin-bottom:10px}
.character-fields{display:grid;gap:10px}.character-fields label,.character-view-field label{display:grid;gap:5px;font-size:12px;font-weight:600}
.character-panel select,.character-panel input,.character-panel textarea{width:100%;border:1px solid #d7dbe5;border-radius:8px;padding:8px 9px;font:inherit;color:#293245;background:#fff;min-width:0}
.character-view-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:10px;margin-top:12px}
.character-view-field{display:grid;gap:6px;align-content:start}
.character-view-preview{width:100%;height:110px;object-fit:cover;border-radius:8px;background:#f3f4f8}
.character-hint{margin-top:10px}.character-error{font-size:12px;color:#a23d34;background:#fff0ee;padding:8px 10px;border-radius:8px;margin:10px 0}
.character-editor-actions{display:flex;justify-content:flex-end;align-items:center;gap:8px;margin-top:12px;flex-wrap:wrap}
.character-editor-actions .character-hint{margin:0 auto 0 0}
.character-import{display:flex;flex-direction:column;gap:10px;min-width:0}
.character-import-list{display:grid;gap:12px;min-width:0}
.character-import-row{border:1px solid #e4e6ee;border-radius:10px;padding:12px;min-width:0;display:flex;flex-direction:column;gap:8px}
.character-import-head{display:flex;justify-content:space-between;align-items:flex-start;gap:8px;flex-wrap:wrap}
.character-import-head>div{display:flex;align-items:center;gap:6px;flex-wrap:wrap;min-width:0}
.character-import-head b{font-size:14px;overflow-wrap:anywhere}.character-import-head small{font-size:11px}
.character-import-views{display:flex;gap:8px;flex-wrap:wrap}
.character-import-reason{margin:0;font-size:11px;line-height:1.6;color:#a23d34;background:#fff0ee;padding:7px 9px;border-radius:7px;overflow-wrap:anywhere}
.character-import-note{margin:0;font-size:11px;line-height:1.6;color:#555d6c;overflow-wrap:anywhere}
.character-import-actions{display:flex;justify-content:flex-end;gap:8px;flex-wrap:wrap}
@media(max-width:700px){
 .character-panel{padding:14px}.character-view{margin:0 0 8px}
 .character-heading-actions{width:100%}.character-heading-actions .btn{flex:1}
 .character-editor-actions .btn{flex:1}
 .character-import-row{padding:10px}.character-import-actions .btn{width:100%}
}
</style>
