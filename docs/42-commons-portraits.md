# Wikimedia Commons 公开肖像候选与受限取图

更新：2026-12-18。本文件说明第四阶段「人物视觉素材智能化」中由运行时（C）负责的 Wikimedia Commons 肖像搜索与只读取图实现。前端入口、`store.addAsset` 导入、肖像档案联动及窄屏展示由工作台（B）和总控继续验证；本文只陈述已经实现并通过离线 mock 测试与一次真实只读联网验证的运行时行为，不代表浏览器联调或正式作品入库已完成。

## 接口

继续使用现有 `POST /api/v1/speech/voice`（运行时内部 `/voice/action`），不改变原有搜索入口和无 `provider` 时的研究工具搜索：

| 动作 | 请求字段 | 返回 | 说明 |
| --- | --- | --- | --- |
| `character_search` | `query`（1–300 字）、`kind: "portrait"`、`confirmed: true`、`provider: "commons"` | `{results: [{title, url, snippet, pageId, license, author}], note}` | 匿名公开搜索 Wikimedia Commons 文件；只返回符合许可、类型、大小和像素限制的候选。 |
| `portrait_fetch` | `pageId`（正整数）、`confirmed: true` | `{imageBase64, mime, sourceUrl, license, author, title, sha256}` | 服务端按 `pageId` 重新查询并核验元数据后下载图片；不接受客户端传入的下载 URL。 |

- `character_search` 未传 `provider` 时保持原有研究工具搜索行为不变；传入其他 `provider` 或把 `provider: "commons"` 与 `kind` 非 `portrait` 组合会明确返回 400，不会回退到其他提供方。
- `url` 是去除查询参数和片段的 Commons 来源页地址（`https://commons.wikimedia.org/wiki/File:...`）；`author` 优先取清理后的 `Artist`，缺失时退回清理后的 `Credit`，仍缺失时显示「未提供署名」。`license` 规范为 `CC0 1.0` 或 `Public domain`。
- `note` 与返回字段共同说明来源、署名和用途限制：使用前应查看来源页并保留来源与署名，不得暗示作者或模特认可；CC0/公有领域不自动授予肖像、声音克隆、商标或其他第三方权利。
- `portrait_fetch` 每次都会重新请求 Commons 元数据并再次校验许可、主机、路径、大小、类型和像素尺寸；客户端额外传入的 `url`、`sourceUrl` 等字段会被忽略。
- 导入由工作台通过 `store.addAsset` 完成；本模块不写数据库或本地存储，不自动把素材标记为允许克隆或肖像复用，也不自动提交生成。

## 开关与联网条件

| 变量 | 作用 |
| --- | --- |
| `CREATOR_COMMONS_PORTRAITS_ENABLED=true` | Commons 肖像搜索与取图的独立开关；默认关闭。 |

- 仅当显式传 `provider: "commons"`（搜索）或调用 `portrait_fetch` 且 `confirmed` 严格为布尔 `true`、开关开启时才联网。缺少确认返回 403，开关未开启返回 503，且均不会解析域名或建立连接。
- 不调用 DeepSeek 或其他付费搜索/图片服务，不读取 API 密钥；请求不携带 Cookie、Authorization 或其他凭据，使用匿名 User-Agent。
- 与 `CREATOR_RESEARCH_ENABLED` 相互独立：原研究工具搜索入口继续使用其原有开关和允许主机配置；Commons 入口只访问下方固定主机和固定路径，不接受部署者或客户端传入的任意下载地址。

## 受限网络与内容校验

- **固定主机与路径**：API 只访问 `https://commons.wikimedia.org/w/api.php`；图片只允许 `upload.wikimedia.org`（`/wikipedia/commons/<1位十六进制>/<2位十六进制>/<文件名>`）和 `thumb.wikimedia.org`（`/wikipedia/commons/thumb/<1位>/<2位>/<文件名>/<缩略图名>`）。只允许 HTTPS 443，不接受 IP 字面量、用户凭据、尾点、反斜杠、路径穿越或百分号编码的 `/`、`..`。
- **复用固定 IP HTTPS 逻辑**：复用 `research_tools` 的公有地址检查与 `_PinnedHTTPSConnection`，连接前拒绝解析到私网、回环、链路本地、组播等非公网地址；不跟随重定向、不使用压缩响应、不使用系统代理。
- **大小与超时**：API 响应上限 512 KiB、超时 8 秒；图片流式下载上限 2 MiB、超时 15 秒，同时校验 `Content-Length` 与 Commons 声明的文件大小一致。两次上游超时合计留在 Java 语音代理 30 秒超时以内，使外站超时能由运行时返回明确的 504，而不是被代理折叠为不可区分的 503。
- **许可白名单**：只接受 Commons `extmetadata` 中许可代码为 `cc0`，或明确公有领域的 `pd`/`pd-*`，且 `AttributionRequired` 不为 `true`、短许可名和用途条款不含署名/相同方式共享等限制的图片；CC BY、CC BY-SA、GFDL、缺失或歧义许可都会被过滤，取图时直接拒绝（403）。
- **图片类型与像素**：只支持 JPEG/PNG，校验 `Content-Type`、魔数、PNG 块结构与 CRC / IHDR，或 JPEG 段结构、SOF 尺寸和结尾 EOI；解析出的像素尺寸必须与 Commons 元数据一致，并限制单边不超过 10000 像素、总像素不超过 4000 万。
- **元数据与追踪参数**：移除 HTML 标签及 `script`/`style` 等节点内容、控制字符、零宽与双向控制字符，限制长度；移除 API 图片地址上的 `utm_source` 等追踪查询参数和片段，只请求规范路径，来源页地址也重新构造且不含查询参数。
- **来源与署名**：返回 `sourceUrl`、`license`、`author`、`title` 和内容 `sha256`；不返回原始 API 响应、HTML 元数据或追踪 URL。

## 错误状态与限流

运行时对上游错误不再合并为统一的 503，也不自动重试或改换其他候选：

| 情况 | HTTP 状态 | 说明 |
| --- | --- | --- |
| Wikimedia 返回 HTTP 429，或接口返回 `ratelimited` / `maxlag` 等限流错误码 | 429 | 错误信息包含「限流」与「已停止请求」；立即停止，不重试、不切换候选。 |
| Wikimedia 返回 HTTP 5xx | 502 | 错误信息包含「上游 HTTP 5xx」；单次请求失败，运行时不重试。 |
| 上游 API 或图片请求超时、连接失败 | 504 | 错误信息说明超时或下载失败；运行时不重试。 |
| 开关未开启、DNS/公网地址检查失败、上游响应格式无效或非限流接口错误 | 503 | 配置、安全或响应校验失败，不重试。 |
| 参数、确认、许可、大小、类型、像素、主机/路径等校验失败 | 400 / 403 / 413 | 立即失败，不重试。 |

所有错误信息不包含图片字节或 base64；图片只在成功后通过 `imageBase64` 字段返回。总控两次真实隔离联调在取图步骤得到 `503 REQUEST_ERROR` 和「Wikimedia Commons 图片服务暂时不可用」；原实现把 429 与 5xx 合并到同一 503 分支，无法从响应区分具体原因。独立只读复测 `pageId=61206306` 的元数据与 `upload.wikimedia.org` 图片请求均返回 200（`Content-Length: 875787`）。本次已按上表拆分为独立状态和文案，并在只读联调用例中对 502/504 最多尝试 3 个候选，遇到 429、鉴权、校验或内部异常立即失败。

## 验证

离线 mock 测试（不联网，使用 `.venv`）：

```powershell
cd agent-runtime
.\.venv\Scripts\python.exe -m pytest -p no:cacheprovider tests/test_commons_portraits.py tests/test_character_sources.py tests/test_research_tools.py tests/test_voice_rename.py tests/test_voice_dubbing.py
```

2026-12-18 结果：101 项通过。覆盖确认与开关拦截、提供方路由与原入口保留、匿名请求参数、许可/大小/类型/主机/路径过滤与去重、危险元数据清理、追踪参数剥离、固定 IP 连接复用、重定向/压缩/超时/超限/私网拒绝、429 限流与上游 5xx 分离且不重试、JPEG/PNG 结构与像素一致性、传输错误信息脱敏、CLI 未确认不联网等；`tests/test_character_sources.py` 末尾多余空行已整理。

只读联网联调用例 `frontend/tests/commons-live.spec.ts` 需隔离后端并同时设置 `CREATOR_COMMONS_PORTRAITS_ENABLED=true` 与 `COMMONS_LIVE_TEST=1` 才运行：保留未确认 403 拒绝、搜索公开雕塑词 `portrait bust marble`、许可/来源/哈希/字节/工作区不变断言；候选按 `pageId` 排序动态选取而非硬编码文件，仅对运行时 502（外站 5xx）或 504（超时）最多尝试 3 个不同候选并输出失败 `pageId` 与状态，429 限流、鉴权、校验或内部异常立即失败，诊断信息清理并断言失败响应不包含图片 base64。前端静态检查命令 `node --experimental-strip-types --check tests/commons-live.spec.ts` 与 `tsc --noEmit --skipLibCheck --strict --target ES2022 --module ESNext --moduleResolution Bundler --types node tests/commons-live.spec.ts` 通过；真实浏览器联调由总控继续执行。

真实只读联网验证命令（仅匿名访问上述 Wikimedia 主机，公开通用雕塑查询，不发送隐私信息）：

```powershell
cd agent-runtime
$env:CREATOR_COMMONS_PORTRAITS_ENABLED = 'true'
.\.venv\Scripts\python.exe -m app.commons_portraits --query 'portrait bust marble' --confirm
```

2026-12-18 实际运行：首次请求收到 Wikimedia API 错误响应（当时通用报错为「Wikimedia Commons 接口返回错误」；随后已让错误信息附带清洗后的 API 错误代码，未降级或改用其他来源），重试运行成功：返回 10 个符合条件的 CC0 候选；选取第一个结果（`pageId=115708819`，`File:Marble bust of Herodotos MET DT11742 (cropped).jpg`）取图成功，`license=CC0 1.0`、`mime=image/jpeg`、`2232×2978`、`1101352` 字节、`sha256=a191ee27a489a411cb22a73564caf4c57bd525647cf057bc6a6c983c0c452219`。真实结果只用于验证只读链路，不会写入作品库。

## 限制与待联调项

- 只接受 CC0 或明确公有领域、不超过 2 MiB 的 JPEG/PNG；其他许可或更大的图片会在搜索阶段过滤并在取图阶段明确失败。
- 搜索只取单页最多 20 条 API 结果并过滤为最多 10 条候选，不做分页、缓存或历史存储；候选可能因 Commons 元数据或文件变化而变化，取图前必须由服务端重新核验。
- 元数据中的 `Artist` 缺失时以 `Credit` 清理文本作为署名，可能包含收藏机构说明而非自然人姓名，使用前仍需对照来源页人工核对。
- 运行时不解析 EXIF、不修改原图字节，返回的是通过校验的原始文件内容与 SHA-256；图片中的水印、第三方商标或肖像权利需要人工判断。
- 真实联网为匿名只读，可能受 Wikimedia 429 限流或瞬时 5xx/超时影响；限流返回独立 429 并停止，其他错误返回具体安全原因且不静默切换其他提供方。前端组件、`store.addAsset` 导入、后端代理构建与浏览器窄屏联调由总控验证。

## 相关文档

- [智能个人素材库：搜索与授权直链提取](41-character-library.md)
- [H3 视频制作升级](40-h3-production.md)
- [作品与素材的远端数据库存储规范](30-workspace-storage.md)
- [项目规则](../AGENTS.md)
