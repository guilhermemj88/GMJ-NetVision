import { MA5800_DISCOVERY_PROFILE, type PhysicalDiscoveryProfile } from './discovery-profile';
import type { PhysicalEntityNode } from './entity-tree';

/**
 * Tradução explícita e única entre a posição publicada pela Huawei e o número
 * de slot do catálogo NetVision.
 *
 * A REGRA vem do perfil da família:
 * - MA5800-X15: slot = `entPhysicalParentRelPos` do container `SLOT-*` **menos
 *   1** (relPos 2 → slot 1; relPos 20 → slot 19). Comprovado na captura
 *   ENTITY-MIB da X15 real (2026-10-09). O nº em `SLOT-300` é o modelo do
 *   container, não o slot.
 * - NE40E-M2K-B: slot = número do próprio container (`PIC slot 1` → 1).
 *
 * Nenhum offset fica espalhado no código: qualquer conversão passa por aqui e
 * carrega a evidência.
 */
export interface SlotEvidence {
  source: string;
  detail: string;
}

export interface SlotIdentity {
  observedSlotNumber: number;
  rule: string;
  evidence: SlotEvidence[];
}

export function resolveSlotIdentity(
  container: PhysicalEntityNode,
  parent: PhysicalEntityNode | null,
  profile: PhysicalDiscoveryProfile = MA5800_DISCOVERY_PROFILE,
): SlotIdentity | null {
  const identity = profile.slotIdentity(container, parent);
  if (!identity) return null;
  return {
    observedSlotNumber: identity.slotNumber,
    rule: identity.rule,
    evidence: identity.evidence.map((entry) => ({ source: entry.source, detail: entry.detail })),
  };
}

/** Compatibilidade: identidade de slot no perfil MA5800. */
export function resolveMa5800SlotIdentity(
  container: PhysicalEntityNode,
  parent: PhysicalEntityNode | null,
): SlotIdentity | null {
  return resolveSlotIdentity(container, parent, MA5800_DISCOVERY_PROFILE);
}
