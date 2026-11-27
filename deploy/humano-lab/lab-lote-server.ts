/**
 * LABORATORIO ISOLADO do LOTE + TOFU do diagnostico humano VSI/VPLS. NAO e codigo de producao (nao entra no bundle da API).
 *
 * Reutiliza o codigo REAL: registerVsiDiagnosticBatchRoutes (rotas ADMIN), VsiDiagnosticBatchStore (perfis, chaves TOFU, auditoria),
 * readEffectiveVsiAccessProfiles, InventoryVsiDiagnosticRunner e o cliente SSH real (SshClientImpl) com o verificador de chave do TOFU.
 * Diferenca deliberada: os "equipamentos" sao servidores SSH FALSOS (ssh2) em 127.0.0.1, um por host, que respondem `display version`
 * com a captura real homologada. Nenhum SSH externo, nenhuma rede, nenhum equipamento, nenhum segredo real.
 *
 * Rotas /api/lab/* sao SOMENTE do laboratorio (controle dos equipamentos falsos e execucao direta de UMA leitura `display version`).
 * A aprovacao one-shot da execucao nao e exercitada aqui: ela ja tem laboratorio proprio (lab-humano-server) e testes de unidade.
 *
 * Variaveis: LAB_PORT (3340), LAB_DIR (diretorio de trabalho: lote/, manual.json), LAB_LOG.
 */
import Fastify from 'fastify';
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createHash, generateKeyPairSync, randomUUID } from 'node:crypto';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { Server, utils, type Connection } from 'ssh2';
import type { AuthUser, HostRecord } from '@gmj/shared';
import { InventoryVsiDiagnosticRunner } from '../../apps/api/src/infrastructure/mpls/vsi-diagnostic-ssh';
import { registerVsiDiagnosticBatchRoutes } from '../../apps/api/src/vsi-diagnostic-batch-routes';
import { readEffectiveVsiAccessProfiles } from '../../apps/api/src/infrastructure/mpls/vsi-diagnostic-batch/effective-profiles';
import { BatchError, VsiDiagnosticBatchStore } from '../../apps/api/src/infrastructure/mpls/vsi-diagnostic-batch/store';
import type { BatchHost } from '../../apps/api/src/infrastructure/mpls/vsi-diagnostic-batch/eligibility';
import { vsiMcpDeniedHosts } from '../../apps/api/src/infrastructure/mpls/vsi-mcp/access-profile';

const PORT = Number(process.env.LAB_PORT ?? 3340);
const DIR = process.env.LAB_DIR ?? './lab-lote';
const LOG_FILE = process.env.LAB_LOG ?? '';
const F1A = 'host-f1a';
mkdirSync(join(DIR, 'lote'), { recursive: true, mode: 0o700 });
const MANUAL = join(DIR, 'manual.json');
writeFileSync(MANUAL, JSON.stringify({ profiles: [] }), { mode: 0o600 });
const ENV = {
  VSI_DIAGNOSTIC_ENABLED: 'true',
  VSI_DIAGNOSTIC_BATCH_ENABLED: 'true',
  VSI_DIAGNOSTIC_BATCH_DIR: join(DIR, 'lote'),
  VSI_DIAGNOSTIC_ACCESS_FILE: MANUAL,
  VSI_MCP_DENIED_HOST_IDS: F1A,
} as NodeJS.ProcessEnv; // VSI_DIAGNOSTIC_HOST_KEY_POLICY ausente => padrao TOFU
const FX = new URL('../../apps/api/src/infrastructure/mpls/__fixtures__/', import.meta.url);
const VERSION_OUT = readFileSync(new URL('bhe-vta-local-full-20261022/version.sanitized.txt', FX), 'utf8').replace(/\r?\n<[^>\n]+>\s*$/, '');

const logLine = (obj: object, msg: string) => {
  const line = JSON.stringify({ ts: new Date().toISOString(), service: 'lab-lote', msg, ...obj });
  if (LOG_FILE) appendFileSync(LOG_FILE, `${line}\n`);
  process.stdout.write(`${line}\n`);
};

/* ---------------- equipamentos FALSOS (um servidor ssh2 por host) ---------------- */
const newKey = () => {
  const pem = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ type: 'pkcs1', format: 'pem' }) as string;
  const parsed = utils.parseKey(pem);
  if (parsed instanceof Error || Array.isArray(parsed)) throw new Error('chave de laboratorio invalida');
  return { pem, fingerprint: 'SHA256:' + createHash('sha256').update(parsed.getPublicSSH()).digest('base64').replace(/=+$/, '') };
};
interface Equipment {
  id: string;
  name: string;
  port: number;
  key: ReturnType<typeof newKey>;
  server: Server | null;
  connections: Set<Connection>;
  stats: { tcpConnections: number; passwordAttempts: number; commands: string[] };
}
const EQUIPMENT = new Map<string, Equipment>();
async function startEquipment(eq: Equipment, port: number) {
  eq.stats = { tcpConnections: 0, passwordAttempts: 0, commands: [] };
  const server = new Server({ hostKeys: [eq.key.pem] }, (client) => {
    eq.stats.tcpConnections++;
    eq.connections.add(client);
    client.on('error', () => undefined);
    client.on('close', () => eq.connections.delete(client));
    client.on('authentication', (ctx) => {
      if (ctx.method === 'password') {
        eq.stats.passwordAttempts++; // so a SENHA conta: o ssh2 tenta `none` antes
        if (ctx.password === 'lab-secret') return ctx.accept();
      }
      ctx.reject();
    });
    client.on('ready', () =>
      client.on('session', (accept) => {
        const session = accept();
        session.on('pty', (a) => a());
        session.on('shell', (a) => {
          const channel = a();
          channel.on('error', () => undefined);
          channel.write(`<${eq.name}>\r\n`);
          let buffer = '';
          channel.on('data', (data: Buffer) => {
            buffer += data.toString();
            if (!buffer.includes('\r\n')) return;
            const command = buffer.split('\r\n')[0]!;
            buffer = '';
            eq.stats.commands.push(command);
            channel.write(`${command}\r\n${command === 'display version' ? VERSION_OUT.replaceAll('<BHE-VTA-6730-MPLS-01>', `<${eq.name}>`) : ''}\r\n<${eq.name}>\r\n`);
          });
        });
      }),
    );
  });
  await new Promise<void>((resolve) => server.listen(port, '127.0.0.1', resolve));
  eq.server = server;
  eq.port = (server.address() as AddressInfo).port;
}
async function stopEquipment(eq: Equipment) {
  eq.connections.forEach((c) => c.end());
  await new Promise<void>((resolve) => (eq.server ? eq.server.close(() => resolve()) : resolve()));
  eq.server = null;
}
const SPEC: Array<[string, string]> = [['host-lab-1', 'LAB-PE-1'], ['host-lab-2', 'LAB-PE-2'], ['host-lab-3', 'LAB-PE-3'], [F1A, 'LAB-F1A']];

/* ---------------- inventario sintetico (mesma forma do inventario real) ---------------- */
const batchHost = (eq: Equipment): BatchHost => ({
  id: eq.id,
  name: eq.name,
  status: 'UP',
  vendor: 'Huawei',
  model: 'S6730',
  deviceType: 'ROUTER',
  sshEnabled: true,
  ssh: { host: '127.0.0.1', port: eq.port, username: 'reader', credentialConfigured: true, authenticationType: 'PASSWORD', contextCommand: null },
  bgpMonitoringEnabled: eq.id === F1A,
  sourceHealth: { SSH: { state: 'CONNECTED', lastSuccess: new Date().toISOString() } },
});
const SYS = 'Huawei Versatile Routing Platform Software VRP (R) software, Version 5.170 (S6730-H48X6C V200R022C00SPC500)';
const inventory = {
  load: async () => ({
    hosts: [...EQUIPMENT.values()].map(batchHost),
    facts: (id: string) => ({ platform: { sysName: null, sysDescr: SYS }, vsiSupported: true, autoMitigation: id === F1A }),
  }),
};
const hostRecord = (id: string) => {
  const eq = EQUIPMENT.get(id);
  return eq ? ({ ...batchHost(eq), ip: '127.0.0.1', managementIp: '127.0.0.1', interfaces: [] } as unknown as HostRecord) : null;
};

/* ---------------- codigo REAL: armazem, rotas do lote e runner ---------------- */
const denied = (hostId: string) => vsiMcpDeniedHosts(ENV).has(hostId);
const store = new VsiDiagnosticBatchStore(ENV.VSI_DIAGNOSTIC_BATCH_DIR!, {
  isHostDenied: denied,
  onSecurityAlert: (alert) => logLine(alert, 'ALERTA DE SEGURANCA: chave SSH do equipamento mudou; conexao bloqueada'),
});
const runner = new InventoryVsiDiagnosticRunner(
  { getHost: async (id: string) => hostRecord(id), getDecryptedSshCredentials: async () => ({ password: 'lab-secret' }) } as never,
  () => readEffectiveVsiAccessProfiles(ENV),
  store,
);

const USERS: Record<string, AuthUser> = {
  admin: { id: 'u-admin', username: 'admin', email: 'a@lab', name: 'Admin Lab', role: 'ADMIN' },
  operador: { id: 'u-op', username: 'operador', email: 'o@lab', name: 'Operador Lab', role: 'OPERATOR' },
};
const sessions = new Map<string, AuthUser>();
const cookieUser = (request: { headers: Record<string, unknown> }): AuthUser | null => {
  const m = /netvision_session=([^;]+)/.exec(String(request.headers.cookie ?? ''));
  return (m && sessions.get(m[1]!)) || null;
};
const app = Fastify({ logger: false });
app.setErrorHandler((error, _q, r) => {
  const e = error as BatchError;
  return r.code(e.statusCode ?? 400).send({ message: e.message, code: e.code });
});
registerVsiDiagnosticBatchRoutes(app, { currentUser: async (request) => cookieUser(request), store, inventory, env: ENV, log: (obj, msg) => logLine(obj, msg) });

app.get('/api/lab/login', async (request, reply) => {
  const user = USERS[String((request.query as { as?: string }).as ?? 'admin')];
  if (!user) return reply.code(400).send({ message: 'usuario invalido' });
  const token = randomUUID();
  sessions.set(token, user);
  return reply.header('set-cookie', `netvision_session=${token}; Path=/; HttpOnly`).send({ ok: true });
});
// Executa UMA leitura `display version` pelo runner real (cliente SSH real + verificador TOFU). So laboratorio.
app.post('/api/lab/run-version/:hostId', async (request) => {
  const host = hostRecord((request.params as { hostId: string }).hostId);
  if (!host) return { ok: false, error: 'HOST_UNKNOWN' };
  try {
    const out = await runner.run(host, { kind: 'VERSION' }, new AbortController().signal, () => undefined);
    return { ok: true, outputBytes: out.length, hasVersion: /VRP/.test(out) };
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
});
app.get('/api/lab/equipment/:hostId', async (request) => {
  const eq = EQUIPMENT.get((request.params as { hostId: string }).hostId);
  return eq ? { id: eq.id, port: eq.port, fingerprint: eq.key.fingerprint, stats: eq.stats } : { error: 'unknown' };
});
// Troca a chave do equipamento no MESMO endpoint:porta (simula substituicao do equipamento ou interposicao).
app.post('/api/lab/equipment/:hostId/rotate-key', async (request) => {
  const eq = EQUIPMENT.get((request.params as { hostId: string }).hostId)!;
  const port = eq.port;
  await stopEquipment(eq);
  eq.key = newKey();
  await startEquipment(eq, port);
  return { id: eq.id, port: eq.port, fingerprint: eq.key.fingerprint };
});

void (async () => {
  for (const [id, name] of SPEC) {
    const eq: Equipment = { id, name, port: 0, key: newKey(), server: null, connections: new Set(), stats: { tcpConnections: 0, passwordAttempts: 0, commands: [] } };
    await startEquipment(eq, 0);
    EQUIPMENT.set(id, eq);
  }
  await app.listen({ port: PORT, host: '127.0.0.1' });
  logLine({ port: PORT, equipamentos: SPEC.length }, 'lab-lote: pronto (equipamentos SSH FALSOS em loopback; nenhum equipamento real)');
})();
