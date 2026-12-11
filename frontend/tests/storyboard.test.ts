import test from 'node:test'
import assert from 'node:assert/strict'
import {MAX_DURATION_MS,durationMs,insertShot,isKeyShot,isValidDuration,isValidShotId,keyShotEndStateMissing,moveShot,parseSpokenLines,parseStoryboard,productionSpecError,shotPerformance,shotTiming,splitShot,totalDurationMs,uniqueShotId,type StoryboardShot} from '../src/lib/storyboard.ts'

const legacyShots:StoryboardShot[]=[
 {id:'S01',action:'眼神停半拍',framing:'近景',durationMs:2000,source:'生成',transition:'切到抱拳',prompt:'旧提示',dialogue:[],performance:[{actor:'燕道士',cue:'听到对方说完',action:'先看向来人停半拍'}],startFrame:0,endFrame:48,visibleSpeaker:'燕道士'},
 {id:'S02',action:'抱拳、低头，轻唤师父',framing:'中景',durationMs:3000,source:'生成',transition:'接下一场',dialogue:[{line:1,speaker:'燕道士',text:'师父。'}]}
]
const legacyDocument={schemaVersion:2,exportedAt:'2025-01-01T00:00:00Z',shots:legacyShots}

test('解析保留未知顶层和镜头字段，空白或非 JSON 原文只报错不改写',()=>{
 const parsed=parseStoryboard(JSON.stringify(legacyDocument))
 assert.ok(parsed.document)
 assert.equal(parsed.document!.exportedAt,'2025-01-01T00:00:00Z')
 assert.equal((parsed.document!.shots[0] as Record<string,unknown>).startFrame,0)
 assert.equal((parsed.document!.shots[0] as Record<string,unknown>).visibleSpeaker,'燕道士')
 assert.equal(parsed.document!.shots[1].performance,undefined)
 assert.equal(parseStoryboard('').empty,true)
 assert.match(parseStoryboard('见 series.json dialogue').error??'',/不是有效的 JSON/)
 assert.match(parseStoryboard('{"shots":{}}').error??'',/shots 数组/)
 const raw='见 series.json dialogue'
 assert.equal(parseStoryboard(raw).document,undefined)
 assert.equal(raw,'见 series.json dialogue')
})

test('拆镜保持总时长、镜号唯一、旧接点给后镜，且新镜不复制表演和提示词',()=>{
 const result=splitShot(legacyShots,0)
 assert.ok(result)
 const [front,back]=result!.shots
 assert.equal(totalDurationMs(result!.shots),5000)
 assert.equal(front.id,'S01')
 assert.equal(front.durationMs,1000)
 assert.equal(back.durationMs,1000)
 assert.equal(new Set(result!.shots.map(shot=>shot.id)).size,result!.shots.length)
 assert.equal(front.transition,'')
 assert.equal(back.transition,'切到抱拳')
 assert.equal(shotPerformance(front).length,1)
 assert.equal(shotPerformance(back).length,0)
 assert.equal(front.prompt,'旧提示')
 assert.equal(back.prompt,undefined)
 assert.equal((back as Record<string,unknown>).startFrame,undefined)
 assert.equal((back as Record<string,unknown>).exportedAt,undefined)
 assert.deepEqual(shotTiming(result!.shots).map(item=>[item.startMs,item.endMs]),[[0,1000],[1000,2000],[2000,5000]])
})

test('productionSpec 兼容缺省与空对象，关键镜结束画面和字段类型可提示',()=>{
 const keyed={...legacyShots[1],productionSpec:{keyShot:true,purpose:'确认拜师',cameraPosition:'低机位',composition:'人物居中',cameraMovement:'固定',continuity:'右肩朝洞口',startState:'双手垂在身侧',endState:'抱拳停住',unknown:'保留'}}
 assert.equal(productionSpecError(keyed),'')
 assert.equal(isKeyShot(keyed),true)
 assert.equal(keyShotEndStateMissing(keyed),false)
 assert.equal(isKeyShot({...keyed,productionSpec:{keyShot:false,endState:''}}),false)
 assert.equal(keyShotEndStateMissing({...keyed,productionSpec:{keyShot:true,endState:' '}}),true)
 assert.equal(keyShotEndStateMissing({...keyed,productionSpec:{}}),false)
 assert.equal(productionSpecError({...keyed,productionSpec:{}}),'')
 assert.match(productionSpecError({...keyed,productionSpec:'bad'}),/须为对象/)
 assert.match(productionSpecError({...keyed,productionSpec:{keyShot:'true'}}),/keyShot/)
 assert.match(productionSpecError({...keyed,productionSpec:{cameraMovement:7}}),/cameraMovement/)
})

test('拆关键镜和普通镜都保留首镜完整制作规格，后镜从空规格开始',()=>{
 const keySpec={keyShot:true,purpose:'确认拜师',cameraPosition:'低机位',continuity:'右肩朝洞口',endState:'抱拳停住',unknown:'保留'}
 const keyed={...legacyShots[1],transition:'接下一场',productionSpec:keySpec}
 const split=splitShot([keyed,legacyShots[0]],0)
 assert.ok(split)
 const [front,back]=split!.shots
 assert.deepEqual(front.productionSpec,keySpec)
 assert.equal(front.id,'S02')
 assert.equal(front.durationMs,1500)
 assert.equal(front.transition,'')
 assert.equal(back.transition,'接下一场')
 assert.equal(back.productionSpec,undefined)
 assert.equal(totalDurationMs(split!.shots),5000)
 const ordinarySpec={purpose:'普通镜头',endState:'门已打开',unknown:'普通字段'}
 const ordinary={...legacyShots[1],id:'S03',productionSpec:ordinarySpec}
 const ordinarySplit=splitShot([ordinary],0)
 assert.ok(ordinarySplit)
 const [ordinaryFront,ordinaryBack]=ordinarySplit!.shots
 assert.deepEqual(ordinaryFront.productionSpec,ordinarySpec)
 assert.equal(ordinaryFront.productionSpec?.keyShot,undefined)
 assert.equal(ordinaryFront.productionSpec?.endState,'门已打开')
 assert.equal(ordinaryBack.productionSpec,undefined)
 assert.equal(totalDurationMs(ordinarySplit!.shots),3000)
})

test('小数、非整数或超 int32 时长按无效处理，拒绝拆镜且不改写原值',()=>{
 const decimal={...legacyShots[0],durationMs:2.5}
 assert.equal(durationMs(decimal),0)
 assert.equal(isValidDuration(2.5),false)
 assert.equal(shotTiming([decimal])[0].valid,false)
 assert.equal(splitShot([decimal],0),undefined)
 assert.equal(decimal.durationMs,2.5)
 const tooLarge={...legacyShots[0],durationMs:MAX_DURATION_MS+1}
 assert.equal(durationMs(tooLarge),0)
 assert.equal(splitShot([tooLarge],0),undefined)
 assert.equal(tooLarge.durationMs,MAX_DURATION_MS+1)
 const max={...legacyShots[0],durationMs:MAX_DURATION_MS}
 const split=splitShot([max],0)
 assert.ok(split)
 assert.equal(split!.shots[0].durationMs+split!.shots[1].durationMs,MAX_DURATION_MS)
 assert.equal(splitShot(legacyShots,-1),undefined)
 assert.equal(splitShot([],-1),undefined)
})

test('镜号生成满足后端长度与格式，且超大可安全递增并兼容去空白占用',()=>{
 const long='S'.repeat(100)
 const longId=uniqueShotId([{id:long}],long)
 assert.equal(isValidShotId(longId),true)
 assert.ok(Array.from(longId).length<=100)
 assert.notEqual(longId,long)
 const huge='S9007199254740992'
 const hugeId=uniqueShotId([{id:huge}],huge)
 assert.equal(hugeId,'S9007199254740993')
 assert.equal(isValidShotId(hugeId),true)
 assert.equal(uniqueShotId([{id:' S01 '}],'S01'),'S02')
 const padded='S'+'0'.repeat(97)+'01'
 assert.equal(padded.length,100)
 const paddedId=uniqueShotId([{id:padded}],padded)
 assert.equal(isValidShotId(paddedId),true)
 assert.ok(Array.from(paddedId).length<=100)
 const spaced={id:'S 01'}
 assert.equal(uniqueShotId([spaced],'S 01'),'S01_2')
 assert.equal(spaced.id,'S 01')
})

test('重排后累计时间按当前顺序计算，添加与移除只改草稿数组',()=>{
 const moved=moveShot(legacyShots,1,-1)
 assert.ok(moved)
 assert.deepEqual(moved!.shots.map(shot=>shot.id),['S02','S01'])
 assert.deepEqual(shotTiming(moved!.shots).map(item=>[item.startMs,item.endMs]),[[0,3000],[3000,5000]])
 const added=insertShot(legacyShots,legacyShots.length-1,'S02')
 assert.equal(added.shots[2].id,'S03')
 assert.equal(added.shots[2].durationMs,1000)
 assert.equal(shotPerformance(added.shots[2]).length,0)
 assert.equal(totalDurationMs(legacyShots),5000)
})

test('N23 台词提示跳过集标题并按顺序编号',()=>{
 const lines=parseSpokenLines('第1集：出发\n\n旁白：风起。\n燕道士：师父。')
 assert.deepEqual(lines,[
  {line:1,speaker:'旁白',text:'风起。'},
  {line:2,speaker:'燕道士',text:'师父。'}
 ])
})
