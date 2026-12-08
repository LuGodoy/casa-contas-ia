import { normalizeTextForMatch, roundMoney, slugifyCategory } from '../shared/fiscal.ts';
import {
  CategoryRecord,
  IncomeRecord,
  PurchaseItemRecord,
  PurchaseRecord,
} from '../shared/types.ts';

const PT_MONTH_SHORT = [
  'jan',
  'fev',
  'mar',
  'abr',
  'mai',
  'jun',
  'jul',
  'ago',
  'set',
  'out',
  'nov',
  'dez',
];

const PT_WEEKDAYS = ['Dom', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb'];

export function shiftMonth(ym: string, delta: number): string {
  const [yStr, mStr] = ym.split('-');
  const y = Number(yStr) || 2026;
  const m = Number(mStr) || 1;
  const d = new Date(Date.UTC(y, m - 1 + delta, 1));
  const ny = d.getUTCFullYear();
  const nm = String(d.getUTCMonth() + 1).padStart(2, '0');
  return `${ny}-${nm}`;
}

export function getLastNMonths(endYm: string, count: number): string[] {
  const result: string[] = [];
  for (let i = count - 1; i >= 0; i--) {
    result.push(shiftMonth(endYm, -i));
  }
  return result;
}

export function getDaysInMonth(ym: string): number {
  const [yStr, mStr] = ym.split('-');
  const y = Number(yStr) || 2026;
  const m = Number(mStr) || 1;
  return new Date(Date.UTC(y, m, 0)).getUTCDate();
}

export function formatMonthLabel(ym: string): string {
  const [yStr, mStr] = ym.split('-');
  const idx = (Number(mStr) || 1) - 1;
  const mon = PT_MONTH_SHORT[Math.max(0, Math.min(11, idx))] || mStr;
  return `${mon}/${yStr}`;
}

export function formatBrDate(iso: string): string {
  const m = (iso || '').match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!m) return iso || '—';
  return `${m[3]}/${m[2]}/${m[1]}`;
}

export function formatBrDateTime(iso: string): string {
  const m = (iso || '').match(/^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}:\d{2}))?/);
  if (!m) return iso || '—';
  return m[4] ? `${m[3]}/${m[2]}/${m[1]} ${m[4]}` : `${m[3]}/${m[2]}/${m[1]}`;
}

export function getDayOfMonth(iso: string): number {
  const m = (iso || '').match(/^\d{4}-\d{2}-(\d{2})/);
  return m ? Math.max(1, Math.min(31, Number(m[1]) || 1)) : 1;
}

export function getWeekdayIndex(iso: string): number {
  const m = (iso || '').match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!m) return 0;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 12, 0, 0));
  return d.getUTCDay();
}

export function getWeekdayLabel(idx: number): string {
  return PT_WEEKDAYS[idx] || 'Dom';
}

export function parseIsoDateMs(iso: string): number {
  const m = (iso || '').match(/^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}:\d{2}:\d{2}))?/);
  if (!m) return 0;
  const t = m[4] || '12:00:00';
  return Date.parse(`${m[1]}-${m[2]}-${m[3]}T${t}-03:00`) || 0;
}

export function resolveItemCategoryId(
  item: Pick<PurchaseItemRecord, 'category' | 'categoryId'>,
  categories: CategoryRecord[]
): string {
  if (item.categoryId && item.categoryId.trim()) return item.categoryId.trim();
  const norm = normalizeTextForMatch(item.category || 'Diversos');
  const found = categories.find((c) => normalizeTextForMatch(c.name) === norm);
  return found?.id || slugifyCategory(item.category || 'Diversos');
}

export interface DeltaMetric {
  pct: number | null;
  diff: number;
  direction: 'up' | 'down' | 'flat';
  label: string;
}

export function computeDelta(current: number, previous: number, isPoints = false): DeltaMetric {
  const diff = roundMoney(current - previous);
  if (Math.abs(diff) < 0.005) {
    return { pct: 0, diff: 0, direction: 'flat', label: '0,0%' };
  }
  if (isPoints) {
    const dir = diff > 0 ? 'up' : 'down';
    return {
      pct: diff,
      diff,
      direction: dir,
      label: `${Math.abs(diff).toFixed(1).replace('.', ',')} p.p.`,
    };
  }
  if (Math.abs(previous) < 0.005) {
    return {
      pct: null,
      diff,
      direction: diff > 0 ? 'up' : 'down',
      label: 'novo',
    };
  }
  const pct = roundMoney(((current - previous) / Math.abs(previous)) * 100);
  return {
    pct,
    diff,
    direction: pct > 0 ? 'up' : pct < 0 ? 'down' : 'flat',
    label: `${Math.abs(pct).toFixed(1).replace('.', ',')}%`,
  };
}

export interface PersonOption {
  uid: string;
  label: string;
}

export function extractPeopleOptions(
  purchases: PurchaseRecord[],
  incomes: IncomeRecord[]
): PersonOption[] {
  const map = new Map<string, string>();
  for (const p of purchases) {
    if (p.status !== 'active' || !p.addedByUid) continue;
    const label = (p.addedByName || p.addedByEmail || p.addedByUid).trim();
    if (!map.has(p.addedByUid)) map.set(p.addedByUid, label);
  }
  for (const inc of incomes) {
    if (inc.status !== 'active' || !inc.addedByUid) continue;
    const label = (inc.addedByName || inc.addedByEmail || inc.addedByUid).trim();
    if (!map.has(inc.addedByUid)) map.set(inc.addedByUid, label);
  }
  return Array.from(map.entries())
    .map(([uid, label]) => ({ uid, label }))
    .sort((a, b) => a.label.localeCompare(b.label, 'pt-BR'));
}

export function extractStoreOptions(purchases: PurchaseRecord[]): string[] {
  const map = new Map<string, string>();
  for (const p of purchases) {
    if (p.status !== 'active' || !p.storeName.trim()) continue;
    const key = normalizeTextForMatch(p.storeName);
    if (!map.has(key)) map.set(key, p.storeName.trim());
  }
  return Array.from(map.values()).sort((a, b) => a.localeCompare(b, 'pt-BR'));
}

export interface MonthSeriesPoint {
  month: string;
  label: string;
  income: number;
  expense: number;
  balance: number;
}

export function computeLast12MonthsSeries(
  purchases: PurchaseRecord[],
  incomes: IncomeRecord[],
  endMonth: string,
  personUid: string
): MonthSeriesPoint[] {
  const months = getLastNMonths(endMonth, 12);
  const incMap = new Map<string, number>();
  const expMap = new Map<string, number>();

  for (const inc of incomes) {
    if (inc.status !== 'active') continue;
    if (personUid && inc.addedByUid !== personUid) continue;
    incMap.set(inc.competenceMonth, roundMoney((incMap.get(inc.competenceMonth) || 0) + inc.amount));
  }
  for (const p of purchases) {
    if (p.status !== 'active') continue;
    if (personUid && p.addedByUid !== personUid) continue;
    expMap.set(p.competenceMonth, roundMoney((expMap.get(p.competenceMonth) || 0) + p.totalAmount));
  }

  return months.map((month) => {
    const income = incMap.get(month) || 0;
    const expense = expMap.get(month) || 0;
    return {
      month,
      label: formatMonthLabel(month),
      income,
      expense,
      balance: roundMoney(income - expense),
    };
  });
}

export interface CategorySummaryRow {
  categoryId: string;
  name: string;
  total: number;
  limit: number;
  pctOfLimit: number;
  pctOfExpense: number;
  itemsCount: number;
  status: 'no_limit' | 'ok' | 'warn' | 'over';
  isDefault: boolean;
  active: boolean;
}

export function computeCategorySummaries(
  monthItems: PurchaseItemRecord[],
  categories: CategoryRecord[],
  includeZeroCategories = false
): CategorySummaryRow[] {
  const catById = new Map<string, CategoryRecord>();
  for (const c of categories) {
    catById.set(c.id, c);
  }

  const agg = new Map<string, { name: string; total: number; count: number }>();
  for (const it of monthItems) {
    const catId = resolveItemCategoryId(it, categories);
    const def = catById.get(catId);
    const cur = agg.get(catId) || {
      name: def?.name || it.category || 'Diversos',
      total: 0,
      count: 0,
    };
    cur.total = roundMoney(cur.total + (it.netItemTotal || 0));
    cur.count += 1;
    agg.set(catId, cur);
  }

  if (includeZeroCategories) {
    for (const c of categories) {
      if (c.active === false) continue;
      if (!agg.has(c.id)) {
        agg.set(c.id, { name: c.name, total: 0, count: 0 });
      }
    }
  }

  const grandTotal = Array.from(agg.values()).reduce((s, r) => s + r.total, 0);

  return Array.from(agg.entries())
    .map(([categoryId, data]) => {
      const def = catById.get(categoryId);
      const limit = Number(def?.monthlyLimit || 0);
      const pctOfLimit = limit > 0 ? roundMoney((data.total / limit) * 100) : 0;
      const pctOfExpense = grandTotal > 0 ? roundMoney((data.total / grandTotal) * 100) : 0;
      let status: CategorySummaryRow['status'] = 'no_limit';
      if (limit > 0) {
        status = pctOfLimit >= 100 ? 'over' : pctOfLimit >= 80 ? 'warn' : 'ok';
      }
      return {
        categoryId,
        name: data.name,
        total: data.total,
        limit,
        pctOfLimit,
        pctOfExpense,
        itemsCount: data.count,
        status,
        isDefault: Boolean(def?.isDefault),
        active: def ? def.active !== false : true,
      };
    })
    .sort((a, b) => b.total - a.total || a.name.localeCompare(b.name, 'pt-BR'));
}

export interface DailyPacePoint {
  day: number;
  actual: number | null;
  ideal: number;
}

export function computeDailyPaceSeries(
  monthPurchases: PurchaseRecord[],
  selectedMonth: string,
  monthlyBudget: number,
  currentSpDateOnly: string
): { points: DailyPacePoint[]; daysInMonth: number; lastActiveDay: number; projectedTotal: number } {
  const daysInMonth = getDaysInMonth(selectedMonth);
  const dailyTotals = new Array<number>(daysInMonth + 1).fill(0);
  let maxPurchaseDay = 0;

  for (const p of monthPurchases) {
    const day = Math.min(daysInMonth, getDayOfMonth(p.issuedAt));
    dailyTotals[day] = roundMoney(dailyTotals[day] + p.totalAmount);
    if (day > maxPurchaseDay) maxPurchaseDay = day;
  }

  const currentYm = currentSpDateOnly.slice(0, 7);
  const todayDay = getDayOfMonth(currentSpDateOnly);
  let lastActiveDay = daysInMonth;
  if (selectedMonth === currentYm) {
    lastActiveDay = Math.max(todayDay, maxPurchaseDay);
  } else if (selectedMonth > currentYm) {
    lastActiveDay = maxPurchaseDay;
  }

  const idealPerDay = monthlyBudget > 0 ? monthlyBudget / daysInMonth : 0;
  let running = 0;
  const points: DailyPacePoint[] = [];
  for (let day = 1; day <= daysInMonth; day++) {
    running = roundMoney(running + dailyTotals[day]);
    points.push({
      day,
      actual: day <= lastActiveDay ? running : null,
      ideal: roundMoney(idealPerDay * day),
    });
  }

  const totalSpentSoFar = points.reduce((acc, pt) => (pt.actual !== null ? pt.actual : acc), 0);
  const projectedTotal =
    selectedMonth === currentYm && todayDay > 0
      ? roundMoney((totalSpentSoFar / todayDay) * daysInMonth)
      : totalSpentSoFar;

  return { points, daysInMonth, lastActiveDay, projectedTotal };
}

export interface ProductPricePoint {
  date: string;
  dateMs: number;
  storeName: string;
  unitNormalizedPrice: number;
  unitPrice: number;
  quantity: number;
  normalizedUnit: string;
}

export interface ProductBenchmark {
  key: string;
  canonicalName: string;
  normalizedUnit: string;
  category: string;
  categoryId: string;
  lastPaid: number;
  lastStore: string;
  lastDate: string;
  bestPrice: number;
  bestStore: string;
  bestDate: string;
  avgPrice: number;
  diffPct: number;
  diffAmount: number;
  occurrences: number;
  distinctStores: number;
  isRecurring: boolean;
  paidMoreExpensive: boolean;
  history: ProductPricePoint[];
}

export interface StorePriceRank {
  storeName: string;
  winsCount: number;
  productsCovered: number;
  priceIndex: number; // 100 = average across all stores
}

export interface PriceIntelligenceSummary {
  products: ProductBenchmark[];
  monitoredCount: number;
  realizedSavingsMonth: number;
  missedSavingsMonth: number;
  realizedSavingsPrevMonth: number;
  storeRankings: StorePriceRank[];
}

export function computePriceIntelligence(
  allActiveItems: PurchaseItemRecord[],
  categories: CategoryRecord[],
  selectedMonth: string,
  personUid: string,
  storeFilter: string
): PriceIntelligenceSummary {
  const daysInSel = getDaysInMonth(selectedMonth);
  const refEndMs = parseIsoDateMs(`${selectedMonth}-${String(daysInSel).padStart(2, '0')}T23:59:59`);
  const ninetyDaysMs = 90 * 24 * 60 * 60 * 1000;
  const windowStartMs = refEndMs - ninetyDaysMs;
  const prevMonth = shiftMonth(selectedMonth, -1);

  const groupedAll = new Map<string, PurchaseItemRecord[]>();
  const grouped90d = new Map<string, PurchaseItemRecord[]>();

  for (const it of allActiveItems) {
    if (it.status !== 'active') continue;
    const price = Number(it.unitNormalizedPrice || it.unitPrice || 0);
    if (!(price > 0)) continue;
    const key = `${normalizeTextForMatch(it.canonicalName || it.rawName)}|${it.normalizedUnit || 'UN'}`;
    const listAll = groupedAll.get(key) || [];
    listAll.push(it);
    groupedAll.set(key, listAll);

    const ms = parseIsoDateMs(it.purchasedAt);
    if (ms >= windowStartMs && ms <= refEndMs) {
      const list90 = grouped90d.get(key) || [];
      list90.push(it);
      grouped90d.set(key, list90);
    }
  }

  // Savings calculations for selectedMonth and prevMonth (respecting person & optional store filter)
  const calcMonthSavings = (ym: string) => {
    let realized = 0;
    let missed = 0;
    for (const it of allActiveItems) {
      if (it.status !== 'active' || it.competenceMonth !== ym) continue;
      if (personUid && it.addedByUid !== personUid) continue;
      if (storeFilter && normalizeTextForMatch(it.storeName) !== normalizeTextForMatch(storeFilter)) {
        continue;
      }
      const paid = Number(it.unitNormalizedPrice || it.unitPrice || 0);
      if (!(paid > 0)) continue;
      const key = `${normalizeTextForMatch(it.canonicalName || it.rawName)}|${it.normalizedUnit || 'UN'}`;
      const hist = groupedAll.get(key) || [];
      if (hist.length < 2) continue;

      const avg =
        hist.reduce((s, h) => s + Number(h.unitNormalizedPrice || h.unitPrice || 0), 0) /
        hist.length;
      const win = grouped90d.get(key);
      const bestSource = win && win.length > 0 ? win : hist;
      const best = Math.min(
        ...bestSource.map((h) => Number(h.unitNormalizedPrice || h.unitPrice || Infinity))
      );

      const normQty = Math.max(0.001, (Number(it.quantity) || 1) * (Number(it.conversionFactor) || 1));
      if (avg > paid) {
        realized += (avg - paid) * normQty;
      }
      if (paid > best && Number.isFinite(best)) {
        missed += (paid - best) * normQty;
      }
    }
    return { realized: roundMoney(realized), missed: roundMoney(missed) };
  };

  const curSavings = calcMonthSavings(selectedMonth);
  const prevSavings = calcMonthSavings(prevMonth);

  const products: ProductBenchmark[] = [];
  const storeWins = new Map<string, { label: string; wins: number }>();
  const storeRatios = new Map<string, { label: string; ratios: number[] }>();

  for (const [key, listAll] of groupedAll.entries()) {
    const sorted = [...listAll].sort(
      (a, b) => parseIsoDateMs(b.purchasedAt) - parseIsoDateMs(a.purchasedAt)
    );
    const latest = sorted[0];
    const windowList = grouped90d.get(key);
    const benchList = windowList && windowList.length > 0 ? windowList : sorted;

    let bestItem = benchList[0];
    let bestPrice = Number(bestItem.unitNormalizedPrice || bestItem.unitPrice || 0);
    for (const candidate of benchList) {
      const p = Number(candidate.unitNormalizedPrice || candidate.unitPrice || 0);
      if (p > 0 && p < bestPrice) {
        bestPrice = p;
        bestItem = candidate;
      }
    }

    const avgPrice = roundMoney(
      sorted.reduce((s, h) => s + Number(h.unitNormalizedPrice || h.unitPrice || 0), 0) /
        sorted.length
    );
    const lastPaid = Number(latest.unitNormalizedPrice || latest.unitPrice || 0);
    const diffAmount = roundMoney(lastPaid - bestPrice);
    const diffPct = bestPrice > 0 ? roundMoney(((lastPaid - bestPrice) / bestPrice) * 100) : 0;

    const storeSet = new Set(sorted.map((s) => normalizeTextForMatch(s.storeName)));
    const history: ProductPricePoint[] = [...sorted]
      .reverse()
      .slice(-50)
      .map((h) => ({
        date: h.purchasedAt,
        dateMs: parseIsoDateMs(h.purchasedAt),
        storeName: h.storeName,
        unitNormalizedPrice: Number(h.unitNormalizedPrice || h.unitPrice || 0),
        unitPrice: Number(h.unitPrice || 0),
        quantity: Number(h.quantity || 1),
        normalizedUnit: h.normalizedUnit || 'UN',
      }));

    if (storeFilter) {
      const target = normalizeTextForMatch(storeFilter);
      if (!sorted.some((s) => normalizeTextForMatch(s.storeName) === target)) {
        continue;
      }
    }

    products.push({
      key,
      canonicalName: latest.canonicalName || latest.rawName,
      normalizedUnit: latest.normalizedUnit || 'UN',
      category: latest.category || 'Diversos',
      categoryId: resolveItemCategoryId(latest, categories),
      lastPaid: roundMoney(lastPaid),
      lastStore: latest.storeName,
      lastDate: latest.purchasedAt,
      bestPrice: roundMoney(bestPrice),
      bestStore: bestItem.storeName,
      bestDate: bestItem.purchasedAt,
      avgPrice,
      diffPct,
      diffAmount,
      occurrences: sorted.length,
      distinctStores: storeSet.size,
      isRecurring: sorted.length >= 2,
      paidMoreExpensive: diffPct > 0.5 && sorted.length >= 2,
      history,
    });

    // Store rankings only count products with >= 2 prices so single-store monopolies don't skew index
    if (sorted.length >= 2 && avgPrice > 0) {
      const winKey = normalizeTextForMatch(bestItem.storeName);
      const curWin = storeWins.get(winKey) || { label: bestItem.storeName, wins: 0 };
      curWin.wins += 1;
      storeWins.set(winKey, curWin);

      const perStore = new Map<string, { label: string; prices: number[] }>();
      for (const h of benchList) {
        const sk = normalizeTextForMatch(h.storeName);
        const entry = perStore.get(sk) || { label: h.storeName, prices: [] };
        entry.prices.push(Number(h.unitNormalizedPrice || h.unitPrice || 0));
        perStore.set(sk, entry);
      }
      for (const [sk, entry] of perStore.entries()) {
        const storeMean = entry.prices.reduce((a, b) => a + b, 0) / entry.prices.length;
        const ratio = (storeMean / avgPrice) * 100;
        const rEntry = storeRatios.get(sk) || { label: entry.label, ratios: [] };
        rEntry.ratios.push(ratio);
        storeRatios.set(sk, rEntry);
      }
    }
  }

  products.sort((a, b) => b.diffPct - a.diffPct || b.occurrences - a.occurrences);

  const allStoreKeys = new Set([...storeWins.keys(), ...storeRatios.keys()]);
  const storeRankings: StorePriceRank[] = Array.from(allStoreKeys)
    .map((sk) => {
      const w = storeWins.get(sk);
      const r = storeRatios.get(sk);
      const idx =
        r && r.ratios.length > 0
          ? roundMoney(r.ratios.reduce((a, b) => a + b, 0) / r.ratios.length)
          : 100;
      return {
        storeName: w?.label || r?.label || sk,
        winsCount: w?.wins || 0,
        productsCovered: r?.ratios.length || 0,
        priceIndex: idx,
      };
    })
    .sort((a, b) => b.winsCount - a.winsCount || a.priceIndex - b.priceIndex);

  return {
    products,
    monitoredCount: products.filter((p) => p.occurrences >= 2).length,
    realizedSavingsMonth: curSavings.realized,
    missedSavingsMonth: curSavings.missed,
    realizedSavingsPrevMonth: prevSavings.realized,
    storeRankings,
  };
}

export interface DashboardAlert {
  id: string;
  severity: 'danger' | 'warning' | 'info';
  title: string;
  detail: string;
  actionTab?: 'categories' | 'purchases' | 'prices';
  categoryId?: string;
}

export function computeDashboardAlerts(
  categorySummaries: CategorySummaryRow[],
  monthPurchases: PurchaseRecord[],
  priceSummary: PriceIntelligenceSummary,
  totalExpenses: number,
  monthlyBudget: number
): DashboardAlert[] {
  const alerts: DashboardAlert[] = [];

  if (monthlyBudget > 0) {
    const pct = roundMoney((totalExpenses / monthlyBudget) * 100);
    if (pct >= 100) {
      alerts.push({
        id: 'global_over',
        severity: 'danger',
        title: `Orçamento global em ${pct.toFixed(0)}%`,
        detail: `Despesas ultrapassaram o limite mensal de R$ ${monthlyBudget.toFixed(2).replace('.', ',')}.`,
        actionTab: 'categories',
      });
    } else if (pct >= 80) {
      alerts.push({
        id: 'global_warn',
        severity: 'warning',
        title: `Orçamento global em ${pct.toFixed(0)}%`,
        detail: 'Ritmo de gastos próximo do teto mensal da família.',
        actionTab: 'categories',
      });
    }
  }

  for (const cat of categorySummaries) {
    if (cat.limit <= 0) continue;
    if (cat.pctOfLimit >= 100) {
      alerts.push({
        id: `cat_over_${cat.categoryId}`,
        severity: 'danger',
        title: `${cat.name} atingiu ${cat.pctOfLimit.toFixed(0)}% do limite`,
        detail: `Gasto de R$ ${cat.total.toFixed(2).replace('.', ',')} (limite R$ ${cat.limit.toFixed(2).replace('.', ',')}).`,
        actionTab: 'categories',
        categoryId: cat.categoryId,
      });
    } else if (cat.pctOfLimit >= 80) {
      alerts.push({
        id: `cat_warn_${cat.categoryId}`,
        severity: 'warning',
        title: `${cat.name} em ${cat.pctOfLimit.toFixed(0)}% do limite`,
        detail: `Restam R$ ${Math.max(0, cat.limit - cat.total).toFixed(2).replace('.', ',')} no mês.`,
        actionTab: 'categories',
        categoryId: cat.categoryId,
      });
    }
  }

  const overpriced = priceSummary.products
    .filter((p) => p.isRecurring && p.diffPct >= 5)
    .slice(0, 3);
  for (const prod of overpriced) {
    alerts.push({
      id: `price_${prod.key}`,
      severity: 'warning',
      title: `${prod.canonicalName} +${prod.diffPct.toFixed(1).replace('.', ',')}% acima do menor preço`,
      detail: `Último pago em ${prod.lastStore}; menor em ${prod.bestStore}.`,
      actionTab: 'prices',
    });
  }

  const dupOverrides = monthPurchases.filter((p) => (p.duplicateOverrideReason || '').trim().length > 0);
  for (const p of dupOverrides.slice(0, 2)) {
    alerts.push({
      id: `dup_${p.id}`,
      severity: 'info',
      title: `Compra com justificativa de duplicidade: ${p.storeName}`,
      detail: p.duplicateOverrideReason,
      actionTab: 'purchases',
    });
  }

  return alerts.slice(0, 8);
}

export interface SmartListStoreGroup {
  storeName: string;
  items: Array<{ canonicalName: string; normalizedUnit: string; price: number }>;
  subtotal: number;
}

export interface SingleStoreEstimate {
  storeName: string;
  coveredCount: number;
  totalCount: number;
  estimatedTotal: number;
  missingNames: string[];
}

export function computeSmartShoppingList(
  selectedKeys: string[],
  products: ProductBenchmark[]
): {
  splitGroups: SmartListStoreGroup[];
  splitTotal: number;
  singleStoreOptions: SingleStoreEstimate[];
} {
  const selected = products.filter((p) => selectedKeys.includes(p.key));
  const groupMap = new Map<string, SmartListStoreGroup>();
  let splitTotal = 0;

  for (const p of selected) {
    const sk = normalizeTextForMatch(p.bestStore);
    const grp = groupMap.get(sk) || { storeName: p.bestStore, items: [], subtotal: 0 };
    grp.items.push({
      canonicalName: p.canonicalName,
      normalizedUnit: p.normalizedUnit,
      price: p.bestPrice,
    });
    grp.subtotal = roundMoney(grp.subtotal + p.bestPrice);
    splitTotal = roundMoney(splitTotal + p.bestPrice);
    groupMap.set(sk, grp);
  }

  const splitGroups = Array.from(groupMap.values()).sort((a, b) => b.subtotal - a.subtotal);

  // Single-store comparison using latest known price per store for each selected product
  const candidateStores = new Map<string, string>();
  for (const p of selected) {
    for (const h of p.history) {
      const sk = normalizeTextForMatch(h.storeName);
      if (!candidateStores.has(sk)) candidateStores.set(sk, h.storeName);
    }
  }

  const singleStoreOptions: SingleStoreEstimate[] = Array.from(candidateStores.entries())
    .map(([sk, label]) => {
      let total = 0;
      let covered = 0;
      const missing: string[] = [];
      for (const p of selected) {
        const storePoints = p.history.filter((h) => normalizeTextForMatch(h.storeName) === sk);
        if (storePoints.length > 0) {
          const latestStorePrice = storePoints[storePoints.length - 1].unitNormalizedPrice;
          total = roundMoney(total + latestStorePrice);
          covered += 1;
        } else {
          missing.push(p.canonicalName);
        }
      }
      return {
        storeName: label,
        coveredCount: covered,
        totalCount: selected.length,
        estimatedTotal: total,
        missingNames: missing,
      };
    })
    .sort((a, b) => b.coveredCount - a.coveredCount || a.estimatedTotal - b.estimatedTotal)
    .slice(0, 6);

  return { splitGroups, splitTotal, singleStoreOptions };
}
