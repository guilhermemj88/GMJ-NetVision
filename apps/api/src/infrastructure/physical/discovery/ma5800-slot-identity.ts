import { isSlotContainer } from './ma5800-entity-classification';
import type { PhysicalEntityNode } from './entity-tree';

/**
 * Tradução explícita e única entre a posição publicada pela Huawei e o número
 * de slot do catálogo NetVision.
 *
 * Regra comprovada na MA5800-X15 real (capturas ENTITY-MIB de 2026-10-09):
 * o slot é o `entPhysicalParentRelPos` do container `SLOT-*` **menos 1**
 * (relPos 2 → slot 1; relPos 20 → slot 19). O nº em `SLOT-300` é o modelo do
 * container, não o slot. Nenhum offset fica espalhado no código: qualquer
 * conversão passa por aqui e carrega a evidência.
 */
export interface Ma5800SlotEvidence {
  source: 'PARENT_REL_POS';
  detail: string;
}

export interface Ma5800SlotIdentity {
  observedSlotNumber: number;
  evidence: Ma5800SlotEvidence[];
}

export function resolveMa5800SlotIdentity(
  container: PhysicalEntityNode,
  parent: PhysicalEntityNode | null,
): Ma5800SlotIdentity | null {
  if (!isSlotContainer(container)) return null;
  const relPos = container.parentRelPos;
  if (relPos === null) return null;
  const observedSlotNumber = relPos - 1;

  const parentLabel = parent
    ? `${parent.row.name || parent.row.modelName || 'chassi'} (idx ${parent.index})`
    : 'raiz desconhecida';
  return {
    observedSlotNumber,
    evidence: [
      {
        source: 'PARENT_REL_POS',
        detail:
          `container "${container.row.name}" idx ${container.index} parentRelPos=${relPos} ` +
          `sob ${parentLabel} → slot observado ${observedSlotNumber} (parentRelPos-1)`,
      },
    ],
  };
}
