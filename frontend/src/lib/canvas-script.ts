/** 创作画布中剧本（N22）、台词（N23）与分镜（N24）卡片的纯数据操作，沿用 storyboard.ts 的解析和校验。 */
import {
 dialogueInvalid,
 insertShot,
 isValidDuration,
 isValidShotId,
 keyShotEndStateMissing,
 moveShot,
 parseSpokenLines,
 performanceInvalid,
 productionSpecError,
 readDuration,
 readText,
 shotDialogue,
 type SpokenLine,
 type StoryboardDialogue,
 type StoryboardDocument,
 type StoryboardShot,
} from './storyboard.ts'

const isRecord=(value:unknown):value is Record<string,unknown>=>!!value&&typeof value==='object'&&!Array.isArray(value)
const own=(record:object,key:string)=>Object.prototype.hasOwnProperty.call(record,key)
const hasLineBreak=(value:string)=>/[\r\n]/.test(value)
const hasColon=(value:string)=>/[：:]/.test(value)

export function serializeJsonDocument(document:unknown):string{
 return JSON.stringify(document,null,2)
}

/** 毫秒转秒文本：统一在此除以 1000，最多保留三位小数并去掉尾零；入参必须是毫秒。 */
export function formatMsToSeconds(ms:number):string{
 const value=ms/1000
 return Number.isInteger(value)?String(value):value.toFixed(3).replace(/0+$/,'').replace(/\.$/,'')
}

/** 与画布卡片一致：优先使用非空草稿，草稿为空时回退到正式产物；只读，不触发任何写入。 */
export function nodeEditingText(node:{draft?:unknown;output?:unknown}|null|undefined):string{
 const draft=typeof node?.draft==='string'?node.draft:''
 const output=typeof node?.output==='string'?node.output:''
 return draft.trim()?draft:output
}

/** 数据库中的草稿与本地基线不同，说明其它位置已更新；覆盖前必须由用户确认。 */
export function externalDraftConflict(baseDraft:string,serverDraft:string):boolean{
 return serverDraft!==baseDraft
}

export interface DraftSaveImpact {
 changesCompleted:boolean
 toast:string
 detail:string
}

/** 保存草稿对已完成节点的影响说明；不修改正式产物，也不自动完成或拍板。 */
export function draftSaveImpact(status:string|undefined,output:string|undefined,content:string):DraftSaveImpact{
 const changesCompleted=status==='COMPLETED'&&typeof output==='string'&&output!==content
 if(changesCompleted)return {
  changesCompleted:true,
  toast:'草稿已保存；本节点及下游转为需复查',
  detail:'草稿已保存。内容与已完成产物不同，本节点及关联下游（含 G03 制作方案目标）转为需复查；正式产物保留上一版，重新确认完成前不会改写，也不会自动完成或拍板。',
 }
 if(status==='NEEDS_REVALIDATION')return {
  changesCompleted:false,
  toast:'草稿已保存',
  detail:'草稿已保存。本节点仍为需复查，正式产物保留上一版，请核对后回原工作台重新确认完成。',
 }
 if(status==='COMPLETED')return {
  changesCompleted:false,
  toast:'草稿已保存',
  detail:'草稿已保存，内容与当前正式产物一致；未触发复查，也不会自动拍板。',
 }
 return {
  changesCompleted:false,
  toast:'草稿已保存',
  detail:'草稿已保存，仅更新草稿，不会自动完成节点或拍板。',
 }
}

/* ---------- 镜头直接创建画面需求 ---------- */

export interface CanvasNeedDraft {
 motionIntent:'ACTION'
 productionNodeId:'N27'|'N29'
 shotId:string
 title:string
 description:string
}

/** 以当前镜头生成画面需求表单；只创建需求，不创建批次、不调用生成。 */
export function needDraftFromShot(shot:StoryboardShot,productionNodeId:'N27'|'N29'='N27'):CanvasNeedDraft{
 const shotId=readText(shot,'id').trim()
 const lines:string[]=[]
 const add=(label:string,value:unknown)=>{const text=typeof value==='string'?value.trim():'';if(text)lines.push(`${label}：${text}`)}
 add('动作',shot.action)
 add('景别',shot.framing)
 add('接点',shot.transition)
 add('提示词',shot.prompt)
 const description=(lines.join('\n')||`为镜头 ${shotId||'未编号'} 准备动态画面。`).slice(0,10000)
 return {
  motionIntent:'ACTION',
  productionNodeId,
  shotId,
  title:`镜头 ${shotId||'未编号'} 画面需求`.slice(0,120),
  description,
 }
}

/* ---------- N22 完整脚本 ---------- */

export interface ScriptSegmentDialogue {
 speaker:string
 text:string
 [key:string]:unknown
}
export interface ScriptSegment {
 id?:string
 action?:string
 transition?:string
 dialogue?:unknown
 [key:string]:unknown
}
export interface ScriptDocument {
 segments:ScriptSegment[]
 [key:string]:unknown
}
export type ScriptDraft=
 | {mode:'empty'}
 | {mode:'plain'}
 | {mode:'structured';document:ScriptDocument}
 | {mode:'invalid';error:string}

const JSON_START=/^(?:\{|\[\s*[{["\[])/

/** 只读识别草稿：纯文本保持纯文本，结构坏掉的 JSON 只报错，绝不自动改写原文。 */
export function parseScriptDraft(raw:string):ScriptDraft{
 const trimmed=raw.trim()
 if(!trimmed)return {mode:'empty'}
 let parsed:unknown
 try{parsed=JSON.parse(trimmed)}
 catch{
  if(JSON_START.test(trimmed))return {mode:'invalid',error:'当前原文以 JSON 结构开头但无法解析。可在「原文修正」中修复；系统不会自动替换或覆盖原文。'}
  return {mode:'plain'}
 }
 if(!isRecord(parsed))return {mode:'invalid',error:'N22 分段稿须为 JSON 对象（包含 segments 数组）。请在「原文修正」中处理。'}
 if(!Array.isArray(parsed.segments))return {mode:'invalid',error:'当前 JSON 缺少 segments 数组，暂时无法分段编辑。可在「原文修正」中修复，或清空后新建分段稿。'}
 const invalidIndex=parsed.segments.findIndex(item=>!isRecord(item))
 if(invalidIndex>=0)return {mode:'invalid',error:`segments 第 ${invalidIndex+1} 项须为对象。请在「原文修正」中处理。`}
 return {mode:'structured',document:parsed as ScriptDocument}
}

export function newScriptDocument():ScriptDocument{
 return {
  segments:[{id:'SEG01',action:'',transition:'',dialogue:[{speaker:'',text:''}]}],
  claims:[],
  sourceRefs:[''],
  estimatedDurationMs:0,
 }
}

export function nextScriptSegmentId(segments:readonly ScriptSegment[]):string{
 const used=new Set(segments.map(segment=>readText(segment,'id').trim()).filter(Boolean))
 let number=1
 while(number<100000){
  const candidate=`SEG${String(number).padStart(2,'0')}`
  if(!used.has(candidate))return candidate
  number++
 }
 let fallback=used.size+1
 while(used.has(`SEG${fallback}`))fallback++
 return `SEG${fallback}`
}

export function segmentDialogueInvalid(segment:ScriptSegment):boolean{
 if(!own(segment,'dialogue'))return false
 return !Array.isArray(segment.dialogue)||segment.dialogue.some(entry=>!isRecord(entry))
}

export function segmentDialogue(segment:ScriptSegment):ScriptSegmentDialogue[]{
 if(segmentDialogueInvalid(segment)||!Array.isArray(segment.dialogue))return []
 return segment.dialogue as ScriptSegmentDialogue[]
}

/** 深拷贝单个段落后再修改，保留段落内的未知字段与关联编号。 */
export function updateScriptSegment(doc:ScriptDocument,index:number,update:(segment:ScriptSegment)=>void):ScriptDocument{
 const current=doc.segments[index]
 if(!current)return doc
 const copy=JSON.parse(JSON.stringify(current)) as ScriptSegment
 update(copy)
 const segments=doc.segments.slice()
 segments[index]=copy
 return {...doc,segments}
}

/** 只合并补丁到顶层，其余顶层字段原样保留。 */
export function updateScriptRoot(doc:ScriptDocument,patch:Record<string,unknown>):ScriptDocument{
 return {...doc,...patch}
}

export function addScriptSegment(doc:ScriptDocument):ScriptDocument{
 const segment:ScriptSegment={id:nextScriptSegmentId(doc.segments),action:'',transition:'',dialogue:[]}
 return {...doc,segments:[...doc.segments,segment]}
}

export function removeScriptSegment(doc:ScriptDocument,index:number):ScriptDocument{
 if(index<0||index>=doc.segments.length)return doc
 return {...doc,segments:doc.segments.filter((_,position)=>position!==index)}
}

export function moveScriptSegment(doc:ScriptDocument,index:number,delta:number):ScriptDocument{
 const target=index+delta
 if(delta===0||index<0||index>=doc.segments.length||target<0||target>=doc.segments.length)return doc
 const segments=doc.segments.slice()
 const [segment]=segments.splice(index,1)
 segments.splice(target,0,segment)
 return {...doc,segments}
}

export function addSegmentDialogueLine(doc:ScriptDocument,segmentIndex:number):ScriptDocument{
 const segment=doc.segments[segmentIndex]
 if(!segment||segmentDialogueInvalid(segment))return doc
 return updateScriptSegment(doc,segmentIndex,current=>{
  const rows=Array.isArray(current.dialogue)?current.dialogue as Record<string,unknown>[]:[]
  rows.push({speaker:'',text:''})
  current.dialogue=rows
 })
}

export function removeSegmentDialogueLine(doc:ScriptDocument,segmentIndex:number,lineIndex:number):ScriptDocument{
 const segment=doc.segments[segmentIndex]
 if(!segment||segmentDialogueInvalid(segment)||!Array.isArray(segment.dialogue)||lineIndex<0||lineIndex>=segment.dialogue.length)return doc
 return updateScriptSegment(doc,segmentIndex,current=>{
  ;(current.dialogue as unknown[]).splice(lineIndex,1)
 })
}

/** 完成 N22 前的本地检查提示，不影响草稿保存。 */
export function scriptDocumentIssues(doc:ScriptDocument):string[]{
 const issues:string[]=[]
 const ids=new Set<string>()
 let dialogueCount=0
 doc.segments.forEach((segment,index)=>{
  const label=`第 ${index+1} 段`
  const id=readText(segment,'id').trim()
  if(!id)issues.push(`${label}缺少编号`)
  else if(ids.has(id))issues.push(`${label}编号重复：${id}`)
  else ids.add(id)
  if(!readText(segment,'action').trim())issues.push(`${label}缺少动作`)
  if(!readText(segment,'transition').trim())issues.push(`${label}缺少转场`)
  if(segmentDialogueInvalid(segment)){
   issues.push(`${label}的 dialogue 须为对象数组，请到完整编辑器修正`)
   return
  }
  segmentDialogue(segment).forEach((entry,lineIndex)=>{
   dialogueCount++
   const speaker=readText(entry,'speaker').trim(),text=readText(entry,'text').trim()
   if(!speaker)issues.push(`${label}第 ${lineIndex+1} 句缺少说话人`)
   else if(speaker.length>100||hasColon(speaker)||hasLineBreak(speaker))issues.push(`${label}第 ${lineIndex+1} 句说话人无效`)
   if(!text)issues.push(`${label}第 ${lineIndex+1} 句缺少台词正文`)
   else if(hasLineBreak(text))issues.push(`${label}第 ${lineIndex+1} 句台词须单列`)
  })
 })
 if(dialogueCount===0&&!readText(doc,'noDialogueReason').trim())issues.push('全片无对白时须填写无对白原因')
 if(!Array.isArray(doc.claims))issues.push('claims 须为数组（可为空数组）')
 const refs=doc.sourceRefs
 if(!Array.isArray(refs)||!refs.length||refs.some(item=>typeof item!=='string'||!item.trim()))issues.push('sourceRefs 须填写出处或原创说明')
 if(!isValidDuration(readDuration(doc.estimatedDurationMs)))issues.push('预计时长 estimatedDurationMs 须为正整数毫秒')
 return issues
}

/* ---------- N23 口语化与试读 ---------- */

export interface SpokenDocument {
 spokenScript:string
 [key:string]:unknown
}
export interface SpokenToken {
 kind:'blank'|'heading'|'dialogue'|'invalid'
 raw:string
 speaker?:string
 text?:string
}
export type SpokenDraft=
 | {mode:'empty'}
 | {mode:'plain'}
 | {mode:'structured';document:SpokenDocument;tokens:SpokenToken[]}
 | {mode:'invalid';error:string}

const SPOKEN_EPISODE_HEADING=/^第\s*[0-9一二三四五六七八九十百零]+\s*集(?:[：:、 .\-].*)?$/
const SPOKEN_LINE=/^([^：:]{1,100})[：:]\s*(.+)$/
// 友好编辑新增的未填完台词行（如「：」或「旁白：」）仍按台词行显示，完成前由校验提示补齐。
const SPOKEN_DRAFT_LINE=/^([^：:]{0,100})[：:]\s*(.*)$/

export function spokenTokens(script:string):SpokenToken[]{
 if(!script)return []
 return script.split(/\r?\n/).map(raw=>{
  const value=raw.trim()
  if(!value)return {kind:'blank',raw}
  if(SPOKEN_EPISODE_HEADING.test(value))return {kind:'heading',raw}
  const match=SPOKEN_LINE.exec(value)??SPOKEN_DRAFT_LINE.exec(value)
  if(!match)return {kind:'invalid',raw}
  return {kind:'dialogue',raw,speaker:match[1].trim(),text:(match[2]??'').trim()}
 })
}

/** 只读识别 N23 草稿：逐行台词可纯文本编辑，结构化稿保留 spokenScript 以外的字段。 */
export function parseSpokenDraft(raw:string):SpokenDraft{
 const trimmed=raw.trim()
 if(!trimmed)return {mode:'empty'}
 let parsed:unknown
 try{parsed=JSON.parse(trimmed)}
 catch{
  if(JSON_START.test(trimmed))return {mode:'invalid',error:'当前原文以 JSON 结构开头但无法解析。可在「原文修正」中修复；系统不会自动替换原文。'}
  return {mode:'plain'}
 }
 if(!isRecord(parsed))return {mode:'invalid',error:'N23 结构化稿须为 JSON 对象（包含 spokenScript）。请在「原文修正」中处理。'}
 if(typeof parsed.spokenScript!=='string')return {mode:'invalid',error:'当前 JSON 缺少 spokenScript 文本，暂时无法按台词编辑。可在「原文修正」中处理。'}
 const document=parsed as SpokenDocument
 return {mode:'structured',document,tokens:spokenTokens(document.spokenScript)}
}

export function spokenScriptFromTokens(tokens:readonly SpokenToken[]):string{
 return tokens.map(token=>token.kind==='dialogue'?`${token.speaker??''}：${token.text??''}`:token.raw).join('\n')
}

export function updateSpokenToken(tokens:readonly SpokenToken[],index:number,patch:Partial<Pick<SpokenToken,'speaker'|'text'>>):SpokenToken[]{
 const next=tokens.slice()
 const token=tokens[index]
 if(!token||token.kind!=='dialogue')return next
 next[index]={
  ...token,
  ...(patch.speaker!==undefined?{speaker:patch.speaker}:{}),
  ...(patch.text!==undefined?{text:patch.text}:{}),
 }
 return next
}

export function addSpokenToken(tokens:readonly SpokenToken[]):SpokenToken[]{
 return [...tokens,{kind:'dialogue',raw:'',speaker:'',text:''}]
}

export function removeSpokenToken(tokens:readonly SpokenToken[],index:number):SpokenToken[]{
 if(index<0||index>=tokens.length)return tokens.slice()
 return tokens.filter((_,position)=>position!==index)
}

/** 用编辑后的台词行更新 spokenScript，文档其它字段原样保留。 */
export function withSpokenScript(document:SpokenDocument,tokens:readonly SpokenToken[]):SpokenDocument{
 return {...document,spokenScript:spokenScriptFromTokens(tokens)}
}

/** 完成 N23 前的本地检查提示；结构化稿同时提示合同字段，均不阻止保存草稿。 */
export function spokenIssues(tokens:readonly SpokenToken[],document?:SpokenDocument|null):string[]{
 const issues:string[]=[]
 let dialogueCount=0
 tokens.forEach((token,index)=>{
  if(token.kind==='invalid'){issues.push(`第 ${index+1} 行须填写「说话人：台词正文」`);return}
  if(token.kind!=='dialogue')return
  dialogueCount++
  const speaker=(token.speaker??'').trim(),text=token.text??''
  if(!speaker)issues.push(`第 ${index+1} 行缺少说话人`)
  else if(speaker.length>100||hasColon(speaker))issues.push(`第 ${index+1} 行说话人无效`)
  if(!text.trim())issues.push(`第 ${index+1} 行缺少台词正文`)
  else if(hasLineBreak(text))issues.push(`第 ${index+1} 行每句台词须单列`)
 })
 if(dialogueCount===0){
  if(document){
   if(readText(document,'spokenScript').trim())issues.push('spokenScript 只有标题，缺少台词正文')
   else if(!readText(document,'noDialogueReason').trim())issues.push('全片无对白时须填写 noDialogueReason')
  }else if(tokens.some(token=>token.kind==='heading'))issues.push('只有集标题，缺少台词正文')
 }
 if(document){
  const estimate=readDuration(document.timingEstimate)
  if(!(Number.isSafeInteger(estimate)&&estimate>0))issues.push('试读预计秒数 timingEstimate 须为正整数')
  if(!Array.isArray(document.pronunciationGuide))issues.push('pronunciationGuide 须为数组')
  if(!Array.isArray(document.previewRefs))issues.push('previewRefs 须为数组')
 }
 return issues
}

/** 读取 N23 当前台词作为 N24 对白行号提示；兼容结构化稿与纯文本稿。 */
export function spokenHintsFromText(text:string|null|undefined):SpokenLine[]{
 if(!text)return []
 try{
  const parsed:unknown=JSON.parse(text)
  if(isRecord(parsed)&&typeof parsed.spokenScript==='string')return parseSpokenLines(parsed.spokenScript)
 }catch{
  // 纯文本稿直接按行解析。
 }
 return parseSpokenLines(text)
}

/* ---------- N24 分镜 ---------- */

export function newStoryboardDocument():StoryboardDocument{
 return {shots:[],assetNeeds:[],styleGuideRef:'',animaticRef:'',hardShotTest:''} as StoryboardDocument
}

export interface StoryboardChange {
 document:StoryboardDocument
 index:number
 id?:string
}

/** 在列表末尾新增镜头，沿用 storyboard.ts 的唯一镜号和默认字段，保留顶层未知字段。 */
export function addStoryboardShot(doc:StoryboardDocument):StoryboardChange{
 const shots=Array.isArray(doc.shots)?doc.shots:[]
 const last=shots.at(-1)
 const preferred=last?readText(last,'id')||'S01':'S01'
 const change=insertShot(shots,shots.length-1,preferred)
 const next=change.shots[change.index]
 const document:StoryboardDocument={...doc,shots:change.shots}
 return {document,index:change.index,id:readText(next,'id')}
}

export function moveStoryboardShot(doc:StoryboardDocument,index:number,delta:number):StoryboardChange|undefined{
 if(!Array.isArray(doc.shots))return undefined
 const change=moveShot(doc.shots,index,delta)
 if(!change)return undefined
 return {document:{...doc,shots:change.shots},index:change.index}
}

/** 深拷贝指定镜头再修改，保留镜头内的未知字段、表演、制作规格和关联编号。 */
export function updateStoryboardShot(doc:StoryboardDocument,index:number,update:(shot:StoryboardShot)=>void):StoryboardDocument{
 const current=Array.isArray(doc.shots)?doc.shots[index]:undefined
 if(!current)return doc
 const copy=JSON.parse(JSON.stringify(current)) as StoryboardShot
 update(copy)
 const shots=doc.shots.slice()
 shots[index]=copy
 return {...doc,shots}
}

/** 手动指定本镜照片：只写 previewAssetId，其余字段（含未知字段与关联编号）原样保留；不修改原文档。 */
export function setShotPreviewAsset(doc:StoryboardDocument,shotIndex:number,assetId:string):StoryboardDocument{
 const shot=Array.isArray(doc.shots)?doc.shots[shotIndex]:undefined
 const value=typeof assetId==='string'?assetId.trim():''
 if(!shot||!value)return doc
 if(shot.previewAssetId===value)return doc
 return updateStoryboardShot(doc,shotIndex,current=>{current.previewAssetId=value})
}

/** 移除手动指定照片：仅删除 previewAssetId 键，让预览回到自动排序结果。 */
export function clearShotPreviewAsset(doc:StoryboardDocument,shotIndex:number):StoryboardDocument{
 const shot=Array.isArray(doc.shots)?doc.shots[shotIndex]:undefined
 if(!shot||!own(shot,'previewAssetId'))return doc
 return updateStoryboardShot(doc,shotIndex,current=>{delete current.previewAssetId})
}

export function hasShotPreviewAsset(shot:StoryboardShot|undefined|null):boolean{
 return !!shot&&own(shot,'previewAssetId')
}

/** 读取合法的手动照片 ID；非字符串或空白返回空串，不猜测其它字段。 */
export function shotPreviewAssetId(shot:StoryboardShot|undefined|null):string{
 if(!shot)return ''
 const value=shot.previewAssetId
 return typeof value==='string'?value.trim():''
}

/** 预览来源的可读标签，与 B 的 ShotPreview.origin 取值一致。 */
export function shotPreviewOriginLabel(origin:string):string{
 switch(origin){
  case 'manual':return '手动参考'
  case 'adopted':return '已采用'
  case 'kept':return '已保留'
  case 'candidate':return '候选'
  case 'reference':return '图片参考'
  case 'animatic':return '预演帧'
  default:return '画面预览'
 }
}

/** 预演帧时点的可读秒数：由 B 给出的整数毫秒换算，界面不显示原始毫秒或内部字段名。 */
export function shotPreviewTimeLabel(frameMs:number|null|undefined):string{
 if(typeof frameMs!=='number'||!Number.isFinite(frameMs))return ''
 return `${formatMsToSeconds(Math.max(0,Math.floor(frameMs)))} 秒`
}

/** 视频封面地址：只追加媒体片段时间锚点；不改变原件路径。 */
export function videoCoverSrc(src:string):string{
 return src.includes('#')?src:`${src}#t=0.05`
}

export interface ShotDialogueChange {
 document:StoryboardDocument
 index:number
 changed:boolean
}

/** 添加对白引用：优先选 N23 尚未引用的台词行，保留 entry 里的未知字段；dialogue 非法时不覆盖。 */
export function addShotDialogueLine(doc:StoryboardDocument,shotIndex:number,hints:readonly SpokenLine[]):ShotDialogueChange{
 const shot=Array.isArray(doc.shots)?doc.shots[shotIndex]:undefined
 if(!shot||dialogueInvalid(shot))return {document:doc,index:-1,changed:false}
 const existing=shotDialogue(shot)
 const used=new Set(existing.map(entry=>Number(entry.line)))
 const hint=hints.find(item=>!used.has(item.line))??hints[0]
 const numeric=existing.map(entry=>Number(entry.line)).filter(value=>Number.isFinite(value)&&value>0)
 const nextLine=hint?.line??(numeric.length?Math.max(...numeric)+1:1)
 const entry={line:nextLine,speaker:hint?.speaker??'',text:hint?.text??''}
 const document=updateStoryboardShot(doc,shotIndex,current=>{
  const rows:StoryboardDialogue[]=Array.isArray(current.dialogue)?current.dialogue as StoryboardDialogue[]:[]
  rows.push(entry)
  current.dialogue=rows
 })
 return {document,index:existing.length,changed:true}
}

export function removeShotDialogueLine(doc:StoryboardDocument,shotIndex:number,lineIndex:number):StoryboardDocument{
 const shot=Array.isArray(doc.shots)?doc.shots[shotIndex]:undefined
 if(!shot||dialogueInvalid(shot)||!Array.isArray(shot.dialogue)||lineIndex<0||lineIndex>=shot.dialogue.length)return doc
 return updateStoryboardShot(doc,shotIndex,current=>{
  ;(current.dialogue as unknown[]).splice(lineIndex,1)
 })
}

/** 完成 N24 前的本地检查提示，沿用 storyboard.ts 的时长、镜号、表演与制作规格校验。 */
export function storyboardIssues(doc:StoryboardDocument,hints:readonly SpokenLine[]=[]):string[]{
 const issues:string[]=[]
 if(!Array.isArray(doc.shots))return ['shots 须为数组']
 const ids=new Set<string>()
 const covered=new Set<number>()
 const knownLines=new Set(hints.map(hint=>hint.line))
 doc.shots.forEach((shot,index)=>{
  const label=`第 ${index+1} 镜`
  const id=readText(shot,'id').trim()
  if(!id)issues.push(`${label}缺少镜号`)
  else if(!isValidShotId(id))issues.push(`${label}镜号格式无效`)
  else if(ids.has(id))issues.push(`${label}镜号重复：${id}`)
  else ids.add(id)
  if(!readText(shot,'action').trim())issues.push(`${label}缺少动作`)
  if(!readText(shot,'framing').trim())issues.push(`${label}缺少景别`)
  if(!readText(shot,'source').trim())issues.push(`${label}缺少素材来源`)
  if(!readText(shot,'transition').trim())issues.push(`${label}缺少接点`)
  if(!isValidDuration(readDuration(shot.durationMs)))issues.push(`${label}时长须为正整数毫秒`)
  if(own(shot,'prompt')&&typeof shot.prompt!=='string')issues.push(`${label}提示词须为文本`)
  if(performanceInvalid(shot))issues.push(`${label} performance 须为对象数组`)
  if(!own(shot,'dialogue'))issues.push(`${label}缺少 dialogue 数组（静默镜写 []）`)
  else if(dialogueInvalid(shot))issues.push(`${label} dialogue 须为对象数组`)
  else{
   shotDialogue(shot).forEach((entry,lineIndex)=>{
    const speaker=readText(entry,'speaker').trim(),text=readText(entry,'text').trim(),line=Number(entry.line)
    if(!Number.isSafeInteger(line)||line<1)issues.push(`${label}第 ${lineIndex+1} 句行号无效`)
    else{
     covered.add(line)
     if(hints.length&&!knownLines.has(line))issues.push(`${label}对白行号 ${line} 不在 N23 当前台词中`)
    }
    if(!speaker)issues.push(`${label}第 ${lineIndex+1} 句缺少说话人`)
    else if(speaker.length>100||hasColon(speaker)||hasLineBreak(speaker))issues.push(`${label}第 ${lineIndex+1} 句说话人无效`)
    if(!text)issues.push(`${label}第 ${lineIndex+1} 句缺少台词正文`)
    else if(hasLineBreak(text))issues.push(`${label}第 ${lineIndex+1} 句台词须单列`)
   })
  }
  const specError=productionSpecError(shot)
  if(specError)issues.push(`${label}：${specError}`)
  else if(keyShotEndStateMissing(shot))issues.push(`${label}是关键镜，须填写可判断的结束画面`)
 })
 if(hints.length){
  const missing=hints.filter(hint=>!covered.has(hint.line))
  if(missing.length)issues.push(`N23 还有 ${missing.length} 句台词未分配到镜头`)
 }
 return issues
}
