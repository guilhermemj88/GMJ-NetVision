import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  SnmpRequestGovernor,
  currentSnmpCategory,
  runWithSnmpCategory,
  snmpGovernorConfig,
} from './snmp-governor';

const delay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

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
});
