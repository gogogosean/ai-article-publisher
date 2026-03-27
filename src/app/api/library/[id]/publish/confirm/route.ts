import { NextResponse } from "next/server";

import { markArticlePublished } from "@/lib/store";

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  try {
    const payload = (await request.json().catch(() => ({}))) as {
      connectorId?: string;
    };
    const { id } = await context.params;

    if (!payload.connectorId) {
      return NextResponse.json({ message: "缺少 connectorId。" }, { status: 400 });
    }

    const workspace = await markArticlePublished(id, payload.connectorId);
    return NextResponse.json({ workspace });
  } catch (error) {
    return NextResponse.json(
      { message: error instanceof Error ? error.message : "标记发布失败。" },
      { status: 400 },
    );
  }
}
