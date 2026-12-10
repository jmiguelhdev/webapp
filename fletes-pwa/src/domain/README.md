# domain

## Overview
Core business domain models (`models.ts`) and calculation/telemetry engines (`engine.ts`) for livestock transport, freight costing, tax/reduction proration, fuel efficiency anomaly detection, and odometer OCR parsing.

## Interface
- `[models.ts:TravelStatus]`, `[models.ts:TrailerType]`, `[models.ts:ProductCategory]`, `[models.ts:SyncStatus]`: Core domain union types.
- `[models.ts:Driver]`, `[models.ts:Trailer]`, `[models.ts:Truck]`, `[models.ts:Bill]`, `[models.ts:Taxes]`, `[models.ts:Product]`, `[models.ts:Producer]`, `[models.ts:Agent]`, `[models.ts:AgentPayment]`, `[models.ts:Buy]`, `[models.ts:Expense]`, `[models.ts:Travel]`, `[models.ts:AppConfig]`, `[models.ts:DocumentExpirationAlert]`: Domain entity interfaces.
- `[models.ts:EXPENSE_CATEGORIES]`, `[models.ts:PRODUCT_CATEGORIES]`: Category constant lists.
- `[models.ts:generateNumericId]`, `[models.ts:createDefaultConfig]`, `[models.ts:createDriver]`, `[models.ts:createTrailer]`, `[models.ts:createTruck]`, `[models.ts:createBill]`, `[models.ts:createProduct]`, `[models.ts:createProducer]`, `[models.ts:createAgent]`, `[models.ts:createBuy]`, `[models.ts:createExpense]`, `[models.ts:createTravel]`: Entity factory functions.
- `[models.ts:resolveProductCategory]`, `[models.ts:getCategoryDisplayName]`, `[models.ts:getCategoryColor]`, `[models.ts:getTravelStatusDisplayName]`: Display and category helpers.
- `[models.ts:getBillFactura]`, `[models.ts:getProductKgClean]`, `[models.ts:getProductOperation]`, `[models.ts:getProductCommissionAmount]`, `[models.ts:getProductOperationWithCommission]`, `[models.ts:getProductEfectivo]`, `[models.ts:getProductSaldoCalculado]`, `[models.ts:getProductTotalFinalOperation]`, `[models.ts:getProductAvgKg]`, `[models.ts:getProductAvgKgClean]`, `[models.ts:getProductFactura]`, `[models.ts:getProductYield]`, `[models.ts:getProductFacturaOverOperationPercent]`, `[models.ts:hasProductFacturaWarning]`: Product-level calculation helpers.
- `[models.ts:getProducerTotalQuantity]`, `[models.ts:getProducerTotalKgClean]`, `[models.ts:getProducerTotalKgFaena]`, `[models.ts:getProducerTotalOperation]`, `[models.ts:getProducerTotalOperationWithCommission]`, `[models.ts:getProducerTotalReduce]`, `[models.ts:getProducerAvgPrice]`, `[models.ts:getProducerGeneralYield]`: Producer-level aggregation helpers.
- `[models.ts:getBuyTotalOperation]`, `[models.ts:getBuyAgentCommissionAmount]`, `[models.ts:getBuyReductionForProducts]`, `[models.ts:getBuyTotalOperationWithReduce]`, `[models.ts:getBuyTotalOperationWithCommission]`, `[models.ts:getBuyTotalToPayToProducers]`, `[models.ts:getBuyTotalQuantity]`, `[models.ts:getBuyTotalKgClean]`, `[models.ts:getBuyAvgPrice]`, `[models.ts:getBuyAvgPriceWithCommission]`, `[models.ts:getBuyTotalKgFaena]`, `[models.ts:getBuyGeneralYield]`, `[models.ts:getBuyFacturaOverOperationPercent]`, `[models.ts:hasBuyFacturaWarning]`, `[models.ts:applyAgentContextToBuy]`: Buy-level aggregation helpers.
- `[models.ts:getDistanceKm]`, `[models.ts:getDriverCost]`, `[models.ts:getStartFee]`, `[models.ts:getEffectiveFreightPricePerKm]`, `[models.ts:getFleteCost]`, `[models.ts:getFleteCalculationDetail]`, `[models.ts:getFuelCost]`, `[models.ts:getTruckFreightCost]`, `[models.ts:getGastosDelViaje]`, `[models.ts:getReimbursableExpenses]`, `[models.ts:getTravelProfit]`, `[models.ts:getActualKgFaena]`, `[models.ts:getTravelYield]`, `[models.ts:hasTravelYieldCorrection]`, `[models.ts:getEffectiveYield]`, `[models.ts:getInitialCostPerKg]`, `[models.ts:getTransportCostPerKg]`, `[models.ts:getFinalCostPerKg]`, `[models.ts:calculateTravelFuelEfficiency]`, `[models.ts:getTravelDisplayTitle]`, `[models.ts:getProducerNamesDisplay]`, `[models.ts:getSubtitleDetail]`: Travel-level calculation and display helpers.
- `[models.ts:isTrailerExpiring]`, `[models.ts:hasTruckExpiringDocuments]`, `[models.ts:getExpiringDocumentsAlertList]`: Document expiration helpers.
- `[engine.ts:TravelCalculator]`: Object with `distributeKgFaena`, `prorateReduction`, `calculateTaxes`, `applyFullCalculation`, and `applyManualTaxes`.
- `[engine.ts:calculateProductSimulatorCost]`: Product cost simulator calculation function.
- `[engine.ts:FuelAnomalyType]`, `[engine.ts:TruckEfficiencyResult]`, `[engine.ts:getFuelAnomalyDisplayName]`, `[engine.ts:TruckEfficiencyCalculator]`: Fuel efficiency and anomaly evaluation (`minNormalEfficiency = 2.4`, `maxNormalEfficiency = 3.5`, `evaluateAnomaly`, `findPreviousKmOnPump`, `calculateSingleEfficiency`, `calculateFleetEfficiencies`).
- `[engine.ts:OdometerCandidate]`, `[engine.ts:OdometerScanResult]`, `[engine.ts:OdometerOCRScanner]`: Odometer OCR parsing (`parseNumber`, `extractCandidatesFromLines`, `scanImageFile`).

## Invariants
- `[models.ts:generateNumericId]`: Produces a monotonic numeric ID (`Date.now()` plus a random offset `[1, 999]`, incremented if `<= lastGeneratedId`) to prevent same-millisecond collisions.
- `[models.ts:getProductTotalFinalOperation]`, `[models.ts:getProductFactura]`, `[models.ts:getDistanceKm]`: Clamped to `>= 0.0`.
- `[models.ts:getBuyReductionForProducts]`: Returns `0` when `buy.totalReduce <= 0`, otherwise clamps `(buy.totalReduce - getBuyAgentCommissionAmount(buy))` to `>= 0.0`.
- `[models.ts:getProductAvgKg]` et al.: Division-by-zero guards return `0` / `0.0` when denominators (`quantity`, clean kg, operation total, distance, actual kg faena, `litersOnPump`) are `<= 0`.
- `[models.ts:hasProductFacturaWarning]`, `[models.ts:hasBuyFacturaWarning]`: Return `false` when operation total `<= 0`; otherwise trigger iff factura-over-operation ratio is `< 0.5` or `> 1.0`.
- `[models.ts:getFleteCost]`, `[models.ts:getFleteCalculationDetail]`: Add the start fee (`'Arranque'`) only when `0 < dist < 300.0`.
- `[models.ts:getFinalCostPerKg]`: Rounds returned value to 2 decimal places via `Math.round(rawCost * 100) / 100.0`.
- `[models.ts:applyAgentContextToBuy]`: Returns a new `Buy` propagating `buy.agent?.percent ?? 0` to nested `Product.agentCommissionPercent` without mutating inputs.
- `[models.ts:isTrailerExpiring]`, `[models.ts:hasTruckExpiringDocuments]`, `[models.ts:getExpiringDocumentsAlertList]`: Treat `daysRemaining <= thresholdDays` (default `15`) as expiring; `getExpiringDocumentsAlertList` returns alerts sorted ascending by `daysRemaining`.
- `[engine.ts:TravelCalculator.distributeKgFaena]`: Returns `buy` unchanged if `getBuyTotalQuantity(buy) <= 0` or `globalAmount <= 0`; otherwise sets `kgFaenaGlobal = globalAmount`, prorates `kgFaena` by head count, and sets `isKgFaenaProrated = true`.
- `[engine.ts:TravelCalculator.prorateReduction]`: Assigns the last product `Math.max(0.0, amountToDistribute - distributedSoFar)` so distributed reductions sum to `amountToDistribute`; falls back to quantity proration when `totalBasis === 0` and zeroes `reduce` when both `totalBasis` and `totalQuantity` are `0`.
- `[engine.ts:TravelCalculator.calculateTaxes]`: Zeroes `{ neto: 0, iva: 0, ganancias: 0 }` when `totalOp <= 0` or reduction covers `totalOp`; sets producer MNI to `0.0` for `recurringProducerIds` else `config.gananciasMinThreshold || 0`; preserves `existingIva` (and `existingNeto` when `> 0`) when `product.isIvaManual` is truthy.
- `[engine.ts:TravelCalculator.applyFullCalculation]`: Applies `applyAgentContextToBuy`, then `prorateReduction`, then `calculateTaxes` in sequence.
- `[engine.ts:TruckEfficiencyCalculator.evaluateAnomaly]`: Returns `'NONE'` if `isFirstTravel` or `efficiency <= 0`, `'LOW'` if `< 2.4`, `'HIGH'` if `> 3.5`, otherwise `'NONE'`.
- `[engine.ts:OdometerOCRScanner.extractCandidatesFromLines]`: Ignores values `<= 0`, marks `isLikelyTotalOdometer = parsedVal >= 1000 && parsedVal <= 5_000_000`, sorts by odometer likelihood, confidence delta `> 0.2`, then descending value, and deduplicates by numeric value.

## Side Effects
- `[engine.ts:OdometerOCRScanner.scanImageFile]`: Reads global `window.Tesseract`, throws an `Error` if unavailable, and invokes asynchronous external OCR processing via `win.Tesseract.recognize(file, 'eng+spa')`.

## Verification
- Run: `npm run build`
