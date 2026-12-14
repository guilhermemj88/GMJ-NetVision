'use client';

import { useEffect, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { AlertTriangle, Bot, ExternalLink, ListChecks, RotateCcw, Send, ShieldCheck, Sparkles, User, X } from 'lucide-react';
import {
  AION_CHARTS_LIMITS,
  AION_CHARTS_SCOPE_NOTICE,
  type AionChartsConversation,
  type AionChartsMessage,
  type ChartDashboardDefinition,
  type ChartVariableValues,
} from '@gmj/shared';
import { ChartsApiError } from '@/lib/charts-api';
import {
  AionChartsApiError,
  createAionChartsConversation,
  deleteAionChartsConversation,
  describeAionError,
  fetchAionChartsStatus,
  sendAionChartsMessage,
} from '@/lib/charts-aion-api';
import { ChartLayoutMiniature } from './chart-layout-miniature';
import type { ChartVariableLabels } from './chart-variable-bar';

const REFRESH_LABEL: Record<string, string> = { '30s': '30 s', '1m': '1 min', '5m': '5 min', '15m': '15 min' };

export interface AionChartsResult {
  draft: ChartDashboardDefinition;
  values: ChartVariableValues;
  labels: ChartVariableLabels;
  version: number;
}

export interface AionChartsPanelProps {
  /** Rascunho como o utilizador o deixou na tela; `undefined` = o da conversa; `null` = inválido (bloqueia o envio). */
  currentDraft?: ChartDashboardDefinition | null | undefined;
  /** Mostra a proposta na área de gráficos como rascunho temporário (nada é gravado). */
  onUseDraft: (result: AionChartsResult) => void;
  onClose: () => void;
  /** Conversa controlada pelo componente pai (mantém-se ao fechar e reabrir). */
  conversation: AionChartsConversation | null;
  onConversation: (conversation: AionChartsConversation | null) => void;
}

const EXAMPLES = [
  'Crie gráficos de tráfego RX/TX para todas as portas 100GE do S6750 BHE-VTA, separando cada interface num painel, em duas colunas, e acrescente descartes.',
  'Acrescente a potência óptica.',
  'Remova os descartes.',
  'Troque o período para 7 dias.',
];

/** Provedores que não usam IA: a tela tem de o dizer sem ambiguidade. */
const SIMULATED = new Set(['lab', 'openai-sim', 'opencode-go-sim']);

const TIME_TEXT: Record<string, string> = { 'now-1h': 'última hora', 'now-6h': 'últimas 6 h', 'now-24h': 'últimas 24 h', 'now-7d': 'últimos 7 dias', 'now-30d': 'últimos 30 dias' };

type LocalError = { id: string; text: string };

function MessageView({ message }: { message: AionChartsMessage }) {
  const user = message.role === 'user';
  return (
    <li className={`charts-aion__message charts-aion__message--${message.role}`}>
      <span className="charts-aion__avatar" aria-hidden="true">{user ? <User size={13} /> : <Bot size={13} />}</span>
      <div className="charts-aion__bubble">
        <span className="sr-only">{user ? 'Pedido:' : 'AION:'}</span>
        <p>{message.text}</p>
        {message.changes && message.changes.length > 0 && (
          <div className="charts-aion__changes">
            <strong><ListChecks size={12} /> Alterações propostas</strong>
            <ul>{message.changes.map((change, index) => <li key={index}>{change}</li>)}</ul>
          </div>
        )}
        {message.warnings && message.warnings.length > 0 && (
          <div className="charts-aion__warnings" role="note">
            <strong><AlertTriangle size={12} /> Avisos</strong>
            <ul>{message.warnings.map((warning, index) => <li key={index}>{warning}</li>)}</ul>
          </div>
        )}
        {message.issues && message.issues.length > 0 && (
          <div className="charts-aion__warnings" role="note">
            <strong>Problemas de validação</strong>
            <ul>{message.issues.map((issue, index) => <li key={index}><code>{issue.path}</code> {issue.message}</li>)}</ul>
          </div>
        )}
      </div>
    </li>
  );
}

/**
 * Chat do AION no modo GRÁFICOS. Mostra o pedido, a resposta, as alterações propostas, avisos e a pré-visualização do
 * layout. NUNCA grava: esta versão não tem persistência de dashboards (F3b).
 */
export function AionChartsPanel({ currentDraft, onUseDraft, onClose, conversation, onConversation: setConversation }: AionChartsPanelProps) {
  const status = useQuery({ queryKey: ['charts', 'aion', 'status'], queryFn: ({ signal }) => fetchAionChartsStatus(signal), retry: false, staleTime: 30_000 });
  const [text, setText] = useState('');
  const [pending, setPending] = useState(false);
  const [errors, setErrors] = useState<LocalError[]>([]);
  const listRef = useRef<HTMLOListElement | null>(null);

  useEffect(() => {
    const list = listRef.current;
    if (list && typeof list.scrollTo === 'function') list.scrollTo({ top: list.scrollHeight });
  }, [conversation?.messages.length, errors.length, pending]);

  const enabled = status.data?.enabled ?? false;
  const blockedByDraft = currentDraft === null;
  const trimmed = text.trim();
  const canSend = enabled && !pending && !blockedByDraft && trimmed.length > 0 && trimmed.length <= AION_CHARTS_LIMITS.maxMessageChars;

  const send = async (message: string) => {
    const content = message.trim();
    if (!content || pending) return;
    setPending(true);
    try {
      const base = conversation ?? (await createAionChartsConversation(null));
      if (!conversation) setConversation(base);
      const { conversation: next } = await sendAionChartsMessage(base.id, content, currentDraft ?? null);
      setConversation(next);
      setText('');
    } catch (error) {
      if (conversation && error instanceof AionChartsApiError && error.code === 'AION_CHARTS_NOT_FOUND') {
        // A API reiniciou (as conversas só vivem em memória) ou a conversa expirou: recomeça sem reenviar sozinho.
        setConversation(null);
        setErrors([{ id: `${Date.now()}`, text: 'A conversa deixou de existir no servidor (reinício ou expiração). O pedido não foi reenviado e continua no campo de texto.' }]);
      } else {
        setErrors((current) => [...current, { id: `${Date.now()}`, text: describeAionError(error) }]);
      }
    } finally {
      setPending(false);
    }
  };

  const restart = () => {
    if (conversation) void deleteAionChartsConversation(conversation.id).catch(() => undefined);
    setConversation(null);
    setErrors([]);
  };

  const draft = conversation?.draft ?? null;
  const provider = status.data?.provider;

  const simulated = provider ? SIMULATED.has(provider) : false;
  const missing = status.error instanceof ChartsApiError && status.error.status === 404;

  return (
    <section className="charts-aion" aria-label="AION — modo GRÁFICOS">
      <header className="charts-aion__header">
        <div>
          <h2><Sparkles size={14} /> Criar com AION</h2>
          <p className="charts-aion__scope"><ShieldCheck size={12} /> {AION_CHARTS_SCOPE_NOTICE}</p>
        </div>
        <div className="charts-aion__header-actions">
          {provider && (
            <span className="charts-badge" title={status.data?.model ?? undefined}>
              {simulated ? 'demonstração simulada · sem IA' : provider === 'disabled' || !enabled ? 'IA desativada' : `${provider}${status.data?.model ? ` · ${status.data.model}` : ''}`}
            </span>
          )}
          {conversation && (
            <button type="button" className="charts-button" onClick={restart} title="Nova conversa">
              <RotateCcw size={13} /> <span>Nova conversa</span>
            </button>
          )}
          <button type="button" className="charts-button" onClick={onClose} aria-label="Fechar AION">
            <X size={13} />
          </button>
        </div>
      </header>

      {simulated && (
        <p className="charts-aion__simulated" role="note">
          <strong>DEMONSTRAÇÃO SIMULADA.</strong> Não há modelo de IA: as respostas vêm de regras fixas neste servidor, só para
          alguns pedidos. Nenhum dado sai do NetVision.
        </p>
      )}
      {status.isError && (
        <p className="charts-notice charts-notice--warn" role="alert">
          <AlertTriangle size={12} /> {missing ? 'AION indisponível: a API desta instalação ainda não tem o módulo.' : describeAionError(status.error)}
        </p>
      )}
      {status.data && !status.data.enabled && (
        <p className="charts-notice charts-notice--warn" role="alert">
          <AlertTriangle size={12} /> {status.data.reason ?? 'AION GRÁFICOS desligado.'} Chamadas a IA real desativadas até haver autorização do
          OpenCode (provedor previsto: OpenCode Go, modelo deepseek-v4.1-flash, sem substituição).
        </p>
      )}

      <div className="charts-aion__body has-preview">
        <div className="charts-aion__chat">
          <ol className="charts-aion__messages" ref={listRef} aria-live="polite">
            {!conversation?.messages.length && !errors.length && (
              <li className="charts-aion__intro">
                <p>Descreva o dashboard em português. Exemplos:</p>
                <div className="charts-aion__examples">
                  {EXAMPLES.map((example) => (
                    <button key={example} type="button" className="charts-chip" disabled={!enabled || pending || blockedByDraft} onClick={() => setText(example)}>{example}</button>
                  ))}
                </div>
              </li>
            )}
            {conversation?.messages.map((message) => <MessageView key={message.id} message={message} />)}
            {errors.map((error) => (
              <li key={error.id} className="charts-aion__message charts-aion__message--error" role="alert">
                <span className="charts-aion__avatar" aria-hidden="true"><AlertTriangle size={13} /></span>
                <div className="charts-aion__bubble"><p>{error.text}</p></div>
              </li>
            ))}
            {pending && <li className="charts-aion__pending" role="status">O AION está a preparar a proposta…</li>}
          </ol>
          {blockedByDraft && <p className="charts-notice charts-notice--warn" role="status"><AlertTriangle size={12} /> O rascunho na tela está vazio ou passa de 24 painéis: ajuste-o antes de pedir ao AION.</p>}
          <form
            className="charts-aion__composer"
            onSubmit={(event) => {
              event.preventDefault();
              if (canSend) void send(text);
            }}
          >
            <label className="sr-only" htmlFor="aion-input">Pedido ao AION</label>
            <textarea
              id="aion-input"
              value={text}
              maxLength={AION_CHARTS_LIMITS.maxMessageChars}
              rows={3}
              placeholder="Ex.: Crie gráficos de tráfego RX/TX para todas as portas 100GE do S6750…"
              disabled={!enabled || pending}
              onChange={(event) => setText(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter' && !event.shiftKey) {
                  event.preventDefault();
                  if (canSend) void send(text);
                }
              }}
            />
            <button type="submit" className="charts-button charts-button--primary" disabled={!canSend}>
              <Send size={13} /> Enviar
            </button>
          </form>
          <p className="charts-footnote">O AION só propõe rascunhos: para gravar, use «Guardar como dashboard» e confirme no editor. Conversas apagadas após {AION_CHARTS_LIMITS.retentionDays} dias.</p>
        </div>

          <aside className="charts-aion__preview" aria-label="Pré-visualização da proposta">
            <h3>Pré-visualização</h3>
            {draft ? (
              <>
                <strong className="charts-aion__title">{draft.title}</strong>
                <dl className="charts-save-summary">
                  <div><dt>Painéis</dt><dd>{draft.panels.length}</dd></div>
                  <div><dt>Período</dt><dd>{TIME_TEXT[draft.time.from] ?? `${draft.time.from} → ${draft.time.to}`}</dd></div>
                  <div><dt>Atualização</dt><dd>{draft.refresh ? REFRESH_LABEL[draft.refresh] : 'manual'}</dd></div>
                  <div>
                    <dt>Seleção</dt>
                    <dd>
                      {Object.entries(conversation?.labels ?? {})
                        .flatMap(([, names]) => Object.values(names ?? {}))
                        .join(' · ') || 'por selecionar'}
                    </dd>
                  </div>
                </dl>
                <ChartLayoutMiniature panels={draft.panels} />
                <button
                  type="button"
                  className="charts-button charts-button--primary"
                  onClick={() => onUseDraft({ draft, values: conversation?.values ?? {}, labels: conversation?.labels ?? {}, version: conversation?.draftVersion ?? 0 })}
                >
                  <ExternalLink size={13} /> Usar como rascunho temporário
                </button>
                <p className="charts-dialog__hint">Abre na área de gráficos com dados reais, para rever, remover, duplicar e reordenar. Não é guardado.</p>
              </>
            ) : (
              <p className="charts-empty">A proposta aparece aqui depois do primeiro pedido.</p>
            )}
          </aside>
      </div>
    </section>
  );
}
