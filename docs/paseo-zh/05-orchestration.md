# 编排

> 本文翻译自 <https://paseo.sh/docs/orchestration>，核对日期 2026-12-06。

Paseo 让你的编码 agent 去协调其他 agent，把工作拆分到不同 provider 和机器上，并让任务自动推进。

你也可以在桌面应用里自己启动和督导每个任务。见[在独立 worktree 里跑并行任务](https://paseo.sh/docs/parallel-development)：审 diff、在终端和浏览器里测试改动，再决定合并什么。

## Agent 能做什么

- **选择 provider 和模型**：用主机上已配置的任意 provider 和模型启动其他 agent。
- **委派与并行**：把调研、实现、审阅拆给不同 agent，包括不同 provider 的 agent。
- **互相通信**：agent 可以[按 ID 给其他 agent 发提示](https://paseo.sh/docs/orchestration-workflows#send-a-prompt-to-another-agent)，提问、同步发现或请求工作。
- **协调进行中的工作**：查看进度、停止任务、收集结果。
- **创建工作和 worktree**：给独立改动分配自己的工作目录。
- **跨机器工作**：用 [CLI](https://paseo.sh/docs/cli#connecting-to-a-remote-daemon) 在另一台可达的 Paseo 主机上启动和管理 agent。
- **按专长选人**：用 [agent profile](https://paseo.sh/docs/agent-profiles) 及其 notes 为 UI 工作、规划、审阅等场景选设置。
- **创建定时任务**：在指定时间用某个提示启动新 agent。
- **创建心跳**：按周期给同一个 agent 发提示，让它继续手头的任务。

## 开始使用

既可以用内置的 Paseo 工具，也可以用 CLI。两者都能让 agent 启动和协调 worker。

### 内置 Paseo 工具（MCP）

启用 Paseo 工具后，运行在 Paseo 里的 agent 就能直接管理本主机上的 agent 和工作区。

1. 打开 **Settings → Host → Tools & prompts**。
2. 确认 **Enable tools** 已打开（默认就是开的）。
3. 启动一个新 agent，或重载已有 agent，让它收到这些工具。
4. 然后说：

> Use Paseo to launch a second agent to review this branch. Have it report potential bugs without changing files, then summarize its findings.

worker 会出现在输入框附近的 **Subagents track** 里。打开它就能跟进对话。worker 完成后主 agent 会收到通知，期间你可以继续说话。

工具配置和完整目录见 [MCP 参考](https://paseo.sh/docs/mcp)。[编排技能](https://paseo.sh/docs/skills)是可选的复用工作流。

### CLI

有 shell 权限的 agent 也可以直接用 Paseo CLI。这条路**不需要**打开 Enable tools。前提是装好 Paseo、主机在运行、Codex 已配置：

```bash
paseo run --provider codex --no-wait \
  "Review this branch without changing files"
paseo ls -a
```

第一条命令启动 worker 后立即返回；第二条连同已归档和后台 agent 一起列出。当命令由 Paseo 里的 agent 执行时，worker 会成为它在同一工作区里的子 agent；若从你自己的终端执行，则会新建一个本地工作区。

后续追问、读取输出、worktree 和远程主机的用法见 [CLI 参考](https://paseo.sh/docs/cli)。

## 用 profile 一次选好设置

把 provider、模型、思考等级、模式和可用的功能设置保存成一个 **agent profile**，创建 agent 时一键选用。

填写 **When to use** 说明，编排 agent 就能据此为任务选人：UI 工作、规划、独立审阅。[创建 profile 并写委派说明](https://paseo.sh/docs/agent-profiles)。

## 更进一步

- [委派实现并获取独立审阅](https://paseo.sh/docs/orchestration-workflows#implement-then-review)。
- [用独立 worktree 并行改代码而不冲突](https://paseo.sh/docs/orchestration-workflows#parallelize-edits-without-collisions)。
- [在另一台机器上协同](https://paseo.sh/docs/orchestration-workflows#work-on-another-machine)。
- [创建周期性任务](https://paseo.sh/docs/schedules)，或[用心跳维持一个任务](https://paseo.sh/docs/orchestration-workflows#keep-an-agent-working-with-a-heartbeat)。
- [安装可复用的编排技能](https://paseo.sh/docs/skills)。
