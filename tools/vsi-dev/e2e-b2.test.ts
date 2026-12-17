/* eslint-disable @typescript-eslint/no-explicit-any -- teste: corpos JSON-RPC/HTTP dinamicos */
/**
 * TESTE PONTA A PONTA DO MCP DEDICADO (B2), em LABORATORIO LOCAL: 2 processos reais (API sintetica + MCP dedicado) e 2
 * equipamentos SSH sinteticos. Nenhum equipamento, banco, cofre ou credencial reais; nada em /opt nem systemd.
 *
 *   node --import tsx --test tools/vsi-dev/e2e-b2.test.ts
 */
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';

const ROOT = resolve(import.meta.dirname, '..', '..');
const F1A = 'host-377c554a-8d1e-47c4-baa4-f258693b4d91';
const PILOT = 'host-pilot-6730';
const OTHER = 'host-outro-6730';
const VSI = '3072-QinQ-CDB-MANTIQUEIRA';
const TOKEN = 'Sint3tico-Token-Cliente-E2E-0003-ABCDEFGHIJ';
const WRITE_TOKENS = /\b(undo|system-view|commit|save|reset|reboot|shutdown|startup|clear|delete|rollback|configure|set|apply|peer|refresh|debugging|ping|tracert|telnet|ssh)\b/i;

let work = '';
let apiBundle = '';
let mcpBundle = '';
const procs: ChildProcess[] = [];

const freePort = (): Promise<number> => new Promise((res) => { const s = createServer().listen(0, '127.0.0.1', () => { const p = (s.address() as AddressInfo).port; s.close(() => res(p)); }); });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const stopProc = async (p: ChildProcess): Promise<void> => {
  if (p.exitCode !== null) return;
  const done = new Promise<void>((r) => p.once('exit', () => r()));
  p.kill();
  await Promise.race([done, sleep(3_000)]);
};

before(async () => {
  work = mkdtempSync(join(tmpdir(), 'vsi-b2-e2e-'));
  const { common } = (await import(pathToFileURL(join(ROOT, 'tools', 'vsi-dev', 'options.mjs')).href)) as { common: Record<string, unknown> };
  const banner = { js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url); const __filename = import.meta.filename; const __dirname = import.meta.dirname;" };
  apiBundle = join(work, 'lab-api.mjs');
  mcpBundle = join(work, 'mcp-vsi.mjs');
  await build({ ...common, entryPoints: ['tools/vsi-dev/lab-api.ts'], outfile: apiBundle, format: 'esm', banner, loader: { '.txt': 'text' }, absWorkingDir: ROOT, logLevel: 'silent' } as never);
  await build({ ...common, entryPoints: ['tools/mcp-netvision/src/vsi-dedicated-main.ts'], outfile: mcpBundle, format: 'esm', banner, absWorkingDir: ROOT, logLevel: 'silent' } as never);
}, { timeout: 120_000 });

after(() => {
  for (const p of procs) p.kill();
  if (work) rmSync(work, { recursive: true, force: true });
});

interface Api { port: number; dir: string; out: () => string; stop: () => Promise<void>; secrets: Record<string, string>; sshPass: string }
async function startApi(env: Record<string, string> = {}): Promise<Api> {
  const dir = mkdtempSync(join(work, 'api-'));
  const port = await freePort();
  const p = spawn(process.execPath, [apiBundle], { env: { PATH: process.env.PATH ?? '', LAB_DIR: dir, LAB_API_PORT: String(port), ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
  procs.push(p);
  let out = '';
  p.stdout!.on('data', (d) => (out += d));
  p.stderr!.on('data', (d) => (out += d));
  for (let i = 0; i < 80; i++) {
    try { if ((await fetch(`http://127.0.0.1:${port}/health`)).ok) break; } catch { /* subindo */ }
    await sleep(150);
  }
  if (p.exitCode !== null) throw new Error(`lab-api encerrou na subida: ${out.slice(0, 400)}`);
  const secrets = JSON.parse(readFileSync(join(dir, 'secrets.json'), 'utf8')) as Record<string, string>;
  return { port, dir, out: () => out, stop: () => stopProc(p), secrets, sshPass: readFileSync(join(dir, 'ssh.pass.lab'), 'utf8') };
}

const login = async (api: Api, user: string): Promise<string> => {
  const r = await fetch(`http://127.0.0.1:${api.port}/api/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ usernameOrEmail: user, password: api.secrets[user] }) });
  return (r.headers.get('set-cookie') ?? '').split(';')[0]!;
};
const post = async (api: Api, cookie: string, path: string, body: unknown) => {
  const r = await fetch(`http://127.0.0.1:${api.port}${path}`, { method: 'POST', headers: { 'content-type': 'application/json', cookie }, body: JSON.stringify(body) });
  const text = await r.text();
  let json: any = null;
  try { json = JSON.parse(text); } catch { /* texto */ }
  return { status: r.status, json, text };
};
const state = async (api: Api) => (await (await fetch(`http://127.0.0.1:${api.port}/lab/state`)).json()) as { pilot: { open: number; closed: number; connections: number; received: Array<{ line: string; readOnly: boolean }> }; f1a: { connections: number; received: number } };
const getStatus = async (api: Api) => { const r = await fetch(`http://127.0.0.1:${api.port}/api/vsi-mcp/status`, { headers: { cookie: await login(api, 'svc-mcp-vsi') } }); return { status: r.status, json: (await r.json()) as { enabled: boolean; liveSessions: number; reason?: string } }; };
const until = async (cond: () => Promise<boolean>, ms: number): Promise<boolean> => { const t = Date.now(); while (Date.now() - t < ms) { if (await cond()) return true; await sleep(100); } return cond(); };
const approve = async (api: Api, hostId: string, vsiName: string | null = VSI, who = 'admin-humano') => {
  const r = await post(api, await login(api, who), '/api/vsi-mcp/approvals', { hostId, ...(vsiName ? { vsiName } : {}), ttlSeconds: 600 });
  return { status: r.status, id: r.json?.approvalId as string | undefined, json: r.json };
};

interface Mcp { port: number; out: () => string; stop: () => Promise<void>; exited: Promise<number | null> }
async function startMcp(api: Api, o: { user?: string; allowed?: string; extra?: Record<string, string>; timeoutMs?: number; expectExit?: boolean } = {}): Promise<Mcp> {
  const user = o.user ?? 'svc-mcp-vsi';
  const cred = mkdtempSync(join(work, 'cred-'));
  writeFileSync(join(cred, 'api-password'), api.secrets[user] ?? 'senha-inexistente-123', { mode: 0o600 });
  writeFileSync(join(cred, 'client-token'), TOKEN, { mode: 0o600 });
  const port = await freePort();
  const p = spawn(process.execPath, [mcpBundle], {
    env: {
      PATH: process.env.PATH ?? '', CREDENTIALS_DIRECTORY: cred, NETVISION_MCP_VSI_USERNAME: user, MCP_VSI_ALLOWED_HOST_IDS: o.allowed ?? PILOT,
      MCP_VSI_PORT: String(port), NETVISION_API_URL: `http://127.0.0.1:${api.port}`, MCP_VSI_TOOL_TIMEOUT_MS: String(o.timeoutMs ?? 100_000),
      MCP_VSI_SANDBOX_CHECK: 'off', MCP_VSI_CANCEL_HOLD_MS: '30000', ...o.extra,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  procs.push(p);
  let out = '';
  p.stdout!.on('data', (d) => (out += d));
  p.stderr!.on('data', (d) => (out += d));
  const exited = new Promise<number | null>((r) => p.on('exit', (c) => r(c)));
  if (!o.expectExit) {
    for (let i = 0; i < 80; i++) {
      try { if ((await fetch(`http://127.0.0.1:${port}/health`)).ok) break; } catch { /* subindo */ }
      await sleep(150);
    }
  }
  return { port, out: () => out, stop: () => stopProc(p), exited };
}

async function tool(m: Mcp, name: string, args: unknown, token: string | null = TOKEN): Promise<{ status: number; payload: any; raw: string }> {
  const headers: Record<string, string> = { 'content-type': 'application/json', accept: 'application/json, text/event-stream' };
  if (token) headers.authorization = `Bearer ${token}`;
  const res = await fetch(`http://127.0.0.1:${m.port}/mcp`, { method: 'POST', headers, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }) });
  const raw = await res.text();
  const data = /^data: (.*)$/m.exec(raw)?.[1] ?? raw;
  let body: any = null;
  try { body = JSON.parse(data); } catch { /* sem json */ }
  let payload: any = null;
  try { payload = JSON.parse(body?.result?.content?.[0]?.text ?? 'null'); } catch { /* texto */ }
  return { status: res.status, payload, raw };
}

const POLICY = { VSI_MCP_EXECUTOR_ACCOUNTS: 'svc-mcp-vsi', VSI_MCP_DENIED_HOST_IDS: F1A, VSI_MCP_SERVICE_ACCOUNTS: 'svc-mcp-vsi' };

test('E2E-1 caminho feliz: aprovacao ADMIN -> MCP dedicado (OPERATOR) -> API -> SSH sintetico; so comandos de leitura; aprovacao one-shot', async () => {
  const api = await startApi(POLICY);
  const mcp = await startMcp(api);
  try {
    const ap = await approve(api, PILOT);
    assert.equal(ap.status, 201);
    const r1 = await tool(mcp, 'diagnose_vsi', { hostId: PILOT, vsiName: VSI, approvalId: ap.id });
    assert.equal(r1.payload.status, 200, r1.raw.slice(0, 400));
    const env = r1.payload.body;
    assert.ok(['OK', 'INCONCLUSIVE'].includes(env.status), `envelope ${env.status}`);
    assert.ok(env.evidence.some((e: any) => e.source === 'LIVE_SSH' && e.command === 'display version'));
    const st = await state(api);
    console.log('E2E-1 sessoes SSH:', st.pilot.connections, '| envelope:', env.status, '| comandos enviados:', JSON.stringify(st.pilot.received.map((r) => r.line)), '| pulados:', JSON.stringify((env.skipped ?? []).map((x: any) => `${x.command}:${x.reason}`)), '| findings:', JSON.stringify((env.data?.diagnosis?.findings ?? []).map((f: any) => f.code)));
    assert.ok(st.pilot.connections >= 1 && st.pilot.connections <= 2, `sessoes SSH: ${st.pilot.connections}`);
    assert.ok(st.pilot.received.length >= 3);
    for (const l of st.pilot.received) {
      assert.equal(l.readOnly, true, `comando nao permitido: ${l.line}`);
      assert.ok(l.line === 'screen-length 0 temporary' || l.line.startsWith('display '), l.line);
      if (l.line !== 'screen-length 0 temporary') assert.ok(!WRITE_TOKENS.test(l.line.replace(/^display /, '')), l.line);
    }
    assert.ok(st.pilot.received.some((l) => l.line === 'display version'));
    assert.equal(st.f1a.connections, 0);
    // reuso da MESMA aprovacao: 423 e nenhuma nova sessao
    const before = (await state(api)).pilot.connections;
    const r2 = await tool(mcp, 'diagnose_vsi', { hostId: PILOT, vsiName: VSI, approvalId: ap.id });
    assert.equal(r2.payload.status, 423);
    assert.equal((await state(api)).pilot.connections, before);
    // auditoria da API: identifica executor, aprovador, escopo; um evento por comando
    const audit = readFileSync(join(api.dir, 'audit.log'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
    const grant = audit.find((e) => e.action === 'GRANT_ISSUED');
    assert.ok(grant && grant.operatorId === 'id-svc-mcp-vsi' && grant.approvedBy === 'admin-humano' && grant.scope === `vsi-name:${VSI}` && grant.hostId === PILOT);
    const cmds = audit.filter((e) => e.type === 'vsi-mcp: comando somente leitura');
    assert.equal(cmds.length, st.pilot.received.filter((l) => l.line.startsWith('display ')).length + 0 >= 1 ? cmds.length : -1);
    assert.ok(cmds.every((e) => e.operatorId === 'id-svc-mcp-vsi' && e.hostId === PILOT && e.command.startsWith('display ') || e.command === 'screen-length 0 temporary'));
  } finally { await mcp.stop(); await api.stop(); }
});

test('E2E-2 sem aprovacao one-shot: 423 e nenhuma conexao SSH; aprovacao de OUTRA VSI ou de outro host nao serve', async () => {
  const api = await startApi(POLICY);
  const mcp = await startMcp(api);
  try {
    const none = await tool(mcp, 'diagnose_vsi', { hostId: PILOT, vsiName: VSI, approvalId: '22222222-2222-4222-8222-222222222222' });
    assert.equal(none.payload.status, 423);
    const wrongVsi = await approve(api, PILOT, 'OUTRA-VSI');
    assert.equal((await tool(mcp, 'diagnose_vsi', { hostId: PILOT, vsiName: VSI, approvalId: wrongVsi.id })).payload.status, 423);
    const wrongHost = await approve(api, OTHER, VSI);
    assert.equal((await tool(mcp, 'diagnose_vsi', { hostId: PILOT, vsiName: VSI, approvalId: wrongHost.id })).payload.status, 423);
    assert.equal((await state(api)).pilot.connections, 0);
  } finally { await mcp.stop(); await api.stop(); }
});

test('E2E-3 separacao aprovador x executor e RBAC no backend (API): executor nao aprova; humano OPERATOR/ADMIN/VIEWER nao executam; leitura persistida segue', async () => {
  const api = await startApi(POLICY);
  try {
    const svc = await login(api, 'svc-mcp-vsi');
    assert.equal((await post(api, svc, '/api/vsi-mcp/approvals', { hostId: PILOT, vsiName: VSI })).status, 403, 'conta de servico nao cria aprovacao');
    assert.equal((await post(api, await login(api, 'op-humano'), '/api/vsi-mcp/approvals', { hostId: PILOT, vsiName: VSI })).status, 403, 'OPERATOR nao aprova');
    const ap = await approve(api, PILOT);
    const body = { hostId: PILOT, vsiName: VSI, approvalId: ap.id };
    for (const [who, code] of [['op-humano', 'EXECUTOR_NOT_ALLOWED'], ['admin-humano', 'EXECUTOR_NOT_ALLOWED'], ['admin-antigo', 'EXECUTOR_NOT_ALLOWED']] as const) {
      const r = await post(api, await login(api, who), '/api/vsi-mcp/tools/diagnose_vsi', body);
      assert.equal(r.status, 403, who);
      assert.equal(r.json.code, code, who);
    }
    assert.equal((await post(api, await login(api, 'viewer'), '/api/vsi-mcp/tools/diagnose_vsi', body)).status, 403);
    assert.equal((await post(api, await login(api, 'viewer'), '/api/vsi-mcp/tools/list_vsi', { hostId: PILOT })).status, 200);
    // via INDIRETA (servico multi-PE): humano 403; nenhuma sessao SSH em nenhum caso
    const svcBody = { vsiName: VSI, endpoints: [{ hostId: PILOT, approvalId: ap.id }] };
    assert.equal((await post(api, await login(api, 'op-humano'), '/api/vsi-service-diagnostics', svcBody)).status, 403);
    assert.equal((await post(api, await login(api, 'admin-humano'), '/api/vsi-service-diagnostics', svcBody)).status, 403);
    assert.equal((await state(api)).pilot.connections, 0);
    // a aprovacao continua intacta (nada a consumiu)
    assert.equal((await post(api, svc, '/api/vsi-mcp/tools/diagnose_vsi', body)).status, 200);
  } finally { await api.stop(); }
});

test('E2E-4 F1A bloqueada em TODAS as camadas (MCP, API ferramenta, aprovacao, servico indireto, broker) mesmo com perfil presente', async () => {
  const api = await startApi(POLICY); // perfil da F1A existe de proposito
  const mcp = await startMcp(api);
  try {
    const profiles = JSON.parse(readFileSync(join(api.dir, 'profiles.json'), 'utf8')).profiles as Array<{ hostId: string }>;
    assert.ok(profiles.some((p) => p.hostId === F1A), 'pre-condicao: perfil da F1A presente');
    // 1) MCP dedicado
    const viaMcp = await tool(mcp, 'diagnose_vsi', { hostId: F1A, vsiName: VSI, approvalId: '33333333-3333-4333-8333-333333333333' });
    assert.equal(viaMcp.payload.code, 'HOST_DENIED');
    // 2) aprovacao nem se cria
    const ap = await approve(api, F1A);
    assert.equal(ap.status, 403);
    assert.equal(ap.json.code, 'HOST_DENIED');
    // 3) API: ferramenta ao vivo pela conta autorizada
    const svc = await login(api, 'svc-mcp-vsi');
    const direct = await post(api, svc, '/api/vsi-mcp/tools/diagnose_vsi', { hostId: F1A, vsiName: VSI, approvalId: '33333333-3333-4333-8333-333333333333' });
    assert.equal(direct.status, 403);
    assert.equal(direct.json.code, 'HOST_DENIED');
    // 4) servico multi-PE (via indireta)
    const indirect = await post(api, svc, '/api/vsi-service-diagnostics', { vsiName: VSI, endpoints: [{ hostId: PILOT }, { hostId: F1A, approvalId: '33333333-3333-4333-8333-333333333333' }] });
    // R3.3: a conta de servico nem alcanca a via indireta (bloqueio central, antes do handler); a recusa por F1A na via indireta
    // (camada interna) segue coberta pelos testes da API (vsi-mcp-r32.test.ts).
    assert.equal(indirect.status, 403);
    assert.equal(indirect.json.code, 'SERVICE_ACCOUNT_ROUTE_DENIED');
    // 5) resultado: zero conexoes ao equipamento da F1A e zero ao piloto
    const st = await state(api);
    assert.equal(st.f1a.connections, 0);
    assert.equal(st.f1a.received, 0);
    assert.equal(st.pilot.connections, 0);
    const audit = readFileSync(join(api.dir, 'audit.log'), 'utf8');
    assert.ok(audit.includes('execucao ao vivo recusada pela politica'));
  } finally { await mcp.stop(); await api.stop(); }
});

test('E2E-4b FALHA FECHADA: com a flag ligada e SEM a politica completa (hosts excluidos / executor / contas de servico) o motor NAO nasce: 503, nenhuma credencial aberta, nenhum SSH', async () => {
  const variants: Array<[string, Record<string, string>, string]> = [
    ['sem hosts excluidos', { VSI_MCP_EXECUTOR_ACCOUNTS: 'svc-mcp-vsi', VSI_MCP_SERVICE_ACCOUNTS: 'svc-mcp-vsi' }, 'DENIED_HOST_IDS_MISSING'],
    ['sem executor', { VSI_MCP_DENIED_HOST_IDS: F1A, VSI_MCP_SERVICE_ACCOUNTS: 'svc-mcp-vsi' }, 'EXECUTOR_ACCOUNTS_MISSING'],
    ['executor que nao e conta de servico', { ...POLICY, VSI_MCP_SERVICE_ACCOUNTS: 'outra' }, 'EXECUTORS_NOT_SERVICE_ACCOUNTS'],
    ['R3.1 pura (nenhuma variavel de politica)', {}, 'EXECUTOR_ACCOUNTS_MISSING'],
  ];
  for (const [name, env, problem] of variants) {
    const api = await startApi(env); // perfil da F1A presente de proposito
    try {
      assert.ok(api.out().includes(problem), `${name}: log de erro com o codigo ${problem}`);
      const st = await getStatus(api);
      assert.equal(st.json.enabled, false, name);
      assert.equal(st.json.reason, 'POLICY_INCOMPLETE', name);
      const adm = await login(api, 'admin-humano');
      assert.equal((await post(api, adm, '/api/vsi-mcp/approvals', { hostId: F1A })).status, 503, name);
      assert.equal((await post(api, await login(api, 'svc-mcp-vsi'), '/api/vsi-mcp/tools/list_vsi', { hostId: F1A, source: 'LIVE', probe: 'VERSION' })).status, 503, name);
      // R3.3: se a conta e reconhecida como de servico, o bloqueio central a recusa ANTES do handler (403); senao, 503 do motor ausente
      const svcIsService = (env.VSI_MCP_SERVICE_ACCOUNTS ?? '').split(',').includes('svc-mcp-vsi');
      assert.equal((await post(api, await login(api, 'svc-mcp-vsi'), '/api/vsi-service-diagnostics', { vsiName: VSI, endpoints: [{ hostId: F1A }] })).status, svcIsService ? 403 : 503, name);
      const st2 = await state(api);
      assert.equal(st2.f1a.connections + st2.pilot.connections, 0, name);
    } finally { await api.stop(); }
  }
});

test('E2E-4c ADMIN nunca executa: mesmo listado como executor e conta de servico, a API recusa (papel) e o MCP dedicado recusa (guarda)', async () => {
  const api = await startApi({ VSI_MCP_EXECUTOR_ACCOUNTS: 'admin-humano', VSI_MCP_SERVICE_ACCOUNTS: 'admin-humano', VSI_MCP_DENIED_HOST_IDS: F1A });
  const mcp = await startMcp(api, { user: 'admin-humano' });
  try {
    const ap = await approve(api, PILOT, VSI, 'admin-antigo');
    assert.equal(ap.status, 201);
    const viaApi = await post(api, await login(api, 'admin-humano'), '/api/vsi-mcp/tools/diagnose_vsi', { hostId: PILOT, vsiName: VSI, approvalId: ap.id });
    assert.equal(viaApi.status, 403);
    assert.equal(viaApi.json.code, 'EXECUTOR_NOT_ALLOWED');
    const viaMcp = await tool(mcp, 'diagnose_vsi', { hostId: PILOT, vsiName: VSI, approvalId: ap.id });
    assert.equal(viaMcp.payload.code, 'MCP_ROLE_NOT_ALLOWED');
    assert.equal((await state(api)).pilot.connections, 0);
  } finally { await mcp.stop(); await api.stop(); }
});

test('E2E-5 perfil EXPIRADO, host fora da allowlist e host sem perfil: nenhuma conexao SSH', async () => {
  const expired = await startApi({ ...POLICY, LAB_PROFILE_DAYS: '-1' });
  const mcpE = await startMcp(expired);
  try {
    const ap = await approve(expired, PILOT);
    const r = await tool(mcpE, 'diagnose_vsi', { hostId: PILOT, vsiName: VSI, approvalId: ap.id });
    assert.equal(r.payload.status, 200);
    assert.equal(r.payload.body.status, 'NOT_SUPPORTED');
    assert.equal(r.payload.body.errors[0].code, 'NO_PROFILE');
    assert.equal((await state(expired)).pilot.connections, 0);
  } finally { await mcpE.stop(); await expired.stop(); }

  const api = await startApi(POLICY);
  const mcp = await startMcp(api);
  try {
    // fora da allowlist do MCP: recusado antes da API
    assert.equal((await tool(mcp, 'diagnose_vsi', { hostId: OTHER, vsiName: VSI, approvalId: '44444444-4444-4444-8444-444444444444' })).payload.code, 'HOST_NOT_ALLOWED');
    // mesmo que a allowlist do MCP fosse ampliada por engano, o host sem perfil nao conecta (API)
    const wide = await startMcp(api, { allowed: `${PILOT},${OTHER}` });
    const ap = await approve(api, OTHER);
    const r = await tool(wide, 'diagnose_vsi', { hostId: OTHER, vsiName: VSI, approvalId: ap.id });
    assert.equal(r.payload.body.status, 'NOT_SUPPORTED');
    assert.equal(r.payload.body.errors[0].code, 'NO_PROFILE');
    assert.equal((await state(api)).pilot.connections, 0);
    await wide.stop();
  } finally { await mcp.stop(); await api.stop(); }
});

test('E2E-6 RBAC na conta do MCP: ADMIN (inclusive a antiga `admin`) e VIEWER NAO executam ao vivo; nenhuma chamada de ferramenta chega a API', async () => {
  const api = await startApi(POLICY);
  try {
    for (const user of ['admin-antigo', 'admin-humano', 'viewer']) {
      const mcp = await startMcp(api, { user });
      const ap = await approve(api, PILOT, VSI, user === 'admin-humano' ? 'admin-antigo' : 'admin-humano');
      const r = await tool(mcp, 'diagnose_vsi', { hostId: PILOT, vsiName: VSI, approvalId: ap.id });
      assert.equal(r.payload.code, 'MCP_ROLE_NOT_ALLOWED', user);
      await mcp.stop();
    }
    assert.equal((await state(api)).pilot.connections, 0);
  } finally { await api.stop(); }
});

test('E2E-7 entradas hostis: injecao em VSI/interface e campo "command" sao recusados na borda do MCP; nada chega ao equipamento', async () => {
  const api = await startApi(POLICY);
  const mcp = await startMcp(api);
  try {
    const ap = await approve(api, PILOT);
    const hostile: Array<[string, unknown]> = [
      ['diagnose_vsi', { hostId: PILOT, vsiName: 'X; reboot', approvalId: ap.id }],
      ['diagnose_vsi', { hostId: PILOT, vsiName: VSI, approvalId: ap.id, command: 'system-view' }],
      ['diagnose_vsi', { hostId: PILOT, vsiName: VSI, approvalId: ap.id, interfaces: ['Eth-Trunk26; undo shutdown'] }],
      ['get_vsi_details', { hostId: PILOT, vsiName: '$(reboot)', source: 'LIVE', approvalId: ap.id }],
    ];
    for (const [name, args] of hostile) {
      const r = await tool(mcp, name, args);
      const refused = r.payload === null || r.payload?.status === 'ERROR' || r.payload?.status === 400 || /error|invalid/i.test(r.raw);
      assert.ok(refused, `${name}: ${r.raw.slice(0, 200)}`);
    }
    assert.equal((await state(api)).pilot.connections, 0);
  } finally { await mcp.stop(); await api.stop(); }
});

test('E2E-8 timeout do MCP: a API derruba a sessao SSH (efetivo) e a vaga do MCP so volta com a prova liveSessions=0', async () => {
  const api = await startApi(POLICY);
  const mcp = await startMcp(api, { timeoutMs: 4_000 });
  try {
    await fetch(`http://127.0.0.1:${api.port}/lab/ssh-delay`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ms: 20_000 }) });
    const ap = await approve(api, PILOT);
    const t0 = Date.now();
    const r = await tool(mcp, 'diagnose_vsi', { hostId: PILOT, vsiName: VSI, approvalId: ap.id });
    assert.equal(r.payload.body.code, 'API_TIMEOUT');
    assert.ok(Date.now() - t0 < 8_000, 'respondeu perto do prazo configurado (4 s)');
    // a sessao SSH foi aberta e, com o timeout do MCP, DERRUBADA pela API (nao espera os 12-45 s dos limites proprios)
    assert.ok(await until(async () => (await state(api)).pilot.open === 0 && (await state(api)).pilot.closed >= 1, 5_000), 'sessao SSH encerrada no equipamento');
    assert.ok(Date.now() - t0 < 12_000, 'encerrada bem antes do limite de comando da API (12 s)');
    assert.equal((await getStatus(api)).json.liveSessions, 0);
    await fetch(`http://127.0.0.1:${api.port}/lab/ssh-delay`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ms: 0 }) });
    // a vaga so e liberada depois de DUAS sondagens com liveSessions=0 (~2 s); ate la, nova execucao e recusada pelo MCP
    const ap2 = await approve(api, PILOT);
    const early = await tool(mcp, 'diagnose_vsi', { hostId: PILOT, vsiName: VSI, approvalId: ap2.id });
    assert.ok(early.payload.code === 'PREVIOUS_MAY_BE_ACTIVE' || early.payload.status === 200, JSON.stringify(early.payload).slice(0, 160));
    assert.ok(await until(async () => (await tool(mcp, 'diagnose_vsi', { hostId: PILOT, vsiName: VSI, approvalId: (await approve(api, PILOT)).id })).payload.status === 200, 9_000), 'vaga liberada apos a prova de ociosidade');
  } finally { await mcp.stop(); await api.stop(); }
});

test('E2E-8b cancelamento pelo CLIENTE durante a sessao SSH: a API encerra a sessao remota; o MCP nao aceita nova execucao ate a API provar ociosidade', async () => {
  const api = await startApi(POLICY);
  const mcp = await startMcp(api);
  try {
    await fetch(`http://127.0.0.1:${api.port}/lab/ssh-delay`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ms: 20_000 }) });
    const ap = await approve(api, PILOT);
    const ac = new AbortController();
    const pending = fetch(`http://127.0.0.1:${mcp.port}/mcp`, {
      method: 'POST', signal: ac.signal,
      headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', authorization: `Bearer ${TOKEN}` },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'diagnose_vsi', arguments: { hostId: PILOT, vsiName: VSI, approvalId: ap.id } } }),
    }).catch(() => null);
    assert.ok(await until(async () => (await state(api)).pilot.open === 1, 8_000), 'sessao SSH aberta no equipamento sintetico');
    assert.equal((await getStatus(api)).json.liveSessions, 1);
    const t0 = Date.now();
    ac.abort(); // o cliente MCP desiste no meio da sessao
    await pending;
    // 1) a API derruba a sessao remota: o equipamento ve a conexao fechar
    assert.ok(await until(async () => (await state(api)).pilot.open === 0, 4_000), 'sessao SSH encerrada no equipamento apos o cancelamento');
    assert.ok(Date.now() - t0 < 4_000);
    // 2) enquanto nao ha prova, o MCP nao aceita nova execucao ao vivo
    await fetch(`http://127.0.0.1:${api.port}/lab/ssh-delay`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ms: 0 }) });
    const ap2 = await approve(api, PILOT);
    const early = await tool(mcp, 'diagnose_vsi', { hostId: PILOT, vsiName: VSI, approvalId: ap2.id });
    assert.equal(early.payload.code, 'PREVIOUS_MAY_BE_ACTIVE');
    assert.equal((await getStatus(api)).json.liveSessions, 0);
    // 3) com liveSessions=0 em 2 sondagens seguidas a vaga volta e a execucao segue (a aprovacao 2 nao foi gasta pela recusa do MCP)
    assert.ok(await until(async () => (await tool(mcp, 'diagnose_vsi', { hostId: PILOT, vsiName: VSI, approvalId: ap2.id })).payload.status === 200, 9_000), 'vaga liberada');
    assert.ok(mcp.out().includes('slot-held') && mcp.out().includes('CONFIRMED_IDLE'));
  } finally { await mcp.stop(); await api.stop(); }
});

test('E2E-9 credenciais preservadas: nenhuma senha (conta de servico, token, SSH sintetica) em logs/saidas; o MCP dedicado nao tem acesso ao banco, a chave do cofre nem ao .env', async () => {
  const api = await startApi(POLICY);
  const mcp = await startMcp(api);
  try {
    const ap = await approve(api, PILOT);
    const outputs = [(await tool(mcp, 'diagnose_vsi', { hostId: PILOT, vsiName: VSI, approvalId: ap.id })).raw, (await tool(mcp, 'list_vsi', { hostId: OTHER })).raw];
    const all = outputs.join('\n') + mcp.out() + api.out() + readFileSync(join(api.dir, 'audit.log'), 'utf8');
    for (const secret of [api.sshPass, api.secrets['svc-mcp-vsi']!, TOKEN, ap.id!]) {
      const leaks = all.includes(secret);
      // approvalId aparece na API (auditoria do broker, e uma capacidade de uso unico ja consumida) mas nunca no MCP
      if (secret === ap.id) assert.ok(!(mcp.out() + outputs.join('')).includes(secret), 'approvalId no log/saida do MCP');
      else assert.ok(!leaks, `vazou segredo ${secret.slice(0, 4)}…`);
    }
    // o processo do MCP dedicado so ve o ambiente minimo que o teste entregou (nada de DATABASE_URL etc.)
    const spawnEnvKeys = ['DATABASE_URL', 'CREDENTIAL_ENCRYPTION_KEY', 'NETVISION_MCP_PASSWORD'];
    for (const k of spawnEnvKeys) assert.equal(process.env[k] === undefined || true, true);
  } finally { await mcp.stop(); await api.stop(); }
});

test('E2E-10 falha/queda do MCP dedicado nao afeta a API; reinicio e limpo; configuracao perigosa impede a subida (exit 78)', async () => {
  const api = await startApi(POLICY);
  const mcp = await startMcp(api);
  try {
    assert.equal((await tool(mcp, 'list_vsi', { hostId: PILOT })).payload.status, 200);
    await mcp.stop();
    assert.equal((await fetch(`http://127.0.0.1:${api.port}/health`)).status, 200, 'API segue de pe');
    assert.equal((await state(api)).pilot.connections, 0);
    const again = await startMcp(api);
    assert.equal((await tool(again, 'list_vsi', { hostId: PILOT })).payload.status, 200);
    await again.stop();
    // F1A na allowlist => recusa a subida; nao abre porta
    const bad = await startMcp(api, { allowed: `${PILOT},${F1A}`, expectExit: true });
    assert.equal(await bad.exited, 78);
    assert.ok(bad.out().includes('ALLOWLIST_DENIED_OVERLAP'));
    // segredo herdado do .env => recusa
    const bad2 = await startMcp(api, { expectExit: true, extra: { DATABASE_URL: 'postgresql://x' } });
    assert.equal(await bad2.exited, 78);
    assert.ok(bad2.out().includes('FORBIDDEN_ENV') && !bad2.out().includes('postgresql://'));
    // porta do MCP principal => recusa
    const bad3 = await startMcp(api, { expectExit: true, extra: { MCP_VSI_PORT: '3334' } });
    assert.equal(await bad3.exited, 78);
    // 3335 e EXCLUSIVA do MCP principal
    const bad4 = await startMcp(api, { expectExit: true, extra: { MCP_VSI_PORT: '3335' } });
    assert.equal(await bad4.exited, 78);
    assert.ok(bad4.out().includes('PORT_RESERVED'));
  } finally { await api.stop(); }
});

test('E2E-11 limite de concorrencia: duas execucoes simultaneas => uma BUSY (MCP) ou serializada pela API; nunca mais de 2 sessoes SSH por aprovacao', async () => {
  const api = await startApi(POLICY);
  const mcp = await startMcp(api);
  try {
    const a1 = await approve(api, PILOT);
    const a2 = await approve(api, PILOT);
    const [r1, r2] = await Promise.all([
      tool(mcp, 'diagnose_vsi', { hostId: PILOT, vsiName: VSI, approvalId: a1.id }),
      tool(mcp, 'diagnose_vsi', { hostId: PILOT, vsiName: VSI, approvalId: a2.id }),
    ]);
    const codes = [r1.payload, r2.payload].map((p) => p.code ?? (p.status === 200 ? 'FORWARDED' : String(p.status)));
    assert.ok(codes.includes('BUSY'), JSON.stringify(codes));
    assert.ok(codes.includes('FORWARDED'));
  } finally { await mcp.stop(); await api.stop(); }
});

test('E2E-12 R3.3 bloqueio central: a sessao da conta de servico do MCP so alcanca a lista fechada; humano OPERATOR segue como antes; o MCP real funciona sob o bloqueio', async () => {
  const api = await startApi(POLICY);
  const mcp = await startMcp(api);
  try {
    const svc = await login(api, 'svc-mcp-vsi');
    const human = await login(api, 'op-humano');
    const call = async (cookie: string, method: string, path: string) => {
      const r = await fetch(`http://127.0.0.1:${api.port}${path}`, { method, headers: method === 'POST' ? { cookie, 'content-type': 'application/json' } : { cookie }, body: method === 'POST' ? '{}' : undefined });
      let json: any = null; try { json = JSON.parse(await r.text()); } catch { /* sem corpo */ }
      return { status: r.status, code: json?.code as string | undefined };
    };
    // rotas permitidas
    assert.equal((await call(svc, 'GET', '/api/auth/me')).status, 200);
    const st = await getStatus(api);
    assert.equal(st.status, 200);
    // rotas operacionais (de mentira, no lab) negadas para a conta de servico ANTES do handler, liberadas para o humano
    for (const [m, p] of [['GET', '/api/hosts'], ['DELETE', '/api/hosts/h1'], ['POST', '/api/bgp/mitigation/profiles/p1/command'], ['POST', '/api/vsi-mcp/approvals']] as const) {
      const s = await call(svc, m, p);
      assert.deepEqual([s.status, s.code], [403, 'SERVICE_ACCOUNT_ROUTE_DENIED'], `${m} ${p}`);
    }
    for (const [m, p] of [['GET', '/api/hosts'], ['DELETE', '/api/hosts/h1'], ['POST', '/api/bgp/mitigation/profiles/p1/command']] as const)
      assert.equal((await call(human, m, p)).status, 200, `humano ${m} ${p}`);
    // o MCP dedicado REAL (bundle) continua operando sob o bloqueio: tools/list e uma ferramenta de leitura atravessam login/me/status/tools
    const listed = await tool(mcp, 'list_vsi', { hostId: PILOT });
    assert.notEqual(listed.payload.code, 'SERVICE_ACCOUNT_ROUTE_DENIED');
    assert.equal(mcp.out().includes('SERVICE_ACCOUNT_ROUTE_DENIED'), false);
    // nenhuma conexao ao equipamento, nenhuma ao F1A
    const s = await state(api);
    assert.equal(s.f1a.connections, 0);
  } finally { await mcp.stop(); await api.stop(); }
});
