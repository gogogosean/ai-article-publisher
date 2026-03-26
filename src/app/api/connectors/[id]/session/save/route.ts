import { NextResponse } from "next/server";

import { saveConnectorLoginSession } from "@/lib/store";

export async function POST(
  _request: Request,
  context: { params: Promise<{ id: string }> },
) {
  try {
    const { id } = await context.params;
    const workspace = await saveConnectorLoginSession(id);
    return NextResponse.json({ workspace });
  } catch (error) {
    return NextResponse.json(
      { message: error instanceof Error ? error.message : "保存会话失败。" },
      { status: 400 },
    );
  }
}
