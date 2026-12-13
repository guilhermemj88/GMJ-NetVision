import { describe, expect, it } from 'vitest';
import {
  PPPOE_FRESHNESS_WINDOW_MS,
  PPPOE_FRESHNESS_WINDOWS_SECONDS,
  PPPOE_MAX_OFFSET,
  buildPppoeClassification,
  buildPppoeRoleEvidence,
  clampPppoeLimit,
  clampPppoeOffset,
  filterPppoeHosts,
  isPppoeReadingFresh,
  maskIpAddress,
  maskMacAddress,
  maskPppoeSessionIdentifiers,
  maskSubscriberId,
  pppoeFreshnessRange,
  pppoeFreshnessWindowMs,
  pppoeFreshnessWindowsSeconds,
  pppoePagination,
  pppoeReadingAgeSeconds,
  pppoeSummaryAvailability,
  resolvePppoeDeviceRole,
  summarizePppoeDevices,
  toPppoeDeviceSummary,
  type PppoeRoleConfirmation,
} from './pppoe';
import type { HostRecord } from './types';

function confirm(
  deviceId: string,
  role: 'CONCENTRATOR' | 'OTHER',
  evidence: string | null = null,
): PppoeRoleConfirmation {
  return {
    deviceId,
    role,
    confirmedBy: 'operador',
    confirmedAt: '2026-12-11T12:00:00.000Z',
    evidence,
  };
}

function summaryOf(
  item: HostRecord,
  role: 'CONCENTRATOR' | 'OTHER' | 'UNKNOWN' = 'CONCENTRATOR',
  now = 0,
) {
  const confirmation = role === 'UNKNOWN' ? null : confirm(item.id, role);
  return toPppoeDeviceSummary(
    item,
    resolvePppoeDeviceRole(item, confirmation),
    now,
  );
}

function host(id: string, overrides: Partial<HostRecord> = {}): HostRecord {
  return {
    id,
    name: id,
    hostname: id,
    ip: '10.0.0.1',
    vendor: 'Huawei',
    model: 'NE40E-X8A',
    status: 'UP',
    deviceType: 'router',
    site: 'POA',
    source: 'MANUAL',
    discoveryMethod: 'SNMP',
    uptimeSeconds: 0,
    pppSupported: true,
    pppOnline: 0,
    pppUpdatedAt: new Date().toISOString(),
    pppSource: 'SNMP_HUAWEI',
    updatedAt: '',
    interfaces: [],
    displayName: id,
    managementIp: '10.0.0.1',
    description: '',
    notes: '',
    origin: 'MANUAL',
    useZabbix: false,
    zabbix: null,
    sshEnabled: false,
    ssh: null,
    snmpEnabled: true,
    snmp: {
      version: 'SNMP_V2C',
      host: '10.0.0.1',
      port: 161,
      username: '',
      securityLevel: 'NO_AUTH_NO_PRIV',
      authProtocol: null,
      privacyProtocol: null,
      credentialConfigured: true,
    },
    sourceHealth: {
      ZABBIX: { state: 'DISABLED', lastSuccess: null, lastFailure: null, lastErrorSafe: null },
      SSH: { state: 'DISABLED', lastSuccess: null, lastFailure: null, lastErrorSafe: null },
      SNMP: { state: 'CONNECTED', lastSuccess: null, lastFailure: null, lastErrorSafe: null },
    },
    lastPollingAt: null,
    lastDiscoveryAt: null,
    mapIds: [],
    mapCount: 0,
    createdAt: '',
    ...overrides,
  };
}

describe('PPPoE masking', () => {
  it('never returns the full subscriber login', () => {
    expect(maskSubscriberId('joao.silva')).toBe('jo***a');
    expect(maskSubscriberId('joao.silva@isp.com.br')).toBe('jo***a');
    expect(maskSubscriberId('ab')).toBe('***');
    expect(maskSubscriberId('abcd')).toBe('a***');
    expect(maskSubscriberId('')).toBeNull();
    expect(maskSubscriberId(null)).toBeNull();
  });

  it('keeps only the first two IPv4 octets', () => {
    expect(maskIpAddress('187.100.20.30')).toBe('187.100.***.***');
    expect(maskIpAddress('999')).toBe('***');
    expect(maskIpAddress(null)).toBeNull();
  });

  it('masks IPv6 groups and IPv4-mapped addresses', () => {
    expect(maskIpAddress('2001:db8::1')).toBe('2001:db8:***');
    expect(maskIpAddress('::ffff:187.100.20.30')).toBe('::ffff:187.100.***.***');
  });

  it('keeps only the OUI of a MAC address', () => {
    expect(maskMacAddress('aa-bb-cc-dd-ee-ff')).toBe('AA:BB:CC:**:**:**');
    expect(maskMacAddress('AA:BB:CC:DD:EE:FF')).toBe('AA:BB:CC:**:**:**');
    expect(maskMacAddress('xyz')).toBeNull();
    expect(maskMacAddress(null)).toBeNull();
  });

  it('masks every sensitive session identifier at once', () => {
    expect(
      maskPppoeSessionIdentifiers({
        subscriberId: 'cliente01@netvision',
        ipAddress: '187.100.20.30',
        macAddress: 'AA:BB:CC:DD:EE:FF',
      }),
    ).toEqual({
      subscriberIdMasked: 'cl***1',
      ipAddressMasked: '187.100.***.***',
      macAddressMasked: 'AA:BB:CC:**:**:**',
    });
  });
});

describe('PPPoE pagination guards', () => {
  it('clamps limit into the allowed range', () => {
    expect(clampPppoeLimit(undefined)).toBe(50);
    expect(clampPppoeLimit(0)).toBe(1);
    expect(clampPppoeLimit(5_000)).toBe(200);
    expect(clampPppoeLimit(25, 25, 100)).toBe(25);
    expect(clampPppoeLimit(500, 25, 100)).toBe(100);
  });

  it('clamps the offset to the hard ceiling', () => {
    expect(clampPppoeOffset(undefined)).toBe(0);
    expect(clampPppoeOffset(-10)).toBe(0);
    expect(clampPppoeOffset(25)).toBe(25);
    expect(clampPppoeOffset(PPPOE_MAX_OFFSET * 10)).toBe(PPPOE_MAX_OFFSET);
  });

  it('reports hasMore from offset + returned', () => {
    expect(pppoePagination(10, 0, 10, 25).hasMore).toBe(true);
    expect(pppoePagination(10, 20, 5, 25).hasMore).toBe(false);
    expect(pppoePagination(10, 20, 0, 25).hasMore).toBe(true);
  });
});

describe('PPPoE freshness', () => {
  const now = Date.parse('2026-12-11T12:00:00.000Z');

  it('treats readings inside the window as fresh', () => {
    expect(isPppoeReadingFresh('2026-12-11T11:58:00.000Z', now)).toBe(true);
    expect(isPppoeReadingFresh('2026-12-11T11:57:00.000Z', now)).toBe(true);
    expect(isPppoeReadingFresh('2026-12-11T11:56:59.000Z', now)).toBe(false);
    expect(isPppoeReadingFresh(null, now)).toBe(false);
    expect(isPppoeReadingFresh('not-a-date', now)).toBe(false);
  });

  it('uses a three-minute window', () => {
    expect(PPPOE_FRESHNESS_WINDOW_MS).toBe(180_000);
    expect(pppoeReadingAgeSeconds('2026-12-11T11:59:30.000Z', now)).toBe(30);
    expect(pppoeReadingAgeSeconds(null, now)).toBeNull();
  });

  it('uses a wider window for the Juniper subscriber table', () => {
    expect(PPPOE_FRESHNESS_WINDOWS_SECONDS).toEqual({
      SNMP_HUAWEI: 180,
      SNMP_MIKROTIK: 180,
      SNMP_JUNIPER: 660,
    });
    const fiveMinutesAgo = '2026-12-11T11:55:00.000Z';
    expect(isPppoeReadingFresh(fiveMinutesAgo, now, 'SNMP_HUAWEI')).toBe(false);
    expect(isPppoeReadingFresh(fiveMinutesAgo, now, 'SNMP_JUNIPER')).toBe(true);
    // 11 min atrás já passou de dois ciclos de 300 s (janela inclusiva).
    expect(isPppoeReadingFresh('2026-12-11T11:49:00.000Z', now, 'SNMP_JUNIPER')).toBe(true);
    expect(isPppoeReadingFresh('2026-12-11T11:48:59.000Z', now, 'SNMP_JUNIPER')).toBe(false);
  });

  it('honours the per-installation window override', () => {
    // O ciclo real de poll na IMPLANTAR é ~6 min: com 180 s uma leitura saudável
    // apareceria como velha. O override cobre o ciclo real da implantação.
    const fiveMinutesAgo = '2026-12-11T11:55:00.000Z';
    expect(pppoeFreshnessWindowMs('SNMP_HUAWEI')).toBe(180_000);
    expect(pppoeFreshnessWindowMs('SNMP_HUAWEI', { SNMP_HUAWEI: 900 })).toBe(900_000);
    expect(pppoeFreshnessWindowsSeconds({ SNMP_HUAWEI: 900, SNMP_JUNIPER: 1200 })).toEqual({
      SNMP_HUAWEI: 900,
      SNMP_MIKROTIK: 180,
      SNMP_JUNIPER: 1200,
    });
    expect(isPppoeReadingFresh(fiveMinutesAgo, now, 'SNMP_HUAWEI', { SNMP_HUAWEI: 900 })).toBe(
      true,
    );
    // Override inválido não muda a janela padrão.
    expect(pppoeFreshnessWindowMs('SNMP_HUAWEI', { SNMP_HUAWEI: 0 })).toBe(180_000);
    expect(pppoeFreshnessWindowMs('SNMP_HUAWEI', { SNMP_HUAWEI: Number.NaN })).toBe(180_000);
  });

  it('não deixa a janela de uma fonte vazar para as outras', () => {
    // Ajuste só do Juniper (subscriber table) não pode estender Huawei/MikroTik.
    expect(pppoeFreshnessWindowsSeconds({ SNMP_JUNIPER: 1200 })).toEqual({
      SNMP_HUAWEI: 180,
      SNMP_MIKROTIK: 180,
      SNMP_JUNIPER: 1200,
    });
    const fiveMinutesAgo = '2026-12-11T11:55:00.000Z';
    expect(isPppoeReadingFresh(fiveMinutesAgo, now, 'SNMP_MIKROTIK', { SNMP_JUNIPER: 1200 })).toBe(
      false,
    );
    expect(isPppoeReadingFresh(fiveMinutesAgo, now, 'SNMP_HUAWEI', { SNMP_JUNIPER: 1200 })).toBe(
      false,
    );
    // E o ajuste de Huawei/MikroTik não pode estender o Juniper.
    expect(pppoeFreshnessWindowsSeconds({ SNMP_HUAWEI: 900 })).toEqual({
      SNMP_HUAWEI: 900,
      SNMP_MIKROTIK: 180,
      SNMP_JUNIPER: 660,
    });
    expect(isPppoeReadingFresh('2026-12-11T11:55:00.000Z', now, 'SNMP_JUNIPER', {
      SNMP_HUAWEI: 900,
    })).toBe(true);
    expect(isPppoeReadingFresh('2026-12-11T11:48:00.000Z', now, 'SNMP_JUNIPER', {
      SNMP_HUAWEI: 900,
    })).toBe(false);
  });

  it('applies the override to the device summary', () => {
    const ne40 = host('ne40', { pppUpdatedAt: '2026-12-11T11:55:00.000Z' });
    const resolution = resolvePppoeDeviceRole(ne40, confirm('ne40', 'CONCENTRATOR'));
    const strict = toPppoeDeviceSummary(ne40, resolution, now);
    expect(strict.fresh).toBe(false);
    expect(strict.stale).toBe(true);
    expect(strict.freshnessWindowSeconds).toBe(180);
    const relaxed = toPppoeDeviceSummary(ne40, resolution, now, { SNMP_HUAWEI: 900 });
    expect(relaxed.fresh).toBe(true);
    expect(relaxed.stale).toBe(false);
    expect(relaxed.freshnessWindowSeconds).toBe(900);
  });
});

describe('PPPoE role classification', () => {
  it('is UNKNOWN without an explicit confirmation, even for a NE40 named BRAS', () => {
    const resolution = resolvePppoeDeviceRole(
      host('NE40-BRAS-01', { deviceType: 'router', model: 'NE40E-X8A' }),
      null,
    );
    expect(resolution.role).toBe('UNKNOWN');
    expect(resolution.decision).toBe('PENDING');
    expect(resolution.pendingReason).toBe('NOT_CONFIRMED');
    expect(resolution.confirmation).toBeNull();
    // Evidência existe, mas não confirma nada.
    expect(resolution.evidence.join(' | ')).toContain('BNG/BRAS');
    expect(resolution.evidence.join(' | ')).toContain('Huawei de BNG/BRAS');
    expect(resolution.evidence.join(' | ')).toContain('deviceType=router');
  });

  it('never promotes router/edge/core automatically', () => {
    for (const deviceType of ['router', 'edge', 'core'] as const) {
      const resolution = resolvePppoeDeviceRole(
        host('RTR-CORE-01', { deviceType, model: 'NE8000 M4' }),
        null,
      );
      expect(resolution.role).toBe('UNKNOWN');
    }
  });

  it('uses the confirmed assignment as the only source of truth', () => {
    const ne40 = host('NE40-BRAS-01', { deviceType: 'router', model: 'NE40E-X8A' });
    expect(resolvePppoeDeviceRole(ne40, confirm(ne40.id, 'CONCENTRATOR')).role).toBe(
      'CONCENTRATOR',
    );
    const mxPe = host('MX-PE-01', { deviceType: 'router', model: 'MX960', vendor: 'Juniper' });
    expect(resolvePppoeDeviceRole(mxPe, confirm(mxPe.id, 'OTHER')).role).toBe('OTHER');
    const mxBng = host('MX-BNG-01', { deviceType: 'router', model: 'MX960', vendor: 'Juniper' });
    expect(resolvePppoeDeviceRole(mxBng, confirm(mxBng.id, 'CONCENTRATOR')).role).toBe(
      'CONCENTRATOR',
    );
  });

  it('marks everything UNKNOWN and pending when the role schema is missing', () => {
    const resolution = resolvePppoeDeviceRole(host('NE40-BRAS-01'), null, false);
    expect(resolution.role).toBe('UNKNOWN');
    expect(resolution.pendingReason).toBe('ROLE_SCHEMA_PENDING');
  });

  it('exposes vendor-specific evidence without declaring the role', () => {
    expect(buildPppoeRoleEvidence(host('MX-01', { model: 'MX960', vendor: 'Juniper' })).join(' ')).toContain(
      'MX',
    );
    expect(buildPppoeRoleEvidence(host('S6730-MPLS-01', { model: 'S6730-H48X6C' })).join(' ')).toContain(
      'switch de agregação',
    );
    expect(
      buildPppoeRoleEvidence(host('S6750-AGG-01', { model: 'S6750-S24X6C' })).join(' '),
    ).toContain('switch de agregação');
    expect(
      buildPppoeRoleEvidence(host('NE8000-CORE-01', { model: 'NE8000 M4' })).join(' '),
    ).toContain('Huawei de BNG/BRAS');
  });

  it('filters by resolved role and defaults to CONCENTRATOR', () => {
    const hosts = [
      host('NE40-BRAS-01', { deviceType: 'router', pppOnline: 100 }),
      host('S6730-MPLS-01', { deviceType: 'switch', pppOnline: 0 }),
      host('MX-PE-01', { deviceType: 'router', pppOnline: 5, vendor: 'Juniper', model: 'MX960' }),
    ];
    const roleByHostId = new Map<string, 'CONCENTRATOR' | 'OTHER' | 'UNKNOWN'>([
      ['NE40-BRAS-01', 'CONCENTRATOR'],
      ['S6730-MPLS-01', 'OTHER'],
    ]);
    expect(filterPppoeHosts(hosts, { roleByHostId }).map((item) => item.id)).toEqual([
      'NE40-BRAS-01',
    ]);
    expect(
      filterPppoeHosts(hosts, { role: 'UNKNOWN', roleByHostId }).map((item) => item.id),
    ).toEqual(['MX-PE-01']);
    expect(filterPppoeHosts(hosts, { role: 'ALL', roleByHostId })).toHaveLength(3);
    // Sem mapa de confirmações, todos são UNKNOWN: o padrão não devolve ninguém.
    expect(filterPppoeHosts(hosts)).toEqual([]);
  });

  it('accepts the switch as OTHER and keeps it out of the default total', () => {
    const device = summaryOf(
      host('S6730-MPLS-01', { deviceType: 'switch', pppOnline: 0 }),
      'OTHER',
    );
    expect(device.role).toBe('OTHER');
    expect(device.roleDecision).toBe('CONFIRMED');
  });
});

describe('PPPoE summary availability', () => {
  const now = Date.parse('2026-12-11T12:00:00.000Z');

  it('is unavailable when the inventory has no PPP-capable device', () => {
    expect(
      pppoeSummaryAvailability({
        pppCapableDevices: 0,
        roleSchemaReady: true,
        confirmedConcentrators: 0,
        scopedDevices: [],
      }),
    ).toEqual({ available: false, reason: 'NO_PPP_CAPABLE_DEVICE', current: false });
  });

  it('reports ROLE_SCHEMA_PENDING before anything else is decided', () => {
    expect(
      pppoeSummaryAvailability({
        pppCapableDevices: 3,
        roleSchemaReady: false,
        confirmedConcentrators: 0,
        scopedDevices: [],
      }),
    ).toEqual({ available: false, reason: 'ROLE_SCHEMA_PENDING', current: false });
  });

  it('requires an explicit CONCENTRATOR to publish a total', () => {
    expect(
      pppoeSummaryAvailability({
        pppCapableDevices: 3,
        roleSchemaReady: true,
        confirmedConcentrators: 0,
        scopedDevices: [summaryOf(host('a'), 'UNKNOWN', now)],
      }),
    ).toEqual({ available: false, reason: 'NO_CONFIRMED_CONCENTRATOR', current: false });
  });

  it('distinguishes an empty filter result from a device with no reading', () => {
    expect(
      pppoeSummaryAvailability({
        pppCapableDevices: 2,
        roleSchemaReady: true,
        confirmedConcentrators: 2,
        scopedDevices: [],
      }),
    ).toEqual({ available: false, reason: 'NO_MATCH', current: false });

    expect(
      pppoeSummaryAvailability({
        pppCapableDevices: 1,
        roleSchemaReady: true,
        confirmedConcentrators: 1,
        scopedDevices: [summaryOf(host('a', { pppUpdatedAt: null }), 'CONCENTRATOR', now)],
      }),
    ).toEqual({ available: false, reason: 'NO_READING', current: false });
  });

  it('is available but not current when every reading is stale', () => {
    expect(
      pppoeSummaryAvailability({
        pppCapableDevices: 1,
        roleSchemaReady: true,
        confirmedConcentrators: 1,
        scopedDevices: [
          summaryOf(host('a', { pppUpdatedAt: '2026-12-11T10:00:00.000Z' }), 'CONCENTRATOR', now),
        ],
      }),
    ).toEqual({ available: true, reason: null, current: false });
  });

  it('is current when at least one CONCENTRATOR reading is inside the window', () => {
    expect(
      pppoeSummaryAvailability({
        pppCapableDevices: 2,
        roleSchemaReady: true,
        confirmedConcentrators: 1,
        scopedDevices: [
          summaryOf(host('a', { pppUpdatedAt: '2026-12-11T10:00:00.000Z' }), 'CONCENTRATOR', now),
          summaryOf(host('b', { pppUpdatedAt: '2026-12-11T11:59:30.000Z' }), 'CONCENTRATOR', now),
        ],
      }),
    ).toEqual({ available: true, reason: null, current: true });
  });

  it('exposes the freshness window of the source on each device', () => {
    const juniper = summaryOf(
      host('mx', { pppSource: 'SNMP_JUNIPER', pppUpdatedAt: '2026-12-11T11:55:00.000Z' }),
      'CONCENTRATOR',
      now,
    );
    expect(juniper.freshnessWindowSeconds).toBe(660);
    expect(juniper.fresh).toBe(true);
    expect(summaryOf(host('ne', {}), 'CONCENTRATOR', now).freshnessWindowSeconds).toBe(180);
  });
});

describe('PPPoE totals and classification', () => {
  const now = Date.parse('2026-12-11T12:00:00.000Z');

  it('sums only CONCENTRATOR with a fresh valid reading', () => {
    const devices = [
      summaryOf(
        host('ne40', { pppOnline: 100, pppUpdatedAt: '2026-12-11T11:59:30.000Z' }),
        'CONCENTRATOR',
        now,
      ),
      summaryOf(
        host('ne40-second', { pppOnline: 50, pppUpdatedAt: '2026-12-11T11:00:00.000Z' }),
        'CONCENTRATOR',
        now,
      ),
      summaryOf(
        host('mx-pe', { pppOnline: 900, pppUpdatedAt: '2026-12-11T11:59:30.000Z' }),
        'OTHER',
        now,
      ),
      summaryOf(
        host('mx-unknown', { pppOnline: 7_000, pppUpdatedAt: '2026-12-11T11:59:30.000Z' }),
        'UNKNOWN',
        now,
      ),
    ];
    expect(summarizePppoeDevices(devices)).toEqual({
      devices: 4,
      concentratorDevices: 2,
      otherDevices: 1,
      unknownDevices: 1,
      concentratorFresh: 1,
      concentratorStale: 1,
      onlineTotal: 100,
      onlineTotalIncludingStale: 150,
      onlineUnknown: 7_000,
      onlineOther: 900,
    });
    expect(devices[1]?.stale).toBe(true);
    expect(devices[1]?.ageSeconds).toBe(3_600);
  });

  it('exposes UNKNOWN separately with count, reason and evidence', () => {
    const devices = [
      summaryOf(host('ne40', { pppOnline: 100 }), 'CONCENTRATOR', now),
      summaryOf(
        host('mx-pe', { model: 'MX960', vendor: 'Juniper', pppOnline: 5 }),
        'UNKNOWN',
        now,
      ),
      summaryOf(host('sw', { deviceType: 'switch', pppSupported: false }), 'UNKNOWN', now),
    ];
    const classification = buildPppoeClassification(devices, true);
    expect(classification).toMatchObject({
      roleSchemaReady: true,
      concentrators: 1,
      other: 0,
      unknown: 2,
      // Só o UNKNOWN com contador PPP entra na fila de decisão.
      unknownWithPpp: 1,
      pendingTruncated: false,
    });
    expect(classification.pending).toHaveLength(1);
    expect(classification.pending[0]).toMatchObject({
      hostId: 'mx-pe',
      pendingReason: 'NOT_CONFIRMED',
    });
    expect(classification.pending[0]?.evidence.join(' ')).toContain('MX');
  });

  it('reports the schema as not ready when the table is missing', () => {
    const ne40 = host('ne40', { deviceType: 'router', model: 'NE40E-X8A' });
    const pendingDevice = toPppoeDeviceSummary(
      ne40,
      resolvePppoeDeviceRole(ne40, null, false),
      now,
    );
    const classification = buildPppoeClassification([pendingDevice], false);
    expect(classification.roleSchemaReady).toBe(false);
    expect(classification.pending[0]?.pendingReason).toBe('ROLE_SCHEMA_PENDING');
  });

  it('reports the newest and oldest readings of the scope', () => {
    const devices = [
      summaryOf(host('a', { pppUpdatedAt: '2026-12-11T11:59:00.000Z' }), 'CONCENTRATOR', now),
      summaryOf(host('b', { pppUpdatedAt: '2026-12-11T11:58:00.000Z' }), 'CONCENTRATOR', now),
    ];
    expect(pppoeFreshnessRange(devices)).toEqual({
      newestUpdatedAt: '2026-12-11T11:59:00.000Z',
      oldestUpdatedAt: '2026-12-11T11:58:00.000Z',
    });
    expect(pppoeFreshnessRange([])).toEqual({ newestUpdatedAt: null, oldestUpdatedAt: null });
  });
});
