# services

## Overview
Persistence, offline-first IndexedDB/Firestore synchronization (`persistence.ts`), and PDF/Excel/WhatsApp export services (`exporters.ts`).

## Interface
- `[persistence.ts:auth]`, `[persistence.ts:db]`, `[persistence.ts:localDb]`: Exported Firebase Auth, Firestore, and Dexie `FletesDatabase` instances.
- `[persistence.ts:isDummyDriver]`, `[persistence.ts:isDummyTruck]`, `[persistence.ts:isDummyTrailer]`, `[persistence.ts:isDummyProducer]`, `[persistence.ts:isDummyAgent]`: Seed/dummy entity predicates.
- `[persistence.ts:toNumId]`, `[persistence.ts:normalizeDriver]`, `[persistence.ts:normalizeTrailer]`, `[persistence.ts:normalizeTruck]`, `[persistence.ts:normalizeTravelFromDoc]`, `[persistence.ts:travelToFirestoreDict]`: Document normalization and serialization helpers.
- `[persistence.ts:SyncResult]`, `[persistence.ts:StoreSnapshot]`: Sync and store snapshot interfaces.
- `[persistence.ts:persistence]`: Exported `PersistenceStore` singleton exposing `subscribe`, `getSnapshot`, `loadFromIndexedDB`, `setSharedCompanyMode`, `signInWithGoogle`, `signOutUser`, `saveTravel`, `deleteTravel`, `saveTruck`, `deleteTruck`, `saveDriver`, `deleteDriver`, `saveTrailer`, `deleteTrailer`, `saveProducer`, `deleteProducer`, `saveAgent`, `deleteAgent`, `saveAgentPayment`, `deleteAgentPayment`, `saveConfig`, `syncAll`, `exportBackupJson`, `importBackupJson`, and `clearAllLocalData`.
- `[exporters.ts:WhatsAppShareHelper]`: Exported helper with `openWhatsApp`, `formatDriverWeeklyMessage`, `formatProducerPurchaseMessage`, `formatTravelLiquidationMessage`, `formatTruckDataMessage`, and `formatProducerPaymentDataMessage`.
- `[exporters.ts:exportTravelPdf]`, `[exporters.ts:exportDriverSettlementPdf]`, `[exporters.ts:exportProducerLiquidationPdf]`, `[exporters.ts:exportTruckSheetPdf]`, `[exporters.ts:exportFullWorkbookXlsx]`: Exported PDF and Excel workbook generators.

## Invariants
- `[persistence.ts:FletesDatabase]`: Dexie database name is `'iosfletes_pwa_db'` at version `2` with 10 stores (`travels`, `trucks`, `trailers`, `drivers`, `producers`, `agents`, `agentPayments`, `config`, `pendingDeletes`, `pendingMasterUpserts`).
- `[persistence.ts:PersistenceStore.cooldownMs]`: Sync cooldown is `15_000` ms unless `forceFullSync` or `bypassCooldown` is true.
- `[persistence.ts:PersistenceStore.syncAll]`: Single-flight lock via `isSyncInProgress` returns early on concurrent calls; offline state (`!navigator.onLine`) aborts with `{ ok: false, error: 'Sin conexión a internet.' }`; waits at most `2500` ms for `auth.authStateReady()`.
- `[persistence.ts:PersistenceStore.readWebAppBridgeTravels]`: Excludes travels with `id === 101` or `id === 102`.
- `[persistence.ts:PersistenceStore.saveTruck]` / `[persistence.ts:PersistenceStore.loadFromIndexedDB]`: Rejects dummy entities on save and filters them out on load/sync.
- `[persistence.ts:PersistenceStore.saveTravel]`: Recalculates `travel.buy` via `TravelCalculator.applyFullCalculation` and sets `isDirty: true` and `updatedAt: Date.now()`.
- `[persistence.ts:PersistenceStore.saveConfig]`: Forces `id: 'default'` and `isDirty: false`, matching remote doc `'APP_CONFIG_default'`.
- `[persistence.ts:PersistenceStore.syncAll]`: Flushes `pendingDeletes` (tombstones) and `pendingMasterUpserts` before pulling remote updates; filters deleted IDs during merge; when `!sharedCompanyMode && user`, ignores remote docs with `d.userId && d.userId !== user.uid`; remote travels overwrite local only when `!existing || remote.updatedAt >= existing.updatedAt`; `isDirty` is cleared only for travels whose `updatedAt` matches the uploaded snapshot; advances delta cursors strictly from observed remote `updatedAt` timestamps.
- `[persistence.ts:PersistenceStore.signOutUser]`: When `!sharedCompanyMode`, calls `clearAllLocalData()` to isolate local storage across user sessions.
- `[persistence.ts:PersistenceStore.saveDriver]` / `[persistence.ts:PersistenceStore.saveTrailer]`: Propagates updated driver/trailer objects into referencing `state.trucks` entries.
- `[exporters.ts:WhatsAppShareHelper.openWhatsApp]`: Strips non-digits (`/\\D/g`) from `phoneNumber` and URL-encodes `text`.
- `[exporters.ts:WhatsAppShareHelper.formatDriverWeeklyMessage]` / `[exporters.ts:exportDriverSettlementPdf]`: Includes `getFleteCost(t, config)` in `totalFreightToPay` only when `t.truck?.isFreightPaid` is truthy.
- `[exporters.ts:exportTravelPdf]` / `[exporters.ts:WhatsAppShareHelper.formatTravelLiquidationMessage]`: Omits cattle/hacienda sections when `travel.isOnlyFreight` is truthy.
- `[exporters.ts:exportFullWorkbookXlsx]`: Appends a `'TOTALES'` summary row in `'Viajes y Fletes'`, skips `isOnlyFreight` travels in `'Hacienda y Tropas'`, and neutralizes leading spreadsheet formula characters (`=`, `+`, `-`, `@`, `\t`, `\r`).

## Side Effects
- `[persistence.ts:firebaseApp]` / `[persistence.ts:localDb]` / `[persistence.ts:persistence]`: Module evaluation initializes Firebase App/Auth/Firestore, opens `'iosfletes_pwa_db'` in IndexedDB, reads `localStorage`, registers `window` `'online'`/`'offline'` listeners, and registers `onAuthStateChanged`.
- `[persistence.ts:PersistenceStore]`: Reads/writes `localStorage` (`SHARED_COMPANY_MODE_KEY`, `LAST_MASTER_TS_KEY`, `LAST_TRAVELS_TS_KEY`), reads legacy `'KmpTravelLocalDb'` IndexedDB, performs Dexie `'rw'` transactions, triggers Firebase Auth (`signInWithPopup`/`signInWithRedirect`/`signOut`), and reads/writes/deletes Firestore documents in `travels`, `master_data`, and `proveedores`.
- `[exporters.ts:WhatsAppShareHelper.openWhatsApp]`: Calls `window.open(webUrl, '_blank', 'noopener,noreferrer')` and mutates `window.location.href` if `window.open` returns falsy.
- `[exporters.ts:exportTravelPdf]`, `[exporters.ts:exportDriverSettlementPdf]`, `[exporters.ts:exportProducerLiquidationPdf]`, `[exporters.ts:exportTruckSheetPdf]`, `[exporters.ts:exportFullWorkbookXlsx]`: Generate and trigger browser file downloads via `jsPDF` `doc.save` and `XLSX.writeFile`.

## Verification
- Run: `npm run build`
