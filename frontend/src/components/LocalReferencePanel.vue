<script setup lang="ts">
import {computed,reactive,ref} from 'vue'
import type {Asset} from '../lib/domain'
import type {VisualCandidate,VisualCharacter} from '../lib/visual-candidates'
import {characterViews,characterViewNames,type CharacterView} from '../lib/visual-character'
import {h3RoleNames,h3Roles,moveItem,type H3Role,type ImageReferenceDraft,type VideoReferenceDraft,type AudioReferenceDraft} from '../lib/local-reference'
import {audioOverrunWarning,formatSeconds,H3_FPS} from '../lib/shot-guide'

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
function changeImageRole(index:number,value:string){
 const next=imageRefs.value.map((item,position)=>{
  if(position!==index)return item
  const role=value as H3Role
  return {candidateId:item.candidateId,role} as ImageReferenceDraft
 })
 imageRefs.value=next
}
function removeImage(index:number){imageRefs.value=imageRefs.value.filter((_,position)=>position!==index)}
function moveImage(index:number,delta:number){imageRefs.value=moveItem(imageRefs.value,index,delta)}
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
 <fieldset class="reference-panel">
  <legend>参考素材（按提示词标签顺序）</legend>
  <p class="reference-hint">图片、视频和音轨分别按加入顺序冻结为 &lt;Picture n&gt;、&lt;Video n&gt;、&lt;Audio n&gt;。普通参考与时间轴引导独立，同一素材可分别使用。</p>
  <p v-if="legacyAudio" class="reference-warning">当前保留历史单台词音轨；添加音轨参考后会清除历史单音轨，两者不能同时使用。</p>
  <p v-if="error" class="reference-error" role="alert">{{error}}</p>

  <section class="reference-group" aria-label="图片参考">
   <div class="reference-group-head"><h4>图片参考 <small>{{imageRefs.length}} / {{maxImages}}</small></h4></div>
   <div v-if="imageRefs.length" class="reference-list">
    <article v-for="(item,index) in imageRefs" :key="`${item.candidateId}-${index}`" class="reference-row" :data-image-ref="index">
     <img v-if="imageUrls[item.candidateId]" class="reference-thumb" :src="imageUrls[item.candidateId]" :alt="candidateNames[item.candidateId]??'图片参考'"/>
     <div class="reference-row-body">
      <b>&lt;Picture {{index+1}}&gt; {{candidateNames[item.candidateId]??item.candidateId}}</b>
      <label>图片用途
       <select :value="item.role" :aria-label="`第 ${index+1} 条图片用途`" @change="changeImageRole(index,($event.target as HTMLSelectElement).value)">
        <option v-for="role in h3Roles" :key="role" :value="role">{{h3RoleNames[role]}}</option>
       </select>
      </label>
      <small v-if="item.role==='CHARACTER'&&item.characterId&&item.view">角色库：{{characters.find(character=>character.id===item.characterId)?.name??item.characterId}} · {{characterViewNames[item.view]}}</small>
      <small v-else-if="item.role==='CHARACTER'">手动人物图片（未绑定角色视图，可在下方重新按角色库添加）</small>
      <small v-else-if="item.role==='GENERAL'">可用于场景、环境或一般参考；服装请使用角色库服装视图。</small>
     </div>
     <div class="reference-row-actions">
      <button class="btn" type="button" :disabled="index===0" :aria-label="`上移图片参考 ${index+1}`" @click="moveImage(index,-1)">↑</button>
      <button class="btn" type="button" :disabled="index===imageRefs.length-1" :aria-label="`下移图片参考 ${index+1}`" @click="moveImage(index,1)">↓</button>
      <button class="btn" type="button" :aria-label="`移除图片参考 ${index+1}`" @click="removeImage(index)">移除</button>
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
    <button class="btn" type="button" :disabled="imageRefs.length>=maxImages" @click="addImage">添加图片参考</button>
   </div>
  </section>

  <section class="reference-group" aria-label="视频参考">
   <div class="reference-group-head"><h4>视频参考 <small>{{videoRefs.length}} / {{maxVideos}}</small></h4></div>
   <div v-if="videoRefs.length" class="reference-list">
    <article v-for="(item,index) in videoRefs" :key="`${item.candidateId}-${index}`" class="reference-row">
     <div class="reference-row-body"><b>&lt;Video {{index+1}}&gt; {{candidateNames[item.candidateId]??item.candidateId}}</b><small>参考主体动作、镜头运动与节奏。</small></div>
     <div class="reference-row-actions">
      <button class="btn" type="button" :disabled="index===0" :aria-label="`上移视频参考 ${index+1}`" @click="moveVideo(index,-1)">↑</button>
      <button class="btn" type="button" :disabled="index===videoRefs.length-1" :aria-label="`下移视频参考 ${index+1}`" @click="moveVideo(index,1)">↓</button>
      <button class="btn" type="button" :aria-label="`移除视频参考 ${index+1}`" @click="removeVideo(index)">移除</button>
     </div>
    </article>
   </div>
   <div class="reference-add">
    <label>视频候选<select v-model="addVideoId" aria-label="新增视频候选"><option value="">选择本作品视频</option><option v-for="candidate in videoOptions" :key="candidate.id" :value="candidate.id">{{candidateNames[candidate.id]??candidate.id}}{{candidate.durationMs?` · ${formatSeconds(candidate.durationMs/1000)} 秒`:''}}</option></select></label>
    <button class="btn" type="button" :disabled="videoRefs.length>=maxVideos" @click="addVideo">添加视频参考</button>
   </div>
  </section>

  <section class="reference-group" aria-label="音轨参考">
   <div class="reference-group-head"><h4>音轨参考 <small>{{audioRefs.length}} / {{maxAudios}}</small></h4></div>
   <p class="reference-hint">可选择本作品已入库的音频素材作为参考；AUDIO 时间轴引导与合成对白仅限配音工作台选定的 MiMo 原轨。原声选择须以最终采用的音轨为准，不要把模型自带对白混入环境声。</p>
   <div v-if="audioRefs.length" class="reference-list">
    <article v-for="(item,index) in audioRefs" :key="`${item.assetId}-${index}`" class="reference-row">
     <div class="reference-row-body">
      <b>&lt;Audio {{index+1}}&gt; {{assetName(item.assetId)}}</b>
      <audio :src="audioUrl(item.assetId)" controls preload="metadata" :aria-label="`音轨参考 ${index+1} 试听`" @loadedmetadata="onAudioMeta(item.assetId,$event)"/>
      <small v-if="audioDurations[item.assetId]">实测时长 {{formatSeconds(audioDurations[item.assetId]/1000)}} 秒</small>
      <small v-for="warning in audioWarnings(item.assetId)" :key="warning" class="reference-warning">{{warning}}</small>
     </div>
     <div class="reference-row-actions">
      <button class="btn" type="button" :disabled="index===0" :aria-label="`上移音轨参考 ${index+1}`" @click="moveAudio(index,-1)">↑</button>
      <button class="btn" type="button" :disabled="index===audioRefs.length-1" :aria-label="`下移音轨参考 ${index+1}`" @click="moveAudio(index,1)">↓</button>
      <button class="btn" type="button" :aria-label="`移除音轨参考 ${index+1}`" @click="removeAudio(index)">移除</button>
     </div>
    </article>
   </div>
   <div class="reference-add">
    <label>音频素材<select v-model="addAudioId" aria-label="新增音轨候选"><option value="">选择本作品已入库音频</option><option v-for="asset in audioAssets" :key="asset.id" :value="asset.id">{{asset.name}}</option></select></label>
    <button class="btn" type="button" :disabled="audioRefs.length>=maxAudios||!audioAssets.length" @click="addAudio">添加音轨参考</button>
   </div>
   <p v-if="!audioAssets.length" class="reference-hint">暂无可选音频素材：请先上传或从配音工作台加入作品素材。</p>
  </section>
 </fieldset>
</template>

<style scoped>
.reference-panel{border:1px solid #dfe3ec;border-radius:10px;padding:12px;margin:4px 0;min-width:0}
.reference-panel legend{font-size:13px;font-weight:600;padding:0 4px}
.reference-hint,.reference-warning,.reference-error{font-size:11px;line-height:1.65;color:#606a7a;margin:6px 0}
.reference-warning{color:#8a5a14}.reference-error{color:#a23d34;background:#fff0ee;padding:7px 9px;border-radius:7px}
.reference-group{border-top:1px solid #eceef3;margin-top:10px;padding-top:10px}
.reference-group-head h4{margin:0 0 6px;font-size:12px}.reference-group-head small{color:#7a8291;font-weight:400}
.reference-list{display:grid;gap:8px}.reference-row{display:flex;gap:10px;align-items:flex-start;border:1px solid #e8eaf1;border-radius:8px;padding:8px;min-width:0}
.reference-thumb{width:64px;height:64px;object-fit:cover;border-radius:6px;background:#f3f4f8;flex-shrink:0}
.reference-row-body{display:grid;gap:5px;min-width:0;flex:1;font-size:12px}.reference-row-body b{overflow-wrap:anywhere}
.reference-row-body small{color:#697386;line-height:1.5;overflow-wrap:anywhere}.reference-row-body audio{max-width:100%;height:34px}
.reference-row-body label,.reference-add label{display:grid;gap:4px;font-size:11px;font-weight:600;min-width:0}
.reference-panel select{border:1px solid #d7dbe5;border-radius:7px;padding:7px 8px;font:inherit;background:#fff;color:#293245;min-width:0;max-width:100%}
.reference-row-actions{display:flex;gap:4px;flex-wrap:wrap}.reference-row-actions .btn{font-size:11px;padding:5px 7px}
.reference-add{display:flex;gap:8px;align-items:end;flex-wrap:wrap;margin-top:8px}
.reference-add label{min-width:140px;flex:1}
.reference-add .btn{align-self:end}
@media(max-width:700px){.reference-row{flex-wrap:wrap}.reference-row-actions{width:100%}.reference-add label{min-width:120px}}
</style>
