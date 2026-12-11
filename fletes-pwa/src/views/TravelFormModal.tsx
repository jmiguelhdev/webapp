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
  getExpiringDocumentsAlertList,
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
import { CBUHelper } from '../utils/cbuHelper';
import { Formatters, TerminalHaptics } from '../utils/formatters';
import {
  MetricCard,
  ModalSheet,
  NumericInput,
  OdometerScanModal,
  SearchablePicker,
  StatusBadge,
} from '../components/TerminalUI';

// =============================================================================
// 2. Travel Form Modal (Create / Edit Travel)
// =============================================================================

export const TravelFormModal: React.FC<{
  travelToEdit?: Travel | null;
  store: StoreSnapshot;
  onClose: () => void;
  onSaved: (travel: Travel) => void;
  onToast?: (msg: string) => void;
}> = ({ travelToEdit, store, onClose, onSaved, onToast }) => {
  const [form, setForm] = useState<Travel>(() => {
    if (travelToEdit) {
      return JSON.parse(JSON.stringify(travelToEdit)) as Travel;
    }
    return createTravel(store.config);
  });

  const [ocrTarget, setOcrTarget] = useState<'origin' | 'destination' | 'pump' | null>(null);
  const [quickProducerOpen, setQuickProducerOpen] = useState(false);
  const [saving, setSaving] = useState(false);

  const recalculateBuy = (nextTravel: Travel, cfg: AppConfig = store.config): Travel => {
    const calculatedBuy = TravelCalculator.applyFullCalculation(nextTravel.buy, cfg);
    return { ...nextTravel, buy: calculatedBuy };
  };

  const handleSelectTruck = (truckId: number | null) => {
    if (!truckId) return;
    const tr = store.trucks.find((x) => x.id === truckId);
    if (!tr) return;
    setForm((prev) => ({
      ...prev,
      truck: tr,
      buy: { ...prev.buy, truckId: tr.id },
    }));
  };

  const handleSelectAgent = (agentId: number | null) => {
    const ag = agentId ? store.agents.find((a) => a.id === agentId) || null : null;
    setForm((prev) =>
      recalculateBuy({
        ...prev,
        buy: { ...prev.buy, agent: ag },
      })
    );
  };

  const handleAddProducerFromCatalog = (producerId: number | null) => {
    if (!producerId) return;
    const catProd = store.producers.find((p) => p.id === producerId);
    if (!catProd) return;
    if (form.buy.listOfProducers.some((p) => p.id === catProd.id)) return;
    const newProd: Producer = {
      ...catProd,
      listOfProducts: [createProduct({ name: 'NOVILLO' })],
    };
    setForm((prev) =>
      recalculateBuy({
        ...prev,
        buy: {
          ...prev.buy,
          listOfProducers: [...prev.buy.listOfProducers, newProd],
        },
      })
    );
  };

  const handleAddQuickProducer = () => {
    setQuickProducerOpen(true);
  };

  const confirmQuickProducer = async (data: { name: string; cuit: string; cbu: string }) => {
    const trimmed = data.name.trim();
    const cleanCuit = Formatters.cuit(data.cuit);
    const cleanCbu = CBUHelper.cleanDigits(data.cbu);
    if (!trimmed) {
      setQuickProducerOpen(false);
      return;
    }

    const existing = store.producers.find(
      (p) => p.name.trim().toLowerCase() === trimmed.toLowerCase()
    );
    const catalogProd = existing
      ? {
          ...existing,
          cuit: existing.cuit || cleanCuit,
          cbu: existing.cbu || cleanCbu,
        }
      : createProducer({
          name: trimmed,
          cuit: cleanCuit,
          cbu: cleanCbu,
        });

    if (!existing || (!existing.cuit && cleanCuit) || (!existing.cbu && cleanCbu)) {
      try {
        await persistence.saveProducer(catalogProd);
      } catch (err) {
        onToast?.(
          err instanceof Error ? err.message : 'Error al guardar el productor en el catálogo.'
        );
      }
    }

    const travelProd: Producer = {
      ...catalogProd,
      listOfProducts: [createProduct({ name: 'NOVILLO' })],
    };

    setForm((prev) => {
      if (prev.buy.listOfProducers.some((p) => p.id === travelProd.id)) {
        return prev;
      }
      return recalculateBuy({
        ...prev,
        buy: {
          ...prev.buy,
          listOfProducers: [...prev.buy.listOfProducers, travelProd],
        },
      });
    });
    setQuickProducerOpen(false);
    if (!existing) {
      onToast?.(`Productor "${trimmed}" guardado en el catálogo.`);
    }
  };

  const updateProduct = (producerId: number, productId: number, patch: Partial<Product>) => {
    setForm((prev) =>
      recalculateBuy({
        ...prev,
        buy: {
          ...prev.buy,
          listOfProducers: prev.buy.listOfProducers.map((prod) =>
            prod.id !== producerId
              ? prod
              : {
                  ...prod,
                  listOfProducts: prod.listOfProducts.map((p) =>
                    p.id !== productId ? p : { ...p, ...patch }
                  ),
                }
          ),
        },
      })
    );
  };

  const addProductToProducer = (producerId: number) => {
    setForm((prev) =>
      recalculateBuy({
        ...prev,
        buy: {
          ...prev.buy,
          listOfProducers: prev.buy.listOfProducers.map((prod) =>
            prod.id !== producerId
              ? prod
              : {
                  ...prod,
                  listOfProducts: [...prod.listOfProducts, createProduct({ name: 'NOVILLO' })],
                }
          ),
        },
      })
    );
  };

  const removeProductFromProducer = (producerId: number, productId: number) => {
    setForm((prev) =>
      recalculateBuy({
        ...prev,
        buy: {
          ...prev.buy,
          listOfProducers: prev.buy.listOfProducers.map((prod) =>
            prod.id !== producerId
              ? prod
              : {
                  ...prod,
                  listOfProducts: prod.listOfProducts.filter((p) => p.id !== productId),
                }
          ),
        },
      })
    );
  };

  const removeProducer = (producerId: number) => {
    setForm((prev) =>
      recalculateBuy({
        ...prev,
        buy: {
          ...prev.buy,
          listOfProducers: prev.buy.listOfProducers.filter((p) => p.id !== producerId),
        },
      })
    );
  };

  const addExpense = () => {
    setForm((prev) => ({
      ...prev,
      expenses: [
        ...prev.expenses,
        createExpense({ travelId: prev.id, date: prev.date }),
      ],
    }));
  };

  const updateExpense = (id: number, patch: Partial<Expense>) => {
    setForm((prev) => ({
      ...prev,
      expenses: prev.expenses.map((e) => (e.id === id ? { ...e, ...patch } : e)),
    }));
  };

  const removeExpense = (id: number) => {
    setForm((prev) => ({
      ...prev,
      expenses: prev.expenses.filter((e) => e.id !== id),
    }));
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      const normalizedStatus: TravelStatus = form.isOnlyFreight ? 'FLETE' : form.status;
      const saved = await persistence.saveTravel({
        ...form,
        status: normalizedStatus,
      });
      TerminalHaptics.success();
      onSaved(saved);
      onClose();
    } catch (err) {
      TerminalHaptics.error();
      const msg = err instanceof Error ? err.message : 'Error al guardar el viaje.';
      if (onToast) onToast(msg);
      else console.error(msg);
    } finally {
      setSaving(false);
    }
  };

  const dist = getDistanceKm(form);
  const flete = getFleteCost(form, store.config);
  const profit = getTravelProfit(form, store.config);

  return (
    <ModalSheet
      title={travelToEdit ? `Editar Viaje #${travelToEdit.id}` : 'Nuevo Viaje'}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="t-btn t-btn-muted" onClick={onClose}>
            Cancelar
          </button>
          <button
            type="submit"
            form="travel-form"
            className="t-btn t-btn-green t-btn-filled"
            disabled={saving}
          >
            {saving ? 'Guardando...' : '💾 Guardar Viaje'}
          </button>
        </>
      }
    >
      <form id="travel-form" onSubmit={handleSave} style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
        {/* Live Preview KPIs */}
        <div className="kpi-grid-3">
          <MetricCard title="Distancia" value={`${Formatters.decimal(dist, 0)} km`} tint="var(--t-indigo)" />
          <MetricCard title="Flete" value={Formatters.currency(flete)} tint="var(--t-indigo)" />
          <MetricCard
            title="Ganancia"
            value={Formatters.currency(profit)}
            tint={profit >= 0 ? 'var(--t-emerald)' : 'var(--t-rose)'}
          />
        </div>

        {/* Basic Info */}
        <div className="t-card" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <div className="t-section-label">Datos Generales</div>

          <div className="kpi-grid-2">
            <div className="t-field">
              <label className="t-label">Fecha</label>
              <input
                type="date"
                className="t-input"
                value={form.date}
                onChange={(e) => setForm({ ...form, date: e.target.value })}
                required
              />
            </div>

            <div className="t-field">
              <label className="t-label">Estado</label>
              <select
                className="t-select"
                value={form.status}
                onChange={(e) => {
                  const nextStatus = e.target.value as TravelStatus;
                  setForm({
                    ...form,
                    status: nextStatus,
                    isOnlyFreight: nextStatus === 'FLETE' ? true : form.isOnlyFreight,
                  });
                }}
              >
                <option value="DRAFT">Borrador</option>
                <option value="ACTIVE">Activo / Hacienda</option>
                <option value="FLETE">Solo Flete</option>
              </select>
            </div>
          </div>

          <div className="t-field">
            <label className="t-label">Descripción / Destino</label>
            <input
              type="text"
              className="t-input"
              placeholder="Ej: Azul -> Frigorífico Pampa"
              value={form.description}
              onChange={(e) => setForm({ ...form, description: e.target.value })}
            />
          </div>

          <label
            className="t-row-between"
            style={{
              fontSize: '0.8rem',
              cursor: 'pointer',
              padding: '6px 0',
              color: 'var(--t-text-secondary)',
            }}
          >
            <span>Modo Solo Flete (sin compra de hacienda)</span>
            <input
              type="checkbox"
              checked={form.isOnlyFreight}
              onChange={(e) =>
                setForm({
                  ...form,
                  isOnlyFreight: e.target.checked,
                  status: e.target.checked ? 'FLETE' : form.status === 'FLETE' ? 'ACTIVE' : form.status,
                })
              }
            />
          </label>

          <SearchablePicker
            label="Camión Asignado"
            items={store.trucks}
            selectedId={form.truck?.id || null}
            onSelect={handleSelectTruck}
            getTitle={(t) => (t.licensePlate ? `${t.name} (${t.licensePlate})` : t.name)}
            getSubtitle={(t) =>
              `Chofer: ${t.driver?.name || '-'} • Jaula: ${t.trailer?.name || '-'} (${
                t.trailer?.type === 'DOUBLE' ? 'Doble' : 'Simple'
              })`
            }
            getBadge={(t) => {
              const docAlerts = getExpiringDocumentsAlertList(
                [t],
                t.trailer?.id ? [t.trailer] : [],
                15
              );
              if (docAlerts.length === 0) return null;
              const minDays = docAlerts[0].daysRemaining;
              const hasExpired = minDays <= 0;
              return {
                label: hasExpired
                  ? `⚠️ ${docAlerts.length} vencido${docAlerts.length > 1 ? 's' : ''}`
                  : `⚠️ Vence en ${minDays}d`,
                tone: hasExpired ? 'danger' : 'warning',
              };
            }}
            getSearchTerms={(t) => [t.name, t.licensePlate, t.driver?.name || '']}
          />

          {(() => {
            if (!form.truck?.id) return null;
            const selectedAlerts = getExpiringDocumentsAlertList(
              [form.truck],
              form.truck.trailer?.id ? [form.truck.trailer] : [],
              15
            );
            if (selectedAlerts.length === 0) return null;
            const urgent = selectedAlerts.some((a) => a.daysRemaining <= 0);
            return (
              <div
                className="t-card"
                style={{
                  padding: '10px 12px',
                  borderColor: urgent ? 'var(--t-rose-border)' : 'var(--t-amber-border)',
                  background: urgent ? 'var(--t-rose-bg)' : 'var(--t-amber-bg)',
                  fontSize: '0.78rem',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 4,
                }}
              >
                <div
                  style={{
                    fontWeight: 600,
                    color: urgent ? 'var(--t-rose-text)' : 'var(--t-amber-text)',
                  }}
                >
                  ⚠️ Documentación de la unidad ({selectedAlerts.length})
                </div>
                {selectedAlerts.map((a) => (
                  <div
                    key={`${a.entityType}_${a.documentName}_${a.expirationDate}`}
                    className="t-row-between tabular-nums"
                    style={{ color: 'var(--t-text-primary)', fontSize: '0.74rem' }}
                  >
                    <span>
                      {a.documentName} ({a.entityName})
                    </span>
                    <span
                      style={{
                        fontWeight: 600,
                        color: a.daysRemaining <= 0 ? 'var(--t-rose-text)' : 'var(--t-amber-text)',
                      }}
                    >
                      {a.daysRemaining < 0
                        ? `Vencido hace ${Math.abs(a.daysRemaining)}d`
                        : a.daysRemaining === 0
                        ? 'Vence hoy'
                        : `Vence en ${a.daysRemaining}d`}
                    </span>
                  </div>
                ))}
              </div>
            );
          })()}
        </div>

        {/* Odometers & OCR */}
        <div className="t-card" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <div className="t-section-label">Odómetro y Combustible (con OCR)</div>

          <div className="kpi-grid-2">
            <div className="t-field">
              <div className="t-row-between" style={{ marginBottom: 4 }}>
                <span className="t-label" style={{ margin: 0 }}>Km Origen</span>
                <button
                  type="button"
                  className="t-btn t-btn-sm"
                  style={{ minHeight: 22, padding: '1px 7px', fontSize: '0.68rem' }}
                  onClick={() => setOcrTarget('origin')}
                >
                  📷 OCR
                </button>
              </div>
              <NumericInput
                value={form.kmOnOrigin}
                onChangeValue={(val) => setForm({ ...form, kmOnOrigin: val })}
              />
            </div>

            <div className="t-field">
              <div className="t-row-between" style={{ marginBottom: 4 }}>
                <span className="t-label" style={{ margin: 0 }}>Km Destino</span>
                <button
                  type="button"
                  className="t-btn t-btn-sm"
                  style={{ minHeight: 22, padding: '1px 7px', fontSize: '0.68rem' }}
                  onClick={() => setOcrTarget('destination')}
                >
                  📷 OCR
                </button>
              </div>
              <NumericInput
                value={form.kmOnDestination}
                onChangeValue={(val) => setForm({ ...form, kmOnDestination: val })}
              />
            </div>
          </div>

          <div className="kpi-grid-2">
            <div className="t-field">
              <div className="t-row-between" style={{ marginBottom: 4 }}>
                <span className="t-label" style={{ margin: 0 }}>Km Surtidor</span>
                <button
                  type="button"
                  className="t-btn t-btn-sm"
                  style={{ minHeight: 22, padding: '1px 7px', fontSize: '0.68rem' }}
                  onClick={() => setOcrTarget('pump')}
                >
                  📷 OCR
                </button>
              </div>
              <NumericInput
                value={form.kmOnPump}
                onChangeValue={(val) => setForm({ ...form, kmOnPump: val })}
              />
            </div>

            <div className="t-field">
              <label className="t-label">Litros Cargados</label>
              <NumericInput
                value={form.litersOnPump}
                onChangeValue={(val) => setForm({ ...form, litersOnPump: val })}
              />
            </div>
          </div>

          <div className="kpi-grid-3">
            <div className="t-field">
              <label className="t-label">Tarifa Flete $/km</label>
              <NumericInput
                value={form.pricePerKm}
                onChangeValue={(val) => setForm({ ...form, pricePerKm: val })}
              />
            </div>
            <div className="t-field">
              <label className="t-label">
                Chofer $/km ({form.truck?.trailer?.type === 'DOUBLE' ? 'Doble' : 'Simple'})
              </label>
              <NumericInput
                value={
                  form.truck?.trailer?.type === 'DOUBLE'
                    ? form.driverPricePerKmDouble
                    : form.driverPricePerKmSimple
                }
                onChangeValue={(val) => {
                  if (form.truck?.trailer?.type === 'DOUBLE') {
                    setForm({ ...form, driverPricePerKmDouble: val });
                  } else {
                    setForm({ ...form, driverPricePerKmSimple: val });
                  }
                }}
              />
            </div>
            <div className="t-field">
              <label className="t-label">Gasoil $/L</label>
              <NumericInput
                value={form.fuelPrice}
                onChangeValue={(val) => setForm({ ...form, fuelPrice: val })}
              />
            </div>
          </div>
        </div>

        {/* Expenses */}
        <div className="t-card" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <div className="t-section-label">
            <span>Gastos del Viaje ({form.expenses.length})</span>
            <button type="button" className="t-btn t-btn-sm" onClick={addExpense}>
              + Agregar Gasto
            </button>
          </div>
          {form.expenses.map((exp) => (
            <div key={exp.id} className="t-card-elevated" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              <div className="kpi-grid-2">
                <select
                  className="t-select"
                  value={exp.category}
                  onChange={(e) => updateExpense(exp.id, { category: e.target.value })}
                >
                  {EXPENSE_CATEGORIES.map((c) => (
                    <option key={c} value={c}>
                      {c}
                    </option>
                  ))}
                </select>
                <NumericInput
                  placeholder="Monto $"
                  value={exp.amount}
                  onChangeValue={(val) => updateExpense(exp.id, { amount: val })}
                />
              </div>
              <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                <input
                  type="text"
                  className="t-input"
                  placeholder="Descripción"
                  value={exp.description}
                  onChange={(e) => updateExpense(exp.id, { description: e.target.value })}
                  style={{ flex: 1 }}
                />
                <label
                  style={{
                    fontSize: '0.74rem',
                    whiteSpace: 'nowrap',
                    display: 'flex',
                    alignItems: 'center',
                    gap: 5,
                    color: 'var(--t-text-secondary)',
                    cursor: 'pointer',
                  }}
                >
                  <input
                    type="checkbox"
                    checked={exp.isReimbursable}
                    onChange={(e) => updateExpense(exp.id, { isReimbursable: e.target.checked })}
                  />
                  Reemb.
                </label>
                <button
                  type="button"
                  className="t-btn t-btn-red t-btn-sm"
                  onClick={() => removeExpense(exp.id)}
                  title="Eliminar gasto"
                >
                  ✕
                </button>
              </div>
            </div>
          ))}
        </div>

        {/* Cattle Buy Section */}
        {!form.isOnlyFreight && (
          <div className="t-card" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            <div className="t-section-label">
              <span>Compra de Hacienda</span>
              <span className="tabular-nums" style={{ color: 'var(--t-emerald)', fontWeight: 600 }}>
                Op: {Formatters.currency(getBuyTotalOperation(form.buy))}
              </span>
            </div>

            <SearchablePicker
              label="Comisionista / Consignatario"
              items={store.agents}
              selectedId={form.buy.agent?.id || null}
              onSelect={handleSelectAgent}
              getTitle={(a) => `${a.name} (${Formatters.decimal(a.percent, 1)}%)`}
              getSubtitle={(a) => a.phone || ''}
              getSearchTerms={(a) => [a.name, a.phone]}
              allowClear
              emptyLabel="Sin Comisionista (Directo)"
            />

            <div className="kpi-grid-2">
              <div className="t-field">
                <label className="t-label">Achique Global ($)</label>
                <NumericInput
                  value={form.buy.totalReduce}
                  onChangeValue={(val) =>
                    setForm((prev) =>
                      recalculateBuy({
                        ...prev,
                        buy: { ...prev.buy, totalReduce: val },
                      })
                    )
                  }
                />
              </div>

              <div className="t-field">
                <div className="t-row-between" style={{ marginBottom: 4 }}>
                  <span className="t-label" style={{ margin: 0 }}>Kg Faena Total</span>
                  <button
                    type="button"
                    className="t-btn t-btn-sm"
                    style={{ minHeight: 22, padding: '1px 7px', fontSize: '0.68rem' }}
                    onClick={() => {
                      const amount = form.kgFaenaTotal || form.buy.kgFaenaGlobal;
                      if (amount > 0) {
                        setForm((prev) => ({
                          ...prev,
                          buy: TravelCalculator.distributeKgFaena(prev.buy, amount),
                        }));
                        TerminalHaptics.success();
                      }
                    }}
                  >
                    Prorratear
                  </button>
                </div>
                <NumericInput
                  value={form.kgFaenaTotal || form.buy.kgFaenaGlobal}
                  onChangeValue={(val) => {
                    setForm((prev) => ({
                      ...prev,
                      kgFaenaTotal: val,
                      buy: { ...prev.buy, kgFaenaGlobal: val },
                    }));
                  }}
                />
              </div>
            </div>

            <div style={{ display: 'flex', gap: 8, alignItems: 'flex-end', flexWrap: 'wrap' }}>
              <div style={{ flex: 1, minWidth: 200 }}>
                <SearchablePicker
                  label="Agregar Productor del Catálogo"
                  items={store.producers}
                  selectedId={null}
                  onSelect={handleAddProducerFromCatalog}
                  getTitle={(p) => p.name}
                  getSubtitle={(p) => (p.cuit ? `CUIT: ${Formatters.cuit(p.cuit)}` : '')}
                  getSearchTerms={(p) => [p.name, p.cuit, p.phone]}
                  placeholder="+ Elegir productor..."
                />
              </div>
              <button type="button" className="t-btn t-btn-sm" onClick={handleAddQuickProducer}>
                + Nuevo Rápido
              </button>
            </div>

            {/* Producers & Products */}
            {form.buy.listOfProducers.map((prod) => (
              <div key={prod.id} className="t-card-elevated" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                <div className="t-row-between">
                  <strong style={{ fontSize: '0.86rem', color: 'var(--t-text-primary)' }}>
                    👤 {prod.name}
                  </strong>
                  <div style={{ display: 'flex', gap: 6 }}>
                    <button
                      type="button"
                      className="t-btn t-btn-green t-btn-sm"
                      onClick={() => addProductToProducer(prod.id)}
                    >
                      + Lote
                    </button>
                    <button
                      type="button"
                      className="t-btn t-btn-red t-btn-sm"
                      onClick={() => removeProducer(prod.id)}
                    >
                      ✕
                    </button>
                  </div>
                </div>

                {prod.listOfProducts.map((p) => (
                  <div
                    key={p.id}
                    className="t-card"
                    style={{ display: 'flex', flexDirection: 'column', gap: 8, padding: 10 }}
                  >
                    <div className="t-row-between">
                      <input
                        type="text"
                        className="t-input"
                        placeholder="Categoría (Novillo, Vaca, Vaquillona...)"
                        value={p.name}
                        onChange={(e) => updateProduct(prod.id, p.id, { name: e.target.value })}
                        style={{ flex: 1 }}
                      />
                      <button
                        type="button"
                        className="t-btn t-btn-red t-btn-sm"
                        style={{ marginLeft: 6 }}
                        onClick={() => removeProductFromProducer(prod.id, p.id)}
                      >
                        ✕
                      </button>
                    </div>

                    <div className="kpi-grid-3">
                      <div className="t-field">
                        <label className="t-label">Cabezas</label>
                        <NumericInput
                          allowDecimals={false}
                          value={p.quantity}
                          onChangeValue={(val) =>
                            updateProduct(prod.id, p.id, { quantity: val })
                          }
                        />
                      </div>
                      <div className="t-field">
                        <label className="t-label">Kg Brutos</label>
                        <NumericInput
                          value={p.kg}
                          onChangeValue={(val) =>
                            updateProduct(prod.id, p.id, { kg: val })
                          }
                        />
                      </div>
                      <div className="t-field">
                        <label className="t-label">Desbaste %</label>
                        <NumericInput
                          showZero
                          value={p.roughing}
                          onChangeValue={(val) =>
                            updateProduct(prod.id, p.id, { roughing: val })
                          }
                        />
                      </div>
                    </div>

                    <div className="kpi-grid-3">
                      <div className="t-field">
                        <label className="t-label">Precio $/kg</label>
                        <NumericInput
                          value={p.price}
                          onChangeValue={(val) =>
                            updateProduct(prod.id, p.id, { price: val })
                          }
                        />
                      </div>
                      <div className="t-field">
                        <label className="t-label">Kg Faena</label>
                        <NumericInput
                          value={p.kgFaena}
                          onChangeValue={(val) =>
                            updateProduct(prod.id, p.id, {
                              kgFaena: val,
                              isKgFaenaProrated: false,
                            })
                          }
                        />
                      </div>
                      <div className="t-field">
                        <label className="t-row-between t-label" style={{ cursor: 'pointer' }}>
                          <span>IVA</span>
                          <span style={{ fontSize: '0.68rem', color: 'var(--t-text-secondary)' }}>
                            <input
                              type="checkbox"
                              title="IVA Manual"
                              checked={p.isIvaManual}
                              onChange={(e) =>
                                updateProduct(prod.id, p.id, { isIvaManual: e.target.checked })
                              }
                              style={{ marginRight: 4 }}
                            />
                            Manual
                          </span>
                        </label>
                        <NumericInput
                          disabled={!p.isIvaManual}
                          showZero={!p.isIvaManual}
                          value={p.isIvaManual ? p.taxes.bill.iva : Math.round(p.taxes.bill.iva * 100) / 100}
                          onChangeValue={(val) =>
                            updateProduct(prod.id, p.id, {
                              taxes: {
                                ...p.taxes,
                                bill: { ...p.taxes.bill, iva: val },
                              },
                            })
                          }
                        />
                      </div>
                    </div>

                    <div className="t-row-between tabular-nums" style={{ fontSize: '0.74rem', color: 'var(--t-text-secondary)', marginTop: 2 }}>
                      <span>Limpio: {Formatters.decimal(getProductKgClean(p), 0)} kg</span>
                      <span>Neto: {Formatters.currency(p.taxes.bill.neto)}</span>
                      <strong style={{ color: 'var(--t-emerald)' }}>
                        Fact: {Formatters.currency(getProductFactura(p))}
                      </strong>
                    </div>
                  </div>
                ))}
              </div>
            ))}
          </div>
        )}
      </form>

      {ocrTarget && (
        <OdometerScanModal
          title={
            ocrTarget === 'origin'
              ? 'Odómetro Origen'
              : ocrTarget === 'destination'
              ? 'Odómetro Destino'
              : 'Odómetro Surtidor'
          }
          onClose={() => setOcrTarget(null)}
          onSelectValue={(val) => {
            if (ocrTarget === 'origin') setForm((prev) => ({ ...prev, kmOnOrigin: val }));
            else if (ocrTarget === 'destination')
              setForm((prev) => ({ ...prev, kmOnDestination: val }));
            else setForm((prev) => ({ ...prev, kmOnPump: val }));
          }}
        />
      )}

      {quickProducerOpen && (
        <QuickProducerModal
          onClose={() => setQuickProducerOpen(false)}
          onConfirm={confirmQuickProducer}
        />
      )}
    </ModalSheet>
  );
};

const QuickProducerModal: React.FC<{
  onClose: () => void;
  onConfirm: (data: { name: string; cuit: string; cbu: string }) => Promise<void>;
}> = ({ onClose, onConfirm }) => {
  const [name, setName] = useState('');
  const [cuit, setCuit] = useState('');
  const [cbu, setCbu] = useState('');
  const [saving, setSaving] = useState(false);

  const cuitValid = CBUHelper.isValidCUIT(cuit);
  const cbuValid = CBUHelper.isValidCBU(cbu);
  const bankInfo = CBUHelper.decode(cbu);
  const canSubmit = name.trim().length > 0 && cuitValid && cbuValid && !saving;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canSubmit) return;
    setSaving(true);
    try {
      await onConfirm({ name, cuit, cbu });
    } finally {
      setSaving(false);
    }
  };

  return (
    <ModalSheet
      title="Nuevo Productor Rápido"
      onClose={onClose}
      zIndex={180}
      footer={
        <>
          <button type="button" className="t-btn t-btn-muted t-btn-sm" onClick={onClose}>
            Cancelar
          </button>
          <button
            type="submit"
            form="quick-producer-form"
            className="t-btn t-btn-filled t-btn-sm"
            disabled={!canSubmit}
          >
            {saving ? 'Guardando...' : 'Guardar y Agregar'}
          </button>
        </>
      }
    >
      <form
        id="quick-producer-form"
        onSubmit={handleSubmit}
        style={{ display: 'flex', flexDirection: 'column', gap: 12 }}
      >
        <div className="t-field">
          <label className="t-label">Nombre / Razón social</label>
          <input
            type="text"
            className="t-input"
            required
            autoFocus
            placeholder="Ej: Estancia La Esperanza"
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
        </div>

        <div className="t-field">
          <div className="t-row-between" style={{ marginBottom: 4 }}>
            <label className="t-label" style={{ margin: 0 }}>CUIT</label>
            <span
              className="tabular-nums"
              style={{
                fontSize: '0.7rem',
                color: cuitValid ? 'var(--t-emerald-text)' : 'var(--t-amber-text)',
              }}
            >
              {cuitValid ? 'CUIT válido ✓' : '11 dígitos requeridos'}
            </span>
          </div>
          <input
            type="text"
            inputMode="numeric"
            className="t-input tabular-nums"
            required
            placeholder="20-12345678-6"
            value={cuit}
            onChange={(e) => setCuit(e.target.value)}
          />
        </div>

        <div className="t-field">
          <div className="t-row-between" style={{ marginBottom: 4 }}>
            <label className="t-label" style={{ margin: 0 }}>CBU / CVU</label>
            <span
              className="tabular-nums"
              style={{
                fontSize: '0.7rem',
                color: cbuValid ? 'var(--t-emerald-text)' : 'var(--t-amber-text)',
              }}
            >
              {cbuValid ? `✓ ${bankInfo.bankName}` : '22 dígitos requeridos'}
            </span>
          </div>
          <input
            type="text"
            inputMode="numeric"
            className="t-input tabular-nums"
            required
            placeholder="22 dígitos (CBU o CVU)"
            value={cbu}
            onChange={(e) => setCbu(e.target.value)}
          />
        </div>
      </form>
    </ModalSheet>
  );
};
