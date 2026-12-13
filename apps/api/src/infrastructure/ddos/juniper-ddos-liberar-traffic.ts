import type {
  HostRecord,
  JuniperDdosLiberarObservedIntervalDto,
  JuniperDdosLiberarRow,
  JuniperDdosLiberarSnmpSourceState,
  JuniperDdosLiberarStatusDto,
  JuniperDdosLiberarTrafficDto,
  JuniperDdosLiberarTrafficRowDto,
  NetworkInterface,
} from '@gmj/shared';
import { isJuniperVendor } from '../ssh/ssh-driver-select';
import type { JuniperDdosLiberarSampleTimesReader } from './juniper-ddos-liberar-sample-times';

/**
 * Tráfego SNMP dos clientes listados pelo `ddos_liberar.py` (painel do MX204).
 *
 * NÃO coleta nada: só LÊ o que o poller SNMP EXISTENTE já gravou (interfaces
 * do host no inventário, última amostra válida e horários das últimas
 * amostras). Não abre SNMP nem SSH, não cria polling, não usa credenciais.
 *
 * Associação cliente → tráfego (conferência obrigatória):
 *  1. o host do inventário precisa ser Juniper, ter SNMP habilitado e o mesmo
 *     endereço da consulta SSH (managementIp, ssh.host ou snmp.host);
 *  2. a INTERFACE do script precisa corresponder a EXATAMENTE UMA interface
 *     SNMP com `name` (ifName) idêntico — sem aproximação por descrição,
 *     alias, caixa ou prefixo. Zero ou várias = não associa.
 *
 * Atualidade: a amostra é "desatualizada" quando a idade passa de
 * `DDOS_JUNIPER_LIBERAR_SNMP_STALE_SECONDS` (padrão 20 min). O intervalo
 * exibido é o OBSERVADO entre as últimas amostras gravadas — nunca o valor
 * configurado do poller, que em produção não corresponde ao real.
 */

export const DEFAULT_SNMP_STALE_SECONDS = 1_200;
const STALE_SECONDS_MIN = 60;
const STALE_SECONDS_MAX = 86_400;
/** Amostras por interface usadas para medir o intervalo (6 intervalos). */
export const OBSERVED_SAMPLES_PER_INTERFACE = 7;

export interface JuniperDdosLiberarTrafficConfig {
  /** Id do MX204 no inventário (`DDOS_JUNIPER_LIBERAR_SNMP_DEVICE_ID`). */
  snmpDeviceId: string | null;
  /** Endereço da consulta SSH, usado para conferir a identidade do host do inventário. */
  sshHost: string | null;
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
  /** Horários das últimas amostras gravadas (opcional; sem ele o intervalo fica desconhecido). */
  sampleTimes?: JuniperDdosLiberarSampleTimesReader;
  now?: () => number;
}

function median(values: readonly number[]): number {
  const sorted = [...values].sort((left, right) => left - right);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[middle]! : (sorted[middle - 1]! + sorted[middle]!) / 2;
}

/** Intervalos (s) entre horários consecutivos, em qualquer ordem de entrada; duplicados são ignorados. */
export function sampleIntervalsSeconds(times: readonly Date[]): number[] {
  const ms = [...new Set(times.map((time) => time.getTime()).filter(Number.isFinite))].sort((a, b) => a - b);
  const intervals: number[] = [];
  for (let index = 1; index < ms.length; index++) intervals.push((ms[index]! - ms[index - 1]!) / 1_000);
  return intervals;
}

/** Mediana/mín./máx. dos intervalos observados; null com menos de 2 amostras distintas. */
export function observedInterval(times: readonly Date[]): JuniperDdosLiberarObservedIntervalDto | null {
  const intervals = sampleIntervalsSeconds(times);
  if (intervals.length === 0) return null;
  return {
    medianSeconds: Math.round(median(intervals)),
    minSeconds: Math.round(Math.min(...intervals)),
    maxSeconds: Math.round(Math.max(...intervals)),
    intervals: intervals.length,
  };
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

type MatchResult =
  | { match: 'MATCHED'; snmpInterface: NetworkInterface }
  | { match: Exclude<JuniperDdosLiberarTrafficRowDto['match'], 'MATCHED'> };

function matchInterface(
  row: JuniperDdosLiberarRow,
  host: JuniperDdosLiberarTrafficHost | null,
  state: JuniperDdosLiberarSnmpSourceState,
): MatchResult {
  if (state !== 'OK' || !host) return { match: 'SOURCE_UNAVAILABLE' };
  const name = row.interface.trim();
  if (name === '' || name === '-') return { match: 'NO_INTERFACE' };
  const candidates = host.interfaces.filter((item: NetworkInterface) => item.name === name);
  if (candidates.length === 0) return { match: 'NOT_FOUND' };
  if (candidates.length > 1) return { match: 'AMBIGUOUS' };
  return { match: 'MATCHED', snmpInterface: candidates[0]! };
}

function trafficRow(
  row: JuniperDdosLiberarRow,
  matched: MatchResult,
  times: readonly Date[] | undefined,
  now: number,
  staleAfterMs: number,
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
    sampleAgeSeconds: null,
    observedInterval: null,
  };
  if (matched.match !== 'MATCHED') return { ...base, match: matched.match, quality: 'NOT_ASSOCIATED' };

  const { snmpInterface } = matched;
  const interval = times ? observedInterval(times) : null;
  const sampleAt = snmpInterface.telemetryAvailable ? (snmpInterface.telemetryUpdatedAt ?? null) : null;
  const sampleMs = sampleAt ? Date.parse(sampleAt) : Number.NaN;
  if (!sampleAt || !Number.isFinite(sampleMs)) {
    return { ...base, match: 'MATCHED', quality: 'NO_SAMPLES', snmpInterface, observedInterval: interval };
  }
  const ageMs = Math.max(0, now - sampleMs);
  return {
    ...base,
    match: 'MATCHED',
    quality: ageMs > staleAfterMs ? 'STALE' : 'FRESH',
    snmpInterface,
    rxBps: snmpInterface.rxBps,
    txBps: snmpInterface.txBps,
    sampleAt,
    sampleAgeSeconds: Math.round(ageMs / 1_000),
    observedInterval: interval,
  };
}

export class JuniperDdosLiberarTrafficService {
  constructor(private readonly dependencies: JuniperDdosLiberarTrafficDependencies) {}

  async traffic(): Promise<JuniperDdosLiberarTrafficDto> {
    const { config, liberar, hosts, sampleTimes } = this.dependencies;
    const now = this.dependencies.now?.() ?? Date.now();
    const [status, host] = await Promise.all([
      liberar.status(),
      config.snmpDeviceId ? hosts.getHost(config.snmpDeviceId).catch(() => null) : Promise.resolve(null),
    ]);
    const state = sourceState(host, config);
    const rows = status.lastSuccess?.parse.rows ?? [];
    const matches = rows.map((row) => matchInterface(row, host, state));
    const matchedIds = matches.flatMap((item) => (item.match === 'MATCHED' ? [item.snmpInterface.id] : []));
    const times =
      sampleTimes && matchedIds.length > 0
        ? await sampleTimes
            .recentSampleTimes(matchedIds, OBSERVED_SAMPLES_PER_INTERFACE)
            .catch(() => new Map<string, Date[]>())
        : new Map<string, Date[]>();

    const trafficRows = rows.map((row, index) => {
      const matched = matches[index]!;
      const rowTimes = matched.match === 'MATCHED' ? times.get(matched.snmpInterface.id) : undefined;
      return trafficRow(row, matched, rowTimes, now, config.staleAfterMs);
    });
    const allIntervals = [...new Set(matchedIds)].flatMap((id) => sampleIntervalsSeconds(times.get(id) ?? []));

    return {
      generatedAt: new Date(now).toISOString(),
      source: {
        state,
        deviceId: config.snmpDeviceId,
        hostname: host?.hostname ?? null,
        pollingEnabled: config.pollingEnabled,
        staleAfterSeconds: Math.round(config.staleAfterMs / 1_000),
        observedIntervalSeconds: allIntervals.length > 0 ? Math.round(median(allIntervals)) : null,
      },
      basedOnCollectionAt: status.lastSuccess?.finishedAt ?? null,
      rows: trafficRows,
    };
  }
}

const DEVICE_ID = /^[A-Za-z0-9_.:-]{1,160}$/;

/**
 * Configuração do tráfego do painel. Valores malformados NÃO derrubam a API:
 *  - `DDOS_JUNIPER_LIBERAR_SNMP_DEVICE_ID` inválido → fonte `NOT_CONFIGURED`;
 *  - `DDOS_JUNIPER_LIBERAR_SNMP_STALE_SECONDS` inválido → padrão (1200 s).
 * Em ambos os casos `configError` explica o motivo (para o log da API).
 */
export function loadJuniperDdosLiberarTrafficConfig(
  env: Record<string, string | undefined>,
  options: { sshHost: string | null; pollingEnabled: boolean },
): JuniperDdosLiberarTrafficConfig & { configError: string | null } {
  const errors: string[] = [];
  const rawId = env.DDOS_JUNIPER_LIBERAR_SNMP_DEVICE_ID?.trim() || null;
  const validId = rawId !== null && DEVICE_ID.test(rawId);
  if (rawId !== null && !validId) errors.push('DDOS_JUNIPER_LIBERAR_SNMP_DEVICE_ID inválido');

  const rawStale = env.DDOS_JUNIPER_LIBERAR_SNMP_STALE_SECONDS?.trim() || null;
  let staleSeconds = DEFAULT_SNMP_STALE_SECONDS;
  if (rawStale !== null) {
    const value = Number(rawStale);
    if (/^\d+$/.test(rawStale) && Number.isInteger(value) && value >= STALE_SECONDS_MIN && value <= STALE_SECONDS_MAX) {
      staleSeconds = value;
    } else {
      errors.push(
        `DDOS_JUNIPER_LIBERAR_SNMP_STALE_SECONDS fora de ${STALE_SECONDS_MIN}..${STALE_SECONDS_MAX}: usando ${DEFAULT_SNMP_STALE_SECONDS}`,
      );
    }
  }

  return {
    snmpDeviceId: validId ? rawId : null,
    sshHost: options.sshHost,
    pollingEnabled: options.pollingEnabled,
    staleAfterMs: staleSeconds * 1_000,
    configError: errors.length > 0 ? errors.join('; ') : null,
  };
}
