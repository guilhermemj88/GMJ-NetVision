import { isIP } from 'node:net';
import { classifyHuaweiVersion } from '../vsi-mcp/platform';
import type { CoverageFacts } from '../vsi-mcp/coverage-policy';
import type { VsiAccessProfile } from '../vsi-diagnostic-ssh';

/**
 * ELEGIBILIDADE DO DIAGNOSTICO HUMANO EM LOTE (somente leitura: nenhuma conexao, nenhuma credencial lida).
 *
 * O motor humano (`InventoryVsiDiagnosticRunner`) so funciona em plataformas HOMOLOGADAS e exige, no perfil, a impressao digital
 * da chave SSH, que o inventario NAO tem. Por isso "UP" e "SSH cadastrado" sao condicoes necessarias, nunca prova de SSH validado:
 * esta avaliacao decide apenas a COMPATIBILIDADE e as exclusoes; a confirmacao da chave e uma etapa separada.
 */

/** Plataformas e releases que o runner humano aceita no `display version` (ver `collectEndpoint`: UNHOMOLOGATED_PLATFORM). */
export const HUMAN_HOMOLOGATED_PLATFORMS = Object.freeze({
  VRP_V200: { family: 'S6730_V200', releases: ['V200R022C00SPC500', 'V200R021C00SPC100'] },
  YUNSHAN_V600: { family: 'S6750_YUNSHAN_V600', releases: ['V600R024C00SPC500'] },
} as const);
export type HumanPlatform = keyof typeof HUMAN_HOMOLOGATED_PLATFORMS;

/** Operacoes PADRAO dos perfis do lote (as que `validate()` do runner exige); todas somente leitura. TRACE e TRUNK nunca entram. */
export const HUMAN_BATCH_BASE_OPERATIONS = Object.freeze(['VERSION', 'LSR', 'LOOPBACKS', 'VSI', 'INTERFACE', 'PING'] as const);

/**
 * Conjunto COMPLETO do lote. `MAC` (aprendizado MAC da VSI selecionada, etapa informativa) e a 7a operacao e e OPCIONAL: so entra
 * num perfil quando o ADMIN pede explicitamente (`includeMac`) ou quando o perfil vigente do lote ja a tem (aprovacao anterior).
 * Conceder, renovar ou atualizar sem esse pedido nunca acrescenta MAC; um perfil de 6 operacoes continua valido (a etapa MAC
 * responde NOT_AUTHORIZED).
 */
export const HUMAN_BATCH_OPERATIONS = Object.freeze([...HUMAN_BATCH_BASE_OPERATIONS, 'MAC'] as const);

export type BatchReason =
  | 'HOST_DENIED'
  | 'CRITICAL_AUTO_ROUTER'
  | 'CRITICALITY_UNKNOWN'
  | 'BGP_ROUTER_NOT_CLASSIFIED'
  | 'DEVICE_NOT_UP'
  | 'SSH_NOT_ENABLED'
  | 'SSH_CREDENTIAL_MISSING'
  | 'SSH_ENDPOINT_INVALID'
  | 'SSH_USERNAME_MISSING'
  | 'SSH_AUTH_NOT_PASSWORD'
  | 'SSH_CONTEXT_UNSUPPORTED'
  | 'VENDOR_NOT_SUPPORTED'
  | 'DEVICE_TYPE_NOT_SUPPORTED'
  | 'FAMILY_UNIDENTIFIED'
  | 'FAMILY_NOT_SUPPORTED'
  | 'RELEASE_NOT_HOMOLOGATED'
  | 'PROMPT_NOT_DERIVABLE'
  | 'NO_VSI_SERVICE';

export const BATCH_REASON_MESSAGES: Readonly<Record<BatchReason, string>> = {
  HOST_DENIED: 'Equipamento na lista de exclusão do diagnóstico VSI (ex.: F1A, roteador do AUTO).',
  CRITICAL_AUTO_ROUTER: 'Roteador com mitigação AUTO: nunca recebe diagnóstico em lote.',
  CRITICALITY_UNKNOWN: 'Criticidade (AUTO) não pôde ser consultada: bloqueado por padrão (fail-closed).',
  BGP_ROUTER_NOT_CLASSIFIED: 'BGP monitorado e sem classificação explícita de criticidade: exige decisão humana.',
  DEVICE_NOT_UP: 'Equipamento não está UP no inventário (UP é necessário, mas não prova SSH).',
  SSH_NOT_ENABLED: 'SSH não habilitado no cadastro do equipamento.',
  SSH_CREDENTIAL_MISSING: 'Sem credencial SSH cadastrada.',
  SSH_ENDPOINT_INVALID: 'Endereço SSH do cadastro inválido (esperado IPv4).',
  SSH_USERNAME_MISSING: 'Usuário SSH ausente no cadastro.',
  SSH_AUTH_NOT_PASSWORD: 'Autenticação por chave privada: o motor humano só usa senha do cofre.',
  SSH_CONTEXT_UNSUPPORTED: 'Equipamento usa contexto/virtual-system: o motor humano exige sessão sem contexto.',
  VENDOR_NOT_SUPPORTED: 'Fabricante sem suporte: o motor humano só envia comandos Huawei VRP.',
  DEVICE_TYPE_NOT_SUPPORTED: 'Tipo de equipamento sem suporte (ex.: OLT): não oferece VSI/MPLS.',
  FAMILY_UNIDENTIFIED: 'Família não identificada: sem sysDescr SNMP recente para confirmar a plataforma.',
  FAMILY_NOT_SUPPORTED: 'Família/modelo sem comandos homologados no motor humano (ex.: NE8000/NE40E, outros).',
  RELEASE_NOT_HOMOLOGATED: 'Versão (release) sem captura real homologada no motor humano.',
  PROMPT_NOT_DERIVABLE: 'Prompt VRP não derivável do nome do equipamento no inventário.',
  NO_VSI_SERVICE: 'Equipamento não oferece VSI/MPLS (estado MPLS do inventário).',
};

/** Subconjunto do HostRecord usado aqui (estrutural: um HostRecord completo e aceito). */
export interface BatchHost {
  id: string;
  name: string;
  status: string;
  vendor?: string | null;
  model?: string | null;
  deviceType: string;
  sshEnabled: boolean;
  ssh: {
    host: string;
    port: number;
    username: string;
    credentialConfigured: boolean;
    authenticationType?: string;
    contextCommand?: string | null;
  } | null;
  bgpMonitoringEnabled?: boolean | undefined;
  sourceHealth?: Partial<Record<string, { state?: string; lastSuccess?: string | null } | undefined>> | undefined;
}

export interface BatchContext {
  denied: ReadonlySet<string>;
  /** Hosts BGP explicitamente classificados como NAO criticos (decisao humana registrada). */
  standardHostIds?: ReadonlySet<string>;
  now: number;
}

export type SshProof = 'RECENT_SSH_SUCCESS' | 'NOT_PROVEN';

export interface HumanAssessment {
  hostId: string;
  name: string;
  eligible: boolean;
  /** Primeiro motivo bloqueante (ordem de explicacao); `null` quando elegivel. */
  primaryReason: BatchReason | null;
  /** Todos os motivos bloqueantes independentes (revisao completa). */
  reasons: BatchReason[];
  family: string | null;
  model: string | null;
  release: string | null;
  platform: HumanPlatform | null;
  /** Texto da linha de versao do sysDescr (evidencia do inventario, nao confirmacao ao vivo). */
  versionEvidence: string | null;
  /** Estado SSH conhecido pela plataforma (informativo): NUNCA equivale a SSH validado para este motor. */
  sshProof: SshProof;
  vsiService: boolean | null;
  notes: string[];
}

const SSH_PROOF_MAX_AGE_MS = 7 * 24 * 3600 * 1000;
const GENERIC_VENDOR = /^(?:generic|unknown|n\/d)$/i;
export const PROMPT_PATTERN = /^<[A-Za-z0-9_.:-]{1,120}>$/;

export function sshProof(host: BatchHost, now: number): SshProof {
  const health = host.sourceHealth?.SSH;
  const last = health?.lastSuccess ? Date.parse(health.lastSuccess) : Number.NaN;
  return health?.state === 'CONNECTED' && Number.isFinite(last) && now - last <= SSH_PROOF_MAX_AGE_MS
    ? 'RECENT_SSH_SUCCESS'
    : 'NOT_PROVEN';
}

/** Avalia UM equipamento. Coleta TODOS os motivos independentes; os dependentes (familia/release) so rodam se a base permitir. */
export function assessHumanDiagnostic(host: BatchHost, facts: CoverageFacts, ctx: BatchContext): HumanAssessment {
  const reasons: BatchReason[] = [];
  const notes: string[] = [];
  const base = {
    hostId: host.id,
    name: host.name,
    family: null as string | null,
    model: null as string | null,
    release: null as string | null,
    platform: null as HumanPlatform | null,
    versionEvidence: null as string | null,
    sshProof: sshProof(host, ctx.now),
    vsiService: facts.vsiSupported ?? null,
  };
  const finish = (): HumanAssessment => ({
    ...base,
    eligible: reasons.length === 0,
    primaryReason: reasons[0] ?? null,
    reasons,
    notes,
  });

  // 1. Exclusoes duras: nunca avaliar mais nada alem do motivo.
  if (ctx.denied.has(host.id)) {
    reasons.push('HOST_DENIED');
    return finish();
  }
  if (facts.autoMitigation === true) reasons.push('CRITICAL_AUTO_ROUTER');
  else if (facts.autoMitigation !== false) reasons.push('CRITICALITY_UNKNOWN');
  else if (host.bgpMonitoringEnabled && !ctx.standardHostIds?.has(host.id)) reasons.push('BGP_ROUTER_NOT_CLASSIFIED');
  // Nao para aqui: a revisao precisa mostrar TAMBEM a incompatibilidade tecnica (ex.: roteador BGP que alem disso nao tem comandos homologados).

  // 2. Estado e cadastro SSH (a credencial em si nunca e lida: so se existe).
  if (host.status !== 'UP') reasons.push('DEVICE_NOT_UP');
  if (!host.sshEnabled || !host.ssh) reasons.push('SSH_NOT_ENABLED');
  else {
    if (!host.ssh.credentialConfigured) reasons.push('SSH_CREDENTIAL_MISSING');
    if (isIP(host.ssh.host) !== 4) reasons.push('SSH_ENDPOINT_INVALID');
    if (!host.ssh.username?.trim()) reasons.push('SSH_USERNAME_MISSING');
    if (host.ssh.authenticationType && host.ssh.authenticationType !== 'PASSWORD') reasons.push('SSH_AUTH_NOT_PASSWORD');
    if ((host.ssh.contextCommand ?? '').trim() !== '') reasons.push('SSH_CONTEXT_UNSUPPORTED');
  }

  // 3. Fabricante, tipo e familia (nunca presumir que todo host suporta os mesmos comandos).
  const vendor = (host.vendor ?? '').trim();
  const huaweiOrGeneric = !vendor || GENERIC_VENDOR.test(vendor) || /huawei/i.test(vendor);
  if (!huaweiOrGeneric) reasons.push('VENDOR_NOT_SUPPORTED');
  else if (/^olt$/i.test(host.deviceType)) reasons.push('DEVICE_TYPE_NOT_SUPPORTED');
  else {
    const sysDescr = facts.platform?.sysDescr?.trim() || null;
    if (!sysDescr) reasons.push('FAMILY_UNIDENTIFIED');
    else {
      const detected = classifyHuaweiVersion(sysDescr);
      if (detected.family === 'UNKNOWN') reasons.push(/huawei/i.test(sysDescr) ? 'FAMILY_NOT_SUPPORTED' : 'VENDOR_NOT_SUPPORTED');
      else {
        base.family = detected.family;
        base.model = detected.model;
        base.release = detected.release;
        base.versionEvidence = detected.matchedLine;
        const entry = (Object.entries(HUMAN_HOMOLOGATED_PLATFORMS) as Array<[HumanPlatform, (typeof HUMAN_HOMOLOGATED_PLATFORMS)[HumanPlatform]]>).find(
          ([, v]) => v.family === detected.family,
        );
        if (!entry) reasons.push('FAMILY_NOT_SUPPORTED');
        else {
          base.platform = entry[0];
          if (!detected.release || !(entry[1].releases as readonly string[]).includes(detected.release)) reasons.push('RELEASE_NOT_HOMOLOGATED');
        }
      }
    }
  }

  // 4. Prompt: o runner exige `<nome do inventario>`.
  if (!PROMPT_PATTERN.test(`<${host.name}>`)) reasons.push('PROMPT_NOT_DERIVABLE');

  // 5. Servico VSI: `false` = nao oferece; desconhecido nao bloqueia (a coleta ao vivo decide), so avisa.
  if (facts.vsiSupported === false) reasons.push('NO_VSI_SERVICE');
  else if (facts.vsiSupported == null) notes.push('Estado MPLS/VSI do inventário desconhecido: a coleta ao vivo decide.');

  if (base.sshProof === 'NOT_PROVEN') notes.push('SSH ainda não comprovado pela plataforma; a chave do equipamento precisa ser confirmada antes de habilitar.');
  notes.push('UP e SSH cadastrado não equivalem a SSH validado para o diagnóstico: a confirmação da chave é etapa separada.');
  return finish();
}

/** Campos do perfil que dependem do inventario (usados para detectar divergencia com um perfil existente). */
export function profileIdentity(
  p: Pick<VsiAccessProfile, 'endpoint' | 'port' | 'username' | 'platform' | 'expectedPrompt'> & { operations: readonly string[] },
) {
  return {
    endpoint: p.endpoint,
    port: p.port,
    username: p.username,
    platform: p.platform ?? null,
    expectedPrompt: p.expectedPrompt,
    // Ordem-insensivel: o que importa e o CONJUNTO de operacoes autorizadas.
    operations: [...p.operations].sort(),
  };
}
