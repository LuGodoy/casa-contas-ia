export type StorageMode = 'firestore' | 'drive';
export type UserRole = 'admin' | 'member';
export type FiscalModel = '65' | '59' | 'manual';
export type PurchaseSource = 'qr_nfce' | 'sefaz_paste' | 'receipt_photo' | 'manual' | 'chat_mcp';
export type NormalizedUnit = 'KG' | 'LT' | 'UN';
export type PurchaseStatus = 'active' | 'cancelled_sefaz' | 'deleted';

export const APP_TIMEZONE = 'America/Sao_Paulo';
export const BOOTSTRAP_ADMIN_EMAIL = 'luregistro@gmail.com';

export interface DefaultCategorySeed {
  name: string;
  slug: string;
  monthlyLimit: number;
}

export const DEFAULT_FAMILY_CATEGORIES: DefaultCategorySeed[] = [
  { name: 'Alimentação', slug: 'alimentacao', monthlyLimit: 0 },
  { name: 'Cachorro', slug: 'cachorro', monthlyLimit: 0 },
  { name: 'Saúde', slug: 'saude', monthlyLimit: 0 },
  { name: 'Vestuário', slug: 'vestuario', monthlyLimit: 0 },
  { name: 'Gastos Sítio', slug: 'gastos_sitio', monthlyLimit: 0 },
  { name: 'Luz', slug: 'luz', monthlyLimit: 0 },
  { name: 'Internet', slug: 'internet', monthlyLimit: 0 },
  { name: 'Carros', slug: 'carros', monthlyLimit: 0 },
  { name: 'Lazer', slug: 'lazer', monthlyLimit: 0 },
  { name: 'Diversos', slug: 'diversos', monthlyLimit: 0 },
];

export interface AuthorizedEmailRecord {
  id: string; // sha256 hex of lowercased email
  email: string;
  role: UserRole;
  active: boolean;
  displayName?: string;
  authorizedBy: string;
  createdAt?: string;
  updatedAt?: string;
}

export interface AppConfigRecord {
  storageMode: StorageMode;
  driveFolderId: string;
  driveFolderName: string;
  monthlyBudget: number;
  timezone: string;
  updatedBy: string;
  updatedAt?: string;
}

export interface CategoryRecord {
  id: string;
  name: string;
  slug: string;
  monthlyLimit: number;
  isDefault: boolean;
  active: boolean;
  createdBy: string;
}

export interface PurchaseItemDraft {
  productCode: string;
  rawName: string;
  canonicalName: string;
  category: string;
  categoryId?: string;
  quantity: number;
  rawUnit: string;
  normalizedUnit: NormalizedUnit;
  conversionFactor: number;
  unitPrice: number;
  grossItemTotal: number;
  itemDiscount: number;
  netItemTotal: number;
  unitNormalizedPrice: number;
}

export interface PurchaseDraft {
  fiscalModel: FiscalModel;
  fiscalKey: string;
  nfceNumber: string;
  series: string;
  protocol: string;
  storeName: string;
  legalName: string;
  cnpj: string;
  address: string;
  city: string;
  state: string;
  issuedAt: string;
  competenceMonth: string;
  qrCodeUrl: string;
  source: PurchaseSource;
  grossTotal: number;
  receiptGlobalDiscount: number;
  otherCharges: number;
  totalAmount: number;
  paymentMethod: string;
  amountPaid: number;
  changeAmount: number;
  estimatedTaxesTotal: number;
  duplicateOverrideReason: string;
  status: PurchaseStatus;
  items: PurchaseItemDraft[];
}

export interface PurchaseRecord extends Omit<PurchaseDraft, 'items'> {
  id: string;
  dedupHash: string;
  itemsCount: number;
  addedByUid: string;
  addedByEmail: string;
  addedByName: string;
  createdAt?: string;
  updatedAt?: string;
}

export interface PurchaseItemRecord extends PurchaseItemDraft {
  id: string;
  purchaseId: string;
  categoryId: string;
  status: PurchaseStatus;
  storeName: string;
  city: string;
  purchasedAt: string;
  competenceMonth: string;
  addedByUid: string;
}

export interface IncomeRecord {
  id: string;
  name: string;
  amount: number;
  receivedAt: string;
  competenceMonth: string;
  paymentMethod: string;
  notes: string;
  status: 'active' | 'deleted';
  addedByUid: string;
  addedByEmail: string;
  addedByName: string;
  createdAt?: string;
  updatedAt?: string;
}

export interface ProductAliasRecord {
  id: string;
  rawNameUpper: string;
  canonicalName: string;
  category: string;
  normalizedUnit: NormalizedUnit;
  conversionFactor: number;
  updatedByEmail: string;
}

export interface AuditLogRecord {
  id: string;
  action: string;
  targetType: string;
  targetId: string;
  summary: string;
  actorEmail: string;
  actorUid: string;
  createdAt?: string;
}

export interface NfceQrDecoded {
  rawInput: string;
  isUrl: boolean;
  fiscalKey: string;
  qrVersion: string;
  environment: '1' | '2' | '';
  isHomologation: boolean;
  cscId: string;
  hash: string;
  offlineDay: string;
  offlineTotal: number | null;
  ufCode: string;
  ufAbbr: string;
  yearMonth: string;
  cnpj: string;
  cnpjFormatted: string;
  fiscalModel: FiscalModel;
  series: string;
  nfceNumber: string;
  keyValidation: {
    valid: boolean;
    errors: string[];
  };
}

export interface ValidationIssue {
  severity: 'error' | 'warning';
  code: string;
  field?: string;
  message: string;
}

export interface DuplicateMatch {
  matchType: 'fiscal_key' | 'signature';
  existingPurchaseId: string;
  storeName: string;
  totalAmount: number;
  issuedAt: string;
  addedByEmail: string;
}

export interface ValidationReport {
  valid: boolean;
  hasErrors: boolean;
  hasWarnings: boolean;
  mathExpectedTotal: number;
  mathDiff: number;
  itemsNetSum: number;
  dedupHash: string;
  issues: ValidationIssue[];
  duplicateMatch: DuplicateMatch | null;
}

export interface PendingChatAction {
  token: string;
  actionType: 'insert_income' | 'create_category' | 'insert_manual_purchase';
  summary: string;
  payload: Record<string, unknown>;
  expiresAt: number;
}
