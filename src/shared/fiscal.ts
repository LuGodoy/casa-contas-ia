import {
  APP_TIMEZONE,
  DuplicateMatch,
  FiscalModel,
  NfceQrDecoded,
  NormalizedUnit,
  PurchaseDraft,
  PurchaseItemDraft,
  ValidationIssue,
  ValidationReport,
} from './types.ts';

const IBGE_UF_MAP: Record<string, string> = {
  '11': 'RO', '12': 'AC', '13': 'AM', '14': 'RR', '15': 'PA', '16': 'AP', '17': 'TO',
  '21': 'MA', '22': 'PI', '23': 'CE', '24': 'RN', '25': 'PB', '26': 'PE', '27': 'AL',
  '28': 'SE', '29': 'BA', '31': 'MG', '32': 'ES', '33': 'RJ', '35': 'SP', '41': 'PR',
  '42': 'SC', '43': 'RS', '50': 'MS', '51': 'MT', '52': 'GO', '53': 'DF',
};

export function normalizeTextForMatch(input: string): string {
  return (input || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toUpperCase();
}

export function slugifyCategory(input: string): string {
  return (input || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 60) || 'diversos';
}

export function maskSensitiveCpf(text: string): string {
  if (!text) return '';
  // Mask formatted CPFs (000.000.000-00) and explicit CPF labels with 11 digits
  let out = text.replace(/\b\d{3}\.\d{3}\.\d{3}-\d{2}\b/g, '***.***.***-**');
  out = out.replace(
    /((?:cpf|consumidor|doc(?:umento)?)[:\s\-]{0,20})(\d{11})\b/gi,
    '$1***.***.***-**'
  );
  return out;
}

export function onlyDigits(value: string): string {
  return (value || '').replace(/\D/g, '');
}

export function formatCnpj(cnpj: string): string {
  const d = onlyDigits(cnpj);
  if (d.length !== 14) return cnpj || '';
  return `${d.slice(0, 2)}.${d.slice(2, 5)}.${d.slice(5, 8)}/${d.slice(8, 12)}-${d.slice(12, 14)}`;
}

export function isValidCnpj(cnpj: string): boolean {
  const digits = onlyDigits(cnpj);
  if (digits.length !== 14) return false;
  if (/^(\d)\1{13}$/.test(digits)) return false;

  const calcDigit = (base: string, weights: number[]): number => {
    let sum = 0;
    for (let i = 0; i < weights.length; i++) {
      sum += Number(base[i]) * weights[i];
    }
    const mod = sum % 11;
    return mod < 2 ? 0 : 11 - mod;
  };

  const w1 = [5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2];
  const w2 = [6, 5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2];
  const d1 = calcDigit(digits.slice(0, 12), w1);
  const d2 = calcDigit(digits.slice(0, 13), w2);
  return Number(digits[12]) === d1 && Number(digits[13]) === d2;
}

export function computeMod11CheckDigit(first43: string): number {
  let weight = 2;
  let sum = 0;
  for (let i = first43.length - 1; i >= 0; i--) {
    sum += Number(first43[i]) * weight;
    weight = weight === 9 ? 2 : weight + 1;
  }
  const mod = sum % 11;
  return mod === 0 || mod === 1 ? 0 : 11 - mod;
}

export function validateFiscalKey(rawKey: string): {
  valid: boolean;
  errors: string[];
  ufCode: string;
  ufAbbr: string;
  yearMonth: string;
  cnpj: string;
  cnpjFormatted: string;
  fiscalModel: FiscalModel;
  series: string;
  nfceNumber: string;
} {
  const key = onlyDigits(rawKey);
  const errors: string[] = [];

  if (key.length !== 44) {
    return {
      valid: false,
      errors: [`Chave de acesso deve conter exatamente 44 dígitos (encontrado: ${key.length}).`],
      ufCode: '',
      ufAbbr: '',
      yearMonth: '',
      cnpj: '',
      cnpjFormatted: '',
      fiscalModel: 'manual',
      series: '',
      nfceNumber: '',
    };
  }

  const ufCode = key.slice(0, 2);
  const ufAbbr = IBGE_UF_MAP[ufCode] || '';
  if (!ufAbbr) {
    errors.push(`Código de UF inválido na chave (${ufCode}).`);
  }

  const yy = key.slice(2, 4);
  const mm = key.slice(4, 6);
  const mmNum = Number(mm);
  if (mmNum < 1 || mmNum > 12) {
    errors.push(`Mês inválido na chave de acesso (${mm}).`);
  }
  const yearMonth = `20${yy}-${mm}`;

  const cnpj = key.slice(6, 20);
  if (!isValidCnpj(cnpj)) {
    errors.push(`CNPJ embutido na chave possui dígito verificador inválido (${formatCnpj(cnpj)}).`);
  }

  const modStr = key.slice(20, 22);
  let fiscalModel: FiscalModel = '65';
  if (modStr === '65') fiscalModel = '65';
  else if (modStr === '59') fiscalModel = '59';
  else {
    errors.push(`Modelo fiscal ${modStr} não é NFC-e (65) nem CF-e-SAT (59).`);
  }

  const series = String(Number(key.slice(22, 25)));
  const nfceNumber = String(Number(key.slice(25, 34)));

  const expectedDv = computeMod11CheckDigit(key.slice(0, 43));
  const actualDv = Number(key[43]);
  if (expectedDv !== actualDv) {
    errors.push(`Dígito verificador Módulo 11 inválido na chave (esperado ${expectedDv}, encontrado ${actualDv}).`);
  }

  return {
    valid: errors.length === 0,
    errors,
    ufCode,
    ufAbbr,
    yearMonth,
    cnpj,
    cnpjFormatted: formatCnpj(cnpj),
    fiscalModel,
    series,
    nfceNumber,
  };
}

export function decodeNfceQrCode(input: string): NfceQrDecoded | null {
  const trimmed = (input || '').trim();
  if (!trimmed) return null;

  let isUrl = false;
  let paramP = '';

  try {
    const parsedUrl = new URL(trimmed);
    isUrl = parsedUrl.protocol === 'http:' || parsedUrl.protocol === 'https:';
    paramP =
      parsedUrl.searchParams.get('p') ||
      parsedUrl.searchParams.get('chNFe') ||
      parsedUrl.searchParams.get('chave') ||
      '';
  } catch {
    isUrl = false;
  }

  if (!paramP) {
    // Handle raw pipe-delimited string or raw 44-digit fiscal key
    if (trimmed.includes('|')) {
      paramP = trimmed;
    } else {
      const digits = onlyDigits(trimmed);
      if (digits.length === 44) {
        paramP = digits;
      } else {
        const match44 = trimmed.match(/\b\d{44}\b/);
        if (match44) paramP = match44[0];
      }
    }
  }

  if (!paramP) return null;

  // Decode URL encoding if any remained
  let decodedParam = paramP;
  try {
    decodedParam = decodeURIComponent(paramP);
  } catch {
    decodedParam = paramP;
  }

  const parts = decodedParam.split('|').map((s) => s.trim());
  const rawKey = onlyDigits(parts[0] || '');
  if (rawKey.length !== 44) return null;

  const keyInfo = validateFiscalKey(rawKey);
  const qrVersion = parts[1] || '';
  const envRaw = parts[2] || '';
  const environment: '1' | '2' | '' = envRaw === '1' || envRaw === '2' ? envRaw : '';

  let offlineDay = '';
  let offlineTotal: number | null = null;
  let cscId = '';
  let hash = '';

  // Offline NFC-e v2 has 8 parts: chave|versao|tpAmb|diaEmis|vNF|digVal|idCSC|hash
  if (parts.length >= 7) {
    offlineDay = parts[3] || '';
    const vnf = Number(String(parts[4] || '').replace(',', '.'));
    offlineTotal = Number.isFinite(vnf) && vnf > 0 ? vnf : null;
    cscId = parts[6] || '';
    hash = parts[7] || '';
  } else {
    // Online NFC-e v2 has 5 parts: chave|versao|tpAmb|idCSC|hash
    cscId = parts[3] || '';
    hash = parts[4] || '';
  }

  return {
    rawInput: trimmed,
    isUrl,
    fiscalKey: rawKey,
    qrVersion,
    environment,
    isHomologation: environment === '2',
    cscId,
    hash,
    offlineDay,
    offlineTotal,
    ufCode: keyInfo.ufCode,
    ufAbbr: keyInfo.ufAbbr,
    yearMonth: keyInfo.yearMonth,
    cnpj: keyInfo.cnpj,
    cnpjFormatted: keyInfo.cnpjFormatted,
    fiscalModel: keyInfo.fiscalModel,
    series: keyInfo.series,
    nfceNumber: keyInfo.nfceNumber,
    keyValidation: {
      valid: keyInfo.valid,
      errors: keyInfo.errors,
    },
  };
}

export function normalizeUnit(rawUnit: string): {
  rawUnit: string;
  normalizedUnit: NormalizedUnit;
  conversionFactor: number;
} {
  const clean = normalizeTextForMatch(rawUnit || 'UN').replace(/[^A-Z0-9]/g, '') || 'UN';
  if (clean === 'KG' || clean === 'KILO' || clean === 'QUILO') {
    return { rawUnit: clean, normalizedUnit: 'KG', conversionFactor: 1 };
  }
  if (clean === 'G' || clean === 'GR' || clean === 'GRAMA' || clean === 'GRAMAS') {
    return { rawUnit: clean, normalizedUnit: 'KG', conversionFactor: 0.001 };
  }
  if (clean === 'LT' || clean === 'L' || clean === 'LITRO' || clean === 'LITROS') {
    return { rawUnit: clean, normalizedUnit: 'LT', conversionFactor: 1 };
  }
  if (clean === 'ML') {
    return { rawUnit: clean, normalizedUnit: 'LT', conversionFactor: 0.001 };
  }
  if (clean === 'DZ' || clean === 'DUZIA') {
    return { rawUnit: clean, normalizedUnit: 'UN', conversionFactor: 12 };
  }
  return { rawUnit: clean, normalizedUnit: 'UN', conversionFactor: 1 };
}

export function recalculateItemTotals(item: PurchaseItemDraft): PurchaseItemDraft {
  const unitInfo = normalizeUnit(item.rawUnit);
  const quantity = Math.max(0, Number(item.quantity) || 0);
  const unitPrice = Math.max(0, Number(item.unitPrice) || 0);
  const itemDiscount = Math.max(0, Number(item.itemDiscount) || 0);
  const grossItemTotal = roundMoney(quantity * unitPrice);
  const netItemTotal = roundMoney(Math.max(0, grossItemTotal - itemDiscount));
  const baseQty = quantity * unitInfo.conversionFactor;
  const unitNormalizedPrice = baseQty > 0 ? roundMoney(netItemTotal / baseQty) : unitPrice;

  return {
    ...item,
    quantity,
    rawUnit: unitInfo.rawUnit,
    normalizedUnit: unitInfo.normalizedUnit,
    conversionFactor: unitInfo.conversionFactor,
    unitPrice,
    grossItemTotal,
    itemDiscount,
    netItemTotal,
    unitNormalizedPrice,
  };
}

export function roundMoney(val: number): number {
  return Math.round((Number(val) + Number.EPSILON) * 100) / 100;
}

export function getSaoPauloParts(dateInput?: string | Date): {
  dateOnly: string;
  competenceMonth: string;
  isoLocal: string;
} {
  let d: Date;
  if (!dateInput) {
    d = new Date();
  } else if (dateInput instanceof Date) {
    d = dateInput;
  } else {
    const trimmed = dateInput.trim();
    // Handle DD/MM/YYYY [HH:MM[:SS]] Brazilian format
    const brMatch = trimmed.match(/^(\d{2})\/(\d{2})\/(\d{4})(?:\s+(\d{2}):(\d{2})(?::(\d{2}))?)?/);
    if (brMatch) {
      const [, dd, mm, yyyy, hh = '12', min = '00', ss = '00'] = brMatch;
      return {
        dateOnly: `${yyyy}-${mm}-${dd}`,
        competenceMonth: `${yyyy}-${mm}`,
        isoLocal: `${yyyy}-${mm}-${dd}T${hh}:${min}:${ss}-03:00`,
      };
    }
    // Handle YYYY-MM-DD directly as local Sao Paulo date
    const isoDateOnly = trimmed.match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (isoDateOnly) {
      const [, yyyy, mm, dd] = isoDateOnly;
      return {
        dateOnly: `${yyyy}-${mm}-${dd}`,
        competenceMonth: `${yyyy}-${mm}`,
        isoLocal: `${yyyy}-${mm}-${dd}T12:00:00-03:00`,
      };
    }
    d = new Date(trimmed);
    if (Number.isNaN(d.getTime())) {
      d = new Date();
    }
  }

  const fmt = new Intl.DateTimeFormat('en-CA', {
    timeZone: APP_TIMEZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });
  const parts = Object.fromEntries(fmt.formatToParts(d).map((p) => [p.type, p.value]));
  const yyyy = parts.year;
  const mm = parts.month;
  const dd = parts.day;
  const hh = parts.hour === '24' ? '00' : parts.hour;
  const min = parts.minute;
  const ss = parts.second;

  return {
    dateOnly: `${yyyy}-${mm}-${dd}`,
    competenceMonth: `${yyyy}-${mm}`,
    isoLocal: `${yyyy}-${mm}-${dd}T${hh}:${min}:${ss}-03:00`,
  };
}

export function buildDedupCanonicalString(
  cnpjOrStore: string,
  issuedAt: string,
  totalAmount: number
): string {
  const cnpjDigits = onlyDigits(cnpjOrStore);
  const identifier = cnpjDigits.length === 14 ? cnpjDigits : normalizeTextForMatch(cnpjOrStore);
  const { dateOnly } = getSaoPauloParts(issuedAt);
  const cents = Math.round((Number(totalAmount) || 0) * 100);
  return `${identifier}|${dateOnly}|${cents}`;
}

export async function sha256HexBrowserOrNode(input: string): Promise<string> {
  const enc = new TextEncoder().encode(input);
  const digest = await globalThis.crypto.subtle.digest('SHA-256', enc);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

export function validatePurchaseDraft(
  draft: PurchaseDraft,
  dedupHash: string,
  duplicateMatch: DuplicateMatch | null,
  allowedCategories: string[],
  qrDecoded?: NfceQrDecoded | null
): ValidationReport {
  const issues: ValidationIssue[] = [];
  const normalizedCategories = new Set(allowedCategories.map((c) => normalizeTextForMatch(c)));

  if (!draft.storeName || draft.storeName.trim().length < 2) {
    issues.push({
      severity: 'error',
      code: 'STORE_REQUIRED',
      field: 'storeName',
      message: 'Informe o nome do estabelecimento.',
    });
  }

  if (!draft.issuedAt || !/^\d{4}-\d{2}-\d{2}/.test(draft.issuedAt)) {
    issues.push({
      severity: 'error',
      code: 'DATE_REQUIRED',
      field: 'issuedAt',
      message: 'Informe uma data de compra/emissão válida.',
    });
  }

  const cnpjDigits = onlyDigits(draft.cnpj);
  if (cnpjDigits.length > 0 && !isValidCnpj(cnpjDigits)) {
    issues.push({
      severity: 'error',
      code: 'INVALID_CNPJ',
      field: 'cnpj',
      message: 'O CNPJ informado não passou na validação dos dígitos verificadores.',
    });
  }

  const cleanKey = onlyDigits(draft.fiscalKey);
  if (cleanKey.length > 0) {
    const keyRes = validateFiscalKey(cleanKey);
    if (!keyRes.valid) {
      for (const err of keyRes.errors) {
        issues.push({
          severity: 'error',
          code: 'INVALID_FISCAL_KEY',
          field: 'fiscalKey',
          message: err,
        });
      }
    } else {
      if (cnpjDigits.length === 14 && keyRes.cnpj !== cnpjDigits) {
        issues.push({
          severity: 'warning',
          code: 'CNPJ_MISMATCH_KEY',
          field: 'cnpj',
          message: `CNPJ da nota (${formatCnpj(cnpjDigits)}) difere do CNPJ embutido na chave (${keyRes.cnpjFormatted}).`,
        });
      }
      if (draft.nfceNumber && onlyDigits(draft.nfceNumber) !== onlyDigits(keyRes.nfceNumber)) {
        issues.push({
          severity: 'warning',
          code: 'NUMBER_MISMATCH_KEY',
          field: 'nfceNumber',
          message: `Número da nota (${draft.nfceNumber}) difere do embutido na chave (${keyRes.nfceNumber}).`,
        });
      }
    }
  }

  if (qrDecoded?.isHomologation) {
    issues.push({
      severity: 'error',
      code: 'HOMOLOGATION_RECEIPT',
      field: 'fiscalKey',
      message: 'Este QR Code pertence ao ambiente de homologação (sem validade fiscal).',
    });
  }

  if (draft.status === 'cancelled_sefaz') {
    issues.push({
      severity: 'error',
      code: 'CANCELLED_RECEIPT',
      field: 'status',
      message: 'Notas fiscais canceladas na SEFAZ não podem ser contabilizadas como gastos ativos.',
    });
  }

  if (!draft.items || draft.items.length === 0) {
    issues.push({
      severity: 'error',
      code: 'ITEMS_EMPTY',
      field: 'items',
      message: 'A compra precisa ter pelo menos 1 item listado.',
    });
  }

  let itemsNetSum = 0;
  draft.items.forEach((item, idx) => {
    const lineNum = idx + 1;
    if (!item.rawName.trim()) {
      issues.push({
        severity: 'error',
        code: 'ITEM_NAME_EMPTY',
        field: `items[${idx}].rawName`,
        message: `Item #${lineNum}: descrição original é obrigatória.`,
      });
    }
    if (!item.canonicalName.trim()) {
      issues.push({
        severity: 'error',
        code: 'ITEM_CANONICAL_EMPTY',
        field: `items[${idx}].canonicalName`,
        message: `Item #${lineNum}: nome normalizado é obrigatório.`,
      });
    }
    if (!(item.quantity > 0)) {
      issues.push({
        severity: 'error',
        code: 'ITEM_QTY_INVALID',
        field: `items[${idx}].quantity`,
        message: `Item #${lineNum} (${item.rawName || 'sem nome'}): quantidade deve ser maior que zero.`,
      });
    }
    if (item.unitPrice < 0 || item.itemDiscount < 0 || item.netItemTotal < 0) {
      issues.push({
        severity: 'error',
        code: 'ITEM_NEGATIVE_VALUE',
        field: `items[${idx}].unitPrice`,
        message: `Item #${lineNum}: preços e descontos não podem ser negativos.`,
      });
    }
    if (!item.category.trim()) {
      issues.push({
        severity: 'error',
        code: 'ITEM_CATEGORY_EMPTY',
        field: `items[${idx}].category`,
        message: `Item #${lineNum}: selecione uma categoria.`,
      });
    } else if (
      normalizedCategories.size > 0 &&
      !normalizedCategories.has(normalizeTextForMatch(item.category))
    ) {
      issues.push({
        severity: 'warning',
        code: 'ITEM_UNKNOWN_CATEGORY',
        field: `items[${idx}].category`,
        message: `Item #${lineNum}: categoria "${item.category}" ainda não existe no catálogo e será criada ou ajustada.`,
      });
    }
    itemsNetSum = roundMoney(itemsNetSum + item.netItemTotal);
  });

  const mathExpectedTotal = roundMoney(
    Math.max(0, itemsNetSum - (draft.receiptGlobalDiscount || 0) + (draft.otherCharges || 0))
  );
  const mathDiff = roundMoney(Math.abs((draft.totalAmount || 0) - mathExpectedTotal));

  if (draft.totalAmount < 0 || draft.receiptGlobalDiscount < 0 || draft.otherCharges < 0) {
    issues.push({
      severity: 'error',
      code: 'NEGATIVE_TOTAL',
      field: 'totalAmount',
      message: 'Totais, descontos e acréscimos da nota não podem ser negativos.',
    });
  } else if (mathDiff > 0.02) {
    issues.push({
      severity: 'error',
      code: 'MATH_MISMATCH',
      field: 'totalAmount',
      message: `Divergência matemática de R$ ${mathDiff.toFixed(2)}: soma líquida dos itens (${itemsNetSum.toFixed(2)}) - desconto global (${(draft.receiptGlobalDiscount || 0).toFixed(2)}) + acréscimos (${(draft.otherCharges || 0).toFixed(2)}) = R$ ${mathExpectedTotal.toFixed(2)}, mas total informado é R$ ${(draft.totalAmount || 0).toFixed(2)}.`,
    });
  }

  if (duplicateMatch) {
    if (duplicateMatch.matchType === 'fiscal_key') {
      issues.push({
        severity: 'error',
        code: 'DUPLICATE_FISCAL_KEY',
        field: 'fiscalKey',
        message: `Nota fiscal repetida! Esta chave de acesso já foi registrada em ${duplicateMatch.issuedAt.slice(0, 10)} (${duplicateMatch.storeName}, R$ ${duplicateMatch.totalAmount.toFixed(2)}) por ${duplicateMatch.addedByEmail}.`,
      });
    } else {
      const hasOverride = (draft.duplicateOverrideReason || '').trim().length >= 8;
      issues.push({
        severity: hasOverride ? 'warning' : 'error',
        code: 'DUPLICATE_SIGNATURE',
        field: 'duplicateOverrideReason',
        message: hasOverride
          ? `Possível duplicata liberada com justificativa: "${draft.duplicateOverrideReason.trim()}".`
          : `Compra semelhante já registrada hoje (${duplicateMatch.storeName}, R$ ${duplicateMatch.totalAmount.toFixed(2)} por ${duplicateMatch.addedByEmail}). Se for outra compra real, informe uma justificativa de pelo menos 8 caracteres para confirmar.`,
      });
    }
  }

  const hasErrors = issues.some((i) => i.severity === 'error');
  const hasWarnings = issues.some((i) => i.severity === 'warning');

  return {
    valid: !hasErrors,
    hasErrors,
    hasWarnings,
    mathExpectedTotal,
    mathDiff,
    itemsNetSum,
    dedupHash,
    issues,
    duplicateMatch,
  };
}
