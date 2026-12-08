import crypto from 'node:crypto';
import { FunctionDeclaration, ThinkingLevel, Type } from '@google/genai';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import {
  buildDedupCanonicalString,
  getSaoPauloParts,
  normalizeTextForMatch,
  onlyDigits,
  recalculateItemTotals,
  roundMoney,
  slugifyCategory,
  validatePurchaseDraft,
} from '../src/shared/fiscal.ts';
import {
  PendingChatAction,
  PurchaseDraft,
  PurchaseItemDraft,
} from '../src/shared/types.ts';
import { sha256Hex, VerifiedUserContext } from './auth.ts';
import { GEMINI_MODEL, getGeminiClient, withGeminiRetry } from './gemini.ts';
import {
  buildPurchasePersistencePayload,
  createActiveStorageAdapter,
  StorageAdapter,
} from './storageAdapters.ts';

// Ephemeral HMAC key for confirming Chat IA write actions without trusting prompt text
const PENDING_ACTION_SECRET =
  process.env.PENDING_ACTION_SECRET || crypto.randomBytes(32).toString('hex');

export function signPendingAction(
  action: Omit<PendingChatAction, 'token'>,
  actorUid: string
): PendingChatAction {
  const payloadStr = JSON.stringify({ ...action, actorUid });
  const sig = crypto
    .createHmac('sha256', PENDING_ACTION_SECRET)
    .update(payloadStr)
    .digest('hex');
  const encoded = Buffer.from(payloadStr, 'utf8').toString('base64url');
  return {
    ...action,
    token: `${encoded}.${sig}`,
  };
}

export function verifyPendingActionToken(
  token: string,
  actorUid: string
): Omit<PendingChatAction, 'token'> & { actorUid: string } {
  const [encoded, sig] = (token || '').split('.');
  if (!encoded || !sig) throw new Error('Token de confirmação inválido.');
  const payloadStr = Buffer.from(encoded, 'base64url').toString('utf8');
  const expectedSig = crypto
    .createHmac('sha256', PENDING_ACTION_SECRET)
    .update(payloadStr)
    .digest('hex');
  if (!crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expectedSig))) {
    throw new Error('Assinatura do token de confirmação inválida.');
  }
  const parsed = JSON.parse(payloadStr) as Omit<PendingChatAction, 'token'> & { actorUid: string };
  if (parsed.actorUid !== actorUid) {
    throw new Error('Token de confirmação pertence a outro usuário.');
  }
  if (Date.now() > parsed.expiresAt) {
    throw new Error('O rascunho de confirmação expirou. Solicite novamente no chat.');
  }
  return parsed;
}

export interface McpToolMetadata {
  name: string;
  mode: 'read' | 'prepare' | 'write';
  description: string;
}

export const MCP_TOOLS_CATALOG: McpToolMetadata[] = [
  { name: 'listar_compras', mode: 'read', description: 'Lista compras e notas fiscais por mês ou estabelecimento.' },
  { name: 'buscar_itens', mode: 'read', description: 'Busca itens comprados por nome, categoria, mercado ou mês.' },
  { name: 'obter_resumo_mensal', mode: 'read', description: 'Calcula receitas, despesas, saldo, tributos estimados e alertas de orçamento.' },
  { name: 'comparar_precos_produto', mode: 'read', description: 'Compara preço unitário normalizado (R$/KG, R$/LT, R$/UN) de um produto entre mercados.' },
  { name: 'listar_receitas', mode: 'read', description: 'Lista receitas familiares registradas por mês.' },
  { name: 'listar_categorias', mode: 'read', description: 'Lista categorias da família e seus limites mensais.' },
  { name: 'verificar_duplicidade', mode: 'read', description: 'Verifica se uma chave fiscal (44 dígitos) ou assinatura de compra já existe.' },
  { name: 'estatisticas_estabelecimentos', mode: 'read', description: 'Agrega total gasto e quantidade de visitas por mercado/cidade.' },
  { name: 'validar_e_inserir_compra', mode: 'write', description: 'Valida esquema, matemática e anti-duplicidade e grava compra + itens atomicamente.' },
  { name: 'inserir_receita', mode: 'write', description: 'Valida e grava uma receita familiar no armazenamento ativo.' },
  { name: 'salvar_categoria', mode: 'write', description: 'Cria ou atualiza uma categoria e seu limite mensal.' },
  { name: 'atualizar_item', mode: 'write', description: 'Atualiza categoria ou nome canônico de um item e salva no dicionário de aliases.' },
  { name: 'excluir_compra_logica', mode: 'write', description: 'Marca uma compra e seus itens como excluídos logicamente com log de auditoria.' },
  { name: 'excluir_receita_logica', mode: 'write', description: 'Marca uma receita como excluída logicamente.' },
  { name: 'preparar_receita', mode: 'prepare', description: 'Prepara rascunho de receita com confirmação obrigatória na interface.' },
  { name: 'preparar_categoria', mode: 'prepare', description: 'Prepara rascunho de nova categoria com confirmação obrigatória na interface.' },
];

export function createDocumentedMcpServer(): McpServer {
  const server = new McpServer({
    name: 'casaconta-ia-mcp',
    version: '1.0.0',
  });

  server.tool(
    'obter_resumo_mensal',
    'Retorna receitas, despesas, saldo, tributos incidentes estimados e uso do orçamento.',
    { competenceMonth: z.string().optional() },
    async () => ({ content: [{ type: 'text', text: 'Use /api/mcp/call autenticado com sessão.' }] })
  );

  server.tool(
    'buscar_itens',
    'Busca itens comprados filtrando por nome, categoria, mercado ou mês.',
    {
      query: z.string().optional(),
      category: z.string().optional(),
      competenceMonth: z.string().optional(),
    },
    async () => ({ content: [{ type: 'text', text: 'Use /api/mcp/call autenticado com sessão.' }] })
  );

  return server;
}

export async function computeMonthlySummary(
  adapter: StorageAdapter,
  monthlyBudget: number,
  competenceMonth?: string
) {
  const targetMonth = competenceMonth || getSaoPauloParts().competenceMonth;
  const [purchases, items, incomes, categories] = await Promise.all([
    adapter.listPurchases(targetMonth),
    adapter.listItems(targetMonth),
    adapter.listIncomes(targetMonth),
    adapter.listCategories(),
  ]);

  const activePurchases = purchases.filter((p) => p.status === 'active');
  const activeItems = items.filter((it) => it.status === 'active');
  const activeIncomes = incomes.filter((inc) => inc.status === 'active');

  const totalExpenses = roundMoney(activePurchases.reduce((s, p) => s + p.totalAmount, 0));
  const totalIncomes = roundMoney(activeIncomes.reduce((s, i) => s + i.amount, 0));
  const balance = roundMoney(totalIncomes - totalExpenses);
  const estimatedTaxesTotal = roundMoney(
    activePurchases.reduce((s, p) => s + (p.estimatedTaxesTotal || 0), 0)
  );

  const byCategoryMap = new Map<string, number>();
  for (const it of activeItems) {
    byCategoryMap.set(it.category, roundMoney((byCategoryMap.get(it.category) || 0) + it.netItemTotal));
  }

  const categoryBreakdown = Array.from(byCategoryMap.entries())
    .map(([category, total]) => {
      const catDef = categories.find(
        (c) => normalizeTextForMatch(c.name) === normalizeTextForMatch(category)
      );
      const limit = catDef?.monthlyLimit || 0;
      const pct = limit > 0 ? roundMoney((total / limit) * 100) : 0;
      return {
        category,
        total,
        limit,
        usagePct: pct,
        alertLevel: limit > 0 ? (pct >= 100 ? 'exceeded' : pct >= 80 ? 'warning' : 'ok') : 'none',
      };
    })
    .sort((a, b) => b.total - a.total);

  const globalPct = monthlyBudget > 0 ? roundMoney((totalExpenses / monthlyBudget) * 100) : 0;
  const globalAlertLevel =
    monthlyBudget > 0 ? (globalPct >= 100 ? 'exceeded' : globalPct >= 80 ? 'warning' : 'ok') : 'none';

  return {
    competenceMonth: targetMonth,
    storageMode: adapter.mode,
    totalIncomes,
    totalExpenses,
    balance,
    estimatedTaxesTotal,
    purchasesCount: activePurchases.length,
    itemsCount: activeItems.length,
    incomesCount: activeIncomes.length,
    monthlyBudget,
    globalUsagePct: globalPct,
    globalAlertLevel,
    categoryBreakdown,
  };
}

export async function executeMcpTool(
  toolName: string,
  rawArgs: Record<string, unknown>,
  user: VerifiedUserContext,
  fromChatAgent = false
): Promise<{ result: unknown; pendingAction?: PendingChatAction }> {
  const { adapter, config } = await createActiveStorageAdapter(user);

  switch (toolName) {
    case 'listar_compras': {
      const month = typeof rawArgs.competenceMonth === 'string' ? rawArgs.competenceMonth : undefined;
      const storeQuery =
        typeof rawArgs.storeName === 'string' ? normalizeTextForMatch(rawArgs.storeName) : '';
      const purchases = await adapter.listPurchases(month);
      const filtered = storeQuery
        ? purchases.filter((p) => normalizeTextForMatch(p.storeName).includes(storeQuery))
        : purchases;
      return { result: filtered.slice(0, 100) };
    }

    case 'buscar_itens': {
      const month = typeof rawArgs.competenceMonth === 'string' ? rawArgs.competenceMonth : undefined;
      const q = typeof rawArgs.query === 'string' ? normalizeTextForMatch(rawArgs.query) : '';
      const cat = typeof rawArgs.category === 'string' ? normalizeTextForMatch(rawArgs.category) : '';
      const items = await adapter.listItems(month);
      const filtered = items.filter((it) => {
        if (it.status !== 'active') return false;
        if (
          q &&
          !normalizeTextForMatch(it.canonicalName).includes(q) &&
          !normalizeTextForMatch(it.rawName).includes(q) &&
          !normalizeTextForMatch(it.storeName).includes(q)
        ) {
          return false;
        }
        if (cat && normalizeTextForMatch(it.category) !== cat) return false;
        return true;
      });
      return { result: filtered.slice(0, 150) };
    }

    case 'obter_resumo_mensal': {
      const month = typeof rawArgs.competenceMonth === 'string' ? rawArgs.competenceMonth : undefined;
      const summary = await computeMonthlySummary(adapter, config.monthlyBudget, month);
      return { result: summary };
    }

    case 'comparar_precos_produto': {
      const q = typeof rawArgs.query === 'string' ? normalizeTextForMatch(rawArgs.query) : '';
      const items = (await adapter.listItems()).filter((it) => it.status === 'active');
      const filtered = q
        ? items.filter(
            (it) =>
              normalizeTextForMatch(it.canonicalName).includes(q) ||
              normalizeTextForMatch(it.rawName).includes(q)
          )
        : items;

      const byProduct = new Map<
        string,
        {
          canonicalName: string;
          normalizedUnit: string;
          entries: Array<{
            storeName: string;
            city: string;
            purchasedAt: string;
            unitNormalizedPrice: number;
            rawUnit: string;
            unitPrice: number;
          }>;
        }
      >();

      for (const it of filtered) {
        const key = `${normalizeTextForMatch(it.canonicalName)}|${it.normalizedUnit}`;
        const group = byProduct.get(key) || {
          canonicalName: it.canonicalName,
          normalizedUnit: it.normalizedUnit,
          entries: [],
        };
        group.entries.push({
          storeName: it.storeName,
          city: it.city,
          purchasedAt: it.purchasedAt,
          unitNormalizedPrice: it.unitNormalizedPrice,
          rawUnit: it.rawUnit,
          unitPrice: it.unitPrice,
        });
        byProduct.set(key, group);
      }

      const comparisons = Array.from(byProduct.values())
        .map((g) => {
          const sortedByPrice = [...g.entries].sort(
            (a, b) => a.unitNormalizedPrice - b.unitNormalizedPrice
          );
          const cheapest = sortedByPrice[0];
          const priciest = sortedByPrice[sortedByPrice.length - 1];
          const avgPrice = roundMoney(
            g.entries.reduce((s, e) => s + e.unitNormalizedPrice, 0) / g.entries.length
          );
          return {
            canonicalName: g.canonicalName,
            normalizedUnit: g.normalizedUnit,
            observations: g.entries.length,
            cheapestPrice: cheapest.unitNormalizedPrice,
            cheapestStore: cheapest.storeName,
            highestPrice: priciest.unitNormalizedPrice,
            highestStore: priciest.storeName,
            avgPrice,
            entries: g.entries
              .sort((a, b) => b.purchasedAt.localeCompare(a.purchasedAt))
              .slice(0, 12),
          };
        })
        .sort((a, b) => b.observations - a.observations)
        .slice(0, 40);

      return { result: comparisons };
    }

    case 'listar_receitas': {
      const month = typeof rawArgs.competenceMonth === 'string' ? rawArgs.competenceMonth : undefined;
      return { result: await adapter.listIncomes(month) };
    }

    case 'listar_categorias': {
      return { result: await adapter.listCategories() };
    }

    case 'verificar_duplicidade': {
      const fiscalKey = onlyDigits(String(rawArgs.fiscalKey || ''));
      const cnpjOrStore = String(rawArgs.cnpj || rawArgs.storeName || '');
      const issuedAt = String(rawArgs.issuedAt || '');
      const totalAmount = Number(rawArgs.totalAmount || 0);
      const dedupHash =
        cnpjOrStore && issuedAt
          ? sha256Hex(buildDedupCanonicalString(cnpjOrStore, issuedAt, totalAmount))
          : '';
      const match = await adapter.checkDuplicate(fiscalKey, dedupHash);
      return { result: { duplicateMatch: match, dedupHash } };
    }

    case 'estatisticas_estabelecimentos': {
      const month = typeof rawArgs.competenceMonth === 'string' ? rawArgs.competenceMonth : undefined;
      const purchases = (await adapter.listPurchases(month)).filter((p) => p.status === 'active');
      const map = new Map<string, { storeName: string; visits: number; totalSpent: number }>();
      for (const p of purchases) {
        const key = normalizeTextForMatch(p.storeName);
        const cur = map.get(key) || { storeName: p.storeName, visits: 0, totalSpent: 0 };
        cur.visits += 1;
        cur.totalSpent = roundMoney(cur.totalSpent + p.totalAmount);
        map.set(key, cur);
      }
      return {
        result: Array.from(map.values()).sort((a, b) => b.totalSpent - a.totalSpent),
      };
    }

    case 'preparar_receita': {
      const schema = z.object({
        name: z.string().min(1).max(140),
        amount: z.number().positive(),
        receivedAt: z.string().optional(),
        paymentMethod: z.string().default('PIX'),
        notes: z.string().max(300).default(''),
      });
      const parsed = schema.parse(rawArgs);
      const sp = getSaoPauloParts(parsed.receivedAt);
      const pending = signPendingAction(
        {
          actionType: 'insert_income',
          summary: `Registrar receita "${parsed.name}" de R$ ${parsed.amount.toFixed(2)} via ${parsed.paymentMethod} em ${sp.dateOnly}`,
          payload: {
            name: parsed.name,
            amount: roundMoney(parsed.amount),
            receivedAt: sp.isoLocal,
            competenceMonth: sp.competenceMonth,
            paymentMethod: parsed.paymentMethod,
            notes: parsed.notes,
          },
          expiresAt: Date.now() + 10 * 60 * 1000,
        },
        user.uid
      );
      return {
        result: {
          status: 'AWAITING_USER_CONFIRMATION',
          summary: pending.summary,
        },
        pendingAction: pending,
      };
    }

    case 'preparar_categoria': {
      const schema = z.object({
        name: z.string().min(1).max(60),
        monthlyLimit: z.number().min(0).default(0),
      });
      const parsed = schema.parse(rawArgs);
      const pending = signPendingAction(
        {
          actionType: 'create_category',
          summary: `Criar/atualizar categoria "${parsed.name}" (teto mensal R$ ${parsed.monthlyLimit.toFixed(2)})`,
          payload: parsed,
          expiresAt: Date.now() + 10 * 60 * 1000,
        },
        user.uid
      );
      return {
        result: {
          status: 'AWAITING_USER_CONFIRMATION',
          summary: pending.summary,
        },
        pendingAction: pending,
      };
    }

    case 'validar_e_inserir_compra': {
      if (fromChatAgent) {
        throw new Error('Ferramentas de gravação direta não podem ser executadas pelo modelo sem confirmação na UI.');
      }
      const draft = rawArgs.draft as PurchaseDraft;
      if (!draft) throw new Error('Payload da compra ausente.');

      const spParts = getSaoPauloParts(draft.issuedAt);
      const normalizedDraft: PurchaseDraft = {
        ...draft,
        issuedAt: spParts.isoLocal,
        competenceMonth: spParts.competenceMonth,
        items: (draft.items || []).map((it: PurchaseItemDraft) => recalculateItemTotals(it)),
      };

      const dedupHash = sha256Hex(
        buildDedupCanonicalString(
          normalizedDraft.cnpj || normalizedDraft.storeName,
          normalizedDraft.issuedAt,
          normalizedDraft.totalAmount
        )
      );
      const [categories, dupMatch] = await Promise.all([
        adapter.listCategories(),
        adapter.checkDuplicate(normalizedDraft.fiscalKey, dedupHash),
      ]);

      const report = validatePurchaseDraft(
        normalizedDraft,
        dedupHash,
        dupMatch,
        categories.map((c) => c.name)
      );

      if (!report.valid) {
        const firstErr = report.issues.find((i) => i.severity === 'error');
        throw new Error(firstErr?.message || 'Dados da compra reprovados na validação pré-armazenamento.');
      }

      const { purchase, items } = await buildPurchasePersistencePayload(
        normalizedDraft,
        normalizedDraft.items,
        user,
        categories
      );

      // Ensure any newly used category exists in family catalog and bind its exact categoryId
      const existingCatMap = new Map(
        categories.map((c) => [normalizeTextForMatch(c.name), c.id])
      );
      for (const item of items) {
        const normName = normalizeTextForMatch(item.category);
        const foundId = existingCatMap.get(normName);
        if (foundId) {
          item.categoryId = foundId;
        } else {
          const savedCat = await adapter.upsertCategory(
            {
              name: item.category,
              slug: slugifyCategory(item.category),
              monthlyLimit: 0,
              isDefault: false,
              active: true,
              createdBy: user.email,
            },
            user
          );
          existingCatMap.set(normName, savedCat.id);
          item.categoryId = savedCat.id;
        }
      }

      const auditSummary = `Compra ${purchase.storeName} R$ ${purchase.totalAmount.toFixed(2)} (${items.length} itens)`;
      const res = await adapter.insertPurchaseAtomic(purchase, items, auditSummary);
      return { result: { ...res, validation: report } };
    }

    case 'inserir_receita': {
      if (fromChatAgent) {
        throw new Error('Use preparar_receita no chat para exigir confirmação do usuário.');
      }
      const schema = z.object({
        name: z.string().min(1).max(140),
        amount: z.number().positive(),
        receivedAt: z.string().min(8),
        paymentMethod: z.string().min(1).max(60),
        notes: z.string().max(300).default(''),
      });
      const parsed = schema.parse(rawArgs);
      const sp = getSaoPauloParts(parsed.receivedAt);
      const incomeId = `inc_${sp.dateOnly.replace(/-/g, '')}_${crypto.randomBytes(5).toString('hex')}`;
      const res = await adapter.insertIncome(
        {
          id: incomeId,
          name: parsed.name.trim(),
          amount: roundMoney(parsed.amount),
          receivedAt: sp.isoLocal,
          competenceMonth: sp.competenceMonth,
          paymentMethod: parsed.paymentMethod.trim(),
          notes: parsed.notes.trim(),
          status: 'active',
          addedByUid: user.uid,
          addedByEmail: user.email,
          addedByName: user.displayName,
        },
        user
      );
      return { result: res };
    }

    case 'salvar_categoria': {
      if (fromChatAgent) {
        throw new Error('Use preparar_categoria no chat para exigir confirmação do usuário.');
      }
      const schema = z.object({
        name: z.string().min(1).max(60),
        monthlyLimit: z.number().min(0).default(0),
        active: z.boolean().default(true),
      });
      const parsed = schema.parse(rawArgs);
      const saved = await adapter.upsertCategory(
        {
          name: parsed.name,
          slug: slugifyCategory(parsed.name),
          monthlyLimit: parsed.monthlyLimit,
          isDefault: false,
          active: parsed.active,
          createdBy: user.email,
        },
        user
      );
      return { result: saved };
    }

    case 'atualizar_item': {
      if (fromChatAgent) {
        throw new Error('Edição de itens é feita diretamente pela interface.');
      }
      const schema = z.object({
        itemId: z.string().min(1),
        canonicalName: z.string().min(1).max(120).optional(),
        category: z.string().min(1).max(60).optional(),
      });
      const parsed = schema.parse(rawArgs);
      await adapter.updateItemDetails(
        parsed.itemId,
        { canonicalName: parsed.canonicalName, category: parsed.category },
        user
      );
      return { result: { ok: true } };
    }

    case 'excluir_compra_logica': {
      if (fromChatAgent) {
        throw new Error('Exclusões requerem ação direta na interface.');
      }
      const purchaseId = String(rawArgs.purchaseId || '');
      const reason = String(rawArgs.reason || 'Exclusão solicitada pelo usuário');
      await adapter.softDeletePurchase(purchaseId, user, reason);
      return { result: { ok: true } };
    }

    case 'excluir_receita_logica': {
      if (fromChatAgent) {
        throw new Error('Exclusões requerem ação direta na interface.');
      }
      const incomeId = String(rawArgs.incomeId || '');
      await adapter.softDeleteIncome(incomeId, user);
      return { result: { ok: true } };
    }

    default:
      throw new Error(`Ferramenta MCP desconhecida: ${toolName}`);
  }
}

const CHAT_MCP_FUNCTION_DECLARATIONS: FunctionDeclaration[] = [
  {
    name: 'obter_resumo_mensal',
    description: 'Obtém receitas, despesas, saldo, tributos incidentes estimados e alertas de orçamento do mês.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        competenceMonth: { type: Type.STRING, description: 'Mês no formato YYYY-MM (opcional, padrão mês atual).' },
      },
    },
  },
  {
    name: 'listar_compras',
    description: 'Lista notas fiscais e compras registradas no armazenamento da família.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        competenceMonth: { type: Type.STRING, description: 'Mês no formato YYYY-MM (opcional).' },
        storeName: { type: Type.STRING, description: 'Filtro opcional por nome do estabelecimento.' },
      },
    },
  },
  {
    name: 'buscar_itens',
    description: 'Busca itens comprados por palavra-chave, categoria ou mês.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        query: { type: Type.STRING, description: 'Nome do produto ou estabelecimento.' },
        category: { type: Type.STRING, description: 'Nome da categoria.' },
        competenceMonth: { type: Type.STRING, description: 'Mês YYYY-MM.' },
      },
    },
  },
  {
    name: 'comparar_precos_produto',
    description: 'Compara preços unitários normalizados (R$/KG, R$/LT, R$/UN) de um produto entre mercados.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        query: { type: Type.STRING, description: 'Nome do produto a comparar (ex: leite, café, arroz).' },
      },
    },
  },
  {
    name: 'listar_receitas',
    description: 'Lista as receitas familiares registradas.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        competenceMonth: { type: Type.STRING, description: 'Mês YYYY-MM.' },
      },
    },
  },
  {
    name: 'estatisticas_estabelecimentos',
    description: 'Mostra quanto a família gastou em cada mercado e quantas visitas fez.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        competenceMonth: { type: Type.STRING, description: 'Mês YYYY-MM.' },
      },
    },
  },
  {
    name: 'preparar_receita',
    description: 'Prepara uma receita familiar para que o usuário confirme na interface antes de gravar.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        name: { type: Type.STRING, description: 'Nome da receita (ex: Salário, Freelance).' },
        amount: { type: Type.NUMBER, description: 'Valor em reais (> 0).' },
        receivedAt: { type: Type.STRING, description: 'Data YYYY-MM-DD.' },
        paymentMethod: { type: Type.STRING, description: 'PIX, Transferência, Salário, Dinheiro, Outros.' },
        notes: { type: Type.STRING, description: 'Observação opcional.' },
      },
      required: ['name', 'amount'],
    },
  },
  {
    name: 'preparar_categoria',
    description: 'Prepara criação ou atualização de categoria familiar para confirmação do usuário na interface.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        name: { type: Type.STRING, description: 'Nome da categoria.' },
        monthlyLimit: { type: Type.NUMBER, description: 'Limite mensal em reais (0 para sem limite).' },
      },
      required: ['name'],
    },
  },
];

export async function runMcpChatTurn(
  userMessage: string,
  history: Array<{ role: 'user' | 'model'; text: string }>,
  user: VerifiedUserContext
): Promise<{
  reply: string;
  toolsUsed: string[];
  pendingAction: PendingChatAction | null;
}> {
  const ai = getGeminiClient();
  const todaySp = getSaoPauloParts();
  const systemInstruction = `Você é o assistente financeiro familiar do CasaConta IA.
Hoje é ${todaySp.dateOnly} (fuso America/Sao_Paulo, mês atual ${todaySp.competenceMonth}).
Usuário autenticado: ${user.displayName} (${user.email}).
Regras:
1. SEMPRE consulte os dados reais usando as ferramentas MCP disponíveis antes de responder sobre números, compras, preços, tributos ou receitas.
2. Nunca invente dados. Se não houver registros no período, informe claramente.
3. Ao responder sobre impostos da nota, refira-se sempre como "tributos incidentes estimados (Lei 12.741/2012)".
4. Se o usuário pedir para registrar uma receita ou criar uma categoria, chame preparar_receita ou preparar_categoria e informe que o cartão de confirmação foi gerado abaixo para ele aprovar com um clique.
5. Responda em português claro, objetivo e com valores formatados em R$.`;

  const contents: Array<Record<string, unknown>> = history.slice(-8).map((h) => ({
    role: h.role,
    parts: [{ text: h.text }],
  }));
  contents.push({ role: 'user', parts: [{ text: userMessage }] });

  const toolsUsed: string[] = [];
  let pendingAction: PendingChatAction | null = null;

  for (let round = 0; round < 5; round++) {
    const response = await withGeminiRetry(() =>
      ai.models.generateContent({
        model: GEMINI_MODEL,
        contents: contents as never,
        config: {
          systemInstruction,
          tools: [{ functionDeclarations: CHAT_MCP_FUNCTION_DECLARATIONS }],
          thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
        },
      })
    );

    const calls = response.functionCalls;
    const modelContent = response.candidates?.[0]?.content;
    if (!calls || calls.length === 0) {
      return {
        reply: (response.text || 'Não consegui formular uma resposta neste momento.').trim(),
        toolsUsed: Array.from(new Set(toolsUsed)),
        pendingAction,
      };
    }

    if (modelContent) {
      contents.push(modelContent as unknown as Record<string, unknown>);
    }

    const responseParts: Array<Record<string, unknown>> = [];
    for (const call of calls) {
      const toolName = call.name || '';
      toolsUsed.push(toolName);
      try {
        const exec = await executeMcpTool(
          toolName,
          (call.args || {}) as Record<string, unknown>,
          user,
          true
        );
        if (exec.pendingAction) {
          pendingAction = exec.pendingAction;
        }
        responseParts.push({
          functionResponse: {
            id: call.id,
            name: toolName,
            response: { output: exec.result },
          },
        });
      } catch (err) {
        responseParts.push({
          functionResponse: {
            id: call.id,
            name: toolName,
            response: { error: err instanceof Error ? err.message : String(err) },
          },
        });
      }
    }

    contents.push({ role: 'user', parts: responseParts });
  }

  return {
    reply: 'Consultei os dados, mas a solicitação exigiu muitos passos. Tente perguntar de forma mais específica.',
    toolsUsed: Array.from(new Set(toolsUsed)),
    pendingAction,
  };
}
