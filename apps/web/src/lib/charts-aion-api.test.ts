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

  it('mensagens legíveis para conversa expirada, sessão e rede', async () => {
    expect(client.describeAionError(new client.AionChartsApiError(404, 'AION_CHARTS_NOT_FOUND', 'x'))).toContain('expirou');
    expect(client.describeAionError(new client.AionChartsApiError(401, null, 'x'))).toContain('Sessão expirada');
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('down'); }));
    await expect(client.fetchAionChartsStatus()).rejects.toMatchObject({ status: 0, code: 'NETWORK' });
  });
});
