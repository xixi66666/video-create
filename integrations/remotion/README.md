# Remotion 模板工程

本目录是帧序工作台的本机 Remotion 模板渲染工程，固定 `remotion@4.0.550` 与 `@remotion/cli@4.0.550`。工作台只通过 `model.local` 的 `remotion` 段登记本工程与模板白名单，不执行浏览器或 Agent 提交的任意代码。

## 安装与手工渲染

```powershell
cd integrations\remotion
npm ci
npm run studio
npm run render:title-card
npm run render:data-card
npm run render:key-points
```

首次渲染会使用本机无头浏览器（Remotion 自动准备或由 `remotion.chromeExecutable` 指定）。渲染产物在 `out/`，不提交仓库。

## 模板

| 模板 ID | Composition | 画幅 | 时长 | 用途 |
| --- | --- | --- | --- | --- |
| `title-card` | `TitleCard` | 1080×1920 · 30fps | 3s | 开场标题、章节卡 |
| `data-card` | `DataCard` | 1080×1920 · 30fps | 4s | 关键数字、说明画面 |
| `key-points` | `KeyPoints` | 1080×1920 · 30fps | 5s | 三条要点、步骤清单 |

`templates.json` 是模板清单和参数 Schema 的规范来源；`src/Root.jsx` 注册对应 Composition。新增或修改模板时同步更新两者，并在 `docs/47-remotion-template-rendering.md` 核对参数与验收。

## 工作台配置

在项目根目录 `model.local` 增加（示例，不提交远端）：

```json
{
  "remotion": {
    "enabled": true,
    "nodeExecutable": "node",
    "projectDir": "integrations/remotion",
    "entry": "src/index.jsx",
    "workDir": ".cache/remotion-work",
    "templates": ["title-card", "data-card", "key-points"],
    "timeoutSeconds": 300,
    "maxOutputBytes": 52428800
  }
}
```

`workDir` 需要是正常可写的本地目录，不要指向系统临时目录；渲染子进程的 `TEMP/TMP` 会固定到任务临时目录。`chromeExecutable` 可省略。

## 检查与许可

```powershell
.\integrations\remotion\check.ps1
```

脚本只检查 Node、Remotion CLI、模板清单与入口，不安装依赖、不下载浏览器、不执行渲染。Remotion 使用 Remotion License，团队规模与商业用途请按官方当前条款核对；模板中的字体、图片、音乐也需单独确认授权。
