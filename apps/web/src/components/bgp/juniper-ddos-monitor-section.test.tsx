// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { JuniperDdosMitigationEventDto, JuniperDdosMonitorStatusDto } from '@gmj/shared';
import { JuniperDdosMonitorSection } from './juniper-ddos-monitor-section';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const api = vi.hoisted(() => ({ getJuniperDdosMonitor: vi.fn() }));
vi.mock('@/lib/juniper-ddos-liberar-api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/juniper-ddos-liberar-api')>()),
  ...api,
}));

const D = 'DESVIADO (mitigacao)';

function event(over: Partial<JuniperDdosMitigationEventDto>): JuniperDdosMitigationEventDto {
  return {
    id: 'e',
    kind: 'ENTRY',
    cliente: 'CETRO',
    interfaces: ['ae0.3530'],
    fromSituacao: 'normal',
    toSituacao: D,
    reason: null,
    observedAt: '2026-11-25T13:00:30.000Z',
    previousObservedAt: '2026-11-25T13:00:00.000Z',
    snmpInterfaceName: 'ae0.3530',
    rxBps: 39_590,
    txBps: 68_961_749,
    sampleAt: '2026-11-25T12:58:00.000Z',
    alarmId: 'a1',
    alertStatus: 'ALARM_OPENED',
    ...over,
  };
}

function status(over: Partial<JuniperDdosMonitorStatusDto> = {}): JuniperDdosMonitorStatusDto {
  return {
    state: 'OK',
    enabled: true,
    intervalSeconds: 30,
    mediaEnabled: true,
    baselineAt: '2026-11-25T12:00:00.000Z',
    lastValidCollectionAt: '2026-11-25T13:00:30.000Z',
    unavailableSince: null,
    lastFailureCode: null,
    consecutiveFailures: 0,
    skippedCycles: 0,
    divertedClients: ['CETRO'],
    recentEvents: [
      event({ id: 'e3', kind: 'RECOVERY', cliente: 'ORFAO', interfaces: ['-'], fromSituacao: D, toSituacao: null, reason: 'NOT_LISTED', rxBps: null, txBps: null, alertStatus: 'NO_OPEN_ALARM' }),
      event({ id: 'e2' }),
      event({ id: 'e1', kind: 'BASELINE', cliente: '', interfaces: [], fromSituacao: null, toSituacao: null, alarmId: null, alertStatus: 'NONE' }),
    ],
    ...over,
  };
}

let root: Root;
let el: HTMLDivElement;
afterEach(async () => {
  if (root) await act(async () => root.unmount());
  el?.remove();
  vi.clearAllMocks();
});

async function render(value: JuniperDdosMonitorStatusDto | Error) {
  if (value instanceof Error) api.getJuniperDdosMonitor.mockRejectedValue(value);
  else api.getJuniperDdosMonitor.mockResolvedValue(value);
  el = document.createElement('div');
  document.body.append(el);
  root = createRoot(el);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await act(async () =>
    root.render(
      <QueryClientProvider client={client}>
        <JuniperDdosMonitorSection />
      </QueryClientProvider>,
    ),
  );
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

describe('Alertas automáticos do MX204', () => {
  it('monitorando: intervalo, canais, baseline, clientes em mitigação e eventos com tráfego e alerta', async () => {
    await render(status());
    const text = el.textContent ?? '';
    expect(el.querySelector('[data-testid="juniper-liberar-monitor-state"]')?.textContent).toBe('MONITORANDO');
    expect(text).toContain('Consulta automática a cada 30 s');
    expect(text).toContain('Central de Alertas e no Telegram');
    expect(text).toContain('Em mitigação agora: CETRO');
    const items = [...el.querySelectorAll('li')].map((li) => li.textContent ?? '');
    expect(items[0]).toContain('ORFAO: RECUPERAÇÃO (DESVIADO (mitigacao) → deixou de ser listado)');
    expect(items[0]).toContain('sem tráfego SNMP');
    expect(items[1]).toContain('CETRO: ENTRADA em mitigação (normal → DESVIADO (mitigacao))');
    expect(items[1]).toContain('RX 0,04 Mbps / TX 68,96 Mbps');
    expect(items[1]).toContain('alarme aberto na Central');
    expect(items[2]).toContain('Baseline registrado (primeira coleta válida, sem alertas)');
    expect(el.querySelectorAll('button, input, select, textarea')).toHaveLength(0);
  });

  it('coleta indisponível: alerta visível, código traduzido e aviso de que não há recuperação presumida', async () => {
    await render(status({ state: 'COLLECTION_UNAVAILABLE', unavailableSince: '2026-11-25T13:01:00.000Z', lastFailureCode: 'SCRIPT_CHANGED', consecutiveFailures: 3 }));
    expect(el.querySelector('[data-testid="juniper-liberar-monitor-state"]')?.textContent).toBe('COLETA INDISPONÍVEL');
    const alert = el.querySelector('[role="alert"]')?.textContent ?? '';
    expect(alert).toContain('script diferente da versão revisada');
    expect(alert).toContain('3 falha(s) seguida(s)');
    expect(alert).toContain('nenhuma recuperação é presumida');
  });

  it('desligado e sem Telegram: diz isso claramente', async () => {
    await render(status({ state: 'DISABLED', enabled: false, mediaEnabled: false, divertedClients: [], recentEvents: [] }));
    const text = el.textContent ?? '';
    expect(el.querySelector('[data-testid="juniper-liberar-monitor-state"]')?.textContent).toBe('DESLIGADO');
    expect(text).toContain('Consulta automática desligada');
    expect(text).toContain('(Telegram desligado)');
    expect(text).toContain('Nenhum evento registrado.');
    expect(text).toContain('Em mitigação agora: nenhum cliente');
  });

  it('sem interface SNMP: o evento diz que o alarme não foi criado', async () => {
    await render(status({ recentEvents: [event({ id: 'x', cliente: 'ORFAO', interfaces: ['-'], alarmId: null, alertStatus: 'NO_ALARM_ANCHOR', rxBps: null, txBps: null })] }));
    expect(el.textContent).toContain('sem interface SNMP — alarme não criado');
  });

  it('API do monitor fora: aviso sem quebrar o painel', async () => {
    await render(new Error('API 502'));
    expect(el.textContent).toContain('Estado do monitor indisponível');
  });
});
