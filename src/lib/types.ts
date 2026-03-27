export type LogLevel = "info" | "success" | "warning";

export type ArticleStatus =
  | "monitoring"
  | "drafting"
  | "reviewing"
  | "ready"
  | "scheduled"
  | "partial-published"
  | "published";

export type StageStatus = "pending" | "running" | "completed" | "manual";

export type TopicDomainId =
  | "tech"
  | "current-affairs"
  | "society"
  | "emotion"
  | "family"
  | "education"
  | "parenting";

export interface ModelProfile {
  id: string;
  name: string;
  vendor: string;
  family: string;
  mode: "fast" | "balanced" | "deep";
  temperature: number;
  maxTokens: number;
  status: "online" | "beta";
  strengths: string[];
  note: string;
}

export interface SkillProfile {
  id: string;
  name: string;
  purpose: string;
  stageFocus: string[];
  prompt: string;
  playbook: string[];
  deliverables: string[];
  enabled: boolean;
  provenance: "preset" | "custom";
  updatedAt: string;
}

export interface WorkflowWordCountRange {
  min: number;
  max: number;
}

export interface TopicSignal {
  id: string;
  title: string;
  source: string;
  domainId: TopicDomainId;
  heat: number;
  angle: string;
  keywords: string[];
  summary: string;
  newsSummary?: string;
}

export interface WorkflowStage {
  id: string;
  name: string;
  automation: "auto" | "human-gate";
  status: StageStatus;
  promptSeed: string;
  output: string;
  updatedAt: string | null;
}

export interface WorkflowState {
  selectedModelId: string;
  selectedDomainId: TopicDomainId;
  selectedTopicId: string;
  selectedArticleId: string;
  lastRunAt: string | null;
  wordCount: WorkflowWordCountRange;
  stages: WorkflowStage[];
  complianceNote: string;
}

export interface ArticleMetric {
  reads: number;
  likes: number;
  shares: number;
  favorites: number;
  comments: number;
}

export interface ChannelAnalyticsMetric extends ArticleMetric {
  source: "official-api" | "manual-import";
  syncedAt: string;
  note?: string;
}

export interface ArticleVersion {
  id: string;
  label: string;
  stage: string;
  createdAt: string;
  modelId: string;
  author: "AI" | "Editor";
  summary: string;
  wordCount: number;
  content: string;
}

export interface PublishChannelPack {
  connectorId: string;
  channelName: string;
  backendUrl: string;
  headline: string;
  summary: string;
  opening: string;
  coverLine: string;
  tags: string[];
  reviewNote: string;
  pasteContent: string;
  checklist: string[];
  exportPath: string;
  publicationStatus: "pending" | "published";
  publishedAt: string | null;
  publishedUrl?: string | null;
  analytics?: ChannelAnalyticsMetric | null;
  updatedAt: string;
}

export interface PublishPack {
  createdAt: string;
  mode: "manual-confirm";
  note: string;
  channels: PublishChannelPack[];
}

export interface ArticleRecord {
  id: string;
  title: string;
  topicId: string;
  status: ArticleStatus;
  tags: string[];
  reviewer: string;
  channelTargets: string[];
  updatedAt: string;
  currentVersionId: string;
  metrics: ArticleMetric;
  versions: ArticleVersion[];
  publishPack: PublishPack | null;
}

export interface ConnectorProfile {
  id: string;
  name: string;
  category: "social" | "knowledge";
  status: "ready" | "manual-step" | "cooldown";
  loginMode: "cookie-reuse" | "password-fill" | "manual-assist";
  credentialProfilePath: string;
  accountAlias: string;
  lastCheckAt: string | null;
  riskLevel: "low" | "medium" | "high";
  publishCapabilities: string[];
  safety: string[];
  publishUrl: string;
  minPublishIntervalMinutes: number;
  recommendedDailyLimit: number;
}

export interface LogEntry {
  id: string;
  timestamp: string;
  level: LogLevel;
  module: string;
  message: string;
}

export interface OverviewStats {
  draftCount: number;
  publishedCount: number;
  totalReads: number;
  totalShares: number;
  automationCoverage: number;
}

export interface WorkspaceState {
  overview: OverviewStats;
  models: ModelProfile[];
  skills: SkillProfile[];
  hotTopics: TopicSignal[];
  workflow: WorkflowState;
  library: ArticleRecord[];
  connectors: ConnectorProfile[];
  logs: LogEntry[];
  guardrails: string[];
}
