/**
 * LABORATORIO ISOLADO da integracao Web -> MCP dedicado. NAO e codigo de producao (nao entra no bundle da API).
 *
 * Sobe uma API MINIMA que reutiliza o codigo REAL: rotas /api/vsi-mcp (motor VsiMcpTools + politica), rotas /api/vsi-mcp/web e o
 * McpDedicatedClient. Diferencas deliberadas: banco/inventario/autenticacao sinteticos e o COLETOR SSH e FALSO (nenhum SSH, nenhuma
 * rede externa, nenhum equipamento). O MCP dedicado e um PROCESSO A PARTE (o bundle de producao) em 127.0.0.1:3343.
 *
 * Variaveis: LAB_PORT (3399), LAB_MCP_URL (http://127.0.0.1:3343), LAB_MCP_TOKEN_FILE, LAB_SVC_PASSWORD_FILE, LAB_APPROVAL_DIR, LAB_LOG.
 * VSIs com comportamento de teste no host piloto: `SLOW-VSI` (a coleta so termina ao ser cancelada/expirar), `TRUNC-VSI` (saida
 * truncada => sem evidencia conclusiva), `L2-PPPOE-3901` (saida completa).
 */
import Fastify from 'fastify';
import { appendFileSync, mkdirSync, readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import type { AuthUser } from '@gmj/shared';
import { VsiDiagnosticApprovalStore } from '../../apps/api/src/infrastructure/mpls/vsi-diagnostic-approval';
import { vsiMcpDeniedHosts, vsiMcpExecutorAllowed, type VsiMcpAccessProfile } from '../../apps/api/src/infrastructure/mpls/vsi-mcp/access-profile';
import { fakeCollector, host } from '../../apps/api/src/infrastructure/mpls/vsi-mcp/__fixtures__/harness';
import * as S from '../../apps/api/src/infrastructure/mpls/vsi-mcp/__fixtures__/synthetic';
import { VsiMcpLiveError, type VsiMcpLiveCollector } from '../../apps/api/src/infrastructure/mpls/vsi-mcp/live-collector';
import { McpDedicatedClient } from '../../apps/api/src/infrastructure/mpls/vsi-mcp/mcp-dedicated-client';
import { VsiMcpTools } from '../../apps/api/src/infrastructure/mpls/vsi-mcp/tools';
import { VsiMcpWebExecutions } from '../../apps/api/src/infrastructure/mpls/vsi-mcp/web-executions';
import { registerVsiMcpRoutes } from '../../apps/api/src/vsi-mcp-routes';
import { registerVsiMcpWebRoutes } from '../../apps/api/src/vsi-mcp-web-routes';

const PORT = Number(process.env.LAB_PORT ?? 3399);
const MCP_URL = process.env.LAB_MCP_URL ?? 'http://127.0.0.1:3343';
const TOKEN_FILE = process.env.LAB_MCP_TOKEN_FILE ?? '';
const SVC_PASSWORD = readFileSync(process.env.LAB_SVC_PASSWORD_FILE ?? '', 'utf8').trim();
const APPROVAL_DIR = process.env.LAB_APPROVAL_DIR ?? './approvals';
const LOG_FILE = process.env.LAB_LOG ?? '';
mkdirSync(APPROVAL_DIR, { recursive: true });

const SVC_ID = 'cmsvcaccount000000000001';
const ENV = {
  VSI_MCP_ENABLED: 'true',
  VSI_MCP_SERVICE_ACCOUNTS: 'svc-mcp-vsi',
  VSI_MCP_SERVICE_ACCOUNT_IDS: SVC_ID,
  VSI_MCP_EXECUTOR_ACCOUNTS: 'svc-mcp-vsi',
  VSI_MCP_DENIED_HOST_IDS: 'host-f1a',
} as NodeJS.ProcessEnv;

const HOSTS = [
  { id: 'host-pilot', name: 'BHE-VTA-6730-MPLS-01' },
  { id: 'host-s6750', name: 'BHE-VTA-S6750-MPLS-01' },
  { id: 'host-f1a', name: 'BHE-VTA-F1A-BGP-01' },
  { id: 'host-cemcen', name: 'CEM-CEN-6730-MPLS-01' },
];
const hostName = (id: string) => HOSTS.find((h) => h.id === id)?.name ?? id;
const NOW = Date.now();
// Perfil MCP: SOMENTE o piloto (como em producao). F1A tem perfil de proposito para provar o HOST_DENIED em todas as camadas.
const PROFILES = [
  { hostId: 'host-pilot', family: 'S6730_V200', validFrom: new Date(NOW - 3_600_000).toISOString(), expiresAt: new Date(NOW + 7 * 86_400_000).toISOString(), operations: ['VERSION', 'VSI_LIST', 'VSI_VERBOSE', 'VSI_MAC', 'INTERFACE_CONFIG', 'INTERFACE_STATE', 'VLAN_INFO', 'ETRUNK_BRIEF', 'ETRUNK_INFO', 'ETH_TRUNK_INFO'] },
  { hostId: 'host-f1a', family: 'NE8000_V800', validFrom: new Date(NOW - 3_600_000).toISOString(), expiresAt: new Date(NOW + 7 * 86_400_000).toISOString(), operations: ['VERSION', 'VSI_VERBOSE'] },
] as unknown as VsiMcpAccessProfile[];

const USERS: Record<string, { password: string; user: AuthUser }> = {
  admin: { password: 'lab-admin', user: { id: 'u-admin', username: 'admin', email: 'a@lab', name: 'Admin Lab', role: 'ADMIN' } },
  operador: { password: 'lab-operador', user: { id: 'u-op', username: 'operador', email: 'o@lab', name: 'Operador Lab', role: 'OPERATOR' } },
  viewer: { password: 'lab-viewer', user: { id: 'u-view', username: 'viewer', email: 'v@lab', name: 'Viewer Lab', role: 'VIEWER' } },
  'svc-mcp-vsi': { password: SVC_PASSWORD, user: { id: SVC_ID, username: 'svc-mcp-vsi', email: 's@lab', name: 'svc', role: 'OPERATOR' } },
};

const logLine = (obj: object, msg: string) => {
  const line = JSON.stringify({ ts: new Date().toISOString(), service: 'lab-api', msg, ...obj });
  if (LOG_FILE) appendFileSync(LOG_FILE, `${line}\n`);
  process.stdout.write(`${line}\n`);
};

/* ---- coletor FALSO (sem SSH) ---- */
const PILOT_PROMPT = '<BHE-VTA-6730-MPLS-01>';
const verbose = (name: string) => S.SCEN_A_VSI.replace(/L2-PPPOE-3901/g, name).replace(/<PE-A>/g, PILOT_PROMPT);
const outputs: Record<string, Record<string, string>> = {
  'host-pilot': {
    'display version': S.NE_VERSION,
    'display vsi name L2-PPPOE-3901 verbose': verbose('L2-PPPOE-3901'),
    'display vsi name SLOW-VSI verbose': verbose('SLOW-VSI'),
    'display vsi name TRUNC-VSI verbose': verbose('TRUNC-VSI').trimEnd().replace(new RegExp(`${PILOT_PROMPT}$`), ''),
  },
};
const base = fakeCollector(outputs, 'S6730_V200');
let active = 0;
const collector: VsiMcpLiveCollector = {
  ...base.collector,
  activeSessions: () => active,
  async collect(h, operations, options) {
    active++;
    try {
      const slow = operations.some((o) => 'vsiName' in o && o.vsiName === 'SLOW-VSI');
      if (slow)
        await new Promise<void>((_resolve, reject) => {
          if (options.signal.aborted) return reject(new VsiMcpLiveError('ABORTED', 'Operacao abortada'));
          options.signal.addEventListener('abort', () => reject(new VsiMcpLiveError('ABORTED', 'Operacao abortada')), { once: true });
        });
      return await base.collector.collect(h, operations, options);
    } finally {
      active--;
    }
  },
};

const approvals = new VsiDiagnosticApprovalStore(APPROVAL_DIR);
let executions: VsiMcpWebExecutions | null = null;
const persisted = (hostId: string) => [
  ...(hostId === 'host-pilot' ? ['L2-PPPOE-3901', 'SLOW-VSI', 'TRUNC-VSI'] : hostId === 'host-s6750' ? ['VLAN3049-TOPUM', '3534-73S-IP'] : []),
].map((name, i) => ({
  id: `${hostId}-vsi-${i}`, hostId, name, signalingType: 'LDP', rd: null, vsiId: 3, status: 'UP', operationalStatus: 'UP', adminStatus: 'UP', mtu: 1500, vcType: 'VLAN', tunnelPolicy: null,
  description: null, vlanId: 3901 + i, localInterfaceId: null, source: 'SNMP', lastSeenAt: new Date().toISOString(), createdAt: '', updatedAt: '', acs: [], pws: [],
}));
const tools = new VsiMcpTools({
  hosts: { getHost: async (id) => (HOSTS.some((h) => h.id === id) ? host(id, hostName(id)) : null) },
  mpls: { listVsis: async (id) => persisted(id) as never },
  live: collector,
  consumeApproval: (approvalId, hostId, scope, operator) => void approvals.consume(approvalId, hostId, scope, Date.now(), operator.username),
  peekApproval: (approvalId, hostId, scope, operator) => void approvals.peek(approvalId, hostId, scope, Date.now(), operator.username),
  audit: (event) => {
    logLine(event, 'vsi-mcp: comando somente leitura');
    executions?.recordCommand(event);
  },
  executorAllowed: (operator) => vsiMcpExecutorAllowed(operator, ENV),
  hostDenied: (hostId) => vsiMcpDeniedHosts(ENV).has(hostId),
});

const app = Fastify({ logger: false });
const sessions = new Map<string, AuthUser>();
const cookieUser = (request: { headers: Record<string, unknown> }): AuthUser | null => {
  const m = /netvision_session=([^;]+)/.exec(String(request.headers.cookie ?? ''));
  return (m && sessions.get(m[1]!)) || null;
};
const login = (username: string, password: string) => {
  const entry = USERS[username];
  if (!entry || entry.password !== password) return null;
  const token = randomUUID();
  sessions.set(token, entry.user);
  return token;
};
app.post('/api/auth/login', async (request, reply) => {
  const body = request.body as { usernameOrEmail?: string; password?: string };
  const token = login(body?.usernameOrEmail ?? '', body?.password ?? '');
  if (!token) return reply.code(401).send({ message: 'invalid' });
  return reply.header('set-cookie', `netvision_session=${token}; Path=/; HttpOnly`).send({ user: sessions.get(token) });
});
// Atalho de LABORATORIO para o navegador: /api/lab/login?as=admin (sem senha) — so existe neste servidor.
app.get('/api/lab/login', async (request, reply) => {
  const as = String((request.query as { as?: string }).as ?? 'admin');
  const entry = USERS[as];
  if (!entry || as === 'svc-mcp-vsi') return reply.code(400).send({ message: 'usuario invalido' });
  const token = randomUUID();
  sessions.set(token, entry.user);
  return reply.header('set-cookie', `netvision_session=${token}; Path=/; HttpOnly`).send({ ok: true, as });
});
app.get('/api/auth/me', async (request, reply) => {
  const u = cookieUser(request);
  return u ? { user: u } : reply.code(401).send({ message: 'Sessão operacional obrigatória' });
});
app.post('/api/auth/logout', async () => ({ ok: true }));
app.get('/api/auth/status', async (request) => ({ required: true, user: cookieUser(request) }));

// Inventario minimo para a tela de diagnostico (o resto da aplicacao responde 404 neste laboratorio).
app.get('/api/hosts', async () => HOSTS.map((h) => ({ ...h, displayName: h.name, hostname: h.name, ip: '10.0.0.1', managementIp: '10.0.0.1', status: 'UP' })));
app.get('/api/hosts/:hostId/mpls', async (request) => {
  const { hostId } = request.params as { hostId: string };
  return { supported: true, capabilities: { vsi: true, pw: true, ac: true }, source: 'SNMP', lastPollingAt: new Date().toISOString(), lastSuccessAt: new Date().toISOString(), lastErrorSafe: null, summary: {}, vsis: persisted(hostId) };
});
app.get('/api/diagnostics/status', async () => ({ diagnosticEnabled: false, diagnosticTrust: 'UNAVAILABLE' })); // o LEGADO fica desativado no laboratorio
app.get('/api/vsi-service-diagnostics/status', async () => ({ enabled: false, engineAvailable: false, legacyAvailable: false }));

registerVsiMcpRoutes(app, tools, async (request) => cookieUser(request), approvals, ENV);
const mcp = new McpDedicatedClient({ baseUrl: MCP_URL, tokenFile: TOKEN_FILE });
executions = new VsiMcpWebExecutions(mcp, { log: { info: logLine, warn: logLine } });
registerVsiMcpWebRoutes(app, {
  executions,
  mcp,
  approvals,
  currentUser: async (request) => cookieUser(request),
  resolveServiceAccount: async (username) => USERS[username]?.user ?? null,
  env: ENV,
  readProfiles: async () => PROFILES,
});

void (async () => {
  await app.listen({ port: PORT, host: '127.0.0.1' });
  logLine({ port: PORT, mcp: MCP_URL }, 'lab-api: pronto (coletor FALSO; nenhum SSH)');
})();
