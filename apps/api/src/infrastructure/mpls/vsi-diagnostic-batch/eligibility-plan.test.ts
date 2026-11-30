import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { classifyHuaweiVersion } from '../vsi-mcp/platform';
import { parseVsiAccessProfile, type VsiAccessProfile } from '../vsi-diagnostic-ssh';
import { assessHumanDiagnostic, HUMAN_BATCH_BASE_OPERATIONS, HUMAN_BATCH_OPERATIONS, HUMAN_HOMOLOGATED_PLATFORMS, BATCH_REASON_MESSAGES, type BatchContext } from './eligibility';
import { buildBatchPlan, type TrustedHostKey } from './plan';
import { FP_A, FP_B, FP_C, SYS_CISCO, SYS_NE8000, SYS_S6730_OLD, SYS_S6730_R21, SYS_S6730_R22, SYS_S6750, mkHost, okFacts } from './test-support';

const NOW = Date.parse('2026-11-25T12:00:00Z');
const ctx = (over: Partial<BatchContext> = {}): BatchContext => ({ denied: new Set(), now: NOW, ...over });

describe('elegibilidade do diagnóstico humano em lote', () => {
  it('S6730 V200R022 e V200R021 => VRP_V200; S6750 V600R024 => YUNSHAN_V600; operações exatas e somente leitura', () => {
    for (const [sys, platform] of [[SYS_S6730_R22, 'VRP_V200'], [SYS_S6730_R21, 'VRP_V200'], [SYS_S6750, 'YUNSHAN_V600']] as const) {
      const a = assessHumanDiagnostic(mkHost('h1'), okFacts(sys), ctx());
      expect(a).toMatchObject({ eligible: true, primaryReason: null, platform });
    }
    expect([...HUMAN_BATCH_OPERATIONS]).toEqual(['VERSION', 'LSR', 'LOOPBACKS', 'VSI', 'INTERFACE', 'PING', 'MAC']);
    expect(HUMAN_BATCH_OPERATIONS).not.toContain('TRACE');
  });

  it('PARIDADE com o runner: o catálogo contém exatamente as releases que o runner aceita e as capturas reais classificam nelas', () => {
    const runner = readFileSync(new URL('../vsi-diagnostic-ssh.ts', import.meta.url), 'utf8');
    for (const release of [...HUMAN_HOMOLOGATED_PLATFORMS.VRP_V200.releases, ...HUMAN_HOMOLOGATED_PLATFORMS.YUNSHAN_V600.releases]) expect(runner).toContain(release);
    expect(runner).toContain("profile.platform === 'VRP_V200'");
    for (const op of HUMAN_BATCH_OPERATIONS) expect(runner).toContain(`'${op}'`);
    const fx = (p: string) => readFileSync(new URL(`../__fixtures__/${p}`, import.meta.url), 'utf8');
    expect(classifyHuaweiVersion(fx('bhe-vta-local-full-20261022/version.sanitized.txt'))).toMatchObject({ family: 'S6730_V200', release: 'V200R022C00SPC500' });
    expect(classifyHuaweiVersion(fx('bhe-vta-remote-20261022/r2-version.sanitized.txt'))).toMatchObject({ family: 'S6750_YUNSHAN_V600', release: 'V600R024C00SPC500' });
  });

  it.each([
    ['família sem comandos (NE8000)', mkHost('h2'), okFacts(SYS_NE8000), 'FAMILY_NOT_SUPPORTED'],
    ['release não homologada', mkHost('h3'), okFacts(SYS_S6730_OLD), 'RELEASE_NOT_HOMOLOGATED'],
    ['sem sysDescr', mkHost('h4'), okFacts('', { platform: null }), 'FAMILY_UNIDENTIFIED'],
    ['fabricante não Huawei (cadastro)', mkHost('h5', { vendor: 'Cisco' }), okFacts(SYS_S6730_R22), 'VENDOR_NOT_SUPPORTED'],
    ['sysDescr sem Huawei', mkHost('h6'), okFacts(SYS_CISCO), 'VENDOR_NOT_SUPPORTED'],
    ['OLT', mkHost('h7', { deviceType: 'OLT' }), okFacts(SYS_S6730_R22), 'DEVICE_TYPE_NOT_SUPPORTED'],
    ['DOWN', mkHost('h8', { status: 'DOWN' }), okFacts(SYS_S6730_R22), 'DEVICE_NOT_UP'],
    ['SSH desabilitado', mkHost('h9', { sshEnabled: false }), okFacts(SYS_S6730_R22), 'SSH_NOT_ENABLED'],
    ['sem credencial', mkHost('h10', { ssh: { host: '10.1.1.1', port: 22, username: 'u', credentialConfigured: false, authenticationType: 'PASSWORD' } }), okFacts(SYS_S6730_R22), 'SSH_CREDENTIAL_MISSING'],
    ['endpoint não IPv4', mkHost('h11', { ssh: { host: 'pe.example', port: 22, username: 'u', credentialConfigured: true, authenticationType: 'PASSWORD' } }), okFacts(SYS_S6730_R22), 'SSH_ENDPOINT_INVALID'],
    ['sem usuário', mkHost('h12', { ssh: { host: '10.1.1.1', port: 22, username: ' ', credentialConfigured: true, authenticationType: 'PASSWORD' } }), okFacts(SYS_S6730_R22), 'SSH_USERNAME_MISSING'],
    ['chave privada', mkHost('h13', { ssh: { host: '10.1.1.1', port: 22, username: 'u', credentialConfigured: true, authenticationType: 'PRIVATE_KEY' } }), okFacts(SYS_S6730_R22), 'SSH_AUTH_NOT_PASSWORD'],
    ['contexto virtual-system', mkHost('h14', { ssh: { host: '10.1.1.1', port: 22, username: 'u', credentialConfigured: true, authenticationType: 'PASSWORD', contextCommand: 'switch virtual-system X' } }), okFacts(SYS_S6730_R22), 'SSH_CONTEXT_UNSUPPORTED'],
    ['nome sem prompt derivável', mkHost('h15', { name: 'PE com espaço' }), okFacts(SYS_S6730_R22), 'PROMPT_NOT_DERIVABLE'],
    ['sem serviço VSI', mkHost('h16'), okFacts(SYS_S6730_R22, { vsiSupported: false }), 'NO_VSI_SERVICE'],
    ['mitigação AUTO', mkHost('h17'), okFacts(SYS_S6730_R22, { autoMitigation: true }), 'CRITICAL_AUTO_ROUTER'],
    ['criticidade desconhecida (fail-closed)', mkHost('h18'), okFacts(SYS_S6730_R22, { autoMitigation: null }), 'CRITICALITY_UNKNOWN'],
    ['BGP monitorado sem classificação', mkHost('h19', { bgpMonitoringEnabled: true }), okFacts(SYS_S6730_R22), 'BGP_ROUTER_NOT_CLASSIFIED'],
  ] as const)('não elegível: %s', (_name, host, facts, reason) => {
    const a = assessHumanDiagnostic(host, facts, ctx());
    expect(a.eligible).toBe(false);
    expect(a.primaryReason).toBe(reason);
    expect(BATCH_REASON_MESSAGES[reason]).toBeTruthy();
  });

  it('exclusão (F1A) vence tudo e para a avaliação; BGP explicitamente classificado como padrão é liberado', () => {
    expect(assessHumanDiagnostic(mkHost('F1A'), okFacts(SYS_S6730_R22), ctx({ denied: new Set(['F1A']) }))).toMatchObject({ eligible: false, reasons: ['HOST_DENIED'] });
    expect(assessHumanDiagnostic(mkHost('h19', { bgpMonitoringEnabled: true }), okFacts(SYS_S6730_R22), ctx({ standardHostIds: new Set(['h19']) })).eligible).toBe(true);
  });

  it('coleta TODOS os motivos independentes para a revisão (DOWN + sem credencial + release antiga)', () => {
    const a = assessHumanDiagnostic(mkHost('hx', { status: 'DOWN', ssh: { host: '10.1.1.1', port: 22, username: 'u', credentialConfigured: false, authenticationType: 'PASSWORD' } }), okFacts(SYS_S6730_OLD), ctx());
    expect(a.reasons).toEqual(['DEVICE_NOT_UP', 'SSH_CREDENTIAL_MISSING', 'RELEASE_NOT_HOMOLOGATED']);
  });

  it('UP e SSH cadastrado NÃO são SSH validado: elegível sem prova de SSH carrega a ressalva e o estado NOT_PROVEN', () => {
    const a = assessHumanDiagnostic(mkHost('hy', { sourceHealth: {} }), okFacts(SYS_S6730_R22), ctx());
    expect(a.eligible).toBe(true);
    expect(a.sshProof).toBe('NOT_PROVEN');
    expect(a.notes.join(' ')).toMatch(/não equivalem a SSH validado/);
    const proven = assessHumanDiagnostic(mkHost('hz'), okFacts(SYS_S6730_R22), ctx());
    expect(proven.sshProof).toBe('RECENT_SSH_SUCCESS');
    expect(proven.notes.join(' ')).toMatch(/não equivalem a SSH validado/); // mesmo com prova recente: a chave continua a confirmar
  });

  it('avaliação nunca depende de credenciais: só lê o cadastro (sem campo de senha no resultado)', () => {
    const a = assessHumanDiagnostic(mkHost('hq'), okFacts(SYS_S6730_R22), ctx());
    expect(JSON.stringify(a)).not.toMatch(/password|senha|secret/i);
  });
});

function profileOf(host: ReturnType<typeof mkHost>, over: Partial<VsiAccessProfile> = {}, fp = FP_A): VsiAccessProfile {
  return parseVsiAccessProfile({
    hostId: host.id,
    endpoint: host.ssh!.host,
    port: host.ssh!.port,
    username: host.ssh!.username,
    context: null,
    fingerprint: fp,
    initialPrompt: `<${host.name}>`,
    expectedPrompt: `<${host.name}>`,
    routingContext: 'GLOBAL',
    platform: 'VRP_V200',
    firmwareEvidence: 'teste',
    vendor: 'HUAWEI',
    disablePagingTemporary: true,
    validFrom: new Date(NOW - 86_400_000).toISOString(),
    expiresAt: new Date(NOW + 5 * 86_400_000).toISOString(),
    operations: [...HUMAN_BATCH_OPERATIONS],
    ...over,
  });
}

describe('plano em lote: ações, diferenças e hash', () => {
  const trusted = (host: ReturnType<typeof mkHost>, fp: string, source: TrustedHostKey['source'] = 'MCP_PROFILE'): TrustedHostKey => ({ hostId: host.id, endpoint: host.ssh!.host, port: host.ssh!.port, fingerprint: fp, source });
  const facts = (map: Record<string, ReturnType<typeof okFacts>>) => (id: string) => map[id] ?? {};

  function scenario() {
    const novo = mkHost('novo', { ip: '10.0.0.1' }); // elegível, sem chave => GRANT pendente de chave
    const comChave = mkHost('chave', { ip: '10.0.0.2' }); // elegível, chave confiável => GRANT ativo
    const manual = mkHost('manual', { ip: '10.0.0.3' });
    const negado = mkHost('F1A', { ip: '10.0.0.4' });
    const keep = mkHost('keep', { ip: '10.0.0.5' });
    const renew = mkHost('renew', { ip: '10.0.0.6' });
    const drift = mkHost('drift', { ip: '10.0.0.7' });
    const caiu = mkHost('caiu', { ip: '10.0.0.8', status: 'DOWN' });
    const conflito = mkHost('conflito', { ip: '10.0.0.9' });
    const ne8000 = mkHost('ne8000', { ip: '10.0.0.10' });
    const hosts = [novo, comChave, manual, negado, keep, renew, drift, caiu, conflito, ne8000];
    const f = facts({
      novo: okFacts(SYS_S6730_R22), chave: okFacts(SYS_S6750), manual: okFacts(SYS_S6730_R22), F1A: okFacts(SYS_S6730_R22), keep: okFacts(SYS_S6730_R21),
      renew: okFacts(SYS_S6730_R21), drift: okFacts(SYS_S6730_R21), caiu: okFacts(SYS_S6730_R22), conflito: okFacts(SYS_S6730_R22), ne8000: okFacts(SYS_NE8000),
    });
    const batchProfiles = [
      profileOf(keep),
      profileOf(renew, { expiresAt: new Date(NOW + 3600_000).toISOString() }),
      profileOf(drift, { endpoint: '10.9.9.9' }),
      profileOf(caiu),
    ];
    const input = {
      hosts,
      facts: f,
      ctx: ctx({ denied: new Set(['F1A']) }),
      manualProfiles: [profileOf(manual)],
      batchProfiles,
      trustedKeys: [trusted(comChave, FP_B), trusted(conflito, FP_A), trusted(conflito, FP_C, 'H2_POLICY_PIN')],
      ttlDays: 7,
    };
    return { input, hosts };
  }

  it('classifica cada equipamento: GRANT/MANUAL/EXCLUDED/KEEP/RENEW/UPDATE/REVOKE e o estado da chave', () => {
    const { input } = scenario();
    const plan = buildBatchPlan(input);
    const by = Object.fromEntries(plan.items.map((i) => [i.hostId, i]));
    expect(by.novo).toMatchObject({ action: 'GRANT', actionable: true, activation: 'PENDING_HOST_KEY', hostKey: { state: 'NEEDS_CONFIRMATION' } });
    expect(by.chave).toMatchObject({ action: 'GRANT', activation: 'ACTIVE_ON_APPROVAL', hostKey: { state: 'TRUSTED', source: 'MCP_PROFILE', fingerprint: FP_B } });
    expect(by.manual).toMatchObject({ action: 'MANUAL', actionable: false });
    expect(by.F1A).toMatchObject({ action: 'EXCLUDED', actionable: false });
    expect(by.F1A!.assessment.reasons).toEqual(['HOST_DENIED']);
    expect(by.keep).toMatchObject({ action: 'KEEP', actionable: false });
    expect(by.renew).toMatchObject({ action: 'RENEW', activation: 'ACTIVE_ON_APPROVAL', hostKey: { source: 'BATCH_PROFILE' } });
    expect(by.drift).toMatchObject({ action: 'UPDATE', activation: 'PENDING_HOST_KEY' });
    expect(by.drift!.diff).toEqual([{ field: 'endpoint', from: '10.9.9.9', to: '10.0.0.7' }]);
    expect(by.caiu).toMatchObject({ action: 'REVOKE', actionable: true });
    expect(by.conflito!.hostKey).toMatchObject({ state: 'NEEDS_CONFIRMATION' });
    expect(by.conflito!.hostKey.note).toMatch(/DIVERGENTES/);
    expect(by.ne8000).toMatchObject({ action: 'EXCLUDED' });
  });

  it('chave só vale para o MESMO endpoint e porta (host-key de outro endpoint não é reaproveitada)', () => {
    const { input } = scenario();
    const k = input.trustedKeys.find((x) => x.hostId === 'chave')!;
    const plan = buildBatchPlan({ ...input, trustedKeys: [{ ...k, endpoint: '10.99.99.99' }] });
    expect(plan.items.find((i) => i.hostId === 'chave')!.hostKey.state).toBe('NEEDS_CONFIRMATION');
  });

  it('resumo: total, elegíveis, excluídos, motivos e equipamentos SEM suporte de comandos', () => {
    const plan = buildBatchPlan(scenario().input);
    expect(plan.summary.total).toBe(10);
    expect(plan.summary.eligible).toBe(7);
    expect(plan.summary.notEligible).toBe(3); // F1A (excluido), caiu (DOWN), NE8000 (sem comandos)
    expect(plan.summary.byReason).toMatchObject({ HOST_DENIED: 1, DEVICE_NOT_UP: 1, FAMILY_NOT_SUPPORTED: 1 });
    expect(plan.summary.withoutCommandSupport.map((x) => x.hostId)).toEqual(['ne8000']);
    expect(plan.summary.hostKeyTrusted + plan.summary.hostKeyNeedsConfirmation).toBeGreaterThan(0);
  });

  it('planHash é estável para o mesmo inventário e muda quando o inventário ou o TTL mudam (revisão obsoleta)', () => {
    const { input } = scenario();
    const a = buildBatchPlan(input);
    expect(buildBatchPlan({ ...input, ctx: { ...input.ctx, now: NOW + 60_000 } }).planHash).toBe(a.planHash); // tempo nao entra no hash
    expect(buildBatchPlan({ ...input, ttlDays: 14 }).planHash).not.toBe(a.planHash);
    const hosts = input.hosts.map((h) => (h.id === 'novo' ? { ...h, status: 'DOWN' } : h));
    expect(buildBatchPlan({ ...input, hosts }).planHash).not.toBe(a.planHash);
    expect(buildBatchPlan({ ...input, ttlDays: 999 }).ttlDays).toBe(30);
  });

  it('o rascunho não contém impressão digital nem validade e só tem operações de leitura', () => {
    const plan = buildBatchPlan(scenario().input);
    for (const it of plan.items.filter((i) => i.draft)) {
      expect(it.draft).not.toHaveProperty('fingerprint');
      expect(it.draft).not.toHaveProperty('expiresAt');
      // MAC so com includeMac ou quando o perfil vigente do lote ja a tinha
      expect(it.draft!.operations).toEqual(it.existing.source === 'BATCH' ? [...HUMAN_BATCH_OPERATIONS] : [...HUMAN_BATCH_BASE_OPERATIONS]);
      expect(it.draft).toMatchObject({ context: null, vendor: 'HUAWEI', disablePagingTemporary: true });
    }
  });
});

describe('revisão completa dos motivos', () => {
  it('roteador BGP sem classificação E sem comandos homologados lista os dois motivos e conta como sem suporte de comandos', () => {
    const host = mkHost('ixbr', { bgpMonitoringEnabled: true, model: 'NE8000' });
    const a = assessHumanDiagnostic(host, okFacts(SYS_NE8000), ctx());
    expect(a.reasons).toEqual(['BGP_ROUTER_NOT_CLASSIFIED', 'FAMILY_NOT_SUPPORTED']);
    const plan = buildBatchPlan({ hosts: [host], facts: () => okFacts(SYS_NE8000), ctx: ctx(), manualProfiles: [], batchProfiles: [], trustedKeys: [], ttlDays: 7 });
    expect(plan.summary.byReason).toEqual({ BGP_ROUTER_NOT_CLASSIFIED: 1 });
    expect(plan.summary.withoutCommandSupport).toEqual([{ hostId: 'ixbr', name: 'PE-ixbr', reason: 'FAMILY_NOT_SUPPORTED' }]);
  });
});
