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

## 5. 机器可读说明

`https://360note.com/llms.txt` 汇总 REST、MCP、CLI 与分享链接的用法。
分享链接 `/s/<token>` 是能力链接：拿到链接的人可以读取；评论/编辑权限与密码由创建者决定。

## 6. 安全边界

- MCP/CLI 不绕过工作区角色、分享停用、vault 锁定、限流。
- 加密空间需要浏览器内空间密码，API 令牌无法读取。
- 分享链接默认 noindex，但仍是能力链接；不要公开张贴。
- 只读令牌不能调用写工具；MCP 按工具而不是按 HTTP 方法校验 scope。
