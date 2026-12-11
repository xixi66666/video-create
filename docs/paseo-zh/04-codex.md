# Codex

> 本文翻译自 <https://paseo.sh/docs/supported-providers/codex>，核对日期 2026-12-06。

Paseo 通过官方 `codex` CLI 及其 app-server 接口运行 Codex，使用你本机的安装和你已有的 OpenAI 登录。

## 开始使用

Codex 内置在 Paseo 中，默认启用。

1. 在 daemon 所在主机安装 [Codex CLI](https://developers.openai.com/codex/cli)：

   ```bash
   npm install -g @openai/codex
   ```

2. 用 ChatGPT 登录以使用订阅额度：

   ```bash
   codex login
   ```

3. 在 Paseo 里启动 agent 时选择 **Codex**。

若想改由 OpenAI Platform 的 API key 计费，在 macOS / Linux 上执行 `printenv OPENAI_API_KEY | codex login --with-api-key`；Windows PowerShell 用 `$env:OPENAI_API_KEY | codex login --with-api-key`。登录细节见 [Codex 身份验证](https://learn.chatgpt.com/docs/auth)。

如果 `codex` 不在 daemon 的 PATH 里，用[命令覆盖](https://paseo.sh/docs/custom-providers#custom-binary)。

## 在 Paseo 里用 Codex 要额外付费吗

不用。Paseo 不向 Codex 加价。用 ChatGPT 登录即使用你套餐内的额度；用 API key 登录则按 OpenAI Platform 标准计费。

你套餐本身的 Codex 限额和 OpenAI 的标准 API 价格照常适用。

## Paseo 里找不到 Codex

ChatGPT 桌面应用和 Codex CLI 是**两个独立安装**。装了桌面应用并不会给 Paseo 提供 `codex` 命令。

确认 `codex` 在 PATH 里：

```bash
# macOS 或 Linux
which -a codex

# Windows
where.exe codex
```

如果找不到：

1. 安装 [Codex CLI](https://developers.openai.com/codex/cli)。
2. 用 `codex login` 或 API key 登录。
3. 如果装 CLI 时 Paseo daemon 已在运行，重启 Paseo。
4. 在 Paseo 里打开 **Settings → Host → Providers → Codex**，点 **Refresh**。

只要 Paseo 能定位并启动 `codex` 命令，Codex 就可用了。

## 在 Paseo 终端里使用 Codex

Codex 也能在 Paseo 的终端里用。在工作区开一个终端，运行 `codex` 就是标准 CLI 体验。

终端在桌面、Web 和手机端都能用，你依旧拥有工作区、git 改动和 Paseo 的其他工具。

## 另见

- [支持的 provider](https://paseo.sh/docs/supported-providers)：与 Codex 并行的其他 agent。
- [自定义 provider](https://paseo.sh/docs/custom-providers)：自定义二进制、第三方端点，或同一 Codex 的多个配置档。
- [Paseo 与 Codex 应用对比](https://paseo.sh/alternatives/codex-app)。
