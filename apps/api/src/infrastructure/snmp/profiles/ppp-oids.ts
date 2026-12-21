/**
 * Contadores agregados de sessões PPP/PPPoE online (leitura por SNMP GET
 * direcionado, nunca por contagem de interfaces nem WALK periódico de tabela).
 *
 * Somente OIDs validadas em equipamento real são declaradas:
 * - Huawei NE40E/NE8000 (perfis `huawei-ne40`/`huawei-ne8000`):
 *   `1.3.6.1.4.1.2011.5.2.1.14.1.2.0` (escalar agregado; validado em NE40E-M2K-B
 *   e NE8000, e ausente/NoSuchObject em alguns BGP e switches);
 * - MikroTik RouterOS: `1.3.6.1.4.1.9.9.150.1.1.1.0` é conhecido em campo,
 *   mas responde como total de sessões PPP ativas (PPPoE + PPTP/L2TP/OVPN/SSTP).
 *   Sem evidência suficiente de que seja exclusivamente PPPoE (a ausência
 *   momentânea de PPTP/L2TP não prova), o perfil `mikrotik` NÃO declara essa
 *   OID como capability PPPoE; o equipamento fica não suportado para o total
 *   PPPoE, sem publicar total PPP como PPPoE.
 *
 * VRP genérico, S5732/S5700/S6720/S6730/S6750, MikroTik, Juniper e Datacom
 * ficam sem OID de total PPPoE: não há evidência de OID agregada que conte
 * somente PPPoE. O equipamento é marcado como não suportado, sem valor
 * inventado e sem WALK periódico da subscriber table.
 */
export const HUAWEI_PPP_ONLINE_OID = '1.3.6.1.4.1.2011.5.2.1.14.1.2.0';
/** OID conhecida do RouterOS para total de sessões PPP ativas; NÃO usada como PPPoE-only. */
export const MIKROTIK_PPP_ONLINE_OID = '1.3.6.1.4.1.9.9.150.1.1.1.0';
