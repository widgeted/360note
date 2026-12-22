# 360biji.com 国内节点部署（Phase 1）

> 目标：`360biji.com` 的 HTML、静态资源和附件请求走国内服务器；`360note.com` 继续走当前服务器；两个域名共用同一个 PostgreSQL 主库、同一个账户/笔记/分享数据和同一个 S3 附件存储。
>
> 这不是双主数据库，也不是独立数据副本。国内节点只是第二个应用节点，数据库写入始终进入当前服务器上的唯一主库。

## 当前已完成的部署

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
- 国内 Nginx 已使用 Let's Encrypt 证书（DNS-01，证书路径 `/etc/letsencrypt/live/360biji.com/`）；Cloudflare DNS 已指向国内节点，SSL 模式为 **Full (strict)**。
- 源站 ACL 只允许 Cloudflare 网段和本机访问；`360biji.com` 和 `www.360biji.com` 均已切换到 `106.54.39.248`。

## 架构

```text
360biji.com -> Cloudflare -> 国内 Nginx -> 国内 Node 8787
                                      │
                                      ├─ SSH 隧道 5433 -> 当前 PostgreSQL 主库
                                      └─ SSH 隧道 8788 -> 当前 Node 8787（备份接口）

360note.com -> Cloudflare -> 当前 Nginx -> 当前 Node 8787 -> 当前 PostgreSQL 主库
                                                      └─ 同一 S3 附件/媒体 Bucket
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

## Cloudflare 配置（已完成）

本次使用的 Token 权限：

- Zone — Read — `360biji.com`
- DNS — Edit — `360biji.com`
- SSL and Certificates — Edit — `360biji.com`
- Zone Settings — Edit — `360biji.com`（用于切换 SSL 模式）

Token 的 Zone Resources 只授予 `360biji.com`。该 Token 已保存到国内服务器 `/etc/letsencrypt/cloudflare.ini`，用于 Let's Encrypt DNS-01 证书续期；**不要直接删除**。如需轮换，请新建一个仅含 DNS Edit 的 Token，更新该文件后再删除旧 Token。

已完成的操作：

1. 将 `360biji.com` 和 `www.360biji.com` 的 A 记录指向 `106.54.39.248`，保持橙色 Cloudflare 代理。
2. 使用 Cloudflare DNS-01 签发 Let's Encrypt 证书（`/etc/letsencrypt/live/360biji.com/`）。
3. 把 `/etc/nginx/sites-available/360biji.com.conf` 的证书路径改为 Let's Encrypt 证书。
4. Cloudflare SSL/TLS 模式保持 **Full (strict)**。
5. `Always Use HTTPS` 保持开启；确认没有 DNS-only 的 360biji 记录。
6. 已验证：
   - `https://360biji.com/health` 返回 200；
   - 首页标题为 `360笔记`；
   - 静态 `/assets/*`、`/sw.js`、`/offline.html` 返回 200；
   - `/api/public/config` 返回 `publicOrigin=https://360biji.com`；
   - 用同一账户在两个域名分别登录，笔记/附件/分享数据一致；
   - 备份下载/恢复接口可用（代理到当前节点）。
7. 当前证书由 certbot 自动续期；Cloudflare 边缘到源站使用 Full (strict)。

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

1. 把 Cloudflare 的 `360biji.com` A 记录改回当前服务器 IP；
2. 停止 `360biji.service` 和 `360biji-tunnel.service`；
3. 当前服务器上的 `360biji.com` vhost 保留，数据库和 S3 无需回滚；
4. 观察两个域名健康状态。

## 尚未完成 / 注意事项

- Cloudflare DNS、Let's Encrypt 证书和 Full (strict) 已完成；当前公网 `360biji.com` 指向 `106.54.39.248`。
- Cloudflare Token 仍用于证书续期，保存在 `/etc/letsencrypt/cloudflare.ini`；请妥善保护并按需轮换。
- 国内 Nginx 已使用 Let's Encrypt 证书；Cloudflare 使用 Full (strict)。
- 国内实例 `OCR_ENABLED=false`；需要 OCR/PDF 时再安装 tesseract/pdftotext/Chromium 并开启。
- 两个域名分别登录；`__Host-` Cookie 和 PWA 缓存按域名隔离。
- 分享链接按创建域名生成；旧链接不会自动迁移。
- 国内节点和当前节点的自动备份/清理任务不能重复运行，`SCHEDULER_LEADER=false` 已设置。
