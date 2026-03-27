import { promises as fs } from "node:fs";
import path from "node:path";

import { XMLParser } from "fast-xml-parser";

import { defaultNewsDomainId, getNewsDomainLabel } from "@/lib/news-domains";
import { TopicDomainId, TopicSignal } from "@/lib/types";

interface NewsSourceConfig {
  id: string;
  title: string;
  url: string;
  weight: number;
  domains?: TopicDomainId[];
}

interface NewsSourcesFile {
  sources: NewsSourceConfig[];
}

interface FeedItem {
  sourceId: string;
  sourceTitle: string;
  title: string;
  link: string;
  summary: string;
  publishedAt: string;
  weight: number;
}

const newsSourcePath = path.join(process.cwd(), "config", "news-sources.json");
const parser = new XMLParser({
  ignoreAttributes: false,
  trimValues: true,
});

const blockedHtmlTitles = new Set([
  "登录",
  "注册",
  "关于",
  "联系我们",
  "隐私政策",
  "用户协议",
  "下载",
  "APP",
]);

const relevancePatterns: Record<TopicDomainId, RegExp> = {
  tech:
    /ai|aigc|agent|llm|gpt|openai|anthropic|gemini|claude|minimax|deepseek|芯片|算力|模型|推理|训练|机器人|智能体|互联网|科技|产品|平台|算法|自动驾驶|具身智能/i,
  "current-affairs":
    /政策|国务院|发改委|财政|外交|国际|关税|经济|会议|监管|改革|通报|发布会|选举|局势|外贸|就业政策|宏观|通胀|资本市场/i,
  society:
    /民生|社会|就业|消费|房价|租房|医疗|养老|社保|打工|维权|判决|警方|事故|治安|婚姻登记|职场|收入|求职|城市|社区/i,
  emotion:
    /情感|恋爱|婚恋|分手|结婚|离婚|相处|伴侣|亲密关系|关系|沟通|心理|情绪|疗愈|原生家庭|冲突|边界感/i,
  family:
    /家庭|夫妻|婚姻|养老|代际|婆媳|父母|家务|原生家庭|三代|照护|带娃|二胎|生育|居家|亲属/i,
  education:
    /教育|学校|老师|教师|高考|中考|考研|留学|课程|培训|双减|校园|大学|招生|学科|教培|职业教育/i,
  parenting:
    /育儿|亲子|孩子|宝宝|儿童|家长|母婴|早教|幼儿园|青春期|陪伴|养娃|喂养|睡眠|成长|家庭教育/i,
};

function stripHtml(input: string) {
  return input.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
}

function decodeHtmlEntities(input: string) {
  return input
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">");
}

function detectCharset(contentType: string | null, content: Uint8Array) {
  const fromHeader = contentType?.match(/charset=([\w-]+)/i)?.[1];
  if (fromHeader) {
    return fromHeader.toLowerCase();
  }

  const head = new TextDecoder("ascii").decode(content.slice(0, 256));
  const fromXml = head.match(/encoding=["']([\w-]+)["']/i)?.[1];
  return fromXml?.toLowerCase() ?? "utf-8";
}

function decodeResponseContent(contentType: string | null, buffer: ArrayBuffer) {
  const bytes = new Uint8Array(buffer);
  const charset = detectCharset(contentType, bytes);

  try {
    return new TextDecoder(charset).decode(bytes);
  } catch {
    return new TextDecoder("utf-8").decode(bytes);
  }
}

function ensureArray<T>(value: T | T[] | undefined) {
  if (!value) {
    return [];
  }

  return Array.isArray(value) ? value : [value];
}

async function loadNewsSources() {
  const raw = await fs.readFile(newsSourcePath, "utf8");
  return JSON.parse(raw) as NewsSourcesFile;
}

function normalizeLink(link: unknown) {
  if (!link) {
    return "";
  }

  if (typeof link === "string") {
    return link;
  }

  if (typeof link === "object" && link !== null) {
    const href = (link as { href?: string; "@_href"?: string }).href;
    const attrHref = (link as { href?: string; "@_href"?: string })["@_href"];
    return href ?? attrHref ?? "";
  }

  return "";
}

function safePublishedAt(...values: Array<string | undefined>) {
  return values.find((value) => value && !Number.isNaN(new Date(value).getTime())) ??
    new Date().toISOString();
}

function parseFeedItems(source: NewsSourceConfig, xml: string): FeedItem[] {
  const parsed = parser.parse(xml) as {
    rss?: { channel?: { item?: unknown[] | unknown } };
    feed?: { entry?: unknown[] | unknown };
  };

  const rssItems = ensureArray(parsed.rss?.channel?.item).map((item) => {
    const entry = item as {
      title?: string;
      link?: string;
      description?: string;
      pubDate?: string;
      "content:encoded"?: string;
    };

    return {
      sourceId: source.id,
      sourceTitle: source.title,
      title: stripHtml(entry.title ?? ""),
      link: normalizeLink(entry.link),
      summary: stripHtml(entry.description ?? entry["content:encoded"] ?? ""),
      publishedAt: safePublishedAt(entry.pubDate),
      weight: source.weight,
    };
  });

  const atomItems = ensureArray(parsed.feed?.entry).map((item) => {
    const entry = item as {
      title?: string;
      link?: unknown;
      summary?: string;
      content?: string;
      updated?: string;
      published?: string;
    };

    return {
      sourceId: source.id,
      sourceTitle: source.title,
      title: stripHtml(entry.title ?? ""),
      link: normalizeLink(entry.link),
      summary: stripHtml(entry.summary ?? entry.content ?? ""),
      publishedAt: safePublishedAt(entry.published, entry.updated),
      weight: source.weight,
    };
  });

  return [...rssItems, ...atomItems].filter((item) => item.title && item.link);
}

function parseHtmlItems(source: NewsSourceConfig, html: string): FeedItem[] {
  const seen = new Set<string>();
  const items: FeedItem[] = [];
  const matches = html.matchAll(
    /<a\s[^>]*href=(?:"([^"]+)"|'([^']+)')[^>]*>([\s\S]*?)<\/a>/gi,
  );

  for (const match of matches) {
    const rawHref = match[1] ?? match[2] ?? "";
    const rawTitle = decodeHtmlEntities(stripHtml(match[3] ?? ""));

    if (!rawHref || !rawTitle) {
      continue;
    }

    if (rawTitle.length < 6 || rawTitle.length > 90) {
      continue;
    }

    if (blockedHtmlTitles.has(rawTitle)) {
      continue;
    }

    let link = "";
    try {
      link = new URL(rawHref, source.url).toString();
    } catch {
      continue;
    }

    if (!/^https?:\/\//i.test(link)) {
      continue;
    }

    const dedupeKey = `${rawTitle}::${link}`;
    if (seen.has(dedupeKey)) {
      continue;
    }

    seen.add(dedupeKey);
    items.push({
      sourceId: source.id,
      sourceTitle: source.title,
      title: rawTitle,
      link,
      summary: rawTitle,
      publishedAt: new Date().toISOString(),
      weight: source.weight,
    });

    if (items.length >= 18) {
      break;
    }
  }

  return items;
}

function extractItems(
  source: NewsSourceConfig,
  content: string,
  contentType: string | null,
) {
  const trimmed = content.trim();
  const looksLikeXml =
    contentType?.includes("xml") ||
    trimmed.startsWith("<?xml") ||
    trimmed.startsWith("<rss") ||
    trimmed.startsWith("<feed");

  if (looksLikeXml) {
    const feedItems = parseFeedItems(source, content);
    if (feedItems.length > 0) {
      return feedItems;
    }
  }

  return parseHtmlItems(source, content);
}

function scoreFeedItem(item: FeedItem) {
  const published = new Date(item.publishedAt).getTime();
  const hoursOld = Math.max(1, (Date.now() - published) / 3_600_000);
  const recencyScore = Math.max(20, 100 - Math.min(72, hoursOld) * 1.1);
  return Math.round(recencyScore + item.weight * 8);
}

function getDomainPattern(domainId: TopicDomainId) {
  return relevancePatterns[domainId];
}

function isRelevantTopic(item: FeedItem, domainId: TopicDomainId) {
  return getDomainPattern(domainId).test(`${item.title} ${item.summary}`);
}

function deriveAngle(title: string, domainId: TopicDomainId) {
  const normalized = title.trim();

  if (domainId === "tech") {
    if (/agent|智能体/i.test(normalized)) {
      return "从岗位和流程重构切入，判断智能体到底替代了什么、放大了什么。";
    }

    if (/browser|浏览器/i.test(normalized)) {
      return "重点放在入口争夺和工作流整合，而不是单点功能堆叠。";
    }

    if (/model|大模型|roi|成本/i.test(normalized)) {
      return "围绕速度、成本、可控性三张表，拆开讲企业决策。";
    }
  }

  const map: Record<TopicDomainId, string> = {
    tech: "把新闻本身转成可写角度，重点解释它会影响谁、为什么现在发生。",
    "current-affairs": "先梳理事件脉络，再拆政策影响、利益相关方和后续走势。",
    society: "从真实生活场景切入，重点写它会影响哪些人、哪些日常决策。",
    emotion: "围绕关系困境和情绪张力切入，重点写真实矛盾而不是鸡汤结论。",
    family: "从家庭分工、代际冲突或照护压力切入，强调现实处境和可执行建议。",
    education: "围绕学校、考试、教师或教育政策切入，重点解释变化对家长和学生意味着什么。",
    parenting: "从家长最关心的养育场景切入，重点给出清晰判断和边界提醒。",
  };

  return map[domainId];
}

function deriveKeywords(title: string) {
  return title
    .replace(/[^\p{L}\p{N}\s-]/gu, " ")
    .split(/\s+/)
    .filter((token) => token.length >= 2)
    .slice(0, 4);
}

function excerpt(content: string, limit: number) {
  return content.replace(/\s+/g, " ").trim().slice(0, limit);
}

function uniqueByTitle(items: FeedItem[]) {
  const deduped = new Map<string, FeedItem>();

  for (const item of items) {
    const key = item.title.trim().toLowerCase();
    const existing = deduped.get(key);

    if (!existing || scoreFeedItem(item) > scoreFeedItem(existing)) {
      deduped.set(key, item);
    }
  }

  return [...deduped.values()];
}

export async function fetchHotTopics(
  domainId: TopicDomainId = defaultNewsDomainId,
): Promise<TopicSignal[]> {
  const sourceConfig = await loadNewsSources();
  const scopedSources = sourceConfig.sources.filter((source) =>
    (source.domains ?? [defaultNewsDomainId]).includes(domainId),
  );

  const fetched = await Promise.all(
    scopedSources.map(async (source) => {
      try {
        const response = await fetch(source.url, {
          cache: "no-store",
          headers: {
            "User-Agent": "PulseDeskBot/1.0",
            Accept:
              "application/rss+xml, application/atom+xml, application/xml, text/xml, text/html;q=0.9",
          },
          signal: AbortSignal.timeout(15_000),
        });

        if (!response.ok) {
          return [] as FeedItem[];
        }

        const content = decodeResponseContent(
          response.headers.get("content-type"),
          await response.arrayBuffer(),
        );
        return extractItems(source, content, response.headers.get("content-type"));
      } catch {
        return [] as FeedItem[];
      }
    }),
  );

  const allItems = uniqueByTitle(fetched.flat());
  const relevantItems = allItems.filter((item) => isRelevantTopic(item, domainId));
  const pickedItems = (relevantItems.length > 0 ? relevantItems : allItems)
    .sort((left, right) => scoreFeedItem(right) - scoreFeedItem(left))
    .slice(0, 6);

  return pickedItems.map((item, index) => {
    const newsSummary =
      excerpt(item.summary || item.title, 160) ||
      `已从${getNewsDomainLabel(domainId)}领域新闻源抓取到该热点，建议继续扩写为选题卡片。`;

    return {
      id: `topic-live-${Date.now()}-${index}`,
      domainId,
      title: item.title,
      source: `${item.sourceTitle} | ${item.link}`,
      heat: Math.min(99, scoreFeedItem(item)),
      angle: deriveAngle(item.title, domainId),
      keywords: deriveKeywords(item.title),
      summary: newsSummary,
      newsSummary,
    };
  });
}
