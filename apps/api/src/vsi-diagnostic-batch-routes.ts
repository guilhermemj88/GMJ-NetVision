import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { AuthUser } from '@gmj/shared';
import { z } from 'zod';
import { vsiMcpDeniedHosts } from './infrastructure/mpls/vsi-mcp/access-profile';
import { readVsiAccessProfiles, type VsiAccessProfile } from './infrastructure/mpls/vsi-diagnostic-ssh';
import { buildBatchPlan, type HostKeyPolicy, type TrustedHostKey } from './infrastructure/mpls/vsi-diagnostic-batch/plan';
import { BatchError, VsiDiagnosticBatchStore } from './infrastructure/mpls/vsi-diagnostic-batch/store';
import type { BatchInventorySource } from './infrastructure/mpls/vsi-diagnostic-batch/inventory-source';
import { vsiDiagnosticBatchEnabled } from './infrastructure/mpls/vsi-diagnostic-batch/effective-profiles';

/**
 * AUTORIZACAO EM LOTE DO DIAGNOSTICO HUMANO. Todas as rotas exigem ADMIN e ficam atras de `VSI_DIAGNOSTIC_BATCH_ENABLED` (default
 * desligado: sem a flag nenhuma rota existe e o comportamento e o anterior). O lote concede PERFIS; cada execucao SSH continua exigindo
 * a aprovacao one-shot do diagnostico. Nenhuma rota abre SSH, le credenciais ou toca perfis MCP.
 */
export interface BatchRouteDeps {
  currentUser: (request: FastifyRequest) => Promise<AuthUser | null>;
  store: VsiDiagnosticBatchStore;
  inventory: BatchInventorySource;
  env?: NodeJS.ProcessEnv;
  /** Chaves JA confirmadas por outras fontes (perfis MCP, pins H2); o perfil manual humano e lido aqui. */
  extraTrustedKeys?: () => Promise<TrustedHostKey[]>;
  now?: () => number;
  log?: (obj: Record<string, unknown>, msg: string) => void;
}

const ttl = z.coerce.number().int().min(1).max(30).default(7);
const hostId = z.string().min(1).max(100);

function fromProfiles(profiles: readonly VsiAccessProfile[], source: TrustedHostKey['source']): TrustedHostKey[] {
  // Perfil TOFU nao tem chave fixada: nunca vira "chave confiavel" de outra fonte.
  return profiles.flatMap((p) => (p.fingerprint && p.hostKeyPolicy === undefined ? [{ hostId: p.hostId, endpoint: p.endpoint, port: p.port, fingerprint: p.fingerprint, source }] : []));
}

/**
 * Politica da chave de host dos perfis do LOTE: TOFU (decisao do responsavel, padrao) ou CONFIRMED (confirmacao manual do ADMIN).
 * Vale so para o diagnostico humano; o MCP dedicado nao le esta variavel.
 */
export function vsiDiagnosticHostKeyPolicy(env: NodeJS.ProcessEnv = process.env): HostKeyPolicy {
  return (env.VSI_DIAGNOSTIC_HOST_KEY_POLICY ?? 'TOFU').trim().toUpperCase() === 'CONFIRMED' ? 'CONFIRMED' : 'TOFU';
}

export function registerVsiDiagnosticBatchRoutes(app: FastifyInstance, deps: BatchRouteDeps) {
  const env = deps.env ?? process.env;
  if (!vsiDiagnosticBatchEnabled(env)) return;
  const now = deps.now ?? Date.now;
  const log = deps.log ?? (() => undefined);

  const admin = async (request: FastifyRequest): Promise<AuthUser> => {
    const user = await deps.currentUser(request);
    if (!user) throw new BatchError('UNAUTHENTICATED', 'Sessão operacional obrigatória', 401);
    if (user.role !== 'ADMIN') throw new BatchError('FORBIDDEN', 'Autorização em lote exige ADMIN', 403);
    return user;
  };
  const planFor = async (ttlDays: number, includeMac: boolean, macHomologationHostId?: string) => {
    // Homologacao: sempre 1 dia, um equipamento.
    if (macHomologationHostId !== undefined && ttlDays !== 1)
      throw new BatchError('MAC_HOMOLOGATION_TTL', 'A homologação MAC vale no máximo 1 dia (ttlDays=1)', 400);
    const inventory = await deps.inventory.load();
    const manual = await readVsiAccessProfiles(env.VSI_DIAGNOSTIC_ACCESS_FILE);
    const batchProfiles = await deps.store.readProfiles();
    const trustedKeys = [...fromProfiles(manual, 'HUMAN_PROFILE'), ...fromProfiles(batchProfiles, 'BATCH_PROFILE'), ...((await deps.extraTrustedKeys?.()) ?? [])];
    const plan = buildBatchPlan({
      hosts: inventory.hosts,
      facts: inventory.facts,
      ctx: { denied: vsiMcpDeniedHosts(env), now: now() },
      manualProfiles: manual,
      batchProfiles,
      trustedKeys,
      hostKeyPolicy: vsiDiagnosticHostKeyPolicy(env),
      knownHostKeys: await deps.store.readKnownHostKeys(),
      ttlDays,
      includeMac,
      macHomologationHostId,
    });
    if (macHomologationHostId !== undefined) {
      const item = plan.items.find((i) => i.hostId === macHomologationHostId);
      if (!item?.actionable || !item.draft?.operations.includes('MAC'))
        throw new BatchError(
          'MAC_HOMOLOGATION_UNAVAILABLE',
          item?.action === 'MANUAL'
            ? 'Equipamento gerenciado pelo arquivo manual: a homologação MAC não é feita pelo lote'
            : 'Equipamento inelegível ou sem ação possível para a homologação MAC',
          409,
        );
    }
    return plan;
  };
  const sendError = (error: unknown): never => {
    throw error;
  };

  app.get('/api/diagnostics/batch/plan', async (request) => {
    await admin(request);
    // `includeMac=true` propoe MAC so a releases homologadas; as demais exigem `macHomologationHostId` (um equipamento).
    const { ttlDays, includeMac, macHomologationHostId } = z
      .object({ ttlDays: ttl, includeMac: z.enum(['true', 'false']).optional(), macHomologationHostId: hostId.optional() })
      .strict()
      .parse(request.query ?? {});
    return planFor(ttlDays, includeMac === 'true', macHomologationHostId).catch(sendError);
  });
  app.get('/api/diagnostics/batch', async (request) => {
    await admin(request);
    return (await deps.store.list()).map((b) => ({ batchId: b.batchId, createdAt: b.createdAt, approvedBy: b.approvedBy, status: b.status, planHash: b.planHash, hosts: b.hosts.length, pendingHostKey: b.hosts.filter((h) => h.state === 'PENDING_HOST_KEY').length, active: b.hosts.filter((h) => h.state === 'ACTIVE').length }));
  });
  // Chaves de host aprendidas pelo TOFU (somente impressoes digitais publicas) e revogacao EXPLICITA.
  app.get('/api/diagnostics/batch/host-keys', async (request) => {
    await admin(request);
    return deps.store.readKnownHostKeys();
  });
  app.post('/api/diagnostics/batch/host-keys/revoke', async (request) => {
    const user = await admin(request);
    const body = z.object({ hostId, reason: z.string().min(1).max(240) }).strict().parse(request.body ?? {});
    const known = await deps.store.revokeKnownHostKey({ hostId: body.hostId, revokedBy: user.username, reason: body.reason, now: now() });
    log({ hostId: body.hostId, by: user.username }, 'vsi-diagnostic-batch: chave TOFU revogada');
    return known;
  });
  app.get('/api/diagnostics/batch/audit', async (request) => {
    await admin(request);
    return { chainValid: await deps.store.verifyAuditChain(), events: await deps.store.auditTrail() };
  });
  app.get('/api/diagnostics/batch/:batchId', async (request) => {
    await admin(request);
    return deps.store.get(z.object({ batchId: z.string() }).parse(request.params).batchId);
  });
  app.post('/api/diagnostics/batch/approve', async (request, reply) => {
    const user = await admin(request);
    const body = z
      .object({ planHash: z.string().regex(/^[0-9a-f]{64}$/), hostIds: z.array(hostId).min(1).max(100), reason: z.string().min(1).max(240), ttlDays: ttl, includeMac: z.boolean().optional(), macHomologationHostId: hostId.optional() })
      .strict()
      .parse(request.body ?? {});
    if (body.macHomologationHostId !== undefined && (body.hostIds.length !== 1 || body.hostIds[0] !== body.macHomologationHostId))
      throw new BatchError('MAC_HOMOLOGATION_SINGLE_HOST', 'A aprovação de homologação MAC leva somente o equipamento nomeado', 400);
    const plan = await planFor(body.ttlDays, body.includeMac === true, body.macHomologationHostId); // recalculado AGORA a partir do inventario real; o hash revisado precisa coincidir
    const record = await deps.store.approve({ plan, planHash: body.planHash, hostIds: body.hostIds, approvedBy: user.username, reason: body.reason, now: now() });
    log({ batchId: record.batchId, by: user.username, hosts: record.hosts.length }, 'vsi-diagnostic-batch: lote aprovado');
    return reply.code(201).send(record);
  });
  app.post('/api/diagnostics/batch/:batchId/host-keys', async (request) => {
    const user = await admin(request);
    const { batchId } = z.object({ batchId: z.string() }).parse(request.params);
    const body = z
      .object({ hostId, fingerprint: z.string().min(1).max(100), method: z.enum(['PIN_CAPTURE', 'INDEPENDENT_CONSOLE', 'OFFLINE_PUBKEY_FINGERPRINT']) })
      .strict()
      .parse(request.body ?? {});
    const record = await deps.store.confirmHostKey({ batchId, hostId: body.hostId, fingerprint: body.fingerprint, confirmedBy: user.username, method: body.method, now: now() });
    log({ batchId, hostId: body.hostId, by: user.username }, 'vsi-diagnostic-batch: chave confirmada');
    return record;
  });
  app.post('/api/diagnostics/batch/:batchId/revert', async (request) => {
    const user = await admin(request);
    const { batchId } = z.object({ batchId: z.string() }).parse(request.params);
    const body = z.object({ hostIds: z.array(hostId).min(1).max(100).optional(), reason: z.string().min(1).max(240) }).strict().parse(request.body ?? {});
    const record = await deps.store.revert({ batchId, ...(body.hostIds ? { hostIds: body.hostIds } : {}), revertedBy: user.username, reason: body.reason, now: now() });
    log({ batchId, by: user.username }, 'vsi-diagnostic-batch: lote revertido');
    return record;
  });
}
