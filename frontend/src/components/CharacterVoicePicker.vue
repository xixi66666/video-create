<script setup lang="ts">
import {computed,onUnmounted,ref,watch} from 'vue'
import Icon from './Icon.vue'
import {selectedVoiceRoles,speechVoiceRequest,voiceAuditionRequest,type SelectedVoiceRole,type VoiceListRole} from '../lib/character-library'

const props=withDefaults(defineProps<{roles:VoiceListRole[];loading?:boolean;error?:string;currentRoleId?:string;currentVersion?:string}>(),{loading:false,error:'',currentRoleId:'',currentVersion:''})
const emit=defineEmits<{bind:[roleId:string,version:string];refresh:[]}>()

const pendingId=ref('')
const confirmed=ref(false)
const auditioning=ref(false)
const auditionError=ref('')
const audioUrl=ref('')
const playingLabel=ref('')
const list=computed(()=>selectedVoiceRoles(props.roles))
const pending=computed(()=>list.value.find(role=>role.id===pendingId.value)??null)
let pendingSignature=''

function message(error:unknown){return error instanceof Error?error.message:'操作失败，请重试'}

function cleanupAudio(){if(audioUrl.value){URL.revokeObjectURL(audioUrl.value);audioUrl.value=''}playingLabel.value=''}

watch(list,roles=>{
 if(!pendingId.value)return
 const role=roles.find(item=>item.id===pendingId.value)
 if(!role){pendingId.value='';confirmed.value=false;pendingSignature='';cleanupAudio();return}
 const signature=`${role.version}|${role.selected}`
 if(signature!==pendingSignature){confirmed.value=false;pendingSignature=signature;cleanupAudio()}
})

function isCurrentRole(role:VoiceListRole){return props.currentRoleId===role.id&&props.currentVersion===role.version}

function choose(role:SelectedVoiceRole){pendingId.value=role.id;pendingSignature=`${role.version}|${role.selected}`;confirmed.value=false;auditionError.value='';cleanupAudio()}

async function audition(){
 const role=pending.value
 if(!role||auditioning.value)return
 auditioning.value=true
 auditionError.value=''
 try{
  const result=await speechVoiceRequest<{audioBase64?:string}>(voiceAuditionRequest(role))
  if(typeof result?.audioBase64!=='string'||!result.audioBase64)throw new Error('声音库没有返回候选音频')
  const bytes=Uint8Array.from(atob(result.audioBase64),char=>char.charCodeAt(0))
  cleanupAudio()
  audioUrl.value=URL.createObjectURL(new Blob([bytes],{type:'audio/wav'}))
  playingLabel.value=`${role.name} v${role.version} · 已选候选 #${role.selected}`
 }catch(error){auditionError.value=message(error)}
 finally{auditioning.value=false}
}

function bind(){
 const role=pending.value
 if(!role||!confirmed.value)return
 emit('bind',role.id,role.version)
 cleanupAudio()
 pendingId.value=''
 pendingSignature=''
 confirmed.value=false
}

onUnmounted(cleanupAudio)
</script>
<template>
<div class="character-voice-picker">
 <div class="character-subhead">
  <b>从声音库选择已定选版本</b>
  <button type="button" class="btn" :disabled="loading" @click="emit('refresh')"><Icon name="RotateCcw" :size="13"/>{{loading?'读取中…':'刷新声音库'}}</button>
 </div>
 <p class="muted small">只展示配音工作台里真实已定选（selected）且有版本号的声音角色；没有时会明确提示，不会填充或创建假角色。</p>
 <p v-if="error" class="character-alert" role="alert">{{error}}</p>
 <p v-if="loading&&!list.length" class="muted small" role="status">正在读取声音库…</p>
 <p v-else-if="!list.length&&!error" class="muted small character-picker-empty">声音库中没有已定选版本的角色。请先到配音工作台试听候选并选定参考版本。<RouterLink to="/voice" class="text-link">打开配音工作台<Icon name="ArrowUpRight" :size="12"/></RouterLink></p>
 <div v-if="list.length" class="character-voice-options">
  <button v-for="role in list" :key="role.id" type="button" :class="['character-voice-option',{active:pendingId===role.id}]" @click="choose(role)">
   <span class="voice-option-main"><b>{{role.name}}</b><small>{{role.id}} · 版本 {{role.version}} · 已定选候选 #{{role.selected}}</small></span>
   <span :class="['badge',isCurrentRole(role)?'success':'neutral']">{{isCurrentRole(role)?'当前绑定':'选择'}}</span>
  </button>
 </div>
 <div v-if="pending" class="character-voice-confirm">
  <div class="character-confirm-head"><b>{{pending.name}}</b><small>{{pending.id}} v{{pending.version}} · 已选候选 #{{pending.selected}}</small></div>
  <div class="character-actions">
   <button type="button" class="btn" :disabled="auditioning" @click="audition"><Icon name="Play" :size="13"/>{{auditioning?'读取候选音频…':'试听候选'}}</button>
   <span v-if="playingLabel" class="muted small">{{playingLabel}}</span>
  </div>
  <audio v-if="audioUrl" :src="audioUrl" controls class="character-audio"/>
  <p v-if="auditionError" class="character-alert" role="alert">{{auditionError}}</p>
  <label class="character-check"><input v-model="confirmed" type="checkbox"> 我已试听候选并确认使用 {{pending.name}} v{{pending.version}} 绑定到人物档案</label>
  <div class="character-actions"><button type="button" class="btn primary" :disabled="!confirmed" @click="bind"><Icon name="Check" :size="13"/>确认绑定</button></div>
 </div>
</div>
</template>
<style scoped>
.character-voice-picker{margin-top:10px;border:1px solid #e4e7ef;border-radius:10px;padding:14px;background:#fbfcfe;display:flex;flex-direction:column;gap:10px;min-width:0}
.character-subhead{display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap}
.character-subhead b{font-size:12px;color:#333b4b}
.character-voice-options{display:flex;flex-direction:column;gap:8px}
.character-voice-option{display:flex;align-items:center;justify-content:space-between;gap:10px;width:100%;text-align:left;border:1px solid #e2e6ee;border-radius:8px;padding:10px 12px;background:#fff;cursor:pointer}
.character-voice-option:hover,.character-voice-option.active{border-color:#b9c2df;background:#f5f7fd}
.voice-option-main{display:flex;flex-direction:column;gap:4px;min-width:0}
.voice-option-main b{font-size:12px;color:#2c3446;overflow-wrap:anywhere}
.voice-option-main small{font-size:10px;color:#6e7789;overflow-wrap:anywhere}
.character-voice-confirm{border-top:1px dashed #dfe3ec;padding-top:12px;display:flex;flex-direction:column;gap:10px}
.character-confirm-head{display:flex;flex-direction:column;gap:4px}
.character-confirm-head b{font-size:12px;color:#2c3446}
.character-confirm-head small{font-size:10px;color:#6e7789;overflow-wrap:anywhere}
.character-actions{display:flex;align-items:center;gap:10px;flex-wrap:wrap}
.character-check{display:flex;align-items:flex-start;gap:8px;font-size:11px;line-height:1.7;color:#4f586c;font-weight:400}
.character-check input{margin-top:2px;flex:none}
.character-audio{width:100%;height:38px}
.character-alert{margin:0;padding:9px 11px;border-radius:7px;background:#fff2ed;color:#a04428;font-size:11px;line-height:1.7;overflow-wrap:anywhere}
.character-picker-empty{line-height:1.8}
@media(max-width:700px){.character-voice-option{align-items:flex-start;flex-direction:column}.character-actions .btn{flex:1 1 auto}}
</style>
