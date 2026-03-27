import { NextResponse } from "next/server";

import {
  getPublicProviderConfigSync,
  saveLocalProviderConfig,
  type ProviderConfigInput,
} from "@/lib/provider-config";

export async function GET() {
  return NextResponse.json({ config: getPublicProviderConfigSync() });
}

export async function POST(request: Request) {
  try {
    const payload = (await request.json()) as ProviderConfigInput;
    const config = await saveLocalProviderConfig(payload);

    return NextResponse.json({ config });
  } catch (error) {
    return NextResponse.json(
      { message: error instanceof Error ? error.message : "本地供应商配置保存失败。" },
      { status: 400 },
    );
  }
}
