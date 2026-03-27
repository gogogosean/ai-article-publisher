import { promises as fs } from "node:fs";
import path from "node:path";

import {
  ArticleMetric,
  ChannelAnalyticsMetric,
  PublishChannelPack,
  WorkspaceState,
} from "@/lib/types";

interface AnalyticsProviderConfig {
  wechat?: {
    enabled?: boolean;
    appId?: string;
    appIdEnv?: string;
    appSecret?: string;
    appSecretEnv?: string;
  };
}

interface ManualAnalyticsRecord extends ArticleMetric {
  articleId: string;
  connectorId: string;
  syncedAt?: string;
  note?: string;
}

interface ManualAnalyticsFile {
  channels?: ManualAnalyticsRecord[];
}

interface WeChatStableTokenResponse {
  access_token?: string;
  expires_in?: number;
  errcode?: number;
  errmsg?: string;
}

interface WeChatArticleTotalDetail {
  stat_date: string;
  target_user: number;
  int_page_read_user: number;
  int_page_read_count: number;
  ori_page_read_user: number;
  ori_page_read_count: number;
  share_user: number;
  share_count: number;
  add_to_fav_user: number;
  add_to_fav_count: number;
  like_user: number;
  like_count: number;
  comment_count: number;
  ref_date: string;
  item_idx: number;
  title: string;
  user_source: number;
  url: string;
  detail_list?: WeChatArticleTotalDetail[];
}

interface WeChatArticleTotalDetailResponse {
  list?: WeChatArticleTotalDetail[];
  errcode?: number;
  errmsg?: string;
}

interface WeChatSyncResult {
  articleId: string;
  connectorId: "wechat";
  analytics: ChannelAnalyticsMetric;
  publishedUrl: string | null;
}

const zeroMetrics: ArticleMetric = {
  reads: 0,
  likes: 0,
  shares: 0,
  favorites: 0,
  comments: 0,
};

function nowIso() {
  return new Date().toISOString();
}

function normalizeTitle(input: string) {
  return input
    .toLowerCase()
    .replace(/\s+/g, "")
    .replace(/[：:，,。！？!?\-_/\\|·•"'“”‘’（）()\[\]【】]/g, "")
    .trim();
}

function dateOnly(input: string | null) {
  if (!input) {
    return null;
  }

  return input.slice(0, 10);
}

function sumMetrics(items: ArticleMetric[]) {
  return items.reduce<ArticleMetric>(
    (sum, item) => ({
      reads: sum.reads + item.reads,
      likes: sum.likes + item.likes,
      shares: sum.shares + item.shares,
      favorites: sum.favorites + item.favorites,
      comments: sum.comments + item.comments,
    }),
    { ...zeroMetrics },
  );
}

async function exists(filePath: string) {
  try {
    await fs.access(filePath);
    return true;
  } catch {
    return false;
  }
}

function analyticsProviderCandidatePaths() {
  return [path.join(process.cwd(), "config", "analytics-providers.local.json")];
}

function manualAnalyticsCandidatePaths() {
  return [path.join(process.cwd(), "config", "analytics-manual.local.json")];
}

async function readJsonFile<T>(filePath: string, fallback: T) {
  try {
    const raw = await fs.readFile(filePath, "utf8");
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

async function readAnalyticsProviderConfig() {
  for (const candidate of analyticsProviderCandidatePaths()) {
    if (await exists(candidate)) {
      return readJsonFile<AnalyticsProviderConfig>(candidate, {});
    }
  }

  return {} satisfies AnalyticsProviderConfig;
}

async function readManualAnalytics() {
  for (const candidate of manualAnalyticsCandidatePaths()) {
    if (await exists(candidate)) {
      const file = await readJsonFile<ManualAnalyticsFile>(candidate, {});
      return file.channels ?? [];
    }
  }

  return [] as ManualAnalyticsRecord[];
}

async function getWeChatCredentials() {
  const config = await readAnalyticsProviderConfig();
  const provider = config.wechat;

  if (!provider?.enabled) {
    return null;
  }

  const appId = provider.appId ?? (provider.appIdEnv ? process.env[provider.appIdEnv] : "");
  const appSecret =
    provider.appSecret ?? (provider.appSecretEnv ? process.env[provider.appSecretEnv] : "");

  if (!appId || !appSecret) {
    return null;
  }

  return { appId, appSecret };
}

async function fetchJson<T>(url: string, init?: RequestInit) {
  const response = await fetch(url, init);

  if (!response.ok) {
    throw new Error(`请求失败: ${response.status}`);
  }

  return (await response.json()) as T;
}

async function getWeChatStableToken(appId: string, appSecret: string) {
  const payload = await fetchJson<WeChatStableTokenResponse>(
    "https://api.weixin.qq.com/cgi-bin/stable_token",
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        grant_type: "client_credential",
        appid: appId,
        secret: appSecret,
        force_refresh: false,
      }),
    },
  );

  if (!payload.access_token) {
    throw new Error(payload.errmsg ?? "未获取到微信公众号 access_token。");
  }

  return payload.access_token;
}

async function getWeChatDetailByDate(accessToken: string, refDate: string) {
  const payload = await fetchJson<WeChatArticleTotalDetailResponse>(
    `https://api.weixin.qq.com/cgi-bin/datacube/getarticletotaldetail?access_token=${accessToken}`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        begin_date: refDate,
        end_date: refDate,
      }),
    },
  );

  if (payload.errcode && payload.errcode !== 0) {
    throw new Error(payload.errmsg ?? `微信公众号数据接口错误: ${payload.errcode}`);
  }

  return payload.list ?? [];
}

function pickLatestWeChatMetric(entry: WeChatArticleTotalDetail) {
  const details = entry.detail_list && entry.detail_list.length > 0 ? entry.detail_list : [entry];
  const latest = [...details].sort((left, right) =>
    right.stat_date.localeCompare(left.stat_date),
  )[0];

  return {
    reads: latest.int_page_read_user ?? 0,
    likes: (latest.like_user ?? 0) + (latest.add_to_fav_user ?? 0),
    shares: latest.share_user ?? 0,
    favorites: latest.add_to_fav_user ?? 0,
    comments: latest.comment_count ?? 0,
    source: "official-api" as const,
    syncedAt: nowIso(),
    note: `微信公众号官方接口同步，统计日期 ${latest.stat_date}`,
  };
}

function findWeChatChannel(articleId: string, workspace: WorkspaceState) {
  const article = workspace.library.find((item) => item.id === articleId);
  const channel = article?.publishPack?.channels.find((item) => item.connectorId === "wechat");

  if (!article || !channel) {
    return null;
  }

  return { article, channel };
}

function matchWeChatEntry(
  channel: PublishChannelPack,
  articleTitle: string,
  entries: WeChatArticleTotalDetail[],
) {
  if (entries.length === 0) {
    return null;
  }

  const normalizedCandidates = [
    normalizeTitle(channel.headline),
    normalizeTitle(articleTitle),
  ].filter(Boolean);
  const existingUrl = channel.publishedUrl?.trim();

  const exactUrlMatch = existingUrl
    ? entries.find((entry) => entry.url && entry.url.trim() === existingUrl) ?? null
    : null;

  if (exactUrlMatch) {
    return exactUrlMatch;
  }

  const exactTitleMatches = entries.filter((entry) =>
    normalizedCandidates.includes(normalizeTitle(entry.title)),
  );

  if (exactTitleMatches.length === 1) {
    return exactTitleMatches[0];
  }

  const fuzzyTitleMatch =
    entries.find((entry) =>
      normalizedCandidates.some((candidate) =>
        candidate && normalizeTitle(entry.title).includes(candidate),
      ),
    ) ?? null;

  return fuzzyTitleMatch;
}

async function syncWeChatOfficialMetrics(workspace: WorkspaceState) {
  const credentials = await getWeChatCredentials();

  if (!credentials) {
    return {
      results: [] as WeChatSyncResult[],
      logs: ["微信公众号官方统计未启用，已跳过。"],
    };
  }

  const accessToken = await getWeChatStableToken(credentials.appId, credentials.appSecret);
  const publishedWechatArticles = workspace.library
    .map((article) => {
      const channel = article.publishPack?.channels.find((item) => item.connectorId === "wechat");

      if (!channel || channel.publicationStatus !== "published" || !channel.publishedAt) {
        return null;
      }

      return {
        articleId: article.id,
        articleTitle: article.title,
        channel,
        publishDate: dateOnly(channel.publishedAt),
      };
    })
    .filter(
      (
        item,
      ): item is {
        articleId: string;
        articleTitle: string;
        channel: PublishChannelPack;
        publishDate: string;
      } => item !== null && Boolean(item.publishDate),
    );

  const uniqueDates = [...new Set(publishedWechatArticles.map((item) => item.publishDate))];
  const detailMap = new Map<string, WeChatArticleTotalDetail[]>();

  for (const refDate of uniqueDates) {
    detailMap.set(refDate, await getWeChatDetailByDate(accessToken, refDate));
  }

  const results: WeChatSyncResult[] = [];
  const logs: string[] = [];

  for (const item of publishedWechatArticles) {
    const entries = detailMap.get(item.publishDate) ?? [];
    const matched = matchWeChatEntry(item.channel, item.articleTitle, entries);

    if (!matched) {
      logs.push(`微信公众号未匹配到《${item.articleTitle}》的官方统计。`);
      continue;
    }

    results.push({
      articleId: item.articleId,
      connectorId: "wechat",
      analytics: pickLatestWeChatMetric(matched),
      publishedUrl: matched.url ?? null,
    });
  }

  return { results, logs };
}

function applyManualChannelMetrics(workspace: WorkspaceState, records: ManualAnalyticsRecord[]) {
  const appliedKeys: string[] = [];

  for (const record of records) {
    const article = workspace.library.find((item) => item.id === record.articleId);

    if (!article) {
      continue;
    }

    const analytics: ChannelAnalyticsMetric = {
      reads: record.reads,
      likes: record.likes,
      shares: record.shares,
      favorites: record.favorites,
      comments: record.comments,
      source: "manual-import",
      syncedAt: record.syncedAt ?? nowIso(),
      note: record.note ?? "手工导入的真实后台数据",
    };

    const channel = article.publishPack?.channels.find(
      (item) => item.connectorId === record.connectorId,
    );

    if (channel) {
      channel.analytics = analytics;
      channel.updatedAt = nowIso();
    }

    appliedKeys.push(`${record.articleId}:${record.connectorId}`);
  }

  return appliedKeys;
}

function applyWeChatMetrics(workspace: WorkspaceState, results: WeChatSyncResult[]) {
  for (const result of results) {
    const hit = findWeChatChannel(result.articleId, workspace);

    if (!hit) {
      continue;
    }

    hit.channel.analytics = result.analytics;
    if (result.publishedUrl) {
      hit.channel.publishedUrl = result.publishedUrl;
    }
    hit.channel.updatedAt = nowIso();
  }
}

function recalculateArticleMetricsFromChannels(workspace: WorkspaceState) {
  let unresolvedCount = 0;

  for (const article of workspace.library) {
    const channelMetrics =
      article.publishPack?.channels
        .map((channel) => channel.analytics ?? null)
        .filter((item): item is ChannelAnalyticsMetric => item !== null) ?? [];

    if (channelMetrics.length === 0) {
      article.metrics = { ...zeroMetrics };

      if (article.publishPack?.channels.some((channel) => channel.publicationStatus === "published")) {
        unresolvedCount += 1;
      }
      continue;
    }

    article.metrics = sumMetrics(channelMetrics);
  }

  return unresolvedCount;
}

export async function refreshAnalyticsMetrics(workspace: WorkspaceState) {
  const manualRecords = await readManualAnalytics();
  const appliedManualKeys = applyManualChannelMetrics(workspace, manualRecords);

  const wechatSync = await syncWeChatOfficialMetrics(workspace);
  applyWeChatMetrics(workspace, wechatSync.results);

  const unresolvedCount = recalculateArticleMetricsFromChannels(workspace);

  return {
    manualCount: appliedManualKeys.length,
    officialWechatCount: wechatSync.results.length,
    unresolvedCount,
    warnings: wechatSync.logs,
  };
}
