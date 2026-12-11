# Provider（提供方）

> 本文翻译自 <https://paseo.sh/docs/providers>，核对日期 2026-12-06。

Paseo 把你**已经安装并登录**的编码 agent 运行在工作区里，配以编辑器、终端、diff，桌面端还有浏览器。可以并行跑多个 agent，为每个任务选择 provider，并在同一个应用里审阅它们的产出。你的订阅、配置、技能和 MCP server 保持不变。

想先体验流程，见 [在独立 worktree 里跑并行任务](https://paseo.sh/docs/parallel-development)。

## 心智模型

Provider 是 Paseo 与某个外部 agent CLI 之间的**契约**：如何启动它、如何流式读取输出、如何回送输入、支持哪些模式。真正的可执行文件在你机器上，作为普通子进程运行。

## 原生支持与 ACP agent

- **原生支持**：Paseo 为下列 agent 内置了集成——[Antigravity](https://paseo.sh/docs/supported-providers/antigravity)、[Claude Code](https://paseo.sh/docs/supported-providers/claude-code)、[Codex](https://paseo.sh/docs/supported-providers/codex)、[fx](https://paseo.sh/docs/supported-providers/fx)、[GitHub Copilot](https://paseo.sh/docs/supported-providers/github-copilot)、[Hoplite](https://paseo.sh/docs/supported-providers/hoplite)、[Muse Code](https://paseo.sh/docs/supported-providers/muse-code)、[Oh My Pi](https://paseo.sh/docs/supported-providers/omp)、[OpenCode](https://paseo.sh/docs/supported-providers/opencode)、[Pi](https://paseo.sh/docs/supported-providers/pi)。其中大多数在你装好 CLI 后会自动出现在 Paseo 里，并带有模式元数据，部分支持语音。
- **ACP agent**：凡是实现 [Agent Client Protocol](https://agentclientprotocol.com) 的 agent，Paseo 都能通过通用适配器运行。应用内目录列出了 Cursor、Gemini CLI、Hermes、Kimi、Qwen Code 等 30 多个，你也可以自行添加其他 ACP agent。

两种方式都一样：**CLI 由你安装，Paseo 负责运行。**

## 接下来看什么

- [支持的 provider](https://paseo.sh/docs/supported-providers)：完整清单与安装链接。
- [Agent profile](https://paseo.sh/docs/agent-profiles)：把模型、模式、思考等级保存成一组，并写上 notes 指导委派。
- [自定义 provider](https://paseo.sh/docs/custom-providers)：新增 provider、把现有 provider 指向别的端点、配置多个别名，或在 `~/.paseo/config.json` 里覆盖二进制路径。
- <https://paseo.sh/agents>：每个受支持 agent 的独立落地页。
