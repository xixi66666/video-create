# 人物视觉素材智能化：本机脸型几何参考

更新：2026-12-18。适用于 `dev` 分支的 0.2 本机工作台，属于第四阶段人物视觉素材智能化的模块 D 交付。

**范围声明。** 本模块交付独立组件 `FaceGeometryPanel.vue`、纯几何算法、浏览器本机推理封装、固定版本依赖与校验安装脚本及文档；**没有修改** B 负责的人物档案对话框，没有进行前端构建、真实浏览器集成或 Playwright 验收。已在本机隔离环境运行纯算法单测、安装校验脚本和 Vite 中间件的 Node 冒烟检查；真实图片在浏览器中的推理效果、Vue 类型检查与构建由总控统一验证。本模块不调用付费模型、不上传任何图片或私有素材、不连接真实数据库、不提交模型或 WASM 二进制、不运行真实发布。

## 1. 组件接口与 B 的接入约定

文件：`frontend/src/components/FaceGeometryPanel.vue`。

| 项目 | 约定 |
| --- | --- |
| `props.assets` | `Partial<Record<'front' \| 'side' \| 'fullBody' \| 'expression' \| 'costume', Asset>>`，`Asset` 来自 `frontend/src/lib/domain.ts`。未绑定的视图可省略或传 `undefined`。 |
| 事件 `suggest` | `suggest(value: string)`，**只在用户主动点击「采用此建议」时触发一次**；分析完成、切换视图、卸载组件都不会自动触发。 |
| `value` 内容 | 形如 `鹅蛋脸（近似几何：长宽比 1.36，下颌/颧骨宽比 0.80，额/颧骨宽比 0.86，下巴/下颌宽比 0.50）`，最长不超过 200 个字符，与人物档案 `MAX_CHARACTER_FACE_SHAPE` 一致。 |
| 保存责任 | 组件只 `emit('suggest', value)`，不直接修改档案、不提交 `SAVE_CHARACTER_PROFILE`。B 把值写入编辑中的 `form.faceShape` 后，仍需用户点击「保存人物档案」才会持久化。 |
| 兼容性 | 组件内部所有按钮都是 `type="button"`，可放在 B 的 `<form>` 内；沿用全局 `.btn` 样式和人物档案区域视觉风格，窄屏单列排版，不横向溢出。 |

B 可按下例接入（B 需自行从当前表单/候选视图整理出五个视图的 `Asset`；D 未改动 `CharacterProfileDialog.vue`）：

```vue
<FaceGeometryPanel :assets="geometryAssets" @suggest="value => form.faceShape = value" />
```

`geometryAssets` 的键固定为 `front`、`side`、`fullBody`、`expression`、`costume`，值必须是当前项目可读取的图片素材 `Asset`（`type` 以 `image/` 开头，`fileRef` 为 `/api/v1/files/…` 或旧版 `indexeddb:…`）。组件不会自行从工作区猜测素材归属，也不会读取未传入的素材。

## 2. 本机模型、WASM 与校验安装

- 固定官方 npm 依赖：`@mediapipe/tasks-vision` 精确版本 `1.4.0`（`frontend/package.json` 无 `^`；`frontend/package-lock.json` 仅做最小增量，新增根依赖与 `node_modules/@mediapipe/tasks-vision` 一条记录，未重写其他锁条目）。
- 固定模型：MediaPipe Face Landmarker float16 v1，官方地址 <https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task>，长度 `3758596` 字节，SHA-256 `64184E229B263107BC2B804C6625DB1341FF2BB731874B0BCC2FE6544E0BC9FF`。
- 本机托管目录：`frontend/.cache/face-geometry/`（`model/face_landmarker.task`、`wasm/` 四个文件、`manifest.json`）。仓库根 `.gitignore` 的 `.cache/` 规则已忽略该目录，**不提交任何二进制**；部署或本地实测时由安装脚本写入。
- WASM 来自固定 npm 包，脚本按已知长度与 SHA-256 校验：

| 文件 | 字节数 | SHA-256 |
| --- | --- | --- |
| `vision_wasm_internal.js` | 336883 | `6923fb81cd329cc178bf6431810b075a5318ed82d4727ed0c14b99b4657159bb` |
| `vision_wasm_internal.wasm` | 14754812 | `f576c8eb51efd419e700b13c5802cfb9df1d150e1ada442a73eb1194bb2683e3` |
| `vision_wasm_module_internal.js` | 336913 | `046d9379701c7dfe637daa64abfa9a7202b5600ce1ea59a8fed86a57bb7a35e7` |
| `vision_wasm_module_internal.wasm` | 14754828 | `14066d89e6339d0a5957754adb33f95e2e8b68a1276183d77dc7125e360cf48f` |

脚本：`scripts/prepare-face-geometry.mjs`（不自动安装 npm、不读取密钥、不运行模型，只在 `--download` 时显式联网）：

```powershell
# 推荐：使用本机已下载并核验过的模型文件，不联网（总控已准备 $env:TEMP/video-face-landmarker-f16-v1-verified.task）
node scripts/prepare-face-geometry.mjs --model "$env:TEMP/video-face-landmarker-f16-v1-verified.task"

# 仅校验已安装的模型、WASM 与 manifest
node scripts/prepare-face-geometry.mjs --verify

# 无参数：已安装且校验通过则报告状态，否则给出安装说明
node scripts/prepare-face-geometry.mjs

# 可选：显式联网从上述 Google 公开地址下载，脚本会校验最终地址、长度和 SHA-256
node scripts/prepare-face-geometry.mjs --download
```

脚本行为：

- 校验 `frontend/node_modules/@mediapipe/tasks-vision/package.json` 版本为 `1.4.0`，并核对 `frontend/package-lock.json` 锁定同一版本；不匹配时拒绝安装。
- `--model` 读取本地指定文件并校验长度与 SHA-256，不符时不写入任何文件、保留原有已校验安装。
- `--download` 只允许官方 HTTPS 地址，重定向后仍须为 `storage.googleapis.com` 同一路径，声明长度不符或校验失败即拒绝。
- 原子写入目标文件，写入 `manifest.json` 后再次全量校验并输出摘要；错误信息不回显模型来源路径或任何凭据。
- 本机实测时读取工作区外的 `$env:TEMP` 模型成功；若其他主机策略不允许脚本读取工作区外文件，可由总控先将已校验模型复制到允许目录再执行 `--model`。

Vite 配置（`frontend/vite.config.ts`）增加仅服务固定文件白名单的中间件：开发和 `vite preview` 下 `/face-geometry/*` 从 `frontend/.cache/face-geometry` 读取，带 `application/wasm`、`text/javascript` 等正确类型与 `X-Content-Type-Options: nosniff`，缺失时返回 404 纯文本（不会回退成 `index.html`）；`vite build` 在运行时资源存在时把白名单文件复制到 `dist/face-geometry/`，不存在时构建照常成功、运行时显示友好提示。只允许 `GET`/`HEAD`，未列入白名单的路径一律 404。

## 3. 组件行为与资源生命周期

- **只在点击后读取**：组件初始渲染和素材变化时不读取任何 `fileRef`、不显示缩略图、不请求模型。每次点击某个视图的「分析」按钮后才读取该视图素材；侧面视图直接说明不参与正面比例，不读取文件也不加载模型。
- **只读本项目素材**：允许的 `fileRef` 仅为 `/api/v1/files/[A-Za-z0-9_-]{1,140}`（同源读取）和旧版 `indexeddb:<id>`（通过工作区 store 的 `assetUrl` 解析后读取，并在结束时回收 blob URL）。`http(s)://`、协议相对地址、`data:`、`blob:`、`javascript:`、带查询/路径穿越的引用一律拒绝。`Asset.type` 须以 `image/` 开头。
- **本地分析、不上传**：图片经 `fetch` 读取为 `Blob`，用 `createImageBitmap`（失败时回退 `HTMLImageElement`）在本地 `canvas` 绘制，最长边缩到 1600px 以内后交给 MediaPipe；全程不发送图片内容，不请求任何 CDN 或付费服务。
- **本机模型校验**：首次点击分析时动态 `import('@mediapipe/tasks-vision')`，读取 `/face-geometry/model/face_landmarker.task`，检查响应类型/HTML 回退、字节长度与 SHA-256（安全上下文可用 Web Crypto 时），再 `HEAD` 探测两个核心 WASM 文件；之后通过 `FilesetResolver.forVisionTasks('/face-geometry/wasm')` 与 `FaceLandmarker.createFromOptions`（`runningMode: 'IMAGE'`、`numFaces: 3`、`delegate: 'CPU'`、`outputFacialTransformationMatrixes: true`）创建实例。模型缺失、校验失败或 WASM 未安装时返回中文安装提示，不抛出未捕获异常。
- **复用与释放**：同一面板生命周期内复用已创建的关键点实例，避免重复加载；切换素材或卸载时递增运行令牌并中止在途请求，失效结果不再写回。每次分析结束（成功、失败或提前返回）都会 `ImageBitmap.close()`、回收旧版 blob URL、把 canvas 宽高置 0；组件卸载时 `beforeUnmount` 关闭 `FaceLandmarker`（`close()`）并清空引用；异步初始化若在卸载后才完成，会立即关闭新实例。卸载后再次挂载会重新按需加载。
- **界面**：中文界面，展示引擎状态、各视图状态徽标、分析阶段、不可用原因、建议与比例表、逐条依据、近似备选、对比区；窄屏下卡片和对比项自动单列，长文本 `overflow-wrap:anywhere`，按钮可换行。

## 4. 几何算法与可解释建议

纯算法位于 `frontend/src/lib/face-geometry.ts`，不依赖 DOM、MediaPipe 或网络，可直接被 Node 单测导入；浏览器封装位于 `frontend/src/lib/face-geometry-runtime.ts`。

### 4.1 关键点与比例

使用 Face Landmarker 输出的 478 点归一化坐标，换算为像素坐标（乘图像宽高）后计算旋转不变的欧氏距离：

- 长宽比 = `dist(10, 152)`（额顶到下巴）/ `dist(234, 454)`（颧骨宽）
- 额宽/颧骨宽 = `dist(21, 251)`（额颞宽）/ 颧骨宽
- 下颌宽/颧骨宽 = `dist(172, 397)` / 颧骨宽
- 下巴宽/下颌宽 = `dist(148, 377)` / `dist(172, 397)`
- 嘴宽/颧骨宽 = `dist(61, 291)` / 颧骨宽；双眼外角宽/颧骨宽 = `dist(33, 263)` / 颧骨宽
- 姿态：优先使用 Face Landmarker 输出的 4×4 人脸变换矩阵（`facialTransformationMatrixes`）估计 3D 俯仰/偏航/翻滚角。MediaPipe `MatrixData` 的 16 个 `data` 按**列主序**存储（元素 `(row,col)` 位于 `col*4+row`）；提取时先归一化前三列，再按 `R = Rz(roll)·Ry(yaw)·Rx(pitch)` 分解：`pitch = atan2(R[2,1], R[2,2])`、`yaw = atan2(-R[2,0], hypot(R[2,1], R[2,2]))`、`roll` 在非万向锁时为 `atan2(R[1,0], R[0,0])`。二维关键点仍保留鼻尖（1）到两侧脸颊（234、454）距离差比与双眼外角（33、263）连线倾角，用于无矩阵时的侧脸/歪头回退与 3D 姿态交叉核对。
- **俯仰只由 3D 姿态矩阵核验，无矩阵时不使用旧 2D 比例阈值**：MediaPipe 官方规范正脸网格（`canonical_face_model.obj`）的 2D 投影中 `dist(鼻尖,下巴)/dist(眼线中点,鼻尖)` 本身约为 2.18，公开 `portrait.jpg` 实测约 2.13、另一张高清正脸约 2.07；该比值主要反映 3D 面部深度与个体解剖，实测已多次误伤正脸，因此**旧 2D 俯仰比例阈值已彻底移除，不得恢复**。俯仰核验规则：
  - 传入有效 3D 姿态矩阵（`poseMatrices[0]`）时，按上表的 3D 角度阈值检查；成功结果带 `pose.source = 'matrix'`，并在比例表显示 3D 姿态。
  - 调用方显式传入 `poseMatrices` 但数组为空、首项缺失、矩阵尺寸不是 4×4、元素非有限数、旋转列长度为零或退化时，**不静默跳过、不回退 2D 比例**：返回 `INVALID_LANDMARKS`，提示「姿态无法核验：已传入 3D 人脸姿态矩阵，但矩阵缺失、为空、格式无效或退化，无法判断头部俯仰」，不给出比例与脸型建议。
  - 历史输入完全未传 `poseMatrices`（属性为 `undefined`）时，不做 3D 俯仰核验，仅保留 2D 左右偏转差与双眼连线倾斜检查；成功结果不带 `pose`，`warnings` 明确写入「历史输入未提供 3D 人脸姿态矩阵：俯仰（pitch）未核验，仅保留 2D 左右偏转与倾斜检查」，界面比例表显示「俯仰核验：未核验（历史输入未提供 3D 姿态矩阵）」。运行时始终传入 `poseMatrices`（含空数组），因此真实浏览器路径不会落入该历史分支。

### 4.2 有效性与不适用提示

按以下顺序判定，全部给出明确中文状态与原因：

| 状态 | 规则（阈值见 `FACE_GEOMETRY_LIMITS`） |
| --- | --- |
| `SIDE_VIEW` | 视图键为 `side`：侧面视图不参与正面脸型比例，仅作侧面参考。 |
| `LOW_RESOLUTION` | 原图短边 `< 320px`；或人脸框高度 `< 140px`、宽度 `< 100px`、占画面高度 `< 12%`。提示包含「低清」或「人脸过小」。 |
| `NO_FACE` | 未检测到人脸。 |
| `MULTIPLE_FACES` | 检测到超过 1 张人脸（`numFaces: 3`），提示人数且不适用。 |
| `INVALID_LANDMARKS` | 关键点少于 468 个、必要点非有限数、关键距离塌缩或比例计算异常；或调用方显式传入 `poseMatrices` 但为空、缺失、格式非法或退化（提示「姿态无法核验」，不给建议）。 |
| `CROPPED` | 人脸外轮廓超出画面约 2% 以上，提示人脸不完整。 |
| `SIDE_OR_POSE` | 2D：左右偏转差 `> 18%`、双眼连线倾斜 `> 12°`；有效 3D 姿态矩阵：`|pitch| > 20°`、`|yaw| > 20°`、`|roll| > 12°`（含 1e-6 浮点容差）。分别提示侧脸、偏航、倾斜或俯仰不适用。不使用旧 2D 俯仰比例阈值。 |
| `OCCLUDED` | 嘴宽/颧骨宽超出 `0.22–0.68`、眼外角宽/颧骨宽超出 `0.25–0.80`；或关键点带有置信度且低于 `0.35` 的比例超过 `20%`。提示疑似遮挡或关键点异常。 |

注意：遮挡判断是**启发式**而非分割模型；口罩、手部、头发、极端表情或模型未输出的置信度可能漏检或误判，界面始终提示结合原图人工核对。`warnings` 会在轻微不对称（偏转差超过阈值 60%）、轻微倾斜（超过 6°）、3D 俯仰接近上限（超过阈值的 65%）或历史输入缺少 3D 姿态矩阵（俯仰未核验）时提醒。`side` 以外的 `fullBody`、`expression`、`costume` 视图只有在通过上述全部检查后才会产生比例与建议；全身照通常因「人脸过小」被拒绝。

### 4.3 脸型建议

七个近似脸型画像（长宽比、额/颧骨、下颌/颧骨、下巴/下颌的理想值与容差）见 `SHAPE_PROFILES`：

| 脸型 | 长宽比 | 额/颧骨 | 下颌/颧骨 | 下巴/下颌 |
| --- | --- | --- | --- | --- |
| 鹅蛋脸 | 1.36 ± 0.30 | 0.86 ± 0.14 | 0.80 ± 0.14 | 0.50 ± 0.20 |
| 圆脸 | 1.08 ± 0.26 | 0.88 ± 0.14 | 0.86 ± 0.14 | 0.56 ± 0.20 |
| 方脸 | 1.10 ± 0.26 | 0.90 ± 0.14 | 0.92 ± 0.14 | 0.62 ± 0.20 |
| 长脸 | 1.66 ± 0.30 | 0.85 ± 0.14 | 0.82 ± 0.14 | 0.50 ± 0.20 |
| 心形脸 | 1.28 ± 0.30 | 0.95 ± 0.14 | 0.72 ± 0.14 | 0.42 ± 0.20 |
| 菱形脸 | 1.38 ± 0.30 | 0.75 ± 0.14 | 0.74 ± 0.14 | 0.44 ± 0.20 |
| 瓜子脸 | 1.48 ± 0.30 | 0.85 ± 0.14 | 0.70 ± 0.14 | 0.38 ± 0.20 |

- 每个画像按四项比例与理想值的偏差加权打分（权重 0.30/0.22/0.30/0.18），最高者为建议；与最高分差不超过 0.25 且自身不低于 0.45 的下一名最多两项列为「近似备选」。**分数只在内部用于排序，不在界面、写入值或数据中输出**。
- 可解释依据固定为：一句脸型解释 + 四条实测比例（长宽比、下颌/颧骨、额/颧骨、下巴/下颌）及其方向描述（如「偏短」「下颌收窄」「下巴偏尖」）。
- 写入值包含脸型名称与四项两位小数比例，并截断在 200 字符以内；不包含任何身份分、身份识别、相似度或置信度字段。`note`、界面提示与对比区均明确声明：仅近似几何比例参考，不是身份识别，不输出身份分。
- 这套阈值和画像没有在标注数据集上校准，只是可解释的粗略建议；镜头焦距、拍摄角度、表情、妆容、发型遮挡、体重变化和二次元/插画风格都可能导致与真人不符。

### 4.4 横向对比

`compareFaceGeometryViews(results)` 只纳入 `status === 'OK'` 的视图，按固定顺序 `front → side → fullBody → expression → costume` 汇总：

- 没有有效视图：`INSUFFICIENT`「暂无有效视图」。
- 只有 1 个有效视图：`INSUFFICIENT`「有效视图不足」，提示不足以横向对比。
- 多个有效视图脸型一致且长宽比相对差异 `≤ 18%`：`CONSISTENT`「近似一致」。
- 脸型一致但长宽比差异 `> 18%`：`MIXED`「比例有差异」。
- 脸型标签不一致：`MIXED`「不完全一致」，列出各视图标签。
- 所有非 `OK` 视图连同状态和原因列入「未参与对比的视图」；对比区固定附带免责声明：仅比较近似几何一致性，不是身份识别，也不输出身份分，不能证明为同一人物。

## 5. 可复现实测方式

### 5.1 本模块已运行的命令

```powershell
# 工作区根目录：校验并安装本机模型与 WASM（使用总控已校验模型，不联网）
node scripts/prepare-face-geometry.mjs --model "C:/Users/WINDOWS/AppData/Local/Temp/video-face-landmarker-f16-v1-verified.task"
node scripts/prepare-face-geometry.mjs --verify
node scripts/prepare-face-geometry.mjs --help

# 负例：错误文件不得覆盖已校验安装
node scripts/prepare-face-geometry.mjs --model frontend/package.json
node scripts/prepare-face-geometry.mjs --verify

# 前端纯算法单测
cd frontend
node --experimental-strip-types --test tests/face-geometry.test.ts

# 总控复核要求后的静态检查与构建核对（不触发 sync-catalog 的 prebuild）
npx vue-tsc -b --force
node node_modules/vite/bin/vite.js build
node --experimental-strip-types --check tests/face-geometry-live.spec.ts
npx tsc --noEmit --skipLibCheck --strict --target ES2022 --module ESNext --moduleResolution Bundler --lib ES2022,DOM,DOM.Iterable --types node tests/face-geometry-live.spec.ts
```

实测结果：脚本使用总控准备好的 `$env:TEMP/video-face-landmarker-f16-v1-verified.task` 安装成功，模型 `3758596` 字节、SHA-256 `64184E22…4E0BC9FF` 与预期一致；错误文件被拒绝且未破坏已安装文件；`--verify` 在安装前返回非零、安装后返回 0。`tests/face-geometry.test.ts` 共 11 项全部通过，覆盖七种脸型分类与可解释输出、近似备选、无脸/多人、低清与截断、侧面与 2D 偏转/倾斜、历史输入未传 `poseMatrices` 时标记俯仰未核验且不再存在旧 2D 俯仰比例阈值（2.4/0.35 不再被拒）、3D 姿态矩阵（MediaPipe 官方 `portrait.jpg` 预期矩阵转列主序后得到俯仰约 6.36°、偏航约 2.13°、翻滚约 0.41° 且通过；俯仰/偏航 ±20° 与翻滚 ±12° 边界通过、超限 0.5° 被拒；显式传入空数组、缺失首项、零列、NaN、长度或尺寸错误的矩阵均返回 `INVALID_LANDMARKS` 并提示姿态无法核验，无比例与建议）、遮挡与低置信度/关键点异常、有效视图一致与不一致对比、长宽比差异、素材引用白名单与图片类型、错误视图不产生建议。已修正 `FaceGeometryPanel.vue` 缺少 `FACE_GEOMETRY_DISCLAIMER` 导入的问题，`npx vue-tsc -b --force` 退出码 0；`vite build` 成功并把模型与 4 个 WASM 文件及 `manifest.json` 复制到 `dist/face-geometry/`（与脚本安装目录 `frontend/.cache/face-geometry` 一致）；用 Vite `createServer` 冒烟检查开发模式：模型 `HEAD` 返回 200 / `application/octet-stream` / `3758596` 字节，`manifest.json` 返回 200 JSON（`packageVersion=1.4.0`），WASM `HEAD` 返回 200 / `application/wasm` / `14754812` 字节，`/src/lib/face-geometry-runtime.ts` 返回 200 的可转换模块。另用 Node HTTP 模拟服务验证过中间件白名单：未知路径 404、`POST` 405、非 `/face-geometry/` 请求继续传递。真实图片在 Edge 中的本机推理由总控用下文 live spec 执行，D 未运行浏览器。

### 5.2 总控接入后的浏览器实测建议

1. 确认 `frontend/.cache/face-geometry` 已由安装脚本写入并通过 `--verify`；B 的 `CharacterProfileDialog.vue` 接入代码（`:assets` / `@suggest`）以总控构建结果为准，随后启动本机前端与后端。
2. 在人物档案中为同一角色绑定不同视图素材（正面、表情等），打开编辑对话框：
   - 初始打开时不应出现任何 `/api/v1/files/…` 读取请求（仅点击后读取）；点击「分析正面视图」后出现模型/WASM 本机请求（`/face-geometry/…`），Network 面板不应有图片上传、外部 CDN、Google 模型下载或付费模型调用。
   - 正脸清晰原图应给出脸型、比例表和依据；点击「采用此建议」后 `form.faceShape` 更新、出现「请保存人物档案后生效」提示；不点击保存则数据库不变。重新打开对话框但不点采用时档案不被改写。
   - 逐项验证提示：侧面视图（点击后说明不参与正面比例）、无人脸/多人照片、低清或小脸照片、明显偏头/歪头/俯仰照片、口罩/手部遮挡或低置信度、错误 `fileRef`、非图片素材。
   - 无模型时（临时移开或重命名本机缓存目录，切勿提交或删除用户资产）：点击分析后应显示友好安装提示而非白屏或未捕获异常；验证后恢复缓存目录。
   - 关闭对话框（卸载组件）后确认不再持有实例/资源；重复打开可再次分析。
   - 390×844 窄屏无横向溢出；对比区在仅有 1 个或 0 个有效视图时给出明确说明。
3. 真实图片建议覆盖：清晰正脸、轻微侧转、夸张表情、全身站姿、古风妆容/头饰遮挡、多光源；同时核对结果是否与原图直观一致并记录未达标样例。如阈值需要按实际素材调整，只改 `face-geometry.ts` 常量并同步本文件与单测。

### 5.3 本机真实模型浏览器验证入口（供总控运行）

`frontend/tests/face-geometry-live.spec.ts` 只做静态校验，默认跳过；仅在同时满足以下条件时运行：

- 隔离环境：`PLAYWRIGHT_EXTERNAL_SERVER=1` 且 `PLAYWRIGHT_TEST_INSTANCE_ID` 非空（与 `playwright.config.ts` 的 `isolated` 判定一致），`PLAYWRIGHT_BASE_URL` 指向隔离的本机 Vite **开发**页面（只允许 `127.0.0.1` / `localhost`，拒绝正式端口 `5178`、`8088`、`8090`）。
- `FACE_GEOMETRY_TEST_IMAGE` 指向总控准备的本地公开单人正脸样本文件（支持 PNG、JPEG、WebP，1 字节–50MB；变量只在 Node 测试进程读取，路径不出现在页面请求中）。

用例行为：使用 Edge（`test.use({channel:'msedge'})`）；拦截页面导航并返回空白 HTML，避免加载工作台或访问 `/api/`；在页面内动态导入实际 Vite 模块 `/src/lib/face-geometry-runtime.ts` 与 `/src/lib/face-geometry.ts`，将样本字节转为 Blob 后调用实际 `decodeFaceImage`、`createFaceGeometryEngine`（MediaPipe Face Landmarker，真实从 `/face-geometry/model` 与 `/face-geometry/wasm` 读取本机模型/WASM）、Canvas 绘制与 `detect`，把检测到的 `poseMatrices` 一并传入实际 `analyzeFaceGeometry`。断言：检测到恰好 1 张脸且关键点数不少于 468；几何状态为 `OK`、比例均为有限正数、人脸高度不少于 140px、3D 姿态来源为 `matrix` 且俯仰/偏航绝对值不超过 20°、翻滚不超过 12°、`warnings` 不含「未核验」提示、建议/依据完整且写入值不超过 200 字符且不含身份分字样；`finally` 中释放 Canvas、图片与关键点实例并断言 `released=true`；仅返回计数与比例摘要，**不返回、不打印任何人脸关键点坐标或图片内容**；所有页面请求只能是同源 `GET`/`HEAD`，必须命中本机 `/face-geometry/model/...` 与 `/face-geometry/wasm/...`，不得有外部请求、`/api/` 请求或非只读请求。失败时断言消息包含阶段（`decode-image`、`create-engine`、`draw-canvas`、`detect`、`analyze`）与安全错误原因。D 已通过 `node --experimental-strip-types --check tests/face-geometry-live.spec.ts` 与单文件 `tsc --noEmit` 静态检查；真实 Edge 运行与样本准备由总控执行。

## 6. 已知限制与遗留

- **未做**：真实 Edge 页面中的本机模型推理（live spec 由总控准备样本后运行）、Playwright 全流程联调、B 接入代码的交互验收、真实人物照片标注评估；这些均由总控或其他模块完成。单测只证明算法、阈值分支与输出约定，不证明真实图片的识别准确率。
- `suggest` 值包含模型名称与几何比例，B 若只想要脸型名称需自行截取（字段上限仍为 200）；组件不会自动保存人物档案。
- 推理在主线程同步执行（CPU delegate），首次加载需读取约 3.7MB 模型与 WASM，期间按钮禁用并显示阶段文字；未使用 Web Worker，超大图会先缩到最长边 1600px。
- 模型与 WASM 需要每台运行主机分别安装到 `frontend/.cache/face-geometry`，不随 Git 或仓库分发；构建产物只有在构建时存在运行时目录才会包含它们，否则需在部署目录补装或重新构建。D 已核对 Vite 开发服务与 `vite build` 的目录一致性和文件复制，但未运行 `npm run build` 的完整 prebuild（`sync-catalog.mjs`），该整套构建由总控验证。
- 遮挡、低置信度与 2D 左右偏转/双眼倾斜判断为几何/置信度启发式；3D 俯仰/偏航/翻滚来自 MediaPipe 人脸变换矩阵估计，仍受关键点检测质量影响。真实运行时始终传入 `poseMatrices`，空数组、非法或退化矩阵会返回 `INVALID_LANDMARKS`「姿态无法核验」；只有完全未传 `poseMatrices` 的历史输入才跳过俯仰并在 `warnings` 明示未核验。旧 2D 鼻眼颏俯仰比例阈值已因实测误伤正脸而移除，不得恢复。所有阈值按通用正面范围设定（未针对单张图片调整），不是人脸防伪、身份核验或医学测量，不对插画、动漫、3D 渲染、重度滤镜或多人合照给出脸型建议。
- 旧版 `indexeddb:` 素材读取依赖当前 Pinia 工作区 store 处于激活状态；若 B 在无 Pinia 的独立环境中挂载组件，应只传入 `/api/v1/files/…` 的正式素材。
- 本模块不读写真实数据库、不修改 `CharacterProfile` 结构、不迁移既有档案；写入仍由 B 通过既有 `SAVE_CHARACTER_PROFILE` 命令完成并受既有授权与版本规则约束。

## 7. 相关文档与源码

- [工作台总规则](../AGENTS.md)
- [作品与素材的远端数据库存储规范](30-workspace-storage.md)
- [端到端制作手册](33-end-to-end-production-handbook.md)
- [H3 视频制作升级](40-h3-production.md)
- [智能个人素材库：搜索与授权直链提取](41-character-library.md)
- 源码：`frontend/src/components/FaceGeometryPanel.vue`、`frontend/src/lib/face-geometry.ts`、`frontend/src/lib/face-geometry-runtime.ts`、`frontend/vite.config.ts`、`scripts/prepare-face-geometry.mjs`、`frontend/tests/face-geometry.test.ts`、`frontend/tests/face-geometry-live.spec.ts`
