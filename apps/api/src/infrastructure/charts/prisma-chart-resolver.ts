/**
 * Resolvedor de inventário do módulo GRÁFICOS (somente leitura).
 *
 * Traduz seletores declarativos (hostname/interface) em IDs reais da instalação, sem expor IP de gerência,
 * credenciais nem dados de outra operadora. A consulta é sempre limitada pela instalação/banco ativo.
 */
import type {
  ChartResolveRequest,
  ChartResolveResponse,
  ChartResolvedDevice,
  ChartResolvedInterface,
  ChartResolveInterfaceSelector,
} from '@gmj/shared';
import { isDynamicPppoeSessionInterface } from '@gmj/shared';
import type { PrismaClient } from '../../generated/prisma/index.js';
import type { ChartResolver } from './chart-source';

const DEVICE_SELECT = {
  id: true,
  hostname: true,
  displayName: true,
  vendor: true,
  model: true,
  site: true,
  status: true,
  lastPollingAt: true,
  pppSupported: true,
  pppOnline: true,
  pppUpdatedAt: true,
} as const;

const INTERFACE_SELECT = {
  id: true,
  deviceId: true,
  name: true,
  alias: true,
  description: true,
  speedBps: true,
  operStatus: true,
  adminStatus: true,
  rxPowerDbm: true,
  txPowerDbm: true,
  opticalUpdatedAt: true,
  device: { select: { hostname: true, vendor: true, model: true } },
} as const;

type DeviceRow = {
  id: string;
  hostname: string;
  displayName: string;
  vendor: string | null;
  model: string | null;
  site: string | null;
  status: string;
  lastPollingAt: Date | null;
  pppSupported: boolean;
  pppOnline: number;
  pppUpdatedAt: Date | null;
};

type InterfaceRow = {
  id: string;
  deviceId: string;
  name: string;
  alias: string | null;
  description: string | null;
  speedBps: bigint | null;
  operStatus: string;
  adminStatus: string;
  rxPowerDbm: number | null;
  txPowerDbm: number | null;
  opticalUpdatedAt: Date | null;
  device: { hostname: string; vendor: string | null; model: string | null };
};

const selectorKey = (hostname: string, name: string) => `${hostname}\u0000${name}`;

function unique(values: readonly string[]): string[] {
  return [...new Set(values.filter((value) => value.length > 0))];
}

function uniqueSelectors(selectors: readonly ChartResolveInterfaceSelector[] | undefined): ChartResolveInterfaceSelector[] {
  const seen = new Set<string>();
  const out: ChartResolveInterfaceSelector[] = [];
  for (const selector of selectors ?? []) {
    const key = selectorKey(selector.hostname, selector.name);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ hostname: selector.hostname, name: selector.name });
  }
  return out;
}

export class PrismaChartResolver implements ChartResolver {
  constructor(private readonly prisma: PrismaClient) {}

  async resolve(request: ChartResolveRequest): Promise<ChartResolveResponse> {
    const requestedDevices = unique(request.devices ?? []);
    const selectors = uniqueSelectors(request.interfaces);
    const selectorHostnames = selectors.map((selector) => selector.hostname);
    const hostnames = unique([...requestedDevices, ...selectorHostnames]);

    const deviceRows = hostnames.length
      ? ((await this.prisma.device.findMany({
          where: { hostname: { in: hostnames } },
          select: DEVICE_SELECT,
        })) as DeviceRow[])
      : [];
    const byHostname = new Map(deviceRows.map((row) => [row.hostname, row]));

    const devices: ChartResolvedDevice[] = requestedDevices.flatMap((selector) => {
      const row = byHostname.get(selector);
      if (!row) return [];
      return [
        {
          selector,
          id: row.id,
          hostname: row.hostname,
          displayName: row.displayName || null,
          vendor: row.vendor,
          model: row.model,
          site: row.site,
          status: row.status,
          lastPollingAt: row.lastPollingAt?.toISOString() ?? null,
          pppSupported: row.pppSupported,
          pppOnline: row.pppSupported ? row.pppOnline : null,
          pppUpdatedAt: row.pppUpdatedAt?.toISOString() ?? null,
        },
      ];
    });

    const deviceIds = [...new Set(selectors.map((selector) => byHostname.get(selector.hostname)?.id).filter((id): id is string => Boolean(id)))];
    const names = unique(selectors.map((selector) => selector.name));
    const interfaceRows =
      deviceIds.length && names.length
        ? ((await this.prisma.interface.findMany({
            where: { deviceId: { in: deviceIds }, name: { in: names } },
            select: INTERFACE_SELECT,
          })) as InterfaceRow[])
        : [];
    const bySelector = new Map(
      interfaceRows
        .filter((row) => !isDynamicPppoeSessionInterface(row))
        .map((row) => [selectorKey(row.device.hostname, row.name), row]),
    );

    const interfaces: ChartResolvedInterface[] = [];
    const missingInterfaces: ChartResolveInterfaceSelector[] = [];
    for (const selector of selectors) {
      const row = bySelector.get(selectorKey(selector.hostname, selector.name));
      if (!row) {
        missingInterfaces.push(selector);
        continue;
      }
      interfaces.push({
        selector,
        id: row.id,
        deviceId: row.deviceId,
        hostname: row.device.hostname,
        name: row.name,
        alias: row.alias,
        speedBps: row.speedBps === null ? null : Number(row.speedBps),
        operStatus: row.operStatus,
        adminStatus: row.adminStatus,
        rxPowerDbm: row.rxPowerDbm,
        txPowerDbm: row.txPowerDbm,
        opticalUpdatedAt: row.opticalUpdatedAt?.toISOString() ?? null,
      });
    }

    return {
      operator: '',
      devices,
      interfaces,
      missing: {
        devices: requestedDevices.filter((hostname) => !byHostname.has(hostname)),
        interfaces: missingInterfaces,
      },
    };
  }
}
