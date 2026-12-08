import * as cheerio from 'cheerio';
import {
  decodeNfceQrCode,
  getSaoPauloParts,
  maskSensitiveCpf,
  normalizeUnit,
  onlyDigits,
  recalculateItemTotals,
  roundMoney,
} from '../src/shared/fiscal.ts';
import {
  NfceQrDecoded,
  ProductAliasRecord,
  PurchaseDraft,
  PurchaseItemDraft,
  PurchaseSource,
} from '../src/shared/types.ts';
import {
  categorizeManualItemsWithAi,
  extractReceiptFromTextOrHtml,
  normalizeExtractedDraft,
} from './gemini.ts';
import { validateSefazUrl } from './ssrf.ts';

export interface NfceParseOutcome {
  draft: PurchaseDraft | null;
  qrDecoded: NfceQrDecoded | null;
  wafBlocked: boolean;
  message: string;
}

function parseBrNumber(raw: string): number {
  const cleaned = (raw || '')
    .replace(/[^\d.,-]/g, '')
    .trim();
  if (!cleaned) return 0;
  if (cleaned.includes(',') && cleaned.includes('.')) {
    return Number(cleaned.replace(/\./g, '').replace(',', '.')) || 0;
  }
  if (cleaned.includes(',')) {
    return Number(cleaned.replace(',', '.')) || 0;
  }
  return Number(cleaned) || 0;
}

export function groupRepeatedItems(items: PurchaseItemDraft[]): PurchaseItemDraft[] {
  const grouped = new Map<string, PurchaseItemDraft>();

  for (const rawItem of items) {
    const key = `${(rawItem.productCode || '').trim()}|${rawItem.rawName.trim().toUpperCase()}|${rawItem.rawUnit.trim().toUpperCase()}|${rawItem.unitPrice.toFixed(4)}`;
    const existing = grouped.get(key);
    if (existing) {
      const mergedQty = roundMoney(existing.quantity + rawItem.quantity);
      const mergedDiscount = roundMoney(existing.itemDiscount + rawItem.itemDiscount);
      const mergedNet = roundMoney(existing.netItemTotal + rawItem.netItemTotal);
      grouped.set(
        key,
        recalculateItemTotals({
          ...existing,
          quantity: mergedQty,
          itemDiscount: mergedDiscount,
          grossItemTotal: roundMoney(mergedQty * existing.unitPrice),
          netItemTotal: mergedNet,
        })
      );
    } else {
      grouped.set(key, recalculateItemTotals(rawItem));
    }
  }

  return Array.from(grouped.values());
}

export function isWafBlockedHtml(html: string): boolean {
  const lower = (html || '').toLowerCase();
  const hasWafSignature =
    lower.includes('request rejected') ||
    lower.includes('your support id is') ||
    lower.includes('access denied') ||
    lower.includes('cloudflare') ||
    lower.includes('g-recaptcha') ||
    lower.includes('hcaptcha');
  if (!hasWafSignature) return false;
  // Never misclassify a real saved receipt page that already contains NFC-e item tables
  const hasReceiptMarkers =
    lower.includes('tabresult') ||
    lower.includes('tabmercadorias') ||
    lower.includes('txttit');
  return !hasReceiptMarkers;
}

function decodeQuotedPrintableUtf8(input: string): string {
  const unfolded = input.replace(/=\r?\n/g, '');
  const bytes: number[] = [];
  for (let i = 0; i < unfolded.length; i++) {
    const ch = unfolded[i];
    if (ch === '=' && i + 2 < unfolded.length) {
      const hex = unfolded.slice(i + 1, i + 3);
      if (/^[0-9A-Fa-f]{2}$/.test(hex)) {
        bytes.push(parseInt(hex, 16));
        i += 2;
        continue;
      }
    }
    const code = unfolded.charCodeAt(i);
    if (code < 0x80) {
      bytes.push(code);
    } else {
      const encoded = Buffer.from(unfolded[i], 'utf8');
      for (const b of encoded) bytes.push(b);
    }
  }
  return Buffer.from(bytes).toString('utf8');
}

export function unwrapMhtmlIfNeeded(raw: string): string {
  const text = raw || '';
  const looksLikeMhtml =
    /Content-Type:\s*multipart\//i.test(text) ||
    (/MIME-Version:/i.test(text) && /Content-Transfer-Encoding:\s*(quoted-printable|base64)/i.test(text));
  if (!looksLikeMhtml) return text;

  const boundaryMatch = text.match(/boundary=["']?([^"'\r\n;]+)["']?/i);
  const parts = boundaryMatch
    ? text.split(`--${boundaryMatch[1]}`)
    : text.split(/\r?\n--[^\r\n]+/);

  const htmlChunks: string[] = [];
  for (const part of parts) {
    if (!/Content-Type:\s*text\/html/i.test(part)) continue;
    const headerEndMatch = part.match(/\r?\n\r?\n/);
    if (!headerEndMatch || headerEndMatch.index === undefined) continue;
    const headers = part.slice(0, headerEndMatch.index);
    const body = part.slice(headerEndMatch.index + headerEndMatch[0].length);
    if (/Content-Transfer-Encoding:\s*quoted-printable/i.test(headers)) {
      htmlChunks.push(decodeQuotedPrintableUtf8(body));
    } else if (/Content-Transfer-Encoding:\s*base64/i.test(headers)) {
      htmlChunks.push(Buffer.from(body.replace(/\s+/g, ''), 'base64').toString('utf8'));
    } else {
      htmlChunks.push(body);
    }
  }

  if (htmlChunks.length > 0) {
    // Prefer the chunk containing receipt tables or the largest HTML document
    const preferred =
      htmlChunks.find((c) => /tabResult|tabMercadorias|totalNota|txtTit/i.test(c)) ||
      htmlChunks.sort((a, b) => b.length - a.length)[0];
    return preferred;
  }

  return text;
}

export interface EssentialReceiptContent {
  isHtml: boolean;
  sanitizedHtml: string;
  compactForAi: string;
  wasWafBlocked: boolean;
}

export function extractEssentialReceiptContent(rawInput: string): EssentialReceiptContent {
  const unwrapped = unwrapMhtmlIfNeeded(rawInput);
  const masked = maskSensitiveCpf(unwrapped).trim();
  const isHtml = /<(html|body|div|table|tr|span|p|section|main)\b/i.test(masked);

  if (!isHtml) {
    return {
      isHtml: false,
      sanitizedHtml: masked,
      compactForAi: masked.slice(0, 80000),
      wasWafBlocked: isWafBlockedHtml(masked),
    };
  }

  const wasWafBlocked = isWafBlockedHtml(masked);
  const $ = cheerio.load(masked);

  // Stage 1: Strip scripts, styles, SVGs, images, hidden ASP.NET viewstates & layout chrome
  $(
    'script, style, svg, path, link, meta, noscript, iframe, img, picture, source, video, audio, canvas, nav, footer, input[type="hidden"], input[name^="__"], button'
  )
    .not('a')
    .remove();

  // Remove HTML comments and noisy inline attributes to shrink payload dramatically
  $('*')
    .contents()
    .filter((_, node) => node.type === 'comment')
    .remove();

  $('*').each((_, el) => {
    const attribs = (el as unknown as { attribs?: Record<string, string> }).attribs;
    if (!attribs) return;
    for (const attr of Object.keys(attribs)) {
      if (
        attr === 'style' ||
        attr === 'src' ||
        attr.startsWith('on') ||
        attr.startsWith('data-') ||
        attr === 'aria-hidden'
      ) {
        $(el).removeAttr(attr);
      }
    }
  });

  const sanitizedHtml = $.html();

  // Build focused compact payload for AI (prioritizing semantic SEFAZ containers if present)
  const focusedParts: string[] = [];
  const mainContainer = $('#conteudo, #content, main, .conteudo, form').first();
  if ($('#tabResult, #tabMercadorias, #totalNota, #infos').length > 0) {
    const topo = $('.txtCenter, .txtTopo').first().html();
    if (topo) focusedParts.push(`<div class="header">${topo}</div>`);
    $('#tabResult, #tabMercadorias, #totalNota, #infos').each((_, sec) => {
      const id = $(sec).attr('id') || 'section';
      focusedParts.push(`<section id="${id}">${$(sec).html() || ''}</section>`);
    });
  } else if (mainContainer.length > 0) {
    focusedParts.push(mainContainer.html() || '');
  }

  let compactHtml =
    focusedParts.length > 0 ? focusedParts.join('\n') : $('body').html() || sanitizedHtml;
  compactHtml = compactHtml.replace(/\s{2,}/g, ' ').replace(/>\s+</g, '><').trim();

  // If compact HTML is still large (>75KB), convert DOM tables/blocks to compact structured text
  let compactForAi = compactHtml;
  if (compactForAi.length > 75000) {
    const $compact = cheerio.load(compactHtml);
    const lines: string[] = [];
    $compact('tr, p, li, h1, h2, h3, h4, .txtTopo, .text, #linhaTotal, #infos div').each(
      (_, el) => {
        const line = $compact(el).text().replace(/\s+/g, ' ').trim();
        if (line) lines.push(line);
      }
    );
    const textVersion = lines.join('\n');
    compactForAi =
      textVersion.length > 100
        ? textVersion.slice(0, 75000)
        : $compact.root().text().replace(/\s+/g, ' ').trim().slice(0, 75000);
  }

  return {
    isHtml: true,
    sanitizedHtml,
    compactForAi,
    wasWafBlocked,
  };
}

export function tryDeterministicSefazHtmlParse(
  html: string,
  source: PurchaseSource,
  qrCodeUrl = ''
): Partial<PurchaseDraft> | null {
  const sanitizedHtml = maskSensitiveCpf(html);
  const $ = cheerio.load(sanitizedHtml);

  // SP & PR & compatible state NFC-e table layout (#tabResult tr, #tabMercadorias tr)
  let rows = $('#tabResult tr, #tabMercadorias tr');
  if (rows.length === 0) {
    rows = $('table tr').filter((_, tr) => $(tr).find('.txtTit, .txtTit2').length > 0);
  }
  if (rows.length === 0) return null;

  const storeName =
    $('#u20.txtTopo').first().text().trim() ||
    $('.txtTopo').first().text().trim() ||
    '';

  const textBlocks = $('.txtCenter .text, #conteudo .text')
    .map((_, el) => $(el).text().replace(/\s+/g, ' ').trim())
    .get();

  let cnpj = '';
  let address = '';
  let city = '';
  let state = '';
  for (const blk of textBlocks) {
    const cnpjMatch = blk.match(/CNPJ[:\s]*([\d./-]{14,18})/i);
    if (cnpjMatch && !cnpj) cnpj = cnpjMatch[1];
    if (!address && /\d/.test(blk) && !/CNPJ/i.test(blk) && blk.length > 8) {
      address = blk;
      const cityUfMatch = blk.match(/,\s*([^,]+?)\s*[-,]\s*([A-Z]{2})\s*$/);
      if (cityUfMatch) {
        city = cityUfMatch[1].trim();
        state = cityUfMatch[2].trim();
      }
    }
  }

  const items: PurchaseItemDraft[] = [];
  rows.each((_, row) => {
    const rawName = $(row).find('.txtTit, .txtTit2').first().text().replace(/\s+/g, ' ').trim();
    if (!rawName) return;

    const codeText = $(row).find('.RCod').text();
    const codeMatch = codeText.match(/C[óo]digo[:\s]*(\S+)/i);
    const productCode = codeMatch ? codeMatch[1].replace(/[()]/g, '').trim() : '';

    const qtdText = $(row).find('.Rqtd').text().replace(/Qtde\.?:/i, '').trim();
    const quantity = parseBrNumber(qtdText) || 1;

    const rawUnitText = $(row).find('.RUN').text().replace(/UN:/i, '').trim() || 'UN';
    const unitInfo = normalizeUnit(rawUnitText);

    const unitPriceText = $(row).find('.RvlUnit').text().replace(/Vl\.?\s*Unit\.?:/i, '').trim();
    const unitPrice = parseBrNumber(unitPriceText);

    const totalText = $(row).find('.valor').first().text().trim();
    const netItemTotal = parseBrNumber(totalText) || roundMoney(quantity * unitPrice);

    items.push(
      recalculateItemTotals({
        productCode,
        rawName,
        canonicalName: rawName,
        category: 'Diversos',
        quantity,
        rawUnit: unitInfo.rawUnit,
        normalizedUnit: unitInfo.normalizedUnit,
        conversionFactor: unitInfo.conversionFactor,
        unitPrice: unitPrice > 0 ? unitPrice : roundMoney(netItemTotal / quantity),
        grossItemTotal: roundMoney(quantity * unitPrice),
        itemDiscount: 0,
        netItemTotal,
        unitNormalizedPrice: 0,
      })
    );
  });

  if (items.length === 0) return null;

  const totalAmountStr = $('.totalNumb.txtMax').first().text().trim();
  const totalAmount = parseBrNumber(totalAmountStr);

  let receiptGlobalDiscount = 0;
  let estimatedTaxesTotal = 0;
  let paymentMethod = 'Não informado';
  let amountPaid = totalAmount;
  let changeAmount = 0;

  $('#totalNota #linhaTotal, #totalNota div').each((_, el) => {
    const label = $(el).find('label').text().toLowerCase();
    const valText = $(el).find('.totalNumb').text();
    if (!label || !valText) return;
    if (label.includes('desconto')) {
      receiptGlobalDiscount = parseBrNumber(valText);
    } else if (label.includes('tributos')) {
      estimatedTaxesTotal = parseBrNumber(valText);
    } else if (label.includes('troco')) {
      changeAmount = parseBrNumber(valText);
    } else if (
      label.includes('cart') ||
      label.includes('pix') ||
      label.includes('dinheiro') ||
      label.includes('crédito') ||
      label.includes('débito') ||
      label.includes('vale')
    ) {
      paymentMethod = $(el).find('label').text().replace(/[:\s]+$/, '').trim();
      amountPaid = parseBrNumber(valText) || totalAmount;
    }
  });

  const infosText = $('#infos').text().replace(/\s+/g, ' ');
  const keyMatch = infosText.match(/(\d[\d\s]{42,60}\d)/);
  const fiscalKey = keyMatch ? onlyDigits(keyMatch[1]).slice(0, 44) : '';
  const numMatch = infosText.match(/N[úu]mero:\s*(\d+)/i);
  const seriesMatch = infosText.match(/S[ée]rie:\s*(\d+)/i);
  const dateMatch = infosText.match(/Emiss[ãa]o:\s*(\d{2}\/\d{2}\/\d{4}(?:\s+\d{2}:\d{2}:\d{2})?)/i);
  const protoMatch = infosText.match(/Protocolo de Autoriza[çc][ãa]o:\s*(\d+)/i);
  const isCancelled = /cancelada/i.test($('body').text());

  const spDate = getSaoPauloParts(dateMatch ? dateMatch[1] : undefined);

  return {
    fiscalModel: '65',
    fiscalKey,
    nfceNumber: numMatch ? numMatch[1] : '',
    series: seriesMatch ? seriesMatch[1] : '',
    protocol: protoMatch ? protoMatch[1] : '',
    storeName: storeName || 'Estabelecimento',
    legalName: storeName,
    cnpj,
    address,
    city,
    state,
    issuedAt: spDate.isoLocal,
    competenceMonth: spDate.competenceMonth,
    qrCodeUrl,
    source,
    grossTotal: roundMoney(items.reduce((s, i) => s + i.grossItemTotal, 0)),
    receiptGlobalDiscount,
    otherCharges: 0,
    totalAmount: totalAmount > 0 ? totalAmount : roundMoney(items.reduce((s, i) => s + i.netItemTotal, 0)),
    paymentMethod,
    amountPaid,
    changeAmount,
    estimatedTaxesTotal,
    status: isCancelled ? 'cancelled_sefaz' : 'active',
    items: groupRepeatedItems(items),
  };
}

function mergeQrDecodedIntoDraft(draft: PurchaseDraft, qrDecoded: NfceQrDecoded | null): PurchaseDraft {
  if (!qrDecoded) return draft;
  const spParts = getSaoPauloParts(draft.issuedAt || undefined);
  return {
    ...draft,
    fiscalModel: draft.fiscalModel === 'manual' ? qrDecoded.fiscalModel : draft.fiscalModel,
    fiscalKey: draft.fiscalKey || qrDecoded.fiscalKey,
    cnpj: draft.cnpj || qrDecoded.cnpjFormatted,
    nfceNumber: draft.nfceNumber || qrDecoded.nfceNumber,
    series: draft.series || qrDecoded.series,
    state: draft.state || qrDecoded.ufAbbr,
    issuedAt: spParts.isoLocal,
    competenceMonth: draft.competenceMonth || spParts.competenceMonth || qrDecoded.yearMonth,
    qrCodeUrl: draft.qrCodeUrl || (qrDecoded.isUrl ? qrDecoded.rawInput : ''),
    items: groupRepeatedItems(draft.items),
  };
}

function collectResponseCookies(res: Response, cookieJar: Map<string, string>): void {
  const headersWithGetSetCookie = res.headers as unknown as {
    getSetCookie?: () => string[];
  };
  const setCookies =
    typeof headersWithGetSetCookie.getSetCookie === 'function'
      ? headersWithGetSetCookie.getSetCookie()
      : res.headers.get('set-cookie')
        ? [res.headers.get('set-cookie') as string]
        : [];

  for (const cookieStr of setCookies) {
    const pair = cookieStr.split(';')[0]?.trim();
    if (!pair) continue;
    const eqIdx = pair.indexOf('=');
    if (eqIdx <= 0) continue;
    const name = pair.slice(0, eqIdx).trim();
    const val = pair.slice(eqIdx + 1).trim();
    cookieJar.set(name, val);
  }
}

function formatCookieHeader(cookieJar: Map<string, string>): string {
  return Array.from(cookieJar.entries())
    .map(([k, v]) => `${k}=${v}`)
    .join('; ');
}

function extractMetaRefreshUrl(html: string, baseUrl: string): string | null {
  const match = html.match(
    /<meta[^>]+http-equiv=["']?refresh["']?[^>]+content=["'][^"']*url\s*=\s*([^"'\s>]+)/i
  );
  if (!match?.[1]) return null;
  try {
    return new URL(match[1].replace(/&amp;/g, '&'), baseUrl).toString();
  } catch {
    return null;
  }
}

async function fetchHopWithRetry(
  targetUrl: string,
  headers: Record<string, string>
): Promise<Response> {
  let lastError: unknown;
  for (let attempt = 0; attempt < 3; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 15000);
    try {
      return await fetch(targetUrl, {
        redirect: 'manual',
        signal: controller.signal,
        headers,
      });
    } catch (err) {
      lastError = err;
      if (attempt < 2) {
        await new Promise((resolve) => setTimeout(resolve, 350 * (attempt + 1)));
      }
    } finally {
      clearTimeout(timer);
    }
  }
  throw lastError;
}

async function fetchSefazHtmlWithSession(
  initialUrl: URL
): Promise<{ html: string; status: number; finalUrl: string }> {
  const cookieJar = new Map<string, string>();
  let currentUrl = initialUrl;
  const maxHops = 5;

  for (let hop = 0; hop <= maxHops; hop++) {
    const cookieHeader = formatCookieHeader(cookieJar);
    // Clean headers first: SEFAZ SP (F5 BIG-IP ASM) rejects spoofed Chrome User-Agent/Referer on Node TLS
    const cleanHeaders: Record<string, string> = {
      Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
      'Accept-Language': 'pt-BR,pt;q=0.9',
      Connection: 'close',
      ...(cookieHeader ? { Cookie: cookieHeader } : {}),
    };

    let res = await fetchHopWithRetry(currentUrl.toString(), cleanHeaders);
    collectResponseCookies(res, cookieJar);

    if (res.status >= 300 && res.status < 400) {
      const location = res.headers.get('location');
      if (!location) {
        return { html: '', status: res.status, finalUrl: currentUrl.toString() };
      }
      const nextTarget = new URL(location, currentUrl.toString()).toString();
      currentUrl = await validateSefazUrl(nextTarget);
      continue;
    }

    let html = await res.text();

    // Fallback: if a non-SP state portal rejects default Node headers, retry once with browser UA
    if (res.status === 403 || isWafBlockedHtml(html)) {
      const updatedCookieHeader = formatCookieHeader(cookieJar);
      const browserHeaders: Record<string, string> = {
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
        Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        'Accept-Language': 'pt-BR,pt;q=0.9',
        Connection: 'close',
        ...(updatedCookieHeader ? { Cookie: updatedCookieHeader } : {}),
      };
      const retryRes = await fetchHopWithRetry(currentUrl.toString(), browserHeaders);
      collectResponseCookies(retryRes, cookieJar);
      if (retryRes.status >= 300 && retryRes.status < 400) {
        const location = retryRes.headers.get('location');
        if (location) {
          const nextTarget = new URL(location, currentUrl.toString()).toString();
          currentUrl = await validateSefazUrl(nextTarget);
          continue;
        }
      }
      res = retryRes;
      html = await retryRes.text();
    }

    const metaRefreshTarget =
      res.status >= 200 && res.status < 300 && html.length < 4000
        ? extractMetaRefreshUrl(html, currentUrl.toString())
        : null;
    if (metaRefreshTarget && hop < maxHops) {
      currentUrl = await validateSefazUrl(metaRefreshTarget);
      continue;
    }

    return { html, status: res.status, finalUrl: currentUrl.toString() };
  }

  return { html: '', status: 508, finalUrl: currentUrl.toString() };
}

async function enrichDeterministicDraftWithAi(
  deterministic: Partial<PurchaseDraft>,
  categories: string[],
  aliases: ProductAliasRecord[],
  source: PurchaseSource,
  qrCodeUrl: string
): Promise<PurchaseDraft> {
  const baseDraft = normalizeExtractedDraft(
    deterministic as Record<string, unknown>,
    source,
    qrCodeUrl,
    aliases
  );
  if (baseDraft.items.length === 0) return baseDraft;

  try {
    const categorized = await categorizeManualItemsWithAi(
      baseDraft.items.map((it) => ({ rawName: it.rawName, rawUnit: it.rawUnit })),
      categories,
      aliases
    );
    const aiMap = new Map(
      categorized.map((c) => [c.rawName.trim().toUpperCase(), c])
    );
    const aliasMap = new Map(
      aliases.map((a) => [a.rawNameUpper.trim().toUpperCase(), a])
    );

    const enrichedItems = baseDraft.items.map((item) => {
      const upper = item.rawName.trim().toUpperCase();
      const alias = aliasMap.get(upper);
      const aiMatch = aiMap.get(upper);
      return recalculateItemTotals({
        ...item,
        canonicalName:
          alias?.canonicalName ||
          aiMatch?.canonicalName ||
          item.canonicalName ||
          item.rawName,
        category:
          alias?.category ||
          aiMatch?.category ||
          item.category ||
          'Diversos',
      });
    });

    return {
      ...baseDraft,
      items: enrichedItems,
    };
  } catch {
    return baseDraft;
  }
}

export async function processQrOrUrlInput(
  rawInput: string,
  categories: string[],
  aliases: ProductAliasRecord[]
): Promise<NfceParseOutcome> {
  const qrDecoded = decodeNfceQrCode(rawInput);

  if (!qrDecoded || !qrDecoded.isUrl) {
    return {
      draft: null,
      qrDecoded,
      wafBlocked: false,
      message: qrDecoded
        ? 'Chave de acesso decodificada. Baixe/envie o HTML da nota, cole o conteúdo ou envie a foto do cupom para completar os itens.'
        : 'Não foi possível identificar uma URL NFC-e ou chave de 44 dígitos válida.',
    };
  }

  let validatedUrl: URL;
  try {
    validatedUrl = await validateSefazUrl(rawInput);
  } catch (err) {
    return {
      draft: null,
      qrDecoded,
      wafBlocked: false,
      message: err instanceof Error ? err.message : 'URL bloqueada pela política de segurança.',
    };
  }

  try {
    const { html, status, finalUrl } = await fetchSefazHtmlWithSession(validatedUrl);
    const essential = extractEssentialReceiptContent(html);

    if (!html || essential.wasWafBlocked || (status === 403 && !essential.compactForAi)) {
      return {
        draft: null,
        qrDecoded,
        wafBlocked: true,
        message:
          'O portal da SEFAZ rejeitou o download automático pelo servidor em nuvem (proteção WAF). Os dados fiscais do QR Code já foram decodificados abaixo: abra a nota no navegador, salve/baixe o HTML (.html ou .mhtml) ou copie o conteúdo e envie aqui para limparmos e extrairmos os dados importantes.',
      };
    }

    const deterministic = tryDeterministicSefazHtmlParse(
      essential.sanitizedHtml,
      'qr_nfce',
      finalUrl
    );
    if (deterministic && deterministic.items && deterministic.items.length > 0) {
      const merged = await enrichDeterministicDraftWithAi(
        deterministic,
        categories,
        aliases,
        'qr_nfce',
        finalUrl
      );

      return {
        draft: mergeQrDecodedIntoDraft(merged, qrDecoded),
        qrDecoded,
        wafBlocked: false,
        message: 'HTML essencial da SEFAZ baixado e dados importantes extraídos com sucesso!',
      };
    }

    const aiDraft = await extractReceiptFromTextOrHtml(
      essential.compactForAi,
      categories,
      aliases,
      'qr_nfce',
      finalUrl
    );
    return {
      draft: mergeQrDecodedIntoDraft(aiDraft, qrDecoded),
      qrDecoded,
      wafBlocked: false,
      message: 'HTML da nota limpo e extraído via IA com sucesso!',
    };
  } catch (err) {
    return {
      draft: null,
      qrDecoded,
      wafBlocked: true,
      message:
        err instanceof Error
          ? `Não foi possível baixar o HTML da SEFAZ diretamente (${err.message}). Abra o link no seu aparelho, baixe o HTML (.html/.mhtml) ou copie o conteúdo da nota e envie abaixo.`
          : 'Falha ao consultar portal SEFAZ.',
    };
  }
}

export async function processPastedReceiptInput(
  pastedContent: string,
  categories: string[],
  aliases: ProductAliasRecord[],
  qrDecoded: NfceQrDecoded | null
): Promise<PurchaseDraft> {
  const essential = extractEssentialReceiptContent(pastedContent);
  const qrUrl = qrDecoded?.isUrl ? qrDecoded.rawInput : '';

  if (essential.wasWafBlocked) {
    throw new Error(
      'O conteúdo enviado corresponde à página de bloqueio da SEFAZ (Request Rejected/WAF), e não à nota fiscal. Abra a nota no seu navegador, aguarde carregar os itens e então baixe o HTML ou copie o conteúdo.'
    );
  }

  if (essential.isHtml) {
    const det = tryDeterministicSefazHtmlParse(essential.sanitizedHtml, 'sefaz_paste', qrUrl);
    if (det && det.items && det.items.length > 0) {
      const merged = await enrichDeterministicDraftWithAi(
        det,
        categories,
        aliases,
        'sefaz_paste',
        qrUrl
      );
      return mergeQrDecodedIntoDraft(merged, qrDecoded);
    }
  }

  const aiDraft = await extractReceiptFromTextOrHtml(
    essential.compactForAi,
    categories,
    aliases,
    'sefaz_paste',
    qrUrl
  );
  return mergeQrDecodedIntoDraft(aiDraft, qrDecoded);
}
