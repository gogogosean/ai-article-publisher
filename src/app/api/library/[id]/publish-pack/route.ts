import { NextResponse } from "next/server";

import { generatePublishPack } from "@/lib/store";

export async function POST(
  _request: Request,
  context: { params: Promise<{ id: string }> },
) {
  try {
    const { id } = await context.params;
    const workspace = await generatePublishPack(id);
    return NextResponse.json({ workspace });
  } catch (error) {
    return NextResponse.json(
      { message: error instanceof Error ? error.message : "生成发布包失败。" },
      { status: 400 },
    );
  }
}
