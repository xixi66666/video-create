# 制作工具集成入口

固定版本、许可与已核对的上游提交/镜像见 [`versions.json`](versions.json)，完整字段映射、运行方式与本轮验收边界见 [`docs/36-production-tool-integrations.md`](../docs/36-production-tool-integrations.md)。

- 火宝短剧 v5.0.5：`huobao/start.ps1`（源码隔离部署）、`huobao/check.ps1`。
- Kitsu 1.0.83 / Zou 1.1.8：`kitsu/README.md`、`kitsu/trial-compose.yaml`（仅隔离联调）、`kitsu/check.ps1`。
- LTX-2 v1.6.3：`ltx/check.ps1`、`ltx/weights.example.json`；权重由有资质的运行端按上游授权提供。
- Remotion 4.0.550：`remotion/README.md`、`remotion/templates.json`、`remotion/check.ps1`；本机模板渲染，依赖需在 `remotion/` 内 `npm ci`，不提交 `node_modules` 与产物。

本目录不包含上游源码、二进制、镜像层、模型权重或数据。上游声明见 [`NOTICE.md`](NOTICE.md)。
