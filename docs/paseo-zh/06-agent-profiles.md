# Agent profile（Agent 配置档）

> 本文翻译自 <https://paseo.sh/docs/agent-profiles>，核对日期 2026-12-06。

把你常用的一组设置存成具名 profile。创建 agent 时直接选 **UI work**、**Planning** 或 **Review**，不用每次重选模型、思考等级和模式。

- **对你自己**：一次选择就套用保存好的 provider、模型、模式、思考等级、系统提示词和可用功能设置。
- **对编排 agent**：profile 的 notes 说明什么场景该用这组设置，供它委派工作时参考。

## 创建 profile

1. 打开 **Settings → Host → Agent profiles**。
2. 点 **New profile**，起个名字，例如 **UI work**。
3. 选择 provider、模型、模式、思考等级和可用功能。
4. 可选：填写 **System prompt**，用于引导由该 profile 启动的新 agent。
5. 在 **When to use** 里写清这类工作适合什么场景。
6. 点 **Save**。

Profile 保存在该主机上。可选设置取决于你选择的 provider 和模型。

## 一键套用

创建 agent 时打开模型选择器，在 **Profiles** 下选一个已保存的 profile，Paseo 会把设置一次性套上；发提示前你仍可调整。系统提示词只对新 agent 生效，把 profile 套到已在运行的 agent 上时会跳过。

修改已保存的 profile 只影响以后的选择，不会改动已经启动的 agent。

## 用 notes 指导委派

**When to use** 字段就是 profile 的 notes。Paseo 通过工具把它暴露出来，编排 agent 在决定如何启动 worker 前会先读。

给每个 profile 一个明确专长：

| Profile | 示例 notes |
| --- | --- |
| UI work | 用于组件、布局、样式和视觉打磨。 |
| Planning | 用于架构设计、根因排查和实现方案比较。 |
| Review | 用于独立审阅 diff、正确性、缺失测试和不必要的复杂度。 |

每个 profile 可以用不同的 provider 和模型，也可以是同一个模型的不同设置。

[启用 Paseo 工具](https://paseo.sh/docs/orchestration#get-started)之后，可以直接说：

> Check my Paseo profiles and their notes. Choose one for the settings-page UI change, then use a review profile for an independent review of the diff.

编排方会读取 profile、为任务选定设置并启动 worker。notes 只用于指导选择；worker 的具体任务要写在它的任务提示里。

内置的 [Paseo 技能](https://paseo.sh/docs/skills)要求 agent 在委派前先查 profile 并读 notes。若没有合适的 profile，它会让 agent 去发现可用的 provider 和模型，并告知你已经回退。

示例见 [常见工作流](https://paseo.sh/docs/orchestration-workflows)；工具接口见 [MCP 参考](https://paseo.sh/docs/mcp#agent-profiles)。
