import { mkdtempSync, readFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { HUMAN_BATCH_OPERATIONS } from './eligibility';
import { buildBatchPlan, type BatchPlan } from './plan';
import { VsiDiagnosticBatchStore } from './store';
import { FP_A, SYS_S6730_R21, SYS_S6750, mkHost, okFacts } from './test-support';

/**
 * Inclusão da operação MAC nos perfis do LOTE: como atualizar o lote já aprovado SEM perder histórico, chave TOFU nem auditoria.
 * Tudo local (diretório temporário); nenhum perfil real é tocado.
 */
const LEGACY_SIX = ['VERSION', 'LSR', 'LOOPBACKS', 'VSI', 'INTERFACE', 'PING'];
const tmp = () => mkdtempSync(join(tmpdir(), 'vsi-batch-mac-'));
const hosts = [
  mkHost('a', { ip: '10.0.0.1', name: 'PE-A' }),
  mkHost('b', { ip: '10.0.0.2', name: 'PE-B', model: 'S6750' }),
];
// Releases com MAC homologado: o bloqueio das nao homologadas e coberto em mac-homologation-gate.test.ts.
const facts = (id: string) => okFacts(id === 'b' ? SYS_S6750 : SYS_S6730_R21);
const planOf = (store: { profiles: unknown[]; known: unknown[] }, includeMac = true): BatchPlan =>
  buildBatchPlan({
    includeMac,
    hosts,
    facts,
    ctx: { denied: new Set(), now: Date.now() },
    manualProfiles: [],
    batchProfiles: store.profiles as never,
    trustedKeys: [],
    hostKeyPolicy: 'TOFU',
    knownHostKeys: store.known as never,
    ttlDays: 7,
  });

/** Estado ANTERIOR (o lote hoje aprovado): perfis TOFU de 6 operações, aprovados pelo mesmo caminho de produção. */
async function approvedLegacyBatch() {
  const dir = tmp();
  const store = new VsiDiagnosticBatchStore(dir);
  const plan = planOf({ profiles: [], known: [] });
  for (const item of plan.items) item.draft!.operations = [...LEGACY_SIX] as never; // lote antigo, sem MAC
  const record = await store.approve({
    plan,
    planHash: plan.planHash,
    hostIds: ['a', 'b'],
    approvedBy: 'admin',
    reason: 'Lote TOFU legado de teste unitario',
  });
  return { dir, store, record };
}

describe('operação MAC nos perfis do lote', () => {
  it('é a 7ª operação, somente leitura, dentro do limite de 8 do perfil; as 6 primeiras seguem idênticas', () => {
    expect([...HUMAN_BATCH_OPERATIONS]).toEqual([...LEGACY_SIX, 'MAC']);
    expect(HUMAN_BATCH_OPERATIONS.length).toBeLessThanOrEqual(8);
    expect(HUMAN_BATCH_OPERATIONS).not.toContain('TRACE');
  });

  it('GRANT novo já nasce com MAC; perfil vigente de 6 operações vira UPDATE (nunca KEEP silencioso) e o plano muda de hash', async () => {
    const fresh = planOf({ profiles: [], known: [] });
    expect(fresh.items.map((i) => [i.action, i.draft!.operations.includes('MAC')])).toEqual([
      ['GRANT', true],
      ['GRANT', true],
    ]);
    const { store } = await approvedLegacyBatch();
    const legacyPlan = planOf({ profiles: await store.readProfiles(), known: await store.readKnownHostKeys() });
    expect(legacyPlan.summary.byAction).toEqual({ UPDATE: 2 });
    for (const item of legacyPlan.items) {
      expect(item.actionable).toBe(true);
      expect(item.activation).toBe('ACTIVE_ON_APPROVAL');
      expect(item.diff).toEqual([{ field: 'operations', from: [...LEGACY_SIX].sort(), to: [...HUMAN_BATCH_OPERATIONS].sort() }]);
      expect(item.note).toContain('NOVA aprovação');
      expect(item.note).toContain('chave TOFU');
    }
    expect(legacyPlan.planHash).not.toBe(fresh.planHash);
  });

  it('o perfil já com MAC fica KEEP (a atualização é idempotente) e a ordem das operações não gera diferença', async () => {
    const dir = tmp();
    const store = new VsiDiagnosticBatchStore(dir);
    const plan = planOf({ profiles: [], known: [] });
    for (const item of plan.items) item.draft!.operations = ['MAC', ...LEGACY_SIX] as never; // ordem diferente
    await store.approve({ plan, planHash: plan.planHash, hostIds: ['a', 'b'], approvedBy: 'admin', reason: 'Lote com MAC fora de ordem' });
    const again = planOf({ profiles: await store.readProfiles(), known: await store.readKnownHostKeys() });
    expect(again.summary.byAction).toEqual({ KEEP: 2 });
  });

  it('atualizar o lote: aprova UM novo plano UPDATE e preserva histórico, chave TOFU aprendida e trilha de auditoria', async () => {
    const { dir, store, record: first } = await approvedLegacyBatch();
    // chave TOFU do PE A aprendida na 1ª conexão autorizada (antes da atualização)
    const idA = { hostId: 'a', endpoint: '10.0.0.1', port: 22 };
    expect(await store.verifyOrRecord({ ...idA, fingerprint: FP_A, algorithm: 'ssh-rsa' })).toBe('RECORDED');
    const keysBefore = await store.readKnownHostKeys();
    const batchFileBefore = readFileSync(join(dir, 'batches', `${first.batchId}.json`), 'utf8');
    const auditBefore = await store.auditTrail();

    const plan = planOf({ profiles: await store.readProfiles(), known: keysBefore });
    expect(plan.items.find((i) => i.hostId === 'a')!.hostKey).toMatchObject({ state: 'TOFU' });
    const second = await store.approve({
      plan,
      planHash: plan.planHash,
      hostIds: ['a', 'b'],
      approvedBy: 'admin',
      reason: 'Acrescenta a operação MAC aos perfis do lote',
    });

    // 1) perfis efetivos: MAC presente, ainda TOFU, sem chave fixada, mesmas credenciais/endpoint
    const profiles = await store.readProfiles();
    expect(profiles).toHaveLength(2);
    for (const p of profiles) {
      expect(p.operations).toEqual([...HUMAN_BATCH_OPERATIONS]);
      expect(p.hostKeyPolicy).toBe('TOFU');
      expect(p.fingerprint).toBeUndefined();
    }
    // 2) histórico: o registro do lote anterior continua intacto e o novo guarda o perfil substituído
    expect(readFileSync(join(dir, 'batches', `${first.batchId}.json`), 'utf8')).toBe(batchFileBefore);
    expect(readdirSync(join(dir, 'batches')).filter((n) => n.endsWith('.json'))).toHaveLength(2);
    const replaced = second.hosts.find((h) => h.hostId === 'a')!.replaced!;
    expect(replaced.operations).toEqual(LEGACY_SIX);
    expect(second.hosts.map((h) => [h.action, h.state])).toEqual([
      ['UPDATE', 'ACTIVE'],
      ['UPDATE', 'ACTIVE'],
    ]);
    // 3) chave TOFU preservada (mesma impressão, mesma 1ª observação) e continua exigindo correspondência exata
    expect(await store.readKnownHostKeys()).toEqual(keysBefore);
    expect(await store.verifyOrRecord({ ...idA, fingerprint: FP_A, algorithm: 'ssh-rsa' })).toBe('MATCH');
    // 4) auditoria: cadeia íntegra, eventos anteriores preservados e o novo evento registrado
    expect(await store.verifyAuditChain()).toBe(true);
    const auditAfter = await store.auditTrail();
    expect(auditAfter.slice(0, auditBefore.length)).toEqual(auditBefore);
    expect(auditAfter.filter((e) => e.action === 'BATCH_APPROVED')).toHaveLength(2);
    // 5) nada de reverter: o lote antigo NÃO foi marcado como revertido
    expect((await store.get(first.batchId)).status).toBe('APPROVED');
  });

  it('um só equipamento: aprovar o UPDATE de um host dá MAC somente a ele, e reverter devolve o perfil de 6 operações', async () => {
    const { store } = await approvedLegacyBatch();
    const byHost = async () => new Map((await store.readProfiles()).map((p) => [p.hostId, p]));
    const before = await byHost();
    const plan = planOf({ profiles: [...before.values()], known: [] });
    const record = await store.approve({
      plan,
      planHash: plan.planHash,
      hostIds: ['b'],
      approvedBy: 'admin',
      reason: 'Homologação do MAC em um único equipamento',
    });
    const during = await byHost();
    expect(during.get('b')!.operations).toContain('MAC');
    expect(during.get('a')).toEqual(before.get('a'));
    await store.revert({ batchId: record.batchId, revertedBy: 'admin', reason: 'Fim da homologação de um equipamento' });
    expect(await byHost()).toEqual(before);
  });

  it('renovação sem pedir MAC: perfil de 6 operações expirado vira RENEW com as MESMAS 6 operações', async () => {
    const { store } = await approvedLegacyBatch();
    const profiles = await store.readProfiles();
    const input = {
      hosts,
      facts,
      ctx: { denied: new Set(), now: Date.parse(profiles[0]!.expiresAt) + 1000 },
      manualProfiles: [],
      batchProfiles: profiles,
      trustedKeys: [],
      hostKeyPolicy: 'TOFU',
      knownHostKeys: [],
      ttlDays: 7,
    } satisfies Parameters<typeof buildBatchPlan>[0];
    const afterExpiry = buildBatchPlan(input);
    expect(afterExpiry.includeMac).toBe(false);
    expect(afterExpiry.summary.byAction).toEqual({ RENEW: 2 });
    expect(afterExpiry.items.map((i) => [i.diff, i.draft!.operations])).toEqual([
      [[], LEGACY_SIX],
      [[], LEGACY_SIX],
    ]);
    // MAC só com pedido explícito, e o hash revisado de um modo não aprova o outro
    const withMac = buildBatchPlan({ ...input, includeMac: true });
    expect(withMac.summary.byAction).toEqual({ UPDATE: 2 });
    expect(withMac.planHash).not.toBe(afterExpiry.planHash);
    await expect(
      store.approve({ plan: afterExpiry, planHash: withMac.planHash, hostIds: ['a'], approvedBy: 'admin', reason: 'Hash do plano com MAC no plano sem MAC' }),
    ).rejects.toMatchObject({ code: 'PLAN_STALE' });
    // aprovar a renovação grava 6 operações: ninguém ganha MAC
    await store.approve({ plan: afterExpiry, planHash: afterExpiry.planHash, hostIds: ['a', 'b'], approvedBy: 'admin', reason: 'Renovação do lote sem ampliar permissões', now: input.ctx.now });
    expect((await store.readProfiles()).map((p) => [...p.operations])).toEqual([LEGACY_SIX, LEGACY_SIX]);
  });

  it('padrão (sem pedido): concessão nova nasce sem MAC, perfil vigente de 6 fica KEEP e quem já tem MAC a mantém', async () => {
    const fresh = planOf({ profiles: [], known: [] }, false);
    expect(fresh.items.map((i) => [i.action, i.draft!.operations])).toEqual([
      ['GRANT', LEGACY_SIX],
      ['GRANT', LEGACY_SIX],
    ]);
    const { store } = await approvedLegacyBatch();
    expect(planOf({ profiles: await store.readProfiles(), known: [] }, false).summary.byAction).toEqual({ KEEP: 2 });
    const one = planOf({ profiles: await store.readProfiles(), known: [] }, true);
    await store.approve({ plan: one, planHash: one.planHash, hostIds: ['b'], approvedBy: 'admin', reason: 'MAC explicitamente em um equipamento' });
    const after = await store.readProfiles();
    expect(planOf({ profiles: after, known: [] }, false).summary.byAction).toEqual({ KEEP: 2 });
    const expiring = buildBatchPlan({ hosts, facts, ctx: { denied: new Set(), now: Date.parse(after[0]!.expiresAt) + 1000 }, manualProfiles: [], batchProfiles: after, trustedKeys: [], hostKeyPolicy: 'TOFU', knownHostKeys: [], ttlDays: 7 });
    expect(Object.fromEntries(expiring.items.map((i) => [i.hostId, i.draft!.operations.includes('MAC')]))).toEqual({ a: false, b: true });
  });

  it('antes da nova aprovação nada muda: planejar não escreve perfis (a permissão nunca é ampliada automaticamente)', async () => {
    const { dir, store } = await approvedLegacyBatch();
    const before = readFileSync(join(dir, 'profiles.json'), 'utf8');
    planOf({ profiles: await store.readProfiles(), known: await store.readKnownHostKeys() });
    expect(readFileSync(join(dir, 'profiles.json'), 'utf8')).toBe(before);
    expect((await store.readProfiles()).every((p) => !p.operations.includes('MAC' as never))).toBe(true);
  });
});
