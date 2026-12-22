<script setup lang="ts">
import {computed,reactive,ref} from 'vue'
import {useWorkbench} from '../stores/workbench'
import {uid,type Model} from '../lib/domain'
import Dialog from '../components/Dialog.vue'
import Icon from '../components/Icon.vue'
import ModelDefaultSelect from '../components/ModelDefaultSelect.vue'
import MimoSpeechTest from '../components/MimoSpeechTest.vue'

const store=useWorkbench()
const TTS='TTS'
const tab=ref<'LLM'|'TTS'>('LLM'),dialogMode=ref<'LLM'|'TTS'>('LLM')
const open=ref(false),query=ref(''),capFilter=ref(''),editing=ref('')
const params=ref('{\n  "temperature": 0.6\n}')
const blank=(mode:'LLM'|'TTS'='LLM')=>({id:uid('model'),name:'',provider:'',protocol:'CHAT_COMPLETIONS_COMPATIBLE',baseUrl:'',remoteModelId:'',credentialRef:'CREATOR_MODEL_KEY',capabilities:[mode==='TTS'?TTS:'TEXT_REASONING'],parameters:{},enabled:false,verified:false})
const form=reactive<Model>(blank())
const protocols=['CHAT_COMPLETIONS_COMPATIBLE','RESPONSES','ANTHROPIC_MESSAGES','GEMINI_GENERATE_CONTENT','CUSTOM_HTTP','LOCAL_GATEWAY']
const isTts=(model:Model)=>model.capabilities.includes(TTS)
const llmModels=computed(()=>store.state.models.filter(model=>!isTts(model)))
const ttsModels=computed(()=>store.state.models.filter(isTts))
const currentModels=computed(()=>tab.value==='TTS'?ttsModels.value:llmModels.value)
const llmCapabilities=computed(()=>store.catalog.capabilities.filter(c=>c.id!==TTS))
const capabilityOptions=computed(()=>store.catalog.capabilities.filter(c=>dialogMode.value==='TTS'?c.id===TTS:c.id!==TTS))
const filtered=computed(()=>currentModels.value.filter(m=>(m.name+m.provider+m.remoteModelId).toLowerCase().includes(query.value.toLowerCase())&&(tab.value==='TTS'||!capFilter.value||m.capabilities.includes(capFilter.value))))
const providerCount=computed(()=>new Set(store.state.models.map(model=>model.provider.trim()).filter(Boolean)).size)
const filterActive=computed(()=>!!query.value.trim()||(tab.value==='LLM'&&!!capFilter.value))

function capabilityName(id:string){return store.catalog.capabilities.find(item=>item.id===id)?.name??id}
function capabilitySummary(model:Model){return model.capabilities.map(capabilityName).join('、')}
function clearFilters(){query.value='';capFilter.value=''}
function switchTab(next:'LLM'|'TTS'){if(tab.value===next)return;tab.value=next;query.value='';capFilter.value=''}

function edit(m?:Model){
 const mode:'LLM'|'TTS'=m?(isTts(m)?'TTS':'LLM'):tab.value
 dialogMode.value=mode
 const source=m?JSON.parse(JSON.stringify(m)):blank(mode)
 if(mode==='TTS')source.capabilities=[TTS]
 Object.assign(form,source)
 editing.value=m?.id??''
 params.value=JSON.stringify(form.parameters??{},null,2)
 open.value=true
}
async function save(){
 try{
  const parameters=JSON.parse(params.value)
  if(!parameters||Array.isArray(parameters)||typeof parameters!=='object')throw new Error('参数必须是 JSON 对象')
  if(await store.command({type:'SAVE_MODEL',payload:{model:{...form,parameters}}},'模型档案已保存；接入与能力验证尚未执行'))open.value=false
 }catch(e){store.toast(e instanceof Error?e.message:'参数格式错误','error')}
}
</script>
<template>
<div class="page-content models-page">
 <div class="page-heading model-page-heading">
  <div>
   <span class="page-eyebrow">选择适合每一步的能力</span>
   <h1>你的模型团队<span class="heading-dot">.</span></h1>
   <p>一个工作台，连接不同服务商。让合适的模型，做擅长的事。</p>
  </div>
  <button class="btn primary model-register-btn" @click="edit()"><Icon name="Plus" :size="16"/>{{tab==='TTS'?'登记 TTS 模型':'登记模型'}}</button>
 </div>
 <div class="model-tabs" role="tablist" aria-label="模型类型">
  <button type="button" role="tab" :aria-selected="tab==='LLM'" :class="['model-tab',{active:tab==='LLM'}]" @click="switchTab('LLM')"><Icon name="Boxes" :size="16"/>大模型<span class="model-tab-count">{{llmModels.length}}</span></button>
  <button type="button" role="tab" :aria-selected="tab==='TTS'" :class="['model-tab',{active:tab==='TTS'}]" @click="switchTab('TTS')"><Icon name="AudioLines" :size="16"/>TTS 语音合成<span class="model-tab-count">{{ttsModels.length}}</span></button>
 </div>
 <div class="model-summary-strip">
  <span><Icon name="Boxes" :size="15"/><b>{{llmModels.length}}</b> 个大模型</span>
  <span><Icon name="AudioLines" :size="15"/><b>{{ttsModels.length}}</b> 个 TTS 模型</span>
  <span><Icon name="Shapes" :size="15"/><b>{{store.catalog.capabilities.length}}</b> 类可选能力</span>
  <span><Icon name="GitBranch" :size="15"/><b>4</b> 级配置继承</span>
  <span v-if="providerCount"><Icon name="Plug" :size="15"/><b>{{providerCount}}</b> 个服务商</span>
  <span class="muted model-summary-note">登记不等于已连接；真实调用需显式授权并核验</span>
 </div>
 <div class="filter-bar model-filter-bar">
  <div class="inline-search wide model-search"><Icon name="Search" :size="16"/><input v-model="query" :placeholder="tab==='TTS'?'搜索 TTS 模型、服务商或模型 ID':'搜索大模型、服务商或模型 ID'" aria-label="搜索模型"></div>
  <select v-if="tab==='LLM'" v-model="capFilter" class="filter-select model-cap-filter" aria-label="按能力筛选"><option value="">全部模型能力</option><option v-for="c in llmCapabilities" :key="c.id" :value="c.id">{{c.name}}</option></select>
  <button v-if="filterActive" type="button" class="btn model-clear-filter" @click="clearFilters"><Icon name="RotateCcw" :size="14"/>清空筛选</button>
 </div>
 <div class="model-table" v-if="filtered.length">
  <div class="model-table-header"><span>模型 / 服务商</span><span>能力</span><span>协议与状态</span><span/></div>
  <div v-for="m in filtered" :key="m.id" class="model-table-row">
   <div class="model-name-cell"><span class="model-avatar" aria-hidden="true"><Icon :name="tab==='TTS'?'AudioLines':'Boxes'" :size="20"/></span><div><b>{{m.name}}</b><small>{{m.provider||'自定义服务商'}} · {{m.remoteModelId}}</small></div></div>
   <div class="capability-tags" :title="capabilitySummary(m)"><span v-for="c in m.capabilities.slice(0,3)" :key="c">{{capabilityName(c)}}</span><span v-if="m.capabilities.length>3" class="capability-more">+{{m.capabilities.length-3}}</span><span v-if="!m.capabilities.length" class="capability-more">未声明能力</span></div>
   <div class="model-protocol"><small class="protocol-label">{{m.protocol}}</small><span class="badge neutral model-status-badge">待接入验证</span></div>
   <button class="icon-btn model-edit-btn" :aria-label="'编辑'+m.name" @click="edit(m)"><Icon name="Pencil" :size="16"/></button>
  </div>
 </div>
 <div v-else class="empty-state model-empty">
  <span class="empty-orbit" aria-hidden="true"><Icon :name="tab==='TTS'?'AudioLines':'Boxes'" :size="32"/></span>
  <h2>{{filterActive?'没有匹配的模型':tab==='TTS'?'登记你的第一个 TTS 模型':'把你的第一个模型，带进工作台'}}</h2>
  <p v-if="filterActive">当前搜索或能力筛选下没有结果，清空筛选后再试，或登记新的模型档案。</p>
  <p v-else-if="tab==='TTS'">TTS 模型单独管理、单独绑定，不会与大模型混用默认。<br>支持自定义服务地址、真实模型 ID、协议和参数预设。</p>
  <p v-else>支持自定义服务地址、真实模型 ID、协议、能力和参数预设。<br>真实密钥由后端环境变量提供，不写入浏览器配置。</p>
  <button v-if="filterActive" type="button" class="btn primary" @click="clearFilters"><Icon name="RotateCcw" :size="15"/>清空筛选</button>
  <button v-else type="button" class="btn primary" @click="edit()"><Icon name="Plus" :size="16"/>{{tab==='TTS'?'登记 TTS 模型':'登记一个模型'}}</button>
 </div>
 <template v-if="tab==='LLM'">
  <section class="bindings-section" aria-labelledby="bindings-title">
   <div class="global-default-panel"><ModelDefaultSelect scope="GLOBAL" label="全局默认模型"/><p>下方能力默认可覆盖全局模型。TTS 语音合成在单独的 TTS 页签中配置，不会混用大模型默认。</p></div>
   <div class="section-heading bindings-heading"><div><h2 id="bindings-title">全局能力默认</h2><p>节点覆盖 → 项目覆盖 → Agent 默认 → 全局默认。</p></div><span class="bindings-icon" aria-hidden="true"><Icon name="GitBranch" :size="18"/></span></div>
   <div class="binding-grid"><label v-for="cap in llmCapabilities.map(c=>c.id)" :key="cap"><span>{{capabilityName(cap)}}</span><select :value="store.state.globalBindings[cap]??''" @change="store.command({type:'SET_BINDING',payload:{scope:'GLOBAL',capability:cap,modelId:($event.target as HTMLSelectElement).value}},'全局默认已保存')"><option value="">继承全局模型（需支持此能力）</option><option v-for="m in store.state.models.filter(m=>m.capabilities.includes(cap))" :key="m.id" :value="m.id">{{m.name}}</option></select></label></div>
  </section>
 </template>
 <template v-else>
  <section class="bindings-section" aria-labelledby="tts-bindings-title">
   <div class="section-heading bindings-heading"><div><h2 id="tts-bindings-title">TTS 默认模型</h2><p>语音合成单独绑定 TTS 模型，不继承大模型的全局默认。</p></div><span class="bindings-icon" aria-hidden="true"><Icon name="AudioLines" :size="18"/></span></div>
   <div class="binding-grid"><label><span>{{capabilityName('TTS')}}</span><select :value="store.state.globalBindings['TTS']??''" @change="store.command({type:'SET_BINDING',payload:{scope:'GLOBAL',capability:'TTS',modelId:($event.target as HTMLSelectElement).value}},'TTS 默认模型已保存')"><option value="">未指定 TTS 模型</option><option v-for="m in ttsModels" :key="m.id" :value="m.id">{{m.name}}</option></select></label></div>
  </section>
  <MimoSpeechTest/>
 </template>
 <Dialog :open="open" :title="editing?(dialogMode==='TTS'?'编辑 TTS 模型档案':'编辑模型档案'):(dialogMode==='TTS'?'登记 TTS 模型':'登记你的模型')" wide @close="open=false">
  <form class="form-stack model-form" @submit.prevent="save">
   <div class="form-row">
    <label>显示名称<input v-model="form.name" required placeholder="例如：我的写作模型" maxlength="80"></label>
    <label>服务商<input v-model="form.provider" placeholder="自定义服务商" maxlength="80"></label>
   </div>
   <div class="form-row">
    <label>协议<select v-model="form.protocol"><option v-for="p in protocols" :key="p">{{p}}</option></select></label>
    <label>真实模型 ID<input v-model="form.remoteModelId" required placeholder="填写供应商提供的模型标识"></label>
   </div>
   <label>服务地址<input v-model="form.baseUrl" type="url" required placeholder="https://your-provider.example/v1"></label>
   <label>认证环境变量名称<input v-model="form.credentialRef" required pattern="[A-Z][A-Z0-9_]*" placeholder="CREATOR_MODEL_KEY"><small>这里只填变量名，请勿粘贴 API Key。真实运行时由运行服务读取凭据并向模型服务商认证。</small></label>
   <fieldset class="capability-picker"><legend>{{dialogMode==='TTS'?'TTS 能力':'模型能力'}}</legend><div class="capability-grid"><label v-for="c in capabilityOptions" :key="c.id" class="checkbox-label capability-option"><input type="checkbox" :value="c.id" v-model="form.capabilities"><span>{{c.name}}</span></label></div><small v-if="dialogMode==='TTS'" class="capability-note">TTS 模型只在「TTS 语音合成」页签中管理和绑定，不会作为大模型默认。</small></fieldset>
   <label>参数预设（JSON）<textarea class="code-input" v-model="params" rows="5" spellcheck="false"/><small>真实调用前需按模型协议核对参数映射；当前仅保存档案。</small></label>
   <div class="dialog-actions model-form-actions">
    <button type="button" class="btn danger-text model-delete-btn" v-if="editing" @click="store.command({type:'DELETE_MODEL',payload:{id:editing}},'模型档案已移除，相关绑定已清理').then(ok=>{if(ok)open=false})"><Icon name="Trash2" :size="15"/>移除档案</button>
    <button type="button" class="btn" :disabled="store.saving" @click="open=false"><Icon name="X" :size="15"/>取消</button>
    <button type="submit" class="btn primary" :disabled="store.saving"><Icon name="Save" :size="16"/>保存模型</button>
   </div>
  </form>
 </Dialog>
</div>
</template>
<style scoped>
.models-page{--m-ink:var(--ink,#18213D);--m-muted:var(--muted,#596781);--m-line:var(--line,#DFE5F0);--m-accent:var(--accent,#5146E5);--m-soft:var(--soft,#EEEDFF);min-width:0;max-width:100%;padding-bottom:24px;color:var(--m-ink)}
.models-page .page-heading{display:flex;align-items:flex-end;justify-content:space-between;gap:14px 24px;flex-wrap:wrap;margin-bottom:14px;min-width:0}
.models-page .page-heading>div{min-width:0;flex:1 1 320px}
.models-page .page-eyebrow{display:block;margin-bottom:5px;font-size:12px;font-weight:600;line-height:1.5;letter-spacing:.05em;color:var(--m-accent)}
.models-page .page-heading h1{margin:0;font-size:26px;font-weight:650;line-height:1.3;letter-spacing:-.02em;color:var(--m-ink);overflow-wrap:anywhere}
.models-page .heading-dot{color:var(--m-accent)}
.models-page .page-heading p{margin:6px 0 0;font-size:14px;line-height:1.65;color:var(--m-muted);overflow-wrap:anywhere}
.models-page .btn{display:inline-flex;align-items:center;justify-content:center;gap:7px;min-height:40px;padding:0 15px;border:1px solid var(--m-line);border-radius:10px;background:#fff;color:#34405A;font:inherit;font-size:14px;font-weight:600;line-height:1.3;white-space:nowrap;cursor:pointer;box-sizing:border-box;transition:background .15s,border-color .15s,box-shadow .15s}
.models-page .btn:hover:not(:disabled){border-color:#C5CCDE;background:#F5F7FB}
.models-page .btn.primary{border-color:var(--m-accent);background:var(--m-accent);color:#fff;box-shadow:0 4px 12px rgba(81,70,229,.18)}
.models-page .btn.primary:hover:not(:disabled){border-color:#4338D1;background:#4338D1}
.models-page .btn:disabled{opacity:.48;cursor:not-allowed;box-shadow:none}
.models-page .btn:focus-visible{outline:2px solid var(--m-accent);outline-offset:2px}
.model-register-btn{flex:none;min-height:42px;padding:0 17px}
.model-tabs{display:inline-flex;align-items:center;gap:4px;flex-wrap:wrap;max-width:100%;margin:0 0 14px;padding:4px;border:1px solid var(--m-line);border-radius:12px;background:#F4F6FA;box-sizing:border-box}
.model-tab{display:inline-flex;align-items:center;gap:7px;min-height:38px;padding:0 14px;border:1px solid transparent;border-radius:9px;background:transparent;color:#56627B;font:inherit;font-size:14px;font-weight:600;line-height:1.3;white-space:nowrap;cursor:pointer;transition:background .15s,border-color .15s,color .15s,box-shadow .15s}
.model-tab:hover{color:var(--m-ink)}
.model-tab.active{border-color:#D9D5FA;background:#fff;color:var(--m-accent);box-shadow:0 1px 2px rgba(24,33,61,.06)}
.model-tab:focus-visible{outline:2px solid var(--m-accent);outline-offset:1px}
.model-tab-count{display:inline-flex;align-items:center;justify-content:center;min-width:20px;height:20px;padding:0 6px;border-radius:999px;background:#E7EAF2;color:#5A6680;font-size:12px;font-weight:700;font-variant-numeric:tabular-nums}
.model-tab.active .model-tab-count{background:var(--m-soft);color:#423BA3}
.model-summary-strip{display:flex;align-items:center;gap:8px 18px;flex-wrap:wrap;min-width:0;margin:0 0 14px;font-size:13px;line-height:1.6;color:#5B6780}
.model-summary-strip>span{display:inline-flex;align-items:center;gap:6px;min-width:0;white-space:nowrap}
.model-summary-strip>span>svg{color:var(--m-accent)}
.model-summary-strip b{font-weight:700;color:var(--m-ink);font-variant-numeric:tabular-nums}
.model-summary-strip .model-summary-note{margin-left:auto;padding:4px 9px;border:1px solid #F0DCC0;border-radius:8px;background:#FFF8ED;color:#85551F;font-size:12px;font-weight:500;white-space:normal;overflow-wrap:anywhere}
.model-filter-bar{display:flex;align-items:center;justify-content:flex-start;gap:10px;flex-wrap:wrap;min-width:0;margin:0 0 14px}
.model-filter-bar .model-search{display:flex;flex:1 1 260px;align-items:center;gap:8px;width:auto;max-width:420px;min-width:200px;min-height:42px;padding:0 12px;border:1px solid var(--m-line);border-radius:10px;background:#fff;color:#7B859C;transition:border-color .15s,box-shadow .15s}
.model-filter-bar .model-search:focus-within{border-color:var(--m-accent);box-shadow:0 0 0 3px rgba(81,70,229,.13);color:var(--m-accent)}
.model-filter-bar .model-search input{flex:1;min-width:0;width:100%;min-height:38px;margin:0;padding:0;border:0;border-radius:0;background:transparent;color:var(--m-ink);font:inherit;font-size:14px;line-height:1.45;outline:none;box-shadow:none}
.model-filter-bar .model-search input::placeholder{color:#858FA4}
.model-filter-bar .model-cap-filter{width:auto;min-width:180px;max-width:260px;min-height:42px;margin:0;padding:8px 32px 8px 12px;border:1px solid var(--m-line);border-radius:10px;background:#fff;color:var(--m-ink);font:inherit;font-size:14px;font-weight:500}
.model-filter-bar .model-cap-filter:focus-visible{outline:none;border-color:var(--m-accent);box-shadow:0 0 0 3px rgba(81,70,229,.13)}
.model-clear-filter{flex:none;min-height:42px!important}
.model-table{overflow:hidden;border:1px solid var(--m-line);border-radius:14px;background:#fff;box-shadow:0 1px 2px rgba(24,33,61,.04);min-width:0}
.model-table-header{display:grid;grid-template-columns:minmax(0,2.1fr) minmax(0,1.45fr) minmax(0,1.05fr) 42px;align-items:center;gap:16px;padding:10px 18px;border-bottom:1px solid #E9EDF4;background:#F8F9FC;color:#748097;font-size:12px;font-weight:600;line-height:1.5;letter-spacing:.02em}
.model-table-row{display:grid;grid-template-columns:minmax(0,2.1fr) minmax(0,1.45fr) minmax(0,1.05fr) 42px;align-items:center;gap:16px;min-width:0;padding:14px 18px;border-top:1px solid #EEF1F6;transition:background .15s}
.model-table-row:first-of-type{border-top:0}
.model-table-row:hover{background:#FBFCFF}
.model-name-cell{display:flex;align-items:center;gap:12px;min-width:0}
.model-avatar{display:grid;place-items:center;width:42px;height:42px;flex:none;border-radius:11px;background:var(--m-soft);color:var(--m-accent)}
.model-name-cell>div{min-width:0}
.model-name-cell b{display:block;font-size:14px;font-weight:650;line-height:1.45;color:var(--m-ink);overflow-wrap:anywhere}
.model-name-cell small{display:block;margin-top:3px;font-size:12px;line-height:1.55;color:var(--m-muted);overflow-wrap:anywhere;word-break:break-word}
.capability-tags{display:flex;align-items:center;gap:6px;flex-wrap:wrap;min-width:0}
.capability-tags>span{padding:3px 8px;border-radius:6px;background:#F0F2F7;color:#536079;font-size:12px;font-weight:500;line-height:1.45;overflow-wrap:anywhere}
.capability-tags .capability-more{background:var(--m-soft);color:#423BA3;font-weight:600;white-space:nowrap}
.model-protocol{display:flex;flex-direction:column;align-items:flex-start;gap:6px;min-width:0}
.protocol-label{display:block;max-width:100%;font-family:ui-monospace,SFMono-Regular,Consolas,monospace;font-size:12px;line-height:1.45;color:#66728A;overflow-wrap:anywhere;word-break:break-word}
.model-status-badge{padding:3px 8px;border:1px solid #F0DCC0;border-radius:6px;background:#FFF8ED;color:#85551F;font-size:12px;font-weight:600;line-height:1.45;white-space:nowrap}
.models-page .model-edit-btn{display:inline-flex;align-items:center;justify-content:center;width:38px;height:38px;min-width:38px;padding:0;border:1px solid var(--m-line);border-radius:10px;background:#fff;color:#56627B;cursor:pointer;transition:background .15s,border-color .15s,color .15s}
.models-page .model-edit-btn:hover{border-color:#C5BFF6;background:#F5F4FF;color:var(--m-accent)}
.models-page .model-edit-btn:focus-visible{outline:2px solid var(--m-accent);outline-offset:2px}
.model-empty{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:12px;min-width:0;margin:0;padding:38px 20px;border:1px dashed #CFD7E7;border-radius:14px;background:#F8F9FC;color:var(--m-muted);text-align:center}
.empty-orbit{display:grid;place-items:center;width:60px;height:60px;border-radius:16px;background:var(--m-soft);color:var(--m-accent)}
.model-empty h2{margin:2px 0 0;font-size:19px;font-weight:650;line-height:1.4;color:var(--m-ink);overflow-wrap:anywhere}
.model-empty p{max-width:52ch;margin:0;font-size:13px;line-height:1.75;color:var(--m-muted);overflow-wrap:anywhere}
.bindings-section{display:flex;flex-direction:column;gap:14px;min-width:0;margin-top:6px;padding:20px 22px 22px;border:1px solid var(--m-line);border-radius:14px;background:#fff;box-shadow:0 1px 2px rgba(24,33,61,.04)}
.models-page .global-default-panel{display:grid;grid-template-columns:minmax(200px,300px) minmax(0,1fr);align-items:center;gap:12px 20px;min-width:0;margin:0;padding:12px 14px;border:1px solid #E6EAF3;border-radius:12px;background:#F8F9FC}
.models-page .global-default-panel>p{margin:0;font-size:13px;line-height:1.7;color:var(--m-muted);overflow-wrap:anywhere}
.models-page .global-default-panel .default-model-field{min-width:0}
.bindings-heading{display:flex;align-items:flex-start;justify-content:space-between;gap:12px;min-width:0;margin:0}
.bindings-heading>div{min-width:0;flex:1}
.bindings-heading h2{display:block;margin:0 0 4px;font-size:18px;font-weight:650;line-height:1.4;letter-spacing:-.01em;color:var(--m-ink)}
.bindings-heading p{margin:0;font-size:12.5px;line-height:1.65;color:var(--m-muted);overflow-wrap:anywhere}
.bindings-icon{display:grid;place-items:center;width:34px;height:34px;flex:none;border-radius:10px;background:var(--m-soft);color:var(--m-accent)}
.binding-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(min(100%,228px),1fr));gap:12px 14px;align-items:start;min-width:0}
.binding-grid label{display:flex;flex-direction:column;gap:6px;min-width:0;margin:0;font-size:14px;font-weight:600;line-height:1.45;color:#33405B}
.binding-grid label>span{min-width:0;overflow-wrap:anywhere}
.binding-grid select{display:block;width:100%;min-width:0;max-width:100%;min-height:42px;margin:0;padding:9px 30px 9px 12px;border:1px solid var(--m-line);border-radius:10px;background:#fff;color:var(--m-ink);font:inherit;font-size:14px;font-weight:500;line-height:1.5;box-sizing:border-box;transition:border-color .15s,box-shadow .15s}
.binding-grid select:hover{border-color:#C4CCE0}
.binding-grid select:focus-visible{outline:none;border-color:var(--m-accent);box-shadow:0 0 0 3px rgba(81,70,229,.14)}
.model-form{--mp-ink:var(--ink,#18213D);--mp-muted:var(--muted,#596781);--mp-line:var(--line,#DFE5F0);--mp-accent:var(--accent,#5146E5);display:flex;flex-direction:column;gap:16px;min-width:0;color:var(--mp-ink)}
.model-form .form-row{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:14px}
.model-form label{display:flex;flex-direction:column;gap:7px;min-width:0;margin:0;font-size:14px;font-weight:600;line-height:1.45;color:#33405B}
.model-form label>small{display:block;margin:0;font-size:12px;font-weight:400;line-height:1.7;color:var(--mp-muted);overflow-wrap:anywhere}
.model-form input,.model-form select,.model-form textarea{display:block;width:100%;min-width:0;max-width:100%;margin:0;padding:9px 12px;border:1px solid var(--mp-line);border-radius:10px;background:#fff;color:var(--mp-ink);font:inherit;font-size:14px;font-weight:400;line-height:1.55;box-sizing:border-box;transition:border-color .15s,box-shadow .15s}
.model-form input,.model-form select{min-height:42px}
.model-form textarea{min-height:120px;resize:vertical}
.model-form .code-input{font-family:ui-monospace,SFMono-Regular,Consolas,monospace;font-size:13px!important;line-height:1.65;background:#F8F9FC}
.model-form input::placeholder,.model-form textarea::placeholder{color:#8B94A7}
.model-form input:focus-visible,.model-form select:focus-visible,.model-form textarea:focus-visible{outline:none;border-color:var(--mp-accent);box-shadow:0 0 0 3px rgba(81,70,229,.15)}
.model-form .capability-picker{display:block;min-width:0;margin:0;padding:10px 14px 14px;border:1px solid #E6EAF3;border-radius:12px;background:#F8F9FC}
.model-form .capability-picker legend{padding:0 6px;margin:0;font-size:13px;font-weight:600;line-height:1.45;color:#33405B}
.model-form .capability-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(min(100%,150px),1fr));gap:8px 10px;margin-top:4px}
.model-form .capability-option{display:flex!important;flex-direction:row!important;align-items:flex-start;gap:8px;min-width:0;margin:0;padding:8px 9px;border:1px solid var(--mp-line);border-radius:9px;background:#fff;color:#37445E;font-size:13px!important;font-weight:500!important;line-height:1.45;cursor:pointer;transition:border-color .15s,background .15s}
.model-form .capability-option:has(input:checked){border-color:#C5BFF6;background:#F5F4FF}
.model-form .capability-option input{width:17px;height:17px;min-height:17px;margin:1px 0 0!important;flex:none;accent-color:var(--mp-accent)}
.model-form .capability-option span{min-width:0;overflow-wrap:anywhere}
.model-form .capability-note{display:block;margin:8px 2px 0;font-size:12px;font-weight:400;line-height:1.7;color:var(--mp-muted);overflow-wrap:anywhere}
.model-form-actions{display:flex;align-items:center;justify-content:flex-end;gap:10px;flex-wrap:wrap;padding-top:2px}
.model-form-actions .btn{flex:0 1 auto;min-height:42px;padding:0 16px}
.model-form-actions .model-delete-btn{margin-right:auto;border-color:#F0D2C8;color:#963A29}
.model-form-actions .model-delete-btn:hover:not(:disabled){border-color:#E4B6A8;background:#FDF3EF}
@media(max-width:960px){
 .model-summary-strip .model-summary-note{margin-left:0}
 .model-table{display:flex;flex-direction:column;gap:10px;overflow:visible;border:0;border-radius:0;background:transparent;box-shadow:none}
 .model-table-header{display:none}
 .model-table-row{grid-template-columns:minmax(0,1fr) 40px;grid-template-areas:"name edit" "caps caps" "protocol protocol";gap:10px 12px;padding:12px;border:1px solid var(--m-line);border-radius:12px;background:#fff;box-shadow:0 1px 2px rgba(24,33,61,.04)}
 .model-table-row:first-of-type{border-top:1px solid var(--m-line)}
 .models-page .model-table-row > .model-name-cell{grid-area:name;align-items:flex-start}
 .models-page .model-table-row > .capability-tags{display:flex;grid-area:caps}
 .models-page .model-table-row > .model-protocol{display:flex;grid-area:protocol;flex-direction:row;align-items:center;flex-wrap:wrap;gap:8px}
 .models-page .model-table-row > .model-edit-btn{grid-area:edit;align-self:start}
}
@media(max-width:760px){
 .bindings-section{padding:16px}
 .models-page .global-default-panel{grid-template-columns:minmax(0,1fr)}
}
@media(max-width:700px){
 .models-page .page-heading{align-items:stretch;flex-direction:column;gap:12px}
 .model-register-btn{width:100%;min-height:44px}
 .model-tabs{display:flex;width:100%}
 .model-tab{flex:1 1 0;justify-content:center;min-height:44px;padding:0 10px}
 .model-summary-strip{gap:8px 14px}
 .model-summary-strip .model-summary-note{margin-left:0;flex:1 1 100%}
 .model-filter-bar{align-items:stretch;flex-direction:column}
 .model-filter-bar .model-search{flex:1 1 auto;width:100%;max-width:none;min-width:0;min-height:44px}
 .model-filter-bar .model-search input{font-size:16px;min-height:40px}
 .model-filter-bar .model-cap-filter{width:100%;max-width:none;min-width:0;min-height:44px;font-size:14px}
 .model-clear-filter{width:100%;min-height:44px!important}
 .model-empty{padding:30px 16px}
 .model-empty .btn{min-height:44px}
 .models-page .model-table-row > .model-edit-btn{width:42px;height:42px;min-width:42px}
 .bindings-section{padding:14px}
 .binding-grid{grid-template-columns:minmax(0,1fr)}
 .binding-grid select{min-height:44px;font-size:14px}
 .model-form .form-row{grid-template-columns:minmax(0,1fr)}
 .model-form input,.model-form select,.model-form textarea{font-size:16px;min-height:44px}
 .model-form-actions{flex-direction:column-reverse;align-items:stretch}
 .model-form-actions .btn{width:100%;min-height:46px}
 .model-form-actions .model-delete-btn{margin-right:0}
}
@media(max-width:420px){
 .models-page .page-heading h1{font-size:24px}
 .model-name-cell{gap:10px}
 .model-avatar{width:38px;height:38px}
 .bindings-heading h2{font-size:17px}
}
@media(prefers-reduced-motion:reduce){
 .models-page .btn,.model-tab,.model-table-row,.models-page .model-edit-btn,.model-filter-bar .model-search,.binding-grid select,.model-form input,.model-form select,.model-form textarea,.model-form .capability-option{transition:none}
}
</style>
