/**
 * LABORATORIO ISOLADO do diagnostico humano VSI/VPLS. NAO e codigo de producao (nao entra no bundle da API).
 *
 * Reutiliza o codigo REAL: VsiDiagnosticService (motor humano), registerVsiDiagnosticRoutes (rotas e portoes), VsiDiagnosticApprovalStore
 * (aprovacao one-shot em disco). Diferencas deliberadas: inventario/autenticacao sinteticos e o TRANSPORTE SSH e FALSO — as saidas dos
 * comandos vem das capturas reais ja homologadas (bhe-vta-*-20261022). Nenhum SSH, nenhuma rede externa, nenhum equipamento.
 *
 * Variaveis: LAB_PORT (3333), LAB_APPROVAL_DIR, LAB_LOG.
 * VSIs do PE local BHE-VTA-6730-MPLS-01 (cada uma exercita um ramo do motor):
 *   1041-IX-BH-V4      PW indexado -> PE remoto BHE-VTA-S6750 (caminho indexado)
 *   NOPW-1041          sem PW indexado; peer ao vivo -> S6750 (descoberta ao vivo)
 *   NOPEER-VSI         sem PW indexado e sem peer ao vivo (inconclusivo, so PE local)
 *   MULTI-VSI          dois peers ao vivo (nao escolhe)
 *   UNKNOWN-PEER-VSI   peer ao vivo fora do inventario
 *   NOAUTH-VSI         peer ao vivo e o CEM-CEN (sem perfil de diagnostico)
 *   SLOW-VSI           a coleta so termina ao ser cancelada (teste de cancelamento)
 * Equipamento excluido (F1A): BHE-VTA-F1A-BGP-01 (VSI F1A-VSI) — recusado em todas as camadas.
 */
import Fastify from 'fastify';
import { appendFileSync, mkdirSync, readFileSync } from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import { summarizeMpls, type AuthUser, type HostRecord, type MplsHostOverview, type MplsVsi } from '@gmj/shared';
import { VsiDiagnosticApprovalStore } from '../../apps/api/src/infrastructure/mpls/vsi-diagnostic-approval';
import { VsiDiagnosticError, VsiDiagnosticService } from '../../apps/api/src/infrastructure/mpls/vsi-diagnostic-service';
import { vsiMcpDeniedHosts } from '../../apps/api/src/infrastructure/mpls/vsi-mcp/access-profile';
import { vsiCommand, type VsiOperation } from '../../apps/api/src/infrastructure/mpls/vsi-diagnostic-policy';
import type { ObservationSink } from '../../apps/api/src/infrastructure/mpls/vsi-diagnostic-ssh';
import { registerVsiDiagnosticRoutes } from '../../apps/api/src/vsi-diagnostic-routes';

process.env.VSI_DIAGNOSTIC_ENABLED = 'true';
const PORT = Number(process.env.LAB_PORT ?? 3333);
const APPROVAL_DIR = process.env.LAB_APPROVAL_DIR ?? './approvals';
const LOG_FILE = process.env.LAB_LOG ?? '';
mkdirSync(APPROVAL_DIR, { recursive: true });
const ENV = { VSI_MCP_DENIED_HOST_IDS: 'host-f1a' } as NodeJS.ProcessEnv;
const denied = (hostId: string) => vsiMcpDeniedHosts(ENV).has(hostId);
const FX = new URL('../../apps/api/src/infrastructure/mpls/__fixtures__/', import.meta.url);
const fixture = (path: string) => readFileSync(new URL(path, FX), 'utf8');

const mk = (id: string, name: string, ip: string, extra: Partial<HostRecord> = {}) =>
  ({
    id,
    name,
    ip,
    managementIp: ip,
    vendor: 'Huawei',
    interfaces: [],
    sshEnabled: true,
    ssh: { host: ip, port: 2222, username: 'reader', credentialConfigured: true },
    ...extra,
  }) as unknown as HostRecord;
const A = mk('host-pilot', 'BHE-VTA-6730-MPLS-01', '10.100.101.0');
const B = mk('host-s6750', 'BHE-VTA-S6750-MPLS-01', '10.100.101.255');
const F = mk('host-f1a', 'BHE-VTA-F1A-BGP-01', '10.100.101.9');
const C = mk('host-cemcen', 'CEM-CEN-6730-MPLS-01', '10.100.101.77');
const HOSTS = [A, B, F, C];
const NO_PROFILE = new Set([C.id, F.id]); // sem perfil de diagnostico (F1A alem disso e excluida)

const NOW = new Date().toISOString();
const vsi = (host: HostRecord, name: string, pwTo: HostRecord | null): MplsVsi =>
  ({
    id: `${host.id}::${name}`,
    hostId: host.id,
    name,
    rd: '268568:51041',
    signalingType: 'BGP',
    status: 'UP',
    source: 'SNMP',
    lastSeenAt: NOW,
    acs: [{ interfaceName: 'Vlanif900' }],
    pws: pwTo
      ? [{ hostId: host.id, mplsVsiId: `${host.id}::${name}`, vsiName: name, remoteIp: pwTo.ip, remoteHostId: pwTo.id, pwId: 25, source: 'SNMP', lastSeenAt: NOW }]
      : [],
  }) as unknown as MplsVsi;
const VSIS: Record<string, MplsVsi[]> = {
  [A.id]: [
    vsi(A, '1041-IX-BH-V4', B),
    ...['NOPW-1041', 'NOPEER-VSI', 'MULTI-VSI', 'UNKNOWN-PEER-VSI', 'NOAUTH-VSI', 'SLOW-VSI'].map((n) => vsi(A, n, null)),
  ],
  [B.id]: [vsi(B, '1041-IX-BH-V4', null)], // o SNMP do S6750 nao tem PW: so a coleta real prova a reciprocidade
  [F.id]: [vsi(F, 'F1A-VSI', null)],
  [C.id]: [],
};
const overview = (id: string): MplsHostOverview => ({
  supported: true,
  discoveryState: 'FOUND_UP',
  capabilities: { vsi: true, ac: true, pw: id === A.id },
  source: 'SNMP',
  sources: ['SNMP'],
  ldpPeers: [],
  l2vcCircuits: [],
  conflicts: [],
  lastPollingAt: NOW,
  lastSuccessAt: NOW,
  lastErrorSafe: null,
  summary: summarizeMpls(VSIS[id] ?? []),
  vsis: VSIS[id] ?? [],
});

const logLine = (obj: object, msg: string) => {
  const line = JSON.stringify({ ts: new Date().toISOString(), service: 'lab-humano', msg, ...obj });
  if (LOG_FILE) appendFileSync(LOG_FILE, `${line}\n`);
  process.stdout.write(`${line}\n`);
};

/* ---- transporte SSH FALSO: saidas das capturas reais; ajustes por cenario ---- */
const sshAudit: Array<{ host: string; command: string }> = [];
function outputFor(host: HostRecord, kind: string, vsiName: string): string {
  const local = host.id === A.id;
  const folder = local ? 'bhe-vta-local-full-20261022/' : 'bhe-vta-remote-20261022/';
  let out = fixture(folder + (local ? '' : 'r4-retest-') + kind + '.sanitized.txt').replaceAll('1041-IX-BH-V4', vsiName);
  if (local && kind === 'vsi') {
    if (vsiName === 'NOPEER-VSI') out = out.slice(0, out.indexOf('**PW Information:')) + `**PW Information:\n<${host.name}>\n`;
    if (vsiName === 'UNKNOWN-PEER-VSI') out = out.replaceAll('10.100.101.255', '192.0.2.50');
    if (vsiName === 'NOAUTH-VSI') out = out.replaceAll('10.100.101.255', C.ip);
    if (vsiName === 'MULTI-VSI')
      out = out.replace(
        /(\n<[^>\n]+>\s*)$/,
        `\n   *Peer Ip Address        : ${C.ip}\n    PW State               : up\n    Local VC Label         : 40944\n    Remote VC Label        : 1016585\n$1`,
      );
  }
  return out;
}
const ssh = {
  async validate(host: HostRecord) {
    if (NO_PROFILE.has(host.id)) throw new Error('SSH_DIAGNOSTIC_NOT_AUTHORIZED');
  },
  async collectEndpoint(
    host: HostRecord,
    vsiName: string,
    signal: AbortSignal,
    wire: (command: string) => void,
    sink: ObservationSink,
  ) {
    if (vsiName === 'SLOW-VSI' && host.id === A.id)
      await new Promise<void>((_resolve, reject) => {
        signal.addEventListener('abort', () => reject(new Error('DIAGNOSTIC_ABORTED')), { once: true });
      });
    const captures: Record<string, { command: string; stdout: string; complete: boolean; completedAt: string }> = {};
    for (const [kind, command] of [
      ['preparation', 'screen-length 0 temporary'],
      ['version', 'display version'],
      ['ldp', 'display mpls ldp'],
      ['brief', 'display ip interface brief'],
      ['vsi', `display vsi name ${vsiName} verbose`],
      ['interface', 'display interface Vlanif1041'],
    ] as const) {
      signal.throwIfAborted();
      wire(command);
      sshAudit.push({ host: host.id, command });
      const stdout = outputFor(host, kind, vsiName);
      const item = { command, stdout, complete: true, completedAt: new Date().toISOString(), durationMs: 1, sha256: createHash('sha256').update(stdout).digest('hex') };
      sink(item);
      await new Promise((r) => setTimeout(r, 120)); // so a UI mostrar as etapas em andamento
      const key = kind === 'interface' ? 'ac' : kind;
      if (['ldp', 'brief', 'vsi', 'ac'].includes(key)) captures[key] = item;
    }
    return { captures, prompt: `<${host.name}>`, platform: host.id === A.id ? ('VRP_V200' as const) : ('YUNSHAN_V600' as const) };
  },
  async run(host: HostRecord, op: VsiOperation, signal: AbortSignal, wire: (command: string) => void) {
    signal.throwIfAborted();
    wire(vsiCommand(op));
    sshAudit.push({ host: host.id, command: vsiCommand(op) });
    return fixture(`bhe-vta-probes-20261022/${host.id === A.id ? 'local' : 'remote'}-ping.sanitized.txt`);
  },
};

const approvals = new VsiDiagnosticApprovalStore(APPROVAL_DIR);
const service = new VsiDiagnosticService(
  {
    getHost: async (id: string) => HOSTS.find((h) => h.id === id) ?? null,
    listHosts: async () => HOSTS,
    getInterfaceHistory: async () => [],
  } as never,
  { listVsis: async (id: string) => VSIS[id] ?? [], getHostOverview: async (id: string) => overview(id) } as never,
  ssh as never,
  (event) => logLine(event, 'vsi-diagnostic: comando somente leitura'),
  (hostId, vsiId, approvalId) => void approvals.consume(approvalId, hostId, vsiId),
  denied,
);

const USERS: Record<string, AuthUser> = {
  admin: { id: 'u-admin', username: 'admin', email: 'a@lab', name: 'Admin Lab', role: 'ADMIN' },
  operador: { id: 'u-op', username: 'operador', email: 'o@lab', name: 'Operador Lab', role: 'OPERATOR' },
  viewer: { id: 'u-view', username: 'viewer', email: 'v@lab', name: 'Viewer Lab', role: 'VIEWER' },
};
const sessions = new Map<string, AuthUser>();
const cookieUser = (request: { headers: Record<string, unknown> }): AuthUser | null => {
  const m = /netvision_session=([^;]+)/.exec(String(request.headers.cookie ?? ''));
  return (m && sessions.get(m[1]!)) || null;
};
const app = Fastify({ logger: false });
app.get('/api/lab/login', async (request, reply) => {
  const as = String((request.query as { as?: string }).as ?? 'admin');
  const user = USERS[as];
  if (!user) return reply.code(400).send({ message: 'usuario invalido' });
  const token = randomUUID();
  sessions.set(token, user);
  return reply.header('set-cookie', `netvision_session=${token}; Path=/; HttpOnly`).send({ ok: true, as });
});
// Auditoria do laboratorio: tudo o que o transporte FALSO "enviou" (por equipamento).
app.get('/api/lab/ssh-audit', async () => sshAudit);
app.get('/api/auth/me', async (request, reply) => {
  const u = cookieUser(request);
  return u ? { user: u } : reply.code(401).send({ message: 'Sessão operacional obrigatória' });
});
app.post('/api/auth/logout', async () => ({ ok: true }));
app.get('/api/auth/status', async (request) => ({ required: true, user: cookieUser(request) }));
app.get('/api/hosts', async () => HOSTS.map((h) => ({ id: h.id, name: h.name, displayName: h.name, hostname: h.name, ip: h.ip, managementIp: h.ip, status: 'UP' })));
app.get('/api/hosts/:hostId/mpls', async (request) => overview((request.params as { hostId: string }).hostId));
app.get('/api/vsi-service-diagnostics/status', async () => ({ enabled: false, engineAvailable: false, legacyAvailable: false }));
registerVsiDiagnosticRoutes(app, service, async (request) => cookieUser(request), approvals, denied);
app.setErrorHandler((e, _q, r) => {
  if (e instanceof VsiDiagnosticError) return r.code(e.statusCode).send({ message: e.message });
  return r.code(400).send({ message: 'requisicao invalida' });
});

void (async () => {
  await app.listen({ port: PORT, host: '127.0.0.1' });
  logLine({ port: PORT }, 'lab-humano: pronto (transporte SSH FALSO; nenhum SSH, nenhum equipamento)');
})();
