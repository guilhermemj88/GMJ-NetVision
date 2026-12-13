/**
 * Reconstrucao automatica do snapshot de discovery quando um perfil volta a ser elegivel.
 *
 * Por que existe: o snapshot (cache em memoria) so era montado na partida da API ou em descoberta
 * manual. Um perfil que ficou sem ele (leitura falha, peer ausente da configuracao naquele momento,
 * interface sem banda...) continuava bloqueado em SNAPSHOT_UNAVAILABLE mesmo depois de a interface
 * voltar a UP, ate alguem reiniciar a API.
 *
 * Regras:
 * - so perfis SEM snapshot utilizavel, com interface UP CONFIRMADA por amostra SNMP recente, em
 *   verificacoes consecutivas (interface DOWN nao e falha e nunca gera leitura);
 * - uma leitura por device atende todos os perfis dele; intervalo minimo, recuo exponencial em falha
 *   temporaria, espera longa quando a configuracao nao traz o perfil e teto por hora;
 * - quem roda e o dono da lease do FAST (`canRun`), um ciclo por vez: sem leitura duplicada;
 * - nada e escrito no equipamento nem no banco; modo e politica dos perfis nao mudam.
 */
import type { SnapshotRecoveryResult, SnapshotUnresolvedReason } from './mitigation-service';

export interface SnapshotGap {
  profileId: string;
  deviceId: string;
  interfaceName: string;
  family: string;
  mode: string;
  operStatus: string | null;
  /** Ultima amostra SNMP da interface (ms epoch), ou null. */
  lastSnmpSampleAt: number | null;
}

export interface SnapshotRecoveryDeps {
  /** Perfis habilitados SEM snapshot utilizavel agora. */
  listGaps(): Promise<SnapshotGap[]>;
  recover(deviceId: string, profileIds: readonly string[]): Promise<SnapshotRecoveryResult>;
  /** Dono da lease, motor pronto, nenhum comando em curso. */
  canRun(): boolean;
  /** Snapshot novo: o motor descarta contadores anteriores (exige amostras novas). */
  onRecovered(profileIds: readonly string[]): void;
  logger: {
    info(meta: Record<string, unknown>, message: string): void;
    warn(meta: Record<string, unknown>, message: string): void;
    error(meta: Record<string, unknown>, message: string): void;
  };
  now?: () => number;
  options?: Partial<SnapshotRecoveryOptions>;
}

export interface SnapshotRecoveryOptions {
  intervalMs: number;
  /** Verificacoes consecutivas em UP confirmado antes de ler (absorve oscilacao). */
  stableChecks: number;
  snmpMaxAgeMs: number;
  /** Intervalo minimo entre leituras do mesmo device. */
  deviceMinIntervalMs: number;
  /** Recuo em falha temporaria de leitura (a ultima posicao se repete). */
  failureBackoffMs: readonly number[];
  /** Configuracao lida e sem o perfil: espera longa. */
  absentRetryMs: number;
  /** Mesmo caso, depois de a interface cair e voltar. */
  absentAfterFlapMs: number;
  maxReadsPerDevicePerHour: number;
}

export const SNAPSHOT_RECOVERY_DEFAULTS: SnapshotRecoveryOptions = {
  intervalMs: 30_000,
  stableChecks: 2,
  snmpMaxAgeMs: 600_000,
  deviceMinIntervalMs: 120_000,
  failureBackoffMs: [60_000, 120_000, 300_000, 900_000, 1_800_000],
  absentRetryMs: 6 * 3_600_000,
  absentAfterFlapMs: 1_800_000,
  maxReadsPerDevicePerHour: 8,
};

interface ProfileState {
  stable: number;
  notBefore: number;
  /** Ultima leitura do equipamento que nao trouxe este perfil. */
  absentSince: number | null;
  reason: SnapshotUnresolvedReason | null;
}

interface DeviceState {
  notBefore: number;
  failures: number;
  reads: number[];
}

export interface SnapshotRecovery {
  start(): void;
  stop(): void;
  tick(): Promise<void>;
  status(): { waiting: number; recovered: number; deviceReads: number; failures: number };
}

export function createSnapshotRecovery(deps: SnapshotRecoveryDeps): SnapshotRecovery {
  const options = { ...SNAPSHOT_RECOVERY_DEFAULTS, ...deps.options };
  const now = deps.now ?? (() => Date.now());
  const profiles = new Map<string, ProfileState>();
  const devices = new Map<string, DeviceState>();
  let timer: ReturnType<typeof setInterval> | null = null;
  let running = false;
  let stopped = false;
  let recoveredTotal = 0;
  let readsTotal = 0;
  let failuresTotal = 0;

  const stateOf = (id: string): ProfileState => {
    let state = profiles.get(id);
    if (!state) profiles.set(id, (state = { stable: 0, notBefore: 0, absentSince: null, reason: null }));
    return state;
  };
  const deviceOf = (id: string): DeviceState => {
    let state = devices.get(id);
    if (!state) devices.set(id, (state = { notBefore: 0, failures: 0, reads: [] }));
    return state;
  };
  const label = (gap: SnapshotGap) => `${gap.interfaceName}/${gap.family}`;

  async function recoverDevice(deviceId: string, gaps: SnapshotGap[]): Promise<void> {
    const device = deviceOf(deviceId);
    const result = await deps.recover(
      deviceId,
      gaps.map((gap) => gap.profileId),
    );
    const at = now();
    if (result.deviceRead) {
      readsTotal += 1;
      device.reads.push(at);
      device.notBefore = at + options.deviceMinIntervalMs;
    }
    if (result.status === 'BUSY' || result.status === 'SUPERSEDED') return;
    if (result.status !== 'OK') {
      failuresTotal += 1;
      device.failures += 1;
      const wait =
        options.failureBackoffMs[
          Math.min(device.failures, options.failureBackoffMs.length) - 1
        ]!;
      device.notBefore = at + wait;
      deps.logger.warn(
        {
          deviceId,
          status: result.status,
          error: result.error,
          attempt: device.failures,
          nextAttemptInMs: wait,
          interfaces: gaps.map(label),
        },
        'auto: snapshot nao recuperado — falha temporaria, nova tentativa agendada',
      );
      return;
    }
    if (result.deviceRead) device.failures = 0;
    if (result.recovered.length > 0) {
      recoveredTotal += result.recovered.length;
      deps.onRecovered(result.recovered);
      const done = gaps.filter((gap) => result.recovered.includes(gap.profileId));
      for (const gap of done) profiles.delete(gap.profileId);
      deps.logger.info(
        {
          deviceId,
          profiles: result.recovered,
          interfaces: done.map(label),
          deviceRead: result.deviceRead,
        },
        'auto: snapshot recuperado',
      );
    }
    const changed: Array<{ interface: string; mode: string; reason: string }> = [];
    for (const item of result.unresolved) {
      const state = stateOf(item.profileId);
      // So o resultado vindo do equipamento merece espera longa; as pre-checagens de banco sao
      // gratuitas e voltam no intervalo curto.
      const fromDevice = item.reason === 'NOT_IN_DEVICE_CONFIG';
      state.absentSince = fromDevice ? at : null;
      state.notBefore = at + (fromDevice ? options.absentRetryMs : options.deviceMinIntervalMs);
      if (state.reason !== item.reason) {
        state.reason = item.reason;
        const gap = gaps.find((g) => g.profileId === item.profileId);
        if (gap) changed.push({ interface: label(gap), mode: gap.mode, reason: item.reason });
      }
    }
    if (changed.length > 0)
      deps.logger.warn(
        { deviceId, profiles: changed },
        'auto: snapshot nao recuperado — perfil continua bloqueado',
      );
  }

  async function cycle(): Promise<void> {
    if (!deps.canRun()) return;
    const gaps = await deps.listGaps();
    const at = now();
    const present = new Set(gaps.map((gap) => gap.profileId));
    for (const id of profiles.keys()) if (!present.has(id)) profiles.delete(id);
    const byDevice = new Map<string, { gaps: SnapshotGap[]; due: boolean }>();
    for (const gap of gaps) {
      const state = stateOf(gap.profileId);
      if ((gap.operStatus ?? '').toUpperCase() !== 'UP') {
        state.stable = 0;
        // Caiu: quando voltar merece nova tentativa, sem permitir leitura a cada oscilacao.
        if (state.absentSince !== null)
          state.notBefore = Math.min(state.notBefore, state.absentSince + options.absentAfterFlapMs);
        else state.notBefore = 0;
        continue;
      }
      // UP sem amostra recente: estado nao confirmado (falha temporaria de telemetria). Nao le o
      // equipamento e preserva o recuo ja acumulado.
      if (gap.lastSnmpSampleAt === null || at - gap.lastSnmpSampleAt > options.snmpMaxAgeMs) {
        state.stable = 0;
        continue;
      }
      state.stable += 1;
      if (state.stable < options.stableChecks) continue;
      const entry = byDevice.get(gap.deviceId) ?? { gaps: [], due: false };
      entry.gaps.push(gap);
      if (at >= state.notBefore) entry.due = true;
      byDevice.set(gap.deviceId, entry);
    }
    for (const [deviceId, entry] of byDevice) {
      if (stopped || !deps.canRun()) return;
      if (!entry.due) continue;
      const device = deviceOf(deviceId);
      device.reads = device.reads.filter((t) => at - t < 3_600_000);
      if (at < device.notBefore || device.reads.length >= options.maxReadsPerDevicePerHour) continue;
      // A mesma leitura atende todos os perfis elegiveis do device, mesmo os ainda em espera.
      await recoverDevice(deviceId, entry.gaps);
    }
  }

  async function tick(): Promise<void> {
    if (running || stopped) return;
    running = true;
    try {
      await cycle();
    } catch (error) {
      deps.logger.error(
        { error: error instanceof Error ? error.message : String(error) },
        'auto: falha no ciclo de recuperacao de snapshot',
      );
    } finally {
      running = false;
    }
  }

  return {
    start() {
      if (timer || stopped) return;
      timer = setInterval(() => void tick(), options.intervalMs);
      timer.unref?.();
    },
    stop() {
      stopped = true;
      if (timer) clearInterval(timer);
      timer = null;
    },
    tick,
    status: () => ({
      waiting: profiles.size,
      recovered: recoveredTotal,
      deviceReads: readsTotal,
      failures: failuresTotal,
    }),
  };
}
