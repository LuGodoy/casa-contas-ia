import React, { useState } from 'react';
import { formatCurrencyBrl } from '../lib/api.ts';
import {
  DailyPacePoint,
  formatBrDate,
  MonthSeriesPoint,
  ProductPricePoint,
} from '../lib/dashboardMath.ts';

const CHART_PALETTE = [
  '#047857', // emerald-700
  '#0f766e', // teal-700
  '#334155', // slate-700
  '#b45309', // amber-700
  '#1d4ed8', // blue-700
  '#6d28d9', // violet-700
  '#94a3b8', // slate-400 (Outras)
];

function compactCurrency(value: number): string {
  const abs = Math.abs(value);
  if (abs >= 1000) {
    return `${value < 0 ? '-' : ''}R$${(abs / 1000).toFixed(1).replace('.', ',')}k`;
  }
  return `R$${Math.round(value)}`;
}

/* ---------------- 12-Month Grouped Bars + Balance Line ---------------- */
export const TwelveMonthChart: React.FC<{ data: MonthSeriesPoint[] }> = ({ data }) => {
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);
  const w = 680;
  const h = 230;
  const padL = 56;
  const padR = 16;
  const padT = 18;
  const padB = 34;
  const plotW = w - padL - padR;
  const plotH = h - padT - padB;

  const maxVal = Math.max(
    100,
    ...data.map((d) => Math.max(d.income, d.expense, d.balance))
  );
  const minVal = Math.min(0, ...data.map((d) => d.balance));
  const range = Math.max(1, maxVal - minVal);

  const yPos = (v: number) => padT + ((maxVal - v) / range) * plotH;
  const zeroY = yPos(0);
  const stepX = plotW / Math.max(1, data.length);
  const barW = Math.max(6, Math.min(16, stepX * 0.34));

  const balancePath = data
    .map((d, i) => {
      const x = padL + i * stepX + stepX / 2;
      const y = yPos(d.balance);
      return `${i === 0 ? 'M' : 'L'} ${x.toFixed(1)} ${y.toFixed(1)}`;
    })
    .join(' ');

  const hovered = hoverIdx !== null ? data[hoverIdx] : null;
  const gridTicks = [maxVal, maxVal / 2, 0];

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-600">
        <div className="flex items-center gap-4">
          <span className="inline-flex items-center gap-1.5">
            <span className="w-2.5 h-2.5 rounded-sm bg-emerald-700 inline-block" />
            Receitas
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="w-2.5 h-2.5 rounded-sm bg-slate-700 inline-block" />
            Despesas
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="w-3 h-0.5 bg-amber-600 inline-block" />
            Saldo
          </span>
        </div>
        {hovered ? (
          <div className="font-mono tabular-nums text-xs text-slate-800">
            <strong className="font-sans mr-1.5">{hovered.label}:</strong>
            <span className="text-emerald-700">+{formatCurrencyBrl(hovered.income)}</span>
            <span className="mx-1.5 text-slate-400">·</span>
            <span className="text-slate-800">−{formatCurrencyBrl(hovered.expense)}</span>
            <span className="mx-1.5 text-slate-400">·</span>
            <span className={hovered.balance >= 0 ? 'text-emerald-700 font-semibold' : 'text-red-700 font-semibold'}>
              Saldo {formatCurrencyBrl(hovered.balance)}
            </span>
          </div>
        ) : (
          <span className="text-slate-400">Passe o mouse ou toque em um mês</span>
        )}
      </div>

      <div className="w-full overflow-x-auto">
        <svg
          viewBox={`0 0 ${w} ${h}`}
          className="w-full min-w-[460px] h-auto select-none"
          role="img"
          aria-label="Receitas e despesas dos últimos 12 meses"
        >
          {gridTicks.map((val, i) => {
            const y = yPos(val);
            return (
              <g key={i}>
                <line
                  x1={padL}
                  x2={w - padR}
                  y1={y}
                  y2={y}
                  stroke={val === 0 ? '#cbd5e1' : '#e2e8f0'}
                  strokeDasharray={val === 0 ? undefined : '3 3'}
                />
                <text
                  x={padL - 8}
                  y={y + 4}
                  textAnchor="end"
                  className="fill-slate-500 text-[10px] font-mono"
                >
                  {compactCurrency(val)}
                </text>
              </g>
            );
          })}

          {data.map((d, i) => {
            const cx = padL + i * stepX + stepX / 2;
            const incY = yPos(d.income);
            const incH = Math.max(0, zeroY - incY);
            const expY = yPos(d.expense);
            const expH = Math.max(0, zeroY - expY);
            const isActive = hoverIdx === i;
            return (
              <g
                key={d.month}
                onMouseEnter={() => setHoverIdx(i)}
                onMouseLeave={() => setHoverIdx(null)}
                onClick={() => setHoverIdx(i)}
                className="cursor-pointer"
              >
                <rect
                  x={padL + i * stepX}
                  y={padT}
                  width={stepX}
                  height={plotH}
                  fill={isActive ? 'rgba(15, 23, 42, 0.04)' : 'transparent'}
                />
                <rect
                  x={cx - barW - 1}
                  y={incY}
                  width={barW}
                  height={incH}
                  rx={2}
                  fill="#047857"
                  opacity={hoverIdx !== null && !isActive ? 0.55 : 1}
                />
                <rect
                  x={cx + 1}
                  y={expY}
                  width={barW}
                  height={expH}
                  rx={2}
                  fill="#334155"
                  opacity={hoverIdx !== null && !isActive ? 0.55 : 1}
                />
                <text
                  x={cx}
                  y={h - 12}
                  textAnchor="middle"
                  className={`text-[10px] font-mono ${
                    isActive ? 'fill-slate-900 font-semibold' : 'fill-slate-500'
                  }`}
                >
                  {d.label.slice(0, 3)}
                </text>
              </g>
            );
          })}

          <path d={balancePath} fill="none" stroke="#d97706" strokeWidth={2} />
          {data.map((d, i) => {
            const cx = padL + i * stepX + stepX / 2;
            const cy = yPos(d.balance);
            return (
              <circle
                key={`pt_${d.month}`}
                cx={cx}
                cy={cy}
                r={hoverIdx === i ? 4 : 2.5}
                fill={d.balance >= 0 ? '#d97706' : '#b91c1c'}
                stroke="#ffffff"
                strokeWidth={1}
              />
            );
          })}
        </svg>
      </div>
    </div>
  );
};

/* ---------------- Interactive Donut Chart ---------------- */
export interface DonutSlice {
  id: string;
  label: string;
  value: number;
  clickable?: boolean;
}

export const DonutChart: React.FC<{
  slices: DonutSlice[];
  centerLabel: string;
  onSliceClick?: (slice: DonutSlice) => void;
}> = ({ slices, centerLabel, onSliceClick }) => {
  const [hoverId, setHoverId] = useState<string | null>(null);
  const total = slices.reduce((s, x) => s + x.value, 0);

  if (total <= 0) {
    return (
      <div className="py-10 text-center text-xs text-slate-500">
        Sem valores suficientes para exibir o gráfico.
      </div>
    );
  }

  const r = 64;
  const strokeW = 24;
  const cx = 86;
  const cy = 86;
  const circ = 2 * Math.PI * r;

  let accLen = 0;
  const computed = slices.map((s, idx) => {
    const frac = s.value / total;
    const len = frac * circ;
    const offset = -accLen;
    accLen += len;
    return {
      ...s,
      color: CHART_PALETTE[idx % CHART_PALETTE.length],
      pct: frac * 100,
      len,
      offset,
    };
  });

  const active = computed.find((s) => s.id === hoverId) || null;

  return (
    <div className="flex flex-col sm:flex-row items-center gap-5">
      <div className="relative shrink-0">
        <svg viewBox="0 0 172 172" className="w-40 h-40 -rotate-90" role="img" aria-label={centerLabel}>
          <circle cx={cx} cy={cy} r={r} fill="none" stroke="#f1f5f9" strokeWidth={strokeW} />
          {computed.map((s) => {
            const isHover = hoverId === s.id;
            const clickable = Boolean(onSliceClick && s.clickable !== false);
            return (
              <circle
                key={s.id}
                cx={cx}
                cy={cy}
                r={r}
                fill="none"
                stroke={s.color}
                strokeWidth={isHover ? strokeW + 3 : strokeW}
                strokeDasharray={`${Math.max(0, s.len - 1.2)} ${circ}`}
                strokeDashoffset={s.offset}
                opacity={hoverId && !isHover ? 0.45 : 1}
                className={clickable ? 'cursor-pointer transition-all' : 'transition-all'}
                onMouseEnter={() => setHoverId(s.id)}
                onMouseLeave={() => setHoverId(null)}
                onClick={() => clickable && onSliceClick?.(s)}
              />
            );
          })}
        </svg>
        <div className="absolute inset-0 flex flex-col items-center justify-center text-center px-4 pointer-events-none">
          <span className="text-[11px] text-slate-500 truncate max-w-[96px]">
            {active ? active.label : centerLabel}
          </span>
          <span className="text-sm font-mono tabular-nums font-semibold text-slate-900">
            {formatCurrencyBrl(active ? active.value : total)}
          </span>
          {active && (
            <span className="text-[11px] font-mono tabular-nums text-slate-500">
              {active.pct.toFixed(1).replace('.', ',')}%
            </span>
          )}
        </div>
      </div>

      <ul className="flex-1 w-full divide-y divide-slate-100 text-xs">
        {computed.map((s) => {
          const clickable = Boolean(onSliceClick && s.clickable !== false);
          return (
            <li key={s.id}>
              <button
                type="button"
                disabled={!clickable}
                onMouseEnter={() => setHoverId(s.id)}
                onMouseLeave={() => setHoverId(null)}
                onClick={() => clickable && onSliceClick?.(s)}
                className={`w-full py-1.5 flex items-center justify-between gap-2 text-left ${
                  clickable ? 'hover:bg-slate-50 cursor-pointer rounded px-1 -mx-1' : 'cursor-default'
                }`}
              >
                <span className="flex items-center gap-2 min-w-0">
                  <span
                    className="w-2.5 h-2.5 rounded-sm shrink-0"
                    style={{ backgroundColor: s.color }}
                  />
                  <span className="text-slate-700 truncate">{s.label}</span>
                </span>
                <span className="font-mono tabular-nums text-slate-900 shrink-0">
                  {formatCurrencyBrl(s.value)}{' '}
                  <span className="text-slate-400">({s.pct.toFixed(0)}%)</span>
                </span>
              </button>
            </li>
          );
        })}
      </ul>
    </div>
  );
};

/* ---------------- Monthly Burn-Rate vs Ideal Pace ---------------- */
export const MonthlyPaceChart: React.FC<{
  points: DailyPacePoint[];
  monthlyBudget: number;
  projectedTotal: number;
}> = ({ points, monthlyBudget, projectedTotal }) => {
  const [hoverDay, setHoverDay] = useState<number | null>(null);
  const w = 520;
  const h = 190;
  const padL = 54;
  const padR = 14;
  const padT = 16;
  const padB = 28;
  const plotW = w - padL - padR;
  const plotH = h - padT - padB;

  const actualVals = points.map((p) => p.actual ?? 0);
  const maxVal = Math.max(100, monthlyBudget, ...actualVals);
  const xPos = (day: number) =>
    padL + ((day - 1) / Math.max(1, points.length - 1)) * plotW;
  const yPos = (v: number) => padT + ((maxVal - v) / maxVal) * plotH;

  const actualPoints = points.filter((p) => p.actual !== null);
  const actualPath = actualPoints
    .map((p, i) => `${i === 0 ? 'M' : 'L'} ${xPos(p.day).toFixed(1)} ${yPos(p.actual || 0).toFixed(1)}`)
    .join(' ');
  const idealPath =
    monthlyBudget > 0
      ? `M ${xPos(1).toFixed(1)} ${yPos(points[0]?.ideal || 0).toFixed(1)} L ${xPos(
          points.length
        ).toFixed(1)} ${yPos(monthlyBudget).toFixed(1)}`
      : '';

  const lastPt = actualPoints[actualPoints.length - 1];
  const overPace = Boolean(monthlyBudget > 0 && lastPt && (lastPt.actual || 0) > lastPt.ideal);
  const hovered = hoverDay !== null ? points.find((p) => p.day === hoverDay) : null;

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
        <div className="flex items-center gap-4 text-slate-600">
          <span className="inline-flex items-center gap-1.5">
            <span
              className={`w-3 h-0.5 inline-block ${overPace ? 'bg-red-700' : 'bg-emerald-700'}`}
            />
            Acumulado real
          </span>
          {monthlyBudget > 0 && (
            <span className="inline-flex items-center gap-1.5">
              <span className="w-3 h-0.5 border-t border-dashed border-slate-400 inline-block" />
              Linha ideal ({formatCurrencyBrl(monthlyBudget / Math.max(1, points.length))}/dia)
            </span>
          )}
        </div>
        {hovered ? (
          <span className="font-mono tabular-nums text-slate-800">
            Dia {hovered.day}: {hovered.actual !== null ? formatCurrencyBrl(hovered.actual) : '—'}
            {monthlyBudget > 0 ? ` · Ideal ${formatCurrencyBrl(hovered.ideal)}` : ''}
          </span>
        ) : (
          <span
            className={`font-mono tabular-nums ${
              monthlyBudget > 0 && projectedTotal > monthlyBudget
                ? 'text-red-700 font-medium'
                : 'text-slate-600'
            }`}
          >
            Projeção: {formatCurrencyBrl(projectedTotal)}
          </span>
        )}
      </div>

      <svg
        viewBox={`0 0 ${w} ${h}`}
        className="w-full h-auto select-none"
        role="img"
        aria-label="Ritmo de gasto acumulado no mês"
      >
        {[maxVal, maxVal / 2, 0].map((v, i) => {
          const y = yPos(v);
          return (
            <g key={i}>
              <line
                x1={padL}
                x2={w - padR}
                y1={y}
                y2={y}
                stroke={v === 0 ? '#cbd5e1' : '#e2e8f0'}
                strokeDasharray={v === 0 ? undefined : '3 3'}
              />
              <text x={padL - 8} y={y + 4} textAnchor="end" className="fill-slate-500 text-[10px] font-mono">
                {compactCurrency(v)}
              </text>
            </g>
          );
        })}

        {idealPath && (
          <path d={idealPath} fill="none" stroke="#94a3b8" strokeWidth={1.5} strokeDasharray="5 4" />
        )}

        {actualPath && (
          <path
            d={actualPath}
            fill="none"
            stroke={overPace ? '#b91c1c' : '#047857'}
            strokeWidth={2.2}
          />
        )}

        {points.map((p) => {
          const cx = xPos(p.day);
          const showLabel = p.day === 1 || p.day % 5 === 0 || p.day === points.length;
          return (
            <g
              key={p.day}
              onMouseEnter={() => setHoverDay(p.day)}
              onMouseLeave={() => setHoverDay(null)}
            >
              <rect
                x={cx - plotW / (points.length * 2)}
                y={padT}
                width={plotW / points.length}
                height={plotH}
                fill="transparent"
              />
              {hoverDay === p.day && p.actual !== null && (
                <circle
                  cx={cx}
                  cy={yPos(p.actual)}
                  r={4}
                  fill={overPace ? '#b91c1c' : '#047857'}
                  stroke="#ffffff"
                  strokeWidth={1.5}
                />
              )}
              {showLabel && (
                <text x={cx} y={h - 8} textAnchor="middle" className="fill-slate-500 text-[10px] font-mono">
                  {p.day}
                </text>
              )}
            </g>
          );
        })}
      </svg>
    </div>
  );
};

/* ---------------- Simple Column Chart (6m evolution / weekdays / stores) ---------------- */
export const SimpleColumnChart: React.FC<{
  items: Array<{ label: string; value: number; subtitle?: string }>;
  color?: string;
}> = ({ items, color = '#047857' }) => {
  const max = Math.max(1, ...items.map((i) => i.value));
  if (items.length === 0) {
    return <p className="text-xs text-slate-500 py-6 text-center">Sem dados no período.</p>;
  }
  return (
    <div className="space-y-2.5">
      {items.map((item) => {
        const pct = Math.max(0, Math.min(100, (item.value / max) * 100));
        return (
          <div key={item.label} className="space-y-1">
            <div className="flex items-center justify-between gap-2 text-xs">
              <span className="text-slate-700 font-medium truncate">
                {item.label}
                {item.subtitle && (
                  <span className="text-slate-400 font-normal ml-1.5">{item.subtitle}</span>
                )}
              </span>
              <span className="font-mono tabular-nums font-semibold text-slate-900 shrink-0">
                {formatCurrencyBrl(item.value)}
              </span>
            </div>
            <div className="h-2 w-full bg-slate-100 rounded-full overflow-hidden">
              <div
                className="h-full rounded-full transition-all"
                style={{ width: `${pct}%`, backgroundColor: color }}
              />
            </div>
          </div>
        );
      })}
    </div>
  );
};

/* ---------------- Product Price Over Time Multi-Store Line Chart ---------------- */
export const ProductPriceHistoryChart: React.FC<{
  points: ProductPricePoint[];
  avgPrice: number;
  minPrice: number;
  unit: string;
}> = ({ points, avgPrice, minPrice, unit }) => {
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);
  if (points.length === 0) {
    return <p className="text-xs text-slate-500 py-6 text-center">Sem histórico disponível.</p>;
  }

  const w = 560;
  const h = 210;
  const padL = 56;
  const padR = 18;
  const padT = 18;
  const padB = 30;
  const plotW = w - padL - padR;
  const plotH = h - padT - padB;

  const prices = points.map((p) => p.unitNormalizedPrice);
  const rawMax = Math.max(avgPrice, ...prices);
  const rawMin = Math.min(minPrice, ...prices);
  const margin = Math.max(0.5, (rawMax - rawMin) * 0.15);
  const maxY = rawMax + margin;
  const minY = Math.max(0, rawMin - margin);
  const rangeY = Math.max(0.1, maxY - minY);

  const minX = points[0].dateMs;
  const maxX = points[points.length - 1].dateMs;
  const rangeX = Math.max(1, maxX - minX);

  const xPos = (pt: ProductPricePoint, idx: number) =>
    points.length === 1
      ? padL + plotW / 2
      : maxX === minX
      ? padL + (idx / Math.max(1, points.length - 1)) * plotW
      : padL + ((pt.dateMs - minX) / rangeX) * plotW;
  const yPos = (v: number) => padT + ((maxY - v) / rangeY) * plotH;

  const stores = Array.from(new Set(points.map((p) => p.storeName)));
  const storeColor = new Map(stores.map((s, i) => [s, CHART_PALETTE[i % CHART_PALETTE.length]]));

  const hovered = hoverIdx !== null ? points[hoverIdx] : null;

  return (
    <div className="space-y-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
        <div className="flex flex-wrap items-center gap-3 text-slate-600">
          {stores.map((s) => (
            <span key={s} className="inline-flex items-center gap-1.5">
              <span
                className="w-2.5 h-2.5 rounded-full inline-block"
                style={{ backgroundColor: storeColor.get(s) }}
              />
              <span className="truncate max-w-[140px]">{s}</span>
            </span>
          ))}
        </div>
        {hovered ? (
          <span className="font-mono tabular-nums text-slate-800">
            {formatBrDate(hovered.date)} · {hovered.storeName}:{' '}
            <strong>
              {formatCurrencyBrl(hovered.unitNormalizedPrice)}/{unit}
            </strong>
          </span>
        ) : (
          <span className="font-mono tabular-nums text-slate-500">
            Média {formatCurrencyBrl(avgPrice)} · Mín {formatCurrencyBrl(minPrice)}/{unit}
          </span>
        )}
      </div>

      <svg viewBox={`0 0 ${w} ${h}`} className="w-full h-auto select-none" role="img" aria-label="Evolução de preço por loja">
        {[maxY, (maxY + minY) / 2, minY].map((v, i) => {
          const y = yPos(v);
          return (
            <g key={i}>
              <line x1={padL} x2={w - padR} y1={y} y2={y} stroke="#e2e8f0" strokeDasharray="3 3" />
              <text x={padL - 8} y={y + 4} textAnchor="end" className="fill-slate-500 text-[10px] font-mono">
                {formatCurrencyBrl(v)}
              </text>
            </g>
          );
        })}

        {/* Average reference line */}
        <line
          x1={padL}
          x2={w - padR}
          y1={yPos(avgPrice)}
          y2={yPos(avgPrice)}
          stroke="#d97706"
          strokeDasharray="5 4"
          strokeWidth={1.2}
        />
        {/* Min reference line */}
        <line
          x1={padL}
          x2={w - padR}
          y1={yPos(minPrice)}
          y2={yPos(minPrice)}
          stroke="#047857"
          strokeDasharray="3 3"
          strokeWidth={1.2}
        />

        {/* One line series per store */}
        {stores.map((store) => {
          const pts = points
            .map((pt, idx) => ({ pt, idx }))
            .filter((x) => x.pt.storeName === store);
          if (pts.length < 2) return null;
          const d = pts
            .map(
              (x, i) =>
                `${i === 0 ? 'M' : 'L'} ${xPos(x.pt, x.idx).toFixed(1)} ${yPos(
                  x.pt.unitNormalizedPrice
                ).toFixed(1)}`
            )
            .join(' ');
          return (
            <path
              key={store}
              d={d}
              fill="none"
              stroke={storeColor.get(store)}
              strokeWidth={2}
            />
          );
        })}

        {points.map((pt, idx) => (
          <circle
            key={`${pt.date}_${idx}`}
            cx={xPos(pt, idx)}
            cy={yPos(pt.unitNormalizedPrice)}
            r={hoverIdx === idx ? 5.5 : 3.5}
            fill={storeColor.get(pt.storeName)}
            stroke="#ffffff"
            strokeWidth={1.5}
            className="cursor-pointer"
            onMouseEnter={() => setHoverIdx(idx)}
            onMouseLeave={() => setHoverIdx(null)}
            onClick={() => setHoverIdx(idx)}
          />
        ))}

        {/* Start & end dates */}
        <text x={padL} y={h - 8} textAnchor="start" className="fill-slate-500 text-[10px] font-mono">
          {formatBrDate(points[0].date)}
        </text>
        {points.length > 1 && (
          <text x={w - padR} y={h - 8} textAnchor="end" className="fill-slate-500 text-[10px] font-mono">
            {formatBrDate(points[points.length - 1].date)}
          </text>
        )}
      </svg>
    </div>
  );
};
