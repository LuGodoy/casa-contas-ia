import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildDedupCanonicalString,
  decodeNfceQrCode,
  maskSensitiveCpf,
  recalculateItemTotals,
  sha256HexBrowserOrNode,
  validateFiscalKey,
  validatePurchaseDraft,
} from '../src/shared/fiscal.ts';
import { PurchaseDraft } from '../src/shared/types.ts';
import {
  extractEssentialReceiptContent,
  groupRepeatedItems,
  isWafBlockedHtml,
  tryDeterministicSefazHtmlParse,
  unwrapMhtmlIfNeeded,
} from '../server/nfceParser.ts';
import { validateSefazUrl } from '../server/ssrf.ts';

const REAL_SP_QR_URL =
  'https://www.nfce.fazenda.sp.gov.br/NFCeConsultaPublica/Paginas/ConsultaQRCode.aspx?p=35261216881767001340653070000403101000816443%7C2%7C1%7C1%7Cc41b26402a6e62392006f3bdc8f2acaa29e5b341';

test('decodifica URL real da NFC-e SP e valida Módulo 11 e CNPJ', () => {
  const decoded = decodeNfceQrCode(REAL_SP_QR_URL);
  assert.ok(decoded, 'QR Code deve ser decodificado');
  assert.equal(decoded.fiscalKey, '35261216881767001340653070000403101000816443');
  assert.equal(decoded.ufAbbr, 'SP');
  assert.equal(decoded.cnpjFormatted, '16.881.767/0013-40');
  assert.equal(decoded.fiscalModel, '65');
  assert.equal(decoded.series, '307');
  assert.equal(decoded.nfceNumber, '40310');
  assert.equal(decoded.environment, '1');
  assert.equal(decoded.isHomologation, false);
  assert.equal(decoded.keyValidation.valid, true);
});

test('rejeita chave de acesso com dígito verificador Módulo 11 adulterado', () => {
  const tampered = '35261216881767001340653070000403101000816444';
  const result = validateFiscalKey(tampered);
  assert.equal(result.valid, false);
  assert.ok(result.errors.some((e) => e.includes('Módulo 11')));
});

test('reconciliação matemática valida soma líquida dos itens sem dupla contagem de desconto', async () => {
  const item1 = recalculateItemTotals({
    productCode: '1',
    rawName: 'LEITE INTEGRAL 1L',
    canonicalName: 'Leite Integral',
    category: 'Alimentação',
    quantity: 2,
    rawUnit: 'LT',
    normalizedUnit: 'LT',
    conversionFactor: 1,
    unitPrice: 5.5,
    grossItemTotal: 11.0,
    itemDiscount: 1.0,
    netItemTotal: 10.0,
    unitNormalizedPrice: 5.0,
  });

  const item2 = recalculateItemTotals({
    productCode: '2',
    rawName: 'CAFE TORRADO 500G',
    canonicalName: 'Café Torrado',
    category: 'Alimentação',
    quantity: 500,
    rawUnit: 'G',
    normalizedUnit: 'KG',
    conversionFactor: 0.001,
    unitPrice: 0.04,
    grossItemTotal: 20.0,
    itemDiscount: 0,
    netItemTotal: 20.0,
    unitNormalizedPrice: 40.0,
  });

  const draft: PurchaseDraft = {
    fiscalModel: '65',
    fiscalKey: '35261216881767001340653070000403101000816443',
    nfceNumber: '40310',
    series: '307',
    protocol: '',
    storeName: 'Supermercado Modelo',
    legalName: 'Supermercado Modelo LTDA',
    cnpj: '16.881.767/0013-40',
    address: 'Rua Teste, 100',
    city: 'São Paulo',
    state: 'SP',
    issuedAt: '2026-12-03T10:30:00-03:00',
    competenceMonth: '2026-12',
    qrCodeUrl: REAL_SP_QR_URL,
    source: 'qr_nfce',
    grossTotal: 31.0,
    receiptGlobalDiscount: 2.0,
    otherCharges: 0,
    totalAmount: 28.0, // (10 + 20) - 2 = 28.00
    paymentMethod: 'Cartão de Crédito',
    amountPaid: 28.0,
    changeAmount: 0,
    estimatedTaxesTotal: 4.5,
    duplicateOverrideReason: '',
    status: 'active',
    items: [item1, item2],
  };

  const dedupHash = await sha256HexBrowserOrNode(
    buildDedupCanonicalString(draft.cnpj, draft.issuedAt, draft.totalAmount)
  );
  const okReport = validatePurchaseDraft(draft, dedupHash, null, ['Alimentação']);
  assert.equal(okReport.valid, true);
  assert.equal(okReport.mathDiff, 0);

  const badReport = validatePurchaseDraft(
    { ...draft, totalAmount: 29.5 },
    dedupHash,
    null,
    ['Alimentação']
  );
  assert.equal(badReport.valid, false);
  assert.ok(badReport.issues.some((i) => i.code === 'MATH_MISMATCH'));
});

test('anti-duplicidade bloqueia chave fiscal repetida e exige justificativa em assinatura duplicada', () => {
  const item = recalculateItemTotals({
    productCode: '',
    rawName: 'RAÇÃO CÃO 1KG',
    canonicalName: 'Ração Cão',
    category: 'Cachorro',
    quantity: 1,
    rawUnit: 'KG',
    normalizedUnit: 'KG',
    conversionFactor: 1,
    unitPrice: 25,
    grossItemTotal: 25,
    itemDiscount: 0,
    netItemTotal: 25,
    unitNormalizedPrice: 25,
  });

  const baseDraft: PurchaseDraft = {
    fiscalModel: 'manual',
    fiscalKey: '',
    nfceNumber: '',
    series: '',
    protocol: '',
    storeName: 'Pet Shop Amigo',
    legalName: '',
    cnpj: '',
    address: '',
    city: 'Campinas',
    state: 'SP',
    issuedAt: '2026-12-03T11:00:00-03:00',
    competenceMonth: '2026-12',
    qrCodeUrl: '',
    source: 'manual',
    grossTotal: 25,
    receiptGlobalDiscount: 0,
    otherCharges: 0,
    totalAmount: 25,
    paymentMethod: 'PIX',
    amountPaid: 25,
    changeAmount: 0,
    estimatedTaxesTotal: 0,
    duplicateOverrideReason: 'Compra adicional no mesmo dia para o segundo cachorro',
    status: 'active',
    items: [item],
  };

  // Hard block on fiscal_key even with override reason
  const hardDup = validatePurchaseDraft(
    baseDraft,
    'a'.repeat(64),
    {
      matchType: 'fiscal_key',
      existingPurchaseId: 'pur_1',
      storeName: 'Pet Shop Amigo',
      totalAmount: 25,
      issuedAt: '2026-12-03T11:00:00-03:00',
      addedByEmail: 'luregistro@gmail.com',
    },
    ['Cachorro']
  );
  assert.equal(hardDup.valid, false);
  assert.ok(hardDup.issues.some((i) => i.code === 'DUPLICATE_FISCAL_KEY'));

  // Soft block on signature without reason
  const sigWithoutReason = validatePurchaseDraft(
    { ...baseDraft, duplicateOverrideReason: '' },
    'a'.repeat(64),
    {
      matchType: 'signature',
      existingPurchaseId: 'pur_1',
      storeName: 'Pet Shop Amigo',
      totalAmount: 25,
      issuedAt: '2026-12-03T11:00:00-03:00',
      addedByEmail: 'luregistro@gmail.com',
    },
    ['Cachorro']
  );
  assert.equal(sigWithoutReason.valid, false);
  assert.ok(sigWithoutReason.issues.some((i) => i.code === 'DUPLICATE_SIGNATURE'));

  // Allowed with explicit justification (>= 8 chars)
  const sigWithReason = validatePurchaseDraft(
    baseDraft,
    'a'.repeat(64),
    {
      matchType: 'signature',
      existingPurchaseId: 'pur_1',
      storeName: 'Pet Shop Amigo',
      totalAmount: 25,
      issuedAt: '2026-12-03T11:00:00-03:00',
      addedByEmail: 'luregistro@gmail.com',
    },
    ['Cachorro']
  );
  assert.equal(sigWithReason.valid, true);
  assert.equal(sigWithReason.hasWarnings, true);
});

test('LGPD mascara CPF do consumidor antes de envio para IA ou armazenamento', () => {
  const raw = 'Consumidor CPF: 123.456.789-00 | Doc: 98765432100 | Total R$ 50,00';
  const masked = maskSensitiveCpf(raw);
  assert.equal(masked.includes('123.456.789-00'), false);
  assert.equal(masked.includes('98765432100'), false);
  assert.ok(masked.includes('***.***.***-**'));
});

test('agrupamento de itens repetidos no mesmo cupom e detecção de WAF SEFAZ', () => {
  const grouped = groupRepeatedItems([
    {
      productCode: '100',
      rawName: 'BANANA PRATA',
      canonicalName: 'Banana Prata',
      category: 'Alimentação',
      quantity: 1.5,
      rawUnit: 'KG',
      normalizedUnit: 'KG',
      conversionFactor: 1,
      unitPrice: 6.0,
      grossItemTotal: 9.0,
      itemDiscount: 0,
      netItemTotal: 9.0,
      unitNormalizedPrice: 6.0,
    },
    {
      productCode: '100',
      rawName: 'BANANA PRATA',
      canonicalName: 'Banana Prata',
      category: 'Alimentação',
      quantity: 0.5,
      rawUnit: 'KG',
      normalizedUnit: 'KG',
      conversionFactor: 1,
      unitPrice: 6.0,
      grossItemTotal: 3.0,
      itemDiscount: 0,
      netItemTotal: 3.0,
      unitNormalizedPrice: 6.0,
    },
  ]);

  assert.equal(grouped.length, 1);
  assert.equal(grouped[0].quantity, 2);
  assert.equal(grouped[0].netItemTotal, 12);

  assert.equal(
    isWafBlockedHtml('<html><head><title>Request Rejected</title></head><body>Your support ID is 123</body></html>'),
    true
  );
});

test('proteção SSRF rejeita protocolos inseguros, IPs privados e domínios externos', async () => {
  await assert.rejects(() => validateSefazUrl('http://www.nfce.fazenda.sp.gov.br/teste'));
  await assert.rejects(() => validateSefazUrl('https://127.0.0.1/admin'));
  await assert.rejects(() => validateSefazUrl('https://169.254.169.254/latest/meta-data'));
  await assert.rejects(() => validateSefazUrl('https://evil.example.com/nfce.gov.br'));
});

test('desempacota MHTML, limpa bloat de HTML da SEFAZ e extrai dados determinísticos', () => {
  const mhtmlSample = [
    'MIME-Version: 1.0',
    'Content-Type: multipart/related; boundary="----=_NextPart_001"',
    '',
    '------=_NextPart_001',
    'Content-Type: text/html; charset="utf-8"',
    'Content-Transfer-Encoding: quoted-printable',
    '',
    '<html><head><style>body{color:red}</style><script>alert(1)</script></head><body>=',
    '<input type=3D"hidden" name=3D"__VIEWSTATE" value=3D"' + 'A'.repeat(500) + '" />=',
    '<div id=3D"conteudo"><div class=3D"txtCenter"><div id=3D"u20" class=3D"txtTopo">SUPERMERCADO PA=C3=95</div>=',
    '<div class=3D"text">CNPJ: 16.881.767/0013-40</div>=',
    '<div class=3D"text">RUA DAS FLORES, 100, SAO PAULO, SP</div></div>=',
    '<table id=3D"tabResult"><tr><td><span class=3D"txtTit">CAF=C3=89 TORRADO</span>=',
    '<span class=3D"RCod">(C=C3=B3digo: 7891000)</span>=',
    '<span class=3D"Rqtd">Qtde.:2</span><span class=3D"RUN">UN: UN</span>=',
    '<span class=3D"RvlUnit">Vl. Unit.: 15,50</span></td><td><span class=3D"valor">31,00</span></td></tr></table>=',
    '<div id=3D"totalNota"><div id=3D"linhaTotal"><label>Valor a pagar R$:</label><span class=3D"totalNumb txtMax">31,00</span></div>=',
    '<div id=3D"linhaTotal"><label>Cart=C3=A3o de Cr=C3=A9dito</label><span class=3D"totalNumb">31,00</span></div></div>=',
    '<div id=3D"infos">N=C3=BAmero: 40310 S=C3=A9rie: 307 Emiss=C3=A3o: 03/12/2026 10:30:00 CPF: 123.456.789-00</div></div></body></html>',
    '------=_NextPart_001--',
  ].join('\r\n');

  const unwrapped = unwrapMhtmlIfNeeded(mhtmlSample);
  assert.ok(unwrapped.includes('tabResult'));
  assert.ok(unwrapped.includes('CAFÉ TORRADO'));

  const essential = extractEssentialReceiptContent(mhtmlSample);
  assert.equal(essential.isHtml, true);
  assert.equal(essential.wasWafBlocked, false);
  assert.equal(essential.compactForAi.includes('alert(1)'), false);
  assert.equal(essential.compactForAi.includes('__VIEWSTATE'), false);
  assert.equal(essential.compactForAi.includes('123.456.789-00'), false);
  assert.ok(essential.compactForAi.includes('CAFÉ TORRADO'));

  const parsed = tryDeterministicSefazHtmlParse(essential.sanitizedHtml, 'sefaz_paste', '');
  assert.ok(parsed);
  assert.equal(parsed.storeName, 'SUPERMERCADO PAÕ');
  assert.equal(parsed.totalAmount, 31);
  assert.equal(parsed.items?.length, 1);
  assert.equal(parsed.items?.[0].rawName, 'CAFÉ TORRADO');
  assert.equal(parsed.items?.[0].quantity, 2);
  assert.equal(parsed.items?.[0].netItemTotal, 31);
});
