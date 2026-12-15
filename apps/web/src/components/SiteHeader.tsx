import { Link } from 'react-router-dom';
import { getLocale, setLocale, translate } from '../lib/i18n';
import { LogoLockup } from './Logo';

export function SiteHeader() {
  const zh = getLocale() === 'zh-CN';
  // The two production domains are language-specific; elsewhere switch locale
  // in place. Always keep the current path, query and hash.
  const host = typeof window !== 'undefined' ? window.location.hostname.toLowerCase() : '';
  const productionDomain = host === '360note.com' || host === 'www.360note.com' || host === '360biji.com' || host === 'www.360biji.com';
  const suffix = typeof window !== 'undefined' ? `${window.location.pathname}${window.location.search}${window.location.hash}` : '/';
  const langHref = zh ? `https://360note.com${suffix}` : `https://360biji.com${suffix}`;
  const switchLang = () => setLocale(zh ? 'en' : 'zh-CN');
  return (
    <header className="landing-nav">
      <div className="landing-nav-inner">
        <Link to="/" className="landing-brand" aria-label={zh ? '360笔记' : '360note'}>
          <LogoLockup />
        </Link>
        <nav className="landing-links" aria-label={zh ? '主导航' : 'Main navigation'}>
          <a href="/#features">{translate('功能')}</a>
          <a href="/#security">{translate('安全')}</a>
          <Link to="/about">{translate('关于')}</Link>
        </nav>
        <div className="landing-actions">
          {productionDomain ? (
            <a className="landing-lang" href={langHref}>{zh ? 'English' : '中文'}</a>
          ) : (
            <button type="button" className="landing-lang" onClick={switchLang}>{zh ? 'English' : '中文'}</button>
          )}
          <Link className="btn btn-ghost btn-sm landing-login" to="/login">{translate('登录')}</Link>
          <Link className="btn btn-primary btn-sm" to="/register">{translate('免费开始')}</Link>
        </div>
      </div>
    </header>
  );
}
