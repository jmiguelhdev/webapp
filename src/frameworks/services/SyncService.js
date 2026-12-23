// src/frameworks/services/SyncService.js
import {
  collection,
  doc,
  getDoc,
  getDocs,
  limit,
  orderBy,
  query,
  startAfter,
  where
} from 'firebase/firestore';
import { db } from '../../firebase.js';
import { localDb } from '../db/localDb.js';
import {
  ACTIVE_BOOTSTRAP_STATUSES,
  AUTO_SYNC_INTERVAL_MS,
  CONFIG_CACHE_FRESHNESS_MS,
  FAENA_BOOTSTRAP_DISPATCHED_DAYS,
  FAENA_PAGE_SIZE,
  FAENA_UI_FRESHNESS_MS,
  FOCUS_SYNC_COOLDOWN_MS,
  RECENT_DISPATCH_BOOTSTRAP_STATUSES,
  computeBootstrapCursor,
  computeSafePageCursor,
  isCacheFresh,
  normalizeEpochMs,
  parseTtlPoliciesFromFirestore
} from '../../domain/utils/faenaSyncHelpers.js';
import {
  describeFirebaseError,
  formatCompactFirebaseError,
  isFirebaseQuotaOrPermissionError
} from '../../domain/utils/firebaseErrorFormatter.js';

const QUOTA_BACKOFF_MS = 15 * 60 * 1000; // 15 min de pausa automática si Spark bloquea lecturas
const MODULE_SYNC_FRESHNESS_MS = 5 * 60 * 1000; // 5 min entre deltas por módulo
const FISCAL_SYNC_FRESHNESS_MS = 10 * 60 * 1000; // 10 min entre deltas de comprobantes ARCA

let syncIntervalId = null;
let syncAllInFlight = null;
let faenaSyncInFlight = null;
const moduleSyncInFlight = new Map();
let quotaBackoffUntil = 0;
let lastFocusSyncTriggerAt = 0;
let boundFocusHandler = null;
let boundVisibilityHandler = null;
let activeViewProvider = null;
let faenaAccessProvider = null;

function hasFaenaAccess() {
  if (typeof faenaAccessProvider !== 'function') return true;
  try {
    return Boolean(faenaAccessProvider());
  } catch {
    return false;
  }
}

function isQuotaBackedOff(force = false) {
  return !force && quotaBackoffUntil > Date.now();
}

function recordQuotaBackoffIfNeeded(error) {
  if (isFirebaseQuotaOrPermissionError(error)) {
    quotaBackoffUntil = Date.now() + QUOTA_BACKOFF_MS;
    return true;
  }
  return false;
}

async function getMetadata(key) {
  try {
    return (await localDb.sync_metadata.get(key)) || null;
  } catch (e) {
    console.warn(`[SyncService] No se pudo leer sync_metadata[${key}]:`, e);
    return null;
  }
}

async function setMetadata(key, patch) {
  try {
    const existing = (await localDb.sync_metadata.get(key)) || { key, lastSyncAt: 0, lastCheckedAt: 0 };
    await localDb.sync_metadata.put({
      ...existing,
      ...patch,
      key,
      updatedAt: Date.now()
    });
  } catch (e) {
    console.warn(`[SyncService] No se pudo guardar sync_metadata[${key}]:`, e);
  }
}

async function getLegacyLastSyncTime() {
  try {
    const logs = await localDb.sync_logs.where('status').equals('SUCCESS').sortBy('timestamp');
    return logs.length > 0 ? logs[logs.length - 1].timestamp : 0;
  } catch {
    return 0;
  }
}

/**
 * Resuelve el cursor persistente de una colección.
 * Si la app acaba de migrar de Dexie v5 -> v6 y ya existen registros locales + log previo,
 * inicializa el cursor desde el último sync para evitar un full-scan innecesario.
 */
async function resolveCollectionCursor(key, localCountFn, localMaxUpdatedAtFn) {
  const meta = await getMetadata(key);
  if (meta && meta.lastSyncAt > 0) {
    return meta.lastSyncAt;
  }

  const localCount = typeof localCountFn === 'function' ? await localCountFn() : 0;
  if (localCount > 0) {
    const legacyLast = await getLegacyLastSyncTime();
    const maxLocal = typeof localMaxUpdatedAtFn === 'function' ? await localMaxUpdatedAtFn() : 0;
    const seeded = Math.max(legacyLast, maxLocal);
    if (seeded > 0) {
      await setMetadata(key, { lastSyncAt: seeded, lastCheckedAt: seeded });
      return seeded;
    }
  }
  return 0;
}

/**
 * Pull incremental paginado por bloques de `FAENA_PAGE_SIZE` (300) ordenados por `updatedAt ASC`.
 * Persiste cada página inmediatamente en IndexedDB y avanza el cursor seguro tras cada bloque.
 */
async function pullCollectionIncremental({
  collectionName,
  metadataKey,
  startCursor,
  mapDoc,
  persistBatch,
  pageSize = FAENA_PAGE_SIZE
}) {
  const collRef = collection(db, collectionName);
  let totalFetched = 0;
  let totalPersisted = 0;
  let lastDocSnap = null;
  let currentCursor = startCursor;
  const now = Date.now();

  while (true) {
    const constraints = [
      where('updatedAt', '>', startCursor),
      orderBy('updatedAt', 'asc'),
      limit(pageSize)
    ];
    if (lastDocSnap) {
      constraints.push(startAfter(lastDocSnap));
    }

    const snap = await getDocs(query(collRef, ...constraints));
    if (snap.empty) {
      break;
    }

    totalFetched += snap.docs.length;
    const mapped = [];
    for (const docSnap of snap.docs) {
      const item = mapDoc(docSnap);
      if (item) mapped.push(item);
    }

    if (mapped.length > 0) {
      await persistBatch(mapped);
      totalPersisted += mapped.length;
    }

    const { safeCursor, isFinalPage } = computeSafePageCursor(mapped, currentCursor, pageSize, 'updatedAt');
    if (safeCursor > currentCursor) {
      currentCursor = safeCursor;
      await setMetadata(metadataKey, { lastSyncAt: currentCursor, lastCheckedAt: now });
    }

    if (isFinalPage || snap.docs.length < pageSize) {
      break;
    }
    lastDocSnap = snap.docs[snap.docs.length - 1];
  }

  await setMetadata(metadataKey, {
    lastSyncAt: Math.max(currentCursor, startCursor),
    lastCheckedAt: now
  });

  return { fetched: totalFetched, persisted: totalPersisted, cursor: currentCursor };
}

/**
 * Descarga un documento de configuración liviano con caché persistente de 6 horas en IndexedDB.
 */
async function syncCachedConfigDoc({
  collectionName,
  docId,
  metadataKey,
  configKey,
  extractValue,
  force = false
}) {
  const now = Date.now();
  const meta = await getMetadata(metadataKey);
  if (!force && meta && isCacheFresh(meta.lastCheckedAt, now, CONFIG_CACHE_FRESHNESS_MS)) {
    return { updated: false, skipped: true };
  }

  try {
    const snap = await getDoc(doc(db, collectionName, docId));
    const value = snap.exists() ? extractValue(snap.data() || {}) : extractValue(null);
    await localDb.app_config.put({
      key: configKey,
      value,
      updatedAt: now
    });
    await setMetadata(metadataKey, { lastSyncAt: now, lastCheckedAt: now });
    return { updated: true, skipped: false, value };
  } catch (e) {
    // No cachear fallos transitorios de red/auth para permitir reintento posterior
    console.warn(`[SyncService] Error al sincronizar ${collectionName}/${docId}:`, e);
    return { updated: false, skipped: false, error: e };
  }
}

function mapTravelDoc(docSnap) {
  const dto = docSnap.data();
  const { data: rawData, updatedAt, createdAt, ...topLevelFields } = dto;
  let parsed = {};
  if (rawData && typeof rawData === 'string') {
    try {
      parsed = JSON.parse(rawData);
    } catch (e) {
      console.warn('[SyncService] Error al parsear JSON del viaje:', e);
    }
  }
  return {
    ...topLevelFields,
    ...parsed,
    id: docSnap.id,
    updatedAt: normalizeEpochMs(updatedAt) || normalizeEpochMs(createdAt) || Date.now()
  };
}

function mapFaenaDoc(docSnap) {
  const data = docSnap.data() || {};
  return {
    ...data,
    id: data.id || docSnap.id,
    barcode: data.barcode || null,
    updatedAt: normalizeEpochMs(data.updatedAt) || normalizeEpochMs(data.createdAt) || 0
  };
}

function mapAchuraDoc(docSnap) {
  const data = docSnap.data() || {};
  return {
    ...data,
    id: data.id || docSnap.id,
    tropa: String(data.tropa || ''),
    initialQuantity: Number(data.initialQuantity) || 0,
    availableQuantity: Number(data.availableQuantity) || 0,
    date: normalizeEpochMs(data.date),
    updatedAt: normalizeEpochMs(data.updatedAt) || normalizeEpochMs(data.createdAt) || 0
  };
}

export const SyncService = {
  async getSyncLogs() {
    return localDb.sync_logs.orderBy('timestamp').reverse().limit(50).toArray();
  },

  async clearSyncLogs() {
    // Limpiar solo el historial visual de logs SIN borrar sync_metadata (evita full-scans accidentales)
    await localDb.sync_logs.clear();
  },

  async getLastSyncTime() {
    const meta = await getMetadata('sync_all');
    if (meta && meta.lastCheckedAt > 0) return meta.lastCheckedAt;
    return getLegacyLastSyncTime();
  },

  async getFaenaLastSyncTime() {
    const meta = await getMetadata('faenas_detalle');
    return meta?.lastCheckedAt || meta?.lastSyncAt || 0;
  },

  async getCachedConfig(configKey) {
    try {
      const record = await localDb.app_config.get(configKey);
      return record ? record.value : null;
    } catch {
      return null;
    }
  },

  async setCachedConfig(configKey, metadataKey, value) {
    const now = Date.now();
    try {
      await localDb.app_config.put({ key: configKey, value, updatedAt: now });
      if (metadataKey) {
        await setMetadata(metadataKey, { lastSyncAt: now, lastCheckedAt: now });
      }
    } catch (e) {
      console.warn(`[SyncService] No se pudo actualizar caché local app_config[${configKey}]:`, e);
    }
  },

  /**
   * Sincroniza `config/camaras`, `config/prices` y `system_config/ttl_policies` con caché de 6h.
   */
  async syncFaenaConfigs({ force = false } = {}) {
    const [camarasRes, pricesRes, ttlRes] = await Promise.all([
      syncCachedConfigDoc({
        collectionName: 'config',
        docId: 'camaras',
        metadataKey: 'config_camaras',
        configKey: 'camaras',
        extractValue: (data) => (data && Array.isArray(data.list) ? data.list : []),
        force
      }),
      syncCachedConfigDoc({
        collectionName: 'config',
        docId: 'prices',
        metadataKey: 'config_prices',
        configKey: 'prices',
        extractValue: (data) => {
          if (!data) return {};
          const raw = data.prices && typeof data.prices === 'object' ? data.prices : data;
          const cleaned = {};
          for (const [k, v] of Object.entries(raw)) {
            if (k === 'updatedAt' || k === 'updatedBy') continue;
            if (typeof v === 'number' || typeof v === 'string') cleaned[k] = Number(v) || 0;
          }
          return cleaned;
        },
        force
      }),
      syncCachedConfigDoc({
        collectionName: 'system_config',
        docId: 'ttl_policies',
        metadataKey: 'ttl_policies',
        configKey: 'ttl_policies',
        extractValue: (data) => parseTtlPoliciesFromFirestore(data),
        force
      })
    ]);

    return {
      camarasUpdated: camarasRes.updated,
      pricesUpdated: pricesRes.updated,
      ttlUpdated: ttlRes.updated
    };
  },

  setFaenaAccessChecker(checkerFn) {
    faenaAccessProvider = typeof checkerFn === 'function' ? checkerFn : null;
  },

  /**
   * Sincronización optimizada de `faenas_detalle`:
   * - Bootstrap acotado (cursor === 0): únicamente `AVAILABLE`/`DRAFT` + despachos (`DISPATCHED`/`RECEIVED`)
   *   de los últimos 15 días (nunca descarga `CONSUMED` ni historial antiguo).
   * - Incremental (cursor > 0): bloques de 300 ordenados por `updatedAt ASC` avanzando cursor por página.
   */
  async syncFaenasDetalle() {
    const now = Date.now();
    const cursor = await resolveCollectionCursor(
      'faenas_detalle',
      () => localDb.faenas_detalle.count(),
      async () => {
        const latest = await localDb.faenas_detalle.orderBy('updatedAt').last();
        return normalizeEpochMs(latest?.updatedAt);
      }
    );

    if (cursor <= 0) {
      const faenasColl = collection(db, 'faenas_detalle');
      const dispatchCutoff = now - FAENA_BOOTSTRAP_DISPATCHED_DAYS * 86_400_000;

      const activeSnap = await getDocs(
        query(faenasColl, where('status', 'in', [...ACTIVE_BOOTSTRAP_STATUSES]))
      );
      const activeDocs = activeSnap.docs.map(mapFaenaDoc);

      let recentDispatchedDocs = [];
      try {
        const recentSnap = await getDocs(
          query(
            faenasColl,
            where('status', 'in', [...RECENT_DISPATCH_BOOTSTRAP_STATUSES]),
            where('dispatchDate', '>=', dispatchCutoff)
          )
        );
        recentDispatchedDocs = recentSnap.docs.map(mapFaenaDoc);
      } catch (indexErr) {
        // Fallback seguro SOLO si falta el índice compuesto (failed-precondition);
        // nunca duplicar lecturas ante errores de cuota Spark o permisos.
        if (indexErr?.code === 'failed-precondition' || /requires\s+an\s+index/i.test(indexErr?.message || '')) {
          console.warn('[SyncService] Fallback en bootstrap de despachos recientes (sin índice compuesto):', indexErr?.message || indexErr);
          const fallbackSnap = await getDocs(
            query(faenasColl, where('dispatchDate', '>=', dispatchCutoff))
          );
          recentDispatchedDocs = fallbackSnap.docs
            .map(mapFaenaDoc)
            .filter(item => RECENT_DISPATCH_BOOTSTRAP_STATUSES.includes(item.status));
        } else {
          throw indexErr;
        }
      }

      const dedupMap = new Map();
      for (const item of [...activeDocs, ...recentDispatchedDocs]) {
        dedupMap.set(item.id, item);
      }
      const combined = Array.from(dedupMap.values());
      if (combined.length > 0) {
        await localDb.faenas_detalle.bulkPut(combined);
      }

      const newCursor = computeBootstrapCursor(combined, now, 'updatedAt');
      await setMetadata('faenas_detalle', { lastSyncAt: newCursor, lastCheckedAt: now });
      console.log(
        `[SyncService] Bootstrap faenas_detalle OK: ${combined.length} docs (activas=${activeDocs.length}, despachos 15d=${recentDispatchedDocs.length}).`
      );
      return { count: combined.length, mode: 'bootstrap' };
    }

    const res = await pullCollectionIncremental({
      collectionName: 'faenas_detalle',
      metadataKey: 'faenas_detalle',
      startCursor: cursor,
      mapDoc: mapFaenaDoc,
      persistBatch: (items) => localDb.faenas_detalle.bulkPut(items)
    });

    return { count: res.persisted, mode: 'delta' };
  },

  /**
   * Sincronización optimizada de `achuras_stock`:
   * - Bootstrap acotado: solo lotes con `availableQuantity > 0` (evita escanear lotes agotados).
   * - Incremental: bloques de 300 por `updatedAt > cursor`.
   */
  async syncAchurasStock() {
    const now = Date.now();
    const cursor = await resolveCollectionCursor(
      'achuras_stock',
      () => localDb.achuras_stock.count(),
      async () => {
        const latest = await localDb.achuras_stock.orderBy('updatedAt').last();
        return normalizeEpochMs(latest?.updatedAt);
      }
    );

    if (cursor <= 0) {
      const achColl = collection(db, 'achuras_stock');
      const snap = await getDocs(query(achColl, where('availableQuantity', '>', 0)));
      const items = snap.docs.map(mapAchuraDoc);
      if (items.length > 0) {
        await localDb.achuras_stock.bulkPut(items);
      }
      const newCursor = computeBootstrapCursor(items, now, 'updatedAt');
      await setMetadata('achuras_stock', { lastSyncAt: newCursor, lastCheckedAt: now });
      console.log(`[SyncService] Bootstrap achuras_stock OK: ${items.length} lotes activos.`);
      return { count: items.length, mode: 'bootstrap' };
    }

    const res = await pullCollectionIncremental({
      collectionName: 'achuras_stock',
      metadataKey: 'achuras_stock',
      startCursor: cursor,
      mapDoc: mapAchuraDoc,
      persistBatch: (items) => localDb.achuras_stock.bulkPut(items)
    });

    return { count: res.persisted, mode: 'delta' };
  },

  /**
   * Sincronización acotada exclusivamente al módulo de Faena y Despachos.
   * - Protegida por promesa en vuelo (mutex) contra disparos duplicados.
   * - Respeta ventana de frescura de 5 minutos cuando `force = false` (0 lecturas si está fresca).
   */
  async syncFaena(uid, { force = false } = {}) {
    if (!hasFaenaAccess()) {
      return { skipped: true, faenasCount: 0, achurasCount: 0, forbidden: true };
    }
    if (faenaSyncInFlight) return faenaSyncInFlight;
    if (isQuotaBackedOff(force)) {
      return { skipped: true, faenasCount: 0, achurasCount: 0, backedOff: true };
    }

    const now = Date.now();
    if (!force) {
      const meta = await getMetadata('faenas_detalle');
      if (meta && meta.lastSyncAt > 0 && isCacheFresh(meta.lastCheckedAt, now, FAENA_UI_FRESHNESS_MS)) {
        return { skipped: true, faenasCount: 0, achurasCount: 0 };
      }
    }

    faenaSyncInFlight = (async () => {
      const startTime = Date.now();
      try {
        const configRes = await this.syncFaenaConfigs({ force });
        const [faenaRes, achurasRes] = await Promise.all([
          this.syncFaenasDetalle(),
          this.syncAchurasStock()
        ]);

        const totalSynced = faenaRes.count + achurasRes.count;
        const anyConfigUpdated = configRes.camarasUpdated || configRes.pricesUpdated;

        if (totalSynced > 0 || force) {
          const duration = Date.now() - startTime;
          await localDb.sync_logs.add({
            timestamp: Date.now(),
            status: 'SUCCESS',
            duration,
            recordsSynced: `Faena (${faenaRes.mode}): ${faenaRes.count}, Achuras (${achurasRes.mode}): ${achurasRes.count}`,
            details: `Sincronización selectiva de Faena completada en ${duration}ms${force ? ' (manual)' : ''}.`
          });
        }

        if (totalSynced > 0 || anyConfigUpdated) {
          window.dispatchEvent(new CustomEvent('app:stock-updated', {
            detail: { faenasCount: faenaRes.count, achurasCount: achurasRes.count }
          }));
        }

        return {
          skipped: false,
          faenasCount: faenaRes.count,
          achurasCount: achurasRes.count,
          configUpdated: anyConfigUpdated
        };
      } catch (error) {
        recordQuotaBackoffIfNeeded(error);
        console.error('[SyncService] Error en syncFaena:', error);
        return { skipped: false, error };
      } finally {
        faenaSyncInFlight = null;
      }
    })();

    return faenaSyncInFlight;
  },

  /**
   * Sincronización incremental de una colección genérica usando su propio cursor en `sync_metadata`.
   * Nunca vuelve a escanear toda la colección cuando está vacía (`0` documentos) si ya completó bootstrap.
   */
  async _syncGenericCollection({
    collectionName,
    metadataKey,
    localCountFn,
    localMaxUpdatedAtFn,
    mapDoc,
    persistBatch
  }) {
    const now = Date.now();
    const cursor = await resolveCollectionCursor(metadataKey, localCountFn, localMaxUpdatedAtFn);

    if (cursor <= 0) {
      const snap = await getDocs(collection(db, collectionName));
      const items = snap.docs.map(mapDoc).filter(Boolean);
      if (items.length > 0) {
        await persistBatch(items);
      }
      const newCursor = computeBootstrapCursor(items, now, 'updatedAt');
      await setMetadata(metadataKey, { lastSyncAt: newCursor, lastCheckedAt: now });
      return items.length;
    }

    const res = await pullCollectionIncremental({
      collectionName,
      metadataKey,
      startCursor: cursor,
      mapDoc,
      persistBatch
    });
    return res.persisted;
  },

  /**
   * Pull incremental dual (`updatedAt > cursor` + `createdAt > cursor`) para colecciones
   * cuyos documentos históricos pueden tener solo `createdAt` (ej. `transactions`, `operator_transactions`).
   */
  async _syncDualTimestampCollection({
    collectionName,
    metadataKey,
    localTable,
    freshnessMs = MODULE_SYNC_FRESHNESS_MS,
    force = false,
    notifyEvent = true
  }) {
    if (moduleSyncInFlight.has(metadataKey)) {
      return moduleSyncInFlight.get(metadataKey);
    }
    if (isQuotaBackedOff(force)) {
      return { skipped: true, count: 0, backedOff: true };
    }

    const now = Date.now();
    const meta = await getMetadata(metadataKey);
    if (!force && meta && meta.lastSyncAt > 0 && isCacheFresh(meta.lastCheckedAt, now, freshnessMs)) {
      return { skipped: true, count: 0 };
    }

    const task = (async () => {
      try {
        const cursor = await resolveCollectionCursor(
          metadataKey,
          () => localTable.count(),
          async () => {
            const rows = await localTable.toArray();
            return rows.reduce(
              (max, r) => Math.max(max, normalizeEpochMs(r.updatedAt), normalizeEpochMs(r.createdAt)),
              0
            );
          }
        );

        const collRef = collection(db, collectionName);
        const mapTx = (d) => {
          const data = d.data() || {};
          const created = normalizeEpochMs(data.createdAt) || normalizeEpochMs(data.date) || 0;
          const updated = normalizeEpochMs(data.updatedAt) || created || now;
          return {
            id: d.id,
            ...data,
            createdAt: created || updated,
            updatedAt: updated
          };
        };

        let items = [];
        let ranCreatedAtSweep = false;
        const CREATED_AT_SWEEP_COOLDOWN_MS = 60 * 60 * 1000; // 60 min (todos los escritores actuales guardan updatedAt)
        if (cursor <= 0) {
          const snap = await getDocs(collRef);
          items = snap.docs.map(mapTx);
          ranCreatedAtSweep = true;
        } else {
          const shouldSweepCreatedAt =
            force ||
            !meta?.lastCreatedAtSweepAt ||
            (now - meta.lastCreatedAtSweepAt) >= CREATED_AT_SWEEP_COOLDOWN_MS;
          const [updSnap, crtSnap] = await Promise.all([
            getDocs(query(collRef, where('updatedAt', '>', cursor), orderBy('updatedAt', 'asc'), limit(FAENA_PAGE_SIZE))),
            shouldSweepCreatedAt
              ? getDocs(query(collRef, where('createdAt', '>', cursor), orderBy('createdAt', 'asc'), limit(FAENA_PAGE_SIZE)))
              : Promise.resolve(null)
          ]);
          if (shouldSweepCreatedAt) ranCreatedAtSweep = true;
          const dedup = new Map();
          for (const d of updSnap.docs) dedup.set(d.id, mapTx(d));
          if (crtSnap) {
            for (const d of crtSnap.docs) {
              if (!dedup.has(d.id)) dedup.set(d.id, mapTx(d));
            }
          }
          items = Array.from(dedup.values());
        }

        if (items.length > 0) {
          await localTable.bulkPut(items);
        }

        const nextCursor = items.length > 0
          ? items.reduce((m, it) => Math.max(m, normalizeEpochMs(it.updatedAt), normalizeEpochMs(it.createdAt)), cursor)
          : Math.max(cursor, now);

        await setMetadata(metadataKey, {
          lastSyncAt: nextCursor,
          lastCheckedAt: now,
          lastCreatedAtSweepAt: ranCreatedAtSweep ? now : (meta?.lastCreatedAtSweepAt || 0)
        });

        if (notifyEvent && items.length > 0 && typeof window !== 'undefined') {
          window.dispatchEvent(new CustomEvent('app:sync-completed', {
            detail: { stats: `${collectionName}: ${items.length}`, syncedCount: items.length }
          }));
        }

        return { skipped: false, count: items.length };
      } catch (err) {
        if (err && typeof err === 'object' && !err.firestoreCollection) {
          err.firestoreCollection = collectionName;
        }
        recordQuotaBackoffIfNeeded(err);
        throw err;
      } finally {
        moduleSyncInFlight.delete(metadataKey);
      }
    })();

    moduleSyncInFlight.set(metadataKey, task);
    return task;
  },

  /**
   * Sincronización selectiva protegida por frescura y mutex para colecciones secundarias.
   */
  async _runModuleSync(metadataKey, { force = false, freshnessMs = MODULE_SYNC_FRESHNESS_MS, notify = true } = {}, runner) {
    if (moduleSyncInFlight.has(metadataKey)) {
      return moduleSyncInFlight.get(metadataKey);
    }
    if (isQuotaBackedOff(force)) {
      return { skipped: true, count: 0, backedOff: true };
    }

    const now = Date.now();
    if (!force) {
      const meta = await getMetadata(metadataKey);
      if (meta && meta.lastSyncAt > 0 && isCacheFresh(meta.lastCheckedAt, now, freshnessMs)) {
        return { skipped: true, count: 0 };
      }
    }

    const task = (async () => {
      try {
        const count = await runner();
        if (notify && count > 0 && typeof window !== 'undefined') {
          window.dispatchEvent(new CustomEvent('app:sync-completed', {
            detail: { stats: `${metadataKey}: ${count}`, syncedCount: count }
          }));
        }
        return { skipped: false, count };
      } catch (err) {
        recordQuotaBackoffIfNeeded(err);
        console.warn(`[SyncService] Error en sync selectivo de ${metadataKey}:`, err);
        return { skipped: false, count: 0, error: err };
      } finally {
        moduleSyncInFlight.delete(metadataKey);
      }
    })();

    moduleSyncInFlight.set(metadataKey, task);
    return task;
  },

  async syncClientes({ force = false, notify = true } = {}) {
    return this._runModuleSync('clientes', { force, notify }, () =>
      this._syncGenericCollection({
        collectionName: 'clientes',
        metadataKey: 'clientes',
        localCountFn: () => localDb.clientes.count(),
        localMaxUpdatedAtFn: async () => normalizeEpochMs((await localDb.clientes.orderBy('updatedAt').last())?.updatedAt),
        mapDoc: (d) => ({ id: d.id, ...d.data(), updatedAt: normalizeEpochMs(d.data()?.updatedAt) || Date.now() }),
        persistBatch: (items) => localDb.clientes.bulkPut(items)
      })
    );
  },

  async syncTravels({ force = false, notify = true } = {}) {
    return this._runModuleSync('travels', { force, notify }, () =>
      this._syncGenericCollection({
        collectionName: 'travels',
        metadataKey: 'travels',
        localCountFn: () => localDb.travels.count(),
        localMaxUpdatedAtFn: async () => normalizeEpochMs((await localDb.travels.orderBy('updatedAt').last())?.updatedAt),
        mapDoc: mapTravelDoc,
        persistBatch: (items) => localDb.travels.bulkPut(items)
      })
    );
  },

  async syncChecks({ force = false, notify = true } = {}) {
    return this._runModuleSync('check_operations', { force, notify }, () =>
      this._syncGenericCollection({
        collectionName: 'check_operations',
        metadataKey: 'check_operations',
        localCountFn: () => localDb.check_operations.count(),
        localMaxUpdatedAtFn: async () => normalizeEpochMs((await localDb.check_operations.orderBy('updatedAt').last())?.updatedAt),
        mapDoc: (d) => ({ id: d.id, ...d.data(), updatedAt: normalizeEpochMs(d.data()?.updatedAt) || Date.now() }),
        persistBatch: (items) => localDb.check_operations.bulkPut(items)
      })
    );
  },

  async syncCashExtractions({ force = false, notify = true } = {}) {
    return this._runModuleSync('cash_extractions', { force, notify }, () =>
      this._syncGenericCollection({
        collectionName: 'cash_extractions',
        metadataKey: 'cash_extractions',
        localCountFn: () => localDb.cash_extractions.count(),
        localMaxUpdatedAtFn: async () => normalizeEpochMs((await localDb.cash_extractions.orderBy('updatedAt').last())?.updatedAt),
        mapDoc: (d) => {
          const data = d.data() || {};
          return { id: d.id, status: data.status || 'PENDING', ...data, updatedAt: normalizeEpochMs(data.updatedAt) || Date.now() };
        },
        persistBatch: (items) => localDb.cash_extractions.bulkPut(items)
      })
    );
  },

  async syncAccounting(collectionName = 'accounting_entries', { force = false, notify = true } = {}) {
    return this._runModuleSync(collectionName, { force, notify }, () =>
      this._syncGenericCollection({
        collectionName,
        metadataKey: collectionName,
        localCountFn: () => localDb.accounting_entries.where('collectionName').equals(collectionName).count(),
        localMaxUpdatedAtFn: async () => {
          const rows = await localDb.accounting_entries.where('collectionName').equals(collectionName).toArray();
          return rows.reduce((m, r) => Math.max(m, normalizeEpochMs(r.updatedAt)), 0);
        },
        mapDoc: (d) => ({
          id: d.id,
          ...d.data(),
          collectionName,
          updatedAt: normalizeEpochMs(d.data()?.updatedAt) || Date.now()
        }),
        persistBatch: (items) => localDb.accounting_entries.bulkPut(items)
      })
    );
  },

  async syncTimeLogs({ force = false, notify = true } = {}) {
    return this._runModuleSync('employee_time_logs', { force, notify }, () =>
      this._syncGenericCollection({
        collectionName: 'employee_time_logs',
        metadataKey: 'employee_time_logs',
        localCountFn: () => localDb.employee_time_logs.count(),
        localMaxUpdatedAtFn: async () => normalizeEpochMs((await localDb.employee_time_logs.orderBy('updatedAt').last())?.updatedAt),
        mapDoc: (d) => {
          const data = d.data() || {};
          return { id: d.id, ...data, status: data.status || 'UNPAID', updatedAt: normalizeEpochMs(data.updatedAt) || Date.now() };
        },
        persistBatch: (items) => localDb.employee_time_logs.bulkPut(items)
      })
    );
  },

  async syncTransactions({ force = false, notify = false } = {}) {
    return this._syncDualTimestampCollection({
      collectionName: 'transactions',
      metadataKey: 'transactions',
      localTable: localDb.transactions,
      freshnessMs: MODULE_SYNC_FRESHNESS_MS,
      force,
      notifyEvent: notify
    });
  },

  async syncOperatorTransactions({ force = false, notify = false } = {}) {
    return this._syncDualTimestampCollection({
      collectionName: 'operator_transactions',
      metadataKey: 'operator_transactions',
      localTable: localDb.operator_transactions,
      freshnessMs: MODULE_SYNC_FRESHNESS_MS,
      force,
      notifyEvent: notify
    });
  },

  async syncFiscalInvoices({ force = false } = {}) {
    return this._runModuleSync('fiscal_invoices', { force, freshnessMs: FISCAL_SYNC_FRESHNESS_MS, notify: false }, async () => {
      const now = Date.now();
      const cursor = await resolveCollectionCursor(
        'fiscal_invoices',
        () => localDb.fiscal_invoices.count(),
        async () => normalizeEpochMs((await localDb.fiscal_invoices.orderBy('updatedAt').last())?.updatedAt)
      );

      const mapInvoice = (d) => {
        const data = d.data() || {};
        return { id: d.id, ...data, updatedAt: normalizeEpochMs(data.updatedAt) || now };
      };

      if (cursor <= 0) {
        const invoicesRef = collection(db, 'fiscal_invoices');
        const snap = await getDocs(query(invoicesRef, orderBy('updatedAt', 'desc'), limit(300)));
        const items = snap.docs.map(mapInvoice);
        if (items.length > 0) {
          await localDb.fiscal_invoices.bulkPut(items);
        }
        const newCursor = computeBootstrapCursor(items, now, 'updatedAt');
        await setMetadata('fiscal_invoices', { lastSyncAt: newCursor, lastCheckedAt: now });
        return items.length;
      }

      const res = await pullCollectionIncremental({
        collectionName: 'fiscal_invoices',
        metadataKey: 'fiscal_invoices',
        startCursor: cursor,
        mapDoc: mapInvoice,
        persistBatch: (items) => localDb.fiscal_invoices.bulkPut(items)
      });
      return res.persisted;
    });
  },

  /**
   * Sincronización incremental por cursores individuales.
   * - Automática (`force = false`): sincroniza SOLO colecciones núcleo (clientes, travels, faena, achuras)
   *   respetando cooldown de 5 min y backoff de cuota Spark (los módulos secundarios se sincronizan bajo demanda al abrirlos).
   * - Manual (`force = true`): sincroniza además las colecciones secundarias (cajas, cheques, fichadas, transacciones).
   */
  async syncAll(uid, { force = false, includeSecondary = false } = {}) {
    if (syncAllInFlight) return syncAllInFlight;
    if (isQuotaBackedOff(force)) {
      return;
    }

    const now = Date.now();
    if (!force) {
      const meta = await getMetadata('sync_all');
      if (meta && isCacheFresh(meta.lastCheckedAt, now, FAENA_UI_FRESHNESS_MS)) {
        return;
      }
    }

    const syncSecondaryModules = force || includeSecondary;

    syncAllInFlight = (async () => {
      const startTime = Date.now();
      let clientsCount = 0;
      let travelsCount = 0;
      let faenasCount = 0;
      let achurasCount = 0;
      let extractionsCount = 0;
      let accountingCount = 0;
      let frigorificoCount = 0;
      let checksCount = 0;
      let logsCount = 0;

      try {
        const allowFaena = hasFaenaAccess();

        // 0. Configs livianas (cacheadas 6h en IndexedDB) — solo si tiene permiso de Faena
        if (allowFaena) {
          await this.syncFaenaConfigs({ force });
        }

        // 1. Clientes (núcleo)
        clientsCount = await this._syncGenericCollection({
          collectionName: 'clientes',
          metadataKey: 'clientes',
          localCountFn: () => localDb.clientes.count(),
          localMaxUpdatedAtFn: async () => normalizeEpochMs((await localDb.clientes.orderBy('updatedAt').last())?.updatedAt),
          mapDoc: (d) => ({ id: d.id, ...d.data(), updatedAt: normalizeEpochMs(d.data()?.updatedAt) || Date.now() }),
          persistBatch: (items) => localDb.clientes.bulkPut(items)
        });

        // 2. Travels (núcleo)
        travelsCount = await this._syncGenericCollection({
          collectionName: 'travels',
          metadataKey: 'travels',
          localCountFn: () => localDb.travels.count(),
          localMaxUpdatedAtFn: async () => normalizeEpochMs((await localDb.travels.orderBy('updatedAt').last())?.updatedAt),
          mapDoc: mapTravelDoc,
          persistBatch: (items) => localDb.travels.bulkPut(items)
        });

        // 3. Faenas Detalle + Achuras (solo usuarios con permiso 'consumption' / ADMIN)
        if (allowFaena) {
          const [faenaRes, achurasRes] = await Promise.all([
            this.syncFaenasDetalle(),
            this.syncAchurasStock()
          ]);
          faenasCount = faenaRes.count;
          achurasCount = achurasRes.count;
        }

        // Colecciones secundarias: solo en sincronización manual/explícita;
        // en uso normal se cargan de forma perezosa al abrir cada módulo.
        if (syncSecondaryModules) {
          const extRes = await this.syncCashExtractions({ force, notify: false });
          extractionsCount = extRes.count || 0;

          const accRes = await this.syncAccounting('accounting_entries', { force, notify: false });
          accountingCount = accRes.count || 0;

          const frigRes = await this.syncAccounting('frigorifico_entries', { force, notify: false });
          frigorificoCount = frigRes.count || 0;

          const chkRes = await this.syncChecks({ force, notify: false });
          checksCount = chkRes.count || 0;

          const logRes = await this.syncTimeLogs({ force, notify: false });
          logsCount = logRes.count || 0;
        }

        const duration = Date.now() - startTime;
        const recordsSyncedStr = syncSecondaryModules
          ? `Clientes: ${clientsCount}, Viajes: ${travelsCount}, Faenas: ${faenasCount}, Achuras: ${achurasCount}, Asientos: ${accountingCount + frigorificoCount}, Cheques: ${checksCount}, Fichadas: ${logsCount}`
          : `Núcleo → Clientes: ${clientsCount}, Viajes: ${travelsCount}, Faenas: ${faenasCount}, Achuras: ${achurasCount}`;
        const details = `Sincronización incremental por cursores completada en ${duration}ms${force ? ' (manual)' : ' (núcleo)'}.`;

        await setMetadata('sync_all', { lastSyncAt: Date.now(), lastCheckedAt: Date.now() });

        await localDb.sync_logs.add({
          timestamp: Date.now(),
          status: 'SUCCESS',
          duration,
          recordsSynced: recordsSyncedStr,
          details
        });

        console.log(`[SyncService] Sincronización exitosa. ${recordsSyncedStr}`);

        const syncedCount =
          clientsCount +
          travelsCount +
          faenasCount +
          achurasCount +
          extractionsCount +
          accountingCount +
          frigorificoCount +
          checksCount +
          logsCount;

        window.dispatchEvent(new CustomEvent('app:sync-completed', {
          detail: {
            stats: recordsSyncedStr,
            syncedCount
          }
        }));
      } catch (error) {
        recordQuotaBackoffIfNeeded(error);
        console.error('[SyncService] Error al sincronizar:', error);
        const duration = Date.now() - startTime;
        const info = describeFirebaseError(error, 'Sincronización con Firestore');
        const descriptiveError = formatCompactFirebaseError(error, 'Sincronización con Firestore');

        await localDb.sync_logs.add({
          timestamp: Date.now(),
          status: 'ERROR',
          duration,
          recordsSynced: 'Ninguno',
          details: descriptiveError
        });

        window.dispatchEvent(new CustomEvent('app:sync-failed', {
          detail: {
            error: descriptiveError,
            rawError: error?.message || String(error),
            code: info.code,
            category: info.category,
            isFirebaseError: info.isFirebaseError
          }
        }));
      } finally {
        syncAllInFlight = null;
      }
    })();

    return syncAllInFlight;
  },

  /**
   * Ejecuta una sincronización acotada exclusivamente al módulo visible en pantalla
   * (minimiza lecturas al volver al foco o en el intervalo periódico).
   */
  async syncForActiveView(uid, viewName) {
    if (isQuotaBackedOff(false)) return;
    switch (viewName) {
      case 'consumption':
        if (hasFaenaAccess()) {
          await this.syncFaena(uid, { force: false });
        }
        return;
      case 'dashboard':
        // Solo refrescar Faena en segundo plano si el usuario tiene permiso explícito
        if (hasFaenaAccess()) {
          await this.syncFaena(uid, { force: false });
        }
        return;
      case 'travels':
      case 'logistics-liquidations':
      case 'logistics-fuel':
        await this.syncTravels({ force: false, notify: true });
        return;
      case 'checks':
        await this.syncChecks({ force: false, notify: true });
        return;
      case 'accounting':
        await Promise.all([
          this.syncAccounting('accounting_entries', { force: false, notify: true }),
          this.syncCashExtractions({ force: false, notify: true })
        ]);
        return;
      case 'frigorifico':
        await this.syncAccounting('frigorifico_entries', { force: false, notify: true });
        return;
      case 'establishments':
        await this.syncTimeLogs({ force: false, notify: true });
        return;
      case 'clients':
        await Promise.all([
          this.syncClientes({ force: false, notify: true }),
          this.syncTransactions({ force: false, notify: true }).catch(() => {})
        ]);
        return;
      default:
        await this.syncAll(uid, { force: false });
    }
  },

  startAutoSync(uid, getActiveViewFn = null) {
    this.stopAutoSync();
    activeViewProvider = typeof getActiveViewFn === 'function' ? getActiveViewFn : null;

    // Primera sincronización incremental al iniciar sesión
    this.syncAll(uid, { force: false });

    // Intervalo espaciado (15 min) y solo si la pestaña está visible
    syncIntervalId = setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) return;
      const currentView = activeViewProvider ? activeViewProvider() : null;
      this.syncForActiveView(uid, currentView);
    }, AUTO_SYNC_INTERVAL_MS);

    const handleResume = () => {
      if (typeof document !== 'undefined' && document.hidden) return;
      const now = Date.now();
      if ((now - lastFocusSyncTriggerAt) < FOCUS_SYNC_COOLDOWN_MS) {
        return;
      }
      lastFocusSyncTriggerAt = now;
      const currentView = activeViewProvider ? activeViewProvider() : null;
      console.log(`[SyncService] Foco recuperado (vista=${currentView || 'global'}). Ejecutando sync delta con cooldown...`);
      this.syncForActiveView(uid, currentView);
    };

    boundFocusHandler = handleResume;
    boundVisibilityHandler = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'visible') {
        handleResume();
      }
    };

    window.addEventListener('focus', boundFocusHandler);
    document.addEventListener('visibilitychange', boundVisibilityHandler);
  },

  stopAutoSync() {
    if (syncIntervalId) {
      clearInterval(syncIntervalId);
      syncIntervalId = null;
    }
    if (boundFocusHandler) {
      window.removeEventListener('focus', boundFocusHandler);
      boundFocusHandler = null;
    }
    if (boundVisibilityHandler) {
      document.removeEventListener('visibilitychange', boundVisibilityHandler);
      boundVisibilityHandler = null;
    }
  }
};
