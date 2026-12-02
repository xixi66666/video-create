import type {MediaQualityReport} from './media-quality'

export interface ReviewLine {startSeconds:number;endSeconds:number;expected:string;heard:string;checked:boolean}
export interface ReviewRecord {
  status:'PENDING'|'REWORK'|'CONFIRMED'|'STALE';report:MediaQualityReport;context:Record<string,unknown>;note?:string;
  measuredAt:string;reviewedAt?:string;checked?:boolean;lines?:ReviewLine[];noVisibleDialogue?:boolean;
  externalCutReviewed?:boolean;tailReviewed?:boolean;referenceAssetId?:string
}
export interface TimelineShot {
  id:string;shotId?:string;title:string;motionIntent?:string;desiredStartMs?:number;desiredEndMs?:number;
  segments:{id:string;active:boolean;assetId?:string;fileRef?:string;mediaKind?:string;reason:string;trackId:string;targetStartMs:number;targetEndMs:number;sourceInMs?:number;sourceOutMs?:number}[];
  gaps?:{startMs:number;endMs:number}[]
}
export interface ReviewTimeline {sourceNode:string;shots:TimelineShot[]}

export function speechText(text:string,variants?:Record<string,string>){const cleaned=text.normalize('NFKC').replace(/[\p{P}\p{Z}\s]+/gu,'').toLowerCase();return variants?Array.from(cleaned,c=>variants[c]??c).join(''):cleaned}

export function initialLines(report:MediaQualityReport,script:string):ReviewLine[] {
  const expected=script.split(/\r?\n/).map(line=>line.trim()).filter(Boolean)
  const segments=report.speechSegments??[]
  // 仅在两侧句数相同时预配。识别漏句时保留完整原稿，等待按实际位置拆分。
  if(segments.length&&expected.length===segments.length)return segments.map((s,i)=>({...s,expected:expected[i],heard:s.text,checked:false}))
  if(!expected.length&&segments.length)return segments.map(s=>({...s,expected:'',heard:s.text,checked:false}))
  if(expected.length<=1)return [{startSeconds:0,endSeconds:report.durationSeconds??0,expected:expected[0]??'',heard:segments.map(s=>s.text).join(''),checked:false}]
  // 句数不同只预配能顺序定位的原句。缺句保持无时标，要求操作者复听补齐。
  let cursor=0
  return expected.map(text=>{
    const match=segments.findIndex((s,i)=>i>=cursor&&speechText(s.text,report.speechVariants)===speechText(text,report.speechVariants))
    if(match<0)return {startSeconds:0,endSeconds:0,expected:text,heard:'',checked:false}
    cursor=match+1
    const s=segments[match]
    return {startSeconds:s.startSeconds,endSeconds:s.endSeconds,expected:text,heard:s.text,checked:false}
  })
}

export function lineDifference(line:ReviewLine,variants?:Record<string,string>){
  const expected=Array.from(speechText(line.expected,variants)),heard=Array.from(speechText(line.heard,variants))
  if(!expected.length||!heard.length)return '待补原稿或实听转写'
  let first=0
  while(first<expected.length && first<heard.length && expected[first]===heard[first])first++
  if(first===expected.length&&first===heard.length)return '文字一致，发音和语气待试听确认'
  return '首处差异 · 原稿「'+(expected.slice(first,first+6).join('')||'句末')+'」 / 转写「'+(heard.slice(first,first+6).join('')||'句末')+'」'
}
