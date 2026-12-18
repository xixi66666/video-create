import test from 'node:test'
import assert from 'node:assert/strict'
import {audioOverrunWarning,formatFrameTime,framesToSeconds,guidesFromBatch,guideInputPayload,pickTemplateFrameOption,secondsToFrames,tailClipLabel,tailClipOptions,tailGuideEndFrame,templateMaxDurationMs,validateGuideDraft,validateGuideDrafts,H3_FPS,type GuideDraft} from '../src/lib/shot-guide.ts'
import type {VisualCandidate} from '../src/lib/visual-candidates.ts'

const images:VisualCandidate[]=[
 {id:'img1',needId:'n',batchId:'b',assetId:'a',fileRef:'indexeddb:a',sha256:'1'.repeat(64),mediaKind:'IMAGE',seed:'',costCents:0,note:'',status:'PENDING',createdAt:''},
 {id:'img2',needId:'n',batchId:'b',assetId:'b',fileRef:'indexeddb:b',sha256:'2'.repeat(64),mediaKind:'IMAGE',seed:'',costCents:0,note:'',status:'REJECTED',createdAt:''},
]
const videos:VisualCandidate[]=[
 {id:'vid1',needId:'n',batchId:'b',assetId:'v',fileRef:'indexeddb:v',sha256:'3'.repeat(64),mediaKind:'VIDEO',durationMs:5000,seed:'',costCents:0,note:'',status:'PENDING',createdAt:''},
]
const candidates=[...images,...videos]
const audioAssetIds=new Set(['audio1'])

test('24fps 秒与帧互转及模板帧档位',()=>{
 assert.equal(H3_FPS,24)
 assert.equal(secondsToFrames(1),24)
 assert.equal(framesToSeconds(124),124/24)
 assert.equal(formatFrameTime(24),'第 24 帧（1 秒）')
 assert.equal(pickTemplateFrameOption([124,175,226,277],0),124)
 assert.equal(pickTemplateFrameOption([124,175,226,277],5000),124)
 assert.equal(pickTemplateFrameOption([124,175,226,277],5200),175)
 assert.equal(pickTemplateFrameOption([124,175,226,277],99999),277)
 assert.equal(templateMaxDurationMs([124,175,226,277]),277/24*1000)
})

test('尾段档位与时长说明固定为 5/22/39 帧',()=>{
 assert.deepEqual([...tailClipOptions],[5,22,39])
 assert.equal(tailClipLabel(5),'5 帧（0.208 秒）')
 assert.equal(tailGuideEndFrame({frameIndex:120,clipFrames:22}),142)
})

test('定帧/尾段/音频引导的素材类型、帧号、重复与 MiMo 归属校验',()=>{
 assert.equal(validateGuideDraft({kind:'IMAGE',candidateId:'img1',frameIndex:12},{candidates,audioAssetIds}),'')
 assert.match(validateGuideDraft({kind:'IMAGE',candidateId:'vid1',frameIndex:12},{candidates,audioAssetIds}),/图片候选/)
 assert.match(validateGuideDraft({kind:'IMAGE',candidateId:'img2',frameIndex:12},{candidates,audioAssetIds}),/未淘汰/)
 assert.match(validateGuideDraft({kind:'IMAGE',candidateId:'img1',frameIndex:-1},{candidates,audioAssetIds}),/非负整数|不小于 0/)
 assert.match(validateGuideDraft({kind:'IMAGE',candidateId:'img1',frameIndex:1.5},{candidates,audioAssetIds}),/整数/)
 assert.equal(validateGuideDraft({kind:'TAIL',candidateId:'vid1',frameIndex:100,clipFrames:22},{candidates,audioAssetIds}),'')
 assert.match(validateGuideDraft({kind:'TAIL',candidateId:'img1',frameIndex:100,clipFrames:22},{candidates,audioAssetIds}),/视频候选/)
 assert.match(validateGuideDraft({kind:'TAIL',candidateId:'vid1',frameIndex:100,clipFrames:10},{candidates,audioAssetIds}),/5、22 或 39/)
 assert.equal(validateGuideDraft({kind:'AUDIO',assetId:'audio1',frameIndex:0},{candidates,audioAssetIds}),'')
 assert.match(validateGuideDraft({kind:'AUDIO',assetId:'other',frameIndex:0},{candidates,audioAssetIds}),/MiMo/)
 const drafts:GuideDraft[]=[
  {kind:'IMAGE',candidateId:'img1',frameIndex:0},
  {kind:'TAIL',candidateId:'vid1',frameIndex:10,clipFrames:5},
 ]
 assert.deepEqual(validateGuideDrafts(drafts,{candidates,audioAssetIds}),[])
 assert.match(validateGuideDrafts([...drafts,{kind:'IMAGE',candidateId:'img1',frameIndex:0}],{candidates,audioAssetIds})[0],/重叠/)
 assert.match(validateGuideDrafts(Array.from({length:10},(_,index)=>({kind:'IMAGE' as const,candidateId:'img1',frameIndex:index})),{candidates,audioAssetIds})[0],/最多 9/)
})

test('画面轨按完整帧区间判重，音频轨独立判重，不同素材同轨同帧也会冲突',()=>{
 const visualConflict:GuideDraft[]=[
  {kind:'IMAGE',candidateId:'img1',frameIndex:0},
  {kind:'TAIL',candidateId:'vid1',frameIndex:0,clipFrames:5},
 ]
 assert.match(validateGuideDrafts(visualConflict,{candidates,audioAssetIds})[0],/重叠/)
 const differentMaterial:GuideDraft[]=[
  {kind:'TAIL',candidateId:'vid1',frameIndex:100,clipFrames:22},
  {kind:'IMAGE',candidateId:'img1',frameIndex:110},
 ]
 assert.match(validateGuideDrafts(differentMaterial,{candidates,audioAssetIds})[0],/重叠/)
 const separateTracks:GuideDraft[]=[
  {kind:'IMAGE',candidateId:'img1',frameIndex:0},
  {kind:'AUDIO',assetId:'audio1',frameIndex:0},
  {kind:'TAIL',candidateId:'vid1',frameIndex:20,clipFrames:5},
  {kind:'AUDIO',assetId:'audio1',frameIndex:20},
 ]
 assert.deepEqual(validateGuideDrafts(separateTracks,{candidates,audioAssetIds}),[])
 const audioConflict:GuideDraft[]=[
  {kind:'AUDIO',assetId:'audio1',frameIndex:12},
  {kind:'AUDIO',assetId:'audio1',frameIndex:12},
 ]
 assert.match(validateGuideDrafts(audioConflict,{candidates,audioAssetIds})[0],/重叠/)
 assert.deepEqual(validateGuideDrafts([
  {kind:'TAIL',candidateId:'vid1',frameIndex:10,clipFrames:22},
  {kind:'IMAGE',candidateId:'img1',frameIndex:32},
 ],{candidates,audioAssetIds,maxFrames:124}),[])
})

test('按实际所选模板帧数校验引导帧位与尾段越界',()=>{
 const input={candidates,audioAssetIds,maxFrames:124}
 assert.match(validateGuideDraft({kind:'IMAGE',candidateId:'img1',frameIndex:124},input),/超出当前所选模板档位/)
 assert.equal(validateGuideDraft({kind:'IMAGE',candidateId:'img1',frameIndex:123},input),'')
 assert.match(validateGuideDraft({kind:'TAIL',candidateId:'vid1',frameIndex:110,clipFrames:22},input),/上镜尾段超出/)
 assert.equal(validateGuideDraft({kind:'TAIL',candidateId:'vid1',frameIndex:102,clipFrames:22},input),'')
 assert.match(validateGuideDraft({kind:'AUDIO',assetId:'audio1',frameIndex:124},input),/超出当前所选模板档位/)
})

test('音频实测时长预听提示能够发现超过模板档位与超出片段末尾',()=>{
 assert.deepEqual(audioOverrunWarning({audioDurationMs:3000,startFrame:0,maxDurationMs:5200,clipFrames:124}),[])
 const over=audioOverrunWarning({audioDurationMs:6000,startFrame:0,maxDurationMs:5200,clipFrames:124})
 assert.equal(over.length,2)
 assert.match(over[0],/超过当前模板最长档位/)
 assert.match(over[1],/超过当前片段/)
 const late=audioOverrunWarning({audioDurationMs:1000,startFrame:120,maxDurationMs:12000,clipFrames:124})
 assert.equal(late.length,1)
 assert.match(late[0],/结尾第 144 帧/,)
 const fractional=audioOverrunWarning({audioDurationMs:1000,startFrame:12,maxDurationMs:12000,clipFrames:35})
 assert.equal(fractional.length,1)
 assert.match(fractional[0],/结尾第 36 帧/)
 assert.deepEqual(audioOverrunWarning({audioDurationMs:1000,startFrame:12,maxDurationMs:12000,clipFrames:36}),[])
})

test('批次引导草稿只提交输入字段，不把冻结值带给后端',()=>{
 const drafts:GuideDraft[]=[
  {kind:'IMAGE',candidateId:'img1',frameIndex:0},
  {kind:'TAIL',candidateId:'vid1',frameIndex:100,clipFrames:22},
  {kind:'AUDIO',assetId:'audio1',frameIndex:12},
 ]
 assert.deepEqual(guideInputPayload(drafts),[
  {kind:'IMAGE',candidateId:'img1',frameIndex:0},
  {kind:'TAIL',candidateId:'vid1',frameIndex:100,clipFrames:22},
  {kind:'AUDIO',assetId:'audio1',frameIndex:12},
 ])
 const parsed=guidesFromBatch({id:'b',needId:'n',mediaKind:'VIDEO',prompt:'p',modelSnapshot:{},parameters:{},budgetCents:0,createdAt:'',guides:[
  {kind:'IMAGE',candidateId:'img1',frameIndex:0,fileRef:'f',sha256:'1'.repeat(64)},
  {kind:'TAIL',candidateId:'vid1',frameIndex:100,clipFrames:22,fileRef:'v',sha256:'2'.repeat(64),durationMs:5000},
  {kind:'AUDIO',assetId:'audio1',frameIndex:12,fileRef:'a',sha256:'3'.repeat(64)},
 ]})
 assert.deepEqual(parsed,drafts)
})
