// src/api/EstablishmentApi.js
import { collection, getDocs, doc, updateDoc, addDoc, deleteDoc } from 'firebase/firestore';
import {
  TTL_10MIN,
  TTL_6H,
  getOrFetchPersistentConfig,
  invalidatePersistentConfig,
  tagFirestoreError
} from './common.js';

/**
 * ESTABLISHMENTS AND EMPLOYEES API (caché persistente 6h en IndexedDB para ahorrar lecturas Spark)
 */
export async function fetchEstablishments(db) {
  return getOrFetchPersistentConfig(
    'establishments',
    async () => {
      const collRef = collection(db, 'establishments');
      const snapshot = await getDocs(collRef);
      return snapshot.docs.map(docSnap => ({ id: docSnap.id, ...docSnap.data() }));
    },
    { memoryTtlMs: TTL_10MIN, persistentTtlMs: TTL_6H, collectionName: 'establishments', isValid: Array.isArray }
  );
}

export async function saveEstablishment(db, establishment) {
  const collRef = collection(db, 'establishments');
  let docRef;
  const { id, ...data } = establishment;
  const dataToSave = { ...data, updatedAt: Date.now() };

  try {
    if (id) {
      docRef = doc(db, 'establishments', id);
      await updateDoc(docRef, dataToSave);
    } else {
      dataToSave.createdAt = Date.now();
      docRef = await addDoc(collRef, dataToSave);
    }
  } catch (err) {
    throw tagFirestoreError(err, 'establishments');
  }
  await invalidatePersistentConfig('establishments');
  return docRef.id;
}

export async function deleteEstablishment(db, id) {
  try {
    const docRef = doc(db, 'establishments', id);
    await deleteDoc(docRef);
  } catch (err) {
    throw tagFirestoreError(err, 'establishments');
  }
  await invalidatePersistentConfig('establishments');
}

export async function fetchEmployees(db, establishmentId) {
  if (!establishmentId) throw new Error("establishmentId is required to fetch employees");
  return getOrFetchPersistentConfig(
    `employees:${establishmentId}`,
    async () => {
      const collRef = collection(db, 'establishments', establishmentId, 'employees');
      const snapshot = await getDocs(collRef);
      return snapshot.docs.map(docSnap => ({ id: docSnap.id, ...docSnap.data() }));
    },
    { memoryTtlMs: TTL_10MIN, persistentTtlMs: TTL_6H, collectionName: 'establishments/employees', isValid: Array.isArray }
  );
}

export async function saveEmployee(db, establishmentId, employee) {
  if (!establishmentId) throw new Error("establishmentId is required to save an employee");
  const collRef = collection(db, 'establishments', establishmentId, 'employees');
  let docRef;
  const { id, ...data } = employee;
  const dataToSave = { ...data, updatedAt: Date.now() };

  try {
    if (id) {
      docRef = doc(db, 'establishments', establishmentId, 'employees', id);
      await updateDoc(docRef, dataToSave);
    } else {
      dataToSave.createdAt = Date.now();
      docRef = await addDoc(collRef, dataToSave);
    }
  } catch (err) {
    throw tagFirestoreError(err, 'establishments/employees');
  }
  await invalidatePersistentConfig(`employees:${establishmentId}`);
  return docRef.id;
}

export async function deleteEmployee(db, establishmentId, employeeId) {
  if (!establishmentId || !employeeId) throw new Error("establishmentId and employeeId are required");
  try {
    const docRef = doc(db, 'establishments', establishmentId, 'employees', employeeId);
    await deleteDoc(docRef);
  } catch (err) {
    throw tagFirestoreError(err, 'establishments/employees');
  }
  await invalidatePersistentConfig(`employees:${establishmentId}`);
}
