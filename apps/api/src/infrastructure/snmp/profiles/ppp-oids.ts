/**
 * Contadores agregados de sessões PPP/PPPoE online (leitura por SNMP GET
 * direcionado, nunca por contagem de interfaces nem WALK periódico de tabela).
 *
 * Somente OIDs validados em equipamento real são declarados:
 * - Huawei (BRAS/NE40E/NE8000): `1.3.6.1.4.1.2011.5.2.1.14.1.2.0` (escalar agregado do equipamento);
 * - MikroTik RouterOS: `1.3.6.1.4.1.9.9.150.1.1.1.0` (escalar agregado de sessões PPP ativas).
 *
 * Juniper e Datacom ficam ausentes de propósito: não há OID agregada validada
 * que conte somente PPPoE (o scalar `jnxSubscriberActiveCount` soma PPPoE +
 * DHCP + outros). O equipamento é marcado como não suportado, sem valor
 * inventado e sem WALK periódico da subscriber table.
 */
export const HUAWEI_PPP_ONLINE_OID = '1.3.6.1.4.1.2011.5.2.1.14.1.2.0';
export const MIKROTIK_PPP_ONLINE_OID = '1.3.6.1.4.1.9.9.150.1.1.1.0';
