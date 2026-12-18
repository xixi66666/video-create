import type {ComfyTemplate} from './comfy-api.ts'

export interface H3TemplateLimits {maxImageReferences:number;maxVideoReferences:number;maxAudioReferences:number;supportsGuides:boolean;fps:number;frameOptions:number[]}

export function isH3Template(template?:ComfyTemplate){
 return !!template&&(template.supportsGuides===true||template.maxImageReferences!==undefined||template.maxVideoReferences!==undefined||template.maxAudioReferences!==undefined)
}

export function h3TemplateLimits(template?:ComfyTemplate):H3TemplateLimits {
 return {
  maxImageReferences:template?.maxImageReferences??9,
  maxVideoReferences:template?.maxVideoReferences??3,
  maxAudioReferences:template?.maxAudioReferences??3,
  supportsGuides:template?.supportsGuides===true,
  fps:template?.fps&&template.fps>0?template.fps:24,
  frameOptions:Array.isArray(template?.frameOptions)?template.frameOptions.filter(value=>Number.isSafeInteger(value)&&value>0):[],
 }
}

export function templateAvailable(template:ComfyTemplate|undefined,readiness:{online:boolean;onDemand?:boolean}){
 return readiness.online?!!template?.ready:!!readiness.onDemand&&!!template?.startable
}
