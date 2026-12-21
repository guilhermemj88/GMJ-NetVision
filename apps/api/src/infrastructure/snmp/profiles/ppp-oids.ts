/**
 * Contadores agregados de sessões PPP/PPPoE online (leitura por SNMP GET
 * direcionado, nunca por contagem de interfaces nem WALK periódico de tabela).
 *
 * Somente OIDs validadas em equipamento real são declaradas:
 * - Huawei NE40E/NE8000 (perfis `huawei-ne40`/`huawei-ne8000`):
 *   `1.3.6.1.4.1.2011.5.2.1.14.1.2.0` (escalar agregado; validado em NE40E-M2K-B
 *   e NE8000, e ausente/NoSuchObject em alguns BGP e switches);
 * - MikroTik RouterOS: `1.3.6.1.4.1.9.9.150.1.1.1.0` (escalar Cisco-style que
 *   o RouterOS responde como total de sessões PPP ativas — PPPoE + PPTP/L2TP);
 *   em equipamento com sessões PPP não-PPPoE o `PppPollingService` registra a
 *   limitação e não publica o valor como PPPoE.
 *
 * VRP genérico, S5732/S5700/S6720/S6730/S6750, Juniper e Datacom ficam sem OID:
 * não há evidência de OID agregada que conte somente PPPoE. O equipamento é
 * marcado como não suportado, sem valor inventado e sem WALK periódico da
 * subscriber table.
 */
export const HUAWEI_PPP_ONLINE_OID = '1.3.6.1.4.1.2011.5.2.1.14.1.2.0';
export const MIKROTIK_PPP_ONLINE_OID = '1.3.6.1.4.1.9.9.150.1.1.1.0';
