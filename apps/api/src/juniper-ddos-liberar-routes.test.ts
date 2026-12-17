import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import Fastify from 'fastify';
import { describe, expect, it } from 'vitest';
import type { AuthUser } from '@gmj/shared';
import { makeHost, makeInterface } from './test-fixtures';
import { registerJuniperDdosLiberarRoutes } from './juniper-ddos-liberar-routes';
import { JuniperDdosLiberarTrafficService } from './infrastructure/ddos/juniper-ddos-liberar-traffic';
import { JuniperDdosMitigationMonitor } from './infrastructure/ddos/juniper-ddos-mitigation-monitor';
import { InMemoryJuniperDdosMitigationStore } from './infrastructure/ddos/juniper-ddos-mitigation-store';
import {
  JuniperDdosLiberarService,
  type JuniperDdosLiberarConfig,
} from './infrastructure/ddos/juniper-ddos-liberar-service';
import { DEFAULT_DDOS_LIBERAR_SCRIPT_PATH } from './infrastructure/ddos/juniper-ddos-liberar-parser';
import {
  DDOS_LIBERAR_PIPE_OUTPUT,
  OPERATOR_ROWS,
  REVIEWED_SHA,
  checksumOutput,
} from './infrastructure/ddos/juniper-ddos-liberar.fixtures';
import type { JunosExecSessionFactory } from './infrastructure/ddos/junos-exec-session';

const user = (role: AuthUser['role']): AuthUser => ({ id: `u-${role}`, username: role.toLowerCase(), email: '', name: role, role });

function build(
  options: { config?: Partial<JuniperDdosLiberarConfig>; role?: AuthUser['role'] | null; permitted?: boolean; on?: boolean } = {},
) {
  const commands: string[] = [];
  const session: JunosExecSessionFactory = async (_target, work) =>
    work(async (command) => {
      commands.push(command);
      return {
        command,
        stdout: command.startsWith('file checksum')
          ? checksumOutput(DEFAULT_DDOS_LIBERAR_SCRIPT_PATH, REVIEWED_SHA)
          : `${DDOS_LIBERAR_PIPE_OUTPUT}\nPara tirar da mitigacao: op ddos_liberar cliente <CLIENTE>\n`,
        stderr: '',
        exitCode: 0,
      };
    });
  const service = new JuniperDdosLiberarService({
    config: {
      enabled: true,
      deviceLabel: 'BHE-VTA-MX204-BGP-01',
      sshHost: '192.0.2.204',
      sshPort: 2222,
      sshUsername: 'netvision',
      privateKeyPath: '/etc/netvision/keys/mx204-ddos/id_ed25519',
      reviewedScriptSha256: REVIEWED_SHA,
      scriptPath: DEFAULT_DDOS_LIBERAR_SCRIPT_PATH,
      hostKeySha256: `SHA256:${'A'.repeat(43)}`,
      cooldownMs: 30_000,
      evidenceBytes: 65_536,
      ...options.config,
    },
    readPrivateKey: async () => Buffer.from('chave-de-teste'),
    session,
  });
  const getHost = async () =>
    makeHost({
      id: 'host-mx204',
      hostname: 'VTA-MX204-BGP-01',
      vendor: 'JUNIPER',
      managementIp: '192.0.2.204',
      interfaces: [
        makeInterface({
          id: 'if-601',
          deviceId: 'host-mx204',
          name: 'ae0.3530',
          ifIndex: 601,
          rxBps: 1_000_000,
          txBps: 2_000_000,
          telemetryAvailable: true,
          telemetryUpdatedAt: new Date().toISOString(),
        }),
      ],
    });
  const traffic = new JuniperDdosLiberarTrafficService({
    config: { snmpDeviceId: 'host-mx204', sshHost: '192.0.2.204', pollingEnabled: true, staleAfterMs: 1_200_000 },
    liberar: service,
    hosts: { getHost },
  });
  const store = new InMemoryJuniperDdosMitigationStore();
  store.controlRow = { monitorEnabled: options.on ?? true, mediaEnabled: false, updatedAt: null, updatedBy: null };
  const monitor = new JuniperDdosMitigationMonitor({
    config: { enabled: options.permitted ?? true, intervalMs: 30_000, mediaEnabled: false, severity: 'MAJOR', deviceId: 'host-mx204', deviceLabel: 'MX' },
    liberar: service,
    traffic,
    store,
    alarms: null,
    transport: null,
  });
  const app = Fastify();
  const role = options.role === undefined ? 'OPERATOR' : options.role;
  registerJuniperDdosLiberarRoutes(app, {
    service,
    traffic,
    monitor,
    currentUser: async () => (role ? user(role) : null),
  });
  return { app, commands, store };
}

describe('rotas ddos_liberar', () => {
  it('GET devolve o estado sem abrir SSH', async () => {
    const { app, commands } = build();
    const response = await app.inject({ method: 'GET', url: '/api/bgp/mitigation/juniper-liberar' });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({ state: 'NEVER_COLLECTED', command: 'op ddos_liberar.py' });
    expect(commands).toEqual([]);
  });

  it('POST refresh (OPERATOR) coleta e devolve as linhas', async () => {
    const { app, commands } = build();
    const response = await app.inject({ method: 'POST', url: '/api/bgp/mitigation/juniper-liberar/refresh', payload: {} });
    expect(response.statusCode).toBe(200);
    expect(response.json().lastSuccess.parse.rows).toEqual(OPERATOR_ROWS);
    expect(commands.at(-1)).toBe('op ddos_liberar.py');
  });

  it('POST sem corpo também funciona', async () => {
    const { app } = build({ role: 'ADMIN' });
    const response = await app.inject({ method: 'POST', url: '/api/bgp/mitigation/juniper-liberar/refresh' });
    expect(response.statusCode).toBe(200);
  });

  it.each([
    [{ cliente: 'CETRO' }],
    [{ command: 'op ddos_liberar.py cliente CETRO' }],
    [{ args: ['cliente', 'CETRO'] }],
    [{ deviceId: 'outro' }],
    [{ host: '203.0.113.9', port: 22 }],
  ])('POST com qualquer parâmetro é recusado (400) e nada é executado: %j', async (payload) => {
    const { app, commands } = build({ role: 'ADMIN' });
    const response = await app.inject({ method: 'POST', url: '/api/bgp/mitigation/juniper-liberar/refresh', payload });
    expect(response.statusCode).toBe(400);
    expect(response.json().code).toBe('NO_PARAMETERS_ACCEPTED');
    expect(commands).toEqual([]);
  });

  it('VIEWER não dispara coleta (403); sem sessão = 401', async () => {
    const viewer = build({ role: 'VIEWER' });
    expect((await viewer.app.inject({ method: 'POST', url: '/api/bgp/mitigation/juniper-liberar/refresh', payload: {} })).statusCode).toBe(403);
    expect(viewer.commands).toEqual([]);
    const anonymous = build({ role: null });
    expect((await anonymous.app.inject({ method: 'POST', url: '/api/bgp/mitigation/juniper-liberar/refresh', payload: {} })).statusCode).toBe(401);
  });

  it('bloqueado: 409 com os motivos e nada é executado', async () => {
    const { app, commands } = build({ config: { enabled: false, reviewedScriptSha256: null } });
    const response = await app.inject({ method: 'POST', url: '/api/bgp/mitigation/juniper-liberar/refresh', payload: {} });
    expect(response.statusCode).toBe(409);
    expect(response.json()).toMatchObject({ code: 'JUNIPER_LIBERAR_BLOCKED', reasons: ['DISABLED', 'SCRIPT_NOT_REVIEWED'] });
    expect(commands).toEqual([]);
  });

  it('GET traffic: antes da 1ª coleta não há linhas; depois associa CETRO → ae0.3530 sem abrir SSH no GET', async () => {
    const { app, commands } = build();
    const before = await app.inject({ method: 'GET', url: '/api/bgp/mitigation/juniper-liberar/traffic' });
    expect(before.statusCode).toBe(200);
    expect(before.json()).toMatchObject({ source: { state: 'OK' }, rows: [], basedOnCollectionAt: null });
    expect(commands).toEqual([]);

    await app.inject({ method: 'POST', url: '/api/bgp/mitigation/juniper-liberar/refresh', payload: {} });
    const executed = commands.length;
    const after = (await app.inject({ method: 'GET', url: '/api/bgp/mitigation/juniper-liberar/traffic' })).json();
    expect(commands.length).toBe(executed);
    const cetro = after.rows.find((row: { cliente: string }) => row.cliente === 'CETRO');
    expect(cetro).toMatchObject({ interface: 'ae0.3530', match: 'MATCHED', quality: 'FRESH', rxBps: 1_000_000, txBps: 2_000_000 });
    const supernet = after.rows.find((row: { cliente: string }) => row.cliente === 'SUPERNET');
    expect(supernet).toMatchObject({ match: 'NOT_FOUND', rxBps: null });
  });

  it('GET monitor: estado e eventos, sem disparar coleta; depois de uma coleta manual registra o baseline', async () => {
    const { app, commands } = build();
    const before = await app.inject({ method: 'GET', url: '/api/bgp/mitigation/juniper-liberar/monitor' });
    expect(before.statusCode).toBe(200);
    expect(before.json()).toMatchObject({ state: 'WAITING_BASELINE', enabled: true, intervalSeconds: 30, recentEvents: [] });
    expect(commands).toEqual([]);
    await app.inject({ method: 'POST', url: '/api/bgp/mitigation/juniper-liberar/refresh', payload: {} });
    const after = (await app.inject({ method: 'GET', url: '/api/bgp/mitigation/juniper-liberar/monitor' })).json();
    expect(after.state).toBe('OK');
    expect(after.recentEvents.map((event: { kind: string }) => event.kind)).toEqual(['BASELINE']);
  });

  it('consulta manual funciona com o monitor DESLIGADO e não altera estado, histórico nem notificações', async () => {
    const { app, commands, store } = build({ on: false, permitted: false });
    const response = await app.inject({ method: 'POST', url: '/api/bgp/mitigation/juniper-liberar/refresh', payload: {} });
    expect(response.statusCode).toBe(200);
    expect(response.json().lastSuccess.parse.rows).toEqual(OPERATOR_ROWS);
    expect(commands.at(-1)).toBe('op ddos_liberar.py');
    expect([store.states.size, store.events.length, store.notifications.length]).toEqual([0, 0, 0]);
  });

  describe('chaves operacionais e reenvio', () => {
    const CONTROL = '/api/bgp/mitigation/juniper-liberar/control';
    const RESEND = '/api/bgp/mitigation/juniper-liberar/notifications/n1/resend';

    it.each([
      [null, 401],
      ['VIEWER', 403],
      ['OPERATOR', 403],
    ] as const)('%s não liga, não desliga e não reenvia (%d)', async (role, code) => {
      const { app, store } = build({ role, on: false });
      const control = await app.inject({ method: 'PUT', url: CONTROL, payload: { monitorEnabled: true, confirm: true } });
      const resend = await app.inject({ method: 'POST', url: RESEND, payload: { confirm: true } });
      expect([control.statusCode, resend.statusCode]).toEqual([code, code]);
      expect(store.controlRow.monitorEnabled).toBe(false);
      expect(store.events).toEqual([]);
    });

    it('ADMIN liga e desliga com confirmação; não abre SSH e registra quem foi', async () => {
      const { app, store, commands } = build({ role: 'ADMIN', on: false });
      const on = await app.inject({ method: 'PUT', url: CONTROL, payload: { monitorEnabled: true, confirm: true } });
      expect(on.statusCode).toBe(200);
      expect(on.json()).toMatchObject({ enabled: true, mediaEnabled: false, control: { monitorEnabled: true, updatedBy: 'admin' } });
      const off = await app.inject({ method: 'PUT', url: CONTROL, payload: { monitorEnabled: false, confirm: true } });
      expect(off.json()).toMatchObject({ state: 'DISABLED', enabled: false });
      expect(store.events.map((e) => `${e.kind}:${e.actor}`)).toEqual(['MONITOR_ON:admin', 'MONITOR_OFF:admin']);
      expect(commands).toEqual([]);
    });

    it.each([
      [{}],
      [{ confirm: true }],
      [{ monitorEnabled: true }],
      [{ monitorEnabled: true, confirm: false }],
      [{ monitorEnabled: 'true', confirm: true }],
      [{ monitorEnabled: true, confirm: true, cliente: 'CETRO' }],
    ])('corpo inválido é recusado (400): %j', async (payload) => {
      const { app, store } = build({ role: 'ADMIN', on: false });
      expect((await app.inject({ method: 'PUT', url: CONTROL, payload })).statusCode).toBe(400);
      expect(store.controlRow.monitorEnabled).toBe(false);
    });

    it('ENV não permite: 409 e nada muda (Telegram e monitor são independentes)', async () => {
      const { app, store } = build({ role: 'ADMIN', on: false });
      const media = await app.inject({ method: 'PUT', url: CONTROL, payload: { mediaEnabled: true, confirm: true } });
      expect(media.statusCode).toBe(409);
      expect(media.json().code).toBe('MEDIA_NOT_PERMITTED');
      expect(store.controlRow).toMatchObject({ monitorEnabled: false, mediaEnabled: false });
    });

    it('reenvio: exige confirmação, Telegram ligado e notificação existente', async () => {
      const { app } = build({ role: 'ADMIN' });
      expect((await app.inject({ method: 'POST', url: RESEND, payload: {} })).statusCode).toBe(400);
      const off = await app.inject({ method: 'POST', url: RESEND, payload: { confirm: true } });
      expect([off.statusCode, off.json().code]).toEqual([409, 'MEDIA_OFF']);
    });

    it('GET events: paginação por data e parâmetro inválido recusado', async () => {
      const { app } = build();
      await app.inject({ method: 'POST', url: '/api/bgp/mitigation/juniper-liberar/refresh', payload: {} });
      const ok = await app.inject({ method: 'GET', url: '/api/bgp/mitigation/juniper-liberar/events?limit=10' });
      expect(ok.json().items.map((e: { kind: string }) => e.kind)).toEqual(['BASELINE']);
      const before = await app.inject({ method: 'GET', url: '/api/bgp/mitigation/juniper-liberar/events?before=2020-01-01T00:00:00.000Z' });
      expect(before.json().items).toEqual([]);
      for (const bad of ['limit=0', 'limit=1000', 'before=ontem', 'cliente=CETRO']) {
        expect((await app.inject({ method: 'GET', url: `/api/bgp/mitigation/juniper-liberar/events?${bad}` })).statusCode).toBe(400);
      }
    });
  });

  it('GET monitor sem monitor configurado: 404', async () => {
    const app = Fastify();
    const service = new JuniperDdosLiberarService({
      config: {} as never,
      session: async () => {
        throw new Error('x');
      },
    });
    registerJuniperDdosLiberarRoutes(app, { service });
    expect((await app.inject({ method: 'GET', url: '/api/bgp/mitigation/juniper-liberar/monitor' })).statusCode).toBe(404);
  });

  it('GET traffic sem o serviço configurado: 404', async () => {
    const app = Fastify();
    const service = new JuniperDdosLiberarService({
      config: {} as never,
      session: async () => {
        throw new Error('x');
      },
    });
    registerJuniperDdosLiberarRoutes(app, { service });
    expect((await app.inject({ method: 'GET', url: '/api/bgp/mitigation/juniper-liberar/traffic' })).statusCode).toBe(404);
  });

  it('segunda atualização dentro do intervalo mínimo: 429 com retry-after', async () => {
    const { app } = build();
    await app.inject({ method: 'POST', url: '/api/bgp/mitigation/juniper-liberar/refresh', payload: {} });
    const response = await app.inject({ method: 'POST', url: '/api/bgp/mitigation/juniper-liberar/refresh', payload: {} });
    expect(response.statusCode).toBe(429);
    expect(Number(response.headers['retry-after'])).toBeGreaterThan(0);
  });
});

describe('ddos_liberar: isolamento (código)', () => {
  const SRC = resolve(__dirname);
  const FILES = [
    'juniper-ddos-liberar-routes.ts',
    'infrastructure/ddos/juniper-ddos-liberar-parser.ts',
    'infrastructure/ddos/juniper-ddos-liberar-service.ts',
    'infrastructure/ddos/junos-exec-session.ts',
    'infrastructure/ddos/ssh-private-key-file.ts',
    'infrastructure/ddos/juniper-ddos-liberar-traffic.ts',
    'infrastructure/ddos/juniper-ddos-liberar-sample-times.ts',
    'infrastructure/ddos/juniper-ddos-mitigation-transitions.ts',
    'infrastructure/ddos/juniper-ddos-mitigation-store.ts',
    'infrastructure/ddos/juniper-ddos-mitigation-monitor.ts',
    'infrastructure/ddos/juniper-ddos-alarm-sink.ts',
    'infrastructure/ddos/juniper-ddos-notification-dispatcher.ts',
    'infrastructure/ddos/juniper-ddos-messages.ts',
  ];
  /** Arquivos do caminho SSH: não leem nem o inventário. */
  const SSH_FILES = [
    'infrastructure/ddos/juniper-ddos-liberar-parser.ts',
    'infrastructure/ddos/juniper-ddos-liberar-service.ts',
    'infrastructure/ddos/junos-exec-session.ts',
    'infrastructure/ddos/ssh-private-key-file.ts',
  ];
  const code = (file: string) =>
    readFileSync(resolve(SRC, file), 'utf8')
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/(^|[^:])\/\/[^\n]*/g, '$1');

  it.each(FILES)('%s não importa mitigação, AUTO, executor, MCP ou administração BGP', (file) => {
    const imports = [...code(file).matchAll(/from\s+['"]([^'"]+)['"]/g)].map((match) => match[1]!);
    // Os próprios módulos `./juniper-ddos-*` são permitidos; nada do motor de mitigação Huawei/AUTO.
    const foreign = imports.filter((path) => !/(^|\/)juniper-ddos-[\w-]+$/.test(path));
    expect(foreign.filter((path) => /(mitigation|auto|executor|bgp-admin|huawei|command-service|mcp|lifecycle|worker)/i.test(path))).toEqual([]);
  });

  it.each(FILES)('%s não contém literal de comando Junos de escrita nem a forma `cliente`', (file) => {
    const literals = [...code(file).matchAll(/(['"`])((?:\\.|(?!\1).)*)\1/g)].map((match) => match[2]!);
    const forbidden = literals.filter(
      (text) =>
        /^\s*(configure|edit|commit|rollback|request|clear|delete|load|restart|set|file (?:delete|copy|rename))\b/i.test(text) ||
        /ddos_liberar(?:\.py)?\s+cliente/i.test(text),
    );
    expect(forbidden).toEqual([]);
  });

  it.each(SSH_FILES)('%s não usa o cofre de senhas, o inventário nem autenticação por senha', (file) => {
    const source = code(file);
    expect(source).not.toMatch(/getDecryptedSshCredentials|host-repository|HostRepository|persistence\//);
    expect(source).not.toMatch(/\bpassword\s*:/);
    expect(source).not.toMatch(/['"](?:password|keyboard-interactive|agent)['"]/);
  });

  it('o tráfego só lê o inventário: sem cofre, SNMP, SSH ou escrita', () => {
    const source = code('infrastructure/ddos/juniper-ddos-liberar-traffic.ts');
    expect(source).not.toMatch(/getDecryptedSshCredentials|getSnmpCommunity|snmp-service|net-snmp|ssh2|junos-exec-session/);
    expect(source).not.toMatch(/\b(?:create|update|upsert|delete|replace)[A-Z]\w*\(/);
  });

  it('o leitor de horários só faz findMany (nenhuma escrita no banco)', () => {
    const source = code('infrastructure/ddos/juniper-ddos-liberar-sample-times.ts');
    const calls = [...source.matchAll(/\.(\w+)\(\{/g)].map((match) => match[1]);
    expect(calls).toEqual(['findMany']);
    expect(source).not.toMatch(/\b(?:create|update|upsert|delete|executeRaw|queryRaw)\w*\(/i);
  });

  it('monitor e alarmes NÃO usam o canal BGP_MITIGATION do Huawei (botões de retirada) nem o motor AUTO', () => {
    for (const file of [
      'infrastructure/ddos/juniper-ddos-mitigation-monitor.ts',
      'infrastructure/ddos/juniper-ddos-alarm-sink.ts',
      'infrastructure/ddos/juniper-ddos-mitigation-store.ts',
      'infrastructure/ddos/juniper-ddos-mitigation-transitions.ts',
      'infrastructure/ddos/juniper-ddos-notification-dispatcher.ts',
      'infrastructure/ddos/juniper-ddos-messages.ts',
    ]) {
      const source = code(file);
      expect(source).not.toMatch(/NotificationPublisher|notification-publisher|mitigation-webhook|BGP_MITIGATION|MitigationNotification/);
      expect(source).not.toMatch(/mitigationAutoEngine|autoRuntime|executeCommand|withdraw/i);
    }
  });

  it('a Central só é usada com o teto explícito: alarme do tipo novo quebraria processos antigos no mesmo banco', () => {
    const source = code('routes.ts');
    expect(source).toMatch(/config\.DEMO_MODE \|\| process\.env\.DDOS_JUNIPER_LIBERAR_CENTRAL_ENABLED !== 'true'\s*\? null\s*: new PrismaJuniperDdosAlarmSink/);
    expect(source.match(/new PrismaJuniperDdosAlarmSink/g)).toHaveLength(1);
  });

  it('o sink só escreve alarmes do próprio tipo (nenhum outro AlarmType literal)', () => {
    const source = code('infrastructure/ddos/juniper-ddos-alarm-sink.ts');
    expect(source).toMatch(/JUNIPER_DDOS_ALARM_TYPE = 'JUNIPER_DDOS_MITIGATION'/);
    expect(source).not.toMatch(/'(INTERFACE_DOWN|INTERFACE_ERRORS|INTERFACE_CRC|INTERFACE_DISCARDS|OPTICAL_RX_DEGRADATION)'/);
    // toda escrita filtra pelo tipo próprio
    expect(source).toMatch(/type: JUNIPER_DDOS_ALARM_TYPE, endedAt: null/);
    expect(source).not.toMatch(/\.(delete|deleteMany|upsert)\(/);
  });

  it('a sessão só oferece publickey e fixa a host key Ed25519', () => {
    const source = code('infrastructure/ddos/junos-exec-session.ts');
    expect(source).toMatch(/authHandler:\s*\['publickey'\]/);
    expect(source).toMatch(/tryKeyboard:\s*false/);
    expect(source).toMatch(/\['ssh-ed25519'\]/);
    expect(source).toMatch(/hostVerifier:/);
  });

  it('o único `op` do código é o comando constante sem argumentos', () => {
    const shared = readFileSync(resolve(SRC, '../../../packages/shared/src/juniper-ddos-liberar.ts'), 'utf8');
    expect([...shared.matchAll(/'op [^']*'/g)].map((match) => match[0])).toEqual(["'op ddos_liberar.py'"]);
    for (const file of FILES) expect(code(file)).not.toMatch(/['"`]op /);
  });
});
