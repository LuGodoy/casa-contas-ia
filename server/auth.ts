import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { Request } from 'express';
import { BOOTSTRAP_ADMIN_EMAIL } from '../src/shared/types.ts';

export interface FirebaseAppletConfig {
  projectId: string;
  appId: string;
  apiKey: string;
  authDomain: string;
  firestoreDatabaseId: string;
  storageBucket: string;
  messagingSenderId: string;
  oAuthClientId?: string;
}

let cachedFirebaseConfig: FirebaseAppletConfig | null = null;

export function getFirebaseAppletConfig(): FirebaseAppletConfig {
  if (!cachedFirebaseConfig) {
    const configPath = path.resolve(process.cwd(), 'firebase-applet-config.json');
    const raw = fs.readFileSync(configPath, 'utf-8');
    cachedFirebaseConfig = JSON.parse(raw) as FirebaseAppletConfig;
  }
  return cachedFirebaseConfig;
}

export function sha256Hex(input: string): string {
  return crypto.createHash('sha256').update(input, 'utf8').digest('hex').toLowerCase();
}

export interface VerifiedUserContext {
  uid: string;
  email: string;
  emailVerified: boolean;
  displayName: string;
  idToken: string;
  driveAccessToken: string | null;
  role: 'admin' | 'member';
}

export function getBootstrapAdminEmail(): string {
  return (process.env.ADMIN_BOOTSTRAP_EMAIL || BOOTSTRAP_ADMIN_EMAIL).trim().toLowerCase();
}

export async function verifyFirebaseRequestUser(req: Request): Promise<VerifiedUserContext> {
  const authHeader = req.headers.authorization || '';
  if (!authHeader.startsWith('Bearer ')) {
    throw new Error('Autenticação obrigatória ausente.');
  }
  const idToken = authHeader.slice('Bearer '.length).trim();
  if (!idToken) {
    throw new Error('Token de identidade inválido.');
  }

  const fbConfig = getFirebaseAppletConfig();
  const lookupUrl = `https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=${encodeURIComponent(
    fbConfig.apiKey
  )}`;
  const res = await fetch(lookupUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ idToken }),
  });

  if (!res.ok) {
    throw new Error('Sessão Firebase expirada ou inválida. Faça login novamente.');
  }

  const data = (await res.json()) as {
    users?: Array<{
      localId: string;
      email?: string;
      emailVerified?: boolean;
      displayName?: string;
    }>;
  };
  const user = data.users?.[0];
  if (!user || !user.email) {
    throw new Error('Conta Google não encontrada para o token informado.');
  }
  if (!user.emailVerified) {
    throw new Error('O e-mail da conta Google precisa estar verificado.');
  }

  const email = user.email.trim().toLowerCase();
  const bootstrapAdmin = getBootstrapAdminEmail();
  let role: 'admin' | 'member' = email === bootstrapAdmin ? 'admin' : 'member';
  let isAuthorized = email === bootstrapAdmin;

  // Check Firestore authorizedEmails/{emailHash} using the user's own idToken (Zero-Trust rules!)
  const emailHash = sha256Hex(email);
  const docUrl = `https://firestore.googleapis.com/v1/projects/${fbConfig.projectId}/databases/${fbConfig.firestoreDatabaseId}/documents/authorizedEmails/${emailHash}`;
  const docRes = await fetch(docUrl, {
    headers: { Authorization: `Bearer ${idToken}` },
  });

  if (docRes.ok) {
    const docJson = (await docRes.json()) as {
      fields?: {
        active?: { booleanValue?: boolean };
        role?: { stringValue?: string };
      };
    };
    const active = docJson.fields?.active?.booleanValue === true;
    const docRole = docJson.fields?.role?.stringValue;
    if (active) {
      isAuthorized = true;
      if (docRole === 'admin') role = 'admin';
    } else if (email !== bootstrapAdmin) {
      isAuthorized = false;
    }
  }

  if (!isAuthorized) {
    throw new Error(
      `O e-mail ${email} não está autorizado pelo administrador para acessar os dados da família.`
    );
  }

  const driveHeader = req.headers['x-drive-access-token'];
  const driveAccessToken =
    typeof driveHeader === 'string' && driveHeader.trim().length > 10
      ? driveHeader.trim()
      : null;

  return {
    uid: user.localId,
    email,
    emailVerified: true,
    displayName: user.displayName || email.split('@')[0],
    idToken,
    driveAccessToken,
    role,
  };
}
