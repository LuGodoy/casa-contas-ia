import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  Camera,
  CheckCircle2,
  ClipboardPaste,
  ExternalLink,
  FileCode2,
  FileText,
  ImagePlus,
  Plus,
  QrCode,
  Receipt,
  Save,
  Sparkles,
  Trash2,
  Wallet,
} from 'lucide-react';
import {
  ApiClientError,
  callMcpTool,
  categorizeManualItems,
  decodeQrReceipt,
  extractEssentialHtmlClientSide,
  fileToOptimizedBase64,
  formatCurrencyBrl,
  isHtmlOrMhtmlFile,
  parseImageReceipt,
  parsePastedReceipt,
} from '../lib/api.ts';
import {
  buildDedupCanonicalString,
  decodeNfceQrCode,
  getSaoPauloParts,
  onlyDigits,
  recalculateItemTotals,
  roundMoney,
  sha256HexBrowserOrNode,
  validatePurchaseDraft,
} from '../shared/fiscal.ts';
import {
  CategoryRecord,
  DuplicateMatch,
  NfceQrDecoded,
  PurchaseDraft,
  PurchaseItemDraft,
  StorageMode,
} from '../shared/types.ts';
import { QrScannerModal } from './QrScannerModal.tsx';

type EntryTab = 'qr' | 'photo' | 'manual' | 'income';

interface DataEntryViewProps {
  categories: CategoryRecord[];
  storageMode: StorageMode;
  initialTab?: EntryTab;
  onDataSaved: (message: string) => void;
  onRequireDriveReconnect: () => void;
  onViewPurchase?: (purchaseId: string) => void;
}

function createEmptyItem(defaultCategory: string): PurchaseItemDraft {
  return recalculateItemTotals({
    productCode: '',
    rawName: '',
    canonicalName: '',
    category: defaultCategory,
    quantity: 1,
    rawUnit: 'UN',
    normalizedUnit: 'UN',
    conversionFactor: 1,
    unitPrice: 0,
    grossItemTotal: 0,
    itemDiscount: 0,
    netItemTotal: 0,
    unitNormalizedPrice: 0,
  });
}

function createManualDraft(defaultCategory: string): PurchaseDraft {
  const sp = getSaoPauloParts();
  return {
    fiscalModel: 'manual',
    fiscalKey: '',
    nfceNumber: '',
    series: '',
    protocol: '',
    storeName: '',
    legalName: '',
    cnpj: '',
    address: '',
    city: '',
    state: 'SP',
    issuedAt: sp.isoLocal,
    competenceMonth: sp.competenceMonth,
    qrCodeUrl: '',
    source: 'manual',
    grossTotal: 0,
    receiptGlobalDiscount: 0,
    otherCharges: 0,
    totalAmount: 0,
    paymentMethod: 'Cartão de Crédito',
    amountPaid: 0,
    changeAmount: 0,
    estimatedTaxesTotal: 0,
    duplicateOverrideReason: '',
    status: 'active',
    items: [createEmptyItem(defaultCategory)],
  };
}

export const DataEntryView: React.FC<DataEntryViewProps> = ({
  categories,
  storageMode,
  initialTab,
  onDataSaved,
  onRequireDriveReconnect,
  onViewPurchase,
}) => {
  const defaultCategory = categories[0]?.name || 'Alimentação';
  const [activeTab, setActiveTab] = useState<EntryTab>(initialTab || 'qr');

  useEffect(() => {
    if (initialTab) setActiveTab(initialTab);
  }, [initialTab]);

  // QR / Paste state
  const [qrInput, setQrInput] = useState('');
  const [showCamera, setShowCamera] = useState(false);
  const [wafBlocked, setWafBlocked] = useState(false);
  const [showHtmlFallback, setShowHtmlFallback] = useState(false);
  const [pastedText, setPastedText] = useState('');
  const [qrStatusMsg, setQrStatusMsg] = useState('');
  const [busy, setBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [aiCategorizing, setAiCategorizing] = useState(false);

  // Review & Validation state
  const [draft, setDraft] = useState<PurchaseDraft | null>(null);
  const [dedupHash, setDedupHash] = useState('');
  const [duplicateMatch, setDuplicateMatch] = useState<DuplicateMatch | null>(null);
  const [saving, setSaving] = useState(false);

  // Income state
  const todaySp = getSaoPauloParts();
  const [incomeName, setIncomeName] = useState('');
  const [incomeAmount, setIncomeAmount] = useState('');
  const [incomeDate, setIncomeDate] = useState(todaySp.dateOnly);
  const [incomeMethod, setIncomeMethod] = useState('PIX');
  const [incomeNotes, setIncomeNotes] = useState('');

  const liveQrDecoded: NfceQrDecoded | null = useMemo(
    () => decodeNfceQrCode(qrInput),
    [qrInput]
  );

  // Live deduplication check whenever draft key/store/date/total changes
  useEffect(() => {
    let cancelled = false;
    async function runDupCheck() {
      if (!draft) {
        setDuplicateMatch(null);
        setDedupHash('');
        return;
      }
      const sp = getSaoPauloParts(draft.issuedAt || undefined);
      const canonical = buildDedupCanonicalString(
        draft.cnpj || draft.storeName,
        sp.isoLocal,
        draft.totalAmount
      );
      const hash = await sha256HexBrowserOrNode(canonical);
      if (cancelled) return;
      setDedupHash(hash);

      if (!draft.storeName.trim() && onlyDigits(draft.fiscalKey).length !== 44) {
        setDuplicateMatch(null);
        return;
      }

      try {
        const res = await callMcpTool<{ duplicateMatch: DuplicateMatch | null }>(
          'verificar_duplicidade',
          {
            fiscalKey: draft.fiscalKey,
            cnpj: draft.cnpj,
            storeName: draft.storeName,
            issuedAt: sp.isoLocal,
            totalAmount: draft.totalAmount,
          }
        );
        if (!cancelled) {
          setDuplicateMatch(res.result.duplicateMatch);
        }
      } catch {
        // Non-blocking during typing; enforced on final MCP commit
      }
    }
    const timer = setTimeout(runDupCheck, 350);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [draft?.fiscalKey, draft?.cnpj, draft?.storeName, draft?.issuedAt, draft?.totalAmount]);

  const validationReport = useMemo(() => {
    if (!draft) return null;
    return validatePurchaseDraft(
      draft,
      dedupHash,
      duplicateMatch,
      categories.map((c) => c.name),
      liveQrDecoded
    );
  }, [draft, dedupHash, duplicateMatch, categories, liveQrDecoded]);

  const handleApiError = (err: unknown) => {
    if (err instanceof ApiClientError && err.code === 'DRIVE_AUTH_REQUIRED') {
      onRequireDriveReconnect();
    }
    setErrorMsg(err instanceof Error ? err.message : 'Ocorreu um erro inesperado.');
  };

  const handleQrSubmit = async (rawValue?: string) => {
    const input = (rawValue ?? qrInput).trim();
    if (!input) {
      setErrorMsg('Cole a URL do QR Code da NFC-e ou escaneie com a câmera.');
      return;
    }
    setErrorMsg('');
    setQrStatusMsg('');
    setWafBlocked(false);
    setDuplicateMatch(null);
    setBusy(true);
    try {
      const res = await decodeQrReceipt(input);
      if (res.duplicateMatch) {
        setDuplicateMatch(res.duplicateMatch);
        setDraft(null);
        setErrorMsg(res.message);
        return;
      }
      if (res.draft) {
        setDraft(res.draft);
        setQrStatusMsg(res.message);
      } else {
        setWafBlocked(res.wafBlocked || Boolean(res.qrDecoded));
        setQrStatusMsg(res.message);
      }
    } catch (err) {
      handleApiError(err);
    } finally {
      setBusy(false);
    }
  };

  const handleParsePasted = async (overrideText?: string) => {
    const rawSource = (overrideText ?? pastedText).trim();
    if (rawSource.length < 15) {
      setErrorMsg('Cole o texto ou HTML completo copiado da página da nota fiscal.');
      return;
    }
    setErrorMsg('');
    setBusy(true);
    try {
      const compactPayload = extractEssentialHtmlClientSide(rawSource);
      const res = await parsePastedReceipt(compactPayload, qrInput);
      setDraft(res.draft);
      setWafBlocked(false);
      setShowHtmlFallback(false);
      setQrStatusMsg(
        'HTML essencial isolado e dados importantes da nota extraídos com sucesso! Confira a validação abaixo.'
      );
    } catch (err) {
      handleApiError(err);
    } finally {
      setBusy(false);
    }
  };

  const handlePasteFromClipboard = async () => {
    setErrorMsg('');
    try {
      const clipText = await navigator.clipboard.readText();
      if (!clipText || clipText.trim().length < 15) {
        setErrorMsg('A área de transferência está vazia. Copie o conteúdo da nota na SEFAZ primeiro.');
        return;
      }
      setPastedText(clipText);
      await handleParsePasted(clipText);
    } catch {
      setErrorMsg('Não foi possível ler a área de transferência automaticamente. Cole manualmente na caixa abaixo (Ctrl+V).');
    }
  };

  const handleFileUpload = async (file: File | undefined) => {
    if (!file) return;
    setErrorMsg('');
    setBusy(true);
    try {
      if (isHtmlOrMhtmlFile(file)) {
        const rawText = await file.text();
        if (rawText.trim().length < 15) {
          setErrorMsg('O arquivo HTML enviado está vazio ou incompleto.');
          return;
        }
        const compactPayload = extractEssentialHtmlClientSide(rawText);
        const res = await parsePastedReceipt(compactPayload, qrInput || undefined);
        setDraft(res.draft);
        setWafBlocked(false);
        setShowHtmlFallback(false);
        setQrStatusMsg(
          `Arquivo "${file.name}" limpo (apenas dados essenciais) e extraído com sucesso! Confira abaixo.`
        );
        return;
      }

      const { base64Data, mimeType } = await fileToOptimizedBase64(file);
      const res = await parseImageReceipt(base64Data, mimeType, qrInput || undefined);
      setDraft(res.draft);
      setWafBlocked(false);
      setShowHtmlFallback(false);
      setQrStatusMsg('Cupom fiscal lido com IA. Revise os itens e a validação abaixo.');
    } catch (err) {
      handleApiError(err);
    } finally {
      setBusy(false);
    }
  };

  const handleCategorizeManual = async () => {
    if (!draft || draft.items.length === 0) return;
    setErrorMsg('');
    setAiCategorizing(true);
    try {
      const payload = draft.items
        .filter((it) => it.rawName.trim())
        .map((it) => ({ rawName: it.rawName, rawUnit: it.rawUnit }));
      if (payload.length === 0) {
        setErrorMsg('Preencha ao menos o nome de um item antes de categorizar.');
        return;
      }
      const res = await categorizeManualItems(payload);
      const map = new Map(res.categorized.map((c) => [c.rawName.trim().toUpperCase(), c]));
      setDraft((prev) =>
        prev
          ? {
              ...prev,
              items: prev.items.map((it) => {
                const match = map.get(it.rawName.trim().toUpperCase());
                if (!match) return it;
                return {
                  ...it,
                  canonicalName: match.canonicalName || it.canonicalName || it.rawName,
                  category: match.category || it.category,
                };
              }),
            }
          : null
      );
    } catch (err) {
      handleApiError(err);
    } finally {
      setAiCategorizing(false);
    }
  };

  const updateItem = (idx: number, patch: Partial<PurchaseItemDraft>) => {
    setDraft((prev) => {
      if (!prev) return null;
      const nextItems = prev.items.map((it, i) =>
        i === idx ? recalculateItemTotals({ ...it, ...patch }) : it
      );
      return { ...prev, items: nextItems };
    });
  };

  const removeItem = (idx: number) => {
    setDraft((prev) => {
      if (!prev) return null;
      return { ...prev, items: prev.items.filter((_, i) => i !== idx) };
    });
  };

  const addItem = () => {
    setDraft((prev) => {
      if (!prev) return null;
      return { ...prev, items: [...prev.items, createEmptyItem(defaultCategory)] };
    });
  };

  const handleSavePurchase = async () => {
    if (!draft || !validationReport || validationReport.hasErrors) return;
    setErrorMsg('');
    setSaving(true);
    try {
      await callMcpTool('validar_e_inserir_compra', { draft });
      const savedStore = draft.storeName;
      const savedTotal = draft.totalAmount;
      setDraft(null);
      setQrInput('');
      setPastedText('');
      setWafBlocked(false);
      setQrStatusMsg('');
      onDataSaved(`Compra "${savedStore}" (${formatCurrencyBrl(savedTotal)}) validada e salva!`);
    } catch (err) {
      handleApiError(err);
    } finally {
      setSaving(false);
    }
  };

  const handleSaveIncome = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg('');
    const numAmount = Number(String(incomeAmount).replace(',', '.'));
    if (!incomeName.trim() || !(numAmount > 0)) {
      setErrorMsg('Informe o nome e um valor positivo para a receita.');
      return;
    }
    setSaving(true);
    try {
      await callMcpTool('inserir_receita', {
        name: incomeName.trim(),
        amount: roundMoney(numAmount),
        receivedAt: incomeDate,
        paymentMethod: incomeMethod,
        notes: incomeNotes.trim(),
      });
      setIncomeName('');
      setIncomeAmount('');
      setIncomeNotes('');
      onDataSaved(`Receita "${incomeName.trim()}" (${formatCurrencyBrl(numAmount)}) registrada!`);
    } catch (err) {
      handleApiError(err);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl font-bold text-slate-900">Entrada de Dados</h1>
          <p className="text-sm text-slate-600 mt-1">
            Capture compras por QR Code NFC-e, foto de cupom ou lançamento manual com validação antes
            de gravar no {storageMode === 'drive' ? 'Google Drive' : 'Firestore'}.
          </p>
        </div>

        <div className="inline-flex items-center gap-1 p-1 bg-slate-100 rounded-lg self-start">
          {(
            [
              { id: 'qr', label: 'QR Code / NFC-e', icon: QrCode },
              { id: 'photo', label: 'Foto / PDF / HTML', icon: ImagePlus },
              { id: 'manual', label: 'Compra Manual', icon: Receipt },
              { id: 'income', label: 'Receita', icon: Wallet },
            ] as const
          ).map((t) => {
            const Icon = t.icon;
            const active = activeTab === t.id;
            return (
              <button
                key={t.id}
                type="button"
                onClick={() => {
                  setActiveTab(t.id);
                  setErrorMsg('');
                  if (t.id === 'manual' && (!draft || draft.source !== 'manual')) {
                    setDraft(createManualDraft(defaultCategory));
                  }
                  if (t.id === 'income') {
                    setDraft(null);
                  }
                }}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  active
                    ? 'bg-white text-slate-900 shadow-sm'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <Icon className="w-3.5 h-3.5" />
                <span>{t.label}</span>
              </button>
            );
          })}
        </div>
      </div>

      {errorMsg && (
        <div className="p-4 rounded-xl border border-red-200 bg-red-50 flex items-start justify-between gap-3 text-sm text-red-800">
          <div className="flex items-start gap-2.5">
            <AlertCircle className="w-4 h-4 text-red-700 shrink-0 mt-0.5" />
            <span>{errorMsg}</span>
          </div>
          {duplicateMatch && onViewPurchase && (
            <button
              type="button"
              onClick={() => onViewPurchase(duplicateMatch.existingPurchaseId)}
              className="text-xs font-semibold text-red-800 underline whitespace-nowrap shrink-0 cursor-pointer"
            >
              Ver nota salva
            </button>
          )}
        </div>
      )}

      {/* TAB 1: QR CODE / NFC-e */}
      {activeTab === 'qr' && (
        <section className="bg-white border border-slate-200 rounded-xl p-6 space-y-5">
          <div className="flex flex-col md:flex-row gap-3">
            <div className="flex-1">
              <label htmlFor="qr-url-input" className="block text-xs font-medium text-slate-700 mb-1.5">
                URL do QR Code NFC-e / CF-e-SAT ou Chave de Acesso (44 dígitos)
              </label>
              <input
                id="qr-url-input"
                type="text"
                value={qrInput}
                onChange={(e) => {
                  setQrInput(e.target.value);
                  setWafBlocked(false);
                }}
                placeholder="https://www.nfce.fazenda.sp.gov.br/NFCeConsultaPublica/Paginas/ConsultaQRCode.aspx?p=..."
                className="w-full px-3.5 py-2.5 text-sm font-mono bg-slate-50 border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-emerald-700 focus:bg-white"
              />
            </div>

            <div className="flex items-end gap-2.5 shrink-0">
              <button
                type="button"
                onClick={() => setShowCamera(true)}
                className="inline-flex items-center gap-2 px-4 py-2.5 text-sm font-medium text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 whitespace-nowrap shrink-0 cursor-pointer"
              >
                <Camera className="w-4 h-4" />
                <span>Câmera QR</span>
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => handleQrSubmit()}
                className="inline-flex items-center gap-2 px-4 py-2.5 text-sm font-medium text-white bg-emerald-700 rounded-lg hover:bg-emerald-800 disabled:opacity-60 whitespace-nowrap shrink-0 cursor-pointer"
              >
                <QrCode className="w-4 h-4" />
                <span>{busy ? 'Consultando...' : 'Decodificar & Extrair'}</span>
              </button>
            </div>
          </div>

          {liveQrDecoded && (
            <div className="p-4 rounded-lg bg-slate-50 border border-slate-200 space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs font-semibold text-slate-800">
                  Parâmetro fiscal decodificado automaticamente
                </span>
                <span
                  className={`text-xs font-medium ${
                    liveQrDecoded.keyValidation.valid ? 'text-emerald-700' : 'text-red-700'
                  }`}
                >
                  {liveQrDecoded.keyValidation.valid
                    ? 'Módulo 11 e CNPJ válidos'
                    : liveQrDecoded.keyValidation.errors[0]}
                </span>
              </div>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
                <div>
                  <span className="text-slate-500 block">UF / Modelo</span>
                  <span className="font-mono text-slate-900 font-medium">
                    {liveQrDecoded.ufAbbr || liveQrDecoded.ufCode} · Mod. {liveQrDecoded.fiscalModel}
                  </span>
                </div>
                <div>
                  <span className="text-slate-500 block">CNPJ Emitente</span>
                  <span className="font-mono text-slate-900 font-medium">
                    {liveQrDecoded.cnpjFormatted}
                  </span>
                </div>
                <div>
                  <span className="text-slate-500 block">Número / Série</span>
                  <span className="font-mono text-slate-900 font-medium">
                    {liveQrDecoded.nfceNumber} / Série {liveQrDecoded.series}
                  </span>
                </div>
                <div>
                  <span className="text-slate-500 block">Ambiente</span>
                  <span
                    className={`font-medium ${
                      liveQrDecoded.isHomologation ? 'text-red-700' : 'text-slate-900'
                    }`}
                  >
                    {liveQrDecoded.environment === '2' ? 'Homologação (Inválida)' : 'Produção'}
                  </span>
                </div>
              </div>
              <div className="text-xs text-slate-500 font-mono break-all pt-1">
                Chave: {liveQrDecoded.fiscalKey}
              </div>
            </div>
          )}

          {qrStatusMsg && (
            <div
              className={`p-3.5 rounded-lg border text-xs leading-relaxed ${
                wafBlocked
                  ? 'bg-amber-50 border-amber-200 text-amber-900'
                  : 'bg-emerald-50 border-emerald-200 text-emerald-900'
              }`}
            >
              {qrStatusMsg}
            </div>
          )}

          {!wafBlocked && !liveQrDecoded && !draft && (
            <div className="flex justify-end">
              <button
                type="button"
                onClick={() => setShowHtmlFallback((v) => !v)}
                className="inline-flex items-center gap-1.5 text-xs font-medium text-emerald-700 hover:underline cursor-pointer"
              >
                <FileCode2 className="w-3.5 h-3.5" />
                <span>
                  {showHtmlFallback
                    ? 'Ocultar envio de HTML / texto da SEFAZ'
                    : 'Já baixou o HTML da SEFAZ (.html / .mhtml) ou copiou a nota? Enviar aqui'}
                </span>
              </button>
            </div>
          )}

          {/* Direct HTML Upload / Paste / Photo fallback & 2-stage SP flow */}
          {(wafBlocked || showHtmlFallback || (!draft && liveQrDecoded)) && (
            <div className="pt-4 border-t border-slate-200 space-y-4">
              <div className="p-3 rounded-lg bg-slate-50 border border-slate-200 text-xs text-slate-700 leading-relaxed">
                <span className="font-semibold text-slate-900">Fluxo em 2 etapas para SEFAZ:</span>{' '}
                1) Abra a nota no seu navegador e salve a página (<code>.html</code> ou{' '}
                <code>.mhtml</code>) ou copie o texto/código-fonte; 2) Envie ou cole aqui para o app
                remover scripts/estilos pesados e extrair apenas os itens, totais e tributos.
              </div>

              <div className="grid grid-cols-1 lg:grid-cols-3 gap-5">
                <div className="lg:col-span-2 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <label
                      htmlFor="paste-sefaz"
                      className="text-xs font-semibold text-slate-800 flex items-center gap-1.5"
                    >
                      <ClipboardPaste className="w-4 h-4 text-emerald-700" />
                      <span>Colar HTML ou texto copiado da nota (SEFAZ SP / PR / Outras)</span>
                    </label>
                    {liveQrDecoded?.isUrl && (
                      <a
                        href={qrInput.trim()}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 text-xs font-medium text-emerald-700 hover:underline"
                      >
                        <span>Abrir nota na SEFAZ</span>
                        <ExternalLink className="w-3.5 h-3.5" />
                      </a>
                    )}
                  </div>
                  <textarea
                    id="paste-sefaz"
                    rows={5}
                    value={pastedText}
                    onChange={(e) => setPastedText(e.target.value)}
                    placeholder="Cole aqui o código HTML salvo ou todo o texto copiado (Ctrl+A, Ctrl+C) da página da NFC-e..."
                    className="w-full px-3.5 py-2.5 text-xs font-mono bg-slate-50 border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-emerald-700 focus:bg-white"
                  />
                  <div className="flex flex-wrap items-center gap-2.5">
                    <button
                      type="button"
                      disabled={busy || pastedText.trim().length < 15}
                      onClick={() => handleParsePasted()}
                      className="inline-flex items-center gap-2 px-4 py-2 text-xs font-medium text-white bg-emerald-700 rounded-lg hover:bg-emerald-800 disabled:opacity-50 cursor-pointer"
                    >
                      <Sparkles className="w-3.5 h-3.5" />
                      <span>{busy ? 'Limpando & Extraindo...' : 'Limpar HTML & Extrair Dados'}</span>
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={handlePasteFromClipboard}
                      className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-emerald-800 bg-emerald-50 border border-emerald-200 rounded-lg hover:bg-emerald-100 disabled:opacity-50 cursor-pointer"
                    >
                      <ClipboardPaste className="w-3.5 h-3.5" />
                      <span>Colar da Área de Transferência &amp; Extrair</span>
                    </button>
                  </div>
                </div>

                <div className="space-y-3">
                  <span className="text-xs font-semibold text-slate-800 block">
                    Enviar HTML baixado da SEFAZ ou Foto/PDF
                  </span>
                  <label className="flex flex-col items-center justify-center gap-1.5 h-24 border border-dashed border-emerald-400 rounded-lg bg-emerald-50/50 hover:bg-emerald-50 cursor-pointer px-3 text-center transition-colors">
                    <FileCode2 className="w-5 h-5 text-emerald-700" />
                    <span className="text-xs text-emerald-900 font-medium">
                      Enviar HTML salvo (.html, .mhtml)
                    </span>
                    <span className="text-[11px] text-emerald-800/80">
                      Extrai só o essencial da nota
                    </span>
                    <input
                      type="file"
                      accept=".html,.htm,.mhtml,.mht,.txt,text/html,text/plain"
                      disabled={busy}
                      className="hidden"
                      onChange={(e) => {
                        const file = e.target.files?.[0];
                        e.target.value = '';
                        handleFileUpload(file);
                      }}
                    />
                  </label>
                  <label className="flex flex-col items-center justify-center gap-1.5 h-20 border border-dashed border-slate-300 rounded-lg bg-slate-50 hover:bg-slate-100/70 cursor-pointer px-3 text-center transition-colors">
                    <ImagePlus className="w-4 h-4 text-slate-700" />
                    <span className="text-xs text-slate-700 font-medium">
                      Ou enviar foto / PDF do cupom
                    </span>
                    <input
                      type="file"
                      accept="image/*,application/pdf"
                      disabled={busy}
                      className="hidden"
                      onChange={(e) => {
                        const file = e.target.files?.[0];
                        e.target.value = '';
                        handleFileUpload(file);
                      }}
                    />
                  </label>
                </div>
              </div>
            </div>
          )}
        </section>
      )}

      {/* TAB 2: PHOTO / PDF / HTML */}
      {activeTab === 'photo' && (
        <section className="bg-white border border-slate-200 rounded-xl p-6 space-y-4">
          <div className="flex items-start justify-between gap-4">
            <div>
              <h2 className="text-base font-semibold text-slate-900">
                Leitura de Cupom (Foto, PDF ou HTML da SEFAZ)
              </h2>
              <p className="text-xs text-slate-600 mt-0.5">
                Envie uma foto nítida do cupom, PDF da NFC-e ou a página HTML salva da SEFAZ
                (.html/.mhtml). Scripts pesados são removidos e CPFs são mascarados (LGPD).
              </p>
            </div>
          </div>
          <label className="flex flex-col items-center justify-center gap-2.5 py-10 border border-dashed border-slate-300 rounded-xl bg-slate-50 hover:bg-slate-100/70 cursor-pointer transition-colors">
            <ImagePlus className="w-7 h-7 text-emerald-700" />
            <span className="text-sm font-medium text-slate-800">
              {busy
                ? 'Limpando & analisando cupom...'
                : 'Clique para enviar imagem, PDF ou HTML salvo da SEFAZ'}
            </span>
            <span className="text-xs text-slate-500">JPG, PNG, WEBP, PDF, HTML ou MHTML</span>
            <input
              type="file"
              accept="image/*,application/pdf,.html,.htm,.mhtml,.mht,.txt,text/html"
              disabled={busy}
              className="hidden"
              onChange={(e) => {
                const file = e.target.files?.[0];
                e.target.value = '';
                handleFileUpload(file);
              }}
            />
          </label>
        </section>
      )}

      {/* TAB 4: INCOME */}
      {activeTab === 'income' && (
        <section className="bg-white border border-slate-200 rounded-xl p-6">
          <h2 className="text-base font-semibold text-slate-900 mb-4">Registrar Receita Familiar</h2>
          <form onSubmit={handleSaveIncome} className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Descrição da Receita *
              </label>
              <input
                type="text"
                required
                value={incomeName}
                onChange={(e) => setIncomeName(e.target.value)}
                placeholder="Ex: Salário mensal, Reembolso, Freelance"
                className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-emerald-700"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Valor (R$) *</label>
              <input
                type="number"
                step="0.01"
                min="0.01"
                required
                value={incomeAmount}
                onChange={(e) => setIncomeAmount(e.target.value)}
                placeholder="0,00"
                className="w-full px-3 py-2 text-sm font-mono tabular-nums border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-emerald-700"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Data de Recebimento *
              </label>
              <input
                type="date"
                required
                value={incomeDate}
                onChange={(e) => setIncomeDate(e.target.value)}
                className="w-full px-3 py-2 text-sm font-mono border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-emerald-700"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Forma de Recebimento
              </label>
              <select
                value={incomeMethod}
                onChange={(e) => setIncomeMethod(e.target.value)}
                className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-emerald-700"
              >
                <option value="PIX">PIX</option>
                <option value="Salário / Folha">Salário / Folha</option>
                <option value="Transferência">Transferência</option>
                <option value="Dinheiro">Dinheiro</option>
                <option value="Outros">Outros</option>
              </select>
            </div>
            <div className="md:col-span-2">
              <label className="block text-xs font-medium text-slate-700 mb-1">Observações</label>
              <input
                type="text"
                value={incomeNotes}
                onChange={(e) => setIncomeNotes(e.target.value)}
                placeholder="Opcional"
                className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-emerald-700"
              />
            </div>
            <div className="md:col-span-2 flex justify-end pt-2">
              <button
                type="submit"
                disabled={saving}
                className="inline-flex items-center gap-2 px-5 py-2.5 text-sm font-medium text-white bg-emerald-700 rounded-lg hover:bg-emerald-800 disabled:opacity-60 cursor-pointer"
              >
                <Save className="w-4 h-4" />
                <span>{saving ? 'Salvando...' : 'Salvar Receita via MCP'}</span>
              </button>
            </div>
          </form>
        </section>
      )}

      {/* MANDATORY PRE-STORAGE VALIDATION & REVIEW PANEL */}
      {draft && activeTab !== 'income' && validationReport && (
        <section className="bg-white border border-slate-200 rounded-xl p-6 space-y-6">
          <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 pb-4 border-b border-slate-200">
            <div>
              <h2 className="font-display text-lg font-bold text-slate-900">
                Conferência &amp; Validação Pré-Armazenamento
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Origem: {draft.source} · Fuso: America/Sao_Paulo · Confira todos os dados fiscais e
                itens antes de gravar.
              </p>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={aiCategorizing}
                onClick={handleCategorizeManual}
                className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 whitespace-nowrap cursor-pointer"
              >
                <Sparkles className="w-3.5 h-3.5 text-emerald-700" />
                <span>{aiCategorizing ? 'Categorizando...' : 'Categorizar c/ IA'}</span>
              </button>
              <button
                type="button"
                onClick={() => setDraft(null)}
                className="px-3 py-2 text-xs font-medium text-slate-600 hover:text-slate-900 cursor-pointer"
              >
                Descartar
              </button>
            </div>
          </div>

          {/* Fiscal & Establishment Fields */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            <div className="sm:col-span-2">
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Estabelecimento (Nome Fantasia) *
              </label>
              <input
                type="text"
                value={draft.storeName}
                onChange={(e) => setDraft({ ...draft, storeName: e.target.value })}
                className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-emerald-700"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">CNPJ</label>
              <input
                type="text"
                value={draft.cnpj}
                onChange={(e) => setDraft({ ...draft, cnpj: e.target.value })}
                placeholder="00.000.000/0000-00"
                className="w-full px-3 py-2 text-sm font-mono border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-emerald-700"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Data / Hora Emissão *
              </label>
              <input
                type="text"
                value={draft.issuedAt}
                onChange={(e) => setDraft({ ...draft, issuedAt: e.target.value })}
                className="w-full px-3 py-2 text-sm font-mono border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-emerald-700"
              />
            </div>

            <div className="sm:col-span-2">
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Endereço Completo
              </label>
              <input
                type="text"
                value={draft.address}
                onChange={(e) => setDraft({ ...draft, address: e.target.value })}
                className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-emerald-700"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Cidade / UF</label>
              <div className="flex gap-2">
                <input
                  type="text"
                  value={draft.city}
                  onChange={(e) => setDraft({ ...draft, city: e.target.value })}
                  placeholder="Cidade"
                  className="flex-1 px-3 py-2 text-sm border border-slate-200 rounded-lg"
                />
                <input
                  type="text"
                  maxLength={2}
                  value={draft.state}
                  onChange={(e) => setDraft({ ...draft, state: e.target.value.toUpperCase() })}
                  placeholder="UF"
                  className="w-16 px-2.5 py-2 text-sm font-mono uppercase border border-slate-200 rounded-lg text-center"
                />
              </div>
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Forma de Pagamento
              </label>
              <input
                type="text"
                value={draft.paymentMethod}
                onChange={(e) => setDraft({ ...draft, paymentMethod: e.target.value })}
                className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg"
              />
            </div>

            <div className="sm:col-span-2">
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Chave de Acesso (44 dígitos)
              </label>
              <input
                type="text"
                value={draft.fiscalKey}
                onChange={(e) => setDraft({ ...draft, fiscalKey: onlyDigits(e.target.value).slice(0, 44) })}
                placeholder="Opcional para lançamento manual"
                className="w-full px-3 py-2 text-xs font-mono border border-slate-200 rounded-lg"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Número / Série / Modelo
              </label>
              <div className="flex gap-2">
                <input
                  type="text"
                  value={draft.nfceNumber}
                  onChange={(e) => setDraft({ ...draft, nfceNumber: e.target.value })}
                  placeholder="Nº"
                  className="flex-1 px-2.5 py-2 text-sm font-mono border border-slate-200 rounded-lg"
                />
                <input
                  type="text"
                  value={draft.series}
                  onChange={(e) => setDraft({ ...draft, series: e.target.value })}
                  placeholder="Série"
                  className="w-16 px-2 py-2 text-sm font-mono border border-slate-200 rounded-lg"
                />
                <select
                  value={draft.fiscalModel}
                  onChange={(e) =>
                    setDraft({ ...draft, fiscalModel: e.target.value as PurchaseDraft['fiscalModel'] })
                  }
                  className="w-20 px-2 py-2 text-xs font-mono border border-slate-200 rounded-lg"
                >
                  <option value="65">65</option>
                  <option value="59">59</option>
                  <option value="manual">Man.</option>
                </select>
              </div>
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Tributos Incidentes Est. (Lei 12.741)
              </label>
              <input
                type="number"
                step="0.01"
                min="0"
                value={draft.estimatedTaxesTotal}
                onChange={(e) =>
                  setDraft({ ...draft, estimatedTaxesTotal: Math.max(0, Number(e.target.value) || 0) })
                }
                className="w-full px-3 py-2 text-sm font-mono tabular-nums border border-slate-200 rounded-lg"
              />
            </div>
          </div>

          {/* Items Table */}
          <div className="space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold text-slate-900">
                Itens da Compra ({draft.items.length})
              </h3>
              <button
                type="button"
                onClick={addItem}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-emerald-700 bg-emerald-50 border border-emerald-200 rounded-lg hover:bg-emerald-100 cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>Adicionar Item</span>
              </button>
            </div>

            <div className="overflow-x-auto border border-slate-200 rounded-lg">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="bg-slate-50 border-b border-slate-200 text-slate-600">
                    <th className="py-2.5 px-3 font-medium">Descrição Original</th>
                    <th className="py-2.5 px-3 font-medium">Nome Normalizado</th>
                    <th className="py-2.5 px-3 font-medium">Categoria</th>
                    <th className="py-2.5 px-2 font-medium text-right">Qtd</th>
                    <th className="py-2.5 px-2 font-medium">Unid.</th>
                    <th className="py-2.5 px-2 font-medium text-right">Unit. (R$)</th>
                    <th className="py-2.5 px-2 font-medium text-right">Desc.</th>
                    <th className="py-2.5 px-3 font-medium text-right">Líquido (R$)</th>
                    <th className="py-2.5 px-2" />
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200">
                  {draft.items.map((item, idx) => (
                    <tr key={idx} className="hover:bg-slate-50/60">
                      <td className="py-2 px-3 min-w-[170px]">
                        <input
                          type="text"
                          value={item.rawName}
                          onChange={(e) =>
                            updateItem(idx, {
                              rawName: e.target.value,
                              canonicalName: item.canonicalName || e.target.value,
                            })
                          }
                          placeholder="Descrição do cupom"
                          className="w-full px-2 py-1 border border-slate-200 rounded bg-white"
                        />
                      </td>
                      <td className="py-2 px-3 min-w-[150px]">
                        <input
                          type="text"
                          value={item.canonicalName}
                          onChange={(e) => updateItem(idx, { canonicalName: e.target.value })}
                          placeholder="Ex: Leite Integral 1L"
                          className="w-full px-2 py-1 border border-slate-200 rounded bg-white"
                        />
                      </td>
                      <td className="py-2 px-3 min-w-[135px]">
                        <select
                          value={item.category}
                          onChange={(e) => updateItem(idx, { category: e.target.value })}
                          className="w-full px-2 py-1 border border-slate-200 rounded bg-white"
                        >
                          {categories.map((cat) => (
                            <option key={cat.id} value={cat.name}>
                              {cat.name}
                            </option>
                          ))}
                          {!categories.some((c) => c.name === item.category) && (
                            <option value={item.category}>{item.category}</option>
                          )}
                        </select>
                      </td>
                      <td className="py-2 px-2 w-20">
                        <input
                          type="number"
                          step="0.001"
                          min="0.001"
                          value={item.quantity}
                          onChange={(e) =>
                            updateItem(idx, { quantity: Number(e.target.value) || 0 })
                          }
                          className="w-full px-2 py-1 text-right font-mono tabular-nums border border-slate-200 rounded bg-white"
                        />
                      </td>
                      <td className="py-2 px-2 w-20">
                        <input
                          type="text"
                          value={item.rawUnit}
                          onChange={(e) => updateItem(idx, { rawUnit: e.target.value })}
                          className="w-full px-2 py-1 font-mono uppercase border border-slate-200 rounded bg-white"
                        />
                      </td>
                      <td className="py-2 px-2 w-24">
                        <input
                          type="number"
                          step="0.01"
                          min="0"
                          value={item.unitPrice}
                          onChange={(e) =>
                            updateItem(idx, { unitPrice: Number(e.target.value) || 0 })
                          }
                          className="w-full px-2 py-1 text-right font-mono tabular-nums border border-slate-200 rounded bg-white"
                        />
                      </td>
                      <td className="py-2 px-2 w-20">
                        <input
                          type="number"
                          step="0.01"
                          min="0"
                          value={item.itemDiscount}
                          onChange={(e) =>
                            updateItem(idx, { itemDiscount: Number(e.target.value) || 0 })
                          }
                          className="w-full px-2 py-1 text-right font-mono tabular-nums border border-slate-200 rounded bg-white"
                        />
                      </td>
                      <td className="py-2 px-3 text-right font-mono tabular-nums font-medium text-slate-900 whitespace-nowrap">
                        {formatCurrencyBrl(item.netItemTotal)}
                      </td>
                      <td className="py-2 px-2 text-center">
                        <button
                          type="button"
                          onClick={() => removeItem(idx)}
                          aria-label="Remover item"
                          className="p-1 text-slate-400 hover:text-red-700 cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          {/* Totals & Reconciliation */}
          <div className="grid grid-cols-1 sm:grid-cols-4 gap-4 p-4 rounded-lg bg-slate-50 border border-slate-200">
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">
                Soma Líquida dos Itens
              </label>
              <div className="text-sm font-mono tabular-nums font-semibold text-slate-900 py-1.5">
                {formatCurrencyBrl(validationReport.itemsNetSum)}
              </div>
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Desconto Global Cupom
              </label>
              <input
                type="number"
                step="0.01"
                min="0"
                value={draft.receiptGlobalDiscount}
                onChange={(e) =>
                  setDraft({
                    ...draft,
                    receiptGlobalDiscount: Math.max(0, Number(e.target.value) || 0),
                  })
                }
                className="w-full px-2.5 py-1.5 text-sm font-mono tabular-nums bg-white border border-slate-200 rounded-lg"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Frete / Acréscimos
              </label>
              <input
                type="number"
                step="0.01"
                min="0"
                value={draft.otherCharges}
                onChange={(e) =>
                  setDraft({ ...draft, otherCharges: Math.max(0, Number(e.target.value) || 0) })
                }
                className="w-full px-2.5 py-1.5 text-sm font-mono tabular-nums bg-white border border-slate-200 rounded-lg"
              />
            </div>
            <div>
              <div className="flex items-center justify-between mb-1">
                <label className="text-xs font-medium text-slate-700">Total da Nota *</label>
                {validationReport.mathDiff > 0.02 && (
                  <button
                    type="button"
                    onClick={() =>
                      setDraft({ ...draft, totalAmount: validationReport.mathExpectedTotal })
                    }
                    className="text-[11px] font-medium text-emerald-700 hover:underline cursor-pointer"
                  >
                    Igualar ({formatCurrencyBrl(validationReport.mathExpectedTotal)})
                  </button>
                )}
              </div>
              <input
                type="number"
                step="0.01"
                min="0"
                value={draft.totalAmount}
                onChange={(e) =>
                  setDraft({ ...draft, totalAmount: Math.max(0, Number(e.target.value) || 0) })
                }
                className="w-full px-2.5 py-1.5 text-sm font-mono tabular-nums font-semibold bg-white border border-slate-300 rounded-lg"
              />
            </div>
          </div>

          {/* Validation Gate Report */}
          <div className="space-y-3 pt-2 border-t border-slate-200">
            <div className="flex items-center gap-2">
              {validationReport.valid ? (
                <CheckCircle2 className="w-4 h-4 text-emerald-700 shrink-0" />
              ) : (
                <AlertTriangle className="w-4 h-4 text-red-700 shrink-0" />
              )}
              <span
                className={`text-sm font-semibold ${
                  validationReport.valid ? 'text-emerald-700' : 'text-red-700'
                }`}
              >
                {validationReport.valid
                  ? 'Validação aprovada — pronto para gravar via MCP'
                  : 'Corrija os bloqueios abaixo antes de armazenar'}
              </span>
            </div>

            {validationReport.issues.length > 0 && (
              <ul className="space-y-2">
                {validationReport.issues.map((issue, idx) => (
                  <li
                    key={idx}
                    className={`p-3 rounded-lg border text-xs flex items-start gap-2 ${
                      issue.severity === 'error'
                        ? 'bg-red-50 border-red-200 text-red-800'
                        : 'bg-amber-50 border-amber-200 text-amber-900'
                    }`}
                  >
                    {issue.severity === 'error' ? (
                      <AlertCircle className="w-4 h-4 text-red-700 shrink-0 mt-0.5" />
                    ) : (
                      <AlertTriangle className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
                    )}
                    <span>{issue.message}</span>
                  </li>
                ))}
              </ul>
            )}

            {duplicateMatch && duplicateMatch.matchType === 'signature' && (
              <div className="p-3.5 rounded-lg bg-amber-50 border border-amber-200 space-y-2">
                <label className="block text-xs font-semibold text-amber-900">
                  Justificativa obrigatória para confirmar compra distinta com mesmo valor/data:
                </label>
                <input
                  type="text"
                  value={draft.duplicateOverrideReason}
                  onChange={(e) =>
                    setDraft({ ...draft, duplicateOverrideReason: e.target.value })
                  }
                  placeholder="Ex: Segunda compra do dia no mesmo estabelecimento"
                  className="w-full px-3 py-2 text-xs bg-white border border-amber-300 rounded-lg"
                />
              </div>
            )}

            <div className="flex items-center justify-end gap-3 pt-2">
              <button
                type="button"
                disabled={saving || !validationReport.valid}
                onClick={handleSavePurchase}
                className="inline-flex items-center gap-2 px-5 py-2.5 text-sm font-medium text-white bg-emerald-700 rounded-lg hover:bg-emerald-800 disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer"
              >
                <FileText className="w-4 h-4" />
                <span>{saving ? 'Validando & Gravando...' : 'Confirmar e Salvar via MCP'}</span>
              </button>
            </div>
          </div>
        </section>
      )}

      {showCamera && (
        <QrScannerModal
          onDetected={(val) => {
            setShowCamera(false);
            setQrInput(val);
            handleQrSubmit(val);
          }}
          onClose={() => setShowCamera(false)}
        />
      )}
    </div>
  );
};
