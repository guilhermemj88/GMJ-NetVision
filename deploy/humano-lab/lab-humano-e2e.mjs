// E2E de LABORATORIO do diagnostico humano contra o lab-humano-server (3333): motor, rotas e aprovacoes REAIS; SSH FALSO. Sem producao.
// uso: node lab-humano-e2e.mjs <dir-do-lab>
import { readdirSync } from 'node:fs';
import { join } from 'node:path';

const LAB = process.argv[2];
const API = 'http://127.0.0.1:3333';
let pass = 0;
let fail = 0;
const ok = (name, cond, info = '') => {
  if (cond) { pass++; console.log(`  PASS  ${name}`); } else { fail++; console.log(`  FAIL  ${name} ${info}`); }
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const cookieOf = async (as) => /netvision_session=[^;]+/.exec((await fetch(`${API}/api/lab/login?as=${as}`)).headers.get('set-cookie') ?? '')[0];
const call = async (cookie, method, path, body) => {
  const r = await fetch(`${API}${path}`, { method, headers: { cookie, 'content-type': 'application/json' }, ...(method === 'POST' ? { body: JSON.stringify(body ?? {}) } : {}) });
  const text = await r.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* texto */ }
  return { status: r.status, json, text };
};
const audit = async () => (await (await fetch(`${API}/api/lab/ssh-audit`)).json());
const HOST = { A: 'host-pilot', B: 'host-s6750', F: 'host-f1a', C: 'host-cemcen' };
const base = (h, v) => `/api/hosts/${h}/mpls/vsis/${encodeURIComponent(h + '::' + v)}`;
const approvalFiles = () => readdirSync(join(LAB, 'approvals')).length;
const admin = await cookieOf('admin');
const operador = await cookieOf('operador');
const viewer = await cookieOf('viewer');

/** Arma (ADMIN), executa e espera o laudo. Devolve o resultado final e os comandos enviados por equipamento. */
async function diagnose(vsiName, who = admin) {
  const before = (await audit()).length;
  const armed = await call(admin, 'POST', `${base(HOST.A, vsiName)}/diagnostic-approvals`, {});
  const started = await call(who, 'POST', `${base(HOST.A, vsiName)}/diagnose`, { approvalId: armed.json?.approvalId });
  if (started.status !== 202) return { armed, started };
  let result = started.json;
  for (let i = 0; i < 400 && !result.completedAt; i++) {
    await sleep(50);
    result = (await call(who, 'GET', `${base(HOST.A, vsiName)}/diagnostics/${started.json.diagnosticId}`)).json;
  }
  const sent = (await audit()).slice(before);
  const hosts = [...new Set(sent.map((a) => a.host))];
  return { armed, started, result, sent, hosts };
}

console.log('### 1. fluxo do operador: equipamento -> VSI -> diagnosticar -> laudo (PW indexado, caminho indexado)');
{
  const r = await diagnose('1041-IX-BH-V4');
  const res = r.result;
  ok('1.1 laudo concluido OK; descoberta INDEXED_REMOTE_CONFIRMED; remoto = S6750', res.state === 'COMPLETED' && res.overallStatus === 'OK' && res.discovery.outcome === 'INDEXED_REMOTE_CONFIRMED' && res.remotes[0]?.hostId === HOST.B, JSON.stringify(res.discovery));
  ok('1.2 etapas de investigacao registradas (progress) incluindo coleta e correlacao', res.progress.length >= 8 && res.progress.some((p) => p.stage.includes('Correlacionando')) && res.progress.at(-1).stage === 'Concluido' || res.progress.at(-1).stage === 'Concluído', JSON.stringify(res.progress.map((p) => p.stage)).slice(0, 300));
  const cats = new Set(res.checks.map((c) => c.category));
  ok('1.3 achados preservados: VSI, PW, AC, UNDERLAY e reachability entre loopbacks', ['VSI', 'PW', 'AC', 'UNDERLAY'].every((c) => cats.has(c)) && res.probes.length === 2, [...cats].join(','));
  ok('1.4 topologia e evidencias: PE local+remoto, loopbacks confirmadas, labels do PW, evidencias de ambos os PEs e underlay classificado', !!res.local.loopback && !!res.remotes[0].loopback && res.local.observedVsi.peers[0].inboundLabel != null && res.remotes[0].observedVsi.peers[0].outboundLabel != null && res.evidence.some((e) => e.hostId === HOST.A && e.source === 'LIVE_SSH') && res.evidence.some((e) => e.hostId === HOST.B && e.source === 'LIVE_SSH') && res.underlayClassification === 'UNDERLAY_REACHABLE');
  ok('1.5 ACs observados no PE local; contexto de execucao informa comandos por PE (autorizacao observada)', res.local.observedVsi.attachments.length === 1 && res.executionContext.endpoints.length === 2 && res.executionContext.endpoints.every((e) => e.commandAuthorization === 'CONFIRMED_FOR_EXECUTED_COMMANDS'));
  ok('1.6 so comandos de leitura; so os 2 PEs do servico foram tocados', r.sent.every((a) => /^(display|ping|screen-length)\b/.test(a.command)) && r.hosts.sort().join() === [HOST.A, HOST.B].sort().join(), r.hosts.join());
}

console.log('### 2. descoberta progressiva com 0, 1 e N peers');
{
  const live = await diagnose('NOPW-1041');
  ok('2.1 UM peer ao vivo, SEM PW indexado: o PE local e consultado e o remoto e descoberto pela evidencia (S6750); laudo OK', live.result.state === 'COMPLETED' && live.result.overallStatus === 'OK' && live.result.discovery.outcome === 'LIVE_REMOTE_DISCOVERED' && live.result.discovery.persistedIndex === 'ABSENT' && live.result.discovery.selectedHostId === HOST.B && live.hosts.sort().join() === [HOST.A, HOST.B].sort().join(), JSON.stringify(live.result.discovery));
  const none = await diagnose('NOPEER-VSI');
  ok('2.2 ZERO peers: so o PE local; inconclusivo; nenhum remoto inventado; nenhum probe', none.result.discovery.outcome === 'NO_PEER_OBSERVED' && none.result.overallStatus === 'INSUFFICIENT_DATA' && none.result.remotes.length === 0 && none.result.probes.length === 0 && none.hosts.join() === HOST.A, JSON.stringify(none.result.discovery));
  const many = await diagnose('MULTI-VSI');
  ok('2.3 MULTIPLOS peers: nao escolhe; lista os peers; so o PE local; inconclusivo', many.result.discovery.outcome === 'MULTIPLE_PEERS' && many.result.discovery.livePeers.length === 2 && many.result.remotes.length === 0 && many.hosts.join() === HOST.A && many.result.overallStatus === 'INSUFFICIENT_DATA');
  const unk = await diagnose('UNKNOWN-PEER-VSI');
  ok('2.4 peer fora do inventario: nao presume o PE remoto; so o PE local', unk.result.discovery.outcome === 'REMOTE_NOT_IN_INVENTORY' && unk.result.discovery.livePeers[0].hostId === null && unk.hosts.join() === HOST.A);
  const noauth = await diagnose('NOAUTH-VSI');
  ok('2.5 remoto descoberto SEM autorizacao de diagnostico: nada e enviado a ele (so o PE local)', noauth.result.discovery.outcome === 'REMOTE_NOT_AUTHORIZED' && noauth.result.discovery.selectedHostId === HOST.C && noauth.hosts.join() === HOST.A && !noauth.sent.some((a) => a.host === HOST.C));
  ok('2.6 limitacao de evidencia explicada no resumo; VSI local UP nunca vira "servico funcional" sem o remoto', [none, many, unk, noauth].every((x) => x.result.overallStatus !== 'OK' && !x.result.summary.includes('não indicaram falha')));
}

console.log('### 3. portoes de autorizacao (aprovacao one-shot) e F1A');
{
  const filesBefore = approvalFiles();
  const sentBefore = (await audit()).length;
  const f1aArm = await call(admin, 'POST', `${base(HOST.F, 'F1A-VSI')}/diagnostic-approvals`, {});
  ok('3.1 F1A: criar aprovacao e recusado (403) e nada e escrito no diretorio de aprovacoes', f1aArm.status === 403 && approvalFiles() === filesBefore, String(f1aArm.status));
  const valid = await call(admin, 'POST', `${base(HOST.A, 'NOPEER-VSI')}/diagnostic-approvals`, {}); // aprovacao valida de OUTRO host/VSI
  const f1aRun = await call(admin, 'POST', `${base(HOST.F, 'F1A-VSI')}/diagnose`, { approvalId: valid.json.approvalId });
  ok('3.2 F1A: executar e recusado (403) ANTES de consumir qualquer aprovacao', f1aRun.status === 403 && !readdirSync(join(LAB, 'approvals')).some((n) => n.endsWith('.consumed') && n.startsWith(valid.json.approvalId)), String(f1aRun.status));
  ok('3.3 F1A: nenhum comando enviado ao equipamento', (await audit()).length === sentBefore);
  const none = await call(admin, 'POST', `${base(HOST.A, 'NOPEER-VSI')}/diagnose`, {});
  ok('3.4 sem aprovacao: 423 e nenhum SSH', none.status === 423 && (await audit()).length === sentBefore, String(none.status));
  const bad = await call(admin, 'POST', `${base(HOST.A, 'NOPEER-VSI')}/diagnose`, { approvalId: '00000000-0000-4000-8000-000000000000' });
  ok('3.5 aprovacao inexistente: 423 e nenhum SSH', bad.status === 423 && (await audit()).length === sentBefore);
  const wrong = await call(admin, 'POST', `${base(HOST.A, 'NOPW-1041')}/diagnose`, { approvalId: valid.json.approvalId });
  ok('3.6 aprovacao de OUTRO escopo (VSI diferente): 423 e nenhum SSH', wrong.status === 423 && (await audit()).length === sentBefore);
  const opArm = await call(operador, 'POST', `${base(HOST.A, 'NOPEER-VSI')}/diagnostic-approvals`, {});
  const vwRun = await call(viewer, 'POST', `${base(HOST.A, 'NOPEER-VSI')}/diagnose`, { approvalId: valid.json.approvalId });
  ok('3.7 OPERATOR nao arma (403); VIEWER nao executa (403); sem sessao 401', opArm.status === 403 && vwRun.status === 403 && (await call('', 'POST', `${base(HOST.A, 'NOPEER-VSI')}/diagnose`, {})).status === 401);
  const first = await call(admin, 'POST', `${base(HOST.A, 'NOPEER-VSI')}/diagnose`, { approvalId: valid.json.approvalId });
  await sleep(1500);
  const second = await call(admin, 'POST', `${base(HOST.A, 'NOPEER-VSI')}/diagnose`, { approvalId: valid.json.approvalId });
  ok('3.8 aprovacao e ONE-SHOT: 1a execucao 202; reuso 423', first.status === 202 && second.status === 423, `${first.status}/${second.status}`);
  const st = await call(viewer, 'GET', '/api/diagnostics/status');
  ok('3.9 estado do recurso disponivel a qualquer sessao; sem sessao 401', st.status === 200 && st.json.diagnosticEnabled === true && (await call('', 'GET', '/api/diagnostics/status')).status === 401);
}

console.log('### 4. cancelamento e concorrencia');
{
  const a = await call(admin, 'POST', `${base(HOST.A, 'SLOW-VSI')}/diagnostic-approvals`, {});
  const s = await call(admin, 'POST', `${base(HOST.A, 'SLOW-VSI')}/diagnose`, { approvalId: a.json.approvalId });
  await sleep(300);
  const dup = await call(admin, 'POST', `${base(HOST.A, 'SLOW-VSI')}/diagnostic-approvals`, {});
  const dupRun = await call(admin, 'POST', `${base(HOST.A, 'SLOW-VSI')}/diagnose`, { approvalId: dup.json.approvalId });
  ok('4.1 a mesma VSI ja em diagnostico: 409 (sem duplicar)', s.status === 202 && dupRun.status === 409, String(dupRun.status));
  const before = (await audit()).length;
  const c = await call(admin, 'POST', `${base(HOST.A, 'SLOW-VSI')}/diagnostics/${s.json.diagnosticId}/cancel`, {});
  await sleep(300);
  const got = (await call(admin, 'GET', `${base(HOST.A, 'SLOW-VSI')}/diagnostics/${s.json.diagnosticId}`)).json;
  ok('4.2 cancelamento: estado CANCELLED, resumo de interrupcao e nenhum SSH ao PE remoto', got.state === 'CANCELLED' && (await audit()).slice(before).every((x) => x.host === HOST.A) && c.status < 300, got.state);
}

console.log('### 5. toda a trilha de comandos do laboratorio e somente leitura');
{
  const all = await audit();
  ok('5.1 nenhum comando de configuracao/BGP/mitigacao em toda a sessao', all.length > 0 && all.every((a) => /^(display|ping|screen-length)\b/.test(a.command)) && !all.some((a) => /\b(system-view|undo|commit|reset|save|bgp|ip route|mitigat)/i.test(a.command)), String(all.length));
  ok('5.2 o F1A nunca recebeu comando (auditoria por equipamento)', !all.some((a) => a.host === HOST.F));
}
console.log(`\nRESULTADO LAB HUMANO E2E: PASS=${pass} FAIL=${fail}`);
process.exit(fail ? 1 : 0);
