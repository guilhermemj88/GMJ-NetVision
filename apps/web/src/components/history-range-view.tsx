'use client';

import type { InterfaceHistoryRange, NetworkInterface } from '@gmj/shared';
import { formatBitsPerSecond } from '@gmj/shared';
import {
  Area,
  CartesianGrid,
  ComposedChart,
  Line,
  LineChart,
  ReferenceArea,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import {
  axisLabel,
  bucketDescription,
  buildRangeSeries,
  dataGaps,
  formatDateTime,
  formatDuration,
  partialBuckets,
  rangeCoverage,
  rangeNotices,
  timeTicks,
  toStepRows,
  type RangeChartRow,
  type TimeInterval,
} from '@/lib/history-range';

const RX_COLOR = '#43d6b5';
const TX_COLOR = '#44a8e8';
const GAP_FILL = '#8a9aa5';
const MAX_LISTED_GAPS = 3;

export function HistoryNotices({ notices }: { notices: string[] }) {
  if (!notices.length) return null;
  return (
    <ul className="history-notices" role="status">
      {notices.map((notice) => (
        <li key={notice}>{notice}</li>
      ))}
    </ul>
  );
}

export function HistoryRangeTooltip({
  active,
  payload,
}: {
  active?: boolean;
  payload?: ReadonlyArray<{ payload?: RangeChartRow }> | undefined;
}) {
  const row = payload?.find((item) => item.payload)?.payload;
  if (!active || !row) return null;
  const point = row.point;
  return (
    <div className="chart-tooltip">
      <strong>
        {formatDateTime(row.timestamp)} – {formatDateTime(row.until)}
      </strong>
      {point ? (
        <>
          <span>RX média {formatBitsPerSecond(point.rxBps)}</span>
          <span>RX mín. {formatBitsPerSecond(point.rxBpsMin ?? point.rxBps)}</span>
          <span>RX máx. {formatBitsPerSecond(point.rxBpsMax ?? point.rxBps)}</span>
          <span>TX média {formatBitsPerSecond(point.txBps)}</span>
          <span>TX mín. {formatBitsPerSecond(point.txBpsMin ?? point.txBps)}</span>
          <span>TX máx. {formatBitsPerSecond(point.txBpsMax ?? point.txBps)}</span>
          <small>
            {point.sampleCount ?? 0} amostra{point.sampleCount === 1 ? '' : 's'}
            {point.hoursWithData === undefined ? '' : ` · ${point.hoursWithData} de ${row.expectedHours} h com dados`}
          </small>
        </>
      ) : (
        <span>{row.beforeHistory ? 'Antes do início do histórico' : 'Sem dados neste intervalo'}</span>
      )}
    </div>
  );
}

function RangeCounterChart({
  rows,
  from,
  to,
  gaps,
  title,
  series,
}: {
  rows: RangeChartRow[];
  from: number;
  to: number;
  gaps: TimeInterval[];
  title: string;
  series: Array<{ key: 'rxErrors' | 'txErrors' | 'rxDiscards' | 'txDiscards'; label: string; color: string }>;
}) {
  return (
    <div className="chart-block chart-block--small">
      <div className="chart-block__legend">
        <strong>{title}</strong>
        <span>soma por intervalo</span>
      </div>
      <ResponsiveContainer width="100%" height={112}>
        <LineChart data={rows} margin={{ top: 8, right: 4, left: -34, bottom: 0 }}>
          <CartesianGrid stroke="#23303a" vertical={false} strokeDasharray="2 4" />
          <XAxis
            dataKey="x"
            type="number"
            domain={[from, to]}
            ticks={timeTicks(from, to, 2)}
            tickFormatter={(value: number) => axisLabel(value, to - from)}
            tick={{ fill: '#6f8392', fontSize: 8 }}
            tickLine={false}
            axisLine={false}
          />
          <YAxis tick={{ fill: '#6f8392', fontSize: 8 }} tickLine={false} axisLine={false} allowDecimals={false} />
          <Tooltip
            labelFormatter={(value) => formatDateTime(Number(value))}
            contentStyle={{ background: '#101820', border: '1px solid #2a3d49', borderRadius: 6, fontSize: 10 }}
          />
          {gaps.map((gap) => (
            <ReferenceArea key={gap.from} x1={gap.from} x2={gap.to} fill={GAP_FILL} fillOpacity={0.12} stroke="none" ifOverflow="hidden" />
          ))}
          {series.map((item) => (
            <Line
              key={item.key}
              type="linear"
              dataKey={item.key}
              name={item.label}
              stroke={item.color}
              strokeWidth={1.5}
              dot={false}
              connectNulls={false}
              isAnimationActive={false}
            />
          ))}
        </LineChart>
      </ResponsiveContainer>
    </div>
  );
}

/** Histórico por intervalo a partir dos agregados horários: média, mínimo, máximo, contagem e trechos sem dados. */
export function HistoryRangeView({ range, current }: { range: InterfaceHistoryRange; current: NetworkInterface }) {
  const data = buildRangeSeries(range);
  const rows = toStepRows(data);
  const from = Date.parse(range.from);
  const to = Date.parse(range.to);
  const gaps = dataGaps(data);
  const coverage = rangeCoverage(range);
  const partial = partialBuckets(data);
  const last = range.points.at(-1);
  const available = range.availableFrom === null ? null : Date.parse(range.availableFrom);
  const shaded: TimeInterval[] = [
    ...(available !== null && available > from ? [{ from, to: Math.min(available, to) }] : []),
    ...gaps,
  ];

  return (
    <>
      <HistoryNotices notices={rangeNotices(range)} />
      {range.points.length > 0 && (
        <>
          <div className="chart-block">
            <div className="chart-block__legend">
              <strong>ATUAL</strong>
              <span className="rx">RX {formatBitsPerSecond(current.rxBps)}</span>
              <span className="tx">TX {formatBitsPerSecond(current.txBps)}</span>
            </div>
            {last && (
              <div className="chart-block__legend chart-block__legend--history">
                <strong>HISTÓRICO · média do último intervalo</strong>
                <span className="rx">RX {formatBitsPerSecond(last.rxBps)}</span>
                <span className="tx">TX {formatBitsPerSecond(last.txBps)}</span>
              </div>
            )}
            <div className="chart-series-key chart-series-key--range">
              <span className="chart-series-key__average">MÉDIA · área</span>
              <span className="chart-series-key__max">MÁXIMO · tracejado</span>
              <span className="chart-series-key__min">MÍNIMO · pontilhado</span>
              <span className="chart-series-key__gap">SEM DADOS</span>
            </div>
            <ResponsiveContainer width="100%" height={200}>
              <ComposedChart data={rows} margin={{ top: 8, right: 4, left: -22, bottom: 0 }}>
                <CartesianGrid stroke="#23303a" vertical={false} strokeDasharray="2 4" />
                <XAxis
                  dataKey="x"
                  type="number"
                  domain={[from, to]}
                  ticks={timeTicks(from, to, 4)}
                  tickFormatter={(value: number) => axisLabel(value, to - from)}
                  tick={{ fill: '#6f8392', fontSize: 9 }}
                  tickLine={false}
                  axisLine={false}
                />
                <YAxis tick={{ fill: '#6f8392', fontSize: 9 }} tickLine={false} axisLine={false} unit="G" />
                <Tooltip
                  // sem isto o Recharts descarta os valores nulos e a dica "Sem dados" nunca aparece
                  filterNull={false}
                  content={(props) => (
                    <HistoryRangeTooltip
                      active={props.active}
                      payload={props.payload as unknown as ReadonlyArray<{ payload?: RangeChartRow }> | undefined}
                    />
                  )}
                />
                {shaded.map((gap) => (
                  <ReferenceArea key={gap.from} x1={gap.from} x2={gap.to} fill={GAP_FILL} fillOpacity={0.12} stroke="none" ifOverflow="hidden" />
                ))}
                <Area type="linear" dataKey="rxGbps" name="RX média" stroke={RX_COLOR} fill={RX_COLOR} fillOpacity={0.16} strokeWidth={1.5} dot={false} connectNulls={false} isAnimationActive={false} />
                <Area type="linear" dataKey="txGbps" name="TX média" stroke={TX_COLOR} fill={TX_COLOR} fillOpacity={0.14} strokeWidth={1.5} dot={false} connectNulls={false} isAnimationActive={false} />
                <Line type="linear" dataKey="rxMaxGbps" name="RX máximo" stroke={RX_COLOR} strokeWidth={0.7} strokeDasharray="4 2" strokeOpacity={0.55} dot={false} connectNulls={false} isAnimationActive={false} />
                <Line type="linear" dataKey="txMaxGbps" name="TX máximo" stroke={TX_COLOR} strokeWidth={0.7} strokeDasharray="4 2" strokeOpacity={0.55} dot={false} connectNulls={false} isAnimationActive={false} />
                <Line type="linear" dataKey="rxMinGbps" name="RX mínimo" stroke={RX_COLOR} strokeWidth={0.7} strokeDasharray="1 2" strokeOpacity={0.55} dot={false} connectNulls={false} isAnimationActive={false} />
                <Line type="linear" dataKey="txMinGbps" name="TX mínimo" stroke={TX_COLOR} strokeWidth={0.7} strokeDasharray="1 2" strokeOpacity={0.55} dot={false} connectNulls={false} isAnimationActive={false} />
              </ComposedChart>
            </ResponsiveContainer>
            <div className="history-summary">
              <p>
                Agrupado em {bucketDescription(range.bucketSeconds)}
                {coverage
                  ? ` · ${coverage.percent}% das horas com dados (${coverage.hoursWithData} de ${coverage.expectedHours})`
                  : ''}
              </p>
              {partial > 0 && (
                <p>
                  {partial === 1 ? '1 intervalo tem' : `${partial} intervalos têm`} horas faltando (veja a quantidade na dica de cada ponto).
                </p>
              )}
              {gaps.length > 0 && (
                <ul aria-label="Trechos sem dados">
                  {gaps.slice(0, MAX_LISTED_GAPS).map((gap) => (
                    <li key={gap.from}>
                      Sem dados: {formatDateTime(gap.from)} – {formatDateTime(gap.to)} ({formatDuration(gap.to - gap.from)})
                    </li>
                  ))}
                  {gaps.length > MAX_LISTED_GAPS && <li>e mais {gaps.length - MAX_LISTED_GAPS} trecho(s) sem dados</li>}
                </ul>
              )}
            </div>
          </div>

          <div className="chart-pair">
            <RangeCounterChart
              rows={rows}
              from={from}
              to={to}
              gaps={shaded}
              title="Erros"
              series={[
                { key: 'rxErrors', label: 'Erros RX', color: '#e3a64b' },
                { key: 'txErrors', label: 'Erros TX', color: '#d16565' },
              ]}
            />
            <RangeCounterChart
              rows={rows}
              from={from}
              to={to}
              gaps={shaded}
              title="Discards"
              series={[
                { key: 'rxDiscards', label: 'Discards RX', color: '#e3a64b' },
                { key: 'txDiscards', label: 'Discards TX', color: '#d16565' },
              ]}
            />
          </div>
        </>
      )}
    </>
  );
}
