import { afterEach, describe, expect, it, vi } from 'vitest';
import { ChartsApiError, describeChartsError, fetchChartCatalog, fetchChartVariables, queryCharts } from './charts-api';

const fetchMock = vi.fn();
vi.stubGlobal('fetch', fetchMock);

afterEach(() => fetchMock.mockReset());

const reply = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

describe('charts-api', () => {
  it('usa somente as rotas /api/charts/v1, com sessão e sem cache', async () => {
    fetchMock.mockResolvedValueOnce(reply(200, { metrics: [] }));
    await fetchChartCatalog();
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toMatch(/\/api\/charts\/v1\/catalog$/);
    expect(init).toMatchObject({ credentials: 'include', cache: 'no-store' });
  });

  it('envia a consulta como JSON por POST', async () => {
    fetchMock.mockResolvedValueOnce(reply(200, { results: [] }));
    await queryCharts({ from: 1, to: 2, queries: [{ refId: 'A', metric: 'interface.traffic.rx_bps', target: { interfaceId: 'if1' } }] });
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toMatch(/\/api\/charts\/v1\/query$/);
    expect(init.method).toBe('POST');
    expect((init.headers as Headers).get('Content-Type')).toBe('application/json');
    expect(JSON.parse(init.body as string).queries[0].target).toEqual({ interfaceId: 'if1' });
  });

  it('monta os parâmetros das variáveis com limites', async () => {
    fetchMock.mockResolvedValueOnce(reply(200, { options: [] }));
    await fetchChartVariables('interfaces', { q: `  ${'x'.repeat(100)} `, deviceId: Array.from({ length: 25 }, (_, index) => `d${index}`), ids: ['if1', ' if2 '] });
    const url = new URL(fetchMock.mock.calls[0]![0] as string, 'http://local');
    expect(url.pathname).toBe('/api/charts/v1/variables/interfaces');
    expect(url.searchParams.get('q')).toHaveLength(64);
    expect(url.searchParams.get('deviceId')!.split(',')).toHaveLength(20);
    expect(url.searchParams.get('ids')).toBe('if1,if2');
    expect(url.searchParams.get('limit')).toBe('200');
  });

  it.each([
    [401, 'Sessão expirada'],
    [403, 'Sem permissão'],
    [409, 'Operadora fora do escopo'],
    [503, 'Serviço indisponível'],
    [400, 'Consulta recusada'],
  ])('traduz HTTP %i para o operador', async (status, title) => {
    fetchMock.mockResolvedValueOnce(reply(status, { code: 'X', message: 'detalhe do servidor' }));
    const error = await fetchChartCatalog().catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(ChartsApiError);
    expect((error as ChartsApiError).status).toBe(status);
    expect(describeChartsError(error).title).toBe(title);
  });

  it('erro de rede vira ChartsApiError sem detalhes internos; abort é repassado', async () => {
    fetchMock.mockRejectedValueOnce(new TypeError('Failed to fetch http://10.0.0.1:3333'));
    const error = await fetchChartCatalog().catch((caught: unknown) => caught);
    expect(describeChartsError(error)).toMatchObject({ title: 'Sem conexão' });
    expect(JSON.stringify(describeChartsError(error))).not.toContain('10.0.0.1');

    const abort = Object.assign(new Error('aborted'), { name: 'AbortError' });
    fetchMock.mockRejectedValueOnce(abort);
    await expect(fetchChartCatalog()).rejects.toBe(abort);
  });

  it('resposta sem JSON não quebra o tratamento', async () => {
    fetchMock.mockResolvedValueOnce(new Response('<html>Bad Gateway</html>', { status: 502 }));
    const error = (await fetchChartCatalog().catch((caught: unknown) => caught)) as ChartsApiError;
    expect(error.status).toBe(502);
    expect(error.message).toBe('API 502');
  });
});
