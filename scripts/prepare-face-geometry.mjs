#!/usr/bin/env node
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import {fileURLToPath} from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const FRONTEND = path.join(ROOT, 'frontend')
const PACKAGE_DIR = path.join(FRONTEND, 'node_modules', '@mediapipe', 'tasks-vision')
const TARGET_DIR = path.join(FRONTEND, '.cache', 'face-geometry')
const PACKAGE_NAME = '@mediapipe/tasks-vision'
const PACKAGE_VERSION = '1.4.0'
const MODEL_OFFICIAL_URL = 'https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task'
const MODEL = {
  file: 'model/face_landmarker.task',
  size: 3758596,
  sha256: '64184e229b263107bc2b804c6625db1341ff2bb731874b0bcc2fe6544e0bc9ff',
}
const WASM_FILES = [
  {name: 'vision_wasm_internal.js', size: 336883, sha256: '6923fb81cd329cc178bf6431810b075a5318ed82d4727ed0c14b99b4657159bb'},
  {name: 'vision_wasm_internal.wasm', size: 14754812, sha256: 'f576c8eb51efd419e700b13c5802cfb9df1d150e1ada442a73eb1194bb2683e3'},
  {name: 'vision_wasm_module_internal.js', size: 336913, sha256: '046d9379701c7dfe637daa64abfa9a7202b5600ce1ea59a8fed86a57bb7a35e7'},
  {name: 'vision_wasm_module_internal.wasm', size: 14754828, sha256: '14066d89e6339d0a5957754adb33f95e2e8b68a1276183d77dc7125e360cf48f'},
]
const MANIFEST_FILE = 'manifest.json'

function usage() {
  return [
    '用法：node scripts/prepare-face-geometry.mjs [选项]',
    '',
    '将固定版本 @mediapipe/tasks-vision@1.4.0 的 WASM 与已校验的 Face Landmarker 模型安装到',
    'frontend/.cache/face-geometry（该目录已被 .gitignore 忽略，不提交二进制），供前端本机托管。',
    '',
    '选项：',
    '  --model <路径>   使用本机已下载的 face_landmarker.task（推荐，不联网；就地校验 SHA-256 后安装）',
    '  --download       显式联网从 Google 公开地址下载模型，按固定 SHA-256 校验后安装',
    '  --verify         只校验已安装的模型、WASM 与 manifest，不下载也不改写文件',
    '  --help, -h       显示本说明',
    '',
    '无参数运行时：若本机安装已校验通过则报告状态，否则提示如何安装。',
    `模型官方地址：${MODEL_OFFICIAL_URL}`,
    `模型 SHA-256：${MODEL.sha256.toUpperCase()}`,
    '',
    '脚本不会安装 npm 依赖，也不会读取或写入任何密钥；模型和 WASM 只在本机提供，',
    '前端仅在用户点击分析时于浏览器本地读取本项目素材，不会上传图片。',
  ].join('\n')
}

function parseArgs(argv) {
  const options = {model: '', download: false, verify: false, help: false}
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === '--help' || arg === '-h') options.help = true
    else if (arg === '--download') options.download = true
    else if (arg === '--verify') options.verify = true
    else if (arg === '--model') {
      const value = argv[++i]
      if (!value || value.startsWith('--')) throw new Error('--model 后面需要提供本机模型文件路径')
      options.model = value
    } else if (arg.startsWith('--model=')) {
      const value = arg.slice('--model='.length)
      if (!value) throw new Error('--model 后面需要提供本机模型文件路径')
      options.model = value
    } else throw new Error(`未知参数：${arg}`)
  }
  if (options.model && options.download) throw new Error('--model 与 --download 不能同时使用')
  if (options.verify && (options.model || options.download)) throw new Error('--verify 只校验已安装文件，不能与 --model 或 --download 同时使用')
  return options
}

function sha256(buffer) {
  return crypto.createHash('sha256').update(buffer).digest('hex')
}

function readLockedPackage() {
  let pkg
  try {
    pkg = JSON.parse(fs.readFileSync(path.join(PACKAGE_DIR, 'package.json'), 'utf8'))
  } catch {
    throw new Error(`未找到 ${PACKAGE_NAME}，请先在 frontend 目录运行 npm install（package.json 已固定为 ${PACKAGE_VERSION}）。`)
  }
  if (pkg.version !== PACKAGE_VERSION) throw new Error(`${PACKAGE_NAME} 版本应为 ${PACKAGE_VERSION}，当前为 ${pkg.version}；请按 package-lock.json 重新安装固定版本。`)
  let lock
  try {
    lock = JSON.parse(fs.readFileSync(path.join(FRONTEND, 'package-lock.json'), 'utf8'))
  } catch {
    throw new Error('无法读取 frontend/package-lock.json，请确认依赖锁文件完整。')
  }
  const locked = lock.packages?.['node_modules/@mediapipe/tasks-vision']
  if (!locked || locked.version !== PACKAGE_VERSION) throw new Error(`frontend/package-lock.json 未锁定 ${PACKAGE_NAME}@${PACKAGE_VERSION}，请先安装固定版本。`)
  if (lock.packages?.['']?.dependencies?.[PACKAGE_NAME] !== PACKAGE_VERSION) throw new Error(`frontend/package.json 的 ${PACKAGE_NAME} 应固定为 ${PACKAGE_VERSION}。`)
  return pkg
}

function readVerifiedWasmSources() {
  const files = []
  for (const expected of WASM_FILES) {
    const source = path.join(PACKAGE_DIR, 'wasm', expected.name)
    let bytes
    try {
      bytes = fs.readFileSync(source)
    } catch {
      throw new Error(`缺少 ${PACKAGE_NAME} 的 WASM 文件 ${expected.name}，请重新安装依赖。`)
    }
    if (bytes.byteLength !== expected.size || sha256(bytes) !== expected.sha256) {
      throw new Error(`${PACKAGE_NAME}@${PACKAGE_VERSION} 的 WASM 文件 ${expected.name} 校验失败；请删除依赖缓存后按 package-lock.json 重新安装固定版本。`)
    }
    files.push({name: expected.name, bytes, size: expected.size, sha256: expected.sha256})
  }
  return files
}

function verifyModelBuffer(bytes, label) {
  const digest = sha256(bytes)
  if (bytes.byteLength !== MODEL.size || digest !== MODEL.sha256) {
    throw new Error(`${label}校验失败：应为 ${MODEL.size} 字节、SHA-256 ${MODEL.sha256.toUpperCase()}；实际为 ${bytes.byteLength} 字节、SHA-256 ${digest.toUpperCase()}。已停止安装，未写入任何文件。`)
  }
  return digest
}

function inspectInstalled() {
  const problems = []
  const modelPath = path.join(TARGET_DIR, MODEL.file)
  try {
    const bytes = fs.readFileSync(modelPath)
    if (bytes.byteLength !== MODEL.size || sha256(bytes) !== MODEL.sha256) problems.push('model/face_landmarker.task 大小或 SHA-256 不符')
  } catch {
    problems.push('缺少 model/face_landmarker.task')
  }
  for (const expected of WASM_FILES) {
    try {
      const bytes = fs.readFileSync(path.join(TARGET_DIR, 'wasm', expected.name))
      if (bytes.byteLength !== expected.size || sha256(bytes) !== expected.sha256) problems.push(`wasm/${expected.name} 大小或 SHA-256 不符`)
    } catch {
      problems.push(`缺少 wasm/${expected.name}`)
    }
  }
  try {
    const manifest = JSON.parse(fs.readFileSync(path.join(TARGET_DIR, MANIFEST_FILE), 'utf8'))
    if (manifest.package !== PACKAGE_NAME || manifest.packageVersion !== PACKAGE_VERSION || manifest.model?.sha256 !== MODEL.sha256) problems.push('manifest.json 内容与预期不符')
  } catch {
    problems.push('缺少或无法解析 manifest.json')
  }
  return problems
}

function printInstalledSummary() {
  console.log('本机人脸几何资源已安装并校验通过（不提交到 Git）：')
  console.log('- 目录：frontend/.cache/face-geometry（已被 .gitignore 的 .cache/ 忽略）')
  console.log(`- 模型：${MODEL.file} · ${MODEL.size} 字节 · SHA-256 ${MODEL.sha256.toUpperCase()}`)
  console.log(`- WASM：${WASM_FILES.length} 个文件 · ${PACKAGE_NAME}@${PACKAGE_VERSION}`)
  console.log('- 使用方式：前端通过 Vite 的 /face-geometry/ 路径在本机加载；仅在用户点击分析时读取本项目素材并在浏览器本地计算，不上传图片。')
}

function writeAtomic(destination, data) {
  fs.mkdirSync(path.dirname(destination), {recursive: true})
  const temp = `${destination}.tmp-${process.pid}`
  try {
    fs.writeFileSync(temp, data)
    fs.renameSync(temp, destination)
  } catch (error) {
    try {
      fs.rmSync(temp, {force: true})
    } catch {}
    throw error
  }
}

async function downloadModel() {
  let response
  try {
    response = await fetch(MODEL_OFFICIAL_URL, {redirect: 'follow', signal: AbortSignal.timeout(60000)})
  } catch (error) {
    throw new Error(`从官方地址下载模型失败：${error instanceof Error ? error.message : '网络错误'}。可改用 --model <本机已校验模型文件路径>，不联网安装。`)
  }
  if (!response.ok) throw new Error(`从官方地址下载模型失败（HTTP ${response.status}）。可改用 --model <本机已校验模型文件路径>，不联网安装。`)
  try {
    const finalUrl = new URL(response.url)
    if (finalUrl.protocol !== 'https:' || finalUrl.hostname !== 'storage.googleapis.com' || finalUrl.pathname !== new URL(MODEL_OFFICIAL_URL).pathname) {
      throw new Error('下载被重定向到非官方地址，已拒绝')
    }
  } catch (error) {
    throw new Error(error instanceof Error && error.message === '下载被重定向到非官方地址，已拒绝' ? error.message : '下载返回的地址无效，已拒绝')
  }
  const declared = Number(response.headers.get('content-length') ?? 0)
  const encoded = response.headers.get('content-encoding')
  if (declared && !encoded && declared !== MODEL.size) throw new Error(`官方模型声明长度 ${declared} 字节与预期 ${MODEL.size} 字节不符，已拒绝。`)
  const buffer = Buffer.from(await response.arrayBuffer())
  verifyModelBuffer(buffer, '官方下载模型')
  return buffer
}

async function install(options, wasmFiles) {
  let modelBytes
  let modelSource
  if (options.model) {
    try {
      modelBytes = fs.readFileSync(path.resolve(process.cwd(), options.model))
    } catch {
      throw new Error('无法读取 --model 指定的本机模型文件，请确认路径和读取权限后重试。')
    }
    verifyModelBuffer(modelBytes, '本机模型文件')
    modelSource = '本机文件'
  } else {
    modelBytes = await downloadModel()
    modelSource = '官方公开地址显式下载'
  }
  writeAtomic(path.join(TARGET_DIR, MODEL.file), modelBytes)
  for (const file of wasmFiles) writeAtomic(path.join(TARGET_DIR, 'wasm', file.name), file.bytes)
  const manifest = {
    schema: 1,
    package: PACKAGE_NAME,
    packageVersion: PACKAGE_VERSION,
    model: {file: MODEL.file, size: MODEL.size, sha256: MODEL.sha256, officialUrl: MODEL_OFFICIAL_URL},
    wasm: {base: 'wasm', files: Object.fromEntries(wasmFiles.map(file => [file.name, {size: file.size, sha256: file.sha256}]))},
  }
  writeAtomic(path.join(TARGET_DIR, MANIFEST_FILE), JSON.stringify(manifest, null, 2) + '\n')
  const problems = inspectInstalled()
  if (problems.length) throw new Error(`安装后校验失败：${problems.join('；')}`)
  console.log(`模型来源：${modelSource}。`)
  printInstalledSummary()
  console.log('说明：模型与 WASM 仅在本机托管，不自动运行任何付费模型，也不随仓库提交；模型未安装时页面会给出友好提示。')
}

async function main() {
  const options = parseArgs(process.argv.slice(2))
  if (options.help) {
    console.log(usage())
    return
  }
  readLockedPackage()
  const wasmFiles = readVerifiedWasmSources()
  if (options.verify) {
    const problems = inspectInstalled()
    if (problems.length) {
      console.error('校验未通过：')
      for (const problem of problems) console.error(`- ${problem}`)
      console.error('请使用 --model <本机已校验模型文件路径> 或 --download 重新安装。')
      process.exitCode = 1
      return
    }
    printInstalledSummary()
    return
  }
  if (!options.model && !options.download) {
    const problems = inspectInstalled()
    if (!problems.length) {
      printInstalledSummary()
      return
    }
    throw new Error('尚未安装已校验的本机人脸几何资源。请使用 --model <本机已校验模型文件路径>（推荐，不联网）或 --download（显式联网下载），详见 --help。')
  }
  await install(options, wasmFiles)
}

main().catch(error => {
  console.error(`失败：${error instanceof Error ? error.message : String(error)}`)
  process.exitCode = 1
})
