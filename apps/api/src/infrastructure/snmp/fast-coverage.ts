/**
 * Cobertura de monitoramento do AUTO/FAST.
 *
 * Por que existe: em 01/12/2026 o AUTO ficou 13 h sem avaliar nenhum perfil e nada acusou, porque
 * "API ativa", "SNMP respondendo" e "watchdog com sucesso" eram verdadeiros. Aqui a saude e medida pelo
 * que importa: a posse (lease) esta valida, o motor esta decidindo, a coleta SNMP esta chegando e os
 * perfis ELEGIVEIS (interface UP) estao realmente sendo avaliados.
 *
 * Regras de classificacao (por perfil habilitado em AUTO ou ALERT_ONLY):
 * - EVALUATED          decisao recente com telemetria e snapshot (inclui bloqueios por outros motivos);
 * - DOWN_EXPECTED      interface nao esta UP e sem telemetria: NAO e falha do FAST;
 * - DOWN_NO_SNAPSHOT   interface DOWN sem snapshot de discovery: informativo;
 * - UP_NO_SNAPSHOT     interface UP sem snapshot de discovery (perfil nao protegido);
 * - UP_NO_SNMP         interface "UP" no cadastro mas sem amostra SNMP recente (estado nao confirmado);
 * - UP_NO_TELEMETRY    interface UP com amostras, mas o FAST nao entrega telemetria valida (ex.: direcao);
 * - NOT_EVALUATED      sem decisao recente apesar de lease/motor ok (lacuna de monitoramento).
 *
 * Gravidade: CRITICAL = perda real de cobertura (lease, motor, coleta SNMP, nenhuma avaliacao, ou perfil
 * AUTO em interface UP sem cobertura); WARNING = so perfis ALERT_ONLY em interface UP sem cobertura.
 * Interface DOWN nunca aciona alerta por si so.
 */

export type CoverageCategory =
  | 'EVALUATED'
  | 'DOWN_EXPECTED'
  | 'DOWN_NO_SNAPSHOT'
  | 'UP_NO_SNAPSHOT'
  | 'UP_NO_SNMP'
  | 'UP_NO_TELEMETRY'
  | 'NOT_EVALUATED';

export type CoverageReasonCode =
  | 'LEASE_NOT_HELD'
  | 'ENGINE_STALLED'
  | 'SNMP_COLLECTION_DOWN'
  | 'NO_PROFILE_EVALUATED'
  | 'AUTO_UP_NOT_COVERED'
  | 'ALERT_ONLY_UP_NOT_COVERED';

export type CoverageState = 'OK' | 'WARNING' | 'CRITICAL';

export interface CoverageProfileInput {
  profileId: string;
  mode: string;
  enabled: boolean;
  interfaceName: string;
  family: string;
  /** Estado operacional cadastrado da interface (`UP`, `DOWN`, ...). */
  operStatus: string | null;
  /** Ultima amostra SNMP da interface (ms epoch) dentro da janela consultada, ou null. */
  lastSnmpSampleAt: number | null;
  decision: { at: number; outcome: string; reason: string | null } | null;
}

export interface CoverageInput {
  now: number;
  lease: { enabled: boolean; held: boolean; unheldForMs: number | null };
  engine: { running: boolean; lastTickAt: number | null; intervalMs: number };
  /** Amostras SNMP na janela recente, ou null se nao foi possivel medir. */
  snmpSamplesRecent: number | null;
  profiles: readonly CoverageProfileInput[];
  /** Idade maxima de uma decisao para valer como "avaliado agora" (padrao 3 min). */
  decisionMaxAgeMs?: number;
  /** Idade maxima da amostra SNMP para confirmar a interface UP (padrao 15 min). */
  snmpMaxAgeMs?: number;
  /** Tempo sem lease tolerado antes de ser CRITICAL (padrao 60 s). */
  leaseGraceMs?: number;
}

export interface CoverageProblem {
  profileId: string;
  interfaceName: string;
  family: string;
  mode: string;
  category: CoverageCategory;
}

export interface CoverageReport {
  at: string;
  state: CoverageState;
  reasons: CoverageReasonCode[];
  counts: {
    profiles: number;
    evaluated: number;
    downExpected: number;
    downNoSnapshot: number;
    upNoSnapshot: number;
    upNoSnmp: number;
    upNoTelemetry: number;
    notEvaluated: number;
    autoProfiles: number;
    autoEvaluated: number;
    autoUpNotCovered: number;
    alertOnlyUpNotCovered: number;
  };
  lease: CoverageInput['lease'];
  snmpSamplesRecent: number | null;
  lastDecisionAgeMs: number | null;
  /** Perfis que merecem atencao (nunca inclui DOWN_EXPECTED). Limitado a 40. */
  problems: CoverageProblem[];
}

const TELEMETRY_BLOCK = 'TELEMETRY_UNAVAILABLE';
const SNAPSHOT_BLOCK = 'SNAPSHOT_UNAVAILABLE';
const isUp = (oper: string | null): boolean => (oper ?? '').toUpperCase() === 'UP';

export function classifyProfile(
  profile: CoverageProfileInput,
  input: Pick<CoverageInput, 'now' | 'decisionMaxAgeMs' | 'snmpMaxAgeMs'>,
): CoverageCategory {
  const maxDecisionAge = input.decisionMaxAgeMs ?? 180_000;
  const maxSnmpAge = input.snmpMaxAgeMs ?? 900_000;
  const up = isUp(profile.operStatus);
  const decision = profile.decision;
  const fresh = decision !== null && input.now - decision.at <= maxDecisionAge;
  if (!fresh) return up ? 'NOT_EVALUATED' : 'DOWN_EXPECTED';
  if (decision!.outcome === 'BLOCKED' && decision!.reason === SNAPSHOT_BLOCK) {
    if (!up) return 'DOWN_NO_SNAPSHOT';
    return snmpConfirmed(profile, input.now, maxSnmpAge) ? 'UP_NO_SNAPSHOT' : 'UP_NO_SNMP';
  }
  if (decision!.outcome === 'BLOCKED' && decision!.reason === TELEMETRY_BLOCK) {
    if (!up) return 'DOWN_EXPECTED';
    return snmpConfirmed(profile, input.now, maxSnmpAge) ? 'UP_NO_TELEMETRY' : 'UP_NO_SNMP';
  }
  return 'EVALUATED';
}

function snmpConfirmed(profile: CoverageProfileInput, now: number, maxAgeMs: number): boolean {
  return profile.lastSnmpSampleAt !== null && now - profile.lastSnmpSampleAt <= maxAgeMs;
}

export function classifyCoverage(input: CoverageInput): CoverageReport {
  const reasons = new Set<CoverageReasonCode>();
  const profiles = input.profiles.filter(
    (p) => p.enabled && (p.mode === 'AUTO' || p.mode === 'ALERT_ONLY'),
  );
  const counts: CoverageReport['counts'] = {
    profiles: profiles.length,
    evaluated: 0,
    downExpected: 0,
    downNoSnapshot: 0,
    upNoSnapshot: 0,
    upNoSnmp: 0,
    upNoTelemetry: 0,
    notEvaluated: 0,
    autoProfiles: profiles.filter((p) => p.mode === 'AUTO').length,
    autoEvaluated: 0,
    autoUpNotCovered: 0,
    alertOnlyUpNotCovered: 0,
  };
  const problems: CoverageProblem[] = [];
  const decisionAges: number[] = [];
  let anyFresh = false;

  for (const profile of profiles) {
    const category = classifyProfile(profile, input);
    if (profile.decision) decisionAges.push(input.now - profile.decision.at);
    const covered = category === 'EVALUATED';
    if (covered) {
      counts.evaluated += 1;
      if (profile.mode === 'AUTO') counts.autoEvaluated += 1;
    }
    if (profile.decision && input.now - profile.decision.at <= (input.decisionMaxAgeMs ?? 180_000))
      anyFresh = true;
    switch (category) {
      case 'DOWN_EXPECTED':
        counts.downExpected += 1;
        break;
      case 'DOWN_NO_SNAPSHOT':
        counts.downNoSnapshot += 1;
        break;
      case 'UP_NO_SNAPSHOT':
        counts.upNoSnapshot += 1;
        break;
      case 'UP_NO_SNMP':
        counts.upNoSnmp += 1;
        break;
      case 'UP_NO_TELEMETRY':
        counts.upNoTelemetry += 1;
        break;
      case 'NOT_EVALUATED':
        counts.notEvaluated += 1;
        break;
      default:
        break;
    }
    const upGap = ['UP_NO_SNAPSHOT', 'UP_NO_SNMP', 'UP_NO_TELEMETRY', 'NOT_EVALUATED'].includes(
      category,
    );
    if (upGap) {
      if (profile.mode === 'AUTO') counts.autoUpNotCovered += 1;
      else counts.alertOnlyUpNotCovered += 1;
    }
    if (upGap || category === 'DOWN_NO_SNAPSHOT') {
      if (problems.length < 40)
        problems.push({
          profileId: profile.profileId,
          interfaceName: profile.interfaceName,
          family: profile.family,
          mode: profile.mode,
          category,
        });
    }
  }

  // --- sinais globais -------------------------------------------------------------------------
  const grace = input.leaseGraceMs ?? 60_000;
  let critical = false;
  if (input.lease.enabled && !input.lease.held) {
    reasons.add('LEASE_NOT_HELD');
    if ((input.lease.unheldForMs ?? Number.POSITIVE_INFINITY) >= grace) critical = true;
  }
  const stallLimit = Math.max(30_000, input.engine.intervalMs * 3);
  if (
    !input.engine.running ||
    input.engine.lastTickAt === null ||
    input.now - input.engine.lastTickAt > stallLimit
  ) {
    reasons.add('ENGINE_STALLED');
    critical = true;
  }
  if (input.snmpSamplesRecent !== null && input.snmpSamplesRecent === 0) {
    reasons.add('SNMP_COLLECTION_DOWN');
    critical = true;
  }
  // O incidente de 01/12: perfis habilitados e NENHUMA decisao recente.
  if (profiles.length > 0 && !anyFresh) {
    reasons.add('NO_PROFILE_EVALUATED');
    critical = true;
  }
  if (counts.autoUpNotCovered > 0) {
    reasons.add('AUTO_UP_NOT_COVERED');
    critical = true;
  }
  if (counts.alertOnlyUpNotCovered > 0) reasons.add('ALERT_ONLY_UP_NOT_COVERED');

  const state: CoverageState = critical ? 'CRITICAL' : reasons.size > 0 ? 'WARNING' : 'OK';
  return {
    at: new Date(input.now).toISOString(),
    state,
    reasons: [...reasons],
    counts,
    lease: input.lease,
    snmpSamplesRecent: input.snmpSamplesRecent,
    lastDecisionAgeMs: decisionAges.length > 0 ? Math.min(...decisionAges) : null,
    problems,
  };
}

// ---- monitor periodico (log estruturado `auto: cobertura` lido pelo watchdog) -----------------------

export interface FastCoverageMonitorDeps {
  collect(): Promise<Omit<CoverageInput, 'now'>>;
  logger: {
    info(meta: Record<string, unknown>, message: string): void;
    warn(meta: Record<string, unknown>, message: string): void;
    error(meta: Record<string, unknown>, message: string): void;
  };
  intervalMs?: number;
  now?: () => number;
}

export interface FastCoverageMonitor {
  start(): void;
  stop(): void;
  /** Um ciclo (testes e partida). */
  run(): Promise<CoverageReport | null>;
  last(): CoverageReport | null;
}

export function createFastCoverageMonitor(deps: FastCoverageMonitorDeps): FastCoverageMonitor {
  const now = deps.now ?? (() => Date.now());
  let report: CoverageReport | null = null;
  let timer: ReturnType<typeof setInterval> | null = null;
  let running = false;

  async function run(): Promise<CoverageReport | null> {
    if (running) return report;
    running = true;
    try {
      const collected = await deps.collect();
      report = classifyCoverage({ ...collected, now: now() });
      const level = report.state === 'CRITICAL' ? 'error' : report.state === 'WARNING' ? 'warn' : 'info';
      deps.logger[level](
        {
          coverage: {
            state: report.state,
            reasons: report.reasons,
            counts: report.counts,
            lease: report.lease,
            snmpSamplesRecent: report.snmpSamplesRecent,
            lastDecisionAgeMs: report.lastDecisionAgeMs,
            problems: report.problems.slice(0, 25),
          },
        },
        'auto: cobertura',
      );
    } catch (error) {
      // Falhar em medir NUNCA e silencioso: o watchdog trata a ausencia do log como alerta.
      deps.logger.error(
        { error: error instanceof Error ? error.message : String(error) },
        'auto: cobertura — falha ao medir',
      );
    } finally {
      running = false;
    }
    return report;
  }

  return {
    start() {
      if (timer) return;
      void run();
      timer = setInterval(() => void run(), deps.intervalMs ?? 60_000);
      timer.unref?.();
    },
    stop() {
      if (timer) clearInterval(timer);
      timer = null;
    },
    run,
    last: () => report,
  };
}
