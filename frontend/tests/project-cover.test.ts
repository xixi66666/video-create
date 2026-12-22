import test from 'node:test'
import assert from 'node:assert/strict'
import {buildProjectCovers} from '../src/lib/project-cover.ts'
import type {ProjectCover} from '../src/lib/project-cover.ts'
import type {Asset,Project} from '../src/lib/domain.ts'

const at=(minute:number)=>new Date(Date.UTC(2026,0,1,0,minute)).toISOString()
const project=(id:string,createdAt:string,overrides:Partial<Project>={}):Project=>({
 id,title:id,brief:'',template:'SCREENCAST',platforms:['DOUYIN'],budget:100,sample:false,poster:'blue',createdAt,status:'ACTIVE',nodes:{},approvals:{},bindings:{},nodeBindings:{},...overrides,
})
const asset=(id:string,projectId:string,fileRef:string,createdAt:string,overrides:Partial<Asset>={}):Asset=>({
 id,name:`${id}.png`,type:'image/png',size:10,source:'测试上传',fileRef,projectId,createdAt,...overrides,
})
const cover=(covers:Map<string,ProjectCover>,id:string)=>{const value=covers.get(id);assert.ok(value,`缺少 ${id} 的封面`);return value}
const summary=(covers:Map<string,ProjectCover>)=>[...covers.entries()].sort(([left],[right])=>left.localeCompare(right))

test('非示例作品全部 poster=blue 时按创建顺序轮分 6 款并形成至少 12 款不同视觉',()=>{
 const names=['blue','sage','apricot','aurora','dunes','harbor']
 const chronological=Array.from({length:18},(_,index)=>project(`p${String(index+1).padStart(2,'0')}`,at(index),{poster:'blue'}))
 const covers=buildProjectCovers([...chronological].reverse(),[])
 assert.equal(covers.size,18)
 for(let index=0;index<chronological.length;index++){
  const item=cover(covers,chronological[index].id)
  assert.equal(item.fallback.src,`/studio/${names[index%6]}.svg`)
  if(index<6){
   assert.equal(item.fallback.hue,0)
   assert.equal(item.fallback.mirror,false)
  }else{
   assert.notEqual(item.fallback.hue,0)
   assert.equal(item.fallback.mirror,true)
  }
  assert.deepEqual(item.candidates,[])
 }
 const firstTwelve=chronological.slice(0,12).map(item=>JSON.stringify(cover(covers,item.id).fallback))
 assert.equal(new Set(firstTwelve).size,12)
 const legacy=buildProjectCovers([project('legacy',at(0),{poster:'harbor'})],[])
 assert.deepEqual(cover(legacy,'legacy').fallback,{src:'/studio/blue.svg',hue:0,mirror:false})
})

test('示例作品不占默认轮换、无素材保留原图，无效例图安全回退',()=>{
 const projects=[
  project('sample_sage',at(10),{sample:true,poster:'sage'}),
  project('p_new',at(2)),
  project('sample_invalid',at(11),{sample:true,poster:'../evil.svg'}),
  project('sample_aurora',at(12),{sample:true,poster:'aurora'}),
  project('sample_empty',at(13),{sample:true,poster:''}),
  project('sample_missing',at(14),{sample:true,poster:undefined as never}),
  project('p_old',at(1)),
 ]
 const covers=buildProjectCovers(projects,[])
 assert.deepEqual(cover(covers,'sample_sage').fallback,{src:'/studio/sage.svg',hue:0,mirror:false})
 assert.deepEqual(cover(covers,'sample_aurora').fallback,{src:'/studio/aurora.svg',hue:0,mirror:false})
 assert.deepEqual(cover(covers,'sample_invalid').fallback,{src:'/studio/blue.svg',hue:0,mirror:false})
 assert.deepEqual(cover(covers,'sample_empty').fallback,{src:'/studio/blue.svg',hue:0,mirror:false})
 assert.deepEqual(cover(covers,'sample_missing').fallback,{src:'/studio/blue.svg',hue:0,mirror:false})
 assert.deepEqual(cover(covers,'p_old').fallback,{src:'/studio/blue.svg',hue:0,mirror:false})
 assert.deepEqual(cover(covers,'p_new').fallback,{src:'/studio/sage.svg',hue:0,mirror:false})
 for(const id of ['sample_sage','sample_invalid','sample_aurora','sample_empty','sample_missing'])assert.deepEqual(cover(covers,id).candidates,[])
})

test('按全量非示例作品从旧到新分配，打乱输入或 prepend 新项目不改变旧默认',()=>{
 const p1=project('p1',at(1)),p2=project('p2',at(2)),p3=project('p3',at(3))
 const newestFirst=buildProjectCovers([p3,p2,p1],[])
 const shuffled=buildProjectCovers([p1,p3,p2],[])
 assert.deepEqual(summary(newestFirst),summary(shuffled))
 assert.deepEqual(cover(newestFirst,'p1').fallback,{src:'/studio/blue.svg',hue:0,mirror:false})
 assert.deepEqual(cover(newestFirst,'p2').fallback,{src:'/studio/sage.svg',hue:0,mirror:false})
 assert.deepEqual(cover(newestFirst,'p3').fallback,{src:'/studio/apricot.svg',hue:0,mirror:false})
 const pNew=project('p_new',at(9))
 const added=buildProjectCovers([pNew,p3,p2,p1],[])
 for(const old of [p1,p2,p3])assert.deepEqual(cover(added,old.id).fallback,cover(newestFirst,old.id).fallback)
 assert.deepEqual(cover(added,'p_new').fallback,{src:'/studio/aurora.svg',hue:0,mirror:false})
})

test('同一时间按稳定顺序处理，异常或空日期落入确定且不挤占有效日期的位置',()=>{
 const tieA=project('tie_a',at(5)),tieB=project('tie_b',at(5))
 const first=buildProjectCovers([tieB,tieA],[]),second=buildProjectCovers([tieA,tieB],[])
 assert.deepEqual(summary(first),summary(second))
 assert.deepEqual(cover(first,'tie_a').fallback,{src:'/studio/blue.svg',hue:0,mirror:false})
 assert.deepEqual(cover(first,'tie_b').fallback,{src:'/studio/sage.svg',hue:0,mirror:false})
 const validOld=project('valid_old',at(1)),validNew=project('valid_new',at(2))
 const bad=project('bad_date','not-a-date'),empty=project('empty_date','   ')
 const covers=buildProjectCovers([empty,bad,validNew,validOld],[])
 const reversed=buildProjectCovers([validOld,empty,validNew,bad],[])
 assert.deepEqual(summary(covers),summary(reversed))
 assert.deepEqual(cover(covers,'valid_old').fallback,{src:'/studio/blue.svg',hue:0,mirror:false})
 assert.deepEqual(cover(covers,'valid_new').fallback,{src:'/studio/sage.svg',hue:0,mirror:false})
 assert.deepEqual(cover(covers,'bad_date').fallback,{src:'/studio/apricot.svg',hue:0,mirror:false})
 assert.deepEqual(cover(covers,'empty_date').fallback,{src:'/studio/aurora.svg',hue:0,mirror:false})
})

test('候选严格归属当前作品且仅接受后端 fileRef，图片优先再视频并各自新到旧',()=>{
 const projects=[project('p1',at(0),{poster:'blue'}),project('p2',at(1),{poster:'blue'})]
 const assets=[
  asset('other_project','p2','/api/v1/files/other',at(9)),
  asset('img_old','p1','/api/v1/files/img_old',at(1)),
  asset('video_new','p1','/api/v1/files/vid_new',at(8),{name:'v.mp4',type:'video/mp4'}),
  asset('audio_new','p1','/api/v1/files/audio',at(10),{name:'a.mp3',type:'audio/mpeg'}),
  asset('img_new','p1','/api/v1/files/img_new',at(5),{name:'n.jpg',type:'image/jpeg'}),
  asset('video_old','p1','/api/v1/files/vid_old',at(2),{name:'old.MOV',type:''}),
  asset('doc','p1','/api/v1/files/doc',at(11),{name:'s.pdf',type:'application/pdf'}),
  asset('img_mid','p1','/api/v1/files/img_mid',at(3)),
  asset('loose','','/api/v1/files/loose',at(12)),
  asset('external','p1','https://example.com/a.png',at(13)),
  asset('indexed','p1','indexeddb:local',at(14)),
  asset('bad_dot','p1','/api/v1/files/bad.png',at(15)),
  asset('bad_slash','p1','/api/v1/files/a/b',at(16)),
  asset('bad_empty','p1','/api/v1/files/',at(17)),
  asset('bad_query','p1','/api/v1/files/abc?x=1',at(18)),
  asset('bad_newline','p1','/api/v1/files/abc\n',at(19)),
  asset('bad_space','p1',' /api/v1/files/abc',at(20)),
  asset('bad_protocol','p1','//evil/api/v1/files/abc',at(21)),
 ]
 const covers=buildProjectCovers([...projects].reverse(),[...assets].reverse())
 assert.deepEqual(cover(covers,'p1').candidates,[
  {kind:'image',src:'/api/v1/files/img_new'},
  {kind:'image',src:'/api/v1/files/img_mid'},
  {kind:'image',src:'/api/v1/files/img_old'},
  {kind:'video',src:'/api/v1/files/vid_new'},
  {kind:'video',src:'/api/v1/files/vid_old'},
 ])
 assert.deepEqual(cover(covers,'p2').candidates,[{kind:'image',src:'/api/v1/files/other'}])
 assert.deepEqual(cover(covers,'p1').fallback,{src:'/studio/blue.svg',hue:0,mirror:false})
 assert.deepEqual(cover(covers,'p2').fallback,{src:'/studio/sage.svg',hue:0,mirror:false})
})

test('同一作品内重复 fileRef 去重，图片优先于同引用视频，跨作品同引用互不影响',()=>{
 const projects=[project('dup1',at(0)),project('dup2',at(1))]
 const assets=[
  asset('img_newer','dup1','/api/v1/files/shared',at(5)),
  asset('vid_newest','dup1','/api/v1/files/shared',at(9),{name:'v.mp4',type:'video/mp4'}),
  asset('img_older','dup1','/api/v1/files/shared',at(1)),
  asset('clip_old','dup1','/api/v1/files/clip',at(2),{name:'v.mp4',type:'video/mp4'}),
  asset('clip_new','dup1','/api/v1/files/clip',at(7),{name:'v.mp4',type:'video/mp4'}),
  asset('dup2_shared','dup2','/api/v1/files/shared',at(3)),
 ]
 const covers=buildProjectCovers(projects,assets)
 assert.deepEqual(cover(covers,'dup1').candidates,[
  {kind:'image',src:'/api/v1/files/shared'},
  {kind:'video',src:'/api/v1/files/clip'},
 ])
 assert.deepEqual(cover(covers,'dup2').candidates,[{kind:'image',src:'/api/v1/files/shared'}])
})

test('复用 assetTypeKind：无 MIME 扩展名与 MIME 均生效，音频、文档和未知类型被排除',()=>{
 const covers=buildProjectCovers([project('media',at(0))],[
  asset('img_ext','media','/api/v1/files/img_ext',at(2),{name:'pixel.PNG',type:''}),
  asset('vid_ext','media','/api/v1/files/vid_ext',at(5),{name:'clip.MOV',type:''}),
  asset('img_mime','media','/api/v1/files/img_mime',at(4),{name:'weird.bin',type:'image/webp'}),
  asset('vid_mime','media','/api/v1/files/vid_mime',at(1),{name:'look.png',type:'video/mp4'}),
  asset('audio_mime','media','/api/v1/files/audio_mime',at(9),{name:'voice.wav',type:'audio/wav'}),
  asset('audio_ext','media','/api/v1/files/audio_ext',at(8),{name:'song.mp3',type:''}),
  asset('doc_ext','media','/api/v1/files/doc_ext',at(7),{name:'notes.pdf',type:''}),
  asset('unknown','media','/api/v1/files/unknown',at(6),{name:'blob.bin',type:'application/octet-stream'}),
  asset('missing_fields','media','/api/v1/files/missing_fields',at(3),{name:undefined as never,type:undefined as never}),
 ])
 assert.deepEqual(cover(covers,'media').candidates,[
  {kind:'image',src:'/api/v1/files/img_mime'},
  {kind:'image',src:'/api/v1/files/img_ext'},
  {kind:'video',src:'/api/v1/files/vid_ext'},
  {kind:'video',src:'/api/v1/files/vid_mime'},
 ])
})

test('无可用素材仍预分配默认，示例有素材时保留原图回退并可使用媒体候选',()=>{
 assert.deepEqual(buildProjectCovers([],[]),new Map())
 const empty=buildProjectCovers([project('only_bad',at(1))],[
  asset('bad_audio','only_bad','/api/v1/files/bad_audio',at(2),{name:'x.mp3',type:'audio/mpeg'}),
  asset('bad_ref','only_bad','https://example.com/x.png',at(3)),
 ])
 assert.deepEqual(cover(empty,'only_bad').fallback,{src:'/studio/blue.svg',hue:0,mirror:false})
 assert.deepEqual(cover(empty,'only_bad').candidates,[])
 const sample=buildProjectCovers([project('sample_media',at(4),{sample:true,poster:'sage'})],[
  asset('s_video','sample_media','/api/v1/files/s_video',at(5),{name:'demo.mp4',type:'video/mp4'}),
  asset('s_image','sample_media','/api/v1/files/s_image',at(6)),
 ])
 assert.deepEqual(cover(sample,'sample_media').fallback,{src:'/studio/sage.svg',hue:0,mirror:false})
 assert.deepEqual(cover(sample,'sample_media').candidates,[
  {kind:'image',src:'/api/v1/files/s_image'},
  {kind:'video',src:'/api/v1/files/s_video'},
 ])
})

test('纯函数不修改原始 projects 与 assets 数组或对象，冻结输入也可安全调用',()=>{
 const projects=[project('p_late',at(2)),project('p_early',at(1)),project('sample_1',at(3),{sample:true,poster:'apricot'})]
 const assets=[asset('a_old','p_early','/api/v1/files/a_old',at(1)),asset('a_new','p_early','/api/v1/files/a_new',at(3)),asset('a_dup','p_early','/api/v1/files/a_old',at(4))]
 const projectsBefore=JSON.stringify(projects),assetsBefore=JSON.stringify(assets)
 const frozenProjects=Object.freeze(projects.map(item=>Object.freeze({...item})))
 const frozenAssets=Object.freeze(assets.map(item=>Object.freeze({...item})))
 const covers=buildProjectCovers(frozenProjects,frozenAssets)
 assert.equal(JSON.stringify(projects),projectsBefore)
 assert.equal(JSON.stringify(assets),assetsBefore)
 assert.deepEqual(cover(covers,'p_early').candidates,[
  {kind:'image',src:'/api/v1/files/a_old'},
  {kind:'image',src:'/api/v1/files/a_new'},
 ])
 assert.deepEqual(cover(covers,'p_late').fallback,{src:'/studio/sage.svg',hue:0,mirror:false})
})
