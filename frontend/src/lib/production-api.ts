export interface ToolReadiness {
  huobaoExpectedVersion:string
  kitsuExpectedVersion:string
  zouExpectedVersion:string
  ltxExpectedVersion:string
  huobao:{configured:boolean;online:boolean;uiBase?:string;reportedVersion?:string;message:string}
  kitsu:{configured:boolean;online:boolean;uiBase?:string;zouVersion?:string;message:string}
  ltx:{online:boolean;message:string;profiles?:unknown[]}
}

export interface ToolBinding {
  huobao?:{dramaId:string;episodeId:string;episodeNumber?:string;episodeTitle?:string;shots?:Record<string,{storyboardId:string;storyboardNumber:number;durationMs:number}>}
  kitsu?:{projectId:string;shotId:string;taskId:string;taskStatusId?:string;episodeId?:string;localShotId?:string;bindings?:Array<{projectId:string;shotId:string;taskId:string;taskStatusId?:string;episodeId?:string;localShotId?:string}>;reviews?:ReviewRecord[]}
}

export interface KitsuPreviewAnnotation {
  id?:string
  note?:string
  text?:string
  label?:string
  time?:number
  [key:string]:unknown
}

export interface KitsuPreview {
  id?:string
  revision?:number
  annotations?:KitsuPreviewAnnotation[]
}

export interface KitsuReadbackComment {
  id?:string
  text?:string
  comment?:string
  created_at?:string
  previews?:KitsuPreview[]
  [key:string]:unknown
}

export interface KitsuReviewReadback {
  task?:{task_status_id?:string;[key:string]:unknown}
  versionComments?:KitsuReadbackComment[]
  generalComments?:KitsuReadbackComment[]
  otherVersionComments?:KitsuReadbackComment[]
  comments?:KitsuReadbackComment[]
  previewRevision?:number
  annotations?:KitsuPreviewAnnotation[]
  error?:string
  [key:string]:unknown
}

export interface ReviewRecord {
  id:string
  kind:'CANDIDATE'|'ASSET'
  nodeId:string
  sourceId:string
  shotId:string
  taskId:string
  taskStatusId?:string
  assetSha256:string
  commentId?:string
  previewId?:string
  state:string
  reused?:boolean
  previewStatus?:string
  error?:string
  readback?:KitsuReviewReadback
}

export interface KitsuProject {id:string;name:string}
export interface KitsuShot {id:string;name:string;episode_id?:string}
export interface KitsuTask {id:string;name?:string;task_status_id?:string;task_type_id?:string}
export interface KitsuStatus {id:string;name:string;short_name?:string}

export class ToolApiError extends Error {
  constructor(message:string, readonly status:number){super(message)}
}

async function call<T>(path:string, body?:object):Promise<T>{
  const response=await fetch('/api/v1/production-tools'+path,{
    method:body?'POST':'GET',
    headers:body?{'Content-Type':'application/json'}:undefined,
    body:body?JSON.stringify(body):undefined,
    signal:AbortSignal.timeout(30000),
  })
  const result=await response.json().catch(()=>({message:'制作工具响应无法解析'}))
  if(!response.ok)throw new ToolApiError(result.message??'制作工具请求失败',response.status)
  return result.data
}

export const productionApi={
  readiness:()=>call<ToolReadiness>('/readiness'),
  bindings:(projectId:string)=>call<ToolBinding>('/bindings?projectId='+encodeURIComponent(projectId)),
  huobaoDramas:()=>call<Array<{id:number;title:string;episodes?:Array<{id:number;episode_number:number;title:string}>}>>('/huobao/dramas'),
  huobaoEpisodes:(dramaId:string)=>call<Array<{id:number;episode_number:number;title:string}>>('/huobao/episodes?dramaId='+encodeURIComponent(dramaId)),
  huobaoStoryboards:(projectId:string)=>call<{dramaId:string;episodeId:string;storyboards:Array<Record<string,unknown>>;characters:Array<Record<string,unknown>>;scenes:Array<Record<string,unknown>>;props:Array<Record<string,unknown>>}>('/huobao/storyboards?projectId='+encodeURIComponent(projectId)),
  huobaoBind:(body:object)=>call<unknown>('/huobao/bind',body),
  huobaoPush:(body:object)=>call<unknown>('/huobao/push',body),
  huobaoDiff:(projectId:string)=>call<Record<string,unknown>>('/huobao/diff',{projectId}),
  huobaoApply:(body:object)=>call<unknown>('/huobao/apply',body),
  huobaoImport:(body:object)=>call<unknown>('/huobao/import-video',body),
  kitsuProjects:()=>call<KitsuProject[]>('/kitsu/projects'),
  kitsuShots:(projectId:string)=>call<KitsuShot[]>('/kitsu/shots?projectId='+encodeURIComponent(projectId)),
  kitsuTasks:(projectId:string,entityId:string)=>call<KitsuTask[]>('/kitsu/tasks?projectId='+encodeURIComponent(projectId)+'&entityId='+encodeURIComponent(entityId)),
  kitsuStatuses:()=>call<KitsuStatus[]>('/kitsu/statuses'),
  kitsuBind:(body:object)=>call<unknown>('/kitsu/bind',body),
  kitsuSend:(body:object)=>call<ReviewRecord>('/kitsu/send',body),
  kitsuRetry:(body:object)=>call<ReviewRecord>('/kitsu/retry',body),
  kitsuRefresh:(body:object)=>call<{reviews:ReviewRecord[]}>('/kitsu/refresh',body),
  kitsuReviews:(projectId:string)=>call<{binding?:Record<string,unknown>;reviews?:ReviewRecord[]}>('/kitsu/reviews?projectId='+encodeURIComponent(projectId)),
}
