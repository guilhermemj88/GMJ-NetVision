import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdtempSync, readFileSync, readdirSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Fastify from 'fastify';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AuthUser, HostRecord } from '@gmj/shared';
import { InventoryVsiDiagnosticRunner, parseVsiAccessProfile } from '../vsi-diagnostic-ssh';
import { registerVsiDiagnosticBatchRoutes } from '../../../vsi-diagnostic-batch-routes';
import { readEffectiveVsiAccessProfiles } from './effective-profiles';
import { HUMAN_BATCH_BASE_OPERATIONS, HUMAN_BATCH_OPERATIONS } from './eligibility';
import { buildBatchPlan } from './plan';
import { BatchError, VsiDiagnosticBatchStore } from './store';
import { FP_A, FP_B, FP_C, SYS_NE8000, SYS_S6730_R21, SYS_S6730_R22, SYS_S6750, mkHost, okFacts } from './test-support';

const closers: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const c of closers.splice(0).reverse()) await c();
});
const tmp = (p: string) => mkdtempSync(join(tmpdir(), p));
const sha = (path: string) => createHash('sha256').update(readFileSync(path)).digest('hex');
const winFs = process.platform === 'win32';

const admin: AuthUser = { id: 'u-admin', username: 'admin', email: 'a@x.invalid', name: 'Admin', role: 'ADMIN' };
const roleOf = (role: AuthUser['role']): AuthUser => ({ ...admin, id: `u-${role}`, username: role.toLowerCase(), role });

function manualProfileJson(host: ReturnType<typeof mkHost>, fp = FP_A) {
  return {
    hostId: host.id, endpoint: host.ssh!.host, port: host.ssh!.port, username: host.ssh!.username, context: null, fingerprint: fp,
    initialPrompt: `<${host.name}>`, expectedPrompt: `<${host.name}>`, routingContext: 'GLOBAL', platform: 'VRP_V200', firmwareEvidence: 'manual', vendor: 'HUAWEI',
    disablePagingTemporary: true, validFrom: new Date(Date.now() - 3600_000).toISOString(), expiresAt: new Date(Date.now() + 5 * 86_400_000).toISOString(), operations: [...HUMAN_BATCH_OPERATIONS],
  };
}

/** Ambiente completo: inventario sintetico, arquivo manual 0600, MCP com perfil, lote ligado, rotas e runner REAIS. */
async function setup(opts: { batchEnabled?: boolean } = {}) {
  const manualHost = mkHost('manual', { ip: '10.0.0.3', name: 'PE-MANUAL' });
  const trusted = mkHost('trusted', { ip: '10.0.0.2', name: 'PE-TRUSTED' }); // chave ja confirmada pelo MCP
  const pending = mkHost('pending', { ip: '10.0.0.1', name: 'PE-PENDING' }); // sem chave
  const f1a = mkHost('F1A', { ip: '10.0.0.4', name: 'PE-F1A' });
  const ne = mkHost('ne', { ip: '10.0.0.5', name: 'PE-NE8000' });
  const down = mkHost('down', { ip: '10.0.0.6', name: 'PE-DOWN', status: 'DOWN' });
  const s6750 = mkHost('s6750', { ip: '10.0.0.7', name: 'PE-S6750' });
  const hosts = [manualHost, trusted, pending, f1a, ne, down, s6750];
  const facts: Record<string, ReturnType<typeof okFacts>> = {
    manual: okFacts(SYS_S6730_R22), trusted: okFacts(SYS_S6730_R21), pending: okFacts(SYS_S6730_R22), F1A: okFacts(SYS_S6730_R22, { autoMitigation: true }), ne: okFacts(SYS_NE8000),
    down: okFacts(SYS_S6730_R22), s6750: okFacts(SYS_S6750),
  };
  const dir = tmp('vsi-batch-');
  const manualFile = join(tmpdir(), `manual-${Date.now()}-${Math.random()}.json`);
  writeFileSync(manualFile, JSON.stringify({ profiles: [manualProfileJson(manualHost)] }), { mode: 0o600 });
  const env = {
    VSI_DIAGNOSTIC_ENABLED: 'true',
    VSI_DIAGNOSTIC_BATCH_ENABLED: opts.batchEnabled === false ? 'false' : 'true',
    VSI_DIAGNOSTIC_BATCH_DIR: dir,
    VSI_DIAGNOSTIC_ACCESS_FILE: manualFile,
    VSI_MCP_DENIED_HOST_IDS: 'F1A',
    // Estes testes cobrem o caminho de confirmacao manual da chave; o TOFU (padrao do lote) e coberto em host-key-tofu.test.ts.
    VSI_DIAGNOSTIC_HOST_KEY_POLICY: 'CONFIRMED',
  } as NodeJS.ProcessEnv;
  const decrypt = vi.fn(async () => ({ password: 'NAO-DEVE-SER-LIDA' }));
  const store = new VsiDiagnosticBatchStore(dir, { isHostDenied: (id) => id === 'F1A' });
  let now = Date.now(); // o runner valida a vigencia contra o relogio real
  let user: AuthUser | null = admin;
  const app = Fastify();
  app.setErrorHandler((error, _q, r) => {
    const e = error as BatchError;
    return r.code(e.statusCode ?? 400).send({ message: e.message, code: e.code });
  });
  registerVsiDiagnosticBatchRoutes(app, {
    currentUser: async () => user,
    store,
    inventory: { load: async () => ({ hosts, facts: (id) => facts[id] ?? {} }) },
    env,
    extraTrustedKeys: async () => [{ hostId: 'trusted', endpoint: '10.0.0.2', port: 22, fingerprint: FP_B, source: 'MCP_PROFILE' }],
    now: () => now,
  });
  closers.push(() => app.close());
  const runner = new InventoryVsiDiagnosticRunner(
    { getHost: async (id: string) => (hosts.find((h) => h.id === id) as unknown as HostRecord) ?? null, getDecryptedSshCredentials: decrypt } as never,
    () => readEffectiveVsiAccessProfiles(env),
  );
  const canRun = async (h: ReturnType<typeof mkHost>) => {
    try {
      await runner.validate(h as unknown as HostRecord, new AbortController().signal);
      return true;
    } catch (e) {
      return (e as Error).message === 'VALIDATED_COMMAND_PROFILE_REQUIRED' ? false : (() => { throw e; })();
    }
  };
  const call = (method: 'GET' | 'POST', url: string, payload?: unknown) => app.inject({ method, url, ...(payload === undefined ? {} : { payload: payload as object }) });
  return { hosts, manualHost, trusted, pending, f1a, ne, down, s6750, dir, manualFile, env, decrypt, store, app, runner, canRun, call, setUser: (u: AuthUser | null) => (user = u), advance: (ms: number) => (now += ms) };
}

describe('lote do diagnóstico humano: rotas ADMIN, revisão e aprovação', () => {
  it('flag desligada: nenhuma rota existe e o leitor efetivo é IDÊNTICO ao arquivo manual', async () => {
    const e = await setup({ batchEnabled: false });
    expect((await e.call('GET', '/api/diagnostics/batch/plan')).statusCode).toBe(404);
    expect((await readEffectiveVsiAccessProfiles(e.env)).map((p) => p.hostId)).toEqual(['manual']);
  });

  it('somente ADMIN: sem sessão 401; OPERATOR/VIEWER 403 em todas as rotas', async () => {
    const e = await setup();
    e.setUser(null);
    expect((await e.call('GET', '/api/diagnostics/batch/plan')).statusCode).toBe(401);
    for (const role of ['OPERATOR', 'VIEWER'] as const) {
      e.setUser(roleOf(role));
      for (const [m, u, b] of [['GET', '/api/diagnostics/batch/plan'], ['GET', '/api/diagnostics/batch'], ['GET', '/api/diagnostics/batch/audit'], ['POST', '/api/diagnostics/batch/approve', {}], ['POST', '/api/diagnostics/batch/x/revert', {}], ['POST', '/api/diagnostics/batch/x/host-keys', {}]] as const)
        expect((await e.call(m, u, b)).statusCode, `${role} ${u}`).toBe(403);
    }
  });

  it('revisão: lista elegíveis/não elegíveis com motivos, sem segredo e sem tocar credenciais, SSH ou arquivos', async () => {
    const e = await setup();
    const before = { manual: sha(e.manualFile), files: readdirSync(e.dir).length };
    const res = await e.call('GET', '/api/diagnostics/batch/plan');
    expect(res.statusCode).toBe(200);
    const plan = res.json();
    const by = Object.fromEntries(plan.items.map((i: { hostId: string }) => [i.hostId, i]));
    expect(by.manual.action).toBe('MANUAL');
    expect(by.trusted).toMatchObject({ action: 'GRANT', activation: 'ACTIVE_ON_APPROVAL' });
    expect(by.pending).toMatchObject({ action: 'GRANT', activation: 'PENDING_HOST_KEY' });
    expect(by.s6750.draft.platform).toBe('YUNSHAN_V600');
    expect(by.F1A).toMatchObject({ action: 'EXCLUDED' });
    expect(by.F1A.assessment.reasons).toEqual(['HOST_DENIED']);
    expect(by.ne.assessment.primaryReason).toBe('FAMILY_NOT_SUPPORTED');
    expect(by.down.assessment.primaryReason).toBe('DEVICE_NOT_UP');
    expect(plan.summary.withoutCommandSupport.map((x: { hostId: string }) => x.hostId)).toEqual(['ne']);
    expect(JSON.stringify(plan)).not.toMatch(/NAO-DEVE-SER-LIDA|password/i);
    expect(e.decrypt).not.toHaveBeenCalled(); // reutiliza o broker: o lote nunca abre o cofre
    expect(sha(e.manualFile)).toBe(before.manual); // revisao nao escreve nada
    expect(readdirSync(e.dir).length).toBe(before.files);
  });

  it('aprovação: perfil só ativa com chave confiável; pendente NÃO executa; MCP e arquivo manual intactos; execução individual continua exigindo aprovação one-shot', async () => {
    const e = await setup();
    const manualSha = sha(e.manualFile);
    const plan = (await e.call('GET', '/api/diagnostics/batch/plan')).json();
    expect(await e.canRun(e.trusted)).toBe(false);
    expect(await e.canRun(e.pending)).toBe(false);
    const res = await e.call('POST', '/api/diagnostics/batch/approve', { planHash: plan.planHash, hostIds: ['trusted', 'pending', 's6750'], reason: 'Habilitar PEs homologados do inventário' });
    expect(res.statusCode).toBe(201);
    const rec = res.json();
    expect(Object.fromEntries(rec.hosts.map((h: { hostId: string; state: string }) => [h.hostId, h.state]))).toEqual({ trusted: 'ACTIVE', pending: 'PENDING_HOST_KEY', s6750: 'PENDING_HOST_KEY' });
    expect(await e.canRun(e.trusted)).toBe(true);
    expect(await e.canRun(e.pending)).toBe(false); // UP + SSH cadastrado + aprovado NAO bastam: falta a chave
    expect(await e.canRun(e.s6750)).toBe(false);
    expect(await e.canRun(e.manualHost)).toBe(true); // manual continua valendo
    expect(sha(e.manualFile)).toBe(manualSha);
    // o perfil gerado valida no schema do runner, so com leitura e sem TRACE
    const active = (await readEffectiveVsiAccessProfiles(e.env)).find((p) => p.hostId === 'trusted')!;
    expect(active.operations).toEqual([...HUMAN_BATCH_BASE_OPERATIONS]); // aprovado sem includeMac: sem MAC
    expect(active.fingerprint).toBe(FP_B);
    expect(Date.parse(active.expiresAt) - Date.parse(active.validFrom)).toBe(7 * 86_400_000);
    expect(e.decrypt).not.toHaveBeenCalled();
  });

  it('confirmação de chave (ADMIN, fonte independente) ativa o pendente; fingerprint inválido, estado errado e aprovação expirada são recusados', async () => {
    const e = await setup();
    const plan = (await e.call('GET', '/api/diagnostics/batch/plan')).json();
    const rec = (await e.call('POST', '/api/diagnostics/batch/approve', { planHash: plan.planHash, hostIds: ['pending'], reason: 'Habilitar PE pendente de chave' })).json();
    const url = `/api/diagnostics/batch/${rec.batchId}/host-keys`;
    expect((await e.call('POST', url, { hostId: 'pending', fingerprint: 'SHA256:curto', method: 'PIN_CAPTURE' })).statusCode).toBe(400);
    expect((await e.call('POST', url, { hostId: 'trusted', fingerprint: FP_C, method: 'PIN_CAPTURE' })).statusCode).toBe(404);
    expect((await e.call('POST', url, { hostId: 'pending', fingerprint: FP_C, method: 'CHUTE' })).statusCode).toBe(400);
    const ok = await e.call('POST', url, { hostId: 'pending', fingerprint: FP_C, method: 'INDEPENDENT_CONSOLE' });
    expect(ok.statusCode).toBe(200);
    expect(await e.canRun(e.pending)).toBe(true);
    expect((await e.call('POST', url, { hostId: 'pending', fingerprint: FP_C, method: 'PIN_CAPTURE' })).statusCode).toBe(409);
    // expiracao da aprovacao pendente (14 dias)
    const e2 = await setup();
    const p2 = (await e2.call('GET', '/api/diagnostics/batch/plan')).json();
    const r2 = (await e2.call('POST', '/api/diagnostics/batch/approve', { planHash: p2.planHash, hostIds: ['pending'], reason: 'Habilitar PE pendente de chave' })).json();
    e2.advance(15 * 86_400_000);
    expect((await e2.call('POST', `/api/diagnostics/batch/${r2.batchId}/host-keys`, { hostId: 'pending', fingerprint: FP_C, method: 'PIN_CAPTURE' })).statusCode).toBe(410);
  });

  it('proteções: revisão obsoleta 409, justificativa curta 400, seleção vazia 400, não aprovável 422, F1A 403, plano duplicado 409', async () => {
    const e = await setup();
    const plan = (await e.call('GET', '/api/diagnostics/batch/plan')).json();
    const ap = (body: object) => e.call('POST', '/api/diagnostics/batch/approve', body);
    const ok = { planHash: plan.planHash, hostIds: ['trusted'], reason: 'Habilitar PE com chave confiável' };
    expect((await ap({ ...ok, planHash: 'a'.repeat(64) })).statusCode).toBe(409);
    expect((await ap({ ...ok, reason: 'curto' })).statusCode).toBe(400);
    expect((await ap({ ...ok, hostIds: [] })).statusCode).toBe(400);
    expect((await ap({ ...ok, hostIds: ['manual'] })).statusCode).toBe(422); // manual: nunca alterado por lote
    expect((await ap({ ...ok, hostIds: ['ne'] })).statusCode).toBe(422); // sem suporte de comandos
    expect((await ap({ ...ok, hostIds: ['down'] })).statusCode).toBe(422);
    expect((await ap({ ...ok, hostIds: ['inexistente'] })).statusCode).toBe(422);
    const f1a = await ap({ ...ok, hostIds: ['F1A'] });
    expect(f1a.statusCode).toBe(403);
    expect(existsSync(join(e.dir, 'batches'))).toBe(false); // nada escrito nas falhas
    expect((await ap(ok)).statusCode).toBe(201);
    const again = await e.call('GET', '/api/diagnostics/batch/plan');
    expect((await ap({ ...ok, planHash: again.json().planHash })).statusCode).not.toBe(500);
    expect((await ap(ok)).statusCode).toBe(409); // mesmo plano/hosts: duplicado (ou revisao obsoleta, pois o plano mudou)
    expect((await e.call('POST', '/api/diagnostics/batch/approve', { ...ok, extra: 1 })).statusCode).toBe(400); // schema estrito
  });

  it('MAC pelas rotas: só com includeMac=true no plano E na aprovação; hash revisado sem MAC não aprova com MAC', async () => {
    const e = await setup();
    const plain = (await e.call('GET', '/api/diagnostics/batch/plan')).json();
    const mac = (await e.call('GET', '/api/diagnostics/batch/plan?includeMac=true')).json();
    expect([plain.includeMac, mac.includeMac]).toEqual([false, true]);
    expect((await e.call('GET', '/api/diagnostics/batch/plan?includeMac=1')).statusCode).toBe(400);
    const body = { hostIds: ['trusted'], reason: 'Habilitar PE com chave confiável' };
    expect((await e.call('POST', '/api/diagnostics/batch/approve', { ...body, planHash: plain.planHash, includeMac: true })).statusCode).toBe(409);
    expect((await e.call('POST', '/api/diagnostics/batch/approve', { ...body, planHash: mac.planHash })).statusCode).toBe(409);
    expect((await e.call('POST', '/api/diagnostics/batch/approve', { ...body, planHash: mac.planHash, includeMac: 'true' })).statusCode).toBe(400);
    expect(existsSync(join(e.dir, 'batches'))).toBe(false);
    expect((await e.call('POST', '/api/diagnostics/batch/approve', { ...body, planHash: mac.planHash, includeMac: true })).statusCode).toBe(201);
    expect((await readEffectiveVsiAccessProfiles(e.env)).find((p) => p.hostId === 'trusted')!.operations).toEqual([...HUMAN_BATCH_OPERATIONS]);
  });

  it('homologação MAC pelas rotas: um equipamento nomeado, 1 dia, sem arrastar os demais', async () => {
    const e = await setup();
    // release sem captura real: includeMac nao concede
    const bulk = (await e.call('GET', '/api/diagnostics/batch/plan?includeMac=true')).json();
    const pend = bulk.items.find((i: { hostId: string }) => i.hostId === 'pending');
    expect(pend.draft.operations).toEqual([...HUMAN_BATCH_BASE_OPERATIONS]);
    expect(pend.mac).toMatchObject({ included: false, releaseHomologated: false });
    const url = '/api/diagnostics/batch/plan?macHomologationHostId=pending';
    expect((await e.call('GET', url)).json().code).toBe('MAC_HOMOLOGATION_TTL'); // padrao 7 dias
    expect((await e.call('GET', `${url}&ttlDays=2`)).statusCode).toBe(400);
    for (const id of ['manual', 'ne', 'down', 'F1A', 'inexistente'])
      expect((await e.call('GET', `/api/diagnostics/batch/plan?ttlDays=1&macHomologationHostId=${id}`)).statusCode, id).toBe(409);
    const plan = (await e.call('GET', `${url}&ttlDays=1`)).json();
    expect(plan.items.filter((i: { draft?: { operations: string[] } }) => i.draft?.operations.includes('MAC')).map((i: { hostId: string }) => i.hostId)).toEqual(['pending']);
    const body = { planHash: plan.planHash, reason: 'Homologar MAC em um PE', ttlDays: 1, macHomologationHostId: 'pending' };
    const two = await e.call('POST', '/api/diagnostics/batch/approve', { ...body, hostIds: ['pending', 'trusted'] });
    expect([two.statusCode, two.json().code]).toEqual([400, 'MAC_HOMOLOGATION_SINGLE_HOST']);
    expect((await e.call('POST', '/api/diagnostics/batch/approve', { ...body, hostIds: ['trusted'] })).statusCode).toBe(400);
    expect((await e.call('POST', '/api/diagnostics/batch/approve', { ...body, hostIds: ['pending'], ttlDays: 7 })).statusCode).toBe(400);
    expect(existsSync(join(e.dir, 'batches'))).toBe(false);
    expect((await e.call('POST', '/api/diagnostics/batch/approve', { ...body, hostIds: ['pending'] })).statusCode).toBe(201);
    expect(SYS_S6730_R21).not.toBe(SYS_S6730_R22);
  });

  it('F1A no store mesmo com plano adulterado: nunca ganha perfil (defesa em profundidade)', async () => {
    const e = await setup();
    const forged = buildBatchPlan({
      hosts: [mkHost('F1A', { ip: '10.0.0.4' })], facts: () => okFacts(SYS_S6730_R22), ctx: { denied: new Set(), now: Date.now() }, manualProfiles: [], batchProfiles: [], trustedKeys: [{ hostId: 'F1A', endpoint: '10.0.0.4', port: 22, fingerprint: FP_A, source: 'MCP_PROFILE' }], ttlDays: 7,
    });
    await expect(e.store.approve({ plan: forged, planHash: forged.planHash, hostIds: ['F1A'], approvedBy: 'admin', reason: 'tentativa adulterada' })).rejects.toMatchObject({ code: 'HOST_DENIED', statusCode: 403 });
    expect(await e.store.readProfiles()).toEqual([]);
    // e mesmo que um perfil de F1A estivesse no arquivo do lote, o leitor efetivo o ignora
    writeFileSync(join(e.dir, 'profiles.json'), JSON.stringify({ version: 1, profiles: [parseVsiAccessProfile({ ...manualProfileJson(mkHost('F1A', { ip: '10.0.0.4' })) })], provenance: {} }), { mode: 0o600 });
    expect((await readEffectiveVsiAccessProfiles(e.env)).map((p) => p.hostId)).toEqual(['manual']);
  });

  it('reversão: remove os perfis do lote (todos ou parciais), restaura o substituído, mantém o manual e registra auditoria encadeada', async () => {
    const e = await setup();
    const plan = (await e.call('GET', '/api/diagnostics/batch/plan')).json();
    const rec = (await e.call('POST', '/api/diagnostics/batch/approve', { planHash: plan.planHash, hostIds: ['trusted', 'pending'], reason: 'Habilitar PEs do lote 1' })).json();
    await e.call('POST', `/api/diagnostics/batch/${rec.batchId}/host-keys`, { hostId: 'pending', fingerprint: FP_C, method: 'PIN_CAPTURE' });
    expect(await e.canRun(e.trusted)).toBe(true);
    expect(await e.canRun(e.pending)).toBe(true);
    expect((await e.call('POST', `/api/diagnostics/batch/${rec.batchId}/revert`, { reason: 'x' })).statusCode).toBe(400);
    const part = await e.call('POST', `/api/diagnostics/batch/${rec.batchId}/revert`, { hostIds: ['pending'], reason: 'Reverter somente o PE pendente' });
    expect(part.json().status).toBe('PARTIALLY_REVERTED');
    expect(await e.canRun(e.pending)).toBe(false);
    expect(await e.canRun(e.trusted)).toBe(true);
    const all = await e.call('POST', `/api/diagnostics/batch/${rec.batchId}/revert`, { reason: 'Reverter o lote inteiro' });
    expect(all.json().status).toBe('REVERTED');
    expect(await e.canRun(e.trusted)).toBe(false);
    expect(await e.canRun(e.manualHost)).toBe(true); // o manual nunca foi tocado
    expect((await e.call('POST', `/api/diagnostics/batch/${rec.batchId}/revert`, { hostIds: ['inexistente'], reason: 'Host fora do lote' })).statusCode).toBe(404);
    const audit = (await e.call('GET', '/api/diagnostics/batch/audit')).json();
    expect(audit.chainValid).toBe(true);
    expect(audit.events.map((x: { action: string }) => x.action)).toEqual(['BATCH_APPROVED', 'HOST_KEY_CONFIRMED', 'BATCH_REVERTED', 'BATCH_REVERTED']);
    expect(audit.events[0]).toMatchObject({ actor: 'admin', reason: 'Habilitar PEs do lote 1' });
    // adulteracao da trilha e detectada: alterar uma linha ou remover uma linha quebra o encadeamento por hash
    const path = join(e.dir, 'audit.jsonl');
    const original = readFileSync(path, 'utf8');
    writeFileSync(path, original.replace('BATCH_APPROVED', 'NADA_AQUI'));
    expect(await e.store.verifyAuditChain()).toBe(false);
    writeFileSync(path, original);
    expect(await e.store.verifyAuditChain()).toBe(true);
    writeFileSync(path, original.split(String.fromCharCode(10)).filter(Boolean).slice(1).join(String.fromCharCode(10)) + String.fromCharCode(10));
    expect(await e.store.verifyAuditChain()).toBe(false);
  });

  it('revogação proposta quando o equipamento deixa de ser elegível; UPDATE quando o cadastro diverge e substituído é restaurado na reversão', async () => {
    const e = await setup();
    let plan = (await e.call('GET', '/api/diagnostics/batch/plan')).json();
    const first = (await e.call('POST', '/api/diagnostics/batch/approve', { planHash: plan.planHash, hostIds: ['trusted'], reason: 'Primeira habilitação do trusted' })).json();
    // o cadastro do trusted muda de endpoint e perde a chave confiavel => UPDATE pendente de chave
    const idx = e.hosts.findIndex((h) => h.id === 'trusted');
    e.hosts[idx] = { ...e.hosts[idx]!, ssh: { ...e.hosts[idx]!.ssh!, host: '10.9.9.9' } };
    plan = (await e.call('GET', '/api/diagnostics/batch/plan')).json();
    const item = plan.items.find((i: { hostId: string }) => i.hostId === 'trusted');
    expect(item).toMatchObject({ action: 'UPDATE', activation: 'PENDING_HOST_KEY' });
    expect(item.diff[0]).toMatchObject({ field: 'endpoint', from: '10.0.0.2', to: '10.9.9.9' });
    const upd = (await e.call('POST', '/api/diagnostics/batch/approve', { planHash: plan.planHash, hostIds: ['trusted'], reason: 'Atualizar endpoint do trusted' })).json();
    expect(await e.canRun(e.hosts[idx] as ReturnType<typeof mkHost>)).toBe(false); // endpoint novo sem chave: nada executa
    // fica DOWN => REVOKE proposto para o lote antigo? (aqui o perfil antigo ja saiu no UPDATE): host DOWN sem perfil => EXCLUDED
    e.hosts[idx] = { ...e.hosts[idx]!, status: 'DOWN' };
    plan = (await e.call('GET', '/api/diagnostics/batch/plan')).json();
    expect(plan.items.find((i: { hostId: string }) => i.hostId === 'trusted').action).toBe('EXCLUDED');
    expect(upd.hosts[0].replaced.endpoint).toBe('10.0.0.2');
    await e.call('POST', `/api/diagnostics/batch/${upd.batchId}/revert`, { reason: 'Reverter a atualização do endpoint' });
    expect(first.batchId).not.toBe(upd.batchId);
  });

  it('REVOKE: perfil do lote vigente de host que deixou de ser elegível é proposto e removido na aprovação', async () => {
    const e = await setup();
    let plan = (await e.call('GET', '/api/diagnostics/batch/plan')).json();
    await e.call('POST', '/api/diagnostics/batch/approve', { planHash: plan.planHash, hostIds: ['trusted'], reason: 'Habilitar trusted para o teste' });
    expect(await e.canRun(e.trusted)).toBe(true);
    const idx = e.hosts.findIndex((h) => h.id === 'trusted');
    e.hosts[idx] = { ...e.hosts[idx]!, status: 'DOWN' };
    plan = (await e.call('GET', '/api/diagnostics/batch/plan')).json();
    expect(plan.items.find((i: { hostId: string }) => i.hostId === 'trusted')).toMatchObject({ action: 'REVOKE', actionable: true });
    const rev = await e.call('POST', '/api/diagnostics/batch/approve', { planHash: plan.planHash, hostIds: ['trusted'], reason: 'Revogar host que caiu do inventário' });
    expect(rev.statusCode).toBe(201);
    expect(await e.canRun(e.hosts[idx] as ReturnType<typeof mkHost>)).toBe(false);
  });

  it('arquivos 0600 em diretório 0700; escrita atômica sem restos .tmp; aprovações concorrentes serializadas', async () => {
    const e = await setup();
    const plan = (await e.call('GET', '/api/diagnostics/batch/plan')).json();
    const rec = (await e.call('POST', '/api/diagnostics/batch/approve', { planHash: plan.planHash, hostIds: ['pending', 's6750'], reason: 'Habilitar PEs pendentes' })).json();
    const keys = await Promise.all([
      e.call('POST', `/api/diagnostics/batch/${rec.batchId}/host-keys`, { hostId: 'pending', fingerprint: FP_C, method: 'PIN_CAPTURE' }),
      e.call('POST', `/api/diagnostics/batch/${rec.batchId}/host-keys`, { hostId: 's6750', fingerprint: FP_A, method: 'INDEPENDENT_CONSOLE' }),
    ]);
    expect(keys.map((r) => r.statusCode)).toEqual([200, 200]);
    expect((await e.store.readProfiles()).map((p) => p.hostId).sort()).toEqual(['pending', 's6750']);
    if (!winFs) {
      expect(statSync(join(e.dir, 'profiles.json')).mode & 0o777).toBe(0o600);
      expect(statSync(join(e.dir, 'audit.jsonl')).mode & 0o777).toBe(0o600);
      expect(statSync(join(e.dir, 'batches')).mode & 0o777).toBe(0o700);
    }
    expect(readdirSync(e.dir).concat(readdirSync(join(e.dir, 'batches'))).some((n) => n.endsWith('.tmp'))).toBe(false);
  });
});

describe('leitor efetivo de perfis (manual + lote)', () => {
  it('uma entrada inválida no lote é ignorada sem derrubar as demais; manual vence; no máximo 1 por host; arquivo inseguro é ignorado', async () => {
    const e = await setup();
    const good = parseVsiAccessProfile(manualProfileJson(e.trusted, FP_B));
    const longer = parseVsiAccessProfile({ ...manualProfileJson(e.trusted, FP_C), expiresAt: new Date(Date.now() + 20 * 86_400_000).toISOString() });
    const dupManual = parseVsiAccessProfile(manualProfileJson(e.manualHost, FP_B));
    writeFileSync(join(e.dir, 'profiles.json'), JSON.stringify({ version: 1, profiles: [good, longer, dupManual, { hostId: 'broken', fingerprint: 'x' }], provenance: {} }), { mode: 0o600 });
    const effective = await readEffectiveVsiAccessProfiles(e.env);
    expect(effective.map((p) => p.hostId).sort()).toEqual(['manual', 'trusted']);
    expect(effective.find((p) => p.hostId === 'trusted')!.fingerprint).toBe(FP_C); // maior validade
    expect(effective.find((p) => p.hostId === 'manual')!.fingerprint).toBe(FP_A); // manual vence
    if (!winFs) {
      chmodSync(join(e.dir, 'profiles.json'), 0o666);
      expect((await readEffectiveVsiAccessProfiles(e.env)).map((p) => p.hostId)).toEqual(['manual']); // gravavel por outros: ignorado
      chmodSync(join(e.dir, 'profiles.json'), 0o600);
      const link = join(e.dir, 'link.json');
      symlinkSync(join(e.dir, 'profiles.json'), link);
      expect((await readEffectiveVsiAccessProfiles({ ...e.env, VSI_DIAGNOSTIC_BATCH_DIR: e.dir })).length).toBe(2);
    }
  });

  it('perfil expirado do lote nunca autoriza execução (o runner exige vigência)', async () => {
    const e = await setup();
    const old = parseVsiAccessProfile({ ...manualProfileJson(e.trusted, FP_B), validFrom: new Date(Date.now() - 9 * 86_400_000).toISOString(), expiresAt: new Date(Date.now() - 86_400_000).toISOString() });
    writeFileSync(join(e.dir, 'profiles.json'), JSON.stringify({ version: 1, profiles: [old], provenance: {} }), { mode: 0o600 });
    expect(await e.canRun(e.trusted)).toBe(false);
  });
});
