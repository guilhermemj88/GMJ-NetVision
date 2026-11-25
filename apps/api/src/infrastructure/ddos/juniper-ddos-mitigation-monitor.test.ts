import { describe, expect, it } from 'vitest';
import type { Alarm, HostRecord } from '@gmj/shared';
import { makeHost, makeInterface } from '../../test-fixtures';
import type { AlarmNotifier } from '../../application/alarm-notification-service';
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

class FakeNotifier implements AlarmNotifier {
  readonly calls: Array<{ kind: 'OPENED' | 'RESOLVED'; alarmId: string; mediaEnabled: boolean }> = [];
  /** Simula entrega falha (não marca) nas primeiras N tentativas de mídia. */
  failNext = 0;
  async notifyOpened(alarm: Alarm, options: { mediaEnabled: boolean }): Promise<void> {
    if (alarm.notifiedAt) return;
    this.calls.push({ kind: 'OPENED', alarmId: alarm.id, mediaEnabled: options.mediaEnabled });
    if (options.mediaEnabled && this.failNext > 0) {
      this.failNext--;
      return; // falha: não marca (como o serviço real)
    }
    alarm.notifiedAt = new Date().toISOString();
  }
  async notifyEscalated(): Promise<void> {}
  async notifyResolved(alarm: Alarm, options?: { mediaEnabled: boolean }): Promise<void> {
    if (alarm.resolutionNotifiedAt) return;
    this.calls.push({ kind: 'RESOLVED', alarmId: alarm.id, mediaEnabled: options?.mediaEnabled ?? true });
    alarm.resolutionNotifiedAt = new Date().toISOString();
  }
  media() {
    return this.calls.filter((call) => call.mediaEnabled);
  }
}

interface Harness {
  monitor: JuniperDdosMitigationMonitor;
  liberar: JuniperDdosLiberarService;
  store: InMemoryJuniperDdosMitigationStore;
  alarms: InMemoryJuniperDdosAlarmSink;
  notifier: FakeNotifier;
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
  notifier?: FakeNotifier;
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
  let clock = Date.parse('2026-11-25T10:00:00.000Z');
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
  const notifier = options.notifier ?? new FakeNotifier();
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
    alarms,
    notifier,
    now: () => new Date(clock),
    newId: () => `evt-${++ids}`,
  });
  return {
    monitor,
    liberar,
    store,
    alarms,
    notifier,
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
    expect(alarm.message).toContain('CETRO entrou em mitigação (normal → DESVIADO (mitigacao))');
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
    expect(h.notifier.media()).toEqual([{ kind: 'OPENED', alarmId: alarm.id, mediaEnabled: true }]);
    expect((await h.monitor.status()).divertedClients).toEqual(['CETRO']);

    await h.cycle(); // mesmo estado: nada
    await h.cycle();
    expect(kinds(h.store)).toEqual(['BASELINE:', 'ENTRY:CETRO']);
    expect(h.alarms.alarms).toHaveLength(1);
    expect(h.notifier.media()).toHaveLength(1);

    h.setOutput(withCetro('normal'));
    await h.cycle(); // recuperação
    expect(kinds(h.store)).toEqual(['BASELINE:', 'ENTRY:CETRO', 'RECOVERY:CETRO']);
    expect(alarm.endedAt).not.toBeNull();
    expect(alarm.metadata?.ddos?.recovery).toMatchObject({ reason: 'NORMAL', toSituacao: 'normal' });
    expect(h.store.events[2]).toMatchObject({ alertStatus: 'ALARM_RESOLVED', alarmId: alarm.id, fromSituacao: D, toSituacao: 'normal' });
    expect(h.notifier.media().map((call) => call.kind)).toEqual(['OPENED', 'RESOLVED']);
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
    expect(h.notifier.calls).toEqual([{ kind: 'OPENED', alarmId: h.alarms.alarms[0]!.id, mediaEnabled: false }]);
    expect(h.notifier.media()).toEqual([]);
    // Recuperação depois é real e notifica.
    h.setOutput(withCetro('normal'));
    await h.cycle();
    expect(h.notifier.media().map((call) => call.kind)).toEqual(['RESOLVED']);
  });

  it('primeira saída sem clientes registra baseline; a 1ª entrada depois disso NOTIFICA', async () => {
    const h = harness();
    h.setOutput([]);
    await h.cycle();
    expect(kinds(h.store)).toEqual(['BASELINE:']);
    h.setOutput([['CETRO', 'ae0.3530', 'desviar', D]]);
    await h.cycle();
    expect(kinds(h.store)).toEqual(['BASELINE:', 'ENTRY:CETRO']);
    expect(h.notifier.media()).toHaveLength(1);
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
    expect(kinds(h.store)).toEqual(['BASELINE:', 'ENTRY:CETRO']);
    expect(h.notifier.media().map((call) => call.kind)).toEqual(['OPENED']);
    // Volta a coleta com o MESMO estado: nada acontece; com normal: recuperação real.
    h.fail(null);
    h.checksum(REVIEWED_DDOS_LIBERAR_SCRIPT_SHA256);
    h.setOutput(withCetro(D));
    await h.cycle();
    expect((await h.monitor.status()).state).toBe('OK');
    expect(kinds(h.store)).toEqual(['BASELINE:', 'ENTRY:CETRO']);
    h.setOutput(withCetro('normal'));
    await h.cycle();
    expect(kinds(h.store)).toEqual(['BASELINE:', 'ENTRY:CETRO', 'RECOVERY:CETRO']);
  });

  it('hash alterado: o script NÃO é executado (só o checksum sai pelo canal)', async () => {
    const h = harness();
    h.checksum('c'.repeat(64));
    await h.cycle();
    expect(h.commands).toEqual(['file checksum sha-256 /var/db/scripts/op/ddos_liberar.py']);
    expect(h.store.events).toEqual([]);
  });

  it('saída incompleta (linha não interpretada) não recupera cliente ausente', async () => {
    const h = harness();
    h.setOutput([['ORFAO', '-', 'sem macro', D]]);
    await h.cycle();
    const partial = [line('CLIENTE', 'INTERFACE', 'MODO', 'SITUACAO'), 'linha estranha sem colunas', ''].join('\n');
    h.setOutput(partial);
    await h.cycle();
    expect(kinds(h.store)).toEqual(['BASELINE_DIVERTED:ORFAO', 'BASELINE:']);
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
    const first = harness({ store, alarms });
    await first.cycle();
    first.setOutput(withCetro(D));
    await first.cycle();
    expect(alarms.alarms).toHaveLength(1);

    const notifier = new FakeNotifier();
    const second = harness({ store, alarms, notifier }); // "restart": memória zerada, banco preservado
    second.setOutput(withCetro(D));
    await second.cycle();
    expect(kinds(store)).toEqual(['BASELINE:', 'ENTRY:CETRO']);
    expect(notifier.calls).toEqual([]);
    second.setOutput(withCetro('normal'));
    await second.cycle();
    expect(kinds(store)).toEqual(['BASELINE:', 'ENTRY:CETRO', 'RECOVERY:CETRO']);
    expect(alarms.alarms[0]!.endedAt).not.toBeNull();
    expect(notifier.media().map((call) => call.kind)).toEqual(['RESOLVED']);
  });

  it('entrada repetida com alarme já aberto (ex.: estado não gravado antes de um crash): sem alarme duplicado', async () => {
    const h = harness();
    await h.cycle();
    h.setOutput(withCetro(D));
    await h.cycle();
    // simula perda do estado gravado depois de o alarme já existir
    h.store.states.set('CETRO', { ...h.store.states.get('CETRO')!, state: 'NORMAL', situacao: 'normal', alarmId: null });
    await h.cycle();
    expect(h.alarms.alarms).toHaveLength(1);
    expect(h.store.events.at(-1)).toMatchObject({ kind: 'ENTRY', alertStatus: 'ALARM_ALREADY_OPEN' });
    expect(h.notifier.media()).toHaveLength(1);
  });

  it('falha de entrega da mídia: retentativa no ciclo seguinte (dedupe pelo alarme)', async () => {
    const notifier = new FakeNotifier();
    notifier.failNext = 2; // falha na entrada e na retentativa do mesmo ciclo
    const h = harness({ notifier });
    await h.cycle();
    h.setOutput(withCetro(D));
    await h.cycle();
    expect(h.alarms.alarms[0]!.notifiedAt).toBeFalsy();
    await h.cycle();
    expect(h.alarms.alarms[0]!.notifiedAt).toBeTruthy();
    expect(notifier.media().map((call) => call.kind)).toEqual(['OPENED', 'OPENED', 'OPENED']);
    await h.cycle();
    expect(notifier.media()).toHaveLength(3);
    expect(h.alarms.alarms).toHaveLength(1);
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
  });

  it('inventário indisponível: evento registrado sem âncora (tráfego é contexto, não bloqueia)', async () => {
    const h = harness({ host: null });
    await h.cycle();
    h.setOutput(withCetro(D));
    await h.cycle();
    expect(h.store.events.at(-1)).toMatchObject({ kind: 'ENTRY', alertStatus: 'NO_ALARM_ANCHOR', rxBps: null });
  });

  it('mídia desligada: alarme na Central, notificação marcada sem envio (sem disparo retroativo ao ligar)', async () => {
    const h = harness({ monitor: { mediaEnabled: false } });
    await h.cycle();
    h.setOutput(withCetro(D));
    await h.cycle();
    expect(h.alarms.alarms).toHaveLength(1);
    expect(h.notifier.media()).toEqual([]);
    expect(h.notifier.calls).toEqual([{ kind: 'OPENED', alarmId: h.alarms.alarms[0]!.id, mediaEnabled: false }]);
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
        notifier: null,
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
      intervalMs: 30_000,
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
    expect(bad).toMatchObject({ enabled: false, intervalMs: 30_000, severity: 'MAJOR' });
    expect(bad.configError).toContain('INTERVAL');
    expect(bad.configError).toContain('SEVERITY');
  });
});
