import type { SnmpProfile } from '../types';
import { huaweiOpticalCapability } from '../../../topology/huawei-optical';

export const HUAWEI_ENTITY_NAME_OID = '1.3.6.1.2.1.47.1.1.1.1.7';
export const HUAWEI_ENTITY_CPU_USAGE_OID = '1.3.6.1.4.1.2011.5.25.31.1.1.1.1.5';

/**
 * Familia generica Huawei (VRP classico nao classificado): mantem o
 * comportamento historico - .8/.9 em MICRO_WATTS, lanes em dBm cru e WARNING
 * publicado. NUNCA assume scalar agregado: `scalarSemantics: 'UNKNOWN'` deixa o
 * motor optico no caminho legado (scalar comparavel) e o capability probe
 * confirma o que o equipamento realmente publica.
 */
export const huaweiGenericProfile: SnmpProfile = {
  id: 'huawei-generic',
  vendor: 'Huawei',
  family: 'VRP',
  priority: 100,
  vendorPatterns: [/huawei/i],
  sysDescrPatterns: [/huawei|vrp/i],
  sysObjectIdPatterns: [/^1\.3\.6\.1\.4\.1\.2011(?:\.|$)/],
  // Sem pppOnlineOid: a OID agregada nao e universal do VRP (S5732/S5700/S6720
  // responderam NoSuchObject em campo em 2026-12-21). Apenas NE40/NE8000
  // declaram a capability; os demais ficam explicitamente nao suportados.
  optical: huaweiOpticalCapability({
    scalarEncoding: 'MICRO_WATTS',
    scalarSemantics: 'UNKNOWN',
    laneEncoding: 'DECIMAL_DBM',
    laneBiasEncoding: 'DECIMAL_MA',
    alarmThresholdEncoding: 'CENTI_DBM',
    warningThresholdEncoding: 'CENTI_DBM',
    minMaxEncoding: 'UNSUPPORTED',
  }),
  cli: {
    opticalDiagnosis: 'display transceiver diagnosis interface {interface}',
    opticalVerbose: 'display transceiver verbose interface {interface}',
    version: 'display version',
  },
  metrics: {
    cpu: {
      unit: '%',
      candidates: [{
        oid: HUAWEI_ENTITY_CPU_USAGE_OID,
        type: 'gauge-table',
        scale: 1,
        validRange: { min: 0, max: 100 },
        selection: 'PREFERRED_ENTITY',
        entityNameOid: HUAWEI_ENTITY_NAME_OID,
        preferredEntityPatterns: [/\bMPU\b/i, /main processing unit/i, /\bSRU\b/i, /control board/i, /^system$/i],
        description: 'CPU da entidade principal correlacionada por entPhysicalIndex',
        sourceUrl: 'https://info.support.huawei.com/enterprise/en/doc/EDOC1100306132/e704d4b7/mib-example',
      }],
    },
  },
};