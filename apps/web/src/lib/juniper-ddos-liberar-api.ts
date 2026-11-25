// Cliente HTTP do painel Juniper MX204 (seção BGP → MITIGAÇÃO DDoS).
//
// Três operações, todas sem parâmetro de cliente:
//  - ler o estado da consulta ao script (nunca abre SSH);
//  - pedir a atualização manual da situação (`op ddos_liberar.py`, sem argumentos);
//  - ler o tráfego SNMP já coletado pelo poller existente (só banco).
// A forma do script que retira clientes da mitigação não existe no NetVision.

import type { JuniperDdosLiberarStatusDto, JuniperDdosLiberarTrafficDto, JuniperDdosMonitorStatusDto } from '@gmj/shared';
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

/** Estado do monitor de transições (só leitura; não dispara coleta). */
export const getJuniperDdosMonitor = () =>
  request<JuniperDdosMonitorStatusDto>('/api/bgp/mitigation/juniper-liberar/monitor');

/** Segundos → "45 s", "6 min 30 s", "1 h 5 min" (intervalos e idades de amostra). */
export function formatSeconds(seconds: number | null | undefined): string {
  if (seconds === null || seconds === undefined || !Number.isFinite(seconds) || seconds < 0) return '—';
  const total = Math.round(seconds);
  if (total < 60) return `${total} s`;
  if (total < 3_600) {
    const minutes = Math.floor(total / 60);
    const rest = total % 60;
    return rest === 0 ? `${minutes} min` : `${minutes} min ${rest} s`;
  }
  const hours = Math.floor(total / 3_600);
  const minutes = Math.floor((total % 3_600) / 60);
  return minutes === 0 ? `${hours} h` : `${hours} h ${minutes} min`;
}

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
