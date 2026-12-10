/**
 * @file UserApi.js
 * @description Proveedor de servicios y consultas Firebase Firestore para roles de usuario y permisos RBAC.
 * @module adapters/api/UserApi
 */
import { doc, getDoc, getDocs, setDoc, deleteDoc, collection } from 'firebase/firestore';
import {
  TTL_10MIN,
  TTL_1H,
  TTL_6H,
  getOrFetchPersistentConfig,
  invalidatePersistentConfig,
  tagFirestoreError
} from './common.js';

/**
 * Obtiene el rol asignado al usuario activo de la sesión.
 * @param {Object} db - Instancia de Firestore.
 * @param {Object} user - Objeto de usuario de Firebase Auth.
 * @returns {Promise<string>} Rol del usuario ('ADMIN', 'VISOR', etc.).
 */
export async function fetchUserRole(db, user) {
  if (!user || !user.uid) return 'VISOR';
  const meta = await fetchUserMetadata(db, user);
  return meta.role || 'VISOR';
}

/**
 * Fetch the complete user metadata (role, email, allowed views, etc.) from user_metadata.
 * Utiliza caché persistente de 1h en IndexedDB y fallback ante bloqueos de cuota Spark
 * para evitar degradar a ADMIN a VISOR en recargas mientras la cuota está agotada.
 */
export async function fetchUserMetadata(db, user) {
  if (!user || !user.uid) return { role: 'VISOR', allowedViews: [] };
  const cacheKey = `user_metadata:${user.uid}`;

  return getOrFetchPersistentConfig(
    cacheKey,
    async () => {
      const docRef = doc(db, 'user_metadata', user.uid);
      const docSnap = await getDoc(docRef);

      if (docSnap.exists()) {
        const data = docSnap.data();
        const updates = {};
        if (user.uid === 'iqy12KgqiDU0Z1QwwbqRSqvSpCM2' && data.role !== 'ADMIN') {
          updates.role = 'ADMIN';
        }
        if (!data.email && user.email) {
          updates.email = user.email;
        }
        if (Object.keys(updates).length > 0) {
          updates.updatedAt = Date.now();
          await setDoc(docRef, updates, { merge: true });
        }
        return { ...data, ...updates };
      }

      const role = user.uid === 'iqy12KgqiDU0Z1QwwbqRSqvSpCM2' ? 'ADMIN' : 'VISOR';
      const defaultMeta = { role, email: user.email || '', allowedViews: [], createdAt: Date.now() };
      console.log(`Setting default metadata ${role} for user ${user.uid}`);
      await setDoc(docRef, defaultMeta);
      return defaultMeta;
    },
    {
      memoryTtlMs: TTL_10MIN,
      persistentTtlMs: TTL_1H,
      collectionName: 'user_metadata',
      isValid: (v) => Boolean(v && typeof v === 'object' && v.role)
    }
  );
}

export async function fetchAllUsersRoles(db) {
  return getOrFetchPersistentConfig(
    'user_metadata:all',
    async () => {
      const snapshot = await getDocs(collection(db, 'user_metadata'));
      return snapshot.docs.map(docSnap => ({ uid: docSnap.id, ...docSnap.data() }));
    },
    { memoryTtlMs: TTL_10MIN, persistentTtlMs: TTL_6H, collectionName: 'user_metadata', isValid: Array.isArray }
  );
}

export async function saveUserRole(db, uid, role, allowedViews = null) {
  const docRef = doc(db, 'user_metadata', uid);
  const updateData = { role, updatedAt: Date.now() };
  if (allowedViews !== null) {
    updateData.allowedViews = allowedViews;
  }
  try {
    await setDoc(docRef, updateData, { merge: true });
  } catch (err) {
    throw tagFirestoreError(err, 'user_metadata');
  }
  await invalidatePersistentConfig('user_metadata:all', `user_metadata:${uid}`);
}

export async function deleteUserMetadata(db, uid) {
  try {
    const docRef = doc(db, 'user_metadata', uid);
    await deleteDoc(docRef);
  } catch (err) {
    throw tagFirestoreError(err, 'user_metadata');
  }
  await invalidatePersistentConfig('user_metadata:all', `user_metadata:${uid}`);
}
