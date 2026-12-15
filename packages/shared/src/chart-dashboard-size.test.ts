import { describe, expect, it } from 'vitest';
import { validateChartDashboard } from './chart-dashboard';
import {
  CHART_DASHBOARD_STORAGE_LIMITS,
  chartDashboardDefinitionSizeIssue,
  jsonbTextByteLength,
  jsonbValueText,
} from './chart-dashboard-records';

const LIMIT = CHART_DASHBOARD_STORAGE_LIMITS.maxDefinitionBytes;
const REFS = 'ABCDEFGHIJKL'.split('');

function definition(panels: number, queriesPerPanel: number) {
  const list = [];
  for (let p = 0; p < panels; p += 1) {
    const queries = [];
    for (let q = 0; q < queriesPerPanel; q += 1) {
      queries.push({
        refId: REFS[q]!,
        metric: q % 2 === 0 ? 'interface.traffic.rx_bps' : 'interface.traffic.tx_bps',
        target: { interfaceId: `agg-centro-if-${(q % 6) + 1}` },
        legend: `RX/TX agg-centro-if-${(q % 6) + 1} — tráfego agregado`,
      });
    }
    list.push({ id: `p${String(p + 1).padStart(2, '0')}`, type: 'timeseries', title: `Painel ${p + 1} — tráfego`, gridPos: { x: (p % 2) * 12, y: Math.floor(p / 2) * 8, w: 12, h: 8 }, queries });
  }
  return {
    schemaVersion: 1,
    uid: 'teste-tamanho',
    title: 'Teste de tamanho',
    time: { from: 'now-6h', to: 'now' },
    refresh: null,
    variables: [{ name: 'device', label: 'Equipamento' }],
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

describe('chartDashboardDefinitionSizeIssue — teto de 128 KiB medido como o CHECK octet_length(definition::text) <= 131072', () => {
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

  it('definição válida de 64 painéis × 12 consultas cabe no limite', () => {
    const big = definition(64, 12);
    expect(validateChartDashboard(big).ok).toBe(true);
    expect(Buffer.byteLength(JSON.stringify(big), 'utf8')).toBeLessThan(LIMIT);
    expect(jsonbTextByteLength(big)).toBeLessThan(LIMIT);
    expect(chartDashboardDefinitionSizeIssue(big)).toBeNull();
  });

  it('exatamente no limite é aceite; um byte acima é recusado', () => {
    const atLimit = { a: 'x'.repeat(LIMIT - jsonbTextByteLength({ a: '' })) };
    expect(jsonbTextByteLength(atLimit)).toBe(LIMIT);
    expect(chartDashboardDefinitionSizeIssue(atLimit)).toBeNull();
    const overLimit = { a: 'x'.repeat(LIMIT - jsonbTextByteLength({ a: '' }) + 1) };
    expect(jsonbTextByteLength(overLimit)).toBe(LIMIT + 1);
    expect(chartDashboardDefinitionSizeIssue(overLimit)).toEqual({ path: '$', message: 'Definição maior que 128 KiB.' });
  });

  it('definição de dashboard válida logo abaixo, no limite e acima do limite', () => {
    const base = definition(64, 12);
    const pad = (target: number) => {
      const copy = JSON.parse(JSON.stringify(base)) as typeof base;
      let delta = target - jsonbTextByteLength(copy);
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
    expect(chartDashboardDefinitionSizeIssue(pad(LIMIT + 1))).toEqual({ path: '$', message: 'Definição maior que 128 KiB.' });
  });
});
