import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { VsiMcpWebEnvelope } from '@gmj/shared';
import { McpDedicatedClient, McpUnavailableError, loopbackBaseUrl, type McpCallResult } from './infrastructure/mpls/vsi-mcp/mcp-dedicated-client';
import { classifyMcpResult } from './infrastructure/mpls/vsi-mcp/web-policy';

const env = (over: Partial<VsiMcpWebEnvelope> = {}): VsiMcpWebEnvelope => ({
  tool: 'diagnose_vsi', status: 'OK', generatedAt: '2026-11-23T20:00:00Z', hostId: 'h', vsiName: 'X', data: {},
  evidence: [{ id: 'e1', source: 'LIVE_SSH', hostId: 'h', hostName: 'PE', collectedAt: '2026-11-23T20:00:00Z', observedAt: null, command: 'display version', sha256: 'a'.repeat(64), bytes: 10, complete: true, excerpt: null }],
  skipped: [], warnings: [], errors: [], collectionIssues: [], ...over,
});

describe('classificacao do resultado devolvido pelo MCP dedicado', () => {
  const ctx = { live: true, commandsSent: 0, cancelled: false } as const;
  it.each([
    ['recusa do dedicado: F1A', { kind: 'MCP_REFUSED', code: 'HOST_DENIED', message: 'x' }, 'HOST_DENIED'],
    ['recusa do dedicado: fora da allowlist (S6750)', { kind: 'MCP_REFUSED', code: 'HOST_NOT_ALLOWED', message: 'x' }, 'HOST_NOT_AUTHORIZED'],
    ['recusa do dedicado: limite de concorrencia', { kind: 'MCP_REFUSED', code: 'BUSY', message: 'x' }, 'BUSY'],
    ['recusa do dedicado: vaga retida apos cancelamento', { kind: 'MCP_REFUSED', code: 'PREVIOUS_MAY_BE_ACTIVE', message: 'x' }, 'BUSY'],
    ['recusa do dedicado: papel da conta', { kind: 'MCP_REFUSED', code: 'MCP_ROLE_NOT_ALLOWED', message: 'x' }, 'EXECUTOR_UNAVAILABLE'],
    ['recusa do dedicado: falha interna', { kind: 'MCP_REFUSED', code: 'INTERNAL_ERROR', message: 'x' }, 'ERROR'],
    ['dedicado nao alcanca a API', { kind: 'MCP_TRANSPORT', code: 'API_UNAVAILABLE', message: 'x' }, 'MCP_UNAVAILABLE'],
    ['prazo da API no dedicado', { kind: 'MCP_TRANSPORT', code: 'API_TIMEOUT', message: 'x' }, 'TIMEOUT'],
    ['cancelado no dedicado', { kind: 'MCP_TRANSPORT', code: 'CANCELLED', message: 'x' }, 'CANCELLED'],
    ['schema recusado no dedicado', { kind: 'MCP_INVALID', message: 'campo invalido' }, 'INVALID_REQUEST'],
    ['API respondeu 423 (aprovacao ja usada)', { kind: 'FORWARDED', httpStatus: 423, ok: false, body: { code: 'APPROVAL_REQUIRED', message: 'Aprovacao ja utilizada' } }, 'APPROVAL_USED'],
    ['API respondeu 403 HOST_DENIED', { kind: 'FORWARDED', httpStatus: 403, ok: false, body: { code: 'HOST_DENIED', message: 'x' } }, 'HOST_DENIED'],
    ['API respondeu 403 EXECUTOR_NOT_ALLOWED', { kind: 'FORWARDED', httpStatus: 403, ok: false, body: { code: 'EXECUTOR_NOT_ALLOWED', message: 'x' } }, 'EXECUTOR_UNAVAILABLE'],
    ['API respondeu 200 com envelope OK', { kind: 'FORWARDED', httpStatus: 200, ok: true, body: env() }, 'COMPLETED'],
    ['API respondeu 200 mas corpo sem envelope', { kind: 'FORWARDED', httpStatus: 200, ok: true, body: { qualquer: 1 } }, 'ERROR'],
  ] as Array<[string, McpCallResult, string]>)('%s => %s', (_n, result, outcome) => {
    expect(classifyMcpResult(result, ctx).outcome).toBe(outcome);
  });

  it('cancelado vence qualquer resultado; envelope so acompanha FORWARDED ok', () => {
    expect(classifyMcpResult({ kind: 'FORWARDED', httpStatus: 200, ok: true, body: env() }, { ...ctx, cancelled: true }).outcome).toBe('CANCELLED');
    expect(classifyMcpResult({ kind: 'FORWARDED', httpStatus: 200, ok: true, body: env() }, ctx).envelope).not.toBeNull();
    expect(classifyMcpResult({ kind: 'MCP_REFUSED', code: 'BUSY', message: 'x' }, ctx).envelope).toBeNull();
  });
});

describe('cliente do MCP dedicado (so protocolo; nunca executa nada)', () => {
  it('so aceita endereco em loopback, sem credenciais embutidas', () => {
    expect(loopbackBaseUrl('http://127.0.0.1:3343')).toBe('http://127.0.0.1:3343');
    expect(loopbackBaseUrl('http://localhost:3343/')).toBe('http://localhost:3343');
    for (const bad of ['http://10.0.0.5:3343', 'https://127.0.0.1:3343', 'http://user:pw@127.0.0.1:3343', 'http://127.0.0.1:3343/mcp', 'ftp://127.0.0.1', 'lixo', undefined])
      expect(loopbackBaseUrl(bad), String(bad)).toBeNull();
  });

  const reply = (text: unknown, init: { status?: number; sse?: boolean } = {}): typeof fetch =>
    (async () => {
      const body = JSON.stringify({ jsonrpc: '2.0', id: 1, result: { content: [{ type: 'text', text: typeof text === 'string' ? text : JSON.stringify(text) }] } });
      return new Response(init.sse ? `event: message\ndata: ${body}\n\n` : body, { status: init.status ?? 200 });
    }) as unknown as typeof fetch;
  const withToken = (fetchImpl: typeof fetch) => {
    const file = join(mkdtempSync(join(tmpdir(), 'mcp-cli-')), 'tok');
    writeFileSync(file, 'Sint3tico-Token-Cliente-0001\n');
    return new McpDedicatedClient({ baseUrl: 'http://127.0.0.1:3343', tokenFile: file, fetchImpl });
  };

  it('interpreta as formas de resposta do dedicado (JSON e SSE) e envia token/correlacao somente nos cabecalhos', async () => {
    const seen: Array<{ url: string; headers: Record<string, string>; body: string }> = [];
    const capturing = (inner: typeof fetch): typeof fetch =>
      (async (url: string, init: RequestInit) => {
        seen.push({ url, headers: init.headers as Record<string, string>, body: String(init.body) });
        return inner(url, init);
      }) as unknown as typeof fetch;
    const ok = await withToken(capturing(reply({ status: 200, ok: true, body: { tool: 'x' } }, { sse: true }))).callTool('list_vsi', { hostId: 'h' }, { correlationId: 'web-abc-12345678' });
    expect(ok).toEqual({ kind: 'FORWARDED', httpStatus: 200, ok: true, body: { tool: 'x' } });
    expect(seen[0]!.url).toBe('http://127.0.0.1:3343/mcp');
    expect(seen[0]!.headers.authorization).toBe('Bearer Sint3tico-Token-Cliente-0001');
    expect(seen[0]!.headers['x-correlation-id']).toBe('web-abc-12345678');
    expect(seen[0]!.body).not.toContain('Sint3tico');
    expect(await withToken(reply({ status: 'ERROR', code: 'HOST_DENIED', message: 'excluido' })).callTool('t', {})).toEqual({ kind: 'MCP_REFUSED', code: 'HOST_DENIED', message: 'excluido' });
    expect(await withToken(reply({ status: 0, ok: false, body: { status: 'ERROR', code: 'API_TIMEOUT', message: 'm' } })).callTool('t', {})).toMatchObject({ kind: 'MCP_TRANSPORT', code: 'API_TIMEOUT' });
    expect(await withToken(reply({ status: 0, ok: false, body: { status: 'ERROR', code: 'QUALQUER', message: 'm' } })).callTool('t', {})).toMatchObject({ kind: 'MCP_TRANSPORT', code: 'API_UNAVAILABLE' });
  });

  it.each([
    ['401 do dedicado (token recusado)', (async () => new Response('{}', { status: 401 })) as unknown as typeof fetch, 'MCP_AUTH_FAILED'],
    ['HTTP 500', (async () => new Response('x', { status: 500 })) as unknown as typeof fetch, 'MCP_BAD_RESPONSE'],
    ['corpo nao JSON', (async () => new Response('<html>', { status: 200 })) as unknown as typeof fetch, 'MCP_BAD_RESPONSE'],
    ['conteudo nao JSON', reply('texto livre'), 'MCP_BAD_RESPONSE'],
    ['porta fechada', (async () => { throw Object.assign(new Error('ECONNREFUSED'), { name: 'TypeError' }); }) as unknown as typeof fetch, 'MCP_UNREACHABLE'],
  ])('falha explicita (%s) => McpUnavailableError %s', async (_n, fetchImpl, code) => {
    await expect(withToken(fetchImpl).callTool('t', {})).rejects.toMatchObject({ name: 'McpUnavailableError', code });
  });

  it('sem endereco ou sem arquivo de token => erro explicito de configuracao', async () => {
    await expect(new McpDedicatedClient({ baseUrl: undefined, tokenFile: '/x' }).callTool('t', {})).rejects.toBeInstanceOf(McpUnavailableError);
    const c = new McpDedicatedClient({ baseUrl: 'http://127.0.0.1:3343', tokenFile: '/nao/existe/token' });
    expect(c.configured).toBe(true);
    await expect(c.callTool('t', {})).rejects.toMatchObject({ code: 'MCP_NOT_CONFIGURED' });
    expect(new McpDedicatedClient({ baseUrl: 'http://10.0.0.1:3343', tokenFile: '/x' }).configured).toBe(false);
  });

  it('sinal abortado: cancelamento do operador vs prazo da execucao', async () => {
    const hang = (async (_u: string, init: RequestInit) =>
      new Promise((_r, reject) => {
        const fail = () => reject(Object.assign(new Error('abort'), { name: 'AbortError' }));
        if (init.signal!.aborted) return fail(); // como o fetch real: sinal ja abortado rejeita na hora
        init.signal!.addEventListener('abort', fail, { once: true });
      })) as unknown as typeof fetch;
    const c = withToken(hang);
    const ctl = new AbortController();
    const p = c.callTool('t', {}, { signal: ctl.signal });
    ctl.abort('OPERATOR_CANCELLED');
    expect(await p).toMatchObject({ kind: 'MCP_TRANSPORT', code: 'CANCELLED' });
    expect(await c.callTool('t', {}, { signal: AbortSignal.timeout(20) })).toMatchObject({ kind: 'MCP_TRANSPORT', code: 'API_TIMEOUT' });
  });
});
