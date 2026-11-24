// Cliente HTTP da consulta SOMENTE LEITURA ao `ddos_liberar.py` do Juniper.
//
// Só duas operações: ler o estado (nunca abre SSH) e pedir uma atualização
// manual. Nenhuma função aceita parâmetro de cliente: a forma do script que
// retira clientes da mitigação não existe no NetVision.

import type { JuniperDdosLiberarStatusDto } from '@gmj/shared';
import { request } from './api';

export const getJuniperDdosLiberarStatus = () =>
  request<JuniperDdosLiberarStatusDto>('/api/bgp/mitigation/juniper-liberar');

export const refreshJuniperDdosLiberar = () =>
  request<JuniperDdosLiberarStatusDto>('/api/bgp/mitigation/juniper-liberar/refresh', {
    method: 'POST',
    body: '{}',
  });
