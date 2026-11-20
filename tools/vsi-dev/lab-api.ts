/**
 * API DE LABORATORIO para testar o MCP DEDICADO (B2). SOMENTE DESENVOLVIMENTO/LABORATORIO.
 *
 * Sobe, em loopback, as MESMAS rotas /api/vsi-mcp/* e /api/vsi-service-diagnostics (codigo real da R3.1 + politica B2),
 * com o MESMO encadeamento de producao (VsiMcpTools -> SshVsiMcpLiveCollector -> SshCredentialBroker -> SshClientImpl),
 * e com equipamentos SINTETICOS: servidores SSH locais que emulam um VRP (S6730) respondendo com as capturas reais
 * sanitizadas do repositorio. Nenhum equipamento, banco, cofre ou credencial reais. Nao toca em /opt, systemd ou AUTO.
 *
 *  - host PILOTO (perfil valido) -> servidor SSH sintetico "BHE-VTA-6730-MPLS-01";
 *  - host F1A    (perfil presente DE PROPOSITO, para provar a exclusao em camadas) -> outro servidor sintetico: qualquer
 *    conexao a ele e contabilizada como violacao;
 *  - host OUTRO  (sem perfil).
 *
 * Contas (senhas aleatorias gravadas em LAB_DIR/secrets.json, 0600): svc-mcp-vsi (OPERATOR), op-humano (OPERATOR),
 * admin-humano e admin-antigo (ADMIN), viewer (VIEWER).
 */
import Fastify from 'fastify';
import cookie from '@fastify/cookie';
import { createHash, randomBytes } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Server, utils } from 'ssh2';
import { ZodError } from 'zod';
import type { AuthUser, HostRecord } from '@gmj/shared';
import { VsiDiagnosticApprovalStore } from '../../apps/api/src/infrastructure/mpls/vsi-diagnostic-approval';
import { createVsiMcpEngine } from '../../apps/api/src/infrastructure/mpls/vsi-mcp/engine';
import { VsiServiceDiagnosticService } from '../../apps/api/src/infrastructure/mpls/vsi-service/service';
import { registerVsiMcpRoutes } from '../../apps/api/src/vsi-mcp-routes';
import { decideServiceAccountRoute, isVsiMcpServiceAccount, SERVICE_ACCOUNT_DENIED_CODE } from '../../apps/api/src/infrastructure/mpls/vsi-mcp/service-account-guard';
import { registerVsiServiceDiagnosticRoutes } from '../../apps/api/src/vsi-service-diagnostic-routes';
// capturas reais sanitizadas (loader .txt=text no esbuild; tipos em txt.d.ts)
import FX_VERSION from '../../apps/api/src/infrastructure/mpls/__fixtures__/vta-3072-mcp-20261116/vta-version.txt';
import FX_VSI from '../../apps/api/src/infrastructure/mpls/__fixtures__/vta-3072-mcp-20261116/vta-vsi-verbose.txt';
import FX_CFG_SUB from '../../apps/api/src/infrastructure/mpls/__fixtures__/vta-3072-mcp-20261116/vta-config-eth-trunk26.3072.txt';
import FX_CFG from '../../apps/api/src/infrastructure/mpls/__fixtures__/vta-3072-mcp-20261116/vta-config-eth-trunk26.txt';
import FX_ETH from '../../apps/api/src/infrastructure/mpls/__fixtures__/vta-3072-mcp-20261116/vta-eth-trunk-26.txt';
import FX_ETB from '../../apps/api/src/infrastructure/mpls/__fixtures__/vta-3072-mcp-20261116/vta-e-trunk-brief.txt';
import FX_ET4 from '../../apps/api/src/infrastructure/mpls/__fixtures__/vta-3072-mcp-20261116/vta-e-trunk-4.txt';

const DIR = process.env.LAB_DIR ?? '/tmp/vsi-lab';
const PORT = Number(process.env.LAB_API_PORT ?? 3333);
const PILOT_ID = process.env.LAB_PILOT_ID ?? 'host-pilot-6730';
const F1A_ID = process.env.LAB_F1A_ID ?? 'host-377c554a-8d1e-47c4-baa4-f258693b4d91';
const OTHER_ID = 'host-outro-6730';
const SSH_USER = 'svc-lab';
const SSH_PASSWORD = randomBytes(12).toString('hex'); // senha SINTETICA do equipamento sintetico (nunca sai do processo)
const PROFILE_DAYS = Number(process.env.LAB_PROFILE_DAYS ?? 7);
const VSI = '3072-QinQ-CDB-MANTIQUEIRA';

mkdirSync(DIR, { recursive: true, mode: 0o700 });
mkdirSync(join(DIR, 'approvals'), { recursive: true, mode: 0o700 });
process.env.VSI_MCP_ACCESS_FILE = join(DIR, 'profiles.json');
process.env.VSI_MCP_ENABLED ??= 'true';
const AUDIT = join(DIR, 'audit.log');
const log = (event: object) => {
  const line = JSON.stringify({ at: new Date().toISOString(), ...event });
  appendFileSync(AUDIT, line + '\n', { mode: 0o600 });
  process.stdout.write(line + '\n');
};

/* ------------------------------ equipamento sintetico (VRP) ------------------------------ */
const bodyOf = (fixture: string): string => {
  const lines = fixture.replace(/\r/g, '').split('\n');
  return lines.slice(1, -1).join('\r\n'); // sem "<PROMPT>comando" inicial e sem o prompt final
};
const OUTPUTS: Record<string, string> = {
  'display version': bodyOf(FX_VERSION),
  [`display vsi name ${VSI} verbose`]: bodyOf(FX_VSI),
  'display current-configuration interface Eth-Trunk26.3072': bodyOf(FX_CFG_SUB),
  'display current-configuration interface Eth-Trunk26': bodyOf(FX_CFG),
  'display eth-trunk 26': bodyOf(FX_ETH),
  'display e-trunk brief': bodyOf(FX_ETB),
  'display e-trunk 4': bodyOf(FX_ET4),
};
const READ_ONLY = /^(display [A-Za-z0-9 _.:/-]+|screen-length 0 temporary)$/;

class FakeVrp {
  readonly received: Array<{ at: number; line: string; readOnly: boolean }> = [];
  connections = 0;
  open = 0;
  closed = 0;
  authFailures = 0;
  delayMs = 0;
  fingerprint = '';
  private server!: Server;
  constructor(private readonly prompt: string) {}
  async start(): Promise<number> {
    const key = utils.generateKeyPairSync('ed25519');
    const parsed = utils.parseKey(key.private);
    if (parsed instanceof Error) throw parsed;
    this.fingerprint = 'SHA256:' + createHash('sha256').update(parsed.getPublicSSH()).digest('base64').replace(/=+$/, '');
    this.server = new Server({ hostKeys: [key.private] }, (client) => {
      this.connections++;
      this.open++;
      client.on('close', () => { this.open--; this.closed++; });
      client.on('authentication', (ctx) => {
        if (ctx.method === 'password' && ctx.username === SSH_USER && ctx.password === SSH_PASSWORD) return ctx.accept();
        this.authFailures++;
        ctx.reject(['password']);
      });
      client.on('ready', () => {
        client.on('session', (accept) => {
          const session = accept();
          session.on('pty', (acceptPty) => acceptPty?.());
          session.on('shell', (acceptShell) => {
            const stream = acceptShell();
            stream.write(`\r\n${this.prompt}`);
            let buffer = '';
            stream.on('data', (chunk: Buffer) => {
              buffer += chunk.toString('utf8');
              let idx: number;
              while ((idx = buffer.search(/\r?\n/)) >= 0) {
                const line = buffer.slice(0, idx).trim();
                buffer = buffer.slice(idx).replace(/^\r?\n/, '');
                if (!line) continue;
                this.received.push({ at: Date.now(), line, readOnly: READ_ONLY.test(line) });
                const reply = () => {
                  let out: string;
                  if (line === 'screen-length 0 temporary') out = 'Info: The configuration takes effect on the current user terminal interface only.';
                  else out = OUTPUTS[line] ?? "Error: Unrecognized command found at '^' position.";
                  stream.write(`${line}\r\n${out}\r\n${this.prompt}`);
                };
                if (this.delayMs > 0) setTimeout(reply, this.delayMs);
                else reply();
              }
            });
          });
        });
      });
      client.on('error', () => undefined);
    });
    await new Promise<void>((r) => this.server.listen(0, '127.0.0.1', r));
    return (this.server.address() as { port: number }).port;
  }
}

const pilotVrp = new FakeVrp('<BHE-VTA-6730-MPLS-01>');
const f1aVrp = new FakeVrp('<F1A-LAB>');
const pilotSshPort = await pilotVrp.start();
const f1aSshPort = await f1aVrp.start();

/* ------------------------------ inventario e perfis (sinteticos) ------------------------------ */
const mkHost = (id: string, name: string, port: number): HostRecord =>
  ({ id, name, hostname: name, vendor: '', model: '', sshEnabled: true, ssh: { host: '127.0.0.1', port, username: SSH_USER, contextCommand: null, credentialConfigured: true } }) as unknown as HostRecord;
const hostsById: Record<string, HostRecord> = {
  [PILOT_ID]: mkHost(PILOT_ID, 'BHE-VTA-6730-MPLS-01', pilotSshPort),
  [F1A_ID]: mkHost(F1A_ID, 'BHE-VTA-F1A-BGP-01', f1aSshPort),
  [OTHER_ID]: mkHost(OTHER_ID, 'OUTRO-6730', pilotSshPort),
};
const now = Date.now();
const iso = (t: number) => new Date(t).toISOString();
const validFrom = iso(now - (Math.abs(PROFILE_DAYS) + 1) * 86_400_000);
const expiresAt = iso(now + PROFILE_DAYS * 86_400_000);
const profileFor = (id: string, prompt: string, family: string, fp: string, port: number, ops: string[]) => ({
  hostId: id, endpoint: '127.0.0.1', port, username: SSH_USER, context: null, fingerprint: fp, initialPrompt: prompt, expectedPrompt: prompt,
  vendor: 'HUAWEI', family, disablePagingTemporary: true, validFrom, expiresAt, operations: ops, maxInterfaces: 8, vlans: [], carrierInterfaces: ['Eth-Trunk26'], eTrunks: [4],
});
const ALL_OPS = ['VERSION', 'VSI_LIST', 'VSI_VERBOSE', 'VSI_MAC', 'INTERFACE_CONFIG', 'INTERFACE_STATE', 'VLAN_INFO', 'ETRUNK_BRIEF', 'ETRUNK_INFO', 'ETH_TRUNK_INFO'];
const profiles = [profileFor(PILOT_ID, '<BHE-VTA-6730-MPLS-01>', 'S6730_V200', pilotVrp.fingerprint, pilotSshPort, ALL_OPS)];
// Perfil da F1A PRESENTE de proposito: a exclusao tem de valer mesmo com perfil (erro humano simulado).
if (process.env.LAB_PROFILE_INCLUDE_F1A !== '0') profiles.push(profileFor(F1A_ID, '<F1A-LAB>', 'NE8000_V800', f1aVrp.fingerprint, f1aSshPort, ['VERSION', 'VSI_VERBOSE']));
writeFileSync(join(DIR, 'profiles.json'), JSON.stringify({ profiles }, null, 2), { mode: 0o600 });

/* ------------------------------ contas e sessoes ------------------------------ */
const ACCOUNTS: Record<string, AuthUser['role']> = { 'svc-mcp-vsi': 'OPERATOR', 'op-humano': 'OPERATOR', 'admin-humano': 'ADMIN', 'admin-antigo': 'ADMIN', viewer: 'VIEWER' };
// Reaproveita as senhas se ja existirem (permite reiniciar a API de laboratorio sem invalidar as credenciais dos clientes).
const secretsFile = join(DIR, 'secrets.json');
const secrets: Record<string, string> = existsSync(secretsFile)
  ? (JSON.parse(readFileSync(secretsFile, 'utf8')) as Record<string, string>)
  : Object.fromEntries(Object.keys(ACCOUNTS).map((u) => [u, randomBytes(18).toString('hex')]));
writeFileSync(secretsFile, JSON.stringify(secrets), { mode: 0o600 });
// Somente laboratorio: permite aos testes provar que a senha SINTETICA do equipamento nunca vaza em saida/log.
writeFileSync(join(DIR, 'ssh.pass.lab'), SSH_PASSWORD, { mode: 0o600 });
const sessions = new Map<string, AuthUser>();
const userOf = (token: string | undefined): AuthUser | null => sessions.get(token ?? '') ?? null;

/* ------------------------------ mesma fiacao de producao (routes.ts) ------------------------------ */
const approvals = new VsiDiagnosticApprovalStore(join(DIR, 'approvals'));
const hosts = {
  getHost: async (id: string) => hostsById[id] ?? null,
  getDecryptedSshCredentials: async () => ({ username: SSH_USER, password: SSH_PASSWORD }),
};
const mpls = { listVsis: async () => [] };
// MESMA fabrica de producao (politica obrigatoria + broker + coletor): flag ligada sem politica completa => motor NAO nasce.
const engine = createVsiMcpEngine({
  env: process.env,
  hosts: hosts as never,
  mpls: mpls as never,
  approvals,
  log: {
    info: (obj, msg) => log({ type: msg, ...obj }),
    warn: (obj, msg) => log({ type: msg, ...obj }),
    error: (obj, msg) => log({ type: msg, level: 'error', ...obj }),
  },
});
const tools = engine.tools;

const app = Fastify({ logger: false });
await app.register(cookie);
app.setErrorHandler((error, _req, reply) => {
  if (error instanceof ZodError) return reply.code(400).send({ message: 'Invalid request' });
  // Como a API real: erros de dominio carregam statusCode (ex.: 423 aprovacao ausente/expirada/usada).
  const code = (error as { statusCode?: number }).statusCode;
  return reply.code(typeof code === 'number' && code >= 400 && code < 600 ? code : 500).send({ message: error instanceof Error ? error.message.slice(0, 160) : 'erro' });
});
const currentUser = async (req: { cookies: Record<string, string | undefined> }) => userOf(req.cookies.netvision_session);

app.get('/health', async () => ({ status: 'ok', service: 'vsi-lab-api' }));
// R3.3: MESMO bloqueio central da API real (routes.ts): conta de servico so alcanca a lista fechada, antes de qualquer handler.
app.addHook('preHandler', async (req, reply) => {
  const path = req.url.split('?')[0] ?? '';
  if (!path.startsWith('/api/') || path === '/api/auth/login') return;
  const user = await currentUser(req as never);
  if (user && isVsiMcpServiceAccount(user)) {
    const d = decideServiceAccountRoute({ method: req.method, url: req.url, routePattern: req.routeOptions?.url, params: req.params });
    if (!d.allowed) return reply.code(403).send({ code: SERVICE_ACCOUNT_DENIED_CODE, message: 'Conta de servico sem permissao para esta rota' });
  }
});
// rotas "operacionais" de mentira, so para PROVAR no E2E que a sessao da conta de servico nao as alcanca (e a de humano sim)
app.get('/api/hosts', async () => ({ hosts: ['lab'] }));
app.delete('/api/hosts/:id', async () => ({ deleted: true }));
app.post('/api/bgp/mitigation/profiles/:id/command', async () => ({ executed: true }));
app.post('/api/auth/login', async (req, reply) => {
  const b = (req.body ?? {}) as { usernameOrEmail?: string; password?: string };
  const u = b.usernameOrEmail ?? '';
  if (!(u in ACCOUNTS) || secrets[u] !== b.password) return reply.code(401).send({ message: 'invalid' });
  const token = randomBytes(24).toString('hex');
  sessions.set(token, { id: `id-${u}`, username: u, role: ACCOUNTS[u]! } as AuthUser);
  return reply.header('set-cookie', `netvision_session=${token}; Path=/; HttpOnly`).send({ ok: true });
});
app.post('/api/auth/logout', async (req, reply) => {
  const t = (req.cookies as Record<string, string | undefined>).netvision_session;
  if (t) sessions.delete(t);
  return reply.send({ ok: true });
});
app.get('/api/auth/me', async (req, reply) => {
  const user = await currentUser(req as never);
  return user ? { user } : reply.code(401).send({ message: 'Nao autenticado' });
});

registerVsiMcpRoutes(app, tools, currentUser as never, approvals, process.env);
registerVsiServiceDiagnosticRoutes(
  app,
  tools ? new VsiServiceDiagnosticService({ hosts, mpls: mpls as never, tools, engineVersion: 'lab' }) : null,
  null,
  currentUser as never,
  { ...process.env, VSI_SERVICE_DIAGNOSTIC_ENABLED: 'true' },
  null,
);

// Estado de laboratorio (somente leitura + atraso do equipamento sintetico); NAO existe em producao.
app.get('/lab/state', async () => ({
  pilot: { open: pilotVrp.open, closed: pilotVrp.closed, connections: pilotVrp.connections, authFailures: pilotVrp.authFailures, received: pilotVrp.received.map((r) => ({ line: r.line, readOnly: r.readOnly })) },
  f1a: { connections: f1aVrp.connections, authFailures: f1aVrp.authFailures, received: f1aVrp.received.length },
  ids: { pilot: PILOT_ID, f1a: F1A_ID, other: OTHER_ID, vsi: VSI },
}));
app.post('/lab/ssh-delay', async (req) => {
  pilotVrp.delayMs = Number((req.body as { ms?: number } | null)?.ms ?? 0);
  return { delayMs: pilotVrp.delayMs };
});

await app.listen({ host: '127.0.0.1', port: PORT });
log({ type: 'start', engine: Boolean(tools), policy: engine.policy, port: PORT, pilotSshPort, f1aSshPort, profileDays: PROFILE_DAYS, env: { executors: process.env.VSI_MCP_EXECUTOR_ACCOUNTS ?? null, denied: process.env.VSI_MCP_DENIED_HOST_IDS ?? null } });
