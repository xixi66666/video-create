import {test,expect,type Page} from '@playwright/test'
import fs from 'node:fs'
import {applyCommand,initialState,type Catalog,type WorkspaceState} from '../src/lib/domain'

const catalog=JSON.parse(fs.readFileSync(new URL('../src/data/catalog.json',import.meta.url),'utf8')) as Catalog

type CommandBody={type:string;payload:Record<string,any>;expectedVersion?:number}

/**
 * 显式模拟服务端工作区与命令合同：/workspace 始终由服务端返回，/commands 按
 * CAS 版本和领域命令校验后更新服务端状态，不依赖浏览器本地保存。
 */
async function mockWorkspaceServer(page:Page,initial:WorkspaceState,options:{failCommands?:boolean|((command:CommandBody)=>boolean)}={}){
 let state=initial
 const commands:CommandBody[]=[]
 await page.route('**/api/v1/workspace',route=>route.fulfill({json:{code:0,data:state}}))
 await page.route('**/api/v1/commands',route=>{
  const command=route.request().postDataJSON() as CommandBody
  commands.push(command)
  const failed=typeof options.failCommands==='function'?options.failCommands(command):options.failCommands===true
  if(failed)return route.fulfill({status:409,json:{code:409,message:'测试版本冲突'}})
  if(command.expectedVersion!==undefined&&command.expectedVersion!==state.version)
   return route.fulfill({status:409,json:{code:409,message:'工作区版本已变化，请刷新后重试'}})
  try{
   state=applyCommand(state,{type:command.type,payload:command.payload,expectedVersion:command.expectedVersion},catalog)
   return route.fulfill({json:{code:0,message:'已保存',data:state}})
  }catch(error){
   return route.fulfill({status:400,json:{code:400,message:error instanceof Error?error.message:'操作失败'}})
  }
 })
 await page.route('**/api/v1/agent-runs**',route=>{
  const pathname=new URL(route.request().url()).pathname
  if(pathname.endsWith('/readiness'))
   return route.fulfill({json:{code:0,data:{online:false,liveModelsEnabled:false,message:'隔离测试未连接协作服务'}}})
  return route.fulfill({json:{code:0,data:[]}})
 })
 await page.route('**/api/v1/production-tools**',route=>{
  const pathname=new URL(route.request().url()).pathname
  if(pathname.endsWith('/readiness'))
   return route.fulfill({json:{code:0,data:{huobaoExpectedVersion:'0.1.0',kitsuExpectedVersion:'0.1.0',zouExpectedVersion:'0.1.0',ltxExpectedVersion:'0.1.0',huobao:{configured:false,online:false,message:'隔离测试未配置火宝'},kitsu:{configured:false,online:false,message:'隔离测试未配置 Kitsu'},ltx:{online:false,message:'隔离测试未配置 LTX'}}}})
  return route.fulfill({json:{code:0,data:{}}})
 })
 return {state:()=>state,commands}
}

async function openNode(page:Page,node='N02',options:{failCommands?:boolean|((command:CommandBody)=>boolean)}={}){
 const server=await mockWorkspaceServer(page,initialState(catalog),options)
 await page.goto('/projects/sample_focus?node='+node)
 return server
}

test('切换节点可取消或保存草稿，返回与刷新后文本仍在',async({page})=>{
 const server=await openNode(page,'N02')
 await page.getByLabel('本节点产物').fill('未保存的创作内容')
 await page.locator('.node-item').filter({hasText:'N03'}).click()
 await expect(page.getByRole('dialog')).toBeVisible()
 await page.getByRole('button',{name:'取消',exact:true}).click()
 await expect(page.getByLabel('本节点产物')).toHaveValue('未保存的创作内容')
 expect(server.commands).toHaveLength(0)
 await page.locator('.node-item').filter({hasText:'N03'}).click()
 await page.getByRole('button',{name:'保存草稿并继续'}).click()
 await expect(page).toHaveURL(/node=N03/)
 expect(server.commands).toHaveLength(1)
 expect(server.commands[0]).toMatchObject({type:'SAVE_NODE',payload:{projectId:'sample_focus',nodeId:'N02',text:'未保存的创作内容',complete:false}})
 expect(server.state().projects[0].nodes.N02.draft).toBe('未保存的创作内容')
 await page.locator('.node-item').filter({hasText:'N02'}).click()
 await expect(page.getByLabel('本节点产物')).toHaveValue('未保存的创作内容')
 await page.reload();await expect(page.getByLabel('本节点产物')).toHaveValue('未保存的创作内容')
})

test('离开作品、覆盖模板及导入文本都保护编辑内容',async({page})=>{
 const server=await openNode(page,'N02')
 await page.getByLabel('本节点产物').fill('保留我的草稿')
 await page.getByRole('button',{name:'插入字段模板'}).click()
 await page.getByRole('button',{name:'取消',exact:true}).click()
 await expect(page.getByLabel('本节点产物')).toHaveValue('保留我的草稿')
 await page.locator('input[type=file]').setInputFiles({name:'draft.txt',mimeType:'text/plain',buffer:Buffer.from('导入的新文本')})
 await page.getByRole('button',{name:'取消',exact:true}).click()
 await expect(page.getByLabel('本节点产物')).toHaveValue('保留我的草稿')
 await page.getByRole('link',{name:'我的作品',exact:true}).first().click()
 await page.getByRole('button',{name:'取消',exact:true}).click()
 await expect(page).toHaveURL(/projects\/sample_focus/)
 await expect(page.getByLabel('本节点产物')).toHaveValue('保留我的草稿')
 expect(server.commands).toHaveLength(0)
 expect(server.state().version).toBe(0)
 expect(server.state().projects[0].nodes.N02.draft).not.toBe('保留我的草稿')
})

test('阻塞节点提示可执行的下一步',async({page})=>{
 const server=await mockWorkspaceServer(page,initialState(catalog))
 await page.goto('/projects/sample_focus?node=N10')
 await expect(page.locator('.blocked-note')).toContainText('等待方向确认（G01）')
 await page.getByRole('button',{name:'去确认 G01',exact:true}).click()
 await expect(page).toHaveURL(/gate=G01/)
 await expect(page.locator('.gate-review')).toContainText('方向确认')
 await page.goto('/projects/sample_focus?node=N50')
 await expect(page.locator('.blocked-note')).toContainText('等待 N49')
 await page.getByRole('button',{name:'去完成 N49',exact:true}).click()
 await expect(page).toHaveURL(/node=N49/)
 expect(server.commands).toHaveLength(0)
})

test('拍板打开对应材料与版本清单，并保留逐项查看上下文',async({page})=>{
 const server=await mockWorkspaceServer(page,initialState(catalog))
 await page.goto('/approvals')
 await page.locator('.approval-card').filter({hasText:'选题立项'}).filter({hasText:'把时间，留给重要的事'}).getByRole('link',{name:'打开材料'}).click()
 await expect(page).toHaveURL(/gate=G02/)
 await expect(page.locator('.gate-review')).toContainText('选题立项')
 await expect(page.locator('.gate-material')).toHaveCount(7)
 await expect(page.locator('.editor-top .node-id')).toHaveText('N14')
 await page.locator('.gate-material').filter({hasText:'N08'}).click()
 await expect(page).toHaveURL(/gate=G02/)
 await expect(page.locator('.editor-top .node-id')).toHaveText('N08')
 expect(server.commands).toHaveLength(0)
 await page.setViewportSize({width:390,height:844})
 expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true)
 fs.mkdirSync('ui-artifacts',{recursive:true})
 await page.screenshot({path:'ui-artifacts/gate-materials-mobile.png',fullPage:true,animations:'disabled'})
})

test('刷新触发原生未保存提示，取消刷新后保留输入',async({page})=>{
 const server=await openNode(page,'N02')
 await page.getByLabel('本节点产物').fill('刷新前未保存的文字')
 const dialog=page.waitForEvent('dialog')
 // 取消 beforeunload 后不会完成导航，限定导航等待而不等待测试总超时。
 const reload=page.reload({timeout:2000}).catch(()=>null)
 const warning=await dialog
 expect(warning.type()).toBe('beforeunload')
 await warning.dismiss()
 await reload
 await expect(page.getByLabel('本节点产物')).toHaveValue('刷新前未保存的文字')
 expect(server.commands).toHaveLength(0)
 expect(server.state().version).toBe(0)
})

test('保存失败时保留输入且阻止离开，明确放弃后才能切换',async({page})=>{
 const server=await openNode(page,'N02',{failCommands:true})
 await page.getByLabel('本节点产物').fill('保存失败仍保留')
 await page.locator('.node-item').filter({hasText:'N03'}).click()
 await expect(page.getByRole('dialog')).toBeVisible()
 await page.getByRole('button',{name:'保存草稿并继续'}).click()
 await expect(page.locator('.toast.error')).toContainText('测试版本冲突')
 await expect(page.getByRole('dialog')).toBeVisible()
 await expect(page.getByLabel('本节点产物')).toHaveValue('保存失败仍保留')
 await expect(page).toHaveURL(/node=N02/)
 expect(server.commands).toHaveLength(1)
 expect(server.commands[0]).toMatchObject({type:'SAVE_NODE',payload:{projectId:'sample_focus',nodeId:'N02',text:'保存失败仍保留',complete:false}})
 expect(server.state().version).toBe(0)
 expect(server.state().projects[0].nodes.N02.draft).not.toBe('保存失败仍保留')
 await page.getByRole('button',{name:'放弃修改并继续'}).click()
 await expect(page).toHaveURL(/node=N03/)
})
