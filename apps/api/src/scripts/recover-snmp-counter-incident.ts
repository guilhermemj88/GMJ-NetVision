/**
 * Recuperação dos dados contaminados pelo incidente SNMP de 2026-12-18.
 *
 * Modo padrão: DRY-RUN (nenhuma escrita). Somente leitura no banco.
 *   npm run snmp:recover --workspace @gmj/api -- --json
 * Aplicação (somente após aprovação explícita e migration aplicada):
 *   npm run snmp:recover --workspace @gmj/api -- --apply --installation IMPLANTAR
 *
 * Garantias:
 * - não apaga linhas: quarentena é aditiva (`quarantinedAt`/`quarantineReason`);
 * - backup direcionado dos agregados horários antes de reagregar;
 * - reagregação idempotente usando a mesma regra de validade da retenção;
 * - execução aplicada em uma única transação, com advisory lock;
 * - dry-run não exige a migration aplicada e não grava nada.
 */
import { randomUUID } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { PrismaClient } from '../generated/prisma';
import { USABLE_TRAFFIC_SAMPLE_BASE_SQL, USABLE_TRAFFIC_SAMPLE_SQL } from '../infrastructure/persistence/traffic-sample-sql';
import { tsParam } from '../infrastructure/metrics-retention/retention-calendar';

export const RECOVERY_INCIDENT_ID = '20261218';
export const RECOVERY_REASON_FALLBACK = `SNMP_FALLBACK_COUNTER32_${RECOVERY_INCIDENT_ID}`;
export const RECOVERY_REASON_SENTINEL = `SNMP_FALLBACK_SENTINEL_${RECOVERY_INCIDENT_ID}`;
export const RECOVERY_REASON_POST_BASELINE = `SNMP_POST_FALLBACK_BASELINE_${RECOVERY_INCIDENT_ID}`;
export const RECOVERY_REASON_POST_INVALID = `SNMP_POST_FALLBACK_INVALID_${RECOVERY_INCIDENT_ID}`;

export interface RecoveryArgs {
  apply: boolean;
  installation: string;
  operator: string;
  incidentFrom: string;
  incidentTo: string;
  lookaheadTo: string;
  reaggregateFrom: string;
  reaggregateTo: string;
  json: boolean;
}

function isoToTs(value: string, fallback: string): string {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return tsParam(new Date(fallback));
  return tsParam(date);
}

export function parseRecoveryArgs(argv: string[], env: Record<string, string | undefined> = process.env): RecoveryArgs {
  const valueOf = (name: string): string | undefined => {
    const index = argv.indexOf(name);
    if (index >= 0) return argv[index + 1];
    const prefixed = argv.find((item) => item.startsWith(`${name}=`));
    return prefixed ? prefixed.slice(name.length + 1) : undefined;
  };
  const flag = (name: string): boolean => argv.includes(name);
  return {
    apply: flag('--apply'),
    installation: valueOf('--installation')?.trim() || env.NETVISION_OPERATOR?.trim() || 'UNKNOWN',
    operator: valueOf('--operator')?.trim() || valueOf('--installation')?.trim() || env.NETVISION_OPERATOR?.trim() || 'UNKNOWN',
    incidentFrom: isoToTs(valueOf('--incident-from') ?? '2026-12-18T14:30:00Z', '2026-12-18T14:30:00Z'),
    incidentTo: isoToTs(valueOf('--incident-to') ?? '2026-12-18T16:00:00Z', '2026-12-18T16:00:00Z'),
    lookaheadTo: isoToTs(valueOf('--lookahead-to') ?? '2026-12-18T17:00:00Z', '2026-12-18T17:00:00Z'),
    reaggregateFrom: isoToTs(valueOf('--reaggregate-from') ?? '2026-12-18T14:00:00Z', '2026-12-18T14:00:00Z'),
    reaggregateTo: isoToTs(valueOf('--reaggregate-to') ?? '2026-12-18T16:00:00Z', '2026-12-18T16:00:00Z'),
    json: flag('--json'),
  };
}

/**
 * CTEs determinísticas do incidente.
 * Parâmetros: $1 incidentFrom, $2 incidentTo, $3 lookaheadTo.
 *
 * - fallback_groups: polls de um host em que TODOS os contadores cabem em 32 bits
 *   (25 polls / 11 hosts em 2026-12-18), incluindo os sentinelas 2^32-1;
 * - post_fallback: primeira amostra seguinte de cada interface cujo poll anterior
 *   era fallback 32 bits e cujo contador atual já voltou a exceder 32 bits
 *   (47 amostras usáveis inválidas + 612 baselines de transição).
 */
export function buildIncidentCtes(): string {
  return `
fallback_groups AS (
  SELECT d.hostname, m."timestamp"
  FROM "InterfaceMetricSample" m
  JOIN "Interface" i ON i.id = m."interfaceId"
  JOIN "Device" d ON d.id = i."deviceId"
  WHERE m."timestamp" >= $1::timestamp AND m."timestamp" < $2::timestamp
  GROUP BY d.hostname, m."timestamp"
  HAVING max(GREATEST(m."inOctets", m."outOctets")) <= 4294967295 AND count(*) > 1
),
fallback_rows AS (
  SELECT
    m.id,
    m."interfaceId",
    m."timestamp",
    d.hostname,
    CASE
      WHEN m."inOctets" = 4294967295 OR m."outOctets" = 4294967295 THEN '${RECOVERY_REASON_SENTINEL}'
      ELSE '${RECOVERY_REASON_FALLBACK}'
    END AS reason
  FROM "InterfaceMetricSample" m
  JOIN "Interface" i ON i.id = m."interfaceId"
  JOIN "Device" d ON d.id = i."deviceId"
  JOIN fallback_groups fg ON fg.hostname = d.hostname AND fg."timestamp" = m."timestamp"
  WHERE m."timestamp" >= $1::timestamp AND m."timestamp" < $2::timestamp
),
ordered AS (
  SELECT
    m.id,
    m."interfaceId",
    m."timestamp",
    m."inOctets",
    m."outOctets",
    m."rxBps",
    m."txBps",
    d.hostname,
    lag(m."timestamp") OVER (PARTITION BY m."interfaceId" ORDER BY m."timestamp") AS prev_ts,
    lag(m."inOctets") OVER (PARTITION BY m."interfaceId" ORDER BY m."timestamp") AS prev_in,
    lag(m."outOctets") OVER (PARTITION BY m."interfaceId" ORDER BY m."timestamp") AS prev_out
  FROM "InterfaceMetricSample" m
  JOIN "Interface" i ON i.id = m."interfaceId"
  JOIN "Device" d ON d.id = i."deviceId"
  WHERE m."timestamp" >= $1::timestamp AND m."timestamp" < $3::timestamp
),
post_fallback AS (
  SELECT
    o.id,
    o."interfaceId",
    o."timestamp",
    o.hostname,
    CASE
      WHEN o."rxBps" = -1 OR o."txBps" = -1 THEN '${RECOVERY_REASON_POST_BASELINE}'
      ELSE '${RECOVERY_REASON_POST_INVALID}'
    END AS reason
  FROM ordered o
  JOIN fallback_groups fg ON fg.hostname = o.hostname AND fg."timestamp" = o.prev_ts
  WHERE o.prev_in < 4294967295 AND o.prev_out < 4294967295
    AND (o."inOctets" > 4294967295 OR o."outOctets" > 4294967295)
    AND NOT EXISTS (SELECT 1 FROM fallback_rows f WHERE f.id = o.id)
),
candidates AS (
  SELECT id, "interfaceId", "timestamp", reason, 'FALLBACK' AS origin FROM fallback_rows
  UNION ALL
  SELECT id, "interfaceId", "timestamp", reason, 'POST_FALLBACK' AS origin FROM post_fallback
),
candidate_buckets AS (
  SELECT DISTINCT c."interfaceId", date_trunc('hour', c."timestamp") AS "bucketStart"
  FROM candidates c
  WHERE c."timestamp" >= $4::timestamp AND c."timestamp" < $5::timestamp
)`;
}

export function buildRecoveryHourlySelectSql(
  sourceTable: string,
  usableTraffic: string,
  usableNonTraffic: string,
  where: string,
): string {
  const f = (expr: string) => `${expr} FILTER (WHERE ${usableTraffic})`;
  const fe = (expr: string) => `${expr} FILTER (WHERE ${usableNonTraffic})`;
  return `SELECT m."interfaceId", date_trunc('hour', m."timestamp") AS "bucketStart",
    count(*)::int AS "rawCount",
    (count(*) FILTER (WHERE ${usableTraffic}))::int AS "sampleCount",
    ${f('avg(m."rxBps")')} AS "rxBpsAvg",
    ${f('min(m."rxBps")')} AS "rxBpsMin",
    ${f('max(m."rxBps")')} AS "rxBpsMax",
    ${f('avg(m."txBps")')} AS "txBpsAvg",
    ${f('min(m."txBps")')} AS "txBpsMin",
    ${f('max(m."txBps")')} AS "txBpsMax",
    COALESCE(${fe('sum(m."inErrorsDelta")')}, 0)::bigint AS "rxErrors",
    COALESCE(${fe('sum(m."outErrorsDelta")')}, 0)::bigint AS "txErrors",
    COALESCE(${fe('sum(m."inDiscardsDelta")')}, 0)::bigint AS "rxDiscards",
    COALESCE(${fe('sum(m."outDiscardsDelta")')}, 0)::bigint AS "txDiscards",
    ${f('min(m."timestamp")')} AS "firstSampleAt",
    ${f('max(m."timestamp")')} AS "lastSampleAt",
    now() AT TIME ZONE 'UTC' AS "aggregatedAt"
  FROM "${sourceTable}" m
  JOIN "Interface" i ON i."id" = m."interfaceId"
  WHERE ${where}
  GROUP BY m."interfaceId", date_trunc('hour', m."timestamp")`;
}

function driftExpr(a: string, b: string): string {
  return `((${a}) IS NULL) <> ((${b}) IS NULL) OR ((${a}) IS NOT NULL AND (${b}) IS NOT NULL AND abs((${a}) - (${b})) > GREATEST(0.001, abs((${b})) * 1e-9))`;
}

export interface RecoveryCapabilities {
  hasQuarantine: boolean;
  hasHourlyBackup: boolean;
  hasRecoveryRun: boolean;
}

export interface RecoverySummary {
  mode: 'DRY_RUN' | 'APPLY';
  incidentId: string;
  installation: string;
  generatedAt: string;
  capabilities: RecoveryCapabilities;
  manifest: {
    fallbackPolls: number;
    fallbackRows: number;
    fallbackBaselineRows: number;
    fallbackZeroRows: number;
    fallbackPositiveRows: number;
    sentinelRows: number;
    postFallbackRows: number;
    postBaselineRows: number;
    postInvalidRows: number;
    candidateRows: number;
    candidateInterfaces: number;
    candidateBuckets: number;
    candidateBucketInterfaces: number;
    alreadyQuarantined: number;
  };
  hourly: {
    candidateBuckets: number;
    existingHourlyRows: number;
    bucketsChanged: number;
    bucketsSampleCountChanged: number;
    bucketsRateChanged: number;
    bucketsErrorsChanged: number;
    bucketsWithoutHourlyRow: number;
    nonTrafficRowsPreserved: number;
    nonTrafficDeltaPreserved: number;
    maxRxBpsBefore: number | null;
    maxTxBpsBefore: number | null;
    maxRxBpsAfter: number | null;
    maxTxBpsAfter: number | null;
  };
  virtualInterfaces: {
    /** Virtuais não arquivadas com membros afetados (ids distintos). */
    affectedCount: number;
    affectedNames: string[];
    /** Nomes distintos incluindo virtuais arquivadas (reconcilia o total 19 do diagnóstico). */
    affectedIncludingArchivedCount: number;
    archivedAffectedNames: string[];
    archivedAffectedRecords: number;
    contaminatedSamples: number;
    contaminatedHourly: number;
  };
  apply?: {
    backupRowsInserted: number;
    quarantinedRows: number;
    hourlyRowsUpserted: number;
    auditRunId: string;
  };
  notes: string[];
}

type Query = <T = Record<string, unknown>>(sql: string, params?: unknown[]) => Promise<T[]>;

async function scalar<T>(query: Query, sql: string, params: unknown[], column: string): Promise<T> {
  const rows = await query<Record<string, unknown>>(sql, params);
  return rows[0]?.[column] as T;
}

function numOrNull(value: unknown): number | null {
  if (value === null || value === undefined) return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

export async function recoveryCapabilities(query: Query): Promise<RecoveryCapabilities> {
  const rows = await query<{
    has_quarantine: boolean;
    has_backup: boolean;
    has_audit: boolean;
  }>(`
    SELECT
      EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_schema = current_schema() AND table_name = 'InterfaceMetricSample' AND column_name = 'quarantinedAt'
      ) AS has_quarantine,
      to_regclass('"InterfaceMetricHourlyBackup"') IS NOT NULL AS has_backup,
      to_regclass('"SnmpRecoveryRun"') IS NOT NULL AS has_audit
  `);
  const row = rows[0];
  return {
    hasQuarantine: row?.has_quarantine === true,
    hasHourlyBackup: row?.has_backup === true,
    hasRecoveryRun: row?.has_audit === true,
  };
}

export async function buildRecoverySummary(
  query: Query,
  args: RecoveryArgs,
  capabilities: RecoveryCapabilities,
  mode: RecoverySummary['mode'],
): Promise<RecoverySummary> {
  const ctes = buildIncidentCtes();
  const incidentParams = [args.incidentFrom, args.incidentTo, args.lookaheadTo, args.reaggregateFrom, args.reaggregateTo];
  const manifest = await query<Record<string, unknown>>(
    `WITH ${ctes}
     SELECT
       (SELECT count(*)::int FROM fallback_groups) AS "fallbackPolls",
       (SELECT count(*)::int FROM candidates WHERE origin = 'FALLBACK') AS "fallbackRows",
       (SELECT count(*)::int FROM "InterfaceMetricSample" m JOIN candidates c ON c.id = m.id WHERE c.reason = '${RECOVERY_REASON_FALLBACK}' AND (m."rxBps" = -1 OR m."txBps" = -1)) AS "fallbackBaselineRows",
       (SELECT count(*)::int FROM "InterfaceMetricSample" m JOIN candidates c ON c.id = m.id WHERE c.reason = '${RECOVERY_REASON_FALLBACK}' AND m."rxBps" = 0 AND m."txBps" = 0) AS "fallbackZeroRows",
       (SELECT count(*)::int FROM "InterfaceMetricSample" m JOIN candidates c ON c.id = m.id WHERE c.reason = '${RECOVERY_REASON_FALLBACK}' AND (m."rxBps" > 0 OR m."txBps" > 0)) AS "fallbackPositiveRows",
       (SELECT count(*)::int FROM candidates WHERE reason = '${RECOVERY_REASON_SENTINEL}') AS "sentinelRows",
       (SELECT count(*)::int FROM candidates WHERE origin = 'POST_FALLBACK') AS "postFallbackRows",
       (SELECT count(*)::int FROM candidates WHERE reason = '${RECOVERY_REASON_POST_BASELINE}') AS "postBaselineRows",
       (SELECT count(*)::int FROM candidates WHERE reason = '${RECOVERY_REASON_POST_INVALID}') AS "postInvalidRows",
       (SELECT count(*)::int FROM candidates) AS "candidateRows",
       (SELECT count(DISTINCT "interfaceId")::int FROM candidates) AS "candidateInterfaces",
       (SELECT count(*)::int FROM candidate_buckets) AS "candidateBuckets",
       (SELECT count(DISTINCT "interfaceId")::int FROM candidate_buckets) AS "candidateBucketInterfaces"
     `,
    incidentParams,
  );
  const m = manifest[0] ?? {};
  const alreadyQuarantined = capabilities.hasQuarantine
    ? await scalar<number>(
        query,
        `WITH ${ctes}
         SELECT count(*)::int AS n FROM "InterfaceMetricSample" m JOIN candidates c ON c.id = m.id WHERE m."quarantinedAt" IS NOT NULL`,
        incidentParams,
        'n',
      )
    : 0;

  // Reagregação hipotética: tráfego exclui TODOS os candidatos; erros/descartes usam a validade
  // base sem quarentena para preservar os deltas legítimos (21 linhas / 21 buckets no incidente).
  const usableNonTraffic = `(${USABLE_TRAFFIC_SAMPLE_BASE_SQL})`;
  const usableDryTraffic = `(${USABLE_TRAFFIC_SAMPLE_BASE_SQL}) AND NOT EXISTS (SELECT 1 FROM candidates c WHERE c.id = m.id)`;
  const expectedSql = `expected AS (${buildRecoveryHourlySelectSql('InterfaceMetricSample', usableDryTraffic, usableNonTraffic, `m."timestamp" >= $4::timestamp AND m."timestamp" < $5::timestamp AND EXISTS (SELECT 1 FROM candidate_buckets cb WHERE cb."interfaceId" = m."interfaceId" AND cb."bucketStart" = date_trunc('hour', m."timestamp"))`)})`;
  const hourlyRows = await query<Record<string, unknown>>(
    `WITH ${ctes}, ${expectedSql}
     SELECT
       (SELECT count(*)::int FROM candidate_buckets) AS "candidateBuckets",
       count(h."interfaceId")::int AS "existingHourlyRows",
       count(*) FILTER (WHERE h."interfaceId" IS NULL)::int AS "bucketsWithoutHourlyRow",
       (SELECT count(*)::int
          FROM "InterfaceMetricSample" m
          JOIN "Interface" i ON i.id = m."interfaceId"
          JOIN candidates c ON c.id = m.id
         WHERE (${USABLE_TRAFFIC_SAMPLE_BASE_SQL})
           AND (COALESCE(m."inErrorsDelta", 0) <> 0 OR COALESCE(m."outErrorsDelta", 0) <> 0
             OR COALESCE(m."inDiscardsDelta", 0) <> 0 OR COALESCE(m."outDiscardsDelta", 0) <> 0)) AS "nonTrafficRowsPreserved",
       (SELECT COALESCE(sum(COALESCE(m."inErrorsDelta", 0) + COALESCE(m."outErrorsDelta", 0)
                          + COALESCE(m."inDiscardsDelta", 0) + COALESCE(m."outDiscardsDelta", 0)), 0)::bigint
          FROM "InterfaceMetricSample" m
          JOIN "Interface" i ON i.id = m."interfaceId"
          JOIN candidates c ON c.id = m.id
         WHERE (${USABLE_TRAFFIC_SAMPLE_BASE_SQL})) AS "nonTrafficDeltaPreserved",
       count(*) FILTER (WHERE h."interfaceId" IS NOT NULL AND (
         e."sampleCount" <> h."sampleCount"
         OR ${driftExpr('e."rxBpsAvg"', 'h."rxBpsAvg"')}
         OR ${driftExpr('e."rxBpsMin"', 'h."rxBpsMin"')}
         OR ${driftExpr('e."rxBpsMax"', 'h."rxBpsMax"')}
         OR ${driftExpr('e."txBpsAvg"', 'h."txBpsAvg"')}
         OR ${driftExpr('e."txBpsMin"', 'h."txBpsMin"')}
         OR ${driftExpr('e."txBpsMax"', 'h."txBpsMax"')}
         OR e."rxErrors" <> h."rxErrors" OR e."txErrors" <> h."txErrors"
         OR e."rxDiscards" <> h."rxDiscards" OR e."txDiscards" <> h."txDiscards"
         OR e."firstSampleAt" IS DISTINCT FROM h."firstSampleAt"
         OR e."lastSampleAt" IS DISTINCT FROM h."lastSampleAt"
       ))::int AS "bucketsChanged",
       count(*) FILTER (WHERE h."interfaceId" IS NOT NULL AND e."sampleCount" <> h."sampleCount")::int AS "bucketsSampleCountChanged",
       count(*) FILTER (WHERE h."interfaceId" IS NOT NULL AND (
         ${driftExpr('e."rxBpsAvg"', 'h."rxBpsAvg"')}
         OR ${driftExpr('e."rxBpsMin"', 'h."rxBpsMin"')}
         OR ${driftExpr('e."rxBpsMax"', 'h."rxBpsMax"')}
         OR ${driftExpr('e."txBpsAvg"', 'h."txBpsAvg"')}
         OR ${driftExpr('e."txBpsMin"', 'h."txBpsMin"')}
         OR ${driftExpr('e."txBpsMax"', 'h."txBpsMax"')}
       ))::int AS "bucketsRateChanged",
       count(*) FILTER (WHERE h."interfaceId" IS NOT NULL AND (
         e."rxErrors" <> h."rxErrors" OR e."txErrors" <> h."txErrors"
         OR e."rxDiscards" <> h."rxDiscards" OR e."txDiscards" <> h."txDiscards"
       ))::int AS "bucketsErrorsChanged",
       max(GREATEST(COALESCE(h."rxBpsMax", 0), COALESCE(h."txBpsMax", 0))) AS "maxBefore",
       max(GREATEST(COALESCE(e."rxBpsMax", 0), COALESCE(e."txBpsMax", 0))) AS "maxAfter",
       max(h."rxBpsMax") FILTER (WHERE h."interfaceId" IS NOT NULL) AS "maxRxBefore",
       max(h."txBpsMax") FILTER (WHERE h."interfaceId" IS NOT NULL) AS "maxTxBefore",
       max(e."rxBpsMax") AS "maxRxAfter",
       max(e."txBpsMax") AS "maxTxAfter"
     FROM candidate_buckets cb
     LEFT JOIN "InterfaceMetricHourly" h ON h."interfaceId" = cb."interfaceId" AND h."bucketStart" = cb."bucketStart"
     LEFT JOIN expected e ON e."interfaceId" = cb."interfaceId" AND e."bucketStart" = cb."bucketStart"
     `,
    incidentParams,
  );
  const h = hourlyRows[0] ?? {};

  // 19 virtuais com membros que tiveram linhas de fallback utilizáveis ou amostras inválidas.
  const virtualRows = await query<Record<string, unknown>>(
    `WITH ${ctes},
     affected_interfaces AS (
       SELECT DISTINCT c."interfaceId" FROM candidates c
       JOIN "InterfaceMetricSample" m ON m.id = c.id
       WHERE (c.origin = 'POST_FALLBACK' AND c.reason = '${RECOVERY_REASON_POST_INVALID}')
          OR (c.origin = 'FALLBACK' AND m."rxBps" > -1 AND m."txBps" > -1)
     ),
     affected_virtuals AS (
       SELECT DISTINCT v.id, v.name, v."archivedAt" IS NOT NULL AS archived
       FROM "VirtualInterface" v
       JOIN "VirtualInterfaceRevision" rev ON rev."virtualInterfaceId" = v.id
       CROSS JOIN LATERAL jsonb_array_elements(rev.members) member
       WHERE v."operator" = $6::text
         AND member->>'interfaceId' IN (SELECT "interfaceId" FROM affected_interfaces)
     )
     SELECT
       (SELECT count(DISTINCT id)::int FROM affected_virtuals WHERE NOT archived) AS "affectedCount",
       (SELECT array_agg(DISTINCT name ORDER BY name) FILTER (WHERE NOT archived) FROM affected_virtuals) AS "affectedNames",
       (SELECT count(DISTINCT name)::int FROM affected_virtuals) AS "affectedIncludingArchivedCount",
       (SELECT array_agg(DISTINCT name ORDER BY name) FILTER (WHERE archived) FROM affected_virtuals) AS "archivedAffectedNames",
       (SELECT count(*)::int FROM affected_virtuals WHERE archived) AS "archivedAffectedRecords",
       (SELECT count(*)::int FROM "VirtualInterfaceSample" s JOIN affected_virtuals av ON av.id = s."virtualInterfaceId"
         WHERE s."timestamp" >= $4::timestamp AND s."timestamp" < $5::timestamp
           AND (s."rxBps" > 1e11 OR s."txBps" > 1e11 OR s."rxBps" < 0 OR s."txBps" < 0)) AS "contaminatedSamples",
       (SELECT count(*)::int FROM "VirtualInterfaceHourly" vh JOIN affected_virtuals av ON av.id = vh."virtualInterfaceId"
         WHERE vh."bucketStart" >= $4::timestamp AND vh."bucketStart" < $5::timestamp
           AND (COALESCE(vh."rxBpsMax", 0) > 1e11 OR COALESCE(vh."txBpsMax", 0) > 1e11
             OR COALESCE(vh."rxBpsMin", 0) < 0 OR COALESCE(vh."txBpsMin", 0) < 0)) AS "contaminatedHourly"
     `,
    [...incidentParams, args.operator],
  );
  const v = virtualRows[0] ?? {};
  const affectedNames = Array.isArray(v.affectedNames) ? (v.affectedNames as string[]) : [];
  const archivedAffectedNames = Array.isArray(v.archivedAffectedNames) ? (v.archivedAffectedNames as string[]) : [];

  const notes: string[] = [];
  if (!capabilities.hasQuarantine || !capabilities.hasHourlyBackup || !capabilities.hasRecoveryRun) {
    notes.push(
      'Migration 20261218120000_snmp_counter_integrity não aplicada: dry-run usa exclusão hipotética; --apply está bloqueado até a migration.',
    );
  }
  notes.push(
    'Contagem canônica: 3.179 linhas nos 25 polls de fallback (3.131 não-sentinela + 48 sentinelas) e 659 linhas pós-fallback (612 baselines + 47 amostras inválidas).',
  );
  notes.push(
    'O número de buckets horários afetados pelo critério determinístico difere do valor preliminar 201/178 do diagnóstico; o dry-run lista o escopo exato antes de qualquer escrita.',
  );
  notes.push(
    'Separação de métricas: a quarentena exclui somente a estatística de tráfego (RX/TX, sampleCount, first/lastSampleAt); erros/descartes continuam pela validade base sem filtro de quarentena, preservando as linhas candidatas com deltas legítimos (nonTrafficRowsPreserved/nonTrafficDeltaPreserved) e bucketsErrorsChanged=0.',
  );

  const summary: RecoverySummary = {
    mode,
    incidentId: RECOVERY_INCIDENT_ID,
    installation: args.installation,
    generatedAt: new Date().toISOString(),
    capabilities,
    manifest: {
      fallbackPolls: Number(m.fallbackPolls ?? 0),
      fallbackRows: Number(m.fallbackRows ?? 0),
      fallbackBaselineRows: Number(m.fallbackBaselineRows ?? 0),
      fallbackZeroRows: Number(m.fallbackZeroRows ?? 0),
      fallbackPositiveRows: Number(m.fallbackPositiveRows ?? 0),
      sentinelRows: Number(m.sentinelRows ?? 0),
      postFallbackRows: Number(m.postFallbackRows ?? 0),
      postBaselineRows: Number(m.postBaselineRows ?? 0),
      postInvalidRows: Number(m.postInvalidRows ?? 0),
      candidateRows: Number(m.candidateRows ?? 0),
      candidateInterfaces: Number(m.candidateInterfaces ?? 0),
      candidateBuckets: Number(m.candidateBuckets ?? 0),
      candidateBucketInterfaces: Number(m.candidateBucketInterfaces ?? 0),
      alreadyQuarantined: Number(alreadyQuarantined ?? 0),
    },
    hourly: {
      candidateBuckets: Number(h.candidateBuckets ?? 0),
      existingHourlyRows: Number(h.existingHourlyRows ?? 0),
      bucketsChanged: Number(h.bucketsChanged ?? 0),
      bucketsSampleCountChanged: Number(h.bucketsSampleCountChanged ?? 0),
      bucketsRateChanged: Number(h.bucketsRateChanged ?? 0),
      bucketsErrorsChanged: Number(h.bucketsErrorsChanged ?? 0),
      bucketsWithoutHourlyRow: Number(h.bucketsWithoutHourlyRow ?? 0),
      nonTrafficRowsPreserved: Number(h.nonTrafficRowsPreserved ?? 0),
      nonTrafficDeltaPreserved: Number(h.nonTrafficDeltaPreserved ?? 0),
      maxRxBpsBefore: numOrNull(h.maxRxBefore),
      maxTxBpsBefore: numOrNull(h.maxTxBefore),
      maxRxBpsAfter: numOrNull(h.maxRxAfter),
      maxTxBpsAfter: numOrNull(h.maxTxAfter),
    },
    virtualInterfaces: {
      affectedCount: Number(v.affectedCount ?? 0),
      affectedNames,
      affectedIncludingArchivedCount: Number(v.affectedIncludingArchivedCount ?? 0),
      archivedAffectedNames,
      archivedAffectedRecords: Number(v.archivedAffectedRecords ?? 0),
      contaminatedSamples: Number(v.contaminatedSamples ?? 0),
      contaminatedHourly: Number(v.contaminatedHourly ?? 0),
    },
    notes,
  };
  return summary;
}

export async function applyRecovery(
  prisma: PrismaClient,
  args: RecoveryArgs,
  capabilities: RecoveryCapabilities,
): Promise<RecoverySummary> {
  if (!capabilities.hasQuarantine || !capabilities.hasHourlyBackup || !capabilities.hasRecoveryRun) {
    throw new Error('MIGRATION_REQUIRED: aplique 20261218120000_snmp_counter_integrity antes de usar --apply.');
  }
  const ctes = buildIncidentCtes();
  const incidentParams = [args.incidentFrom, args.incidentTo, args.lookaheadTo, args.reaggregateFrom, args.reaggregateTo];
  const runId = randomUUID();
  let backupRowsInserted = 0;
  let quarantinedRows = 0;
  let hourlyRowsUpserted = 0;
  await prisma.$transaction(
    async (tx) => {
      const query: Query = async <T = Record<string, unknown>>(sql: string, params: unknown[] = []) =>
        (await tx.$queryRawUnsafe(sql, ...params)) as T[];
      await tx.$executeRawUnsafe(`SET LOCAL TimeZone = 'UTC'`);
      await tx.$executeRawUnsafe(`SET LOCAL statement_timeout = '120s'`);
      await tx.$queryRawUnsafe(
        `SELECT pg_advisory_xact_lock(hashtext($1::text)::bigint)::text AS "lock"`,
        `netvision-snmp-recovery-${RECOVERY_INCIDENT_ID}`,
      );

      backupRowsInserted = await tx.$executeRawUnsafe(
        `WITH ${ctes}
         INSERT INTO "InterfaceMetricHourlyBackup" (
           "interfaceId", "bucketStart", "rawCount", "sampleCount",
           "rxBpsAvg", "rxBpsMin", "rxBpsMax", "txBpsAvg", "txBpsMin", "txBpsMax",
           "rxErrors", "txErrors", "rxDiscards", "txDiscards",
           "firstSampleAt", "lastSampleAt", "aggregatedAt", "reason"
         )
         SELECT h."interfaceId", h."bucketStart", h."rawCount", h."sampleCount",
                h."rxBpsAvg", h."rxBpsMin", h."rxBpsMax", h."txBpsAvg", h."txBpsMin", h."txBpsMax",
                h."rxErrors", h."txErrors", h."rxDiscards", h."txDiscards",
                h."firstSampleAt", h."lastSampleAt", h."aggregatedAt", $6::text
         FROM "InterfaceMetricHourly" h
         JOIN candidate_buckets cb ON cb."interfaceId" = h."interfaceId" AND cb."bucketStart" = h."bucketStart"
         ON CONFLICT ("interfaceId", "bucketStart") DO NOTHING`,
        ...incidentParams,
        `backup:${RECOVERY_INCIDENT_ID}`,
      );

      quarantinedRows = await tx.$executeRawUnsafe(
        `WITH ${ctes}
         UPDATE "InterfaceMetricSample" m
         SET "quarantinedAt" = now(), "quarantineReason" = c.reason
         FROM candidates c
         WHERE m.id = c.id AND m."quarantinedAt" IS NULL`,
        ...incidentParams,
      );

      // Reagregação dos buckets candidatos: tráfego usa USABLE_TRAFFIC_SAMPLE_SQL (com quarentena);
      // erros/descartes usam a validade base sem quarentena para preservar os deltas legítimos.
      // rawCount continua contando todas as linhas.
      const where = `m."timestamp" >= $4::timestamp AND m."timestamp" < $5::timestamp
        AND EXISTS (
          SELECT 1 FROM candidate_buckets cb
          WHERE cb."interfaceId" = m."interfaceId" AND cb."bucketStart" = date_trunc('hour', m."timestamp")
        )`;
      hourlyRowsUpserted = await tx.$executeRawUnsafe(
        `WITH ${ctes}
         INSERT INTO "InterfaceMetricHourly" (
           "interfaceId", "bucketStart", "rawCount", "sampleCount",
           "rxBpsAvg", "rxBpsMin", "rxBpsMax", "txBpsAvg", "txBpsMin", "txBpsMax",
           "rxErrors", "txErrors", "rxDiscards", "txDiscards",
           "firstSampleAt", "lastSampleAt", "aggregatedAt"
         )
         ${buildRecoveryHourlySelectSql('InterfaceMetricSample', USABLE_TRAFFIC_SAMPLE_SQL, USABLE_TRAFFIC_SAMPLE_BASE_SQL, where)}
         ON CONFLICT ("interfaceId", "bucketStart") DO UPDATE SET
           "rawCount" = EXCLUDED."rawCount", "sampleCount" = EXCLUDED."sampleCount",
           "rxBpsAvg" = EXCLUDED."rxBpsAvg", "rxBpsMin" = EXCLUDED."rxBpsMin", "rxBpsMax" = EXCLUDED."rxBpsMax",
           "txBpsAvg" = EXCLUDED."txBpsAvg", "txBpsMin" = EXCLUDED."txBpsMin", "txBpsMax" = EXCLUDED."txBpsMax",
           "rxErrors" = EXCLUDED."rxErrors", "txErrors" = EXCLUDED."txErrors",
           "rxDiscards" = EXCLUDED."rxDiscards", "txDiscards" = EXCLUDED."txDiscards",
           "firstSampleAt" = EXCLUDED."firstSampleAt", "lastSampleAt" = EXCLUDED."lastSampleAt",
           "aggregatedAt" = EXCLUDED."aggregatedAt"
         WHERE "InterfaceMetricHourly"."rawCount" <= EXCLUDED."rawCount"
           AND (
             "InterfaceMetricHourly"."sampleCount" IS DISTINCT FROM EXCLUDED."sampleCount"
             OR ${driftExpr('"InterfaceMetricHourly"."rxBpsAvg"', 'EXCLUDED."rxBpsAvg"')}
             OR ${driftExpr('"InterfaceMetricHourly"."rxBpsMin"', 'EXCLUDED."rxBpsMin"')}
             OR ${driftExpr('"InterfaceMetricHourly"."rxBpsMax"', 'EXCLUDED."rxBpsMax"')}
             OR ${driftExpr('"InterfaceMetricHourly"."txBpsAvg"', 'EXCLUDED."txBpsAvg"')}
             OR ${driftExpr('"InterfaceMetricHourly"."txBpsMin"', 'EXCLUDED."txBpsMin"')}
             OR ${driftExpr('"InterfaceMetricHourly"."txBpsMax"', 'EXCLUDED."txBpsMax"')}
             OR "InterfaceMetricHourly"."rxErrors" IS DISTINCT FROM EXCLUDED."rxErrors"
             OR "InterfaceMetricHourly"."txErrors" IS DISTINCT FROM EXCLUDED."txErrors"
             OR "InterfaceMetricHourly"."rxDiscards" IS DISTINCT FROM EXCLUDED."rxDiscards"
             OR "InterfaceMetricHourly"."txDiscards" IS DISTINCT FROM EXCLUDED."txDiscards"
             OR "InterfaceMetricHourly"."firstSampleAt" IS DISTINCT FROM EXCLUDED."firstSampleAt"
             OR "InterfaceMetricHourly"."lastSampleAt" IS DISTINCT FROM EXCLUDED."lastSampleAt"
           )`,
        ...incidentParams,
      );

      const summaryAfter = await buildRecoverySummary(query, args, capabilities, 'APPLY');
      summaryAfter.apply = {
        backupRowsInserted: Number(backupRowsInserted),
        quarantinedRows: Number(quarantinedRows),
        hourlyRowsUpserted: Number(hourlyRowsUpserted),
        auditRunId: runId,
      };
      await tx.$executeRawUnsafe(
        `INSERT INTO "SnmpRecoveryRun" ("id", "mode", "installation", "startedAt", "finishedAt", "summary")
         VALUES ($1::text, $2::text, $3::text, now(), now(), $4::jsonb)`,
        runId,
        'APPLY',
        args.installation,
        JSON.stringify(summaryAfter),
      );
    },
    { timeout: 180_000, maxWait: 15_000 },
  );
  // A transação já commitou; o resumo pós-apply é recalculado fora dela para refletir o estado persistido.
  const summary = await buildRecoverySummary(
    async <T = Record<string, unknown>>(sql: string, params: unknown[] = []) =>
      (await prisma.$queryRawUnsafe(sql, ...params)) as T[],
    args,
    capabilities,
    'APPLY',
  );
  summary.apply = {
    backupRowsInserted: Number(backupRowsInserted),
    quarantinedRows: Number(quarantinedRows),
    hourlyRowsUpserted: Number(hourlyRowsUpserted),
    auditRunId: runId,
  };
  return summary;
}

async function main(): Promise<number> {
  const args = parseRecoveryArgs(process.argv.slice(2));
  const prisma = new PrismaClient();
  try {
    const query: Query = async <T = Record<string, unknown>>(sql: string, params: unknown[] = []) =>
      (await prisma.$queryRawUnsafe(sql, ...params)) as T[];
    const capabilities = await recoveryCapabilities(query);
    let summary: RecoverySummary;
    if (args.apply) {
      summary = await applyRecovery(prisma, args, capabilities);
    } else {
      // Blindagem: o dry-run executa em transação READ ONLY explícita.
      summary = await prisma.$transaction(
        async (tx) => {
          await tx.$executeRawUnsafe(`SET TRANSACTION READ ONLY`);
          const readOnly: Query = async <T = Record<string, unknown>>(sql: string, params: unknown[] = []) =>
            (await tx.$queryRawUnsafe(sql, ...params)) as T[];
          return buildRecoverySummary(readOnly, args, capabilities, 'DRY_RUN');
        },
        { timeout: 180_000, maxWait: 15_000 },
      );
    }
    console.log(JSON.stringify(summary, null, 2));
    return 0;
  } finally {
    await prisma.$disconnect();
  }
}

const isMain =
  typeof process.argv[1] === 'string' && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  main()
    .then((code) => process.exit(code))
    .catch((error) => {
      console.error(error instanceof Error ? error.message : String(error));
      process.exit(2);
    });
}
