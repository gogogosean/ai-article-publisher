import { promises as fs } from "node:fs";
import path from "node:path";

import { BrowserContext, chromium } from "playwright";

import {
  ConnectorCredentialProfile,
  resolveConnectorPassword,
} from "@/lib/connector-profiles";

interface ActiveLoginSession {
  context: BrowserContext;
  userDataDir: string;
}

declare global {
  var __pulseDeskLoginSessions:
    | Map<string, ActiveLoginSession>
    | undefined;
}

const activeSessions =
  globalThis.__pulseDeskLoginSessions ??
  (globalThis.__pulseDeskLoginSessions = new Map<string, ActiveLoginSession>());

function sessionDirectory() {
  return path.join(process.cwd(), "data", "sessions");
}

function browserDirectory(connectorId: string) {
  return path.join(process.cwd(), "data", "browser", connectorId);
}

function sessionFile(connectorId: string) {
  return path.join(sessionDirectory(), `${connectorId}.json`);
}

function fallbackLoginUrl(platform: string) {
  const mapping: Record<string, string> = {
    xiaohongshu: "https://creator.xiaohongshu.com/login",
    zhihu: "https://www.zhihu.com/signin",
    wechat: "https://mp.weixin.qq.com/",
  };

  return mapping[platform] ?? "about:blank";
}

async function ensureLoginDirectories(connectorId: string) {
  await fs.mkdir(sessionDirectory(), { recursive: true });
  await fs.mkdir(browserDirectory(connectorId), { recursive: true });
}

async function tryFillInput(
  context: BrowserContext,
  selectorCandidates: string[],
  value: string,
) {
  if (!value) {
    return false;
  }

  const page = context.pages()[0] ?? (await context.newPage());

  for (const selector of selectorCandidates) {
    try {
      const locator = page.locator(selector).first();

      if ((await locator.count()) > 0 && (await locator.isVisible())) {
        await locator.fill(value, { timeout: 1000 });
        return true;
      }
    } catch {
      continue;
    }
  }

  return false;
}

async function prefillCredentials(
  context: BrowserContext,
  profile: ConnectorCredentialProfile,
) {
  const password = resolveConnectorPassword(profile);

  await tryFillInput(
    context,
    [
      "input[type='email']",
      "input[type='tel']",
      "input[name*='user']",
      "input[name*='account']",
      "input[type='text']",
    ],
    profile.username,
  );

  if (profile.loginMode !== "cookie-reuse") {
    await tryFillInput(
      context,
      ["input[type='password']", "input[name*='pass']"],
      password,
    );
  }
}

export async function startLoginAssistant(
  connectorId: string,
  profile: ConnectorCredentialProfile,
) {
  await ensureLoginDirectories(connectorId);

  const existing = activeSessions.get(connectorId);
  if (existing) {
    return {
      loginUrl: profile.loginUrl ?? fallbackLoginUrl(profile.platform),
      sessionPath: sessionFile(connectorId),
      reused: true,
    };
  }

  const context = await chromium.launchPersistentContext(browserDirectory(connectorId), {
    headless: false,
  });

  const page = context.pages()[0] ?? (await context.newPage());
  const loginUrl = profile.loginUrl ?? fallbackLoginUrl(profile.platform);
  await page.goto(loginUrl, { waitUntil: "domcontentloaded" });
  await page.bringToFront();
  await prefillCredentials(context, profile);

  activeSessions.set(connectorId, {
    context,
    userDataDir: browserDirectory(connectorId),
  });

  return {
    loginUrl,
    sessionPath: sessionFile(connectorId),
    reused: false,
  };
}

export async function saveLoginSession(connectorId: string) {
  const current = activeSessions.get(connectorId);

  if (!current) {
    throw new Error("当前没有进行中的登录助手会话。");
  }

  const target = sessionFile(connectorId);
  await current.context.storageState({ path: target });
  await current.context.close();
  activeSessions.delete(connectorId);

  const stat = await fs.stat(target);
  return {
    path: target,
    updatedAt: stat.mtime.toISOString(),
  };
}

export async function getLoginSessionStatus(connectorId: string) {
  const target = sessionFile(connectorId);
  const active = activeSessions.has(connectorId);

  try {
    const stat = await fs.stat(target);
    return {
      active,
      exists: true,
      updatedAt: stat.mtime.toISOString(),
      path: target,
    };
  } catch {
    return {
      active,
      exists: false,
      updatedAt: null,
      path: target,
    };
  }
}
