import { createHash } from 'node:crypto';
import type { PhysicalHardwareDiscoveryPreview } from '@gmj/shared';

/**
 * Identidade determinística do estado observado de um preview de descoberta.
 *
 * Serve de guarda contra TOCTOU: o APPLY refaz a leitura e só age se o hash
 * continuar idêntico. Só entra aqui o que muda o PLANO — identidade das
 * entidades, slots resolvidos, boards, matches, estado persistido e catálogo.
 * Campos voláteis (`discoveredAt`, `durationMs`) e avisos (`warnings`) ficam de
 * fora de propósito: aviso não altera o plano, e uma coluna que falha já muda a
 * identidade das boards observadas quando é relevante para o match.
 */
export function hardwarePreviewFingerprint(
  preview: Omit<PhysicalHardwareDiscoveryPreview, 'previewId'>,
): string {
  const canonical = {
    assetId: preview.assetId,
    deviceId: preview.deviceId,
    chassis: preview.chassis
      ? [preview.chassis.entityIndex, preview.chassis.name, preview.chassis.model]
      : null,
    counts: [
      preview.counts.entities,
      preview.counts.slots,
      preview.counts.boards,
      preview.counts.boardsMapped,
      preview.counts.boardsUnknown,
      preview.counts.structural,
      preview.counts.ports,
    ],
    slots: preview.slots.map((slot) => [
      slot.slotNumber,
      slot.role,
      [...slot.moduleKeys].sort(),
      slot.observedContainerIndex,
      slot.action,
      slot.plannedPortCount,
      slot.board
        ? [
            slot.board.entityIndex,
            slot.board.name,
            slot.board.modelName,
            slot.board.templateKey,
            slot.board.match,
            slot.board.isFru,
            [...slot.board.candidates].sort(),
          ]
        : null,
      slot.persisted
        ? [
            slot.persisted.moduleId,
            slot.persisted.model,
            slot.persisted.templateKey,
            slot.persisted.hasCable,
            slot.persisted.hasMapping,
          ]
        : null,
    ]),
    structural: preview.structuralEntities
      .map((entity) => [entity.entityIndex, entity.kind, entity.name])
      .sort(compareRows),
    unknown: preview.unknownEntities
      .map((entity) => [entity.entityIndex, entity.kind, entity.name])
      .sort(compareRows),
  };
  return createHash('sha256').update(JSON.stringify(canonical)).digest('hex');
}

function compareRows(left: Array<string>, right: Array<string>): number {
  return left.join('\u0000').localeCompare(right.join('\u0000'));
}
