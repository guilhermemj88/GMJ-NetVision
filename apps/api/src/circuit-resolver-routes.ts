/**
 * Resolucao automatica de circuitos — SOMENTE LEITURA.
 *
 *   POST /api/circuits/resolve
 *     { query?: string, peerAddress?: string, deviceId?: string }
 *
 * Responde com o circuito identificado (ou AMBIGUO / NAO ENCONTRADO) a partir do
 * inventario persistido e de SNMP somente leitura. NUNCA abre SSH, nunca executa
 * comando no equipamento, nunca expoe credenciais. RBAC: ADMIN/OPERATOR
 * (VIEWER -> 403). `Cache-Control: no-store`. Isolamento: apenas o banco desta
 * instalacao (operadora).
 */
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { AuthUser } from '@gmj/shared';
import type { CircuitResolverService } from './application/circuit-resolver-service';

export interface CircuitResolverRoutesDeps {
  service: Pick<CircuitResolverService, 'resolve'>;
  currentUser: (request: FastifyRequest) => Promise<AuthUser | null>;
  operatorName?: string;
}

const ALLOWED_ROLES: ReadonlySet<string> = new Set(['ADMIN', 'OPERATOR']);

const bodySchema = z
  .object({
    query: z.string().trim().min(1).max(120).optional(),
    peerAddress: z.string().trim().min(2).max(45).optional(),
    deviceId: z.string().trim().min(1).max(80).optional(),
  })
  .strict()
  .refine((value) => Boolean(value.query || value.peerAddress), {
    message: 'Informe query ou peerAddress',
  });

export function registerCircuitResolverRoutes(app: FastifyInstance, deps: CircuitResolverRoutesDeps): void {
  app.post('/api/circuits/resolve', { bodyLimit: 2 * 1024 }, async (request: FastifyRequest, reply: FastifyReply) => {
    reply.header('cache-control', 'no-store');
    const user = await deps.currentUser(request);
    if (!user) return reply.code(401).send({ message: 'Não autenticado' });
    if (!ALLOWED_ROLES.has(user.role)) {
      return reply.code(403).send({ code: 'FORBIDDEN', message: 'Perfil sem permissão para resolver circuitos' });
    }
    const body = bodySchema.safeParse(request.body ?? {});
    if (!body.success) {
      return reply.code(400).send({ code: 'CIRCUIT_RESOLVE_REQUEST_INVALID', message: 'Pedido inválido' });
    }
    const result = await deps.service.resolve({
      ...(body.data.query ? { query: body.data.query } : {}),
      ...(body.data.peerAddress ? { peerAddress: body.data.peerAddress } : {}),
      ...(body.data.deviceId ? { deviceId: body.data.deviceId } : {}),
    });
    request.log.info(
      {
        status: result.status,
        candidates: result.candidates.length,
        deviceId: result.circuit?.device.id ?? null,
        sshUsed: result.circuit?.verification.ssh.used ?? false,
      },
      'circuit resolve',
    );
    return result;
  });
}
