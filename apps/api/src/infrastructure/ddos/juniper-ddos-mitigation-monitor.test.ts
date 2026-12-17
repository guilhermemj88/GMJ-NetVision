import { describe, expect, it } from 'vitest';
import type { Alarm, HostRecord } from '@gmj/shared';
import { makeHost, makeInterface } from '../../test-fixtures';
import type { AlarmNotificationTransport, NetworkAlarmEvent } from '../alarms/n8n-alarm-transport';
import type { MediaDeliveryOutcome } from '../media/n8n-media-transport';
import { DEFAULT_DDOS_LIBERAR_SCRIPT_PATH, REVIEWED_DDOS_LIBERAR_SCRIPT_SHA256 } from './juniper-ddos-liberar-parser';
import { checksumOutput } from './juniper-ddos-liberar.fixtures';
import { JuniperDdosLiberarService, type JuniperDdosLiberarConfig } from './juniper-ddos-liberar-service';
import { JuniperDdosLiberarTrafficService } from './juniper-ddos-liberar-traffic';
import { InMemoryJuniperDdosAlarmSink } from './juniper-ddos-alarm-sink';
import { InMemoryJuniperDdosMitigationStore } from './juniper-ddos-mitigation-store';
import { JuniperDdosMitigationMonitor, loadJuniperDdosMonitorConfig, type JuniperDdosMonitorConfig } from './juniper-ddos-mitigation-monitor';
import { JunosExecError, type JunosExecSessionFactory } from './junos-exec-session';

const D = 'DESVIADO (mitigacao)';
const line = (c: string, i: string, m: string, s: string) => `${c.padEnd(20)} ${i.padEnd(12)} ${m.padEnd(11)} ${s}`;
const output = (rows: Array<[string, string, string, string]>) =>
  [
    line('CLIENTE', 'INTERFACE', 'MODO', 'SITUACAO'),
    ...(rows.length ? rows.map((r) => line(...r)) : ['Nenhum cliente cadastrado.']),
    '',
    'Para tirar da mitigacao: op ddos_liberar cliente <CLIENTE>',
    '',
  ].join('\n');

const NORMAL_ALL: Array<[string, string, string, string]> = [
  ['CETRO', 'ae0.3530', 'desviar', 'normal'],
  ['SUPERNET', 'ae0.3078', 'desviar', 'normal'],
  ['TITAMNET', 'ae0.3505', 'observar', 'normal'],
];
const withCetro = (situacao: string) => NORMAL_ALL.map((r) => (r[0] === 'CETRO' ? ([r[0], r[1], r[2], situacao] as [string, string, string, string]) : r));

const MX = '45.168.203.250';

function mx204(): HostRecord {
  const now = new Date().toISOString();
  return makeHost({
    id: 'host-mx204',
    hostname: 'VTA-MX204-BGP-01',
    vendor: 'JUNIPER',
    managementIp: MX,
    interfaces: [
      makeInterface({ id: 'if-623', deviceId: 'host-mx204', name: 'ae0.3530', ifIndex: 623, rxBps: 39_590, txBps: 68_961_749, telemetryAvailable: true, telemetryUpdatedAt: now }),
      makeInterface({ id: 'if-704', deviceId: 'host-mx204', name: 'ae0.3078', ifIndex: 704, rxBps: 256_636_991, txBps: 2_113_919_637, telemetryAvailable: true, telemetryUpdatedAt: now }),
      makeInterface({ id: 'if-624', deviceId: 'host-mx204', name: 'ae0.3505', ifIndex: 624, rxBps: 1, txBps: 2, telemetryAvailable: true, telemetryUpdatedAt: now }),
    ],
  });
}

const LIBERAR_CONFIG: JuniperDdosLiberarConfig = {
  enabled: true,
  deviceLabel: 'BHE-VTA-MX204-BGP-01',
  sshHost: MX,
  sshPort: 2222,
  sshUsername: 'guilherme',
  privateKeyPath: '/etc/netvision/keys/mx204-ddos/id_ed25519',
  reviewedScriptSha256: REVIEWED_DDOS_LIBERAR_SCRIPT_SHA256,
  scriptPath: DEFAULT_DDOS_LIBERAR_SCRIPT_PATH,
  hostKeySha256: `SHA256:${'A'.repeat(43)}`,
  cooldownMs: 30_000,
  evidenceBytes: 65_536,
};

type Mode = 'ok' | 'http500' | 'timeout' | 'network' | 'no-channel' | 'throw';

/** Transporte simulado: guarda o que SERIA enviado; nenhuma rede. */
class FakeTransport implements AlarmNotificationTransport {
  readonly calls: Array<{ event: NetworkAlarmEvent; alarm: Alarm }> = [];
  mode: Mode = 'ok';
  async publish(event: NetworkAlarmEvent, alarm: Alarm): Promise<MediaDeliveryOutcome> {
    this.calls.push({ event, alarm });
    const base = { event, skipped: false, ok: false, latencyMs: 1 };
    switch (this.mode) {
      case 'ok':
        return { ...base, ok: true, httpStatus: 200, safeError: null };
      case 'http500':
        return { ...base, httpStatus: 500, safeError: 'Webhook respondeu HTTP 500' };
      case 'timeout':
        return { ...base, httpStatus: null, safeError: 'Timeout ao chamar o webhook' };
      case 'network':
        return { ...base, httpStatus: null, safeError: 'Falha de rede ao chamar o webhook' };
      case 'no-channel':
        return { ...base, skipped: true, httpStatus: null, safeError: 'Webhook não configurado' };
      case 'throw':
        throw new Error('banco caiu ao registrar o log');
    }
  }
  sent() {
    return this.calls.map((call) => `${call.event === 'NETWORK_ALARM_RESOLVED' ? 'SAIDA' : 'ENTRADA'}:${call.alarm.metricKey}`);
  }
}

interface Harness {
  monitor: JuniperDdosMitigationMonitor;
  liberar: JuniperDdosLiberarService;
  store: InMemoryJuniperDdosMitigationStore;
  alarms: InMemoryJuniperDdosAlarmSink;
  transport: FakeTransport;
  clock(): number;
  advance(ms: number): void;
  commands: string[];
  setOutput(rows: Array<[string, string, string, string]> | string): void;
  fail(error: Error | null): void;
  checksum(sha: string): void;
  cycle(): Promise<void>;
}

function harness(options: {
  monitor?: Partial<JuniperDdosMonitorConfig>;
  store?: InMemoryJuniperDdosMitigationStore;
  alarms?: InMemoryJuniperDdosAlarmSink;
  transport?: FakeTransport;
  control?: { monitorEnabled: boolean; mediaEnabled: boolean } | null;
  /** false = Central desligada (padrão de produção). */
  central?: boolean;
  startAt?: string;
  host?: HostRecord | null;
} = {}): Harness {
  let stdout = output(NORMAL_ALL);
  let failure: Error | null = null;
  let sha = REVIEWED_DDOS_LIBERAR_SCRIPT_SHA256;
  const commands: string[] = [];
  const session: JunosExecSessionFactory = async (_target, work) => {
    if (failure) throw failure;
    return work(async (command) => {
      commands.push(command);
      return {
        command,
        stdout: command.startsWith('file checksum') ? checksumOutput(DEFAULT_DDOS_LIBERAR_SCRIPT_PATH, sha) : stdout,
        stderr: '',
        exitCode: 0,
      };
    });
  };
  let clock = Date.parse(options.startAt ?? '2026-11-25T10:00:00.000Z');
  const liberar = new JuniperDdosLiberarService({
    config: LIBERAR_CONFIG,
    session,
    readPrivateKey: async () => Buffer.from('k'),
    now: () => clock,
  });
  const traffic = new JuniperDdosLiberarTrafficService({
    config: { snmpDeviceId: 'host-mx204', sshHost: MX, pollingEnabled: true, staleAfterMs: 3_600_000_000 },
    liberar,
    hosts: { getHost: async () => (options.host === undefined ? mx204() : options.host) },
  });
  const store = options.store ?? new InMemoryJuniperDdosMitigationStore();
  const alarms = options.alarms ?? new InMemoryJuniperDdosAlarmSink();
  const transport = options.transport ?? new FakeTransport();
  if (options.control !== null && !options.store) {
    store.controlRow = { monitorEnabled: true, mediaEnabled: true, updatedAt: null, updatedBy: null, ...options.control };
  }
  const prefix = `evt-${Math.random().toString(36).slice(2, 8)}`;
  let ids = 0;
  const monitor = new JuniperDdosMitigationMonitor({
    config: {
      enabled: true,
      intervalMs: 30_000,
      mediaEnabled: true,
      severity: 'MAJOR',
      deviceId: 'host-mx204',
      deviceLabel: 'BHE-VTA-MX204-BGP-01',
      ...options.monitor,
    },
    liberar,
    traffic,
    store,
    alarms: options.central === false ? null : alarms,
    transport,
    now: () => new Date(clock),
    newId: () => `${prefix}-${++ids}`,
  });
  return {
    monitor,
    liberar,
    store,
    alarms,
    transport,
    clock: () => clock,
    advance: (ms) => {
      clock += ms;
    },
    commands,
    setOutput: (rows) => {
      stdout = typeof rows === 'string' ? rows : output(rows);
    },
    fail: (error) => {
      failure = error;
    },
    checksum: (value) => {
      sha = value;
    },
    cycle: async () => {
      clock += 30_000;
      await monitor.tick();
    },
  };
}

const kinds = (store: InMemoryJuniperDdosMitigationStore) => store.events.map((event) => `${event.kind}:${event.cliente}`);

describe('monitor de mitigação Juniper: baseline e transições', () => {
  it('primeira coleta = baseline sem alerta; depois entrada e recuperação geram UM alarme e duas notificações', async () => {
    const h = harness();
    await h.cycle(); // baseline: todos normais
    expect(kinds(h.store)).toEqual(['BASELINE:']);
    expect(h.alarms.alarms).toEqual([]);
    expect((await h.monitor.status()).state).toBe('OK');

    h.setOutput(withCetro(D));
    await h.cycle(); // entrada
    expect(kinds(h.store)).toEqual(['BASELINE:', 'ENTRY:CETRO']);
    expect(h.alarms.alarms).toHaveLength(1);
    const alarm = h.alarms.alarms[0]!;
    expect(alarm).toMatchObject({ type: 'JUNIPER_DDOS_MITIGATION', severity: 'MAJOR', deviceId: 'host-mx204', interfaceId: 'if-623', endedAt: null });
    expect(alarm.message).toContain('CETRO ENTROU em mitigação, detectado em 25/11/2026, 07:01:00');
    expect(alarm.message).toContain('(normal → DESVIADO (mitigacao)) · ae0.3530 · RX 0,04 Mbps / TX 68,96 Mbps (SNMP)');
    expect(alarm).toMatchObject({ currentValue: 0.04, unit: 'Mbps (RX)' });
    expect(alarm.metadata?.ddos).toMatchObject({
      cliente: 'CETRO',
      interfaces: ['ae0.3530'],
      fromSituacao: 'normal',
      toSituacao: D,
      baseline: false,
      snmpInterfaceName: 'ae0.3530',
      rxBps: 39_590,
      txBps: 68_961_749,
    });
    const entry = h.store.events[1]!;
    expect(entry).toMatchObject({ alertStatus: 'ALARM_OPENED', alarmId: alarm.id, snmpInterfaceName: 'ae0.3530', rxBps: 39_590, txBps: 68_961_749 });
    expect(entry.sampleAt).toBeInstanceOf(Date);
    expect(h.transport.sent()).toEqual(['ENTRADA:ddos:CETRO']);
    expect((await h.monitor.status()).divertedClients).toEqual(['CETRO']);

    await h.cycle(); // mesmo estado: nada
    await h.cycle();
    expect(kinds(h.store)).toEqual(['BASELINE:', 'ENTRY:CETRO']);
    expect(h.alarms.alarms).toHaveLength(1);
    expect(h.transport.calls).toHaveLength(1);

    h.setOutput(withCetro('normal'));
    await h.cycle(); // recuperação
    expect(kinds(h.store)).toEqual(['BASELINE:', 'ENTRY:CETRO', 'RECOVERY:CETRO']);
    expect(alarm.endedAt).not.toBeNull();
    expect(alarm.metadata?.ddos?.recovery).toMatchObject({ reason: 'NORMAL', toSituacao: 'normal' });
    expect(alarm.message).toContain('CETRO SAIU da mitigação, detectado em ');
    expect(alarm.message).toContain('(DESVIADO (mitigacao) → normal)');
    expect(alarm.message).not.toContain('ENTROU');
    expect(h.store.events[2]).toMatchObject({ alertStatus: 'ALARM_RESOLVED', alarmId: alarm.id, fromSituacao: D, toSituacao: 'normal' });
    expect(h.transport.sent()).toEqual(['ENTRADA:ddos:CETRO', 'SAIDA:ddos:CETRO']);
    expect(h.store.notifications.map((n) => [n.kind, n.status, n.attempts])).toEqual([['ENTRY', 'SENT', 1], ['RECOVERY', 'SENT', 1]]);
    expect((await h.monitor.status()).divertedClients).toEqual([]);

    await h.cycle();
    expect(h.store.events).toHaveLength(3);
  });

  it('cliente já desviado na primeira coleta: alarme na Central SEM notificação de mídia (sem alerta histórico falso)', async () => {
    const h = harness();
    h.setOutput(withCetro(D));
    await h.cycle();
    expect(kinds(h.store)).toEqual(['BASELINE_DIVERTED:CETRO', 'BASELINE:']);
    expect(h.alarms.alarms[0]!.metadata?.ddos?.baseline).toBe(true);
    expect(h.store.notifications).toEqual([]);
    expect(h.transport.calls).toEqual([]);
    expect((await h.monitor.status()).clients.find((c) => c.cliente === 'CETRO')).toMatchObject({ diverted: true, startKnown: false });
    // Recuperação depois é real e notifica.
    h.setOutput(withCetro('normal'));
    await h.cycle();
    expect(h.transport.sent()).toEqual(['SAIDA:ddos:CETRO']);
    expect(h.transport.calls[0]!.alarm.message).toContain('Início da mitigação: desconhecido (já estava ativa na primeira coleta)');
  });

  it('primeira saída sem clientes registra baseline; a 1ª entrada depois disso NOTIFICA', async () => {
    const h = harness();
    h.setOutput([]);
    await h.cycle();
    expect(kinds(h.store)).toEqual(['BASELINE:']);
    h.setOutput([['CETRO', 'ae0.3530', 'desviar', D]]);
    await h.cycle();
    expect(kinds(h.store)).toEqual(['BASELINE:', 'ENTRY:CETRO']);
    expect(h.transport.calls).toHaveLength(1);
  });
});

describe('monitor de mitigação Juniper: falhas nunca viram recuperação', () => {
  it.each([
    ['SSH indisponível', (h: Harness) => h.fail(new JunosExecError('SSH_UNAVAILABLE', 'connect ETIMEDOUT')), 'SSH_UNAVAILABLE'],
    ['timeout', (h: Harness) => h.fail(new JunosExecError('TIMEOUT', 'Tempo esgotado')), 'TIMEOUT'],
    ['host key diferente', (h: Harness) => h.fail(new JunosExecError('HOST_KEY_MISMATCH', 'x')), 'HOST_KEY_MISMATCH'],
    ['script alterado (hash)', (h: Harness) => h.checksum('b'.repeat(64)), 'SCRIPT_CHANGED'],
    ['saída inválida', (h: Harness) => h.setOutput('erro qualquer sem tabela\n'), 'OUTPUT_UNRECOGNIZED'],
    ['saída vazia', (h: Harness) => h.setOutput(''), 'OUTPUT_UNRECOGNIZED'],
  ] as const)('%s: COLLECTION_UNAVAILABLE, alarme continua aberto, nenhuma recuperação', async (_name, breakIt, code) => {
    const h = harness();
    await h.cycle();
    h.setOutput(withCetro(D));
    await h.cycle();
    const alarm = h.alarms.alarms[0]!;
    breakIt(h);
    await h.cycle();
    await h.cycle();
    const status = await h.monitor.status();
    expect(status).toMatchObject({ state: 'COLLECTION_UNAVAILABLE', lastFailureCode: code, consecutiveFailures: 2 });
    expect(status.unavailableSince).toBeTruthy();
    expect(alarm.endedAt).toBeNull();
    expect(kinds(h.store)).toEqual(['BASELINE:', 'ENTRY:CETRO', 'COLLECTION_UNAVAILABLE:']);
    expect(h.store.events.at(-1)).toMatchObject({ detail: code });
    expect(h.transport.calls).toHaveLength(1);
    // Volta a coleta com o MESMO estado: nada acontece; com normal: recuperação real.
    h.fail(null);
    h.checksum(REVIEWED_DDOS_LIBERAR_SCRIPT_SHA256);
    h.setOutput(withCetro(D));
    await h.cycle();
    expect((await h.monitor.status()).state).toBe('OK');
    expect(kinds(h.store)).toEqual(['BASELINE:', 'ENTRY:CETRO', 'COLLECTION_UNAVAILABLE:', 'COLLECTION_RESTORED:']);
    h.setOutput(withCetro('normal'));
    await h.cycle();
    expect(kinds(h.store).at(-1)).toBe('RECOVERY:CETRO');
  });

  it('hash alterado: o script NÃO é executado (só o checksum sai pelo canal)', async () => {
    const h = harness();
    h.checksum('c'.repeat(64));
    await h.cycle();
    expect(h.commands).toEqual(['file checksum sha-256 /var/db/scripts/op/ddos_liberar.py']);
    expect(kinds(h.store)).toEqual(['COLLECTION_UNAVAILABLE:']);
  });

  it('saída incompleta (linha não interpretada) não recupera cliente ausente', async () => {
    const h = harness();
    h.setOutput([['ORFAO', '-', 'sem macro', D]]);
    await h.cycle();
    const partial = [line('CLIENTE', 'INTERFACE', 'MODO', 'SITUACAO'), 'linha estranha sem colunas', ''].join('\n');
    h.setOutput(partial);
    await h.cycle();
    expect(kinds(h.store)).toEqual(['BASELINE_DIVERTED:ORFAO', 'BASELINE:', 'COLLECTION_UNAVAILABLE:']);
    expect((await h.monitor.status()).divertedClients).toEqual(['ORFAO']);
  });

  it('situação com literal desconhecido: sem transição, estado anterior mantido', async () => {
    const h = harness();
    await h.cycle();
    h.setOutput(withCetro('liberando'));
    await h.cycle();
    expect(kinds(h.store)).toEqual(['BASELINE:']);
  });
});

describe('monitor de mitigação Juniper: persistência e restart', () => {
  it('após restart (novo processo, mesmo banco) não há falso alerta; a próxima transição é detectada', async () => {
    const store = new InMemoryJuniperDdosMitigationStore();
    const alarms = new InMemoryJuniperDdosAlarmSink();
    store.controlRow = { monitorEnabled: true, mediaEnabled: true, updatedAt: null, updatedBy: null };
    const first = harness({ store, alarms });
    await first.cycle();
    first.setOutput(withCetro(D));
    await first.cycle();
    expect(alarms.alarms).toHaveLength(1);

    const transport = new FakeTransport();
    const second = harness({ store, alarms, transport, startAt: '2026-11-25T11:00:00.000Z' }); // "restart": memória zerada, banco preservado
    second.setOutput(withCetro(D));
    await second.cycle();
    expect(kinds(store)).toEqual(['BASELINE:', 'ENTRY:CETRO']);
    expect(transport.calls).toEqual([]);
    second.setOutput(withCetro('normal'));
    await second.cycle();
    expect(kinds(store)).toEqual(['BASELINE:', 'ENTRY:CETRO', 'RECOVERY:CETRO']);
    expect(alarms.alarms[0]!.endedAt).not.toBeNull();
    expect(transport.sent()).toEqual(['SAIDA:ddos:CETRO']);
  });

  it('banco cai ao gravar a entrada: alarme já aberto é reaproveitado, UM evento e UMA notificação', async () => {
    const h = harness();
    await h.cycle();
    h.setOutput(withCetro(D));
    h.store.failNextCommits = 1;
    await h.cycle();
    expect(kinds(h.store)).toEqual(['BASELINE:']);
    expect(h.transport.calls).toEqual([]);
    await h.cycle();
    await h.cycle();
    expect(h.alarms.alarms).toHaveLength(1);
    expect(kinds(h.store)).toEqual(['BASELINE:', 'ENTRY:CETRO']);
    expect(h.store.events.at(-1)).toMatchObject({ alertStatus: 'ALARM_ALREADY_OPEN' });
    expect(h.transport.calls).toHaveLength(1);
  });

  it('banco cai ao gravar a saída: UM evento de recuperação e UMA notificação', async () => {
    const h = harness();
    await h.cycle();
    h.setOutput(withCetro(D));
    await h.cycle();
    h.setOutput(withCetro('normal'));
    h.store.failNextCommits = 1;
    await h.cycle();
    await h.cycle();
    await h.cycle();
    expect(kinds(h.store)).toEqual(['BASELINE:', 'ENTRY:CETRO', 'RECOVERY:CETRO']);
    expect(h.transport.sent()).toEqual(['ENTRADA:ddos:CETRO', 'SAIDA:ddos:CETRO']);
    expect(h.alarms.alarms[0]!.endedAt).not.toBeNull();
  });

  it('alarme aberto que ficou sem entrada gravada e o cliente já saiu: fecha na Central, sem Telegram', async () => {
    const h = harness();
    await h.cycle();
    h.setOutput(withCetro(D));
    h.store.failNextCommits = 1;
    await h.cycle();
    expect(h.alarms.alarms[0]!.endedAt).toBeNull();
    h.setOutput(withCetro('normal'));
    await h.cycle();
    expect(h.alarms.alarms[0]!.endedAt).not.toBeNull();
    expect(kinds(h.store)).toEqual(['BASELINE:']);
    expect(h.transport.calls).toEqual([]);
  });

  it('banco fora do ar: nenhuma coleta, nenhum SSH; volta e segue do estado gravado', async () => {
    const h = harness();
    await h.cycle();
    const executed = h.commands.length;
    h.store.down = true;
    h.setOutput(withCetro(D));
    await h.cycle();
    expect(h.commands.length).toBe(executed);
    expect((await h.monitor.status()).state).toBe('CONTROL_UNAVAILABLE');
    h.store.down = false;
    await h.cycle();
    expect(kinds(h.store)).toEqual(['BASELINE:', 'ENTRY:CETRO']);
    expect(h.transport.calls).toHaveLength(1);
  });

  it('falha de coleta aberta sobrevive ao restart: não é registrada de novo e o retorno fecha o período', async () => {
    const store = new InMemoryJuniperDdosMitigationStore();
    store.controlRow = { monitorEnabled: true, mediaEnabled: true, updatedAt: null, updatedBy: null };
    const first = harness({ store });
    await first.cycle();
    first.fail(new JunosExecError('TIMEOUT', 'x'));
    await first.cycle();
    const second = harness({ store, startAt: '2026-11-25T11:00:00.000Z' });
    expect((await second.monitor.status())).toMatchObject({ state: 'COLLECTION_UNAVAILABLE', lastFailureCode: 'TIMEOUT' });
    second.fail(new JunosExecError('SSH_UNAVAILABLE', 'x'));
    await second.cycle();
    second.fail(null);
    await second.cycle();
    expect(kinds(store)).toEqual(['BASELINE:', 'COLLECTION_UNAVAILABLE:', 'COLLECTION_RESTORED:']);
    expect((await second.monitor.status()).state).toBe('OK');
  });
});

describe('monitor de mitigação Juniper: saída cortada', () => {
  const header = line('CLIENTE', 'INTERFACE', 'MODO', 'SITUACAO');

  it.each([
    ['só o cabeçalho', `${header}\n`],
    ['sem a última linha do script', [header, line('SUPERNET', 'ae0.3078', 'desviar', 'normal'), ''].join('\n')],
    ['cortada no meio de uma linha', [header, line('SUPERNET', 'ae0.3078', 'desviar', 'normal'), 'CETRO    ae0.'].join('\n')],
  ])('%s: nenhuma recuperação presumida; período registrado como OUTPUT_INCOMPLETE', async (_name, stdout) => {
    const h = harness();
    await h.cycle();
    h.setOutput(withCetro(D));
    await h.cycle();
    h.setOutput(stdout);
    await h.cycle();
    expect(kinds(h.store)).toEqual(['BASELINE:', 'ENTRY:CETRO', 'COLLECTION_UNAVAILABLE:']);
    expect(h.store.events.at(-1)).toMatchObject({ detail: 'OUTPUT_INCOMPLETE' });
    expect(h.alarms.alarms[0]!.endedAt).toBeNull();
    expect((await h.monitor.status())).toMatchObject({ state: 'COLLECTION_UNAVAILABLE', divertedClients: ['CETRO'] });
    expect(h.transport.sent()).toEqual(['ENTRADA:ddos:CETRO']);
  });

  it('a linha que chegou inteira ainda vale: entrada é avisada mesmo com a saída cortada depois', async () => {
    const h = harness();
    await h.cycle();
    h.setOutput([header, line('CETRO', 'ae0.3530', 'desviar', D), ''].join('\n'));
    await h.cycle();
    expect(kinds(h.store)).toContain('ENTRY:CETRO');
  });

  it('primeira coleta cortada NÃO vira baseline (senão o resto da lista viraria entrada falsa)', async () => {
    const h = harness();
    h.setOutput([header, line('SUPERNET', 'ae0.3078', 'desviar', 'normal'), ''].join('\n'));
    await h.cycle();
    expect(kinds(h.store)).toEqual(['COLLECTION_UNAVAILABLE:']);
    h.setOutput(withCetro(D));
    await h.cycle();
    expect(kinds(h.store)).toEqual(['COLLECTION_UNAVAILABLE:', 'BASELINE_DIVERTED:CETRO', 'BASELINE:', 'COLLECTION_RESTORED:']);
    expect(h.transport.calls).toEqual([]);
  });
});

describe('notificações: entrega, duplicidade e reenvio', () => {
  async function entered(mode: Mode) {
    const h = harness();
    h.transport.mode = mode;
    await h.cycle();
    h.setOutput(withCetro(D));
    await h.cycle();
    return { h, record: h.store.notifications[0]! };
  }

  it('http500: FAILED e nova tentativa com espera crescente, uma única entrega', async () => {
    const mode = 'http500' as const;
    const { h, record } = await entered(mode);
    expect(record).toMatchObject({ status: 'FAILED', attempts: 1 });
    expect(record.nextAttemptAt.getTime() - h.clock()).toBe(60_000);
    await h.cycle(); // 30 s depois: ainda não
    expect(h.transport.calls).toHaveLength(1);
    await h.cycle(); // 60 s: 2ª tentativa
    expect(h.transport.calls).toHaveLength(2);
    expect(h.store.notifications[0]!.nextAttemptAt.getTime() - h.clock()).toBe(120_000);
    h.transport.mode = 'ok';
    h.advance(120_000);
    await h.cycle();
    await h.cycle();
    expect(h.store.notifications[0]).toMatchObject({ status: 'SENT', attempts: 3, error: null });
    expect(h.transport.calls).toHaveLength(3);
  });

  it('n8n fora durante toda a mitigação: entrada e saída saem em ORDEM, uma vez cada, quando ele volta', async () => {
    const { h } = await entered('http500');
    h.setOutput(withCetro('normal'));
    await h.cycle();
    expect(h.store.notifications.map((n) => n.status)).toEqual(['FAILED', 'PENDING']);
    h.transport.mode = 'ok';
    h.advance(600_000);
    await h.cycle();
    expect(h.store.notifications.map((n) => n.status)).toEqual(['SENT', 'SENT']);
    expect(h.transport.sent()).toEqual(['ENTRADA:ddos:CETRO', 'ENTRADA:ddos:CETRO', 'SAIDA:ddos:CETRO']);
  });

  it('a retentativa continua mesmo com o MX204 inacessível', async () => {
    const { h } = await entered('http500');
    h.fail(new JunosExecError('SSH_UNAVAILABLE', 'x'));
    h.transport.mode = 'ok';
    h.advance(60_000);
    await h.cycle();
    expect(h.store.notifications[0]!.status).toBe('SENT');
  });

  it.each(['timeout', 'throw', 'network'] as const)('%s: UNCERTAIN (pode ter chegado) — nunca repete sozinha; ADMIN reenvia uma vez', async (mode) => {
    const { h, record } = await entered(mode);
    expect(record.status).toBe('UNCERTAIN');
    h.advance(3_600_000);
    await h.cycle();
    expect(h.transport.calls).toHaveLength(1);
    h.transport.mode = 'ok';
    const after = await h.monitor.resend(record.id, 'admin');
    expect(after).toMatchObject({ status: 'SENT', resentBy: 'admin', attempts: 2 });
    await expect(h.monitor.resend(record.id, 'admin')).rejects.toMatchObject({ code: 'NOT_RESENDABLE' });
    await h.cycle();
    expect(h.transport.calls).toHaveLength(2);
  });

  it('processo morreu no meio do envio (SENDING órfão): vira UNCERTAIN, sem reenvio automático', async () => {
    const { h } = await entered('ok');
    Object.assign(h.store.notifications[0]!, { status: 'SENDING', lastAttemptAt: new Date(h.clock()) });
    await h.cycle();
    expect(h.store.notifications[0]!.status).toBe('SENDING');
    h.advance(120_000);
    await h.cycle();
    expect(h.store.notifications[0]!.status).toBe('UNCERTAIN');
    expect(h.transport.calls).toHaveLength(1);
  });

  it('canal não configurado: NO_CHANNEL visível, sem tentativa em laço', async () => {
    const { h, record } = await entered('no-channel');
    expect(record.status).toBe('NO_CHANNEL');
    await h.cycle();
    await h.cycle();
    expect(h.transport.calls).toHaveLength(1);
  });

  it('prazo esgotado: EXPIRED, e o reenvio do ADMIN reabre o prazo', async () => {
    const { h, record } = await entered('http500');
    h.advance(6 * 3_600_000);
    await h.cycle();
    expect(h.store.notifications[0]!.status).toBe('EXPIRED');
    h.transport.mode = 'ok';
    expect(await h.monitor.resend(record.id, 'admin')).toMatchObject({ status: 'SENT' });
  });

  it('dois disparos simultâneos da fila entregam uma vez só', async () => {
    const { h } = await entered('http500');
    h.transport.mode = 'ok';
    h.advance(600_000);
    await Promise.all([h.monitor.idle(), h.monitor.idle(), h.monitor.idle()]);
    expect(h.transport.calls).toHaveLength(2); // 1 falha + 1 entrega
  });

  it('reenvio com Telegram desligado é recusado; id inexistente = NOT_FOUND', async () => {
    const { h, record } = await entered('timeout');
    await expect(h.monitor.resend('nao-existe', 'admin')).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await h.monitor.setControl({ mediaEnabled: false }, 'admin');
    await expect(h.monitor.resend(record.id, 'admin')).rejects.toMatchObject({ code: 'MEDIA_OFF' });
    expect(h.transport.calls).toHaveLength(1);
  });

  it('vários clientes: falha de um não segura o outro', async () => {
    const h = harness();
    await h.cycle();
    h.transport.mode = 'http500';
    h.setOutput(withCetro(D));
    await h.cycle();
    h.transport.mode = 'ok';
    h.setOutput(withCetro(D).map((r) => (r[0] === 'SUPERNET' ? [r[0], r[1], r[2], D] : r) as [string, string, string, string]));
    await h.cycle();
    expect(h.store.notifications.map((n) => `${n.cliente}:${n.status}`)).toEqual(['CETRO:FAILED', 'SUPERNET:SENT']);
  });

  it('texto do Telegram no modelo pedido, com o horário da detecção', async () => {
    const { h } = await entered('ok');
    expect(h.transport.calls[0]!.alarm.message).toBe(
      [
        '🚨 DDoS — Mitigação Juniper',
        '',
        'Equipamento: BHE-VTA-MX204-BGP-01',
        'Cliente: CETRO',
        'Interface: ae0.3530',
        'Modo: desviar',
        'Situação: mitigado — DESVIADO (mitigacao)',
        'Detectado em: 25/11/2026, 07:01:00',
        'Última observação anterior: 25/11/2026, 07:00:30',
        'Tráfego: RX 0,04 Mbps / TX 68,96 Mbps (SNMP)',
      ].join('\n'),
    );
    h.setOutput(withCetro('normal'));
    await h.cycle();
    expect(h.transport.calls[1]!.alarm.message).toContain(
      ['✅ DDoS — Fim da mitigação Juniper', '', 'Equipamento: BHE-VTA-MX204-BGP-01', 'Cliente: CETRO'].join('\n'),
    );
    expect(h.transport.calls[1]!.alarm.message).toContain('Situação: normal\nDetectado em: 25/11/2026, 07:01:30\nMitigação detectada em: 25/11/2026, 07:01:00');
    for (const { alarm } of h.transport.calls) expect(JSON.stringify(alarm)).not.toMatch(/ddos_liberar|set |commit|senha|token/i);
  });

  it('a situação decide, não o modo: "desviar" normal não avisa; "observar" DESVIADO avisa', async () => {
    const h = harness();
    await h.cycle();
    expect(h.transport.calls).toEqual([]); // CETRO e SUPERNET em modo desviar, situação normal
    h.setOutput(NORMAL_ALL.map((r) => (r[0] === 'TITAMNET' ? [r[0], r[1], r[2], D] : r) as [string, string, string, string]));
    await h.cycle();
    expect(h.transport.sent()).toEqual(['ENTRADA:ddos:TITAMNET']);
    expect(h.transport.calls[0]!.alarm.message).toContain('Modo: observar');
  });

  it('mudança só de MODO não gera evento nem aviso', async () => {
    const h = harness();
    await h.cycle();
    h.setOutput(NORMAL_ALL.map((r) => (r[0] === 'CETRO' ? [r[0], r[1], 'observar', r[3]] : r) as [string, string, string, string]));
    await h.cycle();
    expect(kinds(h.store)).toEqual(['BASELINE:']);
    expect((await h.monitor.status()).clients.find((c) => c.cliente === 'CETRO')?.modo).toBe('observar');
  });
});

describe('Central de Alertas desligada (padrão)', () => {
  it('fluxo completo sem gravar NENHUM alarme: estado, histórico e Telegram iguais', async () => {
    const h = harness({ central: false });
    await h.cycle();
    h.setOutput(withCetro(D));
    await h.cycle();
    await h.cycle();
    h.setOutput(withCetro('normal'));
    await h.cycle();
    expect(h.alarms.alarms).toEqual([]);
    expect(kinds(h.store)).toEqual(['BASELINE:', 'ENTRY:CETRO', 'RECOVERY:CETRO']);
    expect(h.store.events.slice(1).map((e) => [e.alertStatus, e.alarmId])).toEqual([['CENTRAL_OFF', null], ['CENTRAL_OFF', null]]);
    expect(h.transport.sent()).toEqual(['ENTRADA:ddos:CETRO', 'SAIDA:ddos:CETRO']);
    expect((await h.monitor.status()).centralEnabled).toBe(false);
  });
});

describe('chaves operacionais: independentes e desligadas por padrão', () => {
  it('sem linha no banco: nenhum SSH, nenhuma notificação, mesmo permitido pelo ENV', async () => {
    const h = harness({ control: null });
    h.setOutput(withCetro(D));
    await h.cycle();
    expect(h.commands).toEqual([]);
    expect((await h.monitor.status())).toMatchObject({ state: 'DISABLED', enabled: false, mediaEnabled: false, permitted: { monitor: true, media: true } });
  });

  it('liga o monitor sem o Telegram; depois o Telegram: só os eventos seguintes são enviados', async () => {
    const h = harness({ control: null });
    await h.monitor.setControl({ monitorEnabled: true }, 'admin');
    await h.cycle();
    h.setOutput(withCetro(D));
    await h.cycle();
    expect(h.transport.calls).toEqual([]);
    expect(h.store.notifications[0]).toMatchObject({ kind: 'ENTRY', status: 'MEDIA_OFF' });
    await h.monitor.setControl({ mediaEnabled: true }, 'admin');
    await h.cycle();
    expect(h.transport.calls).toEqual([]); // sem disparo retroativo
    h.setOutput(withCetro('normal'));
    await h.cycle();
    expect(h.transport.sent()).toEqual(['SAIDA:ddos:CETRO']);
    expect(kinds(h.store)).toEqual(['MONITOR_ON:', 'BASELINE:', 'ENTRY:CETRO', 'MEDIA_ON:', 'RECOVERY:CETRO']);
    expect(h.store.events[0]).toMatchObject({ actor: 'admin' });
  });

  it('desligar o Telegram esvazia a fila na hora; religar não dispara o que ficou', async () => {
    const h = harness();
    h.transport.mode = 'http500';
    await h.cycle();
    h.setOutput(withCetro(D));
    await h.cycle();
    await h.monitor.setControl({ mediaEnabled: false }, 'admin');
    expect(h.store.notifications[0]!.status).toBe('MEDIA_OFF');
    h.transport.mode = 'ok';
    await h.monitor.setControl({ mediaEnabled: true }, 'admin');
    h.advance(3_600_000);
    await h.cycle();
    expect(h.transport.calls).toHaveLength(1);
  });

  it('desligar o monitor para o SSH; ao religar, a mudança é avisada com a última observação anterior', async () => {
    const h = harness();
    await h.cycle();
    await h.monitor.setControl({ monitorEnabled: false }, 'admin');
    const executed = h.commands.length;
    h.setOutput(withCetro(D));
    await h.cycle();
    expect(h.commands.length).toBe(executed);
    h.advance(3_600_000);
    await h.monitor.setControl({ monitorEnabled: true }, 'admin');
    await h.cycle();
    expect(h.transport.calls[0]!.alarm.message).toContain('Última observação anterior: 25/11/2026, 07:00:30');
  });

  it('ENV não permite: ligar é recusado; desligar sempre pode', async () => {
    const h = harness({ monitor: { enabled: false, mediaEnabled: false }, control: null });
    await expect(h.monitor.setControl({ monitorEnabled: true }, 'admin')).rejects.toMatchObject({ what: 'MONITOR' });
    await expect(h.monitor.setControl({ mediaEnabled: true }, 'admin')).rejects.toMatchObject({ what: 'MEDIA' });
    await expect(h.monitor.setControl({ monitorEnabled: false, mediaEnabled: false }, 'admin')).resolves.toMatchObject({ state: 'DISABLED' });
    expect(h.store.events).toEqual([]);
  });

  it('ENV permite só o monitor: chave do Telegram ligada no banco não envia', async () => {
    const h = harness({ monitor: { mediaEnabled: false } });
    await h.cycle();
    h.setOutput(withCetro(D));
    await h.cycle();
    expect(h.transport.calls).toEqual([]);
    expect(h.store.notifications[0]!.status).toBe('MEDIA_OFF');
  });

  it('consulta bloqueada com o monitor ligado: estado BLOCKED visível', async () => {
    const h = harness();
    LIBERAR_CONFIG.enabled = false;
    try {
      await h.cycle();
      expect((await h.monitor.status()).state).toBe('BLOCKED');
      expect(h.commands).toEqual([]);
    } finally {
      LIBERAR_CONFIG.enabled = true;
    }
  });
});

describe('monitor de mitigação Juniper: âncora, mídia e agendamento', () => {
  it('cliente sem interface SNMP (sem macro / não encontrada): evento registrado, alarme NÃO criado', async () => {
    const h = harness();
    await h.cycle();
    h.setOutput([...NORMAL_ALL, ['ORFAO', '-', 'sem macro', D]]);
    await h.cycle();
    expect(h.store.events.at(-1)).toMatchObject({ kind: 'ENTRY', cliente: 'ORFAO', alertStatus: 'NO_ALARM_ANCHOR', alarmId: null });
    expect(h.alarms.alarms).toEqual([]);
    // sem âncora não há alarme na Central, mas o Telegram sai
    expect(h.transport.sent()).toEqual(['ENTRADA:ddos:ORFAO']);
    expect(h.transport.calls[0]!.alarm).toMatchObject({ interfaceId: '', interfaceName: 'sem interface', id: h.store.events.at(-1)!.id });
  });

  it('inventário indisponível: evento registrado sem âncora (tráfego é contexto, não bloqueia)', async () => {
    const h = harness({ host: null });
    await h.cycle();
    h.setOutput(withCetro(D));
    await h.cycle();
    expect(h.store.events.at(-1)).toMatchObject({ kind: 'ENTRY', alertStatus: 'NO_ALARM_ANCHOR', rxBps: null });
  });

  it('monitor desligado: nada processado, mesmo com coleta manual', async () => {
    const h = harness({ monitor: { enabled: false } });
    h.setOutput(withCetro(D));
    await h.liberar.refresh({ username: 'op' });
    await h.monitor.idle();
    expect(h.store.events).toEqual([]);
    expect((await h.monitor.status()).state).toBe('DISABLED');
  });

  it('coleta MANUAL também alimenta o monitor; a agendada não consome o intervalo mínimo do botão', async () => {
    const h = harness();
    await h.liberar.refresh({ username: 'op' });
    await h.monitor.idle();
    expect(kinds(h.store)).toEqual(['BASELINE:']);
    expect((await h.liberar.status()).cooldownRemainingSeconds).toBeGreaterThan(0);
    const before = (await h.liberar.status()).cooldownRemainingSeconds;
    h.setOutput(withCetro(D));
    await h.monitor.tick(); // agendada, dentro do intervalo do botão: executa mesmo assim
    expect(kinds(h.store)).toEqual(['BASELINE:', 'ENTRY:CETRO']);
    expect((await h.liberar.status()).cooldownRemainingSeconds).toBe(before);
  });

  it('só os dois comandos da allowlist saem pelo canal, em qualquer ciclo', async () => {
    const h = harness();
    await h.cycle();
    h.setOutput(withCetro(D));
    await h.cycle();
    expect(new Set(h.commands)).toEqual(new Set(['file checksum sha-256 /var/db/scripts/op/ddos_liberar.py', 'op ddos_liberar.py']));
  });

  it('start() agenda no intervalo configurado só se ligado; stop() cancela', async () => {
    const scheduled: Array<{ ms: number }> = [];
    const cleared: unknown[] = [];
    const timers = {
      setInterval: (_handler: () => void, ms: number) => {
        const handle = { ms };
        scheduled.push(handle);
        return handle;
      },
      clearInterval: (handle: unknown) => cleared.push(handle),
    };
    const store = new InMemoryJuniperDdosMitigationStore();
    const liberarStub = { collectScheduled: async () => null, onCollection: () => undefined };
    const make = (enabled: boolean) =>
      new JuniperDdosMitigationMonitor({
        config: { enabled, intervalMs: 45_000, mediaEnabled: false, severity: 'MAJOR', deviceId: null, deviceLabel: 'MX' },
        liberar: liberarStub,
        traffic: null,
        store,
        alarms: null,
        transport: null,
        timers,
      });
    make(false).start();
    expect(scheduled).toEqual([]);
    const on = make(true);
    on.start();
    on.start();
    expect(scheduled).toEqual([{ ms: 45_000 }]);
    on.stop();
    expect(cleared).toEqual([{ ms: 45_000 }]);
  });

  it('config: padrões seguros e valores inválidos voltam ao padrão', () => {
    const opts = { deviceId: 'host-mx204', deviceLabel: 'MX' };
    expect(loadJuniperDdosMonitorConfig({}, opts)).toMatchObject({
      enabled: false,
      intervalMs: 60_000,
      mediaEnabled: false,
      severity: 'MAJOR',
      configError: null,
    });
    expect(
      loadJuniperDdosMonitorConfig(
        {
          DDOS_JUNIPER_LIBERAR_MONITOR_ENABLED: 'true',
          DDOS_JUNIPER_LIBERAR_MONITOR_INTERVAL_SECONDS: '60',
          DDOS_JUNIPER_LIBERAR_ALERT_SEVERITY: 'CRITICAL',
          DDOS_JUNIPER_LIBERAR_ALERT_MEDIA_ENABLED: 'true',
        },
        opts,
      ),
    ).toMatchObject({ enabled: true, intervalMs: 60_000, severity: 'CRITICAL', mediaEnabled: true });
    const bad = loadJuniperDdosMonitorConfig(
      { DDOS_JUNIPER_LIBERAR_MONITOR_INTERVAL_SECONDS: '5', DDOS_JUNIPER_LIBERAR_ALERT_SEVERITY: 'URGENTE', DDOS_JUNIPER_LIBERAR_MONITOR_ENABLED: 'yes' },
      opts,
    );
    expect(bad).toMatchObject({ enabled: false, intervalMs: 60_000, severity: 'MAJOR' });
    expect(bad.configError).toContain('INTERVAL');
    expect(bad.configError).toContain('SEVERITY');
  });
});

describe('monitor de mitigação Juniper: concorrência, fila e timeout', () => {
  /** Sessão SSH falsa controlada: cada chamada espera `release()` (ou falha). */
  function gatedSession() {
    let sessions = 0;
    let release: (() => void) | null = null;
    let reject: ((error: Error) => void) | null = null;
    const session: JunosExecSessionFactory = async (_target, work) => {
      sessions++;
      await new Promise<void>((resolve, rejectGate) => {
        release = resolve;
        reject = rejectGate;
      });
      return work(async (command) => ({
        command,
        stdout: command.startsWith('file checksum') ? checksumOutput(DEFAULT_DDOS_LIBERAR_SCRIPT_PATH, REVIEWED_DDOS_LIBERAR_SCRIPT_SHA256) : output(withCetro(D)),
        stderr: '',
        exitCode: 0,
      }));
    };
    return {
      session,
      sessions: () => sessions,
      release: () => release?.(),
      fail: (error: Error) => reject?.(error),
    };
  }

  function build(session: JunosExecSessionFactory) {
    const liberar = new JuniperDdosLiberarService({ config: LIBERAR_CONFIG, session, readPrivateKey: async () => Buffer.from('k') });
    const store = new InMemoryJuniperDdosMitigationStore();
    store.controlRow = { monitorEnabled: true, mediaEnabled: false, updatedAt: null, updatedBy: null };
    const monitor = new JuniperDdosMitigationMonitor({
      config: { enabled: true, intervalMs: 60_000, mediaEnabled: false, severity: 'MAJOR', deviceId: 'host-mx204', deviceLabel: 'MX' },
      liberar,
      traffic: null,
      store,
      alarms: new InMemoryJuniperDdosAlarmSink(),
      transport: new FakeTransport(),
    });
    return { liberar, store, monitor };
  }

  const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

  it('consulta manual durante a agendada (e vice-versa) usa a MESMA coleta: uma única sessão SSH', async () => {
    const gate = gatedSession();
    const { liberar, monitor, store } = build(gate.session);
    const scheduled = monitor.tick();
    await settle();
    const manual = liberar.refresh({ username: 'op' });
    await settle();
    expect(gate.sessions()).toBe(1);
    gate.release();
    await Promise.all([scheduled, manual]);
    expect(gate.sessions()).toBe(1);
    expect(store.events.map((event) => event.kind)).toEqual(['BASELINE_DIVERTED', 'BASELINE']);
  });

  it('sem fila: disparos que chegam com o ciclo anterior em andamento são descartados, não empilhados', async () => {
    const gate = gatedSession();
    const { monitor } = build(gate.session);
    const first = monitor.tick();
    await settle();
    await monitor.tick();
    await monitor.tick();
    await monitor.tick();
    expect(gate.sessions()).toBe(1);
    expect(monitor.skipped).toBe(3);
    expect((await monitor.status()).skippedCycles).toBe(3);
    gate.release();
    await first;
    // terminado o ciclo, o próximo disparo volta a executar normalmente
    const next = monitor.tick();
    await settle();
    expect(gate.sessions()).toBe(2);
    gate.release();
    await next;
  });

  it('timeout do SSH: ciclo encerra com falha controlada (COLLECTION_UNAVAILABLE), sem recuperação e sem travar o próximo', async () => {
    const gate = gatedSession();
    const { monitor, store } = build(gate.session);
    const baseline = monitor.tick();
    await settle();
    gate.release();
    await baseline;
    expect(store.events.map((event) => event.kind)).toEqual(['BASELINE_DIVERTED', 'BASELINE']);

    const slow = monitor.tick();
    await settle();
    gate.fail(new JunosExecError('TIMEOUT', 'Tempo esgotado na consulta ao Juniper'));
    await slow;
    const status = await monitor.status();
    expect(status).toMatchObject({ state: 'COLLECTION_UNAVAILABLE', lastFailureCode: 'TIMEOUT', divertedClients: ['CETRO'] });
    expect(store.events.map((event) => event.kind)).toEqual(['BASELINE_DIVERTED', 'BASELINE', 'COLLECTION_UNAVAILABLE']);
    const after = monitor.tick();
    await settle();
    expect(gate.sessions()).toBe(3);
    gate.release();
    await after;
    expect((await monitor.status()).state).toBe('OK');
  });

  it('o timeout da sessão SSH da API (45 s) é menor que o intervalo padrão (60 s)', async () => {
    const routes = await import('node:fs').then((fs) =>
      fs.readFileSync(new URL('../../routes.ts', import.meta.url), 'utf8'),
    );
    const match = /createJunosExecSessionFactory\(\{ timeoutMs: ([\d_]+),/.exec(routes);
    expect(match).not.toBeNull();
    const timeoutMs = Number(match![1]!.replace(/_/g, ''));
    expect(timeoutMs).toBe(45_000);
    expect(timeoutMs).toBeLessThan(loadJuniperDdosMonitorConfig({}, { deviceId: null, deviceLabel: 'MX' }).intervalMs);
  });
});

describe('monitor de mitigação Juniper: cliente sem interface SNMP continua visível', () => {
  it('sem âncora: evento persistido, estado DIVERTED, listado em "em mitigação agora"; a saída também é registrada', async () => {
    const h = harness();
    await h.cycle();
    h.setOutput([...NORMAL_ALL, ['ORFAO', '-', 'sem macro', D]]);
    await h.cycle();
    let status = await h.monitor.status();
    expect(status.divertedClients).toEqual(['ORFAO']);
    expect(status.recentEvents[0]).toMatchObject({ kind: 'ENTRY', cliente: 'ORFAO', interfaces: ['-'], alertStatus: 'NO_ALARM_ANCHOR' });
    expect(h.store.states.get('ORFAO')).toMatchObject({ state: 'DIVERTED', alarmId: null });
    expect(h.alarms.alarms).toEqual([]);
    // nunca é associado a outra interface (nem à física ae0)
    expect(h.store.events.at(-1)).toMatchObject({ snmpInterfaceId: null, snmpInterfaceName: null });

    h.setOutput(NORMAL_ALL); // term retirado: 1ª saída completa só confirma a ausência
    await h.cycle();
    status = await h.monitor.status();
    expect(status.divertedClients).toEqual(['ORFAO']); // desviado segue visível até a confirmação
    expect(status.recentEvents[0]).not.toMatchObject({ kind: 'RECOVERY', cliente: 'ORFAO' });
    expect(h.store.states.get('ORFAO')).toMatchObject({ state: 'DIVERTED', present: false });
    await h.cycle(); // 2ª saída completa sem ele confirma a recuperação
    status = await h.monitor.status();
    expect(status.divertedClients).toEqual([]);
    expect(status.recentEvents[0]).toMatchObject({ kind: 'RECOVERY', cliente: 'ORFAO', reason: 'NOT_LISTED', alertStatus: 'NO_OPEN_ALARM' });
  });
});
