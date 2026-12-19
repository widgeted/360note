# AI 接入（MCP / CLI / Skills）

360note 提供三条面向 AI Agent 的接入路径，共用同一套 API 令牌与权限：

| 路径 | 入口 | 适合 |
|---|---|---|
| MCP | `POST /api/mcp` | Claude Code、Codex、Cursor、opencode 等 MCP 客户端 |
| CLI | `packages/cli`（`@360note/cli`） | 脚本、CI、终端 Agent；也可用 `360note mcp` 桥接本地 stdio 客户端 |
| Skill | `skills/360note/SKILL.md` | 教 Agent 正确读写 360note Markdown 与版本规则 |

## 1. 创建令牌

应用 → 设置 → API：

- `notes:read`：读取知识库、笔记、搜索、标签。
- `notes:write`：创建、修改、删除、恢复、分享、上传附件。

令牌只显示一次；泄露后立即撤销。令牌等同于密码，不要写入笔记或提交到仓库。

## 2. MCP

```json
{
  "mcpServers": {
    "360note": {
      "type": "http",
      "url": "https://360note.com/api/mcp",
      "headers": { "Authorization": "Bearer nh_..." }
    }
  }
}
```

只支持本地 stdio 的客户端：

```json
{
  "mcpServers": {
    "360note": { "command": "360note", "args": ["mcp"] }
  }
}
```

工具：`whoami`、`list_workspaces`、`list_folders`、`list_notes`、`search_notes`、
`get_note`、`list_tags`、`create_note`、`update_note`、`trash_note`、
`restore_note`、`create_share_link`、`upload_attachment`。

读后写：把 `get_note` 返回的 `note.version` 作为 `baseVersion` 传给
`update_note`；版本过期会被拒绝，不会覆盖别人的修改。

## 3. CLI

```bash
git clone https://github.com/widgeted/360note.git
cd 360note
npm install
npm run build -w @360note/cli
npm install -g ./packages/cli

360note login --token nh_...
360note whoami
360note note read "https://360note.com/app/note/<uuid>" > note.md
$EDITOR note.md
360note note update "https://360note.com/app/note/<uuid>" --base-version 12 --file note.md
```

`--json` 适用于所有命令；`note read` 默认只输出 Markdown 正文。
详细命令见 `skills/360note/references/cli.md`。

## 4. Skill

把 `skills/360note/` 复制到：

- 项目内：`.agents/skills/360note/`
- 用户级：`~/.agents/skills/360note/`

之后在 Codex/Claude 中可显式调用 `$360note`，或在 `AGENTS.md` 中写明优先使用该 Skill。

## 5. 傻瓜式接入（设置页）

设置 → API 创建令牌后，弹窗会直接给出三段可复制内容：

1. **MCP 配置（含令牌）**：粘贴到任何 MCP 客户端的配置里。
2. **发给 AI 的说明（含令牌）**：直接发给支持 MCP 或能调用 HTTP 的 AI。
3. **CLI 登录命令**：终端里一行完成登录。

AI 工具卡片还有“查看接入说明”，列出 MCP、聊天型 AI、CLI/Skills 三种路径。
令牌弹窗关闭后不再显示令牌；需要时应撤销旧令牌并重新创建。

## 6. 聊天型 AI 用分享链接

不支持 MCP 的聊天 AI 不需要令牌：打开笔记 → 分享，选择只读 / 可评论 / 可编辑，
把链接发给 AI 即可。分享页已服务端渲染全文，AI 不执行 JS 也能读到正文；
在链接后加 `?format=markdown`（或请求头 `Accept: text/markdown`）会返回干净
Markdown，附件 URL 为绝对地址。密码分享在解锁前不会泄露正文。

密码分享的机器访问流程：

1. `POST /api/public/shares/<token>/unlock`，请求体 `{"password":"..."}`；响应返回 `accessToken`（有效期 2 小时）。
2. 后续请求在 `x-share-access: <accessToken>` 请求头中带上它：
   - `GET /s/<token>?format=markdown` 或 `GET /s/<token>?format=json`；
   - `POST /api/public/shares/<token>/comments` 与 `PUT /api/public/shares/<token>/note`。
   浏览器中解锁会写入 `nh_share_access` Cookie，供 `/api/public/*` 使用；直接访问 `/s/...` 的机器客户端请使用请求头。
3. 公开分享的评论/编辑以链接能力 token（或解锁 token）认证，**不需要** `X-360note-CSRF` 请求头。

- 公开分享创建支持 `snapshot: true`：把当前标题/正文/版本固定为发布快照；MCP `create_share_link` 与 CLI `360note share --snapshot` 支持该选项（默认 `false` 保持旧 API 行为）。快照分享只能只读或评论，可编辑分享必须实时。所有者的分享列表 `GET /api/notes/:id/shares` 与 `PATCH /api/shares/:id {refreshSnapshot:true}` 可查看/更新快照。

普通聊天 AI 通常只能阅读；评论/编辑需要能发送 HTTP 请求的 Agent。

## 7. 机器可读说明

`https://360note.com/llms.txt` 汇总 REST、MCP、CLI 与分享链接的用法。
分享链接 `/s/<token>` 是能力链接：拿到链接的人可以读取；评论/编辑权限与密码由创建者决定。

## 8. 安全边界

- MCP/CLI 不绕过工作区角色、分享停用、vault 锁定、限流。
- 加密空间需要浏览器内空间密码，API 令牌无法读取。
- 分享链接默认 noindex，但仍是能力链接；不要公开张贴。
- 只读令牌不能调用写工具；MCP 按工具而不是按 HTTP 方法校验 scope。
