import { NextResponse } from "next/server";

import {
  getPublicProviderConfigSync,
  saveLocalProviderConfig,
  type ProviderApiStyle,
} from "@/lib/provider-config";

export async function GET() {
  return NextResponse.json({ config: getPublicProviderConfigSync() });
}

export async function POST(request: Request) {
  try {
    const payload = (await request.json()) as {
      providerName?: string;
      modelId?: string;
      baseUrl?: string;
      apiStyle?: ProviderApiStyle;
      apiKey?: string;
    };

    const config = await saveLocalProviderConfig(payload);
    return NextResponse.json({ config });
  } catch (error) {
    return NextResponse.json(
      { message: error instanceof Error ? error.message : "本地供应商配置保存失败。" },
      { status: 400 },
    );
  }
}
