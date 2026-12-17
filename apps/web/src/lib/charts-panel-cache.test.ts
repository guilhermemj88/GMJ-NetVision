import { describe, expect, it } from 'vitest';
import { CHART_PANEL_CACHE, chartPanelQueriesSignature, chartPanelQueryKey, chartPanelStaleMs, chartsCacheScope } from './charts-panel-cache';

const queries = [{ refId: 'A', metric: 'interface.traffic.rx_bps', target: { interfaceId: 'if1' }, reducer: 'avg' }];

describe('cache das consultas de painel — chave, validade e âmbito', () => {
  it('validade: intervalo de atualização automática do dashboard ou o padrão de 60 s', () => {
    expect(chartPanelStaleMs(null)).toBe(CHART_PANEL_CACHE.defaultStaleMs);
    expect(CHART_PANEL_CACHE.defaultStaleMs).toBe(60_000);
    expect(chartPanelStaleMs(30_000)).toBe(30_000);
    expect(chartPanelStaleMs(300_000)).toBe(300_000);
    expect(CHART_PANEL_CACHE.gcMs).toBe(300_000);
  });

  it('chave depende só dos parâmetros e do âmbito (dois painéis iguais partilham a entrada)', () => {
    const base = { scope: 'u1:ADMIN', timeFrom: 'now-1h', timeTo: 'now', maxDataPoints: 480, tzOffsetMinutes: -180, queries };
    expect(chartPanelQueryKey(base)).toEqual(chartPanelQueryKey({ ...base, queries: [{ ...queries[0]! }] }));
    expect(chartPanelQueryKey(base)).not.toEqual(chartPanelQueryKey({ ...base, timeFrom: 'now-24h' }));
    expect(chartPanelQueryKey(base)).not.toEqual(chartPanelQueryKey({ ...base, maxDataPoints: 120 }));
    expect(chartPanelQueryKey(base)).not.toEqual(chartPanelQueryKey({ ...base, tzOffsetMinutes: 0 }));
    expect(chartPanelQueryKey(base)).not.toEqual(chartPanelQueryKey({ ...base, scope: 'u2:VIEWER' }));
    expect(chartPanelQueryKey(base)).not.toEqual(chartPanelQueryKey({ ...base, queries: [{ ...queries[0]!, target: { interfaceId: 'if2' } }] }));
    expect(chartPanelQueryKey(base)).not.toEqual(chartPanelQueryKey({ ...base, queries: [{ ...queries[0]!, metric: 'interface.traffic.tx_bps' }] }));
    expect(chartPanelQueryKey(base)).not.toEqual(chartPanelQueryKey({ ...base, queries: [{ ...queries[0]!, refId: 'B' }] }));
    expect(chartPanelQueryKey(base)[1]).toBe('panel');
  });

  it('assinatura das consultas: ordem preservada e alvo literal/variável distinguidos', () => {
    const two = [{ refId: 'RX', metric: 'interface.traffic.rx_bps', target: { interfaceId: '$interface' } }, { refId: 'TX', metric: 'interface.traffic.tx_bps', target: { interfaceId: '$interface' } }];
    expect(chartPanelQueriesSignature(two)).toBe('RX:interface.traffic.rx_bps:interfaceId=$interface:|TX:interface.traffic.tx_bps:interfaceId=$interface:');
    expect(chartPanelQueriesSignature([...two].reverse())).not.toBe(chartPanelQueriesSignature(two));
    expect(chartPanelQueriesSignature([{ ...two[0]!, target: { interfaceId: 'if1' } }])).not.toBe(chartPanelQueriesSignature([two[0]!]));
  });

  it('âmbito do cache: utilizador + papel; sem sessão fica «anon»', () => {
    expect(chartsCacheScope({ id: 'u1', role: 'ADMIN' })).toBe('u1:ADMIN');
    expect(chartsCacheScope({ id: 'u1', role: 'VIEWER' })).toBe('u1:VIEWER');
    expect(chartsCacheScope(null)).toBe('anon:');
    expect(chartsCacheScope(undefined)).toBe('anon:');
    expect(chartsCacheScope({ id: 'u2', role: 'ADMIN' })).not.toBe(chartsCacheScope({ id: 'u1', role: 'ADMIN' }));
  });
});
