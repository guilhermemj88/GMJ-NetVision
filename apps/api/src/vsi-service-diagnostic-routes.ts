import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { adaptLegacyVsiDiagnostic, type AuthUser, type VsiDiagnosticResult } from '@gmj/shared';
import { z } from 'zod';
import { hostIdSchema, interfaceNameSchema, vsiNameSchema } from './infrastructure/mpls/vsi-mcp/contracts';
import { VSI_SERVICE_LIMITS, VsiServiceError, type VsiServiceDiagnosticService } from './infrastructure/mpls/vsi-service/service';

/**
 * Rotas DEV do diagnostico VSI/VPLS por servico (contrato `VsiServiceDiagnosis`).
 *
 *   GET  /api/vsi-service-diagnostics/status
 *   POST /api/vsi-service-diagnostics                         executa (motor VSI/MCP, um PE por aprovacao)
 *   GET  /api/vsi-service-diagnostics/:runId                  resultado guardado em memoria
 *   GET  /api/vsi-service-diagnostics/legacy/:hostId/:vsiId/:diagnosticId   job do LEGADO convertido
 *
 * Default DESLIGADO: so com VSI_SERVICE_DIAGNOSTIC_ENABLED=true. A execucao exige ainda
 * VSI_MCP_ENABLED=true (sem ele `service` e null e o POST responde 503). Nenhuma rota existente
 * muda e a aba operacional nao consome estas rotas.
 */
export function vsiServiceDiagnosticEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return (env.VSI_SERVICE_DIAGNOSTIC_ENABLED ?? '').trim().toLowerCase() === 'true';
}

const runBody = z
  .object({
    vsiName: vsiNameSchema,
    endpoints: z
      .array(
        z
          .object({
            hostId: hostIdSchema,
            approvalId: z.uuid().optional(),
            interfaces: z.array(interfaceNameSchema).min(1).max(8).optional(),
            vlanId: z.number().int().min(1).max(4094).optional(),
            carrierInterfaces: z.array(interfaceNameSchema).min(1).max(4).optional(),
            eTrunkIds: z.array(z.number().int().min(1).max(16)).min(1).max(4).optional(),
          })
          .strict(),
      )
      .min(1)
      .max(VSI_SERVICE_LIMITS.requestedEndpoints),
    includeMac: z.boolean().optional(),
    homologation: z.boolean().optional(),
  })
  .strict();

export function registerVsiServiceDiagnosticRoutes(
  app: FastifyInstance,
  service: VsiServiceDiagnosticService | null,
  legacy: { get(diagnosticId: string, hostId: string, vsiId: string): VsiDiagnosticResult } | null,
  currentUser: (request: FastifyRequest) => Promise<AuthUser | null>,
  env: NodeJS.ProcessEnv = process.env,
): void {
  const enabled = vsiServiceDiagnosticEnabled(env);
  const user = async (request: FastifyRequest, reply: FastifyReply): Promise<AuthUser | null> => {
    const u = await currentUser(request);
    if (!u) void reply.code(401).send({ message: 'Sessão operacional obrigatória' });
    return u;
  };

  app.get('/api/vsi-service-diagnostics/status', async (request, reply) => {
    if (!(await user(request, reply))) return reply;
    return reply.send({ enabled, engineAvailable: enabled && service !== null, legacyAvailable: enabled && legacy !== null });
  });

  if (!enabled) {
    const disabled = async (_request: FastifyRequest, reply: FastifyReply) =>
      reply.code(503).send({ message: 'Diagnóstico VSI por serviço desabilitado (VSI_SERVICE_DIAGNOSTIC_ENABLED!=true).', enabled: false });
    app.post('/api/vsi-service-diagnostics', disabled);
    app.get('/api/vsi-service-diagnostics/:runId', disabled);
    app.get('/api/vsi-service-diagnostics/legacy/:hostId/:vsiId/:diagnosticId', disabled);
    return;
  }

  const fail = (reply: FastifyReply, error: unknown): FastifyReply => {
    if (error instanceof VsiServiceError) return reply.code(error.httpStatus).send({ message: error.message, code: error.code });
    throw error;
  };

  app.post('/api/vsi-service-diagnostics', async (request, reply) => {
    const u = await user(request, reply);
    if (!u) return reply;
    if (!['ADMIN', 'OPERATOR'].includes(u.role)) return reply.code(403).send({ message: 'Execução exige ADMIN ou OPERATOR' });
    if (!service) return reply.code(503).send({ message: 'Motor VSI/MCP desabilitado (VSI_MCP_ENABLED!=true).', enabled: false });
    const body = runBody.parse(request.body ?? {});
    try {
      return reply.send(await service.run(body, u));
    } catch (error) {
      return fail(reply, error);
    }
  });

  app.get('/api/vsi-service-diagnostics/legacy/:hostId/:vsiId/:diagnosticId', async (request, reply) => {
    if (!(await user(request, reply))) return reply;
    if (!legacy) return reply.code(503).send({ message: 'Diagnóstico legado indisponível nesta instalação.' });
    const p = z.object({ hostId: z.string().min(1), vsiId: z.string().min(1), diagnosticId: z.uuid() }).strict().parse(request.params);
    // Mesmo resultado que a rota legada devolve, so convertido de formato: evidencias, probes e veredito intactos.
    return reply.send(adaptLegacyVsiDiagnostic(legacy.get(p.diagnosticId, p.hostId, p.vsiId)));
  });

  app.get('/api/vsi-service-diagnostics/:runId', async (request, reply) => {
    if (!(await user(request, reply))) return reply;
    if (!service) return reply.code(503).send({ message: 'Motor VSI/MCP desabilitado (VSI_MCP_ENABLED!=true).', enabled: false });
    const { runId } = z.object({ runId: z.uuid() }).strict().parse(request.params);
    try {
      return reply.send(service.get(runId));
    } catch (error) {
      return fail(reply, error);
    }
  });
}
