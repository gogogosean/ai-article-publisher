import { randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";

import { readConnectorProfile } from "@/lib/connector-profiles";
import {
  defaultWorkspace,
  minimaxModelProfile,
  presetSkills,
} from "@/lib/default-workspace";
import {
  getLoginSessionStatus,
  saveLoginSession,
  startLoginAssistant,
} from "@/lib/login-assistant";
import { defaultNewsDomainId, getNewsDomainLabel } from "@/lib/news-domains";
import { refreshAnalyticsMetrics } from "@/lib/analytics";
import { completeWithMiniMax, hasMiniMaxApiKey } from "@/lib/minimax";
import { fetchHotTopics } from "@/lib/news";
import {
  ArticleRecord,
  ArticleVersion,
  ConnectorProfile,
  LogEntry,
  LogLevel,
  PublishChannelPack,
  PublishPack,
  SkillProfile,
  TopicDomainId,
  TopicSignal,
  WorkflowWordCountRange,
  WorkspaceState,
} from "@/lib/types";

const dataDirectory = path.join(process.cwd(), "data");
const workspaceFile = path.join(dataDirectory, "workspace.json");
const publishPackDirectory = path.join(dataDirectory, "publish-packs");
const backupDirectory = path.join(dataDirectory, "backups");

function cloneDefaultWorkspace() {
  return structuredClone(defaultWorkspace);
}

function currentTimestamp() {
  return new Date().toISOString();
}

function sanitizeReasoningArtifacts(input: string) {
  return input
    .replace(/<think>[\s\S]*?<\/think>/gi, "")
    .replace(/```(?:markdown|md|text)?/gi, "")
    .trim();
}

function sanitizeFreshnessClaims(input: string) {
  return input
    .replace(
      /\*?本文信息截至20\d{2}年[^。\n]*?公开版本为准。如有更新，欢迎在评论区补充。\*?/g,
      "",
    )
    .replace(
      /\*?本文信息截至20\d{2}年[^。\n]*?功能以公开版本为准。如有更新，欢迎在评论区补充。\*?/g,
      "",
    )
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function sanitizeGeneratedText(input: string) {
  return sanitizeFreshnessClaims(sanitizeReasoningArtifacts(input));
}

async function writeUtf8Atomic(filePath: string, content: string) {
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  const tempPath = `${filePath}.tmp-${process.pid}-${Date.now()}`;
  await fs.writeFile(tempPath, content, "utf8");
  await fs.rename(tempPath, filePath);
}

async function backupFile(filePath: string, prefix: string) {
  try {
    await fs.access(filePath);
  } catch {
    return null;
  }

  await fs.mkdir(backupDirectory, { recursive: true });
  const backupPath = path.join(
    backupDirectory,
    `${prefix}-${currentTimestamp().replace(/[:.]/g, "-")}.json`,
  );
  await fs.copyFile(filePath, backupPath);
  return backupPath;
}

function normalizeWordCountValue(value: number, fallback: number) {
  if (!Number.isFinite(value)) {
    return fallback;
  }

  return Math.min(5000, Math.max(300, Math.round(value)));
}

function sanitizeWordCountRange(range?: Partial<WorkflowWordCountRange> | null) {
  const min = normalizeWordCountValue(range?.min ?? 1200, 1200);
  const maxCandidate = normalizeWordCountValue(range?.max ?? 1800, 1800);
  const max = Math.max(min + 100, maxCandidate);

  return { min, max };
}

function inferChannelPublicationStatus(
  articleStatus: ArticleRecord["status"],
  channel: PublishChannelPack,
) {
  if (channel.publicationStatus === "published") {
    return "published" as const;
  }

  return articleStatus === "published" ? ("published" as const) : ("pending" as const);
}

function deriveArticleStatusFromChannels(
  fallbackStatus: ArticleRecord["status"],
  channels: PublishChannelPack[],
): ArticleRecord["status"] {
  if (channels.length === 0) {
    return fallbackStatus;
  }

  const publishedCount = channels.filter(
    (channel) => channel.publicationStatus === "published",
  ).length;

  if (publishedCount === channels.length) {
    return "published";
  }

  if (publishedCount > 0) {
    return "partial-published";
  }

  return fallbackStatus === "published" ? "ready" : fallbackStatus;
}

function mergePresetSkills(skills: SkillProfile[]) {
  let changed = false;
  const presetMap = new Map(presetSkills.map((skill) => [skill.id, skill]));
  const seenPresetIds = new Set<string>();

  const normalized = skills.map((skill) => {
    if (skill.provenance === "preset") {
      const preset = presetMap.get(skill.id);

      if (!preset) {
        return {
          ...skill,
          playbook: skill.playbook ?? [],
          deliverables: skill.deliverables ?? [],
        };
      }

      seenPresetIds.add(skill.id);
      const merged: SkillProfile = {
        ...preset,
        enabled: skill.enabled,
      };

      if (JSON.stringify(skill) !== JSON.stringify(merged)) {
        changed = true;
      }

      return merged;
    }

    const normalizedCustom: SkillProfile = {
      ...skill,
      playbook: skill.playbook ?? [],
      deliverables: skill.deliverables ?? [],
    };

    if (JSON.stringify(skill) !== JSON.stringify(normalizedCustom)) {
      changed = true;
    }

    return normalizedCustom;
  });

  const missingPresets = presetSkills.filter((skill) => !seenPresetIds.has(skill.id));

  if (missingPresets.length > 0) {
    changed = true;
  }

  return {
    skills: [...normalized, ...missingPresets],
    changed,
  };
}

async function ensureWorkspaceFile() {
  await fs.mkdir(dataDirectory, { recursive: true });

  try {
    await fs.access(workspaceFile);
  } catch {
    await writeUtf8Atomic(
      workspaceFile,
      `${JSON.stringify(cloneDefaultWorkspace(), null, 2)}\n`,
    );
  }
}

function normalizeWorkspace(workspace: WorkspaceState) {
  let changed = false;
  const legacyTopicSummaryMap = new Map(
    [
      [
        "topic-agent-commerce",
        "多家内容、客服与电商团队开始把 AI 智能体接入标准化运营流程，焦点已经从“能不能替人”转向“哪些重复任务会先被机器接管，以及人工判断还留在哪些关键节点”。",
      ],
      [
        "topic-ai-browser",
        "新一轮 AI 浏览器与 AI 助手产品把搜索、阅读、笔记、写作和协作塞进同一界面，竞争点不再只是入口流量，而是谁先拿下用户的完整工作流。",
      ],
      [
        "topic-foundation-model-roi",
        "越来越多企业开始用速度、成本、稳定性和合规可控性重新评估大模型，不再只比较参数和榜单，而是比较谁更适合真实交付场景。",
      ],
    ] satisfies Array<[string, string]>,
  );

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

  if (!workspace.workflow.selectedDomainId) {
    workspace.workflow.selectedDomainId = defaultNewsDomainId;
    changed = true;
  }

  const normalizedWordCount = sanitizeWordCountRange(workspace.workflow.wordCount);
  if (JSON.stringify(workspace.workflow.wordCount) !== JSON.stringify(normalizedWordCount)) {
    workspace.workflow.wordCount = normalizedWordCount;
    changed = true;
  }

  const normalizedSkills = mergePresetSkills(workspace.skills);
  if (normalizedSkills.changed) {
    workspace.skills = normalizedSkills.skills;
    changed = true;
  }

  workspace.hotTopics = workspace.hotTopics.map((topic) => {
    const explicitSummary = topic.summary?.trim();
    const explicitNewsSummary = topic.newsSummary?.trim();
    const fallbackNewsSummary =
      explicitNewsSummary ||
      legacyTopicSummaryMap.get(topic.id) ||
      explicitSummary ||
      topic.title.trim();
    const normalizedTopic: TopicSignal = {
      ...topic,
      domainId: topic.domainId ?? workspace.workflow.selectedDomainId ?? defaultNewsDomainId,
      summary: fallbackNewsSummary,
      newsSummary: fallbackNewsSummary,
    };

    if (JSON.stringify(topic) !== JSON.stringify(normalizedTopic)) {
      changed = true;
    }

    return normalizedTopic;
  });

  workspace.library = workspace.library.map((article) => {
    const current = article as ArticleRecord & { publishPack?: PublishPack | null };
    const linkedTopic = workspace.hotTopics.find((topic) => topic.id === current.topicId);
    let nextArticle: ArticleRecord = {
      ...current,
      title:
        linkedTopic &&
        (current.title === "把新闻本身转成可写角度，重点解释它会影响谁、为什么现在发生。" ||
          !current.title.trim())
          ? deriveArticleTitle(linkedTopic)
          : current.title,
      publishPack: typeof current.publishPack === "undefined" ? null : current.publishPack,
      versions: current.versions.map((version) => ({
        ...version,
        summary: sanitizeGeneratedText(version.summary),
        content: sanitizeGeneratedText(version.content),
      })),
    };

    if (typeof current.publishPack === "undefined") {
      changed = true;
    }

    if (nextArticle.title !== current.title) {
      changed = true;
    }

    if (JSON.stringify(current.versions) !== JSON.stringify(nextArticle.versions)) {
      changed = true;
    }

    if (nextArticle.publishPack) {
      const normalizedChannels = nextArticle.publishPack.channels.map((channel) => {
        const normalizedChannel: PublishChannelPack = {
          ...channel,
          headline: sanitizeGeneratedText(channel.headline),
          summary: sanitizeGeneratedText(channel.summary),
          opening: sanitizeGeneratedText(channel.opening),
          coverLine: sanitizeGeneratedText(channel.coverLine),
          reviewNote: sanitizeGeneratedText(channel.reviewNote),
          pasteContent: sanitizeGeneratedText(channel.pasteContent),
          publicationStatus: inferChannelPublicationStatus(nextArticle.status, channel),
          publishedAt:
            channel.publishedAt ??
            (inferChannelPublicationStatus(nextArticle.status, channel) === "published"
              ? nextArticle.updatedAt
              : null),
        };

        if (JSON.stringify(channel) !== JSON.stringify(normalizedChannel)) {
          changed = true;
        }

        return normalizedChannel;
      });

      nextArticle = {
        ...nextArticle,
        publishPack: {
          ...nextArticle.publishPack,
          channels: normalizedChannels,
        },
      };

      const derivedStatus = deriveArticleStatusFromChannels(
        nextArticle.status,
        normalizedChannels,
      );
      if (derivedStatus !== nextArticle.status) {
        nextArticle.status = derivedStatus;
        changed = true;
      }
    }

    return nextArticle;
  });

  workspace.connectors = workspace.connectors.map((connector) => {
    const current = connector as ConnectorProfile & {
      publishUrl?: string;
      minPublishIntervalMinutes?: number;
      recommendedDailyLimit?: number;
    };

    if (
      typeof current.publishUrl !== "undefined" &&
      typeof current.minPublishIntervalMinutes !== "undefined" &&
      typeof current.recommendedDailyLimit !== "undefined"
    ) {
      return current;
    }

    changed = true;
    return {
      ...current,
      publishUrl: resolveConnectorPublishUrl(current.id),
      minPublishIntervalMinutes: current.riskLevel === "high" ? 180 : 120,
      recommendedDailyLimit: current.riskLevel === "high" ? 3 : 4,
    };
  });

  workspace.logs = workspace.logs.map((log) => {
    const normalizedMessage = repairLegacyLogMessage(log.module, log.message);

    if (normalizedMessage !== log.message) {
      changed = true;
      return {
        ...log,
        message: normalizedMessage,
      };
    }

    return log;
  });

  const dedupedLogs: LogEntry[] = [];
  const seenLogs = new Set<string>();
  for (const log of workspace.logs) {
    const dedupeKey = `${log.timestamp}::${log.level}::${log.module}::${log.message}`;
    if (seenLogs.has(dedupeKey)) {
      changed = true;
      continue;
    }

    const previous = dedupedLogs[dedupedLogs.length - 1];
    if (
      previous &&
      previous.level === log.level &&
      previous.module === log.module &&
      previous.message === log.message
    ) {
      changed = true;
      continue;
    }

    seenLogs.add(dedupeKey);
    dedupedLogs.push(log);
  }
  workspace.logs = dedupedLogs.slice(0, 24);

  return { workspace, changed };
}

function repairPresetModels(workspace: WorkspaceState) {
  const defaults = new Map(defaultWorkspace.models.map((model) => [model.id, model]));

  workspace.models = workspace.models.map((model) => {
    const baseline = defaults.get(model.id);
    if (!baseline) {
      return model;
    }

    return {
      ...baseline,
      status: model.status,
      temperature: model.temperature,
      maxTokens: model.maxTokens,
    };
  });
}

function repairPresetConnectors(workspace: WorkspaceState) {
  const defaults = new Map(defaultWorkspace.connectors.map((connector) => [connector.id, connector]));

  workspace.connectors = workspace.connectors.map((connector) => {
    const baseline = defaults.get(connector.id);
    if (!baseline) {
      return connector;
    }

    return {
      ...baseline,
      status: connector.status,
      loginMode: connector.loginMode,
      accountAlias: connector.accountAlias,
      lastCheckAt: connector.lastCheckAt,
      publishUrl: connector.publishUrl,
      minPublishIntervalMinutes: connector.minPublishIntervalMinutes,
      recommendedDailyLimit: connector.recommendedDailyLimit,
    };
  });
}

function repairWorkflowMetadata(workspace: WorkspaceState) {
  const defaultStageMap = new Map(
    defaultWorkspace.workflow.stages.map((stage) => [stage.id, stage]),
  );

  workspace.workflow.complianceNote = defaultWorkspace.workflow.complianceNote;
  workspace.workflow.stages = workspace.workflow.stages.map((stage) => {
    const baseline = defaultStageMap.get(stage.id);
    if (!baseline) {
      return {
        ...stage,
        output: sanitizeReasoningArtifacts(stage.output),
      };
    }

    return {
      ...stage,
      name: baseline.name,
      automation: baseline.automation,
      promptSeed: baseline.promptSeed,
      output: sanitizeReasoningArtifacts(stage.output),
    };
  });
}

function repairLibraryArtifacts(workspace: WorkspaceState) {
  workspace.library = workspace.library.map((article) => ({
    ...article,
    publishPack: article.publishPack
      ? {
          ...article.publishPack,
          channels: article.publishPack.channels.map((channel) => ({
            ...channel,
            headline: sanitizeGeneratedText(channel.headline),
            summary: sanitizeGeneratedText(channel.summary),
            opening: sanitizeGeneratedText(channel.opening),
            coverLine: sanitizeGeneratedText(channel.coverLine),
            reviewNote: sanitizeGeneratedText(channel.reviewNote),
            pasteContent: sanitizeGeneratedText(channel.pasteContent),
          })),
        }
      : null,
    versions: article.versions.map((version) => ({
      ...version,
      summary: sanitizeGeneratedText(version.summary),
      content: sanitizeGeneratedText(version.content),
    })),
  }));
}

function repairWorkspaceState(workspace: WorkspaceState) {
  repairPresetModels(workspace);
  repairPresetConnectors(workspace);
  repairWorkflowMetadata(workspace);
  repairLibraryArtifacts(workspace);
  workspace.guardrails = [...defaultWorkspace.guardrails];
  /*
  if (workspace.logs[1]?.module === "workflow") {
    workspace.logs[1].message = `${article.title} 已完成新一轮自动写作流程。`;
  }
  if (workspace.logs[0]?.module === "humanizer") {
    workspace.logs[0].message = "已对新稿执行人味清洗与终稿整理。";
  }

  */
  recalculateOverview(workspace);
  return workspace;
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
    await backupFile(workspaceFile, "workspace-corrupted");
    const fallback = cloneDefaultWorkspace();
    await saveWorkspace(fallback);
    return fallback;
  }
}

async function saveWorkspace(workspace: WorkspaceState) {
  await writeUtf8Atomic(workspaceFile, `${JSON.stringify(workspace, null, 2)}\n`);
}

export async function repairWorkspaceFile() {
  const backupPath = await backupFile(workspaceFile, "workspace-manual-repair");
  const workspace = repairWorkspaceState(await getWorkspace());
  addLog(
    workspace,
    "success",
    "workspace",
    backupPath
      ? `工作区文件已完成编码修复与重写，备份保存在 ${backupPath}。`
      : "工作区文件已完成编码修复与重写。",
  );
  /*
  if (workspace.logs[0]) {
    workspace.logs[0].message = backupPath
      ? `工作区文件已完成修复并重写，备份保存在 ${backupPath}。`
      : "工作区文件已完成修复并重写。";
  }
  if (workspace.logs[0]?.module === "connector") {
    workspace.logs[0].message = `${connector.name} 已完成登录预检。${profileStatus}，当前策略为“${modeText[connector.loginMode]}”。`;
  }

  */
  if (workspace.logs[0]) {
    workspace.logs[0].message = backupPath
      ? `工作区文件已完成修复并重写，备份保存在 ${backupPath}。`
      : "工作区文件已完成修复并重写。";
  }
  if (workspace.logs[0]) {
    workspace.logs[0].message = backupPath
      ? `工作区文件已完成修复并重写，备份保存在 ${backupPath}。`
      : "工作区文件已完成修复并重写。";
  }
  await saveWorkspace(workspace);
  return workspace;
}

function repairLegacyLogMessage(module: string, message: string) {
  if (!message) {
    return message;
  }

  if (module === "workspace" && message.includes("宸ヤ綔鍖烘枃浠")) {
    const backupPath = message.match(/[A-Za-z]:[^ ]+\.json/)?.[0];
    return backupPath
      ? `工作区文件已完成修复并重写，备份保存在 ${backupPath}。`
      : "工作区文件已完成修复并重写。";
  }

  if (module === "workflow" && message.includes("宸插畬鎴愭柊涓€杞")) {
    const articleTitle = message.replace(/\s*宸插畬鎴愭柊涓€杞[\s\S]*$/, "").trim();
    return articleTitle
      ? `${articleTitle} 已完成新一轮自动写作流程。`
      : "已完成新一轮自动写作流程。";
  }

  if (module === "humanizer" && message.includes("浜哄懗娓呮礂")) {
    return "已对新稿执行人味清洗与终稿整理。";
  }

  if (module === "skill" && message.includes("Skill")) {
    const skillName = message.match(/Skill:\s*(.+?)(?:銆|。)?$/)?.[1]?.trim();
    return skillName ? `已创建自定义 Skill: ${skillName}。` : "已创建自定义 Skill。";
  }

  if (module === "topics" && message.includes("鏈粠")) {
    return "未从预定义新闻源抓到可用热点，已保留原有选题。";
  }

  if (module === "topics" && message.includes("宸插垏鎹㈠埌")) {
    const domainLabel = message.match(/宸插垏鎹㈠埌(.+?)棰嗗煙/)?.[1]?.trim();
    const count = message.match(/(\d+)/)?.[1];
    if (domainLabel && count) {
      return `已切换到${domainLabel}领域，当前热点数量 ${count}。`;
    }
    if (domainLabel) {
      return `已切换到${domainLabel}领域。`;
    }
  }

  if (module === "topics" && message.includes("棣栨潯")) {
    const count = message.match(/(\d+)/)?.[1];
    const title = message.match(/[《「]?([^《》「」]+)[》」]\s*$/)?.[1]?.trim();
    if (count && title) {
      return `已从预定义新闻源刷新 ${count} 条热点，当前首条为《${title}》。`;
    }
    if (count) {
      return `已从预定义新闻源刷新 ${count} 条热点。`;
    }
    return "已从预定义新闻源刷新热点列表。";
  }

  if (module === "model" && message.includes("MiniMax M2.7") && message.includes("瀹為檯鐢熸垚")) {
    const count = message.match(/(\d+)/)?.[1];
    return count
      ? `MiniMax M2.7 实际生成完成，终稿字数 ${count}。`
      : "MiniMax M2.7 实际生成完成。";
  }

  if (module === "model" && message.includes("MiniMax 璋冪敤澶辫触")) {
    const detail = message.replace(/^.*?娴佺▼[：: ]?/, "").trim();
    return detail && detail !== message
      ? `MiniMax 调用失败，已回退到本地演示流程。${detail}`
      : "MiniMax 调用失败，已回退到本地演示流程。";
  }

  if (module === "model" && message.includes("MINIMAX_API_KEY")) {
    return "检测到当前选择了 MiniMax M2.7，但本地缺少 MINIMAX_API_KEY，已回退到演示流程。";
  }

  if (module === "connector" && message.includes("宸查妫")) {
    const connectorName = message.split(" 宸查妫")[0]?.trim();
    return connectorName
      ? `${connectorName} 已完成登录预检，请按当前安全策略继续。`
      : "已完成登录预检，请按当前安全策略继续。";
  }

  if (module === "connector" && message.includes("鐧诲綍鍔╂墜宸插惎鍔")) {
    const connectorName = message.split(" 鐧诲綍鍔╂墜")[0]?.trim();
    return connectorName
      ? `${connectorName} 登录助手已启动，请在浏览器中完成登录后再保存会话。`
      : "登录助手已启动，请在浏览器中完成登录后再保存会话。";
  }

  if (module === "connector" && message.includes("浼氳瘽宸蹭繚瀛樺埌")) {
    const connectorName = message.split(" 浼氳瘽")[0]?.trim();
    return connectorName
      ? `${connectorName} 会话已保存，后续可优先复用本地登录状态。`
      : "会话已保存，后续可优先复用本地登录状态。";
  }

  if (module === "connector" && message.includes("鏈湴浼氳瘽鏂囦欢")) {
    const connectorName = message.split(" 宸叉娴")[0]?.trim();
    return connectorName
      ? `${connectorName} 已检测到本地会话文件。`
      : "已检测到本地会话文件。";
  }

  if (module === "connector" && message.includes("杩樻病鏈夊彲澶嶇敤浼氳瘽")) {
    const connectorName = message.split(" 杩樻病")[0]?.trim();
    return connectorName
      ? `${connectorName} 暂无可复用会话，请先启动登录助手。`
      : "暂无可复用会话，请先启动登录助手。";
  }

  if (module === "publish" && message.includes("鍙戝竷鍖")) {
    const articleTitle = message.replace(/\s*鐨勫畨鍏ㄥ彂甯冨寘[\s\S]*$/, "").trim();
    return articleTitle
      ? `${articleTitle} 已生成安全发布包。`
      : "已生成安全发布包。";
  }

  if (module === "publish" && message.includes("宸叉爣璁")) {
    return "已标记为人工发布完成。";
  }

  if (module === "publish" && message.includes("鍏ㄩ儴鐩爣娓犻亾")) {
    return "该文章的全部目标渠道均已确认人工发布完成。";
  }

  if (module === "library" && message.includes("鐗堟湰蹇収")) {
    return "已创建版本快照。";
  }

  if (module === "analytics" && message.includes("鐪熷疄鏁版嵁鍒锋柊瀹屾垚")) {
    const counts = [...message.matchAll(/(\d+)/g)].map((match) => match[1]);
    const official = counts[0];
    const manual = counts[1];
    if (official && manual) {
      return `真实数据刷新完成：公众号官方同步 ${official} 篇，手动导入 ${manual} 条。`;
    }
    return "真实数据刷新完成。";
  }

  if (module === "analytics" && message.includes("娌℃湁鑾峰彇鍒扮湡瀹炴暟鎹")) {
    const count = message.match(/(\d+)/)?.[1];
    return count
      ? `仍有 ${count} 篇已发布文章未获取到真实数据，指标已重置为 0，等待后续同步或手动导入。`
      : "仍有已发布文章未获取到真实数据，等待后续同步或手动导入。";
  }

  if (module === "analytics" && message.includes("鍥炴祦鍒锋柊")) {
    return "阅读、点赞和转发数据已完成一次回流刷新。";
  }

  return message;
}

function addLog(
  workspace: WorkspaceState,
  level: LogLevel,
  module: string,
  message: string,
) {
  const normalizedMessage = repairLegacyLogMessage(
    module,
    message.replace(/\s+/g, " ").trim(),
  );
  const previous = workspace.logs[0];

  if (
    previous &&
    previous.level === level &&
    previous.module === module &&
    previous.message === normalizedMessage
  ) {
    return;
  }

  const entry: LogEntry = {
    id: randomUUID(),
    timestamp: currentTimestamp(),
    level,
    module,
    message: normalizedMessage,
  };

  workspace.logs = [entry, ...workspace.logs].slice(0, 24);
}

function recalculateOverview(workspace: WorkspaceState) {
  const draftStatuses = new Set([
    "drafting",
    "reviewing",
    "ready",
    "scheduled",
    "partial-published",
  ]);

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

function deriveArticleId(topic: TopicSignal) {
  if (topic.id.startsWith("topic-")) {
    return `article-${topic.id.slice("topic-".length)}`;
  }

  return `article-${topic.id}`;
}

function deriveArticleTitle(topic: TopicSignal) {
  const angle = topic.angle?.trim() ?? "";
  const genericAngles = new Set([
    "把新闻本身转成可写角度，重点解释它会影响谁、为什么现在发生。",
  ]);

  if (!angle || genericAngles.has(angle)) {
    return topic.title.trim();
  }

  return angle;
}

function deriveChannelTargets(topic: TopicSignal) {
  const targets = ["知乎", "公众号"];

  if (
    topic.heat >= 85 ||
    /小红书|卡片|品牌|运营|产品/i.test(`${topic.title} ${topic.summary} ${topic.angle}`)
  ) {
    targets.unshift("小红书");
  }

  return [...new Set(targets)];
}

function buildTopicDraftSeed(topic: TopicSignal) {
  return [
    `选题标题：${topic.title}`,
    `推荐角度：${topic.angle}`,
    `来源线索：${topic.source}`,
    `关键词：${topic.keywords.join(" / ")}`,
    `摘要：${topic.summary}`,
    "说明：这是系统为该选题自动创建的文章卡片。点击“运行一轮完整工作流”后，会生成对应初稿和后续版本。",
  ].join("\n");
}

function createArticleShell(topic: TopicSignal): ArticleRecord {
  const versionId = randomUUID();
  const now = currentTimestamp();
  const title = deriveArticleTitle(topic);

  return {
    id: deriveArticleId(topic),
    title,
    topicId: topic.id,
    status: "drafting",
    tags: topic.keywords.slice(0, 3),
    reviewer: "内容主编",
    channelTargets: deriveChannelTargets(topic),
    updatedAt: now,
    currentVersionId: versionId,
    metrics: {
      reads: 0,
      likes: 0,
      shares: 0,
      favorites: 0,
      comments: 0,
    },
    versions: [
      {
        id: versionId,
        label: "V1 选题卡",
        stage: "选题整理",
        createdAt: now,
        modelId: "system",
        author: "Editor",
        summary: "系统已为该热点自动创建文章卡片，等待运行工作流。",
        wordCount: countWords(title) + countWords(topic.summary),
        content: buildTopicDraftSeed(topic),
      },
    ],
    publishPack: null,
  };
}

function ensureArticleForTopic(workspace: WorkspaceState, topicId: string) {
  const existing = workspace.library.find((article) => article.topicId === topicId);
  if (existing) {
    workspace.workflow.selectedArticleId = existing.id;
    workspace.workflow.selectedTopicId = topicId;
    return existing;
  }

  const topic = workspace.hotTopics.find((item) => item.id === topicId);
  if (!topic) {
    return null;
  }

  const article = createArticleShell(topic);
  workspace.library = [article, ...workspace.library];
  workspace.workflow.selectedArticleId = article.id;
  workspace.workflow.selectedTopicId = topicId;
  addLog(workspace, "info", "library", `已为选题《${topic.title}》自动创建文章卡片。`);
  return article;
}

function pickArticle(workspace: WorkspaceState, topicId?: string) {
  if (topicId) {
    const ensured = ensureArticleForTopic(workspace, topicId);
    if (ensured) {
      return ensured;
    }
  }

  const fallback =
    workspace.library.find((article) => article.id === workspace.workflow.selectedArticleId) ??
    workspace.library[0];

  workspace.workflow.selectedArticleId = fallback.id;
  workspace.workflow.selectedTopicId = fallback.topicId;
  return fallback;
}

function formatWordCountRange(range: WorkflowWordCountRange) {
  return `${range.min} 到 ${range.max} 字`;
}

function buildTopicBrief(topic: TopicSignal) {
  return [
    `推荐主角度: ${topic.angle}`,
    `可信来源线索: ${topic.source}`,
    `关键词: ${topic.keywords.join(" / ")}`,
    "风险提示: 避免把单点案例写成行业定论，避免引用未核实数据。",
    "适配建议: 优先写成观点型深度稿，再拆为知乎问答版和小红书结论卡片版。",
  ].join("\n");
}

function buildDraft(
  topic: TopicSignal,
  article: ArticleRecord,
  modelName: string,
  wordCount: WorkflowWordCountRange,
  topicBrief: string,
) {
  return [
    `很多团队都在讨论“${topic.title}”。如果只盯着工具清单，很容易把这件事看窄。`,
    `真正值得看的，是岗位边界怎么被改写: ${topic.angle}`,
    `${modelName} 给出的写作基线是 ${formatWordCountRange(wordCount)}。这篇文章围绕《${article.title}》展开，不重复“AI 会不会替代人”的旧问题，而是把焦点放到组织怎么重新画责任链。`,
    "如果一个团队真的把 AI 接进客服、运营或内容生产，最先被改写的通常不是职位名称，而是流程里谁负责判断、谁负责兜底、谁负责处理例外。",
    "这也是很多公司落地不顺的原因。模型能把重复动作吃掉，却不会自动替团队补齐规则、例外处理和追责机制。",
    "所以真正需要被讨论的，不是“岗位会不会消失”，而是组织有没有能力把机器输出变成可复核、可追责、可稳定交付的结果。",
    "选题简报:",
    topicBrief,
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
  wordCount: WorkflowWordCountRange,
) {
  return [
    `# ${articleTitle}`,
    "",
    `围绕“${topicTitle}”，这版终稿保留了核心判断，并把篇幅控制在 ${formatWordCountRange(wordCount)}。`,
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

function resolveConnectorPublishUrl(connectorId: string) {
  const mapping: Record<string, string> = {
    xiaohongshu: "https://creator.xiaohongshu.com/publish/publish",
    zhihu: "https://zhuanlan.zhihu.com/write",
    wechat: "https://mp.weixin.qq.com/",
  };

  return mapping[connectorId] ?? "about:blank";
}

function targetToConnectorId(target: string) {
  const mapping: Record<string, string> = {
    小红书: "xiaohongshu",
    知乎: "zhihu",
    公众号: "wechat",
  };

  return mapping[target] ?? target.toLowerCase();
}

function plainTextTitle(content: string, fallback: string) {
  const heading = content
    .split("\n")
    .map((line) => line.trim())
    .find((line) => line.startsWith("# "));

  return (heading ? heading.replace(/^#\s+/, "") : fallback).trim();
}

function firstParagraph(content: string) {
  return (
    content
      .split(/\n\s*\n/)
      .map((block) => block.replace(/^#+\s+/gm, "").trim())
      .find((block) => block.length > 0) ?? ""
  );
}

function buildChannelHeadline(baseTitle: string, connectorId: string) {
  if (connectorId === "xiaohongshu") {
    return baseTitle.slice(0, 24);
  }

  if (connectorId === "wechat") {
    return baseTitle.slice(0, 32);
  }

  return baseTitle;
}

function buildChannelSummary(content: string, connectorId: string) {
  const limit = connectorId === "wechat" ? 120 : 80;
  return excerpt(content.replace(/^#\s+/gm, ""), limit);
}

function buildChannelTags(article: ArticleRecord, connectorId: string) {
  const tags = article.tags.slice(0, connectorId === "xiaohongshu" ? 6 : 4);

  if (connectorId === "xiaohongshu") {
    return tags.map((tag) => (tag.startsWith("#") ? tag : `#${tag}`));
  }

  return tags;
}

function buildManualChecklist(connector: ConnectorProfile) {
  return [
    "检查标题是否像真人写作，避免过度营销和模板腔。",
    "确认正文没有事实错误、敏感导流或违规承诺。",
    "确认封面图、标签、摘要都与平台风格匹配。",
    "检查当前设备、网络、登录状态是否稳定，不切换代理或异地环境。",
    `控制发布频率：建议单账号间隔不少于 ${connector.minPublishIntervalMinutes} 分钟。`,
    `控制日频率：建议单账号每日不超过 ${connector.recommendedDailyLimit} 篇。`,
    "最后一步始终人工点击发布，不使用自动点击。",
  ];
}

function buildPublishMarkdown(pack: PublishChannelPack, article: ArticleRecord) {
  return [
    `# ${pack.channelName} 发布包`,
    "",
    `- 文章: ${article.title}`,
    `- 渠道: ${pack.channelName}`,
    `- 后台: ${pack.backendUrl}`,
    `- 更新时间: ${pack.updatedAt}`,
    "",
    "## 标题",
    "",
    pack.headline,
    "",
    "## 摘要",
    "",
    pack.summary,
    "",
    "## 开头三句",
    "",
    pack.opening,
    "",
    "## 封面文案",
    "",
    pack.coverLine,
    "",
    "## 标签",
    "",
    pack.tags.join(" "),
    "",
    "## 人工复核提示",
    "",
    pack.reviewNote,
    "",
    "## 可粘贴正文",
    "",
    pack.pasteContent,
    "",
    "## 人工检查清单",
    "",
    ...pack.checklist.map((item, index) => `${index + 1}. ${item}`),
    "",
  ].join("\n");
}

async function writePublishPackFile(
  article: ArticleRecord,
  pack: PublishChannelPack,
) {
  await fs.mkdir(publishPackDirectory, { recursive: true });
  const absolutePath = path.join(process.cwd(), pack.exportPath);
  await writeUtf8Atomic(absolutePath, `${buildPublishMarkdown(pack, article)}\n`);
}

function buildPublishChannelPack(
  article: ArticleRecord,
  version: ArticleVersion,
  connector: ConnectorProfile,
): PublishChannelPack {
  const body = version.content.trim();
  const baseTitle = plainTextTitle(body, article.title);
  const opening = excerpt(firstParagraph(body), 120);

  return {
    connectorId: connector.id,
    channelName: connector.name,
    backendUrl: connector.publishUrl,
    headline: buildChannelHeadline(baseTitle, connector.id),
    summary: buildChannelSummary(body, connector.id),
    opening,
    coverLine: buildChannelHeadline(baseTitle, connector.id),
    tags: buildChannelTags(article, connector.id),
    reviewNote: "标题、摘要和正文都需要你在后台结合账号状态做最后人工复核。",
    pasteContent: body,
    checklist: buildManualChecklist(connector),
    exportPath: path.join("data", "publish-packs", `${article.id}-${connector.id}.md`),
    publicationStatus: "pending",
    publishedAt: null,
    updatedAt: currentTimestamp(),
  };
}

function collectStageSkillPrompts(workspace: WorkspaceState, stageNames: string[]) {
  return workspace.skills
    .filter(
      (skill) =>
        skill.enabled && skill.stageFocus.some((stage) => stageNames.includes(stage)),
    )
    .map((skill) =>
      [
        `[${skill.name}]`,
        `目标: ${skill.purpose}`,
        `核心要求: ${skill.prompt}`,
        ...(skill.playbook.length > 0
          ? ["执行规则:", ...skill.playbook.map((rule, index) => `${index + 1}. ${rule}`)]
          : []),
        ...(skill.deliverables.length > 0
          ? [
              "输出约束:",
              ...skill.deliverables.map((item, index) => `${index + 1}. ${item}`),
            ]
          : []),
      ].join("\n"),
    )
    .join("\n");
}

function extractTaggedBlock(content: string, tag: string) {
  const pattern = new RegExp(`\\[${tag}\\]([\\s\\S]*?)(?=\\n\\[[a-z-]+\\]|$)`, "i");
  const match = content.match(pattern);
  return match?.[1]?.trim() ?? "";
}

async function generateMiniMaxTopicBrief(
  workspace: WorkspaceState,
  topic: TopicSignal,
  article: ArticleRecord,
  modelId: string,
) {
  const skillPrompts = collectStageSkillPrompts(workspace, ["热点搜集", "选题整理"]);

  return completeWithMiniMax({
    model: modelId,
    messages: [
      {
        role: "system",
        name: "ScoutSystem",
        content:
          "你是科技选题会上的资深主编。请先判断选题值不值得写，再给出角度和风险，不要输出空泛趋势判断。",
      },
      {
        role: "user",
        name: "ScoutEditor",
        content: [
          "请基于下面的热点信息，输出一份精简的中文选题简报。",
          `候选标题: ${topic.title}`,
          `来源线索: ${topic.source}`,
          `已有角度: ${topic.angle}`,
          `摘要: ${topic.summary}`,
          `关键词: ${topic.keywords.join(" / ")}`,
          `目标文章: ${article.title}`,
          "参考 Skill:",
          skillPrompts || "- 无",
          "输出格式必须包含 4 行：",
          "1. 可信度判断: ...",
          "2. 推荐角度: ...",
          "3. 风险提示: ...",
          "4. 渠道建议: ...",
        ].join("\n"),
      },
    ],
    temperature: 0.35,
  });
}

async function generateMiniMaxDraft(
  workspace: WorkspaceState,
  article: ArticleRecord,
  topic: TopicSignal,
  topicBrief: string,
  wordCount: WorkflowWordCountRange,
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
          `请围绕选题写一篇 ${formatWordCountRange(wordCount)} 的中文文章初稿。`,
          `标题: ${article.title}`,
          `热点: ${topic.title}`,
          `角度: ${topic.angle}`,
          `目标渠道: ${article.channelTargets.join(" / ")}`,
          `标签: ${article.tags.join(" / ")}`,
          "选题简报:",
          topicBrief,
          "参考 Skill:",
          skillPrompts || "- 无",
          `要求: 观点明确，句子自然，有组织场景，避免营销语气，正文不要少于 ${wordCount.min} 字，也不要超过 ${wordCount.max} 字。`,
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
  wordCount: WorkflowWordCountRange,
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
          `要求: 删除空泛连接词，减少口号式句子，保留核心观点和信息密度，改写后长度保持在 ${formatWordCountRange(wordCount)}。`,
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
  wordCount: WorkflowWordCountRange,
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
          `要求: 开头抓人，中段具体，结尾克制；终稿总字数控制在 ${formatWordCountRange(wordCount)}；不要再输出审核说明。`,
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

async function rebalanceMiniMaxFinalContent(
  articleTitle: string,
  content: string,
  wordCount: WorkflowWordCountRange,
  modelId: string,
) {
  const currentCount = countWords(content);

  if (currentCount >= wordCount.min && currentCount <= wordCount.max) {
    return content;
  }

  const direction =
    currentCount > wordCount.max ? "压缩冗余表达，删除重复段落" : "补充必要细节和场景";

  const result = await completeWithMiniMax({
    model: modelId,
    messages: [
      {
        role: "system",
        name: "LengthBalancerSystem",
        content:
          "你是中文总编。请在不改变核心观点的前提下，把文章调整到目标字数范围内，只返回标题和正文。",
      },
      {
        role: "user",
        name: "LengthBalancerEditor",
        content: [
          `请把下面文章调整到 ${formatWordCountRange(wordCount)}。`,
          `当前长度约 ${currentCount} 字。`,
          `标题必须保持为: ${articleTitle}`,
          `操作重点: ${direction}`,
          "要求: 不要输出解释，不要输出审稿意见，不要改变结论立场。",
          "",
          content,
        ].join("\n"),
      },
    ],
    temperature: 0.35,
  });

  return result.content;
}

async function generateMiniMaxChannelPack(
  workspace: WorkspaceState,
  article: ArticleRecord,
  version: ArticleVersion,
  connector: ConnectorProfile,
  modelId: string,
) {
  const skillPrompts = collectStageSkillPrompts(workspace, ["定稿", "发布"]);
  const response = await completeWithMiniMax({
    model: modelId,
    messages: [
      {
        role: "system",
        name: "ChannelPackSystem",
        content:
          "你是中文内容分发编辑。请按渠道语境生成发布包，但必须保守、可发布、不过度营销。",
      },
      {
        role: "user",
        name: "ChannelPackEditor",
        content: [
          `请为 ${connector.name} 生成一个手动发布包。`,
          `文章标题: ${article.title}`,
          `目标渠道: ${connector.name}`,
          `当前正文长度: ${version.wordCount} 字`,
          `已有标签: ${article.tags.join(" / ")}`,
          "参考 Skill:",
          skillPrompts || "- 无",
          "",
          "请严格按下面标签输出，不要增加额外说明：",
          "[headline]",
          "[summary]",
          "[opening]",
          "[cover]",
          "[tags]",
          "[review-note]",
          "[body]",
          "",
          "约束:",
          "1. headline 为单行标题。",
          "2. summary 为 1 到 2 句。",
          "3. opening 为开头三句，可分行。",
          "4. tags 使用 | 分隔，不超过 6 个。",
          "5. review-note 说明为什么需要人工复核。",
          "6. body 输出适合该渠道直接粘贴的正文版本。",
          "",
          version.content,
        ].join("\n"),
      },
    ],
    temperature: 0.45,
  });

  const raw = response.content;
  const baseTitle = plainTextTitle(version.content, article.title);
  const fallback = buildPublishChannelPack(article, version, connector);
  const tags = extractTaggedBlock(raw, "tags")
    .split("|")
    .map((tag) => tag.trim())
    .filter(Boolean)
    .slice(0, connector.id === "xiaohongshu" ? 6 : 4);

  return {
    ...fallback,
    headline: extractTaggedBlock(raw, "headline") || fallback.headline || baseTitle,
    summary: extractTaggedBlock(raw, "summary") || fallback.summary,
    opening: extractTaggedBlock(raw, "opening") || fallback.opening,
    coverLine: extractTaggedBlock(raw, "cover") || fallback.coverLine,
    tags: tags.length > 0 ? tags : fallback.tags,
    reviewNote: extractTaggedBlock(raw, "review-note") || fallback.reviewNote,
    pasteContent: extractTaggedBlock(raw, "body") || fallback.pasteContent,
    updatedAt: currentTimestamp(),
  };
}

function buildWorkflowStages(
  now: string,
  topic: TopicSignal,
  topicBrief: string,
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
      output: `已完成热点筛选与去重，当前主推议题为“${topic.title}”。`,
      updatedAt: now,
    },
    {
      id: "topic",
      name: "选题整理",
      automation: "auto" as const,
      status: "completed" as const,
      promptSeed: "输出切入角度、目标读者、争议点与配图方向。",
      output: excerpt(topicBrief),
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

export async function updateWorkflowSettings(input: {
  wordCountMin: number;
  wordCountMax: number;
}) {
  const workspace = await getWorkspace();
  const nextRange = sanitizeWordCountRange({
    min: input.wordCountMin,
    max: input.wordCountMax,
  });

  workspace.workflow.wordCount = nextRange;
  addLog(
    workspace,
    "info",
    "workflow",
    `文章字数范围已更新为 ${formatWordCountRange(nextRange)}。`,
  );

  await saveWorkspace(workspace);
  return workspace;
}

export async function createSkill(input: {
  name: string;
  purpose: string;
  prompt: string;
  executionRules?: string;
}) {
  const workspace = await getWorkspace();
  const playbook = (input.executionRules ?? "")
    .split(/\r?\n/)
    .map((line) => line.replace(/^\s*(?:[-*•]|\d+[.)、])\s*/, "").trim())
    .filter(Boolean);

  const skill: SkillProfile = {
    id: randomUUID(),
    name: input.name.trim(),
    purpose: input.purpose.trim(),
    prompt: input.prompt.trim(),
    playbook,
    deliverables: [],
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

export async function refreshHotTopics(domainId?: TopicDomainId) {
  const workspace = await getWorkspace();
  const nextDomainId = domainId ?? workspace.workflow.selectedDomainId ?? defaultNewsDomainId;
  const hotTopics = await fetchHotTopics(nextDomainId);
  workspace.workflow.selectedDomainId = nextDomainId;

  if (hotTopics.length === 0) {
    addLog(
      workspace,
      "warning",
      "topics",
      `未从${getNewsDomainLabel(nextDomainId)}领域的预定义新闻源抓到可用热点，已保留原有选题。`,
    );
    await saveWorkspace(workspace);
    return workspace;
  }

  if (hotTopics.length === 0) {
    addLog(workspace, "warning", "topics", "未从预定义新闻源抓到可用热点，保留原有选题。");
    await saveWorkspace(workspace);
    return workspace;
  }

  workspace.hotTopics = hotTopics;
  workspace.workflow.selectedTopicId = hotTopics[0].id;
  const matched = ensureArticleForTopic(workspace, hotTopics[0].id);
  if (!matched) {
    workspace.workflow.selectedArticleId = workspace.library[0]?.id ?? "";
  }

  addLog(
    workspace,
    "info",
    "topics",
    `已切换到${getNewsDomainLabel(nextDomainId)}领域，当前热点数量 ${hotTopics.length}。`,
  );
  addLog(
    workspace,
    "success",
    "topics",
    `已从预定义新闻源刷新 ${hotTopics.length} 条热点，当前首条为《${hotTopics[0].title}》。`,
  );
  await saveWorkspace(workspace);
  return workspace;

  addLog(
    workspace,
    "info",
    "topics",
    `已切换到${getNewsDomainLabel(nextDomainId)}领域，当前热点数量 ${hotTopics.length}。`,
  );

  addLog(
    workspace,
    "success",
    "topics",
    `已从预定义新闻源刷新 ${hotTopics.length} 条热点，当前首条为《${hotTopics[0].title}》。`,
  );

  addLog(
    workspace,
    "info",
    "topics",
    `已切换到${getNewsDomainLabel(nextDomainId)}领域，当前热点数量 ${hotTopics.length}。`,
  );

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
  const wordCount = sanitizeWordCountRange(workspace.workflow.wordCount);
  const now = currentTimestamp();

  let topicBrief = buildTopicBrief(topic);
  let draft = buildDraft(topic, article, model.name, wordCount, topicBrief);
  let reviewed = buildReview(draft);
  let humanized = humanizeContent(draft);
  let finalContent = buildFinalContent(
    article.title,
    topic.title,
    humanized,
    article.channelTargets,
    wordCount,
  );

  if (model.id === minimaxModelProfile.id && hasMiniMaxApiKey()) {
    try {
      const topicBriefResult = await generateMiniMaxTopicBrief(
        workspace,
        topic,
        article,
        model.id,
      );
      topicBrief = topicBriefResult.content;

      const draftResult = await generateMiniMaxDraft(
        workspace,
        article,
        topic,
        topicBrief,
        wordCount,
        model.id,
      );
      draft = draftResult.content;

      const reviewResult = await generateMiniMaxReview(workspace, draft, model.id);
      reviewed = reviewResult.content;

      const humanizedResult = await generateMiniMaxHumanized(
        workspace,
        draft,
        reviewed,
        wordCount,
        model.id,
      );
      humanized = humanizedResult.content;

      const finalResult = await generateMiniMaxFinal(
        workspace,
        article,
        topic,
        humanized,
        wordCount,
        model.id,
      );
      finalContent = await rebalanceMiniMaxFinalContent(
        article.title,
        finalResult.content,
        wordCount,
        model.id,
      );
      /*

      addLog(
        workspace,
        "success",
        "model",
        `MiniMax M2.7 实际生成完成，总字数 ${countWords(finalContent)}。`,
      );
      if (workspace.logs[0]?.module === "model") {
        workspace.logs[0].message = `MiniMax M2.7 实际生成完成，终稿字数 ${countWords(finalContent)}。`;
      }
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
      if (workspace.logs[0]?.module === "model") {
        workspace.logs[0].message = `MiniMax 调用失败，已回退到本地演示流程。${
          error instanceof Error ? error.message : "unknown error"
        }`;
      }
      */
      addLog(
        workspace,
        "success",
        "model",
        `MiniMax M2.7 实际生成完成，终稿字数 ${countWords(finalContent)}。`,
      );
    } catch (error) {
      addLog(
        workspace,
        "warning",
        "model",
        `MiniMax 调用失败，已回退到本地演示流程。${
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

  if (
    workspace.logs[0]?.module === "model" &&
    workspace.logs[0].message.includes("MINIMAX_API_KEY")
  ) {
    workspace.logs[0].message =
      "检测到当前选择了 MiniMax M2.7，但本地缺少 MINIMAX_API_KEY，已回退到演示流程。";
  }

  topicBrief = sanitizeGeneratedText(topicBrief);
  draft = sanitizeGeneratedText(draft);
  reviewed = sanitizeGeneratedText(reviewed);
  humanized = sanitizeGeneratedText(humanized);
  finalContent = sanitizeGeneratedText(finalContent);

  workspace.workflow.lastRunAt = now;
  workspace.workflow.wordCount = wordCount;
  workspace.workflow.stages = buildWorkflowStages(
    now,
    topic,
    topicBrief,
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

export async function generatePublishPack(articleId: string) {
  const workspace = await getWorkspace();
  const article = workspace.library.find((item) => item.id === articleId);

  if (!article) {
    throw new Error("指定文章不存在。");
  }

  const version = currentVersion(article);
  const connectors = article.channelTargets
    .map((target) => {
      const connectorId = targetToConnectorId(target);
      return workspace.connectors.find((item) => item.id === connectorId) ?? null;
    })
    .filter((connector): connector is ConnectorProfile => connector !== null);

  if (connectors.length === 0) {
    throw new Error("当前文章没有可用的发布渠道映射。");
  }

  const model = getModel(workspace);
  const existingChannels = new Map(
    article.publishPack?.channels.map((channel) => [channel.connectorId, channel]) ?? [],
  );
  const channels = await Promise.all(
    connectors.map(async (connector) => {
      let pack = buildPublishChannelPack(article, version, connector);

      if (model.id === minimaxModelProfile.id && hasMiniMaxApiKey()) {
        try {
          pack = await generateMiniMaxChannelPack(
            workspace,
            article,
            version,
            connector,
            model.id,
          );
        } catch (error) {
          addLog(
            workspace,
            "warning",
            "publish",
            `${connector.name} 发布包生成已回退到模板模式: ${
              error instanceof Error ? error.message : "unknown error"
            }`,
          );
        }
      }

      const existing = existingChannels.get(connector.id);
      if (existing) {
        pack = {
          ...pack,
          publicationStatus: existing.publicationStatus,
          publishedAt: existing.publishedAt,
        };
      } else if (article.status === "published") {
        pack = {
          ...pack,
          publicationStatus: "published",
          publishedAt: article.updatedAt,
        };
      }

      await writePublishPackFile(article, pack);
      return pack;
    }),
  );

  const publishPack: PublishPack = {
    createdAt: currentTimestamp(),
    mode: "manual-confirm",
    note: "仅生成发布包、打开后台和人工确认流程，不执行自动点击发布。",
    channels,
  };

  article.publishPack = publishPack;
  article.updatedAt = currentTimestamp();
  article.status = deriveArticleStatusFromChannels(article.status, channels);

  addLog(
    workspace,
    "success",
    "publish",
    `${article.title} 的安全发布包已生成，共 ${channels.length} 个渠道。`,
  );

  await saveWorkspace(workspace);
  return workspace;
}

export async function markArticlePublished(articleId: string, connectorId: string) {
  const workspace = await getWorkspace();
  const article = workspace.library.find((item) => item.id === articleId);

  if (!article) {
    throw new Error("指定文章不存在。");
  }

  if (!article.publishPack) {
    throw new Error("请先生成发布包，再确认渠道发布状态。");
  }

  const channel = article.publishPack.channels.find((item) => item.connectorId === connectorId);

  if (!channel) {
    throw new Error("当前文章没有这个渠道的发布包。");
  }

  const now = currentTimestamp();
  channel.publicationStatus = "published";
  channel.publishedAt = now;
  channel.updatedAt = now;
  article.updatedAt = now;
  article.status = deriveArticleStatusFromChannels(article.status, article.publishPack.channels);
  recalculateOverview(workspace);

  addLog(
    workspace,
    "success",
    "publish",
    `${article.title} 已标记 ${channel.channelName} 为人工发布完成。`,
  );

  if (article.status === "published") {
    addLog(
      workspace,
      "success",
      "publish",
      `${article.title} 的全部目标渠道均已完成人工发布确认。`,
    );
  }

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

export async function refreshAnalytics() {
  const workspace = await getWorkspace();
  const result = await refreshAnalyticsMetrics(workspace);

  recalculateOverview(workspace);
  addLog(
    workspace,
    "info",
    "analytics",
    `真实数据刷新完成：公众号官方同步 ${result.officialWechatCount} 篇，手工导入 ${result.manualCount} 条。`,
  );

  for (const warning of result.warnings) {
    addLog(workspace, "warning", "analytics", warning);
  }

  if (result.unresolvedCount > 0) {
    addLog(
      workspace,
      "warning",
      "analytics",
      `仍有 ${result.unresolvedCount} 篇已发布文章没有获取到真实数据，指标已重置为 0，等待官方同步或手工导入。`,
    );
  }
  addLog(workspace, "info", "analytics", "阅读、点赞和转发数据已完成一次回流刷新。");

  await saveWorkspace(workspace);
  return workspace;
}
