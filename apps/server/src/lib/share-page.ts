import type { PublicShare } from '@360note/shared';
import { escapeHtml, excerpt, stripTitleHeading } from './text.js';
import { renderMarkdownHtml } from './markdown.js';

/**
 * Server-side representation of a public share.
 *
 * Share links are capability URLs. Chat AIs (and any fetcher without a JS
 * engine) should still see the whole note, so /s/:token renders the article
 * into the HTML shell and also serves a Markdown representation.
 */

export function shareAbsoluteUrls(text: string, origin: string): string {
  return text.replace(/(\]\(|src="|href=")(\/api\/public\/shares\/)/g, `$1${origin}$2`);
}

export function shareDescription(payload: PublicShare): string {
  return excerpt(payload.note.contentMd, 160);
}

export function renderShareMarkdown(payload: PublicShare, origin: string): string {
  const title = (payload.note.title || '360note').replace(/\s+/g, ' ').trim();
  const body = stripTitleHeading(payload.note.contentMd, payload.note.title);
  return `# ${title}\n\n${shareAbsoluteUrls(body, origin).trimEnd()}\n`;
}

function permissionLabel(permission: PublicShare['permission'], locale: 'zh-CN' | 'en'): string {
  if (locale === 'zh-CN') {
    return permission === 'view' ? '只读' : permission === 'comment' ? '可评论' : '可编辑';
  }
  return permission === 'view' ? 'Read-only' : permission === 'comment' ? 'Can comment' : 'Editable';
}

function dateLabel(value: string): string {
  try {
    return new Date(value).toISOString().slice(0, 10);
  } catch {
    return value;
  }
}

function shareHeader(locale: 'zh-CN' | 'en'): string {
  const brand = locale === 'zh-CN' ? '360笔记' : '360note';
  return `<header class="public-header"><div class="public-header-inner"><a href="/" aria-label="${brand}" class="public-footer-brand"><span style="font-weight:650;color:var(--text)">${brand}.</span></a></div></header>`;
}

function lockedBody(locale: 'zh-CN' | 'en'): string {
  const title = locale === 'zh-CN' ? '此分享需要密码' : 'This share is password protected';
  const hint = locale === 'zh-CN' ? '输入分享密码后即可查看。' : 'Enter the share password to view it.';
  return `<div class="public-page">${shareHeader(locale)}<div class="public-gate"><div class="public-gate-icon"><span aria-hidden="true">🔒</span></div><h1>${title}</h1><p>${hint}</p></div></div>`;
}

export function renderShareBody(payload: PublicShare, origin: string, locale: 'zh-CN' | 'en'): string {
  if (!payload.hasAccess) return lockedBody(locale);
  const t = (zh: string, en: string) => (locale === 'zh-CN' ? zh : en);
  const contentHtml = shareAbsoluteUrls(renderMarkdownHtml(stripTitleHeading(payload.note.contentMd, payload.note.title)), origin);
  const attachments = payload.note.attachments ?? [];
  const comments = payload.comments ?? [];
  const attachmentHtml = attachments.length
    ? `<section class="public-attachments"><div class="public-toc-title">${t('附件', 'Attachments')}</div><div class="public-attachment-list">${attachments
        .map(
          (attachment) =>
            `<a class="public-attachment" href="${escapeHtml(`${origin}/api/public/shares/${payload.token}/attachments/${attachment.id}`)}" target="_blank" rel="noreferrer"><span>${escapeHtml(attachment.filename)}</span></a>`,
        )
        .join('')}</div></section>`
    : '';
  const commentHtml =
    payload.commentsEnabled && comments.length
      ? `<section class="public-comments"><div class="public-comments-title">${t('评论', 'Comments')} <span class="badge">${comments.length}</span></div>${comments
          .map(
            (comment) =>
              `<div class="public-comment"><div class="public-comment-body"><div class="public-comment-head"><span class="public-comment-author">${escapeHtml(comment.authorName)}</span><span>${dateLabel(comment.createdAt)}</span></div><div class="public-comment-text">${escapeHtml(comment.body).replace(/\n/g, '<br>')}</div></div></div>`,
          )
          .join('')}</section>`
      : '';
  return `<div class="public-page">
  ${shareHeader(locale)}
  <div class="public-layout no-toc">
    <article class="public-article">
      <div class="public-kicker"><span>${escapeHtml(payload.workspaceName)}</span><span class="dot"></span><span>${permissionLabel(payload.permission, locale)}</span></div>
      <h1 class="public-title">${escapeHtml(payload.note.title || t('未命名笔记', 'Untitled note'))}</h1>
      <div class="public-meta"><div class="public-byline"><span class="public-author">${escapeHtml(payload.authorName)}</span><span class="dot"></span><span>${t('发布于', 'Published')} ${dateLabel(payload.publishedAt)}</span><span class="dot"></span><span>${t('更新于', 'Updated')} ${dateLabel(payload.note.updatedAt)}</span></div></div>
      <div class="public-body prose">${contentHtml}</div>
      <div class="public-article-divider" aria-hidden="true"></div>
      ${attachmentHtml}
      <footer class="public-footer"><div class="public-footer-brand"><span style="font-weight:650;color:var(--text)">360note.</span></div><div>${t('此页面通过安全链接访问', 'Shared through a secure link')}</div></footer>
      ${commentHtml}
    </article>
  </div>
</div>`;
}

export function renderShareHeadTags(payload: PublicShare, origin: string, token: string): string[] {
  const markdown = `${origin}/s/${token}?format=markdown`;
  const json = `${origin}/api/public/shares/${token}`;
  const tags = [
    `<link rel="alternate" type="text/markdown" href="${escapeHtml(markdown)}" />`,
    `<link rel="alternate" type="application/json" href="${escapeHtml(json)}" />`,
    `<meta name="share-permission" content="${payload.permission}" />`,
  ];
  if (payload.hasAccess) tags.push(`<meta name="note-version" content="${payload.note.version}" />`);
  return tags;
}

export function renderShareBootstrap(payload: PublicShare): string {
  // A data attribute on a <script> element cannot be forged from Markdown
  // (sanitize-html strips script tags), unlike a DOM id that user HTML may set.
  return `<script type="application/json" data-share-bootstrap="1">${JSON.stringify(payload).replace(/</g, '\\u003c')}</script>`;
}

export function shareOgImage(payload: PublicShare, origin: string): string | null {
  if (!payload.hasAccess) return null;
  const image = payload.note.attachments?.find((attachment) => attachment.mime.startsWith('image/'));
  return image ? `${origin}${image.url ?? `/api/public/shares/${payload.token}/attachments/${image.id}`}` : null;
}
