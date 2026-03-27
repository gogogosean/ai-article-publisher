import Anthropic from "@anthropic-ai/sdk";

type MiniMaxRole = "system" | "user" | "assistant";
type MiniMaxStyle = "openai" | "anthropic";

interface MiniMaxMessage {
  role: MiniMaxRole;
  content: string;
  name?: string;
}

interface MiniMaxRequest {
  model: string;
  messages: MiniMaxMessage[];
  temperature?: number;
}

interface OpenAICompatResponse {
  choices?: Array<{
    message?: {
      content?: string;
    };
  }>;
  error?: {
    message?: string;
  };
}

function sanitizeMiniMaxContent(input: string) {
  const cleaned = input
    .replace(/<think>[\s\S]*?<\/think>/gi, "")
    .replace(/```(?:markdown|md|text)?/gi, "")
    .trim();

  return cleaned || input.trim();
}

function getMiniMaxBaseUrl() {
  return process.env.MINIMAX_BASE_URL ?? "https://api.minimaxi.com/v1";
}

function getMiniMaxStyle(): MiniMaxStyle {
  const explicit = process.env.MINIMAX_API_STYLE;

  if (explicit === "openai" || explicit === "anthropic") {
    return explicit;
  }

  return getMiniMaxBaseUrl().includes("/anthropic") ? "anthropic" : "openai";
}

function getMiniMaxApiKey() {
  const apiKey = process.env.MINIMAX_API_KEY;

  if (!apiKey) {
    throw new Error("MINIMAX_API_KEY is not configured.");
  }

  return apiKey;
}

function createAnthropicClient() {
  return new Anthropic({
    apiKey: getMiniMaxApiKey(),
    baseURL: getMiniMaxBaseUrl(),
  });
}

export function hasMiniMaxApiKey() {
  return Boolean(process.env.MINIMAX_API_KEY);
}

async function completeWithAnthropicCompat(request: MiniMaxRequest) {
  const client = createAnthropicClient();
  const systemMessages = request.messages.filter((message) => message.role === "system");
  const userMessages = request.messages.filter((message) => message.role !== "system");

  const response = await client.messages.create({
    model: request.model,
    max_tokens: 4096,
    temperature: request.temperature ?? 0.55,
    system: systemMessages.map((message) => message.content).join("\n\n"),
    messages: userMessages.map((message) => ({
      role: message.role === "assistant" ? "assistant" : "user",
      content: message.content,
    })),
  });

  const text = response.content
    .filter((block) => block.type === "text")
    .map((block) => block.text)
    .join("\n")
    .trim();

  if (!text) {
    throw new Error("MiniMax returned empty content.");
  }

  return {
    content: sanitizeMiniMaxContent(text),
    usage: response.usage,
    style: "anthropic" as const,
  };
}

async function completeWithOpenAICompat(request: MiniMaxRequest) {
  const response = await fetch(`${getMiniMaxBaseUrl().replace(/\/$/, "")}/chat/completions`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${getMiniMaxApiKey()}`,
      "Content-Type": "application/json",
    },
    cache: "no-store",
    body: JSON.stringify({
      model: request.model,
      temperature: request.temperature ?? 0.55,
      max_completion_tokens: 4096,
      messages: request.messages.map((message) => ({
        role: message.role,
        content: message.content,
        ...(message.name ? { name: message.name } : {}),
      })),
    }),
  });

  const payload = (await response.json().catch(() => null)) as OpenAICompatResponse | null;

  if (!response.ok) {
    throw new Error(payload?.error?.message ?? `HTTP ${response.status}`);
  }

  const text = payload?.choices?.[0]?.message?.content?.trim();

  if (!text) {
    throw new Error("MiniMax returned empty content.");
  }

  return {
    content: sanitizeMiniMaxContent(text),
    style: "openai" as const,
  };
}

export async function completeWithMiniMax(request: MiniMaxRequest) {
  return getMiniMaxStyle() === "anthropic"
    ? completeWithAnthropicCompat(request)
    : completeWithOpenAICompat(request);
}
