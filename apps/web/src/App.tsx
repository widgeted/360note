import { lazy, Suspense, useEffect, type ReactNode } from 'react';
import { useNavigate } from 'react-router-dom';
import { Navigate, Route, Routes, useLocation } from 'react-router-dom';
import { useAuthStore } from './stores/auth';
import { useAppStore } from './stores/app';
import { ToastViewport } from './components/Toasts';
import { ImageLightbox } from './components/ImageLightbox';
import { PwaUpdatePrompt } from './components/PwaUpdatePrompt';
import { LogoLockup } from './components/Logo';
import { getLocale } from './lib/i18n';
import { requestPersistentStorage } from './lib/offline';
const LandingPage = lazy(() => import('./pages/LandingPage'));
const LoginPage = lazy(() => import('./pages/LoginPage'));
const RegisterPage = lazy(() => import('./pages/RegisterPage'));
const RecoverPage = lazy(() => import('./pages/RecoverPage'));
const SharePage = lazy(() => import('./pages/SharePage'));
const InvitePage = lazy(() => import('./pages/InvitePage'));
const LegalPage = lazy(() => import('./pages/LegalPage'));
const AboutPage = lazy(() => import('./pages/AboutPage'));
const NotFoundPage = lazy(() => import('./pages/NotFoundPage'));
const AppPage = lazy(() => import('./pages/AppPage'));
const ClipPage = lazy(() => import('./pages/ClipPage'));

function Splash() {
  return (
    <div
      style={{
        minHeight: '100dvh',
        display: 'grid',
        placeItems: 'center',
        background: 'var(--paper-100)',
        color: 'var(--text-secondary)',
      }}
    >
      <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 18 }}>
        <LogoLockup />
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13 }}>
          <span className="spinner" />
          {getLocale() === 'zh-CN' ? '正在加载 360笔记…' : 'Loading 360note…'}
        </div>
      </div>
    </div>
  );
}

function SearchShortcut() {
  const navigate = useNavigate();
  useEffect(() => {
    navigate('/app', { replace: true });
    const timer = window.setTimeout(() => window.dispatchEvent(new Event('nh:focus-search')), 450);
    return () => window.clearTimeout(timer);
  }, [navigate]);
  return <Splash />;
}

function Protected({ children }: { children: ReactNode }) {
  const status = useAuthStore((state) => state.status);
  const location = useLocation();
  if (status === 'loading') return <Splash />;
  if (status === 'anonymous') {
    const next = `${location.pathname}${location.search}`;
    return <Navigate to={`/login?next=${encodeURIComponent(next)}`} replace />;
  }
  return <>{children}</>;
}

function HomeRoute() {
  const status = useAuthStore((state) => state.status);
  if (status === 'loading') return <Splash />;
  if (status === 'authenticated') return <Navigate to="/app" replace />;
  return <LandingPage />;
}

export default function App() {
  const status = useAuthStore((state) => state.status);
  const bootstrap = useAuthStore((state) => state.bootstrap);
  const location = useLocation();

  useEffect(() => {
    void bootstrap();
  }, [bootstrap]);

  useEffect(() => {
    void requestPersistentStorage();
  }, []);

  useEffect(() => {
    const onOnline = () => {
      useAppStore.getState().setOffline(false);
      void useAppStore.getState().flushOutbox();
    };
    const onOffline = () => useAppStore.getState().setOffline(true);
    let confirming = false;
    const onUnauthorized = () => {
      if (confirming) return;
      confirming = true;
      // A single 401 is not proof that the session is gone: it can be a
      // transient backend/pool failure. Confirm with the auth endpoint before
      // destroying the cached session, otherwise an editing session is lost.
      void fetch('/api/auth/me', { credentials: 'same-origin', cache: 'no-store' })
        .then((response) => {
          if (response.status === 401) {
            // Confirmed: the session really is gone. Keep local drafts and
            // queued edits so signing back in restores the work in progress.
            useAuthStore.getState().expireSession();
          }
        })
        .catch(() => {
          /* network/5xx: keep the cached session and let the next request retry */
        })
        .finally(() => {
          confirming = false;
        });
    };
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    window.addEventListener('nh:unauthorized', onUnauthorized);
    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
      window.removeEventListener('nh:unauthorized', onUnauthorized);
    };
  }, []);

  useEffect(() => {
    if (location.pathname.startsWith('/app/note/')) return;
    const frame = window.requestAnimationFrame(() => {
      if (location.pathname.startsWith('/app/settings')) {
        document.querySelector<HTMLElement>('.settings-content')?.scrollTo({ top: 0 });
      }
      window.scrollTo({ top: 0 });
    });
    return () => window.cancelAnimationFrame(frame);
  }, [location.pathname]);

  useEffect(() => {
    const refresh = () => {
      if (document.visibilityState === 'hidden') return;
      const state = useAppStore.getState();
      if (!state.workspaceId) return;
      void state.refreshList({ silent: true });
      void state.refreshFolders();
      void state.refreshTags();
      if (state.pendingCount || state.failedOutboxCount) void state.flushOutbox();
    };
    const onVisibility = () => {
      if (document.visibilityState === 'visible') refresh();
    };
    window.addEventListener('focus', refresh);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      window.removeEventListener('focus', refresh);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, []);

  return (
    <>
      <Suspense fallback={<Splash />}>
      <Routes>
        <Route path="/" element={<HomeRoute />} />
        <Route path="/login" element={status === 'authenticated' ? <Navigate to="/app" replace /> : <LoginPage />} />
        <Route path="/register" element={status === 'authenticated' ? <Navigate to="/app" replace /> : <RegisterPage />} />
        <Route path="/recover" element={<RecoverPage />} />
        <Route path="/invite/:token" element={<InvitePage />} />
        <Route path="/s/:token" element={<SharePage />} />
        <Route path="/privacy" element={<LegalPage kind="privacy" />} />
        <Route path="/terms" element={<LegalPage kind="terms" />} />
        <Route path="/about" element={<AboutPage />} />
        <Route path="/about.html" element={<Navigate to="/about" replace />} />
        <Route path="/clip" element={<Protected><ClipPage /></Protected>} />
        <Route path="/new" element={<Protected><Navigate to="/app/new" replace /></Protected>} />
        <Route path="/search" element={<Protected><SearchShortcut /></Protected>} />
        <Route path="/app/*" element={<Protected><AppPage /></Protected>} />
        <Route path="*" element={<NotFoundPage />} />
      </Routes>
      </Suspense>
      <ToastViewport />
      <PwaUpdatePrompt />
      <ImageLightbox />
    </>
  );
}
