// src/api/LogisticsApi.js
import { collection, getDocs, doc, setDoc, deleteDoc, getDoc, query, where, limit, startAfter } from 'firebase/firestore';
import { db, auth } from '../../firebase.js';
import { localDb } from '../../frameworks/db/localDb.js';
import {
  TTL_10MIN,
  TTL_6H,
  getOrFetchPersistentConfig,
  invalidatePersistentConfig,
  tagFirestoreError
} from './common.js';

const MASTER_DATA_COLLECTION = 'master_data';
const TRAVELS_COLLECTION = 'travels';

function getUserId() {
  return auth.currentUser ? auth.currentUser.uid : 'unknown_user';
}

/**
 * Parses the stringified 'data' field from a Firebase document.
 */
function parseData(docSnapshot) {
  const docData = docSnapshot.data();
  if (!docData || !docData.data) return null;
  try {
    return JSON.parse(docData.data);
  } catch (e) {
    console.error(`Error parsing data for doc ${docSnapshot.id}:`, e);
    return null;
  }
}

/**
 * Creates the payload for Master Data
 */
function createMasterDataPayload(id, type, domainObject) {
  return {
    id: `${type}_${id}`,
    type: type,
    updatedAt: Date.now(),
    userId: getUserId(),
    data: JSON.stringify(domainObject)
  };
}

/**
 * Creates the payload for Travels
 */
function createTravelPayload(domainObject) {
  return {
    id: String(domainObject.id),
    updatedAt: Date.now(),
    userId: getUserId(),
    data: JSON.stringify(domainObject)
  };
}

// -- MASTER DATA (Drivers, Trailers, Trucks, Config) --

export async function fetchMasterDataByType(type) {
  const cacheKey = `master_data:${type}`;
  return getOrFetchPersistentConfig(
    cacheKey,
    async () => {
      const colRef = collection(db, MASTER_DATA_COLLECTION);
      const q = query(colRef, where('type', '==', type));
      const snapshot = await getDocs(q);
      const results = [];
      snapshot.forEach(docSnap => {
        const parsed = parseData(docSnap);
        if (parsed) results.push(parsed);
      });
      return results;
    },
    { memoryTtlMs: TTL_10MIN, persistentTtlMs: TTL_6H, collectionName: MASTER_DATA_COLLECTION, isValid: Array.isArray }
  );
}

export async function fetchProducersPaginated(limitCount = 20, lastVisibleDoc = null) {
  const colRef = collection(db, MASTER_DATA_COLLECTION);
  let q;
  if (lastVisibleDoc) {
    q = query(colRef, where('type', '==', 'PRODUCER'), startAfter(lastVisibleDoc), limit(limitCount));
  } else {
    q = query(colRef, where('type', '==', 'PRODUCER'), limit(limitCount));
  }
  
  const snapshot = await getDocs(q);
  const results = [];
  let newLastVisible = null;
  
  if (!snapshot.empty) {
    newLastVisible = snapshot.docs[snapshot.docs.length - 1];
    snapshot.forEach(docSnap => {
      const parsed = parseData(docSnap);
      if (parsed) results.push(parsed);
    });
  }
  
  return { results, lastVisible: newLastVisible, hasMore: snapshot.docs.length === limitCount };
}

export async function fetchDrivers() {
  return fetchMasterDataByType('DRIVER');
}

export async function fetchTrailers() {
  return fetchMasterDataByType('TRAILER');
}

export async function fetchTrucks() {
  return fetchMasterDataByType('TRUCK');
}

export async function saveMasterData(id, type, domainObject) {
  const docId = `${type}_${id}`;
  const payload = createMasterDataPayload(id, type, domainObject);
  try {
    await setDoc(doc(db, MASTER_DATA_COLLECTION, docId), payload);
  } catch (err) {
    throw tagFirestoreError(err, MASTER_DATA_COLLECTION);
  }
  const keysToClear = [`master_data:${type}`];
  if (type === 'APP_CONFIG') {
    keysToClear.push('logistics_app_config');
  }
  await invalidatePersistentConfig(...keysToClear);
  return domainObject;
}

export async function deleteMasterData(id, type) {
  const docId = `${type}_${id}`;
  try {
    await deleteDoc(doc(db, MASTER_DATA_COLLECTION, docId));
  } catch (err) {
    throw tagFirestoreError(err, MASTER_DATA_COLLECTION);
  }
  await invalidatePersistentConfig(`master_data:${type}`);
}

// -- CONFIGURATION --

export async function getAppConfig() {
  const cacheKey = 'logistics_app_config';
  const defaultConfig = {
    id: 'default',
    defaultDriverPricePerKmSimple: 150.0,
    defaultDriverPricePerKmDouble: 200.0,
    defaultFreightPricePerKm: 500.0,
    fuelPrice: 1000.0,
    simulationFreightPriceSimple: 2500.0,
    simulationFreightPriceDouble: 3100.0
  };

  return getOrFetchPersistentConfig(
    cacheKey,
    async () => {
      const docRef = doc(db, MASTER_DATA_COLLECTION, 'APP_CONFIG_default');
      const docSnap = await getDoc(docRef);
      if (docSnap.exists()) {
        const config = parseData(docSnap);
        if (config) return config;
      }
      return defaultConfig;
    },
    { memoryTtlMs: TTL_10MIN, persistentTtlMs: TTL_6H, collectionName: MASTER_DATA_COLLECTION }
  );
}

// -- TRAVELS (Local-First desde IndexedDB `localDb.travels`, 0 lecturas Firestore) --

export async function fetchTravels() {
  try {
    const localTravels = await localDb.travels.toArray();
    if (localTravels.length > 0) {
      return localTravels;
    }
  } catch (dbErr) {
    console.warn('[LogisticsApi] Error leyendo travels locales:', dbErr);
  }

  try {
    const colRef = collection(db, TRAVELS_COLLECTION);
    const snapshot = await getDocs(colRef);
    const results = [];
    snapshot.forEach(docSnap => {
      const parsed = parseData(docSnap);
      if (parsed) results.push({ ...parsed, id: String(parsed.id || docSnap.id), updatedAt: docSnap.data()?.updatedAt || Date.now() });
    });
    if (results.length > 0) {
      await localDb.travels.bulkPut(results).catch(() => {});
    }
    return results;
  } catch (err) {
    throw tagFirestoreError(err, TRAVELS_COLLECTION);
  }
}

export async function saveTravel(domainObject) {
  const payload = createTravelPayload(domainObject);
  try {
    await setDoc(doc(db, TRAVELS_COLLECTION, payload.id), payload);
  } catch (err) {
    throw tagFirestoreError(err, TRAVELS_COLLECTION);
  }
  try {
    await localDb.travels.put({ ...domainObject, id: String(payload.id), updatedAt: payload.updatedAt });
  } catch {}
  return domainObject;
}

export async function deleteTravel(id) {
  try {
    await deleteDoc(doc(db, TRAVELS_COLLECTION, String(id)));
  } catch (err) {
    throw tagFirestoreError(err, TRAVELS_COLLECTION);
  }
  try {
    await localDb.travels.delete(String(id));
  } catch {}
}
