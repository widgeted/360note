import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { many, one } from '../db.js';
import { clientIp, requireAuth } from '../auth.js';
import { errors } from '../lib/errors.js';
import { parse } from '../lib/validate.js';
import { audit } from '../lib/audit.js';
import { requireWorkspace, workspaceKind } from '../services/workspaces.js';

const viewFields = {
  name: z.string().trim().min(1).max(80),
  query: z.string().max(300).default(''),
  filter: z.enum(['all', 'recent', 'favorites', 'folder', 'tag']).default('all'),
  folderId: z.string().uuid().nullable().optional(),
  tagId: z.string().uuid().nullable().optional(),
  sort: z.enum(['updated', 'created', 'title', 'opened', 'relevance']).default('updated'),
};

interface SavedViewRow {
  id: string;
  workspace_id: string;
  name: string;
  query: string;
  filter: string;
  folder_id: string | null;
  tag_id: string | null;
  sort: string;
  created_at: Date;
  updated_at: Date;
}

function serializeView(row: SavedViewRow) {
  return {
    id: row.id,
    workspaceId: row.workspace_id,
    name: row.name,
    query: row.query,
    filter: row.filter,
    folderId: row.folder_id,
    tagId: row.tag_id,
    sort: row.sort,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
  };
}

async function validateViewRefs(workspaceId: string, filter: string, folderId: string | null | undefined, tagId: string | null | undefined) {
  if (filter === 'folder' && !folderId) throw errors.badRequest('保存文件夹视图需要选择文件夹');
  if (filter === 'tag' && !tagId) throw errors.badRequest('保存标签视图需要选择标签');
  if (folderId) {
    const folder = await one<{ id: string }>('SELECT id FROM folders WHERE id = $1 AND workspace_id = $2 AND trashed_at IS NULL', [folderId, workspaceId]);
    if (!folder) throw errors.badRequest('文件夹不存在');
  }
  if (tagId) {
    const tag = await one<{ id: string }>('SELECT id FROM tags WHERE id = $1 AND workspace_id = $2', [tagId, workspaceId]);
    if (!tag) throw errors.badRequest('标签不存在');
  }
}

export default async function viewRoutes(app: FastifyInstance) {
  app.get('/api/views', async (request) => {
    const auth = requireAuth(request);
    const { workspaceId } = parse(z.object({ workspaceId: z.string().uuid() }), request.query);
    await requireWorkspace(auth.user.id, workspaceId, 'read');
    if ((await workspaceKind(workspaceId)) === 'vault') return { views: [] };
    const rows = await many<SavedViewRow>(
      'SELECT * FROM saved_views WHERE workspace_id = $1 AND user_id = $2 ORDER BY updated_at DESC, lower(name)',
      [workspaceId, auth.user.id],
    );
    return { views: rows.map(serializeView) };
  });

  app.post('/api/views', async (request) => {
    const auth = requireAuth(request);
    const body = parse(z.object({ workspaceId: z.string().uuid(), ...viewFields }), request.body);
    if ((await workspaceKind(body.workspaceId)) === 'vault') throw errors.badRequest('加密空间不支持保存视图');
    await requireWorkspace(auth.user.id, body.workspaceId, 'read');
    const count = await one<{ count: string }>('SELECT count(*)::text AS count FROM saved_views WHERE workspace_id = $1 AND user_id = $2', [body.workspaceId, auth.user.id]);
    if (Number(count?.count ?? 0) >= 50) throw errors.badRequest('最多保存 50 个搜索视图，请先删除不用的视图');
    if (body.query.trim() && body.filter === 'all') {
      // free-text search in the whole workspace; still valid
    }
    await validateViewRefs(body.workspaceId, body.filter, body.folderId, body.tagId);
    const existing = await one<{ id: string }>(
      'SELECT id FROM saved_views WHERE workspace_id = $1 AND user_id = $2 AND lower(name) = lower($3)',
      [body.workspaceId, auth.user.id, body.name],
    );
    if (existing) throw errors.badRequest('已有同名视图，请换一个名称');
    const row = await one<SavedViewRow>(
      `INSERT INTO saved_views (workspace_id, user_id, name, query, filter, folder_id, tag_id, sort)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING *`,
      [body.workspaceId, auth.user.id, body.name, body.query.trim(), body.filter, body.folderId ?? null, body.tagId ?? null, body.sort],
    );
    await audit({ workspaceId: body.workspaceId, actorId: auth.user.id, action: 'view.create', targetType: 'saved_view', targetId: row!.id, meta: { name: row!.name }, ip: clientIp(request) });
    return { view: serializeView(row!) };
  });

  app.patch('/api/views/:id', async (request) => {
    const auth = requireAuth(request);
    const { id } = parse(z.object({ id: z.string().uuid() }), request.params);
    const existing = await one<SavedViewRow>('SELECT * FROM saved_views WHERE id = $1 AND user_id = $2', [id, auth.user.id]);
    if (!existing) throw errors.notFound('视图不存在');
    const body = parse(z.object(viewFields).partial(), request.body);
    const next = {
      name: body.name ?? existing.name,
      query: body.query ?? existing.query,
      filter: body.filter ?? existing.filter,
      folderId: body.folderId !== undefined ? body.folderId : existing.folder_id,
      tagId: body.tagId !== undefined ? body.tagId : existing.tag_id,
      sort: body.sort ?? existing.sort,
    };
    if ((await workspaceKind(existing.workspace_id)) === 'vault') throw errors.badRequest('加密空间不支持保存视图');
    await requireWorkspace(auth.user.id, existing.workspace_id, 'read');
    await validateViewRefs(existing.workspace_id, next.filter, next.folderId, next.tagId);
    const duplicate = await one<{ id: string }>(
      'SELECT id FROM saved_views WHERE workspace_id = $1 AND user_id = $2 AND lower(name) = lower($3) AND id <> $4',
      [existing.workspace_id, auth.user.id, next.name, id],
    );
    if (duplicate) throw errors.badRequest('已有同名视图，请换一个名称');
    const row = await one<SavedViewRow>(
      `UPDATE saved_views SET name = $2, query = $3, filter = $4, folder_id = $5, tag_id = $6, sort = $7, updated_at = now()
       WHERE id = $1 RETURNING *`,
      [id, next.name, next.query.trim(), next.filter, next.folderId ?? null, next.tagId ?? null, next.sort],
    );
    return { view: serializeView(row!) };
  });

  app.delete('/api/views/:id', async (request) => {
    const auth = requireAuth(request);
    const { id } = parse(z.object({ id: z.string().uuid() }), request.params);
    const row = await one<SavedViewRow>('DELETE FROM saved_views WHERE id = $1 AND user_id = $2 RETURNING *', [id, auth.user.id]);
    if (!row) throw errors.notFound('视图不存在');
    await audit({ workspaceId: row.workspace_id, actorId: auth.user.id, action: 'view.delete', targetType: 'saved_view', targetId: id, meta: { name: row.name }, ip: clientIp(request) });
    return { ok: true };
  });
}
