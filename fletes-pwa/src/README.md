# src

## Overview
Application entry point (`main.tsx`) and root shell (`App.tsx`) for `fletes-pwa`, coordinating tab navigation, store subscription via `useSyncExternalStore`, authentication banner, manual sync triggers, and toast notifications across child feature modules.

## Interface
- `[App.tsx:App]`: Exported `React.FC` root shell component (no props) rendering the header sync badge, `'/'` navigation link, conditional unauthenticated Google sign-in banner, active tab view (`TravelsView` | `FleetView` | `ReportsView` | `ConfigView`), bottom tab bar, and `ToastBanner`.
- `[main.tsx]`: Entry-point module mounting `<App />` into `#root` (no exported symbols).
- `./components/README.md`: Shared UI primitives (`MetricCard`, `StatusBadge`, `ModalSheet`, `SearchablePicker`, `DocumentAlertBanner`, `OdometerScanModal`, `ToastBanner`).
- `./domain/README.md`: Core domain models, calculation helpers, fuel efficiency telemetry, and odometer OCR parsing.
- `./services/README.md`: Offline-first IndexedDB/Firestore persistence (`persistence`) and PDF/XLSX/WhatsApp exporters.
- `./utils/README.md`: Formatting (`Formatters`), CBU/CVU decoding (`CBUHelper`), and haptic/audio feedback (`TerminalHaptics`).
- `./views/README.md`: Screen views (`TravelsView`, `FleetView`, `ReportsView`, `ConfigView`) and travel modals (`TravelDetailModal`, `TravelFormModal`).

## Invariants
- `[main.tsx:rootEl]`: React root creation and rendering execute only when `document.getElementById('root')` returns a truthy element.
- `[App.tsx:App]`: External store state is synchronized via `useSyncExternalStore(persistence.subscribe, persistence.getSnapshot)`; initial `activeTab` is `'travels'` and initial `toastMsg` is `null`.
- `[App.tsx:TAB_TITLES]`: Every `AppTab` value (`'travels' | 'fleet' | 'reports' | 'config'`) maps exhaustively to a header title rendered in `<h1>`.
- `[App.tsx:syncConfig]`: Sync badge styling and label are determined by `store.syncStatus` (`'synced'`, `'pending'`, `'offline'`, or fallback error); when `'pending'`, label distinguishes `store.isSyncing` (`'Sincronizando...'` vs `'Pendiente'`).
- `[App.tsx:App]`: The `'Modo Local'` Google sign-in card is rendered only when `!store.authLoading && !store.user`.
- `[App.tsx:App]`: Exactly one view component is rendered at a time according to `activeTab`; `TravelsView` receives `onNavigateTab={setActiveTab}` and all four views receive `store` and `onToast={showToast}`.
- `[App.tsx:App]`: When manual `syncAll` returns `!res.ok && !store.user`, `activeTab` transitions to `'config'`.

## Side Effects
- `[main.tsx:terminal.css]`: Imports `./styles/terminal.css` at module load time.
- `[main.tsx:createRoot]`: Queries `#root` and mounts `<React.StrictMode><App /></React.StrictMode>` via `createRoot(rootEl).render(...)`.
- `[App.tsx:App]`: `useEffect` registers a `2800` ms `setTimeout` when `toastMsg` is truthy to reset `toastMsg` to `null` (with `clearTimeout` cleanup).
- `[App.tsx:App]`: Header sync badge click invokes `TerminalHaptics.click()`, calls `persistence.syncAll({ forceFullSync: true, bypassCooldown: true })`, and triggers `TerminalHaptics.success()`/`warning()` plus toast/tab updates.
- `[App.tsx:App]`: `'Volver al Panel'` anchor (`<a href='/'>`) click invokes `TerminalHaptics.click()` and navigates to `'/'`.
- `[App.tsx:App]`: `'Iniciar Sesión Google'` button click invokes `TerminalHaptics.click()`, awaits `persistence.signInWithGoogle()`, and triggers `TerminalHaptics.success()`/`error()` plus toast updates.
- `[App.tsx:App]`: Bottom tab bar clicks invoke `TerminalHaptics.selection()` and update `activeTab`.

## Verification
- Run: `npm run build`
