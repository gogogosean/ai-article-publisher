import { NextResponse } from "next/server";

import { refreshAnalytics } from "@/lib/store";

export async function POST() {
  try {
    const workspace = await refreshAnalytics();
    return NextResponse.json({ workspace });
  } catch (error) {
    return NextResponse.json(
      { message: error instanceof Error ? error.message : "数据刷新失败。" },
      { status: 400 },
    );
  }
}
