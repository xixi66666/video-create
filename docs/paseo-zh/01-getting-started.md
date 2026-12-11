# 快速开始

> 本文翻译自 Paseo 官方文档 <https://paseo.sh/docs>，核对日期 2026-12-06，对应 Paseo 0.19.2。
> 原文更新可能快于译文，冲突时以英文原文为准。

Paseo 是一个 agentic 开发环境：运行编码 agent、编辑文件、审阅改动、测试你的工作。agent 运行在你自己的机器上，桌面、手机、Web 和 CLI 客户端让你随处可用。安装方式见下。

## 桌面应用（推荐）

从 <https://paseo.sh/download> 或 [GitHub releases](https://github.com/getpaseo/paseo/releases) 下载。打开即用。

桌面应用自带 daemon 并自动启动，不需要单独安装。首次启动会看到一个简短的启动界面，然后用手机连接：**Settings → your host → Pair Device**。

## 服务端 / CLI

用于无头机器、开发机，或你希望 daemon 脱离桌面 UI 常驻的场景：

```bash
npm install -g @getpaseo/cli
paseo
```

Paseo 会在本地启动 daemon，然后询问是否启用端到端加密中继并打印配对二维码。如果拒绝，就通过 TCP、Tailscale 或其他 VPN 手动填入 daemon 地址。

daemon 也可以自己托管浏览器版 Web 应用，这样不依赖官方托管服务也能用完整界面。见 [自托管 Web UI](https://paseo.sh/docs/web-ui)。

配置和本地状态位于 `PASEO_HOME` 下（默认 `~/.paseo`）。

## Docker

用于服务器、开发机、NAS 或家庭实验室：

```bash
docker run -d --name paseo \
  -p 6767:6767 \
  -e PASEO_PASSWORD=change-me \
  -v "$PWD/paseo-home:/home/paseo" \
  -v "$PWD:/workspace" \
  ghcr.io/getpaseo/paseo:latest
```

然后打开 `http://localhost:6767`。

镜像运行 daemon 并提供内置 Web UI，但**不包含 agent CLI**，需要自己把要用的 agent 装进去。Compose、反向代理、agent 安装和安全示例见 [Docker](https://paseo.sh/docs/docker)。

## 接下来看什么

- [并行任务](https://paseo.sh/docs/parallel-development)：用独立 worktree 跑多个任务、审 diff、在桌面端测试改动。
- [连接方式](https://paseo.sh/docs/connectivity)：通过中继或 Tailscale 连接。
- [Docker](https://paseo.sh/docs/docker)：用容器运行 daemon 和内置 Web UI。
- [工作区](https://paseo.sh/docs/workspaces)：Paseo 的核心模型——项目、工作区、会话。
- [Provider](https://paseo.sh/docs/providers)：provider 是什么，Paseo 如何包装已有 CLI。
- [编排](https://paseo.sh/docs/orchestration)：让一个 agent 把工作委派给其他 provider 和模型。
- [插件](https://paseo.sh/docs/plugins)：增加受信任的本地界面、侧边栏动作、daemon 行为和输入框附件。
- [CLI 参考](https://paseo.sh/docs/cli)：全部命令。
- [自托管 Web UI](https://paseo.sh/docs/web-ui)：从自己的 daemon 提供浏览器应用。
- [GitHub 仓库](https://github.com/getpaseo/paseo)
- [报告问题](https://github.com/getpaseo/paseo/issues)

## 前置条件

Paseo 管理其他 agent，本身**不自带 agent**。使用前，请先自行安装至少一个 provider CLI，并确认它能用你的凭据正常工作。完整列表见 [支持的 provider](https://paseo.sh/docs/supported-providers)。

另外建议安装并登录 [GitHub CLI](https://cli.github.com/)（`gh`），Paseo 用它来做感知 PR 的 worktree 和部分编排功能。
