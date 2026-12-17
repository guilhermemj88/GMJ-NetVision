import type { BgpDashboardResponse, BgpFlapSummaryResponse } from '@gmj/shared';

export async function fetchBgpPeers(signal?: AbortSignal): Promise<BgpDashboardResponse> {
  const response = await fetch('/api/bgp?scope=all', {
    credentials: 'include',
    ...(signal ? { signal } : {}),
  });
  if (!response.ok) throw new Error(`Falha ao consultar inventário BGP (${response.status})`);
  return (await response.json()) as BgpDashboardResponse;
}

export async function fetchFlapSummary(hours: number, signal?: AbortSignal): Promise<BgpFlapSummaryResponse> {
  const response = await fetch(`/api/bgp/flap-summary?hours=${hours}`, {
    credentials: 'include',
    ...(signal ? { signal } : {}),
  });
  if (!response.ok) throw new Error(`Falha ao consultar histórico de quedas BGP (${response.status})`);
  return (await response.json()) as BgpFlapSummaryResponse;
}
