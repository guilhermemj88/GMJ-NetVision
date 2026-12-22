/**
 * Leitura SSH sob demanda (MCP `ssh_read_host`) — SOMENTE LEITURA.
 *
 *   POST /api/hosts/:hostId/ssh/read
 *     { operation: <enum fechado>, params?: { interfaceName?, target?, prefix?, count?, maxHops?, lines?, source?, routingInstance? } }
 *
 * Nenhum texto livre vira comando: a rota aceita apenas a operacao do enum e parametros tipados; o comando
 * executado e o template fixo do fabricante em `ssh-readonly-policy.ts`. A credencial SSH fica no servidor.
 * RBAC: ADMIN/OPERATOR; VIEWER -> 403. Sessao ausente -> 401 (hook global + verificacao local).
 * `Cache-Control: no-store`. Operacao/parametro invalido -> 400; fabricante nao suportado -> 422;
 * SSH desabilitado/sem credencial -> 409; falha de transporte -> 502; limite de concorrencia -> 429.
 */
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { AuthUser } from '@gmj/shared';
import {
  SSH_READONLY_LIMITS,
  SSH_READONLY_OPERATIONS,
} from './infrastructure/ssh/ssh-readonly-policy';
import { SshReadonlyError, type SshReadonlyService } from './infrastructure/ssh/ssh-readonly-service';

export interface SshReadonlyRoutesDeps {
  service: Pick<SshReadonlyService, 'read'>;
  currentUser: (request: FastifyRequest) => Promise<AuthUser | null>;
}

const ALLOWED_ROLES: ReadonlySet<string> = new Set(['ADMIN', 'OPERATOR']);

const hostIdParams = z.object({ hostId: z.string().trim().min(1).max(80) }).strict();
const paramsSchema = z
  .object({
    interfaceName: z.string().min(1).max(64).optional(),
    target: z.string().min(1).max(253).optional(),
    prefix: z.string().min(1).max(49).optional(),
    count: z.number().int().min(SSH_READONLY_LIMITS.minCount).max(SSH_READONLY_LIMITS.maxCount).optional(),
    maxHops: z.number().int().min(SSH_READONLY_LIMITS.minMaxHops).max(SSH_READONLY_LIMITS.maxMaxHops).optional(),
    lines: z.number().int().min(SSH_READONLY_LIMITS.minLines).max(SSH_READONLY_LIMITS.maxLines).optional(),
    source: z.string().min(1).max(45).optional(),
    routingInstance: z.string().min(1).max(64).optional(),
  })
  .strict();
const bodySchema = z
  .object({
    operation: z.enum(SSH_READONLY_OPERATIONS),
    params: paramsSchema.optional(),
  })
  .strict();

const ISSUE_MESSAGES: Record<string, string> = {
  invalid_type: 'Tipo inválido.',
  too_big: 'Acima do limite permitido.',
  too_small: 'Abaixo do mínimo permitido.',
  invalid_format: 'Formato inválido.',
  invalid_value: 'Valor não permitido.',
  unrecognized_keys: 'Campo não permitido.',
  invalid_union: 'Formato inválido.',
};

function issuesOf(error: z.ZodError): Array<{ path: string; message: string }> {
  return error.issues.slice(0, 20).map((issue) => ({
    path: issue.path.join('.') || '(corpo)',
    message: ISSUE_MESSAGES[issue.code] ?? 'Valor inválido.',
  }));
}

export function registerSshReadonlyRoutes(app: FastifyInstance, deps: SshReadonlyRoutesDeps): void {
  app.post('/api/hosts/:hostId/ssh/read', { bodyLimit: 4 * 1024 }, async (request: FastifyRequest, reply: FastifyReply) => {
    reply.header('cache-control', 'no-store');
    const user = await deps.currentUser(request);
    if (!user) return reply.code(401).send({ message: 'Não autenticado' });
    if (!ALLOWED_ROLES.has(user.role)) {
      return reply.code(403).send({ code: 'FORBIDDEN', message: 'Perfil sem permissão para leitura SSH' });
    }
    const params = hostIdParams.safeParse(request.params ?? {});
    if (!params.success) {
      return reply.code(404).send({ code: 'HOST_NOT_FOUND', message: 'Host not found' });
    }
    const body = bodySchema.safeParse(request.body ?? {});
    if (!body.success) {
      return reply.code(400).send({
        code: 'SSH_READ_REQUEST_INVALID',
        message: 'Pedido inválido',
        issues: issuesOf(body.error),
      });
    }
    try {
      const result = await deps.service.read(params.data.hostId, {
        operation: body.data.operation,
        ...(body.data.params ? { params: body.data.params } : {}),
      });
      request.log.info(
        {
          hostId: result.hostId,
          platform: result.platform,
          operation: result.operation,
          sections: result.sections.length,
          allOk: result.sections.every((section) => section.ok),
          durationMs: result.durationMs,
        },
        'ssh readonly read',
      );
      return result;
    } catch (error) {
      if (error instanceof SshReadonlyError) {
        request.log.warn(
          { hostId: params.data.hostId, operation: body.data.operation, code: error.code, status: error.status },
          'ssh readonly refused',
        );
        return reply.code(error.status).send({ code: error.code, message: error.message });
      }
      throw error;
    }
  });
}
