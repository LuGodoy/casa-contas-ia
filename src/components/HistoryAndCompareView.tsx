import React, { useMemo, useState } from 'react';
import {
  ChevronDown,
  ChevronRight,
  Database,
  Download,
  Pencil,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import { callMcpTool, downloadTextFile, formatCurrencyBrl } from '../lib/api.ts';
import { normalizeTextForMatch, roundMoney, slugifyCategory } from '../shared/fiscal.ts';
import {
  CategoryRecord,
  IncomeRecord,
  PurchaseItemRecord,
  PurchaseRecord,
  UserRole,
} from '../shared/types.ts';

type SubTab = 'purchases' | 'items' | 'compare' | 'incomes';

interface HistoryAndCompareViewProps {
  purchases: PurchaseRecord[];
  items: PurchaseItemRecord[];
  incomes: IncomeRecord[];
  categories: CategoryRecord[];
  currentUserEmail: string;
  userRole: UserRole;
  highlightedPurchaseId?: string | null;
  onClearHighlight?: () => void;
  onRefresh: () => void;
}

export const HistoryAndCompareView: React.FC<HistoryAndCompareViewProps> = ({
  purchases,
  items,
  incomes,
  categories,
  currentUserEmail,
  userRole,
  highlightedPurchaseId,
  onClearHighlight,
  onRefresh,
}) => {
  const [tab, setTab] = useState<SubTab>('purchases');
  const [searchQuery, setSearchQuery] = useState('');
  const [categoryFilter, setCategoryFilter] = useState('ALL');
  const [selectedPurchase, setSelectedPurchase] = useState<PurchaseRecord | null>(() =>
    highlightedPurchaseId ? purchases.find((p) => p.id === highlightedPurchaseId) || null : null
  );
  const [expandedProduct, setExpandedProduct] = useState<string | null>(null);
  const [editingItemId, setEditingItemId] = useState<string | null>(null);
  const [editCanonical, setEditCanonical] = useState('');
  const [editCategory, setEditCategory] = useState('');
  const [confirmDeletePurchase, setConfirmDeletePurchase] = useState<PurchaseRecord | null>(null);
  const [actionError, setActionError] = useState('');

  const qNorm = normalizeTextForMatch(searchQuery);

  const filteredPurchases = useMemo(() => {
    return purchases.filter((p) => {
      if (p.status === 'deleted') return false;
      if (!qNorm) return true;
      return (
        normalizeTextForMatch(p.storeName).includes(qNorm) ||
        normalizeTextForMatch(p.city).includes(qNorm) ||
        normalizeTextForMatch(p.fiscalKey).includes(qNorm) ||
        normalizeTextForMatch(p.addedByName).includes(qNorm)
      );
    });
  }, [purchases, qNorm]);

  const filteredItems = useMemo(() => {
    return items.filter((it) => {
      if (it.status !== 'active') return false;
      if (categoryFilter !== 'ALL' && normalizeTextForMatch(it.category) !== normalizeTextForMatch(categoryFilter)) {
        return false;
      }
      if (!qNorm) return true;
      return (
        normalizeTextForMatch(it.canonicalName).includes(qNorm) ||
        normalizeTextForMatch(it.rawName).includes(qNorm) ||
        normalizeTextForMatch(it.storeName).includes(qNorm)
      );
    });
  }, [items, categoryFilter, qNorm]);

  const priceComparisons = useMemo(() => {
    const groups = new Map<
      string,
      {
        key: string;
        canonicalName: string;
        normalizedUnit: string;
        entries: PurchaseItemRecord[];
      }
    >();

    for (const it of filteredItems) {
      const key = `${normalizeTextForMatch(it.canonicalName)}|${it.normalizedUnit}`;
      const g = groups.get(key) || {
        key,
        canonicalName: it.canonicalName,
        normalizedUnit: it.normalizedUnit,
        entries: [],
      };
      g.entries.push(it);
      groups.set(key, g);
    }

    return Array.from(groups.values())
      .map((g) => {
        const sorted = [...g.entries].sort((a, b) => a.unitNormalizedPrice - b.unitNormalizedPrice);
        const min = sorted[0];
        const max = sorted[sorted.length - 1];
        const avg = roundMoney(
          g.entries.reduce((s, e) => s + e.unitNormalizedPrice, 0) / g.entries.length
        );
        return {
          ...g,
          minPrice: min.unitNormalizedPrice,
          cheapestStore: min.storeName,
          maxPrice: max.unitNormalizedPrice,
          avgPrice: avg,
          entriesDesc: [...g.entries].sort((a, b) => b.purchasedAt.localeCompare(a.purchasedAt)),
        };
      })
      .sort((a, b) => b.entries.length - a.entries.length);
  }, [filteredItems]);

  const handleSaveItemEdit = async (itemId: string) => {
    setActionError('');
    try {
      await callMcpTool('atualizar_item', {
        itemId,
        canonicalName: editCanonical,
        category: editCategory,
      });
      setEditingItemId(null);
      onRefresh();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Erro ao atualizar item.');
    }
  };

  const handleConfirmDeletePurchase = async () => {
    if (!confirmDeletePurchase) return;
    setActionError('');
    try {
      await callMcpTool('excluir_compra_logica', {
        purchaseId: confirmDeletePurchase.id,
        reason: 'Exclusão solicitada pelo usuário no histórico',
      });
      setConfirmDeletePurchase(null);
      setSelectedPurchase(null);
      onRefresh();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Erro ao excluir compra.');
    }
  };

  const handleDeleteIncome = async (inc: IncomeRecord) => {
    setActionError('');
    try {
      await callMcpTool('excluir_receita_logica', { incomeId: inc.id });
      onRefresh();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Erro ao excluir receita.');
    }
  };

  const handleExportCsv = () => {
    const header = [
      'ID Item',
      'Data',
      'Estabelecimento',
      'Cidade',
      'Produto Original',
      'Nome Normalizado',
      'ID Categoria',
      'Categoria',
      'Qtd',
      'Unid Orig',
      'Preço Unit',
      'Total Líquido',
      'Unid Base',
      'Preço Normalizado',
    ].join(';');
    const rows = filteredItems.map((it) =>
      [
        `"${it.id.replace(/"/g, '""')}"`,
        it.purchasedAt.slice(0, 10),
        `"${it.storeName.replace(/"/g, '""')}"`,
        `"${(it.city || '').replace(/"/g, '""')}"`,
        `"${it.rawName.replace(/"/g, '""')}"`,
        `"${it.canonicalName.replace(/"/g, '""')}"`,
        `"${(it.categoryId || slugifyCategory(it.category || 'Diversos')).replace(/"/g, '""')}"`,
        `"${it.category}"`,
        it.quantity,
        it.rawUnit,
        it.unitPrice.toFixed(2),
        it.netItemTotal.toFixed(2),
        it.normalizedUnit,
        it.unitNormalizedPrice.toFixed(2),
      ].join(';')
    );
    downloadTextFile('casaconta_itens.csv', [header, ...rows].join('\n'), 'text/csv;charset=utf-8;');
  };

  const handleExportMysqlSql = () => {
    const esc = (v: unknown): string =>
      `'${String(v ?? '')
        .replace(/\\/g, '\\\\')
        .replace(/'/g, "\\'")
        .replace(/\r/g, '\\r')
        .replace(/\n/g, '\\n')
        .replace(/\0/g, '')}'`;

    const toMysqlDatetime = (iso: string): string => {
      const m = (iso || '').match(/^(\d{4}-\d{2}-\d{2})(?:[T ](\d{2}:\d{2}:\d{2}))?/);
      return m ? `${m[1]} ${m[2] || '00:00:00'}` : '1970-01-01 00:00:00';
    };

    const catByNorm = new Map(categories.map((c) => [normalizeTextForMatch(c.name), c]));
    const allCats = new Map<string, { id: string; nome: string; slug: string; limite_mensal: number; ativo: number }>();
    for (const c of categories) {
      allCats.set(c.id, {
        id: c.id,
        nome: c.name,
        slug: c.slug || c.id,
        limite_mensal: Number(c.monthlyLimit || 0),
        ativo: c.active === false ? 0 : 1,
      });
    }

    const activeItems = items.filter((it) => it.status !== 'deleted');
    for (const it of activeItems) {
      const catName = (it.category || 'Diversos').trim();
      const matched = catByNorm.get(normalizeTextForMatch(catName));
      const catId = it.categoryId || matched?.id || slugifyCategory(catName);
      if (!allCats.has(catId)) {
        allCats.set(catId, {
          id: catId,
          nome: catName,
          slug: catId,
          limite_mensal: 0,
          ativo: 1,
        });
      }
    }

    const lines: string[] = [
      '-- Exportação CasaConta IA (Firestore -> MySQL)',
      `-- Gerado em: ${new Date().toISOString()}`,
      'SET NAMES utf8mb4;',
      '',
      'CREATE TABLE IF NOT EXISTS categoria (',
      '  id VARCHAR(60) PRIMARY KEY,',
      '  nome VARCHAR(60) NOT NULL,',
      '  slug VARCHAR(60) NOT NULL,',
      '  limite_mensal DECIMAL(12,2) NOT NULL DEFAULT 0.00,',
      '  ativo TINYINT(1) NOT NULL DEFAULT 1',
      ') ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;',
      '',
      'CREATE TABLE IF NOT EXISTS itens_comprados (',
      '  id VARCHAR(128) PRIMARY KEY,',
      '  compra_id VARCHAR(128) NOT NULL,',
      '  categoria_id VARCHAR(60) NOT NULL,',
      '  nome_item VARCHAR(120) NOT NULL,',
      '  nome_original VARCHAR(200) NOT NULL,',
      '  codigo_produto VARCHAR(64) DEFAULT \'\',',
      '  quantidade DECIMAL(12,3) NOT NULL,',
      '  unidade VARCHAR(20) NOT NULL,',
      '  unidade_normalizada VARCHAR(10) NOT NULL,',
      '  preco_unitario DECIMAL(12,4) NOT NULL,',
      '  desconto_item DECIMAL(12,2) NOT NULL DEFAULT 0.00,',
      '  total_liquido DECIMAL(12,2) NOT NULL,',
      '  nome_estabelecimento VARCHAR(160) NOT NULL,',
      '  cidade VARCHAR(80) DEFAULT \'\',',
      '  data_compra DATETIME NOT NULL,',
      '  mes_competencia CHAR(7) NOT NULL,',
      '  status VARCHAR(20) NOT NULL DEFAULT \'active\',',
      '  CONSTRAINT fk_itens_categoria FOREIGN KEY (categoria_id) REFERENCES categoria(id)',
      ') ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;',
      '',
      'CREATE TABLE IF NOT EXISTS receita (',
      '  id VARCHAR(128) PRIMARY KEY,',
      '  nome_receita VARCHAR(140) NOT NULL,',
      '  valor DECIMAL(12,2) NOT NULL,',
      '  data_recebimento DATETIME NOT NULL,',
      '  forma_recebimento VARCHAR(60) NOT NULL,',
      '  mes_competencia CHAR(7) NOT NULL,',
      '  observacoes VARCHAR(300) DEFAULT \'\',',
      '  status VARCHAR(20) NOT NULL DEFAULT \'active\'',
      ') ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;',
      '',
      'START TRANSACTION;',
      '',
    ];

    for (const c of allCats.values()) {
      lines.push(
        `INSERT INTO categoria (id, nome, slug, limite_mensal, ativo) VALUES (${esc(c.id)}, ${esc(c.nome)}, ${esc(c.slug)}, ${c.limite_mensal.toFixed(2)}, ${c.ativo}) ON DUPLICATE KEY UPDATE nome=VALUES(nome), slug=VALUES(slug), limite_mensal=VALUES(limite_mensal), ativo=VALUES(ativo);`
      );
    }

    lines.push('');
    for (const it of activeItems) {
      const catName = (it.category || 'Diversos').trim();
      const matched = catByNorm.get(normalizeTextForMatch(catName));
      const catId = it.categoryId || matched?.id || slugifyCategory(catName);
      lines.push(
        `INSERT INTO itens_comprados (id, compra_id, categoria_id, nome_item, nome_original, codigo_produto, quantidade, unidade, unidade_normalizada, preco_unitario, desconto_item, total_liquido, nome_estabelecimento, cidade, data_compra, mes_competencia, status) VALUES (${esc(it.id)}, ${esc(it.purchaseId)}, ${esc(catId)}, ${esc(it.canonicalName || it.rawName)}, ${esc(it.rawName)}, ${esc(it.productCode || '')}, ${Number(it.quantity || 0).toFixed(3)}, ${esc(it.rawUnit || 'UN')}, ${esc(it.normalizedUnit || 'UN')}, ${Number(it.unitPrice || 0).toFixed(4)}, ${Number(it.itemDiscount || 0).toFixed(2)}, ${Number(it.netItemTotal || 0).toFixed(2)}, ${esc(it.storeName)}, ${esc(it.city || '')}, ${esc(toMysqlDatetime(it.purchasedAt))}, ${esc(it.competenceMonth)}, ${esc(it.status)}) ON DUPLICATE KEY UPDATE categoria_id=VALUES(categoria_id), nome_item=VALUES(nome_item), preco_unitario=VALUES(preco_unitario), total_liquido=VALUES(total_liquido), status=VALUES(status);`
      );
    }

    lines.push('');
    for (const inc of incomes.filter((r) => r.status !== 'deleted')) {
      lines.push(
        `INSERT INTO receita (id, nome_receita, valor, data_recebimento, forma_recebimento, mes_competencia, observacoes, status) VALUES (${esc(inc.id)}, ${esc(inc.name)}, ${Number(inc.amount || 0).toFixed(2)}, ${esc(toMysqlDatetime(inc.receivedAt))}, ${esc(inc.paymentMethod)}, ${esc(inc.competenceMonth)}, ${esc(inc.notes || '')}, ${esc(inc.status)}) ON DUPLICATE KEY UPDATE nome_receita=VALUES(nome_receita), valor=VALUES(valor), data_recebimento=VALUES(data_recebimento), forma_recebimento=VALUES(forma_recebimento), observacoes=VALUES(observacoes), status=VALUES(status);`
      );
    }

    lines.push('', 'COMMIT;', '');
    downloadTextFile('casaconta_mysql.sql', lines.join('\n'), 'application/sql;charset=utf-8;');
  };

  const handleExportJson = () => {
    const payload = {
      exportedAt: new Date().toISOString(),
      purchases,
      items,
      incomes,
      categories,
    };
    downloadTextFile(
      'casaconta_backup.json',
      JSON.stringify(payload, null, 2),
      'application/json;charset=utf-8;'
    );
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl font-bold text-slate-900">
            Histórico, Itens &amp; Comparador
          </h1>
          <p className="text-sm text-slate-600 mt-1">
            Consulte notas fiscais completas, edite aliases de produtos e compare preços por
            unidade normalizada.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={handleExportCsv}
            className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 cursor-pointer"
          >
            <Download className="w-3.5 h-3.5" />
            <span>CSV</span>
          </button>
          <button
            type="button"
            onClick={handleExportMysqlSql}
            className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-emerald-800 bg-emerald-50 border border-emerald-200 rounded-lg hover:bg-emerald-100 cursor-pointer"
          >
            <Database className="w-3.5 h-3.5" />
            <span>SQL (MySQL)</span>
          </button>
          <button
            type="button"
            onClick={handleExportJson}
            className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 cursor-pointer"
          >
            <Download className="w-3.5 h-3.5" />
            <span>Backup JSON</span>
          </button>
        </div>
      </div>

      {actionError && (
        <div className="p-3.5 rounded-lg border border-red-200 bg-red-50 text-xs text-red-800">
          {actionError}
        </div>
      )}

      {/* Tabs + Filters */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
        <div className="inline-flex items-center gap-1 p-1 bg-slate-100 rounded-lg self-start">
          {(
            [
              { id: 'purchases', label: `Notas (${filteredPurchases.length})` },
              { id: 'items', label: `Itens (${filteredItems.length})` },
              { id: 'compare', label: 'Comparador' },
              { id: 'incomes', label: `Receitas (${incomes.filter((i) => i.status === 'active').length})` },
            ] as const
          ).map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => setTab(t.id)}
              className={`px-3 py-1.5 text-xs font-medium rounded-md whitespace-nowrap cursor-pointer ${
                tab === t.id ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <div className="relative">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Buscar mercado, item ou chave..."
              className="pl-9 pr-3 py-2 text-xs bg-white border border-slate-200 rounded-lg w-60 focus:outline-none focus:ring-2 focus:ring-emerald-700"
            />
          </div>

          {(tab === 'items' || tab === 'compare') && (
            <select
              value={categoryFilter}
              onChange={(e) => setCategoryFilter(e.target.value)}
              className="px-3 py-2 text-xs bg-white border border-slate-200 rounded-lg"
            >
              <option value="ALL">Todas as categorias</option>
              {categories.map((c) => (
                <option key={c.id} value={c.name}>
                  {c.name}
                </option>
              ))}
            </select>
          )}
        </div>
      </div>

      {/* TAB 1: PURCHASES */}
      {tab === 'purchases' && (
        <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          {filteredPurchases.length === 0 ? (
            <div className="p-8 text-center text-sm text-slate-500">
              Nenhuma compra encontrada com os filtros atuais.
            </div>
          ) : (
            <div className="divide-y divide-slate-200">
              {filteredPurchases.map((p) => (
                <div
                  key={p.id}
                  onClick={() => {
                    setSelectedPurchase(p);
                    if (onClearHighlight) onClearHighlight();
                  }}
                  className="p-4 hover:bg-slate-50 flex flex-col sm:flex-row sm:items-center justify-between gap-2 cursor-pointer transition-colors"
                >
                  <div className="min-w-0 space-y-1">
                    <div className="font-medium text-sm text-slate-900 truncate">{p.storeName}</div>
                    <div className="text-xs text-slate-500 flex flex-wrap items-center gap-x-2">
                      <span className="font-mono">{p.issuedAt.slice(0, 10)}</span>
                      <span aria-hidden="true">·</span>
                      <span>{p.paymentMethod}</span>
                      <span aria-hidden="true">·</span>
                      <span>{p.itemsCount} itens</span>
                      {p.city && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span>{p.city}</span>
                        </>
                      )}
                      <span aria-hidden="true">·</span>
                      <span>por {p.addedByName}</span>
                    </div>
                  </div>
                  <div className="flex items-center gap-3 shrink-0">
                    <div className="text-right">
                      <div className="text-sm font-mono tabular-nums font-semibold text-slate-900">
                        {formatCurrencyBrl(p.totalAmount)}
                      </div>
                      {p.estimatedTaxesTotal > 0 && (
                        <div className="text-[11px] font-mono tabular-nums text-slate-500">
                          Trib. est.: {formatCurrencyBrl(p.estimatedTaxesTotal)}
                        </div>
                      )}
                    </div>
                    <ChevronRight className="w-4 h-4 text-slate-400" />
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* TAB 2: ITEMS TABLE */}
      {tab === 'items' && (
        <div className="bg-white border border-slate-200 rounded-xl overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="bg-slate-50 border-b border-slate-200 text-slate-600">
                <th className="py-2.5 px-3 font-medium">Data</th>
                <th className="py-2.5 px-3 font-medium">Produto Normalizado</th>
                <th className="py-2.5 px-3 font-medium">Descrição Cupom</th>
                <th className="py-2.5 px-3 font-medium">Categoria</th>
                <th className="py-2.5 px-3 font-medium">Mercado</th>
                <th className="py-2.5 px-3 font-medium text-right">Qtd</th>
                <th className="py-2.5 px-3 font-medium text-right">Líquido</th>
                <th className="py-2.5 px-3 font-medium text-right">Ações</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200">
              {filteredItems.map((it) => {
                const isEditing = editingItemId === it.id;
                return (
                  <tr key={it.id} className="hover:bg-slate-50/70">
                    <td className="py-2.5 px-3 font-mono tabular-nums whitespace-nowrap text-slate-600">
                      {it.purchasedAt.slice(0, 10)}
                    </td>
                    <td className="py-2.5 px-3 font-medium text-slate-900">
                      {isEditing ? (
                        <input
                          type="text"
                          value={editCanonical}
                          onChange={(e) => setEditCanonical(e.target.value)}
                          className="px-2 py-1 border border-slate-300 rounded w-full"
                        />
                      ) : (
                        it.canonicalName
                      )}
                    </td>
                    <td className="py-2.5 px-3 text-slate-500 max-w-[200px] truncate">{it.rawName}</td>
                    <td className="py-2.5 px-3 text-slate-700">
                      {isEditing ? (
                        <select
                          value={editCategory}
                          onChange={(e) => setEditCategory(e.target.value)}
                          className="px-2 py-1 border border-slate-300 rounded"
                        >
                          {categories.map((c) => (
                            <option key={c.id} value={c.name}>
                              {c.name}
                            </option>
                          ))}
                        </select>
                      ) : (
                        it.category
                      )}
                    </td>
                    <td className="py-2.5 px-3 text-slate-600 max-w-[160px] truncate">
                      {it.storeName}
                    </td>
                    <td className="py-2.5 px-3 text-right font-mono tabular-nums whitespace-nowrap">
                      {it.quantity} {it.rawUnit}
                    </td>
                    <td className="py-2.5 px-3 text-right font-mono tabular-nums font-semibold text-slate-900 whitespace-nowrap">
                      {formatCurrencyBrl(it.netItemTotal)}
                    </td>
                    <td className="py-2.5 px-3 text-right whitespace-nowrap">
                      {isEditing ? (
                        <div className="inline-flex gap-2">
                          <button
                            type="button"
                            onClick={() => handleSaveItemEdit(it.id)}
                            className="text-emerald-700 font-semibold cursor-pointer"
                          >
                            Salvar
                          </button>
                          <button
                            type="button"
                            onClick={() => setEditingItemId(null)}
                            className="text-slate-500 cursor-pointer"
                          >
                            Cancelar
                          </button>
                        </div>
                      ) : (
                        <button
                          type="button"
                          onClick={() => {
                            setEditingItemId(it.id);
                            setEditCanonical(it.canonicalName);
                            setEditCategory(it.category);
                          }}
                          className="inline-flex items-center gap-1 text-slate-600 hover:text-emerald-700 cursor-pointer"
                        >
                          <Pencil className="w-3.5 h-3.5" />
                          <span>Editar</span>
                        </button>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {/* TAB 3: PRICE COMPARATOR */}
      {tab === 'compare' && (
        <div className="space-y-3">
          {priceComparisons.length === 0 ? (
            <div className="bg-white border border-slate-200 rounded-xl p-8 text-center text-sm text-slate-500">
              Registre compras com itens para comparar preços entre estabelecimentos.
            </div>
          ) : (
            priceComparisons.map((prod) => {
              const open = expandedProduct === prod.key;
              return (
                <div
                  key={prod.key}
                  className="bg-white border border-slate-200 rounded-xl overflow-hidden"
                >
                  <button
                    type="button"
                    onClick={() => setExpandedProduct(open ? null : prod.key)}
                    className="w-full p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-2 hover:bg-slate-50 text-left cursor-pointer"
                  >
                    <div>
                      <div className="flex items-center gap-2 text-sm font-semibold text-slate-900">
                        {open ? (
                          <ChevronDown className="w-4 h-4 text-slate-400" />
                        ) : (
                          <ChevronRight className="w-4 h-4 text-slate-400" />
                        )}
                        <span>{prod.canonicalName}</span>
                      </div>
                      <div className="text-xs text-slate-500 pl-6 mt-0.5">
                        {prod.entries.length} registros · Unidade base: {prod.normalizedUnit} ·
                        Mais barato em <strong className="text-slate-700">{prod.cheapestStore}</strong>
                      </div>
                    </div>

                    <div className="flex items-center gap-4 pl-6 sm:pl-0 font-mono tabular-nums text-xs">
                      <div>
                        <span className="text-slate-500 block">Mínimo</span>
                        <span className="font-semibold text-emerald-700">
                          {formatCurrencyBrl(prod.minPrice)}/{prod.normalizedUnit}
                        </span>
                      </div>
                      <div>
                        <span className="text-slate-500 block">Média</span>
                        <span className="font-semibold text-slate-800">
                          {formatCurrencyBrl(prod.avgPrice)}/{prod.normalizedUnit}
                        </span>
                      </div>
                      <div>
                        <span className="text-slate-500 block">Máximo</span>
                        <span className="font-semibold text-slate-700">
                          {formatCurrencyBrl(prod.maxPrice)}/{prod.normalizedUnit}
                        </span>
                      </div>
                    </div>
                  </button>

                  {open && (
                    <div className="border-t border-slate-200 bg-slate-50/50 divide-y divide-slate-200">
                      {prod.entriesDesc.map((entry) => (
                        <div
                          key={entry.id}
                          className="px-6 py-2.5 flex items-center justify-between text-xs gap-3"
                        >
                          <div className="text-slate-700">
                            <span className="font-mono text-slate-500 mr-2">
                              {entry.purchasedAt.slice(0, 10)}
                            </span>
                            <span className="font-medium text-slate-900">{entry.storeName}</span>
                            <span className="text-slate-500 ml-2">
                              ({entry.quantity} {entry.rawUnit})
                            </span>
                          </div>
                          <div className="font-mono tabular-nums font-semibold text-slate-900">
                            {formatCurrencyBrl(entry.unitNormalizedPrice)}/{prod.normalizedUnit}
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              );
            })
          )}
        </div>
      )}

      {/* TAB 4: INCOMES */}
      {tab === 'incomes' && (
        <div className="bg-white border border-slate-200 rounded-xl divide-y divide-slate-200">
          {incomes.filter((i) => i.status === 'active').length === 0 ? (
            <div className="p-8 text-center text-sm text-slate-500">
              Nenhuma receita registrada até o momento.
            </div>
          ) : (
            incomes
              .filter((i) => i.status === 'active')
              .map((inc) => {
                const canDelete = userRole === 'admin' || inc.addedByEmail === currentUserEmail;
                return (
                  <div
                    key={inc.id}
                    className="p-4 flex items-center justify-between gap-3 text-sm"
                  >
                    <div>
                      <div className="font-medium text-slate-900">{inc.name}</div>
                      <div className="text-xs text-slate-500 mt-0.5">
                        {inc.receivedAt.slice(0, 10)} · {inc.paymentMethod} · por {inc.addedByName}
                        {inc.notes ? ` · ${inc.notes}` : ''}
                      </div>
                    </div>
                    <div className="flex items-center gap-3">
                      <span className="font-mono tabular-nums font-semibold text-emerald-700">
                        {formatCurrencyBrl(inc.amount)}
                      </span>
                      {canDelete && (
                        <button
                          type="button"
                          onClick={() => handleDeleteIncome(inc)}
                          aria-label="Excluir receita"
                          className="p-1.5 text-slate-400 hover:text-red-700 cursor-pointer"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      )}
                    </div>
                  </div>
                );
              })
          )}
        </div>
      )}

      {/* PURCHASE FULL DETAIL MODAL */}
      {selectedPurchase && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4">
          <div className="w-full max-w-3xl max-h-[90vh] bg-white border border-slate-200 rounded-xl overflow-hidden flex flex-col">
            <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between">
              <div>
                <h2 className="font-display text-lg font-bold text-slate-900">
                  {selectedPurchase.storeName}
                </h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  {selectedPurchase.issuedAt} · {selectedPurchase.paymentMethod} · Registrado por{' '}
                  {selectedPurchase.addedByEmail}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setSelectedPurchase(null)}
                className="p-1.5 text-slate-500 hover:text-slate-900 rounded-lg cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="p-6 overflow-y-auto space-y-5 text-xs">
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-3 p-4 rounded-lg bg-slate-50 border border-slate-200">
                <div>
                  <span className="text-slate-500 block">CNPJ</span>
                  <span className="font-mono text-slate-900">
                    {selectedPurchase.cnpj || 'Não informado'}
                  </span>
                </div>
                <div>
                  <span className="text-slate-500 block">Cidade / UF</span>
                  <span className="text-slate-900">
                    {selectedPurchase.city || '—'} / {selectedPurchase.state || '—'}
                  </span>
                </div>
                <div>
                  <span className="text-slate-500 block">Nº / Série / Mod.</span>
                  <span className="font-mono text-slate-900">
                    {selectedPurchase.nfceNumber || '—'} / {selectedPurchase.series || '—'} ·{' '}
                    {selectedPurchase.fiscalModel}
                  </span>
                </div>
                <div className="col-span-2 sm:col-span-3">
                  <span className="text-slate-500 block">Endereço</span>
                  <span className="text-slate-900">
                    {selectedPurchase.address || 'Não informado'}
                  </span>
                </div>
                <div className="col-span-2 sm:col-span-3">
                  <span className="text-slate-500 block">Chave de Acesso</span>
                  <span className="font-mono text-slate-900 break-all">
                    {selectedPurchase.fiscalKey || 'Sem chave fiscal (lançamento manual/foto)'}
                  </span>
                </div>
                <div>
                  <span className="text-slate-500 block">Total Pago</span>
                  <span className="font-mono font-semibold text-slate-900">
                    {formatCurrencyBrl(selectedPurchase.totalAmount)}
                  </span>
                </div>
                <div>
                  <span className="text-slate-500 block">Descontos / Acrésc.</span>
                  <span className="font-mono text-slate-900">
                    -{formatCurrencyBrl(selectedPurchase.receiptGlobalDiscount)} / +
                    {formatCurrencyBrl(selectedPurchase.otherCharges)}
                  </span>
                </div>
                <div>
                  <span className="text-slate-500 block">Tributos Est. (Lei 12.741)</span>
                  <span className="font-mono text-slate-900">
                    {formatCurrencyBrl(selectedPurchase.estimatedTaxesTotal)}
                  </span>
                </div>
              </div>

              <div className="border border-slate-200 rounded-lg overflow-hidden">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="bg-slate-50 border-b border-slate-200 text-slate-600">
                      <th className="py-2 px-3 font-medium">Item</th>
                      <th className="py-2 px-3 font-medium">Categoria</th>
                      <th className="py-2 px-3 font-medium text-right">Qtd</th>
                      <th className="py-2 px-3 font-medium text-right">Total</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200">
                    {items
                      .filter((it) => it.purchaseId === selectedPurchase.id)
                      .map((it) => (
                        <tr key={it.id}>
                          <td className="py-2 px-3">
                            <div className="font-medium text-slate-900">{it.canonicalName}</div>
                            <div className="text-[11px] text-slate-500">{it.rawName}</div>
                          </td>
                          <td className="py-2 px-3 text-slate-700">{it.category}</td>
                          <td className="py-2 px-3 text-right font-mono tabular-nums">
                            {it.quantity} {it.rawUnit}
                          </td>
                          <td className="py-2 px-3 text-right font-mono tabular-nums font-medium">
                            {formatCurrencyBrl(it.netItemTotal)}
                          </td>
                        </tr>
                      ))}
                  </tbody>
                </table>
              </div>
            </div>

            <div className="px-6 py-4 border-t border-slate-200 flex items-center justify-between">
              {(userRole === 'admin' || selectedPurchase.addedByEmail === currentUserEmail) && (
                <button
                  type="button"
                  onClick={() => setConfirmDeletePurchase(selectedPurchase)}
                  className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-red-700 border border-red-200 rounded-lg hover:bg-red-50 cursor-pointer"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  <span>Excluir Nota (Lógico)</span>
                </button>
              )}
              <button
                type="button"
                onClick={() => setSelectedPurchase(null)}
                className="ml-auto px-4 py-2 text-xs font-medium text-slate-700 border border-slate-300 rounded-lg hover:bg-slate-50 cursor-pointer"
              >
                Fechar
              </button>
            </div>
          </div>
        </div>
      )}

      {/* DELETE CONFIRMATION DIALOG */}
      {confirmDeletePurchase && (
        <div className="fixed inset-0 z-[60] bg-slate-900/60 flex items-center justify-center p-4">
          <div className="max-w-md w-full bg-white border border-slate-200 rounded-xl p-6 space-y-4">
            <h3 className="text-base font-bold text-slate-900">Confirmar exclusão lógica</h3>
            <p className="text-xs text-slate-600 leading-relaxed">
              Deseja marcar a compra <strong>{confirmDeletePurchase.storeName}</strong> (
              {formatCurrencyBrl(confirmDeletePurchase.totalAmount)}) como excluída? Os itens não
              entrarão mais nos totais do Dashboard, e a ação será registrada na trilha de auditoria.
            </p>
            <div className="flex justify-end gap-2.5">
              <button
                type="button"
                onClick={() => setConfirmDeletePurchase(null)}
                className="px-4 py-2 text-xs font-medium text-slate-700 border border-slate-300 rounded-lg cursor-pointer"
              >
                Cancelar
              </button>
              <button
                type="button"
                onClick={handleConfirmDeletePurchase}
                className="px-4 py-2 text-xs font-medium text-white bg-red-700 rounded-lg hover:bg-red-800 cursor-pointer"
              >
                Confirmar Exclusão
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
