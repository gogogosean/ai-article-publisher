import { randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";

import { defaultWorkspace } from "@/lib/default-workspace";
import {
  ArticleMetric,
  ArticleRecord,
  ArticleVersion,
  ConnectorProfile,
  LogEntry,
  LogLevel,
  SkillProfile,
  WorkspaceState,
} from "@/lib/types";

const dataDirectory = path.join(process.cwd(), "data");
const workspaceFile = path.join(dataDirectory, "workspace.json");

function cloneDefaultWorkspace() {
  return structuredClone(defaultWorkspace);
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

export async function getWorkspace(): Promise<WorkspaceState> {
  await ensureWorkspaceFile();
  const raw = await fs.readFile(workspaceFile, "utf8");

  try {
    return JSON.parse(raw) as WorkspaceState;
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
    timestamp: new Date().toISOString(),
    level,
    module,
    message,
  };

  workspace.logs = [entry, ...workspace.logs].slice(0, 18);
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

function excerpt(content: string) {
  return content.slice(0, 96).trim();
}

function humanizeContent(content: string) {
  return content
    .replaceAll("这不仅意味着", "这不只是")
    .replaceAll("而且意味着", "更直接地说")
    .replaceAll("全面升级", "被重新梳理")
    .replaceAll("问题不在于", "真正要问的不是")
    .replaceAll("具备足够成熟的", "有没有把")
    .replaceAll("工作流", "流程")
    .replaceAll("如果把智能体看成新的执行层，你会发现", "把智能体当成新的执行层后，")
    .replaceAll("正在积极拥抱", "开始接入");
}

function buildDraft(topicTitle: string, angle: string, modelName: string) {
  return [
    `很多团队都在讨论“${topicTitle}”。如果只盯着工具清单，很容易把这件事看窄。`,
    `真正值得看的，是岗位边界怎么被改写: ${angle}`,
    `${modelName} 给出的初稿结论很直接: AI 更适合吞掉重复动作，但责任、判断和兜底会重新回到人身上。`,
    "这篇文章不打算重复“AI 替代人”的旧问题，而是把焦点放到组织怎么重画责任链。",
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
    updatedAt: new Date().toISOString(),
  };

  workspace.skills = [skill, ...workspace.skills];
  addLog(workspace, "success", "skill", `已创建自定义 Skill: ${skill.name}。`);
  await saveWorkspace(workspace);
  return workspace;
}

export async function runWorkflow(topicId?: string) {
  const workspace = await getWorkspace();
  const article = pickArticle(workspace, topicId);
  const topic =
    workspace.hotTopics.find((item) => item.id === workspace.workflow.selectedTopicId) ??
    workspace.hotTopics[0];
  const model =
    workspace.models.find((item) => item.id === workspace.workflow.selectedModelId) ??
    workspace.models[0];

  const now = new Date().toISOString();
  const draft = buildDraft(topic.title, topic.angle, model.name);
  const reviewed = buildReview(draft);
  const humanized = humanizeContent(draft);
  const finalContent = buildFinalContent(
    article.title,
    topic.title,
    humanized,
    article.channelTargets,
  );

  workspace.workflow.lastRunAt = now;
  workspace.workflow.stages = [
    {
      id: "news",
      name: "热点搜集",
      automation: "auto",
      status: "completed",
      promptSeed: "基于可信源聚合热点，过滤营销稿与低信度爆料。",
      output: `已聚合 12 条候选信息，当前主推议题为“${topic.title}”。`,
      updatedAt: now,
    },
    {
      id: "topic",
      name: "选题整理",
      automation: "auto",
      status: "completed",
      promptSeed: "输出切入角度、目标读者、争议点与配图方向。",
      output: `选题角度确定为: ${topic.angle}`,
      updatedAt: now,
    },
    {
      id: "draft",
      name: "初稿",
      automation: "auto",
      status: "completed",
      promptSeed: "根据目标渠道生成首版正文和标题备选。",
      output: excerpt(draft),
      updatedAt: now,
    },
    {
      id: "review",
      name: "审阅",
      automation: "auto",
      status: "completed",
      promptSeed: "检查结构、事实表达、重复用词和攻击性风险。",
      output: reviewed,
      updatedAt: now,
    },
    {
      id: "humanize",
      name: "去AI痕迹",
      automation: "auto",
      status: "completed",
      promptSeed: "减少 AI 套话和宣传式语感，保留核心判断。",
      output: excerpt(humanized),
      updatedAt: now,
    },
    {
      id: "finalize",
      name: "定稿",
      automation: "auto",
      status: "completed",
      promptSeed: "按目标平台输出终稿、摘要、标签和配图建议。",
      output: `终稿已生成，适配渠道: ${article.channelTargets.join(" / ")}。`,
      updatedAt: now,
    },
    {
      id: "publish",
      name: "发布",
      automation: "human-gate",
      status: "manual",
      promptSeed: "读取预定义账号配置，先做登录预检，再执行人工确认发布。",
      output: "发布动作保留人工确认，账号异常时自动降级为导出发布包。",
      updatedAt: now,
    },
  ];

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
  const connector = workspace.connectors.find((item) => item.id === connectorId);

  if (!connector) {
    throw new Error("指定渠道不存在。");
  }

  connector.lastCheckAt = new Date().toISOString();
  connector.status = connector.riskLevel === "high" ? "manual-step" : "ready";

  const modeText: Record<ConnectorProfile["loginMode"], string> = {
    "cookie-reuse": "优先复用浏览器会话",
    "password-fill": "仅执行凭据填充与安全检查",
    "manual-assist": "进入人工辅助登录模式",
  };

  addLog(
    workspace,
    connector.riskLevel === "high" ? "warning" : "success",
    "connector",
    `${connector.name} 已读取 ${connector.credentialProfilePath} 中的账号别名 ${connector.accountAlias}，${modeText[connector.loginMode]}。`,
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
  const now = new Date().toISOString();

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
    updatedAt: new Date().toISOString(),
  }));

  recalculateOverview(workspace);
  addLog(workspace, "info", "analytics", "阅读、点赞和转发数据已完成一次回流刷新。");

  await saveWorkspace(workspace);
  return workspace;
}
