import { NextResponse } from "next/server";

import { checkConnectorLoginSession } from "@/lib/store";

export async function POST(
  _request: Request,
  context: { params: Promise<{ id: string }> },
) {
  try {
    const { id } = await context.params;
    const workspace = await checkConnectorLoginSession(id);
    return NextResponse.json({ workspace });
  } catch (error) {
    return NextResponse.json(
      { message: error instanceof Error ? error.message : "会话检查失败。" },
      { status: 400 },
    );
  }
}
