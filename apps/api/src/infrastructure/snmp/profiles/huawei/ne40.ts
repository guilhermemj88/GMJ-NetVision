import type { SnmpProfile } from '../types';
import { HUAWEI_PPP_ONLINE_OID } from '../ppp-oids';
import { huaweiGenericProfile } from './generic';

/**
 * Huawei NE40E (BRAS/BNG): unico perfil Huawei generico autorizado a declarar
 * a OID escalar agregada de sessoes PPPoE. Evidencia de campo 2026-12-21:
 * `RTR-CBF-VNV-NE40-BNG-01` (NE40E-M2K-B V800R011C10SPC100) respondeu
 * Gauge32 valido; `BHE-VTA-NE40-BRAS-01` (NE40E-M2K-B) respondeu 22128.
 * Equipamentos sem a OID (ex.: NE40 de BGP) sao marcados nao suportados pelo
 * PppPollingService ao receber NoSuchObject, sem valor artificial.
 */
export const huaweiNe40Profile: SnmpProfile = {
  ...huaweiGenericProfile,
  id: 'huawei-ne40',
  family: 'NE40E',
  priority: 300,
  modelPatterns: [/\bNE\s*40E?(?![0-9])/i],
  sysDescrPatterns: [/NetEngine\s*40E?(?![0-9])/i],
  sysObjectIdPatterns: [/^\.?1\.3\.6\.1\.4\.1\.2011\.2\.62\.30(?:\.|$)/],
  pppOnlineOid: HUAWEI_PPP_ONLINE_OID,
};
