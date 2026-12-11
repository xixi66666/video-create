# MCP 参考

> 本文翻译自 <https://paseo.sh/docs/mcp>，核对日期 2026-12-06。

[启用 Paseo 工具](https://paseo.sh/docs/orchestration#get-started)后，agent 就能使用下面这套目录。你可以用自然语言描述想要的结果，也可以直接调用工具接口。

## 配置

| 设置 | 默认 | 作用 |
| --- | --- | --- |
| `daemon.tools.enabled` | `true` | 让 Paseo 启动的 agent 使用它的工具 |
| `daemon.tools.groups.orchestration` | `true` | 主机、工作区、agent、provider、脚本、终端 |
| `daemon.tools.groups.schedules` | `true` | 定时任务与心跳 |
| `daemon.tools.groups.changeRequests` | `true` | 监听 PR / MR |
| `daemon.tools.groups.browser` | `false` | [浏览器自动化](https://paseo.sh/docs/browser) |

在应用里打开 **Settings → Host → Tools & prompts**，开启 **Enable tools**，展开后可以逐组开关。插件添加的工具跟随 **Enable tools**。

取决于 provider，Paseo 通过原生工具接口或 MCP 交付这些工具，能力一致。改完设置要新建 agent 或重载已有 agent。

如果没有 `daemon.tools`，Paseo 会读取更早的 `daemon.mcp.injectIntoAgents` 和 `daemon.browserTools.enabled`。

## 按 provider 限制 Paseo 工具

当不同 profile 应该拿到不同工具时，用 provider 策略。保持 `daemon.tools.enabled` 开启，然后在具体 provider ID 上加 `paseoTools`：

```json
{
  "$schema": "https://paseo.sh/schemas/paseo.config.v1.json",
  "version": 1,
  "daemon": { "tools": { "enabled": true } },
  "agents": {
    "providers": {
      "codex-lead": { "extends": "codex", "label": "Codex Lead" },
      "codex-worker": {
        "extends": "codex",
        "label": "Codex Worker",
        "paseoTools": { "disabledTools": ["create_agent", "send_agent_prompt", "kill_agent"] }
      },
      "codex-isolated": {
        "extends": "codex",
        "label": "Codex Isolated",
        "paseoTools": { "enabled": false }
      }
    }
  }
}
```

改完 `~/.paseo/config.json` 执行 `paseo reload`，然后新建 agent 或重载已有 agent。**运行中的会话仍保持启动时拿到的目录。**

省略 `paseoTools` 等于启用完整目录；`enabled: false` 移除整个目录；`disabledTools` 里列具体工具 ID 可单独移除。自定义 profile 不会从 `extends` 继承该策略，要逐个 provider ID 配置。

浏览器工具还需要 `browser` 工具组和已连接的浏览器主机。仅语音的 `speak` 工具不受此策略影响。

注意：该设置只是限制呈现给 agent 的工具目录，**不是安全边界**——agent 仍可通过 shell 访问主机。

## 心智模型

工作区决定工作发生在哪里；agent 的父子关系决定谁拥有这份工作。

- 调用 `create_agent` 且不传 `workspaceId` 的 agent，会在自己的工作区里得到一个子 agent。
- 传 `workspaceId` 会把子 agent 放到另一个工作区，但它仍然是你的子 agent。
- 没有工作区的顶层 MCP 调用方，会得到一个新建的本地工作区。
- 需要 worktree 隔离、指定分支或检出 PR 时，先创建工作区。

MCP 不提供“解除父子关系”的工具，detach 只能在应用或 CLI 里由人操作。

## 工具

### Agent

| 工具 | 功能 |
| --- | --- |
| `create_agent` | 创建 agent，可用 `workspaceId` 放入已有工作区。用 `initialPrompt` 开始工作，调用后立即返回、不等待完成。`background: true` 会把它从标签页、默认列表、subagent 轨道和通知里隐藏，但你仍会收到完成通知。省略则继承你自己的取值。 |
| `send_agent_prompt` | 用 `agentId` 和 `prompt` 发送提示，立即返回。从 agent 内部发送时，若对方正在执行回合，提示会等回合结束，除非 `activeTurnBehavior` 为 `steer` 或 `interrupt`。 |
| `get_agent_status` | 返回某个 agent 的最新快照。 |
| `list_agents` | 以精简元数据列出最近的 agent；`includeBackground: true` 包含后台任务。 |
| `cancel_agent` | 中止 agent 当前运行，但保留 agent。 |
| `archive_agent` | 软删除 agent，从活动列表移除。 |
| `kill_agent` | 永久终止 agent 会话。 |
| `update_agent` | 更新名称、标签，或运行时设置（模式/模型/思考等级/功能）。 |
| `get_agent_activity` | 以整理后的摘要返回最近的 agent 时间线。 |
| `set_agent_mode` | 切换 agent 的会话模式。 |

Paseo 里的 agent 默认会收到完成、错误和权限请求通知；设 `notifyOnFinish: false` 可关闭。外部 MCP 客户端用 `get_agent_status` 和 `get_agent_activity` 查看结果。

### 工作区

| 工具 | 功能 |
| --- | --- |
| `create_workspace` | 创建本地或 worktree 隔离的工作区，可带初始 `metadata`。worktree 可基于分支新建、检出已有分支或检出 PR。`background: true` 会把它从默认列表和侧边栏隐藏但保留历史与按 ID 访问。省略则继承调用方工作区设置，无调用方时默认 false。 |
| `list_workspaces` | 列出活动工作区及其目录、隔离方式和 `metadata`；`includeBackground: true` 含后台工作区。 |
| `update_workspace` | 更新当前或指定工作区的 `title`（传 `null` 清除）和/或结构化 `metadata`（顶层键替换，`null` 删除键）。 |
| `rename_workspace` | 修改工作区显示名。 |
| `archive_workspace` | 归档工作区及其拥有的会话。 |

worktree 隔离时，`create_workspace` 接受与应用相同的选项：新建分支、检出已有分支、检出 PR。worktree 是工作区生命周期的实现细节。

`metadata` 在字符串键下存任意 JSON，跨 daemon 重启保留。常见键包括 `issues`（问题 URL 数组）和 `body`/`summary`/`notes`，也可以放自定义键。传 `null` 可删除某个键。

### 工作区脚本

这些工具管理 `paseo.json` 里配置的脚本。每个都要求显式 `workspaceId`；启停还要 `scriptName`。

| 工具 | 功能 |
| --- | --- |
| `list_workspace_scripts` | 列出配置的脚本及其生命周期、终端、端口、代理 URL 和健康信息。 |
| `start_workspace_script` | 通过 Paseo 的托管启动器启动脚本。 |
| `stop_workspace_script` | 通过受监督终端停止脚本。 |

见 [Git worktree 的脚本与服务](https://paseo.sh/docs/worktrees#scripts-and-services)。

### 终端

| 工具 | 功能 |
| --- | --- |
| `list_terminals` | 列出某个或所有工作目录的终端会话。 |
| `create_terminal` | 为某个工作目录创建终端。 |
| `kill_terminal` | 关闭终端会话。 |
| `capture_terminal` | 抓取终端的纯文本输出。 |
| `send_terminal_keys` | 向终端发送文本或特殊按键。 |

### 定时任务与心跳

两者共用同一套 cron 引擎，但接口刻意不同。

| 工具 | 功能 |
| --- | --- |
| `create_schedule` | 创建 cron 定时任务，每次运行都启动新 agent。 |
| `list_schedules` / `inspect_schedule` | 列出 / 查看定时任务及其运行历史。 |
| `pause_schedule` / `resume_schedule` | 暂停 / 恢复定时任务。 |
| `update_schedule` | 修改 cron、提示、agent 设置、限额等。 |
| `schedule_logs` | 返回近期运行与输出。 |
| `run_schedule_once` | 立即跑一次，不改动 cron。 |
| `delete_schedule` | 永久删除定时任务。 |
| `create_heartbeat` | 创建一个由 cron 驱动的、发回当前 agent 的重复提示。 |
| `delete_heartbeat` | 删除当前 agent 的某个心跳。 |

MCP 心跳是临时的：只能创建和删除，要改就删了重建。暂停、恢复、更新、查看、日志和立即运行只适用于新建 agent 的定时任务。

新建 agent 的每次运行结束后，其工作区默认归档；给 `create_schedule` 或 `update_schedule` 传 `archiveOnFinish: false` 可保留，应用里对应 **Archive on finish** 选项。

### Agent profile

| 工具 | 功能 |
| --- | --- |
| `list_profiles` | 返回主机上保存的 agent profile，含 notes 和启动设置。启用用量报告时，匹配的 profile 会通过顶层 `usage` 映射里的 `usageReportIds` 关联配额与余额报告。没有配置时返回空列表。 |

委派前先读每个 profile 的 `notes`，选择用户点名的、或最贴合任务的 profile。设置方式见 [Agent profile](https://paseo.sh/docs/agent-profiles)。

`create_agent` **没有 profile 参数**，必须给 `provider/model` 组合。如果 profile 没写模型，先调该 provider 的 `list_models` 挑一个再启动。把选中的 profile 值搬到启动请求里：

| Profile 字段 | `create_agent` 字段 |
| --- | --- |
| `provider` 与可选 `model` | `provider` 写成 `provider/model` |
| `modeId` | `settings.modeId` |
| `thinkingOptionId` | `settings.thinkingOptionId` |
| `featureValues` | `settings.features` |
| `notes` | 只作选人依据，任务本身放 `initialPrompt` |

缺省的可选设置直接省略。没有合适的 profile 时，用 provider 发现接口选择可用设置。

### Provider

| 工具 | 功能 |
| --- | --- |
| `list_providers` | 列出已配置的 provider、可用状态和模式。 |
| `list_models` | 列出某个 provider 的模型。 |
| `inspect_provider` | 查看 provider 的紧凑能力信息与草稿功能设置。 |

### 权限

| 工具 | 功能 |
| --- | --- |
| `list_pending_permissions` | 返回所有 agent 中待处理的权限请求。 |
| `respond_to_permission` | 批准或拒绝某个待处理请求。 |

### 浏览器

浏览器自动化是可选能力，会额外提供开标签页、读页面、点击、输入和截图工具。见 [浏览器工具参考](https://paseo.sh/docs/browser-tools)。

### 语音

| 工具 | 功能 |
| --- | --- |
| `speak` | 通过 daemon 托管的语音输出朗读文本，仅在启用语音的会话中可用。 |
