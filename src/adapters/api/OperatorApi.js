// src/api/OperatorApi.js
import { collection, getDocs, doc, updateDoc, addDoc } from 'firebase/firestore';
import { localDb } from '../../frameworks/db/localDb.js';
import { SyncService } from '../../frameworks/services/SyncService.js';
import { _getCached, _setCached, _invalidateCached, TTL_5MIN, TTL_10MIN, tagFirestoreError } from './common.js';

const OPERATORS_CONFIG_KEY = 'check_operators';
const OPERATORS_PERSISTENT_TTL_MS = 6 * 60 * 60 * 1000; // 6 horas (reduce lecturas en Plan Spark)

/**
 * CHECK OPERATORS API
 * Estrategia Local-First con caché persistente de 6h en IndexedDB (`app_config`)
 * para evitar lecturas redundantes en Firestore (Plan Spark) y degradar con caché local ante bloqueos.
 */
export async function fetchOperators(db) {
  const cacheKey = OPERATORS_CONFIG_KEY;
  const cached = _getCached(cacheKey);
  if (cached) return cached;

  let persistedRecord = null;
  try {
    persistedRecord = await localDb.app_config.get(OPERATORS_CONFIG_KEY);
    if (
      persistedRecord &&
      Array.isArray(persistedRecord.value) &&
      (Date.now() - (persistedRecord.updatedAt || 0)) < OPERATORS_PERSISTENT_TTL_MS
    ) {
      _setCached(cacheKey, persistedRecord.value, TTL_10MIN);
      return persistedRecord.value;
    }
  } catch (dbErr) {
    console.warn('[OperatorApi] No se pudo leer caché local de check_operators:', dbErr);
  }

  try {
    const collRef = collection(db, 'check_operators');
    const snapshot = await getDocs(collRef);
    const result = snapshot.docs.map(docSnap => ({ id: docSnap.id, ...docSnap.data() }));
    _setCached(cacheKey, result, TTL_10MIN);
    try {
      await localDb.app_config.put({
        key: OPERATORS_CONFIG_KEY,
        value: result,
        updatedAt: Date.now()
      });
    } catch (dbWriteErr) {
      console.warn('[OperatorApi] No se pudo guardar caché local de check_operators:', dbWriteErr);
    }
    return result;
  } catch (err) {
    tagFirestoreError(err, 'check_operators');
    if (persistedRecord && Array.isArray(persistedRecord.value)) {
      console.warn(
        '[OperatorApi] Fallo al leer check_operators en Firestore; usando caché local persistente:',
        err?.code || err?.message || err
      );
      _setCached(cacheKey, persistedRecord.value, TTL_5MIN);
      return persistedRecord.value;
    }
    throw err;
  }
}

export async function saveOperator(db, operatorData) {
  const now = Date.now();
  try {
    let savedRecord;
    if (operatorData.id) {
      const docRef = doc(db, 'check_operators', operatorData.id);
      const payload = { ...operatorData, updatedAt: now };
      await updateDoc(docRef, payload);
      savedRecord = { ...payload, id: operatorData.id };
    } else {
      const collRef = collection(db, 'check_operators');
      const payload = { ...operatorData, createdAt: now, updatedAt: now };
      const docRef = await addDoc(collRef, payload);
      savedRecord = { ...payload, id: docRef.id };
    }

    _invalidateCached(OPERATORS_CONFIG_KEY);
    // Actualizar caché local write-through para evitar re-escanear la colección completa
    try {
      const persisted = await localDb.app_config.get(OPERATORS_CONFIG_KEY);
      if (persisted && Array.isArray(persisted.value)) {
        const idx = persisted.value.findIndex(o => o.id === savedRecord.id);
        const updatedList = idx >= 0
          ? persisted.value.map((o, i) => (i === idx ? { ...o, ...savedRecord } : o))
          : [...persisted.value, savedRecord];
        await localDb.app_config.put({
          key: OPERATORS_CONFIG_KEY,
          value: updatedList,
          updatedAt: now
        });
        _setCached(OPERATORS_CONFIG_KEY, updatedList, TTL_10MIN);
      } else {
        await localDb.app_config.delete(OPERATORS_CONFIG_KEY);
      }
    } catch (dbErr) {
      console.warn('[OperatorApi] No se pudo actualizar caché local de check_operators:', dbErr);
    }

    return savedRecord.id;
  } catch (err) {
    throw tagFirestoreError(err, 'check_operators');
  }
}

async function ensureOperatorTransactionsSynced() {
  try {
    await SyncService.syncOperatorTransactions({ force: false, notify: false });
  } catch (err) {
    const localCount = await localDb.operator_transactions.count().catch(() => 0);
    if (localCount > 0) {
      console.warn('[OperatorApi] Firestore bloqueado al sincronizar operator_transactions; usando caché local:', err?.code || err?.message);
      return;
    }
    throw tagFirestoreError(err, 'operator_transactions');
  }
}

export async function fetchOperatorTransactions(db, operatorId) {
  await ensureOperatorTransactionsSynced();
  return localDb.operator_transactions.where('operatorId').equals(operatorId).toArray();
}

export async function fetchAllOperatorTransactions(db) {
  const cacheKey = 'operator_transactions:all';
  const cached = _getCached(cacheKey);
  if (cached) return cached;
  await ensureOperatorTransactionsSynced();
  const result = await localDb.operator_transactions.toArray();
  _setCached(cacheKey, result, TTL_5MIN);
  return result;
}

export async function addOperatorTransaction(db, transactionRecord) {
  const now = Date.now();
  const payload = { ...transactionRecord, createdAt: now, updatedAt: now };
  try {
    const collRef = collection(db, 'operator_transactions');
    const docRef = await addDoc(collRef, payload);
    try {
      await localDb.operator_transactions.put({ id: docRef.id, ...payload });
    } catch (dbErr) {
      console.warn('[OperatorApi] Error en write-through de operator_transaction local:', dbErr);
    }
    _invalidateCached('operator_transactions:all');
  } catch (err) {
    throw tagFirestoreError(err, 'operator_transactions');
  }
}
