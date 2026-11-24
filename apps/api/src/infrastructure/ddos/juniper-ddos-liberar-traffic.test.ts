import { describe, expect, it, vi } from 'vitest';
import type { HostRecord, JuniperDdosLiberarRow, JuniperDdosLiberarStatusDto, NetworkInterface } from '@gmj/shared';
import { makeHost, makeInterface } from '../../test-fixtures';
import { DDOS_LIBERAR_REAL_ROWS } from './juniper-ddos-liberar.fixtures';
import {
  JuniperDdosLiberarTrafficService,
  defaultStaleAfterMs,
  loadJuniperDdosLiberarTrafficConfig,
  type JuniperDdosLiberarTrafficConfig,
} from './juniper-ddos-liberar-traffic';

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
          parse: { status: 'PARSED', rows: [...rows], unparsedLines: [], otherLines: [], layout: 'COLUMNS', errorText: null },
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
  pollIntervalSeconds: 60,
  pollingEnabled: true,
  staleAfterMs: defaultStaleAfterMs(60),
};

function build(options: {
  host?: HostRecord | null;
  rows?: readonly JuniperDdosLiberarRow[] | null;
  config?: Partial<JuniperDdosLiberarTrafficConfig>;
} = {}) {
  const liberar = { status: vi.fn(async () => status(options.rows === undefined ? DDOS_LIBERAR_REAL_ROWS : options.rows)) };
  const hosts = { getHost: vi.fn(async () => (options.host === undefined ? mx204() : options.host)) };
  const service = new JuniperDdosLiberarTrafficService({
    config: { ...CONFIG, ...options.config },
    liberar,
    hosts,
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

  it('amostra antiga: STALE (valor mantido, marcado como desatualizado)', async () => {
    const row = byClient((await build().service.traffic()).rows, 'VINTE-CARACTERES-ABC');
    expect(row).toMatchObject({ match: 'MATCHED', quality: 'STALE', rxBps: 1_000, sampleAt: OLD_AT });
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

  it('janela de desatualização: 3 ciclos do poller, mínimo 5 min', () => {
    expect(defaultStaleAfterMs(60)).toBe(300_000);
    expect(defaultStaleAfterMs(300)).toBe(900_000);
  });

  it('config: id válido, ausente ou malformado (sem derrubar a API)', () => {
    const base = { sshHost: MX, pollIntervalSeconds: 60, pollingEnabled: true };
    expect(loadJuniperDdosLiberarTrafficConfig({ DDOS_JUNIPER_LIBERAR_SNMP_DEVICE_ID: 'host-31edc946' }, base)).toMatchObject({
      snmpDeviceId: 'host-31edc946',
      configError: null,
      staleAfterMs: 300_000,
    });
    expect(loadJuniperDdosLiberarTrafficConfig({}, base)).toMatchObject({ snmpDeviceId: null, configError: null });
    expect(loadJuniperDdosLiberarTrafficConfig({ DDOS_JUNIPER_LIBERAR_SNMP_DEVICE_ID: 'x; drop' }, base)).toMatchObject({
      snmpDeviceId: null,
      configError: expect.any(String),
    });
  });
});
