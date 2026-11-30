// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { VsiMacAuthorization } from '@gmj/shared';

const api = vi.hoisted(() => ({ getVsiMacAuthorization: vi.fn() }));
vi.mock('@/lib/api', () => api);

import { MacAuthorizationNote } from './mac-authorization-note';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  api.getVsiMacAuthorization.mockReset();
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});

async function render(hostId = 'pe') {
  const client = new QueryClient();
  await act(async () => {
    root.render(createElement(QueryClientProvider, { client }, createElement(MacAuthorizationNote, { hostId })));
  });
  await act(async () => new Promise((resolve) => setTimeout(resolve, 20)));
  return container.querySelector('[data-mac-authorization]');
}

describe('aviso de autorização da consulta MAC', () => {
  it.each([
    ['AUTHORIZED', 'Consulta MAC autorizada', 'perfil válido até'],
    ['PROFILE_WITHOUT_MAC', 'Consulta MAC não autorizada', 'perfil válido até'],
    ['PROFILE_EXPIRED', 'Perfil expirado', 'expirou em'],
  ] as const)('%s mostra título, validade e a mensagem do serviço', async (state, title, until) => {
    const answer: VsiMacAuthorization = { state, message: 'Mensagem do serviço.', expiresAt: '2026-12-01T19:47:00Z' };
    api.getVsiMacAuthorization.mockResolvedValue(answer);
    const note = await render();
    expect(note?.getAttribute('data-mac-authorization')).toBe(state);
    expect(note?.textContent).toContain(title);
    expect(note?.textContent).toContain(until);
    expect(note?.textContent).toContain('Mensagem do serviço.');
    expect(api.getVsiMacAuthorization).toHaveBeenCalledWith('pe');
  });
  it('falha de consulta nunca é apresentada como autorização', async () => {
    api.getVsiMacAuthorization.mockRejectedValue(new Error('indisponível'));
    const note = await render();
    expect(note?.getAttribute('data-mac-authorization')).toBe('unknown');
    expect(note?.textContent).toContain('não confirmada');
    expect(note?.textContent).not.toContain('Consulta MAC autorizada');
  });
});
