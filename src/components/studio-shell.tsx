"use client";

import { startTransition, useDeferredValue, useEffect, useState } from "react";

import { getNewsDomainLabel, newsDomainOptions } from "@/lib/news-domains";
import {
  PublishChannelPack,
  SkillProfile,
  TopicDomainId,
  WorkspaceState,
} from "@/lib/types";

interface StudioShellProps {
  initialWorkspace: WorkspaceState;
}

interface WorkspaceResponse {
  workspace: WorkspaceState;
}

interface ActionResult {
  message: string;
}

type ProviderApiStyle = "openai" | "anthropic";

interface ProviderConfigPayload {
  providerName: string;
  modelId: string;
  baseUrl: string;
  apiStyle: ProviderApiStyle;
  hasApiKey: boolean;
  maskedApiKey: string;
  updatedAt: string | null;
}

interface ProviderConfigResponse {
  config: ProviderConfigPayload;
}

interface ProviderValidationResponse extends ActionResult {
  ok: boolean;
}

const skillPromptPlaceholder = [
  "示例：",
  "你是中文科技内容编辑。",
  "请围绕输入热点完成以下任务：",
  "1. 先判断这条新闻是否值得写；",
  "2. 如果值得写，提炼一个明确观点；",
  "3. 输出适合公开发布的正文，不要写成审稿意见。",
].join("\n");

const skillRulesPlaceholder = [
  "执行规则示例：",
  "1. 优先保留可核实事实，不写传闻。",
  "2. 开头 3 段内必须亮出核心判断。",
  "3. 删除“值得注意的是”“某种程度上”这类空话。",
  "4. 结尾不要喊口号，要保留现实约束。",
].join("\n");

function formatDate(iso: string | null) {
  if (!iso) {
    return "未执行";
  }

  return new Intl.DateTimeFormat("zh-CN", {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  }).format(new Date(iso));
}

function statusClass(status: string) {
  const map: Record<string, string> = {
    completed: "bg-emerald-100 text-emerald-800",
    manual: "bg-amber-100 text-amber-900",
    ready: "bg-emerald-100 text-emerald-800",
    pending: "bg-zinc-200 text-zinc-700",
    published: "bg-sky-100 text-sky-900",
    "partial-published": "bg-indigo-100 text-indigo-800",
    scheduled: "bg-violet-100 text-violet-900",
    monitoring: "bg-zinc-200 text-zinc-700",
    drafting: "bg-orange-100 text-orange-900",
    reviewing: "bg-amber-100 text-amber-900",
    running: "bg-sky-100 text-sky-900",
    online: "bg-emerald-100 text-emerald-800",
    beta: "bg-zinc-200 text-zinc-700",
    "manual-step": "bg-amber-100 text-amber-900",
    cooldown: "bg-rose-100 text-rose-900",
    warning: "bg-amber-100 text-amber-900",
    success: "bg-emerald-100 text-emerald-800",
    info: "bg-sky-100 text-sky-900",
  };

  return map[status] ?? "bg-zinc-200 text-zinc-700";
}

function statusLabel(status: string) {
  const map: Record<string, string> = {
    completed: "已完成",
    manual: "人工确认",
    ready: "待发布",
    pending: "未发布",
    published: "已发布",
    "partial-published": "部分已发布",
    scheduled: "已排期",
    monitoring: "监测中",
    drafting: "写作中",
    reviewing: "审阅中",
    running: "进行中",
    online: "在线",
    beta: "测试中",
    "manual-step": "人工步骤",
    cooldown: "冷却中",
    warning: "警告",
    success: "成功",
    info: "信息",
  };

  return map[status] ?? status;
}

function provenanceLabel(skill: SkillProfile["provenance"]) {
  return skill === "preset" ? "预置 Skill" : "自定义 Skill";
}

function automationLabel(mode: "auto" | "human-gate") {
  return mode === "auto" ? "自动执行" : "人工门禁";
}

function riskLabel(riskLevel: "low" | "medium" | "high") {
  const map = {
    low: "低风险",
    medium: "中风险",
    high: "高风险",
  };

  return map[riskLevel];
}

async function postJson<T>(url: string, body?: Record<string, unknown>) {
  const response = await fetch(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
    },
    body: body ? JSON.stringify(body) : undefined,
  });

  if (!response.ok) {
    const errorPayload = (await response.json().catch(() => null)) as ActionResult | null;
    throw new Error(errorPayload?.message ?? "请求失败。");
  }

  return (await response.json()) as T;
}

async function getJson<T>(url: string) {
  const response = await fetch(url, { cache: "no-store" });

  if (!response.ok) {
    const errorPayload = (await response.json().catch(() => null)) as ActionResult | null;
    throw new Error(errorPayload?.message ?? "请求失败。");
  }

  return (await response.json()) as T;
}

export function StudioShell({ initialWorkspace }: StudioShellProps) {
  const [workspace, setWorkspace] = useState(initialWorkspace);
  const [query, setQuery] = useState("");
  const [selectedArticleId, setSelectedArticleId] = useState(
    initialWorkspace.workflow.selectedArticleId,
  );
  const [selectedDomainId, setSelectedDomainId] = useState<TopicDomainId>(
    initialWorkspace.workflow.selectedDomainId,
  );
  const [selectedTopicId, setSelectedTopicId] = useState(
    initialWorkspace.workflow.selectedTopicId,
  );
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [notice, setNotice] = useState(
    "系统已就绪，可以刷新真实热点、启动登录助手，或直接运行整条写作流程。",
  );
  const [wordCountForm, setWordCountForm] = useState({
    min: String(initialWorkspace.workflow.wordCount.min),
    max: String(initialWorkspace.workflow.wordCount.max),
  });
  const [skillForm, setSkillForm] = useState({
    name: "",
    purpose: "",
    prompt: "",
  });
  const [providerForm, setProviderForm] = useState({
    providerName: "MiniMax",
    modelId: "MiniMax-M2.7",
    baseUrl: "https://api.minimaxi.com/v1",
    apiStyle: "openai" as ProviderApiStyle,
    apiKey: "",
    hasApiKey: false,
    maskedApiKey: "",
    updatedAt: null as string | null,
  });

  const deferredQuery = useDeferredValue(query);
  const term = deferredQuery.trim().toLowerCase();
  const filteredArticles = term
    ? workspace.library.filter((article) => {
        const haystack = `${article.title} ${article.tags.join(" ")}`.toLowerCase();
        return haystack.includes(term);
      })
    : workspace.library;

  const selectedArticle =
    workspace.library.find((article) => article.id === selectedArticleId) ??
    filteredArticles[0] ??
    workspace.library[0] ??
    null;

  const selectedTopic =
    workspace.hotTopics.find((topic) => topic.id === selectedTopicId) ??
    workspace.hotTopics[0] ??
    null;

  const selectedTopicArticle = selectedTopic
    ? workspace.library.find((article) => article.topicId === selectedTopic.id) ?? null
    : null;
  const selectedDomainOption =
    newsDomainOptions.find((item) => item.id === selectedDomainId) ?? newsDomainOptions[0];

  const currentVersion = selectedArticle
    ? selectedArticle.versions.find((version) => version.id === selectedArticle.currentVersionId) ??
      selectedArticle.versions[0] ??
      null
    : null;

  useEffect(() => {
    void getJson<ProviderConfigResponse>("/api/provider-config")
      .then((payload) => {
        setProviderForm((current) => ({
          ...current,
          providerName: payload.config.providerName,
          modelId: payload.config.modelId,
          baseUrl: payload.config.baseUrl,
          apiStyle: payload.config.apiStyle,
          apiKey: "",
          hasApiKey: payload.config.hasApiKey,
          maskedApiKey: payload.config.maskedApiKey,
          updatedAt: payload.config.updatedAt,
        }));
      })
      .catch(() => {
        // Keep the local default form if the local provider config is unavailable.
      });
  }, []);

  async function applyWorkspaceAction(
    key: string,
    request: Promise<WorkspaceResponse>,
    successMessage: string,
  ) {
    try {
      setBusyKey(key);
      const payload = await request;
      startTransition(() => {
        setWorkspace(payload.workspace);
        setSelectedArticleId(payload.workspace.workflow.selectedArticleId);
        setSelectedDomainId(payload.workspace.workflow.selectedDomainId);
        setSelectedTopicId(payload.workspace.workflow.selectedTopicId);
        setWordCountForm({
          min: String(payload.workspace.workflow.wordCount.min),
          max: String(payload.workspace.workflow.wordCount.max),
        });
      });
      setNotice(successMessage);
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "操作失败。");
    } finally {
      setBusyKey(null);
    }
  }

  async function handleModelChange(modelId: string) {
    await applyWorkspaceAction(
      "model",
      postJson<WorkspaceResponse>("/api/models/select", { modelId }),
      "模型已切换，后续工作流会基于新模型执行。",
    );
  }

  async function handleRefreshTopics(domainId = selectedDomainId) {
    await applyWorkspaceAction(
      "topics",
      postJson<WorkspaceResponse>("/api/topics/refresh", { domainId }),
      "热点已从预定义新闻源刷新。",
    );
    setNotice(`${getNewsDomainLabel(domainId)}领域热点已从预定义新闻源刷新。`);
  }

  async function handleRunWorkflow() {
    await applyWorkspaceAction(
      "workflow",
      postJson<WorkspaceResponse>("/api/workflow/run", { topicId: selectedTopicId }),
      "工作流已完成一轮运行，最新终稿和版本记录已更新。",
    );
  }

  function handleTopicSelect(topicId: string) {
    setSelectedTopicId(topicId);
    const matchedArticle = workspace.library.find((article) => article.topicId === topicId);

    if (matchedArticle) {
      setSelectedArticleId(matchedArticle.id);
      setNotice(`已切换到对应选题《${matchedArticle.title}》。运行工作流会更新这篇文章。`);
      return;
    }

    setNotice("当前选题还没有文章卡片。运行一轮完整工作流时，系统会自动创建对应文章。");
  }

  async function handleSaveWorkflowSettings() {
    const wordCountMin = Number(wordCountForm.min);
    const wordCountMax = Number(wordCountForm.max);

    if (!Number.isFinite(wordCountMin) || !Number.isFinite(wordCountMax)) {
      setNotice("请填写有效的字数范围。");
      return;
    }

    await applyWorkspaceAction(
      "workflow-settings",
      postJson<WorkspaceResponse>("/api/workflow/settings", {
        wordCountMin,
        wordCountMax,
      }),
      "工作流字数范围已更新。",
    );
  }

  async function handleSaveProviderConfig() {
    if (!providerForm.providerName.trim() || !providerForm.modelId.trim()) {
      setNotice("请至少填写供应商名称和实际模型 ID。");
      return;
    }

    if (!providerForm.baseUrl.trim()) {
      setNotice("请填写 Base URL。");
      return;
    }

    try {
      setBusyKey("provider-config");
      const payload = await postJson<ProviderConfigResponse>("/api/provider-config", {
        providerName: providerForm.providerName,
        modelId: providerForm.modelId,
        baseUrl: providerForm.baseUrl,
        apiStyle: providerForm.apiStyle,
        apiKey: providerForm.apiKey,
      });

      setProviderForm((current) => ({
        ...current,
        providerName: payload.config.providerName,
        modelId: payload.config.modelId,
        baseUrl: payload.config.baseUrl,
        apiStyle: payload.config.apiStyle,
        apiKey: "",
        hasApiKey: payload.config.hasApiKey,
        maskedApiKey: payload.config.maskedApiKey,
        updatedAt: payload.config.updatedAt,
      }));
      setNotice("供应商 API 配置已保存到本地文件，不会提交到 Git 仓库。");
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "供应商配置保存失败。");
    } finally {
      setBusyKey(null);
    }
  }

  async function handleValidateProviderConfig() {
    if (!providerForm.providerName.trim() || !providerForm.modelId.trim()) {
      setNotice("请先填写模型供应商名称和实际模型 ID，再执行验证。");
      return;
    }

    if (!providerForm.baseUrl.trim()) {
      setNotice("请先填写 Base URL，再执行验证。");
      return;
    }

    if (!providerForm.apiKey.trim() && !providerForm.hasApiKey) {
      setNotice("请先输入 API Key，或先本地保存一份 API 配置。");
      return;
    }

    try {
      setBusyKey("provider-validate");
      const payload = await postJson<ProviderValidationResponse>(
        "/api/provider-config/validate",
        {
          providerName: providerForm.providerName,
          modelId: providerForm.modelId,
          baseUrl: providerForm.baseUrl,
          apiStyle: providerForm.apiStyle,
          apiKey: providerForm.apiKey,
        },
      );

      setNotice(payload.message);
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "供应商配置验证失败。");
    } finally {
      setBusyKey(null);
    }
  }

  async function handleRepairWorkspace() {
    await applyWorkspaceAction(
      "workspace-repair",
      postJson<WorkspaceResponse>("/api/workspace/repair"),
      "工作区文件已经完成修复并重新写回 UTF-8。",
    );
  }

  async function handleCreateSkill() {
    if (!skillForm.name.trim() || !skillForm.purpose.trim() || !skillForm.prompt.trim()) {
      setNotice("请把 Skill 名称、用途和提示词都填完整。");
      return;
    }

    await applyWorkspaceAction(
      "skill",
      postJson<WorkspaceResponse>("/api/skills", skillForm),
      "自定义 Skill 已加入工作区。",
    );

    setSkillForm({
      name: "",
      purpose: "",
      prompt: "",
    });
  }

  async function handlePrepareConnector(connectorId: string) {
    await applyWorkspaceAction(
      connectorId,
      postJson<WorkspaceResponse>(`/api/connectors/${connectorId}/prepare`),
      "渠道登录预检已执行，系统会遵循人工确认和风控降级策略。",
    );
  }

  async function handleStartLogin(connectorId: string) {
    await applyWorkspaceAction(
      `login-start-${connectorId}`,
      postJson<WorkspaceResponse>(`/api/connectors/${connectorId}/session/start`),
      "登录助手已启动。请在弹出的浏览器里完成登录、验证码或 2FA，再回来点击“保存会话”。",
    );
  }

  async function handleSaveLogin(connectorId: string) {
    await applyWorkspaceAction(
      `login-save-${connectorId}`,
      postJson<WorkspaceResponse>(`/api/connectors/${connectorId}/session/save`),
      "登录会话已保存，后续可以优先复用本地会话。",
    );
  }

  async function handleCheckLogin(connectorId: string) {
    await applyWorkspaceAction(
      `login-status-${connectorId}`,
      postJson<WorkspaceResponse>(`/api/connectors/${connectorId}/session/status`),
      "会话状态已检查。",
    );
  }

  async function handleSnapshot(articleId: string) {
    await applyWorkspaceAction(
      `snapshot-${articleId}`,
      postJson<WorkspaceResponse>(`/api/library/${articleId}/snapshot`),
      "版本快照已创建，可以继续试写或回滚。",
    );
  }

  async function handleRefreshAnalytics() {
    await applyWorkspaceAction(
      "analytics",
      postJson<WorkspaceResponse>("/api/analytics/refresh"),
      "真实数据已同步。公众号走官方接口，其他渠道可通过本地手工导入文件回流。",
    );
  }

  async function handleGeneratePublishPack(articleId: string) {
    await applyWorkspaceAction(
      `publish-pack-${articleId}`,
      postJson<WorkspaceResponse>(`/api/library/${articleId}/publish-pack`),
      "安全发布包已生成。系统只导出内容并协助打开后台，不会自动点击发布。",
    );
  }

  async function handleMarkPublished(
    articleId: string,
    connectorId: string,
    channelName: string,
  ) {
    await applyWorkspaceAction(
      `publish-confirm-${articleId}-${connectorId}`,
      postJson<WorkspaceResponse>(`/api/library/${articleId}/publish/confirm`, {
        connectorId,
      }),
      `${channelName} 已标记为人工发布完成。`,
    );
  }

  function handleOpenBackend(pack: PublishChannelPack) {
    window.open(pack.backendUrl, "_blank", "noopener,noreferrer");
    setNotice(
      `${pack.channelName} 后台已打开。请人工检查标题、正文、标签和账号状态后再手动点击发布。`,
    );
  }

  async function handleCopyText(key: string, text: string, message: string) {
    try {
      setBusyKey(key);
      await navigator.clipboard.writeText(text);
      setNotice(message);
    } catch {
      setNotice("复制失败，请手动复制。");
    } finally {
      setBusyKey(null);
    }
  }

  if (!selectedArticle || !selectedTopic || !currentVersion) {
    return (
      <main className="mx-auto flex w-full max-w-7xl flex-col gap-6 px-4 py-6 sm:px-6 lg:px-8">
        <section className="panel space-y-4">
          <div>
            <p className="eyebrow">Workspace</p>
            <h1 className="text-3xl font-semibold tracking-tight text-[#102e3c]">
              AI 文章发布管理系统
            </h1>
          </div>
          <p className="text-sm leading-7 text-[#546975]">
            当前工作区没有可展示的文章或热点数据。请先刷新热点，或检查 `data/workspace.json`
            是否为空。
          </p>
          <div className="flex flex-wrap gap-3">
            <label className="flex min-w-[15rem] flex-1 flex-col gap-2 sm:max-w-xs">
              <span className="text-xs font-medium uppercase tracking-[0.18em] text-[#7a8b93]">
                热点领域
              </span>
              <select
                className="field"
                value={selectedDomainId}
                onChange={(event) => {
                  setSelectedDomainId(event.target.value as TopicDomainId);
                }}
              >
                {newsDomainOptions.map((option) => (
                  <option key={option.id} value={option.id}>
                    {option.label}
                  </option>
                ))}
              </select>
            </label>
            <button
              type="button"
              onClick={() => {
                void handleRefreshTopics(selectedDomainId);
              }}
              disabled={busyKey === "topics"}
              className="primary-button"
            >
              {busyKey === "topics" ? "刷新中..." : "刷新真实热点"}
            </button>
            <button
              type="button"
              onClick={() => {
                void handleRepairWorkspace();
              }}
              disabled={busyKey === "workspace-repair"}
              className="soft-button"
            >
              {busyKey === "workspace-repair" ? "修复中..." : "修复工作区文件"}
            </button>
          </div>
        </section>
      </main>
    );
  }

  return (
    <main className="mx-auto flex w-full max-w-7xl flex-col gap-6 px-4 py-6 sm:px-6 lg:px-8">
      <section className="hero-grid rounded-[2rem] border border-white/70 bg-[linear-gradient(135deg,rgba(255,255,255,0.96),rgba(247,241,233,0.94))] p-5 shadow-[0_20px_80px_rgba(23,59,74,0.12)] sm:p-8">
        <div className="space-y-5">
          <span className="inline-flex rounded-full bg-[#123a4a] px-4 py-1 text-xs font-semibold uppercase tracking-[0.24em] text-white">
            PulseDesk AI Publisher
          </span>
          <div className="space-y-3">
            <h1 className="max-w-3xl text-4xl font-semibold tracking-tight text-[#102e3c] sm:text-5xl">
              AI 文章发布管理系统
            </h1>
            <p className="max-w-3xl text-sm leading-7 text-[#4b6170] sm:text-base">
              一个可运行的编辑工作台：切换大模型、自定义写作 Skill、刷新真实热点、跑通从选题到定稿的流程，并把文库、版本、渠道登录与数据回流放在同一个界面里。
            </p>
          </div>
          <div className="flex flex-wrap gap-3 text-sm text-[#305364]">
            <span className="rounded-full bg-[#e0f0ef] px-4 py-2">
              自动化覆盖 {workspace.overview.automationCoverage}%
            </span>
            <span className="rounded-full bg-[#fff2dd] px-4 py-2">
              当前模型{" "}
              {
                workspace.models.find(
                  (model) => model.id === workspace.workflow.selectedModelId,
                )?.name
              }
            </span>
            <span className="rounded-full bg-[#e6edf7] px-4 py-2">
              最近运行 {formatDate(workspace.workflow.lastRunAt)}
            </span>
            <span className="rounded-full bg-[#edf5ea] px-4 py-2">
              目标字数 {workspace.workflow.wordCount.min}-{workspace.workflow.wordCount.max}
            </span>
          </div>
        </div>

        <div className="grid gap-4 rounded-[1.5rem] bg-[#123a4a] p-5 text-white shadow-[inset_0_1px_0_rgba(255,255,255,0.12)]">
          <div className="grid grid-cols-2 gap-3">
            <article className="rounded-3xl bg-white/10 p-4 backdrop-blur">
              <p className="text-xs uppercase tracking-[0.22em] text-white/70">草稿中</p>
              <strong className="mt-3 block text-3xl">{workspace.overview.draftCount}</strong>
            </article>
            <article className="rounded-3xl bg-white/10 p-4 backdrop-blur">
              <p className="text-xs uppercase tracking-[0.22em] text-white/70">已发布</p>
              <strong className="mt-3 block text-3xl">
                {workspace.overview.publishedCount}
              </strong>
            </article>
            <article className="rounded-3xl bg-white/10 p-4 backdrop-blur">
              <p className="text-xs uppercase tracking-[0.22em] text-white/70">总阅读</p>
              <strong className="mt-3 block text-3xl">
                {workspace.overview.totalReads.toLocaleString("zh-CN")}
              </strong>
            </article>
            <article className="rounded-3xl bg-white/10 p-4 backdrop-blur">
              <p className="text-xs uppercase tracking-[0.22em] text-white/70">总转发</p>
              <strong className="mt-3 block text-3xl">
                {workspace.overview.totalShares.toLocaleString("zh-CN")}
              </strong>
            </article>
          </div>

          <div className="rounded-3xl bg-white/8 px-4 py-3 text-sm leading-6 text-white/80">
            {notice}
          </div>

          <div className="flex flex-wrap gap-3">
            <label className="flex min-w-[15rem] flex-1 flex-col gap-2 text-left sm:max-w-xs">
              <span className="text-xs font-medium uppercase tracking-[0.18em] text-white/70">
                热点领域
              </span>
              <select
                className="rounded-2xl border border-white/15 bg-white/10 px-4 py-3 text-sm text-white outline-none transition focus:border-white/40"
                value={selectedDomainId}
                onChange={(event) => {
                  setSelectedDomainId(event.target.value as TopicDomainId);
                }}
              >
                {newsDomainOptions.map((option) => (
                  <option key={option.id} value={option.id} className="text-[#173847]">
                    {option.label}
                  </option>
                ))}
              </select>
              <span className="text-xs leading-5 text-white/65">
                {selectedDomainOption.hint}
              </span>
            </label>
            <button
              type="button"
              onClick={() => {
                void handleRefreshTopics(selectedDomainId);
              }}
              disabled={busyKey === "topics"}
              className="rounded-full bg-white/14 px-5 py-3 text-sm font-semibold text-white transition hover:bg-white/22 disabled:cursor-not-allowed disabled:opacity-60"
            >
              {busyKey === "topics" ? "刷新热点中..." : "刷新真实热点"}
            </button>
            <button
              type="button"
              onClick={() => {
                void handleRunWorkflow();
              }}
              disabled={busyKey === "workflow"}
              className="rounded-full bg-[#ff8a3d] px-5 py-3 text-sm font-semibold text-[#1b2430] transition hover:bg-[#ff9c5b] disabled:cursor-not-allowed disabled:opacity-60"
            >
              {busyKey === "workflow" ? "工作流运行中..." : "运行一轮完整工作流"}
            </button>
          </div>
        </div>
      </section>

      <section className="grid gap-6 xl:grid-cols-[1.2fr_1fr]">
        <div className="panel space-y-5">
          <div className="section-head">
            <div>
              <p className="eyebrow">Workflow</p>
              <h2>写作总控台</h2>
            </div>
            <button
              type="button"
              onClick={() => {
                void handleRefreshAnalytics();
              }}
              disabled={busyKey === "analytics"}
              className="soft-button"
            >
              {busyKey === "analytics" ? "刷新中..." : "刷新真实数据"}
            </button>
          </div>

          <div className="grid gap-4 lg:grid-cols-[1fr_1.1fr]">
            <article className="subpanel space-y-4">
              <div>
                <label className="label" htmlFor="model-select">
                  大模型切换
                </label>
                <select
                  id="model-select"
                  className="field"
                  value={workspace.workflow.selectedModelId}
                  onChange={(event) => {
                    void handleModelChange(event.target.value);
                  }}
                >
                  {workspace.models.map((model) => (
                    <option key={model.id} value={model.id}>
                      {model.name} / {model.vendor}
                    </option>
                  ))}
                </select>
                <p className="mt-2 text-sm leading-6 text-[#687b87]">
                  {
                    workspace.models.find(
                      (model) => model.id === workspace.workflow.selectedModelId,
                    )?.note
                  }
                </p>
              </div>

              <div className="space-y-3 rounded-[1.25rem] border border-[#d8e4e1] bg-[#f7faf8] p-4">
                <div>
                  <p className="label">模型供应商 / API 配置</p>
                  <p className="text-sm text-[#687b87]">
                    API Key、Base URL 和实际模型 ID 只保存在本地 `config/model-provider.local.json`，
                    已加入 `.gitignore`。切换供应商时，直接修改这里即可。
                  </p>
                </div>

                <div className="grid gap-3 sm:grid-cols-2">
                  <label className="space-y-2">
                    <span className="text-xs font-medium uppercase tracking-[0.18em] text-[#7a8b93]">
                      供应商名称
                    </span>
                    <input
                      className="field"
                      value={providerForm.providerName}
                      onChange={(event) =>
                        setProviderForm((current) => ({
                          ...current,
                          providerName: event.target.value,
                        }))
                      }
                    />
                  </label>
                  <label className="space-y-2">
                    <span className="text-xs font-medium uppercase tracking-[0.18em] text-[#7a8b93]">
                      实际模型 ID
                    </span>
                    <input
                      className="field"
                      value={providerForm.modelId}
                      onChange={(event) =>
                        setProviderForm((current) => ({
                          ...current,
                          modelId: event.target.value,
                        }))
                      }
                    />
                  </label>
                </div>

                <label className="space-y-2">
                  <span className="text-xs font-medium uppercase tracking-[0.18em] text-[#7a8b93]">
                    Base URL
                  </span>
                  <input
                    className="field"
                    value={providerForm.baseUrl}
                    onChange={(event) =>
                      setProviderForm((current) => ({
                        ...current,
                        baseUrl: event.target.value,
                      }))
                    }
                  />
                </label>

                <div className="grid gap-3 sm:grid-cols-2">
                  <label className="space-y-2">
                    <span className="text-xs font-medium uppercase tracking-[0.18em] text-[#7a8b93]">
                      API 风格
                    </span>
                    <select
                      className="field"
                      value={providerForm.apiStyle}
                      onChange={(event) =>
                        setProviderForm((current) => ({
                          ...current,
                          apiStyle: event.target.value as ProviderApiStyle,
                        }))
                      }
                    >
                      <option value="openai">OpenAI-compatible</option>
                      <option value="anthropic">Anthropic-compatible</option>
                    </select>
                  </label>
                  <label className="space-y-2">
                    <span className="text-xs font-medium uppercase tracking-[0.18em] text-[#7a8b93]">
                      API Key
                    </span>
                    <input
                      className="field"
                      type="password"
                      placeholder={
                        providerForm.hasApiKey && providerForm.maskedApiKey
                          ? `已保存：${providerForm.maskedApiKey}`
                          : "输入新的 API Key"
                      }
                      value={providerForm.apiKey}
                      onChange={(event) =>
                        setProviderForm((current) => ({
                          ...current,
                          apiKey: event.target.value,
                        }))
                      }
                    />
                  </label>
                </div>

                <button
                  type="button"
                  onClick={() => {
                    void handleValidateProviderConfig();
                  }}
                  disabled={busyKey === "provider-validate"}
                  className="soft-button"
                >
                  {busyKey === "provider-validate" ? "验证中..." : "验证配置"}
                </button>

                <div className="rounded-2xl bg-white px-3 py-2 text-sm leading-6 text-[#546975]">
                  <p>已保存密钥：{providerForm.hasApiKey ? "是" : "否"}</p>
                  <p>最近更新：{formatDate(providerForm.updatedAt)}</p>
                </div>

                <button
                  type="button"
                  onClick={() => {
                    void handleSaveProviderConfig();
                  }}
                  disabled={busyKey === "provider-config"}
                  className="soft-button"
                >
                  {busyKey === "provider-config" ? "保存中..." : "本地保存 API 配置"}
                </button>
              </div>

              <div className="space-y-3 rounded-[1.25rem] border border-[#d8e4e1] bg-[#f7faf8] p-4">
                <div>
                  <p className="label">文章字数</p>
                  <p className="text-sm text-[#687b87]">
                    可以自定义每轮工作流的目标范围，生成、改写和定稿都会按这个范围约束。
                  </p>
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <label className="space-y-2">
                    <span className="text-xs font-medium uppercase tracking-[0.18em] text-[#7a8b93]">
                      最少字数
                    </span>
                    <input
                      className="field"
                      inputMode="numeric"
                      value={wordCountForm.min}
                      onChange={(event) =>
                        setWordCountForm((current) => ({
                          ...current,
                          min: event.target.value,
                        }))
                      }
                    />
                  </label>
                  <label className="space-y-2">
                    <span className="text-xs font-medium uppercase tracking-[0.18em] text-[#7a8b93]">
                      最多字数
                    </span>
                    <input
                      className="field"
                      inputMode="numeric"
                      value={wordCountForm.max}
                      onChange={(event) =>
                        setWordCountForm((current) => ({
                          ...current,
                          max: event.target.value,
                        }))
                      }
                    />
                  </label>
                </div>
                <div className="flex flex-wrap gap-3">
                  <button
                    type="button"
                    onClick={() => {
                      void handleSaveWorkflowSettings();
                    }}
                    disabled={busyKey === "workflow-settings"}
                    className="soft-button"
                  >
                    {busyKey === "workflow-settings" ? "保存中..." : "保存字数设置"}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      void handleRepairWorkspace();
                    }}
                    disabled={busyKey === "workspace-repair"}
                    className="soft-button"
                  >
                    {busyKey === "workspace-repair" ? "修复中..." : "修复工作区文件"}
                  </button>
                </div>
              </div>

              <div className="space-y-3">
                <div className="flex items-center justify-between gap-3">
                  <p className="label">热点候选</p>
                  {selectedTopicArticle ? (
                    <span className="mini-pill">{statusLabel(selectedTopicArticle.status)}</span>
                  ) : (
                    <span className="mini-pill">待建文章</span>
                  )}
                </div>
                {workspace.hotTopics.map((topic) => {
                  const linkedArticle =
                    workspace.library.find((article) => article.topicId === topic.id) ?? null;

                  return (
                    <button
                      key={topic.id}
                      type="button"
                      onClick={() => handleTopicSelect(topic.id)}
                      className={`topic-card ${
                        selectedTopicId === topic.id ? "topic-card-active" : ""
                      }`}
                    >
                      <div className="flex items-start justify-between gap-3">
                        <div className="text-left">
                          <h3 className="font-medium text-[#143847]">{topic.title}</h3>
                          <p className="mt-2 text-xs text-[#72858f]">
                            {topic.source} · 热度 {topic.heat}
                          </p>
                        </div>
                        <span className="mini-pill">
                          {linkedArticle ? statusLabel(linkedArticle.status) : "待写作"}
                        </span>
                      </div>
                      <p className="mt-3 text-sm leading-6 text-[#4f6672]">{topic.angle}</p>
                      <p className="mt-3 text-sm leading-6 text-[#627784]">
                        {topic.newsSummary ?? topic.summary}
                      </p>
                      <div className="mt-3 flex flex-wrap gap-2">
                        {topic.keywords.map((keyword) => (
                          <span key={`${topic.id}-${keyword}`} className="mini-pill">
                            {keyword}
                          </span>
                        ))}
                      </div>
                    </button>
                  );
                })}
              </div>
            </article>

            <article className="subpanel space-y-4">
              <div>
                <p className="label">流水线阶段</p>
                <p className="text-sm text-[#687b87]">
                  发布阶段默认保留人工确认门，避免高风险自动化直接发文。
                </p>
              </div>
              <div className="space-y-3">
                {workspace.workflow.stages.map((stage) => (
                  <div
                    key={stage.id}
                    className="rounded-[1.25rem] border border-[#d7e4e2] bg-white/80 p-4"
                  >
                    <div className="flex items-start justify-between gap-3">
                      <div>
                        <div className="flex items-center gap-2">
                          <h3 className="font-medium text-[#173b4a]">{stage.name}</h3>
                          <span className={`pill ${statusClass(stage.status)}`}>
                            {statusLabel(stage.status)}
                          </span>
                        </div>
                        <p className="mt-1 text-xs text-[#80919b]">
                          {automationLabel(stage.automation)}
                        </p>
                      </div>
                      <span className="text-xs text-[#80919b]">
                        {formatDate(stage.updatedAt)}
                      </span>
                    </div>
                    <p className="mt-3 text-sm leading-6 text-[#4f6672]">{stage.output}</p>
                  </div>
                ))}
              </div>
            </article>
          </div>
        </div>

        <div className="panel space-y-5">
          <div className="section-head">
            <div>
              <p className="eyebrow">Skill</p>
              <h2>写作 Skill 工坊</h2>
            </div>
          </div>

          <div className="space-y-3">
            {workspace.skills.map((skill) => (
              <article key={skill.id} className="subpanel space-y-4">
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <h3 className="font-medium text-[#173b4a]">{skill.name}</h3>
                    <p className="mt-1 text-sm leading-6 text-[#5f7380]">{skill.purpose}</p>
                  </div>
                  <span
                    className={`pill ${
                      skill.enabled
                        ? "bg-emerald-100 text-emerald-800"
                        : "bg-zinc-200 text-zinc-700"
                    }`}
                  >
                    {provenanceLabel(skill.provenance)}
                  </span>
                </div>

                <div className="rounded-2xl bg-[#f4f7f0] px-3 py-3 text-sm leading-6 text-[#45606c]">
                  {skill.prompt}
                </div>

                <div className="flex flex-wrap gap-2">
                  {skill.stageFocus.map((focus) => (
                    <span key={`${skill.id}-${focus}`} className="mini-pill">
                      {focus}
                    </span>
                  ))}
                </div>

                {skill.playbook.length > 0 ? (
                  <div className="space-y-2">
                    <p className="label">执行规则</p>
                    <ul className="space-y-2 text-sm leading-6 text-[#546975]">
                      {skill.playbook.map((item) => (
                        <li key={`${skill.id}-playbook-${item}`}>• {item}</li>
                      ))}
                    </ul>
                  </div>
                ) : null}

                {skill.deliverables.length > 0 ? (
                  <div className="space-y-2">
                    <p className="label">预期产出</p>
                    <ul className="space-y-2 text-sm leading-6 text-[#546975]">
                      {skill.deliverables.map((item) => (
                        <li key={`${skill.id}-deliverable-${item}`}>• {item}</li>
                      ))}
                    </ul>
                  </div>
                ) : null}
              </article>
            ))}
          </div>

          <article className="subpanel space-y-4">
            <div>
              <p className="label">新增自定义 Skill</p>
              <p className="text-sm leading-6 text-[#6c7e88]">
                填写名称、用途说明和提示词即可。提示词示例会在开始输入后自动消失，执行规则保留为固定参考，不再单独录入。
              </p>
            </div>

            <input
              className="field"
              placeholder="Skill 名称"
              value={skillForm.name}
              onChange={(event) =>
                setSkillForm((current) => ({ ...current, name: event.target.value }))
              }
            />

            <input
              className="field"
              placeholder="用途说明"
              value={skillForm.purpose}
              onChange={(event) =>
                setSkillForm((current) => ({ ...current, purpose: event.target.value }))
              }
            />

            <div className="space-y-2">
              <p className="label">提示词</p>
              <textarea
                className="field min-h-40 resize-y whitespace-pre-wrap"
                placeholder={skillPromptPlaceholder}
                value={skillForm.prompt}
                onChange={(event) =>
                  setSkillForm((current) => ({ ...current, prompt: event.target.value }))
                }
              />
            </div>

            <div className="rounded-[1.25rem] border border-dashed border-[#cfded9] bg-[#f7faf8] px-4 py-4">
              <p className="label">执行规则示例</p>
              <pre className="whitespace-pre-wrap font-sans text-sm leading-6 text-[#5a707c]">
                {skillRulesPlaceholder}
              </pre>
            </div>

            <button
              type="button"
              onClick={() => {
                void handleCreateSkill();
              }}
              disabled={busyKey === "skill"}
              className="primary-button"
            >
              {busyKey === "skill" ? "创建中..." : "保存 Skill"}
            </button>
          </article>
        </div>
      </section>

      <section className="panel space-y-5">
        <div className="section-head">
          <div>
            <p className="eyebrow">Library</p>
            <h2>文库与版本管理</h2>
          </div>
          <input
            className="field max-w-sm"
            placeholder="搜索文章标题 / 标签"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
        </div>

        <div className="grid gap-5 xl:grid-cols-[0.92fr_1.08fr]">
          <div className="space-y-3">
            {filteredArticles.map((article) => (
              <button
                key={article.id}
                type="button"
                onClick={() => {
                  setSelectedArticleId(article.id);
                  setSelectedTopicId(article.topicId);
                }}
                className={`article-card ${
                  selectedArticle.id === article.id ? "article-card-active" : ""
                }`}
              >
                <div className="flex items-start justify-between gap-3">
                  <div className="text-left">
                    <h3 className="font-medium text-[#173847]">{article.title}</h3>
                    <p className="mt-2 text-xs text-[#7f919a]">
                      更新于 {formatDate(article.updatedAt)}
                    </p>
                  </div>
                  <span className={`pill ${statusClass(article.status)}`}>
                    {statusLabel(article.status)}
                  </span>
                </div>
                <div className="mt-4 flex flex-wrap gap-2">
                  {article.tags.map((tag) => (
                    <span key={`${article.id}-${tag}`} className="mini-pill">
                      {tag}
                    </span>
                  ))}
                </div>
                <div className="mt-4 grid grid-cols-4 gap-2 text-left text-xs text-[#516874]">
                  <div>
                    <strong className="block text-base text-[#173847]">
                      {article.metrics.reads}
                    </strong>
                    阅读
                  </div>
                  <div>
                    <strong className="block text-base text-[#173847]">
                      {article.metrics.likes}
                    </strong>
                    点赞
                  </div>
                  <div>
                    <strong className="block text-base text-[#173847]">
                      {article.metrics.shares}
                    </strong>
                    转发
                  </div>
                  <div>
                    <strong className="block text-base text-[#173847]">
                      {article.versions.length}
                    </strong>
                    版本
                  </div>
                </div>
              </button>
            ))}
          </div>

          <div className="space-y-4">
            <div className="subpanel space-y-4">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <p className="eyebrow">Reader</p>
                  <h3 className="text-2xl font-semibold tracking-tight text-[#113241]">
                    {selectedArticle.title}
                  </h3>
                  <p className="mt-2 text-sm leading-6 text-[#607481]">
                    审阅人 {selectedArticle.reviewer} · 渠道{" "}
                    {selectedArticle.channelTargets.join(" / ")}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    void handleSnapshot(selectedArticle.id);
                  }}
                  disabled={busyKey === `snapshot-${selectedArticle.id}`}
                  className="soft-button"
                >
                  {busyKey === `snapshot-${selectedArticle.id}` ? "生成中..." : "创建版本快照"}
                </button>
              </div>

              <div className="grid gap-3 sm:grid-cols-5">
                <div className="metric-box">
                  <strong>{selectedArticle.metrics.reads}</strong>
                  <span>阅读</span>
                </div>
                <div className="metric-box">
                  <strong>{selectedArticle.metrics.likes}</strong>
                  <span>点赞</span>
                </div>
                <div className="metric-box">
                  <strong>{selectedArticle.metrics.shares}</strong>
                  <span>转发</span>
                </div>
                <div className="metric-box">
                  <strong>{selectedArticle.metrics.favorites}</strong>
                  <span>收藏</span>
                </div>
                <div className="metric-box">
                  <strong>{selectedArticle.metrics.comments}</strong>
                  <span>评论</span>
                </div>
              </div>

              <div className="rounded-[1.5rem] border border-[#d9e5e2] bg-[#f8fbfa] p-4">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <p className="label">热点背景</p>
                    <h4 className="text-lg font-semibold text-[#173847]">{selectedTopic.title}</h4>
                    <p className="mt-2 text-sm leading-6 text-[#647983]">
                      {selectedTopic.source} · 热度 {selectedTopic.heat}
                    </p>
                  </div>
                  <span className="mini-pill">
                    {selectedTopicArticle
                      ? statusLabel(selectedTopicArticle.status)
                      : "待生成文章"}
                  </span>
                </div>
                <p className="mt-3 text-sm leading-6 text-[#425c69]">{selectedTopic.angle}</p>
                <p className="mt-3 text-sm leading-6 text-[#425c69]">
                  {selectedTopic.newsSummary ?? selectedTopic.summary}
                </p>
              </div>

              <div className="rounded-[1.5rem] bg-[#f6f4ef] p-4">
                <div className="flex items-center justify-between gap-3">
                  <div>
                    <p className="text-sm font-semibold text-[#173847]">{currentVersion.label}</p>
                    <p className="text-xs text-[#798b96]">
                      {currentVersion.stage} · {formatDate(currentVersion.createdAt)} ·{" "}
                      {currentVersion.wordCount} 字
                    </p>
                  </div>
                  <span className="mini-pill">{currentVersion.modelId}</span>
                </div>
                <pre className="mt-4 max-h-[25rem] overflow-auto whitespace-pre-wrap font-sans text-sm leading-7 text-[#314e5c]">
                  {currentVersion.content}
                </pre>
              </div>
            </div>

            <div className="subpanel space-y-4">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <p className="eyebrow">Publish</p>
                  <h4 className="text-lg font-semibold text-[#173847]">安全发布包</h4>
                  <p className="mt-1 text-sm leading-6 text-[#647983]">
                    系统只导出内容、生成本地文件并打开后台入口。最终点击发布始终保留给人工执行。
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    void handleGeneratePublishPack(selectedArticle.id);
                  }}
                  disabled={busyKey === `publish-pack-${selectedArticle.id}`}
                  className="primary-button"
                >
                  {busyKey === `publish-pack-${selectedArticle.id}` ? "生成中..." : "生成发布包"}
                </button>
              </div>

              {selectedArticle.publishPack ? (
                <div className="space-y-3">
                  <p className="rounded-2xl bg-[#fff4e2] px-3 py-2 text-sm leading-6 text-[#6b5430]">
                    {selectedArticle.publishPack.note}
                  </p>
                  <p className="rounded-2xl bg-[#eef5fb] px-3 py-2 text-sm leading-6 text-[#4e6472]">
                    当前文章状态：{statusLabel(selectedArticle.status)}。全部目标渠道都确认完成后，文章状态才会变成“已发布”。
                  </p>
                  {selectedArticle.publishPack.channels.map((pack) => (
                    <article
                      key={pack.connectorId}
                      className="rounded-[1.25rem] border border-[#dde8e6] bg-white p-4"
                    >
                      <div className="flex flex-wrap items-start justify-between gap-3">
                        <div>
                          <h5 className="font-medium text-[#173847]">{pack.channelName}</h5>
                          <p className="mt-1 text-xs text-[#7a8c96]">
                            导出文件：{pack.exportPath}
                          </p>
                          <p className="mt-1 text-xs text-[#7a8c96]">
                            发布时间：{formatDate(pack.publishedAt)}
                          </p>
                        </div>
                        <div className="flex flex-wrap items-center gap-2">
                          <span className={`pill ${statusClass(pack.publicationStatus)}`}>
                            {statusLabel(pack.publicationStatus)}
                          </span>
                          <button
                            type="button"
                            onClick={() => handleOpenBackend(pack)}
                            className="soft-button"
                          >
                            打开后台
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              void handleMarkPublished(
                                selectedArticle.id,
                                pack.connectorId,
                                pack.channelName,
                              );
                            }}
                            disabled={
                              pack.publicationStatus === "published" ||
                              busyKey ===
                                `publish-confirm-${selectedArticle.id}-${pack.connectorId}`
                            }
                            className="soft-button"
                          >
                            {busyKey ===
                            `publish-confirm-${selectedArticle.id}-${pack.connectorId}`
                              ? "保存中..."
                              : pack.publicationStatus === "published"
                                ? "该渠道已确认"
                                : "标记为已人工发布"}
                          </button>
                        </div>
                      </div>

                      <div className="mt-4 space-y-3 text-sm text-[#425c69]">
                        <div>
                          <p className="label">标题</p>
                          <div className="mt-1 flex flex-wrap items-start justify-between gap-3 rounded-2xl bg-[#f6f4ef] px-3 py-2">
                            <p className="flex-1">{pack.headline}</p>
                            <button
                              type="button"
                              onClick={() => {
                                void handleCopyText(
                                  `copy-title-${pack.connectorId}`,
                                  pack.headline,
                                  `${pack.channelName} 标题已复制。`,
                                );
                              }}
                              className="mini-pill"
                            >
                              复制标题
                            </button>
                          </div>
                        </div>

                        <div>
                          <p className="label">摘要</p>
                          <div className="mt-1 flex flex-wrap items-start justify-between gap-3 rounded-2xl bg-[#f6f4ef] px-3 py-2">
                            <p className="flex-1">{pack.summary}</p>
                            <button
                              type="button"
                              onClick={() => {
                                void handleCopyText(
                                  `copy-summary-${pack.connectorId}`,
                                  pack.summary,
                                  `${pack.channelName} 摘要已复制。`,
                                );
                              }}
                              className="mini-pill"
                            >
                              复制摘要
                            </button>
                          </div>
                        </div>

                        <div>
                          <p className="label">标签</p>
                          <div className="mt-2 flex flex-wrap gap-2">
                            {pack.tags.map((tag) => (
                              <span key={`${pack.connectorId}-${tag}`} className="mini-pill">
                                {tag}
                              </span>
                            ))}
                          </div>
                        </div>

                        <div>
                          <p className="label">人工复核提示</p>
                          <p className="mt-1 rounded-2xl bg-[#fff4e2] px-3 py-2">
                            {pack.reviewNote}
                          </p>
                        </div>

                        <div>
                          <p className="label">人工检查清单</p>
                          <ul className="mt-2 space-y-2 text-sm leading-6 text-[#546975]">
                            {pack.checklist.map((item) => (
                              <li key={`${pack.connectorId}-${item}`}>• {item}</li>
                            ))}
                          </ul>
                        </div>

                        <div>
                          <div className="flex flex-wrap items-center justify-between gap-3">
                            <p className="label">可粘贴正文</p>
                            <button
                              type="button"
                              onClick={() => {
                                void handleCopyText(
                                  `copy-body-${pack.connectorId}`,
                                  pack.pasteContent,
                                  `${pack.channelName} 正文已复制。`,
                                );
                              }}
                              className="mini-pill"
                            >
                              复制正文
                            </button>
                          </div>
                          <pre className="mt-2 max-h-64 overflow-auto whitespace-pre-wrap rounded-2xl bg-[#f6f4ef] px-3 py-3 font-sans text-sm leading-6 text-[#314e5c]">
                            {pack.pasteContent}
                          </pre>
                        </div>
                      </div>
                    </article>
                  ))}
                </div>
              ) : (
                <p className="rounded-2xl bg-white px-3 py-3 text-sm leading-6 text-[#647983]">
                  先生成发布包，再打开对应渠道后台手动粘贴和发布。
                </p>
              )}
            </div>

            <div className="subpanel space-y-3">
              <p className="label">版本列表</p>
              {selectedArticle.versions.map((version) => (
                <div
                  key={version.id}
                  className={`rounded-[1.25rem] border px-4 py-3 ${
                    version.id === selectedArticle.currentVersionId
                      ? "border-[#173b4a] bg-[#f3faf8]"
                      : "border-[#dde8e6] bg-white"
                  }`}
                >
                  <div className="flex items-start justify-between gap-3">
                    <div>
                      <p className="font-medium text-[#173847]">{version.label}</p>
                      <p className="mt-1 text-sm text-[#647983]">{version.summary}</p>
                    </div>
                    <span className="text-xs text-[#7d9099]">
                      {formatDate(version.createdAt)}
                    </span>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      </section>

      <section className="grid gap-6 lg:grid-cols-[1fr_1fr]">
        <div className="panel space-y-5">
          <div className="section-head">
            <div>
              <p className="eyebrow">Connector</p>
              <h2>渠道登录与会话管理</h2>
            </div>
          </div>
          <p className="rounded-[1.25rem] bg-[#fff4e2] px-4 py-3 text-sm leading-6 text-[#6b5430]">
            {workspace.workflow.complianceNote}
          </p>
          <div className="space-y-3">
            {workspace.connectors.map((connector) => (
              <article key={connector.id} className="subpanel space-y-4">
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <h3 className="font-medium text-[#163847]">{connector.name}</h3>
                    <p className="mt-1 text-sm text-[#657983]">
                      账号别名 {connector.accountAlias} · 模式 {connector.loginMode}
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="mini-pill">{riskLabel(connector.riskLevel)}</span>
                    <span className={`pill ${statusClass(connector.status)}`}>
                      {statusLabel(connector.status)}
                    </span>
                  </div>
                </div>
                <p className="text-sm text-[#546975]">
                  凭据配置引用：{connector.credentialProfilePath}
                </p>
                <p className="text-sm text-[#546975]">
                  发布间隔建议 ≥ {connector.minPublishIntervalMinutes} 分钟，每日建议 ≤{" "}
                  {connector.recommendedDailyLimit} 次。
                </p>
                <div className="flex flex-wrap gap-2">
                  {connector.publishCapabilities.map((item) => (
                    <span key={`${connector.id}-${item}`} className="mini-pill">
                      {item}
                    </span>
                  ))}
                </div>
                <ul className="space-y-2 text-sm leading-6 text-[#546975]">
                  {connector.safety.map((rule) => (
                    <li key={`${connector.id}-${rule}`}>• {rule}</li>
                  ))}
                </ul>
                <div className="flex flex-wrap gap-3">
                  <button
                    type="button"
                    onClick={() => {
                      void handlePrepareConnector(connector.id);
                    }}
                    disabled={busyKey === connector.id}
                    className="soft-button"
                  >
                    {busyKey === connector.id ? "预检中..." : "执行登录预检"}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      void handleStartLogin(connector.id);
                    }}
                    disabled={busyKey === `login-start-${connector.id}`}
                    className="soft-button"
                  >
                    {busyKey === `login-start-${connector.id}` ? "启动中..." : "启动登录助手"}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      void handleSaveLogin(connector.id);
                    }}
                    disabled={busyKey === `login-save-${connector.id}`}
                    className="soft-button"
                  >
                    {busyKey === `login-save-${connector.id}` ? "保存中..." : "保存会话"}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      void handleCheckLogin(connector.id);
                    }}
                    disabled={busyKey === `login-status-${connector.id}`}
                    className="soft-button"
                  >
                    {busyKey === `login-status-${connector.id}` ? "检查中..." : "检查会话"}
                  </button>
                </div>
              </article>
            ))}
          </div>
        </div>

        <div className="panel space-y-5">
          <div className="section-head">
            <div>
              <p className="eyebrow">Log</p>
              <h2>日志与安全规则</h2>
            </div>
          </div>

          <div className="subpanel space-y-3">
            <p className="label">操作日志</p>
            {workspace.logs.map((log) => (
              <div
                key={log.id}
                className="rounded-[1.1rem] border border-[#dde8e6] bg-white px-4 py-3"
              >
                <div className="flex items-center justify-between gap-3">
                  <div className="flex items-center gap-2">
                    <span className={`pill ${statusClass(log.level)}`}>
                      {statusLabel(log.level)}
                    </span>
                    <span className="text-sm font-medium text-[#173847]">{log.module}</span>
                  </div>
                  <span className="text-xs text-[#83939b]">{formatDate(log.timestamp)}</span>
                </div>
                <p className="mt-3 text-sm leading-6 text-[#546974]">{log.message}</p>
              </div>
            ))}
          </div>

          <div className="subpanel space-y-3">
            <p className="label">Guardrails</p>
            <ul className="space-y-2 text-sm leading-6 text-[#546975]">
              {workspace.guardrails.map((rule) => (
                <li key={rule}>• {rule}</li>
              ))}
            </ul>
          </div>
        </div>
      </section>
    </main>
  );
}
