// src/api/TravelApi.js
import { collection, getDocs, doc, updateDoc, setDoc, query, where, deleteDoc } from 'firebase/firestore';
import { localDb } from '../../frameworks/db/localDb.js';
import {
  TTL_5MIN,
  TTL_10MIN,
  TTL_6H,
  getOrFetchPersistentConfig,
  invalidatePersistentConfig,
  parseFirestoreDoc,
  fetchAndParseRootCollection,
  tagFirestoreError
} from './common.js';

export async function fetchTravels(db, uid) {
  return localDb.travels.toArray();
}

export async function fetchBuys(db, uid) {
  return fetchAndParseRootCollection(db, uid, 'buys');
}

export async function fetchTrucks(db, uid) {
  if (!uid) throw new Error("UID is required to fetch data");
  return getOrFetchPersistentConfig(
    'master_data:TRUCK',
    async () => {
      const collRef = collection(db, 'master_data');
      const q = query(collRef, where('type', '==', 'TRUCK'));
      const snapshot = await getDocs(q);
      return snapshot.docs.map(docSnap => parseFirestoreDoc(docSnap)).filter(Boolean);
    },
    { memoryTtlMs: TTL_10MIN, persistentTtlMs: TTL_6H, collectionName: 'master_data', isValid: Array.isArray }
  );
}

/** Fetch master data of a specific type (AGENT, DRIVER, etc.) with 6h persistent IndexedDB cache */
export async function fetchMasterData(db, uid, type) {
  if (!uid) throw new Error("UID is required to fetch data");
  return getOrFetchPersistentConfig(
    `master_data:${type}`,
    async () => {
      const collRef = collection(db, 'master_data');
      const q = query(collRef, where('type', '==', type));
      const snapshot = await getDocs(q);
      return snapshot.docs.map(docSnap => parseFirestoreDoc(docSnap)).filter(Boolean);
    },
    { memoryTtlMs: TTL_10MIN, persistentTtlMs: TTL_6H, collectionName: 'master_data', isValid: Array.isArray }
  );
}

/** 
 * Update a travel document. 
 * Stores both the native JSON properties and the stringified 'data' field
 * for backward compatibility with mobile and legacy web clients.
 */
export async function updateTravel(db, uid, travelId, travelObject) {
  if (!uid) throw new Error("UID is required to update data");
  const docRef = doc(db, 'travels', String(travelId));
  const dataToSave = {
    ...JSON.parse(JSON.stringify(travelObject)),
    data: JSON.stringify(travelObject),
    updatedAt: Date.now()
  };
  await updateDoc(docRef, dataToSave);
  
  // Write-Through Cache to Dexie
  await localDb.travels.put({
    ...travelObject,
    id: String(travelId),
    updatedAt: dataToSave.updatedAt
  });
}

export async function saveTravel(db, uid, travelObject) {
  if (!uid) throw new Error("UID is required to save data");
  const docRef = doc(db, 'travels', String(travelObject.id));
  const cleanTravel = JSON.parse(JSON.stringify(travelObject));
  const dataToSave = {
    ...cleanTravel,
    data: JSON.stringify(travelObject),
    updatedAt: Date.now()
  };
  if (!dataToSave.createdAt) {
    dataToSave.createdAt = Date.now();
  }
  await setDoc(docRef, dataToSave);
  
  // Write-Through Cache to Dexie
  await localDb.travels.put({
    ...travelObject,
    updatedAt: dataToSave.updatedAt
  });
}

export async function deleteTravel(db, uid, travelId) {
  if (!uid) throw new Error("UID is required to delete data");
  const docRef = doc(db, 'travels', String(travelId));
  await deleteDoc(docRef);
  
  // Write-Through Cache to Dexie
  await localDb.travels.delete(String(travelId));
}

/** Local-First stub: evita listeners onSnapshot globales que disparan lecturas en Spark */
export function subscribeToTravels(db, uid, callback, onError) {
  console.log('[TravelApi] subscribeToTravels usa modo Local-First (sin onSnapshot global).');
  fetchTravels(db, uid).then(callback).catch(onError || (() => {}));
  return () => {};
}

/** Fetch all products from master_data (6h persistent IndexedDB cache) */
export async function fetchProducts(db) {
  return getOrFetchPersistentConfig(
    'master_data:PRODUCT',
    async () => {
      const collRef = collection(db, 'master_data');
      const q = query(collRef, where('type', '==', 'PRODUCT'));
      const snapshot = await getDocs(q);
      return snapshot.docs.map(docSnap => parseFirestoreDoc(docSnap)).filter(Boolean);
    },
    { memoryTtlMs: TTL_10MIN, persistentTtlMs: TTL_6H, collectionName: 'master_data', isValid: Array.isArray }
  );
}

/** Fetch raw material products from master_data (6h persistent IndexedDB cache) */
export async function fetchRawMaterialProducts(db) {
  return getOrFetchPersistentConfig(
    'master_data:RAW_MATERIAL_PRODUCT',
    async () => {
      const collRef = collection(db, 'master_data');
      const q = query(collRef, where('type', '==', 'RAW_MATERIAL_PRODUCT'));
      const snapshot = await getDocs(q);
      return snapshot.docs.map(docSnap => parseFirestoreDoc(docSnap)).filter(Boolean);
    },
    { memoryTtlMs: TTL_10MIN, persistentTtlMs: TTL_6H, collectionName: 'master_data', isValid: Array.isArray }
  );
}

/** Fetch all providers from proveedores collection (6h persistent IndexedDB cache) */
export async function fetchProviders(db) {
  return getOrFetchPersistentConfig(
    'proveedores',
    async () => {
      const collRef = collection(db, 'proveedores');
      const snapshot = await getDocs(collRef);
      return snapshot.docs.map(docSnap => ({ id: docSnap.id, ...docSnap.data() }));
    },
    { memoryTtlMs: TTL_5MIN, persistentTtlMs: TTL_6H, collectionName: 'proveedores', isValid: Array.isArray }
  );
}

export async function saveProviderDirectly(db, providerRecord) {
  try {
    const docRef = doc(db, 'proveedores', String(providerRecord.id));
    await setDoc(docRef, { ...providerRecord, updatedAt: Date.now() });
    await invalidatePersistentConfig('proveedores');
  } catch (err) {
    throw tagFirestoreError(err, 'proveedores');
  }
}

/** Save a raw material batch to frigorifico_entries collection */
export async function saveRawMaterialBatch(db, batch) {
  const docRef = doc(db, 'frigorifico_entries', `RAW_${batch.id}`);
  await setDoc(docRef, { ...batch, updatedAt: Date.now() });
}

/** Fetch all price lists from price_lists collection (6h persistent IndexedDB cache) */
export async function fetchPriceLists(db) {
  return getOrFetchPersistentConfig(
    'price_lists',
    async () => {
      const collRef = collection(db, 'price_lists');
      const snapshot = await getDocs(collRef);
      return snapshot.docs.map(docSnap => ({ id: docSnap.id, ...docSnap.data() }));
    },
    { memoryTtlMs: TTL_10MIN, persistentTtlMs: TTL_6H, collectionName: 'price_lists', isValid: Array.isArray }
  );
}
