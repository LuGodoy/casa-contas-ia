import React, { useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Cpu,
  Send,
  ShieldCheck,
  Sparkles,
  X,
} from 'lucide-react';
import {
  ApiClientError,
  confirmPendingChatAction,
  sendChatMessage,
} from '../lib/api.ts';
import { PendingChatAction, StorageMode } from '../shared/types.ts';

interface ChatMessage {
  id: string;
  role: 'user' | 'model';
  text: string;
  toolsUsed?: string[];
  pendingAction?: PendingChatAction | null;
  confirmedResult?: string;
}

interface ChatViewProps {
  storageMode: StorageMode;
  onDataChanged: (toastMessage: string) => void;
  onRequireDriveReconnect: () => void;
}

const SUGGESTIONS = [
  'Quanto gastamos neste mês por categoria?',
  'Onde o leite está mais barato no histórico?',
  'Qual foi o total de tributos estimados nas nossas notas?',
  'Quais estabelecimentos concentram nossos maiores gastos?',
  'Registrar receita Salário de R$ 5500 via PIX hoje',
];

export const ChatView: React.FC<ChatViewProps> = ({
  storageMode,
  onDataChanged,
  onRequireDriveReconnect,
}) => {
  const [messages, setMessages] = useState<ChatMessage[]>([
    {
      id: 'welcome',
      role: 'model',
      text: 'Olá! Sou o assistente financeiro da família. Consulto suas compras, notas fiscais, receitas e comparativos diretamente via MCP no armazenamento ativo. Como posso ajudar hoje?',
    },
  ]);
  const [input, setInput] = useState('');
  const [sending, setSending] = useState(false);
  const [confirmingId, setConfirmingId] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState('');
  const endRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages, sending]);

  async function handleSend(textOverride?: string) {
    const prompt = (textOverride ?? input).trim();
    if (!prompt || sending) return;
    setErrorMsg('');
    if (!textOverride) setInput('');

    const userMsg: ChatMessage = {
      id: `u_${Date.now()}`,
      role: 'user',
      text: prompt,
    };

    const historyForApi = messages
      .filter((m) => m.id !== 'welcome')
      .slice(-10)
      .map((m) => ({ role: m.role, text: m.text }));

    setMessages((prev) => [...prev, userMsg]);
    setSending(true);

    try {
      const res = await sendChatMessage(prompt, historyForApi);
      setMessages((prev) => [
        ...prev,
        {
          id: `m_${Date.now()}`,
          role: 'model',
          text: res.reply,
          toolsUsed: res.toolsUsed,
          pendingAction: res.pendingAction,
        },
      ]);
    } catch (err) {
      if (err instanceof ApiClientError && err.code === 'DRIVE_AUTH_REQUIRED') {
        onRequireDriveReconnect();
      }
      setErrorMsg(err instanceof Error ? err.message : 'Falha ao consultar o assistente IA.');
    } finally {
      setSending(false);
    }
  }

  async function handleConfirmAction(msg: ChatMessage) {
    if (!msg.pendingAction || confirmingId) return;
    setConfirmingId(msg.id);
    setErrorMsg('');
    try {
      await confirmPendingChatAction(msg.pendingAction.token);
      setMessages((prev) =>
        prev.map((m) =>
          m.id === msg.id
            ? {
                ...m,
                pendingAction: null,
                confirmedResult: `Ação confirmada e gravada no ${
                  storageMode === 'drive' ? 'Google Drive' : 'Firestore'
                }: ${msg.pendingAction?.summary}`,
              }
            : m
        )
      );
      onDataChanged('Registro criado via Chat IA + MCP após sua confirmação.');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Não foi possível confirmar a ação.');
    } finally {
      setConfirmingId(null);
    }
  }

  function handleDismissPending(msgId: string) {
    setMessages((prev) =>
      prev.map((m) =>
        m.id === msgId
          ? {
              ...m,
              pendingAction: null,
              confirmedResult: 'Ação cancelada pelo usuário. Nada foi gravado.',
            }
          : m
      )
    );
  }

  return (
    <div className="max-w-4xl mx-auto flex flex-col h-[calc(100vh-11rem)] min-h-[520px] bg-white border border-slate-200 rounded-xl overflow-hidden">
      {/* Header */}
      <div className="px-5 py-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2 bg-slate-50/70">
        <div className="flex items-center gap-2.5">
          <Sparkles className="w-5 h-5 text-emerald-700" />
          <div>
            <h2 className="font-display text-base font-semibold text-slate-900">
              Chat Financeiro IA (MCP)
            </h2>
            <p className="text-xs text-slate-500">
              Consultas em tempo real no {storageMode === 'drive' ? 'Google Drive' : 'Firestore'} ·
              Gravações exigem confirmação explícita
            </p>
          </div>
        </div>
        <div className="text-xs text-slate-500 flex items-center gap-1.5">
          <Cpu className="w-3.5 h-3.5 text-slate-400" />
          <span>Protocolo MCP ativo</span>
        </div>
      </div>

      {/* Quick suggestions */}
      <div className="px-5 py-3 border-b border-slate-100 flex flex-wrap gap-2 bg-white">
        {SUGGESTIONS.map((s) => (
          <button
            key={s}
            type="button"
            disabled={sending}
            onClick={() => handleSend(s)}
            className="text-left text-xs px-3 py-1.5 rounded-lg border border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100 hover:border-slate-300 transition-colors cursor-pointer disabled:opacity-50"
          >
            {s}
          </button>
        ))}
      </div>

      {/* Messages */}
      <div className="flex-1 overflow-y-auto p-5 space-y-4">
        {messages.map((msg) => (
          <div
            key={msg.id}
            className={`flex flex-col ${msg.role === 'user' ? 'items-end' : 'items-start'}`}
          >
            <div
              className={`max-w-[85%] rounded-xl px-4 py-3 text-sm leading-relaxed whitespace-pre-wrap ${
                msg.role === 'user'
                  ? 'bg-emerald-700 text-white'
                  : 'bg-slate-50 border border-slate-200 text-slate-800'
              }`}
            >
              {msg.text}
            </div>

            {msg.toolsUsed && msg.toolsUsed.length > 0 && (
              <div className="mt-1.5 text-[11px] text-slate-500 font-mono">
                MCP consultado: {msg.toolsUsed.join(' · ')}
              </div>
            )}

            {msg.pendingAction && (
              <div className="mt-2.5 max-w-[85%] w-full rounded-xl border border-amber-300 bg-amber-50 p-4 space-y-3">
                <div className="flex items-start gap-2.5">
                  <ShieldCheck className="w-4 h-4 text-amber-800 shrink-0 mt-0.5" />
                  <div className="space-y-1">
                    <div className="text-xs font-semibold text-amber-900">
                      Confirmação obrigatória antes de gravar
                    </div>
                    <p className="text-sm text-amber-950">{msg.pendingAction.summary}</p>
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    disabled={confirmingId === msg.id}
                    onClick={() => handleConfirmAction(msg)}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-medium bg-emerald-700 text-white hover:bg-emerald-800 disabled:opacity-60 cursor-pointer"
                  >
                    <CheckCircle2 className="w-3.5 h-3.5" />
                    {confirmingId === msg.id ? 'Gravando...' : 'Confirmar e Executar via MCP'}
                  </button>
                  <button
                    type="button"
                    disabled={confirmingId === msg.id}
                    onClick={() => handleDismissPending(msg.id)}
                    className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg text-xs font-medium border border-slate-300 bg-white text-slate-700 hover:bg-slate-50 cursor-pointer"
                  >
                    <X className="w-3.5 h-3.5" />
                    Cancelar
                  </button>
                </div>
              </div>
            )}

            {msg.confirmedResult && (
              <div className="mt-2 max-w-[85%] rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs text-emerald-900 flex items-center gap-2">
                <CheckCircle2 className="w-3.5 h-3.5 text-emerald-700 shrink-0" />
                <span>{msg.confirmedResult}</span>
              </div>
            )}
          </div>
        ))}

        {sending && (
          <div className="flex items-start">
            <div className="rounded-xl px-4 py-3 text-xs text-slate-600 bg-slate-50 border border-slate-200">
              Consultando dados da família via MCP e preparando resposta...
            </div>
          </div>
        )}
        <div ref={endRef} />
      </div>

      {/* Error banner */}
      {errorMsg && (
        <div className="mx-5 mb-2 p-3 rounded-lg border border-red-200 bg-red-50 text-xs text-red-800 flex items-center gap-2">
          <AlertCircle className="w-4 h-4 text-red-700 shrink-0" />
          <span>{errorMsg}</span>
        </div>
      )}

      {/* Composer */}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          handleSend();
        }}
        className="p-4 border-t border-slate-200 bg-white flex items-center gap-3"
      >
        <input
          type="text"
          value={input}
          onChange={(e) => setInput(e.target.value)}
          placeholder="Pergunte sobre gastos, preços por kg/litro, mercados ou peça para registrar uma receita..."
          className="flex-1 px-3.5 py-2.5 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-emerald-700"
        />
        <button
          type="submit"
          disabled={sending || !input.trim()}
          className="inline-flex items-center gap-2 px-4 py-2.5 bg-emerald-700 text-white rounded-lg text-sm font-medium hover:bg-emerald-800 disabled:opacity-50 transition-colors cursor-pointer"
        >
          <Send className="w-4 h-4" />
          <span className="hidden sm:inline">Enviar</span>
        </button>
      </form>
    </div>
  );
};
