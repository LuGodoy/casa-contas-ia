import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  BarChart3,
  CheckCircle2,
  FilePlus2,
  HardDrive,
  History,
  LogOut,
  Menu,
  MessageSquare,
  Plus,
  Receipt,
  Settings,
  X,
} from 'lucide-react';
import { AdminView } from './components/AdminView.tsx';
import { AuthGate } from './components/AuthGate.tsx';
import { ChatView } from './components/ChatView.tsx';
import { DashboardView } from './components/DashboardView.tsx';
import { DataEntryView } from './components/DataEntryView.tsx';
import { ErrorBoundary } from './components/ErrorBoundary.tsx';
import { HistoryAndCompareView } from './components/HistoryAndCompareView.tsx';
import {
  ApiClientError,
  callMcpTool,
  fetchSessionInfo,
  SessionInfo,
} from './lib/api.ts';
import {
  auth,
  collection,
  completeGoogleRedirectIfPresent,
  db,
  doc,
  formatFirebaseAuthError,
  getCachedDriveAccessToken,
  handleFirestoreError,
  logoutGoogle,
  onAuthStateChanged,
  onSnapshot,
  OperationType,
  signInWithGoogleAndDrive,
  signInWithGoogleBasic,
  signInWithGoogleCredential,
  signInWithGoogleRedirect,
  testFirestoreConnection,
} from './lib/firebase.ts';
import {
  AppConfigRecord,
  CategoryRecord,
  DEFAULT_FAMILY_CATEGORIES,
  IncomeRecord,
  PurchaseItemRecord,
  PurchaseRecord,
} from './shared/types.ts';

type ActiveView = 'entry' | 'dashboard' | 'history' | 'chat' | 'admin';

function toIsoString(val: unknown): string {
  if (!val) return '';
  if (typeof val === 'string') return val;
  if (val instanceof Date) return val.toISOString();
  if (typeof val === 'object' && val !== null && 'toDate' in val) {
    const ts = val as { toDate?: () => Date };
    if (typeof ts.toDate === 'function') return ts.toDate().toISOString();
  }
  return '';
}

const DEFAULT_CONFIG: AppConfigRecord = {
  storageMode: 'firestore',
  driveFolderId: '',
  driveFolderName: 'CasaConta_IA',
  monthlyBudget: 4000,
  timezone: 'America/Sao_Paulo',
  updatedBy: '',
};

const AppContent: React.FC = () => {
  const [authState, setAuthState] = useState<'loading' | 'login' | 'unauthorized' | 'ready'>(
    'loading'
  );
  const [authLoading, setAuthLoading] = useState(false);
  const [authError, setAuthError] = useState('');
  const [authErrorCode, setAuthErrorCode] = useState('');
  const [currentEmail, setCurrentEmail] = useState('');
  const [session, setSession] = useState<SessionInfo | null>(null);

  // Home page is ALWAYS Data Entry ("Entrada de Dados")
  const [activeView, setActiveView] = useState<ActiveView>('entry');
  const [entryInitialTab, setEntryInitialTab] = useState<'qr' | 'income'>('qr');
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  const [purchases, setPurchases] = useState<PurchaseRecord[]>([]);
  const [items, setItems] = useState<PurchaseItemRecord[]>([]);
  const [incomes, setIncomes] = useState<IncomeRecord[]>([]);
  const [categories, setCategories] = useState<CategoryRecord[]>([]);
  const [dataLoading, setDataLoading] = useState(false);
  const [highlightedPurchaseId, setHighlightedPurchaseId] = useState<string | null>(null);
  const [driveReconnectNeeded, setDriveReconnectNeeded] = useState(false);
  const [toast, setToast] = useState<string>('');
  const [syncError, setSyncError] = useState<string>('');

  const reportSnapshotError = useCallback(
    (err: unknown, op: OperationType, path: string) => {
      try {
        handleFirestoreError(err, op, path);
      } catch {
        const msg = err instanceof Error ? err.message : String(err || 'Erro de permissão');
        setSyncError(`Falha na sincronização (${path}): ${msg}`);
      }
    },
    []
  );

  useEffect(() => {
    testFirestoreConnection();
  }, []);

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(''), 5500);
    return () => clearTimeout(t);
  }, [toast]);

  const loadSession = useCallback(async () => {
    try {
      const info = await fetchSessionInfo();
      setSession(info);
      setCurrentEmail(info.email);
      setAuthState('ready');
      setAuthError('');
      setAuthErrorCode('');
      if (info.config.storageMode === 'drive' && !getCachedDriveAccessToken()) {
        setDriveReconnectNeeded(true);
      }
    } catch (err) {
      if (err instanceof ApiClientError && err.status === 403) {
        setAuthState('unauthorized');
        setAuthError(err.message);
        setAuthErrorCode('');
      } else {
        setAuthState('login');
        setAuthError(err instanceof Error ? err.message : 'Falha na autenticação.');
      }
    }
  }, []);

  useEffect(() => {
    completeGoogleRedirectIfPresent().catch((err) => {
      const formatted = formatFirebaseAuthError(err);
      setAuthError(formatted.message);
      setAuthErrorCode(formatted.code);
    });
    const unsub = onAuthStateChanged(auth, async (user) => {
      if (!user) {
        setSession(null);
        setCurrentEmail('');
        setAuthState('login');
        return;
      }
      setCurrentEmail(user.email || '');
      setAuthState('loading');
      await loadSession();
    });
    return () => unsub();
  }, [loadSession]);

  const loadViaMcp = useCallback(async () => {
    if (!session) return;
    setDataLoading(true);
    try {
      const [pRes, iRes, incRes, cRes] = await Promise.all([
        callMcpTool<PurchaseRecord[]>('listar_compras', {}),
        callMcpTool<PurchaseItemRecord[]>('buscar_itens', {}),
        callMcpTool<IncomeRecord[]>('listar_receitas', {}),
        callMcpTool<CategoryRecord[]>('listar_categorias', {}),
      ]);
      setPurchases(pRes.result || []);
      setItems(iRes.result || []);
      setIncomes(incRes.result || []);
      setCategories(cRes.result || []);
      setDriveReconnectNeeded(false);
    } catch (err) {
      if (err instanceof ApiClientError && err.code === 'DRIVE_AUTH_REQUIRED') {
        setDriveReconnectNeeded(true);
      }
    } finally {
      setDataLoading(false);
    }
  }, [session]);

  const storageMode = session?.config.storageMode || 'firestore';

  // Keep config/app live in Firestore and seed categories on initial ready state
  useEffect(() => {
    if (authState !== 'ready' || !session) return;

    const unsubConfig = onSnapshot(
      doc(db, 'config', 'app'),
      (snap) => {
        if (snap.exists()) {
          const data = snap.data();
          setSession((prev) =>
            prev
              ? {
                  ...prev,
                  config: {
                    storageMode: (data.storageMode as 'firestore' | 'drive') || 'firestore',
                    driveFolderId: String(data.driveFolderId || ''),
                    driveFolderName: String(data.driveFolderName || 'CasaConta_IA'),
                    monthlyBudget: Number(data.monthlyBudget || 4000),
                    timezone: String(data.timezone || 'America/Sao_Paulo'),
                    updatedBy: String(data.updatedBy || ''),
                    updatedAt: toIsoString(data.updatedAt),
                  },
                }
              : prev
          );
        }
      },
      (err) => {
        reportSnapshotError(err, OperationType.GET, 'config/app');
      }
    );

    return () => unsubConfig();
  }, [authState, session?.uid, reportSnapshotError]);

  // Active storage data sync
  useEffect(() => {
    if (authState !== 'ready' || !session) return;
    setSyncError('');

    if (storageMode === 'drive') {
      loadViaMcp();
      return;
    }

    // Firestore real-time mode + ensure default categories are seeded via MCP
    callMcpTool<CategoryRecord[]>('listar_categorias', {}).catch((err) => {
      const msg = err instanceof Error ? err.message : String(err || 'Erro ao carregar categorias');
      setSyncError((prev) => prev || msg);
    });

    setDataLoading(true);
    const unsubPurchases = onSnapshot(
      collection(db, 'purchases'),
      (snap) => {
        const list = snap.docs
          .map((d) => {
            const data = d.data();
            return {
              id: d.id,
              dedupHash: String(data.dedupHash || ''),
              status: data.status || 'active',
              fiscalModel: data.fiscalModel || 'manual',
              fiscalKey: String(data.fiscalKey || ''),
              nfceNumber: String(data.nfceNumber || ''),
              series: String(data.series || ''),
              protocol: String(data.protocol || ''),
              storeName: String(data.storeName || ''),
              legalName: String(data.legalName || ''),
              cnpj: String(data.cnpj || ''),
              address: String(data.address || ''),
              city: String(data.city || ''),
              state: String(data.state || ''),
              issuedAt: String(data.issuedAt || ''),
              competenceMonth: String(data.competenceMonth || ''),
              qrCodeUrl: String(data.qrCodeUrl || ''),
              source: data.source || 'manual',
              grossTotal: Number(data.grossTotal || 0),
              receiptGlobalDiscount: Number(data.receiptGlobalDiscount || 0),
              otherCharges: Number(data.otherCharges || 0),
              totalAmount: Number(data.totalAmount || 0),
              paymentMethod: String(data.paymentMethod || ''),
              amountPaid: Number(data.amountPaid || 0),
              changeAmount: Number(data.changeAmount || 0),
              estimatedTaxesTotal: Number(data.estimatedTaxesTotal || 0),
              itemsCount: Number(data.itemsCount || 0),
              duplicateOverrideReason: String(data.duplicateOverrideReason || ''),
              addedByUid: String(data.addedByUid || ''),
              addedByEmail: String(data.addedByEmail || ''),
              addedByName: String(data.addedByName || ''),
              createdAt: toIsoString(data.createdAt),
              updatedAt: toIsoString(data.updatedAt),
            } as PurchaseRecord;
          })
          .sort((a, b) => b.issuedAt.localeCompare(a.issuedAt));
        setPurchases(list);
        setSyncError('');
        setDataLoading(false);
      },
      (err) => {
        setDataLoading(false);
        reportSnapshotError(err, OperationType.LIST, 'purchases');
      }
    );

    const unsubItems = onSnapshot(
      collection(db, 'items'),
      (snap) => {
        const list = snap.docs
          .map((d) => {
            const data = d.data();
            return {
              id: d.id,
              purchaseId: String(data.purchaseId || ''),
              status: data.status || 'active',
              storeName: String(data.storeName || ''),
              city: String(data.city || ''),
              purchasedAt: String(data.purchasedAt || ''),
              competenceMonth: String(data.competenceMonth || ''),
              productCode: String(data.productCode || ''),
              rawName: String(data.rawName || ''),
              canonicalName: String(data.canonicalName || ''),
              category: String(data.category || 'Diversos'),
              quantity: Number(data.quantity || 1),
              rawUnit: String(data.rawUnit || 'UN'),
              normalizedUnit: data.normalizedUnit || 'UN',
              conversionFactor: Number(data.conversionFactor || 1),
              unitPrice: Number(data.unitPrice || 0),
              grossItemTotal: Number(data.grossItemTotal || 0),
              itemDiscount: Number(data.itemDiscount || 0),
              netItemTotal: Number(data.netItemTotal || 0),
              unitNormalizedPrice: Number(data.unitNormalizedPrice || 0),
              addedByUid: String(data.addedByUid || ''),
            } as PurchaseItemRecord;
          })
          .sort((a, b) => b.purchasedAt.localeCompare(a.purchasedAt));
        setItems(list);
      },
      (err) => {
        reportSnapshotError(err, OperationType.LIST, 'items');
      }
    );

    const unsubIncomes = onSnapshot(
      collection(db, 'incomes'),
      (snap) => {
        const list = snap.docs
          .map((d) => {
            const data = d.data();
            return {
              id: d.id,
              name: String(data.name || ''),
              amount: Number(data.amount || 0),
              receivedAt: String(data.receivedAt || ''),
              competenceMonth: String(data.competenceMonth || ''),
              paymentMethod: String(data.paymentMethod || ''),
              notes: String(data.notes || ''),
              status: data.status || 'active',
              addedByUid: String(data.addedByUid || ''),
              addedByEmail: String(data.addedByEmail || ''),
              addedByName: String(data.addedByName || ''),
              createdAt: toIsoString(data.createdAt),
              updatedAt: toIsoString(data.updatedAt),
            } as IncomeRecord;
          })
          .sort((a, b) => b.receivedAt.localeCompare(a.receivedAt));
        setIncomes(list);
      },
      (err) => {
        reportSnapshotError(err, OperationType.LIST, 'incomes');
      }
    );

    const unsubCategories = onSnapshot(
      collection(db, 'categories'),
      (snap) => {
        const list = snap.docs.map((d) => {
          const data = d.data();
          return {
            id: d.id,
            name: String(data.name || ''),
            slug: String(data.slug || d.id),
            monthlyLimit: Number(data.monthlyLimit || 0),
            isDefault: Boolean(data.isDefault),
            active: data.active !== false,
            createdBy: String(data.createdBy || ''),
          } as CategoryRecord;
        });
        setCategories(list);
      },
      (err) => {
        reportSnapshotError(err, OperationType.LIST, 'categories');
      }
    );

    return () => {
      unsubPurchases();
      unsubItems();
      unsubIncomes();
      unsubCategories();
    };
  }, [authState, session?.uid, storageMode, loadViaMcp, reportSnapshotError]);

  async function handleLogin() {
    setAuthLoading(true);
    setAuthError('');
    setAuthErrorCode('');
    try {
      await signInWithGoogleAndDrive();
      setDriveReconnectNeeded(false);
    } catch (err) {
      const formatted = formatFirebaseAuthError(err);
      setAuthError(formatted.message);
      setAuthErrorCode(formatted.code);
    } finally {
      setAuthLoading(false);
    }
  }

  async function handleLoginBasic() {
    setAuthLoading(true);
    setAuthError('');
    setAuthErrorCode('');
    try {
      await signInWithGoogleBasic();
    } catch (err) {
      const formatted = formatFirebaseAuthError(err);
      setAuthError(formatted.message);
      setAuthErrorCode(formatted.code);
    } finally {
      setAuthLoading(false);
    }
  }

  async function handleLoginRedirect() {
    setAuthLoading(true);
    setAuthError('');
    setAuthErrorCode('');
    try {
      await signInWithGoogleRedirect();
    } catch (err) {
      const formatted = formatFirebaseAuthError(err);
      setAuthError(formatted.message);
      setAuthErrorCode(formatted.code);
      setAuthLoading(false);
    }
  }

  const handleGisCredential = useCallback(async (idToken: string) => {
    setAuthLoading(true);
    setAuthError('');
    setAuthErrorCode('');
    try {
      await signInWithGoogleCredential(idToken);
    } catch (err) {
      const formatted = formatFirebaseAuthError(err);
      setAuthError(formatted.message);
      setAuthErrorCode(formatted.code);
    } finally {
      setAuthLoading(false);
    }
  }, []);

  async function handleReconnectDrive() {
    try {
      await signInWithGoogleAndDrive();
      setDriveReconnectNeeded(false);
      setToast('Conexão com Google Drive renovada.');
      if (storageMode === 'drive') {
        await loadViaMcp();
      }
    } catch (err) {
      const formatted = formatFirebaseAuthError(err);
      setToast(formatted.message);
    }
  }

  async function handleLogout() {
    await logoutGoogle();
    setSession(null);
    setSyncError('');
    setAuthState('login');
  }

  const effectiveCategories = useMemo<CategoryRecord[]>(() => {
    if (categories.length > 0) return categories;
    return DEFAULT_FAMILY_CATEGORIES.map((c) => ({
      id: c.slug,
      name: c.name,
      slug: c.slug,
      monthlyLimit: c.monthlyLimit,
      isDefault: true,
      active: true,
      createdBy: '',
    }));
  }, [categories]);

  const navItems = useMemo(() => {
    const base: Array<{ id: ActiveView; label: string; icon: React.ComponentType<{ className?: string }> }> = [
      { id: 'entry', label: 'Entrada de Dados', icon: FilePlus2 },
      { id: 'dashboard', label: 'Dashboard', icon: BarChart3 },
      { id: 'history', label: 'Histórico & Comparador', icon: History },
      { id: 'chat', label: 'Chat IA', icon: MessageSquare },
    ];
    if (session?.role === 'admin') {
      base.push({ id: 'admin', label: 'Administração', icon: Settings });
    }
    return base;
  }, [session?.role]);

  const activeTitle =
    navItems.find((item) => item.id === activeView)?.label || 'Entrada de Dados';

  if (authState === 'loading') {
    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center p-6">
        <div className="text-sm text-slate-600">Validando sessão familiar...</div>
      </div>
    );
  }

  if (authState === 'login' || authState === 'unauthorized' || !session) {
    return (
      <AuthGate
        mode={authState === 'unauthorized' ? 'unauthorized' : 'login'}
        userEmail={currentEmail}
        errorMessage={authError}
        errorCode={authErrorCode}
        loading={authLoading}
        onLogin={handleLogin}
        onLoginBasic={handleLoginBasic}
        onLoginRedirect={handleLoginRedirect}
        onGisCredential={handleGisCredential}
        onLogout={handleLogout}
      />
    );
  }

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900 flex">
      {/* Desktop Sidebar */}
      <aside className="hidden lg:flex lg:w-64 lg:flex-col bg-white border-r border-slate-200 shrink-0">
        <div className="h-16 px-5 border-b border-slate-200 flex items-center gap-2.5">
          <Receipt className="w-5 h-5 text-emerald-700 shrink-0" />
          <span className="font-display text-base font-bold text-slate-900">CasaConta IA</span>
        </div>

        <nav className="flex-1 p-3 space-y-1">
          {navItems.map((item) => {
            const Icon = item.icon;
            const active = activeView === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setActiveView(item.id)}
                className={`w-full flex items-center gap-3 px-3.5 py-2.5 rounded-lg text-sm font-medium transition-colors cursor-pointer ${
                  active
                    ? 'bg-emerald-50 text-emerald-800 border border-emerald-200'
                    : 'text-slate-600 hover:bg-slate-50 hover:text-slate-900 border border-transparent'
                }`}
              >
                <Icon className={`w-4 h-4 shrink-0 ${active ? 'text-emerald-700' : 'text-slate-400'}`} />
                <span>{item.label}</span>
              </button>
            );
          })}
        </nav>

        <div className="p-4 border-t border-slate-200 space-y-2 text-xs text-slate-500">
          <div className="truncate font-mono text-slate-700">{session.email}</div>
          <div className="flex items-center justify-between">
            <span>{session.role === 'admin' ? 'Administrador' : 'Membro'}</span>
            <button
              type="button"
              onClick={handleLogout}
              className="inline-flex items-center gap-1 text-slate-600 hover:text-red-700 cursor-pointer"
            >
              <LogOut className="w-3.5 h-3.5" />
              Sair
            </button>
          </div>
        </div>
      </aside>

      {/* Mobile Drawer */}
      {mobileMenuOpen && (
        <div className="fixed inset-0 z-50 lg:hidden flex">
          <div
            className="fixed inset-0 bg-slate-900/50"
            onClick={() => setMobileMenuOpen(false)}
          />
          <div className="relative w-72 max-w-[85vw] bg-white h-full border-r border-slate-200 flex flex-col">
            <div className="h-16 px-5 border-b border-slate-200 flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Receipt className="w-5 h-5 text-emerald-700" />
                <span className="font-display font-bold text-slate-900">CasaConta IA</span>
              </div>
              <button
                type="button"
                onClick={() => setMobileMenuOpen(false)}
                className="p-1.5 text-slate-500 hover:text-slate-900"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <nav className="flex-1 p-3 space-y-1">
              {navItems.map((item) => {
                const Icon = item.icon;
                const active = activeView === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => {
                      setActiveView(item.id);
                      setMobileMenuOpen(false);
                    }}
                    className={`w-full flex items-center gap-3 px-3.5 py-2.5 rounded-lg text-sm font-medium ${
                      active
                        ? 'bg-emerald-50 text-emerald-800 border border-emerald-200'
                        : 'text-slate-600 hover:bg-slate-50'
                    }`}
                  >
                    <Icon className="w-4 h-4 shrink-0" />
                    <span>{item.label}</span>
                  </button>
                );
              })}
            </nav>
            <div className="p-4 border-t border-slate-200 flex items-center justify-between text-xs">
              <span className="truncate font-mono text-slate-700">{session.email}</span>
              <button
                type="button"
                onClick={handleLogout}
                className="inline-flex items-center gap-1 text-red-700 font-medium"
              >
                <LogOut className="w-3.5 h-3.5" />
                Sair
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Main Column */}
      <div className="flex-1 flex flex-col min-w-0">
        <header className="h-16 bg-white border-b border-slate-200 px-4 sm:px-6 flex items-center justify-between gap-4 shrink-0">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              className="lg:hidden p-2 -ml-2 text-slate-600 hover:text-slate-900 rounded-lg"
              aria-label="Abrir menu"
            >
              <Menu className="w-5 h-5" />
            </button>
            <h1 className="font-display text-lg font-semibold text-slate-900 truncate">
              {activeTitle}
            </h1>
          </div>

          <div className="flex items-center gap-3 shrink-0">
            <span className="hidden sm:inline text-xs text-slate-500">
              {storageMode === 'drive' ? 'Google Drive' : 'Firestore'} ·{' '}
              <span className="font-mono text-slate-700">{session.email}</span>
            </span>
            {activeView !== 'entry' && (
              <button
                type="button"
                onClick={() => setActiveView('entry')}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-emerald-700 text-white rounded-lg text-xs font-medium hover:bg-emerald-800 transition-colors cursor-pointer"
              >
                <Plus className="w-4 h-4" />
                Novo Lançamento
              </button>
            )}
          </div>
        </header>

        {/* Drive token reconnection notice (token stays in memory only) */}
        {driveReconnectNeeded && (
          <div className="bg-amber-50 border-b border-amber-200 px-4 sm:px-6 py-3 flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2.5 text-xs text-amber-900">
              <AlertTriangle className="w-4 h-4 text-amber-700 shrink-0" />
              <span>
                O armazenamento está em <strong>Google Drive</strong>. Renove a autorização OAuth em
                memória para ler ou gravar arquivos nesta sessão.
              </span>
            </div>
            <button
              type="button"
              onClick={handleReconnectDrive}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-amber-800 text-white rounded-lg text-xs font-medium hover:bg-amber-900 cursor-pointer"
            >
              <HardDrive className="w-3.5 h-3.5" />
              Conectar Google Drive
            </button>
          </div>
        )}

        {/* Sync error alert */}
        {syncError && (
          <div className="bg-red-50 border-b border-red-200 px-4 sm:px-6 py-2.5 flex items-center justify-between gap-3 text-xs text-red-900">
            <div className="flex items-center gap-2">
              <AlertTriangle className="w-4 h-4 text-red-700 shrink-0" />
              <span>{syncError}</span>
            </div>
            <button
              type="button"
              onClick={() => setSyncError('')}
              className="text-red-700 hover:text-red-900 cursor-pointer shrink-0"
            >
              Fechar
            </button>
          </div>
        )}

        {/* Toast confirmation */}
        {toast && (
          <div className="bg-emerald-50 border-b border-emerald-200 px-4 sm:px-6 py-2.5 flex items-center justify-between gap-3 text-xs text-emerald-900">
            <div className="flex items-center gap-2">
              <CheckCircle2 className="w-4 h-4 text-emerald-700 shrink-0" />
              <span>{toast}</span>
            </div>
            <button
              type="button"
              onClick={() => setToast('')}
              className="text-emerald-700 hover:text-emerald-900 cursor-pointer"
            >
              Fechar
            </button>
          </div>
        )}

        <main className="flex-1 p-4 sm:p-6 overflow-y-auto">
          {activeView === 'entry' && (
            <DataEntryView
              categories={effectiveCategories}
              storageMode={storageMode}
              initialTab={entryInitialTab}
              onDataSaved={(msg) => {
                setToast(msg);
                if (storageMode === 'drive') loadViaMcp();
              }}
              onRequireDriveReconnect={() => setDriveReconnectNeeded(true)}
              onViewPurchase={(purchaseId) => {
                setHighlightedPurchaseId(purchaseId);
                setActiveView('history');
              }}
            />
          )}

          {activeView === 'dashboard' && (
            <DashboardView
              purchases={purchases}
              items={items}
              incomes={incomes}
              categories={effectiveCategories}
              config={session.config || DEFAULT_CONFIG}
              loading={dataLoading}
              userRole={session.role}
              onGoToEntry={(tab) => {
                setEntryInitialTab(tab || 'qr');
                setActiveView('entry');
              }}
              onDataChanged={(msg) => {
                setToast(msg);
                if (storageMode === 'drive') loadViaMcp();
              }}
            />
          )}

          {activeView === 'history' && (
            <HistoryAndCompareView
              purchases={purchases}
              items={items}
              incomes={incomes}
              categories={effectiveCategories}
              currentUserEmail={session.email}
              userRole={session.role}
              highlightedPurchaseId={highlightedPurchaseId}
              onClearHighlight={() => setHighlightedPurchaseId(null)}
              onRefresh={() => {
                if (storageMode === 'drive') loadViaMcp();
              }}
            />
          )}

          {activeView === 'chat' && (
            <ChatView
              storageMode={storageMode}
              onDataChanged={(msg) => {
                setToast(msg);
                if (storageMode === 'drive') loadViaMcp();
              }}
              onRequireDriveReconnect={() => setDriveReconnectNeeded(true)}
            />
          )}

          {activeView === 'admin' && session.role === 'admin' && (
            <AdminView
              config={session.config || DEFAULT_CONFIG}
              categories={effectiveCategories}
              currentUserEmail={session.email}
              onConfigUpdated={loadSession}
              onDataChanged={(msg) => {
                setToast(msg);
                if (storageMode === 'drive') loadViaMcp();
              }}
              onRequireDriveReconnect={() => setDriveReconnectNeeded(true)}
            />
          )}
        </main>
      </div>
    </div>
  );
};

export default function App() {
  return (
    <ErrorBoundary>
      <AppContent />
    </ErrorBoundary>
  );
}
