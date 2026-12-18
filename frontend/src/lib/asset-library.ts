import type {Asset,AssetRightsStatus,Project} from './domain.ts'

export type RightsStatus=AssetRightsStatus
export type AssetTypeFilter='ALL'|'IMAGE'|'VIDEO'|'AUDIO'|'DOCUMENT'
export type AssetTypeKind=Exclude<AssetTypeFilter,'ALL'>
export type RightsFilter='ALL'|RightsStatus

export interface AssetMetadata {tags:string[];rightsStatus:RightsStatus;rightsNote:string}
export interface AssetMetadataPayload {assetId:string;tags:string[];rightsStatus:RightsStatus;rightsNote:string}
export interface ReuseAssetPayload {assetId:string;projectId:string}
export interface AssetMetadataDraft {tagsText?:string;tags?:string[];rightsStatus:string;rightsNote?:string}
export interface AssetFilters {keyword?:string;type?:AssetTypeFilter;tag?:string;rights?:RightsFilter}
export interface LibraryFolder {id:string;title:string;assets:Asset[]}

export const RIGHTS_STATUSES:RightsStatus[]=['PENDING','APPROVED','RESTRICTED']
export const rightsStatusNames:Record<RightsStatus,string>={PENDING:'待核查',APPROVED:'已授权',RESTRICTED:'限制使用'}
export const rightsStatusDescriptions:Record<RightsStatus,string>={
 PENDING:'尚未完成授权核查；旧素材默认处于此状态。',
 APPROVED:'已填写授权用途说明。本工作区的已授权仅表示允许跨作品复用素材原件，不等于声音克隆、对外授权或发布许可。',
 RESTRICTED:'授权已撤回或限制使用；阻止后续跨作品复用。',
}
export const assetTypeNames:Record<AssetTypeFilter,string>={ALL:'全部类型',IMAGE:'图片',VIDEO:'视频',AUDIO:'音频',DOCUMENT:'文档'}
export const MAX_ASSET_TAGS=50
export const MAX_ASSET_TAG_LENGTH=50
export const MAX_ASSET_RIGHTS_NOTE=2000

const RIGHTS_SET=new Set<string>(RIGHTS_STATUSES)
const EXTENSION_KINDS:Record<Exclude<AssetTypeKind,'DOCUMENT'>,string[]>={IMAGE:['png','jpg','jpeg','gif','webp','bmp','svg','avif'],VIDEO:['mp4','mov','webm','mkv','avi','m4v'],AUDIO:['mp3','wav','m4a','aac','flac','ogg']}

export function isRightsStatus(value:unknown):value is RightsStatus{return typeof value==='string'&&RIGHTS_SET.has(value)}

export function normalizeTags(input:unknown):string[]{
 if(!Array.isArray(input))return []
 const seen=new Set<string>(),tags:string[]=[]
 for(const raw of input){
  if(typeof raw!=='string')continue
  const tag=raw.trim()
  if(!tag||seen.has(tag))continue
  seen.add(tag);tags.push(tag)
 }
 return tags
}

export function parseTags(text:unknown):string[]{
 if(typeof text!=='string')return []
 return normalizeTags(text.split(/[,，、;；\n\r]+/))
}

export function assetMetadata(asset:Pick<Asset,'tags'|'rightsStatus'|'rightsNote'>):AssetMetadata{
 const status=isRightsStatus(asset.rightsStatus)?asset.rightsStatus:'PENDING'
 return {tags:normalizeTags(asset.tags),rightsStatus:status,rightsNote:typeof asset.rightsNote==='string'?asset.rightsNote.trim():''}
}

export function rightsStatusBadge(status:RightsStatus){return status==='APPROVED'?'success':status==='RESTRICTED'?'warning':'neutral'}

export function assetTypeKind(asset:Pick<Asset,'type'|'name'>):AssetTypeKind{
 const type=String(asset.type??'').toLowerCase()
 if(type.startsWith('image/'))return 'IMAGE'
 if(type.startsWith('video/'))return 'VIDEO'
 if(type.startsWith('audio/'))return 'AUDIO'
 const name=String(asset.name??'').toLowerCase(),dot=name.lastIndexOf('.')
 const extension=dot>=0?name.slice(dot+1):''
 for(const kind of ['IMAGE','VIDEO','AUDIO'] as const)if(EXTENSION_KINDS[kind].includes(extension))return kind
 return 'DOCUMENT'
}

export function matchesAssetFilters(asset:Asset,filters:AssetFilters={}):boolean{
 const meta=assetMetadata(asset)
 if(filters.type&&filters.type!=='ALL'&&assetTypeKind(asset)!==filters.type)return false
 if(filters.rights&&filters.rights!=='ALL'&&meta.rightsStatus!==filters.rights)return false
 if(filters.tag&&!meta.tags.includes(filters.tag))return false
 const keyword=String(filters.keyword??'').trim().toLowerCase()
 if(!keyword)return true
 return [asset.name,asset.source,asset.sha256??'',...meta.tags,meta.rightsNote].some(value=>String(value??'').toLowerCase().includes(keyword))
}

export function collectAssetTags(assets:Asset[]):string[]{
 const tags=new Set<string>()
 for(const asset of assets)for(const tag of assetMetadata(asset).tags)tags.add(tag)
 return [...tags].sort((a,b)=>a.localeCompare(b,'zh-CN'))
}

export function groupAssetsByProject(assets:Asset[],projects:Pick<Project,'id'|'title'>[]):LibraryFolder[]{
 const groups:LibraryFolder[]=[]
 const titles=projects.map(project=>project.title)
 const duplicate=(title:string)=>titles.filter(item=>item===title).length>1
 for(const project of projects){
  const items=assets.filter(asset=>asset.projectId===project.id)
  if(items.length)groups.push({id:project.id,title:duplicate(project.title)?`${project.title}（${project.id.split('_')[0]}）`:project.title,assets:items})
 }
 const known=new Set(projects.map(project=>project.id))
 const loose=assets.filter(asset=>!asset.projectId||!known.has(asset.projectId))
 if(loose.length)groups.push({id:'__none',title:'未关联作品',assets:loose})
 return groups
}

export function filterLibraryFolders(assets:Asset[],projects:Pick<Project,'id'|'title'>[],filters:AssetFilters={}):LibraryFolder[]{
 return groupAssetsByProject(assets.filter(asset=>matchesAssetFilters(asset,filters)),projects)
}

export function buildAssetMetadataPayload(assetId:string,input:{tags?:unknown;rightsStatus?:unknown;rightsNote?:unknown}):AssetMetadataPayload{
 if(typeof assetId!=='string'||!assetId.trim())throw new Error('缺少素材 ID')
 if(!isRightsStatus(input.rightsStatus))throw new Error('授权状态无效')
 if(input.tags!==undefined&&!Array.isArray(input.tags))throw new Error('标签格式无效')
 const tags:string[]=[],seen=new Set<string>()
 for(const raw of Array.isArray(input.tags)?input.tags:[]){
  if(typeof raw!=='string')throw new Error('标签格式无效')
  const tag=raw.trim()
  if(!tag||seen.has(tag))continue
  if(tag.length>MAX_ASSET_TAG_LENGTH)throw new Error(`单个标签不超过 ${MAX_ASSET_TAG_LENGTH} 个字符`)
  seen.add(tag);tags.push(tag)
 }
 if(tags.length>MAX_ASSET_TAGS)throw new Error(`最多填写 ${MAX_ASSET_TAGS} 个标签`)
 if(input.rightsNote!==undefined&&input.rightsNote!==null&&typeof input.rightsNote!=='string')throw new Error('授权说明格式无效')
 const rightsNote=typeof input.rightsNote==='string'?input.rightsNote.trim():''
 if(rightsNote.length>MAX_ASSET_RIGHTS_NOTE)throw new Error(`授权说明不超过 ${MAX_ASSET_RIGHTS_NOTE} 个字符`)
 if(input.rightsStatus==='APPROVED'&&!rightsNote)throw new Error('已授权必须填写授权用途说明')
 return {assetId:assetId.trim(),tags,rightsStatus:input.rightsStatus,rightsNote}
}

export function validateAssetMetadataDraft(assetId:string,draft:AssetMetadataDraft):{ok:true;value:AssetMetadataPayload}|{ok:false;error:string}{
 try{
  const tags=draft.tags!==undefined?draft.tags:parseTags(draft.tagsText)
  return {ok:true,value:buildAssetMetadataPayload(assetId,{tags,rightsStatus:draft.rightsStatus,rightsNote:draft.rightsNote})}
 }catch(error){return {ok:false,error:error instanceof Error?error.message:'素材信息无效'}}
}

export function buildReuseAssetPayload(assetId:string,projectId:string):ReuseAssetPayload{
 if(typeof assetId!=='string'||!assetId.trim())throw new Error('缺少素材 ID')
 if(typeof projectId!=='string'||!projectId.trim())throw new Error('请选择要复用的目标作品')
 return {assetId:assetId.trim(),projectId:projectId.trim()}
}

type RightsAsset=Pick<Asset,'id'|'originAssetId'|'rightsStatus'|'rightsNote'>

export function rootAsset<T extends RightsAsset>(asset:T,assets:RightsAsset[]):RightsAsset{
 let current:RightsAsset=asset
 const seen=new Set<string>([asset.id])
 while(current.originAssetId&&!seen.has(current.originAssetId)){
  const parent=assets.find(item=>item.id===current.originAssetId)
  if(!parent)break
  seen.add(parent.id);current=parent
 }
 return current
}

export function canReuseAsset(asset:RightsAsset,assets:RightsAsset[]=[]):boolean{
 return !reuseBlockedReason(asset,assets)
}

export function reuseBlockedReason(asset:RightsAsset,assets:RightsAsset[]=[]):string{
 const seen=new Set<string>()
 let current:RightsAsset|undefined=asset
 while(current){
  if(seen.has(current.id))return '素材来源链无效，不能跨作品复用。'
  seen.add(current.id)
  const status=assetMetadata({rightsStatus:current.rightsStatus}).rightsStatus
  if(status==='RESTRICTED')return current.id===asset.id?'来源素材授权已撤回（限制使用），不能跨作品复用。':'根来源素材授权已撤回（限制使用），不能跨作品复用。'
  if(status!=='APPROVED')return current.id===asset.id?'素材尚未批准跨作品复用，请先编辑为已授权并填写授权用途说明。':'来源链中的素材尚未批准跨作品复用，请先完成授权。'
  const note=typeof current.rightsNote==='string'?current.rightsNote.trim():''
  if(!note)return current.id===asset.id?'素材授权用途说明缺失，不能用于跨作品复用。':'来源链中的素材授权用途说明缺失，不能用于跨作品复用。'
  const originId:string|undefined=current.originAssetId
  if(!originId)break
  const parent:RightsAsset|undefined=assets.find(item=>item.id===originId)
  if(!parent)return '素材来源链无效或来源不存在，不能跨作品复用。'
  current=parent
 }
 return ''
}

export function reuseTargetProjects<T extends Pick<Project,'id'|'title'|'sample'> & {status?:Project['status']}>(projects:T[],asset?:Pick<Asset,'projectId'>|null):T[]{
 const sourceId=asset?.projectId??''
 return projects.filter(project=>!project.sample&&(!project.status||project.status==='ACTIVE')&&(!sourceId||project.id!==sourceId))
}

export function reuseDuplicateTarget(asset:RightsAsset & Pick<Asset,'fileRef'>,projectId:string,assets:(RightsAsset & Pick<Asset,'fileRef'|'projectId'>)[]):boolean{
 if(!projectId)return false
 const rootId=assets.length?rootAsset(asset,assets).id:asset.originAssetId||asset.id
 return assets.some(item=>item.projectId===projectId&&(item.fileRef===asset.fileRef||item.id===rootId||item.originAssetId===rootId))
}
