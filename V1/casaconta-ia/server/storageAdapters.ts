import crypto from 'node:crypto';
import {
  buildDedupCanonicalString,
  getSaoPauloParts,
  normalizeTextForMatch,
  onlyDigits,
  roundMoney,
  slugifyCategory,
} from '../src/shared/fiscal.ts';
import {
  AppConfigRecord,
  AuditLogRecord,
  CategoryRecord,
  DEFAULT_FAMILY_CATEGORIES,
  DuplicateMatch,
  IncomeRecord,
  ProductAliasRecord,
  PurchaseItemRecord,
  PurchaseRecord,
  StorageMode,
} from '../src/shared/types.ts';
import { getFirebaseAppletConfig, sha256Hex, VerifiedUserContext } from './auth.ts';

type FsValue =
  | { stringValue: string }
  | { integerValue: string }
  | { doubleValue: number }
  | { booleanValue: boolean }
  | { timestampValue: string }
  | { nullValue: null };

interface FsDoc {
  name: string;
  fields?: Record<string, FsValue>;
  createTime?: string;
  updateTime?: string;
}

function toFsValue(val: unknown): FsValue {
  if (val === null || val === undefined) return { nullValue: null };
  if (typeof val === 'boolean') return { booleanValue: val };
  if (typeof val === 'number') {
    if (Number.isInteger(val)) return { integerValue: String(val) };
    return { doubleValue: val };
  }
  return { stringValue: String(val) };
}

function toFsFields(obj: Record<string, unknown>, serverTimestamps: string[] = []): Record<string, FsValue> {
  const fields: Record<string, FsValue> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (serverTimestamps.includes(k)) continue;
    if (v === undefined) continue;
    fields[k] = toFsValue(v);
  }
  return fields;
}

function fromFsValue(v?: FsValue): unknown {
  if (!v) return undefined;
  if ('stringValue' in v) return v.stringValue;
  if ('integerValue' in v) return Number(v.integerValue);
  if ('doubleValue' in v) return Number(v.doubleValue);
  if ('booleanValue' in v) return v.booleanValue;
  if ('timestampValue' in v) return v.timestampValue;
  if ('nullValue' in v) return null;
  return undefined;
}

function fromFsDoc<T>(doc: FsDoc): T {
  const id = doc.name.split('/').pop() || '';
  const out: Record<string, unknown> = { id };
  if (doc.fields) {
    for (const [k, v] of Object.entries(doc.fields)) {
      out[k] = fromFsValue(v);
    }
  }
  return out as T;
}

function getFirestoreBaseUrl(): { base: string; docRoot: string } {
  const cfg = getFirebaseAppletConfig();
  const docRoot = `projects/${cfg.projectId}/databases/${cfg.firestoreDatabaseId}/documents`;
  const base = `https://firestore.googleapis.com/v1/${docRoot}`;
  return { base, docRoot };
}

async function fsGetDoc<T>(pathSuffix: string, idToken: string): Promise<T | null> {
  const { base } = getFirestoreBaseUrl();
  const res = await fetch(`${base}/${pathSuffix}`, {
    headers: { Authorization: `Bearer ${idToken}` },
  });
  if (res.status === 404) return null;
  if (!res.ok) {
    const errText = await res.text();
    console.error(`[Firestore GET] ${pathSuffix} failed (${res.status}):`, errText);
    throw new Error(`Firestore GET ${pathSuffix} falhou (${res.status}): ${errText}`);
  }
  const doc = (await res.json()) as FsDoc;
  return fromFsDoc<T>(doc);
}

interface FsRunQueryRow {
  document?: FsDoc;
  readTime?: string;
  error?: {
    code?: number;
    message?: string;
    status?: string;
  };
}

async function fsListCollection<T>(collectionName: string, idToken: string): Promise<T[]> {
  const { base } = getFirestoreBaseUrl();
  const runQueryUrl = `${base}:runQuery`;
  const res = await fetch(runQueryUrl, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${idToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      structuredQuery: {
        from: [{ collectionId: collectionName }],
      },
    }),
  });
  if (!res.ok) {
    const errText = await res.text();
    console.error(`[Firestore LIST/runQuery] ${collectionName} failed (${res.status}):`, errText);
    throw new Error(`Firestore LIST ${collectionName} falhou (${res.status}): ${errText}`);
  }

  const rows = (await res.json()) as FsRunQueryRow[];
  const all: T[] = [];
  for (const row of rows) {
    if (row.error) {
      const code = row.error.code || 403;
      console.error(`[Firestore LIST/runQuery] ${collectionName} row error (${code}):`, row.error);
      throw new Error(
        `Firestore LIST ${collectionName} falhou (${code}): ${JSON.stringify({ error: row.error })}`
      );
    }
    if (row.document) {
      all.push(fromFsDoc<T>(row.document));
    }
  }
  return all;
}

async function fsCommitWrites(
  writes: Array<Record<string, unknown>>,
  idToken: string
): Promise<void> {
  if (writes.length === 0) return;
  const { base } = getFirestoreBaseUrl();
  const commitUrl = `${base}:commit`;
  const res = await fetch(commitUrl, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${idToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ writes }),
  });
  if (!res.ok) {
    const errText = await res.text();
    if (res.status === 409 || errText.includes('ALREADY_EXISTS') || errText.includes('FAILED_PRECONDITION')) {
      throw new Error('CONFLICT: Registro já existente ou modificado concorrentemente.');
    }
    console.error(`[Firestore COMMIT] failed (${res.status}):`, errText);
    throw new Error(`Firestore COMMIT falhou (${res.status}): ${errText}`);
  }
}

export async function getOrInitAppConfig(user: VerifiedUserContext): Promise<AppConfigRecord> {
  const existing = await fsGetDoc<AppConfigRecord>('config/app', user.idToken);
  if (existing) {
    return existing;
  }
  const defaultCfg: AppConfigRecord = {
    storageMode: 'firestore',
    driveFolderId: '',
    driveFolderName: 'CasaConta_IA',
    monthlyBudget: 4000,
    timezone: 'America/Sao_Paulo',
    updatedBy: user.email,
  };
  if (user.role === 'admin') {
    const { docRoot } = getFirestoreBaseUrl();
    await fsCommitWrites(
      [
        {
          update: {
            name: `${docRoot}/config/app`,
            fields: toFsFields(defaultCfg as unknown as Record<string, unknown>, ['updatedAt']),
          },
          updateTransforms: [
            { fieldPath: 'updatedAt', setToServerValue: 'REQUEST_TIME' },
          ],
          currentDocument: { exists: false },
        },
      ],
      user.idToken
    ).catch((err) => {
      const msg = err instanceof Error ? err.message : String(err);
      if (!msg.startsWith('CONFLICT:')) {
        console.error('[getOrInitAppConfig] failed to initialize config/app:', msg);
      }
    });
  }
  return defaultCfg;
}

export interface StorageAdapter {
  readonly mode: StorageMode;
  listPurchases(competenceMonth?: string): Promise<PurchaseRecord[]>;
  listItems(competenceMonth?: string): Promise<PurchaseItemRecord[]>;
  listIncomes(competenceMonth?: string): Promise<IncomeRecord[]>;
  listCategories(): Promise<CategoryRecord[]>;
  listAliases(): Promise<ProductAliasRecord[]>;
  checkDuplicate(fiscalKey: string, dedupHash: string): Promise<DuplicateMatch | null>;
  insertPurchaseAtomic(
    purchase: Omit<PurchaseRecord, 'createdAt' | 'updatedAt'>,
    items: PurchaseItemRecord[],
    auditSummary: string
  ): Promise<{ purchaseId: string }>;
  softDeletePurchase(purchaseId: string, user: VerifiedUserContext, reason: string): Promise<void>;
  insertIncome(income: Omit<IncomeRecord, 'createdAt' | 'updatedAt'>, user: VerifiedUserContext): Promise<{ incomeId: string }>;
  softDeleteIncome(incomeId: string, user: VerifiedUserContext): Promise<void>;
  upsertCategory(cat: Omit<CategoryRecord, 'id'>, user: VerifiedUserContext): Promise<CategoryRecord>;
  updateItemDetails(
    itemId: string,
    updates: { canonicalName?: string; category?: string },
    user: VerifiedUserContext
  ): Promise<void>;
  getAllSnapshot(): Promise<{
    purchases: PurchaseRecord[];
    items: PurchaseItemRecord[];
    incomes: IncomeRecord[];
    categories: CategoryRecord[];
    aliases: ProductAliasRecord[];
  }>;
}

export class FirestoreStorageAdapter implements StorageAdapter {
  readonly mode: StorageMode = 'firestore';
  private user: VerifiedUserContext;

  constructor(user: VerifiedUserContext) {
    this.user = user;
  }

  async listPurchases(competenceMonth?: string): Promise<PurchaseRecord[]> {
    const all = await fsListCollection<PurchaseRecord>('purchases', this.user.idToken);
    return all
      .filter((p) => p.status !== 'deleted' && (!competenceMonth || p.competenceMonth === competenceMonth))
      .sort((a, b) => (b.issuedAt || '').localeCompare(a.issuedAt || ''));
  }

  async listItems(competenceMonth?: string): Promise<PurchaseItemRecord[]> {
    const all = await fsListCollection<PurchaseItemRecord>('items', this.user.idToken);
    return all.filter(
      (it) => it.status !== 'deleted' && (!competenceMonth || it.competenceMonth === competenceMonth)
    );
  }

  async listIncomes(competenceMonth?: string): Promise<IncomeRecord[]> {
    const all = await fsListCollection<IncomeRecord>('incomes', this.user.idToken);
    return all
      .filter((inc) => inc.status !== 'deleted' && (!competenceMonth || inc.competenceMonth === competenceMonth))
      .sort((a, b) => (b.receivedAt || '').localeCompare(a.receivedAt || ''));
  }

  async listCategories(): Promise<CategoryRecord[]> {
    const all = await fsListCollection<CategoryRecord>('categories', this.user.idToken);
    if (all.length === 0) {
      return DEFAULT_FAMILY_CATEGORIES.map((c) => ({
        id: c.slug,
        name: c.name,
        slug: c.slug,
        monthlyLimit: c.monthlyLimit,
        isDefault: true,
        active: true,
        createdBy: this.user.email,
      }));
    }
    return all.filter((c) => c.active !== false).sort((a, b) => a.name.localeCompare(b.name));
  }

  async listAliases(): Promise<ProductAliasRecord[]> {
    return fsListCollection<ProductAliasRecord>('productAliases', this.user.idToken);
  }

  async checkDuplicate(fiscalKey: string, dedupHash: string): Promise<DuplicateMatch | null> {
    const cleanKey = onlyDigits(fiscalKey);
    if (cleanKey.length === 44) {
      const rec = await fsGetDoc<{
        purchaseId: string;
        storeName: string;
        totalAmount: number;
        issuedAt: string;
        addedByEmail: string;
      }>(`dedupFiscal/${cleanKey}`, this.user.idToken);
      if (rec) {
        return {
          matchType: 'fiscal_key',
          existingPurchaseId: rec.purchaseId,
          storeName: rec.storeName,
          totalAmount: rec.totalAmount,
          issuedAt: rec.issuedAt,
          addedByEmail: rec.addedByEmail,
        };
      }
    }
    if (dedupHash) {
      const sig = await fsGetDoc<{
        purchaseId: string;
        storeName: string;
        totalAmount: number;
        issuedAt: string;
        addedByEmail: string;
      }>(`dedupSig/${dedupHash}`, this.user.idToken);
      if (sig) {
        return {
          matchType: 'signature',
          existingPurchaseId: sig.purchaseId,
          storeName: sig.storeName,
          totalAmount: sig.totalAmount,
          issuedAt: sig.issuedAt,
          addedByEmail: sig.addedByEmail,
        };
      }
    }
    return null;
  }

  async insertPurchaseAtomic(
    purchase: Omit<PurchaseRecord, 'createdAt' | 'updatedAt'>,
    items: PurchaseItemRecord[],
    auditSummary: string
  ): Promise<{ purchaseId: string }> {
    const { docRoot } = getFirestoreBaseUrl();
    const { id: purchaseId, ...purchaseBody } = purchase;
    const writes: Array<Record<string, unknown>> = [];

    writes.push({
      update: {
        name: `${docRoot}/purchases/${purchaseId}`,
        fields: toFsFields(purchaseBody as unknown as Record<string, unknown>, ['createdAt', 'updatedAt']),
      },
      updateTransforms: [
        { fieldPath: 'createdAt', setToServerValue: 'REQUEST_TIME' },
        { fieldPath: 'updatedAt', setToServerValue: 'REQUEST_TIME' },
      ],
      currentDocument: { exists: false },
    });

    if (onlyDigits(purchase.fiscalKey).length === 44) {
      const fk = onlyDigits(purchase.fiscalKey);
      writes.push({
        update: {
          name: `${docRoot}/dedupFiscal/${fk}`,
          fields: toFsFields({
            purchaseId,
            storeName: purchase.storeName,
            totalAmount: purchase.totalAmount,
            issuedAt: purchase.issuedAt,
            addedByEmail: purchase.addedByEmail,
          }),
        },
        updateTransforms: [{ fieldPath: 'createdAt', setToServerValue: 'REQUEST_TIME' }],
        currentDocument: { exists: false },
      });
    }

    const existingSig = await fsGetDoc(`dedupSig/${purchase.dedupHash}`, this.user.idToken);
    writes.push({
      update: {
        name: `${docRoot}/dedupSig/${purchase.dedupHash}`,
        fields: toFsFields({
          purchaseId,
          storeName: purchase.storeName,
          totalAmount: purchase.totalAmount,
          issuedAt: purchase.issuedAt,
          addedByEmail: purchase.addedByEmail,
        }),
      },
      ...(existingSig
        ? { updateMask: { fieldPaths: ['purchaseId', 'storeName', 'totalAmount', 'issuedAt', 'addedByEmail'] } }
        : {
            updateTransforms: [{ fieldPath: 'createdAt', setToServerValue: 'REQUEST_TIME' }],
            currentDocument: { exists: false },
          }),
    });

    for (const item of items) {
      const { id: itemId, ...itemBody } = item;
      writes.push({
        update: {
          name: `${docRoot}/items/${itemId}`,
          fields: toFsFields(itemBody as unknown as Record<string, unknown>, ['createdAt', 'updatedAt']),
        },
        updateTransforms: [
          { fieldPath: 'createdAt', setToServerValue: 'REQUEST_TIME' },
          { fieldPath: 'updatedAt', setToServerValue: 'REQUEST_TIME' },
        ],
        currentDocument: { exists: false },
      });

      const rawUpper = (item.rawName.trim() || item.canonicalName.trim() || 'ITEM')
        .toUpperCase()
        .slice(0, 200);
      const aliasId = sha256Hex(rawUpper).slice(0, 32);
      writes.push({
        update: {
          name: `${docRoot}/productAliases/${aliasId}`,
          fields: toFsFields({
            rawNameUpper: rawUpper,
            canonicalName: (item.canonicalName.trim() || rawUpper).slice(0, 120),
            category: (item.category.trim() || 'Diversos').slice(0, 60),
            normalizedUnit: item.normalizedUnit,
            conversionFactor: item.conversionFactor,
            updatedByEmail: purchase.addedByEmail,
          }),
        },
        updateTransforms: [{ fieldPath: 'updatedAt', setToServerValue: 'REQUEST_TIME' }],
      });
    }

    const logId = `log_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
    writes.push({
      update: {
        name: `${docRoot}/auditLogs/${logId}`,
        fields: toFsFields({
          action: 'CREATE_PURCHASE',
          targetType: 'purchase',
          targetId: purchaseId,
          summary: auditSummary.slice(0, 300),
          actorEmail: this.user.email,
          actorUid: this.user.uid,
        }),
      },
      updateTransforms: [{ fieldPath: 'createdAt', setToServerValue: 'REQUEST_TIME' }],
      currentDocument: { exists: false },
    });

    await fsCommitWrites(writes, this.user.idToken);
    return { purchaseId };
  }

  async softDeletePurchase(purchaseId: string, user: VerifiedUserContext, reason: string): Promise<void> {
    const { docRoot } = getFirestoreBaseUrl();
    const existing = await fsGetDoc<PurchaseRecord>(`purchases/${purchaseId}`, user.idToken);
    if (!existing) throw new Error('Compra não encontrada.');
    if (user.role !== 'admin' && existing.addedByUid !== user.uid) {
      throw new Error('Somente o administrador ou quem registrou a compra pode excluí-la.');
    }

    const items = await this.listItems();
    const childItems = items.filter((it) => it.purchaseId === purchaseId);
    const writes: Array<Record<string, unknown>> = [
      {
        update: {
          name: `${docRoot}/purchases/${purchaseId}`,
          fields: toFsFields({ ...existing, status: 'deleted' }, ['id', 'createdAt', 'updatedAt']),
          },
        updateMask: { fieldPaths: ['status', 'updatedAt'] },
        updateTransforms: [{ fieldPath: 'updatedAt', setToServerValue: 'REQUEST_TIME' }],
      },
    ];

    for (const item of childItems) {
      writes.push({
        update: {
          name: `${docRoot}/items/${item.id}`,
          fields: toFsFields({ status: 'deleted' }),
        },
        updateMask: { fieldPaths: ['status', 'updatedAt'] },
        updateTransforms: [{ fieldPath: 'updatedAt', setToServerValue: 'REQUEST_TIME' }],
      });
    }

    const logId = `log_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
    writes.push({
      update: {
        name: `${docRoot}/auditLogs/${logId}`,
        fields: toFsFields({
          action: 'SOFT_DELETE_PURCHASE',
          targetType: 'purchase',
          targetId: purchaseId,
          summary: `Exclusão lógica (${existing.storeName}): ${reason}`.slice(0, 300),
          actorEmail: user.email,
          actorUid: user.uid,
        }),
      },
      updateTransforms: [{ fieldPath: 'createdAt', setToServerValue: 'REQUEST_TIME' }],
      currentDocument: { exists: false },
    });

    await fsCommitWrites(writes, user.idToken);
  }

  async insertIncome(
    income: Omit<IncomeRecord, 'createdAt' | 'updatedAt'>,
    user: VerifiedUserContext
  ): Promise<{ incomeId: string }> {
    const { docRoot } = getFirestoreBaseUrl();
    const { id: incomeId, ...body } = income;
    const logId = `log_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;

    await fsCommitWrites(
      [
        {
          update: {
            name: `${docRoot}/incomes/${incomeId}`,
            fields: toFsFields(body as unknown as Record<string, unknown>, ['createdAt', 'updatedAt']),
          },
          updateTransforms: [
            { fieldPath: 'createdAt', setToServerValue: 'REQUEST_TIME' },
            { fieldPath: 'updatedAt', setToServerValue: 'REQUEST_TIME' },
          ],
          currentDocument: { exists: false },
        },
        {
          update: {
            name: `${docRoot}/auditLogs/${logId}`,
            fields: toFsFields({
              action: 'CREATE_INCOME',
              targetType: 'income',
              targetId: incomeId,
              summary: `Receita ${income.name} R$ ${income.amount.toFixed(2)}`.slice(0, 300),
              actorEmail: user.email,
              actorUid: user.uid,
            }),
          },
          updateTransforms: [{ fieldPath: 'createdAt', setToServerValue: 'REQUEST_TIME' }],
          currentDocument: { exists: false },
        },
      ],
      user.idToken
    );

    return { incomeId };
  }

  async softDeleteIncome(incomeId: string, user: VerifiedUserContext): Promise<void> {
    const { docRoot } = getFirestoreBaseUrl();
    const existing = await fsGetDoc<IncomeRecord>(`incomes/${incomeId}`, user.idToken);
    if (!existing) throw new Error('Receita não encontrada.');
    if (user.role !== 'admin' && existing.addedByUid !== user.uid) {
      throw new Error('Sem permissão para excluir esta receita.');
    }
    await fsCommitWrites(
      [
        {
          update: {
            name: `${docRoot}/incomes/${incomeId}`,
            fields: toFsFields({ status: 'deleted' }),
          },
          updateMask: { fieldPaths: ['status', 'updatedAt'] },
          updateTransforms: [{ fieldPath: 'updatedAt', setToServerValue: 'REQUEST_TIME' }],
        },
      ],
      user.idToken
    );
  }

  async upsertCategory(
    cat: Omit<CategoryRecord, 'id'>,
    user: VerifiedUserContext
  ): Promise<CategoryRecord> {
    const { docRoot } = getFirestoreBaseUrl();
    const id = slugifyCategory(cat.slug || cat.name);
    const existing = await fsGetDoc<CategoryRecord>(`categories/${id}`, user.idToken);
    const record: CategoryRecord = {
      id,
      name: cat.name.trim(),
      slug: id,
      monthlyLimit: Math.max(0, Number(cat.monthlyLimit) || 0),
      isDefault: existing ? existing.isDefault : cat.isDefault,
      active: cat.active !== false,
      createdBy: existing ? existing.createdBy : user.email,
    };

    const { id: _ignored, ...body } = record;
    await fsCommitWrites(
      [
        {
          update: {
            name: `${docRoot}/categories/${id}`,
            fields: toFsFields(body as unknown as Record<string, unknown>, ['createdAt', 'updatedAt']),
          },
          ...(existing ? { updateMask: { fieldPaths: ['name', 'slug', 'monthlyLimit', 'active', 'updatedAt'] } } : {}),
          updateTransforms: existing
            ? [{ fieldPath: 'updatedAt', setToServerValue: 'REQUEST_TIME' }]
            : [
                { fieldPath: 'createdAt', setToServerValue: 'REQUEST_TIME' },
                { fieldPath: 'updatedAt', setToServerValue: 'REQUEST_TIME' },
              ],
        },
      ],
      user.idToken
    );
    return record;
  }

  async updateItemDetails(
    itemId: string,
    updates: { canonicalName?: string; category?: string },
    user: VerifiedUserContext
  ): Promise<void> {
    const { docRoot } = getFirestoreBaseUrl();
    const existing = await fsGetDoc<PurchaseItemRecord>(`items/${itemId}`, user.idToken);
    if (!existing) throw new Error('Item não encontrado.');

    const nextCanonical = (updates.canonicalName || existing.canonicalName).trim().slice(0, 120) || 'Item';
    const nextCategory = (updates.category || existing.category).trim().slice(0, 60) || 'Diversos';
    const categories = await this.listCategories();
    const matchedCat = categories.find(
      (c) => normalizeTextForMatch(c.name) === normalizeTextForMatch(nextCategory)
    );
    const nextCategoryId = (matchedCat?.id || slugifyCategory(nextCategory)).slice(0, 60);
    const rawUpper = (existing.rawName.trim() || nextCanonical).toUpperCase().slice(0, 200);
    const aliasId = sha256Hex(rawUpper).slice(0, 32);

    await fsCommitWrites(
      [
        {
          update: {
            name: `${docRoot}/items/${itemId}`,
            fields: toFsFields({
              canonicalName: nextCanonical,
              category: nextCategory,
              categoryId: nextCategoryId,
            }),
          },
          updateMask: { fieldPaths: ['canonicalName', 'category', 'categoryId', 'updatedAt'] },
          updateTransforms: [{ fieldPath: 'updatedAt', setToServerValue: 'REQUEST_TIME' }],
        },
        {
          update: {
            name: `${docRoot}/productAliases/${aliasId}`,
            fields: toFsFields({
              rawNameUpper: rawUpper,
              canonicalName: nextCanonical,
              category: nextCategory,
              normalizedUnit: existing.normalizedUnit,
              conversionFactor: existing.conversionFactor,
              updatedByEmail: user.email,
            }),
          },
          updateTransforms: [{ fieldPath: 'updatedAt', setToServerValue: 'REQUEST_TIME' }],
        },
      ],
      user.idToken
    );
  }

  async getAllSnapshot() {
    const [purchases, items, incomes, categories, aliases] = await Promise.all([
      this.listPurchases(),
      this.listItems(),
      this.listIncomes(),
      this.listCategories(),
      this.listAliases(),
    ]);
    return { purchases, items, incomes, categories, aliases };
  }
}

interface DriveManifest {
  version: number;
  categories: CategoryRecord[];
  productAliases: ProductAliasRecord[];
  dedupFiscal: Record<string, DuplicateMatch>;
  dedupSig: Record<string, DuplicateMatch>;
  months: string[];
  updatedAt: string;
}

interface DriveMonthLedger {
  competenceMonth: string;
  purchases: PurchaseRecord[];
  items: PurchaseItemRecord[];
  incomes: IncomeRecord[];
  updatedAt: string;
}

export class GoogleDriveStorageAdapter implements StorageAdapter {
  readonly mode: StorageMode = 'drive';
  private user: VerifiedUserContext;
  private driveToken: string;
  private folderId: string;

  constructor(user: VerifiedUserContext, folderId = '') {
    if (!user.driveAccessToken) {
      throw new Error(
        'DRIVE_AUTH_REQUIRED: Conecte sua conta Google com permissão ao Google Drive para acessar este armazenamento.'
      );
    }
    this.user = user;
    this.driveToken = user.driveAccessToken;
    this.folderId = folderId;
  }

  private async driveFetch(url: string, init: RequestInit = {}): Promise<Response> {
    const res = await fetch(url, {
      ...init,
      headers: {
        ...(init.headers || {}),
        Authorization: `Bearer ${this.driveToken}`,
      },
    });
    if (res.status === 401) {
      throw new Error('DRIVE_AUTH_REQUIRED: Sessão do Google Drive expirou. Reconecte o Google Drive.');
    }
    return res;
  }

  private async ensureFolderId(): Promise<string> {
    if (this.folderId) return this.folderId;
    const q = encodeURIComponent(
      "name = 'CasaConta_IA' and mimeType = 'application/vnd.google-apps.folder' and trashed = false"
    );
    const searchRes = await this.driveFetch(
      `https://www.googleapis.com/drive/v3/files?q=${q}&fields=files(id,name)`
    );
    if (!searchRes.ok) {
      throw new Error(`Erro ao consultar pasta no Google Drive (${searchRes.status}).`);
    }
    const found = (await searchRes.json()) as { files?: Array<{ id: string; name: string }> };
    if (found.files && found.files[0]) {
      this.folderId = found.files[0].id;
      return this.folderId;
    }

    const createRes = await this.driveFetch('https://www.googleapis.com/drive/v3/files', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'CasaConta_IA',
        mimeType: 'application/vnd.google-apps.folder',
      }),
    });
    if (!createRes.ok) {
      throw new Error(`Erro ao criar pasta CasaConta_IA no Google Drive (${createRes.status}).`);
    }
    const created = (await createRes.json()) as { id: string };
    this.folderId = created.id;
    return this.folderId;
  }

  private async findFileByName(
    folderId: string,
    fileName: string
  ): Promise<{ id: string; headRevisionId?: string } | null> {
    const q = encodeURIComponent(
      `name = '${fileName}' and '${folderId}' in parents and trashed = false`
    );
    const res = await this.driveFetch(
      `https://www.googleapis.com/drive/v3/files?q=${q}&fields=files(id,name,headRevisionId)`
    );
    if (!res.ok) throw new Error(`Erro ao buscar ${fileName} no Drive (${res.status}).`);
    const data = (await res.json()) as {
      files?: Array<{ id: string; headRevisionId?: string }>;
    };
    return data.files?.[0] || null;
  }

  private async readJsonFile<T>(
    folderId: string,
    fileName: string
  ): Promise<{ fileId: string | null; headRevisionId: string | null; data: T | null }> {
    const meta = await this.findFileByName(folderId, fileName);
    if (!meta) return { fileId: null, headRevisionId: null, data: null };
    const contentRes = await this.driveFetch(
      `https://www.googleapis.com/drive/v3/files/${meta.id}?alt=media`
    );
    if (!contentRes.ok) {
      throw new Error(`Erro ao baixar ${fileName} do Google Drive (${contentRes.status}).`);
    }
    const data = (await contentRes.json()) as T;
    return { fileId: meta.id, headRevisionId: meta.headRevisionId || null, data };
  }

  private async writeJsonFile(
    folderId: string,
    fileName: string,
    payload: unknown,
    existingFileId: string | null,
    expectedRevisionId: string | null
  ): Promise<string> {
    if (existingFileId && expectedRevisionId) {
      const checkRes = await this.driveFetch(
        `https://www.googleapis.com/drive/v3/files/${existingFileId}?fields=headRevisionId`
      );
      if (checkRes.ok) {
        const latest = (await checkRes.json()) as { headRevisionId?: string };
        if (latest.headRevisionId && latest.headRevisionId !== expectedRevisionId) {
          throw new Error(
            'CONFLICT: O arquivo no Google Drive foi atualizado por outro membro da família. Tente novamente.'
          );
        }
      }
    }

    const boundary = `casaconta_${crypto.randomBytes(8).toString('hex')}`;
    const metadata = existingFileId
      ? { name: fileName, mimeType: 'application/json' }
      : { name: fileName, mimeType: 'application/json', parents: [folderId] };

    const multipartBody =
      `--${boundary}\r\n` +
      `Content-Type: application/json; charset=UTF-8\r\n\r\n` +
      `${JSON.stringify(metadata)}\r\n` +
      `--${boundary}\r\n` +
      `Content-Type: application/json; charset=UTF-8\r\n\r\n` +
      `${JSON.stringify(payload, null, 2)}\r\n` +
      `--${boundary}--`;

    const uploadUrl = existingFileId
      ? `https://www.googleapis.com/upload/drive/v3/files/${existingFileId}?uploadType=multipart`
      : 'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart';

    const res = await this.driveFetch(uploadUrl, {
      method: existingFileId ? 'PATCH' : 'POST',
      headers: {
        'Content-Type': `multipart/related; boundary=${boundary}`,
      },
      body: multipartBody,
    });
    if (!res.ok) {
      const txt = await res.text();
      throw new Error(`Erro ao gravar ${fileName} no Google Drive (${res.status}): ${txt}`);
    }
    const saved = (await res.json()) as { id: string };
    return saved.id;
  }

  private async withDistributedLock<T>(fn: () => Promise<T>): Promise<T> {
    const { docRoot } = getFirestoreBaseUrl();
    const lockPath = 'locks/drive_ledger';
    const maxAttempts = 5;

    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      const nowMs = Date.now();
      const existing = await fsGetDoc<{ holderUid: string; expiresAtMs: number }>(
        lockPath,
        this.user.idToken
      );

      if (!existing || existing.holderUid === this.user.uid || existing.expiresAtMs < nowMs) {
        try {
          await fsCommitWrites(
            [
              {
                update: {
                  name: `${docRoot}/${lockPath}`,
                  fields: toFsFields({
                    holderUid: this.user.uid,
                    holderEmail: this.user.email,
                    expiresAtMs: nowMs + 15000,
                  }),
                },
                updateTransforms: [{ fieldPath: 'acquiredAt', setToServerValue: 'REQUEST_TIME' }],
              },
            ],
            this.user.idToken
          );
          try {
            return await fn();
          } finally {
            await fetch(
              `${getFirestoreBaseUrl().base}/${lockPath}`,
              {
                method: 'DELETE',
                headers: { Authorization: `Bearer ${this.user.idToken}` },
              }
            ).catch(() => undefined);
          }
        } catch {
          // Retry lock acquisition
        }
      }
      await new Promise((r) => setTimeout(r, 250 + attempt * 150));
    }
    throw new Error('O armazenamento no Google Drive está ocupado com outra gravação familiar. Tente em instantes.');
  }

  private async loadManifest(folderId: string): Promise<{
    fileId: string | null;
    headRevisionId: string | null;
    manifest: DriveManifest;
  }> {
    const res = await this.readJsonFile<DriveManifest>(folderId, 'manifest.json');
    if (res.data) {
      return { fileId: res.fileId, headRevisionId: res.headRevisionId, manifest: res.data };
    }
    return {
      fileId: null,
      headRevisionId: null,
      manifest: {
        version: 1,
        categories: DEFAULT_FAMILY_CATEGORIES.map((c) => ({
          id: c.slug,
          name: c.name,
          slug: c.slug,
          monthlyLimit: c.monthlyLimit,
          isDefault: true,
          active: true,
          createdBy: this.user.email,
        })),
        productAliases: [],
        dedupFiscal: {},
        dedupSig: {},
        months: [],
        updatedAt: new Date().toISOString(),
      },
    };
  }

  private async loadMonthLedger(
    folderId: string,
    competenceMonth: string
  ): Promise<{
    fileId: string | null;
    headRevisionId: string | null;
    ledger: DriveMonthLedger;
  }> {
    const fileName = `ledger_${competenceMonth}.json`;
    const res = await this.readJsonFile<DriveMonthLedger>(folderId, fileName);
    if (res.data) {
      return { fileId: res.fileId, headRevisionId: res.headRevisionId, ledger: res.data };
    }
    return {
      fileId: null,
      headRevisionId: null,
      ledger: {
        competenceMonth,
        purchases: [],
        items: [],
        incomes: [],
        updatedAt: new Date().toISOString(),
      },
    };
  }

  async listPurchases(competenceMonth?: string): Promise<PurchaseRecord[]> {
    const folderId = await this.ensureFolderId();
    const { manifest } = await this.loadManifest(folderId);
    const months = competenceMonth ? [competenceMonth] : manifest.months;
    const ledgers = await Promise.all(months.map((m) => this.loadMonthLedger(folderId, m)));
    return ledgers
      .flatMap((l) => l.ledger.purchases)
      .filter((p) => p.status !== 'deleted')
      .sort((a, b) => (b.issuedAt || '').localeCompare(a.issuedAt || ''));
  }

  async listItems(competenceMonth?: string): Promise<PurchaseItemRecord[]> {
    const folderId = await this.ensureFolderId();
    const { manifest } = await this.loadManifest(folderId);
    const months = competenceMonth ? [competenceMonth] : manifest.months;
    const ledgers = await Promise.all(months.map((m) => this.loadMonthLedger(folderId, m)));
    return ledgers.flatMap((l) => l.ledger.items).filter((it) => it.status !== 'deleted');
  }

  async listIncomes(competenceMonth?: string): Promise<IncomeRecord[]> {
    const folderId = await this.ensureFolderId();
    const { manifest } = await this.loadManifest(folderId);
    const months = competenceMonth ? [competenceMonth] : manifest.months;
    const ledgers = await Promise.all(months.map((m) => this.loadMonthLedger(folderId, m)));
    return ledgers
      .flatMap((l) => l.ledger.incomes)
      .filter((inc) => inc.status !== 'deleted')
      .sort((a, b) => (b.receivedAt || '').localeCompare(a.receivedAt || ''));
  }

  async listCategories(): Promise<CategoryRecord[]> {
    const folderId = await this.ensureFolderId();
    const { manifest } = await this.loadManifest(folderId);
    return manifest.categories.filter((c) => c.active !== false);
  }

  async listAliases(): Promise<ProductAliasRecord[]> {
    const folderId = await this.ensureFolderId();
    const { manifest } = await this.loadManifest(folderId);
    return manifest.productAliases || [];
  }

  async checkDuplicate(fiscalKey: string, dedupHash: string): Promise<DuplicateMatch | null> {
    const folderId = await this.ensureFolderId();
    const { manifest } = await this.loadManifest(folderId);
    const cleanKey = onlyDigits(fiscalKey);
    if (cleanKey.length === 44 && manifest.dedupFiscal[cleanKey]) {
      return { ...manifest.dedupFiscal[cleanKey], matchType: 'fiscal_key' };
    }
    if (dedupHash && manifest.dedupSig[dedupHash]) {
      return { ...manifest.dedupSig[dedupHash], matchType: 'signature' };
    }
    return null;
  }

  async insertPurchaseAtomic(
    purchase: Omit<PurchaseRecord, 'createdAt' | 'updatedAt'>,
    items: PurchaseItemRecord[],
    auditSummary: string
  ): Promise<{ purchaseId: string }> {
    return this.withDistributedLock(async () => {
      const folderId = await this.ensureFolderId();
      const mLoad = await this.loadManifest(folderId);
      const manifest = mLoad.manifest;

      const cleanKey = onlyDigits(purchase.fiscalKey);
      if (cleanKey.length === 44 && manifest.dedupFiscal[cleanKey]) {
        throw new Error('CONFLICT: Nota fiscal repetida detectada no índice do Google Drive.');
      }

      const month = purchase.competenceMonth || getSaoPauloParts(purchase.issuedAt).competenceMonth;
      const lLoad = await this.loadMonthLedger(folderId, month);
      const ledger = lLoad.ledger;

      if (ledger.purchases.some((p) => p.id === purchase.id)) {
        throw new Error('CONFLICT: Compra com este ID já existe no arquivo mensal do Drive.');
      }

      const nowIso = new Date().toISOString();
      const savedPurchase: PurchaseRecord = {
        ...purchase,
        createdAt: nowIso,
        updatedAt: nowIso,
      };
      ledger.purchases.push(savedPurchase);
      ledger.items.push(...items);
      ledger.updatedAt = nowIso;

      if (cleanKey.length === 44) {
        manifest.dedupFiscal[cleanKey] = {
          matchType: 'fiscal_key',
          existingPurchaseId: purchase.id,
          storeName: purchase.storeName,
          totalAmount: purchase.totalAmount,
          issuedAt: purchase.issuedAt,
          addedByEmail: purchase.addedByEmail,
        };
      }
      manifest.dedupSig[purchase.dedupHash] = {
        matchType: 'signature',
        existingPurchaseId: purchase.id,
        storeName: purchase.storeName,
        totalAmount: purchase.totalAmount,
        issuedAt: purchase.issuedAt,
        addedByEmail: purchase.addedByEmail,
      };
      if (!manifest.months.includes(month)) {
        manifest.months.push(month);
        manifest.months.sort();
      }
      for (const item of items) {
        const upper = item.rawName.trim().toUpperCase();
        const idx = manifest.productAliases.findIndex((a) => a.rawNameUpper === upper);
        const aliasEntry: ProductAliasRecord = {
          id: sha256Hex(upper).slice(0, 32),
          rawNameUpper: upper,
          canonicalName: item.canonicalName,
          category: item.category,
          normalizedUnit: item.normalizedUnit,
          conversionFactor: item.conversionFactor,
          updatedByEmail: purchase.addedByEmail,
        };
        if (idx >= 0) manifest.productAliases[idx] = aliasEntry;
        else manifest.productAliases.push(aliasEntry);
      }
      manifest.updatedAt = nowIso;

      await this.writeJsonFile(
        folderId,
        `ledger_${month}.json`,
        ledger,
        lLoad.fileId,
        lLoad.headRevisionId
      );
      await this.writeJsonFile(
        folderId,
        'manifest.json',
        manifest,
        mLoad.fileId,
        mLoad.headRevisionId
      );

      // Record immutable audit trail in Firestore control core
      const { docRoot } = getFirestoreBaseUrl();
      const logId = `log_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
      await fsCommitWrites(
        [
          {
            update: {
              name: `${docRoot}/auditLogs/${logId}`,
              fields: toFsFields({
                action: 'CREATE_PURCHASE_DRIVE',
                targetType: 'purchase',
                targetId: purchase.id,
                summary: auditSummary.slice(0, 300),
                actorEmail: this.user.email,
                actorUid: this.user.uid,
              }),
            },
            updateTransforms: [{ fieldPath: 'createdAt', setToServerValue: 'REQUEST_TIME' }],
            currentDocument: { exists: false },
          },
        ],
        this.user.idToken
      ).catch(() => undefined);

      return { purchaseId: purchase.id };
    });
  }

  async softDeletePurchase(purchaseId: string, user: VerifiedUserContext, reason: string): Promise<void> {
    return this.withDistributedLock(async () => {
      const folderId = await this.ensureFolderId();
      const mLoad = await this.loadManifest(folderId);
      for (const month of mLoad.manifest.months) {
        const lLoad = await this.loadMonthLedger(folderId, month);
        const pIdx = lLoad.ledger.purchases.findIndex((p) => p.id === purchaseId);
        if (pIdx >= 0) {
          const target = lLoad.ledger.purchases[pIdx];
          if (user.role !== 'admin' && target.addedByUid !== user.uid) {
            throw new Error('Somente o administrador ou autor pode excluir esta compra.');
          }
          lLoad.ledger.purchases[pIdx] = { ...target, status: 'deleted', updatedAt: new Date().toISOString() };
          lLoad.ledger.items = lLoad.ledger.items.map((it) =>
            it.purchaseId === purchaseId ? { ...it, status: 'deleted' } : it
          );
          await this.writeJsonFile(
            folderId,
            `ledger_${month}.json`,
            lLoad.ledger,
            lLoad.fileId,
            lLoad.headRevisionId
          );
          return;
        }
      }
      throw new Error('Compra não encontrada no Google Drive.');
    });
  }

  async insertIncome(
    income: Omit<IncomeRecord, 'createdAt' | 'updatedAt'>,
    _user: VerifiedUserContext
  ): Promise<{ incomeId: string }> {
    return this.withDistributedLock(async () => {
      const folderId = await this.ensureFolderId();
      const mLoad = await this.loadManifest(folderId);
      const month = income.competenceMonth || getSaoPauloParts(income.receivedAt).competenceMonth;
      const lLoad = await this.loadMonthLedger(folderId, month);
      const nowIso = new Date().toISOString();

      lLoad.ledger.incomes.push({ ...income, createdAt: nowIso, updatedAt: nowIso });
      lLoad.ledger.updatedAt = nowIso;

      if (!mLoad.manifest.months.includes(month)) {
        mLoad.manifest.months.push(month);
        mLoad.manifest.months.sort();
      }
      mLoad.manifest.updatedAt = nowIso;

      await this.writeJsonFile(
        folderId,
        `ledger_${month}.json`,
        lLoad.ledger,
        lLoad.fileId,
        lLoad.headRevisionId
      );
      await this.writeJsonFile(
        folderId,
        'manifest.json',
        mLoad.manifest,
        mLoad.fileId,
        mLoad.headRevisionId
      );
      return { incomeId: income.id };
    });
  }

  async softDeleteIncome(incomeId: string, user: VerifiedUserContext): Promise<void> {
    return this.withDistributedLock(async () => {
      const folderId = await this.ensureFolderId();
      const mLoad = await this.loadManifest(folderId);
      for (const month of mLoad.manifest.months) {
        const lLoad = await this.loadMonthLedger(folderId, month);
        const idx = lLoad.ledger.incomes.findIndex((inc) => inc.id === incomeId);
        if (idx >= 0) {
          if (user.role !== 'admin' && lLoad.ledger.incomes[idx].addedByUid !== user.uid) {
            throw new Error('Sem permissão para excluir esta receita.');
          }
          lLoad.ledger.incomes[idx] = {
            ...lLoad.ledger.incomes[idx],
            status: 'deleted',
            updatedAt: new Date().toISOString(),
          };
          await this.writeJsonFile(
            folderId,
            `ledger_${month}.json`,
            lLoad.ledger,
            lLoad.fileId,
            lLoad.headRevisionId
          );
          return;
        }
      }
      throw new Error('Receita não encontrada.');
    });
  }

  async upsertCategory(cat: Omit<CategoryRecord, 'id'>, user: VerifiedUserContext): Promise<CategoryRecord> {
    return this.withDistributedLock(async () => {
      const folderId = await this.ensureFolderId();
      const mLoad = await this.loadManifest(folderId);
      const id = slugifyCategory(cat.slug || cat.name);
      const record: CategoryRecord = {
        id,
        name: cat.name.trim(),
        slug: id,
        monthlyLimit: Math.max(0, Number(cat.monthlyLimit) || 0),
        isDefault: cat.isDefault,
        active: cat.active !== false,
        createdBy: user.email,
      };
      const idx = mLoad.manifest.categories.findIndex((c) => c.id === id);
      if (idx >= 0) mLoad.manifest.categories[idx] = record;
      else mLoad.manifest.categories.push(record);
      mLoad.manifest.updatedAt = new Date().toISOString();
      await this.writeJsonFile(
        folderId,
        'manifest.json',
        mLoad.manifest,
        mLoad.fileId,
        mLoad.headRevisionId
      );
      return record;
    });
  }

  async updateItemDetails(
    itemId: string,
    updates: { canonicalName?: string; category?: string },
    user: VerifiedUserContext
  ): Promise<void> {
    return this.withDistributedLock(async () => {
      const folderId = await this.ensureFolderId();
      const mLoad = await this.loadManifest(folderId);
      for (const month of mLoad.manifest.months) {
        const lLoad = await this.loadMonthLedger(folderId, month);
        const idx = lLoad.ledger.items.findIndex((it) => it.id === itemId);
        if (idx >= 0) {
          const cur = lLoad.ledger.items[idx];
          const nextCanonical = (updates.canonicalName || cur.canonicalName).trim();
          const nextCategory = (updates.category || cur.category).trim();
          const matchedCat = mLoad.manifest.categories.find(
            (c) => normalizeTextForMatch(c.name) === normalizeTextForMatch(nextCategory)
          );
          const nextCategoryId = (matchedCat?.id || slugifyCategory(nextCategory)).slice(0, 60);
          lLoad.ledger.items[idx] = {
            ...cur,
            canonicalName: nextCanonical,
            category: nextCategory,
            categoryId: nextCategoryId,
          };
          await this.writeJsonFile(
            folderId,
            `ledger_${month}.json`,
            lLoad.ledger,
            lLoad.fileId,
            lLoad.headRevisionId
          );
          const upper = cur.rawName.trim().toUpperCase();
          const aIdx = mLoad.manifest.productAliases.findIndex((a) => a.rawNameUpper === upper);
          const aliasEntry: ProductAliasRecord = {
            id: sha256Hex(upper).slice(0, 32),
            rawNameUpper: upper,
            canonicalName: nextCanonical,
            category: nextCategory,
            normalizedUnit: cur.normalizedUnit,
            conversionFactor: cur.conversionFactor,
            updatedByEmail: user.email,
          };
          if (aIdx >= 0) mLoad.manifest.productAliases[aIdx] = aliasEntry;
          else mLoad.manifest.productAliases.push(aliasEntry);
          await this.writeJsonFile(
            folderId,
            'manifest.json',
            mLoad.manifest,
            mLoad.fileId,
            mLoad.headRevisionId
          );
          return;
        }
      }
      throw new Error('Item não encontrado no Google Drive.');
    });
  }

  async getAllSnapshot() {
    const [purchases, items, incomes, categories, aliases] = await Promise.all([
      this.listPurchases(),
      this.listItems(),
      this.listIncomes(),
      this.listCategories(),
      this.listAliases(),
    ]);
    return { purchases, items, incomes, categories, aliases };
  }
}

export async function createActiveStorageAdapter(
  user: VerifiedUserContext,
  overrideMode?: StorageMode
): Promise<{ adapter: StorageAdapter; config: AppConfigRecord }> {
  const config = await getOrInitAppConfig(user);
  const mode = overrideMode || config.storageMode || 'firestore';
  if (mode === 'drive') {
    return {
      adapter: new GoogleDriveStorageAdapter(user, config.driveFolderId || ''),
      config,
    };
  }
  return {
    adapter: new FirestoreStorageAdapter(user),
    config,
  };
}

export async function buildPurchasePersistencePayload(
  draft: Omit<PurchaseRecord, 'id' | 'dedupHash' | 'itemsCount' | 'addedByUid' | 'addedByEmail' | 'addedByName'>,
  items: PurchaseItemRecord['rawName'] extends string ? any[] : never,
  user: VerifiedUserContext,
  categories: CategoryRecord[] = []
): Promise<{ purchase: Omit<PurchaseRecord, 'createdAt' | 'updatedAt'>; items: PurchaseItemRecord[] }> {
  const cleanKey = onlyDigits(draft.fiscalKey);
  const spParts = getSaoPauloParts(draft.issuedAt);
  const canonicalStr = buildDedupCanonicalString(
    draft.cnpj || draft.storeName,
    spParts.isoLocal,
    draft.totalAmount
  );
  const dedupHash = sha256Hex(canonicalStr);
  const purchaseId =
    cleanKey.length === 44
      ? cleanKey
      : `p_${spParts.dateOnly.replace(/-/g, '')}_${crypto.randomBytes(6).toString('hex')}`;

  const storeName = (draft.storeName.trim() || 'Estabelecimento').slice(0, 160);
  const city = (draft.city || '').trim().slice(0, 80);
  const categoryIdByNormName = new Map(
    categories.map((c) => [normalizeTextForMatch(c.name), c.id])
  );

  const purchase: Omit<PurchaseRecord, 'createdAt' | 'updatedAt'> = {
    id: purchaseId,
    dedupHash,
    status: draft.status || 'active',
    fiscalModel: draft.fiscalModel || 'manual',
    fiscalKey: cleanKey,
    nfceNumber: (draft.nfceNumber || '').slice(0, 30),
    series: (draft.series || '').slice(0, 20),
    protocol: (draft.protocol || '').slice(0, 40),
    storeName,
    legalName: (draft.legalName || '').trim().slice(0, 180),
    cnpj: (draft.cnpj || '').trim().slice(0, 20),
    address: (draft.address || '').trim().slice(0, 240),
    city,
    state: (draft.state || '').trim().toUpperCase().slice(0, 4),
    issuedAt: spParts.isoLocal,
    competenceMonth: spParts.competenceMonth,
    qrCodeUrl: (draft.qrCodeUrl || '').slice(0, 600),
    source: draft.source,
    grossTotal: roundMoney(draft.grossTotal),
    receiptGlobalDiscount: roundMoney(draft.receiptGlobalDiscount || 0),
    otherCharges: roundMoney(draft.otherCharges || 0),
    totalAmount: roundMoney(draft.totalAmount),
    paymentMethod: (draft.paymentMethod || 'Não informado').trim().slice(0, 60) || 'Não informado',
    amountPaid: roundMoney(draft.amountPaid || draft.totalAmount),
    changeAmount: roundMoney(draft.changeAmount || 0),
    estimatedTaxesTotal: roundMoney(draft.estimatedTaxesTotal || 0),
    itemsCount: items.length,
    duplicateOverrideReason: (draft.duplicateOverrideReason || '').trim().slice(0, 240),
    addedByUid: user.uid,
    addedByEmail: user.email,
    addedByName: (user.displayName || user.email).slice(0, 120),
  };

  const persistedItems: PurchaseItemRecord[] = items.map((it, idx) => {
    const rawName = (String(it.rawName || '').trim() || String(it.canonicalName || '').trim() || 'Item').slice(0, 200);
    const canonicalName = (String(it.canonicalName || '').trim() || rawName).slice(0, 120);
    const category = (String(it.category || '').trim() || 'Diversos').slice(0, 60);
    const categoryId = (
      categoryIdByNormName.get(normalizeTextForMatch(category)) ||
      (typeof it.categoryId === 'string' && /^[a-zA-Z0-9_\-]+$/.test(it.categoryId.trim())
        ? it.categoryId.trim()
        : '') ||
      slugifyCategory(category)
    ).slice(0, 60);
    const rawUnit = (String(it.rawUnit || '').trim() || 'UN').slice(0, 20);
    return {
      id: `${purchaseId}_${idx + 1}`,
      purchaseId,
      status: purchase.status,
      storeName,
      city,
      purchasedAt: spParts.isoLocal,
      competenceMonth: spParts.competenceMonth,
      productCode: String(it.productCode || '').trim().slice(0, 64),
      rawName,
      canonicalName,
      category,
      categoryId,
      quantity: Number(it.quantity) > 0 ? Number(it.quantity) : 1,
      rawUnit,
      normalizedUnit: it.normalizedUnit === 'KG' || it.normalizedUnit === 'LT' ? it.normalizedUnit : 'UN',
      conversionFactor: Number(it.conversionFactor) > 0 ? Number(it.conversionFactor) : 1,
      unitPrice: Math.max(0, Number(it.unitPrice) || 0),
      grossItemTotal: Math.max(0, Number(it.grossItemTotal) || 0),
      itemDiscount: Math.max(0, Number(it.itemDiscount) || 0),
      netItemTotal: Math.max(0, Number(it.netItemTotal) || 0),
      unitNormalizedPrice: Math.max(0, Number(it.unitNormalizedPrice) || 0),
      addedByUid: user.uid,
    };
  });

  return { purchase, items: persistedItems };
}
