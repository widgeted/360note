import { describe, expect, it } from 'vitest';
import { localizeShell, shellSeo } from './seo-shell.js';

const SHELL = `<!doctype html>
<html lang="zh-CN">
  <head>
    <meta charset="UTF-8" />
    <meta name="description" content="seed" />
    <meta property="og:title" content="seed" />
    <meta property="og:description" content="seed" />
    <meta property="og:url" content="seed" />
    <meta name="twitter:title" content="seed" />
    <meta name="twitter:description" content="seed" />
    <meta name="apple-mobile-web-app-title" content="seed" />
    <title>360note · 360笔记</title>
    <link rel="manifest" href="/manifest.webmanifest">
  </head>
  <body><div id="root"></div></body>
</html>`;

function head(url: string, host: string): string {
  return localizeShell(SHELL, url, host);
}

describe('server-rendered SEO head', () => {
  it('serves Chinese metadata and JSON-LD on the zh domain', () => {
    const html = head('/', '360biji.com');
    expect(html).toMatch(/<html lang="zh-CN"/);
    expect(html).toContain('<title>360笔记');
    expect(html).toContain('name="robots" content="index, follow"');
    expect(html).toContain('name="keywords"');
    expect(html).toContain('<link rel="canonical" data-nh-seo="true" href="https://360biji.com/" />');
    expect(html).toContain('hreflang="en" href="https://360note.com/"');
    expect(html).toContain('hreflang="x-default" href="https://360note.com/"');
    expect(html).toContain('property="og:locale" content="zh_CN"');
    expect(html).toContain('manifest-zh.webmanifest');
    expect(html).not.toContain('manifest.webmanifest"');
    expect(html).toContain('type="application/ld+json"');
    expect(html).toContain('"@type":"WebSite"');
  });

  it('serves English metadata on the en domain', () => {
    const html = head('/', '360note.com');
    expect(html).toMatch(/<html lang="en"/);
    expect(html).toContain('<title>360note');
    expect(html).toContain('hreflang="zh-CN" href="https://360biji.com/"');
    expect(html).toContain('content="en_US"');
    expect(html).toContain('manifest-en.webmanifest');
  });

  it('gives each public page its own title and description', () => {
    const about = head('/about', '360biji.com');
    expect(about).toContain('<title>关于 360笔记');
    expect(about).toContain('href="https://360biji.com/about"');
    expect(about).toContain('"@type":"AboutPage"');

    const terms = head('/terms', '360note.com');
    expect(terms).toContain('<title>Terms of Service');
    expect(terms).toContain('"@type":"TermsOfService"');
    expect(terms).toContain('href="https://360note.com/terms"');
  });

  it('noindexes private paths and emits no canonical, hreflang, keywords or JSON-LD', () => {
    for (const path of ['/login', '/register', '/recover', '/app', '/app/settings/account', '/invite/tok', '/s/tok', '/nope']) {
      const html = head(path, '360note.com');
      expect(html, path).toContain('name="robots" content="noindex, nofollow"');
      expect(html, path).not.toContain('rel="canonical"');
      expect(html, path).not.toContain('hreflang');
      expect(html, path).not.toContain('name="keywords"');
      expect(html, path).not.toContain('application/ld+json');
      expect(html, path).toContain('manifest-en.webmanifest');
    }
  });

  it('keeps the head well-formed (one robots meta, one title, valid script closing)', () => {
    const html = head('/privacy', '360biji.com');
    expect(html.match(/<meta name="robots"/g)?.length).toBe(1);
    expect(html.match(/<title>/g)?.length).toBe(1);
    expect(html.match(/rel="canonical"/g)?.length).toBe(1);
    expect(html.match(/<script type="application\/ld\+json"/g)?.length).toBe(1);
    expect(html).toContain('</script>');
  });

  it('classifies hosts for the noindex response header', () => {
    expect(shellSeo('/app', '360note.com').seo.indexable).toBe(false);
    expect(shellSeo('/s/tok', '360biji.com').seo.indexable).toBe(false);
    expect(shellSeo('/', '360biji.com').seo.indexable).toBe(true);
    expect(shellSeo('/', '360note.com').locale).toBe('en');
    expect(shellSeo('/about', '127.0.0.1').locale).toBe('zh-CN');
  });
});
