import { lstat, readFile } from 'node:fs/promises';
import { isIP } from 'node:net';
import { z } from 'zod';
import type { HostRecord, VsiMcpCoverageReason, VsiMcpCoverageStatus } from '@gmj/shared';
import { isDiagnosticSshContext } from '../../ssh/ssh-context';
import { VSI_MCP_FAMILIES, vsiMcpProfileSchema, type VsiMcpAccessProfile } from './access-profile';
import { VSI_MCP_OPERATIONS, type VsiMcpOperationKind } from './command-policy';
import { VSI_CAPABILITY_MATRIX, classifyHuaweiVersion, homologatedOperations } from './platform';

/**
 * Cobertura do diagnostico MCP por INVENTARIO (docs/VSI_MCP_COBERTURA.md). PURO: sem I/O (exceto `readCoveragePolicy`).
 *
 * Em vez de um cadastro paralelo de equipamentos, o perfil de acesso e DERIVADO do inventario (endpoint, porta, usuario, familia
 * identificada pelo SNMP) + uma politica de cobertura expirante (familias habilitadas, releases validadas, allowlist e fingerprints).
 * Ter credencial SSH cadastrada NUNCA autoriza nada: cada porta abaixo precisa passar e a recusa tem motivo explicito.
 */

const HOST_ID = /^[A-Za-z0-9_.:-]{1,100}$/;
const RELEASE = /^V\d{3}R\d{3}C\d{2}(?:SPC\d{3})?$/;
const MAX_WINDOW_MS = 90 * 24 * 3600 * 1000;

const familyRuleSchema = z
  .object({
    /** Releases com captura real validada (ex.: `V200R022C00SPC500`). Fora da lista = RELEASE_NOT_VALIDATED. */
    allowedReleases: z.array(z.string().regex(RELEASE)).min(1).max(8),
    /** Subconjunto das operacoes; sempre interseccionado com as HOMOLOGATED da familia. Padrao: todas as homologadas. */
    operations: z.array(z.enum(VSI_MCP_OPERATIONS)).min(1).max(VSI_MCP_OPERATIONS.length).optional(),
    maxInterfaces: z.number().int().min(1).max(12).default(8),
  })
  .strict();

export const coveragePolicySchema = z
  .object({
    version: z.literal(1),
    validFrom: z.iso.datetime(),
    expiresAt: z.iso.datetime(),
    scope: z.discriminatedUnion('mode', [
      z.object({ mode: z.literal('ALLOWLIST'), hostIds: z.array(z.string().regex(HOST_ID)).max(100) }).strict(),
      z.object({ mode: z.literal('ALL_ELIGIBLE') }).strict(),
    ]),
    families: z.partialRecord(z.enum(VSI_MCP_FAMILIES), familyRuleSchema),
    /**
     * Criticidade EXPLICITA (decisao humana). `critical` = bloqueado; `standard` = confirmado como roteador comum (so isso libera um
     * host com BGP monitorado). Host com BGP monitorado fora das duas listas = CRITICALITY_UNCLASSIFIED (fail-closed).
     */
    criticality: z
      .object({
        critical: z.array(z.string().regex(HOST_ID)).max(100).default([]),
        standard: z.array(z.string().regex(HOST_ID)).max(100).default([]),
      })
      .strict()
      .refine((c) => !c.critical.some((id) => c.standard.includes(id)), { message: 'host nao pode ser critical e standard' })
      .default({ critical: [], standard: [] }),
    /**
     * Concessoes de HOMOLOGACAO por host: acrescentam ao perfil derivado operacoes CANDIDATE da familia (e os escopos fechados de
     * VLAN). So valem para host que passa TODAS as portas (inclusive allowlist e fingerprint) e o motor so as executa com
     * `homologation=true` + aprovacao ADMIN de uso unico; nunca viram operacao normal nem aparecem como ferramenta ao vivo na Web.
     */
    homologation: z
      .array(
        z
          .object({
            hostId: z.string().regex(HOST_ID),
            operations: z.array(z.enum(VSI_MCP_OPERATIONS)).min(1).max(VSI_MCP_OPERATIONS.length),
            vlans: z.array(z.number().int().min(1).max(4094)).max(8).default([]),
          })
          .strict(),
      )
      .max(20)
      .refine((g) => new Set(g.map((x) => x.hostId)).size === g.length, { message: 'hostId repetido em homologation' })
      .default([]),
    /** hostId -> fingerprint SHA256 da chave do host. Sem pin o host NAO e habilitado (nunca TOFU automatico). */
    hostKeyPins: z.record(z.string().regex(HOST_ID), z.string().regex(/^SHA256:[A-Za-z0-9+/]{43}=?$/)),
  })
  .strict()
  .refine((p) => Date.parse(p.expiresAt) > Date.parse(p.validFrom) && Date.parse(p.expiresAt) - Date.parse(p.validFrom) <= MAX_WINDOW_MS, {
    message: 'janela da politica deve ser positiva e de no maximo 90 dias',
  });
export type CoveragePolicy = z.infer<typeof coveragePolicySchema>;

/** Mesmas defesas do arquivo de perfis: regular, nao-symlink, <=64 KiB, sem escrita por grupo/outros. Invalido = sem cobertura. */
export async function readCoveragePolicy(filename: string | undefined): Promise<CoveragePolicy | null> {
  if (!filename) return null;
  try {
    const stat = await lstat(filename);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 65536 || (process.platform !== 'win32' && stat.mode & 0o022)) return null;
    return coveragePolicySchema.parse(JSON.parse(await readFile(filename, 'utf8')));
  } catch {
    return null;
  }
}

export interface CoverageFacts {
  /** Ultimo sysName/sysDescr observado por SNMP (ausente = nunca observado). */
  platform?: { sysName: string | null; sysDescr: string | null } | null;
  /** Estado MPLS persistido: `false` = o equipamento nao oferece VSI; `null`/ausente = desconhecido. */
  vsiSupported?: boolean | null;
  /**
   * O host tem perfil de mitigacao em modo AUTO (AUTO CONTINUO)? `true` = critico (bloqueado); `false` = nao tem;
   * `null`/ausente = DESCONHECIDO (consulta falhou ou nao foi feita) => fail-closed (decisao humana).
   */
  autoMitigation?: boolean | null;
}

export interface CoverageContext {
  policy: CoveragePolicy | null;
  denied: ReadonlySet<string>;
  /** Perfis do arquivo explicito (o piloto): vencem a derivacao. */
  explicitProfiles: readonly VsiMcpAccessProfile[];
  now: number;
}

export interface CoverageAssessment {
  hostId: string;
  status: VsiMcpCoverageStatus;
  reason: VsiMcpCoverageReason;
  family: string | null;
  release: string | null;
  model: string | null;
  /** Perfil a usar (explicito ou derivado) — so quando `status === 'ELIGIBLE'`. */
  profile: VsiMcpAccessProfile | null;
}

export const COVERAGE_MESSAGES: Readonly<Record<VsiMcpCoverageReason, string>> = {
  EXPLICIT_PROFILE: 'Perfil MCP explícito vigente.',
  EXPLICIT_PROFILE_EXPIRED: 'Perfil MCP explícito expirado: o arquivo de perfis continua sendo a única fonte deste equipamento (renovar lá).',
  DERIVED_PROFILE: 'Elegível: perfil derivado do inventário pela política de cobertura vigente.',
  HOST_DENIED: 'Equipamento excluído do diagnóstico VSI (lista de exclusão; ex.: roteador do AUTO).',
  CRITICAL_HOST: 'Equipamento crítico (classificação explícita ou AUTO CONTÍNUO): diagnóstico VSI bloqueado.',
  CRITICALITY_UNCLASSIFIED: 'Criticidade não classificada (BGP monitorado ou consulta de AUTO indisponível): exige decisão humana; bloqueado por padrão.',
  SSH_NOT_ENABLED: 'SSH não habilitado no cadastro do equipamento.',
  SSH_CREDENTIAL_MISSING: 'Sem credencial SSH cadastrada para este equipamento.',
  SSH_ENDPOINT_INVALID: 'Endereço SSH do cadastro inválido (esperado IPv4).',
  VENDOR_NOT_SUPPORTED: 'Fabricante sem suporte: o diagnóstico MCP só envia comandos Huawei VRP.',
  DEVICE_TYPE_NOT_SUPPORTED: 'Tipo de equipamento sem suporte (ex.: OLT): não oferece VSI/MPLS.',
  FAMILY_NOT_SUPPORTED: 'Família/modelo Huawei sem suporte nas ferramentas VSI (sem comandos homologados).',
  FAMILY_UNIDENTIFIED: 'Família não identificada: sem sysDescr SNMP recente para confirmar a plataforma.',
  SSH_NOT_PROVEN: 'Conectividade SSH ainda não comprovada pela plataforma (sem conexão bem-sucedida recente): validar o acesso antes de habilitar.',
  NO_VSI_SERVICE: 'Equipamento não oferece VSI/MPLS (estado MPLS do inventário).',
  RELEASE_NOT_VALIDATED: 'Versão (release) sem captura real validada para esta família: validar antes de habilitar.',
  CONTEXT_NOT_DERIVABLE: 'Equipamento usa contexto/virtual-system: exige perfil explícito (prompt do contexto não derivável).',
  PROMPT_NOT_DERIVABLE: 'Prompt VRP não derivável do nome do equipamento.',
  COVERAGE_NOT_CONFIGURED: 'Compatível, mas a política de cobertura não está configurada.',
  COVERAGE_EXPIRED: 'Compatível, mas a política de cobertura expirou ou ainda não está vigente.',
  FAMILY_NOT_ENABLED: 'Compatível, mas a família não está habilitada na política de cobertura.',
  NOT_IN_ALLOWLIST: 'Compatível, mas o equipamento não está na allowlist da política de cobertura.',
  HOST_KEY_NOT_PINNED: 'Compatível e na allowlist, mas a chave SSH do equipamento ainda não foi fixada (fingerprint).',
};

const result = (
  host: Pick<HostRecord, 'id'>,
  status: VsiMcpCoverageStatus,
  reason: VsiMcpCoverageReason,
  platform: { family: string | null; release: string | null; model: string | null } = { family: null, release: null, model: null },
  profile: VsiMcpAccessProfile | null = null,
): CoverageAssessment => ({ hostId: host.id, status, reason, family: platform.family, release: platform.release, model: platform.model, profile });

/** O SSH so conta como comprovado se a PROPRIA plataforma conectou com sucesso recentemente (estado persistido; nenhuma conexao nova). */
const SSH_PROOF_MAX_AGE_MS = 7 * 24 * 3600 * 1000;
function sshProven(host: HostRecord, now: number): boolean {
  const health = host.sourceHealth?.SSH;
  const last = health?.lastSuccess ? Date.parse(health.lastSuccess) : Number.NaN;
  return health?.state === 'CONNECTED' && Number.isFinite(last) && now - last <= SSH_PROOF_MAX_AGE_MS;
}

const GENERIC_VENDOR = /^(?:generic|unknown|n\/d)$/i;

/** Avalia UM equipamento. Ordem das portas = ordem de explicacao ao operador (a primeira que falha e o motivo). */
export function assessCoverage(host: HostRecord, facts: CoverageFacts, ctx: CoverageContext): CoverageAssessment {
  // 0. Perfil explicito vigente vence (o piloto continua exatamente como esta). Negado continua negado antes de tudo.
  if (ctx.denied.has(host.id)) return result(host, 'BLOCKED', 'HOST_DENIED');
  // O arquivo de perfis e a UNICA fonte de um host que consta nele: valido => vence; expirado => continua expirado (nunca derivado).
  const own = ctx.explicitProfiles.filter((p) => p.hostId === host.id);
  const explicit = own.filter((p) => Date.parse(p.validFrom) <= ctx.now && Date.parse(p.expiresAt) > ctx.now);
  if (explicit.length > 0) {
    const profile = [...explicit].sort((a, b) => Date.parse(b.expiresAt) - Date.parse(a.expiresAt))[0]!;
    return result(host, 'ELIGIBLE', 'EXPLICIT_PROFILE', { family: profile.family, release: null, model: null }, profile);
  }
  if (own.length > 0) return result(host, 'NOT_ENROLLED', 'EXPLICIT_PROFILE_EXPIRED', { family: own[0]!.family, release: null, model: null });

  // 1. SSH utilizavel no cadastro (a credencial em si nao e lida aqui: so se existe).
  if (!host.sshEnabled || !host.ssh) return result(host, 'NOT_CONFIGURED', 'SSH_NOT_ENABLED');
  if (!host.ssh.credentialConfigured) return result(host, 'NOT_CONFIGURED', 'SSH_CREDENTIAL_MISSING');
  if (isIP(host.ssh.host) !== 4) return result(host, 'NOT_CONFIGURED', 'SSH_ENDPOINT_INVALID');

  // 2. Fabricante / tipo / familia: nunca presumir que todo host suporta os mesmos comandos.
  const vendor = (host.vendor ?? '').trim();
  if (vendor && !GENERIC_VENDOR.test(vendor) && !/huawei/i.test(vendor)) return result(host, 'NOT_SUPPORTED', 'VENDOR_NOT_SUPPORTED');
  if (/^olt$/i.test(host.deviceType)) return result(host, 'NOT_SUPPORTED', 'DEVICE_TYPE_NOT_SUPPORTED');
  const sysDescr = facts.platform?.sysDescr?.trim() || null;
  if (!sysDescr) return result(host, 'NEEDS_VALIDATION', 'FAMILY_UNIDENTIFIED');
  const detected = classifyHuaweiVersion(sysDescr);
  if (detected.family === 'UNKNOWN') {
    // Sem a marca Huawei no sysDescr nao e Huawei VRP, qualquer que seja o cadastro (cadastro generico/desatualizado).
    if (!/huawei/i.test(sysDescr)) return result(host, 'NOT_SUPPORTED', 'VENDOR_NOT_SUPPORTED');
    return result(host, 'NOT_SUPPORTED', 'FAMILY_NOT_SUPPORTED');
  }
  const platform = { family: detected.family as string, release: detected.release, model: detected.model };
  if (!(VSI_MCP_FAMILIES as readonly string[]).includes(detected.family)) return result(host, 'NOT_SUPPORTED', 'FAMILY_NOT_SUPPORTED', platform);
  const family = detected.family as (typeof VSI_MCP_FAMILIES)[number];

  // 2b. Conectividade: a plataforma ja precisa ter conseguido conectar (nao presumir que todo host cadastrado responde).
  if (!sshProven(host, ctx.now)) return result(host, 'NEEDS_VALIDATION', 'SSH_NOT_PROVEN', platform);

  // 3. Roteador critico e servico VSI.
  // Criticidade: AUTO CONTINUO ou classificacao explicita = bloqueado; BGP monitorado so libera se confirmado 'standard'; sem
  // classificacao confiavel (inclusive consulta de AUTO desconhecida) = fail-closed com decisao humana.
  if (facts.autoMitigation === true || ctx.policy?.criticality.critical.includes(host.id)) return result(host, 'BLOCKED', 'CRITICAL_HOST', platform);
  if (facts.autoMitigation !== false) return result(host, 'NEEDS_VALIDATION', 'CRITICALITY_UNCLASSIFIED', platform);
  if (host.bgpMonitoringEnabled && !ctx.policy?.criticality.standard.includes(host.id)) return result(host, 'NEEDS_VALIDATION', 'CRITICALITY_UNCLASSIFIED', platform);
  if (facts.vsiSupported === false) return result(host, 'NOT_APPLICABLE', 'NO_VSI_SERVICE', platform);

  // 4. Politica de cobertura (ADMIN, expirante).
  const policy = ctx.policy;
  if (!policy) return result(host, 'NOT_ENROLLED', 'COVERAGE_NOT_CONFIGURED', platform);
  if (Date.parse(policy.validFrom) > ctx.now || Date.parse(policy.expiresAt) <= ctx.now) return result(host, 'NOT_ENROLLED', 'COVERAGE_EXPIRED', platform);
  const rule = policy.families[family];
  if (!rule) return result(host, 'NOT_ENROLLED', 'FAMILY_NOT_ENABLED', platform);
  if (!detected.release || !rule.allowedReleases.includes(detected.release)) return result(host, 'NEEDS_VALIDATION', 'RELEASE_NOT_VALIDATED', platform);

  // 5. Contexto e prompt (derivados; nunca informados pelo navegador).
  if ((host.ssh.contextCommand ?? '').trim() !== '') return result(host, 'NEEDS_VALIDATION', 'CONTEXT_NOT_DERIVABLE', platform);
  const promptName = (facts.platform?.sysName ?? host.detectedHostname ?? host.name ?? '').trim();
  const prompt = `<${promptName}>`;
  if (!/^<[A-Za-z0-9_.:-]{1,120}>$/.test(prompt)) return result(host, 'NEEDS_VALIDATION', 'PROMPT_NOT_DERIVABLE', platform);

  // 6. Allowlist e fingerprint fixada.
  if (policy.scope.mode === 'ALLOWLIST' && !policy.scope.hostIds.includes(host.id)) return result(host, 'NOT_ENROLLED', 'NOT_IN_ALLOWLIST', platform);
  const pin = policy.hostKeyPins[host.id];
  if (!pin) return result(host, 'NOT_ENROLLED', 'HOST_KEY_NOT_PINNED', platform);

  // 7. Perfil derivado: operacoes = politica ∩ HOMOLOGATED da familia (CANDIDATE nunca entra por politica).
  const homologated = new Set<VsiMcpOperationKind>(homologatedOperations(family));
  const wanted = new Set<VsiMcpOperationKind>(['VERSION', ...(rule.operations ?? [...homologated])]);
  const grant = policy.homologation.find((g) => g.hostId === host.id);
  // Concessao: so operacoes CANDIDATE da familia (NOT_SUPPORTED e as ja homologadas nao entram por aqui).
  const granted = new Set<VsiMcpOperationKind>((grant?.operations ?? []).filter((op) => VSI_CAPABILITY_MATRIX[family][op].status === 'CANDIDATE'));
  const operations = VSI_MCP_OPERATIONS.filter((op) => (wanted.has(op) && homologated.has(op)) || granted.has(op));
  const parsed = vsiMcpProfileSchema.safeParse({
    hostId: host.id,
    endpoint: host.ssh.host,
    port: host.ssh.port,
    username: host.ssh.username,
    context: null,
    fingerprint: pin,
    initialPrompt: prompt,
    expectedPrompt: prompt,
    vendor: 'HUAWEI',
    family,
    disablePagingTemporary: true,
    validFrom: policy.validFrom,
    expiresAt: policy.expiresAt,
    operations,
    maxInterfaces: rule.maxInterfaces,
    vlans: grant?.vlans ?? [],
    carrierInterfaces: [],
    eTrunks: [],
  });
  if (!parsed.success || (host.ssh.contextCommand && !isDiagnosticSshContext(host.ssh.contextCommand)))
    return result(host, 'NEEDS_VALIDATION', 'PROMPT_NOT_DERIVABLE', platform);
  return result(host, 'ELIGIBLE', 'DERIVED_PROFILE', platform, parsed.data);
}

/** Avalia todos; mantem a ordem do inventario. */
export function assessAll(hosts: readonly HostRecord[], factsOf: (hostId: string) => CoverageFacts, ctx: CoverageContext): CoverageAssessment[] {
  return hosts.map((host) => assessCoverage(host, factsOf(host.id), ctx));
}

/** Perfis efetivos = explicitos (arquivo) + derivados dos hosts ELIGIBLE que nao tem perfil explicito vigente. */
export function effectiveProfiles(explicit: readonly VsiMcpAccessProfile[], assessments: readonly CoverageAssessment[]): VsiMcpAccessProfile[] {
  const derived = assessments.filter((a) => a.status === 'ELIGIBLE' && a.reason === 'DERIVED_PROFILE' && a.profile).map((a) => a.profile!);
  return [...explicit, ...derived];
}
