import { isDynamicPppoeSessionInterface, observedCadenceSeconds } from '@gmj/shared';
import { Prisma, PrismaClient } from '../../generated/prisma/index.js';
import type {
  SnmpCollectionAssignRecord,
  SnmpCollectionDevicePolicyRow,
  SnmpCollectionDeviceSummaryRow,
  SnmpCollectionEffectiveRow,
  SnmpCollectionInventoryFilter,
  SnmpCollectionInventoryRow,
  SnmpCollectionInterfacePolicyRow,
  SnmpCollectionRepository,
  SnmpCollectionSettingRow,
} from './snmp-collection-repository';

type RawInventoryRow = {
  interfaceId: string;
  deviceId: string;
  deviceName: string;
  hostname: string;
  vendor: string | null;
  model: string | null;
  interfaceName: string;
  alias: string | null;
  description: string | null;
  ifIndex: string | number | bigint;
  speedBps: string | number | bigint | null;
  operStatus: string;
  adminStatus: string;
  interfaceCadenceSeconds: number | null;
  interfaceNote: string | null;
  interfaceUpdatedAt: Date | null;
  deviceCadenceSeconds: number | null;
  deviceNote: string | null;
  deviceUpdatedAt: Date | null;
};

function toNumberOrNull(value: string | number | bigint | null | undefined): number | null {
  if (value === null || value === undefined) return null;
  const numeric = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(numeric) ? numeric : null;
}

/**
 * Implementação PostgreSQL/Prisma. A resolução da cadência efetiva usa a mesma precedência da função
 * partilhada (`resolveSnmpCollectionCadence`): interface → equipamento → global → normal do coletor; os
 * vínculos de política são filtrados pela operadora da instalação (isolamento entre operadoras).
 */
export class PrismaSnmpCollectionRepository implements SnmpCollectionRepository {
  constructor(private readonly prisma: PrismaClient) {}

  async getSetting(operator: string): Promise<SnmpCollectionSettingRow | null> {
    const row = await this.prisma.snmpCollectionSetting.findUnique({ where: { operator } });
    if (!row) return null;
    return {
      operator: row.operator,
      defaultCadenceSeconds: row.defaultCadenceSeconds,
      updatedAt: row.updatedAt,
      updatedById: row.updatedById,
    };
  }

  async saveSetting(operator: string, defaultCadenceSeconds: number | null, userId: string | null): Promise<void> {
    if (defaultCadenceSeconds === null) {
      await this.prisma.snmpCollectionSetting.deleteMany({ where: { operator } });
      return;
    }
    await this.prisma.snmpCollectionSetting.upsert({
      where: { operator },
      create: { operator, defaultCadenceSeconds, updatedById: userId },
      update: { defaultCadenceSeconds, updatedById: userId },
    });
  }

  async listDevicePolicies(operator: string): Promise<SnmpCollectionDevicePolicyRow[]> {
    const rows = await this.prisma.snmpCollectionDevicePolicy.findMany({ where: { operator } });
    return rows.map((row) => ({
      deviceId: row.deviceId,
      cadenceSeconds: row.cadenceSeconds,
      note: row.note,
      updatedAt: row.updatedAt,
      updatedById: row.updatedById,
    }));
  }

  async getDevicePolicy(operator: string, deviceId: string): Promise<SnmpCollectionDevicePolicyRow | null> {
    const row = await this.prisma.snmpCollectionDevicePolicy.findFirst({ where: { deviceId, operator } });
    if (!row) return null;
    return {
      deviceId: row.deviceId,
      cadenceSeconds: row.cadenceSeconds,
      note: row.note,
      updatedAt: row.updatedAt,
      updatedById: row.updatedById,
    };
  }

  async saveDevicePolicy(
    operator: string,
    deviceId: string,
    cadenceSeconds: number | null,
    note: string | null,
    userId: string | null,
  ): Promise<void> {
    if (cadenceSeconds === null) {
      await this.prisma.snmpCollectionDevicePolicy.deleteMany({ where: { deviceId, operator } });
      return;
    }
    await this.prisma.snmpCollectionDevicePolicy.upsert({
      where: { deviceId },
      create: { deviceId, operator, cadenceSeconds, note, updatedById: userId },
      update: { operator, cadenceSeconds, note, updatedById: userId },
    });
  }

  async listInterfacePolicies(operator: string): Promise<SnmpCollectionInterfacePolicyRow[]> {
    const rows = await this.prisma.snmpCollectionInterfacePolicy.findMany({ where: { operator } });
    return rows.map((row) => ({
      interfaceId: row.interfaceId,
      cadenceSeconds: row.cadenceSeconds,
      note: row.note,
      updatedAt: row.updatedAt,
      updatedById: row.updatedById,
    }));
  }

  async saveInterfacePolicies(operator: string, items: readonly SnmpCollectionAssignRecord[], userId: string | null): Promise<void> {
    if (!items.length) return;
    await this.prisma.$transaction(async (tx) => {
      const removeIds = items.filter((item) => item.cadenceSeconds === null).map((item) => item.interfaceId);
      if (removeIds.length) {
        await tx.snmpCollectionInterfacePolicy.deleteMany({ where: { operator, interfaceId: { in: removeIds } } });
      }
      for (const item of items) {
        if (item.cadenceSeconds === null) continue;
        await tx.snmpCollectionInterfacePolicy.upsert({
          where: { interfaceId: item.interfaceId },
          create: {
            interfaceId: item.interfaceId,
            operator,
            cadenceSeconds: item.cadenceSeconds,
            note: item.note,
            updatedById: userId,
          },
          update: { operator, cadenceSeconds: item.cadenceSeconds, note: item.note, updatedById: userId },
        });
      }
    });
  }

  private baseCte(operator: string, normalCadenceSeconds: number): Prisma.Sql {
    return Prisma.sql`
      WITH base AS (
        SELECT
          i."id" AS "interfaceId",
          i."deviceId" AS "deviceId",
          d."name" AS "deviceName",
          d."hostname" AS "hostname",
          d."vendor" AS "vendor",
          d."model" AS "model",
          i."name" AS "interfaceName",
          i."alias" AS "alias",
          i."description" AS "description",
          i."ifIndex"::text AS "ifIndex",
          i."speedBps"::text AS "speedBps",
          i."operStatus"::text AS "operStatus",
          i."adminStatus"::text AS "adminStatus",
          ip."cadenceSeconds" AS "interfaceCadenceSeconds",
          ip."note" AS "interfaceNote",
          ip."updatedAt" AS "interfaceUpdatedAt",
          dp."cadenceSeconds" AS "deviceCadenceSeconds",
          dp."note" AS "deviceNote",
          dp."updatedAt" AS "deviceUpdatedAt",
          COALESCE(ip."cadenceSeconds", dp."cadenceSeconds", s."defaultCadenceSeconds", ${normalCadenceSeconds})::int AS "effectiveCadenceSeconds",
          CASE
            WHEN ip."cadenceSeconds" IS NOT NULL THEN 'INTERFACE'
            WHEN dp."cadenceSeconds" IS NOT NULL THEN 'DEVICE'
            WHEN s."defaultCadenceSeconds" IS NOT NULL THEN 'GLOBAL'
            ELSE 'DEFAULT'
          END AS "source"
        FROM "Interface" i
        JOIN "Device" d ON d."id" = i."deviceId"
        LEFT JOIN "SnmpCollectionInterfacePolicy" ip ON ip."interfaceId" = i."id" AND ip."operator" = ${operator}
        LEFT JOIN "SnmpCollectionDevicePolicy" dp ON dp."deviceId" = d."id" AND dp."operator" = ${operator}
        LEFT JOIN "SnmpCollectionSetting" s ON s."operator" = ${operator}
        WHERE NOT (
          i."name" LIKE '<pppoe-%'
          OR (
            (upper(COALESCE(d."vendor", '')) LIKE '%JUNIPER%' OR upper(COALESCE(d."model", '')) LIKE 'MX%')
            AND i."name" ~ '^pp0\\.[0-9]+$'
          )
        )
      )
    `;
  }

  private inventoryWhere(operator: string, normalCadenceSeconds: number, filter: SnmpCollectionInventoryFilter): Prisma.Sql {
    const conditions: Prisma.Sql[] = [Prisma.sql`TRUE`];
    if (filter.q) {
      const like = `%${filter.q.replace(/[\\%_]/g, (char) => `\\${char}`)}%`;
      conditions.push(
        Prisma.sql`("deviceName" ILIKE ${like} OR "hostname" ILIKE ${like} OR "interfaceName" ILIKE ${like} OR COALESCE("alias", '') ILIKE ${like} OR COALESCE("description", '') ILIKE ${like} OR "vendor" ILIKE ${like} OR "model" ILIKE ${like})`,
      );
    }
    if (filter.family) {
      const prefix = `${filter.family.replace(/[\\%_]/g, (char) => `\\${char}`)}%`;
      conditions.push(Prisma.sql`"interfaceName" ILIKE ${prefix}`);
    }
    if (filter.deviceId) conditions.push(Prisma.sql`"deviceId" = ${filter.deviceId}`);
    if (typeof filter.cadenceSeconds === 'number') conditions.push(Prisma.sql`"effectiveCadenceSeconds" = ${filter.cadenceSeconds}`);
    if (filter.scope === 'SELECTIVE') conditions.push(Prisma.sql`"effectiveCadenceSeconds" <> ${normalCadenceSeconds}`);
    if (filter.scope === 'INTERFACE' || filter.scope === 'DEVICE' || filter.scope === 'GLOBAL' || filter.scope === 'DEFAULT') {
      conditions.push(Prisma.sql`"source" = ${filter.scope}`);
    }
    return Prisma.join(conditions, ' AND ');
  }

  async listInventory(
    operator: string,
    normalCadenceSeconds: number,
    filter: SnmpCollectionInventoryFilter,
  ): Promise<{ rows: SnmpCollectionInventoryRow[]; total: number }> {
    const where = this.inventoryWhere(operator, normalCadenceSeconds, filter);
    const countRows = await this.prisma.$queryRaw<Array<{ total: number | bigint }>>(Prisma.sql`
      ${this.baseCte(operator, normalCadenceSeconds)}
      SELECT COUNT(*)::int AS "total" FROM base WHERE ${where}
    `);
    const total = toNumberOrNull(countRows[0]?.total) ?? 0;
    const limit = Math.max(1, Math.floor(filter.limit));
    const offset = Math.max(0, Math.floor(filter.offset));
    const rows = await this.prisma.$queryRaw<RawInventoryRow[]>(Prisma.sql`
      ${this.baseCte(operator, normalCadenceSeconds)}
      SELECT * FROM base WHERE ${where}
      ORDER BY "deviceName" ASC, "interfaceName" ASC, "interfaceId" ASC
      LIMIT ${limit} OFFSET ${offset}
    `);
    return { rows: rows.map(mapInventoryRow), total };
  }

  async listDeviceSummaries(operator: string, normalCadenceSeconds: number): Promise<SnmpCollectionDeviceSummaryRow[]> {
    const rows = await this.prisma.$queryRaw<
      Array<{
        deviceId: string;
        deviceName: string;
        hostname: string;
        vendor: string | null;
        model: string | null;
        interfaces: number;
        selectiveInterfaces: number;
        deviceCadenceSeconds: number | null;
        deviceNote: string | null;
        deviceUpdatedAt: Date | null;
      }>
    >(Prisma.sql`
      ${this.baseCte(operator, normalCadenceSeconds)}
      SELECT
        "deviceId" AS "deviceId",
        "deviceName" AS "deviceName",
        "hostname" AS "hostname",
        "vendor" AS "vendor",
        "model" AS "model",
        COUNT(*)::int AS "interfaces",
        COUNT(*) FILTER (WHERE "effectiveCadenceSeconds" <> ${normalCadenceSeconds})::int AS "selectiveInterfaces",
        MAX("deviceCadenceSeconds") AS "deviceCadenceSeconds",
        MAX("deviceNote") AS "deviceNote",
        MAX("deviceUpdatedAt") AS "deviceUpdatedAt"
      FROM base
      GROUP BY "deviceId", "deviceName", "hostname", "vendor", "model"
      ORDER BY "deviceName" ASC
    `);
    return rows.map((row) => ({
      deviceId: row.deviceId,
      deviceName: row.deviceName,
      hostname: row.hostname,
      vendor: row.vendor,
      model: row.model,
      interfaces: Number(row.interfaces),
      selectiveInterfaces: Number(row.selectiveInterfaces),
      deviceCadenceSeconds: row.deviceCadenceSeconds,
      deviceNote: row.deviceNote,
      deviceUpdatedAt: row.deviceUpdatedAt,
    }));
  }

  async findInterfaces(interfaceIds: readonly string[]): Promise<Array<{ interfaceId: string; deviceId: string }>> {
    if (!interfaceIds.length) return [];
    const rows = await this.prisma.interface.findMany({
      where: { id: { in: [...interfaceIds] } },
      select: { id: true, deviceId: true, name: true, description: true },
    });
    return rows
      .filter((row) => !isDynamicPppoeSessionInterface(row))
      .map((row) => ({ interfaceId: row.id, deviceId: row.deviceId }));
  }

  async getDeviceIdentity(deviceId: string): Promise<{ deviceId: string; deviceName: string } | null> {
    const row = await this.prisma.device.findUnique({ where: { id: deviceId }, select: { id: true, name: true } });
    return row ? { deviceId: row.id, deviceName: row.name } : null;
  }

  async getObservedCadence(interfaceIds: readonly string[], since: Date): Promise<Map<string, number | null>> {
    const result = new Map<string, number | null>();
    for (const id of interfaceIds) result.set(id, null);
    if (!interfaceIds.length) return result;
    const rows = await this.prisma.$queryRaw<Array<{ interfaceId: string; timestamp: Date }>>(Prisma.sql`
      SELECT "interfaceId" AS "interfaceId", "timestamp" AS "timestamp"
      FROM "InterfaceMetricSample"
      WHERE "interfaceId" IN (${Prisma.join([...interfaceIds])})
        AND "timestamp" >= ${since}
        AND "quarantinedAt" IS NULL
        AND "rxBps" > -1 AND "txBps" > -1
      ORDER BY "interfaceId" ASC, "timestamp" ASC
      LIMIT 200000
    `);
    const byInterface = new Map<string, number[]>();
    for (const row of rows) {
      const list = byInterface.get(row.interfaceId);
      const stamp = row.timestamp instanceof Date ? row.timestamp.getTime() : new Date(row.timestamp as unknown as string).getTime();
      if (list) list.push(stamp);
      else byInterface.set(row.interfaceId, [stamp]);
    }
    for (const [interfaceId, timestamps] of byInterface) {
      result.set(interfaceId, observedCadenceSeconds(timestamps));
    }
    return result;
  }

  async getLastSampleAt(interfaceIds: readonly string[]): Promise<Map<string, Date | null>> {
    const result = new Map<string, Date | null>();
    for (const id of interfaceIds) result.set(id, null);
    if (!interfaceIds.length) return result;
    const rows = await this.prisma.$queryRaw<Array<{ interfaceId: string; last: Date | null }>>(Prisma.sql`
      SELECT "interfaceId" AS "interfaceId", MAX("timestamp") AS "last"
      FROM "InterfaceMetricSample"
      WHERE "interfaceId" IN (${Prisma.join([...interfaceIds])})
        AND "quarantinedAt" IS NULL
      GROUP BY "interfaceId"
    `);
    for (const row of rows) result.set(row.interfaceId, row.last ? new Date(row.last) : null);
    return result;
  }

  async listEffectiveSelectiveRows(operator: string, normalCadenceSeconds: number): Promise<SnmpCollectionEffectiveRow[]> {
    const rows = await this.prisma.$queryRaw<Array<{ interfaceId: string; deviceId: string; cadenceSeconds: number }>>(Prisma.sql`
      ${this.baseCte(operator, normalCadenceSeconds)}
      SELECT "interfaceId" AS "interfaceId", "deviceId" AS "deviceId", "effectiveCadenceSeconds" AS "cadenceSeconds"
      FROM base
      WHERE "effectiveCadenceSeconds" <> ${normalCadenceSeconds}
      ORDER BY "deviceId" ASC, "effectiveCadenceSeconds" ASC, "interfaceId" ASC
    `);
    return rows.map((row) => ({
      interfaceId: row.interfaceId,
      deviceId: row.deviceId,
      cadenceSeconds: Number(row.cadenceSeconds),
    }));
  }
}

function mapInventoryRow(row: RawInventoryRow): SnmpCollectionInventoryRow {
  return {
    interfaceId: row.interfaceId,
    deviceId: row.deviceId,
    deviceName: row.deviceName,
    hostname: row.hostname,
    vendor: row.vendor,
    model: row.model,
    interfaceName: row.interfaceName,
    alias: row.alias ?? '',
    description: row.description ?? '',
    ifIndex: toNumberOrNull(row.ifIndex) ?? 0,
    speedBps: toNumberOrNull(row.speedBps),
    operStatus: row.operStatus,
    adminStatus: row.adminStatus,
    interfaceCadenceSeconds: row.interfaceCadenceSeconds,
    interfaceNote: row.interfaceNote,
    interfaceUpdatedAt: row.interfaceUpdatedAt ? new Date(row.interfaceUpdatedAt) : null,
    deviceCadenceSeconds: row.deviceCadenceSeconds,
    deviceNote: row.deviceNote,
    deviceUpdatedAt: row.deviceUpdatedAt ? new Date(row.deviceUpdatedAt) : null,
  };
}
