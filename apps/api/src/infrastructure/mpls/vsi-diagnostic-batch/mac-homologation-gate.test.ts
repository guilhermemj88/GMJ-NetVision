import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { MAC_HOMOLOGATED_RELEASES, macSyntaxFor } from '../vsi-diagnostic-mac';
import { HUMAN_BATCH_BASE_OPERATIONS, HUMAN_BATCH_OPERATIONS } from './eligibility';
import { buildBatchPlan, type PlanInput } from './plan';
import { VsiDiagnosticBatchStore } from './store';
import { SYS_S6730_R21, SYS_S6730_R22, SYS_S6750, mkHost, okFacts } from './test-support';

/** MAC é autorização própria: release sem captura real só recebe quando o equipamento é nomeado. Tudo local. */
const hosts = [
  mkHost('r22', { ip: '10.0.0.1', name: 'PE-R22' }),
  mkHost('r22b', { ip: '10.0.0.2', name: 'PE-R22B' }),
  mkHost('r21', { ip: '10.0.0.3', name: 'PE-R21' }),
  mkHost('yun', { ip: '10.0.0.4', name: 'PE-YUN', model: 'S6750' }),
];
const SYS: Record<string, string> = { r22: SYS_S6730_R22, r22b: SYS_S6730_R22, r21: SYS_S6730_R21, yun: SYS_S6750 };
const DAY = 86_400_000;

async function env() {
  const store = new VsiDiagnosticBatchStore(mkdtempSync(join(tmpdir(), 'vsi-mac-gate-')));
  const plan = async (over: Partial<PlanInput> = {}) =>
    buildBatchPlan({
      hosts,
      facts: (id) => okFacts(SYS[id]!),
      ctx: { denied: new Set(), now: Date.now() },
      manualProfiles: [],
      batchProfiles: await store.readProfiles(),
      trustedKeys: [],
      hostKeyPolicy: 'TOFU',
      knownHostKeys: await store.readKnownHostKeys(),
      ttlDays: 7,
      ...over,
    });
  const approve = async (p: Awaited<ReturnType<typeof plan>>, hostIds: string[]) =>
    store.approve({ plan: p, planHash: p.planHash, hostIds, approvedBy: 'admin', reason: 'Teste da trava de MAC', now: Date.parse(p.generatedAt) });
  const withMac = async () =>
    (await store.readProfiles()).filter((p) => p.operations.includes('MAC')).map((p) => p.hostId).sort();
  return { store, plan, approve, withMac };
}
const macOf = (p: ReturnType<typeof buildBatchPlan>) =>
  Object.fromEntries(p.items.map((i) => [i.hostId, i.draft?.operations.includes('MAC') ?? false]));

describe('trava de MAC por release homologada', () => {
  it('o catálogo é o mesmo que classifica a sintaxe do comando', () => {
    expect(MAC_HOMOLOGATED_RELEASES).toEqual({ VRP_V200: ['V200R021C00SPC100'], YUNSHAN_V600: ['V600R024C00SPC500'] });
    // formato do `display version`
    const version = (release: string) => `VRP (R) software, Version 5.170 (S6730 ${release})`;
    expect(macSyntaxFor(version('V200R022C00SPC500')).status).toBe('CANDIDATE');
    expect(macSyntaxFor(version('V200R021C00SPC100')).status).toBe('HOMOLOGATED');
    expect(macSyntaxFor('Huawei YunShan OS Version 1.24.0.1 (S6700 V600R024C00SPC500)').status).toBe('HOMOLOGATED');
  });

  it('diagnóstico VSI sem pedido nunca concede MAC', async () => {
    const e = await env();
    const p = await e.plan();
    expect(p.items.every((i) => i.draft!.operations.length === HUMAN_BATCH_BASE_OPERATIONS.length)).toBe(true);
    await e.approve(p, hosts.map((h) => h.id));
    expect(await e.withMac()).toEqual([]);
  });

  it('includeMac em lote alcança somente releases homologadas e explica a exclusão', async () => {
    const e = await env();
    const p = await e.plan({ includeMac: true });
    expect(macOf(p)).toEqual({ r22: false, r22b: false, r21: true, yun: true });
    const r22 = p.items.find((i) => i.hostId === 'r22')!;
    expect(r22.mac).toMatchObject({ included: false, releaseHomologated: false, basis: null });
    expect(r22.mac!.note).toContain('V200R022C00SPC500');
    await e.approve(p, hosts.map((h) => h.id));
    expect(await e.withMac()).toEqual(['r21', 'yun']);
  });

  it('nomeação concede a UM equipamento, muda o hash e não é carregada para a próxima aprovação', async () => {
    const e = await env();
    const base = await e.plan({ ttlDays: 1 });
    const named = await e.plan({ ttlDays: 1, macHomologationHostId: 'r22' });
    expect(named.planHash).not.toBe(base.planHash);
    expect(macOf(named)).toEqual({ r22: true, r22b: false, r21: false, yun: false });
    expect(named.items.find((i) => i.hostId === 'r22')!.mac).toMatchObject({ basis: 'HOMOLOGATION', releaseHomologated: false });
    await expect(e.approve({ ...base }, ['r22'])).resolves.toBeDefined();
    const again = await e.plan({ ttlDays: 1, macHomologationHostId: 'r22' });
    await e.approve(again, ['r22']);
    expect(await e.withMac()).toEqual(['r22']);
    // sem nomear de novo, aprovar o item remove a MAC e o plano avisa antes
    const next = await e.plan();
    const item = next.items.find((i) => i.hostId === 'r22')!;
    expect(item.action).toBe('UPDATE');
    expect(item.mac!.note).toContain('REMOVE a MAC');
    expect(item.draft!.operations).toEqual([...HUMAN_BATCH_BASE_OPERATIONS]);
    expect(await e.withMac()).toEqual(['r22']); // planejar não altera perfis
    await e.approve(next, ['r22']);
    expect(await e.withMac()).toEqual([]);
  });

  it('renovação preserva a MAC explicitamente aprovada em release homologada, só com nova aprovação', async () => {
    const e = await env();
    await e.approve(await e.plan({ includeMac: true }), hosts.map((h) => h.id));
    const before = JSON.stringify(await e.store.readProfiles());
    const later = Date.now() + 8 * DAY;
    const renew = await e.plan({ ctx: { denied: new Set(), now: later } });
    expect(renew.includeMac).toBe(false);
    expect(renew.items.map((i) => [i.hostId, i.action]).sort()).toEqual(hosts.map((h) => [h.id, 'RENEW']).sort());
    expect(macOf(renew)).toEqual({ r22: false, r22b: false, r21: true, yun: true });
    expect(renew.items.find((i) => i.hostId === 'yun')!.mac).toMatchObject({ basis: 'PRESERVED' });
    expect(renew.items.find((i) => i.hostId === 'yun')!.draft!.operations).toEqual([...HUMAN_BATCH_OPERATIONS]);
    // nada é renovado sozinho: o perfil continua igual (e expirado) até a aprovação
    expect(JSON.stringify(await e.store.readProfiles())).toBe(before);
    expect((await e.store.readProfiles()).every((p) => Date.parse(p.expiresAt) < later)).toBe(true);
  });
});
