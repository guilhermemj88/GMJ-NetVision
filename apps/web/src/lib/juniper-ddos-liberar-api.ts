// Cliente HTTP do painel Juniper MX204 (seção BGP → MITIGAÇÃO DDoS).
//
// Três operações, todas sem parâmetro de cliente:
//  - ler o estado da consulta ao script (nunca abre SSH);
//  - pedir a atualização manual da situação (`op ddos_liberar.py`, sem argumentos);
//  - ler o tráfego SNMP já coletado pelo poller existente (só banco).
// A forma do script que retira clientes da mitigação não existe no NetVision.

import type { JuniperDdosLiberarStatusDto, JuniperDdosLiberarTrafficDto } from '@gmj/shared';
import { request } from './api';

export const getJuniperDdosLiberarStatus = () =>
  request<JuniperDdosLiberarStatusDto>('/api/bgp/mitigation/juniper-liberar');

export const refreshJuniperDdosLiberar = () =>
  request<JuniperDdosLiberarStatusDto>('/api/bgp/mitigation/juniper-liberar/refresh', {
    method: 'POST',
    body: '{}',
  });

export const getJuniperDdosLiberarTraffic = () =>
  request<JuniperDdosLiberarTrafficDto>('/api/bgp/mitigation/juniper-liberar/traffic');

/**
 * bits/s → "152,3 Mbps" / "1,25 Gbps". Sempre Mbps ou Gbps (valores pequenos
 * aparecem como fração de Mbps), em pt-BR.
 */
export function formatMbpsGbps(bps: number | null | undefined): string {
  if (bps === null || bps === undefined || !Number.isFinite(bps) || bps < 0) return '—';
  if (bps >= 1e9) {
    return `${(bps / 1e9).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} Gbps`;
  }
  const mbps = bps / 1e6;
  const digits = mbps >= 100 ? 1 : mbps >= 1 ? 2 : 3;
  return `${mbps.toLocaleString('pt-BR', { maximumFractionDigits: digits })} Mbps`;
}
