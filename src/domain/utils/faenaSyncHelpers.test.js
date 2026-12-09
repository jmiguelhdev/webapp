import test from 'node:test';
import assert from 'node:assert/strict';
import {
  FAENA_BATCH_WRITE_LIMIT,
  FAENA_PAGE_SIZE,
  chunkArray,
  computeBootstrapCursor,
  computeSafePageCursor,
  computeTtlExpiryDate,
  findCarcassByScanCode,
  getCarcassStatusMeta,
  isCacheFresh,
  isDispatchedLikeStatus,
  isTerminalCarcassStatus,
  normalizeFaenaSearchText,
  parseTtlPoliciesFromFirestore
} from './faenaSyncHelpers.js';

test('chunkArray splits large payloads into Firestore-safe 150-item batches', () => {
  assert.deepEqual(chunkArray([]), []);
  const items = Array.from({ length: 305 }, (_, i) => i + 1);
  const chunks = chunkArray(items);
  assert.equal(chunks.length, 3);
  assert.equal(chunks[0].length, FAENA_BATCH_WRITE_LIMIT);
  assert.equal(chunks[1].length, FAENA_BATCH_WRITE_LIMIT);
  assert.equal(chunks[2].length, 5);
});

test('isCacheFresh enforces TTL boundaries accurately', () => {
  const now = 1_700_000_000_000;
  assert.equal(isCacheFresh(0, now, 5 * 60_000), false);
  assert.equal(isCacheFresh(now - 60_000, now, 5 * 60_000), true);
  assert.equal(isCacheFresh(now - 5 * 60_000, now, 5 * 60_000), false);
});

test('computeSafePageCursor subtracts 1ms on full pages and advances fully on final page', () => {
  const fullPage = Array.from({ length: FAENA_PAGE_SIZE }, (_, idx) => ({
    id: `doc_${idx}`,
    updatedAt: 10_000 + idx
  }));
  const fullRes = computeSafePageCursor(fullPage, 5_000, FAENA_PAGE_SIZE);
  assert.equal(fullRes.isFinalPage, false);
  assert.equal(fullRes.pageMaxTimestamp, 10_000 + FAENA_PAGE_SIZE - 1);
  assert.equal(fullRes.safeCursor, 10_000 + FAENA_PAGE_SIZE - 2);

  const partialPage = [{ id: 'a', updatedAt: 20_000 }, { id: 'b', updatedAt: 25_000 }];
  const finalRes = computeSafePageCursor(partialPage, 12_000, FAENA_PAGE_SIZE);
  assert.equal(finalRes.isFinalPage, true);
  assert.equal(finalRes.safeCursor, 25_000);

  // Nunca retrocede si currentCursor ya es mayor
  const nonRegressing = computeSafePageCursor([{ id: 'c', updatedAt: 1_000 }], 50_000, FAENA_PAGE_SIZE);
  assert.equal(nonRegressing.safeCursor, 50_000);
});

test('computeBootstrapCursor returns max of doc timestamps and nowMs', () => {
  assert.equal(computeBootstrapCursor([], 5_000), 5_000);
  assert.equal(computeBootstrapCursor([{ updatedAt: 8_000 }, { updatedAt: 3_000 }], 5_000), 8_000);
  assert.equal(computeBootstrapCursor([{ updatedAt: 2_000 }], 5_000), 5_000);
});

test('parseTtlPoliciesFromFirestore and computeTtlExpiryDate match KMP TtlPolicy', () => {
  const raw = {
    updatedAt: 123456,
    faenas_detalle: { mode: 'DAYS', retentionDays: 90 },
    achuras_stock: { mode: 'FIXED_DATE', fixedExpiryEpochMs: 1_900_000_000_000 },
    disabled_col: { mode: 'DISABLED', retentionDays: 30 }
  };
  const parsed = parseTtlPoliciesFromFirestore(raw);
  assert.equal(parsed.updatedAt, undefined);
  assert.equal(parsed.faenas_detalle.mode, 'DAYS');
  assert.equal(parsed.faenas_detalle.retentionDays, 90);

  const ref = 1_700_000_000_000;
  const daysExpiry = computeTtlExpiryDate(parsed.faenas_detalle, ref);
  assert.ok(daysExpiry instanceof Date);
  assert.equal(daysExpiry.getTime(), ref + 90 * 86_400_000);

  const fixedExpiry = computeTtlExpiryDate(parsed.achuras_stock, ref);
  assert.ok(fixedExpiry instanceof Date);
  assert.equal(fixedExpiry.getTime(), 1_900_000_000_000);

  assert.equal(computeTtlExpiryDate(parsed.disabled_col, ref), null);
  assert.equal(computeTtlExpiryDate(null, ref), null);
});

test('status helpers classify DISPATCHED/RECEIVED vs CONSUMED/AVAILABLE accurately', () => {
  assert.equal(isDispatchedLikeStatus('DISPATCHED'), true);
  assert.equal(isDispatchedLikeStatus('RECEIVED'), true);
  assert.equal(isDispatchedLikeStatus('CONSUMED'), false);
  assert.equal(isDispatchedLikeStatus('AVAILABLE'), false);
  assert.equal(isDispatchedLikeStatus('DRAFT'), false);
  assert.equal(isDispatchedLikeStatus('CANCELLED'), false);

  assert.equal(isTerminalCarcassStatus('CONSUMED'), true);
  assert.equal(isTerminalCarcassStatus('RECEIVED'), true);
  assert.equal(isTerminalCarcassStatus('DISPATCHED'), true);
  assert.equal(isTerminalCarcassStatus('AVAILABLE'), false);
  assert.equal(isTerminalCarcassStatus('DRAFT'), false);

  assert.equal(getCarcassStatusMeta('CONSUMED').label, 'Consumida (Histórico)');
  assert.equal(getCarcassStatusMeta('RECEIVED').label, 'Recibida en sucursal');
});

test('findCarcassByScanCode resolves exact barcode, leading zeros, and tropa-garron pairs', () => {
  const list = [
    { id: 'TR100-G12-M1', tropa: '100', garron: '12', barcode: '00098765', status: 'DISPATCHED' },
    { id: 'TR100-G12-M2', tropa: '100', garron: '12', barcode: '00098766', status: 'AVAILABLE' },
    { id: 'TR200-G5-M1', tropa: '200', garron: '5', barcode: 'ABC-555', status: 'CONSUMED' }
  ];

  assert.equal(findCarcassByScanCode(list, '00098765')?.id, 'TR100-G12-M1');
  assert.equal(findCarcassByScanCode(list, '98766')?.id, 'TR100-G12-M2');
  assert.equal(findCarcassByScanCode(list, 'abc-555')?.id, 'TR200-G5-M1');
  // Prefiere AVAILABLE cuando coinciden tropa-garron
  assert.equal(findCarcassByScanCode(list, '100-12')?.id, 'TR100-G12-M2');
  assert.equal(findCarcassByScanCode(list, '100/12')?.id, 'TR100-G12-M2');
  assert.equal(findCarcassByScanCode(list, '999-99'), null);
  assert.equal(normalizeFaenaSearchText('  Cámara Nº 1 · Águila '), 'camara nº 1 · aguila');
});
