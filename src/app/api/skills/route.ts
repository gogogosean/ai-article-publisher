import { NextResponse } from "next/server";

import { createSkill } from "@/lib/store";

export async function POST(request: Request) {
  try {
    const payload = (await request.json()) as {
      name?: string;
      purpose?: string;
      prompt?: string;
      executionRules?: string;
    };

    if (!payload.name || !payload.purpose || !payload.prompt) {
      return NextResponse.json({ message: "Skill 参数不完整。" }, { status: 400 });
    }

    const workspace = await createSkill({
      name: payload.name,
      purpose: payload.purpose,
      prompt: payload.prompt,
      executionRules: payload.executionRules,
    });

    return NextResponse.json({ workspace });
  } catch (error) {
    return NextResponse.json(
      { message: error instanceof Error ? error.message : "创建 Skill 失败。" },
      { status: 400 },
    );
  }
}
