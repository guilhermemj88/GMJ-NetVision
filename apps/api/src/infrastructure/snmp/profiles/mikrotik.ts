import type { SnmpProfile } from './types';

/**
 * MikroTik RouterOS profile.
 *
 * O escalar Cisco-style `1.3.6.1.4.1.9.9.150.1.1.1.0` responde no RouterOS como
 * total de sessoes PPP ativas (PPPoE + PPTP/L2TP/OVPN/SSTP). Nao ha evidencia
 * suficiente de que represente exclusivamente PPPoE: a ausencia momentanea de
 * sessoes PPTP/L2TP nao prova que o equipamento so oferece PPPoE. Portanto o
 * perfil nao declara `pppOnlineOid`; o PppPollingService marca o equipamento
 * como nao suportado para total PPPoE, sem publicar total PPP como PPPoE.
 */
export const mikrotikProfile: SnmpProfile = {
  id: 'mikrotik',
  vendor: 'MikroTik',
  family: 'RouterOS',
  priority: 200,
  vendorPatterns: [/mikrotik|routeros/i],
  sysDescrPatterns: [/routeros|mikrotik/i],
  sysObjectIdPatterns: [/^1\.3\.6\.1\.4\.1\.14988(?:\.|$)/],
  metrics: {},
};
