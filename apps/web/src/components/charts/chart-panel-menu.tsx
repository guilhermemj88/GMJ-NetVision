'use client';

import { useRef, useState, type ReactNode } from 'react';
import { Clipboard, Copy, Maximize2, MoreVertical, Pencil, Trash2 } from 'lucide-react';
import { useDismiss } from './use-popover';

export interface ChartPanelMenuProps {
  panelTitle: string;
  onEdit?: (() => void) | undefined;
  editDisabledReason?: string | undefined;
  onDuplicate?: (() => void) | undefined;
  duplicateDisabledReason?: string | undefined;
  onCopy?: (() => void) | undefined;
  onExpand?: (() => void) | undefined;
  onRemove?: (() => void) | undefined;
  removeDisabledReason?: string | undefined;
  /** Itens adicionais (ex.: editor). */
  extra?: ReactNode;
}

/**
 * Menu por painel (visualizador e editor): editar, duplicar, copiar, ampliar e remover.
 * Ações sem permissão ficam desativadas com o motivo no title; copiar/ampliar continuam disponíveis.
 */
export function ChartPanelMenu({
  panelTitle,
  onEdit,
  editDisabledReason,
  onDuplicate,
  duplicateDisabledReason,
  onCopy,
  onExpand,
  onRemove,
  removeDisabledReason,
  extra,
}: ChartPanelMenuProps) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement | null>(null);
  useDismiss(ref, open, () => setOpen(false));
  const item = (label: string, icon: ReactNode, action: (() => void) | undefined, disabledReason?: string | undefined, danger = false) => {
    const disabled = !action || Boolean(disabledReason);
    return (
      <button
        type="button"
        role="menuitem"
        className={`charts-panel-menu__item${danger ? ' charts-panel-menu__item--danger' : ''}`}
        disabled={disabled}
        title={disabledReason ?? label}
        onClick={() => {
          setOpen(false);
          action?.();
        }}
      >
        {icon}
        <span>{label}</span>
      </button>
    );
  };
  return (
    <div className={`charts-panel-menu${open ? ' is-open' : ''}`} ref={ref}>
      <button
        type="button"
        className="charts-icon-button charts-panel-menu__trigger"
        aria-label={`Ações do painel: ${panelTitle}`}
        aria-haspopup="menu"
        aria-expanded={open}
        title="Ações do painel"
        onClick={() => setOpen((value) => !value)}
      >
        <MoreVertical size={14} />
      </button>
      {open && (
        <div className="charts-panel-menu__dropdown" role="menu" aria-label={`Ações do painel ${panelTitle}`}>
          {item('Editar painel', <Pencil size={13} />, onEdit, editDisabledReason)}
          {item('Duplicar painel', <Copy size={13} />, onDuplicate, duplicateDisabledReason)}
          {item('Copiar painel', <Clipboard size={13} />, onCopy)}
          {item('Ampliar painel', <Maximize2 size={13} />, onExpand)}
          {extra}
          {item('Remover painel', <Trash2 size={13} />, onRemove, removeDisabledReason, true)}
        </div>
      )}
    </div>
  );
}
