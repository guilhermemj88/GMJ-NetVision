import type { ChartPanelAggregate, ChartQueryTarget } from '@gmj/shared';

/**
 * F3c — política de cache das consultas de painel no navegador.
 *
 * - A consulta é identificada pelos PARÂMETROS (período, resolução, fuso, consultas expandidas) e pelo âmbito
 *   autorizado (utilizador + papel). Dois painéis com as mesmas consultas partilham a mesma entrada — a deduplicação
 *   e a reutilização de resultados entre gráficos compatíveis são feitas pelo próprio React Query pela chave.
 * - `staleTime` = intervalo de atualização automática do dashboard (quando existe) ou validade padrão (60 s). Dentro
 *   da validade, remontar um painel virtualizado (rolagem) NÃO dispara nova consulta.
 * - `gcTime` = 5 min: entradas sem nenhum painel montado são descartadas após esse tempo.
 * - Qualquer mudança real (período, variáveis, métricas, atualização manual, fim da validade, mudança de utilizador
 *   ou papel) muda a chave ou invalida as entradas → nova consulta; nunca se serve cache expirado silenciosamente.
 */
export const CHART_PANEL_CACHE = {
  /** Validade padrão dos dados de painel quando o dashboard não tem atualização automática (ms). */
  defaultStaleMs: 60_000,
  /** Retenção na cache de entradas sem painéis montados (ms). */
  gcMs: 5 * 60_000,
} as const;

/** Validade dos dados de um painel: o intervalo de atualização automática do dashboard ou o padrão. */
export function chartPanelStaleMs(refreshMs: number | null): number {
  return refreshMs !== null && refreshMs > 0 ? refreshMs : CHART_PANEL_CACHE.defaultStaleMs;
}

export interface ChartsCacheScopeUser {
  id?: string | null;
  role?: string | null;
}

/**
 * Âmbito do cache: identidade autorizada (utilizador + papel). O operador é a própria instalação/API; a cache de
 * gráficos é limpa quando o contexto de autenticação muda (`Providers`) e quando a operadora reportada muda.
 */
export function chartsCacheScope(user: ChartsCacheScopeUser | null | undefined): string {
  return `${user?.id ?? 'anon'}:${user?.role ?? ''}`;
}

export interface ChartPanelQueryInput {
  refId: string;
  metric: string;
  target: ChartQueryTarget;
  reducer?: string | null;
}

export interface ChartPanelQueryKeyInput {
  scope: string;
  timeFrom: string;
  timeTo: string;
  maxDataPoints: number;
  tzOffsetMinutes: number;
  queries: ReadonlyArray<ChartPanelQueryInput>;
  aggregates?: ReadonlyArray<ChartPanelAggregate>;
}

/** Assinatura estável das consultas expandidas e das agregações (ordem preservada). */
export function chartPanelQueriesSignature(queries: ReadonlyArray<ChartPanelQueryInput>, aggregates: ReadonlyArray<ChartPanelAggregate> = []): string {
  const base = queries
    .map((query) => `${query.refId}:${query.metric}:${Object.entries(query.target).map(([key, value]) => `${key}=${value ?? ''}`).join('+')}:${query.reducer ?? ''}`)
    .join('|');
  const aggregatePart = aggregates
    .map((item) => `${item.refId}:${item.operation}:${item.metric}:${item.sources.map((source) => source.interfaceId).join(',')}:${item.reducer ?? ''}`)
    .join('|');
  return aggregatePart ? `${base}|aggregates:${aggregatePart}` : base;
}

/**
 * Chave da consulta de um painel: SÓ os parâmetros do pedido e o âmbito — nunca o id do painel/dashboard, para que
 * painéis duplicados ou dashboards diferentes com as mesmas consultas partilhem a entrada em cache.
 */
export function chartPanelQueryKey(input: ChartPanelQueryKeyInput): readonly unknown[] {
  return ['charts', 'panel', input.scope, input.timeFrom, input.timeTo, input.maxDataPoints, input.tzOffsetMinutes, chartPanelQueriesSignature(input.queries, input.aggregates)] as const;
}
