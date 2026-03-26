import { NextResponse } from "next/server";

import { runWorkflow } from "@/lib/store";

export async function POST(request: Request) {
  try {
    const { topicId } = (await request.json().catch(() => ({}))) as {
      topicId?: string;
    };
    const workspace = await runWorkflow(topicId);
    return NextResponse.json({ workspace });
  } catch (error) {
    return NextResponse.json(
      { message: error instanceof Error ? error.message : "工作流运行失败。" },
      { status: 400 },
    );
  }
}
