// src/api/common.js
import { collection, getDocs } from 'firebase/firestore';
import { localDb } from '../../frameworks/db/localDb.js';

export const _ttlCache = new Map();
export const TTL_2MIN  = 2 * 60 * 1000;
export const TTL_5MIN  = 5 * 60 * 1000;
export const TTL_10MIN = 10 * 60 * 1000;
export const TTL_1H    = 60 * 60 * 1000;
export const TTL_6H    = 6 * 60 * 60 * 1000;
export const TTL_24H   = 24 * 60 * 60 * 1000;

export function _getCached(key) {
  const entry = _ttlCache.get(key);
  if (entry && Date.now() < entry.expiresAt) return entry.data;
  _ttlCache.delete(key); // expired
  return null;
}

export function _setCached(key, data, ttlMs = TTL_5MIN) {
  _ttlCache.set(key, { data, expiresAt: Date.now() + ttlMs });
}

export function _invalidateCached(...keys) {
  keys.forEach(k => _ttlCache.delete(k));
}

export function _invalidateCachedByPrefix(prefix) {
  for (const key of Array.from(_ttlCache.keys())) {
    if (key.startsWith(prefix)) {
      _ttlCache.delete(key);
    }
  }
}

/**
 * Adjunta la colección de Firestore involucrada al error para generar mensajes descriptivos.
 * @param {any} err
 * @param {string} collectionName
 * @returns {any}
 */
export function tagFirestoreError(err, collectionName) {
  if (err && typeof err === 'object' && collectionName && !err.firestoreCollection) {
    try {
      err.firestoreCollection = collectionName;
    } catch {
      // Ignorar errores no extensibles
    }
  }
  return err;
}

/**
 * Lee un catálogo/configuración siguiendo estrategia de 3 niveles para minimizar lecturas en Firestore:
 * 1) Caché en memoria (`_ttlCache`)
 * 2) Caché persistente en IndexedDB (`localDb.app_config`) si no expiró `persistentTtlMs` (por defecto 6h)
 * 3) Consulta a Firestore (`fetcher`), con fallback automático al dato persistido vencido si Firestore falla.
 *
 * @template T
 * @param {string} cacheKey
 * @param {() => Promise<T>} fetcher
 * @param {Object} [options]
 * @param {number} [options.memoryTtlMs=TTL_10MIN]
 * @param {number} [options.persistentTtlMs=TTL_6H]
 * @param {string} [options.collectionName='']
 * @param {(val: any) => boolean} [options.isValid]
 * @returns {Promise<T>}
 */
export async function getOrFetchPersistentConfig(cacheKey, fetcher, options = {}) {
  const {
    memoryTtlMs = TTL_10MIN,
    persistentTtlMs = TTL_6H,
    collectionName = '',
    isValid = (val) => val !== undefined && val !== null
  } = options;

  const memCached = _getCached(cacheKey);
  if (memCached !== null && isValid(memCached)) {
    return memCached;
  }

  let persistedRecord = null;
  try {
    persistedRecord = await localDb.app_config.get(cacheKey);
    if (
      persistedRecord &&
      isValid(persistedRecord.value) &&
      (Date.now() - (persistedRecord.updatedAt || 0)) < persistentTtlMs
    ) {
      _setCached(cacheKey, persistedRecord.value, memoryTtlMs);
      return persistedRecord.value;
    }
  } catch (dbErr) {
    console.warn(`[PersistentCache] No se pudo leer ${cacheKey} desde IndexedDB:`, dbErr);
  }

  try {
    const fresh = await fetcher();
    if (isValid(fresh)) {
      _setCached(cacheKey, fresh, memoryTtlMs);
      try {
        await localDb.app_config.put({
          key: cacheKey,
          value: fresh,
          updatedAt: Date.now()
        });
      } catch (dbWriteErr) {
        console.warn(`[PersistentCache] No se pudo escribir ${cacheKey} en IndexedDB:`, dbWriteErr);
      }
    }
    return fresh;
  } catch (err) {
    tagFirestoreError(err, collectionName);
    if (persistedRecord && isValid(persistedRecord.value)) {
      console.warn(
        `[PersistentCache] Fallo al leer "${cacheKey}" en Firestore; devolviendo caché local persistente:`,
        err?.code || err?.message || err
      );
      _setCached(cacheKey, persistedRecord.value, TTL_5MIN);
      return persistedRecord.value;
    }
    throw err;
  }
}

/**
 * Invalida tanto el caché en memoria como el persistente en IndexedDB para una o más claves.
 * @param {...string} keys
 */
export async function invalidatePersistentConfig(...keys) {
  _invalidateCached(...keys);
  for (const key of keys) {
    try {
      await localDb.app_config.delete(key);
    } catch (e) {
      console.warn(`[PersistentCache] No se pudo invalidar ${key} en IndexedDB:`, e);
    }
  }
}

/**
 * Parses a Firestore document. If the document has a 'data' field containing a
 * JSON string (domain object), it merges it with top-level fields.
 */
export function parseFirestoreDoc(docSnap) {
  if (!docSnap.exists()) return null;
  const dto = docSnap.data();
  try {
    const { data: rawData, updatedAt, createdAt, ...topLevelFields } = dto;
    if (rawData && typeof rawData === 'string') {
      const parsed = JSON.parse(rawData);
      return { ...topLevelFields, ...parsed, firebaseId: docSnap.id };
    }
    return { id: docSnap.id, ...dto };
  } catch (e) {
    console.warn(`Error parsing data for doc ${docSnap.id}:`, e);
    return { id: docSnap.id, ...dto };
  }
}

/** Helper to fetch and parse a root collection */
export async function fetchAndParseRootCollection(db, uid, collName) {
  if (!uid) throw new Error("UID is required to fetch data");
  const collRef = collection(db, collName);
  const snapshot = await getDocs(collRef);
  
  return snapshot.docs.map(docSnap => parseFirestoreDoc(docSnap)).filter(Boolean);
}
