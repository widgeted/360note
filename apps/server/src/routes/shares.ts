import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { PublicShare } from '@360note/shared';
import { z } from 'zod';
import { config } from '../config.js';
import { many, one, query } from '../db.js';
import { clientIp, requireAuth } from '../auth.js';
import { decryptString, sha256, signToken, verifyToken } from '../lib/crypto.js';
import { errors } from '../lib/errors.js';
import { parse } from '../lib/validate.js';
import { hashPassword, verifyPassword } from '../lib/passwords.js';
import { getNoteForUser } from '../services/notes.js';
import { updateNote } from '../services/notes.js';
import { createShareLink } from '../services/share-links.js';
import { notify } from '../services/sessions.js';
import { cleanupNoteMedia, getProcessedShareImage, scheduleImageAnalysis } from '../services/media.js';
import { audit } from '../lib/audit.js';
import { readAttachment, sendFileHeaders } from '../lib/storage.js';
import { ensureAttachmentThumbnail } from '../lib/thumbnails.js';
import { originFromRequest } from '../lib/origin.js';

interface ShareRow {
  id: string;
  note_id: string;
  token_hash: string;
  token_cipher: string;
  permission: 'view' | 'comment' | 'edit';
  password_hash: string | null;
  expires_at: Date | null;
  created_by: string;
  created_at: Date;
  revoked_at: Date | null;
  view_count: number;
  last_accessed_at: Date | null;
  snapshot_title: string | null;
  snapshot_content_md: string | null;
  snapshot_version: number | null;
  snapshot_updated_at: Date | null;
}

const SHARE_COOKIE = 'nh_share_access';

function shareUrl(token: string, request: FastifyRequest): string {
  return `${originFromRequest(request)}/s/${token}`;
}

function setShareCookie(reply: FastifyReply, token: string): void {
  reply.setCookie(SHARE_COOKIE, token, {
    path: '/api/public',
    httpOnly: true,
    secure: config.env === 'production',
    sameSite: 'lax',
    maxAge: 2 * 60 * 60,
  });
}

function accessTokenFrom(request: FastifyRequest): string | null {
  const header = request.headers['x-share-access'];
  if (typeof header === 'string' && header) return header;
  // Do not accept ?access=: capability tokens in URLs leak into logs, Referer
  // headers and browser history. The cookie is the supported transport.
  return request.cookies[SHARE_COOKIE] ?? null;
}

async function shareByToken(token: string, forUpdate = false): Promise<ShareRow | null> {
  return one<ShareRow>(
    `SELECT * FROM share_links WHERE token_hash = $1 AND revoked_at IS NULL
       AND (expires_at IS NULL OR expires_at > now()) ${forUpdate ? 'FOR UPDATE' : ''}`,
    [sha256(token)],
  );
}

function sharePasswordFingerprint(share: ShareRow): string {
  return sha256(share.password_hash ?? '');
}

function checkAccess(request: FastifyRequest, share: ShareRow): boolean {
  if (!share.password_hash) return true;
  const raw = accessTokenFrom(request);
  if (!raw) return false;
  const payload = verifyToken<{ sid: string; ph?: string }>(raw);
  // Bind the access cookie to the current password hash: changing or removing
  // the share password invalidates previously issued access tokens.
  return Boolean(
    payload &&
      payload.typ === 'share' &&
      payload.sid === share.id &&
      payload.ph === sharePasswordFingerprint(share),
  );
}

function ensureAccess(request: FastifyRequest, share: ShareRow): void {
  if (!checkAccess(request, share)) throw errors.unauthorized('此分享需要密码');
}

function rewriteAttachmentUrls(content: string, token: string): string {
  return content.replace(
    /(?:https?:\/\/[^\s)"']+)?\/api\/attachments\/([0-9a-fA-F-]{36})\/content/g,
    `/api/public/shares/${token}/attachments/$1`,
  );
}

async function publicAttachments(noteId: string, content: string) {
  const referenced = new Set(
    [...content.matchAll(/\/attachments\/([0-9a-fA-F-]{36})\/(?:content|preview)/g)].map((match) => match[1].toLowerCase()),
  );
  if (!referenced.size) return [];
  return many<{
    id: string;
    note_id: string;
    filename: string;
    mime: string;
    size_bytes: string;
    width: number | null;
    height: number | null;
    image_tags: unknown;
    has_thumbnail: boolean;
    created_at: Date;
  }>(
    `SELECT id, note_id, filename, mime, size_bytes, width, height, image_tags, has_thumbnail, created_at
     FROM attachments WHERE note_id = $1 AND deleted_at IS NULL ORDER BY created_at ASC`,
    [noteId],
  ).then((rows) => rows.filter((row) => referenced.has(row.id.toLowerCase())));
}

export async function loadPublicShare(
  token: string,
  request: FastifyRequest,
  options: { countView?: boolean } = {},
): Promise<{ share: ShareRow; payload: PublicShare } | null> {
  const share = await shareByToken(token);
  if (!share) return null;
  const note = await one<{
    id: string;
    title: string;
    content_md: string;
    version: number;
    updated_at: Date;
    encrypted: boolean;
    workspace_id: string;
    created_by: string;
  }>('SELECT id, title, content_md, version, updated_at, encrypted, workspace_id, created_by FROM notes WHERE id = $1 AND deleted_at IS NULL AND trashed_at IS NULL', [share.note_id]);
  if (!note || note.encrypted) return null;
  const hasSnapshot = share.snapshot_content_md !== null && share.snapshot_title !== null;
  const effectiveTitle = hasSnapshot ? share.snapshot_title! : note.title;
  const effectiveContent = hasSnapshot ? share.snapshot_content_md! : note.content_md;
  const effectiveVersion = hasSnapshot ? (share.snapshot_version ?? note.version) : note.version;
  const effectiveUpdatedAt = hasSnapshot ? (share.snapshot_updated_at ?? note.updated_at) : note.updated_at;
  const access = checkAccess(request, share);
  if (!access) {
    return {
      share,
      payload: {
        token,
        note: { id: '', title: '', contentMd: '', updatedAt: note.updated_at.toISOString(), version: 0, encrypted: false, attachments: [] },
        permission: share.permission,
        requiresPassword: Boolean(share.password_hash),
        hasAccess: false,
        workspaceName: '',
        expiresAt: share.expires_at?.toISOString() ?? null,
        commentsEnabled: share.permission !== 'view',
        authorName: '',
        publishedAt: share.created_at.toISOString(),
        snapshot: hasSnapshot,
        snapshotVersion: hasSnapshot ? effectiveVersion : null,
      },
    };
  }
  if (options.countView !== false) {
    await query('UPDATE share_links SET view_count = view_count + 1, last_accessed_at = now() WHERE id = $1', [share.id]).catch(() => {});
  }
  scheduleImageAnalysis(note.id);
  const workspace = await one<{ name: string }>('SELECT name FROM workspaces WHERE id = $1', [note.workspace_id]);
  const author = await one<{ display_name: string }>('SELECT display_name FROM users WHERE id = $1', [note.created_by]);
  const attachments = await publicAttachments(note.id, effectiveContent);
  let comments: NonNullable<PublicShare['comments']> = [];
  if (share.permission !== 'view') {
    const rows = await many<{
      id: string;
      note_id: string;
      guest_name: string | null;
      body: string;
      resolved: boolean;
      created_at: Date;
      updated_at: Date;
    }>(
      `SELECT id, note_id, guest_name, body, resolved, created_at, updated_at
       FROM comments WHERE note_id = $1 AND user_id IS NULL ORDER BY created_at ASC`,
      [note.id],
    );
    comments = rows.map((row) => ({
      id: row.id,
      noteId: row.note_id,
      authorId: null,
      authorName: row.guest_name ?? '访客',
      isGuest: true,
      body: row.body,
      resolved: row.resolved,
      createdAt: row.created_at.toISOString(),
      updatedAt: row.updated_at.toISOString(),
    }));
  }
  return {
    share,
    payload: {
      token,
      note: {
        id: note.id,
        title: effectiveTitle,
        contentMd: rewriteAttachmentUrls(effectiveContent, token),
        updatedAt: effectiveUpdatedAt.toISOString(),
        version: effectiveVersion,
        encrypted: false,
        attachments: attachments.map((row) => ({
          id: row.id,
          noteId: row.note_id,
          filename: row.filename,
          mime: row.mime,
          size: Number(row.size_bytes),
          width: row.width,
          height: row.height,
          ocrStatus: 'none',
          imageTags: Array.isArray(row.image_tags) ? row.image_tags.map(String) : [],
          hasThumbnail: Boolean(row.has_thumbnail),
          createdAt: row.created_at.toISOString(),
          url: `/api/public/shares/${token}/attachments/${row.id}`,
        })),
      },
      permission: share.permission,
      requiresPassword: Boolean(share.password_hash),
      hasAccess: true,
      workspaceName: workspace?.name ?? '360note',
      expiresAt: share.expires_at?.toISOString() ?? null,
      commentsEnabled: share.permission !== 'view',
      comments,
      authorName: author?.display_name ?? '360note',
      publishedAt: share.created_at.toISOString(),
      snapshot: hasSnapshot,
      snapshotVersion: hasSnapshot ? effectiveVersion : null,
    },
  };
}

export default async function shareRoutes(app: FastifyInstance) {
  app.post('/api/notes/:id/shares', async (request) => {
    const auth = requireAuth(request);
    const { id } = parse(z.object({ id: z.string().uuid() }), request.params);
    const body = parse(
      z.object({
        permission: z.enum(['view', 'comment', 'edit']).default('view'),
        password: z.string().min(8).max(100).optional().nullable(),
        expiresAt: z.string().datetime().optional().nullable(),
        snapshot: z.boolean().optional(),
      }),
      request.body,
    );
    const share = await createShareLink({
      noteId: id,
      userId: auth.user.id,
      permission: body.permission,
      password: body.password,
      expiresAt: body.expiresAt ?? null,
      snapshot: body.snapshot === true,
      ip: clientIp(request),
    });
    return {
      share: {
        id: share.id,
        noteId: id,
        token: share.token,
        url: shareUrl(share.token, request),
        permission: share.permission,
        hasPassword: share.hasPassword,
        expiresAt: share.expiresAt,
        createdAt: share.createdAt,
        revokedAt: null,
        viewCount: 0,
        lastAccessedAt: null,
        snapshot: share.snapshot,
        snapshotVersion: share.snapshotVersion,
      },
    };
  });

  app.get('/api/notes/:id/shares', async (request) => {
    const auth = requireAuth(request);
    const { id } = parse(z.object({ id: z.string().uuid() }), request.params);
    const { note: sharedNote } = await getNoteForUser(id, auth.user.id);
    if (sharedNote.vault) throw errors.forbidden('加密空间内容不可分享');
    if (!sharedNote.canShare) throw errors.forbidden('没有分享权限');
    const rows = await many<ShareRow>('SELECT * FROM share_links WHERE note_id = $1 ORDER BY created_at DESC', [id]);
    return {
      shares: rows.map((row) => ({
        id: row.id,
        noteId: row.note_id,
        token: decryptString(row.token_cipher, `share:${row.id}`),
        url: shareUrl(decryptString(row.token_cipher, `share:${row.id}`), request),
        permission: row.permission,
        hasPassword: Boolean(row.password_hash),
        expiresAt: row.expires_at?.toISOString() ?? null,
        createdAt: row.created_at.toISOString(),
        revokedAt: row.revoked_at?.toISOString() ?? null,
        viewCount: row.view_count,
        lastAccessedAt: row.last_accessed_at?.toISOString() ?? null,
        snapshot: row.snapshot_content_md !== null,
        snapshotVersion: row.snapshot_version,
        snapshotUpdatedAt: row.snapshot_updated_at?.toISOString() ?? null,
      })),
    };
  });

  app.patch('/api/shares/:id', async (request) => {
    const auth = requireAuth(request);
    const { id } = parse(z.object({ id: z.string().uuid() }), request.params);
    const share = await one<ShareRow>('SELECT * FROM share_links WHERE id = $1', [id]);
    if (!share) throw errors.notFound('分享不存在');
    const { note } = await getNoteForUser(share.note_id, auth.user.id);
    if (!note.canShare) throw errors.forbidden();
    if (note.vault || note.trashedAt) throw errors.badRequest('请先恢复或移除空间限制再更新分享');
    const body = parse(
      z.object({
        permission: z.enum(['view', 'comment', 'edit']).optional(),
        password: z.string().min(8).max(100).nullable().optional(),
        expiresAt: z.string().datetime().nullable().optional(),
        revoked: z.boolean().optional(),
        snapshot: z.boolean().optional(),
        refreshSnapshot: z.boolean().optional(),
      }),
      request.body,
    );
    const passwordHash =
      body.password === undefined ? share.password_hash : body.password ? await hashPassword(body.password) : null;
    const nextPermission = body.permission ?? share.permission;
    const snapshotMode = body.refreshSnapshot === true ? true : body.snapshot;
    const nextSnapshot = snapshotMode === true
      ? { title: note.title, contentMd: note.contentMd, version: note.version, updatedAt: new Date(note.updatedAt) }
      : snapshotMode === false
        ? null
        : share.snapshot_content_md !== null
          ? { title: share.snapshot_title ?? note.title, contentMd: share.snapshot_content_md, version: share.snapshot_version ?? note.version, updatedAt: share.snapshot_updated_at ?? new Date(note.updatedAt) }
          : null;
    if (nextSnapshot && nextPermission === 'edit') {
      throw errors.badRequest('可编辑分享必须实时显示最新内容，请先切换为实时分享');
    }
    const nextExpires = body.expiresAt !== undefined ? (body.expiresAt ? new Date(body.expiresAt) : null) : share.expires_at;
    if (nextExpires && nextExpires.getTime() <= Date.now()) throw errors.badRequest('过期时间必须晚于现在');
    await one(
      `UPDATE share_links SET permission = $2, password_hash = $3, expires_at = $4,
         snapshot_title = $5, snapshot_content_md = $6, snapshot_version = $7, snapshot_updated_at = $8,
         revoked_at = CASE WHEN $9 THEN now() ELSE revoked_at END
       WHERE id = $1 RETURNING id`,
      [
        id,
        nextPermission,
        passwordHash,
        nextExpires,
        nextSnapshot?.title ?? null,
        nextSnapshot?.contentMd ?? null,
        nextSnapshot?.version ?? null,
        nextSnapshot?.updatedAt ?? null,
        body.revoked === true,
      ],
    );
    if (body.revoked) await cleanupNoteMedia(share.note_id, true);
    await audit({
      workspaceId: note.workspaceId,
      actorId: auth.user.id,
      action: 'share.update',
      targetType: 'share',
      targetId: id,
      meta: { snapshot: Boolean(nextSnapshot), refreshed: body.refreshSnapshot === true, revoked: body.revoked === true },
      ip: clientIp(request),
    });
    return { ok: true };
  });

  app.delete('/api/shares/:id', async (request) => {
    const auth = requireAuth(request);
    const { id } = parse(z.object({ id: z.string().uuid() }), request.params);
    const share = await one<ShareRow>('SELECT * FROM share_links WHERE id = $1', [id]);
    if (!share) throw errors.notFound();
    const { note } = await getNoteForUser(share.note_id, auth.user.id);
    if (!note.canShare) throw errors.forbidden();
    await one('UPDATE share_links SET revoked_at = now() WHERE id = $1 RETURNING id', [id]);
    await cleanupNoteMedia(share.note_id, true);
    await audit({ workspaceId: note.workspaceId, actorId: auth.user.id, action: 'share.revoke', targetType: 'share', targetId: id, ip: clientIp(request) });
    return { ok: true };
  });

  app.delete('/api/shares/:id/permanent', async (request) => {
    const auth = requireAuth(request);
    const { id } = parse(z.object({ id: z.string().uuid() }), request.params);
    const share = await one<ShareRow>('SELECT * FROM share_links WHERE id = $1', [id]);
    if (!share) throw errors.notFound();
    const { note } = await getNoteForUser(share.note_id, auth.user.id);
    if (!note.canShare) throw errors.forbidden();
    if (!share.revoked_at) throw errors.badRequest('请先撤销分享再删除记录');
    await one('DELETE FROM share_links WHERE id = $1 RETURNING id', [id]);
    await cleanupNoteMedia(share.note_id, true);
    await audit({ workspaceId: note.workspaceId, actorId: auth.user.id, action: 'share.delete', targetType: 'share', targetId: id, ip: clientIp(request) });
    return { ok: true };
  });

  app.get('/api/shares/manage', async (request) => {
    const auth = requireAuth(request);
    const params = parse(
      z.object({
        status: z.enum(['all', 'active', 'expired', 'revoked']).default('all'),
        limit: z.coerce.number().int().min(1).max(100).default(50),
        offset: z.coerce.number().int().min(0).default(0),
      }),
      request.query,
    );
    const baseJoin = `FROM share_links s
      JOIN notes n ON n.id = s.note_id AND n.deleted_at IS NULL
      JOIN workspaces w ON w.id = n.workspace_id AND w.deleted_at IS NULL
      JOIN workspace_members m ON m.workspace_id = w.id AND m.user_id = $1
      WHERE s.created_by = $1 AND n.encrypted = false`;
    const activeExpr = `(s.revoked_at IS NULL AND (s.expires_at IS NULL OR s.expires_at > now()))`;
    const expiredExpr = `(s.revoked_at IS NULL AND s.expires_at IS NOT NULL AND s.expires_at <= now())`;
    const revokedExpr = `(s.revoked_at IS NOT NULL)`;
    const countsRow = await one<{ total: string; active: string; expired: string; revoked: string }>(
      `SELECT count(*)::text AS total,
         count(*) FILTER (WHERE ${activeExpr})::text AS active,
         count(*) FILTER (WHERE ${expiredExpr})::text AS expired,
         count(*) FILTER (WHERE ${revokedExpr})::text AS revoked
       ${baseJoin}`,
      [auth.user.id],
    );
    const filter = params.status === 'active' ? activeExpr : params.status === 'expired' ? expiredExpr : params.status === 'revoked' ? revokedExpr : 'TRUE';
    const rows = await many<ShareRow & { note_title: string; workspace_id: string; workspace_name: string; role: string }>(
      `SELECT s.*, n.title AS note_title, w.id AS workspace_id, w.name AS workspace_name, m.role AS role
       ${baseJoin} AND ${filter}
       ORDER BY s.created_at DESC LIMIT $2 OFFSET $3`,
      [auth.user.id, params.limit, params.offset],
    );
    const canManageRoles = new Set(['owner', 'admin', 'editor']);
    return {
      total: Number(countsRow?.total ?? 0),
      counts: {
        active: Number(countsRow?.active ?? 0),
        expired: Number(countsRow?.expired ?? 0),
        revoked: Number(countsRow?.revoked ?? 0),
      },
      shares: rows.map((row) => {
        const active = !row.revoked_at && (!row.expires_at || row.expires_at > new Date());
        const token = decryptString(row.token_cipher, `share:${row.id}`);
        return {
          id: row.id,
          noteId: row.note_id,
          noteTitle: row.note_title,
          workspaceId: row.workspace_id,
          workspaceName: row.workspace_name,
          url: shareUrl(token, request),
          permission: row.permission,
          hasPassword: Boolean(row.password_hash),
          expiresAt: row.expires_at?.toISOString() ?? null,
          createdAt: row.created_at.toISOString(),
          revokedAt: row.revoked_at?.toISOString() ?? null,
          viewCount: row.view_count,
          lastAccessedAt: row.last_accessed_at?.toISOString() ?? null,
          status: row.revoked_at ? 'revoked' : row.expires_at && row.expires_at <= new Date() ? 'expired' : 'active',
          snapshot: row.snapshot_content_md !== null,
          snapshotVersion: row.snapshot_version,
          canManage: canManageRoles.has(row.role) && active,
        };
      }),
    };
  });

  // ---- Public share endpoints (no account required) ----

  app.post('/api/public/shares/:token/unlock', {
    config: { rateLimit: { max: 8, timeWindow: '10 minutes' } },
  }, async (request, reply) => {
    const { token } = parse(z.object({ token: z.string().min(8) }), request.params);
    const body = parse(z.object({ password: z.string().max(120) }), request.body);
    const share = await shareByToken(token);
    if (!share) throw errors.notFound('分享链接不存在或已失效');
    if (!share.password_hash) return { ok: true, accessToken: null };
    const ok = await verifyPassword(body.password, share.password_hash);
    if (!ok) throw errors.badRequest('密码不正确');
    const accessToken = signToken(
      { typ: 'share', sid: share.id, ph: sharePasswordFingerprint(share) },
      2 * 60 * 60,
    );
    setShareCookie(reply, accessToken);
    return { ok: true, accessToken };
  });

  app.get('/api/public/shares/:token', async (request, reply) => {
    const { token } = parse(z.object({ token: z.string().min(8) }), request.params);
    const loaded = await loadPublicShare(token, request);
    if (!loaded) throw errors.notFound('分享链接不存在或已失效');
    return reply.header('Cache-Control', 'no-store').send(loaded.payload);
  });

  app.put('/api/public/shares/:token/note', {
    config: { rateLimit: { max: 30, timeWindow: '10 minutes' } },
  }, async (request) => {
    const { token } = parse(z.object({ token: z.string().min(8) }), request.params);
    const share = await shareByToken(token);
    if (!share) throw errors.notFound('分享链接不存在或已失效');
    ensureAccess(request, share);
    if (share.permission !== 'edit') throw errors.forbidden('此分享不可编辑');
    if (share.snapshot_content_md !== null) throw errors.forbidden('此分享是固定快照，不可编辑');
    const body = parse(
      z.object({
        title: z.string().max(500).optional(),
        contentMd: z.string().max(2_000_000),
        baseVersion: z.number().int().nonnegative(),
        guestName: z.string().max(80).optional(),
      }),
      request.body,
    );
    const note = await one<{ id: string; workspace_id: string; created_by: string; title: string }>(
      'SELECT id, workspace_id, created_by, title FROM notes WHERE id = $1 AND deleted_at IS NULL AND trashed_at IS NULL',
      [share.note_id],
    );
    if (!note) throw errors.notFound('笔记不存在');
    const owner = await one<{ user_id: string }>(
      `SELECT user_id FROM workspace_members WHERE workspace_id = $1 AND role = 'owner' LIMIT 1`,
      [note.workspace_id],
    );
    if (!owner) throw errors.internal('工作区没有可用的所有者');
    const canonicalContent = body.contentMd.replace(
      new RegExp(`(?:https?://[^\\s)"']+)?/api/public/shares/${token}/attachments/([0-9a-fA-F-]{36})`, 'g'),
      '/api/attachments/$1/content',
    );
    const result = await updateNote({
      noteId: note.id,
      userId: owner.user_id,
      baseVersion: body.baseVersion,
      title: body.title,
      contentMd: canonicalContent,
      reason: 'auto',
      // The guest only has a capability for this note; renaming it must never
      // rewrite [[wiki links]] in other (private or trashed) notes.
      propagateLinks: false,
    });
    await audit({ action: 'share.public_edit', targetType: 'note', targetId: note.id, meta: { guestName: body.guestName || '访客' }, ip: clientIp(request) });
    await notify({
      userId: note.created_by,
      type: 'share_edit',
      title: '共享笔记被编辑',
      titleEn: 'Shared note edited',
      body: `${body.guestName || '一位访客'} 通过分享链接更新了《${result.note.title}》（v${result.note.version}）`,
      bodyEn: `${body.guestName || 'A guest'} updated “${result.note.title}” through a share link (v${result.note.version})`,
      link: `/app/note/${note.id}?panel=history&version=${result.note.version}`,
    });
    return { note: { id: result.note.id, title: result.note.title, version: result.note.version, updatedAt: result.note.updatedAt } };
  });

  app.post('/api/public/shares/:token/comments', {
    config: { rateLimit: { max: 20, timeWindow: '10 minutes' } },
  }, async (request) => {
    const { token } = parse(z.object({ token: z.string().min(8) }), request.params);
    const share = await shareByToken(token);
    if (!share) throw errors.notFound('分享链接不存在或已失效');
    ensureAccess(request, share);
    if (share.permission === 'view') throw errors.forbidden('此分享不可评论');
    const body = parse(
      z.object({ body: z.string().trim().min(1).max(5000), guestName: z.string().trim().max(80).optional() }),
      request.body,
    );
    const note = await one<{ id: string; created_by: string; title: string }>(
      'SELECT id, created_by, title FROM notes WHERE id = $1 AND deleted_at IS NULL AND trashed_at IS NULL',
      [share.note_id],
    );
    if (!note) throw errors.notFound('笔记不存在');
    const row = await one<{ id: string; created_at: Date; updated_at: Date }>(
      `INSERT INTO comments (note_id, guest_name, body, ip) VALUES ($1, $2, $3, $4) RETURNING id, created_at, updated_at`,
      [note.id, body.guestName || '访客', body.body, clientIp(request)],
    );
    await audit({ action: 'share.public_comment', targetType: 'note', targetId: note.id, meta: { guestName: body.guestName || '访客' }, ip: clientIp(request) });
    await notify({
      userId: note.created_by,
      type: 'comment',
      title: '新的分享评论',
      titleEn: 'New share comment',
      body: `${body.guestName || '一位访客'} 评论了《${note.title}》：${body.body.length > 100 ? `${body.body.slice(0, 100)}…` : body.body}`,
      bodyEn: `${body.guestName || 'A guest'} commented on “${note.title}”: ${body.body.length > 100 ? `${body.body.slice(0, 100)}…` : body.body}`,
      link: `/app/note/${note.id}?panel=comments&comment=${row!.id}`,
    });
    return {
      comment: {
        id: row!.id,
        noteId: note.id,
        authorId: null,
        authorName: body.guestName || '访客',
        isGuest: true,
        body: body.body,
        resolved: false,
        createdAt: row!.created_at.toISOString(),
        updatedAt: row!.updated_at.toISOString(),
      },
    };
  });

  app.get('/api/public/shares/:token/attachments/:attachmentId', async (request, reply) => {
    const { token, attachmentId } = parse(
      z.object({ token: z.string().min(8), attachmentId: z.string().uuid() }),
      request.params,
    );
    const { thumb } = parse(z.object({ thumb: z.enum(['0', '1']).optional() }), request.query);
    const share = await shareByToken(token);
    if (!share) throw errors.notFound();
    ensureAccess(request, share);
    const row = await one<{
      filename: string;
      mime: string;
      sha256: string;
      storage_key: string;
    }>(
      `SELECT a.filename, a.mime, a.sha256, a.storage_key
       FROM attachments a JOIN notes n ON n.id = a.note_id
       WHERE a.id = $1 AND a.note_id = $2 AND a.workspace_id = n.workspace_id AND a.deleted_at IS NULL
         AND n.deleted_at IS NULL AND n.trashed_at IS NULL`,
      [attachmentId, share.note_id],
    );
    if (!row) throw errors.notFound();
    let data: Buffer | null = null;
    let responseMime = row.mime;
    let etag = row.sha256;
    if (thumb === '1') {
      const thumbnail = await ensureAttachmentThumbnail(row.storage_key, row.mime);
      if (thumbnail) {
        data = thumbnail;
        responseMime = 'image/webp';
        etag = `${row.sha256}-thumb`;
      }
    }
    if (!data) {
      const processed = thumb === '1' ? null : await getProcessedShareImage(attachmentId).catch(() => null);
      if (processed) {
        data = processed.data;
        responseMime = processed.mime;
        etag = processed.etag;
      } else {
        data = await readAttachment(row.storage_key);
      }
    }
    const ifNone = request.headers['if-none-match'];
    if (ifNone && ifNone.includes(etag)) return reply.status(304).send();
    return reply
      .headers(sendFileHeaders(row.filename, responseMime, etag))
      .header('Content-Security-Policy', "default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'")
      .header('Cross-Origin-Resource-Policy', 'same-origin')
      .header('Vary', 'Cookie')
      .header('Cache-Control', share.password_hash ? 'no-store' : 'private, max-age=60, must-revalidate')
      .send(data);
  });
}
