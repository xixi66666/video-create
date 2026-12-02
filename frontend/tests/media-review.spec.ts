import {test,expect} from '@playwright/test'
import {api,useIsolatedBackend} from './support/isolated-backend'
import {deflateSync} from 'node:zlib'
useIsolatedBackend()

function png(white:boolean){
  const chunk=(kind:string,data:Buffer)=>{
    const tag=Buffer.from(kind),size=Buffer.alloc(4),checksum=Buffer.alloc(4)
    size.writeUInt32BE(data.length)
    let crc=0xffffffff
    for(const b of Buffer.concat([tag,data])){crc^=b;for(let i=0;i<8;i++)crc=crc>>>1^(crc&1?0xedb88320:0)}
    checksum.writeUInt32BE((~crc)>>>0);return Buffer.concat([size,tag,data,checksum])
  }
  const header=Buffer.alloc(13);header.writeUInt32BE(32);header.writeUInt32BE(24,4);header[8]=8
  const pixels=Buffer.concat(Array.from({length:24},()=>Buffer.concat([Buffer.from([0]),Buffer.alloc(32,white?255:0)])))
  return Buffer.concat([Buffer.from('89504e470d0a1a0a','hex'),chunk('IHDR',header),chunk('IDAT',deflateSync(pixels)),chunk('IEND',Buffer.alloc(0))])
}
test('静帧、参考对照、返工和人工签收在刷新后可追溯',async({page,request})=>{
 const projectId='qa_'+Date.now()
 let state=(await(await request.get(api+'/api/v1/workspace')).json()).data
 async function save(type:string,payload:Record<string,unknown>){
   const r=await request.post(api+'/api/v1/commands',{data:{type,payload:{projectId,...payload},expectedVersion:state.version}})
   expect(r.ok(),await r.text()).toBe(true);state=(await r.json()).data
 }
 await save('CREATE_PROJECT',{id:projectId,title:'质检对照'})
 for(const [id,white] of [['black',false],['white',true]] as const){
   const bytes=png(white)
   const file=(await(await request.post(api+'/api/v1/files',{multipart:{file:{name:id+'.png',mimeType:'image/png',buffer:bytes}}})).json()).data
   await save('ADD_ASSET',{asset:{id,projectId,name:id+'.png',type:'image/png',size:bytes.length,fileRef:file.fileRef,sha256:file.sha256,createdAt:'',source:'test'}})
 }
 await page.goto('/projects/'+projectId+'?node=N36')
 const panel=page.getByRole('region',{name:'原件质检'})
 await panel.getByLabel('选择送审原件').selectOption('black')
 await panel.getByRole('button',{name:'测量原件'}).click()
 await expect(panel).toContainText('疑似全黑')
 await panel.getByLabel('并排对照').selectOption('white');await expect(panel.locator('img')).toHaveCount(2)
 await panel.getByLabel('复核位置和结果').fill('开场为全黑，应换为角色画面')
 await panel.getByRole('button',{name:'退回返工'}).click()
 await expect(panel.getByRole('status')).toContainText('已退回返工')
 await page.reload();await panel.getByLabel('选择送审原件').selectOption('black')
 await expect(panel.getByLabel('复核位置和结果')).toHaveValue('开场为全黑，应换为角色画面')
 await panel.getByLabel('选择送审原件').selectOption('white')
 await panel.getByRole('button',{name:'测量原件'}).click();await expect(panel).toContainText('疑似全白')
 await panel.getByLabel('复核位置和结果').fill('片尾有意白场，已对照镜头用途。')
 await panel.getByText('已完整查看原件并核对上述项目').click()
 await panel.getByRole('button',{name:'人工确认本原件'}).click()
 await expect(panel.getByRole('status')).toContainText('人工已确认')
})

test('母版逐镜对照能区分真实缺口和已交接的有意静止',async({page,request})=>{
 const projectId='motion_qa_'+Date.now()
 let state=(await(await request.get(api+'/api/v1/workspace')).json()).data
 async function save(type:string,payload:Record<string,unknown>){
   const r=await request.post(api+'/api/v1/commands',{data:{type,payload:{projectId,...payload},expectedVersion:state.version}})
   expect(r.ok(),await r.text()).toBe(true);state=(await r.json()).data
 }
 await save('CREATE_PROJECT',{id:projectId,title:'静止与补时对照'})
 const fs=await import('node:fs')
 const master=fs.readFileSync(new URL('./fixtures/blue.webm',import.meta.url))
 for(const [id,mime,bytes,name] of [['master','video/webm',master,'clip.webm'],['still','image/png',png(true),'title.png']] as const){
   const file=(await(await request.post(api+'/api/v1/files',{multipart:{file:{name,mimeType:mime,buffer:bytes}}})).json()).data
   await save('ADD_ASSET',{asset:{id,projectId,name,type:mime,size:bytes.length,fileRef:file.fileRef,sha256:file.sha256,createdAt:'',source:'test'}})
 }
 await save('CREATE_VISUAL_NEED',{id:'title',title:'标题卡',shotId:'S01',productionNodeId:'N27',desiredStartMs:0,desiredEndMs:500,motionIntent:'ACTION'})
 await save('CREATE_VISUAL_BATCH',{id:'batch',needId:'title',mediaKind:'IMAGE',prompt:'白底',externalModel:'fixture',budgetCents:0})
 await save('IMPORT_VISUAL_CANDIDATE',{id:'candidate',batchId:'batch',assetId:'still',costCents:0})
 await save('ADOPT_VISUAL_CANDIDATE',{id:'used',candidateId:'candidate',purpose:'TIMELINE',targetStartMs:0,targetEndMs:500,reason:'片头用途'})
 await save('USE_VISUAL_PLAN',{nodeId:'N32',placementIds:['used']})
 await page.goto('/projects/'+projectId+'?node=N37')
 const panel=page.getByRole('region',{name:'原件质检'})
 await panel.getByLabel('选择送审原件').selectOption('master')
 await expect(panel).toContainText('精剪 N32 实际采用')
 await expect(panel).toContainText('有缺口')
 await panel.getByRole('button',{name:'测量原件'}).click()
 await expect(panel.getByText('人工复核记录',{exact:true})).toBeVisible()
 await panel.getByText('全片无可见对白').click()
 await panel.getByLabel('复核位置和结果').fill('开头为标题，全片无对白。')
 await panel.getByText('已完整查看原件并核对上述项目').click()
 await panel.getByRole('button',{name:'人工确认本原件'}).click()
 await expect(page.getByText('采用表仍有画面缺口，请返回剪辑更新交接')).toBeVisible()
 state=(await(await request.get(api+'/api/v1/workspace')).json()).data
 await save('UPDATE_VISUAL_NEED',{needId:'title',title:'标题卡',shotId:'S01',productionNodeId:'N27',desiredStartMs:0,desiredEndMs:500,motionIntent:'STILL'})
 await page.reload();await panel.getByLabel('选择送审原件').selectOption('master')
 await expect(panel).toContainText('有意静止')
 await expect(panel.getByRole('status')).toContainText('制作依据已变')
 await expect(panel).not.toContainText('有缺口')
})
