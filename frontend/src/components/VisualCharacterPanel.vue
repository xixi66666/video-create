<script setup lang="ts">
import {computed,reactive,ref,watch} from 'vue'
import {uid,type Asset} from '../lib/domain'
import {useWorkbench} from '../stores/workbench'
import {characterViewEntries,characterViewNames,characterViews,emptyCharacterDraft,validateCharacterDraft,type CharacterDraft,type CharacterView,type VisualCharacter,type VisualCharacterViews} from '../lib/visual-character'
import type {VisualCandidate} from '../lib/visual-candidates'

const props=defineProps<{projectId:string;characters:VisualCharacter[];candidates:VisualCandidate[];assets:Asset[];urls:Record<string,string>}>()
const store=useWorkbench()
const editing=ref(false),error=ref(''),busy=ref(false)
const editingView=ref<CharacterView|null>(null)
const draft=reactive<CharacterDraft>(emptyCharacterDraft())

const imageCandidates=computed(()=>props.candidates.filter(candidate=>candidate.mediaKind==='IMAGE'&&candidate.status!=='REJECTED'))
const assetName=(candidateId:string|undefined)=>props.assets.find(asset=>asset.id===props.candidates.find(candidate=>candidate.id===candidateId)?.assetId)?.name??candidateId??''
const candidateName=(candidateId:string|undefined)=>props.assets.find(asset=>asset.id===props.candidates.find(candidate=>candidate.id===candidateId)?.assetId)?.name??candidateId??''
const draftErrors=computed(()=>validateCharacterDraft({id:draft.id,name:draft.name,description:draft.description,views:draft.views},props.candidates,props.characters))
const usedOtherViews=computed(()=>{
 const used=new Set(Object.entries(draft.views).filter(([view,value])=>value&&view!==editingView.value).map(([,value])=>value))
 return used
})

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
watch(()=>props.projectId,()=>{editing.value=false;error.value='';resetDraft()})
</script>

<template>
 <section class="character-panel" aria-label="作品角色库">
  <div class="character-heading">
   <div><h2>作品角色库</h2><p>为角色独立建档并分配五视图图片，可跨画面需求与批次复用；同一作品内角色名不能重复，不删除历史。</p></div>
   <button class="btn primary" type="button" @click="openNew">新建角色</button>
  </div>
  <p v-if="!characters.length" class="character-empty">还没有角色档案。先抽取图片候选，再把正面、侧面、全身、表情或服装视图分配给角色。</p>
  <div v-else class="character-list">
   <article v-for="character in characters" :key="character.id" class="character-card" :data-character-id="character.id">
    <div class="character-card-head">
     <div><b>{{character.name}}</b><small>版本 {{character.revision}} · 更新于 {{character.updatedAt?new Date(character.updatedAt).toLocaleString('zh-CN'):'未记录'}}</small></div>
     <div class="character-actions"><button class="btn" type="button" @click="openEdit(character)">编辑</button><button class="btn" type="button" @click="cloneCharacter(character)">复制为新角色</button></div>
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
 </section>
</template>

<style scoped>
.character-panel{border:1px solid var(--line,#e3e5ec);border-radius:14px;background:#fff;padding:18px;margin-bottom:20px;color:#293245}
.character-heading{display:flex;justify-content:space-between;align-items:flex-start;gap:14px;flex-wrap:wrap}
.character-heading h2{margin:0 0 6px;font-size:18px}.character-heading p,.character-empty,.character-hint,.character-description{font-size:12px;line-height:1.7;color:#555d6c;margin:0}
.character-list{display:grid;grid-template-columns:repeat(auto-fill,minmax(260px,1fr));gap:14px;margin-top:14px}
.character-card{border:1px solid #e4e6ee;border-radius:10px;padding:12px;min-width:0}
.character-card-head{display:flex;justify-content:space-between;gap:8px;align-items:flex-start;flex-wrap:wrap}
.character-card-head b{font-size:14px}.character-card-head small{display:block;font-size:11px;color:#7a8291;margin-top:4px}
.character-actions{display:flex;gap:6px;flex-wrap:wrap}.character-actions .btn{font-size:11px;padding:5px 8px}
.character-description{margin-top:8px}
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
.character-editor-actions{display:flex;justify-content:flex-end;gap:8px;margin-top:12px}
@media(max-width:700px){.character-panel{padding:14px}.character-view{margin:0 0 8px}.character-editor-actions .btn{flex:1}}
</style>
