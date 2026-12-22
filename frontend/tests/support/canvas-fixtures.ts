import type {Page} from '@playwright/test'
import fs from 'node:fs'
import zlib from 'node:zlib'
import {createHash} from 'node:crypto'
import {applyCommand,initialState,makeProject,type Asset,type Catalog,type Project,type WorkspaceState} from '../../src/lib/domain'

/**
 * 创作画布浏览器集成测试的内存数据与接口模拟。
 * 所有作品、素材、候选均由本文件在内存构造，经 page.route 拦截；
 * 不连接真实后端、数据库或模型服务，也不向产品代码写入任何测试样本。
 */

const catalog=JSON.parse(fs.readFileSync(new URL('../../src/data/catalog.json',import.meta.url),'utf8')) as Catalog

export {catalog as canvasCatalog}

export const PROJECT_RICH='canvas_lighthouse'
export const PROJECT_EMPTY='canvas_empty'
export const RICH_TITLE='灯塔守望者'
export const EMPTY_TITLE='未开机的空白新作'
export const FIXED_CARD_IDS=['script','spoken','storyboard','cast','lottery'] as const
export const FIXED_TIMESTAMP='2026-02-14T08:00:00.000Z'

type Rgb=[number,number,number]
const clampByte=(value:number)=>Math.max(0,Math.min(255,Math.round(value)))
const mixRgb=(a:Rgb,b:Rgb,t:number):Rgb=>[a[0]+(b[0]-a[0])*t,a[1]+(b[1]-a[1])*t,a[2]+(b[2]-a[2])*t]

/* ---------- 本地插画：内存生成确定性 PNG 字节（不依赖外部文件、网络或产品代码） ---------- */

function crc32(data:Buffer){
 let crc=0xffffffff
 for(const byte of data){
  crc^=byte
  for(let i=0;i<8;i++)crc=(crc>>>1)^((crc&1)?0xedb88320:0)
 }
 return (crc^0xffffffff)>>>0
}

function pngChunk(type:string,data:Buffer){
 const length=Buffer.alloc(4);length.writeUInt32BE(data.length,0)
 const typeBytes=Buffer.from(type,'ascii')
 const crc=Buffer.alloc(4);crc.writeUInt32BE(crc32(Buffer.concat([typeBytes,data])),0)
 return Buffer.concat([length,typeBytes,data,crc])
}

function encodePng(width:number,height:number,paint:(x:number,y:number)=>Rgb):Buffer{
 const signature=Buffer.from([137,80,78,71,13,10,26,10])
 const ihdr=Buffer.alloc(13)
 ihdr.writeUInt32BE(width,0);ihdr.writeUInt32BE(height,4);ihdr[8]=8;ihdr[9]=2;ihdr[10]=0;ihdr[11]=0;ihdr[12]=0
 const stride=width*3+1,raw=Buffer.alloc(stride*height)
 for(let y=0;y<height;y++){
  raw[y*stride]=0
  for(let x=0;x<width;x++){
   const [r,g,b]=paint(x,y),offset=y*stride+1+x*3
   raw[offset]=clampByte(r);raw[offset+1]=clampByte(g);raw[offset+2]=clampByte(b)
  }
 }
 return Buffer.concat([signature,pngChunk('IHDR',ihdr),pngChunk('IDAT',zlib.deflateSync(raw,{level:6})),pngChunk('IEND',Buffer.alloc(0))])
}

function paintHarbor(x:number,y:number):Rgb{
 const W=480,H=270,u=x/(W-1),v=y/(H-1)
 let c:Rgb=v<0.64?mixRgb([8,20,40],[22,58,88],v/0.64):mixRgb([10,36,58],[5,15,28],(v-0.64)/0.36)
 if(v>=0.64){const wave=Math.sin(u*46+v*72)*0.5+0.5;c=mixRgb(c,[12,46,70],0.22+0.26*wave);if(Math.sin(u*90+v*30)>0.976)c=mixRgb(c,[135,185,205],0.55)}
 if(v<0.62&&(x*31+y*67)%997===0)c=mixRgb(c,[170,210,230],0.5)
 if((x+y*2)%61===0&&v<0.8)c=mixRgb(c,[150,195,220],0.26)
 const lx=350,top=64,base=205
 if(y>=top&&y<=base){const half=10+(y-top)*0.055;if(Math.abs(x-lx)<=half){const stripe=Math.floor((y-top)/17)%2===0;c=stripe?[228,232,238]:[198,74,66];if(Math.abs(x-lx)>half-4)c=mixRgb(c,[28,40,56],0.45)}}
 if(y>=46&&y<64&&Math.abs(x-lx)<21)c=[92,38,36]
 if(y>=52&&y<80&&Math.abs(x-lx)<15)c=(Math.abs(x-lx)<8&&y<74)?[255,214,128]:[38,52,72]
 const beamY=y-64
 if(beamY>=0&&beamY<125){const bx=lx-34-beamY*1.65,spread=16+beamY*0.85,d=Math.abs(x-bx);if(d<spread)c=mixRgb(c,[255,206,122],0.42*(1-beamY/125)*(1-d/spread))}
 const rockLine=0.86+Math.sin(u*13)*0.025+Math.sin(u*31)*0.012
 if(v>rockLine)c=mixRgb(c,[17,22,32],0.82)
 const boatX=126,boatY=214
 if(Math.abs(x-boatX)<26&&Math.abs(y-boatY)<4)c=[18,26,38]
 if(y>boatY-24&&y<boatY&&Math.abs(x-(boatX+4))<2)c=[26,36,52]
 if(y>boatY-22&&y<boatY-3&&Math.abs(x-(boatX-6))<1)c=[26,36,52]
 return c
}

function paintApricot(x:number,y:number):Rgb{
 const W=480,H=270,v=y/(H-1),u=x/(W-1)
 let c:Rgb=v<0.6?mixRgb([252,214,140],[246,120,92],Math.pow(v/0.6,0.85)):mixRgb([168,88,92],[60,42,70],(v-0.6)/0.4)
 const dx=(x-150)/48,dy=(y-108)/48,dist=Math.sqrt(dx*dx+dy*dy)
 if(dist<1)c=mixRgb([255,244,196],[255,176,96],dist)
 if(v>=0.6){const ripple=Math.sin(u*70+v*120)*0.5+0.5;c=mixRgb(c,[255,170,110],0.06+0.08*ripple);if(Math.abs(x-150)<20&&Math.sin(y*0.9+Math.abs(x-150)*0.2)>0.2)c=mixRgb(c,[255,210,140],0.32)}
 const lx=410
 if(y>=96&&y<=200){const half=7+(y-96)*0.03;if(Math.abs(x-lx)<=half)c=Math.floor((y-96)/14)%2===0?[214,86,74]:[250,226,196]}
 if(y>=86&&y<96&&Math.abs(x-lx)<11)c=[92,52,58]
 if(y>=96&&y<110&&Math.abs(x-lx)<6)c=[255,226,150]
 if(v>0.8+Math.sin(u*9)*0.03&&u>0.45)c=mixRgb(c,[42,34,54],0.85)
 const boatX=110,boatY=205
 if(Math.abs(x-boatX)<34&&y>=boatY&&y<=boatY+7)c=[50,36,52]
 if(y>boatY-46&&y<boatY&&Math.abs(x-(boatX-2))<2)c=[52,38,56]
 const sail=boatY-y
 if(sail>4&&sail<42){const half=2+(42-sail)*0.34;if(x>boatX-4-half&&x<boatX-4)c=[252,236,206];if(x>boatX+2&&x<boatX+2+(42-sail)*0.26)c=[240,196,150]}
 return c
}

function paintSage(x:number,y:number):Rgb{
 const W=480,H=270,u=x/(W-1),v=y/(H-1)
 let c:Rgb=mixRgb([232,246,238],[176,214,214],Math.pow(v,1.2))
 const r1=0.46+Math.sin(u*7.5+0.4)*0.07+Math.sin(u*17)*0.025
 if(v>r1)c=mixRgb([126,166,158],[86,132,128],Math.min(1,(v-r1)/0.3))
 const r2=0.56+Math.sin(u*5.2+2.2)*0.08+Math.sin(u*13+1)*0.03
 if(v>r2)c=mixRgb([86,134,128],[52,100,102],Math.min(1,(v-r2)/0.25))
 if(v>0.68){c=mixRgb([148,188,184],[204,226,220],(v-0.68)/0.32);const ripple=Math.sin(y*1.1+Math.sin(x*0.06)*2);if(ripple>0.72)c=mixRgb(c,[236,248,242],0.5);if(Math.abs(x-128)<14&&y>0.68*H&&y<0.74*H)c=mixRgb(c,[70,100,104],0.35)}
 const boatY=0.74*H
 if(Math.abs(x-220)<38&&y>boatY-4&&y<boatY+5)c=[42,62,68]
 if(Math.abs(x-220)<1&&y>boatY-30&&y<boatY)c=[42,62,68]
 if(y>boatY-28&&y<boatY-10&&Math.abs(x-214)<2)c=[42,62,68]
 if(y>boatY-34&&y<boatY-25&&Math.abs(x-212)<5)c=[42,62,68]
 const bird=(bx:number,by:number)=>Math.abs(Math.abs(x-bx)-Math.abs(y-by)*1.8)<1.6&&Math.abs(y-by)<5
 if(bird(330,74)||bird(360,92)||bird(300,108))c=[70,98,106]
 return c
}

function paintAurora(x:number,y:number):Rgb{
 const W=480,H=270,u=x/(W-1),v=y/(H-1)
 let c:Rgb=mixRgb([5,14,32],[12,30,54],v)
 if(v<0.62){
  const env1=Math.max(0,1-Math.abs(v-(0.24+Math.sin(u*3.4)*0.07))/0.18)
  const a1=Math.max(0,Math.sin(u*7.2+v*7+1.2)*0.7+0.35)*env1*0.72
  if(a1>0)c=mixRgb(c,[64,224,168],a1)
  const env2=Math.max(0,1-Math.abs(v-0.35)/0.14)
  const a2=Math.max(0,Math.sin(u*5.4-v*5+2.1)*0.7+0.3)*env2*0.42
  if(a2>0)c=mixRgb(c,[152,112,228],a2)
  if((x*53+y*97)%1009===0)c=[230,240,255]
 }
 const ridge=0.6+Math.sin(u*6+0.8)*0.05+Math.sin(u*15+1.5)*0.02
 if(v>ridge)c=mixRgb([38,58,86],[190,214,236],Math.min(1,(v-ridge)/0.2))
 if(v>0.68){const snow=Math.sin(u*20+v*9)*0.5+0.5;c=mixRgb([160,190,220],[224,238,250],0.4+0.4*snow)}
 for(const [px,ph] of [[52,46],[92,60],[126,42],[438,58]] as const){
  if(Math.abs(x-px)<1+(ph-(0.72*H-y))*0.14&&y>0.72*H-ph&&y<0.72*H&&Math.abs(y-0.72*H)>ph*0.35)c=[14,32,50]
 }
 const ground=Math.round(0.7*H)
 if(x>=300&&x<=368&&y>=ground-40&&y<=ground)c=[58,42,50]
 if(x>=294&&x<=374&&y>=ground-52&&y<ground-38)c=[196,204,218]
 if(x>=318&&x<=336&&y>=ground-30&&y<=ground-12)c=[255,208,116]
 if(x>=326&&x<=328&&y>=ground-30&&y<=ground-12)c=[88,54,48]
 if(y>ground)c=mixRgb(c,[206,224,240],0.4)
 return c
}

function paintDunes(x:number,y:number):Rgb{
 const W=480,H=270,u=x/(W-1),v=y/(H-1)
 let c:Rgb=mixRgb([52,38,92],[242,150,96],Math.pow(v/0.62,1.25))
 if(v<0.6&&(x*59+y*83)%1013===0)c=mixRgb(c,[255,236,196],0.7)
 const md=Math.sqrt(((x-372)/34)**2+((y-66)/34)**2),md2=Math.sqrt((x-358)**2+(y-58)**2)/30
 if(md<1&&md2>1)c=[255,232,178]
 const d1=0.6+Math.sin(u*5.4+0.6)*0.05
 if(v>d1)c=mixRgb([214,146,92],[168,96,72],Math.min(1,(v-d1)/0.2))
 const d2=0.71+Math.sin(u*4.6+2.4)*0.06
 if(v>d2)c=mixRgb([158,96,74],[96,58,62],Math.min(1,(v-d2)/0.22))
 const d3=0.84+Math.sin(u*3.8+1.3)*0.035
 if(v>d3)c=mixRgb([92,56,64],[40,28,48],Math.min(1,(v-d3)/0.16))
 for(const [cx,sc] of [[110,1],[150,0.82],[188,0.9]] as const){
  const base=0.78*H
  if(Math.abs(x-cx)<24*sc&&y>base-18*sc&&y<base-4*sc&&Math.abs(y-(base-11*sc+Math.sin((x-cx)*0.22)*3*sc))<6*sc)c=[34,24,40]
  for(const leg of [-16,-6,8,16])if(Math.abs(x-(cx+leg*sc))<1.6&&y>base-8*sc&&y<base+8*sc)c=[34,24,40]
  if(Math.abs(x-(cx+22*sc))<2.2&&y>base-34*sc&&y<base-10*sc)c=[34,24,40]
  if(Math.abs(x-(cx+25*sc))<5*sc&&y>base-36*sc&&y<base-30*sc)c=[34,24,40]
 }
 return c
}

const ILLUSTRATION_PAINTERS:Record<string,(x:number,y:number)=>Rgb>={
 harbor:paintHarbor,apricot:paintApricot,sage:paintSage,aurora:paintAurora,dunes:paintDunes,
}

/**
 * 候选素材使用正式业务允许的同源 /api/v1/files/ 引用与 image/png 元数据；
 * 测试路由按 fileRef 返回下列本地生成的 PNG 字节，asset 与 candidate 共享同一 SHA-256 与 fileRef。
 */
const IMAGE_META=[
 {key:'harbor',assetId:'asset_canvas_harbor',fileRef:'/api/v1/files/canvas_harbor',name:'雨夜港湾·灯塔主视觉.png',label:'雨夜灯塔'},
 {key:'apricot',assetId:'asset_canvas_apricot',fileRef:'/api/v1/files/canvas_apricot',name:'暖橙落日·归航灯塔.png',label:'暖橙落日'},
 {key:'sage',assetId:'asset_canvas_sage',fileRef:'/api/v1/files/canvas_sage',name:'青山晨雾·扁舟.png',label:'晨雾归航'},
 {key:'aurora',assetId:'asset_canvas_aurora',fileRef:'/api/v1/files/canvas_aurora',name:'极光雪夜·木屋.png',label:'极光雪夜'},
 {key:'dunes',assetId:'asset_canvas_dunes',fileRef:'/api/v1/files/canvas_dunes',name:'沙丘暮色·驼队.png',label:'沙丘暮色'},
] as const

export const STUDIO_IMAGES=IMAGE_META.map(meta=>{
 const bytes=encodePng(480,270,ILLUSTRATION_PAINTERS[meta.key])
 return {...meta,bytes,sha256:createHash('sha256').update(bytes).digest('hex')}
})

export const illustrationByKey=Object.fromEntries(STUDIO_IMAGES.map(image=>[image.key,image])) as Record<(typeof IMAGE_META)[number]['key'],(typeof STUDIO_IMAGES)[number]>

export interface CanvasPosition{id:string;x:number;y:number}
export interface CanvasLink{source:string;target:string}
export interface CanvasGroup{id:string;name:string;members:string[]}
export interface CanvasLayout{version:1;positions:CanvasPosition[];links:CanvasLink[];groups:CanvasGroup[]}
export type ProjectWithCanvas=Project&{creativeCanvas?:CanvasLayout}

export const scriptDocument=()=>({
 title:'灯塔守望者',
 logline:'台风夜，年轻守塔人林夏替父亲完成最后一次点灯。',
 segments:[
  {
   id:'SEG01',
   heading:'开场·雾起',
   action:'海雾漫过防波堤，灯塔的光在雨幕里一明一灭。',
   transition:'叠化至灯塔内部',
   dialogue:[{speaker:'旁白',text:'海雾漫过防波堤，灯塔的光在雨幕里一明一灭。',emotionHint:'压低'}],
   pace:'舒缓',
   unknownSegmentField:{keep:'段落未知字段，保存草稿不得丢失'},
  },
  {
   id:'SEG02',
   heading:'发展·接班',
   action:'林夏提着马灯走上旋转铁梯，老周把黄铜钥匙放进她掌心。',
   transition:'硬切至塔顶',
   dialogue:[{speaker:'老周',text:'记住，灯不是给海看的，是给人看的。'}],
  },
  {
   id:'SEG03',
   heading:'结尾·灯亮',
   action:'风停雨住，第一艘归航的渔船顺着光束驶进港湾。',
   transition:'渐隐收束',
   dialogue:[{speaker:'林夏',text:'灯亮了，回来了。'}],
  },
 ],
 claims:[{id:'claim_1',text:'台风夜灯塔仍需人工值守',sourceRef:'守塔人口述史（虚构测试资料）'}],
 sourceRefs:['守塔人口述史（虚构测试资料）'],
 estimatedDurationMs:65000,
 narrativeVoice:'克制、温暖，保留海浪环境声',
 unknownStructuredField:{keep:true,note:'剧本结构化未知字段，保存草稿不得丢失'},
})

export const spokenText=()=>[
 '第一集 灯塔守望者',
 '旁白：海雾漫过礁石，灯塔的光在雨夜里一明一灭。',
 '林夏：今晚由我守塔。你听，雾笛响了。',
 '老周：记住，灯不是给海看的，是给人看的。',
 '旁白：雨声渐密，一束暖光扫过防波堤。',
].join('\n')

export const storyboardDocument=()=>({
 title:'灯塔守望者·分镜稿',
 style:'冷蓝雨夜与暖橙灯光对比，写实电影感',
 shots:[
  {
   id:'S01',
   action:'雨夜，灯塔光束扫过防波堤，守塔人林夏提灯走上湿滑石阶',
   framing:'远景',
   durationMs:4200,
   source:'AI生成',
   transition:'硬切',
   prompt:'雨夜海边灯塔，暖橙光束扫过防波堤，红白条纹灯塔，电影感',
   cameraRig:{model:'测试机位甲',lens:'24mm',movement:'缓慢横移'},
   soundCue:'海浪与雨声渐起',
   dialogue:[{line:1,speaker:'旁白',text:'海雾漫过礁石，灯塔的光在雨夜里一明一灭。',emotionHint:'压低'}],
   performance:[{actor:'林夏',cue:'提灯',action:'低头护住灯火',unknownPerformanceField:'保留'}],
   productionSpec:{keyShot:true,mood:'冷蓝雨夜',extraSpec:{keep:'保留'}},
  },
  {
   id:'S02',
   action:'灯塔内部，老周把黄铜钥匙放进林夏掌心，旋转铁梯投下细长影子',
   framing:'中景',
   durationMs:3600,
   source:'AI生成',
   transition:'叠化',
   prompt:'灯塔内部旋转铁梯，老手把钥匙交给年轻守塔人',
   unknownShotField:{keep:'镜头未知字段需原样保留',count:2},
   dialogue:[{line:2,speaker:'老周',text:'记住，灯不是给海看的，是给人看的。'}],
   productionSpec:{keyShot:false},
  },
  {
   id:'S03',
   action:'雨停，第一艘渔船顺着灯塔光束驶入港湾，林夏站在塔顶远望',
   framing:'全景',
   durationMs:5000,
   source:'AI生成',
   transition:'淡出',
   prompt:'清晨港湾，渔船归航，灯塔光束渐弱',
   dialogue:[],
   productionSpec:{keyShot:true},
  },
 ],
 assetNeeds:[{needId:'need_lighthouse',label:'雨夜灯塔主视觉'},{needId:'need_dawn',label:'晨雾归航'}],
 styleGuideRef:'冷蓝雨夜 / 暖橙灯光',
 animaticRef:'animatic-draft-01',
 hardShotTest:'灯塔光束扫过防波堤动态测试',
 editorialUnknown:{preserve:'分镜顶层未知字段',tags:['不可丢失','逐字保留']},
})

export const visualWorkbench=()=>{
 const harbor=illustrationByKey.harbor,apricot=illustrationByKey.apricot,sage=illustrationByKey.sage,aurora=illustrationByKey.aurora,dunes=illustrationByKey.dunes
 return {
  schemaVersion:3,
  revision:3,
  needs:[
   {id:'need_lighthouse',title:'雨夜灯塔主视觉',description:'台风夜，红白条纹灯塔的光束扫过防波堤，守塔人提灯走上石阶。',productionNodeId:'N27',shotId:'S01',motionIntent:'ACTION',revision:1,createdAt:FIXED_TIMESTAMP},
   {id:'need_dawn',title:'晨雾归航',description:'雨停后的清晨，渔船顺着渐弱的灯光驶入港湾。',productionNodeId:'N29',shotId:'S03',revision:1,createdAt:FIXED_TIMESTAMP},
  ],
  batches:[
   {id:'batch_night_a',needId:'need_lighthouse',mediaKind:'IMAGE',prompt:'雨夜灯塔，暖橙光束，冷蓝雨幕，电影感构图',modelSnapshot:{name:'测试图像模型甲',provider:'MANUAL_IMPORT',remoteModelId:'test-image-a',protocol:'MOCK'},parameters:{aspect:'16:9'},budgetCents:400,createdAt:FIXED_TIMESTAMP},
   {id:'batch_night_b',needId:'need_lighthouse',mediaKind:'IMAGE',prompt:'雨夜灯塔近景，雨滴与浪花细节，暖光穿透雾气',modelSnapshot:{name:'测试图像模型乙',provider:'MANUAL_IMPORT',remoteModelId:'test-image-b',protocol:'MOCK'},parameters:{aspect:'16:9'},budgetCents:400,sourceBatchId:'batch_night_a',createdAt:FIXED_TIMESTAMP},
   {id:'batch_dawn_a',needId:'need_dawn',mediaKind:'IMAGE',prompt:'清晨海港，薄雾归航，暖色天光',modelSnapshot:{name:'测试图像模型甲',provider:'MANUAL_IMPORT',remoteModelId:'test-image-a',protocol:'MOCK'},parameters:{aspect:'16:9'},budgetCents:400,createdAt:FIXED_TIMESTAMP},
  ],
  candidates:[
   {id:'cand_harbor',needId:'need_lighthouse',batchId:'batch_night_a',assetId:harbor.assetId,fileRef:harbor.fileRef,sha256:harbor.sha256,mediaKind:'IMAGE',seed:'101',costCents:60,note:'雨夜灯塔主视觉，光束扫过防波堤',status:'KEPT',createdAt:FIXED_TIMESTAMP},
   {id:'cand_apricot',needId:'need_lighthouse',batchId:'batch_night_a',assetId:apricot.assetId,fileRef:apricot.fileRef,sha256:apricot.sha256,mediaKind:'IMAGE',seed:'102',costCents:60,note:'暖橙落日海面，归航帆船与灯塔',status:'PENDING',createdAt:FIXED_TIMESTAMP},
   {id:'cand_aurora',needId:'need_lighthouse',batchId:'batch_night_a',assetId:aurora.assetId,fileRef:aurora.fileRef,sha256:aurora.sha256,mediaKind:'IMAGE',seed:'103',costCents:60,note:'极光雪夜备选氛围',status:'PENDING',createdAt:FIXED_TIMESTAMP},
   {id:'cand_sage',needId:'need_lighthouse',batchId:'batch_night_b',assetId:sage.assetId,fileRef:sage.fileRef,sha256:sage.sha256,mediaKind:'IMAGE',seed:'104',costCents:60,note:'青山晨雾，雨停后的清冷备选',status:'PENDING',createdAt:FIXED_TIMESTAMP},
   {id:'cand_dunes',needId:'need_lighthouse',batchId:'batch_night_b',assetId:dunes.assetId,fileRef:dunes.fileRef,sha256:dunes.sha256,mediaKind:'IMAGE',seed:'105',costCents:60,note:'沙丘暮色，与海港氛围不符已淘汰',status:'REJECTED',createdAt:FIXED_TIMESTAMP},
   {id:'cand_dawn',needId:'need_dawn',batchId:'batch_dawn_a',assetId:sage.assetId,fileRef:sage.fileRef,sha256:sage.sha256,mediaKind:'IMAGE',seed:'106',costCents:60,note:'晨雾归航，备用构图',status:'PENDING',createdAt:FIXED_TIMESTAMP},
  ],
  placements:[],
  uses:[],
  legacyAdoptions:[],
  characters:[
   {id:'char_linxia',name:'林夏',description:'年轻守塔人，二十出头，深蓝雨衣，眼神沉静坚定',views:{front:'cand_apricot',fullBody:'cand_harbor'},revision:1,updatedAt:FIXED_TIMESTAMP},
   {id:'char_laozhou',name:'老周',description:'退休前的老守塔人，花白短发，旧呢大衣，手背粗糙',views:{front:'cand_aurora'},revision:1,updatedAt:FIXED_TIMESTAMP},
  ],
 }
}

function makeAssets():Asset[]{
 return STUDIO_IMAGES.map(image=>({
  id:image.assetId,
  name:image.name,
  type:'image/png',
  size:image.bytes.length,
  source:'本地测试插画',
  fileRef:image.fileRef,
  projectId:PROJECT_RICH,
  createdAt:FIXED_TIMESTAMP,
  sha256:image.sha256,
 }))
}

function completeNode(project:Project,nodeId:string,text:string){
 project.nodes[nodeId]={...project.nodes[nodeId],status:'COMPLETED',draft:text,output:text,revision:1,updatedAt:FIXED_TIMESTAMP}
}

function makeRichProject():ProjectWithCanvas{
 const project=makeProject({
  id:PROJECT_RICH,
  title:RICH_TITLE,
  brief:'台风夜的海边灯塔，年轻守塔人林夏接过老周的黄铜钥匙，为归航渔船点亮最后一束光。',
  template:'SCREENCAST',
  platforms:['DOUYIN','XIAOHONGSHU'],
  budget:180,
  sample:false,
  poster:'blue',
 },catalog.nodes)
 project.createdAt=FIXED_TIMESTAMP
 project.updatedAt=FIXED_TIMESTAMP
 completeNode(project,'N20','大纲：雨夜接班、铁梯交钥匙、清晨归航。')
 completeNode(project,'N21','参考资料：守塔人口述史（虚构测试资料）。')
 project.nodes.N22={...project.nodes.N22,status:'DRAFT',draft:JSON.stringify(scriptDocument(),null,2),revision:1,updatedAt:FIXED_TIMESTAMP}
 project.nodes.N23={...project.nodes.N23,status:'DRAFT',draft:spokenText(),revision:1,updatedAt:FIXED_TIMESTAMP}
 project.nodes.N24={...project.nodes.N24,status:'DRAFT',draft:JSON.stringify(storyboardDocument(),null,2),revision:1,updatedAt:FIXED_TIMESTAMP}
 project.visualWorkbench=visualWorkbench() as unknown as Project['visualWorkbench']
 return project
}

function makeEmptyProject():ProjectWithCanvas{
 const project=makeProject({
  id:PROJECT_EMPTY,
  title:EMPTY_TITLE,
  brief:'刚创建、尚未填写任何内容的作品。',
  template:'SCREENCAST',
  platforms:['DOUYIN'],
  budget:0,
  sample:false,
  poster:'blue',
 },catalog.nodes)
 project.createdAt=FIXED_TIMESTAMP
 project.updatedAt=FIXED_TIMESTAMP
 return project
}

export function createCanvasWorkspace():WorkspaceState{
 const base=initialState(catalog)
 return {...base,version:12,projects:[makeRichProject(),makeEmptyProject()],assets:makeAssets()}
}

/** 依据统一合同推导画面中应存在的全部卡片 ID（不依赖尚未挂载的实现代码）。 */
export function canvasCardIds(project:Project):string[]{
 const ids:string[]=['script','spoken','storyboard','cast','lottery']
 try{
  const doc=JSON.parse(project.nodes.N24?.draft??'') as {shots?:{id?:unknown}[]}
  for(const shot of Array.isArray(doc.shots)?doc.shots:[]){
   if(typeof shot?.id==='string'&&shot.id.trim())ids.push(`shot:${shot.id}`)
  }
 }catch{}
 const workbench=project.visualWorkbench as unknown as {characters?:{id:string}[];needs?:{id:string}[];batches?:{id:string}[];candidates?:{id:string}[]}|undefined
 for(const item of workbench?.characters??[])ids.push(`character:${item.id}`)
 for(const item of workbench?.needs??[])ids.push(`need:${item.id}`)
 for(const item of workbench?.batches??[])ids.push(`batch:${item.id}`)
 for(const item of workbench?.candidates??[])ids.push(`candidate:${item.id}`)
 return ids
}

export function validateCanvasLayout(raw:unknown,knownIds:Iterable<string>):string{
 if(!raw||typeof raw!=='object'||Array.isArray(raw))return 'layout 须为对象'
 const layout=raw as Record<string,unknown>
 const keys=Object.keys(layout).sort()
 if(keys.join(',')!=='groups,links,positions,version')return 'layout 只能包含 version、positions、links、groups'
 if(layout.version!==1)return 'version 必须为 1'
 const known=new Set(knownIds)
 if(!Array.isArray(layout.positions))return 'positions 须为数组'
 if(layout.positions.length>2000)return 'positions 超过 2000 条'
 const positions=new Map<string,{x:number;y:number}>()
 for(const entry of layout.positions){
  if(!entry||typeof entry!=='object'||Array.isArray(entry))return 'positions 条目须为对象'
  const row=entry as Record<string,unknown>
  if(Object.keys(row).sort().join(',')!=='id,x,y')return 'positions 条目只能包含 id、x、y'
  if(typeof row.id!=='string'||!row.id)return 'positions.id 须为非空字符串'
  if(positions.has(row.id))return `positions 存在重复 id：${row.id}`
  if(!known.has(row.id))return `positions 含不存在卡片：${row.id}`
  if(typeof row.x!=='number'||typeof row.y!=='number'||!Number.isFinite(row.x)||!Number.isFinite(row.y))return `卡片 ${row.id} 坐标须为有限数`
  if(Math.abs(row.x)>100000||Math.abs(row.y)>100000)return `卡片 ${row.id} 坐标超出 ±100000`
  positions.set(row.id,{x:row.x,y:row.y})
 }
 for(const id of known)if(!positions.has(id))return `positions 缺少当前卡片：${id}`
 if(!Array.isArray(layout.links))return 'links 须为数组'
 if(layout.links.length>4000)return 'links 超过 4000 条'
 const links=new Set<string>()
 for(const entry of layout.links){
  if(!entry||typeof entry!=='object'||Array.isArray(entry))return 'links 条目须为对象'
  const row=entry as Record<string,unknown>
  if(Object.keys(row).sort().join(',')!=='source,target')return 'links 条目只能包含 source、target'
  if(typeof row.source!=='string'||typeof row.target!=='string')return 'links 端点须为字符串'
  if(row.source===row.target)return 'links 不允许自环'
  if(!positions.has(row.source)||!positions.has(row.target))return 'links 只能引用 positions 中存在的卡片'
  const key=`${row.source}->${row.target}`
  if(links.has(key))return `links 存在重复有向对：${key}`
  links.add(key)
 }
 if(!Array.isArray(layout.groups))return 'groups 须为数组'
 if(layout.groups.length>200)return 'groups 超过 200 组'
 const grouped=new Set<string>()
 const groupIds=new Set<string>()
 for(const entry of layout.groups){
  if(!entry||typeof entry!=='object'||Array.isArray(entry))return 'groups 条目须为对象'
  const row=entry as Record<string,unknown>
  if(Object.keys(row).sort().join(',')!=='id,members,name')return 'groups 条目只能包含 id、name、members'
  if(typeof row.id!=='string'||!/^[A-Za-z0-9_-]{1,80}$/.test(row.id))return '分组 id 须为 1~80 位 ASCII 字母数字、下划线或连字符'
  if(groupIds.has(row.id))return `分组 id 重复：${row.id}`
  groupIds.add(row.id)
  if(typeof row.name!=='string'||!row.name.trim()||[...row.name].length>40||/[\u0000-\u001f\u007f-\u009f]/.test(row.name))return '分组名称须非空、不含控制字符且不超过 40 字'
  if(!Array.isArray(row.members)||row.members.length<2)return '每组至少 2 名成员'
  const members=new Set<string>()
  for(const member of row.members){
   if(typeof member!=='string'||!positions.has(member))return '组成员只能引用 positions 中存在的卡片'
   if(members.has(member))return '组内成员不能重复'
   if(grouped.has(member))return '同一卡片不能出现在多个分组中'
   members.add(member)
   grouped.add(member)
  }
 }
 return ''
}

export interface CanvasCommandLog{
 type:string
 payload:Record<string,any>
 expectedVersion:number|undefined
 stateVersionBefore:number
 ok:boolean
 status:number
 message:string
}

export interface CanvasMockServer{
 state:WorkspaceState
 workspaceGets:number
 workspaceFails:number
 agentRunGets:number
 failWorkspace:boolean
 /** 写入这些命令类型时返回 503；使用 '*' 可模拟全部写命令失败。 */
 failCommands:Set<string>
 failureMessage:string
 commands:CanvasCommandLog[]
 unexpected:string[]
 unexpectedCommands:string[]
 external:string[]
 mutations:string[]
 imageGets:string[]
 /** 模拟素材原件读取失败：命中的 /api/v1/files/* 路径返回 404，不返回任何图片字节。 */
 failImages:Set<string>
 imageFails:number
}

const clone=<T>(value:T):T=>JSON.parse(JSON.stringify(value))

function findProject(server:CanvasMockServer,projectId:unknown):Project|undefined{
 return typeof projectId==='string'?server.state.projects.find(project=>project.id===projectId):undefined
}

function snapshot(server:CanvasMockServer){
 return clone(server.state)
}

export async function installCanvasRoutes(page:Page,baseURL?:string):Promise<CanvasMockServer>{
 const origin=new URL(baseURL??'http://127.0.0.1:15178').origin
 const server:CanvasMockServer={
  state:createCanvasWorkspace(),
  workspaceGets:0,workspaceFails:0,agentRunGets:0,failWorkspace:false,
  failCommands:new Set<string>(),failureMessage:'模拟画布保存失败，请稍后重试',
  commands:[],unexpected:[],unexpectedCommands:[],external:[],mutations:[],imageGets:[],failImages:new Set<string>(),imageFails:0,
 }
 page.on('request',request=>{
  const method=request.method().toUpperCase()
  if(!['GET','HEAD','OPTIONS'].includes(method))server.mutations.push(`${method} ${request.url()}`)
 })
 await page.route(url=>['http:','https:'].includes(url.protocol)&&url.origin!==origin,async route=>{
  server.external.push(`${route.request().method()} ${route.request().url()}`)
  await route.abort('blockedbyclient')
 })
 await page.route('**/api/**',async route=>{
  const request=route.request(),url=new URL(request.url()),method=request.method().toUpperCase()
  if(url.origin!==origin){
   server.external.push(`${method} ${request.url()}`)
   await route.abort('blockedbyclient')
   return
  }
  // 媒体 GET 只返回内存中生成的本地 PNG 插画字节，不访问外部网络或真实文件接口。
  if(method==='GET'&&url.pathname.startsWith('/api/v1/files/')){
   if(server.failImages.has(url.pathname)){
    server.imageFails+=1
    await route.fulfill({status:404,json:{code:404,message:'模拟素材读取失败'}})
    return
   }
   const image=STUDIO_IMAGES.find(item=>item.fileRef===url.pathname)
   if(image){
    server.imageGets.push(url.pathname)
    await route.fulfill({status:200,contentType:'image/png',body:image.bytes})
    return
   }
  }
  if(method==='GET'&&url.pathname==='/api/v1/workspace'){
   if(server.failWorkspace){
    server.workspaceFails+=1
    await route.fulfill({status:503,json:{code:503,message:'模拟工作区读取失败'}})
    return
   }
   server.workspaceGets+=1
   await route.fulfill({json:{code:0,message:'成功',data:snapshot(server)}})
   return
  }
  // 作品工作区在进入画布前会读取协作运行列表；按现有只读接口仅返回空数组，其它接口仍阻止。
  if(method==='GET'&&url.pathname==='/api/v1/agent-runs'){
   server.agentRunGets+=1
   await route.fulfill({json:{code:0,message:'成功',data:[]}})
   return
  }
  if(method==='POST'&&url.pathname==='/api/v1/commands'){
   const stateVersionBefore=server.state.version
   let body:any=null
   try{body=request.postDataJSON()}catch{body=null}
   const type=typeof body?.type==='string'?body.type:''
   const payload=body&&body.payload&&typeof body.payload==='object'&&!Array.isArray(body.payload)?body.payload as Record<string,any>:{}
   const expectedVersion=typeof body?.expectedVersion==='number'?body.expectedVersion:undefined
   const record:CanvasCommandLog={type,payload,expectedVersion,stateVersionBefore,ok:false,status:200,message:''}
   server.commands.push(record)
   const fail=server.failCommands.has('*')||server.failCommands.has(type)
   if(fail){
    record.status=503;record.message=server.failureMessage
    await route.fulfill({status:503,json:{code:503,message:record.message}})
    return
   }
   if(!body||typeof body.type!=='string'||!body.payload||typeof body.payload!=='object'||Array.isArray(body.payload)){
    record.status=400;record.message='命令格式无效'
    await route.fulfill({status:400,json:{code:400,message:record.message}})
    return
   }
   if(expectedVersion===undefined){
    record.status=400;record.message='写命令必须携带 expectedVersion'
    await route.fulfill({status:400,json:{code:400,message:record.message}})
    return
   }
   if(expectedVersion!==server.state.version){
    record.status=409;record.message='工作区版本已变化，请刷新后重试'
    await route.fulfill({status:409,json:{code:409,message:record.message}})
    return
   }
   if(type==='SAVE_CREATIVE_CANVAS'){
    const project=findProject(server,payload.projectId)
    if(!project){record.status=404;record.message='作品不存在';await route.fulfill({status:404,json:{code:404,message:record.message}});return}
    const layoutError=validateCanvasLayout(payload.layout,canvasCardIds(project))
    if(layoutError){
     record.status=400;record.message='布局无效：'+layoutError
     await route.fulfill({status:400,json:{code:400,message:record.message}})
     return
    }
    ;(project as ProjectWithCanvas).creativeCanvas=clone(payload.layout as CanvasLayout)
    server.state.version+=1
    record.ok=true
    await route.fulfill({json:{code:0,message:'成功',data:snapshot(server)}})
    return
   }
   if(type==='SAVE_NODE'&&payload.complete===true){
    record.status=400;record.message='画布用例禁止把节点直接标记完成'
    await route.fulfill({status:400,json:{code:400,message:record.message}})
    return
   }
   try{
    const next=applyCommand(server.state,{type,payload},catalog)
    server.state=next
    record.ok=true
    await route.fulfill({json:{code:0,message:'成功',data:snapshot(server)}})
   }catch(error){
    const message=error instanceof Error?error.message:'操作失败'
    if(message==='不支持的操作')server.unexpectedCommands.push(type)
    record.status=400;record.message=message
    await route.fulfill({status:400,json:{code:400,message}})
   }
   return
  }
  if(!['GET','HEAD','OPTIONS'].includes(method))server.mutations.push(`${method} ${url.pathname}`)
  server.unexpected.push(`${method} ${url.pathname}`)
  await route.fulfill({status:403,json:{code:403,message:'画布用例已阻止未登记的接口请求'}})
 })
 return server
}

export function expectCleanCanvasServer(server:CanvasMockServer){
 if(server.unexpected.length)throw new Error('画布用例出现未登记的 API 请求：'+server.unexpected.join('；'))
 if(server.unexpectedCommands.length)throw new Error('画布用例出现未登记的写命令：'+server.unexpectedCommands.join('；'))
 if(server.external.length)throw new Error('画布用例出现外部网络请求：'+server.external.join('；'))
}
