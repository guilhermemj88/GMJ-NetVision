import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { PhysicalInventory } from '@gmj/shared';
import { PrismaPhysicalRepository } from './prisma-physical-repository';

/**
 * Lote atômico de módulos (fase C2): prova estrutural do all-or-nothing.
 *
 * O stub do PrismaClient implementa uma transação INTERATIVA FIEL:
 * - as escritas dentro do callback ficam "pendentes" e só entram no estado
 *   quando o callback resolve (commit);
 * - se o callback lançar, o pendente é descartado (rollback) e o erro sobe.
 *
 * Além disso, os delegates da RAIZ estouram se chamados: qualquer escrita fora
 * de `$transaction` faz o teste falhar em vez de passar despercebida.
 */

const TEMPLATE_PORTS = Array.from({ length: 16 }, (_value, index) => ({
  name: `PON-${index + 1}`,
  label: `PON-${index + 1}`,
  sortOrder: index + 1,
  type: 'SFP',
}));

const INVENTORY: PhysicalInventory = {
  sites: [
    {
      id: 'site-1',
      name: 'IBIRITE',
      code: 'IBR',
      description: '',
      racks: [
        {
          id: 'rack-1',
          siteId: 'site-1',
          name: '01',
          units: 42,
          description: '',
          assets: [{ id: 'asset-1', name: 'OLT', slots: [], modules: [], ports: [] }],
          createdAt: '',
          updatedAt: '',
        },
      ],
      createdAt: '',
      updatedAt: '',
    },
  ],
  templates: [],
  connections: [],
  lldpSuggestions: [],
  lldpObservedAt: null,
} as unknown as PhysicalInventory;

interface StubOptions {
  /** 1-based: a N-ésima criação de módulo estoura (simula falha no meio do lote). */
  failOnCreate?: number;
  /** Slot já ocupado (INSTALL recusado pela pré-condição). */
  slotOccupied?: boolean;
  /** Módulo persistido tem cabo/interface mapeada (REPLACE recusado). */
  moduleBlocked?: boolean;
  /** Módulo de outro equipamento. */
  moduleFromOtherAsset?: boolean;
}

function buildStub(options: StubOptions = {}) {
  /** Estado "commitado": só entra aqui quando o callback da transação resolve. */
  const committed: { modules: string[]; portDeletes: number; moduleDeletes: number } = {
    modules: [],
    portDeletes: 0,
    moduleDeletes: 0,
  };
  let transactions = 0;
  let aborted = 0;
  let creates = 0;
  let pending: Array<() => void> = [];

  const tx = {
    physicalAsset: { findUnique: vi.fn(async () => ({ id: 'asset-1' })) },
    physicalSlot: {
      findFirst: vi.fn(async () => ({
        id: 'slot-2',
        index: 2,
        module: options.slotOccupied ? { id: 'module-existing' } : null,
      })),
    },
    physicalModuleTemplate: {
      findUnique: vi.fn(async () => ({ id: 'mt-1', model: 'H907CGHF', ports: TEMPLATE_PORTS })),
    },
    physicalPort: {
      aggregate: vi.fn(async () => ({ _max: { sortOrder: 0 } })),
      findMany: vi.fn(async () => []),
      count: vi.fn(async () => (options.moduleBlocked ? 2 : 0)),
      deleteMany: vi.fn(async () => {
        pending.push(() => {
          committed.portDeletes += 1;
        });
        return { count: 16 };
      }),
      updateMany: vi.fn(async () => ({ count: TEMPLATE_PORTS.length })),
    },
    physicalModule: {
      findUnique: vi.fn(async () => ({
        id: 'module-old',
        assetId: options.moduleFromOtherAsset ? 'asset-outro' : 'asset-1',
        slotId: 'slot-4',
      })),
      delete: vi.fn(async () => {
        pending.push(() => {
          committed.moduleDeletes += 1;
        });
        return { id: 'module-old' };
      }),
      create: vi.fn(async () => {
        creates += 1;
        if (options.failOnCreate === creates) throw new Error('falha simulada no meio do lote');
        const moduleId = `module-new-${creates}`;
        pending.push(() => {
          committed.modules.push(moduleId);
        });
        return { id: moduleId };
      }),
    },
  };

  const outside = (name: string) =>
    vi.fn(() => {
      throw new Error(`escrita fora da transação: ${name}`);
    });

  const prisma = {
    $transaction: vi.fn(async (arg: unknown) => {
      transactions += 1;
      pending = [];
      try {
        const result =
          typeof arg === 'function' ? await (arg as (client: unknown) => unknown)(tx) : arg;
        for (const commit of pending) commit();
        return result;
      } catch (error) {
        aborted += 1;
        throw error;
      } finally {
        pending = [];
      }
    }),
    physicalAsset: { findUnique: outside('physicalAsset.findUnique') },
    physicalSlot: { findFirst: outside('physicalSlot.findFirst') },
    physicalModuleTemplate: { findUnique: outside('physicalModuleTemplate.findUnique') },
    physicalPort: {
      aggregate: outside('physicalPort.aggregate'),
      findMany: outside('physicalPort.findMany'),
      count: outside('physicalPort.count'),
      deleteMany: outside('physicalPort.deleteMany'),
      updateMany: outside('physicalPort.updateMany'),
    },
    physicalModule: {
      findUnique: outside('physicalModule.findUnique'),
      create: outside('physicalModule.create'),
      delete: outside('physicalModule.delete'),
    },
  };

  return {
    prisma,
    tx,
    committed,
    stats: () => ({ transactions, aborted, creates }),
  };
}

describe('PrismaPhysicalRepository — lote atômico de módulos (C2)', () => {
  let stub: ReturnType<typeof buildStub>;
  let repository: PrismaPhysicalRepository;

  /** Inventário derivado do estado COMMITADO (o repo lê isso depois do commit). */
  function inventoryOf(current: ReturnType<typeof buildStub>): PhysicalInventory {
    const assets = (INVENTORY.sites[0]!.racks[0]!.assets as unknown) as Array<Record<string, unknown>>;
    return {
      ...INVENTORY,
      sites: [
        {
          ...INVENTORY.sites[0]!,
          racks: [
            {
              ...INVENTORY.sites[0]!.racks[0]!,
              assets: [
                {
                  ...assets[0],
                  modules: current.committed.modules.map((moduleId) => ({
                    id: moduleId,
                    assetId: 'asset-1',
                    slotId: 'slot-2',
                    slotIndex: 2,
                    moduleTemplateId: 'mt-1',
                    name: 'H907CGHF',
                    model: 'H907CGHF',
                    serial: '',
                    ports: TEMPLATE_PORTS.map((port, index) => ({
                      id: `${moduleId}-port-${index + 1}`,
                      assetId: 'asset-1',
                      slotId: 'slot-2',
                      moduleId,
                      name: port.name,
                      label: port.label,
                      order: index + 1,
                      side: 'DEVICE',
                      type: 'SFP',
                      role: 'TEMPLATE',
                      notes: '',
                      pairedPortId: null,
                      templatePortId: null,
                      mappedInterfaceId: null,
                      mappedInterface: null,
                      connectionId: null,
                      state: 'FREE',
                      operStatus: null,
                      lldp: null,
                      createdAt: '',
                      updatedAt: '',
                    })),
                  })),
                },
              ],
            },
          ],
        },
      ],
    } as unknown as PhysicalInventory;
  }

  beforeEach(() => {
    stub = buildStub();
    repository = new PrismaPhysicalRepository(stub.prisma as never);
    vi.spyOn(repository, 'getInventory').mockImplementation(async () => inventoryOf(stub));
  });

  it('installModule (uma mudança) continua sendo UMA transação com módulo + 16 portas', async () => {
    const module = await repository.installModule('asset-1', {
      slotId: 'slot-2',
      moduleTemplateId: 'mt-1',
      name: 'H907CGHF',
      model: 'H907CGHF',
    });

    expect(stub.stats()).toMatchObject({ transactions: 1, aborted: 0 });
    expect(stub.committed.modules).toEqual(['module-new-1']);
    expect(module?.ports).toHaveLength(16);
  });

  it('applyModuleChanges: duas mudanças → UMA transação e as duas entram juntas', async () => {
    const batch = await repository.applyModuleChanges('asset-1', [
      { kind: 'INSTALL', slotId: 'slot-2', input: { slotId: 'slot-2', moduleTemplateId: 'mt-1', name: 'A' } },
      { kind: 'INSTALL', slotId: 'slot-3', input: { slotId: 'slot-3', moduleTemplateId: 'mt-1', name: 'B' } },
    ]);

    expect(batch.ok).toBe(true);
    expect(stub.stats()).toMatchObject({ transactions: 1, aborted: 0, creates: 2 });
    // ambas as placas commitadas numa única transação
    expect(stub.committed.modules).toEqual(['module-new-1', 'module-new-2']);
    if (batch.ok) {
      expect(batch.outcomes).toHaveLength(2);
      expect(batch.outcomes.map((outcome) => outcome.module?.ports.length)).toEqual([16, 16]);
    }
  });

  it('ALL-OR-NOTHING: falha na 2ª mudança reverte também a 1ª (nada fica no banco)', async () => {
    // a primeira criação passa, a segunda estoura no meio do lote
    stub = buildStub({ failOnCreate: 2 });
    repository = new PrismaPhysicalRepository(stub.prisma as never);
    vi.spyOn(repository, 'getInventory').mockImplementation(async () => inventoryOf(stub));

    // erro inesperado no meio do lote: sobe como exceção (a API responde 500)…
    await expect(
      repository.applyModuleChanges('asset-1', [
        { kind: 'INSTALL', slotId: 'slot-2', input: { slotId: 'slot-2', moduleTemplateId: 'mt-1', name: 'A' } },
        { kind: 'INSTALL', slotId: 'slot-3', input: { slotId: 'slot-3', moduleTemplateId: 'mt-1', name: 'B' } },
      ]),
    ).rejects.toThrow('falha simulada no meio do lote');

    // …e a transação abortou: NADA foi commitado, nem a 1ª mudança
    expect(stub.stats().transactions).toBe(1);
    expect(stub.stats().aborted).toBe(1);
    expect(stub.committed).toEqual({ modules: [], portDeletes: 0, moduleDeletes: 0 });
  });

  it('mudança inelegível (slot ocupado) → ok:false, transação abortada e nenhuma escrita', async () => {
    stub = buildStub({ slotOccupied: true });
    repository = new PrismaPhysicalRepository(stub.prisma as never);
    vi.spyOn(repository, 'getInventory').mockImplementation(async () => inventoryOf(stub));

    const batch = await repository.applyModuleChanges('asset-1', [
      { kind: 'INSTALL', slotId: 'slot-2', input: { slotId: 'slot-2', moduleTemplateId: 'mt-1', name: 'A' } },
    ]);

    expect(batch.ok).toBe(false);
    if (!batch.ok) {
      expect(batch.rejectedIndex).toBe(0);
      expect(batch.reason).toContain('não aceitou a instalação');
    }
    expect(stub.stats()).toMatchObject({ transactions: 1, aborted: 1, creates: 0 });
    expect(stub.committed).toEqual({ modules: [], portDeletes: 0, moduleDeletes: 0 });
  });

  it('REPLACE com cabo/interface mapeada → ok:false sem apagar nada', async () => {
    stub = buildStub({ moduleBlocked: true });
    repository = new PrismaPhysicalRepository(stub.prisma as never);
    vi.spyOn(repository, 'getInventory').mockImplementation(async () => inventoryOf(stub));

    const batch = await repository.applyModuleChanges('asset-1', [
      { kind: 'REPLACE', moduleId: 'module-old', input: { slotId: 'slot-4', moduleTemplateId: 'mt-1', name: 'B' } },
    ]);

    expect(batch.ok).toBe(false);
    if (!batch.ok) expect(batch.reason).toContain('cabo ou interface mapeada');
    expect(stub.tx.physicalPort.deleteMany).not.toHaveBeenCalled();
    expect(stub.tx.physicalModule.delete).not.toHaveBeenCalled();
    expect(stub.committed).toEqual({ modules: [], portDeletes: 0, moduleDeletes: 0 });
  });

  it('REPLACE de módulo de outro equipamento → ok:false sem tocar no módulo', async () => {
    stub = buildStub({ moduleFromOtherAsset: true });
    repository = new PrismaPhysicalRepository(stub.prisma as never);
    vi.spyOn(repository, 'getInventory').mockImplementation(async () => inventoryOf(stub));

    const batch = await repository.applyModuleChanges('asset-1', [
      { kind: 'REPLACE', moduleId: 'module-old', input: { slotId: 'slot-4', moduleTemplateId: 'mt-1', name: 'B' } },
    ]);

    expect(batch.ok).toBe(false);
    if (!batch.ok) expect(batch.reason).toContain('não pertence a este equipamento');
    expect(stub.tx.physicalModule.delete).not.toHaveBeenCalled();
  });

  it('REPLACE elegível: apaga o antigo e instala o novo na MESMA transação', async () => {
    const batch = await repository.applyModuleChanges('asset-1', [
      { kind: 'REPLACE', moduleId: 'module-old', input: { slotId: 'slot-4', moduleTemplateId: 'mt-1', name: 'B' } },
    ]);

    expect(batch.ok).toBe(true);
    expect(stub.stats()).toMatchObject({ transactions: 1, aborted: 0 });
    expect(stub.tx.physicalModule.delete).toHaveBeenCalledWith({ where: { id: 'module-old' } });
    expect(stub.committed).toEqual({ modules: ['module-new-1'], portDeletes: 1, moduleDeletes: 1 });
  });

  it('lote vazio não abre transação', async () => {
    const batch = await repository.applyModuleChanges('asset-1', []);
    expect(batch).toEqual({ ok: true, outcomes: [] });
    expect(stub.stats().transactions).toBe(0);
  });

  it('snapshot do aceite: 1ª e 2ª passariam, 3ª falha → nenhuma das três permanece aplicada', async () => {
    // cenário do aceite: slot 2 ok, slot 3 ok, slot 4 falha → nada permanece
    stub = buildStub({ failOnCreate: 3 });
    repository = new PrismaPhysicalRepository(stub.prisma as never);
    vi.spyOn(repository, 'getInventory').mockImplementation(async () => inventoryOf(stub));

    const before = { ...stub.committed, modules: [...stub.committed.modules] };
    // 1ª e 2ª criações passam; a 3ª explode → a transação inteira aborta
    await expect(
      repository.applyModuleChanges('asset-1', [
        { kind: 'INSTALL', slotId: 'slot-2', input: { slotId: 'slot-2', moduleTemplateId: 'mt-1', name: 'A' } },
        { kind: 'INSTALL', slotId: 'slot-3', input: { slotId: 'slot-3', moduleTemplateId: 'mt-1', name: 'B' } },
        { kind: 'INSTALL', slotId: 'slot-4', input: { slotId: 'slot-4', moduleTemplateId: 'mt-1', name: 'C' } },
      ]),
    ).rejects.toThrow('falha simulada no meio do lote');

    expect(stub.stats()).toMatchObject({ transactions: 1, aborted: 1, creates: 3 });
    // estado final IDÊNTICO ao anterior: nenhum módulo, nenhuma porta
    expect(stub.committed).toEqual(before);
    expect(stub.committed.modules).toEqual([]);
  });
});
