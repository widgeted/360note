import { useEffect, useState } from 'react';
import { Check, Copy, ExternalLink, Link2, MessageCircle, RotateCcw, Share2, Trash2 } from 'lucide-react';
import type { ManagedShare } from '@360note/shared';
import { api } from '../../lib/api';
import { useT } from '../../lib/i18n';
import { copyText, formatFullDate } from '../../lib/utils';
import { toast } from '../../stores/toast';
import { ConfirmDialog } from '../Modal';
import { LoadFailure } from '../LoadFailure';

interface ManagedComment {
  id: string;
  noteId: string;
  noteTitle: string;
  workspaceId: string;
  workspaceName: string;
  authorId: string | null;
  authorName: string;
  isGuest: boolean;
  body: string;
  resolved: boolean;
  canDelete: boolean;
  canResolve: boolean;
  createdAt: string;
  updatedAt: string;
}

type CommentStatus = 'all' | 'open' | 'resolved';
type ShareStatus = 'all' | 'active' | 'expired' | 'revoked';

export default function CommentSettings() {
  const t = useT();
  const [tab, setTab] = useState<'comments' | 'shares'>('comments');

  const [comments, setComments] = useState<ManagedComment[]>([]);
  const [commentCounts, setCommentCounts] = useState({ all: 0, open: 0, resolved: 0 });
  const [commentStatus, setCommentStatus] = useState<CommentStatus>('all');
  const [commentOffset, setCommentOffset] = useState(0);
  const [commentLoading, setCommentLoading] = useState(false);
  const [commentError, setCommentError] = useState<string | null>(null);
  const [deleteComment, setDeleteComment] = useState<ManagedComment | null>(null);

  const [shares, setShares] = useState<ManagedShare[]>([]);
  const [shareCounts, setShareCounts] = useState({ active: 0, expired: 0, revoked: 0 });
  const [shareStatus, setShareStatus] = useState<ShareStatus>('all');
  const [shareOffset, setShareOffset] = useState(0);
  const [shareTotal, setShareTotal] = useState(0);
  const [shareLoading, setShareLoading] = useState(false);
  const [shareError, setShareError] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [revokeTarget, setRevokeTarget] = useState<ManagedShare | null>(null);
  const [deleteShareTarget, setDeleteShareTarget] = useState<ManagedShare | null>(null);

  async function loadComments(nextOffset: number, status = commentStatus) {
    setCommentLoading(true);
    setCommentError(null);
    try {
      const response = await api.get<{ comments: ManagedComment[]; total: number; counts: { all: number; open: number; resolved: number } }>(
        `/api/comments/manage?status=${status}&limit=50&offset=${nextOffset}`,
      );
      setComments(response.comments);
      setCommentCounts(response.counts ?? { all: response.total, open: 0, resolved: 0 });
      setCommentOffset(nextOffset);
    } catch (error) {
      setCommentError((error as Error).message);
    } finally {
      setCommentLoading(false);
    }
  }

  async function loadShares(nextOffset: number, status = shareStatus) {
    setShareLoading(true);
    setShareError(null);
    try {
      const response = await api.get<{ shares: ManagedShare[]; total: number; counts: { active: number; expired: number; revoked: number } }>(
        `/api/shares/manage?status=${status}&limit=50&offset=${nextOffset}`,
      );
      setShares(response.shares);
      setShareCounts(response.counts);
      setShareTotal(response.total);
      setShareOffset(nextOffset);
    } catch (error) {
      setShareError((error as Error).message);
    } finally {
      setShareLoading(false);
    }
  }

  useEffect(() => {
    if (tab === 'comments') void loadComments(0);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab, commentStatus]);

  useEffect(() => {
    if (tab === 'shares') void loadShares(0);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab, shareStatus]);

  async function removeComment() {
    if (!deleteComment) return;
    try {
      await api.delete(`/api/comments/${deleteComment.id}`);
      setDeleteComment(null);
      await loadComments(commentOffset);
      toast('success', t('评论已删除'));
    } catch (error) {
      toast('error', t('删除评论失败'), (error as Error).message);
    }
  }

  async function toggleResolved(comment: ManagedComment) {
    try {
      await api.patch(`/api/comments/${comment.id}`, { resolved: !comment.resolved });
      setComments((current) => current.map((entry) => (entry.id === comment.id ? { ...entry, resolved: !entry.resolved } : entry)));
      setCommentCounts((current) => ({
        all: current.all,
        open: Math.max(0, current.open + (comment.resolved ? 1 : -1)),
        resolved: Math.max(0, current.resolved + (comment.resolved ? -1 : 1)),
      }));
      if (commentStatus !== 'all') await loadComments(0);
    } catch (error) {
      toast('error', t('操作失败'), (error as Error).message);
    }
  }

  async function copyShare(share: ManagedShare) {
    await copyText(share.url);
    setCopiedId(share.id);
    window.setTimeout(() => setCopiedId((current) => (current === share.id ? null : current)), 1600);
  }

  async function revokeShare() {
    if (!revokeTarget) return;
    try {
      await api.delete(`/api/shares/${revokeTarget.id}`);
      setRevokeTarget(null);
      await loadShares(shareOffset);
      toast('success', t('分享链接已撤销'));
    } catch (error) {
      toast('error', t('操作失败'), (error as Error).message);
    }
  }

  async function deleteRevokedShare() {
    if (!deleteShareTarget) return;
    try {
      await api.delete(`/api/shares/${deleteShareTarget.id}/permanent`);
      setDeleteShareTarget(null);
      await loadShares(shareOffset);
      toast('success', t('已删除撤销记录'));
    } catch (error) {
      toast('error', t('删除失败'), (error as Error).message);
    }
  }

  const shareStatusLabel = (share: ManagedShare) =>
    share.status === 'active' ? t('有效') : share.status === 'expired' ? t('已过期') : t('已撤销');

  return (
    <>
      <h1 className="settings-title">{t('评论与分享')}</h1>
      <p className="settings-subtitle">{t('集中查看你笔记上的评论，以及你创建过的分享链接。删除评论或撤销分享后立即生效；撤销记录可单独清理。')}</p>

      <div className="settings-section" style={{ paddingBottom: 0, borderBottom: '1px solid var(--line-soft)' }}>
        <div className="segmented" role="tablist" aria-label={t('评论与分享')} style={{ marginBottom: 14 }}>
          <button type="button" role="tab" aria-selected={tab === 'comments'} className={tab === 'comments' ? 'active' : ''} onClick={() => setTab('comments')}>
            <MessageCircle size={13} style={{ display: 'inline', marginRight: 4 }} />
            {t('评论')} {commentCounts.all > 0 ? `(${commentCounts.all})` : ''}
          </button>
          <button type="button" role="tab" aria-selected={tab === 'shares'} className={tab === 'shares' ? 'active' : ''} onClick={() => setTab('shares')}>
            <Share2 size={13} style={{ display: 'inline', marginRight: 4 }} />
            {t('分享链接')} {shareCounts.active > 0 ? `(${shareCounts.active})` : ''}
          </button>
        </div>
      </div>

      {tab === 'comments' && (
        <section className="settings-section">
          <div className="settings-section-head">
            <span className="settings-section-title">{t('评论')}</span>
            <span className="settings-section-desc">{t('未解决 {open} · 已解决 {resolved}', { open: commentCounts.open, resolved: commentCounts.resolved })}</span>
          </div>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 10 }}>
            <div className="segmented" role="radiogroup" aria-label={t('按处理状态筛选评论')}>
              {([
                ['all', t('全部'), commentCounts.all],
                ['open', t('未解决'), commentCounts.open],
                ['resolved', t('已解决'), commentCounts.resolved],
              ] as const).map(([value, label, count]) => (
                <button
                  key={value}
                  type="button"
                  role="radio"
                  aria-checked={commentStatus === value}
                  className={commentStatus === value ? 'active' : ''}
                  onClick={() => { setCommentStatus(value); setCommentOffset(0); }}
                >
                  {label} ({count})
                </button>
              ))}
            </div>
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => void loadComments(commentOffset)} disabled={commentLoading} style={{ marginLeft: 'auto' }}>
              <RotateCcw size={13} /> {t('刷新')}
            </button>
          </div>
          {commentError ? (
            <LoadFailure message={commentError} onRetry={() => void loadComments(commentOffset)} />
          ) : (
            <div className="setting-card" style={{ padding: 0, overflowX: 'auto' }}>
              <table className="data-table admin-comment-table">
                <thead>
                  <tr>
                    <th>{t('评论内容')}</th>
                    <th>{t('评论者 / 状态')}</th>
                    <th>{t('被评论笔记')}</th>
                    <th>{t('时间')}</th>
                    <th>{t('操作')}</th>
                  </tr>
                </thead>
                <tbody>
                  {commentLoading ? (
                    <tr><td colSpan={5}><div className="loading-row"><span className="spinner" /> {t('加载中…')}</div></td></tr>
                  ) : comments.length === 0 ? (
                    <tr><td colSpan={5}><div className="context-empty">{commentStatus === 'all' ? t('暂无评论') : t('没有符合条件的评论')}</div></td></tr>
                  ) : comments.map((comment) => (
                    <tr key={comment.id}>
                      <td><div className="admin-comment-body">{comment.body}</div></td>
                      <td>
                        <div>{comment.authorName} {comment.isGuest && <span className="badge">{t('访客')}</span>}</div>
                        <div className="setting-note">{comment.resolved ? t('已解决') : t('未解决')}</div>
                      </td>
                      <td>
                        <a className="admin-comment-note" href={`/app/note/${comment.noteId}?panel=comments&comment=${comment.id}`}>
                          {comment.noteTitle || t('未命名笔记')}
                        </a>
                        {comment.workspaceName && <div className="setting-note">{comment.workspaceName}</div>}
                      </td>
                      <td className="setting-note">{formatFullDate(comment.createdAt)}</td>
                      <td>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 2 }}>
                          {comment.canResolve && (
                            <button
                              type="button"
                              className="btn btn-ghost btn-sm"
                              onClick={() => void toggleResolved(comment)}
                              title={comment.resolved ? t('重新打开') : t('标记为已解决')}
                            >
                              {comment.resolved ? <RotateCcw size={13} /> : <Check size={13} />}
                              {comment.resolved ? t('重新打开') : t('解决')}
                            </button>
                          )}
                          <a className="icon-btn icon-btn-sm" href={`/app/note/${comment.noteId}?panel=comments&comment=${comment.id}`} title={t('打开笔记')} aria-label={t('打开笔记')}>
                            <ExternalLink size={13} />
                          </a>
                          {comment.canDelete ? (
                            <button type="button" className="icon-btn icon-btn-sm" onClick={() => setDeleteComment(comment)} title={t('删除评论')} aria-label={t('删除评论')}>
                              <Trash2 size={13} />
                            </button>
                          ) : null}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <div className="admin-log-pager">
            <button type="button" className="btn btn-secondary btn-sm" onClick={() => void loadComments(Math.max(0, commentOffset - 50))} disabled={commentLoading || commentOffset === 0}>{t('上一页')}</button>
            <span className="setting-note">{t('第 {page} 页', { page: Math.floor(commentOffset / 50) + 1 })}</span>
            <button type="button" className="btn btn-secondary btn-sm" onClick={() => void loadComments(commentOffset + 50)} disabled={commentLoading || commentOffset + 50 >= commentCounts.all}>{t('下一页')}</button>
          </div>
        </section>
      )}

      {tab === 'shares' && (
        <section className="settings-section">
          <div className="settings-section-head">
            <span className="settings-section-title">{t('分享链接')}</span>
            <span className="settings-section-desc">{t('有效 {active} · 已过期 {expired} · 已撤销 {revoked}', { active: shareCounts.active, expired: shareCounts.expired, revoked: shareCounts.revoked })}</span>
          </div>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 10 }}>
            <div className="segmented" role="radiogroup" aria-label={t('按状态筛选分享链接')}>
              {([
                ['all', t('全部'), shareCounts.active + shareCounts.expired + shareCounts.revoked],
                ['active', t('有效'), shareCounts.active],
                ['expired', t('已过期'), shareCounts.expired],
                ['revoked', t('已撤销'), shareCounts.revoked],
              ] as const).map(([value, label, count]) => (
                <button
                  key={value}
                  type="button"
                  role="radio"
                  aria-checked={shareStatus === value}
                  className={shareStatus === value ? 'active' : ''}
                  onClick={() => { setShareStatus(value); setShareOffset(0); }}
                >
                  {label} ({count})
                </button>
              ))}
            </div>
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => void loadShares(shareOffset)} disabled={shareLoading} style={{ marginLeft: 'auto' }}>
              <RotateCcw size={13} /> {t('刷新')}
            </button>
          </div>
          {shareError ? (
            <LoadFailure message={shareError} onRetry={() => void loadShares(shareOffset)} />
          ) : shareLoading ? (
            <div className="loading-row"><span className="spinner" /> {t('加载中…')}</div>
          ) : shares.length === 0 ? (
            <div className="setting-card"><div className="context-empty">{shareStatus === 'all' ? t('还没有创建分享链接。') : t('没有符合条件的分享链接。')}</div></div>
          ) : (
            <div className="managed-share-list">
              {shares.map((share) => (
                <div className="setting-card managed-share-item" key={share.id}>
                  <div className="managed-share-head">
                    <div style={{ minWidth: 0 }}>
                      <div className="managed-share-title">
                        <Share2 size={13} /> {share.noteTitle || t('未命名笔记')}
                      </div>
                      <div className="managed-share-url">
                        <Link2 size={12} /> <span>{share.url}</span>
                      </div>
                    </div>
                    <div className="managed-share-actions">
                      {share.status === 'active' && (
                        <>
                          <a className="btn btn-secondary btn-sm" href={share.url} target="_blank" rel="noopener noreferrer">
                            <ExternalLink size={13} /> {t('打开')}
                          </a>
                          <button type="button" className="btn btn-secondary btn-sm" onClick={() => void copyShare(share)}>
                            {copiedId === share.id ? <Check size={13} /> : <Copy size={13} />} {copiedId === share.id ? t('已复制') : t('复制')}
                          </button>
                          <button type="button" className="btn btn-danger-ghost btn-sm" onClick={() => setRevokeTarget(share)}>
                            {t('撤销')}
                          </button>
                        </>
                      )}
                      {share.status !== 'active' && share.revokedAt && (
                        <button type="button" className="btn btn-ghost btn-sm" onClick={() => setDeleteShareTarget(share)}>
                          <Trash2 size={13} /> {t('删除记录')}
                        </button>
                      )}
                    </div>
                  </div>
                  <div className="managed-share-meta">
                    <span className={`badge ${share.status === 'active' ? 'badge-green' : share.status === 'expired' ? 'badge-amber' : 'badge-gray'}`}>{shareStatusLabel(share)}</span>
                    <span className="badge badge-blue">
                      {share.permission === 'view' ? t('只读') : share.permission === 'comment' ? t('可评论') : t('可编辑')}
                    </span>
                    <span className={`badge ${share.snapshot ? 'badge-violet' : 'badge-gray'}`}>
                      {share.snapshot ? t('固定快照{suffix}', { suffix: share.snapshotVersion ? ` v${share.snapshotVersion}` : '' }) : t('实时最新')}
                    </span>
                    {share.hasPassword && <span className="badge badge-amber">{t('需要密码')}</span>}
                    <span className="setting-note">{t('浏览 {n}', { n: share.viewCount })}</span>
                    <span className="setting-note">{t('创建于 {date}', { date: formatFullDate(share.createdAt) })}</span>
                    {share.expiresAt && <span className="setting-note">{t('到期于 {date}', { date: formatFullDate(share.expiresAt) })}</span>}
                  </div>
                  {share.workspaceName && (
                    <div className="setting-note" style={{ marginTop: 4 }}>
                      {t('空间：{name}', { name: share.workspaceName })} ·{' '}
                      <a href={`/app/note/${share.noteId}`} className="link-btn">{t('查看笔记')}</a>
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
          <div className="admin-log-pager">
            <button type="button" className="btn btn-secondary btn-sm" onClick={() => void loadShares(Math.max(0, shareOffset - 50))} disabled={shareLoading || shareOffset === 0}>{t('上一页')}</button>
            <span className="setting-note">{t('第 {page} 页', { page: Math.floor(shareOffset / 50) + 1 })}</span>
            <button type="button" className="btn btn-secondary btn-sm" onClick={() => void loadShares(shareOffset + 50)} disabled={shareLoading || shareOffset + 50 >= shareTotal}>{t('下一页')}</button>
          </div>
        </section>
      )}

      <ConfirmDialog
        open={Boolean(deleteComment)}
        onClose={() => setDeleteComment(null)}
        onConfirm={() => void removeComment()}
        title={t('删除评论')}
        description={t('删除这条评论？')}
        confirmLabel={t('删除')}
        danger
      />
      <ConfirmDialog
        open={Boolean(revokeTarget)}
        onClose={() => setRevokeTarget(null)}
        onConfirm={() => void revokeShare()}
        title={t('撤销分享链接？')}
        description={t('撤销后访问者将无法再打开该链接，已有分享页也会失效。')}
        confirmLabel={t('撤销分享')}
        danger
      />
      <ConfirmDialog
        open={Boolean(deleteShareTarget)}
        onClose={() => setDeleteShareTarget(null)}
        onConfirm={() => void deleteRevokedShare()}
        title={t('删除分享记录？')}
        description={t('仅删除已撤销的记录，不影响任何笔记或附件。')}
        confirmLabel={t('删除记录')}
        danger
      />
    </>
  );
}
