import { randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";

import { readConnectorProfile } from "@/lib/connector-profiles";
import { defaultWorkspace, minimaxModelProfile } from "@/lib/default-workspace";
import {
  getLoginSessionStatus,
  saveLoginSession,
  startLoginAssistant,
} from "@/lib/login-assistant";
import { completeWithMiniMax, hasMiniMaxApiKey } from "@/lib/minimax";
import { fetchHotTopics } from "@/lib/news";
import {
  ArticleMetric,
  ArticleRecord,
  ArticleVersion,
  ConnectorProfile,
  LogEntry,
  LogLevel,
  SkillProfile,
  TopicSignal,
  WorkspaceState,
} from "@/lib/types";

const dataDirectory = path.join(process.cwd(), "data");
const workspaceFile = path.join(dataDirectory, "workspace.json");

function cloneDefaultWorkspace() {
  return structuredClone(defaultWorkspace);
}

function currentTimestamp() {
  return new Date().toISOString();
}

async function ensureWorkspaceFile() {
  await fs.mkdir(dataDirectory, { recursive: true });

  try {
    await fs.access(workspaceFile);
  } catch {
    await fs.writeFile(
      workspaceFile,
      `${JSON.stringify(cloneDefaultWorkspace(), null, 2)}\n`,
      "utf8",
    );
  }
}

function normalizeWorkspace(workspace: WorkspaceState) {
  let changed = false;

  if (!workspace.models.some((model) => model.id === minimaxModelProfile.id)) {
    workspace.models = [minimaxModelProfile, ...workspace.models];
    changed = true;
  }

  if (hasMiniMaxApiKey() && workspace.workflow.selectedModelId === "gpt-5.4") {
    workspace.workflow.selectedModelId = minimaxModelProfile.id;
    changed = true;
  }

  if (
    !workspace.models.some((model) => model.id === workspace.workflow.selectedModelId)
  ) {
    workspace.workflow.selectedModelId = workspace.models[0]?.id ?? minimaxModelProfile.id;
    changed = true;
  }

  return { workspace, changed };
}

export async function getWorkspace(): Promise<WorkspaceState> {
  await ensureWorkspaceFile();
  const raw = await fs.readFile(workspaceFile, "utf8");

  try {
    const parsed = JSON.parse(raw) as WorkspaceState;
    const normalized = normalizeWorkspace(parsed);

    if (normalized.changed) {
      await saveWorkspace(normalized.workspace);
    }

    return normalized.workspace;
  } catch {
    const fallback = cloneDefaultWorkspace();
    await saveWorkspace(fallback);
    return fallback;
  }
}

async function saveWorkspace(workspace: WorkspaceState) {
  await fs.writeFile(workspaceFile, `${JSON.stringify(workspace, null, 2)}\n`, "utf8");
}

function addLog(
  workspace: WorkspaceState,
  level: LogLevel,
  module: string,
  message: string,
) {
  const entry: LogEntry = {
    id: randomUUID(),
    timestamp: currentTimestamp(),
    level,
    module,
    message,
  };

  workspace.logs = [entry, ...workspace.logs].slice(0, 24);
}

function recalculateOverview(workspace: WorkspaceState) {
  const draftStatuses = new Set(["drafting", "reviewing", "ready", "scheduled"]);

  workspace.overview = {
    draftCount: workspace.library.filter((article) => draftStatuses.has(article.status))
      .length,
    publishedCount: workspace.library.filter(
      (article) => article.status === "published",
    ).length,
    totalReads: workspace.library.reduce((sum, article) => sum + article.metrics.reads, 0),
    totalShares: workspace.library.reduce(
      (sum, article) => sum + article.metrics.shares,
      0,
    ),
    automationCoverage: 82,
  };
}

function countWords(content: string) {
  return content.replace(/\s+/g, "").length;
}

function excerpt(content: string, limit = 120) {
  return content.replace(/\s+/g, " ").trim().slice(0, limit);
}

function currentVersion(article: ArticleRecord) {
  return (
    article.versions.find((version) => version.id === article.currentVersionId) ??
    article.versions[article.versions.length - 1]
  );
}

function pickArticle(workspace: WorkspaceState, topicId?: string) {
  if (topicId) {
    const matched = workspace.library.find((article) => article.topicId === topicId);
    if (matched) {
      workspace.workflow.selectedArticleId = matched.id;
      workspace.workflow.selectedTopicId = topicId;
      return matched;
    }
  }

  const fallback =
    workspace.library.find((article) => article.id === workspace.workflow.selectedArticleId) ??
    workspace.library[0];

  workspace.workflow.selectedArticleId = fallback.id;
  workspace.workflow.selectedTopicId = fallback.topicId;
  return fallback;
}

function buildDraft(topic: TopicSignal, article: ArticleRecord, modelName: string) {
  return [
    `很多团队都在讨论“${topic.title}”。如果只盯着工具清单，很容易把这件事看窄。`,
    `真正值得看的，是岗位边界怎么被改写: ${topic.angle}`,
    `${modelName} 给出的初稿结论很直接: AI 更适合接手重复动作，但责任、判断和兜底会重新回到人身上。`,
    `这篇文章围绕《${article.title}》展开，不重复“AI 会不会替代人”的旧问题，而是把焦点放到组织怎么重新画责任链。`,
  ].join("\n\n");
}

function buildReview(content: string) {
  return [
    "审阅建议:",
    "1. 压缩抽象判断，补真实组织场景。",
    "2. 减少“趋势”“升级”“重塑”等泛词。",
    `3. 当前版本长度 ${content.length} 字符，适合继续做人味改写。`,
  ].join(" ");
}

function humanizeContent(content: string) {
  return content
    .replaceAll("真正值得看的，是", "更值得看的，是")
    .replaceAll("很容易把这件事看窄", "很容易把判断做窄")
    .replaceAll("更适合接手重复动作", "更适合吃掉重复动作")
    .replaceAll("重新画责任链", "重新梳理责任链");
}

function buildFinalContent(
  articleTitle: string,
  topicTitle: string,
  humanized: string,
  channelTargets: string[],
) {
  return [
    articleTitle,
    "",
    `围绕“${topicTitle}”，这版终稿保留了核心判断，但把口号感压下来了。`,
    "",
    humanized,
    "",
    `发布建议: 公众号走长文全文，小红书截取结论和案例，知乎扩展为问答版。目标渠道: ${channelTargets.join(" / ")}。`,
  ].join("\n");
}

function getModel(workspace: WorkspaceState) {
  return (
    workspace.models.find((item) => item.id === workspace.workflow.selectedModelId) ??
    workspace.models[0]
  );
}

function collectStageSkillPrompts(workspace: WorkspaceState, stageNames: string[]) {
  return workspace.skills
    .filter(
      (skill) =>
        skill.enabled && skill.stageFocus.some((stage) => stageNames.includes(stage)),
    )
    .map((skill) => `- ${skill.name}: ${skill.prompt}`)
    .join("\n");
}

async function generateMiniMaxDraft(
  workspace: WorkspaceState,
  article: ArticleRecord,
  topic: TopicSignal,
  modelId: string,
) {
  const skillPrompts = collectStageSkillPrompts(workspace, ["热点搜集", "选题整理", "初稿"]);

  return completeWithMiniMax({
    model: modelId,
    messages: [
      {
        role: "system",
        name: "EditorSystem",
        content:
          "你是资深中文科技编辑。输出要具体、克制、可发布，不要宣传腔，不要空泛三段式。",
      },
      {
        role: "user",
        name: "ContentPlanner",
        content: [
          "请围绕选题写一篇 800 到 1200 字的中文文章初稿。",
          `标题: ${article.title}`,
          `热点: ${topic.title}`,
          `角度: ${topic.angle}`,
          `目标渠道: ${article.channelTargets.join(" / ")}`,
          `标签: ${article.tags.join(" / ")}`,
          "参考 Skill:",
          skillPrompts || "- 无",
          "要求: 观点明确，句子自然，有组织场景，避免营销语气。",
        ].join("\n"),
      },
    ],
    temperature: 0.55,
  });
}

async function generateMiniMaxReview(
  workspace: WorkspaceState,
  draft: string,
  modelId: string,
) {
  const skillPrompts = collectStageSkillPrompts(workspace, ["审阅"]);

  return completeWithMiniMax({
    model: modelId,
    messages: [
      {
        role: "system",
        name: "ReviewSystem",
        content:
          "你是审稿编辑。请给出针对中文科技文章的具体审阅意见，不要空话。",
      },
      {
        role: "user",
        name: "ReviewEditor",
        content: [
          "请审阅下面的文章初稿，输出 4 到 6 条简洁的中文修改建议。",
          "如果发现 AI 腔、重复表达、逻辑跳跃或渠道不适配，明确指出。",
          "参考 Skill:",
          skillPrompts || "- 无",
          "",
          draft,
        ].join("\n"),
      },
    ],
    temperature: 0.3,
  });
}

async function generateMiniMaxHumanized(
  workspace: WorkspaceState,
  draft: string,
  reviewMemo: string,
  modelId: string,
) {
  const skillPrompts = collectStageSkillPrompts(workspace, ["审阅", "去AI痕迹"]);

  return completeWithMiniMax({
    model: modelId,
    messages: [
      {
        role: "system",
        name: "HumanizerSystem",
        content:
          "你是内容主编。请把文章改得更像真人编辑所写，减少模板化表达，只返回改写后的正文。",
      },
      {
        role: "user",
        name: "HumanizerEditor",
        content: [
          "请根据下面的审阅意见重写正文。",
          "要求: 删除空泛连接词，减少口号式句子，保留核心观点和信息密度。",
          "参考 Skill:",
          skillPrompts || "- 无",
          "",
          "审阅意见:",
          reviewMemo,
          "",
          "原文:",
          draft,
        ].join("\n"),
      },
    ],
    temperature: 0.45,
  });
}

async function generateMiniMaxFinal(
  workspace: WorkspaceState,
  article: ArticleRecord,
  topic: TopicSignal,
  rewritten: string,
  modelId: string,
) {
  const skillPrompts = collectStageSkillPrompts(workspace, ["定稿", "发布"]);

  return completeWithMiniMax({
    model: modelId,
    messages: [
      {
        role: "system",
        name: "FinalizeSystem",
        content:
          "你是发布前总编。输出可直接发布的中文终稿，包含标题和正文，不要解释过程。",
      },
      {
        role: "user",
        name: "FinalizeEditor",
        content: [
          "请把下面内容整理成发布终稿。",
          `标题必须保持为: ${article.title}`,
          `主题: ${topic.title}`,
          `目标渠道: ${article.channelTargets.join(" / ")}`,
          "要求: 开头抓人，中段具体，结尾克制；不要再输出审核说明。",
          "参考 Skill:",
          skillPrompts || "- 无",
          "",
          rewritten,
        ].join("\n"),
      },
    ],
    temperature: 0.4,
  });
}

function buildWorkflowStages(
  now: string,
  topic: TopicSignal,
  article: ArticleRecord,
  draft: string,
  review: string,
  humanized: string,
  finalContent: string,
) {
  return [
    {
      id: "news",
      name: "热点搜集",
      automation: "auto" as const,
      status: "completed" as const,
      promptSeed: "基于可信源聚合热点，过滤营销稿与低信度爆料。",
      output: `已聚合 12 条候选信息，当前主推议题为“${topic.title}”。`,
      updatedAt: now,
    },
    {
      id: "topic",
      name: "选题整理",
      automation: "auto" as const,
      status: "completed" as const,
      promptSeed: "输出切入角度、目标读者、争议点与配图方向。",
      output: `选题角度确定为: ${topic.angle}`,
      updatedAt: now,
    },
    {
      id: "draft",
      name: "初稿",
      automation: "auto" as const,
      status: "completed" as const,
      promptSeed: "根据目标渠道生成首版正文和标题备选。",
      output: excerpt(draft),
      updatedAt: now,
    },
    {
      id: "review",
      name: "审阅",
      automation: "auto" as const,
      status: "completed" as const,
      promptSeed: "检查结构、事实表达、重复用词和攻击性风险。",
      output: excerpt(review),
      updatedAt: now,
    },
    {
      id: "humanize",
      name: "去AI痕迹",
      automation: "auto" as const,
      status: "completed" as const,
      promptSeed: "减少 AI 套话和宣传式语感，保留核心判断。",
      output: excerpt(humanized),
      updatedAt: now,
    },
    {
      id: "finalize",
      name: "定稿",
      automation: "auto" as const,
      status: "completed" as const,
      promptSeed: "按目标平台输出终稿、摘要、标签和配图建议。",
      output: excerpt(finalContent),
      updatedAt: now,
    },
    {
      id: "publish",
      name: "发布",
      automation: "human-gate" as const,
      status: "manual" as const,
      promptSeed: "读取预定义账号配置，先做登录预检，再执行人工确认发布。",
      output: `发布动作保留人工确认，适配渠道: ${article.channelTargets.join(" / ")}。`,
      updatedAt: now,
    },
  ];
}

function findConnector(workspace: WorkspaceState, connectorId: string) {
  const connector = workspace.connectors.find((item) => item.id === connectorId);

  if (!connector) {
    throw new Error("指定渠道不存在。");
  }

  return connector;
}

export async function selectModel(modelId: string) {
  const workspace = await getWorkspace();
  const model = workspace.models.find((item) => item.id === modelId);

  if (!model) {
    throw new Error("指定模型不存在。");
  }

  workspace.workflow.selectedModelId = modelId;
  addLog(workspace, "info", "model", `当前写作模型已切换到 ${model.name}。`);
  await saveWorkspace(workspace);
  return workspace;
}

export async function createSkill(input: {
  name: string;
  purpose: string;
  prompt: string;
}) {
  const workspace = await getWorkspace();

  const skill: SkillProfile = {
    id: randomUUID(),
    name: input.name.trim(),
    purpose: input.purpose.trim(),
    prompt: input.prompt.trim(),
    stageFocus: ["审阅", "去AI痕迹"],
    enabled: true,
    provenance: "custom",
    updatedAt: currentTimestamp(),
  };

  workspace.skills = [skill, ...workspace.skills];
  addLog(workspace, "success", "skill", `已创建自定义 Skill: ${skill.name}。`);
  await saveWorkspace(workspace);
  return workspace;
}

export async function refreshHotTopics() {
  const workspace = await getWorkspace();
  const hotTopics = await fetchHotTopics();

  if (hotTopics.length === 0) {
    addLog(workspace, "warning", "topics", "未从预定义新闻源抓到可用热点，保留原有选题。");
    await saveWorkspace(workspace);
    return workspace;
  }

  workspace.hotTopics = hotTopics;
  workspace.workflow.selectedTopicId = hotTopics[0].id;

  const matchingArticle = workspace.library.find(
    (article) => article.topicId === hotTopics[0].id,
  );

  if (!matchingArticle) {
    workspace.workflow.selectedArticleId = workspace.library[0]?.id ?? "";
  }

  addLog(
    workspace,
    "success",
    "topics",
    `已从预定义 RSS 源刷新 ${hotTopics.length} 条热点，当前首条为《${hotTopics[0].title}》。`,
  );

  await saveWorkspace(workspace);
  return workspace;
}

export async function runWorkflow(topicId?: string) {
  const workspace = await getWorkspace();
  const article = pickArticle(workspace, topicId);
  const topic =
    workspace.hotTopics.find((item) => item.id === workspace.workflow.selectedTopicId) ??
    workspace.hotTopics[0];
  const model = getModel(workspace);
  const now = currentTimestamp();

  let draft = buildDraft(topic, article, model.name);
  let reviewed = buildReview(draft);
  let humanized = humanizeContent(draft);
  let finalContent = buildFinalContent(
    article.title,
    topic.title,
    humanized,
    article.channelTargets,
  );

  if (model.id === minimaxModelProfile.id && hasMiniMaxApiKey()) {
    try {
      const draftResult = await generateMiniMaxDraft(
        workspace,
        article,
        topic,
        model.id,
      );
      draft = draftResult.content;

      const reviewResult = await generateMiniMaxReview(workspace, draft, model.id);
      reviewed = reviewResult.content;

      const humanizedResult = await generateMiniMaxHumanized(
        workspace,
        draft,
        reviewed,
        model.id,
      );
      humanized = humanizedResult.content;

      const finalResult = await generateMiniMaxFinal(
        workspace,
        article,
        topic,
        humanized,
        model.id,
      );
      finalContent = finalResult.content;

      addLog(
        workspace,
        "success",
        "model",
        `MiniMax M2.7 实际生成完成，总字数 ${countWords(finalContent)}。`,
      );
    } catch (error) {
      addLog(
        workspace,
        "warning",
        "model",
        `MiniMax 调用失败，已回退到本地演示流程: ${
          error instanceof Error ? error.message : "unknown error"
        }`,
      );
    }
  } else if (model.id === minimaxModelProfile.id) {
    addLog(
      workspace,
      "warning",
      "model",
      "检测到你选择了 MiniMax M2.7，但本地缺少 MINIMAX_API_KEY，已回退到演示流程。",
    );
  }

  workspace.workflow.lastRunAt = now;
  workspace.workflow.stages = buildWorkflowStages(
    now,
    topic,
    article,
    draft,
    reviewed,
    humanized,
    finalContent,
  );

  const version: ArticleVersion = {
    id: randomUUID(),
    label: `V${article.versions.length + 1} 工作流稿`,
    stage: "定稿",
    createdAt: now,
    modelId: model.id,
    author: "AI",
    summary: `基于 ${model.name} 完成热点到终稿的自动工作流。`,
    wordCount: countWords(finalContent),
    content: finalContent,
  };

  article.versions = [version, ...article.versions];
  article.currentVersionId = version.id;
  article.updatedAt = now;
  article.status = "ready";

  addLog(workspace, "success", "workflow", `${article.title} 已完成新一轮自动写作流程。`);
  addLog(workspace, "success", "humanizer", "已对新稿执行人味清洗与终稿整理。");

  recalculateOverview(workspace);
  await saveWorkspace(workspace);
  return workspace;
}

export async function prepareConnector(connectorId: string) {
  const workspace = await getWorkspace();
  const connector = findConnector(workspace, connectorId);

  connector.lastCheckAt = currentTimestamp();
  connector.status = connector.riskLevel === "high" ? "manual-step" : "ready";

  const profile = await readConnectorProfile(connector.accountAlias);
  const profileStatus = profile ? "已读取私有账号配置" : "未找到本地账号配置";
  const modeText: Record<ConnectorProfile["loginMode"], string> = {
    "cookie-reuse": "优先复用浏览器会话",
    "password-fill": "仅执行凭据填充与安全检查",
    "manual-assist": "进入人工辅助登录模式",
  };

  addLog(
    workspace,
    connector.riskLevel === "high" ? "warning" : "success",
    "connector",
    `${connector.name} 已预检。${profileStatus}，当前策略为“${modeText[connector.loginMode]}”。`,
  );

  await saveWorkspace(workspace);
  return workspace;
}

export async function startConnectorLoginSession(connectorId: string) {
  const workspace = await getWorkspace();
  const connector = findConnector(workspace, connectorId);
  const profile = await readConnectorProfile(connector.accountAlias);

  if (!profile) {
    throw new Error(
      `未找到账号别名 ${connector.accountAlias} 的本地配置，请创建 config/connector-profiles.local.json。`,
    );
  }

  const result = await startLoginAssistant(connectorId, profile);
  connector.lastCheckAt = currentTimestamp();
  connector.status = "manual-step";

  addLog(
    workspace,
    "info",
    "connector",
    `${connector.name} 登录助手已启动，登录页 ${result.loginUrl} 已打开。完成验证码或 2FA 后请点击“保存会话”。`,
  );

  await saveWorkspace(workspace);
  return workspace;
}

export async function saveConnectorLoginSession(connectorId: string) {
  const workspace = await getWorkspace();
  const connector = findConnector(workspace, connectorId);
  const result = await saveLoginSession(connectorId);

  connector.lastCheckAt = result.updatedAt;
  connector.status = "ready";

  addLog(
    workspace,
    "success",
    "connector",
    `${connector.name} 会话已保存到 ${result.path}，后续可优先复用登录状态。`,
  );

  await saveWorkspace(workspace);
  return workspace;
}

export async function checkConnectorLoginSession(connectorId: string) {
  const workspace = await getWorkspace();
  const connector = findConnector(workspace, connectorId);
  const status = await getLoginSessionStatus(connectorId);

  connector.lastCheckAt = currentTimestamp();
  connector.status = status.exists ? "ready" : "manual-step";

  addLog(
    workspace,
    status.exists ? "success" : "warning",
    "connector",
    status.exists
      ? `${connector.name} 已检测到本地会话文件，最近更新时间 ${status.updatedAt}。`
      : `${connector.name} 还没有可复用会话，请先启动登录助手。`,
  );

  await saveWorkspace(workspace);
  return workspace;
}

export async function createSnapshot(articleId: string) {
  const workspace = await getWorkspace();
  const article = workspace.library.find((item) => item.id === articleId);

  if (!article) {
    throw new Error("文章不存在。");
  }

  const baseVersion = currentVersion(article);
  const now = currentTimestamp();

  const snapshotVersion: ArticleVersion = {
    id: randomUUID(),
    label: `V${article.versions.length + 1} 快照`,
    stage: "快照",
    createdAt: now,
    modelId: baseVersion.modelId,
    author: "Editor",
    summary: "手动创建版本快照，便于回滚和对比。",
    wordCount: baseVersion.wordCount,
    content: baseVersion.content,
  };

  article.versions = [snapshotVersion, ...article.versions];
  article.currentVersionId = snapshotVersion.id;
  article.updatedAt = now;

  addLog(workspace, "info", "library", `已为《${article.title}》创建版本快照。`);
  await saveWorkspace(workspace);
  return workspace;
}

function bumpMetric(metrics: ArticleMetric, multiplier: number) {
  return {
    reads: metrics.reads + 120 * multiplier,
    likes: metrics.likes + 13 * multiplier,
    shares: metrics.shares + 9 * multiplier,
    favorites: metrics.favorites + 11 * multiplier,
    comments: metrics.comments + 2 * multiplier,
  };
}

export async function refreshAnalytics() {
  const workspace = await getWorkspace();

  workspace.library = workspace.library.map((article, index) => ({
    ...article,
    metrics: bumpMetric(article.metrics, index + 1),
    updatedAt: currentTimestamp(),
  }));

  recalculateOverview(workspace);
  addLog(workspace, "info", "analytics", "阅读、点赞和转发数据已完成一次回流刷新。");

  await saveWorkspace(workspace);
  return workspace;
}
