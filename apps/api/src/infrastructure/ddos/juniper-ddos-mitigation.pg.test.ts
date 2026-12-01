/**
 * Integração com PostgreSQL REAL (laboratório Docker). Só roda com
 * `JUNIPER_DDOS_PG_URL` apontando para um banco DESCARTÁVEL já migrado
 * (`prisma migrate deploy`). Sem a variável, a suíte é pulada.
 *
 * Nada aqui fala com equipamento ou com n8n: a sessão SSH é falsa e o
 * transporte de mídia só CAPTURA o payload que seria enviado.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Alarm, JuniperDdosLiberarTrafficDto, NetworkInterface } from '@gmj/shared';
import { PrismaClient } from '../../generated/prisma/index.js';
import { AlertCenterService } from '../../application/alert-center-service';
import { PrismaAlarmRepository } from '../alarms/prisma-alarm-repository';
import { PrismaAlertCenterRepository } from '../alarms/prisma-alert-center-repository';
import { buildNetworkAlarmWebhookPayload, type NetworkAlarmEvent, type NetworkAlarmWebhookPayload } from '../alarms/n8n-alarm-transport';
import { DEFAULT_DDOS_LIBERAR_SCRIPT_PATH, REVIEWED_DDOS_LIBERAR_SCRIPT_SHA256 } from './juniper-ddos-liberar-parser';
import { checksumOutput } from './juniper-ddos-liberar.fixtures';
import { JuniperDdosLiberarService, type JuniperDdosLiberarConfig } from './juniper-ddos-liberar-service';
import { PrismaJuniperDdosAlarmSink } from './juniper-ddos-alarm-sink';
import { PrismaJuniperDdosMitigationStore, systemEvent } from './juniper-ddos-mitigation-store';
import type { MediaDeliveryOutcome } from '../media/n8n-media-transport';
import { JuniperDdosMitigationMonitor } from './juniper-ddos-mitigation-monitor';
import { JunosExecError, type JunosExecSessionFactory } from './junos-exec-session';

const URL = process.env.JUNIPER_DDOS_PG_URL;
const D = 'DESVIADO (mitigacao)';
const line = (c: string, i: string, m: string, s: string) => `${c.padEnd(20)} ${i.padEnd(12)} ${m.padEnd(11)} ${s}`;
const output = (rows: Array<[string, string, string, string]>) =>
  [line('CLIENTE', 'INTERFACE', 'MODO', 'SITUACAO'), ...rows.map((r) => line(...r)), '', 'Para tirar da mitigacao: op ddos_liberar cliente <CLIENTE>', ''].join('\n');

const LIBERAR_CONFIG: JuniperDdosLiberarConfig = {
  enabled: true,
  deviceLabel: 'BHE-VTA-MX204-BGP-01',
  sshHost: '45.168.203.250',
  sshPort: 2222,
  sshUsername: 'guilherme',
  privateKeyPath: '/etc/netvision/keys/mx204-ddos/id_ed25519',
  reviewedScriptSha256: REVIEWED_DDOS_LIBERAR_SCRIPT_SHA256,
  scriptPath: DEFAULT_DDOS_LIBERAR_SCRIPT_PATH,
  hostKeySha256: `SHA256:${'A'.repeat(43)}`,
  cooldownMs: 30_000,
  evidenceBytes: 65_536,
};

describe.skipIf(!URL)('mitigação Juniper × PostgreSQL real (laboratório)', () => {
  let prisma: PrismaClient;
  const ids = { device: 'lab-mx204', cetro: 'lab-if-623', supernet: 'lab-if-704', other: 'lab-if-999' };

  beforeAll(async () => {
    prisma = new PrismaClient({ datasourceUrl: URL! });
    await prisma.device.create({
      data: {
        id: ids.device,
        name: 'VTA-MX204-BGP-01',
        displayName: 'VTA-MX204-BGP-01',
        hostname: 'VTA-MX204-BGP-01',
        ip: '45.168.203.250',
        managementIp: '45.168.203.250',
        vendor: 'JUNIPER',
        deviceType: 'router',
        source: 'LAB',
        interfaces: {
          create: [
            { id: ids.cetro, name: 'ae0.3530', ifIndex: 623, adminStatus: 'UP', description: 'ADM CETRO TELECOM' },
            { id: ids.supernet, name: 'ae0.3078', ifIndex: 704, adminStatus: 'UP' },
            { id: ids.other, name: 'et-0/0/0', ifIndex: 575, adminStatus: 'UP' },
          ],
        },
      },
    });
  });

  afterAll(async () => {
    await prisma?.$disconnect();
  });

  it('schema: duas tabelas novas, índices, valor novo no enum e migration registrada', async () => {
    const tables = await prisma.$queryRaw<Array<{ table_name: string }>>`
      SELECT table_name FROM information_schema.tables
       WHERE table_schema = 'public' AND table_name IN ('JuniperDdosMitigationState', 'JuniperDdosMitigationEvent', 'JuniperDdosNotification', 'JuniperDdosMonitorControl')
       ORDER BY table_name`;
    expect(tables.map((t) => t.table_name)).toEqual(['JuniperDdosMitigationEvent', 'JuniperDdosMitigationState', 'JuniperDdosMonitorControl', 'JuniperDdosNotification']);
    const indexes = await prisma.$queryRaw<Array<{ indexname: string }>>`
      SELECT indexname FROM pg_indexes WHERE tablename LIKE 'JuniperDdos%' ORDER BY indexname`;
    expect(indexes.map((i) => i.indexname)).toEqual([
      'JuniperDdosMitigationEvent_cliente_observedAt_idx',
      'JuniperDdosMitigationEvent_observedAt_idx',
      'JuniperDdosMitigationEvent_pkey',
      'JuniperDdosMitigationState_pkey',
      'JuniperDdosMonitorControl_pkey',
      'JuniperDdosNotification_cliente_createdAt_idx',
      'JuniperDdosNotification_eventId_key',
      'JuniperDdosNotification_pkey',
      'JuniperDdosNotification_status_nextAttemptAt_idx',
    ]);
    const values = await prisma.$queryRaw<Array<{ v: string }>>`SELECT unnest(enum_range(NULL::"AlarmType"))::text AS v`;
    expect(values.map((v) => v.v)).toEqual([
      'INTERFACE_DOWN',
      'INTERFACE_ERRORS',
      'INTERFACE_CRC',
      'INTERFACE_DISCARDS',
      'OPTICAL_RX_DEGRADATION',
      'JUNIPER_DDOS_MITIGATION',
    ]);
    const applied = await prisma.$queryRaw<Array<{ migration_name: string; finished: boolean }>>`
      SELECT migration_name, finished_at IS NOT NULL AS finished FROM _prisma_migrations
       WHERE migration_name = '20261201120000_juniper_ddos_mitigation_monitor'`;
    expect(applied).toEqual([{ migration_name: '20261201120000_juniper_ddos_mitigation_monitor', finished: true }]);
  });

  it('fluxo completo com dois restarts: baseline, falha, entrada, recuperação — sem duplicata, mídia exatamente 2x', async () => {
    const alarmRepository = new PrismaAlarmRepository(prisma);
    // Alarmes EXISTENTES de outros tipos (compatibilidade): não podem ser tocados pelo monitor.
    // (criado direto na tabela: o repositório só abre INTERFACE_DOWN para interface de enlace de mapa)
    const down = await prisma.alarm.create({
      data: { deviceId: ids.device, interfaceId: ids.other, type: 'INTERFACE_DOWN', severity: 'CRITICAL', message: 'down' },
    });

    const captured: Array<{ event: NetworkAlarmEvent; payload: NetworkAlarmWebhookPayload }> = [];
    let stdout = output([['CETRO', 'ae0.3530', 'desviar', 'normal'], ['SUPERNET', 'ae0.3078', 'desviar', 'normal']]);
    let failure: Error | null = null;
    let commands: string[] = [];
    let delivery: 'ok' | 'http500' | 'timeout' = 'ok';
    const store = new PrismaJuniperDdosMitigationStore(prisma);
    // Sem linha de chave: tudo desligado.
    expect(await store.control()).toMatchObject({ monitorEnabled: false, mediaEnabled: false });
    const session: JunosExecSessionFactory = async (_target, work) => {
      if (failure) throw failure;
      return work(async (command) => {
        commands.push(command);
        return {
          command,
          stdout: command.startsWith('file checksum') ? checksumOutput(DEFAULT_DDOS_LIBERAR_SCRIPT_PATH, REVIEWED_DDOS_LIBERAR_SCRIPT_SHA256) : stdout,
          stderr: '',
          exitCode: 0,
        };
      });
    };
    const iface = (id: string, name: string): NetworkInterface =>
      ({ id, deviceId: ids.device, name, rxBps: 39_590, txBps: 68_961_749 }) as NetworkInterface;
    let clock = Date.parse('2026-11-25T13:00:00.000Z');

    /** Um "processo da API": serviço de consulta + monitor + notificação, todos novos (memória zerada). */
    function boot() {
      const liberar = new JuniperDdosLiberarService({ config: LIBERAR_CONFIG, session, readPrivateKey: async () => Buffer.from('k'), now: () => clock });
      const traffic = {
        traffic: async (): Promise<JuniperDdosLiberarTrafficDto> => {
          const status = await liberar.status();
          return {
            generatedAt: new Date(clock).toISOString(),
            source: { state: 'OK', deviceId: ids.device, hostname: 'VTA-MX204-BGP-01', pollingEnabled: true, staleAfterSeconds: 1200, observedIntervalSeconds: 390 },
            basedOnCollectionAt: status.lastSuccess?.finishedAt ?? null,
            rows: (status.lastSuccess?.parse.rows ?? []).map((row) => {
              const snmp = row.interface === 'ae0.3530' ? iface(ids.cetro, 'ae0.3530') : row.interface === 'ae0.3078' ? iface(ids.supernet, 'ae0.3078') : null;
              return {
                ...row,
                match: snmp ? 'MATCHED' : row.interface === '-' ? 'NO_INTERFACE' : 'NOT_FOUND',
                quality: snmp ? 'FRESH' : 'NOT_ASSOCIATED',
                snmpInterface: snmp,
                rxBps: snmp ? 39_590 : null,
                txBps: snmp ? 68_961_749 : null,
                sampleAt: snmp ? new Date(clock - 60_000).toISOString() : null,
                sampleAgeSeconds: snmp ? 60 : null,
                observedInterval: null,
              };
            }),
          };
        },
      };
      const transport = {
        publish: async (event: NetworkAlarmEvent, alarm: Alarm): Promise<MediaDeliveryOutcome> => {
          captured.push({ event, payload: buildNetworkAlarmWebhookPayload(alarm, event) });
          const base = { event, skipped: false, latencyMs: 1 };
          if (delivery === 'http500') return { ...base, ok: false, httpStatus: 500, safeError: 'Webhook respondeu HTTP 500' };
          if (delivery === 'timeout') return { ...base, ok: false, httpStatus: null, safeError: 'Timeout ao chamar o webhook' };
          return { ...base, ok: true, httpStatus: 200, safeError: null };
        },
      };
      const monitor = new JuniperDdosMitigationMonitor({
        config: { enabled: true, intervalMs: 60_000, mediaEnabled: true, severity: 'MAJOR', deviceId: ids.device, deviceLabel: 'BHE-VTA-MX204-BGP-01' },
        liberar,
        traffic,
        store: new PrismaJuniperDdosMitigationStore(prisma),
        alarms: new PrismaJuniperDdosAlarmSink(prisma, (id) => alarmRepository.findById(id)),
        transport,
        markNotified: async (record, at) => {
          if (record.alarm.id === record.eventId) return;
          if (record.kind === 'RECOVERY') await alarmRepository.markAlarmResolutionNotified(record.alarm.id, at);
          else await alarmRepository.markAlarmNotified(record.alarm.id, { notifiedSeverity: record.alarm.severity, notifiedAt: at });
        },
        now: () => new Date(clock),
      });
      return { monitor };
    }
    const cycle = async (m: JuniperDdosMitigationMonitor) => {
      clock += 60_000;
      await m.tick();
    };
    const kinds = async () =>
      (await prisma.juniperDdosMitigationEvent.findMany({ where: { kind: { in: ['BASELINE', 'BASELINE_DIVERTED', 'ENTRY', 'RECOVERY'] } }, orderBy: [{ observedAt: 'asc' }, { cliente: 'asc' }] })).map((e) => `${e.kind}:${e.cliente}`);
    const juniperAlarms = () => prisma.alarm.findMany({ where: { type: 'JUNIPER_DDOS_MITIGATION' }, orderBy: { startedAt: 'asc' } });

    // --- processo 1: baseline, entrada, repetição, falha ---
    let { monitor } = boot();
    await cycle(monitor);
    expect(commands).toEqual([]); // desligado: nenhum SSH
    await monitor.setControl({ monitorEnabled: true, mediaEnabled: true }, 'lab');
    await cycle(monitor);
    expect(await kinds()).toEqual(['BASELINE:']);
    expect(await juniperAlarms()).toEqual([]);

    stdout = output([['CETRO', 'ae0.3530', 'desviar', D], ['SUPERNET', 'ae0.3078', 'desviar', 'normal'], ['ORFAO', '-', 'sem macro', D]]);
    await cycle(monitor);
    await cycle(monitor);
    expect(await kinds()).toEqual(['BASELINE:', 'ENTRY:CETRO', 'ENTRY:ORFAO']);
    let alarms = await juniperAlarms();
    expect(alarms).toHaveLength(1); // ORFAO sem interface SNMP: evento sim, alarme não
    expect(alarms[0]).toMatchObject({ interfaceId: ids.cetro, deviceId: ids.device, metricKey: 'ddos:CETRO', severity: 'MAJOR', endedAt: null, unit: 'Mbps (RX)' });
    expect(alarms[0]!.notifiedAt).toBeInstanceOf(Date);
    // Fluxos existentes por interface não tocam o alarme Juniper aberto na mesma interface.
    await alarmRepository.resolveInterfaceDownAlarms([ids.cetro], new Date(clock));
    expect((await juniperAlarms())[0]!.endedAt).toBeNull();
    expect(await alarmRepository.listOpenMetricAlarms(ids.device)).toEqual([]);

    failure = new JunosExecError('SSH_UNAVAILABLE', 'connect ETIMEDOUT');
    await cycle(monitor);
    await cycle(monitor);
    expect((await monitor.status()).state).toBe('COLLECTION_UNAVAILABLE');
    expect((await juniperAlarms())[0]!.endedAt).toBeNull();
    failure = null;
    expect(await store.openCollectionFailure()).toMatchObject({ code: 'SSH_UNAVAILABLE' });
    // saída cortada: só as primeiras linhas chegaram — ninguém é dado como recuperado
    const full = stdout;
    stdout = output([['SUPERNET', 'ae0.3078', 'desviar', 'normal']]).split('\n').slice(0, 2).join('\n') + '\n';
    await cycle(monitor);
    expect((await juniperAlarms())[0]!.endedAt).toBeNull();
    stdout = full;

    // --- processo 2 ("restart"): mesmo estado não gera nada; depois recuperação ---
    ({ monitor } = boot());
    await cycle(monitor);
    expect(await kinds()).toEqual(['BASELINE:', 'ENTRY:CETRO', 'ENTRY:ORFAO']);
    stdout = output([['CETRO', 'ae0.3530', 'desviar', 'normal'], ['SUPERNET', 'ae0.3078', 'desviar', 'normal']]);
    await cycle(monitor);
    expect(await kinds()).toEqual(['BASELINE:', 'ENTRY:CETRO', 'ENTRY:ORFAO', 'RECOVERY:CETRO', 'RECOVERY:ORFAO']);

    // --- processo 3 ("restart"): nada novo ---
    ({ monitor } = boot());
    await cycle(monitor);
    await cycle(monitor);
    expect(await kinds()).toEqual(['BASELINE:', 'ENTRY:CETRO', 'ENTRY:ORFAO', 'RECOVERY:CETRO', 'RECOVERY:ORFAO']);

    alarms = await juniperAlarms();
    expect(alarms).toHaveLength(1);
    expect(alarms[0]!.endedAt).toBeInstanceOf(Date);
    expect(alarms[0]!.resolutionNotifiedAt).toBeInstanceOf(Date);
    expect(alarms[0]!.message).toContain('CETRO SAIU da mitigação');

    // Mídia: exatamente uma entrada e uma saída POR CLIENTE (inclusive o sem interface SNMP), payload NETWORK_ALARMS sem gráfico.
    const sent = captured.map((c) => `${c.event === 'NETWORK_ALARM_RESOLVED' ? 'SAIDA' : 'ENTRADA'}:${c.payload.metricKey}`).sort();
    expect(sent).toEqual(['ENTRADA:ddos:CETRO', 'ENTRADA:ddos:ORFAO', 'SAIDA:ddos:CETRO', 'SAIDA:ddos:ORFAO']);
    const entry = captured.find((c) => c.payload.metricKey === 'ddos:CETRO' && c.payload.event === 'OPENED')!.payload;
    expect(entry).toMatchObject({ purpose: 'NETWORK_ALARMS', type: 'JUNIPER_DDOS_MITIGATION', interfaceName: 'ae0.3530', deviceName: 'BHE-VTA-MX204-BGP-01' });
    expect(entry.message).toContain('🚨 DDoS — Mitigação Juniper');
    expect(captured.every((c) => c.payload.media === undefined)).toBe(true);
    const rows = await prisma.juniperDdosNotification.findMany();
    expect(rows.map((r) => [r.status, r.attempts])).toEqual(Array.from({ length: 4 }, () => ['SENT', 1]));
    expect(rows[0]!.alarm).toMatchObject({ type: 'JUNIPER_DDOS_MITIGATION' });

    // Só os dois comandos da allowlist saíram pela sessão.
    expect(new Set(commands)).toEqual(new Set(['file checksum sha-256 /var/db/scripts/op/ddos_liberar.py', 'op ddos_liberar.py']));
    commands = [];

    // Compatibilidade: o alarme INTERFACE_DOWN existente não foi tocado; o motor métrico não vê o tipo novo.
    const downRow = await prisma.alarm.findUnique({ where: { id: down.id } });
    expect(downRow).toMatchObject({ type: 'INTERFACE_DOWN', endedAt: null });
    expect(await alarmRepository.listOpenMetricAlarms(ids.device)).toEqual([]);

    // Integridade: estados, eventos e alarmes coerentes.
    const states = await prisma.juniperDdosMitigationState.findMany({ orderBy: { cliente: 'asc' } });
    expect(states.map((s) => [s.cliente, s.state, s.present, s.alarmId])).toEqual([
      ['CETRO', 'NORMAL', true, null],
      ['ORFAO', 'NORMAL', false, null],
      ['SUPERNET', 'NORMAL', true, null],
    ]);
    const events = await prisma.juniperDdosMitigationEvent.findMany();
    expect(events.find((e) => e.kind === 'ENTRY' && e.cliente === 'ORFAO')).toMatchObject({ alertStatus: 'NO_ALARM_ANCHOR', alarmId: null, interfaces: ['-'] });
    expect(events.find((e) => e.kind === 'ENTRY' && e.cliente === 'CETRO')).toMatchObject({ alertStatus: 'ALARM_OPENED', alarmId: alarms[0]!.id, snmpInterfaceName: 'ae0.3530', rxBps: 39_590 });
    expect(events.find((e) => e.kind === 'RECOVERY' && e.cliente === 'CETRO')).toMatchObject({ alertStatus: 'ALARM_RESOLVED', alarmId: alarms[0]!.id, reason: 'NORMAL' });
    expect(events.find((e) => e.kind === 'RECOVERY' && e.cliente === 'ORFAO')).toMatchObject({ alertStatus: 'NO_OPEN_ALARM', reason: 'NOT_LISTED' });
    const orphanRefs = await prisma.$queryRaw<Array<{ n: bigint }>>`
      SELECT count(*) AS n FROM "JuniperDdosMitigationEvent" e
       WHERE e."alarmId" IS NOT NULL AND NOT EXISTS (SELECT 1 FROM "Alarm" a WHERE a.id = e."alarmId")`;
    expect(Number(orphanRefs[0]!.n)).toBe(0);
    const openPerClient = await prisma.$queryRaw<Array<{ n: bigint }>>`
      SELECT count(*) AS n FROM (
        SELECT "metricKey" FROM "Alarm" WHERE type = 'JUNIPER_DDOS_MITIGATION' AND "endedAt" IS NULL
         GROUP BY "metricKey" HAVING count(*) > 1) d`;
    expect(Number(openPerClient[0]!.n)).toBe(0);

    // --- falha do n8n, restart no meio e reenvio controlado ---
    const status = async () => (await prisma.juniperDdosNotification.findMany({ where: { cliente: 'SUPERNET' }, orderBy: { createdAt: 'asc' } })).map((r) => `${r.kind}:${r.status}`);
    captured.length = 0;
    delivery = 'http500';
    stdout = output([['CETRO', 'ae0.3530', 'desviar', 'normal'], ['SUPERNET', 'ae0.3078', 'desviar', D]]);
    await cycle(monitor);
    expect(await status()).toEqual(['ENTRY:FAILED']);
    ({ monitor } = boot()); // restart com a notificação na fila
    delivery = 'timeout';
    clock += 600_000;
    await cycle(monitor);
    expect(await status()).toEqual(['ENTRY:UNCERTAIN']);
    clock += 3_600_000;
    delivery = 'ok';
    await cycle(monitor);
    expect(captured).toHaveLength(2); // UNCERTAIN não se repete sozinha
    const pending = (await prisma.juniperDdosNotification.findFirst({ where: { cliente: 'SUPERNET' } }))!;
    await monitor.resend(pending.id, 'lab');
    expect(await status()).toEqual(['ENTRY:SENT']);
    await expect(monitor.resend(pending.id, 'lab')).rejects.toMatchObject({ code: 'NOT_RESENDABLE' });
    expect(captured).toHaveLength(3);

    // --- unicidade e atomicidade garantidas pelo BANCO ---
    const before = await prisma.juniperDdosMitigationEvent.count();
    const record = { id: 'dup', eventId: pending.eventId, kind: 'ENTRY' as const, cliente: 'SUPERNET', status: 'PENDING' as const, alarm: pending.alarm as unknown as Alarm, attempts: 0, nextAttemptAt: new Date(clock), expiresAt: new Date(clock), lastAttemptAt: null, sentAt: null, httpStatus: null, error: null, resentBy: null, createdAt: new Date(clock) };
    await expect(store.commit({ states: [], events: [systemEvent({ id: 'evt-rollback', kind: 'BASELINE', observedAt: new Date(clock) })], notifications: [record] })).rejects.toThrow();
    expect(await prisma.juniperDdosMitigationEvent.count()).toBe(before); // o evento da mesma transação não ficou
    // dez processos disputando a mesma notificação: um só leva
    await prisma.juniperDdosNotification.create({ data: { ...record, id: 'corrida', eventId: 'evt-corrida', alarm: pending.alarm as object } });
    const claims = await Promise.all(Array.from({ length: 10 }, () => store.claimNotification('corrida', new Date(clock))));
    expect(claims.filter(Boolean)).toHaveLength(1);
    await prisma.juniperDdosNotification.delete({ where: { id: 'corrida' } });

    // --- Telegram desligado: evento registrado, nada enviado ---
    captured.length = 0;
    await monitor.setControl({ mediaEnabled: false }, 'lab');
    stdout = output([['CETRO', 'ae0.3530', 'desviar', 'normal'], ['SUPERNET', 'ae0.3078', 'desviar', 'normal']]);
    await cycle(monitor);
    expect(await status()).toEqual(['ENTRY:SENT', 'RECOVERY:MEDIA_OFF']);
    await monitor.setControl({ mediaEnabled: true }, 'lab');
    await cycle(monitor);
    expect(captured).toEqual([]);
    const dto = (await store.listRecentEvents(50)).find((e) => e.cliente === 'SUPERNET' && e.kind === 'RECOVERY');
    expect(dto?.notification).toMatchObject({ status: 'MEDIA_OFF', attempts: 0 });
  });

  it('Central de Alertas: filtro pelo tipo novo, rótulo e busca por "mitigação"; outros tipos continuam listados', async () => {
    const center = new AlertCenterService(new PrismaAlertCenterRepository(prisma));
    const juniper = await center.list({ state: 'ALL', types: ['JUNIPER_DDOS_MITIGATION'] });
    expect(juniper.items.length).toBe(2);
    expect(juniper.items.find((item) => item.interfaceName === 'ae0.3530')).toMatchObject({ category: 'ALARM', type: 'JUNIPER_DDOS_MITIGATION', typeLabel: 'MITIGAÇÃO DDoS JUNIPER', interfaceName: 'ae0.3530', state: 'RESOLVED' });
    const search = await center.list({ state: 'ALL', search: 'mitigação' });
    expect(search.items.map((item) => item.type)).toContain('JUNIPER_DDOS_MITIGATION');
    const all = await center.list({ state: 'ALL' });
    expect(new Set(all.items.map((item) => item.type))).toEqual(new Set(['JUNIPER_DDOS_MITIGATION', 'INTERFACE_DOWN']));
    const active = await center.list({ state: 'ACTIVE' });
    expect(active.items.map((item) => item.type)).toEqual(['INTERFACE_DOWN']);
  });
});
