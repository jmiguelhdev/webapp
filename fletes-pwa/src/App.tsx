import React, { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { persistence } from './services/persistence';
import { TerminalHaptics } from './utils/formatters';
import { ToastBanner } from './components/TerminalUI';
import { TravelsView } from './views/TravelsView';
import { FleetView } from './views/FleetView';
import { ReportsView } from './views/ReportsView';
import { ConfigView } from './views/ConfigView';

type AppTab = 'travels' | 'fleet' | 'reports' | 'config';

const TAB_TITLES: Record<AppTab, string> = {
  travels: 'Viajes & Fletes',
  fleet: 'Flota & Choferes',
  reports: 'Reportes & Liquidación',
  config: 'Ajustes de Operación',
};

export const App: React.FC = () => {
  const store = useSyncExternalStore(persistence.subscribe, persistence.getSnapshot);
  const [activeTab, setActiveTab] = useState<AppTab>('travels');
  const [toastMsg, setToastMsg] = useState<string | null>(null);
  const [waitingWorker, setWaitingWorker] = useState<ServiceWorker | null>(null);
  const reloadingRef = useRef(false);

  useEffect(() => {
    if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return;
    let active = true;
    let regRef: ServiceWorkerRegistration | null = null;
    let onUpdateFound: (() => void) | null = null;

    const onControllerChange = () => {
      if (reloadingRef.current) return;
      reloadingRef.current = true;
      window.location.reload();
    };
    navigator.serviceWorker.addEventListener('controllerchange', onControllerChange);

    void navigator.serviceWorker.getRegistration('/fletes/').then((reg) => {
      if (!active || !reg) return;
      regRef = reg;
      if (reg.waiting) {
        setWaitingWorker(reg.waiting);
      }
      onUpdateFound = () => {
        const installing = reg.installing;
        if (!installing) return;
        installing.addEventListener('statechange', () => {
          if (
            installing.state === 'installed' &&
            navigator.serviceWorker.controller &&
            active
          ) {
            setWaitingWorker(reg.waiting || installing);
          }
        });
      };
      reg.addEventListener('updatefound', onUpdateFound);
    });

    const onVisibility = () => {
      if (document.visibilityState === 'visible' && regRef) {
        void regRef.update().catch(() => undefined);
      }
    };
    document.addEventListener('visibilitychange', onVisibility);

    return () => {
      active = false;
      navigator.serviceWorker.removeEventListener('controllerchange', onControllerChange);
      document.removeEventListener('visibilitychange', onVisibility);
      if (regRef && onUpdateFound) {
        regRef.removeEventListener('updatefound', onUpdateFound);
      }
    };
  }, []);

  const showToast = useCallback((msg: string) => {
    setToastMsg(msg);
  }, []);

  useEffect(() => {
    if (!toastMsg) return;
    const timer = setTimeout(() => setToastMsg(null), 2800);
    return () => clearTimeout(timer);
  }, [toastMsg]);

  const syncConfig =
    store.syncStatus === 'synced'
      ? {
          bg: 'var(--t-emerald-bg)',
          color: 'var(--t-emerald-text)',
          border: 'var(--t-emerald-border)',
          dot: '#10b981',
          label: 'Sincronizado',
        }
      : store.syncStatus === 'pending'
      ? {
          bg: 'var(--t-amber-bg)',
          color: 'var(--t-amber-text)',
          border: 'var(--t-amber-border)',
          dot: '#f59e0b',
          label: store.isSyncing ? 'Sincronizando...' : 'Pendiente',
        }
      : store.syncStatus === 'offline'
      ? {
          bg: 'rgba(255, 255, 255, 0.04)',
          color: 'var(--t-text-secondary)',
          border: 'var(--t-border)',
          dot: '#71717a',
          label: 'Offline',
        }
      : {
          bg: 'var(--t-rose-bg)',
          color: 'var(--t-rose-text)',
          border: 'var(--t-rose-border)',
          dot: '#f43f5e',
          label: 'Error Sync',
        };

  return (
    <div className="app-shell">
      {/* Top Header */}
      <header className="terminal-header">
        <div className="terminal-header-title">
          <img src="/fletes/piola-emblem.png" alt="IosFletes" className="terminal-logo-img" />
          <h1>{TAB_TITLES[activeTab]}</h1>
        </div>

        <div className="terminal-header-actions">
          <button
            type="button"
            className="t-badge tabular-nums"
            style={{
              background: syncConfig.bg,
              color: syncConfig.color,
              borderColor: syncConfig.border,
              cursor: 'pointer',
              padding: '4px 10px',
            }}
            title="Tocar para sincronizar cambios recientes con Firestore (delta)"
            onClick={() => {
              TerminalHaptics.click();
              void persistence
                .syncAll({ forceFullSync: false, bypassCooldown: true })
                .then((res) => {
                  if (res.ok) {
                    TerminalHaptics.success();
                    showToast(
                      `Sincronizado: ${res.travelsCount} viajes, ${res.trucksCount} camiones.`
                    );
                  } else {
                    TerminalHaptics.warning();
                    if (!persistence.getSnapshot().user) setActiveTab('config');
                    showToast(res.error || 'Error al sincronizar con Firestore.');
                  }
                })
                .catch((err) => {
                  TerminalHaptics.error();
                  showToast(err instanceof Error ? err.message : 'Error al sincronizar.');
                });
            }}
          >
            <span className="sync-dot" style={{ background: syncConfig.dot }} />
            <span>{syncConfig.label}</span>
          </button>

          <a
            href="/"
            className="t-btn t-btn-muted t-btn-sm"
            title="Volver al Panel Principal Frigorífico Pampa"
            onClick={() => TerminalHaptics.click()}
          >
            <span>Volver al Panel</span>
          </a>
        </div>
      </header>

      {/* Main Content Area */}
      <main className="terminal-main">
        {waitingWorker && (
          <div
            className="t-card t-row-between"
            role="status"
            style={{
              borderColor: 'var(--t-emerald-border)',
              background: 'var(--t-emerald-bg)',
              flexWrap: 'wrap',
              gap: 10,
              padding: '10px 14px',
            }}
          >
            <div style={{ fontSize: '0.82rem', color: 'var(--t-emerald-text)', fontWeight: 500 }}>
              Nueva versión del servidor disponible.
            </div>
            <button
              type="button"
              className="t-btn t-btn-green t-btn-filled t-btn-sm"
              onClick={() => {
                TerminalHaptics.click();
                waitingWorker.postMessage({ type: 'SKIP_WAITING' });
              }}
            >
              Actualizar ahora
            </button>
          </div>
        )}

        {!store.authLoading && !store.user && (
          <div
            className="t-card t-row-between"
            style={{
              borderColor: 'rgba(99, 102, 241, 0.25)',
              background: 'rgba(99, 102, 241, 0.06)',
              flexWrap: 'wrap',
              gap: 12,
              padding: '12px 16px',
            }}
          >
            <div style={{ fontSize: '0.82rem', display: 'flex', alignItems: 'center', gap: 8 }}>
              <span
                className="t-badge"
                style={{
                  background: 'var(--t-indigo-bg)',
                  color: 'var(--t-indigo-text)',
                  borderColor: 'var(--t-indigo-border)',
                }}
              >
                Modo Local
              </span>
              <span style={{ color: 'var(--t-text-secondary)' }}>
                Iniciá sesión para descargar y sincronizar viajes en tiempo real.
              </span>
            </div>
            <button
              type="button"
              className="t-btn t-btn-filled t-btn-sm"
              onClick={async () => {
                TerminalHaptics.click();
                try {
                  await persistence.signInWithGoogle();
                  TerminalHaptics.success();
                  showToast('Sesión iniciada con Google.');
                } catch (err) {
                  TerminalHaptics.error();
                  showToast(err instanceof Error ? err.message : 'Error de autenticación');
                }
              }}
            >
              Iniciar Sesión Google
            </button>
          </div>
        )}

        {activeTab === 'travels' && (
          <TravelsView store={store} onNavigateTab={setActiveTab} onToast={showToast} />
        )}
        {activeTab === 'fleet' && <FleetView store={store} onToast={showToast} />}
        {activeTab === 'reports' && <ReportsView store={store} onToast={showToast} />}
        {activeTab === 'config' && <ConfigView store={store} onToast={showToast} />}
      </main>

      {/* Modern Minimal Bottom TabBar */}
      <nav className="terminal-tabbar" aria-label="Navegación principal">
        <div className="terminal-tabbar-inner">
          {(
            [
              [
                'travels',
                'Viajes',
                <svg key="i-travels" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M14 18V6a2 2 0 0 0-2-2H4a2 2 0 0 0-2 2v11a1 1 0 0 0 1 1h2" />
                  <path d="M15 18H9" />
                  <path d="M19 18h2a1 1 0 0 0 1-1v-3.65a1 1 0 0 0-.22-.624l-3.48-4.35A1 1 0 0 0 17.52 8H14" />
                  <circle cx="17" cy="18" r="2" />
                  <circle cx="7" cy="18" r="2" />
                </svg>,
              ],
              [
                'fleet',
                'Flota',
                <svg key="i-fleet" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M3 22V6a2 2 0 0 1 2-2h6a2 2 0 0 1 2 2v16" />
                  <path d="M13 10h2a2 2 0 0 1 2 2v5a2 2 0 0 0 4 0V9.5a2 2 0 0 0-.59-1.41L18 5.5" />
                  <path d="M2 22h12" />
                  <path d="M6 8h4" />
                </svg>,
              ],
              [
                'reports',
                'Reportes',
                <svg key="i-reports" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M3 3v18h18" />
                  <path d="M7 16v-5" />
                  <path d="M12 16V8" />
                  <path d="M17 16v-8" />
                </svg>,
              ],
              [
                'config',
                'Ajustes',
                <svg key="i-config" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <circle cx="12" cy="12" r="3" />
                  <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
                </svg>,
              ],
            ] as Array<[AppTab, string, React.ReactNode]>
          ).map(([tabId, label, icon]) => (
            <button
              key={tabId}
              type="button"
              className={`tab-btn ${activeTab === tabId ? 'active' : ''}`}
              onClick={() => {
                TerminalHaptics.selection();
                setActiveTab(tabId);
              }}
            >
              <span className="tab-icon">{icon}</span>
              <span className="tab-label">{label}</span>
            </button>
          ))}
        </div>
      </nav>

      <ToastBanner message={toastMsg} />
    </div>
  );
};
