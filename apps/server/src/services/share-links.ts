import crypto from 'node:crypto';
import type { SharePermission } from '@360note/shared';
import { one } from '../db.js';
import { errors } from '../lib/errors.js';
import { encryptString, randomToken, sha256 } from '../lib/crypto.js';
import { hashPassword } from '../lib/passwords.js';
import { audit } from '../lib/audit.js';
import { getNoteForUser } from './notes.js';
import { scheduleImageAnalysis } from './media.js';

export interface CreateShareLinkInput {
  noteId: string;
  userId: string;
  permission: SharePermission;
  password?: string | null;
  expiresAt?: string | null;
  snapshot?: boolean;
  ip?: string | null;
}

export interface CreatedShareLink {
  id: string;
  token: string;
  permission: SharePermission;
  hasPassword: boolean;
  expiresAt: string | null;
  createdAt: string;
  snapshot: boolean;
  snapshotVersion: number | null;
}

/**
 * Single implementation of "create a share link". The REST route and the MCP
 * tool both call it, so permission checks, password hashing, token entropy and
 * audit can never drift apart.
 */
export async function createShareLink(input: CreateShareLinkInput): Promise<CreatedShareLink> {
  const { note } = await getNoteForUser(input.noteId, input.userId);
  const restrictions = await one<{ sharing_disabled: boolean; disabled_at: Date | null }>(
    'SELECT sharing_disabled, disabled_at FROM users WHERE id = $1',
    [input.userId],
  );
  if (restrictions?.sharing_disabled || restrictions?.disabled_at) {
    throw errors.forbidden('分享功能已被管理员停用');
  }
  if (note.vault) throw errors.forbidden('加密空间内容不可分享');
  if (!note.canShare) throw errors.forbidden('没有分享权限');
  if (note.trashedAt) throw errors.badRequest('请先恢复这篇笔记再创建分享');
  if (note.encrypted) throw errors.badRequest('端到端加密笔记不能创建公开分享');
  if (input.expiresAt && new Date(input.expiresAt) <= new Date()) {
    throw errors.badRequest('过期时间必须晚于现在');
  }
  const snapshot = input.snapshot === true;
  if (snapshot && input.permission === 'edit') {
    throw errors.badRequest('可编辑分享必须实时显示最新内容，不能使用固定快照');
  }

  // 12 random bytes = 96 bits, rendered as 16 base64url characters. This is
  // short enough to paste comfortably and still infeasible to brute-force.
  const token = randomToken(12);
  const shareId = crypto.randomUUID();
  const passwordHash = input.password ? await hashPassword(input.password) : null;
  const row = await one<{ created_at: Date }>(
    `INSERT INTO share_links (id, note_id, token_hash, token_cipher, permission, password_hash, expires_at, created_by,
       snapshot_title, snapshot_content_md, snapshot_version, snapshot_updated_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12) RETURNING created_at`,
    [
      shareId,
      input.noteId,
      sha256(token),
      encryptString(token, `share:${shareId}`),
      input.permission,
      passwordHash,
      input.expiresAt ? new Date(input.expiresAt) : null,
      input.userId,
      snapshot ? note.title : null,
      snapshot ? note.contentMd : null,
      snapshot ? note.version : null,
      snapshot ? new Date(note.updatedAt) : null,
    ],
  );
  scheduleImageAnalysis(note.id);
  await audit({
    workspaceId: note.workspaceId,
    actorId: input.userId,
    action: 'share.create',
    targetType: 'note',
    targetId: input.noteId,
    meta: { permission: input.permission, password: Boolean(input.password), expiresAt: input.expiresAt ?? null, snapshot },
    ip: input.ip ?? null,
  });
  return {
    id: shareId,
    token,
    permission: input.permission,
    hasPassword: Boolean(input.password),
    expiresAt: input.expiresAt ?? null,
    createdAt: row!.created_at.toISOString(),
    snapshot,
    snapshotVersion: snapshot ? note.version : null,
  };
}
