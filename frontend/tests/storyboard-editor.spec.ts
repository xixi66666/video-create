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

test('N24 关键镜规格只合并当前镜头，缺结束画面可保存草稿并在表演页补齐',async({page})=>{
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
 await page.getByRole('button',{name:'选择镜头 S02'}).click()
 const source=page.locator('#node-output')
 if(!(await source.isVisible()))await page.locator('.storyboard-source .source-toggle').click()
 const before=await source.inputValue()
 await page.getByRole('tab',{name:'表演'}).click()
 await page.getByRole('tab',{name:'分镜'}).click()
 expect(await source.inputValue()).toBe(before)
 await page.getByRole('checkbox',{name:/关键镜/}).check()
 const keyed=JSON.parse(await source.inputValue())
 expect(keyed.shots[1].productionSpec).toMatchObject({keyShot:true})
 expect(keyed.shots[1].productionSpec.endState).toBeUndefined()
 await expect(page.getByText(/关键镜还没有结束画面/)).toBeVisible()
 const request=page.waitForRequest(value=>value.url().endsWith('/api/v1/commands')&&value.method()==='POST')
 await page.getByRole('button',{name:'保存草稿',exact:true}).click()
 await request
 expect(JSON.parse(savedText).shots[1].productionSpec).toMatchObject({keyShot:true})
 expect(JSON.parse(savedText).shots[1].productionSpec.endState).toBeUndefined()

 await page.getByRole('button',{name:'去「表演」页补充'}).click()
 await expect(page.getByRole('tab',{name:'表演'})).toHaveAttribute('aria-selected','true')
 await page.getByLabel(/起始画面/).fill('双手垂在身侧，视线落在来人脸上')
 await page.getByLabel(/结束画面/).fill('双手抱拳停在胸前，低头')
 await page.getByRole('tab',{name:'分镜'}).click()
 await page.getByLabel(/镜头任务/).fill('确认拜师')
 await page.getByLabel(/机位与角度/).fill('低机位略仰')
 await page.getByLabel(/构图与取景/).fill('人物居中，留出洞口微光')
 await page.getByLabel(/运镜/).fill('固定机位')
 await page.getByLabel(/连续性/).fill('右肩朝洞口')
 const edited=JSON.parse(await source.inputValue())
 expect(edited.shots[1].productionSpec).toMatchObject({keyShot:true,purpose:'确认拜师',cameraPosition:'低机位略仰',composition:'人物居中，留出洞口微光',cameraMovement:'固定机位',continuity:'右肩朝洞口',startState:'双手垂在身侧，视线落在来人脸上',endState:'双手抱拳停在胸前，低头'})
 expect(edited.exportedAt).toBe('2025-01-01T00:00:00Z')
 expect(edited.shots[0].startFrame).toBe(0)
 const saveRequest=page.waitForRequest(value=>value.url().endsWith('/api/v1/commands')&&value.method()==='POST')
 await page.getByRole('button',{name:'保存草稿',exact:true}).click()
 await saveRequest
 expect(JSON.parse(savedText).shots[1].productionSpec.endState).toBe('双手抱拳停在胸前，低头')
 await page.reload()
 await page.getByRole('button',{name:'选择镜头 S02'}).click()
 await expect(page.getByRole('checkbox',{name:/关键镜/})).toBeChecked()
 await page.getByRole('tab',{name:'表演'}).click()
 await expect(page.getByLabel(/结束画面/)).toHaveValue('双手抱拳停在胸前，低头')
 await page.setViewportSize({width:390,height:844})
 expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true)
})

test('抽卡新建预览用当前分镜，候选记录只读批次快照的制作要求',async({page})=>{
 const {state}=storyboardState()
 const project=state.projects[0]
 const shot=JSON.parse(project.nodes.N24.draft).shots[1]
 const currentShot={...shot,productionSpec:{keyShot:true,purpose:'当前版本任务',cameraPosition:'当前机位',composition:'当前构图',cameraMovement:'固定',continuity:'当前连续性',startState:'当前起始',endState:'新版 N24 收尾'}}
 const oldBatchShot={...shot}
 const keyedBatchShot={...shot,productionSpec:{keyShot:true,purpose:'确认拜师',cameraPosition:'低机位略仰',composition:'人物居中',cameraMovement:'固定机位',continuity:'右肩朝洞口',startState:'双手垂在身侧',endState:'抱拳停住'}}
 project.visualWorkbench={schemaVersion:3,revision:1,needs:[{id:'need1',title:'关键镜选片',description:'',productionNodeId:'N27',shotId:'S02',revision:0,createdAt:''}],batches:[
  {id:'oldBatch',needId:'need1',mediaKind:'VIDEO',prompt:'旧批次提示',modelSnapshot:{name:'fixture'},parameters:{},budgetCents:0,createdAt:'',storyboardShotId:'S02',storyboardShot:oldBatchShot},
  {id:'newBatch',needId:'need1',mediaKind:'VIDEO',prompt:'新批次提示',modelSnapshot:{name:'fixture'},parameters:{},budgetCents:0,createdAt:'',storyboardShotId:'S02',storyboardShot:keyedBatchShot}
 ],candidates:[
  {id:'cOld',needId:'need1',batchId:'oldBatch',assetId:'missing-old',fileRef:'',sha256:'0'.repeat(64),mediaKind:'VIDEO',seed:'',costCents:0,note:'',status:'PENDING',createdAt:''},
  {id:'cNew',needId:'need1',batchId:'newBatch',assetId:'missing-new',fileRef:'',sha256:'1'.repeat(64),mediaKind:'VIDEO',seed:'',costCents:0,note:'',status:'PENDING',createdAt:''}
 ],placements:[],uses:[],legacyAdoptions:[]}
 await page.route('**/api/v1/workspace',route=>route.fulfill({json:{data:state}}))
 await page.route('**/api/v1/projects/*/storyboard',route=>route.fulfill({json:{data:[currentShot]}}))
 await page.goto('/candidates?projectId=sample_focus&node=N27&need=need1')
 await expect(page.getByRole('heading',{name:'关键镜选片'})).toBeVisible()
 const oldCard=page.locator('[data-candidate-id="cOld"]')
 await oldCard.locator('summary').click()
 await expect(oldCard).toContainText('旧批次提示')
 await expect(oldCard.locator('.key-shot-end')).toHaveCount(0)
 const newCard=page.locator('[data-candidate-id="cNew"]')
 await newCard.locator('summary').click()
 await expect(newCard.locator('.key-shot-end')).toContainText('抱拳停住')
 await expect(newCard).not.toContainText('新版 N24 收尾')
 await page.getByRole('button',{name:'新建候选批次',exact:true}).click()
 await expect(page.getByRole('dialog')).toContainText('新版 N24 收尾')
 await expect(page.getByRole('dialog')).toContainText('当前版本任务')
})

test('原文 productionSpec 类型错误时提示修正且结构表单不覆盖原数据',async({page})=>{
 const {state,node}=storyboardState()
 const draft=JSON.parse(node.draft)
 draft.shots[1].productionSpec='bad'
 node.draft=JSON.stringify(draft,null,2)
 await page.route('**/api/v1/workspace',route=>route.fulfill({json:{data:state}}))
 await page.goto('/projects/sample_focus?node=N24')
 await page.getByRole('button',{name:'选择镜头 S02'}).click()
 await expect(page.locator('.storyboard-editor .field-warning[role="alert"]').filter({hasText:/productionSpec 须为对象/})).toBeVisible()
 const source=page.locator('#node-output')
 if(!(await source.isVisible()))await page.locator('.storyboard-source .source-toggle').click()
 const before=await source.inputValue()
 await page.getByRole('tab',{name:'表演'}).click()
 await page.getByRole('tab',{name:'分镜'}).click()
 expect(await source.inputValue()).toBe(before)
 await expect(page.getByRole('checkbox',{name:/关键镜/})).toHaveCount(0)
})

test('拆分镜头合计时长不变，新镜不复制表演/提示词/制作规格，重排后原文顺序更新',async({page})=>{
 const {state,node}=storyboardState()
 const seeded=JSON.parse(node.draft)
 seeded.shots[0].productionSpec={keyShot:true,purpose:'揭示眼神',endState:'眼神停在来人脸上',unknown:'保留字段'}
 node.draft=JSON.stringify(seeded,null,2)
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
 expect(split.shots[0].productionSpec).toMatchObject({keyShot:true,purpose:'揭示眼神',endState:'眼神停在来人脸上',unknown:'保留字段'})
 expect(split.shots[1]).toMatchObject({durationMs:1000,transition:'切到抱拳',action:''})
 expect(split.shots[1].performance).toBeUndefined()
 expect(split.shots[1].prompt).toBeUndefined()
 expect(split.shots[1].productionSpec).toBeUndefined()
 await expect(page.locator('.storyboard-notice')).toContainText('原结束画面保留在首镜')
 expect(split.shots[2].id).toBe('S02')
 await page.getByLabel('动作',{exact:true}).fill('抱拳后出声')
 await page.getByRole('button',{name:'上移',exact:true}).click()
 const moved=JSON.parse(await page.locator('#node-output').inputValue())
 expect(moved.shots[0].action).toBe('抱拳后出声')
 expect(moved.shots[1].id).toBe('S01')
 expect(moved.shots.reduce((sum:number,shot:any)=>sum+shot.durationMs,0)).toBe(5000)
})
