import { NextResponse } from "next/server";

import { refreshHotTopics } from "@/lib/store";
import { TopicDomainId } from "@/lib/types";

export async function POST(request: Request) {
  try {
    const payload = (await request.json().catch(() => ({}))) as {
      domainId?: TopicDomainId;
    };
    const workspace = await refreshHotTopics(payload.domainId);
    return NextResponse.json({ workspace });
  } catch (error) {
    return NextResponse.json(
      { message: error instanceof Error ? error.message : "热点刷新失败。" },
      { status: 400 },
    );
  }
}
