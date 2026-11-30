// E2E de LABORATORIO do LOTE + TOFU contra o lab-lote-server (porta LAB_PORT, padrao 3340): armazem, rotas ADMIN, runner e cliente SSH REAIS;
// equipamentos SSH FALSOS em loopback. Sem producao, sem equipamento. uso: node lab-lote-e2e.mjs
const API = `http://127.0.0.1:${process.env.LAB_PORT ?? 3340}`;
let pass = 0;
let fail = 0;
const ok = (name, cond, info = '') => {
  if (cond) { pass++; console.log(`  PASS  ${name}`); } else { fail++; console.log(`  FAIL  ${name} ${info}`); }
};
const cookieOf = async (as) => /netvision_session=[^;]+/.exec((await fetch(`${API}/api/lab/login?as=${as}`)).headers.get('set-cookie') ?? '')[0];
const call = async (cookie, method, path, body) => {
  const r = await fetch(`${API}${path}`, { method, headers: { ...(cookie ? { cookie } : {}), 'content-type': 'application/json' }, ...(method === 'POST' ? { body: JSON.stringify(body ?? {}) } : {}) });
  const text = await r.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* texto */ }
  return { status: r.status, json, text };
};
const admin = await cookieOf('admin');
const operador = await cookieOf('operador');
const eq = async (id) => (await call(null, 'GET', `/api/lab/equipment/${id}`)).json;
const run = async (id) => (await call(null, 'POST', `/api/lab/run-version/${id}`)).json;
const keys = async () => (await call(admin, 'GET', '/api/diagnostics/batch/host-keys')).json;
const audit = async () => (await call(admin, 'GET', '/api/diagnostics/batch/audit')).json;
const PE = ['host-lab-1', 'host-lab-2', 'host-lab-3'];
const F1A = 'host-f1a';

console.log('################ 1 — REVISAO: plano em TOFU, ADMIN somente, F1A excluida');
ok('1.1 sem sessao 401; OPERATOR 403', (await call(null, 'GET', '/api/diagnostics/batch/plan')).status === 401 && (await call(operador, 'GET', '/api/diagnostics/batch/plan')).status === 403);
const plan = (await call(admin, 'GET', '/api/diagnostics/batch/plan')).json;
const by = Object.fromEntries(plan.items.map((i) => [i.hostId, i]));
ok('1.2 os 3 equipamentos: GRANT, ativa na aprovacao, chave TOFU (sem pre-captura, sem confirmacao manual)', PE.every((id) => by[id].action === 'GRANT' && by[id].activation === 'ACTIVE_ON_APPROVAL' && by[id].hostKey.state === 'TOFU' && by[id].hostKey.fingerprint === null), JSON.stringify(plan.summary));
ok('1.3 F1A: EXCLUDED por HOST_DENIED, sem perfil proposto', by[F1A].action === 'EXCLUDED' && by[F1A].assessment.reasons.join() === 'HOST_DENIED' && by[F1A].draft === null);
const planMac = (await call(admin, 'GET', '/api/diagnostics/batch/plan?includeMac=true')).json;
ok('1.4 padrao: 6 operacoes somente leitura, SEM MAC (sem TRACE/TRUNK)', by['host-lab-1'].draft.operations.join() === 'VERSION,LSR,LOOPBACKS,VSI,INTERFACE,PING');
ok('1.4b includeMac nao concede a release sem captura real (V200R022) e explica', planMac.items.every((i) => !i.draft?.operations.includes('MAC')) && /nao|não/.test(planMac.items.find((i) => i.hostId === 'host-lab-1').mac.note));
const planHom = (await call(admin, 'GET', '/api/diagnostics/batch/plan?ttlDays=1&macHomologationHostId=host-lab-1')).json;
ok('1.4c homologacao nomeada: MAC somente no equipamento pedido, com outro hash', planHom.items.filter((i) => i.draft?.operations.includes('MAC')).map((i) => i.hostId).join() === 'host-lab-1' && planHom.planHash !== plan.planHash);
ok('1.4d homologacao exige 1 dia', (await call(admin, 'GET', '/api/diagnostics/batch/plan?macHomologationHostId=host-lab-1')).status === 400);
ok('1.5 nenhum SSH foi aberto pela revisao', (await Promise.all(PE.map(eq))).every((e) => e.stats.tcpConnections === 0));

console.log('################ 2 — APROVACAO EM LOTE dos 3 (ADMIN; sem pre-captura de chave)');
const bad = await call(admin, 'POST', '/api/diagnostics/batch/approve', { planHash: '0'.repeat(64), hostIds: PE, reason: 'plano obsoleto de teste', ttlDays: 7 });
ok('2.1 hash de plano obsoleto: 409 e nada aprovado', bad.status === 409 && (await call(admin, 'GET', '/api/diagnostics/batch')).json.length === 0);
const f1aTry = await call(admin, 'POST', '/api/diagnostics/batch/approve', { planHash: plan.planHash, hostIds: [F1A], reason: 'tentativa de aprovar a F1A', ttlDays: 7 });
ok('2.2 aprovar a F1A: recusado (403/422) e nada aprovado', [403, 422].includes(f1aTry.status) && (await call(admin, 'GET', '/api/diagnostics/batch')).json.length === 0, `${f1aTry.status} ${f1aTry.text}`);
ok('2.3 OPERATOR nao aprova (403)', (await call(operador, 'POST', '/api/diagnostics/batch/approve', { planHash: plan.planHash, hostIds: PE, reason: 'operador tentando aprovar', ttlDays: 7 })).status === 403);
const approved = await call(admin, 'POST', '/api/diagnostics/batch/approve', { planHash: plan.planHash, hostIds: PE, reason: 'Autorizacao em lote dos equipamentos elegiveis', ttlDays: 7 });
ok('2.4 aprovacao: 201; 3 perfis ATIVOS com chave TOFU (sem fingerprint); nenhum pendente', approved.status === 201 && approved.json.hosts.length === 3 && approved.json.hosts.every((h) => h.state === 'ACTIVE' && h.hostKey.source === 'TOFU' && h.hostKey.fingerprint === null), approved.text.slice(0, 200));
ok('2.5 aprovar NAO abre SSH nem aprende chave: 0 conexoes e nenhuma chave registrada', (await Promise.all(PE.map(eq))).every((e) => e.stats.tcpConnections === 0) && (await keys()).length === 0);
const batchId = approved.json.batchId;

console.log('################ 3 — 1a CONEXAO: a chave e aprendida; seguintes exigem a mesma');
const e1 = await eq('host-lab-1');
const r1 = await run('host-lab-1');
ok('3.1 1a leitura de LAB-PE-1 OK (display version real); 1 conexao e 1 senha apresentada', r1.ok && r1.hasVersion && (await eq('host-lab-1')).stats.passwordAttempts === 1, JSON.stringify(r1));
const k1 = (await keys()).find((k) => k.hostId === 'host-lab-1');
ok('3.2 chave gravada = a apresentada pelo equipamento, presa a host+endpoint+porta, algoritmo registrado', k1?.fingerprint === e1.fingerprint && k1.endpoint === '127.0.0.1' && k1.port === e1.port && k1.algorithm === 'ssh-rsa' && k1.mismatches === 0, JSON.stringify(k1));
const r1b = await run('host-lab-1');
ok('3.3 2a leitura OK com a chave conferida; registro intacto (mesma primeira vez)', r1b.ok && (await keys()).find((k) => k.hostId === 'host-lab-1').firstSeenAt === k1.firstSeenAt);
ok('3.4 equipamentos ainda nao usados NAO tem chave (aprendizado so no uso autorizado)', (await keys()).length === 1);
ok('3.5 auditoria: HOST_KEY_FIRST_USE de LAB-PE-1 e cadeia valida', (await audit()).chainValid && (await audit()).events.some((e) => e.action === 'HOST_KEY_FIRST_USE' && e.hostId === 'host-lab-1'));

console.log('################ 4 — CHAVE MUDOU: bloqueio ANTES da senha, alerta, sem atualizacao automatica');
const rot = (await call(null, 'POST', '/api/lab/equipment/host-lab-1/rotate-key')).json;
const r4 = await run('host-lab-1');
ok('4.1 equipamento com chave NOVA no mesmo endpoint: leitura BLOQUEADA (SSH_DIAGNOSTIC_HOST_KEY_MISMATCH)', !r4.ok && r4.error === 'SSH_DIAGNOSTIC_HOST_KEY_MISMATCH', JSON.stringify(r4));
ok('4.2 a SENHA nunca foi apresentada ao equipamento com a chave nova (0 tentativas de senha, 0 comandos)', (await eq('host-lab-1')).stats.passwordAttempts === 0 && (await eq('host-lab-1')).stats.commands.length === 0);
const r4b = await run('host-lab-1');
const k4 = (await keys()).find((k) => k.hostId === 'host-lab-1');
ok('4.3 repetir a tentativa tambem bloqueia e NAO "aprende" a nova; a chave gravada segue a original; contador e ultimo valor apresentado registrados', !r4b.ok && k4.fingerprint === e1.fingerprint && k4.mismatches === 2 && k4.lastMismatchFingerprint === rot.fingerprint, JSON.stringify(k4));
const a4 = (await audit()).events.filter((e) => e.action === 'HOST_KEY_ALERT');
ok('4.4 alerta de seguranca na auditoria (severidade SECURITY, esperado x apresentado) e cadeia valida', a4.length === 2 && a4[0].severity === 'SECURITY' && a4[0].kind === 'HOST_KEY_CHANGED' && a4[0].expectedFingerprint === e1.fingerprint && a4[0].presentedFingerprint === rot.fingerprint && (await audit()).chainValid);

console.log('################ 5 — OUTROS EQUIPAMENTOS aprendem a propria chave, sem interferencia');
const r5 = await Promise.all(['host-lab-2', 'host-lab-3'].map(run));
ok('5.1 LAB-PE-2 e LAB-PE-3: 1a leitura OK em ambos', r5.every((r) => r.ok), JSON.stringify(r5));
const ks = await keys();
const e2 = await eq('host-lab-2'); const e3 = await eq('host-lab-3');
ok('5.2 chaves distintas e presas a cada porta', ks.length === 3 && new Set(ks.map((k) => k.fingerprint)).size === 3 && ks.find((k) => k.hostId === 'host-lab-2').fingerprint === e2.fingerprint && ks.find((k) => k.hostId === 'host-lab-3').port === e3.port);

console.log('################ 6 — F1A preservada e one-shot/perfis');
const rf = await run(F1A);
ok('6.1 F1A: sem perfil (nunca ha autorizacao) => leitura recusada; 0 conexoes ao equipamento da F1A', !rf.ok && rf.error === 'VALIDATED_COMMAND_PROFILE_REQUIRED' && (await eq(F1A)).stats.tcpConnections === 0, JSON.stringify(rf));
ok('6.2 nenhuma chave aprendida para a F1A', !(await keys()).some((k) => k.hostId === F1A));

console.log('################ 7 — REVOGACAO EXPLICITA e REVERSAO DO LOTE');
ok('7.1 OPERATOR nao revoga (403); justificativa curta recusada (400)', (await call(operador, 'POST', '/api/diagnostics/batch/host-keys/revoke', { hostId: 'host-lab-1', reason: 'Equipamento substituido em campo' })).status === 403 && (await call(admin, 'POST', '/api/diagnostics/batch/host-keys/revoke', { hostId: 'host-lab-1', reason: 'curto' })).status === 400);
ok('7.2 ADMIN revoga com justificativa: 200; a chave antiga sai', (await call(admin, 'POST', '/api/diagnostics/batch/host-keys/revoke', { hostId: 'host-lab-1', reason: 'Equipamento substituido em campo' })).status === 200 && !(await keys()).some((k) => k.hostId === 'host-lab-1'));
const r7 = await run('host-lab-1');
ok('7.3 so apos a revogacao a chave nova e aprendida (e e a do equipamento atual)', r7.ok && (await keys()).find((k) => k.hostId === 'host-lab-1').fingerprint === rot.fingerprint, JSON.stringify(r7));
const rev = await call(admin, 'POST', `/api/diagnostics/batch/${batchId}/revert`, { reason: 'Reversao do lote de laboratorio' });
ok('7.4 reversao do lote: 200; perfis removidos (nenhuma leitura mais possivel)', rev.status === 200 && (await run('host-lab-2')).error === 'VALIDATED_COMMAND_PROFILE_REQUIRED', rev.text.slice(0, 150));
ok('7.5 reverter NAO esquece as chaves aprendidas (3 permanecem)', (await keys()).length === 3);
const fin = await audit();
ok('7.6 trilha completa e encadeada: BATCH_APPROVED, HOST_KEY_FIRST_USE x4, HOST_KEY_ALERT x2, HOST_KEY_REVOKED, BATCH_REVERTED', fin.chainValid && ['BATCH_APPROVED', 'HOST_KEY_REVOKED', 'BATCH_REVERTED'].every((a) => fin.events.some((e) => e.action === a)) && fin.events.filter((e) => e.action === 'HOST_KEY_FIRST_USE').length === 4 && fin.events.filter((e) => e.action === 'HOST_KEY_ALERT').length === 2, JSON.stringify(fin.events.map((e) => e.action)));
ok('7.7 nenhum segredo nas respostas/auditoria (sem senha, sem chave privada)', !/lab-secret|PRIVATE KEY|password/i.test(JSON.stringify(fin) + JSON.stringify(await keys())));

console.log(`\nRESULTADO DO SMOKE DO LOTE+TOFU (SSH FALSO): ${pass} PASS, ${fail} FAIL`);
process.exit(fail ? 1 : 0);
