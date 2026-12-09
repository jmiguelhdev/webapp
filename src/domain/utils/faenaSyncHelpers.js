// src/domain/utils/faenaSyncHelpers.js

/**
 * Constantes y utilidades puras alineadas con el módulo de Faena y Despachos de Fabrica KMP
 * (`RestFaenaSync.kt`, `FaenaSync.kt`, `DefaultFaenaRepository.kt`, `TtlPolicy.kt`).
 */

export const FAENA_PAGE_SIZE = 300;
export const FAENA_BATCH_WRITE_LIMIT = 150;
export const FAENA_BOOTSTRAP_DISPATCHED_DAYS = 15;
export const CONFIG_CACHE_FRESHNESS_MS = 6 * 60 * 60 * 1000; // 6 horas
export const FAENA_UI_FRESHNESS_MS = 5 * 60 * 1000; // 5 minutos
export const AUTO_SYNC_INTERVAL_MS = 15 * 60 * 1000; // 15 minutos
export const FOCUS_SYNC_COOLDOWN_MS = 5 * 60 * 1000; // 5 minutos
export const DEFAULT_MARK_CONSUMED_REASON = 'Depuración de stock histórico';

export const ACTIVE_BOOTSTRAP_STATUSES = Object.freeze(['AVAILABLE', 'DRAFT']);
export const RECENT_DISPATCH_BOOTSTRAP_STATUSES = Object.freeze(['DISPATCHED', 'RECEIVED']);
export const DISPATCHED_LIKE_STATUSES = new Set(['DISPATCHED', 'RECEIVED']);
export const TERMINAL_TTL_STATUSES = new Set(['DISPATCHED', 'RECEIVED', 'CANCELLED', 'CONSUMED']);
export const TERMINAL_CARCASS_STATUSES = new Set([
  'DISPATCHED',
  'RECEIVED',
  'CONSUMED',
  'TRANSFORMED',
  'DECOMISADA',
  'CANCELLED'
]);

/**
 * Divide un array en lotes del tamaño indicado (por defecto 150, seguro bajo el límite 500 de Firestore writeBatch).
 * @template T
 * @param {Array<T>} items
 * @param {number} [chunkSize=FAENA_BATCH_WRITE_LIMIT]
 * @returns {Array<Array<T>>}
 */
export function chunkArray(items, chunkSize = FAENA_BATCH_WRITE_LIMIT) {
  if (!Array.isArray(items) || items.length === 0) return [];
  const size = Math.max(1, Math.floor(chunkSize));
  const chunks = [];
  for (let i = 0; i < items.length; i += size) {
    chunks.push(items.slice(i, i + size));
  }
  return chunks;
}

/**
 * Comprueba si un caché basado en timestamp sigue vigente.
 * @param {number} lastCheckedAt
 * @param {number} nowMs
 * @param {number} freshnessMs
 * @returns {boolean}
 */
export function isCacheFresh(lastCheckedAt, nowMs, freshnessMs) {
  const checked = Number(lastCheckedAt) || 0;
  if (checked <= 0) return false;
  return (nowMs - checked) < freshnessMs;
}

/**
 * Normaliza un timestamp de Firestore/JS a milisegundos epoch (0 si inválido).
 * @param {*} value
 * @returns {number}
 */
export function normalizeEpochMs(value) {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) return value;
  if (value && typeof value === 'object') {
    if (typeof value.toMillis === 'function') {
      const ms = value.toMillis();
      return Number.isFinite(ms) && ms > 0 ? ms : 0;
    }
    if (typeof value.seconds === 'number' && Number.isFinite(value.seconds)) {
      return value.seconds * 1000;
    }
    if (value instanceof Date) {
      const ms = value.getTime();
      return Number.isFinite(ms) && ms > 0 ? ms : 0;
    }
  }
  return 0;
}

/**
 * Calcula el cursor seguro después de persistir una página incremental ordenada por `updatedAt ASC`.
 * Espeja la lógica de `FirestoreRestSyncClient.queryDocumentsPagedByTimestamp` en KMP:
 * - Si la página está llena (`docs.length === pageSize`), usa `pageMax - 1` para no omitir
 *   documentos que compartan exactamente el mismo milisegundo en el borde de página.
 * - Si es la última página (`docs.length < pageSize`), avanza hasta `pageMax`.
 * - Nunca retrocede por debajo de `currentCursor`.
 *
 * @param {Array<Object>} pageDocs
 * @param {number} currentCursor
 * @param {number} [pageSize=FAENA_PAGE_SIZE]
 * @param {string} [timestampField='updatedAt']
 * @returns {{ safeCursor: number, pageMaxTimestamp: number, isFinalPage: boolean }}
 */
export function computeSafePageCursor(
  pageDocs,
  currentCursor = 0,
  pageSize = FAENA_PAGE_SIZE,
  timestampField = 'updatedAt'
) {
  const list = Array.isArray(pageDocs) ? pageDocs : [];
  let pageMaxTimestamp = 0;
  for (const item of list) {
    const ts = normalizeEpochMs(item?.[timestampField]);
    if (ts > pageMaxTimestamp) pageMaxTimestamp = ts;
  }

  const isFinalPage = list.length < pageSize;
  let candidate = currentCursor;

  if (pageMaxTimestamp > 0) {
    if (isFinalPage) {
      candidate = Math.max(currentCursor, pageMaxTimestamp);
    } else {
      // Evitar saltar documentos con exactamente el mismo ms en el límite de página
      const safeBoundary = pageMaxTimestamp > 1 ? pageMaxTimestamp - 1 : pageMaxTimestamp;
      candidate = Math.max(currentCursor, safeBoundary);
    }
  }

  return {
    safeCursor: candidate,
    pageMaxTimestamp,
    isFinalPage
  };
}

/**
 * Calcula el cursor inicial tras un bootstrap acotado, garantizando que nunca quede en 0.
 * @param {Array<Object>} docs
 * @param {number} nowMs
 * @param {string} [timestampField='updatedAt']
 * @returns {number}
 */
export function computeBootstrapCursor(docs, nowMs = Date.now(), timestampField = 'updatedAt') {
  let maxTs = 0;
  for (const item of docs || []) {
    const ts = normalizeEpochMs(item?.[timestampField]);
    if (ts > maxTs) maxTs = ts;
  }
  return Math.max(maxTs, nowMs);
}

/**
 * Parsea políticas TTL desde el documento `system_config/ttl_policies` de Firestore.
 * @param {Object|null|undefined} rawData
 * @returns {Object<string, { mode: string, retentionDays: number, fixedExpiryEpochMs: number|null }>}
 */
export function parseTtlPoliciesFromFirestore(rawData) {
  if (!rawData || typeof rawData !== 'object') return {};
  const policies = {};
  for (const [key, value] of Object.entries(rawData)) {
    if (key === 'updatedAt' || key === 'updatedBy') continue;
    if (!value || typeof value !== 'object') continue;
    const mode = typeof value.mode === 'string' ? value.mode.toUpperCase() : 'DISABLED';
    const retentionDays = Number(value.retentionDays) > 0 ? Number(value.retentionDays) : 90;
    const fixedExpiryEpochMs = Number(value.fixedExpiryEpochMs) > 0 ? Number(value.fixedExpiryEpochMs) : null;
    policies[key] = { mode, retentionDays, fixedExpiryEpochMs };
  }
  return policies;
}

/**
 * Calcula el `Date` (Timestamp de Firestore) para el campo nativo `expireAt` según `TtlPolicy` de KMP.
 * Retorna `null` si la política está deshabilitada o ausente.
 * @param {{ mode?: string, retentionDays?: number, fixedExpiryEpochMs?: number|null }|null|undefined} policy
 * @param {number} referenceEpochMs
 * @returns {Date|null}
 */
export function computeTtlExpiryDate(policy, referenceEpochMs = Date.now()) {
  if (!policy || typeof policy !== 'object') return null;
  const mode = String(policy.mode || 'DISABLED').toUpperCase();
  if (mode === 'DAYS') {
    const days = Number(policy.retentionDays);
    if (!Number.isFinite(days) || days <= 0) return null;
    return new Date(referenceEpochMs + days * 86_400_000);
  }
  if (mode === 'FIXED_DATE') {
    const fixed = Number(policy.fixedExpiryEpochMs);
    if (!Number.isFinite(fixed) || fixed <= 0) return null;
    return new Date(fixed);
  }
  return null;
}

/**
 * Indica si un estado de media res corresponde a una salida/despacho comercial (DISPATCHED o RECEIVED).
 * Excluye explícitamente CONSUMED, CANCELLED, DECOMISADA, TRANSFORMED, AVAILABLE y DRAFT.
 * @param {string|null|undefined} status
 * @returns {boolean}
 */
export function isDispatchedLikeStatus(status) {
  return DISPATCHED_LIKE_STATUSES.has(String(status || '').toUpperCase());
}

/**
 * Indica si una media res ya salió del circuito activo (no está AVAILABLE ni DRAFT).
 * @param {string|null|undefined} status
 * @returns {boolean}
 */
export function isTerminalCarcassStatus(status) {
  return TERMINAL_CARCASS_STATUSES.has(String(status || '').toUpperCase());
}

/**
 * Etiqueta legible en español para cualquier estado de `FaenaCarcassStatus`.
 * @param {string|null|undefined} status
 * @returns {{ label: string, color: string, bg: string }}
 */
export function getCarcassStatusMeta(status) {
  switch (String(status || 'AVAILABLE').toUpperCase()) {
    case 'AVAILABLE':
      return { label: 'Disponible', color: '#10b981', bg: 'rgba(16, 185, 129, 0.14)' };
    case 'DRAFT':
      return { label: 'En borrador', color: '#f59e0b', bg: 'rgba(245, 158, 11, 0.14)' };
    case 'DISPATCHED':
      return { label: 'Despachada', color: '#ef4444', bg: 'rgba(239, 68, 68, 0.14)' };
    case 'RECEIVED':
      return { label: 'Recibida en sucursal', color: '#3b82f6', bg: 'rgba(59, 130, 246, 0.14)' };
    case 'CONSUMED':
      return { label: 'Consumida (Histórico)', color: '#94a3b8', bg: 'rgba(148, 163, 184, 0.16)' };
    case 'TRANSFORMED':
      return { label: 'Despostada', color: '#8b5cf6', bg: 'rgba(139, 92, 246, 0.14)' };
    case 'DECOMISADA':
      return { label: 'Decomisada', color: '#dc2626', bg: 'rgba(220, 38, 38, 0.16)' };
    case 'CANCELLED':
      return { label: 'Anulada', color: '#64748b', bg: 'rgba(100, 116, 139, 0.16)' };
    default:
      return { label: String(status || 'Desconocido'), color: '#94a3b8', bg: 'rgba(148, 163, 184, 0.14)' };
  }
}

/**
 * Normaliza texto para búsquedas sin tildes y case-insensitive.
 * @param {*} text
 * @returns {string}
 */
export function normalizeFaenaSearchText(text) {
  return String(text || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim()
    .toLowerCase();
}

/**
 * Busca coincidencia de código escaneado (pistola USB / ingreso manual) contra una lista de medias reses.
 * Soporta coincidencia exacta por `barcode`, `id`, `tropa-garron` o `tropa/garron`.
 * @param {Array<Object>} allFaenas
 * @param {string} rawCode
 * @returns {Object|null}
 */
export function findCarcassByScanCode(allFaenas, rawCode) {
  const code = String(rawCode || '').trim();
  if (!code || !Array.isArray(allFaenas) || allFaenas.length === 0) return null;

  const lower = code.toLowerCase();
  const strippedLeadingZeros = lower.replace(/^0+/, '');

  // 1. Coincidencia exacta por barcode o id
  const exact = allFaenas.find(item => {
    const bc = String(item?.barcode || '').trim().toLowerCase();
    const id = String(item?.id || '').trim().toLowerCase();
    if (bc && (bc === lower || (strippedLeadingZeros && bc.replace(/^0+/, '') === strippedLeadingZeros))) {
      return true;
    }
    return id === lower;
  });
  if (exact) return exact;

  // 2. Coincidencia por formato "tropa-garron" o "tropa/garron" o "tropa garron"
  const pairMatch = code.match(/^(\d+)\s*[-/\s]\s*(\d+)$/);
  if (pairMatch) {
    const [, tropaNum, garronNum] = pairMatch;
    const candidates = allFaenas.filter(
      item => String(item?.tropa || '').trim() === tropaNum && String(item?.garron || '').trim() === garronNum
    );
    if (candidates.length > 0) {
      return candidates.find(c => c.status === 'AVAILABLE') || candidates[0];
    }
  }

  return null;
}
