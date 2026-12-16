import React, { useMemo, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import {
  ResponsiveContainer,
  ComposedChart,
  BarChart,
  Bar,
  Line,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  PieChart,
  Pie,
  Cell,
  ReferenceLine,
} from 'recharts';

interface FinanzaMovimento {
  id: number;
  tipo: 'entrata' | 'uscita';
  titolo: string;
  importo: number;
  ambito?: string;
  metodo?: string;
  data?: string;
  note?: string;
}

interface FinanzaState {
  budgetMensile?: number;
  movimenti?: FinanzaMovimento[];
}

interface FinanzaChartOptions {
  selectedMonth?: string; // YYYY-MM
  onSelectCategory?: (category: string) => void;
}

const COLORS = {
  primary: '#B04A33', // Mattone (Uscite)
  secondary: '#1D5C6B', // Blu Petrolio (Entrate)
  ink: '#141414',
  muted: '#666662',
  border: '#E6E6E2',
  surface: '#FFFFFF',
  canvas: '#F9F9F8',
};

const CATEGORY_PALETTE = [
  '#B04A33',
  '#1D5C6B',
  '#C97B59',
  '#3E7B8A',
  '#7E6557',
  '#4F8A7B',
  '#B8924C',
  '#6B7280',
];

function formatEuro(val: number): string {
  const num = Number(val) || 0;
  return new Intl.NumberFormat('it-IT', {
    style: 'currency',
    currency: 'EUR',
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(num);
}

function formatAxisEuro(val: number): string {
  const abs = Math.abs(val);
  if (abs >= 1000) {
    return `€${(val / 1000).toFixed(abs % 1000 === 0 ? 0 : 1)}k`;
  }
  return `€${Math.round(val)}`;
}

function formatMonthLabel(ym: string, long = false): string {
  const [y, m] = ym.split('-').map(Number);
  if (!y || !m) return ym;
  const d = new Date(y, m - 1, 1);
  const label = d.toLocaleDateString('it-IT', long ? { month: 'long', year: 'numeric' } : { month: 'short' });
  return label.charAt(0).toUpperCase() + label.slice(1).replace('.', '');
}

function getLastNMonths(endYm: string, count: number): string[] {
  const [y, m] = endYm.split('-').map(Number);
  const baseYear = y || new Date().getFullYear();
  const baseMonth = m ? m - 1 : new Date().getMonth();
  const result: string[] = [];
  for (let i = count - 1; i >= 0; i--) {
    const d = new Date(baseYear, baseMonth - i, 1);
    const yy = d.getFullYear();
    const mm = String(d.getMonth() + 1).padStart(2, '0');
    result.push(`${yy}-${mm}`);
  }
  return result;
}

interface CustomTooltipProps {
  active?: boolean;
  payload?: Array<{
    name?: string;
    value?: number;
    color?: string;
    dataKey?: string;
    payload?: { fullLabel?: string; share?: number };
  }>;
  label?: string;
}

function CashFlowTooltip({ active, payload, label }: CustomTooltipProps) {
  if (!active || !payload || payload.length === 0) return null;
  const fullLabel = payload[0]?.payload?.fullLabel || label;
  return (
    <div className="rc-tooltip">
      <div className="rc-tooltip-title">{fullLabel}</div>
      {payload.map((entry, idx) => (
        <div key={idx} className="rc-tooltip-row">
          <span className="rc-tooltip-label">
            <span className="rc-swatch" style={{ backgroundColor: entry.color || COLORS.ink }} />
            {entry.name}
          </span>
          <span className="rc-tooltip-val">{formatEuro(Number(entry.value) || 0)}</span>
        </div>
      ))}
    </div>
  );
}

function CategoryTooltip({ active, payload }: CustomTooltipProps) {
  if (!active || !payload || payload.length === 0) return null;
  const item = payload[0];
  const share = item?.payload?.share;
  return (
    <div className="rc-tooltip">
      <div className="rc-tooltip-title">{item.name}</div>
      <div className="rc-tooltip-row">
        <span className="rc-tooltip-label">
          <span className="rc-swatch" style={{ backgroundColor: item.color || COLORS.primary }} />
          Totale uscite
        </span>
        <span className="rc-tooltip-val">
          {formatEuro(Number(item.value) || 0)}
          {typeof share === 'number' ? ` (${share}%)` : ''}
        </span>
      </div>
    </div>
  );
}

function FinanzaChartsDashboard({
  state,
  options,
}: {
  state: FinanzaState;
  options: FinanzaChartOptions;
}) {
  const defaultYm = useMemo(() => {
    if (options.selectedMonth && /^\d{4}-\d{2}$/.test(options.selectedMonth)) {
      return options.selectedMonth;
    }
    const now = new Date();
    return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
  }, [options.selectedMonth]);

  const [trendMode, setTrendMode] = useState<'6m' | 'daily'>('6m');
  const [catChartType, setCatChartType] = useState<'donut' | 'bar'>('donut');
  const [catScope, setCatScope] = useState<'month' | 'all'>('month');

  const movimenti = useMemo(() => (Array.isArray(state.movimenti) ? state.movimenti : []), [state.movimenti]);

  // 1. Dati Flusso di Cassa (ultimi 6 mesi oppure giorni del mese selezionato)
  const cashFlowData = useMemo(() => {
    if (trendMode === '6m') {
      const months = getLastNMonths(defaultYm, 6);
      return months.map((ym) => {
        let entrate = 0;
        let uscite = 0;
        movimenti.forEach((m) => {
          if ((m.data || '').startsWith(ym)) {
            if (m.tipo === 'entrata') entrate += Number(m.importo) || 0;
            else uscite += Number(m.importo) || 0;
          }
        });
        return {
          key: ym,
          label: formatMonthLabel(ym, false),
          fullLabel: formatMonthLabel(ym, true),
          entrate: +entrate.toFixed(2),
          uscite: +uscite.toFixed(2),
          saldo: +(entrate - uscite).toFixed(2),
        };
      });
    }

    // Modalità giornaliera sul mese selezionato (tutti i giorni del mese con saldo cumulativo)
    const [y, m] = defaultYm.split('-').map(Number);
    const daysInMonth = new Date(y, m, 0).getDate();
    let cumulative = 0;
    const rows = [];
    for (let d = 1; d <= daysInMonth; d++) {
      const dayStr = String(d).padStart(2, '0');
      const iso = `${defaultYm}-${dayStr}`;
      let entrate = 0;
      let uscite = 0;
      movimenti.forEach((mv) => {
        if (mv.data === iso) {
          if (mv.tipo === 'entrata') entrate += Number(mv.importo) || 0;
          else uscite += Number(mv.importo) || 0;
        }
      });
      cumulative += entrate - uscite;
      rows.push({
        key: iso,
        label: dayStr,
        fullLabel: `${d} ${formatMonthLabel(defaultYm, true)}`,
        entrate: +entrate.toFixed(2),
        uscite: +uscite.toFixed(2),
        saldo: +cumulative.toFixed(2),
      });
    }
    return rows;
  }, [movimenti, defaultYm, trendMode]);

  const cashFlowTotals = useMemo(() => {
    let entrate = 0;
    let uscite = 0;
    cashFlowData.forEach((row) => {
      entrate += row.entrate;
      uscite += row.uscite;
    });
    return {
      entrate: +entrate.toFixed(2),
      uscite: +uscite.toFixed(2),
      saldo: +(entrate - uscite).toFixed(2),
    };
  }, [cashFlowData]);

  // 2. Dati Categorie di Spesa (Mese selezionato o Totale)
  const categoryData = useMemo(() => {
    const outMovs = movimenti.filter((m) => {
      if (m.tipo !== 'uscita') return false;
      if (catScope === 'month') return (m.data || '').startsWith(defaultYm);
      return true;
    });

    const sums: Record<string, number> = {};
    let total = 0;
    outMovs.forEach((m) => {
      const cat = m.ambito || 'Generale';
      const val = Number(m.importo) || 0;
      sums[cat] = (sums[cat] || 0) + val;
      total += val;
    });

    return {
      total: +total.toFixed(2),
      items: Object.entries(sums)
        .sort((a, b) => b[1] - a[1])
        .map(([name, value], idx) => ({
          name,
          value: +value.toFixed(2),
          share: total > 0 ? Math.round((value / total) * 100) : 0,
          color: CATEGORY_PALETTE[idx % CATEGORY_PALETTE.length],
        })),
    };
  }, [movimenti, defaultYm, catScope]);

  const monthTitle = formatMonthLabel(defaultYm, true);

  return (
    <div className="recharts-grid" aria-label="Grafici finanziari interattivi">
      {/* GRAFICO 1: ANDAMENTO FLUSSO DI CASSA */}
      <article className="rc-card">
        <div className="rc-card-header">
          <div>
            <h2 className="rc-card-title">Andamento Flusso di Cassa</h2>
            <div className="rc-meta-line">
              <span>Entrate: <strong style={{ color: COLORS.secondary }}>{formatEuro(cashFlowTotals.entrate)}</strong></span>
              <span aria-hidden="true">·</span>
              <span>Uscite: <strong style={{ color: COLORS.primary }}>{formatEuro(cashFlowTotals.uscite)}</strong></span>
              <span aria-hidden="true">·</span>
              <span>Saldo: <strong style={{ color: cashFlowTotals.saldo >= 0 ? COLORS.secondary : COLORS.primary }}>{cashFlowTotals.saldo >= 0 ? '+' : ''}{formatEuro(cashFlowTotals.saldo)}</strong></span>
            </div>
          </div>

          <div className="rc-segmented" role="group" aria-label="Periodo flusso di cassa">
            <button
              type="button"
              className={`rc-seg-btn ${trendMode === '6m' ? 'active' : ''}`}
              onClick={() => setTrendMode('6m')}
            >
              6 Mesi
            </button>
            <button
              type="button"
              className={`rc-seg-btn ${trendMode === 'daily' ? 'active' : ''}`}
              onClick={() => setTrendMode('daily')}
            >
              Giorni mese
            </button>
          </div>
        </div>

        <div className="rc-chart-box">
          <ResponsiveContainer width="100%" height={250}>
            <ComposedChart data={cashFlowData} margin={{ top: 10, right: 10, left: -12, bottom: 2 }}>
              <CartesianGrid strokeDasharray="3 3" stroke={COLORS.border} vertical={false} />
              <XAxis
                dataKey="label"
                tick={{ fill: COLORS.muted, fontSize: 11 }}
                axisLine={{ stroke: COLORS.border }}
                tickLine={false}
                interval={trendMode === 'daily' ? 4 : 0}
              />
              <YAxis
                tickFormatter={formatAxisEuro}
                tick={{ fill: COLORS.muted, fontSize: 11 }}
                axisLine={false}
                tickLine={false}
                width={56}
              />
              <ReferenceLine y={0} stroke={COLORS.border} />
              <Tooltip content={<CashFlowTooltip />} cursor={{ fill: 'rgba(29, 92, 107, 0.06)' }} />
              <Bar
                dataKey="entrate"
                name="Entrate"
                fill={COLORS.secondary}
                radius={[4, 4, 0, 0]}
                maxBarSize={trendMode === '6m' ? 28 : 10}
              />
              <Bar
                dataKey="uscite"
                name="Uscite"
                fill={COLORS.primary}
                radius={[4, 4, 0, 0]}
                maxBarSize={trendMode === '6m' ? 28 : 10}
              />
              <Line
                type="monotone"
                dataKey="saldo"
                name={trendMode === '6m' ? 'Saldo mensile' : 'Saldo progressivo'}
                stroke={COLORS.ink}
                strokeWidth={2}
                dot={trendMode === '6m' ? { r: 3.5, fill: COLORS.surface, stroke: COLORS.ink, strokeWidth: 2 } : false}
                activeDot={{ r: 5, fill: COLORS.ink }}
              />
            </ComposedChart>
          </ResponsiveContainer>
        </div>

        <div className="rc-legend-row" aria-label="Legenda flusso di cassa">
          <span className="rc-legend-item">
            <span className="rc-swatch" style={{ backgroundColor: COLORS.secondary }} />
            Entrate
          </span>
          <span className="rc-legend-item">
            <span className="rc-swatch" style={{ backgroundColor: COLORS.primary }} />
            Uscite
          </span>
          <span className="rc-legend-item">
            <span className="rc-line-swatch" style={{ backgroundColor: COLORS.ink }} />
            {trendMode === '6m' ? 'Saldo netto mensile' : 'Saldo progressivo mese'}
          </span>
        </div>
      </article>

      {/* GRAFICO 2: CATEGORIE SPESE MENSILI */}
      <article className="rc-card">
        <div className="rc-card-header">
          <div>
            <h2 className="rc-card-title">Categorie Spese</h2>
            <div className="rc-meta-line">
              <span>{catScope === 'month' ? monthTitle : 'Storico completo'}</span>
              <span aria-hidden="true">·</span>
              <strong style={{ color: COLORS.ink }}>{formatEuro(categoryData.total)}</strong>
            </div>
          </div>

          <div className="rc-controls-group">
            <div className="rc-segmented" role="group" aria-label="Ambito categorie">
              <button
                type="button"
                className={`rc-seg-btn ${catScope === 'month' ? 'active' : ''}`}
                onClick={() => setCatScope('month')}
              >
                Mese
              </button>
              <button
                type="button"
                className={`rc-seg-btn ${catScope === 'all' ? 'active' : ''}`}
                onClick={() => setCatScope('all')}
              >
                Totale
              </button>
            </div>
            <div className="rc-segmented" role="group" aria-label="Tipo grafico categorie">
              <button
                type="button"
                className={`rc-seg-btn ${catChartType === 'donut' ? 'active' : ''}`}
                onClick={() => setCatChartType('donut')}
              >
                Torta
              </button>
              <button
                type="button"
                className={`rc-seg-btn ${catChartType === 'bar' ? 'active' : ''}`}
                onClick={() => setCatChartType('bar')}
              >
                Barre
              </button>
            </div>
          </div>
        </div>

        {categoryData.items.length === 0 ? (
          <div className="rc-empty">
            <span>Nessuna uscita registrata per {catScope === 'month' ? monthTitle : 'il periodo selezionato'}.</span>
            {catScope === 'month' && movimenti.some((m) => m.tipo === 'uscita') && (
              <button type="button" className="btn btn-mini" onClick={() => setCatScope('all')}>
                Mostra storico completo
              </button>
            )}
          </div>
        ) : (
          <>
            <div className="rc-chart-box">
              <ResponsiveContainer width="100%" height={205}>
                {catChartType === 'donut' ? (
                  <PieChart>
                    <Pie
                      data={categoryData.items}
                      dataKey="value"
                      nameKey="name"
                      cx="50%"
                      cy="50%"
                      innerRadius={52}
                      outerRadius={82}
                      paddingAngle={2}
                      onClick={(entry) => {
                        if (entry?.name && options.onSelectCategory) {
                          options.onSelectCategory(String(entry.name));
                        }
                      }}
                      style={{ cursor: 'pointer' }}
                    >
                      {categoryData.items.map((entry, idx) => (
                        <Cell key={entry.name + idx} fill={entry.color} stroke={COLORS.surface} strokeWidth={2} />
                      ))}
                    </Pie>
                    <Tooltip content={<CategoryTooltip />} />
                  </PieChart>
                ) : (
                  <BarChart
                    data={categoryData.items}
                    layout="vertical"
                    margin={{ top: 4, right: 16, left: 6, bottom: 4 }}
                  >
                    <CartesianGrid strokeDasharray="3 3" stroke={COLORS.border} horizontal={false} />
                    <XAxis
                      type="number"
                      tickFormatter={formatAxisEuro}
                      tick={{ fill: COLORS.muted, fontSize: 11 }}
                      axisLine={{ stroke: COLORS.border }}
                      tickLine={false}
                    />
                    <YAxis
                      type="category"
                      dataKey="name"
                      width={118}
                      tick={{ fill: COLORS.ink, fontSize: 11 }}
                      axisLine={false}
                      tickLine={false}
                    />
                    <Tooltip content={<CategoryTooltip />} cursor={{ fill: 'rgba(176, 74, 51, 0.06)' }} />
                    <Bar
                      dataKey="value"
                      name="Uscite"
                      radius={[0, 4, 4, 0]}
                      maxBarSize={20}
                      onClick={(entry) => {
                        if (entry?.name && options.onSelectCategory) {
                          options.onSelectCategory(String(entry.name));
                        }
                      }}
                      style={{ cursor: 'pointer' }}
                    >
                      {categoryData.items.map((entry, idx) => (
                        <Cell key={entry.name + idx} fill={entry.color} />
                      ))}
                    </Bar>
                  </BarChart>
                )}
              </ResponsiveContainer>
            </div>

            <div className="rc-cat-list" aria-label="Dettaglio categorie cliccabile">
              {categoryData.items.slice(0, 5).map((cat) => (
                <button
                  key={cat.name}
                  type="button"
                  className="rc-cat-item"
                  onClick={() => options.onSelectCategory && options.onSelectCategory(cat.name)}
                  title={`Filtra movimenti per ${cat.name}`}
                >
                  <span className="rc-cat-left">
                    <span className="rc-swatch" style={{ backgroundColor: cat.color }} />
                    <span className="rc-cat-name">{cat.name}</span>
                  </span>
                  <span className="rc-cat-right">
                    {formatEuro(cat.value)} · {cat.share}%
                  </span>
                </button>
              ))}
            </div>
          </>
        )}
      </article>
    </div>
  );
}

let mountedRoot: Root | null = null;
let lastState: FinanzaState | null = null;
let lastOptions: FinanzaChartOptions = {};

declare global {
  interface Window {
    renderFinanzaCharts?: (state: FinanzaState, options?: FinanzaChartOptions) => void;
  }
}

function renderFinanzaCharts(state: FinanzaState, options: FinanzaChartOptions = {}) {
  lastState = state;
  lastOptions = options;
  const container = document.getElementById('finanzaRechartsRoot');
  if (!container) return;

  if (!mountedRoot) {
    mountedRoot = createRoot(container);
  }
  mountedRoot.render(<FinanzaChartsDashboard state={state} options={options} />);
}

window.renderFinanzaCharts = renderFinanzaCharts;

// Se finanza.html ha già esposto uno stato iniziale prima del caricamento deferito del bundle
const winAny = window as unknown as {
  __finanzaInitialChartsPayload?: { state: FinanzaState; options: FinanzaChartOptions };
};
if (winAny.__finanzaInitialChartsPayload) {
  renderFinanzaCharts(
    winAny.__finanzaInitialChartsPayload.state,
    winAny.__finanzaInitialChartsPayload.options
  );
} else if (lastState) {
  renderFinanzaCharts(lastState, lastOptions);
}
