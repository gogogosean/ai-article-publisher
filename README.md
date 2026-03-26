## PulseDesk AI Publisher

基于 Next.js 16 的 AI 文章发布管理系统 MVP，面向中文内容团队，覆盖热点发现、选题整理、初稿生成、审阅、去 AI 痕迹、定稿、登录辅助、文库管理、版本管理和基础数据看板。

### 已实现

- 大模型切换，内置 MiniMax M2.7 / GPT / Claude / Gemini 档案
- 自定义写作 Skill，可参与选题、审阅、润色、定稿
- 热点新闻抓取，按预定义 RSS 源自动刷新热点池
- 一键执行工作流：热点搜集 -> 选题整理 -> 初稿 -> 审阅 -> 去 AI 痕迹 -> 定稿 -> 发布前检查
- 文库管理、版本快照、日志、阅读/点赞/转发/收藏/评论数据展示
- Playwright 登录助手，支持本地凭据预填、人工完成验证码或 2FA、会话保存与复用
- MiniMax OpenAI 兼容接口接入，可直接跑真实生成

### 本地启动

```bash
npm install
npm run dev
```

打开 `http://localhost:3000`

### 环境变量

参考 `.env.example`，常用项如下：

```bash
MINIMAX_API_KEY=你的密钥
MINIMAX_BASE_URL=https://api.minimaxi.com/v1
MINIMAX_API_STYLE=openai
CONNECTOR_PROFILE_PATH=./config/connector-profiles.local.json
```

### 社媒账号配置

真实登录信息不要写进仓库。请在本地编辑：

`config/connector-profiles.local.json`

支持两种方式：

- 直接写 `password`
- 只写 `passwordEnv`，再在 `.env.local` 中配置对应环境变量

系统会优先读取本地私有配置；如果找不到，再回退到示例文件。

### 登录与发布策略

- 默认采用“最大化自动化 + 人工确认闸门”
- 不绕过验证码、2FA、异地登录校验或平台风控
- 高风险平台优先使用人工辅助登录和会话复用
- 登录助手只负责打开登录页、尽量预填账号信息、保存会话
- 最终发布动作应保留人工确认，降低封号风险

### 目录说明

- `src/components/studio-shell.tsx`：主控制台界面
- `src/lib/store.ts`：工作区状态与工作流核心逻辑
- `src/lib/minimax.ts`：MiniMax 接口封装
- `src/lib/news.ts`：热点源抓取
- `src/lib/login-assistant.ts`：Playwright 登录助手
- `config/news-sources.json`：热点 RSS 源
- `config/connector-profiles.local.json`：本地私有账号配置

### 当前边界

- 真实自动发布到小红书、知乎等平台，仍需按平台规则做定制化适配和人工确认
- 当前数据回流面板是本地演示数据增量，不是官方平台 API 实时回流
- 如果要进一步变成生产版，建议补上数据库、任务队列、权限系统、平台 API/白名单策略和审计
