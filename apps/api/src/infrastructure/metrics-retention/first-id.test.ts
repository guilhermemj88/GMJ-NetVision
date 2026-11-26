import { describe, expect, it } from 'vitest';
import { MetricRetentionService } from './retention-service';
import type { RetentionDb } from './retention-db';

/**
 * `firstIdAtOrAfter` é uma busca binária por id (timestamp monotônico em relação ao id). Em PRODUÇÃO os ids têm LACUNAS (sequência consome ids de inserções
 * revertidas), e a versão anterior não terminava quando o primeiro id >= mid era o próprio limite superior (laço infinito, CPU a 80 %, nada gravado).
 * Banco simulado: só as 3 consultas que o método usa; estoura se passar de um limite de consultas (detecta laço infinito).
 */
function fakeDb(rows: Array<{ id: number; ts: number }>): RetentionDb & { queries: number } {
  const sorted = [...rows].sort((a, b) => a.id - b.id);
  const db = {
    queries: 0,
    async query(sql: string, params: unknown[] = []) {
      db.queries += 1;
      if (db.queries > 5000) throw new Error('LACO INFINITO: mais de 5000 consultas');
      if (/min\("id"\) AS lo, max\("id"\) AS hi/.test(sql)) return sorted.length ? [{ lo: sorted[0]!.id, hi: sorted[sorted.length - 1]!.id }] : [{ lo: null, hi: null }];
      if (/ORDER BY "id"\s+LIMIT 1/.test(sql)) {
        const target = Date.parse(`${String(params[0])}Z`);
        const r = sorted.find((x) => x.id >= Number(params[1]));
        return r ? [{ id: r.id, ok: r.ts >= target }] : [];
      }
      if (/WHERE "id" = \$2::bigint/.test(sql)) {
        const target = Date.parse(`${String(params[0])}Z`);
        const r = sorted.find((x) => x.id === Number(params[1]));
        return r ? [{ ok: r.ts >= target }] : [];
      }
      throw new Error(`consulta inesperada: ${sql.slice(0, 80)}`);
    },
    async exec() {
      return 0;
    },
    async tx<T>(fn: (d: RetentionDb) => Promise<T>) {
      return fn(db as unknown as RetentionDb);
    },
  };
  return db as unknown as RetentionDb & { queries: number };
}

const brute = (rows: Array<{ id: number; ts: number }>, target: number): number | null => {
  const r = [...rows].sort((a, b) => a.id - b.id).find((x) => x.ts >= target);
  return r ? r.id : null;
};

describe('firstIdAtOrAfter com lacunas nos ids (produção)', () => {
  const T0 = Date.parse('2026-08-16T21:00:00Z');

  it('ids com lacunas no início da tabela (caso real: id 1 e 2 ausentes, buracos esparsos) terminam e acham o primeiro id', async () => {
    const rows: Array<{ id: number; ts: number }> = [];
    for (let id = 3; id <= 3000; id++) if (![7, 8, 400, 401, 402, 1500].includes(id)) rows.push({ id, ts: T0 + id * 1000 });
    const svc = new MetricRetentionService(fakeDb(rows));
    for (const probeId of [3, 4, 6, 9, 399, 403, 1499, 1501, 2999, 3000]) {
      const target = new Date(T0 + probeId * 1000 - 500);
      expect(await svc.firstIdAtOrAfter('InterfaceMetricSample_legacy', target), `alvo no id ${probeId}`).toBe(brute(rows, target.getTime()));
    }
  });

  it('alvo antes de tudo, depois de tudo, e exatamente num buraco', async () => {
    const rows = [3, 4, 9, 10, 11, 20, 21, 22, 30].map((id) => ({ id, ts: T0 + id * 1000 }));
    const svc = new MetricRetentionService(fakeDb(rows));
    expect(await svc.firstIdAtOrAfter('InterfaceMetricSample_legacy', new Date(T0 - 1e6))).toBe(3);
    expect(await svc.firstIdAtOrAfter('InterfaceMetricSample_legacy', new Date(T0 + 1e9))).toBeNull();
    expect(await svc.firstIdAtOrAfter('InterfaceMetricSample_legacy', new Date(T0 + 12 * 1000))).toBe(20); // 12..19 não existem
    expect(await svc.firstIdAtOrAfter('InterfaceMetricSample_legacy', new Date(T0 + 5 * 1000))).toBe(9);
  });

  it('propriedade: 300 tabelas aleatórias com lacunas e alvos aleatórios == busca exaustiva, sempre terminando', async () => {
    let seed = 12345;
    const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
    for (let n = 0; n < 300; n++) {
      const rows: Array<{ id: number; ts: number }> = [];
      let id = 1 + Math.floor(rnd() * 5);
      let ts = T0;
      const size = 1 + Math.floor(rnd() * 120);
      for (let k = 0; k < size; k++) {
        rows.push({ id, ts });
        id += 1 + (rnd() < 0.3 ? Math.floor(rnd() * 40) : 0); // lacunas de tamanhos variados
        ts += Math.floor(rnd() * 5000); // timestamps não decrescentes (com empates)
      }
      const svc = new MetricRetentionService(fakeDb(rows));
      for (let q = 0; q < 6; q++) {
        const target = T0 + Math.floor(rnd() * (ts - T0 + 4000)) - 2000;
        expect(await svc.firstIdAtOrAfter('InterfaceMetricSample_legacy', new Date(target))).toBe(brute(rows, target));
      }
    }
  });

  it('uma consulta de busca usa O(log n) consultas (não varre a tabela)', async () => {
    const rows: Array<{ id: number; ts: number }> = [];
    for (let id = 3; id <= 200000; id += id % 7 === 0 ? 2 : 1) rows.push({ id, ts: T0 + id * 1000 });
    const db = fakeDb(rows);
    const svc = new MetricRetentionService(db);
    await svc.firstIdAtOrAfter('InterfaceMetricSample_legacy', new Date(T0 + 123456 * 1000 - 300));
    expect(db.queries).toBeLessThan(60);
  });
});
