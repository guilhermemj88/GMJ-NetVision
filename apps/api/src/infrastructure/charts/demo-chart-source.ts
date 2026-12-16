/**
 * Fonte de DEMONSTRAÇÃO do módulo GRÁFICOS (`DEMO_MODE`): séries sintéticas determinísticas sobre os hosts de demonstração.
 * Simula a cadência da coleta e uma janela diária SEM coleta (02:10–02:40 UTC), para que a interface mostre lacunas reais.
 * Nunca é usada com banco de produção.
 */
import type {
  ChartResolveRequest,
  ChartResolveResponse,
  ChartResolvedDevice,
  ChartResolvedInterface,
  ChartResolveInterfaceSelector,
  HostRecord,
} from '@gmj/shared';
import type {
  BgpBucket,
  BgpPeerTarget,
  ChartInventory,
  ChartResolver,
  ChartSeriesSource,
  ChartSourceCapabilities,
  ChartWindow,
  DeviceTarget,
  GaugeBucket,
  InterfaceTarget,
  OpticalBucket,
  Page,
  PageRequest,
  TrafficBucket,
  TrafficHourlyResult,
} from './chart-source';

const DAY_MS = 86_400_000;
const SAMPLE_MS = 60_000;
const GAP_START_MS = (2 * 60 + 10) * 60_000;
const GAP_END_MS = (2 * 60 + 40) * 60_000;

function seed(id: string): number {
  let hash = 2166136261;
  for (const char of id) hash = Math.imul(hash ^ char.charCodeAt(0), 16777619);
  return (hash >>> 0) / 4294967295;
}

/** Quantas amostras simuladas caem no intervalo (fora da janela sem coleta). */
function samplesIn(t: number, bucketMs: number): number {
  let count = 0;
  const step = Math.max(SAMPLE_MS, Math.floor(bucketMs / 60));
  for (let at = t; at < t + bucketMs; at += step) {
    const ofDay = ((at % DAY_MS) + DAY_MS) % DAY_MS;
    if (ofDay < GAP_START_MS || ofDay >= GAP_END_MS) count += 1;
  }
  return Math.round((count * step) / SAMPLE_MS);
}

function* buckets(window: ChartWindow): Generator<{ t: number; samples: number }> {
  const now = Date.now();
  for (let t = window.fromMs; t < Math.min(window.toMs, now); t += window.bucketMs) {
    const samples = samplesIn(t, window.bucketMs);
    if (samples > 0) yield { t, samples };
  }
}

/** Curva diária (0..1) com pico às 21 h UTC−3. */
function daily(t: number, phase: number): number {
  const hour = (((t / 3_600_000 - 3) % 24) + 24) % 24;
  return 0.55 + 0.4 * Math.sin(((hour - 15 + phase * 4) / 24) * 2 * Math.PI);
}

const DEFAULT_SPEED = 10_000_000_000;

export class DemoChartSource implements ChartSeriesSource, ChartInventory, ChartResolver {
  constructor(private readonly listHostsFn: () => Promise<HostRecord[]>) {}

  private async hosts(): Promise<HostRecord[]> {
    return this.listHostsFn();
  }

  private traffic(interfaceId: string, window: ChartWindow, speed: number): TrafficBucket[] {
    const s = seed(interfaceId);
    const out: TrafficBucket[] = [];
    for (const { t, samples } of buckets(window)) {
      const base = daily(t, s) * speed * (0.15 + 0.5 * s);
      const tx = base * (0.25 + 0.2 * s);
      out.push({
        t,
        samples,
        rxAvg: base,
        rxMin: base * 0.82,
        rxMax: base * 1.18,
        txAvg: tx,
        txMin: tx * 0.8,
        txMax: tx * 1.2,
        rxErrors: (Math.floor(t / 3_600_000) % 17 === 0 ? 3 : 0) * samples,
        txErrors: 0,
        rxDiscards: Math.floor(s * 3) * (samples > 0 ? 1 : 0),
        txDiscards: 0,
      });
    }
    return out;
  }

  private async speedOf(interfaceId: string): Promise<number> {
    return (await this.getInterface(interfaceId))?.speedBps ?? DEFAULT_SPEED;
  }

  async trafficRaw(interfaceId: string, window: ChartWindow): Promise<TrafficBucket[]> {
    return this.traffic(interfaceId, window, await this.speedOf(interfaceId));
  }

  async trafficHourly(interfaceId: string, window: ChartWindow): Promise<TrafficHourlyResult> {
    return { buckets: this.traffic(interfaceId, window, await this.speedOf(interfaceId)), skipped: [] };
  }

  async optical(interfaceId: string, window: ChartWindow): Promise<OpticalBucket[]> {
    const s = seed(interfaceId);
    return [...buckets(window)].map(({ t, samples }) => {
      const rx = -6 - 6 * s + 0.4 * Math.sin(t / 7_200_000);
      const tx = -2 - s;
      return {
        t,
        rx: { t, samples, avg: rx, min: rx - 0.3, max: rx + 0.3 },
        tx: { t, samples, avg: tx, min: tx - 0.1, max: tx + 0.1 },
      };
    });
  }

  async bgpPeer(peerId: string, window: ChartWindow): Promise<BgpBucket[]> {
    const s = seed(peerId);
    const prefixes = Math.round(900_000 + 50_000 * s);
    return [...buckets(window)].map(({ t, samples }) => ({
      t,
      samples,
      prefixes: { t, samples, avg: prefixes, min: prefixes - 120, max: prefixes + 120 },
      establishedPercent: 100,
    }));
  }

  async deviceUptime(deviceId: string, window: ChartWindow): Promise<GaugeBucket[]> {
    const bootAt = Date.now() - (20 + Math.floor(seed(deviceId) * 200)) * DAY_MS;
    return [...buckets(window)]
      .filter(({ t }) => t >= bootAt)
      .map(({ t, samples }) => {
        const uptime = (t - bootAt) / 1000;
        return { t, samples, avg: uptime, min: uptime, max: uptime + window.bucketMs / 1000 };
      });
  }

  async pppOnlineHistory(deviceId: string, window: ChartWindow): Promise<GaugeBucket[]> {
    const host = (await this.hosts()).find((item) => item.id === deviceId);
    if (!host?.pppSupported) return [];
    return [...buckets(window)].map(({ t, samples }) => {
      const value = Math.round((host.pppOnline || 1000) * (0.85 + 0.15 * daily(t, 0)));
      return { t, samples, avg: value, min: value - 15, max: value + 15 };
    });
  }

  async capabilities(): Promise<ChartSourceCapabilities> {
    return { hourlyTraffic: true, pppoeHistoryTable: true, demo: true, virtualInterfaces: false };
  }

  // ---- inventário ----

  private toDevice(host: HostRecord): DeviceTarget {
    return {
      id: host.id,
      hostname: host.hostname,
      displayName: host.displayName || null,
      site: host.site || null,
      vendor: host.vendor || null,
      model: host.model || null,
      cpuPercent: host.cpuPercent ?? null,
      lastPollingAt: host.lastPollingAt ? new Date(host.lastPollingAt) : null,
      pppSupported: host.pppSupported,
      pppOnline: host.pppSupported ? host.pppOnline : null,
      pppUpdatedAt: host.pppUpdatedAt ? new Date(host.pppUpdatedAt) : null,
    };
  }

  private toInterface(host: HostRecord, iface: HostRecord['interfaces'][number]): InterfaceTarget {
    return {
      id: iface.id,
      name: iface.name,
      alias: iface.alias || null,
      description: (iface as { description?: string | null }).description ?? null,
      deviceDisplayName: host.displayName || null,
      speedBps: iface.speedBps > 0 ? iface.speedBps : null,
      deviceId: host.id,
      hostname: host.hostname,
      site: host.site || null,
    };
  }

  async getInterface(id: string): Promise<InterfaceTarget | null> {
    for (const host of await this.hosts()) {
      const iface = host.interfaces.find((item) => item.id === id);
      if (iface) return this.toInterface(host, iface);
    }
    return null;
  }

  async getDevice(id: string): Promise<DeviceTarget | null> {
    const host = (await this.hosts()).find((item) => item.id === id);
    return host ? this.toDevice(host) : null;
  }

  async getBgpPeer(): Promise<BgpPeerTarget | null> {
    return null;
  }

  async listSites(page: PageRequest): Promise<Page<{ site: string; devices: number }>> {
    const counts = new Map<string, number>();
    for (const host of await this.hosts()) if (host.site) counts.set(host.site, (counts.get(host.site) ?? 0) + 1);
    const all = [...counts.entries()]
      .filter(([site]) => !page.q || site.toLowerCase().includes(page.q.toLowerCase()))
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([site, devices]) => ({ site, devices }));
    return { items: all.slice(page.offset, page.offset + page.limit), total: all.length };
  }

  async listHosts(page: PageRequest & { site?: string; ids?: string[] }): Promise<Page<DeviceTarget>> {
    const q = page.q?.toLowerCase();
    const all = (await this.hosts())
      .filter((host) => !page.site || host.site === page.site)
      .filter((host) => !page.ids?.length || page.ids.includes(host.id))
      .filter((host) => !q || host.hostname.toLowerCase().includes(q) || (host.displayName ?? '').toLowerCase().includes(q))
      .sort((left, right) => left.hostname.localeCompare(right.hostname))
      .map((host) => this.toDevice(host));
    return { items: all.slice(page.offset, page.offset + page.limit), total: all.length };
  }

  async listInterfaces(page: PageRequest & { deviceIds: string[]; ids?: string[] }): Promise<Page<InterfaceTarget>> {
    const q = page.q?.toLowerCase();
    const all = (await this.hosts())
      .filter((host) => !page.deviceIds.length || page.deviceIds.includes(host.id))
      .flatMap((host) => host.interfaces.map((iface) => ({ host, iface })))
      .filter(({ iface }) => !page.ids?.length || page.ids.includes(iface.id))
      .filter(({ host, iface }) => {
        if (!q) return true;
        const description = String((iface as { description?: string | null }).description ?? '');
        return (
          iface.name.toLowerCase().includes(q) ||
          (iface.alias ?? '').toLowerCase().includes(q) ||
          description.toLowerCase().includes(q) ||
          host.hostname.toLowerCase().includes(q) ||
          (host.displayName ?? '').toLowerCase().includes(q)
        );
      })
      .map(({ host, iface }) => this.toInterface(host, iface));
    return { items: all.slice(page.offset, page.offset + page.limit), total: all.length };
  }

  async listBgpPeers(): Promise<Page<BgpPeerTarget>> {
    return { items: [], total: 0 };
  }

  async resolve(request: ChartResolveRequest): Promise<ChartResolveResponse> {
    const hosts = await this.hosts();
    const byHostname = new Map(hosts.map((host) => [host.hostname, host]));
    const requestedDevices = [...new Set((request.devices ?? []).filter(Boolean))];
    const devices: ChartResolvedDevice[] = [];
    for (const selector of requestedDevices) {
      const host = byHostname.get(selector);
      if (!host) continue;
      devices.push({
        selector,
        id: host.id,
        hostname: host.hostname,
        displayName: host.displayName || null,
        vendor: host.vendor || null,
        model: host.model || null,
        site: host.site || null,
        status: host.status,
        lastPollingAt: host.lastPollingAt,
        pppSupported: host.pppSupported,
        pppOnline: host.pppSupported ? host.pppOnline : null,
        pppUpdatedAt: host.pppUpdatedAt,
      });
    }
    const seenInterfaces = new Set<string>();
    const selectors: ChartResolveInterfaceSelector[] = [];
    for (const selector of request.interfaces ?? []) {
      const key = `${selector.hostname}\u0000${selector.name}`;
      if (seenInterfaces.has(key)) continue;
      seenInterfaces.add(key);
      selectors.push({ hostname: selector.hostname, name: selector.name });
    }
    const interfaces: ChartResolvedInterface[] = [];
    const missingInterfaces: ChartResolveInterfaceSelector[] = [];
    for (const selector of selectors) {
      const host = byHostname.get(selector.hostname);
      const iface = host?.interfaces.find((item) => item.name === selector.name);
      if (!host || !iface) {
        missingInterfaces.push(selector);
        continue;
      }
      interfaces.push({
        selector,
        id: iface.id,
        deviceId: host.id,
        hostname: host.hostname,
        name: iface.name,
        alias: iface.alias || null,
        speedBps: iface.speedBps > 0 ? iface.speedBps : null,
        operStatus: iface.operStatus,
        adminStatus: iface.adminStatus,
        rxPowerDbm: iface.rxPowerDbm ?? null,
        txPowerDbm: iface.txPowerDbm ?? null,
        opticalUpdatedAt: iface.opticalUpdatedAt ?? null,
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
