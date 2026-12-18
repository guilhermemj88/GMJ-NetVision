import { mkdirSync, mkdtempSync, readFileSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  SnmpRequestGovernor,
  currentSnmpCategory,
  runWithSnmpCategory,
  runWithSnmpWaitMetrics,
  snmpGovernorConfig,
  type SnmpGovernorConfig,
} from './snmp-governor';

const delay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

function sharedGovernor(file: string, overrides: Partial<SnmpGovernorConfig> = {}) {
  return new SnmpRequestGovernor({
    enabled: true,
    maxRequestsPerSecond: 1_000,
    maxBurst: 100,
    maxInFlightGlobal: 2,
    maxInFlightPerHost: 1,
    categoryShares: { POLL: 70, AUXILIARY: 10, DISCOVERY: 10, FAST: 10 },
    budgetFile: file,
    budgetFileRequired: true,
    reservationTtlMs: 30_000,
    ...overrides,
  });
}

function governor(overrides: Partial<ConstructorParameters<typeof SnmpRequestGovernor>[0]> = {}) {
  return new SnmpRequestGovernor({
    enabled: true,
    maxRequestsPerSecond: 100,
    maxBurst: 20,
    maxInFlightGlobal: 8,
    maxInFlightPerHost: 2,
    categoryShares: { POLL: 45, AUXILIARY: 20, DISCOVERY: 10, FAST: 25 },
    budgetFile: null,
    ...overrides,
  });
}

describe('SnmpRequestGovernor', () => {
  it('limita taxa global e rajada', async () => {
    const g = governor({ maxRequestsPerSecond: 20, maxBurst: 2, maxInFlightGlobal: 10, maxInFlightPerHost: 10 });
    const release1 = await g.acquire('h1', 'POLL');
    const release2 = await g.acquire('h1', 'POLL');
    const started = Date.now();
    const release3Promise = g.acquire('h1', 'POLL');
    let third: (() => void) | null = null;
    void release3Promise.then((release) => { third = release; });
    await delay(15);
    expect(third).toBeNull();
    await release3Promise;
    expect(Date.now() - started).toBeGreaterThanOrEqual(25); // 1 token a 20 req/s = ~50 ms
    release1();
    release2();
    third!();
    expect(g.requestsGranted).toBe(3);
  });

  it('limita requisições simultâneas globais e por host', async () => {
    const g = governor({ maxRequestsPerSecond: 1000, maxBurst: 100, maxInFlightGlobal: 2, maxInFlightPerHost: 1 });
    const a1 = await g.acquire('h1', 'POLL');
    let a2: (() => void) | null = null;
    const pA2 = g.acquire('h1', 'POLL').then((release) => { a2 = release; return release; });
    const b1 = await g.acquire('h2', 'POLL');
    expect(g.snapshot().activeGlobal).toBe(2);
    expect(g.snapshot().activeByHost).toEqual({ h1: 1, h2: 1 });
    let c1: (() => void) | null = null;
    const pC1 = g.acquire('h3', 'POLL').then((release) => { c1 = release; return release; });
    await delay(10);
    expect(a2).toBeNull();
    expect(c1).toBeNull();
    a1();
    await pA2;
    await delay(0);
    // slot global continua ocupado por h2; h3 só entra quando h2 liberar
    expect(c1).toBeNull();
    b1();
    await pC1;
    expect(c1).not.toBeNull();
    a2!();
    c1!();
    expect(g.snapshot().activeGlobal).toBe(0);
  });

  it('aplica orçamento por categoria (FAST não consome o bucket de POLL)', async () => {
    const g = governor({
      maxRequestsPerSecond: 100,
      maxBurst: 10,
      categoryShares: { POLL: 100, AUXILIARY: 0, DISCOVERY: 0, FAST: 0 },
    });
    // normalização: nenhuma categoria fica com taxa zero (piso de 1%)
    const config = g.getConfig();
    expect(config.categoryShares.POLL).toBeGreaterThan(90);
    expect(config.categoryShares.FAST).toBeGreaterThan(0);
    const release = await g.acquire('h1', 'POLL');
    release();
    expect(g.snapshot().categoryShares.POLL).toBeGreaterThan(90);
  });

  it('compartilha o token bucket entre processos via arquivo com trava atômica', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'netvision-snmp-budget-'));
    const file = join(dir, 'budget.json');
    try {
      const config = {
        enabled: true,
        maxRequestsPerSecond: 10,
        maxBurst: 1,
        maxInFlightGlobal: 10,
        maxInFlightPerHost: 10,
        categoryShares: { POLL: 100, AUXILIARY: 0, DISCOVERY: 0, FAST: 0 },
        budgetFile: file,
      };
      const a = new SnmpRequestGovernor(config);
      const b = new SnmpRequestGovernor(config);
      const started = Date.now();
      const r1 = await a.acquire('h1', 'POLL');
      r1();
      const r2 = await b.acquire('h1', 'POLL');
      r2();
      expect(Date.now() - started).toBeGreaterThanOrEqual(60);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('contexto de categoria acompanha a operação assíncrona', async () => {
    expect(currentSnmpCategory()).toBe('POLL');
    await runWithSnmpCategory('FAST', async () => {
      expect(currentSnmpCategory()).toBe('FAST');
      await delay(1);
      expect(currentSnmpCategory()).toBe('FAST');
    });
    expect(currentSnmpCategory()).toBe('POLL');
  });

  it('configuração padrão é conservadora e baseada nas medições (12 req/s, burst 24)', () => {
    expect(snmpGovernorConfig({ NODE_ENV: 'production' })).toMatchObject({
      enabled: true,
      maxRequestsPerSecond: 12,
      maxBurst: 24,
      maxInFlightGlobal: 8,
      maxInFlightPerHost: 2,
    });
    expect(snmpGovernorConfig({ NODE_ENV: 'test' }).enabled).toBe(false);
  });

  it('acumula a espera pelo governador no contexto da tarefa, preserva a categoria e não vaza entre tarefas', async () => {
    const g = governor({
      maxRequestsPerSecond: 20,
      maxBurst: 1,
      maxInFlightGlobal: 8,
      maxInFlightPerHost: 2,
    });
    const metrics = { governorWaitMs: 0 };
    await runWithSnmpWaitMetrics(metrics, () =>
      runWithSnmpCategory('AUXILIARY', async () => {
        expect(currentSnmpCategory()).toBe('AUXILIARY');
        const first = await g.acquire('h1');
        first();
        const second = await g.acquire('h1');
        second();
        expect(currentSnmpCategory()).toBe('AUXILIARY');
      }),
    );
    expect(metrics.governorWaitMs).toBeGreaterThanOrEqual(25);
    const captured = metrics.governorWaitMs;
    const outside = await g.acquire('h1', 'FAST');
    outside();
    expect(metrics.governorWaitMs).toBe(captured);
    expect(currentSnmpCategory()).toBe('POLL');
  });

  it('não deixa uma categoria faminta: FAST obtém token mesmo sob rajada de POLL', async () => {
    const g = governor({
      maxRequestsPerSecond: 60,
      maxBurst: 3,
      maxInFlightGlobal: 8,
      maxInFlightPerHost: 2,
      categoryShares: { POLL: 45, AUXILIARY: 20, DISCOVERY: 10, FAST: 25 },
    });
    let pollDone = 0;
    const pollBurst = Array.from({ length: 24 }, async () => {
      const release = await g.acquire('h1', 'POLL');
      release();
      pollDone += 1;
    });
    await delay(5);
    const fastStarted = Date.now();
    const fastRelease = await g.acquire('h2', 'FAST');
    const fastWaitMs = Date.now() - fastStarted;
    fastRelease();
    await Promise.all(pollBurst);
    expect(fastWaitMs).toBeLessThan(1_000);
    expect(pollDone).toBe(24);
  });

  it('em produção com arquivo explícito o orçamento compartilhado é obrigatório por padrão', () => {
    const config = snmpGovernorConfig({
      NODE_ENV: 'production',
      DEMO_MODE: 'false',
      SNMP_RATE_LIMIT_BUDGET_FILE: '/tmp/netvision-snmp-budget.json',
    });
    expect(config).toMatchObject({
      budgetFile: '/tmp/netvision-snmp-budget.json',
      budgetFileRequired: true,
      budgetFileMode: 0o600,
      reservationTtlMs: 30_000,
    });
    expect(
      snmpGovernorConfig({
        NODE_ENV: 'production',
        DEMO_MODE: 'false',
        SNMP_RATE_LIMIT_BUDGET_FILE: '/run/netvision-snmp/budget.json',
        SNMP_RATE_LIMIT_BUDGET_FILE_MODE: '0660',
      }).budgetFileMode,
    ).toBe(0o660);
    expect(
      snmpGovernorConfig({
        NODE_ENV: 'production',
        DEMO_MODE: 'false',
        SNMP_RATE_LIMIT_BUDGET_FILE: '/run/netvision-snmp/budget.json',
        SNMP_RATE_LIMIT_BUDGET_FILE_MODE: '0777',
      }).budgetFileMode,
    ).toBe(0o600);
    expect(
      snmpGovernorConfig({
        NODE_ENV: 'production',
        DEMO_MODE: 'false',
        SNMP_RATE_LIMIT_BUDGET_FILE: '/tmp/netvision-snmp-budget.json',
        SNMP_RATE_LIMIT_BUDGET_REQUIRED: 'false',
        SNMP_RATE_LIMIT_RESERVATION_TTL_MS: '45000',
      }),
    ).toMatchObject({ budgetFileRequired: false, reservationTtlMs: 45_000 });
    expect(
      snmpGovernorConfig({
        NODE_ENV: 'test',
        DEMO_MODE: 'false',
        SNMP_RATE_LIMIT_BUDGET_FILE: '/tmp/netvision-snmp-budget.json',
      }).budgetFileRequired,
    ).toBe(false);
  });

  it('compartilha global e por host entre instâncias e libera slots sincronamente', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'netvision-snmp-shared-'));
    const file = join(dir, 'budget.json');
    try {
      const a = sharedGovernor(file, { maxInFlightGlobal: 2, maxInFlightPerHost: 1 });
      const b = sharedGovernor(file, { maxInFlightGlobal: 2, maxInFlightPerHost: 1 });
      const r1 = await a.acquire('h1', 'POLL');
      let sameHost: (() => void) | null = null;
      const pSameHost = b.acquire('h1', 'POLL').then((release) => {
        sameHost = release;
        return release;
      });
      await delay(40);
      expect(sameHost).toBeNull();
      const rOtherHost = await b.acquire('h2', 'POLL');
      expect(rOtherHost).toBeTypeOf('function');
      r1();
      await pSameHost;
      expect(sameHost).toBeTypeOf('function');
      rOtherHost();
      sameHost!();
      const state = JSON.parse(readFileSync(file, 'utf8')) as { reservations: unknown[] };
      expect(state.reservations).toHaveLength(0);
      if (process.platform !== 'win32') {
        expect(statSync(file).mode & 0o777).toBe(0o600);
      }
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('aplica permissão 0660 quando o arquivo compartilhado usa grupo comum', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'netvision-snmp-mode-'));
    const file = join(dir, 'budget.json');
    try {
      const governor = sharedGovernor(file, { budgetFileMode: 0o660 });
      const release = await governor.acquire('h1', 'POLL');
      release();
      if (process.platform !== 'win32') {
        expect(statSync(file).mode & 0o777).toBe(0o660);
      }
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('mantém concorrência global atômica sob corrida de várias instâncias', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'netvision-snmp-race-'));
    const file = join(dir, 'budget.json');
    try {
      const config = {
        maxInFlightGlobal: 3,
        maxInFlightPerHost: 10,
        maxRequestsPerSecond: 5_000,
        maxBurst: 10_000,
      };
      const governors = [sharedGovernor(file, config), sharedGovernor(file, config), sharedGovernor(file, config)];
      let active = 0;
      let maxActive = 0;
      const tasks = Array.from({ length: 24 }, (_, index) => async () => {
        const governor = governors[index % governors.length]!;
        const release = await governor.acquire(`h${index}`, 'POLL');
        active += 1;
        maxActive = Math.max(maxActive, active);
        await delay(5);
        active -= 1;
        release();
      });
      await Promise.all(tasks.map((task) => task()));
      expect(maxActive).toBe(3);
      const state = JSON.parse(readFileSync(file, 'utf8')) as { reservations: unknown[] };
      expect(state.reservations).toHaveLength(0);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('recolhe reservas abandonadas por processo encerrado e por TTL expirado', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'netvision-snmp-abandoned-'));
    const file = join(dir, 'budget.json');
    try {
      const a = sharedGovernor(file, { maxInFlightGlobal: 1 });
      const release = await a.acquire('h1', 'POLL');
      // Simula processo encerrado: PID inexistente ainda dentro do TTL.
      const state = JSON.parse(readFileSync(file, 'utf8')) as {
        reservations: Array<{ id: string; host: string; pid: number; expiresAt: number }>;
      };
      state.reservations[0]!.pid = 2_000_000_000;
      writeFileSync(file, JSON.stringify(state));
      const b = sharedGovernor(file, { maxInFlightGlobal: 1 });
      const afterDeadPid = await b.acquire('h2', 'POLL');
      expect(afterDeadPid).toBeTypeOf('function');
      afterDeadPid();
      // Simula TTL expirado para o PID atual (rodada anterior).
      const state2 = JSON.parse(readFileSync(file, 'utf8')) as {
        reservations: Array<{ id: string; host: string; pid: number; expiresAt: number }>;
      };
      state2.reservations.push({ id: 'expired', host: 'h3', pid: process.pid, expiresAt: Date.now() - 1 });
      writeFileSync(file, JSON.stringify(state2));
      const c = sharedGovernor(file, { maxInFlightGlobal: 1 });
      const afterExpired = await c.acquire('h4', 'POLL');
      expect(afterExpired).toBeTypeOf('function');
      release();
      afterExpired();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('falha fechado com arquivo corrompido ou indisponível sem cair para o orçamento local total', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'netvision-snmp-corrupt-'));
    const file = join(dir, 'budget.json');
    const asDirectory = join(dir, 'budget-dir');
    try {
      writeFileSync(file, '{corrompido');
      const g = sharedGovernor(file, { budgetFileRequired: true });
      await expect(g.acquire('h1', 'POLL')).rejects.toMatchObject({
        code: 'SNMP_GOVERNOR_BUDGET_CORRUPT',
      });
      expect(g.requestsGranted).toBe(0);
      expect(g.snapshot()).toMatchObject({ activeGlobal: 0, lastSharedError: expect.stringContaining('SNMP_GOVERNOR_BUDGET_CORRUPT') });
      expect(readFileSync(file, 'utf8')).toBe('{corrompido');

      mkdirSync(asDirectory);
      const h = sharedGovernor(asDirectory, { budgetFileRequired: true });
      await expect(h.acquire('h1', 'POLL')).rejects.toMatchObject({
        code: expect.stringMatching(/^SNMP_GOVERNOR_BUDGET_(UNAVAILABLE|CORRUPT|READ|WRITE)/),
      });
      expect(h.requestsGranted).toBe(0);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('só usa fallback local quando o modo compartilhado não é obrigatório', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'netvision-snmp-fallback-'));
    const file = join(dir, 'budget.json');
    try {
      writeFileSync(file, '{corrompido');
      const g = sharedGovernor(file, { budgetFileRequired: false });
      const release = await g.acquire('h1', 'POLL');
      expect(release).toBeTypeOf('function');
      expect(g.snapshot()).toMatchObject({
        activeGlobal: 1,
        lastSharedError: expect.stringContaining('SNMP_GOVERNOR_BUDGET_CORRUPT'),
      });
      release();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('rejeita processos com limites diferentes no mesmo arquivo compartilhado', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'netvision-snmp-limits-'));
    const file = join(dir, 'budget.json');
    try {
      const a = sharedGovernor(file, { maxRequestsPerSecond: 100 });
      const release = await a.acquire('h1', 'POLL');
      release();
      const b = sharedGovernor(file, { maxRequestsPerSecond: 200 });
      await expect(b.acquire('h1', 'POLL')).rejects.toMatchObject({
        code: 'SNMP_GOVERNOR_CONFIG_MISMATCH',
      });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('recupera trava órfã com mtime acima do limite de staleness', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'netvision-snmp-lock-'));
    const file = join(dir, 'budget.json');
    try {
      const lock = `${file}.lock`;
      mkdirSync(lock);
      const old = new Date(Date.now() - 10_000);
      utimesSync(lock, old, old);
      const g = sharedGovernor(file);
      const release = await g.acquire('h1', 'POLL');
      release();
      expect(g.requestsGranted).toBe(1);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
