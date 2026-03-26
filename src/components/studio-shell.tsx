"use client";

import { startTransition, useDeferredValue, useState } from "react";

import { WorkspaceState } from "@/lib/types";

interface StudioShellProps {
  initialWorkspace: WorkspaceState;
}

interface WorkspaceResponse {
  workspace: WorkspaceState;
}

interface ActionResult {
  message: string;
}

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
    published: "bg-sky-100 text-sky-900",
    drafting: "bg-orange-100 text-orange-900",
    reviewing: "bg-amber-100 text-amber-900",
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

export function StudioShell({ initialWorkspace }: StudioShellProps) {
  const [workspace, setWorkspace] = useState(initialWorkspace);
  const [query, setQuery] = useState("");
  const [selectedArticleId, setSelectedArticleId] = useState(
    initialWorkspace.workflow.selectedArticleId,
  );
  const [selectedTopicId, setSelectedTopicId] = useState(
    initialWorkspace.workflow.selectedTopicId,
  );
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [notice, setNotice] = useState("系统已就绪，可以刷新真实热点、启动登录助手，或直接运行整条写作流程。");
  const [skillForm, setSkillForm] = useState({
    name: "",
    purpose: "",
    prompt: "",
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
    workspace.library[0];

  const currentVersion =
    selectedArticle.versions.find(
      (version) => version.id === selectedArticle.currentVersionId,
    ) ?? selectedArticle.versions[0];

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
        setSelectedTopicId(payload.workspace.workflow.selectedTopicId);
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

  async function handleRefreshTopics() {
    await applyWorkspaceAction(
      "topics",
      postJson<WorkspaceResponse>("/api/topics/refresh"),
      "热点已从预定义新闻源刷新。",
    );
  }

  async function handleRunWorkflow() {
    await applyWorkspaceAction(
      "workflow",
      postJson<WorkspaceResponse>("/api/workflow/run", { topicId: selectedTopicId }),
      "工作流已完成一轮运行，最新终稿和版本记录已更新。",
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
      "阅读、点赞、转发数据已经刷新。",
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
            <button
              type="button"
              onClick={() => {
                void handleRefreshTopics();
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
              {busyKey === "analytics" ? "刷新中..." : "刷新数据回流"}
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
                      {model.name} · {model.vendor}
                    </option>
                  ))}
                </select>
              </div>

              <div className="space-y-3">
                <p className="label">热点候选</p>
                {workspace.hotTopics.map((topic) => (
                  <button
                    key={topic.id}
                    type="button"
                    onClick={() => setSelectedTopicId(topic.id)}
                    className={`topic-card ${
                      selectedTopicId === topic.id ? "topic-card-active" : ""
                    }`}
                  >
                    <div className="flex items-start justify-between gap-3">
                      <h3 className="font-medium text-[#143847]">{topic.title}</h3>
                      <span className="rounded-full bg-[#143847] px-2 py-1 text-xs text-white">
                        热度 {topic.heat}
                      </span>
                    </div>
                    <p className="mt-2 text-sm leading-6 text-[#556b77]">{topic.angle}</p>
                    <p className="mt-3 text-xs text-[#7a8d97]">{topic.summary}</p>
                  </button>
                ))}
              </div>
            </article>

            <article className="subpanel space-y-4">
              <div>
                <p className="label">流水线阶段</p>
                <p className="text-sm text-[#687b87]">
                  发布阶段默认保留人工确认门，避免高风险自动化。
                </p>
              </div>
              <div className="space-y-3">
                {workspace.workflow.stages.map((stage) => (
                  <div
                    key={stage.id}
                    className="rounded-[1.25rem] border border-[#d7e4e2] bg-white/80 p-4"
                  >
                    <div className="flex items-center justify-between gap-3">
                      <div>
                        <div className="flex items-center gap-2">
                          <h3 className="font-medium text-[#173b4a]">{stage.name}</h3>
                          <span className={`pill ${statusClass(stage.status)}`}>
                            {stage.status}
                          </span>
                        </div>
                        <p className="mt-1 text-xs text-[#80919b]">
                          {stage.automation === "auto" ? "自动处理" : "人工确认"}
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
              <article key={skill.id} className="subpanel space-y-3">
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
                    {skill.provenance}
                  </span>
                </div>
                <p className="rounded-2xl bg-[#f4f7f0] px-3 py-2 text-sm leading-6 text-[#45606c]">
                  {skill.prompt}
                </p>
                <div className="flex flex-wrap gap-2">
                  {skill.stageFocus.map((focus) => (
                    <span key={focus} className="mini-pill">
                      {focus}
                    </span>
                  ))}
                </div>
              </article>
            ))}
          </div>

          <article className="subpanel space-y-3">
            <div>
              <p className="label">新增自定义 Skill</p>
              <p className="text-sm text-[#6c7e88]">
                用自己的提示词补充审阅、改写、标题或渠道适配能力。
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
            <textarea
              className="field min-h-32 resize-y"
              placeholder="提示词 / 执行规则"
              value={skillForm.prompt}
              onChange={(event) =>
                setSkillForm((current) => ({ ...current, prompt: event.target.value }))
              }
            />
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
                onClick={() => setSelectedArticleId(article.id)}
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
                  <span className={`pill ${statusClass(article.status)}`}>{article.status}</span>
                </div>
                <div className="mt-4 flex flex-wrap gap-2">
                  {article.tags.map((tag) => (
                    <span key={tag} className="mini-pill">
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

          <div className="subpanel space-y-4">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <p className="eyebrow">Reader</p>
                <h3 className="text-2xl font-semibold tracking-tight text-[#113241]">
                  {selectedArticle.title}
                </h3>
                <p className="mt-2 text-sm leading-6 text-[#607481]">
                  审阅人: {selectedArticle.reviewer} · 渠道:{" "}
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

            <div className="space-y-3">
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
                  <span className={`pill ${statusClass(connector.status)}`}>
                    {connector.status}
                  </span>
                </div>
                <p className="text-sm text-[#546975]">
                  凭据配置引用: {connector.credentialProfilePath}
                </p>
                <div className="flex flex-wrap gap-2">
                  {connector.publishCapabilities.map((item) => (
                    <span key={item} className="mini-pill">
                      {item}
                    </span>
                  ))}
                </div>
                <ul className="space-y-2 text-sm leading-6 text-[#546975]">
                  {connector.safety.map((rule) => (
                    <li key={rule}>• {rule}</li>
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
                    <span className={`pill ${statusClass(log.level)}`}>{log.level}</span>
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
