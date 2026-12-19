<script setup lang="ts">
import { onBeforeUnmount, ref } from 'vue'
import { useWorkbench } from '../stores/workbench'
import Icon from './Icon.vue'

const store = useWorkbench()
const input = ref('你好，欢迎使用 MiMo 语音合成。')
const voice = ref('苏打')
const projectId = ref('')
const loading = ref(false)
const saving = ref(false)
const error = ref('')
const audioUrl = ref('')
const generatedVoice = ref('')
let audioBlob: Blob | null = null

function clearAudio() {
  if (audioUrl.value) URL.revokeObjectURL(audioUrl.value)
  audioUrl.value = ''
  audioBlob = null
}
onBeforeUnmount(clearAudio)

async function generate() {
  if (loading.value || !input.value.trim()) return
  error.value = ''
  clearAudio()
  loading.value = true
  try {
    // 每次点击只提交一次请求；超时后由用户决定是否再次尝试。
    const response = await fetch('/api/v1/speech/mimo', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: input.value.trim(), voice: voice.value }),
      signal: AbortSignal.timeout(120000),
    })
    const result = await response.json()
    if (!response.ok) throw new Error(result.message || '语音生成失败，请查看服务状态。')
    const encoded = result.data?.audioBase64
    if (typeof encoded !== 'string' || result.data?.format !== 'wav') throw new Error('供应商未返回有效的 WAV 音频。')
    const decoded = atob(encoded)
    const bytes = Uint8Array.from(decoded, char => char.charCodeAt(0))
    if (!bytes.length) throw new Error('供应商返回的音频为空。')
    audioBlob = new Blob([bytes], { type: 'audio/wav' })
    generatedVoice.value = voice.value
    audioUrl.value = URL.createObjectURL(audioBlob)
  } catch (e) {
    error.value = e instanceof DOMException && e.name === 'TimeoutError'
      ? '请求超时，供应商是否已处理未知；未自动重试，请核对后再试。'
      : e instanceof TypeError ? '连接中断，供应商是否已处理未知；未自动重试，请核对后再试。'
      : e instanceof Error ? e.message : '语音生成失败。'
  } finally {
    loading.value = false
  }
}

async function save() {
  if (!audioBlob || saving.value) return
  saving.value = true
  try {
    const file = new File([audioBlob], `MiMo-${generatedVoice.value}-${Date.now()}.wav`, { type: 'audio/wav' })
    await store.addAsset(file, projectId.value, `MiMo TTS 生成（${generatedVoice.value}）`)
  } finally {
    saving.value = false
  }
}
</script>

<template>
  <section class="mimo-panel" aria-labelledby="mimo-title">
    <div class="mimo-head">
      <span class="mimo-icon" aria-hidden="true"><Icon name="AudioLines" :size="18"/></span>
      <div class="mimo-heading">
        <h2 id="mimo-title">MiMo 语音试听</h2>
        <p>点击生成将调用真实 MiMo 语音服务。限时免费与实际计费以供应商当前规则为准；不会自动重试。</p>
      </div>
    </div>
    <div class="mimo-workbench">
      <label class="mimo-field mimo-text">试听文本<textarea v-model="input" maxlength="500" rows="3" placeholder="输入要合成的短句" :disabled="loading"/></label>
      <div class="mimo-controls">
        <label class="mimo-field">音色<select v-model="voice" :disabled="loading"><option v-for="name in ['苏打','冰糖','茉莉','白桦']" :key="name" :value="name">{{ name }}</option></select></label>
        <button type="button" class="btn primary mimo-generate" :disabled="loading || !input.trim()" @click="generate">{{ loading ? '正在生成…' : '生成语音' }}</button>
      </div>
    </div>
    <p v-if="error" class="mimo-error" role="alert">{{ error }}</p>
    <div v-if="audioUrl" class="mimo-result">
      <span class="mimo-result-icon" aria-hidden="true"><Icon name="CheckCircle2" :size="16"/></span>
      <audio :src="audioUrl" controls aria-label="试听生成的语音"/>
      <label class="mimo-field mimo-save-project">关联作品<select v-model="projectId"><option value="">不关联</option><option v-for="project in store.actualProjects" :key="project.id" :value="project.id">{{ project.title }}</option></select></label>
      <button type="button" class="btn mimo-save" :disabled="saving" @click="save">{{ saving ? '保存中…' : '保存到素材库' }}</button>
    </div>
  </section>
</template>

<style scoped>
.mimo-panel{--m-ink:var(--ink,#18213D);--m-muted:var(--muted,#596781);--m-line:var(--line,#DFE5F0);--m-accent:var(--accent,#5146E5);--m-soft:var(--soft,#EEEDFF);display:flex;flex-direction:column;gap:16px;min-width:0;max-width:100%;margin:16px 0 24px;padding:20px 22px;border:1px solid var(--m-line);border-radius:14px;background:var(--surface,#fff);color:var(--m-ink);box-shadow:0 1px 2px rgba(24,33,61,.04)}
.mimo-head{display:flex;align-items:center;gap:12px;min-width:0}
.mimo-icon{display:grid;place-items:center;width:38px;height:38px;flex:none;border-radius:11px;background:var(--m-soft);color:var(--m-accent)}
.mimo-heading{min-width:0;flex:1}
.mimo-heading h2{margin:0 0 3px;font-size:18px;font-weight:650;line-height:1.35;letter-spacing:-.01em;color:var(--m-ink)}
.mimo-heading p{margin:0;color:var(--m-muted);font-size:13px;line-height:1.65;overflow-wrap:anywhere}
.mimo-workbench{display:grid;grid-template-columns:minmax(0,1fr) 250px;gap:14px;align-items:end;min-width:0}
.mimo-field{display:flex;flex-direction:column;gap:6px;min-width:0;margin:0;font-size:13px;font-weight:600;line-height:1.45;color:var(--m-ink)}
.mimo-field textarea,.mimo-field select{display:block;width:100%;min-width:0;max-width:100%;margin:0;padding:9px 12px;border:1px solid var(--m-line);border-radius:10px;background:#fff;color:var(--m-ink);font:inherit;font-size:14px;font-weight:400;line-height:1.6;box-sizing:border-box;transition:border-color .15s,box-shadow .15s}
.mimo-field textarea{min-height:84px;resize:vertical}
.mimo-field select{min-height:42px;padding-right:30px}
.mimo-field textarea::placeholder{color:#8B94A7}
.mimo-field textarea:focus-visible,.mimo-field select:focus-visible{outline:none;border-color:var(--m-accent);box-shadow:0 0 0 3px rgba(81,70,229,.15)}
.mimo-field textarea:disabled,.mimo-field select:disabled{background:#F4F6FA;color:#8A93A7;cursor:not-allowed}
.mimo-controls{display:flex;flex-direction:column;gap:10px;min-width:0}
.mimo-controls .btn,.mimo-panel .btn{display:inline-flex;align-items:center;justify-content:center;gap:7px;min-height:42px;padding:0 15px;border:1px solid var(--m-line);border-radius:10px;background:#fff;color:var(--m-ink);font:inherit;font-size:14px;font-weight:600;line-height:1.3;box-sizing:border-box;cursor:pointer;transition:background .15s,border-color .15s,box-shadow .15s}
.mimo-panel .btn:hover:not(:disabled){background:#F6F7FB;border-color:#C7CEE0}
.mimo-panel .btn.primary{border-color:var(--m-accent);background:var(--m-accent);color:#fff;box-shadow:0 4px 12px rgba(81,70,229,.18)}
.mimo-panel .btn.primary:hover:not(:disabled){border-color:#4338D1;background:#4338D1}
.mimo-panel .btn:disabled{opacity:.48;cursor:not-allowed;box-shadow:none}
.mimo-panel .btn:focus-visible{outline:2px solid var(--m-accent);outline-offset:2px}
.mimo-error{margin:0;padding:10px 12px;border-radius:10px;background:#FDEEE9;color:#A13C2B;font-size:13px;line-height:1.65;overflow-wrap:anywhere}
.mimo-result{display:flex;align-items:center;gap:12px;flex-wrap:wrap;min-width:0;padding:12px;border:1px solid var(--m-line);border-radius:12px;background:#F8F9FC}
.mimo-result-icon{display:grid;place-items:center;width:28px;height:28px;flex:none;border-radius:8px;background:#E7F5EF;color:var(--green,#08775D)}
.mimo-result audio{flex:1 1 240px;min-width:0;width:100%;max-width:100%;height:38px}
.mimo-save-project{flex:0 1 200px;min-width:0;font-size:13px}
.mimo-result .mimo-save{flex:none}
@media(max-width:900px){
 .mimo-workbench{grid-template-columns:minmax(0,1fr)}
 .mimo-controls{flex-direction:row;align-items:end}
 .mimo-controls .mimo-field{flex:1 1 180px}
 .mimo-controls .mimo-generate{flex:0 1 auto;min-width:132px}
}
@media(max-width:640px){
 .mimo-panel{padding:16px;margin:14px 0 20px}
 .mimo-head{align-items:flex-start}
 .mimo-controls{flex-direction:column;align-items:stretch}
 .mimo-controls .mimo-generate{width:100%}
 .mimo-field textarea,.mimo-field select{font-size:16px;min-height:44px}
 .mimo-result{align-items:stretch;flex-direction:column}
 .mimo-result audio,.mimo-save-project,.mimo-result .mimo-save{width:100%;flex:1 1 auto}
 .mimo-result-icon{display:none}
}
@media(prefers-reduced-motion:reduce){
 .mimo-field textarea,.mimo-field select,.mimo-panel .btn{transition:none}
}
</style>
