import fs from "node:fs";
import path from "node:path";

export type ProviderApiStyle = "openai" | "anthropic";

export interface LocalProviderConfig {
  providerName: string;
  modelId: string;
  baseUrl: string;
  apiStyle: ProviderApiStyle;
  apiKey: string;
  updatedAt: string | null;
}

export interface PublicProviderConfig {
  providerName: string;
  modelId: string;
  baseUrl: string;
  apiStyle: ProviderApiStyle;
  hasApiKey: boolean;
  maskedApiKey: string;
  updatedAt: string | null;
}

interface SaveProviderConfigInput {
  providerName?: string;
  modelId?: string;
  baseUrl?: string;
  apiStyle?: ProviderApiStyle;
  apiKey?: string;
}

const configPath = path.join(process.cwd(), "config", "model-provider.local.json");

function defaultProviderConfig(): LocalProviderConfig {
  return {
    providerName: "MiniMax",
    modelId: "MiniMax-M2.7",
    baseUrl: "https://api.minimaxi.com/v1",
    apiStyle: "openai",
    apiKey: "",
    updatedAt: null,
  };
}

function normalizeProviderConfig(input?: Partial<LocalProviderConfig> | null): LocalProviderConfig {
  const fallback = defaultProviderConfig();
  const providerName = input?.providerName?.trim() || fallback.providerName;
  const modelId = input?.modelId?.trim() || fallback.modelId;
  const baseUrl = input?.baseUrl?.trim() || fallback.baseUrl;
  const apiStyle = input?.apiStyle === "anthropic" ? "anthropic" : "openai";
  const apiKey = input?.apiKey?.trim() ?? "";

  return {
    providerName,
    modelId,
    baseUrl,
    apiStyle,
    apiKey,
    updatedAt: input?.updatedAt ?? null,
  };
}

function readLocalProviderConfigSync(): LocalProviderConfig {
  try {
    if (!fs.existsSync(configPath)) {
      return defaultProviderConfig();
    }

    const raw = fs.readFileSync(configPath, "utf8");
    return normalizeProviderConfig(JSON.parse(raw) as Partial<LocalProviderConfig>);
  } catch {
    return defaultProviderConfig();
  }
}

function maskApiKey(apiKey: string) {
  if (!apiKey) {
    return "";
  }

  if (apiKey.length <= 8) {
    return "*".repeat(apiKey.length);
  }

  return `${apiKey.slice(0, 4)}${"*".repeat(Math.max(4, apiKey.length - 8))}${apiKey.slice(-4)}`;
}

function toPublicConfig(config: LocalProviderConfig): PublicProviderConfig {
  return {
    providerName: config.providerName,
    modelId: config.modelId,
    baseUrl: config.baseUrl,
    apiStyle: config.apiStyle,
    hasApiKey: Boolean(config.apiKey),
    maskedApiKey: maskApiKey(config.apiKey),
    updatedAt: config.updatedAt,
  };
}

export function getLocalProviderConfigSync() {
  return readLocalProviderConfigSync();
}

export function getPublicProviderConfigSync() {
  return toPublicConfig(readLocalProviderConfigSync());
}

export async function saveLocalProviderConfig(input: SaveProviderConfigInput) {
  const nextConfig = normalizeProviderConfig({
    ...readLocalProviderConfigSync(),
    ...input,
    updatedAt: new Date().toISOString(),
  });

  await fs.promises.mkdir(path.dirname(configPath), { recursive: true });
  await fs.promises.writeFile(`${configPath}.tmp`, `${JSON.stringify(nextConfig, null, 2)}\n`, "utf8");
  await fs.promises.rename(`${configPath}.tmp`, configPath);

  return toPublicConfig(nextConfig);
}
