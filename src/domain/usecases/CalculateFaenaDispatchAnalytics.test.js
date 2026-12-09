// src/domain/usecases/CalculateFaenaDispatchAnalytics.test.js
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CalculateFaenaDispatchAnalytics,
  DEFAULT_DASHBOARD_TITULAR,
  SIN_TITULAR_LABEL,
  SIN_DESTINO_LABEL,
  extractTitularOptions,
  filterFaenaByTitulares,
  normalizeTitularName,
  resolveDefaultTitularMatch,
  toLocalDateKey,
  getLocalWeekdayIndex
} from './CalculateFaenaDispatchAnalytics.js';

function localTs(year, month, day, hour = 10, minute = 0) {
  return new Date(year, month - 1, day, hour, minute, 0, 0).getTime();
}

test('normalizeTitularName trims values and falls back to Sin titular', () => {
  assert.equal(normalizeTitularName({ titularNombre: '  Muhic S.A.S.  ' }), 'Muhic S.A.S.');
  assert.equal(normalizeTitularName({ titularNombre: '' }), SIN_TITULAR_LABEL);
  assert.equal(normalizeTitularName({ titularNombre: null }), SIN_TITULAR_LABEL);
  assert.equal(normalizeTitularName({}), SIN_TITULAR_LABEL);
});

test('extractTitularOptions counts AVAILABLE and DISPATCHED, ignores CONSUMED, and puts Sin titular last', () => {
  const stock = [
    { id: '1', status: 'AVAILABLE', titularNombre: 'Zeta Carnes' },
    { id: '2', status: 'AVAILABLE', titularNombre: 'Alfa Ganadera' },
    { id: '3', status: 'AVAILABLE', titularNombre: null },
    { id: '4', status: 'CONSUMED', titularNombre: 'Histórico Ignorado' }
  ];
  const history = [
    { id: '5', status: 'DISPATCHED', titularNombre: 'Alfa Ganadera' },
    { id: '6', status: 'DISPATCHED', titularNombre: '  ' },
    { id: '7', status: 'CONSUMED', titularNombre: 'Consumido No Despachado' }
  ];

  const options = extractTitularOptions(stock, history);
  assert.deepEqual(
    options.map(o => o.name),
    ['Alfa Ganadera', 'Zeta Carnes', SIN_TITULAR_LABEL]
  );
  assert.deepEqual(options[0], { name: 'Alfa Ganadera', stockCount: 1, dispatchedCount: 1, totalCount: 2 });
  assert.deepEqual(options[1], { name: 'Zeta Carnes', stockCount: 1, dispatchedCount: 0, totalCount: 1 });
  assert.deepEqual(options[2], { name: SIN_TITULAR_LABEL, stockCount: 1, dispatchedCount: 1, totalCount: 2 });
});

test('filterFaenaByTitulares supports multi-select including Sin titular without mutating input', () => {
  const items = [
    { id: '1', titularNombre: 'Titular A' },
    { id: '2', titularNombre: 'Titular B' },
    { id: '3', titularNombre: '' }
  ];
  const snapshot = JSON.stringify(items);

  assert.equal(filterFaenaByTitulares(items, []).length, 3);
  assert.deepEqual(
    filterFaenaByTitulares(items, ['Titular A', SIN_TITULAR_LABEL]).map(i => i.id),
    ['1', '3']
  );
  assert.equal(JSON.stringify(items), snapshot);
});

test('local date key and weekday index respect local midnight (no UTC drift)', () => {
  // 2026-11-30 is Monday, 2026-12-06 is Sunday
  const mondayLateNight = localTs(2026, 11, 30, 23, 45);
  const sundayMorning = localTs(2026, 12, 6, 8, 15);

  assert.equal(toLocalDateKey(mondayLateNight), '2026-11-30');
  assert.equal(getLocalWeekdayIndex(mondayLateNight), 0);
  assert.equal(toLocalDateKey(sundayMorning), '2026-12-06');
  assert.equal(getLocalWeekdayIndex(sundayMorning), 6);
});

test('CalculateFaenaDispatchAnalytics computes weekday, destination, category, titular and tropa analytics', () => {
  const useCase = new CalculateFaenaDispatchAnalytics();
  const nowMs = localTs(2026, 12, 6, 18, 0); // Domingo 2026-12-06

  const historyItems = [
    // Lunes 2026-11-30
    {
      id: 'd1',
      status: 'DISPATCHED',
      tropa: '100',
      kg: 110,
      category: 'NT',
      standardizedCategory: 'NOVILLITO',
      destination: 'Carnicería Norte',
      titularNombre: 'Muhic S.A.S.',
      dispatchPrice: 4500,
      dispatchDate: localTs(2026, 11, 30, 9, 0)
    },
    {
      id: 'd2',
      status: 'DISPATCHED',
      tropa: '100',
      kg: 120,
      category: 'NT',
      standardizedCategory: 'NOVILLITO',
      destination: 'Carnicería Norte',
      titularNombre: 'Muhic S.A.S.',
      dispatchPrice: 4500,
      dispatchDate: localTs(2026, 11, 30, 11, 30)
    },
    // Jueves 2026-12-03 (peak day)
    {
      id: 'd3',
      status: 'DISPATCHED',
      tropa: '101',
      kg: 140,
      category: 'VA',
      standardizedCategory: 'VACA',
      destination: 'Frigorífico Sur',
      titularNombre: 'Estancia La Paz',
      dispatchPrice: 3800,
      dispatchDate: localTs(2026, 12, 3, 14, 0)
    },
    {
      id: 'd4',
      status: 'DISPATCHED',
      tropa: '101',
      kg: 130,
      category: 'VA',
      standardizedCategory: 'VACA',
      destination: 'Carnicería Norte',
      titularNombre: 'Estancia La Paz',
      dispatchPrice: 3900,
      dispatchDate: localTs(2026, 12, 3, 16, 0)
    },
    // Domingo 2026-12-06 sin titular ni destino ni precio directo (precio en movements)
    {
      id: 'd5',
      status: 'DISPATCHED',
      tropa: '102',
      kg: 100,
      category: 'VQ',
      standardizedCategory: 'VAQUILLONA',
      destination: '',
      titularNombre: null,
      movements: [{ type: 'DISPATCH', price: 4200, date: localTs(2026, 12, 6, 10, 0) }],
      dispatchDate: localTs(2026, 12, 6, 10, 0)
    },
    // CONSUMED debe ser ignorado siempre
    {
      id: 'c1',
      status: 'CONSUMED',
      tropa: '999',
      kg: 999,
      standardizedCategory: 'NOVILLO',
      destination: 'NO DEBE APARECER',
      titularNombre: 'Muhic S.A.S.',
      dispatchDate: localTs(2026, 12, 4, 10, 0)
    },
    // Despacho viejo (45 días atrás) fuera de '30d' pero dentro de '90d'
    {
      id: 'd_old',
      status: 'DISPATCHED',
      tropa: '050',
      kg: 150,
      standardizedCategory: 'NOVILLO',
      destination: 'Cliente Histórico',
      titularNombre: 'Muhic S.A.S.',
      dispatchPrice: 4000,
      dispatchDate: localTs(2026, 10, 20, 10, 0)
    }
  ];

  const res30d = useCase.execute({
    historyItems,
    period: '30d',
    nowMs
  });

  // 5 piezas en 30d (d1..d5); c1 ignorado; d_old fuera de ventana
  assert.equal(res30d.summary.totalPieces, 5);
  assert.equal(res30d.summary.totalKg, 600);
  assert.equal(res30d.summary.avgKgPerPiece, 120);
  assert.equal(res30d.summary.activeDays, 3);
  assert.equal(res30d.summary.uniqueDestinations, 3);
  assert.equal(res30d.summary.peakWeekday.fullName, 'Jueves');
  assert.equal(res30d.summary.peakWeekday.kg, 270);
  assert.equal(res30d.summary.topDestination.name, 'Carnicería Norte');
  assert.equal(res30d.summary.topDestination.kg, 360);
  assert.equal(res30d.summary.topDestination.pieces, 3);
  assert.equal(res30d.summary.topDestination.shareKgPct, 60);

  // Verificar orden Lun..Dom (7 elementos)
  assert.equal(res30d.byWeekday.length, 7);
  assert.equal(res30d.byWeekday[0].shortName, 'Lun');
  assert.equal(res30d.byWeekday[0].kg, 230);
  assert.equal(res30d.byWeekday[3].shortName, 'Jue');
  assert.equal(res30d.byWeekday[3].kg, 270);
  assert.equal(res30d.byWeekday[6].shortName, 'Dom');
  assert.equal(res30d.byWeekday[6].kg, 100);
  assert.equal(res30d.byWeekday[6].amount, 420000);

  // Verificar destino fallback SIN_DESTINO_LABEL
  const sinDest = res30d.byDestination.find(d => d.name === SIN_DESTINO_LABEL);
  assert.ok(sinDest);
  assert.equal(sinDest.pieces, 1);

  // Verificar filtro por Titular (Muhic S.A.S. en período 'all' incluye d1, d2 y d_old)
  const resTitularAll = useCase.execute({
    historyItems,
    selectedTitulares: ['Muhic S.A.S.'],
    period: 'all',
    nowMs
  });
  assert.equal(resTitularAll.summary.totalPieces, 3);
  assert.equal(resTitularAll.summary.totalKg, 380);
  assert.equal(resTitularAll.byTitular.length, 1);
  assert.equal(resTitularAll.byTitular[0].name, 'Muhic S.A.S.');

  // Verificar rango custom
  const resCustom = useCase.execute({
    historyItems,
    period: 'custom',
    startDate: '2026-12-01',
    endDate: '2026-12-05',
    nowMs
  });
  assert.equal(resCustom.summary.totalPieces, 2);
  assert.equal(resCustom.summary.totalKg, 270);

  // Verificar filtro por destino
  const resDest = useCase.execute({
    historyItems,
    period: '30d',
    destination: 'Frigorífico Sur',
    nowMs
  });
  assert.equal(resDest.summary.totalPieces, 1);
  assert.equal(resDest.summary.totalKg, 140);
});

test('CalculateFaenaDispatchAnalytics handles empty input safely without NaN', () => {
  const useCase = new CalculateFaenaDispatchAnalytics();
  const res = useCase.execute({ historyItems: [] });

  assert.equal(res.summary.totalPieces, 0);
  assert.equal(res.summary.totalKg, 0);
  assert.equal(res.summary.avgKgPerPiece, 0);
  assert.equal(res.summary.avgPricePerKg, 0);
  assert.equal(res.summary.peakWeekday, null);
  assert.equal(res.summary.topDestination, null);
  assert.equal(res.byWeekday.length, 7);
  assert.ok(res.byWeekday.every(d => d.pieces === 0 && d.shareKgPct === 0));
});

test('resolveDefaultTitularMatch matches Andres e Ivan Muhic SAS across punctuation, casing, and accents', () => {
  assert.equal(DEFAULT_DASHBOARD_TITULAR, 'Andres e Ivan Muhic SAS');

  assert.equal(
    resolveDefaultTitularMatch([
      { name: 'Otro Titular' },
      { name: 'Andres e Ivan Muhic S.A.S.' },
      { name: SIN_TITULAR_LABEL }
    ]),
    'Andres e Ivan Muhic S.A.S.'
  );

  assert.equal(
    resolveDefaultTitularMatch([
      { name: 'ANDRÉS E IVÁN MUHIC SAS' }
    ]),
    'ANDRÉS E IVÁN MUHIC SAS'
  );

  assert.equal(
    resolveDefaultTitularMatch([
      { name: 'Andres e Ivan Muhic SAS' }
    ]),
    'Andres e Ivan Muhic SAS'
  );

  assert.equal(
    resolveDefaultTitularMatch([
      { name: 'Otro Titular' },
      { name: SIN_TITULAR_LABEL }
    ]),
    null
  );
});

test('CalculateFaenaDispatchAnalytics and extractTitularOptions include RECEIVED and exclude CONSUMED', () => {
  const nowMs = new Date(2026, 11, 10, 12, 0, 0).getTime();
  const historyItems = [
    { id: 'r1', status: 'DISPATCHED', titularNombre: 'Titular A', destination: 'Sucursal 1', kg: 110, dispatchPrice: 5000, dispatchDate: nowMs - 86_400_000 },
    { id: 'r2', status: 'RECEIVED', titularNombre: 'Titular A', destination: 'Sucursal 1', kg: 120, dispatchPrice: 5000, dispatchDate: nowMs - 86_400_000 },
    { id: 'r3', status: 'CONSUMED', titularNombre: 'Titular B', destination: null, kg: 130, dispatchDate: nowMs - 86_400_000 }
  ];

  const options = extractTitularOptions([], historyItems);
  assert.equal(options.length, 1);
  assert.equal(options[0].name, 'Titular A');
  assert.equal(options[0].dispatchedCount, 2);

  const useCase = new CalculateFaenaDispatchAnalytics();
  const res = useCase.execute({ historyItems, period: '30d', nowMs });
  assert.equal(res.summary.totalPieces, 2);
  assert.equal(res.summary.totalKg, 230);
});
