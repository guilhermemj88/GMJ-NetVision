/**
 * G07-A — feature flag do fluxo «Criar com AION» na Web.
 *
 * `NEXT_PUBLIC_AION_CHARTS_UI` é inlinado no build por `next.config.ts` e só fica ativo com o valor exato `true`
 * (por omissão: desligado). Não é derivado da identidade da instalação: ativar exige decisão explícita de build.
 */
export function isAionChartsUiEnabled(): boolean {
  return process.env.NEXT_PUBLIC_AION_CHARTS_UI === 'true';
}

/** Defesa em profundidade na UI: o servidor (gmj-aion) já restringe a contas ADMIN + allowlist autorizada. */
export function canUseAionCharts(user: { role?: string | null } | null | undefined): boolean {
  return isAionChartsUiEnabled() && user?.role === 'ADMIN';
}
