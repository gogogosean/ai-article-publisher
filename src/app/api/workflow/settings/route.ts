import { NextResponse } from "next/server";

import { updateWorkflowSettings } from "@/lib/store";

export async function POST(request: Request) {
  try {
    const payload = (await request.json()) as {
      wordCountMin?: number;
      wordCountMax?: number;
    };

    if (
      typeof payload.wordCountMin !== "number" ||
      typeof payload.wordCountMax !== "number"
    ) {
      return NextResponse.json({ message: "缺少有效的字数范围。" }, { status: 400 });
    }

    const workspace = await updateWorkflowSettings({
      wordCountMin: payload.wordCountMin,
      wordCountMax: payload.wordCountMax,
    });

    return NextResponse.json({ workspace });
  } catch (error) {
    return NextResponse.json(
      { message: error instanceof Error ? error.message : "工作流设置保存失败。" },
      { status: 400 },
    );
  }
}
