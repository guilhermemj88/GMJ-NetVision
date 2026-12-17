/**
 * Politica de cobertura da homologacao H2 (VSI_LIST na S6750) — gerador + invariantes.
 *
 * EXCLUSIVAMENTE o BHE-VTA-S6750-MPLS-01, janela de EXATAMENTE 7 dias, so a operacao `list_vsi` (perfil derivado = VERSION + VSI_LIST),
 * pin historico aceito provisoriamente por decisao do responsavel (continuidade 22/10 -> 24/11) e SO para esta homologacao.
 * F1A permanece na exclusao (env) e em `criticality.critical`. Os demais hosts novos continuam UNCONFIRMED (sem pin).
 *
 *   cd apps/api && npx tsx ../../tools/vsi-mcp-coverage/h2-policy.ts --valid-from 2026-11-25T12:00:00.000Z --out cobertura-h2.json
 *   (via sem deploy)  ... h2-policy.ts --valid-from <ISO> --explicit-profile inventario-h2.json --out perfil-h2.json
 */
import { readFileSync, writeFileSync } from 'node:fs';
import type { HostRecord } from '@gmj/shared';
import type { VsiMcpAccessProfile } from '../../apps/api/src/infrastructure/mpls/vsi-mcp/access-profile';
import { assessCoverage, coveragePolicySchema, type CoveragePolicy } from '../../apps/api/src/infrastructure/mpls/vsi-mcp/coverage-policy';

export const H2_HOST_ID = 'host-f995bc3c-1ffa-4f1b-adf5-ffb0578528b4'; // BHE-VTA-S6750-MPLS-01
export const H2_PIN = 'SHA256:OXJzyxUT3sO8G7u8D/gSy7kG9AAR3iV3G/wMsGNsMm8'; // historico (22/10) == perfil legado == C1 (24/11)
export const H2_RELEASE = 'V600R024C00SPC500';
export const F1A_HOST_ID = 'host-377c554a-8d1e-47c4-baa4-f258693b4d91';
export const H2_WINDOW_MS = 7 * 24 * 3600 * 1000;

export function buildH2Policy(opts: { validFrom: string; hostId?: string; pin?: string }): CoveragePolicy {
  const hostId = opts.hostId ?? H2_HOST_ID;
  const from = Date.parse(opts.validFrom);
  if (!Number.isFinite(from)) throw new Error('validFrom invalido');
  const policy = coveragePolicySchema.parse({
    version: 1,
    validFrom: new Date(from).toISOString(),
    expiresAt: new Date(from + H2_WINDOW_MS).toISOString(),
    scope: { mode: 'ALLOWLIST', hostIds: [hostId] },
    // `operations: ['VERSION']` = nenhuma operacao "normal" alem de VERSION; VSI_LIST entra SO pela concessao de homologacao.
    families: { S6750_YUNSHAN_V600: { allowedReleases: [H2_RELEASE], operations: ['VERSION'], maxInterfaces: 1 } },
    criticality: { critical: [F1A_HOST_ID], standard: [] },
    homologation: [{ hostId, operations: ['VSI_LIST'], vlans: [] }],
    hostKeyPins: { [hostId]: opts.pin ?? H2_PIN },
  });
  assertH2Policy(policy, hostId);
  return policy;
}

/** Invariantes da H2 (falha fechada): um host, um pin, 7 dias, so VSI_LIST, F1A critica, nada mais. */
export function assertH2Policy(p: CoveragePolicy, hostId: string = H2_HOST_ID): void {
  const fail = (m: string): never => {
    throw new Error(`POLITICA_H2_INVALIDA: ${m}`);
  };
  if (Date.parse(p.expiresAt) - Date.parse(p.validFrom) !== H2_WINDOW_MS) fail('janela deve ser exatamente 7 dias');
  if (p.scope.mode !== 'ALLOWLIST' || p.scope.hostIds.length !== 1 || p.scope.hostIds[0] !== hostId) fail('allowlist deve conter somente o host da H2');
  if (Object.keys(p.hostKeyPins).length !== 1 || !p.hostKeyPins[hostId]) fail('exatamente 1 pin (o do host da H2)');
  if (p.homologation.length !== 1 || p.homologation[0]!.hostId !== hostId || p.homologation[0]!.operations.join() !== 'VSI_LIST' || p.homologation[0]!.vlans.length !== 0) fail('concessao deve ser somente VSI_LIST');
  const families = Object.keys(p.families);
  const rule = p.families.S6750_YUNSHAN_V600;
  if (families.length !== 1 || !rule || rule.allowedReleases.join() !== H2_RELEASE || rule.operations?.join() !== 'VERSION') fail('so a familia S6750 na release validada, com operations=[VERSION]');
  if (p.criticality.critical.join() !== F1A_HOST_ID || p.criticality.standard.length !== 0) fail('F1A deve constar como critica e nada como standard');
}

/** Dados do inventario do host da H2 (lidos por SELECT no servidor; o arquivo gerado contem endereco: 0600 e nao versionar). */
export interface H2Inventory {
  name: string;
  endpoint: string;
  port: number;
  username: string;
  /** Ultimo sysName/sysDescr SNMP (o prompt VRP esperado e `<sysName>`). */
  sysName: string;
  sysDescr: string;
}

/**
 * VIA SEM DEPLOY: o MESMO perfil que a politica H derivaria, serializado como entrada do arquivo de perfis explicito
 * (`VSI_MCP_ACCESS_FILE`, relido a cada chamada). Equivalente por construcao (usa `assessCoverage` com a politica H2): so VERSION +
 * VSI_LIST, 7 dias, pin aceito, S6750 R024. Falha fechada se o host nao for elegivel pelas mesmas portas.
 */
export function renderH2ExplicitProfile(inv: H2Inventory, validFrom: string, hostId: string = H2_HOST_ID): VsiMcpAccessProfile {
  const policy = buildH2Policy({ validFrom, hostId });
  const now = Date.parse(policy.validFrom) + 60_000;
  const host = {
    id: hostId, name: inv.name, vendor: 'Huawei', model: null, deviceType: 'core', sshEnabled: true, bgpMonitoringEnabled: false, detectedHostname: inv.sysName,
    sourceHealth: { SSH: { state: 'CONNECTED', lastSuccess: new Date(now - 60_000).toISOString(), lastFailure: null, lastErrorSafe: null } },
    ssh: { host: inv.endpoint, port: inv.port, username: inv.username, contextCommand: null, credentialConfigured: true },
  } as unknown as HostRecord;
  const a = assessCoverage(host, { platform: { sysName: inv.sysName, sysDescr: inv.sysDescr }, vsiSupported: true, autoMitigation: false }, { policy, denied: new Set([F1A_HOST_ID]), explicitProfiles: [], now });
  if (a.status !== 'ELIGIBLE' || !a.profile) throw new Error(`H2_HOST_NAO_ELEGIVEL: ${a.reason}`);
  return a.profile;
}

if (process.argv[1] && /h2-policy\.(ts|cjs|mjs)$/.test(process.argv[1])) {
  const a = process.argv.slice(2);
  const arg = (n: string) => a[a.indexOf(n) + 1];
  if (a.indexOf('--valid-from') < 0) throw new Error('--valid-from <ISO UTC> obrigatorio');
  const json = JSON.stringify(
    a.indexOf('--explicit-profile') >= 0
      ? renderH2ExplicitProfile(JSON.parse(readFileSync(arg('--explicit-profile')!, 'utf8')) as H2Inventory, arg('--valid-from')!)
      : buildH2Policy({ validFrom: arg('--valid-from')! }),
    null,
    1,
  );
  if (a.indexOf('--out') >= 0) writeFileSync(arg('--out')!, json, { mode: 0o600 });
  else console.log(json);
}
