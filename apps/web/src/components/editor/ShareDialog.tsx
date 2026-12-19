import { useEffect, useState } from 'react';
import {
  CalendarDays,
  Check,
  Clock3,
  Copy,
  BookOpen,
  Edit3,
  Eye,
  Info,
  Link2,
  Link2Off,
  LockKeyhole,
  Eye as EyeIcon,
  EyeOff,
  MessageCircle,
  Plus,
  ShieldAlert,
  Trash2,
} from 'lucide-react';
import type { Note, ShareLink, SharePermission } from '@360note/shared';
import { api } from '../../lib/api';
import { useT } from '../../lib/i18n';
import { copyText, formatFullDate } from '../../lib/utils';
import { cn } from '../../lib/utils';
import { ConfirmDialog, Modal } from '../Modal';
import { toast } from '../../stores/toast';

export function ShareDialog({ note, open, onClose }: { note: Note; open: boolean; onClose: () => void }) {
  const t = useT();
  const [shares, setShares] = useState<ShareLink[]>([]);
  const [loading, setLoading] = useState(false);
  const [permission, setPermission] = useState<SharePermission>('view');
  const [advanced, setAdvanced] = useState(false);
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [expiry, setExpiry] = useState('never');
  const [customDate, setCustomDate] = useState('');
  const [creating, setCreating] = useState(false);
  const [newShare, setNewShare] = useState<ShareLink | null>(null);
  const [copied, setCopied] = useState<string | null>(null);
  const [revokeId, setRevokeId] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [snapshot, setSnapshot] = useState(true);
  const [refreshTarget, setRefreshTarget] = useState<ShareLink | null>(null);
  const [refreshingId, setRefreshingId] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setNewShare(null);
    setPermission('view');
    setPassword('');
    setExpiry('never');
    setCustomDate('');
    setAdvanced(false);
    setSnapshot(true);
    setRefreshTarget(null);
    setRevokeId(null);
    setLoadError(null);
    setLoading(true);
    api
      .get<{ shares: ShareLink[] }>(`/api/notes/${note.id}/shares`)
      .then((response) => setShares(response.shares))
      .catch((error: Error) => setLoadError(error.message))
      .finally(() => setLoading(false));
  }, [open, note.id]);

  async function create() {
    setCreating(true);
    try {
      let expiresAt: string | null = null;
      if (expiry === '1d') expiresAt = new Date(Date.now() + 86400000).toISOString();
      if (expiry === '7d') expiresAt = new Date(Date.now() + 7 * 86400000).toISOString();
      if (expiry === '30d') expiresAt = new Date(Date.now() + 30 * 86400000).toISOString();
      if (expiry === 'custom' && customDate) expiresAt = new Date(customDate).toISOString();
      const response = await api.post<{ share: ShareLink }>(`/api/notes/${note.id}/shares`, {
        permission,
        password: password.trim() || undefined,
        expiresAt,
        snapshot: permission === 'edit' ? false : snapshot,
      });
      setShares((current) => [response.share, ...current]);
      setNewShare(response.share);
      window.dispatchEvent(new Event('nh:shares-changed'));
      toast(
        'success',
        t('分享链接已创建'),
        response.share.snapshot
          ? t('这是固定快照：之后编辑不会自动公开，可在下方手动更新快照。')
          : t('这是实时分享：之后保存会立即反映到公开页。'),
      );
    } catch (error) {
      toast('error', t('创建分享失败'), (error as Error).message);
    } finally {
      setCreating(false);
    }
  }

  async function copy(share: ShareLink) {
    if (!share.url) return;
    await copyText(share.url);
    setCopied(share.id);
    setTimeout(() => setCopied(null), 1600);
  }

  async function revoke(id: string) {
    if (revokeId !== id) {
      setRevokeId(id);
      return;
    }
    try {
      await api.delete(`/api/shares/${id}`);
      setShares((current) => current.map((share) => (share.id === id ? { ...share, revokedAt: new Date().toISOString() } : share)));
      window.dispatchEvent(new Event('nh:shares-changed'));
      toast('success', t('分享链接已撤销'));
    } catch (error) {
      toast('error', t('操作失败'), (error as Error).message);
    } finally {
      setRevokeId(null);
    }
  }

  async function deleteRevoked(id: string) {
    try {
      await api.delete(`/api/shares/${id}/permanent`);
      setShares((current) => current.filter((share) => share.id !== id));
      window.dispatchEvent(new Event('nh:shares-changed'));
      toast('success', t('已删除撤销记录'));
    } catch (error) {
      toast('error', t('删除失败'), (error as Error).message);
    }
  }

  async function refreshSnapshot() {
    if (!refreshTarget) return;
    const id = refreshTarget.id;
    setRefreshingId(id);
    try {
      await api.patch(`/api/shares/${id}`, { refreshSnapshot: true });
      setShares((current) => current.map((share) => (
        share.id === id
          ? { ...share, snapshot: true, snapshotVersion: note.version, snapshotUpdatedAt: new Date().toISOString() }
          : share
      )));
      setRefreshTarget(null);
      window.dispatchEvent(new Event('nh:shares-changed'));
      toast('success', t('分享快照已更新为当前版本'));
    } catch (error) {
      toast('error', t('更新快照失败'), (error as Error).message);
    } finally {
      setRefreshingId(null);
    }
  }

  const isExpired = (share: ShareLink) => Boolean(share.expiresAt && new Date(share.expiresAt).getTime() <= Date.now());
  const activeShares = shares.filter((share) => !share.revokedAt && !isExpired(share));
  const customExpiryValid = expiry !== 'custom' || Boolean(customDate && new Date(customDate).getTime() > Date.now());

  return (
    <>
    <Modal
      open={open}
      onClose={onClose}
      title={t('分享笔记')}
      description={t('创建一个无需登录即可访问的链接。权限、密码与有效期都由你控制。')}
      size="lg"
    >
      {note.encrypted ? (
        <div className="banner banner-warning">
          <ShieldAlert size={15} />
          <div>{t('这篇笔记启用了加密，暂不支持公开分享。')}</div>
        </div>
      ) : (
        <>
          <div className="info-line" style={{ marginBottom: 12 }}>
            <Info size={13} />
            <span>{t('分享页始终展示最新版本：当前 v{version}，最后更新 {time}。', { version: note.version, time: formatFullDate(note.updatedAt) })}</span>
          </div>
          {activeShares.length > 0 && (
            <div className="banner banner-info" style={{ marginBottom: 14 }}>
              <Info size={15} />
              <div>{t('此笔记已有有效分享。访客看到的是最新版本；之后继续编辑，访客刷新即可看到更新。如需固定内容，请撤销分享或导出副本。')}</div>
            </div>
          )}
          <div className="share-permission-list" role="radiogroup" aria-label={t('分享权限')}>
            {(
              [
                { value: 'view', icon: <Eye size={15} />, name: t('仅查看'), desc: t('获得链接的人可以阅读，但不能修改或评论。') },
                { value: 'comment', icon: <MessageCircle size={15} />, name: t('可评论'), desc: t('读者可以在页面底部留下评论，评论会通知你。') },
                { value: 'edit', icon: <Edit3 size={15} />, name: t('可编辑'), desc: t('拥有链接的匿名访客也可以修改内容，每次保存都会生成历史版本。') },
              ] as const
            ).map((option) => (
              <button
                key={option.value}
                type="button"
                role="radio"
                aria-checked={permission === option.value}
                className={`share-permission-option ${permission === option.value ? 'selected' : ''}`}
                onClick={() => {
                  setPermission(option.value);
                  if (option.value === 'edit') setSnapshot(false);
                  else if (permission === 'edit') setSnapshot(true);
                }}
              >
                <span className="share-permission-radio" />
                <span style={{ color: 'var(--text-tertiary)', marginTop: 1 }}>{option.icon}</span>
                <span>
                  <span className="share-permission-name">{option.name}</span>
                  <span className="share-permission-desc">{option.desc}</span>
                </span>
              </button>
            ))}
          </div>

          <div style={{ marginTop: 10 }}>
            <label className="checkbox-row">
              <input
                type="checkbox"
                checked={permission === 'edit' ? false : snapshot}
                disabled={permission === 'edit'}
                onChange={(event) => setSnapshot(event.target.checked)}
              />
              <span>
                <strong style={{ color: 'var(--text-soft)' }}>{t('固定为发布快照（推荐）')}</strong>
                <span className="field-hint" style={{ display: 'block' }}>
                  {permission === 'edit'
                    ? t('可编辑分享必须实时显示最新内容，不能使用固定快照。')
                    : snapshot
                      ? t('分享页固定为当前版本 v{version}；之后编辑笔记不会自动公开，需在下方手动更新快照。', { version: note.version })
                      : t('分享页始终显示最新版本；之后对笔记的保存会立即反映在公开页。')}
                </span>
              </span>
            </label>
          </div>

          <button type="button" className="btn btn-ghost btn-sm" style={{ marginTop: 10, paddingLeft: 0 }} onClick={() => setAdvanced((value) => !value)}>
            <LockKeyhole size={13} /> {t('高级选项：密码与过期时间')} <span style={{ color: 'var(--text-tertiary)' }}>{advanced ? '−' : '+'}</span>
          </button>
          {advanced && (
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10, marginTop: 8 }} className="share-advanced">
              <div className="field">
                <label htmlFor="share-password">{t('链接密码（可选）')}</label>
                <div style={{ position: 'relative' }}>
                  <input
                    id="share-password"
                    className="input"
                    type={showPassword ? 'text' : 'password'}
                    value={password}
                    onChange={(event) => setPassword(event.target.value)}
                    placeholder={t('至少 8 位，留空则不需要密码')}
                    autoComplete="new-password"
                    minLength={8}
                    style={{ paddingRight: 38 }}
                  />
                  <button type="button" className="icon-btn icon-btn-sm" onClick={() => setShowPassword((value) => !value)} style={{ position: 'absolute', right: 5, top: 5 }} aria-label={showPassword ? t('隐藏密码') : t('显示密码')}>
                    {showPassword ? <EyeOff size={13} /> : <EyeIcon size={13} />}
                  </button>
                </div>
                {password && password.length < 8 && <span className="field-hint">{t('密码至少 8 位')}</span>}
              </div>
              <div className="field">
                <label>{t('过期时间')}</label>
                <select className="select" value={expiry} onChange={(event) => setExpiry(event.target.value)}>
                  <option value="never">{t('永不过期')}</option>
                  <option value="1d">{t('1 天后')}</option>
                  <option value="7d">{t('7 天后')}</option>
                  <option value="30d">{t('30 天后')}</option>
                  <option value="custom">{t('指定日期')}</option>
                </select>
                {expiry === 'custom' && (
                  <>
                    <input className="input" type="datetime-local" value={customDate} onChange={(event) => setCustomDate(event.target.value)} style={{ marginTop: 6 }} />
                    {!customExpiryValid && <span className="field-hint">{t('请选择晚于当前时间的日期')}</span>}
                  </>
                )}
              </div>
            </div>
          )}

          <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 16 }}>
            <button type="button" className="btn btn-primary" onClick={create} disabled={creating || !customExpiryValid || Boolean(password && password.length < 8)}>
              {creating ? <span className="spinner" /> : <Plus size={14} />}
              {t('创建分享链接')}
            </button>
            <span className="setting-note" style={{ flex: 1 }}>
              {permission === 'edit' ? t('任何拥有链接的人都可以编辑，包括匿名访客。') : t('此链接无需登录即可访问')}
            </span>
          </div>

          {newShare?.url && (
            <div className="animate-rise" style={{ marginTop: 18 }}>
              <div className="share-link-box">
                <Link2 size={13} style={{ color: 'var(--text-tertiary)' }} />
                <input readOnly value={newShare.url} onFocus={(event) => event.target.select()} />
                <button type="button" className="btn btn-secondary btn-sm" onClick={() => void copy(newShare)}>
                  {copied === newShare.id ? <Check size={13} /> : <Copy size={13} />}
                  {copied === newShare.id ? t('已复制') : t('复制')}
                </button>
              </div>
              <div className="setting-note" style={{ marginTop: 6 }}>
                {newShare.snapshot
                  ? <><span className="badge badge-violet">{t('固定快照{v}', { v: newShare.snapshotVersion ? ` v${newShare.snapshotVersion}` : '' })}</span> {t('之后编辑不会自动公开，可在下方手动更新快照。')}</>
                  : <><span className="badge badge-gray">{t('实时最新')}</span> {t('每次保存都会立即反映到公开页。')}</>}
              </div>
              {newShare.hasPassword && <div className="setting-note" style={{ marginTop: 6 }}><LockKeyhole size={11} /> {t('访问者需要输入密码。密码不会显示在链接中。')}</div>}
            </div>
          )}

          <div style={{ marginTop: 24 }}>
            <div className="settings-section-head">
              <span className="settings-section-title">{t('已有分享')}</span>
              <span className="settings-section-desc">{t('{n} 个有效链接', { n: activeShares.length })}</span>
            </div>
            {loading ? (
              <div className="loading-row"><span className="spinner" /> {t('加载中…')}</div>
            ) : loadError ? (
              <div className="form-error">{loadError}</div>
            ) : shares.length === 0 ? (
              <div className="context-empty">{t('还没有分享链接。选择权限后点击“创建分享链接”。')}</div>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 7 }}>
                {shares.map((share) => {
                  const expired = isExpired(share);
                  return (
                  <div key={share.id} className={cn('share-item', share.revokedAt ? 'is-revoked' : expired && 'is-expired')}>
                    <div className="share-item-top">
                      {share.url && !share.revokedAt && !expired ? (
                        <a
                          className="share-item-url"
                          href={share.url}
                          target="_blank"
                          rel="noopener noreferrer"
                          title={share.url}
                        >
                          {share.url}
                        </a>
                      ) : (
                        <span className="share-item-url is-missing">{share.url ?? t('链接不可用')}</span>
                      )}
                      <div className="share-item-actions">
                        {!share.revokedAt ? (
                          <>
                            <button type="button" className="btn btn-secondary btn-sm" onClick={() => void copy(share)} disabled={expired}>
                              {copied === share.id ? <Check size={13} /> : <Copy size={13} />} {copied === share.id ? t('已复制') : t('复制')}
                            </button>
                            {!share.snapshot && (
                              <button type="button" className="btn btn-secondary btn-sm" onClick={() => setRefreshTarget(share)} disabled={refreshingId === share.id}>
                                {t('固定为快照')}
                              </button>
                            )}
                            {share.snapshot && (
                              <button type="button" className="btn btn-secondary btn-sm" onClick={() => setRefreshTarget(share)} disabled={refreshingId === share.id || expired}>
                                {refreshingId === share.id ? <span className="spinner" /> : null} {t('更新快照')}
                              </button>
                            )}
                            <button
                              type="button"
                              className={`btn btn-sm ${revokeId === share.id ? 'btn-danger' : 'btn-ghost'}`}
                              onClick={() => void revoke(share.id)}
                              title={t('撤销')}
                              aria-label={revokeId === share.id ? t('再次点击确认') : t('撤销')}
                            >
                              {revokeId === share.id ? <Trash2 size={13} /> : <Link2Off size={13} />} {revokeId === share.id ? t('再次点击确认') : ''}
                            </button>
                          </>
                        ) : (
                          <button type="button" className="btn btn-ghost btn-sm" onClick={() => void deleteRevoked(share.id)} title={t('删除记录')} aria-label={t('删除记录')}>
                            <Trash2 size={13} /> {t('删除记录')}
                          </button>
                        )}
                      </div>
                    </div>
                    <div className="share-item-meta">
                      <div className="share-item-meta-line">
                        <span className="badge badge-blue">
                          {share.permission === 'view' ? <BookOpen size={11} /> : share.permission === 'edit' ? <Edit3 size={11} /> : <MessageCircle size={11} />}
                          {share.permission === 'view' ? t('只读') : share.permission === 'edit' ? t('可编辑') : t('可评论')}
                        </span>
                        {share.hasPassword && <span className="share-item-note"><LockKeyhole size={12} />{t('需要密码')}</span>}
                        {share.revokedAt && <span className="badge">{t('已撤销')}</span>}
                        {!share.revokedAt && expired && <span className="badge badge-red">{t('已过期')}</span>}
                        {share.snapshot
                          ? <span className="badge badge-violet">{t('固定快照{v}', { v: share.snapshotVersion ? ` v${share.snapshotVersion}` : '' })}</span>
                          : <span className="badge badge-gray">{t('实时最新')}</span>}
                        <span><CalendarDays size={13} />{t('创建于 {date}', { date: formatFullDate(share.createdAt) })}</span>
                        <span><Clock3 size={13} />{share.expiresAt ? t('到期于 {date}', { date: formatFullDate(share.expiresAt) }) : t('永不过期')}</span>
                        <span><Eye size={13} />{t('浏览 {n}', { n: share.viewCount })}</span>
                      </div>
                    </div>
                  </div>
                  );
                })}
              </div>
            )}
          </div>
          <div className="banner banner-warning" style={{ marginTop: 18 }}>
            <ShieldAlert size={15} />
            <div>{t('任何拿到链接的人都能访问分享页（页面不会被搜索引擎索引）。固定快照不会随原笔记变化；实时最新会立即反映后续编辑。请勿在公开笔记中放入密码、密钥或个人隐私。')}</div>
          </div>
        </>
      )}
    </Modal>
    <ConfirmDialog
      open={Boolean(refreshTarget)}
      onClose={() => { if (!refreshingId) setRefreshTarget(null); }}
      onConfirm={() => void refreshSnapshot()}
      title={refreshTarget?.snapshot ? t('更新分享快照？') : t('固定为快照？')}
      description={refreshTarget?.snapshot
        ? t('公开页面将替换为笔记当前版本 v{version}。之后对笔记的修改不会自动公开，直到再次更新快照。', { version: note.version })
        : t('公开页面将固定为笔记当前版本 v{version}，以后对笔记的修改不会自动公开。', { version: note.version })}
      confirmLabel={refreshTarget?.snapshot ? t('更新快照') : t('固定为快照')}
    />
    </>
  );
}
