import { NextResponse } from "next/server";

import { refreshHotTopics } from "@/lib/store";

export async function POST() {
  try {
    const workspace = await refreshHotTopics();
    return NextResponse.json({ workspace });
  } catch (error) {
    return NextResponse.json(
      { message: error instanceof Error ? error.message : "热点刷新失败。" },
      { status: 400 },
    );
  }
}
