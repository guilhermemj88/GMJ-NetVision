// @vitest-environment jsdom

import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { AlertCenterSummary } from '@gmj/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useMapStore } from '@/store/map-store';
import { cloneDemoMaps } from '@gmj/shared';

const api = vi.hoisted(() => ({ getAlertCenterSummary: vi.fn() }));
const auth = vi.hoisted(() => ({ useAuth: vi.fn() }));

vi.mock('@/lib/api', () => api);
vi.mock('@/app/providers', () => auth);
vi.mock('./global-interface-search', () => ({ GlobalInterfaceSearch: () => null }));
vi.mock('./freshness-tag', () => ({ FreshnessTag: () => null }));

import { TopBar } from './top-bar';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

function summary(patch: Partial<AlertCenterSummary> = {}): AlertCenterSummary {
  return {
    alarmsActive: 0,
    alarmsActiveCritical: 0,
    alarmsActiveMajor: 0,
    alarmsActiveWarning: 0,
    alarmsActiveInfo: 0,
    alarmsActiveUnacknowledged: 0,
    alarmsActiveAcknowledged: 0,
    occurrencesUnacknowledged: 0,
    occurrencesAcknowledged: 0,
    occurrencesQuiet24h: 0,
    ...patch,
  };
}

async function settle(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => window.setTimeout(resolve, 0));
  });
}

function navButton(container: HTMLElement, label: string): HTMLButtonElement {
  const button = Array.from(container.querySelectorAll('.primary-nav button')).find((candidate) =>
    candidate.textContent?.includes(label),
  );
  if (!(button instanceof HTMLButtonElement)) throw new Error(`Nav não encontrada: ${label}`);
  return button;
}

describe('TopBar — acesso a Central de Alertas (F9.3)', () => {
  let container: HTMLDivElement;
  let root: Root;
  let client: QueryClient;

  beforeEach(async () => {
    vi.clearAllMocks();
    auth.useAuth.mockReturnValue({
      user: {
        id: 'u1',
        name: 'QA',
        email: 'qa@preview.local',
        username: 'qa-preview',
        role: 'ADMIN',
      },
      logout: vi.fn(),
    });
    api.getAlertCenterSummary.mockResolvedValue({ summary: summary() });
    // View fora do MAPA: a TopBar completa (com a navegacao) fica visivel.
    useMapStore.setState({ view: 'HOSTS', map: null, maps: [], activeMapId: null, panel: null });
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    client = new QueryClient({
      defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    });
    await act(async () => {
      root.render(createElement(QueryClientProvider, { client }, createElement(TopBar)));
    });
    await settle();
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    client.clear();
    container.remove();
    vi.clearAllMocks();
  });

  it('mostra o botao ALERTAS na navegacao principal', () => {
    const labels = Array.from(container.querySelectorAll('.primary-nav button')).map((button) =>
      button.textContent?.trim(),
    );
    expect(labels.some((label) => label?.includes('Alertas'))).toBe(true);
    // Navegacao existente preservada.
    expect(labels.some((label) => label?.includes('Físico'))).toBe(true);
    expect(labels.some((label) => label?.includes('Mapa'))).toBe(true);
    expect(labels.some((label) => label?.includes('Hosts'))).toBe(true);
    expect(labels.some((label) => label?.includes('BGP'))).toBe(true);
  });

  it('clicar em ALERTAS muda a workspace para ALERTS', async () => {
    await act(async () => {
      navButton(container, 'Alertas').dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    await settle();
    expect(useMapStore.getState().view).toBe('ALERTS');
  });

  it('mostra o badge com o que exige atencao (alarme nao reconhecido + ocorrencia vigente)', async () => {
    api.getAlertCenterSummary.mockResolvedValue({
      summary: summary({
        alarmsActiveUnacknowledged: 3,
        occurrencesUnacknowledged: 2,
        alarmsActive: 9,
      }),
    });
    await act(async () => {
      await client.invalidateQueries();
    });
    await settle();
    const badge = container.querySelector('.primary-nav__badge');
    expect(badge?.textContent).toBe('5');
  });

  it('sem pendencias nao mostra badge', () => {
    expect(container.querySelector('.primary-nav__badge')).toBeNull();
  });
});

describe('TopBar — aba Diagnóstico', () => {
  let container: HTMLDivElement;
  let root: Root;
  let client: QueryClient;

  beforeEach(async () => {
    vi.clearAllMocks();
    auth.useAuth.mockReturnValue({
      user: {
        id: 'u1',
        name: 'QA',
        email: 'qa@preview.local',
        username: 'qa-preview',
        role: 'ADMIN',
      },
      logout: vi.fn(),
    });
    api.getAlertCenterSummary.mockResolvedValue({ summary: summary() });
    useMapStore.setState({ view: 'HOSTS', map: null, maps: [], activeMapId: null, panel: null });
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    client = new QueryClient({
      defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    });
    await act(async () => {
      root.render(createElement(QueryClientProvider, { client }, createElement(TopBar)));
    });
    await settle();
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    client.clear();
    container.remove();
    vi.clearAllMocks();
  });

  it('mostra a aba Diagnóstico no mesmo nível das demais', () => {
    const labels = Array.from(container.querySelectorAll('.primary-nav button')).map(
      (button) => button.textContent?.trim() ?? '',
    );
    for (const expected of ['Físico', 'Mapa', 'Hosts', 'BGP', 'Alertas', 'Diagnóstico'])
      expect(labels.some((label) => label.includes(expected))).toBe(true);
  });

  it('clicar em Diagnóstico muda a view para DIAGNOSTICS', async () => {
    await act(async () => {
      navButton(container, 'Diagnóstico').dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    await settle();
    expect(useMapStore.getState().view).toBe('DIAGNOSTICS');
  });

  it('mostra a aba principal Clientes e muda a view para CLIENTS', async () => {
    const labels = Array.from(container.querySelectorAll('.primary-nav button')).map((button) => button.textContent?.trim() ?? '');
    expect(labels.some((label) => label.includes('Clientes'))).toBe(true);
    await act(async () => {
      navButton(container, 'Clientes').dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    await settle();
    expect(useMapStore.getState().view).toBe('CLIENTS');
  });

  it('mostra a aba principal Uplinks BGP e muda a view para UPLINKS_BGP', async () => {
    const labels = Array.from(container.querySelectorAll('.primary-nav button')).map((button) => button.textContent?.trim() ?? '');
    expect(labels.some((label) => label.includes('Uplinks BGP'))).toBe(true);
    await act(async () => {
      navButton(container, 'Uplinks BGP').dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    await settle();
    expect(useMapStore.getState().view).toBe('UPLINKS_BGP');
  });

  it('a aba Gráficos fica depois de Diagnóstico e muda a view para CHARTS', async () => {
    const labels = Array.from(container.querySelectorAll('.primary-nav button')).map((button) => button.textContent?.trim() ?? '');
    expect(labels.findIndex((label) => label.includes('Gráficos'))).toBe(labels.findIndex((label) => label.includes('Diagnóstico')) + 1);
    await act(async () => {
      navButton(container, 'Gráficos').dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    await settle();
    expect(useMapStore.getState().view).toBe('CHARTS');
  });
});

/**
 * FASE N — a barra de produção e a do preview:
 *  - seletor de SESSÃO V1/V2 existe nas duas instâncias (nada é gravado no mapa);
 *  - seletor ESTILO DOS ENLACES aparece sempre que o mapa está em V2;
 *  - controle experimental de ANIMAÇÃO continua exclusivo do preview, porque no
 *    produto a animação é forçada DESLIGADA.
 */
describe('TopBar — Fase N: estilos no produto', () => {
  let container: HTMLDivElement;
  let root: Root;
  let client: QueryClient;
  const demo = cloneDemoMaps()[0]!;

  const renderTopBar = async (): Promise<void> => {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    client = new QueryClient({
      defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    });
    await act(async () => {
      root.render(createElement(QueryClientProvider, { client }, createElement(TopBar)));
    });
    await settle();
  };

  beforeEach(() => {
    vi.clearAllMocks();
    auth.useAuth.mockReturnValue({ user: null, logout: vi.fn() });
    api.getAlertCenterSummary.mockResolvedValue({ summary: summary() });
    window.sessionStorage.clear();
    useMapStore.setState({
      view: 'MAP',
      map: {
        ...demo,
        settings: { ...demo.settings, filters: { ...demo.settings.filters, visualMode: 'V2' } },
      },
      maps: [],
      activeMapId: demo.id,
      panel: null,
    });
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    client.clear();
    container.remove();
    delete process.env.NEXT_PUBLIC_PREVIEW_MODE;
    vi.clearAllMocks();
  });

  it('no produto (build sem PREVIEW_MODE) mostra VISUAL e ESTILO, sem controle de ANIMAÇÃO', async () => {
    delete process.env.NEXT_PUBLIC_PREVIEW_MODE;
    await renderTopBar();
    expect(container.querySelector('[data-testid="map-visual-selector"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="map-link-style-selector"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="map-animation-selector"]')).toBeNull();
    // O mapa abre no que a flag diz (V2 do piloto) e o estilo padrão é o direcional.
    const visual = container.querySelector<HTMLSelectElement>(
      'select[aria-label="Visual do mapa"]',
    );
    expect(visual?.value).toBe('V2');
    const style = container.querySelector<HTMLSelectElement>(
      'select[aria-label="Estilo dos enlaces"]',
    );
    expect(style?.value).toBe('directional');
    expect([...(style?.options ?? [])].map((option) => option.value)).toEqual([
      'directional',
      'operational',
    ]);
    // Nomes de produto exigidos pelo adendo da Fase N.
    expect([...(style?.options ?? [])].map((option) => option.text)).toEqual([
      'Direcional (azul/roxo)',
      'WeatherMap (utilização)',
    ]);
  });

  it('no preview o controle de ANIMAÇÃO continua disponível', async () => {
    process.env.NEXT_PUBLIC_PREVIEW_MODE = 'true';
    await renderTopBar();
    expect(container.querySelector('[data-testid="map-animation-selector"]')).not.toBeNull();
  });

  it('trocar VISUAL/ESTILO grava só na sessão da aba — o mapa não é alterado', async () => {
    delete process.env.NEXT_PUBLIC_PREVIEW_MODE;
    await renderTopBar();
    const visual = container.querySelector<HTMLSelectElement>(
      'select[aria-label="Visual do mapa"]',
    )!;
    const style = container.querySelector<HTMLSelectElement>(
      'select[aria-label="Estilo dos enlaces"]',
    )!;
    await act(async () => {
      style.value = 'operational';
      style.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await settle();
    expect(window.sessionStorage.getItem('gmj:preview:link-style:v1')).toBe('operational');
    // Em V1 o seletor de estilo desaparece (não existe enlace V2) — a escolha
    // continua na sessão e volta a valer quando o mapa está em V2.
    await act(async () => {
      visual.value = 'V1';
      visual.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await settle();
    expect(window.sessionStorage.getItem('gmj:preview:map-visual-mode')).toBe('V1');
    expect(container.querySelector('[data-testid="map-link-style-selector"]')).toBeNull();
    // O mapa persistido (store) permanece intocado.
    const stored = useMapStore.getState().map;
    expect(stored?.settings.filters?.visualMode).toBe('V2');
  });

  it('com mapa em V1 o seletor de ESTILO não aparece (não existe enlace V2)', async () => {
    delete process.env.NEXT_PUBLIC_PREVIEW_MODE;
    useMapStore.setState({
      map: {
        ...demo,
        settings: { ...demo.settings, filters: { ...demo.settings.filters, visualMode: 'V1' } },
      },
    });
    await renderTopBar();
    expect(container.querySelector('[data-testid="map-link-style-selector"]')).toBeNull();
    expect(container.querySelector('[data-testid="map-visual-selector"]')).not.toBeNull();
  });

  it.each([360, 844, 1920])(
    'mantém todos os controles do mapa e a navegação em %ipx',
    async (width) => {
      const previousWidth = window.innerWidth;
      Object.defineProperty(window, 'innerWidth', { value: width, configurable: true });
      auth.useAuth.mockReturnValue({ user: { role: 'ADMIN', name: 'QA' }, logout: vi.fn() });
      useMapStore.setState({
        maps: [{ ...demo, nodeCount: demo.nodes.length, linkCount: demo.links.length }],
      });
      await renderTopBar();
      const toolbar = container.querySelector('.topbar__map-scroll');
      expect(toolbar).not.toBeNull();
      expect(toolbar?.querySelector('[role="region"]')?.getAttribute('tabindex')).toBe('0');
      for (const label of ['NOC', 'Editar mapa', 'Descobrir', 'Links', 'Usuários']) {
        expect(toolbar?.textContent).toContain(label);
      }
      for (const name of ['Gerenciar mapas', 'Configurações', 'Usuários e senhas', 'Sair']) {
        expect(toolbar?.querySelector(`button[aria-label="${name}"]`)).not.toBeNull();
      }
      // Físico, Mapa, Hosts, BGP, Clientes, Uplinks BGP, Alertas, Diagnóstico e Gráficos.
      expect(container.querySelectorAll('.primary-nav button')).toHaveLength(9);
      await act(async () => {
        const edit = [...toolbar!.querySelectorAll('button')].find((button) =>
          button.textContent?.includes('Editar mapa'),
        )!;
        edit.click();
      });
      expect(useMapStore.getState().editMode).toBe(true);
      await act(async () => useMapStore.setState({ editMode: false }));
      Object.defineProperty(window, 'innerWidth', { value: previousWidth, configurable: true });
    },
  );
});
