# N12 本机参考视频分析

在「我的作品」选择作品，打开 **N12 分析已有内容**。在「参考视频分析」粘贴视频链接或平台复制的分享文字，点「开始分析」。支持公开的视频直链，也可尝试 B 站、抖音、TikTok、YouTube 的免登录视频分享链接。平台限制下载、链接失效或视频大于 50 MB 时会提示失败。

「上传文件」支持 MP4、MOV、M4V、MKV、WebM，单个视频最大 50 MB。两种来源的结果都可以查看中文 HTML 报告、下载完整的 `breakdown.json`，或设为 Agent 参考。

在结果上点「设为 Agent 参考」，之后新启动的 N12 和 N24 协作会收到该作品的参考片摘要。摘要包含片名、镜头时间、转场、制作方式推断、最多前 20 个镜头和前 8 条识别文字。每个作品可选一份，也可以取消使用。选用和取消使用均为输入变更，旧输入生成的待采纳候选需要重新运行。草稿、正式产物和人工确认仍按各节点原有方式处理。

古风叙事作品采用《山君》作为镜头节奏、光色与声画交接的参考。对照时间段及验收标准见[制作手册](33-end-to-end-production-handbook.md#shanjun-reference)。

## 安装

在 Windows 将 FFmpeg 和 FFprobe 加入 PATH，准备 `git` 和 `uv`，然后在项目根目录运行。

```powershell
.\scripts\install-rea-video.ps1
```

脚本将已验证的 rea-video、yt-dlp 与 OCR 依赖放入项目的 `.tools/rea-video`，使用独立的 Python 3.12 环境。视频下载和分析在本机进行。链接仅在任务运行时使用。首次分析可能下载开源检测或音频分离模型，缓存于 `.tools/rea-video/cache`。拆解以像素统计、OCR 和音频测量为依据，实拍、AI 和 3D 等分类需要人工核对，尤其是平台压缩过的片段。当前入口适合参考片拆解，使用本地模式，语音转写和视觉模型复核未开启。

正常启动工作台即可使用。本机同时处理一个参考视频，单次拆解最多 10 分钟。上传的参考片是分析用临时文件。原片在分析后清理；中文报告、完整拆解 JSON 和报告引用的图片或音频一起保存到工作台配置的数据库。单个报告文件上限 50 MB，整份报告上限 250 MB。数据库保存成功后，工作台才会显示分析完成。

关闭服务会中断正在处理的分析。异常退出后，超过 14 分钟仍运行的记录会显示为失败，可以重新提交。节点编号和依赖保持现有定义，也可以继续手工分析与保存。

| 方法与路径 | 用途 |
| --- | --- |
| GET `/api/v1/reference-videos/readiness` | 查询 CLI、FFmpeg 和 FFprobe 是否可用 |
| GET `/api/v1/reference-videos?projectId=...` | 查看作品最近 20 次分析 |
| POST `/api/v1/reference-videos` | 通过表单提交 `projectId` 和 `video` |
| POST `/api/v1/reference-videos/link` | 通过 JSON 提交 `projectId` 和 `url`，支持分享文字 |
| POST `/api/v1/reference-videos/selection` | 提交 `projectId`、`runId` 和 `expectedVersion`，`runId` 为 null 时取消使用 |
| GET `/api/v1/reference-videos/{id}/report/report.html` | 打开报告 |
| GET `/api/v1/reference-videos/{id}/report/breakdown.json` | 下载拆解 JSON |

本机拆解由 [rea-video](https://github.com/JuneYaooo/rea-video/tree/70a0d5ea314329a617d493ab5b4c9eddcdd1365c) 提供。完整文件格式见 [上游 CLI 说明](https://github.com/JuneYaooo/rea-video/blob/70a0d5ea314329a617d493ab5b4c9eddcdd1365c/docs/en/cli.md)。
