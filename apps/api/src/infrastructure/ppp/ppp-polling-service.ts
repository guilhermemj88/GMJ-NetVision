import { hasNonPppoePppSessionInterface, type HostRecord, type PppSource } from '@gmj/shared';
import type { SnmpProfileIdentity } from '../snmp/profiles/types';
import { selectSnmpProfile } from '../snmp/profiles/catalog';
import type { PppRepository } from './ppp-repository';
import { SnmpLeaseLostError, type SnmpLeaseGuard } from '../snmp/snmp-lease';

export interface PppScalarClient {
  get(
    host: string,
    oids: string[],
    options: { community: string; version: 'v2c'; port: number },
  ): Promise<Array<{ oid: string; value: string | number | Uint8Array }>>;
}

export interface PppPollOutcome {
  supported: boolean | null;
  collectedAt: string;
  error: string | null;
}

function toNonNegativeInteger(value: string | number | Uint8Array | undefined): number | null {
  if (value === undefined) return null;
  let parsed: number;
  if (typeof value === 'number') {
    parsed = value;
  } else if (typeof value === 'string') {
    parsed = Number(value.trim());
  } else {
    parsed = Number(Buffer.from(value).toString('utf8').trim());
  }
  return Number.isFinite(parsed) && parsed >= 0 ? Math.trunc(parsed) : null;
}

function isNoSuchObjectValue(value: string | number | Uint8Array | undefined): boolean {
  if (value === undefined) return false;
  const text = typeof value === 'string'
    ? value
    : value instanceof Uint8Array
      ? Buffer.from(value).toString('utf8')
      : '';
  return /no such (?:object|instance)/i.test(text);
}

function pppSourceFor(vendor: string | undefined): PppSource | null {
  const normalized = (vendor ?? '').toLowerCase();
  if (normalized.includes('mikrotik')) return 'SNMP_MIKROTIK';
  if (normalized.includes('huawei')) return 'SNMP_HUAWEI';
  return null;
}

/**
 * Polls the PPP/PPPoE online counter for a host in the same operational cycle
 * as the rest of the SNMP polling (no independent per-host loop is created).
 *
 * Capability detection is profile based: the selected vendor profile declares
 * the scalar OID when (and only when) it is validated. Only directed SNMP GET
 * is used; periodic WALK of the PPPoE session table is never performed to
 * obtain the total. A timeout or read error is reported as a failure without
 * touching the last valid value; a device whose profile has no validated
 * aggregate OID is marked unsupported (limitation recorded, value not invented).
 */
export class PppPollingService {
  constructor(
    private readonly client: PppScalarClient,
    private readonly repository: PppRepository,
  ) {}

  async poll(
    device: HostRecord,
    community: string,
    identity: SnmpProfileIdentity,
    leaseGuard?: SnmpLeaseGuard,
  ): Promise<PppPollOutcome> {
    const attemptedAt = new Date();
    if (!device.snmpEnabled || !device.snmp?.host || device.snmp.version !== 'SNMP_V2C') {
      return { supported: null, collectedAt: attemptedAt.toISOString(), error: null };
    }

    const profile = selectSnmpProfile(identity);
    const oid = profile.pppOnlineOid;
    if (!oid) {
      if (leaseGuard) await leaseGuard.assertHeld();
      await this.repository.markUnsupported(device.id, attemptedAt);
      return { supported: false, collectedAt: attemptedAt.toISOString(), error: null };
    }

    const source = pppSourceFor(profile.vendor);
    if (!source) {
      if (leaseGuard) await leaseGuard.assertHeld();
      await this.repository.markUnsupported(device.id, attemptedAt);
      return { supported: false, collectedAt: attemptedAt.toISOString(), error: null };
    }

    // RouterOS expõe o total de sessões PPP ativas (PPPoE + PPTP/L2TP/OVPN/SSTP)
    // no OID Cisco-style. Se o inventário monitorado prova a existência de
    // sessões PPP não-PPPoE, o escalar não representa somente PPPoE: registrar
    // a limitação sem inventar um total PPPoE.
    if (profile.id === 'mikrotik' && hasNonPppoePppSessionInterface(device.interfaces)) {
      if (leaseGuard) await leaseGuard.assertHeld();
      await this.repository.markUnsupported(device.id, attemptedAt);
      return {
        supported: false,
        collectedAt: attemptedAt.toISOString(),
        error: 'non-pppoe-ppp-sessions',
      };
    }

    try {
      const rows = await this.client.get(device.snmp.host, [oid], {
        community,
        version: 'v2c',
        port: device.snmp.port,
      });
      if (leaseGuard) await leaseGuard.assertHeld();
      if (rows.length === 0 || isNoSuchObjectValue(rows[0]?.value)) {
        // O agente não implementa o OID (net-snmp filtra NoSuchObject/NoSuchInstance
        // e devolve lista vazia): registrar limitação, nunca zero artificial.
        await this.repository.markUnsupported(device.id, attemptedAt);
        return { supported: false, collectedAt: attemptedAt.toISOString(), error: null };
      }
      const online = toNonNegativeInteger(rows[0]?.value);
      if (online === null) {
        // The device answered but with an invalid value; preserve last valid.
        await this.repository.saveFailure(device.id, attemptedAt, 'Valor PPP inválido via SNMP');
        return { supported: null, collectedAt: attemptedAt.toISOString(), error: 'invalid value' };
      }
      await this.repository.saveReading(device.id, {
        supported: true,
        online,
        source,
        updatedAt: attemptedAt,
      });
      return { supported: true, collectedAt: attemptedAt.toISOString(), error: null };
    } catch (error) {
      if (error instanceof SnmpLeaseLostError) throw error;
      const safeMessage = error instanceof Error ? error.message : 'Falha na coleta PPP via SNMP';
      if (leaseGuard) await leaseGuard.assertHeld();
      await this.repository.saveFailure(device.id, attemptedAt, safeMessage);
      return { supported: null, collectedAt: attemptedAt.toISOString(), error: safeMessage };
    }
  }
}
