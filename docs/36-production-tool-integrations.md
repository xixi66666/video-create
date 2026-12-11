# 火宝短剧、LTX-2 与 Kitsu 制作工具集成

2026-12-08。固定上游版本见 [`integrations/versions.json`](../integrations/versions.json)。本轮把三方作为**独立官方服务**接入；工作台不复制其页面，也不把合同测试说成真实上游已运行。

## 1. 固定版本与许可

| 工具 | 固定版本 | 许可 | 本项目提供 |
| --- | --- | --- | --- |
| 火宝短剧 | 源码 `v5.0.5`（`c624e5b91ea1645ad6fd8737e7167dec4c99d60e`），镜像 `huobao/huobao-drama:5.0.5` | CC BY-NC-SA 4.0 | `integrations/huobao/` 启动与检查脚本 |
| LTX-2 | `Lightricks/LTX-2 v1.6.3`（`c3a7efb18256cba2d76cc32f5b47811d7c9ad642`），`ltx-core` / `ltx-pipelines` / `ltx-trainer` 1.6.3 | 代码 Apache-2.0；权重按 Lightricks Community License | `agent-runtime/app/ltx_video.py` 官方管线适配器、`integrations/ltx/` 检查入口与清单示例 |
| Kitsu / Zou | Kitsu 1.0.83、Zou 1.1.8；联调镜像 `cgwire/cgwire:1.0.83-1.1.8-01` | AGPL-3.0 | `integrations/kitsu/` 固定配对与自托管说明 |

上游声明与许可证随各自发行保留。本项目仓库不打包任何上游二进制、二进制镜像层、模型权重或生成数据。火宝非商业许可、LTX 权重许可和 Kitsu/Zou AGPL 的适用范围由部署者按实际用途核对。

## 2. 火宝短剧

### 2.1 官方 API 事实

以 `v5.0.5` 源码为准：

- 健康检查：`GET /api/v1/health`，返回 `{status:"ok",version?,timestamp}`；`version` 仅在设置 `HUOBAO_VERSION` 时出现。
- 业务接口统一 `{code,data,message}`；成功 `code=200`，创建 `code=201`。
- 认证：设置 `HUOBAO_ACCESS_TOKEN` 后，除 `/api/v1/health` 与 `/api/v1/auth/*` 外都要求 `Authorization: Bearer <token>` 或登录 Cookie。
- 剧本：`GET /api/v1/dramas` 返回 `data.items`；剧集随 `GET /api/v1/dramas/{id}` 的 `data.episodes` 返回，**没有** GET `/api/v1/episodes` 列表路由。
- 分镜读取：`GET /api/v1/episodes/{id}/storyboards`，按 `storyboard_number` 排序；同时返回 `characters`、`props`、`character_ids`、`prop_ids`。
- 分镜创建：`POST /api/v1/storyboards` 只写 `episode_id`、`storyboard_number`、`title`、`description`、`scene_id`、`duration`、`character_ids`、`prop_ids`、`character_stylings`；`shot_type`、`video_prompt`、`image_prompt` 等必须随后 `PUT /api/v1/storyboards/{id}`。
- `POST /api/v1/episodes` 需要当前已启用的图片与视频生成配置，否则返回 400。工作台不自动创建剧集，只绑定已有剧集；就绪响应通过 `GET /api/v1/ai-configs?service_type=image|video` 的 `is_active` 报告 `imageConfigReady`、`videoConfigReady`、`episodeCreationReady`（官方创建语义，不要求真实 key），另以 `has_api_key` 报告 `imageProviderReady`、`videoProviderReady`，未联通时仍不把供应商生成标为就绪。
- 原版 UI：`/drama/{dramaId}/episode/{episodeNumber}`。

### 2.2 工作台映射

| 工作台 N24 | 火宝字段 | 方向与规则 |
| --- | --- | --- |
| `shots[].id` | `title` | 推送；读取时不覆盖本地 id |
| `shots[].action` | `description` | 双向；非空才更新 |
| `shots[].framing` | `shot_type` | 推送后经 PUT；读取时非空才更新 |
| `shots[].prompt` | `video_prompt` / `image_prompt` | 推送与读取；不把生成提示词拆成未登记字段 |
| `shots[].durationMs` | `duration`（上游 v5.0.5 表单/实际流程为整秒） | 推送前全量预检；`round(durationMs / 1000)` 限制 2–30 秒作为有损投影，本地原毫秒保存在映射中。只有上游秒数偏离投影时才改本地时长，未修改时保留毫秒；响应与差异标记 `lossyProjection` 供操作者确认 |
| 镜号 | `storyboard_number` + 上游镜头 ID | 首次推送按真实本地顺序分配未占用编号并记录映射；之后严格按已确认映射的上游 ID 与绑定剧集匹配，不再用 id 尾数猜测。重复/歧义/上游重建给 409，不覆盖 |
| 角色/场景/道具/工作流 | `character_ids` / `scene_id` / `prop_ids` / 任务记录 | 推送已有镜头时不覆盖；新镜头可由操作者在 `remoteFields` 显式提供 |
| `dialogue`、`performance`、`productionSpec`、`dialogueRefs`、未知字段 | 无对应 | 只保留在本地，不映射、不丢弃 |

读取差异只读，不写回。`applyToken` 包含当前 N24 输出、绑定剧集和镜头映射；重绑或换剧集后旧 token 失效。应用前要求 `expectedVersion` 并对当前映射重新核对，然后通过现有 `SAVE_NODE` 写草稿并走版本冲突检查。火宝新增镜头缺 `id/action/framing/source/transition/durationMs` 时拒绝应用，由用户补齐，不猜测。重绑剧集时旧 `shots` 映射归档到 `history`，不会写进新剧集。

### 2.3 运行与配置

```powershell
# 官方 v5.0.5 源码；默认落在项目 .runtime-check/huobao（不写 F 盘 .run junction），不碰正式工作台
# 已有核对过的隔离源码可用：.\integrations\huobao\start.ps1 -Target 'backend\target\huobao-v5.0.5-qa-...'
$env:HUOBAO_ACCESS_TOKEN='<部署环境提供>'
.\integrations\huobao\start.ps1
.\integrations\huobao\check.ps1

# 工作台侧（默认关闭）
$env:WORKBENCH_HUOBAO_URL='http://127.0.0.1:5679'
$env:WORKBENCH_HUOBAO_ENABLED='true'
$env:CREATOR_HUOBAO_TOKEN='<与 HUOBAO_ACCESS_TOKEN 相同，仅服务器环境>'
```

`HUOBAO_ACCESS_TOKEN` 必须先设置，脚本拒绝无口令启动。脚本以 `node_modules/.package-lock.json` 判断官方依赖是否已装；缺依赖时使用官方锁文件安装，前端以 `--ignore-scripts` 安装，安装前由 `integrations/huobao/rewrite-public-lock.mjs` 只在 v5.0.5 隔离副本中，对带原 `integrity` 的已知上游 `packages.aliyun.com` 依赖去掉需登录的 `resolved`、保留版本和 `integrity`；未知非公开主机或缺少 `integrity` 直接失败，再 `npm ci` 到 npm 官方源，结束后恢复原锁文件，不把改写后的锁文件留在官方源码。依赖就绪后解析官方 backend 自带的 `ffmpeg-static`/`ffprobe-static`（或显式 `-Ffmpeg`/`-Ffprobe`），不再在安装前依赖 PATH 中的 FFmpeg；缺失时报告具体依赖而不是绕过。启动通过 `integrations/huobao/loopback-hook.mjs` 把官方 Node 监听强制到 `127.0.0.1`，并用隔离的 `HUOBAO_DATA_DIR` 和空 `DOTENV_CONFIG_PATH` 避免接入正式数据/凭据；`check.ps1` 核对健康与监听地址。工作台只访问登记的单一 origin，不跟随重定向。若 Git 报 `unsafe repository`，说明隔离源码属主与当前用户不同；不要放宽全局通配或改动官方源码，按 Git 提示只登记该隔离目录到受保护的 `safe.directory`，或重新以当前用户克隆同一 tag/commit。

导入原版生成镜头：读取绑定剧集的 `video_url`/`composed_video_url`，只允许同源 `/static/`，校验 MP4 与大小后存入作品素材。素材 ID 由项目、绑定剧集、源分镜和内容 SHA-256 共同派生，连续两版不会碰撞；同一哈希幂等。可选 `batchId` 在导入后继续按目标视频批次的镜号/时长投影登记候选候选，先素材后批次也能再次补齐；不自动采纳。

## 3. LTX-2 自托管运行端

### 3.1 协议与执行

媒体 Worker 仍使用 `creator-media-v1`。LTX 批次使用 `generationSource: "SELF_HOSTED_LTX"`，模型快照协议为 `LTX_PIPELINE`。工作台要求操作者显式确认，但不要求正费用；云端 `MEDIA_API` 的既有路径不变。

Worker 新增 `LTX_PIPELINE` 适配器（`agent-runtime/app/ltx_video.py`）：

- 只执行登记的官方模块，如 `ltx_pipelines.distilled`、`ltx_pipelines.ti2vid_two_stages`、`ltx_pipelines.a2vid_two_stage`；不执行任意命令或脚本。
- 命令行参数由固定模板生成：`--prompt`、可选 `--seed`、`--width/--height`、`--frame-rate`、`--num-frames` 或 `--audio-max-duration`、`--output-path`、登记的模型文件路径，以及可选的 `--image path 0 1.0`、`--audio-path`、`--quantization fp8-cast|fp8-scaled-mm`、`--offload cpu|disk`。未提供 seed 时不传 `--seed None`，由官方 argparse 默认值执行并记录 `seed:null`。
- 只允许登记的时长、画幅、帧率和模式；文生、首帧图生、音频驱动分别校验参考素材。音频驱动须提供一条 `AUDIO`，图生须提供一条 `FIRST_FRAME`。两段管线分辨率按官方 `divisible by 64` 校验，9:16 示例为 576×1024（1024×576 为 16:9），不再使用 512×768 冒充 9:16。
- 参考素材走 Worker `/v1/jobs/{id}/inputs/{inputId}` 二进制协议；JSON 仍限制 8MB，图片上限 4.7MB，音频上限 50MB 由二进制 input 承载。工作台不再把 50MB 音频塞入 JSON/base64。
- 输出固定写入 `workDir/jobs/<jobId>/output.mp4`。子进程由 wait 线程回收并写 `exit.json`；只有退出码为 0 且 MP4 完整时才成功，进程身份（Windows 创建时间/POSIX starttime）不匹配时不杀进程、不声称取消。
- 就绪检查要求 Python、`resourceDir`、必要权重、官方包 `ltx-pipelines==1.6.3`、实际模块 `--help` 可执行，以及 PyTorch 能报告可用 CUDA 设备；普通 CPU-only 环境不会把官方 CUDA 档案报告为就绪。结果按模型缓存，避免每次页面轮询重启昂贵检查；缺项在 `/v1/health` 的 `missing` 中报告。

### 3.2 模型配置示例

`model.local` 的 `media.models` 增加 LTX 条目，示例见 [`integrations/ltx/weights.example.json`](../integrations/ltx/weights.example.json)。注意：

- 权重只由有资质的运行端按 Lightricks 授权提供，仓库不保存。
- 官方高质量 LTX 2.5 推荐 NVIDIA 32GB+；本机 RX 9070 XT 16 GiB 与已装 ComfyUI 0.37.4 不能证明原版 CUDA 管线可运行。ComfyUI 量化模板是兼容路径，不是原版管线的等价验收。
- 模型文件、Python 与工作目录必须为绝对路径；工作台不接收任意路径。
- 高级能力（关键帧、视频编辑/重拍、LoRA、训练）保留官方 CLI/入口；工作台只登记实际模板和参数，不仿造功能。

### 3.3 检查

```powershell
.\integrations\ltx\check.ps1 -Python 'D:\LTX-2\.venv\Scripts\python.exe' -ResourceDir 'D:\LTX-2' -Manifest '<本次隔离登记清单>'
```

脚本只检查版本/文件/PyTorch CUDA 设备并报告缺项，不安装依赖、不下载权重、不执行推理。

## 4. Kitsu / Zou

### 4.1 官方调用

以 Zou 1.1.8 / gazu 为准：

- 登录：`POST {host}/api/auth/login`，JSON `{email,password}`，返回 `access_token`；后续 `Authorization: Bearer`。
- 列表：`GET /api/data/projects`、`/api/data/projects/{id}/shots`、`/api/data/tasks?project_id=&entity_id=`、`/api/data/task-status`。
- 任务与评论：`GET /api/data/tasks/{id}/full`、`GET /api/data/tasks/{id}/comments`；API 根检查使用 `/api/`，不跟随重定向。
- 评论并更新状态：`POST /api/actions/tasks/{id}/comment`，JSON `task_status_id`、`comment`。
- 创建预览：`POST /api/actions/tasks/{id}/comments/{commentId}/add-preview`。
- 上传预览：`POST /api/pictures/preview-files/{previewId}`，multipart 字段 `file`；工作台加 `no_job=true` 便于立即读回状态。
- 原版 UI：`{host}/productions/{projectId}/shots/{shotId}`；TV 模式且绑定记录含 `episodeId` 时使用 `{host}/productions/{projectId}/episodes/{episodeId}/shots/{shotId}`。

### 4.2 绑定、幂等与回传

绑定持久化在作品 `productionTools.kitsu`，以 `bindings` 数组按本地镜号隔离：`localShotId`、Kitsu `projectId`、`shotId`、`taskId`、`taskStatusId`（可选 `episodeId`）。不同 N24 镜号可分别绑定不同 Kitsu 镜头/任务；母版使用 `MASTER` 范围。送审记录包含候选/母版 id、本地镜号、内容 SHA-256、评论 id、预览 id、状态与读回摘要。

- 候选必须来自 N27/N29 且其画面需求已绑定 N24 镜号；服务端按本地镜号选择绑定，未绑定或跨作品/跨镜头直接 409，不会复用上次绑定。
- 同一任务 + 本地镜号 + 内容哈希复用已有记录；内容变化创建新评论/预览（新版本）。
- 先写 `PENDING` 占位，再创建评论/预览。认证失败只重试登录一次；评论/预览响应超时把记录标为 `UNKNOWN` 并保留已有 marker，重试先按 review marker/SHA 对账原评论与 preview，不重复创建。
- 上传内容为作品内已持久化原件，先核对作品归属、文件引用、字节与 SHA-256；不同作品不会共用记录。
- 读回按真实 comments 响应的 `previews`（兼容旧 `preview_files`）中的 `id/revision/annotations` 与 review marker 将批注归到当前预览版本；其他预览或 marker 单列 `otherVersionComments`，任务通用评论单列 `generalComments`。前端分别展示当前预览版本、当前版评论、任务通用评论、当前版标注摘要和其他版本评论（单独折叠，不混入当前版），并保留旧 `comments` 记录与原版镜头链接。只更新当前记录的 readback 字段，不覆盖并行送审进度。
- 送审是内部动作，不向外部公开平台发送通知。

### 4.3 运行与配置

```powershell
# 仅隔离联调；正式环境按 integrations/kitsu/README.md
$env:KITSU_SECRET_KEY='<部署环境提供>'
docker compose -f integrations/kitsu/trial-compose.yaml up -d
.\integrations\kitsu\check.ps1

# 工作台侧（默认关闭）
$env:WORKBENCH_KITSU_URL='http://127.0.0.1:8012/api'
$env:WORKBENCH_KITSU_ENABLED='true'
# 令牌或账号二选一；只在服务器环境
$env:CREATOR_KITSU_TOKEN='<JWT>'
# 或由 Spring 参数/服务器进程环境提供账号，令牌与账号二选一
# --workbench.kitsu-email=... --workbench.kitsu-password=...
```

`cgwire/kitsu-docker` 的试用镜像带演示账号和邮件捕获，只用于隔离联调；正式自托管必须使用已安装的 Zou/Kitsu、PostgreSQL、Redis、FFmpeg 和独立凭据。

## 5. 工作台接口

| 方法 | 地址 | 用途 |
| --- | --- | --- |
| GET | `/api/v1/production-tools/readiness` | 三方配置/在线/版本/缺项 |
| GET | `/api/v1/production-tools/bindings?projectId=` | 作品内绑定 |
| GET | `/api/v1/production-tools/huobao/dramas` | 官方剧本列表 |
| GET | `/api/v1/production-tools/huobao/episodes?dramaId=` | 官方剧集（来自剧本详情） |
| GET | `/api/v1/production-tools/huobao/storyboards?projectId=` | 绑定剧集分镜、角色、场景、道具 |
| POST | `/api/v1/production-tools/huobao/{bind,push,diff,apply,import-video}` | 绑定、推送、差异、应用、显式导入 |
| GET | `/api/v1/production-tools/kitsu/{projects,shots,tasks,statuses,reviews}` | 官方审片数据 |
| POST | `/api/v1/production-tools/kitsu/{bind,send,retry,refresh}` | 绑定、送审、续传、读回 |

所有写操作携带 `expectedVersion`（读回轮询可内部使用最新版本 CAS）。外部调用失败返回 503/404/409，不返回令牌。工作区继续使用 `workspace_document` 与现有 `WorkspaceService` CAS；Kitsu 送审记录是作品内最小绑定/回传数据，不新增外部数据库表。

## 6. 验收状态与本轮限制

合同/单元测试使用本地 HTTP fixture 与 H2，覆盖：关闭配置不伪装成功、火宝版本可见与双向映射、1250ms 有损投影、跨剧集/过期 diff/映射冲突拒绝、导入两版与去重、LTX 参数/种子省略/二进制输入/真实子进程退出与 PID 身份、Kitsu 登录 401、同内容复用、断传续传、不同镜头绑定、超时对账、版本批注与并发保留、评论回传与正式存储守卫。**除已列出的火宝真实验收外，这些测试不代表真实上游已运行。**

本轮实际通过：后端 `mvn test` 105 项（其中 4 项跳过）；前端 `npm test` 40 项、`npx vue-tsc -b`、`npx vite build`；生产工具 Playwright 3 项（15178）；Worker `.venv\Scripts\python.exe -m pytest --basetemp <backend/target/新目录>` 18 项；`validate_docs.py` 与节点目录检查通过。整包 Playwright 中旧的 `abort /api/v1/workspace` 离线回退用例仍按旧本地存储期望失败（18 项）；按本项目“不得退回浏览器存储”的规则未改回，生产工具相关用例单独运行。

截至本轮：

- 火宝 v5.0.5 已完成真实隔离验收：官方源码与 Nuxt 页面运行，N24 推送到真实火宝，经原版 API 修改动作后读取差异并应用到 N24；1250ms 本地毫秒、表演和未知字段保留。FFmpeg 合成的动态测试 MP4 经原版上传/回收，H2 二进制原件 SHA-256 与源文件一致；Chromium 打开官方剧集并加载修改后的镜头。该 MP4 是合成测试原件，未调用生成供应商；样本库为 H2。无 API key 的隔离火宝也已实测可创建剧集。前端使用官方锁文件同版本/同 integrity 的公共依赖；本仓库启动脚本仅在 v5.0.5 隔离副本中，对带原 `integrity` 的已知上游 `packages.aliyun.com` 依赖移除 `resolved`，其他非公开或不完整条目直接失败，再以 `npm ci --ignore-scripts` 从 npm 官方源安装后还原锁文件，并以 `.package-lock.json` 判定安装完成。该锁改写已用合成 `resolved` 锁文件验证：改写后仅缺 `resolved`，`npm ci` 成功从官方源安装。
- LTX v1.6.3 仅完成 Worker/Java 实际路径与真实子进程合同验收；本机缺少官方权重，RX 9070 XT 未验证原版 CUDA 管线，未执行真实 LTX 推理。Worker 的官方 CUDA 档案探测现在除包版本和模块 `--help` 外，还会检查 PyTorch 是否有可用 CUDA 设备；CPU-only 或模块不可执行都会进入 `officialPipeline` 缺失并令健康检查不返回该档案。`integrations/ltx/check.ps1` 按 `media.models`、官方包版本和 PyTorch 加速设备报告同一类缺项。测试 runner 继续隔离，不加载权重、不执行真实模型。
- Kitsu 使用官方固定源码与合同替身，未运行真实 Zou/Kitsu，也未做真实预览上传；已按 Zou 1.1.8 的 `/data/tasks/<id>/comments` 路由、`previews` 的 revision/annotations 结构和 `/api/` 根检查修正。
- 真实 Kitsu/LTX 端到端仍需合适主机、权重与服务；在此之前不得把合同测试、模拟管线或量化 ComfyUI 模板描述为原版应用已验收。动态内容与母版仍须人工检查。

## 7. 验证命令

```powershell
cd frontend; npm test; npx vue-tsc -b; npx vite build; cd ..
cd backend; mvn test; cd ..
cd agent-runtime; .\.venv\Scripts\python.exe -m pytest tests/test_media_worker.py tests/test_ltx_video.py; cd ..
python scripts/validate_docs.py
python scripts/render_node_catalog.py --check
```
