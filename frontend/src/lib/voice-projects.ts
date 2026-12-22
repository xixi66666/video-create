export interface VoiceScriptLine {speaker:string;text:string}
export const MAX_VOICE_PROJECT_LINES=100
export const MAX_VOICE_LINE_TEXT=1000
export const MAX_VOICE_SCRIPT_TOTAL=12000
export const MAX_VOICE_PROJECT_TITLE=100
export const MAX_VOICE_PROJECT_NOTE=10000

const SPOKEN_LINE=/^([^：:]{1,100})[：:]\s*(.+)$/

/** 解析项目台词：每行“说话人：台词”，无前缀行按旁白，空行忽略。 */
export function parseVoiceScript(script:string):VoiceScriptLine[]{
 const lines:VoiceScriptLine[]=[]
 for(const raw of String(script??'').split(/\r?\n/)){
  const line=raw.trim()
  if(!line)continue
  const match=line.match(SPOKEN_LINE)
  lines.push(match?{speaker:match[1].trim(),text:match[2].trim()}:{speaker:'旁白',text:line})
 }
 return lines
}

/** 与后端一致的台词校验规则：最多 100 句、每句正文 1–1000 字、总正文不超过 12000 字。 */
export function validateVoiceScript(script:string):VoiceScriptLine[]{
 const lines=parseVoiceScript(script)
 if(lines.length>MAX_VOICE_PROJECT_LINES)throw new Error('配音台词最多 100 句')
 let total=0
 lines.forEach((line,index)=>{
  const position=index+1
  if(!line.speaker||line.speaker.length>100)throw new Error(`第 ${position} 句说话人须为 1–100 字`)
  if(!line.text)throw new Error(`第 ${position} 句台词不能为空`)
  if(line.text.length>MAX_VOICE_LINE_TEXT)throw new Error(`第 ${position} 句台词不能超过 1000 字`)
  total+=line.text.length
  if(total>MAX_VOICE_SCRIPT_TOTAL)throw new Error('配音台词总字数不能超过 12000 字')
 })
 return lines
}
