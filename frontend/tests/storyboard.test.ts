import test from 'node:test'
import assert from 'node:assert/strict'
import {MAX_DURATION_MS,durationMs,insertShot,isValidDuration,isValidShotId,moveShot,parseSpokenLines,parseStoryboard,shotPerformance,shotTiming,splitShot,totalDurationMs,uniqueShotId,type StoryboardShot} from '../src/lib/storyboard.ts'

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
