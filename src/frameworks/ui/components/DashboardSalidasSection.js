// src/frameworks/ui/components/DashboardSalidasSection.js

import { el } from '../../utils/dom.js';

const CHART_PALETTE = [
  '#10b981',
  '#3b82f6',
  '#f59e0b',
  '#8b5cf6',
  '#ec4899',
  '#06b6d4',
  '#ef4444',
  '#84cc16'
];

/**
 * Escapa texto dinámico antes de interpolarlo en plantillas HTML.
 * @param {*} value
 * @returns {string}
 */
export function escapeHtml(value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function fmtNum(val, maxFractionDigits = 0) {
  return (Number(val) || 0).toLocaleString('es-AR', { maximumFractionDigits: maxFractionDigits });
}

function fmtMoney(val) {
  return `$${(Number(val) || 0).toLocaleString('es-AR', { maximumFractionDigits: 0 })}`;
}

function fmtDateShort(isoDate) {
  if (!isoDate || !/^\d{4}-\d{2}-\d{2}$/.test(isoDate)) return '-';
  const [y, m, d] = isoDate.split('-');
  return `${d}/${m}/${y.slice(-2)}`;
}

/**
 * Crea un control multi-selección de Titulares basado en `popover="auto"` nativo
 * con posicionamiento por CSS Anchor Positioning (con fallback seguro si el navegador no soporta popover).
 *
 * @param {Object} params
 * @param {string} params.idPrefix - Prefijo único para los IDs del botón y popover.
 * @param {'stock'|'board'} params.variant - Variante de anclaje CSS.
 * @param {Array<{name: string, stockCount: number, dispatchedCount: number, totalCount: number}>} params.titularOptions
 * @param {Array<string>} params.selectedTitulares
 * @param {(titular: string) => void} [params.onTitularToggle]
 * @param {(titulares: Array<string>) => void} [params.onTitularesChange]
 * @param {AbortSignal} [params.abortSignal]
 * @returns {HTMLElement}
 */
export function createTitularPopoverControl({
  idPrefix = 'dash-titular',
  variant = 'stock',
  titularOptions = [],
  selectedTitulares = [],
  onTitularToggle,
  onTitularesChange,
  abortSignal
}) {
  const container = el('div', { classes: ['titular-popover-wrap'], style: 'position: relative;' });
  const popoverId = `${idPrefix}-popover`;
  const triggerId = `${idPrefix}-trigger`;
  const hasSelection = selectedTitulares.length > 0;
  const selectedSet = new Set(selectedTitulares);

  const labelText = !hasSelection
    ? 'Todos los Titulares'
    : selectedTitulares.length === 1
      ? selectedTitulares[0]
      : `${selectedTitulares.length} titulares`;

  const triggerBtn = el('button', {
    classes: [
      'titular-popover-trigger',
      variant === 'board' ? 'titular-popover-trigger--board' : 'titular-popover-trigger--stock',
      hasSelection ? 'is-active' : ''
    ].filter(Boolean),
    attrs: {
      id: triggerId,
      type: 'button',
      popovertarget: popoverId,
      'aria-label': `Filtrar por titular: ${labelText}`
    }
  });

  const labelSpan = el('span', {
    style: 'overflow: hidden; text-overflow: ellipsis; white-space: nowrap;',
    text: `🏷️ ${labelText}`
  });
  const caretSpan = el('span', {
    style: 'font-size: 0.72rem; opacity: 0.75; flex-shrink: 0;',
    text: '▼'
  });
  triggerBtn.append(labelSpan, caretSpan);

  const panel = el('div', {
    classes: [
      'titular-popover-panel',
      variant === 'board' ? 'titular-popover-panel--board' : 'titular-popover-panel--stock'
    ],
    attrs: {
      id: popoverId,
      popover: 'auto'
    }
  });

  const panelHeader = el('div', { classes: ['titular-popover-header'] });
  const titleSpan = el('span', {
    classes: ['titular-popover-title'],
    text: `Filtrar por Titular (${titularOptions.length})`
  });
  const toggleAllBtn = el('button', {
    classes: ['titular-popover-action'],
    attrs: { type: 'button' },
    text: hasSelection ? 'Limpiar' : 'Seleccionar todos'
  });
  toggleAllBtn.onclick = () => {
    if (onTitularesChange) {
      onTitularesChange(hasSelection ? [] : titularOptions.map(t => t.name));
    }
  };
  panelHeader.append(titleSpan, toggleAllBtn);

  const listEl = el('div', { classes: ['titular-popover-list', 'custom-scrollbar'] });

  if (titularOptions.length === 0) {
    listEl.appendChild(
      el('div', {
        style: 'padding: 0.75rem 0.5rem; font-size: 0.8rem; color: var(--text-muted); text-align: center;',
        text: 'No hay titulares registrados en faena.'
      })
    );
  } else {
    titularOptions.forEach(opt => {
      const rowLabel = el('label', { classes: ['titular-popover-option'] });
      const cb = el('input', {
        attrs: {
          type: 'checkbox',
          value: opt.name
        }
      });
      cb.checked = selectedSet.has(opt.name);
      cb.onchange = () => {
        if (onTitularToggle) onTitularToggle(opt.name);
      };

      const nameSpan = el('span', {
        classes: ['titular-popover-option-name'],
        text: opt.name,
        attrs: { title: opt.name }
      });

      const countsSpan = el('span', {
        classes: ['titular-popover-option-counts'],
        text: `${opt.stockCount} stk · ${opt.dispatchedCount} sal`,
        attrs: { title: `${opt.stockCount} en stock disponible, ${opt.dispatchedCount} despachadas` }
      });

      rowLabel.append(cb, nameSpan, countsSpan);
      listEl.appendChild(rowLabel);
    });
  }

  panel.append(panelHeader, listEl);

  // Feature-detect native popover API; fall back gracefully on older runtimes
  const supportsPopover = typeof HTMLElement !== 'undefined' && 'popover' in HTMLElement.prototype;
  if (!supportsPopover) {
    panel.style.display = 'none';
    triggerBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      const open = panel.classList.toggle('is-fallback-open');
      panel.style.display = open ? 'block' : 'none';
    });
    document.addEventListener(
      'click',
      (e) => {
        if (!container.contains(e.target)) {
          panel.classList.remove('is-fallback-open');
          panel.style.display = 'none';
        }
      },
      abortSignal ? { signal: abortSignal } : undefined
    );
  }

  container.append(triggerBtn, panel);
  return container;
}

/**
 * Construye la barra de chips activos de Titulares seleccionados.
 * @param {Array<string>} selectedTitulares
 * @param {(titular: string) => void} [onTitularToggle]
 * @param {(titulares: Array<string>) => void} [onTitularesChange]
 * @returns {HTMLElement|null}
 */
export function createActiveTitularesBar(selectedTitulares = [], onTitularToggle, onTitularesChange) {
  if (!selectedTitulares || selectedTitulares.length === 0) return null;

  const bar = el('div', { classes: ['titular-chips-bar'] });
  bar.appendChild(
    el('span', {
      style: 'font-size: 0.72rem; font-weight: 750; color: var(--text-muted); text-transform: uppercase; letter-spacing: 0.04em;',
      text: 'Titular activo:'
    })
  );

  selectedTitulares.forEach(tit => {
    const chip = el('button', {
      classes: ['titular-active-chip'],
      attrs: { type: 'button', title: `Quitar filtro ${tit}` }
    });
    chip.append(
      el('span', { text: `🏷️ ${tit}` }),
      el('span', { style: 'opacity: 0.75; font-weight: 800;', text: '✕' })
    );
    chip.onclick = () => onTitularToggle && onTitularToggle(tit);
    bar.appendChild(chip);
  });

  if (selectedTitulares.length > 1 && onTitularesChange) {
    const clearBtn = el('button', {
      classes: ['titular-popover-action'],
      attrs: { type: 'button' },
      text: 'Limpiar titulares'
    });
    clearBtn.onclick = () => onTitularesChange([]);
    bar.appendChild(clearBtn);
  }

  return bar;
}

/**
 * Crea la sección completa de "Estadísticas de Salidas de Medias Reses":
 * - Filtros de período (7D, 30D, 90D, Todo, Personalizado), destino/cliente y métrica (kg / piezas)
 * - KPIs ejecutivos de salidas
 * - Gráficos Chart.js: por día de la semana (Lun–Dom) y Top Destinos/Clientes
 * - Desgloses visuales por categoría y por titular (clickeable para filtrar)
 * - Tablas responsivas (Container Query + header sticky) por Día de la Semana, Destino y Tropa
 *
 * @param {Object} options
 * @returns {{ sectionEl: HTMLElement, renderCharts: (initChart: Function, textColor: string, borderColor: string) => void }}
 */
export function createSalidasAnalyticsSection({
  dispatchAnalytics,
  dashAnalyticsFilters = {},
  selectedTitulares = [],
  onDashAnalyticsFilter,
  onTitularToggle
}) {
  const analytics = dispatchAnalytics || {
    summary: {
      totalPieces: 0,
      totalKg: 0,
      avgKgPerPiece: 0,
      totalAmount: 0,
      pricedKg: 0,
      pricedPieces: 0,
      avgPricePerKg: 0,
      uniqueDestinations: 0,
      uniqueTropas: 0,
      activeDays: 0,
      avgPiecesPerActiveDay: 0,
      avgKgPerActiveDay: 0,
      peakWeekday: null,
      topDestination: null
    },
    byWeekday: [],
    byDestination: [],
    byCategory: [],
    byTitular: [],
    byTropa: [],
    availableDestinations: [],
    totalInTitularScope: 0
  };

  const {
    period = '30d',
    startDate = '',
    endDate = '',
    destination = '',
    metric = 'kg',
    activeTab = 'weekday'
  } = dashAnalyticsFilters;

  const { summary, byWeekday, byDestination, byCategory, byTitular, byTropa, availableDestinations } = analytics;
  const isPiecesMetric = metric === 'pieces';

  const sectionEl = el('section', {
    classes: ['glass-card', 'salidas-analytics-card'],
    attrs: { 'aria-label': 'Estadísticas de Salidas de Medias Reses' }
  });

  // 1. Header
  const headerEl = el('div', { classes: ['salidas-analytics-header'] });
  const titleWrap = el('div');
  const headingRow = el('div', { style: 'display: flex; align-items: center; gap: 0.65rem; flex-wrap: wrap;' });
  headingRow.append(
    el('span', { style: 'font-size: 1.45rem;', text: '📦' }),
    el('h3', {
      style: 'margin: 0; font-size: 1.22rem; font-weight: 800; color: var(--text-main); letter-spacing: -0.01em;',
      text: 'Estadísticas de Salidas de Medias Reses'
    })
  );

  if (selectedTitulares.length > 0) {
    headingRow.appendChild(
      el('span', {
        style: 'background: rgba(245, 158, 11, 0.14); color: #f59e0b; border: 1px solid rgba(245, 158, 11, 0.35); padding: 0.2rem 0.6rem; border-radius: 999px; font-size: 0.74rem; font-weight: 750;',
        text: `🏷️ ${selectedTitulares.length === 1 ? selectedTitulares[0] : `${selectedTitulares.length} titulares`}`
      })
    );
  }

  titleWrap.append(
    headingRow,
    el('p', {
      style: 'margin: 0.35rem 0 0 0; color: var(--text-muted); font-size: 0.84rem;',
      text: 'Despachos reales por día de la semana, destino/cliente, categoría y titular (excluye bajas de consumo histórico).'
    })
  );

  const summaryBadge = el('span', {
    style: 'background: rgba(16, 185, 129, 0.12); color: #10b981; border: 1px solid rgba(16, 185, 129, 0.28); padding: 0.4rem 0.85rem; border-radius: 10px; font-weight: 800; font-size: 0.82rem; font-family: "JetBrains Mono", monospace;',
    text: `${fmtNum(summary.totalPieces)} medias · ${fmtNum(summary.totalKg, 0)} kg`
  });

  headerEl.append(titleWrap, summaryBadge);
  sectionEl.appendChild(headerEl);

  // 2. Controls Bar (Period + Custom Dates + Destination + Metric Toggle)
  const controlsBar = el('div', { classes: ['salidas-controls-bar'] });

  // Period presets
  const periodGroup = el('div', { classes: ['salidas-segmented'], attrs: { role: 'group', 'aria-label': 'Período de salidas' } });
  const periods = [
    { key: '7d', label: '7D' },
    { key: '30d', label: '30D' },
    { key: '90d', label: '90D' },
    { key: 'all', label: 'Todo' },
    { key: 'custom', label: 'Rango' }
  ];
  periods.forEach(p => {
    const btn = el('button', {
      classes: ['salidas-seg-btn', period === p.key ? 'is-active' : ''].filter(Boolean),
      attrs: { type: 'button', 'aria-pressed': String(period === p.key) },
      text: p.label
    });
    btn.onclick = () => onDashAnalyticsFilter && onDashAnalyticsFilter({ period: p.key });
    periodGroup.appendChild(btn);
  });
  controlsBar.appendChild(periodGroup);

  // Custom date range inputs
  if (period === 'custom') {
    const rangeWrap = el('div', { style: 'display: inline-flex; align-items: center; gap: 0.45rem; flex-wrap: wrap;' });
    const startInput = el('input', {
      attrs: { type: 'date', value: startDate || '', 'aria-label': 'Fecha inicio salidas' },
      style: 'padding: 0.42rem 0.65rem; border-radius: 9px; border: 1px solid var(--border); background: var(--bg-main); color: var(--text-main); font-size: 0.8rem; font-weight: 600;'
    });
    const sep = el('span', { style: 'color: var(--text-muted); font-size: 0.78rem; font-weight: 700;', text: 'a' });
    const endInput = el('input', {
      attrs: { type: 'date', value: endDate || '', 'aria-label': 'Fecha fin salidas' },
      style: 'padding: 0.42rem 0.65rem; border-radius: 9px; border: 1px solid var(--border); background: var(--bg-main); color: var(--text-main); font-size: 0.8rem; font-weight: 600;'
    });
    const applyBtn = el('button', {
      classes: ['salidas-seg-btn', 'is-active'],
      attrs: { type: 'button' },
      text: 'Aplicar'
    });
    applyBtn.onclick = () => {
      if (onDashAnalyticsFilter) {
        onDashAnalyticsFilter({ period: 'custom', startDate: startInput.value, endDate: endInput.value });
      }
    };
    rangeWrap.append(startInput, sep, endInput, applyBtn);
    controlsBar.appendChild(rangeWrap);
  }

  // Destination filter
  const destSelect = el('select', {
    classes: ['salidas-dest-select'],
    attrs: { 'aria-label': 'Filtrar salidas por cliente o destino' },
    style: 'min-width: min(200px, 100%); flex: 1; max-width: 280px; padding: 0.46rem 0.75rem; border-radius: 10px; border: 1px solid var(--border); background: var(--bg-main); color: var(--text-main); font-size: 0.82rem; font-weight: 600; cursor: pointer;'
  });
  destSelect.appendChild(el('option', { attrs: { value: '' }, text: '🏢 Todos los destinos / clientes' }));
  availableDestinations.forEach(destName => {
    const opt = el('option', { attrs: { value: destName }, text: destName });
    if (destination && destination.toLowerCase() === destName.toLowerCase()) {
      opt.selected = true;
    }
    destSelect.appendChild(opt);
  });
  destSelect.onchange = (e) => onDashAnalyticsFilter && onDashAnalyticsFilter({ destination: e.target.value });
  controlsBar.appendChild(destSelect);

  // Metric switcher (Kg vs Piezas)
  const metricGroup = el('div', {
    classes: ['salidas-segmented', 'salidas-metric-group'],
    attrs: { role: 'group', 'aria-label': 'Métrica de gráficos de salidas' }
  });
  [
    { key: 'kg', label: '⚖️ Kilos' },
    { key: 'pieces', label: '🥩 Piezas' }
  ].forEach(m => {
    const btn = el('button', {
      classes: ['salidas-seg-btn', metric === m.key ? 'is-active--blue' : ''].filter(Boolean),
      attrs: { type: 'button', 'aria-pressed': String(metric === m.key) },
      text: m.label
    });
    btn.onclick = () => onDashAnalyticsFilter && onDashAnalyticsFilter({ metric: m.key });
    metricGroup.appendChild(btn);
  });
  controlsBar.appendChild(metricGroup);

  sectionEl.appendChild(controlsBar);

  // Empty state when there are no dispatches in the active filter window
  if (summary.totalPieces === 0) {
    const emptyBox = el('div', {
      style: 'padding: 2.25rem 1.5rem; text-align: center; color: var(--text-muted); background: var(--surface-subtle); border-radius: 14px; border: 1px dashed var(--border); font-size: 0.88rem; font-weight: 600;'
    });
    emptyBox.textContent = analytics.totalInTitularScope > 0
      ? 'No hay salidas de medias reses en el período o destino seleccionado. Probá ampliando a "90D" o "Todo".'
      : 'No se registran salidas despachadas para los titulares seleccionados.';
    sectionEl.appendChild(emptyBox);

    return {
      sectionEl,
      renderCharts: () => {}
    };
  }

  // 3. Executive KPIs Grid (5 cards)
  const kpiGrid = el('div', { classes: ['salidas-kpi-grid'] });
  const kpiItems = [
    {
      label: 'Medias Despachadas',
      value: `${fmtNum(summary.totalPieces)} u.`,
      sub: `${summary.avgPiecesPerActiveDay.toFixed(1)} medias / día activo (${summary.activeDays} d.)`,
      accent: '#10b981'
    },
    {
      label: 'Kilos Despachados',
      value: `${fmtNum(summary.totalKg, 0)} kg`,
      sub: `Prom: ${summary.avgKgPerPiece.toFixed(1)} kg/media · ${fmtNum(summary.avgKgPerActiveDay, 0)} kg/día`,
      accent: '#3b82f6'
    },
    summary.pricedKg > 0
      ? {
          label: 'Importe Salidas',
          value: fmtMoney(summary.totalAmount),
          sub: `Prom: ${fmtMoney(summary.avgPricePerKg)}/kg (${summary.pricedPieces}/${summary.totalPieces} valuadas)`,
          accent: '#f59e0b'
        }
      : {
          label: 'Cobertura Operativa',
          value: `${summary.uniqueTropas} ${summary.uniqueTropas === 1 ? 'tropa' : 'tropas'}`,
          sub: `${summary.uniqueDestinations} ${summary.uniqueDestinations === 1 ? 'cliente' : 'clientes'} con despachos`,
          accent: '#f59e0b'
        },
    {
      label: 'Día Pico de Salida',
      value: summary.peakWeekday ? summary.peakWeekday.fullName : '-',
      sub: summary.peakWeekday
        ? `${fmtNum(summary.peakWeekday.kg, 0)} kg · ${summary.peakWeekday.pieces} u. (${summary.peakWeekday.shareKgPct.toFixed(1)}%)`
        : 'Sin datos',
      accent: '#8b5cf6'
    },
    {
      label: 'Destino Principal',
      value: summary.topDestination ? summary.topDestination.name : '-',
      sub: summary.topDestination
        ? `${fmtNum(summary.topDestination.kg, 0)} kg (${summary.topDestination.shareKgPct.toFixed(1)}%) · ${summary.uniqueDestinations} destinos`
        : 'Sin destinos',
      accent: '#ec4899',
      compactValue: true
    }
  ];

  kpiItems.forEach(item => {
    const card = el('div', {
      classes: ['salidas-kpi-card'],
      style: `border-left: 4px solid ${item.accent};`
    });
    card.append(
      el('div', { classes: ['salidas-kpi-label'], text: item.label }),
      el('div', {
        classes: ['salidas-kpi-value'],
        style: item.compactValue ? 'font-size: 1.05rem; font-family: inherit; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;' : `color: ${item.accent};`,
        attrs: item.compactValue ? { title: item.value } : {},
        text: item.value
      }),
      el('div', { classes: ['salidas-kpi-sub'], text: item.sub })
    );
    kpiGrid.appendChild(card);
  });
  sectionEl.appendChild(kpiGrid);

  // 4. Primary Charts Grid (Weekday + Top Destinations)
  const chartsGrid = el('div', { classes: ['salidas-charts-grid'] });

  const weekdayChartCard = el('div', { classes: ['salidas-panel'] });
  const weekdayTitle = el('h4', { classes: ['salidas-panel-title'] });
  weekdayTitle.append(
    el('span', { text: '📅 Salidas por Día de la Semana' }),
    el('span', {
      style: 'font-size: 0.72rem; font-weight: 700; color: var(--text-muted);',
      text: isPiecesMetric ? 'Medias reses (Lun–Dom)' : 'Kilogramos (Lun–Dom)'
    })
  );
  const weekdayCanvasWrap = el('div', { classes: ['salidas-chart-canvas'] });
  weekdayCanvasWrap.appendChild(el('canvas', { attrs: { id: 'salidasWeekdayChart', 'aria-label': 'Gráfico de salidas por día de la semana' } }));
  weekdayChartCard.append(weekdayTitle, weekdayCanvasWrap);

  const destChartCard = el('div', { classes: ['salidas-panel'] });
  const destTitle = el('h4', { classes: ['salidas-panel-title'] });
  destTitle.append(
    el('span', { text: '🏢 Top Destinos / Clientes' }),
    el('span', {
      style: 'font-size: 0.72rem; font-weight: 700; color: var(--text-muted);',
      text: `Top ${Math.min(8, byDestination.length)} de ${byDestination.length}`
    })
  );
  const destCanvasWrap = el('div', { classes: ['salidas-chart-canvas'] });
  destCanvasWrap.appendChild(el('canvas', { attrs: { id: 'salidasDestinationChart', 'aria-label': 'Gráfico de salidas por destino o cliente' } }));
  destChartCard.append(destTitle, destCanvasWrap);

  chartsGrid.append(weekdayChartCard, destChartCard);
  sectionEl.appendChild(chartsGrid);

  // 5. Secondary Breakdown Grid (Category & Titular)
  const breakdownGrid = el('div', { classes: ['salidas-breakdown-grid'] });

  // 5a. By Category
  const catPanel = el('div', { classes: ['salidas-panel'] });
  catPanel.appendChild(
    el('h4', {
      classes: ['salidas-panel-title'],
      html: `<span>🥩 Salidas por Categoría</span><span style="font-size: 0.72rem; color: var(--text-muted);">${byCategory.length} categorías</span>`
    })
  );
  const catList = el('div', { classes: ['salidas-bar-list'] });
  byCategory.slice(0, 7).forEach((cat, idx) => {
    const pct = isPiecesMetric ? cat.sharePiecesPct : cat.shareKgPct;
    const color = CHART_PALETTE[idx % CHART_PALETTE.length];
    const row = el('div', { classes: ['salidas-bar-row'] });
    const meta = el('div', { classes: ['salidas-bar-meta'] });
    meta.append(
      el('span', { classes: ['salidas-bar-name'], text: cat.name }),
      el('span', {
        classes: ['salidas-bar-nums'],
        text: `${fmtNum(cat.kg, 0)} kg · ${cat.pieces} u. (${pct.toFixed(1)}%)`
      })
    );
    const track = el('div', { classes: ['salidas-bar-track'] });
    track.appendChild(el('div', { classes: ['salidas-bar-fill'], style: `width: ${Math.max(2, Math.min(100, pct))}%; background: ${color};` }));
    row.append(meta, track);
    catList.appendChild(row);
  });
  catPanel.appendChild(catList);

  // 5b. By Titular (interactive click toggles titular filter!)
  const titPanel = el('div', { classes: ['salidas-panel'] });
  titPanel.appendChild(
    el('h4', {
      classes: ['salidas-panel-title'],
      html: `<span>🏷️ Salidas por Titular</span><span style="font-size: 0.72rem; color: var(--text-muted);">Click para filtrar</span>`
    })
  );
  const titList = el('div', { classes: ['salidas-bar-list'] });
  const selectedTitSet = new Set(selectedTitulares);
  byTitular.slice(0, 7).forEach((tit, idx) => {
    const pct = isPiecesMetric ? tit.sharePiecesPct : tit.shareKgPct;
    const isSel = selectedTitSet.has(tit.name);
    const color = isSel ? '#f59e0b' : CHART_PALETTE[(idx + 2) % CHART_PALETTE.length];
    const rowBtn = el('button', {
      classes: ['salidas-bar-row', 'salidas-bar-row--interactive', isSel ? 'is-selected' : ''].filter(Boolean),
      attrs: {
        type: 'button',
        title: isSel ? `Quitar filtro de ${tit.name}` : `Filtrar dashboard por ${tit.name}`
      }
    });
    const meta = el('div', { classes: ['salidas-bar-meta'] });
    meta.append(
      el('span', { classes: ['salidas-bar-name'], text: `${isSel ? '✓ ' : ''}${tit.name}` }),
      el('span', {
        classes: ['salidas-bar-nums'],
        text: `${fmtNum(tit.kg, 0)} kg · ${tit.pieces} u. (${pct.toFixed(1)}%)`
      })
    );
    const track = el('div', { classes: ['salidas-bar-track'] });
    track.appendChild(el('div', { classes: ['salidas-bar-fill'], style: `width: ${Math.max(2, Math.min(100, pct))}%; background: ${color};` }));
    rowBtn.append(meta, track);
    rowBtn.onclick = () => onTitularToggle && onTitularToggle(tit.name);
    titList.appendChild(rowBtn);
  });
  titPanel.appendChild(titList);

  breakdownGrid.append(catPanel, titPanel);
  sectionEl.appendChild(breakdownGrid);

  // 6. Tabbed Responsive Data Tables (Weekday | Destination | Tropa)
  const tablesHeader = el('div', {
    style: 'display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 0.75rem; margin-bottom: 0.85rem;'
  });
  const tableHeading = el('h4', {
    attrs: { id: 'salidas-detail-table-heading' },
    style: 'margin: 0; font-size: 0.96rem; font-weight: 750; color: var(--text-main);',
    text: 'Detalle Tabular de Salidas'
  });

  const tabGroup = el('div', { classes: ['salidas-segmented'], attrs: { role: 'tablist', 'aria-label': 'Vistas de detalle de salidas' } });
  const tabs = [
    { key: 'weekday', label: '📅 Día de la Semana' },
    { key: 'destination', label: `🏢 Destino / Cliente (${byDestination.length})` },
    { key: 'tropa', label: `📋 Por Tropa (${byTropa.length})` }
  ];

  const tableHost = el('div');

  const renderTableView = (tabKey) => {
    const region = el('div', {
      classes: ['salidas-table-wrapper'],
      attrs: {
        tabindex: '0',
        role: 'region',
        'aria-labelledby': 'salidas-detail-table-heading'
      }
    });

    const table = el('table', { classes: ['salidas-responsive-table'] });

    if (tabKey === 'weekday') {
      tableHeading.textContent = 'Detalle de Salidas por Día de la Semana (Lun–Dom)';
      const peakIdx = summary.peakWeekday ? summary.peakWeekday.dayIndex : -1;
      table.innerHTML = `
        <thead>
          <tr>
            <th>Día</th>
            <th class="col-num">Piezas</th>
            <th class="col-num">Kilos</th>
            <th class="col-num">% Volumen</th>
            <th class="col-num">Kg / Media</th>
            <th class="col-center">Días con Salida</th>
            <th class="col-num">Prom. / Día</th>
            <th class="col-num">Importe</th>
          </tr>
        </thead>
        <tbody>
          ${byWeekday.map(d => {
            const isPeak = d.dayIndex === peakIdx && d.pieces > 0;
            return `
              <tr style="${isPeak ? 'background: rgba(16, 185, 129, 0.08);' : ''}">
                <td data-label="Día">
                  <strong>${escapeHtml(d.fullName)}</strong>
                  ${isPeak ? '<span style="margin-left: 0.45rem; font-size: 0.68rem; background: rgba(16,185,129,0.18); color: #10b981; padding: 0.12rem 0.42rem; border-radius: 999px; font-weight: 800;">PICO</span>' : ''}
                </td>
                <td data-label="Piezas" class="col-num">${fmtNum(d.pieces)}</td>
                <td data-label="Kilos" class="col-num" style="color: #10b981; font-weight: 750;">${fmtNum(d.kg, 1)} kg</td>
                <td data-label="% Volumen" class="col-num">${d.shareKgPct.toFixed(1)}%</td>
                <td data-label="Kg / Media" class="col-num">${d.pieces > 0 ? `${d.avgKgPerPiece.toFixed(1)} kg` : '-'}</td>
                <td data-label="Días con Salida" class="col-center">${d.activeDatesCount}</td>
                <td data-label="Prom. / Día" class="col-num">${d.activeDatesCount > 0 ? `${d.avgPiecesPerDay.toFixed(1)} u. · ${fmtNum(d.avgKgPerDay, 0)} kg` : '-'}</td>
                <td data-label="Importe" class="col-num">${d.amount > 0 ? fmtMoney(d.amount) : '-'}</td>
              </tr>
            `;
          }).join('')}
        </tbody>
        <tfoot>
          <tr>
            <td data-label="Total">TOTAL PERÍODO</td>
            <td data-label="Piezas" class="col-num">${fmtNum(summary.totalPieces)}</td>
            <td data-label="Kilos" class="col-num" style="color: #10b981;">${fmtNum(summary.totalKg, 1)} kg</td>
            <td data-label="% Volumen" class="col-num">100.0%</td>
            <td data-label="Kg / Media" class="col-num">${summary.avgKgPerPiece.toFixed(1)} kg</td>
            <td data-label="Días con Salida" class="col-center">${summary.activeDays}</td>
            <td data-label="Prom. / Día" class="col-num">${summary.avgPiecesPerActiveDay.toFixed(1)} u. · ${fmtNum(summary.avgKgPerActiveDay, 0)} kg</td>
            <td data-label="Importe" class="col-num">${summary.totalAmount > 0 ? fmtMoney(summary.totalAmount) : '-'}</td>
          </tr>
        </tfoot>
      `;
    } else if (tabKey === 'destination') {
      tableHeading.textContent = 'Ranking de Salidas por Destino / Cliente';
      table.innerHTML = `
        <thead>
          <tr>
            <th>Cliente / Destino</th>
            <th class="col-num">Piezas</th>
            <th class="col-num">Kilos</th>
            <th class="col-num">% Total</th>
            <th class="col-num">Kg / Media</th>
            <th class="col-center">Categoría Top</th>
            <th class="col-num">Importe / $/Kg</th>
            <th class="col-center">Últ. Salida</th>
          </tr>
        </thead>
        <tbody>
          ${byDestination.map((dest, idx) => `
            <tr>
              <td data-label="Cliente / Destino">
                <span style="color: var(--text-muted); font-size: 0.74rem; margin-right: 0.35rem;">#${idx + 1}</span>
                <strong>${escapeHtml(dest.name)}</strong>
              </td>
              <td data-label="Piezas" class="col-num">${fmtNum(dest.pieces)}</td>
              <td data-label="Kilos" class="col-num" style="color: #10b981; font-weight: 750;">${fmtNum(dest.kg, 1)} kg</td>
              <td data-label="% Total" class="col-num">${dest.shareKgPct.toFixed(1)}%</td>
              <td data-label="Kg / Media" class="col-num">${dest.avgKgPerPiece.toFixed(1)} kg</td>
              <td data-label="Categoría Top" class="col-center">${escapeHtml(dest.topCategory)}</td>
              <td data-label="Importe / $/Kg" class="col-num">${dest.amount > 0 ? `${fmtMoney(dest.amount)} <span style="color: var(--text-muted); font-size: 0.72rem;">(${fmtMoney(dest.avgPricePerKg)}/kg)</span>` : '-'}</td>
              <td data-label="Últ. Salida" class="col-center">${fmtDateShort(dest.lastDispatchDate)}</td>
            </tr>
          `).join('')}
        </tbody>
        <tfoot>
          <tr>
            <td data-label="Total">TOTAL (${byDestination.length} destinos)</td>
            <td data-label="Piezas" class="col-num">${fmtNum(summary.totalPieces)}</td>
            <td data-label="Kilos" class="col-num" style="color: #10b981;">${fmtNum(summary.totalKg, 1)} kg</td>
            <td data-label="% Total" class="col-num">100.0%</td>
            <td data-label="Kg / Media" class="col-num">${summary.avgKgPerPiece.toFixed(1)} kg</td>
            <td data-label="Categoría Top" class="col-center">-</td>
            <td data-label="Importe / $/Kg" class="col-num">${summary.totalAmount > 0 ? fmtMoney(summary.totalAmount) : '-'}</td>
            <td data-label="Últ. Salida" class="col-center">-</td>
          </tr>
        </tfoot>
      `;
    } else {
      tableHeading.textContent = 'Resumen de Salidas por Tropa';
      table.innerHTML = `
        <thead>
          <tr>
            <th>Tropa</th>
            <th>Titular</th>
            <th class="col-num">Piezas</th>
            <th class="col-num">Kilos</th>
            <th class="col-num">% Total</th>
            <th class="col-num">Kg / Media</th>
            <th class="col-center">Destinos</th>
            <th class="col-center">Últ. Salida</th>
          </tr>
        </thead>
        <tbody>
          ${byTropa.slice(0, 50).map(tr => `
            <tr>
              <td data-label="Tropa"><strong>#${escapeHtml(tr.tropa)}</strong></td>
              <td data-label="Titular">${escapeHtml(tr.titular)}</td>
              <td data-label="Piezas" class="col-num">${fmtNum(tr.pieces)}</td>
              <td data-label="Kilos" class="col-num" style="color: #10b981; font-weight: 750;">${fmtNum(tr.kg, 1)} kg</td>
              <td data-label="% Total" class="col-num">${tr.shareKgPct.toFixed(1)}%</td>
              <td data-label="Kg / Media" class="col-num">${tr.avgKgPerPiece.toFixed(1)} kg</td>
              <td data-label="Destinos" class="col-center">${tr.destinationsCount}</td>
              <td data-label="Últ. Salida" class="col-center">${fmtDateShort(tr.lastDispatchDate)}</td>
            </tr>
          `).join('')}
        </tbody>
      `;
    }

    region.appendChild(table);
    tableHost.replaceChildren(region);
  };

  let currentTab = activeTab;
  const tabButtons = tabs.map(t => {
    const btn = el('button', {
      classes: ['salidas-seg-btn', currentTab === t.key ? 'is-active' : ''].filter(Boolean),
      attrs: { type: 'button', role: 'tab', 'aria-selected': String(currentTab === t.key) },
      text: t.label
    });
    btn.onclick = () => {
      currentTab = t.key;
      tabButtons.forEach((b, idx) => {
        const active = tabs[idx].key === currentTab;
        b.classList.toggle('is-active', active);
        b.setAttribute('aria-selected', String(active));
      });
      renderTableView(currentTab);
      if (onDashAnalyticsFilter) {
        onDashAnalyticsFilter({ activeTab: currentTab }, true);
      }
    };
    tabGroup.appendChild(btn);
    return btn;
  });

  tablesHeader.append(tableHeading, tabGroup);
  sectionEl.append(tablesHeader, tableHost);
  renderTableView(currentTab);

  // 7. Chart.js deferred initializer
  const renderCharts = (initChart, textColor, borderColor) => {
    const peakIdx = summary.peakWeekday ? summary.peakWeekday.dayIndex : -1;

    // Chart A: Salidas por Día de la Semana
    initChart('salidasWeekdayChart', {
      type: 'bar',
      data: {
        labels: byWeekday.map(d => d.shortName),
        datasets: [
          {
            label: isPiecesMetric ? 'Medias despachadas' : 'Kilos despachados (kg)',
            data: byWeekday.map(d => (isPiecesMetric ? d.pieces : Number(d.kg.toFixed(1)))),
            backgroundColor: byWeekday.map(d =>
              d.dayIndex === peakIdx && d.pieces > 0 ? '#10b981' : 'rgba(59, 130, 246, 0.78)'
            ),
            borderColor: byWeekday.map(d =>
              d.dayIndex === peakIdx && d.pieces > 0 ? '#059669' : '#2563eb'
            ),
            borderWidth: 1,
            borderRadius: 8
          }
        ]
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        plugins: {
          legend: { display: false },
          tooltip: {
            callbacks: {
              title: (items) => {
                const idx = items[0]?.dataIndex ?? 0;
                return byWeekday[idx]?.fullName || '';
              },
              label: (context) => {
                const d = byWeekday[context.dataIndex];
                if (!d) return '';
                const lines = [
                  `Kilos: ${fmtNum(d.kg, 1)} kg (${d.shareKgPct.toFixed(1)}%)`,
                  `Piezas: ${fmtNum(d.pieces)} medias (${d.sharePiecesPct.toFixed(1)}%)`
                ];
                if (d.activeDatesCount > 0) {
                  lines.push(`Promedio/día activo: ${d.avgPiecesPerDay.toFixed(1)} u. · ${fmtNum(d.avgKgPerDay, 0)} kg`);
                }
                if (d.amount > 0) {
                  lines.push(`Importe: ${fmtMoney(d.amount)}`);
                }
                return lines;
              }
            }
          }
        },
        scales: {
          x: {
            ticks: { color: textColor, font: { weight: '600' } },
            grid: { display: false }
          },
          y: {
            beginAtZero: true,
            ticks: {
              color: textColor,
              callback: (v) => (isPiecesMetric ? `${v} u.` : `${Number(v).toLocaleString('es-AR')} kg`)
            },
            grid: { color: borderColor }
          }
        }
      }
    });

    // Chart B: Top Destinos / Clientes
    const topDests = byDestination.slice(0, 8);
    initChart('salidasDestinationChart', {
      type: 'bar',
      data: {
        labels: topDests.map(d => (d.name.length > 24 ? `${d.name.slice(0, 22)}…` : d.name)),
        datasets: [
          {
            label: isPiecesMetric ? 'Medias' : 'Kilos (kg)',
            data: topDests.map(d => (isPiecesMetric ? d.pieces : Number(d.kg.toFixed(1)))),
            backgroundColor: topDests.map((_, idx) => CHART_PALETTE[idx % CHART_PALETTE.length]),
            borderRadius: 6
          }
        ]
      },
      options: {
        indexAxis: 'y',
        responsive: true,
        maintainAspectRatio: false,
        plugins: {
          legend: { display: false },
          tooltip: {
            callbacks: {
              title: (items) => {
                const idx = items[0]?.dataIndex ?? 0;
                return topDests[idx]?.name || '';
              },
              label: (context) => {
                const d = topDests[context.dataIndex];
                if (!d) return '';
                const lines = [
                  `Kilos: ${fmtNum(d.kg, 1)} kg (${d.shareKgPct.toFixed(1)}%)`,
                  `Piezas: ${fmtNum(d.pieces)} medias · Prom: ${d.avgKgPerPiece.toFixed(1)} kg/u.`,
                  `Categoría principal: ${d.topCategory}`
                ];
                if (d.amount > 0) {
                  lines.push(`Importe: ${fmtMoney(d.amount)} (${fmtMoney(d.avgPricePerKg)}/kg)`);
                }
                return lines;
              }
            }
          }
        },
        scales: {
          x: {
            beginAtZero: true,
            ticks: {
              color: textColor,
              callback: (v) => (isPiecesMetric ? `${v}` : `${Number(v).toLocaleString('es-AR')} kg`)
            },
            grid: { color: borderColor }
          },
          y: {
            ticks: { color: textColor, font: { size: 11, weight: '600' } },
            grid: { display: false }
          }
        }
      }
    });
  };

  return { sectionEl, renderCharts };
}
