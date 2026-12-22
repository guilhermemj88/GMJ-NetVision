/**
 * Resolvedor automatico de circuitos — SOMENTE LEITURA, sem SSH.
 *
 * Fontes, em ordem:
 *  1. PostgreSQL (inventario persistido: BgpPeer + Device + Interface);
 *  2. SNMP somente leitura (BGP4-V2-MIB-Juniper), opcional, para confirmar
 *     estado do peer, endereco local e routing-instance pelo indice real.
 *
 * Nada e inferido por proximidade de enderecos nem por nome isolado: uma
 * correspondencia textual gera CANDIDATOS; com mais de um candidato a resposta
 * e `AMBIGUOUS`, com a lista para o operador decidir. Nao existe chamada SSH em
 * nenhum ponto deste servico.
 */
import { isIP } from 'node:net';
import type {
  BgpDashboardPeer,
  CircuitAddressEvidence,
  CircuitBgpEvidence,
  CircuitCandidateSummary,
  CircuitInterfaceEvidence,
  CircuitResolution,
  CircuitRoutingInstanceEvidence,
  CircuitSnmpVerification,
  HostRecord,
  ResolvedCircuit,
} from '@gmj/shared';
import type { SnmpClient } from '../domain/ports';
import type { BgpRepository } from '../infrastructure/bgp/bgp-repository';
import {
  JUNIPER_PEER_STATE_OID,
  numericOidSuffix,
  parseJuniperPeerIndex,
} from '../infrastructure/bgp/juniper-bgp-snmp';
import type { HostRepository } from '../infrastructure/persistence/host-repository';

export interface CircuitResolverDeps {
  bgp: Pick<BgpRepository, 'listDashboardPeers'>;
  hosts: Pick<HostRepository, 'getHost' | 'getDecryptedSnmpCredentials'>;
  /** Cliente SNMP opcional; ausente = nenhuma verificacao SNMP (somente DB). */
  snmp?: SnmpClient;
  now?: () => Date;
  operatorName?: string;
}

export interface CircuitResolveInput {
  query?: string;
  peerAddress?: string;
  deviceId?: string;
}

const MAX_CANDIDATES = 20;
const STOPWORDS = new Set([
  'o', 'a', 'os', 'as', 'um', 'uma', 'de', 'do', 'da', 'dos', 'das', 'no', 'na', 'nos', 'nas',
  'em', 'e', 'para', 'por', 'com', 'que', 'qual', 'quais', 'me', 'favor', 'pinga', 'ping', 'testa',
  'testar', 'circuito', 'circuitos', 'resolve', 'resolver', 'identifica', 'identificar', 'mostra',
  'mostrar', 'existe', 'cliente', 'link', 'rota', 'conexao', 'conexão',
]);

function normalizeText(value: string | null | undefined): string {
  return (value ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
}

export function circuitQueryTokens(query: string | undefined): string[] {
  const all = normalizeText(query)
    .split(/[^a-z0-9]+/)
    .filter((token) => token.length > 0);
  const meaningful = all.filter((token) => token.length >= 2 && !STOPWORDS.has(token));
  return meaningful.length > 0 ? [...new Set(meaningful)] : [...new Set(all)];
}

interface Candidate {
  peer: BgpDashboardPeer;
  score: number;
  matchedOn: string[];
}

function scorePeer(peer: BgpDashboardPeer, tokens: readonly string[], exactAddress: string | null): Candidate | null {
  if (exactAddress) {
    if (peer.peerAddress !== exactAddress) return null;
    return { peer, score: 100, matchedOn: ['peerAddress'] };
  }
  const fields: Array<{ label: string; value: string; weight: number }> = [
    { label: 'peerAddress', value: peer.peerAddress, weight: 5 },
    { label: 'peerDescription', value: peer.peerDescription ?? '', weight: 4 },
    { label: 'displayName', value: peer.displayName ?? '', weight: 4 },
    { label: 'interface.description', value: peer.interface?.description ?? '', weight: 4 },
    { label: 'interface.alias', value: peer.interface?.alias ?? '', weight: 4 },
    { label: 'interface.name', value: peer.interface?.name ?? '', weight: 2 },
  ];
  const normalized = fields.map((field) => ({ ...field, text: normalizeText(field.value) }));
  const matchedOn: string[] = [];
  let score = 0;
  for (const token of tokens) {
    let tokenHit = false;
    for (const field of normalized) {
      if (!field.text) continue;
      // Correspondencia por token inteiro (ex.: "itop" casa "ITOP" e "CLIENTE-ITOP"; "top" nao casa "ITOP").
      const pattern = new RegExp(`(^|[^a-z0-9])${token.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}([^a-z0-9]|$)`);
      if (pattern.test(field.text) || field.text === token) {
        tokenHit = true;
        if (!matchedOn.includes(field.label)) {
          matchedOn.push(field.label);
          score += field.weight;
        }
      }
    }
    if (!tokenHit) return null;
  }
  if (matchedOn.length === 0) return null;
  // Corroboração: o mesmo termo em mais de um campo (ex.: descricao do peer + descricao da interface).
  if (matchedOn.length > 1) score += 2;
  // Sessao ativa pesa mais na ordem de apresentacao; nunca e criterio de identidade.
  if (peer.established) score += 1;
  return { peer, score, matchedOn };
}

function summarize(candidate: Candidate): CircuitCandidateSummary {
  const { peer } = candidate;
  return {
    deviceId: peer.deviceId,
    deviceHostname: peer.deviceHostname,
    deviceDisplayName: peer.deviceDisplayName,
    peerAddress: peer.peerAddress,
    family: peer.addressFamily,
    displayName: peer.displayName,
    state: peer.state,
    established: peer.established,
    interfaceName: peer.interface?.name ?? null,
    interfaceDescription: peer.interface?.description ?? null,
    localAs: peer.localAs,
    remoteAs: peer.remoteAs,
    lastPollingAt: peer.lastPollingAt,
    score: candidate.score,
    matchedOn: candidate.matchedOn,
  };
}

function prefixLengthFromMask(mask: string): number | null {
  const parts = mask.split('.');
  if (parts.length !== 4) return null;
  let bits = 0;
  for (const part of parts) {
    const octet = Number(part);
    if (!Number.isInteger(octet) || octet < 0 || octet > 255) return null;
    let value = octet;
    while (value & 0x80) {
      bits += 1;
      value = (value << 1) & 0xff;
    }
    if (value !== 0 && value !== ((1 << (8 - (bits % 8))) - 1)) {
      // mascara nao contigua
      return null;
    }
  }
  // Validacao final: mascara contigua (bits 1 seguidos de 0).
  const binary = parts.map((part) => Number(part).toString(2).padStart(8, '0')).join('');
  if (!/^1*0*$/.test(binary)) return null;
  return bits;
}

export { prefixLengthFromMask };

function deriveInterface(
  peer: BgpDashboardPeer,
  device: HostRecord | null,
): CircuitInterfaceEvidence | null {
  const persisted =
    device?.interfaces?.find((item) => item.name === peer.interface?.name) ?? null;
  const name = peer.interface?.name ?? persisted?.name ?? null;
  if (!name) return null;
  const ifIndex = persisted?.ifIndex ?? null;
  const unitMatch = /^(.+)\.(\d{1,4})$/.exec(name);
  const logicalUnit = unitMatch ? Number(unitMatch[2]) : null;
  const isLogical = unitMatch !== null;
  const juniper = /juniper|junos/i.test(device?.vendor ?? '');
  // VLAN pelo numero da unidade logica: evidencia FORTE apenas em Junos com vlan-tagging
  // (ae0.3045 -> VLAN-Tag 0x8100.3045, homologado no MX204). Em outros fabricantes fica null.
  const vlan = juniper && isLogical && logicalUnit !== null && logicalUnit > 0 && logicalUnit <= 4094 ? logicalUnit : null;
  return {
    id: peer.interface?.id ?? persisted?.id ?? null,
    name,
    description: peer.interface?.description ?? persisted?.description ?? null,
    alias: peer.interface?.alias ?? persisted?.alias ?? null,
    ifIndex,
    adminStatus: peer.interface?.adminStatus ?? persisted?.adminStatus ?? null,
    operStatus: peer.interface?.operStatus ?? persisted?.operStatus ?? null,
    isLogical,
    parentName: unitMatch ? unitMatch[1]! : null,
    logicalUnit,
    vlan,
    vlanEvidence: vlan !== null ? 'JUNOS_UNIT_TAG' : null,
  };
}

function emptyAddress(note: string): CircuitAddressEvidence {
  return { address: null, prefixLength: null, mask: null, network: null, source: null, at: null, note };
}

function maskFromPrefix(prefixLength: number): string | null {
  if (prefixLength <= 0 || prefixLength > 32) return null;
  const mask = prefixLength === 32 ? 0xffffffff : (~((1 << (32 - prefixLength)) - 1)) >>> 0;
  return [24, 16, 8, 0].map((shift) => String((mask >>> shift) & 255)).join('.');
}

export class CircuitResolverService {
  private readonly now: () => Date;
  constructor(private readonly deps: CircuitResolverDeps) {
    this.now = deps.now ?? (() => new Date());
  }

  async resolve(input: CircuitResolveInput): Promise<CircuitResolution> {
    const resolvedAt = this.now().toISOString();
    const query = (input.query ?? '').trim();
    const rawAddress = (input.peerAddress ?? '').trim();
    const exactAddress = rawAddress || (isIP(query) !== 0 ? query : '');
    const tokens = exactAddress ? [] : circuitQueryTokens(query);
    const notes: string[] = [];
    const empty = (status: CircuitResolution['status'], circuit: ResolvedCircuit | null, candidates: CircuitCandidateSummary[]): CircuitResolution => ({
      status,
      query: query || exactAddress,
      operator: { name: this.deps.operatorName ?? 'UNKNOWN', isolated: true, scope: 'INSTALLATION_ONLY' },
      resolvedAt,
      circuit,
      candidates,
      notes,
    });

    if (!exactAddress && tokens.length === 0) {
      notes.push('Informe um nome de cliente/circuito ou um endereco de peer (IPv4/IPv6).');
      return empty('NOT_FOUND', null, []);
    }

    const peers = await this.deps.bgp.listDashboardPeers({ scope: 'all', state: 'all' });
    const scoped = input.deviceId ? peers.filter((peer) => peer.deviceId === input.deviceId) : peers;
    const byCircuit = new Map<string, Candidate>();
    for (const peer of scoped) {
      const scored = scorePeer(peer, tokens, exactAddress || null);
      if (!scored) continue;
      const key = `${peer.deviceId}|${peer.peerAddress}`;
      const existing = byCircuit.get(key);
      if (!existing || scored.score > existing.score) byCircuit.set(key, scored);
    }
    const candidates = [...byCircuit.values()].sort(
      (left, right) =>
        right.score - left.score ||
        Number(right.peer.established) - Number(left.peer.established) ||
        left.peer.deviceHostname.localeCompare(right.peer.deviceHostname),
    );

    if (candidates.length === 0) {
      notes.push('Nenhum peer BGP persistido corresponde ao termo. A resolucao nao usa proximidade de enderecos nem abre SSH.');
      return empty('NOT_FOUND', null, []);
    }
    if (candidates.length > 1) {
      notes.push(
        `${candidates.length} circuitos candidatos: resolucao AMBIGUA. Nenhum teste e executado automaticamente; informe o IP do peer ou o equipamento.`,
      );
      return empty('AMBIGUOUS', null, candidates.slice(0, MAX_CANDIDATES).map(summarize));
    }

    const candidate = candidates[0]!;
    const peer = candidate.peer;
    const device = await this.deps.hosts.getHost(peer.deviceId);
    const snmpVerification = await this.verifyViaSnmp(peer, device);
    const iface = deriveInterface(peer, device);

    const family: 'IPV4' | 'IPV6' | 'UNKNOWN' =
      peer.addressFamily === 'IPV6' ? 'IPV6' : peer.addressFamily === 'IPV4' ? 'IPV4' : 'UNKNOWN';
    const localFromSnmp = snmpVerification.localAddress;
    let local: CircuitAddressEvidence;
    if (localFromSnmp) {
      local = {
        address: localFromSnmp,
        // O prefixo nao e exposto pelo indice do BGP4-V2-MIB e nao ha fonte SNMP homologada
        // para ipAddrTable nesta etapa: fica null, nunca estimado.
        prefixLength: null,
        mask: null,
        network: null,
        source: 'SNMP',
        at: snmpVerification.checkedAt,
        note: 'Endereco local do peer confirmado pelo indice jnxBgpM2Peer (BGP4-V2-MIB); prefixo/mascara nao disponiveis sem fonte SNMP homologada.',
      };
    } else {
      local = emptyAddress(
        snmpVerification.attempted
          ? 'Endereco local nao confirmado por SNMP; nao ha enderecamento local persistido no inventario.'
          : 'Sem verificacao SNMP (fonte nao disponivel ou fabricante sem endereco local na MIB); nao ha enderecamento local persistido.',
      );
    }
    const remote: CircuitAddressEvidence = {
      address: peer.peerAddress,
      prefixLength: null,
      mask: null,
      network: null,
      source: 'DB',
      at: peer.lastPollingAt ?? peer.lastDiscoveryAt ?? null,
      note: 'Endereco do peer BGP persistido; prefixo da rede nao e armazenado no inventario.',
    };

    const ri: CircuitRoutingInstanceEvidence =
      snmpVerification.routingInstanceId !== null
        ? snmpVerification.routingInstanceId === 0
          ? {
              id: 0,
              name: 'master',
              kind: 'DEFAULT_MASTER',
              source: 'SNMP',
              note: 'Indice 0 do jnxBgpM2PeerRoutingInstance inferido como instancia padrao (master) pela homologacao MX204; o nome nao vem da MIB.',
            }
          : { id: snmpVerification.routingInstanceId, name: null, kind: 'UNKNOWN_ID', source: 'SNMP', note: 'Instancia nao-padrao; nome exige CLI/SSH (nao executado).' }
        : { id: null, name: null, kind: 'UNKNOWN', source: null };

    const bgp: CircuitBgpEvidence = {
      state: peer.state,
      stateCode: peer.stateCode,
      established: peer.established,
      establishedSince: peer.establishedSince,
      lastPollingAt: peer.lastPollingAt,
      lastDiscoveryAt: peer.lastDiscoveryAt,
      localAs: peer.localAs,
      remoteAs: peer.remoteAs,
      receivedPrefixes: peer.receivedPrefixes,
      peerDescription: peer.peerDescription ?? null,
      source: 'DB',
    };

    if (iface && iface.vlan !== null) {
      notes.push(
        `VLAN ${iface.vlan} derivada do numero da unidade logica de ${iface.name} (evidencia de homologacao Junos vlan-tagging); confirme por SNMP/SSH se o equipamento usar vlan-id diferente da unidade.`,
      );
    }
    if (peer.established && peer.localAs && peer.localAs === peer.remoteAs) {
      notes.push('AS local igual ao AS remoto no registro persistido: revisar inventario antes de concluir.');
    }
    notes.push('Resolucao somente leitura: nenhuma sessao SSH foi aberta e nenhum comando foi executado.');

    const circuit: ResolvedCircuit = {
      client: {
        name: iface?.description || peer.peerDescription || peer.displayName,
        evidence: iface?.description || peer.peerDescription ? 'DB' : 'DB',
        at: peer.lastPollingAt ?? peer.lastDiscoveryAt ?? null,
      },
      device: {
        id: peer.deviceId,
        hostname: peer.deviceHostname,
        displayName: peer.deviceDisplayName,
        vendor: device?.vendor ?? null,
        model: device?.model ?? null,
      },
      interface: iface,
      addressing: { family, local, remote },
      routingInstance: ri,
      bgp,
      verification: {
        snmp: snmpVerification,
        ssh: { used: false, reason: 'Resolucao automatica de circuitos nao abre SSH; usa apenas dados persistidos e SNMP read-only.' },
      },
      notes: [...notes],
    };
    return empty('FOUND', circuit, [summarize(candidate)]);
  }

  /** Confirma peer pelo BGP4-V2-MIB-Juniper (um unico WALK da coluna de estado). Sempre read-only. */
  private async verifyViaSnmp(peer: BgpDashboardPeer, device: HostRecord | null): Promise<CircuitSnmpVerification> {
    const base: CircuitSnmpVerification = {
      attempted: false,
      ok: null,
      error: null,
      peerStateCode: null,
      localAddress: null,
      routingInstanceId: null,
      checkedAt: null,
    };
    if (!this.deps.snmp || !device) return { ...base, error: 'Sem cliente SNMP ou host persistido' };
    const juniper = /juniper|junos/i.test(device.vendor ?? '');
    if (!juniper) {
      return { ...base, error: 'Fabricante sem BGP4-V2-MIB homologada para endereco local/routing-instance (Huawei BGP4-MIB nao expoe endereco local).' };
    }
    if (!device.snmpEnabled || !device.snmp?.host) return { ...base, error: 'SNMP nao habilitado no host.' };
    const credentials = await this.deps.hosts.getDecryptedSnmpCredentials(device.id).catch(() => null);
    if (!credentials?.community) return { ...base, error: 'Credencial SNMP indisponivel.' };
    const checkedAt = this.now().toISOString();
    try {
      const rows = await this.deps.snmp.walk(device.snmp.host, JUNIPER_PEER_STATE_OID, {
        community: credentials.community,
        version: 'v2c',
        port: device.snmp.port,
      });
      const matches: Array<{ localAddress: string; routingInstance: number; stateCode: number }> = [];
      for (const row of rows) {
        const suffix = numericOidSuffix(row.oid, JUNIPER_PEER_STATE_OID);
        const index = parseJuniperPeerIndex(suffix);
        if (!index) continue;
        if (index.remoteAddress !== peer.peerAddress) continue;
        const stateCode = typeof row.value === 'number' ? row.value : Number(String(row.value));
        if (!Number.isInteger(stateCode)) continue;
        matches.push({ localAddress: index.localAddress, routingInstance: index.routingInstance, stateCode });
      }
      if (matches.length === 0) {
        return { ...base, attempted: true, ok: false, error: 'Peer nao encontrado na tabela BGP4-V2-MIB do equipamento.', checkedAt };
      }
      if (matches.length > 1) {
        return {
          ...base,
          attempted: true,
          ok: false,
          error: 'Mais de uma entrada para o peer na tabela (routing-instances distintas); resolucao SNMP ambigua.',
          checkedAt,
        };
      }
      const match = matches[0]!;
      return {
        attempted: true,
        ok: true,
        error: null,
        peerStateCode: match.stateCode,
        localAddress: match.localAddress,
        routingInstanceId: match.routingInstance,
        checkedAt,
      };
    } catch (error) {
      return {
        ...base,
        attempted: true,
        ok: false,
        error: error instanceof Error ? error.message.slice(0, 200) : 'Falha SNMP sem detalhe',
        checkedAt,
      };
    }
  }
}

export { emptyAddress, maskFromPrefix, deriveInterface };
