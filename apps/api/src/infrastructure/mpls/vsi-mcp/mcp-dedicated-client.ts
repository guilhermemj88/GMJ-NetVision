import { readFile } from 'node:fs/promises';

/**
 * Cliente do MCP VSI DEDICADO (127.0.0.1:3343) usado pela API como INTERMEDIARIA do fluxo da Web.
 *
 * Esta classe NAO executa ferramenta, nao abre SSH e nao importa o motor: so fala o protocolo MCP (JSON-RPC por HTTP) com o
 * servico dedicado, que autentica o cliente por token, aplica allowlist/F1A/concorrencia e repassa a `POST /api/vsi-mcp/tools/:tool`
 * como `svc-mcp-vsi`. O token do cliente vem de um ARQUIVO (credencial do systemd entregue so a este processo) e nunca e
 * registrado, devolvido ou enviado ao navegador. Falha do dedicado => erro explicito; NUNCA ha execucao direta como alternativa.
 */

export type McpUnavailableCode = 'MCP_NOT_CONFIGURED' | 'MCP_UNREACHABLE' | 'MCP_TIMEOUT' | 'MCP_AUTH_FAILED' | 'MCP_BAD_RESPONSE';

export class McpUnavailableError extends Error {
  constructor(
    readonly code: McpUnavailableCode,
    message: string,
  ) {
    super(message);
    this.name = 'McpUnavailableError';
  }
}

/** Resultado de uma chamada de ferramenta, exatamente como o dedicado a devolve. */
export type McpCallResult =
  /** A API respondeu (qualquer status) ao dedicado: `body` e o envelope da ferramenta ou `{message, code}` de recusa. */
  | { kind: 'FORWARDED'; httpStatus: number; ok: boolean; body: unknown }
  /** O proprio dedicado recusou antes de chamar a API (escopo, concorrencia, papel). */
  | { kind: 'MCP_REFUSED'; code: string; message: string }
  /** O dedicado nao conseguiu concluir junto a API (prazo, cancelamento, indisponibilidade). */
  | { kind: 'MCP_TRANSPORT'; code: 'API_TIMEOUT' | 'CANCELLED' | 'API_UNAVAILABLE'; message: string }
  /** Entrada recusada pela validacao do MCP (schema). */
  | { kind: 'MCP_INVALID'; message: string };

export interface McpDedicatedClientOptions {
  /** Ex.: `http://127.0.0.1:3343` — so loopback. */
  baseUrl: string | undefined;
  /** Arquivo com o token do cliente (credencial do systemd). */
  tokenFile: string | undefined;
  fetchImpl?: typeof fetch;
  /** Prazo da chamada de ferramenta (padrao 100 s; o dedicado tem o proprio). */
  callTimeoutMs?: number;
}

const LOOPBACK = new Set(['127.0.0.1', 'localhost', '[::1]', '::1']);

export function loopbackBaseUrl(raw: string | undefined): string | null {
  if (!raw) return null;
  try {
    const url = new URL(raw);
    if (url.protocol !== 'http:' || !LOOPBACK.has(url.hostname) || url.username || url.password || (url.pathname !== '/' && url.pathname !== '')) return null;
    return `${url.protocol}//${url.host}`;
  } catch {
    return null;
  }
}

export class McpDedicatedClient {
  private readonly base: string | null;
  private readonly fetchImpl: typeof fetch;
  private readonly callTimeoutMs: number;
  constructor(private readonly options: McpDedicatedClientOptions) {
    this.base = loopbackBaseUrl(options.baseUrl);
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.callTimeoutMs = options.callTimeoutMs ?? 100_000;
  }

  /** Endereco e arquivo de token configurados (sem ler o token). */
  get configured(): boolean {
    return this.base !== null && Boolean(this.options.tokenFile);
  }

  private async token(): Promise<string> {
    if (!this.options.tokenFile) throw new McpUnavailableError('MCP_NOT_CONFIGURED', 'Token do cliente MCP nao configurado.');
    try {
      const value = (await readFile(this.options.tokenFile, 'utf8')).trim();
      if (value.length < 8) throw new Error('curto');
      return value;
    } catch {
      throw new McpUnavailableError('MCP_NOT_CONFIGURED', 'Token do cliente MCP ilegivel ou vazio.');
    }
  }

  /** O servico dedicado responde em /health (rota aberta; nao prova autenticacao). */
  async health(signal?: AbortSignal): Promise<boolean> {
    if (!this.base) return false;
    try {
      const response = await this.fetchImpl(`${this.base}/health`, { signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(2_000)]) : AbortSignal.timeout(2_000) });
      const body = (await response.json().catch(() => null)) as { status?: unknown; service?: unknown } | null;
      return response.ok && body?.status === 'ok' && typeof body.service === 'string' && body.service.includes('mcp-vsi');
    } catch {
      return false;
    }
  }

  /**
   * Chama uma ferramenta pelo socket do dedicado. `correlationId` viaja no cabecalho `x-correlation-id` ate a API (auditoria).
   * `signal` abortado derruba a conexao: o dedicado cancela a chamada a API, que derruba a sessao SSH.
   */
  async callTool(tool: string, args: unknown, options: { correlationId?: string; signal?: AbortSignal } = {}): Promise<McpCallResult> {
    if (!this.base) throw new McpUnavailableError('MCP_NOT_CONFIGURED', 'Endereco do MCP dedicado ausente ou fora do loopback.');
    const token = await this.token();
    const headers: Record<string, string> = {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      authorization: `Bearer ${token}`,
    };
    if (options.correlationId) headers['x-correlation-id'] = options.correlationId;
    const timeout = AbortSignal.timeout(this.callTimeoutMs);
    let response: Response;
    let raw: string;
    try {
      response = await this.fetchImpl(`${this.base}/mcp`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: tool, arguments: args } }),
        signal: options.signal ? AbortSignal.any([options.signal, timeout]) : timeout,
      });
      raw = await response.text();
    } catch (error) {
      const name = (error as { name?: string } | null)?.name;
      // Sinal do chamador abortado: cancelamento do operador ou prazo da execucao (o dedicado ja derrubou a chamada a API).
      if (options.signal?.aborted) {
        const reason = options.signal.reason as { name?: string } | undefined;
        return reason?.name === 'TimeoutError'
          ? { kind: 'MCP_TRANSPORT', code: 'API_TIMEOUT', message: 'Prazo da execucao esgotado.' }
          : { kind: 'MCP_TRANSPORT', code: 'CANCELLED', message: 'Chamada cancelada pelo operador.' };
      }
      if (name === 'TimeoutError') throw new McpUnavailableError('MCP_TIMEOUT', 'O MCP dedicado nao respondeu no prazo.');
      throw new McpUnavailableError('MCP_UNREACHABLE', 'MCP dedicado inacessivel em 127.0.0.1.');
    }
    if (response.status === 401) throw new McpUnavailableError('MCP_AUTH_FAILED', 'O MCP dedicado recusou o token do cliente.');
    if (!response.ok) throw new McpUnavailableError('MCP_BAD_RESPONSE', `O MCP dedicado respondeu HTTP ${response.status}.`);

    const data = /^data: (.*)$/m.exec(raw)?.[1] ?? raw;
    let rpc: { result?: { isError?: boolean; content?: Array<{ type?: string; text?: string }> }; error?: { message?: string } } | null = null;
    try {
      rpc = JSON.parse(data);
    } catch {
      throw new McpUnavailableError('MCP_BAD_RESPONSE', 'Resposta do MCP dedicado ilegivel.');
    }
    if (rpc?.error) return { kind: 'MCP_INVALID', message: String(rpc.error.message ?? 'Chamada recusada pelo MCP').slice(0, 300) };
    const text = rpc?.result?.content?.[0]?.text;
    if (typeof text !== 'string') throw new McpUnavailableError('MCP_BAD_RESPONSE', 'Resposta do MCP dedicado sem conteudo.');
    if (rpc?.result?.isError === true) return { kind: 'MCP_INVALID', message: text.slice(0, 300) };
    let payload: { status?: unknown; ok?: unknown; body?: unknown; code?: unknown; message?: unknown } | null;
    try {
      payload = JSON.parse(text);
    } catch {
      throw new McpUnavailableError('MCP_BAD_RESPONSE', 'Conteudo do MCP dedicado nao e JSON.');
    }
    if (!payload || typeof payload !== 'object') throw new McpUnavailableError('MCP_BAD_RESPONSE', 'Conteudo do MCP dedicado invalido.');
    // Recusa do proprio dedicado: {status:"ERROR", code, message}.
    if (payload.status === 'ERROR' && typeof payload.code === 'string')
      return { kind: 'MCP_REFUSED', code: payload.code, message: String(payload.message ?? payload.code).slice(0, 300) };
    // API nao respondeu ao dedicado: {status:0, ok:false, body:{status:"ERROR", code:API_*|CANCELLED}}.
    if (payload.status === 0) {
      const inner = (payload.body ?? {}) as { code?: unknown; message?: unknown };
      const code = inner.code === 'API_TIMEOUT' || inner.code === 'CANCELLED' ? inner.code : 'API_UNAVAILABLE';
      return { kind: 'MCP_TRANSPORT', code, message: String(inner.message ?? code).slice(0, 300) };
    }
    if (typeof payload.status !== 'number') throw new McpUnavailableError('MCP_BAD_RESPONSE', 'Formato de resposta do MCP dedicado inesperado.');
    return { kind: 'FORWARDED', httpStatus: payload.status, ok: payload.ok === true, body: payload.body };
  }
}
