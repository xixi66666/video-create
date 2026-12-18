import type {VisualBatch,VisualCandidate,VisualCharacter,VisualWorkbench} from './visual-candidates.ts'
import type {CharacterView} from './visual-character.ts'

export const h3Roles=['CHARACTER','STYLE','GENERAL'] as const
export type H3Role=typeof h3Roles[number]
export const h3RoleNames:Record<H3Role,string>={CHARACTER:'角色参考',STYLE:'风格参考',GENERAL:'场景 / 一般参考'}
export const MAX_IMAGE_REFERENCES=9
export const MAX_VIDEO_REFERENCES=3
export const MAX_AUDIO_REFERENCES=3
export const audioAssetTypes=['audio/wav','audio/x-wav','audio/mpeg','audio/flac']
export const MIMO_SOURCE_PREFIX='MiMo 配音 '

export interface ImageReferenceDraft {candidateId:string;role:H3Role;characterId?:string;view?:CharacterView}
export interface VideoReferenceDraft {candidateId:string}
export interface AudioReferenceDraft {assetId:string}

export function isH3Role(value:unknown):value is H3Role {return typeof value==='string'&&(h3Roles as readonly string[]).includes(value)}

export function isMimoTrackAsset(asset:{projectId:string;type:string;source:string},projectId:string){
 return asset.projectId===projectId&&audioAssetTypes.includes(asset.type)&&asset.source.startsWith(MIMO_SOURCE_PREFIX)
}

export function projectImageCandidates(workbench:VisualWorkbench){
 return workbench.candidates.filter(candidate=>candidate.mediaKind==='IMAGE'&&candidate.status!=='REJECTED')
}

export function projectVideoCandidates(workbench:VisualWorkbench){
 return workbench.candidates.filter(candidate=>candidate.mediaKind==='VIDEO'&&candidate.status!=='REJECTED')
}

export function mimoAudioAssets<T extends {projectId:string;type:string;source:string}>(assets:T[],projectId:string){
 return assets.filter(asset=>isMimoTrackAsset(asset,projectId))
}

export function imageReferencePayload(drafts:ImageReferenceDraft[]){
 return drafts.map(draft=>({candidateId:draft.candidateId,role:draft.role,...(draft.role==='CHARACTER'&&draft.characterId&&draft.view?{characterId:draft.characterId,view:draft.view}:{})}))
}

export function videoReferencePayload(drafts:VideoReferenceDraft[]){
 return drafts.map(draft=>({candidateId:draft.candidateId}))
}

export function audioReferencePayload(drafts:AudioReferenceDraft[]){
 return drafts.map(draft=>({assetId:draft.assetId}))
}

export function imageDraftsFromBatch(batch:VisualBatch|undefined):ImageReferenceDraft[] {
 return (batch?.references??[]).map(ref=>{
  const role=isH3Role(ref.role)?ref.role:'GENERAL'
  const paired=role==='CHARACTER'&&!!ref.characterId&&!!ref.view
  return {candidateId:ref.candidateId,role,...(paired?{characterId:ref.characterId,view:ref.view}:{})}
 })
}

export function videoDraftsFromBatch(batch:VisualBatch|undefined):VideoReferenceDraft[] {
 return (batch?.videoReferences??[]).map(ref=>({candidateId:ref.candidateId}))
}

export function audioDraftsFromBatch(batch:VisualBatch|undefined):AudioReferenceDraft[] {
 return (batch?.audioReferences??[]).map(ref=>({assetId:ref.assetId}))
}

export function moveItem<T>(items:T[],index:number,delta:number){
 const target=index+delta
 if(index<0||index>=items.length||target<0||target>=items.length)return items
 const next=[...items]
 const [item]=next.splice(index,1)
 next.splice(target,0,item)
 return next
}

export function characterViewReference(character:VisualCharacter,view:CharacterView){
 const candidateId=character.views[view]
 return candidateId?{candidateId,role:'CHARACTER' as const,characterId:character.id,view}:undefined
}

export function referenceTag(prefix:'Picture'|'Video'|'Audio',index:number){
 return `<${prefix} ${index}>`
}
