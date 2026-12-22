# 360biji.com 国内节点部署（Phase 1）

> 目标：`360biji.com` 的 HTML、静态资源和附件请求走国内服务器；`360note.com` 继续走当前服务器；两个域名共用同一个 PostgreSQL 主库、同一个账户/笔记/分享数据和同一个 S3 附件存储。
>
> 这不是双主数据库，也不是独立数据副本。国内节点只是第二个应用节点，数据库写入始终进入当前服务器上的唯一主库。

## 当前状态（2026-12-22）

- 国内节点应用、隧道、Nginx、证书均已部署并通过本地验证，服务在跑。
- **公网 `360biji.com` 已回滚到当前服务器**（`101.36.107.213`），Cloudflare 代理保持开启，SSL 为 Full (strict)。
- 国内节点暂不对外：国内运营商网络会**重置 SNI 为 `360biji.com` 的入站 TLS 连接**，Cloudflare 边缘到源站的 HTTPS 无法完成（525）。详见下一节。
- 国内节点仍可随时用于：Cloudflare Tunnel 回源、内网/测试、灾备演练。

## 已完成的部署（国内服务器）

- 国内服务器：`106.54.39.248`（Ubuntu 26.04，4 vCPU / 8GB）。
- 项目目录：`/www/wwwroot/360biji.com`。
- 运行用户：`note360`。
- 应用端口：`127.0.0.1:8787`，由 `360biji.service` 管理。
- 数据库/API 隧道：`360biji-tunnel.service`，通过 SSH 本地转发：
  - `127.0.0.1:5433 -> 当前服务器 127.0.0.1:5432`（PostgreSQL）
  - `127.0.0.1:8788 -> 当前服务器 127.0.0.1:8787`（当前 API，用于备份文件接口）
- 国内 Nginx：`/etc/nginx/sites-available/360biji.com.conf`，已 reload。
- 应用环境文件：`/etc/360note/360biji.env`（root:note360, 0640）。
- 当前 `SCHEDULER_LEADER=false`：国内节点不会重复执行自动备份、整站备份、清理、OCR 恢复和恢复演练。
- 附件/媒体继续写入当前共享 S3 Bucket；国内节点不依赖本机附件目录。部署前已把当前服务器上剩余 13 个本机附件迁移到 S3，生产库中已无 `storage_key NOT LIKE 's3:%'` 的附件。
- 工作区备份、整站备份、备份恢复等文件接口通过 Nginx 代理到当前节点的 `8788`，避免国内节点读取不到当前服务器上的备份文件。
- 国内 Nginx 使用 Let's Encrypt 证书（DNS-01，`/etc/letsencrypt/live/360biji.com/`），仅在源站本地/Tunnel 场景使用。
- 源站 ACL 只允许 Cloudflare 网段和本机访问。

## 为什么没有切换到国内节点（根因）

切换当天已确认过：

- Cloudflare DNS 指向 `106.54.39.248` 后，`https://360biji.com/health` 一度返回 200（源站日志能看到 Cloudflare 回源请求）。
- 约 15 分钟后开始稳定返回 **525**（Cloudflare 到源站 TLS 握手失败）。
- 从外部机器直接连 `106.54.39.248:443`：
  - `openssl s_client -servername 360biji.com` → TCP 建立后立刻被 RST，拿不到证书；
  - `-servername www.360biji.com` → 同样被 RST；
  - `-servername www.baidu.com` / `360note.com` / 随机域名 / 不带 SNI → 正常返回证书（默认 vhost，证书同样是 `CN=360biji.com`）。
- 从国内服务器自身（`10.0.0.17` 私网地址 → 公网 IP，hairpin）连 `SNI=360biji.com` → 正常返回 403（ACL 生效，TLS 正常）。

结论：**不是 Nginx/证书问题**（同一张证书、同一个 vhost，换 SNI 就正常；本机 hairpin 也正常），而是**国内运营商网络对入站 TLS 的 SNI 做了域名级阻断**（`360biji.com` / `www.360biji.com`）。该域名没有大陆 ICP，源站在境内时 HTTPS 回源会被重置。

同时确认：

- 源站 80 端口从公网可正常访问（返回源站 Nginx 403），说明不是整体 IP 封禁；
- 国内服务器可正常访问 `api.cloudflare.com` 和 `region1.v2.argotunnel.com:7844`，说明**出站**到 Cloudflare 没有被阻断。

## 可选方案

### 方案 A：Cloudflare Tunnel（推荐，保留国内节点）

在国内节点运行 `cloudflared`，由国内节点**主动出站**连接 Cloudflare 边缘，DNS 改为 Tunnel 的 CNAME。Cloudflare 到源站不再走公网入站 443，因此不会触发 SNI 阻断。

- 优点：保留国内节点；Cloudflare 边缘做 TLS；不需要境内 ICP；不需要公网入站端口。
- 代价：需要 Cloudflare **账户级** Token（Account → Cloudflare Tunnel → Edit），当前 Zone 级 Token 不够；Tunnel 流量走 Cloudflare 回源，带宽/延迟取决于 Tunnel 链路质量。
- 步骤概要：
  1. 账户级 Token 创建 Tunnel（`cloudflared tunnel create 360biji`）；
  2. 国内节点以 systemd 服务运行 `cloudflared tunnel run --url http://127.0.0.1:8787 360biji`；
  3. DNS 增加 CNAME `360biji.com -> <tunnel-id>.cfargotunnel.com`（代理开启），删除 A 记录；
  4. `www` 同样指向该 Tunnel（或 301 到主域）；
  5. 验证 `/health`、首页、`/assets/*`、`/api/public/config`、备份代理接口。

### 方案 B：保持当前服务器（已执行）

`360biji.com` 继续由当前服务器提供，`360note.com` 不变。国内节点保留但不对外。优点：零风险、已恢复；缺点：没有国内加速效果。

### 方案 C：境内 ICP 备案

如果未来完成 `360biji.com` 的 ICP 备案，可重新评估把源站放回国内；备案前不要再次把 A 记录指向境内 IP。

## 架构（当前实际）

```text
360biji.com -> Cloudflare -> 当前 Nginx -> 当前 Node 8787 -> 当前 PostgreSQL 主库
                                                    └─ 同一 S3 附件/媒体 Bucket

360note.com -> Cloudflare -> 当前 Nginx -> 当前 Node 8787 -> 当前 PostgreSQL 主库

国内节点（暂不对外）
  360biji.service :8787 ── SSH 隧道 5433 -> 当前 PostgreSQL 主库
                        └─ SSH 隧道 8788 -> 当前 Node 8787（备份接口）
```

## 环境变量

国内实例使用：

```env
NODE_ENV=production
PORT=8787
HOST=127.0.0.1
PUBLIC_ORIGIN=https://360biji.com

# 通过 SSH 隧道连接当前主库
DATABASE_URL=postgres://note360:<db-password>@127.0.0.1:5433/note360?sslmode=disable

SESSION_SECRET=<same as current>
NOTE360_MASTER_KEY=<same as current>
NOTE360_DATA_DIR=/var/lib/360note
WEB_DIST=/www/wwwroot/360biji.com/apps/web/dist
NOTE360_ENV_FILE=/etc/360note/360biji.env
TRUST_PROXY=127.0.0.1
SCHEDULER_LEADER=false
OCR_ENABLED=false
```

当前实例保持：

```env
PUBLIC_ORIGIN=https://360note.com
SCHEDULER_LEADER=true   # 未设置时默认 true
```

不要轮换 `SESSION_SECRET` 或 `NOTE360_MASTER_KEY`；两个节点必须使用相同值。

## Cloudflare 配置

本次使用的 Token 权限：

- Zone — Read — `360biji.com`
- DNS — Edit — `360biji.com`
- SSL and Certificates — Edit — `360biji.com`
- Zone Settings — Edit — `360biji.com`（用于切换 SSL 模式）

Token 的 Zone Resources 只授予 `360biji.com`。该 Token 已保存到国内服务器 `/etc/letsencrypt/cloudflare.ini`，用于 Let's Encrypt DNS-01 证书续期；**不要直接删除**。如需轮换，请新建一个仅含 DNS Edit 的 Token，更新该文件后再删除旧 Token。

当前 DNS：

| 记录 | 类型 | 内容 | 代理 |
| --- | --- | --- | --- |
| `360biji.com` | A | `101.36.107.213` | 开启 |
| `www.360biji.com` | A | `101.36.107.213` | 开启 |

SSL/TLS 模式：**Full (strict)**；Universal SSL 证书有效。

不要在 Cloudflare 开启 China Network 或依赖未验证的国内加速；如果国内访问 Cloudflare 不稳定，需要换成已备案的国内 CDN，并重新评估源站 ACL。

## 源站安全

国内 Nginx 当前只允许：

- Cloudflare 公布的 IPv4/IPv6 网段；
- 本机 `127.0.0.1` / `::1`。

Cloudflare IP 段会更新，需要定期对照：

- https://www.cloudflare.com/ips-v4
- https://www.cloudflare.com/ips-v6

源站不要直接开放给公网，PostgreSQL 5432 不开放公网；数据库只通过 SSH 隧道访问。

## 备份与恢复边界

- 当前 PostgreSQL 是唯一主库；国内节点不创建独立数据库。
- 工作区备份、整站备份文件仍在当前服务器本机；国内节点通过 `8788` 代理使用这些接口。
- 附件/媒体在共享 S3；国内节点上传/读取同一对象。
- 自动备份/整站备份/恢复演练只由当前节点执行。
- 如果当前服务器故障，国内节点无法写数据库；应切回当前服务器或按运维手册恢复主库，不能在国内节点独立提升数据库。

## 回滚

当前公网已经回滚到当前服务器。若未来再次切换（例如启用 Tunnel）后需要回退：

1. 把 Cloudflare 的 `360biji.com` / `www.360biji.com` 记录改回 `101.36.107.213`（A 记录，代理开启），或删除 Tunnel CNAME 恢复 A 记录；
2. 停止 `360biji.service`、`360biji-tunnel.service`（如启用则停止 `cloudflared`）；
3. 当前服务器上的 `360biji.com` vhost 保留，数据库和 S3 无需回滚；
4. 观察两个域名健康状态。

## 运行注意事项

- 公网 `360biji.com` 当前指向当前服务器 `101.36.107.213`；国内节点不对外。
- 不要把 A 记录重新指回 `106.54.39.248`：境内运营商会重置 SNI 为 `360biji.com` 的入站 TLS，表现为 Cloudflare 525。
- Cloudflare Token 仍用于证书续期，保存在 `/etc/letsencrypt/cloudflare.ini`；请妥善保护并按需轮换。
- 国内实例 `OCR_ENABLED=false`；需要 OCR/PDF 时再安装 tesseract/pdftotext/Chromium 并开启。
- 两个域名分别登录；`__Host-` Cookie 和 PWA 缓存按域名隔离。
- 分享链接按创建域名生成；旧链接不会自动迁移。
- 国内节点和当前节点的自动备份/清理任务不能重复运行，`SCHEDULER_LEADER=false` 已设置。
