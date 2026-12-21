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
}

export interface SshReadonlySectionPlan {
  name: string;
  command: string;
}

export interface SshReadonlyPlan {
  vendor: SshReadonlyVendor;
  operation: SshReadonlyOperation;
  sections: SshReadonlySectionPlan[];
}

export type SshReadonlyPolicyErrorCode =
  | 'OPERATION_NOT_SUPPORTED_FOR_VENDOR'
  | 'PARAM_REQUIRED'
  | 'PARAM_NOT_ALLOWED'
  | 'PARAM_INVALID'
  | 'COMMAND_NOT_ALLOWED';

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
  PING: { required: ['target'], optional: ['count'] },
  TRACEROUTE: { required: ['target'], optional: ['maxHops'] },
};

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
  if (params.count !== undefined) {
    if (!intInRange(params.count, SSH_READONLY_LIMITS.minCount, SSH_READONLY_LIMITS.maxCount)) {
      throw new SshReadonlyPolicyError('PARAM_INVALID', `count deve ser inteiro entre ${SSH_READONLY_LIMITS.minCount} e ${SSH_READONLY_LIMITS.maxCount}`);
    }
    out.count = params.count;
  }
  if (params.maxHops !== undefined) {
    if (vendor === 'JUNIPER_JUNOS') {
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

function huaweiSections(operation: SshReadonlyOperation, params: SshReadonlyParams): SshReadonlySectionPlan[] | null {
  switch (operation) {
    case 'VERSION':
      return [{ name: 'version', command: 'display version' }];
    case 'SYSTEM_RESOURCES':
      return [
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
      // Homologacao 2026-12-21: o VRP V600 (S6750/S6750-H) rejeita `display arp all` ("Too many parameters") e aceita
      // `display arp`; porem o VRP V800 (NE8000) rejeita `display arp` ("Incomplete command") e exige `display arp all`.
      // Nao ha um comando unico para as duas familias: mantem-se o classico `display arp all` (V200/V800) e a
      // incompatibilidade do V600 fica documentada na matriz de homologacao.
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
      return [{ name: 'ping', command: v6 ? `ping ipv6 -c ${count} ${params.target}` : `ping -c ${count} ${params.target}` }];
    }
    case 'TRACEROUTE': {
      const hops = params.maxHops ?? SSH_READONLY_LIMITS.defaultMaxHops;
      const v6 = isIP(params.target!) === 6;
      return [{ name: 'traceroute', command: v6 ? `tracert ipv6 -m ${hops} ${params.target}` : `tracert -m ${hops} ${params.target}` }];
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
      return [{ name: 'routing_table', command: params.prefix ? `show route ${params.prefix} | no-more` : 'show route | no-more' }];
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
      return [{ name: 'ping', command: v6 ? `ping inet6 ${params.target} count ${count} | no-more` : `ping ${params.target} count ${count} | no-more` }];
    }
    case 'TRACEROUTE':
      return [{ name: 'traceroute', command: `traceroute ${params.target} | no-more` }];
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
  new RegExp(`^ping ipv6 -c [1-5] ${TARGET}$`),
  new RegExp(`^tracert -m \\d{1,2} ${TARGET}$`),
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
  /^show route$/,
  new RegExp(`^show route ${PREFIX}$`),
  /^show arp$/,
  /^show ethernet-switching table$/,
  /^show lldp neighbors$/,
  /^show log messages \| last \d{1,3}$/,
  /^show system alarms$/,
  /^show vlans$/,
  new RegExp(`^ping ${TARGET} count [1-5]$`),
  new RegExp(`^ping inet6 ${TARGET} count [1-5]$`),
  new RegExp(`^traceroute ${TARGET}$`),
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
 * Monta o plano de execucao (secoes + comandos) para (fabricante, operacao, parametros).
 * Operacao sem template para o fabricante -> OPERATION_NOT_SUPPORTED_FOR_VENDOR.
 */
export function buildSshReadonlyPlan(
  vendor: SshReadonlyVendor,
  operation: SshReadonlyOperation,
  rawParams?: Record<string, unknown>,
): SshReadonlyPlan {
  const params = validateSshReadonlyParams(operation, rawParams, vendor);
  const sections =
    vendor === 'HUAWEI_VRP'
      ? huaweiSections(operation, params)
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
