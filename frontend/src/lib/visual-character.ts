import type {Asset,CharacterProfile} from './domain.ts'
import {reuseBlockedReason} from './asset-library.ts'
import type {VisualCandidate} from './visual-candidates.ts'

export const characterViews=['front','side','fullBody','expression','costume'] as const
export type CharacterView=typeof characterViews[number]
export const characterViewNames:Record<CharacterView,string>={front:'正面',side:'侧面',fullBody:'全身',expression:'表情',costume:'服装'}
export type VisualCharacterViews=Partial<Record<CharacterView,string>>
export interface VisualCharacterScriptRole {name:string;shotIds:string[];lineCount:number;needId?:string}
export interface VisualCharacter {id:string;name:string;description:string;views:VisualCharacterViews;revision:number;updatedAt:string;profileId?:string;profileRevision?:number;scriptRole?:VisualCharacterScriptRole}
export interface VisualCharacterSnapshot {id:string;name:string;description:string;revision:number}

export interface CharacterDraft {id:string;name:string;description:string;views:VisualCharacterViews}

export type ProfilePortraitViews=Partial<Record<CharacterView,string>>
export interface ProfileViewSource {portraitAssetId?:string;portraitViews?:unknown;portraitAllowed?:boolean;rightsNote?:string}
export interface ProfilePortraitEntry {view:CharacterView;label:string;assetId:string}
export interface ProfileImportValidation {ok:boolean;reason:string;views:ProfilePortraitViews;entries:ProfilePortraitEntry[]}
export type ProfileImportAction='IMPORT'|'IMPORTED'|'UPDATE'|'BLOCKED'
export interface ProfileImportState {action:ProfileImportAction;label:string;reason:string;views:ProfilePortraitViews;entries:ProfilePortraitEntry[];existing?:VisualCharacter}
export interface ImportedCharacterStatus {imported:boolean;stale:boolean;reason:string;profile?:CharacterProfile}

export const PROFILE_VIEW_ASSET_PATTERN=/^[A-Za-z0-9_-]{1,100}$/
export const PROFILE_IMPORT_ID_PATTERN=/^[A-Za-z0-9_-]{1,100}$/
export const MAX_PROFILE_IMPORT_REVISION=1_000_000_000

export function emptyCharacterDraft():CharacterDraft{return {id:'',name:'',description:'',views:{}}}

export function isCharacterView(value:unknown):value is CharacterView {return typeof value==='string'&&(characterViews as readonly string[]).includes(value)}

export function normalizeCharacterViews(raw:unknown,candidates:VisualCandidate[]):VisualCharacterViews {
 if(!raw||typeof raw!=='object'||Array.isArray(raw))throw new Error('角色视图无效')
 const source=raw as Record<string,unknown>
 const views:VisualCharacterViews={}
 const used=new Set<string>()
 for(const key of Object.keys(source)){
  if(!isCharacterView(key))throw new Error('角色视图类型无效')
  const value=source[key]
  if(value===undefined||value===null||value==='')continue
  if(typeof value!=='string')throw new Error('角色视图候选编号无效')
  const candidateId=value.trim()
  if(!/^[A-Za-z0-9_-]+$/.test(candidateId))throw new Error('角色视图候选编号无效')
  const candidate=candidates.find(item=>item.id===candidateId)
  if(!candidate||candidate.mediaKind!=='IMAGE'||candidate.status==='REJECTED')throw new Error('角色视图须选择本作品未淘汰的图片候选')
  if(used.has(candidateId))throw new Error('不同视图不能使用同一张图片')
  used.add(candidateId)
  views[key]=candidateId
 }
 if(!Object.keys(views).length)throw new Error('角色至少需要分配一个视图')
 return views
}

export function validateCharacterIdentity(rawName:unknown,rawDescription:unknown,characters:VisualCharacter[],currentId?:string){
 const name=typeof rawName==='string'?rawName.trim():''
 if(!name||name.length>80)throw new Error('角色名称须为 1 到 80 个字符')
 const description=rawDescription===undefined||rawDescription===null?'':typeof rawDescription==='string'?rawDescription.trim():null
 if(description===null||description.length>2000)throw new Error('角色描述不能超过 2000 个字符')
 if(characters.some(item=>item.id!==currentId&&item.name===name))throw new Error('同一作品内角色名称不能重复')
 return {name,description}
}

export function validateCharacterDraft(draft:CharacterDraft,candidates:VisualCandidate[],characters:VisualCharacter[]):string[] {
 try{
  validateCharacterIdentity(draft.name,draft.description,characters,draft.id||undefined)
  normalizeCharacterViews(draft.views,candidates)
  return []
 }catch(error){return [error instanceof Error?error.message:'角色信息无效']}
}

export function characterViewEntries(character:Pick<VisualCharacter,'views'>){
 return characterViews.filter(view=>!!character.views[view]).map(view=>({view,label:characterViewNames[view],candidateId:character.views[view]!}))
}

export function findCharacter(characters:VisualCharacter[]|undefined,id:string|undefined){
 return id?characters?.find(item=>item.id===id):undefined
}

export function characterSnapshot(character:VisualCharacter):VisualCharacterSnapshot {
 return {id:character.id,name:character.name,description:character.description,revision:character.revision}
}

export function characterReferenceSummary(character:VisualCharacter){
 return `${character.name}${character.description?`：${character.description}`:''}`
}

export function characterNameMap(characters:VisualCharacter[]|undefined){
 const names:Record<string,string>={}
 for(const item of characters??[])names[item.id]=item.name
 return names
}

/** 解析个人档案的可选 portraitViews；旧 portraitAssetId 只作为正面视图的兼容来源。 */
export function normalizeProfilePortraitViews(raw:unknown):{views:ProfilePortraitViews;error:string} {
 const views:ProfilePortraitViews={}
 if(raw===undefined||raw===null)return {views,error:''}
 if(typeof raw!=='object'||Array.isArray(raw))return {views,error:'个人档案的肖像视图格式无效'}
 const source=raw as Record<string,unknown>
 const used=new Set<string>()
 for(const key of Object.keys(source)){
  if(!isCharacterView(key))return {views,error:'个人档案包含无效的肖像视图类型'}
  const value=source[key]
  if(value===undefined||value===null)continue
  if(typeof value!=='string')return {views,error:`${characterViewNames[key]}视图素材编号无效`}
  const assetId=value.trim()
  if(!assetId)continue
  if(!PROFILE_VIEW_ASSET_PATTERN.test(assetId))return {views,error:`${characterViewNames[key]}视图素材编号无效`}
  if(used.has(assetId))return {views,error:'不同肖像视图不能使用同一张图片'}
  used.add(assetId)
  views[key]=assetId
 }
 return {views,error:''}
}

/** 合并 portraitViews 与旧 portraitAssetId；二者同时给出且正面不一致时明确报错。 */
export function resolveProfilePortraitViews(profile:ProfileViewSource):{views:ProfilePortraitViews;error:string} {
 const parsed=normalizeProfilePortraitViews(profile.portraitViews)
 if(parsed.error)return parsed
 const legacy=typeof profile.portraitAssetId==='string'?profile.portraitAssetId.trim():''
 if(legacy&&!PROFILE_VIEW_ASSET_PATTERN.test(legacy))return {views:parsed.views,error:'旧肖像素材编号无效'}
 const views={...parsed.views}
 if(views.front&&legacy&&views.front!==legacy)return {views,error:'个人档案正面视图与旧肖像字段不一致，请核对后重新保存'}
 if(!views.front&&legacy)views.front=legacy
 const seen=new Set<string>()
 for(const view of characterViews){
  const assetId=views[view]
  if(!assetId)continue
  if(seen.has(assetId))return {views,error:'不同肖像视图不能使用同一张图片'}
  seen.add(assetId)
 }
 return {views,error:''}
}

export function profilePortraitViewEntries(views:ProfilePortraitViews):ProfilePortraitEntry[] {
 return characterViews.filter(view=>!!views[view]).map(view=>({view,label:characterViewNames[view],assetId:views[view]!}))
}

const PROFILE_IMPORT_IMAGE_TYPES=['image/png','image/jpeg','image/webp']
function validPortraitSha256(value:unknown):value is string{return typeof value==='string'&&/^[a-f0-9]{64}$/.test(value)}

/** 与后端素材链规则一致：同原件、无循环、逐级已授权且说明齐全，根来源有效。 */
export function portraitAssetChainIssue(asset:Asset,assets:Asset[]):string {
 const fileRef=typeof asset.fileRef==='string'?asset.fileRef.trim():''
 const seen=new Set<string>()
 let current:Asset|undefined=asset,depth=0
 while(current){
  if(!current.id||seen.has(current.id))return '素材来源链存在循环'
  seen.add(current.id)
  if(++depth>32)return '素材来源链过长'
  const currentRef=typeof current.fileRef==='string'?current.fileRef.trim():''
  if(currentRef!==fileRef)return '素材来源链原件不一致'
  const rawOrigin:unknown=(current as {originAssetId?:unknown}).originAssetId
  if(rawOrigin!==undefined&&rawOrigin!==null&&typeof rawOrigin!=='string')return '素材来源信息无效'
  const origin:string=typeof rawOrigin==='string'?rawOrigin.trim():''
  if(origin){
   if(!PROFILE_VIEW_ASSET_PATTERN.test(origin))return '素材来源信息无效'
   const parent:Asset|undefined=assets.find(item=>item.id===origin)
   if(!parent)return '素材来源链无效或来源不存在'
   current=parent
  }else current=undefined
 }
 return reuseBlockedReason(asset,assets)
}

/** 导入个人档案前按统一契约核对：授权有效、授权说明非空、逐张素材为已授权且根来源有效的图片。 */
export function validateProfileForImport(profile:ProfileViewSource,assets:Asset[]):ProfileImportValidation {
 const resolved=resolveProfilePortraitViews(profile)
 const entries=profilePortraitViewEntries(resolved.views)
 const fail=(reason:string):ProfileImportValidation=>({ok:false,reason,views:resolved.views,entries})
 if(resolved.error)return fail(resolved.error)
 if(profile.portraitAllowed!==true)return fail('个人档案未开启肖像复用授权或授权已撤销（portraitAllowed=false）')
 if(!String(profile.rightsNote??'').trim())return fail('个人档案缺少肖像授权说明，请重新授权后再导入')
 if(!entries.length)return fail('个人档案尚未绑定可导入的肖像视图')
 for(const entry of entries){
  const asset=assets.find(item=>item.id===entry.assetId)
  if(!asset)return fail(`视图「${entry.label}」的肖像素材不存在`)
  if(!PROFILE_IMPORT_IMAGE_TYPES.includes(String(asset.type??'').toLowerCase()))return fail(`视图「${entry.label}」的素材不是 PNG、JPEG 或 WebP 图片`)
  if(!validPortraitSha256(asset.sha256))return fail(`视图「${entry.label}」素材缺少有效校验值，请重新上传或重新导入`)
  const blocked=portraitAssetChainIssue(asset,assets)
  if(blocked)return fail(`视图「${entry.label}」素材授权不可用：${blocked}`)
 }
 return {ok:true,reason:'',views:resolved.views,entries}
}

/** 个人库列表中的每个档案相对当前作品角色的导入动作状态。 */
export function profileImportActionState<P extends ProfileViewSource & {id:string;revision:number}>(profile:P,characters:VisualCharacter[],assets:Asset[]):ProfileImportState {
 const validation=validateProfileForImport(profile,assets)
 const existing=characters.find(item=>item.profileId===profile.id)
 const base={views:validation.views,entries:validation.entries,...(existing?{existing}:{})}
 if(!validation.ok)return {...base,action:'BLOCKED',label:'不可导入',reason:validation.reason}
 if(existing&&existing.profileRevision===profile.revision)return {...base,action:'IMPORTED',label:`已导入 v${profile.revision}`,reason:''}
 if(existing&&typeof existing.profileRevision==='number'&&existing.profileRevision>profile.revision)return {...base,action:'BLOCKED',label:'不能降级',reason:`作品已导入更高版本 v${existing.profileRevision}，不能用旧版 v${profile.revision} 覆盖`}
 if(existing)return {...base,action:'UPDATE',label:`重新导入 v${profile.revision}`,reason:''}
 return {...base,action:'IMPORT',label:`导入 v${profile.revision}`,reason:''}
}

interface CandidateProfileOrigin {profileId?:unknown;profileRevision?:unknown;profileAssetId?:unknown;view?:unknown}
function candidateProfileOrigin(candidate:VisualCandidate):CandidateProfileOrigin|undefined {
 const raw=(candidate as VisualCandidate&{profileOrigin?:unknown}).profileOrigin
 if(!raw||typeof raw!=='object'||Array.isArray(raw))return undefined
 return raw as CandidateProfileOrigin
}
function profileOriginText(value:unknown):string{return typeof value==='string'?value.trim():''}

/** 已导入作品的档案角色状态：未导入的旧角色保持兼容，不显示来源过期提示。 */
export function importedCharacterStatus(character:VisualCharacter,profiles:CharacterProfile[]|undefined,assets:Asset[],candidates:VisualCandidate[]):ImportedCharacterStatus {
 if(!character.profileId)return {imported:false,stale:false,reason:''}
 const profile=(profiles??[]).find(item=>item.id===character.profileId)
 const stale=(reason:string):ImportedCharacterStatus=>({imported:true,stale:true,reason,...(profile?{profile}:{})})
 if(!profile)return stale('来源人物档案不存在或已删除，请重新导入或复制为新角色')
 if(typeof character.profileRevision!=='number'||!Number.isInteger(character.profileRevision)||character.profileRevision<1)return stale('导入记录缺少有效的来源档案版本，请重新导入')
 const validation=validateProfileForImport(profile,assets)
 if(!validation.ok)return stale(validation.reason)
 if(profile.revision!==character.profileRevision)return stale(`来源档案已更新到 v${profile.revision}，当前角色仍为 v${character.profileRevision}，请显式重新导入`)
 for(const view of characterViews){
  const expected=validation.views[view],candidateId=character.views[view],label=characterViewNames[view]
  if(!!expected!==!!candidateId)return stale(`来源档案的「${label}」视图已变化，请重新导入`)
  if(!expected||!candidateId)continue
  const candidate=candidates.find(item=>item.id===candidateId)
  if(!candidate)return stale(`视图「${label}」对应的作品候选不存在，请检查作品候选或复制为新角色`)
  if(candidate.mediaKind!=='IMAGE'||candidate.status==='REJECTED')return stale(`视图「${label}」对应的作品候选已淘汰或类型无效，请恢复候选或复制为新角色`)
  const origin=candidateProfileOrigin(candidate)
  if(!origin)return stale(`视图「${label}」对应的作品候选缺少档案来源，请拒绝冒用并重新导入`)
  const originAssetId=profileOriginText(origin.profileAssetId)
  if(profileOriginText(origin.profileId)!==character.profileId||profileOriginText(origin.view)!==view||originAssetId!==expected){
   return stale(`视图「${label}」对应的作品候选与来源档案不一致，请拒绝冒用并重新导入`)
  }
  if(typeof origin.profileRevision!=='number'||!Number.isInteger(origin.profileRevision)||origin.profileRevision!==character.profileRevision){
   return stale(`视图「${label}」对应的作品候选来源版本与档案 v${character.profileRevision} 不一致，请重新导入`)
  }
  const sourceAsset=assets.find(item=>item.id===expected)
  if(!sourceAsset)return stale(`视图「${label}」的肖像素材不存在`)
  if(!validPortraitSha256(sourceAsset.sha256))return stale(`视图「${label}」素材缺少有效校验值，请重新上传或重新导入`)
  const candidateFileRef=typeof candidate.fileRef==='string'?candidate.fileRef.trim():''
  const candidateSha=typeof candidate.sha256==='string'?candidate.sha256.trim():''
  const sourceFileRef=typeof sourceAsset.fileRef==='string'?sourceAsset.fileRef.trim():''
  const sourceSha=typeof sourceAsset.sha256==='string'?sourceAsset.sha256.trim():''
  if(candidateFileRef!==sourceFileRef||candidateSha!==sourceSha){
   return stale(`视图「${label}」的候选原件或哈希与来源档案不一致，请拒绝冒用并重新导入`)
  }
  const localAsset=assets.find(item=>item.id===candidate.assetId)
  if(!localAsset)return stale(`视图「${label}」对应的作品素材不存在，请重新导入`)
  if(!PROFILE_IMPORT_IMAGE_TYPES.includes(String(localAsset.type??'').toLowerCase()))return stale(`视图「${label}」对应的作品素材不是 PNG、JPEG 或 WebP 图片`)
  const localFileRef=typeof localAsset.fileRef==='string'?localAsset.fileRef.trim():''
  const localSha=typeof localAsset.sha256==='string'?localAsset.sha256.trim():''
  if(localFileRef!==candidateFileRef||localFileRef!==sourceFileRef||localSha!==candidateSha||localSha!==sourceSha){
   return stale(`视图「${label}」的复用素材原件或哈希不一致，请拒绝冒用并重新导入`)
  }
  const blocked=portraitAssetChainIssue(localAsset,assets)
  if(blocked)return stale(`视图「${label}」的复用素材授权不可用：${blocked}`)
 }
 return {imported:true,stale:false,reason:'',profile}
}

/** 构造导入命令；服务端仍会复核档案版本、授权和逐张素材权利。 */
export function buildImportProfileCharacterPayload(input:{projectId?:unknown;profileId?:unknown;profileRevision?:unknown}):{type:'IMPORT_PROFILE_CHARACTER';payload:{projectId:string;profileId:string;profileRevision:number}} {
 const projectId=typeof input.projectId==='string'?input.projectId.trim():''
 if(!projectId||projectId.length>90||!PROFILE_IMPORT_ID_PATTERN.test(projectId))throw new Error('作品编号无效')
 const profileId=typeof input.profileId==='string'?input.profileId.trim():''
 if(!profileId||!PROFILE_IMPORT_ID_PATTERN.test(profileId))throw new Error('人物档案编号无效')
 const profileRevision=input.profileRevision
 if(typeof profileRevision!=='number'||!Number.isInteger(profileRevision)||profileRevision<1||profileRevision>MAX_PROFILE_IMPORT_REVISION)throw new Error('人物档案版本须为有效整数')
 return {type:'IMPORT_PROFILE_CHARACTER',payload:{projectId,profileId,profileRevision}}
}
