# 360note 记忆文档

> 用途：保存重要决策、debug 结论、功能变更、测试结果与待办。  
> 规则：当天发生的事当天记录；不写密码/密钥/令牌；事实优先，包含日期、文件、命令与结果。  
> 关联：`CHANGELOG.md`（对外版本）、`docs/decisions/`（架构决策）、`docs/QUALITY.md`（验收）。

---

## 2026-12-22 · 360biji.com 改走 Cloudflare Tunnel（已上线）

- 国内节点主动出站：`cloudflared`（`/usr/local/bin/cloudflared` 2026.12.2）+ `360biji-cf-tunnel.service`。
- Tunnel `360biji`，ID `23d29f91-dc82-47b7-94ea-2f4ec1696cf9`，ingress → `http://127.0.0.1:8081`。
- DNS：`360biji.com` / `www.360biji.com` CNAME → `23d29f91-dc82-47b7-94ea-2f4ec1696cf9.cfargotunnel.com`，代理开启。
- 国内 Nginx 新增 loopback 入口 `127.0.0.1:8081`，公共配置抽到 `/etc/nginx/snippets/360biji-app.conf`；备份接口仍代理到 `8788`。
- 验证：health/首页/资产/sw.js/offline/login/about/public config 200；备份接口 401（已代理）。
- 注意：创建 Tunnel 用的账户级 Token 权限较宽，应在控制台删除；运行只需要 `/etc/cloudflared/tunnel.env` 的 Tunnel Token。

## 2026-12-22 · 360biji.com 国内节点回滚（运营商 SNI 阻断）

- 国内节点部署完成，但公网切换后约 15 分钟开始稳定 525。
- 证据：外部 `SNI=360biji.com` 被 RST；`SNI=www.baidu.com`/随机域名/无 SNI 正常；源站私网 hairpin 正常；同一张 Let's Encrypt 证书。
- 结论：境内运营商对 `360biji.com` 的入站 TLS 做 SNI 阻断（无 ICP）。
- 处理：A 记录回滚到 `101.36.107.213`；国内节点保留但不对外；后续如要对外走 Cloudflare Tunnel。
- 网站文案与文档已同步修正，不再声称国内节点对外提供服务。

## 2026-12-22 · 360biji.com 国内节点上线（Phase 1）

- 国内节点 `106.54.39.248`，项目 `/www/wwwroot/360biji.com`，服务 `360biji.service`，隧道 `360biji-tunnel.service`。
- 当前主库唯一；国内节点通过 SSH 隧道连接 `5433 -> 当前 5432`，备份接口 `8788 -> 当前 8787`。
- 国内 Nginx 只允许 Cloudflare 网段和本机；Cloudflare DNS 已切到国内节点，SSL Full (strict)，Let's Encrypt 证书由 DNS-01 签发。
- 国内节点 `SCHEDULER_LEADER=false`；附件已全部迁移到共享 S3（生产库本机附件数 0）。
- 两个域名共享账户/笔记/附件；登录状态、Cookie、PWA 缓存按域名独立；分享链接按创建域名生成。
- 当前公网 `360biji.com` 已指向国内节点；`360note.com` 仍当前节点；两个 health 均 200。
- 详细文档：`docs/DOMESTIC-360BIJI.md`。

## 2026-12-20 · 稳定性、离线、批量整理与发布边界（0.5.0）

### 背景与发现

用户要求以稳定性和日常体验为先做一轮审查整改：先修复有证据的缺陷，再补高频整理/检索；保留现有安全与产品边界（不提供 E2EE、不引入实时协同/插件运行时）。

关键实测缺陷：
- **导入预览永久卡住**：`/api/import/upload` 在 `runJob` 前把任务设为 running，而 `claimJob` 只接收 queued，导致所有上传返回 202 但任务永远停在 progress 2。已改为保持 queued（`routes/import.ts`），`quality-flows` 覆盖导入预览+执行。
- **大型工作区备份内存无界**：`createBackupArchive` 原先 `readAttachment` 成 Buffer 再 `archive.append`；导出/整站备份演练/下载也整包入内存。已增加 `createDecryptStream`/`decryptReadable`/`openAttachmentDecryptStream`/`openBackupDecryptStream`，备份与工作区导出逐附件流式解密；`decryptFile` 支持 v1/v2 流式认证；整站备份下载/演练使用流式读取与 `SafeZip` 采样校验。集成备份/整站演练通过，新增流式分片/篡改单测。
- **PWA 离线失效**：`workbox-build` 依赖的 glob 11 与升级后的 minimatch 11 override 不兼容，workbox 的 glob 返回空，`sw.js` 只剩图标预缓存，`offline.html`/JS/CSS 未缓存。将 glob override 到 14.0.9 后预缓存 63 项；`npm run test:pwa` 防回归，Playwright 实测断网重载可读缓存笔记。
- **Node 26 单测失败**：Node 26 全局 `localStorage` 占位遮蔽 jsdom Storage；`apps/web/vitest.setup.ts` 注入 jsdom 实现，`testTimeout` 20s，Node 22/26 全通过。
- **测试误打生产**：`playwright.config.ts` 改为默认 localhost，拒绝 360note.com/360biji.com；E2E 可用 `E2E_DATABASE_URL` 在隔离库插入注册码创建一次性账号；集成脚本统一使用 `test-db.mjs`/`process.execPath`/相对路径，可在 CI PostgreSQL service 运行。

### 新增能力

- 保存视图（迁移 020 `saved_views`，`/api/views` CRUD；每空间 50 个；搜索词+筛选+排序）。搜索命中原因/匹配附件/结果耗时；`/api/search` 支持 filter/folder/tag/sort 与默认相关度排序（`relevance` 加入 NoteSort；无搜索时按更新时间）。
- 批量操作：移动、添加/移除标签、导出所选（`POST /api/notes/export-batch`，仅所选笔记+附件流式 ZIP）、恢复/删除；返回 `affected`/`failed` 并显示数量。
- 批量查找替换（迁移 021 `batch_replace_undos`）：预览→按预览版本应用→24h 可撤销（≤50 篇/12MB）；仅改所选，不传播标题链接；撤销遇后续编辑返回 409，不覆盖新内容；失败/冲突有明确提示。
- 评论与分享管理：设置→评论与分享两页签；`/api/comments/manage?status=open|resolved|all`（作者/笔记作者可解决）、`/api/shares/manage?status=active|expired|revoked|all`（计数、状态、快照/权限/密码、复制/撤销/清理）。
- 分享快照（迁移 022 `share_links.snapshot_*`）：交互分享默认固定当前版本，可手动刷新/转快照；快照只允许 view/comment，可编辑必须实时；SSR/Markdown/JSON/评论/附件统一用快照内容，公开编辑拒绝快照；MCP/CLI 增加可选 snapshot。
- 登录/注册的“本机未同步数据”确认从 `window.confirm` 改为 ConfirmDialog；设计 token 品牌色统一为 `#157a52`；新增 UI 文案均有中英翻译。

### 验证（最终）

- `npm run typecheck`、`npm test`：shared 18 / server 39 / web 18 / cli 5，Node 22 与 Node 26 均通过。
- `npm run build` + `npm run test:pwa` 通过（63 项预缓存含 offline.html/JS/CSS，无 index.html）。
- 独立 PostgreSQL 16 实例：`npm run test:integration` 8 个脚本全 PASS（含 `quality-flows.mjs` 13 个 PASS）；隔离 API 上 `npm run test:e2e` 6 条全 PASS；`npm audit --omit=dev --audit-level=high` 退出 0（剩余 6 个 moderate 来自 cheerio→css-what，不降级；dev-only s3rver 告警已记录）。
- CI：Node 22/26 矩阵 + `test:pwa`；`integration-e2e` job 使用 postgres:16 service 跑集成/E2E 并上传失败诊断产物。
- 生产已部署 0.5.0（`aa0a6c2`）：部署前 `pg_dump` 备份到临时文件（校验后已删除）；重启自动应用迁移 020–022；`https://360note.com/health` 与 `https://360biji.com/health` 返回 200/version 0.5.0；`/sw.js`、`/offline.html`、`/version.json` 200 且 SW 含 63 项预缓存/offline.html；源站直连 443 仍返回 403；无测试数据写入生产。

### 已披露限制 / 后续

- 离线仅覆盖应用外壳、已缓存笔记正文/草稿/outbox 与分享缩略图（ADR-014）；原始附件下载/上传、OCR、搜索索引、加密空间仍需联网。
- 搜索为 PostgreSQL FTS（simple）+ 字面 ILIKE，不做语义/向量检索；加密空间不建索引且不能保存视图。
- 快照只固定标题/正文/版本；引用的附件仍取决于附件是否被删除。可编辑分享必须实时；旧实时分享保留实时行为并标注。
- 保留 `cheerio → css-what` 6 个 moderate 生产依赖告警（修复需破坏性降级）；`s3rver` 仅用于手动对象存储脚本，dev 告警不进入生产镜像。
- 生产部署需按 OPERATIONS 在停机窗口执行（迁移 020–022 为加法迁移：新建表/加可空列，已备份）。

## 2026-12-12 · AI 接入体验收尾：复制即用 + 分享页可读（0.4.1）

### 背景

用户确认线上设置页是否更新，并追问：“创建令牌发给你就够了吗？其他 AI 怎么做？最好是复制粘贴就能完成一切。”实测线上 0.4.0：设置页已有 AI 工具卡片，但令牌弹窗只显示令牌；分享页仍是空壳 SPA，聊天型 AI 拿到链接读不到内容。

### 实现

- `apps/server/src/routes/shares.ts`：抽出 `loadPublicShare(token, request, { countView })`，REST GET 与分享页共用。
- `apps/server/src/index.ts`：新增 `GET /s/:token`；扩展 `sendAppShell` 支持 title/description/og/head/body/bootstrap 覆盖；分享页 SSR 全文 + 内嵌 payload；`?format=markdown|json`、`Accept: text/markdown`；ETag、`X-Note-Version`、`X-Share-Permission`、`Link`；密码分享未解锁不泄露标题/正文。
- `apps/server/src/lib/share-page.ts`：分享 Markdown、SSR 文章、head tags、bootstrap、og:image。
- `apps/web/src/pages/SharePage.tsx`：读取 `script[data-share-bootstrap]` 作为初始 state；有 payload 时跳过首次请求，避免闪烁；无 payload（密码分享/客户端导航）仍走 API。
- 设置 → API：
  - 令牌弹窗新增三段可复制内容：MCP 配置（含令牌）、发给 AI 的说明（含令牌）、CLI 登录命令。
  - AI 工具卡片新增“查看接入说明”弹窗：MCP JSON 模板、AI 说明模板、聊天型 AI 用分享链接、CLI/Skills。
- `llms.txt` 更新分享链接的 HTML/Markdown/JSON 格式。
- 版本 0.4.1；ADR 012 不变。

### 生产排障记录

部署 0.4.1 后生产分享页仍是空壳，而直连 `127.0.0.1:8787` 正常。根因是 Nginx 的 `location ^~ /s/ { try_files $uri /s/index.html; }` 直接返回构建产物，请求从未到 Node；已改为 `proxy_pass http://127.0.0.1:8787`，并同步更新 `deploy/nginx-360note-dual-domain.conf` 两个域名块。教训：新增 Node 路由时，必须检查 Nginx 是否有更具体的 `location` 抢在 `@node` 前面。

### 验证

- 新集成 `tests/integration/share-ai.mjs` 全 PASS：无 JS HTML 全文、Markdown 绝对 URL/ETag/304/Accept、JSON、编辑分享、密码分享不泄露且解锁可读、缺失 404。
- `npm run typecheck` / `npm test`：shared 17 / server 31 / web 18 / cli 5；`npm run build` 通过。
- 线上部署后需用真实分享链接再验证一次（浏览器无 JS 视图 + curl Markdown）。

## 2026-12-11 · AI 接入：MCP / CLI / Skills（0.4.0）

### 背景

用户要求研究 notedeep.com 的“工具与集成 → CLI / MCP / Skills”，判断它是否让笔记软件更易被 AI 使用，并对照 360笔记 找出值得学习的功能、列计划并执行。目标是“更易用、更安全、只做最有用最常用的功能”。

### 对 NoteDeep 的实测结论

- 主页是 SPA，SEO 内容服务端直出；导航三项分别指向：
  - CLI：`/workspace/.../page/73a34175-...`
  - MCP：`/workspace/.../page/106f2395-...`
  - Skills：`/workspace/.../page/62f35978-...`
- MCP：`POST /webapi/mcp`，浏览器 OAuth 授权；工具含 list_workspaces、get_page_tree、read_page（返回 Markdown + 属性 + version）、query_pages、list_views/read_view、search_pages、create/update/rename/move/delete page、视图、图片/附件直传（create→multipart→complete）、可见性切换；`update_page` 必须带版本号。
- CLI：`@notedeep/cli`，Node ≥ 22.22.3，`notedeep login` 打开浏览器；命令与 MCP 对应，支持 `--json`、`page read/update --base-version`、`upload`（一条命令完成三步）、`init/sync` 本地目录双向同步。
- Skills：下载 zip，`SKILL.md` + `agents/openai.yaml` + `references/{markdown,workspace,mcp}.md`，安装到 `.agents/skills/notedeep/`；教 Agent 自定义 block、`_folder.md`、`.notedeep/manifest.json`、保留无关内容。
- 其它差异：属性查询、保存的关系图/看板、实时协同、本地目录同步、自定义 Markdown blocks（mermaid/markmap/whiteboard/smart_table 等）。我们判断这些偏小众或投入过大，本轮不跟。

### 实现（0.4.0）

- `apps/server/src/routes/mcp.ts`：无状态 HTTP MCP（JSON-RPC 2.0），13 个笔记工具；Zod schema 用 `z.toJSONSchema()` 生成发现信息；按工具校验 `notes:read` / `notes:write`；GET 405、通知 202、支持批量。
- `apps/server/src/services/share-links.ts`：REST 与 MCP 共用分享创建（权限、密码哈希、审计、token 熵不变）。
- `apps/server/src/services/attachments.ts`：REST multipart 与 MCP base64 共用上传（vault 加密、缩略图、OCR、尺寸/大小校验）。
- `apps/server/src/auth.ts`：令牌可读 `GET /api/auth/me`、`GET /api/workspaces`；`/api/mcp` 跳过按 HTTP 方法的通用 scope 检查，由工具自行校验。
- `packages/cli/`：`@360note/cli`，零运行时依赖；login/logout/whoami/workspace/folder/note/search/upload/share/mcp；`--json`；`note read` 默认输出正文；`360note mcp` 是 stdio→HTTP 桥。
- `skills/360note/`：SKILL.md + references；强调先发现真实 ID、读后写、过期版本重读合并、令牌不写进笔记、vault 不可用。
- `GET /llms.txt`：REST/MCP/CLI/Skills/分享链接的机器可读说明。
- 设置 → API 新增“AI 工具（MCP / CLI / Skills）”卡片，显示 MCP 端点与复制按钮。
- ADR：`docs/decisions/012-mcp-cli-skills.md`。

### 验证

- `npm run typecheck` / `npm test`：shared 17、server 31、web 18、cli 5 全通过；`npm run build` 成功。
- 新集成 `tests/integration/mcp.mjs` 全 PASS：令牌读取身份/知识库、MCP 握手与工具发现、通知 202、whoami、创建/读取/列表/搜索/标签、版本安全更新（旧版本 isError）、分享链接公开可读、base64 附件上传下载、只读令牌拒写、回收站/恢复、CLI 登录/读取/搜索/更新/分享、MCP 与 CLI 状态一致。
- 回归集成：postgres-api、encrypted-space、jobs-recovery、session-lifecycle 全 PASS。

### 待办 / 已知边界

- CLI 尚未发布到 npm；当前安装方式是从仓库构建后 `npm install -g ./packages/cli`。
- MCP 单次上传上限 6 MB（HTTP body 10 MB 限制）；大文件走 CLI multipart。
- 未实现 OAuth；沿用可撤销、可限额的 API 令牌，符合“更安全”的目标。
- 未跟进的 NoteDeep 功能：属性查询、图谱/看板、实时协同、本地目录同步、自定义 blocks。

---

## 2026-12-09 · 编辑中被登出：会话到期与设备轮换（0.3.6）

### 背景

用户反馈：**正在编辑笔记时突然被退出登录**，问题很严重。生产排查：服务端当天无 503/池超时日志、无 `auth.logout` 审计、无会话被吊销记录；`artist@88.com` 的会话 `df87cc22…` 一直未吊销。

与 0.3.3 是**同一用户、同一现象、不同根因**：那次是主池超时被当成 401（已由 `authPool` + 503 + 前端确认修复，本次日志里没有任何池超时/`failed to resolve authentication`，说明该修复仍然生效）；这次是会话真的到期了——到期这件事在 0.3.3 的模型里本来就是“合法 401”，前端确认逻辑只是如实执行。

### 根因（生产数据取证，全库唯一命中）

1. **会话在编辑中途到期**：会话建于 `2026-11-09T12:06:29.424Z`，`expires_at = +30 天 = 2026-12-09T12:06:29.423Z`，`last_seen_at = 12:03:59Z`（到期前 2.5 分钟仍在用），用户 `12:06:45.566Z` 重新登录（晚 16 秒，`login_attempts` + `auth.login` 审计 + “新的登录活动”通知齐全）。全库查询 `expires_at - last_seen_at < 10 分钟` **只有这一条**，与反馈完全吻合。
   - 链路：会话过期 → 所有请求 401 → `App.tsx` 用 `/api/auth/me` 确认 → 清 `nh-auth-cache` + `appStore.reset()` → `Protected` 跳 `/login` → 编辑器卸载。
   - 服务端不记任何日志 → 无法排查。
2. **Cookie 与数据库各走各的**：Cookie `maxAge` 从登录起算，即使续了数据库，Cookie 会先到期（同一 bug 的另一扇门）。
3. **设备轮换误伤（潜在第二条路径）**：`createSession` 先把无 `device_id` 的旧会话按 UA+IP 归入新设备，再吊销该设备全部会话——刚归入的那条也被吊销；且被归入者从此带设备 id，该设备**下一次**登录还会再吊销一次。生产 32 条活跃旧会话无 `device_id`，2 个账户同时有新旧会话（含反馈者，8 旧 + 6 新）。0.2.7 才引入设备 Cookie，之前的会话全是这种。

### 实现

- `apps/server/src/lib/session-renewal.ts`（新）：`sessionRenewalWindowMs()`（`SESSION_DAYS/4`，默认 7 天）、`shouldRenewSession()`、`touchSession()`。同一条件既推 `expires_at` 到 `SESSION_DAYS` 后，又在 `auth.ts` 里 `setSessionCookie` 重发 Cookie——两侧寿命必须同条件续，否则 Cookie 先到期。闲置会话永不续，安全姿态不变；仍是最频繁每会话 5 分钟一次、仍走 `authPool`。
- `apps/server/src/services/sessions.ts`：归入 + 轮换合并成一条数据修改 CTE（同一快照，归入行不可能被轮换看到），新增 `adopted_at`（`migrations/019_session_adoption.sql`）标记归入会话，轮换加 `AND adopted_at IS NULL`。
- `apps/server/src/auth.ts`：`resolveSession` 改为接收 `reply`（用于续期重发 Cookie）；新增 `classifySessionDenial()` 与被拒 Cookie 的 warn 日志（reason/userId/expiresAt/path，不记令牌）。
- `apps/web/src/stores/auth.ts`：新增 `sessionExpired` + `expireSession()`（清身份缓存 + `appStore.reset()`，**不清 IndexedDB 草稿/outbox，保留 `nh-last-user-id`**）；bootstrap 401 分支按“本有缓存身份”判定过期；登录/注册/2FA/刷新/登出均复位该标志。`App.tsx` 的 401 确认统一改调 `expireSession()`。
- `apps/web/src/pages/LoginPage.tsx` + `styles/base.css`（新增全站 `.form-notice`）+ `lib/i18n.ts`：登录页顶部提示“登录状态已过期……登录后会回到你刚才的位置，本机草稿与待同步的修改都会保留”。

### 验证

- 单测：`npm run typecheck`、`npm test` → **shared 17 / server 31 / web 18 全通过**（server +5：续期重发 Cookie、健康会话不动、`shouldRenewSession`、`classifySessionDenial`、诊断查询；web +4 新 `stores/auth.test.ts`：过期标记、草稿与 `nh-last-user-id` 保留、重新登录清标志、显式登出不算过期）。
- 新集成 `tests/integration/session-lifecycle.mjs`（临时库 + 独立进程）**全 PASS**：续期推到 29 天以上并同时 `Set-Cookie`、健康会话无 `Set-Cookie`、UA+IP 归入不吊销、该设备第二次登录仍不吊销、设备轮换仍让被替换令牌 401。
- 旧集成 `postgres-api` / `encrypted-space` / `jobs-recovery` 全 PASS；`npm run build` 成功。
- 排查命令（下次“莫名登出”直接用）：`sudo journalctl -u 360note | grep "session cookie rejected"`；全库取证 SQL：`select u.email, s.created_at, s.expires_at, s.last_seen_at, s.revoked_at from sessions s join users u on u.id=s.user_id where s.last_seen_at is not null and extract(epoch from (s.expires_at - s.last_seen_at)) < 600`。

## 2026-12-07 · 修复 Markdown 模式回退与 setext 标题错乱（0.3.5）

### 背景

用户反馈两个问题：① 默认富文本 → 切到 Markdown 模式 → 关闭重开又变回富文本；② 平文本（分隔线写法）在富文本里变成二级标题。

### 根因（已用 Playwright 在生产复现确认）

1. **模式 key 不随笔记 ID 迁移**：模式存 `localStorage["nh-editor-mode:<noteId>"]`，离线新建笔记 flush 后 ID 从 `local-*` 变成服务端 ID（`nh:local-note-synced` 事件），key 没迁移 → 重开回退默认格式。
2. **`toggleMode` 把切换挂在保存成功后**：`await saveNow('manual')` 失败/冲突时 `setMode('markdown')` 根本不执行，切换被静默吞掉。
3. **storage 写入未加保护**：隐私模式下 `localStorage.setItem` 抛错中断切换。
4. **setext**：`重要提示\n----------` 被 CommonMark 解析成 `<h2>重要提示</h2>`。
5. **`breaks: false`**：Markdown 模式逐行输入在富文本里并成一段（中文无空格，像内容损坏）。

### 实现

- `apps/web/src/components/editor/EditorPane.tsx`：`readStoredMode`/`writeStoredMode`（try/catch + legacy `nh-editor-mode` 回退）、`toggleMode` 先切换后后台保存、跨标签页 `storage` 监听。
- `apps/web/src/pages/AppPage.tsx`：`nh:local-note-synced` 时把模式 key 从 localId 迁移到 newId。
- `packages/shared/src/markdown.ts`（新，单一来源）：`trimTrailingBlankLines`、`normalizeMarkdownSource`（setext 防护）、`normalizeHardBreaks`、`MARKDOWN_PARSE_OPTIONS`（`breaks: true`）。Web `lib/markdown.ts` 与服务端 `lib/markdown.ts` 共用；原 `apps/web/src/lib/markdown-text.ts` 删除。
- `apps/web/src/lib/offline.ts`：`clearSensitiveLocalData` 增加 legacy key `nh-editor-mode`。
- Turndown 增加 `nhHorizontalRule` 规则，`hr` 固定输出 `---`。

### 关键结论

- **DOMPurify 在 happy-dom 下会把 `<h1>/<h2>` 误删成纯文本**（allowlist 判定失效），富文本往返测试必须跑 jsdom：新增 `apps/web/vitest.config.ts`（`environment: 'jsdom'`），devDep `jsdom`。
- 服务端 `renderMarkdownHtml` 原本 `breaks: false` 且不做 setext 防护，与编辑器显示不一致（导出 HTML 会把分隔线变标题）——现在两端共用 shared 配置。
- e2e 移动端用例断言 `toolbarScrolls === true` 已过期（工具栏把控件收进“更多格式”下拉后 390px 下不再溢出），改为“工具栏不超视口 + 下拉菜单可达”。

### 验证

- `npm run typecheck`、`npm test`（shared 17 / server 26 / web 14）、`npm run build`、`/health` 200。
- 集成：postgres-api、encrypted-space、jobs-recovery 全 PASS；e2e 2 passed。
- 生产 Playwright 复现脚本：5 组 Markdown 输入往返（setext/空行分隔/hash/中文/单换行）全部符合预期；模式 rich→markdown→关闭→重开保持 markdown。



### 背景

用户要求“增加一些 SEO 标签和描述”。审查发现：服务端 `localizeShell` 只对首页文案做了双语区分，`/about`、`/privacy`、`/terms` 复用同一套 title/description；私有路径（`/app`、`/login`、未知路径）服务端不输出 `meta robots`，也没有 `X-Robots-Tag`；JSON-LD 只由客户端注入，非 JS 抓取器看不到；noindex 页面也照发 canonical/hreflang，信号自相矛盾。

### 实现

- 新增 `packages/shared/src/seo.ts`：`getPageSeo` / `buildJsonLd` / `normalizeSeoPath` / `serializeJsonLd`，服务端与客户端共用，杜绝文案分叉。
- 每个公开页独立 title/description/keywords（中英各一套）；服务端注入 `meta robots`、`meta keywords`、`og:locale*`、canonical、hreflang、JSON-LD。
- noindex 路径只输出 `noindex, nofollow` + `X-Robots-Tag`，不发 canonical/hreflang/keywords/JSON-LD。
- `buildDocumentCsp(injected, body)` 按最终 HTML 计算内联脚本 sha256，JSON-LD 不被 CSP 拦截。
- `localizeShell` / `shellSeo` 抽到 `apps/server/src/lib/seo-shell.ts` 以便单测。
- sitemap 加 `<lastmod>`；根 `npm test` 纳入 shared 工作区。

### 验证

- shared 9 项 + server 23 项 + web 8 项单测全过；typecheck、构建通过。
- 生产实测：两域名首页/关于/条款页 head 输出正确 title、keywords、canonical、hreflang、JSON-LD；`/login`、`/app`、未知路径返回 `noindex` 且无 canonical/JSON-LD。

---

## 2026-11-23 · 修复编辑中被踢回登录页（0.3.3）

### 现象与证据

- 用户 `artist@88.com` 正在编辑工作区 `威极特工作空间`，12:52:29 突然被送到登录页，12:52:48 重新登录。
- 服务端日志：`/api/notes`、`/api/folders` 同时报 `pg-pool: timeout exceeded when trying to connect`；随后 5 条 `failed to resolve authentication`。
- 12:08:22 也有一次公共分享附件请求出现同样的连接超时，说明是间歇性主连接池/数据库 I/O 阻塞。

### 根因链

1. 主连接池被慢查询/IO 阻塞占满，`connectionTimeoutMillis=5s` 到期。
2. `auth` 钩子捕获解析异常后把 `request.auth` 设为 `null`，路由 `requireAuth` 返回 **401**。
3. 前端 `nh:unauthorized` 立即清空 `nh-auth-cache`、重置应用并跳转登录页。

### 修复

- 新增认证专用池 `authPool`（max 4），会话/API token 解析与主池隔离。
- 连接超时重试一次；仍失败返回 503 `SERVICE_UNAVAILABLE`，不再 401。
- 前端 401 先用 `/api/auth/me` 确认，503/5xx/网络失败保留会话；bootstrap 对 503 重试 3 次。
- 503 时 `openNote`/列表刷新/加载更多保留当前笔记与列表。
- 主池 max 30、连接超时 10s；PG 开启 `wal_compression`、`max_wal_size=2GB`、`checkpoint_timeout=15min` 等降低检查点 I/O 尖峰。
- 新增 auth 503/401 单测、前端瞬时错误分类单测；用临时 PG 实例实测停库后带 Cookie 返回 503、无 Cookie 返回 401。

---

## 2026-11-15 · 纠正加密空间图标语义（0.3.2）

- 3.1 把“人+锁”误当成工作区固定图标，隐藏了 emoji 选择并加了说明条；用户指出 `UserLock` 只是**类型指示**，不是工作区图标。
- 修复：恢复加密空间工作区图标选择（设置页 + 创建向导），空间概览/侧栏标记显示用户选择的 emoji；`UserLock` 仅保留在类型指示位置（概览名称旁、侧栏当前空间、创建类型选项）。
- 类型指示图标保持：个人 `UserRound`、团队 `UsersRound`、加密 `UserLock`；工作区图标三类均可自定义。
- 移除“固定人+锁图标/只可改背景色”的文案、i18n 与限制。

---

## 2026-11-15 · 空间入口与图标统一（0.3.1）

- 用户反馈：创建空间按钮用了团队双人图标；切换到团队空间后按钮变白。根因是个人/团队两个分支各写了一个创建按钮（`Users` + primary vs `Users` + secondary），没有统一入口。
- 修复：删除两个分支按钮，只在空间概览放一个 `+ 创建空间`（`Plus` + `btn-primary`），所有空间类型一致；个人“需要协作？”改成指向该入口的说明。
- `switchSpace` 不再 `navigate('/app')`，从 Spaces 设置页切换空间后停留在设置页；切换到加密空间先锁屏，解锁后回到设置页。侧栏切换仍进笔记列表。
- 加密空间设置不再请求成员/邀请（避免 403/LoadFailure）；固定 `UserLock` 图标，隐藏 emoji 图标选择，只保留背景色。
- 类型图标统一：个人 `UserRound`、团队 `UsersRound`、加密 `UserLock`；Spaces 导航/管理/命令面板 `Boxes`。
- 验证：个人/团队/加密三种情况下创建按钮均只有 1 个、`btn-primary`、`Plus` 图标、同一绿色；设置页切换空间保持 URL；加密空间从设置页切换会锁屏并在解锁后回到设置页；390px 无横向溢出。

---

## 2026-11-15 · 登录通知/移动缩放修复与加密空间（0.2.7 / 0.3.0）

### 登录通知

- 根因：`isNewSignInDevice` 拿“最近一条会话”比较 IP/UA；移动网络/Wi-Fi 切换、另一台设备最近登录、同浏览器重开都会误判。修复为设备 Cookie 优先、30 天 UA 回退，IP 变化本身不通知；同浏览器登录轮换并只保留一个活动会话。集成测试覆盖“同设备换 IP 不通知、真正新浏览器只通知一次”。
- 已清理测试登录产生的未读安全通知；旧的真实用户通知保留。

### 移动端输入缩放

- 根因：首页搜索框内联 `font-size:13px`，iOS Safari 聚焦 <16px 输入会放大页面且不还原。移除内联字号，移动端所有文本输入/搜索/下拉统一 16px；390px 实测无横向溢出。

### 加密空间

- 产品决策：用户选择“密码派生密钥加密 + 一次性恢复密钥”。落地为 `kind='vault'`，单所有者。
- 密钥：随机 32B 数据密钥；密码 scrypt KEK 包裹；恢复密钥 SHA-256 KEK 包裹；均 AES-256-GCM。修改密码只重包裹；恢复后轮换恢复密钥。
- 解锁：每标签页随机 token，客户端内存保存并经 `X-360note-Vault` 发送；服务端按 token 哈希 + 登录会话 + 15 分钟滑动过期校验。刷新/关闭标签页/切换空间/锁屏都需重新输入密码。密钥只在 Node 内存，重启即失。
- 加密范围：笔记标题/正文/摘要、版本、附件字节与文件名；明文列置空、FTS 向量为空。文件夹/标签名、时间戳、大小、MIME 未加密，文档明确披露。
- 禁止：分享、评论、双链/反链、单篇/整库导出、导入、AI/OCR、离线缓存/PWA 预取、工作区备份/恢复、API token。服务端路由拒绝，UI 隐藏。
- 锁定与恢复：全屏锁屏；错误密码 403（不触发账户 401 登出）；恢复密钥流程；忘记密码且丢恢复密钥可确认删除空间。锁屏 z-index 70，低于共享 Modal 80，避免确认框被遮挡。
- 附件响应 `Cache-Control: no-store` 且禁用 304，防止锁定后浏览器缓存泄露明文。
- 测试：`tests/integration/encrypted-space.mjs` 覆盖密文落库、版本/附件、423、分享/评论/导出/搜索、密码/恢复密钥轮换；UI 实测创建、恢复密钥、锁屏、解锁、刷新锁定、修改密码、数据页隐藏导出/备份、删除空间。

### 关键文件

- `apps/server/src/lib/vault-crypto.ts`、`vault-session.ts`、`request-context.ts`
- `apps/server/src/migrations/018_vault_spaces.sql`
- `apps/server/src/routes/workspaces.ts`（创建/解锁/锁定/密码/恢复）
- `apps/server/src/services/notes.ts`（笔记/版本加解密与 AAD）
- `apps/server/src/routes/attachments.ts` + `lib/storage.ts`（附件密钥与 no-store）
- `apps/web/src/stores/vault.ts`、`lib/vault-header.ts`、`lib/useVaultAutoLock.ts`
- `apps/web/src/components/VaultLockScreen.tsx`、`settings/TeamSettings.tsx`
- `apps/web/src/pages/AppPage.tsx`（锁屏状态、空间切换）
- `docs/decisions/007-encrypted-spaces.md`

### 未完成

- 文件夹/标签名等元数据加密；客户端索引搜索；多进程共享密钥服务；真机 iOS/Android 键盘与 15 分钟自动锁定实测。

---

## 2026-11-14 · 全站质量审查修复（0.2.6）

### 背景

一次全仓质量审查覆盖服务端 81 文件、Web 89 文件、public 资源、48 测试脚本、49 文档与 deploy 配置，按 P0/P1/P2/P3 分级后要求根因修复、复用既有组件、列表必须分页。执行顺序：安全/数据 → 离线/一致性 → UI → 性能/工程 → 文档/回归。

### 关键结论与修复

- 备份是最高风险面。原文可被实例管理员通过对象存储浏览下载；恢复也会越过空间成员权限。现在工作区备份只对所属空间管理员开放，整站备份需 `x-360note-break-glass: INSTANCE_BACKUP` 并审计。
- `encryptFile` 用 `fs.createWriteStream` 时没有 `error` 监听，`EEXIST/ENOSPC` 会变成未捕获异常杀死进程。改为 FileHandle + 临时文件 + 原子 rename；活工作区覆盖恢复测试已加入集成脚本。
- `archiver@8` 是纯 ESM，默认导出不存在；用 `createZipArchive()` 适配层集中处理，避免四个服务文件各写一份兼容代码。
- 检索/列表只需要摘要字段；把 `n.*` 整体查询拆成 `SUMMARY_FIELDS` 与 `NOTE_SELECT`，避免每行都传正文。
- 离线 outbox 的永久失败项以前会阻塞整个队列。现在标记 `failedAt` 跳过并保留重试；账号切换/注册前检测本地草稿。
- 移动断点 900px 对 1024/1280 三栏太窄，提前到 1439px；工具栏改为“核心 + 更多格式”，390px 无溢出。
- 站点代码注入范围收窄到营销页，登录/注册不再执行第三方脚本；分享页双域名 `noindex`，note.com `/s/` 由 Nginx 加 CSP。
- 长任务 job 化：实例备份、用户导出返回 `jobId`，前端轮询；避免同步 HTTP 超时。
- PWA 缩略图离线缓存 + 预取；`index.html` 不预缓存，导航 NetworkFirst。

### 生产变更

- Chromium 安装在 `/var/lib/360note/chromium/chrome-linux64/chrome`，`/etc/360note/360note.env` 已设 `CHROMIUM_PATH`；PDF 实测 200。
- Nginx：静态文件优先，HTML 走 `try_files $uri @node`；`manifest-(en|zh).webmanifest` 返回 `application/manifest+json`；note.com `/s/` 增加 CSP/noindex。配置备份在 `/root/*.conf.bak-*`。
- 站点代码默认内置百度验证 meta；注入页面已排除 `/login`、`/register`。
- 新建 `TRASH_RETENTION_DAYS=30` 配置。

### 验证

- typecheck、服务端 13 单测、前端 6 单测、build 通过。
- 备份恢复集成：创建/预览/下载/删除、上传恢复附件、活工作区替换恢复、job 幂等全部 PASS。
- 生产实测：`/health`、双域名 head/manifest、分享 noindex+CSP、PDF、管理员用户分页/搜索、工作区备份下载 403、整站备份 break-glass 403/200。
- 剩余 3 个生产 moderate 依赖告警来自 archiver 上游，无 high/critical。

### 未完成/需人工验证

- 真机 iOS/Android 键盘遮挡、1 万篇压测、真实 SMTP 与大库备份。
- 生产版本号曾长期保持 0.2.5，本次统一 bump 到 0.2.6。

---

## 2026-11-07 · 项目起点与架构定稿

### 背景

- 域名：`360note.com` / `www.360note.com`，DNS 指向本机。
- 仓库：`https://github.com/widgeted/360note.git`。
- 服务器：Debian 12，4 vCPU / 8GB RAM / 40GB，PostgreSQL 15、Nginx、Node 26、Docker；无其他生产项目。
- 要求：以九个开源笔记项目为强制参考；先文档化设计/功能/质量/记忆；统一设计；功能分 P0/P1/P2；不能发邮件；不能污染域名信誉。

### 研究

- 克隆并阅读了：Trilium、Joplin、Standard Notes、SilverBullet、Memos、Blinko、flatnotes、NoteDiscovery、Livebook。
- 报告：
  - `docs/research/big-three.md`（Trilium / Joplin / Standard Notes）
  - `docs/research/silverbullet-memos-blinko.md`
  - `docs/research/smaller-three.md`（flatnotes / NoteDiscovery / Livebook）
- 综合：`docs/RESEARCH.md`。核心共同点：稳定 ID、Markdown/可迁移、树+标签+搜索、冲突副本、透明同步、导入导出、分层性能、命令面板/树/搜索三入口。
- 关键“为什么”：笔记是长期资产，用户敢托付的前提是不丢、能走、能恢复；只有承诺离线才必须做冲突处理；权限粒度决定查询模型；安全必须是叙事而不是设置页。

### 架构选择（与竞品差异）

- **服务端权威 PostgreSQL + React PWA/IndexedDB 缓存**，而不是把全量 SQLite 放到每个客户端。原因：多用户/团队/分享/审计/FTS 需要服务端；Web 端多设备可用；实现/运维更可控。代价：未缓存的历史笔记离线不可读；附件离线不可上传。已在 `FEATURES.md`/`QUALITY.md` 标注，计划预取最近 200 篇。
- **Markdown 为唯一真源**；TipTap 只是编辑器；标题独立；重复 H1 自动剥离。
- **冲突**：`version` 乐观并发 + 客户端 `node-diff3` 行级三向合并 + 冲突副本；不做 CRDT。
- **E2EE 不提供**：不假装；附件/备份 AES-256-GCM 只是静态加密。恢复密钥只保存哈希。
- **账户邮件**：注册/找回验证码、密码与邮箱变更通知、团队邀请；SMTP 仅用于账户与安全邮件。
- **备份**：独立 `.3nb`（ZIP 加密存储）；自动/手动/pre-restore；合并/替换恢复；预览。
- **团队**：workspace + 角色（owner/admin/editor/viewer）+ 邀请 + 审计。
- **AI**：默认关闭；实例管理员配置 OpenAI 兼容接口；用户主动点击；不训练；加密笔记不发送。
- **设计**：午夜侧栏 + 暖纸内容 + Signal Blue；Inter/系统无衬线；深色模式；三栏→单屏。~~Newsreader 衬线标题~~ 已于 2026-11-08 废止，全站禁止衬线（见下方纠偏记录）。

### 已完成的主要实现

- Monorepo：`apps/server`（Fastify 5 + PostgreSQL）、`apps/web`（React 19 + Vite + TipTap 3）、`packages/shared`。
- 数据库迁移：用户/会话/2FA/恢复密钥/工作区/成员/邀请/文件夹/笔记/标签/附件/版本/分享/评论/链接/通知/API token/审计/备份/任务/设置/登录尝试。
- 认证：注册（首个用户 admin）、登录、2FA（TOTP + 备用码）、恢复密钥重置、修改密码、会话管理、设备列表、异常登录通知、API token。
- 笔记：CRUD、自动保存、版本、回收站、收藏/置顶、移动、批量删除/恢复、双向链接/反向链接、评论。
- 搜索：FTS + trigram + ILIKE；标题/正文/标签/附件名/OCR；命令面板。
- 编辑器：TipTap 富文本 + Markdown 源码；表格/代码/任务/图片/附件/链接；80+ 格式工具；斜杠菜单；拖入/粘贴上传；语音输入；模板。
- 离线：IndexedDB 缓存/草稿/outbox；本地新建；联网 flush；409 合并/冲突副本。
- 分享：view/comment/edit、密码、过期、撤销、公开页、附件、评论、编辑、打印。
- 团队：工作区、邀请链接、角色、审计、转移所有权、删除空间（硬删）。
- 数据：单篇 MD/HTML/PDF；全库 MD+附件/HTML/JSON/CSV；导入 MD/HTML/ENEX/Notion/CSV/JSON/ZIP，带预览/执行。
- 备份：自动/手动/pre-restore；下载/上传；预览；合并/替换恢复；保留策略。
- 设置：账户/外观/编辑器/安全/数据/团队/API/AI/关于；命令面板覆盖低频功能。
- PWA：manifest、service worker、快捷方式 `/new` `/search`、分享目标 `/clip`；图标。
- 安全：scrypt、CSRF header、限流、Helmet CSP、附件 AES-GCM、备份 AES-GCM、路径校验、分享 token 哈希、TOTP 防重放。
- 文档：设计系统、功能规划、质量规范、架构、研究、ADR、CHANGELOG、本记忆、部署/运维。

### 关键文件

```
apps/server/src/index.ts              API 启动/静态/安全头/调度
apps/server/src/migrations/001_init.sql
apps/server/src/services/notes.ts     笔记/版本/链接
apps/server/src/services/backups.ts   备份/恢复
apps/server/src/lib/import-parser.ts  导入解析
apps/server/src/services/export.ts    导出
apps/server/src/routes/*.ts           路由
apps/web/src/stores/app.ts            同步/冲突/离线
apps/web/src/lib/offline.ts           IndexedDB
apps/web/src/components/editor/*      编辑器
apps/web/src/pages/*                  应用/登录/分享/法律
apps/web/src/styles/tokens.css        设计 token
```

### 调试记录（重要）

1. **dotenv 找不到根 `.env`**：npm workspace 的 cwd 是 `apps/server`，`import 'dotenv/config'` 读不到根目录。改为显式 `dotenv.config({ path: repoRoot/.env })`。
2. **静态资源返回 text/html**：Fastify `@fastify/static` 在启动时注册文件路由；重新 build 后新 hash 文件未被注册，SPA fallback 把 `/assets/*.css` 返回 index.html。修复：`notFound` 对 `/assets/*` 和常见静态扩展直接 404；生产 build 后重启服务。开发用 Vite。
3. **分享链接指向 localhost:5173**：`PUBLIC_ORIGIN` 是 dev Vite 地址。改为实际访问 origin；生产为 `https://360note.com`。
4. **标题重复 H1**：笔记标题字段 + 正文 H1 显示两次。服务端 `stripTitleHeading` + 客户端 `stripDuplicateTitle`；保存/加载/分享/HTML/PDF 均处理。此变更会规范化旧笔记。
5. **TOTP 立即重登失败**：启用时记录了 `totp_last_step`，同一 30 秒 code 再用于登录被重放保护拒绝。真实用户不会立即重登；测试时使用下一窗口 code 或备用码。不要关闭重放保护。
6. **2FA 关闭只接受 TOTP**：UI 写“验证码或备用码”；已修复后端 disable 接受备用码并标记已用。
7. **分享权限文字挤在一行**：`.share-permission-name/desc` 需 `display:block; text-align:left`。
8. **公开分享编辑会把公开附件 URL 写回正文**：保存时服务端把 `/api/public/shares/<token>/attachments/<id>` 归一化回 `/api/attachments/<id>/content`；否则后续应用内图片失效。
9. **分享管理列表越权**：原列表接口只检查读权限；已改为 `canShare`（editor/admin/owner）。
10. **PDF meta 与标题重叠**：导出 HTML `.meta` 负数 margin 改为正常间距；PDF 已验证 1 页可读、含图片。
11. **全库 Markdown 附件相对路径**：原实现写成 `attachments/...`；已改为根据笔记层级加 `../` 前缀；单篇 ZIP 保持根相对。
12. **全库 HTML wiki link**：补 `data-note-title` 允许属性，导出时按标题映射到相对 HTML 文件。
13. **标签创建后 context 不显示**：原因是先更新笔记后刷新标签，乐观 note tags 为空；改为先 `refreshTags` 再 `updateNoteMeta`。仍需在真实 UI 复测。
14. **服务器进程被 SIGTERM**：开发时用 `pkill -f` 会匹配当前 shell 的命令行，导致误杀。生产使用 systemd；调试用 `ss -tlnp` 取 PID 后 kill。
15. **备份替换已验证**：备份 5 篇/1 文件夹/1 评论/7 版本；replace 后笔记数 5，自动生成 pre-restore（12 篇）备份；merge 生成 12 篇副本。0 错误。
16. **异地备份（S3）已验证**：本地 s3rver 模拟，配置/连接测试/备份上传/列表 badge/删除全部通过；测试后已删除 offsite 设置与测试备份，避免污染生产。

### 测试记录

- **性能基准（10,000 篇，PostgreSQL 本机）**：列表查询 8.7ms；中文关键词搜索（含标题/正文/标签 OR）55ms；count 59ms。目标“1 万笔记搜索 < 300ms”通过。测试库已删除。
- 登录/注册/自动保存/刷新持久化：通过（Playwright）。
- 分享只读公开页（无登录）：通过；`/s/<token>` 渲染标题/正文/作者/日期。
- 新建笔记、标签、评论、历史、命令面板、搜索：通过（标签 UI 显示待复测）。
- 备份创建/下载/预览/合并/替换：通过；pre-restore 生成。
- 导入 sample ZIP（2 篇 + 1 图片 + 2 文件夹）：通过；预览/执行/完成。
- 单篇 MD ZIP/HTML/PDF：通过；PDF 1 页、图片内嵌；字体/中文正常。
- 全库 MD/HTML ZIP：通过；层级/附件相对路径/wiki link 已验证。
- 2FA 开启、登录（下一窗口 code）、关闭：通过；备用码生成 10 个。
- 暗色桌面、移动端登录/列表/编辑器/设置截图：通过；无 JS errors。
- `npm run typecheck` server/web：通过；`npm run build` web：通过。

### 待办（按优先级）

- [ ] 生产部署：systemd、Nginx、TLS（360note.com/www）、环境密钥、管理员账户。
- [ ] 重置生产数据库为干净状态（当前为测试数据）；重新注册管理员并妥善保存恢复密钥。
- [ ] 将 deploy key 加入 GitHub 并 push 全仓；若未加，需用户操作。
- [x] 明确 v0.1 中文优先；语言切换暂时隐藏，避免中英混排；英文完整翻译为 P1。
- [ ] 离线最近 200 篇预取；附件离线队列（P1）。
- [x] 异地备份 S3 兼容（P1）已实现并验证；WebDAV/远端直接恢复待加。
- [x] 1 万笔记性能基准：列表 8.7ms / 搜索 55ms；5 万待测。
- [x] 最近 120 篇离线预取；离线刷新/编辑/联网合并实测通过。
- [x] S3 兼容异地备份实现并在本地 s3rver 验证；生产测试配置已清理。
- [x] 批量选择、实例管理页、API token scope 限制、OCR/ENEX 导入验证。
- [ ] 2FA/备份/恢复/导入导出 E2E 自动化固化。
- [ ] 生产监控/日志/告警、备份定时器验证。
- [ ] 清理测试用户/测试笔记/测试分享/测试备份；保留干净初始状态。
- [ ] 替换内存中的 `360note.com` OG 图/社交预览（可选）。
- [ ] 完整审查英文/隐私/条款与实际行为一致性。

### 环境/凭据（不入库）

- 生产密钥只放 `/etc/360note/360note.env`，权限 0600；不写入仓库/文档。
- 测试账户仅用于开发，部署前删除。

### 决策链接

- `docs/decisions/001-web-first-offline-cache.md`
- `002-markdown-truth-and-title.md`
- `003-conflict-version-merge.md`
- `004-security-no-email.md`
- `005-backup-independent.md`
- `006-e2ee-deferred.md`
- `013-no-crdt-realtime.md`

---

## 2026-11-08 · 生产上线

### 部署结果

- 域名：`https://360note.com`（`www` 301 到 apex）；HTTP 301 到 HTTPS。
- TLS：Let's Encrypt，证书到期 2027-02-05；`certbot.timer` 已启用；无邮箱注册。
- 服务：systemd `360note.service` 运行 `/opt/360note/apps/server/dist/index.js`，`127.0.0.1:8787`；Nginx 终止 TLS。
- 数据库：PostgreSQL 本地；生产库已重置为干净状态。
- 数据目录：`/var/lib/360note`（0700）；env：`/etc/360note/360note.env`（0600）。
- 最终状态：1 个管理员、3 篇种子笔记、0 会话、0 分享、0 备份、0 附件、0 团队空间；管理员与恢复密钥保存在 `/root/360note-admin-initial.txt`（0600），生产密钥备份在 `/root/360note-secrets-backup.txt`（0600，应复制到离线后删除）。
- 未配置 AI、未配置 S3 异地；注册模式 `open`。
- Git：`main` 已推送到 `github.com:widgeted/360note`（deploy key 已添加）；最终提交 `cf29d55`。

### 最终验证

- HTTPS 健康检查通过；CSP/HSTS/XFO DENY/Permissions-Policy 存在；`www` 重定向。
- PWA：manifest 3 icons、2 shortcuts、share_target `/clip`；service worker 已控制；离线刷新/编辑/联网合并通过。
- 桌面/移动/暗色/设置/分享弹窗/实例管理页无 JS 错误。
- 分享密码/错误密码/解锁/撤销 404；公开页渲染正常。
- 2FA 开启/登录/关闭、TOTP 防重放；恢复密钥机制。
- 备份创建/下载/预览/合并/替换；pre-restore 生成；S3 兼容异地备份在 s3rver 验证后清理。
- 导入 Markdown ZIP、ENEX（修复 XML prolog 后）、OCR 图片；搜索/附件命中。
- API token read-only：GET 200、POST 403、auth 403；撤销后 401。
- 10k 笔记基准：列表 8.7ms、搜索 55ms。
- 单元测试：server 7、web 3；typecheck/build 通过。
- npm audit：0 high/critical；5 moderate（archiver 7 → readdir-glob → minimatch DoS；ZIP 输入由本应用控制，记录待上游修复）。

### 上线后事故与修复

- 尝试升级 `archiver@8` 以消除 moderate audit：其 ESM 无 default export，导致服务启动失败（502）。快速回滚到 `archiver@7.0.1`，重新构建/部署，健康恢复。教训：依赖 major 升级必须在独立 staging 启动验证；本次已记录。
- PDF 在生产 501：systemd 非 root 下 Chromium 需要可写 HOME/XDG 目录与 `--user-data-dir`；已修复 `pdfFromHtml`，PDF 导出恢复（311KB/2 页验证）。静态首页/导出/备份不受影响。
- 当前生产会话已清理；管理员需重新登录。

### 未完成/后续

- 全库离线预取仅最近 120 篇；附件离线不可上传。
- 无 E2EE、无实时协同/CRDT、无 @提及/Webhook/MCP。
- 英文 UI 暂不开放。
- 异地备份无应用内远端浏览/直接恢复。
- 5 万笔记性能、自动备份定时实跑、恢复演练自动化待补。
- 管理员初始密码需用户登录后修改；恢复密钥需离线保存。

---

## 2026-11-08 · 入口重构、视觉纠偏与“即时推送”铁律

### 用户反馈（原意）

- 首页非常丑：使用了宋体；部分文字小到离谱（“隐私政策”“服务条款”“忘记密码”）；hover 出现下划线/按钮上浮；相邻元素边框可能重叠；按钮缺少统一分级；logo 像 AI 生成；整页 AI 味重、风格割裂；报错方式本身也是错的。
- 注册时出现 Nginx 502 原始 HTML；即使暂不可注册，也必须提供可用管理员账号先查看内容。
- 相比营销首页，直接打开登录页/笔记页更好。
- **每次更新都必须第一时间推送到 GitHub**，避免本服务器代码发生意外。

### 已执行的纠正

1. **移除营销首页**：`/` 直接重定向 `/app`，未登录显示登录页。删除 `LandingPage.tsx` 与营销样式；新增 `AuthLayout`：顶部仅文字品牌，中央登录表单，底部 14px 隐私/条款与版权。
2. **全站去衬线**：移除 `@fontsource-variable/newsreader`、`--font-serif`、`.prose.serif`、编辑器“衬线”偏好；`tokens.css` 仅保留 Inter + 系统中文字体。登录、笔记标题、分享页、导出、503 页统一无衬线。
3. **字号下限 13px**：全站 CSS/内联字号扫描并提升；`--text-xs` 改为 13px；隐私/条款/忘记密码/时间戳/错误说明不小于 13px；登录输入 44px、按钮 44px。
4. **去掉廉价的 hover/active 效果**：删除全局 `a:hover { text-decoration: underline }`、按钮 `translateY/scale`、列表快捷操作上移、主题卡选中 ring、脑内链接下划线；hover 仅改颜色/背景。弹窗/抽屉/Toast 的进入动效保留。
5. **边框纪律**：选中态不再叠加 `box-shadow: 0 0 0 1px`；菜单/列表/输入只保留一层 1px 边框；搜索行加 `min-width: 0`，修复新建按钮溢出；按钮统一 36px 标准/30px 小号/44px 大号，圆角 8/7px。
6. **品牌重做**：放弃“圆角方块 + N 字形”的 AI 感图标，改为文字标识 **360note.**（蓝色句点）；PWA/favicon 为同源 “N.”；折叠侧栏显示 “N.”。删除分享页/邀请页/剪藏页中的旧图形 mark。
7. **错误体验**：Nginx 静态直出 SPA，API 反代；502/503/504 统一返回 `/var/www/360note-errors/maintenance.html` 品牌 503 页；前端 `api.ts` 把网关错误转为可读中文，不再渲染 Nginx HTML。
8. **502 根因与修复**：尝试 `archiver@8` 消除 moderate audit，但其 ESM 无 default export 导致 API 启动失败。回滚 `archiver@7.0.1`，重建部署，健康恢复。依赖 major 升级必须先 staging 启动验证，已写入运维教训。
9. **注册验证**：临时账号 `temp-reg-check@360note.com` 注册成功（HTTP 200），验证后删除；生产恢复为 1 管理员 + 3 篇种子笔记。
10. **清理 AI 痕迹**：移除种子笔记中的 👋 emoji（避免无 emoji 字体环境出现豆腐块）；空状态改用书写图标 `PenLine`，不用 Sparkles/机器人；移除玻璃拟态/backdrop-filter（侧栏、顶栏、弹窗遮罩只保留实色）。

### 铁律（后续必须遵守）

- **每次代码/文档/部署变更完成后，立即 `git add -A && git commit && git push` 到 `github.com:widgeted/360note`。** 不允许在本机积累多轮未推送改动；推送失败视为任务未完成。
- 任何视觉改动必须先对照 `docs/DESIGN_SYSTEM.md`；新增字体、字号、按钮变体、图标风格都先更新规范。
- 禁止：衬线/宋体、<13px 文字、hover 下划线/上浮/缩放、双边框/边框重叠、营销首页、AI 味 logo、服务器原始错误页。

### 验收

- `npm run typecheck`、`npm test`（server 14 + web 3）、`npm run build` 通过；生产 `/health` 200，版本 `0.1.1`。
- Playwright 桌面/移动：登录、列表、编辑器、注册页无 JS 错误；搜索按钮不溢出；字体为 Inter/系统无衬线；“忘记密码？”14px，页脚链接 14px。
- API 停止时：`/login` 静态页 200，`/api/*` 返回品牌 503 页。
- 生产清理：1 管理员、3 篇种子笔记、0 会话、0 分享、0 备份、0 附件、0 通知、0 API token；临时注册账号已删除。
- 本轮改动已 `git commit` 并推送到 GitHub；管理员首登改密、恢复密钥离线保存仍需用户完成。

---

## 2026-11-08 · 第二轮全站体验修正（v0.1.2）

### 用户新反馈

- 编辑器内仍有大量宋体；侧栏折叠后 logo、通知、折叠图标排版错误且图标不切换。
- 切到浅色主题后左侧仍是深色。
- 鼠标悬停 logo 仍出现下划线。
- 实例管理“运行概况”中“用户”卡片高度不一致。
- 新建文件夹使用弹窗不自然，应改为列表顶部的内联命名。
- 系统出现两种浏览器图标且都丑。
- 共享笔记被编辑/评论后只有通知，无法直接查看评论和修改内容。
- 要求全站主动排查，而不是只修点名问题；代码要语义化、可读、可维护。

### 根因与修复

1. **宋体根因**：富文本表面没有显式 `font-family`；Markdown 源码/代码块使用 `--font-mono`，中文在该栈中回退到 SimSun/Songti；服务端 `exportHtmlDocument` 和全库 HTML 索引仍写着 Newsreader/Songti/Georgia。
   - `.prose` 显式 `font-family: var(--font-ui)`。
   - `--font-mono` 在 generic monospace 前加入 PingFang/Noto Sans CJK/Source Han Sans/Microsoft YaHei。
   - 导出 HTML/PDF 和工作区索引全部改为 Inter/系统无衬线；导出中的 `a:hover` 也不再下划线。
2. **浅色主题侧栏仍深色**：侧栏 token 被固定成 `--ink-900`，且大量硬编码 `#c9c7c1/#fff`。新增浅色侧栏 token（暖纸 #f1eee7、深字、蓝 accent）与深色覆盖；workspace mark、nav、树、标签、用户区全部改用 token。迁移外观预览的迷你侧栏颜色。
3. **折叠侧栏布局**：折叠时 `.sidebar-brand` 改为纵向两行：`N.` 一行，通知 + 展开按钮一行；按钮 24px，间距 4px，品牌高 70px。`PanelLeftClose`/`PanelLeftOpen` 随 `sidebarCollapsed` 切换，`aria-label/title` 同步。
4. **Logo 下划线**：给 `.sidebar-brand > a`、`.brand-lockup` 及子元素加 `text-decoration:none`（含 hover/focus）；同时给 Nginx 的 `/` 加 `expires -1`、hashed `/assets/` 长缓存，避免旧 CSS/旧 favicon 被浏览器/SW 继续使用；Workbox 开启 `cleanupOutdatedCaches/skipWaiting/clientsClaim`。
5. **管理员统计卡高度**：根因是 `.setting-card + .setting-card { margin-top:10px }` 误作用到 grid 子项。改为 `.admin-stats` 专用 grid（`grid-auto-rows:1fr`，清除 sibling margin，统一 min-height），实测 6 张卡均为 99.2px。
6. **文件夹/标签命名**：删除新建/重命名的名称弹窗；`InlineNameInput` 在文件夹树顶部或原名位置内联渲染，Enter/失焦保存，Esc 取消；标签同样处理。删除确认仍保留弹窗（破坏性操作）。
7. **通知深链**：
   - 分享评论链接 `/app/note/<id>?panel=comments&comment=<commentId>`；分享编辑链接 `/app/note/<id>?panel=history&version=<n>`。
   - AppPage 读取 `panel` 并打开上下文面板；ContextPanel 读取 `comment/version`，滚动并高亮目标评论，或自动加载目标版本预览。
   - 登录用户评论他人笔记时也写入通知（此前只有公开分享评论会通知）。
   - 通知行增加“查看评论/查看修改/查看安全设置”动作词。
8. **图标统一**：favicon/PWA/apple-touch 全部由同一个几何 N. SVG 生成；删除 Globe2 浏览器式图标，分享链接改 Link2；登录设备统一为 `MonitorSmartphone` 单一设备图标，不再混用 Laptop/Smartphone。
9. **信息面板遮挡**：上下文面板的抽屉断点从 1600px 改为 1240px（与设计系统一致）；1440px 下并排，实测 panel x=1096、main right=1096，无重叠。
10. **边框/按钮统一**：设置导航增加透明占位边框，避免 active 时 1px 位移；移除 new-note 按钮残留 transform 过渡；移除死代码旧 auth/marketing 样式中的无用规则。

### 验证

- `npm run typecheck`、server 14 + web 3 tests、`npm run build` 通过。
- Playwright：浅色侧栏 `rgb(241,238,231)`、深色侧栏 `rgb(6,9,21)`；logo hover 无下划线；折叠后 logo/bell/toggle 分别为 y=13/38/38，不重叠。
- 新建文件夹内联框出现；Esc 取消无残留；新建/重命名/标签均不弹窗。
- 1440px 信息面板并排，无遮挡；管理员 6 张统计卡等高。
- 实际创建 share + 访客评论，通知点击后 URL 带 `panel=comments&comment=...`，评论面板打开并高亮目标；手动插入版本通知后点击自动加载版本预览。
- 导出字体源中已无 Newsreader/Songti/Georgia；Markdown source 计算字体栈包含中文字体回退。
- 测试临时文件夹、评论、分享、通知、临时版本通知均已清理；用户已有笔记与登录设备未删除。

### 待办

- [x] 已清理测试产生的 HeadlessChrome 会话；保留用户自己的 3 个 Firefox 登录设备。
- 若用户仍看到旧图标，强制刷新一次；Nginx/Workbox 已做缓存失效。
- 版本 v0.1.2 已构建部署，`/health` 返回 `0.1.2`。

---

## 2026-11-08 · 第三轮全站 bug 与控件规范（v0.1.3）

### 反馈与根因

1. **“新建笔记”按钮是黑点**：`.new-note-btn` 深色底仍使用 `--sidebar-text-strong`；浅色主题下该 token 是深色，图标与背景融成黑点。改为蓝底白字（深色主题蓝底深色字），并统一为 36px。
2. **通知浮层一滚就消失**：`Dropdown` 在全屏捕获 `scroll` 时无条件 `setOpen(false)`，连面板自身滚轮/滚动条滚动也会关闭。改为：滚动事件目标在面板内则忽略；pointerdown 若落在面板几何区域内（含原生滚动条）也不关闭。
3. **折叠后图标拥挤**：品牌/通知/展开由同一行改为纵向分层；`N.`、通知、展开各占一行；底部隐藏“更多”图标，头像本身即账户菜单入口，避免头像与更多挤在一行。
4. **标签**：侧栏圆点改为 `#` 图标；标签列表改为 `flex-wrap` chips，一行可多个；标签区底部 padding 16px + margin 12px，与设置分隔线实测间距 28px。ContextPanel 标签 chip 也改用 `#`。
5. **输入框过大**：基础 `.input/.select` 由 9px padding 的 44px 高改为 36px 标准；新增 30px `.input-sm/.select-sm`、42px `.input-lg`、认证页 44px。ContextPanel 标签搜索和团队角色选择统一 30px。
6. **数据与备份卡片不等高**：有两个根因。其一，全局 `.setting-card + .setting-card { margin-top:10px }` 漏进所有 Grid；其二，数据/导入步骤使用 `.principles-grid` 但该类从未设置 `display:grid`，实际是 block 堆叠，`gap` 也不生效。删除全局 sibling margin；补上 `.principles-grid { display:grid }`；为 `.export-grid/.steps-grid/.restore-counts/.import-counts/.principles-grid/.admin-stats` 增加 `align-items:stretch`、`grid-auto-rows:1fr` 与子卡 `height:100%`。实测导出卡 164.6px×3、导入步骤 100.4px×3、About 129.8px×3、管理员 99.2px×6 全部等高。
7. **勾选态黑点风险**：`.note-check.checked` 原用 `--sidebar-text-strong`，在蓝底上对比错误；改为白/深色显式对比。
8. **全站同类扫描**：设置页所有 `.settings-inner .input/.select` 实测 36px；各设置页卡片 Grid 无行高差异；Dropdown 统一修复；深色底图标使用显式对比色。

### 验证

- typecheck、server 14 + web 3 tests、build 通过。
- Playwright 1440×980：通知面板滚轮/滚动条滚动后仍存在；折叠侧栏 bell y=36、toggle y=64，纵向分层；头像 y≈941，More 隐藏。
- 标签 chips：3 个标签 2 行显示，最后 chip 到分隔线 28px；`#` 图标显示。
- 账号输入 36px；数据页输入 36px；导出卡全部 164.6px；步骤卡全部 79.6px；管理员卡全部 99.2px。
- 浅色侧栏 `rgb(241,238,231)`、深色 `rgb(6,9,21)`；新笔记按钮浅色蓝底白字、深色蓝底深色字。
- 用户正在使用的笔记/文件夹/标签/会话未被删除；仅新增测试会话在验证后清理。

### 版本

- v0.1.3；文档同步 DESIGN_SYSTEM 0.4、QUALITY、CHANGELOG。

---

## 2026-11-08 · 第四轮通知、菜单、空间与编辑器底栏（v0.1.4）

### 反馈与根因

1. **共享笔记的编辑/评论看不到**：既有通知是在深链功能之前写入数据库的，link 只有 `/app/note/<id>`；新前端虽会读 `panel`，旧通知没有参数，所以只打开笔记。
   - 前端按通知类型补全：评论 → `?panel=comments`，共享编辑 → `?panel=history&preview=latest`；点击后同时关闭浮层，避免下次点击铃铛反而把面板关掉。
   - 历史数据同步更新：评论通知补 `panel=comments`，共享编辑通知补 `panel=history&preview=latest`。
   - 历史面板在 `preview=latest` 时自动预览最新版本；新通知仍带准确 `version`。
2. **蓝点不消失**：生产库里有两类未读“新的登录设备”，来自我们自己的 Headless Playwright 登录（IP 118.26.37.116），不是用户操作。已删除测试安全通知并把剩余真实通知标记已读；以后测试结束必须清理测试会话/通知。
3. **折叠头像热区超出头像**：`.sidebar-user` 在折叠时仍是整行宽度 + 7px 上下 padding。改为 26×26 按钮、26×26 头像、padding 0、margin auto，热区严格等于头像边界。
4. **空间切换 popover 偏左**：`Dropdown` 用外层 `<span>` 的矩形定位，工作区触发器外层 span 从 x=0 开始，导致面板 left=0。改为使用第一个真实子元素（按钮）的 rect；x 从 0 修正为 10，宽度统一 180。
5. **创建/管理空间同页**：侧栏两个入口都跳 `/app/settings/team`（仅 query 不同），页面没有读取 `?create=1`，所以表现一样。现在创建入口打开独立“创建团队空间”弹窗；管理入口只进入当前空间设置；关闭弹窗会移除 query。
6. **菜单不统一**：文件夹 170、标签 160、用户 210、排序 186、编辑器 226、工作区 238。全部统一为 180px（通知中心 320 作为信息面板例外）；图标“…”右对齐，全宽触发器左对齐。
7. **“安全”图标是标签**：Sidebar 用户菜单误用 `Tag` 图标；改为 `ShieldCheck`。
8. **source-footer 对齐/重复统计**：原来右侧显示“字数 · 字符数”，且 footer 跟随内容高度，短内容时停在中部。改为左侧仅 Markdown、右侧仅字符数；`.source-mode` 最小高度 `calc(100dvh - 300px)`、footer `margin-top:auto`，实测底边 878px < 视口 980px。
9. **全站附带修正**：普通菜单宽度/对齐扫描；设置页输入/卡片高度扫描；通知蓝点；空间弹窗；头像热区；源码底栏。

### 验证

- 通知蓝点 DOM span 数 0；旧评论通知点击后 URL `?panel=comments`，评论面板和评论内容可见。
- 旧共享编辑通知对应链接 `?panel=history&preview=latest`，历史面板自动加载版本预览。
- 空间 popover x=10、width=180；用户菜单 x=10、width=180；文件夹/标签/排序/编辑器菜单统一 180。
- 创建空间：`/app/settings/team?create=1` 打开模态框；关闭后 URL 去掉 `create=1` 且模态框消失；管理空间无模态框。
- 折叠头像按钮与头像均为 26×26，坐标完全一致。
- Markdown source footer 文本 `Markdown | {n} 字符`，bottom 878 < viewport 980。
- typecheck、server 14 + web 3 tests、build 通过；用户已有笔记/文件夹/标签未删除。

### 版本

- v0.1.4；DESIGN_SYSTEM 0.5、QUALITY、CHANGELOG 同步。

---

## 2026-11-08 · 第五轮分享、表格、导出、并发与视觉收敛（v0.1.5）

### 新增反馈与修复

1. **分享后编辑提醒**：分享对话框存在有效链接时显示信息提示；创建链接的 toast 说明“访客看到的是最新版本，后续编辑会立即反映”。分享页始终读取最新正文（非快照）。
2. **PDF 字体过大**：导出 HTML 的打印样式加入 A4 页面、10.5pt 正文、22pt 标题、9pt 代码/表格；PDF 实测 A4 827×1170px、字体接近编辑器在合适宽度下的阅读效果。
3. **上传/导出时分享弹窗闪烁与冲突副本**：根因是自动保存没有串行化；800ms 定时保存与手动保存/切换模式可以用同一个 `baseVersion` 并发 PATCH，后一个请求 409 后触发冲突副本。现在编辑器保存改为**单飞 + 合并排队**：同一时间最多一个 PATCH，在途期间只标记一次后续保存，响应后更新 baseVersion 再保存最新内容。持续输入、上传附件、导出 PDF 不再制造同 baseVersion 竞争。
4. **表格操作**：TipTap 表格上下文栏加入行/列菜单：
   - 上方/下方添加行、删除当前行；
   - 左侧/右侧添加列、删除当前列；
   - 直接删除表格，无需先选中整表。
5. **附件删除仍显示**：ContextPanel 之前根本没有删除附件的入口；增加每项删除按钮，两次点击确认，删除后 `reloadNote()` 刷新附件列表。附件列表还只显示仍被正文引用的附件，从正文移除或删除 DB 后都不会继续显示。实测上传→删除→列表为 0。
6. **切换板块延迟**：切换全部/最近/收藏/回收站时，旧列表会停留到请求完成。`setFilter` 现在立即清空旧列表并显示 loading skeleton，再请求对应板块，避免看到不匹配的旧数据。
7. **同步/保存状态重复**：删除侧栏“已同步”状态、移动端 sync dot；只保留编辑器右上角 save status。底部 `.editor-footbar` 移除“字数”，只保留字符数、版本和聚焦/模式；字数只在上方元信息。
8. **新建按钮太扎眼**：搜索框右侧按钮从蓝色实心块改为白底细边框、蓝色图标、36px 高度，与搜索框等高，hover 才出现淡蓝底。
9. **历史“保存版本”虚线**：`.context-add-tag` 改为实线细边框，和整体控件一致。
10. **编辑模式重置**：EditorPane 原先在每次 note 加载 effect 里强制 `setMode(user.prefs.defaultNoteFormat)`。删除该重置；模式选择持久化到 `localStorage['nh-editor-mode']`，切笔记/返回后恢复。
11. **聚焦模式**：移除右上角悬浮 `.focus-exit`；编辑器底栏聚焦按钮根据 `focusMode` 切换为“退出聚焦”，点击即可退出。
12. **Markdown 模式冗余**：删除顶部“Markdown 源码模式 · 所有更改都会自动保存”提示条和 `.source-footer`，只保留 `.editor-footbar`。
13. **空间模型**：个人空间和团队空间都可以创建多个。个人空间私有、可重命名、不可邀请；删除时必须保证账户至少保留一个空间。团队空间支持成员/角色/邀请/审计。设置页改名为“空间”，新增空间概览、切换、个人/团队说明；创建弹窗可选择个人/团队，管理入口管理当前空间。
- **空间命名只输入一个字**：根因是 Modal 的焦点管理 effect 依赖每次渲染都变化的 `onClose`；每次 keystroke 都重新聚焦弹窗关闭按钮。现改为只依赖 `open`，保存最新 onClose ref，并优先聚焦输入/文本域。同时修复分享/上传窗口被父组件重渲染打断的闪烁。
14. **菜单宽度再收敛**：普通菜单从 220px 降到 **180px**（通知中心 320 面板例外）；Dropdown 用真实触发按钮定位，工作区/用户菜单 x=10。（第六轮改为内容自适应，见下方。）
15. **Banner/Toast 对齐**：统一为 16px 图标列 + 文本列 + 固定关闭列的网格；图标与首行文字顶部对齐，文本 `min-width:0`。安全页提示与“端到端加密”标题间距通过 `.banner + .settings-section` 统一为 30px。
16. **账户排版**：显示名称、邮箱、保存按钮放入同一个 `profile-fields` 列；输入与保存按钮均 36px，头像圆形。
17. **头像/logo/浏览器图标**：头像改圆形白字；Logo 改为几何 `N.` 标记 + `360note` 文字；favicon/PWA/apple-touch 由同一 SVG 源生成；favicon URL 添加 `?v=5` 缓存失效。（第六轮改为默认文字标识，折叠时才显示 `N.`。）
18. **深色表面**：`--ink-900/950` 由深蓝海军色改为暖炭色，toast/代码块不再与淡黄纸面形成冷暖冲突。
19. **Modal 焦点与闪烁**：`Modal` 的焦点管理 effect 依赖每次父组件渲染都会变化的 `onClose`，导致空间命名弹窗等每输入一个字符就重新聚焦关闭按钮；分享/上传父组件重渲染时也会闪烁。改为 `onCloseRef` + 只依赖 `open`，优先聚焦输入/文本域。
20. **个人空间创建**：后端 `POST /api/workspaces` 接受 `kind=personal|team`；设置页创建弹窗可选择类型；个人空间可创建多个，删除时账户至少保留一个空间。
21. **账户菜单去重**：用户菜单只保留退出登录，账户/外观/安全统一由设置导航进入。
22. **移动端底部栏**：快速栏改为四等分 grid（笔记/搜索/收藏/设置），移除底部重复新建；顶部新建按钮与桌面共用 `.new-note-btn` 样式。（第七轮已移除底部快速栏。）
23. **移动端去重**：底部快速栏移除 `.mobile-quick-new`；新建只保留顶部 `.new-note-btn`，与桌面同一套白底细边框/蓝图标样式。快速栏为四等分，第一项改用 FileText 图标，避免与新建图标相同。（第七轮已移除底部快速栏。）
24. **分享页增强**：公开页增加复制链接按钮；打印样式与元信息已在 0.1.5 前完成。
25. **Demo 账号**：当前演示账户由 `scripts/provision-accounts.mjs` 创建，包含中英文、Markdown/富文本、表格、图片、附件、标签、文件夹、评论、版本、分享、回收站、第二个人空间、团队空间和一份备份；密码与恢复密钥保存在服务器 `/root/360note-credentials.txt`，不写入仓库。
26. **打印**：分享页新增专用 `@media print`，隐藏评论、目录、按钮、分享品牌；打印元信息包含发布、更新、打印时间，格式 `yyyy年MM月dd日 HH:mm`；正文/代码/表格使用浅色打印样式。（第六轮改为“更新相对时间 + 发布/打印完整时间”。）

### 验证

- typecheck、server 14 + web 3 tests、build 通过；`/health` 0.1.5。
- PDF：`pdfinfo` A4、827×1170px 首屏，10.5pt 正文；`pdftoppm` 无字体溢出。
- 表格：插入表格后出现上下文栏，行菜单可添加/删除；截图确认。
- 附件：上传 1 个附件→信息面板 1 项→两次点击删除→0 项。
- 分享：创建分享后对话框显示“访客看到最新版本”提示；分享页读取最新正文。
- 模式：切换富文本后刷新回到编辑仍为富文本；Markdown 模式无提示条/第二个 footer。
- 菜单/头像/空间/品牌均按上述尺寸验证；测试临时笔记、附件、分享、会话已清理。

### 版本

- v0.1.5；DESIGN_SYSTEM 0.8、QUALITY、CHANGELOG 同步。


---

## 2026-11-08 · 第六轮移动端、注册、分享、Wiki 与安全审计

### 根因与修复

1. **移动端侧栏阴影**：`.sidebar` 在 `responsive.css` 的移动端媒体查询里仍有 `box-shadow: var(--shadow-lg)`；删除后实测 `box-shadow: none`。
2. **菜单图标位置与重复**：移动端展开按钮原先在列表操作区，使用与设置相同的滑块图标。移到搜索框左侧，改为 `PanelLeftOpen`（面板展开语义），设置仍用 `SlidersHorizontal`；实测按钮 x=14、搜索框 x=47。
3. **“我的空间”点击无效（关键 bug）**：空间切换菜单能打开，但被移动端侧栏盖住。`--z-dropdown` 原为 40，移动端侧栏为 60，Playwright 报“回收站拦截点击”。把 `--z-dropdown` 提升到 70（Modal 80、Toast 100），菜单即可点击；实测切换到“产品团队”成功后侧栏关闭，重新打开切换回“演示空间”。
4. **文件夹/标签间距过大**：侧栏树使用 `flex:1` 吃掉剩余高度。改为 `flex:0 1 auto; max-height:38vh`，标签区紧跟在文件夹后，同时保留滚动能力。
5. **账户菜单**：整行用户信息不再是触发器；只有右侧“…”按钮打开“退出登录”。菜单宽度由固定 180/210px 改为内容自适应（140–360px），退出菜单实测 140px；笔记更多菜单 161.6px。全宽空间触发器左对齐，“…”触发器右对齐。
6. **Logo**：默认为 `360note.`（深色文字 + 蓝色句点），不再默认显示几何 N 标记；折叠侧栏 56px 时才显示 `N.`。修复登录/注册/分享顶栏链接继承全局蓝色导致整词变蓝的问题；这些顶栏现在显式继承深色文字。（第七轮改为便签 mark + wordmark。）
7. **Wiki 链接**：
   - 旧 demo 内容被 Turndown 转义成 `\[\[...\]\]`，导致只显示字面量、不能点击；已迁移为 `[[...]]`。
   - 编辑器 decoration 现在隐藏 `[[`、`]]` 与别名前缀，只显示标题；默认普通单击跳转（不再要求 ⌘/Ctrl）。
   - 目标不在当前过滤列表时，`onWikiOpen` 通过 `/api/search?workspaceId=...&q=标题` 精确解析，找不到才提示。
   - 分享页/版本预览的 `wikiLinkify` 仍显示纯标题。
8. **本地摘要**：删除 `/api/ai/local-summary` 路由、SummaryDialog 的本地生成分支、命令面板入口和“本地摘要仍可用”的设置文案；只在 `instance.aiEnabled` 时显示“生成摘要”。
9. **冲突副本进入历史**：新增 `addConflictVersion` 服务与 `POST /api/notes/:id/conflicts`；客户端冲突时把本地内容写入 `note_versions(reason='conflict')`，编辑器打开历史面板。原来 11 条 `标题（冲突副本 时间）` 笔记已迁移到 `note_versions`，`notes` 中冲突副本为 0；新增幂等迁移 `002_conflict_history.sql` 供其他实例升级。历史 UI 标签改为“冲突副本”，不显示版本号。
10. **打印时间**：分享页更新信息改为 `formatRelative`（如“大约 1 小时前”）；打印元信息保留完整发布/打印时间。
11. **注册页排版**：根因是 `.auth-form` 只有 `gap` 却没有 `display:flex`，字段实际没有间距。补 `display:flex; flex-direction:column; gap:17px`；注册页使用 560px 卡片与 2×2 字段网格，移动端单列；首次聚焦/错误/按钮间距恢复。
12. **分享页排版**：元数据分“作者/发布/更新 + 右侧操作”两组；评论表单卡片化；附件使用图标列表；页脚去掉“由 360note 发布”重复品牌；顶栏 CTA 使用次级按钮；移动端 390px 无横向溢出。
13. **HTML 表格与摘要清理**：5 篇 demo 笔记的 HTML 表格转为 GFM Markdown；`excerpt()` 先移除 HTML 再走 Markdown 清理，避免 `<table style=` 泄漏；`markdownToPlainText` 移除表格分隔行和任务复选框；回填全部 27 篇笔记摘要。
14. **样式审计**：Playwright 扫描 1440×960 与 390×844 的登录、注册、分享、应用首页、账户、外观、移动首页/分享页，无 <13px 可见文字、无横向溢出；`font-size` 的 em 写法加 `max(13px, …)` 下限。
15. **安全修复与审计**：
    - 反向链接查询增加 `n.workspace_id = $3`，阻止跨工作区标题碰撞泄漏。
    - 个人空间禁止创建邀请（服务端 403）。
    - 导入 zip 在解压前检查条目声明大小，防 zip 炸弹。
    - 公开分享评论/编辑分别限流 20/10min、30/10min。
    - API token scopes 只接受 `notes:read` / `notes:write`。
    - 通知未读数改为独立 count，不再只数最近 50 条。
    - Nginx 只转发 `X-Forwarded-For: $remote_addr`，避免伪造代理链；登录/注册 `next` 拒绝 `//` 与反斜杠跳转。
    - 回收站中的笔记不能新建分享；公开分享正文、编辑、评论和附件端点都显式排除 `trashed_at` 笔记。
    - 实测 note/folder/attachment IDOR 均 404、`/api/admin/stats` 403、无 CSRF 头 403、XSS 载荷被 DOMPurify 清除、`../../evil.txt` 存储为 `evil.txt`、只读 token 写入 403、`next=//example.com` 登录后停留 `/app`。
    - `npm audit --omit=dev` 仍有 5 个 moderate（archiver/minimatch）；升级 archiver@8 曾在生产失败，暂不升级，记录在 QUALITY 3.4。

### 验证

- `npm run typecheck` 通过；`npm test` server 14 + web 3 通过；`npm run build` 通过。
- 部署：rsync `apps/web/dist` 与 `apps/server/dist` 到 `/opt/360note`，更新 Nginx 配置，`systemctl restart 360note`；`/health` 0.1.5。
- Playwright 关键结果：Wiki 5 个链接、普通单击跳转成功；冲突历史含 v3 `conflict`；笔记列表无“冲突副本”；更多菜单无“生成摘要”；移动端无阴影、四项快速栏、空间切换成功、账户菜单仅“…”可开；打印元信息含“打印于”和相对更新；注册 560px/2×2；样式扫描 0 个 <13px。（第七轮移除底部快速栏。）
- 清理：测试临时笔记/附件/分享/token 已删除；15 个 HeadlessChrome 会话与 2 条未读测试安全通知已删除；admin/demo 未读均为 0。

### 待办 / 已知风险

- archiver 5 个 moderate 暂不升级；如需升级必须 staging 验证导出/备份。
- PDF 导出依赖 Chromium `--no-sandbox`（容器环境）；输入 HTML 已 sanitize，但仍是已知攻击面，后续可加独立低权限 worker。
- 无实时协作/CRDT；冲突以历史快照恢复。

### 版本

- v0.1.5（同日第六轮补丁）；DESIGN_SYSTEM 0.9、QUALITY、CHANGELOG、DEMO、ARCHITECTURE、FEATURES 同步；新增 ADR-009。


---

## 2026-11-08 · 第七轮品牌、空间菜单与移动导航

### 用户反馈

- Logo 反复修改仍不满意；用户给出“手写便签 + 笔”的参考，要求类似的方向。
- 点击“空间”后下拉菜单对齐不正确。
- 移动端底部快速栏没有必要：搜索在列表顶部，收藏/设置/空间在侧栏抽屉里；应移除。
- 设置页需要针对移动端优化访问深度；继续参考优秀开源项目的移动/桌面布局、菜单和功能，保持整体一致。

### 实现

1. **新品牌 mark**：`Logo.tsx` 改为暖墨色圆角底 + 米色便签（三条手写墨迹）+ 金色钢笔。默认完整显示 mark + `360note.` wordmark；折叠侧栏只显示 mark。favicon.svg、favicon.png/.ico、PWA 192/512、maskable、apple-touch 全部由同一 SVG 重新生成；`index.html` 缓存版本更新为 `?v=6`。之前“纯文字标识/N. 标记”的决定被本轮取代。
2. **空间菜单对齐**：`Dropdown` 新增 `width="trigger"`；空间切换菜单使用触发器实际宽度。桌面菜单 229px、移动端 237px，左右边缘与空间切换器完全对齐；其他普通菜单仍为内容自适应 140–360px，账户菜单 140px。
3. **移除移动端底部快速栏**：删除 `.mobile-quickbar` JSX、CSS 与 print 选择器；列表底部 padding 从 86px 降为 `20px + safe-area`。移动端搜索在列表顶部，收藏/设置/空间在侧栏抽屉；新建只在搜索框右侧出现一次。
4. **移动设置访问深度**：
   - 设置导航在 ≤760px 改为 3×3 网格（管理员 10 项时自动 4 行），9 个分区一屏、一触达，不再三组换行。
   - 设置分区切换保留 `location.state.from`；从笔记进入设置后，“返回笔记”回到原笔记 URI，而不是无条件回列表。
   - 移动端设置页隐藏重复的右上“返回笔记”文字按钮，只保留左上返回箭头。
   - 设置内容独立滚动，导航不被内容滚走；内容底部 padding 使用 safe-area。
5. **一致性清理**：空间/账户/标签菜单宽度规则统一；账户菜单仍只由右侧“…”触发；移动端不再有与顶部搜索/抽屉重复的底栏；设置页的移动端标题、返回、导航层级与桌面同一套 token。

### 参考与判断

- 移动端采用 Trilium/Joplin/Standard Notes 的“抽屉 + 列表/编辑器单屏栈”结构，而不是把桌面四宫格做成底栏。
- 设置页采用 Notion/iOS 设置的“扁平一屏分区”，所有分区一触达；返回保留来源上下文，减少“从笔记进设置后回不到笔记”的深度损失。
- 空间菜单采用 Notion/Linear 的空间切换器模式：全宽触发器与菜单同宽，避免 140px 小浮层悬在宽按钮下方。

### 验证

- Playwright 390×844：`.mobile-quickbar` 数量 0；列表底部 padding 20px；设置导航 9 项、3 列 149px 高（单项 40px）、无重复返回按钮；空间菜单 237px = 触发器 237px；侧栏无阴影；logo mark 数量 1。
- 桌面 1440×960：空间菜单 229px = 触发器 229px；从笔记进入设置后返回 URL 恢复 `/app/note/caac...`。
- 登录页：新 mark + wordmark 显示正常，文本仍 ≥13px。
- typecheck/build 通过；生产 `/health` 0.1.5。
- 清理：删除测试中误建的空“未命名笔记”；demo 仍为 10 篇活跃笔记 + 1 篇回收站笔记。

### 版本

- v0.1.5（第七轮补丁）；DESIGN_SYSTEM 1.0、QUALITY、CHANGELOG、DEMO、FEATURES 同步；新增 ADR-010（移动端抽屉与设置扁平导航）。

## 2026-11-08 生产上线状态

- 生产路径 `/opt/360note`，服务 `360note.service`，环境 `/etc/360note/360note.env`，数据 `/var/lib/360note`。
- Node 22 位于 `/opt/node22/bin/node`；Nginx 两个 vhost 共用 `127.0.0.1:8787`。
- 管理员与演示账户凭据保存在服务器 `/root/360note-credentials.txt`（0600），不进入 Git。
- 演示数据由 `scripts/provision-accounts.mjs` 通过真实 API 创建，覆盖中英文、附件、分享、评论、版本与团队空间。
- 安全回归：`tests/manual/security-audit.mjs`，当前 54/54 通过。
- SMTP 使用 `eu1.workspace.org:465`（noreply@360note.com）；测试邮件只发送到操作者明确提供的地址。
- 域名语言由 `domainLocale()` 固定，不依赖 localStorage 或用户偏好。
- 空间图标/颜色存储在 `workspaces.icon` / `workspaces.color`；编辑模式存储在 `nh-editor-mode:<noteId>`。

## 2026-11-09 细节回归

- 修复保存/恢复笔记时 PATCH 返回体缺失聚合字段（tags、attachmentCount）导致客户端标签丢失；服务端现在重新读取 SUMMARY_SELECT 行。
- 侧栏收起时只显示图标（`brand-icon`），完整 wordmark 不再溢出 56px 侧栏。
- 移动端通知按钮使用独立 `sidebar-icon-btn`，不再被 `.sidebar-collapse` 的移动端隐藏规则影响。
- 公开分享页任务列表保留 checkbox 并设置 `data-type=taskList`，与编辑器一致。
- 生产安全审计扩展为 65 项，当前 65/65 通过。

## 2026-11-09 任务恢复、备份校验与邀请身份

- `jobs.ts` 增加 `claimJob()`：`UPDATE ... WHERE status='queued'` 原子领取；重复 `runJob` 只执行一次。
- `recoverInterruptedJobs()` 在每次启动迁移后运行，把遗留 `queued/running` 标记为 error，错误文案固定为“服务重启导致任务中断，请重新执行”；`done` 不受影响。
- 备份：`005_backup_job_id.sql` 增加 `backups.job_id` 唯一索引；`createBackup` 先按 `job_id + workspace_id` 返回已有记录，写入后 `readBackup` + `previewBackup` 核对 workspace/notes/attachments，不一致删除文件并失败。自动备份复用该路径。
- 邀请：`006_invitation_unique.sql` 先撤销同空间/邮箱的重复 pending，再建部分唯一索引；POST 捕获 23505 返回 409。接受/拒绝/列表改为“已知 invitee 用用户 ID，未知用邮箱”，改邮箱不丢邀请，旧邮箱新账号也不能继承。
- 注册：新增可选 `BOOTSTRAP_ADMIN_EMAIL`，首个用户注册前校验邮箱；advisory lock 继续保证只有一个 admin。
- 离线：数据设置新增 IndexedDB 明文说明与清除按钮；启动时调用 `navigator.storage.persist()`。普通登出保留同账号缓存，切换账号清旧缓存，显式登出清除。
- UI：面包屑首项改为空间名；搜索空状态增加清除搜索/新建笔记；分享对话框显示版本与更新时间；侧栏操作 24px、移动 toast 18px、标题占位非斜体；文件夹菜单创建子文件夹；主题预览改 CSS 变体。
- 测试脚本：`tests/integration/{postgres-api,jobs-recovery,backup-restore-drill}.mjs`、`tests/e2e/core.spec.ts`、`tests/manual/ui-regression.mjs`。
- 生产验证：迁移 005/006 已执行；security-audit 65/65；并发/首次管理员/备份限制/缓存隔离/Playwright/UI 全部通过；两域名 HTTP 200。


## 2026-11-09 · v0.1.7 门面与细节

- 侧栏 `.sidebar-library` 成为文件夹+标签的唯一滚动容器；`.sidebar-tree`/`.tag-scroll` 取消各自 max-height，避免两者都只剩两三行。
- 首页删除 `.landing-float`；demo 重做为真实三栏：官方 wordmark、空间切换、导航、文件夹/标签、搜索、新建、笔记摘要/日期/tag、编辑器 breadcrumb + Saved。
- 外观主题预览改为三栏缩略图，用 `--pv-*` 变量声明 light/dark/system 三套颜色；system 用 50% 分割；宽栏预览 100%、窄栏 72%。
- `seed.ts` 只返回 1 篇欢迎笔记，Markdown 表格与快捷键并入；删除设计说明笔记。集成测试断言新账号只有 1 篇且无设计内容。
- 邮件模板：`renderMailLayout` 导出供预览；r=10/8/6；暖纸 #f8f6f1、surface #fffefa、绿 #157a52、文字 #181a1f/#44443f；logo 使用 `/img/360note-wordmark.png` / `/img/360biji-wordmark.png`（rsvg-convert 生成）。

## 2026-11-09 · v0.1.8 空状态居中

- 笔记列表空状态操作组此前是 `display:flex` 但未设置 `justify-content`，按钮靠左；改为 `.list-empty-actions` 居中并允许换行。
- `.editor-empty-actions`、`.empty-actions` 同样补 `justify-content:center; flex-wrap:wrap`。
- 新增 `tests/manual/centering-regression.mjs`，测量容器中心与操作组/按钮中心，覆盖桌面/移动端空文件夹、搜索空状态、空编辑器和公开分享失效页。

## 2026-11-09 · v0.1.9 移动端分享列表与短链接

- 分享 token 改为 `randomToken(12)`：16 个 base64url 字符、96 位熵；旧 token 按 hash 查询不受影响。
- `ShareDialog` 已有分享项改为 `.share-item` 卡片：30px 链接图标、权限/密码行、三行 meta（创建/到期/浏览量），移动端操作按钮独占一行。
- 移动端同类修复：团队成员行操作下移、邀请表单纵向全宽、审计日志改为纵向四行。
- 安全审计新增“分享 token 为紧凑 96 位形式”，总数 66。

## 2026-11-09 · v0.1.10 编辑器反馈与上传

- 顶部 `.banner` 从 grid 改 flex：`.banner-body` 伸展、`.banner-actions` 右对齐，关闭按钮 `.banner-close` 永远最后；EditorPane 的冲突/草稿/保存失败/回收站/外部更新/语音提示统一。
- Toast 改为 `--surface-raised` + 8px 圆角 + 彩色图标块，去掉独立深色皮肤。
- 图片上传：`TipTapEditor` 新增 `UploadPlaceholder` atom 节点（进度/失败/重试/移除）；XHR 上传进度；`htmlToMarkdown` 移除占位节点，避免写进正文；HEIC/HEIF 与超限在上传前拒绝。
- 新笔记：store `freshNoteId` 让编辑器首次打开为空标题并聚焦；`untitledNoteTitle()` 用 14 位时间戳生成 fallback，服务端空标题也使用带时间戳的 fallback。
- 公开分享页移动端 `.share-action-copy/.share-action-print { display:none }`；已有分享到期+浏览同行。
- 761–900px 设置导航 4 列网格，消除 768px 横向滚动。

- 已有分享最终布局：`.share-item-top` 内 URL 为主文本（省略号 + title）、右侧 `.share-item-actions` 复制/删除；`.share-item-meta` 依次为权限标签、创建时间、到期+浏览同行。

## 2026-11-09 · v0.1.11 分享清理与磨砂头部

- 新增 `DELETE /api/shares/:id/permanent`，仅允许删除已撤销分享；ShareDialog 撤销行显示“删除记录”。
- 移动端 `.modal` 去掉 bottom radius 0，统一 `--radius-lg`。
- `.public-header` / `.page-topbar` 使用 `color-mix(..., 68%, transparent)` + `backdrop-filter: blur(18px) saturate(1.2)` + 轻阴影；设置页 topbar 改为 absolute overlay，settings-nav/content 加 header 高度内边距，内容可从 header 下穿过。
- `.public-header-cta { margin-left:auto }`，移动端 CTA 右对齐。
- 空间概览用 `.space-overview-row` 等类：图标顶部对齐、类型图标紧跟名称、切换按钮右侧；`.field-icon` 宽 64px。

## 2026-11-09 · v0.1.12 分享页去噪

- “安全分享”只是重复的安全口号，不提供状态或操作；移除该标签和 `.public-header-meta`，header 保留品牌 + 创建账户 CTA。

## 2026-11-09 · v0.1.14 站点页头统一与按钮悬停

- 绿色按钮文字消失根因：`<Link class="btn btn-primary">` 上 `.btn-primary` 只设基础 color，`a:hover` 优先级更高，把文字改成深绿。修复：`.btn-primary:hover`/`.btn-danger:hover` 显式设置颜色，并加 dark 覆盖。
- 新增 `components/SiteHeader.tsx`、`SiteFooter.tsx`，首页/About/Legal 共用；新增 `/about` React 页面，`about.html` 仅保留 meta refresh 到 `/about`。
- 公开联系邮箱统一为 `contact@360note.com`（页脚、关于、恢复账户、隐私政策）。

## 2026-11-09 · v0.1.15 移动端工具栏与内容刷新

- 移动端 `.editor-toolbar` 改回单行 `flex-wrap:nowrap; overflow-x:auto`；正文类型按钮显示 `¶`，避免 “Paragraph” 挤走更多格式 “…” 。
- 删除 mobile banner 的 `actions width:100%` 规则；`.banner-actions` 保持在右侧，关闭按钮不再掉到下一行。
- `openNote` 不再只是按 id 早退：比较最新服务端 note 的 version/title/contentMd，有变化则写回并 bump `reloadTick`；EditorPane 的 reload effect 更新编辑器正文。解决列表更新但内容页旧的问题。

## 2026-11-09 · v0.1.16 图片缩略图

- 服务端引入 `sharp`，`lib/thumbnails.ts` 生成最长边 960px、quality 72 的 WebP；上传后台生成，`?thumb=1` 请求缺图时懒生成。
- 原图仍存原路径，缩略图存 `<key>.thumb.nh`；`deleteAttachment` 同步删缩略图。
- 编辑器 `OptimizedImage` 渲染 `src=...?thumb=1` + `data-original-src` + lazy/async；`htmlToMarkdown` 恢复原图 URL，Markdown 不写入缩略图。
- 公开分享 `renderMarkdown` 同样改写 img；点击缩略图通过 `nh:open-image` 打开全局 `ImageLightbox`，仅此时加载原图。

## 2026-11-09 · v0.1.17 移动端信息抽屉

- context panel max1240: `width:min(350px,86vw)`, left radius 12px, scrim `rgba(7,10,21,.12)` + blur(3px)；删除 max760 `width:100%` 覆盖，左侧留约 55px 模糊笔记。
- `resolveConflict` 不再 `contextOpen:true`；冲突只显示提示条，用户点“查看历史版本”才打开。

## 2026-11-09 · v0.1.18 右侧抽屉与左侧统一

- 修正 v0.1.17 的视觉不一致：去掉 context panel 圆角/阴影；移动端 transform translateX(102%) + 260ms 过渡，关闭时 visibility hidden；z 60/59。
- 遮罩统一 `rgba(5,8,21,.42)` + blur(2px)。
- AppPage 在 note 存在时始终挂载 scrim/panel，通过 `.is-open` 切换；桌面关闭用 display:none。

## 2026-11-09 · v0.1.19 移动端设置导航单行

- max760 `.settings-nav` 从 3 列 grid 改为 flex nowrap + overflow-x auto；`settings-nav-group` 不再 display:contents；隐藏滚动条；删除 max360 两列覆盖。

## 2026-11-09 · v0.1.20 移动端工具栏完整滚动

- EditorToolbar 移除 isMobile 折叠分支：所有格式按钮进入同一行；删除移动端“更多格式”Dropdown。
- 移动端 `.tool-btn` 30→34px；`.editor-toolbar` nowrap + overflow-x auto。
- 清除格式固定在末尾，`RemoveFormatting` 图标，`.tool-btn-danger` 使用 `--red`/`--red-soft`。

## 2026-11-09 · v0.1.21 稳定性、历史折叠、标签与管理员

- 服务端 `updateNote` 仅 title/contentMd 变化时 bump version；favorite/pin/folder/tags 不消耗版本，避免编辑中被元数据更新打成 409。
- 客户端 EditorPane reload effect 在有 dirty 内容时不再覆盖；移除 externalReload banner 和自动合并 toast；openNote 比较 version/title/content 后 bump reloadTick。
- 桌面 info panel 与移动端统一为 fixed right drawer；focus mode 在移动端菜单/命令面板隐藏。
- 历史版本改为 `.version-accordion` 折叠，预览内联；自动快照 5 分钟阈值仍由 `snapshotVersion` 控制，最多 60 条。
- 顶部 share 改 icon-btn + `.share-active` 绿色；新增 EditorTagBar，标签使用 `.tag-token`/`.tag-hash`；Sidebar/ContextPanel 标签图标统一为字面 `#`。
- Admin stats 增加运行状态；users 增加聚合计数、角色修改、强制退会话；新增 docs/ADMIN.md。

## 2026-11-09 · 测试邮件事故与红线

- 事故：security-audit 使用 `@invalid.local` 注册临时用户，注册后的欢迎邮件/邮箱变更邮件进入生产 SMTP，向不存在的地址发送了测试邮件。
- 修复：`mailer.ts` 新增 `isReservedMailAddress()`，在 SMTP 前拦截 `.invalid`/`.test`/`.example`/`.invalid.local`/`localhost` 等保留域名；新增 `mailer.test.ts`。
- 红线写入 `tests/manual/README.md`、`docs/QUALITY.md`、`docs/OPERATIONS.md`：测试只使用保留域名，真实投递只允许 access@126.com 或操作者明确提供的地址。

## 2026-11-10 · v0.1.26 响应式、刷新与整站备份

- `note-title-input` 增加 ResizeObserver 重算高度，解决收窄窗口第二行被截断。
- App 增加路由切换滚动复位（settings-content/window）与 focus/visibility 自动刷新列表/文件夹/标签。
- 移动端 `.editor-toolbar` 加 `overflow-y:hidden; touch-action:pan-x` 禁止上下滑动。
- 备份/导出扩展名改为 `.3nb`；旧 `.nhbackup` 仍兼容。
- 新增 `instance_backups` 迁移 009、`instance-backups.ts`（pg_dump + 加密附件），admin 9 个 API；概览卡片可设置自动频率/保留数。实例管理分四栏 tabs。
- 语音输入依赖 Web Speech API（Chrome/Edge/Safari），OCR 依赖 tesseract(chi_sim+eng)+pdftotext，本机均可用。

## 2026-11-10 · v0.1.27 对象存储附件

- 附件 `storage_key` 是唯一路由依据：本机相对路径或 `s3:attachments/...`；外部链接固定 `/api/attachments/:id/content`。
- `saveAttachment()` 返回实际 key，上传/导入/恢复/缩略图必须使用返回值，否则新附件记录会指向错误位置。
- 启用迁移：先上传（同路径同大小跳过）再更新 DB；停用：先取回校验再更新 DB，全部成功后才切标志。迁移锁期间新上传留在本机，结束后补迁。
- 有远端附件时禁止改 endpoint/bucket/prefix/access key/secret；必须停用取回。
- 整站备份会把远端附件原始加密对象写入归档，避免备份缺附件。
- 验证脚本 `tests/manual/object-storage-e2e.mjs`，使用 s3rver 与临时数据库。

## 2026-11-10 · v0.1.28 存储管理归位

- 实例级对象存储/备份副本只在 **实例管理 → 存储管理**，普通用户不可见；用户数据导出仍是自助。
- 图片上传接口同步生成缩略图再返回；`thumbnails.ts` 增加 64MB 内存缓存，解决上传后首屏不显示。
- 附件 URL 始终是站点域名的 `/api/attachments/:id/content`，S3 只是后端存储；不要用 URL 域名判断文件位置。
- 编辑器标签栏底部线改为标签栏自身 border-top + margin-top 26px；分享页附件区去掉全宽分割线。

### v0.1.28 补充

- 启用迁移成功后会校验远端并自动清理本机原件/缩略图；历史已迁移附件可在存储管理点“清理本机副本”。
- 生产清理结果：本机附件 0 文件/0 字节，远端 22 对象，15 条附件全部 s3。

## 2026-11-10 · v0.1.29 移动列表与分享页

- 触屏笔记列表不再用 hover 显示快捷操作（首次点击会被 hover 状态吃掉）；快捷操作常驻 0.55 透明度。
- 移动端 `.note-item + .note-item::before` 提供 1px 分割线。
- 分享页正文后新增 `.public-article-divider`（26px），附件在分割线后且无独立 border，footer 不再重复画线。
- 管理员公开链接改 flex 整行显示，避免固定 grid 窄列把 URL 压成 4px。

## 2026-11-10 · v0.1.30 按钮统一

- 所有非 ghost 的 `.btn` 变体都有 1px 边框；危险按钮增加阴影，深色主题使用深色文字。
- `.btn-danger-ghost` 也有淡红边框，不再是完全无边框的红色文字。
- 对象存储身份校验包含 region；改 region 需先停用并取回附件。
- 整站备份在本地附件清理后仍能包含远端附件（生产 36 个附件条目验证）。

## 2026-11-10 · v0.1.31 表格与评论

- `/api/admin/shares` 支持 limit/offset/total，管理端每页 50 条。
- 公开链接表格列为链接/用户/权限/类型/过期时间/次数；链接本身可点击，不再有“打开”列。
- 删除评论：作者删自己的；笔记作者可删匿名访客评论；其他协作者 403。
- 笔记页“设置”入口移到用户“…”菜单，退出登录之上。

## 2026-11-10 · v0.1.32 评论/通知/模板/备份运维

- `comments.ip` 迁移 011；`templates` 迁移 012。
- 管理端“公开评论”只列 `user_id IS NULL` 的访客评论，显示 IP；管理员删除不触碰私有评论。
- 用户“评论管理”接口 `/api/comments/manage`：笔记作者看全部评论，普通用户看自己发表的。
- 通知 API 支持分页与 total；已读后必须回读服务端 unread，避免绿点残留。
- 图片说明存 Markdown image title；分享/打印用 `figure.prose-figure`，未填写不占空间。
- 模板变量渲染在客户端；自定义模板标题不能被 fresh note 清空，`isAutoNoteTitle` 只清空“未命名笔记”类标题。
- 工作区备份 zipPath 改为 `attachments/<sha256>.bin`，同内容附件只存一份；旧备份仍兼容。
- 对象存储浏览/校验/下载/工作区备份恢复副本；整站备份演练手动/自动；链式增量暂未上线。

## 2026-11-10 · v0.1.33 分享列表压缩

- “已有分享”meta 合并为单行 flex-wrap：权限 badge、密码/撤销、创建时间、过期时间、浏览次数。
- 只读权限改用 BookOpen 图标；浏览次数保留 Eye，避免图标语义冲突。

## 2026-11-10 · v0.1.34 安装引导与图标

- PWA 引导只在移动端 `/app`、非 standalone、非内嵌浏览器出现；localStorage `nh-pwa-install-v1` 一次后永久不再提示。
- iOS Safari 用分享说明；Android Chromium 用 beforeinstallprompt；未捕获事件的其他浏览器不打扰。
- 图标审计：模式切换 M↓/Aa、启用账号 UserCheck、重命名 Pencil、撤销 Link2Off。
- 移动端收藏/置顶为独立 26px 按钮，无渐变遮罩；meta 预留 62px。

## 2026-11-10 · v0.1.35 移动端细节

- PWA iOS 指引四步带图标；移动端主题三列、图标 11px。
- `applyUserExperience` 在登录/恢复后应用账户主题；`initializeTheme` 优先读取账户缓存；`storeTheme` 同步更新缓存。
- 设置移动端导航点击后居中 active 标签。
- 移动侧栏宽 min(86vw,316px)，加边框/阴影；桌面折叠空间菜单自适应宽度并换行。

## 2026-11-10 · v0.1.36 提示与侧栏

- PWA iOS 提示改回单行，仅 SquarePlus 图标；不要四步列表。
- 移动侧栏去掉 box-shadow，保留右边框；导航图标 18px、操作图标 16px。

## 2026-11-10 · v0.1.37 安装提示与空间菜单

- iOS PWA 提示保留 More/Share/Add 三个内联图标，单段文字，不拆行。
- 空间菜单展开右对齐（align=end, width=trigger），收起左对齐（align=start, auto）。
- 设计文档已从“全宽触发器统一左对齐”改为上述规则。

- PwaNotice 正文增加 24px 左偏移，与图标后的标题文字对齐；安装/更新提示共享该规则。

## 2026-11-13 · SEO 主动提交

- 新增 IndexNow key 文件与 `scripts/indexnow.mjs`；`npm run seo:indexnow` 提交两域公开页。
- 2026-11-13 首次提交 360note.com / 360biji.com 的 /、/about、/privacy、/terms，返回 202。
- Google Search Console、Baidu、360 仍需账号验证，无法无权限代提交；私有页面与分享页不提交。

## 2026-11-13 · v0.2.5 站点代码与百度验证

- 实例管理→站点：编辑 `<head>` 代码；仅公开页注入；默认含百度验证 meta；审计记录。
- 服务端注入按请求读取设置；CSP 自动加入内联脚本 sha256 与外部脚本来源。
- nginx 改为 `try_files $uri @node`，HTML 由 Node 输出；移除 nginx 级 CSP，由 Node 统一设置。
- PWA：navigateFallback 关闭，导航 NetworkFirst，预缓存排除 index.html，离线回退 offline.html。

## 2026-11-13 · v0.2.4 移除冗余参考入口

- 已在编辑区/参考区的笔记不再显示“作为参考打开”（不是禁用），只保留收藏/置顶。

## 2026-11-13 · v0.2.3 空状态交互清理

- 无打开笔记时空状态不显示“作为参考打开”与状态图标；依赖当前笔记的操作只在 showEditor 时渲染。
- 分屏持久化后落到 /app 不会闪现参考图标。

## 2026-11-13 · v0.2.2 分屏状态标识统一

- 列表右上角状态图标：参考绿色书本、当前编辑黄色铅笔；去掉左侧边框。
- 两栏徽标均在各自最左侧、同尺寸图标；当前编辑=铅笔，参考=书本。
- 分屏内编辑栏左内边距 12px 与参考栏对齐；分屏关闭不显示状态图标。

## 2026-11-13 · v0.2.1 分屏交互修复

- 分屏时列表仍可选笔记到编辑区；当前栏黄色“当前编辑”，参考栏蓝色“参考”。
- 更换参考打开最近笔记选择器（可搜索），移除死按钮；列表悬停“作为参考打开”可直接创建/替换参考。
- 分屏内隐藏面包屑；后台子导航短标签、表格固定列宽/省略号，内容/审计明确当前页筛选。

## 2026-11-13 · v0.2.0 后台分页与桌面分屏

- 实例管理拆为 7 个子路由：概览/用户/内容/存储/备份/审计/AI，按页加载；公开内容合并链接+评论，用户与访问合并用户+IP。
- 后台表格固定列宽+省略号，窄屏横向滚动；审计/内容/用户补筛选/CSV。
- 桌面分屏参考 ≥1280px；自动收侧栏；当前栏编辑、另一栏只读；点击切换；每篇笔记唯一；窄屏关闭未聚焦栏；状态持久化。

## 2026-11-12 · v0.1.60 笔记排版与打印修复

- 设置导航短标签“外观”/Appearance，语言入口保留；导航项单行。
- 分隔线与标题间距收紧；打印元信息线到正文收紧；代码块打印浅色换行；打印隐藏标签栏。
- 窄屏表格横向滚动（560px 最小宽度），打印恢复 100% 宽度、重复表头、行不跨页。
- 混合普通/任务列表拆分为连续列表，任务项保持 checkbox。

## 2026-11-12 · v0.1.59 空状态提示单行

- 自动保存/版本/导出提示移到命令面板下方，桌面单行、窄屏换行；空状态保持居中。

## 2026-11-12 · v0.1.58 语言站点跳转与空状态

- 语言切换改为跳转对应站点版本（360note.com ↔ 360biji.com），保留路径；登录状态按域名独立。
- 空状态：新建笔记 / 提示 / 导入+模板 / 命令面板四行，整体上移居中。
- 模板弹窗加载中显示“正在加载模板…”，不再闪“没有模板”。

## 2026-11-12 · v0.1.57 设备、模板与语言一致性

- 登录设备按长期设备 Cookie + `sessions.device_id` 聚合；同一设备多次登录不新增行；退出设备撤销该设备全部会话。
- 设备表单行 43px，分页 50；通知同时比较设备 ID/UA/IP。
- 默认模板首次写入用户 `templates`，`builtin_key` 防重复、`templates_seeded_at` 防删除后重建；默认模板可编辑删除。
- 空状态三行：新建笔记 / 提示 / 导入、模板、命令面板。
- “外观与语言”新增语言设置；0.1.57 为当前浏览器切换，0.1.58 改为跳转站点版本；用户菜单增加明暗主题切换。

## 2026-11-11 · v0.1.56 图片组紧凑度

- 图片组图片按原始比例填满列宽，移除 4:3 强制画布、object-fit contain 和背景填充。
- 列间距 6px（打印 2mm）；单图仍保留 60vh/150mm 上限。

## 2026-11-11 · v0.1.55 多图组与打印

- 多图上传自动组成 2 列图片组；工具栏/斜杠菜单切换 2/3/4 列或拆分单图。
- Markdown 存 `<div class="image-grid" data-image-grid data-columns>`；编辑器、分享页、HTML 导出、打印共用网格样式。
- 竖图不再独占整屏；移动端 3/4 列降 2 列；打印单图 max-height 170mm，组内单元格不跨页。

## 2026-11-11 · v0.1.54 媒体域名备案前置条件

- 媒体域名需 ICP 备案；已备案主域的子域名通常无需单独备案，以 CDN 审核为准。
- 还需在缤纷云 CDN 绑定附件桶并完成 CNAME/证书，未备案域名无法添加为加速域名。

## 2026-11-11 · v0.1.53 上传兼容与缩略图回退

- 删除前端 HEIC/HEIF/TIFF/BMP 拦截，服务端接收逻辑真正可达。
- 附件列表改用 `?thumb=1`；有封面显示封面，无封面回退文件图标。
- 上传响应返回 `hasThumbnail`/`thumbnailUrl`；HEIC 插入编辑器优先用 WebP 封面，否则插入链接。

## 2026-11-11 · v0.1.52 分隔线与表格密度

- `.setting-row-heading` 统一标题行：`padding-top: 0` 时必须有 14px 下间距，避免 border-bottom 贴住字段标签。
- 子区块标题使用 `.setting-row-heading-spaced`；管理表格 td 统一 6px 垂直内边距（约 43px 行高）。
- 媒体加速标题显示“已启用/待启用存储/未配置域名”，并说明未配置媒体域名时哪些能力不生效。

## 2026-11-11 · v0.1.51 HEIC/PDF/视频封面

- 上传允许 HEIC/HEIF/TIFF/BMP/RAW/PDF/SVG/视频；CoreIX 生成 WebP 缩略图，原文件仍加密。
- PDF frame=0、视频 frame=auto；新增 has_thumbnail 与迁移 015。
- 失败回退文件图标/原图；ThumbHash/主色与 CoreIX OCR 评估仍在后续。

## 2026-11-11 · v0.1.50 存储管理可读性与功能性 OCR

- 连接设置默认折叠；对象表单行+横向滚动+筛选+CSV 导出。
- 媒体域名明确为 CDN/媒体域名根，推荐配置仍为 Bitiful S4。
- CoreIX `fmt=aesthetics` 的 `utility` + `fmt=tags` 用于功能性图片识别；临时对象删除后按结果决定是否 OCR。
- 图片标签与 OCR 文本纳入搜索。测试会话与临时对象需清理。

## 2026-11-11 · v0.1.49 附件媒体收尾

- `app-build` 改为每次构建唯一（版本号+随机 hex），PWA 更新提示不会再因同版本重新构建而误判。
- 媒体对象路径包含附件 Prefix，避免 `prefix/media` 与 CDN URL 不一致；媒体副本不写加密元数据。
- 生产已部署 0.1.49；SEO 不主动提交，仅保持 sitemap/robots/canonical/hreflang 可抓取。

## 2026-11-11 · v0.1.48 缤纷云附件存储与 CoreIX 图片增强

- 附件存储拆分为独立 `attachmentStorage` 设置，旧 `offsite` 配置自动回退；备份与附件可分别配置。
- 新增 CoreIX 分享图片代理：仅公开分享图片生成 `media/` 下未加密媒体副本，按 fmt/q/w 处理，服务端代理避免泄露分享密码与撤销逻辑。
- 新增 `image_tags` 与异步 `fmt=tags` 分析；建议/自动添加笔记标签。
- 迁移 014；新 UI 提供缤纷云推荐配置、媒体域名、CDN 鉴权、格式/质量/宽度/标签分析设置。
- 注意：媒体域名需由管理员绑定；未配置 mediaBaseUrl 时自动回退原图，不影响现有附件。

## 2026-11-11 · v0.1.47 修复 sitemap 被 PWA 拦截

- 现象：已登录且有 Service Worker 的浏览器访问 `/sitemap.xml` 显示 SPA 404；未登录/无 SW 正常显示 XML。
- 根因：Workbox `navigateFallback` 将所有非 `/api/`、`/s/` 的导航请求兜底到 `/index.html`。
- 修复：denylist 增加 sitemap、robots、version.json、manifest、health、assets/icons/img/favicon/og-image。
- 验证：登录并等待 SW 控制后访问 `/sitemap.xml`，应返回 XML 而不是 SPA 404。

## 2026-11-11 · v0.1.46 SEO 基础配置

- `useDocumentTitle` 扩展为公开页 SEO hook：canonical、hreflang、description、robots、OG/Twitter、首页 WebSite JSON-LD；私有路由自动 noindex。
- 新增 `public/sitemap-en.xml`、`public/sitemap-zh.xml`；Nginx `/sitemap.xml` 按域名映射；robots 声明两套 sitemap。
- 公开页仍为 SPA，Google/Bing 可渲染 JS；百度等弱 JS 爬虫的收录效果仍需预渲染/SSR 评估。
- 外部平台提交需要运营者账号与验证权限，未在代码中自动执行。

## 2026-11-11 · v0.1.44 跨窗口同步与 PWA 布局修正

- 新增 `lib/sync.ts` BroadcastChannel：保存成功后广播完整 Note；其他标签页同笔记且未脏时自动 `applyRemoteNote`，脏时显示“另一窗口已更新”提示，保留本地修改或确认丢弃后加载远端。
- 下次保存仍走服务端 409 合并；不把远端版直接覆盖本地未保存内容。
- PwaNotice 关闭按钮改为右上角，操作按钮右下角；测试脚本新增右上/右下几何断言。
- 验证：双标签页 Playwright 通过（干净标签自动更新；脏标签显示“另一窗口已更新”并保留本地文字）；PWA 提示右上关闭/右下操作通过；通知展开后行动链接在卡片背景内；英文 1 天前修正为 `1 day ago`；自动同步接收端裁掉正文末尾空行。生产已部署 0.1.45。

## 2026-11-11 · v0.1.43 PWA 更新提示纠正

- 新增构建产物 `/version.json` 与 `app-build` meta；更新提示仅在 waiting worker 存在且远端 build 与当前页面不同时显示。
- 更新提示只在 `/app`、`/new`、`/search`、`/clip` 显示，不在公开分享页/登录页出现。
- 同一 waiting worker 被关闭后不再反复弹出；修复重复 `updatefound` 监听，刷新按钮增加保底 reload。
- PwaInstallPrompt 与 PwaUpdatePrompt 共用 `PwaNotice`：关闭左上、图标贴标题、操作按钮左下，视觉与通知行统一。

## 2026-11-10 · v0.1.41 通知/计数/图片说明收尾

- 通知：未读淡绿背景 + 未读徽标；默认摘要，点击展开完整内容并标记已读；操作按钮独立，支持键盘。
- 全部笔记：后端 `/api/notes` 与 `/api/search` 返回独立 `allTotal`；前端 store 持久化 `allTotal`，切换筛选不再变化；集成测试断言通过。
- 图片说明：编辑器 Image 节点用 figure/figcaption 显示；分享页与打印稿居中；Turndown 前移除 display-only figcaption 以保持 Markdown 干净。
- 图片预览：仅关闭按钮保留 34px 图标样式，图片说明/查看原图共用行内按钮。
- 落地页/关于页文案迁移到 en 翻译表；AppPage 模板改用 t()；DESIGN_SYSTEM 新增 §6 公开落地页主规则并删除“不要营销首页”。
- 其余：ConfirmDialog 全量替换 window.confirm、Dropdown 仅 pointerdown 关闭、主题色/圆角/token/缓存版本/维护页/导入键盘/头像 ariaLabel 收尾。
- 验证：typecheck、server 13、web 4、build、postgres-api（含 allTotal）、backup 相关测试通过；生产已部署 0.1.41。通知/计数/图片说明 Playwright 通过：未读浅绿背景、摘要折叠、点击展开并已读、全部笔记 11 保持稳定、编辑器 caption 可见、分享/打印 caption 居中、图片预览按钮 130×34 横向。管理员 6 个页签 Playwright 仍通过；测试会话均注销。

## 2026-11-10 · v0.1.40 yauzl 流式恢复与发布收尾

- 备份预览/合并/替换恢复改用 yauzl：安全打开 ZIP、枚举条目时检查条目数/单文件/总大小/压缩比/路径/重复项；附件先流式复制到临时文件，再由 `saveAttachmentFromFile` 流式加密写入本地或 S3。
- 对象存储校验与工作区恢复先解密到临时文件，再走 yauzl；实例备份仍用 AdmZip 做只读演练。
- 迁移 013 先删除重复 filename/storage_key 的旧记录（保留最新），再建唯一索引。
- CSP 允许 `static.cloudflareinsights.com` 与 `cloudflareinsights.com`；隐私页明确 Cloudflare 无 Cookie 汇总统计，不读取正文。
- 新增 `SafeZip` 单测、带附件的合并/替换恢复集成测试、生产登录态 Playwright（demo 与管理员账号，测试后注销）。管理员覆盖实例管理 6 个页签、2FA 重认证、移动设置 3 列与 PWA SW。
- 验证：server 13、web 4、build、postgres-api、jobs-recovery、backup-restore-drill、object-storage-e2e、backup-limits、public-smoke、authenticated-smoke 全部通过。
- 生产已部署 0.1.40；健康检查 200；仅测试会话被撤销，真实 iPhone 会话未动。

## 2026-11-10 · v0.1.39 发布质量修复

- 备份/恢复：跨工作区 ID 校验、循环文件夹检测、附件先落盘再原子替换、工作区 advisory lock；备份创建改为 archiver 写临时文件 + v2 流式 AES-256-GCM，下载解密到临时文件后流式发送；上传/导入先落盘；账号导出与实例备份同样走流式归档。
- 唯一性：备份文件名含工作区 ID、毫秒与随机后缀；迁移 `013_backup_unique.sql` 建唯一索引；加密备份使用 `link()` 独占落盘，冲突时失败而非覆盖。
- 权限：API token 在改密/找回/关闭 2FA/管理员撤会话后撤销；2FA setup/enable 需当前密码；公开分享只返回 `user_id IS NULL` 的评论，公开编辑/评论进审计。
- 账户注销：重分配其他空间中的 note/attachment/share 作者，保留评论作者名，删除 jobs/export rows，清理本地与异地备份。
- 前端：`saveNote` 带 noteId 守卫，迟到保存丢弃；脏编辑器不再推进 baseVersion；列表失败显示重试；设置/管理加载失败不再伪装空状态；2FA/令牌/恢复密钥弹窗防误关。
- PWA：更新提示（waiting worker + SKIP_WAITING）、maskable 图标不透明、OG 图、安全区；Workbox 缓存上限 8 MiB；设置移动端 3 列网格。
- 构建：路由 lazy + TipTap/ProseMirror/highlight 独立 chunk，消除 >500 kB 警告。
- 验证：`npm run typecheck`、`npm test`（server 20、web 4）、`npm run build`、集成测试（postgres-api、jobs-recovery、backup-restore-drill）、backup-limits 全部通过。
- 未部署：生产仍为 v0.1.38；本次改动未提交/未发布。

## 2026-11-10 · v0.1.38 PWA 图标排版

- 安装提示图标必须放在对应词前方，前后留空格：点击 [More] “更多”，再点击 [Share] “共享”，然后选择 [Plus] “添加到主屏幕”。
