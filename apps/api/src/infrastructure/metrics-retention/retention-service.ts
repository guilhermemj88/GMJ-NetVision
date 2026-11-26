import { USABLE_TRAFFIC_SAMPLE_SQL } from '../persistence/traffic-sample-sql';
import { num, type RetentionDb } from './retention-db';
import {
  DAY_MS,
  DEFAULT_POLICY,
  HOUR_MS,
  TABLES,
  addDays,
  daysBetween,
  dropCutoff,
  floorDay,
  floorHour,
  isDayClosed,
  parsePartitionBound,
  partitionName,
  quoteIdent,
  tsParam,
  type RetentionPolicy,
} from './retention-calendar';

export class RetentionError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

export interface RetentionOptions {
  policy?: Partial<RetentionPolicy>;
  now?: () => Date;
  sleep?: (ms: number) => Promise<void>;
  /** Espaço livre (bytes) no volume de dados; `null` = desconhecido (sem guarda). */
  freeBytes?: () => number | null;
  /** Abaixo disto a execução PARA (retomável) — "pausa por falta de espaço". */
  minFreeBytes?: number;
  /** Limite de geração de WAL durante cargas em lote (bytes/s). 0/undefined = sem limite. */
  maxWalBytesPerSec?: number;
  /** Pausa mínima entre lotes. */
  batchSleepMs?: number;
  log?: (message: string) => void;
}

export interface PartitionInfo {
  name: string;
  from: Date | null;
  to: Date | null;
  isDefault: boolean;
}

const ADVISORY_KEY = 726_150_001; // chave fixa do job de retenção SNMP

const USABLE = `(${USABLE_TRAFFIC_SAMPLE_SQL})`;

/** Colunas do agregado horário, na ordem do INSERT. */
const HOURLY_COLUMNS = [
  'interfaceId', 'bucketStart', 'rawCount', 'sampleCount', 'rxBpsAvg', 'rxBpsMin', 'rxBpsMax', 'txBpsAvg', 'txBpsMin', 'txBpsMax',
  'rxErrors', 'txErrors', 'rxDiscards', 'txDiscards', 'firstSampleAt', 'lastSampleAt', 'aggregatedAt',
] as const;

/**
 * Agregação por (interface, hora). Mesma regra de validade da leitura (`USABLE_TRAFFIC_SAMPLE_SQL`): a estatística de RX/TX e as somas de erros
 * usam só amostras utilizáveis; `rawCount` conta TODAS as linhas da hora (base da verificação). Hora com amostras mas nenhuma utilizável
 * gera linha com estatística NULL — ausência de dado nunca vira valor. Reexecutar substitui a linha (idempotente); nunca REDUZ rawCount.
 */
export function hourlySelectSql(sourceTable: string, where: string): string {
  const t = quoteIdent(sourceTable);
  const f = (expr: string) => `${expr} FILTER (WHERE ${USABLE})`;
  return `SELECT m."interfaceId", date_trunc('hour', m."timestamp") AS "bucketStart", count(*)::int AS "rawCount", (count(*) FILTER (WHERE ${USABLE}))::int AS "sampleCount",
  ${f('avg(m."rxBps")')} AS "rxBpsAvg", ${f('min(m."rxBps")')} AS "rxBpsMin", ${f('max(m."rxBps")')} AS "rxBpsMax",
  ${f('avg(m."txBps")')} AS "txBpsAvg", ${f('min(m."txBps")')} AS "txBpsMin", ${f('max(m."txBps")')} AS "txBpsMax",
  COALESCE(${f('sum(m."inErrorsDelta")')}, 0)::bigint AS "rxErrors", COALESCE(${f('sum(m."outErrorsDelta")')}, 0)::bigint AS "txErrors",
  COALESCE(${f('sum(m."inDiscardsDelta")')}, 0)::bigint AS "rxDiscards", COALESCE(${f('sum(m."outDiscardsDelta")')}, 0)::bigint AS "txDiscards",
  ${f('min(m."timestamp")')} AS "firstSampleAt", ${f('max(m."timestamp")')} AS "lastSampleAt", now() AT TIME ZONE 'UTC' AS "aggregatedAt"
FROM ${t} m JOIN "Interface" i ON i."id" = m."interfaceId"
WHERE ${where}
GROUP BY m."interfaceId", date_trunc('hour', m."timestamp")`;
}

export function hourlyUpsertSql(sourceTable: string, withIdRange: boolean): string {
  const h = quoteIdent(TABLES.hourly);
  const where = `m."timestamp" >= $1::timestamp AND m."timestamp" < $2::timestamp${withIdRange ? ' AND m."id" >= $3::bigint AND m."id" < $4::bigint' : ''}`;
  return `
INSERT INTO ${h} AS h (${HOURLY_COLUMNS.map((c) => `"${c}"`).join(', ')})
${hourlySelectSql(sourceTable, where)}
ON CONFLICT ("interfaceId", "bucketStart") DO UPDATE SET
  "rawCount" = EXCLUDED."rawCount", "sampleCount" = EXCLUDED."sampleCount",
  "rxBpsAvg" = EXCLUDED."rxBpsAvg", "rxBpsMin" = EXCLUDED."rxBpsMin", "rxBpsMax" = EXCLUDED."rxBpsMax",
  "txBpsAvg" = EXCLUDED."txBpsAvg", "txBpsMin" = EXCLUDED."txBpsMin", "txBpsMax" = EXCLUDED."txBpsMax",
  "rxErrors" = EXCLUDED."rxErrors", "txErrors" = EXCLUDED."txErrors", "rxDiscards" = EXCLUDED."rxDiscards", "txDiscards" = EXCLUDED."txDiscards",
  "firstSampleAt" = EXCLUDED."firstSampleAt", "lastSampleAt" = EXCLUDED."lastSampleAt", "aggregatedAt" = EXCLUDED."aggregatedAt"
WHERE h."rawCount" <= EXCLUDED."rawCount"`;
}

export class MetricRetentionService {
  readonly policy: RetentionPolicy;
  private readonly now: () => Date;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly log: (message: string) => void;

  constructor(
    private readonly db: RetentionDb,
    private readonly options: RetentionOptions = {},
  ) {
    this.policy = { ...DEFAULT_POLICY, ...(options.policy ?? {}) };
    this.now = options.now ?? (() => new Date());
    this.sleep = options.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
    this.log = options.log ?? (() => undefined);
  }

  // ------------------------------------------------------------------ infraestrutura
  async acquireLock(): Promise<boolean> {
    const rows = await this.db.query<{ ok: boolean }>('SELECT pg_try_advisory_lock($1::bigint) AS ok', [ADVISORY_KEY]);
    return rows[0]?.ok === true;
  }

  async releaseLock(): Promise<void> {
    await this.db.query('SELECT pg_advisory_unlock($1::bigint)', [ADVISORY_KEY]);
  }

  async relkind(table: string): Promise<'r' | 'p' | null> {
    const rows = await this.db.query<{ k: string }>(
      `SELECT c.relkind::text AS k FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = current_schema() AND c.relname = $1`,
      [table],
    );
    const kind = rows[0]?.k;
    return kind === 'r' || kind === 'p' ? kind : null;
  }

  private async columns(table: string): Promise<string> {
    const rows = await this.db.query<{ c: string }>(
      `SELECT string_agg(quote_ident(column_name), ', ' ORDER BY ordinal_position) AS c FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = $1`,
      [table],
    );
    if (!rows[0]?.c) throw new RetentionError('TABLE_MISSING', `tabela ${table} inexistente`);
    return rows[0].c;
  }

  /** Guardas entre lotes: espaço livre (pausa retomável) e limite de WAL/s. */
  private checkDisk(): void {
    const free = this.options.freeBytes?.() ?? null;
    if (free !== null && this.options.minFreeBytes !== undefined && free < this.options.minFreeBytes) {
      throw new RetentionError('DISK_LOW', `espaço livre ${Math.round(free / 1048576)} MiB abaixo do mínimo ${Math.round(this.options.minFreeBytes / 1048576)} MiB: execução pausada (retomável)`);
    }
  }

  private async walLsn(): Promise<string> {
    return (await this.db.query<{ l: string }>('SELECT pg_current_wal_lsn()::text AS l'))[0]!.l;
  }

  private async throttle(startLsn: string, startedAt: number): Promise<void> {
    this.checkDisk();
    let wait = this.options.batchSleepMs ?? 0;
    const limit = this.options.maxWalBytesPerSec ?? 0;
    if (limit > 0) {
      const generated = num((await this.db.query<{ b: unknown }>('SELECT pg_wal_lsn_diff(pg_current_wal_lsn(), $1::pg_lsn)::float8 AS b', [startLsn]))[0]?.b);
      const needed = (generated / limit) * 1000 - (Date.now() - startedAt);
      wait = Math.max(wait, needed);
    }
    if (wait > 0) await this.sleep(wait);
  }

  // ------------------------------------------------------------------ partições
  async listPartitions(parent: string = TABLES.raw): Promise<PartitionInfo[]> {
    const rows = await this.db.query<{ name: string; bound: string }>(
      `SELECT c.relname::text AS name, pg_get_expr(c.relpartbound, c.oid) AS bound
       FROM pg_inherits i JOIN pg_class c ON c.oid = i.inhrelid JOIN pg_class p ON p.oid = i.inhparent
       JOIN pg_namespace n ON n.oid = p.relnamespace
       WHERE n.nspname = current_schema() AND p.relname = $1 ORDER BY c.relname`,
      [parent],
    );
    return rows.map((r) => {
      const bound = parsePartitionBound(r.bound);
      return { name: r.name, from: bound?.from ?? null, to: bound?.to ?? null, isDefault: r.bound === 'DEFAULT' };
    });
  }

  /** Cria as partições diárias que faltam em [from, to] (UTC). Para a tabela já EM USO usa CREATE + ATTACH (lock fraco no pai). */
  async ensurePartitions(parent: string, from: Date, to: Date, inUse: boolean): Promise<string[]> {
    const existing = new Set((await this.listPartitions(parent)).map((p) => p.name));
    const created: string[] = [];
    for (const day of daysBetween(from, to)) {
      const name = partitionName(TABLES.raw, day);
      if (existing.has(name)) continue;
      const lo = tsParam(day);
      const hi = tsParam(addDays(day, 1));
      if (inUse) {
        await this.db.tx(async (tx) => {
          await tx.exec(`SET LOCAL lock_timeout = '3s'`);
          await tx.exec(`CREATE TABLE IF NOT EXISTS ${quoteIdent(name)} (LIKE ${quoteIdent(parent)} INCLUDING DEFAULTS INCLUDING CONSTRAINTS)`);
          await tx.exec(`ALTER TABLE ${quoteIdent(parent)} ATTACH PARTITION ${quoteIdent(name)} FOR VALUES FROM ('${lo}') TO ('${hi}')`);
        });
      } else {
        await this.db.exec(`CREATE TABLE IF NOT EXISTS ${quoteIdent(name)} PARTITION OF ${quoteIdent(parent)} FOR VALUES FROM ('${lo}') TO ('${hi}')`);
      }
      created.push(name);
    }
    return created;
  }

  // ------------------------------------------------------------------ migração da tabela existente (passos operacionais)
  /** Passo 1 (DDL leve, reversível com DROP): tabela-sombra particionada + partições de [hotStartDay, hoje + aheadDays] + DEFAULT. */
  async prepareShadow(hotStartDay: Date): Promise<{ partitions: string[] }> {
    if ((await this.relkind(TABLES.raw)) !== 'r') throw new RetentionError('NOT_PLAIN', `${TABLES.raw} não é uma tabela comum (já particionada?)`);
    const raw = quoteIdent(TABLES.raw);
    const shadow = quoteIdent(TABLES.shadow);
    await this.db.exec(`CREATE TABLE IF NOT EXISTS ${shadow} (LIKE ${raw} INCLUDING DEFAULTS) PARTITION BY RANGE ("timestamp")`);
    const hasPk = (await this.db.query(`SELECT 1 FROM pg_constraint WHERE conname = $1`, [`${TABLES.shadow}_pkey`])).length > 0;
    if (!hasPk) await this.db.exec(`ALTER TABLE ${shadow} ADD CONSTRAINT ${quoteIdent(`${TABLES.shadow}_pkey`)} PRIMARY KEY ("id", "timestamp")`);
    await this.db.exec(`CREATE INDEX IF NOT EXISTS ${quoteIdent(`${TABLES.shadow}_interfaceId_timestamp_idx`)} ON ${shadow} ("interfaceId", "timestamp")`);
    const hasFk = (await this.db.query(`SELECT 1 FROM pg_constraint WHERE conname = $1`, [`${TABLES.shadow}_interfaceId_fkey`])).length > 0;
    if (!hasFk) {
      await this.db.exec(
        `ALTER TABLE ${shadow} ADD CONSTRAINT ${quoteIdent(`${TABLES.shadow}_interfaceId_fkey`)} FOREIGN KEY ("interfaceId") REFERENCES "Interface"("id") ON DELETE CASCADE ON UPDATE CASCADE`,
      );
    }
    await this.db.exec(`CREATE TABLE IF NOT EXISTS ${quoteIdent(`${TABLES.shadow}_default`)} PARTITION OF ${shadow} DEFAULT`);
    const partitions = await this.ensurePartitions(TABLES.shadow, floorDay(hotStartDay), addDays(floorDay(this.now()), this.policy.aheadDays), false);
    // O início da janela quente fica gravado no COMENTARIO da tabela (sobrevive ao rename do cutover): todos os passos seguintes usam o MESMO valor.
    await this.db.exec(`COMMENT ON TABLE ${shadow} IS 'snmp-retention hotStart=${floorDay(hotStartDay).toISOString().slice(0, 10)}'`);
    return { partitions };
  }

  /** Inicio (UTC) da janela quente copiada na migracao, lido do comentario gravado por `prepareShadow`. */
  async hotStartDay(): Promise<Date | null> {
    for (const table of [TABLES.raw, TABLES.shadow]) {
      const rows = await this.db.query<{ c: string | null }>(`SELECT obj_description(to_regclass($1), 'pg_class') AS c`, [`"${table}"`]);
      const m = /hotStart=(\d{4}-\d{2}-\d{2})/.exec(rows[0]?.c ?? '');
      if (m) return new Date(`${m[1]}T00:00:00.000Z`);
    }
    return null;
  }

  /**
   * Menor id existente com `timestamp >= ts` (ids são monotônicos com o tempo de inserção; a margem do chamador absorve pequena desordem), assumindo timestamp não decrescente em relação ao id. Busca binária sobre o INTERVALO NUMÉRICO de ids
   * [lo, top]: os ids reais têm LACUNAS (a sequência consome ids de inserções revertidas), então "o primeiro id >= mid" pode ser maior que `top`;
   * por isso cada passo estreita estritamente [lo, top] (termina sempre) e `best` guarda o menor id conhecido que satisfaz o alvo.
   */
  async firstIdAtOrAfter(table: string, ts: Date): Promise<number | null> {
    const t = quoteIdent(table);
    const bounds = (await this.db.query<{ lo: unknown; hi: unknown }>(`SELECT min("id") AS lo, max("id") AS hi FROM ${t}`))[0];
    if (bounds?.lo === null || bounds?.lo === undefined) return null;
    let lo = num(bounds.lo);
    let top = num(bounds.hi);
    let best: number | null = null;
    const target = tsParam(ts);
    while (lo <= top) {
      const mid = Math.floor((lo + top) / 2);
      const probe = (
        await this.db.query<{ id: unknown; ok: boolean }>(`SELECT "id", ("timestamp" >= $1::timestamp) AS ok FROM ${t} WHERE "id" >= $2::bigint ORDER BY "id" LIMIT 1`, [target, mid])
      )[0];
      if (!probe) break; // nenhuma linha com id >= mid: nada mais a procurar acima
      const id = num(probe.id);
      if (probe.ok) {
        if (best === null || id < best) best = id;
        top = mid - 1; // qualquer id que satisfaça e seja menor que o encontrado está abaixo de mid
      } else {
        lo = id + 1; // monotonia: todo id <= probe.id é anterior ao alvo
      }
    }
    return best;
  }

  /**
   * Passo 2: copia (NÃO move) as amostras com timestamp >= hotStart da tabela atual para a sombra, em lotes por faixa de id, com pausas e limite de WAL.
   * Retomável (a marca-d'água é o maior id da sombra) e idempotente (ON CONFLICT DO NOTHING).
   */
  async backfillHot(hotStart: Date, chunkIds = 100_000, maxChunks = Number.POSITIVE_INFINITY): Promise<{ chunks: number; rows: number; done: boolean }> {
    const cols = await this.columns(TABLES.raw);
    const raw = quoteIdent(TABLES.raw);
    const shadow = quoteIdent(TABLES.shadow);
    const margin = 10 * 60_000;
    const startId = await this.firstIdAtOrAfter(TABLES.raw, new Date(hotStart.getTime() - margin));
    if (startId === null) return { chunks: 0, rows: 0, done: true };
    let watermark = num((await this.db.query<{ m: unknown }>(`SELECT COALESCE(max("id"), 0) AS m FROM ${shadow}`))[0]?.m);
    watermark = Math.max(watermark, startId - 1);
    const maxId = num((await this.db.query<{ m: unknown }>(`SELECT max("id") AS m FROM ${raw}`))[0]?.m);
    let chunks = 0;
    let rows = 0;
    while (watermark < maxId && chunks < maxChunks) {
      const started = Date.now();
      const lsn = await this.walLsn();
      const upper = Math.min(watermark + chunkIds, maxId);
      rows += await this.db.exec(
        `INSERT INTO ${shadow} (${cols}) SELECT ${cols} FROM ${raw} WHERE "id" > $1::bigint AND "id" <= $2::bigint AND "timestamp" >= $3::timestamp ON CONFLICT DO NOTHING`,
        [watermark, upper, tsParam(hotStart)],
      );
      watermark = upper;
      chunks += 1;
      await this.throttle(lsn, started);
    }
    return { chunks, rows, done: watermark >= maxId };
  }

  /**
   * Passo 3 — CUTOVER (janela curta): sob ACCESS EXCLUSIVE na tabela atual copia o delta, troca os nomes e passa a posse da sequência para a nova tabela,
   * tudo em UMA transação (qualquer falha desfaz). `maxDeltaRows` limita o tempo do lock.
   */
  async cutover(maxDeltaRows = 200_000): Promise<{ deltaRows: number }> {
    if ((await this.relkind(TABLES.raw)) !== 'r') throw new RetentionError('NOT_PLAIN', `${TABLES.raw} já é particionada`);
    if ((await this.relkind(TABLES.shadow)) !== 'p') throw new RetentionError('NO_SHADOW', 'tabela-sombra ausente: execute prepare + backfill-hot');
    if (await this.relkind(TABLES.legacy)) throw new RetentionError('LEGACY_EXISTS', `${TABLES.legacy} já existe`);
    const cols = await this.columns(TABLES.raw);
    const raw = quoteIdent(TABLES.raw);
    const shadow = quoteIdent(TABLES.shadow);
    const legacy = quoteIdent(TABLES.legacy);
    const seq = (await this.db.query<{ s: string | null }>(`SELECT pg_get_serial_sequence('${raw}', 'id') AS s`))[0]?.s;
    if (!seq) throw new RetentionError('NO_SEQUENCE', 'sequência de id não encontrada');
    return this.db.tx(
      async (tx) => {
        await tx.exec(`SET LOCAL lock_timeout = '5s'`);
        await tx.exec(`SET LOCAL statement_timeout = '120s'`);
        await tx.exec(`LOCK TABLE ${raw} IN ACCESS EXCLUSIVE MODE`);
        const mark = num((await tx.query<{ m: unknown }>(`SELECT COALESCE(max("id"), 0) AS m FROM ${shadow}`))[0]?.m);
        const pending = num((await tx.query<{ n: unknown }>(`SELECT count(*) AS n FROM ${raw} WHERE "id" > $1::bigint`, [mark]))[0]?.n);
        if (pending > maxDeltaRows) throw new RetentionError('DELTA_TOO_LARGE', `${pending} linhas pendentes (> ${maxDeltaRows}): rode backfill-hot de novo antes do cutover`);
        const hotStart = (await tx.query<{ t: Date | null }>(`SELECT min("timestamp") AS t FROM ${shadow}`))[0]?.t;
        const delta = await tx.exec(
          `INSERT INTO ${shadow} (${cols}) SELECT ${cols} FROM ${raw} WHERE "id" > $1::bigint AND ($2::timestamp IS NULL OR "timestamp" >= $2::timestamp) ON CONFLICT DO NOTHING`,
          [mark, hotStart ? tsParam(hotStart) : null],
        );
        await tx.exec(`ALTER TABLE ${raw} RENAME TO ${quoteIdent(TABLES.legacy)}`);
        await tx.exec(`ALTER INDEX ${quoteIdent(`${TABLES.raw}_pkey`)} RENAME TO ${quoteIdent(`${TABLES.legacy}_pkey`)}`);
        await tx.exec(`ALTER INDEX ${quoteIdent(`${TABLES.raw}_interfaceId_timestamp_idx`)} RENAME TO ${quoteIdent(`${TABLES.legacy}_interfaceId_timestamp_idx`)}`);
        await tx.exec(`ALTER TABLE ${legacy} RENAME CONSTRAINT ${quoteIdent(`${TABLES.raw}_interfaceId_fkey`)} TO ${quoteIdent(`${TABLES.legacy}_interfaceId_fkey`)}`);
        await tx.exec(`ALTER TABLE ${shadow} RENAME TO ${raw}`);
        await tx.exec(`ALTER INDEX ${quoteIdent(`${TABLES.shadow}_pkey`)} RENAME TO ${quoteIdent(`${TABLES.raw}_pkey`)}`);
        await tx.exec(`ALTER INDEX ${quoteIdent(`${TABLES.shadow}_interfaceId_timestamp_idx`)} RENAME TO ${quoteIdent(`${TABLES.raw}_interfaceId_timestamp_idx`)}`);
        await tx.exec(`ALTER TABLE ${raw} RENAME CONSTRAINT ${quoteIdent(`${TABLES.shadow}_interfaceId_fkey`)} TO ${quoteIdent(`${TABLES.raw}_interfaceId_fkey`)}`);
        await tx.exec(`ALTER SEQUENCE ${seq} OWNED BY ${raw}."id"`);
        await tx.exec(`ALTER TABLE ${quoteIdent(`${TABLES.shadow}_default`)} RENAME TO ${quoteIdent(`${TABLES.raw}_default`)}`);
        return { deltaRows: delta };
      },
      { timeoutMs: 180_000 },
    );
  }

  /** Reverte o cutover enquanto a tabela legada existir: devolve as linhas gravadas depois da troca e restaura os nomes. */
  async rollbackCutover(): Promise<{ copiedBack: number }> {
    if ((await this.relkind(TABLES.raw)) !== 'p') throw new RetentionError('NOT_PARTITIONED', `${TABLES.raw} não é particionada`);
    if ((await this.relkind(TABLES.legacy)) !== 'r') throw new RetentionError('NO_LEGACY', `${TABLES.legacy} não existe: rollback impossível`);
    const cols = await this.columns(TABLES.legacy);
    const raw = quoteIdent(TABLES.raw);
    const legacy = quoteIdent(TABLES.legacy);
    const shadow = quoteIdent(TABLES.shadow);
    const seq = (await this.db.query<{ s: string | null }>(`SELECT pg_get_serial_sequence('${raw}', 'id') AS s`))[0]?.s;
    if (!seq) throw new RetentionError('NO_SEQUENCE', 'sequência de id não encontrada');
    return this.db.tx(
      async (tx) => {
        await tx.exec(`SET LOCAL lock_timeout = '5s'`);
        await tx.exec(`SET LOCAL statement_timeout = '600s'`);
        await tx.exec(`LOCK TABLE ${raw} IN ACCESS EXCLUSIVE MODE`);
        await tx.exec(`LOCK TABLE ${legacy} IN ACCESS EXCLUSIVE MODE`);
        const mark = num((await tx.query<{ m: unknown }>(`SELECT COALESCE(max("id"), 0) AS m FROM ${legacy}`))[0]?.m);
        const copied = await tx.exec(`INSERT INTO ${legacy} (${cols}) SELECT ${cols} FROM ${raw} WHERE "id" > $1::bigint ON CONFLICT DO NOTHING`, [mark]);
        await tx.exec(`ALTER TABLE ${raw} RENAME TO ${shadow}`);
        await tx.exec(`ALTER INDEX ${quoteIdent(`${TABLES.raw}_pkey`)} RENAME TO ${quoteIdent(`${TABLES.shadow}_pkey`)}`);
        await tx.exec(`ALTER INDEX ${quoteIdent(`${TABLES.raw}_interfaceId_timestamp_idx`)} RENAME TO ${quoteIdent(`${TABLES.shadow}_interfaceId_timestamp_idx`)}`);
        await tx.exec(`ALTER TABLE ${shadow} RENAME CONSTRAINT ${quoteIdent(`${TABLES.raw}_interfaceId_fkey`)} TO ${quoteIdent(`${TABLES.shadow}_interfaceId_fkey`)}`);
        await tx.exec(`ALTER TABLE ${quoteIdent(`${TABLES.raw}_default`)} RENAME TO ${quoteIdent(`${TABLES.shadow}_default`)}`);
        await tx.exec(`ALTER TABLE ${legacy} RENAME TO ${raw}`);
        await tx.exec(`ALTER INDEX ${quoteIdent(`${TABLES.legacy}_pkey`)} RENAME TO ${quoteIdent(`${TABLES.raw}_pkey`)}`);
        await tx.exec(`ALTER INDEX ${quoteIdent(`${TABLES.legacy}_interfaceId_timestamp_idx`)} RENAME TO ${quoteIdent(`${TABLES.raw}_interfaceId_timestamp_idx`)}`);
        await tx.exec(`ALTER TABLE ${raw} RENAME CONSTRAINT ${quoteIdent(`${TABLES.legacy}_interfaceId_fkey`)} TO ${quoteIdent(`${TABLES.raw}_interfaceId_fkey`)}`);
        await tx.exec(`ALTER SEQUENCE ${seq} OWNED BY ${raw}."id"`);
        return { copiedBack: copied };
      },
      { timeoutMs: 900_000 },
    );
  }

  // ------------------------------------------------------------------ agregação (History + Trends)
  private async upsertLedger(day: Date, source: 'PARTITION' | 'LEGACY', rawRows: number, trendRows: number, verified: boolean): Promise<void> {
    await this.db.exec(
      `INSERT INTO ${quoteIdent(TABLES.ledger)} ("dayStart", "source", "rawRows", "trendRows", "aggregatedAt", "verifiedAt")
       VALUES ($1::timestamp, $2, $3::bigint, $4::int, now() AT TIME ZONE 'UTC', ${verified ? `now() AT TIME ZONE 'UTC'` : 'NULL'})
       ON CONFLICT ("dayStart") DO UPDATE SET "source" = EXCLUDED."source", "rawRows" = EXCLUDED."rawRows", "trendRows" = EXCLUDED."trendRows",
         "aggregatedAt" = EXCLUDED."aggregatedAt", "verifiedAt" = EXCLUDED."verifiedAt"`,
      [tsParam(day), source, rawRows, trendRows],
    );
  }

  /** Reagrega as horas FECHADAS em [from, to) da tabela viva, hora a hora (cada hora = 1 transação curta; partição única por consulta). */
  async aggregateHours(from: Date, to: Date): Promise<{ hours: number; rows: number }> {
    let hours = 0;
    let rows = 0;
    for (let h = floorHour(from); h.getTime() < to.getTime(); h = new Date(h.getTime() + HOUR_MS)) {
      rows += await this.db.exec(hourlyUpsertSql(TABLES.raw, false), [tsParam(h), tsParam(new Date(h.getTime() + HOUR_MS))]);
      hours += 1;
    }
    return { hours, rows };
  }

  private async dayTotals(day: Date): Promise<{ trendRaw: number; trendRows: number }> {
    const r = (
      await this.db.query<{ raw: unknown; rows: unknown }>(
        `SELECT COALESCE(sum("rawCount"), 0) AS raw, count(*) AS rows FROM ${quoteIdent(TABLES.hourly)} WHERE "bucketStart" >= $1::timestamp AND "bucketStart" < $2::timestamp`,
        [tsParam(day), tsParam(addDays(day, 1))],
      )
    )[0];
    return { trendRaw: num(r?.raw), trendRows: num(r?.rows) };
  }

  /** Agrega o DIA inteiro da tabela viva e registra no livro-razão; a verificação confere raw == soma dos rawCount dos agregados. */
  async aggregateAndVerifyDay(day: Date): Promise<{ day: string; rawRows: number; trendRows: number; verified: boolean }> {
    const start = floorDay(day);
    await this.aggregateHours(start, addDays(start, 1));
    const rawRows = num(
      (await this.db.query<{ n: unknown }>(`SELECT count(*) AS n FROM ${quoteIdent(TABLES.raw)} WHERE "timestamp" >= $1::timestamp AND "timestamp" < $2::timestamp`, [tsParam(start), tsParam(addDays(start, 1))]))[0]?.n,
    );
    const totals = await this.dayTotals(start);
    const verified = totals.trendRaw === rawRows;
    await this.upsertLedger(start, 'PARTITION', rawRows, totals.trendRows, verified);
    return { day: start.toISOString().slice(0, 10), rawRows, trendRows: totals.trendRows, verified };
  }

  // ------------------------------------------------------------------ drenagem da tabela legada (histórico anterior à partição)
  /** Agrega um dia da tabela LEGADA usando faixa de id (varredura sequencial; sem depender de índice por tempo). Retorna o total de linhas lidas. */
  async drainLegacyDay(day: Date): Promise<{ day: string; rawRows: number; trendRows: number; verified: boolean }> {
    const start = floorDay(day);
    const end = addDays(start, 1);
    const margin = 10 * 60_000;
    const lowId = await this.firstIdAtOrAfter(TABLES.legacy, new Date(start.getTime() - margin));
    const highIdRaw = await this.firstIdAtOrAfter(TABLES.legacy, new Date(end.getTime() + margin));
    if (lowId === null) {
      await this.upsertLedger(start, 'LEGACY', 0, 0, true);
      return { day: start.toISOString().slice(0, 10), rawRows: 0, trendRows: 0, verified: true };
    }
    const maxId = num((await this.db.query<{ m: unknown }>(`SELECT max("id") AS m FROM ${quoteIdent(TABLES.legacy)}`))[0]?.m);
    const highId = highIdRaw === null ? maxId + 1 : highIdRaw + 1;
    for (let h = start; h.getTime() < end.getTime(); h = new Date(h.getTime() + HOUR_MS)) {
      const started = Date.now();
      const lsn = await this.walLsn();
      await this.db.exec(hourlyUpsertSql(TABLES.legacy, true), [tsParam(h), tsParam(new Date(h.getTime() + HOUR_MS)), lowId, highId]);
      await this.throttle(lsn, started);
    }
    const rawRows = num(
      (
        await this.db.query<{ n: unknown }>(
          `SELECT count(*) AS n FROM ${quoteIdent(TABLES.legacy)} WHERE "id" >= $1::bigint AND "id" < $2::bigint AND "timestamp" >= $3::timestamp AND "timestamp" < $4::timestamp`,
          [lowId, highId, tsParam(start), tsParam(end)],
        )
      )[0]?.n,
    );
    const totals = await this.dayTotals(start);
    const verified = totals.trendRaw === rawRows;
    await this.upsertLedger(start, 'LEGACY', rawRows, totals.trendRows, verified);
    return { day: start.toISOString().slice(0, 10), rawRows, trendRows: totals.trendRows, verified };
  }

  /** Dias da tabela legada ainda não drenados/verificados, até `beforeDay` (exclusivo). */
  async pendingLegacyDays(beforeDay: Date): Promise<Date[]> {
    const bounds = (
      await this.db.query<{ lo: Date | null }>(`SELECT (SELECT "timestamp" FROM ${quoteIdent(TABLES.legacy)} ORDER BY "id" LIMIT 1) AS lo`)
    )[0];
    if (!bounds?.lo) return [];
    const first = floorDay(new Date(bounds.lo));
    const days = daysBetween(first, addDays(floorDay(beforeDay), -1));
    const done = new Set(
      (
        await this.db.query<{ d: Date }>(`SELECT "dayStart" AS d FROM ${quoteIdent(TABLES.ledger)} WHERE "source" = 'LEGACY' AND "verifiedAt" IS NOT NULL`)
      ).map((r) => new Date(r.d).toISOString()),
    );
    return days.filter((d) => !done.has(d.toISOString()));
  }

  async drainLegacy(beforeDay: Date, maxDays = Number.POSITIVE_INFINITY): Promise<{ drained: number; unverified: string[]; remaining: number }> {
    const pending = await this.pendingLegacyDays(beforeDay);
    let drained = 0;
    const unverified: string[] = [];
    for (const day of pending) {
      if (drained >= maxDays) break;
      this.checkDisk();
      const result = await this.drainLegacyDay(day);
      if (!result.verified) unverified.push(result.day);
      drained += 1;
      this.log(`drain ${result.day}: raw=${result.rawRows} trends=${result.trendRows} verified=${result.verified}`);
    }
    return { drained, unverified, remaining: Math.max(0, pending.length - drained) };
  }

  /**
   * Verificação INDEPENDENTE antes de apagar a tabela legada: (1) todos os dias < beforeDay verificados; (2) a contagem exata da tabela legada para esse
   * intervalo == soma do livro-razão; (3) amostras aleatórias de (interface, hora) recalculadas pelo caminho do ÍNDICE (interfaceId, timestamp) == agregados.
   */
  async verifyLegacy(beforeDay: Date, samples = 50): Promise<{ ok: boolean; checks: Record<string, unknown> }> {
    const cut = floorDay(beforeDay);
    const pending = await this.pendingLegacyDays(cut);
    const first = (await this.db.query<{ lo: Date | null }>(`SELECT (SELECT "timestamp" FROM ${quoteIdent(TABLES.legacy)} ORDER BY "id" LIMIT 1) AS lo`))[0]?.lo;
    const ledgerSum = num(
      (await this.db.query<{ n: unknown }>(`SELECT COALESCE(sum("rawRows"), 0) AS n FROM ${quoteIdent(TABLES.ledger)} WHERE "source" = 'LEGACY' AND "dayStart" < $1::timestamp`, [tsParam(cut)]))[0]?.n,
    );
    const exact = num((await this.db.query<{ n: unknown }>(`SELECT count(*) AS n FROM ${quoteIdent(TABLES.legacy)} WHERE "timestamp" < $1::timestamp`, [tsParam(cut)]))[0]?.n);
    const sample = await this.db.query<{ interfaceId: string; bucketStart: Date; rawCount: number; sampleCount: number; rxBpsAvg: number | null; rxBpsMax: number | null; rxBpsMin: number | null }>(
      `SELECT "interfaceId", "bucketStart", "rawCount", "sampleCount", "rxBpsAvg", "rxBpsMax", "rxBpsMin" FROM ${quoteIdent(TABLES.hourly)}
       WHERE "bucketStart" < $1::timestamp ORDER BY random() LIMIT $2::int`,
      [tsParam(cut), samples],
    );
    let sampleMismatch = 0;
    for (const row of sample) {
      const lo = new Date(row.bucketStart);
      const [check] = await this.db.query<{ n: unknown; u: unknown; avg: number | null; mx: number | null; mn: number | null }>(
        `SELECT count(*) AS n, (count(*) FILTER (WHERE ${USABLE}))::int AS u, avg(m."rxBps") FILTER (WHERE ${USABLE}) AS avg, max(m."rxBps") FILTER (WHERE ${USABLE}) AS mx, min(m."rxBps") FILTER (WHERE ${USABLE}) AS mn
         FROM ${quoteIdent(TABLES.legacy)} m JOIN "Interface" i ON i."id" = m."interfaceId"
         WHERE m."interfaceId" = $1 AND m."timestamp" >= $2::timestamp AND m."timestamp" < $3::timestamp`,
        [row.interfaceId, tsParam(lo), tsParam(new Date(lo.getTime() + HOUR_MS))],
      );
      const close = (a: number | null, b: number | null) => (a === null || b === null ? a === b : Math.abs(a - b) <= Math.max(1e-6, Math.abs(b) * 1e-9));
      if (num(check?.n) !== row.rawCount || num(check?.u) !== row.sampleCount || !close(check?.avg ?? null, row.rxBpsAvg) || !close(check?.mx ?? null, row.rxBpsMax) || !close(check?.mn ?? null, row.rxBpsMin)) sampleMismatch += 1;
    }
    const checks = {
      firstLegacyDay: first ? new Date(first).toISOString().slice(0, 10) : null,
      pendingDays: pending.length,
      legacyExactCount: exact,
      ledgerSum,
      countsEqual: exact === ledgerSum,
      sampledGroups: sample.length,
      sampleMismatch,
    };
    return { ok: pending.length === 0 && exact === ledgerSum && sampleMismatch === 0, checks };
  }

  /** Remove a tabela legada (DROP: devolve o espaço IMEDIATAMENTE, sem VACUUM FULL e sem WAL de remoção de linhas). Só após `verifyLegacy` ok e confirmação exata. */
  async dropLegacy(beforeDay: Date, confirmRows: number): Promise<{ dropped: true; rows: number }> {
    if ((await this.relkind(TABLES.legacy)) !== 'r') throw new RetentionError('NO_LEGACY', `${TABLES.legacy} não existe`);
    const owned = (await this.db.query<{ s: string | null }>(`SELECT pg_get_serial_sequence('${quoteIdent(TABLES.raw)}', 'id') AS s`))[0]?.s;
    if (!owned) throw new RetentionError('SEQUENCE_NOT_MOVED', 'a sequência de id ainda pertence à tabela legada: DROP a apagaria');
    const verification = await this.verifyLegacy(beforeDay);
    if (!verification.ok) throw new RetentionError('NOT_VERIFIED', `verificação reprovada: ${JSON.stringify(verification.checks)}`);
    const total = num((await this.db.query<{ n: unknown }>(`SELECT count(*) AS n FROM ${quoteIdent(TABLES.legacy)}`))[0]?.n);
    if (total !== confirmRows) throw new RetentionError('CONFIRM_MISMATCH', `a tabela legada tem ${total} linhas, confirmação informada ${confirmRows}`);
    await this.db.exec(`DROP TABLE ${quoteIdent(TABLES.legacy)}`);
    return { dropped: true, rows: total };
  }

  // ------------------------------------------------------------------ manutenção contínua (idempotente)
  /**
   * DETACH da partição expirada. `DETACH ... CONCURRENTLY` é PROIBIDO pelo PostgreSQL quando existe partição DEFAULT (e a DEFAULT protege o poller de falhar
   * se faltar partição). Usa-se então o DETACH comum — mantém ACCESS EXCLUSIVE só durante a troca de catálogo (milissegundos) — com `lock_timeout` curto e
   * novas tentativas: no pior caso o poller espera alguns segundos, nunca fica bloqueado.
   */
  private async detachPartition(name: string): Promise<void> {
    let lastError: unknown;
    for (let attempt = 1; attempt <= 3; attempt++) {
      try {
        await this.db.tx(async (tx) => {
          await tx.exec(`SET LOCAL lock_timeout = '3s'`);
          await tx.exec(`ALTER TABLE ${quoteIdent(TABLES.raw)} DETACH PARTITION ${quoteIdent(name)}`);
        });
        return;
      } catch (error) {
        lastError = error;
        if (!/lock timeout|55P03/i.test(String((error as Error).message))) throw error;
        await this.sleep(500 * attempt);
      }
    }
    throw lastError;
  }

  /** Remove (DETACH + DROP) partições expiradas, VERIFICADAS e inalteradas desde a verificação. */
  async dropExpiredPartitions(): Promise<{ dropped: string[]; skipped: Array<{ name: string; reason: string }> }> {
    const cutoff = dropCutoff(this.now(), this.policy);
    const dropped: string[] = [];
    const skipped: Array<{ name: string; reason: string }> = [];
    for (const part of await this.listPartitions(TABLES.raw)) {
      if (part.isDefault || !part.from || !part.to) continue;
      if (part.to.getTime() > cutoff.getTime()) continue;
      const ledger = (
        await this.db.query<{ v: Date | null; r: unknown }>(`SELECT "verifiedAt" AS v, "rawRows" AS r FROM ${quoteIdent(TABLES.ledger)} WHERE "dayStart" = $1::timestamp`, [tsParam(part.from)])
      )[0];
      if (!ledger?.v) {
        skipped.push({ name: part.name, reason: 'dia não verificado no livro-razão' });
        continue;
      }
      const count = num((await this.db.query<{ n: unknown }>(`SELECT count(*) AS n FROM ${quoteIdent(part.name)}`))[0]?.n);
      if (count !== num(ledger.r)) {
        skipped.push({ name: part.name, reason: `contagem atual ${count} != verificada ${num(ledger.r)} (reagregar)` });
        continue;
      }
      await this.detachPartition(part.name);
      await this.db.exec(`DROP TABLE ${quoteIdent(part.name)}`);
      dropped.push(part.name);
    }
    return { dropped, skipped };
  }

  /**
   * Uma rodada completa e idempotente: (1) garante partições à frente; (2) reagrega as últimas horas fechadas; (3) fecha e verifica os dias completos
   * ainda não verificados (ou alterados); (4) opcionalmente descarta partições expiradas verificadas.
   */
  async maintain(options: { allowDrop: boolean }): Promise<Record<string, unknown>> {
    if ((await this.relkind(TABLES.raw)) !== 'p') throw new RetentionError('NOT_PARTITIONED', `${TABLES.raw} ainda não é particionada (cutover pendente)`);
    const now = this.now();
    const today = floorDay(now);
    const created = await this.ensurePartitions(TABLES.raw, today, addDays(today, this.policy.aheadDays), true);
    const nowHour = floorHour(now);
    const live = await this.aggregateHours(new Date(nowHour.getTime() - this.policy.liveLookbackHours * HOUR_MS), nowHour);
    const closed: Array<{ day: string; rawRows: number; verified: boolean }> = [];
    for (const part of await this.listPartitions(TABLES.raw)) {
      if (part.isDefault || !part.from || !isDayClosed(part.from, now, this.policy) || part.from.getTime() >= today.getTime()) continue;
      const ledger = (
        await this.db.query<{ v: Date | null; r: unknown }>(`SELECT "verifiedAt" AS v, "rawRows" AS r FROM ${quoteIdent(TABLES.ledger)} WHERE "dayStart" = $1::timestamp`, [tsParam(part.from)])
      )[0];
      if (ledger?.v) {
        const count = num((await this.db.query<{ n: unknown }>(`SELECT count(*) AS n FROM ${quoteIdent(part.name)}`))[0]?.n);
        if (count === num(ledger.r)) continue; // fechado e inalterado
      }
      this.checkDisk();
      const result = await this.aggregateAndVerifyDay(part.from);
      closed.push({ day: result.day, rawRows: result.rawRows, verified: result.verified });
    }
    const drop = options.allowDrop ? await this.dropExpiredPartitions() : { dropped: [], skipped: [] };
    return { createdPartitions: created, liveHours: live.hours, closedDays: closed, dropped: drop.dropped, dropSkipped: drop.skipped, dropEnabled: options.allowDrop };
  }

  async status(): Promise<Record<string, unknown>> {
    const kind = await this.relkind(TABLES.raw);
    const partitions = kind === 'p' ? await this.listPartitions(TABLES.raw) : [];
    const migrated = (await this.relkind(TABLES.hourly)) !== null && (await this.relkind(TABLES.ledger)) !== null;
    if (!migrated) {
      // antes do `migrate`: estado legível em vez de erro de tabela inexistente
      return { migration: 'pendente (execute "migrate --execute")', raw: kind === 'p' ? 'particionada' : kind === 'r' ? 'tabela comum' : 'ausente', shadow: await this.relkind(TABLES.shadow), legacy: await this.relkind(TABLES.legacy), partitions: [], policy: this.policy };
    }
    const ledger = await this.db.query<{ n: unknown; v: unknown; lo: Date | null; hi: Date | null }>(
      `SELECT count(*) AS n, count("verifiedAt") AS v, min("dayStart") AS lo, max("dayStart") AS hi FROM ${quoteIdent(TABLES.ledger)}`,
    );
    const hourly = await this.db.query<{ n: unknown; lo: Date | null; hi: Date | null }>(`SELECT count(*) AS n, min("bucketStart") AS lo, max("bucketStart") AS hi FROM ${quoteIdent(TABLES.hourly)}`);
    return {
      raw: kind === 'p' ? 'particionada' : kind === 'r' ? 'tabela comum' : 'ausente',
      shadow: await this.relkind(TABLES.shadow),
      legacy: await this.relkind(TABLES.legacy),
      partitions: partitions.map((p) => ({ name: p.name, from: p.from?.toISOString() ?? null, to: p.to?.toISOString() ?? null, default: p.isDefault })),
      ledgerDays: num(ledger[0]?.n),
      ledgerVerified: num(ledger[0]?.v),
      hourlyRows: num(hourly[0]?.n),
      hourlyFrom: hourly[0]?.lo ?? null,
      hourlyTo: hourly[0]?.hi ?? null,
      policy: this.policy,
      dayMs: DAY_MS,
    };
  }
}
