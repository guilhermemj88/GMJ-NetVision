/** Garantia de posse do lease SNMP por host, consultada antes de persistir. */
export interface SnmpLeaseGuard {
  assertHeld(): Promise<void>;
}

export class SnmpLeaseLostError extends Error {
  constructor(message = 'SNMP host lease lost') {
    super(message);
    this.name = 'SnmpLeaseLostError';
  }
}
