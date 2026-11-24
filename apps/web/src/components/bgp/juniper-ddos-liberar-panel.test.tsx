// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { JuniperDdosLiberarStatusDto } from '@gmj/shared';
import { JuniperDdosLiberarPanel } from './juniper-ddos-liberar-panel';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const api = vi.hoisted(() => ({
  getJuniperDdosLiberarStatus: vi.fn(),
  refreshJuniperDdosLiberar: vi.fn(),
}));
vi.mock('@/lib/juniper-ddos-liberar-api', () => api);
const auth = vi.hoisted(() => ({ useAuth: vi.fn(() => ({ user: { role: 'OPERATOR' } })) }));
vi.mock('@/app/providers', () => auth);

// Saída informada pelo operador (formato com pipes).
const RAW = [
  'CLIENTE | INTERFACE | MODO | SITUACAO',
  'CETRO | ae0.3530 | desviar | normal',
  'SUPERNET | ae0.3078 | desviar | normal',
  'TITAMNET | ae0.3505 | observar | normal',
  '',
].join('\n');
const ROWS = [
  { cliente: 'CETRO', interface: 'ae0.3530', modo: 'desviar', situacao: 'normal' },
  { cliente: 'SUPERNET', interface: 'ae0.3078', modo: 'desviar', situacao: 'normal' },
  { cliente: 'TITAMNET', interface: 'ae0.3505', modo: 'observar', situacao: 'normal' },
];

function status(over: Partial<JuniperDdosLiberarStatusDto> = {}): JuniperDdosLiberarStatusDto {
  return {
    state: 'OK',
    enabled: true,
    blockedReasons: [],
    command: 'op ddos_liberar.py',
    device: { label: 'BHE-VTA-MX204-BGP-01', host: '45.168.203.250', port: 2222, username: 'guilherme' },
    authentication: 'PUBLICKEY',
    reviewedScriptSha256: 'a'.repeat(64),
    hostKeyPinned: false,
    running: false,
    cooldownRemainingSeconds: 0,
    lastSuccess: {
      startedAt: '2026-11-24T18:00:00.000Z',
      finishedAt: '2026-11-24T18:00:02.000Z',
      durationMs: 2000,
      command: 'op ddos_liberar.py',
      scriptSha256: 'a'.repeat(64),
      parse: { status: 'PARSED', rows: ROWS, unparsedLines: [], otherLines: [], layout: 'PIPE', errorText: null },
      rawOutput: RAW,
      rawOutputTruncated: false,
      stderr: '',
      exitCode: 0,
      requestedBy: 'operador1',
    },
    lastFailure: null,
    lastAttemptAt: '2026-11-24T18:00:00.000Z',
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

async function render() {
  el = document.createElement('div');
  document.body.append(el);
  root = createRoot(el);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await act(async () =>
    root.render(
      <QueryClientProvider client={client}>
        <JuniperDdosLiberarPanel />
      </QueryClientProvider>,
    ),
  );
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

const button = () =>
  [...el.querySelectorAll('button')].find((b) => /Atualizar|Atualizando/.test(b.textContent ?? ''))!;

describe('JuniperDdosLiberarPanel', () => {
  it('mostra os clientes nas quatro colunas com os valores exatamente como recebidos', async () => {
    api.getJuniperDdosLiberarStatus.mockResolvedValue(status());
    await render();
    const cells = [...el.querySelectorAll('tbody tr')].map((tr) =>
      [...tr.querySelectorAll('td')].map((td) => td.textContent),
    );
    expect(cells).toEqual([
      ['CETRO', 'ae0.3530', 'desviar', 'normal'],
      ['SUPERNET', 'ae0.3078', 'desviar', 'normal'],
      ['TITAMNET', 'ae0.3505', 'observar', 'normal'],
    ]);
    expect([...el.querySelectorAll('thead th')].map((th) => th.textContent)).toEqual([
      'CLIENTE',
      'INTERFACE',
      'MODO',
      'SITUAÇÃO',
    ]);
    expect(el.textContent).toContain('BHE-VTA-MX204-BGP-01');
    expect(el.textContent).toContain('op ddos_liberar.py');
  });

  it('mostra o destino SSH por chave (porta 2222) sem nenhum campo de senha', async () => {
    api.getJuniperDdosLiberarStatus.mockResolvedValue(status());
    await render();
    expect(el.textContent).toContain('guilherme@45.168.203.250:2222');
    expect(el.textContent).toContain('autenticação por chave dedicada');
    expect(el.querySelectorAll('input[type="password"]')).toHaveLength(0);
  });

  it('chave recusada: mostra que não há fallback para senha', async () => {
    api.getJuniperDdosLiberarStatus.mockResolvedValue(
      status({
        state: 'FAILED',
        lastSuccess: null,
        lastFailure: {
          at: '2026-11-24T18:05:00.000Z',
          code: 'AUTH_FAILED',
          message: 'O equipamento recusou a chave SSH dedicada (sem fallback para senha)',
          requestedBy: 'op',
          rawOutput: null,
        },
      }),
    );
    await render();
    expect(el.querySelector('[role="alert"]')?.textContent).toContain('Chave SSH recusada');
  });

  it('não interpreta "normal": nenhum texto de ausência de ataque, nenhuma cor por situação', async () => {
    api.getJuniperDdosLiberarStatus.mockResolvedValue(status());
    await render();
    const text = el.textContent ?? '';
    expect(text).not.toMatch(/sem ataque|nenhum ataque|sem incidente|protegido|seguro|ok\b/i);
    expect(text).toContain('“normal” não é tratado como ausência de ataque');
    const situacaoCells = [...el.querySelectorAll('tbody tr td:nth-child(4)')];
    const classes = new Set(situacaoCells.map((td) => td.className));
    expect(classes.size).toBe(1);
  });

  it('não oferece campo de cliente nem ação de liberar/retirar', async () => {
    api.getJuniperDdosLiberarStatus.mockResolvedValue(status());
    await render();
    expect(el.querySelectorAll('input, select, textarea')).toHaveLength(0);
    const buttons = [...el.querySelectorAll('button')].map((b) => b.textContent);
    expect(buttons).toEqual(['Atualizar agora']);
    expect(el.textContent).not.toMatch(/liberar cliente|retirar|desativar mitiga/i);
  });

  it('mantém a saída original como evidência técnica', async () => {
    api.getJuniperDdosLiberarStatus.mockResolvedValue(status());
    await render();
    expect(el.querySelector('[data-testid="juniper-liberar-raw"]')?.textContent).toBe(RAW);
  });

  it('botão de atualização manual chama a API e mostra o novo resultado', async () => {
    api.getJuniperDdosLiberarStatus.mockResolvedValue(status({ state: 'NEVER_COLLECTED', lastSuccess: null, lastAttemptAt: null }));
    api.refreshJuniperDdosLiberar.mockResolvedValue(status());
    await render();
    expect(el.textContent).toContain('Nenhuma coleta');
    expect(button().disabled).toBe(false);
    api.getJuniperDdosLiberarStatus.mockResolvedValue(status());
    await act(async () => button().click());
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(api.refreshJuniperDdosLiberar).toHaveBeenCalledTimes(1);
    expect(api.refreshJuniperDdosLiberar).toHaveBeenCalledWith();
    expect(el.querySelectorAll('tbody tr')).toHaveLength(3);
  });

  it('bloqueada: explica os motivos e desabilita o botão', async () => {
    api.getJuniperDdosLiberarStatus.mockResolvedValue(
      status({ state: 'BLOCKED', enabled: false, blockedReasons: ['DISABLED', 'SCRIPT_NOT_REVIEWED'], lastSuccess: null, reviewedScriptSha256: null }),
    );
    await render();
    expect(el.querySelector('[data-testid="juniper-liberar-state"]')?.textContent).toBe('BLOQUEADA');
    expect(el.textContent).toContain('Versão revisada do script não informada');
    expect(button().disabled).toBe(true);
  });

  it('equipamento indisponível: mostra erro, horário e mantém o último resultado válido', async () => {
    api.getJuniperDdosLiberarStatus.mockResolvedValue(
      status({
        state: 'FAILED',
        lastFailure: {
          at: '2026-11-24T18:05:00.000Z',
          code: 'SSH_UNAVAILABLE',
          message: 'Equipamento indisponível: connect ETIMEDOUT',
          requestedBy: 'operador1',
          rawOutput: null,
        },
      }),
    );
    await render();
    expect(el.querySelector('[role="alert"]')?.textContent).toContain('Equipamento indisponível');
    expect(el.textContent).toContain('última coleta bem-sucedida');
    expect(el.querySelectorAll('tbody tr')).toHaveLength(3);
    expect(el.textContent).toContain('Última coleta');
  });

  it('script alterado: mostra o motivo e a evidência', async () => {
    api.getJuniperDdosLiberarStatus.mockResolvedValue(
      status({
        state: 'FAILED',
        lastSuccess: null,
        lastFailure: {
          at: '2026-11-24T18:05:00.000Z',
          code: 'SCRIPT_CHANGED',
          message: 'O script no equipamento difere da versão revisada: execução não realizada',
          requestedBy: 'op',
          rawOutput: 'SHA-256 no equipamento: bbbb',
        },
      }),
    );
    await render();
    expect(el.textContent).toContain('Script diferente da versão revisada');
    expect(el.textContent).toContain('SHA-256 no equipamento: bbbb');
    expect(el.querySelector('table')).toBeNull();
  });

  it('API fora: estado de indisponibilidade da consulta', async () => {
    api.getJuniperDdosLiberarStatus.mockRejectedValue(new Error('API 502'));
    await render();
    expect(el.textContent).toContain('Estado da consulta indisponível: API 502');
    expect(button().disabled).toBe(true);
  });

  it('atualização recusada (intervalo mínimo) aparece como erro', async () => {
    api.getJuniperDdosLiberarStatus.mockResolvedValue(status());
    api.refreshJuniperDdosLiberar.mockRejectedValue(new Error('Aguarde 20 s para atualizar novamente'));
    await render();
    await act(async () => button().click());
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(el.textContent).toContain('Atualização recusada: Aguarde 20 s');
  });

  it('VIEWER vê os dados mas não dispara coleta; em intervalo mínimo o botão fica desabilitado', async () => {
    auth.useAuth.mockReturnValue({ user: { role: 'VIEWER' } });
    api.getJuniperDdosLiberarStatus.mockResolvedValue(status());
    await render();
    expect(button().disabled).toBe(true);
    expect(el.querySelectorAll('tbody tr')).toHaveLength(3);
    await act(async () => root.unmount());
    el.remove();

    auth.useAuth.mockReturnValue({ user: { role: 'OPERATOR' } });
    api.getJuniperDdosLiberarStatus.mockResolvedValue(status({ cooldownRemainingSeconds: 12 }));
    await render();
    expect(button().disabled).toBe(true);
    expect(button().title).toBe('Aguarde 12 s');
  });
});
