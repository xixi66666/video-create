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
function initial(name:string){return Array.from(String(name??'').trim()||'声')[0]}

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
  <button type="button" class="btn character-refresh" :disabled="loading" @click="emit('refresh')"><Icon name="RotateCcw" :size="13"/>{{loading?'读取中…':'刷新声音库'}}</button>
 </div>
 <p class="muted small character-picker-note">只展示配音工作台里真实已定选（selected）且有版本号的声音角色；没有时会明确提示，不会填充或创建假角色。</p>
 <p v-if="error" class="character-alert" role="alert">{{error}}</p>
 <p v-if="loading&&!list.length" class="muted small character-picker-status" role="status">正在读取声音库…</p>
 <p v-else-if="!list.length&&!error" class="muted small character-picker-empty">声音库中没有已定选版本的角色。请先到配音工作台试听候选并选定参考版本。<RouterLink to="/voice" class="text-link">打开配音工作台<Icon name="ArrowUpRight" :size="12"/></RouterLink></p>
 <div v-if="list.length" class="character-voice-options">
  <button v-for="role in list" :key="role.id" type="button" :class="['character-voice-option',{active:pendingId===role.id}]" :aria-pressed="pendingId===role.id" @click="choose(role)">
   <span class="voice-option-mark" aria-hidden="true">{{initial(role.name)}}</span>
   <span class="voice-option-main"><b>{{role.name}}</b><small>{{role.id}} · 版本 {{role.version}} · 已定选候选 #{{role.selected}}</small></span>
   <span :class="['badge',isCurrentRole(role)?'success':'neutral']">{{isCurrentRole(role)?'当前绑定':'选择'}}</span>
  </button>
 </div>
 <div v-if="pending" class="character-voice-confirm">
  <div class="character-confirm-head">
   <span class="voice-option-mark" aria-hidden="true">{{initial(pending.name)}}</span>
   <div><b>{{pending.name}}</b><small>{{pending.id}} v{{pending.version}} · 已选候选 #{{pending.selected}}</small></div>
  </div>
  <div class="character-actions">
   <button type="button" class="btn" :disabled="auditioning" @click="audition"><Icon name="Play" :size="13"/>{{auditioning?'读取候选音频…':'试听候选'}}</button>
   <span v-if="playingLabel" class="muted small character-playing-label">{{playingLabel}}</span>
  </div>
  <audio v-if="audioUrl" :src="audioUrl" controls class="character-audio"/>
  <p v-if="auditionError" class="character-alert" role="alert">{{auditionError}}</p>
  <label class="character-check"><input v-model="confirmed" type="checkbox"> <span>我已试听候选并确认使用 {{pending.name}} v{{pending.version}} 绑定到人物档案</span></label>
  <div class="character-actions character-confirm-actions"><button type="button" class="btn primary" :disabled="!confirmed" @click="bind"><Icon name="Check" :size="13"/>确认绑定</button></div>
 </div>
</div>
</template>
<style scoped>
.character-voice-picker{--v-ink:var(--ink,#18213D);--v-muted:var(--muted,#596781);--v-line:var(--line,#DFE5F0);--v-accent:var(--accent,#5146E5);--v-soft:var(--soft,#EEEDFF);display:flex;flex-direction:column;gap:12px;min-width:0;max-width:100%;margin-top:12px;padding:16px;border:1px solid var(--v-line);border-radius:14px;background:#F8F9FC;color:var(--v-ink)}
.character-subhead{display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;min-width:0}
.character-subhead b{font-size:14px;font-weight:650;line-height:1.4;color:var(--v-ink)}
.character-picker-note,.character-picker-status,.character-picker-empty{margin:0;font-size:12px;line-height:1.7;color:var(--v-muted);overflow-wrap:anywhere}
.character-voice-picker .btn{display:inline-flex;align-items:center;justify-content:center;gap:6px;min-height:40px;padding:0 13px;border:1px solid var(--v-line);border-radius:10px;background:#fff;color:#34405A;font:inherit;font-size:14px;font-weight:600;line-height:1.3;cursor:pointer;box-sizing:border-box;transition:background .15s,border-color .15s,box-shadow .15s}
.character-voice-picker .btn:hover:not(:disabled){border-color:#C5CCDE;background:#F5F7FB}
.character-voice-picker .btn.primary{border-color:var(--v-accent);background:var(--v-accent);color:#fff;box-shadow:0 4px 12px rgba(81,70,229,.18)}
.character-voice-picker .btn.primary:hover:not(:disabled){border-color:#4338D1;background:#4338D1}
.character-voice-picker .btn:disabled{opacity:.48;cursor:not-allowed;box-shadow:none}
.character-voice-picker .btn:focus-visible{outline:2px solid var(--v-accent);outline-offset:2px}
.character-voice-picker .text-link{display:inline-flex;align-items:center;gap:4px;margin-left:4px;color:var(--v-accent);font-size:12px;font-weight:600;text-decoration:none}
.character-voice-picker .text-link:hover{text-decoration:underline}
.character-voice-options{display:flex;flex-direction:column;gap:8px;min-width:0}
.character-voice-option{display:flex;align-items:center;gap:10px;width:100%;min-width:0;min-height:56px;padding:10px 12px;border:1px solid var(--v-line);border-radius:12px;background:#fff;color:var(--v-ink);text-align:left;cursor:pointer;box-sizing:border-box;transition:border-color .15s,background .15s,box-shadow .15s}
.character-voice-option:hover{border-color:#C4BFF6;background:#FBFAFF}
.character-voice-option.active{border-color:#B5AEF4;background:#F3F2FF;box-shadow:0 3px 10px rgba(81,70,229,.1)}
.character-voice-option:focus-visible{outline:2px solid var(--v-accent);outline-offset:1px}
.voice-option-mark{display:grid;place-items:center;width:34px;height:34px;flex:none;border-radius:10px;background:var(--v-soft);color:var(--v-accent);font-size:14px;font-weight:700;line-height:1}
.character-voice-option.active .voice-option-mark{background:var(--v-accent);color:#fff}
.voice-option-main{display:flex;flex:1;flex-direction:column;gap:3px;min-width:0}
.voice-option-main b{font-size:14px;font-weight:600;line-height:1.4;color:var(--v-ink);overflow-wrap:anywhere}
.voice-option-main small{font-size:12px;line-height:1.55;color:var(--v-muted);overflow-wrap:anywhere}
.character-voice-option .badge{flex:none;font-size:12px;line-height:1.45;padding:3px 8px;border-radius:6px}
.character-voice-confirm{display:flex;flex-direction:column;gap:12px;min-width:0;padding-top:14px;border-top:1px solid #E3E8F1}
.character-confirm-head{display:flex;align-items:center;gap:10px;min-width:0}
.character-confirm-head>div{display:flex;flex-direction:column;gap:3px;min-width:0}
.character-confirm-head b{font-size:14px;font-weight:650;line-height:1.4;color:var(--v-ink);overflow-wrap:anywhere}
.character-confirm-head small{font-size:12px;line-height:1.55;color:var(--v-muted);overflow-wrap:anywhere}
.character-actions{display:flex;align-items:center;gap:10px;flex-wrap:wrap;min-width:0}
.character-playing-label{font-size:12px;line-height:1.55;overflow-wrap:anywhere}
.character-check{display:flex!important;flex-direction:row!important;align-items:flex-start;gap:9px;min-width:0;padding:10px 12px;border:1px solid var(--v-line);border-radius:10px;background:#fff;font-size:14px;font-weight:400;line-height:1.65;color:#3F4B64;cursor:pointer}
.character-check input{width:17px;height:17px;min-height:17px;margin:2px 0 0!important;flex:none;accent-color:var(--v-accent)}
.character-check span{min-width:0;overflow-wrap:anywhere}
.character-audio{width:100%;max-width:100%;height:40px}
.character-confirm-actions{justify-content:flex-end}
.character-alert{margin:0;padding:10px 12px;border:1px solid #F4D4CB;border-radius:9px;background:#FDF3EF;color:#963A29;font-size:13px;line-height:1.65;overflow-wrap:anywhere}
.character-picker-empty{line-height:1.8}
@media(max-width:700px){
 .character-voice-picker{padding:14px}
 .character-voice-option{align-items:flex-start;flex-wrap:wrap}
 .character-voice-option .badge{margin-left:44px}
 .character-actions .btn,.character-confirm-actions .btn{flex:1 1 auto;min-height:44px}
 .character-confirm-actions .btn{width:100%}
}
@media(prefers-reduced-motion:reduce){
 .character-voice-option,.character-voice-picker .btn{transition:none}
}
</style>
