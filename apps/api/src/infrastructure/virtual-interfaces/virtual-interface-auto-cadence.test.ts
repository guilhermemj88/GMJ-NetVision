import { describe, expect, it } from 'vitest';
import type { VirtualInterfaceMemberSnapshot } from '@gmj/shared';
import { InMemoryVirtualInterfaceRepository } from './in-memory-virtual-interface-repository';
import { VirtualInterfaceEvaluator } from './virtual-interface-evaluator';
import type {
  VirtualInterfaceDataSource,
  VirtualMemberHourlySample,
  VirtualMemberTrafficSample,
} from './virtual-interface-data-source';

const NOW = Date.UTC(2026, 11, 18, 12, 0, 0);
const MINUTE = 60_000;
const OPERATOR = 'IMPLANTAR';

class Clock {
  constructor(public nowMs: number) {}
  now = (): number => this.nowMs;
}

class MutableSource implements VirtualInterfaceDataSource {
  readonly raw = new Map<string, VirtualMemberTrafficSample[]>();

  setSeries(interfaceId: string, fromMs: number, toMs: number, cadenceMs: number, rxBps: number, txBps: number): void {
    const rows: VirtualMemberTrafficSample[] = [];
    for (let t = fromMs; t < toMs; t += cadenceMs) rows.push({ interfaceId, timestamp: t, rxBps, txBps });
    this.raw.set(interfaceId, rows);
  }

  async memberTrafficSamples(interfaceIds: readonly string[], fromMs: number, toMs: number, limit = 250_000): Promise<VirtualMemberTrafficSample[]> {
    const ids = new Set(interfaceIds);
    return [...this.raw.entries()]
      .filter(([id]) => ids.has(id))
      .flatMap(([, rows]) => rows)
      .filter((row) => row.timestamp >= fromMs && row.timestamp < toMs)
      .sort((left, right) => left.timestamp - right.timestamp || left.interfaceId.localeCompare(right.interfaceId))
      .slice(0, limit);
  }

  async memberHourlyRows(): Promise<VirtualMemberHourlySample[]> {
    return [];
  }
}

function member(interfaceId: string, order: number): VirtualInterfaceMemberSnapshot {
  return {
    interfaceId,
    deviceId: `dev-${interfaceId}`,
    hostname: `BNG-${interfaceId}`,
    interfaceName: `Eth-Trunk${order}`,
    alias: null,
    description: null,
    order,
  };
}

async function seedRecord(
  repository: InMemoryVirtualInterfaceRepository,
  cadenceSeconds: number,
  members: VirtualInterfaceMemberSnapshot[] = [member('if-1', 0), member('if-2', 1)],
) {
  return repository.create({
    operator: OPERATOR,
    uid: 'total-teste',
    name: 'TOTAL-TESTE',
    description: null,
    calculation: 'SUM_TRAFFIC',
    cadenceMode: 'AUTO',
    cadenceSeconds,
    membersKey: 'members-key',
    searchText: '',
    createdById: null,
    revision: {
      version: 1,
      effectiveFrom: new Date(0),
      members,
      alignmentMode: 'HOLD_WITHIN_CADENCE',
      createdById: null,
    },
  });
}

function createEvaluator(
  repository: InMemoryVirtualInterfaceRepository,
  source: VirtualInterfaceDataSource,
  clock: Clock,
  overrides: Partial<ConstructorParameters<typeof VirtualInterfaceEvaluator>[0]['cadenceAuto']> = {},
) {
  return new VirtualInterfaceEvaluator({
    repository,
    source,
    operator: OPERATOR,
    now: clock.now,
    cadenceAuto: {
      evaluationIntervalMs: MINUTE,
      confirmations: 3,
      minChangeRatio: 0.15,
      cooldownMs: 10 * MINUTE,
      minWindowMs: 2 * 60 * MINUTE,
      maxWindowMs: 24 * 60 * MINUTE,
      ...overrides,
    },
  });
}

describe('VirtualInterfaceEvaluator — cadência AUTO', () => {
  it('reavalia a cadência real dos membros, aplica após confirmações e preserva o histórico', async () => {
    const clock = new Clock(NOW);
    const repository = new InMemoryVirtualInterfaceRepository();
    const source = new MutableSource();
    const record = await seedRecord(repository, 380);
    source.setSeries('if-1', NOW - 2 * 60 * MINUTE, NOW, 180_000, 1_000, 4_000);
    source.setSeries('if-2', NOW - 2 * 60 * MINUTE, NOW, 180_000, 2_000, 5_000);
    const evaluator = createEvaluator(repository, source, clock);

    await evaluator.evaluateDue();
    let current = await repository.get(OPERATOR, record.id);
    expect(current?.cadenceSeconds).toBe(380);
    expect(current?.lastQuality?.cadenceAuto).toMatchObject({
      status: 'CANDIDATE',
      candidateSeconds: 180,
      candidateConfirmations: 1,
      observedSeconds: 180,
    });

    clock.nowMs += MINUTE;
    await evaluator.evaluateDue();
    current = await repository.get(OPERATOR, record.id);
    expect(current?.cadenceSeconds).toBe(380);
    expect(current?.lastQuality?.cadenceAuto).toMatchObject({
      status: 'CANDIDATE',
      candidateSeconds: 180,
      candidateConfirmations: 2,
    });

    clock.nowMs += MINUTE;
    await evaluator.evaluateDue();
    current = await repository.get(OPERATOR, record.id);
    expect(current?.cadenceSeconds).toBe(180);
    expect(current?.lastQuality?.cadenceAuto).toMatchObject({
      status: 'CHANGED',
      observedSeconds: 180,
      candidateConfirmations: 0,
      currentSeconds: 180,
    });
    const samples = await repository.listSamples(OPERATOR, record.id, new Date(0), new Date(NOW + MINUTE));
    expect(samples.length).toBeGreaterThan(0);
    expect(new Set(samples.map((sample) => sample.timestamp.getTime())).size).toBe(samples.length);
    expect(samples.every((sample) => sample.rxBps === 3_000 && sample.txBps === 9_000)).toBe(true);
  });

  it('considera membros com frequências diferentes e usa a cadência efetiva mais lenta', async () => {
    const clock = new Clock(NOW);
    const repository = new InMemoryVirtualInterfaceRepository();
    const source = new MutableSource();
    const record = await seedRecord(repository, 60);
    source.setSeries('if-1', NOW - 2 * 60 * MINUTE, NOW, 60_000, 1_000, 4_000);
    source.setSeries('if-2', NOW - 2 * 60 * MINUTE, NOW, 180_000, 2_000, 5_000);
    const evaluator = createEvaluator(repository, source, clock);

    for (let index = 0; index < 3; index += 1) {
      await evaluator.evaluateDue();
      clock.nowMs += MINUTE;
    }
    const current = await repository.get(OPERATOR, record.id);
    expect(current?.cadenceSeconds).toBe(180);
    expect(current?.lastQuality?.cadenceAuto).toMatchObject({
      status: 'CHANGED',
      observedMemberSeconds: { 'if-1': 60, 'if-2': 180 },
    });
    const samples = await repository.listSamples(OPERATOR, record.id, new Date(0), new Date(NOW + 2 * MINUTE));
    expect(samples.length).toBeGreaterThan(0);
    expect(samples.every((sample) => sample.rxBps === 3_000 && sample.txBps === 9_000)).toBe(true);
  });

  it('converge para 60 s quando todos os membros passam à coleta seletiva de 60 s, preservando o histórico', async () => {
    const clock = new Clock(NOW);
    const repository = new InMemoryVirtualInterfaceRepository();
    const source = new MutableSource();
    const record = await seedRecord(repository, 180);
    source.setSeries('if-1', NOW - 2 * 60 * MINUTE, NOW, 180_000, 1_000, 4_000);
    source.setSeries('if-2', NOW - 2 * 60 * MINUTE, NOW, 180_000, 2_000, 5_000);
    const evaluator = createEvaluator(repository, source, clock);

    // Antes: 180 s (coleta normal) — histórico começa a ser formado.
    await evaluator.evaluateDue();
    const before = await repository.listSamples(OPERATOR, record.id, new Date(0), new Date(NOW + MINUTE));
    expect(before.length).toBeGreaterThan(0);

    // Coleta seletiva: os dois membros passam a ser amostrados a cada 60 s.
    clock.nowMs += 11 * MINUTE;
    source.setSeries('if-1', clock.nowMs - 2 * 60 * MINUTE, clock.nowMs, 60_000, 1_000, 4_000);
    source.setSeries('if-2', clock.nowMs - 2 * 60 * MINUTE, clock.nowMs, 60_000, 2_000, 5_000);
    for (let index = 0; index < 3; index += 1) {
      await evaluator.evaluateDue();
      clock.nowMs += MINUTE;
    }
    const current = await repository.get(OPERATOR, record.id);
    expect(current?.cadenceSeconds).toBe(60);
    expect(current?.lastQuality?.cadenceAuto).toMatchObject({
      status: 'CHANGED',
      observedSeconds: 60,
      observedMemberSeconds: { 'if-1': 60, 'if-2': 60 },
    });
    // Amostras antigas não são reescritas e as novas continuam somando os dois membros.
    const after = await repository.listSamples(OPERATOR, record.id, new Date(0), new Date(clock.nowMs + 60 * MINUTE));
    expect(after.length).toBeGreaterThanOrEqual(before.length);
    expect(after.every((sample) => sample.rxBps === 3_000 && sample.txBps === 9_000)).toBe(true);
    expect(new Set(after.map((sample) => sample.timestamp.getTime())).size).toBe(after.length);
  });

  it('exige confirmações consecutivas e cooldown antes de mudar novamente', async () => {
    const clock = new Clock(NOW);
    const repository = new InMemoryVirtualInterfaceRepository();
    const source = new MutableSource();
    const record = await seedRecord(repository, 180);
    source.setSeries('if-1', NOW - 2 * 60 * MINUTE, NOW, 180_000, 1_000, 4_000);
    source.setSeries('if-2', NOW - 2 * 60 * MINUTE, NOW, 180_000, 2_000, 5_000);
    const evaluator = createEvaluator(repository, source, clock);

    // Ainda não há mudança: a cadência atual já coincide com a observada.
    await evaluator.evaluateDue();
    expect((await repository.get(OPERATOR, record.id))?.cadenceSeconds).toBe(180);

    // Proposta 240 chegando de forma intermitente não pode trocar a cadência.
    const setFast = () => {
      source.setSeries('if-1', clock.nowMs - 2 * 60 * MINUTE, clock.nowMs, 240_000, 1_000, 4_000);
      source.setSeries('if-2', clock.nowMs - 2 * 60 * MINUTE, clock.nowMs, 240_000, 2_000, 5_000);
    };
    const setSlow = () => {
      source.setSeries('if-1', clock.nowMs - 2 * 60 * MINUTE, clock.nowMs, 180_000, 1_000, 4_000);
      source.setSeries('if-2', clock.nowMs - 2 * 60 * MINUTE, clock.nowMs, 180_000, 2_000, 5_000);
    };
    clock.nowMs += 11 * MINUTE;
    setFast();
    await evaluator.evaluateDue();
    expect((await repository.get(OPERATOR, record.id))?.lastQuality?.cadenceAuto).toMatchObject({
      status: 'CANDIDATE',
      candidateSeconds: 240,
      candidateConfirmations: 1,
    });
    clock.nowMs += MINUTE;
    setSlow();
    await evaluator.evaluateDue();
    expect((await repository.get(OPERATOR, record.id))?.lastQuality?.cadenceAuto).toMatchObject({
      status: 'STABLE',
      candidateSeconds: null,
    });
    clock.nowMs += MINUTE;
    setFast();
    await evaluator.evaluateDue();
    clock.nowMs += MINUTE;
    await evaluator.evaluateDue();
    expect((await repository.get(OPERATOR, record.id))?.cadenceSeconds).toBe(180);
    clock.nowMs += MINUTE;
    await evaluator.evaluateDue();
    const changed = await repository.get(OPERATOR, record.id);
    expect(changed?.cadenceSeconds).toBe(240);
    expect(changed?.lastQuality?.cadenceAuto).toMatchObject({ status: 'CHANGED', currentSeconds: 240 });

    // Logo após a mudança, o cooldown bloqueia nova alteração mesmo com 3 confirmações.
    clock.nowMs += 4 * MINUTE;
    for (let index = 0; index < 3; index += 1) {
      source.setSeries('if-1', clock.nowMs - 2 * 60 * MINUTE, clock.nowMs, 180_000, 1_000, 4_000);
      source.setSeries('if-2', clock.nowMs - 2 * 60 * MINUTE, clock.nowMs, 180_000, 2_000, 5_000);
      await evaluator.evaluateDue();
      clock.nowMs += MINUTE;
    }
    expect((await repository.get(OPERATOR, record.id))?.cadenceSeconds).toBe(240);
  });

  it('mantém a cadência atual em lacuna de dados sem gerar zeros ou apagar histórico', async () => {
    const clock = new Clock(NOW);
    const repository = new InMemoryVirtualInterfaceRepository();
    const source = new MutableSource();
    const record = await seedRecord(repository, 180);
    source.setSeries('if-1', NOW - 2 * 60 * MINUTE, NOW, 180_000, 1_000, 4_000);
    source.setSeries('if-2', NOW - 2 * 60 * MINUTE, NOW, 180_000, 2_000, 5_000);
    const evaluator = createEvaluator(repository, source, clock);
    await evaluator.evaluateDue();
    const before = await repository.listSamples(OPERATOR, record.id, new Date(0), new Date(NOW + MINUTE));
    source.raw.clear();
    clock.nowMs += 11 * MINUTE;
    await evaluator.evaluateDue();
    const current = await repository.get(OPERATOR, record.id);
    expect(current?.cadenceSeconds).toBe(180);
    expect(current?.lastQuality?.cadenceAuto).toMatchObject({
      status: 'DATA_GAP',
      observedSeconds: null,
      candidateSeconds: null,
    });
    const after = await repository.listSamples(OPERATOR, record.id, new Date(0), new Date(NOW + 20 * MINUTE));
    expect(after.length).toBeGreaterThanOrEqual(before.length);
    expect(after.every((sample) => sample.rxBps === 3_000)).toBe(true);
  });
});
