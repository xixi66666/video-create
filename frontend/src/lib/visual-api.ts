import type {MediaKind,VisualBatch} from './visual-candidates'

export interface MediaApiProfile {
  id:string
  name:string
  protocol:string
  remoteModelId:string
  provider?:'MEDIA_API'|'SELF_HOSTED_LTX'
  pipelineModule?:string
  pipelineVersion?:string
  pipelineMode?:string
  frameRate?:number
  readiness?:string
  mediaKind:MediaKind
  maxCount:number
  supportsSeed:boolean
  supportsCancel:boolean
  maxPromptChars:number
  maxReferenceBytes:number
  referenceRoles:string[]
  durationSeconds:number[]
  aspectRatios:string[]
  maxCentsPerSecond:number
}

export interface VisualReadiness {
  online:boolean
  message:string
  supportsSeed?:boolean
  profiles?:MediaApiProfile[]
}

export function usesMediaApi(batch?:VisualBatch) {
  return batch?.generationSource === 'MEDIA_API' || batch?.generationSource === 'SELF_HOSTED_LTX'
}

export function usesCloudMediaApi(batch?:VisualBatch) {
  return batch?.generationSource === 'MEDIA_API'
}

export function usesLtx(batch?:VisualBatch) {
  return batch?.generationSource === 'SELF_HOSTED_LTX'
}

export class VisualApiError extends Error {
  constructor(message:string, readonly status:number) {
    super(message)
  }
}

export async function visualApi<T>(path:string, body?:object):Promise<T> {
  const response = await fetch('/api/v1/visual-jobs'+path, {
    method:body?'POST':'GET',
    headers:body?{'Content-Type':'application/json'}:undefined,
    body:body?JSON.stringify(body):undefined,
    signal:AbortSignal.timeout(15000),
  })
  const result = await response.json()
  if (!response.ok) throw new VisualApiError(result.message??'生成任务请求失败',response.status)
  return result.data
}
