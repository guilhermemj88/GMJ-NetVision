/**
 * Piloto controlado do AION GRÁFICOS: lista de utilizadores autorizados (AION_CHARTS_ALLOWED_USERS).
 * Sem rede: provedor de laboratório.
 */
import { describe, expect, it } from 'vitest';
import type { HostRecord } from '@gmj/shared';
import { createChartAionSetup, type ChartAionSetupConfig } from './chart-aion-setup';
import { ChartAionService } from './infrastructure/chart-aion/chart-aion-service';
import { LabChartsProvider } from './infrastructure/chart-aion/lab-provider';
import { ChartQueryService } from './infrastructure/charts/chart-query-service';
import { DemoChartSource } from './infrastructure/charts/demo-chart-source';
import { makeHost, makeInterface } from './test-fixtures';

const HOSTS: HostRecord[] = [
  makeHost({ id: 'dev-agg', hostname: 'AGG-CENTRO-01', site: 'Centro', interfaces: [makeInterface({ id: 'if-up1', deviceId: 'dev-agg', name: '100GE1/0/1', ifIndex: 1, alias: 'UPLINK-PRIMARY', speedBps: 100e9 })] }),
];

function service(allowedUsers?: string[]) {
  const demo = new DemoChartSource(async () => HOSTS);
  const query = new ChartQueryService({ source: demo, inventory: demo, operator: 'IMPLANTAR', longHistoryEnabled: true, pppoeHistoryEnabled: false, pollIntervalSeconds: 60, opticalIntervalSeconds: 300 });
  return new ChartAionService({
    provider: new LabChartsProvider(),
    providerName: 'lab',
    inventory: demo,
    query,
    operator: 'IMPLANTAR',
    limits: { messagesPerMinute: 50 },
    ...(allowedUsers ? { allowedUsers } : {}),
  });
}

const ADMIN = { id: 'u-admin', role: 'ADMIN', username: 'admin' };
const VIEWER = { id: 'u-viewer', role: 'VIEWER', username: 'Engenharia' };
const DENIED = { code: 'AION_CHARTS_FORBIDDEN', status: 403 };

describe('AION GRÁFICOS — piloto controlado por utilizador', () => {
  it('com lista: só o autorizado vê o módulo ligado; os restantes ficam com o módulo desligado e sem acesso', async () => {
    const aion = service(['admin']);
    expect(aion.status(ADMIN)).toMatchObject({ enabled: true, provider: 'lab' });
    expect(aion.status(VIEWER)).toMatchObject({ enabled: false, provider: 'disabled', model: null });
    expect(aion.status(VIEWER).reason).toContain('restrito');
    expect(aion.status(VIEWER).governance).toBeUndefined();
    await expect(aion.createConversation(VIEWER)).rejects.toMatchObject(DENIED);
    expect(() => aion.listConversations(VIEWER)).toThrow();
    expect(() => aion.getConversation(VIEWER, 'x')).toThrow();
    expect(() => aion.deleteConversation(VIEWER, 'x')).toThrow();
    expect(() => aion.deleteAllConversations(VIEWER)).toThrow();
    await expect(aion.sendMessage(VIEWER, 'x', { text: 'olá' })).rejects.toMatchObject(DENIED);
  });

  it('o utilizador autorizado cria conversa; a comparação ignora maiúsculas', async () => {
    const aion = service(['admin']);
    const conversation = await aion.createConversation(ADMIN);
    expect(conversation.id).toBeTruthy();
    expect(aion.status({ ...ADMIN, username: 'ADMIN' }).enabled).toBe(true);
  });

  it('sem username: recusado com AION_CHARTS_FORBIDDEN (403)', async () => {
    const aion = service(['admin']);
    await expect(aion.createConversation({ id: 'u-2', role: 'ADMIN' })).rejects.toMatchObject(DENIED);
  });

  it('sem lista (laboratório/compatibilidade): todos os papéis válidos mantêm o comportamento anterior', async () => {
    const aion = service();
    expect(aion.status(VIEWER)).toMatchObject({ enabled: true, provider: 'lab' });
    await expect(aion.createConversation(VIEWER)).resolves.toMatchObject({ id: expect.any(String) });
  });

  it('provedor pago exige AION_CHARTS_ALLOWED_USERS no setup; a lista é normalizada', () => {
    const full: ChartAionSetupConfig = {
      DEMO_MODE: false,
      AION_CHARTS_PROVIDER: 'opencode-go',
      AION_CHARTS_ALLOW_PAID_AI: true,
      AION_CHARTS_OPENCODE_USE_AUTHORIZED: true,
      AION_CHARTS_OPENCODE_MODEL: 'deepseek-v4.1-flash',
      AION_CHARTS_OPENCODE_API_KEY_FILE: '/etc/netvision/aion-charts/opencode-go.key',
      AION_CHARTS_PRICE_IN: 0.3,
      AION_CHARTS_PRICE_OUT: 1.2,
      AION_CHARTS_DATA_DIR: '/var/lib/netvision/aion-charts',
      AION_CHARTS_PILOT_BUDGET_USD: 5,
      AION_CHARTS_MAX_COST_USD_PER_DAY: 1,
    };
    const missing = createChartAionSetup({ ...full, AION_CHARTS_ALLOWED_USERS: [] });
    expect(missing.provider).toBeNull();
    expect(missing.disabledReason).toContain('AION_CHARTS_ALLOWED_USERS');
    const governor = () => ({ close: () => undefined }) as never;
    const configured = createChartAionSetup({ ...full, AION_CHARTS_ALLOWED_USERS: ['Admin', ' admin ', ''] }, { readKey: async () => 'oc_sk_teste_nao_real_0123456789abcdef', governor });
    expect(configured.providerName).toBe('opencode-go');
    expect(configured.disabledReason).toBeNull();
    expect(configured.allowedUsers).toEqual(['admin']);
  });
});
