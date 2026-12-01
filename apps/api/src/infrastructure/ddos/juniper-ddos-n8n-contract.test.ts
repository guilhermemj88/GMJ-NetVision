/**
 * Contrato ponta a ponta com o n8n, sem rede externa: transporte e sender HTTP REAIS contra um servidor
 * falso em loopback, e o texto final montado pelo código do workflow PUBLICADO (docs/n8n).
 * Nenhuma mensagem real é enviada.
 */
import { readFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { N8nAlarmTransport } from '../alarms/n8n-alarm-transport';
import { createFetchWebhookSender } from '../media/n8n-media-transport';
import { notificationAlarm } from './juniper-ddos-messages';
import { InMemoryJuniperDdosMitigationStore, type JuniperDdosNotificationRecord } from './juniper-ddos-mitigation-store';
import { JuniperDdosNotificationDispatcher } from './juniper-ddos-notification-dispatcher';
import type { JuniperDdosTransition } from './juniper-ddos-mitigation-transitions';

const T0 = new Date('2026-12-01T13:00:00.000Z');
const T1 = new Date('2026-12-01T13:01:00.000Z');

function transition(kind: 'ENTRY' | 'RECOVERY', over: Partial<JuniperDdosTransition> = {}): JuniperDdosTransition {
  return {
    kind,
    cliente: 'CETRO',
    interfaces: ['ae0.3530'],
    modo: 'desviar',
    fromSituacao: kind === 'ENTRY' ? 'normal' : 'DESVIADO (mitigacao)',
    toSituacao: kind === 'ENTRY' ? 'DESVIADO (mitigacao)' : 'normal',
    reason: kind === 'ENTRY' ? null : 'NORMAL',
    previousObservedAt: T0,
    alarmId: null,
    startedAt: kind === 'ENTRY' ? null : T0,
    ...over,
  };
}

function record(kind: 'ENTRY' | 'RECOVERY', over: Partial<JuniperDdosTransition> = {}): JuniperDdosNotificationRecord {
  return {
    id: `n-${kind}`,
    eventId: `evt-${kind}`,
    kind,
    cliente: 'CETRO',
    status: 'PENDING',
    alarm: notificationAlarm({
      transition: transition(kind, over),
      observedAt: T1,
      traffic: null,
      deviceId: 'host-mx204',
      deviceLabel: 'BHE-VTA-MX204-BGP-01',
      severity: 'MAJOR',
      eventId: `evt-${kind}`,
      alarmId: null,
    }),
    attempts: 0,
    nextAttemptAt: T1,
    expiresAt: new Date(T1.getTime() + 3_600_000),
    lastAttemptAt: null,
    sentAt: null,
    httpStatus: null,
    error: null,
    resentBy: null,
    createdAt: T1,
  };
}

/** Executa o nó "Montar Mensagem Telegram" do workflow publicado. */
function renderTelegram(body: unknown): string {
  const file = resolve(__dirname, '../../../../../docs/n8n/PUBLICADO-9a48c712-sanitizado.json');
  const json = JSON.parse(readFileSync(file, 'utf8')) as { nodes: Array<{ name: string; parameters: { jsCode?: string } }> };
  const code = json.nodes.find((node) => node.name === 'Montar Mensagem Telegram')!.parameters.jsCode!;
  const run = new Function('$json', code) as (json: unknown) => Array<{ json: { telegramText: string } }>;
  return run({ body })[0]!.json.telegramText;
}

type Received = { body: Record<string, unknown>; token: string | undefined };
const closers: Array<() => void> = [];
afterEach(() => {
  for (const close of closers.splice(0)) close();
});

async function fakeN8n(handler: (response: ServerResponse, count: number) => void) {
  const received: Received[] = [];
  const server = createServer((request: IncomingMessage, response) => {
    let text = '';
    request.on('data', (chunk) => (text += chunk));
    request.on('end', () => {
      received.push({ body: JSON.parse(text), token: request.headers['x-netvision-token'] as string | undefined });
      handler(response, received.length);
    });
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  closers.push(() => {
    server.closeAllConnections();
    server.close();
  });
  return { received, server, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/netvision-alarmes` };
}

function setup(url: string | null, records: JuniperDdosNotificationRecord[]) {
  const store = new InMemoryJuniperDdosMitigationStore();
  store.notifications.push(...records);
  const logs: Array<{ ok: boolean; safeError: string | null; destination: string | null }> = [];
  const purposes: string[] = [];
  const transport = new N8nAlarmTransport({
    media: {
      resolveOutbound: async (purpose) => {
        purposes.push(purpose);
        return { integrationId: 'lab', enabled: url !== null, url, token: 'token-de-laboratorio' } as never;
      },
      recordOutboundAttempt: async () => undefined,
      recordOutboundDelivery: async (input) => {
        logs.push({ ok: input.ok, safeError: input.safeError, destination: input.destination });
      },
    },
    send: createFetchWebhookSender({ timeoutMs: 250 }),
  });
  let clock = T1.getTime();
  const dispatcher = new JuniperDdosNotificationDispatcher({
    store,
    transport,
    mediaEnabled: async () => true,
    now: () => new Date(clock),
  });
  return { store, dispatcher, logs, purposes, advance: (ms: number) => (clock += ms) };
}

describe('notificação Juniper × n8n (loopback)', () => {
  it('entrada e saída: um POST cada, canal NETWORK_ALARMS, e o texto final do Telegram no modelo pedido', async () => {
    const n8n = await fakeN8n((response) => response.writeHead(200).end('{"ok":true}'));
    const { store, dispatcher, purposes } = setup(n8n.url, [record('ENTRY'), record('RECOVERY')]);
    await dispatcher.run();
    await dispatcher.run();
    expect(store.notifications.map((n) => n.status)).toEqual(['SENT', 'SENT']);
    expect(n8n.received.map((r) => r.body.event)).toEqual(['OPENED', 'RESOLVED']);
    expect(new Set(purposes)).toEqual(new Set(['NETWORK_ALARMS']));

    const entry = renderTelegram(n8n.received[0]!.body);
    for (const text of [
      '🚨 <b>ALARME ABERTO</b>',
      '🖥️ <b>Equipamento:</b> BHE-VTA-MX204-BGP-01',
      '🔌 <b>Interface:</b> ae0.3530',
      '🚨 DDoS — Mitigação Juniper',
      'Cliente: CETRO',
      'Modo: desviar',
      'Situação: mitigado — DESVIADO (mitigacao)',
      'Detectado em: 01/12/2026, 10:01:00',
    ]) {
      expect(entry).toContain(text);
    }
    expect(entry).not.toContain('Valor atual');
    const exit = renderTelegram(n8n.received[1]!.body);
    expect(exit).toContain('✅ <b>ALARME RESOLVIDO</b>');
    expect(exit).toContain('✅ DDoS — Fim da mitigação Juniper');
    expect(exit).toContain('Situação: normal');
    expect(exit).toContain('🕒 01/12/2026, 10:01:00');
  });

  it('nome com caracteres de HTML é escapado pelo workflow (parse_mode HTML não quebra)', async () => {
    const n8n = await fakeN8n((response) => response.writeHead(200).end('{}'));
    const { dispatcher } = setup(n8n.url, [record('ENTRY', { cliente: 'A<b>&C' })]);
    await dispatcher.run();
    expect(renderTelegram(n8n.received[0]!.body)).toContain('Cliente: A&lt;b&gt;&amp;C');
  });

  it('HTTP 500 → nova tentativa no prazo → entregue uma vez', async () => {
    const n8n = await fakeN8n((response, count) => response.writeHead(count === 1 ? 500 : 200).end('{}'));
    const { store, dispatcher, advance } = setup(n8n.url, [record('ENTRY')]);
    await dispatcher.run();
    expect(store.notifications[0]).toMatchObject({ status: 'FAILED', httpStatus: 500, error: 'Webhook respondeu HTTP 500' });
    await dispatcher.run();
    expect(n8n.received).toHaveLength(1);
    advance(60_000);
    await dispatcher.run();
    await dispatcher.run();
    expect(store.notifications[0]!.status).toBe('SENT');
    expect(n8n.received).toHaveLength(2);
  });

  it('n8n recebeu mas não respondeu a tempo → UNCERTAIN e nenhum segundo POST automático', async () => {
    const n8n = await fakeN8n(() => undefined);
    const { store, dispatcher, advance } = setup(n8n.url, [record('ENTRY')]);
    await dispatcher.run();
    expect(store.notifications[0]!.status).toBe('UNCERTAIN');
    advance(3_600_000);
    await dispatcher.run();
    expect(n8n.received).toHaveLength(1);
  });

  it('n8n fora (conexão recusada) → FAILED com nova tentativa', async () => {
    const n8n = await fakeN8n((response) => response.end());
    n8n.server.close();
    const { store, dispatcher } = setup(n8n.url, [record('ENTRY')]);
    await dispatcher.run();
    expect(store.notifications[0]).toMatchObject({ status: 'FAILED', httpStatus: null });
  });

  it('canal não configurado → NO_CHANNEL, sem POST', async () => {
    const { store, dispatcher, logs } = setup(null, [record('ENTRY')]);
    await dispatcher.run();
    expect(store.notifications[0]!.status).toBe('NO_CHANNEL');
    expect(logs).toMatchObject([{ ok: false, safeError: 'Webhook não configurado' }]);
  });

  it('o token vai só no cabeçalho: nem no corpo, nem no resultado gravado, nem no log', async () => {
    const n8n = await fakeN8n((response) => response.writeHead(500).end('{}'));
    const { store, dispatcher, logs } = setup(n8n.url, [record('ENTRY')]);
    await dispatcher.run();
    expect(n8n.received[0]!.token).toBe('token-de-laboratorio');
    expect(JSON.stringify([n8n.received[0]!.body, store.notifications, logs])).not.toContain('token-de-laboratorio');
  });
});
