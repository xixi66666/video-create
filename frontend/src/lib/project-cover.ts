import {assetTypeKind} from './asset-library.ts'
import type {Asset,Project} from './domain.ts'

export type ProjectCover={
 fallback:{src:string;hue:number;mirror:boolean}
 candidates:{kind:'image'|'video';src:string}[]
}

type Fallback=ProjectCover['fallback']
type Candidate=ProjectCover['candidates'][number]
type CandidateKind=Candidate['kind']
interface MediaEntry {kind:CandidateKind;fileRef:string;time:number|null;id:string;index:number}
interface ProjectEntry {project:Project;time:number|null;index:number}

const POSTER_NAMES=['blue','sage','apricot','aurora','dunes','harbor'] as const
const POSTER_SET=new Set<string>(POSTER_NAMES)
const ROUND_HUES=[0,150,300,90,240,30,180,330,120,270,60,210] as const
const FILE_REF_PATTERN=/^\/api\/v1\/files\/[a-zA-Z0-9_-]+$/

function parseTime(value:unknown):number|null{
 if(typeof value!=='string')return null
 const text=value.trim()
 if(!text)return null
 const time=Date.parse(text)
 return Number.isFinite(time)?time:null
}

function compareText(left:unknown,right:unknown){
 const a=typeof left==='string'?left:''
 const b=typeof right==='string'?right:''
 return a<b?-1:a>b?1:0
}

function timeOrder(left:number|null,right:number|null,ascending:boolean){
 if(left===right)return 0
 if(left===null)return 1
 if(right===null)return -1
 return ascending?left-right:right-left
}

function isUsableFileRef(value:unknown):value is string{
 return typeof value==='string'&&value.trim()===value&&FILE_REF_PATTERN.test(value)
}

function defaultFallback(index:number):Fallback{
 const round=Math.floor(index/POSTER_NAMES.length)
 const name=POSTER_NAMES[index%POSTER_NAMES.length]
 const hue=ROUND_HUES[round%ROUND_HUES.length]
 return {src:`/studio/${name}.svg`,hue,mirror:round>0}
}

function sampleFallback(poster:unknown):Fallback{
 const name=typeof poster==='string'&&POSTER_SET.has(poster)?poster:'blue'
 return {src:`/studio/${name}.svg`,hue:0,mirror:false}
}

function projectOrder(left:ProjectEntry,right:ProjectEntry){
 return timeOrder(left.time,right.time,true)||compareText(left.project.id,right.project.id)||left.index-right.index
}

function mediaOrder(left:MediaEntry,right:MediaEntry){
 if(left.kind!==right.kind)return left.kind==='image'?-1:1
 return timeOrder(left.time,right.time,false)||compareText(left.id,right.id)||compareText(left.fileRef,right.fileRef)||left.index-right.index
}

function groupMedia(assets:readonly Asset[]){
 const grouped=new Map<string,MediaEntry[]>()
 if(!Array.isArray(assets))return grouped
 for(let index=0;index<assets.length;index++){
  const asset=assets[index]
  if(!asset||typeof asset!=='object')continue
  if(typeof asset.projectId!=='string'||!isUsableFileRef(asset.fileRef))continue
  const type=assetTypeKind(asset)
  if(type!=='IMAGE'&&type!=='VIDEO')continue
  const entry:MediaEntry={kind:type==='IMAGE'?'image':'video',fileRef:asset.fileRef,time:parseTime(asset.createdAt),id:typeof asset.id==='string'?asset.id:'',index}
  const list=grouped.get(asset.projectId)
  if(list)list.push(entry)
  else grouped.set(asset.projectId,[entry])
 }
 return grouped
}

function buildCandidates(entries:MediaEntry[]|undefined):Candidate[]{
 if(!entries?.length)return []
 const ordered=entries.slice().sort(mediaOrder)
 const seen=new Set<string>()
 const candidates:Candidate[]=[]
 for(const entry of ordered){
  if(seen.has(entry.fileRef))continue
  seen.add(entry.fileRef)
  candidates.push({kind:entry.kind,src:entry.fileRef})
 }
 return candidates
}

export function buildProjectCovers(projects:readonly Project[],assets:readonly Asset[]):Map<string,ProjectCover>{
 const covers=new Map<string,ProjectCover>()
 const projectList=Array.isArray(projects)?projects.filter((project):project is Project=>!!project&&typeof project==='object'):[]
 const grouped=groupMedia(assets)
 const nonSample=projectList
  .map((project,index)=>({project,index,time:parseTime(project.createdAt)}))
  .filter(entry=>!entry.project.sample)
  .sort(projectOrder)
 const assigned=new Map<string,Fallback>()
 for(let index=0;index<nonSample.length;index++)assigned.set(nonSample[index].project.id,defaultFallback(index))
 for(const project of projectList){
  const fallback=project.sample?sampleFallback(project.poster):{...(assigned.get(project.id)??defaultFallback(0))}
  covers.set(project.id,{fallback,candidates:buildCandidates(grouped.get(project.id))})
 }
 return covers
}
