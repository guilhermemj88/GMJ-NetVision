import { afterEach, describe, expect, it, vi } from 'vitest';
import * as client from './charts-aion-api';

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

afterEach(() => vi.unstubAllGlobals());

describe('cliente do AION GRÁFICOS', () => {
  it('não expõe nenhuma operação de gravação de dashboards', () => {
    expect(Object.keys(client).sort()).toEqual(['AionChartsApiError', 'createAionChartsConversation', 'deleteAionChartsConversation', 'describeAionError', 'fetchAionChartsStatus', 'sendAionChartsMessage']);
  });

  it('envia o texto e o rascunho; erros trazem código, mensagem e problemas', async () => {
    const fetchMock = vi.fn(async () => json(400, { code: 'AION_CHARTS_INVALID_DRAFT', message: 'O rascunho enviado não é um dashboard válido.', issues: [{ path: '$.panels', message: 'x' }, { bad: 1 }] }));
    vi.stubGlobal('fetch', fetchMock);
    const error = await client.sendAionChartsMessage('abc', 'Troca o período', { title: 'x' } as never).catch((caught: unknown) => caught);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toContain('/api/charts/v1/aion/conversations/abc/messages');
    expect(init.credentials).toBe('include');
    expect(JSON.parse(String(init.body))).toEqual({ text: 'Troca o período', draft: { title: 'x' } });
    expect(error).toBeInstanceOf(client.AionChartsApiError);
    expect((error as client.AionChartsApiError).issues).toEqual([{ path: '$.panels', message: 'x' }]);
    expect(client.describeAionError(error)).toBe('O rascunho enviado não é um dashboard válido.');
  });

  it('encaminha o AbortSignal (cancelamento) e propaga AbortError sem o transformar em erro de rede', async () => {
    const controller = new AbortController();
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      expect(init?.signal).toBe(controller.signal);
      return json(200, { conversation: { id: 'c' }, usage: { inputTokens: 0, outputTokens: 0, costUsd: null, rounds: 1, toolCalls: 0 } });
    });
    vi.stubGlobal('fetch', fetchMock);
    await client.sendAionChartsMessage('c', 'olá', null, controller.signal);
    await client.createAionChartsConversation(null, controller.signal);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    vi.stubGlobal('fetch', vi.fn(async () => { throw Object.assign(new Error('aborted'), { name: 'AbortError' }); }));
    await expect(client.sendAionChartsMessage('c', 'olá', null, controller.signal)).rejects.toMatchObject({ name: 'AbortError' });
  });

  it('mensagens legíveis para conversa expirada, sessão, timeout do proxy e rede', async () => {
    expect(client.describeAionError(new client.AionChartsApiError(404, 'AION_CHARTS_NOT_FOUND', 'x'))).toContain('expirou');
    expect(client.describeAionError(new client.AionChartsApiError(401, null, 'x'))).toContain('Sessão expirada');
    expect(client.describeAionError(new client.AionChartsApiError(504, null, 'API 504'))).toContain('900 s');
    expect(client.describeAionError(new client.AionChartsApiError(502, null, 'API 502'))).toContain('adaptador AION');
    expect(client.describeAionError(new client.AionChartsApiError(504, 'AION_CHARTS_TIMEOUT', 'O modelo não respondeu a tempo (300 s por chamada).'))).toContain('300 s');
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('down'); }));
    await expect(client.fetchAionChartsStatus()).rejects.toMatchObject({ status: 0, code: 'NETWORK' });
  });
});
