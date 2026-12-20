import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  SnmpCollectionApiError,
  assignSnmpCollectionInterfaces,
  buildSnmpCollectionInterfaceQuery,
  getSnmpCollectionSettings,
  listSnmpCollectionInterfaces,
  updateSnmpCollectionDevice,
  updateSnmpCollectionSettings,
} from './snmp-collection-api';
import {
  cadenceSelectValue,
  formatCadenceSeconds,
  formatSampleAge,
  observedCadenceWarning,
  parseCadenceSelectValue,
  snmpCollectionSourceLabel,
} from './snmp-collection-format';

const fetchMock = vi.fn();
vi.stubGlobal('fetch', fetchMock);

afterEach(() => fetchMock.mockReset());

const reply = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

describe('snmp-collection-api — somente rotas /api/snmp/collection, com sessão e sem cache', () => {
  it('lê a configuração com credenciais e no-store', async () => {
    fetchMock.mockResolvedValueOnce(reply(200, { operator: 'IMPLANTAR', enabled: false }));
    await getSnmpCollectionSettings();
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toMatch(/\/api\/snmp\/collection\/settings$/);
    expect(init).toMatchObject({ credentials: 'include', cache: 'no-store' });
  });

  it('envia o perfil global por PUT em JSON (null remove o override)', async () => {
    fetchMock.mockResolvedValueOnce(reply(200, {}));
    await updateSnmpCollectionSettings(60);
    let [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toMatch(/\/api\/snmp\/collection\/settings$/);
    expect(init.method).toBe('PUT');
    expect(JSON.parse(init.body as string)).toEqual({ cadenceSeconds: 60 });

    fetchMock.mockResolvedValueOnce(reply(200, {}));
    await updateSnmpCollectionSettings(null);
    [url, init] = fetchMock.mock.calls[1]!;
    expect(JSON.parse(init.body as string)).toEqual({ cadenceSeconds: null });
  });

  it('monta a query da listagem omitindo filtros vazios e mantendo paginação', () => {
    expect(buildSnmpCollectionInterfaceQuery({ limit: 25, offset: 50 })).toBe('limit=25&offset=50');
    const query = buildSnmpCollectionInterfaceQuery({
      q: ' TUDDO ',
      deviceId: 'dev-1',
      cadenceSeconds: 60,
      scope: 'SELECTIVE',
      family: 'Eth-Trunk',
      limit: 25,
      offset: 0,
    });
    const params = new URLSearchParams(query);
    expect(params.get('q')).toBe('TUDDO');
    expect(params.get('deviceId')).toBe('dev-1');
    expect(params.get('cadenceSeconds')).toBe('60');
    expect(params.get('scope')).toBe('SELECTIVE');
    expect(params.get('family')).toBe('Eth-Trunk');
    // ALL é o padrão e não vai na URL.
    expect(new URLSearchParams(buildSnmpCollectionInterfaceQuery({ scope: 'ALL', limit: 25, offset: 0 })).get('scope')).toBeNull();
  });

  it('lista interfaces com a query já codificada e envia lote/equipamento por JSON', async () => {
    fetchMock.mockResolvedValueOnce(reply(200, { items: [] }));
    await listSnmpCollectionInterfaces({ q: 'IX BR', scope: 'SELECTIVE', limit: 25, offset: 0 });
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toMatch(/\/api\/snmp\/collection\/interfaces\?/);
    expect(url).toContain('q=IX+BR');
    expect(init).toMatchObject({ credentials: 'include', cache: 'no-store' });

    fetchMock.mockResolvedValueOnce(reply(200, {}));
    await assignSnmpCollectionInterfaces([{ interfaceId: 'if-a', cadenceSeconds: 60, note: 'piloto' }]);
    const [assignUrl, assignInit] = fetchMock.mock.calls[1]!;
    expect(assignUrl).toMatch(/\/api\/snmp\/collection\/assignments$/);
    expect(assignInit.method).toBe('POST');
    expect(JSON.parse(assignInit.body as string)).toEqual({ items: [{ interfaceId: 'if-a', cadenceSeconds: 60, note: 'piloto' }] });

    fetchMock.mockResolvedValueOnce(reply(200, {}));
    await updateSnmpCollectionDevice('dev-1', { cadenceSeconds: 120, note: 'crítico' });
    const [deviceUrl, deviceInit] = fetchMock.mock.calls[2]!;
    expect(deviceUrl).toMatch(/\/api\/snmp\/collection\/devices\/dev-1$/);
    expect(deviceInit.method).toBe('PUT');
    expect(JSON.parse(deviceInit.body as string)).toEqual({ cadenceSeconds: 120, note: 'crítico' });
  });

  it('propaga status/código/mensagem e detalhes (issues/load) sem vazar detalhes internos', async () => {
    fetchMock.mockResolvedValueOnce(
      reply(409, {
        code: 'SNMP_COLLECTION_BUDGET_EXCEEDED',
        message: 'O plano consumiria 3 req/s SNMP; o orçamento é 2 req/s.',
        load: { requestsPerSecond: 3 },
        limits: { maxRequestsPerSecond: 2 },
      }),
    );
    const error = await assignSnmpCollectionInterfaces([{ interfaceId: 'if-a', cadenceSeconds: 60 }]).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(SnmpCollectionApiError);
    expect(error).toMatchObject({ status: 409, code: 'SNMP_COLLECTION_BUDGET_EXCEEDED' });
    expect((error as SnmpCollectionApiError).extra.load).toEqual({ requestsPerSecond: 3 });

    fetchMock.mockResolvedValueOnce(reply(400, { code: 'SNMP_COLLECTION_REQUEST_INVALID', message: 'Pedido inválido', issues: [{ path: 'items.0.cadenceSeconds', message: 'Abaixo do mínimo permitido.' }] }));
    const invalid = await updateSnmpCollectionSettings(10).catch((caught: unknown) => caught);
    expect(invalid).toMatchObject({ status: 400, code: 'SNMP_COLLECTION_REQUEST_INVALID' });
    expect((invalid as SnmpCollectionApiError).extra.issues).toHaveLength(1);
  });

  it('erro de rede vira SnmpCollectionApiError sem detalhes internos; abort é repassado', async () => {
    fetchMock.mockRejectedValueOnce(new TypeError('Failed to fetch http://10.0.0.1:3333'));
    const error = await getSnmpCollectionSettings().catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(SnmpCollectionApiError);
    expect((error as SnmpCollectionApiError).status).toBe(0);
    expect((error as SnmpCollectionApiError).message).toBe('Não foi possível contatar a API.');

    const abort = Object.assign(new Error('aborted'), { name: 'AbortError' });
    fetchMock.mockRejectedValueOnce(abort);
    await expect(getSnmpCollectionSettings(new AbortController().signal)).rejects.toBe(abort);
  });
});

describe('snmp-collection-format — rótulos e selectores', () => {
  it('formata cadências e origem com indisponibilidade explícita', () => {
    expect(formatCadenceSeconds(60)).toBe('60 s');
    expect(formatCadenceSeconds(null)).toBe('—');
    expect(snmpCollectionSourceLabel('INTERFACE')).toBe('Interface');
    expect(snmpCollectionSourceLabel('DEVICE')).toBe('Equipamento');
    expect(snmpCollectionSourceLabel('GLOBAL')).toBe('Global');
    expect(snmpCollectionSourceLabel('DEFAULT')).toBe('Padrão');
  });

  it('converte valores do select (vazio = herdar)', () => {
    expect(parseCadenceSelectValue('')).toBeNull();
    expect(parseCadenceSelectValue('60')).toBe(60);
    expect(parseCadenceSelectValue('abc')).toBeNull();
    expect(cadenceSelectValue(120)).toBe('120');
    expect(cadenceSelectValue(null)).toBe('');
  });

  it('mostra a idade da amostra e alerta quando o observado supera o configurado', () => {
    const now = Date.UTC(2026, 11, 20, 12, 0, 0);
    expect(formatSampleAge(null, now)).toBe('sem amostra');
    expect(formatSampleAge(new Date(now - 30_000).toISOString(), now)).toBe('agora');
    expect(formatSampleAge(new Date(now - 5 * 60_000).toISOString(), now)).toBe('5 min atrás');
    expect(formatSampleAge(new Date(now - 3 * 3_600_000).toISOString(), now)).toBe('3 h atrás');
    expect(formatSampleAge(new Date(now - 2 * 86_400_000).toISOString(), now)).toBe('2 d atrás');
    expect(observedCadenceWarning(60, 61)).toBeNull();
    expect(observedCadenceWarning(60, 180)).toContain('observado 180 s');
    expect(observedCadenceWarning(60, null)).toBeNull();
  });
});
