import type { HostRecord } from '@gmj/shared';
import {
  baselineRecordId,
  baselineReleaseMarker,
  baselineRemovalIntent,
  captureMitigationBaseline,
  isBaselineRecordComplete,
  retainedBaseline,
  type MitigationBaselineRecord,
  type MitigationBaselineScope,
  type MitigationBaselineStore,
} from './mitigation-baseline-record';
import {
  deriveMitigationNode2Contract,
  type MitigationNode2Contract,
} from './mitigation-node2-contract';
import type { MitigationPhysicalVerification } from './mitigation-physical-verification';

/**
 * Helpers compartilhados pelos testes de mitigação.
 *
 * Existem porque a release ativa exige três coisas que os fixtures antigos não
 * tinham: plataforma identificada (gate fail-closed do SSH), node 2 derivado de
 * um contrato válido e baseline DURÁVEL antes da primeira escrita. Nada aqui é
 * usado em produção — o arquivo não é `.test.ts`, mas também não é importado
 * pelo código de runtime.
 */

/** Host Huawei VRP válido para o gate de plataforma. */
export function huaweiDevice(overrides: Partial<HostRecord> = {}): HostRecord {
  return {
    id: 'host-f1a',
    hostname: 'BHE-VTA-F1A-BGP-01',
    displayName: 'BHE-VTA-F1A-BGP-01',
    name: 'BHE-VTA-F1A-BGP-01',
    vendor: 'Huawei',
    model: 'NE40E-X8A',
    deviceType: 'router',
    sshEnabled: true,
    ssh: { host: '10.200.1.1', port: 22, username: 'netvision' },
    ...overrides,
  } as unknown as HostRecord;
}

/**
 * Policy REAL de cliente para o nome informado: node 11 é o ÚNICO node permit
 * permanente (é dele que o contrato do node 2 é derivado) e o node 50 é um deny.
 */
export function clientPolicyText(policyName = 'PL-HORIZONTES_IPv4-IN'): string {
  return [
    `route-policy ${policyName} permit node 11`,
    ' if-match ip-prefix PREFIX-HORIZONTES-IPV4',
    ' apply local-preference 500',
    ' apply extcommunity rt 268568:140 additive',
    `route-policy ${policyName} deny node 50`,
  ].join('\n');
}

export const CLIENT_ROUTE_POLICY = clientPolicyText();

/** Prefix-lists da configuração do motor. */
export const CLIENT_IP_PREFIX = [
  'ip ip-prefix BOGONS index 10 permit 10.0.0.0 8',
  'ip ip-prefix PREFIX8to24 index 10 permit 10.200.200.0 24',
  'ip ip-prefix PREFIX-HORIZONTES-IPV4 index 10 permit 200.150.1.0 24',
].join('\n');

/**
 * Export do peer de mitigação: a rota com a RT 660 é anunciada por um node de
 * condição ÚNICA (`if-match extcommunity-filter MITIGACAO`). É o que o
 * `checkMitigationExport` precisa provar para liberar o ACTIVATE.
 */
export const MITIGATION_EXPORT_POLICY = [
  'route-policy PL-MITIGACAO-OUT permit node 10',
  ' if-match extcommunity-filter MITIGACAO',
].join('\n');

/** `display current-configuration configuration bgp` com o peer de mitigação. */
export const CLIENT_BGP_CONFIGURATION = [
  'bgp 268568',
  ' ipv4-family unicast',
  '  peer 10.200.200.10 as-number 6939',
  '  peer 10.200.200.10 route-policy PL-MITIGACAO-OUT export',
].join('\n');

/** `display ip extcommunity-filter` (filtro nomeado que permite a RT 660). */
export const CLIENT_EXTCOMMUNITY_FILTERS = [
  'Named Extended Community basic filter: MITIGACAO',
  ' index: 10 permit rt: 268568:660',
].join('\n');

/** Route-policies do equipamento: a do cliente + a de export da mitigação. */
export const CLIENT_ROUTE_POLICY_FULL = [CLIENT_ROUTE_POLICY, MITIGATION_EXPORT_POLICY].join('\n');

/**
 * Contrato do node 2 derivado do texto real (mesma função de produção). Falha
 * o teste na hora se a policy deixar de ser elegível — nunca devolve um contrato
 * inventado.
 */
export function clientContract(
  policyName = 'PL-HORIZONTES_IPv4-IN',
  text = clientPolicyText(policyName),
): MitigationNode2Contract {
  const derivation = deriveMitigationNode2Contract(text, policyName);
  if (!derivation.eligible) {
    throw new Error(`fixture de contrato inelegivel: ${derivation.reasons.join(' | ')}`);
  }
  return derivation.contract;
}

/**
 * Resultado da verificação física de um fake COM estado: PASS apenas quando a
 * escrita realmente foi aplicada; INCONCLUSIVE fora disso — nunca PASS sem
 * escrita, exatamente como o executor real.
 */
export function fakePhysicalVerification(
  applied: boolean,
  peers: {
    customerPeers?: readonly string[];
    mitigationPeer?: string | null;
    eligiblePrefixes?: readonly string[];
  } = {},
): MitigationPhysicalVerification {
  if (!applied) {
    return {
      outcome: 'INCONCLUSIVE',
      summary: 'fake de leitura: nenhuma escrita aplicada no equipamento',
      checks: [],
      attempts: 0,
      elapsedMs: 0,
      mitigationPeer: null,
      eligiblePrefixes: [],
      customerPeers: [...(peers.customerPeers ?? [])],
    };
  }
  return {
    outcome: 'PASS',
    summary: 'fake: node 2 aplicado e anuncio visivel no peer de mitigacao',
    checks: [
      {
        id: 'export-shadow',
        outcome: 'PASS',
        detail: 'anuncio presente apenas pelo node 2 (sem sombra)',
      },
    ],
    attempts: 1,
    elapsedMs: 0,
    mitigationPeer: peers.mitigationPeer ?? null,
    eligiblePrefixes: [...(peers.eligiblePrefixes ?? [])],
    customerPeers: [...(peers.customerPeers ?? [])],
  };
}

/**
 * Store em memória marcado como DURÁVEL.
 *
 * A escrita real no Huawei recusa `durable: false`, então os testes que
 * exercitam ACTIVATE precisam deste substituto. A semântica é a do store de
 * memória de produção: CAS na gravação, intenção de remoção e marcador RELEASED.
 */
export class DurableMemoryBaselineStore implements MitigationBaselineStore {
  readonly durable = true;
  private readonly records = new Map<string, unknown>();

  async save(record: MitigationBaselineRecord): Promise<void> {
    if (
      (this.records.get(baselineRecordId(record)) as { version?: number } | undefined)?.version === 2
    ) {
      throw Error('MITIGATION_BASELINE_REMOVAL_PENDING');
    }
    this.records.set(baselineRecordId(record), structuredClone(record));
  }

  async load(scope: MitigationBaselineScope): Promise<MitigationBaselineRecord | null> {
    const found = this.records.get(baselineRecordId(scope));
    return isBaselineRecordComplete(found as MitigationBaselineRecord)
      ? structuredClone(found as MitigationBaselineRecord)
      : null;
  }

  async beginRemoval(scope: MitigationBaselineScope, requestId?: string): Promise<void> {
    const key = baselineRecordId(scope);
    this.records.set(key, baselineRemovalIntent(scope, this.records.get(key), requestId));
  }

  async release(scope: MitigationBaselineScope): Promise<void> {
    const key = baselineRecordId(scope);
    this.records.set(
      key,
      baselineReleaseMarker(scope, retainedBaseline(this.records.get(key)) ?? undefined),
    );
  }
}

/**
 * Semeia o registro que o ACTIVATE teria gravado, para os cenários de REMOVE.
 * O registro é derivado do MESMO texto de baseline usado no teste — o REMOVE
 * real recusa operar sem ele (`MITIGATION_BASELINE_RECORD_MISSING`).
 */
export async function seedBaseline(
  store: MitigationBaselineStore,
  input: {
    deviceId: string;
    policyName?: string;
    readBack?: string;
    bogonNode?: number;
    mitigationNode?: number;
  },
): Promise<MitigationBaselineRecord> {
  const record = captureMitigationBaseline({
    deviceId: input.deviceId,
    policyName: input.policyName ?? 'PL-HORIZONTES_IPv4-IN',
    readBack: input.readBack ?? CLIENT_ROUTE_POLICY,
    bogonNode: input.bogonNode ?? 1,
    mitigationNode: input.mitigationNode ?? 2,
  });
  if (!record) throw new Error('fixture: baseline nao pode ser capturado do read-back');
  await store.save(record);
  return record;
}
