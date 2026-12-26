<script setup lang="ts">
import {computed,reactive,ref} from 'vue'
import type {Asset} from '../lib/domain'
import type {VisualCandidate,VisualCharacter} from '../lib/visual-candidates'
import {characterViews,characterViewNames,type CharacterView} from '../lib/visual-character'
import {h3ReferenceMode,h3RoleNames,h3RoleScopes,h3Roles,isH3Role,moveItem,type H3Role,type ImageReferenceDraft,type VideoReferenceDraft,type AudioReferenceDraft} from '../lib/local-reference'
import {audioOverrunWarning,formatSeconds,H3_FPS} from '../lib/shot-guide'
import Icon from './Icon.vue'

const props=defineProps<{
 urls:Record<string,string>
 images:VisualCandidate[]
 videos:VisualCandidate[]
 audioAssets:Asset[]
 audioUrls:Record<string,string>
 characters:VisualCharacter[]
 candidateNames:Record<string,string>
 maxImages:number
 maxVideos:number
 maxAudios:number
 maxDurationMs?:number
 fps?:number
 legacyAudio?:boolean
}>()
const imageRefs=defineModel<ImageReferenceDraft[]>('imageRefs',{required:true})
const videoRefs=defineModel<VideoReferenceDraft[]>('videoRefs',{required:true})
const audioRefs=defineModel<AudioReferenceDraft[]>('audioRefs',{required:true})
const error=ref('')
const audioDurations=reactive<Record<string,number>>({})
const fps=computed(()=>props.fps??H3_FPS)
const imageUrls=computed(()=>props.urls)

const addRole=ref<H3Role>('GENERAL'),addCharacterId=ref(''),addView=ref<CharacterView|''>(''),addCandidateId=ref('')
const addVideoId=ref(''),addAudioId=ref('')

const selectedCharacter=computed(()=>props.characters.find(item=>item.id===addCharacterId.value))
const cameraCount=computed(()=>imageRefs.value.filter(item=>item.role==='CAMERA').length)
const referenceMode=computed(()=>h3ReferenceMode(imageRefs.value))
const addRoleScope=computed(()=>h3RoleScopes[addRole.value])
const characterViewOptions=computed(()=>{
 const character=selectedCharacter.value
 if(!character)return []
 return characterViews.filter(view=>!!character.views[view]).map(view=>({view,label:characterViewNames[view],candidateId:character.views[view]!,name:props.candidateNames[character.views[view]!]??character.views[view]!}))
})
const imageOptions=computed(()=>[...props.images].sort((a,b)=>(props.candidateNames[a.id]??a.id).localeCompare(props.candidateNames[b.id]??b.id,'zh-CN')))
const videoOptions=computed(()=>[...props.videos].sort((a,b)=>(props.candidateNames[a.id]??a.id).localeCompare(props.candidateNames[b.id]??b.id,'zh-CN')))
const assetName=(assetId:string)=>props.audioAssets.find(asset=>asset.id===assetId)?.name??assetId
const audioUrl=(assetId:string)=>props.audioUrls[assetId]??props.audioAssets.find(asset=>asset.id===assetId)?.fileRef??''
const audioWarnings=(assetId:string,startFrame=0)=>{
 const duration=audioDurations[assetId]
 if(!duration)return []
 return audioOverrunWarning({audioDurationMs:duration,startFrame,maxDurationMs:props.maxDurationMs,fps:fps.value})
}
function onAudioMeta(assetId:string,event:Event){
 const element=event.target as HTMLAudioElement
 if(Number.isFinite(element.duration)&&element.duration>0)audioDurations[assetId]=Math.round(element.duration*1000)
}
function roleChange(value:string){addRole.value=value as H3Role;if(addRole.value!=='CHARACTER'){addCharacterId.value='';addView.value=''}}
function characterChange(){addView.value='';if(addRole.value!=='CHARACTER')addCharacterId.value=''}
function addImage(){
 error.value=''
 if(imageRefs.value.length>=props.maxImages){error.value=`图片参考最多 ${props.maxImages} 条`;return}
 if(addRole.value==='CAMERA'&&cameraCount.value>=1){error.value='目标机位参考每批最多 1 张，请先调整或移除已有的目标机位参考';return}
 let candidateId=addCandidateId.value,characterId:string|undefined,view:CharacterView|undefined
 if(addRole.value==='CHARACTER'&&addCharacterId.value){
  const character=selectedCharacter.value
  if(!character||!addView.value){error.value='请选择角色和已分配图片的视图';return}
  candidateId=character.views[addView.value]??''
  if(!candidateId){error.value='该角色的此视图尚未分配图片';return}
  characterId=character.id;view=addView.value
 }
 if(!candidateId||!props.images.some(candidate=>candidate.id===candidateId)){error.value='请选择本作品未淘汰的图片候选';return}
 imageRefs.value=[...imageRefs.value,{candidateId,role:addRole.value,...(characterId&&view?{characterId,view}:{})}]
 addCandidateId.value='';addView.value=''
}
function changeImageRole(index:number,event:Event){
 const select=event.target as HTMLSelectElement,value=select.value,current=imageRefs.value[index]
 if(!isH3Role(value)){error.value='参考用途无效';select.value=current?.role??'';return}
 if(value==='CAMERA'&&imageRefs.value.some((item,position)=>position!==index&&item.role==='CAMERA')){error.value='目标机位参考每批最多 1 张，请先调整已有的目标机位参考';select.value=current?.role??'';return}
 error.value=''
 const next=imageRefs.value.map((item,position)=>{
  if(position!==index)return item
  return {candidateId:item.candidateId,role:value} as ImageReferenceDraft
 })
 imageRefs.value=next
}
function removeImage(index:number){error.value='';imageRefs.value=imageRefs.value.filter((_,position)=>position!==index)}
function moveImage(index:number,delta:number){error.value='';imageRefs.value=moveItem(imageRefs.value,index,delta)}
function addVideo(){
 error.value=''
 if(videoRefs.value.length>=props.maxVideos){error.value=`视频参考最多 ${props.maxVideos} 条`;return}
 if(!addVideoId.value||!props.videos.some(candidate=>candidate.id===addVideoId.value)){error.value='请选择本作品未淘汰的视频候选';return}
 videoRefs.value=[...videoRefs.value,{candidateId:addVideoId.value}]
 addVideoId.value=''
}
function removeVideo(index:number){videoRefs.value=videoRefs.value.filter((_,position)=>position!==index)}
function moveVideo(index:number,delta:number){videoRefs.value=moveItem(videoRefs.value,index,delta)}
function addAudio(){
 error.value=''
 if(audioRefs.value.length>=props.maxAudios){error.value=`音轨参考最多 ${props.maxAudios} 条`;return}
 if(!addAudioId.value||!props.audioAssets.some(asset=>asset.id===addAudioId.value)){error.value='请选择本作品已入库的音频素材';return}
 audioRefs.value=[...audioRefs.value,{assetId:addAudioId.value}]
 addAudioId.value=''
}
function removeAudio(index:number){audioRefs.value=audioRefs.value.filter((_,position)=>position!==index)}
function moveAudio(index:number,delta:number){audioRefs.value=moveItem(audioRefs.value,index,delta)}
</script>

<template>
 <fieldset class="reference-panel" :data-reference-mode="referenceMode">
  <legend>参考素材（按提示词标签顺序）</legend>
  <p class="reference-hint">图片、视频和音轨分别按加入顺序冻结为 &lt;Picture n&gt;、&lt;Video n&gt;、&lt;Audio n&gt;。图片参考按角色、场景或目标机位分工说明用途；场景参考不覆盖机位，目标机位参考不替换人物。普通参考与时间轴引导独立，同一素材可分别使用。</p>
  <p v-if="legacyAudio" class="reference-warning"><Icon name="Info" :size="13"/>当前保留历史单台词音轨；添加音轨参考后会清除历史单音轨，两者不能同时使用。</p>
  <p v-if="error" class="reference-error" role="alert">{{error}}</p>

  <section class="reference-group" aria-label="图片参考">
   <div class="reference-group-head"><h4><Icon name="Image" :size="14"/>图片参考 <small>{{imageRefs.length}} / {{maxImages}}</small></h4></div>
   <dl class="reference-role-guide" aria-label="H3 参考用途分工">
    <div v-for="role in h3Roles" :key="`guide-${role}`" :data-role-guide="role">
     <dt>{{h3RoleNames[role]}}</dt>
     <dd>{{h3RoleScopes[role]}}</dd>
    </div>
   </dl>
   <p class="reference-hint">分工只说明各参考的用途，不保证模型一定达到预期；人物动作、镜头运动和手写描述仍请写进提示词并生成后逐镜核对。</p>
   <p v-if="referenceMode==='DUAL'" class="reference-dual-hint" data-dual-reference-hint role="status">
    <Icon name="Info" :size="13"/>
    <span><b>双图法：</b>角色图只看身份与服饰，忽略它的背景和机位；目标机位图同时参考环境布局、前后遮挡与光色，机位和景别以它为准，不替换人物。请在手写提示词中写明画面左右的固定地标和人物动作；不要求镜头全程静止。</span>
   </p>
   <p v-else-if="referenceMode==='SCENE_CAMERA'" class="reference-angle-notice" data-angle-conflict-notice role="status">
    <Icon name="Info" :size="13"/>
    <span><b>参考角度提醒：</b>同时选择场景参考和目标机位参考时，如果两张图的拍摄角度冲突，画面可能被拉回正面或左右换位。可以尝试去掉正面场景图，让目标机位图同时承担布景与机位参考；若角度一致可保留现状。</span>
   </p>
   <div v-if="imageRefs.length" class="reference-list">
    <article v-for="(item,index) in imageRefs" :key="`${item.candidateId}-${index}`" class="reference-row" :data-image-ref="index">
     <img v-if="imageUrls[item.candidateId]" class="reference-thumb" :src="imageUrls[item.candidateId]" :alt="candidateNames[item.candidateId]??'图片参考'"/>
     <div v-else class="reference-thumb reference-thumb-empty" aria-hidden="true"><Icon name="Image" :size="18"/></div>
     <div class="reference-row-body">
      <b><span class="reference-tag">&lt;Picture {{index+1}}&gt;</span>{{candidateNames[item.candidateId]??item.candidateId}}</b>
      <label>图片用途
       <select :value="item.role" :aria-label="`第 ${index+1} 条图片用途`" @change="changeImageRole(index,$event)">
        <option v-for="role in h3Roles" :key="role" :value="role">{{h3RoleNames[role]}}</option>
       </select>
      </label>
      <small class="reference-role-scope" :data-role-scope="item.role">{{h3RoleScopes[item.role]}}</small>
      <small v-if="item.role==='CHARACTER'&&item.characterId&&item.view" class="reference-character">角色库：{{characters.find(character=>character.id===item.characterId)?.name??item.characterId}} · {{characterViewNames[item.view]}}（仅约束该角色外观，不与其他角色混用）</small>
      <small v-else-if="item.role==='CHARACTER'" class="reference-character">手动人物图片（未绑定角色视图）：仅约束此图片中的人物外观，不与其他角色混用；如需冻结角色特征请从角色库添加。</small>
     </div>
     <div class="reference-row-actions">
      <button class="icon-action" type="button" :disabled="index===0" :aria-label="`上移图片参考 ${index+1}`" @click="moveImage(index,-1)"><Icon name="ArrowUp" :size="14"/></button>
      <button class="icon-action" type="button" :disabled="index===imageRefs.length-1" :aria-label="`下移图片参考 ${index+1}`" @click="moveImage(index,1)"><span class="flip" aria-hidden="true"><Icon name="ArrowUp" :size="14"/></span></button>
      <button class="btn subtle danger" type="button" :aria-label="`移除图片参考 ${index+1}`" @click="removeImage(index)"><Icon name="Trash2" :size="13"/><span>移除</span></button>
     </div>
    </article>
   </div>
   <div class="reference-add">
    <label>图片用途<select :value="addRole" aria-label="新增图片用途" @change="roleChange(($event.target as HTMLSelectElement).value)"><option v-for="role in h3Roles" :key="role" :value="role">{{h3RoleNames[role]}}</option></select></label>
    <template v-if="addRole==='CHARACTER'&&characters.length">
     <label>角色<select v-model="addCharacterId" aria-label="选择角色" @change="characterChange"><option value="">手动选择图片</option><option v-for="character in characters" :key="character.id" :value="character.id">{{character.name}}</option></select></label>
     <label v-if="addCharacterId">视图<select v-model="addView" aria-label="选择角色视图"><option value="">选择已分配视图</option><option v-for="option in characterViewOptions" :key="option.view" :value="option.view">{{option.label}} · {{option.name}}</option></select></label>
    </template>
    <label v-if="!(addRole==='CHARACTER'&&addCharacterId)">图片候选<select v-model="addCandidateId" aria-label="新增图片候选"><option value="">选择本作品图片</option><option v-for="candidate in imageOptions" :key="candidate.id" :value="candidate.id">{{candidateNames[candidate.id]??candidate.id}}</option></select></label>
    <button class="btn primary" type="button" :disabled="imageRefs.length>=maxImages" @click="addImage"><Icon name="Plus" :size="14"/>添加图片参考</button>
    <p class="reference-hint reference-add-scope" data-add-role-scope>当前新增用途：{{h3RoleNames[addRole]}} · {{addRoleScope}}</p>
    <p v-if="addRole==='CAMERA'&&cameraCount>=1" class="reference-warning reference-add-warning" role="status">目标机位参考每批最多 1 张，请先调整或移除已有目标机位参考。</p>
   </div>
  </section>

  <section class="reference-group" aria-label="视频参考">
   <div class="reference-group-head"><h4><Icon name="Film" :size="14"/>视频参考 <small>{{videoRefs.length}} / {{maxVideos}}</small></h4></div>
   <div v-if="videoRefs.length" class="reference-list">
    <article v-for="(item,index) in videoRefs" :key="`${item.candidateId}-${index}`" class="reference-row">
     <div class="reference-thumb reference-thumb-empty video-thumb" aria-hidden="true"><Icon name="Film" :size="18"/></div>
     <div class="reference-row-body"><b><span class="reference-tag">&lt;Video {{index+1}}&gt;</span>{{candidateNames[item.candidateId]??item.candidateId}}</b><small>参考主体动作、镜头运动与节奏。</small></div>
     <div class="reference-row-actions">
      <button class="icon-action" type="button" :disabled="index===0" :aria-label="`上移视频参考 ${index+1}`" @click="moveVideo(index,-1)"><Icon name="ArrowUp" :size="14"/></button>
      <button class="icon-action" type="button" :disabled="index===videoRefs.length-1" :aria-label="`下移视频参考 ${index+1}`" @click="moveVideo(index,1)"><span class="flip" aria-hidden="true"><Icon name="ArrowUp" :size="14"/></span></button>
      <button class="btn subtle danger" type="button" :aria-label="`移除视频参考 ${index+1}`" @click="removeVideo(index)"><Icon name="Trash2" :size="13"/><span>移除</span></button>
     </div>
    </article>
   </div>
   <div class="reference-add">
    <label>视频候选<select v-model="addVideoId" aria-label="新增视频候选"><option value="">选择本作品视频</option><option v-for="candidate in videoOptions" :key="candidate.id" :value="candidate.id">{{candidateNames[candidate.id]??candidate.id}}{{candidate.durationMs?` · ${formatSeconds(candidate.durationMs/1000)} 秒`:''}}</option></select></label>
    <button class="btn primary" type="button" :disabled="videoRefs.length>=maxVideos" @click="addVideo"><Icon name="Plus" :size="14"/>添加视频参考</button>
   </div>
  </section>

  <section class="reference-group" aria-label="音轨参考">
   <div class="reference-group-head"><h4><Icon name="AudioLines" :size="14"/>音轨参考 <small>{{audioRefs.length}} / {{maxAudios}}</small></h4></div>
   <p class="reference-hint">可选择本作品已入库的音频素材作为参考；音频时间轴引导与合成对白仅限配音工作台选定的 MiMo 原轨。原声选择须以最终采用的音轨为准，不要把模型自带对白混入环境声。</p>
   <div v-if="audioRefs.length" class="reference-list">
    <article v-for="(item,index) in audioRefs" :key="`${item.assetId}-${index}`" class="reference-row">
     <div class="reference-thumb reference-thumb-empty audio-thumb" aria-hidden="true"><Icon name="AudioLines" :size="18"/></div>
     <div class="reference-row-body">
      <b><span class="reference-tag">&lt;Audio {{index+1}}&gt;</span>{{assetName(item.assetId)}}</b>
      <audio :src="audioUrl(item.assetId)" controls preload="metadata" :aria-label="`音轨参考 ${index+1} 试听`" @loadedmetadata="onAudioMeta(item.assetId,$event)"/>
      <small v-if="audioDurations[item.assetId]">实测时长 {{formatSeconds(audioDurations[item.assetId]/1000)}} 秒</small>
      <small v-for="warning in audioWarnings(item.assetId)" :key="warning" class="reference-warning">{{warning}}</small>
     </div>
     <div class="reference-row-actions">
      <button class="icon-action" type="button" :disabled="index===0" :aria-label="`上移音轨参考 ${index+1}`" @click="moveAudio(index,-1)"><Icon name="ArrowUp" :size="14"/></button>
      <button class="icon-action" type="button" :disabled="index===audioRefs.length-1" :aria-label="`下移音轨参考 ${index+1}`" @click="moveAudio(index,1)"><span class="flip" aria-hidden="true"><Icon name="ArrowUp" :size="14"/></span></button>
      <button class="btn subtle danger" type="button" :aria-label="`移除音轨参考 ${index+1}`" @click="removeAudio(index)"><Icon name="Trash2" :size="13"/><span>移除</span></button>
     </div>
    </article>
   </div>
   <div class="reference-add">
    <label>音频素材<select v-model="addAudioId" aria-label="新增音轨候选"><option value="">选择本作品已入库音频</option><option v-for="asset in audioAssets" :key="asset.id" :value="asset.id">{{asset.name}}</option></select></label>
    <button class="btn primary" type="button" :disabled="audioRefs.length>=maxAudios||!audioAssets.length" @click="addAudio"><Icon name="Plus" :size="14"/>添加音轨参考</button>
   </div>
   <p v-if="!audioAssets.length" class="reference-hint">暂无可选音频素材：请先上传或从配音工作台加入作品素材。</p>
  </section>
 </fieldset>
</template>

<style scoped>
.reference-panel{min-width:0;margin:4px 0;padding:12px 14px 14px;border:1px solid var(--line,#DFE5F0);border-radius:12px;background:var(--surface,#fff);color:var(--ink,#18213D);font-size:13px}
.reference-panel *{box-sizing:border-box}
.reference-panel legend{padding:0 6px;font-size:13px;font-weight:650;color:var(--ink,#18213D)}
.reference-hint,.reference-warning,.reference-error{display:flex;align-items:flex-start;gap:6px;margin:6px 0;font-size:12px;line-height:1.6;color:var(--muted,#596781);overflow-wrap:anywhere}
.reference-warning{color:#7A4E12}
.reference-warning svg{flex:none;margin-top:2px}
.reference-role-guide{display:grid;grid-template-columns:repeat(auto-fit,minmax(210px,1fr));gap:6px;margin:8px 0;padding:0;min-width:0}
.reference-role-guide>div{min-width:0;padding:7px 9px;border:1px solid #E3E7F1;border-radius:9px;background:#F7F8FC}
.reference-role-guide dt{margin:0 0 2px;font-size:12px;font-weight:650;line-height:1.45;color:#2B3350;overflow-wrap:anywhere}
.reference-role-guide dd{margin:0;font-size:12px;line-height:1.5;color:var(--muted,#596781);overflow-wrap:anywhere}
.reference-dual-hint,.reference-angle-notice{display:flex;align-items:flex-start;gap:6px;margin:8px 0;padding:8px 10px;border-radius:9px;font-size:12px;line-height:1.6;overflow-wrap:anywhere}
.reference-dual-hint{border:1px solid #CFD9F5;background:#F2F5FF;color:#2F416B}
.reference-angle-notice{border:1px solid #F0D9AE;background:#FFF8E8;color:#7A4E12}
.reference-dual-hint svg,.reference-angle-notice svg{flex:none;margin-top:2px}
.reference-dual-hint b,.reference-angle-notice b{font-weight:650}
.reference-role-scope,.reference-character{display:block;color:#4A5360!important;overflow-wrap:anywhere}
.reference-role-scope{padding:4px 7px;border-left:2px solid #C9D2E8;border-radius:0 6px 6px 0;background:#F4F6FB}
.reference-add-scope{flex-basis:100%;margin:0}
.reference-add-warning{flex-basis:100%;margin:0;padding:6px 8px;border:1px solid #F0D9AE;border-radius:8px;background:#FFF8E8}
.reference-error{margin:8px 0;padding:8px 10px;border:1px solid #F5DAD2;border-radius:9px;background:#FFF3EF;color:#9A3A2A}
.reference-group{margin-top:12px;padding-top:12px;border-top:1px solid #EEF1F7;min-width:0}
.reference-group:first-of-type{margin-top:6px;padding-top:0;border-top:0}
.reference-group-head{display:flex;align-items:center;justify-content:space-between;gap:8px;min-width:0}
.reference-group-head h4{display:flex;align-items:center;gap:6px;margin:0 0 6px;font-size:13px;font-weight:650;color:var(--ink,#18213D)}
.reference-group-head h4 svg{color:var(--accent,#5146E5);flex:none}
.reference-group-head small{display:inline-flex;align-items:center;margin-left:2px;padding:1px 7px;border-radius:999px;background:var(--soft,#EEEDFF);color:#3B30C7;font-size:11px;font-weight:600;line-height:1.5;white-space:nowrap}
.reference-list{display:grid;grid-template-columns:minmax(0,1fr);gap:8px;min-width:0}
.reference-row{display:flex;align-items:flex-start;gap:10px;min-width:0;padding:10px;border:1px solid #E3E7F1;border-radius:12px;background:#FAFBFE}
.reference-thumb{flex:none;width:64px;height:64px;object-fit:cover;border-radius:9px;background:#ECF0F7;border:1px solid #DFE5F0}
.reference-thumb-empty{display:grid;place-items:center;color:#7B849B}
.video-thumb{background:#0F1628;color:#C7CFE4;border-color:#1E2942}
.audio-thumb{background:#F1F0FE;color:#5146E5;border-color:#DDD9FA}
.reference-row-body{display:grid;gap:5px;flex:1 1 180px;min-width:0;font-size:12px;line-height:1.55}
.reference-row-body b{min-width:0;font-size:13px;font-weight:600;line-height:1.45;color:#2B3350;overflow-wrap:anywhere;word-break:break-word}
.reference-tag{display:inline-block;margin-right:5px;padding:1px 6px;border-radius:6px;background:#EEF1F8;color:#4A536A;font-family:ui-monospace,SFMono-Regular,Consolas,monospace;font-size:11px;font-weight:600;vertical-align:1px}
.reference-row-body small{font-size:12px;line-height:1.5;color:var(--muted,#596781);overflow-wrap:anywhere}
.reference-row-body small.reference-warning{color:#7A4E12}
.reference-row-body audio{display:block;width:100%;max-width:100%;height:36px}
.reference-row-body label,.reference-add label{display:grid;gap:4px;min-width:0;font-size:12px;font-weight:600;line-height:1.4;color:#2B3350}
.reference-panel select{width:100%;min-width:0;max-width:100%;min-height:38px;margin:0;padding:7px 28px 7px 10px;border:1px solid #D9DEEB;border-radius:9px;background:#fff;color:#1E2540;font:inherit;font-size:13px;line-height:1.4;box-sizing:border-box}
.reference-panel select:focus{outline:none;border-color:var(--accent,#5146E5);box-shadow:0 0 0 3px rgba(81,70,229,.14)}
.reference-row-actions{display:flex;align-items:center;gap:4px;flex-wrap:wrap;flex:none}
.icon-action{display:inline-grid;place-items:center;width:36px;height:36px;padding:0;border:1px solid #DCE1EC;border-radius:9px;background:#fff;color:#4A5360;cursor:pointer;transition:background .15s,border-color .15s}
.icon-action:hover:not(:disabled){background:#F1F3F9;border-color:#C7CDDE}
.icon-action:disabled{opacity:.42;cursor:not-allowed}
.icon-action:focus-visible,.reference-panel .btn:focus-visible{outline:2px solid var(--accent,#5146E5);outline-offset:2px}
.flip{display:inline-flex;transform:rotate(180deg)}
.reference-panel .btn{display:inline-flex;align-items:center;justify-content:center;gap:6px;min-height:38px;margin:0;padding:0 13px;border:1px solid #DCE1EC;border-radius:10px;background:#fff;color:#2B3350;font-size:13px;font-weight:600;line-height:1.2;white-space:nowrap;cursor:pointer;box-shadow:none;transform:none;transition:background .15s,border-color .15s}
.reference-panel .btn:hover:not(:disabled){background:#F5F6FB;border-color:#C7CDDE;transform:none}
.reference-panel .btn.primary{background:var(--accent,#5146E5);border-color:var(--accent,#5146E5);color:#fff}
.reference-panel .btn.primary:hover:not(:disabled){background:#4338D1;border-color:#4338D1}
.reference-panel .btn.subtle{min-height:36px;padding:0 9px;background:#fff;border-color:#E3E7F1;color:#4A5360;font-weight:500}
.reference-panel .btn.subtle:hover:not(:disabled){background:#F5F6FB}
.reference-panel .btn.subtle.danger{color:#A23D34}
.reference-panel .btn.subtle.danger:hover:not(:disabled){background:#FFF3EF;border-color:#F2CFC6}
.reference-panel .btn:disabled{opacity:.48;cursor:not-allowed}
.reference-add{display:flex;flex-wrap:wrap;align-items:end;gap:8px 10px;margin-top:10px;padding-top:10px;border-top:1px dashed #E3E7F1;min-width:0}
.reference-add label{flex:1 1 150px}
.reference-add .btn{flex:none}
@media(max-width:700px){
 .reference-panel{padding:10px 12px 12px}
 .reference-row{flex-wrap:wrap}
 .reference-row-actions{width:100%;justify-content:flex-end}
 .reference-add label{flex-basis:100%}
 .reference-add .btn{width:100%}
 .reference-panel select{min-height:40px;font-size:14px}
 .reference-panel .btn,.reference-panel .btn.subtle{min-height:40px}
 .reference-row-actions .icon-action{width:38px;height:38px}
}
@media(max-width:420px){
 .reference-thumb{width:52px;height:52px}
 .reference-row{padding:8px}
}
@media(prefers-reduced-motion:reduce){.reference-panel .btn,.icon-action{transition:none}}
</style>
