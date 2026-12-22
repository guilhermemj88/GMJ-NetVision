import {
  aggregateMetricHistory,
  aggregateMetricHistoryByBucket,
  aggregateOpticalHistory,
  createLocalId,
  isDynamicPppoeSessionInterface,
  normalizeSshContextCommand,
  opticalSampleFromInterface,
  type ConnectionTestResult,
  type CreateHostInput,
  type HistoryPeriod,
  type HistoryRangePlan,
  type InterfaceHistoryRange,
  type HostRecord,
  type InterfaceSearchPage,
  type InterfaceSearchResult,
  type InterfaceStatus,
  type MetricPoint,
  type NetworkInterface,
  type OpticalHistoryPoint,
  type SourceHealth,
  type SourceKind,
  type UpdateHostInput,
} from '@gmj/shared';
import type { CredentialVault } from '../../application/credential-vault';
import { Prisma, PrismaClient } from '../../generated/prisma/index.js';
import { prismaClient } from './prisma-client.js';
import {
  filterUsableTrafficSamples,
  filterUsableTrafficSamplesWithinLimit,
  pickLatestUsableTrafficSampleWithinLimit,
} from '../snmp/traffic-rate';
import { isVlanLogicalName, resolveInterfaceCapacityEvidence } from '../snmp/interface-capacity';
import { USABLE_TRAFFIC_SAMPLE_SQL } from './traffic-sample-sql';
import { PrismaRetentionDb } from '../metrics-retention/retention-db';
import { readHourlyRange } from '../metrics-retention/history-reader';
import { CredentialEncryptionUnavailableError } from './demo-map-repository';
import type {
  DeviceMetricSampleInput,
  HostRepository,
  InterfaceCounterSnapshot,
  InterfaceMetricSampleInput,
  InterfaceMetricWindowRow,
  InterfaceOccurrenceRow,
  InterfaceOpticalThresholdRecord,
  InterfaceOpticalThresholdUpdateInput,
  InterfaceOpticalWindowRow,
  InterfaceStatusTransition,
  InterfaceStatusUpdate,
  ReplaceInterfacesOptions,
  SnmpCredentialSecret,
  SshCredentialSecret,
  DetectedPlatform,
} from './host-repository';
import { normalizeLegacySnmpText } from '../snmp/snmp-text';
import { isOpticalThresholdSource, parseOpticalThresholdsV1 } from '../topology/optical-thresholds';

function disabledHealth(): SourceHealth {
  return { state: 'DISABLED', lastSuccess: null, lastFailure: null, lastErrorSafe: null };
}

function configuredHealth(): SourceHealth {
  return { state: 'CONFIGURED', lastSuccess: null, lastFailure: null, lastErrorSafe: null };
}

function safeNumber(value: bigint | number | null | undefined): number {
  if (value === null || value === undefined) return 0;
  return typeof value === 'bigint' ? Number(value) : value;
}

function statusFromDb(value: string): InterfaceStatus {
  return ['UP', 'DOWN', 'DISABLED', 'WARNING'].includes(value)
    ? (value as InterfaceStatus)
    : 'UNKNOWN';
}

/** Nome que identifica a interface; descarta fallback `if<ifIndex>` e texto numerico invalido. */
const MAX_PG_BIGINT = 9_223_372_036_854_775_807n;

/**
 * Filtro SQL da maior família dinâmica PPPoE (RouterOS `<pppoe-login>`).
 * `pp0.<unit>` (Junos) é complementado em memória por `isDynamicPppoeSessionInterface`.
 */
const MONITORED_INTERFACE_WHERE: Prisma.InterfaceWhereInput = {
  name: { not: { startsWith: '<pppoe-' } },
};

function toDbIfIndex(value: number): bigint {
  return BigInt(Math.trunc(value));
}

function fromDbIfIndex(value: bigint | number | string): number {
  return Number(value);
}

function searchIfIndexFilter(value: string): bigint | null {
  if (!/^\d+$/.test(value)) return null;
  try {
    const parsed = BigInt(value);
    return parsed > 0n && parsed <= MAX_PG_BIGINT ? parsed : null;
  } catch {
    return null;
  }
}

function hasMeaningfulInterfaceName(name: unknown, ifIndex: number): name is string {
  if (typeof name !== 'string') return false;
  const normalized = normalizeLegacySnmpText(name).trim();
  if (!normalized || normalized === `if${ifIndex}`) return false;
  return !/^\d+(?:,\d+)+$/.test(normalized);
}

/**
 * ifIndex igual com nome valido diferente indica reuso do indice por outra
 * interface (nao renomeacao de enriquecimento): o historico antigo nao pode
 * ser herdado pela nova identidade.
 */
function interfaceIdentityChanged(existingName: unknown, discoveredName: unknown, ifIndex: number): boolean {
  if (!hasMeaningfulInterfaceName(existingName, ifIndex) || !hasMeaningfulInterfaceName(discoveredName, ifIndex)) return false;
  return normalizeLegacySnmpText(existingName).trim() !== normalizeLegacySnmpText(discoveredName).trim();
}

function opticalLanesFromDb(value: unknown): NetworkInterface['opticalLanes'] {
  if (!Array.isArray(value)) return null;
  const lanes = value.flatMap((item) => {
    if (!item || typeof item !== 'object') return [];
    const candidate = item as Record<string, unknown>;
    const lane = Number(candidate.lane);
    if (!Number.isInteger(lane) || lane < 0) return [];
    const rx = candidate.rxPowerDbm;
    const tx = candidate.txPowerDbm;
    const bias = candidate.biasCurrentMa;
    return [{
      lane,
      rxPowerDbm: typeof rx === 'number' && Number.isFinite(rx) ? rx : null,
      txPowerDbm: typeof tx === 'number' && Number.isFinite(tx) ? tx : null,
      ...(typeof bias === 'number' && Number.isFinite(bias) ? { biasCurrentMa: bias } : {}),
    }];
  });
  return lanes.length ? lanes.sort((a, b) => a.lane - b.lane) : null;
}

function opticalLanesToDb(value: NetworkInterface['opticalLanes']): Prisma.InputJsonValue | typeof Prisma.DbNull {
  if (!value?.length) return Prisma.DbNull;
  return value.map((lane) => ({
    lane: lane.lane,
    rxPowerDbm: lane.rxPowerDbm,
    txPowerDbm: lane.txPowerDbm,
    ...(lane.biasCurrentMa === undefined ? {} : { biasCurrentMa: lane.biasCurrentMa }),
  })) as Prisma.InputJsonValue;
}

function persistedHealthState(state: ConnectionTestResult['state']): 'DISABLED' | 'CONFIGURED' | 'CONNECTED' | 'FAILED' {
  if (state === 'DISABLED') return 'DISABLED';
  if (state === 'CONNECTED') return 'CONNECTED';
  return 'FAILED';
}

/**
 * Guard READ-SIDE: amostra inválida (sentinela de rebase ou taxa acima da
 * capacidade + tolerância) vira AUSÊNCIA no histórico — não zero falso e
 * nunca o valor impossível. O filtro é aplicado ANTES de agregar, para um
 * spike já persistido não envenenar a média/`Max` do bucket.
 */
function usableMetricPoints(
  rows: Array<{
    timestamp: Date;
    rxBps: number;
    txBps: number;
    inErrorsDelta: bigint;
    outErrorsDelta: bigint;
    inDiscardsDelta: bigint;
    outDiscardsDelta: bigint;
  }>,
  limitBps: number | null,
): MetricPoint[] {
  return filterUsableTrafficSamplesWithinLimit(rows, limitBps).map((row) => ({
    timestamp: row.timestamp.toISOString(),
    rxBps: row.rxBps,
    txBps: row.txBps,
    rxErrors: safeNumber(row.inErrorsDelta),
    txErrors: safeNumber(row.outErrorsDelta),
    rxDiscards: safeNumber(row.inDiscardsDelta),
    txDiscards: safeNumber(row.outDiscardsDelta),
  }));
}

function historyStart(period: HistoryPeriod): Date {
  const milliseconds: Record<HistoryPeriod, number> = {
    '15m': 15 * 60_000,
    '1h': 60 * 60_000,
    '6h': 6 * 60 * 60_000,
    '24h': 24 * 60 * 60_000,
    '7d': 7 * 24 * 60 * 60_000,
    '30d': 30 * 24 * 60 * 60_000,
    '90d': 90 * 24 * 60 * 60_000,
    '180d': 180 * 24 * 60 * 60_000,
    '365d': 365 * 24 * 60 * 60_000,
  };
  return new Date(Date.now() - milliseconds[period]);
}

type LatestMetricRow = {
  interfaceId: string;
  timestamp: Date;
  inOctets: bigint;
  outOctets: bigint;
  counterWidth?: number | null;
  counterSource?: string | null;
  rxBps: number;
  txBps: number;
  inErrors: bigint;
  outErrors: bigint;
  inDiscards: bigint;
  outDiscards: bigint;
  fcsErrors: bigint | null;
  inErrorsDelta: bigint;
  outErrorsDelta: bigint;
  inDiscardsDelta: bigint;
  outDiscardsDelta: bigint;
  operStatus: string;
};

function toInterfaceMetricSampleRow(sample: InterfaceMetricSampleInput) {
  return {
    interfaceId: sample.interfaceId,
    timestamp: sample.timestamp,
    inOctets: sample.inOctets,
    outOctets: sample.outOctets,
    counterWidth: sample.counterWidth ?? null,
    counterSource: sample.counterSource ?? null,
    rxBps: sample.rxBps,
    txBps: sample.txBps,
    inErrors: sample.inErrors,
    outErrors: sample.outErrors,
    inDiscards: sample.inDiscards,
    outDiscards: sample.outDiscards,
    inErrorsDelta: sample.inErrorsDelta,
    outErrorsDelta: sample.outErrorsDelta,
    inDiscardsDelta: sample.inDiscardsDelta,
    outDiscardsDelta: sample.outDiscardsDelta,
    fcsErrors: sample.fcsErrors ?? null,
    fcsErrorsDelta: sample.fcsErrorsDelta ?? null,
    operStatus: sample.operStatus,
  };
}

export class PrismaHostRepository implements HostRepository {
  constructor(
    private readonly prisma: PrismaClient,
    private readonly vault: CredentialVault | null,
  ) {}

  async disconnect(): Promise<void> {
    await this.prisma.$disconnect();
  }

  async listHosts(): Promise<HostRecord[]> {
    const devices = await this.prisma.device.findMany({
      include: {
        // A esmagadora maioria das interfaces dinâmicas PPPoE (RouterOS <pppoe-*>)
        // é descartada já no SQL; pp0.* (Junos) é filtrado em memória abaixo.
        interfaces: { where: MONITORED_INTERFACE_WHERE, orderBy: { ifIndex: 'asc' } },
        mapNodes: { select: { mapId: true } },
        sourceHealth: true,
      },
      orderBy: { hostname: 'asc' },
    });
    const visibleByDevice = new Map(
      devices.map((device) => [device.id, device.interfaces.filter((item) => !isDynamicPppoeSessionInterface(item))]),
    );
    const latest = await this.loadLatestMetrics(
      [...visibleByDevice.values()].flatMap((items) => items.map((item) => item.id)),
    );
    const latestSysNames = await this.loadLatestDeviceSysNames(devices.map((device) => device.id));
    return devices.map((device) => this.toHostRecord({
      ...device,
      metricSamples: latestSysNames.has(device.id) ? [{ sysName: latestSysNames.get(device.id)! }] : [],
      interfaces: visibleByDevice.get(device.id)!.map((item) => ({
        ...item,
        metricSamples: latest.has(item.id) ? [latest.get(item.id)!] : [],
      })),
    }));
  }

  async listDetectedPlatforms(hostIds: readonly string[]): Promise<Record<string, DetectedPlatform>> {
    const since = new Date(Date.now() - 7 * 24 * 3600 * 1000);
    const out: Record<string, DetectedPlatform> = {};
    for (const deviceId of hostIds) {
      const sample = await this.prisma.deviceMetricSample.findFirst({
        where: { deviceId, timestamp: { gte: since }, sysDescr: { not: null } },
        orderBy: { timestamp: 'desc' },
        select: { sysName: true, sysDescr: true },
      });
      if (sample) out[deviceId] = { sysName: sample.sysName, sysDescr: sample.sysDescr };
    }
    return out;
  }

  /**
   * Filtro da busca global. Extraido para que a contagem (`count`) e a pagina
   * (`findMany`) usem exatamente a mesma clausula — se divergirem, `hasMore`
   * mente.
   */
  private interfaceSearchWhere(query: string): Prisma.InterfaceWhereInput {
    const normalized = query.trim();
    const numericIfIndex = searchIfIndexFilter(normalized);
    return {
      AND: [
        {
          OR: [
            { name: { contains: normalized, mode: 'insensitive' } },
            { alias: { contains: normalized, mode: 'insensitive' } },
            { description: { contains: normalized, mode: 'insensitive' } },
            ...(numericIfIndex === null ? [] : [{ ifIndex: numericIfIndex }]),
            {
              device: {
                is: {
                  OR: [
                    { hostname: { contains: normalized, mode: 'insensitive' } },
                    { displayName: { contains: normalized, mode: 'insensitive' } },
                    { name: { contains: normalized, mode: 'insensitive' } },
                    { managementIp: { contains: normalized, mode: 'insensitive' } },
                  ],
                },
              },
            },
          ],
        },
        MONITORED_INTERFACE_WHERE,
        { name: { not: { startsWith: 'pp0.' } } },
      ],
    };
  }

  private interfaceSearchSelect() {
    return {
      id: true,
      name: true,
      alias: true,
      description: true,
      ifIndex: true,
      operStatus: true,
      adminStatus: true,
      speedBps: true,
      updatedAt: true,
      device: {
        select: {
          id: true,
          hostname: true,
          name: true,
          displayName: true,
          managementIp: true,
          mapNodes: { select: { map: { select: { id: true, name: true } } } },
        },
      },
    } as const;
  }

  private toInterfaceSearchResult(
    row: Prisma.InterfaceGetPayload<{ select: ReturnType<PrismaHostRepository['interfaceSearchSelect']> }>,
  ): InterfaceSearchResult {
    return {
      interfaceId: row.id,
      deviceId: row.device.id,
      hostname: row.device.hostname,
      deviceName: row.device.displayName || row.device.name,
      interfaceName: row.name,
      alias: row.alias ?? '',
      description: row.description ?? '',
      ifIndex: fromDbIfIndex(row.ifIndex),
      status: statusFromDb(row.operStatus),
      ip: row.device.managementIp || null,
      vlan: null,
      maps: row.device.mapNodes.map(({ map }) => map),
      adminStatus: row.adminStatus ?? null,
      // BigInt nao serializa em JSON; uma interface nao passa de 800G, cabe em number.
      speedBps: row.speedBps === null ? null : Number(row.speedBps),
      updatedAt: row.updatedAt.toISOString(),
      managementIp: row.device.managementIp || null,
    };
  }

  async searchInterfaces(query: string, limit: number): Promise<InterfaceSearchResult[]> {
    const rows = await this.prisma.interface.findMany({
      where: this.interfaceSearchWhere(query),
      select: this.interfaceSearchSelect(),
      orderBy: [{ device: { hostname: 'asc' } }, { ifIndex: 'asc' }],
      take: limit,
    });
    return rows.map((row) => this.toInterfaceSearchResult(row));
  }

  /**
   * Pagina deterministica com contagem exata. A ordenacao termina em `ifIndex`,
   * unico por equipamento, entao duas paginas nunca repetem nem pulam linha.
   * `total` sai do mesmo filtro da pagina.
   */
  async searchInterfacesPage(
    query: string,
    limit: number,
    offset: number,
  ): Promise<InterfaceSearchPage> {
    const where = this.interfaceSearchWhere(query);
    const [rows, total] = await Promise.all([
      this.prisma.interface.findMany({
        where,
        select: this.interfaceSearchSelect(),
        orderBy: [{ device: { hostname: 'asc' } }, { ifIndex: 'asc' }],
        take: limit,
        skip: offset,
      }),
      this.prisma.interface.count({ where }),
    ]);
    const items = rows.map((row) => this.toInterfaceSearchResult(row));
    return { items, total, limit, offset, hasMore: offset + items.length < total };
  }

  async getHost(hostId: string): Promise<HostRecord | null> {
    const device = await this.prisma.device.findUnique({
      where: { id: hostId },
      include: {
        interfaces: { where: MONITORED_INTERFACE_WHERE, orderBy: { ifIndex: 'asc' } },
        mapNodes: { select: { mapId: true } },
        sourceHealth: true,
      },
    });
    if (!device) return null;
    const visibleInterfaces = device.interfaces.filter((item) => !isDynamicPppoeSessionInterface(item));
    const latest = await this.loadLatestMetrics(visibleInterfaces.map((item) => item.id));
    const latestSysNames = await this.loadLatestDeviceSysNames([device.id]);
    return this.toHostRecord({
      ...device,
      metricSamples: latestSysNames.has(device.id) ? [{ sysName: latestSysNames.get(device.id)! }] : [],
      interfaces: visibleInterfaces.map((item) => ({
        ...item,
        metricSamples: latest.has(item.id) ? [latest.get(item.id)!] : [],
      })),
    });
  }

  async createHost(input: CreateHostInput, interfaces: NetworkInterface[] = []): Promise<HostRecord> {
    this.assertCredentialEncryption(input);
    interfaces = interfaces.filter((item) => !isDynamicPppoeSessionInterface(item));
    const duplicate = await this.prisma.device.findFirst({
      where: {
        OR: [
          { hostname: { equals: input.hostname, mode: 'insensitive' } },
          ...(input.managementIp ? [{ managementIp: input.managementIp }] : []),
        ],
      },
      select: { id: true },
    });
    if (duplicate) return (await this.getHost(duplicate.id))!;

    const id = createLocalId('host');
    await this.prisma.$transaction(async (tx) => {
      const snmpCredentialId = await this.createSnmpCredential(tx, id, input.hostname, input.snmp);
      const sshCredentialId = await this.createSshCredential(tx, id, input.hostname, input.ssh);
      await tx.device.create({
        data: {
          id,
          name: input.displayName,
          displayName: input.displayName,
          hostname: input.hostname,
          ip: input.managementIp,
          managementIp: input.managementIp,
          vendor: input.vendor || null,
          model: input.model || null,
          description: input.description,
          notes: input.notes,
          origin: input.origin,
          status: 'UNKNOWN',
          deviceType: input.deviceType,
          site: input.site || null,
          source: input.zabbix.enabled ? 'ZABBIX' : 'MANUAL',
          discoveryMethod: input.snmp.enabled ? 'SNMP' : input.ssh.enabled ? 'SSH' : 'MANUAL',
          useZabbix: input.zabbix.enabled,
          zabbixHostId: input.zabbix.enabled ? input.zabbix.hostId : null,
          zabbixHostName: input.zabbix.enabled ? input.zabbix.hostName : null,
          zabbixInterfaceId: input.zabbix.enabled ? input.zabbix.primaryInterfaceId : null,
          zabbixIp: input.zabbix.enabled ? input.zabbix.ip : null,
          sshEnabled: input.ssh.enabled,
          sshHost: input.ssh.enabled ? input.ssh.host || input.managementIp : null,
          sshPort: input.ssh.port ?? 22,
          sshUsername: input.ssh.enabled ? input.ssh.username : null,
          sshAuthentication: input.ssh.enabled ? 'PASSWORD' : null,
          sshContextCommand: input.ssh.enabled
            ? normalizeSshContextCommand(input.ssh.contextCommand)
            : null,
          snmpEnabled: input.snmp.enabled,
          snmpVersion: input.snmp.enabled ? input.snmp.version : null,
          snmpHost: input.snmp.enabled ? input.snmp.host || input.managementIp : null,
          snmpPort: input.snmp.port,
          snmpUsername: input.snmp.enabled ? input.snmp.username : null,
          snmpSecurityLevel: input.snmp.enabled ? input.snmp.securityLevel : null,
          snmpAuthProtocol: input.snmp.enabled ? input.snmp.authProtocol : null,
          snmpPrivacyProtocol: input.snmp.enabled ? input.snmp.privacyProtocol : null,
          snmpCredentialId,
          sshCredentialId,
          sourceHealth: {
            create: [
              { source: 'ZABBIX', state: input.zabbix.enabled ? 'CONFIGURED' : 'DISABLED' },
              { source: 'SSH', state: input.ssh.enabled ? 'CONFIGURED' : 'DISABLED' },
              { source: 'SNMP', state: input.snmp.enabled ? 'CONFIGURED' : 'DISABLED' },
            ],
          },
          ...(interfaces.length
            ? { interfaces: { create: interfaces.map((item) => this.interfaceCreateData(item)) } }
            : {}),
        },
      });
    });
    return (await this.getHost(id))!;
  }

  async updateHost(hostId: string, input: UpdateHostInput): Promise<HostRecord | null> {
    const existing = await this.prisma.device.findUnique({ where: { id: hostId } });
    if (!existing) return null;
    this.assertCredentialEncryption(input);

    await this.prisma.$transaction(async (tx) => {
      let snmpCredentialId = existing.snmpCredentialId;
      let sshCredentialId = existing.sshCredentialId;

      if (input.snmp) {
        if (input.snmp.clearCredential && snmpCredentialId) {
          await tx.device.update({ where: { id: hostId }, data: { snmpCredentialId: null } });
          await tx.snmpCredential.delete({ where: { id: snmpCredentialId } });
          snmpCredentialId = null;
        }
        if (input.snmp.community || input.snmp.authPassword || input.snmp.privacyPassword) {
          const encryptedPayload = this.encryptSnmp(input.snmp);
          if (snmpCredentialId) {
            await tx.snmpCredential.update({
              where: { id: snmpCredentialId },
              data: { version: input.snmp.version, port: input.snmp.port, encryptedPayload },
            });
          } else {
            const created = await tx.snmpCredential.create({
              data: {
                name: `${existing.hostname} SNMP`,
                version: input.snmp.version,
                port: input.snmp.port,
                encryptedPayload,
              },
            });
            snmpCredentialId = created.id;
          }
        }
      }

      if (input.ssh) {
        if (input.ssh.clearCredential && sshCredentialId) {
          await tx.device.update({ where: { id: hostId }, data: { sshCredentialId: null } });
          await tx.sshCredential.delete({ where: { id: sshCredentialId } });
          sshCredentialId = null;
        }
        if (input.ssh.password) {
          const encryptedPayload = this.encryptSsh(input.ssh.password);
          const sshCredentialPort = input.ssh.port ?? existing.sshPort;
          if (sshCredentialId) {
            await tx.sshCredential.update({
              where: { id: sshCredentialId },
              data: { port: sshCredentialPort, username: input.ssh.username, encryptedPayload },
            });
          } else {
            const created = await tx.sshCredential.create({
              data: {
                name: `${existing.hostname} SSH`,
                port: sshCredentialPort,
                username: input.ssh.username,
                encryptedPayload,
              },
            });
            sshCredentialId = created.id;
          }
        }
      }

      const snmpEnabled = input.snmp?.enabled ?? existing.snmpEnabled;
      const sshEnabled = input.ssh?.enabled ?? existing.sshEnabled;
      await tx.device.update({
        where: { id: hostId },
        data: {
          ...(input.hostname !== undefined ? { hostname: input.hostname } : {}),
          ...(input.displayName !== undefined ? { displayName: input.displayName, name: input.displayName } : {}),
          ...(input.managementIp !== undefined ? { managementIp: input.managementIp, ip: input.managementIp } : {}),
          ...(input.vendor !== undefined ? { vendor: input.vendor || null } : {}),
          ...(input.model !== undefined ? { model: input.model || null } : {}),
          ...(input.deviceType !== undefined ? { deviceType: input.deviceType } : {}),
          ...(input.site !== undefined ? { site: input.site || null } : {}),
          ...(input.description !== undefined ? { description: input.description } : {}),
          ...(input.notes !== undefined ? { notes: input.notes } : {}),
          ...(input.origin !== undefined ? { origin: input.origin } : {}),
          ...(input.zabbix
            ? {
                useZabbix: input.zabbix.enabled,
                zabbixHostId: input.zabbix.enabled ? input.zabbix.hostId : null,
                zabbixHostName: input.zabbix.enabled ? input.zabbix.hostName : null,
                zabbixInterfaceId: input.zabbix.enabled ? input.zabbix.primaryInterfaceId : null,
                zabbixIp: input.zabbix.enabled ? input.zabbix.ip : null,
              }
            : {}),
          ...(input.ssh
            ? {
                sshEnabled: input.ssh.enabled,
                sshHost: input.ssh.enabled ? input.ssh.host || existing.managementIp : null,
                // Porta personalizada (ex.: 2222) so muda quando o PATCH envia `ssh.port`; ausente preserva a atual.
                sshPort: input.ssh.port ?? existing.sshPort,
                sshUsername: input.ssh.enabled ? input.ssh.username : null,
                sshAuthentication: input.ssh.enabled ? 'PASSWORD' : null,
                ...(input.ssh.contextCommand === undefined
                  ? {}
                  : {
                      sshContextCommand: input.ssh.enabled
                        ? normalizeSshContextCommand(input.ssh.contextCommand)
                        : null,
                    }),
                sshCredentialId,
              }
            : {}),
          ...(input.snmp
            ? {
                snmpEnabled: input.snmp.enabled,
                snmpVersion: input.snmp.enabled ? input.snmp.version : null,
                snmpHost: input.snmp.enabled ? input.snmp.host || existing.managementIp : null,
                snmpPort: input.snmp.port,
                snmpUsername: input.snmp.enabled ? input.snmp.username : null,
                snmpSecurityLevel: input.snmp.enabled ? input.snmp.securityLevel : null,
                snmpAuthProtocol: input.snmp.enabled ? input.snmp.authProtocol : null,
                snmpPrivacyProtocol: input.snmp.enabled ? input.snmp.privacyProtocol : null,
                snmpCredentialId,
              }
            : {}),
          ...(input.bgpMonitoringEnabled !== undefined
            ? { bgpMonitoringEnabled: input.bgpMonitoringEnabled }
            : {}),
          discoveryMethod: snmpEnabled ? 'SNMP' : sshEnabled ? 'SSH' : 'MANUAL',
        },
      });

      if (input.zabbix) await this.upsertSourceState(tx, hostId, 'ZABBIX', input.zabbix.enabled);
      if (input.ssh) await this.upsertSourceState(tx, hostId, 'SSH', input.ssh.enabled);
      if (input.snmp) await this.upsertSourceState(tx, hostId, 'SNMP', input.snmp.enabled);
    });
    return this.getHost(hostId);
  }

  async deleteHost(hostId: string): Promise<boolean> {
    const existing = await this.prisma.device.findUnique({
      where: { id: hostId },
      select: { id: true, snmpCredentialId: true, sshCredentialId: true },
    });
    if (!existing) return false;
    await this.prisma.$transaction(async (tx) => {
      await tx.device.delete({ where: { id: hostId } });
      if (existing.snmpCredentialId) await tx.snmpCredential.deleteMany({ where: { id: existing.snmpCredentialId } });
      if (existing.sshCredentialId) await tx.sshCredential.deleteMany({ where: { id: existing.sshCredentialId } });
    });
    return true;
  }

  async updateSourceHealth(hostId: string, result: ConnectionTestResult): Promise<void> {
    const state = persistedHealthState(result.state);
    const now = new Date(result.checkedAt);
    await this.prisma.deviceSourceHealth.upsert({
      where: { deviceId_source: { deviceId: hostId, source: result.source } },
      create: {
        deviceId: hostId,
        source: result.source,
        state,
        lastSuccess: state === 'CONNECTED' ? now : null,
        lastFailure: state === 'FAILED' ? now : null,
        lastErrorSafe: state === 'FAILED' ? result.message : null,
      },
      update: {
        state,
        ...(state === 'CONNECTED' ? { lastSuccess: now, lastFailure: null, lastErrorSafe: null } : {}),
        ...(state === 'FAILED' ? { lastFailure: now, lastErrorSafe: result.message } : {}),
        ...(state === 'DISABLED' ? { lastFailure: null, lastErrorSafe: null } : {}),
      },
    });
  }

  async acquireSnmpHostLease(hostId: string, ownerId: string, ttlMs: number): Promise<boolean> {
    const now = new Date();
    const expiresAt = new Date(now.getTime() + Math.max(1_000, Math.floor(ttlMs)));
    try {
      const updated = await this.prisma.snmpHostLease.updateMany({
        where: { hostId, OR: [{ ownerId }, { expiresAt: { lte: now } }] },
        data: { ownerId, expiresAt },
      });
      if (updated.count === 1) return true;
      try {
        await this.prisma.snmpHostLease.create({ data: { hostId, ownerId, expiresAt } });
        return true;
      } catch (error) {
        if ((error as { code?: string }).code === 'P2002') return false;
        throw error;
      }
    } catch (error) {
      // Tabela ausente (migration ainda não aplicada): fail-closed, nunca duplica coleta.
      if ((error as { code?: string }).code === 'P2021') return false;
      throw error;
    }
  }

  async renewSnmpHostLease(hostId: string, ownerId: string, ttlMs: number): Promise<boolean> {
    const now = new Date();
    const expiresAt = new Date(now.getTime() + Math.max(1_000, Math.floor(ttlMs)));
    try {
      const updated = await this.prisma.snmpHostLease.updateMany({
        where: { hostId, ownerId, expiresAt: { gt: now } },
        data: { expiresAt, updatedAt: now },
      });
      return updated.count === 1;
    } catch (error) {
      if ((error as { code?: string }).code === 'P2021') return false;
      throw error;
    }
  }

  async releaseSnmpHostLease(hostId: string, ownerId: string): Promise<void> {
    await this.prisma.snmpHostLease.deleteMany({ where: { hostId, ownerId } });
  }

  async getDecryptedSnmpCredentials(hostId: string): Promise<SnmpCredentialSecret | null> {
    if (!this.vault) return null;
    const device = await this.prisma.device.findUnique({
      where: { id: hostId },
      select: { snmpCredential: { select: { encryptedPayload: true } } },
    });
    if (!device?.snmpCredential) return null;
    try {
      const decrypted = this.vault.decrypt(Buffer.from(device.snmpCredential.encryptedPayload));
      return {
        ...(typeof decrypted.community === 'string' ? { community: decrypted.community } : {}),
        ...(typeof decrypted.authPassword === 'string' ? { authPassword: decrypted.authPassword } : {}),
        ...(typeof decrypted.privacyPassword === 'string' ? { privacyPassword: decrypted.privacyPassword } : {}),
      };
    } catch {
      return null;
    }
  }

  async getDecryptedSshCredentials(hostId: string): Promise<SshCredentialSecret | null> {
    if (!this.vault) return null;
    const device = await this.prisma.device.findUnique({
      where: { id: hostId },
      select: { sshCredential: { select: { encryptedPayload: true } } },
    });
    if (!device?.sshCredential) return null;
    try {
      const decrypted = this.vault.decrypt(Buffer.from(device.sshCredential.encryptedPayload));
      return typeof decrypted.password === 'string' ? { password: decrypted.password } : null;
    } catch {
      return null;
    }
  }

  async replaceInterfaces(
    hostId: string,
    interfaces: NetworkInterface[],
    options: ReplaceInterfacesOptions = {},
  ): Promise<NetworkInterface[]> {
    const monitored = interfaces.filter((item) => !isDynamicPppoeSessionInterface(item));
    const monitoredIfIndexes = monitored.map((item) => toDbIfIndex(item.ifIndex));
    await this.prisma.$transaction(async (tx) => {
      const existing = (await tx.interface.findMany({
        where: {
          deviceId: hostId,
          OR: [
            MONITORED_INTERFACE_WHERE,
            ...(monitoredIfIndexes.length ? [{ ifIndex: { in: monitoredIfIndexes } }] : []),
          ],
        },
      }))
        .map((row) => ({ ...row, ifIndex: fromDbIfIndex(row.ifIndex) }));
      const existingByIndex = new Map(existing.map((item) => [item.ifIndex, item]));
      const usedIfIndexes = new Set(existing.map((item) => item.ifIndex));
      const presentIfIndexes = new Set<number>();
      for (const item of monitored) {
        presentIfIndexes.add(item.ifIndex);
        const previous = existingByIndex.get(item.ifIndex);
        if (previous && interfaceIdentityChanged(previous.name, item.name, item.ifIndex)) {
          // Reuso de ifIndex por outra identidade: preserva a linha e o
          // historico antigos (id, nome e amostras) num ifIndex sintetico
          // negativo fora do espaco SNMP e cria uma linha nova sem historico.
          let retiredIfIndex = -(Math.abs(item.ifIndex) + 1);
          while (usedIfIndexes.has(retiredIfIndex)) retiredIfIndex -= 1;
          usedIfIndexes.add(retiredIfIndex);
          await tx.interface.update({
            where: { id: previous.id },
            data: { ifIndex: toDbIfIndex(retiredIfIndex), operStatus: 'UNKNOWN', adminStatus: 'UNKNOWN' },
          });
          await tx.interface.create({ data: { deviceId: hostId, ...this.interfaceCreateData(item) } });
          existingByIndex.delete(item.ifIndex);
          continue;
        }
        await tx.interface.upsert({
          where: { deviceId_ifIndex: { deviceId: hostId, ifIndex: toDbIfIndex(item.ifIndex) } },
          create: { deviceId: hostId, ...this.interfaceCreateData(item) },
          update: this.interfaceUpdateData(item, previous),
        });
      }
      if (options.reconcileMissing && monitored.length > 0) {
        const missingIds = existing
          .filter((item) => item.ifIndex > 0
            && !presentIfIndexes.has(item.ifIndex)
            && !isDynamicPppoeSessionInterface(item)
            && (item.operStatus !== 'UNKNOWN' || item.adminStatus !== 'UNKNOWN'))
          .map((item) => item.id);
        if (missingIds.length > 0) {
          await tx.interface.updateMany({
            where: { id: { in: missingIds } },
            data: { operStatus: 'UNKNOWN', adminStatus: 'UNKNOWN' },
          });
        }
      }
      await tx.device.update({ where: { id: hostId }, data: { lastDiscoveryAt: new Date() } });
    });
    return (await this.getHost(hostId))?.interfaces ?? [];
  }

  async updateInterfaceStatuses(
    hostId: string,
    statuses: InterfaceStatusUpdate[],
  ): Promise<InterfaceStatusTransition[]> {
    const byIfIndex = new Map<number, InterfaceStatusUpdate>();
    for (const status of statuses) {
      if (Number.isInteger(status.ifIndex) && status.ifIndex > 0) {
        byIfIndex.set(status.ifIndex, status);
      }
    }
    if (!byIfIndex.size) return [];

    const transitions: InterfaceStatusTransition[] = [];
    await this.prisma.$transaction(async (tx) => {
      const previous = await tx.interface.findMany({
        where: { deviceId: hostId, ifIndex: { in: [...byIfIndex.keys()].map(toDbIfIndex) } },
        select: { id: true, ifIndex: true, operStatus: true },
      });
      for (const row of previous) {
        const ifIndex = fromDbIfIndex(row.ifIndex);
        const update = byIfIndex.get(ifIndex);
        if (update?.operStatus !== undefined && update.operStatus !== row.operStatus) {
          transitions.push({
            deviceId: hostId,
            interfaceId: row.id,
            ifIndex,
            previousStatus: row.operStatus,
            newStatus: update.operStatus,
          });
        }
      }
      await Promise.all([...byIfIndex.values()].map((status) => tx.interface.updateMany({
        where: { deviceId: hostId, ifIndex: toDbIfIndex(status.ifIndex) },
        data: {
          ...(status.adminStatus !== undefined ? { adminStatus: status.adminStatus } : {}),
          ...(status.operStatus !== undefined ? { operStatus: status.operStatus } : {}),
        },
      })));
    });
    return transitions;
  }

  async updateInterfaceOptics(
    hostId: string,
    interfaces: NetworkInterface[],
    collectedAfter?: Date,
  ): Promise<void> {
    if (!interfaces.length) return;
    const uniqueByIfIndex = new Map<number, NetworkInterface>();
    for (const item of interfaces) {
      if (item.deviceId === hostId && !uniqueByIfIndex.has(item.ifIndex)) {
        uniqueByIfIndex.set(item.ifIndex, item);
      }
    }
    const uniqueInterfaces = [...uniqueByIfIndex.values()];
    const sampledAt = new Date();
    const samples = uniqueInterfaces.flatMap((item) => {
      const sample = opticalSampleFromInterface(item, sampledAt, collectedAfter);
      return sample ? [{ interfaceId: item.id, ...sample }] : [];
    });

    await this.prisma.$transaction(async (tx) => {
      await Promise.all(uniqueInterfaces.map((item) => tx.interface.updateMany({
        where: { deviceId: hostId, ifIndex: toDbIfIndex(item.ifIndex) },
        data: {
          rxPowerDbm: item.rxPowerDbm ?? null,
          txPowerDbm: item.txPowerDbm ?? null,
          ...(item.opticalLanes?.length ? { opticalLanes: opticalLanesToDb(item.opticalLanes) } : {}),
          opticalLaneSource: item.opticalLaneSource ?? null,
          opticalLanesUpdatedAt: item.opticalLanesUpdatedAt
            ? new Date(item.opticalLanesUpdatedAt)
            : null,
          opticalSource: item.opticalSource ?? null,
          opticalUpdatedAt: item.opticalUpdatedAt ? new Date(item.opticalUpdatedAt) : null,
          dataSources: item.dataSources ?? ['SNMP'],
        },
      })));
      if (samples.length) {
        await tx.interfaceOpticalSample.createMany({
          data: samples.map((sample) => ({
            interfaceId: sample.interfaceId,
            timestamp: new Date(sample.timestamp),
            rxPowerDbm: sample.rxPowerDbm,
            txPowerDbm: sample.txPowerDbm,
            opticalLanes: opticalLanesToDb(sample.opticalLanes),
          })),
        });
      }
    });
  }

  async getInterfaceOpticalThresholds(deviceId: string): Promise<InterfaceOpticalThresholdRecord[]> {
    const rows = await this.prisma.interface.findMany({
      where: { deviceId },
      select: {
        id: true,
        opticalThresholds: true,
        opticalThresholdSource: true,
        opticalThresholdsUpdatedAt: true,
        opticalThresholdsRefreshAfter: true,
      },
    });
    return rows.map((row) => ({
      interfaceId: row.id,
      thresholds: parseOpticalThresholdsV1(row.opticalThresholds),
      source: isOpticalThresholdSource(row.opticalThresholdSource)
        ? row.opticalThresholdSource
        : null,
      updatedAt: row.opticalThresholdsUpdatedAt,
      refreshAfter: row.opticalThresholdsRefreshAfter,
    }));
  }

  async updateInterfaceOpticalThresholds(
    deviceId: string,
    entries: InterfaceOpticalThresholdUpdateInput[],
  ): Promise<void> {
    if (!entries.length) return;
    await this.prisma.$transaction(entries.map((entry) => this.prisma.interface.updateMany({
      where: { deviceId, id: entry.interfaceId },
      data: {
        opticalThresholds: entry.thresholds === null
          ? Prisma.DbNull
          : (entry.thresholds as unknown as Prisma.InputJsonValue),
        opticalThresholdSource: entry.source,
        opticalThresholdsUpdatedAt: entry.updatedAt,
        opticalThresholdsRefreshAfter: entry.refreshAfter,
      },
    })));
  }

  async getRecentInterfaceOccurrenceRows(since: Date): Promise<InterfaceOccurrenceRow[]> {
    const rows = await this.prisma.interfaceMetricSample.findMany({
      where: {
        timestamp: { gte: since },
        OR: [
          { fcsErrorsDelta: { gt: 0n } },
          { inDiscardsDelta: { gt: 0n } },
          { outDiscardsDelta: { gt: 0n } },
        ],
      },
      orderBy: { timestamp: 'desc' },
      take: 5_000,
      select: {
        interfaceId: true,
        timestamp: true,
        fcsErrorsDelta: true,
        inDiscardsDelta: true,
        outDiscardsDelta: true,
        interface: {
          select: {
            name: true,
            alias: true,
            description: true,
            ifIndex: true,
            device: { select: { id: true, name: true, displayName: true } },
          },
        },
      },
    });
    return rows.map((row) => ({
      interfaceId: row.interfaceId,
      deviceId: row.interface.device.id,
      deviceName: row.interface.device.displayName || row.interface.device.name,
      interfaceName: row.interface.name,
      interfaceDescription: row.interface.description,
      interfaceAlias: row.interface.alias,
      ifIndex: fromDbIfIndex(row.interface.ifIndex),
      timestamp: row.timestamp,
      fcsErrorsDelta: row.fcsErrorsDelta,
      inDiscardsDelta: row.inDiscardsDelta,
      outDiscardsDelta: row.outDiscardsDelta,
    }));
  }

  async getRecentInterfaceOpticalSamples(
    deviceId: string,
    since: Date,
  ): Promise<InterfaceOpticalWindowRow[]> {
    const rows = await this.prisma.interfaceOpticalSample.findMany({
      where: { timestamp: { gte: since }, interface: { deviceId } },
      orderBy: { timestamp: 'asc' },
      select: {
        interfaceId: true,
        timestamp: true,
        rxPowerDbm: true,
        txPowerDbm: true,
        opticalLanes: true,
      },
    });
    return rows.map((row) => ({
      interfaceId: row.interfaceId,
      timestamp: row.timestamp,
      rxPowerDbm: row.rxPowerDbm,
      txPowerDbm: row.txPowerDbm,
      opticalLanes: opticalLanesFromDb(row.opticalLanes) ?? [],
    }));
  }

  async getLatestCounterSnapshots(hostId: string): Promise<Map<number, InterfaceCounterSnapshot>> {
    const rows = await this.prisma.$queryRaw<Array<LatestMetricRow & { ifIndex: bigint | number }>>(Prisma.sql`
      SELECT
        i."ifIndex" AS "ifIndex",
        s."interfaceId" AS "interfaceId",
        s."timestamp" AS "timestamp",
        s."inOctets" AS "inOctets",
        s."outOctets" AS "outOctets",
        s."counterWidth" AS "counterWidth",
        s."counterSource" AS "counterSource",
        s."rxBps" AS "rxBps",
        s."txBps" AS "txBps",
        s."inErrors" AS "inErrors",
        s."outErrors" AS "outErrors",
        s."inDiscards" AS "inDiscards",
        s."outDiscards" AS "outDiscards",
        s."fcsErrors" AS "fcsErrors",
        s."operStatus"::text AS "operStatus"
      FROM "Interface" i
      JOIN "Device" d ON d."id" = i."deviceId"
      JOIN LATERAL (
        SELECT
          m."interfaceId",
          m."timestamp",
          m."inOctets",
          m."outOctets",
          m."counterWidth",
          m."counterSource",
          m."rxBps",
          m."txBps",
          m."inErrors",
          m."outErrors",
          m."inDiscards",
          m."outDiscards",
          m."fcsErrors",
          m."operStatus"
        FROM "InterfaceMetricSample" m
        WHERE m."interfaceId" = i."id"
        ORDER BY m."timestamp" DESC
        LIMIT 1
      ) s ON TRUE
      WHERE i."deviceId" = ${hostId}
        AND NOT (
          i."name" LIKE '<pppoe-%'
          OR (upper(COALESCE(d."vendor", '')) LIKE '%JUNIPER%' AND i."name" ~ '^pp0\\.[0-9]+$')
        )
    `);
    return new Map(rows.map((row) => [fromDbIfIndex(row.ifIndex), {
      interfaceId: row.interfaceId,
      ifIndex: fromDbIfIndex(row.ifIndex),
      timestamp: row.timestamp,
      inOctets: row.inOctets,
      outOctets: row.outOctets,
      counterWidth: row.counterWidth === 32 || row.counterWidth === 64 ? row.counterWidth : null,
      counterSource: row.counterSource ?? null,
      inErrors: row.inErrors,
      outErrors: row.outErrors,
      inDiscards: row.inDiscards,
      outDiscards: row.outDiscards,
      fcsErrors: row.fcsErrors,
    }]));
  }

  /**
   * Amostras recentes do device para o motor de alarmes, na ordem em que foram
   * persistidas (os deltas sao por par consecutivo — nunca o bruto sozinho).
   */
  async getRecentInterfaceMetricSamples(
    deviceId: string,
    since: Date,
  ): Promise<InterfaceMetricWindowRow[]> {
    return this.prisma.interfaceMetricSample.findMany({
      where: {
        timestamp: { gte: since },
        interface: {
          deviceId,
          name: { not: { startsWith: '<pppoe-' } },
          NOT: { AND: [{ name: { startsWith: 'pp0.' } }, { device: { vendor: { contains: 'juniper', mode: 'insensitive' } } }] },
        },
      },
      orderBy: [{ interfaceId: 'asc' }, { timestamp: 'asc' }],
      take: 20_000,
      select: {
        interfaceId: true,
        timestamp: true,
        inErrors: true,
        outErrors: true,
        inDiscards: true,
        outDiscards: true,
        inErrorsDelta: true,
        outErrorsDelta: true,
        inDiscardsDelta: true,
        outDiscardsDelta: true,
        fcsErrors: true,
        fcsErrorsDelta: true,
      },
    });
  }

  async saveInterfaceMetricSamples(hostId: string, samples: InterfaceMetricSampleInput[]): Promise<void> {
    if (!samples.length) return;
    // Confirma que o host existe/pertence ao escopo antes de gravar (a interface já é do host).
    await this.prisma.$transaction(async (tx) => {
      const host = await tx.device.findUnique({ where: { id: hostId }, select: { id: true } });
      if (!host) throw new Error(`Host não encontrado: ${hostId}`);
      await tx.interfaceMetricSample.createMany({ data: samples.map(toInterfaceMetricSampleRow) });
    });
  }

  async saveSnmpPoll(hostId: string, deviceSample: DeviceMetricSampleInput, samples: InterfaceMetricSampleInput[]): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      await tx.device.update({
        where: { id: hostId },
        data: {
          lastPollingAt: deviceSample.timestamp,
          ...(deviceSample.uptimeSeconds !== undefined ? { uptimeSeconds: deviceSample.uptimeSeconds } : {}),
          ...(deviceSample.cpuPercent !== undefined ? { cpuPercent: deviceSample.cpuPercent } : {}),
          status: 'UP',
        },
      });
      await tx.deviceMetricSample.create({
        data: {
          deviceId: hostId,
          timestamp: deviceSample.timestamp,
          ...(deviceSample.uptimeSeconds !== undefined ? { uptimeSeconds: deviceSample.uptimeSeconds } : {}),
          ...(deviceSample.sysName !== undefined ? { sysName: deviceSample.sysName } : {}),
          ...(deviceSample.sysDescr !== undefined ? { sysDescr: deviceSample.sysDescr } : {}),
          ...(deviceSample.sysObjectId !== undefined ? { sysObjectId: deviceSample.sysObjectId } : {}),
        },
      });
      if (samples.length) {
        await tx.interfaceMetricSample.createMany({
          data: samples.map(toInterfaceMetricSampleRow),
        });
      }
    });
  }

  /**
   * Limite de tráfego da interface resolvido pela MESMA evidência de capacidade usada na escrita
   * (`resolveInterfaceCapacityEvidence`). Para interface física com speedBps explícito o resultado
   * não depende do inventário; para as demais (lógicas, subinterfaces, speedBps ausente) a soma
   * física do equipamento é carregada uma vez.
   */
  private async trafficLimitForInterface(iface: {
    name: string;
    speedBps: bigint | null;
    deviceId: string;
  }): Promise<number | null> {
    const explicit = iface.speedBps !== null && iface.speedBps > 0n;
    if (explicit && !isVlanLogicalName(iface.name)) {
      return resolveInterfaceCapacityEvidence(iface).limitBps;
    }
    const interfaces = await this.prisma.interface.findMany({
      where: { deviceId: iface.deviceId },
      select: { name: true, speedBps: true },
    });
    return resolveInterfaceCapacityEvidence(iface, { interfaces }).limitBps;
  }

  async getInterfaceHistory(interfaceId: string, period: HistoryPeriod): Promise<MetricPoint[]> {
    const [rows, iface] = await Promise.all([
      this.prisma.interfaceMetricSample.findMany({
        where: { interfaceId, timestamp: { gte: historyStart(period) }, quarantinedAt: null },
        orderBy: { timestamp: 'asc' },
      }),
      this.prisma.interface.findUnique({
        where: { id: interfaceId },
        select: { speedBps: true, name: true, deviceId: true },
      }),
    ]);
    const limitBps = iface ? await this.trafficLimitForInterface(iface) : null;
    return aggregateMetricHistory(usableMetricPoints(rows, limitBps), period);
  }

  async getInterfaceHistoryRange(interfaceId: string, plan: HistoryRangePlan): Promise<InterfaceHistoryRange | null> {
    const iface = await this.prisma.interface.findUnique({
      where: { id: interfaceId },
      select: { speedBps: true, name: true, deviceId: true },
    });
    if (!iface) return null;
    const limitBps = await this.trafficLimitForInterface(iface);
    const response = (
      availableFrom: Date | null,
      points: MetricPoint[],
      skipped: Array<{ from: Date; to: Date }> = [],
    ): InterfaceHistoryRange => ({
      source: plan.source,
      bucketSeconds: plan.bucketMs === null ? null : plan.bucketMs / 1000,
      from: new Date(plan.fromMs).toISOString(),
      to: new Date(plan.toMs).toISOString(),
      requestedFrom: new Date(plan.requestedFromMs).toISOString(),
      requestedTo: new Date(plan.requestedToMs).toISOString(),
      availableFrom: availableFrom?.toISOString() ?? null,
      skipped: skipped.map((range) => ({ from: range.from.toISOString(), to: range.to.toISOString() })),
      points,
    });
    if (plan.source === 'HOURLY') {
      const result = await readHourlyRange(new PrismaRetentionDb(this.prisma as never), {
        interfaceId,
        fromMs: plan.fromMs,
        toMs: plan.toMs,
        bucketMs: plan.bucketMs ?? 3_600_000,
        originMs: plan.originMs,
      });
      return response(result.availableFrom, result.points, result.skipped);
    }
    const [rows, first] = await Promise.all([
      this.prisma.interfaceMetricSample.findMany({
        where: { interfaceId, timestamp: { gte: new Date(plan.fromMs), lte: new Date(plan.toMs) }, quarantinedAt: null },
        orderBy: { timestamp: 'asc' },
      }),
      this.prisma.interfaceMetricSample.findFirst({
        where: { interfaceId },
        orderBy: { timestamp: 'asc' },
        select: { timestamp: true },
      }),
    ]);
    return response(
      first?.timestamp ?? null,
      aggregateMetricHistoryByBucket(usableMetricPoints(rows, limitBps), plan.bucketMs, true),
    );
  }

  async getInterfaceOpticalHistory(
    interfaceId: string,
    period: HistoryPeriod,
  ): Promise<OpticalHistoryPoint[]> {
    const rows = await this.prisma.interfaceOpticalSample.findMany({
      where: { interfaceId, timestamp: { gte: historyStart(period) } },
      orderBy: { timestamp: 'asc' },
    });
    return aggregateOpticalHistory(rows.map((row) => ({
      timestamp: row.timestamp.toISOString(),
      rxPowerDbm: row.rxPowerDbm,
      txPowerDbm: row.txPowerDbm,
      opticalLanes: opticalLanesFromDb(row.opticalLanes) ?? [],
    })), period);
  }

  async getInterfaceMetrics(interfaceId: string): Promise<Record<string, number | string> | null> {
    /**
     * Guard READ-SIDE: pega o sample mais recente VÁLIDO. Se o topo for um spike
     * fisicamente impossível ou uma linha de rebase, volta para o anterior
     * válido — nunca devolve o valor inválido nem `null` havendo anterior bom.
     */
    const rows = await this.prisma.interfaceMetricSample.findMany({
      where: { interfaceId },
      orderBy: { timestamp: 'desc' },
      take: 500,
      include: { interface: { select: { speedBps: true, name: true, deviceId: true } } },
    });
    const limitBps = rows[0]?.interface ? await this.trafficLimitForInterface(rows[0].interface) : null;
    const row = pickLatestUsableTrafficSampleWithinLimit(rows, limitBps);
    if (!row) return null;
    const speedBps = safeNumber(row.interface.speedBps);
    return {
      timestamp: row.timestamp.toISOString(),
      rxBps: row.rxBps,
      txBps: row.txBps,
      rxUtilization: speedBps > 0 ? (row.rxBps / speedBps) * 100 : 0,
      txUtilization: speedBps > 0 ? (row.txBps / speedBps) * 100 : 0,
      rxErrors: safeNumber(row.inErrorsDelta),
      txErrors: safeNumber(row.outErrorsDelta),
      rxDiscards: safeNumber(row.inDiscardsDelta),
      txDiscards: safeNumber(row.outDiscardsDelta),
      rxErrorsTotal: safeNumber(row.inErrors),
      txErrorsTotal: safeNumber(row.outErrors),
      rxDiscardsTotal: safeNumber(row.inDiscards),
      txDiscardsTotal: safeNumber(row.outDiscards),
      operStatus: row.operStatus,
    };
  }

  /**
   * Última amostra utilizável por interface.
   *
   * `InterfaceMetricSample` é particionada por dia em `timestamp`. Sem limite
   * de tempo no predicado o planejador não elimina nenhuma partição: cada
   * interface faz um index scan em cada uma (3 027 × 42 buscas de índice na
   * IMPLANTAR, ~5,8 s). A consulta recente restringe a janela a 24 h (com teto
   * de +1 dia para o pruning descartar as partições futuras) e resolve as
   * interfaces com coleta recente investigando só as partições da janela.
   *
   * Interface sem amostra utilizável na janela (coleta parada, interface fora
   * do ar, última amostra sentinela ou spike) cai na consulta sem janela, que
   * percorre o histórico inteiro como antes. O resultado é exatamente o mesmo:
   * a última amostra utilizável em todo o histórico — métricas antigas
   * continuam aparecendo quando não há coleta recente.
   */
  private async loadLatestMetrics(interfaceIds: string[]): Promise<Map<string, LatestMetricRow>> {
    if (!interfaceIds.length) return new Map();
    const recent = await this.loadLatestMetricsQuery(interfaceIds, true);
    const pending = interfaceIds.filter((id) => !recent.has(id));
    if (!pending.length) return recent;
    const older = await this.loadLatestMetricsQuery(pending, false);
    for (const [id, row] of older) recent.set(id, row);
    return recent;
  }

  private async loadLatestMetricsQuery(interfaceIds: string[], recentOnly: boolean): Promise<Map<string, LatestMetricRow>> {
    if (!interfaceIds.length) return new Map();
    const windowFilter = recentOnly
      ? Prisma.sql`AND m."timestamp" >= (now() AT TIME ZONE 'utc') - interval '24 hours'
          AND m."timestamp" < (now() AT TIME ZONE 'utc') + interval '1 day'`
      : Prisma.empty;
    const rows = await this.prisma.$queryRaw<LatestMetricRow[]>(Prisma.sql`
      SELECT
        i."id" AS "interfaceId",
        s."timestamp" AS "timestamp",
        s."inOctets" AS "inOctets",
        s."outOctets" AS "outOctets",
        s."rxBps" AS "rxBps",
        s."txBps" AS "txBps",
        s."inErrors" AS "inErrors",
        s."outErrors" AS "outErrors",
        s."inDiscards" AS "inDiscards",
        s."outDiscards" AS "outDiscards",
        s."inErrorsDelta" AS "inErrorsDelta",
        s."outErrorsDelta" AS "outErrorsDelta",
        s."inDiscardsDelta" AS "inDiscardsDelta",
        s."outDiscardsDelta" AS "outDiscardsDelta",
        s."fcsErrors" AS "fcsErrors",
        s."operStatus"::text AS "operStatus"
      FROM "Interface" i
      JOIN LATERAL (
        SELECT
          m."timestamp",
          m."inOctets",
          m."outOctets",
          m."rxBps",
          m."txBps",
          m."inErrors",
          m."outErrors",
          m."inDiscards",
          m."outDiscards",
          m."inErrorsDelta",
          m."outErrorsDelta",
          m."inDiscardsDelta",
          m."outDiscardsDelta",
          m."fcsErrors",
          m."operStatus"
        FROM "InterfaceMetricSample" m
        WHERE m."interfaceId" = i."id"
          ${windowFilter}
          AND (${Prisma.raw(USABLE_TRAFFIC_SAMPLE_SQL)})
        ORDER BY m."timestamp" DESC
        LIMIT 1
      ) s ON TRUE
      WHERE i."id" IN (${Prisma.join(interfaceIds)})
    `);
    return new Map(rows.map((row) => [row.interfaceId, row]));
  }

  /**
   * `sysName` da amostra mais recente de cada equipamento.
   *
   * Substitui o `include: { metricSamples: { orderBy: timestamp desc, take: 1 } }`:
   * nesse formato o Prisma busca TODAS as amostras dos equipamentos e descarta
   * todas menos uma — na VNT eram 1,48 M linhas por chamada de `/api/hosts`;
   * aqui sao ~669 k (IMPLANTAR) / ~548 k (SPEEDYWAY). O LATERAL usa o indice
   * (deviceId, timestamp) e devolve no maximo uma linha por equipamento.
   * Mesma semantica: array vazio quando o equipamento nao tem amostra, e
   * `[{ sysName: null }]` quando a amostra mais recente tem sysName nulo.
   */
  private async loadLatestDeviceSysNames(deviceIds: string[]): Promise<Map<string, string | null>> {
    if (!deviceIds.length) return new Map();
    const rows = await this.prisma.$queryRaw<Array<{ deviceId: string; sysName: string | null }>>(Prisma.sql`
      SELECT
        d."id" AS "deviceId",
        s."sysName" AS "sysName"
      FROM "Device" d
      JOIN LATERAL (
        SELECT m."sysName"
        FROM "DeviceMetricSample" m
        WHERE m."deviceId" = d."id"
        ORDER BY m."timestamp" DESC
        LIMIT 1
      ) s ON TRUE
      WHERE d."id" IN (${Prisma.join(deviceIds)})
    `);
    return new Map(rows.map((row) => [row.deviceId, row.sysName]));
  }

  private toHostRecord(device: {
    id: string; name: string; displayName: string; hostname: string; ip: string; managementIp: string;
    vendor: string | null; model: string | null; description: string; notes: string; origin: string; status: string;
    deviceType: string; site: string | null; source: string; discoveryMethod: string; useZabbix: boolean;
    zabbixHostId: string | null; zabbixHostName: string | null; zabbixInterfaceId: string | null; zabbixIp: string | null;
    sshEnabled: boolean; sshHost: string | null; sshPort: number; sshUsername: string | null; sshAuthentication: string | null;
    sshContextCommand: string | null;
    snmpEnabled: boolean; snmpVersion: string | null; snmpHost: string | null; snmpPort: number; snmpUsername: string | null;
    snmpSecurityLevel: string | null; snmpAuthProtocol: string | null; snmpPrivacyProtocol: string | null;
    lastPollingAt: Date | null; lastDiscoveryAt: Date | null; uptimeSeconds: bigint | null; cpuPercent: number | null;
    memoryPercent: number | null; pppSupported: boolean; pppOnline: number; pppUpdatedAt: Date | null; pppSource: string | null;
    bgpMonitoringEnabled: boolean; bgpLocalAs: bigint | null;
    snmpCredentialId: string | null; sshCredentialId: string | null; createdAt: Date; updatedAt: Date;
    mapNodes: Array<{ mapId: string }>;
    sourceHealth: Array<{ source: string; state: string; lastSuccess: Date | null; lastFailure: Date | null; lastErrorSafe: string | null }>;
    metricSamples: Array<{ sysName: string | null }>;
    interfaces: Array<{
      id: string; deviceId: string; name: string; alias: string | null; description: string | null; ifIndex: bigint | number | string;
      mac: string | null; mtu: number | null; speedBps: bigint | null; adminStatus: string; operStatus: string;
      rxPowerDbm: number | null; txPowerDbm: number | null; opticalLanes: unknown;
      opticalLaneSource: string | null; opticalLanesUpdatedAt: Date | null;
      opticalSource: string | null; opticalUpdatedAt: Date | null;
      opticalThresholds: unknown; opticalThresholdSource: string | null;
      opticalThresholdsUpdatedAt: Date | null; opticalThresholdsRefreshAfter: Date | null;
      rxItemId: string | null; txItemId: string | null; statusItemId: string | null; inErrorsItemId: string | null;
      outErrorsItemId: string | null; inDiscardsItemId: string | null; outDiscardsItemId: string | null; dataSources: unknown;
      metricSamples: Array<{
        timestamp: Date; rxBps: number; txBps: number; inErrors: bigint; outErrors: bigint;
        inDiscards: bigint; outDiscards: bigint; inErrorsDelta: bigint; outErrorsDelta: bigint;
        inDiscardsDelta: bigint; outDiscardsDelta: bigint;
      }>;
    }>;
  }): HostRecord {
    const health = new Map(device.sourceHealth.map((item) => [item.source, item]));
    const sourceHealth = Object.fromEntries(
      (['ZABBIX', 'SSH', 'SNMP'] as SourceKind[]).map((source) => {
        const row = health.get(source);
        return [source, row
          ? {
              state: row.state,
              lastSuccess: row.lastSuccess?.toISOString() ?? null,
              lastFailure: row.lastFailure?.toISOString() ?? null,
              lastErrorSafe: row.lastErrorSafe,
            }
          : source === 'ZABBIX'
            ? device.useZabbix ? configuredHealth() : disabledHealth()
            : source === 'SSH'
              ? device.sshEnabled ? configuredHealth() : disabledHealth()
              : device.snmpEnabled ? configuredHealth() : disabledHealth()];
      }),
    ) as HostRecord['sourceHealth'];

    const interfaces: NetworkInterface[] = device.interfaces
      .filter((item) => !isDynamicPppoeSessionInterface(item))
      .map((item) => {
      const sample = item.metricSamples[0];
      const speedBps = safeNumber(item.speedBps);
      const rxBps = sample?.rxBps ?? 0;
      const txBps = sample?.txBps ?? 0;
      return {
        id: item.id,
        deviceId: item.deviceId,
        name: normalizeLegacySnmpText(item.name),
        alias: normalizeLegacySnmpText(item.alias ?? ''),
        description: normalizeLegacySnmpText(item.description ?? ''),
        ifIndex: fromDbIfIndex(item.ifIndex),
        mac: item.mac ?? '',
        mtu: item.mtu ?? 0,
        speedBps,
        adminStatus: item.adminStatus === 'UP' ? 'UP' : 'DOWN',
        operStatus: statusFromDb(item.operStatus),
        rxBps,
        txBps,
        rxUtilization: speedBps > 0 ? (rxBps / speedBps) * 100 : 0,
        txUtilization: speedBps > 0 ? (txBps / speedBps) * 100 : 0,
        rxErrors: safeNumber(sample?.inErrorsDelta),
        txErrors: safeNumber(sample?.outErrorsDelta),
        rxDiscards: safeNumber(sample?.inDiscardsDelta),
        txDiscards: safeNumber(sample?.outDiscardsDelta),
        rxErrorsTotal: safeNumber(sample?.inErrors),
        txErrorsTotal: safeNumber(sample?.outErrors),
        rxDiscardsTotal: safeNumber(sample?.inDiscards),
        txDiscardsTotal: safeNumber(sample?.outDiscards),
        telemetryAvailable: Boolean(sample),
        telemetryUpdatedAt: sample?.timestamp.toISOString() ?? null,
        rxPowerDbm: item.rxPowerDbm,
        txPowerDbm: item.txPowerDbm,
        opticalLanes: opticalLanesFromDb(item.opticalLanes),
        opticalLaneSource: item.opticalLaneSource === 'SNMP' || item.opticalLaneSource === 'SSH'
          ? item.opticalLaneSource
          : null,
        opticalLanesUpdatedAt: item.opticalLanesUpdatedAt?.toISOString() ?? null,
        opticalSource: item.opticalSource === 'SNMP' || item.opticalSource === 'SSH' ? item.opticalSource : null,
        opticalUpdatedAt: item.opticalUpdatedAt?.toISOString() ?? null,
        opticalThresholds: parseOpticalThresholdsV1(item.opticalThresholds),
        opticalThresholdSource: isOpticalThresholdSource(item.opticalThresholdSource)
          ? item.opticalThresholdSource
          : null,
        opticalThresholdsUpdatedAt: item.opticalThresholdsUpdatedAt?.toISOString() ?? null,
        rxItemId: item.rxItemId,
        txItemId: item.txItemId,
        statusItemId: item.statusItemId,
        inErrorsItemId: item.inErrorsItemId,
        outErrorsItemId: item.outErrorsItemId,
        inDiscardsItemId: item.inDiscardsItemId,
        outDiscardsItemId: item.outDiscardsItemId,
        dataSources: Array.isArray(item.dataSources)
          ? (item.dataSources as Array<'ZABBIX' | 'SNMP' | 'SSH' | 'DEMO'>)
          : ['SNMP'],
      };
    });

    const mapIds = device.mapNodes.map((node) => node.mapId);
    return {
      id: device.id,
      name: device.name,
      displayName: device.displayName,
      hostname: device.hostname,
      ip: device.ip,
      managementIp: device.managementIp,
      vendor: device.vendor ?? '',
      model: device.model ?? '',
      status: device.status as HostRecord['status'],
      deviceType: device.deviceType as HostRecord['deviceType'],
      site: device.site ?? '',
      source: device.source as HostRecord['source'],
      discoveryMethod: device.discoveryMethod as HostRecord['discoveryMethod'],
      uptimeSeconds: safeNumber(device.uptimeSeconds),
      ...(device.cpuPercent === null ? {} : { cpuPercent: device.cpuPercent }),
      ...(device.memoryPercent === null ? {} : { memoryPercent: device.memoryPercent }),
      pppSupported: device.pppSupported,
      pppOnline: device.pppOnline,
      pppUpdatedAt: device.pppUpdatedAt?.toISOString() ?? null,
      pppSource: device.pppSource === 'SNMP_HUAWEI'
        || device.pppSource === 'SNMP_MIKROTIK'
        || device.pppSource === 'SNMP_JUNIPER'
        ? device.pppSource
        : null,
      bgpMonitoringEnabled: device.bgpMonitoringEnabled,
      bgpLocalAs: device.bgpLocalAs === null ? null : device.bgpLocalAs.toString(),
      updatedAt: device.updatedAt.toISOString(),
      interfaces,
      description: device.description,
      notes: device.notes,
      origin: device.origin as HostRecord['origin'],
      useZabbix: device.useZabbix,
      zabbix: device.useZabbix ? {
        hostId: device.zabbixHostId ?? '', hostName: device.zabbixHostName ?? '', primaryInterfaceId: device.zabbixInterfaceId ?? '', ip: device.zabbixIp ?? device.managementIp,
      } : null,
      sshEnabled: device.sshEnabled,
      ssh: device.sshEnabled ? {
        host: device.sshHost ?? device.managementIp,
        port: device.sshPort,
        username: device.sshUsername ?? '',
        credentialConfigured: Boolean(device.sshCredentialId),
        authenticationType: device.sshAuthentication === 'PRIVATE_KEY' ? 'PRIVATE_KEY' : 'PASSWORD',
        contextCommand: device.sshContextCommand,
      } : null,
      snmpEnabled: device.snmpEnabled,
      snmp: device.snmpEnabled ? {
        version: (device.snmpVersion ?? 'SNMP_V2C') as NonNullable<HostRecord['snmp']>['version'],
        host: device.snmpHost ?? device.managementIp,
        port: device.snmpPort,
        username: device.snmpUsername ?? '',
        securityLevel: (device.snmpSecurityLevel ?? 'NO_AUTH_NO_PRIV') as NonNullable<HostRecord['snmp']>['securityLevel'],
        authProtocol: device.snmpAuthProtocol as NonNullable<HostRecord['snmp']>['authProtocol'],
        privacyProtocol: device.snmpPrivacyProtocol as NonNullable<HostRecord['snmp']>['privacyProtocol'],
        credentialConfigured: Boolean(device.snmpCredentialId),
      } : null,
      sourceHealth,
      lastPollingAt: device.lastPollingAt?.toISOString() ?? null,
      lastDiscoveryAt: device.lastDiscoveryAt?.toISOString() ?? null,
      detectedHostname: device.metricSamples[0]?.sysName ?? null,
      mapIds,
      mapCount: mapIds.length,
      createdAt: device.createdAt.toISOString(),
    };
  }

  private interfaceCreateData(item: NetworkInterface) {
    return {
      name: item.name,
      alias: item.alias || null,
      description: item.description || null,
      ifIndex: toDbIfIndex(item.ifIndex),
      mac: item.mac || null,
      mtu: item.mtu || null,
      speedBps: BigInt(Math.max(0, Math.trunc(item.speedBps))),
      adminStatus: item.adminStatus,
      operStatus: item.operStatus,
      rxPowerDbm: item.rxPowerDbm ?? null,
      txPowerDbm: item.txPowerDbm ?? null,
      opticalLanes: opticalLanesToDb(item.opticalLanes),
      opticalLaneSource: item.opticalLaneSource ?? null,
      opticalLanesUpdatedAt: item.opticalLanesUpdatedAt
        ? new Date(item.opticalLanesUpdatedAt)
        : null,
      opticalSource: item.opticalSource ?? null,
      opticalUpdatedAt: item.opticalUpdatedAt ? new Date(item.opticalUpdatedAt) : null,
      rxItemId: item.rxItemId ?? null,
      txItemId: item.txItemId ?? null,
      statusItemId: item.statusItemId ?? null,
      inErrorsItemId: item.inErrorsItemId ?? null,
      outErrorsItemId: item.outErrorsItemId ?? null,
      inDiscardsItemId: item.inDiscardsItemId ?? null,
      outDiscardsItemId: item.outDiscardsItemId ?? null,
      dataSources: item.dataSources ?? ['SNMP'],
    };
  }

  private interfaceUpdateData(
    item: NetworkInterface,
    existing?: {
      name: string; alias: string | null; description: string | null; mac: string | null;
      mtu: number | null; speedBps: bigint | null; rxPowerDbm: number | null; txPowerDbm: number | null;
      opticalLanes: unknown; opticalLaneSource: string | null; opticalLanesUpdatedAt: Date | null;
      opticalSource: string | null; opticalUpdatedAt: Date | null; dataSources: unknown;
      operStatus: InterfaceStatus;
    },
  ) {
    const validText = (value: string): boolean => {
      const trimmed = value.trim();
      return Boolean(trimmed) && !/^\d+(?:,\d+)+$/.test(trimmed);
    };
    const existingSources = Array.isArray(existing?.dataSources)
      ? existing.dataSources as NetworkInterface['dataSources']
      : [];
    const existingOpticalLanes = opticalLanesFromDb(existing?.opticalLanes);
    return {
      ...this.interfaceCreateData(item),
      // Discovery refreshes metadata but must never overwrite a valid
      // operStatus baseline: transitions are detected by comparing the
      // previous persisted status against the fresh poll in
      // `updateInterfaceStatuses`. UNKNOWN (interface reconciliada ausente)
      // pode ser recuperado pela descoberta quando a interface reaparece.
      operStatus: existing?.operStatus && existing.operStatus !== 'UNKNOWN'
        ? existing.operStatus
        : item.operStatus,
      name: validText(item.name) ? item.name : existing?.name ?? item.name,
      alias: validText(item.alias) ? item.alias : existing?.alias ?? null,
      description: validText(item.description) ? item.description : existing?.description ?? null,
      mac: item.mac || existing?.mac || null,
      mtu: item.mtu > 0 ? item.mtu : existing?.mtu ?? null,
      speedBps: item.speedBps > 0
        ? BigInt(Math.trunc(item.speedBps))
        : existing?.speedBps ?? 0n,
      rxPowerDbm: item.rxPowerDbm ?? existing?.rxPowerDbm ?? null,
      txPowerDbm: item.txPowerDbm ?? existing?.txPowerDbm ?? null,
      opticalLanes: opticalLanesToDb(item.opticalLanes?.length ? item.opticalLanes : existingOpticalLanes),
      opticalLaneSource: item.opticalLaneSource ?? existing?.opticalLaneSource ?? null,
      opticalLanesUpdatedAt: item.opticalLanesUpdatedAt
        ? new Date(item.opticalLanesUpdatedAt)
        : existing?.opticalLanesUpdatedAt ?? null,
      opticalSource: item.opticalSource ?? existing?.opticalSource ?? null,
      opticalUpdatedAt: item.opticalUpdatedAt
        ? new Date(item.opticalUpdatedAt)
        : existing?.opticalUpdatedAt ?? null,
      dataSources: [...new Set([...(existingSources ?? []), ...(item.dataSources ?? ['SNMP'])])],
    };
  }

  private assertCredentialEncryption(input: CreateHostInput | UpdateHostInput): void {
    if (!this.vault) {
      const ssh = input.ssh;
      const snmp = input.snmp;
      if (ssh?.password || snmp?.community || snmp?.authPassword || snmp?.privacyPassword) {
        throw new CredentialEncryptionUnavailableError();
      }
    }
  }

  private encryptSnmp(input: NonNullable<CreateHostInput['snmp']>): Buffer<ArrayBuffer> {
    if (!this.vault) throw new CredentialEncryptionUnavailableError();
    return this.vault.encrypt({
      version: input.version,
      ...(input.community ? { community: input.community } : {}),
      ...(input.authPassword ? { authPassword: input.authPassword } : {}),
      ...(input.privacyPassword ? { privacyPassword: input.privacyPassword } : {}),
    });
  }

  private encryptSsh(password: string): Buffer<ArrayBuffer> {
    if (!this.vault) throw new CredentialEncryptionUnavailableError();
    return this.vault.encrypt({ type: 'PASSWORD', password });
  }

  private async createSnmpCredential(
    tx: Parameters<Parameters<PrismaClient['$transaction']>[0]>[0],
    _hostId: string,
    hostname: string,
    input: CreateHostInput['snmp'],
  ): Promise<string | null> {
    if (!input.enabled || (!input.community && !input.authPassword && !input.privacyPassword)) return null;
    const credential = await tx.snmpCredential.create({
      data: {
        name: `${hostname} SNMP`,
        version: input.version,
        port: input.port,
        encryptedPayload: this.encryptSnmp(input),
      },
    });
    return credential.id;
  }

  private async createSshCredential(
    tx: Parameters<Parameters<PrismaClient['$transaction']>[0]>[0],
    _hostId: string,
    hostname: string,
    input: CreateHostInput['ssh'],
  ): Promise<string | null> {
    if (!input.enabled || !input.password) return null;
    const credential = await tx.sshCredential.create({
      data: {
        name: `${hostname} SSH`,
        port: input.port ?? 22,
        username: input.username,
        encryptedPayload: this.encryptSsh(input.password),
      },
    });
    return credential.id;
  }

  private async upsertSourceState(
    tx: Parameters<Parameters<PrismaClient['$transaction']>[0]>[0],
    hostId: string,
    source: SourceKind,
    enabled: boolean,
  ): Promise<void> {
    await tx.deviceSourceHealth.upsert({
      where: { deviceId_source: { deviceId: hostId, source } },
      create: { deviceId: hostId, source, state: enabled ? 'CONFIGURED' : 'DISABLED' },
      update: { state: enabled ? 'CONFIGURED' : 'DISABLED', lastErrorSafe: null },
    });
  }
}

export function createPrismaHostRepository(vault: CredentialVault | null): PrismaHostRepository {
  return new PrismaHostRepository(prismaClient, vault);
}
