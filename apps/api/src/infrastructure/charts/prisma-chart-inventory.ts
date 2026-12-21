/**
 * Alvos e variáveis do módulo GRÁFICOS (POP, equipamento, interface, peer BGP). SOMENTE LEITURA, colunas mínimas:
 * nada de IP de gerência, credenciais, comunidade SNMP ou usuário SSH sai daqui.
 */
import { isDynamicPppoeSessionInterface } from '@gmj/shared';
import type { Prisma, PrismaClient } from '../../generated/prisma/index.js';
import type { BgpPeerTarget, ChartInventory, DeviceTarget, InterfaceTarget, Page, PageRequest } from './chart-source';

const DEVICE_SELECT = {
  id: true,
  hostname: true,
  displayName: true,
  site: true,
  vendor: true,
  model: true,
  cpuPercent: true,
  lastPollingAt: true,
  pppSupported: true,
  pppOnline: true,
  pppUpdatedAt: true,
} as const;

const INTERFACE_SELECT = {
  id: true,
  name: true,
  alias: true,
  description: true,
  speedBps: true,
  deviceId: true,
  device: { select: { hostname: true, displayName: true, site: true, vendor: true, model: true } },
} as const;

const PEER_SELECT = {
  id: true,
  peerAddress: true,
  peerDescription: true,
  deviceId: true,
  device: { select: { hostname: true, site: true } },
} as const;

type DeviceRow = {
  id: string;
  hostname: string;
  displayName: string;
  site: string | null;
  vendor: string | null;
  model: string | null;
  cpuPercent: number | null;
  lastPollingAt: Date | null;
  pppSupported: boolean;
  pppOnline: number;
  pppUpdatedAt: Date | null;
};

type InterfaceRow = {
  id: string;
  name: string;
  alias: string | null;
  description: string | null;
  speedBps: bigint | null;
  deviceId: string;
  device: { hostname: string; displayName: string | null; site: string | null; vendor: string | null; model: string | null };
};

type PeerRow = {
  id: string;
  peerAddress: string;
  peerDescription: string | null;
  deviceId: string;
  device: { hostname: string; site: string | null };
};

const toDevice = (row: DeviceRow): DeviceTarget => ({
  id: row.id,
  hostname: row.hostname,
  displayName: row.displayName || null,
  site: row.site,
  vendor: row.vendor,
  model: row.model,
  cpuPercent: row.cpuPercent,
  lastPollingAt: row.lastPollingAt,
  pppSupported: row.pppSupported,
  pppOnline: row.pppSupported ? row.pppOnline : null,
  pppUpdatedAt: row.pppUpdatedAt,
});

const toInterface = (row: InterfaceRow): InterfaceTarget => ({
  id: row.id,
  name: row.name,
  alias: row.alias,
  description: row.description,
  deviceDisplayName: row.device.displayName,
  speedBps: row.speedBps === null ? null : Number(row.speedBps),
  deviceId: row.deviceId,
  hostname: row.device.hostname,
  site: row.device.site,
});

const toPeer = (row: PeerRow): BgpPeerTarget => ({
  id: row.id,
  peerAddress: row.peerAddress,
  description: row.peerDescription,
  deviceId: row.deviceId,
  hostname: row.device.hostname,
  site: row.device.site,
});

const insensitive = (q: string) => ({ contains: q, mode: 'insensitive' as const });

export class PrismaChartInventory implements ChartInventory {
  constructor(private readonly prisma: PrismaClient) {}

  async getInterface(id: string): Promise<InterfaceTarget | null> {
    const row = await this.prisma.interface.findUnique({ where: { id }, select: INTERFACE_SELECT });
    if (!row || isDynamicPppoeSessionInterface(row)) return null;
    return toInterface(row as InterfaceRow);
  }

  async getDevice(id: string): Promise<DeviceTarget | null> {
    const row = await this.prisma.device.findUnique({ where: { id }, select: DEVICE_SELECT });
    return row ? toDevice(row as DeviceRow) : null;
  }

  async getBgpPeer(id: string): Promise<BgpPeerTarget | null> {
    const row = await this.prisma.bgpPeer.findUnique({ where: { id }, select: PEER_SELECT });
    return row ? toPeer(row as PeerRow) : null;
  }

  async listSites(page: PageRequest): Promise<Page<{ site: string; devices: number }>> {
    // Poucos equipamentos por instalação (dezenas/centenas): agrupar em memória evita SQL específico.
    const rows = await this.prisma.device.findMany({ where: page.q ? { site: insensitive(page.q) } : { site: { not: null } }, select: { site: true } });
    const counts = new Map<string, number>();
    for (const row of rows) if (row.site) counts.set(row.site, (counts.get(row.site) ?? 0) + 1);
    const all = [...counts.entries()].sort(([left], [right]) => left.localeCompare(right)).map(([site, devices]) => ({ site, devices }));
    return { items: all.slice(page.offset, page.offset + page.limit), total: all.length };
  }

  async listHosts(page: PageRequest & { site?: string; ids?: string[] }): Promise<Page<DeviceTarget>> {
    const where = {
      ...(page.site ? { site: page.site } : {}),
      ...(page.ids?.length ? { id: { in: page.ids } } : {}),
      ...(page.q ? { OR: [{ hostname: insensitive(page.q) }, { displayName: insensitive(page.q) }] } : {}),
    };
    const [rows, total] = await Promise.all([
      this.prisma.device.findMany({ where, select: DEVICE_SELECT, orderBy: { hostname: 'asc' }, skip: page.offset, take: page.limit }),
      this.prisma.device.count({ where }),
    ]);
    return { items: (rows as DeviceRow[]).map(toDevice), total };
  }

  async listInterfaces(page: PageRequest & { deviceIds: string[]; ids?: string[] }): Promise<Page<InterfaceTarget>> {
    const baseWhere: Prisma.InterfaceWhereInput = {
      ...(page.deviceIds.length ? { deviceId: { in: page.deviceIds } } : {}),
      ...(page.ids?.length ? { id: { in: page.ids } } : {}),
      ...(page.q
        ? {
            OR: [
              { name: insensitive(page.q) },
              { alias: insensitive(page.q) },
              { description: insensitive(page.q) },
              { device: { hostname: insensitive(page.q) } },
              { device: { displayName: insensitive(page.q) } },
            ],
          }
        : {}),
    };
    const where: Prisma.InterfaceWhereInput = {
      AND: [
        baseWhere,
        { name: { not: { startsWith: '<pppoe-' } } },
        {
          NOT: {
            AND: [
              { name: { startsWith: 'pp0.' } },
              {
                device: {
                  OR: [
                    { vendor: { contains: 'juniper', mode: 'insensitive' } },
                    { model: { contains: 'mx', mode: 'insensitive' } },
                  ],
                },
              },
            ],
          },
        },
      ],
    };
    const [rows, total] = await Promise.all([
      this.prisma.interface.findMany({ where, select: INTERFACE_SELECT, orderBy: [{ deviceId: 'asc' }, { ifIndex: 'asc' }], skip: page.offset, take: page.limit }),
      this.prisma.interface.count({ where }),
    ]);
    return { items: (rows as InterfaceRow[]).map(toInterface), total };
  }

  async listBgpPeers(page: PageRequest & { deviceIds: string[]; ids?: string[] }): Promise<Page<BgpPeerTarget>> {
    const where = {
      ...(page.deviceIds.length ? { deviceId: { in: page.deviceIds } } : {}),
      ...(page.ids?.length ? { id: { in: page.ids } } : {}),
      ...(page.q ? { OR: [{ peerAddress: insensitive(page.q) }, { peerDescription: insensitive(page.q) }] } : {}),
    };
    const [rows, total] = await Promise.all([
      this.prisma.bgpPeer.findMany({ where, select: PEER_SELECT, orderBy: [{ deviceId: 'asc' }, { peerAddress: 'asc' }], skip: page.offset, take: page.limit }),
      this.prisma.bgpPeer.count({ where }),
    ]);
    return { items: (rows as PeerRow[]).map(toPeer), total };
  }
}
