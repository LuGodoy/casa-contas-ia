import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowDownRight,
  ArrowUpDown,
  ArrowUpRight,
  Check,
  ChevronLeft,
  ChevronRight,
  ExternalLink,
  Pencil,
  Plus,
  Search,
  ShoppingCart,
  Store,
  X,
} from 'lucide-react';
import { callMcpTool, formatCurrencyBrl } from '../lib/api.ts';
import {
  computeCategorySummaries,
  computeDailyPaceSeries,
  computeDashboardAlerts,
  computeLast12MonthsSeries,
  computePriceIntelligence,
  computeSmartShoppingList,
  DeltaMetric,
  extractPeopleOptions,
  extractStoreOptions,
  formatBrDate,
  formatBrDateTime,
  formatMonthLabel,
  getLastNMonths,
  getWeekdayIndex,
  getWeekdayLabel,
  parseIsoDateMs,
  ProductBenchmark,
  resolveItemCategoryId,
  shiftMonth,
  computeDelta,
} from '../lib/dashboardMath.ts';
import { getSaoPauloParts, normalizeTextForMatch, roundMoney } from '../shared/fiscal.ts';
import {
  AppConfigRecord,
  CategoryRecord,
  IncomeRecord,
  PurchaseItemRecord,
  PurchaseRecord,
  UserRole,
} from '../shared/types.ts';
import {
  DonutChart,
  DonutSlice,
  MonthlyPaceChart,
  ProductPriceHistoryChart,
  SimpleColumnChart,
  TwelveMonthChart,
} from './DashboardCharts.tsx';

type DashboardTab = 'overview' | 'incomes' | 'purchases' | 'categories' | 'prices';
type IncomeSortKey = 'date' | 'amount' | 'name';

interface DashboardViewProps {
  purchases: PurchaseRecord[];
  items: PurchaseItemRecord[];
  incomes: IncomeRecord[];
  categories: CategoryRecord[];
  config: AppConfigRecord;
  loading: boolean;
  userRole?: UserRole;
  onGoToEntry: (tab?: 'qr' | 'income') => void;
  onDataChanged?: (message: string) => void;
}

const TAB_OPTIONS: Array<{ id: DashboardTab; label: string }> = [
  { id: 'overview', label: 'Visão geral' },
  { id: 'incomes', label: 'Receitas' },
  { id: 'purchases', label: 'Compras' },
  { id: 'categories', label: 'Categorias' },
  { id: 'prices', label: 'Onde comprar' },
];

const DeltaText: React.FC<{
  delta: DeltaMetric;
  invert?: boolean;
  suffix?: string;
}> = ({ delta, invert = false, suffix = 'vs mês ant.' }) => {
  if (delta.direction === 'flat') {
    return (
      <p className="text-[11px] font-mono tabular-nums text-slate-400 mt-1">
        0,0% <span className="font-sans">{suffix}</span>
      </p>
    );
  }
  const isUp = delta.direction === 'up';
  const isPositiveOutcome = invert ? !isUp : isUp;
  const colorClass = isPositiveOutcome ? 'text-emerald-700' : 'text-red-700';
  return (
    <p className={`text-[11px] font-mono tabular-nums mt-1 ${colorClass}`}>
      {isUp ? '▲' : '▼'} {delta.label}{' '}
      <span className="font-sans text-slate-400 font-normal">{suffix}</span>
    </p>
  );
};

export const DashboardView: React.FC<DashboardViewProps> = ({
  purchases,
  items,
  incomes,
  categories,
  config,
  loading,
  onGoToEntry,
  onDataChanged,
}) => {
  const spParts = useMemo(() => getSaoPauloParts(), []);
  const currentDateOnly = spParts.isoLocal.slice(0, 10);

  const [selectedMonth, setSelectedMonth] = useState<string>(spParts.competenceMonth);
  const [selectedPerson, setSelectedPerson] = useState<string>('');
  const [selectedStore, setSelectedStore] = useState<string>('');
  const [activeTab, setActiveTab] = useState<DashboardTab>('overview');

  // Incomes tab state
  const [incomeSearch, setIncomeSearch] = useState('');
  const [incomeSortKey, setIncomeSortKey] = useState<IncomeSortKey>('date');
  const [incomeSortAsc, setIncomeSortAsc] = useState(false);

  // Purchases tab state
  const [purchaseSearch, setPurchaseSearch] = useState('');
  const [purchaseBarMode, setPurchaseBarMode] = useState<'weekday' | 'store'>('weekday');
  const [detailPurchaseId, setDetailPurchaseId] = useState<string | null>(null);
  const [savingItemId, setSavingItemId] = useState<string | null>(null);
  const [inlineError, setInlineError] = useState<string>('');

  // Categories tab state
  const [selectedCategoryId, setSelectedCategoryId] = useState<string | null>(null);
  const [editingLimitCatId, setEditingLimitCatId] = useState<string | null>(null);
  const [editingLimitValue, setEditingLimitValue] = useState<string>('');
  const [savingLimitCatId, setSavingLimitCatId] = useState<string | null>(null);

  // Prices ("Onde comprar") tab state
  const [priceSearch, setPriceSearch] = useState('');
  const [priceCategoryFilter, setPriceCategoryFilter] = useState('');
  const [onlyRecurring, setOnlyRecurring] = useState(false);
  const [onlyWithSavings, setOnlyWithSavings] = useState(false);
  const [selectedProductKey, setSelectedProductKey] = useState<string | null>(null);
  const [smartListKeys, setSmartListKeys] = useState<string[]>([]);
  const [smartListMode, setSmartListMode] = useState<'split' | 'single'>('split');

  // Quick lowest-price item search (visible across dashboard)
  const [quickPriceQuery, setQuickPriceQuery] = useState('');
  const [quickPriceWindow, setQuickPriceWindow] = useState<'all' | '90d'>('all');

  const prevMonth = useMemo(() => shiftMonth(selectedMonth, -1), [selectedMonth]);

  const activePurchases = useMemo(
    () => purchases.filter((p) => p.status === 'active'),
    [purchases]
  );
  const activeItems = useMemo(
    () => items.filter((it) => it.status === 'active'),
    [items]
  );
  const activeIncomes = useMemo(
    () => incomes.filter((inc) => inc.status === 'active'),
    [incomes]
  );

  const peopleOptions = useMemo(
    () => extractPeopleOptions(activePurchases, activeIncomes),
    [activePurchases, activeIncomes]
  );
  const storeOptions = useMemo(
    () => extractStoreOptions(activePurchases),
    [activePurchases]
  );

  const matchesStore = (name: string) =>
    !selectedStore || normalizeTextForMatch(name) === normalizeTextForMatch(selectedStore);

  // Current & previous month filtered records
  const monthPurchases = useMemo(
    () =>
      activePurchases.filter(
        (p) =>
          p.competenceMonth === selectedMonth &&
          (!selectedPerson || p.addedByUid === selectedPerson) &&
          matchesStore(p.storeName)
      ),
    [activePurchases, selectedMonth, selectedPerson, selectedStore]
  );

  const prevMonthPurchases = useMemo(
    () =>
      activePurchases.filter(
        (p) =>
          p.competenceMonth === prevMonth &&
          (!selectedPerson || p.addedByUid === selectedPerson) &&
          matchesStore(p.storeName)
      ),
    [activePurchases, prevMonth, selectedPerson, selectedStore]
  );

  const monthItems = useMemo(
    () =>
      activeItems.filter(
        (it) =>
          it.competenceMonth === selectedMonth &&
          (!selectedPerson || it.addedByUid === selectedPerson) &&
          matchesStore(it.storeName)
      ),
    [activeItems, selectedMonth, selectedPerson, selectedStore]
  );

  const monthIncomes = useMemo(
    () =>
      activeIncomes.filter(
        (inc) =>
          inc.competenceMonth === selectedMonth &&
          (!selectedPerson || inc.addedByUid === selectedPerson)
      ),
    [activeIncomes, selectedMonth, selectedPerson]
  );

  const prevMonthIncomes = useMemo(
    () =>
      activeIncomes.filter(
        (inc) =>
          inc.competenceMonth === prevMonth &&
          (!selectedPerson || inc.addedByUid === selectedPerson)
      ),
    [activeIncomes, prevMonth, selectedPerson]
  );

  // Core KPIs
  const totalIncomes = useMemo(
    () => roundMoney(monthIncomes.reduce((s, r) => s + r.amount, 0)),
    [monthIncomes]
  );
  const prevTotalIncomes = useMemo(
    () => roundMoney(prevMonthIncomes.reduce((s, r) => s + r.amount, 0)),
    [prevMonthIncomes]
  );

  const totalExpenses = useMemo(
    () => roundMoney(monthPurchases.reduce((s, p) => s + p.totalAmount, 0)),
    [monthPurchases]
  );
  const prevTotalExpenses = useMemo(
    () => roundMoney(prevMonthPurchases.reduce((s, p) => s + p.totalAmount, 0)),
    [prevMonthPurchases]
  );

  const balance = roundMoney(totalIncomes - totalExpenses);
  const prevBalance = roundMoney(prevTotalIncomes - prevTotalExpenses);

  const savingsRate = totalIncomes > 0 ? roundMoney(((totalIncomes - totalExpenses) / totalIncomes) * 100) : 0;
  const prevSavingsRate =
    prevTotalIncomes > 0
      ? roundMoney(((prevTotalIncomes - prevTotalExpenses) / prevTotalIncomes) * 100)
      : 0;

  const monthlyBudget = Number(config.monthlyBudget || 0);
  const budgetUsedPct = monthlyBudget > 0 ? roundMoney((totalExpenses / monthlyBudget) * 100) : 0;
  const prevBudgetUsedPct =
    monthlyBudget > 0 ? roundMoney((prevTotalExpenses / monthlyBudget) * 100) : 0;

  // Series & analytics
  const twelveMonthSeries = useMemo(
    () => computeLast12MonthsSeries(activePurchases, activeIncomes, selectedMonth, selectedPerson),
    [activePurchases, activeIncomes, selectedMonth, selectedPerson]
  );

  const categorySummaries = useMemo(
    () => computeCategorySummaries(monthItems, categories, false),
    [monthItems, categories]
  );

  const allCategorySummaries = useMemo(
    () => computeCategorySummaries(monthItems, categories, true),
    [monthItems, categories]
  );

  const categoryDonutSlices = useMemo<DonutSlice[]>(() => {
    const positive = categorySummaries.filter((c) => c.total > 0);
    if (positive.length <= 6) {
      return positive.map((c) => ({
        id: c.categoryId,
        label: c.name,
        value: c.total,
        clickable: true,
      }));
    }
    const top6 = positive.slice(0, 6).map((c) => ({
      id: c.categoryId,
      label: c.name,
      value: c.total,
      clickable: true,
    }));
    const othersVal = roundMoney(positive.slice(6).reduce((s, c) => s + c.total, 0));
    if (othersVal > 0) {
      top6.push({ id: '__others__', label: 'Outras', value: othersVal, clickable: true });
    }
    return top6;
  }, [categorySummaries]);

  const dailyPace = useMemo(
    () => computeDailyPaceSeries(monthPurchases, selectedMonth, monthlyBudget, currentDateOnly),
    [monthPurchases, selectedMonth, monthlyBudget, currentDateOnly]
  );

  const priceSummary = useMemo(
    () =>
      computePriceIntelligence(
        activeItems,
        categories,
        selectedMonth,
        selectedPerson,
        selectedStore
      ),
    [activeItems, categories, selectedMonth, selectedPerson, selectedStore]
  );

  const alerts = useMemo(
    () =>
      computeDashboardAlerts(
        allCategorySummaries,
        monthPurchases,
        priceSummary,
        totalExpenses,
        monthlyBudget
      ),
    [allCategorySummaries, monthPurchases, priceSummary, totalExpenses, monthlyBudget]
  );

  // Latest 8 combined movements (purchases + incomes) for selectedMonth
  const latestMovements = useMemo(() => {
    type Mov = {
      id: string;
      kind: 'purchase' | 'income';
      title: string;
      subtitle: string;
      date: string;
      dateMs: number;
      amount: number;
      author: string;
      purchaseId?: string;
    };
    const list: Mov[] = [];
    for (const p of monthPurchases) {
      list.push({
        id: `p_${p.id}`,
        kind: 'purchase',
        title: p.storeName || 'Estabelecimento',
        subtitle: `${p.itemsCount} ${p.itemsCount === 1 ? 'item' : 'itens'} · ${p.paymentMethod || 'Pagamento'}`,
        date: p.issuedAt,
        dateMs: parseIsoDateMs(p.issuedAt),
        amount: -p.totalAmount,
        author: p.addedByName || p.addedByEmail || '',
        purchaseId: p.id,
      });
    }
    for (const inc of monthIncomes) {
      list.push({
        id: `i_${inc.id}`,
        kind: 'income',
        title: inc.name || 'Receita',
        subtitle: inc.paymentMethod || 'Recebimento',
        date: inc.receivedAt,
        dateMs: parseIsoDateMs(inc.receivedAt),
        amount: inc.amount,
        author: inc.addedByName || inc.addedByEmail || '',
      });
    }
    return list.sort((a, b) => b.dateMs - a.dateMs).slice(0, 8);
  }, [monthPurchases, monthIncomes]);

  // Tab 2: Incomes breakdown & filtered list
  const largestIncome = useMemo(
    () => monthIncomes.reduce((m, r) => (r.amount > m ? r.amount : m), 0),
    [monthIncomes]
  );

  const incomesByMethod = useMemo(() => {
    const map = new Map<string, { value: number; count: number }>();
    for (const r of monthIncomes) {
      const key = (r.paymentMethod || 'Não informado').trim();
      const cur = map.get(key) || { value: 0, count: 0 };
      cur.value = roundMoney(cur.value + r.amount);
      cur.count += 1;
      map.set(key, cur);
    }
    return Array.from(map.entries())
      .map(([label, d]) => ({
        label,
        value: d.value,
        subtitle: `${d.count} ${d.count === 1 ? 'lançamento' : 'lançamentos'}`,
      }))
      .sort((a, b) => b.value - a.value);
  }, [monthIncomes]);

  const filteredIncomes = useMemo(() => {
    const q = normalizeTextForMatch(incomeSearch);
    const list = q
      ? monthIncomes.filter(
          (r) =>
            normalizeTextForMatch(r.name).includes(q) ||
            normalizeTextForMatch(r.paymentMethod).includes(q) ||
            normalizeTextForMatch(r.notes || '').includes(q)
        )
      : [...monthIncomes];

    list.sort((a, b) => {
      let cmp = 0;
      if (incomeSortKey === 'date') {
        cmp = parseIsoDateMs(a.receivedAt) - parseIsoDateMs(b.receivedAt);
      } else if (incomeSortKey === 'amount') {
        cmp = a.amount - b.amount;
      } else {
        cmp = a.name.localeCompare(b.name, 'pt-BR');
      }
      return incomeSortAsc ? cmp : -cmp;
    });
    return list;
  }, [monthIncomes, incomeSearch, incomeSortKey, incomeSortAsc]);

  // Tab 3: Purchases breakdown & drawer
  const purchaseStats = useMemo(() => {
    const count = monthPurchases.length;
    const avgTicket = count > 0 ? roundMoney(totalExpenses / count) : 0;
    const globalDisc = monthPurchases.reduce((s, p) => s + Number(p.receiptGlobalDiscount || 0), 0);
    const itemDisc = monthItems.reduce((s, it) => s + Number(it.itemDiscount || 0), 0);
    const totalDiscounts = roundMoney(globalDisc + itemDisc);
    const totalTaxes = roundMoney(
      monthPurchases.reduce((s, p) => s + Number(p.estimatedTaxesTotal || 0), 0)
    );
    return { count, avgTicket, totalDiscounts, totalTaxes };
  }, [monthPurchases, monthItems, totalExpenses]);

  const purchasesByPayment = useMemo<DonutSlice[]>(() => {
    const map = new Map<string, number>();
    for (const p of monthPurchases) {
      const key = (p.paymentMethod || 'Não informado').trim();
      map.set(key, roundMoney((map.get(key) || 0) + p.totalAmount));
    }
    return Array.from(map.entries())
      .map(([label, value]) => ({ id: label, label, value, clickable: false }))
      .sort((a, b) => b.value - a.value);
  }, [monthPurchases]);

  const purchasesByWeekday = useMemo(() => {
    const totals = new Array<number>(7).fill(0);
    const counts = new Array<number>(7).fill(0);
    for (const p of monthPurchases) {
      const idx = getWeekdayIndex(p.issuedAt);
      totals[idx] = roundMoney(totals[idx] + p.totalAmount);
      counts[idx] += 1;
    }
    // Order Mon..Sun for Brazilian reading
    const order = [1, 2, 3, 4, 5, 6, 0];
    return order.map((idx) => ({
      label: getWeekdayLabel(idx),
      value: totals[idx],
      subtitle: counts[idx] > 0 ? `${counts[idx]}x` : undefined,
    }));
  }, [monthPurchases]);

  const purchasesByStore = useMemo(() => {
    const map = new Map<string, { label: string; value: number; count: number }>();
    for (const p of monthPurchases) {
      const key = normalizeTextForMatch(p.storeName || 'Outros');
      const cur = map.get(key) || { label: p.storeName || 'Outros', value: 0, count: 0 };
      cur.value = roundMoney(cur.value + p.totalAmount);
      cur.count += 1;
      map.set(key, cur);
    }
    return Array.from(map.values())
      .sort((a, b) => b.value - a.value)
      .slice(0, 8)
      .map((s) => ({
        label: s.label,
        value: s.value,
        subtitle: `${s.count} ${s.count === 1 ? 'compra' : 'compras'}`,
      }));
  }, [monthPurchases]);

  const filteredPurchases = useMemo(() => {
    const q = normalizeTextForMatch(purchaseSearch);
    const list = q
      ? monthPurchases.filter(
          (p) =>
            normalizeTextForMatch(p.storeName).includes(q) ||
            normalizeTextForMatch(p.city || '').includes(q) ||
            normalizeTextForMatch(p.paymentMethod || '').includes(q) ||
            normalizeTextForMatch(p.addedByName || '').includes(q)
        )
      : [...monthPurchases];
    return list.sort((a, b) => parseIsoDateMs(b.issuedAt) - parseIsoDateMs(a.issuedAt));
  }, [monthPurchases, purchaseSearch]);

  const detailPurchase = useMemo(
    () => (detailPurchaseId ? activePurchases.find((p) => p.id === detailPurchaseId) || null : null),
    [detailPurchaseId, activePurchases]
  );

  const detailPurchaseItems = useMemo(
    () => (detailPurchase ? activeItems.filter((it) => it.purchaseId === detailPurchase.id) : []),
    [detailPurchase, activeItems]
  );

  // Tab 4: Categories inconsistency check & selected category detail
  const sumMonthNetItems = useMemo(
    () => roundMoney(monthItems.reduce((s, it) => s + Number(it.netItemTotal || 0), 0)),
    [monthItems]
  );
  const categoryReconciliationDiff = roundMoney(totalExpenses - sumMonthNetItems);

  const selectedCategoryRow = useMemo(
    () =>
      selectedCategoryId
        ? allCategorySummaries.find((c) => c.categoryId === selectedCategoryId) || null
        : null,
    [selectedCategoryId, allCategorySummaries]
  );

  const selectedCategoryDetail = useMemo(() => {
    if (!selectedCategoryRow) return null;
    const last6 = getLastNMonths(selectedMonth, 6);
    const monthTotals = new Map<string, number>();
    for (const m of last6) monthTotals.set(m, 0);

    for (const it of activeItems) {
      if (selectedPerson && it.addedByUid !== selectedPerson) continue;
      if (!matchesStore(it.storeName)) continue;
      if (!monthTotals.has(it.competenceMonth)) continue;
      if (resolveItemCategoryId(it, categories) !== selectedCategoryRow.categoryId) continue;
      monthTotals.set(
        it.competenceMonth,
        roundMoney((monthTotals.get(it.competenceMonth) || 0) + Number(it.netItemTotal || 0))
      );
    }

    const evolution6m = last6.map((m) => ({
      label: formatMonthLabel(m),
      value: monthTotals.get(m) || 0,
    }));

    const catMonthItems = monthItems.filter(
      (it) => resolveItemCategoryId(it, categories) === selectedCategoryRow.categoryId
    );

    const prodMap = new Map<string, { label: string; value: number; count: number }>();
    const storeMap = new Map<string, { label: string; value: number; count: number }>();

    for (const it of catMonthItems) {
      const pName = it.canonicalName || it.rawName;
      const pk = normalizeTextForMatch(pName);
      const pc = prodMap.get(pk) || { label: pName, value: 0, count: 0 };
      pc.value = roundMoney(pc.value + Number(it.netItemTotal || 0));
      pc.count += 1;
      prodMap.set(pk, pc);

      const sName = it.storeName || 'Estabelecimento';
      const sk = normalizeTextForMatch(sName);
      const sc = storeMap.get(sk) || { label: sName, value: 0, count: 0 };
      sc.value = roundMoney(sc.value + Number(it.netItemTotal || 0));
      sc.count += 1;
      storeMap.set(sk, sc);
    }

    const topProducts = Array.from(prodMap.values())
      .sort((a, b) => b.value - a.value)
      .slice(0, 10)
      .map((p) => ({ label: p.label, value: p.value, subtitle: `${p.count}x` }));

    const topStores = Array.from(storeMap.values())
      .sort((a, b) => b.value - a.value)
      .slice(0, 6)
      .map((s) => ({ label: s.label, value: s.value, subtitle: `${s.count} itens` }));

    return { evolution6m, topProducts, topStores };
  }, [selectedCategoryRow, selectedMonth, activeItems, monthItems, categories, selectedPerson, selectedStore]);

  // Tab 5: Price intelligence filtering & smart list
  const filteredProducts = useMemo(() => {
    const q = normalizeTextForMatch(priceSearch);
    return priceSummary.products.filter((p) => {
      if (priceCategoryFilter && p.categoryId !== priceCategoryFilter) return false;
      if (onlyRecurring && !p.isRecurring) return false;
      if (onlyWithSavings && !p.paidMoreExpensive) return false;
      if (
        q &&
        !normalizeTextForMatch(p.canonicalName).includes(q) &&
        !normalizeTextForMatch(p.bestStore).includes(q) &&
        !normalizeTextForMatch(p.lastStore).includes(q)
      ) {
        return false;
      }
      return true;
    });
  }, [priceSummary.products, priceSearch, priceCategoryFilter, onlyRecurring, onlyWithSavings]);

  const selectedProduct: ProductBenchmark | null = useMemo(
    () =>
      selectedProductKey
        ? priceSummary.products.find((p) => p.key === selectedProductKey) || null
        : null,
    [selectedProductKey, priceSummary.products]
  );

  const smartList = useMemo(
    () => computeSmartShoppingList(smartListKeys, priceSummary.products),
    [smartListKeys, priceSummary.products]
  );

  const toggleSmartListKey = (key: string) => {
    setSmartListKeys((prev) =>
      prev.includes(key) ? prev.filter((k) => k !== key) : [...prev, key]
    );
  };

  const quickLowestPrice = useMemo(() => {
    const tokens = normalizeTextForMatch(quickPriceQuery)
      .split(/\s+/)
      .filter((t) => t.length > 0);
    if (tokens.length === 0) {
      return { matches: [], totalAllHistoryItems: 0 };
    }

    const cutoffMs =
      parseIsoDateMs(`${currentDateOnly}T23:59:59`) - 90 * 24 * 60 * 60 * 1000;

    const allMatched: PurchaseItemRecord[] = [];
    for (const it of activeItems) {
      const price = Number(it.unitNormalizedPrice || it.unitPrice || 0);
      if (!(price > 0)) continue;
      const haystack = `${normalizeTextForMatch(it.canonicalName || '')} ${normalizeTextForMatch(
        it.rawName || ''
      )}`;
      if (tokens.every((tok) => haystack.includes(tok))) {
        allMatched.push(it);
      }
    }

    const scoped =
      quickPriceWindow === '90d'
        ? allMatched.filter((it) => parseIsoDateMs(it.purchasedAt) >= cutoffMs)
        : allMatched;

    const groups = new Map<string, PurchaseItemRecord[]>();
    for (const it of scoped) {
      const key = `${normalizeTextForMatch(it.canonicalName || it.rawName)}|${
        it.normalizedUnit || 'UN'
      }`;
      const list = groups.get(key) || [];
      list.push(it);
      groups.set(key, list);
    }

    const benchmarkKeys = new Set(priceSummary.products.map((p) => p.key));

    const matches = Array.from(groups.entries())
      .map(([key, list]) => {
        let best = list[0];
        let bestPrice = Number(best.unitNormalizedPrice || best.unitPrice || 0);
        let bestDateMs = parseIsoDateMs(best.purchasedAt);
        let latest = list[0];
        let latestDateMs = bestDateMs;
        let sum = 0;
        const storeSet = new Set<string>();

        for (const candidate of list) {
          const p = Number(candidate.unitNormalizedPrice || candidate.unitPrice || 0);
          const ms = parseIsoDateMs(candidate.purchasedAt);
          sum += p;
          storeSet.add(normalizeTextForMatch(candidate.storeName || ''));
          if (p < bestPrice - 0.0001 || (Math.abs(p - bestPrice) <= 0.0001 && ms > bestDateMs)) {
            best = candidate;
            bestPrice = p;
            bestDateMs = ms;
          }
          if (ms > latestDateMs) {
            latest = candidate;
            latestDateMs = ms;
          }
        }

        const avgPrice = roundMoney(sum / list.length);
        const lastPaid = roundMoney(Number(latest.unitNormalizedPrice || latest.unitPrice || 0));

        return {
          key,
          canonicalName: best.canonicalName || best.rawName,
          bestRawName: best.rawName,
          category: best.category || 'Diversos',
          normalizedUnit: best.normalizedUnit || 'UN',
          bestPrice: roundMoney(bestPrice),
          bestUnitPrice: roundMoney(Number(best.unitPrice || bestPrice)),
          bestRawUnit: best.rawUnit || best.normalizedUnit || 'UN',
          bestStore: best.storeName || 'Estabelecimento',
          bestCity: best.city || '',
          bestDate: best.purchasedAt,
          bestPurchaseId: best.purchaseId,
          lastPaid,
          lastStore: latest.storeName || 'Estabelecimento',
          avgPrice,
          occurrences: list.length,
          distinctStores: storeSet.size,
          hasBenchmark: benchmarkKeys.has(key),
        };
      })
      .sort((a, b) => a.bestPrice - b.bestPrice || b.occurrences - a.occurrences);

    return { matches, totalAllHistoryItems: allMatched.length };
  }, [quickPriceQuery, quickPriceWindow, activeItems, currentDateOnly, priceSummary.products]);

  // Inline MCP mutations
  const handleInlineItemCategoryChange = async (item: PurchaseItemRecord, newCategory: string) => {
    if (!newCategory || newCategory === item.category) return;
    setInlineError('');
    setSavingItemId(item.id);
    try {
      await callMcpTool('atualizar_item', {
        itemId: item.id,
        category: newCategory,
      });
      onDataChanged?.(`Categoria de "${item.canonicalName || item.rawName}" atualizada para ${newCategory}.`);
    } catch (err) {
      setInlineError(err instanceof Error ? err.message : 'Erro ao atualizar categoria do item.');
    } finally {
      setSavingItemId(null);
    }
  };

  const handleSaveCategoryLimit = async (cat: {
    categoryId: string;
    name: string;
    active: boolean;
  }) => {
    const normalized = editingLimitValue.replace(/\./g, '').replace(',', '.').trim();
    const numeric = normalized === '' ? 0 : Number(normalized);
    if (!Number.isFinite(numeric) || numeric < 0) {
      setInlineError('Informe um limite mensal válido (0 para sem limite).');
      return;
    }
    setInlineError('');
    setSavingLimitCatId(cat.categoryId);
    try {
      await callMcpTool('salvar_categoria', {
        name: cat.name,
        monthlyLimit: roundMoney(numeric),
        active: cat.active,
      });
      setEditingLimitCatId(null);
      onDataChanged?.(
        numeric > 0
          ? `Limite mensal de ${cat.name} salvo em ${formatCurrencyBrl(numeric)}.`
          : `Limite mensal de ${cat.name} removido.`
      );
    } catch (err) {
      setInlineError(err instanceof Error ? err.message : 'Erro ao salvar limite da categoria.');
    } finally {
      setSavingLimitCatId(null);
    }
  };

  const handleToggleIncomeSort = (key: IncomeSortKey) => {
    if (incomeSortKey === key) {
      setIncomeSortAsc((prev) => !prev);
    } else {
      setIncomeSortKey(key);
      setIncomeSortAsc(key === 'name');
    }
  };

  const activeCategoryNames = useMemo(
    () =>
      categories
        .filter((c) => c.active !== false)
        .map((c) => c.name)
        .sort((a, b) => a.localeCompare(b, 'pt-BR')),
    [categories]
  );

  const hasAnyDataInSystem =
    activePurchases.length > 0 || activeIncomes.length > 0 || activeItems.length > 0;
  const hasMonthData = monthPurchases.length > 0 || monthIncomes.length > 0;

  return (
    <div className="max-w-7xl mx-auto space-y-5">
      {/* Sticky global filter header */}
      <header className="sticky top-0 z-20 -mx-4 sm:-mx-6 px-4 sm:px-6 pt-1 pb-3 bg-slate-50/95 backdrop-blur border-b border-slate-200 space-y-3">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
          <div>
            <h1 className="text-xl font-bold text-slate-900 tracking-tight">
              Dashboard Financeiro
            </h1>
            <p className="text-xs text-slate-500">
              Cálculo determinístico sobre lançamentos ativos · {formatMonthLabel(selectedMonth)}
              {selectedPerson &&
                ` · ${peopleOptions.find((p) => p.uid === selectedPerson)?.label || 'Pessoa'}`}
              {selectedStore && ` · ${selectedStore}`}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {/* Month stepper */}
            <div className="inline-flex items-center bg-white border border-slate-300 rounded-lg overflow-hidden">
              <button
                type="button"
                onClick={() => setSelectedMonth((m) => shiftMonth(m, -1))}
                aria-label="Mês anterior"
                className="px-2.5 py-2 text-slate-600 hover:bg-slate-100 cursor-pointer"
              >
                <ChevronLeft className="w-4 h-4" />
              </button>
              <span className="px-3 py-1.5 text-sm font-mono tabular-nums font-semibold text-slate-900 min-w-[92px] text-center">
                {formatMonthLabel(selectedMonth)}
              </span>
              <button
                type="button"
                onClick={() => setSelectedMonth((m) => shiftMonth(m, 1))}
                aria-label="Próximo mês"
                className="px-2.5 py-2 text-slate-600 hover:bg-slate-100 cursor-pointer"
              >
                <ChevronRight className="w-4 h-4" />
              </button>
            </div>

            {/* Person filter */}
            <select
              value={selectedPerson}
              onChange={(e) => setSelectedPerson(e.target.value)}
              aria-label="Filtrar por pessoa"
              className="px-3 py-2 text-xs sm:text-sm bg-white border border-slate-300 rounded-lg text-slate-800 max-w-[170px]"
            >
              <option value="">Todos</option>
              {peopleOptions.map((p) => (
                <option key={p.uid} value={p.uid}>
                  {p.label}
                </option>
              ))}
            </select>

            {/* Store filter */}
            <select
              value={selectedStore}
              onChange={(e) => setSelectedStore(e.target.value)}
              aria-label="Filtrar por loja"
              className="px-3 py-2 text-xs sm:text-sm bg-white border border-slate-300 rounded-lg text-slate-800 max-w-[190px]"
            >
              <option value="">Todas as lojas</option>
              {storeOptions.map((s) => (
                <option key={s} value={s}>
                  {s}
                </option>
              ))}
            </select>

            {(selectedPerson || selectedStore) && (
              <button
                type="button"
                onClick={() => {
                  setSelectedPerson('');
                  setSelectedStore('');
                }}
                className="px-2.5 py-2 text-xs text-slate-600 hover:text-slate-900 underline cursor-pointer"
              >
                Limpar
              </button>
            )}
          </div>
        </div>

        {/* 5-screen segmented navigation */}
        <nav
          className="flex items-center gap-1 overflow-x-auto pb-0.5"
          aria-label="Telas do dashboard"
        >
          {TAB_OPTIONS.map((tab) => {
            const active = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setActiveTab(tab.id)}
                className={`px-3.5 py-1.5 rounded-lg text-xs sm:text-sm font-medium whitespace-nowrap transition-colors cursor-pointer ${
                  active
                    ? 'bg-slate-900 text-white'
                    : 'text-slate-600 hover:text-slate-900 hover:bg-slate-200/70'
                }`}
              >
                {tab.label}
              </button>
            );
          })}
        </nav>
      </header>

      {/* Quick lowest-price item finder */}
      <section
        aria-label="Buscar item com menor preço"
        className="bg-white border border-slate-200 rounded-xl p-3 sm:p-4 space-y-3"
      >
        <div className="flex flex-col sm:flex-row sm:items-center gap-2.5">
          <div className="relative flex-1">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={quickPriceQuery}
              onChange={(e) => setQuickPriceQuery(e.target.value)}
              placeholder="Buscar menor preço de um item (ex: arroz, leite, café)..."
              aria-label="Buscar menor preço de um item"
              className="w-full pl-9 pr-8 py-2 text-xs sm:text-sm bg-slate-50 border border-slate-300 rounded-lg text-slate-900 placeholder:text-slate-400 focus:outline-none focus:bg-white focus:ring-2 focus:ring-emerald-600/30 focus:border-emerald-700"
            />
            {quickPriceQuery && (
              <button
                type="button"
                onClick={() => setQuickPriceQuery('')}
                aria-label="Limpar busca de menor preço"
                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            )}
          </div>

          <div className="inline-flex bg-slate-100 rounded-lg p-0.5 text-xs shrink-0 self-start sm:self-auto">
            <button
              type="button"
              onClick={() => setQuickPriceWindow('all')}
              className={`px-2.5 py-1.5 rounded-md font-medium cursor-pointer ${
                quickPriceWindow === 'all'
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Todo histórico
            </button>
            <button
              type="button"
              onClick={() => setQuickPriceWindow('90d')}
              className={`px-2.5 py-1.5 rounded-md font-medium cursor-pointer ${
                quickPriceWindow === '90d'
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              90 dias
            </button>
          </div>
        </div>

        {quickPriceQuery.trim().length > 0 && (
          <div className="border-t border-slate-100 pt-3 space-y-3">
            {quickLowestPrice.matches.length === 0 ? (
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500 py-1">
                <span>
                  Nenhum item encontrado para &ldquo;{quickPriceQuery.trim()}&rdquo;
                  {quickPriceWindow === '90d' ? ' nos últimos 90 dias.' : '.'}
                </span>
                {quickPriceWindow === '90d' && quickLowestPrice.totalAllHistoryItems > 0 && (
                  <button
                    type="button"
                    onClick={() => setQuickPriceWindow('all')}
                    className="text-emerald-700 hover:underline font-medium cursor-pointer"
                  >
                    Ver {quickLowestPrice.totalAllHistoryItems}{' '}
                    {quickLowestPrice.totalAllHistoryItems === 1 ? 'registro' : 'registros'} no
                    histórico completo
                  </button>
                )}
              </div>
            ) : (
              <>
                {(() => {
                  const winner = quickLowestPrice.matches[0];
                  const inList = smartListKeys.includes(winner.key);
                  const showRawUnit =
                    normalizeTextForMatch(winner.bestRawUnit) !==
                      normalizeTextForMatch(winner.normalizedUnit) ||
                    Math.abs(winner.bestUnitPrice - winner.bestPrice) >= 0.01;
                  return (
                    <div className="bg-emerald-50/70 border border-emerald-200 rounded-lg p-3.5 flex flex-col md:flex-row md:items-center justify-between gap-3">
                      <div className="min-w-0 space-y-1">
                        <p className="text-[11px] font-semibold uppercase tracking-wider text-emerald-800">
                          Menor preço encontrado
                        </p>
                        <p className="text-sm font-bold text-slate-900 truncate">
                          {winner.canonicalName}
                        </p>
                        {winner.bestRawName &&
                          normalizeTextForMatch(winner.bestRawName) !==
                            normalizeTextForMatch(winner.canonicalName) && (
                            <p className="text-[11px] text-slate-500 truncate">
                              Na nota: {winner.bestRawName}
                            </p>
                          )}
                        <p className="text-xs text-slate-700 flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
                          <span className="inline-flex items-center gap-1 font-medium text-slate-900">
                            <Store className="w-3.5 h-3.5 text-emerald-700 shrink-0" />
                            {winner.bestStore}
                          </span>
                          {winner.bestCity && (
                            <span className="text-slate-500">· {winner.bestCity}</span>
                          )}
                          <span className="text-slate-500">
                            · {formatBrDate(winner.bestDate)}
                          </span>
                          <span className="text-slate-500">
                            · Média{' '}
                            <span className="font-mono tabular-nums">
                              {formatCurrencyBrl(winner.avgPrice)}/{winner.normalizedUnit}
                            </span>
                          </span>
                          <span className="text-slate-500">
                            · {winner.occurrences}x em {winner.distinctStores}{' '}
                            {winner.distinctStores === 1 ? 'loja' : 'lojas'}
                          </span>
                        </p>
                      </div>

                      <div className="flex flex-row md:flex-col items-center md:items-end justify-between gap-2 shrink-0">
                        <div className="text-left md:text-right">
                          <p className="text-xl font-bold font-mono tabular-nums text-emerald-800">
                            {formatCurrencyBrl(winner.bestPrice)}
                            <span className="text-xs font-normal text-emerald-700">
                              /{winner.normalizedUnit}
                            </span>
                          </p>
                          {showRawUnit && (
                            <p className="text-[11px] font-mono tabular-nums text-slate-500">
                              {formatCurrencyBrl(winner.bestUnitPrice)}/{winner.bestRawUnit}
                            </p>
                          )}
                        </div>
                        <div className="flex items-center gap-2 text-xs">
                          <button
                            type="button"
                            onClick={() => setDetailPurchaseId(winner.bestPurchaseId)}
                            className="text-slate-700 hover:text-slate-900 underline cursor-pointer"
                          >
                            Ver cupom
                          </button>
                          {winner.hasBenchmark && (
                            <button
                              type="button"
                              onClick={() => {
                                setSelectedProductKey(winner.key);
                                setActiveTab('prices');
                              }}
                              className="text-emerald-800 hover:text-emerald-950 font-medium underline cursor-pointer"
                            >
                              Histórico
                            </button>
                          )}
                          {winner.hasBenchmark && (
                            <button
                              type="button"
                              onClick={() => toggleSmartListKey(winner.key)}
                              className={`px-2.5 py-1 rounded-md border text-[11px] font-medium cursor-pointer ${
                                inList
                                  ? 'bg-emerald-700 text-white border-emerald-700'
                                  : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-50'
                              }`}
                            >
                              {inList ? 'Na lista' : '+ Lista'}
                            </button>
                          )}
                        </div>
                      </div>
                    </div>
                  );
                })()}

                {quickLowestPrice.matches.length > 1 && (
                  <div className="overflow-x-auto">
                    <table className="w-full text-xs">
                      <thead className="text-[11px] uppercase tracking-wider text-slate-400 border-b border-slate-100">
                        <tr>
                          <th className="text-left py-1.5 pr-3 font-medium">
                            Outros itens ({quickLowestPrice.matches.length - 1})
                          </th>
                          <th className="text-right py-1.5 px-2 font-medium">Menor preço</th>
                          <th className="text-left py-1.5 px-2 font-medium">Loja</th>
                          <th className="text-left py-1.5 px-2 font-medium hidden sm:table-cell">
                            Data
                          </th>
                          <th className="text-right py-1.5 px-2 font-medium hidden md:table-cell">
                            Média
                          </th>
                          <th className="text-right py-1.5 pl-2 font-medium">Ações</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {quickLowestPrice.matches.slice(1, 9).map((m) => {
                          const inList = smartListKeys.includes(m.key);
                          return (
                            <tr key={m.key} className="hover:bg-slate-50">
                              <td className="py-2 pr-3">
                                <span className="font-medium text-slate-900">
                                  {m.canonicalName}
                                </span>
                                <span className="text-[11px] text-slate-400 ml-1.5">
                                  {m.category} · {m.occurrences}x
                                </span>
                              </td>
                              <td className="py-2 px-2 text-right font-mono tabular-nums font-semibold text-emerald-700 whitespace-nowrap">
                                {formatCurrencyBrl(m.bestPrice)}/{m.normalizedUnit}
                              </td>
                              <td className="py-2 px-2 text-slate-700 truncate max-w-[160px]">
                                {m.bestStore}
                              </td>
                              <td className="py-2 px-2 font-mono tabular-nums text-slate-500 whitespace-nowrap hidden sm:table-cell">
                                {formatBrDate(m.bestDate)}
                              </td>
                              <td className="py-2 px-2 text-right font-mono tabular-nums text-slate-500 whitespace-nowrap hidden md:table-cell">
                                {formatCurrencyBrl(m.avgPrice)}/{m.normalizedUnit}
                              </td>
                              <td className="py-2 pl-2 text-right whitespace-nowrap space-x-2">
                                <button
                                  type="button"
                                  onClick={() => setDetailPurchaseId(m.bestPurchaseId)}
                                  className="text-slate-600 hover:text-slate-900 underline cursor-pointer"
                                >
                                  Cupom
                                </button>
                                {m.hasBenchmark && (
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setSelectedProductKey(m.key);
                                      setActiveTab('prices');
                                    }}
                                    className="text-emerald-700 hover:text-emerald-900 underline cursor-pointer"
                                  >
                                    Histórico
                                  </button>
                                )}
                                {m.hasBenchmark && (
                                  <button
                                    type="button"
                                    onClick={() => toggleSmartListKey(m.key)}
                                    className="text-slate-600 hover:text-slate-900 cursor-pointer"
                                    title={inList ? 'Remover da lista' : 'Adicionar à lista'}
                                  >
                                    {inList ? '✓' : '+ Lista'}
                                  </button>
                                )}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                    {quickLowestPrice.matches.length > 9 && (
                      <div className="pt-2 text-right">
                        <button
                          type="button"
                          onClick={() => {
                            setPriceSearch(quickPriceQuery.trim());
                            setActiveTab('prices');
                          }}
                          className="text-xs text-emerald-700 hover:underline font-medium cursor-pointer"
                        >
                          Ver todos os {quickLowestPrice.matches.length} itens em Onde comprar →
                        </button>
                      </div>
                    )}
                  </div>
                )}
              </>
            )}
          </div>
        )}
      </section>

      {inlineError && (
        <div className="bg-red-50 border border-red-200 rounded-xl px-4 py-2.5 flex items-center justify-between gap-3 text-xs text-red-900">
          <span className="flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 text-red-700 shrink-0" />
            {inlineError}
          </span>
          <button
            type="button"
            onClick={() => setInlineError('')}
            className="text-red-700 hover:text-red-900 cursor-pointer"
          >
            Fechar
          </button>
        </div>
      )}

      {loading && !hasAnyDataInSystem && (
        <div className="bg-white border border-slate-200 rounded-xl p-10 text-center text-sm text-slate-500">
          Carregando lançamentos...
        </div>
      )}

      {/* ==================== TAB 1: VISÃO GERAL ==================== */}
      {activeTab === 'overview' && (
        <div className="space-y-5">
          {/* 6 KPI cards */}
          <section className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-6 gap-3">
            <div className="bg-white border border-slate-200 rounded-xl p-4">
              <p className="text-[11px] font-medium uppercase tracking-wider text-slate-500">
                Receitas
              </p>
              <p className="text-lg sm:text-xl font-bold font-mono tabular-nums text-emerald-700 mt-1">
                {formatCurrencyBrl(totalIncomes)}
              </p>
              <DeltaText delta={computeDelta(totalIncomes, prevTotalIncomes)} />
            </div>

            <div className="bg-white border border-slate-200 rounded-xl p-4">
              <p className="text-[11px] font-medium uppercase tracking-wider text-slate-500">
                Despesas
              </p>
              <p className="text-lg sm:text-xl font-bold font-mono tabular-nums text-slate-900 mt-1">
                {formatCurrencyBrl(totalExpenses)}
              </p>
              <DeltaText delta={computeDelta(totalExpenses, prevTotalExpenses)} invert />
            </div>

            <div className="bg-white border border-slate-200 rounded-xl p-4">
              <p className="text-[11px] font-medium uppercase tracking-wider text-slate-500">
                Saldo do mês
              </p>
              <p
                className={`text-lg sm:text-xl font-bold font-mono tabular-nums mt-1 ${
                  balance >= 0 ? 'text-emerald-700' : 'text-red-700'
                }`}
              >
                {formatCurrencyBrl(balance)}
              </p>
              <DeltaText delta={computeDelta(balance, prevBalance)} />
            </div>

            <div className="bg-white border border-slate-200 rounded-xl p-4">
              <p className="text-[11px] font-medium uppercase tracking-wider text-slate-500">
                Poupança
              </p>
              <p
                className={`text-lg sm:text-xl font-bold font-mono tabular-nums mt-1 ${
                  totalIncomes === 0
                    ? 'text-slate-400'
                    : savingsRate >= 0
                    ? 'text-emerald-700'
                    : 'text-red-700'
                }`}
              >
                {totalIncomes > 0 ? `${savingsRate.toFixed(1).replace('.', ',')}%` : '—'}
              </p>
              <DeltaText delta={computeDelta(savingsRate, prevSavingsRate, true)} />
            </div>

            <div className="bg-white border border-slate-200 rounded-xl p-4">
              <p className="text-[11px] font-medium uppercase tracking-wider text-slate-500">
                Orçamento usado
              </p>
              <p
                className={`text-lg sm:text-xl font-bold font-mono tabular-nums mt-1 ${
                  monthlyBudget <= 0
                    ? 'text-slate-400'
                    : budgetUsedPct >= 100
                    ? 'text-red-700'
                    : budgetUsedPct >= 80
                    ? 'text-amber-700'
                    : 'text-emerald-700'
                }`}
              >
                {monthlyBudget > 0 ? `${budgetUsedPct.toFixed(0)}%` : 'Sem teto'}
              </p>
              {monthlyBudget > 0 ? (
                <DeltaText delta={computeDelta(budgetUsedPct, prevBudgetUsedPct, true)} invert />
              ) : (
                <p className="text-[11px] text-slate-400 mt-1">Defina em Admin</p>
              )}
            </div>

            <div className="bg-white border border-slate-200 rounded-xl p-4">
              <p className="text-[11px] font-medium uppercase tracking-wider text-slate-500">
                Economia pesquisa
              </p>
              <p className="text-lg sm:text-xl font-bold font-mono tabular-nums text-emerald-700 mt-1">
                {formatCurrencyBrl(priceSummary.realizedSavingsMonth)}
              </p>
              <DeltaText
                delta={computeDelta(
                  priceSummary.realizedSavingsMonth,
                  priceSummary.realizedSavingsPrevMonth
                )}
              />
            </div>
          </section>

          {!hasMonthData && !loading && (
            <div className="bg-white border border-slate-200 rounded-xl p-8 text-center space-y-3">
              <p className="text-sm font-medium text-slate-700">
                Nenhum lançamento ativo em {formatMonthLabel(selectedMonth)}.
              </p>
              <p className="text-xs text-slate-500">
                Troque o mês acima ou registre uma nova compra ou receita.
              </p>
              <div className="flex items-center justify-center gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => onGoToEntry('qr')}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-medium cursor-pointer"
                >
                  <Plus className="w-3.5 h-3.5" />
                  Adicionar compra
                </button>
                <button
                  type="button"
                  onClick={() => onGoToEntry('income')}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-white border border-slate-300 hover:bg-slate-50 text-slate-800 text-xs font-medium cursor-pointer"
                >
                  <Plus className="w-3.5 h-3.5" />
                  Nova receita
                </button>
              </div>
            </div>
          )}

          {/* 12-month chart */}
          <section className="bg-white border border-slate-200 rounded-xl p-5 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-sm font-semibold text-slate-900">
                Receitas, despesas e saldo — últimos 12 meses
              </h2>
              <span className="text-xs text-slate-400 font-mono tabular-nums">
                {twelveMonthSeries[0]?.label} – {twelveMonthSeries[twelveMonthSeries.length - 1]?.label}
              </span>
            </div>
            <TwelveMonthChart data={twelveMonthSeries} />
          </section>

          {/* Donut + Daily burn-rate pace */}
          <section className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <h2 className="text-sm font-semibold text-slate-900">
                  Despesas por categoria
                </h2>
                <span className="text-xs text-slate-400">Clique para detalhar</span>
              </div>
              <DonutChart
                slices={categoryDonutSlices}
                centerLabel="Itens do mês"
                onSliceClick={(slice) => {
                  setSelectedCategoryId(slice.id === '__others__' ? null : slice.id);
                  setActiveTab('categories');
                }}
              />
            </div>

            <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <h2 className="text-sm font-semibold text-slate-900">
                  Ritmo de gasto no mês
                </h2>
                <span className="text-xs text-slate-400 font-mono tabular-nums">
                  {monthlyBudget > 0 ? `Teto ${formatCurrencyBrl(monthlyBudget)}` : 'Sem teto global'}
                </span>
              </div>
              <MonthlyPaceChart
                points={dailyPace.points}
                monthlyBudget={monthlyBudget}
                projectedTotal={dailyPace.projectedTotal}
              />
            </div>
          </section>

          {/* Alerts + Latest 8 transactions */}
          <section className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-3">
              <h2 className="text-sm font-semibold text-slate-900">Alertas do mês</h2>
              {alerts.length === 0 ? (
                <p className="text-xs text-slate-500 py-6 text-center">
                  Nenhum alerta ativo para os filtros selecionados.
                </p>
              ) : (
                <ul className="divide-y divide-slate-100">
                  {alerts.map((al) => {
                    const titleColor =
                      al.severity === 'danger'
                        ? 'text-red-800'
                        : al.severity === 'warning'
                        ? 'text-amber-800'
                        : 'text-slate-800';
                    const tagText =
                      al.severity === 'danger'
                        ? 'Crítico'
                        : al.severity === 'warning'
                        ? 'Atenção'
                        : 'Info';
                    return (
                      <li key={al.id} className="py-2.5 first:pt-0 last:pb-0">
                        <button
                          type="button"
                          onClick={() => {
                            if (al.categoryId) setSelectedCategoryId(al.categoryId);
                            if (al.actionTab) setActiveTab(al.actionTab);
                          }}
                          className="w-full text-left hover:bg-slate-50 rounded-lg px-2 py-1 -mx-2 transition-colors cursor-pointer"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className={`text-xs font-semibold ${titleColor}`}>
                              {al.title}
                            </span>
                            <span className={`text-[11px] font-medium shrink-0 ${titleColor}`}>
                              {tagText}
                            </span>
                          </div>
                          <p className="text-xs text-slate-500 mt-0.5">{al.detail}</p>
                        </button>
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>

            <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <h2 className="text-sm font-semibold text-slate-900">
                  Últimas movimentações
                </h2>
                <span className="text-xs text-slate-400">
                  {latestMovements.length} recentes
                </span>
              </div>
              {latestMovements.length === 0 ? (
                <p className="text-xs text-slate-500 py-6 text-center">
                  Sem movimentações neste mês.
                </p>
              ) : (
                <ul className="divide-y divide-slate-100">
                  {latestMovements.map((m) => (
                    <li key={m.id} className="py-2.5 first:pt-0 last:pb-0">
                      <button
                        type="button"
                        disabled={!m.purchaseId}
                        onClick={() => {
                          if (m.purchaseId) {
                            setDetailPurchaseId(m.purchaseId);
                            setActiveTab('purchases');
                          }
                        }}
                        className={`w-full flex items-center justify-between gap-3 text-left ${
                          m.purchaseId
                            ? 'hover:bg-slate-50 rounded-lg px-2 py-1 -mx-2 cursor-pointer'
                            : 'px-2 py-1 -mx-2 cursor-default'
                        }`}
                      >
                        <div className="flex items-center gap-2.5 min-w-0">
                          {m.kind === 'income' ? (
                            <ArrowUpRight className="w-4 h-4 text-emerald-700 shrink-0" />
                          ) : (
                            <ArrowDownRight className="w-4 h-4 text-slate-500 shrink-0" />
                          )}
                          <div className="min-w-0">
                            <p className="text-xs font-medium text-slate-900 truncate">{m.title}</p>
                            <p className="text-[11px] text-slate-500 truncate">
                              {formatBrDate(m.date)} · {m.subtitle}
                              {m.author ? ` · ${m.author}` : ''}
                            </p>
                          </div>
                        </div>
                        <span
                          className={`text-xs font-mono tabular-nums font-semibold shrink-0 ${
                            m.amount >= 0 ? 'text-emerald-700' : 'text-slate-900'
                          }`}
                        >
                          {m.amount >= 0 ? '+' : '−'}
                          {formatCurrencyBrl(Math.abs(m.amount))}
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </section>
        </div>
      )}

      {/* ==================== TAB 2: RECEITAS ==================== */}
      {activeTab === 'incomes' && (
        <div className="space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="text-xs text-slate-500">
              Receitas ativas em {formatMonthLabel(selectedMonth)}
              {selectedStore && ' (filtro de loja aplica-se apenas a compras e preços)'}
            </p>
            <button
              type="button"
              onClick={() => onGoToEntry('income')}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-medium cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
              Nova receita
            </button>
          </div>

          <section className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div className="bg-white border border-slate-200 rounded-xl p-4">
              <p className="text-[11px] font-medium uppercase tracking-wider text-slate-500">
                Total do mês
              </p>
              <p className="text-2xl font-bold font-mono tabular-nums text-emerald-700 mt-1">
                {formatCurrencyBrl(totalIncomes)}
              </p>
              <DeltaText delta={computeDelta(totalIncomes, prevTotalIncomes)} />
            </div>

            <div className="bg-white border border-slate-200 rounded-xl p-4">
              <p className="text-[11px] font-medium uppercase tracking-wider text-slate-500">
                Maior receita
              </p>
              <p className="text-2xl font-bold font-mono tabular-nums text-slate-900 mt-1">
                {formatCurrencyBrl(largestIncome)}
              </p>
              <p className="text-[11px] text-slate-400 mt-1">Maior lançamento individual</p>
            </div>

            <div className="bg-white border border-slate-200 rounded-xl p-4">
              <p className="text-[11px] font-medium uppercase tracking-wider text-slate-500">
                Nº de lançamentos
              </p>
              <p className="text-2xl font-bold font-mono tabular-nums text-slate-900 mt-1">
                {monthIncomes.length}
              </p>
              <DeltaText delta={computeDelta(monthIncomes.length, prevMonthIncomes.length)} />
            </div>
          </section>

          <section className="bg-white border border-slate-200 rounded-xl p-5 space-y-3">
            <h2 className="text-sm font-semibold text-slate-900">Por forma de recebimento</h2>
            <SimpleColumnChart items={incomesByMethod} color="#047857" />
          </section>

          <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
            <div className="p-4 border-b border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <h2 className="text-sm font-semibold text-slate-900">
                Lançamentos ({filteredIncomes.length})
              </h2>
              <div className="relative w-full sm:w-64">
                <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={incomeSearch}
                  onChange={(e) => setIncomeSearch(e.target.value)}
                  placeholder="Buscar receita ou forma..."
                  className="w-full pl-8 pr-3 py-1.5 text-xs bg-slate-50 border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-emerald-600/30"
                />
              </div>
            </div>

            {filteredIncomes.length === 0 ? (
              <p className="text-xs text-slate-500 py-10 text-center">
                Nenhuma receita encontrada no período.
              </p>
            ) : (
              <>
                {/* Desktop table */}
                <div className="hidden md:block overflow-x-auto">
                  <table className="w-full text-xs">
                    <thead className="bg-slate-50 text-slate-500 uppercase tracking-wider text-[11px] border-b border-slate-200">
                      <tr>
                        <th className="text-left px-4 py-2.5 font-medium">
                          <button
                            type="button"
                            onClick={() => handleToggleIncomeSort('date')}
                            className="inline-flex items-center gap-1 hover:text-slate-900 cursor-pointer"
                          >
                            Data <ArrowUpDown className="w-3 h-3" />
                          </button>
                        </th>
                        <th className="text-left px-4 py-2.5 font-medium">
                          <button
                            type="button"
                            onClick={() => handleToggleIncomeSort('name')}
                            className="inline-flex items-center gap-1 hover:text-slate-900 cursor-pointer"
                          >
                            Descrição <ArrowUpDown className="w-3 h-3" />
                          </button>
                        </th>
                        <th className="text-left px-4 py-2.5 font-medium">Forma</th>
                        <th className="text-left px-4 py-2.5 font-medium">Responsável</th>
                        <th className="text-right px-4 py-2.5 font-medium">
                          <button
                            type="button"
                            onClick={() => handleToggleIncomeSort('amount')}
                            className="inline-flex items-center gap-1 hover:text-slate-900 cursor-pointer ml-auto"
                          >
                            Valor <ArrowUpDown className="w-3 h-3" />
                          </button>
                        </th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {filteredIncomes.map((inc) => (
                        <tr key={inc.id} className="hover:bg-slate-50">
                          <td className="px-4 py-3 font-mono tabular-nums text-slate-600 whitespace-nowrap">
                            {formatBrDate(inc.receivedAt)}
                          </td>
                          <td className="px-4 py-3 text-slate-900 font-medium">
                            <div>{inc.name}</div>
                            {inc.notes && (
                              <div className="text-[11px] text-slate-400 font-normal truncate max-w-xs">
                                {inc.notes}
                              </div>
                            )}
                          </td>
                          <td className="px-4 py-3 text-slate-600">{inc.paymentMethod || '—'}</td>
                          <td className="px-4 py-3 text-slate-600">
                            {inc.addedByName || inc.addedByEmail || '—'}
                          </td>
                          <td className="px-4 py-3 text-right font-mono tabular-nums font-semibold text-emerald-700 whitespace-nowrap">
                            {formatCurrencyBrl(inc.amount)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>

                {/* Mobile cards */}
                <ul className="md:hidden divide-y divide-slate-100">
                  {filteredIncomes.map((inc) => (
                    <li key={inc.id} className="p-4 space-y-1">
                      <div className="flex items-start justify-between gap-2">
                        <span className="text-xs font-semibold text-slate-900">{inc.name}</span>
                        <span className="text-xs font-mono tabular-nums font-semibold text-emerald-700 shrink-0">
                          {formatCurrencyBrl(inc.amount)}
                        </span>
                      </div>
                      <p className="text-[11px] text-slate-500">
                        {formatBrDate(inc.receivedAt)} · {inc.paymentMethod || '—'} ·{' '}
                        {inc.addedByName || inc.addedByEmail || '—'}
                      </p>
                      {inc.notes && <p className="text-[11px] text-slate-400">{inc.notes}</p>}
                    </li>
                  ))}
                </ul>
              </>
            )}
          </section>
        </div>
      )}

      {/* ==================== TAB 3: COMPRAS ==================== */}
      {activeTab === 'purchases' && (
        <div className="space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="text-xs text-slate-500">
              Clique em uma compra para abrir o cupom detalhado e editar categorias dos itens.
            </p>
            <button
              type="button"
              onClick={() => onGoToEntry('qr')}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-medium cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
              Adicionar compra
            </button>
          </div>

          <section className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-5 gap-3">
            <div className="bg-white border border-slate-200 rounded-xl p-4">
              <p className="text-[11px] font-medium uppercase tracking-wider text-slate-500">
                Total gasto
              </p>
              <p className="text-lg sm:text-xl font-bold font-mono tabular-nums text-slate-900 mt-1">
                {formatCurrencyBrl(totalExpenses)}
              </p>
              <DeltaText delta={computeDelta(totalExpenses, prevTotalExpenses)} invert />
            </div>

            <div className="bg-white border border-slate-200 rounded-xl p-4">
              <p className="text-[11px] font-medium uppercase tracking-wider text-slate-500">
                Nº de compras
              </p>
              <p className="text-lg sm:text-xl font-bold font-mono tabular-nums text-slate-900 mt-1">
                {purchaseStats.count}
              </p>
              <DeltaText
                delta={computeDelta(purchaseStats.count, prevMonthPurchases.length)}
                invert
              />
            </div>

            <div className="bg-white border border-slate-200 rounded-xl p-4">
              <p className="text-[11px] font-medium uppercase tracking-wider text-slate-500">
                Ticket médio
              </p>
              <p className="text-lg sm:text-xl font-bold font-mono tabular-nums text-slate-900 mt-1">
                {formatCurrencyBrl(purchaseStats.avgTicket)}
              </p>
              <p className="text-[11px] text-slate-400 mt-1">Por cupom ativo</p>
            </div>

            <div className="bg-white border border-slate-200 rounded-xl p-4">
              <p className="text-[11px] font-medium uppercase tracking-wider text-slate-500">
                Descontos
              </p>
              <p className="text-lg sm:text-xl font-bold font-mono tabular-nums text-emerald-700 mt-1">
                {formatCurrencyBrl(purchaseStats.totalDiscounts)}
              </p>
              <p className="text-[11px] text-slate-400 mt-1">Cupom + itens</p>
            </div>

            <div className="bg-white border border-slate-200 rounded-xl p-4 col-span-2 md:col-span-1">
              <p className="text-[11px] font-medium uppercase tracking-wider text-slate-500">
                Impostos est.
              </p>
              <p className="text-lg sm:text-xl font-bold font-mono tabular-nums text-slate-700 mt-1">
                {formatCurrencyBrl(purchaseStats.totalTaxes)}
              </p>
              <p className="text-[11px] text-slate-400 mt-1">Tributos na nota</p>
            </div>
          </section>

          <section className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-3">
              <h2 className="text-sm font-semibold text-slate-900">Por forma de pagamento</h2>
              <DonutChart slices={purchasesByPayment} centerLabel="Total pago" />
            </div>

            <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <h2 className="text-sm font-semibold text-slate-900">
                  {purchaseBarMode === 'weekday' ? 'Por dia da semana' : 'Top lojas do mês'}
                </h2>
                <div className="inline-flex bg-slate-100 rounded-lg p-0.5 text-[11px]">
                  <button
                    type="button"
                    onClick={() => setPurchaseBarMode('weekday')}
                    className={`px-2.5 py-1 rounded-md font-medium cursor-pointer ${
                      purchaseBarMode === 'weekday'
                        ? 'bg-white text-slate-900 shadow-xs'
                        : 'text-slate-600'
                    }`}
                  >
                    Dia da semana
                  </button>
                  <button
                    type="button"
                    onClick={() => setPurchaseBarMode('store')}
                    className={`px-2.5 py-1 rounded-md font-medium cursor-pointer ${
                      purchaseBarMode === 'store'
                        ? 'bg-white text-slate-900 shadow-xs'
                        : 'text-slate-600'
                    }`}
                  >
                    Por loja
                  </button>
                </div>
              </div>
              <SimpleColumnChart
                items={purchaseBarMode === 'weekday' ? purchasesByWeekday : purchasesByStore}
                color="#334155"
              />
            </div>
          </section>

          <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
            <div className="p-4 border-b border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <h2 className="text-sm font-semibold text-slate-900">
                Compras ({filteredPurchases.length})
              </h2>
              <div className="relative w-full sm:w-64">
                <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={purchaseSearch}
                  onChange={(e) => setPurchaseSearch(e.target.value)}
                  placeholder="Buscar loja, cidade ou pagamento..."
                  className="w-full pl-8 pr-3 py-1.5 text-xs bg-slate-50 border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-emerald-600/30"
                />
              </div>
            </div>

            {filteredPurchases.length === 0 ? (
              <p className="text-xs text-slate-500 py-10 text-center">
                Nenhuma compra encontrada no período.
              </p>
            ) : (
              <>
                <div className="hidden md:block overflow-x-auto">
                  <table className="w-full text-xs">
                    <thead className="bg-slate-50 text-slate-500 uppercase tracking-wider text-[11px] border-b border-slate-200">
                      <tr>
                        <th className="text-left px-4 py-2.5 font-medium">Data</th>
                        <th className="text-left px-4 py-2.5 font-medium">Estabelecimento</th>
                        <th className="text-left px-4 py-2.5 font-medium">Pagamento</th>
                        <th className="text-right px-4 py-2.5 font-medium">Itens</th>
                        <th className="text-right px-4 py-2.5 font-medium">Desconto</th>
                        <th className="text-right px-4 py-2.5 font-medium">Total</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {filteredPurchases.map((p) => (
                        <tr
                          key={p.id}
                          onClick={() => setDetailPurchaseId(p.id)}
                          className="hover:bg-slate-50 cursor-pointer"
                        >
                          <td className="px-4 py-3 font-mono tabular-nums text-slate-600 whitespace-nowrap">
                            {formatBrDate(p.issuedAt)}
                          </td>
                          <td className="px-4 py-3">
                            <div className="font-medium text-slate-900">{p.storeName}</div>
                            <div className="text-[11px] text-slate-400">
                              {p.city ? `${p.city}${p.state ? `/${p.state}` : ''} · ` : ''}
                              {p.addedByName || p.addedByEmail || ''}
                            </div>
                          </td>
                          <td className="px-4 py-3 text-slate-600">{p.paymentMethod || '—'}</td>
                          <td className="px-4 py-3 text-right font-mono tabular-nums text-slate-600">
                            {p.itemsCount}
                          </td>
                          <td className="px-4 py-3 text-right font-mono tabular-nums text-emerald-700">
                            {p.receiptGlobalDiscount > 0
                              ? `−${formatCurrencyBrl(p.receiptGlobalDiscount)}`
                              : '—'}
                          </td>
                          <td className="px-4 py-3 text-right font-mono tabular-nums font-semibold text-slate-900 whitespace-nowrap">
                            {formatCurrencyBrl(p.totalAmount)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>

                <ul className="md:hidden divide-y divide-slate-100">
                  {filteredPurchases.map((p) => (
                    <li key={p.id}>
                      <button
                        type="button"
                        onClick={() => setDetailPurchaseId(p.id)}
                        className="w-full p-4 text-left hover:bg-slate-50 space-y-1 cursor-pointer"
                      >
                        <div className="flex items-start justify-between gap-2">
                          <span className="text-xs font-semibold text-slate-900">
                            {p.storeName}
                          </span>
                          <span className="text-xs font-mono tabular-nums font-semibold text-slate-900 shrink-0">
                            {formatCurrencyBrl(p.totalAmount)}
                          </span>
                        </div>
                        <p className="text-[11px] text-slate-500">
                          {formatBrDate(p.issuedAt)} · {p.itemsCount}{' '}
                          {p.itemsCount === 1 ? 'item' : 'itens'} · {p.paymentMethod || '—'}
                        </p>
                      </button>
                    </li>
                  ))}
                </ul>
              </>
            )}
          </section>
        </div>
      )}

      {/* ==================== TAB 4: CATEGORIAS & ORÇAMENTO ==================== */}
      {activeTab === 'categories' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
          <section className="lg:col-span-7 bg-white border border-slate-200 rounded-xl p-5 space-y-4">
            <div className="flex items-center justify-between gap-2">
              <div>
                <h2 className="text-sm font-semibold text-slate-900">
                  Orçamento por categoria
                </h2>
                <p className="text-xs text-slate-500">
                  Clique em uma categoria para ver evolução e itens, ou edite o limite inline.
                </p>
              </div>
              <span className="text-xs font-mono tabular-nums text-slate-600">
                Itens: {formatCurrencyBrl(sumMonthNetItems)}
              </span>
            </div>

            <div className="divide-y divide-slate-100">
              {allCategorySummaries.map((cat) => {
                const isSelected = selectedCategoryId === cat.categoryId;
                const isEditing = editingLimitCatId === cat.categoryId;
                const barColor =
                  cat.status === 'over'
                    ? '#b91c1c'
                    : cat.status === 'warn'
                    ? '#d97706'
                    : cat.status === 'ok'
                    ? '#047857'
                    : '#94a3b8';
                const statusLabel =
                  cat.status === 'over'
                    ? 'text-red-700'
                    : cat.status === 'warn'
                    ? 'text-amber-700'
                    : cat.status === 'ok'
                    ? 'text-emerald-700'
                    : 'text-slate-400';
                const fillPct =
                  cat.limit > 0
                    ? Math.min(100, cat.pctOfLimit)
                    : sumMonthNetItems > 0
                    ? Math.min(100, cat.pctOfExpense)
                    : 0;

                return (
                  <div
                    key={cat.categoryId}
                    className={`py-3 px-2 -mx-2 rounded-lg transition-colors ${
                      isSelected ? 'bg-slate-100/80' : 'hover:bg-slate-50'
                    }`}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <button
                        type="button"
                        onClick={() => setSelectedCategoryId(cat.categoryId)}
                        className="text-left flex-1 min-w-[160px] cursor-pointer"
                      >
                        <span className="text-xs font-semibold text-slate-900">{cat.name}</span>
                        <span className="text-[11px] text-slate-400 ml-2 font-mono tabular-nums">
                          {cat.itemsCount} {cat.itemsCount === 1 ? 'item' : 'itens'} ·{' '}
                          {cat.pctOfExpense.toFixed(1).replace('.', ',')}%
                        </span>
                      </button>

                      <div className="flex items-center gap-2">
                        <span className="text-xs font-mono tabular-nums font-semibold text-slate-900">
                          {formatCurrencyBrl(cat.total)}
                        </span>
                        <span className="text-slate-300">/</span>

                        {isEditing ? (
                          <div className="inline-flex items-center gap-1">
                            <input
                              type="text"
                              inputMode="decimal"
                              value={editingLimitValue}
                              onChange={(e) => setEditingLimitValue(e.target.value)}
                              onKeyDown={(e) => {
                                if (e.key === 'Enter') handleSaveCategoryLimit(cat);
                                if (e.key === 'Escape') setEditingLimitCatId(null);
                              }}
                              placeholder="0,00"
                              className="w-24 px-2 py-0.5 text-xs font-mono tabular-nums bg-white border border-slate-400 rounded"
                              autoFocus
                            />
                            <button
                              type="button"
                              disabled={savingLimitCatId === cat.categoryId}
                              onClick={() => handleSaveCategoryLimit(cat)}
                              aria-label="Salvar limite"
                              className="p-1 text-emerald-700 hover:bg-emerald-50 rounded cursor-pointer"
                            >
                              <Check className="w-3.5 h-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() => setEditingLimitCatId(null)}
                              aria-label="Cancelar"
                              className="p-1 text-slate-500 hover:bg-slate-200 rounded cursor-pointer"
                            >
                              <X className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        ) : (
                          <button
                            type="button"
                            onClick={() => {
                              setEditingLimitCatId(cat.categoryId);
                              setEditingLimitValue(
                                cat.limit > 0 ? cat.limit.toFixed(2).replace('.', ',') : ''
                              );
                            }}
                            className="inline-flex items-center gap-1 text-xs font-mono tabular-nums text-slate-500 hover:text-slate-900 cursor-pointer"
                            title="Editar limite mensal"
                          >
                            {cat.limit > 0 ? formatCurrencyBrl(cat.limit) : 'sem limite'}
                            <Pencil className="w-3 h-3 text-slate-400" />
                          </button>
                        )}
                      </div>
                    </div>

                    <div className="mt-2 flex items-center gap-2">
                      <div className="h-2 flex-1 bg-slate-100 rounded-full overflow-hidden">
                        <div
                          className="h-full rounded-full transition-all"
                          style={{ width: `${fillPct}%`, backgroundColor: barColor }}
                        />
                      </div>
                      <span
                        className={`text-[11px] font-mono tabular-nums w-12 text-right ${statusLabel}`}
                      >
                        {cat.limit > 0 ? `${cat.pctOfLimit.toFixed(0)}%` : '—'}
                      </span>
                    </div>
                  </div>
                );
              })}

              {/* Reconciliation row if sum of netItemTotal differs from sum of purchases.totalAmount */}
              {Math.abs(categoryReconciliationDiff) >= 0.01 && (
                <div className="pt-3 mt-1 flex items-center justify-between gap-2 text-xs text-slate-600">
                  <div>
                    <span className="font-semibold text-slate-800">Descontos e ajustes</span>
                    <p className="text-[11px] text-slate-400">
                      Diferença entre soma dos itens ({formatCurrencyBrl(sumMonthNetItems)}) e total
                      dos cupons ({formatCurrencyBrl(totalExpenses)}).
                    </p>
                  </div>
                  <span
                    className={`font-mono tabular-nums font-semibold shrink-0 ${
                      categoryReconciliationDiff < 0 ? 'text-emerald-700' : 'text-amber-700'
                    }`}
                  >
                    {categoryReconciliationDiff > 0 ? '+' : '−'}
                    {formatCurrencyBrl(Math.abs(categoryReconciliationDiff))}
                  </span>
                </div>
              )}
            </div>
          </section>

          {/* Category detail panel */}
          <aside className="lg:col-span-5 space-y-4">
            {!selectedCategoryRow || !selectedCategoryDetail ? (
              <div className="bg-white border border-slate-200 rounded-xl p-8 text-center text-xs text-slate-500">
                Selecione uma categoria à esquerda para visualizar a evolução de 6 meses, top 10
                produtos e principais lojas.
              </div>
            ) : (
              <>
                <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-3">
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <h3 className="text-sm font-semibold text-slate-900">
                        {selectedCategoryRow.name}
                      </h3>
                      <p className="text-xs text-slate-500 font-mono tabular-nums">
                        {formatCurrencyBrl(selectedCategoryRow.total)} em{' '}
                        {formatMonthLabel(selectedMonth)}
                        {selectedCategoryRow.limit > 0
                          ? ` · ${selectedCategoryRow.pctOfLimit.toFixed(0)}% do limite`
                          : ' · sem limite'}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => setSelectedCategoryId(null)}
                      className="text-slate-400 hover:text-slate-700 cursor-pointer"
                      aria-label="Fechar detalhe da categoria"
                    >
                      <X className="w-4 h-4" />
                    </button>
                  </div>

                  <div className="pt-2 border-t border-slate-100 space-y-2">
                    <p className="text-[11px] font-medium uppercase tracking-wider text-slate-500">
                      Evolução — últimos 6 meses
                    </p>
                    <SimpleColumnChart
                      items={selectedCategoryDetail.evolution6m}
                      color="#047857"
                    />
                  </div>
                </div>

                <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-3">
                  <p className="text-[11px] font-medium uppercase tracking-wider text-slate-500">
                    Top 10 produtos no mês
                  </p>
                  <SimpleColumnChart
                    items={selectedCategoryDetail.topProducts}
                    color="#334155"
                  />
                </div>

                <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-3">
                  <p className="text-[11px] font-medium uppercase tracking-wider text-slate-500">
                    Principais lojas nesta categoria
                  </p>
                  <SimpleColumnChart
                    items={selectedCategoryDetail.topStores}
                    color="#0f766e"
                  />
                </div>
              </>
            )}
          </aside>
        </div>
      )}

      {/* ==================== TAB 5: ONDE COMPRAR MAIS BARATO ==================== */}
      {activeTab === 'prices' && (
        <div className="space-y-5">
          {/* 3 KPIs */}
          <section className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div className="bg-white border border-slate-200 rounded-xl p-4">
              <p className="text-[11px] font-medium uppercase tracking-wider text-slate-500">
                Economia perdida no mês
              </p>
              <p className="text-2xl font-bold font-mono tabular-nums text-red-700 mt-1">
                {formatCurrencyBrl(priceSummary.missedSavingsMonth)}
              </p>
              <p className="text-[11px] text-slate-400 mt-1">
                Pago acima do menor preço (90 dias)
              </p>
            </div>

            <div className="bg-white border border-slate-200 rounded-xl p-4">
              <p className="text-[11px] font-medium uppercase tracking-wider text-slate-500">
                Economia realizada no mês
              </p>
              <p className="text-2xl font-bold font-mono tabular-nums text-emerald-700 mt-1">
                {formatCurrencyBrl(priceSummary.realizedSavingsMonth)}
              </p>
              <DeltaText
                delta={computeDelta(
                  priceSummary.realizedSavingsMonth,
                  priceSummary.realizedSavingsPrevMonth
                )}
              />
            </div>

            <div className="bg-white border border-slate-200 rounded-xl p-4">
              <p className="text-[11px] font-medium uppercase tracking-wider text-slate-500">
                Produtos monitorados
              </p>
              <p className="text-2xl font-bold font-mono tabular-nums text-slate-900 mt-1">
                {priceSummary.monitoredCount}
              </p>
              <p className="text-[11px] text-slate-400 mt-1">
                Com 2 ou mais registros de preço
              </p>
            </div>
          </section>

          {/* Store rankings + Price index */}
          <section className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-3">
              <h2 className="text-sm font-semibold text-slate-900">
                Ranking de lojas — menor preço
              </h2>
              {priceSummary.storeRankings.length === 0 ? (
                <p className="text-xs text-slate-500 py-6 text-center">
                  Cadastre compras recorrentes para comparar lojas.
                </p>
              ) : (
                <div className="space-y-2.5">
                  {priceSummary.storeRankings.slice(0, 8).map((st) => {
                    const maxWins = Math.max(
                      1,
                      ...priceSummary.storeRankings.map((s) => s.winsCount)
                    );
                    const pct = (st.winsCount / maxWins) * 100;
                    return (
                      <div key={st.storeName} className="space-y-1">
                        <div className="flex items-center justify-between gap-2 text-xs">
                          <span className="text-slate-800 font-medium truncate">
                            {st.storeName}
                          </span>
                          <span className="font-mono tabular-nums text-slate-700 shrink-0">
                            {st.winsCount}{' '}
                            <span className="text-slate-400 font-sans">
                              {st.winsCount === 1 ? 'vitória' : 'vitórias'}
                            </span>
                          </span>
                        </div>
                        <div className="h-2 bg-slate-100 rounded-full overflow-hidden">
                          <div
                            className="h-full bg-emerald-700 rounded-full"
                            style={{ width: `${pct}%` }}
                          />
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <h2 className="text-sm font-semibold text-slate-900">
                  Índice de preço por loja
                </h2>
                <span className="text-[11px] font-mono tabular-nums text-slate-400">
                  100 = média geral
                </span>
              </div>
              {priceSummary.storeRankings.length === 0 ? (
                <p className="text-xs text-slate-500 py-6 text-center">
                  Sem produtos recorrentes suficientes.
                </p>
              ) : (
                <ul className="divide-y divide-slate-100 text-xs">
                  {[...priceSummary.storeRankings]
                    .sort((a, b) => a.priceIndex - b.priceIndex)
                    .slice(0, 8)
                    .map((st) => {
                      const cheaper = st.priceIndex < 99.5;
                      const pricier = st.priceIndex > 100.5;
                      return (
                        <li
                          key={st.storeName}
                          className="py-2 flex items-center justify-between gap-2"
                        >
                          <div className="min-w-0">
                            <p className="font-medium text-slate-800 truncate">{st.storeName}</p>
                            <p className="text-[11px] text-slate-400">
                              {st.productsCovered}{' '}
                              {st.productsCovered === 1
                                ? 'produto comparado'
                                : 'produtos comparados'}
                            </p>
                          </div>
                          <span
                            className={`font-mono tabular-nums font-semibold shrink-0 ${
                              cheaper
                                ? 'text-emerald-700'
                                : pricier
                                ? 'text-red-700'
                                : 'text-slate-600'
                            }`}
                          >
                            {st.priceIndex.toFixed(1).replace('.', ',')}
                          </span>
                        </li>
                      );
                    })}
                </ul>
              )}
            </div>
          </section>

          {/* Product benchmark table */}
          <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
            <div className="p-4 border-b border-slate-200 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h2 className="text-sm font-semibold text-slate-900">
                    Melhor preço por produto ({filteredProducts.length})
                  </h2>
                  <p className="text-[11px] text-slate-500">
                    Janela de referência: 90 dias · Marque itens para montar a lista inteligente
                    abaixo.
                  </p>
                </div>
                {smartListKeys.length > 0 && (
                  <button
                    type="button"
                    onClick={() => setSmartListKeys([])}
                    className="text-xs text-slate-500 hover:text-slate-900 underline cursor-pointer"
                  >
                    Limpar lista ({smartListKeys.length})
                  </button>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-2.5 text-xs">
                <div className="relative flex-1 min-w-[200px]">
                  <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    value={priceSearch}
                    onChange={(e) => setPriceSearch(e.target.value)}
                    placeholder="Buscar produto ou loja..."
                    className="w-full pl-8 pr-3 py-1.5 bg-slate-50 border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-emerald-600/30"
                  />
                </div>

                <select
                  value={priceCategoryFilter}
                  onChange={(e) => setPriceCategoryFilter(e.target.value)}
                  aria-label="Filtrar produto por categoria"
                  className="px-2.5 py-1.5 bg-slate-50 border border-slate-300 rounded-lg text-slate-700"
                >
                  <option value="">Todas categorias</option>
                  {categories
                    .filter((c) => c.active !== false)
                    .map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name}
                      </option>
                    ))}
                </select>

                <label className="inline-flex items-center gap-1.5 text-slate-700 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={onlyRecurring}
                    onChange={(e) => setOnlyRecurring(e.target.checked)}
                    className="rounded border-slate-300 text-emerald-700"
                  />
                  Só recorrentes
                </label>

                <label className="inline-flex items-center gap-1.5 text-slate-700 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={onlyWithSavings}
                    onChange={(e) => setOnlyWithSavings(e.target.checked)}
                    className="rounded border-slate-300 text-emerald-700"
                  />
                  Só com economia possível
                </label>
              </div>
            </div>

            {filteredProducts.length === 0 ? (
              <p className="text-xs text-slate-500 py-10 text-center">
                Nenhum produto encontrado com os filtros atuais.
              </p>
            ) : (
              <div className="overflow-x-auto max-h-[460px] overflow-y-auto">
                <table className="w-full text-xs">
                  <thead className="bg-slate-50 text-slate-500 uppercase tracking-wider text-[11px] border-b border-slate-200 sticky top-0">
                    <tr>
                      <th className="w-10 px-3 py-2.5 text-center font-medium">Lista</th>
                      <th className="text-left px-3 py-2.5 font-medium">Produto</th>
                      <th className="text-right px-3 py-2.5 font-medium">Último pago</th>
                      <th className="text-right px-3 py-2.5 font-medium">Melhor preço</th>
                      <th className="text-left px-3 py-2.5 font-medium">Onde</th>
                      <th className="text-right px-3 py-2.5 font-medium">Diferença</th>
                      <th className="text-left px-3 py-2.5 font-medium">Situação</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {filteredProducts.slice(0, 120).map((p) => {
                      const checked = smartListKeys.includes(p.key);
                      const isSelected = selectedProductKey === p.key;
                      const sitText = !p.isRecurring
                        ? 'Registro único'
                        : p.paidMoreExpensive
                        ? 'Pagou mais caro'
                        : 'No menor preço';
                      const sitColor = !p.isRecurring
                        ? 'text-slate-400'
                        : p.paidMoreExpensive
                        ? 'text-red-700 font-medium'
                        : 'text-emerald-700 font-medium';
                      return (
                        <tr
                          key={p.key}
                          className={`hover:bg-slate-50 ${isSelected ? 'bg-emerald-50/50' : ''}`}
                        >
                          <td className="px-3 py-2.5 text-center">
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={() => toggleSmartListKey(p.key)}
                              aria-label={`Adicionar ${p.canonicalName} à lista`}
                              className="rounded border-slate-300 text-emerald-700 cursor-pointer"
                            />
                          </td>
                          <td
                            onClick={() => setSelectedProductKey(p.key)}
                            className="px-3 py-2.5 cursor-pointer"
                          >
                            <div className="font-medium text-slate-900">{p.canonicalName}</div>
                            <div className="text-[11px] text-slate-400">
                              {p.category} · {p.normalizedUnit} · {p.occurrences}x
                            </div>
                          </td>
                          <td
                            onClick={() => setSelectedProductKey(p.key)}
                            className="px-3 py-2.5 text-right font-mono tabular-nums text-slate-800 whitespace-nowrap cursor-pointer"
                          >
                            {formatCurrencyBrl(p.lastPaid)}/{p.normalizedUnit}
                          </td>
                          <td
                            onClick={() => setSelectedProductKey(p.key)}
                            className="px-3 py-2.5 text-right font-mono tabular-nums font-semibold text-emerald-700 whitespace-nowrap cursor-pointer"
                          >
                            {formatCurrencyBrl(p.bestPrice)}/{p.normalizedUnit}
                          </td>
                          <td
                            onClick={() => setSelectedProductKey(p.key)}
                            className="px-3 py-2.5 text-slate-700 truncate max-w-[180px] cursor-pointer"
                          >
                            {p.bestStore}
                          </td>
                          <td
                            onClick={() => setSelectedProductKey(p.key)}
                            className={`px-3 py-2.5 text-right font-mono tabular-nums whitespace-nowrap cursor-pointer ${
                              p.paidMoreExpensive ? 'text-red-700 font-semibold' : 'text-slate-500'
                            }`}
                          >
                            {p.diffPct > 0.05
                              ? `+${p.diffPct.toFixed(1).replace('.', ',')}%`
                              : '0,0%'}
                          </td>
                          <td
                            onClick={() => setSelectedProductKey(p.key)}
                            className={`px-3 py-2.5 whitespace-nowrap cursor-pointer ${sitColor}`}
                          >
                            {sitText}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          {/* Product price history detail panel */}
          {selectedProduct && (
            <section className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
              <div className="flex items-start justify-between gap-3">
                <div>
                  <h3 className="text-sm font-semibold text-slate-900">
                    Histórico de preço: {selectedProduct.canonicalName}
                  </h3>
                  <p className="text-xs text-slate-500 font-mono tabular-nums">
                    Média {formatCurrencyBrl(selectedProduct.avgPrice)}/{selectedProduct.normalizedUnit}{' '}
                    · Melhor {formatCurrencyBrl(selectedProduct.bestPrice)} em{' '}
                    <span className="font-sans">{selectedProduct.bestStore}</span> ·{' '}
                    {selectedProduct.occurrences}{' '}
                    {selectedProduct.occurrences === 1 ? 'registro' : 'registros'}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setSelectedProductKey(null)}
                  className="text-slate-400 hover:text-slate-700 cursor-pointer"
                  aria-label="Fechar histórico do produto"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              <ProductPriceHistoryChart
                points={selectedProduct.history}
                avgPrice={selectedProduct.avgPrice}
                minPrice={selectedProduct.bestPrice}
                unit={selectedProduct.normalizedUnit}
              />

              <div className="overflow-x-auto border-t border-slate-100 pt-3">
                <table className="w-full text-xs">
                  <thead className="text-slate-400 text-[11px] uppercase">
                    <tr>
                      <th className="text-left py-1.5 font-medium">Data</th>
                      <th className="text-left py-1.5 font-medium">Loja</th>
                      <th className="text-right py-1.5 font-medium">Qtd</th>
                      <th className="text-right py-1.5 font-medium">
                        Preço/{selectedProduct.normalizedUnit}
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {[...selectedProduct.history]
                      .reverse()
                      .slice(0, 12)
                      .map((pt, idx) => (
                        <tr key={`${pt.date}_${idx}`}>
                          <td className="py-1.5 font-mono tabular-nums text-slate-600">
                            {formatBrDate(pt.date)}
                          </td>
                          <td className="py-1.5 text-slate-800">{pt.storeName}</td>
                          <td className="py-1.5 text-right font-mono tabular-nums text-slate-600">
                            {pt.quantity}
                          </td>
                          <td className="py-1.5 text-right font-mono tabular-nums font-medium text-slate-900">
                            {formatCurrencyBrl(pt.unitNormalizedPrice)}
                          </td>
                        </tr>
                      ))}
                  </tbody>
                </table>
              </div>
            </section>
          )}

          {/* Smart shopping list */}
          <section className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2">
                <ShoppingCart className="w-4 h-4 text-emerald-700" />
                <h2 className="text-sm font-semibold text-slate-900">
                  Lista de compras inteligente ({smartListKeys.length})
                </h2>
              </div>
              <div className="inline-flex bg-slate-100 rounded-lg p-0.5 text-xs">
                <button
                  type="button"
                  onClick={() => setSmartListMode('split')}
                  className={`px-3 py-1 rounded-md font-medium cursor-pointer ${
                    smartListMode === 'split'
                      ? 'bg-white text-slate-900 shadow-xs'
                      : 'text-slate-600'
                  }`}
                >
                  Por loja recomendada
                </button>
                <button
                  type="button"
                  onClick={() => setSmartListMode('single')}
                  className={`px-3 py-1 rounded-md font-medium cursor-pointer ${
                    smartListMode === 'single'
                      ? 'bg-white text-slate-900 shadow-xs'
                      : 'text-slate-600'
                  }`}
                >
                  Uma loja só
                </button>
              </div>
            </div>

            {smartListKeys.length === 0 ? (
              <p className="text-xs text-slate-500 py-4">
                Marque produtos na tabela acima para comparar o custo dividido pelas melhores lojas
                versus comprar tudo em um único estabelecimento.
              </p>
            ) : smartListMode === 'split' ? (
              <div className="space-y-3">
                <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
                  {smartList.splitGroups.map((grp) => (
                    <div
                      key={grp.storeName}
                      className="border border-slate-200 rounded-lg p-3.5 space-y-2"
                    >
                      <div className="flex items-center justify-between gap-2 border-b border-slate-100 pb-2">
                        <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-900 truncate">
                          <Store className="w-3.5 h-3.5 text-emerald-700 shrink-0" />
                          {grp.storeName}
                        </span>
                        <span className="text-xs font-mono tabular-nums font-semibold text-emerald-700 shrink-0">
                          {formatCurrencyBrl(grp.subtotal)}
                        </span>
                      </div>
                      <ul className="space-y-1 text-xs">
                        {grp.items.map((it) => (
                          <li
                            key={`${grp.storeName}_${it.canonicalName}`}
                            className="flex items-center justify-between gap-2 text-slate-700"
                          >
                            <span className="truncate">{it.canonicalName}</span>
                            <span className="font-mono tabular-nums text-slate-600 shrink-0">
                              {formatCurrencyBrl(it.price)}/{it.normalizedUnit}
                            </span>
                          </li>
                        ))}
                      </ul>
                    </div>
                  ))}
                </div>
                <div className="flex items-center justify-between border-t border-slate-200 pt-3 text-sm">
                  <span className="font-medium text-slate-700">
                    Total estimado (melhor preço por item, 1 unid. base cada)
                  </span>
                  <span className="font-mono tabular-nums font-bold text-emerald-700">
                    {formatCurrencyBrl(smartList.splitTotal)}
                  </span>
                </div>
              </div>
            ) : (
              <ul className="divide-y divide-slate-100 text-xs">
                {smartList.singleStoreOptions.map((opt) => {
                  const diff = roundMoney(opt.estimatedTotal - smartList.splitTotal);
                  const complete = opt.coveredCount === opt.totalCount;
                  return (
                    <li
                      key={opt.storeName}
                      className="py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2"
                    >
                      <div>
                        <p className="font-semibold text-slate-900">{opt.storeName}</p>
                        <p className="text-[11px] text-slate-500">
                          Cobertura: {opt.coveredCount}/{opt.totalCount}{' '}
                          {opt.totalCount === 1 ? 'item' : 'itens'}
                          {opt.missingNames.length > 0 &&
                            ` · Sem histórico: ${opt.missingNames.slice(0, 3).join(', ')}${
                              opt.missingNames.length > 3 ? '...' : ''
                            }`}
                        </p>
                      </div>
                      <div className="text-left sm:text-right font-mono tabular-nums">
                        <p className="font-semibold text-slate-900">
                          {formatCurrencyBrl(opt.estimatedTotal)}
                        </p>
                        {complete && (
                          <p
                            className={`text-[11px] ${
                              diff > 0.01 ? 'text-amber-700' : 'text-emerald-700'
                            }`}
                          >
                            {diff > 0.01
                              ? `+${formatCurrencyBrl(diff)} vs dividir`
                              : 'Igual ao melhor preço'}
                          </p>
                        )}
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </section>
        </div>
      )}

      {/* ==================== SLIDE-OVER PURCHASE DETAIL DRAWER ==================== */}
      {detailPurchase && (
        <div
          className="fixed inset-0 z-50 flex justify-end bg-slate-900/40"
          onClick={() => setDetailPurchaseId(null)}
        >
          <div
            className="w-full max-w-xl bg-white h-full shadow-2xl flex flex-col overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="p-5 border-b border-slate-200 flex items-start justify-between gap-3">
              <div className="min-w-0">
                <h2 className="text-base font-bold text-slate-900 truncate">
                  {detailPurchase.storeName}
                </h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  {formatBrDateTime(detailPurchase.issuedAt)}
                  {detailPurchase.cnpj ? ` · CNPJ ${detailPurchase.cnpj}` : ''}
                </p>
                {(detailPurchase.address || detailPurchase.city) && (
                  <p className="text-[11px] text-slate-400 mt-0.5 truncate">
                    {[detailPurchase.address, detailPurchase.city, detailPurchase.state]
                      .filter(Boolean)
                      .join(' · ')}
                  </p>
                )}
              </div>
              <button
                type="button"
                onClick={() => setDetailPurchaseId(null)}
                aria-label="Fechar detalhes da compra"
                className="p-1.5 text-slate-500 hover:text-slate-900 hover:bg-slate-100 rounded-lg cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p-5 space-y-4">
              {(detailPurchase.fiscalKey || detailPurchase.qrCodeUrl) && (
                <div className="bg-slate-50 border border-slate-200 rounded-lg p-3 text-[11px] space-y-1">
                  {detailPurchase.fiscalKey && (
                    <p className="text-slate-600 break-all font-mono tabular-nums">
                      <span className="font-sans text-slate-400 mr-1">Chave fiscal:</span>
                      {detailPurchase.fiscalKey}
                    </p>
                  )}
                  {detailPurchase.qrCodeUrl && (
                    <a
                      href={detailPurchase.qrCodeUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 text-emerald-700 hover:underline font-medium"
                    >
                      Abrir link do QR Code na SEFAZ
                      <ExternalLink className="w-3 h-3" />
                    </a>
                  )}
                </div>
              )}

              <div>
                <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-500 mb-2">
                  Itens ({detailPurchaseItems.length})
                </h3>
                {detailPurchaseItems.length === 0 ? (
                  <p className="text-xs text-slate-500 py-4">
                    Nenhum item ativo vinculado a esta compra.
                  </p>
                ) : (
                  <ul className="divide-y divide-slate-100">
                    {detailPurchaseItems.map((it) => (
                      <li key={it.id} className="py-2.5 space-y-1.5">
                        <div className="flex items-start justify-between gap-2 text-xs">
                          <div className="min-w-0">
                            <p className="font-medium text-slate-900">
                              {it.canonicalName || it.rawName}
                            </p>
                            {it.canonicalName && it.rawName && it.canonicalName !== it.rawName && (
                              <p className="text-[11px] text-slate-400 truncate">{it.rawName}</p>
                            )}
                          </div>
                          <span className="font-mono tabular-nums font-semibold text-slate-900 shrink-0">
                            {formatCurrencyBrl(it.netItemTotal)}
                          </span>
                        </div>
                        <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-500">
                          <span className="font-mono tabular-nums">
                            {it.quantity} {it.rawUnit} × {formatCurrencyBrl(it.unitPrice)}
                            {it.itemDiscount > 0 && (
                              <span className="text-emerald-700 ml-1.5">
                                (desc. −{formatCurrencyBrl(it.itemDiscount)})
                              </span>
                            )}
                          </span>
                          <select
                            value={it.category || 'Diversos'}
                            disabled={savingItemId === it.id}
                            onChange={(e) => handleInlineItemCategoryChange(it, e.target.value)}
                            aria-label={`Categoria de ${it.canonicalName || it.rawName}`}
                            className="px-2 py-0.5 text-[11px] bg-white border border-slate-300 rounded text-slate-700 disabled:opacity-50"
                          >
                            {!activeCategoryNames.includes(it.category) && it.category && (
                              <option value={it.category}>{it.category}</option>
                            )}
                            {activeCategoryNames.map((name) => (
                              <option key={name} value={name}>
                                {name}
                              </option>
                            ))}
                          </select>
                        </div>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </div>

            <div className="p-5 border-t border-slate-200 bg-slate-50 space-y-1.5 text-xs">
              <div className="flex justify-between text-slate-600">
                <span>Subtotal bruto</span>
                <span className="font-mono tabular-nums">
                  {formatCurrencyBrl(detailPurchase.grossTotal || detailPurchase.totalAmount)}
                </span>
              </div>
              {detailPurchase.receiptGlobalDiscount > 0 && (
                <div className="flex justify-between text-emerald-700">
                  <span>Desconto global</span>
                  <span className="font-mono tabular-nums">
                    −{formatCurrencyBrl(detailPurchase.receiptGlobalDiscount)}
                  </span>
                </div>
              )}
              {detailPurchase.otherCharges > 0 && (
                <div className="flex justify-between text-slate-600">
                  <span>Acréscimos</span>
                  <span className="font-mono tabular-nums">
                    +{formatCurrencyBrl(detailPurchase.otherCharges)}
                  </span>
                </div>
              )}
              <div className="flex justify-between text-sm font-bold text-slate-900 pt-1 border-t border-slate-200">
                <span>Total pago ({detailPurchase.paymentMethod || '—'})</span>
                <span className="font-mono tabular-nums">
                  {formatCurrencyBrl(detailPurchase.totalAmount)}
                </span>
              </div>
              {detailPurchase.changeAmount > 0 && (
                <div className="flex justify-between text-[11px] text-slate-500">
                  <span>Troco</span>
                  <span className="font-mono tabular-nums">
                    {formatCurrencyBrl(detailPurchase.changeAmount)}
                  </span>
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
