import { describe, expect, it, vi } from 'vitest';
import type { HostRecord, JuniperDdosLiberarRow, JuniperDdosLiberarStatusDto, NetworkInterface } from '@gmj/shared';
import { makeHost, makeInterface } from '../../test-fixtures';
import { DDOS_LIBERAR_REAL_ROWS } from './juniper-ddos-liberar.fixtures';
import {
  DEFAULT_SNMP_STALE_SECONDS,
  JuniperDdosLiberarTrafficService,
  loadJuniperDdosLiberarTrafficConfig,
  observedInterval,
  sampleIntervalsSeconds,
  type JuniperDdosLiberarTrafficConfig,
} from './juniper-ddos-liberar-traffic';
import {
  PrismaJuniperDdosLiberarSampleTimes,
  type JuniperDdosLiberarSampleTimesReader,
} from './juniper-ddos-liberar-sample-times';

const NOW = Date.parse('2026-11-24T20:00:00.000Z');
const FRESH_AT = '2026-11-24T19:59:00.000Z';
const OLD_AT = '2026-11-24T19:30:00.000Z';
const MX = '45.168.203.250';

function iface(name: string, ifIndex: number, extra: Partial<NetworkInterface> = {}): NetworkInterface {
  return makeInterface({
    id: `if-${ifIndex}`,
    deviceId: 'host-mx204',
    name,
    ifIndex,
    rxBps: 0,
    txBps: 0,
    telemetryAvailable: true,
    telemetryUpdatedAt: FRESH_AT,
    ...extra,
  });
}

/** Inventário do MX204 como o poller SNMP o deixaria (unidades lógicas com ifName "ae0.NNNN"). */
function mx204(extra: Partial<HostRecord> = {}, interfaces?: NetworkInterface[]): HostRecord {
  return makeHost({
    id: 'host-mx204',
    hostname: 'VTA-MX204-BGP-01',
    vendor: 'JUNIPER',
    model: 'MX204',
    managementIp: MX,
    snmpEnabled: true,
    interfaces: interfaces ?? [
      iface('ae0', 600, { rxBps: 9e9, txBps: 9e9 }),
      iface('ae0.3530', 601, { rxBps: 152_300_000, txBps: 1_250_000_000, description: 'CETRO' }),
      iface('ae0.3078', 602, { rxBps: 812_000, txBps: 4_500_000 }),
      iface('ae0.3505', 603, { rxBps: 0, txBps: 0, telemetryAvailable: false, telemetryUpdatedAt: null }),
      iface('xe-0/1/0.100', 604, { rxBps: 1_000, txBps: 2_000, telemetryUpdatedAt: OLD_AT }),
    ],
    ...extra,
  });
}

function status(rows: readonly JuniperDdosLiberarRow[] | null): JuniperDdosLiberarStatusDto {
  return {
    state: rows ? 'OK' : 'NEVER_COLLECTED',
    enabled: true,
    blockedReasons: [],
    command: 'op ddos_liberar.py',
    device: { label: 'BHE-VTA-MX204-BGP-01', host: MX, port: 2222, username: 'guilherme' },
    authentication: 'PUBLICKEY',
    reviewedScriptSha256: null,
    hostKeyPinned: true,
    running: false,
    cooldownRemainingSeconds: 0,
    lastSuccess: rows
      ? {
          startedAt: '2026-11-24T19:58:00.000Z',
          finishedAt: '2026-11-24T19:58:03.000Z',
          durationMs: 3_000,
          command: 'op ddos_liberar.py',
          scriptSha256: null,
          parse: { status: 'PARSED', rows: [...rows], unparsedLines: [], otherLines: [], layout: 'COLUMNS', errorText: null, complete: true },
          rawOutput: '',
          rawOutputTruncated: false,
          stderr: '',
          exitCode: 0,
          requestedBy: 'op',
        }
      : null,
    lastFailure: null,
    lastAttemptAt: rows ? '2026-11-24T19:58:00.000Z' : null,
    changes: null,
  };
}

const CONFIG: JuniperDdosLiberarTrafficConfig = {
  snmpDeviceId: 'host-mx204',
  sshHost: MX,
  pollingEnabled: true,
  staleAfterMs: DEFAULT_SNMP_STALE_SECONDS * 1_000,
};

/** Horários como o poller real grava no MX204: ~390 s, irregulares (330–508 s). */
const IRREGULAR_OFFSETS_S = [0, 330, 720, 1_228, 1_618, 1_990, 2_380];
const at = (offsetSeconds: number) => new Date(NOW - 60_000 - offsetSeconds * 1_000);

function reader(map: Record<string, Date[]>) {
  const calls: Array<{ ids: readonly string[]; per: number }> = [];
  const sampleTimes: JuniperDdosLiberarSampleTimesReader = {
    async recentSampleTimes(ids, per) {
      calls.push({ ids, per });
      return new Map(ids.filter((id) => map[id]).map((id) => [id, map[id]!]));
    },
  };
  return { sampleTimes, calls };
}

function build(options: {
  host?: HostRecord | null;
  rows?: readonly JuniperDdosLiberarRow[] | null;
  config?: Partial<JuniperDdosLiberarTrafficConfig>;
  sampleTimes?: JuniperDdosLiberarSampleTimesReader;
} = {}) {
  const liberar = { status: vi.fn(async () => status(options.rows === undefined ? DDOS_LIBERAR_REAL_ROWS : options.rows)) };
  const hosts = { getHost: vi.fn(async () => (options.host === undefined ? mx204() : options.host)) };
  const service = new JuniperDdosLiberarTrafficService({
    config: { ...CONFIG, ...options.config },
    liberar,
    hosts,
    ...(options.sampleTimes ? { sampleTimes: options.sampleTimes } : {}),
    now: () => NOW,
  });
  return { service, liberar, hosts };
}

const byClient = <T extends { cliente: string }>(rows: T[], cliente: string): T => rows.find((row) => row.cliente === cliente)!;

describe('painel MX204: associação cliente → interface SNMP', () => {
  it('associa por ifName idêntico e devolve RX/TX e horário da última amostra', async () => {
    const dto = await build().service.traffic();
    expect(dto.source).toMatchObject({ state: 'OK', deviceId: 'host-mx204', hostname: 'VTA-MX204-BGP-01' });
    expect(dto.basedOnCollectionAt).toBe('2026-11-24T19:58:03.000Z');
    const cetro = byClient(dto.rows, 'CETRO');
    expect(cetro).toMatchObject({
      interface: 'ae0.3530',
      match: 'MATCHED',
      quality: 'FRESH',
      rxBps: 152_300_000,
      txBps: 1_250_000_000,
      sampleAt: FRESH_AT,
      modo: 'desviar',
      situacao: 'normal',
    });
    expect(cetro.snmpInterface?.ifIndex).toBe(601);
    // a interface física `ae0` NÃO é usada no lugar da unidade lógica
    expect(cetro.rxBps).not.toBe(9e9);
  });

  it('valores do script continuam literais (SITUACAO e MODO não são reinterpretados)', async () => {
    const dto = await build().service.traffic();
    expect(dto.rows.map((row) => [row.cliente, row.modo, row.situacao])).toEqual(
      DDOS_LIBERAR_REAL_ROWS.map((row) => [row.cliente, row.modo, row.situacao]),
    );
  });

  it('interface sem amostra SNMP válida: NO_SAMPLES, sem valores', async () => {
    const titamnet = byClient((await build().service.traffic()).rows, 'TITAMNET');
    expect(titamnet).toMatchObject({ match: 'MATCHED', quality: 'NO_SAMPLES', rxBps: null, txBps: null, sampleAt: null });
  });

  it('amostra antiga (30 min, acima de 20 min): STALE com valor mantido e idade informada', async () => {
    const row = byClient((await build().service.traffic()).rows, 'VINTE-CARACTERES-ABC');
    expect(row).toMatchObject({ match: 'MATCHED', quality: 'STALE', rxBps: 1_000, sampleAt: OLD_AT, sampleAgeSeconds: 1_800 });
  });

  it('amostra de ~6,5 min (ciclo real do poller) é RECENTE com o limiar padrão de 20 min', async () => {
    const sixAndHalf = new Date(NOW - 390_000).toISOString();
    const host = mx204({}, [iface('ae0.3530', 601, { rxBps: 5, telemetryUpdatedAt: sixAndHalf })]);
    const row = byClient((await build({ host }).service.traffic()).rows, 'CETRO');
    expect(row).toMatchObject({ quality: 'FRESH', sampleAgeSeconds: 390 });
  });

  it.each([
    [1_200, 'FRESH'],
    [1_201, 'STALE'],
  ])('limite exato: amostra com %i s → %s', async (ageSeconds, quality) => {
    const sampleAt = new Date(NOW - ageSeconds * 1_000).toISOString();
    const host = mx204({}, [iface('ae0.3530', 601, { telemetryUpdatedAt: sampleAt })]);
    const row = byClient((await build({ host }).service.traffic()).rows, 'CETRO');
    expect(row.quality).toBe(quality);
  });

  it('limiar configurado menor (5 min) torna a mesma amostra de 6,5 min desatualizada', async () => {
    const sampleAt = new Date(NOW - 390_000).toISOString();
    const host = mx204({}, [iface('ae0.3530', 601, { telemetryUpdatedAt: sampleAt })]);
    const dto = await build({ host, config: { staleAfterMs: 300_000 } }).service.traffic();
    expect(byClient(dto.rows, 'CETRO').quality).toBe('STALE');
    expect(dto.source.staleAfterSeconds).toBe(300);
  });

  it('cliente "sem macro" (interface `-`): NO_INTERFACE, nada associado', async () => {
    const row = byClient((await build().service.traffic()).rows, 'ORFAO');
    expect(row).toMatchObject({ match: 'NO_INTERFACE', quality: 'NOT_ASSOCIATED', snmpInterface: null, rxBps: null });
  });

  it.each([
    ['nome com outra caixa', [iface('AE0.3530', 601)]],
    ['só a descrição confere', [iface('ae0.9999', 601, { description: 'ae0.3530' })]],
    ['só o alias confere', [iface('ae0.9999', 601, { alias: 'ae0.3530' })]],
    ['só a interface física', [iface('ae0', 600)]],
    ['prefixo parecido', [iface('ae0.35300', 601)]],
  ])('sem correspondência exata (%s): NOT_FOUND e nenhum tráfego', async (_name, interfaces) => {
    const row = byClient((await build({ host: mx204({}, interfaces) }).service.traffic()).rows, 'CETRO');
    expect(row).toMatchObject({ match: 'NOT_FOUND', quality: 'NOT_ASSOCIATED', rxBps: null, txBps: null });
  });

  it('duas interfaces com o mesmo nome: AMBIGUOUS e nenhum tráfego', async () => {
    const host = mx204({}, [iface('ae0.3530', 601, { rxBps: 1 }), iface('ae0.3530', 700, { rxBps: 2 })]);
    const row = byClient((await build({ host }).service.traffic()).rows, 'CETRO');
    expect(row).toMatchObject({ match: 'AMBIGUOUS', quality: 'NOT_ASSOCIATED', rxBps: null });
  });
});

describe('painel MX204: fonte SNMP', () => {
  it.each([
    ['sem id configurado', { config: { snmpDeviceId: null } }, 'NOT_CONFIGURED'],
    ['host inexistente', { host: null }, 'DEVICE_NOT_FOUND'],
    ['host não Juniper', { host: mx204({ vendor: 'Huawei' }) }, 'DEVICE_NOT_JUNIPER'],
    ['IP diferente do SSH', { host: mx204({ managementIp: '10.0.0.1' }) }, 'DEVICE_IDENTITY_UNCONFIRMED'],
    ['SSH não configurado', { config: { sshHost: null } }, 'DEVICE_IDENTITY_UNCONFIRMED'],
    ['SNMP desabilitado', { host: mx204({ snmpEnabled: false }) }, 'SNMP_DISABLED'],
  ] as const)('%s: %s e nenhuma linha associada', async (_name, options, state) => {
    const dto = await build(options as Parameters<typeof build>[0]).service.traffic();
    expect(dto.source.state).toBe(state);
    expect(dto.rows.length).toBe(DDOS_LIBERAR_REAL_ROWS.length);
    for (const row of dto.rows) {
      expect(row).toMatchObject({ match: 'SOURCE_UNAVAILABLE', quality: 'NOT_ASSOCIATED', rxBps: null, snmpInterface: null });
    }
  });

  it('identidade confere pelo ssh.host ou snmp.host do inventário', async () => {
    const viaSnmp = mx204({
      managementIp: '10.0.0.1',
      snmp: { ...mx204().snmp!, host: MX },
    });
    expect((await build({ host: viaSnmp }).service.traffic()).source.state).toBe('OK');
  });

  it('falha ao ler o inventário: DEVICE_NOT_FOUND, sem exceção', async () => {
    const service = new JuniperDdosLiberarTrafficService({
      config: CONFIG,
      liberar: { status: async () => status(DDOS_LIBERAR_REAL_ROWS) },
      hosts: { getHost: async () => Promise.reject(new Error('db fora')) },
      now: () => NOW,
    });
    expect((await service.traffic()).source.state).toBe('DEVICE_NOT_FOUND');
  });

  it('sem coleta do script ainda: nenhuma linha (o tráfego segue a lista do script)', async () => {
    const dto = await build({ rows: null }).service.traffic();
    expect(dto.basedOnCollectionAt).toBeNull();
    expect(dto.rows).toEqual([]);
  });

  it('lê só status() do serviço SSH (nunca dispara coleta)', async () => {
    const { service, liberar } = build();
    await service.traffic();
    expect(Object.keys(liberar)).toEqual(['status']);
    expect(liberar.status).toHaveBeenCalledTimes(1);
  });

  it('config: DDOS_JUNIPER_LIBERAR_SNMP_STALE_SECONDS com padrão 1200 s e faixa 60..86400', () => {
    const base = { sshHost: MX, pollingEnabled: true };
    expect(loadJuniperDdosLiberarTrafficConfig({}, base)).toMatchObject({ staleAfterMs: 1_200_000, configError: null });
    expect(loadJuniperDdosLiberarTrafficConfig({ DDOS_JUNIPER_LIBERAR_SNMP_STALE_SECONDS: '900' }, base)).toMatchObject({
      staleAfterMs: 900_000,
      configError: null,
    });
    for (const bad of ['59', '86401', 'abc', '12.5', '-1', '1e3']) {
      const cfg = loadJuniperDdosLiberarTrafficConfig({ DDOS_JUNIPER_LIBERAR_SNMP_STALE_SECONDS: bad }, base);
      expect(cfg.staleAfterMs).toBe(1_200_000);
      expect(cfg.configError).toContain('DDOS_JUNIPER_LIBERAR_SNMP_STALE_SECONDS');
    }
  });

  it('o DTO não expõe intervalo configurado do poller (só o observado)', async () => {
    const dto = await build().service.traffic();
    expect(Object.keys(dto.source).sort()).toEqual(
      ['deviceId', 'hostname', 'observedIntervalSeconds', 'pollingEnabled', 'staleAfterSeconds', 'state'].sort(),
    );
  });

  it('config: id válido, ausente ou malformado (sem derrubar a API)', () => {
    const base = { sshHost: MX, pollingEnabled: true };
    expect(loadJuniperDdosLiberarTrafficConfig({ DDOS_JUNIPER_LIBERAR_SNMP_DEVICE_ID: 'host-31edc946' }, base)).toMatchObject({
      snmpDeviceId: 'host-31edc946',
      configError: null,
      staleAfterMs: 1_200_000,
    });
    expect(loadJuniperDdosLiberarTrafficConfig({}, base)).toMatchObject({ snmpDeviceId: null, configError: null });
    expect(loadJuniperDdosLiberarTrafficConfig({ DDOS_JUNIPER_LIBERAR_SNMP_DEVICE_ID: 'x; drop' }, base)).toMatchObject({
      snmpDeviceId: null,
      configError: expect.any(String),
    });
  });
});

describe('painel MX204: intervalo observado entre amostras', () => {
  it('intervalos irregulares reais (330–508 s): mediana, mínimo e máximo', () => {
    const times = IRREGULAR_OFFSETS_S.map(at);
    expect(sampleIntervalsSeconds(times)).toEqual([390, 372, 390, 508, 390, 330]);
    expect(observedInterval(times)).toEqual({ medianSeconds: 390, minSeconds: 330, maxSeconds: 508, intervals: 6 });
  });

  it('ordem de entrada e horários repetidos não alteram o resultado', () => {
    const times = IRREGULAR_OFFSETS_S.map(at);
    const shuffled = [times[3]!, times[0]!, times[6]!, times[1]!, times[1]!, times[5]!, times[2]!, times[4]!];
    expect(observedInterval(shuffled)).toEqual(observedInterval(times));
  });

  it('número par de intervalos usa a média dos dois centrais', () => {
    expect(observedInterval([at(0), at(300), at(700), at(1_200), at(1_800)])).toMatchObject({ medianSeconds: 450, intervals: 4 });
  });

  it('menos de duas amostras distintas: intervalo desconhecido (null)', () => {
    expect(observedInterval([])).toBeNull();
    expect(observedInterval([at(0)])).toBeNull();
    expect(observedInterval([at(0), at(0)])).toBeNull();
  });

  it('cada interface associada recebe o próprio intervalo; a fonte mostra a mediana geral', async () => {
    const { sampleTimes, calls } = reader({
      'if-601': IRREGULAR_OFFSETS_S.map(at),
      'if-602': [at(0), at(600), at(1_200)],
    });
    const dto = await build({ sampleTimes }).service.traffic();
    expect(byClient(dto.rows, 'CETRO').observedInterval).toEqual({ medianSeconds: 390, minSeconds: 330, maxSeconds: 508, intervals: 6 });
    expect(byClient(dto.rows, 'SUPERNET').observedInterval).toEqual({ medianSeconds: 600, minSeconds: 600, maxSeconds: 600, intervals: 2 });
    // TITAMNET (sem amostra válida) e as demais sem horários: desconhecido
    expect(byClient(dto.rows, 'TITAMNET').observedInterval).toBeNull();
    expect(byClient(dto.rows, 'ORFAO').observedInterval).toBeNull();
    expect(dto.source.observedIntervalSeconds).toBe(390);
    // só interfaces ASSOCIADAS são consultadas, cada uma uma vez
    expect(calls).toHaveLength(1);
    expect([...calls[0]!.ids].sort()).toEqual(['if-601', 'if-602', 'if-603', 'if-604']);
    expect(calls[0]!.per).toBe(7);
  });

  it('interface sem amostra válida mas com horários antigos: continua NO_SAMPLES (ausente), com intervalo informado', async () => {
    const { sampleTimes } = reader({ 'if-603': [at(7_200), at(7_590)] });
    const row = byClient((await build({ sampleTimes }).service.traffic()).rows, 'TITAMNET');
    expect(row).toMatchObject({ quality: 'NO_SAMPLES', rxBps: null, sampleAgeSeconds: null });
    expect(row.observedInterval?.medianSeconds).toBe(390);
  });

  it('falha ao ler os horários: tráfego continua, intervalo desconhecido', async () => {
    const sampleTimes: JuniperDdosLiberarSampleTimesReader = {
      recentSampleTimes: async () => Promise.reject(new Error('db fora')),
    };
    const dto = await build({ sampleTimes }).service.traffic();
    expect(byClient(dto.rows, 'CETRO')).toMatchObject({ quality: 'FRESH', rxBps: 152_300_000, observedInterval: null });
    expect(dto.source.observedIntervalSeconds).toBeNull();
  });

  it('sem nenhuma interface associada, o leitor de horários não é chamado', async () => {
    const { sampleTimes, calls } = reader({});
    await build({ sampleTimes, host: mx204({ snmpEnabled: false }) }).service.traffic();
    expect(calls).toEqual([]);
  });
});

describe('leitor dos horários das amostras (Prisma, só leitura)', () => {
  it('uma consulta por interface: findMany pelo índice, só o timestamp, ordem desc, limite', async () => {
    const queries: unknown[] = [];
    const prisma = {
      interfaceMetricSample: {
        findMany: async (args: unknown) => {
          queries.push(args);
          return [{ timestamp: at(0) }, { timestamp: at(390) }];
        },
      },
    };
    const sampleTimes = new PrismaJuniperDdosLiberarSampleTimes(prisma as never, () => Date.parse('2026-11-25T12:00:00.000Z'));
    const gte = new Date('2026-11-24T12:00:00.000Z');
    const result = await sampleTimes.recentSampleTimes(['if-1', 'if-2', 'if-1'], 7);
    expect([...result.keys()]).toEqual(['if-1', 'if-2']);
    expect(result.get('if-1')).toEqual([at(0), at(390)]);
    expect(queries).toEqual([
      { where: { interfaceId: 'if-1', timestamp: { gte } }, orderBy: { timestamp: 'desc' }, take: 7, select: { timestamp: true } },
      { where: { interfaceId: 'if-2', timestamp: { gte } }, orderBy: { timestamp: 'desc' }, take: 7, select: { timestamp: true } },
    ]);
  });

  it('limite protegido entre 2 e 20 amostras', async () => {
    const takes: number[] = [];
    const prisma = {
      interfaceMetricSample: {
        findMany: async (args: { take: number }) => {
          takes.push(args.take);
          return [];
        },
      },
    };
    const sampleTimes = new PrismaJuniperDdosLiberarSampleTimes(prisma as never);
    await sampleTimes.recentSampleTimes(['a'], 1);
    await sampleTimes.recentSampleTimes(['a'], 500);
    expect(takes).toEqual([2, 20]);
  });
});
