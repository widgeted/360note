import crypto from 'node:crypto';
import { imageSize } from 'image-size';
import type { Attachment } from '@360note/shared';
import { config } from '../config.js';
import { one } from '../db.js';
import { errors } from '../lib/errors.js';
import {
  attachmentStorageKey,
  checksum,
  isDisplayableImage,
  safeFilename,
  saveAttachment,
  sniffMime,
} from '../lib/storage.js';
import { getNoteForUser } from './notes.js';
import { queueOcr } from '../lib/ocr.js';
import { ensureAttachmentThumbnail } from '../lib/thumbnails.js';
import { getAttachmentStorageConfig } from '../lib/object-storage.js';
import { detectFunctionalImage, generateCoreIxThumbnail, isCoreIxPreviewable } from './media.js';
import { activeVaultKey } from '../lib/vault-session.js';
import { encryptVaultText, vaultFilenameAad } from '../lib/vault-crypto.js';
import type { FastifyBaseLogger } from 'fastify';

export interface CreateAttachmentInput {
  noteId: string;
  userId: string;
  filename: string;
  mimeHint?: string | null;
  buffer: Buffer;
  logger: FastifyBaseLogger;
}

/**
 * Store an uploaded buffer as an attachment. Shared by the multipart REST
 * endpoint and the MCP upload tool so validation, vault encryption, thumbnails
 * and OCR behave identically.
 */
export async function createAttachment(input: CreateAttachmentInput): Promise<Attachment> {
  const { note } = await getNoteForUser(input.noteId, input.userId);
  if (!note.canEdit) throw errors.forbidden('没有编辑权限');
  if (!input.buffer.length) throw errors.badRequest('文件为空');
  const mime = sniffMime(input.buffer, input.filename, input.mimeHint ?? '');
  const filename = safeFilename(input.filename);
  const vault = Boolean(note.vault);
  const vaultKey = vault ? activeVaultKey(note.workspaceId) : null;
  if (vault && !vaultKey) throw errors.locked('加密空间已锁定，请输入空间密码');
  const attachmentStorage = await getAttachmentStorageConfig();
  const functionalDetection =
    !vault && Boolean(attachmentStorage.detectFunctionalImages) && config.ocrEnabled && isDisplayableImage(mime);
  let width: number | null = null;
  let height: number | null = null;
  if (mime.startsWith('image/')) {
    try {
      const size = imageSize(input.buffer);
      width = size.width ?? null;
      height = size.height ?? null;
      if ((width ?? 0) > 12_000 || (height ?? 0) > 12_000) {
        throw errors.badRequest('图片尺寸过大，请压缩后再上传');
      }
    } catch (error) {
      if (error instanceof Error && error.name === 'AppError') throw error;
      /* not a decodable image */
    }
  }
  const attachmentId = crypto.randomUUID();
  const localKey = attachmentStorageKey(note.workspaceId, attachmentId);
  const digest = checksum(input.buffer);
  const storageKey = await saveAttachment(localKey, input.buffer, undefined, vaultKey ?? undefined);
  const storedFilename = vault
    ? encryptVaultText(vaultKey!, filename, vaultFilenameAad(note.workspaceId, attachmentId))
    : filename;
  let hasThumbnail = false;
  if (!vault && isDisplayableImage(mime)) {
    // Generate before responding so the first render of the inserted image
    // does not race an asynchronous thumbnail upload to object storage.
    const thumbnail = await ensureAttachmentThumbnail(storageKey, mime, input.buffer);
    hasThumbnail = Boolean(thumbnail);
    if (!thumbnail) input.logger?.warn({ attachmentId }, 'failed to generate attachment thumbnail');
  }
  const row = await one<{
    id: string;
    note_id: string;
    filename: string;
    mime: string;
    size_bytes: string;
    width: number | null;
    height: number | null;
    created_at: Date;
  }>(
    `INSERT INTO attachments (id, workspace_id, note_id, filename, mime, size_bytes, sha256, storage_key, width, height, created_by, ocr_status, has_thumbnail)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
     RETURNING id, note_id, filename, mime, size_bytes, width, height, created_at`,
    [
      attachmentId,
      note.workspaceId,
      input.noteId,
      storedFilename,
      mime,
      input.buffer.length,
      digest,
      storageKey,
      width,
      height,
      input.userId,
      !vault && config.ocrEnabled && !functionalDetection ? 'pending' : 'none',
      hasThumbnail,
    ],
  );
  if (!vault && !hasThumbnail && isCoreIxPreviewable(mime, filename)) {
    hasThumbnail = await generateCoreIxThumbnail(attachmentId, storageKey, mime, filename);
  }
  if (!vault && config.ocrEnabled && !functionalDetection) void queueOcr(attachmentId, storageKey, mime, input.logger);
  if (!vault && functionalDetection) void detectFunctionalImage(attachmentId, storageKey, mime, input.logger);
  return {
    id: row!.id,
    noteId: row!.note_id,
    filename,
    mime: row!.mime,
    size: Number(row!.size_bytes),
    width: row!.width,
    height: row!.height,
    ocrStatus: !vault && config.ocrEnabled && !functionalDetection ? 'pending' : 'none',
    imageTags: [],
    hasThumbnail,
    createdAt: row!.created_at.toISOString(),
    url: `/api/attachments/${row!.id}/content`,
    thumbnailUrl: vault ? null : (hasThumbnail || isDisplayableImage(row!.mime) ? `/api/attachments/${row!.id}/content?thumb=1` : null),
  };
}
