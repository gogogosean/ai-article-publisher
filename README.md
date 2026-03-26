## PulseDesk AI Publisher

基于 Next.js 的 AI 文章发布管理系统 MVP。

### 已实现

- 大模型切换
- 自定义写作 Skill
- 热点搜集 -> 选题整理 -> 初稿 -> 审阅 -> 去 AI 痕迹 -> 定稿 -> 发布 的完整工作流
- 文库管理与版本快照
- 渠道登录预检与发布合规提示
- 阅读、点赞、转发等数据看板
- 操作日志与安全 guardrails

### 启动

```bash
npm run dev
```

打开 `http://localhost:3000`

### 配置说明

- 示例渠道账号配置: `config/connector-profiles.example.json`
- 模型 API Key 示例: `.env.example`
- 当前版本默认使用本地 JSON 数据存储，方便演示和二次开发

### 安全策略

- 渠道登录和发布默认采用“最大化自动化 + 人工确认门”
- 不实现验证码、风控和 2FA 的绕过
- 高风险渠道会自动降级为只做登录预检或导出发布包

### 后续可扩展

- 接入真实大模型 Provider SDK
- 用数据库替换本地 JSON
- 接入 Playwright 做白名单环境下的渠道自动化
- 对接真实文章采集、发布与数据回流 API
