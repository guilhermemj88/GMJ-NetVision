/**
 * Identificacao inteligente de circuitos — resolvedor multi-fabricante, SOMENTE LEITURA.
 *
 * Fontes, em ordem de prioridade:
 *   1. PostgreSQL / inventario persistido (`BgpPeer`, `Device`, `Interface`,
 *      metricas de trafego, alarmes, historico BGP, MPLS L2).
 *   2. Cache compartilhado em processo das consultas SNMP sob demanda (TTL).
 *   3. SNMP direcionado sob demanda (BGP4-V2-MIB-Juniper; IP-MIB; IPV6-MIB),
 *      categoria `AUXILIARY` do governador global, com deduplicacao in-flight.
 *   4. SSH READ-ONLY: NUNCA executado aqui. Quando o operador pedir teste ao
 *      vivo, o resolvedor devolve `answer.recommendedTest` (hostId, operacao,
 *      origem/routing-instance) para chamada explicita a `ssh_read_host`.
 *
 * Nada e inventado: ausencia de fonte => `null`/`UNKNOWN` + nota. Unidade
 * logica nunca e tratada como VLAN confirmada. Redundancia legitima (mesmo
 * rotulo de cliente em circuitos distintos) vira `MULTIPLE_CIRCUITS`;
 * rotulos/evidencias divergentes viram `AMBIGUOUS`.
 */
import { isIP } from 'node:net';
import {
  CIRCUIT_FRESHNESS_POLICY,
  type BgpDashboardPeer,
  type CircuitAddressFamilyEvidence,
  type CircuitAddressField,
  type CircuitAlarmItem,
  type CircuitAlarmsEvidence,
  type CircuitCandidateSummary,
  type CircuitCapacityEvidence,
  type CircuitCapacityField,
  type CircuitCapacityKind,
  type CircuitEncapsulationEvidence,
  type CircuitEvidenceRef,
  type CircuitEvidenceSource,
  type CircuitFreshness,
  type CircuitFreshnessField,
  type CircuitHistoryEvidence,
  type CircuitIntentKind,
  type CircuitInterfaceEvidence,
  type CircuitL2Evidence,
  type CircuitRecommendedTest,
  type CircuitResolution,
  type CircuitResolutionAnswer,
  type CircuitResolutionStatus,
  type CircuitRoutingInstanceEvidence,
  type CircuitSnmpVerification,
  type CircuitTrafficEvidence,
  type CircuitTransportEvidence,
  type CircuitVlanEvidence,
  type HostRecord,
  type MplsVsi,
  type NetworkInterface,
  type ResolvedCircuit,
} from '@gmj/shared';
import type { SnmpClient, SnmpVarBind } from '../domain/ports';
import type { AlarmRepository } from '../infrastructure/alarms/alarm-repository';
import type { BgpRepository } from '../infrastructure/bgp/bgp-repository';
import {
  JUNIPER_PEER_STATE_OID,
  formatIpv6,
  numericOidSuffix,
  parseJuniperPeerIndex,
} from '../infrastructure/bgp/juniper-bgp-snmp';
import type { HostRepository } from '../infrastructure/persistence/host-repository';
import { runWithSnmpCategory } from '../infrastructure/snmp/snmp-governor';

/** IP-MIB `ipAddressEntry` (RFC 4293): .1 ipAddressAddrType .2 ipAddressAddr .3 ipAddressIfIndex .4 ipAddressType. */
export const IP_MIB_IP_ADDRESS_ENTRY = '1.3.6.1.2.1.4.20.1';
export const IP_MIB_IP_ADDRESS_ADDR = `${IP_MIB_IP_ADDRESS_ENTRY}.1`;
export const IP_MIB_IP_ADDRESS_IFINDEX = `${IP_MIB_IP_ADDRESS_ENTRY}.2`;
export const IP_MIB_IP_ADDRESS_NETMASK = `${IP_MIB_IP_ADDRESS_ENTRY}.3`;
export const IP_MIB_ADDRESS_ENTRY = '1.3.6.1.2.1.4.34.1';
export const IP_MIB_ADDRESS_PREFIX_ENTRY = '1.3.6.1.2.1.4.32.1';
/** IPV6-MIB `ipv6AddrEntry` (RFC 2465): .1 ipv6AddrAddress .2 ipv6AddrPfxLength (indice = 16 octetos; sem ifIndex). */
export const IPV6_MIB_ADDR_ENTRY = '1.3.6.1.2.1.55.1.8.1';
export const IPV6_MIB_ADDR_ADDRESS = `${IPV6_MIB_ADDR_ENTRY}.1`;
export const IPV6_MIB_ADDR_PREFIX_LENGTH = `${IPV6_MIB_ADDR_ENTRY}.2`;

/** Teto de walks SNMP por resolucao (protege o governador global contra varredura em massa). */
export const MAX_SNMP_WALKS_PER_RESOLVE = 20;

const LAG_NAME_PATTERN = /^(?:ae|Eth-Trunk|bonding|bond|Port-channel|port-channel|po)\d+$/;

export interface CircuitResolverDeps {
  bgp: Pick<BgpRepository, 'listDashboardPeers'> &
    Partial<Pick<BgpRepository, 'getPeerHistory' | 'listFlapSummary'>>;
  hosts: Pick<HostRepository, 'getHost' | 'getDecryptedSnmpCredentials' | 'searchInterfaces'>;
  alarms?: Pick<AlarmRepository, 'listActive' | 'listHistory'>;
  mpls?: Pick<import('../infrastructure/mpls/mpls-repository').MplsRepository, 'listVsis'>;
  /** Cliente SNMP opcional; ausente = somente dados persistidos. */
  snmp?: SnmpClient;
  now?: () => Date;
  operatorName?: string;
  cache?: CircuitSnmpCache;
}

export interface CircuitResolveInput {
  query?: string;
  peerAddress?: string;
  deviceId?: string;
  /** Filtro de familia (IPV4/IPV6): restringe candidatos; nunca usado como sinonimo de VRF. */
  family?: 'IPV4' | 'IPV6';
  /** TTL do cache SNMP em segundos (0 desliga o cache). Default: politica. */
  cacheSeconds?: number;
}

const MAX_CANDIDATES = 50;

const STOPWORDS = new Set([
  'o', 'a', 'os', 'as', 'um', 'uma', 'de', 'do', 'da', 'dos', 'das', 'no', 'na', 'nos', 'nas',
  'em', 'e', 'para', 'por', 'com', 'que', 'qual', 'quais', 'me', 'favor', 'pinga', 'ping', 'testa',
  'testar', 'circuito', 'circuitos', 'resolve', 'resolver', 'identifica', 'identificar', 'mostra',
  'mostrar', 'existe', 'cliente', 'link', 'links', 'rota', 'conexao', 'conexão', 'ip', 'ipv4',
  'ipv6', 'transporte', 'verifica', 'esta', 'está', 'estao', 'estão', 'transportando', 'trafego',
  'tráfego', 'ativo', 'ativa', 'ativos', 'equipamento', 'vlan', 'entrega', 'desse', 'deste', 'origem',
  'correta', 'peer', 'bgp', 'sao', 'são', 'esse', 'este', 'meu', 'minha', 'se', 'tem', 'ha', 'há',
  'porta', 'pelo', 'pela', 'num', 'numa', 'sobre', 'tudo', 'todos',
]);

export function normalizeText(value: string | null | undefined): string {
  return (value ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
}

export function circuitQueryTokens(query: string | undefined): string[] {
  const all = normalizeText(query).split(/[^a-z0-9]+/).filter((token) => token.length > 0);
  const meaningful = all.filter((token) => token.length >= 2 && !STOPWORDS.has(token));
  return [...new Set(meaningful)];
}

export function detectIntent(query: string | undefined): CircuitIntentKind {
  const text = normalizeText(query);
  if (/\bpinga\b|\bping\b|\btesta\b|\bteste\b|\btraceroute\b/.test(text)) return 'PING';
  if (/ip de transporte|transport ip|endereco de transporte|endereco local|ip local|source/.test(text)) return 'TRANSPORT_IP';
  if (/esta transportando|transportando trafego|tem trafego|com trafego|uso de banda|utilizacao/.test(text)) return 'TRAFFIC_CHECK';
  if (/esta ativo|qual .* ativo|ativo agora|esta ativa|sessao ativa/.test(text)) return 'ACTIVE_CIRCUIT';
  if (/equipamento e a vlan|vlan de entrega|qual vlan|qual equipamento/.test(text)) return 'DELIVERY_EQUIPMENT_VLAN';
  if (/origem .* para testar|origem correta|source para|testar o peer/.test(text)) return 'BGP_TEST_ORIGIN';
  if (/quais .* circuitos|circuitos do|circuitos da|todos os circuitos/.test(text)) return 'LIST_CIRCUITS';
  return 'GENERAL';
}

// ---------------------------------------------------------------------------
// Normalizacao e parse de endereco / mascara / unidade logica
// ---------------------------------------------------------------------------

export function logicalUnitFromName(name: string): {
  parentName: string | null;
  unit: number | null;
  isLogical: boolean;
  isSubinterface: boolean;
} {
  const dot = /^(.+?)\.(\d{1,5})$/.exec(name.trim());
  if (dot && dot[1]) {
    const unit = Number(dot[2]);
    if (!Number.isInteger(unit)) return { parentName: dot[1], unit: null, isLogical: true, isSubinterface: false };
    return { parentName: dot[1], unit, isLogical: true, isSubinterface: unit > 0 };
  }
  return { parentName: null, unit: null, isLogical: false, isSubinterface: false };
}

export function maskToPrefix(mask: string): number | null {
  const parts = mask.split('.');
  if (parts.length !== 4) return null;
  const binary: string[] = [];
  for (const part of parts) {
    const octet = Number(part);
    if (!Number.isInteger(octet) || octet < 0 || octet > 255) return null;
    binary.push(octet.toString(2).padStart(8, '0'));
  }
  const joined = binary.join('');
  if (!/^1*0*$/.test(joined)) return null;
  return (joined.match(/^1*/)?.[0] ?? '').length;
}

export function prefixToMask(prefix: number): string | null {
  if (!Number.isInteger(prefix) || prefix < 0 || prefix > 32) return null;
  const mask = prefix === 0 ? 0 : (~((1 << (32 - prefix)) - 1)) >>> 0;
  return [24, 16, 8, 0].map((shift) => String((mask >>> shift) & 255)).join('.');
}

export function networkOf(address: string, prefix: number): string | null {
  const parts = address.split('.');
  if (parts.length !== 4 || !Number.isInteger(prefix) || prefix < 0 || prefix > 32) return null;
  const octets = parts.map(Number);
  if (octets.some((octet) => !Number.isInteger(octet) || octet < 0 || octet > 255)) return null;
  const value = ((octets[0]! << 24) | (octets[1]! << 16) | (octets[2]! << 8) | octets[3]!) >>> 0;
  const mask = prefix === 0 ? 0 : (~((1 << (32 - prefix)) - 1)) >>> 0;
  const net = (value & mask) >>> 0;
  return [24, 16, 8, 0].map((shift) => String((net >>> shift) & 255)).join('.');
}

export function isPrivateVlanId(value: number): boolean {
  return Number.isInteger(value) && value >= 1 && value <= 4094;
}

// ---------------------------------------------------------------------------
// Cache SNMP compartilhado + deduplicacao in-flight
// ---------------------------------------------------------------------------

interface CacheEntry<T> {
  value: T;
  expiresAt: number;
}

export interface CircuitSnmpCacheStats {
  hits: number;
  misses: number;
  evictions: number;
  inFlightDedup: number;
}

/**
 * Cache em processo (o resolvedor e um por API). A chave inclui host+OID+
 * contexto; `fromCache: true` aparece na resposta como `SNMP_CACHED`. Falha NAO
 * e cacheada. Consultas simultaneas da mesma chave compartilham a MESMA
 * caminhada (`inFlightDedup`) — nunca dois WALKs duplicados para o mesmo
 * equipamento.
 */
export class CircuitSnmpCache {
  private readonly entries = new Map<string, CacheEntry<unknown>>();
  private readonly inFlight = new Map<string, Promise<unknown>>();
  readonly stats: CircuitSnmpCacheStats = { hits: 0, misses: 0, evictions: 0, inFlightDedup: 0 };

  constructor(private readonly maxEntries = 512) {}

  async getOrLoad<T>(
    key: string,
    ttlMs: number,
    loader: () => Promise<T>,
    nowMs: number,
  ): Promise<{ value: T; cached: boolean }> {
    if (ttlMs > 0) {
      const hit = this.entries.get(key);
      if (hit && hit.expiresAt > nowMs) {
        this.stats.hits += 1;
        return { value: hit.value as T, cached: true };
      }
    }
    const running = this.inFlight.get(key) as Promise<T> | undefined;
    if (running) {
      this.stats.inFlightDedup += 1;
      return { value: await running, cached: false };
    }
    this.stats.misses += 1;
    const promise = loader().finally(() => {
      this.inFlight.delete(key);
    });
    this.inFlight.set(key, promise);
    const value = await promise;
    if (ttlMs > 0) {
      this.entries.set(key, { value, expiresAt: nowMs + ttlMs });
      while (this.entries.size > this.maxEntries) {
        const oldest = this.entries.keys().next().value;
        if (oldest === undefined) break;
        this.entries.delete(oldest);
        this.stats.evictions += 1;
      }
    }
    return { value, cached: false };
  }

  clear(): void {
    this.entries.clear();
    this.inFlight.clear();
  }

  /** Leitura sem carga (usada antes de contar o orcamento de walks): conta hit so quando ha entrada valida. */
  peek<T>(key: string, nowMs: number): T | null {
    const hit = this.entries.get(key);
    if (!hit || hit.expiresAt <= nowMs) return null;
    this.stats.hits += 1;
    return hit.value as T;
  }

  get size(): number {
    return this.entries.size;
  }
}

const sharedSnmpCache = new CircuitSnmpCache();

export function getSharedCircuitSnmpCache(): CircuitSnmpCache {
  return sharedSnmpCache;
}

// ---------------------------------------------------------------------------
// Parse das tabelas SNMP (IP-MIB / IPV6-MIB)
// ---------------------------------------------------------------------------

export interface SnmpAddressRow {
  address: string;
  family: 'IPV4' | 'IPV6';
  ifIndex: number | null;
  mask: string | null;
  prefixLength: number | null;
}

function asText(value: SnmpVarBind['value'] | undefined): string | null {
  if (typeof value === 'string') return value.trim() || null;
  if (value instanceof Uint8Array) {
    if (value.length === 4) return Array.from(value).join('.');
    if (value.length === 16) return formatIpv6(Array.from(value));
  }
  return null;
}

function asNumber(value: SnmpVarBind['value'] | undefined): number | null {
  if (typeof value === 'number') return Number.isInteger(value) ? value : null;
  if (typeof value === 'string' && /^\d+$/.test(value.trim())) return Number(value.trim());
  return null;
}

function asAddress(value: SnmpVarBind['value'] | undefined): { address: string; family: 'IPV4' | 'IPV6' } | null {
  if (value instanceof Uint8Array) {
    if (value.length === 4) return { address: Array.from(value).join('.'), family: 'IPV4' };
    if (value.length === 16) {
      const text = asText(value);
      if (text) return { address: text, family: 'IPV6' };
    }
  }
  const text = asText(value);
  if (!text) return null;
  const family = isIP(text);
  if (family === 4) return { address: text, family: 'IPV4' };
  if (family === 6) return { address: text, family: 'IPV6' };
  return null;
}

/**
 * IP-MIB `ipAddrTable` (deprecated, 1.3.6.1.2.1.4.20.1): indice = 4 octetos do
 * IP; o OID de cada coluna e `<entry>.<coluna>.<indice>`. Colunas usadas:
 * 1 ipAdEntAddr, 2 ipAdEntIfIndex, 3 ipAdEntNetMask.
 */
export function parseIpAddressTable(rows: readonly SnmpVarBind[]): SnmpAddressRow[] {
  const entries = new Map<string, { addr?: string; family?: 'IPV4' | 'IPV6'; ifIndex?: number | null; mask?: string }>();
  for (const row of rows) {
    const suffix = numericOidSuffix(row.oid, IP_MIB_IP_ADDRESS_ENTRY);
    if (!suffix || suffix.length < 2) continue;
    const column = suffix[0];
    const key = suffix.slice(1).join('.');
    const current = entries.get(key) ?? {};
    if (column === 1) {
      const addr = asAddress(row.value);
      if (addr) {
        current.addr = addr.address;
        current.family = addr.family;
      }
    } else if (column === 2) {
      current.ifIndex = asNumber(row.value);
    } else if (column === 3) {
      const mask = asText(row.value);
      if (mask) current.mask = mask;
    }
    entries.set(key, current);
  }
  const out: SnmpAddressRow[] = [];
  for (const entry of entries.values()) {
    if (!entry.addr) continue;
    out.push({
      address: entry.addr,
      family: entry.family ?? 'IPV4',
      ifIndex: entry.ifIndex ?? null,
      mask: entry.mask ?? null,
      prefixLength: entry.mask ? maskToPrefix(entry.mask) : null,
    });
  }
  return out;
}

/**
 * IP-MIB `ipAddressTable` (RFC 4293, 1.3.6.1.2.1.4.34.1): cobre IPv4 e IPv6
 * com `ifIndex` direto. Indice = `ipAddressAddrType` (1=IPv4, 2=IPv6) +
 * octetos do endereco; colunas: 1 addrType, 2 addr, 3 ifIndex, 4 type.
 */
export function parseIpAddressTableRfc4293(rows: readonly SnmpVarBind[]): SnmpAddressRow[] {
  const entries = new Map<string, { addr?: string; family?: 'IPV4' | 'IPV6'; ifIndex?: number | null }>();
  for (const row of rows) {
    const suffix = numericOidSuffix(row.oid, IP_MIB_ADDRESS_ENTRY);
    if (!suffix || suffix.length < 3) continue;
    const column = suffix[0];
    const addrType = suffix[1];
    const key = suffix.slice(1).join('.');
    const current = entries.get(key) ?? {};
    if (column === 2) {
      const addr = asAddress(row.value);
      if (addr) {
        current.addr = addr.address;
        current.family = addr.family;
      }
    } else if (column === 3) {
      current.ifIndex = asNumber(row.value);
    } else if (column === 1 && (addrType === 1 || addrType === 2)) {
      current.family = addrType === 1 ? 'IPV4' : 'IPV6';
    }
    entries.set(key, current);
  }
  const out: SnmpAddressRow[] = [];
  for (const entry of entries.values()) {
    if (!entry.addr || entry.ifIndex === null || entry.ifIndex === undefined) continue;
    out.push({
      address: entry.addr,
      family: entry.family ?? (isIP(entry.addr) === 6 ? 'IPV6' : 'IPV4'),
      ifIndex: entry.ifIndex,
      mask: null,
      prefixLength: null,
    });
  }
  return out;
}

/**
 * IPV6-MIB `ipv6AddrTable` (1.3.6.1.2.1.55.1.8.1): indice = 16 octetos do
 * endereco; colunas: 1 ipv6AddrAddress, 2 ipv6AddrPfxLength. Esta tabela NAO
 * tem ifIndex — o vinculo com a interface vem de `ipAddressTable` (RFC 4293).
 */
export function parseIpv6AddressTable(rows: readonly SnmpVarBind[]): SnmpAddressRow[] {
  const entries = new Map<string, { addr?: string; prefixLength?: number | null }>();
  for (const row of rows) {
    const suffix = numericOidSuffix(row.oid, IPV6_MIB_ADDR_ENTRY);
    if (!suffix || suffix.length < 17) continue;
    const column = suffix[0];
    const key = suffix.slice(1, 17).join('.');
    const current = entries.get(key) ?? {};
    if (column === 1) {
      const addr = asAddress(row.value);
      if (addr) current.addr = addr.address;
    } else if (column === 2) {
      current.prefixLength = asNumber(row.value);
    }
    entries.set(key, current);
  }
  const out: SnmpAddressRow[] = [];
  for (const entry of entries.values()) {
    if (!entry.addr) continue;
    const prefix = entry.prefixLength ?? null;
    out.push({
      address: entry.addr,
      family: 'IPV6',
      ifIndex: null,
      mask: null,
      prefixLength: prefix !== null && prefix >= 0 && prefix <= 128 ? prefix : null,
    });
  }
  return out;
}

// ---------------------------------------------------------------------------
// Matching e pontuacao de candidatos
// ---------------------------------------------------------------------------

export interface ScoredPeer {
  peer: BgpDashboardPeer;
  score: number;
  matchedOn: string[];
  labelMatched: boolean;
}

function tokenRegex(token: string): RegExp {
  return new RegExp(`(^|[^a-z0-9])${token.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}([^a-z0-9]|$)`);
}

export function scorePeer(
  peer: BgpDashboardPeer,
  tokens: readonly string[],
  exactAddress: string | null,
): ScoredPeer | null {
  if (exactAddress) {
    if (peer.peerAddress !== exactAddress) return null;
    return { peer, score: 100, matchedOn: ['peerAddress'], labelMatched: false };
  }
  const fields: Array<{ label: string; value: string; weight: number; isLabel: boolean }> = [
    { label: 'peerAddress', value: peer.peerAddress, weight: 5, isLabel: false },
    { label: 'peerDescription', value: peer.peerDescription ?? '', weight: 4, isLabel: true },
    { label: 'displayName', value: peer.displayName ?? '', weight: 3, isLabel: true },
    { label: 'interface.description', value: peer.interface?.description ?? '', weight: 4, isLabel: true },
    { label: 'interface.alias', value: peer.interface?.alias ?? '', weight: 4, isLabel: true },
    { label: 'interface.name', value: peer.interface?.name ?? '', weight: 2, isLabel: false },
  ];
  const normalized = fields.map((field) => ({ ...field, text: normalizeText(field.value) }));
  const matchedOn: string[] = [];
  let score = 0;
  let labelMatched = false;
  for (const token of tokens) {
    const pattern = tokenRegex(token);
    let tokenHit = false;
    for (const field of normalized) {
      if (!field.text) continue;
      // Endereco de peer so casa por IGUALDADE (nunca por prefixo/proximidade de IP).
      const hit = field.label === 'peerAddress' ? field.text === token : pattern.test(field.text) || field.text === token;
      if (hit) {
        tokenHit = true;
        if (field.isLabel) labelMatched = true;
        if (!matchedOn.includes(field.label)) {
          matchedOn.push(field.label);
          score += field.weight;
        }
      }
    }
    if (!tokenHit) return null;
  }
  if (matchedOn.length === 0) return null;
  if (matchedOn.length > 1) score += 2;
  if (peer.established) score += 1;
  return { peer, score, matchedOn, labelMatched };
}

/** Rotulo de cliente do candidato (para distinguir multiplicidade de ambiguidade). */
export function candidateLabel(peer: BgpDashboardPeer): string {
  return normalizeText(
    peer.peerDescription ?? peer.interface?.description ?? peer.interface?.alias ?? peer.displayName,
  );
}

export function summarizeCandidate(scored: ScoredPeer): CircuitCandidateSummary {
  const { peer } = scored;
  return {
    deviceId: peer.deviceId,
    deviceHostname: peer.deviceHostname,
    deviceDisplayName: peer.deviceDisplayName,
    clientLabel: peer.peerDescription ?? peer.displayName ?? null,
    peerAddress: peer.peerAddress,
    interfaceName: peer.interface?.name ?? null,
    interfaceDescription: peer.interface?.description ?? null,
    localAs: peer.localAs,
    remoteAs: peer.remoteAs,
    state: peer.state,
    established: peer.established,
    lastPollingAt: peer.lastPollingAt,
    score: scored.score,
    matchedOn: scored.matchedOn,
  };
}

// ---------------------------------------------------------------------------
// Evidencia de interface / VLAN / transporte / enderecamento / runtime
// ---------------------------------------------------------------------------

function isoOrNull(value: string | null | undefined): string | null {
  if (!value) return null;
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? date.toISOString() : null;
}

function ageSeconds(at: string | null, nowMs: number): number | null {
  if (!at) return null;
  const ms = new Date(at).getTime();
  if (!Number.isFinite(ms)) return null;
  return Math.max(0, Math.round((nowMs - ms) / 1000));
}

export function buildInterfaceEvidence(
  peer: BgpDashboardPeer,
  persisted: NetworkInterface | null,
): CircuitInterfaceEvidence | null {
  const name = peer.interface?.name ?? persisted?.name ?? null;
  if (!name) return null;
  const roles = logicalUnitFromName(name);
  const admin = peer.interface?.adminStatus ?? persisted?.adminStatus ?? null;
  const oper = peer.interface?.operStatus ?? persisted?.operStatus ?? null;
  const evidenceAt = peer.lastPollingAt ?? (persisted ? isoOrNull(persisted.telemetryUpdatedAt) : null);
  return {
    id: peer.interface?.id ?? persisted?.id ?? null,
    name,
    alias: peer.interface?.alias ?? persisted?.alias ?? null,
    description: peer.interface?.description ?? persisted?.description ?? null,
    roles: {
      physicalName: roles.isLogical ? roles.parentName : name,
      logicalName: name,
      parentName: roles.parentName,
      isLogical: roles.isLogical,
      isSubinterface: roles.isSubinterface,
      logicalUnit: roles.unit,
      ifIndex: persisted?.ifIndex ?? null,
      logicalIndex: null,
      ...(roles.isLogical
        ? {
            note: 'Unidade logica e indice logico proprio da CLI (Junos Logical interface ... (Index N)) nao sao persistidos; logicalIndex existe apenas na CLI.',
          }
        : {}),
    },
    adminStatus: { value: admin, source: admin !== null ? 'DB' : 'NONE', at: admin !== null ? evidenceAt : null },
    operStatus: { value: oper, source: oper !== null ? 'DB' : 'NONE', at: oper !== null ? evidenceAt : null },
    speedBps: persisted?.speedBps ?? (peer.interface?.speedBps != null ? Number(peer.interface.speedBps) : null),
    evidence: 'DB',
  };
}

export function buildVlanEvidence(iface: CircuitInterfaceEvidence | null): CircuitVlanEvidence {
  const unit = iface?.roles.logicalUnit ?? null;
  const unknownOuter = { id: null, status: 'UNKNOWN' as const, source: 'NONE' as const, at: null };
  const unknownInner = { id: null, status: 'UNKNOWN' as const, source: 'NONE' as const, at: null };
  // Nao existe fonte homologada que persista VLAN por interface (Interface nao
  // guarda vlan; IF-MIB nao traz tag). Unidade logica NAO e VLAN confirmada:
  // devolvida apenas como inferencia explicita de baixa confianca.
  if (unit !== null && isPrivateVlanId(unit) && iface?.roles.isSubinterface) {
    return {
      outer: unknownOuter,
      inner: unknownInner,
      qinq: 'UNKNOWN',
      inference: {
        candidateOuterVlanId: unit,
        basis: 'LOGICAL_UNIT_ONLY',
        confidence: 'LOW',
        note: 'Unidade logica NAO comprova VLAN: pode diferir do tag real (ex.: unidade 100 transportando VLAN 3045), ser QinQ (externo/interno) ou nao haver tag. Confirme por SNMP/SSH READ-ONLY quando autorizado.',
      },
      note: 'VLAN nao persistida; numero da unidade devolvido apenas como inferencia (nao confirmada).',
    };
  }
  return {
    outer: unknownOuter,
    inner: unknownInner,
    qinq: 'UNKNOWN',
    inference: null,
    note: 'Sem unidade logica numerica: nenhuma VLAN confirmada (nao inventada).',
  };
}

export function buildTransportEvidence(
  hasBgp: boolean,
  bgpState: string | null,
  bgpAt: string | null,
  iface: CircuitInterfaceEvidence | null,
  l2: CircuitL2Evidence,
): { transport: CircuitTransportEvidence; encapsulation: CircuitEncapsulationEvidence } {
  const basis: string[] = [];
  let kind: CircuitTransportEvidence['kind'] = 'UNKNOWN';
  if (l2.present) {
    basis.push(`MPLS L2VC/VSI persistido (${l2.vsiName ?? 'VSI'})`);
    kind = 'MPLS_L2VPN';
  }
  if (hasBgp && bgpState !== null) {
    basis.push(`Sessao BGP persistida (${bgpState})`);
    if (kind === 'UNKNOWN') kind = 'L3';
  }
  if (iface?.roles.isSubinterface) {
    basis.push(`Subinterface logica ${iface.name} (unidade ${iface.roles.logicalUnit ?? 'n/d'})`);
  }
  if (basis.length === 0) {
    return {
      transport: { kind: 'UNKNOWN', basis: [], source: 'NONE', at: null, note: 'Sem evidencia de sessao BGP, L2VC ou subinterface.' },
      encapsulation: {
        tagging: 'UNKNOWN',
        mode: null,
        source: 'NONE',
        at: null,
        basis: null,
        note: 'Encapsulamento nao persistido; unidade logica NAO comprova dot1q/qinq.',
      },
    };
  }
  return {
    transport: {
      kind,
      basis,
      source: 'DB',
      at: bgpAt,
      ...(kind === 'UNKNOWN' ? { note: 'Ha subinterface, mas nao ha sessao BGP/L2VC persistida para classificar L2 x L3.' } : {}),
    },
    encapsulation: {
      tagging: 'UNKNOWN',
      mode: null,
      source: 'NONE',
      at: null,
      basis: null,
      note: 'Encapsulamento/tagging NAO persistidos (unidade logica nao comprova dot1q/qinq). Confirme por SSH READ-ONLY quando autorizado.',
    },
  };
}

export function buildAddressing(
  family: 'IPV4' | 'IPV6' | 'UNKNOWN',
  peerAddress: string | null,
  peerAt: string | null,
  snmp: CircuitSnmpVerification,
): ResolvedCircuit['addressing'] {
  const remote = (): CircuitAddressField => ({
    address: peerAddress,
    prefixLength: null,
    mask: null,
    network: null,
    role: 'REMOTE_PEER',
    source: peerAddress ? 'DB' : 'NONE',
    at: peerAddress ? peerAt : null,
    note: peerAddress
      ? 'Endereco do peer BGP persistido. Prefixo/mascara do link nao sao armazenados no inventario.'
      : 'Sem peer BGP persistido.',
  });
  const snmpSource: CircuitEvidenceSource = snmp.fromCache ? 'SNMP_CACHED' : 'SNMP_LIVE';
  let localV4: CircuitAddressField | null = null;
  let localV6: CircuitAddressField | null = null;
  if (snmp.ipv4LocalAddress) {
    const prefix = snmp.ipv4Mask ? maskToPrefix(snmp.ipv4Mask) : null;
    localV4 = {
      address: snmp.ipv4LocalAddress,
      prefixLength: prefix,
      mask: snmp.ipv4Mask,
      network: prefix !== null ? networkOf(snmp.ipv4LocalAddress, prefix) : null,
      role: 'LOCAL_INTERFACE',
      source: snmpSource,
      at: snmp.checkedAt,
      ...(snmp.ipv4Mask === null
        ? { note: 'IP-MIB sem mascara para o endereco; prefixo desconhecido (nao estimado).' }
        : { note: 'IP-MIB ipAddrTable pelo ifIndex da interface do circuito.' }),
    };
  } else if (snmp.localAddress && isIP(snmp.localAddress) === 4) {
    localV4 = {
      address: snmp.localAddress,
      prefixLength: null,
      mask: null,
      network: null,
      role: 'LOCAL_SESSION',
      source: snmpSource,
      at: snmp.checkedAt,
      note: 'Endereco local do peer BGP confirmado no indice jnxBgpM2Peer (sessao): pode ser de interface/VRF diferente da interface do circuito; nao e endereco de interface comprovado.',
    };
  }
  if (snmp.ipv6LocalAddress) {
    localV6 = {
      address: snmp.ipv6LocalAddress,
      prefixLength: snmp.ipv6PrefixLength,
      mask: null,
      network: null,
      role: 'LOCAL_INTERFACE',
      source: snmpSource,
      at: snmp.checkedAt,
      note: 'IPV6-MIB ipv6AddrTable pelo ifIndex da interface do circuito.',
    };
  } else if (family === 'IPV6' && snmp.localAddress && snmp.localAddress.includes(':')) {
    localV6 = {
      address: snmp.localAddress,
      prefixLength: null,
      mask: null,
      network: null,
      role: 'LOCAL_SESSION',
      source: snmpSource,
      at: snmp.checkedAt,
      note: 'Endereco local do peer BGP confirmado no indice jnxBgpM2Peer (sessao IPv6).',
    };
  }
  const ipv4: CircuitAddressFamilyEvidence = {
    present: family === 'IPV4' || localV4 !== null,
    local: localV4,
    remote: family === 'IPV4' ? remote() : null,
  };
  const ipv6: CircuitAddressFamilyEvidence = {
    present: family === 'IPV6' || localV6 !== null,
    local: localV6,
    remote: family === 'IPV6' ? remote() : null,
  };
  return { family, ipv4, ipv6 };
}

export function routingInstanceFromSnmp(snmp: CircuitSnmpVerification): CircuitRoutingInstanceEvidence {
  if (snmp.routingInstanceId === null) {
    return {
      id: null,
      name: null,
      kind: 'UNKNOWN',
      source: 'NONE',
      at: null,
      note: 'Routing-instance nao confirmada (sem indice BGP4-V2-MIB para o peer).',
    };
  }
  const source: CircuitEvidenceSource = snmp.fromCache ? 'SNMP_CACHED' : 'SNMP_LIVE';
  if (snmp.routingInstanceId === 0) {
    return {
      id: 0,
      name: 'master',
      kind: 'DEFAULT_MASTER',
      source,
      at: snmp.checkedAt,
      note: 'Indice 0 do jnxBgpM2Peer inferido como instancia padrao (master) pela homologacao MX204; o nome nao vem da MIB.',
    };
  }
  return {
    id: snmp.routingInstanceId,
    name: null,
    kind: 'UNKNOWN_ID',
    source,
    at: snmp.checkedAt,
    note: 'Instancia nao-padrao; nome exige CLI/SSH (nao executado). O endereco local pode estar em VRF diferente da master.',
  };
}

export function buildTrafficEvidence(
  peer: BgpDashboardPeer | null,
  persisted: NetworkInterface | null,
  nowMs: number,
): CircuitTrafficEvidence {
  const dbRx = peer?.interface?.rxBps ?? (persisted?.telemetryAvailable ? persisted.rxBps : null);
  const dbTx = peer?.interface?.txBps ?? (persisted?.telemetryAvailable ? persisted.txBps : null);
  const at = persisted?.telemetryUpdatedAt ?? peer?.lastPollingAt ?? null;
  if (dbRx === null || dbRx === undefined || dbTx === null || dbTx === undefined) {
    return {
      state: 'UNKNOWN',
      rxBps: null,
      txBps: null,
      utilizationPercent: null,
      utilizationBasis: 'UNKNOWN',
      utilizationOfContractedPercent: null,
      source: 'NONE',
      at: null,
      note: 'Sem amostra de trafego recente para a interface (nao significa indisponibilidade).',
    };
  }
  const speed = referenceSpeedFrom(peer, persisted);
  const utilization = speed.bps !== null ? Math.round(((dbRx + dbTx) / speed.bps) * 10000) / 100 : null;
  const zero = dbRx === 0 && dbTx === 0;
  const age = ageSeconds(at, nowMs);
  const stale = age !== null && age > CIRCUIT_FRESHNESS_POLICY.trafficSeconds;
  const notes: string[] = [];
  if (stale) {
    notes.push(`Amostra de trafego tem ${age} s (limite ${CIRCUIT_FRESHNESS_POLICY.trafficSeconds} s): valor desatualizado, nao retrata o estado atual.`);
  }
  if (zero && !stale) notes.push('Trafego zero na ultima amostra. Interface UP sem trafego nao e indisponibilidade.');
  if (speed.bps !== null) {
    notes.push(
      `Utilizacao de ${utilization?.toFixed(2) ?? 'n/d'}% calculada sobre a capacidade ${speed.kind === 'LAG' ? 'do LAG/LAG logico' : 'fisica/logica'} (${speed.bps} bps): NAO representa a banda contratada pelo cliente (desconhecida).`,
    );
  } else {
    notes.push('Capacidade da interface desconhecida: percentual de utilizacao nao calculado (RX/TX absolutos preservados).');
  }
  if (speed.note) notes.push(speed.note);
  return {
    state: zero ? 'ZERO' : 'OBSERVED',
    rxBps: dbRx,
    txBps: dbTx,
    utilizationPercent: utilization,
    utilizationBasis: speed.kind,
    utilizationOfContractedPercent: null,
    source: 'DB',
    at,
    ...(notes.length > 0 ? { note: notes.join(' ') } : {}),
  };
}

/** Nome base (sem unidade logica) para classificar LAG x interface fisica. */
function baseInterfaceName(name: string): string {
  return logicalUnitFromName(name).parentName ?? name;
}

/**
 * Capacidade usada de referencia para o percentual: velocidade da propria
 * interface quando informada pelo IF-MIB (`ifHighSpeed` do agregado no caso de
 * um LAG). Nunca banda contratada, nunca soma dos membros (o coletor nao
 * persiste a associacao membro->LAG).
 */
function referenceSpeedFrom(
  peer: BgpDashboardPeer | null,
  persisted: NetworkInterface | null,
): { bps: number | null; kind: CircuitCapacityKind | 'UNKNOWN'; note: string } {
  const name = peer?.interface?.name ?? persisted?.name ?? '';
  const candidate =
    persisted?.speedBps && persisted.speedBps > 0
      ? persisted.speedBps
      : peer?.interface?.speedBps != null && Number(peer.interface.speedBps) > 0
        ? Number(peer.interface.speedBps)
        : null;
  const isLag = LAG_NAME_PATTERN.test(baseInterfaceName(name));
  if (candidate !== null) {
    return {
      bps: candidate,
      kind: isLag ? 'LAG' : 'PHYSICAL',
      note: isLag
        ? `Velocidade ${candidate} bps do agregado ${baseInterfaceName(name)} (IF-MIB) usada como referencia; banda contratada desconhecida.`
        : `Velocidade ${candidate} bps da interface ${name} (IF-MIB) usada como referencia; banda contratada desconhecida.`,
    };
  }
  return {
    bps: null,
    kind: 'UNKNOWN',
    note: 'Velocidade da interface nao persistida (IF-MIB highSpeed ausente): sem referencia para percentual.',
  };
}

export function buildCapacityEvidence(
  peer: BgpDashboardPeer | null,
  persisted: NetworkInterface | null,
  iface: CircuitInterfaceEvidence | null,
): CircuitCapacityEvidence {
  const speed = referenceSpeedFrom(peer, persisted);
  const name = iface?.name ?? peer?.interface?.name ?? persisted?.name ?? '';
  const baseName = baseInterfaceName(name);
  const isLag = LAG_NAME_PATTERN.test(baseName);
  const unknown = (note: string): CircuitCapacityField => ({
    bps: null,
    status: 'UNKNOWN',
    source: 'NONE',
    at: null,
    note,
  });
  const known = (bps: number, source: CircuitEvidenceSource, at: string | null, note: string): CircuitCapacityField => ({
    bps,
    status: 'KNOWN',
    source,
    at,
    note,
  });
  const evidenceAt = persisted?.telemetryUpdatedAt ?? peer?.lastPollingAt ?? null;
  const lag: CircuitCapacityField =
    isLag && speed.bps !== null
      ? known(speed.bps, 'DB', evidenceAt, `Velocidade do LAG ${baseName} no IF-MIB (ifHighSpeed do agregado), nao a soma dos membros.`)
      : isLag
        ? unknown(`Interface ${name} e um LAG (${baseName}), mas a velocidade do agregado nao esta persistida.`)
        : unknown(iface?.roles.isSubinterface ? `Interface logica ${name} herda a capacidade do pai (${iface.roles.parentName ?? 'n/d'}); LAG nao identificado pelo nome.` : 'Interface nao e um LAG identificavel pelo nome (ae / Eth-Trunk / bonding / Port-channel).');
  const physical: CircuitCapacityField =
    !isLag && speed.bps !== null
      ? known(speed.bps, 'DB', evidenceAt, `Velocidade da interface fisica ${name} no IF-MIB (ifHighSpeed).`)
      : unknown(
          isLag
            ? 'Capacidade das portas membro do LAG nao persistida (o coletor nao grava membro->LAG); a referencia e a do agregado.'
            : iface?.roles.isSubinterface
              ? `Capacidade fisica do pai ${iface.roles.parentName ?? 'n/d'} nao persistida separadamente; velocidade da interface logica nao e persistida.`
              : 'Velocidade fisica nao persistida para esta interface.',
        );
  const logical: CircuitCapacityField = unknown(
    'Capacidade propria de interface logica/subinterface nao existe no IF-MIB nem no inventario: herda do pai/LAG.',
  );
  const contracted: CircuitCapacityField = unknown(
    'Banda contratada pelo cliente NAO existe no inventario do NetVision; nunca inferida da velocidade fisica ou do LAG.',
  );
  return {
    physical,
    lag,
    logical,
    contracted,
    reference: {
      bps: speed.bps,
      kind: speed.kind,
      note:
        speed.kind === 'LAG'
          ? 'Percentual calculado sobre a capacidade do LAG (IF-MIB highSpeed). Nao e banda contratada.'
          : speed.kind === 'PHYSICAL'
            ? 'Percentual calculado sobre a velocidade fisica da interface (IF-MIB highSpeed). Nao e banda contratada.'
            : 'Sem referencia de capacidade conhecida: percentual nao calculado.',
    },
  };
}

export function classifyRuntime(
  peer: BgpDashboardPeer | null,
  traffic: CircuitTrafficEvidence,
  iface: CircuitInterfaceEvidence | null,
  l2?: CircuitL2Evidence,
): ResolvedCircuit['runtime'] {
  const basis: string[] = [];
  const oper = iface?.operStatus.value ?? null;
  const trafficActive = traffic.state === 'OBSERVED' && ((traffic.rxBps ?? 0) > 0 || (traffic.txBps ?? 0) > 0);
  const hasBgp = peer !== null && peer.state !== 'UNKNOWN' && peer.peerAddress !== '';
  const l2Up = l2?.present === true && l2.status !== null && /up/i.test(l2.status);
  if (hasBgp && peer) {
    basis.push(`BGP ${peer.state}`);
    if (peer.established) {
      if (traffic.state === 'ZERO') basis.push('trafego zero na amostra');
      if (traffic.state === 'OBSERVED') basis.push('trafego observado');
      if (traffic.state === 'UNKNOWN') basis.push('trafego sem amostra');
      if (oper === 'DOWN') basis.push('interface DOWN no inventario');
      return {
        state: 'ACTIVE',
        basis,
        note: 'Ativo pela sessao BGP ESTABLISHED. Trafego zero momentaneo ou interface DOWN podem coexistir com sessao viva — nao conclua indisponibilidade por um campo isolado.',
      };
    }
    if (oper === 'UP') basis.push('interface UP');
    if (oper === 'DOWN') basis.push('interface DOWN');
    return {
      state: 'IDLE_OR_STANDBY',
      basis,
      note: 'Sessao BGP fora de ESTABLISHED nao comprova falha do circuito: pode ser contingencia, standby ou sessao sem trafego. Nao diagnosticar sem evidencia adicional.',
    };
  }
  if (oper === 'DOWN') {
    return { state: 'DOWN', basis: ['interface DOWN', 'sem sessao BGP'], note: 'Interface DOWN sem sessao BGP persistida.' };
  }
  if (trafficActive) {
    return { state: 'ACTIVE', basis: ['trafego observado', 'sem sessao BGP persistida'], note: 'Trafego observado sem sessao BGP: possivel circuito L2 ou fora do inventario BGP.' };
  }
  if (l2Up) {
    basis.push(`VSI/VPLS ${l2?.vsiName ?? ''} status ${l2?.status ?? ''}`.trim());
    if (traffic.state === 'ZERO') basis.push('trafego zero na amostra');
    if (oper) basis.push(`interface ${oper}`);
    return {
      state: 'ACTIVE',
      basis,
      note: 'Ativo pelo status UP do VSI/VPLS (circuito L2) — trafego zero no instante da amostra nao comprova indisponibilidade nem ausencia de trafego em outro momento.',
    };
  }
  return {
    state: 'UNKNOWN',
    basis: basis.length > 0 ? basis : ['sem sessao BGP nem trafego recente'],
    note: 'Sem evidencia suficiente para declarar ativo ou indisponivel.',
  };
}

export function buildFreshness(
  peer: BgpDashboardPeer | null,
  traffic: CircuitTrafficEvidence,
  iface: CircuitInterfaceEvidence | null,
  snmp: CircuitSnmpVerification,
  nowMs: number,
): CircuitFreshness {
  const fields: CircuitFreshnessField[] = [];
  const push = (field: string, at: string | null, windowSeconds: number): void => {
    const age = ageSeconds(at, nowMs);
    fields.push({
      field,
      at,
      ageSeconds: age,
      state: age === null ? 'UNKNOWN' : age <= windowSeconds ? 'FRESH' : 'STALE',
    });
  };
  if (peer) push('bgp.lastPollingAt', peer.lastPollingAt ?? null, CIRCUIT_FRESHNESS_POLICY.bgpSeconds);
  push('traffic.at', traffic.at, CIRCUIT_FRESHNESS_POLICY.trafficSeconds);
  if (iface) push('interface.status.at', iface.operStatus.at, CIRCUIT_FRESHNESS_POLICY.interfaceSeconds);
  if (snmp.attempted) push('snmp.checkedAt', snmp.checkedAt, CIRCUIT_FRESHNESS_POLICY.snmpCacheSeconds * 6);
  const known = fields.filter((field) => field.state !== 'UNKNOWN').map((field) => field.state);
  const state: CircuitFreshness['state'] =
    known.length === 0 ? 'UNKNOWN' : known.includes('STALE') ? 'STALE' : 'FRESH';
  const ats = fields
    .map((field) => field.at)
    .filter((value): value is string => typeof value === 'string' && value.length > 0)
    .sort();
  return { state, oldestEvidenceAt: ats[0] ?? null, fields, policy: { ...CIRCUIT_FRESHNESS_POLICY } };
}

// ---------------------------------------------------------------------------
// Servico
// ---------------------------------------------------------------------------

const SSH_NOT_USED_REASON =
  'Resolvedor nao abre SSH: usa inventario persistido, cache e SNMP somente leitura sob demanda; teste ao vivo e chamada explicita a ssh_read_host.';

interface InterfaceOnlyMatch {
  interfaceId: string;
  deviceId: string;
  hostname: string;
  displayName: string;
  interfaceName: string;
  alias: string | null;
  description: string | null;
  operStatus: string;
  adminStatus: string | null;
  speedBps: number | null;
  interfaceUpdatedAt: string | null;
}

function safeMessage(error: unknown): string {
  return (error instanceof Error ? error.message : 'falha SNMP sem detalhe').slice(0, 160);
}

export class CircuitResolverService {
  private readonly cache: CircuitSnmpCache;
  private readonly now: () => Date;

  constructor(private readonly deps: CircuitResolverDeps) {
    this.cache = deps.cache ?? sharedSnmpCache;
    this.now = deps.now ?? (() => new Date());
  }

  async resolve(input: CircuitResolveInput): Promise<CircuitResolution> {
    const nowMs = this.now().getTime();
    const resolvedAt = new Date(nowMs).toISOString();
    const query = (input.query ?? '').trim();
    const rawAddress = (input.peerAddress ?? '').trim();
    const exactAddress = rawAddress || (isIP(query) !== 0 ? query : '');
    const tokens = exactAddress ? [] : circuitQueryTokens(query);
    const intent = detectIntent(query);
    const notes: string[] = [];
    const missing: string[] = [];
    let snmpCache: 'HIT' | 'MISS' | 'SKIPPED' = 'SKIPPED';
    // Orcamento unico de walks SNMP por resolucao (compartilhado entre todos os circuitos). O cache hit nao consome.
    const snmpBudget = { used: 0 };

    const finish = (
      status: CircuitResolutionStatus,
      circuits: ResolvedCircuit[],
      candidates: CircuitCandidateSummary[],
    ): CircuitResolution => ({
      status,
      query: query || exactAddress,
      intent,
      operator: { name: this.deps.operatorName ?? 'UNKNOWN', isolated: true, scope: 'INSTALLATION_ONLY' },
      resolvedAt,
      cache: { snmp: snmpCache },
      circuits,
      candidates,
      missing: [...missing],
      notes: [...notes],
      answer: buildAnswer(status, intent, circuits),
    });

    if (!exactAddress && tokens.length === 0) {
      missing.push('termo de busca (nome/alias/descricao do cliente, IP do peer ou peerAddress)');
      notes.push('Informe um nome de cliente/circuito, um IP de peer ou peerAddress.');
      return finish('NOT_FOUND', [], []);
    }

    // 1) Inventario persistido: peers BGP.
    const peers = await this.deps.bgp.listDashboardPeers({ scope: 'all', state: 'all' });
    const scopedPeers = (
      input.deviceId ? peers.filter((peer) => peer.deviceId === input.deviceId) : peers
    ).filter((peer) => (input.family ? peer.addressFamily === input.family : true));
    const byKey = new Map<string, ScoredPeer>();
    for (const peer of scopedPeers) {
      const scored = scorePeer(peer, tokens, exactAddress || null);
      if (!scored) continue;
      const key = `${peer.deviceId}|${peer.peerAddress}`;
      const existing = byKey.get(key);
      if (!existing || scored.score > existing.score) byKey.set(key, scored);
    }
    const candidates = [...byKey.values()].sort(
      (left, right) =>
        right.score - left.score ||
        Number(right.peer.established) - Number(left.peer.established) ||
        left.peer.deviceHostname.localeCompare(right.peer.deviceHostname) ||
        left.peer.peerAddress.localeCompare(right.peer.peerAddress),
    );

    // 2) Sem peer BGP: circuito L2 / interface sem BGP (inventario de interfaces).
    if (candidates.length === 0 && tokens.length > 0) {
      const interfaceMatches = await this.findInterfaceMatches(tokens, input);
      if (interfaceMatches.length === 0) {
        notes.push('Nenhum peer BGP nem interface persistida corresponde ao termo (nao ha associacao por proximidade nem SSH).');
        missing.push('circuito correspondente no inventario persistido');
        return finish('NOT_FOUND', [], []);
      }
      if (interfaceMatches.length > 1) {
        const summaries = interfaceMatches.slice(0, MAX_CANDIDATES).map((match) => ({
          deviceId: match.deviceId,
          deviceHostname: match.hostname,
          deviceDisplayName: match.displayName,
          clientLabel: match.description || match.alias || match.interfaceName,
          peerAddress: null,
          interfaceName: match.interfaceName,
          interfaceDescription: match.description,
          localAs: null,
          remoteAs: null,
          state: null,
          established: false,
          lastPollingAt: match.interfaceUpdatedAt,
          score: 10,
          matchedOn: ['interface'],
        }));
        notes.push(`${interfaceMatches.length} interfaces/equipamentos distintos casam com o termo sem sessao BGP: AMBIGUOUS. Informe deviceId ou o nome exato da interface.`);
        missing.push('desambiguacao (deviceId ou nome exato da interface)');
        return finish('AMBIGUOUS', [], summaries);
      }
      const match = interfaceMatches[0]!;
      const circuit = await this.buildInterfaceOnlyCircuit(match, nowMs, input.cacheSeconds, snmpBudget);
      if (this.deps.snmp) snmpCache = circuit.verification.snmp.attempted ? (circuit.verification.snmp.fromCache ? 'HIT' : 'MISS') : 'MISS';
      if (circuit.freshness.state === 'STALE') {
        notes.push('Evidencia desatualizada: valores historicos podem nao retratar o estado atual (STALE).');
        return finish('STALE', [circuit], []);
      }
      if (!circuit.l2.present && circuit.traffic.state === 'UNKNOWN') {
        missing.push('evidencia adicional (L2/VSI ou amostra de trafego)');
        notes.push('Circuito sem BGP: identificado apenas pela interface persistida, sem L2/VSI nem trafego — INCOMPLETE.');
        return finish('INCOMPLETE', [circuit], []);
      }
      notes.push('Circuito sem sessao BGP: identificado por interface persistida (L2 ou fora do inventario BGP).');
      return finish('RESOLVED', [circuit], []);
    }

    if (candidates.length === 0) {
      notes.push('Nenhum peer BGP persistido corresponde ao termo (resolvedor nao usa proximidade de enderecos nem SSH).');
      missing.push('circuito correspondente no inventario persistido');
      return finish('NOT_FOUND', [], []);
    }

    // 3) Multiplos candidatos: multiplicidade legitima x ambiguidade.
    if (candidates.length > 1) {
      const summaries = candidates.slice(0, MAX_CANDIDATES).map(summarizeCandidate);
      const labels = new Set(candidates.map((candidate) => candidateLabel(candidate.peer)));
      const label = [...labels][0] ?? '';
      const allSameLabel = labels.size === 1 && label.length > 0;
      const allLabelMatched = candidates.every((candidate) => candidate.labelMatched);
      const allHaveInterface = candidates.every((candidate) => candidate.peer.interface !== null);
      if (!exactAddress && allSameLabel && allLabelMatched && allHaveInterface) {
        // Redundancia legitima: o MESMO rotulo de cliente em varios peers ou
        // equipamentos (backup, contingencia, dual-stack, locais diferentes).
        // Cada circuito e resolvido individualmente; nenhum e escolhido como "o" circuito.
        const circuits: ResolvedCircuit[] = [];
        let stale = false;
        let cacheHit = false;
        let cacheMiss = false;
        for (const candidate of candidates.slice(0, MAX_CANDIDATES)) {
          const built = await this.buildBgpCircuit(candidate.peer, nowMs, input.cacheSeconds, snmpBudget);
          if (built.freshness.state === 'STALE') stale = true;
          const snmp = built.verification.snmp;
          if (snmp.attempted) {
            if (snmp.fromCache) cacheHit = true;
            else cacheMiss = true;
          }
          circuits.push(built);
        }
        snmpCache = cacheHit ? 'HIT' : cacheMiss ? 'MISS' : 'SKIPPED';
        notes.push(
          `Cliente com ${circuits.length} circuitos distintos (${label}): MULTIPLE_CIRCUITS — redundancia/contingencia legitima, nao e erro de resolucao.`,
        );
        return finish(stale ? 'STALE' : 'MULTIPLE_CIRCUITS', circuits, summaries);
      }
      notes.push(
        `${candidates.length} circuitos candidatos com rotulos/evidencias divergentes: AMBIGUOUS. Nenhum teste e executado automaticamente; informe peerAddress ou deviceId.`,
      );
      missing.push('desambiguacao (peerAddress ou deviceId)');
      return finish('AMBIGUOUS', [], summaries);
    }

    // 4) Candidato unico.
    const only = candidates[0]!;
    const circuit = await this.buildBgpCircuit(only.peer, nowMs, input.cacheSeconds, snmpBudget);
    const snmp = circuit.verification.snmp;
    snmpCache = snmp.attempted ? (snmp.fromCache ? 'HIT' : 'MISS') : 'SKIPPED';
    const status = judgeSingleCircuit(circuit, missing);
    if (status === 'STALE') notes.push('Evidencia desatualizada: valores historicos podem nao retratar o estado atual (STALE).');
    if (missing.length > 0 && status !== 'STALE') notes.push(`Evidencias ausentes: ${missing.join('; ')}.`);
    notes.push('Resolucao somente leitura: nenhuma sessao SSH foi aberta e nenhum comando foi executado no equipamento.');
    return finish(status, [circuit], [summarizeCandidate(only)]);
  }

  // -- montagem de circuitos -------------------------------------------------

  private async findInterfaceMatches(
    tokens: readonly string[],
    input: CircuitResolveInput,
  ): Promise<InterfaceOnlyMatch[]> {
    if (!this.deps.hosts?.searchInterfaces || tokens.length === 0) return [];
    const seen = new Set<string>();
    const matches: InterfaceOnlyMatch[] = [];
    for (const token of tokens) {
      const found = await this.deps.hosts.searchInterfaces(token, MAX_CANDIDATES * 2).catch(() => []);
      for (const item of found) {
        if (input.deviceId && item.deviceId !== input.deviceId) continue;
        if (seen.has(item.interfaceId)) continue;
        const combined = normalizeText(
          `${item.interfaceName} ${item.alias} ${item.description} ${item.hostname} ${item.deviceName}`,
        );
        // Todos os tokens precisam casar no MESMO registro (nunca proximidade).
        if (!tokens.every((value) => tokenRegex(value).test(combined))) continue;
        seen.add(item.interfaceId);
        matches.push({
          interfaceId: item.interfaceId,
          deviceId: item.deviceId,
          hostname: item.hostname,
          displayName: item.deviceName,
          interfaceName: item.interfaceName,
          alias: item.alias || null,
          description: item.description || null,
          operStatus: item.status,
          adminStatus: item.adminStatus ?? null,
          speedBps: item.speedBps ?? null,
          interfaceUpdatedAt: item.updatedAt ?? null,
        });
      }
    }
    return matches.slice(0, MAX_CANDIDATES);
  }

  private async buildInterfaceOnlyCircuit(
    match: InterfaceOnlyMatch,
    nowMs: number,
    cacheSeconds: number | undefined,
    budget: { used: number },
  ): Promise<ResolvedCircuit> {
    const device = await this.deps.hosts.getHost(match.deviceId).catch(() => null);
    const persisted = device?.interfaces?.find((item) => item.id === match.interfaceId) ?? null;
    const syntheticPeer = this.syntheticPeerFromMatch(match, persisted);
    const iface = buildInterfaceEvidence(syntheticPeer, persisted);
    const traffic: CircuitTrafficEvidence = persisted
      ? buildTrafficEvidence(syntheticPeer, persisted, nowMs)
      : {
          state: 'UNKNOWN' as const,
          rxBps: null,
          txBps: null,
          utilizationPercent: null,
          utilizationBasis: 'UNKNOWN' as const,
          utilizationOfContractedPercent: null,
          source: 'NONE' as const,
          at: null,
          note: 'Interface sem metricas persistidas no host; sem amostra de trafego.',
        };
    const snmp = await this.collectSnmpEvidence(null, device, iface, cacheSeconds, nowMs, budget);
    const capacity = buildCapacityEvidence(syntheticPeer, persisted, iface);
    const alarms = await this.loadAlarms(match.deviceId, match.interfaceId, nowMs);
    const l2 = await this.loadL2(match.deviceId, match.interfaceId);
    const freshness = buildFreshness(null, traffic, iface, snmp, nowMs);
    const { transport, encapsulation } = buildTransportEvidence(false, null, null, iface, l2);
    const addressing = buildAddressing('UNKNOWN', null, null, snmp);
    const routingInstance = routingInstanceFromSnmp(snmp);
    const runtime = classifyRuntime(null, traffic, iface, l2);
    const evidence: CircuitEvidenceRef[] = [
      { field: 'interface', source: 'DB', at: match.interfaceUpdatedAt, detail: `${match.interfaceName} (id ${match.interfaceId})` },
      { field: 'traffic', source: traffic.source, at: traffic.at, detail: traffic.state },
    ];
    if (snmp.attempted) {
      evidence.push({
        field: 'snmp',
        source: snmp.fromCache ? 'SNMP_CACHED' : 'SNMP_LIVE',
        at: snmp.checkedAt,
        detail: snmp.ok ? 'ok' : `falha: ${snmp.error ?? 'sem detalhe'}`,
      });
    }
    return {
      circuitId: `interface:${match.deviceId}:${match.interfaceId}`,
      client: {
        name: match.description || match.alias || match.interfaceName,
        alias: match.alias,
        description: match.description,
        evidence: 'DB',
        at: match.interfaceUpdatedAt,
      },
      device: {
        id: match.deviceId,
        hostname: match.hostname,
        displayName: match.displayName,
        vendor: device?.vendor ?? null,
        model: device?.model ?? null,
        managementIp: device?.managementIp ?? null,
      },
      interface: iface,
      transport,
      vlan: buildVlanEvidence(iface),
      encapsulation,
      l2,
      addressing,
      routingInstance,
      bgp: {
        present: false,
        peerAddress: null,
        family: null,
        state: null,
        stateCode: null,
        established: null,
        establishedSince: null,
        lastPollingAt: null,
        lastDiscoveryAt: null,
        localAs: null,
        remoteAs: null,
        receivedPrefixes: null,
        adminState: null,
        peerDescription: null,
        source: 'NONE',
        note: 'Sem sessao BGP persistida para esta interface.',
      },
      capacity,
      traffic,
      history: {
        windowHours: CIRCUIT_FRESHNESS_POLICY.historyWindowHours,
        peerSamples: null,
        transitions: null,
        drops: null,
        recoveries: null,
        lastEventAt: null,
        source: 'NONE',
        at: null,
        note: 'Circuito sem peer BGP: sem historico BGP associado.',
      },
      alarms,
      runtime,
      freshness,
      verification: {
        snmp,
        ssh: { used: false, reason: SSH_NOT_USED_REASON },
      },
      evidence,
      notes: [],
    };
  }

  private syntheticPeerFromMatch(match: InterfaceOnlyMatch, persisted: NetworkInterface | null): BgpDashboardPeer {
    const at = match.interfaceUpdatedAt;
    return {
      id: `interface:${match.interfaceId}`,
      deviceId: match.deviceId,
      deviceHostname: match.hostname,
      deviceDisplayName: match.displayName,
      bgpMonitoringEnabled: false,
      peerAddress: '',
      displayName: match.alias || match.description || match.interfaceName,
      addressFamily: 'IPV4',
      localAs: null,
      remoteAs: null,
      role: 'OTHER',
      monitoringEnabled: false,
      stateCode: 0,
      state: 'UNKNOWN',
      established: false,
      adminState: 'UNKNOWN',
      adminStateCheckedAt: null,
      receivedPrefixes: null,
      establishedSince: null,
      lastPollingAt: null,
      lastDiscoveryAt: null,
      peerDescription: match.description || match.alias || null,
      interface: {
        id: match.interfaceId,
        name: match.interfaceName,
        alias: match.alias ?? persisted?.alias ?? null,
        description: match.description ?? persisted?.description ?? null,
        rxBps: persisted?.telemetryAvailable ? persisted.rxBps : null,
        txBps: persisted?.telemetryAvailable ? persisted.txBps : null,
        speedBps: match.speedBps ?? persisted?.speedBps ?? null,
        operStatus: match.operStatus ?? persisted?.operStatus ?? null,
        adminStatus: match.adminStatus ?? persisted?.adminStatus ?? null,
        rxPowerDbm: null,
        txPowerDbm: null,
        opticalUpdatedAt: at,
      },
    };
  }

  private async buildBgpCircuit(
    peer: BgpDashboardPeer,
    nowMs: number,
    cacheSeconds: number | undefined,
    budget: { used: number },
  ): Promise<ResolvedCircuit> {
    const device = await this.deps.hosts.getHost(peer.deviceId).catch(() => null);
    const persisted =
      device?.interfaces?.find((item) => item.name === peer.interface?.name || item.id === peer.interface?.id) ??
      null;
    const iface = buildInterfaceEvidence(peer, persisted);
    const snmp = await this.collectSnmpEvidence(peer, device, iface, cacheSeconds, nowMs, budget);
    const traffic = buildTrafficEvidence(peer, persisted, nowMs);
    const capacity = buildCapacityEvidence(peer, persisted, iface);
    const alarms = await this.loadAlarms(peer.deviceId, iface?.id ?? null, nowMs);
    const l2 = await this.loadL2(peer.deviceId, iface?.id ?? null);
    const history = await this.loadHistory(peer);
    const freshness = buildFreshness(peer, traffic, iface, snmp, nowMs);
    const { transport, encapsulation } = buildTransportEvidence(true, peer.state, peer.lastPollingAt, iface, l2);
    const addressing = buildAddressing(peer.addressFamily, peer.peerAddress, peer.lastPollingAt ?? peer.lastDiscoveryAt, snmp);
    const routingInstance = routingInstanceFromSnmp(snmp);
    const runtime = classifyRuntime(peer, traffic, iface);
    const at = peer.lastPollingAt ?? peer.lastDiscoveryAt ?? null;
    const evidence: CircuitEvidenceRef[] = [
      { field: 'bgp', source: 'DB', at, detail: `${peer.state} (stateCode ${peer.stateCode})` },
    ];
    if (iface) {
      evidence.push({
        field: 'interface',
        source: 'DB',
        at,
        detail: `${iface.name}${iface.roles.ifIndex !== null ? ` ifIndex ${iface.roles.ifIndex}` : ''}`,
      });
    }
    if (peer.peerDescription) evidence.push({ field: 'client.name', source: 'DB', at, detail: peer.peerDescription });
    evidence.push({ field: 'traffic', source: traffic.source, at: traffic.at, detail: traffic.state });
    if (snmp.attempted) {
      evidence.push({
        field: 'snmp',
        source: snmp.fromCache ? 'SNMP_CACHED' : 'SNMP_LIVE',
        at: snmp.checkedAt,
        detail: snmp.ok ? `ok (state ${snmp.peerStateCode ?? 'n/d'})` : `falha: ${snmp.error ?? 'sem detalhe'}`,
      });
    }
    if (alarms.source === 'DB') {
      evidence.push({ field: 'alarms', source: 'DB', at: alarms.at, detail: `ativas ${alarms.active} / janela ${alarms.window}` });
    }
    if (history.source === 'DB') {
      evidence.push({
        field: 'history',
        source: 'DB',
        at: history.at,
        detail: `amostras ${history.peerSamples ?? 'n/d'} / transicoes ${history.transitions ?? 'n/d'}`,
      });
    }
    if (l2.present) evidence.push({ field: 'l2', source: l2.source, at: l2.lastSeenAt, detail: l2.vsiName ?? 'VSI' });

    return {
      circuitId: `bgp:${peer.deviceId}:${peer.peerAddress}`,
      client: {
        name: peer.peerDescription ?? iface?.description ?? iface?.alias ?? peer.displayName ?? null,
        alias: iface?.alias ?? null,
        description: peer.peerDescription ?? iface?.description ?? null,
        evidence: 'DB',
        at,
      },
      device: {
        id: peer.deviceId,
        hostname: peer.deviceHostname,
        displayName: peer.deviceDisplayName,
        vendor: device?.vendor ?? null,
        model: device?.model ?? null,
        managementIp: device?.managementIp ?? null,
      },
      interface: iface,
      transport,
      vlan: buildVlanEvidence(iface),
      encapsulation,
      l2,
      addressing,
      routingInstance,
      bgp: {
        present: true,
        peerAddress: peer.peerAddress,
        family: peer.addressFamily,
        state: peer.state,
        stateCode: peer.stateCode,
        established: peer.established,
        establishedSince: peer.establishedSince,
        lastPollingAt: peer.lastPollingAt,
        lastDiscoveryAt: peer.lastDiscoveryAt,
        localAs: peer.localAs,
        remoteAs: peer.remoteAs,
        receivedPrefixes: peer.receivedPrefixes,
        adminState: peer.adminState,
        peerDescription: peer.peerDescription ?? null,
        source: 'DB',
      },
      capacity,
      traffic,
      history,
      alarms,
      runtime,
      freshness,
      verification: {
        snmp,
        ssh: { used: false, reason: SSH_NOT_USED_REASON },
      },
      evidence,
      notes: [],
    };
  }

  // -- fontes complementares ------------------------------------------------

  private async loadAlarms(
    deviceId: string,
    interfaceId: string | null,
    nowMs: number,
  ): Promise<CircuitAlarmsEvidence> {
    const base: CircuitAlarmsEvidence = { active: 0, window: 0, items: [], source: 'NONE', at: null };
    if (!this.deps.alarms || !interfaceId) return base;
    try {
      const from = new Date(nowMs - CIRCUIT_FRESHNESS_POLICY.historyWindowHours * 3_600_000);
      const [active, history] = await Promise.all([
        this.deps.alarms.listActive({ deviceId, interfaceId }),
        this.deps.alarms.listHistory(10, { deviceId, interfaceId, from }),
      ]);
      const seen = new Set<string>();
      const items: CircuitAlarmItem[] = [];
      for (const alarm of [...active, ...history]) {
        if (seen.has(alarm.id)) continue;
        seen.add(alarm.id);
        items.push({
          id: alarm.id,
          type: alarm.type,
          severity: alarm.severity,
          message: alarm.message,
          startedAt: alarm.startedAt,
          endedAt: alarm.endedAt,
        });
      }
      return {
        active: active.length,
        window: history.length,
        items: items.slice(0, 10),
        source: 'DB',
        at: new Date(nowMs).toISOString(),
      };
    } catch {
      return base;
    }
  }

  private async loadL2(deviceId: string, interfaceId: string | null): Promise<CircuitL2Evidence> {
    const base: CircuitL2Evidence = {
      present: false,
      vsiName: null,
      vcType: null,
      status: null,
      vlanId: null,
      remoteIp: null,
      lastSeenAt: null,
      source: 'NONE',
    };
    if (!this.deps.mpls || !interfaceId) return base;
    try {
      const vsis: MplsVsi[] = await this.deps.mpls.listVsis(deviceId);
      const match = vsis.find((vsi) => vsi.localInterfaceId === interfaceId);
      if (!match) return base;
      return {
        present: true,
        vsiName: match.name,
        vcType: match.vcType ?? null,
        status: match.status ?? null,
        vlanId: match.vlanId ?? null,
        remoteIp: match.pws?.[0]?.remoteIp ?? null,
        lastSeenAt: match.lastSeenAt ?? null,
        source: 'DB',
      };
    } catch {
      return base;
    }
  }

  private async loadHistory(peer: BgpDashboardPeer): Promise<CircuitHistoryEvidence> {
    const base: CircuitHistoryEvidence = {
      windowHours: CIRCUIT_FRESHNESS_POLICY.historyWindowHours,
      peerSamples: null,
      transitions: null,
      drops: null,
      recoveries: null,
      lastEventAt: null,
      source: 'NONE',
      at: null,
    };
    if (!this.deps.bgp.getPeerHistory) return base;
    try {
      const history = await this.deps.bgp.getPeerHistory(peer.id, '24h');
      if (!history) return base;
      let drops: number | null = null;
      let recoveries: number | null = null;
      if (this.deps.bgp.listFlapSummary) {
        const since = new Date(this.now().getTime() - CIRCUIT_FRESHNESS_POLICY.historyWindowHours * 3_600_000);
        const summary = await this.deps.bgp.listFlapSummary(since).catch(() => []);
        const item = summary.find((row) => row.peerId === peer.id);
        if (item) {
          drops = item.drops;
          recoveries = item.recoveries;
        }
      }
      return {
        windowHours: CIRCUIT_FRESHNESS_POLICY.historyWindowHours,
        peerSamples: history.samples.length,
        transitions: history.events.length,
        drops,
        recoveries,
        lastEventAt: history.events.at(-1)?.occurredAt ?? null,
        source: 'DB',
        at: history.events.at(-1)?.occurredAt ?? history.samples.at(-1)?.timestamp ?? null,
      };
    } catch {
      return base;
    }
  }

  /**
   * Consulta SNMP sob demanda, somente leitura, com cache e deduplicacao.
   * - Juniper: BGP4-V2-MIB (`jnxBgpM2PeerState`) por peer.
   * - Todos: IP-MIB/IPV6-MIB quando ha `ifIndex` persistido para a interface.
   * Cada WALK roda em `runWithSnmpCategory('AUXILIARY')`, respeitando o
   * governador global (rate/burst/concorrencia/orcamento). Falha nao e cacheada.
   */
  private async collectSnmpEvidence(
    peer: BgpDashboardPeer | null,
    device: HostRecord | null,
    iface: CircuitInterfaceEvidence | null,
    cacheSeconds: number | undefined,
    nowMs: number,
    budget: { used: number } = { used: 0 },
  ): Promise<CircuitSnmpVerification> {
    const base: CircuitSnmpVerification = {
      attempted: false,
      fromCache: false,
      ok: null,
      error: null,
      peerStateCode: null,
      localAddress: null,
      routingInstanceId: null,
      checkedAt: null,
      ipv4LocalAddress: null,
      ipv4Mask: null,
      ipv6LocalAddress: null,
      ipv6PrefixLength: null,
    };
    if (!this.deps.snmp) return { ...base, note: 'Sem cliente SNMP no servico: somente dados persistidos.' };
    if (!device || !device.snmpEnabled || !device.snmp?.host || device.snmp.port <= 0) {
      return { ...base, note: 'SNMP nao habilitado no host: somente dados persistidos.' };
    }
    const credentials = await this.deps.hosts.getDecryptedSnmpCredentials(device.id).catch(() => null);
    if (!credentials?.community) return { ...base, note: 'Credencial SNMP indisponivel: somente dados persistidos.' };

    const ttlMs = Math.max(0, (cacheSeconds ?? CIRCUIT_FRESHNESS_POLICY.snmpCacheSeconds) * 1000);
    const hostKey = `${device.id}|${device.snmp.host}:${device.snmp.port}`;
    const juniper = /juniper|junos/i.test(device.vendor ?? '');
    const ifIndex = iface?.roles.ifIndex ?? null;
    const checkedAt = new Date(nowMs).toISOString();
    const errors: string[] = [];
    let fromCache = false;
    const snmpClient = this.deps.snmp;
    const snmpHost = device.snmp.host;
    const snmpPort = device.snmp.port;
    const community = credentials.community;

    const walk = async (keySuffix: string, oid: string): Promise<SnmpVarBind[]> => {
      const key = `${hostKey}|${keySuffix}|${oid}`;
      const hit = ttlMs > 0 ? this.cache.peek<SnmpVarBind[]>(key, nowMs) : null;
      if (hit) {
        fromCache = true;
        return hit;
      }
      if (budget.used >= MAX_SNMP_WALKS_PER_RESOLVE) {
        throw new Error(`limite de ${MAX_SNMP_WALKS_PER_RESOLVE} walks SNMP por resolucao atingido`);
      }
      budget.used += 1;
      const { value, cached } = await this.cache.getOrLoad<SnmpVarBind[]>(
        key,
        ttlMs,
        () =>
          runWithSnmpCategory('AUXILIARY', () =>
            snmpClient.walk(snmpHost, oid, { community, version: 'v2c', port: snmpPort }),
          ),
        nowMs,
      );
      if (cached) fromCache = true;
      return value;
    };

    let peerStateCode: number | null = null;
    let localAddress: string | null = null;
    let routingInstanceId: number | null = null;
    let peerMatched = false;
    let peerAmbiguous = false;
    if (juniper && peer && peer.peerAddress) {
      try {
        const rows = await walk('bgp4v2', JUNIPER_PEER_STATE_OID);
        const matches: Array<{ stateCode: number; localAddress: string; routingInstanceId: number }> = [];
        for (const row of rows) {
          const suffix = numericOidSuffix(row.oid, JUNIPER_PEER_STATE_OID);
          const index = parseJuniperPeerIndex(suffix);
          if (!index) continue;
          if (index.remoteAddress !== peer.peerAddress) continue;
          const code = typeof row.value === 'number' ? row.value : Number(String(row.value));
          if (!Number.isInteger(code)) continue;
          matches.push({ stateCode: code, localAddress: index.localAddress, routingInstanceId: index.routingInstance });
        }
        if (matches.length > 1) {
          peerAmbiguous = true;
        } else if (matches.length === 1) {
          peerMatched = true;
          peerStateCode = matches[0]!.stateCode;
          localAddress = matches[0]!.localAddress;
          routingInstanceId = matches[0]!.routingInstanceId;
        }
      } catch (error) {
        errors.push(`BGP4-V2-MIB: ${safeMessage(error)}`);
      }
    }

    let ipv4Address: string | null = null;
    let ipv4Mask: string | null = null;
    let ipv6Address: string | null = null;
    let ipv6PrefixLength: number | null = null;
    let ipv6IfIndexVerified = false;
    if (ifIndex !== null) {
      // 1) IP-MIB ipAddressTable (RFC 4293): unico mapa padrao ifIndex <-> endereco, cobre IPv4 e IPv6.
      try {
        const rows = await walk('ip-mib-address', IP_MIB_ADDRESS_ENTRY);
        for (const row of parseIpAddressTableRfc4293(rows)) {
          if (row.ifIndex !== ifIndex) continue;
          if (row.family === 'IPV4' && ipv4Address === null) ipv4Address = row.address;
          if (row.family === 'IPV6' && ipv6Address === null) {
            ipv6IfIndexVerified = true;
          }
        }
      } catch (error) {
        errors.push(`IP-MIB-ipAddressTable: ${safeMessage(error)}`);
      }
      // 2) IP-MIB ipAddrTable (RFC 1213, deprecated): traz a mascara IPv4 que a ipAddressTable nao tem.
      try {
        const rows = await walk('ip-mib', IP_MIB_IP_ADDRESS_ENTRY);
        const match = parseIpAddressTable(rows).find((row) => row.ifIndex === ifIndex);
        if (match) {
          if (ipv4Address === null) ipv4Address = match.address;
          else if (match.address !== ipv4Address) {
            errors.push('IP-MIB ipAddrTable e ipAddressTable divergem para o ifIndex');
          }
          ipv4Mask = match.mask;
        }
      } catch (error) {
        errors.push(`IP-MIB: ${safeMessage(error)}`);
      }
      // 3) IPV6-MIB ipv6AddrTable: nao tem ifIndex; o vinculo vem da ipAddressTable acima.
      try {
        const rows = await walk('ipv6-mib', IPV6_MIB_ADDR_ENTRY);
        const rowsV6 = parseIpv6AddressTable(rows);
        const chosen = ipv6Address
          ? rowsV6.find((row) => row.address === ipv6Address) ?? null
          : ipv6IfIndexVerified
            ? rowsV6[0] ?? null
            : null;
        if (chosen) {
          ipv6Address = chosen.address;
          ipv6PrefixLength = chosen.prefixLength;
        }
      } catch (error) {
        errors.push(`IPV6-MIB: ${safeMessage(error)}`);
      }
    }

    let ok: boolean | null = null;
    let error: string | null = null;
    const hasAddress = ipv4Address !== null || ipv6Address !== null;
    if (errors.length > 0) {
      ok = peerMatched || hasAddress;
      error = errors.join('; ').slice(0, 240);
    } else if (juniper && peer && peer.peerAddress) {
      if (peerAmbiguous) {
        ok = false;
        error = 'Mais de uma entrada para o peer na tabela (routing-instances distintas); resolucao SNMP ambigua.';
      } else if (peerMatched) {
        ok = true;
      } else if (hasAddress) {
        ok = true;
      } else {
        ok = false;
        error = 'Peer nao encontrado na tabela BGP4-V2-MIB do equipamento (e sem IP-MIB/IPV6-MIB para a interface).';
      }
    } else if (hasAddress) {
      ok = true;
    } else if (ifIndex !== null) {
      ok = false;
      error = 'IP-MIB/IPV6-MIB sem endereco para o ifIndex da interface.';
    }
    return {
      attempted: true,
      fromCache,
      ok,
      error,
      peerStateCode,
      localAddress,
      routingInstanceId,
      checkedAt,
      ipv4LocalAddress: ipv4Address,
      ipv4Mask,
      ipv6LocalAddress: ipv6Address,
      ipv6PrefixLength,
      ...(juniper
        ? {}
        : { note: 'Fabricante sem BGP4-V2-MIB homologada para endereco local/routing-instance; IP-MIB/IPV6-MIB consultados quando ha ifIndex.' }),
    };
  }
}

function judgeSingleCircuit(circuit: ResolvedCircuit, missing: string[]): CircuitResolutionStatus {
  const snmp = circuit.verification.snmp;
  const juniper = /juniper|junos/i.test(circuit.device.vendor ?? '');
  // Erro SNMP (mesmo com dado parcial valido) e evidencia ausente e precisa aparecer em missing.
  if (snmp.attempted && snmp.error) {
    if (snmp.error.includes('ambigu')) {
      missing.push('routing-instance/VRF (peer em mais de uma routing-instance na tabela SNMP)');
    } else if (snmp.error.includes('Peer nao encontrado')) {
      missing.push('confirmacao SNMP do peer (BGP4-V2-MIB nao retornou o peer)');
    } else if (snmp.error.includes('divergem')) {
      missing.push('consistencia IP-MIB x ipAddressTable (enderecos divergentes para o ifIndex)');
    } else {
      missing.push('consulta SNMP (falhou: ' + snmp.error.slice(0, 80) + ')');
    }
  }
  if (!circuit.interface) missing.push('interface correlacionada ao peer BGP (correlationStatus nao MATCHED)');
  if (juniper && circuit.routingInstance.kind === 'UNKNOWN') {
    missing.push('routing-instance/VRF (nao confirmada: sem indice BGP4-V2-MIB)');
  }
  if (circuit.bgp.present) {
    const family = circuit.addressing.family;
    const local = family === 'IPV6' ? circuit.addressing.ipv6.local : circuit.addressing.ipv4.local;
    if (!local) {
      missing.push(family === 'IPV6' ? 'endereco IPv6 local (IPV6-MIB/jnxBgpM2Peer)' : 'endereco IPv4 local (IP-MIB/jnxBgpM2Peer)');
    } else if (local.prefixLength === null) {
      missing.push('prefixo/mascara do link (nao confirmado; endereco remoto sem prefixo no inventario)');
    }
  }
  if (circuit.traffic.state === 'UNKNOWN') missing.push('amostra de trafego recente da interface');
  if (circuit.freshness.state === 'STALE') return 'STALE';
  return missing.length > 0 ? 'INCOMPLETE' : 'RESOLVED';
}

function buildAnswer(
  status: CircuitResolutionStatus,
  intent: CircuitIntentKind,
  circuits: ResolvedCircuit[],
): CircuitResolutionAnswer {
  const transportIps = circuits.map((circuit) => {
    const family: 'IPV4' | 'IPV6' | null =
      circuit.addressing.family !== 'UNKNOWN'
        ? circuit.addressing.family
        : circuit.addressing.ipv4.local
          ? 'IPV4'
          : circuit.addressing.ipv6.local
            ? 'IPV6'
            : null;
    const local = family === 'IPV6' ? circuit.addressing.ipv6.local : circuit.addressing.ipv4.local ?? circuit.addressing.ipv6.local;
    const remote = family === 'IPV6' ? circuit.addressing.ipv6.remote : circuit.addressing.ipv4.remote ?? circuit.addressing.ipv6.remote;
    return {
      deviceHostname: circuit.device.hostname,
      interfaceName: circuit.interface?.name ?? null,
      family,
      local: local?.address ?? null,
      localSource: local?.source ?? 'NONE',
      remote: remote?.address ?? null,
      remoteSource: remote?.source ?? 'NONE',
    };
  });

  const delivery = circuits.map((circuit) => ({
    deviceHostname: circuit.device.hostname,
    interfaceName: circuit.interface?.name ?? null,
    interfaceDescription: circuit.interface?.description ?? null,
    outerVlanId: circuit.vlan.outer.status === 'CONFIRMED' ? circuit.vlan.outer.id : null,
    outerVlanStatus: circuit.vlan.outer.status,
    innerVlanId: circuit.vlan.inner.status === 'CONFIRMED' ? circuit.vlan.inner.id : null,
    inference: circuit.vlan.inference?.candidateOuterVlanId ?? null,
  }));

  const active = circuits.filter((circuit) => circuit.runtime.state === 'ACTIVE');
  const activeCircuit =
    active.length === 1 && active[0]
      ? {
          circuitId: active[0].circuitId,
          deviceHostname: active[0].device.hostname,
          peerAddress: active[0].bgp.peerAddress,
          state: active[0].runtime.state,
          basis: active[0].runtime.basis,
        }
      : null;

  const single = circuits.length === 1 ? circuits[0]! : null;

  const capacity = circuits.map((circuit) => ({
    deviceHostname: circuit.device.hostname,
    interfaceName: circuit.interface?.name ?? null,
    physicalCapacityBps: circuit.capacity.physical.status === 'KNOWN' ? circuit.capacity.physical.bps : null,
    lagCapacityBps: circuit.capacity.lag.status === 'KNOWN' ? circuit.capacity.lag.bps : null,
    logicalCapacityBps: circuit.capacity.logical.status === 'KNOWN' ? circuit.capacity.logical.bps : null,
    contractedBps: null,
    contractedStatus: circuit.capacity.contracted.status,
    referenceBps: circuit.capacity.reference.bps,
    referenceKind: circuit.capacity.reference.kind,
    rxBps: circuit.traffic.rxBps,
    txBps: circuit.traffic.txBps,
    utilizationPercent: circuit.traffic.utilizationPercent,
    utilizationBasis: circuit.traffic.utilizationBasis,
    utilizationOfContractedPercent: circuit.traffic.utilizationOfContractedPercent,
    note: circuit.capacity.reference.note,
  }));

  const limitations: string[] = [
    'Diagnostico baseado em BGP, SNMP e trafego NAO comprova ausencia de perda, latencia elevada ou degradacao ponta a ponta: para isso e necessario teste ativo (PING/TRACEROUTE via ssh_read_host, sob autorizacao).',
    'Percentual de utilizacao usa a capacidade fisica ou do LAG (IF-MIB highSpeed), NAO a banda contratada: a banda contratada nao existe no inventario e nunca e inferida da velocidade fisica.',
    'Valores absolutos de RX/TX sao preservados; trafego zero em uma amostra nao comprova indisponibilidade, e interface UP nao comprova trafego.',
  ];
  if (circuits.some((circuit) => circuit.freshness.state === 'STALE')) {
    limitations.push('Ha evidencia desatualizada (STALE): os valores podem nao retratar o estado atual.');
  }
  if (circuits.some((circuit) => circuit.vlan.outer.status !== 'CONFIRMED')) {
    limitations.push('VLAN nao confirmada: o numero de unidade logica e apenas inferencia de baixa confianca (nao e VLAN comprovada).');
  }
  if (circuits.some((circuit) => circuit.traffic.state === 'UNKNOWN')) {
    limitations.push('Sem amostra de trafego recente para ao menos um circuito: estado de trafego desconhecido.');
  }

  let bgpTestOrigin: CircuitResolutionAnswer['bgpTestOrigin'] = null;
  if (single && single.bgp.present) {
    const family = single.addressing.family;
    const local = family === 'IPV6' ? single.addressing.ipv6.local : single.addressing.ipv4.local;
    bgpTestOrigin = {
      address: local?.address ?? null,
      source: local?.source ?? 'NONE',
      note:
        local?.role === 'LOCAL_INTERFACE'
          ? 'Endereco local da interface do circuito (IP-MIB/IPV6-MIB pelo ifIndex): origem/source preferencial para teste ao vivo.'
          : local?.role === 'LOCAL_SESSION'
            ? 'Endereco local do peer no indice jnxBgpM2Peer (sessao BGP): pode pertencer a outra interface/VRF; confirmar antes de usar como source.'
            : 'Endereco local nao confirmado (sem IP-MIB/IPV6-MIB nem indice BGP): nao inventar origem.',
    };
  }

  let recommendedTest: CircuitRecommendedTest | null = null;
  if (single && single.bgp.present && single.bgp.peerAddress) {
    const family = single.addressing.family;
    const local = family === 'IPV6' ? single.addressing.ipv6.local : single.addressing.ipv4.local;
    const params: CircuitRecommendedTest['params'] = { target: single.bgp.peerAddress };
    if (local?.address && (local.role === 'LOCAL_INTERFACE' || local.role === 'LOCAL_SESSION')) {
      params.source = local.address;
    }
    if (single.routingInstance.kind === 'DEFAULT_MASTER') params.routingInstance = 'master';
    else if (single.routingInstance.kind === 'NAMED' && single.routingInstance.name) params.routingInstance = single.routingInstance.name;
    recommendedTest = {
      tool: 'ssh_read_host',
      hostId: single.device.id,
      hostname: single.device.hostname,
      operation: 'PING',
      params: { ...params, count: 3 },
      reason:
        'Teste ao vivo NAO executado pelo resolvedor. Chame ssh_read_host explicitamente com esta origem/routing-instance; a API aplica allowlist, orcamento total de 85 s e portao de concorrencia por host.',
      requiresExplicitExecution: true,
    };
  }

  let summary: string;
  switch (status) {
    case 'NOT_FOUND':
      summary = 'Nenhum circuito encontrado no inventario persistido para o termo.';
      break;
    case 'AMBIGUOUS':
      summary = 'Multiplos circuitos candidatos com rotulos/evidencias divergentes: resolucao ambigua; informe peerAddress ou deviceId.';
      break;
    case 'STALE':
      summary = `Evidencia desatualizada para ${circuits.length} circuito(s): confira horarios/frescor antes de concluir estado atual.`;
      break;
    case 'INCOMPLETE':
      summary = `Circuito identificado parcialmente (${circuits.length}): evidencias ausentes listadas em missing.`;
      break;
    case 'MULTIPLE_CIRCUITS':
      summary = `Cliente com ${circuits.length} circuitos distintos: redundancia/contingencia legitima; analise por circuito.`;
      break;
    default:
      summary = `Circuito resolvido: ${circuits[0]?.device.hostname ?? 'n/d'}${circuits[0]?.interface?.name ? ` ${circuits[0].interface.name}` : ''}.`;
      break;
  }
  if ((intent === 'PING' || intent === 'BGP_TEST_ORIGIN') && recommendedTest) {
    summary += ` Teste sugerido: ${recommendedTest.operation} ${recommendedTest.params.target}${recommendedTest.params.source ? ` source ${recommendedTest.params.source}` : ''} (exige chamada explicita a ssh_read_host).`;
  }
  return { summary, transportIps, delivery, activeCircuit, bgpTestOrigin, capacity, limitations, recommendedTest };
}
