/**
 * Testes do modulo de ferramentas de engenharia (o que roda em producao).
 *
 * O modulo recebe apenas `get(route, timeoutMs)`: aqui ele e substituido por um
 * roteador em memoria, sem API e sem rede. Cada teste verifica a rota chamada,
 * os argumentos enviados e o contrato devolvido ao cliente MCP.
 */
import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';
import {
  COLLECTION_CACHE_MS,
  ENGINEERING_TOOL_NAMES,
  collectionProbe,
  emptyReasonFor,
  freshnessOf,
  registerEngineeringTools,
} from './engineering-tools.js';

/** Servidor falso: guarda os handlers para chamada direta. */
function fakeServer() {
  const tools = new Map();
  return {
    tools,
    registerTool(name, config, handler) {
      assert.equal(tools.has(name), false, `ferramenta duplicada: ${name}`);
      tools.set(name, { config, handler });
    },
  };
}

/** GET falso que registra chamadas e resolve por rota: exata antes de prefixo. */
function fakeGet(routes) {
  const calls = [];
  const get = async (route, timeoutMs) => {
    calls.push({ route, timeoutMs });
    const exact = routes.find(([pattern]) => pattern === route);
    if (exact) return typeof exact[1] === 'function' ? exact[1](route) : exact[1];
    // Prefixo mais longo primeiro: /api/alarms < /api/alarms/history.
    const prefixed = routes
      .filter(([pattern]) => route.startsWith(pattern))
      .sort((a, b) => b[0].length - a[0].length)[0];
    if (prefixed) return typeof prefixed[1] === 'function' ? prefixed[1](route) : prefixed[1];
    return { ok: false, status: 404, body: { message: `Route ${route} not found` } };
  };
  return { get, calls };
}

function build(routes, now = () => Date.parse('2026-10-09T12:00:00.000Z')) {
  const server = fakeServer();
  const { get, calls } = fakeGet(routes);
  // Caches proprios do teste: o modulo usa cache compartilhado em producao.
  registerEngineeringTools(server, get, now, new Map(), { at: 0, value: null });
  const call = async (name, args = {}) => {
    const entry = server.tools.get(name);
    assert.ok(entry, `ferramenta ausente: ${name}`);
    const parsed = entry.config.inputSchema.parse(args);
    const result = await entry.handler(parsed);
    return JSON.parse(result.content[0].text);
  };
  return { server, calls, call };
}

const HEALTH_OK = { ok: true, status: 200, body: { status: 'ok', demoMode: false, snmpPolling: true } };
const HEALTH_STOPPED = { ok: true, status: 200, body: { status: 'ok', demoMode: false, snmpPolling: false } };

function alarm(overrides = {}) {
  return {
    id: 'a1',
    type: 'INTERFACE_CRC',
    severity: 'CRITICAL',
    deviceId: 'dev-1',
    deviceName: 'BHE-01',
    interfaceId: 'if-1',
    interfaceName: '100GE1/0/1',
    interfaceLabel: 'TO-CORE',
    ifIndex: 12,
    startedAt: '2026-10-09T11:40:00.000Z',
    endedAt: null,
    message: 'CRC acima do limite',
    ruleId: 'rule-1',
    metricKey: 'FCS',
    metadata: { direction: 'RX', thresholdSource: 'DEFAULT' },
    ...overrides,
  };
}

describe('registro de ferramentas', () => {
  it('publica as ferramentas de alarme novas e nao duplica nomes', () => {
    const { server } = build([]);
    for (const name of [
      'list_active_alarms',
      'get_alarm',
      'list_alarm_history',
      'list_alert_events',
      'get_alert_summary',
      'list_alarm_rules',
    ]) {
      assert.ok(server.tools.has(name), `faltou ${name}`);
      assert.ok(ENGINEERING_TOOL_NAMES.includes(name), `faltou ${name} em ENGINEERING_TOOL_NAMES`);
    }
    assert.equal(new Set(ENGINEERING_TOOL_NAMES).size, ENGINEERING_TOOL_NAMES.length);
    assert.equal(server.tools.size, ENGINEERING_TOOL_NAMES.length);
  });

  it('todas as ferramentas sao somente leitura', () => {
    const { server } = build([]);
    for (const [, entry] of server.tools) {
      assert.equal(entry.config.annotations.readOnlyHint, true);
      assert.equal(entry.config.annotations.destructiveHint, false);
    }
  });
});

describe('list_active_alarms', () => {
  it('sem filtro consulta /api/alarms sem query e explica lista vazia', async () => {
    const { call, calls } = build([['/health', HEALTH_OK], ['/api/alarms', { ok: true, status: 200, body: [] }]]);

    const body = await call('list_active_alarms');

    assert.equal(calls[0].route, '/api/alarms');
    assert.equal(body.ok, true);
    assert.equal(body.total, 0);
    assert.equal(body.emptyReason, 'NO_EVENTS');
    assert.equal(body.collection.snmpPolling, true);
  });

  it('envia filtros e paginacao para o servidor', async () => {
    const { call, calls } = build([
      ['/health', HEALTH_OK],
      ['/api/alarms', { ok: true, status: 200, body: [alarm(), alarm({ id: 'a2' }), alarm({ id: 'a3' })] }],
    ]);

    const body = await call('list_active_alarms', {
      deviceId: 'dev-1',
      severity: ['CRITICAL', 'MAJOR'],
      type: 'INTERFACE_CRC',
      from: '2026-10-01T00:00:00.000Z',
      limit: 1,
      offset: 1,
    });

    const route = calls[0].route;
    assert.match(route, /^\/api\/alarms\?/);
    assert.match(route, /deviceId=dev-1/);
    assert.match(route, /severity=CRITICAL/);
    assert.match(route, /severity=MAJOR/);
    assert.match(route, /type=INTERFACE_CRC/);
    assert.match(route, /from=2026-10-01/);
    assert.equal(body.total, 3);
    assert.equal(body.returned, 1);
    assert.equal(body.hasMore, true);
    assert.equal(body.offset, 1);
  });

  it('preserva ruleId e metadata (origem da deteccao)', async () => {
    const { call } = build([
      ['/health', HEALTH_OK],
      ['/api/alarms', { ok: true, status: 200, body: [alarm()] }],
    ]);

    const body = await call('list_active_alarms');

    assert.equal(body.alarms[0].ruleId, 'rule-1');
    assert.deepEqual(body.alarms[0].metadata, { direction: 'RX', thresholdSource: 'DEFAULT' });
  });

  it('distingue coleta parada de ausencia de alarmes', async () => {
    const { call } = build([['/health', HEALTH_STOPPED], ['/api/alarms', { ok: true, status: 200, body: [] }]]);

    const body = await call('list_active_alarms');

    assert.equal(body.emptyReason, 'COLLECTION_UNAVAILABLE');
    assert.equal(body.collection.snmpPolling, false);
  });

  it('distingue filtro sem resultado', async () => {
    const { call } = build([['/health', HEALTH_OK], ['/api/alarms', { ok: true, status: 200, body: [] }]]);

    const body = await call('list_active_alarms', { deviceId: 'dev-9' });

    assert.equal(body.emptyReason, 'FILTERED_OUT');
  });

  it('devolve erro explicito quando a consulta falha', async () => {
    const { call } = build([
      ['/health', HEALTH_OK],
      ['/api/alarms', { ok: false, status: 503, body: { message: 'banco indisponivel' } }],
    ]);

    const body = await call('list_active_alarms');

    assert.equal(body.ok, false);
    assert.equal(body.status, 503);
    assert.equal(body.message, 'banco indisponivel');
  });
});

describe('get_alarm', () => {
  it('usa a rota por id quando disponivel', async () => {
    const { call, calls } = build([['/api/alarms/a1', { ok: true, status: 200, body: alarm() }]]);

    const body = await call('get_alarm', { alarmId: 'a1' });

    assert.equal(calls.length, 1);
    assert.equal(body.ok, true);
    assert.equal(body.source, 'by-id');
    assert.equal(body.alarm.id, 'a1');
  });

  it('nao faz varredura quando a API confirma que o alarme nao existe', async () => {
    const { call, calls } = build([
      ['/api/alarms/a9', { ok: false, status: 404, body: { code: 'ALARM_NOT_FOUND', message: 'x' } }],
    ]);

    const body = await call('get_alarm', { alarmId: 'a9' });

    assert.equal(calls.length, 1, 'nao deve varrer quando o 404 e explicito');
    assert.equal(body.ok, false);
    assert.equal(body.code, 'ALARM_NOT_FOUND');
  });

  it('cai para a varredura quando a API nao tem a rota e declara a janela', async () => {
    const { call, calls } = build([
      // API antiga: nao existe GET /api/alarms/:id (404 de rota, sem code).
      ['/api/alarms/a3', { ok: false, status: 404, body: { message: 'Route GET:/api/alarms/a3 not found' } }],
      ['/api/alarms/history', { ok: true, status: 200, body: [alarm({ id: 'a2' }), alarm({ id: 'a3' })] }],
      ['/api/alarms', { ok: true, status: 200, body: [] }],
    ]);

    const body = await call('get_alarm', { alarmId: 'a3' });

    assert.equal(calls.length, 3, 'rota por id, lista de ativos, historico');
    assert.equal(body.ok, true);
    assert.equal(body.source, 'history-window');
    assert.equal(body.windowExamined, 2);
  });

  it('avisa que pode existir mais atras quando nada e encontrado', async () => {
    const { call } = build([
      ['/api/alarms/antigo', { ok: false, status: 404, body: { message: 'Route GET:/api/alarms/antigo not found' } }],
      ['/api/alarms/history', { ok: true, status: 200, body: [] }],
      ['/api/alarms', { ok: true, status: 200, body: [] }],
    ]);

    const body = await call('get_alarm', { alarmId: 'antigo' });

    assert.equal(body.ok, false);
    assert.equal(body.source, 'scan');
    assert.match(body.message, /further back/);
  });
});

describe('list_alarm_history', () => {
  it('repassa resolved, offset e filtros para o servidor', async () => {
    const { call, calls } = build([['/health', HEALTH_OK], ['/api/alarms/history', { ok: true, status: 200, body: [alarm()] }]]);

    const body = await call('list_alarm_history', {
      resolvedOnly: true,
      severity: ['WARNING'],
      deviceId: 'dev-1',
      offset: 50,
      limit: 25,
    });

    const route = calls[0].route;
    assert.match(route, /resolved=true/);
    assert.match(route, /limit=25/);
    assert.match(route, /offset=50/);
    assert.match(route, /severity=WARNING/);
    assert.match(route, /deviceId=dev-1/);
    assert.equal(body.window.appliedOn, 'startedAt');
    assert.equal(body.returned, 1);
  });

  it('default mantem o comportamento anterior', async () => {
    const { call, calls } = build([['/health', HEALTH_OK], ['/api/alarms/history', { ok: true, status: 200, body: [] }]]);

    await call('list_alarm_history');

    assert.match(calls[0].route, /resolved=false/);
    assert.match(calls[0].route, /limit=100/);
    assert.match(calls[0].route, /offset=0/);
  });
});

describe('list_alert_events', () => {
  it('monta tipos e severidades repetidos e o periodo', async () => {
    const { call, calls } = build([
      ['/health', HEALTH_OK],
      [
        '/api/alert-center',
        {
          ok: true,
          status: 200,
          body: {
            items: [{ id: 'x', lastSeenAt: '2026-10-09T11:30:00.000Z' }],
            total: 1,
            limit: 50,
            offset: 0,
            hasMore: false,
            state: 'ALL',
            summary: { alarmsActive: 1 },
          },
        },
      ],
    ]);

    const body = await call('list_alert_events', {
      state: 'ALL',
      types: ['INTERFACE_CRC', 'CRC_FCS'],
      severities: ['CRITICAL'],
      period: '24h',
      deviceId: 'dev-1',
    });

    const route = calls[0].route;
    assert.match(route, /state=ALL/);
    assert.match(route, /type=INTERFACE_CRC/);
    assert.match(route, /type=CRC_FCS/);
    assert.match(route, /severity=CRITICAL/);
    assert.match(route, /period=24h/);
    assert.match(route, /deviceId=dev-1/);
    assert.equal(body.ok, true);
    assert.equal(body.total, 1);
    assert.deepEqual(body.summary, { alarmsActive: 1 });
  });

  it('respeita o teto de 100 itens por pagina', async () => {
    const { server } = build([]);
    const schema = server.tools.get('list_alert_events').config.inputSchema;
    assert.equal(schema.safeParse({ limit: 101 }).success, false);
    assert.equal(schema.safeParse({ limit: 100 }).success, true);
    assert.equal(schema.safeParse({ state: 'INVENTADO' }).success, false);
  });

  it('aceita o tipo JUNIPER_DDOS_MITIGATION e os tipos de ocorrencia', async () => {
    const { server } = build([]);
    const events = server.tools.get('list_alert_events').config.inputSchema;
    // Tipo existente no release e0f19d19 e que NAO e metrico.
    assert.equal(events.safeParse({ types: ['JUNIPER_DDOS_MITIGATION'] }).success, true);
    assert.equal(events.safeParse({ types: ['CRC_FCS', 'DISCARDS'] }).success, true);

    const active = server.tools.get('list_active_alarms').config.inputSchema;
    assert.equal(active.safeParse({ type: 'JUNIPER_DDOS_MITIGATION' }).success, true);
    assert.equal(active.safeParse({ type: ['INTERFACE_CRC', 'JUNIPER_DDOS_MITIGATION'] }).success, true);
  });
});

describe('get_alert_summary', () => {
  it('devolve o resumo operacional e a saude da coleta', async () => {
    const summary = { alarmsActive: 28, alarmsActiveCritical: 27, occurrencesUnacknowledged: 2 };
    const { call } = build([
      ['/health', HEALTH_OK],
      ['/api/alert-center/summary', { ok: true, status: 200, body: { summary } }],
    ]);

    const body = await call('get_alert_summary');

    assert.deepEqual(body.summary, summary);
    assert.equal(body.collection.snmpPolling, true);
  });
});

describe('list_alarm_rules', () => {
  it('calcula cobertura metrica por tipo habilitado', async () => {
    const { call } = build([
      [
        '/api/alarm-rules',
        {
          ok: true,
          status: 200,
          body: [
            { id: 'r1', type: 'INTERFACE_CRC', enabled: true, name: 'CRC' },
            { id: 'r2', type: 'INTERFACE_CRC', enabled: false, name: 'CRC off' },
            { id: 'r3', type: 'INTERFACE_DISCARDS', enabled: true, name: 'Discards' },
          ],
        },
      ],
    ]);

    const body = await call('list_alarm_rules');

    assert.equal(body.returned, 3);
    assert.equal(body.byType.INTERFACE_CRC.total, 2);
    assert.equal(body.byType.INTERFACE_CRC.enabled, 1);
    const coverage = Object.fromEntries(body.metricCoverage.map((item) => [item.type, item.enabledRules]));
    assert.equal(coverage.INTERFACE_CRC, 1);
    assert.equal(coverage.INTERFACE_DISCARDS, 1);
    assert.equal(coverage.INTERFACE_ERRORS, 0);
    assert.equal(coverage.OPTICAL_RX_DEGRADATION, 0);
  });

  it('filtra por tipo e por habilitadas', async () => {
    const { call } = build([
      [
        '/api/alarm-rules',
        {
          ok: true,
          status: 200,
          body: [
            { id: 'r1', type: 'INTERFACE_CRC', enabled: true },
            { id: 'r2', type: 'INTERFACE_DISCARDS', enabled: true },
          ],
        },
      ],
    ]);

    const body = await call('list_alarm_rules', { type: 'INTERFACE_CRC', enabledOnly: true });

    assert.equal(body.returned, 1);
    assert.equal(body.rules[0].id, 'r1');
  });
});

describe('helpers de diagnostico', () => {
  it('freshnessOf usa o evento mais recente e classifica', () => {
    const nowMs = Date.parse('2026-10-09T12:00:00.000Z');
    const clock = () => nowMs;
    const fresh = freshnessOf([{ startedAt: '2026-10-09T11:30:00.000Z' }], ['startedAt'], clock);
    assert.equal(fresh.verdict, 'RECENT');
    assert.equal(fresh.ageMinutes, 30);

    const stale = freshnessOf([{ startedAt: new Date(nowMs - 5 * 60 * 60_000).toISOString() }], ['startedAt'], clock);
    assert.equal(stale.verdict, 'STALE');
    assert.equal(stale.ageMinutes, 300);

    assert.equal(freshnessOf([], ['startedAt'], clock).verdict, 'UNKNOWN');
  });

  it('emptyReasonFor nunca confunde coleta parada com rede saudavel', () => {
    assert.equal(emptyReasonFor({ returned: 0, filtered: false, collection: { snmpPolling: false } }), 'COLLECTION_UNAVAILABLE');
    assert.equal(emptyReasonFor({ returned: 0, filtered: true, collection: { snmpPolling: true } }), 'FILTERED_OUT');
    assert.equal(emptyReasonFor({ returned: 0, filtered: false, collection: { snmpPolling: true } }), 'NO_EVENTS');
    assert.equal(emptyReasonFor({ returned: 3, filtered: false, collection: { snmpPolling: true } }), null);
  });

  it('collectionProbe usa cache compartilhado e trata falha como desconhecido', async () => {
    let calls = 0;
    const get = async () => {
      calls += 1;
      return { ok: true, status: 200, body: { demoMode: false, snmpPolling: true } };
    };
    const cache = { at: 0, value: null };
    let clock = 1_000;
    const probe = collectionProbe(get, () => clock, cache);

    assert.deepEqual(await probe(), { demoMode: false, snmpPolling: true });
    clock += COLLECTION_CACHE_MS - 1;
    await probe();
    assert.equal(calls, 1, 'dentro da janela deve usar cache');
    clock += 2;
    await probe();
    assert.equal(calls, 2, 'depois da janela deve consultar de novo');

    const failing = collectionProbe(async () => ({ ok: false, status: 500, body: null }), () => 1, { at: 0, value: null });
    assert.equal(await failing(), null);
  });
});

describe('search_interfaces: busca global paginada', () => {
  function page(overrides = {}) {
    return {
      items: [
        {
          interfaceId: 'if-1',
          deviceId: 'dev-1',
          hostname: 'RTR-BAR-01',
          interfaceName: '100GE1/0/1',
          alias: 'JUSTNET-01',
          description: 'Cliente JUSTNET',
          ifIndex: 5,
          status: 'UP',
          adminStatus: 'up',
          speedBps: 100000000000,
          ip: '10.0.0.1',
          managementIp: '10.0.0.1',
          vlan: null,
          updatedAt: '2026-12-10T12:00:00.000Z',
          maps: [],
        },
      ],
      total: 62,
      limit: 20,
      offset: 0,
      hasMore: true,
      ...overrides,
    };
  }

  it('pede a contagem exata e devolve envelope com total, janela e proximo offset', async () => {
    const { calls, call } = build([['/api/interfaces/search', { ok: true, status: 200, body: page({ offset: 40 }) }]]);

    const out = await call('search_interfaces', { q: 'JUSTNET', limit: 20, offset: 40 });

    assert.equal(calls.length, 1);
    assert.match(calls[0].route, /\/api\/interfaces\/search\?/);
    assert.match(calls[0].route, /withTotal=1/);
    assert.match(calls[0].route, /offset=40/);
    assert.match(calls[0].route, /limit=20/);
    assert.match(calls[0].route, /q=JUSTNET/);

    assert.equal(out.ok, true);
    assert.equal(out.query, 'JUSTNET');
    assert.equal(out.totalMatches, 62);
    assert.equal(out.returned, 1);
    assert.equal(out.limit, 20);
    assert.equal(out.returned, out.interfaces.length);
    assert.equal(out.hasMore, true);
    assert.equal(out.nextOffset, 41, 'proximo offset precisa somar o que veio, nao o limite');
    assert.equal(out.interfaces[0].hostname, 'RTR-BAR-01');
    assert.equal(out.interfaces[0].managementIp, '10.0.0.1');
    // Sem NETVISION_OPERATOR no ambiente o envelope diz null e o item nao ganha
    // a chave, em vez de carregar um campo vazio em cada interface.
    assert.equal(out.operator, null);
    assert.equal(Object.hasOwn(out.interfaces[0], 'operator'), false);
  });

  it('nao anuncia proxima pagina quando a API diz que acabou', async () => {
    const { call } = build([
      ['/api/interfaces/search', { ok: true, status: 200, body: page({ hasMore: false, offset: 60, total: 61 }) }],
    ]);

    const out = await call('search_interfaces', { q: 'JUSTNET', limit: 20, offset: 60 });

    assert.equal(out.hasMore, false);
    assert.equal(out.nextOffset, null);
    assert.equal(out.totalMatches, 61);
  });

  it('devolve lista vazia honesta quando nada casa, sem virar erro', async () => {
    const { call } = build([
      ['/api/interfaces/search', { ok: true, status: 200, body: page({ items: [], total: 0, hasMore: false }) }],
    ]);

    const out = await call('search_interfaces', { q: 'NAOEXISTE' });

    assert.equal(out.ok, true);
    assert.equal(out.totalMatches, 0);
    assert.equal(out.returned, 0);
    assert.deepEqual(out.interfaces, []);
    assert.equal(out.nextOffset, null);
  });

  it('repassa a falha da API em vez de inventar resultado', async () => {
    const { call } = build([
      ['/api/interfaces/search', { ok: false, status: 500, body: { message: 'boom' } }],
    ]);

    const out = await call('search_interfaces', { q: 'JUSTNET' });

    assert.equal(out.ok, false);
    assert.equal(out.status, 500);
    assert.equal(out.interfaces, undefined);
  });

  it('recusa q com menos de 2 caracteres e limite acima do teto', () => {
    const { server } = build([]);
    const schema = server.tools.get('search_interfaces').config.inputSchema;

    assert.equal(schema.safeParse({ q: 'a' }).success, false);
    assert.equal(schema.safeParse({ q: 'ab', limit: 51 }).success, false);
    assert.equal(schema.safeParse({ q: 'ab', offset: -1 }).success, false);
    assert.equal(schema.safeParse({ q: 'ab' }).success, true);
  });

  it('nao mente sobre paginacao quando a API ainda e a antiga (array puro)', async () => {
    const antigo = [{ interfaceId: 'if-1', hostname: 'RTR-BAR-01', interfaceName: '100GE1/0/1' }];
    const { call } = build([['/api/interfaces/search', { ok: true, status: 200, body: antigo }]]);

    const out = await call('search_interfaces', { q: 'JUSTNET', limit: 20 });

    assert.equal(out.paginationSupported, false);
    assert.equal(out.totalMatches, null, 'total desconhecido nao pode virar numero');
    assert.equal(out.hasMore, null, 'hasMore desconhecido nao pode virar false');
    assert.equal(out.nextOffset, null);
    assert.equal(out.returned, 1, 'os itens da API antiga precisam chegar ao cliente');
    assert.equal(out.interfaces[0].hostname, 'RTR-BAR-01');
  });
});