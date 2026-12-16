// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import type uPlot from 'uplot';

// O uPlot consulta matchMedia (densidade de pixels) ao ser carregado; o jsdom não implementa.
vi.hoisted(() => {
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    value: () => ({ matches: false, addEventListener: () => undefined, removeEventListener: () => undefined, addListener: () => undefined, removeListener: () => undefined }),
  });
});
import { buildUplotOptions, formatTimeTicks } from './uplot-chart';
import type { PlotModel } from '@/lib/charts-series';

const model: PlotModel = {
  data: [[1, 2, 3], [10, null, 30], [5, undefined, 7]],
  series: [
    { refId: 'A', label: 'RX', unit: 'bps', color: '#45b7d9' },
    { refId: 'B', label: 'Utilização', unit: 'percent', color: '#43c59e' },
  ],
  units: ['bps', 'percent'],
  gaps: [{ fromMs: 1500, toMs: 2500 }],
};

describe('buildUplotOptions', () => {
  const onZoom = vi.fn();
  const options = buildUplotOptions(model, { fromMs: 0, toMs: 4000, height: 200, syncKey: 'charts-x', onZoom }, 600);

  it('nunca liga lacunas e fixa o eixo X no período consultado', () => {
    expect(options.series.slice(1).every((series) => series.spanGaps === false)).toBe(true);
    const range = options.scales!.x!.range as (...args: unknown[]) => [number, number];
    expect(range()).toEqual([0, 4]);
  });

  it('sincroniza o cursor e usa arraste só para zoom (sem reescalar sozinho)', () => {
    expect(options.cursor?.sync?.key).toBe('charts-x');
    expect(options.cursor?.drag).toMatchObject({ x: true, y: false, setScale: false });
  });

  it('cria um eixo por unidade, o segundo à direita, com formatação da unidade', () => {
    expect(options.axes).toHaveLength(3);
    expect(options.axes![1]!.scale).toBe('u-bps');
    expect(options.axes![2]).toMatchObject({ scale: 'u-percent', side: 1 });
    const values = options.axes![1]!.values as (u: uPlot, ticks: number[]) => string[];
    expect(values({} as uPlot, [1e9])).toEqual(['1 Gbps']);
    const legend = options.series[1]!.value as (u: uPlot, value: number | null) => string;
    expect(legend({} as uPlot, null)).toBe('—');
  });

  it('o arraste aplica o período selecionado ao dashboard', () => {
    const fake = {
      select: { left: 100, width: 200, top: 0, height: 0 },
      posToVal: (pos: number) => pos / 100,
      setSelect: vi.fn(),
    } as unknown as uPlot;
    options.hooks!.setSelect![0]!(fake);
    expect(onZoom).toHaveBeenCalledWith(1000, 3000);
    expect(fake.setSelect).toHaveBeenCalled();

    onZoom.mockClear();
    options.hooks!.setSelect![0]!({ ...fake, select: { left: 10, width: 2, top: 0, height: 0 } } as unknown as uPlot);
    expect(onZoom).not.toHaveBeenCalled();
  });

  it('rótulos de tempo em pt-BR (24 h, data na troca de dia)', () => {
    const base = new Date(2026, 11, 12, 22, 0).getTime() / 1000;
    expect(formatTimeTicks([base, base + 3600, base + 7200], 3600)).toEqual(['22:00\n12/12', '23:00', '00:00\n13/12']);
    expect(formatTimeTicks([base], 86_400)).toEqual(['12/12']);
    expect(options.series[0]!.label).toBe('Horário');
  });

  it('sombreia as lacunas declaradas no fundo do gráfico', () => {
    const fillRect = vi.fn();
    const fake = {
      ctx: { save: vi.fn(), restore: vi.fn(), fillRect, fillStyle: '' },
      bbox: { top: 0, height: 100 },
      valToPos: (value: number) => value * 100,
    } as unknown as uPlot;
    options.hooks!.drawClear![0]!(fake);
    expect(fillRect).toHaveBeenCalledWith(150, 0, 100, 100);
  });
});

describe('uPlot — comparação 24 h e estilos', () => {
  const SHIFT = 86_400_000;
  const T0 = Date.parse('2026-12-12T12:00:00Z');
  const previousMs = T0 - SHIFT;
  const comparisonModel: PlotModel = {
    data: [[T0 / 1000], [1_000_000_000], [800_000_000]],
    series: [
      { refId: 'RX', label: 'RX · atual', unit: 'bps', color: '#45b7d9', comparison: 'current', shiftMs: 0 },
      {
        refId: 'RX',
        label: 'RX · 24 h antes',
        unit: 'bps',
        color: '#f59e0b',
        dash: [2, 4],
        comparison: 'previous',
        shiftMs: SHIFT,
        alignedPoints: [T0],
      },
    ],
    units: ['bps'],
    gaps: [{ fromMs: T0 + 10_000, toMs: T0 + 20_000 }],
    previousGaps: [{ fromMs: T0 - 30_000, toMs: T0 - 20_000 }],
    displayUnit: 'Mbps',
    decimals: 2,
    axisMin: 0,
    axisMax: 2e9,
  };
  const comparison = buildUplotOptions(comparisonModel, { fromMs: T0 - 60_000, toMs: T0 + 60_000, height: 200, syncKey: 'charts-cmp', onZoom: vi.fn() }, 600);

  it('mantém o tracejado, a cor laranja e os limites/unidade do eixo', () => {
    const previous = comparison.series[2]!;
    expect(previous).toMatchObject({ label: 'RX · 24 h antes', stroke: '#f59e0b', dash: [2, 4] });
    const range = comparison.scales!['u-bps']!.range as (...args: unknown[]) => [number, number];
    expect(range({} as uPlot, 100, 900)).toEqual([0, 2e9]);
    const axisValues = comparison.axes![1]!.values as (u: uPlot, ticks: number[]) => string[];
    expect(axisValues({} as uPlot, [1e9, 1.5e9])).toEqual(['1.000 Mbps', '1.500 Mbps']);
  });

  it('o tooltip mostra valor, horário original e marca de amostra alinhada', () => {
    const valueFn = comparison.series[2]!.value as (u: uPlot, value: number | null, seriesIdx: number, idx: number | null) => string;
    const fake = { data: [[T0 / 1000], [1_000_000_000], [800_000_000]] } as unknown as uPlot;
    const text = valueFn(fake, 800_000_000, 2, 0);
    expect(text).toContain('800 Mbps');
    expect(text).toContain('original');
    expect(text).toContain('alinhado pela retenção');
    expect(text).toMatch(/original \d{2}\/\d{2}/);
    const current = comparison.series[1]!.value as typeof valueFn;
    expect(current(fake, 1_000_000_000, 1, 0)).toBe('1.000 Mbps');
  });

  it('desenha círculos nas amostras alinhadas e sombreia lacunas históricas em laranja', () => {
    const arc = vi.fn();
    const strokeStyle: string[] = [];
    const ctx = {
      save: vi.fn(),
      restore: vi.fn(),
      beginPath: vi.fn(),
      arc,
      stroke: vi.fn(),
      fillRect: vi.fn(),
      set strokeStyle(value: string) {
        strokeStyle.push(value);
      },
      fillStyle: '',
      lineWidth: 1,
    };
    const fake = {
      ctx,
      bbox: { top: 0, height: 100 },
      data: [[T0 / 1000], [1_000_000_000], [800_000_000]],
      valToPos: (value: number) => value / 100,
    } as unknown as uPlot;
    comparison.hooks!.draw![0]!(fake);
    expect(arc).toHaveBeenCalledWith(T0 / 1000 / 100, 800_000_000 / 100, 3, 0, Math.PI * 2);
    expect(strokeStyle).toContain('#f59e0b');
    comparison.hooks!.drawClear![0]!(fake);
    expect(ctx.fillRect).toHaveBeenCalled();
  });
});
