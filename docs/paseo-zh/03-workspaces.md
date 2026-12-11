# 工作区

> 本文翻译自 <https://paseo.sh/docs/workspaces>，核对日期 2026-12-06。

Paseo 围绕**工作区**组织，而不是围绕聊天。

工作区是一个任务发生的地方：它有一个工作目录，可以同时容纳多个会话。在应用里，每个会话是一个标签页。

## 项目包含工作区

侧边栏从项目开始。项目可以是一个 git 仓库、一个 GitHub 项目，或运行 Paseo daemon 的机器上的任意目录。

每个项目里是工作区，例如：

```
my-app
├── main
├── fix-login-flow
└── redesign-settings
```

工作区是各自独立的作业空间。你可以保留一个用于主检出目录，另建一个做特性开发，或者把一个 GitHub PR 作为另一个工作区打开。

用 [CLI 项目命令](https://paseo.sh/docs/cli) 注册、列出、重命名或删除项目。

## 工作区包含会话

agent 以会话的形式在工作区里运行。一个工作区可以有单个 agent 会话，也可以同时开着多个 agent 会话、终端、浏览器和 diff。

这一点很重要，因为真实开发很少能塞进一段长对话：你可能让一个 agent 实现特性，开一个终端跑服务，再起一个 agent 审 diff，同时把浏览器开着。它们属于同一个任务，所以放在一起。

在 Paseo 里，**工作区是稳定的容器，会话是你在里面跑的东西**。

## 选择隔离方式

创建工作区时，**Isolation** 决定它工作在哪个目录：

- **Project directory**：使用项目自带目录，比如你的主检出。适合多个会话共享磁盘上已有文件的场景。
- **New worktree**：创建一个 git worktree，拥有独立目录和分支。适合需要独立文件副本的任务。
- **Existing worktree**：使用磁盘上已存在的 git worktree，沿用其当前分支。适合在不复制第二份的情况下继续某个分支的工作。列表会显示该仓库的所有 worktree，包括不是 Paseo 创建的。

工作区是产品概念，git worktree 只是隔离文件的一种手段。多个工作区可以共用同一个 worktree。Paseo 会删掉它自己创建的、且已无活动工作区引用的 worktree；不是它创建的一律不删。

## 创建工作区

桌面端的完整走查见 [并行任务](https://paseo.sh/docs/parallel-development)。

可以在应用里创建，也可以用 CLI：

```bash
paseo workspace create --isolation local --path ~/dev/my-app --title main
paseo workspace create --isolation worktree --path ~/dev/my-app --base origin/main
```

也可以先只建工作区、不立刻启动 agent。工作区仍然存在，目录就绪；你可以先开终端、跑服务、看文件，之后再起 agent。

工作区一旦存在，就能继续往里加会话：在 agent 旁边开终端、再起一个 agent 审改动、或者开浏览器检查本地服务。所有会话都以标签页的形式存在于同一个工作区。

**创建 agent 和创建工作区是两个独立动作。** 想让 agent 落在指定工作区，就传 workspaceId。在人类终端里裸跑 `paseo run` 会新建一个本地工作区；当 Paseo 里的 agent 执行同样命令时，Paseo 会识别调用方，并在调用方的工作区里创建一个子 agent。

## Worktree

Paseo 里每个工作区都由一个工作目录支撑。当该目录是 git worktree 时，每个任务就拥有独立分支和隔离环境。

若要了解 setup hooks、脚本和服务的配置，见 [Git worktree](https://paseo.sh/docs/worktrees)。
