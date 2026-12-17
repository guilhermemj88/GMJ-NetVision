// @vitest-environment jsdom
import { act, createElement, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SearchableSelect, useDebouncedValue, type SearchableOption } from './chart-search-select';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const OPTIONS: SearchableOption[] = [
  { value: 'd1', text: 'BHE-VTA-NE40', group: 'VTA', detail: 'Huawei NE40' },
  { value: 'd2', text: 'POA-MX204', group: 'POA', detail: 'Juniper MX204' },
  { value: 'd3', text: 'VTA-BRAS-01', group: 'VTA', detail: 'MikroTik CCR' },
];

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.useRealTimers();
});

function Harness(props: {
  options?: SearchableOption[];
  onSearch?: (query: string) => void;
  loading?: boolean;
  disabled?: boolean;
  clearable?: boolean;
  onChange?: (value: string) => void;
}) {
  const [value, setValue] = useState('');
  return createElement(
    'div',
    null,
    createElement(SearchableSelect, {
      label: 'Equipamento',
      value,
      options: props.options ?? OPTIONS,
      onChange: (next: string) => {
        setValue(next);
        props.onChange?.(next);
      },
      ...(props.onSearch ? { onSearch: props.onSearch } : {}),
      ...(props.loading ? { loading: true } : {}),
      ...(props.disabled ? { disabled: true } : {}),
      ...(props.clearable ? { clearable: true } : {}),
    }),
    createElement('output', { 'data-testid': 'value' }, value),
  );
}

async function flush() {
  await act(async () => {
    for (let index = 0; index < 5; index += 1) await Promise.resolve();
  });
}

const input = () => container.querySelector<HTMLInputElement>('input[role="combobox"]')!;
const options = () => [...container.querySelectorAll<HTMLElement>('[role="option"]')];
const byText = (text: string) => options().find((option) => option.textContent?.includes(text))!;

describe('SearchableSelect', () => {
  it('abre ao focar, filtra localmente por nome/grupo/detalhe, seleciona com teclado e limpa', async () => {
    await act(async () => root.render(createElement(Harness, { clearable: true })));
    await act(async () => input().focus());
    await flush();
    expect(options().map((option) => option.textContent)).toHaveLength(3);

    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
      setter.call(input(), 'juniper');
      input().dispatchEvent(new Event('input', { bubbles: true }));
    });
    await flush();
    expect(options()).toHaveLength(1);
    expect(byText('POA-MX204')).toBeTruthy();

    await act(async () => {
      input().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    });
    await flush();
    expect(container.querySelector('[data-testid="value"]')!.textContent).toBe('d2');
    expect(input().value).toBe('POA-MX204');

    const clear = container.querySelector<HTMLButtonElement>('button[aria-label="Limpar Equipamento"]')!;
    await act(async () => clear.click());
    await flush();
    expect(container.querySelector('[data-testid="value"]')!.textContent).toBe('');
  });

  it('modo servidor: avisa o termo pesquisado e não filtra localmente as opções devolvidas', async () => {
    const onSearch = vi.fn();
    await act(async () => root.render(createElement(Harness, { onSearch })));
    await act(async () => input().focus());
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
      setter.call(input(), 'NE40');
      input().dispatchEvent(new Event('input', { bubbles: true }));
    });
    await flush();
    expect(onSearch).toHaveBeenCalledWith('NE40');
    // O componente não esconde opções quando a pesquisa é no servidor (o resultado é a autoridade).
    expect(options()).toHaveLength(3);

    await act(async () => root.render(createElement(Harness, { onSearch, options: [OPTIONS[1]!] })));
    await flush();
    expect(options().map((option) => option.textContent?.trim())).toEqual([expect.stringContaining('POA-MX204')]);
  });

  it('desabilitado não abre; clique fora fecha; carregando mostra estado sem opções clicáveis', async () => {
    await act(async () => root.render(createElement(Harness, { disabled: true })));
    await act(async () => input().dispatchEvent(new FocusEvent('focus', { bubbles: true })));
    await flush();
    expect(container.querySelector('[role="listbox"]')).toBeNull();
    expect(input().disabled).toBe(true);

    await act(async () => root.render(createElement(Harness, { loading: true })));
    await act(async () => input().focus());
    await flush();
    expect(container.querySelector('[role="listbox"]')).not.toBeNull();
    expect(options()).toHaveLength(0);
    expect(container.textContent).toContain('Carregando opções');

    await act(async () => {
      document.body.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    });
    await flush();
    expect(container.querySelector('[role="listbox"]')).toBeNull();
  });

  it('useDebouncedValue só propaga depois do intervalo', async () => {
    vi.useFakeTimers();
    function Probe({ value }: { value: string }) {
      const debounced = useDebouncedValue(value, 250);
      return createElement('span', { 'data-testid': 'debounced' }, debounced);
    }
    await act(async () => root.render(createElement(Probe, { value: 'a' })));
    expect(container.querySelector('[data-testid="debounced"]')!.textContent).toBe('a');
    await act(async () => root.render(createElement(Probe, { value: 'ab' })));
    expect(container.querySelector('[data-testid="debounced"]')!.textContent).toBe('a');
    await act(async () => {
      await vi.advanceTimersByTimeAsync(249);
    });
    expect(container.querySelector('[data-testid="debounced"]')!.textContent).toBe('a');
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(container.querySelector('[data-testid="debounced"]')!.textContent).toBe('ab');
  });
});
