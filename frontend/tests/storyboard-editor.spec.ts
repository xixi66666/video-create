import {test,expect} from '@playwright/test'
import fs from 'node:fs'
import {initialState,type Catalog} from '../src/lib/domain'

const catalog=JSON.parse(fs.readFileSync(new URL('../src/data/catalog.json',import.meta.url),'utf8')) as Catalog

function storyboardState(){
 const state=initialState(catalog),project=state.projects[0],node=project.nodes.N24
 node.status='DRAFT';node.output=''
 node.draft=JSON.stringify({
  schemaVersion:2,
  exportedAt:'2025-01-01T00:00:00Z',
  assetNeeds:[],
  styleGuideRef:'洞底冷光',
  animaticRef:'不适用：隔离验收',
  hardShotTest:'不适用：隔离验收',
  shots:[
   {id:'S01',action:'眼神停半拍',framing:'近景',durationMs:2000,source:'生成',transition:'切到抱拳',prompt:'洞底微光，先保留眼神。',dialogue:[],startFrame:0,endFrame:48,visibleSpeaker:'燕道士'},
   {id:'S02',action:'抱拳、低头，轻唤师父',framing:'中景',durationMs:3000,source:'生成',transition:'接下一场',dialogue:[{line:1,speaker:'燕道士',text:'师父。'}]}
  ]
 },null,2)
 return {state,node,project}
}

test('N24 只切页签和镜头不改写原文，编辑后保存并刷新恢复未知字段',async({page})=>{
 const {state,node}=storyboardState()
 await page.route('**/api/v1/workspace',route=>route.fulfill({json:{data:state}}))
 let savedText=''
 await page.route('**/api/v1/commands',route=>{
  const command=route.request().postDataJSON() as {type:string;payload:Record<string,unknown>}
  expect(command.type).toBe('SAVE_NODE')
  savedText=String(command.payload.text??'')
  node.draft=savedText;state.version++
  return route.fulfill({json:{data:state}})
 })
 await page.goto('/projects/sample_focus?node=N24')
 await expect(page.getByRole('tab',{name:'分镜'})).toHaveAttribute('aria-selected','true')
 const before=await page.locator('#node-output').inputValue()
 await page.getByRole('tab',{name:'分镜'}).focus()
 await page.keyboard.press('ArrowRight')
 await expect(page.getByRole('tab',{name:'表演'})).toHaveAttribute('aria-selected','true')
 await page.getByRole('button',{name:'选择镜头 S02'}).click()
 await page.getByRole('tab',{name:'分镜'}).click()
 await expect(page.getByRole('button',{name:'选择镜头 S02'})).toHaveAttribute('aria-pressed','true')
 expect(await page.locator('#node-output').inputValue()).toBe(before)
 await expect(page.getByText('内容已保存',{exact:true})).toBeVisible()

 await page.getByLabel('动作',{exact:true}).fill('抱拳、低头，轻唤师父。')
 await page.getByRole('tab',{name:'表演'}).click()
 await page.getByRole('button',{name:'添加表演条目'}).click()
 const performance=page.locator('.performance-row').first()
 await performance.getByLabel('人物').fill('燕道士')
 await performance.getByLabel('触发时机').fill('听到对方说完')
 await performance.getByLabel('可见动作').fill('先看向来人停半拍，抱拳，低头后轻唤师父')
 await page.getByRole('tab',{name:'分镜'}).click()
 const edited=JSON.parse(await page.locator('#node-output').inputValue())
 expect(edited.shots[1].action).toBe('抱拳、低头，轻唤师父。')
 expect(edited.shots[1].performance[0]).toMatchObject({actor:'燕道士',cue:'听到对方说完',action:'先看向来人停半拍，抱拳，低头后轻唤师父'})
 expect(edited.exportedAt).toBe('2025-01-01T00:00:00Z')
 expect(edited.shots[0].startFrame).toBe(0)
 await expect(page.getByText('有未保存的修改',{exact:true})).toBeVisible()

 const request=page.waitForRequest(value=>value.url().endsWith('/api/v1/commands')&&value.method()==='POST')
 await page.getByRole('button',{name:'保存草稿',exact:true}).click()
 await request
 const saved=JSON.parse(savedText)
 expect(saved.exportedAt).toBe('2025-01-01T00:00:00Z')
 expect(saved.shots[0].startFrame).toBe(0)
 expect(saved.shots[1].performance[0].actor).toBe('燕道士')
 await expect(page.getByText('内容已保存',{exact:true})).toBeVisible()

 await page.reload()
 await page.getByRole('button',{name:'选择镜头 S02'}).click()
 await expect(page.getByLabel('动作',{exact:true})).toHaveValue('抱拳、低头，轻唤师父。')
 await page.getByRole('tab',{name:'表演'}).click()
 await expect(page.locator('.performance-row').first().getByLabel('人物')).toHaveValue('燕道士')
 await page.setViewportSize({width:390,height:844})
 expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true)
})

test('旧引用或空白原文不被自动替换，可展开编辑或显式开稿',async({page})=>{
 const {state,node}=storyboardState()
 node.draft='见 series.json dialogue'
 await page.route('**/api/v1/workspace',route=>route.fulfill({json:{data:state}}))
 await page.goto('/projects/sample_focus?node=N24')
 await expect(page.getByText(/当前原文不是有效的 JSON/)).toBeVisible()
 const source=page.locator('#node-output')
 await expect(source).toBeVisible()
 await expect(source).toHaveValue('见 series.json dialogue')
 await page.locator('.storyboard-placeholder').getByRole('button',{name:'插入字段模板'}).click()
 await expect(page.getByRole('dialog')).toBeVisible()
 await page.getByRole('button',{name:'取消',exact:true}).click()
 await expect(source).toHaveValue('见 series.json dialogue')
 node.draft=''
 await page.reload()
 await expect(page.getByRole('button',{name:'从空白开始'})).toBeVisible()
 await page.getByRole('button',{name:'从空白开始'}).click()
 const started=JSON.parse(await page.locator('#node-output').inputValue())
 expect(started.shots).toHaveLength(1)
 expect(started.shots[0].durationMs).toBe(1000)
 await expect(page.getByText('有未保存的修改',{exact:true})).toBeVisible()
})

test('原文改回旧内容时表单同步恢复，不被过期回写缓存覆盖',async({page})=>{
 const {state,node}=storyboardState()
 await page.route('**/api/v1/workspace',route=>route.fulfill({json:{data:state}}))
 let savedText=''
 await page.route('**/api/v1/commands',route=>{
  const command=route.request().postDataJSON() as {type:string;payload:Record<string,unknown>}
  savedText=String(command.payload.text??'')
  node.draft=savedText;state.version++
  return route.fulfill({json:{data:state}})
 })
 await page.goto('/projects/sample_focus?node=N24')
 await page.getByLabel('动作',{exact:true}).fill('A动作')
 const source=page.locator('#node-output')
 if(!(await source.isVisible()))await page.locator('.storyboard-source .source-toggle').click()
 await expect(source).toBeVisible()
 const a=await source.inputValue()
 expect(a).toContain('A动作')
 const b=a.replace('A动作','B动作')
 await source.fill(b)
 await expect(page.getByLabel('动作',{exact:true})).toHaveValue('B动作')
 await source.fill(a)
 await expect(page.getByLabel('动作',{exact:true})).toHaveValue('A动作')
 await page.getByLabel('动作',{exact:true}).fill('A动作续写')
 await expect(source).toHaveValue(/A动作续写/)
 await expect(source).not.toHaveValue(/B动作/)
 const request=page.waitForRequest(value=>value.url().endsWith('/api/v1/commands')&&value.method()==='POST')
 await page.getByRole('button',{name:'保存草稿',exact:true}).click()
 await request
 expect(savedText).toContain('A动作续写')
 expect(savedText).not.toContain('B动作')
})

test('拆分镜头合计时长不变，新镜不复制表演/提示词，重排后原文顺序更新',async({page})=>{
 const {state}=storyboardState()
 await page.route('**/api/v1/workspace',route=>route.fulfill({json:{data:state}}))
 await page.goto('/projects/sample_focus?node=N24')
 await page.getByRole('button',{name:'选择镜头 S01'}).click()
 const duration=page.getByRole('spinbutton',{name:/时长（毫秒）/})
 await duration.fill('2.5')
 await expect(duration).toHaveValue('2.5')
 await expect(page.getByText(/小数、非整数或超范围需修正/)).toBeVisible()
 await page.getByRole('button',{name:'拆分镜头'}).click()
 await expect(page.locator('.storyboard-notice')).toContainText('无法拆分')
 expect(JSON.parse(await page.locator('#node-output').inputValue()).shots[0].durationMs).toBe(2.5)
 await duration.fill('2000')
 await page.getByRole('button',{name:'拆分镜头'}).click()
 await expect(page.getByRole('button',{name:/^选择镜头 /})).toHaveCount(3)
 const split=JSON.parse(await page.locator('#node-output').inputValue())
 expect(split.shots.map((shot:any)=>shot.durationMs).reduce((sum:number,value:number)=>sum+value,0)).toBe(5000)
 expect(split.shots.map((shot:any)=>shot.id)).toHaveLength(new Set(split.shots.map((shot:any)=>shot.id)).size)
 expect(split.shots[0]).toMatchObject({id:'S01',durationMs:1000,transition:'',prompt:'洞底微光，先保留眼神。'})
 expect(split.shots[0].performance).toBeUndefined()
 expect(split.shots[1]).toMatchObject({durationMs:1000,transition:'切到抱拳',action:''})
 expect(split.shots[1].performance).toBeUndefined()
 expect(split.shots[1].prompt).toBeUndefined()
 expect(split.shots[2].id).toBe('S02')
 await page.getByLabel('动作',{exact:true}).fill('抱拳后出声')
 await page.getByRole('button',{name:'上移',exact:true}).click()
 const moved=JSON.parse(await page.locator('#node-output').inputValue())
 expect(moved.shots[0].action).toBe('抱拳后出声')
 expect(moved.shots[1].id).toBe('S01')
 expect(moved.shots.reduce((sum:number,shot:any)=>sum+shot.durationMs,0)).toBe(5000)
})
