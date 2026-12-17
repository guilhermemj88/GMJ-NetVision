'use client';

import { useEffect, useId, useRef, type ReactNode } from 'react';
import { X } from 'lucide-react';

export interface ChartsDialogProps {
  title: string;
  children: ReactNode;
  footer?: ReactNode;
  onClose: () => void;
  wide?: boolean;
}

/** Diálogo modal simples (Esc fecha; foco inicial no conteúdo). */
export function ChartsDialog({ title, children, footer, onClose, wide }: ChartsDialogProps) {
  const id = useId();
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    const first = ref.current?.querySelector<HTMLElement>('input, textarea, select, button:not([data-close])');
    (first ?? ref.current)?.focus();
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      previous?.focus?.();
    };
  }, [onClose]);

  return (
    <div className="charts-dialog-backdrop" onMouseDown={(event) => event.target === event.currentTarget && onClose()}>
      <div ref={ref} className={`charts-dialog ${wide ? 'charts-dialog--wide' : ''}`} role="dialog" aria-modal="true" aria-labelledby={id} tabIndex={-1}>
        <header className="charts-dialog__header">
          <h2 id={id}>{title}</h2>
          <button type="button" className="charts-icon-button" aria-label="Fechar" data-close onClick={onClose}>
            <X size={14} />
          </button>
        </header>
        <div className="charts-dialog__body">{children}</div>
        {footer && <footer className="charts-dialog__footer">{footer}</footer>}
      </div>
    </div>
  );
}
