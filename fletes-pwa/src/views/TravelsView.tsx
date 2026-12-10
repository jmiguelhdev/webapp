import React, { useMemo, useState } from 'react';
import {
  Travel,
  generateNumericId,
  getActualKgFaena,
  getBuyTotalOperation,
  getBuyTotalQuantity,
  getDistanceKm,
  getExpiringDocumentsAlertList,
  getFleteCost,
  getProducerNamesDisplay,
  getSubtitleDetail,
  getTravelDisplayTitle,
  getTravelProfit,
} from '../domain/models';
import { StoreSnapshot, persistence } from '../services/persistence';
import { WhatsAppShareHelper, exportTravelPdf } from '../services/exporters';
import { Formatters, TerminalHaptics } from '../utils/formatters';
import {
  ConfirmDialog,
  DocumentAlertBanner,
  StatusBadge,
} from '../components/TerminalUI';
import { TravelDetailModal, TravelFormModal } from './TravelModals';

type TravelFilter = 'ALL' | 'ACTIVE' | 'DRAFT' | 'FLETE';

export const TravelsView: React.FC<{
  store: StoreSnapshot;
  onNavigateTab: (tab: 'travels' | 'fleet' | 'reports' | 'config') => void;
  onToast: (msg: string) => void;
}> = ({ store, onNavigateTab, onToast }) => {
  const [searchText, setSearchText] = useState('');
  const [filter, setFilter] = useState<TravelFilter>('ALL');
  const [detailTravelId, setDetailTravelId] = useState<number | null>(null);
  const [editingTravel, setEditingTravel] = useState<Travel | null | 'NEW'>(null);
  const [openMenuId, setOpenMenuId] = useState<number | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<Travel | null>(null);

  const filterCounts = useMemo(() => {
    let active = 0;
    let draft = 0;
    let flete = 0;
    for (const t of store.travels) {
      if (t.status === 'ACTIVE') active += 1;
      if (t.status === 'DRAFT') draft += 1;
      if (t.isOnlyFreight || t.status === 'FLETE') flete += 1;
    }
    return { ALL: store.travels.length, ACTIVE: active, DRAFT: draft, FLETE: flete };
  }, [store.travels]);

  const alerts = useMemo(
    () => getExpiringDocumentsAlertList(store.trucks, store.trailers, 15),
    [store.trucks, store.trailers]
  );

  const filteredTravels = useMemo(() => {
    const q = searchText.trim().toLowerCase();
    return store.travels.filter((travel) => {
      if (filter === 'ACTIVE' && travel.status !== 'ACTIVE') return false;
      if (filter === 'DRAFT' && travel.status !== 'DRAFT') return false;
      if (filter === 'FLETE' && !travel.isOnlyFreight && travel.status !== 'FLETE') return false;

      if (!q) return true;
      return (
        (travel.description || '').toLowerCase().includes(q) ||
        (travel.truck?.name || '').toLowerCase().includes(q) ||
        (travel.truck?.driver?.name || '').toLowerCase().includes(q) ||
        String(travel.id).includes(q) ||
        (travel.buy?.listOfProducers || []).some((p) => (p.name || '').toLowerCase().includes(q)) ||
        (travel.buy?.agent?.name || '').toLowerCase().includes(q)
      );
    });
  }, [store.travels, filter, searchText]);

  const totalKms = useMemo(
    () => filteredTravels.reduce((acc, t) => acc + getDistanceKm(t), 0),
    [filteredTravels]
  );

  const totalProfit = useMemo(
    () => filteredTravels.reduce((acc, t) => acc + getTravelProfit(t, store.config), 0),
    [filteredTravels, store.config]
  );

  const formattedProfitParts = useMemo(() => {
    const formatted = Formatters.currency(totalProfit);
    const commaIdx = formatted.lastIndexOf(',');
    if (commaIdx === -1) return { whole: formatted, decimals: '' };
    return {
      whole: formatted.slice(0, commaIdx),
      decimals: formatted.slice(commaIdx),
    };
  }, [totalProfit]);

  const handleDuplicate = async (travel: Travel) => {
    TerminalHaptics.click();
    const copy: Travel = {
      ...(JSON.parse(JSON.stringify(travel)) as Travel),
      id: generateNumericId(),
      rawDocId: undefined,
      status: 'DRAFT',
      date: Formatters.isoDate(new Date()),
      kmOnOrigin: travel.kmOnDestination > 0 ? travel.kmOnDestination : travel.kmOnOrigin,
      kmOnDestination: 0,
      expenses: [],
      updatedAt: Date.now(),
      isDirty: true,
    };
    await persistence.saveTravel(copy);
    TerminalHaptics.success();
    onToast('Viaje duplicado como Borrador.');
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      {/* Expiring Docs Alert Banner */}
      <DocumentAlertBanner alerts={alerts} onNavigateFleet={() => onNavigateTab('fleet')} />

      {/* Search & New Action */}
      <div style={{ display: 'flex', gap: 10 }}>
        <div className="t-search-wrap" style={{ flex: 1 }}>
          <span className="t-search-icon">🔍</span>
          <input
            type="text"
            className="t-input t-search-input"
            placeholder="Buscar por chofer, camión, productor, destino..."
            value={searchText}
            onChange={(e) => setSearchText(e.target.value)}
          />
          {searchText && (
            <button
              type="button"
              className="t-search-clear"
              onClick={() => setSearchText('')}
              aria-label="Limpiar búsqueda"
            >
              ✕
            </button>
          )}
        </div>
        <button
          type="button"
          className="t-btn t-btn-filled"
          style={{ whiteSpace: 'nowrap' }}
          onClick={() => {
            TerminalHaptics.click();
            setEditingTravel('NEW');
          }}
        >
          <span>+ Nuevo Viaje</span>
        </button>
      </div>

      {/* Scrollable Filter Chips with Counters */}
      <div className="chips-scroll" role="tablist" aria-label="Filtrar viajes">
        {(
          [
            ['ALL', 'Todos'],
            ['ACTIVE', 'Activos'],
            ['DRAFT', 'Borradores'],
            ['FLETE', 'Solo Flete'],
          ] as Array<[TravelFilter, string]>
        ).map(([val, label]) => (
          <button
            key={val}
            type="button"
            role="tab"
            aria-selected={filter === val}
            className={`chip-btn ${filter === val ? 'active' : ''}`}
            onClick={() => {
              TerminalHaptics.selection();
              setFilter(val);
            }}
          >
            <span>{label}</span>
            <span className="chip-count">{filterCounts[val]}</span>
          </button>
        ))}
      </div>

      {/* Fintech Financial Summary (No Clipping, Split Decimals) */}
      <section className="fintech-summary" aria-label="Resumen financiero">
        <div className="fintech-hero">
          <span className="fintech-hero-label">Ganancia Estimada</span>
          <div className="fintech-hero-amount">
            <span>{formattedProfitParts.whole}</span>
            {formattedProfitParts.decimals && (
              <span className="fintech-hero-decimals">{formattedProfitParts.decimals}</span>
            )}
          </div>
        </div>

        <div className="fintech-secondary-kpis">
          <div className="fintech-mini-stat">
            <span className="fintech-mini-label">Viajes</span>
            <span className="fintech-mini-value">{filteredTravels.length}</span>
          </div>
          <div className="fintech-mini-stat">
            <span className="fintech-mini-label">Distancia Total</span>
            <span className="fintech-mini-value">{Formatters.decimal(totalKms, 0)} km</span>
          </div>
        </div>
      </section>

      {/* Travel List */}
      {filteredTravels.length === 0 ? (
        <div className="t-card" style={{ textAlign: 'center', padding: '36px 16px' }}>
          <div style={{ fontWeight: 600, fontSize: '0.96rem', color: 'var(--t-text-primary)' }}>
            {searchText ? 'Sin resultados para la búsqueda' : 'No hay viajes en esta sección'}
          </div>
          <div style={{ color: 'var(--t-text-muted)', fontSize: '0.8rem', marginTop: 6 }}>
            {searchText
              ? `No se encontraron coincidencias para "${searchText}".`
              : 'Podés iniciar un nuevo registro presionando "+ Nuevo Viaje".'}
          </div>
        </div>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          {filteredTravels.map((travel) => {
            const profit = getTravelProfit(travel, store.config);
            const flete = getFleteCost(travel, store.config);
            const heads = getBuyTotalQuantity(travel.buy);
            const buyTotal = getBuyTotalOperation(travel.buy);
            const faena = getActualKgFaena(travel);
            const distance = getDistanceKm(travel);

            return (
              <div
                key={travel.id}
                className="t-card t-card-clickable"
                onClick={() => {
                  TerminalHaptics.click();
                  setDetailTravelId(travel.id);
                }}
              >
                {/* Header row: Status + Date */}
                <div className="t-row-between" style={{ marginBottom: 8 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                    <StatusBadge status={travel.status} />
                    {travel.isDirty && (
                      <span
                        className="t-badge tabular-nums"
                        style={{
                          background: 'var(--t-amber-bg)',
                          color: 'var(--t-amber-text)',
                          borderColor: 'var(--t-amber-border)',
                        }}
                      >
                        Pendiente Sync
                      </span>
                    )}
                  </div>
                  <span
                    className="tabular-nums"
                    style={{ fontSize: '0.75rem', color: 'var(--t-text-muted)', fontWeight: 500 }}
                  >
                    {Formatters.displayDate(travel.date)}
                  </span>
                </div>

                {/* Title and Detail */}
                <div className="t-row-between" style={{ alignItems: 'flex-start', gap: 12 }}>
                  <div style={{ minWidth: 0, flex: 1 }}>
                    <div
                      style={{
                        fontWeight: 600,
                        fontSize: '0.95rem',
                        color: 'var(--t-text-primary)',
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap',
                        letterSpacing: '-0.015em',
                      }}
                    >
                      {getTravelDisplayTitle(travel)}
                    </div>
                    <div
                      style={{ fontSize: '0.78rem', color: 'var(--t-text-secondary)', marginTop: 3 }}
                    >
                      {getSubtitleDetail(travel) || 'Sin unidad asignada'}
                    </div>

                    {!travel.isOnlyFreight && heads > 0 && (
                      <div
                        className="tabular-nums"
                        style={{
                          fontSize: '0.74rem',
                          color: 'var(--t-text-secondary)',
                          marginTop: 6,
                          display: 'flex',
                          alignItems: 'center',
                          gap: 6,
                          flexWrap: 'wrap',
                        }}
                      >
                        <span style={{ color: 'var(--t-text-primary)', fontWeight: 500 }}>
                          🐂 {getProducerNamesDisplay(travel)}
                        </span>
                        <span>•</span>
                        <span>{heads} cabezas</span>
                        {faena > 0 && (
                          <>
                            <span>•</span>
                            <span>Faena: {Formatters.weight(faena)}</span>
                          </>
                        )}
                        {buyTotal > 0 && (
                          <>
                            <span>•</span>
                            <span>Op: {Formatters.currencyCompact(buyTotal)}</span>
                          </>
                        )}
                      </div>
                    )}
                  </div>

                  {/* Operational & Financial Summary */}
                  <div className="travel-amounts">
                    <div className={`travel-gross ${flete === 0 && profit === 0 ? 'is-pending' : ''}`}>
                      {Formatters.currency(flete)}
                    </div>
                    {flete === 0 && profit === 0 ? (
                      <span className="net-badge is-neutral">Pendiente de liquidar</span>
                    ) : (
                      <span className={`net-badge ${profit >= 0 ? 'is-positive' : 'is-negative'}`}>
                        {profit >= 0 ? '+' : ''}
                        {Formatters.currency(profit)} neto
                      </span>
                    )}
                  </div>
                </div>

                {/* Clean Footer: Distance + Minimalist Icon Actions */}
                <div className="card-footer-clean" onClick={(e) => e.stopPropagation()}>
                  <span className="card-meta-km">
                    {distance > 0 ? `${Formatters.decimal(distance, 0)} km recorridos` : 'Sin kilometraje'}
                  </span>

                  <div className="card-actions-minimal">
                    <button
                      type="button"
                      className="icon-action-btn"
                      title="Compartir por WhatsApp"
                      aria-label="Compartir por WhatsApp"
                      onClick={() => {
                        TerminalHaptics.click();
                        const txt = WhatsAppShareHelper.formatTravelLiquidationMessage(travel, store.config);
                        WhatsAppShareHelper.openWhatsApp(txt);
                      }}
                    >
                      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                        <path d="M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5z" />
                      </svg>
                    </button>

                    <button
                      type="button"
                      className="icon-action-btn"
                      title="Descargar PDF"
                      aria-label="Descargar PDF"
                      onClick={() => {
                        TerminalHaptics.click();
                        exportTravelPdf(travel, store.config);
                        onToast('Comprobante PDF generado.');
                      }}
                    >
                      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                        <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
                        <polyline points="7 10 12 15 17 10" />
                        <line x1="12" y1="15" x2="12" y2="3" />
                      </svg>
                    </button>

                    <button
                      type="button"
                      className="icon-action-btn"
                      title="Más acciones"
                      aria-label="Más acciones"
                      aria-expanded={openMenuId === travel.id}
                      onClick={() => {
                        TerminalHaptics.click();
                        setOpenMenuId((cur) => (cur === travel.id ? null : travel.id));
                      }}
                    >
                      <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                        <circle cx="5" cy="12" r="1.75" />
                        <circle cx="12" cy="12" r="1.75" />
                        <circle cx="19" cy="12" r="1.75" />
                      </svg>
                    </button>

                    {openMenuId === travel.id && (
                      <div className="card-overflow-menu" role="menu">
                        <button
                          type="button"
                          role="menuitem"
                          className="card-overflow-item"
                          onClick={() => {
                            setOpenMenuId(null);
                            void handleDuplicate(travel).catch((err) =>
                              onToast(err instanceof Error ? err.message : 'Error al duplicar.')
                            );
                          }}
                        >
                          Duplicar
                        </button>
                        <button
                          type="button"
                          role="menuitem"
                          className="card-overflow-item is-danger"
                          onClick={() => {
                            setOpenMenuId(null);
                            setDeleteTarget(travel);
                          }}
                        >
                          Eliminar
                        </button>
                      </div>
                    )}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {detailTravelId !== null && (
        <TravelDetailModal
          travelId={detailTravelId}
          store={store}
          onClose={() => setDetailTravelId(null)}
          onEdit={(tr) => {
            setDetailTravelId(null);
            setEditingTravel(tr);
          }}
          onDeleted={() => setDetailTravelId(null)}
          onToast={onToast}
        />
      )}

      {editingTravel !== null && (
        <TravelFormModal
          travelToEdit={editingTravel === 'NEW' ? null : editingTravel}
          store={store}
          onClose={() => setEditingTravel(null)}
          onSaved={() => onToast('Viaje guardado y sincronizado.')}
          onToast={onToast}
        />
      )}

      <ConfirmDialog
        open={deleteTarget !== null}
        title="Eliminar viaje"
        message={
          deleteTarget
            ? `¿Eliminar el viaje "${getTravelDisplayTitle(deleteTarget)}"?`
            : ''
        }
        confirmLabel="Eliminar"
        destructive
        onCancel={() => setDeleteTarget(null)}
        onConfirm={async () => {
          if (!deleteTarget) return;
          try {
            await persistence.deleteTravel(deleteTarget.id);
            onToast('Viaje eliminado.');
          } catch (err) {
            onToast(err instanceof Error ? err.message : 'Error al eliminar viaje.');
          }
          setDeleteTarget(null);
        }}
      />
    </div>
  );
};
