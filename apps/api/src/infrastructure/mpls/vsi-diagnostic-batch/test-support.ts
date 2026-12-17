import type { CoverageFacts } from '../vsi-mcp/coverage-policy';
import type { BatchHost } from './eligibility';

export const FP_A = 'SHA256:OXJzyxUT3sO8G7u8D/gSy7kG9AAR3iV3G/wMsGNsMm8';
export const FP_B = 'SHA256:3b2Wl0qS8f1xYV5Qz0Lw9dY7mK4c6H1pT8uA2nR5vXE';
export const FP_C = 'SHA256:K7pQ2w9XnL4vB8tZ1cD6fG3hJ5mR0sY2aE7uI9oPkNM';

export const SYS_S6730_R22 = 'Huawei Versatile Routing Platform Software VRP (R) software, Version 5.170 (S6730-H48X6C V200R022C00SPC500)';
export const SYS_S6730_R21 = 'Huawei Versatile Routing Platform Software VRP (R) software, Version 5.170 (S6730-H24X6C V200R021C00SPC100)';
export const SYS_S6730_OLD = 'Huawei Versatile Routing Platform Software VRP (R) software, Version 5.170 (S6730-H48X6C V200R019C10SPC500)';
export const SYS_S6750 = 'Huawei YunShan OS Version 1.24.0.1 (S6700 V600R024C00SPC500)';
export const SYS_NE8000 = 'Huawei Versatile Routing Platform Software VRP (R) software, Version 8.221 (NetEngine 8000 V800R022C10SPC500)';
export const SYS_CISCO = 'Cisco IOS Software, Version 15.2(4)E';

export function mkHost(id: string, over: Partial<BatchHost> & { ip?: string } = {}): BatchHost {
  const { ip, ...rest } = over;
  return {
    id,
    name: `PE-${id}`,
    status: 'UP',
    vendor: 'Huawei',
    model: 'S6730',
    deviceType: 'ROUTER',
    sshEnabled: true,
    ssh: { host: ip ?? `10.100.101.${id.length + 10}`, port: 22, username: 'reader', credentialConfigured: true, authenticationType: 'PASSWORD', contextCommand: null },
    bgpMonitoringEnabled: false,
    sourceHealth: { SSH: { state: 'CONNECTED', lastSuccess: new Date().toISOString() } },
    ...rest,
  };
}

export const okFacts = (sysDescr: string, extra: Partial<CoverageFacts> = {}): CoverageFacts => ({
  platform: { sysName: null, sysDescr },
  vsiSupported: true,
  autoMitigation: false,
  ...extra,
});
