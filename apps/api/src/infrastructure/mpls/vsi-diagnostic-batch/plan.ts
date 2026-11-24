import { createHash } from 'node:crypto';
import type { CoverageFacts } from '../vsi-mcp/coverage-policy';
import type { VsiAccessProfile } from '../vsi-diagnostic-ssh';
import {
  assessHumanDiagnostic,
  HUMAN_BATCH_OPERATIONS,
  HUMAN_HOMOLOGATED_PLATFORMS,
  profileIdentity,
  type BatchContext,
  type BatchHost,
  type BatchReason,
  type HumanAssessment,
  type HumanPlatform,
} from './eligibility';

export type TrustedKeySource = 'HUMAN_PROFILE' | 'MCP_PROFILE' | 'H2_POLICY_PIN' | 'BATCH_PROFILE';
/** Impressao digital JA confirmada por outra fonte de confianca existente (nunca capturada aqui). */
export interface TrustedHostKey {
  hostId: string;
  endpoint: string;
  port: number;
  fingerprint: string;
  source: TrustedKeySource;
}

/** Perfil do diagnostico humano SEM os campos que dependem de confirmacao ou de tempo (impressao digital e validade). */
export interface DraftProfile {
  hostId: string;
  endpoint: string;
  port: number;
  username: string;
  context: null;
  initialPrompt: string;
  expectedPrompt: string;
  routingContext: 'GLOBAL';
  platform: HumanPlatform;
  firmwareEvidence: string;
  vendor: 'HUAWEI';
  disablePagingTemporary: true;
  operations: string[];
}

export type BatchAction = 'GRANT' | 'RENEW' | 'UPDATE' | 'REVOKE' | 'KEEP' | 'MANUAL' | 'EXCLUDED';
export const ACTIONABLE_ACTIONS: ReadonlySet<BatchAction> = new Set(['GRANT', 'RENEW', 'UPDATE', 'REVOKE']);

export interface HostKeyState {
  state: 'TRUSTED' | 'NEEDS_CONFIRMATION' | 'NOT_APPLICABLE';
  source: TrustedKeySource | null;
  fingerprint: string | null;
  note: string | null;
}
export interface DiffEntry {
  field: string;
  from: unknown;
  to: unknown;
}
export interface PlanItem {
  hostId: string;
  name: string;
  action: BatchAction;
  actionable: boolean;
  assessment: HumanAssessment;
  draft: DraftProfile | null;
  hostKey: HostKeyState;
  /** `ACTIVE_ON_APPROVAL` = ja tem chave confiavel; `PENDING_HOST_KEY` = so ativa depois da confirmacao da chave. */
  activation: 'ACTIVE_ON_APPROVAL' | 'PENDING_HOST_KEY' | 'NONE';
  existing: { source: 'MANUAL' | 'BATCH' | null; validUntil: string | null };
  diff: DiffEntry[];
  note: string | null;
}
export interface BatchPlan {
  generatedAt: string;
  ttlDays: number;
  planHash: string;
  summary: {
    total: number;
    eligible: number;
    notEligible: number;
    byReason: Partial<Record<BatchReason, number>>;
    byAction: Partial<Record<BatchAction, number>>;
    /** Equipamentos sem suporte de comandos no motor humano (fabricante/familia/release/tipo/familia nao identificada). */
    withoutCommandSupport: Array<{ hostId: string; name: string; reason: BatchReason }>;
    hostKeyTrusted: number;
    hostKeyNeedsConfirmation: number;
  };
  items: PlanItem[];
}

export interface PlanInput {
  hosts: readonly BatchHost[];
  facts: (hostId: string) => CoverageFacts;
  ctx: BatchContext;
  /** Perfis do arquivo MANUAL do diagnostico humano (nunca alterados por lote). */
  manualProfiles: readonly VsiAccessProfile[];
  /** Perfis hoje ativos DESTE mecanismo de lote. */
  batchProfiles: readonly VsiAccessProfile[];
  trustedKeys: readonly TrustedHostKey[];
  ttlDays: number;
  /** Janela, antes da expiracao, em que um perfil do lote passa a propor RENOVACAO. */
  renewBeforeMs?: number;
}

const COMMAND_SUPPORT_REASONS: ReadonlySet<BatchReason> = new Set([
  'VENDOR_NOT_SUPPORTED',
  'DEVICE_TYPE_NOT_SUPPORTED',
  'FAMILY_UNIDENTIFIED',
  'FAMILY_NOT_SUPPORTED',
  'RELEASE_NOT_HOMOLOGATED',
]);

export const MAX_TTL_DAYS = 30;

function draftOf(host: BatchHost, a: HumanAssessment): DraftProfile {
  const evidence = `Inventário SNMP (sysDescr): ${a.versionEvidence ?? a.family ?? 'plataforma'} — confirmação ao vivo pelo display version no 1º uso`.slice(0, 240);
  return {
    hostId: host.id,
    endpoint: host.ssh!.host,
    port: host.ssh!.port,
    username: host.ssh!.username,
    context: null,
    initialPrompt: `<${host.name}>`,
    expectedPrompt: `<${host.name}>`,
    routingContext: 'GLOBAL',
    platform: a.platform!,
    firmwareEvidence: evidence,
    vendor: 'HUAWEI',
    disablePagingTemporary: true,
    operations: [...HUMAN_BATCH_OPERATIONS],
  };
}

const KEY_PRIORITY: Record<TrustedKeySource, number> = { BATCH_PROFILE: 0, HUMAN_PROFILE: 1, H2_POLICY_PIN: 2, MCP_PROFILE: 3 };

function hostKeyFor(draft: DraftProfile, keys: readonly TrustedHostKey[]): HostKeyState {
  const same = keys.filter((k) => k.hostId === draft.hostId && k.endpoint === draft.endpoint && k.port === draft.port);
  const distinct = [...new Set(same.map((k) => k.fingerprint))];
  if (distinct.length > 1)
    return { state: 'NEEDS_CONFIRMATION', source: null, fingerprint: null, note: 'Fontes de confiança com impressões digitais DIVERGENTES: confirmar manualmente.' };
  if (distinct.length === 1) {
    const best = [...same].sort((a, b) => KEY_PRIORITY[a.source] - KEY_PRIORITY[b.source])[0]!;
    return { state: 'TRUSTED', source: best.source, fingerprint: best.fingerprint, note: null };
  }
  return { state: 'NEEDS_CONFIRMATION', source: null, fingerprint: null, note: 'Chave SSH ainda não confirmada por fonte independente.' };
}

const NO_KEY: HostKeyState = { state: 'NOT_APPLICABLE', source: null, fingerprint: null, note: null };

export function buildBatchPlan(input: PlanInput): BatchPlan {
  const ttlDays = Math.min(MAX_TTL_DAYS, Math.max(1, Math.trunc(input.ttlDays)));
  const renewBefore = input.renewBeforeMs ?? 48 * 3600 * 1000;
  const now = input.ctx.now;
  const items: PlanItem[] = [];
  for (const host of input.hosts) {
    const assessment = assessHumanDiagnostic(host, input.facts(host.id), input.ctx);
    const manual = input.manualProfiles.filter((p) => p.hostId === host.id);
    const batch = input.batchProfiles.filter((p) => p.hostId === host.id);
    const base = { hostId: host.id, name: host.name, assessment, existing: { source: null as 'MANUAL' | 'BATCH' | null, validUntil: null as string | null } };
    const item = (
      action: BatchAction,
      extra: Partial<Pick<PlanItem, 'draft' | 'hostKey' | 'activation' | 'diff' | 'note' | 'existing'>> = {},
    ): PlanItem => ({
      ...base,
      action,
      actionable: ACTIONABLE_ACTIONS.has(action),
      draft: null,
      hostKey: NO_KEY,
      activation: 'NONE',
      diff: [],
      note: null,
      ...extra,
    });

    if (manual.length > 0) {
      const latest = [...manual].sort((a, b) => Date.parse(b.expiresAt) - Date.parse(a.expiresAt))[0]!;
      const note = assessment.eligible
        ? 'Gerenciado pelo arquivo manual do diagnóstico humano: o lote não altera nem duplica.'
        : `Possui perfil manual, mas o equipamento não é elegível (${assessment.primaryReason}): revisar o arquivo manual.`;
      items.push(item('MANUAL', { existing: { source: 'MANUAL', validUntil: latest.expiresAt }, note }));
      continue;
    }
    const current = [...batch].sort((a, b) => Date.parse(b.expiresAt) - Date.parse(a.expiresAt))[0] ?? null;
    const existing = { source: current ? ('BATCH' as const) : null, validUntil: current?.expiresAt ?? null };
    if (!assessment.eligible) {
      items.push(
        current
          ? item('REVOKE', { existing, note: `Perfil do lote vigente, mas o equipamento deixou de ser elegível (${assessment.primaryReason}): propor revogação.` })
          : item('EXCLUDED', { existing }),
      );
      continue;
    }
    const draft = draftOf(host, assessment);
    let hostKey = hostKeyFor(draft, input.trustedKeys);
    const activation = (hk: HostKeyState) => (hk.state === 'TRUSTED' ? 'ACTIVE_ON_APPROVAL' : 'PENDING_HOST_KEY');
    if (!current) {
      items.push(item('GRANT', { draft, hostKey, activation: activation(hostKey), existing }));
      continue;
    }
    // Existe perfil do lote: compara a identidade derivada do inventario.
    const before = profileIdentity(current);
    const after = profileIdentity({ ...draft });
    const diff: DiffEntry[] = (Object.keys(after) as Array<keyof typeof after>)
      .filter((k) => JSON.stringify(before[k]) !== JSON.stringify(after[k]))
      .map((k) => ({ field: k, from: before[k], to: after[k] }));
    if (diff.length > 0) {
      // Mudou endpoint/porta/usuario/plataforma/prompt: a chave anterior nao vale para outro endpoint.
      hostKey = hostKeyFor(draft, input.trustedKeys);
      items.push(item('UPDATE', { draft, hostKey, activation: activation(hostKey), diff, existing, note: 'Cadastro do inventário divergiu do perfil vigente do lote.' }));
      continue;
    }
    hostKey = { state: 'TRUSTED', source: 'BATCH_PROFILE', fingerprint: current.fingerprint, note: null };
    const remaining = Date.parse(current.expiresAt) - now;
    items.push(
      remaining <= renewBefore
        ? item('RENEW', { draft, hostKey, activation: 'ACTIVE_ON_APPROVAL', existing, note: remaining <= 0 ? 'Perfil do lote expirado.' : 'Perfil do lote perto de expirar.' })
        : item('KEEP', { existing }),
    );
  }
  items.sort((a, b) => a.name.localeCompare(b.name) || a.hostId.localeCompare(b.hostId));

  const byReason: BatchPlan['summary']['byReason'] = {};
  const byAction: BatchPlan['summary']['byAction'] = {};
  const withoutCommandSupport: BatchPlan['summary']['withoutCommandSupport'] = [];
  let eligible = 0;
  let trusted = 0;
  let needs = 0;
  for (const it of items) {
    byAction[it.action] = (byAction[it.action] ?? 0) + 1;
    if (it.assessment.eligible) eligible++;
    else {
      const r = it.assessment.primaryReason!;
      byReason[r] = (byReason[r] ?? 0) + 1;
      // "sem suporte de comandos" vale para QUALQUER motivo tecnico, mesmo quando outro motivo (ex.: BGP) aparece primeiro.
      const technical = it.assessment.reasons.find((x) => COMMAND_SUPPORT_REASONS.has(x));
      if (technical) withoutCommandSupport.push({ hostId: it.hostId, name: it.name, reason: technical });
    }
    if (it.hostKey.state === 'TRUSTED' && it.actionable) trusted++;
    if (it.hostKey.state === 'NEEDS_CONFIRMATION' && it.actionable) needs++;
  }
  const canonical = items.map((it) => ({
    h: it.hostId,
    a: it.action,
    d: it.draft,
    k: [it.hostKey.state, it.hostKey.source, it.hostKey.fingerprint],
    r: it.assessment.reasons,
  }));
  const planHash = createHash('sha256').update(JSON.stringify({ ttlDays, canonical })).digest('hex');
  return {
    generatedAt: new Date(now).toISOString(),
    ttlDays,
    planHash,
    summary: { total: items.length, eligible, notEligible: items.length - eligible, byReason, byAction, withoutCommandSupport, hostKeyTrusted: trusted, hostKeyNeedsConfirmation: needs },
    items,
  };
}

/** Referencia cruzada: o catalogo de plataformas e o que o runner aceita (teste garante a paridade). */
export const HOMOLOGATED_FAMILIES = Object.values(HUMAN_HOMOLOGATED_PLATFORMS).map((p) => p.family);
