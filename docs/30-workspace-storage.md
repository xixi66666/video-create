# 作品与素材的远端数据库存储规范

## 基本规则

正式工作台的作品以远端 MySQL 为唯一权威数据源。作品基本信息、节点草稿和产物、选角、任务及相关工作区信息保存在 `workspace_document`；Agent 运行、派发、画面生成和素材元数据保存在相应业务表。上传的素材原件写入 `creator_media_content`，与 `media_file` 元数据在同一事务中提交；作品配音的清单和音轨存入 `creator_dub_run`、`creator_dub_audio`。共享声音角色继续使用 `voice_character`、`voice_audio`。

配音工作台的独立配音项目保存在 `workspace_document` 的 `voiceProjects` 字段（名称、备注、台词、选角、试音素材元数据和迁移来源），与视频作品 `projects` 集合分开；旧数据缺少该字段时按空数组兼容，不修改视频作品结构。试音素材元数据中的 `fileRef` 仍引用 `media_file` 原件，原件内容在 `creator_media_content` 中保留不删除；配音项目的配音清单与逐句/合并音轨继续使用 `creator_dub_run`、`creator_dub_audio`（`project_id` 使用配音项目 ID），不新增独立数据库表、本地目录兜底或浏览器本地存储。数据库不可用时保存、生成与读取必须明确失败。

历史误建为视频作品的试音项目提供一次性非破坏性迁移脚本 `scripts/migrate_voice_test_project.py`：默认按 `model.local` 或 `CREATOR_VOICE_DB_*` 连接后只做 dry-run 并打印摘要，不修改数据库；操作者核对摘要并备份后，显式加 `--apply` 才在事务内锁定 `workspace_document`、备份旧 payload/作品/素材/配音摘要到 `.run/backups/voice-project-migration-<id>-<timestamp>.json`，将旧作品及其试音素材从工作区 JSON 的 `projects`、`assets` 移入配音项目并同步推进 `version` 与数据库 `revision`。脚本不执行任何 `media_file`、`creator_media_content`、`creator_dub_run`、`creator_dub_audio`、`voice_character`、`voice_audio` 的删除或改写；重复执行时若旧作品已移除且配音项目已存在则幂等退出。交付仓库不自动对正式数据库执行迁移。

上传素材单文件最多 50 MB。素材原件和配音音轨保存 SHA-256，配音读取时校验；画面素材采用前也会校验。配音生成需要本地临时文件，远端存储成功后才视为持久化完成。本地目录、浏览器缓存或 H2 不能作为正式作品的唯一保存位置。隔离开发测试可显式开启本地数据库，不应连接或覆盖正式作品。

数据库连接失败必须向调用方报告，不能静默切换本地存储。工作区使用版本号防止并发覆盖；新建作品及相关文件应使用唯一 ID。跨主机操作时，配音运行中的进程和临时文件不可跨机续跑：完成的音轨可跨机读取，中断的任务须重新处理。LangGraph 的运行时检查点目前仍是本机 SQLite，它不是已交付作品的存储，也不支持跨机恢复执行中任务。

N12 的参考片分析在本机执行，源视频仅用于临时分析。任务和完成的报告分别保存在 `creator_reference_run` 和 `creator_reference_artifact`，选择的参考摘要写入该作品的工作区记录。详见 [参考视频分析](31-reference-video.md)。

Remotion 模板渲染任务保存在作品 `productionTools.remotion.jobs`，成片经 `MediaService` 写入素材原件并 `ADD_ASSET`；模板工程、Node 依赖和无头浏览器属于本机执行端，不在数据库中，按 `integrations/remotion/README.md` 维护，渲染结果按普通作品素材备份。详见 [Remotion 模板渲染](47-remotion-template-rendering.md)。

云端视频生成任务保存在 `visual_generation_job`，媒体 Worker 先在同一远端 MySQL 的 `creator_media_worker_job` 记录受理，再调用供应商。回收原件时，素材内容、候选和任务完成状态一同提交。备份时一并保存这两张任务表。 [即梦视频 API 接入](35-jimeng-video-api.md)

## 配置与启动

Windows 启动脚本默认使用 `model.local` 中现有的 `voice.database` 连接信息和 Windows 凭据管理器中的凭据引用，工作区与声音库连接同一个 MySQL 数据库。`model.local` 不纳入 Git，文件只包含连接参数与凭据引用，不包含密码。连接也可由完整的 `CREATOR_DB_URL`、`CREATOR_DB_USER`、`CREATOR_DB_PASSWORD` 进程环境变量覆盖；只提供部分变量会启动失败。作品配音还需要通过 `voice.database` 或 `CREATOR_VOICE_DB_*` 配置同一远端数据库；若缺少该配置，配音接口会明确报错，不会退回本地文件。密码仅传给后端，不传给浏览器。数据库使用 TLS；目前无独立 CA 配置时只保证传输加密，不能验证服务端身份，正式部署应配置可信证书并验证主机名。

先完成后端构建、前端依赖安装和运行时安装，再运行 `scripts/start-local.ps1`。脚本会选择 MySQL profile；远端不可用时启动失败，不转到本地 H2。`scripts/start-local-deepseek.ps1` 和 `scripts/start-local-opencode.ps1` 同样使用远端数据库，真实模型仍须按对应脚本要求启用。其他主机需要自行配置连接参数和本机凭据；不能从仓库获取凭据。启动后从工作台检查作品和素材，停止使用 `scripts/stop-local.ps1`。

## 迁移、备份和维护

- 共享数据库中还可能有其他项目的数据，只对本项目表做非破坏性、可重复的结构迁移；不得清库、覆盖其他表或以示例数据重置工作区。
- 从旧主机迁移前停止写入并备份 MySQL、旧 H2、素材原件、配音文件及必要的运行时检查点。对工作区、任务、配音清单和音轨逐项对账，按 ID 及内容识别冲突；不能无条件覆盖同 ID 项目。
- 必须同时迁移素材元数据和原件；只迁移作品 JSON 会造成图片、视频或音频无法打开。迁移后核对数量、引用、字节长度和 SHA-256，再使用另一台主机执行读取验证；旧副本保留至恢复演练通过。
- 数据库本身不是备份。应定期进行可恢复备份并演练恢复，包括业务表、素材、音轨与声音角色；密钥独立保存。大文件入库会增加数据库容量、传输内存及备份时间，容量增长后需评估对象存储方案，并先修改本规范和迁移计划。
- 模型配置仍须按 `model.local` 规则管理；当前旧版工作区中的模型档案尚未完成迁移，不可清空。

本规范约束后续功能，不代表所有规划中的生成、发布、跨机续跑功能已经实现。
