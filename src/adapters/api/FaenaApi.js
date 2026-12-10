// src/adapters/api/FaenaApi.js
import {
  collection,
  getDocs,
  getDoc,
  doc,
  updateDoc,
  setDoc,
  addDoc,
  query,
  where,
  limit,
  arrayUnion,
  writeBatch
} from 'firebase/firestore';
import { localDb } from '../../frameworks/db/localDb.js';
import { SyncService } from '../../frameworks/services/SyncService.js';
import { _invalidateCached } from './common.js';
import { invalidateClientCache, invalidateTransactionsCache } from './ClientApi.js';
import {
  DEFAULT_MARK_CONSUMED_REASON,
  FAENA_BATCH_WRITE_LIMIT,
  chunkArray,
  computeTtlExpiryDate
} from '../../domain/utils/faenaSyncHelpers.js';

let camarasMemoryCache = null;

// Cache for recent dispatched faenas (kept for backward compatibility with callers)
let recentDispatchedCache = null;
let recentDispatchedCacheTime = 0;

function notifyStockUpdated() {
  if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
    window.dispatchEvent(new CustomEvent('app:stock-updated'));
  }
}

async function resolveTtlExpireAt(collectionName, referenceEpochMs = Date.now()) {
  try {
    const policies = await SyncService.getCachedConfig('ttl_policies');
    if (!policies || !policies[collectionName]) return null;
    return computeTtlExpiryDate(policies[collectionName], referenceEpochMs);
  } catch (e) {
    console.warn(`[FaenaApi] No se pudo calcular expireAt para ${collectionName}:`, e);
    return null;
  }
}

/**
 * Listener realtime global DESACTIVADO deliberadamente para proteger la cuota de lecturas de Firebase.
 * En su lugar, la WebApp utiliza sincronización incremental paginada (`SyncService.syncFaena`)
 * + write-through inmediato a IndexedDB (`localDb`), replicando el patrón de Fabrica KMP.
 */
export function initActiveFaenasListener(_db, _uid, _onUpdate) {
  console.log('[Firebase Sync] Listener global onSnapshot deshabilitado (modo delta incremental + caché local).');
}

/** Stop active faenas listener globally (no-op seguro para compatibilidad). */
export function stopActiveFaenasListener() {
  // No hay listener onSnapshot activo; no-op seguro.
}

/**
 * Save detailed faena/carcass data for a specific travel (chunked <= 150 docs/batch).
 */
export async function saveFaenaDetalle(db, uid, faenaRecords) {
  if (!uid) throw new Error('UID is required to save details');
  if (!Array.isArray(faenaRecords) || faenaRecords.length === 0) return;

  const collRef = collection(db, 'faenas_detalle');
  const now = Date.now();
  const recordsToPut = [];

  for (const chunk of chunkArray(faenaRecords, FAENA_BATCH_WRITE_LIMIT)) {
    const batch = writeBatch(db);
    chunk.forEach(record => {
      const newDocRef = record.id ? doc(db, 'faenas_detalle', record.id) : doc(collRef);
      const docId = newDocRef.id;
      const recordData = {
        ...record,
        id: docId,
        ownerUid: uid,
        createdAt: record.createdAt || now,
        updatedAt: now
      };
      batch.set(newDocRef, recordData);
      recordsToPut.push(recordData);
    });
    await batch.commit();
  }

  // Write-Through Cache to Dexie
  if (recordsToPut.length > 0) {
    await localDb.faenas_detalle.bulkPut(
      recordsToPut.map(r => ({
        ...r,
        barcode: r.barcode || null
      }))
    );
  }

  invalidateRecentDispatchedCache();
  notifyStockUpdated();
}

/**
 * Check if a faena PDF was already processed.
 * Consulta primero IndexedDB para evitar lecturas innecesarias a Firestore.
 */
export async function checkIfFaenaExists(db, uid, fileName) {
  if (!fileName) return false;
  try {
    const localMatch = await localDb.faenas_detalle.filter(f => f.fileName === fileName).first();
    if (localMatch) return true;
  } catch (e) {
    console.warn('[FaenaApi] Error buscando fileName en localDb:', e);
  }
  const collRef = collection(db, 'faenas_detalle');
  const q = query(collRef, where('fileName', '==', fileName), limit(1));
  const snapshot = await getDocs(q);
  return !snapshot.empty;
}

/**
 * Check if a tropa already exists (Local-First con fallback a Firestore limit(1)).
 */
export async function checkIfTropaExists(db, uid, tropa) {
  if (!tropa) return false;
  const normalizedTropa = String(tropa).trim();
  try {
    const localMatch = await localDb.faenas_detalle.where('tropa').equals(normalizedTropa).first();
    if (localMatch) return true;
  } catch (e) {
    console.warn('[FaenaApi] Error buscando tropa en localDb:', e);
  }
  const collRef = collection(db, 'faenas_detalle');
  const q = query(collRef, where('tropa', '==', normalizedTropa), limit(1));
  const snapshot = await getDocs(q);
  return !snapshot.empty;
}

/**
 * Invalidate recent dispatched cache when changes occur.
 */
export function invalidateRecentDispatchedCache() {
  recentDispatchedCache = null;
  recentDispatchedCacheTime = 0;
}

/**
 * Fetch faena details from local IndexedDB (0 Firestore reads).
 */
export async function fetchFaenaDetalle(_db, _uid) {
  return localDb.faenas_detalle.toArray();
}

/**
 * Update the status of multiple faena detail records (chunked <= 150 docs/batch).
 */
export async function updateFaenasStatus(db, uid, recordIds, updateData) {
  if (!uid || !recordIds || recordIds.length === 0) return;

  const uniqueIds = Array.from(new Set(recordIds));
  const now = Date.now();
  const fullUpdateData = {
    ...updateData,
    updatedAt: now
  };

  // Si vuelve a estado activo (AVAILABLE / DRAFT), limpiar expireAt explícitamente
  if (fullUpdateData.status === 'AVAILABLE' || fullUpdateData.status === 'DRAFT') {
    fullUpdateData.expireAt = null;
  }

  for (const idChunk of chunkArray(uniqueIds, FAENA_BATCH_WRITE_LIMIT)) {
    const batch = writeBatch(db);
    idChunk.forEach(id => {
      const docRef = doc(db, 'faenas_detalle', id);
      batch.update(docRef, fullUpdateData);
    });
    await batch.commit();
  }

  // Write-Through Cache to Dexie
  const existingItems = await localDb.faenas_detalle.bulkGet(uniqueIds);
  const toPut = [];
  existingItems.forEach(existing => {
    if (existing) {
      toPut.push({
        ...existing,
        ...fullUpdateData
      });
    }
  });
  if (toPut.length > 0) {
    await localDb.faenas_detalle.bulkPut(toPut);
  }

  invalidateRecentDispatchedCache();
  notifyStockUpdated();
}

/**
 * Fetch dispatched faenas (DISPATCHED y RECEIVED) for a client in a date range.
 * Lee exclusivamente desde IndexedDB (0 lecturas a Firestore).
 */
export async function fetchDispatchedFaenasInRange(_db, clientName, startDate, endDate) {
  let faenas = await localDb.faenas_detalle
    .where('status')
    .anyOf(['DISPATCHED', 'RECEIVED'])
    .toArray();

  if (clientName) {
    const q = clientName.toLowerCase();
    faenas = faenas.filter(f => (f.destination || '').toLowerCase() === q);
  }
  if (startDate || endDate) {
    const start = startDate ? new Date(startDate + 'T00:00:00').getTime() : 0;
    const end = endDate ? new Date(endDate + 'T23:59:59').getTime() : Infinity;
    faenas = faenas.filter(f => f.dispatchDate >= start && f.dispatchDate <= end);
  }
  return faenas;
}

/**
 * Move faenas to another camera, recording the event in history (chunked <= 150).
 */
export async function moveFaenasToCamara(db, uid, recordsInfo, camaraId) {
  if (!uid || !recordsInfo || recordsInfo.length === 0) return;
  const now = Date.now();

  for (const chunk of chunkArray(recordsInfo, FAENA_BATCH_WRITE_LIMIT)) {
    const batch = writeBatch(db);
    chunk.forEach(info => {
      const docRef = doc(db, 'faenas_detalle', info.id);
      const movement = {
        id: `MOV_CAM_${info.id}_${now}`,
        type: 'CAMARA',
        typeLabel: 'Movimiento de Cámara',
        from: info.fromCamaraId || null,
        to: camaraId,
        date: now,
        timestamp: now
      };
      batch.update(docRef, {
        camaraId,
        movements: arrayUnion(movement),
        updatedAt: now
      });
    });
    await batch.commit();
  }

  // Write-Through Cache to Dexie
  const ids = recordsInfo.map(i => i.id);
  const existingMap = new Map(
    (await localDb.faenas_detalle.bulkGet(ids)).filter(Boolean).map(item => [item.id, item])
  );
  const toPut = [];
  for (const info of recordsInfo) {
    const existing = existingMap.get(info.id);
    if (existing) {
      const movement = {
        id: `MOV_CAM_${info.id}_${now}`,
        type: 'CAMARA',
        typeLabel: 'Movimiento de Cámara',
        from: info.fromCamaraId || null,
        to: camaraId,
        date: now,
        timestamp: now
      };
      const movements = existing.movements ? [...existing.movements, movement] : [movement];
      toPut.push({
        ...existing,
        camaraId,
        movements,
        updatedAt: now
      });
    }
  }
  if (toPut.length > 0) {
    await localDb.faenas_detalle.bulkPut(toPut);
  }

  invalidateRecentDispatchedCache();
  notifyStockUpdated();
}

/**
 * Marca una o más medias reses AVAILABLE como CONSUMED sin generar despacho ni deuda
 * en cuenta corriente (paridad exacta con `DefaultFaenaRepository.markCarcassesAsConsumed` en KMP).
 */
export async function markCarcassesAsConsumed(db, uid, carcasses, reason = '', operatorName = 'Administrador') {
  if (!uid) throw new Error('UID es requerido para marcar medias reses como consumidas');
  if (!Array.isArray(carcasses) || carcasses.length === 0) return { consumedCount: 0 };

  const dedupMap = new Map();
  for (const c of carcasses) {
    if (c && c.id && String(c.status || 'AVAILABLE').toUpperCase() === 'AVAILABLE') {
      dedupMap.set(c.id, c);
    }
  }
  const targets = Array.from(dedupMap.values());
  if (targets.length === 0) {
    throw new Error('Ninguna media res seleccionada está disponible para marcar como consumida.');
  }

  const now = Date.now();
  const cleanReason = String(reason || '').trim() || DEFAULT_MARK_CONSUMED_REASON;
  const expireAt = await resolveTtlExpireAt('faenas_detalle', now);

  const localUpdates = [];
  for (const chunk of chunkArray(targets, FAENA_BATCH_WRITE_LIMIT)) {
    const batch = writeBatch(db);
    chunk.forEach(c => {
      const movement = {
        id: `MOV_CON_${c.id}_${now}`,
        type: 'CONSUMO_HISTORICO',
        typeLabel: 'Consumo Histórico (Sin Despacho)',
        description: `Marcada como consumida sin despacho ni impacto en cuenta corriente. Motivo: ${cleanReason}`,
        origin: c.camaraId || null,
        from: c.camaraId || null,
        to: 'CONSUMED',
        weight: c.kg,
        operator: operatorName || 'Administrador',
        date: now,
        timestamp: now
      };
      const docRef = doc(db, 'faenas_detalle', c.id);
      const patch = {
        status: 'CONSUMED',
        destination: null,
        destinationClientId: null,
        dispatchPrice: null,
        dispatchDate: null,
        expireAt,
        updatedAt: now
      };
      batch.update(docRef, {
        ...patch,
        movements: arrayUnion(movement)
      });
      localUpdates.push({
        ...c,
        ...patch,
        movements: [...(c.movements || []), movement]
      });
    });
    await batch.commit();
  }

  if (localUpdates.length > 0) {
    await localDb.faenas_detalle.bulkPut(localUpdates);
  }

  invalidateRecentDispatchedCache();
  notifyStockUpdated();
  return { consumedCount: localUpdates.length, reason: cleanReason };
}

/**
 * Anula el despacho de una o más medias reses en estado DISPATCHED:
 * - Restituye el estado a AVAILABLE, limpia destino/precio/fecha/expireAt.
 * - Registra movimiento `ANULACION_DESPACHO`.
 * - Genera transacción `PAYMENT` de devolución en la cuenta corriente del cliente si corresponde.
 * (Paridad con `DefaultFaenaRepository.revertDispatchedCarcasses` en KMP).
 */
export async function revertDispatchedCarcasses(db, uid, carcasses, reason, operatorName = 'Administrador') {
  if (!uid) throw new Error('UID es requerido para anular despachos');
  const cleanReason = String(reason || '').trim();
  if (!cleanReason) throw new Error('Debe indicar un motivo para anular el despacho.');
  if (!Array.isArray(carcasses) || carcasses.length === 0) return { revertedCount: 0, refundsCreated: 0 };

  const dedupMap = new Map();
  for (const c of carcasses) {
    if (c && c.id && String(c.status || '').toUpperCase() === 'DISPATCHED') {
      dedupMap.set(c.id, c);
    }
  }
  const targets = Array.from(dedupMap.values());
  if (targets.length === 0) {
    throw new Error('Solo se pueden anular medias reses en estado Despachada (no recibidas en sucursal).');
  }

  const now = Date.now();
  const localClients = await localDb.clientes.toArray();
  const clientByName = new Map(
    localClients
      .filter(cl => cl && cl.name)
      .map(cl => [String(cl.name).trim().toLowerCase(), cl])
  );

  // Agrupar por cliente para emitir devolución en cuenta corriente si hubo precio de despacho
  const refundsByClient = new Map();
  for (const c of targets) {
    let clientId = c.destinationClientId || null;
    if (!clientId && c.destination) {
      const matched = clientByName.get(String(c.destination).trim().toLowerCase());
      if (matched) clientId = matched.id;
    }
    if (!clientId) continue;

    // Buscar precio: campo `dispatchPrice` o último movimiento `DISPATCH` con `price`
    let unitPrice = Number(c.dispatchPrice) || 0;
    if (unitPrice <= 0 && Array.isArray(c.movements)) {
      const lastDispatchMov = [...c.movements]
        .reverse()
        .find(m => m && (m.type === 'DISPATCH' || m.type === 'DESTINATION') && Number(m.price) > 0);
      if (lastDispatchMov) unitPrice = Number(lastDispatchMov.price) || 0;
    }

    const kg = Number(c.kg) || 0;
    const itemAmount = kg * unitPrice;
    if (!refundsByClient.has(clientId)) {
      refundsByClient.set(clientId, { clientId, destName: c.destination || 'Cliente', items: [], totalRefund: 0 });
    }
    const entry = refundsByClient.get(clientId);
    entry.items.push(c);
    if (itemAmount > 0) entry.totalRefund += itemAmount;
  }

  const transColl = collection(db, 'transactions');
  const localUpdates = [];
  const refundTxsForCache = [];
  const chunks = chunkArray(targets, FAENA_BATCH_WRITE_LIMIT);
  let refundsCreated = 0;

  for (let idx = 0; idx < chunks.length; idx++) {
    const chunk = chunks[idx];
    const batch = writeBatch(db);

    chunk.forEach(c => {
      const movement = {
        id: `MOV_REV_${c.id}_${now}`,
        type: 'ANULACION_DESPACHO',
        typeLabel: 'Anulación de Despacho',
        description: `Despacho a '${c.destination || 'Cliente'}' anulado. Restituida a stock disponible. Motivo: ${cleanReason}`,
        from: c.destination || null,
        to: c.camaraId || 'Stock',
        weight: c.kg,
        pricePerKg: c.dispatchPrice || null,
        operator: operatorName || 'Administrador',
        date: now,
        timestamp: now
      };
      const patch = {
        status: 'AVAILABLE',
        destination: null,
        destinationClientId: null,
        dispatchPrice: null,
        dispatchDate: null,
        expireAt: null,
        updatedAt: now
      };
      batch.update(doc(db, 'faenas_detalle', c.id), {
        ...patch,
        movements: arrayUnion(movement)
      });
      localUpdates.push({
        ...c,
        ...patch,
        movements: [...(c.movements || []), movement]
      });
    });

    // Adjuntar transacciones de devolución en el último lote para atomicidad
    if (idx === chunks.length - 1) {
      for (const refund of refundsByClient.values()) {
        if (refund.totalRefund > 0) {
          const identifiers = refund.items
            .map(i => `T${i.tropa}-G${i.garron}`)
            .join(', ');
          const txRef = doc(transColl);
          const refundPayload = {
            clientId: refund.clientId,
            type: 'PAYMENT',
            amount: refund.totalRefund,
            description: `Anulación Despacho Faena: ${refund.items.length} medias reses [${identifiers}]. Motivo: ${cleanReason}`,
            date: now,
            createdAt: now,
            updatedAt: now
          };
          batch.set(txRef, refundPayload);
          refundTxsForCache.push({ id: txRef.id, ...refundPayload });
          refundsCreated++;
        }
      }
    }

    await batch.commit();
  }

  if (localUpdates.length > 0) {
    await localDb.faenas_detalle.bulkPut(localUpdates);
  }

  if (refundTxsForCache.length > 0) {
    try {
      await localDb.transactions.bulkPut(refundTxsForCache);
    } catch (txDbErr) {
      console.warn('[FaenaApi] Error en write-through de reembolsos locales:', txDbErr);
    }
  }

  invalidateRecentDispatchedCache();
  invalidateTransactionsCache();
  invalidateClientCache();
  notifyStockUpdated();
  return { revertedCount: localUpdates.length, refundsCreated };
}

/**
 * ACHURAS STOCK API (Local-First con IndexedDB + Write-Through + TTL expireAt)
 */
export async function addAchurasBatch(db, uid, tropa, date, quantity) {
  if (!uid) throw new Error('UID is required to add achuras');
  const now = Date.now();
  const payload = {
    ownerUid: uid,
    tropa: String(tropa || ''),
    date: date || now,
    initialQuantity: Number(quantity) || 0,
    availableQuantity: Number(quantity) || 0,
    expireAt: null,
    createdAt: now,
    updatedAt: now
  };
  const collRef = collection(db, 'achuras_stock');
  const docRef = await addDoc(collRef, payload);

  await localDb.achuras_stock.put({ id: docRef.id, ...payload });
  _invalidateCached('achuras_stock');
  notifyStockUpdated();
  return docRef.id;
}

export async function fetchAchurasStock(_db, _uid) {
  // Local-First desde IndexedDB (sincronizado incrementalmente por SyncService.syncAchurasStock)
  const allLocal = await localDb.achuras_stock.toArray();
  return allLocal
    .filter(d => (Number(d.availableQuantity) || 0) > 0)
    .sort((a, b) => (a.date || 0) - (b.date || 0));
}

export async function consumeAchuras(db, uid, quantityToConsume) {
  if (!uid) throw new Error('UID is required to consume achuras');

  // Fetch available batches sorted by date (FIFO) from IndexedDB
  const batches = await fetchAchurasStock(db, uid);

  const totalAvailable = batches.reduce((sum, b) => sum + (Number(b.availableQuantity) || 0), 0);
  if (totalAvailable < quantityToConsume) {
    throw new Error(`Stock insuficiente de achuras. Disponible: ${totalAvailable}, Requerido: ${quantityToConsume}`);
  }

  let remainingToConsume = quantityToConsume;
  const now = Date.now();
  const expireAt = await resolveTtlExpireAt('achuras_stock', now);
  const updates = [];

  for (const b of batches) {
    if (remainingToConsume <= 0) break;
    const avail = Number(b.availableQuantity) || 0;
    if (avail <= remainingToConsume) {
      updates.push({
        lot: b,
        patch: { availableQuantity: 0, expireAt, updatedAt: now }
      });
      remainingToConsume -= avail;
    } else {
      updates.push({
        lot: b,
        patch: { availableQuantity: avail - remainingToConsume, updatedAt: now }
      });
      remainingToConsume = 0;
    }
  }

  for (const chunk of chunkArray(updates, FAENA_BATCH_WRITE_LIMIT)) {
    const batch = writeBatch(db);
    chunk.forEach(({ lot, patch }) => {
      batch.update(doc(db, 'achuras_stock', lot.id), patch);
    });
    await batch.commit();
  }

  if (updates.length > 0) {
    await localDb.achuras_stock.bulkPut(updates.map(({ lot, patch }) => ({ ...lot, ...patch })));
  }
  _invalidateCached('achuras_stock');
  notifyStockUpdated();
}

/**
 * Marca lotes de achuras seleccionados como consumidos (availableQuantity = 0) sin generar
 * despacho ni deuda en cuenta corriente (paridad con `DefaultFaenaRepository.markAchurasAsConsumed`).
 */
export async function markAchurasAsConsumed(db, uid, achurasLots, reason = '') {
  if (!uid) throw new Error('UID es requerido para marcar achuras como consumidas');
  if (!Array.isArray(achurasLots) || achurasLots.length === 0) return { consumedLotsCount: 0, totalJuegos: 0 };

  const dedupMap = new Map();
  for (const lot of achurasLots) {
    if (lot && lot.id && (Number(lot.availableQuantity) || 0) > 0) {
      dedupMap.set(lot.id, lot);
    }
  }
  const targets = Array.from(dedupMap.values());
  if (targets.length === 0) {
    throw new Error('Ningún lote de achuras seleccionado tiene stock disponible.');
  }

  const now = Date.now();
  const cleanReason = String(reason || '').trim() || DEFAULT_MARK_CONSUMED_REASON;
  const expireAt = await resolveTtlExpireAt('achuras_stock', now);
  const totalJuegos = targets.reduce((sum, l) => sum + (Number(l.availableQuantity) || 0), 0);

  const patch = {
    availableQuantity: 0,
    expireAt,
    updatedAt: now
  };

  for (const chunk of chunkArray(targets, FAENA_BATCH_WRITE_LIMIT)) {
    const batch = writeBatch(db);
    chunk.forEach(lot => {
      batch.update(doc(db, 'achuras_stock', lot.id), patch);
    });
    await batch.commit();
  }

  await localDb.achuras_stock.bulkPut(targets.map(lot => ({ ...lot, ...patch })));
  _invalidateCached('achuras_stock');
  notifyStockUpdated();
  return { consumedLotsCount: targets.length, totalJuegos, reason: cleanReason };
}

/**
 * CONFIG API (Camaras de Frio) — Caché persistente en IndexedDB de 6 horas
 */
export async function fetchCamaras(db) {
  const cachedLocal = await SyncService.getCachedConfig('camaras');
  if (Array.isArray(cachedLocal)) {
    return cachedLocal;
  }

  const docRef = doc(db, 'config', 'camaras');
  const docSnap = await getDoc(docRef);
  const list = docSnap.exists() && Array.isArray(docSnap.data().list) ? docSnap.data().list : [];
  await SyncService.setCachedConfig('camaras', 'config_camaras', list);
  return list;
}

export async function saveCamaras(db, camarasList) {
  const docRef = doc(db, 'config', 'camaras');
  await setDoc(docRef, { list: camarasList, updatedAt: Date.now() });
  await SyncService.setCachedConfig('camaras', 'config_camaras', camarasList);
}

/** Execute a unified dispatch committing changes in safe chunks (<= 150 carcasses/batch) */
export async function executeUnifiedDispatch(db, uid, {
  clientId,
  destName,
  priceListId,
  isNewClient,
  shouldLinkClient,
  providerToUpdate,
  isNewProvider,
  customerTransaction,
  providerTransaction,
  rawMaterialBatches,
  carcassesToUpdate
}) {
  const now = Date.now();
  const expireAt = await resolveTtlExpireAt('faenas_detalle', now);
  const carcassList = Array.isArray(carcassesToUpdate) ? carcassesToUpdate : [];
  const carcassChunks = chunkArray(carcassList, FAENA_BATCH_WRITE_LIMIT);
  const firstBatchCarcasses = carcassChunks.length > 0 ? carcassChunks[0] : [];

  const primaryBatch = writeBatch(db);

  // 1. Create or link client
  if (isNewClient) {
    const clientRef = doc(db, 'clientes', clientId);
    primaryBatch.set(clientRef, {
      name: destName,
      priceListId: priceListId || null,
      createdAt: now,
      updatedAt: now
    });
  } else if (shouldLinkClient && priceListId) {
    const clientRef = doc(db, 'clientes', clientId);
    primaryBatch.update(clientRef, { priceListId, updatedAt: now });
  }

  // 2. Save/Update provider
  if (providerToUpdate && providerToUpdate.id != null) {
    const providerRef = doc(db, 'proveedores', String(providerToUpdate.id));
    if (isNewProvider) {
      primaryBatch.set(providerRef, {
        ...providerToUpdate,
        createdAt: now,
        updatedAt: now
      });
    } else {
      primaryBatch.update(providerRef, {
        balance: providerToUpdate.balance,
        updatedAt: now
      });
    }
  }

  // 3. Add customer transaction
  const createdTxsForCache = [];
  if (customerTransaction) {
    const custTxRef = doc(collection(db, 'transactions'));
    const custTxPayload = { ...customerTransaction, createdAt: now, updatedAt: now };
    primaryBatch.set(custTxRef, custTxPayload);
    createdTxsForCache.push({ id: custTxRef.id, ...custTxPayload });
  }

  // 4. Add provider transaction
  if (providerTransaction) {
    const provTxRef = doc(collection(db, 'transactions'));
    const provTxPayload = { ...providerTransaction, createdAt: now, updatedAt: now };
    primaryBatch.set(provTxRef, provTxPayload);
    createdTxsForCache.push({ id: provTxRef.id, ...provTxPayload });
  }

  // 5. Save raw material batches
  if (rawMaterialBatches && rawMaterialBatches.length > 0) {
    rawMaterialBatches.forEach(rmb => {
      const rmbRef = doc(db, 'frigorifico_entries', `RAW_${rmb.id}`);
      primaryBatch.set(rmbRef, { ...rmb, updatedAt: now });
    });
  }

  // 6. Update first chunk of carcasses atomically alongside accounting writes
  const buildCarcassPatch = (c) => ({
    status: 'DISPATCHED',
    destination: destName,
    destinationClientId: clientId || null,
    dispatchPrice: c.dispatchPrice != null ? Number(c.dispatchPrice) : null,
    dispatchDate: now,
    movements: c.movements,
    updatedAt: now,
    expireAt
  });

  firstBatchCarcasses.forEach(c => {
    primaryBatch.update(doc(db, 'faenas_detalle', c.id), buildCarcassPatch(c));
  });

  await primaryBatch.commit();

  // Commit any remaining carcass chunks if > 150 carcasses were dispatched together
  for (let i = 1; i < carcassChunks.length; i++) {
    const extraBatch = writeBatch(db);
    carcassChunks[i].forEach(c => {
      extraBatch.update(doc(db, 'faenas_detalle', c.id), buildCarcassPatch(c));
    });
    await extraBatch.commit();
  }

  // Write-Through Cache to Dexie for Clientes
  if (isNewClient) {
    await localDb.clientes.put({
      id: clientId,
      name: destName,
      priceListId: priceListId || null,
      createdAt: now,
      updatedAt: now
    });
  } else if (shouldLinkClient && priceListId) {
    const existing = await localDb.clientes.get(clientId);
    if (existing) {
      await localDb.clientes.put({
        ...existing,
        priceListId,
        updatedAt: now
      });
    }
  }

  // Write-Through Cache to Dexie for Carcasses
  if (carcassList.length > 0) {
    const existingMap = new Map(
      (await localDb.faenas_detalle.bulkGet(carcassList.map(c => c.id)))
        .filter(Boolean)
        .map(item => [item.id, item])
    );
    const toPut = [];
    for (const c of carcassList) {
      const existing = existingMap.get(c.id);
      if (existing) {
        toPut.push({
          ...existing,
          ...buildCarcassPatch(c)
        });
      }
    }
    if (toPut.length > 0) {
      await localDb.faenas_detalle.bulkPut(toPut);
    }
  }

  if (createdTxsForCache.length > 0) {
    try {
      await localDb.transactions.bulkPut(createdTxsForCache);
    } catch (txDbErr) {
      console.warn('[FaenaApi] Error en write-through de transactions locales:', txDbErr);
    }
  }

  invalidateRecentDispatchedCache();
  invalidateTransactionsCache();
  invalidateClientCache();
  notifyStockUpdated();
}

/** Update category and history comments of a specific carcass item */
export async function updateFaenaCategory(db, id, category, comments) {
  const docRef = doc(db, 'faenas_detalle', id);
  const now = Date.now();
  const updateData = {
    category,
    standardizedCategory: category,
    comments,
    updatedAt: now
  };
  await updateDoc(docRef, updateData);

  // Write-Through Cache to Dexie
  const existing = await localDb.faenas_detalle.get(id);
  if (existing) {
    await localDb.faenas_detalle.put({
      ...existing,
      ...updateData
    });
  }

  invalidateRecentDispatchedCache();
  notifyStockUpdated();
}

/**
 * Reassign the destination of a dispatched carcass, adjusting the client debt transactions atomically.
 */
export async function updateCarcassDestination(db, uid, carcassId, newDestination, newPrice) {
  const carcass = await localDb.faenas_detalle.get(carcassId);
  if (!carcass) throw new Error('No se encontró la res en la base de datos local.');

  const oldDestination = carcass.destination;
  if (!oldDestination) throw new Error('Esta res no tiene un destino previo registrado.');

  const localClients = await localDb.clientes.toArray();

  // Find IDs for old and new clients
  const oldClient = localClients.find(c => c.name.toLowerCase() === oldDestination.toLowerCase());
  const oldClientId = carcass.destinationClientId || (oldClient ? oldClient.id : null);

  const matchedNewClient = localClients.find(c => c.name.toLowerCase() === newDestination.toLowerCase());
  const newClientId = matchedNewClient ? matchedNewClient.id : `CUST_${Date.now()}`;
  const isNewNewClient = !matchedNewClient;

  // Find the original debt transaction for the old client that contains this carcass
  let originalTx = null;
  const transColl = collection(db, 'transactions');

  if (oldClientId) {
    const q = query(transColl, where('clientId', '==', oldClientId), where('type', '==', 'DEBT'));
    const txSnapshot = await getDocs(q);
    for (const docSnap of txSnapshot.docs) {
      const tx = docSnap.data();
      if (tx.breakout && tx.breakout.some(item => item.id === carcassId)) {
        originalTx = { id: docSnap.id, ...tx };
        break;
      }
    }
  }

  const batch = writeBatch(db);
  const now = Date.now();

  // Create new client if it doesn't exist
  if (isNewNewClient) {
    const clientRef = doc(db, 'clientes', newClientId);
    batch.set(clientRef, {
      name: newDestination,
      priceListId: null,
      createdAt: now,
      updatedAt: now
    });
  }

  // Adjust/Split/Move the transaction
  const itemTotal = carcass.kg * newPrice;
  const newTxBreakoutItem = {
    id: carcassId,
    garron: carcass.garron,
    weight: carcass.kg,
    price: newPrice,
    total: itemTotal
  };

  if (originalTx) {
    const remainingBreakout = (originalTx.breakout || []).filter(item => item.id !== carcassId);

    if (remainingBreakout.length > 0) {
      const oldItemTotal = (originalTx.breakout || []).find(item => item.id === carcassId)?.total || 0;
      const newOldAmount = Math.max(0, (originalTx.amount || 0) - oldItemTotal);

      const originalTxRef = doc(db, 'transactions', originalTx.id);
      batch.update(originalTxRef, {
        amount: newOldAmount,
        breakout: remainingBreakout,
        updatedAt: now
      });

      const newTxRef = doc(transColl);
      batch.set(newTxRef, {
        clientId: newClientId,
        type: 'DEBT',
        amount: itemTotal,
        description: `Reasignado: Despacho de 1 res (Garrón #${carcass.garron}, ${carcass.kg.toFixed(1)} kg) a "${newDestination}" (Origen anterior: "${oldDestination}")`,
        breakout: [newTxBreakoutItem],
        date: now,
        createdAt: now,
        updatedAt: now
      });
    } else {
      const originalTxRef = doc(db, 'transactions', originalTx.id);
      batch.update(originalTxRef, {
        clientId: newClientId,
        amount: itemTotal,
        description: `Reasignado: Despacho de 1 res (Garrón #${carcass.garron}, ${carcass.kg.toFixed(1)} kg) a "${newDestination}" (Origen anterior: "${oldDestination}")`,
        breakout: [newTxBreakoutItem],
        updatedAt: now
      });
    }
  } else {
    const newTxRef = doc(transColl);
    batch.set(newTxRef, {
      clientId: newClientId,
      type: 'DEBT',
      amount: itemTotal,
      description: `Reasignado: Despacho de 1 res (Garrón #${carcass.garron}, ${carcass.kg.toFixed(1)} kg) a "${newDestination}"`,
      breakout: [newTxBreakoutItem],
      date: now,
      createdAt: now,
      updatedAt: now
    });
  }

  // Update carcass destination and add to history
  const carcassRef = doc(db, 'faenas_detalle', carcassId);
  const updatedMovements = [...(carcass.movements || [])];
  updatedMovements.push({
    type: 'DESTINATION',
    from: oldDestination,
    to: newDestination,
    date: now,
    timestamp: now,
    price: newPrice
  });

  const carcassUpdate = {
    destination: newDestination,
    destinationClientId: newClientId,
    dispatchPrice: Number(newPrice) || carcass.dispatchPrice || null,
    movements: updatedMovements,
    updatedAt: now
  };
  batch.update(carcassRef, carcassUpdate);

  await batch.commit();

  if (isNewNewClient) {
    await localDb.clientes.put({
      id: newClientId,
      name: newDestination,
      priceListId: null,
      createdAt: now,
      updatedAt: now
    });
  }

  await localDb.faenas_detalle.put({
    ...carcass,
    ...carcassUpdate
  });

  invalidateTransactionsCache();
  invalidateClientCache();
  invalidateRecentDispatchedCache();
  notifyStockUpdated();
}
