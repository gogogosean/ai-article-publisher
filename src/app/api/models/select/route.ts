import { NextResponse } from "next/server";

import { selectModel } from "@/lib/store";

export async function POST(request: Request) {
  try {
    const { modelId } = (await request.json()) as { modelId?: string };

    if (!modelId) {
      return NextResponse.json({ message: "缺少 modelId。" }, { status: 400 });
    }

    const workspace = await selectModel(modelId);
    return NextResponse.json({ workspace });
  } catch (error) {
    return NextResponse.json(
      { message: error instanceof Error ? error.message : "模型切换失败。" },
      { status: 400 },
    );
  }
}
