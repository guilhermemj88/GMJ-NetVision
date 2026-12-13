import type { PppoeRoleConfirmation } from '@gmj/shared';

/**
 * Confirmação explícita e auditável da função PPPoE de um equipamento.
 *
 * Fonte da verdade da classificação: sem linha aqui, o equipamento é UNKNOWN —
 * hostname, modelo, `deviceType` e `pppSupported` são apenas evidência auxiliar.
 *
 * `listAssignments` nunca lança por tabela ausente: devolve `schemaReady=false`
 * e o resumo continua respondendo (com todos os equipamentos em UNKNOWN). Só o
 * `confirm`/`clear` falham explicitamente quando a migration não foi aplicada.
 */

export type PppoeConfirmedRole = 'CONCENTRATOR' | 'OTHER';

export interface PppoeRoleAssignment {
  deviceId: string;
  role: PppoeConfirmedRole;
  confirmedBy: string;
  confirmedAt: Date;
  evidence: string | null;
}

export interface PppoeRoleAssignments {
  assignments: Map<string, PppoeRoleAssignment>;
  schemaReady: boolean;
}

export interface PppoeRoleAssignmentInput {
  deviceId: string;
  role: PppoeConfirmedRole;
  confirmedBy: string;
  evidence: string | null;
}

export interface PppoeRoleEvent {
  deviceId: string;
  action: 'CONFIRM' | 'CLEAR';
  role: PppoeConfirmedRole | null;
  /** Papel anterior; null quando o equipamento estava UNKNOWN. */
  previousRole: PppoeConfirmedRole | null;
  evidence: string | null;
  actor: string;
  at: Date;
}

export class PppoeRoleSchemaUnavailableError extends Error {
  constructor(message = 'Tabela de função PPPoE ainda não existe (migration pendente)') {
    super(message);
    this.name = 'PppoeRoleSchemaUnavailableError';
  }
}

export interface PppoeRoleRepository {
  listAssignments(): Promise<PppoeRoleAssignments>;
  confirm(input: PppoeRoleAssignmentInput): Promise<PppoeRoleAssignment>;
  /** Remove a confirmação: o equipamento volta a UNKNOWN e o ator é registrado. */
  clear(deviceId: string, actor: string, evidence: string | null): Promise<void>;
  /** Histórico auditável, mais recente primeiro. */
  listEvents(deviceId: string, limit: number): Promise<PppoeRoleEvent[]>;
}

export function toRoleConfirmation(
  assignment: PppoeRoleAssignment | undefined,
): PppoeRoleConfirmation | null {
  if (!assignment) return null;
  return {
    deviceId: assignment.deviceId,
    role: assignment.role,
    confirmedBy: assignment.confirmedBy,
    confirmedAt: assignment.confirmedAt.toISOString(),
    evidence: assignment.evidence,
  };
}
