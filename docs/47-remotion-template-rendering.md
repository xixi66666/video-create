# Remotion 模板渲染（N33 / N34）

2026-12-21。本功能把 Remotion 作为**本机固定模板渲染器**接入工作台，用于 N33 制作字幕与 N34 制作说明画面中的模板化动态包装素材。它与 N27/N29 的动态镜头生产不同：H3、ComfyUI、实拍和录屏负责主体/辅助镜头，Remotion 负责字幕文字动画、标题卡、数据卡片和要点清单等程序化图文，输出为 MP4 素材后再由 N31/N32 时间线采用。

## 1. 范围与边界

- 入口固定在作品 N33 / N34 节点编辑区；工具与环境页读取 `/api/v1/remotion/readiness` 显示真实状态。
- 只渲染 `model.local` 白名单和模板工程 `templates.json` 同时登记的模板；浏览器只能提交模板编号与符合 Schema 的参数。
- 模板由管理员维护并随仓库固定版本；工作台不执行浏览器、Agent 或用户上传的任意 React 代码、命令、路径或 Shell 片段。
- 输出固定为 MP4（H.264、无音轨），单文件不超过 50MB；渲染后经 ffprobe 校验分辨率、帧率与时长才入库。
- 成功只表示素材已保存到作品素材并记录来源；**不会自动完成 N33/N34，不会自动通过 N37，也不会发布**。
- 首版只支持文本、数字、枚举、布尔参数，不含图片/音频/视频输入素材，也不含透明通道、字幕时间轴自动对齐或远程 Worker；这些需求走手工导入或后续扩展。
- Remotion 不可用、模板缺失、参数错误、渲染失败或超时都会明确失败；不静默回退、不伪造成功，保留手工制作后上传入口。
- 模板内必须有主体、文字或图形的可见运动（入场、滚动、进度、转场等），不得用静态画面或定格帧补时。

## 2. 模板工程与安装

模板工程位于 `integrations/remotion/`，固定 `remotion@4.0.550`、`@remotion/cli@4.0.550`、React 19.3.1 与 Node.js 22.6+。依赖、无头浏览器缓存与渲染产物不提交仓库。

```powershell
cd integrations\remotion
npm ci
npm run studio
npm run render:data-card
.\integrations\remotion\check.ps1
```

首批模板：

| 模板 ID | Composition | 画幅/帧率/时长 | 参数 | 用途 |
| --- | --- | --- | --- | --- |
| `title-card` | `TitleCard` | 1080×1920 · 30fps · 90 帧 | `kicker`、`title`、`subtitle`、`accent` | 开场标题、章节卡 |
| `data-card` | `DataCard` | 1080×1920 · 30fps · 120 帧 | `eyebrow`、`value`、`unit`、`title`、`note`、`accent` | 关键数字、说明画面 |
| `key-points` | `KeyPoints` | 1080×1920 · 30fps · 150 帧 | `title`、`point1`、`point2`、`point3`、`accent` | 三条要点、步骤清单 |

`templates.json` 字段：

- `id`：模板编号（小写字母、数字、连字符，最长 64）
- `name`、`description`、`revision`、`compositionId`
- `width`、`height`、`fps`、`durationInFrames`
- `params`：参数 Schema 数组；每项含 `key`、`label`、`type`（`text|number|enum|boolean`）、`required`、`default`，以及文本的 `maxLength`/`multiline`、数字的 `min`/`max`、枚举的 `options`

新增模板需同时修改 `src/Root.jsx` 注册 Composition、`templates.json` 声明 Schema，并在 `model.local` 的 `templates` 白名单加入编号；只改其中一处会按缺失/无效模板报告。

## 3. 配置

在项目根目录 `model.local` 增加 `remotion` 段（不入库、不提交远端；不包含密钥）：

```json
{
  "remotion": {
    "enabled": true,
    "nodeExecutable": "node",
    "projectDir": "integrations/remotion",
    "entry": "src/index.jsx",
    "workDir": ".cache/remotion-work",
    "templates": ["title-card", "data-card", "key-points"],
    "timeoutSeconds": 300,
    "maxOutputBytes": 52428800
  }
}
```

- `enabled` 缺省或不为 `true` 时 Remotion 默认关闭，状态为「未配置」。
- `projectDir`、`entry`、`manifest`（默认 `templates.json`）相对 `model.local` 所在目录解析；`workDir` 应使用正常可写的本地目录，不要指向系统临时目录。
- `chromeExecutable` 可选；省略时由 Remotion 自行准备无头浏览器。首次渲染需要本机可运行 Node 与无头浏览器，并已安装 `integrations/remotion` 依赖。
- 子进程只保留必要环境变量，`TEMP/TMP/TMPDIR` 固定到当前任务临时目录；不继承模型密钥或其他凭据。
- 可选测试覆盖配置 `workbench.remotion.model-config` 指向隔离文件，不读取真实 `model.local`。

## 4. 接口

统一响应 `{code,message,data,requestId}`；错误使用 400/404/409/413/503/504。

| 方法 | 地址 | 用途 |
| --- | --- | --- |
| GET | `/api/v1/remotion/readiness` | 开关、可用状态、缺失原因、模板与参数 Schema、版本信息；不含本机路径 |
| GET | `/api/v1/remotion/jobs?projectId=...` | 当前作品最近渲染任务；读取时把中断任务标为 `INTERRUPTED` |
| POST | `/api/v1/remotion/jobs` | 创建持久渲染任务；带 `expectedVersion`，同编号同请求幂等，不同请求 409 |

创建请求示例：

```json
{
  "id": "rem_00000000-0000-0000-0000-000000000000",
  "projectId": "your_project",
  "expectedVersion": 42,
  "nodeId": "N34",
  "templateId": "data-card",
  "params": {"eyebrow": "关键数据", "value": "42", "title": "完播率提升", "accent": "amber"}
}
```

- `nodeId` 只允许 `N33` / `N34`。
- `params` 缺失字段使用模板默认值；未知字段、类型错误、超出长度/范围、非枚举值、必填为空均返回 400。
- 服务端固定生成 Node + Remotion CLI 命令：`render <entry> <compositionId> <output> --props=<props.json> --codec=h264 --concurrency=1 --overwrite --log=error`；不接受浏览器传入命令或路径。

## 5. 任务、持久化与素材

- 任务记录保存在作品 `productionTools.remotion.jobs`（最多 200 条），与工作区共用锁和版本号 CAS。
- 单并发执行；排队或运行中可等待完成，失败/中断保留原因；服务重启后遗留任务读取时标为 `INTERRUPTED`。
- 成功后经 `MediaService.saveGeneratedVideo` 写入数据库原件，并在同一事务中 `ADD_ASSET`；素材记录 `remotion` 来源：任务 ID、节点、模板 ID/名称/版本、Composition、参数快照、宽高、帧率、时长、渲染器与生成时间。
- 素材名 `Remotion-<templateId>-<jobId>.mp4`，来源显示「Remotion 模板渲染 · 模板名 v版本」，可在素材库预览并用于 N31/N32 时间线交接。
- 任务状态：`QUEUED → RUNNING → SUCCEEDED / FAILED`，另有 `INTERRUPTED`。

## 6. 界面

- **工具与环境页**：Remotion 卡片读取 `/api/v1/remotion/readiness`，显示「本机可用 / 未配置 / 未就绪 / 检测失败」及模板数量、版本或缺失原因；可点「重新检测」。
- **N33 制作字幕 / N34 制作说明画面**：节点编辑区出现「Remotion 模板渲染」面板，包含模板选择、Schema 表单、渲染按钮、任务记录、结果预览和打开原件；提交中/失败/重试保留明确状态。
- **作品素材库**：渲染结果作为普通视频素材出现，带 Remotion 来源与参数快照，可追溯、可重新渲染。
- 模板不可用时不显示虚假渲染按钮；手工制作后上传仍可完成节点。

## 7. 安全与失败处理

- 模板目录、入口、CLI 和模板编号均来自管理员配置；`entry` 与 `manifest` 必须位于模板工程内，拒绝路径穿越。
- 参数严格按 Schema 校验并生成规范化 JSON；文本限制长度、控制字符与换行规则，数字检查有限值与范围，枚举只接受登记选项。
- 子进程直接 `ProcessBuilder` 启动，不经 Shell；超时会结束进程树并返回 504。
- 输出必须存在、非空、不超过配置大小与 50MB 硬上限，并通过 ffprobe 校验分辨率、帧率、时长；异常时删除临时目录，不登记素材。
- 状态与错误信息脱敏，不返回本机路径、命令原文或子进程完整日志；渲染失败只保留有限摘要。

## 8. 验证与未交付项

2026-12-21 已验证：

- 后端 `RemotionTemplatesTest` 6 项：默认关闭、白名单过滤、Schema 参数校验、未知字段/长度/范围/枚举/换行、缺失模板与重复参数拒绝、UTF-8 BOM 配置兼容、不泄露本机路径。
- 后端 `RemotionServiceTest` 5 项：就绪规则、N33/N34 限制、参数校验、幂等、409 冲突、素材与 `remotion` 溯源入库、节点不自动完成、渲染失败不产生素材、不可用返回 503。
- 后端 `RemotionRendererTest` 1 项实机：本机 Node + Remotion 4.0.550 + FFprobe 真实渲染 `title-card`，校验 MP4、1080×1920、30fps、3 秒与大小。
- 后端 `RemotionIntegrationTest` 1 项实机：真实调用 `RemotionService` 渲染 `data-card`，经 `MediaService` 入库并核对 SHA-256、字节与 `remotion` 参数来源。
- `title-card`、`data-card`、`key-points` 三个模板均已实际渲染出 1080×1920、30fps、对应时长的 MP4。
- 后端 `mvn test` 全量通过；前端 `npm test` 269 项通过（含 `remotion.test.ts` 2 项）；`npm run build` 通过。
- 隔离联合浏览器测试 `workbench.spec.ts` 通过：工具与环境页 Remotion 状态与重新检测、N34/N33 Remotion 面板模板表单、请求参数与任务记录。
- `python scripts/validate_docs.py` 通过。

未交付：图片/音频/视频输入素材、透明通道叠加、N33 字幕与 N28/N32 时间轴自动对齐、批量渲染队列、远程媒体 Worker 适配、模板在线编辑/上传。以上能力不得描述为已运行。
