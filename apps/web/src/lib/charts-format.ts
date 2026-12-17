import type { ChartDisplayUnit, ChartSeriesResult, ChartSeriesSource, ChartUnavailableReason, ChartUnit } from '@gmj/shared';

function scaled(value: number, steps: Array<[number, string]>, digits = 2): string {
  const abs = Math.abs(value);
  for (const [factor, suffix] of steps) {
    if (abs >= factor) return `${trim(value / factor, digits)} ${suffix}`;
  }
  const last = steps[steps.length - 1]!;
  return `${trim(value / last[0], digits)} ${last[1]}`;
}

function trim(value: number, digits: number): string {
  return value.toLocaleString('pt-BR', { maximumFractionDigits: digits, minimumFractionDigits: 0 });
}

export function formatChartDuration(seconds: number): string {
  if (!Number.isFinite(seconds)) return '—';
  const total = Math.max(0, Math.round(seconds));
  const days = Math.floor(total / 86_400);
  const hours = Math.floor((total % 86_400) / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  if (days > 0) return `${days}d ${hours}h`;
  if (hours > 0) return `${hours}h ${minutes}min`;
  if (minutes > 0) return `${minutes}min`;
  return `${total}s`;
}

/** Valor formatado com a unidade correta. */
export function formatChartValue(value: number | null | undefined, unit: ChartUnit): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—';
  switch (unit) {
    case 'bps':
      return scaled(value, [[1e12, 'Tbps'], [1e9, 'Gbps'], [1e6, 'Mbps'], [1e3, 'Kbps'], [1, 'bps']]);
    case 'percent':
      return `${trim(value, 1)}%`;
    case 'dBm':
      return `${trim(value, 2)} dBm`;
    case 'seconds':
      return formatChartDuration(value);
    case 'prefixes':
      return `${trim(Math.round(value), 0)} prefixos`;
    case 'sessions':
      return `${trim(Math.round(value), 0)} sessões`;
    case 'count':
      return trim(value, 0);
    default:
      return trim(value, 2);
  }
}

/** Rótulo curto de eixo (sem sufixo longo). */
export function formatChartAxis(value: number, unit: ChartUnit): string {
  switch (unit) {
    case 'prefixes':
    case 'sessions':
    case 'count':
      return scaled(value, [[1e9, 'G'], [1e6, 'M'], [1e3, 'k'], [1, '']], 1).trim();
    default:
      return formatChartValue(value, unit);
  }
}

const DISPLAY_FACTORS: Partial<Record<ChartDisplayUnit, number>> = {
  bps: 1,
  Kbps: 1e3,
  Mbps: 1e6,
  Gbps: 1e9,
  Tbps: 1e12,
  seconds: 1,
  minutes: 60,
  hours: 3_600,
};

const DISPLAY_SUFFIX: Partial<Record<ChartDisplayUnit, string>> = {
  bps: 'bps',
  Kbps: 'Kbps',
  Mbps: 'Mbps',
  Gbps: 'Gbps',
  Tbps: 'Tbps',
  seconds: 's',
  minutes: 'min',
  hours: 'h',
  percent: '%',
  dBm: 'dBm',
  prefixes: 'prefixos',
  sessions: 'sessões',
};

/** Converte um valor da unidade canónica da métrica para a unidade de exibição escolhida. */
export function displayValue(value: number, metricUnit: ChartUnit, display: ChartDisplayUnit | undefined): number {
  if (!display || display === 'auto') return value;
  const factor = DISPLAY_FACTORS[display];
  if (!factor) return value;
  return value / factor;
}

/** Converte um limite definido na unidade de exibição de volta para a unidade canónica do eixo. */
export function canonicalValue(displayed: number, metricUnit: ChartUnit, display: ChartDisplayUnit | undefined): number {
  if (!display || display === 'auto') return displayed;
  const factor = DISPLAY_FACTORS[display];
  if (!factor) return displayed;
  return displayed * factor;
}

export function formatChartValueConfigured(
  value: number | null | undefined,
  metricUnit: ChartUnit,
  display?: ChartDisplayUnit,
  decimals?: number,
): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—';
  if (!display || display === 'auto') {
    if (decimals === undefined) return formatChartValue(value, metricUnit);
    return `${trim(value, decimals)}${metricUnit === 'percent' ? '%' : metricUnit === 'dBm' ? ' dBm' : ''}`;
  }
  const converted = displayValue(value, metricUnit, display);
  const digits = decimals ?? (display === 'seconds' || display === 'minutes' || display === 'hours' ? 1 : 2);
  const suffix = DISPLAY_SUFFIX[display];
  return suffix ? `${trim(converted, digits)} ${suffix}`.replace(' %', '%') : trim(converted, digits);
}

export function formatChartAxisConfigured(
  value: number,
  metricUnit: ChartUnit,
  display?: ChartDisplayUnit,
  decimals?: number,
): string {
  if (!display || display === 'auto') return formatChartAxis(value, metricUnit);
  const converted = displayValue(value, metricUnit, display);
  const digits = decimals ?? 1;
  const suffix = DISPLAY_SUFFIX[display];
  return suffix ? `${trim(converted, digits)} ${suffix}`.replace(' %', '%') : trim(converted, digits);
}

export const CHART_UNIT_LABEL: Record<ChartUnit, string> = {
  bps: 'bits/s',
  percent: '%',
  dBm: 'dBm',
  count: 'eventos por intervalo',
  seconds: 'tempo',
  prefixes: 'prefixos',
  sessions: 'sessões',
};

export const CHART_SOURCE_LABEL: Record<ChartSeriesSource, string> = {
  RAW: 'amostras originais',
  HOURLY: 'agregados horários',
  BUCKETED: 'amostras agrupadas',
  CURRENT: 'valor atual',
};

const REASON_TEXT: Record<ChartUnavailableReason, string> = {
  METRIC_NOT_COLLECTED: 'Métrica não coletada nesta instalação.',
  NO_HISTORY_CURRENT_ONLY: 'Sem histórico: a coleta grava apenas o valor atual.',
  RANGE_EXCEEDS_METRIC_LIMIT: 'Período maior que o permitido para esta métrica.',
  LONG_HISTORY_DISABLED: 'Histórico longo desabilitado nesta instalação.',
  HISTORY_STRUCTURE_MISSING: 'Estrutura de histórico ainda não existe no banco.',
  PPPOE_HISTORY_DISABLED: 'Histórico PPPoE desabilitado nesta instalação.',
  PPPOE_HISTORY_MIGRATION_PENDING: 'Histórico PPPoE pendente de migração.',
  PPP_NOT_SUPPORTED: 'Equipamento sem contagem PPPoE.',
  NO_INTERFACE_SPEED: 'Velocidade da interface desconhecida: não há como calcular utilização.',
  TARGET_NOT_FOUND: 'Alvo não encontrado.',
  DEMO_MODE_UNSUPPORTED: 'Indisponível no modo demonstração.',
  BUSY: 'Muitas consultas simultâneas: tente novamente em instantes.',
  TIMEOUT: 'A consulta excedeu o tempo limite.',
  READ_FAILED: 'Falha ao ler o histórico.',
  VIRTUAL_INTERFACE_UNAVAILABLE: 'Interface virtual indisponível nesta instalação ou arquivada/desativada.',
};

export function describeUnavailableReason(reason: ChartUnavailableReason): string {
  return REASON_TEXT[reason] ?? 'Indisponível.';
}

export function describeSeriesStatus(result: Pick<ChartSeriesResult, 'status' | 'reason' | 'message'>): string | null {
  if (result.status === 'OK') return null;
  if (result.status === 'NO_DATA') return 'Sem dados coletados no período.';
  if (result.reason) return REASON_TEXT[result.reason] ?? result.message ?? 'Indisponível.';
  return result.message ?? 'Indisponível.';
}

export function formatResolution(seconds: number | null): string {
  if (!seconds) return '—';
  return formatChartDuration(seconds);
}
