import fs from 'node:fs'
import {test,expect} from '@playwright/test'

// 只在本机隔离环境且提供公开样本路径时运行；本文件本身只做静态校验，真实浏览器由总控执行。
const liveImage=(process.env.FACE_GEOMETRY_TEST_IMAGE??'').trim()
const isolated=process.env.PLAYWRIGHT_EXTERNAL_SERVER==='1'&&!!process.env.PLAYWRIGHT_TEST_INSTANCE_ID
const liveEnabled=!!liveImage&&isolated

interface LiveRatios {
  lengthToWidth:number
  foreheadToCheek:number
  jawToCheek:number
  chinToJaw:number
  faceWidthPx:number
  faceHeightPx:number
  faceHeightRatio:number
}

interface LivePose {
  pitchDegrees:number
  yawDegrees:number
  rollDegrees:number
  source:string
}

interface LiveAnalysis {
  status:string
  message:string
  primary:string
  value:string
  reasonsCount:number
  ratios:LiveRatios|null
  pose:LivePose|null
  warnings:string[]
}

interface LiveSummary {
  ok:boolean
  stage:string
  message:string
  faceCount:number
  landmarkCount:number
  released:boolean
  analysis:LiveAnalysis|null
}

test.use({channel:'msedge'})

test.beforeEach(()=>{
 test.skip(!liveEnabled,'需要隔离环境（PLAYWRIGHT_EXTERNAL_SERVER=1 且 PLAYWRIGHT_TEST_INSTANCE_ID）并设置 FACE_GEOMETRY_TEST_IMAGE 指向本机公开样本图片才运行真实本机模型验证')
})

function detectImageMime(bytes:Buffer):string|null{
 if(bytes.length>=8&&bytes[0]===0x89&&bytes[1]===0x50&&bytes[2]===0x4e&&bytes[3]===0x47&&bytes[4]===0x0d&&bytes[5]===0x0a&&bytes[6]===0x1a&&bytes[7]===0x0a)return 'image/png'
 if(bytes.length>=3&&bytes[0]===0xff&&bytes[1]===0xd8&&bytes[2]===0xff)return 'image/jpeg'
 if(bytes.length>=12&&bytes.subarray(0,4).toString('ascii')==='RIFF'&&bytes.subarray(8,12).toString('ascii')==='WEBP')return 'image/webp'
 return null
}

function readLocalSample():{bytes:Buffer;mime:string}{
 if(!liveImage)throw new Error('未设置 FACE_GEOMETRY_TEST_IMAGE')
 let stat:fs.Stats
 try{stat=fs.statSync(liveImage)}catch{throw new Error('FACE_GEOMETRY_TEST_IMAGE 指向的本机样本文件不存在或无法访问')}
 if(!stat.isFile())throw new Error('FACE_GEOMETRY_TEST_IMAGE 必须指向本机文件，不能是目录')
 if(stat.size<=0||stat.size>50*1024*1024)throw new Error(`FACE_GEOMETRY_TEST_IMAGE 样本大小不合适（${stat.size} 字节；允许 1 字节到 50MB）`)
 let bytes:Buffer
 try{bytes=fs.readFileSync(liveImage)}catch{throw new Error('无法读取 FACE_GEOMETRY_TEST_IMAGE 指定的本机样本文件，请检查读取权限')}
 const mime=detectImageMime(bytes)
 if(!mime)throw new Error('FACE_GEOMETRY_TEST_IMAGE 样本不是受支持的图片格式（仅支持 PNG、JPEG、WebP）')
 return {bytes,mime}
}

function isolatedOrigin(baseURL:string|undefined):string{
 if(!baseURL)throw new Error('缺少可用的页面 baseURL，请设置 PLAYWRIGHT_BASE_URL 指向隔离的本机 Vite 开发页面')
 let url:URL
 try{url=new URL(baseURL)}catch{throw new Error('页面 baseURL 不是有效地址')}
 if(!['http:','https:'].includes(url.protocol)||!['127.0.0.1','localhost'].includes(url.hostname))throw new Error('真实模型验证只允许访问隔离的本机 Vite 页面（127.0.0.1 或 localhost）')
 const port=url.port||(url.protocol==='https:'?'443':'80')
 if(['5178','8088','8090'].includes(port))throw new Error(`真实模型验证禁止连接正式端口 ${port}，请使用隔离的 Vite 端口`)
 return url.origin
}

test('本机真实模型：Edge 加载实际 Vite 模块在 Canvas 上检测公开单人样本并返回有效几何结果',async({page,baseURL})=>{
 test.setTimeout(120000)
 const origin=isolatedOrigin(baseURL)
 const {bytes,mime}=readLocalSample()
 const requests:{method:string;url:string}[]=[]
 await page.route('**/*',async route=>{
  const request=route.request()
  const raw=request.url()
  if(!raw.startsWith('http://')&&!raw.startsWith('https://'))return route.continue()
  requests.push({method:request.method(),url:raw})
  const url=new URL(raw)
  if(url.origin!==origin)return route.abort('blockedbyclient')
  if(url.pathname.startsWith('/api/'))return route.abort('blockedbyclient')
  if(request.isNavigationRequest()&&(url.pathname==='/'||url.pathname==='/index.html')){
   return route.fulfill({status:200,contentType:'text/html; charset=utf-8',body:'<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>face-geometry-live</title></head><body></body></html>'})
  }
  return route.continue()
 })
 await page.goto('/',{waitUntil:'domcontentloaded'})
 const summary:LiveSummary=await page.evaluate(async({imageBase64,mime}:{imageBase64:string;mime:string}):Promise<LiveSummary>=>{
  const runtimePath='/src/lib/face-geometry-runtime.ts'
  const geometryPath='/src/lib/face-geometry.ts'
  let decoded:{width:number;height:number;drawToCanvas(maxSide:number):{canvas:HTMLCanvasElement;width:number;height:number};close():void}|null=null
  let engine:{detect(canvas:HTMLCanvasElement):{faces:unknown[][]};close():void}|null=null
  let canvas:HTMLCanvasElement|null=null
  let outcome:LiveSummary={ok:false,stage:'init',message:'尚未开始',faceCount:0,landmarkCount:0,released:false,analysis:null}
  try{
   const runtime:any=await import(/* @vite-ignore */ runtimePath)
   const geometry:any=await import(/* @vite-ignore */ geometryPath)
   outcome.stage='decode-image'
   const binary=atob(imageBase64)
   const bytes=new Uint8Array(binary.length)
   for(let index=0;index<binary.length;index++)bytes[index]=binary.charCodeAt(index)
   const blob=new Blob([bytes.buffer as ArrayBuffer],{type:mime})
   const image=await runtime.decodeFaceImage(blob)
   decoded=image
   outcome.stage='create-engine'
   const instance=await runtime.createFaceGeometryEngine()
   engine=instance
   outcome.stage='draw-canvas'
   const prepared=image.drawToCanvas(geometry.FACE_GEOMETRY_MAX_ANALYSIS_SIDE)
   canvas=prepared.canvas
   outcome.stage='detect'
   const detection=instance.detect(prepared.canvas)
   const faces:unknown[][]=Array.isArray(detection?.faces)?detection.faces:[]
   const poseMatrices:unknown[]=Array.isArray(detection?.poseMatrices)?detection.poseMatrices:[]
   outcome.stage='analyze'
   const analysis:any=faces.length?geometry.analyzeFaceGeometry({view:'front',faces,poseMatrices,image:{width:prepared.width,height:prepared.height},original:{width:image.width,height:image.height}}):null
   outcome={
    ok:faces.length>0,
    stage:'done',
    message:analysis?.message??'本机模型未在样本中检测到人脸；请确认样本是单人清晰正脸公开图片',
    faceCount:faces.length,
    landmarkCount:Array.isArray(faces[0])?faces[0].length:0,
    released:false,
    analysis:analysis?{
     status:String(analysis.status??''),
     message:String(analysis.message??''),
     primary:String(analysis.suggestion?.primary?.label??''),
     value:String(analysis.suggestion?.value??''),
     reasonsCount:Array.isArray(analysis.suggestion?.primary?.reasons)?analysis.suggestion.primary.reasons.length:0,
     ratios:analysis.ratios?{
      lengthToWidth:Number(analysis.ratios.lengthToWidth),
      foreheadToCheek:Number(analysis.ratios.foreheadToCheek),
      jawToCheek:Number(analysis.ratios.jawToCheek),
      chinToJaw:Number(analysis.ratios.chinToJaw),
      faceWidthPx:Number(analysis.ratios.faceWidthPx),
      faceHeightPx:Number(analysis.ratios.faceHeightPx),
      faceHeightRatio:Number(analysis.ratios.faceHeightRatio),
     }:null,
     pose:analysis.pose?{
      pitchDegrees:Number(analysis.pose.pitchDegrees),
      yawDegrees:Number(analysis.pose.yawDegrees),
      rollDegrees:Number(analysis.pose.rollDegrees),
      source:String(analysis.pose.source??''),
     }:null,
     warnings:Array.isArray(analysis.warnings)?analysis.warnings.map(String):[],
    }:null,
   }
  }catch(error){
   outcome={ok:false,stage:outcome.stage,message:error instanceof Error?error.message:String(error),faceCount:0,landmarkCount:0,released:false,analysis:null}
  }finally{
   if(canvas){canvas.width=0;canvas.height=0}
   if(decoded){try{decoded.close()}catch{}}
   if(engine){try{engine.close()}catch{}}
   outcome.released=true
  }
  return outcome
 },{imageBase64:bytes.toString('base64'),mime})

 expect(summary.released,`资源未释放（阶段 ${summary.stage}）：${summary.message}`).toBe(true)
 expect(summary.stage,`真实模型验证未完成：${summary.message}`).toBe('done')
 expect(summary.ok,`真实模型验证失败（阶段 ${summary.stage}）：${summary.message}`).toBe(true)
 expect(summary.faceCount,`样本须为单人正脸，实际检测到 ${summary.faceCount} 张人脸：${summary.analysis?.message??summary.message}`).toBe(1)
 expect(summary.landmarkCount,`未返回完整人脸关键点（至少 468 点）：${summary.analysis?.message??summary.message}`).toBeGreaterThanOrEqual(468)
 expect(summary.analysis,'缺少几何分析结果').not.toBeNull()
 const analysis=summary.analysis as LiveAnalysis
 expect(analysis.status,`几何结果不适用：${analysis.message}`).toBe('OK')
 expect(analysis.message).toBeTruthy()
 expect(analysis.primary).toBeTruthy()
 expect(analysis.value.startsWith(analysis.primary)).toBe(true)
 expect(analysis.value.length).toBeLessThanOrEqual(200)
 expect(analysis.reasonsCount).toBeGreaterThanOrEqual(4)
 expect(analysis.value).not.toMatch(/身份分|相似度|置信度/)
 expect(analysis.ratios,`缺少几何比例：${analysis.message}`).not.toBeNull()
 const ratios=analysis.ratios as LiveRatios
 for(const [key,value] of Object.entries(ratios)){
  expect(Number.isFinite(value)&&value>0,`几何比例 ${key} 不是有效正数：${String(value)}`).toBe(true)
 }
 expect(ratios.faceHeightPx).toBeGreaterThanOrEqual(140)
 expect(analysis.pose,`未返回 3D 人脸变换矩阵姿态估计：${analysis.message}`).not.toBeNull()
 const pose=analysis.pose as LivePose
 expect(pose.source,`姿态来源应为 MediaPipe 人脸变换矩阵：${analysis.message}`).toBe('matrix')
 expect(analysis.warnings.some(warning=>warning.includes('未核验')),`真实模型已核验 3D 姿态，不应出现未核验提示：${analysis.warnings.join('；')}`).toBe(false)
 for(const [key,value] of Object.entries({pitchDegrees:pose.pitchDegrees,yawDegrees:pose.yawDegrees,rollDegrees:pose.rollDegrees})){
  expect(Number.isFinite(value),`3D 姿态 ${key} 不是有限数值：${String(value)}`).toBe(true)
 }
 expect(Math.abs(pose.pitchDegrees),`3D 俯仰角超出正面范围：${pose.pitchDegrees}`).toBeLessThanOrEqual(20)
 expect(Math.abs(pose.yawDegrees),`3D 偏航角超出正面范围：${pose.yawDegrees}`).toBeLessThanOrEqual(20)
 expect(Math.abs(pose.rollDegrees),`3D 翻滚角超出正面范围：${pose.rollDegrees}`).toBeLessThanOrEqual(12)
 const serialized=JSON.stringify(summary)
 expect(serialized).not.toMatch(/"x":|"y":|"faceLandmarks"|"landmarks"|"points"/)
 expect(requests.some(item=>item.url.includes('/face-geometry/model/face_landmarker.task')),'页面未从本机 Vite 加载 /face-geometry 模型').toBe(true)
 expect(requests.some(item=>item.url.includes('/face-geometry/wasm/')),'页面未从本机 Vite 加载 /face-geometry WASM').toBe(true)
 const nonRead=requests.filter(item=>!['GET','HEAD'].includes(item.method))
 expect(nonRead,`检测到非只读请求：${nonRead.map(item=>item.method+' '+item.url).join(', ')}`).toHaveLength(0)
 const external=requests.filter(item=>new URL(item.url).origin!==origin)
 expect(external,`检测到外部网络请求：${external.map(item=>item.url).join(', ')}`).toHaveLength(0)
 expect(requests.filter(item=>new URL(item.url).pathname.startsWith('/api/')),'验证期间不应访问工作台后端 /api/').toHaveLength(0)
})
