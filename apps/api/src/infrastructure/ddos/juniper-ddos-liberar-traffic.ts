import type {
  HostRecord,
  JuniperDdosLiberarRow,
  JuniperDdosLiberarSnmpSourceState,
  JuniperDdosLiberarStatusDto,
  JuniperDdosLiberarTrafficDto,
  JuniperDdosLiberarTrafficRowDto,
  NetworkInterface,
} from '@gmj/shared';
import { isJuniperVendor } from '../ssh/ssh-driver-select';

/**
 * Tráfego SNMP dos clientes listados pelo `ddos_liberar.py` (painel do MX204).
 *
 * NÃO coleta nada: só LÊ o que o poller SNMP EXISTENTE já gravou (interfaces
 * do host no inventário + última amostra válida). Não abre SNMP nem SSH, não
 * cria polling, não usa credenciais.
 *
 * Associação cliente → tráfego (conferência obrigatória):
 *  1. o host do inventário precisa ser Juniper, ter SNMP habilitado e o mesmo
 *     endereço da consulta SSH (managementIp, ssh.host ou snmp.host);
 *  2. a INTERFACE do script precisa corresponder a EXATAMENTE UMA interface
 *     SNMP com `name` (ifName) idêntico — sem aproximação por descrição,
 *     alias, caixa ou prefixo. Zero ou várias = não associa.
 */

export interface JuniperDdosLiberarTrafficConfig {
  /** Id do MX204 no inventário (`DDOS_JUNIPER_LIBERAR_SNMP_DEVICE_ID`). */
  snmpDeviceId: string | null;
  /** Endereço da consulta SSH, usado para conferir a identidade do host do inventário. */
  sshHost: string | null;
  pollIntervalSeconds: number;
  pollingEnabled: boolean;
  /** Amostra mais antiga que isto é marcada como desatualizada. */
  staleAfterMs: number;
}

export type JuniperDdosLiberarTrafficHost = Pick<
  HostRecord,
  'id' | 'hostname' | 'vendor' | 'snmpEnabled' | 'managementIp' | 'ssh' | 'snmp' | 'interfaces'
>;

export interface JuniperDdosLiberarTrafficDependencies {
  config: JuniperDdosLiberarTrafficConfig;
  /** Última coleta do script (nunca abre SSH: `status()`). */
  liberar: { status(): Promise<JuniperDdosLiberarStatusDto> };
  /** Leitura do inventário (sem credenciais). */
  hosts: { getHost(id: string): Promise<JuniperDdosLiberarTrafficHost | null> };
  now?: () => number;
}

/** Janela padrão: 3 ciclos do poller, nunca menos que 5 minutos. */
export function defaultStaleAfterMs(pollIntervalSeconds: number): number {
  return Math.max(3 * pollIntervalSeconds * 1_000, 5 * 60_000);
}

function sourceState(
  host: JuniperDdosLiberarTrafficHost | null,
  config: JuniperDdosLiberarTrafficConfig,
): JuniperDdosLiberarSnmpSourceState {
  if (!config.snmpDeviceId) return 'NOT_CONFIGURED';
  if (!host) return 'DEVICE_NOT_FOUND';
  if (!isJuniperVendor(host.vendor)) return 'DEVICE_NOT_JUNIPER';
  const addresses = [host.managementIp, host.ssh?.host, host.snmp?.host]
    .map((value) => value?.trim())
    .filter((value): value is string => Boolean(value));
  if (!config.sshHost || !addresses.includes(config.sshHost)) return 'DEVICE_IDENTITY_UNCONFIRMED';
  if (!host.snmpEnabled) return 'SNMP_DISABLED';
  return 'OK';
}

function trafficRow(
  row: JuniperDdosLiberarRow,
  host: JuniperDdosLiberarTrafficHost | null,
  state: JuniperDdosLiberarSnmpSourceState,
  staleBefore: number,
): JuniperDdosLiberarTrafficRowDto {
  const base = {
    cliente: row.cliente,
    interface: row.interface,
    modo: row.modo,
    situacao: row.situacao,
    snmpInterface: null,
    rxBps: null,
    txBps: null,
    sampleAt: null,
  };
  if (state !== 'OK' || !host) return { ...base, match: 'SOURCE_UNAVAILABLE', quality: 'NOT_ASSOCIATED' };
  const name = row.interface.trim();
  if (name === '' || name === '-') return { ...base, match: 'NO_INTERFACE', quality: 'NOT_ASSOCIATED' };

  const candidates = host.interfaces.filter((item: NetworkInterface) => item.name === name);
  if (candidates.length === 0) return { ...base, match: 'NOT_FOUND', quality: 'NOT_ASSOCIATED' };
  if (candidates.length > 1) return { ...base, match: 'AMBIGUOUS', quality: 'NOT_ASSOCIATED' };

  const snmpInterface = candidates[0]!;
  const sampleAt = snmpInterface.telemetryAvailable ? (snmpInterface.telemetryUpdatedAt ?? null) : null;
  const sampleMs = sampleAt ? Date.parse(sampleAt) : Number.NaN;
  if (!sampleAt || !Number.isFinite(sampleMs)) {
    return { ...base, match: 'MATCHED', quality: 'NO_SAMPLES', snmpInterface };
  }
  return {
    ...base,
    match: 'MATCHED',
    quality: sampleMs < staleBefore ? 'STALE' : 'FRESH',
    snmpInterface,
    rxBps: snmpInterface.rxBps,
    txBps: snmpInterface.txBps,
    sampleAt,
  };
}

export class JuniperDdosLiberarTrafficService {
  constructor(private readonly dependencies: JuniperDdosLiberarTrafficDependencies) {}

  async traffic(): Promise<JuniperDdosLiberarTrafficDto> {
    const { config, liberar, hosts } = this.dependencies;
    const now = this.dependencies.now?.() ?? Date.now();
    const [status, host] = await Promise.all([
      liberar.status(),
      config.snmpDeviceId ? hosts.getHost(config.snmpDeviceId).catch(() => null) : Promise.resolve(null),
    ]);
    const state = sourceState(host, config);
    const rows = status.lastSuccess?.parse.rows ?? [];
    return {
      generatedAt: new Date(now).toISOString(),
      source: {
        state,
        deviceId: config.snmpDeviceId,
        hostname: host?.hostname ?? null,
        pollIntervalSeconds: config.pollIntervalSeconds,
        pollingEnabled: config.pollingEnabled,
        staleAfterSeconds: Math.round(config.staleAfterMs / 1_000),
      },
      basedOnCollectionAt: status.lastSuccess?.finishedAt ?? null,
      rows: rows.map((row) => trafficRow(row, host, state, now - config.staleAfterMs)),
    };
  }
}

const DEVICE_ID = /^[A-Za-z0-9_.:-]{1,160}$/;

/**
 * `DDOS_JUNIPER_LIBERAR_SNMP_DEVICE_ID`: id do MX204 no inventário. Valor
 * malformado é ignorado (fonte `NOT_CONFIGURED`), sem derrubar a API.
 */
export function loadJuniperDdosLiberarTrafficConfig(
  env: Record<string, string | undefined>,
  options: { sshHost: string | null; pollIntervalSeconds: number; pollingEnabled: boolean },
): JuniperDdosLiberarTrafficConfig & { configError: string | null } {
  const raw = env.DDOS_JUNIPER_LIBERAR_SNMP_DEVICE_ID?.trim() || null;
  const valid = raw !== null && DEVICE_ID.test(raw);
  return {
    snmpDeviceId: valid ? raw : null,
    sshHost: options.sshHost,
    pollIntervalSeconds: options.pollIntervalSeconds,
    pollingEnabled: options.pollingEnabled,
    staleAfterMs: defaultStaleAfterMs(options.pollIntervalSeconds),
    configError: raw !== null && !valid ? 'DDOS_JUNIPER_LIBERAR_SNMP_DEVICE_ID inválido' : null,
  };
}
