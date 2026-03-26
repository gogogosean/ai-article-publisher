import { NextResponse } from "next/server";

import { createSnapshot } from "@/lib/store";

export async function POST(
  _request: Request,
  context: { params: Promise<{ id: string }> },
) {
  try {
    const { id } = await context.params;
    const workspace = await createSnapshot(id);
    return NextResponse.json({ workspace });
  } catch (error) {
    return NextResponse.json(
      { message: error instanceof Error ? error.message : "创建快照失败。" },
      { status: 400 },
    );
  }
}
