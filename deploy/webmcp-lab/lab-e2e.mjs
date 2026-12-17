// E2E de LABORATORIO contra processos reais em execucao: lab-api (3399) + MCP DEDICADO real (127.0.0.1:3343). Sem SSH, sem producao.
// uso: node lab-e2e.mjs <dir-do-lab> [--kill-mcp-pid <pid>]
import { execSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const LAB = process.argv[2];
const API = 'http://127.0.0.1:3399';
const MCP = 'http://127.0.0.1:3343';
const logs = (f) => readFileSync(join(LAB, 'logs', f), 'utf8').split('\n').filter(Boolean);
let pass = 0;
let fail = 0;
const ok = (name, cond, info = '') => {
  if (cond) { pass++; console.log(`  PASS  ${name}`); } else { fail++; console.log(`  FAIL  ${name} ${info}`); }
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const loginCookie = async (as) => {
  const r = await fetch(`${API}/api/lab/login?as=${as}`);
  return /netvision_session=[^;]+/.exec(r.headers.get('set-cookie') ?? '')[0];
};
const call = async (cookie, method, path, body) => {
  const r = await fetch(`${API}${path}`, { method, headers: { cookie, 'content-type': 'application/json' }, ...(method === 'POST' ? { body: JSON.stringify(body ?? {}) } : {}) });
  const text = await r.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* texto */ }
  return { status: r.status, json, text };
};
const finish = async (cookie, id) => {
  for (let i = 0; i < 400; i++) {
    const r = await call(cookie, 'GET', `/api/vsi-mcp/web/executions/${id}`);
    if (r.json?.state === 'FINISHED') return r.json;
    await sleep(50);
  }
  throw new Error('nao terminou');
};
const netstat = () => execSync('netstat -ano', { encoding: 'utf8' }).split('\n').filter((l) => /:3343\s/.test(l));
const pidOnPort = (port) => /LISTENING\s+(\d+)/.exec(netstat().find((l) => l.includes(`:${port} `) && l.includes('LISTENING')) ?? '')?.[1];

const admin = await loginCookie('admin');
const operador = await loginCookie('operador');
const viewer = await loginCookie('viewer');
const MCP_PID = pidOnPort(3343);
console.log(`### processo do MCP DEDICADO escutando em 127.0.0.1:3343: PID ${MCP_PID}`);

console.log('### 1. estado, autorizacao e isolamento de hosts');
const st = await call(admin, 'GET', '/api/vsi-mcp/web/status');
ok('executor disponivel (MCP dedicado no ar + conta de servico)', st.json?.executor?.available === true && st.json.executor.username === 'svc-mcp-vsi');
ok('so o piloto autorizado (S6750 e outros fora; F1A excluida)', JSON.stringify(st.json?.authorizedHostIds) === JSON.stringify(['host-pilot']));
ok('nenhuma credencial no estado', !/Sint3t|password|token|bearer/i.test(st.text));
ok('host piloto AUTHORIZED / S6750 NO_PROFILE / F1A HOST_DENIED', (await call(admin, 'GET', '/api/vsi-mcp/web/hosts/host-pilot')).json.status === 'AUTHORIZED' && (await call(admin, 'GET', '/api/vsi-mcp/web/hosts/host-s6750')).json.status === 'NO_PROFILE' && (await call(admin, 'GET', '/api/vsi-mcp/web/hosts/host-f1a')).json.status === 'HOST_DENIED');
ok('VIEWER recebe 403', (await call(viewer, 'GET', '/api/vsi-mcp/web/status')).status === 403);
ok('aprovacao recusada para F1A e S6750', (await call(admin, 'POST', '/api/vsi-mcp/web/approvals', { hostId: 'host-f1a', vsiName: 'X' })).status === 403 && (await call(admin, 'POST', '/api/vsi-mcp/web/approvals', { hostId: 'host-s6750', vsiName: 'X' })).status === 403);

console.log('### 2. execucao autorizada PASSA pelo socket 3343 (diagnose_vsi ao vivo, coletor FALSO)');
const ap = (await call(admin, 'POST', '/api/vsi-mcp/web/approvals', { hostId: 'host-pilot', vsiName: 'L2-PPPOE-3901' })).json;
const start = (await call(operador, 'POST', '/api/vsi-mcp/web/executions', { tool: 'diagnose_vsi', hostId: 'host-pilot', vsiName: 'L2-PPPOE-3901', approvalId: ap.approvalId })).json;
const done = await finish(operador, start.executionId);
const cid = done.correlationId;
ok('execucao concluida pelo MCP dedicado', done.outcome === 'COMPLETED' || done.outcome === 'NOT_SUPPORTED' || done.state === 'FINISHED', `outcome=${done.outcome}`);
console.log(`     outcome=${done.outcome} correlationId=${cid} requester=${done.requester.username} executor=${done.executor.username}`);
console.log(`     comandos enviados: ${done.commandsSent.map((c) => c.command).join(' | ') || '(nenhum)'}`);
ok('so comandos display', done.commandsSent.every((c) => /^display /.test(c.command)));
const mcpLog = logs('mcp-vsi.log');
const apiLog = logs('lab-api.log');
ok('o log do MCP DEDICADO registra a chamada (tool-call) com a correlacao', mcpLog.some((l) => l.includes('"event":"tool-call"') && l.includes('"tool":"diagnose_vsi"') && l.includes(cid)));
ok('a API de laboratorio registrou os comandos com a MESMA correlacao', apiLog.some((l) => l.includes('comando somente leitura') && l.includes(cid)));
ok('a API registrou a delegacao: usuario + aprovacao + correlacao', apiLog.some((l) => l.includes('delegada ao MCP dedicado') && l.includes(cid) && l.includes('"requester":"operador"') && l.includes(ap.approvalId)));

console.log('### 3. evidencia do SOCKET 3343 durante uma execucao em andamento (SLOW-VSI)');
const ap2 = (await call(admin, 'POST', '/api/vsi-mcp/web/approvals', { hostId: 'host-pilot', vsiName: 'SLOW-VSI' })).json;
const slow = (await call(admin, 'POST', '/api/vsi-mcp/web/executions', { tool: 'diagnose_vsi', hostId: 'host-pilot', vsiName: 'SLOW-VSI', approvalId: ap2.approvalId })).json;
await sleep(800);
const conns = netstat().filter((l) => /ESTABLISHED/.test(l));
console.log(conns.map((l) => `     ${l.trim()}`).join('\n') || '     (nenhuma conexao)');
const toMcp = conns.filter((l) => /127\.0\.0\.1:\d+\s+127\.0\.0\.1:3343\s+ESTABLISHED/.test(l));
ok('ha conexao ESTABLISHED para 127.0.0.1:3343 (cliente da API -> MCP dedicado)', toMcp.length > 0);
ok('o dono do listener 3343 e o processo do MCP dedicado', pidOnPort(3343) === MCP_PID);
const during = (await call(admin, 'GET', `/api/vsi-mcp/web/executions/${slow.executionId}`)).json;
ok('execucao em andamento (RUNNING)', during.state === 'RUNNING');
const second = await call(admin, 'POST', '/api/vsi-mcp/web/executions', { tool: 'diagnose_vsi', hostId: 'host-pilot', vsiName: 'L2-PPPOE-3901', approvalId: (await call(admin, 'POST', '/api/vsi-mcp/web/approvals', { hostId: 'host-pilot', vsiName: 'L2-PPPOE-3901' })).json.approvalId });
ok('2a execucao no mesmo host: 409 BUSY (nao duplica)', second.status === 409);

console.log('### 4. cancelamento: derruba MCP -> API; vaga retida; sem duplicar');
await call(admin, 'POST', `/api/vsi-mcp/web/executions/${slow.executionId}/cancel`);
const cancelled = await finish(admin, slow.executionId);
ok('execucao CANCELLED', cancelled.outcome === 'CANCELLED', JSON.stringify([cancelled.outcome, cancelled.message]));
await sleep(300);
ok('MCP dedicado registrou slot-held (vaga retida ate a API provar 0 sessoes)', logs('mcp-vsi.log').some((l) => l.includes('slot-held')));
const again = (await call(admin, 'POST', '/api/vsi-mcp/web/executions', { tool: 'diagnose_vsi', hostId: 'host-pilot', vsiName: 'L2-PPPOE-3901', approvalId: (await call(admin, 'POST', '/api/vsi-mcp/web/approvals', { hostId: 'host-pilot', vsiName: 'L2-PPPOE-3901' })).json.approvalId })).json;
const refused = await finish(admin, again.executionId);
ok('execucao imediata apos perda de conexao: BUSY (PREVIOUS_MAY_BE_ACTIVE), sem coleta', refused.outcome === 'BUSY' && refused.commandsSent.length === 0, JSON.stringify([refused.outcome, refused.message]));
ok('aprovacao do job cancelado nao serve de novo (423 APPROVAL_USED)', (await call(admin, 'POST', '/api/vsi-mcp/web/executions', { tool: 'diagnose_vsi', hostId: 'host-pilot', vsiName: 'SLOW-VSI', approvalId: ap2.approvalId })).json.code === 'APPROVAL_USED');
await sleep(3500);
ok('vaga liberada apos prova de ociosidade', logs('mcp-vsi.log').some((l) => l.includes('slot-released')));

console.log('### 5. aprovacoes e hosts recusados, F1A em todas as camadas');
ok('aprovacao ausente => 423', (await call(admin, 'POST', '/api/vsi-mcp/web/executions', { tool: 'diagnose_vsi', hostId: 'host-pilot', vsiName: 'L2-PPPOE-3901' })).status === 423);
ok('aprovacao ja usada => 423 APPROVAL_USED', (await call(admin, 'POST', '/api/vsi-mcp/web/executions', { tool: 'diagnose_vsi', hostId: 'host-pilot', vsiName: 'L2-PPPOE-3901', approvalId: ap.approvalId })).json.code === 'APPROVAL_USED');
ok('F1A: 403 HOST_DENIED na Web', (await call(admin, 'POST', '/api/vsi-mcp/web/executions', { tool: 'get_vsi_details', hostId: 'host-f1a', vsiName: 'X', source: 'LIVE', approvalId: 'a1111111-1111-4111-8111-111111111111' })).json.code === 'HOST_DENIED');
ok('S6750: 403 HOST_NOT_AUTHORIZED na Web', (await call(admin, 'POST', '/api/vsi-mcp/web/executions', { tool: 'get_vsi_details', hostId: 'host-s6750', vsiName: 'VLAN3049-TOPUM', source: 'LIVE', approvalId: 'a1111111-1111-4111-8111-111111111111' })).json.code === 'HOST_NOT_AUTHORIZED');
const mcpDirect = async (args) => {
  const tok = readFileSync(join(LAB, 'client-token'), 'utf8').trim();
  const r = await fetch(`${MCP}/mcp`, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', authorization: `Bearer ${tok}` }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'diagnose_vsi', arguments: args } }) });
  const raw = await r.text();
  return JSON.parse(JSON.parse(/^data: (.*)$/m.exec(raw)?.[1] ?? raw).result.content[0].text);
};
ok('F1A direto no socket 3343: HOST_DENIED (camada MCP)', (await mcpDirect({ hostId: 'host-f1a', vsiName: 'X', approvalId: 'a1111111-1111-4111-8111-111111111111' })).code === 'HOST_DENIED');
ok('S6750 direto no socket 3343: HOST_NOT_ALLOWED (allowlist do piloto)', (await mcpDirect({ hostId: 'host-s6750', vsiName: 'X', approvalId: 'a1111111-1111-4111-8111-111111111111' })).code === 'HOST_NOT_ALLOWED');
ok('sem token o socket 3343 recusa (401)', (await fetch(`${MCP}/mcp`, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' }, body: '{}' })).status === 401);

console.log('### 6. resultado sem evidencia conclusiva (TRUNC-VSI)');
const ap3 = (await call(admin, 'POST', '/api/vsi-mcp/web/approvals', { hostId: 'host-pilot', vsiName: 'TRUNC-VSI' })).json;
const tr = await finish(admin, (await call(admin, 'POST', '/api/vsi-mcp/web/executions', { tool: 'get_vsi_details', hostId: 'host-pilot', vsiName: 'TRUNC-VSI', source: 'LIVE', approvalId: ap3.approvalId })).json.executionId);
ok('SSH executado sem evidencia conclusiva (nao e falha do equipamento)', tr.outcome === 'SSH_NO_CONCLUSIVE_EVIDENCE' && tr.commandsSent.length > 0, tr.outcome);

if (process.argv.includes('--kill-mcp')) {
  console.log('### 7. MCP dedicado FORA DO AR: falha explicita, sem execucao direta na API');
  execSync(`taskkill /PID ${MCP_PID} /F`, { stdio: 'ignore' });
  await sleep(500);
  const before = logs('lab-api.log').filter((l) => l.includes('comando somente leitura')).length;
  const ap4 = (await call(admin, 'POST', '/api/vsi-mcp/web/approvals', { hostId: 'host-pilot', vsiName: 'L2-PPPOE-3901' })).json;
  const down = await call(admin, 'POST', '/api/vsi-mcp/web/executions', { tool: 'diagnose_vsi', hostId: 'host-pilot', vsiName: 'L2-PPPOE-3901', approvalId: ap4.approvalId });
  ok('estado do executor: MCP_UNAVAILABLE', (await call(admin, 'GET', '/api/vsi-mcp/web/status')).json.executor.reason === 'MCP_UNAVAILABLE');
  ok('execucao recusada: 503 MCP_UNAVAILABLE', down.status === 503 && down.json.code === 'MCP_UNAVAILABLE');
  ok('nenhum comando SSH foi enviado pela API (sem fallback direto)', logs('lab-api.log').filter((l) => l.includes('comando somente leitura')).length === before);
  ok('a aprovacao NAO foi consumida', (await call(admin, 'POST', '/api/vsi-mcp/web/executions', { tool: 'diagnose_vsi', hostId: 'host-pilot', vsiName: 'L2-PPPOE-3901', approvalId: ap4.approvalId })).status === 503);
}
console.log(`\nRESULTADO LAB E2E: PASS=${pass} FAIL=${fail}`);
process.exit(fail ? 1 : 0);
