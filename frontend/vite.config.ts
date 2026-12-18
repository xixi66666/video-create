import {defineConfig,type Plugin} from 'vite'
import vue from '@vitejs/plugin-vue'
import * as fs from 'node:fs'
import * as path from 'node:path'
import {fileURLToPath} from 'node:url'
import type {IncomingMessage,ServerResponse} from 'node:http'

const faceGeometryDir=fileURLToPath(new URL('./.cache/face-geometry',import.meta.url))
const FACE_GEOMETRY_PREFIX='/face-geometry/'
// 只暴露校验脚本安装的固定文件，避免目录遍历或把未校验文件带入构建。
const FACE_GEOMETRY_FILES:Record<string,string>={
 'model/face_landmarker.task':'application/octet-stream',
 'wasm/vision_wasm_internal.js':'text/javascript; charset=utf-8',
 'wasm/vision_wasm_internal.wasm':'application/wasm',
 'wasm/vision_wasm_module_internal.js':'text/javascript; charset=utf-8',
 'wasm/vision_wasm_module_internal.wasm':'application/wasm',
 'manifest.json':'application/json; charset=utf-8',
}

function faceGeometryRequestHandler(req:IncomingMessage,res:ServerResponse,next:()=>void){
 const url=(req.url??'').split('?')[0]
 if(!url.startsWith(FACE_GEOMETRY_PREFIX)){next();return}
 let relative:string
 try{relative=decodeURIComponent(url.slice(FACE_GEOMETRY_PREFIX.length))}catch{res.statusCode=400;res.setHeader('Content-Type','text/plain; charset=utf-8');res.end('无效的资源路径');return}
 const contentType=FACE_GEOMETRY_FILES[relative]
 if(!contentType){res.statusCode=404;res.setHeader('Content-Type','text/plain; charset=utf-8');res.end('本机人脸几何资源不存在');return}
 if(req.method!=='GET'&&req.method!=='HEAD'){res.statusCode=405;res.setHeader('Allow','GET, HEAD');res.setHeader('Content-Type','text/plain; charset=utf-8');res.end('仅支持 GET 或 HEAD');return}
 const filePath=path.join(faceGeometryDir,...relative.split('/'))
 let stat:fs.Stats
 try{stat=fs.statSync(filePath);if(!stat.isFile())throw new Error('not-file')}catch{res.statusCode=404;res.setHeader('Content-Type','text/plain; charset=utf-8');res.end('本机人脸几何资源尚未安装，请运行 node scripts/prepare-face-geometry.mjs --model <已校验模型文件路径>');return}
 res.statusCode=200
 res.setHeader('Content-Type',contentType)
 res.setHeader('Content-Length',String(stat.size))
 res.setHeader('Cache-Control','no-store')
 res.setHeader('X-Content-Type-Options','nosniff')
 if(req.method==='HEAD'){res.end();return}
 const stream=fs.createReadStream(filePath)
 stream.on('error',()=>{if(!res.headersSent)res.statusCode=500;res.end()})
 stream.pipe(res)
}

function faceGeometryPlugin():Plugin{
 let outDir=''
 return {
  name:'face-geometry-runtime',
  configResolved(config){outDir=path.resolve(config.root,config.build.outDir)},
  configureServer(server){server.middlewares.use((req,res,next)=>faceGeometryRequestHandler(req,res,next))},
  configurePreviewServer(server){server.middlewares.use((req,res,next)=>faceGeometryRequestHandler(req,res,next))},
  closeBundle(){
   if(!fs.existsSync(faceGeometryDir))return
   for(const relative of Object.keys(FACE_GEOMETRY_FILES)){
    const source=path.join(faceGeometryDir,...relative.split('/'))
    if(!fs.existsSync(source))continue
    const destination=path.join(outDir,'face-geometry',...relative.split('/'))
    fs.mkdirSync(path.dirname(destination),{recursive:true})
    fs.copyFileSync(source,destination)
   }
  },
 }
}

export default defineConfig({plugins:[vue(),faceGeometryPlugin()],server:{proxy:{'/api':{target:process.env.VITE_API_TARGET??'http://127.0.0.1:8088',changeOrigin:false}}},build:{outDir:'dist',sourcemap:false}})
