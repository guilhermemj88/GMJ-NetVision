import { describe, expect, it } from 'vitest';
import { splitChartDashboardSections, validateChartDashboard } from './chart-dashboard';
import {
  CHART_DASHBOARD_STORAGE_LIMITS,
  chartDashboardDefinitionSizeIssue,
  chartDashboardSectionSizeIssue,
  jsonbTextByteLength,
  jsonbValueText,
} from './chart-dashboard-records';

const LIMIT = CHART_DASHBOARD_STORAGE_LIMITS.maxDefinitionBytes;
const SECTION_LIMIT = CHART_DASHBOARD_STORAGE_LIMITS.maxSectionBytes;
const PANELS_PER_SECTION = 8;

function definition(panels: number, queriesPerPanel: number) {
  const sections = [];
  for (let s = 0; s < Math.ceil(panels / PANELS_PER_SECTION); s += 1) {
    sections.push({ id: `s${s}`, title: `Seção ${s}`, collapsible: true });
  }
  const list = [];
  for (let p = 0; p < panels; p += 1) {
    const queries = [];
    for (let q = 0; q < queriesPerPanel; q += 1) {
      queries.push({
        refId: `Q${q}`,
        metric: q % 2 === 0 ? 'interface.traffic.rx_bps' : 'interface.traffic.tx_bps',
        target: { interfaceId: `agg-centro-if-${(q % 6) + 1}` },
        legend: `RX/TX agg-centro-if-${(q % 6) + 1} — tráfego agregado`,
      });
    }
    const local = p % PANELS_PER_SECTION;
    list.push({
      id: `p${String(p + 1).padStart(3, '0')}`,
      type: 'timeseries',
      title: `Painel ${p + 1} — tráfego`,
      sectionId: `s${Math.floor(p / PANELS_PER_SECTION)}`,
      gridPos: { x: (local % 2) * 12, y: Math.floor(local / 2) * 8, w: 12, h: 8 },
      queries,
    });
  }
  return {
    schemaVersion: 2,
    uid: 'teste-tamanho',
    title: 'Teste de tamanho',
    time: { from: 'now-6h', to: 'now' },
    refresh: null,
    variables: [{ name: 'device', label: 'Equipamento' }],
    sections,
    panels: list,
  };
}

describe('jsonbValueText — texto canônico do jsonb do PostgreSQL', () => {
  it('ordena chaves por comprimento em bytes e depois pelos bytes, com ", " e ": "', () => {
    expect(jsonbValueText({ aa: 1, b: 2, a: 3 })).toBe('{"a": 3, "b": 2, "aa": 1}');
    expect(jsonbValueText({ b: 1, a: [true, null, 'x'] })).toBe('{"a": [true, null, "x"], "b": 1}');
    expect(jsonbValueText({ z: { b: 1, aa: 2, a: 3, á: 4, ç: 5, '😀': 6, ação: 7 } })).toBe('{"z": {"a": 3, "b": 1, "aa": 2, "á": 4, "ç": 5, "😀": 6, "ação": 7}}');
  });

  it('escapa strings como o escape_json (formas curtas e \\u00xx) e não escapa não-ASCII', () => {
    expect(jsonbValueText('a"b\\c\n\t\r\b\f\u0007\u001fção 😀')).toBe('"a\\"b\\\\c\\n\\t\\r\\b\\f\\u0007\\u001fção 😀"');
    expect(jsonbTextByteLength({ t: 'ção' })).toBe(Buffer.byteLength('{"t": "ção"}', 'utf8'));
  });

  it('números: expoentes viram decimal (numeric do PostgreSQL não guarda expoente) e -0 vira 0', () => {
    expect(jsonbValueText([1e21, 1e-7, 1.5e-7, -2.5e-8, -0, 0.5, 42])).toBe('[1000000000000000000000, 0.0000001, 0.00000015, -0.000000025, 0, 0.5, 42]');
  });

  it('mede o tamanho em bytes UTF-8 (acentos e emoji contam 2/3/4)', () => {
    expect(jsonbTextByteLength({ a: '' })).toBe(9);
    expect(jsonbTextByteLength({ a: 'é' })).toBe(11);
    expect(jsonbTextByteLength({ a: '😀' })).toBe(13);
  });

  it('rejeita valores circulares', () => {
    const circular: Record<string, unknown> = {};
    circular.self = circular;
    expect(() => jsonbValueText(circular)).toThrow(/circular/);
  });
});

describe('chartDashboardDefinitionSizeIssue — teto de 1 MiB por dashboard e 64 KiB por seção', () => {
  it('o texto jsonb é maior que o JSON compacto e o limite mede-se no texto jsonb', () => {
    const small = definition(4, 2);
    const compact = Buffer.byteLength(JSON.stringify(small), 'utf8');
    const jsonb = jsonbTextByteLength(small);
    expect(jsonb).toBeGreaterThan(compact);
    expect(chartDashboardDefinitionSizeIssue(small)).toBeNull();
    // O teto é o do texto jsonb: se fosse aplicado ao compacto (medida antiga), a definição seria aceite mesmo acima do CHECK.
    expect(chartDashboardDefinitionSizeIssue(small, compact)).not.toBeNull();
    expect(chartDashboardDefinitionSizeIssue(small, jsonb)).toBeNull();
    expect(chartDashboardDefinitionSizeIssue(small, jsonb - 1)).not.toBeNull();
  });

  it('limites aprovados: 1 MiB por dashboard e 64 KiB por seção', () => {
    expect(CHART_DASHBOARD_STORAGE_LIMITS.maxDefinitionBytes).toBe(1024 * 1024);
    expect(CHART_DASHBOARD_STORAGE_LIMITS.maxSectionBytes).toBe(64 * 1024);
    const big = definition(64, 12);
    expect(validateChartDashboard(big).ok).toBe(true);
    expect(jsonbTextByteLength(big)).toBeLessThan(LIMIT);
    expect(chartDashboardDefinitionSizeIssue(big)).toBeNull();
  });

  it('exatamente no limite é aceite; um byte acima é recusado', () => {
    const atLimit = { a: 'x'.repeat(LIMIT - jsonbTextByteLength({ a: '' })) };
    expect(jsonbTextByteLength(atLimit)).toBe(LIMIT);
    expect(chartDashboardDefinitionSizeIssue(atLimit)).toBeNull();
    const overLimit = { a: 'x'.repeat(LIMIT - jsonbTextByteLength({ a: '' }) + 1) };
    expect(jsonbTextByteLength(overLimit)).toBe(LIMIT + 1);
    expect(chartDashboardDefinitionSizeIssue(overLimit)).toEqual({ path: '$', message: 'Definição maior que 1024 KiB.' });
  });

  it('definição válida com 512 painéis logo abaixo, no limite e acima do limite', () => {
    const base = definition(512, 11);
    const overhead = jsonbTextByteLength({ ...base.panels[0]!, description: '' }) - jsonbTextByteLength(base.panels[0]!);
    const pad = (target: number) => {
      const copy = JSON.parse(JSON.stringify(base)) as typeof base;
      let delta = target - jsonbTextByteLength(copy);
      expect(delta).toBeGreaterThan(0);
      for (const panel of copy.panels as Array<(typeof copy.panels)[number] & { description?: string }>) {
        if (delta <= 0) break;
        if (delta <= overhead) break;
        const chars = Math.min(500, delta - overhead);
        panel.description = 'x'.repeat(chars);
        delta -= overhead + chars;
      }
      for (const panel of copy.panels) {
        if (delta <= 0) break;
        const room = 120 - [...panel.title].length;
        const add = Math.min(room, delta);
        panel.title += 'x'.repeat(add);
        delta -= add;
      }
      expect(delta).toBe(0);
      expect(validateChartDashboard(copy).ok).toBe(true);
      return copy;
    };
    expect(jsonbTextByteLength(pad(LIMIT - 1))).toBe(LIMIT - 1);
    expect(chartDashboardDefinitionSizeIssue(pad(LIMIT - 1))).toBeNull();
    expect(chartDashboardDefinitionSizeIssue(pad(LIMIT))).toBeNull();
    expect(chartDashboardDefinitionSizeIssue(pad(LIMIT + 1))).toEqual({ path: '$', message: 'Definição maior que 1024 KiB.' });
  });

  it('cada seção é limitada a 64 KiB e o split preserva os painéis', () => {
    const big = definition(512, 12);
    const valid = validateChartDashboard(big);
    expect(valid.ok).toBe(true);
    if (!valid.ok) return;
    const sections = splitChartDashboardSections(valid.dashboard);
    expect(sections).toHaveLength(64);
    expect(sections.reduce((total, section) => total + section.panels.length, 0)).toBe(512);
    for (const section of sections) {
      expect(chartDashboardSectionSizeIssue(section)).toBeNull();
      expect(jsonbTextByteLength(section)).toBeLessThanOrEqual(SECTION_LIMIT);
    }

    const oversized = definition(8, 60);
    const oversizedValid = validateChartDashboard(oversized);
    expect(oversizedValid.ok).toBe(true);
    if (!oversizedValid.ok) return;
    const [section] = splitChartDashboardSections(oversizedValid.dashboard);
    expect(section).toBeDefined();
    expect(jsonbTextByteLength(section)).toBeGreaterThan(SECTION_LIMIT);
    expect(chartDashboardSectionSizeIssue(section)).toEqual({ path: '$', message: 'Seção maior que 64 KiB.' });
  });
});
