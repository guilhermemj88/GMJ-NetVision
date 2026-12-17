'use client';

import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { Check, ChevronDown, Loader2, Search, X } from 'lucide-react';
import { useDismiss } from './use-popover';

/** Debounce para não disparar uma pesquisa ao servidor por tecla. */
export function useDebouncedValue<T>(value: T, delay = 250): T {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setDebounced(value), delay);
    return () => clearTimeout(timer);
  }, [value, delay]);
  return debounced;
}

export interface SearchableOption {
  value: string;
  text: string;
  detail?: string;
  group?: string;
  disabled?: boolean;
}

export interface SearchableSelectProps {
  /** Rótulo acessível do campo (também usado em testes). */
  label: string;
  value: string;
  options: readonly SearchableOption[];
  onChange: (value: string) => void;
  placeholder?: string;
  /** Texto do valor atual quando ele não está na lista de opções (ex.: seleção ainda a carregar). */
  selectedText?: string | undefined;
  loading?: boolean;
  disabled?: boolean;
  /** Pesquisa no servidor: o componente não filtra localmente e avisa o pai com o termo. */
  onSearch?: ((query: string) => void) | undefined;
  clearable?: boolean;
  emptyText?: string;
  className?: string | undefined;
}

/**
 * Seletor pesquisável reutilizado pelo editor (equipamentos, interfaces, peers, métricas e agregações).
 * Mostra nomes/rótulos do inventário; o valor interno só existe na definição, nunca é digitado pelo utilizador.
 */
export function SearchableSelect({
  label,
  value,
  options,
  onChange,
  placeholder = 'Pesquisar…',
  selectedText,
  loading = false,
  disabled = false,
  onSearch,
  clearable = false,
  emptyText = 'Nenhum resultado.',
  className,
}: SearchableSelectProps) {
  const listId = useId();
  const ref = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  useDismiss(ref, open, () => setOpen(false));

  const selected = useMemo(() => options.find((option) => option.value === value) ?? null, [options, value]);
  // Nunca mostra o ID interno como texto: sem rótulo resolvido, fica vazio/“Carregando…” até a API responder.
  const currentText = selected?.text ?? selectedText ?? '';
  useEffect(() => {
    if (!open) setQuery(currentText);
  }, [currentText, open]);

  const term = query.trim() && query !== currentText ? query.trim().toLowerCase() : '';
  const visible = useMemo(() => {
    const list = onSearch
      ? options
      : options.filter((option) => !term || option.text.toLowerCase().includes(term) || (option.detail ?? '').toLowerCase().includes(term) || (option.group ?? '').toLowerCase().includes(term));
    return list.slice(0, 120);
  }, [onSearch, options, term]);

  useEffect(() => {
    if (active >= visible.length) setActive(0);
  }, [visible.length, active]);

  const openList = (nextOpen: boolean) => {
    setOpen(nextOpen);
    if (nextOpen) {
      setActive(0);
      onSearch?.(query.trim() && query !== currentText ? query.trim() : '');
    } else {
      setQuery(currentText);
    }
  };

  const choose = (option: SearchableOption) => {
    if (option.disabled) return;
    onChange(option.value);
    setQuery(option.text);
    setOpen(false);
    onSearch?.('');
  };

  const clear = () => {
    onChange('');
    setQuery('');
    setOpen(true);
    onSearch?.('');
    inputRef.current?.focus();
  };

  const onKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      if (!open) openList(true);
      else setActive((current) => Math.min(visible.length - 1, current + 1));
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      setActive((current) => Math.max(0, current - 1));
    } else if (event.key === 'Enter' && open && visible[active]) {
      event.preventDefault();
      choose(visible[active]!);
    } else if (event.key === 'Escape') {
      setOpen(false);
      setQuery(currentText);
    }
  };

  return (
    <div className={`charts-search-select${disabled ? ' is-disabled' : ''}${open ? ' is-open' : ''}${className ? ` ${className}` : ''}`} ref={ref}>
      <div className="charts-search-select__control">
        <Search size={12} className="charts-search-select__icon" aria-hidden="true" />
        <input
          ref={inputRef}
          type="search"
          role="combobox"
          aria-label={label}
          aria-expanded={open}
          aria-controls={listId}
          aria-autocomplete="list"
          aria-activedescendant={open && visible[active] ? `${listId}-${active}` : undefined}
          value={open ? query : currentText}
          placeholder={placeholder}
          disabled={disabled}
          autoComplete="off"
          spellCheck={false}
          onFocus={(event) => {
            openList(true);
            event.currentTarget.select();
          }}
          onChange={(event) => {
            const next = event.target.value;
            setQuery(next);
            setActive(0);
            if (!open) setOpen(true);
            onSearch?.(next.trim());
          }}
          onKeyDown={onKeyDown}
        />
        {loading && <Loader2 size={12} className="charts-search-select__spin charts-spin" aria-label="Carregando" />}
        {!loading && clearable && value && !disabled && (
          <button type="button" className="charts-search-select__clear" aria-label={`Limpar ${label}`} title="Limpar" onClick={clear}>
            <X size={11} />
          </button>
        )}
        <ChevronDown size={12} className="charts-search-select__chevron" aria-hidden="true" />
      </div>
      {open && (
        <ul className="charts-search-select__list" id={listId} role="listbox" aria-label={`Opções de ${label}`}>
          {loading ? (
            <li className="charts-search-select__empty" role="presentation">Carregando opções…</li>
          ) : visible.length === 0 ? (
            <li className="charts-search-select__empty" role="presentation">{emptyText}</li>
          ) : (
            visible.map((option, index) => (
              <li
                key={option.value}
                id={`${listId}-${index}`}
                role="option"
                aria-selected={option.value === value}
                className={`charts-search-select__option${index === active ? ' is-active' : ''}${option.value === value ? ' is-selected' : ''}${option.disabled ? ' is-disabled' : ''}`}
                onMouseDown={(event) => event.preventDefault()}
                onMouseEnter={() => setActive(index)}
                onClick={() => choose(option)}
              >
                <span className="charts-search-select__option-main">
                  <strong>{option.text}</strong>
                  {(option.detail || option.group) && <small>{[option.group, option.detail].filter(Boolean).join(' · ')}</small>}
                </span>
                {option.value === value && <Check size={12} aria-hidden="true" />}
              </li>
            ))
          )}
        </ul>
      )}
    </div>
  );
}
