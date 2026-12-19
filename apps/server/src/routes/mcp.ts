import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { config } from '../config.js';
import { many } from '../db.js';
import { AppError, errors } from '../lib/errors.js';
import { clientIp, requireAuth } from '../auth.js';
import type { AuthContext } from '../lib/users.js';
import { userWorkspaces } from '../lib/users.js';
import { requireWorkspace } from '../services/workspaces.js';
import { audit } from '../lib/audit.js';
import { originFromRequest } from '../lib/origin.js';
import { createNote, getNoteForUser, listingNotes, restoreNote, trashNote, updateNote } from '../services/notes.js';
import { createShareLink } from '../services/share-links.js';
import { createAttachment } from '../services/attachments.js';

/**
 * Minimal, stateless Model Context Protocol server over HTTP.
 *
 * Any MCP client that can POST JSON-RPC 2.0 (Claude Code, Codex, Cursor,
 * opencode, ...) can use it with a normal 360note API token:
 *
 *   Authorization: Bearer nh_...
 *
 * The endpoint deliberately exposes only note-centric tools. Token scopes are
 * enforced per tool here because every MCP call arrives as HTTP POST and the
 * generic method-based scope check in auth.ts cannot tell a read from a write.
 */

type JsonRpcId = string | number | null;
interface JsonRpcRequest {
  jsonrpc: '2.0';
  id?: JsonRpcId;
  method: string;
  params?: Record<string, unknown>;
}

interface ToolContext {
  request: FastifyRequest;
  auth: AuthContext;
}

interface ToolDefinition {
  name: string;
  title: string;
  description: string;
  schema: z.ZodType;
  readOnly: boolean;
  handler: (ctx: ToolContext, args: Record<string, unknown>) => Promise<unknown>;
}

function jsonSchema(schema: z.ZodType): Record<string, unknown> {
  const generated = z.toJSONSchema(schema) as Record<string, unknown>;
  delete generated.$schema;
  return generated;
}

function defineTool(
  name: string,
  title: string,
  description: string,
  schema: z.ZodType,
  readOnly: boolean,
  handler: (ctx: ToolContext, args: Record<string, unknown>) => Promise<unknown>,
): ToolDefinition {
  return { name, title, description, schema, readOnly, handler };
}

function mapWorkspace(row: Awaited<ReturnType<typeof userWorkspaces>>[number]) {
  return {
    id: row.id,
    name: row.name,
    kind: row.kind,
    role: row.role,
    icon: row.icon,
    color: row.color,
    memberCount: Number(row.member_count),
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
  };
}

const workspaceId = z.string().uuid().describe('Workspace (workspaceId) that owns the note.');
const noteId = z.string().uuid().describe('Note id (UUID).');
const optionalLimit = z.number().int().min(1).max(100).optional().describe('Page size, 1-100. Defaults to 20.');
const optionalOffset = z.number().int().min(0).optional().describe('Pagination offset. Defaults to 0.');

const tools: ToolDefinition[] = [
  defineTool(
    'whoami',
    'Who am I',
    'Return the authenticated 360note user, workspace memberships, token scopes and server version. Call this first so later ids come from a real workspace.',
    z.object({}),
    true,
    async ({ auth }) => {
      const workspaces = await userWorkspaces(auth.user.id);
      return {
        user: {
          id: auth.user.id,
          email: auth.user.email,
          displayName: auth.user.display_name,
          role: auth.user.role,
        },
        workspaces: workspaces.map(mapWorkspace),
        tokenScopes: auth.tokenScopes ?? [],
        server: { name: '360note', version: config.version },
      };
    },
  ),

  defineTool(
    'list_workspaces',
    'List workspaces',
    'List every workspace the token owner can access, including personal, team and encrypted (vault) workspaces. Prefer whoami if you also need the user profile.',
    z.object({}),
    true,
    async ({ auth }) => {
      const workspaces = await userWorkspaces(auth.user.id);
      return { workspaces: workspaces.map(mapWorkspace) };
    },
  ),

  defineTool(
    'list_folders',
    'List folders',
    'List the folder tree of one workspace. folderId values can be passed to list_notes or create_note.',
    z.object({ workspaceId }),
    true,
    async ({ auth }, args) => {
      const workspace = workspaceId.parse(args.workspaceId);
      // requireWorkspace is enforced by the folder query below via listingNotes;
      // use the same membership check explicitly so tokens cannot enumerate.
      await requireWorkspace(auth.user.id, workspace, 'read');
      const rows = await many<{
        id: string;
        parent_id: string | null;
        name: string;
        color: string | null;
        icon: string | null;
        position: number;
        note_count: string;
      }>(
        `SELECT f.*, (
           SELECT count(*)::text FROM notes n
           WHERE n.folder_id = f.id AND n.trashed_at IS NULL AND n.deleted_at IS NULL
         ) AS note_count
         FROM folders f
         WHERE f.workspace_id = $1 AND f.trashed_at IS NULL
         ORDER BY f.position ASC, lower(f.name) ASC`,
        [workspace],
      );
      return {
        folders: rows.map((row) => ({
          id: row.id,
          parentId: row.parent_id,
          name: row.name,
          color: row.color,
          icon: row.icon,
          position: row.position,
          noteCount: Number(row.note_count),
        })),
      };
    },
  ),

  defineTool(
    'list_notes',
    'List notes',
    'List note summaries in a workspace. Use q to filter by text. Returns titles, excerpts, versions and pagination totals; call get_note for the Markdown body.',
    z.object({
      workspaceId,
      folderId: z.string().uuid().optional().describe('Only notes directly inside this folder.'),
      q: z.string().max(300).optional().describe('Optional text filter over title, body, tags and attachments.'),
      filter: z.enum(['all', 'favorites', 'recent', 'trash']).optional().describe('Special filter. Defaults to all.'),
      sort: z.enum(['updated', 'created', 'title', 'opened']).optional().describe('Sort order. Defaults to updated (pinned first).'),
      limit: optionalLimit,
      offset: optionalOffset,
    }),
    true,
    async ({ auth }, args) => {
      const parsed = z
        .object({
          workspaceId,
          folderId: z.string().uuid().optional(),
          q: z.string().max(300).optional(),
          filter: z.enum(['all', 'favorites', 'recent', 'trash']).optional(),
          sort: z.enum(['updated', 'created', 'title', 'opened']).optional(),
          limit: optionalLimit,
          offset: optionalOffset,
        })
        .parse(args);
      const result = await listingNotes({
        workspaceId: parsed.workspaceId,
        userId: auth.user.id,
        folderId: parsed.folderId,
        q: parsed.q,
        filter: parsed.folderId ? 'folder' : parsed.filter,
        sort: parsed.sort,
        limit: parsed.limit ?? 20,
        offset: parsed.offset ?? 0,
      });
      return { ...result, limit: parsed.limit ?? 20, offset: parsed.offset ?? 0 };
    },
  ),

  defineTool(
    'search_notes',
    'Search notes',
    'Full-text search over note titles, bodies, tags, attachment filenames and OCR text. Returns note summaries and the version needed for update_note.',
    z.object({
      workspaceId,
      query: z.string().trim().min(1).max(300).describe('Search keywords.'),
      limit: z.number().int().min(1).max(50).optional().describe('Max results, 1-50. Defaults to 20.'),
      offset: optionalOffset,
    }),
    true,
    async ({ auth }, args) => {
      const parsed = z
        .object({ workspaceId, query: z.string().trim().min(1).max(300), limit: z.number().int().min(1).max(50).optional(), offset: optionalOffset })
        .parse(args);
      const result = await listingNotes({
        workspaceId: parsed.workspaceId,
        userId: auth.user.id,
        q: parsed.query,
        limit: parsed.limit ?? 20,
        offset: parsed.offset ?? 0,
      });
      return { total: result.total, allTotal: result.allTotal, notes: result.notes };
    },
  ),

  defineTool(
    'get_note',
    'Read note',
    'Read one note: title, Markdown body (contentMd), current version, tags, folder path, attachments and timestamps. Use note.version as baseVersion when calling update_note.',
    z.object({ noteId }),
    true,
    async ({ auth }, args) => {
      const id = noteId.parse(args.noteId);
      const { note } = await getNoteForUser(id, auth.user.id);
      return { note };
    },
  ),

  defineTool(
    'create_note',
    'Create note',
    'Create a note in a workspace. The body must be Markdown (contentMd). Title is optional and is derived from the first heading when omitted.',
    z.object({
      workspaceId,
      title: z.string().max(500).optional().describe('Note title.'),
      contentMd: z.string().max(2_000_000).optional().describe('Markdown body.'),
      folderId: z.string().uuid().nullable().optional().describe('Optional folder id.'),
      tagNames: z.array(z.string().max(80)).max(50).optional().describe('Tag names to attach, existing or new.'),
    }),
    false,
    async ({ auth, request }, args) => {
      const parsed = z
        .object({
          workspaceId,
          title: z.string().max(500).optional(),
          contentMd: z.string().max(2_000_000).optional(),
          folderId: z.string().uuid().nullable().optional(),
          tagNames: z.array(z.string().max(80)).max(50).optional(),
        })
        .parse(args);
      const note = await createNote({
        workspaceId: parsed.workspaceId,
        userId: auth.user.id,
        title: parsed.title,
        contentMd: parsed.contentMd,
        folderId: parsed.folderId,
        tagNames: parsed.tagNames,
      });
      await audit({
        workspaceId: parsed.workspaceId,
        actorId: auth.user.id,
        action: 'note.create',
        targetType: 'note',
        targetId: note.id,
        meta: { source: 'mcp' },
        ip: clientIp(request),
      });
      return { note };
    },
  ),

  defineTool(
    'update_note',
    'Update note',
    'Replace the Markdown body (and optionally the title) of an existing note. baseVersion must be the version returned by the most recent get_note/list_notes read; a stale version is rejected so concurrent edits are never silently overwritten.',
    z.object({
      noteId,
      baseVersion: z.number().int().min(1).describe('Version from the last read. Required.'),
      contentMd: z.string().max(2_000_000).optional().describe('Full replacement Markdown body.'),
      title: z.string().max(500).optional().describe('New title.'),
      folderId: z.string().uuid().nullable().optional().describe('Move to this folder (null = workspace root).'),
      tagNames: z.array(z.string().max(80)).max(50).optional().describe('Replace tags with these names.'),
      reason: z.enum(['auto', 'manual', 'conflict']).optional().describe('History reason. Defaults to auto.'),
    }),
    false,
    async ({ auth, request }, args) => {
      const parsed = z
        .object({
          noteId,
          baseVersion: z.number().int().min(1),
          contentMd: z.string().max(2_000_000).optional(),
          title: z.string().max(500).optional(),
          folderId: z.string().uuid().nullable().optional(),
          tagNames: z.array(z.string().max(80)).max(50).optional(),
          reason: z.enum(['auto', 'manual', 'conflict']).optional(),
        })
        .parse(args);
      const { note: before } = await getNoteForUser(parsed.noteId, auth.user.id);
      const result = await updateNote({
        noteId: parsed.noteId,
        userId: auth.user.id,
        baseVersion: parsed.baseVersion,
        contentMd: parsed.contentMd,
        title: parsed.title,
        folderId: parsed.folderId,
        tagNames: parsed.tagNames,
        reason: parsed.reason === 'conflict' ? 'conflict' : parsed.reason === 'manual' ? 'manual' : 'auto',
      });
      await audit({
        workspaceId: before.workspaceId,
        actorId: auth.user.id,
        action: 'note.update',
        targetType: 'note',
        targetId: parsed.noteId,
        meta: { source: 'mcp', version: result.note.version },
        ip: clientIp(request),
      });
      return { note: result.note, linkUpdates: result.linkUpdates };
    },
  ),

  defineTool(
    'trash_note',
    'Move note to trash',
    'Move a note to the workspace recycle bin (soft delete, recoverable with restore_note).',
    z.object({ noteId }),
    false,
    async ({ auth, request }, args) => {
      const id = noteId.parse(args.noteId);
      const { note } = await getNoteForUser(id, auth.user.id);
      await trashNote(id, auth.user.id);
      await audit({
        workspaceId: note.workspaceId,
        actorId: auth.user.id,
        action: 'note.trash',
        targetType: 'note',
        targetId: id,
        meta: { source: 'mcp' },
        ip: clientIp(request),
      });
      return { ok: true, noteId: id };
    },
  ),

  defineTool(
    'restore_note',
    'Restore note',
    'Restore a note from the recycle bin.',
    z.object({ noteId }),
    false,
    async ({ auth, request }, args) => {
      const id = noteId.parse(args.noteId);
      const note = await restoreNote(id, auth.user.id);
      await audit({
        workspaceId: note.workspaceId,
        actorId: auth.user.id,
        action: 'note.restore',
        targetType: 'note',
        targetId: id,
        meta: { source: 'mcp' },
        ip: clientIp(request),
      });
      return { note };
    },
  ),

  defineTool(
    'list_tags',
    'List tags',
    'List tags in a workspace with their note counts.',
    z.object({ workspaceId }),
    true,
    async ({ auth }, args) => {
      const workspace = workspaceId.parse(args.workspaceId);
      await requireWorkspace(auth.user.id, workspace, 'read');
      const rows = await many<{ id: string; name: string; color: string | null; note_count: string }>(
        `SELECT t.id, t.name, t.color, (
           SELECT count(*)::text FROM note_tags nt JOIN notes n ON n.id = nt.note_id
           WHERE nt.tag_id = t.id AND n.trashed_at IS NULL AND n.deleted_at IS NULL
         ) AS note_count
         FROM tags t WHERE t.workspace_id = $1 ORDER BY lower(t.name) ASC`,
        [workspace],
      );
      return { tags: rows.map((row) => ({ id: row.id, name: row.name, color: row.color, noteCount: Number(row.note_count) })) };
    },
  ),

  defineTool(
    'create_share_link',
    'Create share link',
    'Create a public share URL for a note. permission=view is read-only, comment allows guest comments, edit also allows Markdown edits. Use snapshot=true (default false for API compatibility) to pin the current version; editable shares must stay live. Returns the absolute URL and permission. Password requires at least 8 characters.',
    z.object({
      noteId,
      permission: z.enum(['view', 'comment', 'edit']).optional().describe('Defaults to view.'),
      password: z.string().min(8).max(100).optional().describe('Optional share password.'),
      expiresAt: z.string().datetime().optional().describe('Optional ISO-8601 expiry time.'),
      snapshot: z.boolean().optional().describe('Pin the current note version instead of showing later edits.'),
    }),
    false,
    async ({ auth, request }, args) => {
      const parsed = z
        .object({
          noteId,
          permission: z.enum(['view', 'comment', 'edit']).optional(),
          password: z.string().min(8).max(100).optional(),
          expiresAt: z.string().datetime().optional(),
          snapshot: z.boolean().optional(),
        })
        .parse(args);
      const share = await createShareLink({
        noteId: parsed.noteId,
        userId: auth.user.id,
        permission: parsed.permission ?? 'view',
        password: parsed.password,
        expiresAt: parsed.expiresAt ?? null,
        snapshot: parsed.snapshot === true,
        ip: clientIp(request),
      });
      return {
        url: `${originFromRequest(request)}/s/${share.token}`,
        token: share.token,
        permission: share.permission,
        hasPassword: share.hasPassword,
        expiresAt: share.expiresAt,
        createdAt: share.createdAt,
        snapshot: share.snapshot,
        snapshotVersion: share.snapshotVersion,
      };
    },
  ),

  defineTool(
    'upload_attachment',
    'Upload attachment',
    'Upload a small file or image to a note and return the attachment with a public path for Markdown. Pass base64 (no data: prefix). Max 6 MB. Use the CLI `360note upload` for larger files.',
    z.object({
      noteId,
      filename: z.string().min(1).max(255).describe('Original filename including extension.'),
      mime: z.string().max(200).optional().describe('MIME type, if known.'),
      contentBase64: z.string().min(1).describe('File bytes, base64 encoded.'),
    }),
    false,
    async ({ auth, request }, args) => {
      const parsed = z
        .object({ noteId, filename: z.string().min(1).max(255), mime: z.string().max(200).optional(), contentBase64: z.string().min(1) })
        .parse(args);
      const buffer = Buffer.from(parsed.contentBase64, 'base64');
      const limit = Math.min(config.maxUploadBytes, 6 * 1024 * 1024);
      if (buffer.length > limit) {
        throw errors.payloadTooLarge(`MCP 单次上传不能超过 ${Math.round(limit / 1024 / 1024)} MB，请改用 CLI 上传`);
      }
      const attachment = await createAttachment({
        noteId: parsed.noteId,
        userId: auth.user.id,
        filename: parsed.filename,
        mimeHint: parsed.mime ?? null,
        buffer,
        logger: request.log,
      });
      await audit({
        actorId: auth.user.id,
        action: 'attachment.create',
        targetType: 'attachment',
        targetId: attachment.id,
        meta: { source: 'mcp', noteId: parsed.noteId },
        ip: clientIp(request),
      });
      return { attachment };
    },
  ),
];

const toolByName = new Map(tools.map((tool) => [tool.name, tool]));

function toolList() {
  return tools.map((tool) => ({
    name: tool.name,
    title: tool.title,
    description: tool.description,
    inputSchema: jsonSchema(tool.schema),
    annotations: { readOnlyHint: tool.readOnly, openWorldHint: false },
  }));
}

function textResult(value: unknown, isError = false) {
  return {
    content: [{ type: 'text' as const, text: typeof value === 'string' ? value : JSON.stringify(value, null, 2) }],
    ...(isError ? { isError: true } : { structuredContent: value as Record<string, unknown> }),
  };
}

function requiredScope(tool: ToolDefinition): 'notes:read' | 'notes:write' {
  return tool.readOnly ? 'notes:read' : 'notes:write';
}

function rpcError(id: JsonRpcId, code: number, message: string, data?: unknown) {
  return { jsonrpc: '2.0' as const, id, error: { code, message, ...(data === undefined ? {} : { data }) } };
}

async function handleRpc(app: FastifyInstance, request: FastifyRequest, auth: AuthContext, rpc: JsonRpcRequest) {
  if (!rpc || typeof rpc !== 'object') return rpcError(null, -32600, 'Invalid Request');
  const id = rpc.id ?? null;
  if (rpc.jsonrpc !== '2.0' || typeof rpc.method !== 'string') {
    return rpcError(id, -32600, 'Invalid Request');
  }
  if (rpc.method === 'initialize') {
    const requested = typeof rpc.params?.protocolVersion === 'string' ? rpc.params.protocolVersion : '2025-06-18';
    return {
      jsonrpc: '2.0' as const,
      id,
      result: {
        protocolVersion: requested,
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: '360note', title: '360note', version: config.version },
        instructions:
          '360note note server. Call whoami or list_workspaces first. Read a note with get_note, then pass its version as baseVersion to update_note; a stale version is rejected so edits never overwrite each other. Bodies are Markdown. API tokens must stay private and must never be written into notes.',
      },
    };
  }
  if (rpc.method === 'ping') return { jsonrpc: '2.0' as const, id, result: {} };
  if (rpc.method === 'tools/list') {
    return { jsonrpc: '2.0' as const, id, result: { tools: toolList() } };
  }
  if (rpc.method === 'tools/call') {
    const name = typeof rpc.params?.name === 'string' ? rpc.params.name : '';
    const tool = toolByName.get(name);
    if (!tool) return rpcError(id, -32602, `Unknown tool: ${name}`);
    const scope = requiredScope(tool);
    const scopes = auth.tokenScopes ?? [];
    const allowed = scopes.includes('*') || scopes.includes(scope) || (scope === 'notes:read' && scopes.includes('notes:write'));
    if (!allowed) {
      return {
        jsonrpc: '2.0' as const,
        id,
        result: textResult(`此 API 令牌缺少 ${scope} 权限。请在「设置 → API」中创建包含该权限的令牌。`, true),
      };
    }
    const rawArgs = rpc.params?.arguments;
    try {
      const args = (rawArgs && typeof rawArgs === 'object' ? rawArgs : {}) as Record<string, unknown>;
      const parsed = tool.schema.parse(args) as Record<string, unknown>;
      const value = await tool.handler({ request, auth }, parsed);
      return { jsonrpc: '2.0' as const, id, result: textResult(value) };
    } catch (error) {
      if (error instanceof AppError) {
        const details = error.details ? ` ${JSON.stringify(error.details)}` : '';
        return { jsonrpc: '2.0' as const, id, result: textResult(`${error.message}${details}`, true) };
      }
      if (error instanceof z.ZodError) {
        return {
          jsonrpc: '2.0' as const,
          id,
          result: textResult(`参数无效：${error.issues.map((issue) => `${issue.path.join('.') || 'arguments'} ${issue.message}`).join('; ')}`, true),
        };
      }
      app.log.error({ error }, 'mcp tool failed');
      return { jsonrpc: '2.0' as const, id, result: textResult('工具执行失败，请稍后重试。', true) };
    }
  }
  return rpcError(id, -32601, `Method not found: ${rpc.method}`);
}

export default async function mcpRoutes(app: FastifyInstance) {
  app.post('/api/mcp', async (request, reply) => {
    const auth = requireAuth(request);
    if (!auth.tokenId) throw errors.unauthorized('MCP 需要 API 令牌，请使用 Authorization: Bearer nh_...');
    const payload = request.body as JsonRpcRequest | JsonRpcRequest[] | undefined;
    if (!payload) return reply.status(400).send(rpcError(null, -32700, 'Parse error'));
    if (Array.isArray(payload)) {
      const responses = [];
      for (const rpc of payload) {
        if (!rpc.id) {
          // Notifications (e.g. notifications/initialized) never get a response.
          continue;
        }
        responses.push(await handleRpc(app, request, auth, rpc));
      }
      if (!responses.length) return reply.status(202).send();
      return reply.send(responses);
    }
    if (!payload.id) {
      // JSON-RPC notification: handle known client notifications quietly.
      if (typeof payload.method === 'string' && payload.method.startsWith('notifications/')) {
        return reply.status(202).send();
      }
      return reply.status(202).send();
    }
    return reply.send(await handleRpc(app, request, auth, payload));
  });

  app.get('/api/mcp', async (_request, reply) => {
    reply.header('Allow', 'POST');
    return reply.status(405).send({ error: { code: 'METHOD_NOT_ALLOWED', message: 'MCP 使用 HTTP POST（JSON-RPC 2.0）' } });
  });
}

export { tools as mcpTools };
