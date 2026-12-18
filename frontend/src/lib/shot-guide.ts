import type {VisualBatch,VisualCandidate,VisualGuide} from './visual-candidates.ts'

export const H3_FPS=24
export const tailClipOptions=[5,22,39] as const
export type TailClipFrames=typeof tailClipOptions[number]
export const guideKindNames:Record<string,string>={IMAGE:'定帧 IMAGE',TAIL:'上镜尾段 TAIL',AUDIO:'音频 AUDIO'}
export const MAX_GUIDES=9

export interface GuideDraft {kind:'IMAGE'|'TAIL'|'AUDIO';candidateId?:string;assetId?:string;frameIndex:number;clipFrames?:TailClipFrames}

export function isTailClipFrames(value:unknown):value is TailClipFrames {return typeof value==='number'&&(tailClipOptions as readonly number[]).includes(value)}

export function framesToSeconds(frames:number,fps=H3_FPS){return frames/fps}

export function secondsToFrames(seconds:number,fps=H3_FPS){
 if(!Number.isFinite(seconds)||seconds<0)return 0
 return Math.round(seconds*fps)
}

export function formatSeconds(value:number,digits=3){
 if(!Number.isFinite(value))return '0'
 return value.toFixed(digits).replace(/\.?0+$/,'')||'0'
}

export function formatFrameTime(frames:number,fps=H3_FPS){
 return `第 ${frames} 帧（${formatSeconds(framesToSeconds(frames,fps))} 秒）`
}

export function tailClipLabel(frames:TailClipFrames,fps=H3_FPS){
 return `${frames} 帧（${formatSeconds(framesToSeconds(frames,fps))} 秒）`
}

export function tailGuideEndFrame(guide:Pick<GuideDraft,'frameIndex'|'clipFrames'>){
 return guide.frameIndex+(guide.clipFrames??0)
}

export function frameOptionLabels(options:number[]|undefined,fps=H3_FPS){
 return (options??[]).map(frames=>`${frames} 帧 / ${formatSeconds(framesToSeconds(frames,fps))} 秒`)
}

export function pickTemplateFrameOption(options:number[]|undefined,targetMs:number,fps=H3_FPS){
 if(!options?.length)return undefined
 const sorted=[...options].sort((a,b)=>a-b)
 if(!Number.isFinite(targetMs)||targetMs<=0)return sorted[0]
 const needed=targetMs/1000*fps
 return sorted.find(frames=>frames>=needed)??sorted[sorted.length-1]
}

export function templateMaxDurationMs(options:number[]|undefined,fps=H3_FPS){
 if(!options?.length)return undefined
 return Math.max(...options)/fps*1000
}

export function audioOverrunWarning(input:{audioDurationMs:number;startFrame:number;maxDurationMs?:number;clipFrames?:number;fps?:number}){
 const fps=input.fps??H3_FPS
 const startMs=input.startFrame/fps*1000
 const endMs=startMs+input.audioDurationMs
 const warnings:string[]=[]
 if(input.maxDurationMs&&input.audioDurationMs>input.maxDurationMs){
  warnings.push(`音频实测 ${formatSeconds(input.audioDurationMs/1000)} 秒，超过当前模板最长档位 ${formatSeconds(input.maxDurationMs/1000)} 秒；请缩短音轨或拆分台词。`)
 }
 if(input.clipFrames){
  const endFrame=Math.ceil(endMs*fps/1000)
  if(endFrame>input.clipFrames)warnings.push(`音频从${formatFrameTime(input.startFrame,fps)}开始，结尾第 ${endFrame} 帧超过当前片段 ${input.clipFrames} 帧。`)
 }
 return warnings
}

export type GuideTrack='VISUAL'|'AUDIO'
export interface GuideFrameRange {track:GuideTrack;startFrame:number;endFrame:number}

export function guideTrack(kind:string):GuideTrack {return kind==='AUDIO'?'AUDIO':'VISUAL'}

export function guideFrameRange(draft:Pick<GuideDraft,'kind'|'frameIndex'|'clipFrames'>):GuideFrameRange {
 const track=guideTrack(draft.kind)
 const frames=draft.kind==='TAIL'&&isTailClipFrames(draft.clipFrames)?draft.clipFrames:1
 const startFrame=Number.isFinite(draft.frameIndex)?Math.max(0,Math.trunc(draft.frameIndex)):0
 return {track,startFrame,endFrame:startFrame+frames}
}

export function guidesConflict(a:Pick<GuideDraft,'kind'|'frameIndex'|'clipFrames'>,b:Pick<GuideDraft,'kind'|'frameIndex'|'clipFrames'>){
 const first=guideFrameRange(a),second=guideFrameRange(b)
 return first.track===second.track&&first.startFrame<second.endFrame&&second.startFrame<first.endFrame
}

export function guideDraftKey(draft:Pick<GuideDraft,'kind'|'frameIndex'|'clipFrames'>){
 const range=guideFrameRange(draft)
 return `${range.track}:${range.startFrame}-${range.endFrame}`
}

export function validateGuideDraft(draft:GuideDraft,input:{candidates:VisualCandidate[];audioAssetIds:Set<string>;fps?:number;maxFrames?:number}):string {
 const fps=input.fps??H3_FPS
 if(!['IMAGE','TAIL','AUDIO'].includes(draft.kind))return '引导类型无效'
 if(typeof draft.frameIndex!=='number'||!Number.isSafeInteger(draft.frameIndex)||draft.frameIndex<0)return `引导帧须为不小于 0 的整数（${fps}fps）`
 const maxFrames=input.maxFrames&&input.maxFrames>0?input.maxFrames:undefined
 if(draft.kind==='AUDIO'){
  if(!draft.assetId||!input.audioAssetIds.has(draft.assetId))return '请选择本作品配音工作台已选定的 MiMo 音轨'
  if(maxFrames&&draft.frameIndex>=maxFrames)return `引导帧超出当前所选模板档位（${maxFrames} 帧）`
  return ''
 }
 const candidate=input.candidates.find(item=>item.id===draft.candidateId)
 if(!candidate||candidate.status==='REJECTED')return '请选择本作品未淘汰的候选素材'
 if(draft.kind==='IMAGE'&&candidate.mediaKind!=='IMAGE')return '定帧 IMAGE 引导需要图片候选'
 if(draft.kind==='TAIL'){
  if(candidate.mediaKind!=='VIDEO')return '上镜尾段 TAIL 引导需要视频候选'
  if(!isTailClipFrames(draft.clipFrames))return '尾段帧数只能为 5、22 或 39 帧'
  if(maxFrames&&draft.frameIndex+draft.clipFrames>maxFrames)return `上镜尾段超出当前所选模板档位（${maxFrames} 帧）`
 }else if(maxFrames&&draft.frameIndex>=maxFrames){
  return `引导帧超出当前所选模板档位（${maxFrames} 帧）`
 }
 return ''
}

export function validateGuideDrafts(drafts:GuideDraft[],input:{candidates:VisualCandidate[];audioAssetIds:Set<string>;fps?:number;maxFrames?:number}){
 if(drafts.length>MAX_GUIDES)return [`时间轴引导最多 ${MAX_GUIDES} 条`]
 const valid:{index:number;draft:GuideDraft}[]=[];const errors:string[]=[]
 for(const [index,draft] of drafts.entries()){
  const error=validateGuideDraft(draft,input)
  if(error){errors.push(`第 ${index+1} 条引导：${error}`);continue}
  valid.push({index,draft})
 }
 for(let i=0;i<valid.length;i++)for(let j=i+1;j<valid.length;j++){
  if(guidesConflict(valid[i].draft,valid[j].draft))errors.push(`第 ${valid[j].index+1} 条引导：与第 ${valid[i].index+1} 条引导在同一轨道的时间帧区间重叠`)
 }
 return errors
}

export function guidesFromBatch(batch:VisualBatch|undefined):GuideDraft[] {
 return (batch?.guides??[]).map(guide=>guide.kind==='AUDIO'
  ?{kind:'AUDIO',assetId:guide.assetId,frameIndex:guide.frameIndex}
  :{kind:guide.kind,candidateId:guide.candidateId,frameIndex:guide.frameIndex,...(guide.kind==='TAIL'?{clipFrames:guide.clipFrames}: {})})
}

export function guideInputPayload(drafts:GuideDraft[]){
 return drafts.map(draft=>draft.kind==='AUDIO'
  ?{kind:'AUDIO' as const,assetId:draft.assetId??'',frameIndex:draft.frameIndex}
  :draft.kind==='TAIL'
   ?{kind:'TAIL' as const,candidateId:draft.candidateId??'',frameIndex:draft.frameIndex,clipFrames:draft.clipFrames}
   :{kind:'IMAGE' as const,candidateId:draft.candidateId??'',frameIndex:draft.frameIndex})
}

export function frozenGuideSummary(guide:VisualGuide|undefined,names:Record<string,string>,fps=H3_FPS){
 if(!guide)return ''
 if(guide.kind==='AUDIO')return `AUDIO · 音轨 ${names[guide.assetId]??guide.assetId} · ${formatFrameTime(guide.frameIndex,fps)} · 哈希 ${guide.sha256.slice(0,12)}…`
 const name=names[guide.candidateId]??guide.candidateId
 if(guide.kind==='TAIL')return `TAIL · ${name} · ${formatFrameTime(guide.frameIndex,fps)} · 末尾连续 ${tailClipLabel(guide.clipFrames,fps)} · 哈希 ${guide.sha256.slice(0,12)}…`
 return `IMAGE · ${name} · ${formatFrameTime(guide.frameIndex,fps)} · 哈希 ${guide.sha256.slice(0,12)}…`
}

export type {VisualGuide}
