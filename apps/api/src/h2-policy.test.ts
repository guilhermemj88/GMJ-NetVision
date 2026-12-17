import { describe, expect, it } from 'vitest';
import type { HostRecord } from '@gmj/shared';
import { vsiMcpProfileSchema } from './infrastructure/mpls/vsi-mcp/access-profile';
import { assessAll, assessCoverage, coveragePolicySchema, type CoverageContext } from './infrastructure/mpls/vsi-mcp/coverage-policy';
import { F1A_HOST_ID, H2_HOST_ID, H2_PIN, H2_WINDOW_MS, assertH2Policy, buildH2Policy, renderH2ExplicitProfile } from '../../../tools/vsi-mcp-coverage/h2-policy';

// Dados SINTETICOS que espelham a frota (sem enderecos/usuarios reais).
const FROM = Date.parse('2026-11-25T12:00:00.000Z');
const ISO = (ms: number) => new Date(ms).toISOString();
const S6750 = 'Huawei YunShan OS  Version 1.24.0.1 (S6700 V600R024C00SPC500)  Copyright (C) 2021-2024 Huawei Technologies Co., Ltd.  HUAWEI CloudEngine S6750-H';
const S6730 = 'S6730-H24X6C  Huawei Versatile Routing Platform Software VRP (R) software,Version 5.170 (S6730 V200R022C00SPC500) Copyright (C) 2007 Huawei Technologies Co., Ltd.';
const NE8000 = 'Huawei Versatile Routing Platform Software VRP (R) software, Version 8.220 (NetEngine 8000 V800R022C00SPC600) Copyright (C) 2012-2022 Huawei Technologies Co., Ltd.';

const H = (id: string, over: Record<string, unknown> = {}): HostRecord =>
  ({
    id, name: `NOME-${id.slice(5, 13)}`, vendor: 'Huawei', model: null, deviceType: 'switch', sshEnabled: true, bgpMonitoringEnabled: false, detectedHostname: null,
    sourceHealth: { SSH: { state: 'CONNECTED', lastSuccess: ISO(FROM - 3_600_000), lastFailure: null, lastErrorSafe: null } },
    ssh: { host: '10.9.8.7', port: 2222, username: 'usr-sint', contextCommand: null, credentialConfigured: true }, ...over,
  }) as unknown as HostRecord;

const fleet = {
  h2: H(H2_HOST_ID),
  spo6750: H('host-55412909-c6fb-428a-b15b-8cbd95e60827'),
  spo6730: H('host-a28518f8-7ad8-4b74-95b8-69fdcd292da6'),
  mqt: H('host-03936cbb-85a0-4ab8-9ec9-97424d3cd9f4'),
  pilot: H('host-fd85f870-8f1c-4ff8-9b3c-e8077b10cf3c'),
  f1a: H(F1A_HOST_ID, { deviceType: 'router', bgpMonitoringEnabled: true }),
};
const sys: Record<string, string> = { [fleet.h2.id]: S6750, [fleet.spo6750.id]: S6750, [fleet.spo6730.id]: S6730, [fleet.mqt.id]: S6730.replace('V200R022C00SPC500', 'V200R020C10SPC500'), [fleet.pilot.id]: S6730, [fleet.f1a.id]: NE8000 };
const facts = (id: string) => ({ platform: { sysName: null, sysDescr: sys[id]! }, vsiSupported: true, autoMitigation: false });
const ctx = (now: number, over: Partial<CoverageContext> = {}): CoverageContext => ({ policy: buildH2Policy({ validFrom: ISO(FROM) }), denied: new Set([F1A_HOST_ID]), explicitProfiles: [], now, ...over });

describe('politica H2 (S6750, list_vsi, 7 dias)', () => {
  it('conteudo exato: 1 host, 1 pin (o historico aceito), 7 dias, so VSI_LIST por concessao, F1A critica, nada como standard', () => {
    const p = buildH2Policy({ validFrom: ISO(FROM) });
    expect(coveragePolicySchema.safeParse(p).success).toBe(true);
    expect(Date.parse(p.expiresAt) - Date.parse(p.validFrom)).toBe(H2_WINDOW_MS);
    expect(p.scope).toEqual({ mode: 'ALLOWLIST', hostIds: [H2_HOST_ID] });
    expect(p.hostKeyPins).toEqual({ [H2_HOST_ID]: H2_PIN });
    expect(p.homologation).toEqual([{ hostId: H2_HOST_ID, operations: ['VSI_LIST'], vlans: [] }]);
    expect(Object.keys(p.families)).toEqual(['S6750_YUNSHAN_V600']);
    expect(p.families.S6750_YUNSHAN_V600).toMatchObject({ allowedReleases: ['V600R024C00SPC500'], operations: ['VERSION'] });
    expect(p.criticality).toEqual({ critical: [F1A_HOST_ID], standard: [] });
  });

  it('o gerador falha fechado: invariantes violadas (2 hosts, outra janela, mais operacoes, F1A fora da lista critica) sao rejeitadas', () => {
    const base = buildH2Policy({ validFrom: ISO(FROM) });
    const bad = (mut: (p: typeof base) => void) => {
      const c = JSON.parse(JSON.stringify(base)) as typeof base;
      mut(c);
      expect(() => assertH2Policy(c)).toThrow('POLITICA_H2_INVALIDA');
    };
    bad((p) => void (p.expiresAt = ISO(Date.parse(p.validFrom) + 8 * 86_400_000)));
    bad((p) => void (p.expiresAt = ISO(Date.parse(p.validFrom) + 6 * 86_400_000)));
    bad((p) => void (p.scope = { mode: 'ALLOWLIST', hostIds: [H2_HOST_ID, fleet.spo6750.id] }));
    bad((p) => void (p.scope = { mode: 'ALL_ELIGIBLE' }));
    bad((p) => void (p.hostKeyPins[fleet.spo6750.id] = `SHA256:${'Z'.repeat(43)}`));
    bad((p) => void (p.homologation[0]!.operations = ['VSI_LIST', 'VLAN_INFO']));
    bad((p) => void (p.families.S6750_YUNSHAN_V600!.operations = ['VERSION', 'VSI_VERBOSE']));
    bad((p) => void (p.criticality.critical = []));
    bad((p) => void (p.criticality.standard = [F1A_HOST_ID]));
    expect(() => buildH2Policy({ validFrom: 'ontem' })).toThrow();
  });

  it('perfil derivado do host da H2 = exatamente VERSION + VSI_LIST, release R024 validada, pin da politica; nenhum outro host ganha perfil', () => {
    const now = FROM + 3_600_000;
    const out = Object.fromEntries(assessAll(Object.values(fleet), (id) => facts(id), ctx(now)).map((a) => [a.hostId, `${a.status}/${a.reason}`]));
    expect(out[H2_HOST_ID]).toBe('ELIGIBLE/DERIVED_PROFILE');
    expect(out[fleet.spo6750.id]).toBe('NOT_ENROLLED/NOT_IN_ALLOWLIST');
    // as familias S6730 nem estao habilitadas nesta politica (barreira ainda antes da allowlist)
    expect(out[fleet.spo6730.id]).toBe('NOT_ENROLLED/FAMILY_NOT_ENABLED');
    expect(out[fleet.mqt.id]).toBe('NOT_ENROLLED/FAMILY_NOT_ENABLED');
    expect(out[fleet.pilot.id]).toBe('NOT_ENROLLED/FAMILY_NOT_ENABLED');
    expect(out[fleet.f1a.id]).toBe('BLOCKED/HOST_DENIED');
    const p = assessCoverage(fleet.h2, facts(H2_HOST_ID), ctx(now)).profile!;
    expect(vsiMcpProfileSchema.safeParse(p).success).toBe(true);
    expect(p).toMatchObject({ operations: ['VERSION', 'VSI_LIST'], fingerprint: H2_PIN, family: 'S6750_YUNSHAN_V600', maxInterfaces: 1, vlans: [] });
  });

  it('janela de 7 dias: elegivel ate o ultimo instante; expira exatamente em validFrom+7d (rollback automatico por expiracao); antes de validFrom nada', () => {
    const exp = FROM + H2_WINDOW_MS;
    // a prova de SSH e renovada pela plataforma continuamente: em cada instante o host tem sucesso recente
    const at = (t: number) => assessCoverage(H(H2_HOST_ID, { sourceHealth: { SSH: { state: 'CONNECTED', lastSuccess: ISO(t - 60_000), lastFailure: null, lastErrorSafe: null } } }), facts(H2_HOST_ID), ctx(t));
    expect(at(FROM).status).toBe('ELIGIBLE');
    expect(at(exp - 1).status).toBe('ELIGIBLE');
    expect(at(exp)).toMatchObject({ reason: 'COVERAGE_EXPIRED', profile: null });
    expect(at(FROM - 1)).toMatchObject({ reason: 'COVERAGE_EXPIRED', profile: null });
  });

  it('a F1A segue bloqueada mesmo se alguem a incluir na politica; o piloto (perfil explicito) nao e afetado', () => {
    const hacked = JSON.parse(JSON.stringify(buildH2Policy({ validFrom: ISO(FROM) })));
    hacked.scope.hostIds.push(F1A_HOST_ID);
    hacked.hostKeyPins[F1A_HOST_ID] = H2_PIN;
    const pol = coveragePolicySchema.parse(hacked);
    expect(assessCoverage(fleet.f1a, facts(F1A_HOST_ID), ctx(FROM + 1000, { policy: pol }))).toMatchObject({ status: 'BLOCKED', reason: 'HOST_DENIED', profile: null });
    const explicit = vsiMcpProfileSchema.parse({
      hostId: fleet.pilot.id, endpoint: '10.9.8.7', port: 2222, username: 'usr-sint', context: null, fingerprint: `SHA256:${'P'.repeat(43)}`, initialPrompt: '<PILOTO>', expectedPrompt: '<PILOTO>',
      vendor: 'HUAWEI', family: 'S6730_V200', disablePagingTemporary: true, validFrom: ISO(FROM - 86_400_000), expiresAt: ISO(FROM + 86_400_000), operations: ['VERSION', 'VSI_VERBOSE'],
    });
    const a = assessCoverage(fleet.pilot, facts(fleet.pilot.id), ctx(FROM + 1000, { explicitProfiles: [explicit] }));
    expect(a).toMatchObject({ reason: 'EXPLICIT_PROFILE', profile: explicit });
  });

  it('sem os pre-requisitos o host da H2 nao deriva perfil: SSH nao comprovado, release diferente, BGP, AUTO desconhecido', () => {
    const now = FROM + 1000;
    expect(assessCoverage(H(H2_HOST_ID, { sourceHealth: { SSH: { state: 'FAILED', lastSuccess: null, lastFailure: ISO(now), lastErrorSafe: 'x' } } }), facts(H2_HOST_ID), ctx(now))).toMatchObject({ reason: 'SSH_NOT_PROVEN', profile: null });
    const newer = { ...facts(H2_HOST_ID), platform: { sysName: null, sysDescr: S6750.replace('V600R024C00SPC500', 'V600R025C00SPC100') } };
    expect(assessCoverage(fleet.h2, newer, ctx(now))).toMatchObject({ reason: 'RELEASE_NOT_VALIDATED', profile: null });
    expect(assessCoverage(H(H2_HOST_ID, { bgpMonitoringEnabled: true }), facts(H2_HOST_ID), ctx(now))).toMatchObject({ reason: 'CRITICALITY_UNCLASSIFIED', profile: null });
    expect(assessCoverage(fleet.h2, { ...facts(H2_HOST_ID), autoMitigation: null }, ctx(now))).toMatchObject({ reason: 'CRITICALITY_UNCLASSIFIED', profile: null });
    expect(assessCoverage(fleet.h2, { ...facts(H2_HOST_ID), autoMitigation: true }, ctx(now))).toMatchObject({ status: 'BLOCKED', reason: 'CRITICAL_HOST' });
  });
});

describe('H2 sem deploy: perfil explicito temporario renderizado da MESMA derivacao', () => {
  const inv = { name: 'BHE-VTA-S6750-MPLS-01', endpoint: '10.9.8.7', port: 2222, username: 'usr-sint', sysName: 'BHE-VTA-S6750-MPLS-01', sysDescr: S6750 };
  it('e IDENTICO ao perfil derivado pela politica H2 e valido no esquema (VERSION + VSI_LIST, 7 dias, pin aceito)', () => {
    const explicit = renderH2ExplicitProfile(inv, ISO(FROM));
    const derived = assessCoverage(H(H2_HOST_ID, { name: inv.name, detectedHostname: inv.sysName, deviceType: 'core', ssh: { host: inv.endpoint, port: inv.port, username: inv.username, contextCommand: null, credentialConfigured: true } }), facts(H2_HOST_ID), ctx(FROM + 3_600_000)).profile!;
    expect(explicit).toEqual(derived);
    expect(vsiMcpProfileSchema.safeParse(explicit).success).toBe(true);
    expect(explicit).toMatchObject({ hostId: H2_HOST_ID, operations: ['VERSION', 'VSI_LIST'], fingerprint: H2_PIN, initialPrompt: '<BHE-VTA-S6750-MPLS-01>', expectedPrompt: '<BHE-VTA-S6750-MPLS-01>', context: null, vlans: [] });
    expect(Date.parse(explicit.expiresAt) - Date.parse(explicit.validFrom)).toBe(H2_WINDOW_MS);
  });
  it('falha fechada: release diferente ou prompt impossivel nao geram perfil', () => {
    expect(() => renderH2ExplicitProfile({ ...inv, sysDescr: S6750.replace('V600R024C00SPC500', 'V600R025C00SPC100') }, ISO(FROM))).toThrow('H2_HOST_NAO_ELEGIVEL');
    expect(() => renderH2ExplicitProfile({ ...inv, sysName: 'nome com espaco' }, ISO(FROM))).toThrow('H2_HOST_NAO_ELEGIVEL');
    expect(() => renderH2ExplicitProfile({ ...inv, sysDescr: S6730 }, ISO(FROM))).toThrow('H2_HOST_NAO_ELEGIVEL');
  });
});
