import { NextResponse } from "next/server";

import { startConnectorLoginSession } from "@/lib/store";

export async function POST(
  _request: Request,
  context: { params: Promise<{ id: string }> },
) {
  try {
    const { id } = await context.params;
    const workspace = await startConnectorLoginSession(id);
    return NextResponse.json({ workspace });
  } catch (error) {
    return NextResponse.json(
      { message: error instanceof Error ? error.message : "登录助手启动失败。" },
      { status: 400 },
    );
  }
}
