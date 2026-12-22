import test from 'node:test'
import assert from 'node:assert/strict'
import {
 addScriptSegment,
 addSegmentDialogueLine,
 addShotDialogueLine,
 addSpokenToken,
 addStoryboardShot,
 clearShotPreviewAsset,
 draftSaveImpact,
 externalDraftConflict,
 formatMsToSeconds,
 hasShotPreviewAsset,
 moveScriptSegment,
 moveStoryboardShot,
 needDraftFromShot,
 newScriptDocument,
 newStoryboardDocument,
 nextScriptSegmentId,
 nodeEditingText,
 parseScriptDraft,
 parseSpokenDraft,
 removeScriptSegment,
 removeSegmentDialogueLine,
 removeShotDialogueLine,
 removeSpokenToken,
 scriptDocumentIssues,
 segmentDialogue,
 segmentDialogueInvalid,
 serializeJsonDocument,
 setShotPreviewAsset,
 shotPreviewAssetId,
 shotPreviewOriginLabel,
 spokenHintsFromText,
 spokenIssues,
 spokenScriptFromTokens,
 spokenTokens,
 storyboardIssues,
 updateScriptRoot,
 updateScriptSegment,
 updateSpokenToken,
 updateStoryboardShot,
 videoCoverSrc,
 withSpokenScript,
} from '../src/lib/canvas-script.ts'
import {buildShotPreviews,shotPhotoOptions} from '../src/lib/creative-canvas.ts'
import type {Asset,Project} from '../src/lib/domain.ts'
import {parseSpokenLines,parseStoryboard,shotDialogue,shotTiming,totalDurationMs,type StoryboardDocument,type StoryboardShot} from '../src/lib/storyboard.ts'

test('N22 只读识别纯文本、空稿、坏 JSON 与缺 segments 的 JSON，不改写原文',()=>{
 assert.equal(parseScriptDraft('').mode,'empty')
 assert.equal(parseScriptDraft('  \n ').mode,'empty')
 assert.equal(parseScriptDraft('第1集\n旁白：风起。\n他抬头看向门外。').mode,'plain')
 const broken=parseScriptDraft('{"segments":[{"id":"S01"}')
 assert.equal(broken.mode,'invalid')
 if(broken.mode==='invalid')assert.match(broken.error,/原文修正/)
 assert.equal(parseScriptDraft('{ 普通文字不是 JSON').mode,'invalid')
 const noSegments=parseScriptDraft('{"segments":{}}')
 assert.equal(noSegments.mode,'invalid')
 if(noSegments.mode==='invalid')assert.match(noSegments.error,/segments 数组/)
 const badRow=parseScriptDraft('{"segments":[{"id":"S01"},3]}')
 assert.equal(badRow.mode,'invalid')
 if(badRow.mode==='invalid')assert.match(badRow.error,/第 2 项/)
 assert.equal(parseScriptDraft('[1,2]').mode,'invalid')
})

test('N22 结构化编辑保留未知字段、关联编号与对话行附加字段，并可往返序列化',()=>{
 const source={
  version:7,
  title:'旧稿标题',
  segments:[
   {id:'s-a',action:'推门',transition:'切到院中',dialogue:[{speaker:'甲',text:'走',line:1,voiceRef:'v-1'}],linkedShotId:'S01',sourceRefs:['N16']},
   {id:'SEG02',action:'回头',speaker:'甲',transition:'接下一段',dialogue:[],extra:{keep:true}},
  ],
  claims:[{id:'c1',text:'可核对'}],
  sourceRefs:['N16 00:12'],
  estimatedDurationMs:8000,
  noDialogueReason:'',
  customMeta:{keep:true},
 }
 const parsed=parseScriptDraft(JSON.stringify(source))
 assert.equal(parsed.mode,'structured')
 assert.ok(parsed.mode==='structured')
 if(parsed.mode!=='structured')return
 const doc=parsed.document
 assert.deepEqual(doc,source)
 assert.equal(nextScriptSegmentId(doc.segments),'SEG01')

 const updated=updateScriptSegment(doc,0,segment=>{
  segment.action='推门而入'
  segment.transition='切到院中石阶'
  const rows=segmentDialogue(segment)
  rows[0].text='走快点'
 })
 assert.equal(doc.segments[0].action,'推门', '原对象不被修改')
 assert.equal(updated.segments[0].action,'推门而入')
 assert.equal(updated.segments[0].linkedShotId,'S01')
 assert.deepEqual(updated.segments[0].sourceRefs,['N16'])
 assert.equal((updated.segments[0].dialogue as Record<string,unknown>[])[0].voiceRef,'v-1')
 assert.equal((updated.segments[0].dialogue as Record<string,unknown>[])[0].line,1)
 assert.equal(updated.version,7)
 assert.deepEqual(updated.claims,source.claims)
 assert.deepEqual(updated.customMeta,{keep:true})
 assert.deepEqual(updated.segments[1].extra,{keep:true})

 const withRoot=updateScriptRoot(updated,{estimatedDurationMs:9000,extraRoot:'保留'})
 assert.equal(withRoot.estimatedDurationMs,9000)
 assert.equal(withRoot.extraRoot,'保留')
 assert.equal(withRoot.title,'旧稿标题')
 assert.equal(withRoot.segments[0].linkedShotId,'S01')

 const added=addSegmentDialogueLine(updated,0)
 assert.equal(segmentDialogue(added.segments[0]).length,2)
 assert.deepEqual(segmentDialogue(added.segments[0])[1],{speaker:'',text:''})
 assert.equal((added.segments[0].dialogue as Record<string,unknown>[])[0].voiceRef,'v-1')
 const removed=removeSegmentDialogueLine(added,0,0)
 assert.deepEqual(segmentDialogue(removed.segments[0]),[{speaker:'',text:''}])
 assert.equal(removeSegmentDialogueLine(removed,0,9),removed)

 const withSegment=addScriptSegment(withRoot)
 assert.equal(withSegment.segments.length,3)
 assert.equal(withSegment.segments[2].id,'SEG01')
 assert.deepEqual(withSegment.segments[2].dialogue,[])
 const second=addScriptSegment(withSegment)
 assert.equal(second.segments[3].id,'SEG03')
 assert.equal(withRoot.segments[1]?.id,'SEG02')
 const moved=moveScriptSegment(withSegment,2,-1)
 assert.deepEqual(moved.segments.map(segment=>segment.id),['s-a','SEG01','SEG02'])
 assert.equal(moveScriptSegment(withSegment,0,-1),withSegment)
 assert.deepEqual(removeScriptSegment(withSegment,0).segments.map(segment=>segment.id),['SEG02','SEG01'])

 const text=serializeJsonDocument(moved)
 const again=parseScriptDraft(text)
 assert.equal(again.mode,'structured')
 if(again.mode==='structured'){
  assert.deepEqual(again.document,moved)
  assert.equal(again.document.version,7)
  assert.equal((again.document.segments[0] as Record<string,unknown>).linkedShotId,'S01')
  assert.deepEqual(again.document.customMeta,{keep:true})
 }
})

test('N22 非法 dialogue 和缺失字段不被自动覆盖，校验提示只作参考',()=>{
 const broken={segments:[{id:'S01',action:'推门',transition:'切',dialogue:'见附件'}],claims:[],sourceRefs:['原创'],estimatedDurationMs:1000}
 const parsed=parseScriptDraft(JSON.stringify(broken))
 assert.equal(parsed.mode,'structured')
 if(parsed.mode!=='structured')return
 const doc=parsed.document
 assert.equal(segmentDialogueInvalid(doc.segments[0]),true)
 assert.deepEqual(segmentDialogue(doc.segments[0]),[])
 assert.equal(addSegmentDialogueLine(doc,0),doc)
 assert.equal(removeSegmentDialogueLine(doc,0,0),doc)
 assert.equal(serializeJsonDocument(updateScriptSegment(doc,0,segment=>{segment.action='推门再停'})).includes('"dialogue": "见附件"'),true)
 const issues=scriptDocumentIssues(doc)
 assert.ok(issues.some(issue=>issue.includes('dialogue 须为对象数组')))
 assert.ok(issues.some(issue=>issue.includes('无对白原因')))

 const valid={segments:[{id:'S1',action:'走',transition:'切',dialogue:[{speaker:'旁白',text:'风起。'}]}],claims:[],sourceRefs:['原创'],estimatedDurationMs:5000}
 assert.deepEqual(scriptDocumentIssues(valid as never),[])
 assert.deepEqual(scriptDocumentIssues(newScriptDocument()).length>0,true)
 const silent={segments:[{id:'S1',action:'静默',transition:'切',dialogue:[]}],claims:[],sourceRefs:['原创'],estimatedDurationMs:1000,noDialogueReason:'全片无对白'}
 assert.deepEqual(scriptDocumentIssues(silent as never),[])

 const problems=scriptDocumentIssues({
  segments:[
   {id:' ',action:'',transition:'',dialogue:[{speaker:'甲：乙',text:'第一行\n第二行'}]},
   {id:'S1',action:'x',transition:'y',dialogue:[]},
   {id:'S1',action:'x',transition:'y',dialogue:[]},
  ],
  claims:'x',
  sourceRefs:[],
  estimatedDurationMs:0,
 } as never)
 for(const keyword of ['缺少编号','缺少动作','缺少转场','说话人无效','台词须单列','编号重复','claims 须为数组','sourceRefs','预计时长'])assert.ok(problems.some(issue=>issue.includes(keyword)),`缺少提示：${keyword}`)
})

test('N23 台词纯文本、结构化稿与草稿空行可逐句往返，字段与角色需求原样保留',()=>{
 assert.equal(parseSpokenDraft('').mode,'empty')
 assert.equal(parseSpokenDraft('第1集\n\n旁白：风起。\n燕道士：师父。').mode,'plain')
 assert.equal(parseSpokenDraft('{"spokenScript":').mode,'invalid')
 assert.equal(parseSpokenDraft('{"pronunciationGuide":[]}').mode,'invalid')
 const plainTokens=spokenTokens('第1集\n\n旁白：风起。\n乱写一行\n燕道士：')
 assert.deepEqual(plainTokens.map(token=>token.kind),['heading','blank','dialogue','invalid','dialogue'])
 assert.equal(plainTokens[4].text,'')

 const source={
  spokenScript:'第1集：出发\n旁白：风起。\n\n燕道士：师父。',
  pronunciationGuide:[{term:'燕',reading:'yān'}],
  timingEstimate:12,
  previewRefs:['待试听'],
  characterNeeds:[{speaker:'旁白',ageGroup:'未知'}],
  customMeta:{keep:true},
 }
 const parsed=parseSpokenDraft(JSON.stringify(source))
 assert.equal(parsed.mode,'structured')
 if(parsed.mode!=='structured')return
 const doc=parsed.document
 const tokens=parsed.tokens
 assert.deepEqual(tokens.map(token=>token.kind),['heading','dialogue','blank','dialogue'])
 assert.deepEqual(spokenIssuesFrom(tokens,doc),[])

 const edited=updateSpokenToken(tokens,1,{text:'风起了。'})
 assert.equal(tokens[1].text,'风起。', '原 token 不被修改')
 const nextDoc=withSpokenScript(doc,edited)
 assert.equal(nextDoc.spokenScript,'第1集：出发\n旁白：风起了。\n\n燕道士：师父。')
 assert.deepEqual(nextDoc.pronunciationGuide,source.pronunciationGuide)
 assert.deepEqual(nextDoc.characterNeeds,source.characterNeeds)
 assert.equal(nextDoc.timingEstimate,12)
 assert.deepEqual(nextDoc.previewRefs,['待试听'])
 assert.deepEqual(nextDoc.customMeta,{keep:true})
 assert.equal(doc.spokenScript,source.spokenScript)

 const withBlankLine=withSpokenScript(nextDoc,addSpokenToken(spokenTokens(nextDoc.spokenScript)))
 assert.ok(withBlankLine.spokenScript.endsWith('\n：'))
 const reparsed=parseSpokenDraft(serializeJsonDocument(withBlankLine))
 assert.equal(reparsed.mode,'structured')
 if(reparsed.mode==='structured'){
  const last=reparsed.tokens.at(-1)
  assert.equal(last?.kind,'dialogue')
  assert.equal(last?.speaker,'')
  assert.equal(last?.text,'')
  assert.deepEqual(reparsed.document.characterNeeds,source.characterNeeds)
  assert.equal(reparsed.document.customMeta !== undefined,true)
 }
 const dropped=removeSpokenToken(tokens,1)
 assert.deepEqual(dropped.map(token=>token.kind),['heading','blank','dialogue'])
 assert.equal(spokenScriptFromTokens(dropped),'第1集：出发\n\n燕道士：师父。')

 const emptyLine=spokenTokens('：')
 assert.equal(emptyLine[0].kind,'dialogue')
 assert.ok(spokenIssues(emptyLine).some(issue=>issue.includes('缺少说话人')))
 assert.ok(spokenIssues(emptyLine).some(issue=>issue.includes('缺少台词正文')))
 assert.ok(spokenIssues(spokenTokens('乱写一行'))[0].includes('第 1 行须填写'))
 const missingRoots=spokenIssues(spokenTokens('旁白：风起。'),{spokenScript:'旁白：风起。'})
 assert.ok(missingRoots.some(issue=>issue.includes('timingEstimate')))
 assert.ok(missingRoots.some(issue=>issue.includes('pronunciationGuide')))
 assert.ok(missingRoots.some(issue=>issue.includes('previewRefs')))
 const silentIssue=spokenIssues(spokenTokens(''),{spokenScript:''})
 assert.ok(silentIssue.some(issue=>issue.includes('noDialogueReason')))
 assert.ok(spokenIssues(spokenTokens('第1集')).some(issue=>issue.includes('只有集标题')))
 assert.deepEqual(spokenIssues(spokenTokens('')),[])
})

function spokenIssuesFrom(tokens:ReturnType<typeof spokenTokens>,doc:Parameters<typeof spokenIssues>[1]){
 return spokenIssues(tokens,doc)
}

test('N23 台词提示兼容结构化稿与纯文本，供 N24 对白引用',()=>{
 const expected=[{line:1,speaker:'旁白',text:'风起。'},{line:2,speaker:'燕道士',text:'师父。'}]
 assert.deepEqual(spokenHintsFromText(JSON.stringify({spokenScript:'第1集：出发\n旁白：风起。\n燕道士：师父。',unknown:1})),expected)
 assert.deepEqual(spokenHintsFromText('旁白：风起。\n燕道士：师父。'),expected)
 assert.deepEqual(spokenHintsFromText(''),[])
 assert.deepEqual(spokenHintsFromText('{"spokenScript":'),[])
 assert.deepEqual(spokenHintsFromText(undefined),[])
 assert.deepEqual(parseSpokenLines('旁白：风起。'),[expected[0]])
})

const storyboardSource:StoryboardDocument={
 schemaVersion:2,
 exportedAt:'2025-01-01T00:00:00Z',
 extraTop:'keep',
 assetNeeds:[{id:'need-1',shotId:'S01'}],
 styleGuideRef:'N07 风格规范',
 shots:[
  {
   id:'S01',
   action:'眼神停半拍',
   framing:'近景',
   durationMs:2000,
   source:'生成',
   transition:'切到抱拳',
   dialogue:[{line:1,speaker:'甲',text:'走',refId:'dlg-1'}],
   performance:[{actor:'甲',cue:'听到',action:'回头'}],
   productionSpec:{purpose:'开场',keyShot:true,endState:'回头停住',unknown:'保留'},
   cameraRef:'cam-1',
  },
  {id:'S02',action:'抱拳',framing:'中景',durationMs:3000,source:'生成',transition:'接下一场',dialogue:[]},
 ],
}

test('N24 镜头更新保留顶层未知字段、制作规格、表演和对白关联字段，并可往返',()=>{
 const parsed=parseStoryboard(JSON.stringify(storyboardSource))
 assert.ok(parsed.document)
 const doc=parsed.document!
 const updated=updateStoryboardShot(doc,0,shot=>{
  shot.action='停半拍再回头'
  shot.durationMs=2500
  const rows=shot.dialogue as Record<string,unknown>[]
  rows[0].text='快走'
 })
 assert.equal(doc.shots[0].action,'眼神停半拍', '原稿不被就地改写')
 const shot=updated.shots[0] as StoryboardShot&Record<string,unknown>
 assert.equal(shot.action,'停半拍再回头')
 assert.equal(shot.durationMs,2500)
 assert.equal(shot.cameraRef,'cam-1')
 assert.deepEqual(shot.performance,storyboardSource.shots[0].performance)
 assert.deepEqual(shot.productionSpec,storyboardSource.shots[0].productionSpec)
 assert.equal((shot.dialogue as Record<string,unknown>[])[0].refId,'dlg-1')
 assert.equal(updated.schemaVersion,2)
 assert.equal(updated.exportedAt,'2025-01-01T00:00:00Z')
 assert.equal(updated.extraTop,'keep')
 assert.deepEqual(updated.assetNeeds,storyboardSource.assetNeeds)
 assert.equal(updateStoryboardShot(updated,9,()=>{throw new Error('不应调用')}),updated)

 const again=parseStoryboard(serializeJsonDocument(updated))
 assert.ok(again.document)
 assert.deepEqual(again.document,updated)
})

test('N24 新增与排序镜头沿用唯一镜号和默认字段，保留文档其它内容',()=>{
 const blank=newStoryboardDocument()
 assert.deepEqual(blank.shots,[])
 assert.deepEqual(blank.assetNeeds,[])
 const first=addStoryboardShot(blank)
 assert.equal(first.index,0)
 assert.equal(first.id,'S01')
 assert.deepEqual(first.document.shots[0],{id:'S01',action:'',framing:'',durationMs:1000,source:'',transition:'',dialogue:[]})
 const second=addStoryboardShot(first.document)
 assert.equal(second.index,1)
 assert.equal(second.id,'S02')
 assert.equal(first.document.shots.length,1, '原文档不被修改')

 const added=addStoryboardShot(storyboardSource)
 assert.equal(added.id,'S03')
 assert.equal(added.document.shots.length,3)
 assert.equal(added.document.extraTop,'keep')
 assert.deepEqual(added.document.assetNeeds,storyboardSource.assetNeeds)

 const moved=moveStoryboardShot(added.document,2,-1)
 assert.ok(moved)
 assert.equal(moved!.index,1)
 assert.deepEqual(moved!.document.shots.map(shot=>shot.id),['S01','S03','S02'])
 assert.equal(added.document.shots[2].id,'S03', '排序不修改原文档')
 assert.equal(moved!.document.extraTop,'keep')
 assert.equal(moveStoryboardShot(added.document,0,-1),undefined)
 assert.equal(moveStoryboardShot(added.document,1,5),undefined)
})

test('N24 对白引用优先使用 N23 未占用行，非法 dialogue 不被覆盖且未知字段保留',()=>{
 const hints=parseSpokenLines('旁白：风起。\n甲：走。\n甲：回头。')
 const doc=parseStoryboard(serializeJsonDocument(storyboardSource)).document!
 const first=addShotDialogueLine(doc,0,hints)
 assert.equal(first.changed,true)
 assert.equal(first.index,1)
 const rows=shotDialogue(first.document.shots[0])
 assert.deepEqual(rows[1],{line:2,speaker:'甲',text:'走。'})
 assert.equal((rows[0] as Record<string,unknown>).refId,'dlg-1')
 assert.deepEqual(first.document.shots[0].performance,doc.shots[0].performance)
 assert.equal(first.document.shots[0].cameraRef,'cam-1')
 assert.equal(doc.shots[0].dialogue?.length,1)

 const missingDialogue={shots:[{id:'S01',action:'a',framing:'b',durationMs:1000,source:'c',transition:'d'}]} as StoryboardDocument
 const created=addShotDialogueLine(missingDialogue,0,hints)
 assert.equal(created.changed,true)
 assert.deepEqual(shotDialogue(created.document.shots[0])[0],{line:1,speaker:'旁白',text:'风起。'})
 const blank={shots:[{id:'S01',action:'a',framing:'b',durationMs:1000,source:'c',transition:'d',dialogue:[]}]} as StoryboardDocument
 const manual=addShotDialogueLine(blank,0,[])
 assert.deepEqual(shotDialogue(manual.document.shots[0])[0],{line:1,speaker:'',text:''})

 const invalid=parseStoryboard('{"shots":[{"id":"S01","action":"a","framing":"b","durationMs":1000,"source":"c","transition":"d","dialogue":"旧文本"}]}').document!
 const blocked=addShotDialogueLine(invalid,0,hints)
 assert.equal(blocked.changed,false)
 assert.equal(blocked.document,invalid)
 assert.equal(blocked.index,-1)
 assert.equal(removeShotDialogueLine(invalid,0,0),invalid)

 const removed=removeShotDialogueLine(first.document,0,0)
 assert.equal(shotDialogue(removed.shots[0]).length,1)
 assert.equal(shotDialogue(removed.shots[0])[0].line,2)
 assert.equal(removed.extraTop,'keep')
})

test('镜头时长、累计时间与分镜列表只换算一次：4200 毫秒显示约 4.2 秒',()=>{
 assert.equal(formatMsToSeconds(4200),'4.2')
 assert.equal(formatMsToSeconds(2500),'2.5')
 assert.equal(formatMsToSeconds(1000),'1')
 assert.equal(formatMsToSeconds(0),'0')
 assert.equal(formatMsToSeconds(1500),'1.5')
 assert.equal(formatMsToSeconds(1250),'1.25')
 assert.equal(formatMsToSeconds(1001),'1.001')
 assert.equal(formatMsToSeconds(2100),'2.1')
 assert.equal(formatMsToSeconds(300),'0.3')
 assert.equal(`约 ${formatMsToSeconds(4200)} 秒`,'约 4.2 秒')
 assert.notEqual(`约 ${formatMsToSeconds(4200)} 秒`,'约 0.004 秒')
 const shots=[{id:'S01',durationMs:4200},{id:'S02',durationMs:2500},{id:'S03',durationMs:1000}] as StoryboardShot[]
 const timings=shotTiming(shots)
 assert.deepEqual(timings.map(item=>`${formatMsToSeconds(item.startMs)}–${formatMsToSeconds(item.endMs)} 秒`),['0–4.2 秒','4.2–6.7 秒','6.7–7.7 秒'])
 assert.equal(formatMsToSeconds(totalDurationMs(shots)),'7.7')
})

test('N24 校验提示覆盖镜号、时长、对白覆盖和关键镜结束画面，草稿可保留问题',()=>{
 const hints=[{line:1,speaker:'甲',text:'走'}]
 const good={shots:[{id:'S01',action:'回头',framing:'近景',durationMs:1000,source:'生成',transition:'切',dialogue:[{line:1,speaker:'甲',text:'走'}]}]}
 assert.deepEqual(storyboardIssues(good as never,hints),[])
 assert.ok(storyboardIssues(good as never,[...hints,{line:2,speaker:'乙',text:'停'}]).some(issue=>issue.includes('未分配到镜头')))

 const missing=storyboardIssues({shots:[
  {id:'',action:'',framing:'',durationMs:0,source:'',transition:'',prompt:5},
  {id:'S 01',action:'x',framing:'y',durationMs:2.5,source:'z',transition:'t',dialogue:[{line:9,speaker:'',text:'a\nb'}],performance:[5],productionSpec:{keyShot:true,endState:''}},
  {id:'S02',action:'x',framing:'y',durationMs:1000,source:'z',transition:'t',dialogue:[]},
  {id:'S02',action:'x',framing:'y',durationMs:1000,source:'z',transition:'t',dialogue:[]},
 ],extra:'保留'} as never,hints)
 for(const keyword of ['缺少镜号','缺少动作','缺少景别','缺少素材来源','缺少接点','时长须为正整数毫秒','提示词须为文本','缺少 dialogue 数组','未分配到镜头','第 2 镜镜号格式无效','第 4 镜镜号重复','对白行号 9 不在 N23','不在 N23','缺少说话人','台词须单列','performance 须为对象数组','结束画面']){
  assert.ok(missing.some(issue=>issue.includes(keyword)),`缺少提示：${keyword}`)
 }
 const invalidDialogue=storyboardIssues({shots:[{id:'S01',action:'a',framing:'b',durationMs:1000,source:'c',transition:'d',dialogue:'旧文本'}]} as never)
 assert.ok(invalidDialogue.some(issue=>issue.includes('dialogue 须为对象数组')))
 const badProd=storyboardIssues({shots:[{id:'S01',action:'a',framing:'b',durationMs:1000,source:'c',transition:'d',dialogue:[],productionSpec:{cameraMovement:7}}]} as never)
 assert.ok(badProd.some(issue=>issue.includes('cameraMovement')))
})

test('镜头创建画面需求只包含需求字段并截断超长内容，保持动态意图',()=>{
 const shot={id:'S01',action:'回头看向院门',framing:'近景',durationMs:2000,source:'生成',transition:'切到远门',prompt:'夜雨',dialogue:[]} as StoryboardShot
 const draft=needDraftFromShot(shot,'N29')
 assert.equal(draft.productionNodeId,'N29')
 assert.equal(draft.shotId,'S01')
 assert.equal(draft.motionIntent,'ACTION')
 assert.equal(draft.title,'镜头 S01 画面需求')
 assert.match(draft.description,/动作：回头看向院门/)
 assert.match(draft.description,/景别：近景/)
 assert.match(draft.description,/接点：切到远门/)
 assert.match(draft.description,/提示词：夜雨/)
 assert.deepEqual(Object.keys(draft).sort(),['description','motionIntent','productionNodeId','shotId','title'])
 assert.equal(needDraftFromShot(shot).productionNodeId,'N27')

 const longId='镜'.repeat(100)
 const huge=needDraftFromShot({...shot,id:longId,action:'动'.repeat(20000),framing:''},'N27')
 assert.ok(huge.title.length<=120)
 assert.equal(huge.description.length,10000)
 assert.match(huge.description,/^动作：动/)
 const fallback=needDraftFromShot({id:'',action:'',framing:'',durationMs:1000,source:'',transition:'',dialogue:[]} as StoryboardShot)
 assert.equal(fallback.shotId,'')
 assert.ok(fallback.title.length>0)
 assert.ok(fallback.description.length>0)
})

test('草稿保存影响与外部更新冲突判断明确提示已完成的复查风险',()=>{
 const changed=draftSaveImpact('COMPLETED','上一版正式产物','新的草稿内容')
 assert.equal(changed.changesCompleted,true)
 assert.match(changed.toast,/需复查/)
 assert.match(changed.detail,/正式产物保留上一版/)
 assert.match(changed.detail,/需复查/)
 assert.match(changed.detail,/不会自动完成或拍板/)

 const same=draftSaveImpact('COMPLETED','同一版','同一版')
 assert.equal(same.changesCompleted,false)
 assert.match(same.detail,/一致/)
 assert.match(same.detail,/不会自动拍板/)

 const revalidation=draftSaveImpact('NEEDS_REVALIDATION','上一版','新草稿')
 assert.equal(revalidation.changesCompleted,false)
 assert.match(revalidation.detail,/仍为需复查/)

 const fresh=draftSaveImpact('DRAFT','','新草稿')
 assert.equal(fresh.changesCompleted,false)
 assert.match(fresh.detail,/不会自动完成节点或拍板/)

 assert.equal(externalDraftConflict('旧草稿','旧草稿'),false)
 assert.equal(externalDraftConflict('旧草稿','别处保存的新草稿'),true)
})

test('节点编辑文本与画布卡片一致：草稿为空时回退正式产物且不触发修改',()=>{
 const outputOnly={status:'COMPLETED',draft:'',output:serializeJsonDocument(storyboardSource),revision:3}
 const before=JSON.stringify(outputOnly)
 const editing=nodeEditingText(outputOnly)
 assert.equal(editing,outputOnly.output)
 assert.equal(nodeEditingText({draft:'   ',output:'旧产物'}),'旧产物')
 assert.equal(nodeEditingText({draft:'最新草稿',output:'旧产物'}),'最新草稿')
 assert.equal(nodeEditingText({draft:'仅草稿'}),'仅草稿')
 assert.equal(nodeEditingText({draft:'',output:''}),'')
 assert.equal(nodeEditingText(undefined),'')
 assert.equal(JSON.stringify(outputOnly),before,'读取回退不得改写节点对象')
 const parsed=parseStoryboard(editing)
 assert.ok(parsed.document)
 assert.deepEqual(parsed.document!.shots.map(shot=>shot.id),['S01','S02'])
})

test('手动指定与移除镜头照片只改 previewAssetId，保留全部未知字段并可往返',()=>{
 const doc=parseStoryboard(serializeJsonDocument(storyboardSource)).document!
 assert.equal(hasShotPreviewAsset(doc.shots[0]),false)
 assert.equal(shotPreviewAssetId(doc.shots[0]),'')
 const set=setShotPreviewAsset(doc,1,'asset_apricot')
 assert.notEqual(set,doc)
 assert.equal(doc.shots[1].previewAssetId,undefined,'原文档不被就地修改')
 assert.equal(set.shots[1].previewAssetId,'asset_apricot')
 assert.equal(shotPreviewAssetId(set.shots[1]),'asset_apricot')
 assert.equal(hasShotPreviewAsset(set.shots[1]),true)
 assert.equal((set.shots[1] as Record<string,unknown>).cameraRef,undefined)
 assert.deepEqual(set.assetNeeds,storyboardSource.assetNeeds)
 assert.equal(set.extraTop,'keep')
 assert.equal(set.shots[0].action,'眼神停半拍')
 assert.equal(shotPreviewAssetId({...set.shots[1],previewAssetId:'  asset_trim  '}),'asset_trim')
 assert.equal(shotPreviewAssetId({...set.shots[1],previewAssetId:7 as never}),'')

 assert.equal(setShotPreviewAsset(set,1,'asset_apricot'),set,'相同照片不重复改写')
 assert.equal(setShotPreviewAsset(set,1,'   '),set,'空 ID 不写入')
 assert.equal(setShotPreviewAsset(set,9,'asset_x'),set,'越界镜头不写入')
 assert.equal(clearShotPreviewAsset(doc,1),doc,'未指定时移除不产生改动')
 assert.equal(clearShotPreviewAsset(set,9),set,'越界移除不产生改动')

 const cleared=clearShotPreviewAsset(set,1)
 assert.notEqual(cleared,set)
 assert.equal(Object.prototype.hasOwnProperty.call(cleared.shots[1],'previewAssetId'),false)
 assert.equal(hasShotPreviewAsset(cleared.shots[1]),false)
 const {previewAssetId:ignored,...expectedShot}=set.shots[1] as Record<string,unknown>
 assert.deepEqual(cleared.shots[1],expectedShot)
 assert.deepEqual(cleared.assetNeeds,storyboardSource.assetNeeds)
 assert.equal(cleared.extraTop,'keep')

 const added=parseStoryboard(serializeJsonDocument(set)).document!
 assert.equal(added.shots[1].previewAssetId,'asset_apricot')
 assert.equal((added.shots[0] as Record<string,unknown>).cameraRef,'cam-1')
 const removed=parseStoryboard(serializeJsonDocument(cleared)).document!
 assert.equal(removed.shots[1].previewAssetId,undefined)
 assert.deepEqual(removed.shots[1],doc.shots[1])
})

test('预览来源标签与视频封面地址只做展示转换，不改原件路径',()=>{
 assert.equal(shotPreviewOriginLabel('manual'),'手动参考')
 assert.equal(shotPreviewOriginLabel('adopted'),'已采用')
 assert.equal(shotPreviewOriginLabel('kept'),'已保留')
 assert.equal(shotPreviewOriginLabel('candidate'),'候选')
 assert.equal(shotPreviewOriginLabel('reference'),'图片参考')
 assert.equal(shotPreviewOriginLabel('unknown'),'画面预览')
 assert.equal(videoCoverSrc('/api/v1/files/clip1'),'/api/v1/files/clip1#t=0.05')
 assert.equal(videoCoverSrc('/api/v1/files/clip1#t=2'),'/api/v1/files/clip1#t=2')
 assert.equal(videoCoverSrc(''),'#t=0.05')
})

test('编辑中的 previewAssetId 经 B 的预览构建即时生效，选择器只提供本作合法图片',()=>{
 const project={id:'p1',title:'测试',brief:'',template:'SCREENCAST',platforms:['DOUYIN'],budget:0,sample:false,poster:'blue',createdAt:'2026-01-01T00:00:00.000Z',nodes:{},approvals:{},bindings:{},nodeBindings:{}} as Project
 const asset=(id:string,projectId:string,fileRef:string,type='image/png',name=`${id}.png`):Asset=>({id,projectId,name,type,size:10,source:'上传',fileRef,createdAt:'2026-01-01T00:00:00.000Z'})
 const assets=[asset('a1','p1','/api/v1/files/photo1','image/png','雨夜灯塔.png'),asset('foreign','p2','/api/v1/files/foreign','image/png','他作.png'),asset('audio','p1','/api/v1/files/audio','audio/wav','旁白.wav'),asset('remote','p1','https://evil.example/x.png','image/png','外链.png')]
 const options=shotPhotoOptions(project,assets)
 assert.deepEqual(options.map(option=>option.assetId),['a1'])
 assert.deepEqual(options.map(option=>option.alt),['雨夜灯塔.png'])
 assert.equal(options[0].origin,'manual')
 const doc=parseStoryboard(serializeJsonDocument(storyboardSource)).document!
 const empty=buildShotPreviews(project,assets,doc.shots)
 assert.deepEqual(empty.get('S01'),[])
 assert.deepEqual(empty.get('S02'),[])
 const withPhoto=setShotPreviewAsset(doc,1,'a1')
 const previews=buildShotPreviews(project,assets,withPhoto.shots)
 assert.equal(previews.get('S01')?.length,0)
 assert.equal(previews.get('S02')?.length,1)
 assert.equal(previews.get('S02')?.[0].src,'/api/v1/files/photo1')
 assert.equal(previews.get('S02')?.[0].origin,'manual')
 assert.equal(previews.get('S02')?.[0].alt,'雨夜灯塔.png')
 const cleared=buildShotPreviews(project,assets,clearShotPreviewAsset(withPhoto,1).shots)
 assert.deepEqual(cleared.get('S02'),[])
})
