import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { one } from '../db.js';
import { clientIp, requireAuth } from '../auth.js';
import { audit } from '../lib/audit.js';
import { errors } from '../lib/errors.js';
import { parse } from '../lib/validate.js';
import { requireWorkspace, workspaceKind } from '../services/workspaces.js';
import { getNoteForUser, updateNote } from '../services/notes.js';

const MAX_NOTES = 50;
const MAX_MATCHES_PER_NOTE = 20_000;
const MAX_UNDO_BYTES = 12 * 1024 * 1024;

const replaceInput = z.object({
  workspaceId: z.string().uuid(),
  ids: z.array(z.string().uuid()).min(1).max(MAX_NOTES),
  find: z.string().min(1).max(200),
  replace: z.string().max(500),
  caseSensitive: z.boolean().default(false),
  includeContent: z.boolean().default(true),
  includeTitle: z.boolean().default(false),
});

function literalRegex(find: string, caseSensitive: boolean): RegExp {
  return new RegExp(find.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), caseSensitive ? 'g' : 'gi');
}

function applyLiteralReplace(text: string, find: string, replacement: string, caseSensitive: boolean): { text: string; count: number } {
  const regex = literalRegex(find, caseSensitive);
  let count = 0;
  const next = text.replace(regex, () => {
    count++;
    if (count > MAX_MATCHES_PER_NOTE) throw errors.badRequest('单篇笔记匹配过多，请使用更具体的关键词');
    return replacement;
  });
  return { text: next, count };
}

function contextPair(text: string, find: string, replacement: string, caseSensitive: boolean): { before: string; after: string } {
  const regex = literalRegex(find, caseSensitive);
  const match = regex.exec(text);
  if (!match || match.index === undefined) {
    const preview = text.slice(0, 120).replace(/\s+/g, ' ').trim();
    return { before: preview, after: preview };
  }
  const start = Math.max(0, match.index - 55);
  const end = Math.min(text.length, match.index + match[0].length + 75);
  const before = `${start > 0 ? '…' : ''}${text.slice(start, end).replace(/\s+/g, ' ').trim()}${end < text.length ? '…' : ''}`;
  const replaced = text.slice(0, match.index) + replacement + text.slice(match.index + match[0].length);
  const afterEnd = Math.min(replaced.length, end + replacement.length - match[0].length);
  const after = `${start > 0 ? '…' : ''}${replaced.slice(start, afterEnd).replace(/\s+/g, ' ').trim()}${afterEnd < replaced.length ? '…' : ''}`;
  return { before, after };
}

async function requireWritableWorkspace(userId: string, workspaceId: string): Promise<void> {
  if ((await workspaceKind(workspaceId)) === 'vault') throw errors.forbidden('加密空间不支持批量查找替换');
  await requireWorkspace(userId, workspaceId, 'write');
}

interface PreparedChange {
  noteId: string;
  title: string;
  contentMd: string;
  nextTitle: string;
  nextContentMd: string;
  baseVersion: number;
  matches: number;
  titleCount: number;
  contentCount: number;
}

async function prepare(input: z.infer<typeof replaceInput>, userId: string) {
  const items: PreparedChange[] = [];
  const skipped: Array<{ noteId: string; title?: string; reason: string }> = [];
  let undoBytes = 0;
  for (const id of [...new Set(input.ids)]) {
    try {
      const { note } = await getNoteForUser(id, userId);
      if (note.workspaceId !== input.workspaceId) throw errors.badRequest('笔记不在当前空间');
      if (note.vault) throw errors.badRequest('加密空间不支持批量查找替换');
      if (note.trashedAt) throw errors.badRequest('回收站中的笔记不可替换');
      if (!note.canEdit) throw errors.forbidden('没有编辑权限');
      let titleCount = 0;
      let nextTitle = note.title;
      if (input.includeTitle) {
        const replaced = applyLiteralReplace(note.title, input.find, input.replace, input.caseSensitive);
        nextTitle = replaced.text.slice(0, 500);
        titleCount = replaced.count;
      }
      let contentCount = 0;
      let nextContentMd = note.contentMd;
      if (input.includeContent) {
        const replaced = applyLiteralReplace(note.contentMd, input.find, input.replace, input.caseSensitive);
        nextContentMd = replaced.text;
        contentCount = replaced.count;
      }
      if (titleCount + contentCount === 0) continue;
      undoBytes += Buffer.byteLength(note.title, 'utf8') + Buffer.byteLength(note.contentMd, 'utf8') + 256;
      if (undoBytes > MAX_UNDO_BYTES) throw errors.badRequest('所选笔记内容超过 12MB，无法保留可撤销副本，请减少选择后分批替换');
      items.push({
        noteId: note.id,
        title: note.title,
        contentMd: note.contentMd,
        nextTitle,
        nextContentMd,
        baseVersion: note.version,
        matches: titleCount + contentCount,
        titleCount,
        contentCount,
      });
    } catch (error) {
      skipped.push({
        noteId: id,
        reason: error instanceof Error ? error.message.slice(0, 200) : '无法读取笔记',
      });
    }
  }
  return { items, skipped };
}

export default async function batchRoutes(app: FastifyInstance) {
  app.post('/api/notes/batch-replace/preview', async (request) => {
    const auth = requireAuth(request);
    const input = parse(replaceInput, request.body);
    if (!input.includeContent && !input.includeTitle) throw errors.badRequest('请选择要替换的正文或标题');
    await requireWritableWorkspace(auth.user.id, input.workspaceId);
    const { items, skipped } = await prepare(input, auth.user.id);
    return {
      items: items.map((item) => {
        const useTitle = !(input.includeContent && item.contentCount > 0) && item.titleCount > 0;
        const pair = contextPair(
          useTitle ? item.title : item.contentMd,
          input.find,
          input.replace,
          input.caseSensitive,
        );
        return {
          noteId: item.noteId,
          title: item.title,
          version: item.baseVersion,
          titleCount: item.titleCount,
          contentCount: item.contentCount,
          total: item.matches,
          before: pair.before,
          after: pair.after,
        };
      }),
      totalMatches: items.reduce((sum, item) => sum + item.matches, 0),
      totalNotes: items.length,
      skipped,
    };
  });

  app.post('/api/notes/batch-replace', {
    config: { rateLimit: { max: 20, timeWindow: '10 minutes' } },
  }, async (request) => {
    const auth = requireAuth(request);
    const input = parse(replaceInput.extend({
      versions: z.record(z.string().uuid(), z.number().int().nonnegative()),
    }), request.body);
    if (!input.includeContent && !input.includeTitle) throw errors.badRequest('请选择要替换的正文或标题');
    await requireWritableWorkspace(auth.user.id, input.workspaceId);
    const { items, skipped } = await prepare(input, auth.user.id);
    // Any note not in the previewed version list is skipped rather than
    // overwriting text the user did not confirm.
    const applicable = items.filter((item) => input.versions[item.noteId] === item.baseVersion);
    const applied: Array<{ noteId: string; title: string; version: number; matches: number; titleCount: number; contentCount: number }> = [];
    const changes: Array<{ noteId: string; title: string; contentMd: string; appliedVersion: number }> = [];
    for (const item of items) {
      if (!applicable.includes(item)) {
        skipped.push({ noteId: item.noteId, title: item.title, reason: '笔记已更新，请重新预览' });
      }
    }
    for (const item of applicable) {
      try {
        const result = await updateNote({
          noteId: item.noteId,
          userId: auth.user.id,
          title: item.nextTitle,
          contentMd: item.nextContentMd,
          baseVersion: input.versions[item.noteId],
          reason: 'manual',
          // Batch replace must never rewrite wiki links in notes the user did
          // not select, even when the replacement touches titles.
          propagateLinks: false,
        });
        applied.push({
          noteId: item.noteId,
          title: result.note.title,
          version: result.note.version,
          matches: item.matches,
          titleCount: item.titleCount,
          contentCount: item.contentCount,
        });
        changes.push({ noteId: item.noteId, title: item.title, contentMd: item.contentMd, appliedVersion: result.note.version });
      } catch (error) {
        skipped.push({
          noteId: item.noteId,
          title: item.title,
          reason: error instanceof Error ? error.message.slice(0, 200) : '更新失败',
        });
      }
    }
    let undoId: string | null = null;
    if (changes.length) {
      const summary = {
        applied: changes.length,
        matches: applied.reduce((sum, item) => sum + item.matches, 0),
        titles: applied.slice(0, 8).map((item) => item.title),
      };
      const row = await one<{ id: string }>(
        `INSERT INTO batch_replace_undos (workspace_id, user_id, summary, changes, expires_at)
         VALUES ($1, $2, $3, $4, now() + interval '24 hours') RETURNING id`,
        [input.workspaceId, auth.user.id, JSON.stringify(summary), JSON.stringify(changes)],
      );
      undoId = row!.id;
      await audit({
        workspaceId: input.workspaceId,
        actorId: auth.user.id,
        action: 'note.batch_replace',
        targetType: 'workspace',
        targetId: input.workspaceId,
        meta: { undoId, applied: changes.length, matches: summary.matches },
        ip: clientIp(request),
      });
    }
    return {
      undoId,
      applied,
      skipped,
      totalMatches: applied.reduce((sum, item) => sum + item.matches, 0),
    };
  });

  app.get('/api/notes/batch-replace/latest', async (request) => {
    const auth = requireAuth(request);
    const { workspaceId } = parse(z.object({ workspaceId: z.string().uuid() }), request.query);
    await requireWritableWorkspace(auth.user.id, workspaceId);
    const row = await one<{ id: string; summary: Record<string, unknown>; created_at: Date; expires_at: Date }>(
      `SELECT id, summary, created_at, expires_at FROM batch_replace_undos
       WHERE user_id = $1 AND workspace_id = $2 AND undone_at IS NULL AND expires_at > now()
       ORDER BY created_at DESC LIMIT 1`,
      [auth.user.id, workspaceId],
    );
    return {
      undo: row
        ? { id: row.id, summary: row.summary, createdAt: row.created_at.toISOString(), expiresAt: row.expires_at.toISOString() }
        : null,
    };
  });

  app.post('/api/notes/batch-replace/:id/undo', {
    config: { rateLimit: { max: 20, timeWindow: '10 minutes' } },
  }, async (request) => {
    const auth = requireAuth(request);
    const { id } = parse(z.object({ id: z.string().uuid() }), request.params);
    const row = await one<{ id: string; workspace_id: string; changes: Array<{ noteId: string; title: string; contentMd: string; appliedVersion: number }>; undone_at: Date | null; expires_at: Date }>(
      'SELECT id, workspace_id, changes, undone_at, expires_at FROM batch_replace_undos WHERE id = $1 AND user_id = $2',
      [id, auth.user.id],
    );
    if (!row) throw errors.notFound('撤销记录不存在');
    if (row.undone_at) throw errors.badRequest('这次替换已经撤销过了');
    if (row.expires_at.getTime() <= Date.now()) throw errors.badRequest('撤销记录已过期（保留 24 小时）');
    await requireWritableWorkspace(auth.user.id, row.workspace_id);
    const changes = Array.isArray(row.changes) ? row.changes : [];
    const conflicts: Array<{ noteId: string; title?: string; reason: string }> = [];
    for (const change of changes) {
      try {
        const { note } = await getNoteForUser(change.noteId, auth.user.id);
        if (note.version !== change.appliedVersion) conflicts.push({ noteId: change.noteId, title: note.title, reason: '替换后又被编辑过' });
        else if (!note.canEdit) conflicts.push({ noteId: change.noteId, title: note.title, reason: '没有编辑权限' });
      } catch (error) {
        conflicts.push({ noteId: change.noteId, reason: error instanceof Error ? error.message.slice(0, 160) : '无法访问' });
      }
    }
    if (conflicts.length) {
      throw errors.conflict('部分笔记在替换后已发生变化，未执行撤销以免覆盖新内容', { conflicts });
    }
    const restored: string[] = [];
    try {
      for (const change of changes) {
        await updateNote({
          noteId: change.noteId,
          userId: auth.user.id,
          title: change.title,
          contentMd: change.contentMd,
          baseVersion: change.appliedVersion,
          reason: 'manual',
          propagateLinks: false,
        });
        restored.push(change.noteId);
      }
    } catch (error) {
      if (restored.length) {
        throw errors.conflict('撤销过程中部分笔记已恢复，其余因并发更新停止；请检查笔记版本后再试', { restored, error: (error as Error).message });
      }
      throw error;
    }
    await one('UPDATE batch_replace_undos SET undone_at = now() WHERE id = $1 RETURNING id', [id]);
    await audit({
      workspaceId: row.workspace_id,
      actorId: auth.user.id,
      action: 'note.batch_replace.undo',
      targetType: 'workspace',
      targetId: row.workspace_id,
      meta: { undoId: id, restored: restored.length },
      ip: clientIp(request),
    });
    return { ok: true, restored: restored.length };
  });
}
