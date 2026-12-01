import { buildJsonLd, getPageSeo, normalizeSeoPath, serializeJsonLd, type SeoLocale } from '@360note/shared';

export function escapeHtml(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/** Host-driven SEO context: which language site is being served. */
export function shellSeo(url: string, hostValue: string | undefined) {
  const host = (hostValue ?? '').split(',')[0].trim().toLowerCase();
  const chinese = host.endsWith('360biji.com') || host === 'localhost' || host === '127.0.0.1';
  const locale: SeoLocale = chinese ? 'zh-CN' : 'en';
  const path = normalizeSeoPath(url.split('?')[0] || '/');
  const origin = chinese ? 'https://360biji.com' : 'https://360note.com';
  return { chinese, locale, path, origin, seo: getPageSeo(path, locale) };
}

export function localizeShell(html: string, url: string, hostValue: string | undefined): string {
  const { chinese, locale, path, origin, seo } = shellSeo(url, hostValue);
  const title = seo.title;
  const description = seo.description;
  const canonical = `${origin}${path}`;
  const manifest = chinese ? '/manifest-zh.webmanifest' : '/manifest-en.webmanifest';
  const headTags: string[] = [
    `<meta name="robots" content="${seo.indexable ? 'index, follow' : 'noindex, nofollow'}" />`,
  ];
  if (seo.indexable) {
    if (seo.keywords.length > 0) {
      headTags.push(`<meta name="keywords" content="${escapeHtml(seo.keywords.join(','))}" />`);
    }
    headTags.push(`<meta property="og:locale" content="${chinese ? 'zh_CN' : 'en_US'}" />`);
    headTags.push(`<meta property="og:locale:alternate" content="${chinese ? 'en_US' : 'zh_CN'}" />`);
    headTags.push(`<link rel="canonical" data-nh-seo="true" href="${escapeHtml(canonical)}" />`);
    headTags.push(`<link rel="alternate" data-nh-seo="true" hreflang="zh-CN" href="https://360biji.com${escapeHtml(path)}" />`);
    headTags.push(`<link rel="alternate" data-nh-seo="true" hreflang="en" href="https://360note.com${escapeHtml(path)}" />`);
    headTags.push(`<link rel="alternate" data-nh-seo="true" hreflang="x-default" href="https://360note.com${escapeHtml(path)}" />`);
    const jsonLd = buildJsonLd(seo, { origin, locale });
    if (jsonLd) {
      headTags.push(`<script type="application/ld+json" data-nh-seo="true">${serializeJsonLd(jsonLd)}</script>`);
    }
  }
  headTags.push(`<link rel="manifest" href="${manifest}" />`);
  let output = html
    .replace(/<html lang="[^"]*"/i, `<html lang="${locale}"`)
    .replace(/<title>[^<]*<\/title>/i, `<title>${escapeHtml(title)}</title>`)
    .replace(/(<meta name="description" content=")[^"]*(")/i, `$1${escapeHtml(description)}$2`)
    .replace(/(<meta property="og:title" content=")[^"]*(")/i, `$1${escapeHtml(title)}$2`)
    .replace(/(<meta property="og:description" content=")[^"]*(")/i, `$1${escapeHtml(description)}$2`)
    .replace(/(<meta property="og:url" content=")[^"]*(")/i, `$1${escapeHtml(canonical)}$2`)
    .replace(/(<meta name="twitter:title" content=")[^"]*(")/i, `$1${escapeHtml(title)}$2`)
    .replace(/(<meta name="twitter:description" content=")[^"]*(")/i, `$1${escapeHtml(description)}$2`)
    .replace(/(<meta name="apple-mobile-web-app-title" content=")[^"]*(")/i, `$1${chinese ? '360笔记' : '360note'}$2`)
    .replace('</head>', `  ${headTags.join('\n  ')}\n  </head>`);
  return output.replace(/\s*<link rel="manifest" href="\/manifest\.webmanifest">/, '');
}

