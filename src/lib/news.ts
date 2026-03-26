import { promises as fs } from "node:fs";
import path from "node:path";

import { XMLParser } from "fast-xml-parser";

import { TopicSignal } from "@/lib/types";

interface NewsSourceConfig {
  id: string;
  title: string;
  url: string;
  weight: number;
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

function stripHtml(input: string) {
  return input.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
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
    const href = (link as { href?: string })?.href;
    return href ?? "";
  }

  return "";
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
    };

    return {
      sourceId: source.id,
      sourceTitle: source.title,
      title: entry.title ?? "",
      link: normalizeLink(entry.link),
      summary: stripHtml(entry.description ?? ""),
      publishedAt: entry.pubDate ?? new Date().toISOString(),
      weight: source.weight,
    };
  });

  const atomItems = ensureArray(parsed.feed?.entry).map((item) => {
    const entry = item as {
      title?: string;
      link?: unknown;
      summary?: string;
      updated?: string;
      published?: string;
    };

    return {
      sourceId: source.id,
      sourceTitle: source.title,
      title: entry.title ?? "",
      link: normalizeLink(entry.link),
      summary: stripHtml(entry.summary ?? ""),
      publishedAt: entry.published ?? entry.updated ?? new Date().toISOString(),
      weight: source.weight,
    };
  });

  return [...rssItems, ...atomItems].filter((item) => item.title && item.link);
}

function scoreFeedItem(item: FeedItem) {
  const published = new Date(item.publishedAt).getTime();
  const hoursOld = Math.max(1, (Date.now() - published) / 3_600_000);
  const recencyScore = Math.max(20, 100 - Math.min(72, hoursOld) * 1.1);
  return Math.round(recencyScore + item.weight * 8);
}

function deriveAngle(title: string) {
  const normalized = title.trim();

  if (/agent|智能体/i.test(normalized)) {
    return "从产品事件往业务场景落，看智能体到底替代了什么、放大了什么。";
  }

  if (/browser|浏览器/i.test(normalized)) {
    return "把焦点放在入口争夺和工作流整合，而不是单纯功能堆叠。";
  }

  if (/model|大模型|roi|成本/i.test(normalized)) {
    return "围绕速度、成本、可控性三张表，拆开讲企业决策。";
  }

  return "把新闻本身转成可写角度，重点解释它会影响谁、为什么现在发生。";
}

function deriveKeywords(title: string) {
  return title
    .replace(/[^\p{L}\p{N}\s-]/gu, " ")
    .split(/\s+/)
    .filter((token) => token.length >= 2)
    .slice(0, 4);
}

export async function fetchHotTopics(): Promise<TopicSignal[]> {
  const sources = await loadNewsSources();

  const fetched = await Promise.all(
    sources.sources.map(async (source) => {
      try {
        const response = await fetch(source.url, {
          cache: "no-store",
          headers: {
            "User-Agent": "PulseDeskBot/1.0",
          },
        });

        if (!response.ok) {
          return [] as FeedItem[];
        }

        const xml = await response.text();
        return parseFeedItems(source, xml);
      } catch {
        return [] as FeedItem[];
      }
    }),
  );

  const deduped = new Map<string, FeedItem>();

  for (const item of fetched.flat()) {
    const key = item.title.trim().toLowerCase();
    const existing = deduped.get(key);

    if (!existing || scoreFeedItem(item) > scoreFeedItem(existing)) {
      deduped.set(key, item);
    }
  }

  return [...deduped.values()]
    .sort((left, right) => scoreFeedItem(right) - scoreFeedItem(left))
    .slice(0, 6)
    .map((item, index) => ({
      id: `topic-live-${Date.now()}-${index}`,
      title: item.title,
      source: `${item.sourceTitle} · ${item.link}`,
      heat: Math.min(99, scoreFeedItem(item)),
      angle: deriveAngle(item.title),
      keywords: deriveKeywords(item.title),
      summary:
        excerpt(item.summary || item.title, 96) ||
        "已从预定义新闻源抓取到该热点，建议进一步扩写为选题卡片。",
    }));
}

function excerpt(content: string, limit: number) {
  return content.replace(/\s+/g, " ").trim().slice(0, limit);
}
