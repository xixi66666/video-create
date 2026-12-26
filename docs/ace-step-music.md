# 本机 ACE-Step 1.5 音乐 Worker

2026-12-22。为视频工作台提供本机音乐生成能力的无状态 FastAPI 适配器：把本机 `D:/AI/ACE-Step-1.5` 的异步 REST API 收敛为简单的任务与 MP3 下载合同。本改动不涉及 MiMo 配音、节点目录、数据库或正式作品存储。

## 文件与边界

| 文件 | 职责 |
| --- | --- |
| [`agent-runtime/app/music_worker.py`](../agent-runtime/app/music_worker.py) | 无状态 FastAPI Worker，提供 `/health`、`/jobs`、`/jobs/{id}`、`/jobs/{id}/audio` |
| [`agent-runtime/tests/test_music_worker.py`](../agent-runtime/tests/test_music_worker.py) | 隔离 MockTransport 自动化测试，不访问真实 ACE-Step 或 GPU |
| [`scripts/start-ace-music.ps1`](../scripts/start-ace-music.ps1) | 可选 PowerShell 脚本：校验回环地址、前台启动 Worker，`-StartAceStep` 时可联启本机 ACE-Step API 并清理验证自启动进程树 |
| `docs/ace-step-music.md` | 本说明 |

关联工作台入口（共享区已有实现，本轮只读核对，未修改）：

- 前端导航：[`frontend/src/App.vue`](../frontend/src/App.vue) 中的“音乐工作台” → `/music`
- 前端页面与逻辑：[`frontend/src/pages/MusicWorkbench.vue`](../frontend/src/pages/MusicWorkbench.vue)、[`frontend/src/lib/music.ts`](../frontend/src/lib/music.ts)
- Spring 客户端与配置：[`MusicWorkerClient.java`](../backend/src/main/java/cn/creator/workbench/service/MusicWorkerClient.java)、[`application.yml`](../backend/src/main/resources/application.yml)

调用链：

```text
浏览器/工作台页面 → Spring Boot 工作台 → 本机音乐 Worker(127.0.0.1:8197) → ACE-Step 1.5 REST API(127.0.0.1:8001)
```

- Worker 只绑定本机回环地址，不持久化任务、歌词或音频，不提供任务历史、取消或队列管理。
- 工作台 Spring 侧通过环境变量 `CREATOR_MUSIC_WORKER_URL` 接入：为空时不启用音乐生成；启用示例为 `http://127.0.0.1:8197`。本 Worker 不读取该变量。
- 不调用付费模型或云端 TTS/音乐服务，不修改 ACE-Step 安装目录，不下载权重。ACE-Step 自身的行为仍受其安装和启动配置约束。

## 默认策略与验证记录

- 本机 `D:/AI/ACE-Step-1.5/checkpoints` 只有 `acestep-5Hz-lm-1.7B`，没有 `0.6B`；而 ACE-Step API 默认 LM 路径是 `acestep-5Hz-lm-0.6B`、请求默认 `lm_backend=vllm`。因此本 Worker **默认不依赖 LM**：`POST /jobs` 映射为纯 DiT 生成，显式发送 `thinking=false`、`use_cot_caption=false`、`use_cot_language=false`，不触发 LM 下载或初始化。
- 联启脚本进一步用 `--no-init` + `ACESTEP_INIT_LLM=false` + 离线权重校验启动 ACE-Step，避免首个任务懒加载 DiT 时由 ACE-Step 内部自动初始化 LM；不启用 `--init-llm`。
- 错误码约定：无效参数/请求、错误音频地址、重定向、无效响应、鉴权配置等永久错误返回 422（超限 413、找不到 404）；上游暂时 5xx/408/429、网络超时/连接失败返回 503，供 Spring 保留原任务重试。
- Gradio `7860` 页面不在本脚本和 Worker 的控制范围内，脚本不会启动、停止或探测 `7860`。

验证记录（如实）：

- **AMD 健康检查**：按 AMD 模块模式启动后，ACE-Step 8001 与 Worker 8197 的健康检查通过；该结果只代表服务可达，不代表真实生成出歌。
- **隔离 CPU 版本**：提交 10 秒任务时，在加载模型阶段因 `c10.dll` 退出，且系统同期内存不足，**未生成歌曲**。真实推理仍受本机内存、CPU/AMD 环境与权重加载条件约束，尚未取得真实 ACE 音频小样。
- **页面链路核对**：使用模拟 ACE 与 2 秒测试音，完成真实页面 → Spring → Worker → H2 入库与下载核对；该核对验证页面/接口/状态流转/入库下载链路，不等同于真实 ACE 推理、音质或最终成片验收。

## 本机环境启动

> 下列命令供获得授权后在本机操作时参考。自动化测试仅使用隔离模拟，不启动真实 ACE-Step 进程、不生成真实音频、不触发下载。

### 1. 本机 ACE-Step 1.5（DiT-only，禁用 LM）

本机安装目录为 `D:/AI/ACE-Step-1.5`，已存在本地权重目录 `checkpoints/acestep-v15-turbo`、`checkpoints/vae`、`checkpoints/Qwen3-Embedding-0.6B` 以及 `checkpoints/acestep-5Hz-lm-1.7B`，并已有两套 Python 3.12 虚拟环境：

- `D:/AI/ACE-Step-1.5/.venv-amd/Scripts/python.exe`（已安装 ROCm/HIP PyTorch）
- `D:/AI/ACE-Step-1.5/.venv-cpu/Scripts/python.exe`（CPU PyTorch，速度较慢）

推荐手动启动方式（AMD 环境，模块方式，不加载 LM、不改安装、不联网下载）：

```powershell
cd D:\AI\ACE-Step-1.5
$env:ACESTEP_NO_INIT = 'true'
$env:ACESTEP_INIT_LLM = 'false'
$env:ACESTEP_LM_MODEL_PATH = 'acestep-5Hz-lm-1.7B'
$env:ACESTEP_LM_BACKEND = 'pt'
$env:HF_HUB_OFFLINE = '1'
$env:TRANSFORMERS_OFFLINE = '1'
.\.venv-amd\Scripts\python.exe -m acestep.api_server --host 127.0.0.1 --port 8001 --no-init
```

设置说明（依据本机 ACE-Step 源码）：

- `--no-init`（等价 `ACESTEP_NO_INIT=true`）跳过启动时加载；首次任务时 `do_model_initialization` 懒加载 DiT/VAE/文本编码器，并在末尾调用 `initialize_llm_at_startup`。若此时 `ACESTEP_INIT_LLM` 为 `auto`/未设置且 GPU 检测允许，可能按默认路径/后端尝试加载甚至下载 LM。显式 `ACESTEP_INIT_LLM=false` 会设置 `llm_lazy_load_disabled`，避免这一自动初始化。
- `ACESTEP_LM_MODEL_PATH=acestep-5Hz-lm-1.7B` 与 `ACESTEP_LM_BACKEND=pt` 是本机唯一本地 LM 与 AMD/ROCm 兼容后端的防御性设置；在 `ACESTEP_INIT_LLM=false` 时不会加载 LM。不要在未单独验证的情况下改用默认 `0.6B` 或 `vllm`。
- `HF_HUB_OFFLINE=1`、`TRANSFORMERS_OFFLINE=1` 配合本地已有权重，避免 HuggingFace/Transformers 尝试联网；启动前仍需确认权重目录存在且非空（联启脚本会检查）。
- 如确实需要使用 LM（`thinking=true`/CoT），应另做本机 AMD 1.7B + `pt` 后端的显存、速度与质量验证；当前 Worker 不依赖它。

确认服务健康（`data.models_initialized=false` 表示模型尚未加载；ACE-Step 默认按需加载，仍可受理首个任务）：

```powershell
curl.exe -s http://127.0.0.1:8001/health
```

注意：

- 若 ACE-Step 启用 API Key，需在 ACE-Step 进程和本 Worker 进程中设置同名环境变量 `ACESTEP_API_KEY`。密钥只从本机进程环境读取，不要写入源码、文档、`model.local`、URL、命令行参数或日志。ACE-Step 服务端对应配置见其 `docs/zh/API.md` 的认证章节。
- ACE-Step 的任务存储是进程内存（默认清理周期与 7 天过期策略见其服务端实现）。ACE-Step 重启后原任务不可查询，本 Worker 会返回未知任务错误。
- 不要重复启动已有 `8001` 实例；已有实例健康可用时直接复用。确认与 Gradio `7860` 无关，不要操作 `7860` 进程。

### 2. 启动音乐 Worker 与可选联启本机 API

Worker 使用 `agent-runtime/.venv`（已有 `fastapi`、`httpx`、`uvicorn`、`pytest`，无需新增依赖）。从项目根目录使用脚本启动：

```powershell
cd D:\Code\Java_Code\video
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\start-ace-music.ps1
```

只启动 Worker（默认）或在 ACE-Step 未运行时一并启动（`-StartAceStep`）：

```powershell
# 仅 Worker；若 8001 未就绪只警告，Worker 仍会启动并在 /health 返回 ready=false
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\start-ace-music.ps1

# 联启本机 API（已在运行则复用，不重复启动）
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\start-ace-music.ps1 -StartAceStep
```

脚本行为：

- `-AceStepUrl`（默认读取 `CREATOR_ACE_STEP_URL`，否则 `http://127.0.0.1:8001`）必须先通过严格回环校验：只允许 `http`/`https`、主机 `127.0.0.1`/`localhost`/`::1`、无凭据、无路径、无查询参数、无片段。非回环 URL 会在任何健康探测、Python 检查或进程启动前直接失败，避免探测任意 URL。
- `-StartAceStep` 时：先探测 `GET /health` 的 ACE-Step 响应（HTTP 200、外层 `code=200`、`data.status=ok`、`data.service=ACE-Step API`）。已健康则复用并跳过启动；端口已监听但未就绪时等待 5 秒仍不就绪则拒绝启动重复实例。健康探测显式使用 `-MaximumRedirection 0` 禁止跟随重定向，任何 3xx 直接判断为未就绪，绝不会被回环服务引导去访问非本机地址；真实 ACE-Step 的成功响应格式保持兼容。
- 启动本机 API 前检查本地权重目录（`acestep-v15-turbo` 或 `ACESTEP_CONFIG_PATH` 叶名、`vae`、`Qwen3-Embedding-0.6B`）均存在且非空；缺失时失败，不交给 ACE-Step 触发下载。
- 默认使用现有 AMD 环境 `AceStepHome\.venv-amd\Scripts\python.exe`，以 `-m acestep.api_server --host <回环> --port <8001> --no-init` 启动；同时设置 `ACESTEP_NO_INIT=true`、`ACESTEP_INIT_LLM=false`、`ACESTEP_LM_MODEL_PATH=acestep-5Hz-lm-1.7B`、`ACESTEP_LM_BACKEND=pt`、`HF_HUB_OFFLINE=1`、`TRANSFORMERS_OFFLINE=1`。子进程 stdout/stderr 重定向到空设备（`NUL`），不创建固定或滚动日志文件，也不输出 ACE 原始日志尾部，只输出安全的状态诊断。
- 进程树清理与验证：Windows 虚拟环境的 `python.exe` 是启动器，实际监听端口的是其子 Python 进程。脚本记录本次启动的根 PID、启动时间与端口；退出（包括 Worker 正常/异常退出、启动失败或超时）时，只匹配「根 PID/启动窗口内且命令行含 `acestep.api_server` 的直接子进程及后代」，先停后代再停根进程，并轮询验证这些进程已消失且 API 端口不再由本次实例监听。脚本不会按进程名或端口去停止任何已有的 `8001`/`8197`/`7860` 或其他实例；若清理验证失败只输出安全警告并以非零码退出。
- 若 Worker 端口 `8197` 已被占用，脚本在启动 API 之前就拒绝启动重复 Worker。
- 默认不启用 `-StartAceStep` 时只做回环健康探测（失败仅警告）并前台启动 Worker；不会启动 ACE-Step、下载模型或启动真实生成。

脚本可选参数：

| 参数 | 默认值 | 说明 |
| --- | --- | --- |
| `-PythonExecutable` | `agent-runtime/.venv/Scripts/python.exe` | Worker 使用的 Python |
| `-Port` | `8197` | Worker 监听端口（1024–65535） |
| `-AceStepUrl` | 环境变量 `CREATOR_ACE_STEP_URL` 或 `http://127.0.0.1:8001` | 上游地址，只允许本机回环地址 |
| `-StartAceStep` | 关闭 | 需要时联启本机 ACE-Step API |
| `-AceStepHome` | 环境变量 `CREATOR_ACE_STEP_HOME` 或 `D:\AI\ACE-Step-1.5` | ACE-Step 安装目录 |
| `-AceStepPython` | `AceStepHome\.venv-amd\Scripts\python.exe` | ACE-Step Python（可指定现有 CPU 环境，但更慢） |
| `-AceStepStartTimeoutSeconds` | `120` | 等待 API 健康就绪秒数（5–600） |

直接启动 Worker（不经过脚本）：

```powershell
cd D:\Code\Java_Code\video\agent-runtime
$env:CREATOR_ACE_STEP_URL = 'http://127.0.0.1:8001'
.\.venv\Scripts\python.exe -m app.music_worker
```

环境变量：

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `CREATOR_ACE_STEP_URL` | `http://127.0.0.1:8001` | Worker → ACE-Step 固定地址。只接受本机回环 `http(s)` 地址，禁止凭据、路径、查询参数和片段；兼容 `ACESTEP_API_URL`、`ACE_STEP_URL` 作为回退。 |
| `ACESTEP_API_KEY` | 空 | 上游认证密钥，设置后以 `Authorization: Bearer` 发送到 ACE-Step 的 `/release_task`、`/query_result` 和 `/v1/audio`。本 Worker 不使用其他密钥来源。 |
| `CREATOR_MUSIC_WORKER_HOST` | `127.0.0.1` | Worker 监听地址，仅允许回环地址。 |
| `CREATOR_MUSIC_WORKER_PORT` | `8197` | Worker 监听端口。 |
| `CREATOR_MUSIC_WORKER_URL` | 空 | 由工作台 Spring 侧读取；为空关闭音乐接入，启用示例 `http://127.0.0.1:8197`。 |
| `CREATOR_ACE_STEP_HOME` | `D:\AI\ACE-Step-1.5` | 仅联启脚本读取的 ACE-Step 安装目录。 |

Worker 健康检查（Worker 自身始终返回 HTTP 200 和 `{ready,message}`；上游不可达时 `ready=false`）：

```powershell
curl.exe -s http://127.0.0.1:8197/health
```

```json
{"ready":true,"message":"ACE-Step 1.5 可达，模型将在首个任务时加载"}
```

## 前端入口与 Spring 设置

### 前端入口

- 导航：左侧“音乐工作台”，路径 `/music`（`frontend/src/App.vue` 的 `tools`，路由见 `frontend/src/main.ts`）；经现有 Vite/Spring 入口访问即可，例如本机开发入口 `http://127.0.0.1:5178/music`。
- 页面：`frontend/src/pages/MusicWorkbench.vue`；请求与校验逻辑：`frontend/src/lib/music.ts`。

使用流程（与当前共享区实现一致）：

1. 打开“音乐工作台”，页面首先读取“连接诊断”（`GET /api/v1/music/health`）；Spring 再调用 Worker `GET /health`，界面显示是否已就绪及消息。
2. 在“生成音乐”中选择一个**真实作品**（非示例作品），填写 1–1000 字符的风格提示。未勾选“纯音乐”时必须填写 1–3000 字符歌词；勾选“纯音乐”后歌词框禁用，提交时固定发送 `lyrics: ""`（页面内存草稿仍保留，切换作品可恢复）。
3. 时长填写 10–180 的整数秒。点击“生成音乐”时，前端要求远端数据库已连接、历史已加载、连接诊断就绪且当前作品没有进行中的任务；随后 `POST /api/v1/music/jobs`，保存任务并转交 Worker `POST /jobs`（仅四个业务参数）。提交后每约 1.5 秒轮询任务详情，最长退避至 5 秒。
4. 任务成功后，Spring 从 Worker 下载原始 MP3 并保存到素材原件库，任务历史显示状态、试听播放器、“下载 MP3”和“加入作品素材”按钮；点击“加入作品素材”才会将该原件登记绑定到当前作品的素材。页面不调用 MiMo，不自动修改任何节点状态或节点产物。
5. 失败任务在历史中显示原因，不会自动重试；重新提交会创建新任务。当前页面同一作品存在排队/生成中任务时禁止再次提交。

### Spring 设置

Spring 通过固定地址访问 Worker，浏览器不直接访问 Worker：

| 配置 | 默认值 | 说明 |
| --- | --- | --- |
| 环境变量 `CREATOR_MUSIC_WORKER_URL` / 属性 `workbench.music-worker-url` | 空（禁用） | Spring 只读取管理员配置的 Worker 基地址；为空时健康检查返回 `ready=false` 且禁止创建任务。启用示例见下。 |
| `workbench.music-connect-timeout-ms` | `2000` | 连接 Worker 超时 |
| `workbench.music-request-timeout-ms` | `5000` | 健康/提交/状态请求超时上限 |
| `workbench.music-audio-timeout-ms` | `20000` | 音频回收超时 |

```powershell
# 在启动 Spring 工作台的环境中设置；不要在页面或浏览器传入地址
$env:CREATOR_MUSIC_WORKER_URL = 'http://127.0.0.1:8197'
```

或使用 Spring 参数 `--workbench.music-worker-url=http://127.0.0.1:8197`。当前共享区 `MusicWorkerClient` 使用 Java `HttpClient`，禁止重定向，限制 JSON 响应 1 MiB、音频 50 MiB，并校验 Worker 返回的任务编号满足 `[A-Za-z0-9_-]{1,128}`。后端暴露给前端的接口（均返回统一 `{code,message,data,requestId}` 包装；此处是 Spring 的包装，不是 Worker 的响应格式）：

| 方法与路径 | 用途 |
| --- | --- |
| `GET /api/v1/music/health` | 代理 Worker `/health`，返回 `{ready,message}` |
| `GET /api/v1/music/jobs?projectId=...` | 列出当前作品音乐任务 |
| `POST /api/v1/music/jobs` | 提交 `{projectId,prompt,lyrics,instrumental,duration}`，由 Spring 持久化并调用 Worker `POST /jobs` |
| `GET /api/v1/music/jobs/{id}?projectId=...` | 刷新状态；成功后由 Spring 回收 Worker 音频并入库 |

重试边界与 Worker 对齐：Spring `MusicWorkerClient` 只把网络异常、超时以及 Worker 的 503/408/429（即 Worker 标记的暂时故障，包含上游 5xx、408、429、网络超时/连接失败）视为可重试；查询/回收遇到暂时错误时保留原 Worker 任务编号和 RUNNING/COLLECTING 状态，等待下次刷新重试。Worker 返回的 422（错误地址、重定向、无效响应、鉴权配置等永久错误）、413（超限）、404（找不到）、409（任务状态冲突）以及无效请求 400 均按明确失败处理，不会让错误音频、重定向页面或超限内容冒充成功，也不应无限重试卡住作品。

## 启用新版工作台（打包与启动）

启用前按以下顺序完成，避免误用旧 jar：

1. 前置环境：JDK 21、Maven 3.9（以及项目现有 Node/Vite 等环境）。先停止旧工作台进程，避免继续占用端口或沿用旧后端。
2. 重新打包后端，并在新终端确认 jar 已更新：
   ```powershell
   cd D:\Code\Java_Code\video\backend
   mvn test package
   # 确认 backend\target\creator-workbench-0.2.0.jar 为本次新构建产物
   ```
3. 启动本机音乐 Worker（需要联启 ACE-Step 时加 `-StartAceStep`）：
   ```powershell
   cd D:\Code\Java_Code\video
   powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\start-ace-music.ps1
   ```
4. 新开一个终端设置 Worker 地址，再按原项目脚本启动新版工作台（例如 `scripts/start-local.ps1`，它使用刚构建的 jar）：
   ```powershell
   cd D:\Code\Java_Code\video
   $env:CREATOR_MUSIC_WORKER_URL = 'http://127.0.0.1:8197'
   powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\start-local.ps1
   ```
   `CREATOR_MUSIC_WORKER_URL` 为空时音乐功能禁用；不要在浏览器中传入或修改该地址。若不用首次启动脚本，也必须在启动新 jar 的同一终端保留该环境变量，并确认运行的是本次构建产物而不是旧 jar。
5. 打开工作台的“音乐工作台” (`/music`)；连接诊断确认显示就绪后再提交音乐任务。

## HTTP 合同

所有 Worker 响应均不套 `{data: ...}` 包装。除 `/health` 的就绪状态外，请求失败一律使用非 2xx HTTP 状态码和 `{"detail":"..."}`。错误码分类：

- **永久错误**：422（参数/业务之外的错误音频地址、重定向、上游无效响应/错误格式、鉴权配置错误、无效 MP3 等）；超限返回 413；找不到任务/上游 404 返回 404。
- **暂时故障（可重试）**：上游 5xx、408、429 以及网络超时、连接失败统一返回 503；提交请求不自动重试，由调用方按 Spring 策略保留任务再试。
- 其他 4xx：无效 JSON 400、请求体或上游响应超限 413、未就绪/失败任务取音频 409、非法任务编号 422。

任务编号即 ACE-Step 的 `task_id`（UUID），格式为 `[A-Za-z0-9_-]{1,128}`。

### GET /health

- 返回 `{"ready": boolean, "message": string}`。
- `ready=true` 当且仅当固定上游 `GET /health` 返回 HTTP 200、`code=200` 且 `data.status="ok"`。`models_initialized=false` 不会阻止 `ready=true`，消息会提示模型将在首个任务时加载。
- 上游超时、不可达、返回错误格式或非 2xx 时，本端点仍返回 HTTP 200，`ready=false`，`message` 给出简要原因；不会泄露密钥。

### POST /jobs

请求体必须是 JSON 对象，且只能包含以下四个字段（多余字段会被拒绝）：

| 字段 | 类型 | 规则 |
| --- | --- | --- |
| `prompt` | string | 必填，去除空白后非空，最长 1000 字符 |
| `lyrics` | string | 最长 3000 字符。`instrumental=false` 时必填且非纯空白；`instrumental=true` 时必须为空字符串 `""`（字段可省略；任何非空内容，包括纯空白，都会被拒绝） |
| `instrumental` | boolean | 必填。`true` 为纯音乐，`false` 为中文歌曲 |
| `duration` | int | 必填，10 至 180 的整数秒；拒绝浮点数、布尔值、字符串 |

请求体上限 64 KiB。成功返回 HTTP 200 和 `{"id":"<ACE-Step task_id>"}`；请求校验失败返回 400/413/422。上游暂时故障（5xx、408、429、网络超时/连接失败）返回 503；重定向、无效 JSON/响应格式、鉴权配置错误、无效任务编号等永久错误返回 422；上游 404 返回 404，上游 413 返回 413，上游其他 4xx 返回 422。

中文歌曲示例：

```json
{
  "prompt": "古风影视配乐，古筝与笛子，情绪由舒缓渐强",
  "lyrics": "山高水长，月色如霜",
  "instrumental": false,
  "duration": 30
}
```

纯音乐示例：

```json
{
  "prompt": "古风纯音乐，舒缓悠远，适合山间空镜",
  "lyrics": "",
  "instrumental": true,
  "duration": 45
}
```

Windows 下建议把上面的 JSON 保存为 UTF-8 文件（例如 `job.json`）后用 `curl.exe --data-binary` 提交，避免终端引号和中文编码问题：

```powershell
curl.exe -s -X POST http://127.0.0.1:8197/jobs -H "Content-Type: application/json" --data-binary "@job.json"
```

### GET /jobs/{id}

- `id` 必须匹配 `[A-Za-z0-9_-]{1,128}`，否则返回 422。
- 每次查询都会实时调用 ACE-Step `POST /query_result`，Worker 不缓存状态。
- 成功返回 HTTP 200 和 `{"status":"RUNNING"|"SUCCEEDED"|"FAILED","message":string}`：
  - ACE-Step 任务状态 `0` → `RUNNING`（`message="音乐生成中"`）；若结果为空列表则视为未知任务，返回 404。
  - 状态 `1` → `SUCCEEDED`（`message="音乐已生成"`）。
  - 状态 `2` → `FAILED`，`message` 取上游结果中的错误信息（去除控制字符并截断至 300 字符），否则为 `音乐生成失败`。
- 未知任务返回 404；上游暂时故障（5xx、408、429、网络超时/连接失败）返回 503；上游 404 返回 404、413（含结果超过 100 万字符）返回 413；重定向、无效 JSON/响应格式、重复条目、无效状态等永久错误返回 422。

### GET /jobs/{id}/audio

- 只有 `SUCCEEDED` 才可能返回音频：运行中或已失败返回 409；未知任务返回 404；`id` 非法返回 422。
- 成功返回 HTTP 200、`Content-Type: audio/mpeg` 和 ACE-Step 返回的原始 MP3 字节，不转码、不修改内容。
- 音频有效性校验：上游响应必须为 `audio/mpeg`（兼容 `audio/mp3`），内容非空、不超过 50 MiB（`50 * 1024 * 1024` 字节），且字节以 `ID3` 标签头或 MPEG 帧同步（`0xFF` 且第二字节高 3 位为 `111`）开头；缺失或错误 Content-Type、HTML/JSON/文本、空音频、无效 MP3 头一律返回 422，防止无效内容冒充成功。有效 ACE MP3（ID3 或帧同步）保持原样返回。
- 错误分类：音频引用地址非法/跨源/路径穿越/非 `.mp3` 或成功结果缺少唯一音频文件返回 422；音频重定向、非音频类型、空音频、无效 MP3 返回 422；超过 50 MiB（声明的 `Content-Length` 或流式累计字节数）返回 413；上游 404 返回 404、上游 413 返回 413；上游 5xx/408/429、网络超时/连接失败返回 503。每次下载都会重新查询任务结果，不缓存音频。

```powershell
curl.exe -s http://127.0.0.1:8197/jobs/<task_id>
curl.exe -s -o output.mp3 http://127.0.0.1:8197/jobs/<task_id>/audio
```

## 与 ACE-Step 1.5 的映射

依据 `D:/AI/ACE-Step-1.5/docs/zh/API.md` 及本机源码（`acestep/api_server.py`、`acestep/api/http/*`、`acestep/api/llm_generation_inputs.py`、`acestep/api/job_generation_setup.py`、`acestep/api/job_blocking_generation.py`、`acestep/api/query_result_service.py` 等）：

| Worker 调用 | 上游调用 | 说明 |
| --- | --- | --- |
| `POST /jobs` | `POST /release_task` | 发送 `prompt`、`lyrics`（纯音乐固定为空字符串）、`thinking: false`、`use_cot_caption: false`、`use_cot_language: false`、`vocal_language: "zh"`、`audio_format: "mp3"`、`audio_duration: duration`、`batch_size: 1`。 |
| `GET /jobs/{id}` | `POST /query_result` | 发送 `{"task_id_list":[id]}`，按精确 `task_id` 取唯一结果并解析整数 `status`；不信任响应中的其他任务条目。 |
| `GET /jobs/{id}/audio` | 先 `POST /query_result`，再 `GET /v1/audio?path=...` | 只从成功结果取唯一 `file` 引用，要求端点路径固定为 `/v1/audio`、只含一个 `path` 参数、路径以 `.mp3` 结尾且不含 `..`，然后重建为固定上游源上的 URL 再取回。 |

纯音乐与填词模式：

- ACE-Step 的 `/release_task` 请求模型没有单独的 `instrumental` 字段；服务端 `job_generation_setup.py` 通过 `is_instrumental(lyrics)` 推断纯音乐。空歌词、`[inst]`、`[instrumental]` 会按纯音乐处理。Worker 对 `instrumental=true` 发送 `lyrics=""`，从而走纯音乐模式；对 `instrumental=false` 要求非空歌词并原样转发，配合 `vocal_language=zh` 生成中文歌曲。Worker 端不再接收混合输入（纯音乐带非空歌词会在入队前被 422 拒绝）。
- 不发送 `sample_mode`、`sample_query`、`use_format`、`analysis_only`、`full_analysis_only`、`extract_codes_only` 等会自动调用 LM 的开关；这些字段上游默认均为关闭。

为什么默认不依赖 LM：

- `release_task_request_builder.py` 中请求默认 `thinking=false`，但 `use_cot_caption`/`use_cot_language` 默认 `true`；`llm_generation_inputs.py` 中 `require_llm = thinking or sample_mode or has_sample_query or use_format or full_analysis_only`，`want_llm = use_cot_caption or use_cot_language`。任一为真就可能调用 `ensure_llm_ready` 并按默认 `acestep-5Hz-lm-0.6B` / `vllm` 懒加载。Worker 显式把三项都置 `false`，因此 `require_llm` 与 `want_llm` 均为假，不触发 `ensure_llm_ready_for_request`（即 `ensure_llm_ready`），也不触发 LM 下载或初始化。
- `generate_music` 中实际使用 LM 还需 `llm_handler.llm_initialized`；在纯 DiT 进程中该值为假，所以 `use_lm=false`，继续由 DiT 生成音频。
- 上游源码在 `job_generation_setup.py` 中把 `use_cot_metas=not sample_mode` 写死为真，无法通过请求关闭；如果 ACE-Step 进程已经把 LM 初始化成功，生成阶段仍可能尝试用 LM 生成元数据。因此推荐用上文与联启脚本的 `--no-init` + `ACESTEP_INIT_LLM=false` 启动；若服务端已加载 LM，本 Worker 不保证其不会对元数据调用 LM。
- 本机只有 `acestep-5Hz-lm-1.7B`，不能用默认 `0.6B` 或 `vllm` 作为预期路径；脚本设置 `ACESTEP_LM_MODEL_PATH=acestep-5Hz-lm-1.7B`、`ACESTEP_LM_BACKEND=pt` 仅作防御，不启用 LM。

安全与解析约束：

- **禁止任意 URL**：请求体只有四个业务字段，没有 URL 字段；上游地址只能由管理员通过本机回环环境变量配置；`result.file` 若是绝对 URL，必须与固定上游同源（scheme/host/port 一致），否则拒绝，不会访问结果中给出的其他主机。脚本对 `-AceStepUrl`/环境变量先做回环校验再探测，模块启动时再次校验。
- **禁止重定向**：所有上游请求均设置 `follow_redirects=False`，并显式拒绝 3xx；音频引用只允许 `/v1/audio`，不跟随 `Location`。
- **固定源与重定向**：下载 URL 一律用配置的固定上游源重新拼接；`Accept-Encoding: identity` 获取原始字节，避免代理或压缩层干扰。脚本健康探测也设置禁止重定向（PowerShell `-MaximumRedirection 0`），任何 3xx 都按未就绪处理，不跟随到非本机目标。
- **上游响应上限**：JSON 响应最多 2 MiB；`result` 字符串最多 100 万字符；音频最多 50 MiB；请求体最多 64 KiB。
- **无隐式代理**：默认 `httpx.Client(trust_env=False)`，不读取 `HTTP_PROXY`/`HTTPS_PROXY` 等环境变量，避免本机请求被转发到外部代理。
- **超时**：连接 2 秒、健康检查 2 秒、提交/查询 4 秒、音频下载 15 秒，便于工作台默认 3/5/20 秒客户端超时前拿到结构化失败；不自动重试提交请求，避免重复生成。音频路径先查询再下载，最坏顺序等待仍在 Spring 20 秒超时内。
- **密钥**：仅从 `ACESTEP_API_KEY` 读取，作为 Bearer 头发送给上游；不进入 URL、请求体、错误消息或日志输出。
- **日志**：Worker 不记录请求体、歌词、提示词或音频内容；`python -m app.music_worker` 关闭访问日志。
- **无状态**：不写数据库、不写本地任务文件；只保留一个复用的 `httpx.Client` 连接池。

## 测试与验证

自动化测试主要使用 `httpx.MockTransport` 模拟 ACE-Step，不访问真实本机 8001/8197/7860、不启动模型推理、不下载模型、不调用付费服务、不访问数据库。PowerShell 相关测试只执行脚本语法、非回环参数拒绝路径、健康探测禁止重定向（临时回环重定向/目标假服务），以及使用临时假 ACE-Step 模块和随机回环端口的进程树清理/输出丢弃验证；这些临时假模块只响应 `/health`，不是真实 ACE-Step 或推理服务，测试后由测试自身兜底清理。运行：

```powershell
cd D:\Code\Java_Code\video\agent-runtime
.\.venv\Scripts\python.exe -m pytest tests/test_music_worker.py -q -p no:cacheprovider
.\.venv\Scripts\python.exe -m pytest tests/test_powershell_scripts.py -q -p no:cacheprovider
cd D:\Code\Java_Code\video
python scripts/validate_docs.py
```

已验证的场景包括：

- 中文歌曲与纯音乐四参数校验、边界长度/时长、缺字段、多余字段、非 JSON、超大请求体；
- 默认 DiT-only 请求参数：歌曲与纯音乐均发送 `thinking=false`、`use_cot_caption=false`、`use_cot_language=false`、`thinking` 不为真，不开启 `sample_mode`/`use_format`/`analysis_only`/`extract_codes_only`，发送 `vocal_language=zh`、`audio_format=mp3`、`batch_size=1` 与正确 `audio_duration`；
- 纯音乐发送空歌词（显式空串或省略字段），非纯音乐必须带非空歌词；
- `/health` 正常、模型延迟加载、上游不可达/超时/重定向/坏响应时的 `ready=false` 且保持 HTTP 200；
- 提交 → 运行中 → 成功 → 音频下载全流程，Bearer 密钥仅在环境变量设置时发送且不出现在 Worker 响应中；
- 失败任务 `FAILED` 消息、未知任务 404、非法任务编号 422、音频未就绪/失败 409 非 2xx；
- 永久/暂时错误码映射：错误地址、重定向、无效 JSON/响应格式、重复条目、无效状态、鉴权配置错误等永久错误返回 422；上游 404/413 返回 404/413；上游 5xx、408、429、网络连接失败/超时返回 503；JSON 响应超 2 MiB 与 result 超 100 万字符返回 413；
- 非固定源绝对地址、跨端口/跨协议、用户信息 URL、协议相对 URL、非 MP3 路径、`..` 路径、额外查询参数均返回 422 且不发起下载；
- 上游重定向不跟随且返回 422；音频缺失/错误 Content-Type、`application/octet-stream`、HTML/文本/非 MP3 字节、空音频返回 422；合法 ID3 与 MPEG 帧同步开头 MP3 保持原样返回；
- 50 MiB 上限的 `Content-Length` 提前拒绝、流式字节计数返回 413（测试中临时缩小上限验证边界）；
- 启动脚本对非回环 `-AceStepUrl` 在健康探测或进程启动前拒绝（Windows PowerShell）；
- 启动脚本健康探测禁止重定向（Windows PowerShell）：回环 302 不会访问 Location 目标，目标命中次数为 0，且真实 ACE 成功健康 JSON 仍被接受；
- 启动脚本进程树清理与输出保护（Windows PowerShell）：用临时假 ACE-Step 与真实 venv 启动器产生的父子进程验证 Worker 退出后仅本次脚本启动的进程树全部停止、API 端口关闭，同时预先存在、同命令行的另一个假实例保持存活且健康；假 API 写入 stdout/stderr 的敏感标记不出现在脚本输出中。

本轮结果：`test_music_worker.py` 145 项通过（含 3 个回环拒绝用例、1 个健康重定向禁止用例与 1 个临时假服务的进程树清理用例），`test_powershell_scripts.py` 2 项通过，`scripts/validate_docs.py` 通过。环境侧 AMD/CPU 实测与页面链路核对记录见上方“验证记录”；本套自动化仍是隔离模拟，不等于真实生成验收。

## 限制与未验证事项

- **真实推理与验收范围**：AMD 模块模式只验证了 8001/8197 健康检查可达；隔离 CPU 版本提交 10 秒任务时，在加载模型阶段因 `c10.dll` 退出且系统同期内存不足，未生成歌曲；使用模拟 ACE 与 2 秒测试音完成的是真实页面 → Spring → Worker → H2 入库与下载核对。中文歌曲咬字、纯音乐是否符合描述、时长、实际音质与速度、AMD 下 LM（如后续启用）显存/性能均未实测，不能据模拟测试或健康检查声称已可交付成片音乐；首次真实小样验收应在资源充足且获授权的环境单独进行。
- **LM 与纯 DiT**：Worker 固定发送 DiT-only 请求，不支持 `thinking`/CoT/样本生成/格式增强；推荐以 `ACESTEP_INIT_LLM=false` 启动。若外部 ACE-Step 已加载 LM，受上游 `use_cot_metas` 写死为真的实现影响，仍可能调用 LM 生成元数据；本 Worker 不控制 ACE-Step 进程内已初始化的模型。
- **ACE-Step 状态生命周期**：任务保存在 ACE-Step 进程内存中，ACE-Step 重启后丢失；Worker 无本地任务记录，重启 Worker 不会影响 ACE-Step 仍在内存中的任务。ACE-Step 默认清理/过期后，原 `id` 查询返回 404。
- **无取消、无幂等提交、无重试**：提交请求没有客户端幂等键；如果提交在 ACE-Step 已建任务后网络超时，Worker 无法找回那个未返回的 `task_id`。重新提交可能产生重复任务（本机免费但耗时）。不提供取消接口。
- **仅单首 MP3、固定中文**：固定 `batch_size=1`、`audio_format=mp3`、`vocal_language=zh`；不支持多首、WAV/FLAC、其他语言、参考音频、翻唱/重绘/分轨。`duration` 限制为 10–180 秒，窄于 ACE-Step 自身的 10–600 秒范围。
- **仅本机回环**：Worker 无应用层认证，仅供本机 Spring 工作台访问；不要绑定到 `0.0.0.0` 或暴露到公网。若需跨机部署，应另行设计认证、TLS 与出站策略，不在本适配器承诺范围内。
- **MP3 校验边界**：Worker 仅检查 Content-Type（`audio/mpeg`/`audio/mp3`）、非空、50 MiB 上限与 ID3/MPEG 帧同步头，并拒绝 HTML/JSON/空内容等无效音频；未解码验证完整 MP3 帧、时长、截断、听感或是否含人声，下游仍需项目媒体探测/评审流程核对。
- **脚本与安装**：`-StartAceStep` 只面向本机 Windows PowerShell，默认使用现有 `.venv-amd`；不安装依赖、不执行 `uv sync`、不下载权重、不修改 ACE-Step 或 `7860`。脚本重定向并丢弃 ACE-Step 原始输出，不保留日志，也不把日志尾部展示给用户，避免凭据、提示词或歌词经由日志泄漏；排查启动失败时请按文档手动在前台运行启动命令并注意不要粘贴敏感日志。正常/异常退出、失败或超时都会清理并验证自启动进程树；但若脚本进程本身被强制终止（如 `taskkill /F`），PowerShell `finally` 无法执行，仍可能留下 API 子进程，需要确认命令行含 `acestep.api_server` 且属于本次启动的根 PID 后人工清理，不要盲杀已有服务。ACE-Step 权重由其自身管理；脚本启动前只做本地目录存在性检查，不保证权重完整或与代码版本匹配。
- **共享区关联实现**：前端入口与 Spring 持久化/素材库流程由共享区其他改动提供；本轮只读核对其接口合同并更新本说明，没有修改 MiMo、节点或这些共享文件。
