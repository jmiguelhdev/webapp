# views

## Overview
Top-level screen views and modal workflows for travels (`TravelsView.tsx`, `TravelDetailModal.tsx`, `TravelFormModal.tsx`, re-exported by `TravelModals.tsx`), fleet management (`FleetView.tsx`), financial/logistics reports (`ReportsView.tsx`), and application/catalog configuration (`ConfigView.tsx`).

## Interface
- `[TravelsView.tsx:TravelsView]`: `React.FC<{ store: StoreSnapshot; onNavigateTab: (tab: 'travels' | 'fleet' | 'reports' | 'config') => void; onToast: (msg: string) => void }>`.
- `[TravelDetailModal.tsx:TravelDetailModal]` (re-exported by `TravelModals.tsx`): `React.FC<{ travelId: number; store: StoreSnapshot; onClose: () => void; onEdit: (travel: Travel) => void; onDeleted: () => void; onToast: (msg: string) => void }>`.
- `[TravelFormModal.tsx:TravelFormModal]` (re-exported by `TravelModals.tsx`): `React.FC<{ travelToEdit?: Travel | null; store: StoreSnapshot; onClose: () => void; onSaved: (travel: Travel) => void; onToast?: (msg: string) => void }>`.
- `[FleetView.tsx:FleetView]`: `React.FC<{ store: StoreSnapshot; onToast: (msg: string) => void }>`.
- `[ReportsView.tsx:ReportsView]`: `React.FC<{ store: StoreSnapshot; onToast: (msg: string) => void }>`.
- `[ConfigView.tsx:ConfigView]`: `React.FC<{ store: StoreSnapshot; onToast: (msg: string) => void }>`.

## Invariants
- `[TravelsView.tsx:alerts]` / `[FleetView.tsx:FleetView]`: Document expiration alerts use a fixed `15`-day threshold via `getExpiringDocumentsAlertList` / `hasTruckExpiringDocuments` / `isTrailerExpiring`.
- `[TravelsView.tsx:handleDuplicate]`: Deep-clones the travel and resets `id` via `generateNumericId()`, `rawDocId: undefined`, `status: 'DRAFT'`, `date` to today's ISO date, `kmOnOrigin` to `(kmOnDestination > 0 ? kmOnDestination : kmOnOrigin)`, `kmOnDestination: 0`, `expenses: []`, `updatedAt: Date.now()`, and `isDirty: true`.
- `[TravelModals.tsx:TravelDetailModal]`: Looks up travel via `store.travels.find((t) => t.id === travelId)` and hides `'Hacienda y Liquidación'` when `travel.isOnlyFreight` is truthy.
- `[TravelModals.tsx:TravelFormModal]`: Enforces `status: 'FLETE'` on save when `form.isOnlyFreight` is true, prevents duplicate catalog producers, recalculates `buy` via `TravelCalculator.applyFullCalculation`, and routes driver rate to `driverPricePerKmDouble` when `trailer.type === 'DOUBLE'` else `driverPricePerKmSimple`.
- `[FleetView.tsx:telemetryPoints]`: Drops entries with `efficiency <= 0`, caps displayed telemetry points to `telemetryPoints.slice(-8)`, and defaults new trucks to `averageEfficiency: 2.85`.
- `[ReportsView.tsx:driverTotals]`: Adds `getFleteCost(t, store.config)` to `thirdParty` only when `t.truck?.isFreightPaid` is truthy.
- `[ReportsView.tsx:simResult]`: Fixes `pesoVivo` to `21500` (`simIsDouble`) or `15500` (`!simIsDouble`), constrains `simRendimiento` to `[45, 65]`, `simMargen` to `[0, 50]`, and `simIIBB` to `[0, 5]`, and guards divisions by `kgCarne > 0`.
- `[ConfigView.tsx:ConfigView]`: `handleSaveFiscal` coerces all `FiscalFormState` strings via `parseFloat(...) || 0`.
- `[ConfigView.tsx:AgentCurrentAccountModal]`: Ignores payment submissions unless `Number(amount) > 0` and computes `balance = totalCharges - totalPayments`.

## Side Effects
- `[TravelsView.tsx:TravelsView]` / `[TravelDetailModal.tsx:TravelDetailModal]` / `[TravelFormModal.tsx:TravelFormModal]`: Mutate persistence via `persistence.saveTravel` / `persistence.deleteTravel`, trigger `WhatsAppShareHelper.openWhatsApp`, generate PDFs via `exportTravelPdf` / `exportProducerLiquidationPdf`, open `PromptDialog` for quick producer creation, and trigger `TerminalHaptics`.
- `[FleetView.tsx:FleetView]`: Mutates persistence via `persistence.saveTruck`/`deleteTruck`, `saveDriver`/`deleteDriver`, `saveTrailer`/`deleteTrailer`, opens `ConfirmDialog` for deletions, opens WhatsApp, exports `exportTruckSheetPdf`, and triggers `TerminalHaptics`.
- `[ReportsView.tsx:ReportsView]`: Generates Excel/PDF exports via `exportFullWorkbookXlsx` and `exportDriverSettlementPdf`, opens WhatsApp via `WhatsAppShareHelper.openWhatsApp`, and triggers `TerminalHaptics`.
- `[ConfigView.tsx:ConfigView]`: Reads/writes `localStorage` (`'iosfletes_sound_haptics'`), exports/imports JSON backups via `persistence.exportBackupJson` / `importBackupJson` and Blob `<a download>`, calls `persistence.saveConfig`, `saveProducer`/`deleteProducer`, `saveAgent`/`deleteAgent`, `saveAgentPayment`/`deleteAgentPayment`, `signInWithGoogle`/`signOutUser`, `setSharedCompanyMode`, `syncAll`, and `clearAllLocalData`, and opens `ConfirmDialog` and `TerminalHaptics`.

## Verification
- Run: `npm run build`
