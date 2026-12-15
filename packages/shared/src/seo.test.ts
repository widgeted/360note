import { describe, expect, it } from 'vitest';
import { buildJsonLd, getPageSeo, isPublicSeoPath, normalizeSeoPath, PUBLIC_SEO_PATHS, serializeJsonLd } from './seo';

describe('normalizeSeoPath', () => {
  it('drops query, hash and trailing slashes', () => {
    expect(normalizeSeoPath('/about?utm=1#x')).toBe('/about');
    expect(normalizeSeoPath('/about/')).toBe('/about');
    expect(normalizeSeoPath('/index.html')).toBe('/');
    expect(normalizeSeoPath('/')).toBe('/');
    expect(normalizeSeoPath('')).toBe('/');
  });

  it('maps legacy html aliases onto their canonical paths', () => {
    expect(normalizeSeoPath('/about.html')).toBe('/about');
    expect(normalizeSeoPath('/privacy.html')).toBe('/privacy');
    expect(normalizeSeoPath('/terms.html')).toBe('/terms');
  });
});

describe('getPageSeo', () => {
  it('only marks the sitemap paths as indexable', () => {
    for (const path of PUBLIC_SEO_PATHS) expect(isPublicSeoPath(path)).toBe(true);
    for (const path of ['/app', '/app/settings', '/login', '/register', '/recover', '/invite/x', '/s/token', '/whatever']) {
      expect(isPublicSeoPath(path)).toBe(false);
      expect(getPageSeo(path, 'en').indexable).toBe(false);
    }
  });

  it('produces different titles, descriptions and keywords per locale', () => {
    const zh = getPageSeo('/', 'zh-CN');
    const en = getPageSeo('/', 'en');
    expect(zh.title).toContain('360笔记');
    expect(en.title).toContain('360note');
    expect(zh.title).not.toBe(en.title);
    expect(zh.description).not.toBe(en.description);
    expect(zh.keywords.length).toBeGreaterThan(3);
    expect(en.keywords.length).toBeGreaterThan(3);
    expect(zh.description.length).toBeGreaterThan(40);
    expect(zh.title.length).toBeLessThan(70);
  });

  it('never claims end-to-end encryption or a subscription on public copy', () => {
    const forbidden = /端到端|end-to-end|E2EE|订阅|subscription/i;
    for (const path of PUBLIC_SEO_PATHS) {
      for (const locale of ['zh-CN', 'en'] as const) {
        const seo = getPageSeo(path, locale);
        expect(`${seo.title} ${seo.description} ${seo.keywords.join(' ')}`).not.toMatch(forbidden);
      }
    }
  });

  it('gives each public page its own title and description', () => {
    const titles = PUBLIC_SEO_PATHS.map((path) => getPageSeo(path, 'zh-CN').title);
    expect(new Set(titles).size).toBe(PUBLIC_SEO_PATHS.length);
    const about = getPageSeo('/about', 'zh-CN');
    expect(about.title).toContain('关于');
    expect(getPageSeo('/privacy', 'en').title).toContain('Privacy');
  });

  it('falls back to the brand copy for private paths without inventing keywords', () => {
    const login = getPageSeo('/login', 'en');
    expect(login.title).toContain('360note');
    expect(login.indexable).toBe(false);
    expect(login.keywords).toEqual([]);
  });
});

describe('buildJsonLd', () => {
  it('returns null for noindex pages', () => {
    expect(buildJsonLd(getPageSeo('/login', 'en'), { origin: 'https://360note.com', locale: 'en' })).toBeNull();
    expect(buildJsonLd(getPageSeo('/app', 'zh-CN'), { origin: 'https://360biji.com', locale: 'zh-CN' })).toBeNull();
  });

  it('emits the right schema type per page with matching URLs', () => {
    const origin = 'https://360biji.com';
    expect(buildJsonLd(getPageSeo('/', 'zh-CN'), { origin, locale: 'zh-CN' })?.['@type']).toBe('WebSite');
    expect(buildJsonLd(getPageSeo('/about', 'zh-CN'), { origin, locale: 'zh-CN' })?.['@type']).toBe('AboutPage');
    expect(buildJsonLd(getPageSeo('/privacy', 'zh-CN'), { origin, locale: 'zh-CN' })?.['@type']).toBe('PrivacyPolicy');
    expect(buildJsonLd(getPageSeo('/terms', 'zh-CN'), { origin, locale: 'zh-CN' })?.['@type']).toBe('TermsOfService');
    const home = buildJsonLd(getPageSeo('/', 'zh-CN'), { origin, locale: 'zh-CN' })!;
    expect(home.url).toBe(`${origin}/`);
    expect(home.inLanguage).toBe('zh-CN');
    expect(home.publisher).toBeTruthy();
  });

  it('serializes safely for inline HTML', () => {
    const serialized = serializeJsonLd({ desc: '</script><script>alert(1)</script>' });
    expect(serialized).not.toContain('</script>');
    expect(serialized).toContain('\\u003c');
  });
});
