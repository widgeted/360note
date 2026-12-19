#!/usr/bin/env node
import fs from 'node:fs';
import { boolFlag, flag, numberFlag, parseArgs, requireFlag, type ParsedArgs } from './args.js';
import { request, mcpTool, uploadFile } from './api.js';
import { clearConfig, readConfig, requireConfig, resolveOrigin, writeConfig, type CliConfig } from './config.js';
import { runMcpProxy } from './mcp-proxy.js';
import { extractNoteId, readInputFile } from './util.js';

interface Workspace {
  id: string;
  name: string;
  kind: string;
  role: string;
  memberCount: number;
}

interface NoteSummary {
  id: string;
  title: string;
  version: number;
  updatedAt: string;
  excerpt: string;
}

interface Note extends NoteSummary {
  contentMd: string;
  workspaceId: string;
}

interface Me {
  user: { id: string; email: string; displayName: string; role: string };
  workspaces: Workspace[];
  server?: { version?: string };
  instance?: { version?: string };
}

function jsonOutput(args: ParsedArgs): boolean {
  return boolFlag(args, 'json') || process.env.NOTE360_JSON === '1';
}

function printJson(value: unknown): void {
  process.stdout.write(`${JSON.stringify(value, null, 2)}\n`);
}

function fail(message: string): never {
  throw new Error(message);
}

function packageVersion(): string {
  try {
    const raw = fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8');
    return (JSON.parse(raw) as { version?: string }).version ?? '0.0.0';
  } catch {
    return '0.0.0';
  }
}

const HELP = `360note CLI ${packageVersion()}

用法 / Usage:
  360note login --token nh_... [--url https://360note.com]
  360note logout
  360note whoami [--json]
  360note workspace list [--json]
  360note folder list --workspace <id> [--json]
  360note note list --workspace <id> [--folder <id>] [--filter all|favorites|recent|trash] [--limit 20] [--json]
  360note note read <note-id-or-url> [--json]
  360note note create --workspace <id> --title "标题" [--file note.md] [--tags a,b] [--json]
  360note note update <note-id-or-url> --base-version <n> [--file note.md] [--title "标题"] [--tags a,b] [--json]
  360note note delete <note-id-or-url>
  360note note restore <note-id-or-url>
  360note search "关键词" --workspace <id> [--limit 20] [--json]
  360note upload <note-id> <file>
  360note share <note-id> [--permission view|comment|edit] [--password ...] [--expires ISO8601] [--snapshot]
  360note mcp
  360note version

环境变量: NOTE360_TOKEN、NOTE360_URL、NOTE360_CONFIG_DIR、NOTE360_JSON=1
令牌在 360笔记「设置 → API」创建，拥有 notes:read / notes:write 权限。`;

function noteTags(args: ParsedArgs): string[] | undefined {
  const raw = flag(args, 'tags');
  if (!raw) return undefined;
  const tags = raw
    .split(',')
    .map((tag) => tag.trim())
    .filter(Boolean);
  return tags.length ? tags : undefined;
}

function formatNoteLine(note: NoteSummary, withExcerpt = false): string {
  const suffix = withExcerpt && note.excerpt ? `\t${note.excerpt.replace(/\s+/g, ' ').slice(0, 80)}` : '';
  return `${note.title}\t${note.id}\tv${note.version}\t${note.updatedAt}${suffix}`;
}

async function cmdLogin(args: ParsedArgs): Promise<void> {
  const token = flag(args, 'token') ?? process.env.NOTE360_TOKEN;
  if (!token) fail('缺少 --token。请先在 设置 → API 创建令牌，再运行：360note login --token nh_...');
  const origin = resolveOrigin(flag(args, 'url'));
  const config: CliConfig = { origin, token };
  const me = await request<Me>(config, '/api/auth/me');
  writeConfig(config);
  if (jsonOutput(args)) printJson({ ok: true, origin, user: me.user });
  else console.log(`已登录 ${me.user.email}（${me.user.displayName}）@ ${origin}`);
}

async function cmdWhoami(args: ParsedArgs): Promise<void> {
  const config = requireConfig();
  const me = await request<Me>(config, '/api/auth/me');
  if (jsonOutput(args)) return printJson({ ...me, origin: config.origin });
  console.log(`${me.user.displayName} <${me.user.email}> · ${me.user.role} · ${config.origin}`);
  console.log(`版本 ${me.server?.version ?? me.instance?.version ?? '未知'}`);
  for (const workspace of me.workspaces) {
    console.log(`  ${workspace.name}\t${workspace.id}\t${workspace.kind}\t${workspace.role}\t${workspace.memberCount} 人`);
  }
}

async function cmdWorkspaceList(args: ParsedArgs): Promise<void> {
  const config = requireConfig();
  const response = await request<{ workspaces: Workspace[] }>(config, '/api/workspaces');
  if (jsonOutput(args)) return printJson(response);
  for (const workspace of response.workspaces) {
    console.log(`${workspace.name}\t${workspace.id}\t${workspace.kind}\t${workspace.role}\t${workspace.memberCount} 人`);
  }
}

interface Folder {
  id: string;
  name: string;
  parentId: string | null;
  position: number;
  noteCount: number;
  color: string | null;
}

async function cmdFolderList(args: ParsedArgs): Promise<void> {
  const config = requireConfig();
  const workspaceId = requireFlag(args, 'workspace', '知识库 ID');
  const response = await request<{ folders: Folder[] }>(config, `/api/folders?workspaceId=${encodeURIComponent(workspaceId)}`);
  if (jsonOutput(args)) return printJson(response);
  const byParent = new Map<string | null, Folder[]>();
  for (const folder of response.folders) {
    const siblings = byParent.get(folder.parentId) ?? [];
    siblings.push(folder);
    byParent.set(folder.parentId, siblings);
  }
  const walk = (parentId: string | null, depth: number) => {
    for (const folder of byParent.get(parentId) ?? []) {
      console.log(`${'  '.repeat(depth)}${folder.name}\t${folder.id}\t${folder.noteCount} 篇`);
      walk(folder.id, depth + 1);
    }
  };
  walk(null, 0);
}

async function cmdNoteList(args: ParsedArgs): Promise<void> {
  const config = requireConfig();
  const workspaceId = requireFlag(args, 'workspace', '知识库 ID');
  const folderId = flag(args, 'folder');
  const params = new URLSearchParams({ workspaceId });
  const filter = flag(args, 'filter') ?? (folderId ? 'folder' : 'all');
  params.set('filter', filter);
  if (folderId) params.set('folderId', folderId);
  if (flag(args, 'q')) params.set('q', flag(args, 'q')!);
  if (flag(args, 'sort')) params.set('sort', flag(args, 'sort')!);
  params.set('limit', String(numberFlag(args, 'limit') ?? 20));
  if (numberFlag(args, 'offset') !== undefined) params.set('offset', String(numberFlag(args, 'offset')));
  const response = await request<{ notes: NoteSummary[]; total: number; allTotal: number }>(config, `/api/notes?${params.toString()}`);
  if (jsonOutput(args)) return printJson(response);
  for (const note of response.notes) console.log(formatNoteLine(note));
  console.log(`# ${response.notes.length}/${response.total} 篇（共 ${response.allTotal}）`);
}

async function cmdNoteRead(args: ParsedArgs): Promise<void> {
  const config = requireConfig();
  const target = args.positionals[0] ?? fail('缺少笔记 ID 或链接');
  const noteId = extractNoteId(target);
  const response = await request<{ note: Note }>(config, `/api/notes/${encodeURIComponent(noteId)}`);
  if (jsonOutput(args)) return printJson(response);
  process.stdout.write(response.note.contentMd.endsWith('\n') ? response.note.contentMd : `${response.note.contentMd}\n`);
}

async function cmdNoteCreate(args: ParsedArgs): Promise<void> {
  const config = requireConfig();
  const workspaceId = requireFlag(args, 'workspace', '知识库 ID');
  const title = flag(args, 'title');
  const file = flag(args, 'file');
  const contentMd = file ? readInputFile(file) : undefined;
  if (!title && !contentMd) fail('至少提供 --title 或 --file');
  const response = await request<{ note: Note }>(config, '/api/notes', {
    method: 'POST',
    body: { workspaceId, title, contentMd, tagNames: noteTags(args) },
  });
  if (jsonOutput(args)) return printJson(response);
  console.log(`已创建 ${response.note.title}\t${response.note.id}\tv${response.note.version}`);
}

async function cmdNoteUpdate(args: ParsedArgs): Promise<void> {
  const config = requireConfig();
  const target = args.positionals[0] ?? fail('缺少笔记 ID 或链接');
  const noteId = extractNoteId(target);
  const baseVersion = numberFlag(args, 'base-version');
  if (baseVersion === undefined) {
    fail('缺少 --base-version。先用 `360note note read <id> --json` 读取 version，再带 `--base-version <version>` 更新。');
  }
  const file = flag(args, 'file');
  const title = flag(args, 'title');
  const contentMd = file ? readInputFile(file) : undefined;
  if (contentMd === undefined && title === undefined && noteTags(args) === undefined) {
    fail('至少提供 --file、--title 或 --tags 之一');
  }
  const response = await request<{ note: Note; linkUpdates: number }>(config, `/api/notes/${encodeURIComponent(noteId)}`, {
    method: 'PATCH',
    body: {
      baseVersion,
      contentMd,
      title,
      tagNames: noteTags(args),
      reason: boolFlag(args, 'auto') ? 'auto' : 'manual',
    },
  });
  if (jsonOutput(args)) return printJson(response);
  console.log(`已更新 ${response.note.title}\t${response.note.id}\tv${response.note.version}`);
}

async function cmdNoteDelete(args: ParsedArgs, restore: boolean): Promise<void> {
  const config = requireConfig();
  const target = args.positionals[0] ?? fail('缺少笔记 ID 或链接');
  const noteId = extractNoteId(target);
  const response = await request<{ note?: Note; ok?: boolean }>(config, `/api/notes/${encodeURIComponent(noteId)}${restore ? '/restore' : ''}`, {
    method: restore ? 'POST' : 'DELETE',
  });
  if (jsonOutput(args)) return printJson(response);
  console.log(restore ? `已恢复 ${noteId}` : `已移入回收站 ${noteId}`);
}

async function cmdSearch(args: ParsedArgs): Promise<void> {
  const config = requireConfig();
  const query = args.positionals[0] ?? fail('缺少搜索关键词');
  const workspaceId = requireFlag(args, 'workspace', '知识库 ID');
  const params = new URLSearchParams({ workspaceId, q: query, limit: String(numberFlag(args, 'limit') ?? 20) });
  const response = await request<{ notes: NoteSummary[]; total: number }>(config, `/api/search?${params.toString()}`);
  if (jsonOutput(args)) return printJson(response);
  for (const note of response.notes) console.log(formatNoteLine(note, true));
  console.log(`# ${response.notes.length}/${response.total} 条结果`);
}

function guessMime(file: string): string {
  const lower = file.toLowerCase();
  const map: Record<string, string> = {
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.gif': 'image/gif',
    '.webp': 'image/webp',
    '.avif': 'image/avif',
    '.svg': 'image/svg+xml',
    '.pdf': 'application/pdf',
    '.md': 'text/markdown',
    '.txt': 'text/plain',
    '.json': 'application/json',
    '.zip': 'application/zip',
  };
  const dot = lower.lastIndexOf('.');
  return (dot >= 0 ? map[lower.slice(dot)] : undefined) ?? 'application/octet-stream';
}

async function cmdUpload(args: ParsedArgs): Promise<void> {
  const config = requireConfig();
  const target = args.positionals[0] ?? fail('缺少笔记 ID');
  const file = args.positionals[1] ?? fail('缺少文件路径');
  const noteId = extractNoteId(target);
  const bytes = fs.readFileSync(file);
  const filename = file.split(/[\\/]/).pop() ?? 'file';
  const response = await uploadFile<{ attachment: { id: string; filename: string; url?: string; size: number } }>(
    config,
    noteId,
    filename,
    bytes,
    guessMime(file),
  );
  if (jsonOutput(args)) return printJson(response);
  console.log(`已上传 ${response.attachment.filename} (${response.attachment.size} bytes)`);
  console.log(`Markdown: ![${response.attachment.filename}](${response.attachment.url ?? `/api/attachments/${response.attachment.id}/content`})`);
}

async function cmdShare(args: ParsedArgs): Promise<void> {
  const config = requireConfig();
  const target = args.positionals[0] ?? fail('缺少笔记 ID');
  const noteId = extractNoteId(target);
  const permission = (flag(args, 'permission') ?? 'view') as 'view' | 'comment' | 'edit';
  if (!['view', 'comment', 'edit'].includes(permission)) fail('--permission 只能是 view、comment 或 edit');
  const password = flag(args, 'password');
  if (password && password.length < 8) fail('--password 至少 8 个字符');
  const response = await mcpTool<{ url: string; permission: string; hasPassword: boolean; expiresAt: string | null; snapshot?: boolean }>(config, 'create_share_link', {
    noteId,
    permission,
    ...(password ? { password } : {}),
    ...(flag(args, 'expires') ? { expiresAt: flag(args, 'expires') } : {}),
    ...(boolFlag(args, 'snapshot') ? { snapshot: true } : {}),
  });
  if (jsonOutput(args)) return printJson(response);
  console.log(response.url);
}

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  const [command, ...rest] = argv;
  if (!command || command === 'help' || command === '--help' || command === '-h') {
    console.log(HELP);
    return;
  }
  if (command === 'version' || command === '--version') {
    const args = parseArgs(rest);
    if (jsonOutput(args)) return printJson({ version: packageVersion() });
    console.log(packageVersion());
    return;
  }
  if (command === 'login') return cmdLogin(parseArgs(rest));
  if (command === 'logout') {
    const args = parseArgs(rest);
    clearConfig();
    if (jsonOutput(args)) return printJson({ ok: true, loggedOut: true });
    console.log('已退出登录');
    return;
  }
  if (command === 'whoami') return cmdWhoami(parseArgs(rest));
  if (command === 'mcp') return runMcpProxy(requireConfig());
  if (command === 'workspace') {
    const [sub, ...tail] = rest;
    if (sub === 'list') return cmdWorkspaceList(parseArgs(tail));
    fail('用法：360note workspace list');
  }
  if (command === 'folder') {
    const [sub, ...tail] = rest;
    if (sub === 'list') return cmdFolderList(parseArgs(tail));
    fail('用法：360note folder list --workspace <id>');
  }
  if (command === 'note') {
    const [sub, ...tail] = rest;
    const args = parseArgs(tail);
    if (sub === 'list') return cmdNoteList(args);
    if (sub === 'read') return cmdNoteRead(args);
    if (sub === 'create') return cmdNoteCreate(args);
    if (sub === 'update') return cmdNoteUpdate(args);
    if (sub === 'delete') return cmdNoteDelete(args, false);
    if (sub === 'restore') return cmdNoteDelete(args, true);
    fail('用法：360note note <list|read|create|update|delete|restore>');
  }
  if (command === 'search') return cmdSearch(parseArgs(rest));
  if (command === 'upload') return cmdUpload(parseArgs(rest));
  if (command === 'share') return cmdShare(parseArgs(rest));
  console.error(`未知命令：${command}\n`);
  console.log(HELP);
  process.exitCode = 1;
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  console.error(`错误：${message}`);
  process.exitCode = 1;
});

// Keep TypeScript from flagging readConfig as unused for tooling that only
// imports the CLI; it is exported for advanced scripts.
export { readConfig };
