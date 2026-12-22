# 360biji.com 国内节点部署（Cloudflare Tunnel）

> 目标：`360biji.com` 的 HTML、静态资源和附件请求走国内服务器；`360note.com` 继续走当前服务器；两个域名共用同一个 PostgreSQL 主库、同一个账户/笔记/分享数据和同一个 S3 附件存储。
>
> 这不是双主数据库，也不是独立数据副本。国内节点只是第二个应用节点，数据库写入始终进入当前服务器上的唯一主库。

## 当前状态（2026-12-22）

- 国内节点应用、隧道、Nginx、证书均已部署。
- `360biji.com` / `www.360biji.com` 通过 **Cloudflare Tunnel** 回源到国内节点（Tunnel ID `23d29f91-dc82-47b7-94ea-2f4ec1696cf9`）。
- DNS 为 CNAME → `23d29f91-dc82-47b7-94ea-2f4ec1696cf9.cfargotunnel.com`，代理开启。
- 国内节点 `SCHEDULER_LEADER=false`；备份文件接口代理到当前节点。
- 生产验证：`/health`、首页、`/assets/*`、`/sw.js`、`/offline.html`、`/login`、`/about`、`/api/public/config` 均 200；备份接口未登录返回 401（已正确代理）。

## 为什么用 Tunnel（而不是 A 记录直连）

2026-12-22 曾把 A 记录指向 `106.54.39.248`，约 15 分钟后 Cloudflare 回源稳定返回 **525**。证据：

- 外部 `SNI=360biji.com`：TCP 建立后立刻 RST，拿不到证书；
- 外部 `SNI=www.360biji.com`：同样 RST；
- 外部 `SNI=www.baidu.com` / `360note.com` / 随机域名 / 不带 SNI：正常返回证书（默认 vhost，证书同样是 `CN=360biji.com`）；
- 国内服务器自身私网 hairpin `SNI=360biji.com`：正常（403 是 ACL）；
- 国内服务器 80 端口从公网可正常访问。

结论：**国内运营商网络对 `360biji.com` 的入站 TLS 做了 SNI 级阻断**（该域名无大陆 ICP），不是 Nginx/证书问题。

Tunnel 让国内节点**主动出站**连接 Cloudflare 边缘，公网不再有入站 443，因此绕过 SNI 阻断。已确认国内服务器出站到 `region1/2.v2.argotunnel.com:7844` 和 `api.cloudflare.com` 均正常。

## 架构

```text
360biji.com / www.360biji.com
  -> Cloudflare edge (TLS, 代理)
  -> Cloudflare Tunnel (cloudflared 主动出站，QUIC)
  -> 国内 nginx 127.0.0.1:8081
       ├─ /            -> 国内 Node 8787（应用 + 静态资源）
       ├─ /api/...     -> 国内 Node 8787
       └─ 备份文件接口 -> 8788 -> 当前 Node 8787（本地备份文件）
  -> 国内 Node 通过 SSH 隧道 5433 -> 当前 PostgreSQL 主库

360note.com -> Cloudflare -> 当前 Nginx -> 当前 Node 8787 -> 当前 PostgreSQL 主库
```

## 国内节点组件

- 国内服务器：`106.54.39.248`（Ubuntu 26.04，4 vCPU / 8GB）。
- 项目目录：`/www/wwwroot/360biji.com`。
- 运行用户：`note360`。
- 应用端口：`127.0.0.1:8787`，由 `360biji.service` 管理。
- 数据库/API 隧道：`360biji-tunnel.service`，通过 SSH 本地转发：
  - `127.0.0.1:5433 -> 当前服务器 127.0.0.1:5432`（PostgreSQL）
  - `127.0.0.1:8788 -> 当前服务器 127.0.0.1:8787`（当前 API，用于备份文件接口）
- 国内 Nginx：`/etc/nginx/sites-available/360biji.com.conf`
  - `127.0.0.1:8081`：Tunnel 内部入口（loopback only）
  - `:80` / `:443`：保留用于本地检查和应急；公网不会命中（运营商 SNI 阻断）
  - 公共配置在 `/etc/nginx/snippets/360biji-app.conf`，`real_ip` 在 `360biji-realip.conf` / `360biji-realip-tunnel.conf`
- Cloudflare Tunnel：`360biji-cf-tunnel.service`
  - 二进制：`/usr/local/bin/cloudflared`（2026.12.2）
  - Token：`/etc/cloudflared/tunnel.env`（root:root, 0600，`TUNNEL_TOKEN=...`）
  - 配置源：`cloudflare`（远端管理），ingress 在 Cloudflare 控制台/API 中维护
- 应用环境文件：`/etc/360note/360biji.env`（root:note360, 0640）。
- `SCHEDULER_LEADER=false`：国内节点不会重复执行自动备份、整站备份、清理、OCR 恢复和恢复演练。
- 附件/媒体写入当前共享 S3 Bucket；生产库中已无 `storage_key NOT LIKE 's3:%'` 的附件。

## Cloudflare Tunnel 配置

Tunnel：`360biji`，ID `23d29f91-dc82-47b7-94ea-2f4ec1696cf9`，`config_src=cloudflare`。

Ingress（顺序敏感，最后一条是兜底）：

```json
[
  { "hostname": "360biji.com",     "service": "http://127.0.0.1:8081" },
  { "hostname": "www.360biji.com", "service": "http://127.0.0.1:8081" },
  { "service": "http_status:404" }
]
```

DNS：

| 记录 | 类型 | 内容 | 代理 |
| --- | --- | --- | --- |
| `360biji.com` | CNAME | `23d29f91-dc82-47b7-94ea-2f4ec1696cf9.cfargotunnel.com` | 开启 |
| `www.360biji.com` | CNAME | `23d29f91-dc82-47b7-94ea-2f4ec1696cf9.cfargotunnel.com` | 开启 |

修改 ingress 的 API：

```bash
curl -X PUT \
  -H "Authorization: Bearer $CF_ACCOUNT_TOKEN" \
  -H 'Content-Type: application/json' \
  --data '{"config":{"ingress":[{"hostname":"360biji.com","service":"http://127.0.0.1:8081"},{"hostname":"www.360biji.com","service":"http://127.0.0.1:8081"},{"service":"http_status:404"}]}}' \
  "https://api.cloudflare.com/client/v4/accounts/$CF_ACCOUNT_ID/cfd_tunnel/23d29f91-dc82-47b7-94ea-2f4ec1696cf9/configurations"
```

Token 说明：

- 创建 Tunnel 用的是**账户级** Token（Account → Cloudflare Tunnel: Edit）。该 Token 权限较宽，**只用于本次创建，完成后应在控制台删除**。
- 日常运行只需要 Tunnel Token（`/etc/cloudflared/tunnel.env`），它只对本 Tunnel 有效。
- DNS 变更用的是 Zone 级 Token（保存在 `/etc/letsencrypt/cloudflare.ini`，同时用于 Let's Encrypt DNS-01 续期）。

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

## 源站安全

- Tunnel 入口只监听 `127.0.0.1:8081`，不对外开放。
- 国内 Nginx 的 `:80` / `:443` 仍然只允许 Cloudflare 网段和本机访问；即使将来恢复 A 记录直连也不会裸奔。
- PostgreSQL 5432 不开放公网；数据库只通过 SSH 隧道访问。
- `cloudflared` 以 root 运行但启用了 `NoNewPrivileges` / `ProtectSystem=strict` / `ProtectHome` / `PrivateTmp`。

## 备份与恢复边界

- 当前 PostgreSQL 是唯一主库；国内节点不创建独立数据库。
- 工作区备份、整站备份文件仍在当前服务器本机；国内节点通过 `8788` 代理使用这些接口。
- 附件/媒体在共享 S3；国内节点上传/读取同一对象。
- 自动备份/整站备份/恢复演练只由当前节点执行。
- 如果当前服务器故障，国内节点无法写数据库；应切回当前服务器或按运维手册恢复主库，不能在国内节点独立提升数据库。

## 回滚

1. 把 Cloudflare 的 `360biji.com` / `www.360biji.com` 改回 A 记录 `101.36.107.213`（代理开启），删除 Tunnel CNAME；
2. `systemctl stop 360biji-cf-tunnel.service`；
3. 需要时停止 `360biji.service`、`360biji-tunnel.service`；
4. 当前服务器上的 `360biji.com` vhost 保留，数据库和 S3 无需回滚；
5. 观察两个域名健康状态。

## 运行注意事项

- 不要把 A 记录指回 `106.54.39.248`：境内运营商会重置 SNI 为 `360biji.com` 的入站 TLS，表现为 Cloudflare 525。公网入口必须是 Tunnel CNAME。
- `cloudflared` 挂掉由 systemd 自动重启（`Restart=always`）。
- Tunnel Token 泄露等于该 Tunnel 可被冒用，轮换方式：删除 Tunnel 重建并更新 `/etc/cloudflared/tunnel.env`。
- 国内实例 `OCR_ENABLED=false`；需要 OCR/PDF 时再安装 tesseract/pdftotext/Chromium 并开启。
- 两个域名分别登录；`__Host-` Cookie 和 PWA 缓存按域名隔离。
- 分享链接按创建域名生成；旧链接不会自动迁移。
- 国内节点和当前节点的自动备份/清理任务不能重复运行，`SCHEDULER_LEADER=false` 已设置。
