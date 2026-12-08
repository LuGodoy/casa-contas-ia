import React, { useEffect, useRef, useState } from 'react';
import {
  Check,
  Copy,
  ExternalLink,
  Lock,
  LogOut,
  Receipt,
  RefreshCw,
  ShieldCheck,
} from 'lucide-react';
import { FIREBASE_OAUTH_CLIENT_ID } from '../lib/firebase.ts';

interface GoogleAccountsWindow extends Window {
  google?: {
    accounts?: {
      id?: {
        initialize: (cfg: {
          client_id: string;
          callback: (resp: { credential?: string }) => void;
          use_fedcm_for_prompt?: boolean;
        }) => void;
        renderButton: (
          el: HTMLElement,
          options: {
            theme?: 'outline' | 'filled_blue' | 'filled_black';
            size?: 'large' | 'medium' | 'small';
            width?: number;
            locale?: string;
            text?: 'signin_with' | 'signup_with' | 'continue_with' | 'signin';
          }
        ) => void;
      };
    };
  };
}

interface AuthGateProps {
  mode: 'login' | 'unauthorized';
  userEmail?: string;
  errorMessage?: string;
  errorCode?: string;
  loading?: boolean;
  onLogin: () => void;
  onLoginBasic?: () => void;
  onLoginRedirect?: () => void;
  onGisCredential?: (idToken: string) => void;
  onLogout?: () => void;
}

export const AuthGate: React.FC<AuthGateProps> = ({
  mode,
  userEmail,
  errorMessage,
  errorCode,
  loading,
  onLogin,
  onLoginBasic,
  onLoginRedirect,
  onGisCredential,
  onLogout,
}) => {
  const gisContainerRef = useRef<HTMLDivElement | null>(null);
  const [gisReady, setGisReady] = useState(false);
  const [copied, setCopied] = useState(false);

  const isPopupIssue =
    errorCode === 'auth/popup-closed-by-user' ||
    errorCode === 'auth/popup-blocked' ||
    errorCode === 'auth/cancelled-popup-request';
  const currentUrl = typeof window !== 'undefined' ? window.location.href : '';
  const isEmbedded = typeof window !== 'undefined' && window.self !== window.top;

  useEffect(() => {
    if (mode !== 'login' || !FIREBASE_OAUTH_CLIENT_ID || !onGisCredential) return;

    let cancelled = false;
    const initGisButton = () => {
      if (cancelled) return;
      const g = (window as GoogleAccountsWindow).google;
      if (!g?.accounts?.id || !gisContainerRef.current) return;
      try {
        g.accounts.id.initialize({
          client_id: FIREBASE_OAUTH_CLIENT_ID,
          use_fedcm_for_prompt: true,
          callback: (resp) => {
            if (resp?.credential) {
              onGisCredential(resp.credential);
            }
          },
        });
        gisContainerRef.current.innerHTML = '';
        g.accounts.id.renderButton(gisContainerRef.current, {
          theme: 'outline',
          size: 'large',
          width: 360,
          locale: 'pt-BR',
          text: 'continue_with',
        });
        setGisReady(true);
      } catch {
        setGisReady(false);
      }
    };

    const existing = document.querySelector<HTMLScriptElement>(
      'script[src="https://accounts.google.com/gsi/client"]'
    );
    if ((window as GoogleAccountsWindow).google?.accounts?.id) {
      initGisButton();
      return;
    }

    if (existing) {
      existing.addEventListener('load', initGisButton);
      return () => {
        cancelled = true;
        existing.removeEventListener('load', initGisButton);
      };
    }

    const script = document.createElement('script');
    script.src = 'https://accounts.google.com/gsi/client';
    script.async = true;
    script.defer = true;
    script.onload = initGisButton;
    script.onerror = () => setGisReady(false);
    document.head.appendChild(script);

    return () => {
      cancelled = true;
    };
  }, [mode, onGisCredential]);

  async function handleCopyUrl() {
    if (!currentUrl) return;
    try {
      await navigator.clipboard.writeText(currentUrl);
      setCopied(true);
      setTimeout(() => setCopied(false), 2500);
    } catch {
      setCopied(false);
    }
  }

  return (
    <div className="min-h-screen bg-slate-50 flex items-center justify-center p-6">
      <div className="w-full max-w-md bg-white border border-slate-200 rounded-xl p-8 space-y-6">
        <div className="space-y-2">
          <div className="flex items-center gap-2.5 text-emerald-700">
            <Receipt className="w-6 h-6 shrink-0" />
            <span className="font-display text-lg font-bold text-slate-900">CasaConta IA</span>
          </div>
          {mode === 'login' ? (
            <>
              <h1 className="font-display text-2xl font-bold text-slate-900">
                Controle Financeiro &amp; QR Compras Familiar
              </h1>
              <p className="text-sm text-slate-600 leading-relaxed">
                Registre cupons fiscais via QR Code, foto ou lançamento manual, valide os valores
                com inteligência artificial e acompanhe o orçamento da casa em conjunto.
              </p>
            </>
          ) : (
            <>
              <h1 className="font-display text-xl font-bold text-slate-900">
                Acesso aguardando autorização
              </h1>
              <p className="text-sm text-slate-600 leading-relaxed">
                A conta <span className="font-mono text-slate-900 font-medium">{userEmail}</span>{' '}
                ainda não foi liberada pelo administrador da família.
              </p>
            </>
          )}
        </div>

        {errorMessage && (
          <div className="p-3.5 rounded-lg border border-red-200 bg-red-50 text-xs text-red-800 leading-relaxed space-y-2.5">
            <p>{errorMessage}</p>
            {isPopupIssue && mode === 'login' && (
              <div className="flex flex-wrap gap-2 pt-1">
                {!isEmbedded && onLoginRedirect && (
                  <button
                    type="button"
                    disabled={loading}
                    onClick={onLoginRedirect}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-emerald-700 text-white font-medium hover:bg-emerald-800 disabled:opacity-60 cursor-pointer transition-colors"
                  >
                    <RefreshCw className="w-3.5 h-3.5" />
                    Entrar na mesma aba (sem popup)
                  </button>
                )}
                {onLoginBasic && (
                  <button
                    type="button"
                    disabled={loading}
                    onClick={onLoginBasic}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-red-800 text-white font-medium hover:bg-red-900 disabled:opacity-60 cursor-pointer transition-colors"
                  >
                    Entrar sem Google Drive (Firestore)
                  </button>
                )}
              </div>
            )}
          </div>
        )}

        {mode === 'login' ? (
          <div className="space-y-4">
            {isEmbedded && currentUrl && (
              <div className="p-3.5 rounded-lg border border-amber-200 bg-amber-50 text-xs text-amber-900 space-y-2.5 leading-relaxed">
                <p>
                  <strong>App aberto dentro da pré-visualização:</strong> se o popup abrir em branco
                  (<span className="font-mono">about:blank</span>), abra esta página fora do painel
                  em uma nova aba do navegador.
                </p>
                <div className="flex flex-wrap gap-2">
                  <a
                    href={currentUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="flex-1 inline-flex items-center justify-center gap-2 px-3 py-2 rounded-lg bg-amber-800 text-white font-medium hover:bg-amber-900 transition-colors"
                  >
                    <ExternalLink className="w-4 h-4 shrink-0" />
                    <span>Abrir em nova aba</span>
                  </a>
                  <button
                    type="button"
                    onClick={handleCopyUrl}
                    className="inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg bg-white border border-amber-300 text-amber-900 font-medium hover:bg-amber-100 cursor-pointer transition-colors"
                  >
                    {copied ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                    <span>{copied ? 'Copiado' : 'Copiar link'}</span>
                  </button>
                </div>
              </div>
            )}

            {/* Native Google Identity Services / FedCM button (popup-free when supported) */}
            {FIREBASE_OAUTH_CLIENT_ID && (
              <div className={gisReady ? 'space-y-1.5' : 'hidden'}>
                <div className="text-[11px] font-medium text-slate-500">
                  Login direto (recomendado se o popup abrir em branco):
                </div>
                <div ref={gisContainerRef} className="flex justify-center min-h-[40px]" />
              </div>
            )}

            <button
              type="button"
              disabled={loading}
              onClick={onLogin}
              className="w-full flex items-center justify-center gap-3 px-4 py-2.5 bg-white border border-slate-300 rounded-lg text-sm font-medium text-slate-800 hover:bg-slate-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-700 disabled:opacity-60 transition-colors cursor-pointer"
            >
              <svg
                version="1.1"
                xmlns="http://www.w3.org/2000/svg"
                viewBox="0 0 48 48"
                className="w-5 h-5 shrink-0"
                aria-hidden="true"
              >
                <path
                  fill="#EA4335"
                  d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"
                />
                <path
                  fill="#4285F4"
                  d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"
                />
                <path
                  fill="#FBBC05"
                  d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"
                />
                <path
                  fill="#34A853"
                  d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"
                />
              </svg>
              <span>{loading ? 'Autenticando...' : 'Entrar com Google (Popup + Drive)'}</span>
            </button>

            {!isEmbedded && onLoginRedirect && (
              <button
                type="button"
                disabled={loading}
                onClick={onLoginRedirect}
                className="w-full inline-flex items-center justify-center gap-2 px-4 py-2 text-xs font-medium text-slate-700 bg-slate-50 border border-slate-200 rounded-lg hover:bg-slate-100 disabled:opacity-60 transition-colors cursor-pointer"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                <span>Entrar na mesma aba (sem popup)</span>
              </button>
            )}

            <div className="pt-4 border-t border-slate-200 flex items-start gap-2.5 text-xs text-slate-500">
              <ShieldCheck className="w-4 h-4 text-emerald-700 shrink-0 mt-0.5" />
              <span>
                Acesso restrito a e-mails autorizados pelo administrador. A permissão ao Google
                Drive é solicitada apenas para leitura e gravação dos arquivos do aplicativo.
              </span>
            </div>
          </div>
        ) : (
          <div className="space-y-4">
            <div className="p-4 rounded-lg bg-slate-50 border border-slate-200 flex items-start gap-3 text-xs text-slate-600">
              <Lock className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
              <span>
                Peça ao administrador para adicionar seu e-mail no painel{' '}
                <strong className="text-slate-900">Administração → E-mails Autorizados</strong> e
                tente entrar novamente.
              </span>
            </div>
            <button
              type="button"
              onClick={onLogout}
              className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 text-sm font-medium text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 transition-colors cursor-pointer"
            >
              <LogOut className="w-4 h-4" />
              Sair desta conta
            </button>
          </div>
        )}
      </div>
    </div>
  );
};
