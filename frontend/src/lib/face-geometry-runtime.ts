import type {FaceLandmarkPoint,FaceTransformationMatrix} from './face-geometry.ts'
import {FACE_GEOMETRY_INSTALL_HINT, FACE_GEOMETRY_MODEL_SHA256, FACE_GEOMETRY_MODEL_SIZE, FACE_GEOMETRY_MODEL_URL, FACE_GEOMETRY_WASM_BASE} from './face-geometry.ts'

export class FaceGeometryEngineUnavailableError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'FaceGeometryEngineUnavailableError'
  }
}

export interface FaceGeometryDetection {
  faces: FaceLandmarkPoint[][]
  poseMatrices: FaceTransformationMatrix[]
}

export interface FaceGeometryEngine {
  detect(canvas: HTMLCanvasElement): FaceGeometryDetection
  close(): void
}

const WASM_PREFLIGHT_FILES = ['vision_wasm_internal.js', 'vision_wasm_internal.wasm'] as const

function unavailable(message: string): FaceGeometryEngineUnavailableError {
  return new FaceGeometryEngineUnavailableError(message)
}

function looksLikeHtml(bytes: Uint8Array): boolean {
  const head = new TextDecoder('utf-8', {fatal: false}).decode(bytes.subarray(0, 256)).trimStart()
  return /^<(?:!doctype|html|head|body|script)/i.test(head)
}

async function sha256Hex(bytes: Uint8Array): Promise<string | null> {
  const subtle = globalThis.crypto?.subtle
  if (!subtle) return null
  const copy = new Uint8Array(bytes)
  const digest = await subtle.digest('SHA-256', copy.buffer.slice(copy.byteOffset, copy.byteOffset + copy.byteLength) as ArrayBuffer)
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('')
}

async function loadLocalModelBytes(): Promise<Uint8Array> {
  let response: Response
  try {
    response = await fetch(FACE_GEOMETRY_MODEL_URL, {cache: 'no-store'})
  } catch {
    throw unavailable(`无法读取本机人脸几何模型文件。${FACE_GEOMETRY_INSTALL_HINT}`)
  }
  const contentType = response.headers.get('content-type') ?? ''
  if (!response.ok || /text\/html/i.test(contentType)) {
    throw unavailable(`本机人脸几何模型尚未安装（${FACE_GEOMETRY_MODEL_URL}）。${FACE_GEOMETRY_INSTALL_HINT}`)
  }
  let bytes: Uint8Array
  try {
    bytes = new Uint8Array(await response.arrayBuffer())
  } catch {
    throw unavailable(`本机人脸几何模型读取中断。${FACE_GEOMETRY_INSTALL_HINT}`)
  }
  if (!bytes.byteLength || looksLikeHtml(bytes)) {
    throw unavailable(`本机人脸几何模型文件缺失或内容无效。${FACE_GEOMETRY_INSTALL_HINT}`)
  }
  if (bytes.byteLength !== FACE_GEOMETRY_MODEL_SIZE) {
    throw unavailable(`本机人脸几何模型文件大小不符（应为 ${FACE_GEOMETRY_MODEL_SIZE} 字节）。请运行 node scripts/prepare-face-geometry.mjs --verify 校验，或重新安装本机模型。`)
  }
  let digest: string | null = null
  try {
    digest = await sha256Hex(bytes)
  } catch {
    throw unavailable('浏览器无法校验本机人脸几何模型摘要；请确认页面通过本地安全上下文打开，或换用支持 Web Crypto 的浏览器。')
  }
  if (digest && digest !== FACE_GEOMETRY_MODEL_SHA256) {
    throw unavailable('本机人脸几何模型校验失败（SHA-256 不匹配）。请重新运行 node scripts/prepare-face-geometry.mjs --verify 或重新安装本机模型；该问题与素材内容无关。')
  }
  for (const file of WASM_PREFLIGHT_FILES) {
    let probe: Response
    try {
      probe = await fetch(`${FACE_GEOMETRY_WASM_BASE}/${file}`, {method: 'HEAD', cache: 'no-store'})
    } catch {
      throw unavailable(`无法读取本机人脸几何 WASM 文件（${file}）。${FACE_GEOMETRY_INSTALL_HINT}`)
    }
    const probeType = probe.headers.get('content-type') ?? ''
    if (!probe.ok || /text\/html/i.test(probeType)) {
      throw unavailable(`本机人脸几何 WASM 文件尚未安装或不可用（${file}）。${FACE_GEOMETRY_INSTALL_HINT}`)
    }
  }
  return bytes
}

export async function createFaceGeometryEngine(): Promise<FaceGeometryEngine> {
  const modelBytes = await loadLocalModelBytes()
  const vision = await import('@mediapipe/tasks-vision').catch(() => {
    throw unavailable('无法加载本机 MediaPipe Tasks Vision 前端包（@mediapipe/tasks-vision@1.4.0）。请确认已安装前端依赖并重新构建，不需要也不会自动调用任何付费服务。')
  })
  const fileset = await vision.FilesetResolver.forVisionTasks(FACE_GEOMETRY_WASM_BASE).catch(() => {
    throw unavailable(`本机人脸几何 WASM 初始化失败。${FACE_GEOMETRY_INSTALL_HINT}`)
  })
  try {
    const landmarker = await vision.FaceLandmarker.createFromOptions(fileset, {
      baseOptions: {modelAssetBuffer: modelBytes, delegate: 'CPU'},
      runningMode: 'IMAGE',
      numFaces: 3,
      minFaceDetectionConfidence: 0.5,
      minFacePresenceConfidence: 0.5,
      minTrackingConfidence: 0.5,
      outputFaceBlendshapes: false,
      outputFacialTransformationMatrixes: true,
    })
    return {
      detect(canvas: HTMLCanvasElement): FaceGeometryDetection {
        const result = landmarker.detect(canvas)
        return {
          faces: result.faceLandmarks.map(face => face.map(point => ({x: point.x, y: point.y, z: point.z, visibility: point.visibility, presence: point.presence}))),
          poseMatrices: (result.facialTransformationMatrixes ?? []).map(matrix => ({rows: matrix.rows, columns: matrix.columns, data: Array.from(matrix.data)})),
        }
      },
      close(): void {
        try {
          landmarker.close()
        } catch {}
      },
    }
  } catch {
    throw unavailable(`本机人脸关键点模型初始化失败。请确认浏览器已启用 WebAssembly，且本机模型与 WASM 文件完整（可运行 node scripts/prepare-face-geometry.mjs --verify）。`)
  }
}

export interface DecodedFaceImage {
  width: number
  height: number
  drawToCanvas(maxSide: number): {canvas: HTMLCanvasElement; width: number; height: number}
  close(): void
}

function drawScaled(source: ImageBitmap | HTMLImageElement, width: number, height: number, maxSide: number) {
  const scale = Math.min(1, maxSide / Math.max(width, height))
  const targetWidth = Math.max(1, Math.round(width * scale))
  const targetHeight = Math.max(1, Math.round(height * scale))
  const canvas = document.createElement('canvas')
  canvas.width = targetWidth
  canvas.height = targetHeight
  const context = canvas.getContext('2d')
  if (!context) {
    canvas.width = 0
    canvas.height = 0
    throw new Error('canvas-unavailable')
  }
  context.drawImage(source, 0, 0, targetWidth, targetHeight)
  return {canvas, width: targetWidth, height: targetHeight}
}

export async function decodeFaceImage(blob: Blob): Promise<DecodedFaceImage> {
  if (typeof createImageBitmap === 'function') {
    try {
      const bitmap = await createImageBitmap(blob)
      const width = bitmap.width
      const height = bitmap.height
      if (!width || !height) {
        try {
          bitmap.close()
        } catch {}
        throw new Error('image-decode')
      }
      return {
        width,
        height,
        drawToCanvas: maxSide => drawScaled(bitmap, width, height, maxSide),
        close: () => {
          try {
            bitmap.close()
          } catch {}
        },
      }
    } catch (error) {
      if (error instanceof Error && error.message === 'image-decode') throw error
      if (typeof Image === 'undefined') throw error
    }
  }
  if (typeof Image === 'undefined' || typeof URL === 'undefined') throw new Error('image-decode')
  const objectUrl = URL.createObjectURL(blob)
  try {
    const image = new Image()
    image.decoding = 'async'
    await new Promise<void>((resolve, reject) => {
      image.onload = () => resolve()
      image.onerror = () => reject(new Error('image-decode'))
      image.src = objectUrl
    })
    const width = image.naturalWidth || image.width
    const height = image.naturalHeight || image.height
    if (!width || !height) throw new Error('image-decode')
    return {
      width,
      height,
      drawToCanvas: maxSide => drawScaled(image, width, height, maxSide),
      close: () => URL.revokeObjectURL(objectUrl),
    }
  } catch (error) {
    URL.revokeObjectURL(objectUrl)
    throw error
  }
}
