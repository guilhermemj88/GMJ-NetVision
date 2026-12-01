// Cliente HTTP do painel Juniper MX204 (seção BGP → MITIGAÇÃO DDoS).
//
// Nenhuma operação tem parâmetro de cliente:
//  - ler o estado da consulta ao script (nunca abre SSH);
//  - pedir a atualização manual da situação (`op ddos_liberar.py`, sem argumentos);
//  - ler o tráfego SNMP já coletado pelo poller existente (só banco);
//  - ler o monitor e o histórico; ADMIN liga/desliga monitor e Telegram e reenvia uma notificação.
// A forma do script que retira clientes da mitigação não existe no NetVision.

import type {
  JuniperDdosLiberarStatusDto,
  JuniperDdosLiberarTrafficDto,
  JuniperDdosMitigationEventDto,
  JuniperDdosMonitorStatusDto,
  JuniperDdosNotificationDto,
} from '@gmj/shared';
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

/** Histórico anterior a `before` (paginação). */
export const getJuniperDdosEvents = (input: { limit: number; before: string }) =>
  request<{ items: JuniperDdosMitigationEventDto[] }>(
    `/api/bgp/mitigation/juniper-liberar/events?limit=${input.limit}&before=${encodeURIComponent(input.before)}`,
  );

export type JuniperDdosControlPatch = { monitorEnabled: boolean } | { mediaEnabled: boolean };

/** Uma chave por vez (monitor OU Telegram). A API exige ADMIN e a confirmação. */
export const setJuniperDdosControl = (patch: JuniperDdosControlPatch) =>
  request<JuniperDdosMonitorStatusDto>('/api/bgp/mitigation/juniper-liberar/control', {
    method: 'PUT',
    body: JSON.stringify({ ...patch, confirm: true }),
  });

export const resendJuniperDdosNotification = (id: string) =>
  request<JuniperDdosNotificationDto>(
    `/api/bgp/mitigation/juniper-liberar/notifications/${encodeURIComponent(id)}/resend`,
    { method: 'POST', body: '{"confirm":true}' },
  );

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
