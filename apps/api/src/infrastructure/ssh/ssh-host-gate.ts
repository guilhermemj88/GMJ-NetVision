/**
 * Politica compartilhada de concorrencia SSH por equipamento.
 *
 * O sshd do Juniper MX204 roda sob inetd com `connection-limit 20` e responde
 * de forma lenta ao banner (medido: 0,4 s a 37,9 s). Duas sessoes simultaneas
 * no mesmo Juniper consomem vagas do sshd e atrasam os coletores. A partir de
 * 2026-12-22, TODO consumidor SSH somente leitura de equipamento Juniper passa
 * pelo mesmo portao em processo (`getSharedSshHostGate`): no maximo 1 operacao
 * SSH por host Juniper.
 *
 * Demais fabricantes mantem os limites que ja tinham (Huawei VRP tem o
 * `MplsSshGovernor` com orcamento persistente no banco; MikroTik usa `exec`
 * curto). `sshHostConcurrencyLimit` devolve `null` nesses casos: nenhum limite
 * novo e imposto.
 *
 * O portao e fail-fast (sem fila): quem encontra o host ocupado recebe
 * `SshHostBusyError` e o chamador decide (429 no `ssh_read_host`, falha da
 * rodada no coletor). Nao existe retry automatico, para nao criar rajada contra
 * o sshd.
 */
import { isJuniperVendor } from './ssh-driver-select';

export const SSH_HOST_CONCURRENCY_JUNIPER = 1;

export interface SshHostIdentityLike {
  id?: string | null;
  vendor?: string | null;
}

/** Limite de sessoes SSH simultaneas por host; `null` = nenhum limite compartilhado adicional. */
export function sshHostConcurrencyLimit(host: { vendor?: string | null }): number | null {
  return isJuniperVendor(host.vendor) ? SSH_HOST_CONCURRENCY_JUNIPER : null;
}

export class SshHostBusyError extends Error {
  readonly code = 'SSH_HOST_BUSY';
  constructor(readonly hostId: string) {
    super('SSH host busy: another SSH session is already running on this device');
    this.name = 'SshHostBusyError';
  }
}

export type SshHostLeaseRelease = () => void;

export class SshHostGate {
  private readonly active = new Map<string, number>();

  /** Reserva uma vaga para `hostId`. `null` = limite atingido (nao enfileira). */
  tryAcquire(hostId: string, limit: number): SshHostLeaseRelease | null {
    if (!hostId || !Number.isInteger(limit) || limit < 1) return null;
    const current = this.active.get(hostId) ?? 0;
    if (current >= limit) return null;
    this.active.set(hostId, current + 1);
    let released = false;
    return () => {
      if (released) return;
      released = true;
      const left = (this.active.get(hostId) ?? 1) - 1;
      if (left <= 0) this.active.delete(hostId);
      else this.active.set(hostId, left);
    };
  }

  activeFor(hostId: string): number {
    return this.active.get(hostId) ?? 0;
  }

  /** Somente diagnostico/testes: descarta reservas em memoria. */
  reset(): void {
    this.active.clear();
  }
}

const sharedSshHostGate = new SshHostGate();

export function getSharedSshHostGate(): SshHostGate {
  return sharedSshHostGate;
}

/** Descritor pronto para `SshClientImpl.hostGate`; `undefined` = fabricante sem limite compartilhado. */
export function sshHostGateFor(
  host: SshHostIdentityLike,
): { key: string; limit: number; gate: SshHostGate } | undefined {
  const limit = sshHostConcurrencyLimit(host);
  if (limit === null || !host.id) return undefined;
  return { key: host.id, limit, gate: sharedSshHostGate };
}
