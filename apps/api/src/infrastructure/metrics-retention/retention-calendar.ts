/**
 * Calendário e nomes da retenção SNMP (History + Trends). Tudo em UTC: as colunas `timestamp` são `timestamp(3)` SEM fuso e guardam UTC.
 * Funções puras — testáveis sem banco.
 */
export const HOUR_MS = 3_600_000;
export const DAY_MS = 86_400_000;

export const TABLES = {
  raw: 'InterfaceMetricSample',
  shadow: 'InterfaceMetricSample_part',
  legacy: 'InterfaceMetricSample_legacy',
  hourly: 'InterfaceMetricHourly',
  ledger: 'InterfaceMetricRetentionDay',
} as const;

export function floorHour(date: Date): Date {
  return new Date(Math.floor(date.getTime() / HOUR_MS) * HOUR_MS);
}

export function floorDay(date: Date): Date {
  return new Date(Math.floor(date.getTime() / DAY_MS) * DAY_MS);
}

export function addDays(date: Date, days: number): Date {
  return new Date(date.getTime() + days * DAY_MS);
}

/** Literal aceito por `$n::timestamp` (UTC, sem 'Z'): evita qualquer conversão de fuso da sessão. */
export function tsParam(date: Date): string {
  return date.toISOString().replace('Z', '');
}

export function dayKey(day: Date): string {
  return day.toISOString().slice(0, 10).replace(/-/g, '');
}

export function partitionName(parent: string, day: Date): string {
  return `${parent}_p${dayKey(day)}`;
}

export function quoteIdent(name: string): string {
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) throw new Error(`identificador inválido: ${name}`);
  return `"${name}"`;
}

/** Dias (início, UTC) de `from` até `to` inclusive. */
export function daysBetween(from: Date, to: Date): Date[] {
  const out: Date[] = [];
  for (let day = floorDay(from); day.getTime() <= to.getTime(); day = addDays(day, 1)) out.push(day);
  return out;
}

/** "FOR VALUES FROM ('2026-11-17 00:00:00') TO ('2026-11-18 00:00:00')" → [início, fim). `DEFAULT` → null. */
export function parsePartitionBound(expr: string): { from: Date; to: Date } | null {
  const m = /FROM \('([^']+)'\) TO \('([^']+)'\)/.exec(expr);
  if (!m) return null;
  const parse = (v: string) => new Date(`${v.replace(' ', 'T')}${v.includes('.') ? '' : '.000'}Z`);
  const from = parse(m[1]!);
  const to = parse(m[2]!);
  return Number.isFinite(from.getTime()) && Number.isFinite(to.getTime()) ? { from, to } : null;
}

export interface RetentionPolicy {
  /** Amostras ORIGINAIS: mínimo garantido (decisão do responsável: 5 dias — antes eram 7). */
  rawRetentionDays: number;
  /** Folga depois do mínimo antes de descartar a partição (nunca descarta uma partição que ainda toca a janela de amostras originais). */
  graceHours: number;
  /** Partições criadas à frente (evita depender da partição DEFAULT). */
  aheadDays: number;
  /** Um dia só é fechado (agregado final + verificação) depois deste atraso (amostras tardias). */
  dayCloseGraceHours: number;
  /** Horas fechadas reagregadas a cada execução (idempotente). */
  liveLookbackHours: number;
}

export const DEFAULT_POLICY: RetentionPolicy = {
  rawRetentionDays: 5,
  graceHours: 24,
  aheadDays: 14,
  dayCloseGraceHours: 2,
  liveLookbackHours: 4,
};

/** Partições cujo FIM é <= este instante podem ser descartadas (se verificadas). */
export function dropCutoff(now: Date, policy: RetentionPolicy): Date {
  return new Date(now.getTime() - policy.rawRetentionDays * DAY_MS - policy.graceHours * HOUR_MS);
}

/** Um dia está FECHADO para agregação final quando já passou o fim do dia + a folga de amostras tardias. */
export function isDayClosed(day: Date, now: Date, policy: RetentionPolicy): boolean {
  return now.getTime() >= day.getTime() + DAY_MS + policy.dayCloseGraceHours * HOUR_MS;
}
