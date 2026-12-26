import test from 'node:test'
import assert from 'node:assert/strict'
import {H3_BLOCK_END,H3_BLOCK_START,buildH3PromptLines,composeH3Prompt,h3ReferencePreview,hasGeneratedPromptBlock,missingPromptTags,promptTagRequirements,stripGeneratedPromptBlock,type PromptBuildInput} from '../src/lib/h3-prompt.ts'
import {h3ReferenceMode} from '../src/lib/local-reference.ts'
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
 assert.match(lines[3],/^<Picture 4> 一般参考/)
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
 assert.match(lines[0],/仅约束「林晚」这一角色的外观与服装，不与其他角色混用/)
 const unknown=buildH3PromptLines({references:[{candidateId:'x',role:'CHARACTER',characterId:'missing'}]})
 assert.match(unknown[0],/角色「missing」：保持该角色外观一致/)
})

test('角色、场景与目标机位分工明确，多角色各自绑定不混用',()=>{
 const input:PromptBuildInput={
  references:[
   {candidateId:'c1',role:'CHARACTER',characterId:'char1',view:'front',characterSnapshot:{id:'char1',name:'林晚',description:'黑色长发，青蓝色外衣',revision:2}},
   {candidateId:'c3',role:'SCENE'},
   {candidateId:'c4',role:'CAMERA'},
   {candidateId:'c2',role:'CHARACTER',characterId:'char2',view:'front',characterSnapshot:{id:'char2',name:'阿青',description:'白衣束发，腰间长剑',revision:1}},
  ],
  candidateNames:{c1:'林晚正面.png',c2:'阿青正面.png',c3:'古风舞台.png',c4:'侧面机位.png'},
 }
 const lines=buildH3PromptLines(input)
 assert.match(lines[0],/^<Picture 1> 角色「林晚」（正面）：黑色长发，青蓝色外衣/)
 assert.match(lines[0],/不与其他角色混用/)
 assert.match(lines[1],/^<Picture 2> 场景参考（只参考空间布局、固定道具与环境光色；不锁定机位、景别或透视。?）$/)
 assert.match(lines[2],/^<Picture 3> 目标机位参考（只参考目标机位的构图、景别、透视与镜头朝向；不替换人物身份或服装；每批最多 1 张。?）$/)
 assert.match(lines[3],/^<Picture 4> 角色「阿青」（正面）：白衣束发，腰间长剑/)
 assert.match(lines[3],/仅约束「阿青」这一角色的外观与服装/)
 assert.equal(lines[0].includes('阿青'),false)
 assert.equal(lines[3].includes('林晚'),false)
 assert.equal(lines.join('\n').includes('保证'),false)
 const preview=h3ReferencePreview(input)
 assert.deepEqual(preview.map(item=>[item.tag,item.roleName]),[['<Picture 1>','角色参考'],['<Picture 2>','场景参考'],['<Picture 3>','目标机位参考'],['<Picture 4>','角色参考']])
 assert.match(preview[0].binding,/角色：林晚 · 正面 · 版本 2/)
 assert.match(preview[1].scope,/不锁定机位/)
 assert.match(preview[2].scope,/不替换人物/)
 assert.match(preview[3].binding,/角色：阿青 · 正面 · 版本 1/)
 assert.equal(h3ReferencePreview({references:[{candidateId:'c1',role:'CHARACTER'}]},)[0].binding,'手动人物图片（未绑定角色视图）')
})

test('角色加目标机位双图法按实际顺序生成分工标签且模型提示词不含操作说明',()=>{
 const input:PromptBuildInput={
  references:[
   {candidateId:'cam',role:'CAMERA'},
   {candidateId:'c1',role:'CHARACTER',characterId:'char1',view:'front',characterSnapshot:{id:'char1',name:'林晚',description:'黑色长发，青蓝色外衣',revision:2}},
  ],
  candidateNames:{cam:'右侧机位.png',c1:'角色紧裁.png'},
 }
 assert.equal(h3ReferenceMode(input.references),'DUAL')
 const lines=buildH3PromptLines(input)
 assert.equal(lines.length,2)
 assert.match(lines[0],/^<Picture 1> 目标机位参考（同时参考环境布局、前后遮挡与光色；机位及景别以该图为准；不替换人物身份或服装）$/)
 assert.match(lines[1],/^<Picture 2> 角色「林晚」（正面）：黑色长发，青蓝色外衣/)
 assert.match(lines[1],/只看这张图里的身份与服饰，忽略它的背景、光色和机位/)
 assert.match(lines[1],/仅约束「林晚」这一角色的外观与服装，不与其他角色混用/)
 const forbidden=[/手写提示/,/保留你手写/,/逐镜核对/,/画面左右两侧的固定地标/,/不要求镜头全程静止/,/参考仅表达参考意图/,/必须固定|固定机位|相机不动/]
 for(const pattern of forbidden)assert.equal(pattern.test(lines.join('\n')),false)
 assert.equal(lines.join('\n').includes('月轮')||lines.join('\n').includes('红鼓')||lines.join('\n').includes('灯笼'),false)
 const preview=h3ReferencePreview(input)
 assert.match(preview[0].scope,/环境布局、前后遮挡与光色/)
 assert.match(preview[0].scope,/机位及景别以该图为准/)
 assert.match(preview[1].scope,/只看身份与服饰/)
 const handwritten='林晚在台上缓缓转身，衣袖随动作摆动，镜头轻推。'
 const prompt=composeH3Prompt(handwritten,input)
 assert.ok(prompt.startsWith(handwritten))
 for(const pattern of forbidden)assert.equal(pattern.test(prompt),false)
 assert.equal(composeH3Prompt(prompt,input),prompt)
 assert.equal(prompt.split('<Picture 1>').length-1,1)
 const reordered=composeH3Prompt(prompt,{...input,references:[input.references![1],input.references![0]]})
 assert.ok(reordered.startsWith(handwritten))
 assert.match(reordered,/<Picture 1> 角色「林晚」/)
 assert.match(reordered,/<Picture 2> 目标机位参考/)
 assert.equal(reordered.includes('<Picture 1> 目标机位参考'),false)
 for(const pattern of forbidden)assert.equal(pattern.test(reordered),false)
 assert.equal(reordered.includes('镜头轻推。'),true)
 const withScene=composeH3Prompt(reordered,{...input,references:[...input.references,{candidateId:'scene',role:'SCENE'}]})
 assert.ok(withScene.startsWith(handwritten))
 assert.match(withScene,/<Picture 3> 场景参考/)
 assert.equal(h3ReferenceMode([{role:'CHARACTER'},{role:'SCENE'},{role:'CAMERA'}]),'SCENE_CAMERA')
 assert.equal(h3ReferenceMode([{role:'SCENE'},{role:'CAMERA'}]),'SCENE_CAMERA')
 assert.equal(h3ReferenceMode([{role:'CHARACTER'}]),'STANDARD')
 assert.equal(h3ReferenceMode([{role:'CHARACTER'},{role:'SCENE'}]),'STANDARD')
})

test('更新含旧操作说明的自动块时移除说明且不改写手写内容',()=>{
 const input:PromptBuildInput={references:[
  {candidateId:'c1',role:'CHARACTER',characterId:'char1',view:'front',characterSnapshot:{id:'char1',name:'林晚',description:'黑色长发，青蓝色外衣',revision:2}},
  {candidateId:'cam',role:'CAMERA'},
 ],candidateNames:{c1:'角色紧裁.png',cam:'右侧机位.png'}}
 const beforeAction='手写动作在前：林晚在台上缓缓转身，衣袖随动作摆动。'
 const afterAction='手写补充：镜头轻推后停住。'
 const oldBlock=`${H3_BLOCK_START}\n<Picture 1> 角色「林晚」（正面）：黑色长发，青蓝色外衣（只看这张图里的身份与服饰，忽略它的背景、光色和机位；仅约束「林晚」这一角色的外观与服装，不与其他角色混用）\n<Picture 2> 目标机位参考（同时参考环境布局、前后遮挡与光色；机位及景别以该图为准；不替换人物身份或服装）\n手写提示：请写明画面左右两侧的固定地标和人物动作；不要求镜头全程静止，保留你手写的动作和镜头运动。参考仅表达参考意图，效果仍需生成后逐镜核对。\n${H3_BLOCK_END}`
 const oldPrompt=`${beforeAction}\n\n${oldBlock}\n\n${afterAction}`
 const updated=composeH3Prompt(oldPrompt,input)
 assert.ok(updated.startsWith(beforeAction))
 assert.ok(updated.endsWith(afterAction))
 assert.equal(updated.split(H3_BLOCK_START).length-1,1)
 assert.equal(updated.split(H3_BLOCK_END).length-1,1)
 assert.equal(updated.split('<Picture 1>').length-1,1)
 assert.equal(updated.split('<Picture 2>').length-1,1)
 assert.equal(updated.includes('手写提示'),false)
 assert.equal(updated.includes('保留你手写'),false)
 assert.equal(updated.includes('逐镜核对'),false)
 assert.equal(updated.includes('不要求镜头全程静止'),false)
 assert.match(updated,/只看这张图里的身份与服饰，忽略它的背景、光色和机位/)
 assert.match(updated,/同时参考环境布局、前后遮挡与光色；机位及景别以该图为准；不替换人物身份或服装/)
 assert.equal(composeH3Prompt(updated,input),updated)
})

test('标签更新保留手写动作，重排与删除后不残留旧绑定，全部移除时清理生成块',()=>{
 const handwritten='林晚在台上缓缓转身，衣袖随动作摆动，镜头保持可见运动。'
 const before:PromptBuildInput={references:[
  {candidateId:'c1',role:'CHARACTER',characterId:'char1',view:'front',characterSnapshot:{id:'char1',name:'林晚',description:'黑色长发，青蓝色外衣',revision:2}},
  {candidateId:'c3',role:'SCENE'},
  {candidateId:'c4',role:'CAMERA'},
 ],candidateNames:{c1:'林晚正面.png',c3:'古风舞台.png',c4:'侧面机位.png'}}
 const first=composeH3Prompt(handwritten,before)
 const second=composeH3Prompt(first,before)
 assert.equal(second,first)
 assert.ok(first.startsWith(handwritten))
 assert.equal(first.split('<Picture 1>').length-1,1)
 const reordered=composeH3Prompt(first,{...before,references:[before.references![2],before.references![0],before.references![1]]})
 assert.ok(reordered.startsWith(handwritten))
 assert.match(reordered,/<Picture 1> 目标机位参考/)
 assert.match(reordered,/<Picture 2> 角色「林晚」/)
 assert.match(reordered,/<Picture 3> 场景参考/)
 assert.equal(reordered.split('<Picture 2> 角色「林晚」').length-1,1)
 assert.equal(reordered.includes('<Picture 1> 角色「林晚」'),false)
 const removed=composeH3Prompt(reordered,{...before,references:[before.references![0],before.references![2]]})
 assert.ok(removed.startsWith(handwritten))
 assert.match(removed,/<Picture 1> 角色「林晚」/)
 assert.match(removed,/<Picture 2> 目标机位参考/)
 assert.equal(removed.includes('场景参考'),false)
 const afterText=composeH3Prompt(removed+'\n\n镜头最后停在灯笼上。',before)
 assert.ok(afterText.includes('镜头最后停在灯笼上。'))
 assert.match(afterText,/【\/参考与特征】\n\n镜头最后停在灯笼上。$/)
 const cleared=composeH3Prompt(afterText,{references:[]})
 assert.equal(cleared,handwritten+'\n\n镜头最后停在灯笼上。')
 assert.equal(hasGeneratedPromptBlock(cleared),false)
 assert.equal(cleared.includes('<Picture 1>'),false)
 assert.equal(composeH3Prompt(handwritten,{references:[]}),handwritten)
})
