# GPT‑6.3 Astra 与 GPT‑6.2 Sol 的 token 限额

| OpenAI 官方模型 | 上下文窗口 | 最大输入 | 最大输出 |
| --- | ---: | ---: | ---: |
| [GPT‑6.3 Astra](https://platform.openai.com/docs/models/gpt-6.3-astra) | 1,050,000 | 922,000 | 128,000 |
| [GPT‑6.2 Sol](https://platform.openai.com/docs/models/gpt-6.2-sol) | 1,050,000 | 922,000 | 128,000 |

两份官方模型文档均说明，输入超过 272,000 tokens 时适用长上下文费率；这不是官方上下文窗口上限。[Responses API](https://platform.openai.com/docs/api-reference/responses/create) 的 `max_output_tokens` 同时涵盖可见输出和推理 tokens。

本项目的 [`models/models.json`](../models/models.json) 针对第三方端点为这两个模型配置了 `contextWindow: 272000` 和 `maxTokens: 128000`。这些是本地配置值，不代表已验证该端点的实际服务端限额。
