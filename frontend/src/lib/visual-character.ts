import type {VisualCandidate} from './visual-candidates.ts'

export const characterViews=['front','side','fullBody','expression','costume'] as const
export type CharacterView=typeof characterViews[number]
export const characterViewNames:Record<CharacterView,string>={front:'正面',side:'侧面',fullBody:'全身',expression:'表情',costume:'服装'}
export type VisualCharacterViews=Partial<Record<CharacterView,string>>
export interface VisualCharacter {id:string;name:string;description:string;views:VisualCharacterViews;revision:number;updatedAt:string}
export interface VisualCharacterSnapshot {id:string;name:string;description:string;revision:number}

export interface CharacterDraft {id:string;name:string;description:string;views:VisualCharacterViews}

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
