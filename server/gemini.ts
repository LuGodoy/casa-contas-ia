import { GoogleGenAI, ThinkingLevel, Type } from '@google/genai';
import { maskSensitiveCpf, normalizeUnit, recalculateItemTotals } from '../src/shared/fiscal.ts';
import {
  DEFAULT_FAMILY_CATEGORIES,
  FiscalModel,
  ProductAliasRecord,
  PurchaseDraft,
  PurchaseItemDraft,
  PurchaseSource,
} from '../src/shared/types.ts';

export const GEMINI_MODEL = (process.env.GEMINI_MODEL || 'gemini-4-hydrogen').trim();
export const GEMINI_FALLBACK_MODEL = (
  process.env.GEMINI_FALLBACK_MODEL || 'gemini-3.1-flash-lite'
).trim();

export function getGeminiModelChain(): string[] {
  return Array.from(new Set([GEMINI_MODEL, GEMINI_FALLBACK_MODEL].filter(Boolean)));
}

let cachedClient: GoogleGenAI | null = null;

export function getGeminiClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    throw new Error(
      'GEMINI_API_KEY não configurada no servidor. Configure a chave no painel Settings > Secrets.'
    );
  }
  if (!cachedClient) {
    cachedClient = new GoogleGenAI({
      apiKey,
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build',
        },
      },
    });
  }
  return cachedClient;
}

function extractErrorInfo(error: unknown): { status?: number; message: string } {
  const err = error as { status?: number; code?: number; message?: string } | null;
  const status = typeof err?.status === 'number' ? err.status : typeof err?.code === 'number' ? err.code : undefined;
  const message = error instanceof Error ? error.message : String(error || '');
  return { status, message };
}

function isNonRetryableAuthError(error: unknown): boolean {
  const { status, message } = extractErrorInfo(error);
  if (status === 401 || status === 403) return true;
  return /API_KEY_INVALID|API key not valid|PERMISSION_DENIED/i.test(message);
}

function isFastFailoverError(error: unknown): boolean {
  const { status, message } = extractErrorInfo(error);
  if (status === 429 || status === 404 || status === 503) return true;
  return /RESOURCE_EXHAUSTED|quota|rate limit|overloaded|UNAVAILABLE|not found|not supported/i.test(
    message
  );
}

function isThinkingConfigError(error: unknown): boolean {
  const { status, message } = extractErrorInfo(error);
  return status === 400 && /thinking|thinkingConfig|thinkingLevel/i.test(message);
}

export async function withGeminiRetry<T>(fn: () => Promise<T>, maxRetries = 2): Promise<T> {
  let lastError: unknown;
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      return await fn();
    } catch (error) {
      lastError = error;
      if (isNonRetryableAuthError(error) || attempt >= maxRetries) {
        break;
      }
      const delayMs = 500 * Math.pow(2, attempt);
      await new Promise((r) => setTimeout(r, delayMs));
    }
  }
  throw lastError;
}

type GenerateContentParams = Parameters<GoogleGenAI['models']['generateContent']>[0];
type GenerateContentResult = Awaited<ReturnType<GoogleGenAI['models']['generateContent']>>;

/**
 * Calls Gemini using the primary model and automatically falls back to
 * GEMINI_FALLBACK_MODEL (default: gemini-3.1-flash-lite) when the primary fails
 * due to instability, rate limits (429), quota exhaustion, or server errors (5xx).
 */
export async function generateContentWithFallback(
  params: Omit<GenerateContentParams, 'model'>,
  options?: { maxRetriesPerModel?: number }
): Promise<GenerateContentResult> {
  const ai = getGeminiClient();
  const models = getGeminiModelChain();
  const maxRetries = options?.maxRetriesPerModel ?? 1;
  let lastError: unknown;

  for (let idx = 0; idx < models.length; idx++) {
    const model = models[idx];
    const hasNext = idx < models.length - 1;
    try {
      return await (async () => {
        let attemptErr: unknown;
        for (let attempt = 0; attempt <= maxRetries; attempt++) {
          try {
            return await ai.models.generateContent({ ...params, model });
          } catch (error) {
            attemptErr = error;
            if (isNonRetryableAuthError(error)) {
              throw error;
            }
            // Some fallback/lite models may not support thinkingConfig; retry once without it.
            if (isThinkingConfigError(error) && params.config && 'thinkingConfig' in params.config) {
              const { thinkingConfig: _omitted, ...restConfig } = params.config as Record<
                string,
                unknown
              >;
              return await ai.models.generateContent({
                ...params,
                model,
                config: restConfig as GenerateContentParams['config'],
              });
            }
            // Fail over immediately to fallback model on 429/quota/503/404
            if (hasNext && isFastFailoverError(error)) {
              throw error;
            }
            if (attempt < maxRetries) {
              const delayMs = 450 * Math.pow(2, attempt);
              await new Promise((r) => setTimeout(r, delayMs));
            }
          }
        }
        throw attemptErr;
      })();
    } catch (error) {
      lastError = error;
      if (isNonRetryableAuthError(error) || !hasNext) {
        throw error;
      }
      const { status, message } = extractErrorInfo(error);
      console.warn(
        `[Gemini Fallback] Modelo "${model}" falhou (${status ?? 'err'}: ${message.slice(
          0,
          140
        )}). Alternando para "${models[idx + 1]}".`
      );
    }
  }

  throw lastError;
}

const receiptExtractionSchema = {
  type: Type.OBJECT,
  properties: {
    storeName: { type: Type.STRING, description: 'Nome fantasia do estabelecimento.' },
    legalName: { type: Type.STRING, description: 'Razão social do emitente se presente.' },
    cnpj: { type: Type.STRING, description: 'CNPJ do estabelecimento (apenas dígitos ou formatado).' },
    address: { type: Type.STRING, description: 'Endereço completo do estabelecimento.' },
    city: { type: Type.STRING, description: 'Município / cidade do estabelecimento.' },
    state: { type: Type.STRING, description: 'Sigla UF (ex: SP, PR, RJ).' },
    fiscalModel: { type: Type.STRING, description: '65 para NFC-e, 59 para CF-e-SAT, ou manual.' },
    fiscalKey: { type: Type.STRING, description: 'Chave de acesso de 44 dígitos, se existir.' },
    nfceNumber: { type: Type.STRING, description: 'Número da nota fiscal.' },
    series: { type: Type.STRING, description: 'Série da nota fiscal.' },
    protocol: { type: Type.STRING, description: 'Protocolo de autorização se existir.' },
    issuedAt: { type: Type.STRING, description: 'Data e hora de emissão em formato ISO ou DD/MM/YYYY HH:mm:ss.' },
    status: { type: Type.STRING, description: 'active ou cancelled_sefaz se constar CANCELADA.' },
    grossTotal: { type: Type.NUMBER, description: 'Valor bruto total antes de descontos globais.' },
    receiptGlobalDiscount: { type: Type.NUMBER, description: 'Desconto global aplicado ao cupom.' },
    otherCharges: { type: Type.NUMBER, description: 'Acréscimos ou frete cobrados na nota.' },
    totalAmount: { type: Type.NUMBER, description: 'Valor total líquido pago pelo cliente.' },
    paymentMethod: { type: Type.STRING, description: 'Forma de pagamento principal (ex: Cartão de Crédito, Débito, PIX, Dinheiro, Vale Alimentação).' },
    amountPaid: { type: Type.NUMBER, description: 'Valor entregue/pago informado no cupom.' },
    changeAmount: { type: Type.NUMBER, description: 'Valor de troco, se houver.' },
    estimatedTaxesTotal: { type: Type.NUMBER, description: 'Valor aproximado dos tributos incidentes (Lei 12.741/2012).' },
    items: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          productCode: { type: Type.STRING, description: 'Código do produto ou EAN.' },
          rawName: { type: Type.STRING, description: 'Descrição exata como aparece na nota.' },
          canonicalName: { type: Type.STRING, description: 'Nome limpo e legível em português para comparação de preços (ex: Leite Integral 1L).' },
          category: { type: Type.STRING, description: 'Uma das categorias da família fornecidas.' },
          quantity: { type: Type.NUMBER, description: 'Quantidade comprada (> 0).' },
          rawUnit: { type: Type.STRING, description: 'Unidade original do cupom (UN, KG, LT, G, ML, CX, PCT, DZ, etc.).' },
          unitPrice: { type: Type.NUMBER, description: 'Preço unitário bruto do item.' },
          itemDiscount: { type: Type.NUMBER, description: 'Desconto específico neste item (0 se não houver).' },
          netItemTotal: { type: Type.NUMBER, description: 'Valor líquido total deste item.' },
        },
        required: ['rawName', 'canonicalName', 'category', 'quantity', 'rawUnit', 'unitPrice', 'netItemTotal'],
      },
    },
  },
  required: ['storeName', 'totalAmount', 'items'],
};

function buildAliasPromptHint(aliases: ProductAliasRecord[]): string {
  if (!aliases || aliases.length === 0) return 'Nenhum alias prévio cadastrado.';
  return aliases
    .slice(0, 60)
    .map((a) => `"${a.rawNameUpper}" => "${a.canonicalName}" (${a.category})`)
    .join('\n');
}

export function normalizeExtractedDraft(
  raw: Record<string, unknown>,
  source: PurchaseSource,
  qrCodeUrl = '',
  aliases: ProductAliasRecord[] = []
): PurchaseDraft {
  const aliasMap = new Map(aliases.map((a) => [a.rawNameUpper.trim().toUpperCase(), a]));
  const rawItems = Array.isArray(raw.items) ? raw.items : [];

  const items: PurchaseItemDraft[] = rawItems.map((entry: Record<string, unknown>) => {
    const rawName = String(entry.rawName || 'Item sem descrição').trim();
    const cached = aliasMap.get(rawName.toUpperCase());
    const rawUnit = String(entry.rawUnit || 'UN').trim();
    const unitInfo = normalizeUnit(rawUnit);
    const quantity = Math.max(0.001, Number(entry.quantity) || 1);
    const unitPrice = Math.max(0, Number(entry.unitPrice) || 0);
    const itemDiscount = Math.max(0, Number(entry.itemDiscount) || 0);
    const netItemTotal =
      Number(entry.netItemTotal) > 0
        ? Number(entry.netItemTotal)
        : Math.max(0, quantity * unitPrice - itemDiscount);

    return recalculateItemTotals({
      productCode: String(entry.productCode || '').trim(),
      rawName,
      canonicalName: cached?.canonicalName || String(entry.canonicalName || rawName).trim(),
      category: cached?.category || String(entry.category || 'Diversos').trim(),
      quantity,
      rawUnit: unitInfo.rawUnit,
      normalizedUnit: cached?.normalizedUnit || unitInfo.normalizedUnit,
      conversionFactor: cached?.conversionFactor || unitInfo.conversionFactor,
      unitPrice: unitPrice > 0 ? unitPrice : netItemTotal / quantity,
      grossItemTotal: quantity * unitPrice,
      itemDiscount,
      netItemTotal,
      unitNormalizedPrice: 0,
    });
  });

  const issuedAtRaw = String(raw.issuedAt || '').trim();
  const modelRaw = String(raw.fiscalModel || '').trim();
  const fiscalModel: FiscalModel =
    modelRaw === '59' ? '59' : modelRaw === '65' ? '65' : source === 'manual' ? 'manual' : '65';

  const itemsSum = items.reduce((acc, it) => acc + it.netItemTotal, 0);
  const totalAmount =
    Number(raw.totalAmount) > 0 ? Number(raw.totalAmount) : Math.round(itemsSum * 100) / 100;

  return {
    fiscalModel,
    fiscalKey: String(raw.fiscalKey || '').replace(/\D/g, '').slice(0, 44),
    nfceNumber: String(raw.nfceNumber || '').trim(),
    series: String(raw.series || '').trim(),
    protocol: String(raw.protocol || '').trim(),
    storeName: String(raw.storeName || 'Estabelecimento não identificado').trim(),
    legalName: String(raw.legalName || '').trim(),
    cnpj: String(raw.cnpj || '').trim(),
    address: String(raw.address || '').trim(),
    city: String(raw.city || '').trim(),
    state: String(raw.state || '').trim().toUpperCase().slice(0, 2),
    issuedAt: issuedAtRaw,
    competenceMonth: '',
    qrCodeUrl,
    source,
    grossTotal: Number(raw.grossTotal) > 0 ? Number(raw.grossTotal) : itemsSum,
    receiptGlobalDiscount: Math.max(0, Number(raw.receiptGlobalDiscount) || 0),
    otherCharges: Math.max(0, Number(raw.otherCharges) || 0),
    totalAmount,
    paymentMethod: String(raw.paymentMethod || 'Não informado').trim(),
    amountPaid: Number(raw.amountPaid) > 0 ? Number(raw.amountPaid) : totalAmount,
    changeAmount: Math.max(0, Number(raw.changeAmount) || 0),
    estimatedTaxesTotal: Math.max(0, Number(raw.estimatedTaxesTotal) || 0),
    duplicateOverrideReason: '',
    status: raw.status === 'cancelled_sefaz' ? 'cancelled_sefaz' : 'active',
    items,
  };
}

export async function extractReceiptFromTextOrHtml(
  rawContent: string,
  categories: string[],
  aliases: ProductAliasRecord[],
  source: PurchaseSource,
  qrCodeUrl = ''
): Promise<PurchaseDraft> {
  const maskedContent = maskSensitiveCpf(rawContent).slice(0, 120000);
  const categoryList =
    categories.length > 0 ? categories : DEFAULT_FAMILY_CATEGORIES.map((c) => c.name);

  const systemInstruction = `Você é um extrator fiscal especialista em NFC-e (modelo 65) e CF-e-SAT (modelo 59) do Brasil.
Extraia o máximo possível de informações da nota fornecida, preservando valores exatos e nunca inventando dados inexistentes.
Regras obrigatórias:
1. Categorize cada item estritamente em uma destas categorias da família: ${categoryList.join(', ')}.
2. Reutilize nomes canônicos e categorias já conhecidos quando corresponderem:
${buildAliasPromptHint(aliases)}
3. Preserve a unidade original (rawUnit: UN, KG, LT, G, ML, CX, PCT, DZ, etc.).
4. Nunca armazene nem retorne CPF de consumidor.
5. Se a nota constar explicitamente como CANCELADA na SEFAZ, defina status="cancelled_sefaz". Caso contrário, status="active".
6. Extraia descontos por item (itemDiscount) e desconto global do cupom (receiptGlobalDiscount) separadamente sem duplicar descontos.
7. Extraia os tributos incidentes estimados (Lei 12.741/2012) em estimatedTaxesTotal.`;

  const response = await generateContentWithFallback({
    contents: `Extraia todos os dados fiscais e itens da nota abaixo:\n\n${maskedContent}`,
    config: {
      systemInstruction,
      responseMimeType: 'application/json',
      responseSchema: receiptExtractionSchema,
      thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
    },
  });

  const parsed = JSON.parse((response.text || '{}').trim()) as Record<string, unknown>;
  return normalizeExtractedDraft(parsed, source, qrCodeUrl, aliases);
}

export async function extractReceiptFromImageOrPdf(
  base64Data: string,
  mimeType: string,
  categories: string[],
  aliases: ProductAliasRecord[]
): Promise<PurchaseDraft> {
  const categoryList =
    categories.length > 0 ? categories : DEFAULT_FAMILY_CATEGORIES.map((c) => c.name);

  const systemInstruction = `Você é um extrator fiscal multimodal de cupons fiscais brasileiros (NFC-e e CF-e-SAT).
Leia a imagem/PDF com atenção máxima e extraia TODOS os dados visíveis: estabelecimento, razão social, CNPJ, endereço, cidade, UF, chave de acesso (44 dígitos), número/série, data/hora, forma de pagamento, troco, descontos, tributos estimados (Lei 12.741) e todos os itens.
Regras:
1. Categorize cada item usando exatamente uma das categorias: ${categoryList.join(', ')}.
2. Dê um canonicalName limpo em português para comparação de preços (ex: "Leite Integral 1L", "Café Torrado e Moído 500g").
3. Nunca extraia ou armazene CPF do consumidor.
4. Reutilize mapeamentos conhecidos quando aplicável:
${buildAliasPromptHint(aliases)}`;

  const response = await generateContentWithFallback({
    contents: {
      parts: [
        { inlineData: { mimeType, data: base64Data } },
        { text: 'Extraia todas as informações fiscais e todos os itens deste cupom fiscal.' },
      ],
    },
    config: {
      systemInstruction,
      responseMimeType: 'application/json',
      responseSchema: receiptExtractionSchema,
      thinkingConfig: { thinkingLevel: ThinkingLevel.MEDIUM },
    },
  });

  const parsed = JSON.parse((response.text || '{}').trim()) as Record<string, unknown>;
  return normalizeExtractedDraft(parsed, 'receipt_photo', '', aliases);
}

export async function categorizeManualItemsWithAi(
  items: { rawName: string; rawUnit?: string }[],
  categories: string[],
  aliases: ProductAliasRecord[]
): Promise<{ rawName: string; canonicalName: string; category: string }[]> {
  const categoryList =
    categories.length > 0 ? categories : DEFAULT_FAMILY_CATEGORIES.map((c) => c.name);

  const schema = {
    type: Type.ARRAY,
    items: {
      type: Type.OBJECT,
      properties: {
        rawName: { type: Type.STRING },
        canonicalName: { type: Type.STRING },
        category: { type: Type.STRING },
      },
      required: ['rawName', 'canonicalName', 'category'],
    },
  };

  const response = await generateContentWithFallback({
    contents: JSON.stringify(items),
    config: {
      systemInstruction: `Normaliza nomes de itens comprados e classifica cada item em uma destas categorias: ${categoryList.join(', ')}.
Mapeamentos existentes:\n${buildAliasPromptHint(aliases)}`,
      responseMimeType: 'application/json',
      responseSchema: schema,
      thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
    },
  });

  return JSON.parse((response.text || '[]').trim()) as {
    rawName: string;
    canonicalName: string;
    category: string;
  }[];
}

export async function generateMonthlyAiInsight(summaryData: Record<string, unknown>): Promise<string> {
  const response = await generateContentWithFallback({
    contents: `Com base exclusivamente nos números reais deste mês da família abaixo, escreva um resumo executivo curto (3 a 4 frases objetivas em português) destacando saldo, principais categorias de gasto, tributos incidentes estimados e uma dica prática de economia.\n\nDados:\n${JSON.stringify(summaryData)}`,
    config: {
      systemInstruction:
        'Você é um consultor financeiro doméstico objetivo. Nunca invente valores não presentes no JSON.',
      thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
    },
  });
  return (response.text || '').trim();
}
