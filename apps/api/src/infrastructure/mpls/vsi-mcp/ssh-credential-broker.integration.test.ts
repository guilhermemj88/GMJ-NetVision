import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Fastify from 'fastify';
import { ZodError } from 'zod';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AuthUser } from '@gmj/shared';
import { VsiDiagnosticApprovalStore } from '../vsi-diagnostic-approval';
import { VsiServiceResultArchive } from '../vsi-service/archive';
import { registerVsiMcpRoutes } from '../../../vsi-mcp-routes';
import { registerVsiServiceDiagnosticRoutes } from '../../../vsi-service-diagnostic-routes';
import { vsiMcpProfileSchema } from './access-profile';
import { approvalScope } from './contracts';
import { SshVsiMcpLiveCollector } from './live-collector';
import { SshCredentialBroker } from './ssh-credential-broker';
import { VsiMcpTools } from './tools';
import * as S from './__fixtures__/synthetic';
import { host } from './__fixtures__/harness';

// Somente valores SINTETICOS.
const PASSWORD = 'Sint3tica-Senha-Integracao-0002';
const user = (role: AuthUser['role'], username = role.toLowerCase()): AuthUser => ({ id: `u-${username}`, username, role }) as AuthUser;
const ADMIN = user('ADMIN', 'admin');
const profile = vsiMcpProfileSchema.parse({
  hostId: 'h-a', endpoint: '10.100.1.1', port: 2222, username: 'svc', context: null,
  fingerprint: 'SHA256:' + 'A'.repeat(43), initialPrompt: '<PE-A>', expectedPrompt: '<PE-A>', vendor: 'HUAWEI',
  family: 'NE8000_V800', disablePagingTemporary: true,
  validFrom: '2026-01-01T00:00:00.000Z', expiresAt: '2099-01-01T00:00:00.000Z',
  operations: ['VERSION', 'VSI_LIST', 'VSI_VERBOSE', 'INTERFACE_CONFIG', 'VSI_MAC'],
});

let dir: string;
let archiveDir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'broker-int-'));
  archiveDir = mkdtempSync(join(tmpdir(), 'broker-arch-'));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
  rmSync(archiveDir, { recursive: true, force: true });
});

async function build(opts: { outputs?: Record<string, string>; clientFails?: Error; allowedPurposes?: never; current?: AuthUser | null } = {}) {
  const store = new VsiDiagnosticApprovalStore(dir);
  const brokerEvents: unknown[] = [];
  const toolEvents: unknown[] = [];
  const passwordsSeenByClient: string[] = [];
  const decrypt = vi.fn(async () => ({ password: PASSWORD }));
  const hosts = { getHost: vi.fn(async (id: string) => (id === 'h-a' ? host('h-a', 'PE-A') : null)), getDecryptedSshCredentials: decrypt };
  const broker = new SshCredentialBroker({
    hosts: hosts as never,
    consumeApproval: (a, h, s) => store.consume(a, h, s),
    audit: (e) => brokerEvents.push(e),
    ...(opts.allowedPurposes ? { allowedPurposes: opts.allowedPurposes } : {}),
  });
  const spies = {
    withCredential: vi.spyOn(broker, 'withCredential'),
    preflight: vi.spyOn(broker, 'preflight'),
    consumeApproval: vi.spyOn(broker, 'consumeApproval'),
  };
  const clientFactory = vi.fn((o: { password: string; diagnostic?: { sessionPreparation?: string; onCommand: (c: string) => void; onCommandComplete?: (r: { command: string; stdout: string; completedAt: string }) => void } }) => {
    passwordsSeenByClient.push(o.password);
    return {
      async execute(_h: string, commands: string[]) {
        if (opts.clientFails) throw opts.clientFails;
        const d = o.diagnostic!;
        for (const c of [d.sessionPreparation!, ...commands]) {
          d.onCommand(c);
          d.onCommandComplete?.({ command: c, stdout: c === 'display version' ? S.NE_VERSION : (opts.outputs?.[c] ?? `<PE-A>${c}\n<PE-A>`), completedAt: '2026-11-09T12:00:00.000Z' });
        }
        return [{ stdout: '', stderr: '', exitCode: 0 }];
      },
    };
  });
  const collector = new SshVsiMcpLiveCollector(hosts as never, broker, async () => [profile], clientFactory as never, 0);
  const tools = new VsiMcpTools({
    hosts: hosts as never, mpls: { listVsis: async () => [] }, live: collector,
    consumeApproval: (a, h, s) => { broker.consumeApproval(a, h, s); },
    audit: (e) => toolEvents.push(e),
  });
  const current = opts.current === undefined ? ADMIN : opts.current;
  const server = Fastify();
  server.setErrorHandler((error, _req, reply) =>
    error instanceof ZodError ? reply.code(400).send({ message: 'Invalid request' }) : reply.code((error as { statusCode?: number }).statusCode ?? 500).send({ message: 'erro' }),
  );
  registerVsiMcpRoutes(server, tools, async () => current, store, { VSI_MCP_ENABLED: 'true' });
  registerVsiServiceDiagnosticRoutes(server, null, { get: () => { throw new Error('legado nao usado'); } } as never, async () => current, { VSI_SERVICE_DIAGNOSTIC_ENABLED: 'true' }, new VsiServiceResultArchive(archiveDir));
  await server.ready();
  const approve = () => store.create({ hostId: 'h-a', vsiId: approvalScope(), createdBy: 'admin' }).approvalId;
  const callList = (payload: Record<string, unknown>) =>
    server.inject({ method: 'POST', url: '/api/vsi-mcp/tools/list_vsi', payload: { hostId: 'h-a', source: 'LIVE', probe: 'VERSION', ...payload } });
  return { server, store, broker, collector, spies, decrypt, hosts, clientFactory, passwordsSeenByClient, brokerEvents, toolEvents, approve, callList };
}

describe('broker no coletor ao vivo (cliente SSH falso)', () => {
  it('com aprovacao ADMIN: a senha vai ao cliente SSH uma unica vez e nao aparece em resposta, auditoria nem erro', async () => {
    const t = await build();
    const response = await t.callList({ approvalId: t.approve() });
    expect(response.statusCode).toBe(200);
    expect(response.json().status).toBe('OK');
    expect(t.passwordsSeenByClient).toEqual([PASSWORD]);
    expect(t.decrypt).toHaveBeenCalledTimes(1);
    expect(t.spies.withCredential).toHaveBeenCalledTimes(1);
    for (const out of [response.body, JSON.stringify(t.brokerEvents), JSON.stringify(t.toolEvents)])
      expect(out).not.toContain(PASSWORD);
    expect(t.brokerEvents.map((e) => (e as { action: string }).action)).toEqual(['GRANT_ISSUED', 'LEASE_GRANTED']);
  });

  it('sem aprovacao: 423, a credencial NAO e descriptografada e nenhum cliente SSH e criado', async () => {
    const t = await build();
    const response = await t.callList({});
    expect(response.statusCode).toBe(423);
    expect(t.decrypt).not.toHaveBeenCalled();
    expect(t.clientFactory).not.toHaveBeenCalled();
    expect(t.spies.withCredential).not.toHaveBeenCalled();
  });

  it('aprovacao reutilizada: a segunda chamada falha (423) sem nova descriptografia', async () => {
    const t = await build();
    const id = t.approve();
    expect((await t.callList({ approvalId: id })).statusCode).toBe(200);
    const again = await t.callList({ approvalId: id });
    expect(again.statusCode).toBe(423);
    expect(t.decrypt).toHaveBeenCalledTimes(1);
    expect(t.clientFactory).toHaveBeenCalledTimes(1);
  });

  it('aprovacao inexistente, de outro host ou expirada: 423 e nada e descriptografado', async () => {
    const t = await build();
    const other = t.store.create({ hostId: 'h-b', vsiId: approvalScope(), createdBy: 'admin' }).approvalId;
    const expired = t.store.create({ hostId: 'h-a', vsiId: approvalScope(), createdBy: 'admin', now: Date.now() - 3_600_000 }).approvalId;
    for (const approvalId of ['11111111-1111-4111-8111-111111111111', other, expired])
      expect((await t.callList({ approvalId })).statusCode, approvalId).toBe(423);
    expect(t.decrypt).not.toHaveBeenCalled();
    expect(t.clientFactory).not.toHaveBeenCalled();
  });

  it('aprovacao de escopo errado (VSI especifica) nao abre a descoberta do host', async () => {
    const t = await build();
    const wrong = t.store.create({ hostId: 'h-a', vsiId: approvalScope('VSI-X'), createdBy: 'admin' }).approvalId;
    expect((await t.callList({ approvalId: wrong })).statusCode).toBe(423);
    expect(t.decrypt).not.toHaveBeenCalled();
  });

  it('MCP/usuario sem autorizacao: VIEWER nao executa ao vivo (403); OPERATOR executa mas sem aprovacao valida (423) e nao cria aprovacao (403); sem sessao 401', async () => {
    for (const current of [user('VIEWER'), user('OPERATOR'), null]) {
      const t = await build({ current });
      const call = await t.callList({ approvalId: '11111111-1111-4111-8111-111111111111' });
      expect(call.statusCode, `${current?.role}`).toBe(!current ? 401 : current.role === 'VIEWER' ? 403 : 423);
      const create = await t.server.inject({ method: 'POST', url: '/api/vsi-mcp/approvals', payload: { hostId: 'h-a' } });
      expect(create.statusCode, `${current?.role}`).toBe(current ? 403 : 401);
      expect(t.decrypt).not.toHaveBeenCalled();
      expect(t.spies.withCredential).not.toHaveBeenCalled();
      // OPERATOR chega a tentar consumir, mas a aprovacao forjada e recusada: nenhum grant, nenhuma senha.
      if (current?.role !== 'OPERATOR') expect(t.spies.consumeApproval).not.toHaveBeenCalled();
      expect(t.clientFactory).not.toHaveBeenCalled();
    }
  });

  it('nenhuma rota devolve a senha: respostas de status e de erro nao a contem', async () => {
    const t = await build();
    const bodies: string[] = [];
    bodies.push((await t.server.inject({ method: 'GET', url: '/api/vsi-mcp/status' })).body);
    bodies.push((await t.callList({})).body);
    bodies.push((await t.callList({ approvalId: 'nao-e-uuid' })).body);
    bodies.push((await t.server.inject({ method: 'POST', url: '/api/vsi-mcp/approvals', payload: { hostId: 'h-a' } })).body);
    for (const b of bodies) expect(b).not.toContain(PASSWORD);
  });

  it('credencial desatualizada (equipamento recusa): erro sem a senha, UMA tentativa, aprovacao consumida', async () => {
    const t = await build({ clientFails: Object.assign(new Error(`Authentication failed for svc using ${PASSWORD}`), { level: 'client-authentication' }) });
    const id = t.approve();
    const response = await t.callList({ approvalId: id });
    expect(response.statusCode).toBe(200);
    expect(response.json().status).toBe('ERROR');
    expect(response.json().errors[0].code).toBe('SSH_FAILED');
    expect(response.body).not.toContain(PASSWORD);
    expect(JSON.stringify(t.brokerEvents)).not.toContain(PASSWORD);
    expect(t.clientFactory).toHaveBeenCalledTimes(1); // sem repeticao automatica
    expect((await t.callList({ approvalId: id })).statusCode).toBe(423); // a aprovacao se foi
    expect(t.clientFactory).toHaveBeenCalledTimes(1);
  });

  it('validacao do broker ANTES de consumir a aprovacao: recusa no preflight nao gasta a aprovacao', async () => {
    const t = await build({ allowedPurposes: [] as never });
    const id = t.approve();
    const response = await t.callList({ approvalId: id });
    expect(response.json().errors[0].code).toBe('CREDENTIAL_ACCESS_DENIED');
    expect(existsSync(join(dir, `${id}.consumed`))).toBe(false);
    expect(t.spies.consumeApproval).not.toHaveBeenCalled();
    expect(t.decrypt).not.toHaveBeenCalled();
    expect(t.clientFactory).not.toHaveBeenCalled();
  });

  it('inventario mudou entre a leitura e a sessao: sessao recusada e senha nao lida', async () => {
    const t = await build();
    const id = t.approve();
    // o 1o getHost (rota) e o 2o (preflight do coletor) veem o cadastro original; depois o usuario muda.
    let calls = 0;
    t.hosts.getHost.mockImplementation(async (hostId: string) => {
      calls += 1;
      const h = host('h-a', 'PE-A');
      if (calls > 2 && hostId === 'h-a') (h.ssh as { username: string }).username = 'trocado';
      return h;
    });
    const response = await t.callList({ approvalId: id });
    expect(response.json().status).toBe('ERROR');
    expect(t.decrypt).not.toHaveBeenCalled();
    expect(t.clientFactory).not.toHaveBeenCalled();
  });
});

describe('duas sessoes da mesma aprovacao (diagnose_vsi sem ACs persistidos)', () => {
  const VERBOSE = S.SCEN_A_VSI.replace(/L2-PPPOE-3901/g, 'X');
  const diagnose = (t: Awaited<ReturnType<typeof build>>, approvalId: string | undefined) =>
    t.server.inject({ method: 'POST', url: '/api/vsi-mcp/tools/diagnose_vsi', payload: { hostId: 'h-a', vsiName: 'X', includeMac: true, homologation: true, approvalId } });

  it('a coleta abre a 2a sessao com a MESMA aprovacao (consumida uma vez); depois a aprovacao esta encerrada', async () => {
    const t = await build({ outputs: { 'display vsi name X verbose': VERBOSE } });
    const id = t.store.create({ hostId: 'h-a', vsiId: approvalScope('X'), createdBy: 'admin' }).approvalId;
    const response = await diagnose(t, id);
    expect(response.statusCode).toBe(200);
    expect(t.clientFactory).toHaveBeenCalledTimes(2);
    expect(t.decrypt).toHaveBeenCalledTimes(2);
    expect(t.spies.consumeApproval).toHaveBeenCalledTimes(1);
    const sequences = t.spies.withCredential.mock.calls.map((c) => [(c[0] as { sequence: number }).sequence, (c[0] as { approvalId: string }).approvalId]);
    expect(sequences).toEqual([[1, id], [2, id]]);
    expect(response.body).not.toContain(PASSWORD);
    expect((await diagnose(t, id)).statusCode).toBe(423); // aprovacao esgotada: nem cofre nem SSH
    expect(t.decrypt).toHaveBeenCalledTimes(2);
    expect(t.clientFactory).toHaveBeenCalledTimes(2);
  });

  it('chamador que tente uma 3a sessao direto no coletor, com a aprovacao esgotada, e recusado antes do cofre', async () => {
    const t = await build({ outputs: { 'display vsi name X verbose': VERBOSE } });
    const id = t.store.create({ hostId: 'h-a', vsiId: approvalScope('X'), createdBy: 'admin' }).approvalId;
    await diagnose(t, id);
    for (const sequence of [1, 2] as const) {
      const error = await t.collector.collect(host('h-a', 'PE-A'), [], { signal: new AbortController().signal, audit: () => {}, approvalId: id, sequence }).catch((e: Error) => e);
      expect((error as Error).message).toBe('Autorizacao ja utilizada');
    }
    expect(t.decrypt).toHaveBeenCalledTimes(2);
    expect(t.clientFactory).toHaveBeenCalledTimes(2);
  });
});

describe('leituras da interface nunca acionam o broker', () => {
  const golden = () =>
    JSON.parse(readFileSync(join(__dirname, '..', '..', '..', '..', '..', 'web', 'src', 'components', 'diagnostics', 'service', 'fixtures', 'engine-replay-3072-vta-mcp.json'), 'utf8'));

  it('status, listar e abrir resultado guardado: zero chamadas ao broker, ao cofre e ao cliente SSH', async () => {
    writeFileSync(join(archiveDir, 'a.json'), JSON.stringify({ ...golden(), runId: 'homolog-3072', completedAt: '2026-11-17T00:15:30.000Z' }));
    const t = await build({ current: user('VIEWER') });
    const urls = [
      '/api/vsi-mcp/status',
      '/api/vsi-service-diagnostics/status',
      '/api/vsi-service-diagnostics',
      '/api/vsi-service-diagnostics?vsiName=3072-QinQ-CDB-MANTIQUEIRA',
      '/api/vsi-service-diagnostics/homolog-3072',
      '/api/vsi-service-diagnostics/nao-existe',
    ];
    for (const url of urls) await t.server.inject({ method: 'GET', url });
    expect(t.spies.withCredential).not.toHaveBeenCalled();
    expect(t.spies.preflight).not.toHaveBeenCalled();
    expect(t.spies.consumeApproval).not.toHaveBeenCalled();
    expect(t.decrypt).not.toHaveBeenCalled();
    expect(t.hosts.getHost).not.toHaveBeenCalled();
    expect(t.clientFactory).not.toHaveBeenCalled();
  });

  it('o broker nao e alcancavel por nenhuma rota GET: so as ferramentas ao vivo (POST) o usam', async () => {
    const t = await build();
    const routes = (t.server.printRoutes({ commonPrefix: false }) as string).split('\n');
    expect(routes.join('\n')).not.toMatch(/credential|broker|ssh-pass|lease/i);
  });
});

describe('guarda estrutural: o motor VSI so chega a senha pelo broker', () => {
  const read = (...p: string[]) => readFileSync(join(__dirname, ...p), 'utf8');
  it('o coletor ao vivo e o resto do motor nao leem o cofre diretamente', () => {
    for (const f of ['live-collector.ts', 'tools.ts', 'correlator.ts', 'parsers.ts'])
      expect(read(f), f).not.toMatch(/getDecryptedSshCredentials/);
    // a unica referencia no motor e a do proprio broker
    expect(read('ssh-credential-broker.ts')).toMatch(/getDecryptedSshCredentials/);
  });
  it('a composicao da API injeta o broker no coletor e a aprovacao e consumida por ele', () => {
    const routes = read('..', '..', '..', 'routes.ts');
    expect(routes).toMatch(/new SshVsiMcpLiveCollector\(hosts, vsiCredentialBroker\)/);
    expect(routes).toMatch(/vsiCredentialBroker\.consumeApproval\(/);
    expect(routes).toMatch(/vsiCredentialBroker = vsiMcpEnabled\(\)/); // sem a flag, o broker nem existe
  });
});
