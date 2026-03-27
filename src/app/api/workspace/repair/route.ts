import { NextResponse } from "next/server";

import { repairWorkspaceFile } from "@/lib/store";

export async function POST() {
  try {
    const workspace = await repairWorkspaceFile();
    return NextResponse.json({ workspace });
  } catch (error) {
    return NextResponse.json(
      { message: error instanceof Error ? error.message : "工作区修复失败。" },
      { status: 400 },
    );
  }
}
