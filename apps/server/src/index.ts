import Fastify, { type FastifyReply } from 'fastify';
import helmet from '@fastify/helmet';
import cookie from '@fastify/cookie';
import multipart from '@fastify/multipart';
import rateLimit from '@fastify/rate-limit';
import compress from '@fastify/compress';
import fastifyStatic from '@fastify/static';
import fs from 'node:fs';
import crypto from 'node:crypto';
import { config, ensureDataDirs } from './config.js';
import { migrate } from './migrate.js';
import { validateCryptoConfig } from './lib/crypto.js';
import { closePools, one } from './db.js';
import { AppError, errorPayload } from './lib/errors.js';
import { localizeMessage, requestLanguage } from './lib/i18n.js';
import authPlugin from './auth.js';
import requestContextPlugin from '@fastify/request-context';
import authRoutes from './routes/auth.js';
import workspaceRoutes from './routes/workspaces.js';
import noteRoutes from './routes/notes.js';
import batchRoutes from './routes/batch.js';
import folderRoutes from './routes/folders.js';
import tagRoutes from './routes/tags.js';
import attachmentRoutes from './routes/attachments.js';
import commentRoutes from './routes/comments.js';
import shareRoutes from './routes/shares.js';
import mcpRoutes from './routes/mcp.js';
import exportRoutes from './routes/export.js';
import importRoutes from './routes/import.js';
import backupRoutes from './routes/backups.js';
import adminRoutes from './routes/admin.js';
import accountRoutes from './routes/account.js';
import templateRoutes from './routes/templates.js';
import viewRoutes from './routes/views.js';
import { loadPublicShare } from './routes/shares.js';
import { renderShareBody, renderShareBootstrap, renderShareHeadTags, renderShareMarkdown, shareDescription, shareOgImage } from './lib/share-page.js';
import { originFromRequest } from './lib/origin.js';
import { redactUrl } from './lib/log-redact.js';
import { resumePendingOcr } from './lib/ocr.js';
import { getSiteHeadCode } from './services/site.js';
import { escapeHtml, localizeShell, shellSeo } from './lib/seo-shell.js';
import { pdfExportAvailable } from './services/export.js';
import { recoverInterruptedJobs } from './lib/jobs.js';
import { cleanupImportUploads, runAutoBackups } from './services/backups.js';
import { purgeExpiredTrash } from './services/notes.js';
import { cleanupOperationalData } from './services/maintenance.js';
import { runInstanceAutoBackup, runScheduledRestoreDrill } from './services/instance-backups.js';

const PUBLIC_HEAD_PATHS = new Set([
  '/',
  '/index.html',
  '/about',
  '/about.html',
  '/privacy',
  '/terms',
]);

const LLMS_TXT = `# 360note / 360笔记

> A calm, local-first notebook for notes, knowledge and sharing. Bilingual (Chinese / English), Markdown-native.

## Machine access

Create an API token in the app under Settings → API (设置 → API). Tokens have
\`notes:read\` and/or \`notes:write\` scopes and are sent as:

    Authorization: Bearer nh_...

Never write a token into a note or commit it to a repository. Revoke leaked
tokens in Settings → API. Encrypted (vault) workspaces require the in-browser
space password and are intentionally not reachable with an API token.

### MCP (recommended for AI agents)

Endpoint: POST /api/mcp — stateless JSON-RPC 2.0 over HTTP, authenticated with
the same Bearer token. Any MCP client (Claude Code, Codex, Cursor, opencode,
etc.) can add it as a remote HTTP MCP server.

Tools:
- read (notes:read): whoami, list_workspaces, list_folders, list_notes,
  search_notes, get_note, list_tags
- write (notes:write): create_note, update_note, trash_note, restore_note,
  create_share_link, upload_attachment

Read a note with get_note, then pass \`note.version\` as \`baseVersion\` to
update_note. A stale version is rejected instead of overwriting another edit.

### CLI

Source: packages/cli in the repository (Node 22+). Install from the repo:

    npm install && npm run build -w @360note/cli
    npm install -g ./packages/cli

Commands:

    360note login --token nh_... [--url https://360note.com]
    360note whoami
    360note workspace list
    360note folder list --workspace <id>
    360note note list --workspace <id> [--folder <id>] [--limit 20]
    360note note read <note-id-or-url> [--json]
    360note note create --workspace <id> --title "..." --file note.md
    360note note update <note-id-or-url> --base-version <n> --file note.md
    360note note delete <note-id-or-url>
    360note note restore <note-id-or-url>
    360note search "keyword" --workspace <id>
    360note upload <note-id> ./image.png
    360note share <note-id> [--permission view|comment|edit] [--password ...] [--snapshot]
    360note mcp        # stdio MCP proxy for local clients

Every command accepts \`--json\` for machine-readable output.

### Skills

Agent instructions live in skills/360note/SKILL.md with references for MCP,
CLI and 360note Markdown. Copy the folder to \`.agents/skills/360note/\` or
\`~/.agents/skills/360note/\`, or point AGENTS.md at it.

### REST

- GET /api/auth/me
- GET /api/workspaces
- GET /api/notes?workspaceId=<id>&limit=20&offset=0&q=...
- GET /api/notes/<note-id>
- POST /api/notes {workspaceId, title, contentMd, folderId?, tagNames?}
- PATCH /api/notes/<note-id> {baseVersion, contentMd, title?, tagNames?}
- DELETE /api/notes/<note-id> (trash) · POST /api/notes/<note-id>/restore
- GET /api/search?workspaceId=<id>&q=...
- GET /api/folders?workspaceId=<id> · GET /api/tags?workspaceId=<id>
- POST /api/notes/<note-id>/attachments (multipart/form-data, field name: file)
- GET /api/export?workspaceId=<id>&format=md|html|json
- POST /api/notes/<note-id>/shares {permission?, password?, expiresAt?, snapshot?} (snapshot=true pins the current version; editable shares must stay live)
- GET /api/search?workspaceId=<id>&q=... returns matchReasons and matchedAttachments
- GET/POST/PATCH/DELETE /api/views (saved search/filter views)

### Public share links

A share link looks like https://360note.com/s/<token>. It is a capability URL:
anyone with it can read (and, if the owner allowed it, comment or edit).
- GET /s/<token> — server-rendered page; the full note is in the HTML, so a
  fetcher without JavaScript (including chat AIs) can read it.
- GET /s/<token>?format=markdown (or Accept: text/markdown) — Markdown with
  absolute attachment URLs, ETag and X-Note-Version / X-Share-Permission.
- GET /s/<token>?format=json — same payload as the JSON endpoint below.
- GET /api/public/shares/<token> — JSON with note.contentMd, attachments,
  comments and permission.
- POST /api/public/shares/<token>/comments {body, guestName?} when comments are enabled.
- PUT /api/public/shares/<token>/note {contentMd, baseVersion, guestName?} when editing is enabled.
- GET /api/public/shares/<token>/attachments/<attachment-id> — image/file bytes.
- Password-protected shares: POST /api/public/shares/<token>/unlock {password}
  returns { accessToken }. Send it as the x-share-access header on /s/<token>
  and /api/public/shares/<token>... requests (2 hour lifetime; browsers also get
  a SameSite=Lax cookie for /api/public). Public share mutations do not require
  X-360note-CSRF.

Share pages are noindex; do not publish capability URLs in public places.
`;


function shouldInjectHead(url: string): boolean {
  const pathname = (url.split('?')[0] || '/').replace(/\/+$/, '') || '/';
  return PUBLIC_HEAD_PATHS.has(pathname);
}

let shellHtml: string | null = null;

function readShellHtml(): string | null {
  if (shellHtml !== null) return shellHtml;
  try {
    shellHtml = fs.readFileSync(`${config.webDist}/index.html`, 'utf8');
  } catch {
    shellHtml = null;
  }
  return shellHtml;
}

function buildDocumentCsp(headCode: string, document = headCode): string {
  const hashes = new Set<string>();
  const origins = new Set<string>();
  const scriptPattern = /<script\b([^>]*)>([\s\S]*?)<\/script>/gi;
  for (const match of document.matchAll(scriptPattern)) {
    const attrs = match[1] ?? '';
    const body = match[2] ?? '';
    const srcMatch = attrs.match(/\bsrc\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i);
    if (srcMatch) {
      const raw = (srcMatch[1] ?? srcMatch[2] ?? srcMatch[3] ?? '').trim();
      if (raw) {
        try {
          const resolved = new URL(raw.startsWith('//') ? `https:${raw}` : raw);
          if (resolved.protocol === 'https:' || resolved.protocol === 'http:') origins.add(resolved.origin);
        } catch {
          // Malformed src is left for the browser to reject; it must not widen CSP.
        }
      }
      continue;
    }
    if (body.trim()) {
      hashes.add(`'sha256-${crypto.createHash('sha256').update(body, 'utf8').digest('base64')}'`);
    }
  }
  // Analytics snippets usually create their loader with a URL string inside an
  // inline script, so allowlist every absolute origin mentioned in the code.
  for (const match of headCode.matchAll(/https?:\/\/[^\s"'<>\\]+/gi)) {
    try {
      const resolved = new URL(match[0]);
      origins.add(resolved.origin);
    } catch {
      // Ignore partial URLs.
    }
  }
  const scriptSrc = ["'self'", 'https://static.cloudflareinsights.com', ...hashes, ...origins].join(' ');
  const connectSrc = ["'self'", 'https://cloudflareinsights.com', 'https://static.cloudflareinsights.com', ...origins].join(' ');
  return [
    "default-src 'self'",
    `script-src ${scriptSrc}`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob: https:",
    "font-src 'self' data:",
    `connect-src ${connectSrc}`,
    "media-src 'self' blob:",
    "object-src 'none'",
    "frame-ancestors 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    'upgrade-insecure-requests',
  ].join('; ');
}

interface ShellOverrides {
  title?: string;
  description?: string;
  ogImage?: string;
  headTags?: string[];
  bodyHtml?: string;
  bodyScript?: string;
}

function applyShellOverrides(html: string, overrides: ShellOverrides): string {
  let out = html;
  const replaceLiteral = (needle: string, replacement: string) => {
    // Function replacer: note text containing `$&`, `$'` or `$` must not be
    // interpreted as String.replace patterns.
    out = out.replace(needle, () => replacement);
  };
  const replaceTag = (pattern: RegExp, replacement: string) => {
    out = out.replace(pattern, () => replacement);
  };
  const replaceMeta = (pattern: RegExp, value: string) => {
    out = out.replace(pattern, (_match, prefix: string, suffix: string) => `${prefix}${value}${suffix}`);
  };
  if (overrides.title) {
    const title = escapeHtml(overrides.title);
    replaceTag(/<title>[^<]*<\/title>/i, `<title>${title}</title>`);
    replaceMeta(/(<meta property="og:title" content=")[^"]*(")/i, title);
    replaceMeta(/(<meta name="twitter:title" content=")[^"]*(")/i, title);
  }
  if (overrides.description) {
    const description = escapeHtml(overrides.description);
    replaceMeta(/(<meta name="description" content=")[^"]*(")/i, description);
    replaceMeta(/(<meta property="og:description" content=")[^"]*(")/i, description);
    replaceMeta(/(<meta name="twitter:description" content=")[^"]*(")/i, description);
  }
  if (overrides.ogImage) {
    const image = escapeHtml(overrides.ogImage);
    replaceMeta(/(<meta property="og:image" content=")[^"]*(")/i, image);
    replaceMeta(/(<meta name="twitter:image" content=")[^"]*(")/i, image);
  }
  if (overrides.headTags?.length) {
    replaceLiteral('</head>', `  ${overrides.headTags.join('\n  ')}\n  </head>`);
  }
  if (overrides.bodyHtml) {
    replaceLiteral('<div id="root"></div>', `<div id="root">${overrides.bodyHtml}</div>`);
  }
  if (overrides.bodyScript) {
    replaceLiteral('</body>', `  ${overrides.bodyScript}\n  </body>`);
  }
  return out;
}

async function sendAppShell(reply: FastifyReply, url: string, host?: string, overrides?: ShellOverrides) {
  const html = readShellHtml();
  if (!html) return reply.status(503).send('360note web build not found');
  const localized = localizeShell(html, url, host);
  const injected = shouldInjectHead(url) ? (await getSiteHeadCode()).trim() : '';
  const withHead = injected ? localized.replace('</head>', `${injected}\n  </head>`) : localized;
  const body = overrides ? applyShellOverrides(withHead, overrides) : withHead;
  const response = reply
    .header('Cache-Control', 'no-cache, no-store, must-revalidate')
    .header('Content-Security-Policy', buildDocumentCsp(injected, body));
  // Private and share surfaces carry a server-side noindex header on top of the
  // robots meta, so non-rendering crawlers see it too.
  if (!shellSeo(url, host).seo.indexable || url.split('?')[0].startsWith('/s/')) {
    response.header('X-Robots-Tag', 'noindex, nofollow');
  }
  // Share pages are capabilities, not public marketing pages. Keep them out
  // of search indexes on both domains even when Nginx serves the shell.
  if (url.split('?')[0].startsWith('/s/')) response.header('X-Robots-Tag', 'noindex');
  return response.type('text/html; charset=utf-8').send(body);
}

async function buildServer() {
  const app = Fastify({
    logger: {
      level: config.env === 'production' ? 'info' : 'debug',
      redact: ['req.headers.authorization', 'req.headers.cookie', 'res.headers["set-cookie"]', 'body.password', 'body.currentPassword', 'body.newPassword'],
    },
    trustProxy: config.trustProxy,
    bodyLimit: 10 * 1024 * 1024,
    maxParamLength: 2048,
    disableRequestLogging: config.env === 'production',
  });

  await app.register(helmet, {
    // HTML responses set their own CSP (including admin-provided verification
    // and analytics code). Keep the remaining helmet protections.
    contentSecurityPolicy: false,
    crossOriginEmbedderPolicy: false,
    xFrameOptions: { action: 'deny' },
    hsts: config.env === 'production' ? { maxAge: 15552000, includeSubDomains: true, preload: false } : false,
    referrerPolicy: { policy: 'strict-origin-when-cross-origin' },
  });
  app.addHook('onSend', async (request, reply, payload) => {
    reply.header('Permissions-Policy', 'camera=(), microphone=(self), geolocation=()');
    return payload;
  });

  await app.register(cookie);
  await app.register(compress, { global: true, encodings: ['gzip', 'deflate', 'br'] });
  await app.register(rateLimit, {
    global: true,
    max: 600,
    timeWindow: '1 minute',
    allowList: (request) => !request.url.startsWith('/api/') && /^\/(?:assets|icons|fonts)\//.test(request.url),
    keyGenerator: (request) => request.ip,
  });
  await app.register(multipart, {
    limits: { fileSize: config.maxUploadBytes, files: 20, fields: 20 },
  });
  await app.register(requestContextPlugin, { hook: 'onRequest' });
  await app.register(authPlugin);

  app.setErrorHandler((error: Error & { statusCode?: number; code?: string }, request, reply) => {
    const language = requestLanguage(request.headers as Record<string, unknown>);
    const localize = (message: string) => localizeMessage(message, language);
    if (error instanceof AppError) {
      if (error.statusCode >= 500) app.log.error({ error, stack: error.stack, url: redactUrl(request.url) }, 'request failed');
      const payload = errorPayload(error);
      payload.error.message = localize(payload.error.message);
      return reply.status(error.statusCode).send(payload);
    }
    if (error.statusCode === 429) {
      return reply.status(429).send({ error: { code: 'TOO_MANY_REQUESTS', message: localize('请求过于频繁，请稍后再试') } });
    }
    if (error.statusCode === 413) {
      return reply.status(413).send({ error: { code: 'PAYLOAD_TOO_LARGE', message: localize('上传内容过大') } });
    }
    if (error.statusCode && error.statusCode >= 400 && error.statusCode < 500) {
      return reply.status(error.statusCode).send({
        error: { code: error.code || 'BAD_REQUEST', message: localize('请求无效') },
      });
    }
    app.log.error({ error, stack: error.stack, url: redactUrl(request.url) }, 'unhandled error');
    return reply.status(500).send({ error: { code: 'INTERNAL_ERROR', message: localize('服务器内部错误') } });
  });


  app.get('/api/public/config', async () => ({
    version: config.version,
    registrationMode: config.registrationMode,
    aiEnabled: config.ai.enabled,
    ocrEnabled: config.ocrEnabled,
    pdfExportEnabled: pdfExportAvailable(),
    maxUploadBytes: config.maxUploadBytes,
    publicOrigin: config.publicOrigin,
    brand: '360note',
    mailEnabled: Boolean(config.mail.host && config.mail.user && config.mail.pass),
  }));

  app.get('/health', async (request, reply) => {
    let database = false;
    try {
      await one('SELECT 1 AS ok');
      database = true;
    } catch {
      database = false;
    }
    if (!database) reply.status(503);
    return { ok: database, version: config.version, time: new Date().toISOString(), database };
  });

  await app.register(authRoutes);
  await app.register(workspaceRoutes);
  await app.register(batchRoutes);
  await app.register(noteRoutes);
  await app.register(folderRoutes);
  await app.register(tagRoutes);
  await app.register(attachmentRoutes);
  await app.register(commentRoutes);
  await app.register(shareRoutes);
  await app.register(mcpRoutes);
  await app.register(exportRoutes);
  await app.register(importRoutes);
  await app.register(backupRoutes);
  await app.register(adminRoutes);
  await app.register(accountRoutes);
  await app.register(templateRoutes);
  await app.register(viewRoutes);

  // Share pages are capability URLs. Render the article server-side so a
  // browser without JS, a crawler, or a chat AI given only the link can read
  // the whole note. ?format=markdown / Accept: text/markdown gives clean
  // source with absolute attachment URLs; ?format=json mirrors the public API.
  app.get('/s/:token', {
    config: { rateLimit: { max: 120, timeWindow: '1 minute' } },
  }, async (request, reply) => {
    const host = (request.headers['x-forwarded-host'] as string | undefined) ?? request.headers.host;
    const rawToken = (request.params as { token?: string }).token ?? '';
    if (!/^[A-Za-z0-9_-]{8,128}$/.test(rawToken)) {
      return sendAppShell(reply, request.url, host);
    }
    const format = String((request.query as { format?: string }).format ?? '').toLowerCase();
    const accept = String(request.headers.accept ?? '').toLowerCase();
    const wantsMarkdown = format === 'md' || format === 'markdown' || (!format && accept.includes('text/markdown') && !accept.includes('text/html'));
    const wantsJson = format === 'json';
    let loaded: Awaited<ReturnType<typeof loadPublicShare>> = null;
    try {
      loaded = await loadPublicShare(rawToken, request);
    } catch (error) {
      request.log.warn({ error }, 'share page load failed');
      return wantsJson
        ? reply.status(503).send({ error: { code: 'UNAVAILABLE', message: '分享暂时不可用' } })
        : sendAppShell(reply, request.url, host);
    }
    if (!loaded) {
      if (wantsJson) return reply.status(404).send({ error: { code: 'NOT_FOUND', message: '分享链接不存在或已失效' } });
      if (wantsMarkdown) return reply.status(404).type('text/markdown; charset=utf-8').send('# 链接不存在或已失效\n');
      return sendAppShell(reply, request.url, host);
    }
    const origin = originFromRequest(request);
    const locale = shellSeo(request.url, host).chinese ? 'zh-CN' : 'en';
    if (wantsJson) return reply.header('Cache-Control', 'no-store').send(loaded.payload);
    if (wantsMarkdown) {
      if (!loaded.payload.hasAccess) {
        return reply
          .status(401)
          .type('text/markdown; charset=utf-8')
          .header('Cache-Control', 'no-store')
          .send('# 此分享需要密码\n\n请先在浏览器输入密码解锁，或向分享者索取内容。\n');
      }
      const etag = `"v${loaded.payload.note.version}"`;
      reply
        .header('Cache-Control', 'no-store')
        .header('Vary', 'Accept')
        .header('ETag', etag)
        .header('X-Note-Version', String(loaded.payload.note.version))
        .header('X-Share-Permission', loaded.payload.permission)
        .header('Link', `<${origin}/api/public/shares/${rawToken}>; rel="alternate"; type="application/json"`);
      if (request.headers['if-none-match'] === etag) return reply.status(304).send();
      return reply.type('text/markdown; charset=utf-8').send(renderShareMarkdown(loaded.payload, origin));
    }
    const title = loaded.payload.hasAccess
      ? `${loaded.payload.note.title || (locale === 'zh-CN' ? '分享笔记' : 'Shared note')} — ${locale === 'zh-CN' ? '360笔记' : '360note'}`
      : `${locale === 'zh-CN' ? '受密码保护的分享' : 'Protected share'} — 360note`;
    const description = loaded.payload.hasAccess
      ? shareDescription(loaded.payload)
      : locale === 'zh-CN' ? '此分享需要密码。' : 'This share is password protected.';
    reply.header('Link', `<${origin}/s/${rawToken}?format=markdown>; rel="alternate"; type="text/markdown", <${origin}/api/public/shares/${rawToken}>; rel="alternate"; type="application/json"`);
    return sendAppShell(reply, request.url, host, {
      title,
      description,
      ogImage: shareOgImage(loaded.payload, origin) ?? undefined,
      headTags: renderShareHeadTags(loaded.payload, origin, rawToken),
      bodyHtml: renderShareBody(loaded.payload, origin, locale),
      bodyScript: loaded.payload.hasAccess ? renderShareBootstrap(loaded.payload) : undefined,
    });
  });

  app.setNotFoundHandler((request, reply) => {
    if (request.url.startsWith('/api/')) {
      return reply.status(404).send({ error: { code: 'NOT_FOUND', message: '接口不存在' } });
    }
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      return reply.status(404).send('Not found');
    }
    // Never serve the SPA shell for missing assets; it hides deployment mistakes as MIME errors.
    if (request.url.startsWith('/assets/') || /\.(?:js|css|woff2?|png|jpe?g|svg|ico|webmanifest|map)$/i.test(request.url)) {
      return reply.status(404).send('Not found');
    }
    return sendAppShell(reply, request.url, (request.headers['x-forwarded-host'] as string | undefined) ?? request.headers.host);
  });

  app.get('/index.html', async (request, reply) => sendAppShell(reply, request.url, (request.headers['x-forwarded-host'] as string | undefined) ?? request.headers.host));

  app.get('/llms.txt', async (_request, reply) => {
    return reply
      .type('text/plain; charset=utf-8')
      .header('Cache-Control', 'public, max-age=3600')
      .send(LLMS_TXT);
  });

  if (fs.existsSync(config.webDist)) {
    await app.register(fastifyStatic, {
      root: config.webDist,
      prefix: '/',
      wildcard: false,
      index: false,
      globIgnore: ['index.html'],
      setHeaders: (res, filePath) => {
        if (filePath.endsWith('index.html') || filePath.endsWith('sw.js') || filePath.endsWith('manifest.webmanifest')) {
          res.header('Cache-Control', 'no-cache, no-store, must-revalidate');
        } else if (filePath.includes('/assets/') || filePath.includes('/icons/') || filePath.includes('/fonts/')) {
          res.header('Cache-Control', 'public, max-age=31536000, immutable');
        } else {
          res.header('Cache-Control', 'public, max-age=3600');
        }
      },
    });
  }

  return app;
}

async function start() {
  validateCryptoConfig();
  ensureDataDirs();
  await migrate();
  const recovered = await recoverInterruptedJobs().catch((error) => {
    console.error('[job] recovery failed', error);
    return 0;
  });
  if (recovered > 0) console.warn(`[job] marked ${recovered} interrupted job(s) as failed`);
  const app = await buildServer();
  await app.listen({ port: config.port, host: config.host });
  app.log.info(`360note API listening on http://${config.host}:${config.port}`);
  // A second application node (e.g. the 360biji domestic instance) shares the
  // same database. Only one node may run maintenance/backup schedules;
  // per-request jobs still run on whichever node receives them.
  const schedulerLeader = process.env.SCHEDULER_LEADER !== 'false';
  if (!schedulerLeader) app.log.info('scheduler disabled on this node (SCHEDULER_LEADER=false)');

  // Daily backup around 03:00 local server time, plus a check every six hours.
  const scheduleBackup = () => {
    const now = new Date();
    const next = new Date(now);
    next.setHours(3, 15, 0, 0);
    if (next <= now) next.setDate(next.getDate() + 1);
    const delay = Math.min(next.getTime() - now.getTime(), 6 * 60 * 60 * 1000);
    setTimeout(async () => {
      try {
        await runAutoBackups();
        await runInstanceAutoBackup();
        await runScheduledRestoreDrill();
      } catch (error) {
        app.log.error({ error }, 'auto backup run failed');
      } finally {
        scheduleBackup();
      }
    }, Math.max(delay, 60_000)).unref();
  };
  if (schedulerLeader) {
    void resumePendingOcr(app.log).catch((error) => app.log.error({ error }, 'OCR resume failed'));
    void cleanupImportUploads();
    scheduleBackup();
    setInterval(() => {
      void cleanupImportUploads();
    }, 6 * 60 * 60 * 1000).unref();
    const purgeTrash = () => {
      void purgeExpiredTrash()
        .then((result) => {
          if (result.notes || result.folders || result.attachments) {
            app.log.info(result, 'expired trash purged');
          }
        })
        .catch((error) => app.log.error({ error }, 'trash purge failed'));
    };
    purgeTrash();
    setInterval(purgeTrash, 6 * 60 * 60 * 1000).unref();
    const cleanupOperational = () => {
      void cleanupOperationalData()
        .then((result) => app.log.info(result, 'operational data cleaned'))
        .catch((error) => app.log.error({ error }, 'operational cleanup failed'));
    };
    cleanupOperational();
    setInterval(cleanupOperational, 24 * 60 * 60 * 1000).unref();
    setInterval(() => {
      void runScheduledRestoreDrill().catch((error) => app.log.error({ error }, 'scheduled restore drill failed'));
    }, 60 * 60 * 1000).unref();
  }

  const shutdown = async (signal: string) => {
    app.log.info({ signal }, 'shutting down');
    await app.close();
    await closePools();
    process.exit(0);
  };
  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
}

start().catch((error) => {
  console.error(error);
  process.exit(1);
});
