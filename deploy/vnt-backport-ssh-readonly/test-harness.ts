// @ts-nocheck
import assert from 'node:assert/strict';
import Fastify from 'fastify';
import {
  buildSshReadonlyPlan,
  resolveSshReadonlyPlatform,
  resolveSshReadonlyVendor,
  SSH_READONLY_OPERATIONS,
  SshReadonlyPolicyError,
  assertReadonlySshCommand,
  SSH_READONLY_LIMITS,
} from '../src/infrastructure/ssh/ssh-readonly-policy';
import { registerSshReadonlyRoutes } from '../src/ssh-readonly-routes';
import {
  SshReadonlyService,
  SshReadonlyError,
  SSH_READONLY_CONCURRENCY_LIMIT,
  redactSshReadonlyOutput,
} from '../src/infrastructure/ssh/ssh-readonly-service';

let passed = 0;
const failures: string[] = [];
async function test(name: string, fn: () => Promise<void> | void) {
  try {
    await fn();
    passed += 1;
  } catch (error) {
    failures.push(`${name}: ${error instanceof Error ? error.stack ?? error.message : String(error)}`);
  }
}

const PARAMS: Record<string, any> = {
  VERSION: undefined,
  SYSTEM_RESOURCES: undefined,
  INTERFACES_STATUS: undefined,
  INTERFACE_DETAIL: { interfaceName: '40GE0/0/1' },
  OPTICAL_TRANSCEIVERS: undefined,
  BGP_PEERS: undefined,
  MPLS_LDP: undefined,
  MPLS_LSP: undefined,
  ROUTING_TABLE: { prefix: '10.0.0.0/24' },
  ARP_TABLE: undefined,
  MAC_TABLE: undefined,
  LLDP_NEIGHBORS: undefined,
  LOGS: { lines: 50 },
  ALARMS: undefined,
  VLAN: undefined,
  PING: { target: '10.0.0.1', count: 3 },
  TRACEROUTE: { target: '10.0.0.1', maxHops: 15 },
};

function makeHost(overrides: Record<string, any> = {}) {
  return {
    id: 'host-1',
    hostname: 'RTR-CBF-JDM-NE8000-BGP-01',
    vendor: 'Huawei',
    model: 'NE8000',
    deviceType: 'router',
    sshEnabled: true,
    ssh: {
      host: '10.0.0.1',
      port: 22,
      username: 'netvision',
      credentialConfigured: true,
      authenticationType: 'PASSWORD',
      contextCommand: null,
    },
    ...overrides,
  };
}

function makeRepo(host: any, credentials: any = { password: 'secret' }) {
  const health: any[] = [];
  return {
    health,
    repo: {
      getHost: async () => host,
      getDecryptedSshCredentials: async () => credentials,
      updateSourceHealth: async (id: string, result: any) => {
        health.push({ id, ...result });
      },
    },
  };
}

function okClient(onExecute?: (commands: string[]) => any) {
  const calls: Array<{ method: string; host: string; commands?: string[]; command?: string }> = [];
  return {
    calls,
    client: {
      execute: async (host: string, commands: string[]) => {
        calls.push({ method: 'execute', host, commands });
        const out = onExecute ? onExecute(commands) : undefined;
        if (out !== undefined) return out;
        return commands.map((command) => ({ stdout: `output for ${command}`, stderr: '', exitCode: 0 }));
      },
      executeExec: async (host: string, command: string) => {
        calls.push({ method: 'executeExec', host, command });
        return { stdout: `output for ${command}`, stderr: '', exitCode: 0 };
      },
    },
  };
}

async function main() {
  await test('plataforma Huawei: inventario VNT', () => {
    assert.equal(resolveSshReadonlyPlatform({ vendor: 'Huawei', model: 'NE8000', deviceType: 'router' }), 'HUAWEI_NE8000_V800');
    assert.equal(resolveSshReadonlyPlatform({ vendor: 'Huawei', model: 'NE40', deviceType: 'router' }), 'HUAWEI_NE40_V800');
    assert.equal(resolveSshReadonlyPlatform({ vendor: 'Huawei', model: 'NE40E-M2K-B', deviceType: 'router' }), 'HUAWEI_NE40_V800');
    assert.equal(resolveSshReadonlyPlatform({ vendor: 'Huawei', model: 'S5732', deviceType: 'switch' }), 'HUAWEI_S_V200');
    assert.equal(resolveSshReadonlyPlatform({ vendor: 'Huawei', model: 'S5732-H24S6Q', deviceType: 'switch' }), 'HUAWEI_S_V200');
    assert.equal(resolveSshReadonlyPlatform({ vendor: 'Huawei', model: 'S5700', deviceType: 'switch' }), 'HUAWEI_GENERIC');
    assert.equal(resolveSshReadonlyPlatform({ vendor: 'Huawei', model: 'S6750', deviceType: 'switch' }), 'HUAWEI_S6750_V600');
  });

  await test('vendor: Huawei, MikroTik, Juniper e fail-closed', () => {
    assert.equal(resolveSshReadonlyVendor({ vendor: 'Huawei', model: 'NE8000', deviceType: 'router' }), 'HUAWEI_VRP');
    assert.equal(resolveSshReadonlyVendor({ vendor: 'MikroTik', model: 'CCR1036', deviceType: 'router' }), 'MIKROTIK_ROUTEROS');
    assert.equal(resolveSshReadonlyVendor({ vendor: 'Juniper', model: 'MX204', deviceType: 'router' }), 'JUNIPER_JUNOS');
    assert.equal(resolveSshReadonlyVendor({ vendor: 'Huawei', model: 'MX204', deviceType: 'router' }), null);
    assert.equal(resolveSshReadonlyVendor({ vendor: 'Huawei', model: 'MA5800', deviceType: 'olt' }), null);
    assert.equal(resolveSshReadonlyVendor({ vendor: 'Cisco', model: 'ASR9001', deviceType: 'router' }), null);
    assert.equal(resolveSshReadonlyVendor({ vendor: '', model: '', deviceType: '' }), null);
  });

  await test('Huawei NE8000: VERSION/MPLS/BGP/rotas/LLDP/recursos ok; optica 422', () => {
    for (const operation of SSH_READONLY_OPERATIONS) {
      if (operation === 'OPTICAL_TRANSCEIVERS') {
        assert.throws(
          () => buildSshReadonlyPlan('HUAWEI_VRP', operation, {}, 'HUAWEI_NE8000_V800'),
          (error: any) => error instanceof SshReadonlyPolicyError && error.code === 'OPERATION_NOT_SUPPORTED_FOR_PLATFORM',
        );
        continue;
      }
      const plan = buildSshReadonlyPlan('HUAWEI_VRP', operation, PARAMS[operation], 'HUAWEI_NE8000_V800');
      assert.ok(plan.sections.length > 0);
      for (const section of plan.sections) assertReadonlySshCommand('HUAWEI_VRP', section.command);
    }
  });

  await test('Huawei NE40: optica permitida (verbose e diagnosis)', () => {
    const verbose = buildSshReadonlyPlan('HUAWEI_VRP', 'OPTICAL_TRANSCEIVERS', {}, 'HUAWEI_NE40_V800');
    assert.deepEqual(verbose.sections.map((s) => s.command), ['display transceiver verbose']);
    const diagnosis = buildSshReadonlyPlan('HUAWEI_VRP', 'OPTICAL_TRANSCEIVERS', { interfaceName: '40GE0/0/1' }, 'HUAWEI_NE40_V800');
    assert.deepEqual(diagnosis.sections.map((s) => s.command), ['display transceiver diagnosis interface 40GE0/0/1']);
  });

  await test('Huawei S5732 (V200): todas as 17 operacoes com comandos read-only', () => {
    for (const operation of SSH_READONLY_OPERATIONS) {
      const plan = buildSshReadonlyPlan('HUAWEI_VRP', operation, PARAMS[operation], 'HUAWEI_S_V200');
      assert.ok(plan.sections.length > 0, operation);
      for (const section of plan.sections) assertReadonlySshCommand('HUAWEI_VRP', section.command);
    }
    const resources = buildSshReadonlyPlan('HUAWEI_VRP', 'SYSTEM_RESOURCES', {}, 'HUAWEI_S_V200');
    assert.deepEqual(resources.sections.map((s) => s.command), ['display cpu-usage', 'display memory-usage']);
    const optical = buildSshReadonlyPlan('HUAWEI_VRP', 'OPTICAL_TRANSCEIVERS', { interfaceName: '40GE0/0/6' }, 'HUAWEI_S_V200');
    assert.deepEqual(optical.sections.map((s) => s.command), ['display transceiver diagnosis interface 40GE0/0/6']);
  });

  await test('MikroTik: planos homologados e optica nao suportada', () => {
    for (const operation of ['VERSION', 'SYSTEM_RESOURCES', 'INTERFACES_STATUS', 'BGP_PEERS', 'MPLS_LDP', 'ROUTING_TABLE', 'ARP_TABLE', 'MAC_TABLE', 'LLDP_NEIGHBORS', 'LOGS', 'VLAN', 'PING', 'TRACEROUTE']) {
      const plan = buildSshReadonlyPlan('MIKROTIK_ROUTEROS', operation as any, PARAMS[operation]);
      for (const section of plan.sections) assertReadonlySshCommand('MIKROTIK_ROUTEROS', section.command);
    }
    assert.throws(
      () => buildSshReadonlyPlan('MIKROTIK_ROUTEROS', 'OPTICAL_TRANSCEIVERS', {}),
      (error: any) => error instanceof SshReadonlyPolicyError && error.code === 'OPERATION_NOT_SUPPORTED_FOR_VENDOR',
    );
  });

  await test('allowlist rejeita escrita, metacaracteres e parametros injetados', () => {
    assert.throws(() => assertReadonlySshCommand('HUAWEI_VRP', 'system-view'), /allowlist/);
    assert.throws(() => assertReadonlySshCommand('HUAWEI_VRP', 'display version; reboot'), /allowlist/);
    assert.throws(() => assertReadonlySshCommand('HUAWEI_VRP', 'reset bgp all'), /allowlist/);
    assert.throws(() => assertReadonlySshCommand('HUAWEI_VRP', 'display version\nreboot'), /allowlist/);
    assert.throws(
      () => buildSshReadonlyPlan('HUAWEI_VRP', 'INTERFACE_DETAIL', { interfaceName: 'GE0/0/1; reboot' }),
      (error: any) => error.code === 'PARAM_INVALID',
    );
    assert.throws(
      () => buildSshReadonlyPlan('HUAWEI_VRP', 'PING', { target: '10.0.0.1; reboot' }),
      (error: any) => error.code === 'PARAM_INVALID',
    );
    assert.throws(
      () => buildSshReadonlyPlan('HUAWEI_VRP', 'PING', { target: '10.0.0.1', count: 6 }),
      (error: any) => error.code === 'PARAM_INVALID',
    );
    assert.throws(
      () => buildSshReadonlyPlan('HUAWEI_VRP', 'VERSION', { target: '1.1.1.1' }),
      (error: any) => error.code === 'PARAM_NOT_ALLOWED',
    );
    assert.throws(
      () => buildSshReadonlyPlan('HUAWEI_VRP', 'VERSION', { command: 'display version' }),
      (error: any) => error.code === 'PARAM_NOT_ALLOWED',
    );
    assert.equal(SSH_READONLY_LIMITS.maxCount, 5);
    assert.equal(SSH_READONLY_LIMITS.maxLines, 200);
  });

  await test('servico: NE8000 VERSION executa template fixo e registra saude CONNECTED', async () => {
    const { repo, health } = makeRepo(makeHost());
    const fake = okClient();
    let captured: any = null;
    const service = new SshReadonlyService(repo as any, (cfg) => {
      captured = cfg;
      return fake.client as any;
    });
    const result = await service.read('host-1', { operation: 'VERSION' });
    assert.equal(result.hostId, 'host-1');
    assert.equal(result.platform, 'HUAWEI_VRP');
    assert.equal(result.operation, 'VERSION');
    assert.equal(result.sections.length, 1);
    assert.equal(result.sections[0].ok, true);
    assert.deepEqual(fake.calls[0].commands, ['screen-length 0 temporary', 'display version']);
    assert.equal(captured.vendor, 'HUAWEI_VRP');
    assert.equal(captured.timeoutMs, 20000);
    assert.equal(captured.username, 'netvision');
    assert.equal(health.at(-1).state, 'CONNECTED');
    assert.equal(health.at(-1).source, 'SSH');
  });

  await test('servico: NE8000 optica recusada com 422 sem abrir SSH', async () => {
    const { repo } = makeRepo(makeHost());
    let factoryCalled = false;
    const service = new SshReadonlyService(repo as any, () => {
      factoryCalled = true;
      return okClient().client as any;
    });
    await assert.rejects(
      () => service.read('host-1', { operation: 'OPTICAL_TRANSCEIVERS' }),
      (error: any) => error instanceof SshReadonlyError && error.status === 422 && error.code === 'OPERATION_NOT_SUPPORTED_FOR_PLATFORM',
    );
    assert.equal(factoryCalled, false);
  });

  await test('servico: NE40 optica permitida e S5732 diagnosis', async () => {
    {
      const { repo } = makeRepo(makeHost({ model: 'NE40' }));
      const fake = okClient();
      const service = new SshReadonlyService(repo as any, () => fake.client as any);
      await service.read('host-1', { operation: 'OPTICAL_TRANSCEIVERS', params: {} });
      assert.deepEqual(fake.calls[0].commands, ['screen-length 0 temporary', 'display transceiver verbose']);
    }
    {
      const { repo } = makeRepo(makeHost({ model: 'S5732', deviceType: 'switch' }));
      const fake = okClient();
      const service = new SshReadonlyService(repo as any, () => fake.client as any);
      await service.read('host-1', { operation: 'OPTICAL_TRANSCEIVERS', params: { interfaceName: '40GE0/0/6' } });
      assert.deepEqual(fake.calls[0].commands, ['screen-length 0 temporary', 'display transceiver diagnosis interface 40GE0/0/6']);
    }
  });

  await test('servico: SSH desabilitado, credencial ausente, host ausente e vendor nao suportado', async () => {
    {
      const { repo } = makeRepo(makeHost({ sshEnabled: false }));
      const service = new SshReadonlyService(repo as any, () => okClient().client as any);
      await assert.rejects(() => service.read('host-1', { operation: 'VERSION' }), (e: any) => e.status === 409 && e.code === 'SSH_DISABLED');
    }
    {
      const { repo } = makeRepo(makeHost(), {});
      const service = new SshReadonlyService(repo as any, () => okClient().client as any);
      await assert.rejects(() => service.read('host-1', { operation: 'VERSION' }), (e: any) => e.status === 409 && e.code === 'SSH_CREDENTIAL_NOT_CONFIGURED');
    }
    {
      const { repo } = makeRepo(null);
      const service = new SshReadonlyService(repo as any, () => okClient().client as any);
      await assert.rejects(() => service.read('host-1', { operation: 'VERSION' }), (e: any) => e.status === 404 && e.code === 'HOST_NOT_FOUND');
    }
    {
      const { repo } = makeRepo(makeHost({ vendor: 'Cisco', model: 'ASR9001' }));
      const service = new SshReadonlyService(repo as any, () => okClient().client as any);
      await assert.rejects(() => service.read('host-1', { operation: 'VERSION' }), (e: any) => e.status === 422 && e.code === 'VENDOR_NOT_SUPPORTED');
    }
  });

  await test('servico: falha de transporte vira 502 sanitizado e saude AUTH_INVALID', async () => {
    const { repo, health } = makeRepo(makeHost());
    const service = new SshReadonlyService(repo as any, () => ({
      execute: async () => {
        throw new Error('All configured authentication methods failed for secret-user');
      },
      executeExec: async () => {
        throw new Error('x');
      },
    }) as any);
    await assert.rejects(
      () => service.read('host-1', { operation: 'VERSION' }),
      (error: any) => error instanceof SshReadonlyError && error.status === 502 && error.code === 'SSH_AUTH_FAILED' && !error.message.includes('secret-user'),
    );
    assert.equal(health.at(-1).state, 'AUTH_INVALID');
  });

  await test('servico: redige segredos e trunca saida em 32 KiB por secao', async () => {
    const huge = 'password=segredo\n' + 'A'.repeat(40000);
    const { repo } = makeRepo(makeHost());
    const service = new SshReadonlyService(repo as any, () => ({
      execute: async () => [{ stdout: huge, stderr: '', exitCode: 0 }, { stdout: huge, stderr: '', exitCode: 0 }],
      executeExec: async () => ({ stdout: huge, stderr: '', exitCode: 0 }),
    }) as any);
    const result = await service.read('host-1', { operation: 'VERSION' });
    const output = result.sections[0].output;
    assert.ok(!output.includes('segredo'));
    assert.ok(output.includes('password=***'));
    assert.equal(result.sections[0].truncated, true);
    assert.ok(Buffer.byteLength(output, 'utf8') <= 32 * 1024 + 32);
    assert.ok(!redactSshReadonlyOutput('snmp-agent community read cipher public').includes('public'));
  });

  await test('servico: limite de concorrencia 2 -> terceira leitura 429', async () => {
    const { repo } = makeRepo(makeHost());
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let started = 0;
    const service = new SshReadonlyService(repo as any, () => ({
      execute: async (_host: string, commands: string[]) => {
        started += 1;
        await gate;
        return commands.map((command) => ({ stdout: `ok ${command}`, stderr: '', exitCode: 0 }));
      },
      executeExec: async () => ({ stdout: 'ok', stderr: '', exitCode: 0 }),
    }) as any);
    assert.equal(SSH_READONLY_CONCURRENCY_LIMIT, 2);
    const first = service.read('host-1', { operation: 'VERSION' });
    const second = service.read('host-1', { operation: 'VERSION' });
    while (started < 2) await new Promise((resolve) => setImmediate(resolve));
    await assert.rejects(() => service.read('host-1', { operation: 'VERSION' }), (e: any) => e.status === 429 && e.code === 'SSH_READ_BUSY');
    release();
    await Promise.all([first, second]);
  });

  await test('rota: RBAC 401/403, schema estrito, no-store e erros de politica', async () => {
    let role: string | null = 'OPERATOR';
    let response: any = {
      hostId: 'h1',
      hostname: 'host',
      vendor: 'Huawei',
      platform: 'HUAWEI_VRP',
      operation: 'VERSION',
      collectedAt: new Date().toISOString(),
      durationMs: 1,
      sections: [],
    };
    let failure: any = null;
    const service = {
      read: async () => {
        if (failure) throw failure;
        return response;
      },
    };
    const app = Fastify();
    registerSshReadonlyRoutes(app, {
      service: service as any,
      currentUser: async () => (role ? ({ id: 'u1', username: 'u', role } as any) : null),
    });
    await app.ready();
    const url = '/api/hosts/h1/ssh/read';
    try {
      role = null;
      let res = await app.inject({ method: 'POST', url, payload: { operation: 'VERSION' } });
      assert.equal(res.statusCode, 401);

      role = 'VIEWER';
      res = await app.inject({ method: 'POST', url, payload: { operation: 'VERSION' } });
      assert.equal(res.statusCode, 403);
      assert.equal(res.json().code, 'FORBIDDEN');

      role = 'OPERATOR';
      res = await app.inject({ method: 'POST', url, payload: { operation: 'VERSION', params: { command: 'display version' } } });
      assert.equal(res.statusCode, 400);
      assert.equal(res.json().code, 'SSH_READ_REQUEST_INVALID');

      res = await app.inject({ method: 'POST', url, payload: { operation: 'REBOOT' } });
      assert.equal(res.statusCode, 400);

      res = await app.inject({ method: 'POST', url, payload: { operation: 'VERSION', command: 'display version' } });
      assert.equal(res.statusCode, 400);

      res = await app.inject({ method: 'POST', url: `/api/hosts/${'a'.repeat(81)}/ssh/read`, payload: { operation: 'VERSION' } });
      assert.equal(res.statusCode, 404);

      res = await app.inject({ method: 'POST', url, payload: { operation: 'VERSION' } });
      assert.equal(res.statusCode, 200);
      assert.equal(res.headers['cache-control'], 'no-store');
      assert.equal(res.json().operation, 'VERSION');

      failure = new SshReadonlyError(422, 'OPERATION_NOT_SUPPORTED_FOR_PLATFORM', 'nao suportado');
      res = await app.inject({ method: 'POST', url, payload: { operation: 'OPTICAL_TRANSCEIVERS' } });
      assert.equal(res.statusCode, 422);
      assert.equal(res.json().code, 'OPERATION_NOT_SUPPORTED_FOR_PLATFORM');

      failure = new SshReadonlyError(429, 'SSH_READ_BUSY', 'ocupado');
      res = await app.inject({ method: 'POST', url, payload: { operation: 'VERSION' } });
      assert.equal(res.statusCode, 429);
      assert.equal(res.json().code, 'SSH_READ_BUSY');

      failure = null;
      role = 'ADMIN';
      res = await app.inject({ method: 'POST', url, payload: { operation: 'VERSION' } });
      assert.equal(res.statusCode, 200);
    } finally {
      await app.close();
    }
  });

  console.log(`tests passed=${passed} failed=${failures.length}`);
  for (const failure of failures) console.error(`FAIL ${failure}`);
  if (failures.length > 0) process.exit(1);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
