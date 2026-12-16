import { describe, expect, it } from 'vitest';
import { validateChartDashboard } from './chart-dashboard';
import type { ChartDashboardDefinition } from './chart-dashboard';
import {
  alignVirtualBucketStart,
  chooseVirtualCadenceSeconds,
  computeVirtualTrafficBuckets,
  convertPanelAggregatesToVirtual,
  memberAlignmentToleranceMs,
  observedCadenceSeconds,
  suggestVirtualInterfaceName,
  virtualMembersKey,
  virtualProviderPriority,
  type VirtualInterfaceMemberSample,
} from './virtual-interfaces';

const T0 = Date.parse('2026-12-16T12:00:00Z');
const MIN = 60_000;

function sample(interfaceId: string, offsetMs: number, rx: number, tx: number): VirtualInterfaceMemberSample {
  return { interfaceId, timestamp: T0 + offsetMs, rxBps: rx, txBps: tx };
}

describe('interfaces virtuais — cadência e alinhamento', () => {
  it('cadência automática usa a cadência efetiva mais lenta dos membros e nunca a mais rápida', () => {
    expect(chooseVirtualCadenceSeconds([60, 300], 60)).toBe(300);
    expect(chooseVirtualCadenceSeconds([null, 60], 60)).toBe(60);
    expect(chooseVirtualCadenceSeconds([], 60)).toBe(60);
    expect(chooseVirtualCadenceSeconds([1], 60)).toBe(15);
    expect(chooseVirtualCadenceSeconds([10_000], 60)).toBe(3_600);
  });

  it('detecta cadência efetiva pela mediana dos intervalos válidos', () => {
    expect(observedCadenceSeconds([])).toBeNull();
    expect(observedCadenceSeconds([T0])).toBeNull();
    expect(observedCadenceSeconds([T0, T0 + 60_000, T0 + 120_000, T0 + 180_000])).toBe(60);
    expect(observedCadenceSeconds([T0, T0 + 300_000, T0 + 600_000])).toBe(300);
    // Jitter de amostras não inventa cadência sub-segundo.
    expect(observedCadenceSeconds([T0, T0 + 59_700, T0 + 120_400])).toBe(60);
  });

  it('tolerância é justificada pela cadência real e limitada a 15 minutos', () => {
    expect(memberAlignmentToleranceMs(60)).toBe(60_000);
    expect(memberAlignmentToleranceMs(60, 300)).toBe(300_000);
    expect(memberAlignmentToleranceMs(60, 3600)).toBe(15 * MIN);
  });
});

describe('interfaces virtuais — soma de RX/TX', () => {
  it('soma membros alinhados no mesmo bucket; zero coletado é válido e ausência não é zero', () => {
    const result = computeVirtualTrafficBuckets({
      members: ['a', 'b'],
      cadenceSeconds: 60,
      fromMs: T0,
      toMs: T0 + 3 * MIN,
      samples: [
        sample('a', 0, 100, 10),
        sample('b', 0, 50, 5),
        sample('a', 60_000, 0, 0),
        sample('b', 60_000, 0, 20),
        sample('a', 120_000, 300, 30),
        // b não tem amostra no terceiro bucket nem anterior dentro da tolerância (o bucket 2 tem b, mas
        // a última amostra de b é anterior ao bucket 3 por 60 s; com tolerância de 60 s ainda é aceita).
      ],
    });
    expect(result.noDataMembers).toBe(0);
    expect(result.buckets.map((bucket) => [bucket.bucketStart, bucket.rxBps, bucket.txBps, bucket.quality, bucket.alignedMembers])).toEqual([
      [T0, 150, 15, 'COMPLETE', 0],
      [T0 + MIN, 0, 20, 'COMPLETE', 0],
      [T0 + 2 * MIN, 300, 50, 'ALIGNED', 1],
    ]);
    expect(result.incompleteBucketCount).toBe(0);
  });

  it('não gera bucket parcial nem zero quando falta membro; amostra antiga além da tolerância é lacuna', () => {
    const result = computeVirtualTrafficBuckets({
      members: ['a', 'b'],
      cadenceSeconds: 60,
      fromMs: T0,
      toMs: T0 + 4 * MIN,
      samples: [
        sample('a', 0, 100, 10),
        sample('b', 0, 50, 5),
        sample('a', 60_000, 100, 10),
        sample('a', 180_000, 100, 10),
        sample('b', 180_000, 50, 5),
      ],
    });
    // No bucket seguinte à última amostra de b (60 s), o alinhamento pela última amostra válida ainda é aceite
    // (tolerância = cadência real). No bucket de 120 s b já está além da tolerância: lacuna, nunca zero.
    expect(result.buckets.map((bucket) => bucket.bucketStart)).toEqual([T0, T0 + MIN, T0 + 3 * MIN]);
    expect(result.buckets[1]).toMatchObject({ quality: 'ALIGNED', alignedMembers: 1 });
    expect(result.incompleteBuckets.map((bucket) => [bucket.bucketStart, bucket.membersPresent, bucket.missingMembers])).toEqual([
      [T0 + 2 * MIN, 1, ['b']],
    ]);
    expect(result.emptyBucketCount).toBe(0);
    expect(result.buckets.every((bucket) => bucket.rxBps === 150)).toBe(true);
  });

  it('membro sem nenhuma amostra nunca é somado como zero', () => {
    const result = computeVirtualTrafficBuckets({
      members: ['a', 'b'],
      cadenceSeconds: 60,
      fromMs: T0,
      toMs: T0 + 2 * MIN,
      samples: [sample('a', 0, 100, 10), sample('a', 60_000, 100, 10)],
    });
    expect(result.buckets).toEqual([]);
    expect(result.noDataMembers).toBe(1);
    expect(result.emptyBucketCount).toBe(0);
    expect(result.incompleteBucketCount).toBe(2);
  });

  it('usa média das amostras do bucket e aceita alinhamento explícito com a última amostra válida', () => {
    const result = computeVirtualTrafficBuckets({
      members: ['a', 'b'],
      cadenceSeconds: 60,
      fromMs: T0,
      toMs: T0 + 2 * MIN,
      samples: [
        sample('a', 10_000, 100, 10),
        sample('a', 40_000, 300, 30),
        sample('b', 20_000, 50, 5),
        sample('a', 60_000, 200, 20),
      ],
    });
    expect(result.buckets[0]).toMatchObject({ bucketStart: T0, rxBps: 250, txBps: 25, quality: 'COMPLETE', alignedMembers: 0 });
    expect(result.buckets[1]).toMatchObject({ bucketStart: T0 + MIN, rxBps: 250, txBps: 25, quality: 'ALIGNED', alignedMembers: 1 });
  });

  it('alinha o início do bucket para baixo e só considera buckets completos até toMs', () => {
    expect(alignVirtualBucketStart(T0 + 17_000, 60)).toBe(T0);
    const result = computeVirtualTrafficBuckets({
      members: ['a'],
      cadenceSeconds: 60,
      fromMs: T0 + 30_000,
      toMs: T0 + 90_000,
      samples: [sample('a', 40_000, 1, 2), sample('a', 100_000, 1, 2)],
    });
    expect(result.buckets.map((bucket) => bucket.bucketStart)).toEqual([T0]);
  });
});

describe('interfaces virtuais — candidatos e conversão', () => {
  it('identifica provedores prioritários e gera nome estável', () => {
    expect(virtualProviderPriority('Tráfego agregado · TUDDO')).toEqual({ priority: 'PRIORITY', provider: 'TUDDO' });
    expect(virtualProviderPriority('LS OCA-NETFLIX-02 - DOWNLOAD')).toEqual({ priority: 'PRIORITY', provider: 'NETFLIX' });
    expect(virtualProviderPriority('CIRION / LEVEL3')).toEqual({ priority: 'PRIORITY', provider: 'CIRION' });
    expect(virtualProviderPriority('Soma qualquer')).toEqual({ priority: 'STANDARD', provider: null });
    expect(suggestVirtualInterfaceName({ provider: 'SEABORN', panelTitles: [], legends: [], memberIds: ['a', 'b'] })).toBe('SEABORN-TOTAL');
    expect(suggestVirtualInterfaceName({ provider: null, panelTitles: ['Tráfego agregado · PNI META'], legends: [], memberIds: ['a'] })).toBe('PNI-META-TOTAL');
  });

  it('chave de membros é estável sem depender da ordem e remove duplicados', () => {
    expect(virtualMembersKey(['b', 'a', 'a'])).toBe(virtualMembersKey(['a', 'b']));
    expect(virtualMembersKey(['a'])).not.toBe(virtualMembersKey(['b']));
  });

  it('converte apenas as agregações do candidato preservando configurações do painel', () => {
    const definition: ChartDashboardDefinition = {
      schemaVersion: 2,
      uid: 'conv',
      title: 'Conversão',
      time: { from: 'now-24h', to: 'now' },
      refresh: '1m',
      variables: [],
      panels: [
        {
          id: 'p1',
          type: 'timeseries',
          title: 'SEABORN agregado',
          description: 'descrição preservada',
          gridPos: { x: 4, y: 2, w: 12, h: 8 },
          time: { from: 'now-6h', to: 'now' },
          refresh: '5m',
          fieldConfig: { unit: 'Gbps', min: 0, series: [{ refId: 'agg_rx', color: '#112233', lineWidth: 2 }] },
          queries: [{ refId: 'q', metric: 'interface.traffic.rx_bps', target: { interfaceId: 'x' }, legend: 'Outro' }],
          aggregates: [
            { refId: 'agg_rx', operation: 'sum', metric: 'interface.traffic.rx_bps', sources: [{ interfaceId: 'b' }, { interfaceId: 'a' }], reducer: 'avg', legend: 'SEABORN · RX' },
            { refId: 'agg_tx', operation: 'sum', metric: 'interface.traffic.tx_bps', sources: [{ interfaceId: 'a' }, { interfaceId: 'b' }], reducer: 'avg', legend: 'SEABORN · TX' },
            { refId: 'outro', operation: 'sum', metric: 'interface.traffic.rx_bps', sources: [{ interfaceId: 'c' }] },
          ],
        },
      ],
    };
    const converted = convertPanelAggregatesToVirtual(definition.panels[0]!, 'vif1', virtualMembersKey(['a', 'b']));
    expect(converted.converted).toBe(2);
    expect(converted.panel.title).toBe('SEABORN agregado');
    expect(converted.panel.description).toBe('descrição preservada');
    expect(converted.panel.gridPos).toEqual({ x: 4, y: 2, w: 12, h: 8 });
    expect(converted.panel.time).toEqual({ from: 'now-6h', to: 'now' });
    expect(converted.panel.refresh).toBe('5m');
    expect(converted.panel.fieldConfig).toEqual(definition.panels[0]!.fieldConfig);
    expect(converted.panel.queries).toEqual([
      { refId: 'q', metric: 'interface.traffic.rx_bps', target: { interfaceId: 'x' }, legend: 'Outro' },
      { refId: 'agg_rx', metric: 'virtual_interface.traffic.rx_bps', target: { virtualInterfaceId: 'vif1' }, reducer: 'avg', legend: 'SEABORN · RX' },
      { refId: 'agg_tx', metric: 'virtual_interface.traffic.tx_bps', target: { virtualInterfaceId: 'vif1' }, reducer: 'avg', legend: 'SEABORN · TX' },
    ]);
    expect(converted.panel.aggregates?.map((item) => item.refId)).toEqual(['outro']);
    const dashboard = { ...definition, panels: [converted.panel] };
    const validation = validateChartDashboard(dashboard, { nowMs: T0 });
    expect(validation.ok).toBe(true);
  });

  it('métrica virtual exige alvo virtualInterfaceId literal e não aceita variável', () => {
    const base: ChartDashboardDefinition = {
      schemaVersion: 2,
      uid: 'vif-validation',
      title: 'Virtual',
      time: { from: 'now-24h', to: 'now' },
      refresh: null,
      variables: [],
      panels: [
        {
          id: 'p1',
          type: 'timeseries',
          title: 'Virtual',
          gridPos: { x: 0, y: 0, w: 12, h: 8 },
          queries: [{ refId: 'A', metric: 'virtual_interface.traffic.rx_bps', target: { virtualInterfaceId: 'vif1' } }],
        },
      ],
    };
    expect(validateChartDashboard(base, { nowMs: T0 }).ok).toBe(true);
    const wrongTarget = { ...base, panels: [{ ...base.panels[0]!, queries: [{ refId: 'A', metric: 'virtual_interface.traffic.rx_bps' as const, target: { interfaceId: 'if1' } }] }] };
    expect(validateChartDashboard(wrongTarget, { nowMs: T0 }).ok).toBe(false);
    const variable = { ...base, panels: [{ ...base.panels[0]!, queries: [{ refId: 'A', metric: 'virtual_interface.traffic.rx_bps' as const, target: { virtualInterfaceId: '$interface' } }] }] };
    expect(validateChartDashboard(variable, { nowMs: T0 }).ok).toBe(false);
  });
});
