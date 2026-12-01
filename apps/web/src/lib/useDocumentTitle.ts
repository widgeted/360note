import { useEffect } from 'react';
import { useLocation } from 'react-router-dom';
import { buildJsonLd, getPageSeo, serializeJsonLd, type SeoLocale } from '@360note/shared';
import { getLocale, useLocale } from './i18n';

function brand(): string {
  return getLocale() === 'zh-CN' ? '360笔记' : '360note';
}

function siteOrigin(): string {
  const host = window.location.hostname.toLowerCase();
  if (host === '360note.com' || host === 'www.360note.com') return 'https://360note.com';
  if (host === '360biji.com' || host === 'www.360biji.com') return 'https://360biji.com';
  return window.location.origin;
}

function upsertMeta(attribute: 'name' | 'property', key: string, content: string): void {
  let element = document.head.querySelector<HTMLMetaElement>(`meta[${attribute}="${key}"]`);
  if (!element) {
    element = document.createElement('meta');
    element.setAttribute(attribute, key);
    document.head.appendChild(element);
  }
  element.setAttribute('content', content);
}

function resetSeoLinks(): void {
  document.head.querySelectorAll('link[data-nh-seo]').forEach((element) => element.remove());
}

function addLink(rel: string, href: string, hreflang?: string): void {
  const element = document.createElement('link');
  element.rel = rel;
  element.href = href;
  element.dataset.nhSeo = 'true';
  if (hreflang) element.hreflang = hreflang;
  document.head.appendChild(element);
}

function upsertStructuredData(seo: ReturnType<typeof getPageSeo>, locale: SeoLocale): void {
  document.head
    .querySelectorAll(
      'script[type="application/ld+json"][data-nh-seo], script[type="application/ld+json"][data-nh-seo-jsonld]',
    )
    .forEach((element) => element.remove());
  const jsonLd = buildJsonLd(seo, { origin: siteOrigin(), locale });
  if (!jsonLd) return;
  const script = document.createElement('script');
  script.type = 'application/ld+json';
  script.dataset.nhSeoJsonld = 'true';
  script.textContent = serializeJsonLd(jsonLd);
  document.head.appendChild(script);
}

/**
 * Keeps the tab title and public-page SEO metadata in sync with the current
 * surface. Private surfaces are noindex automatically; public landing/about/
 * legal pages get canonical + bilingual hreflang + OG/Twitter metadata.
 */
export function useDocumentTitle(
  title?: string | null,
  options?: { description?: string; noindex?: boolean },
): void {
  const location = useLocation();
  const locale = useLocale();
  const description = options?.description;
  const explicitNoindex = options?.noindex;

  useEffect(() => {
    const pageLocale: SeoLocale = getLocale();
    const seo = getPageSeo(location.pathname, pageLocale);
    const noindex = explicitNoindex ?? !seo.indexable;
    // For indexable pages the shared map is authoritative: the server rendered
    // these exact tags for the first paint, so the client must not shorten them
    // after hydration. Overrides only apply to private/noindex surfaces.
    const sharedMeta = seo.indexable && explicitNoindex !== true;
    const pageTitle = sharedMeta ? seo.title : title ? `${title} — ${brand()}` : seo.title;
    const pageDescription = sharedMeta ? seo.description : description ?? seo.description;
    document.title = pageTitle;

    upsertMeta('name', 'description', pageDescription);
    upsertMeta('name', 'robots', noindex ? 'noindex, nofollow' : 'index, follow');
    upsertMeta('property', 'og:title', pageTitle);
    upsertMeta('property', 'og:description', pageDescription);
    upsertMeta('property', 'og:type', 'website');
    upsertMeta('property', 'og:site_name', brand());
    upsertMeta('name', 'twitter:title', pageTitle);
    upsertMeta('name', 'twitter:description', pageDescription);

    resetSeoLinks();
    document.head
      .querySelectorAll('meta[name="keywords"], meta[property="og:locale"], meta[property="og:locale:alternate"]')
      .forEach((element) => element.remove());
    if (noindex) {
      document.head.querySelectorAll('link[rel="canonical"], link[rel="alternate"][hreflang]').forEach((element) => {
        if (!element.hasAttribute('data-nh-seo')) element.remove();
      });
      upsertStructuredData(seo, pageLocale);
      return;
    }

    const origin = siteOrigin();
    const canonical = `${origin}${seo.path}`;
    if (seo.keywords.length > 0) upsertMeta('name', 'keywords', seo.keywords.join(','));
    addLink('canonical', canonical);
    addLink('alternate', `https://360note.com${seo.path}`, 'en');
    addLink('alternate', `https://360biji.com${seo.path}`, 'zh-CN');
    addLink('alternate', `https://360note.com${seo.path}`, 'x-default');
    upsertMeta('property', 'og:url', canonical);
    upsertMeta('property', 'og:locale', pageLocale === 'zh-CN' ? 'zh_CN' : 'en_US');
    upsertMeta('property', 'og:locale:alternate', pageLocale === 'zh-CN' ? 'en_US' : 'zh_CN');
    upsertMeta('name', 'twitter:card', 'summary_large_image');
    upsertStructuredData(seo, pageLocale);
  }, [title, description, explicitNoindex, location.pathname, locale]);
}
