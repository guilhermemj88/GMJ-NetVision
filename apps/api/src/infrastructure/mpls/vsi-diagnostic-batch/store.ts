import { createHash, randomUUID } from 'node:crypto';
import { appendFile, mkdir, readFile, readdir, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { parseVsiAccessProfile, type VsiAccessProfile } from '../vsi-diagnostic-ssh';
import { ACTIONABLE_ACTIONS, type BatchAction, type BatchPlan, type DraftProfile, type TrustedKeySource } from './plan';

/**
 * ARMAZEM DAS AUTORIZACOES EM LOTE do diagnostico humano (arquivos 0600 em diretorio 0700; escrita atomica; trilha de auditoria
 * encadeada por hash). NAO toca o arquivo manual de perfis nem nenhum perfil MCP: o lote vive em `profiles.json` proprio, que o
 * leitor efetivo une ao manual (o manual sempre vence). Nada aqui abre SSH nem le credenciais.
 */
export class BatchError extends Error {
  constructor(
    readonly code:
      | 'PLAN_STALE'
      | 'REASON_REQUIRED'
      | 'NOTHING_SELECTED'
      | 'HOST_NOT_ACTIONABLE'
      | 'HOST_DENIED'
      | 'DUPLICATE_BATCH'
      | 'BATCH_NOT_FOUND'
      | 'HOST_NOT_IN_BATCH'
      | 'NOT_PENDING_HOST_KEY'
      | 'FINGERPRINT_INVALID'
      | 'APPROVAL_EXPIRED'
      | 'INVALID_PROFILE'
      | 'TOO_MANY_HOSTS'
      | 'UNAUTHENTICATED'
      | 'FORBIDDEN',
    message: string,
    readonly statusCode: number,
  ) {
    super(message);
  }
}

export type BatchHostState = 'ACTIVE' | 'PENDING_HOST_KEY' | 'REVOKED' | 'SUPERSEDED';
export type HostKeyMethod = 'PIN_CAPTURE' | 'INDEPENDENT_CONSOLE' | 'OFFLINE_PUBKEY_FINGERPRINT';
export interface BatchHostRecord {
  hostId: string;
  name: string;
  action: BatchAction;
  draft: DraftProfile | null;
  state: BatchHostState;
  hostKey: { fingerprint: string | null; source: TrustedKeySource | 'CONFIRMED_BY_ADMIN' | null; confirmedBy?: string; confirmedAt?: string; method?: HostKeyMethod };
  validFrom: string | null;
  expiresAt: string | null;
  /** Perfil do lote que esta aprovacao substituiu (para a reversao restaurar). */
  replaced: VsiAccessProfile | null;
  revokedAt?: string;
  revokedBy?: string;
}
export interface BatchRecord {
  batchId: string;
  planHash: string;
  ttlDays: number;
  createdAt: string;
  approvedBy: string;
  reason: string;
  status: 'APPROVED' | 'PARTIALLY_REVERTED' | 'REVERTED';
  hosts: BatchHostRecord[];
}

interface ProfilesFile {
  version: 1;
  profiles: unknown[];
  provenance: Record<string, { batchId: string; at: string }>;
}
const EMPTY: ProfilesFile = { version: 1, profiles: [], provenance: {} };
export const FINGERPRINT = /^SHA256:[A-Za-z0-9+/]{43}=?$/;
const PENDING_MAX_MS = 14 * 24 * 3600 * 1000;

export interface BatchStoreOptions {
  /** Defesa em profundidade: equipamentos excluidos nunca ganham perfil, mesmo com plano adulterado. */
  isHostDenied?: (hostId: string) => boolean;
}

export class VsiDiagnosticBatchStore {
  private chain: Promise<unknown> = Promise.resolve();
  constructor(
    private readonly dir: string,
    private readonly options: BatchStoreOptions = {},
  ) {}

  private serial<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.chain.then(fn, fn);
    this.chain = run.catch(() => undefined);
    return run;
  }
  private get profilesPath() {
    return join(this.dir, 'profiles.json');
  }
  private get auditPath() {
    return join(this.dir, 'audit.jsonl');
  }
  private batchPath(id: string) {
    return join(this.dir, 'batches', `${id}.json`);
  }
  private async ensure() {
    await mkdir(join(this.dir, 'batches'), { recursive: true, mode: 0o700 });
  }
  private async atomic(path: string, content: string) {
    const tmp = `${path}.${randomUUID()}.tmp`;
    await writeFile(tmp, content, { mode: 0o600 });
    await rename(tmp, path);
  }
  private async readProfilesFile(): Promise<ProfilesFile> {
    try {
      const parsed = JSON.parse(await readFile(this.profilesPath, 'utf8')) as Partial<ProfilesFile>;
      return {
        version: 1,
        profiles: Array.isArray(parsed.profiles) ? parsed.profiles : [],
        provenance: parsed.provenance && typeof parsed.provenance === 'object' ? parsed.provenance : {},
      };
    } catch {
      return { ...EMPTY, profiles: [], provenance: {} };
    }
  }
  /** Perfis ativos do lote; cada entrada e validada isoladamente (uma invalida nao derruba as demais). */
  async readProfiles(): Promise<VsiAccessProfile[]> {
    const file = await this.readProfilesFile();
    const out: VsiAccessProfile[] = [];
    for (const entry of file.profiles) {
      try {
        out.push(parseVsiAccessProfile(entry));
      } catch {
        /* entrada invalida ignorada: nunca ativa */
      }
    }
    return out;
  }
  private async appendAudit(event: Record<string, unknown>) {
    let prev = '';
    try {
      const lines = (await readFile(this.auditPath, 'utf8')).split('\n').filter(Boolean);
      prev = createHash('sha256').update(lines.at(-1) ?? '').digest('hex');
    } catch {
      prev = createHash('sha256').update('').digest('hex');
    }
    await appendFile(this.auditPath, JSON.stringify({ ts: new Date().toISOString(), ...event, prev }) + '\n', { mode: 0o600 });
  }
  async auditTrail(): Promise<Array<Record<string, unknown>>> {
    try {
      return (await readFile(this.auditPath, 'utf8')).split('\n').filter(Boolean).map((l) => JSON.parse(l) as Record<string, unknown>);
    } catch {
      return [];
    }
  }
  /** Verifica o encadeamento (cada linha referencia o hash da anterior). */
  async verifyAuditChain(): Promise<boolean> {
    let raw: string[];
    try {
      raw = (await readFile(this.auditPath, 'utf8')).split('\n').filter(Boolean);
    } catch {
      return true;
    }
    let prev = createHash('sha256').update('').digest('hex');
    for (const line of raw) {
      if ((JSON.parse(line) as { prev: string }).prev !== prev) return false;
      prev = createHash('sha256').update(line).digest('hex');
    }
    return true;
  }
  async list(): Promise<BatchRecord[]> {
    try {
      const names = (await readdir(join(this.dir, 'batches'))).filter((n) => n.endsWith('.json'));
      const rows = await Promise.all(names.map(async (n) => JSON.parse(await readFile(join(this.dir, 'batches', n), 'utf8')) as BatchRecord));
      return rows.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    } catch {
      return [];
    }
  }
  async get(batchId: string): Promise<BatchRecord> {
    if (!/^[0-9a-f-]{36}$/.test(batchId)) throw new BatchError('BATCH_NOT_FOUND', 'Lote inexistente', 404);
    try {
      return JSON.parse(await readFile(this.batchPath(batchId), 'utf8')) as BatchRecord;
    } catch {
      throw new BatchError('BATCH_NOT_FOUND', 'Lote inexistente', 404);
    }
  }

  private toProfile(draft: DraftProfile, fingerprint: string, validFrom: string, expiresAt: string): VsiAccessProfile {
    try {
      return parseVsiAccessProfile({ ...draft, fingerprint, validFrom, expiresAt });
    } catch {
      throw new BatchError('INVALID_PROFILE', `Perfil derivado inválido para ${draft.hostId}`, 422);
    }
  }

  /**
   * APROVACAO EM LOTE (ADMIN). `plan` e RECALCULADO pelo chamador a partir do inventario atual; `planHash` e o que o ADMIN revisou.
   * Hash diferente = revisao obsoleta (409). Nada e escrito se qualquer item falhar. A autorizacao de CADA execucao SSH continua
   * sendo a aprovacao one-shot do diagnostico: este lote so concede o perfil.
   */
  approve(input: { plan: BatchPlan; planHash: string; hostIds: string[]; approvedBy: string; reason: string; now?: number }): Promise<BatchRecord> {
    return this.serial(async () => {
      const now = input.now ?? Date.now();
      const reason = input.reason.trim();
      if (reason.length < 10 || reason.length > 240) throw new BatchError('REASON_REQUIRED', 'Justificativa obrigatória (10 a 240 caracteres)', 400);
      if (input.planHash !== input.plan.planHash) throw new BatchError('PLAN_STALE', 'O inventário mudou desde a revisão: gere e revise o plano novamente', 409);
      const ids = [...new Set(input.hostIds)];
      if (ids.length === 0) throw new BatchError('NOTHING_SELECTED', 'Nenhum equipamento selecionado', 400);
      if (ids.length > 100) throw new BatchError('TOO_MANY_HOSTS', 'No máximo 100 equipamentos por lote', 400);
      const selected = ids.map((id) => {
        const item = input.plan.items.find((i) => i.hostId === id);
        if (this.options.isHostDenied?.(id)) throw new BatchError('HOST_DENIED', 'Equipamento excluído do diagnóstico VSI', 403);
        if (!item || !ACTIONABLE_ACTIONS.has(item.action) || !item.assessment.eligible && item.action !== 'REVOKE')
          throw new BatchError('HOST_NOT_ACTIONABLE', `Equipamento ${id} não tem ação aprovável neste plano`, 422);
        return item;
      });
      const existing = await this.list();
      if (existing.some((b) => b.planHash === input.planHash && b.status !== 'REVERTED' && ids.every((id) => b.hosts.some((h) => h.hostId === id && h.state !== 'REVOKED' && h.state !== 'SUPERSEDED'))))
        throw new BatchError('DUPLICATE_BATCH', 'Este plano já foi aprovado para estes equipamentos', 409);

      const file = await this.readProfilesFile();
      const current = new Map<string, VsiAccessProfile>();
      for (const e of file.profiles) {
        try {
          const p = parseVsiAccessProfile(e);
          current.set(p.hostId, p);
        } catch {
          /* ignorada */
        }
      }
      const batchId = randomUUID();
      const validFrom = new Date(now).toISOString();
      const expiresAt = new Date(now + input.plan.ttlDays * 86_400_000).toISOString();
      const hosts: BatchHostRecord[] = [];
      const supersede = new Set<string>();
      for (const item of selected) {
        const replaced = current.get(item.hostId) ?? null;
        if (item.action === 'REVOKE') {
          current.delete(item.hostId);
          supersede.add(item.hostId);
          hosts.push({ hostId: item.hostId, name: item.name, action: 'REVOKE', draft: null, state: 'REVOKED', hostKey: { fingerprint: null, source: null }, validFrom: null, expiresAt: null, replaced, revokedAt: validFrom, revokedBy: input.approvedBy });
          continue;
        }
        const draft = item.draft!;
        if (item.hostKey.state === 'TRUSTED' && item.hostKey.fingerprint) {
          current.set(item.hostId, this.toProfile(draft, item.hostKey.fingerprint, validFrom, expiresAt));
          supersede.add(item.hostId);
          hosts.push({ hostId: item.hostId, name: item.name, action: item.action, draft, state: 'ACTIVE', hostKey: { fingerprint: item.hostKey.fingerprint, source: item.hostKey.source }, validFrom, expiresAt, replaced });
        } else {
          // Sem chave confiavel: o perfil NAO ativa (e o perfil anterior, se divergente, tambem sai: endpoint mudou).
          if (item.action === 'UPDATE') {
            current.delete(item.hostId);
            supersede.add(item.hostId);
          }
          hosts.push({ hostId: item.hostId, name: item.name, action: item.action, draft, state: 'PENDING_HOST_KEY', hostKey: { fingerprint: null, source: null }, validFrom: null, expiresAt: null, replaced: item.action === 'UPDATE' ? replaced : null });
        }
      }
      const record: BatchRecord = { batchId, planHash: input.planHash, ttlDays: input.plan.ttlDays, createdAt: validFrom, approvedBy: input.approvedBy, reason, status: 'APPROVED', hosts };
      await this.ensure();
      await this.atomic(this.batchPath(batchId), JSON.stringify(record, null, 2));
      try {
        const provenance = { ...file.provenance };
        for (const h of hosts) {
          if (h.state === 'ACTIVE') provenance[h.hostId] = { batchId, at: validFrom };
          else if (supersede.has(h.hostId)) delete provenance[h.hostId];
        }
        await this.atomic(this.profilesPath, JSON.stringify({ version: 1, profiles: [...current.values()], provenance }, null, 2));
      } catch (error) {
        await rename(this.batchPath(batchId), `${this.batchPath(batchId)}.aborted`).catch(() => undefined);
        throw error;
      }
      await this.appendAudit({ action: 'BATCH_APPROVED', actor: input.approvedBy, batchId, planHash: input.planHash, reason, hosts: hosts.map((h) => ({ hostId: h.hostId, action: h.action, state: h.state })) });
      return record;
    });
  }

  /** Confirma a chave (feita por ADMIN com fonte independente) e so entao ativa o perfil pendente. */
  confirmHostKey(input: { batchId: string; hostId: string; fingerprint: string; confirmedBy: string; method: HostKeyMethod; now?: number }): Promise<BatchRecord> {
    return this.serial(async () => {
      const now = input.now ?? Date.now();
      if (!FINGERPRINT.test(input.fingerprint)) throw new BatchError('FINGERPRINT_INVALID', 'Impressão digital inválida (esperado SHA256:…)', 400);
      if (this.options.isHostDenied?.(input.hostId)) throw new BatchError('HOST_DENIED', 'Equipamento excluído do diagnóstico VSI', 403);
      const record = await this.get(input.batchId);
      const host = record.hosts.find((h) => h.hostId === input.hostId);
      if (!host) throw new BatchError('HOST_NOT_IN_BATCH', 'Equipamento não consta neste lote', 404);
      if (host.state !== 'PENDING_HOST_KEY' || !host.draft) throw new BatchError('NOT_PENDING_HOST_KEY', 'Este equipamento não está aguardando confirmação de chave', 409);
      if (now - Date.parse(record.createdAt) > PENDING_MAX_MS) throw new BatchError('APPROVAL_EXPIRED', 'A aprovação do lote expirou (14 dias): gere um novo plano', 410);
      const validFrom = new Date(now).toISOString();
      const expiresAt = new Date(now + record.ttlDays * 86_400_000).toISOString();
      const profile = this.toProfile(host.draft, input.fingerprint, validFrom, expiresAt);
      const file = await this.readProfilesFile();
      const profiles = file.profiles.filter((e) => (e as { hostId?: string }).hostId !== input.hostId);
      profiles.push(profile);
      host.state = 'ACTIVE';
      host.validFrom = validFrom;
      host.expiresAt = expiresAt;
      host.hostKey = { fingerprint: input.fingerprint, source: 'CONFIRMED_BY_ADMIN', confirmedBy: input.confirmedBy, confirmedAt: validFrom, method: input.method };
      await this.atomic(this.batchPath(record.batchId), JSON.stringify(record, null, 2));
      await this.atomic(this.profilesPath, JSON.stringify({ version: 1, profiles, provenance: { ...file.provenance, [input.hostId]: { batchId: record.batchId, at: validFrom } } }, null, 2));
      await this.appendAudit({ action: 'HOST_KEY_CONFIRMED', actor: input.confirmedBy, batchId: record.batchId, hostId: input.hostId, method: input.method, fingerprint: input.fingerprint });
      return record;
    });
  }

  /** REVERSAO: remove do lote os perfis deste lote (todos ou os selecionados) e restaura o perfil substituido, se ainda vigente. */
  revert(input: { batchId: string; hostIds?: string[]; revertedBy: string; reason: string; now?: number }): Promise<BatchRecord> {
    return this.serial(async () => {
      const now = input.now ?? Date.now();
      const reason = input.reason.trim();
      if (reason.length < 10 || reason.length > 240) throw new BatchError('REASON_REQUIRED', 'Justificativa obrigatória (10 a 240 caracteres)', 400);
      const record = await this.get(input.batchId);
      const targets = record.hosts.filter((h) => (!input.hostIds || input.hostIds.includes(h.hostId)) && (h.state === 'ACTIVE' || h.state === 'PENDING_HOST_KEY'));
      if (input.hostIds) for (const id of input.hostIds) if (!record.hosts.some((h) => h.hostId === id)) throw new BatchError('HOST_NOT_IN_BATCH', `Equipamento ${id} não consta neste lote`, 404);
      const file = await this.readProfilesFile();
      let profiles = [...file.profiles];
      const provenance = { ...file.provenance };
      const at = new Date(now).toISOString();
      for (const h of targets) {
        if (h.state === 'ACTIVE' && provenance[h.hostId]?.batchId === record.batchId) {
          profiles = profiles.filter((e) => (e as { hostId?: string }).hostId !== h.hostId);
          delete provenance[h.hostId];
          if (h.replaced && Date.parse(h.replaced.expiresAt) > now) {
            profiles.push(h.replaced);
          }
        }
        h.state = 'REVOKED';
        h.revokedAt = at;
        h.revokedBy = input.revertedBy;
      }
      const live = record.hosts.filter((h) => h.state === 'ACTIVE' || h.state === 'PENDING_HOST_KEY').length;
      record.status = live === 0 ? 'REVERTED' : 'PARTIALLY_REVERTED';
      await this.atomic(this.batchPath(record.batchId), JSON.stringify(record, null, 2));
      await this.atomic(this.profilesPath, JSON.stringify({ version: 1, profiles, provenance }, null, 2));
      await this.appendAudit({ action: 'BATCH_REVERTED', actor: input.revertedBy, batchId: record.batchId, reason, hosts: targets.map((h) => h.hostId) });
      return record;
    });
  }
}
