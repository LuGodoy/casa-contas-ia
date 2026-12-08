import { auth, getCachedDriveAccessToken } from './firebase.ts';
import {
  AppConfigRecord,
  DuplicateMatch,
  NfceQrDecoded,
  PendingChatAction,
  PurchaseDraft,
  StorageMode,
  UserRole,
} from '../shared/types.ts';

export class ApiClientError extends Error {
  status: number;
  code?: string;

  constructor(message: string, status: number, code?: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

async function apiRequest<T>(url: string, options: RequestInit = {}): Promise<T> {
  const user = auth.currentUser;
  if (!user) {
    throw new ApiClientError('Faça login para continuar.', 401);
  }
  const idToken = await user.getIdToken();
  const driveToken = getCachedDriveAccessToken();

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${idToken}`,
    ...(driveToken ? { 'X-Drive-Access-Token': driveToken } : {}),
  };

  const res = await fetch(url, {
    ...options,
    headers: {
      ...headers,
      ...(options.headers as Record<string, string> | undefined),
    },
  });

  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) {
    throw new ApiClientError(
      String(data.error || `Erro HTTP ${res.status}`),
      res.status,
      typeof data.code === 'string' ? data.code : undefined
    );
  }
  return data as T;
}

export interface SessionInfo {
  authorized: boolean;
  email: string;
  uid: string;
  displayName: string;
  role: UserRole;
  config: AppConfigRecord;
}

export function fetchSessionInfo(): Promise<SessionInfo> {
  return apiRequest<SessionInfo>('/api/auth/session');
}

export function callMcpTool<T = unknown>(
  toolName: string,
  args: Record<string, unknown> = {}
): Promise<{ result: T; pendingAction?: PendingChatAction }> {
  return apiRequest('/api/mcp/call', {
    method: 'POST',
    body: JSON.stringify({ toolName, args }),
  });
}

export interface QrDecodeResponse {
  draft: PurchaseDraft | null;
  qrDecoded: NfceQrDecoded | null;
  wafBlocked: boolean;
  duplicateMatch: DuplicateMatch | null;
  message: string;
}

export function decodeQrReceipt(rawInput: string): Promise<QrDecodeResponse> {
  return apiRequest<QrDecodeResponse>('/api/receipts/decode-qr', {
    method: 'POST',
    body: JSON.stringify({ rawInput }),
  });
}

export function parsePastedReceipt(
  pastedContent: string,
  qrRawInput?: string
): Promise<{ draft: PurchaseDraft; qrDecoded: NfceQrDecoded | null }> {
  return apiRequest('/api/receipts/parse-paste', {
    method: 'POST',
    body: JSON.stringify({ pastedContent, qrRawInput }),
  });
}

export function parseImageReceipt(
  base64Data: string,
  mimeType: string,
  qrRawInput?: string
): Promise<{ draft: PurchaseDraft; qrDecoded: NfceQrDecoded | null }> {
  return apiRequest('/api/receipts/parse-image', {
    method: 'POST',
    body: JSON.stringify({ base64Data, mimeType, qrRawInput }),
  });
}

export function categorizeManualItems(
  items: Array<{ rawName: string; rawUnit?: string }>
): Promise<{
  categorized: Array<{ rawName: string; canonicalName: string; category: string }>;
}> {
  return apiRequest('/api/receipts/categorize-manual', {
    method: 'POST',
    body: JSON.stringify({ items }),
  });
}

export function sendChatMessage(
  message: string,
  history: Array<{ role: 'user' | 'model'; text: string }>
): Promise<{
  reply: string;
  toolsUsed: string[];
  pendingAction: PendingChatAction | null;
}> {
  return apiRequest('/api/chat', {
    method: 'POST',
    body: JSON.stringify({ message, history }),
  });
}

export function confirmPendingChatAction(token: string): Promise<{ ok: boolean; result: unknown }> {
  return apiRequest('/api/chat/confirm', {
    method: 'POST',
    body: JSON.stringify({ token }),
  });
}

export function fetchMonthlyAiInsight(
  competenceMonth: string
): Promise<{ insight: string; summary: Record<string, unknown> }> {
  return apiRequest('/api/insights/monthly', {
    method: 'POST',
    body: JSON.stringify({ competenceMonth }),
  });
}

export function migrateStorageBackend(
  fromMode: StorageMode,
  toMode: StorageMode
): Promise<{
  ok: boolean;
  migratedPurchases: number;
  skippedDuplicates: number;
  migratedIncomes: number;
  categoriesSynced: number;
}> {
  return apiRequest('/api/admin/migrate-storage', {
    method: 'POST',
    body: JSON.stringify({ fromMode, toMode }),
  });
}

export async function fileToOptimizedBase64(
  file: File
): Promise<{ base64Data: string; mimeType: string }> {
  if (file.type === 'application/pdf') {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => {
        const res = String(reader.result || '');
        const base64Data = res.split(',')[1] || '';
        resolve({ base64Data, mimeType: 'application/pdf' });
      };
      reader.onerror = () => reject(new Error('Falha ao ler arquivo PDF.'));
      reader.readAsDataURL(file);
    });
  }

  return new Promise((resolve, reject) => {
    const img = new Image();
    const url = URL.createObjectURL(file);
    img.onload = () => {
      URL.revokeObjectURL(url);
      const maxDim = 1600;
      let { width, height } = img;
      if (width > maxDim || height > maxDim) {
        const scale = maxDim / Math.max(width, height);
        width = Math.round(width * scale);
        height = Math.round(height * scale);
      }
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext('2d');
      if (!ctx) {
        reject(new Error('Não foi possível processar a imagem.'));
        return;
      }
      ctx.drawImage(img, 0, 0, width, height);
      const dataUrl = canvas.toDataURL('image/jpeg', 0.85);
      resolve({
        base64Data: dataUrl.split(',')[1] || '',
        mimeType: 'image/jpeg',
      });
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error('Imagem inválida ou corrompida.'));
    };
    img.src = url;
  });
}

export function isHtmlOrMhtmlFile(file: File): boolean {
  const name = (file.name || '').toLowerCase();
  const type = (file.type || '').toLowerCase();
  return (
    name.endsWith('.html') ||
    name.endsWith('.htm') ||
    name.endsWith('.mhtml') ||
    name.endsWith('.mht') ||
    name.endsWith('.txt') ||
    type === 'text/html' ||
    type === 'text/plain' ||
    type === 'multipart/related' ||
    type === 'message/rfc822'
  );
}

export function extractEssentialHtmlClientSide(rawText: string): string {
  const text = (rawText || '').trim();
  if (!text) return '';

  // Keep MHTML multipart payloads intact (capped safely below Express 12mb limit) so server MIME unwrapper decodes UTF-8 quoted-printable cleanly
  const isMhtml =
    /Content-Type:\s*multipart\//i.test(text) ||
    (/MIME-Version:/i.test(text) && /Content-Transfer-Encoding:\s*(quoted-printable|base64)/i.test(text));
  if (isMhtml) {
    return text.slice(0, 6_000_000);
  }

  const looksLikeHtml = /<(html|body|div|table|tr|span|p|section|main)\b/i.test(text);
  if (!looksLikeHtml || typeof DOMParser === 'undefined') {
    return text.slice(0, 200_000);
  }

  try {
    const doc = new DOMParser().parseFromString(text, 'text/html');
    doc
      .querySelectorAll(
        'script, style, svg, path, link, meta, noscript, iframe, img, picture, source, video, audio, canvas, nav, footer, input[type="hidden"], input[name^="__"], button'
      )
      .forEach((el) => el.remove());

    doc.querySelectorAll('*').forEach((el) => {
      for (const attr of Array.from(el.attributes)) {
        if (
          attr.name === 'style' ||
          attr.name === 'src' ||
          attr.name.startsWith('on') ||
          attr.name.startsWith('data-') ||
          attr.name === 'aria-hidden'
        ) {
          el.removeAttribute(attr.name);
        }
      }
    });

    const compact = doc.documentElement?.outerHTML || doc.body?.innerHTML || text;
    return compact.replace(/\s{2,}/g, ' ').slice(0, 400_000);
  } catch {
    return text.slice(0, 200_000);
  }
}

export function formatCurrencyBrl(value: number): string {
  return new Intl.NumberFormat('pt-BR', {
    style: 'currency',
    currency: 'BRL',
  }).format(Number(value) || 0);
}

export function downloadTextFile(filename: string, content: string, mimeType: string): void {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}
