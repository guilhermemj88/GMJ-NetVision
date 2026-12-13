import {
  PppoeRoleSchemaUnavailableError,
  type PppoeConfirmedRole,
  type PppoeRoleAssignment,
  type PppoeRoleAssignmentInput,
  type PppoeRoleAssignments,
  type PppoeRoleEvent,
  type PppoeRoleRepository,
} from './pppoe-role-repository';

/**
 * Confirmação de função PPPoE em memória (DEMO_MODE e testes). Mantém o mesmo
 * contrato do PostgreSQL, inclusive o histórico auditável.
 */
export class DemoPppoeRoleRepository implements PppoeRoleRepository {
  private readonly assignments = new Map<string, PppoeRoleAssignment>();
  private readonly events: PppoeRoleEvent[] = [];
  private schemaReady = true;

  /** Simula uma instalação sem a migration aplicada. */
  markSchemaMissing(): void {
    this.schemaReady = false;
  }

  seed(assignments: Array<Omit<PppoeRoleAssignment, 'confirmedAt'> & { confirmedAt?: Date }>): void {
    for (const assignment of assignments) {
      this.assignments.set(assignment.deviceId, {
        ...assignment,
        confirmedAt: assignment.confirmedAt ?? new Date(),
      });
    }
  }

  listAssignments(): Promise<PppoeRoleAssignments> {
    return Promise.resolve({
      assignments: new Map(this.assignments),
      schemaReady: this.schemaReady,
    });
  }

  confirm(input: PppoeRoleAssignmentInput): Promise<PppoeRoleAssignment> {
    if (!this.schemaReady) return Promise.reject(new PppoeRoleSchemaUnavailableError());
    const previousRole = this.assignments.get(input.deviceId)?.role ?? null;
    const assignment: PppoeRoleAssignment = {
      deviceId: input.deviceId,
      role: input.role,
      confirmedBy: input.confirmedBy,
      confirmedAt: new Date(),
      evidence: input.evidence,
    };
    this.assignments.set(input.deviceId, assignment);
    this.events.unshift({
      deviceId: input.deviceId,
      action: 'CONFIRM',
      role: input.role,
      previousRole,
      evidence: input.evidence,
      actor: input.confirmedBy,
      at: assignment.confirmedAt,
    });
    return Promise.resolve(assignment);
  }

  /** Usado nos testes para os cenários de homologação (BNG x PE x core). */
  seedConfirmed(deviceId: string, role: PppoeConfirmedRole, actor = 'homologacao'): void {
    this.seed([{ deviceId, role, confirmedBy: actor, evidence: null }]);
  }

  clear(deviceId: string, actor: string, evidence: string | null): Promise<void> {
    if (!this.schemaReady) return Promise.reject(new PppoeRoleSchemaUnavailableError());
    const previousRole = this.assignments.get(deviceId)?.role ?? null;
    this.assignments.delete(deviceId);
    this.events.unshift({
      deviceId,
      action: 'CLEAR',
      role: null,
      previousRole,
      evidence,
      actor,
      at: new Date(),
    });
    return Promise.resolve();
  }

  listEvents(deviceId: string, limit: number): Promise<PppoeRoleEvent[]> {
    return Promise.resolve(
      this.events.filter((event) => event.deviceId === deviceId).slice(0, limit),
    );
  }
}
