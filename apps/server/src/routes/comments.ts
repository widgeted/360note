import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { many, one } from '../db.js';
import { clientIp, requireAuth } from '../auth.js';
import { errors } from '../lib/errors.js';
import { parse } from '../lib/validate.js';
import { getNoteForUser } from '../services/notes.js';
import { requireWorkspace } from '../services/workspaces.js';
import { audit } from '../lib/audit.js';
import { notify } from '../services/sessions.js';

export default async function commentRoutes(app: FastifyInstance) {
  app.get('/api/notes/:id/comments', async (request) => {
    const auth = requireAuth(request);
    const { id } = parse(z.object({ id: z.string().uuid() }), request.params);
    const { note: commentNote } = await getNoteForUser(id, auth.user.id);
    if (commentNote.vault) throw errors.forbidden('加密空间不支持评论');
    const rows = await many<{
      id: string;
      note_id: string;
      user_id: string | null;
      guest_name: string | null;
      body: string;
      resolved: boolean;
      created_at: Date;
      updated_at: Date;
      display_name: string | null;
    }>(
      `SELECT c.*, u.display_name FROM comments c LEFT JOIN users u ON u.id = c.user_id
       WHERE c.note_id = $1 ORDER BY c.created_at ASC`,
      [id],
    );
    return {
      comments: rows.map((row) => ({
        id: row.id,
        noteId: row.note_id,
        authorId: row.user_id,
        authorName: row.display_name ?? row.guest_name ?? '访客',
        isGuest: !row.user_id,
        body: row.body,
        resolved: row.resolved,
        createdAt: row.created_at.toISOString(),
        updatedAt: row.updated_at.toISOString(),
      })),
    };
  });

  app.post('/api/notes/:id/comments', async (request) => {
    const auth = requireAuth(request);
    const { id } = parse(z.object({ id: z.string().uuid() }), request.params);
    const { note } = await getNoteForUser(id, auth.user.id);
    if (note.vault) throw errors.forbidden('加密空间不支持评论');
    const body = parse(z.object({ body: z.string().trim().min(1).max(5000) }), request.body);
    await requireWorkspace(auth.user.id, note.workspaceId, 'read');
    const row = await one<{ id: string; created_at: Date; updated_at: Date }>(
      `INSERT INTO comments (note_id, user_id, body, ip) VALUES ($1, $2, $3, $4) RETURNING id, created_at, updated_at`,
      [id, auth.user.id, body.body, clientIp(request)],
    );
    if (note.createdBy !== auth.user.id) {
      await notify({
        userId: note.createdBy,
        type: 'comment',
        title: '新的笔记评论',
        titleEn: 'New note comment',
        body: `${auth.user.display_name} 评论了《${note.title}》：${body.body.length > 100 ? `${body.body.slice(0, 100)}…` : body.body}`,
        bodyEn: `${auth.user.display_name} commented on “${note.title}”: ${body.body.length > 100 ? `${body.body.slice(0, 100)}…` : body.body}`,
        link: `/app/note/${id}?panel=comments&comment=${row!.id}`,
      });
    }
    return {
      comment: {
        id: row!.id,
        noteId: id,
        authorId: auth.user.id,
        authorName: auth.user.display_name,
        isGuest: false,
        body: body.body,
        resolved: false,
        createdAt: row!.created_at.toISOString(),
        updatedAt: row!.updated_at.toISOString(),
      },
    };
  });

  app.get('/api/comments/manage', async (request) => {
    const auth = requireAuth(request);
    const params = parse(
      z.object({
        status: z.enum(['all', 'open', 'resolved']).default('all'),
        limit: z.coerce.number().int().min(1).max(200).default(50),
        offset: z.coerce.number().int().min(0).default(0),
      }),
      request.query,
    );
    const where = `n.deleted_at IS NULL AND (n.created_by = $1 OR c.user_id = $1)`;
    const countsRow = await one<{ total: string; open: string; resolved: string }>(
      `SELECT count(*)::text AS total,
         count(*) FILTER (WHERE c.resolved = false)::text AS open,
         count(*) FILTER (WHERE c.resolved = true)::text AS resolved
       FROM comments c JOIN notes n ON n.id = c.note_id WHERE ${where}`,
      [auth.user.id],
    );
    const statusFilter = params.status === 'open' ? 'AND c.resolved = false' : params.status === 'resolved' ? 'AND c.resolved = true' : '';
    const rows = await many<{
      id: string;
      note_id: string;
      user_id: string | null;
      guest_name: string | null;
      body: string;
      resolved: boolean;
      created_at: Date;
      updated_at: Date;
      display_name: string | null;
      note_title: string;
      note_created_by: string;
      workspace_id: string;
      workspace_name: string;
    }>(
      `SELECT c.id, c.note_id, c.user_id, c.guest_name, c.body, c.resolved, c.created_at, c.updated_at,
        u.display_name, n.title AS note_title, n.created_by AS note_created_by,
        n.workspace_id, w.name AS workspace_name
       FROM comments c
       JOIN notes n ON n.id = c.note_id
       JOIN workspaces w ON w.id = n.workspace_id
       LEFT JOIN users u ON u.id = c.user_id
       WHERE ${where} ${statusFilter}
       ORDER BY c.resolved ASC, c.created_at DESC LIMIT $2 OFFSET $3`,
      [auth.user.id, params.limit, params.offset],
    );
    const total = Number(countsRow?.total ?? 0);
    return {
      total,
      counts: {
        all: total,
        open: Number(countsRow?.open ?? 0),
        resolved: Number(countsRow?.resolved ?? 0),
      },
      comments: rows.map((row) => ({
        id: row.id,
        noteId: row.note_id,
        noteTitle: row.note_title,
        workspaceId: row.workspace_id,
        workspaceName: row.workspace_name,
        authorId: row.user_id,
        authorName: row.display_name ?? row.guest_name ?? '访客',
        isGuest: !row.user_id,
        body: row.body,
        resolved: row.resolved,
        canDelete: row.user_id === auth.user.id || (row.user_id === null && row.note_created_by === auth.user.id),
        canResolve: row.user_id === auth.user.id || row.note_created_by === auth.user.id,
        createdAt: row.created_at.toISOString(),
        updatedAt: row.updated_at.toISOString(),
      })),
    };
  });

  app.patch('/api/comments/:id', async (request) => {
    const auth = requireAuth(request);
    const { id } = parse(z.object({ id: z.string().uuid() }), request.params);
    const comment = await one<{ user_id: string | null; note_id: string }>('SELECT user_id, note_id FROM comments WHERE id = $1', [id]);
    if (!comment) throw errors.notFound('评论不存在');
    const { note } = await getNoteForUser(comment.note_id, auth.user.id);
    const isAuthor = comment.user_id === auth.user.id;
    const isNoteAuthor = note.createdBy === auth.user.id;
    if (!isAuthor && !isNoteAuthor) throw errors.forbidden('只能编辑自己的评论，或由笔记作者标记解决状态');
    const body = parse(z.object({ body: z.string().trim().min(1).max(5000).optional(), resolved: z.boolean().optional() }), request.body);
    if (body.body !== undefined && !isAuthor) throw errors.forbidden('只能编辑自己的评论内容');
    const row = await one<{ id: string; body: string; resolved: boolean; updated_at: Date }>(
      `UPDATE comments SET body = COALESCE($2, body), resolved = COALESCE($3, resolved), updated_at = now()
       WHERE id = $1 RETURNING id, body, resolved, updated_at`,
      [id, body.body ?? null, body.resolved ?? null],
    );
    return { comment: { id: row!.id, body: row!.body, resolved: row!.resolved, updatedAt: row!.updated_at.toISOString() } };
  });

  app.delete('/api/comments/:id', async (request) => {
    const auth = requireAuth(request);
    const { id } = parse(z.object({ id: z.string().uuid() }), request.params);
    const comment = await one<{ user_id: string | null; note_id: string }>('SELECT user_id, note_id FROM comments WHERE id = $1', [id]);
    if (!comment) throw errors.notFound('评论不存在');
    const { note } = await getNoteForUser(comment.note_id, auth.user.id);
    const isOwner = comment.user_id === auth.user.id;
    const isNoteAuthorDeletingGuest = comment.user_id === null && note.createdBy === auth.user.id;
    if (!isOwner && !isNoteAuthorDeletingGuest) throw errors.forbidden('只能删除自己的评论；笔记作者可以删除匿名访客评论');
    await one('DELETE FROM comments WHERE id = $1 RETURNING id', [id]);
    await audit({ actorId: auth.user.id, action: 'comment.delete', targetType: 'comment', targetId: id });
    return { ok: true };
  });
}
