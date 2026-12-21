import type { SnmpProfile } from './types';

/**
 * JUNIPER-SUBSCRIBER-MIB. Colunas da subscriber table usadas em diagnóstico
 * sob demanda autorizado (`juniper-ppp-subscriber-collector`), validadas em
 * campo contra `show subscribers summary` nos dois MX da Speedyway (Junos
 * 19.2R1.8 e 19.4R3-S10.3).
 *
 * NÃO existe OID agregada validada que conte SOMENTE PPPoE: o scalar
 * `jnxSubscriberActiveCount` conta todos os subscribers ativos (PPPoE + DHCP +
 * outros). Por isso o perfil NÃO declara `pppOnlineOid` nem walk periódico da
 * tabela; o total PPPoE fica marcado como não suportado (limitação registrada,
 * nenhum valor inventado) e a coleta periódica é proibida pela política de
 * monitoramento PPPoE.
 */
export const JUNIPER_SUBSCRIBER_CLIENT_TYPE_OID = '1.3.6.1.4.1.2636.3.64.1.1.1.3.1.4';
export const JUNIPER_SUBSCRIBER_STATE_OID = '1.3.6.1.4.1.2636.3.64.1.1.1.3.1.12';

/** clientType PPPoE comprovado (0x010000); DHCP e 4194304 (0x400000). */
export const JUNIPER_CLIENT_TYPE_PPPOE = 65_536;
/** state ACTIVE comprovado; Configured=1, Init=0, Terminating=4. */
export const JUNIPER_SUBSCRIBER_STATE_ACTIVE = 2;

/** Intervalo de referência do diagnóstico sob demanda (nunca agendado). */
export const JUNIPER_PPP_INTERVAL_SECONDS = 300;

export const juniperProfile: SnmpProfile = {
  id: 'juniper',
  vendor: 'Juniper',
  family: 'Junos',
  priority: 400,
  vendorPatterns: [/juniper/i],
  modelPatterns: [/\bmx\d+/i],
  sysDescrPatterns: [/juniper networks/i, /\bjunos\b/i],
  sysObjectIdPatterns: [/^1\.3\.6\.1\.4\.1\.2636(?:\.|$)/],
  metrics: {},
};
