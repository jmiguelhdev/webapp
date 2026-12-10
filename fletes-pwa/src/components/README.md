# components

## Overview
Shared reusable UI primitives (`TerminalUI.tsx`) implementing metric cards, status badges, modal sheets, searchable pickers, document expiration alert banners, odometer OCR scanning modals, and toast banners.

## Interface
- `[TerminalUI.tsx:ErrorBoundary]`: React class error boundary wrapping `<App />` with a recoverable reload screen.
- `[TerminalUI.tsx:MetricCard]`: `React.FC<{ title: string; value: string; subtitle?: string; tint?: string }>` (default `tint = 'var(--t-text-primary)'`).
- `[TerminalUI.tsx:StatusBadge]`: `React.FC<{ status: TravelStatus }>`.
- `[TerminalUI.tsx:ModalSheet]`: `React.FC<{ title: string; onClose: () => void; children: React.ReactNode; footer?: React.ReactNode; zIndex?: number }>` (default `zIndex = 100`).
- `[TerminalUI.tsx:SearchablePicker]`: Generic component `<T extends { id: number }>({ label, items, selectedId, onSelect, getTitle, getSubtitle, getSearchTerms, placeholder, allowClear, emptyLabel })`.
- `[TerminalUI.tsx:DocumentAlertBanner]`: `React.FC<{ alerts: DocumentExpirationAlert[]; onNavigateFleet?: () => void }>`.
- `[TerminalUI.tsx:OdometerScanModal]`: `React.FC<{ title: string; onSelectValue: (val: number) => void; onClose: () => void }>`.
- `[TerminalUI.tsx:ConfirmDialog]`: Non-blocking confirmation modal (`open`, `title`, `message`, `confirmLabel`, `cancelLabel`, `destructive`, `onConfirm`, `onCancel`).
- `[TerminalUI.tsx:PromptDialog]`: Non-blocking text input modal (`open`, `title`, `label`, `placeholder`, `initialValue`, `confirmLabel`, `onConfirm`, `onCancel`).
- `[TerminalUI.tsx:NumericInput]`: Controlled numeric text input that formats thousands with `.` and decimals with `,` while preserving cursor position.
- `[TerminalUI.tsx:ToastBanner]`: `React.FC<{ message: string | null }>`.

## Invariants
- `[TerminalUI.tsx:acquireModalLock]` / `[TerminalUI.tsx:releaseModalLock]`: Module-level `activeModalCount` is clamped `>= 0` (`Math.max(0, activeModalCount - 1)`); `'t-modal-open'` is added to `document.body` only when `activeModalCount === 1` and removed only when `activeModalCount === 0` (guarded by `typeof document !== 'undefined'`).
- `[TerminalUI.tsx:StatusBadge]`: Maps `'ACTIVE'` -> `'Activo'`, `'FLETE'` -> `'Solo Flete'`, and falls back to `'Borrador'` for any other `TravelStatus`.
- `[TerminalUI.tsx:ModalSheet]` / `[TerminalUI.tsx:SearchablePicker]`: Portals into `document.body` are guarded by `typeof document !== 'undefined'`; both support `Escape` key dismissal and `aria-labelledby`.
- `[TerminalUI.tsx:SearchablePicker]`: Item type `T` must satisfy `{ id: number }` for selection matching and React keys.
- `[TerminalUI.tsx:DocumentAlertBanner]`: Renders `null` when `alerts.length === 0`; `isUrgent` holds iff at least one alert has `daysRemaining <= 0`.
- `[TerminalUI.tsx:OdometerScanModal]`: Manual input submission invokes `onSelectValue(parsed)` and `onClose()` only when `OdometerOCRScanner.parseNumber(manualText)` is truthy and `> 0`.
- `[TerminalUI.tsx:ToastBanner]`: Renders `null` when `!message`.

## Side Effects
- `[TerminalUI.tsx:acquireModalLock]` / `[TerminalUI.tsx:releaseModalLock]`: Mutates module-level `activeModalCount` and toggles `'t-modal-open'` on `document.body.classList`.
- `[TerminalUI.tsx:ModalSheet]`: Acquires/releases modal lock on mount/unmount via `useEffect`, portals into `document.body`, and triggers `TerminalHaptics.click()`.
- `[TerminalUI.tsx:SearchablePicker]`: Acquires/releases modal lock when `open` changes, portals into `document.body`, calls `setTimeout(..., 50)` to focus `searchInputRef` on non-touch devices, and triggers `TerminalHaptics.click()` / `TerminalHaptics.selection()`.
- `[TerminalUI.tsx:DocumentAlertBanner]`: Invokes `TerminalHaptics.click()` on expand toggle or fleet navigation.
- `[TerminalUI.tsx:OdometerScanModal]`: Calls `URL.createObjectURL(file)` for image preview (revoking previous URLs on replacement and unmount), executes async OCR via `OdometerOCRScanner.scanImageFile(file)`, and invokes `TerminalHaptics.success()` / `TerminalHaptics.error()`.

## Verification
- Run: `npm run build`
