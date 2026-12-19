import type {Asset,CharacterProfile,PortraitView,Project} from './domain.ts'
import {parseTags,reuseBlockedReason} from './asset-library.ts'
export type {PortraitView}
export const PORTRAIT_VIEWS=['front','side','fullBody','expression','costume'] as const
export const PORTRAIT_VIEW_NAMES:Record<PortraitView,string>={front:'正面',side:'侧面',fullBody:'全身',expression:'表情',costume:'服装'}
export type PortraitViews=Partial<Record<PortraitView,string>>
export const MAX_PORTRAIT_IMAGE_BYTES=2*1024*1024
export const MAX_PORTRAIT_RIGHTS_NOTE=2000
export const PORTRAIT_USAGE_RESTRICTION='仅接受 Wikimedia Commons 的 CC0 或明确公有领域 JPEG/PNG（≤2MB）；使用前请核对来源页并保留署名与许可信息，不得暗示作者或模特认可；导入不会自动确认声音克隆或肖像复用授权，也不会自动提交生成。'
export const CHARACTER_ROLE_PATTERN=/^[a-z][a-z0-9_]{2,31}$/
export const PROFILE_ID_PATTERN=/^[A-Za-z0-9_-]{1,100}$/
export const MAX_CHARACTER_PROFILES=500
export const MAX_CHARACTER_ID=100
export const MAX_CHARACTER_NAME=100
export const MAX_CHARACTER_AGE_GROUP=50
export const MAX_CHARACTER_FACE_SHAPE=200
export const MAX_CHARACTER_APPEARANCE=2000
export const MAX_CHARACTER_TAGS=50
export const MAX_CHARACTER_TAG_LENGTH=50
export const MAX_CHARACTER_VOICE_TRAITS=20
export const MAX_CHARACTER_VOICE_TRAIT_LENGTH=50
export const MAX_CHARACTER_VOICE_ROLE_ID=32
export const MAX_CHARACTER_VOICE_VERSION=30
export const MAX_CHARACTER_PORTRAIT_ASSET_ID=100
export const MAX_CHARACTER_RIGHTS_NOTE=2000
export const MAX_CHARACTER_EXTRACT_RIGHTS_NOTE=1000
export const MAX_CHARACTER_SOURCE_URL=1000
export const MAX_CHARACTER_SEARCH_QUERY=300
export const MAX_CANDIDATE_URL=2048
export const MAX_CHARACTER_REVISION=1_000_000_000
export const SPEECH_VOICE_ENDPOINT='/api/v1/speech/voice'

const PROFILE_FIELDS=new Set<string>(['id','revision','name','ageGroup','voiceTraits','faceShape','appearance','tags','voiceRoleId','voiceVersion','portraitAssetId','portraitViews','sourceUrl','rightsNote','voiceAllowed','portraitAllowed'])
const PLAYLIST_SUFFIXES=['.m3u','.m3u8','.pls','.xspf','.mpd','.ism','.isml','.f4m']

export interface CharacterProfileFields {
 name?:unknown
 ageGroup?:unknown
 voiceTraits?:unknown
 faceShape?:unknown
 appearance?:unknown
 tags?:unknown
 voiceRoleId?:unknown
 voiceVersion?:unknown
 portraitAssetId?:unknown
 portraitViews?:unknown
 sourceUrl?:unknown
 rightsNote?:unknown
 voiceAllowed?:unknown
 portraitAllowed?:unknown
}

export interface CharacterFormState {
 name:string
 ageGroup:string
 voiceTraitsText:string
 faceShape:string
 appearance:string
 tagsText:string
 voiceRoleId:string
 voiceVersion:string
 portraitAssetId:string
 portraitViews:Record<PortraitView,string>
 sourceUrl:string
 rightsNote:string
 voiceAllowed:boolean
 portraitAllowed:boolean
}

export type CharacterSearchKind='voice'|'portrait'
export type CharacterSearchProvider='trusted'|'commons'
export type CharacterAuthorizationFilter='ALL'|'AUTHORIZED'|'VOICE'|'PORTRAIT'|'DRAFT'

export interface CharacterProfileFilters {keyword?:string;tag?:string;authorization?:CharacterAuthorizationFilter}
export interface CharacterSearchPreview {query:string;kind:CharacterSearchKind;request:CharacterSearchRequest}
export interface CharacterSearchRequest {action:'character_search';query:string;kind:CharacterSearchKind;confirmed:true;provider?:'commons'}
export interface CharacterSearchCandidate {title:string;url:string;snippet:string;safeUrl:string;pageId?:number;license?:string;author?:string}
export interface CharacterSearchOutcome {results:CharacterSearchCandidate[];note:string}
export interface PortraitFetchRequest {action:'portrait_fetch';pageId:number;confirmed:true}
export interface PortraitImagePayload {imageBase64:string;mime:'image/jpeg'|'image/png';sourceUrl:string;license:string;author:string;title:string;sha256:string}
export interface ParsedPortraitImage extends PortraitImagePayload {bytes:Uint8Array}
export interface VerifiedPortraitImage extends ParsedPortraitImage {verified:true}
export interface PortraitAssetMetadata {name:string;source:string;tags:string[];rightsNote:string}
export interface PortraitViewState {view:PortraitView;label:string;assetId:string;asset?:Asset;image:boolean;missing:boolean;reuseBlocked:string}
export interface PortraitViewPreview {view:PortraitView;label:string;assetId:string;asset?:Asset;image:boolean;missing:boolean}
export interface CharacterExtractRequest {action:'character_extract';role:string;source:string;rightsNote:string;voiceAllowed:true}
export interface CharacterVoiceJob {id:string;role:string;status:'queued'|'running'|'done'|'failed';message:string}
export interface VoiceListRole {id:string;name:string;version:string|null;selected:number|null;clips:{start?:number;end?:number}[];samples:{file:string}[]}
export interface VoiceListOutcome {roles:VoiceListRole[];mimoConfigured:boolean;storage:'local'|'mysql'}
export interface SelectedVoiceRole extends VoiceListRole {version:string;selected:number}
export interface CharacterProfileBinding {projectId:string;projectTitle:string;speaker:string;roleId:string;name:string;version:string;profileRevision?:number;stale:boolean}

export const CHARACTER_SEARCH_KINDS:{id:CharacterSearchKind;label:string}[]=[{id:'voice',label:'声音来源'},{id:'portrait',label:'肖像来源'}]
export const CHARACTER_AUTHORIZATION_FILTERS:{id:CharacterAuthorizationFilter;label:string}[]=[{id:'ALL',label:'全部档案'},{id:'AUTHORIZED',label:'已授权'},{id:'VOICE',label:'允许声音克隆'},{id:'PORTRAIT',label:'允许肖像复用'},{id:'DRAFT',label:'草稿未授权'}]

export function emptyPortraitViewMap():Record<PortraitView,string>{
 return {front:'',side:'',fullBody:'',expression:'',costume:''}
}

export function emptyCharacterForm():CharacterFormState{
 return {name:'',ageGroup:'',voiceTraitsText:'',faceShape:'',appearance:'',tagsText:'',voiceRoleId:'',voiceVersion:'',portraitAssetId:'',portraitViews:emptyPortraitViewMap(),sourceUrl:'',rightsNote:'',voiceAllowed:false,portraitAllowed:false}
}

export function safeDraftSourceUrl(value:unknown):string{
 try{return safeSourceUrl(value)}catch{return ''}
}

/** 读取档案的五视图，兼容旧的 portraitAssetId 作为正面视图；读取阶段不抛错，保存时再做完整校验。 */
export function profilePortraitViews(profile:Pick<CharacterProfile,'portraitAssetId'> & {portraitViews?:unknown}):PortraitViews{
 const views:PortraitViews={}
 const raw=profile?.portraitViews
 if(raw&&typeof raw==='object'&&!Array.isArray(raw)){
  const source=raw as Record<string,unknown>
  for(const view of PORTRAIT_VIEWS){
   const value=source[view]
   if(typeof value!=='string')continue
   const id=value.trim()
   if(id&&id.length<=MAX_CHARACTER_PORTRAIT_ASSET_ID)views[view]=id
  }
 }
 const legacy=typeof profile?.portraitAssetId==='string'?profile.portraitAssetId.trim():''
 if(legacy&&legacy.length<=MAX_CHARACTER_PORTRAIT_ASSET_ID&&!views.front)views.front=legacy
 return views
}

export function compactPortraitViews(views:Partial<Record<PortraitView,unknown>>|null|undefined):PortraitViews{
 const compact:PortraitViews={}
 if(!views||typeof views!=='object'||Array.isArray(views))return compact
 const source=views as Record<string,unknown>
 for(const view of PORTRAIT_VIEWS){
  const raw=source[view]
  if(typeof raw!=='string')continue
  const id=raw.trim()
  if(id)compact[view]=id
 }
 return compact
}

function formPortraitViewMap(form:Partial<Pick<CharacterFormState,'portraitAssetId'|'portraitViews'>>):Record<PortraitView,string>{
 const views=emptyPortraitViewMap()
 const raw=form.portraitViews
 if(raw&&typeof raw==='object'&&!Array.isArray(raw)){
  for(const view of PORTRAIT_VIEWS){
   const value=(raw as Record<string,unknown>)[view]
   if(typeof value==='string')views[view]=value.trim()
  }
 }
 if(!views.front){const legacy=typeof form.portraitAssetId==='string'?form.portraitAssetId.trim():'';if(legacy)views.front=legacy}
 return views
}

function portraitViewsEqual(left:PortraitViews,right:PortraitViews):boolean{
 return PORTRAIT_VIEWS.every(view=>(left[view]??'')===(right[view]??''))
}

export function characterFormFromProfile(profile:CharacterProfile):CharacterFormState{
 const views=emptyPortraitViewMap(),resolved=profilePortraitViews(profile)
 for(const view of PORTRAIT_VIEWS)views[view]=resolved[view]??''
 return {name:profile.name,ageGroup:profile.ageGroup,voiceTraitsText:(profile.voiceTraits??[]).join('，'),faceShape:profile.faceShape,appearance:profile.appearance,tagsText:(profile.tags??[]).join('，'),voiceRoleId:profile.voiceRoleId,voiceVersion:profile.voiceVersion,portraitAssetId:views.front,portraitViews:views,sourceUrl:safeDraftSourceUrl(profile.sourceUrl),rightsNote:profile.rightsNote,voiceAllowed:profile.voiceAllowed===true,portraitAllowed:profile.portraitAllowed===true}
}

export function characterFormToFields(form:CharacterFormState):CharacterProfileFields{
 const views=formPortraitViewMap(form)
 const portraitViews=compactPortraitViews(views)
 return {name:form.name,ageGroup:form.ageGroup,voiceTraits:parseTags(form.voiceTraitsText),faceShape:form.faceShape,appearance:form.appearance,tags:parseTags(form.tagsText),voiceRoleId:form.voiceRoleId,voiceVersion:form.voiceVersion,portraitAssetId:views.front,portraitViews,sourceUrl:form.sourceUrl,rightsNote:form.rightsNote,voiceAllowed:form.voiceAllowed,portraitAllowed:form.portraitAllowed}
}

export function characterFormPortraitViews(form:Pick<CharacterFormState,'portraitAssetId'|'portraitViews'>):PortraitViews{
 return compactPortraitViews(formPortraitViewMap(form))
}

function textValue(value:unknown,label:string,max:number):string{
 if(value===undefined||value===null)return ''
 if(typeof value!=='string')throw new Error(`${label}格式无效`)
 const text=value.trim()
 if(text.length>max)throw new Error(`${label}不超过 ${max} 个字符`)
 return text
}

function listValue(value:unknown,label:string,maxItems:number,maxLength:number):string[]{
 if(value===undefined||value===null)return []
 if(!Array.isArray(value))throw new Error(`${label}须为字符串数组`)
 if(value.length>maxItems)throw new Error(`${label}数量过多`)
 const list:string[]=[],seen=new Set<string>()
 for(const raw of value){
  if(typeof raw!=='string')throw new Error(`${label}格式无效`)
  const item=raw.trim()
  if(!item)throw new Error(`${label}不能为空`)
  if(item.length>maxLength)throw new Error(`${label}内容过长`)
  if(seen.has(item))continue
  seen.add(item);list.push(item)
 }
 return list
}

function boolValue(value:unknown,label:string):boolean{
 if(value===undefined||value===null)return false
 if(typeof value!=='boolean')throw new Error(`${label}格式无效`)
 return value
}

function isPublicHostname(hostname:string):boolean{
 const host=hostname.toLowerCase().replace(/^\[|\]$/g,'')
 if(!host||host.length>253||host.includes(':'))return false
 if(!/^[a-z0-9.-]+$/.test(host)||host.startsWith('.')||host.endsWith('.')||host.includes('..'))return false
 if(!host.includes('.'))return false
 if(host.split('.').some(label=>!label||label.startsWith('-')||label.endsWith('-')))return false
 if(/^\d{1,3}(\.\d{1,3}){3}$/.test(host))return false
 if(host==='localhost'||host==='localhost.localdomain'||host.endsWith('.localhost')||host.endsWith('.local')||host.endsWith('.internal')||host.endsWith('.home.arpa')||host.endsWith('.lan')||host.endsWith('.intranet'))return false
 return true
}

function hasControl(value:string):boolean{
 for(const char of value){const code=char.codePointAt(0)??0;if(code<=0x20||code===0x7f)return true}
 return false
}

function hasQueryControl(value:string):boolean{
 for(const char of value){const code=char.codePointAt(0)??0;if(code<32||code===127)return true}
 return false
}

const SENSITIVE_PARAM_HINT='token、signature、api_key、credential、password、auth、expires 等临时敏感参数或片段'

function decodeLoose(value:string):string{
 let current=value
 for(let round=0;round<3;round++){
  let next=current
  try{next=decodeURIComponent(current.replace(/\+/g,' '))}catch{next=current.replace(/%([0-9a-fA-F]{2})/g,(_,hex)=>String.fromCharCode(parseInt(hex,16)))}
  if(next===current)break
  current=next
 }
 return current
}

function decodedVariants(value:string):string[]{
 const variants=[value]
 let current=value
 for(let round=0;round<3;round++){
  let next=current
  try{next=decodeURIComponent(current.replace(/\+/g,' '))}catch{next=current.replace(/%([0-9a-fA-F]{2})/g,(_,hex)=>String.fromCharCode(parseInt(hex,16)))}
  if(next===current)break
  variants.push(next)
  current=next
 }
 return variants
}

function isSensitiveQueryKey(rawName:string):boolean{
 const key=decodeLoose(rawName).toLowerCase().replace(/[^a-z0-9]/g,'')
 if(!key)return false
 return /token/.test(key)
  ||/signature/.test(key)
  ||/apikey/.test(key)
  ||key==='key'
  ||/accesskey/.test(key)
  ||/privatekey/.test(key)
  ||/keypair/.test(key)
  ||/credential/.test(key)
  ||/password/.test(key)
  ||/passwd/.test(key)
  ||/passcode/.test(key)
  ||key==='pwd'
  ||/secret/.test(key)
  ||/authorization/.test(key)
  ||/^authentic/.test(key)
  ||key==='auth'
  ||key.endsWith('auth')
  ||/^auth(?:key|code|id|sig|signature|token|user|pass|session|expires?|cookie)/.test(key)
  ||/^oauth/.test(key)
  ||/expir/.test(key)
  ||key==='sig'
  ||key==='sign'
  ||/session/.test(key)
  ||/cookie/.test(key)
  ||/bearer/.test(key)
}

function hasSensitiveQueryString(query:string):boolean{
 for(const variant of decodedVariants(query)){
  if(variant.includes('#'))return true
  for(const segment of variant.split(/[&;]/)){
   const eq=segment.indexOf('=')
   const rawKey=eq>=0?segment.slice(0,eq):segment
   if(isSensitiveQueryKey(rawKey))return true
   if(eq<0)continue
   for(const valueVariant of decodedVariants(segment.slice(eq+1))){
    if(valueVariant.includes('#'))return true
    for(const nested of valueVariant.split(/[?&;]/)){
     const nestedEq=nested.indexOf('=')
     if(nestedEq>0&&isSensitiveQueryKey(nested.slice(0,nestedEq)))return true
    }
   }
  }
 }
 return false
}

function hasSensitiveAssignmentText(text:string):boolean{
 const pattern=/[?&;]([^=&#?\s]+)=/g
 let match:RegExpExecArray|null
 while((match=pattern.exec(text))){if(isSensitiveQueryKey(match[1]))return true}
 return false
}

export function hasSensitiveUrlParts(raw:string,parsed?:URL):boolean{
 if(raw.includes('#')||parsed?.hash)return true
 for(const variant of decodedVariants(raw)){
  if(variant.includes('#'))return true
  if(hasSensitiveAssignmentText(variant))return true
 }
 const query=parsed?.search?parsed.search.slice(1):(raw.includes('?')?raw.slice(raw.indexOf('?')+1):'')
 return !!query&&hasSensitiveQueryString(query)
}

export function safeSourceUrl(value:unknown,label='来源链接',max=MAX_CHARACTER_SOURCE_URL):string{
 if(value===undefined||value===null)return ''
 if(typeof value!=='string')throw new Error(`${label}格式无效`)
 const raw=value.trim()
 if(!raw)return ''
 if(raw.length>max)throw new Error(`${label}不超过 ${max} 个字符`)
 if(hasControl(raw))throw new Error(`${label}包含无效字符`)
 if(raw.includes('\\'))throw new Error(`${label}无效`)
 let parsed:URL
 try{parsed=new URL(raw)}catch{throw new Error(`${label}无效`)}
 if(!['http:','https:'].includes(parsed.protocol))throw new Error(`${label}仅支持 HTTP(S) 地址`)
 if(parsed.username||parsed.password)throw new Error(`${label}不能包含账号或密码`)
 if(!parsed.hostname)throw new Error(`${label}须包含有效主机名`)
 if(hasSensitiveUrlParts(raw,parsed))throw new Error(`${label}不能包含 ${SENSITIVE_PARAM_HINT}`)
 return raw
}

export function safeCandidateLink(value:unknown):string{
 if(typeof value!=='string')return ''
 const raw=value.trim()
 if(!raw||raw.length>MAX_CANDIDATE_URL||hasControl(raw)||raw.includes('\\'))return ''
 let parsed:URL
 try{parsed=new URL(raw)}catch{return ''}
 if(!['http:','https:'].includes(parsed.protocol)||parsed.username||parsed.password||parsed.port)return ''
 if(!isPublicHostname(parsed.hostname))return ''
 if(hasSensitiveUrlParts(raw,parsed))return ''
 return raw
}

function extractSourceUrl(value:unknown):string{
 if(typeof value!=='string')throw new Error('请输入有效的 HTTPS 音视频直链')
 const raw=value.trim()
 if(!raw)throw new Error('请先选择来源候选，仅支持公开 HTTPS 音视频直链')
 if(raw.length>MAX_CANDIDATE_URL||hasControl(raw)||raw.includes('\\'))throw new Error('请输入有效的 HTTPS 音视频直链')
 let parsed:URL
 try{parsed=new URL(raw)}catch{throw new Error('请输入有效的 HTTPS 音视频直链')}
 if(raw.includes('#')||parsed.protocol!=='https:'||!parsed.hostname||parsed.username||parsed.password||parsed.port)throw new Error('仅支持无登录凭据、无片段的公开 HTTPS 音视频直链')
 if(!isPublicHostname(parsed.hostname))throw new Error('仅支持公开域名的 HTTPS 音视频直链，不允许本机、内网或 IP 地址')
 if(hasSensitiveUrlParts(raw,parsed))throw new Error(`仅支持不含 ${SENSITIVE_PARAM_HINT}的公开 HTTPS 音视频直链`)
 let path=parsed.pathname||'/'
 try{path=decodeURIComponent(path)}catch{}
 if(PLAYLIST_SUFFIXES.some(suffix=>path.toLowerCase().endsWith(suffix)))throw new Error('不能读取播放列表或流媒体清单，请使用自包含音视频直链')
 return raw
}

function validateProfileId(value:unknown):string{
 if(typeof value!=='string')throw new Error('角色档案编号格式无效')
 const id=value.trim()
 if(!id||!PROFILE_ID_PATTERN.test(id))throw new Error('角色档案编号格式无效')
 return id
}

export function isPortraitImageAsset(asset:Pick<Asset,'type'>):boolean{
 return typeof asset.type==='string'&&asset.type.toLowerCase().startsWith('image/')
}

function parsePortraitViewsInput(raw:unknown):PortraitViews{
 if(raw===undefined||raw===null)return {}
 if(typeof raw!=='object'||Array.isArray(raw))throw new Error('肖像视图格式无效')
 const source=raw as Record<string,unknown>,views:PortraitViews={}
 for(const key of Object.keys(source)){
  if(!(PORTRAIT_VIEWS as readonly string[]).includes(key))throw new Error('肖像视图类型无效')
  const view=key as PortraitView,rawValue=source[key]
  if(rawValue===undefined||rawValue===null)continue
  if(typeof rawValue!=='string')throw new Error(`${PORTRAIT_VIEW_NAMES[view]}视图素材编号无效`)
  const value=rawValue.trim()
  if(!value)continue
  if(value.length>MAX_CHARACTER_PORTRAIT_ASSET_ID||!PROFILE_ID_PATTERN.test(value))throw new Error(`${PORTRAIT_VIEW_NAMES[view]}视图素材编号无效`)
  views[view]=value
 }
 return views
}

export function validateCharacterProfileFields(input:CharacterProfileFields,options:{assets?:Asset[]}={}):Omit<CharacterProfile,'id'|'revision'>{
 const assets=options.assets??[]
 const name=textValue(input.name,'人物名称',MAX_CHARACTER_NAME)
 if(!name)throw new Error('请填写人物名称')
 const ageGroup=textValue(input.ageGroup,'年龄感',MAX_CHARACTER_AGE_GROUP)
 const voiceTraits=listValue(input.voiceTraits,'声音特质',MAX_CHARACTER_VOICE_TRAITS,MAX_CHARACTER_VOICE_TRAIT_LENGTH)
 const faceShape=textValue(input.faceShape,'脸型',MAX_CHARACTER_FACE_SHAPE)
 const appearance=textValue(input.appearance,'外观描述',MAX_CHARACTER_APPEARANCE)
 const tags=listValue(input.tags,'标签',MAX_CHARACTER_TAGS,MAX_CHARACTER_TAG_LENGTH)
 const voiceRoleId=textValue(input.voiceRoleId,'声音角色编号',MAX_CHARACTER_VOICE_ROLE_ID)
 if(voiceRoleId&&!CHARACTER_ROLE_PATTERN.test(voiceRoleId))throw new Error('角色档案的声音角色编号无效')
 const voiceVersion=textValue(input.voiceVersion,'声音版本',MAX_CHARACTER_VOICE_VERSION)
 if(!!voiceRoleId!==!!voiceVersion)throw new Error('角色档案的声音角色和版本须同时填写')
 const portraitAssetId=textValue(input.portraitAssetId,'肖像素材编号',MAX_CHARACTER_PORTRAIT_ASSET_ID)
 if(portraitAssetId&&!PROFILE_ID_PATTERN.test(portraitAssetId))throw new Error('肖像素材编号无效')
 const portraitViews=parsePortraitViewsInput(input.portraitViews)
 if(portraitViews.front&&portraitAssetId&&portraitViews.front!==portraitAssetId)throw new Error('个人档案正面视图与旧肖像字段不一致，请核对后重新保存')
 if(!portraitViews.front&&portraitAssetId)portraitViews.front=portraitAssetId
 const used=new Set<string>()
 for(const view of PORTRAIT_VIEWS){
  const assetId=portraitViews[view]
  if(!assetId)continue
  if(used.has(assetId))throw new Error('不同肖像视图不能使用同一张图片')
  used.add(assetId)
 }
 const normalizedPortraitAssetId=portraitViews.front??''
 const sourceUrl=safeSourceUrl(input.sourceUrl)
 const rightsNote=textValue(input.rightsNote,'授权说明',MAX_CHARACTER_RIGHTS_NOTE)
 const voiceAllowed=boolValue(input.voiceAllowed,'声音克隆授权')
 const portraitAllowed=boolValue(input.portraitAllowed,'肖像复用授权')
 if((voiceAllowed||portraitAllowed)&&!rightsNote)throw new Error('启用声音克隆或肖像复用授权时必须填写授权说明')
 if(voiceAllowed&&(!voiceRoleId||!voiceVersion))throw new Error('启用声音克隆授权前须先绑定声音角色和版本')
 if(portraitAllowed&&!Object.keys(portraitViews).length)throw new Error('启用肖像复用授权前须先绑定肖像素材')
 for(const view of PORTRAIT_VIEWS){
  const assetId=portraitViews[view]
  if(!assetId)continue
  const label=PORTRAIT_VIEW_NAMES[view]
  const asset=assets.find(item=>item.id===assetId)
  if(!asset)throw new Error(view==='front'?'肖像素材不存在':`肖像${label}视图素材不存在`)
  if(!isPortraitImageAsset(asset))throw new Error(view==='front'?'肖像必须为现有图片素材':`肖像${label}视图必须为现有图片素材`)
  if(portraitAllowed){
   const blocked=reuseBlockedReason(asset,assets)
   if(blocked)throw new Error(view==='front'?`肖像素材尚不允许复用：${blocked}`:`肖像${label}视图尚不允许复用：${blocked}`)
  }
 }
 return {name,ageGroup,voiceTraits,faceShape,appearance,tags,voiceRoleId,voiceVersion,portraitAssetId:normalizedPortraitAssetId,portraitViews,sourceUrl,rightsNote,voiceAllowed,portraitAllowed}
}

export function buildCharacterProfile(input:CharacterProfileFields,options:{id:unknown;revision:unknown;assets?:Asset[]}):CharacterProfile{
 const id=validateProfileId(options.id)
 const revision=options.revision
 if(typeof revision!=='number'||!Number.isInteger(revision)||revision<0||revision>MAX_CHARACTER_REVISION)throw new Error('人物档案版本号无效')
 return {id,revision,...validateCharacterProfileFields(input,{assets:options.assets})}
}

export function applySaveCharacterProfile(profiles:CharacterProfile[]|undefined,raw:unknown,assets:Asset[]):{profiles:CharacterProfile[];profile:CharacterProfile}{
 if(!raw||typeof raw!=='object'||Array.isArray(raw))throw new Error('缺少或无效的角色档案')
 const input=raw as CharacterProfileFields&{id?:unknown;revision?:unknown}
 for(const key of Object.keys(input))if(!PROFILE_FIELDS.has(key))throw new Error(`角色档案包含未知字段：${key}`)
 const id=validateProfileId(input.id)
 const revision=input.revision
 if(typeof revision!=='number'||!Number.isInteger(revision)||revision<0||revision>MAX_CHARACTER_REVISION)throw new Error('档案版本 须为有效整数')
 const list=Array.isArray(profiles)?[...profiles]:[]
 const existing=list.find(item=>item.id===id)
 let incoming:CharacterProfileFields=input
 if(revision!==0&&existing&&input.portraitViews===undefined){
  const merged:PortraitViews={...profilePortraitViews(existing)}
  const hasLegacy=Object.prototype.hasOwnProperty.call(input,'portraitAssetId')
  if(hasLegacy){
   const legacy=typeof input.portraitAssetId==='string'?input.portraitAssetId.trim():''
   if(legacy)merged.front=legacy
   else delete merged.front
  }
  incoming={...input,portraitAssetId:typeof input.portraitAssetId==='string'?input.portraitAssetId.trim():(merged.front??''),portraitViews:merged}
 }
 const fields=validateCharacterProfileFields(incoming,{assets})
 if(revision===0){
  if(existing)throw new Error('角色档案 ID 已存在，不能重复创建')
  if(list.length>=MAX_CHARACTER_PROFILES)throw new Error('角色档案数量已达上限')
  const profile:CharacterProfile={id,revision:1,...fields}
  return {profiles:[...list,profile],profile}
 }
 if(!existing)throw new Error('角色档案不存在或已更新，请刷新后重试')
 if(existing.revision!==revision)throw new Error('角色档案已在其他窗口更新，请刷新后重试')
 if(revision>=MAX_CHARACTER_REVISION)throw new Error('角色档案版本已达上限')
 const profile:CharacterProfile={id,revision:existing.revision+1,...fields}
 return {profiles:list.map(item=>item.id===id?profile:item),profile}
}

export function buildSaveCharacterProfilePayload(input:{form:CharacterFormState;existing?:CharacterProfile|null;id?:string;assets?:Asset[]}):{profile:CharacterProfile}{
 const id=input.existing?.id??validateProfileId(input.id)
 const revision=input.existing?input.existing.revision:0
 let form=input.form
 if(input.existing&&(input.form as CharacterFormState & {portraitViews?:unknown}).portraitViews===undefined){
  const merged:PortraitViews={...profilePortraitViews(input.existing)}
  const legacy=typeof input.form.portraitAssetId==='string'?input.form.portraitAssetId.trim():''
  if(legacy)merged.front=legacy
  else delete merged.front
  form={...input.form,portraitAssetId:merged.front??'',portraitViews:{...emptyPortraitViewMap(),...merged} as Record<PortraitView,string>}
 }
 const fields=validateCharacterProfileFields(characterFormToFields(form),{assets:input.assets})
 return {profile:{id,revision,...fields}}
}

export function revokeCharacterProfile(form:CharacterFormState):CharacterFormState{
 return {...form,voiceAllowed:false,portraitAllowed:false,portraitViews:{...formPortraitViewMap(form)}}
}

export function bindCharacterVoice(form:CharacterFormState,roleId:string,version:string):CharacterFormState{
 const unchanged=form.voiceRoleId===roleId&&form.voiceVersion===version
 return {...form,voiceRoleId:roleId,voiceVersion:version,voiceAllowed:unchanged?form.voiceAllowed:false}
}

export function bindCharacterPortrait(form:CharacterFormState,assetId:string):CharacterFormState{
 return bindCharacterPortraitView(form,'front',assetId)
}

/** 切换任意肖像视图会同步正面旧字段，并取消肖像复用授权勾选，需要用户重新确认。 */
export function bindCharacterPortraitView(form:CharacterFormState,view:PortraitView,assetId:string):CharacterFormState{
 const next=typeof assetId==='string'?assetId.trim():''
 const before=formPortraitViewMap(form)
 const after={...before,[view]:next}
 const unchanged=portraitViewsEqual(compactPortraitViews(before),compactPortraitViews(after))
 return {...form,portraitAssetId:after.front,portraitViews:after,portraitAllowed:unchanged?form.portraitAllowed:false}
}

export function clearCharacterPortraitView(form:CharacterFormState,view:PortraitView):CharacterFormState{
 return bindCharacterPortraitView(form,view,'')
}

export function clearCharacterVoice(form:CharacterFormState):CharacterFormState{
 return {...form,voiceRoleId:'',voiceVersion:'',voiceAllowed:false}
}

export function profileAuthorizationLabel(profile:Pick<CharacterProfile,'voiceAllowed'|'portraitAllowed'>):string{
 if(profile.voiceAllowed&&profile.portraitAllowed)return '声音与肖像已授权'
 if(profile.voiceAllowed)return '允许声音克隆'
 if(profile.portraitAllowed)return '允许肖像复用'
 return '草稿 · 未授权'
}

export function profileVoiceLabel(profile:Pick<CharacterProfile,'voiceRoleId'|'voiceVersion'>,roles:VoiceListRole[]=[]):string{
 if(!profile.voiceRoleId)return '未绑定声音'
 const role=roles.find(item=>item.id===profile.voiceRoleId)
 return role?`${role.name} · ${profile.voiceRoleId} v${profile.voiceVersion}`:`${profile.voiceRoleId} v${profile.voiceVersion}`
}

export function isProfileVoiceBound(profile:Pick<CharacterProfile,'voiceRoleId'|'voiceVersion'>):boolean{
 return !!profile.voiceRoleId&&!!profile.voiceVersion
}

export function findPortraitAsset(profile:Pick<CharacterProfile,'portraitAssetId'> & {portraitViews?:unknown},assets:Asset[]):Asset|undefined{
 const front=profilePortraitViews(profile).front
 return front?assets.find(asset=>asset.id===front):undefined
}

export function portraitPreview(profile:Pick<CharacterProfile,'portraitAssetId'> & {portraitViews?:unknown},assets:Asset[]):{asset?:Asset;image:boolean;missing:boolean}{
 const front=profilePortraitViews(profile).front
 if(!front)return {image:false,missing:false}
 const asset=findPortraitAsset(profile,assets)
 return {asset,image:!!asset&&isPortraitImageAsset(asset),missing:!asset}
}

/** 五视图逐项预览与来源/授权状态，用于档案编辑、卡片与选图回显。 */
export function portraitViewPreviews(profile:Pick<CharacterProfile,'portraitAssetId'> & {portraitViews?:unknown},assets:Asset[]):PortraitViewPreview[]{
 const views=profilePortraitViews(profile),result:PortraitViewPreview[]=[]
 for(const view of PORTRAIT_VIEWS){
  const assetId=views[view]
  if(!assetId)continue
  const asset=assets.find(item=>item.id===assetId)
  result.push({view,label:PORTRAIT_VIEW_NAMES[view],assetId,asset,image:!!asset&&isPortraitImageAsset(asset),missing:!asset})
 }
 return result
}

export function portraitViewStates(profile:Pick<CharacterProfile,'portraitAssetId'|'portraitAllowed'|'rightsNote'> & {portraitViews?:unknown},assets:Asset[]):PortraitViewState[]{
 const views=profilePortraitViews(profile),result:PortraitViewState[]=[]
 for(const view of PORTRAIT_VIEWS){
  const assetId=views[view]
  if(!assetId)continue
  const asset=assets.find(item=>item.id===assetId)
  const image=!!asset&&isPortraitImageAsset(asset)
  const reuseBlocked=!asset?'素材缺失或已移除':!image?'素材不是图片':reuseBlockedReason(asset,assets)
  result.push({view,label:PORTRAIT_VIEW_NAMES[view],assetId,asset,image,missing:!asset,reuseBlocked})
 }
 return result
}

/** 肖像复用授权当前是否仍然有效：授权说明存在，且每个已绑定视图都是已批准、根授权有效的图片。 */
export function portraitAuthorizationIssues(profile:Pick<CharacterProfile,'portraitAssetId'|'portraitAllowed'|'rightsNote'> & {portraitViews?:unknown},assets:Asset[]):string[]{
 if(profile.portraitAllowed!==true)return []
 const issues:string[]=[]
 if(!String(profile.rightsNote??'').trim())issues.push('缺少肖像授权说明')
 const states=portraitViewStates(profile,assets)
 if(!states.length)issues.push('尚未绑定肖像视图素材')
 for(const state of states){
  if(!state.asset)issues.push(`视图「${state.label}」素材缺失`)
  else if(!state.image)issues.push(`视图「${state.label}」素材不是图片`)
  else if(state.reuseBlocked)issues.push(`视图「${state.label}」尚不允许复用：${state.reuseBlocked}`)
 }
 return issues
}

export function primaryPortraitPreview(profile:Pick<CharacterProfile,'portraitAssetId'> & {portraitViews?:unknown},assets:Asset[]):PortraitViewPreview|undefined{
 const previews=portraitViewPreviews(profile,assets)
 return previews.find(item=>item.image)??previews[0]
}

export function matchesCharacterProfile(profile:CharacterProfile,filters:CharacterProfileFilters={}):boolean{
 const authorization=filters.authorization??'ALL'
 if(authorization==='AUTHORIZED'&&!(profile.voiceAllowed||profile.portraitAllowed))return false
 if(authorization==='VOICE'&&!profile.voiceAllowed)return false
 if(authorization==='PORTRAIT'&&!profile.portraitAllowed)return false
 if(authorization==='DRAFT'&&(profile.voiceAllowed||profile.portraitAllowed))return false
 if(filters.tag&&!(profile.tags??[]).includes(filters.tag))return false
 const keyword=String(filters.keyword??'').trim().toLowerCase()
 if(!keyword)return true
 return [profile.name,profile.ageGroup,profile.faceShape,profile.appearance,profile.rightsNote,safeDraftSourceUrl(profile.sourceUrl),profile.voiceRoleId,profile.voiceVersion,...(profile.voiceTraits??[]),...(profile.tags??[])].some(value=>String(value??'').toLowerCase().includes(keyword))
}

export function filterCharacterProfiles(profiles:CharacterProfile[],filters:CharacterProfileFilters={}):CharacterProfile[]{
 return profiles.filter(profile=>matchesCharacterProfile(profile,filters))
}

export function collectCharacterTags(profiles:CharacterProfile[]):string[]{
 const tags=new Set<string>()
 for(const profile of profiles)for(const tag of profile.tags??[])tags.add(tag)
 return [...tags].sort((a,b)=>a.localeCompare(b,'zh-CN'))
}

export function profileCastBindings(profile:Pick<CharacterProfile,'id'|'revision'|'voiceAllowed'|'rightsNote'|'voiceRoleId'|'voiceVersion'>,projects:Pick<Project,'id'|'title'|'voiceCast'>[]):CharacterProfileBinding[]{
 const bindings:CharacterProfileBinding[]=[]
 for(const project of projects){
  for(const entry of project.voiceCast??[]){
   if(entry.profileId!==profile.id)continue
   const stale=entry.profileRevision!==profile.revision||!profile.voiceAllowed||!String(profile.rightsNote??'').trim()||profile.voiceRoleId!==entry.roleId||profile.voiceVersion!==entry.version
   bindings.push({projectId:project.id,projectTitle:project.title,speaker:entry.speaker,roleId:entry.roleId,name:entry.name,version:entry.version,profileRevision:entry.profileRevision,stale})
  }
 }
 return bindings
}

export function previewCharacterSearch(queryInput:unknown,kindInput:unknown,providerInput:unknown='trusted'):CharacterSearchPreview{
 if(kindInput!=='voice'&&kindInput!=='portrait')throw new Error('素材类型须为声音或肖像')
 if(typeof queryInput!=='string')throw new Error('搜索关键词须为 1–300 字且不能包含控制字符')
 const query=queryInput.trim()
 if(!query||query.length>MAX_CHARACTER_SEARCH_QUERY||hasQueryControl(query))throw new Error('搜索关键词须为 1–300 字且不能包含控制字符')
 let provider:'commons'|undefined
 if(providerInput===undefined||providerInput===null||providerInput===''||providerInput==='trusted'||providerInput==='default')provider=undefined
 else if(providerInput==='commons'){
  if(kindInput!=='portrait')throw new Error('Commons 免费公开图片仅支持肖像检索')
  provider='commons'
 }else throw new Error('素材搜索提供方无效')
 const request:CharacterSearchRequest={action:'character_search',query,kind:kindInput,confirmed:true}
 if(provider)request.provider=provider
 return {query,kind:kindInput,request}
}

export function buildCharacterSearchRequest(input:{query:unknown;kind:unknown;confirmed?:unknown;provider?:unknown}):CharacterSearchRequest{
 if(input.confirmed!==true)throw new Error('请先确认由你主动发起本次外部素材搜索')
 return previewCharacterSearch(input.query,input.kind,input.provider??'trusted').request
}

export function parseCharacterSearchResponse(data:unknown):CharacterSearchOutcome{
 const source=data&&typeof data==='object'&&!Array.isArray(data)?data as Record<string,unknown>:{}
 const results:CharacterSearchCandidate[]=Array.isArray(source.results)?source.results.flatMap(raw=>{
  if(!raw||typeof raw!=='object'||Array.isArray(raw))return []
  const item=raw as Record<string,unknown>
  const rawUrl=typeof item.url==='string'?item.url.trim():''
  const safeUrl=safeCandidateLink(rawUrl)
  const candidate:CharacterSearchCandidate={title:typeof item.title==='string'&&item.title.trim()?item.title.trim().slice(0,500):'未命名来源',url:safeUrl,snippet:typeof item.snippet==='string'?item.snippet.trim().slice(0,2000):'',safeUrl}
  if(typeof item.pageId==='number'&&Number.isSafeInteger(item.pageId)&&item.pageId>0&&item.pageId<=2_000_000_000)candidate.pageId=item.pageId
  if(typeof item.license==='string'&&item.license.trim())candidate.license=item.license.trim().slice(0,120)
  if(typeof item.author==='string'&&item.author.trim())candidate.author=item.author.trim().slice(0,300)
  return [candidate]
 }):[]
 const note=typeof source.note==='string'?source.note.trim():''
 return {results,note}
}

export function buildPortraitFetchRequest(input:{pageId:unknown;confirmed?:unknown}):PortraitFetchRequest{
 if(input.confirmed!==true)throw new Error('请先确认由你主动获取该 Wikimedia Commons 公开图片')
 const pageId=input.pageId
 if(typeof pageId!=='number'||!Number.isSafeInteger(pageId)||pageId<=0||pageId>2_000_000_000)throw new Error('Commons 文件编号须为正整数')
 return {action:'portrait_fetch',pageId,confirmed:true}
}

export function isAllowedPortraitLicense(value:unknown):boolean{
 if(typeof value!=='string')return false
 const text=value.trim().toLowerCase()
 return text==='cc0 1.0'||text==='cc0'||text==='public domain'
}

export function decodePortraitImageBase64(value:unknown):Uint8Array{
 if(typeof value!=='string')throw new Error('图片数据格式无效')
 const text=value.trim()
 if(!text)throw new Error('图片内容为空')
 if(text.length>Math.ceil(MAX_PORTRAIT_IMAGE_BYTES*4/3)+8)throw new Error('图片超过 2 MB 大小上限')
 if(text.length%4!==0||!/^[A-Za-z0-9+/]+={0,2}$/.test(text))throw new Error('图片数据格式无效')
 let raw:string
 try{raw=atob(text)}catch{throw new Error('图片数据格式无效')}
 const bytes=new Uint8Array(raw.length)
 for(let index=0;index<raw.length;index++)bytes[index]=raw.charCodeAt(index)
 if(!bytes.length)throw new Error('图片内容为空')
 if(bytes.length>MAX_PORTRAIT_IMAGE_BYTES)throw new Error('图片超过 2 MB 大小上限')
 return bytes
}

export function validatePortraitImageBytes(bytes:Uint8Array,mime:unknown):'image/jpeg'|'image/png'{
 if(mime!=='image/jpeg'&&mime!=='image/png')throw new Error('仅支持 JPEG 或 PNG 图片')
 if(bytes.length>MAX_PORTRAIT_IMAGE_BYTES)throw new Error('图片超过 2 MB 大小上限')
 if(mime==='image/jpeg'){
  if(bytes.length<4||bytes[0]!==0xff||bytes[1]!==0xd8||bytes[2]!==0xff)throw new Error('图片内容不是有效的 JPEG 或与声明类型不一致')
 }else if(bytes.length<8||bytes[0]!==0x89||bytes[1]!==0x50||bytes[2]!==0x4e||bytes[3]!==0x47||bytes[4]!==0x0d||bytes[5]!==0x0a||bytes[6]!==0x1a||bytes[7]!==0x0a){
  throw new Error('图片内容不是有效的 PNG 或与声明类型不一致')
 }
 return mime
}

export async function sha256Hex(bytes:Uint8Array):Promise<string>{
 const subtle=globalThis.crypto?.subtle
 if(!subtle)throw new Error('当前环境不支持浏览器 SHA-256 校验，无法核对图片')
 const copy=new Uint8Array(bytes)
 const digest=await subtle.digest('SHA-256',copy.buffer as ArrayBuffer)
 return [...new Uint8Array(digest)].map(byte=>byte.toString(16).padStart(2,'0')).join('')
}

export function parsePortraitFetchResponse(data:unknown):ParsedPortraitImage{
 if(!data||typeof data!=='object'||Array.isArray(data))throw new Error('取图响应无效')
 const source=data as Record<string,unknown>
 const rawBase64=typeof source.imageBase64==='string'?source.imageBase64.trim():''
 if(!rawBase64)throw new Error('取图响应缺少图片数据')
 const bytes=decodePortraitImageBase64(rawBase64)
 const rawMime=source.mime
 const mime=validatePortraitImageBytes(bytes,rawMime)
 const rawSource=typeof source.sourceUrl==='string'?source.sourceUrl.trim():''
 const sourceUrl=safeCandidateLink(rawSource)
 if(!sourceUrl)throw new Error('来源页地址无效或不安全')
 const rawLicense=source.license
 if(typeof rawLicense!=='string'||!isAllowedPortraitLicense(rawLicense))throw new Error('仅支持 CC0 或明确公有领域的公开图片')
 const license=rawLicense.trim()
 const rawAuthor=source.author
 if(typeof rawAuthor!=='string')throw new Error('图片来源缺少作者信息')
 const author=rawAuthor.trim().slice(0,300)||'未提供署名'
 const rawTitle=source.title
 if(typeof rawTitle!=='string'||!rawTitle.trim())throw new Error('图片来源缺少标题信息')
 const title=rawTitle.trim().slice(0,300)
 const rawSha=source.sha256
 if(typeof rawSha!=='string'||!/^[a-f0-9]{64}$/i.test(rawSha.trim()))throw new Error('图片来源校验值无效')
 const sha256=rawSha.trim().toLowerCase()
 return {imageBase64:rawBase64,mime,sourceUrl,license,author,title,sha256,bytes}
}

export async function verifyPortraitImagePayload(data:unknown):Promise<VerifiedPortraitImage>{
 const parsed=parsePortraitFetchResponse(data)
 const actual=await sha256Hex(parsed.bytes)
 if(actual!==parsed.sha256)throw new Error('图片 SHA-256 校验不一致，未保存任何素材')
 return {...parsed,verified:true}
}

export function findPortraitAssetDuplicate(assets:Asset[],sha256:string):Asset|undefined{
 const target=String(sha256??'').trim().toLowerCase()
 if(!/^[a-f0-9]{64}$/.test(target))return undefined
 return assets.find(asset=>typeof asset.sha256==='string'&&asset.sha256.trim().toLowerCase()===target)
}

export function buildPortraitAssetMetadata(input:{title:string;sourceUrl:string;license:string;author:string;mime:string;pageId?:number}):PortraitAssetMetadata{
 const mime=input.mime==='image/png'?'image/png':'image/jpeg'
 const rawTitle=String(input.title??'').replace(/[\u0000-\u001f\u007f\\/:*?"<>|]+/g,' ').replace(/\s+/g,' ').trim()
 const base=(rawTitle.replace(/\.(?:jpe?g|png)$/i,'').trim()||`commons_${input.pageId??'portrait'}`).slice(0,80)
 const name=base+(mime==='image/png'?'.png':'.jpg')
 const license=String(input.license??'').trim()
 const author=String(input.author??'').trim()||'未提供署名'
 const title=String(input.title??'').trim()||name
 const sourceUrl=String(input.sourceUrl??'').trim()
 const source=`Wikimedia Commons 免费来源 · 许可：${license} · 作者：${author} · 来源页：${sourceUrl}`
 const tags:string[]=[]
 for(const raw of ['Wikimedia Commons','公开图片',license?`许可 ${license}`:'']){
  const tag=raw.trim().slice(0,50)
  if(tag&&!tags.includes(tag))tags.push(tag)
 }
 const pagePart=input.pageId?`Commons 文件编号：${input.pageId}\n`:''
 const rightsNote=(`公开来源页：${sourceUrl}\n${pagePart}许可：${license}\n作者：${author}\n标题：${title}\n用途限制：仅可使用 Wikimedia Commons 允许许可（CC0 或明确公有领域）的公开图片；请遵守来源页的署名、许可与用途限制，不得暗示作者或模特认可；导入不会自动确认声音克隆或肖像复用授权。`).slice(0,MAX_PORTRAIT_RIGHTS_NOTE)
 return {name,source,tags,rightsNote}
}

export function buildCharacterExtractRequest(input:{role:unknown;source:unknown;rightsNote:unknown;voiceAllowed:unknown}):CharacterExtractRequest{
 if(typeof input.role!=='string'||!CHARACTER_ROLE_PATTERN.test(input.role.trim()))throw new Error('角色编号须为 3–32 位小写字母、数字或下划线，且以字母开头')
 const source=extractSourceUrl(input.source)
 if(typeof input.rightsNote!=='string')throw new Error('请填写素材权利说明')
 const note=input.rightsNote.replace(/\s+/g,' ').trim()
 if(!note||note.length>MAX_CHARACTER_EXTRACT_RIGHTS_NOTE)throw new Error('权利说明须为 1–1000 字')
 if(input.voiceAllowed!==true)throw new Error('请先确认已获得该素材用于声音角色的授权')
 return {action:'character_extract',role:input.role.trim(),source,rightsNote:note,voiceAllowed:true}
}

export function parseSpeechJob(data:unknown):CharacterVoiceJob{
 if(!data||typeof data!=='object'||Array.isArray(data))throw new Error('任务状态无效')
 const item=data as Record<string,unknown>
 const id=typeof item.id==='string'?item.id:''
 const status=item.status
 if(!id||!['queued','running','done','failed'].includes(String(status)))throw new Error('任务状态无效')
 return {id,role:typeof item.role==='string'?item.role:'',status:status as CharacterVoiceJob['status'],message:typeof item.message==='string'?item.message:''}
}

export function parseVoiceList(data:unknown):VoiceListOutcome{
 const source=data&&typeof data==='object'&&!Array.isArray(data)?data as Record<string,unknown>:{}
 const roles:VoiceListRole[]=Array.isArray(source.roles)?source.roles.flatMap(raw=>{
  if(!raw||typeof raw!=='object'||Array.isArray(raw))return []
  const item=raw as Record<string,unknown>
  if(typeof item.id!=='string'||!item.id)return []
  const clips=Array.isArray(item.clips)?item.clips.flatMap(clip=>clip&&typeof clip==='object'&&!Array.isArray(clip)?[{start:typeof (clip as Record<string,unknown>).start==='number'?(clip as Record<string,unknown>).start as number:undefined,end:typeof (clip as Record<string,unknown>).end==='number'?(clip as Record<string,unknown>).end as number:undefined}]:[]):[]
  const samples=Array.isArray(item.samples)?item.samples.flatMap(sample=>sample&&typeof sample==='object'&&!Array.isArray(sample)&&typeof (sample as Record<string,unknown>).file==='string'?[{file:(sample as Record<string,string>).file}]:[]):[]
  return [{id:item.id,name:typeof item.name==='string'&&item.name.trim()?item.name.trim():item.id,version:typeof item.version==='string'?item.version.trim():null,selected:typeof item.selected==='number'&&Number.isInteger(item.selected)?item.selected:null,clips,samples}]
 }):[]
 return {roles,mimoConfigured:source.mimoConfigured===true,storage:source.storage==='mysql'?'mysql':'local'}
}

export function selectedVoiceRoles(roles:VoiceListRole[]):SelectedVoiceRole[]{
 const seen=new Set<string>(),selected:SelectedVoiceRole[]=[]
 for(const role of roles){
  if(typeof role.id!=='string'||!role.id||seen.has(role.id))continue
  if(typeof role.version!=='string'||!role.version.trim()||typeof role.selected!=='number'||!Number.isInteger(role.selected)||role.selected<1)continue
  seen.add(role.id);selected.push({...role,version:role.version.trim(),selected:role.selected})
 }
 return selected
}

export function findSelectedVoiceRole(roles:VoiceListRole[],roleId:string,version:string):SelectedVoiceRole|undefined{
 if(!roleId||!version)return undefined
 return selectedVoiceRoles(roles).find(role=>role.id===roleId&&role.version===version)
}

export function voiceAuditionRequest(role:SelectedVoiceRole):{action:'audio';role:string;kind:'vocals';name:number}{
 return {action:'audio',role:role.id,kind:'vocals',name:role.selected}
}

export async function speechVoiceRequest<T=any>(body:object,fetcher:(url:string,init:RequestInit)=>Promise<Response>=fetch):Promise<T>{
 const response=await fetcher(SPEECH_VOICE_ENDPOINT,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)})
 let result:any=null
 try{result=await response.json()}catch{}
 if(!response.ok){
  const message=typeof result?.message==='string'&&result.message?result.message:'配音服务请求失败'
  throw Object.assign(new Error(message),{status:response.status})
 }
 return result?.data as T
}
