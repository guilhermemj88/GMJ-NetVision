import {
  normalizeMacInput,
  type PppoeSessionPage,
  type PppoeSessionQuery,
  type PppoeSessionRepository,
  type PppoeSessionRow,
} from './pppoe-session-repository';

/**
 * Repositório em memória para DEMO_MODE e testes de rota. Vazio por padrão: o
 * NetVision não possui hoje fonte de sessões individuais. `seed` existe apenas
 * para exercitar o caminho de leitura (paginação, filtros e mascaramento).
 */
export class DemoPppoeSessionRepository implements PppoeSessionRepository {
  private rows: PppoeSessionRow[] = [];

  seed(rows: PppoeSessionRow[]): void {
    this.rows = [...rows];
  }

  search(query: PppoeSessionQuery): Promise<PppoeSessionPage> {
    const text = query.q?.trim();
    const mac = text ? normalizeMacInput(text) : null;
    const filtered = this.rows.filter((row) => {
      if (query.hostId && row.deviceId !== query.hostId) return false;
      if (query.state && row.state !== query.state) return false;
      if (!text) return true;
      return (
        row.subscriberId === text ||
        row.ipAddress === text ||
        row.macAddress === text ||
        (mac !== null && row.macAddress === mac) ||
        row.sessionHandle.startsWith(text)
      );
    });
    const sorted = [...filtered].sort((left, right) => {
      const byTime = right.lastSeenAt.getTime() - left.lastSeenAt.getTime();
      if (byTime !== 0) return byTime;
      return left.sessionHandle.localeCompare(right.sessionHandle);
    });
    const lastCollectedAt = filtered.reduce<Date | null>((latest, row) => {
      if (!latest) return row.collectedAt;
      return row.collectedAt > latest ? row.collectedAt : latest;
    }, null);
    return Promise.resolve({
      rows: sorted.slice(query.offset, query.offset + query.limit),
      total: sorted.length,
      lastCollectedAt,
    });
  }
}
