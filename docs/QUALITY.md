# 360note 质量规范

> 版本 0.2 · 2026-11-14  
> 质量不是“测试通过”，而是：用户敢把内容交给你；出错时能发现、能恢复、能解释。

---

## 1. 质量目标

### 1.1 可靠性

- **不丢数据**是最高优先级。任何保存/删除/恢复路径都必须在失败时保留可恢复副本。
- 自动保存失败必须可见；离线必须进入本地 outbox；冲突绝不静默覆盖。
- 单条笔记版本、回收站、备份、导入预览、恢复前备份构成多层恢复网。
- 服务端/客户端崩溃后，重启可恢复；数据库迁移幂等；任务可重试/有明确失败状态。

### 1.2 安全

- 默认安全：无默认密码、无默认 admin、无默认 secret；生产缺少密钥直接启动失败。
- 最小权限：每个 API 请求检查工作区成员关系与角色；列表不依赖 UI 过滤。
- 所有状态变更防 CSRF；会话 HttpOnly/Secure/SameSite；登录与敏感操作限流。
- 上传内容不信任 MIME/文件名；路径不可穿越；公开附件设置 CSP；分享 token 高熵且哈希存储。
- 账户邮件 = 验证码限流、尝试次数限制、邮箱枚举防护；恢复密钥仍是重要的离线找回方式。

### 1.3 性能

目标（单工作区 1 万篇、附件 1GB、普通 4 vCPU/8GB 服务器）：

| 操作 | 目标 | 备注 |
|---|---|---|
| 首屏可交互 | < 1.0s（缓存命中） | 列表摘要 + 应用 shell |
| 打开笔记 | < 300ms（缓存/本地 DB） | 不含大附件下载 |
| 搜索 | < 300ms p95 | 1 万笔记，含标签 |
| 自动保存 ack | < 500ms p95（同区域） | 用户感知“已保存” |
| 保存失败可见 | < 3s | 网络错误/5xx |
| 附件上传 5MB | < 3s（10Mbps） | 不含 OCR |
| 备份 1GB | < 10min | 服务器本地 |
| PDF 导出 | < 15s/篇 | Chromium |
| 导入 500 篇 | < 5min | 同步任务 + 进度 |

超过目标必须记录在 `MEMORY.md`，并在发布说明中注明。

### 1.4 可用性

- 核心流程不依赖鼠标；键盘可完成新建/搜索/打开/保存/关闭弹窗。
- 移动端 390px 无横向溢出；普通触控目标 ≥ 40px，密集编辑器工具栏 ≥ 32px 且必须有可发现的溢出入口；底部安全区适配。
- 全站中英文混排可读；日期/数字本地化；不出现“undefined/NaN”。
- 状态有文字/图标，不只靠颜色；错误信息给出下一步。
- 空状态有行动；加载状态不闪烁；骨架/Spinner 二选一，不叠加。

### 1.5 可维护性

- 共享类型在 `packages/shared`；前后端不复制接口类型。
- 设计 token 集中；不写魔法颜色/间距。
- 重要决策写 ADR；修改历史写 CHANGELOG/MEMORY。
- 迁移只增不改；破坏性变更必须提供回滚/导出路径。
- 依赖更新前读 CHANGELOG；锁定版本；生产只装 dependencies。

---

## 2. 测试矩阵

### 2.1 自动化

| 层级 | 工具 | 覆盖 |
|---|---|---|
| 类型检查 | `tsc --noEmit`（shared/server/web/cli；CI Node 22 与 Node 26 矩阵） | 全仓 |
| 构建 | `npm run build` + `npm run test:pwa` | Web PWA + API；校验预缓存含 offline.html/哈希资源且不含 index.html |
| 单元 | Vitest（shared 18 / server 39 / web 18 / cli 5） | 密码/TOTP/Markdown/导入解析/ZIP 读取/流式解密( v1/v2/篡改)/SEO/认证守卫/会话续期等；Node 26 Storage 冲突在 `vitest.setup.ts` 显式注入 jsdom Storage 后修复 |
| API 集成 | PostgreSQL 临时库 + 独立 API 进程（`npm run test:integration`，CI `integration-e2e` job 使用 postgres:16 service） | 现有 8 个脚本 + `quality-flows.mjs`：注册/登录/锁定、角色隔离、冲突保存、附件、搜索原因/筛选/保存视图、批量移动/标签/部分失败、批量替换预览/生效/撤销/冲突、所选导出、快照/实时/密码分享与评论/分享管理、导入、整站导出、工作区备份下载、整站备份/流式演练、回收站恢复、加密空间、会话、MCP、CLI、分享 SSR/AI |
| E2E | Playwright（CI 独立 API + 浏览器） | `tests/e2e/core.spec.ts` 6 条：桌面新建/保存/刷新/搜索、390px 移动端无溢出、保存视图恢复/删除、批量替换预览/应用/撤销、快照分享更新、PWA 离线重载读缓存。默认只允许本地/隔离 `E2E_BASE_URL`，指向 360note.com/360biji.com 会直接拒绝（需显式 `E2E_ALLOW_PRODUCTION=1`）；凭据可由 `E2E_DATABASE_URL` 自动在隔离库注册 |
| 安全 smoke | 手动/脚本 | CSRF、越权、路径穿越、上传 MIME、限流、Cookie |
| 登录态 smoke | Playwright + 生产/临时账号 | 登录、编辑器、2FA 重认证、移动设置 3 列、PWA SW；结束时注销测试会话 |
| 备份演练 | 手动/脚本 | 创建→下载→预览→合并/替换→附件内容→验证（yauzl 流式） |

### 2.2 手工探索性测试清单

**认证**
- [ ] 注册、登录、错误密码、锁定、2FA 开启/登录/备用码/关闭、恢复密钥重置、恢复密钥轮换。
- [ ] 会话列表/撤销/退出其他设备；新 IP 通知。
- [ ] 邮箱大小写、重复注册、密码强度、邀请模式。

**笔记**
- [ ] 新建/编辑/自动保存/刷新/多标签页；标题清空；超长正文；特殊字符/emoji/中文。
- [ ] 表格、代码块、任务列表、图片粘贴/拖入、附件非图片、链接、双向链接。
- [ ] 草稿恢复/丢弃；离线编辑/恢复；冲突合并/冲突快照；版本恢复。
- [ ] 文件夹树/移动/删除/恢复；标签添加/移除/创建；收藏/置顶；回收站批量。

**搜索**
- [ ] 标题/正文/标签/附件名/OCR；中文/英文/混合；特殊字符 `% _ \`；空结果；大库。

**分享**
- [ ] 只读/评论/编辑；密码正确/错误；过期/撤销；匿名评论；编辑冲突；附件图片；打印；移动端。
- [ ] 无权限用户直接访问分享管理 API（应 403）。

**备份/导入导出**
- [ ] 自动/手动/恢复前备份；下载；上传；预览；合并/替换；附件/版本/评论；时间点。
- [ ] 导入 MD/HTML/ENEX/Notion/CSV/JSON/ZIP；预览计数/警告；附件；大文件；恶意 zip。
- [ ] 单篇 MD/HTML/PDF；全库 MD/HTML/JSON；用 Obsidian/浏览器/PDF 阅读器打开。

**设置/团队**
- [ ] 外观/编辑器设置即时生效并持久化；主题/语言刷新后保持。
- [ ] 邀请/接受/拒绝/撤销；角色变更；转移所有权；移除成员；离开/删除空间；审计。
- [ ] API token 创建/复制/撤销；bookmarklet 剪藏。
- [ ] AI 关闭/开启/摘要/失败路径；本地摘要入口已移除。

**UI/移动**
- [ ] 390/760/1024/1440 宽度；侧栏抽屉；设置 12 个分区导航；全屏编辑器；信息面板。
- [ ] 暗色模式；减少动效；键盘 Tab/Enter/Esc/⌘K；200% 缩放。
- [ ] 空状态；加载；错误；无网络；慢网络。

### 2.3 E2E 最低通过集（发布门槛；CI 已覆盖标记项，其余仍为人工发布检查）

- [x] 登录 → 新建 → 输入 → 保存 → 刷新仍存在（CI E2E）。
- [x] 搜索命中标题/正文/标签/附件原因与片段（集成 + E2E 搜索）；保存视图（E2E）。
- [x] 分享只读页/快照/实时/密码解锁/评论/撤销（集成 + E2E 快照）。
- [x] 回收站删除→恢复（集成）。
- [x] 备份→下载→上传→预览→合并/替换恢复（现有 backup-restore-drill + quality-flows；pre-restore 检查保留）。
- [x] 导入 Markdown/预览/执行（quality-flows；ZIP/其他格式见集成/手工清单）。
- 2FA 开启 → 登录 → 关闭/恢复密钥。
- [x] 390px 移动端编辑器与控制按钮无横向溢出（E2E）；离线重载读缓存（E2E）。
- 设置每个页面加载无 JS 错误。

---

## 3. 安全清单（发布前必须逐项确认）

### 3.1 传输/部署

- [ ] HTTPS 全站；HTTP 301 到 HTTPS；HSTS 开启（含子域）。
- [ ] TLS 证书有效期与自动续期。
- [ ] Nginx 不暴露目录列表；`server_tokens off`。
- [ ] 仅 80/443/SSH 对外；Postgres/Redis 只监听 127.0.0.1。
- [ ] systemd 服务以非 root 用户运行；数据目录 0700；env 0600。
- [ ] 备份/附件目录不可通过 Nginx 直接访问。

### 3.2 应用

- [ ] 生产 env：`SESSION_SECRET` 随机 ≥32 字节；`NOTE360_MASTER_KEY` 32 字节 base64；无默认值。
- [ ] 注册模式/邀请码符合预期；首个用户 admin 已知。
- [ ] Cookie：`__Host-`、Secure、HttpOnly、SameSite=Lax、Path=/。
- [ ] CSRF：所有非 GET 请求自定义头；Bearer 豁免；Origin/SameSite 检查。
- [ ] 登录/注册/分享解锁/AI 限流；账户锁定。
- [ ] 密码 scrypt 参数；计时安全比较；密码不写日志。
- [ ] 2FA secret 加密存储；备用码哈希；`totp_last_step` 防重放。
- [ ] 恢复密钥只存哈希；重置撤销全部会话并关闭 2FA。
- [ ] 会话撤销即时生效；设备/IP 记录可解释。
- [ ] 分享 token 哈希 + 高熵；密码 scrypt；过期/撤销；无 token 出现在日志/Referer（分享路径除外，需 `Referrer-Policy`）。
- [ ] 上传：大小限制、MIME 嗅探、文件名安全、路径穿越防护、CSP、`X-Content-Type-Options`。
- [ ] SQL 全部参数化；无字符串拼接。
- [ ] XSS：服务端 HTML `sanitize-html`；客户端 DOMPurify；CSP；SVG/HTML 附件 CSP。
- [ ] 越权：所有 note/folder/tag/attachment/share/backup API 检查工作区/角色；列表查询带成员条件。
- [ ] 审计：登录、2FA、密码、恢复密钥、分享、备份、团队、导出、删除。
- [ ] 错误响应不泄露 SQL/堆栈/内部路径。
- [ ] 备份文件加密；下载仅管理员；恢复先预览 + 安全备份。
- [ ] AI key 加密；默认关闭；用户主动触发；加密笔记拒绝。

### 3.3 依赖与运维

- [ ] `npm audit` 无 high/critical（或有记录豁免）。
- [ ] 依赖锁定；生产只装 dependencies；构建产物不含 source map（可选）。
- [ ] 日志不含密码/token/Cookie/正文。
- [ ] 备份/恢复演练完成并记录。
- [ ] 管理员账户密码足够强，恢复密钥离线保存。
- [ ] 隐私政策/条款与实际行为一致（仅账户邮件、无训练、E2EE 未提供）。
- [ ] 加密空间：密码派生密钥、单所有者、锁定 423、分享/评论/双链/导出/离线/备份拦截、恢复密钥轮换、刷新需重新解锁。
- [ ] 数据库/连接池瞬时失败：认证解析返回 503 而非 401；前端确认 401 后才登出；编辑中的笔记和列表不被清空。
- [ ] SEO：公开页服务端输出独立 title/description/keywords/canonical/hreflang/JSON-LD；私有页服务端 `noindex` + `X-Robots-Tag`；无第二套文案（`packages/shared/src/seo.ts`）。
- [ ] 数据删除路径验证（注销/删除空间/附件/备份清理）。
- [ ] 事件响应联系人/步骤（应用内公告 + 必要的账户安全邮件）。

### 3.4 2026-11-08 安全审计记录

| 项目 | 方法 | 结果 |
|---|---|---|
| 笔记 IDOR | demo 会话读取/修改 admin 笔记 | 404，通过 |
| 文件夹 IDOR | demo 请求 admin 工作区 `/api/folders` | 404，通过 |
| 附件 IDOR | demo 请求 admin 附件内容 | 404，通过 |
| 实例管理越权 | demo 请求 `/api/admin/stats` | 403，通过 |
| CSRF | 无 `X-360note-CSRF` 的 POST | 403 `CSRF_REQUIRED`，通过 |
| XSS | `<img onerror>` + `javascript:` 链接经公开分享页渲染 | DOMPurify 清除，无执行，通过 |
| 上传路径穿越 | 上传文件名 `../../evil.txt` | 存储名 `evil.txt`，通过 |
| API token 作用域 | 只读 token 调用创建笔记 | 403 `TOKEN_SCOPE`，通过 |
| 登录开放重定向 | `/login?next=//example.com` | 登录后停留在 `/app`，通过 |
| 个人空间邀请 | 个人空间创建邀请 | 服务端 403，通过 |
| 跨工作区反向链接 | 反向链接查询增加 `workspace_id` 条件 | 已修复 |
| 回收站分享泄露 | 分享创建/读取/编辑/评论/附件排除 `trashed_at` 笔记 | 已修复 |
| Zip 炸弹 | 导入前检查条目声明大小 | 已加防护 |
| 公开分享滥用 | 评论 20 次/10 分钟、编辑 30 次/10 分钟 | 已加限流 |
| 安全头 | CSP、HSTS、X-Frame-Options、nosniff、Referrer-Policy | 已启用 |
| 依赖审计（2026-12-15 更新） | `npm audit --omit=dev --audit-level=high` | 退出 0：0 high/critical，6 个 moderate（cheerio→css-what 链）；dompurify 已升 3.5.1，移除未使用 `@fastify/websocket`，override minimatch/ws/glob 已生效 |

- 审计脚本为一次性手动检查，不提交演示密码；生产使用 demo 账号登录后执行。

### 3.4.0 2026-12-15 安全审计与修复记录

| 项目 | 修复/验证 | 结果 |
|---|---|---|
| 源站绕过 Cloudflare / 伪造 CF-Connecting-IP | Nginx 443 仅允许 Cloudflare 网段与 127.0.0.1；`set_real_ip_from` + `real_ip_header CF-Connecting-IP`；移除无条件信任头 | 直连源站 443 返回 403，经 Cloudflare 200；伪造头无效 |
| API 令牌路径编码绕过 | 令牌守卫拒绝含 `%`/`..`/`//` 的原始路径并按解码后路径校验允许前缀；MCP/令牌 scope 一致 | 新增 `auth-guard.test.ts` 7 项通过 |
| 写令牌隐含读权限 | 创建令牌时 `notes:write` 自动补全 `notes:read`；守卫/`hasScope` 同步 | 单测通过 |
| 账户锁定被无限延长 | 锁定期内直接 429 且不更新计数/时间戳；到期清零；2FA 失败计入同一账户锁定；敏感二次验证统一计数 | 代码审查 + 类型检查（待集成回归） |
| 公开可编辑分享改写其他笔记 Wiki 链接 | `updateNote` 支持 `propagateLinks:false`，公开编辑不传播标题 | 代码审查（待集成回归） |
| 公开分享 mutation CSRF 契约 | `/api/public/*` 匿名能力接口豁免自定义 CSRF 头；其他 Cookie 接口仍强制 | 新增 CSRF 守卫单测 3 项通过 |
| 分享页 Bootstrap DOM Clobbering | 移除可被 Markdown 伪造的 `id` 选择器，改用不可由用户 HTML 生成的 `script[data-share-bootstrap]` | SSR 输出与客户端读取已更新 |
| 邮箱验证码并发尝试 | `consumeEmailCode` 改为事务 + `FOR UPDATE` 行锁内计数 | 代码审查 |
| 公开分享页无限制流 | 全局限流仅豁免静态资源前缀；`/s/:token` 120 次/分钟 | 代码审查 |
| 导入/OCR 资源耗尽 | 导入 ZIP 改用流式 `SafeZip`，导入正文限制 2,000,000 字符，上传 20 次/10 分钟；OCR 队列上限 200 | 代码审查 |
| 生产默认密钥/占位符 | 生产要求 `SESSION_SECRET` ≥ 32 字符且拒绝占位值；`NODE_ENV=production` 未设置仍走开发默认值，部署必须设置 | `config.ts` 已加固 |
| 构建脚本缺失/依赖高危 | `.gitignore` 放行 `scripts/localize-manifest.mjs`、`scripts/indexnow.mjs`；升级 dompurify，移除 `@fastify/websocket` | 干净克隆可构建；生产依赖审计 0 high |

### 3.4.0b 2026-12-20 稳定性与日常体验审计记录

> 2026-12-22 更新：CI 新出现的 `parse5` high 来自未使用的 `cheerio`，已删除依赖；`npm audit --omit=dev --audit-level=high` 现在退出 0（4 moderate，0 high）。

| 项目 | 修复/验证 | 结果 |
|---|---|---|
| 大型工作区备份内存 | `createBackupArchive` 逐附件流式解密追加 ZIP；`decryptFile` 支持 v1/v2 流式认证；导出与整站备份演练/下载改流式；`OpenAttachmentDecryptStream` 本机/S3 统一 | 集成测试 `backup-restore-drill`、`quality-flows` 备份/整站演练通过；新增流式解密篡改/分片单测 |
| 导入预览卡死 | `/api/import/upload` 在 `runJob` 前把 job 设为 running，导致 `claimJob` 永远返回 false；改为保持 queued | `quality-flows` Markdown 导入预览+执行通过 |
| PWA 离线不一致 | 依赖 override 使 workbox glob 11 与 minimatch 11 不兼容，预缓存仅剩图标；调整 glob 为 14.0.9 并验证 | `sw.js` 预缓存 63 项（含 offline.html、JS/CSS）；`npm run test:pwa` 与 Playwright 断网重载通过 |
| Node 26 测试失败 | Node 26 全局 Web Storage 占位遮蔽 jsdom 的 localStorage；`vitest.setup.ts` 注入 jsdom Storage，`testTimeout=20s` | Node 22 与 Node 26 下 `npm test` 18+39+18+5 全通过 |
| 测试误打生产 | `playwright.config.ts` 默认 localhost，拒绝生产域名；E2E 通过隔离 DB 注入注册码，不依赖生产凭据 | 本地隔离 API+临时 PostgreSQL 6 条 E2E 全通过 |
| 批量/整理/发布边界 | 新增保存视图、搜索命中原因/附件结果、批量移动/标签/导出、预览+24h 撤销的批量替换、评论/分享管理中心、快照分享（默认固定、手动更新） | `quality-flows.mjs` 13 项 + E2E 批量/视图/快照用例通过 |
| 依赖告警 | 升级 vite 7.3.8（修复 critical dev 服务器漏洞）、terser 5.51.4；移除未使用的 cheerio（同时清除 parse5 high）；保留 node-html-markdown→node-html-parser→css-what 4 个 moderate 生产告警（无可兼容的修复版本）；s3rver 仅在手动对象存储测试使用，其 dev 告警已记录不进入生产镜像 | `npm audit --omit=dev --audit-level=high` 退出 0（4 moderate，0 high/critical） |
| 文档/测试门禁 | CI 增加 Node 22/26 矩阵、`test:pwa`、PostgreSQL 服务上的 `test:integration`、隔离 API + Chromium E2E 与失败日志/产物 | workflow 更新，见 `.github/workflows/ci.yml` |

### 3.4.1 样式审计记录

- Playwright 在 1440×960 与 390×844 下检查登录、注册、分享、应用首页、设置账户/外观、移动端首页与分享页：**无 <13px 可见文字、无横向溢出**（2026-12-15 已将 CSS 中所有小于 13px 的可见文字提升到 13px，需在后续发布前复测）。
- 移动端：侧栏 `box-shadow: none`；菜单按钮 x=14、搜索框 x=47；无底部快速栏；设置 12 个分区通过可滚动导航分组展示；空间切换菜单宽 237px，与触发器完全等宽；账户菜单由“…”打开（含主题、设置、退出登录、退出并清除本机数据）。
- 桌面端：笔记更多菜单宽 161.6px，账户菜单宽 140px，均为内容自适应；Wiki 链接普通单击跳转成功；冲突快照出现在“历史”，笔记列表无冲突副本。

---

## 4. 数据完整性规则

1. 所有内容有稳定 UUID。
2. 标题与正文分离；重复 H1 在服务端/客户端剥离。
3. 笔记保存必须带 `baseVersion`（编辑器路径）；服务端冲突返回 409 + 当前版本。
4. 删除笔记 = 回收站；永久删除清理版本/分享/评论/附件；文件夹删除递归标记笔记回收站。
5. 版本快照最多 60；恢复产生新版本，不覆盖历史。
6. 附件必须先写文件成功再写 DB；删除先删 DB 再删文件，失败可清理孤儿；所有路径校验。
7. 导入创建新笔记，不覆盖现有内容；预览与执行分两步。
8. 备份包含 manifest/workspace.json/attachments；恢复替换前必须创建安全备份。
9. 分享撤销/过期立即生效；编辑分享不得把公开 URL 写回正文。
10. 审计记录不得阻塞主操作；失败仅记录日志。

---

## 5. 可访问性与设计验收

- [ ] 语义化 `button`/`a`/`input`；图标按钮有 aria-label。
- [ ] 模态框 focus trap、Esc、焦点回退。
- [ ] 表单 label 与输入关联；错误 `role=alert`。
- [ ] 颜色对比；深色模式检查；选中/悬停/hover/focus 状态。
- [ ] **全站无衬线/宋体**：源码搜索 `serif`、`Songti`、`Newsreader` 为零；浏览器计算字体为 Inter/系统无衬线。
- [ ] **所有界面文字 ≥ 13px**：包含隐私政策、服务条款、忘记密码、快捷键、时间戳、错误说明。
- [ ] **hover/active 只改颜色**：无下划线、无 translate/scale、无阴影跳变。
- [ ] **按钮同一层级一致**：高度 30/36/44px、圆角 7/8px、1px 边框、统一内边距与字号。
- [ ] **边框不重叠**：相邻元素无双线；选中态不再叠加 ring 或第二层 box-shadow；设置导航使用透明占位边框避免 1px 位移。
- [ ] **主题一致**：浅色主题侧栏为暖纸色，深色主题侧栏为深色；切换后无需刷新即生效。
- [ ] **折叠侧栏**：56px 内新 mark、通知、展开按钮不重叠，展开按钮图标正确切换。
- [ ] **内联命名**：新建/重命名文件夹与标签不弹窗，输入框位于列表/原名位置，Enter 保存、Esc 取消。
- [ ] **通知深链**：评论通知定位到目标评论，共享编辑通知打开对应版本；通知行有明确动作词。
- [ ] **图标唯一**：新便签 mark 同时用于侧栏/认证页/favicon/PWA/apple-touch；同一场景不混用两套设备/浏览器图标；favicon 缓存版本已更新。
- [ ] **深色底图标可见**：所有深色背景按钮/徽章/勾选态使用显式对比色，不出现“黑点”。
- [ ] **浮层滚动**：通知中心、菜单、下拉列表内部滚轮/滚动条拖动时保持打开，只有外部点击/Esc 关闭。
- [ ] **标签云**：侧栏标签使用 # 图标、可一行多个、标签区与设置分隔线间距 ≥24px。
- [ ] **控件档位**：设置页输入/下拉统一 36px（紧凑 30px），没有随手高度。
- [ ] **网格等高**：导出、导入预览、恢复预览、统计等卡片行高一致，无 sibling margin 漏入 Grid。
- [ ] **菜单统一**：普通菜单内容自适应（`max-content`，140–360px）；图标“…”右对齐、全宽触发器左对齐；空间切换菜单与触发器等宽；不得贴 0px 边缘；退出登录菜单只容纳最长选项。
- [ ] **移动端浮层**：空间切换菜单浮在侧栏之上，可点击切换；移动端侧栏无阴影；菜单图标在搜索框左侧且与设置图标不同。
- [ ] **通知蓝点**：所有通知已读后立即消失；旧评论/共享编辑通知仍能打开目标面板。
- [ ] **头像热区**：折叠侧栏头像按钮边界与头像一致，不包含上下空白。
- [ ] **空间入口**：管理空间与创建空间进入不同状态；创建成功后才关闭创建弹窗。
- [ ] **编辑器模式**：Markdown 模式没有顶部提示条和第二个 footer；模式在切换笔记后保持；聚焦只通过底栏退出。
- [ ] **打印**：分享页打印隐藏评论/目录/按钮，发布与打印时间为 `yyyy年MM月dd日 HH:mm`，更新时间为相对时间。
- [ ] **表格**：进入表格后可直接加/删行、列和删除整表，无需先选中表格。
- [ ] **附件删除**：信息面板附件删除后立即消失；列表只显示仍被正文引用的附件。
- [ ] **单一状态**：保存状态只出现在编辑器右上角，字数只在标题元信息，字符数只在底栏。
- [ ] **注册排版**：桌面端 560px 卡片、2×2 字段网格、表单字段间距 ≥17px；移动端单列；字段标签与输入框不粘连。
- [ ] **分享排版**：作者/时间与操作分组；评论表单卡片化；附件列表带图标；页脚不重复品牌全称。
- [ ] **Wiki 链接**：编辑器中只显示标题（括号视觉隐藏），普通单击跳转；目标不在当前过滤结果时仍可搜索解析。
- [ ] **新建按钮**：列表顶部新建按钮为白底细边框蓝图标，与搜索框等高，不做高饱和实心块。
- [ ] **保存并发**：持续输入、上传、导出时同一笔记最多一个保存请求在途，不产生冲突副本。
- [ ] **分享提醒**：有有效分享时提示访客看到最新版本。
- [ ] **PDF**：A4、10.5pt 正文字号，版式接近富文本编辑器。
- [ ] **Banner/Toast**：图标、首行文字、关闭按钮同一网格，图标与首行文字顶部对齐。
- [ ] **空间模型**：个人空间和团队空间都可创建多个；个人空间私有，至少保留一个空间；空间页可切换、管理两者。
- [ ] **弹窗焦点**：弹窗打开后输入框持续保持焦点；保存/上传导致父组件重渲染时不重新聚焦关闭按钮。
- [ ] **个人空间创建**：创建弹窗可选择个人/团队；文本可连续输入；个人空间可创建多个且至少保留一个空间。
- [ ] **移动端去重**：不设底部快速栏；搜索在顶部、收藏/设置/空间在侧栏抽屉；新建与桌面同款，只出现一次。
- [ ] **移动设置深度**：从抽屉进入设置后，12 个分区均可导航到达；返回回到进入设置前的笔记/列表；移动端不重复显示“返回笔记”按钮。
- [ ] **账户菜单**：包含切换明暗主题、设置、退出登录、退出并清除本机数据；存在未同步更改时退出登录先确认。
- [ ] **源码/代码块中文**：Markdown 源码和代码块中的中文使用无衬线回退，不出现宋体。
- [ ] 键盘可完成核心任务；`/` 聚焦搜索；`⌘K` 命令。
- [ ] 770px/390px 无横向滚动；触控目标足够。
- [ ] 减少动效设置生效。
- [ ] 空状态/错误状态/加载状态有文字说明；错误不暴露原始 HTML/堆栈/状态码。
- [ ] 未登录 `/` 显示公开落地页（LandingPage）；访问 `/app` 等受保护路由才重定向到 `/login`。
- [ ] API 停止时静态登录页仍可访问，API 错误返回品牌 503 页。
- [ ] 设计系统文档的验收清单全部通过。

---

## 6. 性能验证

- 使用 SQL 或 `tests/manual/` 脚本生成 1 万/5 万笔记。
- 用 `EXPLAIN ANALYZE` 检查列表/搜索；确保命中索引，避免 Seq Scan。
- 测量：首屏、打开笔记、搜索、保存、附件上传、导出、PDF。
- 2026-11-07 基线（10,000 篇，PostgreSQL 本机）：列表 8.7ms；中文关键词搜索 55ms；count 59ms。5 万待测。结果写入 `MEMORY.md`。
- 超过预算先优化：索引、分页、懒加载、缓存、后台任务，不改 UX 语义。

---

## 7. 备份与恢复演练规范

**频率**：每次发布前、每月一次。

**步骤**：
1. 在一个测试工作区准备：嵌套文件夹、标签、2 张图片附件、1 个 PDF、10 个版本、3 条评论、中英文标题。
2. 创建手动备份，下载 ZIP，检查 manifest/workspace.json/attachments。
3. 修改/删除部分笔记。
4. 从列表预览备份，先执行合并恢复：验证新副本、附件可打开、原内容不变。
5. 再执行替换恢复：确认自动生成 pre-restore 备份；恢复后内容/版本/评论/附件一致；原内容可从 pre-restore 回退。
6. 记录：耗时、计数、异常、修复项。

**通过标准**：0 数据丢失、附件全部可打开、版本可恢复、pre-restore 可用。

---

## 8. 发布检查清单

- [ ] 版本号/CHANGELOG 更新。
- [ ] `npm run typecheck && npm run build` 通过。
- [ ] 迁移在空库/既有库均成功；备份。
- [ ] E2E 最低集通过（桌面 + 移动）。
- [ ] 安全清单逐项勾选。
- [ ] 备份恢复演练通过。
- [ ] 设计验收清单通过。
- [ ] 文档更新（设计/功能/架构/记忆/质量/运维）。
- [ ] 生产环境检查：域名/证书/源站仅 Cloudflare 可达/密钥/管理员/注册模式/邮件配置与发送红线。
- [ ] 部署后 smoke：首页、登录、创建、保存、分享、导出、健康检查。
- [ ] 监控/告警/日志可访问；回滚命令准备。
- [ ] 通知用户（应用内）变更与维护。

---

## 9. 事故响应（简化 Runbook）

1. **确认影响**：登录/数据/分享/附件/备份。
2. **止血**：回滚最近部署；关闭注册/分享/AI（如相关）；必要时只读维护页。
3. **保护证据**：保存日志、审计、数据库快照；不要覆盖。
4. **恢复**：从最近备份/时间点恢复；先恢复预览；优先恢复数据而非追求快速上线。
5. **通知**：应用内公告/状态说明；说明影响、已做措施、用户需做什么。
6. **复盘**：根因、时间线、影响、修复、预防；写入 `MEMORY.md` 与 `CHANGELOG.md`。
7. **验证**：恢复后执行备份演练核心集。

账户邮件：仅验证码、安全通知与邀请；日常评论/登录提醒仍在应用内。文档需说明这一边界。

---

## 10. 已知风险与缓解

| 风险 | 影响 | 缓解 |
|---|---|---|
| 无 E2EE | 服务端可读正文 | 明确披露；TLS、最小权限、审计、可导出；未来 E2EE 计划 |
| 离线缓存不全 | 较早笔记离线打不开 | 打开即缓存 + 后台预取最近 120 篇；UI 标注 |
| 附件离线不可上传 | 离线写作受限 | 明确提示；计划队列 |
| 分享编辑匿名 | 滥用/误改 | 默认仅查看；可编辑需主动选择；版本保留；审计/通知 |
| 备份默认同机 | 服务器灾难丢失 | 可下载；管理员可配置 S3 兼容异地备份 |
| 中文搜索 | 分词不足，大库慢 | trigram + ILIKE；基准；未来分词/搜索服务 |
| 导入保真 | 复杂格式丢失样式 | 预览/警告；标准 Markdown 导出兜底 |
| 邮件服务故障 | 新用户无法注册、无法邮件找回 | 恢复密钥；管理员协助；监控 SMTP |
| 依赖/浏览器 | 语音/PDF 依赖环境 | 功能降级与明确错误；PDF 可 HTML 打印 |
| 任务无重试 UI | 导入/备份失败需重试 | 任务状态/错误；用户可重新执行；计划重试按钮 |

---

## 11. 编码与评审约定

- TypeScript strict；不用 `any` 除非边界并有注释。
- API 输入必须 zod 校验；输出类型来自 shared 或显式映射。
- SQL 参数化；事务包裹多步写；错误用 AppError。
- 前端 fetch 统一走 `lib/api.ts`；不手写 CSRF/凭据。
- 所有用户可见字符串走 `t()`；中英文界面均需补全翻译。
- 组件不超过合理复杂度；重复逻辑提取到 hooks/lib。
- 不做未经文档化的“顺手功能”；功能必须进 FEATURES/DESIGN。
- PR/提交信息说明“为什么”，不仅是“改了什么”。
- 重要决策/踩坑当天写入 MEMORY；版本变更写 CHANGELOG。

## 邮件安全红线

- **禁止**向任意不存在的地址、示例地址或临时生成的地址发送测试邮件。
- 测试账号统一使用保留域名（`@invalid.local`、`.invalid`、`.test`、`.example`）；`sendMail` 在 SMTP 前直接拦截这些域名。
- 真实投递测试只允许发送到 `access@126.com` 或操作者明确提供的地址。
- 此规则适用于单元、手动、集成、Playwright 与生产审计脚本；任何绕过 `sendMail` 拦截的测试脚本都视为缺陷。

## 生产安全回归（2026-11-08）

`tests/manual/security-audit.mjs` 覆盖 66 项检查：未登录边界、CSRF、跨个人空间读写/列表/搜索/导出/备份、团队 owner/admin/editor/viewer 权限、邀请接受、分享链接（公开/密码/评论/撤销/过期）、附件权限、API 令牌范围与撤销、邮箱验证码错误/尝试上限、找回密码、修改邮箱、实例管理员边界、SQL 元字符。当前结果：**66 passed, 0 failed**。

该脚本只创建临时数据并在结束时清理；不发送任何邮件。

## 2026-11-09 并发与资源限制回归

- `tests/manual/concurrency-test.mjs`：并发 PATCH 只允许一个提交，另一个返回 409；同一 TOTP 时间步/备用码只能消费一次。
- `tests/manual/first-admin-test.mjs`：临时数据库 + 临时 API，两次并发首次注册只产生一个管理员。
- `tests/manual/backup-limits-test.mjs`：拒绝超量条目、超大单条目、异常压缩比和结构无效的备份。
- `tests/manual/share-mobile-regression.mjs`：390px 下分享链接为首要信息，复制/删除在右侧，权限/创建/到期与浏览量分行，页面无横向溢出。
- `tests/manual/responsive-audit.mjs`：390/768/1024/1440 × 浅色/深色，首页、登录、应用、设置各页无横向溢出与控制台错误。
- `tests/manual/editor-ux-regression.mjs`：新笔记空标题聚焦与时间戳 fallback；图片上传就地进度、失败原因、重试/移除，占位文本不写入正文。
- `tests/manual/feedback-ui-regression.mjs`：编辑器提示条操作与关闭按钮右对齐，Toast 使用统一 surface/8px 圆角。
- `tests/manual/site-pages-regression.mjs`：主按钮 hover 文字可读；`/about`、`/privacy`、`/terms` 共用主站 header/footer；旧 `/about.html` 跳转到 `/about`；公开联系邮箱为 contact@360note.com。
- `tests/manual/note-refresh-regression.mjs`：从列表重新打开同一篇笔记时，编辑器必须显示服务端最新版本。
- `tests/manual/image-thumbnail-regression.mjs`：编辑器/分享页默认加载 WebP 缩略图，Markdown 保留原图 URL，点击缩略图才加载原图预览，缩略图体积小于原图。
- `tests/manual/context-drawer-regression.mjs`：移动端右侧信息抽屉只占内容宽度，左侧保留模糊的笔记可见区域，默认打开“信息”而不是自动展开版本历史。
- `tests/manual/toolbar-mobile-regression.mjs`：移动端格式工具栏单行横向滚动、低频格式进入“更多”菜单、34px 密集控件。
- `tests/manual/note-stability-regression.mjs`：收藏/置顶/标签等元数据更新不消耗笔记版本；编辑中修改元数据后保存不出现冲突或“其他设备”提示。
- `tests/manual/admin-restrictions-regression.mjs`：禁止分享、停用/启用账号、注册 IP 限制与日志分页；结束后恢复账号并删除临时数据。
- `tests/manual/cache-isolation-test.mjs`：普通登出保留同账户缓存；切换账户清除上一账户缓存；显式“退出并清除本机数据”清空 IndexedDB 与 auth/workspace 键。
- `updateNote` 使用行锁 + `WHERE version = locked.version` 条件更新，事务内校验 `baseVersion`。
- 首次注册使用 `pg_advisory_xact_lock` 串行化“用户数 + 插入”事务。
- TOTP 使用 `totp_last_step < step` 原子更新；备用码使用 `used_at IS NULL` 原子 UPDATE。

## 2026-11-09 任务恢复、备份演练与邀请身份回归

使用 `/opt/node22/bin/node` 运行（要求 Node ≥ 22；系统旧版 Node 18 会让前端构建的 terser 插件报 `crypto is not defined`）。

- `tests/integration/postgres-api.mjs`：一次性数据库 + API；注册/登录、空间隔离、笔记、备份完成/预览、邀请在改邮箱后仍按用户 ID 绑定、旧邮箱新账号不能继承邀请、并发重复邀请只留一条 pending。**通过。**
- `tests/integration/jobs-recovery.mjs`：原子领取只成功一次；两次 `runJob` 只执行一次任务；重启恢复把 queued/running 标为 error，保留 done。**通过。**
- `tests/integration/backup-restore-drill.mjs`：创建/预览/下载备份 → 永久删除笔记 → 上传备份 → 合并恢复 → 搜索并校验正文；同一 `job_id` 重复创建返回同一份校验通过的备份。**通过。**
- `tests/e2e/core.spec.ts`（Playwright）：桌面新建/编辑/刷新/搜索；390px 移动端编辑器无横向溢出。**2 passed。**
- `tests/manual/ui-regression.mjs`：面包屑显示当前空间、标题占位非斜体、侧栏热区 24px、文件夹菜单创建子文件夹、主题卡无内联颜色、移动端 toast 18px、键盘焦点可见。**通过。**
- `tests/manual/cache-isolation-test.mjs`：普通登出保留同账户缓存；切换账户清除上一账户缓存；显式清除删除 IndexedDB 与 auth/workspace 键。**通过。**
- `tests/manual/security-audit.mjs`：**66 passed, 0 failed**。
- `tests/manual/concurrency-test.mjs`、`first-admin-test.mjs`、`backup-limits-test.mjs`：**通过**。

## 2026-11-09 补充安全回归

- 并发保存：行锁 + 条件版本更新；`concurrency-test.mjs` 验证一成功一 409。
- 并发首次注册：advisory lock；`first-admin-test.mjs` 在临时数据库/API 上验证只有一个 admin。
- TOTP/备用码：原子消费；`concurrency-test.mjs` 验证并发只成功一次且重放失败。
- 备份：`backup-limits-test.mjs` 验证条目数、单条目、压缩比、结构无效均被拒绝。
- 缓存隔离：`cache-isolation-test.mjs` 验证切换账户清除旧缓存、显式登出清除 IndexedDB。
- 客户端 IP：nginx 覆盖 `X-Forwarded-For` 为 `CF-Connecting-IP`，Fastify `TRUST_PROXY=127.0.0.1`；已用伪造 XFF 验证不会写入审计。

- `tests/manual/cross-tab-sync-smoke.mjs`：两个标签页同笔记，干净标签自动更新；脏标签显示远端更新提示并保留本地修改。
- `tests/manual/pwa-update-smoke.mjs`：同构建 waiting worker 不提示；新构建提示；关闭左上、图标贴标题、操作按钮左下；分享路由不提示。
- `tests/manual/notification-caption-smoke.mjs`：未读通知浅绿背景/摘要折叠/展开已读、全部笔记计数稳定、编辑器 caption 可见、分享/打印 caption 居中、图片预览按钮尺寸。
- `tests/manual/authenticated-smoke.mjs`：管理员 6 个页签、2FA 重认证、移动设置 3 列、PWA SW。

## 2026-12-07 编辑器模式与 Markdown 往返回归（0.3.5）

- `npm run typecheck`、`npm test`：**shared 17 / server 26 / web 14 全通过**；`npm run build` 成功；`/health` 200。
- 集成：`postgres-api`、`encrypted-space`、`jobs-recovery` **全 PASS**。
- e2e `tests/e2e/core.spec.ts`：**2 passed**（移动端断言改为“工具栏不超 390px 视口 + 更多格式菜单可达”，旧断言 `toolbarScrolls === true` 在控件收进下拉后已过期，且与本次改动无关——stash 后原代码同样失败）。
- 生产 Playwright 复现（临时脚本，已删除）：
  - 模式：默认富文本 → 切 Markdown → 关闭/重开 **保持 Markdown**；切回富文本 → 关闭/重开 **保持富文本**；删除 per-note key 回退到 `defaultNoteFormat`。
  - 往返 5 组：单换行、`Para\n---\nPara`、空行分隔分隔线、`#`/`##` 标题、`重要提示\n----------` —— **全部不再产生标题、不再合并行、分隔线稳定输出 `---`**。
- 测试通知与测试会话已清理。



- **代码块语法高亮颜色硬编码**：暂不迁移到 token，属于长期视觉技术债；如统一主题需同时检查 light/dark 两套高亮。
- **OCR / ENEX 导入仍使用 AdmZip**：导入解析仍会把 ZIP 读入内存；工作区备份恢复已改为 yauzl 流式，导入侧后续再迁移。
- **搜索 N+1 查询**：1 万篇规模下当前性能已达标，暂不重写；更大规模需改为单次聚合/物化视图。
- **文件夹恢复丢失 position 号**：恢复后按现有排序回退，后续版本应持久化并恢复原 position。
- **语音输入提示条闪烁风险**：理论存在，除非复现并影响核心编辑流程，暂不处理。

## 2026-12-09 会话续期与设备隔离回归（0.3.6）

- `npm run typecheck`、`npm test`：**shared 17 / server 31 / web 18 全通过**；`npm run build` 成功。
- 单测新增：`apps/server/src/auth.test.ts` 续期重发 Cookie / 健康会话不动 Cookie / `shouldRenewSession` 三态 / `classifySessionDenial` 四态 / 被拒 Cookie 诊断查询；`apps/web/src/stores/auth.test.ts`（4 项）过期标记、**草稿与 `nh-last-user-id` 保留**、重新登录清标志、显式登出不算过期。
- 新集成 `tests/integration/session-lifecycle.mjs`（临时数据库 + 独立 API 进程）**全 PASS**：
  - 会话压到剩余 2 天 → 请求后 `expires_at` 推到 29 天以上 **且同一响应重发 Cookie**；
  - 剩余 25 天的健康会话 → 不产生 `Set-Cookie`、到期时间不变；
  - UA+IP 匹配的旧会话被归入设备但 `revoked_at` 为空、Cookie 仍 200；
  - 该设备**第二次**登录仍不吊销它（`adopted_at` 保护）；
  - 设备轮换后被替换令牌 401、最新令牌 200（原有语义未回退）。
- 旧集成 `postgres-api`、`encrypted-space`、`jobs-recovery` 全 PASS（迁移 `019_session_adoption.sql` 幂等）。
- 登记的可诊断性：`journalctl -u 360note | grep "session cookie rejected"` 可看到 `reason`（unknown/revoked/expired/user-unavailable）、`userId`、`expiresAt`、`path`。
- 待人工验证：真机上“编辑中被登出”的复现已无路径（需闲置 30 天或显式吊销才会登出）；PWA 安装提示、1 万篇压测、真实 SMTP 仍按既有清单人工验证。

## 2026-12-11 AI 接入：MCP / CLI / Skills 回归（0.4.0）

- `npm run typecheck`、`npm test`：**shared 17 / server 31 / web 18 / cli 5 全通过**；`npm run build` 成功。
- 新集成 `tests/integration/mcp.mjs`（临时数据库 + 独立 API 进程 + 真实 CLI 二进制）**全 PASS**：
  - 令牌可读 `/api/auth/me`、`/api/workspaces`，仍不能读 `/api/tokens`（403）；
  - MCP `initialize` / `tools/list`（13 个工具、schema 均为 object）/ `notifications/initialized`（202）；
  - `whoami`、`list_folders`、`create_note`、`get_note`、`list_notes`、`search_notes`、`list_tags`；
  - `update_note` 版本 +1，旧 `baseVersion` 返回 `isError` 且正文未被覆盖；
  - `create_share_link` 生成的 URL 可通过 `/api/public/shares/:token` 读取同一正文；
  - `upload_attachment` base64 上传后 `/api/attachments/:id/content` 字节一致；
  - 只读令牌读工具成功、写工具 `isError` 且提示 `notes:write`；
  - `trash_note` → `list_notes(filter=trash)` → `restore_note`；
  - CLI `login` / `whoami --json` / `workspace list --json` / `note read` / `search --json` / `note update --base-version` / `share`；
  - MCP 与 CLI 读写同一账号状态一致。
- 旧集成 `postgres-api`、`encrypted-space`、`jobs-recovery`、`session-lifecycle` 全 PASS（分享创建与附件上传的抽取未改变行为）。
- 安全清单：令牌仍受 `notes:read` / `notes:write` scope 与工作区角色约束；MCP 按工具校验而不是按 HTTP 方法；分享仍检查分享停用、vault、加密笔记、回收站与所有者权限；附件仍检查 `canEdit`、vault 锁定、尺寸与 MIME；全程写审计。
- 可发现性：`GET /llms.txt` 200、`Content-Type: text/plain`；设置 → API 显示 MCP 端点；`skills/360note` 可直接复制到 `.agents/skills/360note`。
- 待人工验证：真实 Claude Code / Codex / Cursor 客户端连接 MCP；CLI 在 macOS/Windows 终端；npm 发布尚未执行（从仓库安装）。

## 2026-12-12 AI 接入体验收尾（0.4.1）

- `npm run typecheck`、`npm test`：**shared 17 / server 31 / web 18 / cli 5 全通过**；`npm run build` 成功。
- 新集成 `tests/integration/share-ai.mjs`（临时数据库 + 独立 API 进程）**全 PASS**：
  - `/s/:token` 无 JS HTML 含完整正文、`script[data-share-bootstrap]`、`<link rel=alternate>`、`X-Robots-Tag: noindex`；
  - `?format=markdown` 返回 `text/markdown`，标题/正文/绝对附件 URL 正确，`ETag` 命中返回 304，`Accept: text/markdown` 协商成功；
  - `?format=json` 与公共 API 一致；
  - 编辑分享通过公开 API 更新后，Markdown 立即反映；
  - 密码分享 HTML 不含标题/正文，Markdown 返回 401，`x-share-access` 解锁后可读；
  - 不存在的分享的机器格式返回 404。
- 安全：分享页仍 noindex；密码分享在解锁前不泄露任何正文/标题；附件 URL 仅在内容引用时暴露；编辑仍走 `baseVersion` 乐观锁。
- 可发现性：令牌弹窗提供含令牌的 MCP 配置、AI 说明、CLI 命令；AI 工具卡片提供接入说明弹窗；`/llms.txt` 更新分享链接机器格式。
- 生产修复验证：Nginx `location ^~ /s/` 由静态 shell 改为反代 Node 后，`https://360note.com/s/<token>` 与 `https://360biji.com/s/<token>` 的 HTML、`?format=markdown`、`?format=json` 均返回正文；无 JS HTML 含完整 Markdown 渲染结果。
- 设置页实测（Playwright，生产）：创建令牌弹窗包含 MCP 配置（含令牌）、AI 说明（含令牌）、CLI 命令；接入说明弹窗包含 MCP JSON 模板、聊天型 AI 用分享链接、CLI/Skills。测试令牌与测试笔记/分享已删除，未读通知已清理。
- 待人工验证：真实聊天 AI（ChatGPT/Claude 网页版）抓取分享链接的正文；token 弹窗复制内容在目标客户端可用。
