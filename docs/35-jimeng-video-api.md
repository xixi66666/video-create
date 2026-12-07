# 即梦视频 API 接入

在作品的 N27 或 N29 打开「画面抽卡」，新建视频候选批次，生成方式可选择在本机配置的云端模型。第一款接入的是火山引擎即梦视频 3.0 Pro SP，支持用文字或一张首帧生成 5 秒或 10 秒的 MP4。候选回到原批次，选中片段后再交给剪辑。需要配音时继续在 MiMo 工作台制作和核对音轨。[即梦 SP 接口文档](https://docs.volcengine.com/docs/jimeng-ai/jimeng-ai-video-generation-30-pro-interface-documentation-sp?lang=zh)

## 配置和启动

1. 在火山引擎确认账号已开通 SP 服务，并准备可访问该服务的 AK/SK。将示例的 `media` 段合并进项目根目录的 `model.local`，核对服务标识后将该模型的 `enabled` 改为 `true`。SP 的服务标识为 `ti2v_v30_pro_jimeng`，普通版接口已标记为下线中。 [配置示例](../examples/media-models.example.json) · [普通版接口状态](https://docs.volcengine.com/docs/jimeng-ai/jimeng-ai-video-generation-30-pro-interface-documentation?lang=zh)
2. 按自己的服务合同填写 `maxCentsPerSecond`。示例里的 100 是每秒预留 100 分的配置演示。结果下载使用 HTTPS，只允许 `outputDomains` 中的域名及其子域名。示例列出北京公网 TOS 域名，启用时按供应商返回的下载域名核对。 [火山引擎 TOS 访问域名](https://docs.volcengine.com/docs/torch-object-storage/regions-and-endpoints?lang=zh)
3. 备份并启动更新后的后端。MySQL 初始化脚本会补建 `creator_media_worker_job`，保存工作台任务和供应商任务的对应关系。Worker 使用 `model.local` 的 `voice.database` 连接到同一个库。也可在 Worker 进程完整提供 `CREATOR_VOICE_DB_HOST`、`CREATOR_VOICE_DB_PORT`、`CREATOR_VOICE_DB_NAME`、`CREATOR_VOICE_DB_USER`、`CREATOR_VOICE_DB_PASSWORD`，以及可选的 `CREATOR_VOICE_DB_SSL_CA`。工作台需能运行 `ffprobe`，可用 `CREATOR_FFPROBE_PATH` 指定。 [工作区存储说明](30-workspace-storage.md)
4. 在 Worker 的终端用环境变量提供 AK/SK，变量名称对应配置的 `credentialRef`。工作台和 Worker 进程共用一个私有的 `CREATOR_MEDIA_EXECUTOR_TOKEN`。保持默认关闭，准备调用时再设置以下开关。Worker 和工作台可以分开启动。

在项目根目录运行媒体 Worker。它使用已有的 Python 运行时依赖。

```powershell
# 本进程预先注入 CREATOR_MEDIA_EXECUTOR_TOKEN 和模型的 AK/SK 环境变量。
$env:CREATOR_ENABLE_LIVE_MEDIA = 'true'
.\agent-runtime\.venv\Scripts\python.exe -m uvicorn app.media_worker:app --app-dir agent-runtime --host 127.0.0.1 --port 8092 --no-access-log
```

在工作台的终端连接该 Worker。若工作台已启动，重启后读取连接设置。

```powershell
# 本进程预先注入相同的 CREATOR_MEDIA_EXECUTOR_TOKEN。
$env:CREATOR_MEDIA_EXECUTOR_URL = 'http://127.0.0.1:8092'
$env:CREATOR_MEDIA_EXECUTOR_ENABLED = 'true'
.\scripts\start-local.ps1
```

Worker 的就绪检查核对本机模型配置、凭据是否存在和任务库是否可访问。向供应商提交时才验证账号权限。改动 `model.local` 后重启 Worker，既有批次会核对原模型标识和协议。

## 生成和回收

1. 在视频批次里选 API 模型，填动态镜头的提示词。直接文生视频时选择画幅。选择本作品已登记的首帧图片时，画幅随原图。即梦首帧限制为 PNG 或 JPEG、4.7 MB 以内、短边至少 320 像素、长边不超过 4096 像素、长短边比例不超过 3。供应商会检查尺寸。分镜正文和补充提示词合计最多 800 字。
2. 填批次预算。确认将提示词和所选首帧发给供应商后，单次提交一条候选。工作台和 Worker 都检查预留是否达到所填时长的上限。候选上的「预留」表示供应商账单待核，预算内保留这笔额度。
3. 生成完成后，工作台通过 Worker 回收原件，测量视频轨时长、计算 SHA-256，并将原件、候选和任务状态一次提交到作品库。单文件最多 50 MB。进入候选区后可以预览并选用区间。
4. 排队的任务可以取消。提交后可用原任务查询进度。回收失败时用「查询原任务」重试回收。供应商受理前后断线且未取得供应商编号时显示受理未知，系统保留原任务与预留，避免再次计费。原任务或下载链接过期时可能需要在供应商端核对。

## 接入结构

`model.local` 保存 API 模型档案，批次保存公开模型标识。媒体 Worker 按 `protocol` 选择适配器。即梦适配器负责 AK/SK 签名、供应商任务查询和原件下载。工作台通过媒体协议收取原件。以后接其他 API 时，可在 Worker 新增适配器及对应的模型档案。 [媒体 Worker 协议](../specs/media-worker.openapi.json) · [火山引擎 OpenAPI 签名机制](https://docs.volcengine.com/docs/cp/signature-mechanism?lang=zh)

本轮通过模拟服务验证调用和回收。实际账号权限、SP 的账单和云端生成效果需在获准后联调。
