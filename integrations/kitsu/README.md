# Kitsu / Zou 自托管接入

固定配对：Kitsu `1.0.83`、Zou `1.1.8`（`cgwire/kitsu-docker` 的 `versions.env`）。
依赖 PostgreSQL、Redis、FFmpeg。工作台通过真实 Zou REST API 访问，不复制 Kitsu 页面。

## 仓库内的隔离联调

`trial-compose.yaml` 固定 `cgwire/cgwire:1.0.83-1.1.8-01`，仅用于隔离联调：

```powershell
$env:KITSU_SECRET_KEY = '<由部署环境提供，不要提交>'
docker compose -f integrations/kitsu/trial-compose.yaml up -d
.\integrations\kitsu\check.ps1
```

该官方试用镜像自带演示账号 `admin@example.com`、演示口令和邮件捕获（端口 1080），
**不得**作为正式作品库或生产审片环境。

## 正式自托管

按 [Zou 官方部署文档](https://zou.cg-wire.com/) 在目标主机安装并配对 Kitsu 1.0.83 /
Zou 1.1.8，配置 PostgreSQL、Redis 与 FFmpeg。工作台侧只需要：

```powershell
$env:WORKBENCH_KITSU_URL='http://kitsu.internal.example/api'
$env:WORKBENCH_KITSU_ENABLED='true'
# 二选一，均由服务器进程环境提供，不进入浏览器、日志或工作区：
$env:CREATOR_KITSU_TOKEN='<JWT>'
# 或
$env:CREATOR_KITSU_EMAIL='<账号>'
$env:CREATOR_KITSU_PASSWORD='<口令>'
```

Spring 参数等价写法：`--workbench.kitsu-url=... --workbench.kitsu-enabled=true`。

工作台只允许显式送审已持久化的候选或母版原件；同一任务 + 镜号 + 内容 SHA-256
复用原版本，内容变化创建新版本，上传中断保留原评论/预览以便续传。读取评论与状态后
由操作者决定采纳、返工或完成，不向外部公开平台发送通知。
