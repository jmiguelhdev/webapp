import test from 'node:test';
import assert from 'node:assert/strict';

import {
  createBuy,
  createDefaultConfig,
  createProducer,
  createProduct,
  createTrailer,
  createTravel,
  createTruck,
  generateNumericId,
  getFinalCostPerKg,
  getFleteCost,
  hasBuyFacturaWarning,
  hasProductFacturaWarning,
  resolveProductCategory,
} from '../src/domain/models';
import {
  OdometerOCRScanner,
  TravelCalculator,
  TruckEfficiencyCalculator,
} from '../src/domain/engine';
import { Formatters } from '../src/utils/formatters';
import { CBUHelper } from '../src/utils/cbuHelper';

test('generateNumericId produces strictly unique monotonic IDs in tight loops', () => {
  const ids = new Set<number>();
  for (let i = 0; i < 1000; i += 1) {
    ids.add(generateNumericId());
  }
  assert.equal(ids.size, 1000);
});

test('createTravel respects intentional 0 config values via nullish coalescing', () => {
  const cfg = createDefaultConfig({
    defaultFreightPricePerKm: 0,
    defaultDriverPricePerKmSimple: 0,
    fuelPrice: 0,
    freightStartFeeSimple: 0,
  });
  const travel = createTravel(cfg);
  assert.equal(travel.pricePerKm, 0);
  assert.equal(travel.driverPricePerKmSimple, 0);
  assert.equal(travel.fuelPrice, 0);
  assert.equal(travel.freightStartFeeSimpleSnapshot, 0);
});

test('resolveProductCategory avoids prefix collisions on todos and varios', () => {
  assert.equal(resolveProductCategory('todos'), 'TODOS');
  assert.equal(resolveProductCategory('varios'), 'OTRO');
  assert.equal(resolveProductCategory('toro'), 'TORO');
  assert.equal(resolveProductCategory('vaca'), 'VACA');
  assert.equal(resolveProductCategory('novillito'), 'NOVILLITO');
  assert.equal(resolveProductCategory('novillo'), 'NOVILLO');
  assert.equal(resolveProductCategory('vaquillona'), 'VAQUILLONA');
  assert.equal(resolveProductCategory('mej'), 'MEJ');
});

test('hasProductFacturaWarning and hasBuyFacturaWarning ignore zero-operation items', () => {
  const emptyProduct = createProduct({ quantity: 0, kg: 0, price: 0 });
  assert.equal(hasProductFacturaWarning(emptyProduct), false);

  const emptyBuy = createBuy({ listOfProducers: [createProducer({ listOfProducts: [emptyProduct] })] });
  assert.equal(hasBuyFacturaWarning(emptyBuy), false);

  const underInvoiced = createProduct({
    quantity: 10,
    kg: 4000,
    roughing: 0,
    price: 1000,
    taxes: { id: 1, date: '', bill: { neto: 100000, iva: 10500, ganancias: 0 } },
  });
  assert.equal(hasProductFacturaWarning(underInvoiced), true);
});

test('getFleteCost adds start fee only when 0 < dist < 300', () => {
  const cfg = createDefaultConfig({ freightStartFeeSimple: 6000 });
  const shortTravel = createTravel(cfg, {
    kmOnOrigin: 1000,
    kmOnDestination: 1200,
    pricePerKm: 500,
    freightStartFeeSimpleSnapshot: 6000,
    truck: createTruck({ id: 1, trailer: createTrailer({ id: 1, type: 'SIMPLE' }) }),
  });
  assert.equal(getFleteCost(shortTravel, cfg), 200 * 500 + 6000);

  const longTravel = { ...shortTravel, kmOnDestination: 1300 };
  assert.equal(getFleteCost(longTravel, cfg), 300 * 500);
});

test('getFinalCostPerKg respects coefImposturesSobreLaVenta = 0', () => {
  const cfg = createDefaultConfig();
  const prod = createProduct({
    quantity: 10,
    kg: 1000,
    roughing: 0,
    price: 100,
    kgFaena: 500,
    taxes: { id: 1, date: '', bill: { neto: 50000, iva: 5250, ganancias: 5000 } },
  });
  const travel = createTravel(cfg, {
    kmOnOrigin: 0,
    kmOnDestination: 0,
    coefImposturesSobreLaVenta: 0,
    buy: createBuy({ listOfProducers: [createProducer({ listOfProducts: [prod] })] }),
  });
  // initialCostPerKg = 100_000 / 500 = 200, transport = 0, taxes = 0
  assert.equal(getFinalCostPerKg(travel, cfg), 200);
});

test('TravelCalculator.prorateReduction zeroes stale reduce when basis and qty are 0', () => {
  const p = createProduct({ quantity: 0, kg: 0, price: 0, reduce: 999 });
  const buy = createBuy({
    totalReduce: 500,
    listOfProducers: [createProducer({ listOfProducts: [p] })],
  });
  const out = TravelCalculator.prorateReduction(buy);
  assert.equal(out.listOfProducers[0].listOfProducts[0].reduce, 0);
});

test('TravelCalculator.calculateTaxes preserves manual neto when isIvaManual is true', () => {
  const cfg = createDefaultConfig({ ivaRate: 10.5, gananciasRate: 2.0, gananciasMinThreshold: 0 });
  const p = createProduct({
    quantity: 10,
    kg: 1000,
    roughing: 0,
    price: 1000,
    isIvaManual: true,
    taxes: { id: 1, date: '', bill: { neto: 500000, iva: 105000, ganancias: 0 } }, // 21% IVA manual
  });
  const buy = createBuy({ listOfProducers: [createProducer({ listOfProducts: [p] })] });
  const out = TravelCalculator.calculateTaxes(buy, new Set(), cfg);
  const bill = out.listOfProducers[0].listOfProducts[0].taxes.bill;
  assert.equal(bill.neto, 500000);
  assert.equal(bill.iva, 105000);
  assert.equal(bill.ganancias, 10000);
});

test('TruckEfficiencyCalculator.findPreviousKmOnPump resolves chronological previous reading', () => {
  const cfg = createDefaultConfig();
  const truck = createTruck({ id: 7, name: 'Scania' });
  const t1 = createTravel(cfg, { id: 1, date: '2026-12-01', truck, kmOnPump: 100000, litersOnPump: 100 });
  const t2 = createTravel(cfg, { id: 2, date: '2026-12-05', truck, kmOnPump: 100300, litersOnPump: 100 });
  const t3 = createTravel(cfg, { id: 3, date: '2026-12-10', truck, kmOnPump: 0, litersOnPump: 0 });

  assert.equal(TruckEfficiencyCalculator.findPreviousKmOnPump(t2, [t1, t2, t3]), 100000);
  assert.equal(TruckEfficiencyCalculator.findPreviousKmOnPump(t3, [t1, t2, t3]), 100300);
  assert.equal(TruckEfficiencyCalculator.findPreviousKmOnPump(t1, [t1, t2, t3]), null);
});

test('TruckEfficiencyCalculator.evaluateAnomaly classifies fuel efficiency thresholds', () => {
  assert.equal(TruckEfficiencyCalculator.evaluateAnomaly(2.1, false), 'LOW');
  assert.equal(TruckEfficiencyCalculator.evaluateAnomaly(3.0, false), 'NONE');
  assert.equal(TruckEfficiencyCalculator.evaluateAnomaly(3.8, false), 'HIGH');
  assert.equal(TruckEfficiencyCalculator.evaluateAnomaly(1.5, true), 'NONE');
});

test('OdometerOCRScanner extracts odometer candidates and handles non-browser guard', async () => {
  const res = OdometerOCRScanner.extractCandidatesFromLines([
    { text: 'KM TOTAL 154.320', confidence: 90 },
    { text: '12:45', confidence: 95 },
  ]);
  assert.equal(res.candidates[0].value, 154320);
  assert.equal(res.candidates[0].isLikelyTotalOdometer, true);

  await assert.rejects(
    () => OdometerOCRScanner.scanImageFile(new Blob(['x']) as unknown as File),
    /navegador/
  );
});

test('Formatters.parseDate rejects calendar rollovers and handles ISO timestamps', () => {
  assert.equal(Formatters.parseDate('31/02/2026'), null);
  assert.equal(Formatters.parseDate('2026-02-31'), null);

  const localDate = Formatters.parseDate('10/12/2026');
  assert.ok(localDate instanceof Date);
  assert.equal(localDate.getFullYear(), 2026);
  assert.equal(localDate.getMonth(), 11);
  assert.equal(localDate.getDate(), 10);

  const isoTs = Formatters.parseDate('2026-12-11T01:00:00Z');
  assert.ok(isoTs instanceof Date);
  assert.equal(isoTs.toISOString(), '2026-12-11T01:00:00.000Z');

  assert.equal(Formatters.decimal(12.345, 99).length > 0, true);
  assert.equal(Formatters.decimal(Number.NaN, 2), '0,00');

  assert.deepEqual(Formatters.formatGroupedInput('1232564', true, 2), {
    formatted: '1.232.564',
    numericValue: 1232564,
  });
  assert.deepEqual(Formatters.formatGroupedInput('1.232.564,5', true, 2), {
    formatted: '1.232.564,5',
    numericValue: 1232564.5,
  });
  assert.deepEqual(Formatters.formatGroupedInput('1232,', true, 2), {
    formatted: '1.232,',
    numericValue: 1232,
  });
  assert.equal(Formatters.formatNumberForInput(1232564.5), '1.232.564,5');
  assert.equal(Formatters.formatNumberForInput(0), '');
  assert.equal(Formatters.formatNumberForInput(0, true, 2, true), '0');
});

test('CBUHelper validates BCRA CBU/CVU check digits, AFIP CUIT modulo-11, and 14-digit CVU', () => {
  assert.equal(CBUHelper.isValidCBU('0110599500000000000017'), true);
  assert.equal(CBUHelper.isValidCBU('0110599500000000000018'), false);
  assert.equal(CBUHelper.isValidCBU('0000003100012345678907'), true);

  assert.equal(CBUHelper.accountNumber('0000003100012345678907'), '12345678907');
  const cvuInfo = CBUHelper.decode('0000003100012345678907');
  assert.equal(cvuInfo.isCVU, true);
  assert.equal(cvuInfo.bankName, 'Mercado Pago');
  assert.match(CBUHelper.accountDisplay(cvuInfo), /14 dig: 00012345678907/);

  assert.equal(CBUHelper.isValidCUIT('20-12345678-6'), true);
  assert.equal(CBUHelper.isValidCUIT('20-12345678-9'), false);
});
