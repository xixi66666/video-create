# 视频后期实际剪辑合成（N32 / N31 交接 → 本机 FFmpeg）

2026-12-16。本功能在作品工作台内提供「视频后期 · 实际剪辑合成」面板与 `/api/v1/video-post` 接口，把用户在 N32 精剪（优先）或 N31 粗剪实际交接的动态 V1 画面按原时间区间裁切、拼接为可预览的原件，并保存为作品新素材。它不替代 N37 人工验收，不会自动完成任何节点、通过拍板或发布。

## 范围与边界

- 时间线只取 `ReviewTimeline.from` 的结果，N32 存在时优先 N32，否则 N31；只使用其中 `active=true` 且 `trackId=V1` 的采用记录，按目标时间排序。
- 严格校验：采用必须有效、源区间与目标区间等长、目标时间线从 0 开始且完整连续（无缺口、无重叠）、每个 N27 镜头覆盖其目标区间；原件必须属于本作品且哈希与素材库/作品登记一致，经 ffprobe 实测视频长度足够；拒绝图片、非视频素材、静态意图（`motionIntent=STILL`）与静帧补时。已交接但随后被撤销/替换的 V1 记录不会被静默跳过，会明确提示重新交接后再合成。归属 N27 的纯角色/图片参考需求（无目标时间范围、无交接 V1、仅参考候选）不参与成片时间线，不阻塞真实镜头覆盖校验。
- 提交必须由人工勾选确认所选动态镜头存在主体、道具或环境可见运动（`motionConfirmed=true`）。
- 音频二选一：
  - **有声 MIMO**：只能选择当前作品中经过 `MimoTrackVerifier.requireCurrent(project, asset, sha256)` 校验的 MiMo 配音原轨（配音工作台保存的 `MiMo 配音 <runId>/combined.wav` 或逐句 `001.wav`）；可添加多条逐句音轨并按目标毫秒定位；整条音轨使用，定位后结束时间不得超过成片时长（否则会裁掉台词）；解码实测每条音轨时长并在面板显示；临时文件固定使用 `.wav` 后缀，避免工具按扩展名格式检查失败。
  - **无声 SILENT**：必须填写显式原因（如全片零对白），输出明确不含音轨。
  - 输出永远不混入镜头自带原声（包括 H3 生成声音）：FFmpeg 只映射所选 MiMo 音轨输入，未选有声时直接 `-an`。
- 基础输出：默认 24fps；竖屏 `384×640 → 360×640`（居中横向裁切 12px/侧），横屏 `768×448 → 768×432`（居中纵向裁切 8px/边）；其他比例输入按铺满目标后居中裁切。
- 选配增强（全部通过本机受信可执行文件与固定白名单参数，不接收用户路径、任意滤镜或 Shell 文本）：
  - **Video2X Real-ESRGAN**：`-p realesrgan --realesrgan-model <白名单模型> -s 4`（模型选项来自 `model.local` 白名单），执行后立即用 ffprobe 核对中间产物确为源片段的 4 倍宽高且时长一致，再在最终合成中缩放/裁切到 `1080×1920`（竖屏）或 `1920×1080`（横屏）。
  - **Video2X RIFE**：Video2X 6.x 使用 `-p rife --rife-model <白名单模型> -m 2`（帧率倍率参数为 `-m`/`--frame-rate-mul`，不是缩放 `-s`）补帧；完成后立即用 ffprobe 核对中间产物确为 48fps 且时长一致，才允许进入最终合成。未达到 48fps 直接失败，禁止由 FFmpeg `fps=48` 复制帧冒充成功。请求帧率必须为 48。
  - **FaceFusion EDTalk DirectML**：`headless-run -s <对白> -t <片段> -o <输出> --processors lip_syncer --lip-syncer-model <白名单模型> --execution-providers directml`（模型与 directml 执行提供程序来自 `model.local` 白名单）；仅允许单人已审核的单片段，且必须搭配一条从 0ms 开始的 MiMo 对白音轨，并显式确认接受本机实测。执行后核对输出有有效视频轨且时长与片段一致。执行顺序为“口型修正 → 超分 → 补帧 → 最后混回原对白”。
  - 选配工具默认关闭，必须在 `model.local` 的 `videoPost` 段显式启用并配置非空白名单模型；缺配置、缺白名单模型、缺可执行文件、执行超时、退出码非零、中间产物尺寸/帧率异常、无输出或超过 50MB 上限都会明确失败，绝不静默回退到未执行的分支或伪造成功。
  - FFmpeg/ffprobe 读取本机临时媒体时同时限制协议白名单 `file` 与解复用器白名单（仅 `mov,matroska,wav,mp3,ogg,flac,aac`），不读取网络 URL、播放列表或任意外部输入。工具就绪状态与错误信息会脱敏本机路径和命令原文，不把可执行文件路径返回浏览器。

## 持久化与任务

- 任务记录保存在作品 `productionTools.videoPost.jobs`，经 `WorkspaceService.updateProductionTools` 短暂加锁更新；创建时检查 `expectedVersion`，同一 `id`（`vpost_<uuid>`）相同参数重复提交幂等返回已有任务，不同参数复用编号返回 409。
- 长任务在后台单并发执行（超时由配置限制），不会长期占住工作区锁；轮询/重载页面可查看记录。
- 持久化短事务只做轻量交接指纹与数据库核对，不做 ffprobe/解码等耗时探测；在 `ADD_ASSET` 前重新比较交接版本（V1 采用、素材范围与镜头素材）、逐条重新核对所选 MiMo 音轨仍对应当前台词稿与选角（调用 `MimoTrackVerifier.requireCurrent`）。渲染期间被撤销、替换、改范围或脚本/选角/音轨变化时，明确失败并提示“成片属于旧版”，不把旧版成片登记为当前作品素材。
- 成片经 `MediaService.saveGeneratedVideo` 保存原件，并在同一事务中用 `WorkspaceCommand("ADD_ASSET")` 加入作品素材、同时写入任务成功状态、成片哈希/尺寸/帧率/时长与来源参数。素材 `videoPost` 字段记录任务编号、请求参数、实际采用片段、音轨定位、使用的工具与生成时间。
- 任务状态：`QUEUED → RUNNING → SUCCEEDED/FAILED`；服务重启后未完成任务在读取列表时标记为 `INTERRUPTED`，面板可用相同参数重新提交新任务。失败和中断保留原因，不产生素材。
- 不写节点产物、不标记完成、不自动通过 N37、不发布。素材仍需人工核对画面运动、口型与台词。

## 配置

基础 FFmpeg/ffprobe 沿用现有路径配置；选配工具开关、可执行文件覆盖与白名单模型只从项目根目录 `model.local` 的可选 `videoPost` 段读取，**缺省或 `enabled` 不为 `true` 时默认关闭**。`model.local` 不入库、不提交远端；真实密钥仍只走环境变量或本机凭据管理器。示例：

```json
{
  "videoPost": {
    "enabled": true,
    "video2x": {
      "enabled": true,
      "executable": "本机受信的 video2x 可执行文件路径或 PATH 中的命令名",
      "realesrganModels": ["realesrgan-plus"],
      "rifeModels": ["rife-v4.6"]
    },
    "facefusion": {
      "enabled": true,
      "executable": "本机受信的 facefusion 可执行文件路径或 PATH 中的命令名",
      "lipSyncerModels": ["edtalk_256"],
      "executionProviders": ["directml"]
    }
  }
}
```

- `videoPost.enabled`、各工具的 `enabled` 都必须显式为 `true`；白名单数组缺失、为空、含路径分隔符/`..` 或模型名不合法时工具不可用并显示中文原因。`facefusion.executionProviders` 只接受 `directml`。
- 可选的 `workbench.video-post.model-config` 可指定另一份隔离配置文件供测试使用，不读取或改写真实 `model.local`；测试只写临时配置文件。
- `executable` 可省略，省略时回退到下列原有本机配置/环境变量；无论来自哪里，具体路径与命令都不会出现在 `/readiness` 或错误消息中。

| 用途 | Spring 配置 | 环境变量 | 默认 |
| --- | --- | --- | --- |
| FFmpeg | `workbench.video-post.ffmpeg` | `CREATOR_FFMPEG_PATH` | `ffmpeg` |
| FFprobe | `workbench.video-post.ffprobe` | `CREATOR_FFPROBE_PATH` | `ffprobe` |
| Video2X 可执行文件回退值 | `workbench.video-post.video2x` | `CREATOR_VIDEO2X_PATH` | `video2x`（仍须 `model.local` 启用） |
| FaceFusion 可执行文件回退值 | `workbench.video-post.facefusion` | `CREATOR_FACEFUSION_PATH` | `facefusion`（仍须 `model.local` 启用） |
| 合成长任务超时（秒） | `workbench.video-post.render-timeout-seconds` | — | `1800` |
| 增强工具超时（秒） | `workbench.video-post.tool-timeout-seconds` | — | `900` |

工具只从本机受信可执行文件解析（绝对/相对路径需存在；裸名在 `PATH` 查找），不下载权重、不安装外部程序、不访问网络。`GET /api/v1/video-post/readiness` 返回每个工具的开关、可用状态、白名单模型选项、失败原因与需实测提示（不含本机路径/命令原文）。就绪只说明配置与可执行文件齐备，不代表权重和实际效果已验证。正式作品继续使用远端 MySQL 数据库与数据库原件存储，不回落本地/浏览器。

## 接口

统一响应 `{code,message,data,requestId}`；错误使用 400/404/409/413/503/504。

| 方法与路径 | 用途 |
| --- | --- |
| `GET /api/v1/video-post/readiness` | 工具开关、可用状态、默认帧率、50MB 上限与规则 |
| `GET /api/v1/video-post/plan?projectId=...` | 当前作品的 V1 时间线校验结果/错误、作品音频原件选项及实测时长 |
| `GET /api/v1/video-post/jobs?projectId=...` | 作品最近合成任务（含参数、状态、失败原因、成片引用） |
| `POST /api/v1/video-post/jobs` | 创建持久合成任务（幂等，带 `expectedVersion`） |

创建请求示例：

```json
{
  "id": "vpost_00000000-0000-4000-8000-000000000001",
  "projectId": "your_project",
  "expectedVersion": 42,
  "motionConfirmed": true,
  "orientation": "PORTRAIT",
  "fps": 24,
  "enhance": {
    "realesrgan": false,
    "rife": false,
    "facefusion": false,
    "facefusionConfirmed": false
  },
  "audio": {
    "mode": "MIMO",
    "silentReason": "",
    "tracks": [
      {"assetId": "asset_mimo_1", "sha256": "64位小写SHA-256", "targetStartMs": 100},
      {"assetId": "asset_mimo_2", "sha256": "64位小写SHA-256", "targetStartMs": 2100}
    ]
  }
}
```

无声时使用 `"mode":"SILENT"`、非空 `"silentReason"` 且 `"tracks":[]`。启用 `rife` 时 `fps` 必须为 `48`；不启用 RIFE 时只能为 `24`。

## 面板接入

`frontend/src/components/VideoPostPanel.vue` 仅接收 `projectId: string`，内部使用 `useWorkbench` 读取当前作品与版本。作品切换通过请求代次隔离，清理表单、待确认任务与已加载计划；面板列出本作品工具状态、时间线片段与错误、可选的 MiMo 音轨（显示来源、哈希前缀与实测时长），支持逐句多轨按毫秒定位、横竖屏、选配增强开关、人工运动确认、失败/中断任务重新提交，展示合成成片并提示需人工核对。提交遇到网络结果未知时保留任务编号可按原编号重试，后端幂等去重。

## 验证

本机使用真实 FFmpeg/ffprobe 在隔离临时目录生成动态测试源（testsrc2 视频含源音轨）验证：

```powershell
# 前端领域测试
cd frontend
node --experimental-strip-types --test tests/video-post.test.ts

# 后端定向测试
cd ..\backend
$env:JAVA_HOME='D:/Code/Java_Code/a-stock-agent/.tools/jdk-21'
$env:Path="$env:JAVA_HOME/bin;D:/Code/Java_Code/a-stock-agent/.tools/apache-maven-3.9.11/bin;$env:Path"
mvn -o "-Dtest=VideoPostServiceTest,VideoPostToolsTest" test
```

测试覆盖与结果（2026-12-16 本机隔离 H2 + 临时素材目录，真实 FFmpeg 8.1.1/ffprobe）：

- 后端 `VideoPostServiceTest`、`VideoPostToolsTest` 共 11 项通过：竖屏无声裁切/裁边/移除源音轨/保留 N32 优先/事务持久化/幂等与版本冲突；横屏多轨 MiMo 毫秒定位、时长不裁台词、输出 768×432/24fps/含音轨且静音 MiMo 轨时成片不混入源视频响亮原声；拒绝实测长度不足、静态意图与图片、素材缺失、缺口、已交接 V1 被撤销、无对白原因缺失、未确认运动、越界台词、`MimoTrackVerifier` 拒绝伪配音/过期音轨、缺 Video2X/FaceFusion 工具、工具开关与固定滤镜参数；验证 N27 纯角色参考图片需求不阻塞合成；并以真实渲染模拟渲染期间撤销交接、以及持久化前配音台词/选角变化，确认任务明确失败为旧版且不登记作品素材。还验证 `model.local` 可选 `videoPost` 默认关闭、白名单模型缺失/非法不可用、RIFE `-m 2` 与 Real-ESRGAN `-s 4`、FaceFusion `-s -t -o`、FFmpeg/ffprobe 协议与解复用器白名单，以及就绪/错误信息不含本机路径或命令原文。Real-ESRGAN 4 倍尺寸与 RIFE 48fps 中间产物校验已在执行路径中实现，但本机未运行真实 Video2X/FaceFusion 权重，选配执行与异常分支仅由配置/参数测试和代码路径覆盖，不宣称已实机验证。
- 前端 `tests/video-post.test.ts` 5 项通过：无声显式原因、运动确认、MiMo 哈希与时长、逐句多轨毫秒定位与越界裁台词、选配不可用/未确认/FaceFusion 单片段单轨 0ms 约束、无效时间线与任务编号格式。
- 选配 Video2X 与 FaceFusion 未在本机安装真实权重，不调用真实模型，因此只验证缺工具明确失败、开关与参数约束，不宣称真实超分/补帧/口型效果已验收。FaceFusion 与 RIFE 的真实效果需在准备工具与权重的主机上用单人对照片段实测后再交付。
