import { NextResponse } from "next/server";

import {
  resolveProviderConfig,
  type ProviderConfigInput,
} from "@/lib/provider-config";
import { validateProviderConfig } from "@/lib/provider-validation";

export async function POST(request: Request) {
  try {
    const payload = (await request.json()) as ProviderConfigInput;
    const usingStoredApiKey = !payload.apiKey?.trim();
    const config = resolveProviderConfig(payload, {
      preserveStoredApiKey: true,
    });
    const message = await validateProviderConfig(config);

    return NextResponse.json({
      ok: true,
      message: usingStoredApiKey
        ? `${message} 当前使用的是本地已保存的 API Key。`
        : `${message} 当前使用的是你刚输入的 API Key。`,
    });
  } catch (error) {
    return NextResponse.json(
      {
        ok: false,
        message: error instanceof Error ? error.message : "配置验证失败。",
      },
      { status: 400 },
    );
  }
}
