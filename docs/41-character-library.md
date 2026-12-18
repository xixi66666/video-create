# 智能个人素材库：搜索与授权直链提取

本文件说明第三批「智能个人素材库」在当前 Python 运行时中的实现范围、开关配置、授权记录和限制。前端组件、工作台后端代理及正式环境的真实下载与 MySQL 入库联调由总控继续验证；这里只描述已经实现并经过离线 mock 测试的后端行为，不代表真实外部服务或正式数据库已完成实测。

## 当前能力

运行时继续通过现有 `POST /api/v1/speech/voice`（内部 `/voice/action`）接收动作，新增两个动作，不改变原有手工入口：

| 动作 | 请求字段 | 返回 | 说明 |
| --- | --- | --- | --- |
| `character_search` | `query`（1–300 字）、`kind`（`voice` 或 `portrait`）、`confirmed: true` | `{results: [{title, url, snippet}], note}` | 只返回未核验候选线索；不下载、不读取候选页面。 |
| `character_extract` | `role`、`source`、`rightsNote`、`voiceAllowed: true`，可选 `start`、`seconds`、`clean` | 与 `extract` 相同结构的任务 `{id, role, status, message}` | 仅下载允许列表内的公开 HTTPS 自包含音视频直链，经校验后走现有上传提取和 MySQL 声音入库。 |

### 搜索

- 复用 `research_tools` 的可信搜索实现，要求 `CREATOR_RESEARCH_ENABLED=true` 且研究工具已正确配置允许主机与搜索服务。
- 必须由用户显式确认（`confirmed` 严格为布尔 `true`）；缺少确认或类型不符会被拒绝，且不会请求搜索服务。
- 不调用付费搜索提供方：当 `CREATOR_RESEARCH_PROVIDER=deepseek` 时直接拒绝，不访问 DeepSeek 端点，也不读取或使用 `DEEPSEEK_API_KEY`。
- 搜索结果只作候选：过滤脚本、文件、凭据、IP、本机/内网域名、非标准端口、片段、反斜杠和控制字符等危险 URL，并按规范化 URL 去重；其中普通网页仍只是线索，不能被默认下载。
- 返回的 `note` 提醒结果未经核验、不会自动下载，只有允许列表内的公开 HTTPS 音视频直链可在确认授权后提取。

### 授权直链提取

- 需要同时满足：
  - 角色 ID 合法且尚未存在于声音角色库；
  - `voiceAllowed` 严格为 `true` 且 `rightsNote` 为 1–1000 字的有效授权说明；
  - 已配置远端声音数据库（`voice_database.enabled()` 为真），无库时明确拒绝，不退回本地角色目录；
  - 已显式开启下载开关和下载主机白名单；
  - `source` 是通过校验的公开 HTTPS 音视频直链，且不存在播放列表扩展名。
- 下载只使用允许列表内的精确主机名，复用 `research_tools` 的公有地址检查与固定 IP HTTPS 连接（带原域名 SNI 和证书校验）；不跟随重定向，不发送或接受压缩响应。
- 响应必须直接是音视频：校验 `Content-Type`、`Content-Length`、流式字节上限（20 MB）、首部魔数及整体超时（60 秒）；拒绝 HTML、XML/MPD、M3U/M3U8/PLS/XSPF 等播放列表或流媒体清单，拒绝非音视频魔数和声明长度不一致。
- 下载到内存并通过魔数验证后，写入任务临时目录的 `upload.media`，把本地临时文件路径交给现有 `voicelib` 上传提取流程；**不会把来源 URL 传给 `yt-dlp` 或其他下载器**，也不会解析播放列表。
- 提取成功且远端声音库存启用时，通过现有 `voice_database.import_role` 将角色、候选音频和授权清单在同一事务中写入 `voice_character` / `voice_audio`；入库失败时任务失败，不保留半成品角色记录，错误信息使用安全文案。
- 时间参数仅作用于 `character_extract`：起点 `0 ≤ start < 86400` 秒，处理时长 `10 ≤ seconds ≤ 86400` 秒，且 `start + seconds ≤ 86400`；拒绝 `NaN`、`±Infinity`、布尔值、非数字和越界值。

## 环境开关

仅通过进程环境变量或本机凭据管理器提供配置，不要把真实密钥写入源码、文档、日志或配置文件。

| 变量 | 作用 |
| --- | --- |
| `CREATOR_RESEARCH_ENABLED=true` | 允许搜索；默认关闭。 |
| `CREATOR_RESEARCH_ALLOWED_HOSTS` | 可信搜索服务及研究页面的精确主机名，逗号分隔。 |
| `CREATOR_RESEARCH_SEARCH_URL` | 部署者配置的可信搜索服务地址（不接受查询参数）；与 `CREATOR_RESEARCH_PROVIDER=deepseek` 互斥，素材库搜索会拒绝付费提供方。 |
| `CREATOR_CHARACTER_DOWNLOAD_ENABLED=true` | 授权直链下载的独立开关；默认关闭。 |
| `CREATOR_CHARACTER_DOWNLOAD_ALLOWED_HOSTS` | 允许下载的精确主机名，逗号分隔（例如 `media.example`）；必须显式配置。 |
| `CREATOR_VOICE_DB_*` | 现有远端声音数据库配置，由正式启动流程或环境变量提供；缺失时 `character_extract` 返回 503。 |

示例（占位主机名，不是可直接使用的真实地址）：

```powershell
$env:CREATOR_RESEARCH_ENABLED = 'true'
$env:CREATOR_RESEARCH_ALLOWED_HOSTS = 'search.example'
$env:CREATOR_RESEARCH_SEARCH_URL = 'https://search.example/find'
$env:CREATOR_CHARACTER_DOWNLOAD_ENABLED = 'true'
$env:CREATOR_CHARACTER_DOWNLOAD_ALLOWED_HOSTS = 'media.example'
```

## 授权记录

`character_extract` 在下载完成、提取成功后，写入数据库前会更新临时角色目录的 `manifest.json`，再由现有 `voice_database.import_role` 与音频一起提交：

| 字段 | 内容 |
| --- | --- |
| `source` | `{"url": "https://host/path"}`：仅保留来源主机和路径，不保留 query、fragment、登录凭据或本机临时文件路径。 |
| `rightsNote` | 规范化后的用途授权说明。 |
| `voiceAllowed` | `true`，表示已确认允许用于声音角色。 |
| `authorizedAt` | 接收提取请求时的 UTC 授权时间，格式 `YYYY-MM-DDTHH:MM:SSZ`。 |
| `originalSha256` | 下载并通过魔数校验的原始音视频二进制 SHA-256。 |

原有的 `character_id`、`clips`、`separator` 等字段保持不变。该清单存入 `voice_character.manifest_json`，与 `voice_audio` 的写入处于既有事务内；入库失败会回滚并让任务显示失败，任务错误信息不包含来源 query、授权说明正文、数据库凭据或 API 密钥。

下载、提取子进程会剔除不需要的凭据类环境变量：数据库连接配置、运行时令牌、包含 `API_KEY`/`APIKEY`/`SECRET`/`TOKEN`/`PASSWORD`/`PASSWD`/`ACCESS_KEY` 或 `_KEY` 后缀的变量都不传入；只有 `speak` 动作保留 `MIMO_API_KEY`。整个流程不写日志，返回给操作者的错误均为固定安全文案或既有安全错误。

## 操作步骤

1. 配置远端声音数据库和本次需要的搜索、下载开关及精确主机白名单；不要提交真实凭据。
2. 在素材库选择声音或肖像来源，输入关键词并确认主动发起搜索；查看候选列表并自行核实页面、来源和权利。
3. 只有当来源是下载允许列表内的公开 HTTPS 自包含音视频直链且已取得声音使用授权时，填写角色 ID、权利说明并确认 `voiceAllowed` 后调用提取；其他网页请人工取得合法素材后使用原有本地上传流程。
4. 轮询任务直到完成或失败；成功后角色和音频（含授权来源记录）已写入远端声音库，失败时按错误提示修正配置或更换素材，不会留下半成品角色。

## 限制与未实测项

- 本阶段只实现声音角色的授权直链提取；`portrait` 搜索只返回候选线索，不包含肖像图片下载、提取或入库。肖像档案及前端联动由其他模块负责。
- 权利说明是用户声明，系统只校验必填、格式和授权确认，不核验授权真实性或法律效力；使用前仍需人工保存授权依据。
- 不支持播放列表、流媒体清单、重定向、压缩响应、DRM 或任意网页解析；只接受白名单主机直接返回的自包含音视频，单文件上限 20 MB，整体下载超时 60 秒。
- 原有手工上传/手工链接 `extract` 入口保持原行为，本文件的下载与时间范围限制只约束新增的 `character_extract`。
- 已通过离线 mock 测试验证：禁用、显式确认、付费提供方拦截、危险 URL 过滤去重、授权与时间校验、重定向/大小/魔数/超时/私网拒绝、来源清单落库交接及入库失败处理。未实测：真实公网 HTTPS 下载链路与出口策略、真实 MySQL 事务与凭据、ffmpeg/Demucs 实际提取环境、前端组件和后端代理的最终构建及浏览器联调；这些需由总控在隔离环境验证。
- 测试命令：`agent-runtime/.venv/Scripts/python.exe -m pytest -p no:cacheprovider tests/test_character_sources.py tests/test_voice_rename.py tests/test_voice_dubbing.py`。
