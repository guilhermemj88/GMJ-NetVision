import { describe, expect, it } from 'vitest';
import type { ChartInventory, InterfaceTarget } from '../charts/chart-source';
import {
  VirtualInterfaceError,
  VirtualInterfaceService,
  type VirtualInterfaceUser,
} from './virtual-interface-service';
import { InMemoryVirtualInterfaceRepository } from './in-memory-virtual-interface-repository';
import type {
  VirtualInterfaceDataSource,
  VirtualMemberHourlySample,
  VirtualMemberTrafficSample,
} from './virtual-interface-data-source';

const NOW = Date.UTC(2026, 11, 16, 12, 0, 0);
const HOUR = 3_600_000;
const ADMIN: VirtualInterfaceUser = { id: 'admin-1', role: 'ADMIN', name: 'Admin' };
const VIEWER: VirtualInterfaceUser = { id: 'viewer-1', role: 'VIEWER', name: 'Viewer' };

class Clock {
  constructor(public nowMs: number) {}
  now = (): number => this.nowMs;
}

class FakeSource implements VirtualInterfaceDataSource {
  readonly raw = new Map<string, VirtualMemberTrafficSample[]>();
  readonly hourly = new Map<string, VirtualMemberHourlySample[]>();
  rawCalls = 0;
  hourlyCalls = 0;

  addSeries(interfaceId: string, fromMs: number, toMs: number, cadenceMs: number, rxBps: number, txBps: number): void {
    const rows: VirtualMemberTrafficSample[] = [];
    for (let t = fromMs; t < toMs; t += cadenceMs) rows.push({ interfaceId, timestamp: t, rxBps, txBps });
    this.raw.set(interfaceId, [...(this.raw.get(interfaceId) ?? []), ...rows]);
  }

  addHourly(interfaceId: string, fromMs: number, toMs: number, rxBps: number, txBps: number): void {
    const rows: VirtualMemberHourlySample[] = [];
    for (let t = fromMs; t < toMs; t += HOUR) rows.push({ interfaceId, bucketStart: t, sampleCount: 60, rawCount: 60, rxBpsAvg: rxBps, txBpsAvg: txBps });
    this.hourly.set(interfaceId, [...(this.hourly.get(interfaceId) ?? []), ...rows]);
  }

  async memberTrafficSamples(interfaceIds: readonly string[], fromMs: number, toMs: number, limit = 250_000): Promise<VirtualMemberTrafficSample[]> {
    this.rawCalls += 1;
    const ids = new Set(interfaceIds);
    return [...this.raw.entries()]
      .filter(([id]) => ids.has(id))
      .flatMap(([, rows]) => rows)
      .filter((row) => row.timestamp >= fromMs && row.timestamp < toMs)
      .sort((left, right) => left.timestamp - right.timestamp || left.interfaceId.localeCompare(right.interfaceId))
      .slice(0, limit);
  }

  async memberHourlyRows(interfaceIds: readonly string[], fromMs: number, toMs: number, _rawCutoffMs: number): Promise<VirtualMemberHourlySample[]> {
    this.hourlyCalls += 1;
    const ids = new Set(interfaceIds);
    return [...this.hourly.entries()]
      .filter(([id]) => ids.has(id))
      .flatMap(([, rows]) => rows)
      .filter((row) => row.bucketStart >= fromMs && row.bucketStart < toMs)
      .sort((left, right) => left.bucketStart - right.bucketStart || left.interfaceId.localeCompare(right.interfaceId));
  }
}

class FakeInventory {
  readonly interfaces = new Map<string, InterfaceTarget>();

  constructor(ids = ['if-1', 'if-2', 'if-3']) {
    for (const id of ids) this.put(id);
  }

  put(id: string, hostname = `BNG-${id}`): void {
    this.interfaces.set(id, {
      id,
      name: `100GE0/${id.slice(-1)}`,
      alias: `Cliente-${id}`,
      description: `Descrição ${id}`,
      deviceDisplayName: hostname,
      speedBps: 100e9,
      deviceId: `dev-${id}`,
      hostname,
      site: 'VTA',
    });
  }

  remove(id: string): void {
    this.interfaces.delete(id);
  }

  async getInterface(id: string): Promise<InterfaceTarget | null> {
    return this.interfaces.get(id) ?? null;
  }
}

function setup(options: {
  operator?: string;
  pollIntervalSeconds?: number;
  nowMs?: number;
  inventory?: FakeInventory;
  source?: FakeSource;
  repository?: InMemoryVirtualInterfaceRepository;
} = {}) {
  const clock = new Clock(options.nowMs ?? NOW);
  const repository = options.repository ?? new InMemoryVirtualInterfaceRepository();
  const source = options.source ?? new FakeSource();
  const inventory = options.inventory ?? new FakeInventory();
  const service = new VirtualInterfaceService({
    repository,
    source,
    inventory: inventory as unknown as ChartInventory,
    operator: options.operator ?? 'IMPLANTAR',
    pollIntervalSeconds: options.pollIntervalSeconds ?? 60,
    now: clock.now,
  });
  return { clock, repository, source, inventory, service };
}

async function seedTwoMembers(source: FakeSource, clock: Clock, cadenceMs = 300_000, days = 2.5): Promise<void> {
  const from = clock.nowMs - Math.round(days * 24 * HOUR);
  const to = clock.nowMs + 4 * HOUR;
  source.addSeries('if-1', from, to, cadenceMs, 1000, 4000);
  source.addSeries('if-2', from, to, cadenceMs, 2000, 5000);
}

describe('VirtualInterfaceService', () => {
  it('cria com cadência automática, faz backfill de 48 h e expõe estado/frescor', async () => {
    const { clock, repository, source, service } = setup();
    await seedTwoMembers(source, clock);

    const created = await service.create(ADMIN, {
      name: 'TOTAL-BORDA',
      description: 'Soma de dois membros',
      members: [{ interfaceId: 'if-1' }, { interfaceId: 'if-2' }],
    });

    expect(created.cadenceMode).toBe('AUTO');
    expect(created.cadenceSeconds).toBe(300);
    expect(created.status.state).toBe('READY');
    expect(created.status.fresh).toBe(true);
    expect(created.status.membersExpected).toBe(2);
    expect(created.status.membersPresent).toBe(2);
    expect(created.status.lastSampleAt).toBe(new Date(NOW - 300_000).toISOString());
    expect(created.status.backfill.status).toBe('COMPLETED');
    expect(created.currentRevision.effectiveFrom).toBe(new Date(0).toISOString());
    expect(created.currentRevision.members.map((member) => member.hostname)).toEqual(['BNG-if-1', 'BNG-if-2']);

    const samples = await repository.listSamples('IMPLANTAR', created.id, new Date(NOW - 48 * HOUR), new Date(NOW + 1000));
    expect(samples.length).toBe(576);
    const last = samples[samples.length - 1]!;
    expect(last.timestamp.getTime()).toBe(NOW - 300_000);
    expect(last.rxBps).toBe(3000);
    expect(last.txBps).toBe(9000);
    expect(last.membersPresent).toBe(2);
    expect(last.source).toBe('BACKFILL_RAW');
    expect(last.quality).toBe('COMPLETE');

    const jobs = await repository.listBackfillJobs(created.id, 5);
    expect(jobs[0]?.mode).toBe('AUTO_48H');
    expect(jobs[0]?.status).toBe('COMPLETED');
  });

  it('escolhe a cadência efetiva mais lenta e recusa cadência manual mais rápida que a coleta', async () => {
    const { clock, source, service } = setup();
    const from = clock.nowMs - 48 * HOUR;
    const to = clock.nowMs + HOUR;
    source.addSeries('if-1', from, to, 60_000, 1000, 4000);
    source.addSeries('if-2', from, to, 300_000, 2000, 5000);

    await expect(
      service.create(ADMIN, {
        name: 'RAPIDA',
        members: [{ interfaceId: 'if-1' }, { interfaceId: 'if-2' }],
        cadenceMode: 'MANUAL',
        cadenceSeconds: 60,
      }),
    ).rejects.toMatchObject({ status: 400, code: 'VIRTUAL_CADENCE_TOO_FAST', extra: { minAllowedSeconds: 300, suggestedSeconds: 300 } });

    const created = await service.create(ADMIN, {
      name: 'LENTA',
      members: [{ interfaceId: 'if-1' }, { interfaceId: 'if-2' }],
    });
    expect(created.cadenceSeconds).toBe(300);
  });

  it('mantém zero coletado e nunca soma lacuna/amostra antiga fora da tolerância', async () => {
    const { clock, repository, source, service } = setup({ nowMs: 0 });
    const from = 0;
    source.raw.set('if-1', [
      { interfaceId: 'if-1', timestamp: from, rxBps: 0, txBps: 0 },
      { interfaceId: 'if-1', timestamp: from + 300_000, rxBps: 0, txBps: 0 },
    ]);
    source.raw.set('if-2', [{ interfaceId: 'if-2', timestamp: from, rxBps: 500, txBps: 700 }]);

    const created = await service.create(ADMIN, {
      name: 'COM-LACUNA',
      members: [{ interfaceId: 'if-1' }, { interfaceId: 'if-2' }],
      cadenceMode: 'MANUAL',
      cadenceSeconds: 300,
    });
    clock.nowMs = from + 1_200_000;
    const result = await service.backfillNow(ADMIN, created.id, { from: new Date(from), to: new Date(from + 1_200_000) });
    expect(result.interface.status.lastSampleAt).not.toBeNull();

    const samples = await repository.listSamples('IMPLANTAR', created.id, new Date(from), new Date(from + 1_200_000));
    expect(samples.map((sample) => sample.timestamp.getTime())).toEqual([from, from + 300_000]);
    expect(samples[0]).toMatchObject({ rxBps: 500, txBps: 700, alignedMembers: 0, quality: 'COMPLETE' });
    // Bucket seguinte usa a última amostra válida de if-2 dentro da tolerância (300 s), sem virar zero.
    expect(samples[1]).toMatchObject({ rxBps: 500, txBps: 700, alignedMembers: 1, quality: 'ALIGNED' });
    expect(source.rawCalls).toBeGreaterThan(0);
    expect(result.job.status).toBe('PARTIAL');
  });

  it('cria revisão ao alterar membros e não reescreve o histórico anterior', async () => {
    const { clock, repository, source, service } = setup();
    await seedTwoMembers(source, clock, 300_000, 1.2);
    source.addSeries('if-3', NOW - 30 * HOUR, NOW + 3 * HOUR, 300_000, 7000, 8000);

    const created = await service.create(ADMIN, {
      name: 'REVISOES',
      members: [{ interfaceId: 'if-1' }, { interfaceId: 'if-2' }],
      cadenceMode: 'MANUAL',
      cadenceSeconds: 300,
    });
    const before = await repository.listSamples('IMPLANTAR', created.id, new Date(NOW - 300_000), new Date(NOW));
    expect(before.some((sample) => sample.revisionVersion === 1 && sample.rxBps === 3000)).toBe(true);

    const updated = await service.update(ADMIN, created.id, {
      version: created.version,
      members: [{ interfaceId: 'if-1' }, { interfaceId: 'if-3' }],
      cadenceMode: 'MANUAL',
      cadenceSeconds: 300,
    });
    expect(updated.currentRevision.version).toBe(2);
    expect(updated.currentRevision.effectiveFrom).toBe(new Date(NOW).toISOString());

    clock.nowMs = NOW + 600_000;
    await service.evaluateDue();
    const samples = await repository.listSamples('IMPLANTAR', created.id, new Date(NOW - 300_000), new Date(NOW + 600_000));
    const old = samples.find((sample) => sample.timestamp.getTime() === NOW - 300_000);
    const fresh = samples.find((sample) => sample.timestamp.getTime() === NOW);
    expect(old).toMatchObject({ revisionVersion: 1, rxBps: 3000 });
    expect(fresh).toMatchObject({ revisionVersion: 2, rxBps: 8000 });
  });

  it('faz backfill manual em lotes com médias horárias antigas sem inventar mínimos/máximos', async () => {
    const { clock, repository, source, service } = setup();
    const from = NOW - 10 * 24 * HOUR;
    source.addSeries('if-1', from, NOW + HOUR, HOUR, 1000, 4000);
    source.addSeries('if-2', from, NOW + HOUR, HOUR, 2000, 5000);
    source.addHourly('if-1', from, NOW - 8 * 24 * HOUR, 1100, 4100);
    source.addHourly('if-2', from, NOW - 8 * 24 * HOUR, 2200, 5200);

    const created = await service.create(ADMIN, {
      name: 'HISTORICO-LONGO',
      members: [{ interfaceId: 'if-1' }, { interfaceId: 'if-2' }],
      cadenceMode: 'MANUAL',
      cadenceSeconds: 3600,
    });
    const result = await service.backfillNow(ADMIN, created.id, { from, to: NOW });
    expect(result.job.status).toBe('COMPLETED');
    expect(result.interface.status.backfill.processedBuckets).toBeGreaterThanOrEqual(48 + 192);

    const hourly = await repository.listHourly('IMPLANTAR', created.id, new Date(from), new Date(NOW));
    const oldHour = hourly.find((row) => row.bucketStart.getTime() === from);
    expect(oldHour).toMatchObject({
      source: 'BACKFILL_HOURLY',
      quality: 'HOURLY_APPROX',
      rxBpsAvg: 3300,
      txBpsAvg: 9300,
      rxBpsMin: null,
      rxBpsMax: null,
      txBpsMin: null,
      txBpsMax: null,
    });
    const recentHour = hourly.find((row) => row.bucketStart.getTime() === NOW - 3 * 24 * HOUR);
    expect(recentHour?.source).toBe('SCHEDULER');
    expect(recentHour?.rxBpsMin).toBe(3000);
    expect(recentHour?.rxBpsMax).toBe(3000);
  });

  it('informa NO_DATA quando não há amostras e BROKEN_MEMBERS quando um membro some do inventário', async () => {
    const { clock, inventory, source, service } = setup();
    const created = await service.create(ADMIN, {
      name: 'SEM-DADOS',
      members: [{ interfaceId: 'if-1' }, { interfaceId: 'if-2' }],
      cadenceMode: 'MANUAL',
      cadenceSeconds: 300,
    });
    expect(created.status.state).toBe('NO_DATA');
    expect(created.status.fresh).toBe(false);
    expect(created.status.lastSampleAt).toBeNull();
    expect(created.status.message).toContain('Ainda não há');

    const other = setup();
    await seedTwoMembers(other.source, other.clock);
    const withData = await other.service.create(ADMIN, {
      name: 'QUEBRA',
      members: [{ interfaceId: 'if-1' }, { interfaceId: 'if-2' }],
      cadenceMode: 'MANUAL',
      cadenceSeconds: 300,
    });
    other.inventory.remove('if-2');
    other.clock.nowMs += 600;
    await other.service.evaluateDue();
    const broken = await other.service.get(ADMIN, withData.id);
    expect(broken.status.state).toBe('BROKEN_MEMBERS');
    expect(broken.status.errorCode).toBe('MEMBER_NOT_FOUND');
    expect(broken.status.fresh).toBe(false);
  });

  it('prune remove amostras brutas além de 8 dias', async () => {
    const { clock, repository, source, service } = setup();
    await seedTwoMembers(source, clock);
    const created = await service.create(ADMIN, {
      name: 'PODA',
      members: [{ interfaceId: 'if-1' }, { interfaceId: 'if-2' }],
    });
    await repository.upsertSamples('IMPLANTAR', created.id, [
      {
        timestamp: new Date(NOW - 10 * 24 * HOUR),
        revisionVersion: 1,
        rxBps: 1,
        txBps: 2,
        memberCount: 2,
        membersPresent: 2,
        alignedMembers: 0,
        quality: 'COMPLETE',
        source: 'BACKFILL_RAW',
      },
    ]);
    const oldHour = new Date(NOW - 400 * 24 * HOUR);
    await repository.upsertHourly('IMPLANTAR', created.id, [
      {
        bucketStart: oldHour,
        sampleCount: 1,
        rxBpsAvg: 1,
        rxBpsMin: null,
        rxBpsMax: null,
        txBpsAvg: 2,
        txBpsMin: null,
        txBpsMax: null,
        quality: 'HOURLY_APPROX',
        source: 'BACKFILL_HOURLY',
        firstSampleAt: null,
        lastSampleAt: null,
      },
    ]);
    await service.evaluateDue();
    const old = await repository.listSamples('IMPLANTAR', created.id, new Date(NOW - 11 * 24 * HOUR), new Date(NOW - 9 * 24 * HOUR));
    expect(old).toHaveLength(0);
    const oldHourly = await repository.listHourly('IMPLANTAR', created.id, new Date(NOW - 401 * 24 * HOUR), new Date(NOW - 399 * 24 * HOUR));
    expect(oldHourly).toHaveLength(0);
  });

  it('aplica RBAC, isolamento por operadora, duplicidade e validação de membros', async () => {
    const repository = new InMemoryVirtualInterfaceRepository();
    const source = new FakeSource();
    const inventory = new FakeInventory();
    const first = setup({ repository, source, inventory, operator: 'IMPLANTAR' });
    await seedTwoMembers(source, first.clock);
    const created = await first.service.create(ADMIN, {
      name: 'COMPARTILHADA',
      members: [{ interfaceId: 'if-1' }, { interfaceId: 'if-2' }],
    });

    const viewerView = await first.service.get(VIEWER, created.id);
    expect(viewerView.permissions.canManage).toBe(false);
    await expect(first.service.create(VIEWER, { name: 'X', members: [{ interfaceId: 'if-1' }] })).rejects.toMatchObject({ status: 403, code: 'CHARTS_FORBIDDEN' });
    await expect(first.service.update(VIEWER, created.id, { version: 1, name: 'Y' })).rejects.toMatchObject({ status: 403, code: 'CHARTS_FORBIDDEN' });

    await expect(
      first.service.create(ADMIN, {
        name: 'DUPLICADA',
        members: [{ interfaceId: 'if-2' }, { interfaceId: 'if-1' }],
      }),
    ).rejects.toMatchObject({ status: 409, code: 'VIRTUAL_INTERFACE_DUPLICATE_MEMBERS', extra: { existingId: created.id } });
    await expect(
      first.service.create(ADMIN, { name: 'MEMBRO-REPETIDO', members: [{ interfaceId: 'if-1' }, { interfaceId: 'if-1' }] }),
    ).rejects.toMatchObject({ status: 400, code: 'VIRTUAL_MEMBERS_DUPLICATED' });
    await expect(
      first.service.create(ADMIN, { name: 'SEM-MEMBRO', members: [{ interfaceId: 'if-inexistente' }] }),
    ).rejects.toMatchObject({ status: 400, code: 'VIRTUAL_MEMBER_NOT_FOUND' });

    const second = setup({ repository, source, inventory, operator: 'SPEEDYWAY' });
    const listed = await second.service.list(ADMIN);
    expect(listed.interfaces).toHaveLength(0);
    await expect(second.service.get(ADMIN, created.id)).rejects.toMatchObject({ status: 404, code: 'VIRTUAL_INTERFACE_NOT_FOUND' });
    // A mesma composição pode existir em outra operadora, sem misturar inventários.
    const other = await second.service.create(ADMIN, {
      name: 'COMPARTILHADA',
      members: [{ interfaceId: 'if-1' }, { interfaceId: 'if-2' }],
    });
    expect(other.operator).toBe('SPEEDYWAY');
    expect((await first.service.list(ADMIN)).interfaces).toHaveLength(1);
    expect((await second.service.list(ADMIN)).interfaces).toHaveLength(1);

    const archived = await first.service.archive(ADMIN, created.id, created.version);
    expect(archived.archived).toBe(true);
    expect(archived.status.state).toBe('DISABLED');
    await expect(first.service.update(ADMIN, created.id, { version: archived.version, name: 'Z' })).rejects.toMatchObject({ status: 409, code: 'VIRTUAL_INTERFACE_ARCHIVED' });
  });
});
