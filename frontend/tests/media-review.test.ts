import test from 'node:test'
import assert from 'node:assert/strict'
import {initialLines,lineDifference} from '../src/lib/media-review.ts'
const base={assetId:'clip',sha256:'a',pictureScan:false,scanComplete:true,scanLimitSeconds:120,durationSeconds:4}
test('正确台词、首处错字、识别漏句都有明确结果',()=>{
 const segments=[{startSeconds:.25,endSeconds:2,text:'下山吧',confidence:.8}]
 const [row]=initialLines({...base,speechSegments:segments},'下山吧。')
 assert.equal(row.startSeconds,.25);assert.equal(row.checked,false);assert.match(lineDifference(row),/文字一致/)
 assert.match(lineDifference({...row,heard:'上山吧'}),/原稿「下山吧」/)
 const [matched,missing]=initialLines({...base,speechSegments:segments},'下山吧\n去松山')
 assert.equal(matched.startSeconds,.25);assert.equal(missing.expected,'去松山');assert.equal(missing.endSeconds,0);assert.equal(missing.heard,'')
 assert.equal(initialLines(base,'原稿')[0].heard,'')
 assert.match(lineDifference({...row,expected:'赶车',heard:'趕車'},{趕:'赶',車:'车'}),/文字一致/)
 assert.match(lineDifference({...row,expected:'护',heard:'互'},{護:'护'}),/首处差异/)
})
