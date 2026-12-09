// src/domain/usecases/CalculateFaenaDispatchAnalytics.js
import { isDispatchedLikeStatus } from '../utils/faenaSyncHelpers.js';

/**
 * Etiqueta estándar para medias reses que no tienen titular asignado.
 */
export const SIN_TITULAR_LABEL = 'Sin titular';

/**
 * Titular seleccionado por defecto al abrir el Dashboard.
 */
export const DEFAULT_DASHBOARD_TITULAR = 'Andres e Ivan Muhic SAS';

/**
 * Etiqueta estándar para despachos sin destino/cliente registrado.
 */
export const SIN_DESTINO_LABEL = 'Sin destino';

/**
 * Definición ordenada de días de la semana (Lunes = 0 ... Domingo = 6).
 */
export const WEEKDAYS_META = Object.freeze([
  { dayIndex: 0, shortName: 'Lun', fullName: 'Lunes' },
  { dayIndex: 1, shortName: 'Mar', fullName: 'Martes' },
  { dayIndex: 2, shortName: 'Mié', fullName: 'Miércoles' },
  { dayIndex: 3, shortName: 'Jue', fullName: 'Jueves' },
  { dayIndex: 4, shortName: 'Vie', fullName: 'Viernes' },
  { dayIndex: 5, shortName: 'Sáb', fullName: 'Sábado' },
  { dayIndex: 6, shortName: 'Dom', fullName: 'Domingo' }
]);

/**
 * Normaliza el nombre del titular de una media res.
 * @param {Object} item - Registro de `faenas_detalle`.
 * @returns {string} Nombre normalizado o `SIN_TITULAR_LABEL`.
 */
export function normalizeTitularName(item) {
  const raw = typeof item?.titularNombre === 'string' ? item.titularNombre.trim() : '';
  return raw || SIN_TITULAR_LABEL;
}

/**
 * Normaliza el destino/cliente de un despacho.
 * @param {Object} item - Registro de `faenas_detalle`.
 * @returns {string} Nombre de destino normalizado.
 */
export function normalizeDestinationName(item) {
  const raw = typeof item?.destination === 'string' ? item.destination.trim() : '';
  return raw || SIN_DESTINO_LABEL;
}

/**
 * Normaliza la categoría de una media res.
 * @param {Object} item - Registro de `faenas_detalle`.
 * @returns {string} Categoría estandarizada.
 */
export function normalizeCategoryName(item) {
  const raw = String(item?.standardizedCategory || item?.category || '').trim();
  return raw || 'OTRO';
}

/**
 * Resuelve un timestamp numérico (ms) a partir de distintos formatos (number, Firestore Timestamp, Date, string).
 * @param {*} value - Valor de fecha/timestamp.
 * @returns {number|null} Epoch en milisegundos o null si es inválido.
 */
export function resolveTimestampMs(value) {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
    return value;
  }
  if (value && typeof value === 'object') {
    if (typeof value.toMillis === 'function') {
      const ms = value.toMillis();
      return Number.isFinite(ms) && ms > 0 ? ms : null;
    }
    if (typeof value.seconds === 'number' && Number.isFinite(value.seconds)) {
      return value.seconds * 1000;
    }
    if (value instanceof Date) {
      const ms = value.getTime();
      return Number.isFinite(ms) && ms > 0 ? ms : null;
    }
  }
  if (typeof value === 'string' && value.trim()) {
    const trimmed = value.trim();
    if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
      const [y, m, d] = trimmed.split('-').map(Number);
      const localDate = new Date(y, m - 1, d, 12, 0, 0, 0);
      return Number.isFinite(localDate.getTime()) ? localDate.getTime() : null;
    }
    const parsed = Date.parse(trimmed);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
  }
  return null;
}

/**
 * Convierte un timestamp (ms) a clave de fecha local YYYY-MM-DD sin desplazamiento UTC.
 * @param {number|*} timestampLike - Timestamp o fecha.
 * @returns {string|null} Fecha local 'YYYY-MM-DD' o null.
 */
export function toLocalDateKey(timestampLike) {
  const ms = resolveTimestampMs(timestampLike);
  if (ms === null) return null;
  const d = new Date(ms);
  const year = d.getFullYear();
  const month = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

/**
 * Devuelve el índice de día de la semana en horario local (0 = Lunes ... 6 = Domingo).
 * @param {number|*} timestampLike - Timestamp o fecha.
 * @returns {number|null} Índice 0..6 o null.
 */
export function getLocalWeekdayIndex(timestampLike) {
  const ms = resolveTimestampMs(timestampLike);
  if (ms === null) return null;
  const jsDay = new Date(ms).getDay(); // 0 = Dom, 1 = Lun ... 6 = Sáb
  return (jsDay + 6) % 7;
}

/**
 * Extrae el precio unitario ($/kg) de un ítem despachado.
 * Prioriza `dispatchPrice` y cae al último movimiento de despacho si existe.
 * @param {Object} item - Registro de `faenas_detalle`.
 * @returns {number} Precio por kg (>= 0).
 */
export function resolveDispatchUnitPrice(item) {
  const direct = Number(item?.dispatchPrice);
  if (Number.isFinite(direct) && direct > 0) return direct;

  if (Array.isArray(item?.movements)) {
    for (let i = item.movements.length - 1; i >= 0; i--) {
      const mov = item.movements[i];
      const movPrice = Number(mov?.price);
      if (Number.isFinite(movPrice) && movPrice > 0) {
        return movPrice;
      }
    }
  }
  return 0;
}

/**
 * Compara dos nombres de titular dejando `SIN_TITULAR_LABEL` siempre al final.
 * @param {string} a
 * @param {string} b
 * @returns {number}
 */
function compareTitularNames(a, b) {
  if (a === SIN_TITULAR_LABEL && b !== SIN_TITULAR_LABEL) return 1;
  if (b === SIN_TITULAR_LABEL && a !== SIN_TITULAR_LABEL) return -1;
  return a.localeCompare(b, 'es', { sensitivity: 'base' });
}

/**
 * Extrae las opciones únicas de titulares con conteo de stock disponible y salidas despachadas.
 * Ignora explícitamente registros con otros estados (ej. CONSUMED, CANCELLED, DECOMISADA).
 *
 * @param {Array<Object>} stockItems - Medias reses en stock (AVAILABLE).
 * @param {Array<Object>} historyItems - Medias reses despachadas (DISPATCHED).
 * @returns {Array<{name: string, stockCount: number, dispatchedCount: number, totalCount: number}>}
 */
export function extractTitularOptions(stockItems = [], historyItems = []) {
  const map = new Map();

  const ensureEntry = (name) => {
    if (!map.has(name)) {
      map.set(name, { name, stockCount: 0, dispatchedCount: 0, totalCount: 0 });
    }
    return map.get(name);
  };

  for (const item of stockItems) {
    if (!item || (item.status && item.status !== 'AVAILABLE')) continue;
    const entry = ensureEntry(normalizeTitularName(item));
    entry.stockCount += 1;
    entry.totalCount += 1;
  }

  for (const item of historyItems) {
    if (!item || (item.status && !isDispatchedLikeStatus(item.status))) continue;
    const entry = ensureEntry(normalizeTitularName(item));
    entry.dispatchedCount += 1;
    entry.totalCount += 1;
  }

  return Array.from(map.values()).toSorted((a, b) => compareTitularNames(a.name, b.name));
}

/**
 * Normaliza un nombre para comparaciones flexibles (sin tildes, sin signos de puntuación, minúsculas).
 * Permite emparejar "Andres e Ivan Muhic SAS" con "Andres e Ivan Muhic S.A.S.".
 * @param {string} value
 * @returns {string}
 */
export function normalizeForComparison(value) {
  return String(value || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[.,;:'"()\-_/]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

/**
 * Resuelve el nombre canónico en `titularOptions` que corresponde al titular por defecto.
 * Prioriza coincidencia exacta normalizada y cae a coincidencia parcial si existe.
 *
 * @param {Array<{name: string}>|Array<string>} titularOptions - Lista de opciones disponibles.
 * @param {string} [preferredName=DEFAULT_DASHBOARD_TITULAR] - Nombre preferido.
 * @returns {string|null} Nombre canónico encontrado o null si aún no existe en las opciones.
 */
export function resolveDefaultTitularMatch(titularOptions = [], preferredName = DEFAULT_DASHBOARD_TITULAR) {
  const target = normalizeForComparison(preferredName);
  if (!target || !Array.isArray(titularOptions) || titularOptions.length === 0) return null;

  const names = titularOptions
    .map(opt => (typeof opt === 'string' ? opt : opt?.name))
    .filter(name => typeof name === 'string' && name.trim().length > 0 && name !== SIN_TITULAR_LABEL);

  const exact = names.find(name => normalizeForComparison(name) === target);
  if (exact) return exact;

  const partial = names.find(name => {
    const norm = normalizeForComparison(name);
    return norm.includes(target) || target.includes(norm);
  });
  return partial || null;
}

/**
 * Filtra una lista de medias reses por los titulares seleccionados (multi-selección).
 * Si no hay titulares seleccionados, devuelve una copia superficial sin filtrar.
 *
 * @param {Array<Object>} items - Registros de `faenas_detalle`.
 * @param {Array<string>} selectedTitulares - Nombres de titulares seleccionados.
 * @returns {Array<Object>} Lista filtrada.
 */
export function filterFaenaByTitulares(items = [], selectedTitulares = []) {
  if (!Array.isArray(items) || items.length === 0) return [];
  if (!Array.isArray(selectedTitulares) || selectedTitulares.length === 0) {
    return [...items];
  }
  const selectedSet = new Set(selectedTitulares.map(t => String(t || '').trim()).filter(Boolean));
  if (selectedSet.size === 0) return [...items];

  return items.filter(item => selectedSet.has(normalizeTitularName(item)));
}

/**
 * Agrupa un arreglo de forma segura usando `Object.groupBy` y leyendo claves con `Object.hasOwn`.
 * @template T
 * @param {Array<T>} list
 * @param {(item: T) => string} keyFn
 * @returns {Array<[string, Array<T>]>}
 */
function groupEntries(list, keyFn) {
  const grouped = Object.groupBy(list, keyFn);
  const entries = [];
  for (const key in grouped) {
    if (Object.hasOwn(grouped, key)) {
      entries.push([key, grouped[key] ?? []]);
    }
  }
  return entries;
}

/**
 * Caso de uso para calcular estadísticas completas de salidas (despachos) de medias reses:
 * - KPIs ejecutivos (piezas, kilos, promedio por media, promedio por día activo, importe, día pico, destino principal)
 * - Distribución por día de la semana (Lunes a Domingo)
 * - Ranking y participación por destino / cliente
 * - Distribución por categoría, por titular y por tropa
 * - Evolución diaria
 */
export class CalculateFaenaDispatchAnalytics {
  /**
   * Ejecuta el cálculo de analíticas sobre los despachos de medias reses.
   *
   * @param {Object} params
   * @param {Array<Object>} [params.historyItems=[]] - Registros de `faenas_detalle`. Solo considera `status === 'DISPATCHED'`.
   * @param {Array<string>} [params.selectedTitulares=[]] - Titulares seleccionados (multi-select).
   * @param {string} [params.period='30d'] - '7d' | '30d' | '90d' | 'all' | 'custom'.
   * @param {string} [params.startDate=''] - Fecha inicio local 'YYYY-MM-DD' para period='custom'.
   * @param {string} [params.endDate=''] - Fecha fin local 'YYYY-MM-DD' para period='custom'.
   * @param {string} [params.destination=''] - Filtro exacto o parcial de destino/cliente.
   * @param {number} [params.nowMs=Date.now()] - Referencia temporal para pruebas determinísticas.
   * @returns {Object} Analítica completa de salidas.
   */
  execute({
    historyItems = [],
    selectedTitulares = [],
    period = '30d',
    startDate = '',
    endDate = '',
    destination = '',
    nowMs = Date.now()
  } = {}) {
    // 1. Mantener únicamente registros DISPATCHED / RECEIVED con timestamp de despacho válido
    const validDispatched = (historyItems || []).filter(item => {
      if (!item) return false;
      if (item.status && !isDispatchedLikeStatus(item.status)) return false;
      return resolveTimestampMs(item.dispatchDate) !== null;
    });

    // 2. Aplicar filtro por Titular (multi-select)
    const titularFiltered = filterFaenaByTitulares(validDispatched, selectedTitulares);

    // Destinos disponibles antes del filtro de destino (para poblar el selector en la UI)
    const availableDestinations = Array.from(
      new Set(titularFiltered.map(normalizeDestinationName))
    ).toSorted((a, b) => a.localeCompare(b, 'es', { sensitivity: 'base' }));

    // 3. Aplicar filtro de período temporal (en fecha local)
    const periodFiltered = this._applyPeriodFilter(titularFiltered, period, startDate, endDate, nowMs);

    // 4. Aplicar filtro de destino/cliente
    const destQuery = String(destination || '').trim().toLowerCase();
    const filteredItems = destQuery
      ? periodFiltered.filter(item => normalizeDestinationName(item).toLowerCase() === destQuery)
      : periodFiltered;

    // 5. Enriquecer cada ítem una sola vez para cálculos O(n)
    const normalized = filteredItems.map(item => {
      const dispatchMs = resolveTimestampMs(item.dispatchDate);
      const kg = Number(item.kg) > 0 ? Number(item.kg) : 0;
      const unitPrice = resolveDispatchUnitPrice(item);
      const amount = unitPrice > 0 ? kg * unitPrice : 0;
      return {
        raw: item,
        dispatchMs,
        dateKey: toLocalDateKey(dispatchMs),
        weekdayIndex: getLocalWeekdayIndex(dispatchMs),
        kg,
        unitPrice,
        amount,
        hasPrice: unitPrice > 0,
        destination: normalizeDestinationName(item),
        category: normalizeCategoryName(item),
        titular: normalizeTitularName(item),
        tropa: String(item.tropa || '').trim() || 'Sin tropa'
      };
    });

    // 6. Totales generales
    let totalPieces = normalized.length;
    let totalKg = 0;
    let totalAmount = 0;
    let pricedKg = 0;
    let pricedPieces = 0;
    const activeDatesSet = new Set();

    for (const item of normalized) {
      totalKg += item.kg;
      if (item.hasPrice) {
        totalAmount += item.amount;
        pricedKg += item.kg;
        pricedPieces += 1;
      }
      if (item.dateKey) activeDatesSet.add(item.dateKey);
    }

    const activeDays = activeDatesSet.size;
    const avgKgPerPiece = totalPieces > 0 ? totalKg / totalPieces : 0;
    const avgPricePerKg = pricedKg > 0 ? totalAmount / pricedKg : 0;
    const avgPiecesPerActiveDay = activeDays > 0 ? totalPieces / activeDays : 0;
    const avgKgPerActiveDay = activeDays > 0 ? totalKg / activeDays : 0;

    // 7. Agregación por Día de la Semana (Lunes = 0 ... Domingo = 6)
    const byWeekdayBuckets = WEEKDAYS_META.map(meta => ({
      ...meta,
      pieces: 0,
      kg: 0,
      amount: 0,
      pricedKg: 0,
      dates: new Set()
    }));

    for (const item of normalized) {
      if (item.weekdayIndex === null) continue;
      const bucket = byWeekdayBuckets[item.weekdayIndex];
      bucket.pieces += 1;
      bucket.kg += item.kg;
      if (item.hasPrice) {
        bucket.amount += item.amount;
        bucket.pricedKg += item.kg;
      }
      if (item.dateKey) bucket.dates.add(item.dateKey);
    }

    const byWeekday = byWeekdayBuckets.map(b => {
      const activeDatesCount = b.dates.size;
      return {
        dayIndex: b.dayIndex,
        shortName: b.shortName,
        fullName: b.fullName,
        pieces: b.pieces,
        kg: b.kg,
        amount: b.amount,
        pricedKg: b.pricedKg,
        avgPricePerKg: b.pricedKg > 0 ? b.amount / b.pricedKg : 0,
        avgKgPerPiece: b.pieces > 0 ? b.kg / b.pieces : 0,
        shareKgPct: totalKg > 0 ? (b.kg / totalKg) * 100 : 0,
        sharePiecesPct: totalPieces > 0 ? (b.pieces / totalPieces) * 100 : 0,
        activeDatesCount,
        avgPiecesPerDay: activeDatesCount > 0 ? b.pieces / activeDatesCount : 0,
        avgKgPerDay: activeDatesCount > 0 ? b.kg / activeDatesCount : 0
      };
    });

    const peakWeekday = byWeekday
      .filter(d => d.pieces > 0)
      .toSorted((a, b) => (b.kg - a.kg) || (b.pieces - a.pieces))[0] || null;

    // 8. Agregación por Destino / Cliente (Object.groupBy + .toSorted())
    const byDestination = groupEntries(normalized, item => item.destination)
      .map(([name, items]) => {
        let kg = 0;
        let amount = 0;
        let destPricedKg = 0;
        let lastDispatchMs = 0;
        const dates = new Set();
        const catCounts = new Map();

        for (const it of items) {
          kg += it.kg;
          if (it.hasPrice) {
            amount += it.amount;
            destPricedKg += it.kg;
          }
          if (it.dispatchMs > lastDispatchMs) lastDispatchMs = it.dispatchMs;
          if (it.dateKey) dates.add(it.dateKey);
          catCounts.set(it.category, (catCounts.get(it.category) || 0) + 1);
        }

        const topCategory = Array.from(catCounts.entries())
          .toSorted((a, b) => b[1] - a[1])[0]?.[0] || '-';

        return {
          name,
          pieces: items.length,
          kg,
          shareKgPct: totalKg > 0 ? (kg / totalKg) * 100 : 0,
          sharePiecesPct: totalPieces > 0 ? (items.length / totalPieces) * 100 : 0,
          amount,
          pricedKg: destPricedKg,
          avgPricePerKg: destPricedKg > 0 ? amount / destPricedKg : 0,
          avgKgPerPiece: items.length > 0 ? kg / items.length : 0,
          dispatchDaysCount: dates.size,
          lastDispatchMs: lastDispatchMs || null,
          lastDispatchDate: lastDispatchMs ? toLocalDateKey(lastDispatchMs) : null,
          topCategory
        };
      })
      .toSorted((a, b) => (b.kg - a.kg) || (b.pieces - a.pieces) || a.name.localeCompare(b.name, 'es'));

    const topDestination = byDestination[0] || null;

    // 9. Agregación por Categoría
    const byCategory = groupEntries(normalized, item => item.category)
      .map(([name, items]) => {
        let kg = 0;
        let amount = 0;
        let catPricedKg = 0;
        for (const it of items) {
          kg += it.kg;
          if (it.hasPrice) {
            amount += it.amount;
            catPricedKg += it.kg;
          }
        }
        return {
          name,
          pieces: items.length,
          kg,
          shareKgPct: totalKg > 0 ? (kg / totalKg) * 100 : 0,
          sharePiecesPct: totalPieces > 0 ? (items.length / totalPieces) * 100 : 0,
          avgKgPerPiece: items.length > 0 ? kg / items.length : 0,
          amount,
          avgPricePerKg: catPricedKg > 0 ? amount / catPricedKg : 0
        };
      })
      .toSorted((a, b) => (b.kg - a.kg) || (b.pieces - a.pieces));

    // 10. Agregación por Titular
    const byTitular = groupEntries(normalized, item => item.titular)
      .map(([name, items]) => {
        let kg = 0;
        let amount = 0;
        let titPricedKg = 0;
        const destinations = new Set();
        for (const it of items) {
          kg += it.kg;
          if (it.hasPrice) {
            amount += it.amount;
            titPricedKg += it.kg;
          }
          destinations.add(it.destination);
        }
        return {
          name,
          pieces: items.length,
          kg,
          shareKgPct: totalKg > 0 ? (kg / totalKg) * 100 : 0,
          sharePiecesPct: totalPieces > 0 ? (items.length / totalPieces) * 100 : 0,
          avgKgPerPiece: items.length > 0 ? kg / items.length : 0,
          amount,
          avgPricePerKg: titPricedKg > 0 ? amount / titPricedKg : 0,
          uniqueDestinations: destinations.size
        };
      })
      .toSorted((a, b) => (b.kg - a.kg) || (b.pieces - a.pieces));

    // 11. Agregación por Tropa
    const byTropa = groupEntries(normalized, item => item.tropa)
      .map(([tropa, items]) => {
        let kg = 0;
        let lastDispatchMs = 0;
        const destinations = new Set();
        const titulares = new Set();
        for (const it of items) {
          kg += it.kg;
          if (it.dispatchMs > lastDispatchMs) lastDispatchMs = it.dispatchMs;
          destinations.add(it.destination);
          titulares.add(it.titular);
        }
        return {
          tropa,
          titular: Array.from(titulares).join(', '),
          pieces: items.length,
          kg,
          shareKgPct: totalKg > 0 ? (kg / totalKg) * 100 : 0,
          avgKgPerPiece: items.length > 0 ? kg / items.length : 0,
          destinationsCount: destinations.size,
          lastDispatchDate: lastDispatchMs ? toLocalDateKey(lastDispatchMs) : null
        };
      })
      .toSorted((a, b) => (b.kg - a.kg) || (b.pieces - a.pieces));

    // 12. Evolución diaria (ordenada cronológicamente)
    const byDate = groupEntries(normalized, item => item.dateKey || '')
      .filter(([dateKey]) => Boolean(dateKey))
      .map(([dateKey, items]) => {
        let kg = 0;
        let amount = 0;
        for (const it of items) {
          kg += it.kg;
          amount += it.amount;
        }
        return { date: dateKey, pieces: items.length, kg, amount };
      })
      .toSorted((a, b) => a.date.localeCompare(b.date));

    return {
      summary: {
        totalPieces,
        totalKg,
        avgKgPerPiece,
        totalAmount,
        pricedKg,
        pricedPieces,
        avgPricePerKg,
        uniqueDestinations: byDestination.length,
        uniqueTropas: byTropa.length,
        activeDays,
        avgPiecesPerActiveDay,
        avgKgPerActiveDay,
        peakWeekday,
        topDestination
      },
      byWeekday,
      byDestination,
      byCategory,
      byTitular,
      byTropa,
      byDate,
      availableDestinations,
      totalInTitularScope: titularFiltered.length,
      filteredCount: normalized.length
    };
  }

  /**
   * Filtra los registros despachados por ventana temporal en horario local.
   * @private
   */
  _applyPeriodFilter(items, period, startDate, endDate, nowMs) {
    if (period === 'all') return items;

    if (period === 'custom') {
      const startKey = String(startDate || '').trim();
      const endKey = String(endDate || '').trim();
      if (!startKey && !endKey) return items;
      return items.filter(item => {
        const key = toLocalDateKey(item.dispatchDate);
        if (!key) return false;
        if (startKey && key < startKey) return false;
        if (endKey && key > endKey) return false;
        return true;
      });
    }

    const daysMap = { '7d': 7, '30d': 30, '90d': 90 };
    const days = daysMap[period] ?? 30;
    const refDate = new Date(nowMs);
    const cutoffDate = new Date(refDate.getFullYear(), refDate.getMonth(), refDate.getDate() - (days - 1), 0, 0, 0, 0);
    const cutoffKey = toLocalDateKey(cutoffDate.getTime());

    return items.filter(item => {
      const key = toLocalDateKey(item.dispatchDate);
      return key !== null && key >= cutoffKey;
    });
  }
}
