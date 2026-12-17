import type {
  AuthUser,
  PhysicalHardwareApplyInput,
  PhysicalHardwareApplyResult,
  PhysicalHardwareDiscoveryPreview,
} from '@gmj/shared';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { PhysicalService } from './infrastructure/physical/physical-service';
import type { PhysicalRepository } from './infrastructure/physical/physical-repository';

const idParams = z.object({ id: z.string().min(1) });
const assetKind = z.enum(['NETWORK', 'SERVER', 'OLT', 'DIO', 'PATCH_PANEL', 'POWER', 'GENERIC']);
const portSide = z.enum(['DEVICE', 'FRONT', 'REAR']);
const portType = z.enum(['RJ45', 'SFP', 'SFP_PLUS', 'QSFP', 'FIBER', 'POWER', 'OTHER']);
const medium = z.enum(['FIBER', 'COPPER', 'DAC', 'AOC', 'UNKNOWN']);

const siteCreate = z.object({
  name: z.string().trim().min(1).max(120),
  code: z.string().trim().max(40).optional(),
  description: z.string().trim().max(2000).optional(),
});
const siteUpdate = siteCreate.partial();
const rackCreate = z.object({
  name: z.string().trim().min(1).max(120),
  units: z.number().int().min(1).max(100).default(42),
  description: z.string().trim().max(2000).optional(),
});
const rackUpdate = rackCreate.partial();
const genericPorts = z.object({
  count: z.number().int().min(0).max(512),
  prefix: z.string().trim().max(40).optional(),
  side: portSide.optional(),
  type: portType.optional(),
});
const assetCreate = z.object({
  name: z.string().trim().min(1).max(160),
  kind: assetKind.optional(),
  startU: z.number().int().min(1),
  heightU: z.number().int().min(1).max(100),
  description: z.string().trim().max(2000).optional(),
  deviceId: z.string().min(1).nullable().optional(),
  templateId: z.string().min(1).nullable().optional(),
  catalogKey: z.string().min(1).max(120).nullable().optional(),
  applyTemplate: z.boolean().optional(),
  genericPorts: genericPorts.optional(),
});
const assetUpdate = assetCreate.omit({ genericPorts: true, catalogKey: true, applyTemplate: true }).partial();
const hardwareApply = z
  .object({
    previewId: z.string().trim().min(8).max(128),
    slots: z.array(z.number().int().min(0).max(512)).max(256).optional(),
  })
  .strict();
const portCreate = z.object({
  name: z.string().trim().min(1).max(160),
  label: z.string().trim().max(240).optional(),
  order: z.number().int().min(0),
  side: portSide.optional(),
  type: portType.optional(),
  notes: z.string().trim().max(2000).optional(),
  mappedInterfaceId: z.string().min(1).nullable().optional(),
  pairedPortId: z.string().min(1).nullable().optional(),
});
const portUpdate = z
  .object({
    name: z.string().trim().min(1).max(160).optional(),
    label: z.string().trim().max(240).optional(),
    type: portType.optional(),
    notes: z.string().trim().max(2000).optional(),
    mappedInterfaceId: z.string().min(1).nullable().optional(),
  })
  .strict();
const moduleInstall = z
  .object({
    slotId: z.string().min(1),
    moduleTemplateId: z.string().min(1).nullable().optional(),
    name: z.string().trim().min(1).max(160),
    model: z.string().trim().max(120).optional(),
    serial: z.string().trim().max(120).optional(),
  })
  .strict();
const templateCreate = z.object({
  name: z.string().trim().min(1).max(160),
  manufacturer: z.string().trim().max(120).optional(),
  model: z.string().trim().max(120).optional(),
  kind: assetKind.optional(),
  heightU: z.number().int().min(1).max(100).optional(),
  description: z.string().trim().max(2000).optional(),
  ports: z.array(portCreate.omit({ mappedInterfaceId: true, pairedPortId: true, notes: true })).max(512).optional(),
});
const connectionCreate = z.object({
  portAId: z.string().min(1),
  portBId: z.string().min(1),
  medium: medium.optional(),
  label: z.string().trim().max(240).optional(),
  notes: z.string().trim().max(2000).optional(),
  lengthMeters: z.number().min(0).max(1_000_000).nullable().optional(),
});

const connectionUpdate = z.object({
  medium: medium.optional(),
  label: z.string().trim().max(240).optional(),
  notes: z.string().trim().max(2000).optional(),
  lengthMeters: z.number().min(0).max(1_000_000).nullable().optional(),
});

export interface PhysicalRouteOptions {
  repository: PhysicalRepository;
  /** Shared service instance so other routes can feed the LLDP snapshot. */
  service?: PhysicalService;
  /**
   * Descoberta física read-only (ENTITY-MIB → preview). Opcional para que os
   * testes e instâncias demo possam registrar as rotas sem SNMP real.
   */
  hardwareDiscovery?: {
    discover(assetId: string): Promise<PhysicalHardwareDiscoveryPreview>;
    apply?(assetId: string, input: PhysicalHardwareApplyInput): Promise<PhysicalHardwareApplyResult>;
  };
  enforcePermissions?: boolean;
  currentUser?: (request: FastifyRequest) => Promise<AuthUser | null>;
}

export function registerPhysicalRoutes(app: FastifyInstance, options: PhysicalRouteOptions): void {
  const service = options.service ?? new PhysicalService(options.repository);
  const requireEditor = async (request: FastifyRequest, reply: { code: (status: number) => { send: (body: unknown) => unknown } }) => {
    if (!options.enforcePermissions) return true;
    const user = await options.currentUser?.(request);
    if (user?.role === 'ADMIN' || user?.role === 'OPERATOR') return true;
    reply.code(403).send({ message: 'A edição física exige perfil ADMIN ou OPERATOR' });
    return false;
  };

  app.get('/api/physical', async () => service.getInventory());

  app.get('/api/physical/catalog', async () => ({
    entries: service.getCatalog(),
    ...service.getCatalogSource(),
  }));

  /** Idempotent SYSTEM catalog bootstrap (safe to call repeatedly). */
  app.post('/api/physical/catalog/bootstrap', async (request, reply) => {
    if (!(await requireEditor(request, reply))) return;
    return service.bootstrapCatalog();
  });

  app.get('/api/physical/lldp', async () => ({
    suggestions: await service.listLldpSuggestions(),
  }));

  app.post('/api/physical/lldp/:id/confirm', async (request, reply) => {
    if (!(await requireEditor(request, reply))) return;
    const { id } = idParams.parse(request.params);
    const body = z
      .object({ medium: medium.optional() })
      .strict()
      .parse(request.body ?? {});
    const result = await service.confirmLldpSuggestion(id, {
      origin: 'MANUAL',
      ...(body.medium ? { medium: body.medium } : {}),
    });
    return reply.code(201).send(result.connection);
  });

  app.get('/api/physical/ports/:id/path', async (request) => {
    const { id } = idParams.parse(request.params);
    return service.trace(id);
  });

  /**
   * Correlação reversa: interface → conector físico.
   *
   * Somente leitura e sem migration: usa o `mappedInterfaceId` persistido.
   * Responde 404 quando não existe vínculo — o cliente não deve inventar uma
   * porta "mais provável".
   */
  app.get('/api/physical/ports/by-interface/:id', async (request, reply) => {
    const { id } = idParams.parse(request.params);
    const location = await service.findPortByInterface(id);
    if (!location) {
      return reply
        .code(404)
        .send({ message: 'Nenhum conector físico vinculado a esta interface' });
    }
    return location;
  });

  app.post('/api/physical/sites', async (request, reply) => {
    if (!(await requireEditor(request, reply))) return;
    return reply.code(201).send(await service.createSite(siteCreate.parse(request.body)));
  });

  app.patch('/api/physical/sites/:id', async (request, reply) => {
    if (!(await requireEditor(request, reply))) return;
    const { id } = idParams.parse(request.params);
    return service.updateSite(id, siteUpdate.parse(request.body));
  });

  app.delete('/api/physical/sites/:id', async (request, reply) => {
    if (!(await requireEditor(request, reply))) return;
    const { id } = idParams.parse(request.params);
    await service.deleteSite(id);
    return reply.code(204).send();
  });

  app.post('/api/physical/sites/:id/racks', async (request, reply) => {
    if (!(await requireEditor(request, reply))) return;
    const { id } = idParams.parse(request.params);
    return reply.code(201).send(await service.createRack(id, rackCreate.parse(request.body)));
  });

  app.patch('/api/physical/racks/:id', async (request, reply) => {
    if (!(await requireEditor(request, reply))) return;
    const { id } = idParams.parse(request.params);
    return service.updateRack(id, rackUpdate.parse(request.body));
  });

  app.delete('/api/physical/racks/:id', async (request, reply) => {
    if (!(await requireEditor(request, reply))) return;
    const { id } = idParams.parse(request.params);
    await service.deleteRack(id);
    return reply.code(204).send();
  });

  app.post('/api/physical/templates', async (request, reply) => {
    if (!(await requireEditor(request, reply))) return;
    return reply.code(201).send(await service.createTemplate(templateCreate.parse(request.body)));
  });

  app.post('/api/physical/racks/:id/assets', async (request, reply) => {
    if (!(await requireEditor(request, reply))) return;
    const { id } = idParams.parse(request.params);
    return reply.code(201).send(await service.createAsset(id, assetCreate.parse(request.body)));
  });

  app.patch('/api/physical/assets/:id', async (request, reply) => {
    if (!(await requireEditor(request, reply))) return;
    const { id } = idParams.parse(request.params);
    return service.updateAsset(id, assetUpdate.parse(request.body));
  });

  app.delete('/api/physical/assets/:id', async (request, reply) => {
    if (!(await requireEditor(request, reply))) return;
    const { id } = idParams.parse(request.params);
    await service.deleteAsset(id);
    return reply.code(204).send();
  });

  app.post('/api/physical/assets/:id/ports', async (request, reply) => {
    if (!(await requireEditor(request, reply))) return;
    const { id } = idParams.parse(request.params);
    return reply.code(201).send(await service.createPort(id, portCreate.parse(request.body)));
  });

  app.post('/api/physical/assets/:id/sync-interfaces', async (request, reply) => {
    if (!(await requireEditor(request, reply))) return;
    const { id } = idParams.parse(request.params);
    return service.syncInterfacePorts(id);
  });

  /** Removes connectors the old sync created for logical interfaces. */
  app.post('/api/physical/assets/:id/reconcile-ports', async (request, reply) => {
    if (!(await requireEditor(request, reply))) return;
    const { id } = idParams.parse(request.params);
    return service.reconcilePorts(id);
  });

  /**
   * Descoberta física read-only (ENTITY-MIB): publica o que o equipamento
   * reporta por slot + a ação conceitual do preview. Não materializa módulo,
   * porta nem conexão — a aplicação fica para a fase seguinte (C2).
   */
  app.post('/api/physical/assets/:id/discovery/snmp', async (request, reply) => {
    if (!(await requireEditor(request, reply))) return;
    const { id } = idParams.parse(request.params);
    if (!options.hardwareDiscovery) {
      return reply.code(503).send({ message: 'Descoberta física indisponível nesta instância' });
    }
    return options.hardwareDiscovery.discover(id);
  });

  /**
   * APPLY controlado (fase C2): exige o `previewId` conferido contra uma nova
   * leitura do equipamento. Só materializa ADD e REPLACE sem dependência
   * física; nunca cria cabo, mapeamento ou remove módulo.
   */
  app.post('/api/physical/assets/:id/discovery/snmp/apply', async (request, reply) => {
    if (!(await requireEditor(request, reply))) return;
    const { id } = idParams.parse(request.params);
    const body = hardwareApply.parse(request.body ?? {});
    if (!options.hardwareDiscovery?.apply) {
      return reply.code(503).send({ message: 'Aplicação de descoberta indisponível nesta instância' });
    }
    return options.hardwareDiscovery.apply(id, body);
  });

  app.post('/api/physical/ports/:id/pair', async (request, reply) => {
    if (!(await requireEditor(request, reply))) return;
    const { id } = idParams.parse(request.params);
    const { pairedPortId } = z.object({ pairedPortId: z.string().min(1) }).parse(request.body);
    return service.pairPorts(id, pairedPortId);
  });

  app.patch('/api/physical/ports/:id', async (request, reply) => {
    if (!(await requireEditor(request, reply))) return;
    const { id } = idParams.parse(request.params);
    return service.updatePort(id, portUpdate.parse(request.body));
  });

  app.post('/api/physical/assets/:id/modules', async (request, reply) => {
    if (!(await requireEditor(request, reply))) return;
    const { id } = idParams.parse(request.params);
    return reply.code(201).send(await service.installModule(id, moduleInstall.parse(request.body)));
  });

  app.delete('/api/physical/modules/:id', async (request, reply) => {
    if (!(await requireEditor(request, reply))) return;
    const { id } = idParams.parse(request.params);
    await service.removeModule(id);
    return reply.code(204).send();
  });

  app.post('/api/physical/connections', async (request, reply) => {
    if (!(await requireEditor(request, reply))) return;
    return reply.code(201).send(await service.createConnection(connectionCreate.parse(request.body)));
  });

  app.patch('/api/physical/connections/:id', async (request, reply) => {
    if (!(await requireEditor(request, reply))) return;
    const { id } = idParams.parse(request.params);
    return service.updateConnection(id, connectionUpdate.parse(request.body));
  });

  app.delete('/api/physical/connections/:id', async (request, reply) => {
    if (!(await requireEditor(request, reply))) return;
    const { id } = idParams.parse(request.params);
    await service.deleteConnection(id);
    return reply.code(204).send();
  });
}
