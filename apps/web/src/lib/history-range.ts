/**
 * Montagem do gráfico de histórico por intervalo. Nos agregados, o eixo é uma GRADE regular do início ao fim do período: intervalo sem dado
 * ocupa o seu lugar com valores nulos (a curva se interrompe) — nada é interpolado nem preenchido com zero.
 */
import type { InterfaceHistoryRange, MetricPoint } from '@gmj/shared';

const HOUR = 3_600_000;

export interface RangeDatum {
  index: number;
  label: string;
  timestamp: string;
  /** Fim do intervalo (exclusivo), limitado ao fim do período. */
  until: string;
  gap: boolean;
  /** Gap anterior ao primeiro dado existente da interface. */
  beforeHistory: boolean;
  /** Horas deste intervalo que estão dentro do histórico disponível (para dizer "X de Y h com dados"). */
  expectedHours: number;
  rxGbps: number | null;
  txGbps: number | null;
  rxMaxGbps: number | null;
  txMaxGbps: number | null;
  rxMinGbps: number | null;
  txMinGbps: number | null;
  rxErrors: number | null;
  txErrors: number | null;
  rxDiscards: number | null;
  txDiscards: number | null;
  point: MetricPoint | null;
}

export interface TimeInterval {
  from: number;
  to: number;
}

export interface RangeCoverage {
  hoursWithData: number;
  expectedHours: number;
  percent: number;
}

const gbps = (value: number | undefined): number | null => (value === undefined ? null : value / 1_000_000_000);

const pad = (value: number) => String(value).padStart(2, '0');

export function formatDateTime(value: number | string): string {
  const date = new Date(value);
  return `${pad(date.getDate())}/${pad(date.getMonth() + 1)}/${date.getFullYear()} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/** Rótulo do eixo conforme o tamanho do período. */
export function axisLabel(timestamp: number, spanMs: number): string {
  const date = new Date(timestamp);
  const day = `${pad(date.getDate())}/${pad(date.getMonth() + 1)}`;
  if (spanMs > 90 * 24 * HOUR) return `${day}/${pad(date.getFullYear() % 100)}`;
  if (spanMs > 7 * 24 * HOUR) return day;
  const time = `${pad(date.getHours())}:${pad(date.getMinutes())}`;
  return spanMs > 24 * HOUR ? `${day} ${time}` : time;
}

export function formatDuration(milliseconds: number): string {
  const hours = Math.round(milliseconds / HOUR);
  if (hours < 24) return `${Math.max(1, hours)} h`;
  const days = Math.floor(hours / 24);
  const rest = hours % 24;
  return `${days} d${rest ? ` ${rest} h` : ''}`;
}

export function bucketDescription(seconds: number | null): string {
  if (seconds === null) return 'amostra a amostra';
  if (seconds < 3600) return `intervalos de ${Math.round(seconds / 60)} min`;
  if (seconds < 86_400) return `intervalos de ${seconds / 3600} h`;
  return 'intervalos de 1 dia';
}

/** Grade completa de um período em agregados (`source === 'HOURLY'`). */
export function buildRangeSeries(range: InterfaceHistoryRange): RangeDatum[] {
  const bucket = (range.bucketSeconds ?? 3600) * 1000;
  const from = Date.parse(range.from);
  const to = Date.parse(range.to);
  if (!Number.isFinite(from) || !Number.isFinite(to) || to <= from || bucket <= 0) return [];
  const available = range.availableFrom === null ? Number.POSITIVE_INFINITY : Date.parse(range.availableFrom);
  const byTimestamp = new Map(range.points.map((point) => [Date.parse(point.timestamp), point]));
  const data: RangeDatum[] = [];
  for (let start = from; start < to; start += bucket) {
    const point = byTimestamp.get(start) ?? null;
    const end = Math.min(start + bucket, to);
    data.push({
      index: data.length,
      label: axisLabel(start, to - from),
      timestamp: new Date(start).toISOString(),
      until: new Date(end).toISOString(),
      gap: point === null,
      beforeHistory: point === null && end <= available,
      expectedHours: Number.isFinite(available) ? Math.max(0, Math.ceil((end - Math.max(start, Math.floor(available / HOUR) * HOUR)) / HOUR)) : 0,
      rxGbps: gbps(point?.rxBps),
      txGbps: gbps(point?.txBps),
      rxMaxGbps: gbps(point?.rxBpsMax),
      txMaxGbps: gbps(point?.txBpsMax),
      rxMinGbps: gbps(point?.rxBpsMin),
      txMinGbps: gbps(point?.txBpsMin),
      rxErrors: point?.rxErrors ?? null,
      txErrors: point?.txErrors ?? null,
      rxDiscards: point?.rxDiscards ?? null,
      txDiscards: point?.txDiscards ?? null,
      point,
    });
  }
  return data;
}

/** Linha do gráfico: o eixo X é o tempo (ms). */
export type RangeChartRow = Omit<RangeDatum, 'index' | 'label'> & { x: number };

/**
 * Cada intervalo com dado vira um DEGRAU na sua própria largura (dois pontos: início e fim); intervalo sem dado vira um ponto nulo no meio,
 * que interrompe a linha. Assim nenhum valor é desenhado sobre um trecho sem dados.
 */
export function toStepRows(data: RangeDatum[]): RangeChartRow[] {
  return data.flatMap(({ index: _index, label: _label, ...datum }) => {
    const start = Date.parse(datum.timestamp);
    const end = Date.parse(datum.until);
    if (datum.gap) return [{ ...datum, x: Math.round((start + end) / 2) }];
    return [
      { ...datum, x: start },
      { ...datum, x: end - 1 },
    ];
  });
}

/** Marcas do eixo, igualmente espaçadas e sem encostar nas bordas. */
export function timeTicks(from: number, to: number, count = 5): number[] {
  if (!(to > from) || count < 1) return [];
  const step = (to - from) / count;
  return Array.from({ length: count }, (_, index) => Math.round(from + step * (index + 0.5)));
}

/** Faixas contíguas da grade (índices) que satisfazem o critério — usadas para sombrear o gráfico. */
export function indexRuns(data: RangeDatum[], match: (datum: RangeDatum) => boolean): Array<{ start: number; end: number }> {
  const runs: Array<{ start: number; end: number }> = [];
  data.forEach((datum, index) => {
    if (!match(datum)) return;
    const last = runs.at(-1);
    if (last && last.end === index - 1) last.end = index;
    else runs.push({ start: index, end: index });
  });
  return runs;
}

/** Trechos sem dado DENTRO do histórico disponível (o que é anterior ao primeiro dado é avisado à parte). Maiores primeiro. */
export function dataGaps(data: RangeDatum[]): TimeInterval[] {
  return indexRuns(data, (datum) => datum.gap && !datum.beforeHistory)
    .map((run) => ({ from: Date.parse(data[run.start]!.timestamp), to: Date.parse(data[run.end]!.until) }))
    .sort((left, right) => right.to - right.from - (left.to - left.from) || left.from - right.from);
}

/** Intervalos que têm dado, mas não em todas as horas (uma falta menor que o agrupamento não aparece sombreada). */
export function partialBuckets(data: RangeDatum[]): number {
  return data.filter((datum) => datum.point?.hoursWithData !== undefined && datum.point.hoursWithData < datum.expectedHours).length;
}

/** Horas com dado sobre as horas do período que estão dentro do histórico disponível. */
export function rangeCoverage(range: InterfaceHistoryRange): RangeCoverage | null {
  if (range.source !== 'HOURLY' || range.availableFrom === null) return null;
  const start = Math.max(Date.parse(range.from), Math.floor(Date.parse(range.availableFrom) / HOUR) * HOUR);
  const end = Date.parse(range.to);
  if (!(end > start)) return null;
  const expectedHours = Math.ceil((end - start) / HOUR);
  const hoursWithData = Math.min(expectedHours, range.points.reduce((sum, point) => sum + (point.hoursWithData ?? 0), 0));
  // arredonda para baixo: 100% só quando nenhuma hora falta
  return { hoursWithData, expectedHours, percent: Math.floor((hoursWithData / expectedHours) * 100) };
}

/** Avisos de período fora do histórico disponível ou não consultado. */
export function rangeNotices(range: InterfaceHistoryRange): string[] {
  const requestedFrom = Date.parse(range.requestedFrom);
  const requestedTo = Date.parse(range.requestedTo);
  if (range.availableFrom === null) return ['Esta interface ainda não tem histórico gravado.'];
  const available = Date.parse(range.availableFrom);
  const notices: string[] = [];
  if (available >= requestedTo) {
    notices.push(`Período fora do histórico disponível: os dados desta interface começam em ${formatDateTime(available)}.`);
    return notices;
  }
  // folga de uma hora: o primeiro agregado começa na hora cheia
  if (available - requestedFrom > HOUR) {
    notices.push(`O histórico disponível desta interface começa em ${formatDateTime(available)}; antes disso não há dados.`);
  }
  for (const skipped of range.skipped) {
    notices.push(
      `Trecho de ${formatDateTime(skipped.from)} a ${formatDateTime(skipped.to)} ainda não foi agregado e ficou fora desta consulta.`,
    );
  }
  if (!range.points.length && !range.skipped.length) notices.push('Não há dados no período selecionado.');
  return notices;
}

/** Valor de `<input type="datetime-local">` (hora local, sem segundos). */
export function toLocalInputValue(milliseconds: number): string {
  const date = new Date(milliseconds);
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/** Interpreta o valor do campo como hora local; `NaN` quando vazio ou inválido. */
export function fromLocalInputValue(value: string): number {
  return /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(value) ? new Date(value).getTime() : Number.NaN;
}
