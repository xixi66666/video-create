import test from 'node:test'
import assert from 'node:assert/strict'
import {
  analyzeFaceGeometry,
  compareFaceGeometryViews,
  extractFacePoseFromMatrix,
  faceGeometryViews,
  faceGeometryViewLabels,
  faceShapeLabels,
  faceShapeIds,
  isAllowedFaceAssetRef,
  isFaceGeometryImageAsset,
  FACE_GEOMETRY_COMPARE_DISCLAIMER,
  FACE_GEOMETRY_DISCLAIMER,
  FACE_GEOMETRY_LIMITS,
  FACE_GEOMETRY_MAX_VALUE_LENGTH,
  FACE_GEOMETRY_MODEL_SHA256,
  FACE_GEOMETRY_MODEL_SIZE,
  FACE_GEOMETRY_TASKS_VISION_VERSION,
  issueFaceGeometry,
  type FaceGeometryAnalysis,
  type FaceGeometryView,
  type FaceLandmarkPoint,
  type FaceShapeId,
  type FaceTransformationMatrix,
} from '../src/lib/face-geometry.ts'

const KEY_INDICES = [10, 152, 234, 454, 21, 251, 172, 397, 148, 377, 33, 263, 1, 61, 291]

interface FaceOptions {
  image?: {width: number; height: number}
  centerX?: number
  topY?: number
  cheekW?: number
  lengthToWidth?: number
  foreheadToCheek?: number
  jawToCheek?: number
  chinToJaw?: number
  mouthToCheek?: number
  eyeSpanToCheek?: number
  noseSegmentRatio?: number
  yawShiftFraction?: number
  rollDegrees?: number
  lowVisibility?: number
}

function makeFace(options: FaceOptions = {}): FaceLandmarkPoint[] {
  const image = options.image ?? {width: 1000, height: 1000}
  const centerX = (options.centerX ?? 0.5) * image.width
  const cheekW = options.cheekW ?? 300
  const lengthToWidth = options.lengthToWidth ?? 1.36
  const length = cheekW * lengthToWidth
  const topY = options.topY ?? 180
  const chinY = topY + length
  const foreheadW = cheekW * (options.foreheadToCheek ?? 0.86)
  const jawW = cheekW * (options.jawToCheek ?? 0.80)
  const chinW = jawW * (options.chinToJaw ?? 0.50)
  const cheekY = topY + 0.45 * length
  const templeY = topY + 0.16 * length
  const jawY = topY + 0.75 * length
  const chinSideY = chinY - 0.04 * length
  const eyeY = topY + 0.42 * length
  const mouthY = topY + 0.78 * length
  const noseSegmentRatio = options.noseSegmentRatio ?? 1.15
  const noseY = (chinY + noseSegmentRatio * eyeY) / (1 + noseSegmentRatio)
  const eyeSpan = cheekW * (options.eyeSpanToCheek ?? 0.46)
  const mouthW = cheekW * (options.mouthToCheek ?? 0.36)
  const noseShift = cheekW * (options.yawShiftFraction ?? 0)
  const points: [number, number][] = Array.from({length: 478}, () => [centerX, cheekY])
  const set = (index: number, x: number, y: number) => {
    points[index] = [x, y]
  }
  const setSym = (left: number, right: number, halfWidth: number, y: number) => {
    set(left, centerX - halfWidth, y)
    set(right, centerX + halfWidth, y)
  }
  set(10, centerX, topY)
  set(152, centerX, chinY)
  set(234, centerX - cheekW / 2, cheekY)
  set(454, centerX + cheekW / 2, cheekY)
  set(21, centerX - foreheadW / 2, templeY)
  set(251, centerX + foreheadW / 2, templeY)
  set(172, centerX - jawW / 2, jawY)
  set(397, centerX + jawW / 2, jawY)
  set(148, centerX - chinW / 2, chinSideY)
  set(377, centerX + chinW / 2, chinSideY)
  set(33, centerX - eyeSpan / 2, eyeY)
  set(263, centerX + eyeSpan / 2, eyeY)
  set(1, centerX + noseShift, noseY)
  set(61, centerX - mouthW / 2, mouthY)
  set(291, centerX + mouthW / 2, mouthY)
  setSym(103, 332, foreheadW * 0.46, topY + 0.03 * length)
  setSym(67, 297, foreheadW * 0.44, topY + 0.06 * length)
  setSym(338, 109, foreheadW * 0.22, topY + 0.015 * length)
  setSym(284, 54, foreheadW * 0.42, topY + 0.11 * length)
  setSym(389, 356, cheekW * 0.46, topY + 0.24 * length)
  setSym(323, 93, cheekW * 0.47, cheekY + 0.04 * length)
  setSym(361, 132, jawW * 0.48, jawY - 0.10 * length)
  setSym(288, 58, jawW * 0.47, jawY - 0.04 * length)
  setSym(365, 136, Math.min(cheekW * 0.45, chinW * 0.48), chinY - 0.12 * length)
  setSym(379, 150, chinW * 0.40, chinY - 0.06 * length)
  setSym(378, 149, chinW * 0.30, chinY - 0.025 * length)
  setSym(400, 176, chinW * 0.20, chinY - 0.008 * length)
  const pivotY = (topY + chinY) / 2
  const roll = (options.rollDegrees ?? 0) * Math.PI / 180
  const cos = Math.cos(roll)
  const sin = Math.sin(roll)
  return points.map(([x, y], index) => {
    const dx = x - centerX
    const dy = y - pivotY
    const rotatedX = cos === 1 && sin === 0 ? x : centerX + dx * cos - dy * sin
    const rotatedY = cos === 1 && sin === 0 ? y : pivotY + dx * sin + dy * cos
    const point: FaceLandmarkPoint = {x: rotatedX / image.width, y: rotatedY / image.height, z: 0}
    if (options.lowVisibility !== undefined && KEY_INDICES.includes(index)) point.visibility = options.lowVisibility
    return point
  })
}

function analyze(overrides: Partial<FaceOptions> & {view?: FaceGeometryView; faces?: FaceLandmarkPoint[][]; facesOverride?: boolean; poseMatrices?: FaceTransformationMatrix[]} = {}): FaceGeometryAnalysis {
  const {view = 'front', faces, facesOverride, poseMatrices, ...options} = overrides
  const image = options.image ?? {width: 1000, height: 1000}
  const explicitFaces = facesOverride || faces !== undefined
  return analyzeFaceGeometry({view, faces: explicitFaces ? (faces ?? []) : [makeFace(options)], image, original: image, ...(poseMatrices ? {poseMatrices} : {})})
}

function makePoseMatrix(rowMajor:number[][]):FaceTransformationMatrix {
  const data:number[]=[]
  for(let col=0;col<4;col++)for(let row=0;row<4;row++)data.push(rowMajor[row][col])
  return {rows:4,columns:4,data}
}

function poseMatrix(options:{pitchDegrees?:number;yawDegrees?:number;rollDegrees?:number;scale?:number}={}):FaceTransformationMatrix {
  const pitch=(options.pitchDegrees??0)*Math.PI/180
  const yaw=(options.yawDegrees??0)*Math.PI/180
  const roll=(options.rollDegrees??0)*Math.PI/180
  const cp=Math.cos(pitch),sp=Math.sin(pitch),cy=Math.cos(yaw),sy=Math.sin(yaw),cr=Math.cos(roll),sr=Math.sin(roll)
  const scale=options.scale??1
  return makePoseMatrix([
    [cr*cy*scale,(cr*sy*sp-sr*cp)*scale,(cr*sy*cp+sr*sp)*scale,0],
    [sr*cy*scale,(sr*sy*sp+cr*cp)*scale,(sr*sy*cp-cr*sp)*scale,0],
    [-sy*scale,cy*sp*scale,cy*cp*scale,0],
    [0,0,0,1],
  ])
}

// MediaPipe 官方 face_landmarker_test 对公开 portrait.jpg 的预期变换矩阵（行主序），平移到 JS 的列主序 MatrixData。
const PORTRAIT_MATRIX=makePoseMatrix([
  [0.9995292,-0.01294756,0.038823195,-0.3691378],
  [0.0072318087,0.9937692,-0.1101321,22.75809],
  [-0.03715533,0.11070588,0.99315894,-65.765925],
  [0,0,0,1],
])

const shapeCases: {id: FaceShapeId; lengthToWidth: number; foreheadToCheek: number; jawToCheek: number; chinToJaw: number}[] = [
  {id: 'oval', lengthToWidth: 1.36, foreheadToCheek: 0.86, jawToCheek: 0.80, chinToJaw: 0.50},
  {id: 'round', lengthToWidth: 1.08, foreheadToCheek: 0.88, jawToCheek: 0.86, chinToJaw: 0.56},
  {id: 'square', lengthToWidth: 1.10, foreheadToCheek: 0.90, jawToCheek: 0.92, chinToJaw: 0.62},
  {id: 'oblong', lengthToWidth: 1.66, foreheadToCheek: 0.85, jawToCheek: 0.82, chinToJaw: 0.50},
  {id: 'heart', lengthToWidth: 1.28, foreheadToCheek: 0.95, jawToCheek: 0.72, chinToJaw: 0.42},
  {id: 'diamond', lengthToWidth: 1.38, foreheadToCheek: 0.75, jawToCheek: 0.74, chinToJaw: 0.44},
  {id: 'melonSeed', lengthToWidth: 1.48, foreheadToCheek: 0.85, jawToCheek: 0.70, chinToJaw: 0.38},
]

test('七种近似脸型按正面几何比例给出可解释建议，不输出身份分', () => {
  assert.equal(FACE_GEOMETRY_TASKS_VISION_VERSION, '1.4.0')
  assert.equal(FACE_GEOMETRY_MODEL_SIZE, 3758596)
  assert.match(FACE_GEOMETRY_MODEL_SHA256, /^[0-9a-f]{64}$/)
  assert.deepEqual([...faceShapeIds], ['oval', 'round', 'square', 'oblong', 'heart', 'diamond', 'melonSeed'])
  for (const item of shapeCases) {
    const result = analyze(item)
    assert.equal(result.status, 'OK', `${item.id} should be valid: ${result.message}`)
    assert.equal(result.view, 'front')
    assert.equal(result.faceCount, 1)
    assert.equal(result.ratios?.lengthToWidth.toFixed(2), item.lengthToWidth.toFixed(2))
    assert.equal(result.suggestion?.primary.id, item.id)
    assert.equal(result.suggestion?.primary.label, faceShapeLabels[item.id])
    assert.ok((result.suggestion?.primary.reasons.length ?? 0) >= 4)
    assert.match(result.suggestion?.primary.reasons[0] ?? '', new RegExp(faceShapeLabels[item.id]))
    assert.ok(result.suggestion!.primary.reasons.some(reason => reason.includes('长宽比')))
    assert.ok(result.suggestion!.value.startsWith(faceShapeLabels[item.id]))
    assert.match(result.suggestion!.value, /近似几何：长宽比 \d\.\d{2}/)
    assert.match(result.suggestion!.value, /下颌\/颧骨宽比 \d\.\d{2}/)
    assert.ok(result.suggestion!.value.length <= FACE_GEOMETRY_MAX_VALUE_LENGTH)
    assert.ok(result.suggestion!.value.length <= 200)
    assert.doesNotMatch(result.suggestion!.value, /身份分|相似度|置信度|身份识别/)
    assert.match(result.suggestion!.note, /不是身份识别/)
    assert.equal('identityScore' in result, false)
    assert.equal('identityMatch' in (result.suggestion ?? {}), false)
  }
})

test('近似备选项只在比例接近时出现，并保持稳定顺序', () => {
  const round = analyze(shapeCases.find(item => item.id === 'round')!)
  assert.equal(round.suggestion?.primary.id, 'round')
  assert.ok(round.suggestion?.alternatives.some(item => item.id === 'square'))
  const oval = analyze(shapeCases.find(item => item.id === 'oval')!)
  assert.equal(oval.suggestion?.primary.id, 'oval')
  assert.ok(oval.suggestion!.alternatives.length <= 2)
})

test('无脸与多人画面给出明确不适用提示', () => {
  const none = analyze({facesOverride: true, faces: []})
  assert.equal(none.status, 'NO_FACE')
  assert.match(none.message, /未检测到人脸/)
  const face = makeFace()
  const multi = analyze({faces: [face, makeFace({centerX: 0.2})]})
  assert.equal(multi.status, 'MULTIPLE_FACES')
  assert.equal(multi.faceCount, 2)
  assert.match(multi.message, /2 张人脸/)
  assert.match(multi.message, /不适用/)
})

test('低清图片、人脸过小和人脸截断都有明确提示', () => {
  const tinyImage = analyze({image: {width: 300, height: 300}, facesOverride: true, faces: []})
  assert.equal(tinyImage.status, 'LOW_RESOLUTION')
  assert.match(tinyImage.message, /低清/)
  assert.match(tinyImage.message, /320px/)
  const smallFace = analyze({cheekW: 90, topY: 300})
  assert.equal(smallFace.status, 'LOW_RESOLUTION')
  assert.match(smallFace.message, /低清|过小/)
  assert.match(smallFace.message, /140px/)
  const tooSmallRatio = analyze({image: {width: 4000, height: 4000}, centerX: 0.5, topY: 800, cheekW: 300})
  assert.equal(tooSmallRatio.status, 'LOW_RESOLUTION')
  assert.match(tooSmallRatio.message, /占画面高度/)
  const cropped = analyze({centerX: 0.92})
  assert.equal(cropped.status, 'CROPPED')
  assert.match(cropped.message, /不完整|超出画面/)
})

test('侧面视图、侧脸偏转、歪头与历史输入俯仰未核验提示', () => {
  const side = analyze({view: 'side', facesOverride: true, faces: []})
  assert.equal(side.status, 'SIDE_VIEW')
  assert.match(side.message, /侧面视图不参与正面脸型比例/)
  const yaw = analyze({yawShiftFraction: 0.12})
  assert.equal(yaw.status, 'SIDE_OR_POSE')
  assert.match(yaw.message, /侧脸|姿态不适用/)
  assert.match(yaw.message, /正对镜头/)
  const roll = analyze({rollDegrees: 20})
  assert.equal(roll.status, 'SIDE_OR_POSE')
  assert.match(roll.message, /倾斜/)
  const slightlyTilted = analyze({rollDegrees: 8})
  assert.equal(slightlyTilted.status, 'OK')
  assert.ok(slightlyTilted.warnings.some(warning => warning.includes('倾斜')))
  // 历史输入完全未传 poseMatrices：不做俯仰拒绝（2D 鼻眼比会误伤正脸），保留 2D 偏转/倾斜检查，并在 warnings 明示俯仰未核验。
  for (const ratio of [1.15, 2.4, 0.35]) {
    const historical = analyze({noseSegmentRatio: ratio})
    assert.equal(historical.status, 'OK')
    assert.equal(historical.pose, undefined)
    assert.equal('poseFallback' in historical, false)
    assert.ok(historical.warnings.some(warning => warning.includes('俯仰') && warning.includes('未核验')))
  }
  assert.equal('minPitchRatio' in FACE_GEOMETRY_LIMITS, false)
  assert.equal('maxPitchRatio' in FACE_GEOMETRY_LIMITS, false)
  assert.equal('pitchRatio' in (analyze({noseSegmentRatio: 2.4}).ratios ?? {}), false)
})

test('3D 人脸变换矩阵姿态：正例与角度边界通过，超限、空矩阵与坏矩阵按预期处理', () => {
  const portraitPose = extractFacePoseFromMatrix(PORTRAIT_MATRIX)
  assert.ok(portraitPose)
  assert.equal(portraitPose.source, 'matrix')
  assert.ok(Math.abs(portraitPose.pitchDegrees - 6.3604) < 0.05)
  assert.ok(Math.abs(portraitPose.yawDegrees - 2.1288) < 0.05)
  assert.ok(Math.abs(portraitPose.rollDegrees - 0.4145) < 0.05)
  const portrait = analyze({noseSegmentRatio: 2.13, poseMatrices: [PORTRAIT_MATRIX]})
  assert.equal(portrait.status, 'OK')
  assert.equal(portrait.pose?.source, 'matrix')
  assert.equal('poseFallback' in portrait, false)
  assert.equal(portrait.warnings.some(warning => warning.includes('未核验')), false)
  assert.ok(Math.abs((portrait.pose?.pitchDegrees ?? 0) - 6.3604) < 0.05)
  assert.equal('pitchRatio' in (portrait.ratios ?? {}), false)
  const scaledPose = extractFacePoseFromMatrix(poseMatrix({pitchDegrees: 5, yawDegrees: -4, rollDegrees: 3, scale: 2.5}))
  assert.ok(scaledPose)
  assert.ok(Math.abs(scaledPose.pitchDegrees - 5) < 0.05)
  assert.ok(Math.abs(scaledPose.yawDegrees + 4) < 0.05)
  assert.ok(Math.abs(scaledPose.rollDegrees - 3) < 0.05)
  // 恰好落在通用上限（俯仰/偏航 20°、翻滚 12°）应通过，浮点误差由 1e-6 容差吸收。
  for (const matrix of [
    poseMatrix({pitchDegrees: 20}),
    poseMatrix({pitchDegrees: -20}),
    poseMatrix({yawDegrees: 20}),
    poseMatrix({yawDegrees: -20}),
    poseMatrix({rollDegrees: 12}),
    poseMatrix({rollDegrees: -12}),
  ]) {
    const boundary = analyze({poseMatrices: [matrix]})
    assert.equal(boundary.status, 'OK')
    assert.equal(boundary.pose?.source, 'matrix')
    assert.equal(boundary.warnings.some(warning => warning.includes('未核验')), false)
  }
  const cases = [
    {label: 'pitch', matrix: poseMatrix({pitchDegrees: 20.5}), pattern: /3D 俯仰角/},
    {label: 'pitch', matrix: poseMatrix({pitchDegrees: -20.5}), pattern: /3D 俯仰角/},
    {label: 'pitch', matrix: poseMatrix({pitchDegrees: 25}), pattern: /3D 俯仰角/},
    {label: 'pitch', matrix: poseMatrix({pitchDegrees: -25}), pattern: /3D 俯仰角/},
    {label: 'yaw', matrix: poseMatrix({yawDegrees: 20.5}), pattern: /3D 偏航角/},
    {label: 'yaw', matrix: poseMatrix({yawDegrees: -25}), pattern: /3D 偏航角/},
    {label: 'roll', matrix: poseMatrix({rollDegrees: 12.5}), pattern: /3D 头部倾斜角/},
    {label: 'roll', matrix: poseMatrix({rollDegrees: 15}), pattern: /3D 头部倾斜角/},
  ]
  for (const item of cases) {
    const result = analyze({poseMatrices: [item.matrix]})
    assert.equal(result.status, 'SIDE_OR_POSE', item.label)
    assert.match(result.message, /姿态不适用/)
    assert.match(result.message, item.pattern)
  }
  const modest = analyze({poseMatrices: [poseMatrix({pitchDegrees: 15, yawDegrees: 15, rollDegrees: 10})]})
  assert.equal(modest.status, 'OK')
  assert.equal(modest.pose?.source, 'matrix')
  // 运行时显式传入 poseMatrices 但为空、缺失、非法或退化：必须返回 INVALID_LANDMARKS 并提示姿态无法核验，不给建议。
  for (const matrices of [
    [],
    [undefined as unknown as FaceTransformationMatrix],
    [{rows: 4, columns: 4, data: new Array(16).fill(0)}],
    [{rows: 4, columns: 4, data: [1, 0, 0, 0, 0, Number.NaN, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]}],
    [{rows: 4, columns: 4, data: new Array(15).fill(1)}],
    [{rows: 3, columns: 4, data: new Array(12).fill(1)}],
  ]) {
    const invalidMatrix = analyze({poseMatrices: matrices})
    assert.equal(invalidMatrix.status, 'INVALID_LANDMARKS')
    assert.match(invalidMatrix.message, /姿态无法核验/)
    assert.match(invalidMatrix.message, /矩阵|姿态/)
    assert.equal(invalidMatrix.ratios, undefined)
    assert.equal(invalidMatrix.suggestion, undefined)
    assert.equal(invalidMatrix.pose, undefined)
  }
  assert.equal(extractFacePoseFromMatrix(undefined), null)
  assert.equal(extractFacePoseFromMatrix({rows: 4, columns: 4, data: []}), null)
  assert.equal(extractFacePoseFromMatrix({rows: 4, columns: 4, data: new Array(16).fill(0)}), null)
  assert.equal(extractFacePoseFromMatrix({rows: 4, columns: 4, data: [1, 0, 0, 0, 0, Number.NaN, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]}), null)
})

test('遮挡或关键点置信度偏低、关键点异常时停止估算', () => {
  const mouthOccluded = analyze({mouthToCheek: 0.1})
  assert.equal(mouthOccluded.status, 'OCCLUDED')
  assert.match(mouthOccluded.message, /遮挡/)
  const eyeOccluded = analyze({eyeSpanToCheek: 0.18})
  assert.equal(eyeOccluded.status, 'OCCLUDED')
  assert.match(eyeOccluded.message, /遮挡/)
  const lowVisibility = analyze({lowVisibility: 0.1})
  assert.equal(lowVisibility.status, 'OCCLUDED')
  assert.match(lowVisibility.message, /置信度偏低/)
  const truncated = makeFace().slice(0, 200)
  const invalid = analyze({faces: [truncated]})
  assert.equal(invalid.status, 'INVALID_LANDMARKS')
  assert.match(invalid.message, /关键点不完整/)
  const broken = makeFace()
  broken[10] = {...broken[10], x: Number.NaN}
  const brokenResult = analyze({faces: [broken]})
  assert.equal(brokenResult.status, 'INVALID_LANDMARKS')
  const collapsed = makeFace()
  collapsed[454] = {...collapsed[234]}
  const collapsedResult = analyze({faces: [collapsed]})
  assert.equal(collapsedResult.status, 'INVALID_LANDMARKS')
  assert.match(collapsedResult.message, /塌缩|异常/)
})

test('有效视图横向对比只比较近似几何一致性，不证明身份', () => {
  const oval = makeFace(shapeCases.find(item => item.id === 'oval')!)
  const round = makeFace(shapeCases.find(item => item.id === 'round')!)
  const frontOval = analyzeFaceGeometry({view: 'front', faces: [oval], image: {width: 1000, height: 1000}})
  const expressionOval = analyzeFaceGeometry({view: 'expression', faces: [oval], image: {width: 1000, height: 1000}})
  const expressionRound = analyzeFaceGeometry({view: 'expression', faces: [round], image: {width: 1000, height: 1000}})
  const side = analyzeFaceGeometry({view: 'side', faces: [], image: {width: 1000, height: 1000}})

  const consistent = compareFaceGeometryViews({front: frontOval, expression: expressionOval, side})
  assert.equal(consistent.consistency, 'CONSISTENT')
  assert.deepEqual(consistent.validViews, ['front', 'expression'])
  assert.equal(consistent.invalidViews.length, 1)
  assert.equal(consistent.invalidViews[0].view, 'side')
  assert.match(consistent.message, /近似脸型一致/)
  assert.match(consistent.message, /鹅蛋脸/)
  assert.match(consistent.message, /不代表身份判断/)
  assert.equal(consistent.disclaimer, FACE_GEOMETRY_COMPARE_DISCLAIMER)
  assert.match(consistent.disclaimer, /不是身份识别/)
  assert.match(consistent.disclaimer, /不输出身份分/)
  assert.equal('similarity' in consistent, false)

  const mixed = compareFaceGeometryViews({front: frontOval, expression: expressionRound})
  assert.equal(mixed.consistency, 'MIXED')
  assert.match(mixed.message, /不完全一致/)
  assert.match(mixed.message, /正面：鹅蛋脸/)
  assert.match(mixed.message, /表情：圆脸/)

  const single = compareFaceGeometryViews({front: frontOval, side})
  assert.equal(single.consistency, 'INSUFFICIENT')
  assert.match(single.message, /不足以横向对比/)

  const empty = compareFaceGeometryViews({side})
  assert.equal(empty.consistency, 'INSUFFICIENT')
  assert.match(empty.message, /还没有有效视图/)
  assert.equal(faceGeometryViews.length, 5)
  assert.equal(faceGeometryViewLabels.fullBody, '全身')
  assert.match(FACE_GEOMETRY_DISCLAIMER, /不是身份识别/)
})

test('同一脸型但有效视图长宽比差异较大时标记比例有差异', () => {
  const oval = makeFace({lengthToWidth: 1.25, foreheadToCheek: 0.86, jawToCheek: 0.80, chinToJaw: 0.50})
  const longerOval = makeFace({lengthToWidth: 1.52, foreheadToCheek: 0.86, jawToCheek: 0.80, chinToJaw: 0.50})
  const a = analyzeFaceGeometry({view: 'front', faces: [oval], image: {width: 1000, height: 1000}})
  const b = analyzeFaceGeometry({view: 'expression', faces: [longerOval], image: {width: 1000, height: 1000}})
  assert.equal(a.status, 'OK')
  assert.equal(b.status, 'OK')
  assert.equal(a.suggestion?.primary.id, 'oval')
  assert.equal(b.suggestion?.primary.id, 'oval')
  const comparison = compareFaceGeometryViews({front: a, expression: b})
  assert.equal(comparison.consistency, 'MIXED')
  assert.match(comparison.message, /长宽比差异/)
})

test('只允许读取本项目素材引用和图片类型，拒绝外部地址与路径穿越', () => {
  assert.equal(isAllowedFaceAssetRef('/api/v1/files/abc_123-xyz'), true)
  assert.equal(isAllowedFaceAssetRef('/api/v1/files/a'.padEnd(160, 'a')), false)
  assert.equal(isAllowedFaceAssetRef('indexeddb:asset_01'), true)
  assert.equal(isAllowedFaceAssetRef('https://example.com/a.png'), false)
  assert.equal(isAllowedFaceAssetRef('http://127.0.0.1/api/v1/files/a'), false)
  assert.equal(isAllowedFaceAssetRef('//example.com/api/v1/files/a'), false)
  assert.equal(isAllowedFaceAssetRef('/api/v1/files/../secret'), false)
  assert.equal(isAllowedFaceAssetRef('/api/v1/files/a?x=1'), false)
  assert.equal(isAllowedFaceAssetRef('data:image/png;base64,AAAA'), false)
  assert.equal(isAllowedFaceAssetRef('blob:http://127.0.0.1/abc'), false)
  assert.equal(isAllowedFaceAssetRef(''), false)
  assert.equal(isAllowedFaceAssetRef(undefined), false)
  assert.equal(isFaceGeometryImageAsset({type: 'image/png'}), true)
  assert.equal(isFaceGeometryImageAsset({type: 'IMAGE/JPEG'}), true)
  assert.equal(isFaceGeometryImageAsset({type: 'video/mp4'}), false)
  assert.equal(isFaceGeometryImageAsset(undefined), false)
})

test('运行期错误视图构造保持不适用状态且不触发任何建议', () => {
  const issue = issueFaceGeometry('front', 'UNAVAILABLE', '本机模型未安装')
  assert.equal(issue.status, 'UNAVAILABLE')
  assert.equal(issue.faceCount, 0)
  assert.equal(issue.suggestion, undefined)
  assert.equal(issue.ratios, undefined)
  const compare = compareFaceGeometryViews({front: issue})
  assert.equal(compare.validViews.length, 0)
  assert.equal(compare.invalidViews[0].status, 'UNAVAILABLE')
  assert.ok(FACE_GEOMETRY_LIMITS.maxYawAsymmetry > 0)
})
