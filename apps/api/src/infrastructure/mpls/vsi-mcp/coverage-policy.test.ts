import Fastify from 'fastify';
import { chmodSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AuthUser, HostRecord, VsiMcpCoverageSummary } from '@gmj/shared';
import { VsiDiagnosticApprovalStore } from '../vsi-diagnostic-approval';
import { VSI_MCP_FAMILIES, VsiMcpProfileError, checkVsiMcpScope, matchVsiMcpProfile, vsiMcpProfileSchema } from './access-profile';
import { VSI_MCP_OPERATIONS, type VsiMcpOperationKind } from './command-policy';
import { COVERAGE_MESSAGES, assessAll, assessCoverage, coveragePolicySchema, effectiveProfiles, readCoveragePolicy, type CoverageContext, type CoveragePolicy } from './coverage-policy';
import { classifyHuaweiVersion, homologatedOperations } from './platform';
import { createVsiMcpProfileSource } from './profile-source';
import { SshCredentialBroker } from './ssh-credential-broker';
import { hostCapability, toolInfos } from './web-policy';
import { registerVsiMcpWebRoutes } from '../../../vsi-mcp-web-routes';

// Somente dados SINTETICOS (a frota espelha a DISTRIBUICAO do inventario real, sem enderecos, usuarios nem credenciais reais).
const NOW = Date.parse('2026-11-24T12:00:00.000Z');
const ISO = (ms: number) => new Date(ms).toISOString();
const FP = (c: string) => `SHA256:${c.repeat(43)}`;

const SYS = {
  S6730_R022: 'S6730-H48X6C  Huawei Versatile Routing Platform Software VRP (R) software,Version 5.170 (S6730 V200R022C00SPC500) Copyright (C) 2007 Huawei Technologies Co., Ltd.',
  S6730_R021: 'S6730-H24X6C  Huawei Versatile Routing Platform Software VRP (R) software,Version 5.170 (S6730 V200R021C00SPC100) Copyright (C) 2007 Huawei Technologies Co., Ltd.',
  S6730_R020: 'S6730-H48X6C  Huawei Versatile Routing Platform Software VRP (R) software,Version 5.170 (S6730 V200R020C10SPC500) Copyright (C) 2007 Huawei Technologies Co., Ltd.',
  S6750: 'Huawei YunShan OS  Version 1.24.0.1 (S6700 V600R024C00SPC500)  Copyright (C) 2021-2024 Huawei Technologies Co., Ltd.  HUAWEI CloudEngine S6750-H',
  S6720: 'S6720S-26Q-EI-24S-AC  Huawei Versatile Routing Platform Software VRP (R) software,Version 5.170 (S6720 V200R019C10SPC500) Copyright (C) 2007 Huawei Technologies Co., Ltd.',
  NE8000: 'Huawei Versatile Routing Platform Software VRP (R) software, Version 8.220 (NetEngine 8000 V800R022C00SPC600) Copyright (C) 2012-2022 Huawei Technologies Co., Ltd.',
  NE40E: 'Huawei Versatile Routing Platform Software VRP (R) software, Version 8.190 (NE40E V800R011C10SPC100) Copyright (C) 2012-2019 Huawei Technologies Co., Ltd.',
  JUNOS: 'Juniper Networks, Inc. JNP204 [MX204] internet router, kernel JUNOS 23.4R2-S7.4, Build date: 2026-01-08 19:32:24 UTC Copyright (c) 1996-2026 Juniper Networks, Inc.',
};

const H = (id: string, over: Record<string, unknown> = {}, ssh: Record<string, unknown> | null = {}): HostRecord =>
  ({
    id,
    name: `NOME-${id}`,
    vendor: null,
    model: null,
    deviceType: 'switch',
    sshEnabled: ssh !== null,
    bgpMonitoringEnabled: false,
    detectedHostname: null,
    sourceHealth: { SSH: { state: 'CONNECTED', lastSuccess: ISO(NOW - 3_600_000), lastFailure: null, lastErrorSafe: null } },
    ssh: ssh === null ? null : { host: '10.1.2.3', port: 2222, username: 'usr-sint', contextCommand: null, credentialConfigured: true, ...ssh },
    ...over,
  }) as unknown as HostRecord;

const policy = (over: Partial<CoveragePolicy> = {}): CoveragePolicy =>
  coveragePolicySchema.parse({
    version: 1,
    validFrom: ISO(NOW - 3_600_000),
    expiresAt: ISO(NOW + 14 * 86_400_000),
    scope: { mode: 'ALLOWLIST', hostIds: ['s6730-ok', 's6750-ok', 's6730-r021', 's6730-nopin', 's6730-novsi', 'ne8000-edge', 's6730-ctx', 's6720', 'olt'] },
    families: {
      S6730_V200: { allowedReleases: ['V200R022C00SPC500'] },
      S6750_YUNSHAN_V600: { allowedReleases: ['V600R024C00SPC500'] },
    },
    hostKeyPins: { 's6730-ok': FP('A'), 's6750-ok': FP('B'), 's6730-r021': FP('C'), 's6730-novsi': FP('D'), 's6730-ctx': FP('E'), 'ne8000-edge': FP('F') },
    ...over,
  });
const ctx = (over: Partial<CoverageContext> = {}): CoverageContext => ({ policy: policy(), denied: new Set(['f1a']), explicitProfiles: [], now: NOW, ...over });
const facts = (sysDescr: string | null, over: Record<string, unknown> = {}) => ({ platform: sysDescr ? { sysName: null, sysDescr } : null, vsiSupported: true, autoMitigation: false, ...over });

describe('frota sintetica (espelha o inventario): cada equipamento recebe status e MOTIVO explicitos', () => {
  const fleet: Array<[string, HostRecord, ReturnType<typeof facts>, string, string]> = [
    ['S6730 R022 habilitada + pin', H('s6730-ok'), facts(SYS.S6730_R022), 'ELIGIBLE', 'DERIVED_PROFILE'],
    ['S6750 habilitada + pin', H('s6750-ok', { vendor: 'Huawei', model: 'S6750-H' }), facts(SYS.S6750), 'ELIGIBLE', 'DERIVED_PROFILE'],
    ['S6730 R021 (release sem captura)', H('s6730-r021'), facts(SYS.S6730_R021), 'NEEDS_VALIDATION', 'RELEASE_NOT_VALIDATED'],
    ['S6730 R020C10 (release sem captura)', H('s6730-r020'), facts(SYS.S6730_R020), 'NEEDS_VALIDATION', 'RELEASE_NOT_VALIDATED'],
    ['S6730 cujo SSH nunca conectou (CONFIGURED)', H('s6730-cfg', { sourceHealth: { SSH: { state: 'CONFIGURED', lastSuccess: null, lastFailure: null, lastErrorSafe: null } } }), facts(SYS.S6730_R022), 'NEEDS_VALIDATION', 'SSH_NOT_PROVEN'],
    ['S6730 com SSH FAILED', H('s6730-fail', { sourceHealth: { SSH: { state: 'FAILED', lastSuccess: ISO(NOW - 9e8), lastFailure: ISO(NOW - 1000), lastErrorSafe: 'SSH transport failed' } } }), facts(SYS.S6730_R022), 'NEEDS_VALIDATION', 'SSH_NOT_PROVEN'],
    ['S6730 CONNECTED mas prova antiga (>7 dias)', H('s6730-velho', { sourceHealth: { SSH: { state: 'CONNECTED', lastSuccess: ISO(NOW - 8 * 86_400_000), lastFailure: null, lastErrorSafe: null } } }), facts(SYS.S6730_R022), 'NEEDS_VALIDATION', 'SSH_NOT_PROVEN'],
    ['S6730 sem registro de saude SSH (fail-closed)', H('s6730-sem-saude', { sourceHealth: undefined }), facts(SYS.S6730_R022), 'NEEDS_VALIDATION', 'SSH_NOT_PROVEN'],
    ['S6730 compativel mas fora da allowlist', H('s6730-fora'), facts(SYS.S6730_R022), 'NOT_ENROLLED', 'NOT_IN_ALLOWLIST'],
    ['S6730 na allowlist sem pin', H('s6730-nopin'), facts(SYS.S6730_R022), 'NOT_ENROLLED', 'HOST_KEY_NOT_PINNED'],
    ['S6730 sem VSI/MPLS', H('s6730-novsi'), facts(SYS.S6730_R022, { vsiSupported: false }), 'NOT_APPLICABLE', 'NO_VSI_SERVICE'],
    ['S6730 sem sysDescr', H('s6730-semsys'), facts(null), 'NEEDS_VALIDATION', 'FAMILY_UNIDENTIFIED'],
    ['S6730 com virtual-system (prompt nao derivavel)', H('s6730-ctx', {}, { contextCommand: 'switch virtual-system X' }), facts(SYS.S6730_R022), 'NEEDS_VALIDATION', 'CONTEXT_NOT_DERIVABLE'],
    ['S6720 (familia Huawei nao suportada)', H('s6720', { vendor: 'Huawei' }), facts(SYS.S6720), 'NOT_SUPPORTED', 'FAMILY_NOT_SUPPORTED'],
    ['OLT MA5800', H('olt', { vendor: 'Huawei', deviceType: 'olt', model: 'MA5800-X15' }), facts(null), 'NOT_SUPPORTED', 'DEVICE_TYPE_NOT_SUPPORTED'],
    ['NE8000 com BGP monitorado SEM classificacao (decisao humana)', H('ne8000-edge', { vendor: 'Huawei', deviceType: 'core', bgpMonitoringEnabled: true }), facts(SYS.NE8000, { vsiSupported: false }), 'NEEDS_VALIDATION', 'CRITICALITY_UNCLASSIFIED'],
    ['F1A (lista de exclusao)', H('f1a', { vendor: 'Huawei', deviceType: 'router', bgpMonitoringEnabled: true }), facts(SYS.NE8000), 'BLOCKED', 'HOST_DENIED'],
    ['MX204 Juniper (cadastro)', H('mx204', { vendor: 'JUNIPER', deviceType: 'router', bgpMonitoringEnabled: true }), facts(SYS.JUNOS), 'NOT_SUPPORTED', 'VENDOR_NOT_SUPPORTED'],
    ['equipamento "generic" cujo sysDescr e Juniper', H('generico-juniper', { deviceType: 'generic' }), facts(SYS.JUNOS), 'NOT_SUPPORTED', 'VENDOR_NOT_SUPPORTED'],
    ['sem SSH habilitado', H('sem-ssh', {}, null), facts(SYS.S6730_R022), 'NOT_CONFIGURED', 'SSH_NOT_ENABLED'],
    ['SSH sem credencial', H('sem-cred', {}, { credentialConfigured: false }), facts(SYS.S6730_R022), 'NOT_CONFIGURED', 'SSH_CREDENTIAL_MISSING'],
    ['endereco SSH nao e IPv4', H('host-nome', {}, { host: 'roteador.exemplo' }), facts(SYS.S6730_R022), 'NOT_CONFIGURED', 'SSH_ENDPOINT_INVALID'],
  ];
  it.each(fleet)('%s', (_n, host, f, status, reason) => {
    const a = assessCoverage(host, f, ctx());
    expect({ status: a.status, reason: a.reason }).toEqual({ status, reason });
    expect(a.profile === null).toBe(status !== 'ELIGIBLE');
    expect(COVERAGE_MESSAGES[a.reason].length).toBeGreaterThan(10);
  });
});

describe('perfil derivado: contrato fechado, sem credencial e so com operacoes HOMOLOGATED', () => {
  it('S6730: endpoint/porta/usuario do INVENTARIO, pin da politica, prompt derivado, operacoes = homologadas; casa com o inventario', () => {
    const host = H('s6730-ok', { detectedHostname: 'PE-SINT-01' });
    const a = assessCoverage(host, facts(SYS.S6730_R022), ctx());
    const p = a.profile!;
    expect(vsiMcpProfileSchema.safeParse(p).success).toBe(true);
    expect(p).toMatchObject({ hostId: 's6730-ok', endpoint: '10.1.2.3', port: 2222, username: 'usr-sint', context: null, fingerprint: FP('A'), initialPrompt: '<PE-SINT-01>', expectedPrompt: '<PE-SINT-01>', family: 'S6730_V200', vendor: 'HUAWEI' });
    expect(p.operations).toEqual(['VERSION', 'VSI_VERBOSE', 'INTERFACE_STATE', 'ETRUNK_BRIEF', 'ETRUNK_INFO', 'ETH_TRUNK_INFO']);
    expect(p.vlans).toEqual([]);
    expect(p.carrierInterfaces).toEqual([]);
    expect(p.eTrunks).toEqual([]);
    expect(JSON.stringify(p)).not.toMatch(/password|senha|secret|token/i);
    expect(matchVsiMcpProfile([p], host, ['VERSION', 'VSI_VERBOSE'], NOW)).toBe(p);
  });

  it('operacoes CANDIDATE pedidas pela politica NUNCA entram no perfil', () => {
    const pol = policy({ families: { S6730_V200: { allowedReleases: ['V200R022C00SPC500'], maxInterfaces: 8, operations: ['VERSION', 'VSI_LIST', 'VSI_MAC', 'INTERFACE_CONFIG', 'VLAN_INFO', 'VSI_VERBOSE'] } } });
    const p = assessCoverage(H('s6730-ok'), facts(SYS.S6730_R022), ctx({ policy: pol })).profile!;
    expect(p.operations).toEqual(['VERSION', 'VSI_VERBOSE']);
  });

  it('a divergencia com o inventario bloqueia (porta alterada depois da derivacao nao "reaproveita" o perfil)', () => {
    const host = H('s6730-ok');
    const p = assessCoverage(host, facts(SYS.S6730_R022), ctx()).profile!;
    const changed = H('s6730-ok', {}, { port: 22 });
    expect(() => matchVsiMcpProfile([p], changed, ['VERSION'], NOW)).toThrow(VsiMcpProfileError);
  });

  it('Juniper: nenhum perfil derivado e, mesmo com perfil forjado, o motor recusa por fabricante', () => {
    const mx = H('mx204', { vendor: 'JUNIPER' });
    const a = assessCoverage(mx, facts(SYS.JUNOS), ctx({ policy: policy({ scope: { mode: 'ALL_ELIGIBLE' } }) }));
    expect(a.profile).toBeNull();
    const forged = vsiMcpProfileSchema.parse({
      hostId: 'mx204', endpoint: '10.1.2.3', port: 2222, username: 'usr-sint', context: null, fingerprint: FP('Z'), initialPrompt: '<X>', expectedPrompt: '<X>',
      vendor: 'HUAWEI', family: 'S6730_V200', disablePagingTemporary: true, validFrom: ISO(NOW - 1000), expiresAt: ISO(NOW + 1e9), operations: ['VERSION'],
    });
    expect(() => matchVsiMcpProfile([forged], mx, ['VERSION'], NOW)).toThrow(/Fabricante nao Huawei/);
  });
});

describe('autorizacao: credencial SSH existir NAO autoriza', () => {
  const s6730 = H('s6730-ok');
  const run = (c: Partial<CoverageContext>) => assessCoverage(s6730, facts(SYS.S6730_R022), ctx(c));
  it('sem politica de cobertura', () => expect(run({ policy: null })).toMatchObject({ status: 'NOT_ENROLLED', reason: 'COVERAGE_NOT_CONFIGURED', profile: null }));
  it('politica expirada ou ainda nao vigente', () => {
    expect(run({ policy: policy({ validFrom: ISO(NOW - 9e8), expiresAt: ISO(NOW - 1000) }) })).toMatchObject({ reason: 'COVERAGE_EXPIRED', profile: null });
    expect(run({ policy: policy({ validFrom: ISO(NOW + 1000), expiresAt: ISO(NOW + 2e8) }) })).toMatchObject({ reason: 'COVERAGE_EXPIRED', profile: null });
  });
  it('familia nao habilitada', () => expect(run({ policy: policy({ families: { S6750_YUNSHAN_V600: { allowedReleases: ['V600R024C00SPC500'], maxInterfaces: 8 } } }) })).toMatchObject({ reason: 'FAMILY_NOT_ENABLED' }));
  it('sem pin de fingerprint (nunca TOFU), inclusive em ALL_ELIGIBLE', () => {
    expect(run({ policy: policy({ hostKeyPins: {} }) })).toMatchObject({ status: 'NOT_ENROLLED', reason: 'HOST_KEY_NOT_PINNED', profile: null });
    expect(run({ policy: policy({ scope: { mode: 'ALL_ELIGIBLE' }, hostKeyPins: { outro: FP('Q') } }) })).toMatchObject({ reason: 'HOST_KEY_NOT_PINNED' });
  });
  it('ALL_ELIGIBLE habilita os que tem pin e release validada, nao os demais', () => {
    const all = policy({ scope: { mode: 'ALL_ELIGIBLE' } });
    expect(assessCoverage(H('s6730-ok'), facts(SYS.S6730_R022), ctx({ policy: all }))).toMatchObject({ status: 'ELIGIBLE' });
    expect(assessCoverage(H('s6730-r021'), facts(SYS.S6730_R021), ctx({ policy: all }))).toMatchObject({ reason: 'RELEASE_NOT_VALIDATED' });
  });
  it('lista de exclusao e soberana (vence perfil explicito e politica)', () => {
    const explicit = vsiMcpProfileSchema.parse({
      hostId: 'f1a', endpoint: '10.9.9.9', port: 2222, username: 'u', context: null, fingerprint: FP('Y'), initialPrompt: '<F>', expectedPrompt: '<F>', vendor: 'HUAWEI',
      family: 'NE8000_V800', disablePagingTemporary: true, validFrom: ISO(NOW - 1000), expiresAt: ISO(NOW + 1e9), operations: ['VERSION'],
    });
    expect(assessCoverage(H('f1a', { vendor: 'Huawei' }), facts(SYS.NE8000), ctx({ explicitProfiles: [explicit] }))).toMatchObject({ status: 'BLOCKED', reason: 'HOST_DENIED', profile: null });
  });
  it('perfil explicito vigente (piloto) continua valendo e vence a derivacao; expirado NAO cai na politica', () => {
    const explicit = vsiMcpProfileSchema.parse({
      hostId: 's6730-ok', endpoint: '10.1.2.3', port: 2222, username: 'usr-sint', context: null, fingerprint: FP('P'), initialPrompt: '<P>', expectedPrompt: '<P>', vendor: 'HUAWEI',
      family: 'S6730_V200', disablePagingTemporary: true, validFrom: ISO(NOW - 1000), expiresAt: ISO(NOW + 1e9), operations: ['VERSION', 'VSI_VERBOSE'],
    });
    expect(run({ explicitProfiles: [explicit] })).toMatchObject({ reason: 'EXPLICIT_PROFILE', profile: explicit });
    // expirado: o arquivo de perfis continua sendo a UNICA fonte do host (nunca substituido por derivado)
    const expired = { ...explicit, expiresAt: ISO(NOW - 10) };
    expect(run({ explicitProfiles: [expired] })).toMatchObject({ status: 'NOT_ENROLLED', reason: 'EXPLICIT_PROFILE_EXPIRED', profile: null });
    expect(effectiveProfiles([explicit], [run({ explicitProfiles: [explicit] })])).toEqual([explicit]);
  });
});

describe('criticidade: BGP monitorado NAO bloqueia sozinho; so classificacao explicita ou AUTO', () => {
  const bgpHost = H('s6730-ok', { bgpMonitoringEnabled: true });
  const crit = (c: { critical?: string[]; standard?: string[] }) => policy({ criticality: { critical: [], standard: [], ...c } });
  const run = (host: HostRecord, over: Partial<CoverageContext> = {}, f: ReturnType<typeof facts> | Record<string, unknown> = facts(SYS.S6730_R022)) => assessCoverage(host, f as never, ctx(over));
  it('roteador BGP comum CLASSIFICADO como standard segue para as demais portas e fica elegivel', () => {
    expect(run(bgpHost, { policy: crit({ standard: ['s6730-ok'] }) })).toMatchObject({ status: 'ELIGIBLE', reason: 'DERIVED_PROFILE' });
  });
  it('BGP monitorado sem classificacao = fail-closed com decisao humana (inclusive sem politica)', () => {
    expect(run(bgpHost)).toMatchObject({ status: 'NEEDS_VALIDATION', reason: 'CRITICALITY_UNCLASSIFIED', profile: null });
    expect(run(bgpHost, { policy: null })).toMatchObject({ status: 'NEEDS_VALIDATION', reason: 'CRITICALITY_UNCLASSIFIED' });
  });
  it('sem BGP monitorado nao precisa de classificacao; critico explicito bloqueia (com ou sem BGP)', () => {
    expect(run(H('s6730-ok'))).toMatchObject({ status: 'ELIGIBLE' });
    expect(run(H('s6730-ok'), { policy: crit({ critical: ['s6730-ok'] }) })).toMatchObject({ status: 'BLOCKED', reason: 'CRITICAL_HOST', profile: null });
    expect(run(bgpHost, { policy: crit({ critical: ['s6730-ok'] }) })).toMatchObject({ status: 'BLOCKED', reason: 'CRITICAL_HOST' });
  });
  it('AUTO CONTINUO e critico mesmo se listarem como standard; AUTO desconhecido (null/ausente) = decisao humana', () => {
    const std = crit({ standard: ['s6730-ok'] });
    expect(run(bgpHost, { policy: std }, facts(SYS.S6730_R022, { autoMitigation: true }))).toMatchObject({ status: 'BLOCKED', reason: 'CRITICAL_HOST' });
    expect(run(H('s6730-ok'), {}, facts(SYS.S6730_R022, { autoMitigation: true }))).toMatchObject({ status: 'BLOCKED', reason: 'CRITICAL_HOST' });
    expect(run(H('s6730-ok'), {}, facts(SYS.S6730_R022, { autoMitigation: null }))).toMatchObject({ status: 'NEEDS_VALIDATION', reason: 'CRITICALITY_UNCLASSIFIED' });
    expect(run(H('s6730-ok'), {}, { platform: { sysName: null, sysDescr: SYS.S6730_R022 }, vsiSupported: true })).toMatchObject({ reason: 'CRITICALITY_UNCLASSIFIED' });
  });
  it('a exclusao da F1A e soberana: standard/critical/explicito nunca a reabrem', () => {
    const f1a = H('f1a', { vendor: 'Huawei', bgpMonitoringEnabled: true });
    expect(run(f1a, { policy: crit({ standard: ['f1a'] }) }, facts(SYS.NE8000))).toMatchObject({ status: 'BLOCKED', reason: 'HOST_DENIED', profile: null });
  });
  it('esquema: classificacao contraditoria e rejeitada; padrao = listas vazias', () => {
    const base = { version: 1, validFrom: ISO(NOW), expiresAt: ISO(NOW + 86_400_000), scope: { mode: 'ALLOWLIST', hostIds: [] }, families: {}, hostKeyPins: {} };
    expect(coveragePolicySchema.parse(base).criticality).toEqual({ critical: [], standard: [] });
    expect(coveragePolicySchema.safeParse({ ...base, criticality: { critical: ['a'], standard: ['a'] } }).success).toBe(false);
    expect(coveragePolicySchema.safeParse({ ...base, criticality: { critical: ['a;b'] } }).success).toBe(false);
    expect(coveragePolicySchema.safeParse({ ...base, criticality: { outro: [] } }).success).toBe(false);
  });
});

describe('homologacao: concessoes por host (operacoes CANDIDATE so para host que passa TODAS as portas)', () => {
  const grantPolicy = (homologation: unknown) => policy({ homologation } as never);
  const base = (id: string) => ({ hostId: id, operations: ['VSI_LIST'] });
  it('S6750: VSI_LIST concedida entra no perfil, mas a Web NAO a oferece ao vivo e o host sem concessao nao a recebe', () => {
    const pol = grantPolicy([base('s6750-ok')]);
    const withGrant = assessCoverage(H('s6750-ok', { vendor: 'Huawei' }), facts(SYS.S6750), ctx({ policy: pol })).profile!;
    expect(withGrant.operations).toContain('VSI_LIST');
    expect(toolInfos('AUTHORIZED', withGrant.operations, 'S6750_YUNSHAN_V600').find((t) => t.name === 'list_vsi')).toMatchObject({ liveAvailable: false, unavailableReason: 'OPERATION_NOT_HOMOLOGATED' });
    const without = assessCoverage(H('s6750-ok', { vendor: 'Huawei' }), facts(SYS.S6750), ctx()).profile!;
    expect(without.operations).not.toContain('VSI_LIST');
  });
  it('S6730: VLAN_INFO concedida com escopo fechado de VLAN (so a listada)', () => {
    const pol = grantPolicy([{ hostId: 's6730-ok', operations: ['VSI_LIST', 'VLAN_INFO'], vlans: [4005] }]);
    const host = H('s6730-ok');
    const p = assessCoverage(host, facts(SYS.S6730_R022), ctx({ policy: pol })).profile!;
    expect(p.operations).toEqual(expect.arrayContaining(['VSI_LIST', 'VLAN_INFO']));
    expect(p.vlans).toEqual([4005]);
    expect(() => checkVsiMcpScope(p, [{ kind: 'VLAN_INFO', vlanId: 4005 }])).not.toThrow();
    expect(() => checkVsiMcpScope(p, [{ kind: 'VLAN_INFO', vlanId: 4006 }])).toThrow(VsiMcpProfileError);
  });
  it('concessao de operacao ja homologada nao duplica; concessao de outro host nao vaza', () => {
    const pol = grantPolicy([{ hostId: 'outro', operations: ['VSI_LIST'] }, { hostId: 's6730-ok', operations: ['VERSION', 'VSI_VERBOSE'] }]);
    const p = assessCoverage(H('s6730-ok'), facts(SYS.S6730_R022), ctx({ policy: pol })).profile!;
    expect(p.operations).toEqual(['VERSION', 'VSI_VERBOSE', 'INTERFACE_STATE', 'ETRUNK_BRIEF', 'ETRUNK_INFO', 'ETH_TRUNK_INFO']);
  });
  it('a concessao NAO contorna nenhuma porta: sem pin, fora da allowlist, release nao validada, SSH nao comprovado => sem perfil', () => {
    const g = [base('s6730-nopin'), base('s6730-fora'), base('s6730-r021'), base('s6730-cfg')];
    const pol = grantPolicy(g);
    expect(assessCoverage(H('s6730-nopin'), facts(SYS.S6730_R022), ctx({ policy: pol }))).toMatchObject({ reason: 'HOST_KEY_NOT_PINNED', profile: null });
    expect(assessCoverage(H('s6730-fora'), facts(SYS.S6730_R022), ctx({ policy: pol }))).toMatchObject({ reason: 'NOT_IN_ALLOWLIST', profile: null });
    expect(assessCoverage(H('s6730-r021'), facts(SYS.S6730_R021), ctx({ policy: pol }))).toMatchObject({ reason: 'RELEASE_NOT_VALIDATED', profile: null });
    const cfg = H('s6730-cfg', { sourceHealth: { SSH: { state: 'CONFIGURED', lastSuccess: null, lastFailure: null, lastErrorSafe: null } } });
    expect(assessCoverage(cfg, facts(SYS.S6730_R022), ctx({ policy: pol }))).toMatchObject({ reason: 'SSH_NOT_PROVEN', profile: null });
    const f1a = H('f1a', { vendor: 'Huawei' });
    expect(assessCoverage(f1a, facts(SYS.NE8000), ctx({ policy: grantPolicy([base('f1a')]) }))).toMatchObject({ reason: 'HOST_DENIED', profile: null });
  });
  it('esquema: hostId repetido e operacao inexistente sao rejeitados', () => {
    expect(() => grantPolicy([base('a'), base('a')])).toThrow();
    expect(() => grantPolicy([{ hostId: 'a', operations: ['DELETE_ALL'] }])).toThrow();
    expect(() => grantPolicy([{ hostId: 'a', operations: ['VSI_LIST'], vlans: [5000] }])).toThrow();
  });
  it('BROKER: o plano de descoberta com VSI_LIST so e aceito para o host com concessao', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'hom-'));
    try {
      const hosts = [H('s6750-ok', { vendor: 'Huawei' }), H('s6750-2', { vendor: 'Huawei' })];
      const pol = grantPolicy([base('s6750-ok')]);
      const profiles = [pol].flatMap((pp) => assessAll(hosts, () => facts(SYS.S6750), ctx({ policy: { ...pp, scope: { mode: 'ALL_ELIGIBLE' as const }, hostKeyPins: { 's6750-ok': FP('B'), 's6750-2': FP('C') } } })).map((a) => a.profile!).filter(Boolean));
      const byId = new Map(hosts.map((h) => [h.id, h]));
      const store = new VsiDiagnosticApprovalStore(dir);
      const broker = new SshCredentialBroker({
        hosts: { getHost: async (id: string) => byId.get(id) ?? null, getDecryptedSshCredentials: async () => ({ password: 'x' }) } as never,
        profiles: async () => profiles, serviceAccounts: () => new Set(['svc-mcp-vsi']), deniedHosts: () => new Set(['f1a']),
        consumeApproval: (a, h, sc, ex) => store.consume(a, h, sc, NOW, ex), audit: () => {}, now: () => NOW,
      });
      const plan = { scope: 'vsi-host:discovery', sequence: 1 as const, operations: [{ kind: 'VERSION' as const }, { kind: 'VSI_LIST' as const }] };
      await expect(broker.preflight({ purpose: 'VSI_DIAGNOSTIC_LIVE', hostId: 's6750-ok', plan })).resolves.toMatchObject({ fingerprint: FP('B') });
      await expect(broker.preflight({ purpose: 'VSI_DIAGNOSTIC_LIVE', hostId: 's6750-2', plan })).rejects.toThrow();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('arquivo da politica: janela, formato estrito e defesas de arquivo', () => {
  const base = { version: 1, validFrom: ISO(NOW), expiresAt: ISO(NOW + 86_400_000), scope: { mode: 'ALLOWLIST', hostIds: ['a'] }, families: {}, hostKeyPins: {} };
  it('rejeita janela > 90 dias, campos desconhecidos, fingerprint invalida e familia inexistente', () => {
    expect(coveragePolicySchema.safeParse(base).success).toBe(true);
    expect(coveragePolicySchema.safeParse({ ...base, expiresAt: ISO(NOW + 91 * 86_400_000) }).success).toBe(false);
    expect(coveragePolicySchema.safeParse({ ...base, extra: 1 }).success).toBe(false);
    expect(coveragePolicySchema.safeParse({ ...base, hostKeyPins: { a: 'SHA256:curta' } }).success).toBe(false);
    expect(coveragePolicySchema.safeParse({ ...base, families: { NE9999: { allowedReleases: ['V800R022C00SPC600'] } } }).success).toBe(false);
    expect(coveragePolicySchema.safeParse({ ...base, scope: { mode: 'ALLOWLIST', hostIds: ['a;b'] } }).success).toBe(false);
  });
  describe('arquivo', () => {
    let dir = '';
    beforeEach(() => void (dir = mkdtempSync(join(tmpdir(), 'cov-'))));
    afterEach(() => rmSync(dir, { recursive: true, force: true }));
    it('le arquivo regular valido; ausente/invalido/symlink/escrita por outros = sem cobertura (nunca amplia)', async () => {
      const f = join(dir, 'cov.json');
      writeFileSync(f, JSON.stringify(base));
      if (process.platform !== 'win32') chmodSync(f, 0o600);
      expect(await readCoveragePolicy(f)).not.toBeNull();
      expect(await readCoveragePolicy(undefined)).toBeNull();
      expect(await readCoveragePolicy(join(dir, 'nao-existe.json'))).toBeNull();
      writeFileSync(join(dir, 'ruim.json'), '{"version":2}');
      expect(await readCoveragePolicy(join(dir, 'ruim.json'))).toBeNull();
      try {
        symlinkSync(f, join(dir, 'link.json'));
        expect(await readCoveragePolicy(join(dir, 'link.json'))).toBeNull();
      } catch {
        /* sem permissao de symlink neste SO */
      }
      if (process.platform !== 'win32') {
        chmodSync(f, 0o666);
        expect(await readCoveragePolicy(f)).toBeNull();
      }
    });
  });
});

describe('matriz de ferramentas por familia (o que realmente funciona ao vivo)', () => {
  const live = (family: (typeof VSI_MCP_FAMILIES)[number]) =>
    toolInfos('AUTHORIZED', [...VSI_MCP_OPERATIONS], family).filter((t) => t.liveAvailable).map((t) => t.name).sort();
  it('S6730 V200: so get_vsi_details e get_vsi_pseudowires ao vivo', () => expect(live('S6730_V200')).toEqual(['get_vsi_details', 'get_vsi_pseudowires']));
  it('S6750 V600: 6 das 7 ferramentas da Web (falta list_vsi: VSI_LIST candidata)', () =>
    expect(live('S6750_YUNSHAN_V600')).toEqual(['diagnose_vsi', 'get_vsi_ac_bindings', 'get_vsi_details', 'get_vsi_mac_table', 'get_vsi_pseudowires', 'get_vsi_vlan_encapsulation']));
  it('NE8000 V800: so list_vsi (e so o caso vazio foi capturado)', () => expect(live('NE8000_V800')).toEqual(['list_vsi']));
  it('NE40E V800: nenhuma', () => expect(live('NE40E_V800')).toEqual([]));
  it('ferramenta incompativel recebe motivo explicito e nunca "disponivel ao vivo"', () => {
    const t = toolInfos('AUTHORIZED', [...VSI_MCP_OPERATIONS], 'NE40E_V800').find((x) => x.name === 'diagnose_vsi')!;
    expect(t).toMatchObject({ available: false, liveAvailable: false, unavailableReason: 'OPERATION_NOT_HOMOLOGATED' });
  });
  it('perfil que omite a operacao: OPERATION_NOT_IN_PROFILE; host nao autorizado: HOST_NOT_AUTHORIZED', () => {
    expect(toolInfos('AUTHORIZED', ['VERSION'], 'S6750_YUNSHAN_V600').find((x) => x.name === 'get_vsi_details')).toMatchObject({ liveAvailable: false, unavailableReason: 'OPERATION_NOT_IN_PROFILE' });
    expect(toolInfos('NO_PROFILE', [], null).every((t) => !t.available && (t.unavailableReason === 'HOST_NOT_AUTHORIZED' || t.unavailableReason === 'NOT_OFFERED_BY_WEB'))).toBe(true);
  });
  it('as familias do inventario sao identificadas SO pelo sysDescr (nada de comandos de outro fabricante)', () => {
    expect(classifyHuaweiVersion(SYS.S6730_R022)).toMatchObject({ family: 'S6730_V200', release: 'V200R022C00SPC500' });
    expect(classifyHuaweiVersion(SYS.S6750)).toMatchObject({ family: 'S6750_YUNSHAN_V600', release: 'V600R024C00SPC500' });
    expect(classifyHuaweiVersion(SYS.S6720).family).toBe('UNKNOWN');
    expect(classifyHuaweiVersion(SYS.JUNOS).family).toBe('UNKNOWN');
    expect(homologatedOperations('UNKNOWN')).toEqual(['VERSION']);
  });
});

describe('fonte unica de perfis (broker e Web)', () => {
  let dir = '';
  beforeEach(() => void (dir = mkdtempSync(join(tmpdir(), 'src-'))));
  afterEach(() => rmSync(dir, { recursive: true, force: true }));
  const fleetHosts = () => [H('s6730-ok'), H('mx204', { vendor: 'JUNIPER', bgpMonitoringEnabled: true }), H('f1a', { vendor: 'Huawei', bgpMonitoringEnabled: true })];
  const repos = () => {
    const listHosts = vi.fn(async () => fleetHosts());
    const listDetectedPlatforms = vi.fn(async () => ({ 's6730-ok': { sysName: 'PE-SINT-01', sysDescr: SYS.S6730_R022 }, mx204: { sysName: 'MX', sysDescr: SYS.JUNOS }, f1a: { sysName: 'F1A', sysDescr: SYS.NE8000 } }));
    const getHostOverview = vi.fn(async () => ({ capabilities: { vsi: true, ac: true, pw: true }, discoveryState: 'COMPLETE' }) as never);
    return { listHosts, listDetectedPlatforms, getHostOverview };
  };
  const writeFile = (name: string, body: unknown) => {
    const f = join(dir, name);
    writeFileSync(f, JSON.stringify(body));
    if (process.platform !== 'win32') chmodSync(f, 0o600);
    return f;
  };
  const covFile = () => writeFile('cov.json', { ...policy(), hostKeyPins: { 's6730-ok': FP('A') } });
  const profFile = () => writeFile('prof.json', { profiles: [] });

  it('SEM VSI_MCP_COVERAGE_FILE: comportamento IDENTICO ao anterior (so o arquivo) e o inventario nem e lido', async () => {
    const r = repos();
    const src = createVsiMcpProfileSource({ env: { VSI_MCP_ACCESS_FILE: profFile() } as never, hosts: r, mpls: r, autoHostIds: async () => new Set(['f1a']), now: () => NOW });
    expect(await src.profiles()).toEqual([]);
    expect(r.listHosts).not.toHaveBeenCalled();
  });

  it('COM cobertura: so o host elegivel ganha perfil; Juniper, F1A e demais ficam sem; e o inventario NUNCA abre o cofre', async () => {
    const r = repos();
    const env = { VSI_MCP_ACCESS_FILE: profFile(), VSI_MCP_COVERAGE_FILE: covFile(), VSI_MCP_DENIED_HOST_IDS: 'f1a' } as never;
    const src = createVsiMcpProfileSource({ env, hosts: r, mpls: r, autoHostIds: async () => new Set(['f1a']), now: () => NOW });
    const profiles = await src.profiles();
    expect(profiles.map((p) => p.hostId)).toEqual(['s6730-ok']);
    expect(profiles[0]).toMatchObject({ initialPrompt: '<PE-SINT-01>', fingerprint: FP('A') });
    const cov = await src.coverage();
    expect(Object.fromEntries(cov.assessments.map((a) => [a.hostId, `${a.status}/${a.reason}`]))).toEqual({
      's6730-ok': 'ELIGIBLE/DERIVED_PROFILE',
      mx204: 'NOT_SUPPORTED/VENDOR_NOT_SUPPORTED',
      f1a: 'BLOCKED/HOST_DENIED',
    });
  });

  it('cache do inventario respeita o TTL; falha do inventario nunca amplia (volta ao arquivo explicito)', async () => {
    const r = repos();
    let t = NOW;
    const env = { VSI_MCP_ACCESS_FILE: profFile(), VSI_MCP_COVERAGE_FILE: covFile(), VSI_MCP_DENIED_HOST_IDS: 'f1a' } as never;
    const src = createVsiMcpProfileSource({ env, hosts: r, mpls: r, autoHostIds: async () => new Set(['f1a']), now: () => t, ttlMs: 30_000 });
    await src.profiles();
    await src.profiles();
    expect(r.listHosts).toHaveBeenCalledTimes(1);
    t += 31_000;
    r.listHosts.mockRejectedValueOnce(new Error('SEGREDO-DO-BANCO postgres://u:p@h/db'));
    await expect(src.profiles()).resolves.toEqual([]);
  });

  it('estado MPLS desconhecido nunca vira "sem VSI"; repositorio sem sysDescr => familia nao identificada (nao suportada por omissao)', async () => {
    const r = repos();
    r.getHostOverview.mockResolvedValue({ capabilities: { vsi: false }, discoveryState: 'UNKNOWN' } as never);
    const env = { VSI_MCP_ACCESS_FILE: profFile(), VSI_MCP_COVERAGE_FILE: covFile() } as never;
    const a = (await createVsiMcpProfileSource({ env, hosts: r, mpls: r, autoHostIds: async () => new Set(['f1a']), now: () => NOW }).coverage()).assessments.find((x) => x.hostId === 's6730-ok')!;
    expect(a.status).toBe('ELIGIBLE');
    const noPlatforms = { listHosts: r.listHosts };
    const b = (await createVsiMcpProfileSource({ env, hosts: noPlatforms as never, mpls: r, autoHostIds: async () => new Set(['f1a']), now: () => NOW }).coverage()).assessments.find((x) => x.hostId === 's6730-ok')!;
    expect(b).toMatchObject({ status: 'NEEDS_VALIDATION', reason: 'FAMILY_UNIDENTIFIED' });
  });

  it('BROKER: perfil derivado resolve a conexao (fingerprint da politica) SEM abrir o cofre; host nao habilitado => NO_PROFILE; sem aprovacao => nunca decifra', async () => {
    const r = repos();
    const env = { VSI_MCP_ACCESS_FILE: profFile(), VSI_MCP_COVERAGE_FILE: covFile(), VSI_MCP_DENIED_HOST_IDS: 'f1a' } as never;
    const src = createVsiMcpProfileSource({ env, hosts: r, mpls: r, autoHostIds: async () => new Set(['f1a']), now: () => NOW });
    const decrypt = vi.fn(async () => ({ password: 'Sint3tica-Senha-0001' }));
    const hostsById = new Map(fleetHosts().map((h) => [h.id, h]));
    const store = new VsiDiagnosticApprovalStore(dir);
    const broker = new SshCredentialBroker({
      hosts: { getHost: async (id: string) => hostsById.get(id) ?? null, getDecryptedSshCredentials: decrypt } as never,
      profiles: () => src.profiles(),
      serviceAccounts: () => new Set(['svc-mcp-vsi']),
      deniedHosts: () => new Set(['f1a']),
      consumeApproval: (approvalId, hostId, scope, executor) => store.consume(approvalId, hostId, scope, NOW, executor),
      audit: () => {},
      now: () => NOW,
    });
    const plan = { scope: 'vsi-name:VSI-TESTE', sequence: 1 as const, operations: [{ kind: 'VERSION' as const }, { kind: 'VSI_VERBOSE' as const, vsiName: 'VSI-TESTE' }] };
    const conn = await broker.preflight({ purpose: 'VSI_DIAGNOSTIC_LIVE', hostId: 's6730-ok', plan });
    expect(conn.fingerprint).toBe(FP('A'));
    for (const hostId of ['mx204', 'f1a']) await expect(broker.preflight({ purpose: 'VSI_DIAGNOSTIC_LIVE', hostId, plan })).rejects.toThrow();
    // operacao fora do perfil derivado (CANDIDATE na S6730) e recusada antes de qualquer sessao
    await expect(broker.preflight({ purpose: 'VSI_DIAGNOSTIC_LIVE', hostId: 's6730-ok', plan: { ...plan, operations: [...plan.operations, { kind: 'VSI_MAC', vsiName: 'VSI-TESTE' }] } })).rejects.toThrow();
    // sem aprovacao ADMIN consumida nao ha sessao nem decifra
    await expect(broker.withCredential({ purpose: 'VSI_DIAGNOSTIC_LIVE', hostId: 's6730-ok', approvalId: undefined, operatorId: 'x', plan }, async () => 1)).rejects.toThrow();
    expect(decrypt).not.toHaveBeenCalled();
  });
});

describe('paridade do piloto e fail-closed da criticidade (fonte de perfis)', () => {
  let dir = '';
  beforeEach(() => void (dir = mkdtempSync(join(tmpdir(), 'par-'))));
  afterEach(() => rmSync(dir, { recursive: true, force: true }));
  const wf = (name: string, body: unknown) => {
    const f = join(dir, name);
    writeFileSync(f, JSON.stringify(body));
    if (process.platform !== 'win32') chmodSync(f, 0o600);
    return f;
  };
  const pilot = (over: Record<string, unknown> = {}) =>
    vsiMcpProfileSchema.parse({
      hostId: 's6730-ok', endpoint: '10.1.2.3', port: 2222, username: 'usr-sint', context: null, fingerprint: FP('P'), initialPrompt: '<PILOTO>', expectedPrompt: '<PILOTO>', vendor: 'HUAWEI',
      family: 'S6730_V200', disablePagingTemporary: true, validFrom: ISO(NOW - 86_400_000), expiresAt: ISO(NOW + 6 * 86_400_000),
      operations: ['VERSION', 'VSI_LIST', 'VSI_VERBOSE', 'VSI_MAC', 'INTERFACE_CONFIG', 'INTERFACE_STATE', 'VLAN_INFO', 'ETRUNK_BRIEF', 'ETRUNK_INFO', 'ETH_TRUNK_INFO'],
      maxInterfaces: 8, vlans: [], carrierInterfaces: [], eTrunks: [], ...over,
    });
  const hostsList = () => [H('s6730-ok'), H('s6750-ok', { vendor: 'Huawei' }), H('f1a', { vendor: 'Huawei', bgpMonitoringEnabled: true })];
  const repos = () => ({
    listHosts: vi.fn(async () => hostsList()),
    listDetectedPlatforms: vi.fn(async () => ({ 's6730-ok': { sysName: 'PE', sysDescr: SYS.S6730_R022 }, 's6750-ok': { sysName: 'PE2', sysDescr: SYS.S6750 }, f1a: { sysName: 'F', sysDescr: SYS.NE8000 } })),
    getHostOverview: vi.fn(async () => ({ capabilities: { vsi: true }, discoveryState: 'COMPLETE' }) as never),
  });
  const covFile = () => wf('cov.json', { ...policy(), hostKeyPins: { 's6730-ok': FP('A'), 's6750-ok': FP('B') } });
  const env = (explicit: unknown, withCoverage: boolean) =>
    ({ VSI_MCP_ACCESS_FILE: wf('prof.json', { profiles: explicit }), VSI_MCP_DENIED_HOST_IDS: 'f1a', ...(withCoverage ? { VSI_MCP_COVERAGE_FILE: covFile() } : {}) }) as never;
  const src = (e: never, over: Record<string, unknown> = {}) => {
    const r = repos();
    return createVsiMcpProfileSource({ env: e, hosts: r, mpls: r, autoHostIds: async () => new Set(['f1a']), now: () => NOW, ...over });
  };

  it('ATIVAR a cobertura nao altera o piloto: mesmo perfil (identico), mesma capacidade na Web, mesma conexao no broker; so se somam hosts novos', async () => {
    const p = pilot();
    const before = await src(env([p], false)).profiles();
    const after = await src(env([p], true)).profiles();
    expect(before).toEqual([p]);
    expect(after[0]).toEqual(p); // o piloto continua o PRIMEIRO e identico
    expect(after.filter((x) => x.hostId === 's6730-ok')).toHaveLength(1); // nenhum derivado duplica o piloto
    expect(after.map((x) => x.hostId).sort()).toEqual(['s6730-ok', 's6750-ok']);
    expect(hostCapability(after, 's6730-ok', new Set(['f1a']), NOW)).toEqual(hostCapability(before, 's6730-ok', new Set(['f1a']), NOW));
    const hostsById = new Map(hostsList().map((h) => [h.id, h]));
    const store = new VsiDiagnosticApprovalStore(dir);
    const broker = (profiles: () => Promise<never[] | typeof after>) =>
      new SshCredentialBroker({
        hosts: { getHost: async (id: string) => hostsById.get(id) ?? null, getDecryptedSshCredentials: async () => ({ password: 'x' }) } as never,
        profiles: profiles as never, serviceAccounts: () => new Set(['svc-mcp-vsi']), deniedHosts: () => new Set(['f1a']),
        consumeApproval: (a, h, sc, ex) => store.consume(a, h, sc, NOW, ex), audit: () => {}, now: () => NOW,
      });
    const plan = { scope: 'vsi-name:VSI-TESTE', sequence: 1 as const, operations: [{ kind: 'VERSION' as const }, { kind: 'VSI_VERBOSE' as const, vsiName: 'VSI-TESTE' }] };
    const c1 = await broker(async () => before).preflight({ purpose: 'VSI_DIAGNOSTIC_LIVE', hostId: 's6730-ok', plan });
    const c2 = await broker(async () => after).preflight({ purpose: 'VSI_DIAGNOSTIC_LIVE', hostId: 's6730-ok', plan });
    expect(c2).toEqual(c1);
    expect(c2.digest).toBe(c1.digest);
  });

  it('piloto com perfil explicito EXPIRADO continua expirado com a cobertura ligada (nunca substituido por derivado)', async () => {
    const expired = pilot({ validFrom: ISO(NOW - 9 * 86_400_000), expiresAt: ISO(NOW - 86_400_000) });
    const after = await src(env([expired], true)).profiles();
    expect(after.filter((x) => x.hostId === 's6730-ok').every((x) => Date.parse(x.expiresAt) <= NOW)).toBe(true);
    expect(hostCapability(after, 's6730-ok', new Set(['f1a']), NOW).status).toBe('PROFILE_EXPIRED');
  });

  it('consulta de AUTO falhou ou nao foi ligada => criticidade desconhecida: NENHUM perfil derivado (so o explicito), com decisao humana na cobertura', async () => {
    const p = pilot();
    for (const over of [{ autoHostIds: async () => { throw new Error('banco indisponivel'); } }, { autoHostIds: undefined }]) {
      const s = src(env([p], true), over);
      expect((await s.profiles()).map((x) => x.hostId)).toEqual(['s6730-ok']);
      const cov = Object.fromEntries((await s.coverage()).assessments.map((a) => [a.hostId, `${a.status}/${a.reason}`]));
      expect(cov['s6750-ok']).toBe('NEEDS_VALIDATION/CRITICALITY_UNCLASSIFIED');
      expect(cov.f1a).toBe('BLOCKED/HOST_DENIED');
      expect(cov['s6730-ok']).toBe('ELIGIBLE/EXPLICIT_PROFILE');
    }
  });

  it('host com mitigacao AUTO (alem da exclusao) e CRITICO na cobertura', async () => {
    const s = src(env([], true), { autoHostIds: async () => new Set(['f1a', 's6750-ok']) });
    const cov = Object.fromEntries((await s.coverage()).assessments.map((a) => [a.hostId, `${a.status}/${a.reason}`]));
    expect(cov['s6750-ok']).toBe('BLOCKED/CRITICAL_HOST');
    expect(cov['s6730-ok']).toBe('ELIGIBLE/DERIVED_PROFILE');
  });
});

describe('rota GET /api/vsi-mcp/web/coverage', () => {
  const admin = { id: 'a1', username: 'admin', role: 'ADMIN' } as AuthUser;
  const viewer = { id: 'v1', username: 'viewer', role: 'VIEWER' } as AuthUser;
  async function app(user: AuthUser | null) {
    const hosts = [H('s6730-ok', { name: 'PE-A', vendor: 'Huawei' }), H('mx204', { name: 'MX-A', vendor: 'JUNIPER' }), H('sem-ssh', { name: 'X' }, null)];
    const a = assessAll(hosts, (id) => (id === 's6730-ok' ? facts(SYS.S6730_R022) : id === 'mx204' ? facts(SYS.JUNOS) : facts(null)), ctx());
    const dir = mkdtempSync(join(tmpdir(), 'rota-'));
    const fastify = Fastify();
    registerVsiMcpWebRoutes(fastify, {
      executions: null,
      mcp: { configured: true, health: async () => true },
      approvals: new VsiDiagnosticApprovalStore(dir),
      currentUser: async () => user,
      resolveServiceAccount: async () => null,
      env: { VSI_MCP_ENABLED: 'true', VSI_MCP_DENIED_HOST_IDS: 'f1a' } as never,
      coverage: async () => ({ hosts, assessments: a }),
      now: () => NOW,
    });
    await fastify.ready();
    return { fastify, done: async () => { await fastify.close(); rmSync(dir, { recursive: true, force: true }); } };
  }
  it('ADMIN/OPERATOR recebem a cobertura (status + motivo + ferramentas); VIEWER 403; sem sessao 401; nenhum segredo/endpoint', async () => {
    const ok = await app(admin);
    const res = await ok.fastify.inject({ method: 'GET', url: '/api/vsi-mcp/web/coverage' });
    expect(res.statusCode).toBe(200);
    const body = res.json() as VsiMcpCoverageSummary;
    expect(body).toMatchObject({ total: 3, sshConfigured: 2 });
    expect(body.byStatus).toMatchObject({ ELIGIBLE: 1, NOT_SUPPORTED: 1, NOT_CONFIGURED: 1 });
    const byId = Object.fromEntries(body.hosts.map((h) => [h.hostId, h]));
    expect(byId['s6730-ok']).toMatchObject({ status: 'ELIGIBLE', family: 'S6730_V200', operations: ['VERSION', 'VSI_VERBOSE', 'INTERFACE_STATE', 'ETRUNK_BRIEF', 'ETRUNK_INFO', 'ETH_TRUNK_INFO'] });
    expect(byId['s6730-ok']!.tools.filter((t) => t.liveAvailable).map((t) => t.name).sort()).toEqual(['get_vsi_details', 'get_vsi_pseudowires']);
    expect(byId.mx204).toMatchObject({ status: 'NOT_SUPPORTED', reason: 'VENDOR_NOT_SUPPORTED', operations: [] });
    expect(byId.mx204!.tools.every((t) => !t.available)).toBe(true);
    expect(byId.mx204!.message).toMatch(/Huawei VRP/);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.body).not.toMatch(/10\.1\.2\.3|usr-sint|SHA256:|"endpoint"|"username"|"fingerprint"|password|senha|token/i);
    await ok.done();
    const forbidden = await app(viewer);
    expect((await forbidden.fastify.inject({ method: 'GET', url: '/api/vsi-mcp/web/coverage' })).statusCode).toBe(403);
    await forbidden.done();
    const anon = await app(null);
    expect((await anon.fastify.inject({ method: 'GET', url: '/api/vsi-mcp/web/coverage' })).statusCode).toBe(401);
    await anon.done();
  });
});

// Garante que o conjunto de operacoes do contrato nao diverge do tipo compartilhado.
const _typecheck: VsiMcpOperationKind[] = [...VSI_MCP_OPERATIONS];
void _typecheck;

describe('profile-source: VSI_MCP_COVERAGE_FILE definido mas arquivo AUSENTE e inerte (ativacao da API sem efeito ate a H2)', () => {
  it('sem o arquivo de politica: so o perfil explicito; inventario, estado MPLS e mitigacao NAO sao lidos', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'inerte-'));
    try {
      const prof = join(dir, 'prof.json');
      writeFileSync(prof, JSON.stringify({ profiles: [] }));
      if (process.platform !== 'win32') chmodSync(prof, 0o600);
      const listHosts = vi.fn(async () => []);
      const getHostOverview = vi.fn();
      const autoHostIds = vi.fn(async () => new Set<string>());
      const env = { VSI_MCP_ACCESS_FILE: prof, VSI_MCP_COVERAGE_FILE: join(dir, 'nao-existe.json') } as never;
      const src = createVsiMcpProfileSource({ env, hosts: { listHosts } as never, mpls: { getHostOverview } as never, autoHostIds, now: () => NOW });
      expect(await src.profiles()).toEqual([]);
      expect(listHosts).not.toHaveBeenCalled();
      expect(getHostOverview).not.toHaveBeenCalled();
      expect(autoHostIds).not.toHaveBeenCalled();
      // arquivo invalido tambem e inerte
      writeFileSync(join(dir, 'ruim.json'), '{"version":9}');
      const bad = createVsiMcpProfileSource({ env: { ...(env as object), VSI_MCP_COVERAGE_FILE: join(dir, 'ruim.json') } as never, hosts: { listHosts } as never, mpls: { getHostOverview } as never, autoHostIds, now: () => NOW });
      expect(await bad.profiles()).toEqual([]);
      expect(listHosts).not.toHaveBeenCalled();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
