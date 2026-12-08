import React, { useEffect, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  ArrowLeftRight,
  CheckCircle2,
  Database,
  HardDrive,
  Plus,
  RefreshCw,
  Shield,
  Tag,
  Trash2,
  UserPlus,
} from 'lucide-react';
import {
  ApiClientError,
  callMcpTool,
  formatCurrencyBrl,
  migrateStorageBackend,
} from '../lib/api.ts';
import {
  auth,
  collection,
  db,
  deleteDoc,
  doc,
  getCachedDriveAccessToken,
  handleFirestoreError,
  onSnapshot,
  OperationType,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
} from '../lib/firebase.ts';
import { sha256HexBrowserOrNode } from '../shared/fiscal.ts';
import {
  AppConfigRecord,
  AuditLogRecord,
  AuthorizedEmailRecord,
  BOOTSTRAP_ADMIN_EMAIL,
  CategoryRecord,
  StorageMode,
  UserRole,
} from '../shared/types.ts';

interface AdminViewProps {
  config: AppConfigRecord;
  categories: CategoryRecord[];
  currentUserEmail: string;
  onConfigUpdated: () => Promise<void>;
  onDataChanged: (message: string) => void;
  onRequireDriveReconnect: () => void;
}

function formatFsTimestamp(val: unknown): string {
  if (!val) return '';
  if (typeof val === 'string') return val;
  if (val instanceof Date) return val.toISOString();
  if (typeof val === 'object' && val !== null && 'toDate' in val) {
    const ts = val as { toDate?: () => Date };
    if (typeof ts.toDate === 'function') {
      return ts.toDate().toISOString();
    }
  }
  return '';
}

export const AdminView: React.FC<AdminViewProps> = ({
  config,
  categories,
  currentUserEmail,
  onConfigUpdated,
  onDataChanged,
  onRequireDriveReconnect,
}) => {
  const [authorizedList, setAuthorizedList] = useState<AuthorizedEmailRecord[]>([]);
  const [auditLogs, setAuditLogs] = useState<AuditLogRecord[]>([]);
  const [newEmail, setNewEmail] = useState('');
  const [newDisplayName, setNewDisplayName] = useState('');
  const [newRole, setNewRole] = useState<UserRole>('member');
  const [budgetInput, setBudgetInput] = useState(String(config.monthlyBudget || 4000));
  const [driveFolderInput, setDriveFolderInput] = useState(config.driveFolderName || 'CasaConta_IA');
  const [catName, setCatName] = useState('');
  const [catLimit, setCatLimit] = useState('0');
  const [busyAction, setBusyAction] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [statusMsg, setStatusMsg] = useState('');
  const [confirmModeSwitch, setConfirmModeSwitch] = useState<{
    targetMode: StorageMode;
    migrateData: boolean;
  } | null>(null);
  const [confirmDeleteUser, setConfirmDeleteUser] = useState<AuthorizedEmailRecord | null>(null);

  useEffect(() => {
    setBudgetInput(String(config.monthlyBudget || 4000));
    setDriveFolderInput(config.driveFolderName || 'CasaConta_IA');
  }, [config.monthlyBudget, config.driveFolderName]);

  useEffect(() => {
    const unsubEmails = onSnapshot(
      collection(db, 'authorizedEmails'),
      (snap) => {
        const list = snap.docs.map((d) => {
          const data = d.data();
          return {
            id: d.id,
            email: String(data.email || ''),
            role: (data.role as UserRole) || 'member',
            active: Boolean(data.active),
            displayName: typeof data.displayName === 'string' ? data.displayName : '',
            authorizedBy: String(data.authorizedBy || ''),
            createdAt: formatFsTimestamp(data.createdAt),
            updatedAt: formatFsTimestamp(data.updatedAt),
          };
        });
        list.sort((a, b) => a.email.localeCompare(b.email));
        setAuthorizedList(list);
      },
      (err) => {
        try {
          handleFirestoreError(err, OperationType.LIST, 'authorizedEmails');
        } catch {
          setErrorMsg(
            `Erro ao listar authorizedEmails: ${err instanceof Error ? err.message : String(err)}`
          );
        }
      }
    );

    const unsubAudit = onSnapshot(
      query(collection(db, 'auditLogs'), orderBy('createdAt', 'desc')),
      (snap) => {
        const list = snap.docs.slice(0, 40).map((d) => {
          const data = d.data();
          return {
            id: d.id,
            action: String(data.action || ''),
            targetType: String(data.targetType || ''),
            targetId: String(data.targetId || ''),
            summary: String(data.summary || ''),
            actorEmail: String(data.actorEmail || ''),
            actorUid: String(data.actorUid || ''),
            createdAt: formatFsTimestamp(data.createdAt),
          };
        });
        setAuditLogs(list);
      },
      (err) => {
        try {
          handleFirestoreError(err, OperationType.LIST, 'auditLogs');
        } catch {
          setErrorMsg(
            `Erro ao listar auditLogs: ${err instanceof Error ? err.message : String(err)}`
          );
        }
      }
    );

    return () => {
      unsubEmails();
      unsubAudit();
    };
  }, []);

  async function writeAuditEntry(
    action: string,
    targetType: string,
    targetId: string,
    summary: string
  ) {
    const user = auth.currentUser;
    if (!user?.email) return;
    const logId = `adm_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    await setDoc(doc(db, 'auditLogs', logId), {
      action,
      targetType,
      targetId: targetId.slice(0, 128),
      summary: summary.slice(0, 300),
      actorEmail: user.email.toLowerCase(),
      actorUid: user.uid,
      createdAt: serverTimestamp(),
    });
  }

  function countActiveAdmins(excludingId?: string): number {
    let count = authorizedList.filter(
      (u) => u.id !== excludingId && u.active && u.role === 'admin'
    ).length;
    const bootstrapInList = authorizedList.some(
      (u) => u.email.toLowerCase() === BOOTSTRAP_ADMIN_EMAIL && u.id !== excludingId
    );
    if (!bootstrapInList && currentUserEmail.toLowerCase() === BOOTSTRAP_ADMIN_EMAIL) {
      count += 1;
    }
    return count;
  }

  async function handleAddAuthorizedEmail(e: React.FormEvent) {
    e.preventDefault();
    const normalized = newEmail.trim().toLowerCase();
    if (!normalized || !normalized.includes('@')) {
      setErrorMsg('Informe um endereço de e-mail Google válido.');
      return;
    }
    setBusyAction(true);
    setErrorMsg('');
    setStatusMsg('');

    try {
      const emailHash = await sha256HexBrowserOrNode(normalized);
      const existing = authorizedList.find((item) => item.id === emailHash);
      if (existing) {
        await updateDoc(doc(db, 'authorizedEmails', emailHash), {
          role: newRole,
          active: true,
          displayName: newDisplayName.trim() || existing.displayName || '',
          authorizedBy: currentUserEmail.toLowerCase(),
          updatedAt: serverTimestamp(),
        });
      } else {
        await setDoc(doc(db, 'authorizedEmails', emailHash), {
          email: normalized,
          role: newRole,
          active: true,
          displayName: newDisplayName.trim(),
          authorizedBy: currentUserEmail.toLowerCase(),
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      }

      await writeAuditEntry(
        'AUTHORIZE_EMAIL',
        'authorizedEmails',
        emailHash,
        `E-mail autorizado: ${normalized} (${newRole})`
      );

      setNewEmail('');
      setNewDisplayName('');
      setNewRole('member');
      setStatusMsg(`E-mail ${normalized} autorizado com perfil ${newRole}.`);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Erro ao autorizar e-mail.');
    } finally {
      setBusyAction(false);
    }
  }

  async function handleToggleUserActive(record: AuthorizedEmailRecord) {
    if (record.email.toLowerCase() === BOOTSTRAP_ADMIN_EMAIL && record.active) {
      setErrorMsg('O administrador principal do sistema não pode ser desativado.');
      return;
    }
    if (record.active && record.role === 'admin' && countActiveAdmins(record.id) === 0) {
      setErrorMsg('Não é permitido desativar o último administrador ativo.');
      return;
    }
    setBusyAction(true);
    setErrorMsg('');
    try {
      await updateDoc(doc(db, 'authorizedEmails', record.id), {
        role: record.role,
        active: !record.active,
        authorizedBy: currentUserEmail.toLowerCase(),
        updatedAt: serverTimestamp(),
      });
      await writeAuditEntry(
        'TOGGLE_EMAIL_ACCESS',
        'authorizedEmails',
        record.id,
        `${record.email}: acesso ${!record.active ? 'reativado' : 'revogado'}`
      );
      setStatusMsg(`Acesso de ${record.email} ${!record.active ? 'ativado' : 'revogado'}.`);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Erro ao atualizar acesso.');
    } finally {
      setBusyAction(false);
    }
  }

  async function handleToggleUserRole(record: AuthorizedEmailRecord) {
    const nextRole: UserRole = record.role === 'admin' ? 'member' : 'admin';
    if (record.email.toLowerCase() === BOOTSTRAP_ADMIN_EMAIL && nextRole !== 'admin') {
      setErrorMsg('O administrador principal deve permanecer como admin.');
      return;
    }
    if (record.role === 'admin' && nextRole !== 'admin' && countActiveAdmins(record.id) === 0) {
      setErrorMsg('Não é permitido rebaixar o último administrador ativo.');
      return;
    }
    setBusyAction(true);
    setErrorMsg('');
    try {
      await updateDoc(doc(db, 'authorizedEmails', record.id), {
        role: nextRole,
        active: record.active,
        authorizedBy: currentUserEmail.toLowerCase(),
        updatedAt: serverTimestamp(),
      });
      await writeAuditEntry(
        'CHANGE_EMAIL_ROLE',
        'authorizedEmails',
        record.id,
        `${record.email}: perfil alterado para ${nextRole}`
      );
      setStatusMsg(`Perfil de ${record.email} alterado para ${nextRole}.`);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Erro ao alterar perfil.');
    } finally {
      setBusyAction(false);
    }
  }

  async function handleConfirmDeleteEmail() {
    if (!confirmDeleteUser) return;
    if (confirmDeleteUser.email.toLowerCase() === BOOTSTRAP_ADMIN_EMAIL) {
      setErrorMsg('O administrador principal não pode ser removido.');
      setConfirmDeleteUser(null);
      return;
    }
    if (
      confirmDeleteUser.role === 'admin' &&
      confirmDeleteUser.active &&
      countActiveAdmins(confirmDeleteUser.id) === 0
    ) {
      setErrorMsg('Não é permitido excluir o último administrador ativo.');
      setConfirmDeleteUser(null);
      return;
    }
    setBusyAction(true);
    setErrorMsg('');
    try {
      await deleteDoc(doc(db, 'authorizedEmails', confirmDeleteUser.id));
      await writeAuditEntry(
        'REMOVE_EMAIL',
        'authorizedEmails',
        confirmDeleteUser.id,
        `E-mail removido da lista: ${confirmDeleteUser.email}`
      );
      setStatusMsg(`E-mail ${confirmDeleteUser.email} removido.`);
      setConfirmDeleteUser(null);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Erro ao remover e-mail.');
    } finally {
      setBusyAction(false);
    }
  }

  async function handleSaveAppSettings(e: React.FormEvent) {
    e.preventDefault();
    const parsedBudget = Math.max(0, Number(budgetInput) || 0);
    setBusyAction(true);
    setErrorMsg('');
    setStatusMsg('');
    try {
      await updateDoc(doc(db, 'config', 'app'), {
        monthlyBudget: parsedBudget,
        driveFolderName: driveFolderInput.trim() || 'CasaConta_IA',
        updatedBy: currentUserEmail.toLowerCase(),
        updatedAt: serverTimestamp(),
      });
      await writeAuditEntry(
        'UPDATE_CONFIG',
        'config',
        'app',
        `Orçamento mensal: ${formatCurrencyBrl(parsedBudget)} | Pasta Drive: ${driveFolderInput.trim() || 'CasaConta_IA'}`
      );
      await onConfigUpdated();
      setStatusMsg('Configurações gerais atualizadas.');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Erro ao salvar configurações.');
    } finally {
      setBusyAction(false);
    }
  }

  async function handleExecuteStorageSwitch() {
    if (!confirmModeSwitch) return;
    const { targetMode, migrateData } = confirmModeSwitch;
    const touchesDrive = targetMode === 'drive' || config.storageMode === 'drive';

    if (touchesDrive && !getCachedDriveAccessToken()) {
      setConfirmModeSwitch(null);
      onRequireDriveReconnect();
      return;
    }

    setBusyAction(true);
    setErrorMsg('');
    setStatusMsg('');

    try {
      let migrationSummary = '';
      if (migrateData && targetMode !== config.storageMode) {
        const res = await migrateStorageBackend(config.storageMode, targetMode);
        migrationSummary = ` Migração concluída: ${res.migratedPurchases} compras, ${res.migratedIncomes} receitas, ${res.categoriesSynced} categorias (${res.skippedDuplicates} duplicadas ignoradas).`;
      }

      if (targetMode !== config.storageMode) {
        await updateDoc(doc(db, 'config', 'app'), {
          storageMode: targetMode,
          updatedBy: currentUserEmail.toLowerCase(),
          updatedAt: serverTimestamp(),
        });
        await writeAuditEntry(
          'SWITCH_STORAGE_MODE',
          'config',
          'app',
          `Armazenamento alterado de ${config.storageMode} para ${targetMode}.${migrationSummary}`
        );
      }

      setConfirmModeSwitch(null);
      await onConfigUpdated();
      onDataChanged(
        `Armazenamento ativo alterado para ${
          targetMode === 'drive' ? 'Google Drive' : 'Firebase Firestore'
        }.${migrationSummary}`
      );
      setStatusMsg(
        `Armazenamento ativo: ${
          targetMode === 'drive' ? 'Google Drive' : 'Firebase Firestore'
        }.${migrationSummary}`
      );
    } catch (err) {
      if (err instanceof ApiClientError && err.code === 'DRIVE_AUTH_REQUIRED') {
        onRequireDriveReconnect();
      }
      setErrorMsg(err instanceof Error ? err.message : 'Falha na troca/migração de armazenamento.');
    } finally {
      setBusyAction(false);
    }
  }

  async function handleSaveCategory(e: React.FormEvent) {
    e.preventDefault();
    if (!catName.trim()) {
      setErrorMsg('Informe o nome da categoria.');
      return;
    }
    setBusyAction(true);
    setErrorMsg('');
    setStatusMsg('');
    try {
      await callMcpTool('salvar_categoria', {
        name: catName.trim(),
        monthlyLimit: Math.max(0, Number(catLimit) || 0),
        active: true,
      });
      setCatName('');
      setCatLimit('0');
      onDataChanged('Categoria salva com sucesso via MCP.');
      setStatusMsg('Categoria atualizada no catálogo ativo.');
    } catch (err) {
      if (err instanceof ApiClientError && err.code === 'DRIVE_AUTH_REQUIRED') {
        onRequireDriveReconnect();
      }
      setErrorMsg(err instanceof Error ? err.message : 'Erro ao salvar categoria.');
    } finally {
      setBusyAction(false);
    }
  }

  return (
    <div className="max-w-6xl mx-auto space-y-6">
      {errorMsg && (
        <div className="p-4 rounded-xl border border-red-200 bg-red-50 text-sm text-red-800 flex items-center gap-2.5">
          <AlertCircle className="w-4 h-4 text-red-700 shrink-0" />
          <span>{errorMsg}</span>
        </div>
      )}

      {statusMsg && (
        <div className="p-4 rounded-xl border border-emerald-200 bg-emerald-50 text-sm text-emerald-900 flex items-center gap-2.5">
          <CheckCircle2 className="w-4 h-4 text-emerald-700 shrink-0" />
          <span>{statusMsg}</span>
        </div>
      )}

      {/* Storage Mode & Migration */}
      <section className="bg-white border border-slate-200 rounded-xl p-6 space-y-5">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="space-y-1">
            <h2 className="font-display text-lg font-semibold text-slate-900">
              Armazenamento Exclusivo da Família
            </h2>
            <p className="text-sm text-slate-600">
              Escolha onde as compras, notas fiscais, itens e receitas serão gravados. A lista de
              e-mails autorizados e a auditoria permanecem protegidas no núcleo Firestore.
            </p>
          </div>
          <div className="text-xs font-mono text-slate-600">
            Ativo:{' '}
            <strong className="text-emerald-700">
              {config.storageMode === 'drive' ? 'Google Drive' : 'Firebase Firestore'}
            </strong>
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div
            className={`p-4 rounded-xl border space-y-3 ${
              config.storageMode === 'firestore'
                ? 'border-emerald-600 bg-emerald-50/40'
                : 'border-slate-200 bg-white'
            }`}
          >
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Database className="w-5 h-5 text-emerald-700" />
                <span className="font-semibold text-sm text-slate-900">Firebase Firestore</span>
              </div>
              {config.storageMode === 'firestore' && (
                <span className="text-xs font-medium text-emerald-700">Modo ativo</span>
              )}
            </div>
            <p className="text-xs text-slate-600 leading-relaxed">
              Sincronização em tempo real entre todos os familiares, transações atômicas e consultas
              diretas com regras Zero-Trust.
            </p>
            {config.storageMode !== 'firestore' && (
              <div className="flex flex-wrap gap-2 pt-1">
                <button
                  type="button"
                  disabled={busyAction}
                  onClick={() =>
                    setConfirmModeSwitch({ targetMode: 'firestore', migrateData: true })
                  }
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium bg-emerald-700 text-white hover:bg-emerald-800 cursor-pointer"
                >
                  <ArrowLeftRight className="w-3.5 h-3.5" />
                  Migrar do Drive e ativar Firestore
                </button>
                <button
                  type="button"
                  disabled={busyAction}
                  onClick={() =>
                    setConfirmModeSwitch({ targetMode: 'firestore', migrateData: false })
                  }
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium border border-slate-300 bg-white text-slate-700 hover:bg-slate-50 cursor-pointer"
                >
                  Apenas alternar
                </button>
              </div>
            )}
          </div>

          <div
            className={`p-4 rounded-xl border space-y-3 ${
              config.storageMode === 'drive'
                ? 'border-emerald-600 bg-emerald-50/40'
                : 'border-slate-200 bg-white'
            }`}
          >
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <HardDrive className="w-5 h-5 text-emerald-700" />
                <span className="font-semibold text-sm text-slate-900">Google Drive (JSON)</span>
              </div>
              {config.storageMode === 'drive' && (
                <span className="text-xs font-medium text-emerald-700">Modo ativo</span>
              )}
            </div>
            <p className="text-xs text-slate-600 leading-relaxed">
              Grava arquivos mensais particionados (<span className="font-mono">ledger_YYYY-MM.json</span>
              ) na pasta <span className="font-mono">{config.driveFolderName || 'CasaConta_IA'}</span>{' '}
              com controle de revisão otimista.
            </p>
            {config.storageMode !== 'drive' && (
              <div className="flex flex-wrap gap-2 pt-1">
                <button
                  type="button"
                  disabled={busyAction}
                  onClick={() =>
                    setConfirmModeSwitch({ targetMode: 'drive', migrateData: true })
                  }
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium bg-emerald-700 text-white hover:bg-emerald-800 cursor-pointer"
                >
                  <ArrowLeftRight className="w-3.5 h-3.5" />
                  Migrar para Drive e ativar
                </button>
                <button
                  type="button"
                  disabled={busyAction}
                  onClick={() =>
                    setConfirmModeSwitch({ targetMode: 'drive', migrateData: false })
                  }
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium border border-slate-300 bg-white text-slate-700 hover:bg-slate-50 cursor-pointer"
                >
                  Apenas alternar
                </button>
              </div>
            )}
          </div>
        </div>

        {/* Budget & Drive folder settings */}
        <form
          onSubmit={handleSaveAppSettings}
          className="pt-4 border-t border-slate-200 grid grid-cols-1 md:grid-cols-3 gap-4 items-end"
        >
          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">
              Teto de Orçamento Mensal da Família (R$)
            </label>
            <input
              type="number"
              step="0.01"
              min="0"
              value={budgetInput}
              onChange={(e) => setBudgetInput(e.target.value)}
              className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg font-mono tabular-nums"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">
              Pasta no Google Drive
            </label>
            <input
              type="text"
              value={driveFolderInput}
              onChange={(e) => setDriveFolderInput(e.target.value)}
              className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg font-mono"
            />
          </div>
          <div>
            <button
              type="submit"
              disabled={busyAction}
              className="inline-flex items-center gap-2 px-4 py-2 bg-slate-900 text-white rounded-lg text-sm font-medium hover:bg-slate-800 disabled:opacity-60 cursor-pointer"
            >
              <RefreshCw className="w-4 h-4" />
              Salvar Parâmetros
            </button>
          </div>
        </form>
      </section>

      {/* Authorized Emails */}
      <section className="bg-white border border-slate-200 rounded-xl p-6 space-y-5">
        <div className="space-y-1">
          <h2 className="font-display text-lg font-semibold text-slate-900 flex items-center gap-2">
            <Shield className="w-5 h-5 text-emerald-700" />
            <span>E-mails Autorizados da Família</span>
          </h2>
          <p className="text-sm text-slate-600">
            Somente contas Google verificadas listadas abaixo podem acessar o CasaConta IA.
          </p>
        </div>

        <form
          onSubmit={handleAddAuthorizedEmail}
          className="grid grid-cols-1 md:grid-cols-4 gap-3 items-end bg-slate-50 border border-slate-200 rounded-xl p-4"
        >
          <div className="md:col-span-2">
            <label className="block text-xs font-medium text-slate-700 mb-1">E-mail Google</label>
            <input
              type="email"
              required
              value={newEmail}
              onChange={(e) => setNewEmail(e.target.value)}
              placeholder="familiar@gmail.com"
              className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">Nome (opcional)</label>
            <input
              type="text"
              value={newDisplayName}
              onChange={(e) => setNewDisplayName(e.target.value)}
              placeholder="Ex: Maria"
              className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white"
            />
          </div>
          <div className="flex items-end gap-2">
            <div className="flex-1">
              <label className="block text-xs font-medium text-slate-700 mb-1">Perfil</label>
              <select
                value={newRole}
                onChange={(e) => setNewRole(e.target.value as UserRole)}
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white"
              >
                <option value="member">Membro</option>
                <option value="admin">Admin</option>
              </select>
            </div>
            <button
              type="submit"
              disabled={busyAction}
              className="inline-flex items-center gap-1.5 px-4 py-2 bg-emerald-700 text-white rounded-lg text-sm font-medium hover:bg-emerald-800 disabled:opacity-60 cursor-pointer shrink-0"
            >
              <UserPlus className="w-4 h-4" />
              Autorizar
            </button>
          </div>
        </form>

        <div className="overflow-x-auto border border-slate-200 rounded-xl">
          <table className="w-full text-sm text-left">
            <thead className="bg-slate-50 border-b border-slate-200 text-xs text-slate-600 uppercase">
              <tr>
                <th className="py-2.5 px-4">E-mail</th>
                <th className="py-2.5 px-4">Perfil</th>
                <th className="py-2.5 px-4">Status</th>
                <th className="py-2.5 px-4">Autorizado por</th>
                <th className="py-2.5 px-4 text-right">Ações</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {authorizedList.map((u) => {
                const isBootstrap = u.email.toLowerCase() === BOOTSTRAP_ADMIN_EMAIL;
                return (
                  <tr key={u.id} className="hover:bg-slate-50/70">
                    <td className="py-3 px-4">
                      <div className="font-mono text-xs text-slate-900">{u.email}</div>
                      {u.displayName && (
                        <div className="text-xs text-slate-500">{u.displayName}</div>
                      )}
                    </td>
                    <td className="py-3 px-4 text-xs font-medium text-slate-700">
                      {u.role === 'admin' ? 'Administrador' : 'Membro'}
                    </td>
                    <td className="py-3 px-4 text-xs font-medium">
                      <span className={u.active ? 'text-emerald-700' : 'text-red-700'}>
                        {u.active ? 'Ativo' : 'Revogado'}
                      </span>
                    </td>
                    <td className="py-3 px-4 text-xs text-slate-500 font-mono">
                      {u.authorizedBy}
                    </td>
                    <td className="py-3 px-4 text-right">
                      <div className="inline-flex items-center gap-2">
                        {!isBootstrap && (
                          <>
                            <button
                              type="button"
                              disabled={busyAction}
                              onClick={() => handleToggleUserRole(u)}
                              className="px-2.5 py-1 text-xs border border-slate-300 rounded-lg text-slate-700 hover:bg-slate-50 cursor-pointer"
                            >
                              {u.role === 'admin' ? 'Tornar Membro' : 'Tornar Admin'}
                            </button>
                            <button
                              type="button"
                              disabled={busyAction}
                              onClick={() => handleToggleUserActive(u)}
                              className="px-2.5 py-1 text-xs border border-slate-300 rounded-lg text-slate-700 hover:bg-slate-50 cursor-pointer"
                            >
                              {u.active ? 'Revogar' : 'Reativar'}
                            </button>
                            <button
                              type="button"
                              disabled={busyAction}
                              onClick={() => setConfirmDeleteUser(u)}
                              className="p-1.5 text-red-700 hover:bg-red-50 rounded-lg cursor-pointer"
                              aria-label={`Remover ${u.email}`}
                            >
                              <Trash2 className="w-4 h-4" />
                            </button>
                          </>
                        )}
                        {isBootstrap && (
                          <span className="text-xs text-slate-400">Admin principal</span>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })}
              {authorizedList.length === 0 && (
                <tr>
                  <td colSpan={5} className="py-6 px-4 text-center text-xs text-slate-500">
                    Apenas o administrador principal ({BOOTSTRAP_ADMIN_EMAIL}) está ativo no momento.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </section>

      {/* Categories */}
      <section className="bg-white border border-slate-200 rounded-xl p-6 space-y-4">
        <div className="space-y-1">
          <h2 className="font-display text-lg font-semibold text-slate-900 flex items-center gap-2">
            <Tag className="w-5 h-5 text-emerald-700" />
            <span>Categorias &amp; Limites Mensais</span>
          </h2>
          <p className="text-sm text-slate-600">
            Configure tetos mensais por categoria para receber alertas no Dashboard.
          </p>
        </div>

        <form onSubmit={handleSaveCategory} className="flex flex-wrap items-end gap-3">
          <div className="flex-1 min-w-[200px]">
            <label className="block text-xs font-medium text-slate-700 mb-1">
              Nome da Categoria
            </label>
            <input
              type="text"
              value={catName}
              onChange={(e) => setCatName(e.target.value)}
              placeholder="Ex: Alimentação ou Farmácia"
              className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
            />
          </div>
          <div className="w-44">
            <label className="block text-xs font-medium text-slate-700 mb-1">
              Teto Mensal (R$)
            </label>
            <input
              type="number"
              min="0"
              step="0.01"
              value={catLimit}
              onChange={(e) => setCatLimit(e.target.value)}
              className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg font-mono tabular-nums"
            />
          </div>
          <button
            type="submit"
            disabled={busyAction}
            className="inline-flex items-center gap-1.5 px-4 py-2 bg-emerald-700 text-white rounded-lg text-sm font-medium hover:bg-emerald-800 cursor-pointer"
          >
            <Plus className="w-4 h-4" />
            Salvar Categoria
          </button>
        </form>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
          {categories.map((cat) => (
            <div
              key={cat.id}
              className="p-3.5 rounded-lg border border-slate-200 flex items-center justify-between gap-3"
            >
              <div>
                <div className="text-sm font-medium text-slate-900">{cat.name}</div>
                <div className="text-xs text-slate-500 font-mono tabular-nums">
                  {cat.monthlyLimit > 0
                    ? `Teto: ${formatCurrencyBrl(cat.monthlyLimit)}`
                    : 'Sem teto definido'}
                </div>
              </div>
              <button
                type="button"
                onClick={() => {
                  setCatName(cat.name);
                  setCatLimit(String(cat.monthlyLimit || 0));
                }}
                className="text-xs text-emerald-700 hover:underline cursor-pointer"
              >
                Editar
              </button>
            </div>
          ))}
        </div>
      </section>

      {/* Audit Logs */}
      <section className="bg-white border border-slate-200 rounded-xl p-6 space-y-4">
        <div>
          <h2 className="font-display text-lg font-semibold text-slate-900">
            Registro de Auditoria
          </h2>
          <p className="text-xs text-slate-500">
            Histórico imutável das alterações administrativas, gravações e exclusões lógicas.
          </p>
        </div>

        <div className="overflow-x-auto border border-slate-200 rounded-xl max-h-80 overflow-y-auto">
          <table className="w-full text-xs text-left">
            <thead className="bg-slate-50 border-b border-slate-200 text-slate-600 uppercase sticky top-0">
              <tr>
                <th className="py-2.5 px-3">Quando</th>
                <th className="py-2.5 px-3">Ação</th>
                <th className="py-2.5 px-3">Resumo</th>
                <th className="py-2.5 px-3">Usuário</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {auditLogs.map((log) => (
                <tr key={log.id}>
                  <td className="py-2.5 px-3 font-mono text-slate-500 whitespace-nowrap">
                    {log.createdAt ? log.createdAt.slice(0, 16).replace('T', ' ') : '—'}
                  </td>
                  <td className="py-2.5 px-3 font-mono text-slate-800">{log.action}</td>
                  <td className="py-2.5 px-3 text-slate-700">{log.summary}</td>
                  <td className="py-2.5 px-3 font-mono text-slate-500">{log.actorEmail}</td>
                </tr>
              ))}
              {auditLogs.length === 0 && (
                <tr>
                  <td colSpan={4} className="py-6 px-4 text-center text-slate-500">
                    Nenhum evento de auditoria registrado ainda.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </section>

      {/* Storage switch confirmation modal */}
      {confirmModeSwitch && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 flex items-center justify-center p-4">
          <div className="w-full max-w-md bg-white rounded-xl border border-slate-200 p-6 space-y-4">
            <div className="flex items-start gap-3">
              <AlertTriangle className="w-5 h-5 text-amber-700 shrink-0 mt-0.5" />
              <div className="space-y-1">
                <h3 className="font-display text-base font-semibold text-slate-900">
                  Confirmar alteração de armazenamento
                </h3>
                <p className="text-sm text-slate-600 leading-relaxed">
                  {confirmModeSwitch.migrateData
                    ? `Os dados atuais serão copiados de ${config.storageMode} para ${confirmModeSwitch.targetMode} (ignorando notas duplicadas) e o modo ativo será alterado para ${confirmModeSwitch.targetMode}.`
                    : `O armazenamento ativo será alterado para ${confirmModeSwitch.targetMode} sem copiar registros existentes.`}
                </p>
              </div>
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                disabled={busyAction}
                onClick={() => setConfirmModeSwitch(null)}
                className="px-4 py-2 text-xs font-medium border border-slate-300 rounded-lg text-slate-700 hover:bg-slate-50 cursor-pointer"
              >
                Cancelar
              </button>
              <button
                type="button"
                disabled={busyAction}
                onClick={handleExecuteStorageSwitch}
                className="px-4 py-2 text-xs font-medium bg-emerald-700 text-white rounded-lg hover:bg-emerald-800 disabled:opacity-60 cursor-pointer"
              >
                {busyAction ? 'Processando...' : 'Confirmar alteração'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Confirm remove email modal */}
      {confirmDeleteUser && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 flex items-center justify-center p-4">
          <div className="w-full max-w-md bg-white rounded-xl border border-slate-200 p-6 space-y-4">
            <h3 className="font-display text-base font-semibold text-slate-900">
              Remover e-mail autorizado?
            </h3>
            <p className="text-sm text-slate-600">
              A conta <span className="font-mono text-slate-900">{confirmDeleteUser.email}</span>{' '}
              perderá acesso ao CasaConta IA imediatamente.
            </p>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setConfirmDeleteUser(null)}
                className="px-4 py-2 text-xs font-medium border border-slate-300 rounded-lg text-slate-700 hover:bg-slate-50 cursor-pointer"
              >
                Cancelar
              </button>
              <button
                type="button"
                disabled={busyAction}
                onClick={handleConfirmDeleteEmail}
                className="px-4 py-2 text-xs font-medium bg-red-700 text-white rounded-lg hover:bg-red-800 disabled:opacity-60 cursor-pointer"
              >
                Confirmar remoção
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
