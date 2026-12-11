# 360note AI 接入

这个目录提供让 AI 客户端安全读写 360note 的三件套：

| 方式 | 适合 | 入口 |
|---|---|---|
| MCP | Claude Code / Codex / Cursor / opencode 等支持 MCP 的客户端 | `POST /api/mcp` |
| CLI | 脚本、定时任务、终端里的 Agent | `packages/cli` (`360note`) |
| Skills | 教 Agent 正确理解 360note 的写入规则 | `skills/360note/SKILL.md` |

## 快速开始

1. 在 360note「设置 → API」创建令牌，勾选需要的权限：`notes:read`（读取）和
   `notes:write`（创建、修改、删除、分享、上传）。
2. MCP 客户端添加远程服务器：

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

   只支持本地 stdio 的客户端可以先安装 CLI，然后用 `360note mcp` 作为桥接。

3. 安装 Skill：把 `skills/360note/` 复制到项目的 `.agents/skills/360note/`，
   或用户目录 `~/.agents/skills/360note/`。

## 安全边界

- 令牌等同于密码，只显示一次；泄露后立即在「设置 → API」撤销。
- 分享链接是能力链接（capability URL），任何拿到链接的人都能读取；需要时加密码和有效期。
- 加密空间（vault）需要浏览器内输入空间密码，API 令牌无法访问。
- MCP / CLI 都遵循账号的工作区角色与限流，不会绕过权限。

更详细的工具与命令见 `skills/360note/references/`。
