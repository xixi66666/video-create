import test from 'node:test'
import assert from 'node:assert/strict'
import {H3_BLOCK_END,H3_BLOCK_START,buildH3PromptLines,composeH3Prompt,missingPromptTags,promptTagRequirements,stripGeneratedPromptBlock,type PromptBuildInput} from '../src/lib/h3-prompt.ts'
import type {VisualCharacter} from '../src/lib/visual-character.ts'

const characters:VisualCharacter[]=[{id:'char1',name:'林晚',description:'黑色长发，青蓝色外衣',views:{front:'c1',side:'c2'},revision:2,updatedAt:''}]
const base:PromptBuildInput={
 references:[
  {candidateId:'c1',role:'CHARACTER',characterId:'char1',view:'front',characterSnapshot:{id:'char1',name:'林晚',description:'黑色长发，青蓝色外衣',revision:2}},
  {candidateId:'c2',role:'CHARACTER',characterId:'char1',view:'side'},
  {candidateId:'s1',role:'STYLE'},
  {candidateId:'g1',role:'GENERAL'},
 ],
 videoReferences:[{candidateId:'v1'}],
 audioReferences:[{assetId:'a1'}],
 guides:[
  {kind:'IMAGE',candidateId:'c1',frameIndex:0},
  {kind:'TAIL',candidateId:'v1',frameIndex:100,clipFrames:22},
  {kind:'AUDIO',assetId:'a1',frameIndex:24},
 ],
 characters,
 names:{a1:'林晚台词.wav'},
 candidateNames:{c1:'正面.png',c2:'侧面.png',v1:'动作参考.mp4'},
}

test('提示词必需标签按图片、视频、音轨分类顺序生成',()=>{
 const req=promptTagRequirements(base)
 assert.deepEqual(req.pictures.map(item=>item.tag),['<Picture 1>','<Picture 2>','<Picture 3>','<Picture 4>'])
 assert.deepEqual(req.videos.map(item=>item.tag),['<Video 1>'])
 assert.deepEqual(req.audios.map(item=>item.tag),['<Audio 1>'])
 const lines=buildH3PromptLines(base)
 assert.match(lines[0],/^<Picture 1> 角色「林晚」（正面）：黑色长发，青蓝色外衣/)
 assert.match(lines[1],/^<Picture 2> 角色「林晚」（侧面）：黑色长发/)
 assert.match(lines[2],/^<Picture 3> 画面风格参考/)
 assert.match(lines[3],/^<Picture 4> 场景与一般参考/)
 assert.match(lines[4],/^<Video 1> /)
 assert.match(lines[5],/^<Audio 1> 音频参考「林晚台词\.wav」/)
 assert.match(lines[6],/^定帧引导：第 0 帧/)
 assert.match(lines[7],/^上镜尾段：动作参考\.mp4 从第 100 帧起使用末尾连续 22 帧/)
 assert.match(lines[8],/^音频引导：林晚台词\.wav 从第 24 帧（1 秒）开始/)
})

test('一键写入保留原提示词，重复点击更新旧标签块不重复堆积',()=>{
 const first=composeH3Prompt('镜头缓慢推近，人物回头。',base)
 assert.ok(first.startsWith('镜头缓慢推近，人物回头。'))
 assert.ok(first.includes(H3_BLOCK_START)&&first.includes(H3_BLOCK_END))
 assert.equal(first.split('<Picture 1>').length-1,1)
 assert.match(first,/角色「林晚」/)
 const changed=composeH3Prompt(first,{...base,audioReferences:[],references:[base.references![0]],videoReferences:[],guides:[]})
 assert.ok(changed.startsWith('镜头缓慢推近，人物回头。'))
 assert.equal(changed.split(H3_BLOCK_START).length-1,1)
 assert.equal(changed.includes('<Video 1>'),false)
 assert.equal(changed.includes('<Audio 1>'),false)
 const empty=composeH3Prompt('',base)
 assert.ok(empty.startsWith(H3_BLOCK_START))
})

test('切换模板时可移除自动生成的标签块并保留手写内容',()=>{
 const withBlock=composeH3Prompt('手写镜头描述。',base)
 const stripped=stripGeneratedPromptBlock(withBlock)
 assert.equal(stripped,'手写镜头描述。')
 assert.equal(stripGeneratedPromptBlock('仅手写内容'),'仅手写内容')
})

test('仅 guides 时不需要标签；缺失标签与旧单音轨提示正确',()=>{
 const guidesOnly:PromptBuildInput={guides:[{kind:'IMAGE',candidateId:'c1',frameIndex:12}],candidateNames:{c1:'定帧.png'}}
 assert.deepEqual(promptTagRequirements(guidesOnly).all,[])
 assert.deepEqual(missingPromptTags('任意提示词',guidesOnly),[])
 assert.deepEqual(missingPromptTags('没有标签',{references:[{candidateId:'c1',role:'STYLE'}]}),['<Picture 1>'])
 assert.deepEqual(promptTagRequirements({legacyAudio:true}).audios.map(item=>item.tag),['<Audio 1>'])
 assert.match(buildH3PromptLines({legacyAudio:true}).join('\n'),/<Audio 1> 台词参考/)
})

test('角色特征可回退读取角色库，未知角色仍生成稳定标签',()=>{
 const lines=buildH3PromptLines({references:[{candidateId:'c2',role:'CHARACTER',characterId:'char1',view:'side'}],characters})
 assert.match(lines[0],/角色「林晚」（侧面）：黑色长发/)
 const unknown=buildH3PromptLines({references:[{candidateId:'x',role:'CHARACTER',characterId:'missing'}]})
 assert.match(unknown[0],/角色「missing」：保持该角色外观一致/)
})
