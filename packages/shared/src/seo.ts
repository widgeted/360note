/**
 * Single source of truth for public-page SEO metadata.
 *
 * The server renders these tags into the HTML shell (so crawlers that do not
 * execute JavaScript still see them), and the web client re-applies the exact
 * same values on client-side navigation. Keeping one copy prevents the two
 * sides from drifting apart.
 */

export type SeoLocale = 'zh-CN' | 'en';

export interface PageCopy {
  title: string;
  description: string;
  keywords: string[];
}

export interface PageSeo extends PageCopy {
  /** Normalized path without query/hash. */
  path: string;
  /** Only these pages may be indexed; everything else is noindex. */
  indexable: boolean;
}

/** The only paths that are ever indexable. Mirrors the sitemap contents. */
export const PUBLIC_SEO_PATHS = ['/', '/about', '/privacy', '/terms'] as const;

export function brandFor(locale: SeoLocale): string {
  return locale === 'zh-CN' ? '360笔记' : '360note';
}

const COPIES: Record<string, Record<'zh-CN' | 'en', PageCopy>> = {
  '/': {
    'zh-CN': {
      title: '360笔记 — 把想法留下，把知识连起来',
      description:
        '360笔记：一个安静、快速、本地优先的笔记空间。支持 Markdown、双向链接、标签、附件、全文搜索与端到端加密空间，记录想法，建立联系，发布作品。',
      keywords: [
        '360笔记',
        '笔记软件',
        '本地笔记应用',
        'Markdown 编辑器',
        '双向链接笔记',
        '知识管理工具',
        '端到端加密笔记',
        '360note',
        'note taking app',
      ],
    },
    en: {
      title: '360note — Keep ideas, connect knowledge',
      description:
        '360note is a calm, fast, local-first notebook: Markdown editing, backlinks, tags, attachments, full-text search and end-to-end encrypted spaces. Keep ideas, connect knowledge.',
      keywords: [
        '360note',
        'note taking app',
        'local-first notes',
        'Markdown editor',
        'backlinks notes',
        'knowledge management',
        'encrypted notes',
        'notebook app',
      ],
    },
  },
  '/about': {
    'zh-CN': {
      title: '关于 360笔记 — 两个域名，一套账户',
      description:
        '360笔记（360note）是本地优先的笔记与知识管理工具：记录、整理、搜索、分享与备份在同一条路径上，中文域名 360biji.com 与英文域名 360note.com 共用一套账户。',
      keywords: ['关于360笔记', '本地优先笔记', '笔记与知识管理', '双域名笔记工具'],
    },
    en: {
      title: 'About 360note — two domains, one account',
      description:
        '360note is a local-first notebook for ideas and knowledge: capture, organize, search, share and back up on one path, with 360note.com and 360biji.com sharing a single account.',
      keywords: ['about 360note', 'local-first notebook', 'knowledge management app'],
    },
  },
  '/privacy': {
    'zh-CN': {
      title: '隐私政策 — 360笔记',
      description:
        '360笔记隐私政策：我们收集哪些数据、如何存储与加密、如何导出或删除你的笔记与账户，以及 Cookie 与第三方服务的使用说明。',
      keywords: ['360笔记隐私政策', '笔记软件隐私', '数据加密与删除'],
    },
    en: {
      title: 'Privacy Policy — 360note',
      description:
        '360note privacy policy: what data we collect, how notes are stored and encrypted, how to export or delete your account, and how cookies and third-party services are used.',
      keywords: ['360note privacy policy', 'note app privacy', 'data encryption'],
    },
  },
  '/terms': {
    'zh-CN': {
      title: '服务条款 — 360笔记',
      description:
        '360笔记服务条款：账户与订阅、可接受使用范围、内容所有权与备份责任、服务变更与终止条件。',
      keywords: ['360笔记服务条款', '笔记软件使用条款'],
    },
    en: {
      title: 'Terms of Service — 360note',
      description:
        '360note terms of service: accounts and subscriptions, acceptable use, ownership of your content and backup responsibilities, service changes and termination.',
      keywords: ['360note terms of service', 'terms of use'],
    },
  },
};

const DEFAULT_COPY: Record<'zh-CN' | 'en', PageCopy> = {
  'zh-CN': {
    title: '360笔记 — 把想法留下，把知识连起来',
    description: '360笔记：一个安静、快速、本地优先的笔记空间。记录想法，建立联系，发布作品。',
    keywords: [],
  },
  en: {
    title: '360note — Keep ideas, connect knowledge',
    description: '360note: a calm, fast, local-first notebook for ideas, knowledge and publishing.',
    keywords: [],
  },
};

/** Normalize a request URL path into its canonical form. */
export function normalizeSeoPath(rawPath: string): string {
  const withoutQuery = (rawPath.split('?')[0] ?? '').split('#')[0] ?? '';
  const mapped = withoutQuery === '/index.html' ? '/' : withoutQuery;
  const mappedAlias =
    mapped === '/about.html' ? '/about' : mapped === '/privacy.html' ? '/privacy' : mapped === '/terms.html' ? '/terms' : mapped;
  if (!mappedAlias) return '/';
  const trimmed = mappedAlias.replace(/\/+$/, '');
  return trimmed || '/';
}

export function isPublicSeoPath(rawPath: string): boolean {
  return (PUBLIC_SEO_PATHS as readonly string[]).includes(normalizeSeoPath(rawPath));
}

/** Metadata for a path in the given locale. Private/unknown paths are noindex. */
export function getPageSeo(rawPath: string, locale: SeoLocale): PageSeo {
  const path = normalizeSeoPath(rawPath);
  const copy = COPIES[path]?.[locale] ?? DEFAULT_COPY[locale];
  return { path, indexable: isPublicSeoPath(path), ...copy };
}

const SCHEMA_TYPE: Record<string, string> = {
  '/': 'WebSite',
  '/about': 'AboutPage',
  '/privacy': 'PrivacyPolicy',
  '/terms': 'TermsOfService',
};

export interface JsonLdContext {
  origin: string;
  locale: SeoLocale;
}

/**
 * JSON-LD graph for an indexable page. Returns null for noindex pages so the
 * private application never advertises structured data.
 */
export function buildJsonLd(seo: PageSeo, context: JsonLdContext): Record<string, unknown> | null {
  if (!seo.indexable) return null;
  const { origin, locale } = context;
  const brand = brandFor(locale);
  const organization: Record<string, unknown> = {
    '@type': 'Organization',
    name: brand,
    alternateName: locale === 'zh-CN' ? '360note' : '360笔记',
    url: origin,
    logo: `${origin}/favicon.png`,
  };
  const node: Record<string, unknown> = {
    '@type': SCHEMA_TYPE[seo.path] ?? 'WebPage',
    url: `${origin}${seo.path}`,
    name: seo.title,
    description: seo.description,
    inLanguage: locale === 'zh-CN' ? 'zh-CN' : 'en',
    isPartOf: { '@type': 'WebSite', name: brand, url: origin },
  };
  if (seo.path === '/') {
    node.image = `${origin}/og-image.png`;
    node.publisher = organization;
  }
  if (seo.path === '/about') node.mainEntity = organization;
  return { '@context': 'https://schema.org', ...node };
}

/** Serialize JSON-LD so it is safe to inline in an HTML document. */
export function serializeJsonLd(value: Record<string, unknown>): string {
  return JSON.stringify(value)
    .replace(/</g, '\\u003c')
    .replace(/\u2028|\u2029/g, (match) => `\\u${match.charCodeAt(0).toString(16)}`);
}
