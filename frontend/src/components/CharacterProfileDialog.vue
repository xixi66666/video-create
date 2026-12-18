<script setup lang="ts">
import {computed,reactive,ref,watch} from 'vue'
import Icon from './Icon.vue'
import Dialog from './Dialog.vue'
import CharacterVoicePicker from './CharacterVoicePicker.vue'
import PortraitViewsEditor from './PortraitViewsEditor.vue'
import FaceGeometryPanel from './FaceGeometryPanel.vue'
import {uid,type Asset,type CharacterProfile,type PortraitView} from '../lib/domain'
import {MAX_CHARACTER_AGE_GROUP,MAX_CHARACTER_APPEARANCE,MAX_CHARACTER_FACE_SHAPE,MAX_CHARACTER_NAME,MAX_CHARACTER_RIGHTS_NOTE,MAX_CHARACTER_SOURCE_URL,PORTRAIT_VIEWS,bindCharacterPortrait,bindCharacterPortraitView,bindCharacterVoice,buildSaveCharacterProfilePayload,characterFormFromProfile,characterFormPortraitViews,clearCharacterVoice,emptyCharacterForm,findSelectedVoiceRole,isPortraitImageAsset,portraitAuthorizationIssues,profileVoiceLabel,safeDraftSourceUrl,type CharacterFormState,type VoiceListRole} from '../lib/character-library'

const props=withDefaults(defineProps<{open:boolean;profile:CharacterProfile|null;prefillSource?:string;prefillPortraitAssetId?:string;assets:Asset[];voices:VoiceListRole[];voicesLoading?:boolean;voicesError?:string;saving?:boolean;error?:string}>(),{prefillSource:'',prefillPortraitAssetId:'',voicesLoading:false,voicesError:'',saving:false,error:''})
const emit=defineEmits<{close:[];save:[profile:CharacterProfile];refreshVoices:[]}>()

const form=reactive<CharacterFormState>(emptyCharacterForm())
const newId=ref('')
const localError=ref('')
const voicePickerOpen=ref(false)
const authorizationResetNotice=ref(false)

const portraitViewsForForm=computed(()=>characterFormPortraitViews(form))
const hasAnyPortraitView=computed(()=>Object.keys(portraitViewsForForm.value).length>0)
const portraitViewCount=computed(()=>Object.keys(portraitViewsForForm.value).length)
const portraitIssues=computed(()=>portraitAuthorizationIssues({portraitAssetId:form.portraitAssetId,portraitViews:form.portraitViews,portraitAllowed:form.portraitAllowed,rightsNote:form.rightsNote},props.assets))
const faceGeometryAssets=computed<Partial<Record<PortraitView,Asset>>>(()=>{
 const result:Partial<Record<PortraitView,Asset>>={}
 const views=portraitViewsForForm.value
 for(const view of PORTRAIT_VIEWS){
  const assetId=views[view]
  if(!assetId)continue
  const asset=props.assets.find(item=>item.id===assetId)
  if(asset&&isPortraitImageAsset(asset))result[view]=asset
 }
 return result
})
const currentVoiceSelected=computed(()=>!!findSelectedVoiceRole(props.voices,form.voiceRoleId,form.voiceVersion))
const authorizationRequired=computed(()=>form.voiceAllowed||form.portraitAllowed)
watch(()=>form.portraitAllowed,value=>{if(value)authorizationResetNotice.value=false})

watch([()=>props.open,()=>props.profile?.id,()=>props.profile?.revision,()=>props.prefillPortraitAssetId],([open])=>{
 if(!open)return
 let initial:CharacterFormState
 if(props.profile)initial=characterFormFromProfile(props.profile)
 else{
  const empty=emptyCharacterForm()
  initial={...empty,portraitViews:{...empty.portraitViews},sourceUrl:safeDraftSourceUrl(props.prefillSource)}
  if(props.prefillPortraitAssetId){
   const asset=props.assets.find(item=>item.id===props.prefillPortraitAssetId)
   if(asset&&isPortraitImageAsset(asset)){initial.portraitViews={...initial.portraitViews,front:asset.id};initial.portraitAssetId=asset.id}
  }
 }
 Object.assign(form,initial)
 newId.value=props.profile?.id??uid('character')
 localError.value=''
 voicePickerOpen.value=false
 authorizationResetNotice.value=false
})

function close(){if(!props.saving)emit('close')}

function onPortraitViewChange(view:PortraitView,assetId:string){
 const wasAllowed=form.portraitAllowed===true
 const next=view==='front'?bindCharacterPortrait({...form},assetId):bindCharacterPortraitView({...form},view,assetId)
 Object.assign(form,next)
 if(wasAllowed&&form.portraitAllowed===false)authorizationResetNotice.value=true
}

function onFaceSuggest(value:string){
 if(typeof value!=='string')return
 form.faceShape=value.trim().slice(0,MAX_CHARACTER_FACE_SHAPE)
}

function onBindVoice(roleId:string,version:string){
 Object.assign(form,bindCharacterVoice({...form},roleId,version))
 voicePickerOpen.value=false
}

function clearVoice(){
 if(!form.voiceRoleId&&!form.voiceVersion)return
 Object.assign(form,clearCharacterVoice({...form}))
 voicePickerOpen.value=false
}

function submit(){
 if(props.saving)return
 localError.value=''
 try{
  const built=buildSaveCharacterProfilePayload({form:{...form,portraitViews:{...form.portraitViews}},existing:props.profile,id:props.profile?.id??newId.value,assets:props.assets})
  emit('save',built.profile)
 }catch(error){localError.value=error instanceof Error?error.message:'人物档案信息无效'}
}
</script>
<template>
<Dialog :open="open" :title="profile?'编辑人物档案':'新建人物档案'" wide @close="close">
 <form class="character-profile-form" @submit.prevent="submit">
  <div class="character-form-intro">
   <p v-if="profile">档案编号 <code>{{profile.id}}</code> · 当前 v{{profile.revision}}，保存后会递增到 v{{profile.revision+1}}。修改授权或绑定素材会提升版本，旧选角绑定需重新应用。</p>
   <p v-else>新档案编号由前端 uid('character') 生成，保存时提交 revision=0，由服务端写入从 v1 开始。未授权也可以先保存草稿。</p>
  </div>
  <div class="character-form-grid">
   <label>人物名称<span class="required">*</span><input v-model="form.name" :maxlength="MAX_CHARACTER_NAME" placeholder="例如：说书人阿青" aria-label="人物名称" :disabled="saving" required></label>
   <label>年龄感<input v-model="form.ageGroup" :maxlength="MAX_CHARACTER_AGE_GROUP" placeholder="自由短文本，例如：青年女性 / 中年男性" aria-label="年龄感" :disabled="saving"><small>中文自由短文本，不使用固定枚举；不确定可留空。</small></label>
   <label>脸型<input v-model="form.faceShape" :maxlength="MAX_CHARACTER_FACE_SHAPE" placeholder="例如：鹅蛋脸、下颌线清晰" aria-label="脸型" :disabled="saving"><small>可手动填写，或使用下方人脸几何面板的建议；只有主动点击采用才会写入当前编辑，仍需保存档案。</small></label>
   <label>标签<input v-model="form.tagsText" maxlength="400" placeholder="用逗号分隔，例如：古风、青年、旁白" aria-label="人物标签" :disabled="saving"><small>逗号、顿号或分号分隔，重复与空白自动去除。</small></label>
   <label class="character-span-2">声音特质<input v-model="form.voiceTraitsText" maxlength="400" placeholder="用逗号分隔，例如：清澈、语速偏慢、气息柔和" aria-label="声音特质" :disabled="saving"><small>描述音色与表达习惯，便于选角匹配；不是真实声音记录。</small></label>
   <label class="character-span-2">外观特征<textarea v-model="form.appearance" rows="3" :maxlength="MAX_CHARACTER_APPEARANCE" placeholder="发型、服装、体型、肤色、标志物、气质与镜头注意点" aria-label="外观特征" :disabled="saving"/></label>
  </div>
  <section class="character-form-section">
   <h3><Icon name="Shapes" :size="15"/>人脸几何辅助</h3>
   <p class="character-section-note">从当前已绑定的肖像视图在本机分析脸型比例建议；仅用于填写脸型文字参考，不保存原始人脸关键点或身份特征向量。只有你主动点击采用才会写入编辑中的脸型，仍需保存人物档案。</p>
   <FaceGeometryPanel :assets="faceGeometryAssets" @suggest="onFaceSuggest"/>
  </section>
  <section class="character-form-section">
   <h3><Icon name="Images" :size="15"/>五视图肖像与预览</h3>
   <PortraitViewsEditor :assets="assets" :views="portraitViewsForForm" :disabled="saving" @change="onPortraitViewChange"/>
   <p v-if="authorizationResetNotice" class="character-alert" role="status">已更换肖像视图，已自动取消「允许肖像复用」勾选；请核对全部视图后重新勾选授权。</p>
   <p v-if="form.portraitAllowed&&!hasAnyPortraitView" class="character-alert" role="alert">开启肖像复用授权前必须绑定至少一个视图的肖像图片素材。</p>
   <p v-if="portraitIssues.length" class="character-alert" role="alert">{{portraitIssues.join('；')}}</p>
   <p v-if="form.portraitAllowed" class="muted small">肖像复用授权覆盖当前全部 {{portraitViewCount}} 个已绑定视图；每一张都必须为已授权图片且根授权有效，授权用途说明对全部视图生效。</p>
   <p class="muted small">旧「肖像图片素材」与正面视图等价；视图值保存为全局素材编号。启用肖像复用授权时逐张需已授权（APPROVED）且根授权有效；更换任意视图都会自动取消授权勾选，需要重新确认并重新勾选授权；保存时仍需人工确认，不保存原始人脸关键点或身份特征向量。</p>
  </section>
  <section class="character-form-section">
   <h3><Icon name="AudioLines" :size="15"/>声音绑定</h3>
   <div class="character-binding-current">
    <div><span class="muted small">当前绑定</span><b>{{profileVoiceLabel(form,voices)}}</b></div>
    <div class="character-binding-badges">
     <span v-if="!form.voiceRoleId" class="badge neutral">未绑定</span>
     <span v-else-if="currentVoiceSelected" class="badge success">真实已选版本</span>
     <span v-else-if="!voicesLoading" class="badge warning">不在当前已选版本列表</span>
     <span v-if="form.voiceAllowed" class="badge success">允许克隆</span>
    </div>
   </div>
   <p v-if="form.voiceRoleId&&!voicesLoading&&!currentVoiceSelected" class="muted small">当前绑定的角色版本可能已撤销、改名或尚未从声音库读取；请刷新声音库后重新选择真实已选版本，或清除绑定。已授权档案在正式合成前会再次核对最新版本与角色号。</p>
   <div class="character-actions">
    <button type="button" class="btn" :disabled="saving" @click="voicePickerOpen=!voicePickerOpen"><Icon name="AudioLines" :size="14"/>{{voicePickerOpen?'收起声音选择':'从声音库选择'}}</button>
    <button v-if="form.voiceRoleId||form.voiceVersion" type="button" class="btn" :disabled="saving" @click="clearVoice"><Icon name="X" :size="13"/>清除绑定</button>
   </div>
   <p v-if="voicesError" class="character-alert" role="alert">{{voicesError}}</p>
   <CharacterVoicePicker v-if="voicePickerOpen" :roles="voices" :loading="voicesLoading" :error="voicesError" :current-role-id="form.voiceRoleId" :current-version="form.voiceVersion" @refresh="emit('refreshVoices')" @bind="onBindVoice"/>
  </section>
  <section class="character-form-section">
   <h3><Icon name="ShieldCheck" :size="15"/>来源与授权</h3>
   <label>来源链接<input v-model="form.sourceUrl" type="url" :maxlength="MAX_CHARACTER_SOURCE_URL" placeholder="可选，仅支持不含凭据的 HTTP(S) 来源地址" aria-label="来源链接" :disabled="saving"><small>可从上方来源搜索的候选选用为来源；链接不能包含 token、signature、api_key、credential、password、auth、expires 等临时敏感参数或 # 片段，普通视频 id 参数会保留；检索词与他人姓名等信息不会随档案自动外发。</small></label>
   <label>授权说明<span v-if="authorizationRequired" class="required">*</span><textarea v-model="form.rightsNote" rows="3" :maxlength="MAX_CHARACTER_RIGHTS_NOTE" placeholder="例如：已获得本人授权，允许本项目克隆声音并复用肖像全部视图，期限与平台限制如下" aria-label="授权说明" :disabled="saving"/><small>任一授权开启时必填。肖像复用授权与授权说明覆盖全部已绑定视图；素材库的跨作品复用授权不能替代这里的授权说明。</small></label>
   <div class="character-auth-grid">
    <label class="character-check"><input v-model="form.voiceAllowed" type="checkbox" :disabled="saving"> 允许克隆声音（voiceAllowed）</label>
    <label class="character-check"><input v-model="form.portraitAllowed" type="checkbox" :disabled="saving"> 允许肖像复用（portraitAllowed）</label>
   </div>
   <p v-if="form.voiceAllowed&&!form.voiceRoleId" class="character-alert" role="alert">开启声音克隆授权前，必须先绑定声音库中真实已选版本的声音角色。</p>
   <p v-if="form.voiceAllowed&&!form.rightsNote.trim()" class="muted small">启用声音克隆授权必须填写授权说明；未授权可以先保存草稿。</p>
   <p v-if="form.voiceAllowed||form.portraitAllowed" class="muted small">更换声音绑定或任意肖像视图会自动取消对应授权勾选，需要明确重新勾选授权；撤销授权会提升档案版本并使旧选角绑定失效。</p>
  </section>
  <p v-if="localError||error" class="character-alert" role="alert">{{localError||error}}</p>
  <div class="dialog-actions">
   <button type="button" class="btn" :disabled="saving" @click="close"><Icon name="X" :size="14"/>取消</button>
   <button type="submit" class="btn primary" :disabled="saving"><Icon name="Save" :size="14"/>{{saving?'保存中…':'保存人物档案'}}</button>
  </div>
 </form>
</Dialog>
</template>
<style scoped>
:deep(.dialog-content){max-height:calc(90dvh - 66px);overflow-y:auto}
.character-profile-form{display:flex;flex-direction:column;gap:18px;min-width:0}
.character-form-intro p{margin:0;font-size:11px;line-height:1.8;color:#647089}
.character-form-intro code{font-family:Consolas,monospace;font-size:10px;background:#f1f3f8;padding:2px 5px;border-radius:4px;overflow-wrap:anywhere}
.character-form-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:14px}
.character-form-grid label,.character-form-section label{display:flex;flex-direction:column;gap:6px;font-size:11px;font-weight:500;color:#3c4557}
.character-form-grid label>small,.character-form-section label>small{font-size:10px;line-height:1.7;color:#7c8575;font-weight:400}
.character-form-grid input,.character-form-grid textarea,.character-form-section input,.character-form-section select,.character-form-section textarea{font-size:12px;font-weight:400}
.character-span-2{grid-column:1/-1}
.character-form-section{border:1px solid #e6e9f0;border-radius:11px;padding:16px;display:flex;flex-direction:column;gap:12px;min-width:0}
.character-form-section h3{display:flex;align-items:center;gap:7px;margin:0;font-size:13px;color:#2f3848}
.character-section-note{margin:0;font-size:10px;line-height:1.7;color:#6f788b}
.character-binding-current{display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;border:1px solid #e7eaf1;border-radius:9px;padding:11px 12px;background:#fafbfe}
.character-binding-current>div:first-child{display:flex;flex-direction:column;gap:4px;min-width:0}
.character-binding-current b{font-size:12px;color:#2f3848;overflow-wrap:anywhere}
.character-binding-badges{display:flex;gap:5px;flex-wrap:wrap}
.character-actions{display:flex;align-items:center;gap:10px;flex-wrap:wrap}
.character-auth-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:10px}
.character-check{display:flex!important;flex-direction:row!important;align-items:flex-start;gap:8px;font-size:11px;line-height:1.7;color:#4b5567;font-weight:400!important;border:1px solid #e7eaf1;border-radius:8px;padding:10px 11px;background:#fafbfe}
.character-check input{margin-top:2px;flex:none}
.character-alert{margin:0;padding:10px 12px;border-radius:7px;background:#fff2ed;color:#a04428;font-size:11px;line-height:1.7;overflow-wrap:anywhere}
@media(max-width:700px){
 .character-form-grid,.character-auth-grid{grid-template-columns:1fr}
 .character-form-section{padding:13px}
 .character-profile-form .dialog-actions{flex-wrap:wrap}
 .character-profile-form .dialog-actions .btn{flex:1}
}
</style>
