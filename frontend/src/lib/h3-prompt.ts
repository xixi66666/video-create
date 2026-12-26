import type {VisualCharacter,VisualCharacterSnapshot} from './visual-character.ts'
import {characterViewNames,isCharacterView} from './visual-character.ts'
import {framesToSeconds,formatSeconds,tailClipLabel} from './shot-guide.ts'
import {h3ReferenceMode,h3RoleLabel,h3RoleNames,h3RoleScope,h3RoleScopes,isH3Role} from './local-reference.ts'

export const H3_BLOCK_START='【参考与特征】'
export const H3_BLOCK_END='【/参考与特征】'

export interface PromptReference {candidateId:string;role:string;characterId?:string;view?:string;characterSnapshot?:VisualCharacterSnapshot}
export interface PromptGuide {kind:string;candidateId?:string;assetId?:string;frameIndex:number;clipFrames?:number}
export interface PromptBuildInput {
 references?:PromptReference[]
 videoReferences?:{candidateId:string}[]
 audioReferences?:{assetId:string}[]
 guides?:PromptGuide[]
 characters?:VisualCharacter[]
 legacyAudio?:boolean
 names?:Record<string,string>
 candidateNames?:Record<string,string>
}

export interface PromptTagRequirement {tag:string;label:string}

export function promptTagRequirements(input:PromptBuildInput){
 const pictures=(input.references??[]).map((reference,index)=>({tag:`<Picture ${index+1}>`,label:`图片参考 ${index+1}${isH3Role(reference.role)?` · ${h3RoleNames[reference.role]}`:''}`}))
 const videos=(input.videoReferences??[]).map((_,index)=>({tag:`<Video ${index+1}>`,label:`视频参考 ${index+1}`}))
 const audioCount=(input.audioReferences??[]).length+(input.legacyAudio?1:0)
 const audios=Array.from({length:audioCount},(_,index)=>({tag:`<Audio ${index+1}>`,label:`音频参考 ${index+1}`}))
 return {pictures,videos,audios,all:[...pictures,...videos,...audios]}
}

export function missingPromptTags(prompt:string,input:PromptBuildInput){
 const {all}=promptTagRequirements(input)
 return all.filter(item=>!prompt.includes(item.tag)).map(item=>item.tag)
}

function snapshotFor(reference:PromptReference,input:PromptBuildInput){
 if(reference.characterId){
  const snapshot=reference.characterSnapshot
  if(snapshot)return snapshot
  const character=input.characters?.find(item=>item.id===reference.characterId)
  if(character)return {id:character.id,name:character.name,description:character.description,revision:character.revision}
  return {id:reference.characterId,name:reference.characterId,description:'',revision:0}
 }
 return undefined
}

export function buildH3PromptLines(input:PromptBuildInput){
 const lines:string[]=[]
 const names=input.names??{}
 const candidateNames=input.candidateNames??{}
 const mode=h3ReferenceMode(input.references)
 for(const [index,reference] of (input.references??[]).entries()){
  const tag=`<Picture ${index+1}>`
  if(reference.role==='CHARACTER'){
   const character=snapshotFor(reference,input)
   const view=isCharacterView(reference.view)?characterViewNames[reference.view]:reference.view
   const description=character?.description?.trim()||'保持该角色外观一致'
   const name=character?.name??'未绑定角色'
   const manual=!character&&candidateNames[reference.candidateId]?`（手动人物图片：${candidateNames[reference.candidateId]}）`:''
   const dual=mode==='DUAL'?'只看这张图里的身份与服饰，忽略它的背景、光色和机位；':''
   lines.push(`${tag} 角色「${name}」${view?`（${view}）`:''}${manual}：${description}（${dual}仅约束「${name}」这一角色的外观与服装，不与其他角色混用）`)
  }else if(reference.role==='SCENE'){
   lines.push(`${tag} 场景参考（${h3RoleScopes.SCENE}）`)
  }else if(reference.role==='CAMERA'){
   const dual=mode==='DUAL'?'同时参考环境布局、前后遮挡与光色；机位及景别以该图为准；不替换人物身份或服装':h3RoleScopes.CAMERA
   lines.push(`${tag} 目标机位参考（${dual}）`)
  }else if(reference.role==='STYLE'){
   lines.push(`${tag} 画面风格参考（色调、光线与质感）`)
  }else{
   lines.push(`${tag} 一般参考（${h3RoleScopes.GENERAL}）`)
  }
 }
 for(const [index] of (input.videoReferences??[]).entries()){
  lines.push(`<Video ${index+1}> 视频参考（主体动作、镜头运动与节奏）`)
 }
 for(const [index,reference] of (input.audioReferences??[]).entries()){
  lines.push(`<Audio ${index+1}> 音频参考「${names[reference.assetId]??reference.assetId}」（台词、说话人与语气）`)
 }
 if(input.legacyAudio)lines.push(`<Audio ${(input.audioReferences??[]).length+1}> 台词参考（说话人与口型）`)
 for(const guide of input.guides??[]){
  if(guide.kind==='AUDIO'){
   const label=names[guide.assetId??'']??guide.assetId??'音轨'
   lines.push(`音频引导：${label} 从第 ${guide.frameIndex} 帧（${formatSeconds(framesToSeconds(guide.frameIndex))} 秒）开始`)
  }else if(guide.kind==='TAIL'){
   const label=candidateNames[guide.candidateId??'']??names[guide.candidateId??'']??guide.candidateId??'视频候选'
   lines.push(`上镜尾段：${label} 从第 ${guide.frameIndex} 帧起使用末尾连续 ${guide.clipFrames??0} 帧（${tailClipLabel((guide.clipFrames??5) as 5|22|39)}）`)
  }else{
   const label=candidateNames[guide.candidateId??'']??names[guide.candidateId??'']??guide.candidateId??'图片候选'
   lines.push(`定帧引导：第 ${guide.frameIndex} 帧（${formatSeconds(framesToSeconds(guide.frameIndex))} 秒）使用 ${label}`)
  }
 }
 return lines
}

export function composeH3Prompt(existing:string,input:PromptBuildInput){
 const lines=buildH3PromptLines(input)
 const start=existing.indexOf(H3_BLOCK_START),end=existing.indexOf(H3_BLOCK_END)
 const hasBlock=start>=0&&end>start
 if(!lines.length)return hasBlock?stripGeneratedPromptBlock(existing):existing
 const block=`${H3_BLOCK_START}\n${lines.join('\n')}\n${H3_BLOCK_END}`
 if(hasBlock){
  const before=existing.slice(0,start).trimEnd(),after=existing.slice(end+H3_BLOCK_END.length).trimStart()
  return [before,block,after].filter(Boolean).join('\n\n')
 }
 const trimmed=existing.trim()
 return trimmed?`${trimmed}\n\n${block}`:block
}

export function hasGeneratedPromptBlock(existing:string){
 return existing.includes(H3_BLOCK_START)&&existing.includes(H3_BLOCK_END)
}

export function h3ReferencePreview(input:PromptBuildInput){
 const candidateNames=input.candidateNames??{}
 const mode=h3ReferenceMode(input.references)
 return (input.references??[]).map((reference,index)=>{
  const role=isH3Role(reference.role)?reference.role:'GENERAL'
  const character=role==='CHARACTER'?snapshotFor(reference,input):undefined
  const view=role==='CHARACTER'&&reference.view?(isCharacterView(reference.view)?characterViewNames[reference.view]:reference.view):''
  let binding=h3RoleLabel(role)
  if(role==='CHARACTER'){
   if(reference.characterId&&reference.view)binding=`角色：${character?.name??reference.characterId}${view?` · ${view}`:''}${reference.characterSnapshot?` · 版本 ${reference.characterSnapshot.revision}`:''}`
   else if(reference.characterId||reference.view)binding='角色绑定不完整（须同时提供角色和视图）'
   else binding='手动人物图片（未绑定角色视图）'
  }
  const scope=mode==='DUAL'&&role==='CHARACTER'?'只看身份与服饰，忽略其背景、光色和机位。':mode==='DUAL'&&role==='CAMERA'?'同时参考环境布局、前后遮挡与光色；机位及景别以该图为准，不替换人物。':h3RoleScope(role)
  return {
   key:`${index}-${reference.candidateId}-${reference.role}-${reference.characterId??''}-${reference.view??''}`,
   tag:`<Picture ${index+1}>`,
   candidateId:reference.candidateId,
   name:candidateNames[reference.candidateId]??reference.candidateId,
   role,
   roleName:h3RoleLabel(role),
   binding,
   scope,
  }
 })
}

export function stripGeneratedPromptBlock(existing:string){
 const start=existing.indexOf(H3_BLOCK_START),end=existing.indexOf(H3_BLOCK_END)
 if(start<0||end<=start)return existing
 const before=existing.slice(0,start).trimEnd(),after=existing.slice(end+H3_BLOCK_END.length).trimStart()
 return [before,after].filter(Boolean).join('\n\n')
}

export function h3PromptSummary(input:PromptBuildInput){
 return buildH3PromptLines(input).join('\n')
}
