// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type {
  JuniperDdosLiberarRow,
  JuniperDdosLiberarStatusDto,
  JuniperDdosLiberarTrafficDto,
  JuniperDdosLiberarTrafficRowDto,
  NetworkInterface,
} from '@gmj/shared';
import { JuniperDdosLiberarPanel } from './juniper-ddos-liberar-panel';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const api = vi.hoisted(() => ({
  getJuniperDdosLiberarStatus: vi.fn(),
  refreshJuniperDdosLiberar: vi.fn(),
  getJuniperDdosLiberarTraffic: vi.fn(),
  getJuniperDdosMonitor: vi.fn(),
}));
vi.mock('@/lib/juniper-ddos-liberar-api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/juniper-ddos-liberar-api')>()),
  ...api,
}));
const auth = vi.hoisted(() => ({ useAuth: vi.fn(() => ({ user: { role: 'OPERATOR' } })) }));
vi.mock('@/app/providers', () => auth);
// O gráfico real (recharts + histórico) é o componente existente; aqui só se verifica qual interface ele recebe.
vi.mock('../metric-charts', () => ({
  MetricCharts: ({ networkInterface }: { networkInterface: NetworkInterface }) => (
    <div data-testid="metric-charts">{`${networkInterface.id}|${networkInterface.name}`}</div>
  ),
}));

const FINISHED_AT = '2026-11-24T18:00:03.000Z';

// Formato REAL do script revisado (colunas fixas).
const line = (c: string, i: string, m: string, s: string) => `${c.padEnd(20)} ${i.padEnd(12)} ${m.padEnd(11)} ${s}`;
const ROWS: JuniperDdosLiberarRow[] = [
  { cliente: 'CETRO', interface: 'ae0.3530', modo: 'desviar', situacao: 'DESVIADO (mitigacao)' },
  { cliente: 'SUPERNET', interface: 'ae0.3078', modo: 'desviar', situacao: 'normal' },
  { cliente: 'TITAMNET', interface: 'ae0.3505', modo: 'observar', situacao: 'normal' },
  { cliente: 'ORFAO', interface: '-', modo: 'sem macro', situacao: 'DESVIADO (mitigacao)' },
];
const RAW = [
  line('CLIENTE', 'INTERFACE', 'MODO', 'SITUACAO'),
  ...ROWS.map((row) => line(row.cliente, row.interface, row.modo, row.situacao)),
  '',
  'Para tirar da mitigacao: op ddos_liberar cliente <CLIENTE>',
  '',
].join('\n');

function snmpInterface(name: string, ifIndex: number): NetworkInterface {
  return {
    id: `if-${ifIndex}`,
    deviceId: 'host-mx204',
    name,
    alias: '',
    description: '',
    ifIndex,
    mac: '',
    mtu: 1500,
    speedBps: 0,
    adminStatus: 'UP',
    operStatus: 'UP',
    rxBps: 0,
    txBps: 0,
    rxUtilization: 0,
    txUtilization: 0,
    rxErrors: 0,
    txErrors: 0,
    rxDiscards: 0,
    txDiscards: 0,
  };
}

function status(over: Partial<JuniperDdosLiberarStatusDto> = {}): JuniperDdosLiberarStatusDto {
  return {
    state: 'OK',
    enabled: true,
    blockedReasons: [],
    command: 'op ddos_liberar.py',
    device: { label: 'BHE-VTA-MX204-BGP-01', host: '45.168.203.250', port: 2222, username: 'guilherme' },
    authentication: 'PUBLICKEY',
    reviewedScriptSha256: '84b35f1bcbce9338a8ac23e1bf96d643221ae081ae5fa680304a9a5c8cd4100b',
    hostKeyPinned: true,
    running: false,
    cooldownRemainingSeconds: 0,
    lastSuccess: {
      startedAt: '2026-11-24T18:00:00.000Z',
      finishedAt: FINISHED_AT,
      durationMs: 3000,
      command: 'op ddos_liberar.py',
      scriptSha256: '84b35f1bcbce9338a8ac23e1bf96d643221ae081ae5fa680304a9a5c8cd4100b',
      parse: { status: 'PARSED', rows: ROWS, unparsedLines: [], otherLines: [], layout: 'COLUMNS', errorText: null, complete: true },
      rawOutput: RAW,
      rawOutputTruncated: false,
      stderr: '',
      exitCode: 0,
      requestedBy: 'operador1',
    },
    lastFailure: null,
    lastAttemptAt: '2026-11-24T18:00:00.000Z',
    changes: null,
    ...over,
  };
}

function trafficRow(row: JuniperDdosLiberarRow, over: Partial<JuniperDdosLiberarTrafficRowDto>): JuniperDdosLiberarTrafficRowDto {
  return {
    ...row,
    match: 'NOT_FOUND',
    quality: 'NOT_ASSOCIATED',
    snmpInterface: null,
    rxBps: null,
    txBps: null,
    sampleAt: null,
    sampleAgeSeconds: null,
    observedInterval: null,
    ...over,
  };
}

function traffic(over: Partial<JuniperDdosLiberarTrafficDto> = {}): JuniperDdosLiberarTrafficDto {
  return {
    generatedAt: '2026-11-24T18:01:00.000Z',
    source: {
      state: 'OK',
      deviceId: 'host-mx204',
      hostname: 'VTA-MX204-BGP-01',
      pollingEnabled: true,
      staleAfterSeconds: 1200,
      observedIntervalSeconds: 390,
    },
    basedOnCollectionAt: FINISHED_AT,
    rows: [
      trafficRow(ROWS[0]!, {
        match: 'MATCHED',
        quality: 'FRESH',
        snmpInterface: snmpInterface('ae0.3530', 601),
        rxBps: 152_300_000,
        txBps: 1_250_000_000,
        sampleAt: '2026-11-24T18:00:30.000Z',
        sampleAgeSeconds: 150,
        observedInterval: { medianSeconds: 390, minSeconds: 330, maxSeconds: 508, intervals: 6 },
      }),
      trafficRow(ROWS[1]!, {
        match: 'MATCHED',
        quality: 'STALE',
        snmpInterface: snmpInterface('ae0.3078', 602),
        rxBps: 812_000,
        txBps: 4_500_000,
        sampleAt: '2026-11-24T17:20:00.000Z',
        sampleAgeSeconds: 2_580,
        observedInterval: { medianSeconds: 600, minSeconds: 600, maxSeconds: 600, intervals: 2 },
      }),
      trafficRow(ROWS[2]!, { match: 'MATCHED', quality: 'NO_SAMPLES', snmpInterface: snmpInterface('ae0.3505', 603) }),
      trafficRow(ROWS[3]!, { match: 'NO_INTERFACE' }),
    ],
    ...over,
  };
}

let root: Root;
let el: HTMLDivElement;
afterEach(async () => {
  if (root) await act(async () => root.unmount());
  el?.remove();
  vi.clearAllMocks();
});

async function flush() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

async function render(options: { status?: JuniperDdosLiberarStatusDto | Error; traffic?: JuniperDdosLiberarTrafficDto | Error } = {}) {
  const s = options.status ?? status();
  const t = options.traffic ?? traffic();
  if (s instanceof Error) api.getJuniperDdosLiberarStatus.mockRejectedValue(s);
  else api.getJuniperDdosLiberarStatus.mockResolvedValue(s);
  if (t instanceof Error) api.getJuniperDdosLiberarTraffic.mockRejectedValue(t);
  else api.getJuniperDdosLiberarTraffic.mockResolvedValue(t);
  api.getJuniperDdosMonitor.mockResolvedValue({
    state: 'DISABLED',
    enabled: false,
    permitted: { monitor: false, media: false },
    centralEnabled: false,
    control: { monitorEnabled: false, mediaEnabled: false, updatedAt: null, updatedBy: null },
    clients: [],
    intervalSeconds: 30,
    mediaEnabled: false,
    baselineAt: null,
    lastValidCollectionAt: null,
    unavailableSince: null,
    lastFailureCode: null,
    consecutiveFailures: 0,
    skippedCycles: 0,
    divertedClients: [],
    recentEvents: [],
  });
  el = document.createElement('div');
  document.body.append(el);
  root = createRoot(el);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await act(async () =>
    root.render(
      <QueryClientProvider client={client}>
        <JuniperDdosLiberarPanel />
      </QueryClientProvider>,
    ),
  );
  await flush();
}

const refreshButton = () => [...el.querySelectorAll('button')].find((b) => /Atualizar|Atualizando/.test(b.textContent ?? ''))!;
const cells = () =>
  [...el.querySelectorAll('tbody tr')].map((tr) => [...tr.querySelectorAll('td')].slice(0, 7).map((td) => td.textContent ?? ''));

describe('Juniper MX204 — Clientes e Mitigação DDoS', () => {
  it('título, colunas e uma linha por cliente com RX/TX associados à interface certa', async () => {
    await render();
    expect(el.querySelector('h3')?.textContent).toBe('Juniper MX204 — Clientes e Mitigação DDoS');
    expect([...el.querySelectorAll('thead th')].slice(0, 7).map((th) => th.textContent)).toEqual([
      'CLIENTE',
      'INTERFACE',
      'RX',
      'TX',
      'MODO',
      'SITUAÇÃO',
      'ÚLTIMA COLETA',
    ]);
    const [cetro, supernet, titamnet, orfao] = cells();
    expect(cetro!.slice(0, 6)).toEqual(['CETRO', 'ae0.3530', '152,3 Mbps', '1,25 Gbps', 'desviar', 'DESVIADO (mitigacao)']);
    expect(cetro![6]).not.toBe('—');
    expect(supernet!.slice(2, 4)).toEqual(['0,812 Mbps desatualizado', '4,5 Mbps desatualizado']);
    expect(titamnet!.slice(2, 4)).toEqual(['sem amostra SNMP', 'sem amostra SNMP']);
    expect(titamnet![6]).toContain('nenhuma amostra válida');
    expect(orfao!.slice(1, 4)).toEqual(['-', 'sem interface', 'sem interface']);
  });

  it('modo configurado e situação reportada são distintos; só o literal DESVIADO recebe destaque', async () => {
    await render();
    const rows = [...el.querySelectorAll('tbody tr')];
    const situacao = (index: number) => rows[index]!.querySelectorAll('td')[5]!.querySelector('span')!;
    const modo = (index: number) => rows[index]!.querySelectorAll('td')[4]!.querySelector('span')!;
    expect(situacao(0).className).not.toBe(situacao(1).className);
    expect(situacao(1).className).toBe(situacao(2).className);
    expect(modo(0).className).toBe(modo(2).className);
    const text = el.textContent ?? '';
    expect(text).toContain('“normal” não é tratado como ausência de ataque');
    expect(text).not.toMatch(/sem ataque\b(?! —)|nenhum ataque|protegido|seguro/i);
  });

  it('fontes separadas: SNMP (poller existente, última amostra) e SSH (última consulta, botão)', async () => {
    await render();
    const snmp = el.querySelector('[data-testid="juniper-liberar-snmp-source"]')!.textContent ?? '';
    const ssh = el.querySelector('[data-testid="juniper-liberar-ssh-source"]')!.textContent ?? '';
    expect(snmp).toContain('Tráfego (SNMP)');
    expect(snmp).toContain('Amostras do poller SNMP existente');
    expect(snmp).toContain('sem polling próprio do painel');
    expect(snmp).toContain('intervalo observado entre amostras: ~6 min 30 s');
    expect(snmp).toContain('Amostra mais antiga que 20 min = desatualizada');
    expect(snmp).toContain('Última coleta:');
    // nunca afirma um intervalo configurado
    expect(el.textContent).not.toMatch(/a cada \d+ ?s|60 s/);
    expect(ssh).toContain('Situação (SSH)');
    expect(ssh).toContain('guilherme@45.168.203.250:2222');
    expect(ssh).toContain('host key fixada');
    expect(ssh).toContain('84b35f1bcbce');
    expect(refreshButton().textContent).toBe('Atualizar situação');
  });

  it('ÚLTIMA COLETA: horário, idade, estado (recente/desatualizada/sem amostra) e intervalo observado', async () => {
    await render();
    const [cetro, supernet, titamnet, orfao] = cells();
    expect(cetro![6]).toContain('recente');
    expect(cetro![6]).toContain('há 2 min 30 s');
    expect(cetro![6]).toContain('intervalo ~6 min 30 s (5 min 30 s–8 min 28 s)');
    expect(supernet![6]).toContain('desatualizada');
    expect(supernet![6]).toContain('há 43 min');
    expect(supernet![6]).toContain('intervalo 10 min');
    expect(titamnet![6]).toContain('sem amostra');
    expect(titamnet![6]).toContain('intervalo desconhecido');
    expect(orfao![6]).toBe('—');
    const qualities = [...el.querySelectorAll('[data-quality]')].map((node) => node.getAttribute('data-quality'));
    expect(qualities).toEqual(['FRESH', 'STALE', 'NO_SAMPLES']);
    const classes = [...el.querySelectorAll('[data-quality]')].map((node) => node.className);
    expect(new Set(classes).size).toBe(3);
  });

  it('intervalo observado desconhecido na fonte: diz "desconhecido" (sem inventar valor)', async () => {
    await render({ traffic: traffic({ source: { ...traffic().source, observedIntervalSeconds: null } }) });
    const snmp = el.querySelector('[data-testid="juniper-liberar-snmp-source"]')!.textContent ?? '';
    expect(snmp).toContain('intervalo observado entre amostras: desconhecido');
  });

  it('gráfico: abre o histórico da interface SNMP associada (e só dela)', async () => {
    await render();
    const chartButtons = [...el.querySelectorAll('tbody button')] as HTMLButtonElement[];
    expect(chartButtons.map((b) => b.disabled)).toEqual([false, false, false, true]);
    await act(async () => chartButtons[0]!.click());
    expect(el.querySelector('[data-testid="metric-charts"]')?.textContent).toBe('if-601|ae0.3530');
    expect(el.querySelector('[data-testid="juniper-liberar-chart"]')?.textContent).toContain('CETRO · ae0.3530 (ifIndex 601)');
    await act(async () => chartButtons[0]!.click());
    expect(el.querySelector('[data-testid="metric-charts"]')).toBeNull();
  });

  it('tráfego de outra coleta não é associado (evita misturar listas)', async () => {
    await render({ traffic: traffic({ basedOnCollectionAt: '2026-11-24T17:00:00.000Z' }) });
    const [cetro] = cells();
    expect(cetro!.slice(2, 4)).toEqual(['—', '—']);
    expect(([...el.querySelectorAll('tbody button')] as HTMLButtonElement[]).every((b) => b.disabled)).toBe(true);
  });

  it('fonte SNMP indisponível: aviso e nenhuma associação', async () => {
    await render({
      traffic: traffic({
        source: { ...traffic().source, state: 'DEVICE_IDENTITY_UNCONFIRMED' },
        rows: ROWS.map((row) => trafficRow(row, { match: 'SOURCE_UNAVAILABLE' })),
      }),
    });
    expect(el.textContent).toContain('não confere com o endereço SSH');
    expect(cells()[0]!.slice(2, 4)).toEqual(['SNMP indisponível', 'SNMP indisponível']);
  });

  it('API do tráfego fora: a situação continua visível e o tráfego mostra o erro', async () => {
    await render({ traffic: new Error('API 502') });
    expect(el.textContent).toContain('Tráfego indisponível: API 502');
    expect(cells()[0]!.slice(0, 2)).toEqual(['CETRO', 'ae0.3530']);
    expect(cells()[0]!.slice(2, 4)).toEqual(['—', '—']);
  });

  it('situação alterada desde a consulta anterior é sinalizada', async () => {
    await render({
      status: status({
        changes: {
          comparedWith: '2026-11-24T17:50:00.000Z',
          items: [{ cliente: 'CETRO', interface: 'ae0.3530', kind: 'SITUACAO', from: 'normal', to: 'DESVIADO (mitigacao)' }],
        },
      }),
    });
    expect(el.querySelector('[data-testid="juniper-liberar-changes"]')?.textContent).toContain(
      'CETRO (ae0.3530): situação normal → DESVIADO (mitigacao)',
    );
    expect(cells()[0]![5]).toContain('alterada (antes: normal)');
    expect(cells()[1]![5]).not.toContain('alterada');
  });

  it('sem ações de mitigação: nenhum campo, só "Atualizar situação" e "Gráfico"', async () => {
    await render();
    expect(el.querySelectorAll('input, select, textarea')).toHaveLength(0);
    const labels = new Set([...el.querySelectorAll('button')].map((b) => b.textContent));
    expect(labels).toEqual(new Set(['Atualizar situação', 'Gráfico']));
    // o bloco de alertas automáticos também é só leitura
    expect(el.querySelector('[data-testid="juniper-liberar-monitor"] button')).toBeNull();
    // A saída bruta contém o rodapé do próprio script ("op ddos_liberar cliente <CLIENTE>"): é evidência,
    // não ação. Fora dela, a tela não oferece nada parecido.
    const ui = el.cloneNode(true) as HTMLElement;
    ui.querySelectorAll('pre').forEach((pre) => pre.remove());
    expect(ui.textContent).not.toMatch(/liberar cliente|ddos_liberar cliente|desativar mitiga/i);
    expect(el.querySelector('[data-testid="juniper-liberar-raw"]')?.textContent).toContain('op ddos_liberar cliente <CLIENTE>');
  });

  it('saída cortada: aviso de que ausência na lista não significa fora da mitigação', async () => {
    const base = status();
    await render({ status: status({ lastSuccess: { ...base.lastSuccess!, parse: { ...base.lastSuccess!.parse, complete: false } } }) });
    expect(el.textContent).toContain('Cliente ausente aqui NÃO significa fora da mitigação');
  });

  it('mantém a saída original do script como evidência', async () => {
    await render();
    expect(el.querySelector('[data-testid="juniper-liberar-raw"]')?.textContent).toBe(RAW);
  });

  it('botão chama a API sem parâmetros e recarrega situação e tráfego', async () => {
    await render({ status: status({ state: 'NEVER_COLLECTED', lastSuccess: null, lastAttemptAt: null }), traffic: traffic({ rows: [], basedOnCollectionAt: null }) });
    expect(el.textContent).toContain('Nenhuma consulta desde o último início da API');
    api.refreshJuniperDdosLiberar.mockResolvedValue(status());
    api.getJuniperDdosLiberarStatus.mockResolvedValue(status());
    api.getJuniperDdosLiberarTraffic.mockResolvedValue(traffic());
    const trafficCalls = api.getJuniperDdosLiberarTraffic.mock.calls.length;
    await act(async () => refreshButton().click());
    await flush();
    await flush();
    expect(api.refreshJuniperDdosLiberar).toHaveBeenCalledTimes(1);
    expect(api.refreshJuniperDdosLiberar).toHaveBeenCalledWith();
    expect(api.getJuniperDdosLiberarTraffic.mock.calls.length).toBeGreaterThan(trafficCalls);
    expect(cells()[0]!.slice(0, 4)).toEqual(['CETRO', 'ae0.3530', '152,3 Mbps', '1,25 Gbps']);
  });

  it('bloqueada: motivos e botão desabilitado', async () => {
    await render({
      status: status({ state: 'BLOCKED', enabled: false, blockedReasons: ['DISABLED', 'HOST_KEY_NOT_PINNED'], lastSuccess: null }),
      traffic: traffic({ rows: [], basedOnCollectionAt: null }),
    });
    expect(el.querySelector('[data-testid="juniper-liberar-state"]')?.textContent).toBe('BLOQUEADA');
    expect(el.textContent).toContain('Host key do Juniper não fixada');
    expect(refreshButton().disabled).toBe(true);
  });

  it.each([
    ['SSH indisponível', 'SSH_UNAVAILABLE', 'Equipamento indisponível'],
    ['host key diferente', 'HOST_KEY_MISMATCH', 'Host key do equipamento diferente da fixada'],
    ['script alterado', 'SCRIPT_CHANGED', 'Script diferente da versão revisada'],
    ['saída inesperada', 'OUTPUT_UNRECOGNIZED', 'Saída em formato não reconhecido'],
  ] as const)('%s: erro com horário e o último resultado bom continua na tabela', async (_name, code, label) => {
    await render({
      status: status({
        state: 'FAILED',
        lastFailure: { at: '2026-11-24T18:05:00.000Z', code, message: 'detalhe', requestedBy: 'op', rawOutput: 'evidencia-bruta' },
      }),
    });
    expect(el.querySelector('[role="alert"]')?.textContent).toContain(label);
    expect(el.textContent).toContain('última consulta bem-sucedida');
    expect(el.textContent).toContain('evidencia-bruta');
    expect(cells()).toHaveLength(4);
  });

  it('VIEWER vê tudo mas não dispara consulta; intervalo mínimo desabilita o botão', async () => {
    auth.useAuth.mockReturnValue({ user: { role: 'VIEWER' } });
    await render();
    expect(refreshButton().disabled).toBe(true);
    expect(cells()).toHaveLength(4);
    await act(async () => root.unmount());
    el.remove();
    auth.useAuth.mockReturnValue({ user: { role: 'OPERATOR' } });
    await render({ status: status({ cooldownRemainingSeconds: 12 }) });
    expect(refreshButton().disabled).toBe(true);
    expect(refreshButton().title).toBe('Aguarde 12 s');
  });
});
