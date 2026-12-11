# Paseo 中文速查（一页纸）

依据 Paseo 0.19.2 / 官方文档 / 本机 `~/.agents/skills/paseo/SKILL.md` 整理，2026-12-06 核对。
只写结论和路径，不重复官方原文；细节以官方文档为准。

## 1. 它是什么

Paseo 是**编排器，不是模型**。它启动、监督、切换你本机已登录的 agent CLI。

```
daemon（后台服务，默认 127.0.0.1:6767）
   └── 客户端：桌面 / 手机 / 浏览器 / CLI
          └── 项目 project → 工作区 workspace → 会话 session（agent / 终端 / 浏览器）
```

- **项目**：一个仓库或目录。
- **工作区**：任务发生的地方，有独立工作目录；隔离方式为 `local`（用现有目录）或 `worktree`（独立分支和副本）。
- **会话**：工作区里的标签页，可以同时开多个 agent、终端、浏览器。

模型清单来自各 CLI，Paseo 自己不提供。Provider 可用性 = 对应 CLI 装好且登录。

## 2. 本机现状

| 项 | 值 |
|---|---|
| 安装目录 | `F:\Apps\Paseo`（v0.19.2） |
| 启动器 | `F:\Apps\Paseo\启动 Paseo.cmd`（清掉 `ELECTRON_RUN_AS_NODE` 再启动） |
| daemon | `127.0.0.1:6767`，数据目录 `C:\Users\WINDOWS\.paseo` |
| 配置文件 | `C:\Users\WINDOWS\.paseo\config.json`（改完执行 `paseo reload`） |
| daemon 日志 | `C:\Users\WINDOWS\.paseo\daemon.log` |
| 项目 | `video` → `D:\Code\Java_Code\video` |
| 工作区 | `设计台`（local 隔离） |
| Codex | 0.173.0-alpha.4.1，8 个模型，最高 `gpt-6.2-sol` |
| OpenCode | 1.18.16，44 个模型（`opencode-go/*`） |
| 已存 profile | `GPT-6.2-Sol`（设计）、`DeepSeek V4.1 Flash 1017`（实现） |
| 代理 | `HTTPS_PROXY`/`HTTP_PROXY`=`http://127.0.0.1:33210`，`NO_PROXY`=本地，`NODE_USE_ENV_PROXY`=1 |

Codex 的二进制路径写在 `config.json` 的 `agents.providers.codex.command`。该路径带版本哈希，**Codex App 升级后会失效**，表现为模型数从 8 掉回 5。

## 3. 界面操作路径

| 要做的事 | 路径 |
|---|---|
| 新建 agent | 工作区 → New agent → 选 Provider / Model / Mode / Thinking |
| 用保存好的配置 | 模型选择器底部 **Profiles** |
| 管理 profile | Settings → Host → **Agent profiles**（name / provider / model / mode / thinking / notes） |
| 开关编排工具 | Settings → Host → **Tools & prompts**（Enable tools 默认开） |
| 看用量 | 使用情况面板（需要代理，见第 6 节） |
| 看子 agent | 输入框下方 **Subagents track** |

**Profile 的 notes 字段就是“何时使用”**，编排 agent 会读它来选人。写清楚专长，例如“用于架构与方案设计，只读，不写实现”。

## 4. CLI 速查

```powershell
paseo --help                          # 全部命令
paseo daemon status --json            # 版本、home、监听、日志位置
paseo reload                          # 改完 config.json 后重载，不重启
paseo provider ls                     # 各 provider 状态与模式
paseo provider models codex --json    # 某 provider 的模型清单
paseo provider diagnostic codex --json # 二进制路径、版本、PATH、状态

paseo project ls
paseo workspace ls
paseo workspace create --isolation local --path <目录> --project <id> --title <名字>

paseo run --provider codex/gpt-6.2-sol --no-wait "<任务>"
paseo ls -a                           # 含后台与已归档
paseo inspect <id>                    # 详情
paseo wait <id>                       # 等它空闲
paseo send <id> "<追加要求>"           # --behavior steer|queue|interrupt
paseo archive <id>
```

## 5. 编排：Codex 设计 → OpenCode 执行

编排工具默认开启，agent 手里有 `list_profiles`、`list_models`、`create_agent`、`send_agent_prompt`、`get_agent_status`、`list_agents`、`update_agent`、`archive_agent` 等。

**关键约束**：`create_agent` 没有 `profile` 参数，必须把 profile 拆成 `provider/model` 和 `settings`。所以提示词里要写死映射。

Profile 到 `create_agent` 的映射：

| Profile 字段 | `create_agent` 字段 |
|---|---|
| `provider` + `model` | `provider: "<provider>/<model>"` |
| `modeId` | `settings.modeId` |
| `thinkingOptionId` | `settings.thinkingOptionId` |
| `featureValues` | `settings.features` |
| `notes` | 只给编排方选人用，不进参数 |

设计 agent 的提示词末尾加上：

```
## 设计完成后自动交接（不要等我确认）
1. 调用 list_profiles，选 notes 里写"实现代码"的 profile。
2. 调用 create_agent：
   - provider: "opencode/opencode-go/deepseek-v4.1-flash"
   - settings.modeId: "build"
   - settings.thinkingOptionId: "max"
   - title: "[实现] <任务名>"
   - initialPrompt: 完整设计稿（对方看不到我们的对话）+ 允许改动的文件范围
                    + 验收标准 + 要执行的测试命令
3. 把新 agent 的 id 报给我。
```

要点：

- 子 agent 默认落在**同一个工作区**；要隔离就传 `workspaceId` 指向一个 worktree 工作区。
- 跨工作区的子 agent 仍是你的 subagent，`detach` 只能由人在界面上操作。
- `notifyOnFinish` 默认 true，完成后会给父 agent 通知。
- 设计阶段把 Codex 的 Mode 调成 **Default Permissions**，否则 `auto-review` 可能直接动手改文件。

## 6. 排障

| 现象 | 原因 | 处理 |
|---|---|---|
| 使用情况面板 Codex 显示 `fetch failed` | daemon 里的 Node `fetch` 不读 Windows 系统代理 | 设 `HTTPS_PROXY`、`NO_PROXY`、`NODE_USE_ENV_PROXY=1`，重启 Paseo |
| Codex 报 `You've hit your usage limit` | 订阅额度用完 | 等重置，换不了池（同订阅共用） |
| 模型列表只有 5 个、没有 GPT-6.2 | 指向了旧版 codex CLI | 改 `agents.providers.codex.command` 指向新版二进制，`paseo reload` |
| 双击 `Paseo.exe` 一闪就退 | 环境里有 `ELECTRON_RUN_AS_NODE=1`，按 Node 跑了 | 用 `启动 Paseo.cmd`，或从 Explorer 启动 |
| 改了 config 不生效 | agent 启动时才读取工具与 profile | `paseo reload` 后**新建** agent；已有 agent 需重载 |
| `codex login status` 报 `service_tier` 不合法 | 旧版 CLI 不认新配置 | 换 0.173+ 即可，不要改 config.toml |

## 7. 文档入口

- 在线文档：<https://paseo.sh/docs>，每页可加 `.md` 取原文
- 全文索引：<https://paseo.sh/llms.txt>
- 本机手册：`C:\Users\WINDOWS\.agents\skills\paseo\SKILL.md`（另有 handoff / advisor / committee / help / plugin 五个技能）
- CLI 内置帮助：`paseo <命令> --help`

最该先读的四页：Orchestration（agent 开 agent）、Agent profiles（notes 选人）、MCP reference（工具参数）、Workspaces（三层模型）。
