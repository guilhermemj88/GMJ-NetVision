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
 *
 * Carencia:
 * - partida ou readquisicao da lease: enquanto o motor ainda nao completou o primeiro ciclo com decisoes,
 *   a falta delas (e a coleta ainda sem amostra) e `WARMING_UP`, nao falha. Tem prazo, e deixa de valer
 *   quando o periodo sem nenhuma avaliacao passa do limite;
 * - por perfil: um perfil UP sem cobertura so conta depois de permanecer assim por `upGapGraceMs`
 *   (interface que acabou de voltar, snapshot sendo reconstruido).
 * Lease ausente e motor parado continuam valendo durante a carencia.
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
  | 'ALERT_ONLY_UP_NOT_COVERED'
  | 'WARMING_UP';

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
  /** Desde quando este perfil esta UP sem cobertura (ms epoch). Ausente = sem carencia por perfil. */
  upGapSince?: number | null;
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
  /** Partida ou ultima readquisicao da lease: inicio da carencia de primeiro ciclo. Ausente = sem carencia. */
  warmupAnchorAt?: number | null;
  /** Duracao da carencia de primeiro ciclo (padrao 3 min). */
  warmupGraceMs?: number;
  /** Tempo que um perfil UP precisa ficar sem cobertura para contar (padrao 5 min). */
  upGapGraceMs?: number;
}

export interface CoverageProblem {
  profileId: string;
  interfaceName: string;
  family: string;
  mode: string;
  category: CoverageCategory;
  /** Ainda dentro da carencia: informativo, nao altera o estado. */
  pending?: boolean;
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
    /** Perfis UP sem cobertura ainda dentro da carencia (fora dos dois contadores acima). */
    upPending: number;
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
const UP_GAPS: readonly CoverageCategory[] = [
  'UP_NO_SNAPSHOT',
  'UP_NO_SNMP',
  'UP_NO_TELEMETRY',
  'NOT_EVALUATED',
];
export const isUpGap = (category: CoverageCategory): boolean => UP_GAPS.includes(category);
const DEFAULT_WARMUP_GRACE_MS = 180_000;
const DEFAULT_UP_GAP_GRACE_MS = 300_000;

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
    upPending: 0,
  };
  const anchor = input.warmupAnchorAt ?? null;
  const inWarmupWindow =
    anchor !== null && input.now - anchor < (input.warmupGraceMs ?? DEFAULT_WARMUP_GRACE_MS);
  // O motor completou um ciclo com decisoes depois da partida/readquisicao?
  const firstCycleDone =
    anchor !== null && profiles.some((p) => p.decision !== null && p.decision.at >= anchor);
  const warming = inWarmupWindow && !firstCycleDone;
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
    const upGap = isUpGap(category);
    const pending =
      upGap &&
      (warming ||
        (typeof profile.upGapSince === 'number' &&
          input.now - profile.upGapSince < (input.upGapGraceMs ?? DEFAULT_UP_GAP_GRACE_MS)));
    if (pending) counts.upPending += 1;
    else if (upGap) {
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
          ...(pending ? { pending: true } : {}),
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
  const tickedSinceAnchor =
    anchor !== null && input.engine.lastTickAt !== null && input.engine.lastTickAt >= anchor;
  const stalled =
    input.engine.lastTickAt === null || input.now - input.engine.lastTickAt > stallLimit;
  // Motor parado (STOPPED) e sempre falha. Sem o primeiro tick ainda, so a carencia explica o atraso.
  if (!input.engine.running || (stalled && !(warming && !tickedSinceAnchor))) {
    reasons.add('ENGINE_STALLED');
    critical = true;
  }
  if (input.snmpSamplesRecent !== null && input.snmpSamplesRecent === 0 && !warming) {
    reasons.add('SNMP_COLLECTION_DOWN');
    critical = true;
  }
  // O incidente de 01/12: perfis habilitados e NENHUMA decisao recente.
  if (profiles.length > 0 && !anyFresh && !warming) {
    reasons.add('NO_PROFILE_EVALUATED');
    critical = true;
  }
  if (warming) reasons.add('WARMING_UP');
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
  collect(): Promise<
    Omit<CoverageInput, 'now' | 'warmupAnchorAt'> & {
      /** Ultima aquisicao da lease neste processo (ms epoch): reinicia a carencia de primeiro ciclo. */
      leaseAcquiredAt?: number | null;
    }
  >;
  logger: {
    info(meta: Record<string, unknown>, message: string): void;
    warn(meta: Record<string, unknown>, message: string): void;
    error(meta: Record<string, unknown>, message: string): void;
  };
  intervalMs?: number;
  now?: () => number;
  /** Periodo sem NENHUMA avaliacao a partir do qual nao ha mais carencia (padrao 10 min). */
  maxBlindMs?: number;
}

export interface FastCoverageMonitor {
  start(): void;
  stop(): void;
  /** Um ciclo (testes e partida). */
  run(): Promise<CoverageReport | null>;
  last(): CoverageReport | null;
}

const SEVERITY: Record<CoverageState, number> = { OK: 0, WARNING: 1, CRITICAL: 2 };

interface Gap {
  since: number;
  /** Leituras seguidas ja cobertas. */
  clean: number;
  /** Passou da carencia e apareceu como problema. */
  reported: boolean;
  label: string;
}

interface Episode {
  since: number;
  worst: CoverageState;
  reasons: Set<CoverageReasonCode>;
}

export function createFastCoverageMonitor(deps: FastCoverageMonitorDeps): FastCoverageMonitor {
  const now = deps.now ?? (() => Date.now());
  const maxBlindMs = deps.maxBlindMs ?? 600_000;
  let report: CoverageReport | null = null;
  let timer: ReturnType<typeof setInterval> | null = null;
  let running = false;
  let startedAt: number | null = null;
  /** Ultima vez em que havia avaliacao recente (ou a partida do monitor). */
  let lastSeenFreshAt: number | null = null;
  const gaps = new Map<string, Gap>();
  /** Periodo em que a cobertura deixou de ser normal. */
  let episode: Episode | null = null;

  function trackGaps(at: number, input: CoverageInput) {
    const recovered: string[] = [];
    const seen = new Set<string>();
    const tracked = input.profiles.map((profile) => {
      seen.add(profile.profileId);
      let gap = gaps.get(profile.profileId);
      if (isUpGap(classifyProfile(profile, input))) {
        if (!gap) {
          gap = {
            since: at,
            clean: 0,
            reported: false,
            label: `${profile.interfaceName}/${profile.family}`,
          };
          gaps.set(profile.profileId, gap);
        }
        gap.clean = 0;
        return { ...profile, upGapSince: gap.since };
      }
      if (gap) {
        gap.clean += 1;
        // Interface caiu: encerra sem alarde. Coberta: exige duas leituras para nao premiar oscilacao.
        if (!isUp(profile.operStatus)) gaps.delete(profile.profileId);
        else if (gap.clean >= 2) {
          if (gap.reported) recovered.push(gap.label);
          gaps.delete(profile.profileId);
        }
      }
      return profile;
    });
    for (const id of gaps.keys()) if (!seen.has(id)) gaps.delete(id);
    return { tracked, recovered };
  }

  function logRecovery(current: CoverageReport, recovered: string[], at: number): void {
    if (recovered.length > 0)
      deps.logger.info({ profiles: recovered }, 'auto: recuperacao de cobertura de perfil');
    // A carencia sozinha nao e degradacao: nao abre nem encerra um episodio.
    if (current.reasons.includes('WARMING_UP')) return;
    if (episode && SEVERITY[current.state] < SEVERITY[episode.worst]) {
      deps.logger.info(
        {
          from: episode.worst,
          to: current.state,
          previousReasons: [...episode.reasons],
          reasons: current.reasons,
          degradedForMs: at - episode.since,
        },
        'auto: recuperacao de cobertura',
      );
      episode = null;
    }
    if (current.state === 'OK') return;
    episode ??= { since: at, worst: current.state, reasons: new Set() };
    if (SEVERITY[current.state] > SEVERITY[episode.worst]) episode.worst = current.state;
    for (const reason of current.reasons) episode.reasons.add(reason);
  }

  async function run(): Promise<CoverageReport | null> {
    if (running) return report;
    running = true;
    try {
      startedAt ??= now();
      const { leaseAcquiredAt, ...collected } = await deps.collect();
      const at = now();
      const base: CoverageInput = { ...collected, now: at };
      const maxDecisionAge = base.decisionMaxAgeMs ?? 180_000;
      const anyFresh = base.profiles.some(
        (p) => p.decision !== null && at - p.decision.at <= maxDecisionAge,
      );
      if (anyFresh) lastSeenFreshAt = at;
      const blindTooLong = at - (lastSeenFreshAt ?? startedAt) > maxBlindMs;
      const anchor = Math.max(startedAt, leaseAcquiredAt ?? 0);
      const input: CoverageInput = { ...base, warmupAnchorAt: blindTooLong ? null : anchor };
      const { tracked, recovered } = trackGaps(at, input);
      report = classifyCoverage({ ...input, profiles: tracked });
      for (const problem of report.problems) {
        const gap = gaps.get(problem.profileId);
        if (gap && !problem.pending) gap.reported = true;
      }
      const level =
        report.state === 'CRITICAL' ? 'error' : report.state === 'WARNING' ? 'warn' : 'info';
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
      logRecovery(report, recovered, at);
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
      startedAt = now();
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
