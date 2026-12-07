/** N24 分镜与表演编辑共用的数据结构、解析和纯函数。 */
export interface StoryboardDialogue {
 line:number
 speaker:string
 text:string
 [key:string]:unknown
}
export interface PerformanceEntry {
 actor:string
 cue:string
 action:string
 [key:string]:unknown
}
export interface StoryboardShot {
 id:string
 action:string
 framing:string
 durationMs:number
 source:string
 transition:string
 prompt?:string
 dialogue?:StoryboardDialogue[]
 performance?:PerformanceEntry[]
 [key:string]:unknown
}
export interface StoryboardDocument {
 shots:StoryboardShot[]
 [key:string]:unknown
}
export interface SpokenLine {
 line:number
 speaker:string
 text:string
}
export interface StoryboardParseResult {
 document?:StoryboardDocument
 error?:string
 empty?:boolean
}
export interface ShotTiming {
 startMs:number
 endMs:number
 durationMs:number
 valid:boolean
}
export interface ShotChange {
 shots:StoryboardShot[]
 index:number
}

const EPISODE_HEADING=/^第\s*[0-9一二三四五六七八九十百零]+\s*集(?:[：:、 .\-].*)?$/
const SPOKEN_LINE=/^([^：:]{1,100})[：:]\s*(.+)$/
const SHOT_ID_PATTERN=/^[\p{L}\p{N}_.-]{1,100}$/u
export const MAX_DURATION_MS=2147483647
export function isValidShotId(value:string):boolean{return SHOT_ID_PATTERN.test(value)}

/** 与后端 N23 台词顺序保持一致：跳过空行和集标题，其余行按出现顺序编号。 */
export function parseSpokenLines(script:string):SpokenLine[]{
 const lines:SpokenLine[]=[]
 if(!script)return lines
 for(const raw of script.split(/\r?\n/)){
  const value=raw.trim()
  if(!value||EPISODE_HEADING.test(value))continue
  const match=SPOKEN_LINE.exec(value)
  if(!match)continue
  lines.push({line:lines.length+1,speaker:match[1].trim(),text:match[2].trim()})
 }
 return lines
}

/** 只读解析，不自动替换原文；结构可用时返回原对象，未知字段原样保留。 */
export function parseStoryboard(text:string):StoryboardParseResult{
 const raw=text.trim()
 if(!raw)return {empty:true,error:'当前草稿为空。可展开原文直接填写，或显式插入字段模板/导入 N24 制作稿。'}
 let value:unknown
 try{value=JSON.parse(raw)}
 catch{return {error:'当前原文不是有效的 JSON。可在下方「原文编辑」中修正，或重新导入；系统不会自动替换原文。'}}
 if(!value||typeof value!=='object'||Array.isArray(value))return {error:'N24 制作稿须为 JSON 对象。'}
 const document=value as StoryboardDocument
 if(!Array.isArray(document.shots))return {error:'N24 制作稿缺少 shots 数组，暂时无法结构化编辑。'}
 const invalid=document.shots.findIndex(shot=>!shot||typeof shot!=='object'||Array.isArray(shot))
 if(invalid>=0)return {error:`shots 第 ${invalid+1} 项须为对象，请在原文中修正。`}
 return {document}
}

export function readText(record:Record<string,unknown>,key:string):string{
 const value=record[key]
 return typeof value==='string'?value:''
}

export function readDuration(value:unknown):number{
 return typeof value==='number'&&Number.isFinite(value)?value:NaN
}

export function isValidDuration(value:number):boolean{
 return Number.isSafeInteger(value)&&value>0&&value<=MAX_DURATION_MS
}

export function durationMs(shot:StoryboardShot):number{
 const value=readDuration(shot.durationMs)
 return isValidDuration(value)?value:0
}

export function shotLabel(shot:StoryboardShot,index:number):string{
 return readText(shot,'id')||`未编号 #${index+1}`
}

/** 累计时间只按当前顺序和合法 durationMs 计算；无效时长按 0 计并标记。 */
export function shotTiming(shots:StoryboardShot[]):ShotTiming[]{
 let cursor=0
 return shots.map(shot=>{
  const raw=readDuration(shot.durationMs),valid=isValidDuration(raw),duration=valid?raw:0
  const timing={startMs:cursor,endMs:cursor+duration,durationMs:duration,valid}
  cursor=timing.endMs
  return timing
})
}

export function totalDurationMs(shots:StoryboardShot[]):number{
 return shots.reduce((sum,shot)=>sum+durationMs(shot),0)
}

/** 生成满足 N24 合同且未占用的镜号；已有镜号不改写，只按去首尾空白后的语义避让。 */
export function uniqueShotId(shots:StoryboardShot[],base:string):string{
 const used=new Set(shots.map(shot=>readText(shot,'id').trim()))
 const id=base.trim()||'S01'
 if(isValidShotId(id)&&!used.has(id))return id
 const match=/^(.*?)(\d+)$/.exec(id)
 if(match&&isValidShotId(match[1]||'S')){
  const prefix=match[1],width=match[2].length
  let number=BigInt(match[2])
  const limit=used.size+2
  for(let attempt=0;attempt<limit;attempt++){
   number+=1n
   const candidate=prefix+number.toString().padStart(width,'0')
   if(!isValidShotId(candidate))break
   if(!used.has(candidate))return candidate
  }
 }
 const stem=id.replace(/[^\p{L}\p{N}_.-]/gu,'')||'S'
 const limit=used.size+2
 for(let number=2;number<limit+2;number++){
  const suffix='_'+number
  const maxStem=100-Array.from(suffix).length
  const candidate=Array.from(stem).slice(0,maxStem).join('')+suffix
  if(isValidShotId(candidate)&&!used.has(candidate))return candidate
 }
 throw new Error('无法生成唯一镜号')
}

/** 拆镜保留原 ID、表演和提示词；旧接点交给后镜，新镜不复制表演/提示/导出记录。 */
export function splitShot(shots:StoryboardShot[],index:number):ShotChange|undefined{
 const shot=shots[index]
 if(!shot)return undefined
 const duration=durationMs(shot)
 if(!isValidDuration(duration)||duration<2)return undefined
 const first=Math.floor(duration/2),second=duration-first
 const base=readText(shot,'id')||`S${String(index+1).padStart(2,'0')}`
 const front:StoryboardShot={...shot,durationMs:first,transition:''}
 const back:StoryboardShot={
  id:uniqueShotId(shots,base),
  action:'',
  framing:readText(shot,'framing'),
  durationMs:second,
  source:readText(shot,'source'),
  transition:readText(shot,'transition'),
  dialogue:[]
 }
 const next=shots.slice()
 next.splice(index,1,front,back)
 return {shots:next,index:index+1}
}

/** 新镜只创建当前合同字段，不继承历史导出时间戳、采用记录或整段提示词。 */
export function insertShot(shots:StoryboardShot[],index:number,preferred='S01'):ShotChange{
 const position=index<0?0:Math.min(index+1,shots.length)
 const shot:StoryboardShot={id:uniqueShotId(shots,preferred),action:'',framing:'',durationMs:1000,source:'',transition:'',dialogue:[]}
 const next=shots.slice()
 next.splice(position,0,shot)
 return {shots:next,index:position}
}

export function moveShot(shots:StoryboardShot[],index:number,delta:number):ShotChange|undefined{
 const target=index+delta
 if(!shots[index]||target<0||target>=shots.length)return undefined
 const next=shots.slice()
 const [shot]=next.splice(index,1)
 next.splice(target,0,shot)
 return {shots:next,index:target}
}

export function removeShot(shots:StoryboardShot[],index:number):ShotChange|undefined{
 if(!shots[index])return undefined
 const next=shots.slice()
 next.splice(index,1)
 return {shots:next,index:Math.min(index,next.length-1)}
}

export function hasDialogueField(shot:StoryboardShot):boolean{
 return Object.prototype.hasOwnProperty.call(shot,'dialogue')
}

export function shotDialogue(shot:StoryboardShot):StoryboardDialogue[]{
 return Array.isArray(shot.dialogue)?shot.dialogue as StoryboardDialogue[]:[]
}

export function dialogueInvalid(shot:StoryboardShot):boolean{
 if(!hasDialogueField(shot))return false
 return !Array.isArray(shot.dialogue)||shot.dialogue.some(entry=>!entry||typeof entry!=='object'||Array.isArray(entry))
}

export function hasPerformanceField(shot:StoryboardShot):boolean{
 return Object.prototype.hasOwnProperty.call(shot,'performance')
}

export function shotPerformance(shot:StoryboardShot):PerformanceEntry[]{
 return Array.isArray(shot.performance)?shot.performance as PerformanceEntry[]:[]
}

export function performanceInvalid(shot:StoryboardShot):boolean{
 if(!hasPerformanceField(shot))return false
 return !Array.isArray(shot.performance)||shot.performance.some(entry=>!entry||typeof entry!=='object'||Array.isArray(entry))
}
