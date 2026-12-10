# Análisis Crítico, Arquitectura y Guía Operativa — `fletes-pwa` (`IosFletes`)

> **Ubicación:** `webApp/fletes-pwa/`  
> **Ruta pública:** `/fletes/` (servida por `webApp/server.js`, compilada en `webApp/dist/fletes/`)  
> **Stack:** React 19 + TypeScript + Vite 8 + Dexie (IndexedDB) + Firebase Auth/Firestore + jsPDF + SheetJS (`xlsx`) + Tesseract.js (CDN)

---

## 1. Arquitectura General

`fletes-pwa` es una Progressive Web App *offline-first* pensada como port 1:1 del cliente nativo iOS (`IosFletes`) para la gestión de fletes ganaderos, flota, liquidación de choferes, compras de hacienda y rendimiento frigorífico.

```mermaid
flowchart TD
    UI["Vistas React (TravelsView, FleetView, ReportsView, ConfigView)"] --> Store["PersistenceStore (useSyncExternalStore)"]
    UI --> Domain["Motor de Dominio (models.ts, engine.ts)"]
    UI --> Exporters["Exportadores (PDF / XLSX / WhatsApp)"]
    Store --> Dexie["IndexedDB (iosfletes_pwa_db via Dexie)"]
    Store --> Bridge["Legacy Bridge (KmpTravelLocalDb)"]
    Store <--> Firestore["Cloud Firestore (travels, master_data, proveedores)"]
    SW["Service Worker (public/sw.js)"] -.-> UI
```

### Capas del Proyecto

| Capa | Archivos clave | Responsabilidad |
| --- | --- | --- |
| **Shell PWA** | `index.html`, `public/manifest.json`, `public/sw.js`, `vite.config.js` | Registro de Service Worker, caché offline de App Shell y assets con hash, metadatos iOS/Android. |
| **Dominio y Motor** | `src/domain/models.ts`, `src/domain/engine.ts` | Entidades (`Travel`, `Truck`, `Driver`, `Trailer`, `Producer`, `Agent`, `Buy`, `Product`, `AppConfig`), cálculo de fletes, desbaste, achique, impuestos (IVA/Ganancias/MNI), eficiencia de combustible y OCR de odómetro. |
| **Persistencia y Sync** | `src/services/persistence.ts` | Almacén reactivo (`useSyncExternalStore`), base local Dexie (`iosfletes_pwa_db`), bridge de solo lectura con `KmpTravelLocalDb`, sincronización delta por `updatedAt` con Firestore y backup/restore JSON. |
| **Exportadores** | `src/services/exporters.ts` | Generación de remitos/liquidaciones/fichas en PDF (`jsPDF`), libro Excel multi-hoja (`xlsx`) y mensajes formateados para WhatsApp. |
| **UI y Vistas** | `src/App.tsx`, `src/components/TerminalUI.tsx`, `src/views/*`, `src/styles/terminal.css` | Interfaz oscura retro-terminal, modales portaleados, `SearchablePicker`, escáner OCR y 4 pestañas principales (`Viajes`, `Flota`, `Reportes`, `Ajustes`). |

---

## 2. Análisis Crítico: Hallazgos, Correcciones Aplicadas y Roadmap

### A. Dominio y Cálculos (`models.ts`, `engine.ts`, `formatters.ts`, `cbuHelper.ts`)

**Corregido en esta iteración:**
- **Colisiones de ID (`generateNumericId`):** Se agregó un contador monotónico (`lastGeneratedId`) para evitar colisiones en llamadas síncronas dentro del mismo milisegundo (ej. `createProduct()` creando `id` y `taxes.id` en la misma operación).
- **Valores `0` intencionales (`createTravel`, `getFinalCostPerKg`):** Se reemplazó `||` por `??` en tarifas/coeficientes para no pisar configuraciones en `0`.
- **Falsos positivos de factura (`hasProductFacturaWarning`, `hasBuyFacturaWarning`):** Ahora retornan `false` cuando el total de operación es `<= 0`.
- **Categorización de hacienda (`resolveProductCategory`):** Se corrigió el orden de prefijos para que `"todos"` no matchee `"to"` (`TORO`) ni `"varios"` matchee `"va"` (`VACA`).
- **Prorrateo de achique (`TravelCalculator.prorateReduction`):** Ahora limpia `product.reduce = 0` cuando `totalBasis === 0 && totalQuantity === 0`.
- **IVA manual (`TravelCalculator.calculateTaxes`):** Cuando `isIvaManual` es `true` y existe `bill.neto > 0`, se preserva el neto manual en lugar de recalcularlo dividiendo por `config.ivaRate`.
- **Eficiencia de combustible (`TruckEfficiencyCalculator.findPreviousKmOnPump`):** Se corrigió la rama muerta donde se filtraba `t.id !== travel.id` y luego se buscaba `findIndex(t => t.id === travel.id)` (siempre `-1`), usando ordenamiento cronológico con `Formatters.parseDate()`.
- **Validación de fechas (`Formatters.parseDate`):** Se rechazan rollovers de calendario (ej. `31/02/2026`) y se respetan timestamps ISO completos (`yyyy-MM-ddT...`) sin truncar zona horaria; `getDecimalFormatter` valida el rango `[0, 20]`.
- **CVU de 14 dígitos (`CBUHelper`):** `accountNumber()` y `accountDisplay()` ya no truncan CVUs a 13 dígitos.

**Corregido en esta iteración:**
- **Validación BCRA/AFIP (`cbuHelper.ts`):** `isValidCBU` verifica ambos dígitos verificadores (bloque 1 y bloque 2), e `isValidCUIT` verifica el dígito verificador módulo 11 de AFIP.

### B. Persistencia y Sincronización Offline-First (`persistence.ts`)

**Corregido en esta iteración:**
- **Condición de carrera en `isDirty` (`syncAll`, `uploadSingleTravel`):** Se registra un snapshot `uploadedTravelVersions` (`id -> updatedAt`) antes/durante la subida; si el usuario edita un viaje mientras `syncAll` o `uploadSingleTravel` está en vuelo, `isDirty: true` se preserva en lugar de sobrescribirse.
- **IDs de gastos (`normalizeExpense`):** Usa `generateNumericId()` en lugar de `Date.now()`.
- **Cierre de sesión (`signOutUser`):** Limpia también `LAST_PROVEEDORES_TS_KEY`.

**Corregido en esta iteración (Fase Roadmap):**
- **Cola de borrados offline (tombstones) y upserts maestros:** Dexie `version(2)` incorpora `pendingDeletes` y `pendingMasterUpserts`. Las eliminaciones offline/fallidas de viajes o entidades maestras se encolan y se ejecutan en `syncAll()`; los borradores maestros offline (`saveTruck`, `saveDriver`, `saveTrailer`, `saveProducer`, `saveAgent`, `saveAgentPayment`, `saveConfig`) también se sincronizan al reconectar.
- **Aislamiento de sesión en `signOutUser`:** Cuando `sharedCompanyMode === false`, cerrar sesión limpia `localDb` para evitar mezcla entre cuentas.
- **Cursores delta seguros:** `LAST_MASTER_TS_KEY`, `LAST_TRAVELS_TS_KEY` y `LAST_PROVEEDORES_TS_KEY` avanzan usando únicamente el `maxUpdatedAt` observado del servidor (sin usar `syncStartTime` del reloj cliente).
- **Integridad referencial:** `deleteDriver` y `deleteTrailer` limpian referencias en `trucks`.

### C. PWA, Service Worker y Seguridad (`sw.js`, `index.html`, `exporters.ts`)

**Corregido en esta iteración:**
- **Fallbacks offline en `sw.js`:** Cache-first (`/fletes/assets/`) y stale-while-revalidate ahora devuelven `Response.error()` en fallo de red sin caché (evita `TypeError` al pasar `undefined` a `event.respondWith`). Precarga de `APP_SHELL` usa `Promise.allSettled` con log de advertencia. Versión de caché elevada a `iosfletes-pwa-v2`.
- **Zoom accesible (`index.html`):** Se eliminó `maximum-scale=1.0, user-scalable=no` del viewport (WCAG 1.4.4).
- **Seguridad en Excel (`exporters.ts`):** `exportFullWorkbookXlsx` neutraliza inyección de fórmulas (`=`, `+`, `-`, `@`, `\t`, `\r`) en celdas de texto.
- **Resiliencia en PDF (`exporters.ts`):** Se añadió optional chaining en `p.taxes?.bill` y sanitización de nombres de archivo (`/ \ : * ? " < > |`).

**Corregido en esta iteración (Fase Roadmap):**
- **OCR Tesseract offline-aware (`engine.ts`):** `OdometerOCRScanner.scanImageFile()` verifica `window` y `navigator.onLine` para fallar rápido con un mensaje claro cuando no hay red y el motor aún no cargó.
- **Iconos del `manifest.json`:** Separadas las entradas `"purpose": "any"` (`192x192`, `512x512`) y `"purpose": "maskable"` (`512x512`).

**Pendiente (Opcional futuro):**
- Empaquetar `tesseract.js` + `traineddata` localmente si se requiere OCR 100% offline sin CDN.

### D. UI, Accesibilidad y Rendimiento (`TerminalUI.tsx`, `terminal.css`, `App.tsx`, `views/*`)

**Corregido en esta iteración:**
- **ErrorBoundary global:** `main.tsx` envuelve `<App />` con `ErrorBoundary` para evitar pantallas en blanco ante errores de renderizado.
- **Fugas de memoria y timers:** `OdometerScanModal` revoca `URL.createObjectURL` al reemplazar imagen y al desmontar; `SearchablePicker` limpia su `setTimeout` de foco al desmontar.
- **Eventos duplicados y `<input type="file">`:** Se eliminó el doble disparo `onPointerDown` + `onClick` en `SearchablePicker` y `OdometerScanModal`; los inputs de archivo limpian `e.target.value = ''` tras cada selección.
- **Accesibilidad de modales y alertas:** `ModalSheet` y `SearchablePicker` soportan cierre con `Escape` y `aria-labelledby`; `DocumentAlertBanner` es navegable por teclado (`role="button"`, `tabIndex={0}`) y usa clave estable sin índice.
- **Tokens CSS y `dvh`:** Se definieron `--t-indigo`, `--t-emerald`, `--t-rose`, `.t-btn-green`, `.t-pill*`, `safe-area-inset-left/right`, y se corrigió el orden `max-height: 92vh; max-height: 92dvh;` para que `dvh` no sea pisado por `vh`.
- **Estado asíncrono y errores:** `App.tsx` lee `persistence.getSnapshot().user` al resolver `syncAll` y captura rechazos; `ReportsView.tsx` sincroniza `selectedDriverId` y `simIIBB` tras hidratar Dexie; `TravelModals.tsx` captura y notifica errores al guardar o eliminar viajes.

**Corregido en esta iteración (Fase Roadmap):**
- **Modales no bloqueantes (`TerminalUI.tsx`):** Reemplazados todos los `window.confirm` y `window.prompt` en `FleetView.tsx`, `ConfigView.tsx` y `TravelFormModal.tsx` por `ConfirmDialog` y `PromptDialog`.
- **Touch targets (`terminal.css`):** `.t-btn-sm` y `.t-search-clear` escalan a `min-height: 44px` en dispositivos `@media (pointer: coarse)`.
- **Modularización:** `TravelModals.tsx` dividido en `TravelDetailModal.tsx` y `TravelFormModal.tsx` (con re-exportación en `TravelModals.tsx` para compatibilidad).

---

## 3. Reglas de Negocio Clave

- **Distancia:** `max(0, kmOnDestination - kmOnOrigin)`.
- **Flete:** `dist * pricePerKm + arranque` (el arranque aplica únicamente cuando `0 < dist < 300 km`).
- **Desbaste y Kg Limpios:** `kgClean = kg * (1 - roughing / 100)`.
- **Prorrateo de Achique:** Descuenta primero la comisión del comisionista y prorratea el remanente por monto de operación (o por cabezas si la base es `0`), ajustando el último lote para evitar diferencias de redondeo.
- **Eficiencia de Combustible:** Se evalúa entre cargas sucesivas de bomba (`kmOnPump` anterior) con rango normal `[2.4, 3.5] km/L` (`LOW` si `< 2.4`, `HIGH` si `> 3.5`).

---

## 4. Comandos de Desarrollo, Build y Verificación

Ejecutar desde `webApp/`:

```bash
# Desarrollo local de fletes-pwa (puerto 5174, base /fletes/)
npm run dev:fletes

# Build de producción de fletes-pwa -> dist/fletes/
npm run build:fletes

# Build completo (app principal + fletes-pwa)
npm run build

# Tests unitarios de dominio, motor y utilidades de fletes-pwa
npm run test:fletes
```

### Despliegue en Producción (Hostinger VPS)
- **URL:** `https://frigorificopampa.tech/fletes/`
- **Acceso SSH en Mac:** alias `hostinger` (`187.41.99.58`, usuario `root`, clave `~/.ssh/id_ed25519` desbloqueada en `ssh-agent` / macOS Keychain mediante `ssh-add --apple-use-keychain ~/.ssh/id_ed25519`).
- **Procedimiento:** ver [GUIA_ACTUALIZACION_DEPLOY.md](../GUIA_ACTUALIZACION_DEPLOY.md) (`git push origin main` + `ssh hostinger "cd /var/www/webapp && git checkout dist/index.html && git pull origin main && npm install && npm run build && chown -R nobody:nogroup /var/www/webapp && pkill -9 -f lsnode ; systemctl restart lsws"`).
