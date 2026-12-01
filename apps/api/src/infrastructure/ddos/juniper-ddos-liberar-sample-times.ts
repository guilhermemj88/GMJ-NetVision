import type { PrismaClient } from '../../generated/prisma/index.js';

/**
 * Leitura SOMENTE LEITURA dos horários das últimas amostras SNMP gravadas pelo
 * poller existente, para medir o intervalo REAL entre coletas de cada
 * interface (o histórico agregado do gráfico arredonda para baldes).
 *
 * Uma consulta por interface, pelo índice existente ("interfaceId",
 * "timestamp"), limitada a poucas linhas. Nenhuma escrita.
 */

export interface JuniperDdosLiberarSampleTimesReader {
  recentSampleTimes(interfaceIds: readonly string[], perInterface: number): Promise<Map<string, Date[]>>;
}

type SampleTimesClient = Pick<PrismaClient, 'interfaceMetricSample'>;

export class PrismaJuniperDdosLiberarSampleTimes implements JuniperDdosLiberarSampleTimesReader {
  constructor(private readonly prisma: SampleTimesClient) {}

  async recentSampleTimes(interfaceIds: readonly string[], perInterface: number): Promise<Map<string, Date[]>> {
    const take = Math.max(2, Math.min(perInterface, 20));
    const unique = [...new Set(interfaceIds)];
    const entries = await Promise.all(
      unique.map(async (interfaceId) => {
        const rows = await this.prisma.interfaceMetricSample.findMany({
          where: { interfaceId },
          orderBy: { timestamp: 'desc' },
          take,
          select: { timestamp: true },
        });
        return [interfaceId, rows.map((row) => row.timestamp)] as const;
      }),
    );
    return new Map(entries);
  }
}
