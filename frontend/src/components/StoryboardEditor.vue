<script setup lang="ts">
import {computed,nextTick,ref,watch} from 'vue'
import {MAX_DURATION_MS,PRODUCTION_FIELD_LABELS,PRODUCTION_TEXT_FIELDS,dialogueInvalid,durationMs,insertShot,isKeyShot,isValidDuration,keyShotEndStateMissing,moveShot,parseStoryboard,performanceInvalid,productionSpecError,readText,removeShot,shotDialogue,shotLabel,shotPerformance,shotProductionSpec,shotTiming,splitShot,totalDurationMs,type PerformanceEntry,type ProductionSpec,type ShotChange,type SpokenLine,type StoryboardDialogue,type StoryboardDocument,type StoryboardShot} from '../lib/storyboard'

const props=withDefaults(defineProps<{modelValue:string;dialogueLines?:SpokenLine[]}>(),{dialogueLines:()=>[]})
const emit=defineEmits<{(e:'update:modelValue',value:string):void;(e:'request-template'):void}>()
const doc=ref<StoryboardDocument|null>(null),parseError=ref(''),empty=ref(false),pendingEcho=ref<string|null>(null)
const tab=ref<'shots'|'performance'>('shots'),selectedIndex=ref(-1),notice=ref('')
const shots=computed(()=>doc.value?.shots??[])
const timings=computed(()=>shotTiming(shots.value))
const selectedShot=computed(()=>shots.value[selectedIndex.value])
const selectedTiming=computed(()=>timings.value[selectedIndex.value])
const total=computed(()=>totalDurationMs(shots.value))
const selectedId=computed(()=>selectedShot.value?readText(selectedShot.value,'id'):'')
const selectedIdInvalid=computed(()=>!!selectedShot.value&&(selectedId.value===''||!/^[\p{L}\p{N}_.-]{1,100}$/u.test(selectedId.value)))
const selectedIdDuplicate=computed(()=>!!selectedId.value&&shots.value.some((shot,index)=>index!==selectedIndex.value&&readText(shot,'id')===selectedId.value))
const previousShot=computed(()=>selectedIndex.value>0?shots.value[selectedIndex.value-1]:undefined)
const previousTiming=computed(()=>selectedIndex.value>0?timings.value[selectedIndex.value-1]:undefined)
const nextShot=computed(()=>shots.value[selectedIndex.value+1])
const nextTiming=computed(()=>timings.value[selectedIndex.value+1])
const shotSpecFields=PRODUCTION_TEXT_FIELDS.filter(key=>key!=='startState'&&key!=='endState')
const productionHints:Record<string,string>={purpose:'这一镜要推进的任务',cameraPosition:'机位、高度与角度',composition:'取景范围和画面重心',cameraMovement:'推拉摇移或明确固定',continuity:'视线、服饰、道具和光色'}
const specError=computed(()=>selectedShot.value?productionSpecError(selectedShot.value):'')
const productionSpec=computed(()=>selectedShot.value?shotProductionSpec(selectedShot.value):undefined)
const keyShot=computed(()=>!!selectedShot.value&&isKeyShot(selectedShot.value))
const endStateMissing=computed(()=>!!selectedShot.value&&keyShotEndStateMissing(selectedShot.value))

function refresh(value:string){
 const result=parseStoryboard(value)
 doc.value=result.document??null
 parseError.value=result.error??''
 empty.value=!!result.empty
 if(result.document){
  selectedIndex.value=Math.max(0,Math.min(selectedIndex.value,result.document.shots.length-1))
  if(!result.document.shots.length)selectedIndex.value=-1
 }else selectedIndex.value=-1
}
watch(()=>props.modelValue,value=>{
 if(pendingEcho.value===value){pendingEcho.value=null;return}
 pendingEcho.value=null
 refresh(value)
},{immediate:true})

function commit(){
 if(!doc.value)return
 const value=JSON.stringify(doc.value,null,2)
 pendingEcho.value=value
 emit('update:modelValue',value)
}
function selectShot(index:number){selectedIndex.value=index;notice.value=''}
function setTab(value:'shots'|'performance'){tab.value=value}
function tabKeydown(event:KeyboardEvent,current:'shots'|'performance'){
 if(event.key!=='ArrowLeft'&&event.key!=='ArrowRight')return
 event.preventDefault()
 const next=current==='shots'?'performance':'shots'
 tab.value=next
 nextTick(()=>document.getElementById('storyboard-tab-'+next)?.focus())
}
function seconds(ms:number){
 const value=ms/1000
 return Number.isInteger(value)?String(value):value.toFixed(3).replace(/0+$/,'').replace(/\.$/,'')
}
function rangeLabel(timing?:{startMs:number;endMs:number;valid:boolean}){
 if(!timing)return ''
 return timing.valid?`${seconds(timing.startMs)}–${seconds(timing.endMs)} 秒`:'时长无效'
}
function applyChange(change?:ShotChange){
 if(!change||!doc.value)return false
 doc.value.shots=change.shots
 selectedIndex.value=change.index
 commit()
 return true
}
function addShot(){
 const last=shots.value.at(-1)
 const preferred=last?readText(last,'id'):'S01'
 const change=insertShot(shots.value,shots.value.length-1,preferred||'S01')
 if(applyChange(change))notice.value=`已添加镜头 ${shotLabel(change.shots[change.index],change.index)}，默认 1 秒；请填写动作并核对时长。`
}
function splitSelected(){
 const shot=selectedShot.value
 if(!shot)return
 const duration=durationMs(shot)
 if(!isValidDuration(duration)||duration<2){notice.value=`当前镜头时长不足或无效，无法拆分。请先填写 1–${MAX_DURATION_MS} 的整数毫秒时长。`;return}
 const before=shotLabel(shot,selectedIndex.value)
 const endState=readText(shotProductionSpec(shot)??{},'endState').trim()
 const change=splitShot(shots.value,selectedIndex.value)
 if(change){
  const after=shotLabel(change.shots[change.index],change.index)
  if(applyChange(change))notice.value=`已将 ${before} 拆成 ${before} 与 ${after}，两镜合计 ${duration} 毫秒保持不变。${endState?'原结束画面保留在首镜，请核对它应放在哪一镜；如需移动，请在对应镜头的「表演」页明确编辑。':''}`
 }
}
function moveSelected(delta:number){
 if(applyChange(moveShot(shots.value,selectedIndex.value,delta)))notice.value=delta<0?'镜头已上移。':'镜头已下移。'
}
function removeSelected(){
 const shot=selectedShot.value
 if(!shot)return
 const label=shotLabel(shot,selectedIndex.value)
 if(applyChange(removeShot(shots.value,selectedIndex.value)))notice.value=`已从当前草稿移除 ${label}；历史批次和原件不会被删除。`
}
function startBlank(){
 const blank:StoryboardDocument={shots:[{id:'S01',action:'',framing:'',durationMs:1000,source:'',transition:'',dialogue:[]}],assetNeeds:[],styleGuideRef:'',animaticRef:'',hardShotTest:''}
 doc.value=blank
 selectedIndex.value=0
 commit()
 notice.value='已从空白开始；请填写动作、景别、来源和接点。'
}
function setShotText(shot:StoryboardShot,key:string,event:Event){
 shot[key]=(event.target as HTMLInputElement|HTMLTextAreaElement).value
 commit()
}
function setShotId(shot:StoryboardShot,event:Event){
 shot.id=(event.target as HTMLInputElement).value
 commit()
}
function setShotDuration(shot:StoryboardShot,event:Event){
 const raw=(event.target as HTMLInputElement).value
 const value=raw===''?0:Number(raw)
 shot.durationMs=Number.isFinite(value)?value:0
 commit()
}
function ensureProductionSpec(shot:StoryboardShot):ProductionSpec|undefined{
 const error=productionSpecError(shot)
 if(error){notice.value=error;return undefined}
 const existing=shotProductionSpec(shot)
 if(existing)return existing
 const created:ProductionSpec={}
 shot.productionSpec=created
 return created
}
function setKeyShot(shot:StoryboardShot,event:Event){
 const spec=ensureProductionSpec(shot)
 if(!spec)return
 spec.keyShot=(event.target as HTMLInputElement).checked
 commit()
}
function setProductionText(shot:StoryboardShot,key:string,event:Event){
 const spec=ensureProductionSpec(shot)
 if(!spec)return
 spec[key]=(event.target as HTMLInputElement|HTMLTextAreaElement).value
 commit()
}
function goToEndState(){
 tab.value='performance'
 notice.value=''
 nextTick(()=>document.getElementById('storyboard-end-state')?.focus())
}
function hintFor(line:StoryboardDialogue){return props.dialogueLines.find(item=>item.line===Number(line.line))}
function dialogueMismatch(line:StoryboardDialogue){
 const hint=hintFor(line)
 return !!hint&&(hint.speaker!==readText(line,'speaker')||hint.text!==readText(line,'text'))
}
function setDialogueLine(line:StoryboardDialogue,event:Event){
 const number=Number((event.target as HTMLSelectElement|HTMLInputElement).value)
 line.line=Number.isFinite(number)?Math.trunc(number):1
 const hint=hintFor(line)
 if(hint){line.speaker=hint.speaker;line.text=hint.text}
 commit()
}
function setDialogueText(line:StoryboardDialogue,key:string,event:Event){
 line[key]=(event.target as HTMLInputElement).value
 commit()
}
function addDialogue(){
 const shot=selectedShot.value
 if(!shot)return
 if(dialogueInvalid(shot)){notice.value='本镜 dialogue 不是有效数组，请先在「原文编辑」中修正后再添加引用。';return}
 if(!Array.isArray(shot.dialogue))shot.dialogue=[]
 const used=new Set(shotDialogue(shot).map(line=>Number(line.line)))
 const hint=props.dialogueLines.find(item=>!used.has(item.line))??props.dialogueLines[0]
 shot.dialogue.push({line:hint?.line??(shotDialogue(shot).length+1),speaker:hint?.speaker??'',text:hint?.text??''})
 commit()
}
function removeDialogue(index:number){
 const shot=selectedShot.value
 if(!shot||!Array.isArray(shot.dialogue))return
 shot.dialogue.splice(index,1)
 commit()
}
function addPerformance(){
 const shot=selectedShot.value
 if(!shot)return
 if(performanceInvalid(shot)){notice.value='本镜 performance 不是有效数组，请先在「原文编辑」中修正后再添加表演条目。';return}
 if(!Array.isArray(shot.performance))shot.performance=[]
 shot.performance.push({actor:'',cue:'',action:''})
 commit()
}
function setPerformanceText(entry:PerformanceEntry,key:string,event:Event){
 entry[key]=(event.target as HTMLInputElement|HTMLTextAreaElement).value
 commit()
}
function movePerformance(index:number,delta:number){
 const shot=selectedShot.value
 if(!shot||!Array.isArray(shot.performance))return
 const target=index+delta
 if(target<0||target>=shot.performance.length)return
 const [entry]=shot.performance.splice(index,1)
 shot.performance.splice(target,0,entry)
 commit()
}
function removePerformance(index:number){
 const shot=selectedShot.value
 if(!shot||!Array.isArray(shot.performance))return
 shot.performance.splice(index,1)
 commit()
}
</script>

<template>
 <section class="storyboard-editor" aria-label="N24 分镜与表演编辑">
  <div v-if="doc" class="storyboard-toolbar">
   <div class="storyboard-tabs" role="tablist" aria-label="N24 编辑页签">
    <button id="storyboard-tab-shots" type="button" role="tab" :aria-selected="tab==='shots'" :tabindex="tab==='shots'?0:-1" aria-controls="storyboard-panel-shots" @click="setTab('shots')" @keydown="tabKeydown($event,'shots')">分镜</button>
    <button id="storyboard-tab-performance" type="button" role="tab" :aria-selected="tab==='performance'" :tabindex="tab==='performance'?0:-1" aria-controls="storyboard-panel-performance" @click="setTab('performance')" @keydown="tabKeydown($event,'performance')">表演</button>
   </div>
   <p class="storyboard-summary">{{shots.length}} 镜 · 总时长 {{seconds(total)}} 秒 · 两个页签编辑同一份制作稿</p>
  </div>
  <p v-if="notice" class="storyboard-notice" role="status">{{notice}}</p>
  <template v-if="doc">
   <div v-if="shots.length" class="shot-strip" role="group" aria-label="镜头列表">
    <button v-for="(shot,index) in shots" :key="index" type="button" :class="['shot-chip',{active:index===selectedIndex}]" :aria-pressed="index===selectedIndex" :aria-label="'选择镜头 '+shotLabel(shot,index)" @click="selectShot(index)">
     <b>{{shotLabel(shot,index)}}</b>
     <span>{{rangeLabel(timings[index])}}<template v-if="!timings[index].valid"> · 需修正时长</template></span>
    </button>
   </div>
   <div v-if="!shots.length" class="storyboard-empty">
    <p>还没有镜头。先添加第一镜，再填写动作、时长和对白引用。</p>
    <button class="btn primary" type="button" @click="addShot">添加第一镜</button>
   </div>
   <template v-else-if="selectedShot">
    <section v-if="tab==='shots'" id="storyboard-panel-shots" role="tabpanel" aria-labelledby="storyboard-tab-shots" class="storyboard-panel">
     <div class="shot-navigation">
      <button class="btn" type="button" @click="moveSelected(-1)" :disabled="selectedIndex<=0">上移</button>
      <button class="btn" type="button" @click="moveSelected(1)" :disabled="selectedIndex>=shots.length-1">下移</button>
      <button class="btn" type="button" @click="splitSelected">拆分镜头</button>
      <button class="btn" type="button" @click="addShot">添加镜头</button>
      <button class="btn danger-text" type="button" @click="removeSelected">移除本镜</button>
     </div>
     <div class="shot-joint">
      <p v-if="previousShot&&previousTiming">上一镜 {{shotLabel(previousShot,selectedIndex-1)}} 结束 {{seconds(previousTiming.endMs)}} 秒，接点：{{readText(previousShot,'transition')||'未填写'}}</p>
      <p>本镜累计 {{rangeLabel(selectedTiming)}}<template v-if="nextShot&&nextTiming">，下一镜 {{shotLabel(nextShot,selectedIndex+1)}} 从 {{seconds(nextTiming.startMs)}} 秒开始</template></p>
     </div>
     <div class="shot-form">
      <label>镜号<input :value="readText(selectedShot,'id')" maxlength="100" @input="setShotId(selectedShot,$event)"><small v-if="selectedIdInvalid">镜号须为 1–100 位汉字、字母、数字、下划线、点或短横线。</small><small v-else-if="selectedIdDuplicate">镜号与其它镜头重复；完成前须调整。</small></label>
      <label>时长（毫秒）<input :value="selectedShot.durationMs" type="number" min="1" :max="MAX_DURATION_MS" step="1" @input="setShotDuration(selectedShot,$event)"><small v-if="!selectedTiming?.valid" class="field-warning">时长须为 1–{{MAX_DURATION_MS}} 的整数毫秒；小数、非整数或超范围需修正。</small></label>
      <label class="full">动作<textarea :value="readText(selectedShot,'action')" rows="3" @input="setShotText(selectedShot,'action',$event)"></textarea></label>
      <label>景别<input :value="readText(selectedShot,'framing')" @input="setShotText(selectedShot,'framing',$event)"></label>
      <label>素材来源 / 参考片段<input :value="readText(selectedShot,'source')" @input="setShotText(selectedShot,'source',$event)"></label>
      <label class="full">接点<textarea :value="readText(selectedShot,'transition')" rows="2" @input="setShotText(selectedShot,'transition',$event)"></textarea><small>写清下一镜如何承接；拆镜时原接点会移到后一镜。</small></label>
      <label class="full">生成提示词（可选，完整保留）<textarea :value="readText(selectedShot,'prompt')" rows="3" @input="setShotText(selectedShot,'prompt',$event)"></textarea></label>
     </div>
     <section class="production-spec">
      <h4>镜头制作规格（可选）</h4>
      <p v-if="specError" class="field-warning" role="alert">{{specError}}</p>
      <template v-else>
       <label class="checkbox-field"><input type="checkbox" :checked="keyShot" @change="setKeyShot(selectedShot,$event)">关键镜<small>重要决定、动作结果、首次揭示或关键反应；完成时必须填写可看见的结束画面。</small></label>
       <div class="production-grid">
        <label v-for="key in shotSpecFields" :key="key">{{PRODUCTION_FIELD_LABELS[key]}}<textarea :value="readText(productionSpec??{},key)" rows="2" @input="setProductionText(selectedShot,key,$event)"></textarea><small>{{productionHints[key]}}</small></label>
       </div>
       <p v-if="endStateMissing" class="field-warning" role="status">关键镜还没有结束画面。<button class="text-link" type="button" @click="goToEndState">去「表演」页补充</button>草稿仍可保存，正式完成 N24 前须补齐。</p>
      </template>
     </section>
     <section class="dialogue-editor">
      <h4>对白引用</h4>
      <p class="small muted">行号按 N23 已完成的台词顺序编号，跳过集标题。完成时会核对行号、说话人和原文。</p>
      <p v-if="dialogueInvalid(selectedShot)" class="field-warning" role="alert">本镜 dialogue 不是有效数组，请先在「原文编辑」中修正。</p>
      <template v-else>
       <div v-for="(line,index) in shotDialogue(selectedShot)" :key="index" class="dialogue-row">
        <label>行号
         <select v-if="dialogueLines.length" :value="Number(line.line)" @change="setDialogueLine(line,$event)">
          <option v-for="hint in dialogueLines" :key="hint.line" :value="hint.line">{{hint.line}}</option>
          <option v-if="!dialogueLines.some(hint=>hint.line===Number(line.line))" :value="Number(line.line)">{{line.line}}（N23 无此行）</option>
         </select>
         <input v-else :value="line.line" type="number" min="1" step="1" @input="setDialogueLine(line,$event)">
        </label>
        <label>说话人<input :value="readText(line,'speaker')" maxlength="100" @input="setDialogueText(line,'speaker',$event)"></label>
        <label>台词<input :value="readText(line,'text')" @input="setDialogueText(line,'text',$event)"></label>
        <div class="row-actions"><button class="text-link danger-text" type="button" @click="removeDialogue(index)">移除引用</button></div>
        <p v-if="dialogueMismatch(line)" class="field-warning full" role="status">与 N23 当前台词不一致：{{hintFor(line)?.speaker}}：{{hintFor(line)?.text}}</p>
       </div>
       <p v-if="!shotDialogue(selectedShot).length" class="empty-copy">本镜无对白引用；静默镜和旧稿可以留空。</p>
       <button class="btn" type="button" @click="addDialogue">添加对白引用</button>
      </template>
     </section>
     <p class="storyboard-footnote small muted">资产需求、风格参考、预演记录等 N24 顶层字段仍在「原文编辑（JSON）」中维护；这里只改写镜头与表演字段，其他内容原样保留。</p>
    </section>
    <section v-else id="storyboard-panel-performance" role="tabpanel" aria-labelledby="storyboard-tab-performance" class="storyboard-panel">
     <div class="performance-intro">
      <h4>镜头 {{shotLabel(selectedShot,selectedIndex)}} · 人物表演</h4>
      <p>把情绪写成镜头里看得见的动作。例如「燕道士」「听到对方说完」「先看向来人停半拍，抱拳，低头后轻唤师父」。无对白时，也可以按视线、动作或声响写触发时机。</p>
     </div>
     <section class="production-states">
      <h4>画面起止</h4>
      <p v-if="specError" class="field-warning" role="alert">{{specError}}</p>
      <template v-else>
       <div class="state-grid">
        <label>起始画面<textarea id="storyboard-start-state" :value="readText(productionSpec??{},'startState')" rows="2" @input="setProductionText(selectedShot,'startState',$event)"></textarea><small>本镜开始时观众先看见的画面。</small></label>
        <label>结束画面<textarea id="storyboard-end-state" :value="readText(productionSpec??{},'endState')" rows="2" @input="setProductionText(selectedShot,'endState',$event)"></textarea><small>关键镜须写清选片时可看见的最终状态。</small></label>
       </div>
       <p v-if="endStateMissing" class="field-warning" role="status">当前是关键镜，结束画面仍为空；草稿可以保存，正式完成 N24 前须补齐。</p>
      </template>
     </section>
     <p v-if="performanceInvalid(selectedShot)" class="field-warning" role="alert">本镜 performance 不是有效数组，请先在「原文编辑」中修正。</p>
     <template v-else>
      <div v-for="(entry,index) in shotPerformance(selectedShot)" :key="index" class="performance-row">
       <span class="performance-index">{{index+1}}</span>
       <label>人物<input :value="readText(entry,'actor')" @input="setPerformanceText(entry,'actor',$event)"></label>
       <label>触发时机<input :value="readText(entry,'cue')" @input="setPerformanceText(entry,'cue',$event)"></label>
       <label>可见动作<textarea :value="readText(entry,'action')" rows="2" @input="setPerformanceText(entry,'action',$event)"></textarea></label>
       <div class="row-actions">
        <button class="text-link" type="button" :disabled="index===0" @click="movePerformance(index,-1)">上移</button>
        <button class="text-link" type="button" :disabled="index===shotPerformance(selectedShot).length-1" @click="movePerformance(index,1)">下移</button>
        <button class="text-link danger-text" type="button" @click="removePerformance(index)">移除</button>
       </div>
      </div>
      <p v-if="!shotPerformance(selectedShot).length" class="empty-copy">本镜未填写表演条目；旧稿留空合法，不强制每镜都添加。</p>
      <button class="btn" type="button" @click="addPerformance">添加表演条目</button>
      <p class="storyboard-footnote small muted">条目按当前顺序写入分镜提示词。草稿可以保留未填完整的条目，但完成 N24 前三项都须为非空字符串。</p>
     </template>
    </section>
   </template>
  </template>
  <section v-else class="storyboard-placeholder">
   <h3>N24 分镜与表演</h3>
   <p role="alert">{{parseError}}</p>
   <div class="storyboard-placeholder-actions">
    <button class="btn" type="button" @click="emit('request-template')">插入字段模板</button>
    <button v-if="empty" class="btn primary" type="button" @click="startBlank">从空白开始</button>
   </div>
   <p v-if="!empty" class="small muted">原文不会被自动替换。请展开下方「原文编辑（JSON）」继续修改，或先用「插入字段模板」「导入文本」并确认替换。</p>
  </section>
 </section>
</template>

<style scoped>
.storyboard-editor{--ink:#18213D;--muted:#596781;--line:#DFE5F0;--accent:#5146E5;--soft:#EEEDFF;--green:#08775D;min-width:0;margin:0 0 12px;padding:16px;border:1px solid var(--line);border-radius:14px;background:#fff;color:var(--ink);font-size:14px}

.storyboard-editor .btn{display:inline-flex;align-items:center;justify-content:center;gap:6px;min-height:38px;padding:0 12px;border:1px solid #D9DEEB;border-radius:10px;background:#fff;color:#2B3350;font-size:12.5px;font-weight:600;line-height:1.2;text-align:center;white-space:normal;cursor:pointer;transition:background .15s,border-color .15s}
.storyboard-editor .btn:hover:not(:disabled){border-color:#C3CBE0;background:#F5F7FC}
.storyboard-editor .btn:focus-visible{outline:2px solid var(--accent);outline-offset:2px}
.storyboard-editor .btn.primary{border-color:var(--accent);background:var(--accent);color:#fff;box-shadow:0 4px 12px rgba(81,70,229,.2)}
.storyboard-editor .btn.primary:hover:not(:disabled){border-color:#4338D1;background:#4338D1}
.storyboard-editor .btn.danger-text{color:#A23D34;border-color:#EBD4CE}
.storyboard-editor .btn.danger-text:hover:not(:disabled){background:#FFF7F5;border-color:#DDB2A6}
.storyboard-editor .text-link{display:inline-flex;align-items:center;gap:4px;min-height:32px;padding:4px 6px;border:0;border-radius:7px;background:transparent;color:#4F46B8;font-size:12px;font-weight:600;line-height:1.3;white-space:nowrap;cursor:pointer}
.storyboard-editor .text-link:hover:not(:disabled){background:#F1F0FE;color:#3F36C4}
.storyboard-editor .text-link:focus-visible{outline:2px solid var(--accent);outline-offset:1px}
.storyboard-editor .text-link:disabled{opacity:.42;cursor:not-allowed}
.storyboard-editor .text-link.danger-text{color:#A23D34}
.storyboard-editor .text-link.danger-text:hover:not(:disabled){background:#FFF2EF;color:#8E2F25}

.storyboard-toolbar{display:flex;align-items:center;justify-content:space-between;gap:8px 12px;flex-wrap:wrap;margin-bottom:12px}
.storyboard-tabs{display:inline-flex;align-items:center;gap:2px;padding:3px;border-radius:11px;background:#EEF1F7}
.storyboard-tabs button{min-height:36px;padding:0 18px;border:0;border-radius:8px;background:transparent;color:#596781;font-size:13px;font-weight:600;cursor:pointer;transition:background .15s,color .15s,box-shadow .15s}
.storyboard-tabs button:hover{color:var(--ink)}
.storyboard-tabs button[aria-selected="true"]{background:#fff;color:var(--accent);box-shadow:0 1px 3px rgba(24,33,61,.14)}
.storyboard-tabs button:focus-visible{outline:2px solid var(--accent);outline-offset:1px}
.storyboard-summary{margin:0;font-size:12px;line-height:1.5;color:var(--muted);font-variant-numeric:tabular-nums}
.storyboard-notice{margin:0 0 10px;padding:9px 12px;border:1px solid #DDE2F2;border-radius:10px;background:#F5F7FD;color:#35406A;font-size:12.5px;line-height:1.6}

.shot-strip{display:flex;gap:8px;overflow-x:auto;padding:2px 2px 10px;scrollbar-width:thin}
.shot-chip{display:grid;flex:0 0 auto;gap:3px;min-width:124px;max-width:220px;padding:9px 11px;border:1px solid #DFE5F0;border-radius:11px;background:#fff;color:#3F4B63;text-align:left;cursor:pointer;transition:border-color .15s,background .15s,box-shadow .15s}
.shot-chip:hover{border-color:#BDB7F2;background:#FAF9FF}
.shot-chip:focus-visible{outline:2px solid var(--accent);outline-offset:2px}
.shot-chip b{font-size:13px;font-weight:650;line-height:1.4;overflow-wrap:anywhere}
.shot-chip span{font-size:12px;line-height:1.45;color:#6B7890;overflow-wrap:anywhere}
.shot-chip.active{border-color:#A9A2F2;background:var(--soft);box-shadow:inset 0 0 0 1px var(--accent);color:#352CA8}
.shot-chip.active span{color:#4F46B8}

.storyboard-empty{display:grid;justify-items:center;gap:10px;padding:26px 8px;color:#596781;text-align:center}
.storyboard-empty p{margin:0;max-width:46ch;font-size:13px;line-height:1.65;color:var(--muted)}
.storyboard-panel{min-width:0;padding-top:2px}
.shot-navigation{display:flex;flex-wrap:wrap;gap:7px;margin-bottom:12px}
.shot-navigation .btn{min-height:36px;padding:0 12px}
.shot-navigation .danger-text{margin-left:auto}
.shot-joint{margin-bottom:12px;padding:9px 12px;border:1px solid #E8ECF4;border-radius:10px;background:#F8F9FC;color:#4A5670;font-size:12.5px;line-height:1.6;overflow-wrap:anywhere}
.shot-joint p{margin:0}
.shot-joint p+p{margin-top:2px}

.shot-form{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:12px 14px}
.shot-form label,.performance-row label,.dialogue-row label,.production-grid label,.state-grid label{display:grid;gap:6px;min-width:0;font-size:12.5px;font-weight:600;line-height:1.45;color:#3F4B63}
.shot-form label.full,.full{grid-column:1/-1}
.shot-form input,.shot-form textarea,.shot-form select,.performance-row input,.performance-row textarea,.dialogue-row input,.dialogue-row select,.production-grid textarea,.state-grid textarea{width:100%;min-width:0;min-height:40px;padding:8px 10px;border:1px solid #D9DEEB;border-radius:9px;background:#fff;color:var(--ink);font-size:13.5px;font-weight:400;line-height:1.55;transition:border-color .15s,box-shadow .15s}
.shot-form textarea,.performance-row textarea,.production-grid textarea,.state-grid textarea{min-height:64px;line-height:1.6;resize:vertical}
.shot-form input:focus,.shot-form textarea:focus,.shot-form select:focus,.performance-row input:focus,.performance-row textarea:focus,.dialogue-row input:focus,.dialogue-row select:focus,.production-grid textarea:focus,.state-grid textarea:focus{outline:none;border-color:var(--accent);box-shadow:0 0 0 3px rgba(81,70,229,.12)}
.shot-form small,.performance-row small,.dialogue-row small,.production-grid small,.state-grid small,.storyboard-footnote{font-size:12px;font-weight:400;line-height:1.55;color:#6B7890}
.storyboard-footnote{margin:10px 0 0}
.field-warning{margin:0;font-size:12px!important;line-height:1.55!important;color:#A23D34!important}
p.field-warning{padding:8px 10px;border-radius:9px;background:#FFF6F4;border:1px solid #F0D2CC}
.field-warning .text-link{min-height:28px;margin:0 4px;padding:2px 6px;color:#8E2F25;text-decoration:underline}

.production-spec,.production-states{margin-top:16px;padding-top:14px;border-top:1px solid #E7EBF3}
.production-spec h4,.production-states h4,.dialogue-editor h4,.performance-intro h4{margin:0 0 9px;font-size:13px;font-weight:650;line-height:1.4;color:var(--ink)}
.checkbox-field{display:flex!important;align-items:center;gap:8px;margin:0 0 10px;font-size:12.5px;font-weight:600;color:#3F4B63;cursor:pointer}
.checkbox-field input{flex:none;width:16px;height:16px;min-height:16px;margin:0;padding:0;accent-color:var(--accent)}
.checkbox-field small{font-size:12px;font-weight:400;line-height:1.5;color:#6B7890}
.production-grid,.state-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:12px 14px}
.production-grid small,.state-grid small{display:block}

.dialogue-editor{margin-top:16px;padding-top:14px;border-top:1px solid #E7EBF3}
.dialogue-editor>p{margin:0 0 8px;font-size:12px;line-height:1.6;color:var(--muted)}
.dialogue-row{display:grid;grid-template-columns:92px 140px minmax(120px,1fr) auto;gap:9px;align-items:end;min-width:0;padding:10px 0;border-bottom:1px dashed #E1E7F1}
.dialogue-row .row-actions{display:flex;align-items:flex-end;gap:6px;padding-bottom:5px}
.dialogue-row .field-warning{grid-column:1/-1}
.performance-row{display:grid;grid-template-columns:24px 150px 170px minmax(160px,1fr);gap:10px;align-items:start;min-width:0;padding:10px 0;border-bottom:1px dashed #E1E7F1}
.performance-index{display:flex;align-items:center;justify-content:center;width:22px;height:22px;margin-top:25px;border-radius:8px;background:var(--soft);color:var(--accent);font-size:12px;font-weight:650;font-variant-numeric:tabular-nums}
.performance-row .row-actions{grid-column:2/-1;display:flex;align-items:center;gap:8px;flex-wrap:wrap;padding-bottom:2px}
.empty-copy{margin:0;padding:10px 0;font-size:12.5px;line-height:1.6;color:var(--muted)}
.performance-intro{margin-bottom:12px}
.performance-intro p{margin:0;font-size:12.5px;line-height:1.65;color:#4A5670}

.storyboard-placeholder{padding:6px 2px}
.storyboard-placeholder h3{margin:0 0 6px;font-size:15px;font-weight:650;line-height:1.4;color:var(--ink)}
.storyboard-placeholder p{margin:0;font-size:13px;line-height:1.65;color:#8A4A3A;overflow-wrap:anywhere}
.storyboard-placeholder .small{margin-top:8px;font-size:12px;color:var(--muted)}
.storyboard-placeholder-actions{display:flex;flex-wrap:wrap;align-items:center;gap:8px;margin-top:10px}
.storyboard-placeholder-actions .btn{min-height:40px;padding:0 14px;font-size:13px}

@media(max-width:760px){
  .storyboard-editor{padding:12px}
  .storyboard-toolbar{align-items:stretch;gap:8px}
  .storyboard-tabs{display:flex;width:100%}
  .storyboard-tabs button{flex:1;min-height:40px;padding:0 12px}
  .storyboard-summary{font-size:12px}
  .shot-form,.production-grid,.state-grid{grid-template-columns:minmax(0,1fr)}
  .shot-form input,.shot-form textarea,.shot-form select,.performance-row input,.performance-row textarea,.dialogue-row input,.dialogue-row select,.production-grid textarea,.state-grid textarea{min-height:44px;font-size:16px}
  .shot-form textarea,.performance-row textarea,.production-grid textarea,.state-grid textarea{min-height:84px}
  .shot-navigation .btn{flex:1 1 auto;min-height:42px;padding:0 10px;font-size:13px}
  .shot-navigation .danger-text{flex-basis:100%;margin-left:0}
  .checkbox-field{align-items:flex-start;min-height:36px}
  .checkbox-field input{margin-top:2px}
  .dialogue-row{grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:9px 10px}
  .dialogue-row label:nth-child(3){grid-column:1/-1}
  .dialogue-row .row-actions{grid-column:1/-1;justify-content:flex-end;padding-bottom:0}
  .performance-row{grid-template-columns:22px minmax(0,1fr);gap:9px 10px}
  .performance-row label:nth-child(2),.performance-row label:nth-child(3),.performance-row label:nth-child(4){grid-column:2}
  .performance-row .row-actions{grid-column:2}
  .performance-index{margin-top:25px}
  .storyboard-editor .text-link{min-height:36px;font-size:12.5px}
  .storyboard-placeholder-actions .btn{flex:1 1 auto;min-height:44px}
}
@media(prefers-reduced-motion:reduce){
  .shot-chip,.storyboard-tabs button,.storyboard-editor .btn{transition:none}
}
</style>
