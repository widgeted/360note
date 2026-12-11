import { useEffect, useState } from 'react';
import { Bookmark, Check, Copy, KeyRound, Plus, Terminal, Trash2 } from 'lucide-react';
import type { ApiToken } from '@360note/shared';
import { api } from '../../lib/api';
import { useAuthStore } from '../../stores/auth';
import { useT } from '../../lib/i18n';
import { useIsMobile } from '../../lib/useMediaQuery';
import { copyText, formatRelativeShort } from '../../lib/utils';
import { Modal } from '../Modal';
import { toast } from '../../stores/toast';
import { LoadFailure } from '../LoadFailure';

export default function ApiSettings() {
  const t = useT();
  const isMobile = useIsMobile();
  const [tokens, setTokens] = useState<ApiToken[]>([]);
  const [name, setName] = useState('');
  const [creating, setCreating] = useState(false);
  const [writeAccess, setWriteAccess] = useState(false);
  const [newToken, setNewToken] = useState<string | null>(null);
  const [revokeId, setRevokeId] = useState<string | null>(null);
  const [copied, setCopied] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [aiHelpOpen, setAiHelpOpen] = useState(false);

  useEffect(() => {
    void load();
  }, []);

  async function load() {
    try {
      const response = await api.get<{ tokens: ApiToken[] }>('/api/tokens');
      setTokens(response.tokens);
      setLoadError(null);
    } catch (error) {
      setLoadError((error as Error).message);
    }
  }

  async function create() {
    if (!name.trim()) return;
    setCreating(true);
    try {
      const response = await api.post<{ token: string; id: string; scopes: string[] }>('/api/tokens', { name: name.trim(), scopes: writeAccess ? ['notes:read', 'notes:write'] : ['notes:read'] });
      setNewToken(response.token);
      setName('');
      await load();
    } catch (error) {
      toast('error', t('创建失败'), (error as Error).message);
    } finally {
      setCreating(false);
    }
  }

  async function revoke(id: string) {
    if (revokeId !== id) {
      setRevokeId(id);
      return;
    }
    try {
      await api.delete(`/api/tokens/${id}`);
      await load();
      setRevokeId(null);
      toast('success', t('令牌已撤销'));
    } catch (error) {
      toast('error', t('操作失败'), (error as Error).message);
    }
  }

  async function copy(value: string, id: string) {
    await copyText(value);
    setCopied(id);
    setTimeout(() => setCopied(null), 1600);
  }

  const origin = window.location.origin;
  const mcpConfig = newToken
    ? JSON.stringify(
        {
          mcpServers: {
            '360note': {
              type: 'http',
              url: `${origin}/api/mcp`,
              headers: { Authorization: `Bearer ${newToken}` },
            },
          },
        },
        null,
        2,
      )
    : '';
  const aiPrompt = newToken
    ? `你可以通过 360note MCP 服务器访问我的笔记。\n端点：${origin}/api/mcp\n请求头：Authorization: Bearer ${newToken}\n请先调用 whoami 和 list_workspaces 了解我的空间；读取用 get_note，修改用 update_note 并带上读取到的 baseVersion；版本冲突时重新读取、合并后再写。不要修改我没有要求的笔记，也不要把令牌写进笔记。`
    : '';
  const cliLogin = newToken ? `360note login --token ${newToken} --url ${origin}` : '';
  const mcpTemplate = JSON.stringify(
    {
      mcpServers: {
        '360note': {
          type: 'http',
          url: `${origin}/api/mcp`,
          headers: { Authorization: 'Bearer <TOKEN>' },
        },
      },
    },
    null,
    2,
  );
  const promptTemplate = `你可以通过 360note MCP 服务器访问我的笔记。\n端点：${origin}/api/mcp\n请求头：Authorization: Bearer <TOKEN>\n请先调用 whoami 和 list_workspaces 了解我的空间；读取用 get_note，修改用 update_note 并带上读取到的 baseVersion；版本冲突时重新读取、合并后再写。不要修改我没有要求的笔记，也不要把令牌写进笔记。`;
  const bookmarklet = `javascript:(()=>{const u=location.href,t=document.title,s=window.getSelection()?.toString()||'';window.open('${origin}/clip?url='+encodeURIComponent(u)+'&title='+encodeURIComponent(t)+'&text='+encodeURIComponent(s),'_blank')})()`;
  const curlExample = `curl -H "Authorization: Bearer nh_xxx" \\\n  "${origin}/api/notes?workspaceId=YOUR_WORKSPACE_ID&filter=all"`;

  return (
    <>
      <h1 className="settings-title">{t('API 与集成')}</h1>
      <p className="settings-subtitle">{t('用令牌连接脚本、剪藏工具或你自己的应用。令牌只显示一次，权限遵循最小化原则。')}</p>

      <section className="settings-section">
        <div className="settings-section-head">
          <span className="settings-section-title">{t('API 令牌')}</span>
          <span className="settings-section-desc">{t('笔记读写权限')}</span>
        </div>
        <div className="setting-inline-form" style={{ marginBottom: 14 }}>
          <div className="field">
            <label>{t('令牌名称')}</label>
            <input className="input" value={name} onChange={(event) => setName(event.target.value)} placeholder={t('例如：我的脚本')} maxLength={80} />
          </div>
          <button type="button" className="btn btn-primary btn-sm" onClick={create} disabled={creating || !name.trim()}>
            {creating ? <span className="spinner" /> : <Plus size={13} />} {t('创建令牌')}
          </button>
        </div>
        <label className="checkbox-row" style={{ marginBottom: 14 }}>
          <input type="checkbox" checked={writeAccess} onChange={(event) => setWriteAccess(event.target.checked)} />
          <span>
            <strong style={{ color: 'var(--text-soft)' }}>{t('允许写入笔记')}</strong>
            <span className="field-hint" style={{ display: 'block' }}>{t('关闭后令牌只能读取笔记、搜索和导出。')}</span>
          </span>
        </label>
        {loadError ? (
          <LoadFailure message={loadError} onRetry={() => void load()} />
        ) : tokens.length === 0 ? (
          <div className="context-empty">{t('暂无令牌')}</div>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
            {tokens.map((token) => (
              <div key={token.id} className="setting-card" style={{ display: 'flex', alignItems: 'center', gap: 10, padding: 10 }}>
                <KeyRound size={14} style={{ color: 'var(--text-tertiary)' }} />
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ fontSize: 13, fontWeight: 560 }}>{token.name} <span className="mono" style={{ fontWeight: 400, color: 'var(--text-tertiary)', fontSize: 13 }}>{token.prefix}…</span></div>
                  <div style={{ fontSize: 13, color: 'var(--text-tertiary)', marginTop: 2 }}>
                    {token.revokedAt ? t('已撤销') : token.lastUsedAt ? `${t('最后使用')} ${formatRelativeShort(token.lastUsedAt)}` : t('尚未使用')} · {token.scopes.join(', ')}
                  </div>
                </div>
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  onClick={() => void revoke(token.id)}
                  disabled={Boolean(token.revokedAt)}
                  style={revokeId === token.id ? { color: 'var(--red)', background: 'var(--red-soft)' } : undefined}
                >
                  {revokeId === token.id ? <Check size={12} /> : <Trash2 size={12} />} {revokeId === token.id ? t('再次点击确认') : ''}
                </button>
              </div>
            ))}
          </div>
        )}
      </section>

      <section className="settings-section">
        <div className="settings-section-head">
          <span className="settings-section-title">{t('网页剪藏')}</span>
          <span className="settings-section-desc">{t('浏览器书签')}</span>
        </div>
        <p className="setting-note">
          {isMobile
            ? t('移动端可以复制下面的脚本，在桌面浏览器中创建书签；也可以直接打开剪藏页面手动粘贴网址与文字。')
            : t('把下面的脚本拖到书签栏，或复制后新建一个书签。在任意网页点击它，就会打开 360笔记的剪藏页面，并预填标题、网址与选中的文字。')}
        </p>
        <div className="share-link-box" style={{ marginTop: 10 }}>
          <Bookmark size={13} style={{ color: 'var(--text-tertiary)', flex: 'none' }} />
          <input readOnly value={bookmarklet} onFocus={(event) => event.target.select()} />
          <button type="button" className="btn btn-secondary btn-sm" onClick={() => void copy(bookmarklet, 'bookmarklet')}>
            {copied === 'bookmarklet' ? <Check size={12} /> : <Copy size={12} />} {t('复制')}
          </button>
        </div>
        <div className="setting-note" style={{ marginTop: 6 }}>{t('剪藏页面需要登录 360笔记。脚本不会在第三方页面发送你的 Cookie。')}</div>
      </section>

      <section className="settings-section">
        <div className="settings-section-head">
          <span className="settings-section-title"><Terminal size={13} style={{ display: 'inline', marginRight: 5 }} />{t('API 文档')}</span>
          <span className="settings-section-desc">REST · JSON</span>
        </div>
        <p className="setting-note">{t('用 Bearer 令牌调用接口。令牌拥有当前账户的读写权限，请不要把它提交到公开仓库。')}</p>
        <div className="code-block" style={{ marginTop: 10 }}>{curlExample}</div>
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8, marginTop: 10 }}>
          <div className="setting-card">
            <div className="setting-row-title mono" style={{ fontSize: 13 }}>GET /api/notes</div>
            <p className="setting-note">{t('列出笔记，支持 workspaceId、filter、q、limit、offset。')}</p>
          </div>
          <div className="setting-card">
            <div className="setting-row-title mono" style={{ fontSize: 13 }}>POST /api/notes</div>
            <p className="setting-note">{t('创建笔记，正文使用 Markdown。')}</p>
          </div>
          <div className="setting-card">
            <div className="setting-row-title mono" style={{ fontSize: 13 }}>GET /api/search</div>
            <p className="setting-note">{t('全文搜索标题、正文、标签与附件名。')}</p>
          </div>
          <div className="setting-card">
            <div className="setting-row-title mono" style={{ fontSize: 13 }}>GET /api/export</div>
            <p className="setting-note">{t('导出整个空间为 ZIP。')}</p>
          </div>
        </div>
      </section>

      <section className="settings-section">
        <div className="settings-section-head">
          <span className="settings-section-title"><Terminal size={13} style={{ display: 'inline', marginRight: 5 }} />{t('AI 工具（MCP / CLI / Skills）')}</span>
          <span className="settings-section-desc">MCP · JSON-RPC</span>
        </div>
        <p className="setting-note">{t('让 AI 客户端直接读写笔记。MCP 无需安装，CLI 适合脚本，Skills 教 Agent 按正确格式写入。')}</p>
        <div className="share-link-box" style={{ marginTop: 10 }}>
          <Terminal size={13} style={{ color: 'var(--text-tertiary)', flex: 'none' }} />
          <input readOnly value={`${origin}/api/mcp`} onFocus={(event) => event.target.select()} aria-label={t('MCP 端点')} />
          <button type="button" className="btn btn-secondary btn-sm" onClick={() => void copy(`${origin}/api/mcp`, 'mcp-endpoint')}>
            {copied === 'mcp-endpoint' ? <Check size={12} /> : <Copy size={12} />} {t('复制')}
          </button>
        </div>
        <p className="setting-note" style={{ marginTop: 6 }}>{t('用同一个令牌连接。只读令牌只能读取；创建、修改、分享和上传需要 notes:write。')}</p>
        <div style={{ marginTop: 10 }}>
          <button type="button" className="btn btn-secondary btn-sm" onClick={() => setAiHelpOpen(true)}>{t('查看接入说明')}</button>
        </div>
        <p className="setting-note" style={{ marginTop: 8 }}>
          {t('CLI：在仓库中构建 packages/cli 后运行 360note login --token …；Skills：skills/360note 安装到 .agents/skills/360note。')}{' '}
          <a href="/llms.txt" target="_blank" rel="noreferrer">{t('机器可读说明')}</a>
        </p>
      </section>

      <div className="banner banner-warning">
        <KeyRound size={15} />
        <div>{t('令牌等同于密码。如果令牌泄露，请立即撤销并创建新的。所有 API 请求仍受空间角色与限流约束。')}</div>
      </div>

      <Modal
        open={Boolean(newToken)}
        onClose={() => setNewToken(null)}
        title={t('令牌只显示一次')}
        description={t('请立即复制并保存在安全位置。关闭后无法再次查看。')}
        size="sm"
        closeOnOverlay={false}
        footer={<button type="button" className="btn btn-primary btn-sm" onClick={() => setNewToken(null)}>{t('我已保存')}</button>}
      >
        <div className="share-link-box">
          <input readOnly value={newToken ?? ''} onFocus={(event) => event.target.select()} />
          <button type="button" className="btn btn-secondary btn-sm" onClick={() => newToken && void copy(newToken, 'new-token')}>
            {copied === 'new-token' ? <Check size={12} /> : <Copy size={12} />} {t('复制')}
          </button>
        </div>
        <div className="banner banner-warning" style={{ marginTop: 12 }}><KeyRound size={14} /><div>{t('不要通过邮件、聊天或截图分享令牌。')}</div></div>
        <CopyBlock
          label={t('MCP 配置（含令牌）')}
          hint={t('粘贴到 AI 客户端的 MCP 设置中；这段包含令牌，只发给可信的 AI。')}
          value={mcpConfig}
          copiedId="new-token-mcp"
          copied={copied}
          onCopy={copy}
        />
        <CopyBlock
          label={t('发给 AI 的说明（含令牌）')}
          hint={t('支持 MCP 或能调用 HTTP 的 AI 可以直接按这段说明操作。')}
          value={aiPrompt}
          copiedId="new-token-prompt"
          copied={copied}
          onCopy={copy}
        />
        <CopyBlock
          label={t('CLI 登录命令')}
          value={cliLogin}
          copiedId="new-token-cli"
          copied={copied}
          onCopy={copy}
        />
      </Modal>

      <Modal
        open={aiHelpOpen}
        onClose={() => setAiHelpOpen(false)}
        title={t('连接 AI 客户端')}
        description={t('两种方式：支持 MCP 的客户端使用端点 + 令牌；聊天型 AI 使用分享链接。')}
        size="md"
        footer={<button type="button" className="btn btn-primary btn-sm" onClick={() => setAiHelpOpen(false)}>{t('关闭')}</button>}
      >
        <div className="settings-section" style={{ marginTop: 0 }}>
          <div className="settings-section-head"><span className="settings-section-title">{t('MCP（推荐）')}</span><span className="settings-section-desc">HTTP · JSON-RPC</span></div>
          <p className="setting-note">{t('在客户端的 MCP / 集成设置中添加远程 HTTP 服务器。Claude Code、Codex、Cursor、opencode、Cherry Studio 等通常在“MCP / 插件 / 集成”中。')}</p>
          <CopyBlock label={t('MCP JSON（把 <TOKEN> 换成你的令牌）')} value={mcpTemplate} copiedId="help-mcp" copied={copied} onCopy={copy} />
          <p className="setting-note">{t('支持 MCP 的客户端列表与入口会随版本变化；找不到时可在客户端搜索“Remote MCP / HTTP MCP”。')}</p>
        </div>
        <div className="settings-section">
          <div className="settings-section-head"><span className="settings-section-title">{t('直接发给 AI 的说明')}</span></div>
          <p className="setting-note">{t('把下面这段连令牌一起发给支持 MCP 或能调用 HTTP 的 AI。')}</p>
          <CopyBlock label={t('AI 说明模板')} value={promptTemplate} copiedId="help-prompt" copied={copied} onCopy={copy} />
        </div>
        <div className="settings-section">
          <div className="settings-section-head"><span className="settings-section-title">{t('聊天型 AI（不支持 MCP）')}</span></div>
          <p className="setting-note">{t('用分享链接：打开笔记 → 分享，选择只读 / 可评论 / 可编辑，把链接发给 AI。分享页已在服务端渲染全文，AI 无需执行 JS；在链接后加 ?format=markdown 可获得 Markdown。')}</p>
          <p className="setting-note">{t('普通聊天 AI 通常只能阅读；评论和编辑需要能发送 HTTP 请求的 Agent。')}</p>
        </div>
        <div className="settings-section">
          <div className="settings-section-head"><span className="settings-section-title">{t('CLI / Skills')}</span></div>
          <p className="setting-note">{t('脚本与终端 Agent 用 CLI；Skills 教 Agent 正确的 Markdown 与版本规则。详见仓库 docs/AI_INTEGRATION.md。')}</p>
        </div>
      </Modal>
    </>
  );
}

function CopyBlock({
  label,
  hint,
  value,
  copiedId,
  copied,
  onCopy,
}: {
  label: string;
  hint?: string;
  value: string;
  copiedId: string;
  copied: string | null;
  onCopy: (value: string, id: string) => Promise<void>;
}) {
  const t = useT();
  return (
    <div style={{ marginTop: 12 }}>
      <div className="setting-row-title" style={{ fontSize: 13, marginBottom: 6 }}>{label}</div>
      <div className="code-block" style={{ whiteSpace: 'pre-wrap', wordBreak: 'break-word', maxHeight: 180, overflow: 'auto' }}>{value}</div>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 6 }}>
        <button type="button" className="btn btn-secondary btn-sm" onClick={() => void onCopy(value, copiedId)}>
          {copied === copiedId ? <Check size={12} /> : <Copy size={12} />} {copied === copiedId ? t('已复制') : t('复制')}
        </button>
        {hint && <span className="setting-note" style={{ margin: 0 }}>{hint}</span>}
      </div>
    </div>
  );
}
