import React, { useMemo, useState } from 'react';
import {
  AppConfig,
  EXPENSE_CATEGORIES,
  Expense,
  Producer,
  Product,
  Travel,
  TravelStatus,
  createExpense,
  createProducer,
  createProduct,
  createTravel,
  getActualKgFaena,
  getBuyTotalKgClean,
  getBuyTotalOperation,
  getBuyTotalQuantity,
  getCategoryColor,
  getDistanceKm,
  getDriverCost,
  getEffectiveYield,
  getFinalCostPerKg,
  getFleteCalculationDetail,
  getFleteCost,
  getFuelCost,
  getGastosDelViaje,
  getInitialCostPerKg,
  getProducerTotalKgClean,
  getProducerTotalQuantity,
  getProductCommissionAmount,
  getProductFactura,
  getProductKgClean,
  getProductOperation,
  getProductYield,
  getTransportCostPerKg,
  getTravelDisplayTitle,
  getTravelProfit,
  hasBuyFacturaWarning,
  resolveProductCategory,
} from '../domain/models';
import { TravelCalculator, TruckEfficiencyCalculator, getFuelAnomalyDisplayName } from '../domain/engine';
import { StoreSnapshot, persistence } from '../services/persistence';
import {
  WhatsAppShareHelper,
  exportProducerLiquidationPdf,
  exportTravelPdf,
} from '../services/exporters';
import { Formatters, TerminalHaptics } from '../utils/formatters';
import {
  MetricCard,
  ModalSheet,
  OdometerScanModal,
  PromptDialog,
  SearchablePicker,
  StatusBadge,
} from '../components/TerminalUI';

// =============================================================================
// 1. Travel Detail Modal
// =============================================================================

export const TravelDetailModal: React.FC<{
  travelId: number;
  store: StoreSnapshot;
  onClose: () => void;
  onEdit: (travel: Travel) => void;
  onDeleted: () => void;
  onToast: (msg: string) => void;
}> = ({ travelId, store, onClose, onEdit, onDeleted, onToast }) => {
  const travel = store.travels.find((t) => t.id === travelId);
  const [confirmDelete, setConfirmDelete] = useState(false);

  const effResult = useMemo(() => {
    if (!travel) return null;
    const prev = TruckEfficiencyCalculator.findPreviousKmOnPump(travel, store.travels);
    return TruckEfficiencyCalculator.calculateSingleEfficiency(
      travel.id,
      travel.kmOnPump,
      prev,
      travel.litersOnPump
    );
  }, [travel, store.travels]);

  if (!travel) {
    return (
      <ModalSheet title="Detalle de Viaje" onClose={onClose}>
        <div className="t-card" style={{ color: 'var(--t-amber)' }}>
          Viaje #{travelId} no encontrado.
        </div>
      </ModalSheet>
    );
  }

  const dist = getDistanceKm(travel);
  const flete = getFleteCost(travel, store.config);
  const driverCost = getDriverCost(travel);
  const fuelCost = getFuelCost(travel);
  const gastos = getGastosDelViaje(travel);
  const profit = getTravelProfit(travel, store.config);
  const actualFaena = getActualKgFaena(travel);

  return (
    <ModalSheet
      title={getTravelDisplayTitle(travel)}
      onClose={onClose}
      footer={
        <>
          <button
            type="button"
            className="t-btn t-btn-green t-btn-sm"
            onClick={() => {
              TerminalHaptics.click();
              const msg = WhatsAppShareHelper.formatTravelLiquidationMessage(travel, store.config);
              WhatsAppShareHelper.openWhatsApp(msg);
            }}
          >
            <span>📲</span> WhatsApp
          </button>
          <button
            type="button"
            className="t-btn t-btn-sm"
            onClick={() => {
              TerminalHaptics.click();
              exportTravelPdf(travel, store.config);
              onToast('PDF del viaje generado.');
            }}
          >
            <span>📄</span> PDF
          </button>
          <button
            type="button"
            className="t-btn t-btn-sm"
            onClick={() => {
              TerminalHaptics.click();
              onEdit(travel);
            }}
          >
            <span>✏️</span> Editar
          </button>
          {!confirmDelete ? (
            <button
              type="button"
              className="t-btn t-btn-red t-btn-sm"
              onClick={() => {
                TerminalHaptics.warning();
                setConfirmDelete(true);
              }}
            >
              <span>🗑️</span> Eliminar
            </button>
          ) : (
            <button
              type="button"
              className="t-btn t-btn-red t-btn-filled t-btn-sm"
              onClick={async () => {
                TerminalHaptics.heavy();
                try {
                  await persistence.deleteTravel(travel.id);
                  onToast('Viaje eliminado.');
                  onDeleted();
                  onClose();
                } catch (err) {
                  TerminalHaptics.error();
                  onToast(err instanceof Error ? err.message : 'Error al eliminar viaje.');
                }
              }}
            >
              Confirmar Borrado
            </button>
          )}
        </>
      }
    >
      {/* Header Metadata */}
      <div className="t-card">
        <div className="t-row-between" style={{ marginBottom: 10 }}>
          <StatusBadge status={travel.status} />
          <span className="tabular-nums" style={{ fontSize: '0.74rem', color: 'var(--t-text-secondary)' }}>
            {Formatters.displayDate(travel.date)} • ID #{travel.id}
          </span>
        </div>

        <div style={{ fontSize: '0.88rem', fontWeight: 600, color: 'var(--t-text-primary)' }}>
          🚚 {travel.truck?.name || 'Sin Camión'}{' '}
          {travel.truck?.licensePlate && (
            <span className="tabular-nums" style={{ color: 'var(--t-text-secondary)', fontWeight: 400 }}>
              ({travel.truck.licensePlate})
            </span>
          )}
        </div>
        <div style={{ fontSize: '0.78rem', color: 'var(--t-text-secondary)', marginTop: 4 }}>
          👤 Chofer: {travel.truck?.driver?.name || 'Sin asignar'} • Jaula:{' '}
          {travel.truck?.trailer?.name || '-'} ({travel.truck?.trailer?.type === 'DOUBLE' ? 'Doble' : 'Simple'})
        </div>
      </div>

      {/* Logistics KPIs */}
      <div className="kpi-grid-3">
        <MetricCard title="Distancia" value={`${Formatters.decimal(dist, 0)} km`} tint="var(--t-indigo)" />
        <MetricCard title="Flete" value={Formatters.currency(flete)} tint="var(--t-indigo)" />
        <MetricCard
          title="Ganancia Neta"
          value={Formatters.currency(profit)}
          tint={profit >= 0 ? 'var(--t-emerald)' : 'var(--t-rose)'}
        />
      </div>

      {/* Logistics Breakdown */}
      <div className="t-card">
        <div className="t-section-label">Desglose Logístico y Combustible</div>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 7, fontSize: '0.8rem' }}>
          <div className="t-row-between">
            <span style={{ color: 'var(--t-text-secondary)' }}>Odómetro (Orig → Dest)</span>
            <span className="tabular-nums">
              {Formatters.decimal(travel.kmOnOrigin, 0)} → {Formatters.decimal(travel.kmOnDestination, 0)} km
            </span>
          </div>
          <div className="t-row-between">
            <span style={{ color: 'var(--t-text-secondary)' }}>Cálculo Flete</span>
            <span className="tabular-nums" style={{ color: 'var(--t-indigo)', fontWeight: 500 }}>
              {getFleteCalculationDetail(travel, store.config)}
            </span>
          </div>
          <div className="t-row-between">
            <span style={{ color: 'var(--t-text-secondary)' }}>Pago Chofer</span>
            <span className="tabular-nums" style={{ color: 'var(--t-amber)', fontWeight: 500 }}>
              {Formatters.currency(driverCost)}
            </span>
          </div>
          <div className="t-row-between">
            <span style={{ color: 'var(--t-text-secondary)' }}>Combustible Est.</span>
            <span className="tabular-nums" style={{ color: 'var(--t-amber)', fontWeight: 500 }}>
              {Formatters.currency(fuelCost)}
            </span>
          </div>
          <div className="t-row-between">
            <span style={{ color: 'var(--t-text-secondary)' }}>Gastos Operativos</span>
            <span className="tabular-nums" style={{ color: 'var(--t-rose)', fontWeight: 500 }}>
              {Formatters.currency(gastos)}
            </span>
          </div>
          {travel.kmOnPump > 0 && (
            <div className="t-row-between">
              <span style={{ color: 'var(--t-text-secondary)' }}>Surtidor / Consumo</span>
              <span className="tabular-nums">
                {Formatters.decimal(travel.kmOnPump, 0)} km • {Formatters.decimal(travel.litersOnPump, 1)} L
                {effResult && effResult.efficiency > 0 && (
                  <strong
                    style={{
                      marginLeft: 6,
                      color: effResult.anomalyType === 'NONE' ? 'var(--t-emerald)' : 'var(--t-amber)',
                    }}
                  >
                    ({Formatters.decimal(effResult.efficiency, 2)} km/l{' '}
                    {effResult.anomalyType !== 'NONE'
                      ? `— ${getFuelAnomalyDisplayName(effResult.anomalyType)}`
                      : ''}
                    )
                  </strong>
                )}
              </span>
            </div>
          )}
        </div>
      </div>

      {/* Expenses List */}
      {(travel.expenses || []).length > 0 && (
        <div className="t-card">
          <div className="t-section-label">Gastos Registrados ({travel.expenses.length})</div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            {travel.expenses.map((exp) => (
              <div key={exp.id} className="t-row-between" style={{ fontSize: '0.78rem' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                  <span className="t-pill t-pill-default" style={{ fontSize: '0.68rem' }}>{exp.category}</span>
                  <span style={{ color: 'var(--t-text-primary)' }}>{exp.description || 'Sin detalle'}</span>
                  {exp.isReimbursable && (
                    <span className="t-pill t-pill-active" style={{ fontSize: '0.66rem' }}>Reembolsable</span>
                  )}
                </div>
                <strong className="tabular-nums" style={{ color: 'var(--t-text-primary)' }}>
                  {Formatters.currency(exp.amount)}
                </strong>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Hacienda & Producers */}
      {!travel.isOnlyFreight && (
        <div className="t-card">
          <div className="t-section-label">
            <span>Hacienda y Liquidación</span>
            {hasBuyFacturaWarning(travel.buy) && (
              <span className="t-pill t-pill-warning" style={{ fontSize: '0.68rem' }}>
                Revisar % Factura/Op
              </span>
            )}
          </div>

          <div className="kpi-grid-3" style={{ marginBottom: 10 }}>
            <MetricCard title="Cabezas" value={String(getBuyTotalQuantity(travel.buy))} tint="var(--t-indigo)" />
            <MetricCard
              title="Kg Limpios"
              value={Formatters.weight(getBuyTotalKgClean(travel.buy))}
              tint="var(--t-indigo)"
            />
            <MetricCard
              title="Total Operación"
              value={Formatters.currency(getBuyTotalOperation(travel.buy))}
              tint="var(--t-emerald)"
            />
          </div>

          {actualFaena > 0 && (
            <div className="kpi-grid-3" style={{ marginBottom: 10 }}>
              <MetricCard
                title="Kg Faena"
                value={Formatters.weight(actualFaena)}
                subtitle={`Rdo: ${Formatters.decimal(getEffectiveYield(travel) * 100, 2)}%`}
                tint="var(--t-amber)"
              />
              <MetricCard
                title="Costo Gancho Inic."
                value={`${Formatters.currency(getInitialCostPerKg(travel))}/kg`}
                subtitle={`+Flete ${Formatters.currency(getTransportCostPerKg(travel, store.config))}`}
                tint="var(--t-indigo)"
              />
              <MetricCard
                title="Costo Gancho Final"
                value={`${Formatters.currency(getFinalCostPerKg(travel, store.config))}/kg`}
                tint="var(--t-emerald)"
              />
            </div>
          )}

          {travel.buy?.agent && (
            <div
              style={{
                fontSize: '0.78rem',
                color: 'var(--t-text-secondary)',
                marginBottom: 10,
                padding: '6px 10px',
                background: 'rgba(255, 255, 255, 0.02)',
                borderRadius: 'var(--t-radius-sm)',
                border: '1px solid var(--t-border)',
              }}
            >
              🤝 Comisionista: <strong style={{ color: 'var(--t-text-primary)' }}>{travel.buy.agent.name}</strong>{' '}
              <span className="tabular-nums">({Formatters.decimal(travel.buy.agent.percent, 1)}%)</span>
            </div>
          )}

          {(travel.buy?.listOfProducers || []).length === 0 ? (
            <div style={{ fontSize: '0.78rem', color: 'var(--t-text-muted)' }}>
              Sin productores cargados en este viaje.
            </div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              {travel.buy.listOfProducers.map((prod) => {
                const prodTotalFact = (prod.listOfProducts || []).reduce(
                  (acc, p) => acc + getProductFactura(p),
                  0
                );
                return (
                  <div key={prod.id} className="t-card-elevated">
                    <div className="t-row-between" style={{ marginBottom: 8 }}>
                      <div>
                        <div style={{ fontWeight: 600, fontSize: '0.86rem', color: 'var(--t-text-primary)' }}>
                          {prod.name}
                        </div>
                        <div className="tabular-nums" style={{ fontSize: '0.74rem', color: 'var(--t-text-secondary)', marginTop: 2 }}>
                          {prod.cuit ? `CUIT: ${Formatters.cuit(prod.cuit)} • ` : ''}
                          {getProducerTotalQuantity(prod)} cab •{' '}
                          {Formatters.decimal(getProducerTotalKgClean(prod), 0)} kg limpios
                        </div>
                      </div>
                      <div style={{ display: 'flex', gap: 5 }}>
                        <button
                          type="button"
                          className="t-btn t-btn-green t-btn-sm"
                          title="Enviar liquidación por WhatsApp"
                          onClick={() => {
                            const txt = WhatsAppShareHelper.formatProducerPurchaseMessage(travel, prod);
                            WhatsAppShareHelper.openWhatsApp(txt, prod.phone);
                          }}
                        >
                          📲
                        </button>
                        <button
                          type="button"
                          className="t-btn t-btn-sm"
                          title="Descargar Liquidación PDF"
                          onClick={() => exportProducerLiquidationPdf(travel, prod)}
                        >
                          📄
                        </button>
                      </div>
                    </div>

                    {(prod.listOfProducts || []).map((p) => {
                      const cat = resolveProductCategory(p.name);
                      return (
                        <div
                          key={p.id}
                          style={{
                            borderTop: '1px solid var(--t-border)',
                            paddingTop: 8,
                            marginTop: 8,
                            fontSize: '0.76rem',
                          }}
                        >
                          <div className="t-row-between">
                            <span style={{ fontWeight: 500, color: 'var(--t-text-primary)' }}>
                              <span className="t-pill t-pill-default" style={{ fontSize: '0.66rem', marginRight: 6 }}>
                                {cat}
                              </span>{' '}
                              {p.name || cat} — <span className="tabular-nums">{p.quantity} cab</span>
                            </span>
                            <strong className="tabular-nums" style={{ color: 'var(--t-emerald)' }}>
                              {Formatters.currency(getProductFactura(p))}
                            </strong>
                          </div>
                          <div className="tabular-nums" style={{ color: 'var(--t-text-secondary)', marginTop: 3 }}>
                            Bruto: {Formatters.decimal(p.kg, 0)} kg (-{p.roughing}%) → Limpio:{' '}
                            {Formatters.decimal(getProductKgClean(p), 0)} kg × {Formatters.currency(p.price)}
                          </div>
                          <div className="tabular-nums" style={{ color: 'var(--t-text-muted)', marginTop: 2, fontSize: '0.72rem' }}>
                            Neto: {Formatters.currency(p.taxes.bill.neto)} • IVA ({p.isIvaManual ? 'Manual' : 'Auto'}
                            ): {Formatters.currency(p.taxes.bill.iva)} • Gan:{' '}
                            {Formatters.currency(p.taxes.bill.ganancias)}
                            {p.reduce > 0 && ` • Achique: -${Formatters.currency(p.reduce)}`}
                            {p.kgFaena > 0 &&
                              ` • Faena: ${Formatters.decimal(p.kgFaena, 0)} kg (${Formatters.decimal(
                                getProductYield(p) * 100,
                                1
                              )}%)`}
                          </div>
                        </div>
                      );
                    })}

                    <div
                      className="t-row-between"
                      style={{
                        borderTop: '1px solid var(--t-border)',
                        marginTop: 10,
                        paddingTop: 8,
                        fontSize: '0.8rem',
                      }}
                    >
                      <span style={{ color: 'var(--t-text-secondary)', textTransform: 'uppercase', fontSize: '0.72rem', letterSpacing: '0.04em' }}>
                        Total Factura Productor
                      </span>
                      <strong className="tabular-nums" style={{ color: 'var(--t-indigo)' }}>
                        {Formatters.currency(prodTotalFact)}
                      </strong>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}
    </ModalSheet>
  );
};
