import type { Attachment, FolderPathItem, Note, NoteSummary, Role, TagRef } from '@360note/shared';
import crypto from 'node:crypto';
import { many, one, transaction, type Queryable } from '../db.js';
import { config } from '../config.js';
import { errors } from '../lib/errors.js';
import { excerpt as makeExcerpt, extractWikiLinks, stripTitleHeading, wordCount } from '../lib/text.js';
import { requireWorkspace, workspaceKind } from './workspaces.js';
import { activeVaultKey } from '../lib/vault-session.js';
import {
  decryptVaultText,
  encryptVaultText,
  vaultNoteBodyAad,
  vaultNoteTitleAad,
  vaultVersionBodyAad,
  vaultVersionTitleAad,
  vaultFilenameAad,
} from '../lib/vault-crypto.js';
import { attachmentStorageKey, deleteAttachment, readAttachment, saveAttachment } from '../lib/storage.js';
import { cleanupNoteMedia, cleanupNotesMedia } from './media.js';

interface NoteRow {
  id: string;
  workspace_id: string;
  folder_id: string | null;
  title: string;
  content_md: string;
  excerpt: string;
  version: number;
  is_favorite: boolean;
  is_pinned: boolean;
  encrypted: boolean;
  cipher_title?: string | null;
  cipher_body?: string | null;
  workspace_kind?: string;
  created_by: string;
  updated_by: string;
  created_at: Date;
  updated_at: Date;
  last_opened_at: Date | null;
  trashed_at: Date | null;
  tags: unknown;
  attachment_count?: string;
}

interface AttachmentRow {
  id: string;
  note_id: string;
  filename: string;
  mime: string;
  size_bytes: string;
  width: number | null;
  height: number | null;
  ocr_status: Attachment['ocrStatus'];
  image_tags?: unknown;
  has_thumbnail?: boolean;
  created_at: Date;
}

function currentVaultKey(workspaceId: string): Buffer | null {
  return activeVaultKey(workspaceId);
}

function requireVaultDataKey(workspaceId: string): Buffer {
  const key = currentVaultKey(workspaceId);
  if (!key) throw errors.locked('加密空间已锁定，请输入空间密码');
  return key;
}

function isVaultRow(row: { workspace_kind?: string }): boolean {
  return row.workspace_kind === 'vault';
}

function mapTags(input: unknown): TagRef[] {
  if (!Array.isArray(input)) return [];
  return input.map((tag) => ({
    id: String((tag as Record<string, unknown>).id),
    name: String((tag as Record<string, unknown>).name),
    color: ((tag as Record<string, unknown>).color as string | null) ?? null,
  }));
}

function mapAttachment(row: AttachmentRow, vaultKey?: Buffer | null, workspaceId?: string): Attachment {
  return {
    id: row.id,
    noteId: row.note_id,
    filename: vaultKey && workspaceId
      ? decryptVaultText(vaultKey, row.filename, vaultFilenameAad(workspaceId, row.id))
      : row.filename,
    mime: row.mime,
    size: Number(row.size_bytes),
    width: row.width,
    height: row.height,
    ocrStatus: row.ocr_status,
    imageTags: Array.isArray(row.image_tags) ? row.image_tags.map(String) : [],
    hasThumbnail: Boolean(row.has_thumbnail),
    createdAt: row.created_at.toISOString(),
  };
}

export function mapSummary(row: NoteRow): NoteSummary {
  const vault = isVaultRow(row);
  const key = vault ? requireVaultDataKey(row.workspace_id) : null;
  const title = vault
    ? decryptVaultText(key!, row.cipher_title, vaultNoteTitleAad(row.workspace_id, row.id))
    : row.title;
  const content = vault
    ? decryptVaultText(key!, row.cipher_body, vaultNoteBodyAad(row.workspace_id, row.id))
    : row.content_md;
  return {
    id: row.id,
    workspaceId: row.workspace_id,
    folderId: row.folder_id,
    title: title || '未命名笔记',
    excerpt: vault ? makeExcerpt(content, 160) : row.excerpt,
    version: row.version,
    isFavorite: row.is_favorite,
    isPinned: row.is_pinned,
    encrypted: vault || row.encrypted,
    vault,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
    trashedAt: row.trashed_at?.toISOString() ?? null,
    tags: mapTags(row.tags),
    attachmentCount: Number(row.attachment_count ?? 0),
  };
}

const SUMMARY_BASE = `
  n.id, n.workspace_id, n.folder_id, n.title, n.excerpt, n.version,
  n.is_favorite, n.is_pinned, n.encrypted, n.cipher_title, n.cipher_body,
  n.created_by, n.updated_by,
  n.created_at, n.updated_at, n.last_opened_at, n.trashed_at
`;

const SUMMARY_EXTRA = `
  (SELECT w.kind FROM workspaces w WHERE w.id = n.workspace_id) AS workspace_kind,
  COALESCE((
    SELECT json_agg(json_build_object('id', t.id, 'name', t.name, 'color', t.color) ORDER BY lower(t.name))
    FROM note_tags nt JOIN tags t ON t.id = nt.tag_id WHERE nt.note_id = n.id
  ), '[]'::json) AS tags,
  (SELECT count(*)::text FROM attachments a WHERE a.note_id = n.id AND a.deleted_at IS NULL) AS attachment_count
`;

/** List/search rows never need the full note body. */
const SUMMARY_SELECT = `${SUMMARY_BASE},${SUMMARY_EXTRA}`;
/** Single-note reads still need content_md and every encryption column. */
const NOTE_SELECT = `n.*,${SUMMARY_EXTRA}`;

export async function getNoteRow(noteId: string, client?: Queryable, forUpdate = false): Promise<NoteRow | null> {
  return one<NoteRow>(
    `SELECT ${NOTE_SELECT} FROM notes n WHERE n.id = $1 AND n.deleted_at IS NULL${forUpdate ? ' FOR UPDATE OF n' : ''}`,
    [noteId],
    client,
  );
}

export async function getFolderPath(
  folderId: string | null,
  workspaceId: string,
  client?: Queryable,
): Promise<FolderPathItem[]> {
  if (!folderId) return [];
  const path: FolderPathItem[] = [];
  let current: string | null = folderId;
  for (let depth = 0; current && depth < 32; depth++) {
    const row: { id: string; name: string; parent_id: string | null; trashed_at: Date | null } | null = await one(
      'SELECT id, name, parent_id, trashed_at FROM folders WHERE id = $1 AND workspace_id = $2',
      [current, workspaceId],
    );
    if (!row) break;
    path.unshift({ id: row.id, name: row.name });
    if (row.trashed_at) break;
    current = row.parent_id;
  }
  return path;
}

export async function serializeNote(row: NoteRow, role: Role, client?: Queryable): Promise<Note> {
  const vault = isVaultRow(row);
  const vaultKey = vault ? requireVaultDataKey(row.workspace_id) : null;
  const attachments = await many<AttachmentRow>(
    `SELECT id, note_id, filename, mime, size_bytes, width, height, ocr_status, image_tags, has_thumbnail, created_at
     FROM attachments WHERE note_id = $1 AND deleted_at IS NULL ORDER BY created_at ASC`,
    [row.id],
    client,
  );
  const canEdit = ['editor', 'admin', 'owner'].includes(role);
  const content = vault
    ? decryptVaultText(vaultKey!, row.cipher_body, vaultNoteBodyAad(row.workspace_id, row.id))
    : row.content_md;
  return {
    ...mapSummary(row),
    contentMd: content,
    createdBy: row.created_by,
    updatedBy: row.updated_by,
    folderPath: await getFolderPath(row.folder_id, row.workspace_id, client),
    attachments: attachments.map((attachment) => mapAttachment(attachment, vaultKey, row.workspace_id)),
    wordCount: wordCount(content),
    canEdit,
    canShare: canEdit && !vault,
  };
}

export async function listingNotes(input: {
  workspaceId: string;
  userId: string;
  filter?: string;
  folderId?: string;
  tagId?: string;
  sort?: string;
  q?: string;
  limit?: number;
  offset?: number;
}): Promise<{ notes: NoteSummary[]; total: number; allTotal: number }> {
  await requireWorkspace(input.userId, input.workspaceId, 'read');
  if (input.q && input.q.trim() && (await workspaceKind(input.workspaceId)) === 'vault') {
    throw errors.badRequest('加密空间内搜索不可用，请直接浏览笔记');
  }
  const conditions: string[] = ['n.workspace_id = $1', 'n.deleted_at IS NULL'];
  const params: unknown[] = [input.workspaceId];
  const add = (value: unknown) => {
    params.push(value);
    return `$${params.length}`;
  };

  if (input.filter === 'trash') {
    conditions.push('n.trashed_at IS NOT NULL');
  } else {
    conditions.push('n.trashed_at IS NULL');
  }

  if (input.filter === 'favorites') conditions.push('n.is_favorite = true');
  if (input.filter === 'recent') {
    conditions.push(`n.updated_at > now() - interval '30 days'`);
  }
  if (input.filter === 'folder') {
    if (!input.folderId) throw errors.badRequest('缺少文件夹');
    conditions.push(`n.folder_id = ${add(input.folderId)}`);
  }
  if (input.filter === 'tag') {
    if (!input.tagId) throw errors.badRequest('缺少标签');
    const p = add(input.tagId);
    conditions.push(`EXISTS (SELECT 1 FROM note_tags nt WHERE nt.note_id = n.id AND nt.tag_id = ${p})`);
  }
  if (input.filter === 'shared') {
    conditions.push(`EXISTS (SELECT 1 FROM share_links sl WHERE sl.note_id = n.id AND sl.revoked_at IS NULL AND (sl.expires_at IS NULL OR sl.expires_at > now()))`);
  }

  if (input.q && input.q.trim()) {
    const q = input.q.trim();
    const p = add(`%${q.replace(/[%_]/g, (m) => `\\${m}`)}%`);
    conditions.push(
      `(n.title ILIKE ${p} OR n.content_md ILIKE ${p} OR EXISTS (
        SELECT 1 FROM note_tags nt JOIN tags t ON t.id = nt.tag_id
        WHERE nt.note_id = n.id AND t.name ILIKE ${p}
      ) OR EXISTS (
        SELECT 1 FROM attachments a WHERE a.note_id = n.id AND a.deleted_at IS NULL AND (a.filename ILIKE ${p} OR a.ocr_text ILIKE ${p} OR a.image_tags::text ILIKE ${p})
      ))`,
    );
  }

  const order =
    input.sort === 'title'
      ? 'lower(n.title) ASC, n.updated_at DESC'
      : input.sort === 'created'
        ? 'n.created_at DESC'
        : input.sort === 'opened'
          ? 'n.last_opened_at DESC NULLS LAST, n.updated_at DESC'
          : 'n.is_pinned DESC, n.updated_at DESC';

  const limit = Math.min(Math.max(Number(input.limit) || 40, 1), 100);
  const offset = Math.max(Number(input.offset) || 0, 0);
  const where = conditions.join(' AND ');
  const [totalRow, allTotalRow] = await Promise.all([
    one<{ count: string }>(`SELECT count(*)::text AS count FROM notes n WHERE ${where}`, params),
    one<{ count: string }>(
      `SELECT count(*)::text AS count FROM notes n
       WHERE n.workspace_id = $1 AND n.deleted_at IS NULL AND n.trashed_at IS NULL`,
      [input.workspaceId],
    ),
  ]);
  const rows = await many<NoteRow>(
    `SELECT ${SUMMARY_SELECT} FROM notes n WHERE ${where} ORDER BY ${order} LIMIT ${add(limit)} OFFSET ${add(offset)}`,
    params,
  );
  return {
    notes: rows.map(mapSummary),
    total: Number(totalRow?.count ?? 0),
    allTotal: Number(allTotalRow?.count ?? 0),
  };
}

export async function getRecentFullNotes(workspaceId: string, userId: string, limit = 120): Promise<Note[]> {
  const role = await requireWorkspace(userId, workspaceId, 'read');
  const rows = await many<NoteRow>(
    `SELECT ${NOTE_SELECT} FROM notes n
     WHERE n.workspace_id = $1 AND n.deleted_at IS NULL AND n.trashed_at IS NULL
     ORDER BY n.updated_at DESC LIMIT $2`,
    [workspaceId, Math.min(Math.max(limit, 1), 300)],
  );
  const notes: Note[] = [];
  for (const row of rows) {
    try {
      notes.push(await serializeNote(row, role));
    } catch {
      /* skip unreadable note */
    }
  }
  return notes;
}

export async function getNoteForUser(noteId: string, userId: string): Promise<{ note: Note; role: Role; row: NoteRow }> {
  const row = await getNoteRow(noteId);
  if (!row) throw errors.notFound('笔记不存在');
  const role = await requireWorkspace(userId, row.workspace_id, 'read');
  return { note: await serializeNote(row, role), role, row };
}

function untitledTitle(): string {
  return '未命名笔记';
}

function deriveTitle(title: string | undefined, content: string): string {
  if (title && title.trim()) return title.trim().slice(0, 500);
  const heading = content.match(/^#\s+(.+)$/m);
  if (heading) return heading[1].trim().slice(0, 500);
  const line = content
    .split('\n')
    .map((value) => value.trim())
    .find((value) => value.length > 0);
  return line ? line.replace(/^[#>*+\-\d.\s]+/, '').slice(0, 160) : untitledTitle();
}

async function validateFolder(
  folderId: string | null | undefined,
  workspaceId: string,
  client?: Queryable,
): Promise<string | null> {
  if (!folderId) return null;
  const folder = await one<{ id: string; trashed_at: Date | null }>(
    'SELECT id, trashed_at FROM folders WHERE id = $1 AND workspace_id = $2',
    [folderId, workspaceId],
    client,
  );
  if (!folder || folder.trashed_at) throw errors.badRequest('目标文件夹不存在');
  return folder.id;
}

export async function rebuildLinks(client: Queryable, noteId: string, workspaceId: string, content: string): Promise<void> {
  await client.query('DELETE FROM note_links WHERE source_note_id = $1', [noteId]);
  const titles = extractWikiLinks(content).slice(0, 500);
  for (const title of titles) {
    await client.query(
      `INSERT INTO note_links (source_note_id, target_note_id, target_title)
       SELECT $1, (SELECT n.id FROM notes n
         WHERE n.workspace_id = $2 AND n.deleted_at IS NULL AND lower(n.title) = lower($3)
         ORDER BY n.updated_at DESC LIMIT 1), $3
       ON CONFLICT (source_note_id, target_title)
       DO UPDATE SET target_note_id = EXCLUDED.target_note_id`,
      [noteId, workspaceId, title],
    );
  }
}

async function setTags(client: Queryable, noteId: string, workspaceId: string, tagIds?: string[], tagNames?: string[]): Promise<void> {
  if (!tagIds && !tagNames) return;
  await client.query('DELETE FROM note_tags WHERE note_id = $1', [noteId]);
  if (tagIds && tagIds.length) {
    await client.query(
      `INSERT INTO note_tags (note_id, tag_id)
       SELECT $1, t.id FROM tags t WHERE t.workspace_id = $2 AND t.id = ANY($3::uuid[])
       ON CONFLICT DO NOTHING`,
      [noteId, workspaceId, tagIds],
    );
  }
  if (tagNames && tagNames.length) {
    for (const name of [...new Set(tagNames.map((value) => value.trim()).filter(Boolean))].slice(0, 50)) {
      const tag = await client.query<{ id: string }>(
        `INSERT INTO tags (workspace_id, name) VALUES ($1, $2)
         ON CONFLICT (workspace_id, lower(name)) DO UPDATE SET name = tags.name
         RETURNING id`,
        [workspaceId, name.slice(0, 80)],
      );
      await client.query('INSERT INTO note_tags (note_id, tag_id) VALUES ($1, $2) ON CONFLICT DO NOTHING', [
        noteId,
        tag.rows[0].id,
      ]);
    }
  }
}

function versionStorage(
  dataKey: Buffer | null,
  workspaceId: string,
  noteId: string,
  title: string,
  content: string,
): { title: string; content: string } {
  if (!dataKey) return { title, content };
  return {
    title: encryptVaultText(dataKey, title, vaultVersionTitleAad(workspaceId, noteId)),
    content: encryptVaultText(dataKey, content, vaultVersionBodyAad(workspaceId, noteId)),
  };
}

function decryptVersion(
  dataKey: Buffer | null,
  workspaceId: string,
  noteId: string,
  title: string,
  content: string,
): { title: string; content: string } {
  if (!dataKey) return { title, content };
  return {
    title: decryptVaultText(dataKey, title, vaultVersionTitleAad(workspaceId, noteId)),
    content: decryptVaultText(dataKey, content, vaultVersionBodyAad(workspaceId, noteId)),
  };
}

export async function createNote(input: {
  workspaceId: string;
  userId: string;
  title?: string;
  contentMd?: string;
  folderId?: string | null;
  tagIds?: string[];
  tagNames?: string[];
  reason?: string;
}): Promise<Note> {
  const role = await requireWorkspace(input.userId, input.workspaceId, 'write');
  const vault = (await workspaceKind(input.workspaceId)) === 'vault';
  const dataKey = vault ? requireVaultDataKey(input.workspaceId) : null;
  let content = input.contentMd ?? '';
  const title = deriveTitle(input.title, content);
  content = stripTitleHeading(content, title);
  const folderId = await validateFolder(input.folderId, input.workspaceId);
  const noteId = crypto.randomUUID();
  const storedTitle = vault ? '' : title;
  const storedContent = vault ? '' : content;
  const cipherTitle = vault ? encryptVaultText(dataKey!, title, vaultNoteTitleAad(input.workspaceId, noteId)) : null;
  const cipherBody = vault ? encryptVaultText(dataKey!, content, vaultNoteBodyAad(input.workspaceId, noteId)) : null;
  const version = versionStorage(dataKey, input.workspaceId, noteId, title, content);
  const note = await transaction(async (client) => {
    const row = await client.query<NoteRow>(
      `INSERT INTO notes (id, workspace_id, folder_id, title, content_md, excerpt, cipher_title, cipher_body, encrypted, enc_version, version, created_by, updated_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 2, 1, $10, $10) RETURNING *`,
      [
        noteId,
        input.workspaceId,
        folderId,
        storedTitle,
        storedContent,
        vault ? '' : makeExcerpt(content),
        cipherTitle,
        cipherBody,
        vault,
        input.userId,
      ],
    );
    await client.query(
      `INSERT INTO note_versions (note_id, version, title, content_md, reason, created_by)
       VALUES ($1, 1, $2, $3, 'auto', $4) ON CONFLICT DO NOTHING`,
      [noteId, version.title, version.content, input.userId],
    );
    await setTags(client, noteId, input.workspaceId, input.tagIds, input.tagNames);
    if (!vault) await rebuildLinks(client, noteId, input.workspaceId, content);
    return row.rows[0];
  });
  const fresh = (await getNoteRow(noteId)) ?? note;
  return serializeNote(fresh, role);
}

async function snapshotVersion(
  client: Queryable,
  noteId: string,
  version: number,
  title: string,
  content: string,
  userId: string,
  reason: 'auto' | 'manual' | 'restore' | 'import' | 'conflict',
  force = false,
  workspaceId = '',
  dataKey: Buffer | null = null,
): Promise<void> {
  const stored = versionStorage(dataKey, workspaceId, noteId, title, content);
  if (!force) {
    const recent = await one<{ created_at: Date }>(
      'SELECT created_at FROM note_versions WHERE note_id = $1 ORDER BY version DESC LIMIT 1',
      [noteId],
      client,
    );
    if (recent && Date.now() - recent.created_at.getTime() < 5 * 60 * 1000) return;
  }
  await client.query(
    `INSERT INTO note_versions (note_id, version, title, content_md, reason, created_by)
     VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT (note_id, version) DO NOTHING`,
    [noteId, version, stored.title, stored.content, reason, userId],
  );
  await client.query(
    `DELETE FROM note_versions WHERE note_id = $1 AND id NOT IN (
      SELECT id FROM note_versions WHERE note_id = $1 ORDER BY version DESC LIMIT 60
    )`,
    [noteId],
  );
}

export async function addConflictVersion(input: {
  noteId: string;
  userId: string;
  title: string;
  contentMd: string;
}): Promise<{ version: number }> {
  const existing = await getNoteRow(input.noteId);
  if (!existing) throw errors.notFound('笔记不存在');
  await requireWorkspace(input.userId, existing.workspace_id, 'write');
  const vault = isVaultRow(existing);
  const dataKey = vault ? requireVaultDataKey(existing.workspace_id) : null;
  const stored = versionStorage(dataKey, existing.workspace_id, input.noteId, input.title.slice(0, 500) || '未命名笔记', input.contentMd);
  const version = await transaction(async (client) => {
    // Serialize concurrent conflict saves for the same note; the unique
    // (note_id, version) index must never turn a preserved snapshot into a 500.
    const note = await client.query<{ version: number }>(
      'SELECT version FROM notes WHERE id = $1 FOR UPDATE',
      [input.noteId],
    );
    if (!note.rowCount) throw errors.notFound('笔记不存在');
    const max = await client.query<{ max: string }>(
      'SELECT COALESCE(max(version), 0)::text AS max FROM note_versions WHERE note_id = $1',
      [input.noteId],
    );
    const next = Math.max(note.rows[0].version, Number(max.rows[0]?.max ?? 0)) + 1;
    await client.query(
      `INSERT INTO note_versions (note_id, version, title, content_md, reason, created_by)
       VALUES ($1, $2, $3, $4, 'conflict', $5)`,
      [input.noteId, next, stored.title, stored.content, input.userId],
    );
    await client.query(
      `DELETE FROM note_versions WHERE note_id = $1 AND id NOT IN (
         SELECT id FROM note_versions WHERE note_id = $1 ORDER BY version DESC LIMIT 60
       )`,
      [input.noteId],
    );
    return next;
  });
  return { version };
}

export async function updateNote(input: {
  noteId: string;
  userId: string;
  baseVersion?: number;
  title?: string;
  contentMd?: string;
  folderId?: string | null;
  isFavorite?: boolean;
  isPinned?: boolean;
  tagIds?: string[];
  tagNames?: string[];
  reason?: 'auto' | 'manual' | 'restore' | 'import' | 'conflict';
  touchOpened?: boolean;
  /** Public share edits must not rewrite wiki links in other notes. */
  propagateLinks?: boolean;
}): Promise<{ note: Note; linkUpdates: number }> {
  const initial = await getNoteRow(input.noteId);
  if (!initial) throw errors.notFound('笔记不存在');
  const role = await requireWorkspace(input.userId, initial.workspace_id, 'write');
  if (initial.trashed_at) throw errors.badRequest('请先恢复这篇笔记');
  const vault = isVaultRow(initial);
  const dataKey = vault ? requireVaultDataKey(initial.workspace_id) : null;
  const currentTitle = vault
    ? decryptVaultText(dataKey!, initial.cipher_title, vaultNoteTitleAad(initial.workspace_id, initial.id))
    : initial.title;
  const currentContent = vault
    ? decryptVaultText(dataKey!, initial.cipher_body, vaultNoteBodyAad(initial.workspace_id, initial.id))
    : initial.content_md;

  const result = await transaction(async (client) => {
    // Lock the note before reading its version. Concurrent saves queue on this
    // row; the second one sees the first one's committed version and gets 409
    // instead of silently overwriting it.
    const locked = await getNoteRow(input.noteId, client, true);
    if (!locked) throw errors.notFound('笔记不存在');
    if (locked.trashed_at) throw errors.badRequest('请先恢复这篇笔记');

    if (input.baseVersion !== undefined && input.baseVersion !== locked.version) {
      throw errors.conflict('这篇笔记已在其他设备更新', {
        code: 'VERSION_CONFLICT',
        current: await serializeNote(locked, role, client),
        baseVersion: input.baseVersion,
      });
    }

    const folderId =
      input.folderId === undefined
        ? locked.folder_id
        : await validateFolder(input.folderId, locked.workspace_id, client);
    const lockedTitle = vault
      ? decryptVaultText(dataKey!, locked.cipher_title, vaultNoteTitleAad(locked.workspace_id, locked.id))
      : locked.title;
    const lockedContent = vault
      ? decryptVaultText(dataKey!, locked.cipher_body, vaultNoteBodyAad(locked.workspace_id, locked.id))
      : locked.content_md;
    const title =
      input.title === undefined ? lockedTitle : (input.title.trim().slice(0, 500) || untitledTitle());
    let content = input.contentMd === undefined ? lockedContent : input.contentMd;
    content = stripTitleHeading(content, title);
    const oldTitle = lockedTitle;
    const reason = input.reason ?? 'auto';
    const forceSnapshot = reason !== 'auto';
    // Metadata-only changes (favorite, pin, folder, tags) must not consume a
    // document version: otherwise pinning a note while typing makes the next
    // autosave look like a stale-device conflict.
    const contentEdited = input.title !== undefined || input.contentMd !== undefined;
    const version = contentEdited ? locked.version + 1 : locked.version;

    const storedTitle = vault ? '' : title;
    const storedContent = vault ? '' : content;
    const cipherTitle = vault
      ? encryptVaultText(dataKey!, title, vaultNoteTitleAad(locked.workspace_id, locked.id))
      : locked.cipher_title ?? null;
    const cipherBody = vault
      ? encryptVaultText(dataKey!, content, vaultNoteBodyAad(locked.workspace_id, locked.id))
      : locked.cipher_body ?? null;
    const row = await client.query<NoteRow>(
      `UPDATE notes SET title = $2, content_md = $3, excerpt = $4, folder_id = $5,
         is_favorite = COALESCE($6, is_favorite), is_pinned = COALESCE($7, is_pinned),
         version = $8, updated_by = $9, updated_at = now(),
         cipher_title = $12, cipher_body = $13, encrypted = $14,
         last_opened_at = CASE WHEN $10 THEN now() ELSE last_opened_at END
       WHERE id = $1 AND version = $11 RETURNING *`,
      [
        input.noteId,
        storedTitle,
        storedContent,
        vault ? '' : makeExcerpt(content),
        folderId,
        input.isFavorite ?? null,
        input.isPinned ?? null,
        version,
        input.userId,
        input.touchOpened ?? false,
        locked.version,
        cipherTitle,
        cipherBody,
        vault,
      ],
    );
    if (row.rowCount !== 1) {
      const currentRow = await getNoteRow(input.noteId, client);
      throw errors.conflict('这篇笔记已在其他设备更新', {
        code: 'VERSION_CONFLICT',
        current: currentRow ? await serializeNote(currentRow, role, client) : null,
        baseVersion: input.baseVersion,
      });
    }

    await setTags(client, input.noteId, locked.workspace_id, input.tagIds, input.tagNames);
    if (!vault) await rebuildLinks(client, input.noteId, locked.workspace_id, content);
    if (contentEdited) {
      await snapshotVersion(
        client,
        input.noteId,
        version,
        title,
        content,
        input.userId,
        reason,
        forceSnapshot,
        locked.workspace_id,
        dataKey,
      );
    }

    const fresh = await getNoteRow(input.noteId, client);
    if (!fresh) throw errors.notFound('笔记不存在');
    return {
      note: await serializeNote(fresh, role, client),
      oldTitle,
      title,
      workspaceId: locked.workspace_id,
    };
  });

  let linkUpdates = 0;
  if (input.propagateLinks !== false && !vault && result.oldTitle && result.title !== result.oldTitle) {
    linkUpdates = await propagateTitleRename(result.workspaceId, input.userId, result.oldTitle, result.title, input.noteId);
  }
  return { note: result.note, linkUpdates };
}

/** Rename wiki links that point at a renamed note. Runs after the note update. */
export async function propagateTitleRename(
  workspaceId: string,
  userId: string,
  oldTitle: string,
  newTitle: string,
  renamedNoteId: string,
): Promise<number> {
  if (!oldTitle.trim() || !newTitle.trim() || oldTitle === newTitle) return 0;
  const rows = await many<{ id: string; title: string; content_md: string; version: number }>(
    `SELECT id, title, content_md, version FROM notes
     WHERE workspace_id = $1 AND deleted_at IS NULL AND id <> $2
       AND content_md ILIKE '%[[' || $3 || ']]%' ESCAPE '\\'
     LIMIT 2000`,
    [workspaceId, renamedNoteId, oldTitle],
  );
  let count = 0;
  for (const row of rows) {
    const pattern = new RegExp(
      `\\[\\[${oldTitle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(\\|[^\\]]*)?\\]\\]`,
      'g',
    );
    const content = row.content_md.replace(pattern, (_match, alias: string | undefined) => `[[${newTitle}${alias ?? ''}]]`);
    if (content === row.content_md) continue;
    let changed = false;
    await transaction(async (client) => {
      const version = row.version + 1;
      const updated = await client.query(
        `UPDATE notes SET content_md = $2, excerpt = $3, version = $4, updated_by = $5, updated_at = now()
         WHERE id = $1 AND version = $6 RETURNING id`,
        [row.id, content, makeExcerpt(content), version, userId, row.version],
      );
      if (!updated.rowCount) return;
      changed = true;
      await rebuildLinks(client, row.id, workspaceId, content);
      await snapshotVersion(client, row.id, version, row.title, content, userId, 'auto', false, workspaceId, null);
    });
    if (changed) count++;
  }
  return count;
}

export async function trashNote(noteId: string, userId: string): Promise<void> {
  const row = await getNoteRow(noteId);
  if (!row) throw errors.notFound('笔记不存在');
  await requireWorkspace(userId, row.workspace_id, 'write');
  await one('UPDATE notes SET trashed_at = now(), updated_at = now() WHERE id = $1 RETURNING id', [noteId]);
}

export async function restoreNote(noteId: string, userId: string): Promise<Note> {
  const row = await getNoteRow(noteId);
  if (!row) throw errors.notFound('笔记不存在');
  const role = await requireWorkspace(userId, row.workspace_id, 'write');
  let folderId = row.folder_id;
  if (folderId) {
    const folder = await one<{ trashed_at: Date | null }>('SELECT trashed_at FROM folders WHERE id = $1', [folderId]);
    if (!folder || folder.trashed_at) folderId = null;
  }
  const restored = await one<NoteRow>(
    `UPDATE notes SET trashed_at = NULL, folder_id = $2, updated_at = now() WHERE id = $1 RETURNING *`,
    [noteId, folderId],
  );
  const fresh = (await getNoteRow(noteId)) ?? restored!;
  return serializeNote(fresh, role);
}

export async function deleteNotePermanently(noteId: string, userId: string): Promise<string[]> {
  const row = await getNoteRow(noteId);
  if (!row) throw errors.notFound('笔记不存在');
  await requireWorkspace(userId, row.workspace_id, 'write');
  if (!row.trashed_at) throw errors.badRequest('请先将笔记移到回收站，再永久删除');
  const attachments = await many<{ storage_key: string }>(
    'SELECT storage_key FROM attachments WHERE note_id = $1',
    [noteId],
  );
  await cleanupNoteMedia(noteId);
  await one('DELETE FROM notes WHERE id = $1 RETURNING id', [noteId]);
  return attachments.map((attachment) => attachment.storage_key);
}

export async function emptyTrash(workspaceId: string, userId: string): Promise<string[]> {
  await requireWorkspace(userId, workspaceId, 'write');
  const attachments = await many<{ storage_key: string }>(
    `SELECT a.storage_key FROM attachments a JOIN notes n ON n.id = a.note_id
     WHERE n.workspace_id = $1 AND n.trashed_at IS NOT NULL`,
    [workspaceId],
  );
  const trashedNoteIds = await many<{ id: string }>(
    'SELECT id FROM notes WHERE workspace_id = $1 AND trashed_at IS NOT NULL',
    [workspaceId],
  );
  await cleanupNotesMedia(trashedNoteIds.map((row) => row.id));
  await one('DELETE FROM notes WHERE workspace_id = $1 AND trashed_at IS NOT NULL RETURNING id', [workspaceId]);
  await one(
    `UPDATE folders SET parent_id = NULL
     WHERE workspace_id = $1 AND trashed_at IS NULL AND parent_id IN (SELECT id FROM folders WHERE workspace_id = $1 AND trashed_at IS NOT NULL)`,
    [workspaceId],
  );
  await one('DELETE FROM folders WHERE workspace_id = $1 AND trashed_at IS NOT NULL RETURNING id', [workspaceId]);
  return attachments.map((attachment) => attachment.storage_key);
}

export async function listVersions(noteId: string, userId: string) {
  const { role, row } = await getNoteForUser(noteId, userId);
  void role;
  const rows = await many<{
    id: string;
    version: number;
    title: string;
    content_md: string;
    reason: string;
    created_at: Date;
    author_name: string | null;
  }>(
    `SELECT v.id, v.version, v.title, v.content_md, v.reason, v.created_at, u.display_name AS author_name
     FROM note_versions v LEFT JOIN users u ON u.id = v.created_by
     WHERE v.note_id = $1 ORDER BY v.version DESC`,
    [noteId],
  );
  const vault = isVaultRow(row);
  const dataKey = vault ? requireVaultDataKey(row.workspace_id) : null;
  return {
    currentVersion: row.version,
    versions: rows.map((version) => {
      const plain = decryptVersion(dataKey, row.workspace_id, noteId, version.title, version.content_md);
      return {
        id: Number(version.id),
        noteId,
        version: version.version,
        title: plain.title,
        createdAt: version.created_at.toISOString(),
        reason: version.reason as 'auto' | 'manual' | 'restore' | 'import' | 'conflict',
        authorName: version.author_name ?? undefined,
        preview: makeExcerpt(plain.content, 120),
      };
    }),
  };
}

export async function getVersion(noteId: string, versionId: number, userId: string) {
  const { row: noteRow } = await getNoteForUser(noteId, userId);
  const row = await many<{
    id: string;
    version: number;
    title: string;
    content_md: string;
    reason: string;
    created_at: Date;
    author_name: string | null;
  }>(
    `SELECT v.id, v.version, v.title, v.content_md, v.reason, v.created_at, u.display_name AS author_name
     FROM note_versions v LEFT JOIN users u ON u.id = v.created_by
     WHERE v.note_id = $1 AND v.id = $2`,
    [noteId, versionId],
  );
  if (!row[0]) throw errors.notFound('版本不存在');
  const vault = isVaultRow(noteRow);
  const dataKey = vault ? requireVaultDataKey(noteRow.workspace_id) : null;
  const plain = decryptVersion(dataKey, noteRow.workspace_id, noteId, row[0].title, row[0].content_md);
  return {
    id: Number(row[0].id),
    noteId,
    version: row[0].version,
    title: plain.title,
    contentMd: plain.content,
    createdAt: row[0].created_at.toISOString(),
    reason: row[0].reason,
    authorName: row[0].author_name ?? undefined,
  };
}

export async function restoreVersion(noteId: string, versionId: number, userId: string): Promise<Note> {
  const version = await getVersion(noteId, versionId, userId);
  const result = await updateNote({
    noteId,
    userId,
    title: version.title,
    contentMd: version.contentMd,
    reason: 'restore',
  });
  return result.note;
}

export async function getBacklinks(noteId: string, userId: string) {
  const { row } = await getNoteForUser(noteId, userId);
  if (isVaultRow(row)) return [];
  const rows = await many<{ id: string; title: string; excerpt: string; updated_at: Date }>(
    `SELECT DISTINCT n.id, n.title, n.excerpt, n.updated_at
     FROM note_links l JOIN notes n ON n.id = l.source_note_id
     WHERE (l.target_note_id = $1 OR (l.target_note_id IS NULL AND lower(l.target_title) = lower($2)))
       AND n.workspace_id = $3
       AND n.deleted_at IS NULL AND n.trashed_at IS NULL
     ORDER BY n.updated_at DESC LIMIT 200`,
    [noteId, row.title, row.workspace_id],
  );
  return rows.map((entry) => ({
    id: entry.id,
    title: entry.title || '未命名笔记',
    excerpt: entry.excerpt,
    updatedAt: entry.updated_at.toISOString(),
  }));
}

export async function duplicateNote(noteId: string, userId: string): Promise<Note> {
  const { row } = await getNoteForUser(noteId, userId);
  const vault = isVaultRow(row);
  const dataKey = vault ? requireVaultDataKey(row.workspace_id) : null;
  const tags = await many<{ tag_id: string }>('SELECT tag_id FROM note_tags WHERE note_id = $1', [noteId]);
  const originalAttachments = await many<{
    id: string;
    filename: string;
    mime: string;
    width: number | null;
    height: number | null;
    storage_key: string;
  }>(
    'SELECT id, filename, mime, width, height, storage_key FROM attachments WHERE note_id = $1 AND deleted_at IS NULL ORDER BY created_at',
    [noteId],
  );
  const summary = mapSummary(row);
  let contentMd = vault
    ? decryptVaultText(dataKey!, row.cipher_body, vaultNoteBodyAad(row.workspace_id, row.id))
    : row.content_md;
  const copied: Array<{ id: string; filename: string; mime: string; size: number; sha256: string; width: number | null; height: number | null; storageKey: string }> = [];
  for (const attachment of originalAttachments) {
    const data = await readAttachment(attachment.storage_key, dataKey ?? undefined);
    const id = crypto.randomUUID();
    const localKey = attachmentStorageKey(row.workspace_id, id);
    const storageKey = await saveAttachment(localKey, data, undefined, dataKey ?? undefined);
    const filename = vault
      ? encryptVaultText(dataKey!, decryptVaultText(dataKey!, attachment.filename, vaultFilenameAad(row.workspace_id, attachment.id)), vaultFilenameAad(row.workspace_id, id))
      : attachment.filename;
    copied.push({ id, filename, mime: attachment.mime, size: data.length, sha256: crypto.createHash('sha256').update(data).digest('hex'), width: attachment.width, height: attachment.height, storageKey });
    contentMd = contentMd.replaceAll(`/api/attachments/${attachment.id}/content`, `/api/attachments/${id}/content`);
  }
  const created = await createNote({
    workspaceId: row.workspace_id,
    userId,
    title: `${summary.title} 副本`,
    contentMd,
    folderId: row.folder_id,
    tagIds: tags.map((tag) => tag.tag_id),
  });
  try {
    for (const item of copied) {
      await one(
        `INSERT INTO attachments (id, workspace_id, note_id, filename, mime, size_bytes, sha256, storage_key, width, height, created_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
        [
          item.id, row.workspace_id, created.id, item.filename, item.mime, item.size,
          item.sha256, item.storageKey, item.width, item.height, userId,
        ],
      );
    }
  } catch (error) {
    await Promise.all(copied.map((item) => deleteAttachment(item.storageKey).catch(() => {})));
    throw error;
  }
  return (await getNoteForUser(created.id, userId)).note;
}

/**
 * Empty trash entries after the documented retention window. This is a
 * destructive cleanup, so it is explicit, logged by the caller and removes
 * attachments only after their notes are gone.
 */
export async function purgeExpiredTrash(): Promise<{ notes: number; folders: number; attachments: number }> {
  const cutoff = new Date(Date.now() - Math.max(1, config.trashRetentionDays) * 24 * 60 * 60 * 1000);
  const noteRows = await many<{ id: string }>(
    'SELECT id FROM notes WHERE trashed_at IS NOT NULL AND trashed_at < $1',
    [cutoff],
  );
  const noteIds = noteRows.map((row) => row.id);
  const attachmentRows = noteIds.length
    ? await many<{ storage_key: string }>(
        `SELECT storage_key FROM attachments WHERE note_id = ANY($1::uuid[])`,
        [noteIds],
      )
    : [];
  if (noteIds.length) {
    await cleanupNotesMedia(noteIds);
    await one('DELETE FROM notes WHERE id = ANY($1::uuid[]) RETURNING id', [noteIds]);
  }
  const folderRows = await many<{ id: string }>(
    'SELECT id FROM folders WHERE trashed_at IS NOT NULL AND trashed_at < $1 AND parent_id IS NULL',
    [cutoff],
  );
  if (folderRows.length) {
    await one('DELETE FROM folders WHERE id = ANY($1::uuid[]) RETURNING id', [folderRows.map((row) => row.id)]);
  }
  await Promise.all(attachmentRows.map((row) => deleteAttachment(row.storage_key).catch(() => {})));
  return { notes: noteIds.length, folders: folderRows.length, attachments: attachmentRows.length };
}

export async function updateLastOpened(noteId: string, userId: string): Promise<void> {
  const row = await getNoteRow(noteId);
  if (!row) return;
  await requireWorkspace(userId, row.workspace_id, 'read');
  await one('UPDATE notes SET last_opened_at = now() WHERE id = $1 RETURNING id', [noteId]);
}
