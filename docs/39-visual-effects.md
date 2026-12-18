# 视觉特效：FLUX.2 Klein 定妆与 SAM3 + H3 Fun ControlNet 局部重绘

本模块为 H3 视频制作增加两个受限本机能力：用 FLUX.2 Klein 4B 以项目图片作多参考生成角色定妆/多图编辑图片；用 SAM3 在源视频中跟踪具体区域并输出整段多帧遮罩，再通过 MiniMax H3 Fun ControlNet 对源视频做局部重绘。所有任务由服务端内置工作流模板生成，浏览器不能传入或修改 API 图、URL、文件名或路径。

本机当前未发现这两个能力需要的新增权重，因此默认不可用；模块不下载权重、不安装节点、不调用云端模型，也不在未配置时伪装成可用。实际执行需要本机现有 ComfyUI 已显式安装对应节点与权重，并在 `model.local` 中登记。

## 配置（model.local）

模型权重文件名与能力开关只从项目根目录 `model.local` 的可选 `visualEffects` 节点读取；不把权重名硬编码到业务节点。`model.local` 不入库、不提交远端。真实密钥仍走环境变量或本机凭据管理器。

```json
{
  "visualEffects": {
    "enabled": true,
    "fluxKlein": {
      "enabled": true,
      "unetName": "flux-2-klein-base-4b-fp8.safetensors",
      "clipName": "qwen_3_4b.safetensors",
      "vaeName": "flux2-vae.safetensors",
      "steps": 20,
      "guidance": 5.0
    },
    "sam3": {
      "enabled": true,
      "checkpointName": "sam3.1_multiplex_fp16.safetensors",
      "detectionThreshold": 0.5,
      "refineIterations": 2,
      "maxObjects": 4,
      "detectInterval": 1
    },
    "h3FunControl": {
      "enabled": true,
      "modelPatchName": "本机实际的 H3 Fun ControlNet model_patches 文件名",
      "unetName": "minimax_h3_ref2va_pruned_int8_convrot.safetensors",
      "clipName": "qwen3vl_32b_minimax_h3_int8_convrot.safetensors",
      "videoVaeName": "minimax_h3_video_vae_fp16.safetensors",
      "audioVaeName": "minimax_h3_audio_vae_fp32.safetensors",
      "strength": 1.0,
      "steps": 12
    }
  }
}
```

- `visualEffects.enabled` 与每个能力自己的 `enabled` 都必须显式为 `true`，缺省或 false 一律不可用。
- FLUX.2 Klein 必须配置 `unetName`、`clipName`、`vaeName`；H3 Fun ControlNet 必须显式配置 `modelPatchName`、`unetName`、`clipName`、`videoVaeName`、`audioVaeName` 五个权重名，不从代码或旧模板隐式补默认值，避免与本地实际安装的权重不一致；全部按 `/object_info` 核对。
- 权重名只允许英文、数字、点、横杠和下划线，不能带路径分隔符或 `..`。
- 配置错误直接返回中文原因；不会回退到其他模型或本地/浏览器存储。
- 本机启动脚本 `scripts/start-comfyui-local.ps1` 生成的 `models.yaml` 已同时登记 `diffusion_models`、`text_encoders`、`vae`、`checkpoints`（SAM3）与 `model_patches`（H3 Fun ControlNet）五类模型目录，仍只读取已登记的外部模型目录，不改变下载或安装行为。
- 视觉特效不会自动拉起或结束本机 ComfyUI；需要持续运行回环实例时在工作台启动前设置 `WORKBENCH_COMFY_MANAGE_LOCAL=false`，防止 H3 空闲自动退出影响后续特效提交。

## 就绪检查

`GET /api/v1/visual-effects/readiness` 返回：

- `online`：仅连接显式配置的本机回环 ComfyUI（`http://127.0.0.1:<port>`），不自动启动实例；离线时明确提示未启动或不可达。
- `items`：`flux-klein` 与 `sam3-h3-inpaint` 两项，各自给出 `enabled`、`configured`、`ready`、`message`、`missingNodes`、`missingWeights`、`invalidParams`。
- 检查基于真实 `/object_info`：节点类必须存在；工作流中所有字符串组合参数（含权重下拉项）必须与真实选项一致。预检阶段仅对受信上传槽位 `LoadImage.image` / `LoadVideo.file` 的 `creator-ref-<sha>.<ext>` 跳过上传前枚举检查，提交前上传后再重新获取 `/object_info` 并严格核验文件名确实已出现在选项中；权重枚举在任何阶段都不放宽。工作流构建异常时该能力 `ready` 必须为 false。缺配置、缺节点、缺权重、参数选项不可用与离线分别提示；任何一项缺失都不标为可用。
- `fps`、`frameOptions`、`maxMediaBytes` 为服务端对局部重绘源视频的硬限制。

## 内置工作流与真实节点接线

工作流文件位于 `backend/config/workflows/`，均采用 ComfyUI API 图格式；服务端读取后只替换白名单字段，参数由服务端生成。

### `effects-flux-klein.json`

参考本机 `blueprints/Image Edit (Flux.2 Klein 4B).json` 与本机 `comfy_extras/nodes_flux.py`、`comfy_extras/nodes_edit_model.py`：

- `UNETLoader` 加载 FLUX.2 Klein UNet；`CLIPLoader` 使用 `type=flux2`；`VAELoader` 加载 Flux2 VAE。
- `CLIPTextEncode` 生成正/负条件，`CFGGuider`、`Flux2Scheduler`、`EmptyFlux2LatentImage`、`SamplerCustomAdvanced`、`KSamplerSelect(euler)`、`RandomNoise`、`VAEDecode`、`SaveImage`。
- 每张项目参考图通过 `LoadImage` → `ImageScaleToTotalPixels` → `VAEEncode` → `ReferenceLatent`，按顺序分别串到 positive 与 negative 条件上；支持 1–4 张多参考。首张缩放后图片经 `GetImageSize` 决定宽高与 `Flux2Scheduler`/`EmptyFlux2LatentImage` 参数。
- 输出为 PNG 图片；该模块使用受限安全读取（仅 `/view` 的 output PNG，校验文件名/子目录白名单、50MB 上限与 PNG 文件头）。

### `effects-sam3-h3-inpaint.json`

参考本机 `comfy_extras/nodes_sam3.py`、`nodes_minimax_h3.py`、`nodes_model_patch.py`、`blueprints/Video Segmentation (SAM3).json` 与现有 `h3-local-api.json`：

- `LoadVideo` → `GetVideoComponents` 读取源视频全部帧。
- `CheckpointLoaderSimple` 加载 SAM3（同时提供 MODEL；CLIP 输出不接线）。
- `ImageFromBatch(0,1)` 取首帧，`SAM3_Detect` 只按选定区域定位首帧对象，不传全画面文本条件：`BOX` 通过 `PrimitiveBoundingBox` 节点输出并以 `bboxes` 链接接入（`force_input` 用真实节点接线，不传裸字典）；`POINT` 通过 `PrimitiveString` 节点输出 `positive_coords` JSON 并链接接入；`individual_masks=true` 保留逐目标遮罩维度，`refine_iterations` 限制 0–5（与 `nodes_sam3.py` 一致）。
- `SAM3_VideoTrack` 只接收全部帧、SAM3 模型与首帧初始遮罩，不传 `conditioning` 文本检测，避免把画面中其他同类目标自动加入跟踪；`SAM3_TrackToMask` 以 `object_indices="0"` 只输出本次选定的首个区域对象，得到整段多帧遮罩。
- `ModelPatchLoader` 加载 H3 Fun ControlNet 权重；`MiniMaxH3FunControlNetApply` 接收 H3 基础模型、`model_patch`、视频 VAE、`strength`、起止百分比、`mask` 与 `source_video`，输出打补丁后的模型。
- 条件与潜变量沿用现有 H3 模板：`MiniMaxH3ReferenceToVideo`（提示词、宽高、帧长）→ `BasicGuider` 与 `BasicScheduler`（使用打补丁模型）→ `SamplerCustomAdvanced` → `VAEDecodeTiled` / `VAEDecodeAudio` → `CreateVideo(24fps)` → `SaveVideo(mp4)`。
- 输出为 MP4 视频，经 `ComfyClient.video` 回收。

## 输入与安全边界

接口前缀 `/api/v1/visual-effects`：

- `GET /readiness`
- `GET /jobs?projectId=`：按作品列出任务摘要（最新在前，不返回工作流图）
- `GET /jobs/{id}?projectId=`：任务详情与结果
- `POST /jobs`：创建幂等任务（同步校验并持久化；请求体最大 20000 字符）

创建前服务端校验：

1. 作品存在且处于可执行状态：沿用 `workspace.requireExecutable(project, "N27")` 的项目状态、上游制作与拍板门校验。
2. 输入必须是本作品素材原件或 `visualWorkbench` 中的未淘汰候选；跨作品素材、已淘汰候选、类型不符均拒绝。
3. 核对素材记录与磁盘/数据库原件 SHA-256、字节数、MIME 类型、50MB 上限；候选还需与原件 `fileRef`、`sha256` 一致。
4. FLUX.2 Klein：1–4 张 PNG/JPEG/WebP 图片；填写描述、视图（FRONT/SIDE/BACK/THREE_QUARTER）与 seed；服务端将视图要求并入最终提示词。
5. 局部重绘：源视频须为 MP4/WebM；服务端用本机 ffprobe 实际解码探测，要求 24fps、帧数为 124/175/226/277 之一、宽高为 32 倍数且不超过 2048。帧率、尺寸或帧数与工作流不一致时直接失败，不重采样、不截断、不补静帧。跟踪目标和区域（框或点）必填，区域必须落在源视频尺寸内。只跟踪选定区域对象，不按目标文本做全画面补检。
6. 可选 `batchId`：目标批次必须存在、类型与本能力输出一致；否则不登记，但生成结果仍保存到本作品素材库并提示从已有素材导入。

任务 ID 形如 `vfx_...`，由调用方生成作为幂等键。相同 ID 且归一化请求一致时原样返回旧任务；相同 ID 不同请求返回 409。任务快照、工作流图、promptId、结果与状态持久化在作品 `productionTools.visualEffects`（随正式工作区落远端 MySQL/H2 隔离测试库），不使用浏览器存储作为权威数据。

## 任务状态、未知受理与结果回收

状态：`QUEUED → SUBMITTING → RUNNING → COLLECTING → SUCCEEDED`，失败为 `FAILED`，提交/对账不确定为 `UNKNOWN`。

- 提交前重新加载作品并复核：对应 N27/N29 节点依赖与拍板门（按输入候选所属批次/目标批次推导）、输入素材与候选仍属本作品且候选未淘汰、原件 SHA/类型一致、`model.local` 中该能力仍显式启用并配置完整；随后通过 `/object_info` 预检（仅跳过受信上传槽位枚举），参考原件重新读取校验后以 `creator-ref-<sha>.<ext>` 上传到 ComfyUI input，再重新获取 `/object_info` 严格核验上传槽位枚举、节点与权重，并再次复核作品/输入后才提交。任何一步失效都明确失败且不提交。
- 提交超时、连接中断或回执不匹配只记为 `UNKNOWN`；之后仅用同一 `promptId` 查询 `/history/{promptId}` 与 `/queue` 对账，绝不自动再次提交。服务重启后遗留的 `SUBMITTING`/`COLLECTING` 转为 `UNKNOWN` 后对账/回收。
- ComfyUI 明确返回 HTTP 400 才记为工作流被拒绝并 `FAILED`。
- 完成后按输出节点与扩展名白名单找到 PNG/MP4，经受限读取下载；局部重绘回收的 MP4 会再次用 ffprobe 实测帧率、分辨率与帧数，与源视频/任务要求不一致则 `FAILED` 不落库。
- 回收文件 ID 与素材 ID 均由 `projectId + jobId` 确定性派生，读回已有文件时先核对 SHA 与字节数；不一致按冲突 `FAILED`，不会覆盖或重复登记。
- 媒体原件保存、`ADD_ASSET`、可选 `IMPORT_VISUAL_CANDIDATE` 与任务 `COLLECTING→SUCCEEDED` 状态写入放在同一个短事务（TransactionTemplate，不跨 HTTP/探测）；任一步失败整体回滚并清理本次新落盘文件，避免半入库与重复 PNG。指定批次不存在或类型变化时只跳过批次登记并保留素材与中文提示，由操作者在角色/候选区从已有素材导入。
- 轮询在 `model.local` 的 `visualEffects` 未显式启用时不读取整套作品；`workspace.load()` 返回空值时不抛异常。
- 结果不会自动采用、不会自动完成 N27/N29 或任何业务节点，也不会发布。

## 本机验证范围与限制

- 本机 `D:/Code/Java_Code/AIMedia/ComfyUI` 检查到核心包含 `nodes_sam3.py`、`nodes_minimax_h3.py`、`nodes_flux.py`、Flux2 模型支持与 H3 Fun ControlNet 节点；`models/model_patches` 下未发现 H3 Fun ControlNet 新增权重，`models/checkpoints` 下未发现 SAM3 权重，`models/diffusion_models`/`text_encoders`/`vae` 下未发现 FLUX.2 Klein 权重。未下载权重、未安装节点、未执行真实推理。
- 自动测试使用 mock / 隔离内存 H2，检查：工作流图结构与参数绑定、缺配置/缺节点/缺权重/离线提示、幂等创建、提交一次、未知不重投、结果回收新增素材、批次登记、帧率/帧数/尺寸校验、跨作品与已淘汰候选拒绝、PNG 下载路径越界拒绝。
- 真实 ComfyUI 生成质量、显存占用、SAM3 跟踪稳定性与 H3 Fun ControlNet 画面效果需在具备对应权重的本机环境另行运行小样验收；本交付不声称真实推理已通过。
