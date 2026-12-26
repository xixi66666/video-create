# 帧序 Creator Workbench · 0.2

在作品工作区启用[专家自动协作](docs/45-expert-automation.md)，可按节点依赖自动安排主责、会诊和评审。首次试用建议选择模拟模式，先检查候选、返工和人工采纳流程。

**从零制作一部作品，请先看[《端到端制作手册》](docs/33-end-to-end-production-handbook.md)。** 手册逐步列出 49 个节点的主责专家、工具、产物、验收和返工位置，并给出三种制作路线。

**工作流中心与专业步骤**：四套预设与自建版本化流程的入口和操作见[工作流中心与专业步骤手册](docs/37-workflow-studio.md)。离线样本和图表预览已在隔离联调中验证，尚未接入真实行情或自动成片工具。

0.2 的 LangGraph 与 Deep Agents 运行时有 22 个业务专家包，另配制作主管和独立评审。默认使用测试模型。N27/N29 可从作品的画面抽卡生成或导入候选，N28/N36/N37 分别签收配音、画面与母版。[镜头抽卡与原件质检](docs/32-media-quality-and-shot-production.md)

N12 支持 rea-video 本机参考视频分析，选定的拆解摘要可供 N12 和 N24 的 Agent 参考。详见 [参考视频分析](docs/31-reference-video.md)。

N33/N34 支持本机 Remotion 固定模板渲染，输出 MP4 作为作品素材；模板、参数 Schema、配置与安全边界见 [Remotion 模板渲染](docs/47-remotion-template-rendering.md)。

H3 性能、设备回退与角色/场景/机位双图实践见 [H3 性能与画面基线](docs/48-h3-performance-baseline.md)；日常离线检查在 `backend` 运行 `mvn -o "-Dtest=ComfyWorkflowConfigTest" test`，重大变更需同机实测并追加记录。

首次运行请按 [0.2 安装与运行说明](docs/20-multi-agent-runtime.md) 安装 Python 运行服务，然后使用 `scripts/start-local.ps1`。入口：`http://127.0.0.1:5178/runs`。

正式作品、素材和配音使用远端 MySQL 持久化；连接失败不会静默切回本地。配置、迁移与备份规则见 [作品存储规范](docs/30-workspace-storage.md)。旧本地数据保留，需对账后迁移。

- [初版 19 个专家包设计与专业验收](docs/19-agent-specialist-blueprints.md)
- [49 节点执行矩阵](docs/20-node-agent-migration-matrix.md)
- [配音实操：链接去 BGM、角色入库与 MiMo 朗诵](voicelib/README.md)
- [实施方案及后续生产目标](docs/18-multi-agent-implementation-plan.md)

以下保留原有工作台说明。

# 创作操作台 Creator Workbench

> 首个可运行版本 0.1 · 2026-10-26 · 面向独立内容创作者的智能制作与发布管理工作台。

以下为 0.1 历史说明；当前实现与边界以 0.2 和本机 ComfyUI 连接器说明为准。原设计文档与历史实现范围分开记录，详见 [运行与实现状态](docs/14-running-and-implementation.md)。

## 立即运行

需要 Node.js 22.6+、Java 21+。依赖安装与后端构建后，在项目根目录执行：

```powershell
.\scripts\start-local.ps1
```

访问 http://127.0.0.1:5178/。启动脚本默认连接远端 MySQL，H2 仅用于隔离测试。停止使用 `.\scripts\stop-local.ps1`。首次构建、手工启动、存储位置和能力边界见 [运行说明](docs/14-running-and-implementation.md)。

## 产品目标

把想法、定位、选题、证据、脚本、分镜、素材制作、剪辑、包装、发布、反馈、复盘、资产与经营连接成完整工作流。覆盖原始 **49 个活动业务节点**，允许 Agent 自动推进，并在关键节点由人拍板。用户拥有多个模型，模型和供应商都可选、可配、可替换；远端执行工具以协议接入。

本轮改动：顶部全局模型与局部继承、N01 退役归档、任务删除/恢复、流程作品上下文。详见 [交互与兼容调整](docs/17-workflow-update.md)。0.2 已实现测试模型下的真实主管委派与独立评审，边界见 [0.2 运行说明](docs/20-multi-agent-runtime.md)。

## 阅读顺序

| 文档 | 用途 |
| --- | --- |
| [产品与范围](docs/01-product-and-scope.md) | 需求、边界、模式、默认假设、交付阶段 |
| [49 个活动节点目录](docs/02-node-catalog.md) | 逐节点输入、输出、分工、依赖、验收与返工 |
| [工作流与 Agent](docs/03-workflow-and-agents.md) | DAG、人工拍板、状态机、自动化、局部返工 |
| [模型选择与配置](docs/04-model-configuration.md) | 多供应商、多协议、能力、参数、路由、回退 |
| [系统架构](docs/05-system-architecture.md) | 前后端模块、任务执行、外部 Worker、工程结构 |
| [数据模型与接口](docs/06-data-model-and-api.md) | 实体、索引、事务、接口、异步事件和错误 |
| [界面与交互](docs/07-interface-and-interaction.md) | 全部页面、模型选择、工作区、审片与异常状态 |
| [外部工具接入流程](docs/08-external-integration.md) | 外部工具协议、步骤与验收；本机 ComfyUI 与 Remotion 固定模板已有受限连接器 |
| [Remotion 模板渲染](docs/47-remotion-template-rendering.md) | N33/N34 固定模板、参数 Schema、本机渲染与素材入库 |
| [安全、成本和质量](docs/09-security-cost-and-quality.md) | 凭据、预算、来源、质检、评测和日志 |
| [开发计划与验收](docs/10-implementation-and-acceptance.md) | 分阶段开发、49 个活动节点覆盖、端到端验收 |
| [异机部署与交接](docs/11-deployment-and-handover.md) | 控制端/执行端分离、数据迁移和交接清单 |
| [来源与决策记录](docs/12-sources-and-decisions.md) | 官方资料、设计取舍、待实施时验证的事项 |
| [智能自动化机制](docs/13-intelligent-automation.md) | 自然语言计划、角色提示词、上下文、工具边界和解释 |
| [运行与实现状态](docs/14-running-and-implementation.md) | 当前实际功能、启动、数据库与尚未实现的能力 |
| [本次实现验收](docs/15-verification.md) | 已通过的测试、视觉检查与未验证范围 |
| [Agent 真实实现](docs/16-agent-implementation.md) | 0.1 历史说明；0.2 实际边界以运行说明为准 |
| [本轮交互与兼容调整](docs/17-workflow-update.md) | 全局模型、49 活动节点、任务删除/恢复、作品上下文与 27 项验收 |
| [画面抽卡与区间采用](docs/24-visual-needs-and-selections.md) | 画面需求、图片/视频候选、参考与成片区间、采用方案导出 |
| [ds 分支审查修复](docs/25-branch-review-fixes.md) | 测试隔离、Outbox、模板/状态/平台拍板、输入校验与剩余作用域边界 |

## 配套规格

- `specs/nodes.json`：49 个活动节点的规范来源；节点说明由它生成。
- `specs/agents.json`：当前 22 个业务专家职责，主管与独立评审另有运行配置。
- `specs/capabilities.json`：25 类能力标签；不等于必须部署 25 个模型。
- `specs/gates.json`：6 个拍板节点及其版本绑定。
- `specs/workflow-templates.json`：口播、录屏解说、AI 故事三类模板。
- `specs/schemas/`：节点、模型配置、产物信封的 JSON Schema。
- `examples/`：仅用于设计说明的配置与数据，外部地址使用 `.invalid`，不含密钥。

## 画面抽卡与区间采用（2026-10-27）

本节记录早期的[区间采用设计](docs/24-visual-needs-and-selections.md)。当前从作品 N27 或 N29 进入「画面抽卡」，按需求建批次、生成或导入候选、选取源区间和成片区间，再由 N31/N32 提交实际采用记录。[现行操作与质检](docs/32-media-quality-and-shot-production.md)

## 审查问题修复（2026-10-27）

编辑保护、模型参数保密检查、拍板材料跳转与测试隔离见 [四项修复说明](docs/22-audit-fixes.md)。普通浏览器测试不会运行后端写入用例；联合测试请使用 `frontend` 内的 `npm run test:e2e:backend`，由脚本创建独立服务与临时数据。P0/P1/P2 的完整修复与仍存在的作用域边界见 [ds 分支审查修复](docs/25-branch-review-fixes.md)。

## 当前如何验证

用 Python 3 标准库执行文档检查，无需安装第三方依赖：

```powershell
python scripts/validate_docs.py
python scripts/render_node_catalog.py --check
```

上述是文档检查。应用检查为 `frontend` 内的 `npm test`、`npm run build`、`npx playwright test`，以及 `backend` 内的 `mvn test`。本机 ComfyUI 的使用与限制见 [连接器说明](docs/22-comfyui-local-connector.md)；声音角色库已验证共享 MySQL，工作区 MySQL 和真实发布仍需单独联调。

## 实施原则

1. 全流程覆盖，逐步自动化；未接入的节点保留人工交付入口。
2. 产物、状态、确认记录进入数据库；聊天记录只辅助沟通。
3. 模型选择可覆盖，运行配置不可变；同一任务的实际调用可追溯。
4. 生成成功不等于采用；技术检查、内容审阅、发布授权分别管理。
5. ComfyUI 在执行机部署。本机候选、参考片分析、作品配音与原件测量各有独立入口，真实远程 Worker 待部署。
6. 未确认供应商、硬件、价格和账号权限时不假定可用。

### 视频制作抽卡与远程执行接口

画面抽卡由主体内容 N27 和辅助画面 N29 使用。粗剪与精剪记录实际采用的片段。可用本机 H3 或配置云端 Worker 生成候选。即梦提供文字生成和首帧图生成，默认关闭实际 API 调用。 [即梦接入与启动](docs/35-jimeng-video-api.md) · [抽卡实施说明](docs/26-production-lottery-and-media-api.md)
