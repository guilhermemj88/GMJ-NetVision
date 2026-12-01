import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { AuthUser } from '@gmj/shared';
import {
  JuniperDdosLiberarBlockedError,
  JuniperDdosLiberarCooldownError,
  type JuniperDdosLiberarService,
} from './infrastructure/ddos/juniper-ddos-liberar-service';
import type { JuniperDdosLiberarTrafficService } from './infrastructure/ddos/juniper-ddos-liberar-traffic';
import {
  JuniperDdosControlNotPermittedError,
  JuniperDdosResendError,
  type JuniperDdosMitigationMonitor,
} from './infrastructure/ddos/juniper-ddos-mitigation-monitor';

/**
 * Seção DoS/DDoS → consulta SOMENTE LEITURA ao `ddos_liberar.py` do Juniper.
 *
 *  - GET  .../juniper-liberar          estado + último resultado (NUNCA abre SSH);
 *  - POST .../juniper-liberar/refresh  atualização manual (ADMIN/OPERATOR);
 *  - GET  .../juniper-liberar/traffic  tráfego SNMP JÁ coletado pelo poller existente
 *    para as interfaces da última coleta (só banco: não abre SNMP nem SSH);
 *  - GET  .../juniper-liberar/monitor  estado do monitor de transições e eventos recentes
 *    (só leitura; não dispara coleta);
 *  - GET  .../juniper-liberar/events   histórico paginado (só leitura);
 *  - PUT  .../juniper-liberar/control  liga/desliga monitor e Telegram (ADMIN, com confirmação);
 *  - POST .../juniper-liberar/notifications/:id/resend  reenvia UMA notificação não entregue (ADMIN).
 *
 * O POST não recebe parâmetro algum: corpo ausente ou `{}`. Qualquer campo
 * (por exemplo `cliente`) é recusado — não existe caminho para o modo do
 * script que retira clientes da mitigação.
 */

const refreshBodySchema = z.object({}).strict();

const controlBodySchema = z
  .object({ monitorEnabled: z.boolean().optional(), mediaEnabled: z.boolean().optional(), confirm: z.literal(true) })
  .strict()
  .refine((value) => value.monitorEnabled !== undefined || value.mediaEnabled !== undefined);

const resendBodySchema = z.object({ confirm: z.literal(true) }).strict();

const eventsQuerySchema = z
  .object({ limit: z.coerce.number().int().min(1).max(100).default(50), before: z.string().datetime().optional() })
  .strict();

const REFRESH_ROLES: readonly AuthUser['role'][] = ['ADMIN', 'OPERATOR'];

export function registerJuniperDdosLiberarRoutes(
  app: FastifyInstance,
  dependencies: {
    service: JuniperDdosLiberarService;
    traffic?: JuniperDdosLiberarTrafficService;
    monitor?: JuniperDdosMitigationMonitor;
    currentUser?: (request: FastifyRequest) => Promise<AuthUser | null>;
  },
): void {
  const { service, traffic, monitor, currentUser } = dependencies;

  app.get('/api/bgp/mitigation/juniper-liberar', async () => service.status());

  app.get('/api/bgp/mitigation/juniper-liberar/traffic', async (_request, reply) =>
    traffic ? traffic.traffic() : reply.code(404).send({ message: 'Tráfego SNMP não configurado' }),
  );

  app.get('/api/bgp/mitigation/juniper-liberar/monitor', async (_request, reply) =>
    monitor ? monitor.status() : reply.code(404).send({ message: 'Monitor de mitigação não configurado' }),
  );

  /** Escritas operacionais: só ADMIN autenticado. Devolve o usuário ou responde 401/403. */
  const requireAdmin = async (request: FastifyRequest, reply: FastifyReply): Promise<AuthUser | null> => {
    const user = (await currentUser?.(request)) ?? null;
    if (!user) {
      await reply.code(401).send({ message: 'Não autenticado' });
      return null;
    }
    if (user.role !== 'ADMIN') {
      await reply.code(403).send({ code: 'ADMIN_REQUIRED', message: 'Somente ADMIN' });
      return null;
    }
    return user;
  };

  app.get('/api/bgp/mitigation/juniper-liberar/events', async (request, reply) => {
    if (!monitor) return reply.code(404).send({ message: 'Monitor de mitigação não configurado' });
    const query = eventsQuerySchema.safeParse(request.query ?? {});
    if (!query.success) return reply.code(400).send({ code: 'INVALID_QUERY', message: 'Parâmetros inválidos' });
    return { items: await monitor.events(query.data.limit, query.data.before ? new Date(query.data.before) : undefined) };
  });

  app.put('/api/bgp/mitigation/juniper-liberar/control', async (request, reply) => {
    const user = await requireAdmin(request, reply);
    if (!user) return reply;
    if (!monitor) return reply.code(404).send({ message: 'Monitor de mitigação não configurado' });
    const body = controlBodySchema.safeParse(request.body);
    if (!body.success) return reply.code(400).send({ code: 'INVALID_CONTROL', message: 'Informe o que mudar e confirme' });
    try {
      return await monitor.setControl(
        { monitorEnabled: body.data.monitorEnabled, mediaEnabled: body.data.mediaEnabled },
        user.username,
      );
    } catch (error) {
      if (error instanceof JuniperDdosControlNotPermittedError) {
        return reply.code(409).send({ code: `${error.what}_NOT_PERMITTED`, message: error.message });
      }
      throw error;
    }
  });

  app.post('/api/bgp/mitigation/juniper-liberar/notifications/:id/resend', async (request, reply) => {
    const user = await requireAdmin(request, reply);
    if (!user) return reply;
    if (!monitor) return reply.code(404).send({ message: 'Monitor de mitigação não configurado' });
    const { id } = request.params as { id: string };
    if (!resendBodySchema.safeParse(request.body).success || !/^[A-Za-z0-9_-]{1,80}$/.test(id)) {
      return reply.code(400).send({ code: 'INVALID_RESEND', message: 'Confirme o reenvio' });
    }
    try {
      return await monitor.resend(id, user.username);
    } catch (error) {
      if (error instanceof JuniperDdosResendError) {
        return reply.code(error.code === 'NOT_FOUND' ? 404 : 409).send({ code: error.code, message: error.message });
      }
      throw error;
    }
  });

  app.post('/api/bgp/mitigation/juniper-liberar/refresh', async (request: FastifyRequest, reply: FastifyReply) => {
    const body = request.body ?? {};
    const parsed = refreshBodySchema.safeParse(body);
    if (!parsed.success) {
      return reply.code(400).send({
        code: 'NO_PARAMETERS_ACCEPTED',
        message: 'A atualização não aceita parâmetros (somente a consulta sem argumentos é permitida)',
      });
    }
    const user = (await currentUser?.(request)) ?? null;
    if (!user) return reply.code(401).send({ message: 'Não autenticado' });
    if (!REFRESH_ROLES.includes(user.role)) {
      return reply.code(403).send({ code: 'OPERATOR_REQUIRED', message: 'Perfil sem permissão para atualizar' });
    }
    try {
      return await service.refresh({ username: user.username });
    } catch (error) {
      if (error instanceof JuniperDdosLiberarBlockedError) {
        return reply.code(409).send({
          code: 'JUNIPER_LIBERAR_BLOCKED',
          message: 'Consulta bloqueada: execução não liberada',
          reasons: error.reasons,
        });
      }
      if (error instanceof JuniperDdosLiberarCooldownError) {
        reply.header('retry-after', String(error.retryAfterSeconds));
        return reply.code(429).send({
          code: 'JUNIPER_LIBERAR_COOLDOWN',
          message: `Aguarde ${error.retryAfterSeconds} s para atualizar novamente`,
          retryAfterSeconds: error.retryAfterSeconds,
        });
      }
      throw error;
    }
  });
}
