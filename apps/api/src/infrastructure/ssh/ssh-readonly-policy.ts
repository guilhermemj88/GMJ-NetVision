import { isIP } from 'node:net';
import { bgpPlatformFor, isHuaweiVrpDevice } from '../bgp/bgp-vendor';
import { isJuniperVendor, isMikroTikVendor } from './ssh-driver-select';

/**
 * Politica de comandos SSH SOMENTE LEITURA por fabricante (MCP `ssh_read_host`).
 *
 * Principios (mesmos do diagnostico VSI por MCP):
 *  - NENHUM texto livre do chamador vira comando. O chamador escolhe uma OPERACAO de um enum fechado e,
 *    no maximo, parametros tipados (nome de interface, alvo de ping/tracert, prefixo, contagens), validados
 *    por regex estrita antes de serem interpolados no TEMPLATE fixo do fabricante.
 *  - Allowlist positiva (padroes ancorados por fabricante) + deny explicito de verbos de escrita, avaliados
 *    ANTES de qualquer conexao SSH. Comando fora da allowlist e recusado localmente.
 *  - Somente canais de execucao de comando unico: Huawei via shell VRP (`screen-length 0 temporary` + um
 *    comando), Juniper via shell Junos (`show ... | no-more`) e MikroTik via canal `exec` (`... print`).
 *  - Este modulo NAO importa nem altera o guard da mitigacao BGP (`read-only-command-guard.ts`).
 */

export const SSH_READONLY_OPERATIONS = [
  'VERSION',
  'SYSTEM_RESOURCES',
  'INTERFACES_STATUS',
  'INTERFACE_DETAIL',
  'OPTICAL_TRANSCEIVERS',
  'BGP_PEERS',
  'MPLS_LDP',
  'MPLS_LSP',
  'ROUTING_TABLE',
  'ARP_TABLE',
  'MAC_TABLE',
  'LLDP_NEIGHBORS',
  'LOGS',
  'ALARMS',
  'VLAN',
  'PING',
  'TRACEROUTE',
] as const;
export type SshReadonlyOperation = (typeof SSH_READONLY_OPERATIONS)[number];

export type SshReadonlyVendor = 'HUAWEI_VRP' | 'JUNIPER_JUNOS' | 'MIKROTIK_ROUTEROS';

export interface SshReadonlyParams {
  interfaceName?: string;
  target?: string;
  prefix?: string;
  count?: number;
  maxHops?: number;
  lines?: number;
  /** IP literal de origem para PING/TRACEROUTE (Huawei IPv4 `-a`; Junos `source` IPv4/IPv6 — homologado no MX204 2026-12-22). */
  source?: string;
  /** Routing-instance/VRF do Junos para PING/TRACEROUTE (`routing-instance <nome>`); somente Juniper. `master` = padrao (omitido). */
  routingInstance?: string;
}

export interface SshReadonlySectionPlan {
  name: string;
  command: string;
  /** Secao deliberadamente RESUMIDA (ex.: `show route summary`): nunca apresentar como tabela completa. */
  partial?: boolean;
  note?: string;
}

export interface SshReadonlyPlan {
  vendor: SshReadonlyVendor;
  operation: SshReadonlyOperation;
  sections: SshReadonlySectionPlan[];
}

export type SshReadonlyPolicyErrorCode =
  | 'OPERATION_NOT_SUPPORTED_FOR_VENDOR'
  | 'OPERATION_NOT_SUPPORTED_FOR_PLATFORM'
  | 'PARAM_REQUIRED'
  | 'PARAM_NOT_ALLOWED'
  | 'PARAM_INVALID'
  | 'COMMAND_NOT_ALLOWED';

/**
 * Familia/firmware do equipamento (evidencia de homologacao real na IMPLANTAR, 2026-12-21;
 * NE40E-M2K-B e S5732 homologados na VNT, 2026-12-22).
 * A CLI varia dentro do proprio Huawei VRP:
 *  - S6750 (S6700 V600R024): `display arp all` e `display transceiver ...` nao existem; `display memory-usage` nao existe;
 *  - NE8000 (NetEngine 8000 V800R022): `display transceiver ...` nao existe; `display arp` exige `all`;
 *  - NE40E (NetEngine 40E V800R011, VNT 2026-12-22): `display transceiver ...` nao existe (fail-closed 422); `display arp all`,
 *    `display cpu-usage` e `display memory-usage` sao os comandos classicos do VRP V800;
 *  - S6730/S6720/S5732 (V200): comandos classicos (`display arp all`, `display transceiver diagnosis interface`, `display memory-usage`).
 */
export type SshReadonlyPlatform =
  | 'HUAWEI_S6750_V600'
  | 'HUAWEI_NE8000_V800'
  | 'HUAWEI_NE40_V800'
  | 'HUAWEI_S_V200'
  | 'HUAWEI_GENERIC'
  | 'JUNIPER_MX_JUNOS'
  | 'JUNIPER_JUNOS'
  | 'MIKROTIK_ROUTEROS';

export function resolveSshReadonlyPlatform(device: { vendor?: string | null; model?: string | null; deviceType?: string | null }): SshReadonlyPlatform | null {
  const vendor = resolveSshReadonlyVendor(device);
  if (!vendor) return null;
  if (vendor === 'JUNIPER_JUNOS') {
    // O 422 de MAC_TABLE/VLAN e especifico do MX (router). Nao generalizar para EX/QFX sem homologacao real:
    // esses modelos ficam na plataforma generica `JUNIPER_JUNOS` (template Junos comum).
    return /^MX\d/i.test((device.model ?? '').trim()) ? 'JUNIPER_MX_JUNOS' : 'JUNIPER_JUNOS';
  }
  if (vendor === 'MIKROTIK_ROUTEROS') return 'MIKROTIK_ROUTEROS';
  const model = (device.model ?? '').trim().toUpperCase();
  if (/^S6750(?:-|$|\s)/.test(model)) return 'HUAWEI_S6750_V600';
  if (/^NE40(?:E)?(?:-|$|\s)/.test(model)) return 'HUAWEI_NE40_V800';
  if (/^NE(?:8000|8\d{3}|40E|40|20)/.test(model)) return 'HUAWEI_NE8000_V800';
  if (/^(?:S6730|S6720|S5732|S5730|S5735|S5720|S12700|S7700|S9700)/.test(model)) return 'HUAWEI_S_V200';
  return 'HUAWEI_GENERIC';
}

export class SshReadonlyPolicyError extends Error {
  constructor(readonly code: SshReadonlyPolicyErrorCode, message: string) {
    super(message);
    this.name = 'SshReadonlyPolicyError';
  }
}

/** Limites seguros de parametros (os mesmos declarados no schema do MCP e da rota). */
export const SSH_READONLY_LIMITS = {
  minCount: 1,
  maxCount: 5,
  defaultCount: 3,
  minMaxHops: 1,
  maxMaxHops: 30,
  defaultMaxHops: 15,
  minLines: 1,
  maxLines: 200,
  defaultLines: 50,
  maxCommandLength: 512,
} as const;

const INTERFACE_NAME = /^[A-Za-z0-9][A-Za-z0-9._/:-]{0,63}$/;
const ROUTING_INSTANCE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const HOSTNAME = /^(?=.{1,253}$)(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.)*[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?$/;

/**
 * Resolve a plataforma de CLI suportada. Fail-closed: fabricante ausente/desconhecido, OLT Huawei ou
 * combinacao contraditoria (ex.: vendor Huawei + modelo MX204) nao abrem sessao.
 */
export function resolveSshReadonlyVendor(device: {
  vendor?: string | null;
  model?: string | null;
  deviceType?: string | null;
}): SshReadonlyVendor | null {
  if (isMikroTikVendor(device.vendor)) return 'MIKROTIK_ROUTEROS';
  if (isHuaweiVrpDevice(device)) return 'HUAWEI_VRP';
  if (isJuniperVendor(device.vendor) && bgpPlatformFor(device.vendor, device.model) === 'JUNIPER_JUNOS') {
    return 'JUNIPER_JUNOS';
  }
  return null;
}

function isSafeTarget(value: string): boolean {
  if (!value || value.length > 253) return false;
  if (isIP(value) === 4 || isIP(value) === 6) return true;
  if (value.includes(':')) return false;
  return HOSTNAME.test(value);
}

function isSafePrefix(value: string): boolean {
  if (!value || value.length > 49) return false;
  const [base, length, extra] = value.split('/');
  if (extra !== undefined || !base) return false;
  const family = isIP(base);
  if (family === 0) return false;
  if (length === undefined) return true;
  if (!/^\d{1,3}$/.test(length)) return false;
  const max = family === 4 ? 32 : 128;
  const parsed = Number(length);
  return parsed >= 0 && parsed <= max;
}

function isSafeInterfaceName(value: string): boolean {
  return INTERFACE_NAME.test(value);
}

/**
 * Huawei VRP nao aceita CIDR com `/` em `display ip routing-table` (evidencia de homologacao
 * 2026-12-21: S6730 V200R022 e NE8000 V800R022 rejeitam `10.100.101.0/24` com "Wrong parameter").
 * A sintaxe documentada e `<endereco> <mask-length>` (ou apenas o endereco). IPv6 usa `display ipv6 routing-table`.
 */
function huaweiRoutingTableCommand(prefix: string | undefined): string {
  if (!prefix) return 'display ip routing-table';
  const [base, length] = prefix.split('/');
  const family = base!.includes(':') ? 'ipv6' : 'ip';
  return length ? `display ${family} routing-table ${base} ${length}` : `display ${family} routing-table ${base}`;
}

const PARAMS_BY_OPERATION: Record<SshReadonlyOperation, { required: readonly (keyof SshReadonlyParams)[]; optional: readonly (keyof SshReadonlyParams)[] }> = {
  VERSION: { required: [], optional: [] },
  SYSTEM_RESOURCES: { required: [], optional: [] },
  INTERFACES_STATUS: { required: [], optional: [] },
  INTERFACE_DETAIL: { required: ['interfaceName'], optional: [] },
  OPTICAL_TRANSCEIVERS: { required: [], optional: ['interfaceName'] },
  BGP_PEERS: { required: [], optional: [] },
  MPLS_LDP: { required: [], optional: [] },
  MPLS_LSP: { required: [], optional: [] },
  ROUTING_TABLE: { required: [], optional: ['prefix'] },
  ARP_TABLE: { required: [], optional: [] },
  MAC_TABLE: { required: [], optional: [] },
  LLDP_NEIGHBORS: { required: [], optional: [] },
  LOGS: { required: [], optional: ['lines'] },
  ALARMS: { required: [], optional: [] },
  VLAN: { required: [], optional: [] },
  PING: { required: ['target'], optional: ['count', 'source', 'routingInstance'] },
  TRACEROUTE: { required: ['target'], optional: ['maxHops', 'source', 'routingInstance'] },
};

/**
 * Motivo devolvido na secao `routing_table` do Junos sem prefixo: `show route` completo no MX204 (~1,1 milhao de
 * destinos) nao termina em 20 s; o template passou a pedir `show route summary` (sempre marcado `partial`).
 */
export const JUNIPER_ROUTING_TABLE_SUMMARY_NOTE =
  'Resumo (show route summary) em vez da tabela completa; use prefix para consultar um destino/prefixo especifico.';

function intInRange(value: unknown, min: number, max: number): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max;
}

/** Valida operacao/parametros ANTES de montar o comando. Retorna parametros normalizados (sem chaves extras). */
export function validateSshReadonlyParams(
  operation: SshReadonlyOperation,
  raw: Record<string, unknown> | undefined,
  vendor: SshReadonlyVendor,
): SshReadonlyParams {
  const params = raw ?? {};
  const rule = PARAMS_BY_OPERATION[operation];
  const allowed = new Set<string>([...rule.required, ...rule.optional]);
  for (const key of Object.keys(params)) {
    if (params[key] === undefined) continue;
    if (!allowed.has(key)) throw new SshReadonlyPolicyError('PARAM_NOT_ALLOWED', `Parametro '${key}' nao e permitido para ${operation}`);
  }
  const out: SshReadonlyParams = {};
  for (const key of rule.required) {
    if (params[key] === undefined || params[key] === null || params[key] === '') {
      throw new SshReadonlyPolicyError('PARAM_REQUIRED', `Parametro '${key}' e obrigatorio para ${operation}`);
    }
  }
  if (params.interfaceName !== undefined) {
    if (typeof params.interfaceName !== 'string' || !isSafeInterfaceName(params.interfaceName)) {
      throw new SshReadonlyPolicyError('PARAM_INVALID', 'Nome de interface invalido');
    }
    out.interfaceName = params.interfaceName;
  }
  if (params.target !== undefined) {
    if (typeof params.target !== 'string' || !isSafeTarget(params.target)) {
      throw new SshReadonlyPolicyError('PARAM_INVALID', 'Alvo invalido (use IPv4, IPv6 ou hostname)');
    }
    out.target = params.target;
  }
  if (params.prefix !== undefined) {
    if (typeof params.prefix !== 'string' || !isSafePrefix(params.prefix)) {
      throw new SshReadonlyPolicyError('PARAM_INVALID', 'Prefixo invalido (use IP ou CIDR IPv4/IPv6)');
    }
    out.prefix = params.prefix;
  }
  if (params.source !== undefined) {
    if (vendor === 'MIKROTIK_ROUTEROS') {
      throw new SshReadonlyPolicyError('PARAM_NOT_ALLOWED', 'source nao e suportado em MikroTik RouterOS');
    }
    if (typeof params.source !== 'string' || isIP(params.source) === 0) {
      throw new SshReadonlyPolicyError('PARAM_INVALID', 'source invalido (use endereco IPv4 ou IPv6 literal)');
    }
    if (out.target !== undefined && params.source === out.target) {
      throw new SshReadonlyPolicyError('PARAM_INVALID', 'source deve ser diferente de target');
    }
    if (vendor === 'HUAWEI_VRP' && isIP(params.source) !== 4) {
      throw new SshReadonlyPolicyError('PARAM_NOT_ALLOWED', 'source IPv6 nao e homologado em Huawei VRP');
    }
    out.source = params.source;
  }
  if (params.routingInstance !== undefined) {
    if (vendor !== 'JUNIPER_JUNOS') {
      throw new SshReadonlyPolicyError('PARAM_NOT_ALLOWED', 'routingInstance so e suportado em Juniper Junos');
    }
    if (
      typeof params.routingInstance !== 'string' ||
      !ROUTING_INSTANCE_NAME.test(params.routingInstance) ||
      FORBIDDEN_WORDS.test(params.routingInstance)
    ) {
      throw new SshReadonlyPolicyError('PARAM_INVALID', 'routingInstance invalido');
    }
    if (params.routingInstance === 'master') {
      // Evidencia MX204 (JUNOS 23.4R2-S7.4): `routing-instance master` -> "invalid routing instance `master'".
      // `master` e a tabela PADRAO (inet.0/inet6.0): o parametro e aceito como identidade e OMITIDO do comando.
    } else {
      out.routingInstance = params.routingInstance;
    }
  }
  if (params.count !== undefined) {
    if (!intInRange(params.count, SSH_READONLY_LIMITS.minCount, SSH_READONLY_LIMITS.maxCount)) {
      throw new SshReadonlyPolicyError('PARAM_INVALID', `count deve ser inteiro entre ${SSH_READONLY_LIMITS.minCount} e ${SSH_READONLY_LIMITS.maxCount}`);
    }
    out.count = params.count;
  }
  if (params.maxHops !== undefined) {
    if (vendor === 'JUNIPER_JUNOS') {
      // JUNOS 23.4 aceita `max-hops` no traceroute, mas nao foi homologado em campo; segue fail-closed explicito.
      throw new SshReadonlyPolicyError('PARAM_NOT_ALLOWED', 'maxHops nao e suportado em Juniper Junos');
    }
    if (!intInRange(params.maxHops, SSH_READONLY_LIMITS.minMaxHops, SSH_READONLY_LIMITS.maxMaxHops)) {
      throw new SshReadonlyPolicyError('PARAM_INVALID', `maxHops deve ser inteiro entre ${SSH_READONLY_LIMITS.minMaxHops} e ${SSH_READONLY_LIMITS.maxMaxHops}`);
    }
    out.maxHops = params.maxHops;
  }
  if (params.lines !== undefined) {
    if (!intInRange(params.lines, SSH_READONLY_LIMITS.minLines, SSH_READONLY_LIMITS.maxLines)) {
      throw new SshReadonlyPolicyError('PARAM_INVALID', `lines deve ser inteiro entre ${SSH_READONLY_LIMITS.minLines} e ${SSH_READONLY_LIMITS.maxLines}`);
    }
    out.lines = params.lines;
  }
  return out;
}

function huaweiSections(
  operation: SshReadonlyOperation,
  params: SshReadonlyParams,
  platform: SshReadonlyPlatform,
): SshReadonlySectionPlan[] | null {
  switch (operation) {
    case 'VERSION':
      return [{ name: 'version', command: 'display version' }];
    case 'SYSTEM_RESOURCES':
      // S6750 V600 nao reconhece `display memory-usage`; `display cpu-usage` funciona (resposta parcial real).
      return platform === 'HUAWEI_S6750_V600'
        ? [{ name: 'cpu', command: 'display cpu-usage' }]
        : [
            { name: 'cpu', command: 'display cpu-usage' },
            { name: 'memory', command: 'display memory-usage' },
          ];
    case 'INTERFACES_STATUS':
      return [{ name: 'interfaces', command: 'display interface brief' }];
    case 'INTERFACE_DETAIL':
      return [{ name: 'interface', command: `display interface ${params.interfaceName}` }];
    case 'OPTICAL_TRANSCEIVERS':
      return [
        {
          name: 'optical',
          command: params.interfaceName
            ? `display transceiver diagnosis interface ${params.interfaceName}`
            : 'display transceiver verbose',
        },
      ];
    case 'BGP_PEERS':
      return [{ name: 'bgp_peers', command: 'display bgp peer' }];
    case 'MPLS_LDP':
      return [
        { name: 'ldp_peer', command: 'display mpls ldp peer' },
        { name: 'ldp_session', command: 'display mpls ldp session' },
      ];
    case 'MPLS_LSP':
      return [{ name: 'lsp', command: 'display mpls lsp' }];
    case 'ROUTING_TABLE':
      return [{ name: 'routing_table', command: huaweiRoutingTableCommand(params.prefix) }];
    case 'ARP_TABLE':
      // V200/V800: `display arp all` (V800 exige `all`). V600 e bloqueado em assertPlatformCapability (nao ha comando
      // unico entre as familias: `display arp` funciona no V600 mas falha no V800).
      return [{ name: 'arp', command: 'display arp all' }];
    case 'MAC_TABLE':
      return [{ name: 'mac_table', command: 'display mac-address' }];
    case 'LLDP_NEIGHBORS':
      return [{ name: 'lldp', command: 'display lldp neighbor brief' }];
    case 'LOGS':
      return [{ name: 'logs', command: 'display logbuffer' }];
    case 'ALARMS':
      return [{ name: 'alarms', command: 'display alarm active' }];
    case 'VLAN':
      return [{ name: 'vlan', command: 'display vlan' }];
    case 'PING': {
      const count = params.count ?? SSH_READONLY_LIMITS.defaultCount;
      const v6 = isIP(params.target!) === 6;
      // `-a <source>` e a sintaxe Huawei homologada (VSI diagnostics); somente IPv4 (validateSshReadonlyParams).
      const source = params.source ? `-a ${params.source} ` : '';
      return [{ name: 'ping', command: v6 ? `ping ipv6 -c ${count} ${params.target}` : `ping ${source}-c ${count} ${params.target}` }];
    }
    case 'TRACEROUTE': {
      const hops = params.maxHops ?? SSH_READONLY_LIMITS.defaultMaxHops;
      const v6 = isIP(params.target!) === 6;
      const source = params.source ? `-a ${params.source} ` : '';
      return [{ name: 'traceroute', command: v6 ? `tracert ipv6 -m ${hops} ${params.target}` : `tracert ${source}-m ${hops} ${params.target}` }];
    }
    default:
      return null;
  }
}

function juniperSections(operation: SshReadonlyOperation, params: SshReadonlyParams): SshReadonlySectionPlan[] | null {
  switch (operation) {
    case 'VERSION':
      return [{ name: 'version', command: 'show version | no-more' }];
    case 'SYSTEM_RESOURCES':
      return [
        { name: 'chassis', command: 'show chassis routing-engine | no-more' },
        { name: 'uptime', command: 'show system uptime | no-more' },
      ];
    case 'INTERFACES_STATUS':
      return [{ name: 'interfaces', command: 'show interfaces terse | no-more' }];
    case 'INTERFACE_DETAIL':
      return [{ name: 'interface', command: `show interfaces ${params.interfaceName} | no-more` }];
    case 'OPTICAL_TRANSCEIVERS':
      return [
        {
          name: 'optical',
          command: params.interfaceName
            ? `show interfaces diagnostics optics ${params.interfaceName} | no-more`
            : 'show interfaces diagnostics optics | no-more',
        },
      ];
    case 'BGP_PEERS':
      return [{ name: 'bgp_peers', command: 'show bgp summary | no-more' }];
    case 'MPLS_LDP':
      return [
        { name: 'ldp_neighbor', command: 'show ldp neighbor | no-more' },
        { name: 'ldp_session', command: 'show ldp session | no-more' },
      ];
    case 'MPLS_LSP':
      return [
        { name: 'lsp', command: 'show mpls lsp | no-more' },
        { name: 'inet3', command: 'show route table inet.3 | no-more' },
      ];
    case 'ROUTING_TABLE':
      // Sem prefixo: resumo curto (destinos + resumo por protocolo/instancia). `show route` completo no MX204 tem
      // ~1,1 M destinos e nao termina em 20 s; a tabela completa sem prefixo deixou de ser pedida ao equipamento.
      return [
        params.prefix
          ? { name: 'routing_table', command: `show route ${params.prefix} | no-more` }
          : { name: 'routing_table', command: 'show route summary | no-more', partial: true, note: JUNIPER_ROUTING_TABLE_SUMMARY_NOTE },
      ];
    case 'ARP_TABLE':
      return [{ name: 'arp', command: 'show arp | no-more' }];
    case 'MAC_TABLE':
      return [{ name: 'mac_table', command: 'show ethernet-switching table | no-more' }];
    case 'LLDP_NEIGHBORS':
      return [{ name: 'lldp', command: 'show lldp neighbors | no-more' }];
    case 'LOGS':
      return [{ name: 'logs', command: `show log messages | last ${params.lines ?? SSH_READONLY_LIMITS.defaultLines} | no-more` }];
    case 'ALARMS':
      return [{ name: 'alarms', command: 'show system alarms | no-more' }];
    case 'VLAN':
      return [{ name: 'vlan', command: 'show vlans | no-more' }];
    case 'PING': {
      const count = params.count ?? SSH_READONLY_LIMITS.defaultCount;
      const v6 = isIP(params.target!) === 6;
      // `source <ip>` e `routing-instance <ri>`: homologados no MX204 JUNOS 23.4R2-S7.4 (2026-12-22), nessa ordem.
      // `routingInstance` master e validado como padrao e NAO entra no comando (o Junos o rejeita).
      const extras = `${params.source ? ` source ${params.source}` : ''}${params.routingInstance ? ` routing-instance ${params.routingInstance}` : ''}`;
      return [{ name: 'ping', command: v6 ? `ping inet6 ${params.target} count ${count}${extras} | no-more` : `ping ${params.target} count ${count}${extras} | no-more` }];
    }
    case 'TRACEROUTE': {
      const extras = `${params.source ? ` source ${params.source}` : ''}${params.routingInstance ? ` routing-instance ${params.routingInstance}` : ''}`;
      return [{ name: 'traceroute', command: `traceroute ${params.target}${extras} | no-more` }];
    }
    default:
      return null;
  }
}

function mikroTikSections(operation: SshReadonlyOperation, params: SshReadonlyParams): SshReadonlySectionPlan[] | null {
  switch (operation) {
    case 'VERSION':
      return [
        { name: 'identity', command: '/system identity print' },
        { name: 'resource', command: '/system resource print' },
      ];
    case 'SYSTEM_RESOURCES':
      return [
        { name: 'resource', command: '/system resource print' },
        { name: 'health', command: '/system health print' },
      ];
    case 'INTERFACES_STATUS':
      return [{ name: 'interfaces', command: '/interface print' }];
    case 'INTERFACE_DETAIL':
      return [{ name: 'interface', command: `/interface print detail where name=${params.interfaceName}` }];
    case 'BGP_PEERS':
      return [{ name: 'bgp_peers', command: '/routing bgp peer print' }];
    case 'MPLS_LDP':
      return [{ name: 'ldp_neighbor', command: '/mpls ldp neighbor print' }];
    case 'ROUTING_TABLE':
      return [{ name: 'routing_table', command: params.prefix ? `/ip route print where dst-address=${params.prefix}` : '/ip route print' }];
    case 'ARP_TABLE':
      return [{ name: 'arp', command: '/ip arp print' }];
    case 'MAC_TABLE':
      return [{ name: 'mac_table', command: '/interface bridge host print' }];
    case 'LLDP_NEIGHBORS':
      return [{ name: 'lldp', command: '/ip neighbor print' }];
    case 'LOGS':
      return [{ name: 'logs', command: '/log print' }];
    case 'VLAN':
      return [{ name: 'vlan', command: '/interface vlan print' }];
    case 'PING': {
      const count = params.count ?? SSH_READONLY_LIMITS.defaultCount;
      return [{ name: 'ping', command: `ping ${params.target} count=${count}` }];
    }
    case 'TRACEROUTE': {
      const hops = params.maxHops ?? SSH_READONLY_LIMITS.defaultMaxHops;
      return [{ name: 'traceroute', command: `/tool traceroute ${params.target} max-hops=${hops} count=1` }];
    }
    default:
      return null;
  }
}

/**
 * Deny explicito (defesa em profundidade). Avaliado no comando SEM os sufixos de paginacao do Junos.
 * Se um verbo de escrita/administracao cair na allowlist por engano, continua bloqueado aqui.
 */
const FORBIDDEN_WORDS =
  /(?:^|[\s;/])(system-view|configure|configuration|commit|delete|undo|reset|clear|reboot|shutdown|reload|restart|kill|disconnect|set|edit|save|rename|remove|move|copy|format|install|upgrade|downgrade|password|snmp-agent|user-interface|enable|disable|start|stop|monitor|request|erase|factory|backup|restore|telnet|ftp|tftp|export|import|execute-run|diagnose|shell|bash|python|op)(?=[\s;/=]|$)/i;

const MAX_SECTION_COMMAND_LENGTH = SSH_READONLY_LIMITS.maxCommandLength;
const SHELL_METACHARACTERS = /[`$&;<>(){}\[\]!\\"'*?~#\t]/;

function stripJuniperPager(command: string): string {
  return command.replace(/ \| no-more$/, '');
}

const TARGET = '[A-Za-z0-9.:-]{1,253}';
const IFACE = '[A-Za-z0-9][A-Za-z0-9._/:-]{0,63}';
const PREFIX = '[0-9A-Fa-f:./]{2,49}';
/** Tunable concreto de origem (IPv4/IPv6 literal) e nome de routing-instance Junos (sem espacos/metacaracteres). */
const SOURCE_ADDR = '[0-9A-Fa-f:.]{3,45}';
const RI = '[A-Za-z0-9][A-Za-z0-9._-]{0,63}';

const ALLOWED_HUAWEI: readonly RegExp[] = [
  /^display version$/,
  /^display cpu-usage$/,
  /^display memory-usage$/,
  /^display interface brief$/,
  new RegExp(`^display interface ${IFACE}$`),
  /^display transceiver verbose$/,
  new RegExp(`^display transceiver diagnosis interface ${IFACE}$`),
  /^display bgp peer$/,
  /^display mpls ldp peer$/,
  /^display mpls ldp session$/,
  /^display mpls lsp$/,
  /^display ip routing-table$/,
  /^display ip routing-table \d{1,3}(?:\.\d{1,3}){3}$/,
  /^display ip routing-table \d{1,3}(?:\.\d{1,3}){3} \d{1,2}$/,
  /^display ipv6 routing-table [0-9A-Fa-f:]{2,39}$/,
  /^display ipv6 routing-table [0-9A-Fa-f:]{2,39} \d{1,3}$/,
  /^display arp all$/,
  /^display mac-address$/,
  /^display lldp neighbor brief$/,
  /^display logbuffer$/,
  /^display alarm active$/,
  /^display vlan$/,
  new RegExp(`^ping -c [1-5] ${TARGET}$`),
  new RegExp(`^ping -a \\d{1,3}(?:\\.\\d{1,3}){3} -c [1-5] ${TARGET}$`),
  new RegExp(`^ping ipv6 -c [1-5] ${TARGET}$`),
  new RegExp(`^tracert -m \\d{1,2} ${TARGET}$`),
  new RegExp(`^tracert -a \\d{1,3}(?:\\.\\d{1,3}){3} -m \\d{1,2} ${TARGET}$`),
  new RegExp(`^tracert ipv6 -m \\d{1,2} ${TARGET}$`),
];

const ALLOWED_JUNIPER: readonly RegExp[] = [
  /^show version$/,
  /^show chassis routing-engine$/,
  /^show system uptime$/,
  /^show interfaces terse$/,
  new RegExp(`^show interfaces ${IFACE}$`),
  /^show interfaces diagnostics optics$/,
  new RegExp(`^show interfaces diagnostics optics ${IFACE}$`),
  /^show bgp summary$/,
  /^show ldp neighbor$/,
  /^show ldp session$/,
  /^show mpls lsp$/,
  /^show route table inet\.3$/,
  /^show route summary$/,
  new RegExp(`^show route ${PREFIX}$`),
  /^show arp$/,
  /^show ethernet-switching table$/,
  /^show lldp neighbors$/,
  /^show log messages \| last \d{1,3}$/,
  /^show system alarms$/,
  /^show vlans$/,
  new RegExp(`^ping ${TARGET} count [1-5]$`),
  new RegExp(`^ping ${TARGET} count [1-5] source ${SOURCE_ADDR}$`),
  new RegExp(`^ping ${TARGET} count [1-5] routing-instance ${RI}$`),
  new RegExp(`^ping ${TARGET} count [1-5] source ${SOURCE_ADDR} routing-instance ${RI}$`),
  new RegExp(`^ping inet6 ${TARGET} count [1-5]$`),
  new RegExp(`^ping inet6 ${TARGET} count [1-5] source ${SOURCE_ADDR}$`),
  new RegExp(`^ping inet6 ${TARGET} count [1-5] routing-instance ${RI}$`),
  new RegExp(`^ping inet6 ${TARGET} count [1-5] source ${SOURCE_ADDR} routing-instance ${RI}$`),
  new RegExp(`^traceroute ${TARGET}$`),
  new RegExp(`^traceroute ${TARGET} source ${SOURCE_ADDR}$`),
  new RegExp(`^traceroute ${TARGET} routing-instance ${RI}$`),
  new RegExp(`^traceroute ${TARGET} source ${SOURCE_ADDR} routing-instance ${RI}$`),
];

const ALLOWED_MIKROTIK: readonly RegExp[] = [
  /^\/system identity print$/,
  /^\/system resource print$/,
  /^\/system health print$/,
  /^\/interface print$/,
  new RegExp(`^/interface print detail where name=${IFACE}$`),
  /^\/routing bgp peer print$/,
  /^\/mpls ldp neighbor print$/,
  /^\/ip route print$/,
  new RegExp(`^/ip route print where dst-address=${PREFIX}$`),
  /^\/ip arp print$/,
  /^\/interface bridge host print$/,
  /^\/ip neighbor print$/,
  /^\/interface vlan print$/,
  /^\/log print$/,
  new RegExp(`^ping ${TARGET} count=[1-5]$`),
  new RegExp(`^/tool traceroute ${TARGET} max-hops=\\d{1,2} count=1$`),
];

const ALLOWED_BY_VENDOR: Record<SshReadonlyVendor, readonly RegExp[]> = {
  HUAWEI_VRP: ALLOWED_HUAWEI,
  JUNIPER_JUNOS: ALLOWED_JUNIPER,
  MIKROTIK_ROUTEROS: ALLOWED_MIKROTIK,
};

/**
 * Guarda estrutural: allowlist positiva do fabricante + deny de verbos de escrita + rejeicao de
 * metacaracteres/multilinha. Lanca `SshReadonlyPolicyError('COMMAND_NOT_ALLOWED')` sem ecoar o comando.
 */
export function assertReadonlySshCommand(vendor: SshReadonlyVendor, command: string): void {
  const reject = (): never => {
    throw new SshReadonlyPolicyError('COMMAND_NOT_ALLOWED', 'Comando fora da allowlist SSH somente leitura');
  };
  if (!command || command.length > MAX_SECTION_COMMAND_LENGTH) reject();
  if (/[\r\n\0]/.test(command)) reject();
  const normalized = command.trim().replace(/\s+/g, ' ');
  if (normalized !== command) reject();
  if (SHELL_METACHARACTERS.test(normalized)) reject();
  const core = vendor === 'JUNIPER_JUNOS' ? stripJuniperPager(normalized) : normalized;
  if (vendor === 'JUNIPER_JUNOS') {
    // Unico pipe permitido no Junos: `| last N` (pagina de logs); o restante do comando nao pode conter `|`.
    if (!/^[^|]+(?: \| last \d{1,3})?$/.test(core)) reject();
    if (!/^[^|]+(?: \| last \d{1,3})? \| no-more$/.test(normalized)) reject();
  } else if (core.includes('|')) {
    reject();
  }
  if (FORBIDDEN_WORDS.test(core)) reject();
  if (!ALLOWED_BY_VENDOR[vendor].some((pattern) => pattern.test(core))) reject();
}

/**
 * Capacidades negativas por plataforma (fail-closed, 422 especifico) e excecoes ao template padrao.
 *
 * Juniper MX204 (JUNOS 23.4R2-S7.4, homologacao real IMPLANTAR 2026-12-22):
 *  - `MAC_TABLE`: `show ethernet-switching table` e comando da familia EX/QFX (ethernet-switching); o MX204
 *    (router) responde "syntax error, expecting <command>" e ainda ecoa o texto pos-"ethernet-switching table"
 *    como se fosse comando — por isso e 422 antes de abrir SSH, nao uma secao que falha;
 *  - `VLAN`: idem (`show vlans` e de switches EX/QFX; no MX os dominios L2 sao bridge domains).
 * Nao ha template homologado para esses dois no MX204; permanecem disponiveis para nos Junos de switch (EX/QFX)
 * quando houver evidencia real de campo.
 */
const UNSUPPORTED_BY_PLATFORM: Partial<Record<SshReadonlyPlatform, readonly SshReadonlyOperation[]>> = {
  HUAWEI_S6750_V600: ['ARP_TABLE', 'OPTICAL_TRANSCEIVERS'],
  HUAWEI_NE8000_V800: ['OPTICAL_TRANSCEIVERS'],
  HUAWEI_NE40_V800: ['OPTICAL_TRANSCEIVERS'],
  JUNIPER_MX_JUNOS: ['MAC_TABLE', 'VLAN'],
};

function assertPlatformCapability(platform: SshReadonlyPlatform, operation: SshReadonlyOperation): void {
  if (UNSUPPORTED_BY_PLATFORM[platform]?.includes(operation)) {
    throw new SshReadonlyPolicyError(
      'OPERATION_NOT_SUPPORTED_FOR_PLATFORM',
      `Operacao ${operation} nao e suportada para ${platform}`,
    );
  }
}

function defaultPlatformFor(vendor: SshReadonlyVendor): SshReadonlyPlatform {
  return vendor === 'HUAWEI_VRP' ? 'HUAWEI_GENERIC' : vendor === 'JUNIPER_JUNOS' ? 'JUNIPER_JUNOS' : 'MIKROTIK_ROUTEROS';
}

/**
 * Monta o plano de execucao (secoes + comandos) para (fabricante, operacao, parametros, plataforma).
 * Operacao sem template para o fabricante -> OPERATION_NOT_SUPPORTED_FOR_VENDOR.
 * Operacao sem comando homologado na familia/firmware -> OPERATION_NOT_SUPPORTED_FOR_PLATFORM.
 */
export function buildSshReadonlyPlan(
  vendor: SshReadonlyVendor,
  operation: SshReadonlyOperation,
  rawParams?: Record<string, unknown>,
  platform: SshReadonlyPlatform = defaultPlatformFor(vendor),
): SshReadonlyPlan {
  assertPlatformCapability(platform, operation);
  const params = validateSshReadonlyParams(operation, rawParams, vendor);
  const sections =
    vendor === 'HUAWEI_VRP'
      ? huaweiSections(operation, params, platform)
      : vendor === 'JUNIPER_JUNOS'
        ? juniperSections(operation, params)
        : mikroTikSections(operation, params);
  if (!sections || sections.length === 0) {
    throw new SshReadonlyPolicyError(
      'OPERATION_NOT_SUPPORTED_FOR_VENDOR',
      `Operacao ${operation} nao e suportada para ${vendor}`,
    );
  }
  for (const section of sections) assertReadonlySshCommand(vendor, section.command);
  return { vendor, operation, sections };
}

export function isSshReadonlyOperation(value: unknown): value is SshReadonlyOperation {
  return typeof value === 'string' && (SSH_READONLY_OPERATIONS as readonly string[]).includes(value);
}
