import type {Asset, Project} from './domain.ts'
import {assetTypeKind} from './asset-library.ts'
import {durationMs,isKeyShot,isValidDuration,parseSpokenLines,parseStoryboard,readDuration,readText,shotDialogue,type StoryboardShot} from './storyboard.ts'
import type {VisualBatch,VisualCandidate,VisualCharacter,VisualNeed} from './visual-candidates.ts'

/** 创作画布公共类型、默认编排与布局校验（纯函数，不读写存储）。 */
export type CanvasKind='script'|'spoken'|'storyboard'|'shot'|'cast'|'character'|'lottery'|'need'|'batch'|'candidate'
export type CanvasTone='neutral'|'mint'|'violet'|'amber'|'blue'|'muted'|'danger'

export interface CanvasLine{lead?:string;text:string}
export interface CanvasMedia{kind:'image'|'video';src:string;alt:string;durationMs?:number;frameMs?:number}
export type ShotPreviewOrigin='manual'|'adopted'|'kept'|'candidate'|'animatic'|'reference'
/** 单镜可用画面：首项为封面。origin 标明来源，manual 对应 N24.previewAssetId，其余对应实际候选或图片参考。 */
export interface ShotPreview extends CanvasMedia {
 assetId:string
 origin:ShotPreviewOrigin
 candidateId?:string
}
export interface CanvasFrame{label:string;media?:CanvasMedia;origin?:ShotPreviewOrigin;originLabel?:string}

export interface CanvasItem {
  id:string
  kind:CanvasKind
  refId:string
  title:string
  subtitle:string
  x:number
  y:number
  statusLabel:string
  statusTone:CanvasTone
  badge?:string
  excerpt:string
  lines:CanvasLine[]
  hint?:string
  media?:CanvasMedia[]
  frames?:CanvasFrame[]
  mediaOrigin?:ShotPreviewOrigin
  mediaOriginLabel?:string
  empty:boolean
}

export interface CanvasEdge{source:string;target:string}
export interface CanvasPosition{id:string;x:number;y:number}
export interface CanvasLink{source:string;target:string}
export interface CanvasGroup{id:string;name:string;members:string[]}
export interface CanvasLayout{version:1;positions:CanvasPosition[];links:CanvasLink[];groups:CanvasGroup[]}
export interface CanvasBuildResult{items:CanvasItem[];edges:CanvasEdge[]}

export const CANVAS_CARD_WIDTH=260
export const CANVAS_CARD_HEIGHT=196
export const CANVAS_LAYOUT_VERSION=1
export const CANVAS_MAX_COORD=100000
export const CANVAS_MAX_POSITIONS=2000
export const CANVAS_MAX_LINKS=4000
export const CANVAS_MAX_GROUPS=200
export const CANVAS_MAX_GROUP_NAME=40
export const CANVAS_MAX_GROUP_ID=80
export const CANVAS_MAX_NODE_SUFFIX=120
export const CANVAS_GROUP_ID_PATTERN=/^[A-Za-z0-9_-]{1,80}$/
export const CANVAS_FIXED_IDS=['script','spoken','storyboard','cast','lottery'] as const
export const CANVAS_FIXED_ID_SET=new Set<string>(CANVAS_FIXED_IDS)
export const CANVAS_KIND_LABELS:Record<CanvasKind,string>={
 script:'剧本',spoken:'台词',storyboard:'分镜',shot:'镜头',cast:'人物',character:'角色',lottery:'抽卡',need:'需求',batch:'批次',candidate:'候选',
}

const CANVAS_ORIGIN_X=40
const CANVAS_ORIGIN_Y=40
const CANVAS_MIN_COLUMNS=5
const CANVAS_MAX_GRID_COLUMNS=352
const CANVAS_MAX_GRID_ROWS=403
const CANVAS_COLUMN_GAP=24
const CANVAS_ROW_GAP=32
const CANVAS_COLUMN_PITCH=CANVAS_CARD_WIDTH+CANVAS_COLUMN_GAP
const CANVAS_ROW_PITCH=CANVAS_CARD_HEIGHT+CANVAS_ROW_GAP
const CANVAS_TARGET_ASPECT=1.55
const CANVAS_NODE_PREFIXES=new Set(['shot','character','need','batch','candidate'])
const CONTROL_CHAR_PATTERN=/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/
const MEDIA_REF_PATTERN=/^\/api\/v1\/files\/[A-Za-z0-9_-]{1,64}$/
const NODE_SUFFIX_PATTERN=/^[\p{L}\p{N}_.-]{1,120}$/u
const ANCHOR_VIEWS=['front','side','fullBody','expression','costume'] as const
const ITEM_BUDGET=CANVAS_MAX_POSITIONS

type Rec=Record<string,unknown>
const isRecord=(value:unknown):value is Rec=>!!value&&typeof value==='object'&&!Array.isArray(value)

/** 与后端 CreativeCanvas.ID_SUFFIX 对齐：字母/数字（Unicode）、下划线、点、连字符，1~120 字符。 */
export function isValidNodeSuffix(value:unknown):value is string{
 return typeof value==='string'&&value.length>0&&value.length<=CANVAS_MAX_NODE_SUFFIX&&NODE_SUFFIX_PATTERN.test(value)
}

/** 节点 id 限固定五张卡或 shot:/character:/need:/batch:/candidate: 加合法业务 id 后缀。 */
export function isValidCanvasNodeId(value:unknown):value is string{
  if(typeof value!=='string'||!value)return false
  if(CANVAS_FIXED_ID_SET.has(value))return true
  const colon=value.indexOf(':')
  if(colon<=0)return false
  if(!CANVAS_NODE_PREFIXES.has(value.slice(0,colon)))return false
  return isValidNodeSuffix(value.slice(colon+1))
}

export function canvasNodeId(kind:CanvasKind,refId:string):string|null{
  if(kind==='script'||kind==='spoken'||kind==='storyboard'||kind==='cast'||kind==='lottery')return kind
  return isValidNodeSuffix(refId)?`${kind}:${refId}`:null
}

/** 仅接受本作品素材原件：/api/v1/files/ 加 1~64 位字母、数字、下划线或连字符 ID。 */
export function isSafeMediaRef(value:unknown):value is string{
  return typeof value==='string'&&MEDIA_REF_PATTERN.test(value)
}

const cleanInline=(value:unknown):string=>typeof value==='string'?value.replace(CONTROL_CHAR_PATTERN,' ').replace(/\s+/g,' ').trim():''

function clipText(text:string,max:number):string{
  if(text.length<=max)return text
  const chars=Array.from(text)
  if(chars.length<=max)return text
  return chars.slice(0,max-1).join('')+'…'
}

function formatSecondsValue(seconds:number):string{
  if(!Number.isFinite(seconds)||seconds<=0)return ''
  const rounded=Math.round(seconds*10)/10
  return `${Number.isInteger(rounded)?rounded:rounded.toFixed(1)} 秒`
}

function formatDurationMs(ms:number):string{
  return Number.isFinite(ms)&&ms>0?formatSecondsValue(ms/1000):''
}

const NODE_STATUS_LABELS:Record<string,{label:string;tone:CanvasTone}>={
 COMPLETED:{label:'已完成',tone:'mint'},
 DRAFT:{label:'草稿',tone:'amber'},
 NEEDS_REVALIDATION:{label:'需复查',tone:'amber'},
 SKIPPED:{label:'不适用',tone:'muted'},
 NOT_STARTED:{label:'未开始',tone:'muted'},
}

function nodeInfo(project:Project|undefined,nodeId:string):{text:string;status:{label:string;tone:CanvasTone}}{
  const nodes=project?.nodes as unknown
  const node=isRecord(nodes)&&isRecord(nodes[nodeId])?nodes[nodeId]:undefined
  const draft=typeof node?.draft==='string'?node.draft:''
  const output=typeof node?.output==='string'?node.output:''
  const status=typeof node?.status==='string'?node.status:'NOT_STARTED'
  return {text:draft.trim()?draft:output,status:NODE_STATUS_LABELS[status]??{label:'未开始',tone:'muted'}}
}

interface ScriptSummary{lines:CanvasLine[];excerpt:string;subtitle:string;empty:boolean}

function summarizeScript(text:string):ScriptSummary{
  const raw=text.trim()
  if(!raw)return {lines:[],excerpt:'',subtitle:'N22 · 尚未填写',empty:true}
  let parsed:unknown
  let jsonOk=false
  try{parsed=JSON.parse(raw);jsonOk=true}catch{jsonOk=false}
  if(jsonOk&&isRecord(parsed)){
    const rawSegments=Array.isArray(parsed.segments)?parsed.segments:[]
    const segments=rawSegments.filter(isRecord)
    const dialogue:CanvasLine[]=[]
    const prose:string[]=[]
    for(const segment of segments){
      const action=cleanInline(segment.action)
      const text=cleanInline(segment.text)
      const body=action||text
      if(body)prose.push(body)
      if(Array.isArray(segment.dialogue)){
        for(const row of segment.dialogue){
          if(!isRecord(row))continue
          const lineText=cleanInline(row.text)
          if(!lineText)continue
          const speaker=cleanInline(row.speaker)
          dialogue.push({...(speaker?{lead:clipText(speaker,16)}:{}),text:clipText(lineText,70)})
        }
      }else if(typeof segment.dialogue==='string'){
        const lineText=cleanInline(segment.dialogue)
        if(lineText)dialogue.push({text:clipText(lineText,70)})
      }
    }
    const lines:CanvasLine[]=dialogue.slice(0,3)
    if(lines.length<3)for(const body of prose){if(lines.length>=3)break;lines.push({text:clipText(body,70)})}
    if(!lines.length){
      const fallback=cleanInline(parsed.logline)||cleanInline(parsed.summary)||cleanInline(parsed.noDialogueReason)
      if(fallback)lines.push({text:clipText(fallback,70)})
    }
    if(!lines.length)return {lines:[],excerpt:'',subtitle:'N22 · 尚未填写',empty:true}
    const estimate=readDuration(parsed.estimatedDurationMs)
    const duration=isValidDuration(estimate)?formatDurationMs(estimate):''
    const parts:string[]=[]
    if(segments.length>0)parts.push(`${segments.length} 段`)
    if(dialogue.length>0)parts.push(`${dialogue.length} 句对白`)
    if(duration)parts.push(`预计 ${duration}`)
    return {lines,excerpt:lines.map(line=>line.lead?`${line.lead}：${line.text}`:line.text).join(' '),subtitle:`N22 · ${parts.length?parts.join(' · '):'制作稿'}`,empty:false}
  }
  const rawLines=raw.split(/\r?\n/).map(cleanInline).filter(Boolean)
  if(!rawLines.length)return {lines:[],excerpt:'',subtitle:'N22 · 尚未填写',empty:true}
  const lines=rawLines.slice(0,3).map(line=>({text:clipText(line,70)}))
  return {lines,excerpt:lines.map(line=>line.text).join(' '),subtitle:`N22 · 文本 · ${rawLines.length} 行`,empty:false}
}

interface SpokenSummary{lines:CanvasLine[];excerpt:string;subtitle:string;badge?:string;empty:boolean}

function summarizeSpoken(text:string):SpokenSummary{
  const raw=text.trim()
  if(!raw)return {lines:[],excerpt:'',subtitle:'N23 · 尚未填写',empty:true}
  let parsed:unknown
  let jsonOk=false
  try{parsed=JSON.parse(raw);jsonOk=true}catch{jsonOk=false}
  let scriptText=raw
  let timingSeconds:number|null=null
  let reason=''
  if(jsonOk&&isRecord(parsed)){
    scriptText=typeof parsed.spokenScript==='string'?parsed.spokenScript:''
    const estimate=parsed.timingEstimate
    if(typeof estimate==='number'&&Number.isFinite(estimate)&&estimate>0)timingSeconds=estimate
    reason=cleanInline(parsed.noDialogueReason)
  }
  const timing=timingSeconds?`约 ${formatSecondsValue(timingSeconds)}`:''
  const spoken=parseSpokenLines(scriptText)
  if(spoken.length){
    const speakers=new Set(spoken.map(line=>line.speaker)).size
    const lines=spoken.slice(0,3).map(line=>({lead:clipText(line.speaker,16),text:clipText(cleanInline(line.text),70)}))
    const subtitle=`N23 · ${spoken.length} 句${timing?` · ${timing}`:''}`
    const badge=speakers>1?`${speakers} 位说话人`:''
    return {lines,excerpt:lines.map(line=>`${line.lead}：${line.text}`).join(' '),subtitle,...(badge?{badge}:{}),empty:false}
  }
  if(scriptText.trim()){
    const rawLines=scriptText.split(/\r?\n/).map(cleanInline).filter(Boolean)
    const lines=rawLines.slice(0,3).map(line=>({text:clipText(line,70)}))
    if(lines.length)return {lines,excerpt:lines.map(line=>line.text).join(' '),subtitle:`N23 · 文本 · ${rawLines.length} 行${timing?` · ${timing}`:''}`,empty:false}
  }
  if(reason){
    const lines:CanvasLine[]=[{lead:'无对白',text:clipText(reason,70)}]
    return {lines,excerpt:`无对白：${clipText(reason,70)}`,subtitle:`N23 · 全片无对白${timing?` · ${timing}`:''}`,empty:false}
  }
  if(timing)return {lines:[],excerpt:'',subtitle:`N23 · 尚未填写 · ${timing}`,empty:true}
  return {lines:[],excerpt:'',subtitle:'N23 · 尚未填写',empty:true}
}

interface ShotEntry{
  id:string
  shot:StoryboardShot
  framing:string
  action:string
  dialogue:CanvasLine[]
  dialogueCount:number
  durationMs:number
  keyShot:boolean
  index:number
}

interface StoryboardSummary{
  format:'structured'|'text'|'empty'
  shots:ShotEntry[]
  lines:CanvasLine[]
  rawLineCount:number
  totalDurationMs:number
  keyShotCount:number
  animaticRef?:unknown
}

function summarizeStoryboard(text:string):StoryboardSummary{
  const raw=text.trim()
  const empty:StoryboardSummary={format:'empty',shots:[],lines:[],rawLineCount:0,totalDurationMs:0,keyShotCount:0}
  if(!raw)return empty
  const parsed=parseStoryboard(raw)
  let jsonOk=false
  let jsonValue:unknown
  try{jsonValue=JSON.parse(raw);jsonOk=true}catch{jsonOk=false}
  let shotsRaw:unknown[]|undefined
  let animaticRef:unknown=undefined
  if(parsed.document){
    shotsRaw=parsed.document.shots
    animaticRef=(parsed.document as Rec).animaticRef
  }else if(jsonOk&&isRecord(jsonValue)){
    if(Array.isArray(jsonValue.shots))shotsRaw=jsonValue.shots
    animaticRef=jsonValue.animaticRef
  }
  if(shotsRaw){
    // 重复或非法镜号安全降级：只保留首个合法唯一的镜号，跳过其余条目，绝不生成非法节点 id。
    const seen=new Set<string>()
    const shots:ShotEntry[]=[]
    shotsRaw.forEach((value,index)=>{
      if(!isRecord(value))return
      const rawId=typeof value.id==='string'?value.id:''
      if(!rawId.trim()||!isValidNodeSuffix(rawId)||seen.has(rawId))return
      seen.add(rawId)
      const shot=value as StoryboardShot
      const dialogue:CanvasLine[]=[]
      let dialogueCount=0
      for(const row of shotDialogue(shot)){
        if(!isRecord(row))continue
        const lineText=cleanInline(row.text)
        if(!lineText)continue
        dialogueCount+=1
        if(dialogue.length<3){
          const speaker=cleanInline(row.speaker)
          dialogue.push({...(speaker?{lead:clipText(speaker,16)}:{}),text:clipText(lineText,64)})
        }
      }
      shots.push({
        id:rawId,
        shot,
        framing:cleanInline(readText(shot,'framing')),
        action:cleanInline(readText(shot,'action')),
        dialogue,
        dialogueCount,
        durationMs:durationMs(shot),
        keyShot:isKeyShot(shot),
        index,
      })
    })
    let total=0,keyShots=0
    for(const shot of shots){total+=shot.durationMs;if(shot.keyShot)keyShots+=1}
    return {format:'structured',shots,lines:[],rawLineCount:0,totalDurationMs:total,keyShotCount:keyShots,...(animaticRef!==undefined?{animaticRef}:{})}
  }
  if(jsonOk&&isRecord(jsonValue))return {format:'structured',shots:[],lines:[],rawLineCount:0,totalDurationMs:0,keyShotCount:0,...(animaticRef!==undefined?{animaticRef}:{})}
  const rawLines=raw.split(/\r?\n/).map(cleanInline).filter(Boolean)
  if(!rawLines.length)return empty
  const lines=rawLines.slice(0,3).map(line=>({text:clipText(line,70)}))
  return {format:'text',shots:[],lines,rawLineCount:rawLines.length,totalDurationMs:0,keyShotCount:0}
}

interface VisualData{characters:VisualCharacter[];needs:VisualNeed[];batches:VisualBatch[];candidates:VisualCandidate[]}

function uniqueValid<T extends {id:string}>(value:unknown):T[]{
  const list=Array.isArray(value)?value:[]
  const seen=new Set<string>()
  const result:T[]=[]
  for(const item of list){
    if(!isRecord(item))continue
    const id=item.id
    if(typeof id!=='string'||!isValidNodeSuffix(id)||seen.has(id))continue
    seen.add(id)
    result.push(item as unknown as T)
  }
  return result
}

function collectVisual(project:Project|undefined):VisualData{
  const workbench=project?.visualWorkbench as unknown
  if(!isRecord(workbench))return {characters:[],needs:[],batches:[],candidates:[]}
  return {
    characters:uniqueValid<VisualCharacter>(workbench.characters),
    needs:uniqueValid<VisualNeed>(workbench.needs),
    batches:uniqueValid<VisualBatch>(workbench.batches),
    candidates:uniqueValid<VisualCandidate>(workbench.candidates),
  }
}

interface MediaContext{
  projectId:string
  assetsById:Map<string,Asset>
  needsById:Map<string,VisualNeed>
  candidatesById:Map<string,VisualCandidate>
  activeCandidateIds:Set<string>
  activePlacementNeeds:Map<string,string[]>
  candidatesByBatch:Map<string,VisualCandidate[]>
  batchesByNeed:Map<string,VisualBatch[]>
  batchesById:Map<string,VisualBatch>
}

function buildMediaContext(project:Project|undefined,assets:readonly Asset[]|undefined,visual:VisualData):MediaContext{
  const projectId=typeof project?.id==='string'?project.id:''
  const assetsById=new Map<string,Asset>()
  for(const asset of Array.isArray(assets)?assets:[]){
    if(!isRecord(asset))continue
    const id=asset.id
    if(typeof id!=='string'||assetsById.has(id))continue
    if(asset.projectId!==projectId)continue
    assetsById.set(id,asset as unknown as Asset)
  }
  const needsById=new Map<string,VisualNeed>()
  for(const need of visual.needs)needsById.set(need.id,need)
  const candidatesById=new Map<string,VisualCandidate>()
  for(const candidate of visual.candidates)candidatesById.set(candidate.id,candidate)
  const candidatesByBatch=new Map<string,VisualCandidate[]>()
  for(const candidate of visual.candidates){
    if(typeof candidate.batchId!=='string'||!candidate.batchId)continue
    const list=candidatesByBatch.get(candidate.batchId)
    if(list)list.push(candidate)
    else candidatesByBatch.set(candidate.batchId,[candidate])
  }
  const batchesByNeed=new Map<string,VisualBatch[]>()
  const batchesById=new Map<string,VisualBatch>()
  for(const batch of visual.batches){
    batchesById.set(batch.id,batch)
    if(typeof batch.needId!=='string'||!batch.needId)continue
    const list=batchesByNeed.get(batch.needId)
    if(list)list.push(batch)
    else batchesByNeed.set(batch.needId,[batch])
  }
  const activeCandidateIds=new Set<string>()
  const activePlacementNeeds=new Map<string,string[]>()
  const workbench=project?.visualWorkbench as unknown
  if(isRecord(workbench)&&Array.isArray(workbench.placements)){
    for(const placement of workbench.placements){
      if(isRecord(placement)&&placement.active===true&&typeof placement.candidateId==='string'){
        activeCandidateIds.add(placement.candidateId)
        const needId=typeof placement.needId==='string'?placement.needId:''
        const list=activePlacementNeeds.get(placement.candidateId)
        if(list)list.push(needId)
        else activePlacementNeeds.set(placement.candidateId,[needId])
      }
    }
  }
  return {projectId,assetsById,needsById,candidatesById,activeCandidateIds,activePlacementNeeds,candidatesByBatch,batchesByNeed,batchesById}
}

/** 只为本作品、类型一致且原件引用安全的候选生成媒体预览；否则返回 undefined 由卡片降级。 */
function candidateMedia(ctx:MediaContext,candidate:Partial<VisualCandidate>|undefined):CanvasMedia|undefined{
  if(!candidate||typeof candidate.assetId!=='string')return undefined
  if(candidate.mediaKind!=='IMAGE'&&candidate.mediaKind!=='VIDEO')return undefined
  if(!isSafeMediaRef(candidate.fileRef))return undefined
  const asset=ctx.assetsById.get(candidate.assetId)
  if(!asset||asset.projectId!==ctx.projectId||asset.fileRef!==candidate.fileRef)return undefined
  const kind=assetTypeKind(asset)
  if(kind!==candidate.mediaKind)return undefined
  const media:CanvasMedia={
    kind:candidate.mediaKind==='VIDEO'?'video':'image',
    src:candidate.fileRef,
    alt:cleanInline(asset.name)||(candidate.mediaKind==='VIDEO'?'视频候选':'图片候选'),
  }
  if(candidate.mediaKind==='VIDEO'&&typeof candidate.durationMs==='number'&&Number.isFinite(candidate.durationMs)&&candidate.durationMs>0)media.durationMs=candidate.durationMs
  return media
}

function timeValue(value:unknown):number|null{
  if(typeof value!=='string'||!value.trim())return null
  const time=Date.parse(value)
  return Number.isFinite(time)?time:null
}

function compareNewestFirst(left:unknown,right:unknown):number{
  const a=timeValue(left),b=timeValue(right)
  if(a===b)return 0
  if(a===null)return 1
  if(b===null)return -1
  return b-a
}

function candidatePriority(ctx:MediaContext,candidate:VisualCandidate):number{
  if(ctx.activeCandidateIds.has(candidate.id))return 0
  if(candidate.status==='KEPT')return 1
  if(candidate.status==='REJECTED')return 3
  return 2
}

/** 优先已在成片采用、其次已保留，排除已淘汰；同级按创建时间从新到旧，再按原顺序。 */
function pickCandidateMedia(ctx:MediaContext,candidates:readonly VisualCandidate[]):CanvasMedia|undefined{
  const pool:{candidate:VisualCandidate;media:CanvasMedia;index:number}[]=[]
  candidates.forEach((candidate,index)=>{
    if(candidate.status==='REJECTED')return
    const media=candidateMedia(ctx,candidate)
    if(media)pool.push({candidate,media,index})
  })
  pool.sort((left,right)=>candidatePriority(ctx,left.candidate)-candidatePriority(ctx,right.candidate)||compareNewestFirst(left.candidate.createdAt,right.candidate.createdAt)||left.index-right.index)
  return pool[0]?.media
}

function batchesOfNeed(ctx:MediaContext,needId:string):VisualBatch[]{
  return ctx.batchesByNeed.get(needId)??[]
}

function candidatesOfNeed(ctx:MediaContext,needId:string):VisualCandidate[]{
  const result:VisualCandidate[]=[]
  for(const batch of batchesOfNeed(ctx,needId))result.push(...(ctx.candidatesByBatch.get(batch.id)??[]))
  return result
}

function characterMedia(ctx:MediaContext,character:VisualCharacter):CanvasMedia|undefined{
  const views=isRecord(character.views)?character.views as Record<string,unknown>:{}
  for(const view of ANCHOR_VIEWS){
    const candidateId=views[view]
    if(typeof candidateId!=='string'||!candidateId)continue
    const candidate=ctx.candidatesById.get(candidateId)
    if(!candidate||candidate.mediaKind!=='IMAGE'||candidate.status==='REJECTED')continue
    const media=candidateMedia(ctx,candidate)
    if(media)return media
  }
  return undefined
}

function batchReferenceCandidateIds(batch:VisualBatch):string[]{
  const ids:string[]=[]
  const push=(value:unknown)=>{if(typeof value==='string'&&value)ids.push(value)}
  if(Array.isArray(batch.references))for(const ref of batch.references)if(isRecord(ref))push(ref.candidateId)
  if(Array.isArray(batch.videoReferences))for(const ref of batch.videoReferences)if(isRecord(ref))push(ref.candidateId)
  if(Array.isArray(batch.guides))for(const guide of batch.guides)if(isRecord(guide)&&(guide.kind==='IMAGE'||guide.kind==='TAIL'))push(guide.candidateId)
  return ids
}

type CanvasItemDraft=Omit<CanvasItem,'x'|'y'>

interface ItemInput{
  id:string
  kind:CanvasKind
  refId:string
  title:string
  subtitle:string
  statusLabel:string
  statusTone:CanvasTone
  excerpt?:string
  lines?:CanvasLine[]
  hint?:string
  badge?:string
  media?:CanvasMedia[]
  frames?:CanvasFrame[]
  empty?:boolean
}

function makeItem(input:ItemInput):CanvasItemDraft{
  const item:CanvasItemDraft={
    id:input.id,kind:input.kind,refId:input.refId,title:clipText(input.title,80),subtitle:clipText(input.subtitle,120),
    statusLabel:clipText(input.statusLabel,24),statusTone:input.statusTone,excerpt:input.excerpt??'',
    lines:input.lines??[],empty:input.empty??false,
  }
  if(input.hint)item.hint=clipText(input.hint,40)
  if(input.badge)item.badge=clipText(input.badge,24)
  if(input.media&&input.media.length)item.media=input.media
  if(input.frames&&input.frames.length)item.frames=input.frames
  return item
}

function buildCastItem(visual:VisualData,ctx:MediaContext):CanvasItemDraft{
 const characters=visual.characters
 const media:CanvasMedia[]=[]
 const names:string[]=[]
 for(const character of characters){
  const name=cleanInline(character.name)||'未命名角色'
  names.push(name)
  const portrait=characterMedia(ctx,character)
  if(portrait&&media.length<3&&!media.some(item=>item.src===portrait.src))media.push({...portrait,alt:name})
 }
 const count=characters.length
 const subtitle=count?`${names.slice(0,2).join('、')}${count>2?` 等 ${count} 位`:''}`:'尚未创建人物'
 const statusLabel=count?`${count} 位人物`:'未创建'
 const hint=!count?'创建或导入人物':media.length?'':'打开人物档案补齐视图'
 return makeItem({
  id:'cast',kind:'cast',refId:'',title:'人物选型',subtitle,
  statusLabel,statusTone:count?'blue':'muted',media,hint,empty:count===0,
 })
}

function buildLotteryItem(visual:VisualData,ctx:MediaContext,project:Project|undefined):CanvasItemDraft{
  const workbench=project?.visualWorkbench as unknown
  const needs=Array.isArray((workbench as Rec|undefined)?.needs)?((workbench as Rec).needs as unknown[]).length:0
  const batches=Array.isArray((workbench as Rec|undefined)?.batches)?((workbench as Rec).batches as unknown[]).length:0
  const candidateCount=Array.isArray((workbench as Rec|undefined)?.candidates)?((workbench as Rec).candidates as unknown[]).length:0
  const kept=visual.candidates.filter(candidate=>candidate.status==='KEPT').length
  const media:CanvasMedia[]=[]
  const pool=visual.candidates.filter(candidate=>candidate.status!=='REJECTED').slice()
  pool.sort((left,right)=>candidatePriority(ctx,left)-candidatePriority(ctx,right)||compareNewestFirst(left.createdAt,right.createdAt))
  for(const candidate of pool){
    if(media.length>=3)break
    const item=candidateMedia(ctx,candidate)
    if(item&&!media.some(existing=>existing.src===item.src))media.push(item)
  }
  const parts:string[]=[]
  if(needs>0)parts.push(`${needs} 需求`)
  if(batches>0)parts.push(`${batches} 批次`)
  if(candidateCount>0)parts.push(`${candidateCount} 候选`)
  const subtitle=parts.length?parts.join(' · '):'尚未建立画面需求'
  const started=needs>0||batches>0||candidateCount>0
  const statusLabel=candidateCount>0?(kept>0?`保留 ${kept}`:'待挑选'):batches>0?'待登记候选':needs>0?'待抽卡':'未开始'
  const hint=!started?'打开画面抽卡新建需求':media.length?'':'打开画面抽卡查看候选'
  return makeItem({
    id:'lottery',kind:'lottery',refId:'',title:'画面抽卡',subtitle,
    statusLabel,statusTone:started?'mint':'muted',media,hint,empty:!started,
  })
}

function buildScriptItem(project:Project|undefined):CanvasItemDraft{
  const {text,status}=nodeInfo(project,'N22')
  const summary=summarizeScript(text)
  return makeItem({
    id:'script',kind:'script',refId:'N22',title:'完整剧本',subtitle:summary.subtitle,
    statusLabel:status.label,statusTone:status.tone,excerpt:summary.excerpt,lines:summary.lines,
    hint:summary.empty?'打开撰写或整理剧本':undefined,empty:summary.empty,
  })
}

function buildSpokenItem(project:Project|undefined):CanvasItemDraft{
  const {text,status}=nodeInfo(project,'N23')
  const summary=summarizeSpoken(text)
  return makeItem({
    id:'spoken',kind:'spoken',refId:'N23',title:'口语稿',subtitle:summary.subtitle,
    statusLabel:status.label,statusTone:status.tone,excerpt:summary.excerpt,lines:summary.lines,
    badge:summary.badge,hint:summary.empty?'打开整理口语台词':undefined,empty:summary.empty,
  })
}

function buildStoryboardItem(project:Project|undefined,summary:StoryboardSummary,previews:Map<string,ShotPreview[]>):CanvasItemDraft{
  const {status}=nodeInfo(project,'N24')
  if(summary.format==='structured'&&summary.shots.length){
    const frames:CanvasFrame[]=summary.shots.slice(0,3).map(entry=>{
      const label=clipText(cleanInline(entry.id)||`未编号 #${entry.index+1}`,18)
      const preview=previews.get(entry.id)?.[0]
      return preview?{label,media:preview,origin:preview.origin,originLabel:SHOT_ORIGIN_SHORT[preview.origin]}:{label}
    })
    const pieces=[`${summary.shots.length} 镜`]
    const duration=formatDurationMs(summary.totalDurationMs)
    if(duration)pieces.push(duration)
    return makeItem({
      id:'storyboard',kind:'storyboard',refId:'N24',title:'分镜表',subtitle:`N24 · ${pieces.join(' · ')}`,
      statusLabel:status.label,statusTone:status.tone,frames,
      badge:summary.keyShotCount>0?`${summary.keyShotCount} 个关键镜`:undefined,empty:false,
    })
  }
  if(summary.format==='structured'){
    return makeItem({
      id:'storyboard',kind:'storyboard',refId:'N24',title:'分镜表',subtitle:'N24 · 未找到有效分镜',
      statusLabel:status.label,statusTone:status.tone,hint:'打开检查分镜内容',empty:true,
    })
  }
  if(summary.format==='text'&&summary.lines.length){
    return makeItem({
      id:'storyboard',kind:'storyboard',refId:'N24',title:'分镜表',subtitle:`N24 · 文本 · ${summary.rawLineCount} 行`,
      statusLabel:status.label,statusTone:status.tone,lines:summary.lines,
      excerpt:summary.lines.map(line=>line.text).join(' '),badge:'纯文本',empty:false,
    })
  }
  return makeItem({
    id:'storyboard',kind:'storyboard',refId:'N24',title:'分镜表',subtitle:'N24 · 尚未填写',
    statusLabel:status.label,statusTone:status.tone,hint:'打开编写分镜与素材清单',empty:true,
  })
}

function buildShotItem(entry:ShotEntry,preview:ShotPreview|undefined):CanvasItemDraft{
  const title=clipText(cleanInline(entry.id)||`未编号 #${entry.index+1}`,40)
  const duration=formatDurationMs(entry.durationMs)
  const lines:CanvasLine[]=[]
  if(entry.action)lines.push({text:clipText(entry.action,76)})
  else if(entry.dialogue[0])lines.push(entry.dialogue[0])
  const statusLabel=duration||'未设时长'
  const badge=entry.keyShot?'关键镜':entry.dialogueCount>0?`${entry.dialogueCount} 句对白`:undefined
  const empty=!preview&&lines.length===0
  const draft=makeItem({
    id:`shot:${entry.id}`,kind:'shot',refId:entry.id,title,subtitle:entry.framing||'未填写景别',
    statusLabel,statusTone:duration?'amber':'muted',badge,excerpt:lines.map(line=>line.lead?`${line.lead}：${line.text}`:line.text).join(' '),
    // 动作摘要始终保留：无图时直接展示“待配图”，媒体载入失败时仍可回看动作。
    lines,media:preview?[preview]:undefined,hint:preview?undefined:'待配图',empty,
  })
  if(preview){draft.mediaOrigin=preview.origin;draft.mediaOriginLabel=SHOT_ORIGIN_LABELS[preview.origin]}
  return draft
}

interface ScriptRoleInfo{name:string;shotIds:string[];lineCount:number;needId?:string}

/** 解析剧本自动同步的 scriptRole；仅接受合同字段，过滤非法或重复镜号，损坏时按旧角色处理。 */
function parseScriptRole(raw:unknown):ScriptRoleInfo|undefined{
 if(!isRecord(raw))return undefined
 const name=clipText(cleanInline(raw.name),80)
 if(!name)return undefined
 const rawCount=raw.lineCount
 const lineCount=typeof rawCount==='number'&&Number.isSafeInteger(rawCount)&&rawCount>=0?rawCount:0
 const shotIds:string[]=[]
 const seenShots=new Set<string>()
 if(Array.isArray(raw.shotIds)){
  for(const value of raw.shotIds){
   if(typeof value!=='string')continue
   const id=value.trim()
   if(!isValidNodeSuffix(id)||seenShots.has(id))continue
   seenShots.add(id)
   shotIds.push(id)
  }
 }
 const rawNeedId=typeof raw.needId==='string'?raw.needId.trim():''
 const needId=isValidNodeSuffix(rawNeedId)?rawNeedId:undefined
 return {name,shotIds,lineCount,...(needId?{needId}:{})}
}

interface RelatedShotPreview{shotId:string;preview:ShotPreview}

/** 从已校验的镜头预览里为无人物视图的角色选第一幅可安全复用的关联镜头画面。 */
function relatedShotPreview(role:ScriptRoleInfo|undefined,shotIds:ReadonlySet<string>,previews:Map<string,ShotPreview[]>):RelatedShotPreview|undefined{
 if(!role)return undefined
 for(const shotId of role.shotIds){
  if(!shotIds.has(shotId))continue
  for(const preview of previews.get(shotId)??[]){
   if(!isSafeMediaRef(preview.src))continue
   // 仅复用图片或已取帧的预演帧；普通视频只由镜头卡播放，避免角色卡重复取视频或冒认人物视图。
   const still=preview.kind==='image'||(typeof preview.frameMs==='number'&&Number.isFinite(preview.frameMs)&&preview.frameMs>=0)
   if(still)return {shotId,preview}
  }
 }
 return undefined
}

function buildCharacterItem(character:VisualCharacter,media:CanvasMedia|undefined,role:ScriptRoleInfo|undefined,related:RelatedShotPreview|undefined):CanvasItemDraft{
 const title=cleanInline(character.name)||role?.name||'未命名角色'
 const description=cleanInline(character.description)
 const views=isRecord(character.views)?character.views:{}
 const viewCount=ANCHOR_VIEWS.filter(view=>typeof views[view]==='string'&&(views[view] as string).trim()!=='').length
 const pending=viewCount===0
 const stats=role?`${role.lineCount} 句台词 · ${role.shotIds.length} 个镜头`:''
 const displayMedia=media??related?.preview
 const subtitle=description||stats||'尚未填写角色描述'
 const hint=displayMedia?'':pending?'待选型：打开人物档案选择视图':'暂无可用角色图'
 const draft=makeItem({
  id:`character:${character.id}`,kind:'character',refId:character.id,title,subtitle,
  statusLabel:pending?'待选型':`${viewCount} 视图`,statusTone:pending?'amber':'blue',badge:stats||undefined,
  excerpt:description,lines:[],
  media:displayMedia?[displayMedia]:undefined,hint,empty:!displayMedia,
 })
 if(!media&&related){draft.mediaOrigin=related.preview.origin;draft.mediaOriginLabel='关联镜头'}
 return draft
}

function buildNeedItem(need:VisualNeed,media:CanvasMedia|undefined,batchCount:number,candidateCount:number):CanvasItemDraft{
  const title=cleanInline(need.title)||'未命名需求'
  const description=cleanInline(need.description)
  const productionNodeId=need.productionNodeId==='N27'?'N27 主体':need.productionNodeId==='N29'?'N29 辅助':'画面需求'
  const shotId=cleanInline(need.shotId)
  const motion=need.motionIntent==='STILL'?'静帧':need.motionIntent==='ACTION'?'动态':''
  const badge=shotId?`分镜 ${shotId}`:motion||undefined
  const subtitle=batchCount||candidateCount?`${batchCount} 个批次 · ${candidateCount} 个候选`:'尚无批次与候选'
  const lines:CanvasLine[]=description?[{text:clipText(description,96)}]:[]
  return makeItem({
    id:`need:${need.id}`,kind:'need',refId:need.id,title,subtitle,
    statusLabel:productionNodeId,statusTone:need.productionNodeId==='N27'||need.productionNodeId==='N29'?'mint':'neutral',
    badge,excerpt:description,lines:media?[]:lines,media:media?[media]:undefined,
    hint:!media&&!description?'打开补充画面描述':undefined,empty:!media&&!description,
  })
}

function buildBatchItem(batch:VisualBatch,media:CanvasMedia|undefined,candidateCount:number):CanvasItemDraft{
  const snapshot=isRecord(batch.modelSnapshot)?batch.modelSnapshot:undefined
  const modelName=snapshot?cleanInline(snapshot.name):''
  const mediaKind=batch.mediaKind==='IMAGE'||batch.mediaKind==='VIDEO'?batch.mediaKind:''
  const title=modelName||(mediaKind==='IMAGE'?'图片批次':mediaKind==='VIDEO'?'视频批次':'生成批次')
  const prompt=cleanInline(batch.prompt)
  const sourceBatchId=typeof batch.sourceBatchId==='string'&&batch.sourceBatchId?batch.sourceBatchId:''
  const lines:CanvasLine[]=prompt?[{text:clipText(prompt,96)}]:[]
  const kindLabel=mediaKind==='IMAGE'?'图片批次':mediaKind==='VIDEO'?'视频批次':'生成批次'
  const statusLabel=candidateCount>0?`${candidateCount} 个候选`:kindLabel
  const subtitle=sourceBatchId?`源批次 ${sourceBatchId}`:candidateCount>0?kindLabel:'尚未登记候选'
  return makeItem({
    id:`batch:${batch.id}`,kind:'batch',refId:batch.id,title,subtitle,
    statusLabel,statusTone:candidateCount>0?'mint':'neutral',badge:sourceBatchId?'续抽':undefined,
    excerpt:prompt,lines:media?[]:lines,media:media?[media]:undefined,
    hint:!media&&!prompt?'打开设置批次提示词':undefined,empty:!media&&!prompt,
  })
}

function buildCandidateItem(candidate:VisualCandidate,asset:Asset|undefined,modelName:string):CanvasItemDraft{
  const mediaKind=candidate.mediaKind==='VIDEO'?'视频候选':candidate.mediaKind==='IMAGE'?'图片候选':'素材候选'
  const title=cleanInline(asset?.name)||mediaKind
  const status=candidate.status==='KEPT'?'已保留':candidate.status==='REJECTED'?'已淘汰':'待选'
  const statusTone:CanvasTone=candidate.status==='KEPT'?'mint':candidate.status==='REJECTED'?'danger':'neutral'
  const duration=candidate.mediaKind==='VIDEO'?formatDurationMs(typeof candidate.durationMs==='number'?candidate.durationMs:0):''
  const note=cleanInline(candidate.note)
  return makeItem({
    id:`candidate:${candidate.id}`,kind:'candidate',refId:candidate.id,title,subtitle:modelName||mediaKind,
    statusLabel:status,statusTone,badge:duration||undefined,excerpt:note,lines:[],empty:true,
  })
}

const SHOT_ORIGIN_LABELS:Record<ShotPreviewOrigin,string>={
 manual:'手动参考',adopted:'已采用',kept:'已保留',candidate:'候选',animatic:'预演帧',reference:'图片参考',
}
const SHOT_ORIGIN_SHORT:Record<ShotPreviewOrigin,string>={
 manual:'手动',adopted:'采用',kept:'保留',candidate:'候选',animatic:'预演帧',reference:'参考',
}
// 手动指定→已采用→已保留→其他有效候选→本镜预演帧→批次图片参考/引导；预演作为缺图回退且先于无关联通用参考。
const SHOT_PREVIEW_TIER:Record<ShotPreviewOrigin,number>={manual:0,adopted:1,kept:2,candidate:3,animatic:4,reference:5}

/** 素材自身或来源链受限（RESTRICTED）时不得用于镜头参考与手动照片。 */
function assetRestricted(asset:Asset|undefined,assetsById:Map<string,Asset>):boolean{
 let current=asset
 const seen=new Set<string>()
 while(current&&!seen.has(current.id)){
  seen.add(current.id)
  if(current.rightsStatus==='RESTRICTED')return true
  const origin=typeof current.originAssetId==='string'?current.originAssetId.trim():''
  if(!origin)break
  current=assetsById.get(origin)
 }
 return false
}

/** 仅被已淘汰候选引用的素材（无任何未淘汰候选使用）不进入手动照片与自动匹配。 */
function rejectedOnlyAssetIds(visual:VisualData):Set<string>{
 const grouped=new Map<string,VisualCandidate[]>()
 for(const candidate of visual.candidates){
  if(typeof candidate.assetId!=='string'||!candidate.assetId)continue
  const list=grouped.get(candidate.assetId)
  if(list)list.push(candidate)
  else grouped.set(candidate.assetId,[candidate])
 }
 const result=new Set<string>()
 for(const [assetId,list] of grouped){
  if(list.length&&list.every(candidate=>candidate.status==='REJECTED'))result.add(assetId)
 }
 return result
}

/** 手动可选照片：本作品、安全 /api/v1/files/ 引用、图片、非受限、非仅被淘汰素材。 */
function allowedPhotoOptions(ctx:MediaContext,assets:readonly Asset[]|undefined,visual:VisualData):ShotPreview[]{
 if(!ctx.projectId)return []
 const rejectedOnly=rejectedOnlyAssetIds(visual)
 const result:ShotPreview[]=[]
 const seen=new Set<string>()
 for(const raw of Array.isArray(assets)?assets:[]){
  if(!isRecord(raw))continue
  const asset=raw as unknown as Asset
  const id=asset.id
  if(typeof id!=='string'||!id||asset.projectId!==ctx.projectId||seen.has(id))continue
  const stored=ctx.assetsById.get(id)
  if(!stored||stored.fileRef!==asset.fileRef||assetTypeKind(stored)!=='IMAGE')continue
  if(!isSafeMediaRef(stored.fileRef))continue
  if(assetRestricted(stored,ctx.assetsById)||rejectedOnly.has(id))continue
  seen.add(id)
  result.push({kind:'image',src:stored.fileRef,alt:cleanInline(stored.name)||id,assetId:id,origin:'manual'})
 }
 return result
}

/** 允许手动指定到分镜的本作图片（N24.previewAssetId 的可选项）；alt 为素材名。 */
export function shotPhotoOptions(project:Project,assets:readonly Asset[]):ShotPreview[]{
 const visual=collectVisual(project)
 const ctx=buildMediaContext(project,assets,visual)
 return allowedPhotoOptions(ctx,assets,visual)
}

interface VerifiedShotCandidate{
 candidate:VisualCandidate
 batch:VisualBatch
 need:VisualNeed
 asset:Asset
 media:CanvasMedia
 active:boolean
}

/** 严格校验候选链：候选↔批次↔需求一致、批次与候选媒体类型一致、原件同作品安全且种类匹配、非淘汰非受限。 */
function verifyShotCandidate(ctx:MediaContext,candidate:VisualCandidate):VerifiedShotCandidate|undefined{
 if(candidate.status==='REJECTED')return undefined
 if(typeof candidate.batchId!=='string'||!candidate.batchId)return undefined
 const batch=ctx.batchesById.get(candidate.batchId)
 if(!batch||batch.id!==candidate.batchId)return undefined
 const need=typeof batch.needId==='string'?ctx.needsById.get(batch.needId):undefined
 if(!need||batch.needId!==need.id||candidate.needId!==need.id)return undefined
 if(batch.mediaKind!==candidate.mediaKind)return undefined
 const media=candidateMedia(ctx,candidate)
 if(!media)return undefined
 const asset=typeof candidate.assetId==='string'?ctx.assetsById.get(candidate.assetId):undefined
 if(!asset||assetRestricted(asset,ctx.assetsById))return undefined
 // 候选与素材同时提供非空 sha256 且不一致时视为原件错配，不用于镜头自动预览；缺失或空值兼容旧作。
 const candidateSha=typeof candidate.sha256==='string'?candidate.sha256.trim():''
 const assetSha=typeof asset.sha256==='string'?asset.sha256.trim():''
 if(candidateSha&&assetSha&&candidateSha!==assetSha)return undefined
 const active=!!ctx.activePlacementNeeds.get(candidate.id)?.includes(need.id)
 return {candidate,batch,need,asset,media,active}
}

/** 历史快照提供非空 fileRef 或 sha256 时须与已验证图片原件一致；明确冲突则丢弃该参考。 */
function referenceMatchesOriginal(verified:VerifiedShotCandidate,snapshot:unknown):boolean{
 if(!isRecord(snapshot))return false
 const rawFileRef=snapshot.fileRef
 if(typeof rawFileRef==='string'){
  const fileRef=rawFileRef.trim()
  if(fileRef&&fileRef!==verified.asset.fileRef)return false
 }
 const rawSha=snapshot.sha256
 if(typeof rawSha==='string'){
  const sha=rawSha.trim()
  if(sha){
   const assetSha=typeof verified.asset.sha256==='string'?verified.asset.sha256.trim():''
   const candidateSha=typeof verified.candidate.sha256==='string'?verified.candidate.sha256.trim():''
   const expected=assetSha||candidateSha
   if(expected&&sha!==expected)return false
  }
 }
 return true
}

function previewFromCandidate(verified:VerifiedShotCandidate,origin:ShotPreviewOrigin):ShotPreview{
 return {...verified.media,assetId:verified.asset.id,origin,candidateId:verified.candidate.id}
}

/** 批次快照中的显式镜号；两个快照字段冲突时整批不可按快照关联。 */
function batchShotSnapshot(batch:VisualBatch):{present:boolean;id:string;conflict:boolean}{
 const direct=(batch as unknown as Rec).storyboardShotId
 const snapshot=(batch as unknown as Rec).storyboardShot
 const a=typeof direct==='string'?direct.trim():''
 const b=isRecord(snapshot)&&typeof snapshot.id==='string'?snapshot.id.trim():''
 if(a&&b&&a!==b)return {present:true,id:'',conflict:true}
 const id=a||b
 return {present:!!id,id,conflict:false}
}

/** 镜头在预演视频中的取帧毫秒：仅接受合法非负整数起止且终点更大的镜头，取区间中点向下取整。 */
function animaticFrameMs(shot:StoryboardShot):number|undefined{
 const record=shot as unknown as Rec
 const start=record.sourceInMs,end=record.sourceOutMs
 if(typeof start!=='number'||typeof end!=='number')return undefined
 if(!Number.isSafeInteger(start)||!Number.isSafeInteger(end))return undefined
 if(start<0||end<0||end<=start)return undefined
 const span=end-start
 // 非负安全整数范围内用偶数化避免超大奇数除以 2 的浮点舍入，等价于 floor((start+end)/2)。
 return start+(span-(span%2))/2
}

/** 解析预演引用：仅接受本作品唯一匹配的安全视频素材；受限、歧义或无效引用一律忽略。 */
function resolveAnimaticAsset(ctx:MediaContext,animaticRef:unknown):Asset|undefined{
 if(!ctx.projectId||typeof animaticRef!=='string')return undefined
 const ref=animaticRef.trim()
 if(!ref||!isSafeMediaRef(ref))return undefined
 let matched:Asset|undefined
 for(const asset of ctx.assetsById.values()){
  if(asset.fileRef!==ref)continue
  if(matched)return undefined
  matched=asset
 }
 if(!matched)return undefined
 if(assetTypeKind(matched)!=='VIDEO')return undefined
 if(assetRestricted(matched,ctx.assetsById))return undefined
 return matched
}

function comparePreviewTime(left:number|null,right:number|null):number{
 if(left===right)return 0
 if(left===null)return 1
 if(right===null)return -1
 return right-left
}

interface ShotPreviewEntry{preview:ShotPreview;tier:number;kindRank:number;time:number|null;order:number}

/**
 * 单次线性扫描建立镜头预览：手动指定→已采用→已保留→其他有效候选→本镜批次关联的图片参考/引导。
 * 同级图片优先、再按创建时间从新到旧；同素材只保留优先级最高的一项。
 */
function collectShotPreviewMap(project:Project|undefined,assets:readonly Asset[]|undefined,shots:readonly StoryboardShot[]|undefined,visual:VisualData,ctx:MediaContext,animaticRef?:unknown):Map<string,ShotPreview[]>{
 const result=new Map<string,ShotPreview[]>()
 if(!ctx.projectId||!Array.isArray(shots))return result
 const photoById=new Map(allowedPhotoOptions(ctx,assets,visual).map(option=>[option.assetId,option]))
 const uniqueShots:{key:string;matchId:string;shot:StoryboardShot}[]=[]
 const seenKeys=new Set<string>()
 for(const raw of shots){
  if(!isRecord(raw))continue
  const shot=raw as StoryboardShot
  const id=typeof shot.id==='string'?shot.id:''
  const matchId=id.trim()
  if(!id||!matchId||seenKeys.has(id))continue
  seenKeys.add(id)
  uniqueShots.push({key:id,matchId,shot})
  result.set(id,[])
 }
 if(!uniqueShots.length)return result
 const keyByMatchId=new Map<string,string>()
 for(const entry of uniqueShots)if(!keyByMatchId.has(entry.matchId))keyByMatchId.set(entry.matchId,entry.key)
 const entriesByKey=new Map<string,ShotPreviewEntry[]>()
 for(const entry of uniqueShots)entriesByKey.set(entry.key,[])
 let order=0
 // 1. 手动指定：仅当指向允许的本作照片。
 for(const entry of uniqueShots){
  const assetId=readText(entry.shot,'previewAssetId').trim()
  if(!assetId)continue
  const option=photoById.get(assetId)
  if(!option)continue
  entriesByKey.get(entry.key)!.push({preview:{...option},tier:SHOT_PREVIEW_TIER.manual,kindRank:0,time:null,order:order++})
 }
 // 预演帧：仅按明确 animaticRef 关联的本作品唯一安全视频 + 本镜合法起止时间取中点帧。
 const animatic=resolveAnimaticAsset(ctx,animaticRef)
 if(animatic){
  const alt=cleanInline(animatic.name)||'预演视频'
  for(const entry of uniqueShots){
   const frameMs=animaticFrameMs(entry.shot)
   if(frameMs===undefined)continue
   entriesByKey.get(entry.key)!.push({
    preview:{kind:'video',src:animatic.fileRef,alt,assetId:animatic.id,origin:'animatic',frameMs},
    tier:SHOT_PREVIEW_TIER.animatic,kindRank:1,time:null,order:order++,
   })
  }
 }
 // 2. 校验所有候选一次，供匹配批次与图片参考共用，避免按镜头重复扫描素材。
 const verified=new Map<string,VerifiedShotCandidate>()
 for(const candidate of visual.candidates){
  const info=verifyShotCandidate(ctx,candidate)
  if(info)verified.set(candidate.id,info)
 }
 // 3. 将批次按 需求镜号 / 批次快照镜号 归入镜头；快照与当前需求冲突的批次不串用。
 const matchedBatches=new Map<string,{batch:VisualBatch;need:VisualNeed}[]>()
 for(const need of visual.needs){
  const needShotId=typeof need.shotId==='string'?need.shotId.trim():''
  for(const batch of ctx.batchesByNeed.get(need.id)??[]){
   if(batch.needId!==need.id)continue
   const snapshot=batchShotSnapshot(batch)
   if(snapshot.conflict)continue
   let targetShotId=''
   if(snapshot.present){
    if(needShotId&&needShotId!==snapshot.id)continue
    targetShotId=snapshot.id
   }else{
    if(!needShotId)continue
    targetShotId=needShotId
   }
   const key=keyByMatchId.get(targetShotId)
   if(!key)continue
   const list=matchedBatches.get(key)
   if(list)list.push({batch,need})
   else matchedBatches.set(key,[{batch,need}])
  }
 }
 for(const entry of uniqueShots){
  const list=entriesByKey.get(entry.key)!
  for(const {batch} of matchedBatches.get(entry.key)??[]){
   for(const candidate of ctx.candidatesByBatch.get(batch.id)??[]){
    if(candidate.batchId!==batch.id||candidate.needId!==batch.needId)continue
    const info=verified.get(candidate.id)
    if(!info||info.batch.id!==batch.id||info.need.id!==batch.needId)continue
    const origin:ShotPreviewOrigin=info.active?'adopted':candidate.status==='KEPT'?'kept':'candidate'
    list.push({preview:previewFromCandidate(info,origin),tier:SHOT_PREVIEW_TIER[origin],kindRank:info.media.kind==='image'?0:1,time:timeValue(candidate.createdAt),order:order++})
   }
   const pushReference=(candidateId:unknown,snapshot:unknown)=>{
    if(typeof candidateId!=='string'||!candidateId)return
    const info=verified.get(candidateId)
    if(!info||info.media.kind!=='image')return
    // 只使用校验通过的原件地址出图；快照 fileRef/sha256 仅作一致性核对。
    if(!referenceMatchesOriginal(info,snapshot))return
    list.push({preview:previewFromCandidate(info,'reference'),tier:SHOT_PREVIEW_TIER.reference,kindRank:0,time:timeValue(info.candidate.createdAt),order:order++})
   }
   if(Array.isArray(batch.references))for(const ref of batch.references)if(isRecord(ref))pushReference(ref.candidateId,ref)
   if(Array.isArray(batch.guides))for(const guide of batch.guides)if(isRecord(guide)&&guide.kind==='IMAGE')pushReference(guide.candidateId,guide)
  }
 }
 for(const entry of uniqueShots){
  const list=entriesByKey.get(entry.key)!
  list.sort((left,right)=>left.tier-right.tier||left.kindRank-right.kindRank||comparePreviewTime(left.time,right.time)||left.order-right.order)
  const seenAssets=new Set<string>()
  const previews:ShotPreview[]=[]
  for(const item of list){
   if(seenAssets.has(item.preview.assetId))continue
   seenAssets.add(item.preview.assetId)
   previews.push(item.preview)
  }
  result.set(entry.key,previews)
 }
 return result
}

/** 按镜号返回候选画面列表（首项作封面）；无可用素材时仍保留对应 key 与空数组。 */
export function buildShotPreviews(project:Project,assets:readonly Asset[],shots:readonly StoryboardShot[],animaticRef?:unknown):Map<string,ShotPreview[]>{
 const visual=collectVisual(project)
 const ctx=buildMediaContext(project,assets,visual)
 return collectShotPreviewMap(project,assets,shots,visual,ctx,animaticRef)
}

interface CanvasGroupCounts{shots:number;characters:number;needs:number;batches:number;candidates:number}

/** O(1) 行数估算：固定卡 1 行，其后按 镜头+人物 / 需求 / 批次 / 候选 四个分栏分别 ceil。 */
function estimateCanvasRows(columns:number,counts:CanvasGroupCounts):number{
 const bandRows=(count:number)=>count>0?Math.ceil(count/columns):0
 return 1+bandRows(counts.shots+counts.characters)+bandRows(counts.needs)+bandRows(counts.batches)+bandRows(counts.candidates)
}

/** 选择列数：只用各分栏数量的 ceil 公式估算行数（每候选列 O(1)），不逐列模拟占位。 */
function chooseCanvasColumns(counts:CanvasGroupCounts):number{
 const extraCount=counts.shots+counts.characters+counts.needs+counts.batches+counts.candidates
 if(extraCount<=0)return CANVAS_MIN_COLUMNS
 const maxCols=Math.min(CANVAS_MAX_GRID_COLUMNS,Math.max(CANVAS_MIN_COLUMNS,extraCount+CANVAS_MIN_COLUMNS))
 let best=CANVAS_MIN_COLUMNS,bestScore=Number.POSITIVE_INFINITY
 for(let cols=CANVAS_MIN_COLUMNS;cols<=maxCols;cols++){
  const rows=estimateCanvasRows(cols,counts)
  if(rows>CANVAS_MAX_GRID_ROWS)continue
  const right=CANVAS_ORIGIN_X+(cols-1)*CANVAS_COLUMN_PITCH+CANVAS_CARD_WIDTH
  const bottom=CANVAS_ORIGIN_Y+(rows-1)*CANVAS_ROW_PITCH+CANVAS_CARD_HEIGHT
  if(right>CANVAS_MAX_COORD||bottom>CANVAS_MAX_COORD)continue
  const aspect=(right+CANVAS_ORIGIN_X)/(bottom+CANVAS_ORIGIN_Y)
  const score=Math.abs(Math.log(aspect/CANVAS_TARGET_ASPECT))
  if(score<bestScore-1e-9){bestScore=score;best=cols}
 }
 return best
}

interface GridSlot{row:number;col:number}

/** 依据作品当前草稿与素材生成默认画布：固定五卡首行，其余卡片按镜头/人物/需求/批次/候选分栏换行排开。 */
export function buildCanvas(project:Project,assets:Asset[]):CanvasBuildResult{
 const visual=collectVisual(project)
 const ctx=buildMediaContext(project,assets,visual)
 const storyboard=summarizeStoryboard(nodeInfo(project,'N24').text)

 const shotEntries=storyboard.shots
 // 镜头卡与分镜卡前三张共用同一来源：buildShotPreviews 的优先级与快照匹配规则。
 const shotPreviews=collectShotPreviewMap(project,assets,shotEntries.map(entry=>entry.shot),visual,ctx,storyboard.animaticRef)
 const scriptRoles=new Map<string,ScriptRoleInfo>()
 for(const character of visual.characters){
  const role=parseScriptRole(character.scriptRole)
  if(role)scriptRoles.set(character.id,role)
 }
 const existingShotIds=new Set(shotEntries.map(entry=>entry.id))

 const drafts:CanvasItemDraft[]=[
  buildScriptItem(project),buildSpokenItem(project),buildStoryboardItem(project,storyboard,shotPreviews),
  buildCastItem(visual,ctx),buildLotteryItem(visual,ctx,project),
 ]
 const extraBudget=ITEM_BUDGET-drafts.length
 const shotPlan=Math.min(shotEntries.length,extraBudget)
 let budgetLeft=extraBudget-shotPlan
 const characterPlan=Math.min(visual.characters.length,budgetLeft);budgetLeft-=characterPlan
 const needPlan=Math.min(visual.needs.length,budgetLeft);budgetLeft-=needPlan
 const batchPlan=Math.min(visual.batches.length,budgetLeft);budgetLeft-=batchPlan
 const candidatePlan=Math.min(visual.candidates.length,budgetLeft)
 const columns=chooseCanvasColumns({shots:shotPlan,characters:characterPlan,needs:needPlan,batches:batchPlan,candidates:candidatePlan})
 const fixedOffsetCols=(columns-CANVAS_MIN_COLUMNS)/2
 const bandRows=(count:number)=>count>0?Math.ceil(count/columns):0
 const centeredStartCol=(count:number)=>count<=0||count>=columns?0:(columns-count)/2
 const slots=new Map<string,GridSlot>()
 const occupied=new Set<string>()
 CANVAS_FIXED_IDS.forEach((id,index)=>slots.set(id,{row:0,col:fixedOffsetCols+index}))
 const slotAt=(id:string|undefined)=>id?slots.get(id):undefined
 // 同一起点连续放置时缓存下一空位，避免每张卡从头扫描已占格。
 const makePlacer=(startRow:number,startCol:number)=>{
  const col0=Math.max(0,Math.min(columns-1,startCol))
  let row=Math.max(1,Math.floor(startRow)),col=col0
  return (id:string)=>{
   while(occupied.has(`${row}:${col}`)){col+=1;if(col>=columns){col=col0;row+=1}}
   occupied.add(`${row}:${col}`)
   slots.set(id,{row,col})
   col+=1;if(col>=columns){col=col0;row+=1}
  }
 }

 const shotNodeByRawId=new Map<string,string>()
 const characterNodeById=new Map<string,string>()
 const needNodeById=new Map<string,string>()
 const batchNodeById=new Map<string,string>()
 const candidateNodeById=new Map<string,string>()
 const remaining=()=>ITEM_BUDGET-drafts.length

 // 第二行：镜头与人物共排一行，按精确 (columns-count)/2 居中（允许半列），与首行固定卡对齐。
 const placeFirstBand=makePlacer(1,centeredStartCol(shotPlan+characterPlan))
 for(const entry of shotEntries){
  if(remaining()<=0)break
  const draft=buildShotItem(entry,shotPreviews.get(entry.id)?.[0])
  drafts.push(draft)
  placeFirstBand(draft.id)
  const shotKey=entry.id.trim()
  if(!shotNodeByRawId.has(shotKey))shotNodeByRawId.set(shotKey,draft.id)
 }
 const characterMediaMap=new Map<string,CanvasMedia|undefined>()
 for(const character of visual.characters)characterMediaMap.set(character.id,characterMedia(ctx,character))
 for(const character of visual.characters){
  if(remaining()<=0)break
  const role=scriptRoles.get(character.id)
  const ownMedia=characterMediaMap.get(character.id)
  const related=ownMedia?undefined:relatedShotPreview(role,existingShotIds,shotPreviews)
  const draft=buildCharacterItem(character,ownMedia,role,related)
  drafts.push(draft)
  placeFirstBand(draft.id)
  characterNodeById.set(character.id,draft.id)
 }
 // 需求：下一行居中排开。
 const needStartRow=1+bandRows(shotPlan+characterPlan)
 const placeNeed=makePlacer(needStartRow,centeredStartCol(needPlan))
 for(const need of visual.needs){
  if(remaining()<=0)break
  const batches=batchesOfNeed(ctx,need.id)
  const candidates=candidatesOfNeed(ctx,need.id)
  const draft=buildNeedItem(need,pickCandidateMedia(ctx,candidates),batches.length,candidates.length)
  drafts.push(draft)
  placeNeed(draft.id)
  needNodeById.set(need.id,draft.id)
 }
 // 批次：需求下一行居中排开。
 const batchList=visual.batches.slice(0,batchPlan)
 const batchStartRow=needStartRow+bandRows(needPlan)
 const placeBatch=makePlacer(batchStartRow,centeredStartCol(batchList.length))
 for(const batch of batchList){
  const candidates=ctx.candidatesByBatch.get(batch.id)??[]
  const draft=buildBatchItem(batch,pickCandidateMedia(ctx,candidates),candidates.length)
  drafts.push(draft)
  placeBatch(draft.id)
  batchNodeById.set(batch.id,draft.id)
 }
 // 候选：批次下一行居中排开；按所属批次列排序，减少交叉。
 const candidateBudget=candidatePlan
 const candidateList=visual.candidates.slice(0,candidateBudget).map((candidate,index)=>({candidate,index,batchCol:slotAt(typeof candidate.batchId==='string'?batchNodeById.get(candidate.batchId):undefined)?.col??Number.POSITIVE_INFINITY}))
 candidateList.sort((left,right)=>{
  if(left.batchCol!==right.batchCol)return left.batchCol===Number.POSITIVE_INFINITY?1:right.batchCol===Number.POSITIVE_INFINITY?-1:left.batchCol-right.batchCol
  return left.index-right.index
 })
 const candidateStartRow=batchStartRow+bandRows(batchList.length)
 const placeCandidate=makePlacer(candidateStartRow,centeredStartCol(candidateList.length))
 for(const entry of candidateList){
  const candidate=entry.candidate
  const asset=ctx.assetsById.get(candidate.assetId)
  const batch=typeof candidate.batchId==='string'?ctx.batchesById.get(candidate.batchId):undefined
  const snapshot=batch&&isRecord(batch.modelSnapshot)?batch.modelSnapshot:undefined
  const modelName=snapshot?cleanInline(snapshot.name):''
  const draft=buildCandidateItem(candidate,asset,modelName)
  // 候选自身始终展示其真实原件（即使已淘汰），以便与状态一起辨认；原件不可用时降级。
  const media=candidateMedia(ctx,candidate)
  if(media){draft.media=[media];draft.empty=false;draft.hint=undefined}
  else{draft.hint='原件暂无法预览';draft.empty=true}
  drafts.push(draft)
  placeCandidate(draft.id)
  candidateNodeById.set(candidate.id,draft.id)
 }

 // 固定五卡居中于其余卡片的实际横向跨度；若最小占用列大于 0，再整体左移，保持左右留白均衡。
 let extraMinCol=Number.POSITIVE_INFINITY,extraMaxCol=Number.NEGATIVE_INFINITY
 for(const [id,slot] of slots){
  if(CANVAS_FIXED_ID_SET.has(id))continue
  extraMinCol=Math.min(extraMinCol,slot.col)
  extraMaxCol=Math.max(extraMaxCol,slot.col)
 }
 if(Number.isFinite(extraMinCol)&&Number.isFinite(extraMaxCol)){
  const centeredStart=(extraMinCol+extraMaxCol+1)/2-2.5
  const delta=centeredStart-fixedOffsetCols
  CANVAS_FIXED_IDS.forEach((id,index)=>slots.set(id,{row:0,col:fixedOffsetCols+index+delta}))
 }
 let minCol=Number.POSITIVE_INFINITY
 for(const slot of slots.values())minCol=Math.min(minCol,slot.col)
 const colShift=Number.isFinite(minCol)?minCol:0
 const items:CanvasItem[]=drafts.map(draft=>{
  const slot=slots.get(draft.id)
  const col=(slot?slot.col:0)-colShift,row=slot?slot.row:0
  return {...draft,x:CANVAS_ORIGIN_X+col*CANVAS_COLUMN_PITCH,y:CANVAS_ORIGIN_Y+row*CANVAS_ROW_PITCH}
 })

  const itemIds=new Set(items.map(item=>item.id))
  const edges:CanvasEdge[]=[]
  const seenEdges=new Set<string>()
  const addEdge=(source:string,target:string)=>{
    if(source===target||!itemIds.has(source)||!itemIds.has(target))return
    const key=`${source}\u0000${target}`
    if(seenEdges.has(key))return
    seenEdges.add(key)
    edges.push({source,target})
  }

  // 固定业务主线与归属：剧本→口语→分镜，分镜→镜头，人物选型→角色，画面抽卡→需求。
  addEdge('script','spoken')
  addEdge('spoken','storyboard')
  for(const entry of shotEntries){
    const shotNode=shotNodeByRawId.get(entry.id.trim())
    if(shotNode)addEdge('storyboard',shotNode)
  }
  for(const character of visual.characters){
    const characterNode=characterNodeById.get(character.id)
    if(characterNode)addEdge('cast',characterNode)
  }
  for(const need of visual.needs){
    const needNode=needNodeById.get(need.id)
    if(needNode)addEdge('lottery',needNode)
  }
  for(const need of visual.needs){
    const needNode=needNodeById.get(need.id)
    if(!needNode)continue
    const shotId=typeof need.shotId==='string'?need.shotId.trim():''
    if(!shotId)continue
    const shotNode=shotNodeByRawId.get(shotId)
    if(shotNode)addEdge(shotNode,needNode)
  }
  for(const batch of visual.batches){
    const batchNode=batchNodeById.get(batch.id)
    if(!batchNode)continue
    const needNode=typeof batch.needId==='string'?needNodeById.get(batch.needId):undefined
    if(needNode)addEdge(needNode,batchNode)
    const sourceBatchId=typeof batch.sourceBatchId==='string'&&batch.sourceBatchId?batch.sourceBatchId:''
    const sourceNode=sourceBatchId&&sourceBatchId!==batch.id?batchNodeById.get(sourceBatchId):undefined
    if(sourceNode)addEdge(sourceNode,batchNode)
    const seenRefs=new Set<string>()
    for(const candidateId of batchReferenceCandidateIds(batch)){
      if(seenRefs.has(candidateId))continue
      seenRefs.add(candidateId)
      const candidateNode=candidateNodeById.get(candidateId)
      const candidate=ctx.candidatesById.get(candidateId)
      if(!candidateNode||!candidate)continue
      if(candidate.batchId===batch.id)continue
      addEdge(candidateNode,batchNode)
    }
  }
  for(const candidate of visual.candidates){
    const candidateNode=candidateNodeById.get(candidate.id)
    if(!candidateNode)continue
    const batchNode=typeof candidate.batchId==='string'?batchNodeById.get(candidate.batchId):undefined
    if(batchNode)addEdge(batchNode,candidateNode)
  }
  for(const character of visual.characters){
    const characterNode=characterNodeById.get(character.id)
    if(!characterNode)continue
    const views=isRecord(character.views)?character.views as Record<string,unknown>:{}
    const seenRefs=new Set<string>()
    for(const view of ANCHOR_VIEWS){
      const candidateId=views[view]
      if(typeof candidateId!=='string'||!candidateId||seenRefs.has(candidateId))continue
      seenRefs.add(candidateId)
      const candidateNode=candidateNodeById.get(candidateId)
      const candidate=ctx.candidatesById.get(candidateId)
      if(!candidateNode||!candidate||candidate.mediaKind!=='IMAGE')continue
      addEdge(candidateNode,characterNode)
    }
    const role=scriptRoles.get(character.id)
    if(role){
      for(const shotId of role.shotIds){
        const shotNode=shotNodeByRawId.get(shotId)
        if(shotNode)addEdge(characterNode,shotNode)
      }
      if(role.needId){
        const needNode=needNodeById.get(role.needId)
        if(needNode)addEdge(characterNode,needNode)
      }
    }
  }
  return {items,edges}
}

export function emptyCanvasLayout():CanvasLayout{return {version:CANVAS_LAYOUT_VERSION,positions:[],links:[],groups:[]}}

/** 过滤已消失卡片及无效连线/分组，返回符合统一合同的可保存布局。 */
export function pruneCanvasLayout(layout:unknown,existingIds:Iterable<string>):CanvasLayout{
  const existing=new Set<string>()
  for(const id of existingIds)if(isValidCanvasNodeId(id))existing.add(id)
  if(!isRecord(layout)||layout.version!==CANVAS_LAYOUT_VERSION)return emptyCanvasLayout()
  const positions:CanvasPosition[]=[]
  const positionIds=new Set<string>()
  for(const raw of Array.isArray(layout.positions)?layout.positions:[]){
    if(positions.length>=CANVAS_MAX_POSITIONS)break
    if(!isRecord(raw)||typeof raw.id!=='string')continue
    if(positionIds.has(raw.id)||!existing.has(raw.id))continue
    const x=raw.x,y=raw.y
    if(typeof x!=='number'||typeof y!=='number'||!Number.isFinite(x)||!Number.isFinite(y))continue
    if(Math.abs(x)>CANVAS_MAX_COORD||Math.abs(y)>CANVAS_MAX_COORD)continue
    positionIds.add(raw.id)
    positions.push({id:raw.id,x:x===0?0:x,y:y===0?0:y})
  }
  const links:CanvasLink[]=[]
  const linkKeys=new Set<string>()
  for(const raw of Array.isArray(layout.links)?layout.links:[]){
    if(links.length>=CANVAS_MAX_LINKS)break
    if(!isRecord(raw)||typeof raw.source!=='string'||typeof raw.target!=='string')continue
    const source=raw.source,target=raw.target
    if(source===target||!positionIds.has(source)||!positionIds.has(target))continue
    const key=`${source}\u0000${target}`
    if(linkKeys.has(key))continue
    linkKeys.add(key)
    links.push({source,target})
  }
  const groups:CanvasGroup[]=[]
  const groupIds=new Set<string>()
  const groupedMembers=new Set<string>()
  for(const raw of Array.isArray(layout.groups)?layout.groups:[]){
    if(groups.length>=CANVAS_MAX_GROUPS)break
    if(!isRecord(raw)||typeof raw.id!=='string'||!CANVAS_GROUP_ID_PATTERN.test(raw.id)||groupIds.has(raw.id))continue
    if(typeof raw.name!=='string')continue
    const name=raw.name.trim()
    if(!name||name.length>CANVAS_MAX_GROUP_NAME||CONTROL_CHAR_PATTERN.test(name))continue
    if(!Array.isArray(raw.members)||raw.members.length<2)continue
    const members:string[]=[]
    const local=new Set<string>()
    let valid=true
    for(const member of raw.members){
      if(typeof member!=='string'||!positionIds.has(member)||local.has(member)||groupedMembers.has(member)){valid=false;break}
      local.add(member)
      members.push(member)
    }
    if(!valid)continue
    for(const member of members)groupedMembers.add(member)
    groupIds.add(raw.id)
    groups.push({id:raw.id,name,members})
  }
  return {version:CANVAS_LAYOUT_VERSION,positions,links,groups}
}

/** 用当前全部卡片坐标生成可保存布局，并过滤无效连线与分组。 */
export function buildCanvasLayout(items:readonly Pick<CanvasItem,'id'|'x'|'y'>[],links:readonly CanvasLink[]=[],groups:readonly CanvasGroup[]=[]):CanvasLayout{
  const ids:string[]=[]
  const positions:CanvasPosition[]=[]
  for(const item of Array.isArray(items)?items:[]){
    if(!item||!isValidCanvasNodeId(item.id))continue
    ids.push(item.id)
    positions.push({id:item.id,x:item.x,y:item.y})
  }
  return pruneCanvasLayout({version:CANVAS_LAYOUT_VERSION,positions,links,groups},ids)
}

export function overlayCanvasLayout(items:readonly CanvasItem[],layout:unknown):CanvasItem[]{
  const valid=pruneCanvasLayout(layout,items.map(item=>item.id))
  const positions=new Map(valid.positions.map(position=>[position.id,position]))
  return items.map(item=>{
    const position=positions.get(item.id)
    return position?{...item,x:position.x,y:position.y}:item
  })
}

export function canvasLayoutEdges(layout:unknown,items:readonly Pick<CanvasItem,'id'>[]):CanvasLink[]{
  return pruneCanvasLayout(layout,items.map(item=>item.id)).links
}
