/**
 * AION_CHARTS — contrato do provedor de modelo (espelha `GMJ-AI-NOC/core/providers/base.py`).
 *
 * O provedor só PROPÕE chamadas de ferramenta; quem as executa é o servidor do NetVision (allowlist em `tools.ts`).
 * Nenhum provedor recebe credenciais administrativas, sessões MCP, acesso a SSH ou ao banco.
 */
import type { AionChartsTurnLimits } from '@gmj/shared';

export interface ChartsToolCall {
  id: string;
  name: string;
  /** Argumentos já convertidos de JSON (podem ser qualquer coisa: o executor valida com zod estrito). */
  args: unknown;
}

export interface ChartsModelTurn {
  calls: ChartsToolCall[];
  text: string;
  /** Itens brutos devolvidos pelo provedor, reenviados na volta seguinte (OpenAI: reasoning + function_call). */
  raw: unknown[];
  inputTokens: number;
  outputTokens: number;
  /** `null` = custo desconhecido: o orquestrador interrompe um provedor pago sem preço. */
  costUsd: number | null;
  /** Modelo efetivamente servido pelo provedor (campo `model` da resposta), quando conhecido. */
  servedModel?: string | undefined;
}

export type ChartsModelItem =
  | { type: 'user'; text: string }
  | { type: 'assistant_text'; text: string }
  | { type: 'assistant'; turn: ChartsModelTurn }
  | { type: 'tool'; callId: string; name: string; output: unknown };

export interface ChartsToolSpec {
  name: string;
  description: string;
  /** JSON Schema «natural» (opcionais fora de `required`); o provedor OpenAI converte para modo strict. */
  parameters: Record<string, unknown>;
}

export interface ChartsModelRequest {
  instructions: string;
  items: ChartsModelItem[];
  tools: ChartsToolSpec[];
  maxOutputTokens: number;
  signal: AbortSignal;
  /**
   * Identificador ESTÁVEL da conversa (o provedor OpenCode Go exige um ID de sessão por conversa). Opcional; os
   * provedores que não precisam dele ignoram-no. O provedor nunca o envia em claro (deriva um UUID com hash).
   */
  sessionKey?: string;
  /** Contexto do pedido para provedores de agente (gmj-aion): identidade autenticada e estado do rascunho. */
  context?: ChartsModelContext;
}

/** Contexto autorizado do pedido (nunca contém credenciais; o utilizador segue opaco para o provedor). */
export interface ChartsModelContext {
  conversationId: string;
  operator: string;
  /** ID interno do utilizador autenticado (o provedor deriva um identificador opaco). */
  userId: string;
  draftRevision: number;
  draft: unknown;
  /** Rótulos das variáveis selecionadas (mínimo necessário para a proposta). */
  selections: unknown;
  /** Identidade estável da mensagem lógica: igual em todas as voltas do mesmo pedido do utilizador. */
  turnId?: string;
  /** Ordinal da volta dentro da mensagem (1-based). */
  round?: number;
  /** Tetos efetivos da mensagem/instalação comunicados ao adaptador (informativos; execução é local). */
  turnLimits?: AionChartsTurnLimits;
}

export interface ChartsModelProvider {
  readonly name: 'lab' | 'gmj-aion' | 'openai' | 'openai-sim' | 'opencode-go' | 'opencode-go-sim' | 'test';
  readonly model: string | null;
  /** Provedor pago: custo desconhecido interrompe a conversa. */
  readonly paid: boolean;
  complete(request: ChartsModelRequest): Promise<ChartsModelTurn>;
  /**
   * Tamanho do pedido e PIOR custo possível da chamada (entrada estimada por excesso + `maxOutputTokens` inteiro),
   * usado para reservar orçamento ANTES de chamar. `worstCaseUsd: null` ⇒ preço desconhecido.
   */
  estimate?(request: Omit<ChartsModelRequest, 'signal'>): { requestBytes: number; worstCaseUsd: number | null };
}

/** Erro do provedor SEM conteúdo da resposta nem segredos (só a causa). */
export class ChartsProviderError extends Error {
  constructor(
    message: string,
    /** `BLOCKED` = recusa que não se repete (chave, permissão, cota, cobrança, modelo): o serviço suspende o AION. */
    readonly code: 'UNREACHABLE' | 'HTTP' | 'INCOMPLETE' | 'FORMAT' | 'ABORTED' | 'DISABLED' | 'BLOCKED' = 'FORMAT',
    /** Causa segura e curta (código do worker/HTTP/timeout) para diferenciar mensagens sem expor detalhes crus. */
    readonly detail?: string,
  ) {
    super(message);
    this.name = 'ChartsProviderError';
  }
}
