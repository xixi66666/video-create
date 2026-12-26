import type {VisualBatch,VisualCandidate,VisualCharacter,VisualWorkbench} from './visual-candidates.ts'
import type {CharacterView} from './visual-character.ts'

export const h3Roles=['CHARACTER','SCENE','CAMERA','STYLE','GENERAL'] as const
export type H3Role=typeof h3Roles[number]
export const h3RoleNames:Record<H3Role,string>={CHARACTER:'角色参考',SCENE:'场景参考',CAMERA:'目标机位参考',STYLE:'风格参考',GENERAL:'一般参考'}
export const h3RoleScopes:Record<H3Role,string>={
 CHARACTER:'只约束指定角色的外观与服装；多个角色各用一条并绑定各自角色视图，不混用身份。',
 SCENE:'只参考空间布局、固定道具与环境光色；不锁定机位、景别或透视。',
 CAMERA:'只参考目标机位的构图、景别、透视与镜头朝向；不替换人物身份或服装；每批最多 1 张。',
 STYLE:'参考色调、光线与画面质感。',
 GENERAL:'其他辅助参考，作用较宽泛；分工明确时优先用角色、场景或目标机位。',
}
export const MAX_IMAGE_REFERENCES=9
export const MAX_VIDEO_REFERENCES=3
export const MAX_AUDIO_REFERENCES=3
export const audioAssetTypes=['audio/wav','audio/x-wav','audio/mpeg','audio/flac']
export const MIMO_SOURCE_PREFIX='MiMo 配音 '

export interface ImageReferenceDraft {candidateId:string;role:H3Role;characterId?:string;view?:CharacterView}
export interface VideoReferenceDraft {candidateId:string}
export interface AudioReferenceDraft {assetId:string}

export function isH3Role(value:unknown):value is H3Role {return typeof value==='string'&&(h3Roles as readonly string[]).includes(value)}
export function h3RoleLabel(role:string){return isH3Role(role)?h3RoleNames[role]:role}
export function h3RoleScope(role:string){return isH3Role(role)?h3RoleScopes[role]:''}

export type H3ReferenceMode='STANDARD'|'DUAL'|'SCENE_CAMERA'
export function h3ReferenceMode(references:{role:string}[]|undefined):H3ReferenceMode {
 const roles=new Set((references??[]).map(item=>item.role))
 if(roles.has('SCENE')&&roles.has('CAMERA'))return 'SCENE_CAMERA'
 if(roles.has('CHARACTER')&&roles.has('CAMERA')&&!roles.has('SCENE'))return 'DUAL'
 return 'STANDARD'
}

export function validateH3ImageReferenceDrafts(drafts:ImageReferenceDraft[],input:{maxImages?:number;candidateIds?:Set<string>}={}){
 const errors:string[]=[],maxImages=input.maxImages??MAX_IMAGE_REFERENCES
 if(drafts.length>maxImages)errors.push(`图片参考最多 ${maxImages} 条`)
 let cameras=0
 for(const [index,draft] of drafts.entries()){
  const label=`第 ${index+1} 条图片参考`
  if(!isH3Role(draft.role)){errors.push(`${label}用途无效`);continue}
  if(!draft.candidateId||(input.candidateIds&&!input.candidateIds.has(draft.candidateId)))errors.push(`${label}缺少本作品未淘汰的图片候选`)
  if(draft.role==='CAMERA')cameras++
  const hasCharacter=!!draft.characterId,hasView=!!draft.view
  if(draft.role!=='CHARACTER'&&(hasCharacter||hasView))errors.push(`${label}只有角色参考可以绑定角色视图`)
  else if(draft.role==='CHARACTER'&&hasCharacter!==hasView)errors.push(`${label}角色参考须同时指定角色和视图`)
 }
 if(cameras>1)errors.push('目标机位参考每批最多 1 张')
 return errors
}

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
