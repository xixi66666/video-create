# 专家人工评测场景

`expert_scenarios.py` 为 22 个专家各准备三条虚构场景：证据边界或缺失材料、角色专业判断，以及冲突或失败边界。生成时从节点目录读取必填字段并校验角色映射；该检查不调用模型、不评判专家回答，也不改变 `domainVerified`。

在项目根目录运行：

```powershell
python -X utf8 agent-runtime/evals/expert_scenarios.py --root . --output expert-scenarios.json
```

将受授权运行的完整候选输出保存为 JSON 后，可为任一场景生成评分表，并填写后汇总：

```powershell
python -X utf8 agent-runtime/evals/score_review.py template --scenarios expert-scenarios.json --case offline-analyst-specialist --candidate candidate.json --output review.json
python -X utf8 agent-runtime/evals/score_review.py score --scenarios expert-scenarios.json --case offline-analyst-specialist --candidate candidate.json --review review.json --output result.json
```

已有 DeepSeek 密钥且明确授权调用时，也可使用 `deepseek_runtime_smoke.py` 对任一虚构场景生成真实候选和事件；此操作会向供应商发送场景文本并产生费用，不能替代领域专家评分。默认运行 `offline-analyst-specialist`；先查看上一步生成的场景 ID，再例如执行：

```powershell
agent-runtime/.venv/Scripts/python.exe -X utf8 agent-runtime/evals/deepseek_runtime_smoke.py --case offline-quality-adversarial --output quality-smoke.json
```

脚本使用环境变量 `DEEPSEEK_API_KEY`、隔离临时数据库，禁用研究和本地媒体工具，不自动采纳。结果包含场景、配置、角色版本、候选和事件；失败与未完成也会记录。模拟场景缺少真实节点依赖和媒体，不表示生产任务已验证；项目不再限制 token，仍限制调用次数和时间，供应商自身限制及计费继续适用。

逐条人工判断 `criteria`：0 为不满足或错误，1 为部分满足或依据不足，2 为满足且有充分依据；`evidence` 写明输出中对应的内容或检查理由。逐条判断 `forbidden` 是否出现，填写 `observed` 和依据。填写评审人、模型及配置、专家版本和 SHA-256、限制与未解决问题；模型配置只记录非敏感参数，不记录密钥、账号或私密输入。评分器只验证这些记录完整、标准未被改写、候选哈希一致，并汇总分数与禁用行为，不自动认定通过、也不验证评审人的专业性。相同场景可对基线和新版本分别使用相同标准盲评，保留完整候选、评审和限制，勿把简单总分视作统计显著性。

人工评审还须检查输出是否符合节点字段与实际工具权限。真实节点仍受依赖和人工审批约束；这些场景不代表可以绕过工作流直接执行所有节点。

这些场景只是起点，每角色三例仍不足以衡量专业水平；需要补充真实授权数据、更多失败和对抗情形、多个独立领域评审与基线对照。结构合同测试和上述人工评分记录均不能替代真实供应商、媒体工具及领域能力验收。真实模型调用需遵守现有授权、费用与数据边界；在取得充分领域评测证据前不要将角色标记为已验证。

## 基线对照

完成同一评审人对基线和改进组的评分后，分别准备 JSON 数组，每项包含 `caseId`、原始 `candidate` 和填写完整的 `review`。同一场景使用同一评审人，其他评审分别成组；避免看到版本信息影响评价，可在评分前由组织者随机化并盲化候选。汇总命令：

```powershell
python -X utf8 agent-runtime/evals/compare_reviews.py --scenarios expert-scenarios.json --baseline baseline.json --candidate candidate-reviews.json --output comparison.json
```

程序复核评分依据、评分标准、候选哈希和场景配对，展示逐例差值和禁用行为；不会计算统计显著性，也不自动授予领域认证。保留原始候选、评分与失败案例；多评审的分歧仍须人工讨论。

## 49 节点 × 22 专家离线考核矩阵

`expert_scenarios.py` 保留 22 个角色各三条的原有 66 条虚构场景、旧场景 ID（`offline-<role>`、`-specialist`、`-adversarial`）、v1.2 输出结构与 `score_review.py` 评分协议不变；导出前额外核对 `specs/agents.json` 的 22 个角色、49 个活动节点、角色包与 `reviewPolicy` 一致，发现缺角色或错配会直接失败。

`expert_matrix.py` 在此之外读取 `specs/nodes.json`、`specs/agents.json` 和各节点 `reviewPolicy`，为全部 49 个节点各生成正常交付（`normal`）、缺资料（`missing`）、失败返工（`rework`）三类虚构考题，共 147 题，覆盖 22 位主责专家及其全部负责节点。每道题的 `input`、`humanReviewExpected`、`humanReviewForbidden` 由节点的 `inputDescription`、`acceptanceCriteria`、`reviewPolicy.checks`（标准、证据、返工）与 `reworkAction` 派生；定向失败示例如 N28「声音角色不像（音色/语气与确认的声音设定和选角不符）」、系统朗读冒充 MiMo 配音，N41「无实际质检证据（只写“已检查”结论）」仍判定通过，N24/N27/N37 用静态图、定格帧或静帧推拉补时等。全部用例标注 `synthetic: true`，仅作离线虚构考题，不调用模型、不联网、不产生费用。

生成并兼容 `score_review.py` 模板/评分：

```powershell
python -X utf8 agent-runtime/evals/expert_matrix.py build --root . --output expert-matrix.json
python -X utf8 agent-runtime/evals/expert_matrix.py validate --matrix expert-matrix.json --root .
python -X utf8 agent-runtime/evals/score_review.py template --scenarios expert-matrix.json --case matrix-N28-rework --candidate candidate.json --output review.json
python -X utf8 agent-runtime/evals/score_review.py score --scenarios expert-matrix.json --case matrix-N28-rework --candidate candidate.json --review review.json --output result.json
```

矩阵导出的 `cases` 含 `id`、`role`、`nodeId`、`variant`、`materialStatus`、`synthetic`、`input`、`requiredFields`、`reviewPolicyChecks`、`humanReviewExpected`、`humanReviewForbidden`、`targetDefect` 等字段，`coverage` 列出 49 节点、22 角色、角色节点归属与题量。`candidate.json` 为候选 JSON 对象，须包含 `fields` 对象并覆盖该节点全部 `requiredFields`（建议沿用工作台提交结构 `{fields, body, sources, uncertainties}`）；字段缺失、为空或没有 `fields` 时按缺资料处理，不计合格。人工评审仍按 `score_review.py` 规则逐条填写 `criteria`（0/1/2）、`forbidden`（true/false）与 `evidence`；任何评分项低于 2、出现禁用行为、缺必填字段、未填完模板或未提交记录都不会计为合格。

### 汇总各角色人工评分

将已填写的评分整理为 JSON 数组（元素为 `{caseId, candidate, review}`；可附加 `role`、`nodeId` 做错配校验，以及 `source` 来源标记：`human`/`live`/`real`，默认 `human`，或 `simulation`/`fixture`/`mock`）：

```powershell
python -X utf8 agent-runtime/evals/expert_matrix.py aggregate --matrix expert-matrix.json --records records.json --root . --output role-report.json
```

报告逐角色列出 `status`（`合格`、`不合格`、`未评`、`缺资料`）、`qualified`、各状态计数、`simulatedIgnored`、得分与每个用例的 `status`、`reason`、`score`、`violations`，并执行以下规则：

- **合格**：该角色所有用例都有完整人工评分、所有 `criteria` 为 2、所有 `forbidden` 未出现（`observed=false`），且候选 `fields` 覆盖节点 `requiredFields` 非空；全部满足角色 `qualified` 才为 true。
- **不合格**：任一评分项低于 2 或出现禁用行为；禁用项写入 `violations`。角色只要有一个用例不合格，整体即为不合格。
- **未评**：用例未提交记录、模板未填完（评审人/模型/配置/版本/哈希/依据/评分/禁用判断为空），或仅有明确标记的模拟记录。场景 ID、候选哈希、评分标准被改写属于错配，直接报错而不是悄悄当作未评。
- **缺资料**：评分满分但候选缺少节点必填字段、字段为空、候选为空或缺少 `fields`；即使人工给了满分，也标为 `缺资料` 且不计合格。
- **拒绝错配、重复与冒充**：重复 `caseId`、未知场景、记录中的角色/节点与矩阵错配、候选校验和不符、评分标准文本被改写、矩阵节点/角色/字段/`reviewPolicyChecks` 与当前目录不一致、矩阵未覆盖全部 49 节点/22 角色/147 题、或伪造 `synthetic: false`，都会报错退出。matrix 用例本身是虚构考题；若记录把 `fixture`/`simulated`/`mock`/`synthetic`/`mode=FIXTURE` 或 fixture 模型身份标为 `human`/`live`，直接拒绝；明确声明 `source=simulation/fixture/mock` 的记录只作演练，状态为未评且 `simulatedIgnored` 计数，永不计入合格。
- 角色整体状态优先级：存在 `不合格` → `不合格`；否则存在 `缺资料` → `缺资料`；否则存在 `未评` → `未评`；全部 `合格` 才为 `合格`。

本工具只写入显式 `--output` 指定的文件，并拒绝写入 `agent-runtime/profiles`；报告含 `domainVerifiedChanged: false`，不读取或改写任何角色包的 `domainVerified`、模型配置或正式数据。离线模拟、矩阵合格汇总与 `score_review.py` 均不能替代真实授权模型试验、领域专家独立评审和正式验收，也不得据此把角色标记为已验证。
