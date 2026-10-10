'use client';

import { useEffect, useState } from 'react';
import type {
  PhysicalHardwareApplyResult,
  PhysicalHardwareDiscoveryPreview,
  PhysicalHardwareDiscoverySlot,
  PhysicalHardwarePreviewAction,
} from '@gmj/shared';
import { ScanSearch, TriangleAlert, HardDriveDownload } from 'lucide-react';
import { Button } from '@gmj/ui';

/**
 * Preview read-only da descoberta ENTITY-MIB. Nada aqui altera o inventário:
 * cada linha mostra o que o equipamento publicou, o que está persistido e a
 * ação conceitual que um APPLY futuro executaria.
 */

const ACTION_TONES: Record<PhysicalHardwarePreviewAction, string> = {
  KEEP: 'keep',
  ADD: 'add',
  REPLACE: 'replace',
  EMPTY: 'empty',
  UNKNOWN: 'unknown',
  AMBIGUOUS: 'unknown',
  INCOMPATIBLE: 'danger',
  CONFLICT: 'danger',
};

const ACTION_HINTS: Record<PhysicalHardwarePreviewAction, string> = {
  KEEP: 'Equipamento e inventário coincidem.',
  ADD: 'Placa observada no equipamento ainda não existe no inventário.',
  REPLACE: 'O modelo instalado difere do observado — exige decisão manual.',
  EMPTY: 'O equipamento não publicou placa neste slot.',
  UNKNOWN: 'Placa observada sem correspondência determinística no catálogo.',
  AMBIGUOUS: 'Mais de um módulo do catálogo casa com a placa observada.',
  INCOMPATIBLE: 'Placa observada não é aceita pelo template deste slot.',
  CONFLICT: 'O módulo instalado tem cabo ou interface mapeada — revisão manual obrigatória.',
};

function slotTitle(slot: PhysicalHardwareDiscoverySlot): string {
  return slot.slotNumber === null ? slot.slotKey : `SLOT ${slot.slotNumber}`;
}

function boardLine(slot: PhysicalHardwareDiscoverySlot): string {
  const board = slot.board;
  if (!board) return 'sem placa publicada';
  return `${board.name || board.modelName || board.descr} (${board.entityIndex})`;
}

function persistedLine(slot: PhysicalHardwareDiscoverySlot): string {
  const persisted = slot.persisted;
  if (!persisted) return 'slot vazio no inventário';
  return `${persisted.model}${persisted.templateKey ? ` · ${persisted.templateKey}` : ''}`;
}

function templateLine(slot: PhysicalHardwareDiscoverySlot): string {
  const board = slot.board;
  if (!board) return '—';
  if (board.templateKey) return `${board.templateKey} (${board.matchStage ?? board.match})`;
  return board.candidates.length ? `candidatos: ${board.candidates.join(', ')}` : 'sem correspondência';
}

/** Resultado do APPLY por slot — visível mesmo depois do preview ser limpo. */
export function PhysicalHardwareApplySummary({
  result,
  selectedCount = 0,
}: {
  result: PhysicalHardwareApplyResult;
  /** > 0 mostra também os slots ignorados (o operador escolheu explicitamente). */
  selectedCount?: number;
}) {
  return (
    <div className="physical-discovery__result">
      <strong>
        APPLY: {result.applied} aplicado(s) · {result.skipped} ignorado(s) · {result.failed} falha(s)
      </strong>
      <ul>
        {result.slots
          .filter((slot) => slot.outcome !== 'SKIPPED' || selectedCount !== 0)
          .map((slot, index) => (
            <li key={`${slot.slotNumber}-${index}`} className={`is-${slot.outcome.toLowerCase()}`}>
              SLOT {slot.slotNumber ?? '?'} · {slot.action} · {slot.outcome} — {slot.reason}
              {slot.portsCreated
                ? ` (${slot.portsCreated} portas: ${slot.portNames.slice(0, 3).join(', ')}${
                    slot.portNames.length > 3 ? ', …' : ''
                  })`
                : ''}
            </li>
          ))}
      </ul>
      <p className="physical-form__hint">
        Rode a descoberta novamente para conferir o slot aplicado como KEEP.
      </p>
    </div>
  );
}

export function PhysicalHardwareDiscoveryPanel({
  preview,
  onApply,
  applying = false,
  applyResult = null,
}: {
  preview: PhysicalHardwareDiscoveryPreview;
  /** Ausente = modo somente leitura (nenhum controle de aplicação é exibido). */
  onApply?: ((slots: number[]) => void) | undefined;
  applying?: boolean;
  applyResult?: PhysicalHardwareApplyResult | null;
}) {
  const [selected, setSelected] = useState<number[]>([]);

  useEffect(() => {
    setSelected([]);
  }, [preview.previewId]);

  const chips = [
    `${preview.counts.slots} slots`,
    `${preview.counts.boards} placas`,
    `${preview.counts.boardsMapped} no catálogo`,
    `${preview.counts.ports} portas no equipamento`,
    `${preview.counts.structural} entidades estruturais`,
  ];
  if (preview.counts.boardsUnknown) chips.push(`${preview.counts.boardsUnknown} desconhecidas`);
  if (preview.counts.entities) chips.push(`${preview.counts.entities} entidades`);

  const occupied = preview.slots.filter(
    (slot) => slot.board || slot.persisted || slot.action !== 'EMPTY',
  );
  const emptyCount = preview.slots.length - occupied.length;
  const ignored = [...preview.structuralEntities, ...preview.unknownEntities];
  /** Slots que o APPLY pode materializar sem revisão manual (mesma regra do servidor). */
  const eligible = preview.slots.filter((slot) => {
    if (slot.slotNumber === null || !slot.board?.templateKey) return false;
    if (slot.action === 'ADD') return true;
    if (slot.action === 'REPLACE') {
      return !slot.persisted?.hasCable && !slot.persisted?.hasMapping;
    }
    return false;
  });

  return (
    <div className="physical-discovery">
      <header className="physical-discovery__head">
        <ScanSearch size={13} />
        <strong>ENTITY-MIB · {new Date(preview.discoveredAt).toLocaleString('pt-BR')}</strong>
        <em>{preview.durationMs} ms</em>
      </header>
      <p className="physical-form__hint">
        {onApply
          ? 'Leitura somente-leitura do equipamento. A aplicação instala placa + portas do template — nunca cria cabo, mapeamento nem remove módulo.'
          : 'Leitura somente-leitura do equipamento. Nenhuma placa, porta ou conexão é criada nesta etapa.'}
      </p>
      <div className="physical-discovery__chips">
        {chips.map((chip) => (
          <span key={chip}>{chip}</span>
        ))}
      </div>

      {onApply ? (
        <div className="physical-discovery__apply">
          <span>
            {eligible.length
              ? `${eligible.length} slot(s) elegível(is) para aplicação segura (ADD ou REPLACE sem cabo/mapeamento) — o lote é atômico: ou todos entram, ou nenhum`
              : 'Nenhum slot elegível: nada a aplicar nesta leitura'}
          </span>
          <button type="button" onClick={() => setSelected(eligible.map((slot) => slot.slotNumber!))}>
            Selecionar elegíveis
          </button>
          <button type="button" onClick={() => setSelected([])} disabled={!selected.length}>
            Limpar seleção
          </button>
          <Button
            compact
            variant="primary"
            disabled={applying || !selected.length}
            onClick={() => onApply([...selected].sort((left, right) => left - right))}
          >
            <HardDriveDownload size={13} /> Aplicar {selected.length} slot(s)
          </Button>
        </div>
      ) : null}

      {applyResult ? <PhysicalHardwareApplySummary result={applyResult} selectedCount={selected.length} /> : null}

      <div className="physical-discovery__rows">
        {preview.slots.map((slot) => {
          const eligibleSlot = eligible.some((candidate) => candidate.slotKey === slot.slotKey);
          return (
            <article
              key={slot.slotKey}
              className={`physical-discovery__row is-${ACTION_TONES[slot.action]}`}
            >
              <header>
                <strong>{slotTitle(slot)}</strong>
                {onApply && eligibleSlot ? (
                  <label className="physical-discovery__pick">
                    <input
                      type="checkbox"
                      checked={selected.includes(slot.slotNumber!)}
                      onChange={() =>
                        setSelected((current) =>
                          current.includes(slot.slotNumber!)
                            ? current.filter((value) => value !== slot.slotNumber)
                            : [...current, slot.slotNumber!],
                        )
                      }
                    />
                    aplicar
                  </label>
                ) : null}
                <em className={`physical-discovery__action is-${ACTION_TONES[slot.action]}`} title={ACTION_HINTS[slot.action]}>
                  {slot.action}
                </em>
                {slot.role ? <small>{slot.role}</small> : null}
              </header>
            <dl>
              <div>
                <dt>SNMP</dt>
                <dd>{boardLine(slot)}</dd>
              </div>
              <div>
                <dt>CATÁLOGO</dt>
                <dd>{templateLine(slot)}</dd>
              </div>
              <div>
                <dt>INVENTÁRIO</dt>
                <dd>{persistedLine(slot)}</dd>
              </div>
              <div>
                <dt>PORTAS DO TEMPLATE</dt>
                <dd>{slot.plannedPortCount === null ? '—' : slot.plannedPortCount}</dd>
              </div>
            </dl>
            <p>{slot.reason}</p>
            {slot.evidence.length ? (
              <details>
                <summary>Evidência ({slot.evidence.length})</summary>
                <ul>
                  {slot.evidence.map((line) => (
                    <li key={line}>{line}</li>
                  ))}
                </ul>
              </details>
            ) : null}
          </article>
          );
        })}
        {!occupied.length ? (
          <p className="physical-empty-copy">Nenhuma placa publicada pelo equipamento.</p>
        ) : null}
      </div>

      {emptyCount ? (
        <p className="physical-form__hint">
          {emptyCount === 1
            ? '1 slot sem board publicada (mantido como EMPTY).'
            : `${emptyCount} slots sem board publicada (mantidos como EMPTY).`}
        </p>
      ) : null}

      {ignored.length ? (
        <details className="physical-discovery__ignored">
          <summary>Entidades estruturais ignoradas ({ignored.length})</summary>
          <ul>
            {ignored.map((entity) => (
              <li key={entity.entityIndex}>
                <strong>{entity.name || entity.entityIndex}</strong> · {entity.kind} — {entity.reason}
              </li>
            ))}
          </ul>
        </details>
      ) : null}

      {preview.warnings.length ? (
        <ul className="physical-discovery__warnings">
          {preview.warnings.map((warning) => (
            <li key={warning}>
              <TriangleAlert size={11} /> {warning}
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
