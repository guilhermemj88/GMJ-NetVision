// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { JuniperDdosMitigationEventDto, JuniperDdosMonitorStatusDto, JuniperDdosNotificationDto } from '@gmj/shared';
import { JuniperDdosMonitorSection } from './juniper-ddos-monitor-section';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const api = vi.hoisted(() => ({
  getJuniperDdosMonitor: vi.fn(),
  getJuniperDdosEvents: vi.fn(),
  setJuniperDdosControl: vi.fn(),
  resendJuniperDdosNotification: vi.fn(),
}));
const auth = vi.hoisted(() => ({ role: 'OPERATOR' as string }));
vi.mock('@/app/providers', () => ({ useAuth: () => ({ user: { role: auth.role } }) }));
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
    modo: 'desviar',
    detail: null,
    actor: null,
    notification: null,
    ...over,
  };
}

function status(over: Partial<JuniperDdosMonitorStatusDto> = {}): JuniperDdosMonitorStatusDto {
  return {
    state: 'OK',
    enabled: true,
    permitted: { monitor: true, media: true },
    centralEnabled: true,
    control: { monitorEnabled: true, mediaEnabled: true, updatedAt: null, updatedBy: null },
    intervalSeconds: 30,
    mediaEnabled: true,
    baselineAt: '2026-11-25T12:00:00.000Z',
    lastValidCollectionAt: '2026-11-25T13:00:30.000Z',
    unavailableSince: null,
    lastFailureCode: null,
    consecutiveFailures: 0,
    skippedCycles: 0,
    divertedClients: ['CETRO'],
    clients: [
      { cliente: 'CETRO', interfaces: ['ae0.3530'], modo: 'desviar', situacao: D, diverted: true, lastSeenAt: '2026-11-25T13:00:30.000Z', changedAt: '2026-11-25T13:00:30.000Z', startKnown: true },
      { cliente: 'TITAMNET', interfaces: ['ae0.3505'], modo: 'observar', situacao: 'normal', diverted: false, lastSeenAt: '2026-11-25T13:00:30.000Z', changedAt: '2026-11-25T12:00:00.000Z', startKnown: false },
    ],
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
  auth.role = 'OPERATOR';
  vi.clearAllMocks();
  if (root) await act(async () => root.unmount());
  el?.remove();
  vi.clearAllMocks();
});

function notification(over: Partial<JuniperDdosNotificationDto> = {}): JuniperDdosNotificationDto {
  return {
    id: 'n1', eventId: 'e2', kind: 'ENTRY', cliente: 'CETRO', status: 'SENT', attempts: 1, createdAt: '2026-11-25T13:00:30.000Z',
    lastAttemptAt: '2026-11-25T13:00:31.000Z', nextAttemptAt: null, sentAt: '2026-11-25T13:00:31.000Z', httpStatus: 200, error: null, resentBy: null,
    ...over,
  };
}

const button = (label: string) => [...el.querySelectorAll('button')].find((b) => b.textContent === label) as HTMLButtonElement | undefined;
async function click(label: string) {
  await act(async () => {
    button(label)!.click();
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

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
    expect(text).toContain('Telegram ligado (canal de alarmes de rede) · alarmes na Central de Alertas');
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
    expect(text).toContain('Telegram desligado');
    expect(text).toContain('Nenhum evento registrado.');
    expect(text).toContain('Em mitigação agora: nenhum cliente');
  });

  it('Central desligada: diz isso, e o evento não promete alarme', async () => {
    await render(status({ centralEnabled: false, recentEvents: [event({ alarmId: null, alertStatus: 'CENTRAL_OFF' })] }));
    expect(el.textContent).toContain('sem alarmes na Central de Alertas');
    expect(el.textContent).toContain('fora da Central');
  });

  it('sem interface SNMP: o evento diz que o alarme não foi criado', async () => {
    await render(status({ recentEvents: [event({ id: 'x', cliente: 'ORFAO', interfaces: ['-'], alarmId: null, alertStatus: 'NO_ALARM_ANCHOR', rxBps: null, txBps: null })] }));
    expect(el.textContent).toContain('sem interface SNMP — alarme não criado');
  });

  it('clientes monitorados: ativos primeiro; início desconhecido nunca vira horário', async () => {
    const base = status();
    await render(status({ clients: [base.clients[1]!, { ...base.clients[0]!, startKnown: false }] }));
    const rows = [...el.querySelectorAll('table[aria-label="Clientes monitorados"] tbody tr')].map((tr) => tr.textContent ?? '');
    expect(rows[0]).toContain('CETRO');
    expect(rows[0]).toContain('início desconhecido');
    expect(rows[1]).toContain('TITAMNET');
    expect(el.textContent).toContain('clientes monitorados: 2');
  });

  it.each([
    ['SENT', 'Telegram: enviada em'],
    ['FAILED', 'Telegram: falhou, nova tentativa automática'],
    ['UNCERTAIN', 'Telegram: resultado incerto (não repetida sozinha)'],
    ['NO_CHANNEL', 'Telegram: canal não configurado'],
    ['MEDIA_OFF', 'Telegram: não enviada (Telegram desligado)'],
    ['EXPIRED', 'Telegram: não entregue no prazo'],
  ] as const)('resultado da notificação %s aparece no histórico', async (state, text) => {
    await render(status({ recentEvents: [event({ notification: notification({ status: state }) })] }));
    expect(el.textContent).toContain(text);
  });

  it('falha de coleta e chaves aparecem no histórico, sem dados de cliente', async () => {
    const sys = { cliente: '', interfaces: [], modo: null, alarmId: null, alertStatus: 'NONE' as const, rxBps: null, txBps: null };
    await render(
      status({
        recentEvents: [
          event({ ...sys, id: 's1', kind: 'COLLECTION_RESTORED' }),
          event({ ...sys, id: 's2', kind: 'COLLECTION_UNAVAILABLE', detail: 'OUTPUT_INCOMPLETE' }),
          event({ ...sys, id: 's3', kind: 'MONITOR_ON', actor: 'maria' }),
        ],
      }),
    );
    const items = [...el.querySelectorAll('li')].map((li) => li.textContent ?? '');
    expect(items[0]).toContain('Coleta restabelecida');
    expect(items[1]).toContain('Coleta indisponível (saída cortada); estados preservados');
    expect(items[2]).toContain('Monitor ligado por maria');
    expect(items.join()).not.toContain('sem tráfego SNMP');
  });

  describe('chaves e reenvio (ADMIN)', () => {
    it('OPERATOR não vê chave nem reenvio', async () => {
      await render(status({ recentEvents: [event({ notification: notification({ status: 'UNCERTAIN' }) })] }));
      expect(el.querySelectorAll('button')).toHaveLength(0);
    });

    it('ligar o monitor exige dois cliques e altera só o monitor', async () => {
      auth.role = 'ADMIN';
      api.setJuniperDdosControl.mockResolvedValue(status());
      await render(status({ state: 'DISABLED', enabled: false, mediaEnabled: false, control: { monitorEnabled: false, mediaEnabled: false, updatedAt: null, updatedBy: null } }));
      await click('Ligar monitor');
      expect(api.setJuniperDdosControl).not.toHaveBeenCalled();
      await click('Confirmar');
      expect(api.setJuniperDdosControl.mock.calls).toEqual([[{ monitorEnabled: true }]]);
    });

    it('cancelar não altera nada', async () => {
      auth.role = 'ADMIN';
      await render(status());
      await click('Desligar Telegram');
      await click('Cancelar');
      expect(api.setJuniperDdosControl).not.toHaveBeenCalled();
    });

    it('não permitido pelo servidor: botões de ligar desabilitados', async () => {
      auth.role = 'ADMIN';
      await render(status({ permitted: { monitor: false, media: false }, control: { monitorEnabled: false, mediaEnabled: false, updatedAt: null, updatedBy: null } }));
      expect(button('Ligar monitor')!.disabled).toBe(true);
      expect(button('Ligar Telegram')!.disabled).toBe(true);
    });

    it('reenvio só para o que não foi entregue, com aviso quando o resultado é incerto', async () => {
      auth.role = 'ADMIN';
      api.resendJuniperDdosNotification.mockResolvedValue(notification());
      await render(status({ recentEvents: [event({ id: 'a', notification: notification({ id: 'n-ok' }) }), event({ id: 'b', notification: notification({ id: 'n-inc', status: 'UNCERTAIN' }) })] }));
      expect([...el.querySelectorAll('button')].filter((b) => b.textContent === 'Reenviar')).toHaveLength(1);
      await click('Reenviar');
      expect(el.textContent).toContain('A mensagem pode já ter chegado');
      await click('Confirmar');
      expect(api.resendJuniperDdosNotification.mock.calls).toEqual([['n-inc']]);
    });

    it('Telegram desligado: sem botão de reenvio', async () => {
      auth.role = 'ADMIN';
      await render(status({ mediaEnabled: false, recentEvents: [event({ notification: notification({ status: 'FAILED' }) })] }));
      expect(button('Reenviar')).toBeUndefined();
    });
  });

  it('API do monitor fora: aviso sem quebrar o painel', async () => {
    await render(new Error('API 502'));
    expect(el.textContent).toContain('Estado do monitor indisponível');
  });
});
