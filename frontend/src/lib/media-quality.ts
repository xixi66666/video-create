interface Interval {startSeconds:number;endSeconds:number}

export interface MediaQualityReport {
 mediaType?:string
 picture?:{YMIN:number;YAVG:number;YMAX:number;flag:string}
 speechVariants?:Record<string,string>
 speechEngine?:string
 speechWords?:{text:string;startSeconds:number;endSeconds:number}[]
 speechStatus?:string
 speechSegments?:{text:string;startSeconds:number;endSeconds:number;confidence?:number}[]
 assetId:string
 sha256:string
 durationSeconds?:number
 scanLimitSeconds:number
 scanComplete:boolean
 pictureScan:boolean
 video?:{width:number;height:number;codec_name:string;avg_frame_rate?:string}
 audio?:{codec_name:string;sample_rate?:string;channels?:number}
 freeze?:Interval[]
 freezeOpenEnded?:boolean
 black?:Interval[]
 silence?:Interval[]
 integratedLufs?:number
 truePeakDbtp?:number
 motionWindows?:{startSeconds:number;meanLumaDifference:number}[]
}

export const mediaQualityNodes=['N28','N36','N37','N41']

export function supportsQuality(nodeId:string,type:string){
 const audio=['audio/wav','audio/x-wav','audio/mpeg','audio/mp4','audio/ogg','audio/flac'].includes(type)
 const video=['video/mp4','video/webm'].includes(type)
 const image=['image/png','image/jpeg','image/webp'].includes(type)
 if(nodeId==='N28')return audio
 if(nodeId==='N36')return image||video
 if(nodeId==='N37'||nodeId==='N41')return video
 return image||video||audio
}

export async function measureMedia(projectId:string,assetId:string):Promise<MediaQualityReport>{
 const query=new URLSearchParams({projectId,assetId})
 const response=await fetch('/api/v1/media-quality?'+query,{method:'POST',signal:AbortSignal.timeout(115000)})
 const result=await response.json()
 if(!response.ok)throw new Error(result.message??'媒体测量失败')
 return result.data
}
