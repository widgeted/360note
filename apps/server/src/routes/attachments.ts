import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { config } from '../config.js';
import { many, one } from '../db.js';
import { requireAuth } from '../auth.js';
import { errors } from '../lib/errors.js';
import { parse } from '../lib/validate.js';
import { deleteAttachment, isDisplayableImage, readAttachment, sendFileHeaders } from '../lib/storage.js';
import { getNoteForUser } from '../services/notes.js';
import { requireWorkspace, workspaceKind } from '../services/workspaces.js';
import { deleteAttachmentMedia } from '../services/media.js';
import { createAttachment } from '../services/attachments.js';
import { activeVaultKey } from '../lib/vault-session.js';
import { decryptVaultText, vaultFilenameAad } from '../lib/vault-crypto.js';
import { ensureAttachmentThumbnail } from '../lib/thumbnails.js';

export default async function attachmentRoutes(app: FastifyInstance) {
  app.post('/api/notes/:id/attachments', async (request, reply) => {
    const auth = requireAuth(request);
    const { id } = parse(z.object({ id: z.string().uuid() }), request.params);
    const part = await request.file({ limits: { fileSize: config.maxUploadBytes, files: 1 } });
    if (!part) throw errors.badRequest('没有上传文件');
    let buffer: Buffer;
    try {
      buffer = await part.toBuffer();
    } catch {
      throw errors.payloadTooLarge(`文件不能超过 ${Math.round(config.maxUploadBytes / 1024 / 1024)} MB`);
    }
    const attachment = await createAttachment({
      noteId: id,
      userId: auth.user.id,
      filename: part.filename,
      mimeHint: part.mimetype,
      buffer,
      logger: app.log,
    });
    return reply.status(201).send({ attachment });
  });

  app.get('/api/attachments/:id/content', async (request, reply) => {
    const auth = requireAuth(request);
    const { id } = parse(z.object({ id: z.string().uuid() }), request.params);
    const { thumb } = parse(z.object({ thumb: z.enum(['0', '1']).optional() }), request.query);
    const row = await one<{
      id: string;
      workspace_id: string;
      note_id: string;
      filename: string;
      mime: string;
      sha256: string;
      storage_key: string;
      note_trashed: Date | null;
      note_deleted: Date | null;
    }>(
      `SELECT a.id, a.workspace_id, a.note_id, a.filename, a.mime, a.sha256, a.storage_key,
              n.trashed_at AS note_trashed, n.deleted_at AS note_deleted
       FROM attachments a JOIN notes n ON n.id = a.note_id
       WHERE a.id = $1 AND a.deleted_at IS NULL`,
      [id],
    );
    if (!row || row.note_deleted) throw errors.notFound('附件不存在');
    await requireWorkspace(auth.user.id, row.workspace_id, 'read');
    const vault = (await workspaceKind(row.workspace_id)) === 'vault';
    const vaultKey = vault ? activeVaultKey(row.workspace_id) : null;
    if (vault && !vaultKey) throw errors.locked('加密空间已锁定，请输入空间密码');
    const filename = vault && vaultKey
      ? decryptVaultText(vaultKey, row.filename, vaultFilenameAad(row.workspace_id, row.id))
      : row.filename;
    let data: Buffer | null = null;
    let responseMime = row.mime;
    let etag = row.sha256;
    if (!vault && thumb === '1') {
      const thumbnail = await ensureAttachmentThumbnail(row.storage_key, row.mime);
      if (thumbnail) {
        data = thumbnail;
        responseMime = 'image/webp';
        etag = `${row.sha256}-thumb`;
      }
    }
    if (!data) data = await readAttachment(row.storage_key, vaultKey ?? undefined);
    const ifNone = request.headers['if-none-match'];
    if (!vault && ifNone && ifNone.includes(etag)) return reply.status(304).send();
    return reply
      .headers(sendFileHeaders(filename, responseMime, etag))
      .header('Content-Security-Policy', "default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'")
      .header('Cross-Origin-Resource-Policy', 'same-origin')
      .header('Cache-Control', vault ? 'no-store' : 'private, max-age=86400')
      .send(data);
  });

  app.get('/api/attachments/:id', async (request) => {
    const auth = requireAuth(request);
    const { id } = parse(z.object({ id: z.string().uuid() }), request.params);
    const row = await one<{
      id: string;
      workspace_id: string;
      note_id: string;
      filename: string;
      mime: string;
      size_bytes: string;
      width: number | null;
      height: number | null;
      ocr_status: string;
      created_at: Date;
    }>('SELECT id, workspace_id, note_id, filename, mime, size_bytes, width, height, ocr_status, created_at FROM attachments WHERE id = $1 AND deleted_at IS NULL', [id]);
    if (!row) throw errors.notFound('附件不存在');
    await requireWorkspace(auth.user.id, row.workspace_id, 'read');
    const vault = (await workspaceKind(row.workspace_id)) === 'vault';
    const vaultKey = vault ? activeVaultKey(row.workspace_id) : null;
    const filename = vault && vaultKey
      ? decryptVaultText(vaultKey, row.filename, vaultFilenameAad(row.workspace_id, row.id))
      : row.filename;
    return {
      attachment: {
        id: row.id,
        noteId: row.note_id,
        filename,
        mime: row.mime,
        size: Number(row.size_bytes),
        width: row.width,
        height: row.height,
        ocrStatus: row.ocr_status,
        createdAt: row.created_at.toISOString(),
      },
    };
  });

  app.delete('/api/attachments/:id', async (request) => {
    const auth = requireAuth(request);
    const { id } = parse(z.object({ id: z.string().uuid() }), request.params);
    const row = await one<{ workspace_id: string; note_id: string; storage_key: string }>(
      'SELECT workspace_id, note_id, storage_key FROM attachments WHERE id = $1 AND deleted_at IS NULL',
      [id],
    );
    if (!row) throw errors.notFound('附件不存在');
    const { note } = await getNoteForUser(row.note_id, auth.user.id);
    if (!note.canEdit) throw errors.forbidden();
    await deleteAttachmentMedia(id);
    await one('DELETE FROM attachments WHERE id = $1 RETURNING id', [id]);
    await deleteAttachment(row.storage_key);
    return { ok: true };
  });

  app.get('/api/notes/:id/attachments', async (request) => {
    const auth = requireAuth(request);
    const { id } = parse(z.object({ id: z.string().uuid() }), request.params);
    const { note } = await getNoteForUser(id, auth.user.id);
    return { attachments: note.attachments };
  });

  app.get('/api/attachments/:id/preview', async (request, reply) => {
    const auth = requireAuth(request);
    const { id } = parse(z.object({ id: z.string().uuid() }), request.params);
    const row = await one<{ id: string; workspace_id: string; filename: string; mime: string; storage_key: string; sha256: string }>(
      'SELECT id, workspace_id, filename, mime, storage_key, sha256 FROM attachments WHERE id = $1 AND deleted_at IS NULL',
      [id],
    );
    if (!row) throw errors.notFound();
    await requireWorkspace(auth.user.id, row.workspace_id, 'read');
    if (!isDisplayableImage(row.mime)) throw errors.notFound();
    const vault = (await workspaceKind(row.workspace_id)) === 'vault';
    const vaultKey = vault ? activeVaultKey(row.workspace_id) : null;
    const filename = vault && vaultKey
      ? decryptVaultText(vaultKey, row.filename, vaultFilenameAad(row.workspace_id, row.id))
      : row.filename;
    const data = await readAttachment(row.storage_key, vaultKey ?? undefined);
    return reply
      .headers(sendFileHeaders(filename, row.mime, row.sha256))
      .header('Cache-Control', vault ? 'no-store' : 'private, max-age=3600')
      .send(data);
  });
}
