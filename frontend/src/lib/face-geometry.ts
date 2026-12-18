import type {Asset} from './domain.ts'

export const faceGeometryViews = ['front', 'side', 'fullBody', 'expression', 'costume'] as const
export type FaceGeometryView = typeof faceGeometryViews[number]
export const faceGeometryViewLabels: Record<FaceGeometryView, string> = {front: '正面', side: '侧面', fullBody: '全身', expression: '表情', costume: '服装'}

export const FACE_GEOMETRY_DISCLAIMER = '仅作近似几何比例参考，不是身份识别，不输出身份分；光线、镜头、表情、妆容、遮挡和造型都会影响结果，请结合原图人工核对。'
export const FACE_GEOMETRY_COMPARE_DISCLAIMER = '仅比较近似几何一致性，不是身份识别，也不输出身份分，不能证明为同一人物。'
export const FACE_GEOMETRY_MODEL_URL = '/face-geometry/model/face_landmarker.task'
export const FACE_GEOMETRY_WASM_BASE = '/face-geometry/wasm'
export const FACE_GEOMETRY_TASKS_VISION_VERSION = '1.4.0'
export const FACE_GEOMETRY_MODEL_SHA256 = '64184e229b263107bc2b804c6625db1341ff2bb731874b0bcc2fe6544e0bc9ff'
export const FACE_GEOMETRY_MODEL_SIZE = 3758596
export const FACE_GEOMETRY_MODEL_OFFICIAL_URL = 'https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task'
export const FACE_GEOMETRY_MAX_ANALYSIS_SIDE = 1600
export const FACE_GEOMETRY_MAX_VALUE_LENGTH = 200
export const FACE_GEOMETRY_INSTALL_HINT = '请由管理员在项目根目录运行 node scripts/prepare-face-geometry.mjs --model <已校验模型文件路径> 完成本机安装，再重新点击分析；也可用 --download 从官方地址下载并校验。模型与 WASM 只在本机托管，不会上传素材或调用付费服务。'

export type FaceGeometryStatus = 'OK' | 'NO_FACE' | 'MULTIPLE_FACES' | 'LOW_RESOLUTION' | 'CROPPED' | 'SIDE_VIEW' | 'SIDE_OR_POSE' | 'OCCLUDED' | 'INVALID_LANDMARKS' | 'INVALID_IMAGE' | 'UNAVAILABLE' | 'ERROR'
export const faceGeometryStatusLabels: Record<FaceGeometryStatus, string> = {
  OK: '有效',
  NO_FACE: '未检测到人脸',
  MULTIPLE_FACES: '多人画面',
  LOW_RESOLUTION: '低清或人脸过小',
  CROPPED: '人脸不完整',
  SIDE_VIEW: '侧面不适用',
  SIDE_OR_POSE: '侧脸或姿态不适用',
  OCCLUDED: '疑似遮挡',
  INVALID_LANDMARKS: '关键点异常',
  INVALID_IMAGE: '图片无效',
  UNAVAILABLE: '本机模型未就绪',
  ERROR: '读取失败',
}

export interface FaceLandmarkPoint {x: number; y: number; z?: number; visibility?: number; presence?: number}
export interface FaceGeometryImageSize {width: number; height: number}
export interface FaceTransformationMatrix {rows: number; columns: number; data: number[]}
export interface FacePose {
  pitchDegrees: number
  yawDegrees: number
  rollDegrees: number
  source: 'matrix'
}
export interface FaceGeometryInput {
  view: FaceGeometryView
  faces: FaceLandmarkPoint[][]
  image: FaceGeometryImageSize
  original?: FaceGeometryImageSize
  poseMatrices?: FaceTransformationMatrix[]
}

export interface FaceGeometryRatios {
  lengthToWidth: number
  foreheadToCheek: number
  jawToCheek: number
  chinToJaw: number
  mouthToCheek: number
  eyeSpanToCheek: number
  yawAsymmetry: number
  rollDegrees: number
  faceWidthPx: number
  faceHeightPx: number
  faceHeightRatio: number
}

export const faceShapeIds = ['oval', 'round', 'square', 'oblong', 'heart', 'diamond', 'melonSeed'] as const
export type FaceShapeId = typeof faceShapeIds[number]
export const faceShapeLabels: Record<FaceShapeId, string> = {oval: '鹅蛋脸', round: '圆脸', square: '方脸', oblong: '长脸', heart: '心形脸', diamond: '菱形脸', melonSeed: '瓜子脸'}

export interface FaceShapeCandidate {id: FaceShapeId; label: string; reasons: string[]}
export interface FaceShapeAlternative {id: FaceShapeId; label: string}
export interface FaceShapeSuggestion {primary: FaceShapeCandidate; alternatives: FaceShapeAlternative[]; value: string; note: string}

export interface FaceGeometryAnalysis {
  view: FaceGeometryView
  status: FaceGeometryStatus
  message: string
  faceCount: number
  image?: FaceGeometryImageSize
  ratios?: FaceGeometryRatios
  pose?: FacePose
  suggestion?: FaceShapeSuggestion
  warnings: string[]
}

export interface FaceGeometryComparison {
  validViews: FaceGeometryView[]
  invalidViews: {view: FaceGeometryView; status: FaceGeometryStatus; message: string}[]
  consistency: 'CONSISTENT' | 'MIXED' | 'INSUFFICIENT'
  label: string
  message: string
  disclaimer: string
  warnings: string[]
}

export const FACE_LANDMARK = {
  foreheadTop: 10,
  chin: 152,
  leftCheek: 234,
  rightCheek: 454,
  leftTemple: 21,
  rightTemple: 251,
  leftJaw: 172,
  rightJaw: 397,
  leftChin: 148,
  rightChin: 377,
  leftEyeOuter: 33,
  rightEyeOuter: 263,
  noseTip: 1,
  leftMouth: 61,
  rightMouth: 291,
} as const

export const FACE_OVAL_INDICES = [10, 338, 297, 332, 284, 251, 389, 356, 454, 323, 361, 288, 397, 365, 379, 378, 400, 377, 152, 148, 176, 149, 150, 136, 172, 58, 132, 93, 234, 127, 162, 21, 54, 103, 67, 109] as const
const FACE_KEY_INDICES = [...new Set([...FACE_OVAL_INDICES, FACE_LANDMARK.leftEyeOuter, FACE_LANDMARK.rightEyeOuter, FACE_LANDMARK.noseTip, FACE_LANDMARK.leftMouth, FACE_LANDMARK.rightMouth])]

export const FACE_GEOMETRY_LIMITS = {
  minImageSide: 320,
  minFaceHeightPx: 140,
  minFaceWidthPx: 100,
  minFaceHeightRatio: 0.12,
  maxYawAsymmetry: 0.18,
  maxRollDegrees: 12,
  maxPosePitchDegrees: 20,
  maxPoseYawDegrees: 20,
  maxPoseRollDegrees: 12,
  minMouthToCheek: 0.22,
  maxMouthToCheek: 0.68,
  minEyeSpanToCheek: 0.25,
  maxEyeSpanToCheek: 0.8,
  minLandmarkConfidence: 0.35,
  maxLowConfidenceRatio: 0.2,
  maxAnalysisSide: FACE_GEOMETRY_MAX_ANALYSIS_SIDE,
  alternativeGap: 0.25,
  alternativeMinScore: 0.45,
} as const

interface ShapeProfile {
  id: FaceShapeId
  lengthToWidth: [number, number]
  foreheadToCheek: [number, number]
  jawToCheek: [number, number]
  chinToJaw: [number, number]
  explanation: string
}

const SHAPE_PROFILES: ShapeProfile[] = [
  {id: 'oval', lengthToWidth: [1.36, 0.30], foreheadToCheek: [0.86, 0.14], jawToCheek: [0.80, 0.14], chinToJaw: [0.50, 0.20], explanation: '整体长宽与下颌收窄程度较均衡，轮廓过渡平缓，接近鹅蛋脸的近似比例。'},
  {id: 'round', lengthToWidth: [1.08, 0.26], foreheadToCheek: [0.88, 0.14], jawToCheek: [0.86, 0.14], chinToJaw: [0.56, 0.20], explanation: '长宽比偏短、下颌相对颧骨较宽，下巴过渡偏圆润，接近圆脸的近似比例。'},
  {id: 'square', lengthToWidth: [1.10, 0.26], foreheadToCheek: [0.90, 0.14], jawToCheek: [0.92, 0.14], chinToJaw: [0.62, 0.20], explanation: '长宽比接近，额宽与下颌宽都较突出，下颌转折偏方正，接近方脸的近似比例。'},
  {id: 'oblong', lengthToWidth: [1.66, 0.30], foreheadToCheek: [0.85, 0.14], jawToCheek: [0.82, 0.14], chinToJaw: [0.50, 0.20], explanation: '长宽比明显偏长，额宽与下颌宽相对稳定，接近长脸的近似比例。'},
  {id: 'heart', lengthToWidth: [1.28, 0.30], foreheadToCheek: [0.95, 0.14], jawToCheek: [0.72, 0.14], chinToJaw: [0.42, 0.20], explanation: '额宽相对颧骨更宽、下颌明显收窄、下巴偏尖，接近心形脸的近似比例。'},
  {id: 'diamond', lengthToWidth: [1.38, 0.30], foreheadToCheek: [0.75, 0.14], jawToCheek: [0.74, 0.14], chinToJaw: [0.44, 0.20], explanation: '颧骨相对额宽和下颌都更突出，额头与下颌偏窄，接近菱形脸的近似比例。'},
  {id: 'melonSeed', lengthToWidth: [1.48, 0.30], foreheadToCheek: [0.85, 0.14], jawToCheek: [0.70, 0.14], chinToJaw: [0.38, 0.20], explanation: '长宽比偏修长、下颌收窄且下巴偏尖，接近瓜子脸的近似比例。'},
]

const EPSILON = 1e-6

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}

function fmt2(value: number): string {
  return value.toFixed(2)
}

function pct(value: number): string {
  return `${Math.round(value * 100)}%`
}

function issue(view: FaceGeometryView, status: FaceGeometryStatus, message: string, faceCount = 0, image?: FaceGeometryImageSize): FaceGeometryAnalysis {
  return {view, status, message, faceCount, ...(image ? {image}: {}), warnings: []}
}

export function issueFaceGeometry(view: FaceGeometryView, status: FaceGeometryStatus, message: string, image?: FaceGeometryImageSize): FaceGeometryAnalysis {
  return issue(view, status, message, 0, image)
}

/** 从 MediaPipe Face Landmarker 的 4×4 人脸变换矩阵提取头部姿态；矩阵默认按列主序存储（MatrixData 约定）。 */
export function extractFacePoseFromMatrix(matrix: FaceTransformationMatrix | null | undefined): FacePose | null {
  if (!matrix || matrix.rows !== 4 || matrix.columns !== 4 || !Array.isArray(matrix.data) || matrix.data.length !== 16 || matrix.data.some(value => !isFiniteNumber(value))) return null
  const data = matrix.data
  const column = (index: number): [number, number, number] | null => {
    const x = data[index * 4], y = data[index * 4 + 1], z = data[index * 4 + 2]
    const length = Math.hypot(x, y, z)
    if (!isFiniteNumber(length) || length <= EPSILON) return null
    return [x / length, y / length, z / length]
  }
  const c0 = column(0)
  const c1 = column(1)
  const c2 = column(2)
  if (!c0 || !c1 || !c2) return null
  const r00 = c0[0], r10 = c0[1], r20 = c0[2]
  const r01 = c1[0], r11 = c1[1], r21 = c1[2]
  const r02 = c2[0], r12 = c2[1], r22 = c2[2]
  const cosPitch = Math.hypot(r21, r22)
  const pitch = Math.atan2(r21, r22)
  const yaw = Math.atan2(-r20, cosPitch)
  const roll = cosPitch > 1e-6 ? Math.atan2(r10, r00) : Math.atan2(-r01, r11)
  const toDegrees = 180 / Math.PI
  const pose: FacePose = {pitchDegrees: pitch * toDegrees, yawDegrees: yaw * toDegrees, rollDegrees: roll * toDegrees, source: 'matrix'}
  if (![pose.pitchDegrees, pose.yawDegrees, pose.rollDegrees].every(value => isFiniteNumber(value))) return null
  return pose
}

export function isFaceGeometryImageAsset(asset: Pick<Asset, 'type'> | null | undefined): boolean {
  return typeof asset?.type === 'string' && asset.type.toLowerCase().startsWith('image/')
}

export function isAllowedFaceAssetRef(ref: unknown): boolean {
  if (typeof ref !== 'string') return false
  return /^\/api\/v1\/files\/[A-Za-z0-9_-]{1,140}$/.test(ref) || /^indexeddb:[A-Za-z0-9_-]{1,140}$/.test(ref)
}

interface PixelPoint {x: number; y: number}

function px(face: FaceLandmarkPoint[], index: number, image: FaceGeometryImageSize): PixelPoint {
  const point = face[index]
  return {x: point.x * image.width, y: point.y * image.height}
}

function distance(a: PixelPoint, b: PixelPoint): number {
  return Math.hypot(a.x - b.x, a.y - b.y)
}

function validLandmarks(face: FaceLandmarkPoint[]): boolean {
  if (!Array.isArray(face) || face.length < 468) return false
  for (const index of FACE_KEY_INDICES) {
    const point = face[index]
    if (!point || !isFiniteNumber(point.x) || !isFiniteNumber(point.y)) return false
  }
  return true
}

function shapeScore(profile: ShapeProfile, ratios: Pick<FaceGeometryRatios, 'lengthToWidth' | 'foreheadToCheek' | 'jawToCheek' | 'chinToJaw'>): number {
  const entries: [number, [number, number], number][] = [
    [ratios.lengthToWidth, profile.lengthToWidth, 0.30],
    [ratios.foreheadToCheek, profile.foreheadToCheek, 0.22],
    [ratios.jawToCheek, profile.jawToCheek, 0.30],
    [ratios.chinToJaw, profile.chinToJaw, 0.18],
  ]
  let total = 0
  for (const [value, [ideal, tolerance], weight] of entries) {
    const closeness = Math.max(0, 1 - Math.abs(value - ideal) / tolerance)
    total += closeness * weight
  }
  return total
}

function describeLengthWidth(value: number): string {
  if (value < 1.15) return '偏短'
  if (value < 1.28) return '适中偏短'
  if (value <= 1.52) return '适中'
  return '偏长'
}

function describeForehead(value: number): string {
  if (value < 0.80) return '额头偏窄'
  if (value <= 0.90) return '额宽适中'
  return '额头较宽'
}

function describeJaw(value: number): string {
  if (value < 0.76) return '下颌收窄'
  if (value <= 0.85) return '下颌适中'
  return '下颌较宽'
}

function describeChin(value: number): string {
  if (value < 0.46) return '下巴偏尖'
  if (value <= 0.56) return '下巴适中'
  return '下巴偏宽或圆润'
}

function ratioReasons(ratios: FaceGeometryRatios): string[] {
  return [
    `长宽比（额顶到下巴/颧骨宽）约 ${fmt2(ratios.lengthToWidth)}，${describeLengthWidth(ratios.lengthToWidth)}`,
    `下颌宽/颧骨宽约 ${fmt2(ratios.jawToCheek)}，${describeJaw(ratios.jawToCheek)}`,
    `额宽/颧骨宽约 ${fmt2(ratios.foreheadToCheek)}，${describeForehead(ratios.foreheadToCheek)}`,
    `下巴宽/下颌宽约 ${fmt2(ratios.chinToJaw)}，${describeChin(ratios.chinToJaw)}`,
  ]
}

function buildSuggestion(ratios: FaceGeometryRatios): FaceShapeSuggestion {
  const scored = SHAPE_PROFILES.map(profile => ({profile, score: shapeScore(profile, ratios)}))
  scored.sort((a, b) => b.score - a.score)
  const top = scored[0] ?? {profile: SHAPE_PROFILES[0], score: 0}
  const primary: FaceShapeCandidate = {id: top.profile.id, label: faceShapeLabels[top.profile.id], reasons: [top.profile.explanation, ...ratioReasons(ratios)]}
  const alternatives: FaceShapeAlternative[] = scored.slice(1).filter(item => item.score >= FACE_GEOMETRY_LIMITS.alternativeMinScore && top.score - item.score <= FACE_GEOMETRY_LIMITS.alternativeGap).slice(0, 2).map(item => ({id: item.profile.id, label: faceShapeLabels[item.profile.id]}))
  const value = `${primary.label}（近似几何：长宽比 ${fmt2(ratios.lengthToWidth)}，下颌/颧骨宽比 ${fmt2(ratios.jawToCheek)}，额/颧骨宽比 ${fmt2(ratios.foreheadToCheek)}，下巴/下颌宽比 ${fmt2(ratios.chinToJaw)}）`.slice(0, FACE_GEOMETRY_MAX_VALUE_LENGTH)
  return {primary, alternatives, value, note: FACE_GEOMETRY_DISCLAIMER}
}

export function analyzeFaceGeometry(input: FaceGeometryInput): FaceGeometryAnalysis {
  const {view, faces, image} = input
  const sourceImage = input.original ?? image
  if (!faceGeometryViews.includes(view)) return issue(view, 'ERROR', '视图类型无效，无法分析。')
  if (!image || !isFiniteNumber(image.width) || !isFiniteNumber(image.height) || image.width <= 0 || image.height <= 0 || !sourceImage || !isFiniteNumber(sourceImage.width) || !isFiniteNumber(sourceImage.height) || sourceImage.width <= 0 || sourceImage.height <= 0) {
    return issue(view, 'INVALID_IMAGE', '图片尺寸无效，无法分析。')
  }
  if (view === 'side') return issue(view, 'SIDE_VIEW', '侧面视图不参与正面脸型比例分析，仅作侧面参考；请以正面视图为准。', Array.isArray(faces) ? faces.length : 0, image)
  if (Math.min(sourceImage.width, sourceImage.height) < FACE_GEOMETRY_LIMITS.minImageSide) {
    return issue(view, 'LOW_RESOLUTION', `低清：图片分辨率过低（${Math.round(sourceImage.width)}×${Math.round(sourceImage.height)}，短边至少 ${FACE_GEOMETRY_LIMITS.minImageSide}px），请换用更清晰的原图。`, 0, image)
  }
  if (!Array.isArray(faces) || !faces.length) return issue(view, 'NO_FACE', '未检测到人脸：请使用单人、清晰、无遮挡的正脸照片。', 0, image)
  if (faces.length > 1) return issue(view, 'MULTIPLE_FACES', `检测到 ${faces.length} 张人脸，不适用：请使用仅含一名人物的单人照片。`, faces.length, image)
  const face = faces[0]
  if (!validLandmarks(face)) return issue(view, 'INVALID_LANDMARKS', '人脸关键点不完整或异常，无法计算几何比例；请换一张清晰正脸照片。', 1, image)

  const ovalPoints = FACE_OVAL_INDICES.map(index => px(face, index, image))
  const minX = Math.min(...ovalPoints.map(point => point.x))
  const maxX = Math.max(...ovalPoints.map(point => point.x))
  const minY = Math.min(...ovalPoints.map(point => point.y))
  const maxY = Math.max(...ovalPoints.map(point => point.y))
  const faceWidthPx = maxX - minX
  const faceHeightPx = maxY - minY
  const faceHeightRatio = faceHeightPx / image.height
  if (faceHeightPx < FACE_GEOMETRY_LIMITS.minFaceHeightPx || faceWidthPx < FACE_GEOMETRY_LIMITS.minFaceWidthPx || faceHeightRatio < FACE_GEOMETRY_LIMITS.minFaceHeightRatio) {
    return issue(view, 'LOW_RESOLUTION', `低清或人脸过小：人脸高度约 ${Math.round(faceHeightPx)}px、占画面高度 ${pct(faceHeightRatio)}（至少 ${FACE_GEOMETRY_LIMITS.minFaceHeightPx}px 且占 ${pct(FACE_GEOMETRY_LIMITS.minFaceHeightRatio)}），请换用更近、更清晰的正脸照片。`, 1, image)
  }
  if (minX < -0.02 * image.width || minY < -0.02 * image.height || maxX > 1.02 * image.width || maxY > 1.02 * image.height) {
    return issue(view, 'CROPPED', '人脸不完整或超出画面：请使用包含完整额头和下巴的正脸照片。', 1, image)
  }

  const leftCheek = px(face, FACE_LANDMARK.leftCheek, image)
  const rightCheek = px(face, FACE_LANDMARK.rightCheek, image)
  const foreheadTop = px(face, FACE_LANDMARK.foreheadTop, image)
  const chin = px(face, FACE_LANDMARK.chin, image)
  const leftTemple = px(face, FACE_LANDMARK.leftTemple, image)
  const rightTemple = px(face, FACE_LANDMARK.rightTemple, image)
  const leftJaw = px(face, FACE_LANDMARK.leftJaw, image)
  const rightJaw = px(face, FACE_LANDMARK.rightJaw, image)
  const leftChin = px(face, FACE_LANDMARK.leftChin, image)
  const rightChin = px(face, FACE_LANDMARK.rightChin, image)
  const leftEye = px(face, FACE_LANDMARK.leftEyeOuter, image)
  const rightEye = px(face, FACE_LANDMARK.rightEyeOuter, image)
  const noseTip = px(face, FACE_LANDMARK.noseTip, image)
  const leftMouth = px(face, FACE_LANDMARK.leftMouth, image)
  const rightMouth = px(face, FACE_LANDMARK.rightMouth, image)

  const cheekWidth = distance(leftCheek, rightCheek)
  const faceLength = distance(foreheadTop, chin)
  const eyeSpan = distance(leftEye, rightEye)
  const mouthWidth = distance(leftMouth, rightMouth)
  if ([cheekWidth, faceLength, eyeSpan, mouthWidth].some(value => value <= EPSILON)) {
    return issue(view, 'INVALID_LANDMARKS', '人脸关键点塌缩或异常，无法计算几何比例；请换一张清晰正脸照片。', 1, image)
  }

  const yawAsymmetry = Math.abs(distance(noseTip, leftCheek) - distance(noseTip, rightCheek)) / Math.max(distance(noseTip, leftCheek), distance(noseTip, rightCheek), EPSILON)
  const rollDegrees = Math.abs(Math.atan2(rightEye.y - leftEye.y, rightEye.x - leftEye.x) * 180 / Math.PI)
  const poseMatricesProvided = input.poseMatrices !== undefined
  let pose: FacePose | null = null
  if (poseMatricesProvided) {
    const matrix = Array.isArray(input.poseMatrices) ? input.poseMatrices[0] : undefined
    pose = extractFacePoseFromMatrix(matrix)
    if (!pose) {
      return issue(view, 'INVALID_LANDMARKS', '姿态无法核验：已传入 3D 人脸姿态矩阵，但矩阵缺失、为空、格式无效或退化，无法判断头部俯仰；请换一张清晰正脸照片。', 1, image)
    }
  }
  if (yawAsymmetry > FACE_GEOMETRY_LIMITS.maxYawAsymmetry) {
    return issue(view, 'SIDE_OR_POSE', `侧脸或姿态不适用：鼻尖相对两侧脸颊的左右距离差约 ${pct(yawAsymmetry)}（上限 ${pct(FACE_GEOMETRY_LIMITS.maxYawAsymmetry)}），请使用正对镜头的正脸照片。`, 1, image)
  }
  if (rollDegrees > FACE_GEOMETRY_LIMITS.maxRollDegrees) {
    return issue(view, 'SIDE_OR_POSE', `姿态不适用：双眼连线倾斜约 ${rollDegrees.toFixed(1)}°（上限 ${FACE_GEOMETRY_LIMITS.maxRollDegrees}°），请使用端正的正脸照片。`, 1, image)
  }
  if (pose) {
    const angleTolerance = 1e-6
    if (Math.abs(pose.pitchDegrees) > FACE_GEOMETRY_LIMITS.maxPosePitchDegrees + angleTolerance) {
      return issue(view, 'SIDE_OR_POSE', `姿态不适用：3D 俯仰角约 ${pose.pitchDegrees.toFixed(1)}°（上限 ±${FACE_GEOMETRY_LIMITS.maxPosePitchDegrees}°），请使用平视正脸照片。`, 1, image)
    }
    if (Math.abs(pose.yawDegrees) > FACE_GEOMETRY_LIMITS.maxPoseYawDegrees + angleTolerance) {
      return issue(view, 'SIDE_OR_POSE', `侧脸或姿态不适用：3D 偏航角约 ${pose.yawDegrees.toFixed(1)}°（上限 ±${FACE_GEOMETRY_LIMITS.maxPoseYawDegrees}°），请使用正对镜头的正脸照片。`, 1, image)
    }
    if (Math.abs(pose.rollDegrees) > FACE_GEOMETRY_LIMITS.maxPoseRollDegrees + angleTolerance) {
      return issue(view, 'SIDE_OR_POSE', `姿态不适用：3D 头部倾斜角约 ${pose.rollDegrees.toFixed(1)}°（上限 ±${FACE_GEOMETRY_LIMITS.maxPoseRollDegrees}°），请使用端正的正脸照片。`, 1, image)
    }
  }

  const mouthToCheek = mouthWidth / cheekWidth
  const eyeSpanToCheek = eyeSpan / cheekWidth
  if (mouthToCheek < FACE_GEOMETRY_LIMITS.minMouthToCheek || mouthToCheek > FACE_GEOMETRY_LIMITS.maxMouthToCheek) {
    return issue(view, 'OCCLUDED', `疑似面部遮挡或关键点异常：嘴部宽/颧骨宽约 ${fmt2(mouthToCheek)}（允许 ${FACE_GEOMETRY_LIMITS.minMouthToCheek}–${FACE_GEOMETRY_LIMITS.maxMouthToCheek}），请使用无口罩、无手部或头发遮挡的正脸照片。`, 1, image)
  }
  if (eyeSpanToCheek < FACE_GEOMETRY_LIMITS.minEyeSpanToCheek || eyeSpanToCheek > FACE_GEOMETRY_LIMITS.maxEyeSpanToCheek) {
    return issue(view, 'OCCLUDED', `疑似面部遮挡或关键点异常：双眼外角宽/颧骨宽约 ${fmt2(eyeSpanToCheek)}（允许 ${FACE_GEOMETRY_LIMITS.minEyeSpanToCheek}–${FACE_GEOMETRY_LIMITS.maxEyeSpanToCheek}），请使用无遮挡的正脸照片。`, 1, image)
  }
  const confidenceValues = FACE_KEY_INDICES.map(index => {
    const point = face[index]
    if (isFiniteNumber(point.presence)) return point.presence
    if (isFiniteNumber(point.visibility)) return point.visibility
    return null
  }).filter((value): value is number => value !== null)
  if (confidenceValues.length && confidenceValues.some(value => value > 0)) {
    const lowConfidenceRatio = confidenceValues.filter(value => value < FACE_GEOMETRY_LIMITS.minLandmarkConfidence).length / confidenceValues.length
    if (lowConfidenceRatio > FACE_GEOMETRY_LIMITS.maxLowConfidenceRatio) {
      return issue(view, 'OCCLUDED', '疑似面部遮挡：部分面部关键点置信度偏低，请使用无口罩、无手部或头发遮挡的正脸照片。', 1, image)
    }
  }

  const ratios: FaceGeometryRatios = {
    lengthToWidth: faceLength / cheekWidth,
    foreheadToCheek: distance(leftTemple, rightTemple) / cheekWidth,
    jawToCheek: distance(leftJaw, rightJaw) / cheekWidth,
    chinToJaw: distance(leftChin, rightChin) / Math.max(distance(leftJaw, rightJaw), EPSILON),
    mouthToCheek,
    eyeSpanToCheek,
    yawAsymmetry,
    rollDegrees,
    faceWidthPx,
    faceHeightPx,
    faceHeightRatio,
  }
  if (Object.values(ratios).some(value => !Number.isFinite(value) || value < 0)) {
    return issue(view, 'INVALID_LANDMARKS', '人脸关键点计算异常，无法给出几何比例；请换一张清晰正脸照片。', 1, image)
  }
  const warnings: string[] = []
  if (yawAsymmetry > FACE_GEOMETRY_LIMITS.maxYawAsymmetry * 0.6) warnings.push('左右几何略不对称，可能受轻微偏头或自然不对称影响，请对照原图核对。')
  if (rollDegrees > FACE_GEOMETRY_LIMITS.maxRollDegrees * 0.6) warnings.push('头部略有倾斜，比例可能有轻微偏差，请对照原图核对。')
  if (pose && Math.abs(pose.pitchDegrees) > FACE_GEOMETRY_LIMITS.maxPosePitchDegrees * 0.65) warnings.push(`3D 俯仰角约 ${pose.pitchDegrees.toFixed(1)}°，接近上限，比例可能有轻微偏差，请对照原图核对。`)
  if (!pose) warnings.push('历史输入未提供 3D 人脸姿态矩阵：俯仰（pitch）未核验，仅保留 2D 左右偏转与倾斜检查；请以平视正脸照片为准。')
  return {
    view,
    status: 'OK',
    message: '几何比例计算完成。',
    faceCount: 1,
    image,
    ratios,
    ...(pose ? {pose} : {}),
    suggestion: buildSuggestion(ratios),
    warnings,
  }
}

export function compareFaceGeometryViews(results: Partial<Record<FaceGeometryView, FaceGeometryAnalysis>>): FaceGeometryComparison {
  const valid: FaceGeometryAnalysis[] = []
  const invalidViews: FaceGeometryComparison['invalidViews'] = []
  for (const view of faceGeometryViews) {
    const result = results[view]
    if (!result) continue
    if (result.status === 'OK' && result.suggestion && result.ratios) valid.push(result)
    else invalidViews.push({view, status: result.status, message: result.message})
  }
  const validViews = valid.map(result => result.view)
  if (!valid.length) {
    return {validViews, invalidViews, consistency: 'INSUFFICIENT', label: '暂无有效视图', message: '还没有有效视图；请先分析至少一个通过质量检查的正脸视图。', disclaimer: FACE_GEOMETRY_COMPARE_DISCLAIMER, warnings: []}
  }
  if (valid.length === 1) {
    const only = valid[0]
    return {validViews, invalidViews, consistency: 'INSUFFICIENT', label: '有效视图不足', message: `仅${faceGeometryViewLabels[only.view]}视图有效（${only.suggestion!.primary.label}），不足以横向对比；建议再分析一个清晰正脸视图。`, disclaimer: FACE_GEOMETRY_COMPARE_DISCLAIMER, warnings: []}
  }
  const warnings: string[] = []
  const details = valid.map(result => `${faceGeometryViewLabels[result.view]}：${result.suggestion!.primary.label}`).join('；')
  const shapeIds = new Set(valid.map(result => result.suggestion!.primary.id))
  const values = valid.map(result => result.ratios!.lengthToWidth)
  const mean = values.reduce((total, value) => total + value, 0) / values.length
  const spread = mean > 0 ? (Math.max(...values) - Math.min(...values)) / mean : 0
  if (shapeIds.size === 1) {
    const label = faceShapeLabels[[...shapeIds][0]]
    if (spread > 0.18) {
      warnings.push(`有效视图的长宽比差异约 ${pct(spread)}，可能受角度、表情或镜头影响。`)
      return {validViews, invalidViews, consistency: 'MIXED', label: '比例有差异', message: `有效视图的近似脸型都接近${label}，但长宽比差异约 ${pct(spread)}；请结合原图人工核对。`, disclaimer: FACE_GEOMETRY_COMPARE_DISCLAIMER, warnings}
    }
    return {validViews, invalidViews, consistency: 'CONSISTENT', label: '近似一致', message: `有效视图的近似脸型一致：${label}（${valid.length} 个视图：${details}）。仍仅代表近似几何一致性，不代表身份判断。`, disclaimer: FACE_GEOMETRY_COMPARE_DISCLAIMER, warnings}
  }
  return {validViews, invalidViews, consistency: 'MIXED', label: '不完全一致', message: `有效视图的近似脸型不完全一致（${details}），可能受角度、表情、光线或造型影响，请结合原图人工核对。`, disclaimer: FACE_GEOMETRY_COMPARE_DISCLAIMER, warnings}
}
