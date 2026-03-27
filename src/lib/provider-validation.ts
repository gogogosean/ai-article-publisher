import Anthropic from "@anthropic-ai/sdk";

import { type LocalProviderConfig } from "@/lib/provider-config";

function normalizeBaseUrl(baseUrl: string) {
  return baseUrl.trim().replace(/\/$/, "");
}

function createReadableErrorMessage(error: unknown) {
  if (error instanceof Error) {
    return error.message;
  }

  return "未知错误";
}

async function validateOpenAICompatibleConfig(config: LocalProviderConfig) {
  const response = await fetch(`${normalizeBaseUrl(config.baseUrl)}/chat/completions`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${config.apiKey}`,
      "Content-Type": "application/json",
    },
    cache: "no-store",
    body: JSON.stringify({
      model: config.modelId,
      temperature: 0,
      max_tokens: 8,
      messages: [
        {
          role: "user",
          content: "ping",
        },
      ],
    }),
  });

  const payload = (await response.json().catch(() => null)) as
    | {
        error?: {
          message?: string;
        };
      }
    | null;

  if (!response.ok) {
    throw new Error(payload?.error?.message ?? `HTTP ${response.status}`);
  }
}

async function validateAnthropicCompatibleConfig(config: LocalProviderConfig) {
  const client = new Anthropic({
    apiKey: config.apiKey,
    baseURL: normalizeBaseUrl(config.baseUrl),
  });

  await client.messages.create({
    model: config.modelId,
    max_tokens: 8,
    temperature: 0,
    messages: [
      {
        role: "user",
        content: "ping",
      },
    ],
  });
}

export async function validateProviderConfig(config: LocalProviderConfig) {
  if (!config.providerName.trim()) {
    throw new Error("请填写模型供应商名称。");
  }

  if (!config.modelId.trim()) {
    throw new Error("请填写实际模型 ID。");
  }

  if (!config.baseUrl.trim()) {
    throw new Error("请填写 Base URL。");
  }

  if (!/^https?:\/\//i.test(config.baseUrl.trim())) {
    throw new Error("Base URL 必须以 http:// 或 https:// 开头。");
  }

  if (!config.apiKey.trim()) {
    throw new Error("缺少 API Key，无法发起验证请求。");
  }

  try {
    if (config.apiStyle === "anthropic") {
      await validateAnthropicCompatibleConfig(config);
      return "配置验证成功，Anthropic-compatible 接口可用。";
    }

    await validateOpenAICompatibleConfig(config);
    return "配置验证成功，OpenAI-compatible 接口可用。";
  } catch (error) {
    throw new Error(`配置验证失败：${createReadableErrorMessage(error)}`);
  }
}
