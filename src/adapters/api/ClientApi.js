// src/api/ClientApi.js
import { collection, getDocs, getDoc, doc, updateDoc, setDoc, addDoc, query, where, limit, deleteDoc } from 'firebase/firestore';
import { localDb } from '../../frameworks/db/localDb.js';
import { SyncService } from '../../frameworks/services/SyncService.js';
import { _getCached, _setCached, _invalidateCached, _invalidateCachedByPrefix, TTL_2MIN, TTL_5MIN, TTL_10MIN, tagFirestoreError } from './common.js';

let clientsCache = null;

/** 
 * CLIENTS API
 */
export async function fetchClients(db) {
  if (clientsCache && clientsCache.length > 0) return clientsCache;
  const localClients = await localDb.clientes.toArray();
  // Only cache if we have data — avoids caching an empty result
  // during the initial sync race condition (IndexedDB empty on first load)
  if (localClients.length > 0) {
    clientsCache = localClients;
  }
  return localClients;
}

/** Invalidates the in-memory clients cache so the next call reads fresh data from IndexedDB. */
export function invalidateClientCache() {
  clientsCache = null;
}

/** Invalidates cached client transactions (either for one client or all). */
export function invalidateTransactionsCache(clientId) {
  _invalidateCached('transactions:all');
  if (clientId) {
    _invalidateCached(`transactions:client:${clientId}`);
  } else {
    _invalidateCachedByPrefix('transactions:client:');
  }
}

export async function saveClient(db, clientRecord) {
  const collRef = collection(db, 'clientes');
  let clientRef;
  const now = Date.now();
  
  let savedRecord;
  if (clientRecord.id) {
    clientRef = doc(db, 'clientes', clientRecord.id);
    savedRecord = { ...clientRecord, updatedAt: now };
    await updateDoc(clientRef, savedRecord);
  } else {
    // Check if client with same name already exists to avoid duplicates
    const q = query(collRef, where("name", "==", clientRecord.name), limit(1));
    const snapshot = await getDocs(q);
    if (!snapshot.empty) {
      const existingId = snapshot.docs[0].id;
      clientRef = doc(db, 'clientes', existingId);
      savedRecord = { ...clientRecord, id: existingId, updatedAt: now };
      await updateDoc(clientRef, savedRecord);
    } else {
      const addedDoc = await addDoc(collRef, { ...clientRecord, createdAt: now, updatedAt: now });
      clientRef = addedDoc;
      savedRecord = { ...clientRecord, id: addedDoc.id, createdAt: now, updatedAt: now };
    }
  }

  // Write-Through Cache to Dexie
  await localDb.clientes.put(savedRecord);

  clientsCache = null; // Clear cache on change
  return clientRef.id;
}

/**
 * CONFIG API (Prices by Category) — Caché persistente en IndexedDB de 6 horas
 */
export async function fetchCategoryPrices(db) {
  const cachedLocal = await SyncService.getCachedConfig('prices');
  if (cachedLocal && typeof cachedLocal === 'object') {
    return cachedLocal;
  }

  const docRef = doc(db, 'config', 'prices');
  const docSnap = await getDoc(docRef);
  if (docSnap.exists()) {
    const data = docSnap.data();
    const raw = data.prices && typeof data.prices === 'object' ? data.prices : data || {};
    const cleaned = {};
    for (const [k, v] of Object.entries(raw)) {
      if (k === 'updatedAt' || k === 'updatedBy') continue;
      if (typeof v === 'number' || typeof v === 'string') cleaned[k] = Number(v) || 0;
    }
    await SyncService.setCachedConfig('prices', 'config_prices', cleaned);
    return cleaned;
  }
  return {};
}

export async function saveCategoryPrices(db, pricesRecord) {
  const docRef = doc(db, 'config', 'prices');
  await setDoc(docRef, { prices: pricesRecord, updatedAt: Date.now() });
  await SyncService.setCachedConfig('prices', 'config_prices', pricesRecord);
}

/**
 * TRANSACTIONS API (Debt and Payments) — Local-First incremental en IndexedDB (`localDb.transactions`)
 * Elimina los full-scans repetidos sobre `transactions` y conserva el dato actualizado con write-through.
 */
async function ensureTransactionsSynced() {
  try {
    await SyncService.syncTransactions({ force: false, notify: false });
  } catch (err) {
    const localCount = await localDb.transactions.count().catch(() => 0);
    if (localCount > 0) {
      console.warn('[ClientApi] Firestore bloqueado al sincronizar transactions; usando caché local IndexedDB:', err?.code || err?.message);
      return;
    }
    throw tagFirestoreError(err, 'transactions');
  }
}

export async function fetchTransactions(db, clientId) {
  const cacheKey = `transactions:client:${clientId}`;
  const cached = _getCached(cacheKey);
  if (cached) return cached;

  await ensureTransactionsSynced();
  const result = await localDb.transactions.where('clientId').equals(clientId).toArray();
  _setCached(cacheKey, result, TTL_2MIN);
  return result;
}

export async function fetchAllTransactions(db) {
  const cacheKey = 'transactions:all';
  const cached = _getCached(cacheKey);
  if (cached) return cached;

  await ensureTransactionsSynced();
  const result = await localDb.transactions.toArray();
  _setCached(cacheKey, result, TTL_5MIN);
  return result;
}

export async function addTransaction(db, transactionRecord) {
  const now = Date.now();
  const payload = { ...transactionRecord, createdAt: now, updatedAt: now };
  try {
    const collRef = collection(db, 'transactions');
    const docRef = await addDoc(collRef, payload);
    try {
      await localDb.transactions.put({ id: docRef.id, ...payload });
    } catch (dbErr) {
      console.warn('[ClientApi] Error en write-through de transaction local:', dbErr);
    }
    invalidateTransactionsCache(transactionRecord?.clientId);
  } catch (err) {
    throw tagFirestoreError(err, 'transactions');
  }
}

export async function syncTransactionByCheck(db, collectionName, checkId, side, transactionData) {
  const localTable = collectionName === 'operator_transactions' ? localDb.operator_transactions : localDb.transactions;
  const now = Date.now();
  try {
    const collRef = collection(db, collectionName);
    const q = query(collRef, where("checkId", "==", checkId), where("checkSide", "==", side));
    const snapshot = await getDocs(q);
    
    if (!transactionData) {
      for (const docSnap of snapshot.docs) {
        await deleteDoc(doc(db, collectionName, docSnap.id));
        try { await localTable.delete(docSnap.id); } catch {}
      }
      invalidateTransactionsCache();
      _invalidateCached('operator_transactions:all');
      return;
    }
    
    if (!snapshot.empty) {
      const existingId = snapshot.docs[0].id;
      const docRef = doc(db, collectionName, existingId);
      const updated = { ...transactionData, checkId, checkSide: side, updatedAt: now };
      await updateDoc(docRef, updated);
      try {
        const prev = await localTable.get(existingId);
        await localTable.put({ ...(prev || {}), ...updated, id: existingId, createdAt: prev?.createdAt || now });
      } catch {}
    } else {
      const created = { ...transactionData, checkId, checkSide: side, createdAt: now, updatedAt: now };
      const added = await addDoc(collRef, created);
      try { await localTable.put({ id: added.id, ...created }); } catch {}
    }
    invalidateTransactionsCache(transactionData?.clientId);
    _invalidateCached('operator_transactions:all');
  } catch (err) {
    throw tagFirestoreError(err, collectionName);
  }
}

export async function fetchTransactionsInRange(db, clientId, startDate, endDate) {
  let txs = await fetchTransactions(db, clientId);

  if (startDate || endDate) {
    const start = startDate ? new Date(startDate + 'T00:00:00').getTime() : 0;
    const end = endDate ? new Date(endDate + 'T23:59:59').getTime() : Infinity;
    txs = txs.filter(t => {
      const d = t.date || t.createdAt;
      return d >= start && d <= end;
    });
  }
  return txs;
}

/**
 * PRICE ANALYSIS API
 */
export async function savePriceAnalysis(db, analysis) {
  const collRef = collection(db, 'price_analyses');
  let docRef;
  const { id, ...data } = analysis;
  const dataToSave = { ...data, updatedAt: Date.now() };

  if (id) {
    docRef = doc(db, 'price_analyses', id);
    await updateDoc(docRef, dataToSave);
  } else {
    dataToSave.createdAt = Date.now();
    docRef = await addDoc(collRef, dataToSave);
  }
  return docRef.id;
}

export async function fetchPriceAnalyses(db, clientId) {
  const collRef = collection(db, 'price_analyses');
  const q = query(collRef, where("clientId", "==", clientId));
  const snapshot = await getDocs(q);
  return snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() }))
    .sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
}

/** Fetch a sale document by ID with fallback candidate ID formats and collections (cached 10 min) */
export async function fetchSaleById(db, saleId) {
  if (!saleId) return null;
  const cacheKey = `sale_by_id:${saleId}`;
  const cached = _getCached(cacheKey);
  if (cached !== null) return cached;

  // Generar candidatos de ID (con y sin prefijos)
  const rawId = String(saleId).trim().replace(/^(SALE_|RETAIL_|NC_|CREDIT_)/i, '');
  const candidates = Array.from(new Set([
    saleId,
    rawId,
    `SALE_${rawId}`,
    `RETAIL_${rawId}`,
    `NC_${rawId}`
  ]));

  const collections = ['sales', 'ventas', 'credit_notes'];

  // 1. Búsqueda directa por ID de documento
  for (const collName of collections) {
    for (const cand of candidates) {
      try {
        const docRef = doc(db, collName, cand);
        const docSnap = await getDoc(docRef);
        if (docSnap.exists()) {
          const found = { id: docSnap.id, ...docSnap.data() };
          _setCached(cacheKey, found, TTL_10MIN);
          return found;
        }
      } catch (e) {
        // Continuar con el siguiente candidato
      }
    }
  }

  // 2. Búsqueda por campos internos (id, saleNumber, number, ticketNumber)
  for (const collName of collections) {
    for (const field of ['id', 'saleNumber', 'number', 'ticketNumber']) {
      try {
        const q = query(collection(db, collName), where(field, 'in', candidates), limit(1));
        const snap = await getDocs(q);
        if (!snap.empty) {
          const docSnap = snap.docs[0];
          const found = { id: docSnap.id, ...docSnap.data() };
          _setCached(cacheKey, found, TTL_10MIN);
          return found;
        }
      } catch (e) {
        // Continuar
      }
    }
  }

  return null;
}

