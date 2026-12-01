'use client';

import { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type {
  BgpMitigationDiscoveryResponseDto,
  BgpMitigationProfileDto,
  BgpMitigationSimulationDto,
  MitigationAutoDecisionDto,
  MitigationAutoShadowEntryDto,
  MitigationAutoTrafficDirection,
  MitigationExclusionReason,
  MitigationRuntimeState,
} from '@gmj/shared';
import { MitigationFastBridgeFacts } from './mitigation-fast-bridge';
import { MitigationAutoAllPanel } from './mitigation-auto-all';
import { JuniperDdosLiberarPanel } from './juniper-ddos-liberar-panel';
import { Search } from 'lucide-react';
import { MitigationDirectionReviewPanel } from './mitigation-direction-review';
import { MitigationTelemetryFacts, telemetryReasonLabel } from './mitigation-telemetry';
import { Button, MetaFact } from '@gmj/ui';
import { getHosts } from '@/lib/api';
import { getMediaSummary } from '@/lib/media-api';
import { useMapStore } from '@/store/map-store';
import {
  discoverMitigationProfiles,
  getAutoShadowReport,
  getMitigationHealth,
  getMitigationTelemetry,
  getMitigationFastBridge,
  getMitigationProfile,
  getMitigationProfiles,
  patchMitigationProfile,
  setMitigationExclusion,
  runMitigationCommand,
  simulateMitigationProfile,
  type MitigationCommandAction,
  type MitigationCommandResult,
} from '@/lib/mitigation-api';
import {
  blockReasonLabel,
  formatBandwidthBps,
  formatDateTime,
  formatGbps,
  formatPercent,
  prefixStatusLabel,
  profileModeLabel,
  exclusionReasonLabel,
  EXCLUSION_REASON_OPTIONS,
  readinessLabel,
  runtimeStateBadge,
  runtimeStateLabel,
  simulationResultLabel,
  workerStateLabel,
  mitigationSnapshotBadge,
  mitigationEngineStatus,
} from '@/lib/mitigation-labels';

const BPS_PER_GBPS = 1_000_000_000;

/**
 * Filtros do painel (UI-AUTO-1). Usam o ESTADO de runtime / MODO do perfil,
 * nunca uma mistura dos dois: "somente AUTO" olha `mode`; os demais olham
 * `runtimeState`.
 */
type MitigationTableFilter = 'ALL' | 'AUTO' | 'MITIGATED' | 'IN_PROGRESS' | 'ATTENTION';

const MITIGATION_FILTERS: readonly { id: MitigationTableFilter; label: string }[] = [
  { id: 'ALL', label: 'TODOS' },
  { id: 'AUTO', label: 'SOMENTE AUTO' },
  { id: 'MITIGATED', label: 'MITIGADOS' },
  { id: 'IN_PROGRESS', label: 'EM ANDAMENTO' },
  { id: 'ATTENTION', label: 'REQUER ATENÇÃO' },
];

const IN_PROGRESS_RUNTIME_STATES: readonly MitigationRuntimeState[] = [
  'TRIGGER_PENDING',
  'MITIGATING',
  'RECOVERING',
  'RECOVERY_PENDING',
];

const ATTENTION_RUNTIME_STATES: readonly MitigationRuntimeState[] = [
  'FAILED',
  'RECONCILIATION_REQUIRED',
];

function matchesMitigationFilter(
  row: BgpMitigationProfileDto,
  filter: MitigationTableFilter,
): boolean {
  switch (filter) {
    case 'ALL':
      return true;
    case 'AUTO':
      return row.mode === 'AUTO';
    case 'MITIGATED':
      return row.runtimeState === 'MITIGATED';
    case 'IN_PROGRESS':
      return row.runtimeState !== null && IN_PROGRESS_RUNTIME_STATES.includes(row.runtimeState);
    case 'ATTENTION':
      return row.runtimeState !== null && ATTENTION_RUNTIME_STATES.includes(row.runtimeState);
    default:
      return true;
  }
}

function gbpsToBpsString(gbps: number): string {
  return BigInt(Math.round(gbps * BPS_PER_GBPS)).toString();
}

function bpsStringToGbps(bps: string | null): number | null {
  if (bps === null) return null;
  const value = Number(bps);
  return Number.isFinite(value) ? value / BPS_PER_GBPS : null;
}

/**
 * Estado da notificação da execução. Sucesso de mitigação com falha de webhook
 * continua sendo sucesso — são estados separados.
 */
function notificationOutcomeLabel(result: {
  notification?: { published: boolean; skipped: boolean };
}): string {
  const outcome = result.notification;
  if (!outcome || outcome.skipped) return 'NÃO CONFIGURADA';
  return outcome.published ? 'ENVIADA' : 'FALHOU';
}

function errorMessage(error: unknown, fallback: string): string {
  return error instanceof Error && error.message ? error.message : fallback;
}

/** requestId unico por acao (idempotencia no servidor). */
function newRequestId(): string {
  if (typeof crypto !== 'undefined' && 'randomUUID' in crypto) return crypto.randomUUID();
  return `req-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

/**
 * Estado de runtime renderizado na PROPRIA tabela: quem esta MITIGADO aparece
 * sem precisar abrir DETALHES. Sem runtime avaliado (candidato), mostra "—".
 */
function RuntimeStateBadge({ state }: { state: MitigationRuntimeState | null }) {
  const badge = runtimeStateBadge(state);
  if (!badge) return '—';
  return (
    <span className={`mitigation-badge is-${badge.tone}`} title={badge.title}>
      {badge.label}
    </span>
  );
}

export function BgpMitigationWorkspace() {
  const queryClient = useQueryClient();
  const [deviceId, setDeviceId] = useState('');
  const [discovery, setDiscovery] = useState<BgpMitigationDiscoveryResponseDto | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [simulation, setSimulation] = useState<BgpMitigationSimulationDto | null>(null);
  const [simulateOpen, setSimulateOpen] = useState(false);
  const [overrideOpen, setOverrideOpen] = useState(false);
  const [commandResult, setCommandResult] = useState<MitigationCommandResult | null>(null);
  const [pendingAction, setPendingAction] = useState<'ACTIVATE' | 'REMOVE' | null>(null);
  const [evidenceOpen, setEvidenceOpen] = useState(false);
  const [tableFilter, setTableFilter] = useState<MitigationTableFilter>('ALL');
  const setPanel = useMapStore((state) => state.setPanel);
  // Indicador discreto: a configuração completa fica em CONFIGURAÇÕES > MÍDIAS.
  const mediaSummary = useQuery({
    queryKey: ['media-summary'],
    queryFn: getMediaSummary,
    retry: false,
    refetchInterval: 120_000,
  });

  const health = useQuery({
    queryKey: ['mitigation', 'health'],
    queryFn: getMitigationHealth,
    refetchInterval: 60_000,
  });
  const profiles = useQuery({
    queryKey: ['mitigation', 'profiles'],
    queryFn: getMitigationProfiles,
  });
  const [reviewOpen, setReviewOpen] = useState(false);
  const telemetry = useQuery({
    queryKey: ['mitigation', 'telemetry'],
    queryFn: getMitigationTelemetry,
    retry: false,
    refetchInterval: 10_000,
  });
  const telemetryEntries = new Map((telemetry.data?.entries ?? []).map((d) => [d.profileId, d]));
  const fastBridge = useQuery({
    queryKey: ['mitigation', 'fast-bridge'],
    queryFn: getMitigationFastBridge,
    retry: false,
    refetchInterval: 2000,
  });
  /**
   * AUTO-ALL-PREP-1: relatorio de SOMBRA do motor AUTO (somente leitura).
   * Falha aqui nunca quebra o painel: os indicadores de sombra mostram "—".
   */
  const autoShadow = useQuery({
    queryKey: ['mitigation', 'auto-shadow'],
    queryFn: getAutoShadowReport,
    retry: false,
    refetchInterval: 60_000,
  });
  const hosts = useQuery({ queryKey: ['hosts'], queryFn: () => getHosts() });

  const rows = useMemo(
    () => discovery?.profiles ?? profiles.data ?? [],
    [discovery, profiles.data],
  );
  const selected = useMemo(
    () => rows.find((row) => row.id === selectedId) ?? null,
    [rows, selectedId],
  );
  /** Sombra e decisao por perfil (AUTO-ALL-PREP-1): leitura pura do motor. */
  const shadowEntries = useMemo(() => {
    const map = new Map<string, MitigationAutoShadowEntryDto>();
    for (const entry of autoShadow.data?.entries ?? []) map.set(entry.profileId, entry);
    return map;
  }, [autoShadow.data]);
  const autoDecisions = useMemo(() => {
    const map = new Map<string, MitigationAutoDecisionDto>();
    for (const decision of health.data?.autoEngine?.decisions ?? []) {
      map.set(decision.profileId, decision);
    }
    return map;
  }, [health.data]);
  const shadowSummary = autoShadow.data?.summary ?? null;
  const selectedShadow = selected ? (shadowEntries.get(selected.id) ?? null) : null;
  const hydrationState = health.data?.snapshotHydration?.state ?? null;
  const snapshotBadgeOf = (row: BgpMitigationProfileDto) =>
    mitigationSnapshotBadge(row.snapshotAvailable, hydrationState);
  const withoutSnapshotCount = rows.filter((row) => snapshotBadgeOf(row) !== null).length;
  const readyCount = rows.filter(
    (row) => snapshotBadgeOf(row) === null && row.readiness === 'READY',
  ).length;
  const notReadyCount = rows.filter(
    (row) => snapshotBadgeOf(row) === null && row.readiness === 'NOT_READY',
  ).length;
  const sshHosts = useMemo(
    () => (hosts.data ?? []).filter((host) => host.sshEnabled),
    [hosts.data],
  );

  const discoveryMutation = useMutation({
    mutationFn: (target: string) => discoverMitigationProfiles({ deviceId: target }),
    onSuccess: (result) => {
      setDiscovery(result);
      setNotice(null);
      setSimulation(null);
      setSelectedId(null);
      void queryClient.invalidateQueries({ queryKey: ['mitigation', 'profiles'] });
      void queryClient.invalidateQueries({ queryKey: ['mitigation', 'auto-shadow'] });
    },
    onError: (error) => setNotice(errorMessage(error, 'Falha na descoberta de clientes')),
  });

  /**
   * Direcao de telemetria do AUTO POR PERFIL (persistida). `null` limpa a
   * configuracao e devolve o target ao estado fail-closed.
   */
  /**
   * AUTO-ALL: excecao manual do AUTO por DESCRIPTION. `true` fixa ALERT_ONLY
   * (diagnostico/teste/seguranca) e o sweep automatico nunca promove o perfil.
   */
  const autoExemptMutation = useMutation({
    mutationFn: (input: { id: string; exempt: boolean }) =>
      patchMitigationProfile(input.id, { autoModeExempt: input.exempt }),
    onSuccess: async (updated) => {
      setNotice(
        updated.autoModeExempt
          ? 'Exceção aplicada: o perfil permanece em ALERT_ONLY.'
          : 'Exceção removida: o perfil volta à regra automática por DESCRIPTION.',
      );
      setDiscovery((current) =>
        current
          ? {
              ...current,
              profiles: current.profiles.map((row) => (row.id === updated.id ? updated : row)),
            }
          : current,
      );
      await queryClient.invalidateQueries({ queryKey: ['mitigation', 'profiles'] });
      await queryClient.invalidateQueries({ queryKey: ['mitigation', 'auto-shadow'] });
    },
    onError: (error) => setNotice(errorMessage(error, 'Falha ao salvar a exceção ALERT_ONLY')),
  });

  const simulateMutation = useMutation({
    mutationFn: (input: {
      id: string;
      trafficGbps: number;
      samples: number;
      prefixCount: number | null;
    }) =>
      simulateMitigationProfile(input.id, {
        simulatedTrafficBps: gbpsToBpsString(input.trafficGbps),
        samples: input.samples,
        ...(input.prefixCount === null ? {} : { simulatedPrefixCount: input.prefixCount }),
      }),
    onSuccess: (result) => {
      setSimulation(result);
      setNotice(null);
    },
    onError: (error) => setNotice(errorMessage(error, 'Falha na simulação')),
  });

  const patchMutation = useMutation({
    mutationFn: (input: { id: string; overrideBps: string | null }) =>
      patchMitigationProfile(input.id, { bandwidthOverrideBps: input.overrideBps }),
    onSuccess: async (updated) => {
      setOverrideOpen(false);
      setNotice(null);
      setDiscovery((current) =>
        current
          ? {
              ...current,
              profiles: current.profiles.map((row) => (row.id === updated.id ? updated : row)),
            }
          : current,
      );
      await queryClient.invalidateQueries({ queryKey: ['mitigation', 'profiles'] });
    },
    onError: (error) => setNotice(errorMessage(error, 'Falha ao salvar o override de banda')),
  });

  const databaseWarning =
    health.data && !health.data.migrationReady
      ? 'Banco de dados ainda não migrado: os clientes aparecem pela descoberta, mas nada é persistido.'
      : null;

  // Acoes de mitigacao: MESMO MitigationCommandService usado pelo n8n inbound.
  const commandMutation = useMutation({
    mutationFn: (input: {
      id: string;
      action: MitigationCommandAction;
      requestId: string;
      acknowledgeScopeRemoval?: boolean;
    }) =>
      runMitigationCommand(input.id, {
        requestId: input.requestId,
        action: input.action,
        ...(input.acknowledgeScopeRemoval ? { acknowledgeScopeRemoval: true } : {}),
      }),
    onSuccess: async (result, variables) => {
      setCommandResult(result);
      setPendingAction(null);
      setEvidenceOpen(false);
      // releitura do profile/runtime - nao confiamos so no estado local
      await queryClient.invalidateQueries({ queryKey: ['mitigation', 'profiles'] });
      const fresh = await getMitigationProfile(variables.id).catch(() => null);
      if (fresh) {
        setDiscovery((current) =>
          current
            ? {
                ...current,
                profiles: current.profiles.map((row) => (row.id === fresh.id ? fresh : row)),
              }
            : current,
        );
      }
    },
    onError: (error, variables) => {
      setPendingAction(null);
      setCommandResult({
        ok: false,
        status: 'REQUEST_FAILED',
        notification: { published: false, skipped: true },
        requestId: variables.requestId,
        action: variables.action,
        profileId: variables.id,
        customer: null,
        device: null,
        interface: null,
        interfaceId: null,
        bogonNode: null,
        mitigationNode: null,
        addressFamily: null,
        policy: null,
        node: null,
        rt: null,
        sharedPolicy: false,
        sharedPolicyTargets: [],
        affectedPeers: [],
        verified: false,
        executedAt: new Date().toISOString(),
        idempotent: false,
        commandPreview: [],
        verification: null,
        safeError: errorMessage(error, 'Falha ao executar a ação'),
      });
    },
  });

  const exclusionMutation = useMutation({
    mutationFn: (input: {
      id: string;
      excluded: boolean;
      reason: MitigationExclusionReason;
      note: string;
    }) =>
      setMitigationExclusion(input.id, {
        excluded: input.excluded,
        ...(input.excluded ? { reason: input.reason, note: input.note.trim() || null } : {}),
      }),
    onSuccess: (updated) => {
      setNotice(
        updated.mitigationExcluded
          ? 'Exclusão salva: este peer não será mais mitigado.'
          : 'Exclusão removida: o peer volta a ser elegível para mitigação.',
      );
      setDiscovery((current) =>
        current
          ? {
              ...current,
              profiles: current.profiles.map((row) => (row.id === updated.id ? updated : row)),
            }
          : current,
      );
      void queryClient.invalidateQueries({ queryKey: ['mitigation', 'profiles'] });
    },
    onError: (error) => setNotice(errorMessage(error, 'Falha ao salvar a exclusão')),
  });

  const engine = health.data?.autoEngine ?? null;
  const engineStatus = mitigationEngineStatus({
    mode: health.data?.mode ?? 'SIMULATION_ONLY',
    executor: health.data?.executor ?? 'MOCK',
    liveWriteEnabled: health.data?.liveWriteEnabled === true,
    autoState: engine?.state ?? null,
  });
  /**
   * UI-AUTO-1: os indicadores de RUNTIME sao calculados sobre os perfis
   * carregados (`rows`) — nunca inventados. Enquanto a leitura nao chega, o
   * painel mostra "—" em vez de zero; leitura parcial e sinalizada no title.
   * A contagem por modo segue a mesma regra: sem contagem do servidor e sem
   * perfis carregados, exibe "—" (zero so quando comprovado).
   */
  const profilesLoaded = discovery !== null || profiles.isSuccess;
  const countsReady = profilesLoaded && rows.length > 0;
  const serverProfileCounts = health.data?.profiles ?? null;
  const runtimeCounts = useMemo(() => {
    const counts = new Map<MitigationRuntimeState, number>();
    let withoutRuntime = 0;
    for (const row of rows) {
      if (row.runtimeState === null) {
        withoutRuntime += 1;
        continue;
      }
      counts.set(row.runtimeState, (counts.get(row.runtimeState) ?? 0) + 1);
    }
    return { counts, withoutRuntime };
  }, [rows]);
  const countRuntimeStates = (...states: MitigationRuntimeState[]): number =>
    states.reduce((total, state) => total + (runtimeCounts.counts.get(state) ?? 0), 0);
  const countsComplete =
    countsReady && (serverProfileCounts === null || serverProfileCounts.total === rows.length);
  const countsHint =
    countsReady && !countsComplete
      ? 'Contagem referente aos perfis carregados nesta tela (leitura parcial).'
      : undefined;
  const mitigatedCount = countRuntimeStates('MITIGATED');
  const activatingCount = countRuntimeStates('MITIGATING');
  const recoveringCount = countRuntimeStates('RECOVERING', 'RECOVERY_PENDING');
  const triggerPendingCount = countRuntimeStates('TRIGGER_PENDING');
  const attentionCount = countRuntimeStates('FAILED', 'RECONCILIATION_REQUIRED');
  const interfacesCount = useMemo(
    () =>
      new Set(rows.map((row) => row.interfaceId).filter((id): id is string => Boolean(id))).size,
    [rows],
  );
  const devicesCount = useMemo(() => new Set(rows.map((row) => row.deviceId)).size, [rows]);
  const modeCounts = useMemo(
    () => ({
      auto: rows.filter((row) => row.mode === 'AUTO').length,
      alertOnly: rows.filter((row) => row.mode === 'ALERT_ONLY').length,
      disabled: rows.filter((row) => row.mode === 'DISABLED').length,
    }),
    [rows],
  );
  const profileCounts =
    serverProfileCounts ??
    (profilesLoaded && rows.length > 0
      ? {
          total: rows.length,
          auto: modeCounts.auto,
          alertOnly: modeCounts.alertOnly,
          disabled: modeCounts.disabled,
        }
      : null);
  const autoProfiles = useMemo(() => rows.filter((row) => row.mode === 'AUTO'), [rows]);
  /**
   * Decisao do PERFIL AUTO (nao a global): usa `autoEngine.decisions`, que ja
   * traz a decisao mais recente por profile. Sem dado por perfil o painel diz
   * "indisponivel" — nunca atribui a decisao de outro perfil ao AUTO.
   */
  const autoDecision = useMemo(() => {
    const decisions = engine?.decisions ?? [];
    for (const profile of autoProfiles) {
      const match = decisions.find((decision) => decision.profileId === profile.id);
      if (match) return match;
    }
    return null;
  }, [engine, autoProfiles]);
  const filteredRows = useMemo(
    () => rows.filter((row) => matchesMitigationFilter(row, tableFilter)),
    [rows, tableFilter],
  );
  const filterCount = (filter: MitigationTableFilter): number =>
    filter === 'ALL'
      ? rows.length
      : rows.filter((row) => matchesMitigationFilter(row, filter)).length;

  function runCommand(
    action: MitigationCommandAction,
    profileId: string,
    acknowledgeScopeRemoval = false,
  ): void {
    commandMutation.mutate({
      id: profileId,
      action,
      requestId: newRequestId(),
      ...(acknowledgeScopeRemoval ? { acknowledgeScopeRemoval: true } : {}),
    });
  }

  return (
    <section className="mitigation-shell" aria-label="Mitigação DDoS">
      <MitigationAutoAllPanel names={Object.fromEntries(rows.map(row => [row.id, row.customer ?? row.interfaceName ?? row.id]))} />
      <div className={`mitigation-banner mitigation-banner--${engineStatus.tone}`} role="status">
        <span className="mitigation-banner__title">{engineStatus.title}</span>
        <span className="mitigation-banner__text">{engineStatus.text}</span>
      </div>

      <div className="mitigation-cards">
        <MetaFact
          label="modo global"
          value={engineStatus.modeLabel}
          tone={engineStatus.autoActive ? 'up' : 'info'}
        />
        <MetaFact
          label="motor AUTO (API)"
          value={engine?.state ?? 'OFF'}
          tone={engine?.state === 'RUNNING' ? 'up' : 'info'}
          title="Motor automático executado dentro da API. Não depende do worker externo."
        />
        <MetaFact
          label="executor"
          value={engineStatus.executorLabel}
          tone={engineStatus.executorLabel === 'HUAWEI' ? 'up' : 'info'}
        />
        <MetaFact
          label="live write"
          value={engineStatus.liveWriteLabel}
          tone={engineStatus.liveWriteLabel === 'SIM' ? 'up' : 'info'}
        />
        <MetaFact
          label="mitigações ativas"
          value={countsReady ? mitigatedCount : '—'}
          tone={countsReady && mitigatedCount > 0 ? 'up' : 'neutral'}
          title={countsHint ?? 'Perfis com runtime MITIGATED (mitigação aplicada).'}
        />
        <MetaFact
          label="em ativação"
          value={countsReady ? activatingCount : '—'}
          tone={countsReady && activatingCount > 0 ? 'warning' : 'neutral'}
          title={
            countsHint ?? 'Perfis com runtime MITIGATING (ativação em andamento no equipamento).'
          }
        />
        <MetaFact
          label="retirada/recuperação"
          value={countsReady ? recoveringCount : '—'}
          tone={countsReady && recoveringCount > 0 ? 'info' : 'neutral'}
          title={
            countsHint ??
            'Perfis com runtime RECOVERING ou RECOVERY_PENDING (fora do total de mitigados).'
          }
        />
        <MetaFact
          label="aguardando gatilho"
          value={countsReady ? triggerPendingCount : '—'}
          tone="neutral"
          title={
            countsHint ??
            'Perfis com runtime TRIGGER_PENDING (limite cruzado, ativação ainda não iniciada).'
          }
        />
        <MetaFact
          label="requer atenção"
          value={countsReady ? attentionCount : '—'}
          tone={countsReady && attentionCount > 0 ? 'down' : 'neutral'}
          title={countsHint ?? 'Perfis com runtime FAILED ou RECONCILIATION_REQUIRED.'}
        />
        <MetaFact
          label="em sombra (sem escrita)"
          value={shadowSummary ? shadowSummary.shadowActive : '—'}
          tone={shadowSummary && shadowSummary.shadowActive > 0 ? 'info' : 'neutral'}
          title="Perfis ALERT_ONLY com direção configurada: avaliados pelo motor a cada tick, sem qualquer escrita no equipamento."
        />
        <MetaFact
          label="aguardando direção"
          value={shadowSummary ? shadowSummary.awaitingDirection : '—'}
          tone={shadowSummary && shadowSummary.awaitingDirection > 0 ? 'warning' : 'neutral'}
          title="Perfis ALERT_ONLY sem direção de telemetria: o motor fica fail-closed (TELEMETRY_UNAVAILABLE) até o operador configurar RX/TX."
        />
        <MetaFact
          label="promovidos pelo sweep"
          value={shadowSummary ? shadowSummary.promotedBySweep : '—'}
          tone={shadowSummary && shadowSummary.promotedBySweep > 0 ? 'info' : 'neutral'}
          title="Perfis com AUTO autorizado pelo sweep da DESCRIPTION (proveniência). Com o controle de execução desligado, estes perfis não iniciam NOVAS ativações; o AUTO manual (ex.: BHNET-3043) não é afetado."
        />
        <MetaFact
          label="bloqueados no motor"
          value={shadowSummary ? shadowSummary.blocked : '—'}
          tone={shadowSummary && shadowSummary.blocked > 0 ? 'warning' : 'neutral'}
          title="Perfis com decisão BLOCKED no último tick do motor (motivo detalhado na coluna DECISÃO)."
        />
        <MetaFact
          label="perfis AUTO / ALERT_ONLY / OFF"
          value={
            profileCounts
              ? `${profileCounts.auto} / ${profileCounts.alertOnly} / ${profileCounts.disabled}`
              : '—'
          }
          title="Modo de CONFIGURAÇÃO dos perfis (não confundir com o estado de runtime acima)."
        />
        <MetaFact
          label="perfil AUTO"
          value={
            autoProfiles.length === 0
              ? 'nenhum'
              : autoProfiles.length === 1
                ? `${autoProfiles[0]!.customer ?? autoProfiles[0]!.interfaceName ?? '—'} · ${autoProfiles[0]!.addressFamily}`
                : `${autoProfiles.length} perfis`
          }
          tone={
            autoProfiles.some((profile) => profile.runtimeState === 'MITIGATED') ? 'up' : 'info'
          }
          title={
            autoProfiles.length > 0
              ? autoProfiles
                  .map(
                    (profile) =>
                      `${profile.deviceName} · ${profile.interfaceName ?? '—'} · ${profile.policyName ?? 'sem policy'} · runtime ${runtimeStateLabel(profile.runtimeState)}`,
                  )
                  .join(' | ')
              : 'Nenhum perfil configurado em AUTO.'
          }
        />
        <MetaFact
          label="última avaliação"
          value={formatDateTime(engine?.lastSuccessfulTickAt ?? engine?.lastTickAt ?? null)}
        />
        <MetaFact
          label="decisão do perfil AUTO"
          value={
            autoDecision
              ? `${autoDecision.outcome}${autoDecision.reason ? ` · ${autoDecision.reason}` : ''}`
              : autoProfiles.length === 0
                ? 'sem perfil AUTO'
                : 'indisponível'
          }
          tone={autoDecision?.outcome === 'ACTIVATED' ? 'up' : 'info'}
          title={
            autoDecision
              ? `Perfil ${autoDecision.profileId}${autoDecision.customer ? ` · ${autoDecision.customer}` : ''} · ${formatDateTime(autoDecision.at)}`
              : 'O health do motor não trouxe decisão por perfil nesta leitura.'
          }
        />
        <MetaFact
          label="última decisão (global)"
          value={
            engine?.lastDecision
              ? `${engine.lastDecision.outcome}${engine.lastDecision.reason ? ` · ${engine.lastDecision.reason}` : ''}`
              : '—'
          }
          tone={engine?.lastDecision?.outcome === 'ACTIVATED' ? 'up' : 'info'}
          title="Última decisão de QUALQUER perfil avaliado pelo motor — pode pertencer a um ALERT_ONLY."
        />
        <MetaFact
          label="último ACTIVATE verificado"
          value={
            engine?.lastAutoActivateAt
              ? `${formatDateTime(engine.lastAutoActivateAt)} · ${engine.lastAutoActivateProfileId ?? '—'}`
              : '—'
          }
          tone={engine?.lastAutoActivateAt ? 'up' : 'info'}
        />
        {engine?.lastError ? (
          <MetaFact label="último erro" value={engine.lastError} tone="down" />
        ) : null}
        <MetaFact
          label="worker externo"
          value={
            health.data?.worker.state === 'READY'
              ? workerStateLabel(health.data.worker.state)
              : 'não implantado'
          }
          tone="neutral"
          title="Componente externo de reconciliação. O motor AUTO roda dentro da API e continua avaliando normalmente sem ele."
        />
        <MetaFact
          label="perfis de mitigação"
          value={rows.length}
          title="Perfis (targets) de mitigação carregados — não é a contagem de clientes."
        />
        <MetaFact label="equipamentos" value={devicesCount} />
        <MetaFact label="interfaces" value={interfacesCount} />
        <MetaFact label="aptos" value={readyCount} tone="up" />
        <MetaFact label="não aptos" value={notReadyCount} tone="down" />
        {withoutSnapshotCount > 0 ? (
          <MetaFact label="revalidando" value={withoutSnapshotCount} tone="info" />
        ) : null}
        <MetaFact label="ignorados" value={discovery?.ignoredNoBandwidth ?? 0} />
        <MetaFact
          label="última descoberta"
          value={formatDateTime(discovery?.discoveredAt ?? health.data?.lastDiscoveryAt ?? null)}
        />
      </div>

      {/* Consulta SOMENTE LEITURA ao ddos_liberar.py do Juniper (independente do AUTO). */}
      <JuniperDdosLiberarPanel />

      {databaseWarning && (
        <div className="mitigation-notice mitigation-notice--info" role="status">
          {databaseWarning}
        </div>
      )}

      {notice && (
        <div className="mitigation-notice mitigation-notice--warning" role="alert">
          {notice}
          <button type="button" onClick={() => setNotice(null)} aria-label="Fechar aviso">
            ×
          </button>
        </div>
      )}

      <div className="mitigation-toolbar">
        <label className="mitigation-toolbar__field">
          <span>Equipamento</span>
          <select
            aria-label="Equipamento"
            value={deviceId}
            onChange={(event) => setDeviceId(event.target.value)}
          >
            <option value="">Selecione um equipamento</option>
            {sshHosts.map((host) => (
              <option key={host.id} value={host.id}>
                {host.displayName || host.hostname}
              </option>
            ))}
          </select>
        </label>
        <Button
          compact
          disabled={!deviceId || discoveryMutation.isPending}
          onClick={() => discoveryMutation.mutate(deviceId)}
        >
          <Search size={15} /> {discoveryMutation.isPending ? 'Descobrindo…' : 'DESCOBRIR CLIENTES'}
        </Button>
        {discoveryMutation.isPending && (
          <span className="mitigation-loading" role="status">
            Atualizando interfaces e analisando clientes…
          </span>
        )}
      </div>

      {discovery && (
        <div className="mitigation-summary" role="status">
          <span>
            <strong>{discovery.scannedPeers}</strong> peers analisados
          </span>
          <span>
            <strong>{discovery.candidateInterfaces}</strong> interfaces candidatas
          </span>
          <span>
            <strong>{discovery.ignoredNoBandwidth}</strong> interfaces ignoradas por não possuir
            banda
          </span>
          <span>
            <strong>{discovery.createdProfiles + discovery.updatedProfiles}</strong> policies
            prontas
          </span>
          <span>
            <strong>{discovery.blockedProfiles}</strong> não aptas
          </span>
        </div>
      )}

      {discovery && discovery.warnings.length > 0 && (
        <ul className="mitigation-warnings">
          {discovery.warnings.slice(0, 5).map((warning) => (
            <li key={warning}>{warning}</li>
          ))}
        </ul>
      )}

      {profiles.isLoading && !discovery ? (
        <div className="hosts-empty">
          <span>Carregando perfis de mitigação…</span>
        </div>
      ) : profiles.isError && !discovery ? (
        <div className="hosts-empty">
          <span>Não foi possível carregar os perfis de mitigação.</span>
          <Button compact variant="secondary" onClick={() => void profiles.refetch()}>
            Tentar novamente
          </Button>
        </div>
      ) : rows.length === 0 ? (
        <div className="hosts-empty">
          <span>
            Nenhum perfil de mitigação carregado. Use DESCOBRIR CLIENTES para analisar um
            equipamento.
          </span>
        </div>
      ) : (
        <>
          <div
            className="mitigation-toolbar"
            role="group"
            aria-label="Filtro de perfis de mitigação"
          >
            {MITIGATION_FILTERS.map((option) => (
              <Button
                key={option.id}
                compact
                variant={tableFilter === option.id ? 'primary' : 'secondary'}
                aria-pressed={tableFilter === option.id}
                onClick={() => setTableFilter(option.id)}
                title={
                  option.id === 'ALL'
                    ? 'Todos os perfis carregados.'
                    : option.id === 'AUTO'
                      ? 'Somente perfis com modo de configuração AUTO.'
                      : option.id === 'MITIGATED'
                        ? 'Somente perfis com runtime MITIGATED.'
                        : option.id === 'IN_PROGRESS'
                          ? 'Runtime TRIGGER_PENDING, MITIGATING, RECOVERING ou RECOVERY_PENDING.'
                          : 'Runtime FAILED ou RECONCILIATION_REQUIRED.'
                }
              >
                {option.label} ({filterCount(option.id)})
              </Button>
            ))}
          </div>
          <div className="hosts-table-wrap mitigation-table-wrap">
            <table className="mitigation-table">
              <caption className="mitigation-table__caption">
                Perfis de mitigação — modo {engineStatus.modeLabel} · executor{' '}
                {engineStatus.executorLabel} · live write {engineStatus.liveWriteLabel}
                {engineStatus.autoActive ? ' · mitigação automática armada' : ''}
              </caption>
              <thead>
                <tr>
                  <th scope="col">Estado</th>
                  <th scope="col">Mitigação</th>
                  <th scope="col">AUTO</th>
                  <th scope="col">AF</th>
                  <th scope="col">Cliente</th>
                  <th scope="col">Equipamento</th>
                  <th scope="col">Interface</th>
                  <th scope="col">Direção</th>
                  <th scope="col">Banda</th>
                  <th scope="col">Tráfego</th>
                  <th scope="col">Utilização</th>
                  <th scope="col">Decisão</th>
                  <th scope="col">Policy</th>
                  <th scope="col">Peers</th>
                  <th scope="col">Prefixos</th>
                  <th scope="col">Node</th>
                  <th scope="col">Ação</th>
                </tr>
              </thead>
              <tbody>
                {filteredRows.length === 0 ? (
                  <tr>
                    <td colSpan={17} className="mitigation-table__empty">
                      Nenhum perfil neste filtro.
                    </td>
                  </tr>
                ) : null}
                {filteredRows.map((row) => {
                  const badge = snapshotBadgeOf(row);
                  const shadow = shadowEntries.get(row.id) ?? null;
                  const decision = autoDecisions.get(row.id) ?? null;
                  const diagnostic = telemetryEntries.get(row.id);
                  const direction = diagnostic ? diagnostic.direction : directionOf(row, shadow);
                  const utilization = utilizationPercent(
                    row.effectiveBandwidthBps,
                    shadow?.trafficBps ?? decision?.trafficBps ?? null,
                  );
                  return (
                    <tr
                      key={row.id}
                      className={
                        badge ? 'is-pending' : row.readiness === 'READY' ? 'is-ready' : 'is-blocked'
                      }
                    >
                      <td data-label="Estado">
                        {badge ? (
                          <span
                            className={`mitigation-badge ${
                              badge.tone === 'info' ? 'is-revalidando' : 'is-sem-snapshot'
                            }`}
                            title="Sem snapshot de discovery nesta sessão: nenhuma avaliação real até a reidratação concluir"
                          >
                            {badge.label}
                          </span>
                        ) : (
                          <span className={`mitigation-badge is-${row.readiness.toLowerCase()}`}>
                            {readinessLabel(row.readiness)}
                          </span>
                        )}
                      </td>
                      <td data-label="Runtime">
                        <RuntimeStateBadge state={row.runtimeState} />
                      </td>
                      <td
                        data-label="Modo AUTO"
                        title={
                          diagnostic ? diagnostic.executionBlocks.join(', ') : autoStateTitleOf(row)
                        }
                      >
                        <span className={`mitigation-badge is-${autoStateToneOf(row)}`}>
                          {diagnostic
                            ? row.mode +
                              ' · ' +
                              (diagnostic.executionAuthorized ? 'VER AUTORIZAÇÃO' : 'BLOQUEADO')
                            : autoStateLabel(row)}
                        </span>
                      </td>
                      <td data-label="AF">{row.addressFamily === 'IPV6' ? 'IPv6' : 'IPv4'}</td>
                      <td data-label="Cliente">
                        {row.customer ?? '—'}
                        {row.blockedReason && (
                          <small className="mitigation-blocked-reason">
                            {blockReasonLabel(row.blockedReason)}
                          </small>
                        )}
                        {row.mitigationExcluded ? (
                          <span className="mitigation-excluded-badge" title="Excluído da mitigação">
                            🛡 Excluído da mitigação
                          </span>
                        ) : null}
                      </td>
                      <td data-label="Equipamento">{row.deviceName}</td>
                      <td data-label="Interface">{row.interfaceName ?? '—'}</td>
                      <td data-label="Direção" title={directionTitleOf(row, shadow)}>
                        {direction ?? 'NÃO CONFIGURADA'}
                        <small style={{ display: 'block' }}>
                          {diagnostic?.directionSource ?? 'origem ausente'}
                        </small>
                      </td>
                      <td data-label="Capacidade">
                        {formatBandwidthBps(row.effectiveBandwidthBps)}
                      </td>
                      <td data-label="Tráfego">
                        <MitigationTelemetryFacts
                          entry={diagnostic}
                          generatedAt={telemetry.data?.generatedAt}
                        />
                        <MitigationFastBridgeFacts profileId={row.id} report={fastBridge.data} />
                      </td>
                      <td data-label="Utilização">{formatPercent(utilization)}</td>
                      <td data-label="Decisão" title={decision?.detail ?? decision?.reason ?? ''}>
                        {diagnostic?.blockedReason
                          ? telemetryReasonLabel(diagnostic.blockedReason)
                          : decision
                            ? `${decision.outcome}${decision.reason ? ` · ${decision.reason}` : ''}`
                            : '—'}
                      </td>
                      <td data-label="Policy">{row.policyName ?? 'não encontrada'}</td>
                      <td data-label="Peers">{row.peerAddresses.length}</td>
                      <td data-label="Prefixos">
                        {row.prefixCount === null
                          ? `— / ${row.prefixLimit}`
                          : `${row.prefixCount} / ${row.prefixLimit}`}
                        {row.prefixStatus === 'UNKNOWN' ? (
                          <small className="mitigation-prefix-unknown">
                            {' '}
                            contagem indisponível
                          </small>
                        ) : null}
                      </td>
                      <td data-label="Node">{row.plannedNode ?? '—'}</td>
                      <td data-label="Ações">
                        <Button compact variant="secondary" onClick={() => setSelectedId(row.id)}>
                          DETALHES
                        </Button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </>
      )}

      <Button compact variant="secondary" onClick={() => setReviewOpen((v) => !v)}>
        {reviewOpen ? 'FECHAR REVISÃO' : 'REVISAR PERFIS SEM DIREÇÃO'}
      </Button>
      {reviewOpen && (
        <MitigationDirectionReviewPanel
          profiles={rows.filter((p) => !telemetryEntries.get(p.id)?.direction)}
          entries={telemetry.data?.entries ?? []}
        />
      )}

      {selected && (
        <aside
          className="mitigation-drawer"
          role="dialog"
          aria-modal="false"
          aria-label={`Detalhes de ${selected.customer ?? 'cliente'}`}
        >
          <header className="mitigation-drawer__header">
            <h3>Detalhes do cliente</h3>
            <Button compact variant="secondary" onClick={() => setSelectedId(null)}>
              FECHAR
            </Button>
          </header>

          <div className="mitigation-drawer__body">
            <div className="mitigation-detail__grid">
              <div>
                <span className="mitigation-detail__label">Cliente</span>
                <strong>{selected.customer ?? '—'}</strong>
              </div>
              <div>
                <span className="mitigation-detail__label">Equipamento</span>
                <strong>{selected.deviceName}</strong>
              </div>
              <div>
                <span className="mitigation-detail__label">Interface</span>
                <strong>{selected.interfaceName ?? '—'}</strong>
              </div>
              <div>
                <span className="mitigation-detail__label">Descrição</span>
                <strong>{selected.interfaceDescription ?? '—'}</strong>
              </div>
            </div>

            <div className="mitigation-detail__block mitigation-media-status">
              <h4>NOTIFICAÇÕES</h4>
              <p>
                {mediaSummary.data
                  ? `n8n ${mediaSummary.data.configured ? '● configurado' : '○ não configurado'}`
                  : 'n8n — verificando…'}
              </p>
              <Button compact variant="secondary" onClick={() => setPanel('media')}>
                CONFIGURAR MÍDIAS
              </Button>
            </div>

            <div className="mitigation-detail__block">
              <h4>BANDA</h4>
              <p>Detectada: {formatBandwidthBps(selected.detectedBandwidthBps)}</p>
              <p>
                Override:{' '}
                {selected.bandwidthOverrideBps === null
                  ? 'não configurado'
                  : formatBandwidthBps(selected.bandwidthOverrideBps)}
              </p>
              <p>Efetiva: {formatBandwidthBps(selected.effectiveBandwidthBps)}</p>
              <Button compact variant="secondary" onClick={() => setOverrideOpen(true)}>
                EDITAR OVERRIDE
              </Button>
            </div>

            <MitigationTelemetryFacts
              entry={telemetryEntries.get(selected.id)}
              generatedAt={telemetry.data?.generatedAt}
            />
            <MitigationFastBridgeFacts profileId={selected.id} report={fastBridge.data} />
            <MitigationDirectionReviewPanel
              key={'direction-' + selected.id}
              profiles={[selected]}
              entries={telemetry.data?.entries ?? []}
            />

            <div className="mitigation-detail__block">
              <h4>AUTO POR DESCRIPTION</h4>
              <p>Estado: {autoStateLabel(selected)}</p>
              <p>
                Autorização:{' '}
                {selected.autoPromotedBySweep
                  ? 'sweep da DESCRIPTION (proveniência)'
                  : 'manual/legado'}
              </p>
              <p>
                Desejado (banda válida na DESCRIPTION e sem exclusão):{' '}
                {selected.autoDesired ? 'sim' : 'não'}
              </p>
              <p>
                Pronto (snapshot, readiness e nodes do par): {selected.autoReady ? 'sim' : 'não'}
              </p>
              <p>Efetivo (motor autorizado a atuar): {selected.autoEffective ? 'sim' : 'não'}</p>
              {selected.autoStateReason ? <p>Bloqueio: {selected.autoStateReason}</p> : null}
              <p>Origem da banda: {selected.bandwidthSource ?? '—'}</p>
              <p>
                Direção do último gatilho:{' '}
                {selectedShadow?.triggeredDirections?.length
                  ? selectedShadow.triggeredDirections.join(' + ')
                  : '—'}
              </p>
              <p>
                RX (monitor): {formatBandwidthBps(selectedShadow?.trafficByDirection?.rx ?? null)} ·
                TX (ação): {formatBandwidthBps(selectedShadow?.trafficByDirection?.tx ?? null)}
              </p>
              <Button
                compact
                variant="secondary"
                disabled={!selected.persisted || autoExemptMutation.isPending}
                title="Exceção manual: mantém o perfil em ALERT_ONLY (o sweep automático nunca promove)"
                onClick={() =>
                  autoExemptMutation.mutate({
                    id: selected.id,
                    exempt: selected.autoModeExempt !== true,
                  })
                }
              >
                {selected.autoModeExempt
                  ? 'REMOVER EXCEÇÃO ALERT_ONLY'
                  : 'MANTER EM ALERT_ONLY (EXCEÇÃO)'}
              </Button>
            </div>

            <div className="mitigation-detail__block">
              <h4>BGP</h4>
              <p>Policy IN: {selected.policyName ?? 'não encontrada'}</p>
              <p>Família: {selected.addressFamily}</p>
              {selected.sharedPolicy && (
                <div className="mitigation-shared-policy" role="status">
                  <strong>ATENÇÃO: esta policy é compartilhada.</strong>
                  <span>A alteração também afetaria:</span>
                  <ul>
                    {selected.sharedPolicyTargets.map((target) => (
                      <li key={`${target.interfaceId ?? 'sem'}-${target.peerAddress}`}>
                        {target.customer ?? '—'} · {target.interfaceName ?? '—'} · Peer:{' '}
                        {target.peerAddress}
                      </li>
                    ))}
                  </ul>
                  <small>
                    Aviso, não bloqueio: o motor continua liberado, mas promover um destes perfis
                    para AUTO exige confirmação explícita na API (SHARED_POLICY).
                  </small>
                </div>
              )}
              <p>Peer principal: {selected.primaryPeerAddress ?? '—'}</p>
              <p>Peers afetados: {selected.peerAddresses.join(', ') || '—'}</p>
              <p>
                Prefixos:{' '}
                {selected.prefixCount === null
                  ? `— / ${selected.prefixLimit}`
                  : `${selected.prefixCount} / ${selected.prefixLimit}`}
              </p>
              <p>Status: {prefixStatusLabel(selected.prefixStatus)}</p>
              {selected.prefixStatus === 'UNKNOWN' ? (
                <p className="mitigation-prefix-unknown">
                  Contagem indisponível — informativo: não bloqueia a mitigação.
                </p>
              ) : null}
            </div>

            <div className="mitigation-detail__block">
              <h4>ROUTE-POLICY</h4>
              <p>
                Nodes existentes:{' '}
                {selected.existingNodes.length ? selected.existingNodes.join(', ') : 'nenhum'}
              </p>
              <p>
                Nodes de mitigação:{' '}
                {selected.mitigationNodes.length ? selected.mitigationNodes.join(', ') : 'nenhum'}
              </p>
              <p>Node BOGONS planejado: {selected.plannedBogonNode ?? '—'}</p>
              <p>
                Node mitigação planejado:{' '}
                {selected.plannedMitigationNode ?? selected.plannedNode ?? '—'}
              </p>
              <p>Prefix-list BOGONS: {selected.bogonPrefixList ?? 'BOGONS'}</p>
              <p>Prefix-list mitigação: {selected.targetPrefixList ?? 'PREFIX8to24'}</p>
              <p>Node planejado (compat): {selected.plannedNode ?? '—'}</p>
              <p>RT de mitigação: {selected.mitigationRt}</p>
            </div>

            <ExclusionEditor
              key={selected.id}
              row={selected}
              saving={exclusionMutation.isPending}
              onSave={(input) => exclusionMutation.mutate({ id: selected.id, ...input })}
            />

            <div className="mitigation-detail__block">
              <h4>SITUAÇÃO</h4>
              <p>
                Estado:{' '}
                {mitigationSnapshotBadge(selected.snapshotAvailable, hydrationState)?.label ??
                  readinessLabel(selected.readiness)}
              </p>
              {mitigationSnapshotBadge(selected.snapshotAvailable, hydrationState) ? (
                <p className="mitigation-prefix-unknown">
                  Sem snapshot de discovery nesta sessão — nenhuma avaliação real até a reidratação
                  concluir.
                </p>
              ) : null}
              <p>Runtime: {runtimeStateLabel(selected.runtimeState)}</p>
              <p>Modo do perfil: {profileModeLabel(selected.mode)}</p>
              {selected.blockedReason && <p>Motivo: {blockReasonLabel(selected.blockedReason)}</p>}
              <div className="mitigation-mock-notice" role="status">
                <strong>MODO DE EXECUÇÃO: SIMULAÇÃO / MOCK</strong>
                <span>Nenhum comando será enviado ao equipamento.</span>
              </div>
              <div className="mitigation-actions">
                <Button
                  compact
                  disabled={!selected.persisted || commandMutation.isPending}
                  onClick={() => {
                    setSimulation(null);
                    setSimulateOpen(true);
                  }}
                >
                  SIMULAR MITIGAÇÃO
                </Button>
                <Button
                  compact
                  disabled={
                    !selected.persisted || commandMutation.isPending || selected.mitigationExcluded
                  }
                  title={
                    selected.mitigationExcluded
                      ? 'Mitigação desativada administrativamente para este peer'
                      : undefined
                  }
                  onClick={() => setPendingAction('ACTIVATE')}
                >
                  ATIVAR MITIGAÇÃO
                </Button>
                <Button
                  compact
                  variant="secondary"
                  disabled={!selected.persisted || commandMutation.isPending}
                  onClick={() => runCommand('SIMULATE_REMOVE', selected.id)}
                >
                  SIMULAR RETIRADA
                </Button>
                <Button
                  compact
                  variant="secondary"
                  disabled={!selected.persisted || commandMutation.isPending}
                  onClick={() => setPendingAction('REMOVE')}
                >
                  RETIRAR MITIGAÇÃO
                </Button>
              </div>
            </div>

            {commandMutation.isPending && (
              <p className="mitigation-loading" role="status">
                Executando em modo simulação…
              </p>
            )}

            {commandResult && (
              <div className="mitigation-result" aria-label="Resultado da execução">
                <h4>
                  {commandResult.action === 'REMOVE' || commandResult.action === 'SIMULATE_REMOVE'
                    ? 'SIMULAÇÃO DE RETIRADA CONCLUÍDA'
                    : 'SIMULAÇÃO DE EXECUÇÃO CONCLUÍDA'}
                </h4>
                <p>Modo: MOCK / SIMULAÇÃO</p>
                <p>Status: {commandResult.status}</p>
                {commandResult.status === 'SCOPE_CONFIRMATION_REQUIRED' ? (
                  <div className="mitigation-shared-policy" role="alert">
                    <strong>Confirmação de escopo obrigatória</strong>
                    <span>
                      A retirada atinge FISICAMENTE TODOS os vínculos ativos da policy{' '}
                      {commandResult.removalScope?.policy ?? commandResult.policy ?? '—'}:
                    </span>
                    <ul>
                      {(commandResult.removalScope?.affected ?? []).map((item) => (
                        <li key={item.profileId}>
                          {item.customer ?? '—'} · {item.interfaceName ?? '—'} · Peer:{' '}
                          {item.peerAddress ?? '—'} · {item.runtimeState}
                        </li>
                      ))}
                    </ul>
                    <Button
                      compact
                      disabled={commandMutation.isPending}
                      onClick={() => runCommand('REMOVE', commandResult.profileId, true)}
                    >
                      CONFIRMAR RETIRADA DO ESCOPO
                    </Button>
                  </div>
                ) : null}
                {commandResult.safeError && (
                  <p className="mitigation-result__error">Erro: {commandResult.safeError}</p>
                )}
                <p>Policy: {commandResult.policy ?? '—'}</p>
                <p>Node: {commandResult.node ?? '—'}</p>
                <p>RT: {commandResult.rt ?? '—'}</p>
                <p>Shared policy: {commandResult.sharedPolicy ? 'sim' : 'não'}</p>
                <p className="mitigation-result__notification">
                  Notificação: <strong>{notificationOutcomeLabel(commandResult)}</strong>
                </p>
                <p>Peers afetados: {commandResult.affectedPeers.length}</p>
                <p>Verified: {commandResult.verified ? 'sim' : 'não'}</p>
                <p>Idempotent: {commandResult.idempotent ? 'sim' : 'não'}</p>
                <p>ExecutedAt: {commandResult.executedAt}</p>
                {commandResult.verification && (
                  <>
                    <p>Read-back: {commandResult.verified ? 'OK' : 'FALHOU'}</p>
                    <p>Comando de verificação: {commandResult.verification.command}</p>
                    <p>Resultado: {commandResult.verification.summary}</p>
                  </>
                )}
                <Button
                  compact
                  variant="secondary"
                  onClick={() => setEvidenceOpen((open) => !open)}
                >
                  {evidenceOpen ? 'OCULTAR EVIDÊNCIA' : 'VER EVIDÊNCIA'}
                </Button>
                {evidenceOpen && (
                  <pre className="mitigation-command-preview">
                    {JSON.stringify(
                      {
                        request: {
                          requestId: commandResult.requestId,
                          action: commandResult.action,
                          profileId: commandResult.profileId,
                        },
                        commandPreview: commandResult.commandPreview,
                        verification: commandResult.verification,
                        response: commandResult,
                      },
                      null,
                      2,
                    )}
                  </pre>
                )}
              </div>
            )}
          </div>
        </aside>
      )}

      {selected && overrideOpen && (
        <OverrideEditor
          row={selected}
          saving={patchMutation.isPending}
          onCancel={() => setOverrideOpen(false)}
          onSave={(overrideBps) => patchMutation.mutate({ id: selected.id, overrideBps })}
        />
      )}

      {selected && pendingAction && (
        <section
          className="mitigation-modal"
          role="dialog"
          aria-label="Confirmar ação de mitigação"
        >
          <div className="mitigation-modal__body">
            <h3>{pendingAction === 'ACTIVATE' ? 'CONFIRMAR ATIVAÇÃO' : 'CONFIRMAR RETIRADA'}</h3>
            <div className="mitigation-mock-notice" role="status">
              <strong>MODO DE EXECUÇÃO: SIMULAÇÃO / MOCK</strong>
              <span>Nenhum comando será enviado ao equipamento.</span>
            </div>
            {selected.sharedPolicy && (
              <div className="mitigation-shared-policy" role="status">
                <strong>
                  {pendingAction === 'REMOVE'
                    ? 'ATENÇÃO: retirar por este cliente remove FISICAMENTE a mitigação de TODOS os targets abaixo (é a mesma route-policy no equipamento):'
                    : 'Esta route-policy é compartilhada e a alteração também afetaria:'}
                </strong>
                <ul>
                  {selected.sharedPolicyTargets.map((target) => (
                    <li key={`${target.interfaceId ?? 'sem'}-${target.peerAddress}`}>
                      {target.customer ?? '—'} · {target.interfaceName ?? '—'} · Peer:{' '}
                      {target.peerAddress}
                    </li>
                  ))}
                </ul>
              </div>
            )}
            <p>
              <strong>{selected.customer ?? '—'}</strong> · {selected.interfaceName ?? '—'} ·{' '}
              {selected.addressFamily} · {selected.policyName ?? '—'}
            </p>
            <div className="mitigation-modal__actions">
              <Button compact variant="secondary" onClick={() => setPendingAction(null)}>
                CANCELAR
              </Button>
              <Button
                compact
                disabled={commandMutation.isPending}
                onClick={() => runCommand(pendingAction, selected.id)}
              >
                {pendingAction === 'ACTIVATE' ? 'CONFIRMAR ATIVAÇÃO' : 'CONFIRMAR RETIRADA'}
              </Button>
            </div>
          </div>
        </section>
      )}

      {selected && simulateOpen && (
        <SimulationModal
          row={selected}
          running={simulateMutation.isPending}
          simulation={simulation}
          onClose={() => setSimulateOpen(false)}
          onRun={(input) => simulateMutation.mutate({ id: selected.id, ...input })}
        />
      )}
    </section>
  );
}

/**
 * AUTO-ALL-PREP-1: direcao e utilizacao POR PERFIL na tabela.
 *
 * A direcao efetiva vem do relatorio de sombra (motor) e, sem ele, da
 * configuracao persistida no perfil. `null` = nao configurada (fail-closed).
 */
/**
 * AUTO-ALL: estado da AUTORIZACAO automatica derivada da DESCRIPTION.
 *
 * A UI nunca apresenta um perfil bloqueado como saudavel apenas porque o modo
 * desejado e AUTO: `autoState` (desejado -> pronto -> efetivo/bloqueado) vem do
 * backend, com o codigo do bloqueio quando existir.
 */
function autoStateLabel(row: BgpMitigationProfileDto): string {
  switch (row.autoState) {
    case 'EFFECTIVE':
      return 'AUTO efetivo';
    case 'READY':
      return 'AUTO pronto';
    case 'BLOCKED':
      return row.autoStateReason ? `AUTO bloqueado · ${row.autoStateReason}` : 'AUTO bloqueado';
    case 'EXEMPT':
      return 'Exceção ALERT_ONLY';
    case 'DISABLED':
      return 'Desativado';
    case 'OFF':
      return row.autoDesired ? 'AUTO desejado' : 'Sem banda na DESCRIPTION';
    default:
      return '—';
  }
}

/** Tons reutilizados do painel (sem CSS novo): verde/ambar/cinza. */
function autoStateToneOf(row: BgpMitigationProfileDto): string {
  switch (row.autoState) {
    case 'EFFECTIVE':
    case 'READY':
      return 'ready';
    case 'BLOCKED':
      return 'not_ready';
    default:
      return 'revalidando';
  }
}

function autoStateTitleOf(row: BgpMitigationProfileDto): string {
  if (!row.autoState) {
    return 'Estado AUTO indisponível: o backend ainda não publicou a autorização por DESCRIPTION.';
  }
  return [
    `AUTO desejado: ${row.autoDesired ? 'sim' : 'não'} (banda válida na DESCRIPTION e sem exclusão)`,
    `AUTO pronto: ${row.autoReady ? 'sim' : 'não'} (snapshot, readiness e nodes do par)`,
    `AUTO efetivo: ${row.autoEffective ? 'sim' : 'não'} (motor autorizado a atuar)`,
    row.autoPromotedBySweep
      ? 'Autorização: sweep da DESCRIPTION (pausável pelo controle de execução)'
      : null,
    row.autoStateReason ? `Bloqueio: ${row.autoStateReason}` : null,
    row.autoModeExempt ? 'Exceção manual: mantido em ALERT_ONLY' : null,
  ]
    .filter((line): line is string => line !== null)
    .join(' · ');
}

function directionOf(
  row: BgpMitigationProfileDto,
  shadow: MitigationAutoShadowEntryDto | null,
): MitigationAutoTrafficDirection | null {
  return shadow?.direction ?? row.autoTrafficDirection ?? null;
}

function directionTitleOf(
  row: BgpMitigationProfileDto,
  shadow: MitigationAutoShadowEntryDto | null,
): string {
  const direction = directionOf(row, shadow);
  if (direction === null) {
    return 'Direção não configurada: o motor AUTO fica fail-closed (TELEMETRY_UNAVAILABLE) para este perfil.';
  }
  const source = shadow?.directionSource ?? 'PROFILE';
  const triggered = shadow?.triggeredDirections?.length
    ? ` · Último gatilho: ${shadow.triggeredDirections.join(' + ')}`
    : '';
  return source === 'ENV'
    ? `Direção ${direction} vinda do ENV legado (fallback). O valor persistido no perfil tem precedência.${triggered}`
    : `Direção ${direction} persistida no perfil (decisão do operador).${triggered}`;
}

function utilizationPercent(
  bandwidthBps: string | null | undefined,
  trafficBps: string | null | undefined,
): number | null {
  if (!bandwidthBps || !trafficBps) return null;
  const bandwidth = Number(bandwidthBps);
  const traffic = Number(trafficBps);
  if (!Number.isFinite(bandwidth) || !Number.isFinite(traffic) || bandwidth <= 0) return null;
  return (traffic / bandwidth) * 100;
}

/**
 * AUTO-ALL-PREP-1: direcao de telemetria POR PERFIL (RX/TX/nao configurada).
 * Nunca existe default implicito: sem direcao o motor fica fail-closed.
 */
/**
 * PROTEÇÃO CONTRA MITIGAÇÃO: exclusao administrativa do target. O estado do
 * formulario vive aqui (key={row.id} no pai), sem sincronizacao por efeito.
 */
function ExclusionEditor({
  row,
  saving,
  onSave,
}: {
  row: BgpMitigationProfileDto;
  saving: boolean;
  onSave: (input: { excluded: boolean; reason: MitigationExclusionReason; note: string }) => void;
}) {
  const [excluded, setExcluded] = useState(row.mitigationExcluded === true);
  const [reason, setReason] = useState<MitigationExclusionReason>(
    row.mitigationExclusionReason ?? 'MANUAL',
  );
  const [note, setNote] = useState(row.mitigationExclusionNote ?? '');

  return (
    <div className="mitigation-detail__block mitigation-exclusion">
      <h4>PROTEÇÃO CONTRA MITIGAÇÃO</h4>
      {row.mitigationExcluded ? (
        <p className="mitigation-exclusion__badge" role="status">
          🛡 EXCLUÍDO DA MITIGAÇÃO
          {row.mitigationExclusionReason
            ? ` · ${exclusionReasonLabel(row.mitigationExclusionReason)}`
            : ''}
        </p>
      ) : null}
      <label className="mitigation-exclusion__toggle">
        <input
          type="checkbox"
          checked={excluded}
          onChange={(event) => setExcluded(event.target.checked)}
        />
        Nunca mitigar este peer
      </label>
      {excluded ? (
        <>
          <label>
            Motivo
            <select
              aria-label="Motivo da exclusão"
              value={reason}
              onChange={(event) => setReason(event.target.value as MitigationExclusionReason)}
            >
              {EXCLUSION_REASON_OPTIONS.map((option) => (
                <option key={option} value={option}>
                  {exclusionReasonLabel(option)}
                </option>
              ))}
            </select>
          </label>
          <label>
            Observação (opcional)
            <input
              type="text"
              aria-label="Observação da exclusão"
              maxLength={500}
              value={note}
              onChange={(event) => setNote(event.target.value)}
            />
          </label>
        </>
      ) : null}
      {row.mitigationExcluded && row.mitigationExclusionNote ? (
        <p className="mitigation-modal__hint">Observação: {row.mitigationExclusionNote}</p>
      ) : null}
      {row.mitigationExcluded ? (
        <p className="mitigation-modal__hint">
          Mitigação desativada administrativamente para este peer. Bloqueia NOVO ACTIVATE (UI, n8n e
          AUTO); a retirada de uma mitigação ativa continua permitida.
        </p>
      ) : null}
      <div className="mitigation-actions">
        <Button
          compact
          variant="secondary"
          disabled={!row.persisted || saving}
          onClick={() => onSave({ excluded, reason, note })}
        >
          SALVAR
        </Button>
      </div>
    </div>
  );
}

function OverrideEditor({
  row,
  saving,
  onCancel,
  onSave,
}: {
  row: BgpMitigationProfileDto;
  saving: boolean;
  onCancel: () => void;
  onSave: (overrideBps: string | null) => void;
}) {
  const [value, setValue] = useState(
    String(bpsStringToGbps(row.effectiveBandwidthBps ?? row.detectedBandwidthBps) ?? ''),
  );
  return (
    <section className="mitigation-modal" role="dialog" aria-label="Editar override de banda">
      <div className="mitigation-modal__body">
        <h3>OVERRIDE DE BANDA</h3>
        <p>
          Banda detectada: <strong>{formatBandwidthBps(row.detectedBandwidthBps)}</strong>
        </p>
        <label>
          Override manual (Gbps)
          <input
            aria-label="Override manual em Gbps"
            inputMode="decimal"
            value={value}
            onChange={(event) => setValue(event.target.value)}
          />
        </label>
        <p className="mitigation-modal__hint">
          A descrição da interface nunca é alterada por este fluxo.
        </p>
        <div className="mitigation-modal__actions">
          <Button compact variant="secondary" onClick={onCancel}>
            CANCELAR
          </Button>
          <Button compact variant="secondary" disabled={saving} onClick={() => onSave(null)}>
            REMOVER OVERRIDE
          </Button>
          <Button
            compact
            disabled={saving || value.trim() === '' || !Number.isFinite(Number(value))}
            onClick={() => onSave(gbpsToBpsString(Number(value)))}
          >
            SALVAR
          </Button>
        </div>
      </div>
    </section>
  );
}

function SimulationModal({
  row,
  running,
  simulation,
  onClose,
  onRun,
}: {
  row: BgpMitigationProfileDto;
  running: boolean;
  simulation: BgpMitigationSimulationDto | null;
  onClose: () => void;
  onRun: (input: { trafficGbps: number; samples: number; prefixCount: number | null }) => void;
}) {
  const [traffic, setTraffic] = useState('38.7');
  const [samples, setSamples] = useState('3');
  const [prefixes, setPrefixes] = useState(row.prefixCount === null ? '' : String(row.prefixCount));

  return (
    <section className="mitigation-modal" role="dialog" aria-label="Simular mitigação">
      <div className="mitigation-modal__body">
        <header className="mitigation-modal__header">
          <h3>SIMULAÇÃO DE MITIGAÇÃO</h3>
          <Button compact variant="secondary" onClick={onClose}>
            FECHAR
          </Button>
        </header>

        <label>
          Tráfego simulado (Gbps)
          <input
            aria-label="Tráfego simulado em Gbps"
            inputMode="decimal"
            value={traffic}
            onChange={(event) => setTraffic(event.target.value)}
          />
        </label>
        <label>
          Número de amostras
          <input
            aria-label="Número de amostras"
            inputMode="numeric"
            value={samples}
            onChange={(event) => setSamples(event.target.value)}
          />
        </label>
        <label>
          Prefixos simulados (opcional)
          <input
            aria-label="Prefixos simulados"
            inputMode="numeric"
            value={prefixes}
            onChange={(event) => setPrefixes(event.target.value)}
          />
        </label>

        <div className="mitigation-modal__actions">
          <Button
            compact
            disabled={
              running || !Number.isFinite(Number(traffic)) || !Number.isFinite(Number(samples))
            }
            onClick={() =>
              onRun({
                trafficGbps: Number(traffic),
                samples: Number(samples),
                prefixCount: prefixes.trim() === '' ? null : Number(prefixes),
              })
            }
          >
            {running ? 'SIMULANDO…' : 'SIMULAR MITIGAÇÃO'}
          </Button>
        </div>

        {simulation && (
          <div className="mitigation-simulation" aria-label="Resultado da simulação">
            <h4>RESULTADO DA SIMULAÇÃO</h4>
            <p>Cliente: {simulation.customer ?? row.customer ?? '—'}</p>
            <p>
              Tráfego: {formatGbps(Number(simulation.simulatedTrafficBps) / BPS_PER_GBPS)} /{' '}
              {formatBandwidthBps(simulation.effectiveBandwidthBps)}
            </p>
            <p>Utilização: {formatPercent(simulation.utilizationPercent)}</p>
            <p>
              Limite: {formatBandwidthBps(simulation.thresholdBps)} / {simulation.thresholdPercent}%
            </p>
            <p>
              Confirmação: {simulation.samples} / {simulation.requiredSamples}
            </p>
            <p>Policy: {simulation.policyName}</p>
            <p>Peers afetados: {simulation.affectedPeers.length}</p>
            <p>
              Prefixos:{' '}
              {simulation.prefixCount === null
                ? `— / ${simulation.prefixLimit}`
                : `${simulation.prefixCount} / ${simulation.prefixLimit}`}{' '}
              {prefixStatusLabel(simulation.prefixStatus)}
            </p>
            <p>Node BOGONS planejado: {simulation.plannedBogonNode ?? '—'}</p>
            <p>
              Node mitigação planejado:{' '}
              {simulation.plannedMitigationNode ?? simulation.plannedNode ?? '—'}
            </p>
            <p>Prefix-list BOGONS: {simulation.bogonPrefixList ?? 'BOGONS'}</p>
            <p>Prefix-list mitigação: {simulation.targetPrefixList ?? 'PREFIX8to24'}</p>
            <p>RT: {simulation.mitigationRt}</p>
            {simulation.sharedPolicy && (
              <div className="mitigation-shared-policy" role="status">
                <strong>ATENÇÃO: esta policy é compartilhada.</strong>
                <span>A alteração também afetaria:</span>
                <ul>
                  {simulation.sharedPolicyTargets.map((target) => (
                    <li key={`${target.interfaceId ?? 'sem'}-${target.peerAddress}`}>
                      {target.customer ?? '—'} · {target.interfaceName ?? '—'} · Peer:{' '}
                      {target.peerAddress}
                    </li>
                  ))}
                </ul>
                <p>Peers efetivamente afetados pela policy: {simulation.affectedPolicyPeerCount}</p>
              </div>
            )}
            <p className="mitigation-simulation__result">
              Resultado: <strong>{simulationResultLabel(simulation.result)}</strong>
            </p>
            {simulation.blockedReason && (
              <p className="mitigation-simulation__blocked">
                Motivo: {blockReasonLabel(simulation.blockedReason)}
              </p>
            )}

            {simulation.commandPreview.length > 0 && (
              <>
                <h4>COMANDOS QUE SERIAM EXECUTADOS</h4>
                <pre className="mitigation-command-preview">
                  {simulation.commandPreview.join('\n')}
                </pre>
                <p className="mitigation-command-warning">
                  ⚠️ SIMULAÇÃO — Esses comandos NÃO foram enviados ao equipamento.
                </p>
              </>
            )}
          </div>
        )}
      </div>
    </section>
  );
}
