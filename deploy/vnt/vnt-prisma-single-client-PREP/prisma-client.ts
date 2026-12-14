import { PrismaClient } from '../../generated/prisma/index.js';

/**
 * Um unico PrismaClient por processo (PREPARADO, NAO APLICADO).
 *
 * Cada `new PrismaClient()` abre o PROPRIO pool e o proprio engine: a release
 * ativa da VNT tem 21 instanciacoes, `DATABASE_URL` sem `connection_limit`
 * (default cpus*2+1 = 17 por cliente) e 55 conexoes idle observadas no
 * PostgreSQL. Este arquivo substitui essas instanciacoes por um cliente unico.
 *
 * `globalThis` evita um segundo pool quando o modulo e avaliado duas vezes
 * (hot reload / bundle duplicado).
 */
const globalForPrisma = globalThis as typeof globalThis & {
  __netvisionPrismaClient?: PrismaClient;
};

export const prismaClient: PrismaClient =
  globalForPrisma.__netvisionPrismaClient ?? new PrismaClient();

if (!globalForPrisma.__netvisionPrismaClient) {
  globalForPrisma.__netvisionPrismaClient = prismaClient;
}

/**
 * Fechamento do pool: chamar SOMENTE no shutdown do processo. Os repositorios
 * nao podem mais fechar o cliente no proprio `disconnect()` — com pool unico
 * isso derrubaria as conexoes dos outros.
 */
export async function disconnectPrismaClient(): Promise<void> {
  await prismaClient.$disconnect();
}
