import { afterEach, describe, it, expect, vi } from 'vitest';

// Gate default=false: este arquivo exercita o caminho HABILITADO (identidade/autorizacao).
process.env.VSI_DIAGNOSTIC_ENABLED = 'true';
import { mkdtempSync, readFileSync, readdirSync } from 'node:fs';
import { createHash } from 'node:crypto';
import Fastify from 'fastify';
import {
  summarizeMpls,
  type HostRecord,
  type MplsVsi,
  type AuthUser,
  type MplsHostOverview,
} from '@gmj/shared';
import { VsiDiagnosticService, VsiDiagnosticError } from './vsi-diagnostic-service';
import {
  InventoryVsiDiagnosticRunner,
  VsiProbeNotAuthorizedError,
  approvedProbePairs,
  parseVsiAccessProfile,
  type ObservationSink,
} from './vsi-diagnostic-ssh';
import { VsiDiagnosticApprovalStore } from './vsi-diagnostic-approval';
import { vsiCommand, type VsiOperation } from './vsi-diagnostic-policy';
import { resolveMplsLoopback, parseVsiFacts, parsePing } from './vsi-diagnostic-parser';
import { registerVsiDiagnosticRoutes } from '../../vsi-diagnostic-routes';
const actor = { id: 'offline-operator', username: 'offline-operator', role: 'OPERATOR' as const };
const close: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const c of close.splice(0).reverse()) await c();
  vi.useRealTimers();
});
function fixture(
  options: {
    localFail?: boolean;
    remoteFail?: boolean;
    peerMismatch?: boolean;
    acDown?: boolean;
    pwDown?: boolean;
    leftReceived?: number;
    rightReceived?: number;
    differentAddresses?: boolean;
    unknownAcFormat?: boolean;
    unknownPwState?: boolean;
    remotePwMissing?: boolean;
    remoteLabelMismatch?: boolean;
    remoteCliErrorAt?: string;
    /** Equipamentos excluidos do diagnostico (ex.: F1A). */
    denied?: string[];
    /** Nenhum PW indexado no PE local (ex.: S6750 sem PW por SNMP). */
    noIndexedPw?: boolean;
    /** O PE local observa um 2o peer ao vivo. */
    secondLivePeer?: string;
    /** A validacao do PE remoto e negada (sem perfil de diagnostico). */
    remoteNotAuthorized?: boolean;
    /** Sem peer PW ao vivo no PE local. */
    noLivePeer?: boolean;
    /** Habilita a coleta MAC (collectMac) com saída/erro por PE. `sendFirst`: o comando MAC chega a ser enviado antes do erro. */
    mac?: Partial<Record<'A' | 'B', { stdout?: string; error?: string; sendFirst?: boolean }>>;
    /** Ping que falha NO PE (comando enviado e depois erro). */
    pingFail?: Partial<Record<'A' | 'B', string>>;
    /** Ping RECUSADO pelo perfil de acesso (nada enviado): par aprovado diferente do solicitado. */
    pingRefused?: Partial<Record<'A' | 'B', { reason: 'PAIR_NOT_APPROVED' | 'PROFILE_CONTEXT_NOT_GLOBAL' | 'PROMPT_MISMATCH'; approved: { source: string; destination: string }[] }>>;
    /** Avanca o relogio (somente Date; exige vi.useFakeTimers({toFake:['Date']})) apos a coleta do PE remoto. */
    advanceMsAfterCollect?: number;
  } = {},
) {
  const a = {
    id: 'A',
    name: 'BHE-VTA-6730-MPLS-01',
    ip: '10.100.101.0',
    managementIp: '10.100.101.0',
    vendor: 'Huawei',
    interfaces: [],
    sshEnabled: true,
    ssh: { host: '10.100.101.0', port: 2222, username: 'reader', credentialConfigured: true },
  } as unknown as HostRecord;
  const b = {
    ...a,
    id: 'B',
    name: 'BHE-VTA-S6750-MPLS-01',
    ip: '10.100.101.255',
    managementIp: '10.100.101.255',
    ssh: { ...a.ssh!, host: '10.100.101.255' },
  };
  if (options.differentAddresses) {
    a.ip = a.managementIp = '192.0.2.1';
    b.ip = b.managementIp = '192.0.2.2';
  }
  const make = (h: HostRecord, other: HostRecord) =>
    ({
      id: h.id + '-vsi',
      hostId: h.id,
      name: '1041-IX-BH-V4',
      rd: '268568:51041',
      signalingType: 'BGP',
      status: 'UP',
      source: 'SNMP',
      lastSeenAt: new Date().toISOString(),
      acs: [{ interfaceName: 'Vlanif900' }],
      pws: [
        {
          hostId: h.id,
          mplsVsiId: h.id + '-vsi',
          vsiName: '1041-IX-BH-V4',
          remoteIp: other.ip,
          remoteHostId: other.id,
          pwId: 25,
          source: 'SNMP',
          lastSeenAt: new Date().toISOString(),
        },
      ],
    }) as unknown as MplsVsi;
  const av = make(a, b),
    bv = make(b, a);
  const reciprocalPw = bv.pws[0]!;
  bv.pws = []; // Remote SNMP misses PW; only live reciprocity proves it.
  if (options.noIndexedPw) av.pws = [];
  const hosts = {
    getHost: vi.fn(async (id: string) => [a, b].find((h) => h.id === id) ?? null),
    listHosts: async () => [a, b],
    getInterfaceHistory: async () => [],
  };
  const overview = (v: MplsVsi, pw: boolean): MplsHostOverview => ({
    supported: true,
    discoveryState: 'FOUND_UP',
    capabilities: { vsi: true, ac: true, pw },
    source: 'SNMP',
    sources: ['SNMP'],
    ldpPeers: [],
    l2vcCircuits: [],
    conflicts: [],
    lastPollingAt: new Date().toISOString(),
    lastSuccessAt: new Date().toISOString(),
    lastErrorSafe: null,
    summary: summarizeMpls([v]),
    vsis: [v],
  });
  const overviews = { A: overview(av, true), B: overview(bv, false) };
  const mpls = {
    listVsis: async (id: string) => (id === a.id ? [av] : [bv]),
    getHostOverview: vi.fn(async (id: string) => overviews[id as 'A' | 'B']),
  };
  const audit: Array<{ host: string; command: string }> = [];
  const wire = (h: HostRecord, command: string, fn: (c: string) => void) => {
    fn(command);
    audit.push({ host: h.id, command });
  };
  const rewrite = (s: string) =>
    options.differentAddresses
      ? s.replaceAll('10.100.101.255', '192.0.2.2').replaceAll('10.100.101.0', '192.0.2.1')
      : s;
  const file = (d: 'LOCAL' | 'REMOTE', kind: string) => {
    const folder = d === 'LOCAL' ? 'bhe-vta-local-full-20261022/' : 'bhe-vta-remote-20261022/';
    return rewrite(
      readFileSync(
        new URL(
          './__fixtures__/' +
            folder +
            (d === 'REMOTE' ? 'r4-retest-' : '') +
            kind +
            '.sanitized.txt',
          import.meta.url,
        ),
        'utf8',
      ),
    );
  };
  const collectEndpoint = vi.fn(
    async (
      h: HostRecord,
      _name: string,
      signal: AbortSignal,
      fn: (c: string) => void,
      sink: ObservationSink,
    ) => {
      const d = h.id === a.id ? 'LOCAL' : 'REMOTE';
      if ((d === 'LOCAL' && options.localFail) || (d === 'REMOTE' && options.remoteFail))
        throw new Error('SSH_DIAGNOSTIC_TIMEOUT');
      const captures: Record<
        string,
        { command: string; stdout: string; complete: boolean; completedAt: string }
      > = {};
      for (const [kind, command] of [
        ['preparation', 'screen-length 0 temporary'],
        ['version', 'display version'],
        ['ldp', 'display mpls ldp'],
        ['brief', 'display ip interface brief'],
        ['vsi', 'display vsi name 1041-IX-BH-V4 verbose'],
        ['interface', 'display interface Vlanif1041'],
      ]) {
        signal.throwIfAborted();
        wire(h, command!, fn);
        // The real client aborts the session on a CLI `Error:` line before emitting it.
        if (d === 'REMOTE' && options.remoteCliErrorAt === kind)
          throw new Error('SSH_DIAGNOSTIC_INTERACTION_OR_ERROR');
        let stdout = file(d, kind!);
        if (d === 'REMOTE' && options.peerMismatch && kind === 'vsi')
          stdout = stdout.replace(/(Peer Ip Address\s*:\s*)[\d.]+/, '${1}192.0.2.99');
        if (d === 'LOCAL' && kind === 'vsi' && options.secondLivePeer)
          stdout = stdout.replace(
            /(\n<[^>\n]+>\s*)$/,
            `\n   *Peer Ip Address        : ${options.secondLivePeer}\n    PW State               : up\n    Local VC Label         : 40944\n    Remote VC Label        : 1016585\n$1`,
          );
        if (d === 'LOCAL' && kind === 'vsi' && options.noLivePeer)
          stdout =
            stdout.slice(0, stdout.indexOf('**PW Information:')) +
            `**PW Information:\n<${h.name}>\n`;
        if (options.acDown && d === 'LOCAL' && kind === 'interface')
          stdout = stdout.replace('UP', 'DOWN');
        if (options.pwDown && d === 'REMOTE' && kind === 'vsi')
          stdout = stdout.replace(/(PW State\s*:\s*)up/i, '$1down');
        if (options.unknownAcFormat && kind === 'interface')
          stdout = stdout.replace('current state', 'unexpected state');
        if (options.unknownPwState && kind === 'vsi')
          stdout = stdout.replace(/(PW State\s*:\s*)up/i, '$1unknown');
        if (options.remotePwMissing && d === 'REMOTE' && kind === 'vsi')
          stdout =
            stdout.slice(0, stdout.indexOf('**PW Information:')) +
            `**PW Information:\n<${h.name}>\n`;
        if (options.remoteLabelMismatch && d === 'REMOTE' && kind === 'vsi')
          stdout = stdout.replace(
            /(Local VC Label\s*:\s*)\d+/,
            (_match, prefix: string) => prefix + '999999',
          );
        const item = {
          command: command!,
          stdout,
          complete: true,
          completedAt: new Date().toISOString(),
          durationMs: 1,
          sha256: createHash('sha256').update(stdout).digest('hex'),
        };
        sink(item);
        const key = kind === 'interface' ? 'ac' : kind;
        if (['ldp', 'brief', 'vsi', 'ac'].includes(key!)) captures[key!] = item;
      }
      if (d === 'REMOTE' && options.advanceMsAfterCollect) vi.setSystemTime(Date.now() + options.advanceMsAfterCollect);
      return {
        captures,
        prompt: `<${h.name}>`,
        platform: d === 'LOCAL' ? ('VRP_V200' as const) : ('YUNSHAN_V600' as const),
      };
    },
  );
  const run = vi.fn(
    async (h: HostRecord, op: VsiOperation, signal: AbortSignal, fn: (c: string) => void) => {
      signal.throwIfAborted();
      expect(op.kind).toBe('PING');
      const refused = options.pingRefused?.[h.id as 'A' | 'B'];
      if (refused && op.kind === 'PING')
        throw new VsiProbeNotAuthorizedError(refused.reason, { source: op.source, destination: op.destination }, refused.approved);
      wire(h, vsiCommand(op), fn);
      const failure = options.pingFail?.[h.id as 'A' | 'B'];
      if (failure) throw new Error(failure);
      const local = h.id === a.id;
      let output = rewrite(
        readFileSync(
          new URL(
            './__fixtures__/bhe-vta-probes-20261022/' +
              (local ? 'local' : 'remote') +
              '-ping.sanitized.txt',
            import.meta.url,
          ),
          'utf8',
        ),
      );
      const received = (local ? options.leftReceived : options.rightReceived) ?? 3;
      let seq = 0;
      output = output
        .replace(/^.*Reply from .*\n/gm, (s) => (++seq <= received ? s : ''))
        .replace('3 packet(s) received', `${received} packet(s) received`)
        .replace('0.00% packet loss', `${((100 * (3 - received)) / 3).toFixed(2)}% packet loss`);
      if (!received) output = output.replace(/^.*round-trip min\/avg\/max.*\n/gm, '');
      return output;
    },
  );
  const macCommand = 'display mac-address vsi 1041-IX-BH-V4';
  const collectMac = vi.fn(
    async (
      h: HostRecord,
      _name: string,
      signal: AbortSignal,
      fn: (c: string) => void,
      sink: ObservationSink,
      _timeoutMs: number,
    ) => {
      signal.throwIfAborted();
      const spec = options.mac?.[h.id as 'A' | 'B'];
      if (spec?.error && !spec.sendFirst) throw new Error(spec.error);
      wire(h, 'screen-length 0 temporary', fn);
      sink({ command: 'screen-length 0 temporary', stdout: '', complete: true, completedAt: new Date().toISOString(), durationMs: 1, sha256: createHash('sha256').update('').digest('hex') });
      wire(h, macCommand, fn);
      if (spec?.error) throw new Error(spec.error);
      const stdout = spec?.stdout ?? '';
      sink({ command: macCommand, stdout, complete: true, completedAt: new Date().toISOString(), durationMs: 1, sha256: createHash('sha256').update(stdout).digest('hex') });
    },
  );
  const beforeStart = vi.fn();
  const validate = vi.fn(async (h: HostRecord) => {
    if (options.remoteNotAuthorized && h.id === 'B') throw new Error('SSH_DIAGNOSTIC_NOT_AUTHORIZED');
  });
  const service = new VsiDiagnosticService(
    hosts,
    mpls,
    { run, collectEndpoint, validate, ...(options.mac ? { collectMac } : {}) },
    () => {},
    beforeStart,
    (id) => (options.denied ?? []).includes(id),
  );
  close.push(() => service.close());
  return {
    service,
    hosts,
    mpls,
    overviews,
    reciprocalPw,
    a,
    b,
    av,
    bv,
    run,
    collectEndpoint,
    collectMac,
    audit,
    beforeStart,
    validate,
  };
}
async function finish(f: ReturnType<typeof fixture>) {
  const job = await f.service.start(f.a.id, f.av.id, actor);
  for (let n = 0; n < 300; n++) {
    const r = f.service.get(job.diagnosticId, f.a.id, f.av.id);
    if (r.completedAt) return r;
    await new Promise((r) => setTimeout(r, 1));
  }
  throw new Error('Offline job did not finish');
}
describe('native fresh VSI orchestration from real homologated captures, offline transport', () => {
  it('prechecks both indexed hosts before any authenticated CLI; mismatch fails closed', async () => {
    const f = fixture();
    f.validate.mockImplementation(async () => {
      throw new Error('INVENTORY_CHANGED');
    });
    const result = await finish(f);
    expect(result.overallStatus).toBe('INSUFFICIENT_DATA');
    expect(f.collectEndpoint).not.toHaveBeenCalled();
    expect(f.run).not.toHaveBeenCalled();
  });
  it('cancel during the read-only precheck never starts SSH', async () => {
    const f = fixture();
    const job = await f.service.start(f.a.id, f.av.id, actor);
    f.service.cancel(job.diagnosticId, f.a.id, f.av.id, actor);
    await new Promise((r) => setTimeout(r, 2));
    expect(f.service.get(job.diagnosticId, f.a.id, f.av.id).state).toBe('CANCELLED');
    expect(f.collectEndpoint).not.toHaveBeenCalled();
  });
  it('collects both PEs before any probe; all live evidence belongs to this run', async () => {
    const f = fixture(),
      r = await finish(f);
    expect(r.overallStatus).toBe('OK');
    expect(r.underlayClassification).toBe('UNDERLAY_REACHABLE');
    expect(r.progress?.some((p) => p.stage.includes('Correlacionando'))).toBe(true);
    expect(r.progress?.at(-1)?.stage).toBe('Concluído');
    expect(r.summary).toBe(
      'Nenhuma falha foi identificada no underlay entre os PEs, no pseudowire ou nos attachment circuits avaliados. O PE remoto não expõe evidência PW pela fonte SNMP utilizada.',
    );
    expect(f.audit).toHaveLength(14);
    expect(f.audit.slice(0, 12).every((a) => !a.command.startsWith('ping'))).toBe(true);
    expect(f.audit.slice(12).map((a) => a.command)).toEqual([
      'ping -a 10.100.101.0 -c 3 10.100.101.255',
      'ping -a 10.100.101.255 -c 3 10.100.101.0',
    ]);
    expect(r.probes).toHaveLength(2);
    expect(
      r.evidence
        .filter((e) => e.source === 'LIVE_SSH')
        .every(
          (e) =>
            e.complete &&
            e.diagnosticId === r.diagnosticId &&
            Date.parse(e.observedAt!) >= Date.parse(r.startedAt),
        ),
    ).toBe(true);
    expect(
      f.audit.some((a) => a.command.includes('Vlanif900') || a.command.startsWith('tracert')),
    ).toBe(false);
    expect(r.remotes[0]?.vsiId).toBe(f.bv.id);
    expect(r.warnings.join(' ')).not.toContain('anteriores não comprovam');
  });
  it('takes probe IPs from current loopbacks, not hardcoded product targets', async () => {
    const f = fixture({ differentAddresses: true }),
      r = await finish(f);
    expect(r.overallStatus).toBe('OK');
    expect(r.probes[0]).toMatchObject({ source: '192.0.2.1', destination: '192.0.2.2' });
    expect(
      f.audit
        .filter((a) => a.command.startsWith('ping'))
        .every((a) => !a.command.includes('10.100.101.')),
    ).toBe(true);
  });
  it.each(['localFail', 'remoteFail'] as const)(
    'continues independent collection on %s, preserving partial results and blocking probes',
    async (k) => {
      const f = fixture({ [k]: true }),
        r = await finish(f);
      expect(r.overallStatus).toBe('INSUFFICIENT_DATA');
      expect(f.collectEndpoint).toHaveBeenCalledTimes(2);
      expect(r.evidence.some((e) => e.source === 'LIVE_SSH')).toBe(true);
      expect(f.run).not.toHaveBeenCalled();
    },
  );
  it('blocks probes for live peer mismatch even when persisted index looks healthy', async () => {
    const f = fixture({ peerMismatch: true }),
      r = await finish(f);
    expect(r.overallStatus).toBe('INSUFFICIENT_DATA');
    expect(f.run).not.toHaveBeenCalled();
  });
  it.each(['acDown', 'pwDown'] as const)(
    'keeps confirmed %s visible despite successful IP probes',
    async (k) => {
      const r = await finish(fixture({ [k]: true }));
      expect(r.overallStatus).toBe('FAILED');
      expect(
        r.checks.some(
          (c) => c.category === (k === 'acDown' ? 'AC' : 'PW') && c.status === 'FAILED',
        ),
      ).toBe(true);
      expect(r.summary).not.toContain('Nenhuma falha');
    },
  );
  it.each([
    [3, 0, 'ASYMMETRIC_REACHABILITY'],
    [0, 3, 'ASYMMETRIC_REACHABILITY'],
    [2, 3, 'DEGRADED_REACHABILITY'],
    [0, 0, 'UNDERLAY_UNREACHABLE'],
  ] as const)('received %i/%i yields %s with trace fail-closed', async (l, r, state) => {
    const f = fixture({ leftReceived: l, rightReceived: r }),
      result = await finish(f);
    expect(result.underlayClassification).toBe(state);
    expect(f.audit.some((a) => a.command.startsWith('tracert'))).toBe(false);
    expect(
      result.probes.every(
        (p) => p.tracerouteNotExecutedReason === 'NOT_HOMOLOGATED' && p.hops.length === 0,
      ),
    ).toBe(true);
  });
  it('does not classify a ping timeout as packet loss or simulate success', async () => {
    const f = fixture();
    f.run.mockRejectedValue(new Error('SSH_DIAGNOSTIC_TIMEOUT'));
    const r = await finish(f);
    expect(r.underlayClassification).toBe('INCONCLUSIVE');
    expect(r.probes.every((p) => p.lossPercent === null)).toBe(true);
    expect(r.evidence.filter((e) => e.errorCode === 'SSH_DIAGNOSTIC_TIMEOUT')).toHaveLength(2);
  });
  it('does not accept historical evidence silently inserted by a runner', async () => {
    const f = fixture(),
      original = f.collectEndpoint.getMockImplementation()!;
    f.collectEndpoint.mockImplementation(async (...args) => {
      const data = await original(...args);
      data.captures.ldp!.completedAt = '2026-01-01T00:00:00Z';
      return data;
    });
    const r = await finish(f);
    expect(r.overallStatus).toBe('INSUFFICIENT_DATA');
    expect(r.summary).not.toContain('Nenhuma falha');
    expect(f.run).not.toHaveBeenCalled();
  });
  it.each(['unknownAcFormat', 'unknownPwState'] as const)(
    'blocks all probes if current %s is unrecognized',
    async (key) => {
      const f = fixture({ [key]: true });
      const r = await finish(f);
      expect(r.overallStatus).toBe('INSUFFICIENT_DATA');
      expect(f.run).not.toHaveBeenCalled();
    },
  );
  it('reserves requests and rejects duplicate concurrent starts', async () => {
    const f = fixture();
    const results = await Promise.allSettled([
      f.service.start(f.a.id, f.av.id, actor),
      f.service.start(f.a.id, f.av.id, actor),
    ]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
  });
  it('cancel stops between stages and never starts a later SSH operation', async () => {
    const f = fixture();
    f.collectEndpoint.mockImplementation(
      async (_h, _n, signal) =>
        new Promise((_resolve, reject) => {
          signal.addEventListener('abort', () => reject(new Error('SSH_DIAGNOSTIC_CANCELLED')), {
            once: true,
          });
        }),
    );
    const job = await f.service.start(f.a.id, f.av.id, actor);
    for (let i = 0; i < 20 && f.collectEndpoint.mock.calls.length === 0; i++)
      await new Promise((r) => setTimeout(r, 1));
    f.service.cancel(job.diagnosticId, f.a.id, f.av.id, actor);
    await new Promise((r) => setTimeout(r, 2));
    expect(f.service.get(job.diagnosticId, f.a.id, f.av.id).state).toBe('CANCELLED');
    expect(f.collectEndpoint).toHaveBeenCalledTimes(1);
    expect(f.run).not.toHaveBeenCalled();
  });
  it('global timeout preserves collected evidence and terminates a stalled next stage', async () => {
    vi.useFakeTimers();
    const f = fixture(),
      original = f.collectEndpoint.getMockImplementation()!;
    f.collectEndpoint.mockImplementation(async (...args) =>
      args[0].id === 'A' ? original(...args) : new Promise(() => {}),
    );
    const job = await f.service.start(f.a.id, f.av.id, actor);
    await vi.advanceTimersByTimeAsync(90001);
    const r = f.service.get(job.diagnosticId, f.a.id, f.av.id);
    expect(r.state).toBe('TIMED_OUT');
    expect(r.evidence.some((e) => e.source === 'LIVE_SSH')).toBe(true);
    expect(f.run).not.toHaveBeenCalled();
  });
  it('requires explicit arming before starting any device operation', async () => {
    const f = fixture();
    f.beforeStart.mockImplementation(() => {
      throw new VsiDiagnosticError('ACTIVE_APPROVAL_REQUIRED', 423);
    });
    await expect(f.service.start(f.a.id, f.av.id, actor)).rejects.toMatchObject({
      statusCode: 423,
    });
    expect(f.collectEndpoint).not.toHaveBeenCalled();
  });
});
describe('capability-aware native VSI inventory precheck with an offline SSH runner', () => {
  it('false/empty remote passes with a warning and live SSH can independently confirm health', async () => {
    const f = fixture(),
      before = structuredClone(f.bv),
      result = await finish(f);
    expect(result.overallStatus).toBe('OK');
    expect(f.collectEndpoint).toHaveBeenCalledTimes(2);
    expect(result.warnings.some((w) => w.startsWith('REMOTE_PW_SNMP_UNAVAILABLE:'))).toBe(true);
    expect(
      result.evidence.some(
        (e) =>
          e.hostId === f.b.id &&
          e.source === 'PERSISTED_SNMP' &&
          e.output.includes('PW_EVIDENCE_UNAVAILABLE_VIA_SNMP'),
      ),
    ).toBe(true);
    expect(result.remotes[0]!.observedVsi!.peers[0]).toMatchObject({
      inboundLabel: 1016584,
      outboundLabel: 40943,
    });
    expect(f.bv).toEqual(before);
    expect(f.overviews.B.capabilities.pw).toBe(false);
    expect(result.summary).toContain('fonte SNMP utilizada');
  });
  it('true/empty remote blocks before any SSH', async () => {
    const f = fixture();
    f.overviews.B.capabilities.pw = true;
    const result = await finish(f);
    expect(result.checks.some((c) => c.message.includes('PERSISTED_PW_CARDINALITY_MISMATCH'))).toBe(
      true,
    );
    expect(f.collectEndpoint).not.toHaveBeenCalled();
    expect(f.run).not.toHaveBeenCalled();
  });
  it.each([null, undefined])('unknown %s remote capability blocks before any SSH', async (pw) => {
    const f = fixture();
    (f.overviews.B.capabilities as { pw: unknown }).pw = pw;
    const result = await finish(f);
    expect(result.overallStatus).toBe('INSUFFICIENT_DATA');
    expect(result.checks.some((c) => c.message.includes('PW_SNMP_CAPABILITY_UNKNOWN'))).toBe(true);
    expect(f.collectEndpoint).not.toHaveBeenCalled();
  });
  it('false with missing remote VSI blocks before any SSH', async () => {
    const f = fixture();
    f.overviews.B.vsis = [];
    const result = await finish(f);
    expect(result.overallStatus).toBe('INSUFFICIENT_DATA');
    expect(f.collectEndpoint).not.toHaveBeenCalled();
  });
  it.each(['stale', 'error', 'unfinished'] as const)(
    'false with %s collection blocks before any SSH',
    async (kind) => {
      const f = fixture();
      if (kind === 'stale') f.bv.lastSeenAt = '2026-01-01T00:00:00Z';
      if (kind === 'error') f.overviews.B.lastErrorSafe = 'PARTIAL_WALK_TIMEOUT';
      if (kind === 'unfinished') f.overviews.B.lastSuccessAt = '2026-01-01T00:00:00Z';
      const result = await finish(f);
      expect(result.overallStatus).toBe('INSUFFICIENT_DATA');
      expect(f.collectEndpoint).not.toHaveBeenCalled();
      expect(f.run).not.toHaveBeenCalled();
    },
  );
  it('a conflicting remoteHostId does not fall back to peer IP', async () => {
    const f = fixture();
    f.av.pws[0]!.remoteHostId = 'unknown';
    const result = await finish(f);
    expect(result.overallStatus).toBe('INSUFFICIENT_DATA');
    // Descoberta progressiva: so o PE local e lido; o PE remoto conflitante nunca recebe SSH nem probe.
    expect(f.collectEndpoint).toHaveBeenCalledTimes(1);
    expect(f.collectEndpoint.mock.calls[0]![0].id).toBe(f.a.id);
    expect(result.discovery?.outcome).toBe('REMOTE_NOT_IN_INVENTORY');
    expect(f.run).not.toHaveBeenCalled();
  });
  it('a duplicated inventory peer IP blocks despite a populated remoteHostId', async () => {
    const f = fixture();
    f.hosts.listHosts = async () => [f.a, f.b, { ...f.b, id: 'duplicate' }];
    const result = await finish(f);
    expect(result.overallStatus).toBe('INSUFFICIENT_DATA');
    expect(f.collectEndpoint).toHaveBeenCalledTimes(1);
    expect(result.discovery?.outcome).toBe('REMOTE_NOT_IN_INVENTORY');
    expect(result.remotes).toEqual([]);
    expect(f.run).not.toHaveBeenCalled();
  });
  it('live SSH without the expected PW cannot inherit health or labels from the local PE', async () => {
    const f = fixture({ remotePwMissing: true }),
      result = await finish(f);
    expect(result.overallStatus).toBe('INSUFFICIENT_DATA');
    expect(result.remotes[0]!.observedVsi!.peers).toEqual([]);
    expect(f.run).not.toHaveBeenCalled();
    expect(f.bv.pws).toEqual([]);
  });
  it('live contradictory labels remain contradictory when SNMP is unavailable', async () => {
    const f = fixture({ remoteLabelMismatch: true }),
      result = await finish(f);
    expect(result.overallStatus).toBe('INSUFFICIENT_DATA');
    expect(result.remotes[0]!.observedVsi!.peers[0]!.inboundLabel).toBe(999999);
    expect(
      result.evidence.some(
        (e) =>
          e.hostId === f.b.id &&
          e.source === 'LIVE_SSH' &&
          /Local VC Label\s*:\s*999999/.test(e.output),
      ),
    ).toBe(true);
    expect(f.run).not.toHaveBeenCalled();
    expect(f.bv.pws).toEqual([]);
  });
  it('true/consistent reciprocal inventory retains its behavior without an unavailable warning', async () => {
    const f = fixture();
    f.overviews.B.capabilities.pw = true;
    f.bv.pws = [f.reciprocalPw];
    const result = await finish(f);
    expect(result.overallStatus).toBe('OK');
    expect(result.warnings.some((w) => w.includes('PW_SNMP_UNAVAILABLE'))).toBe(false);
    expect(f.audit).toHaveLength(14);
  });
  it('keeps AAA unverified as context, not limitation, and trace not homologated after a successful offline run', async () => {
    const f = fixture(),
      result = await finish(f);
    expect(result.warnings.join(' ')).not.toMatch(/AAA/);
    expect(result.warnings.join(' ')).toContain('Traceroute real desabilitado: NOT_HOMOLOGATED.');
    expect(result.warnings.join(' ')).toContain('Ping IP não comprova caminho físico');
    expect(result.warnings.join(' ')).toContain('F1A, cliente final');
    expect(
      result.executionContext!.endpoints.every((e) => e.devicePrivilegeLevel === 'NOT_VERIFIED'),
    ).toBe(true);
    expect(result.probes.every((p) => p.tracerouteNotExecutedReason === 'NOT_HOMOLOGATED')).toBe(
      true,
    );
    expect(f.audit.some((a) => a.command.startsWith('tracert'))).toBe(false);
  });
});

describe('execution context: NetVision RBAC, SSH service account and device command authorization', () => {
  it('confirms authorization only for the commands executed on each PE of a complete OK run', async () => {
    const f = fixture(),
      result = await finish(f);
    expect(result.overallStatus).toBe('OK');
    expect(result.underlayClassification).toBe('UNDERLAY_REACHABLE');
    expect(result.operator).toEqual(actor);
    expect(result.executionContext).toEqual({
      endpoints: [
        {
          hostId: 'A',
          name: 'BHE-VTA-6730-MPLS-01',
          sshUsername: 'reader',
          commandAuthorization: 'CONFIRMED_FOR_EXECUTED_COMMANDS',
          executedCommands: 7,
          acceptedCommands: 7,
          devicePrivilegeLevel: 'NOT_VERIFIED',
        },
        {
          hostId: 'B',
          name: 'BHE-VTA-S6750-MPLS-01',
          sshUsername: 'reader',
          commandAuthorization: 'CONFIRMED_FOR_EXECUTED_COMMANDS',
          executedCommands: 7,
          acceptedCommands: 7,
          devicePrivilegeLevel: 'NOT_VERIFIED',
        },
      ],
    });
    expect(f.audit).toHaveLength(14);
  });
  it('a CLI-rejected mandatory command is never reported as authorized; partial evidence is kept', async () => {
    const f = fixture({ remoteCliErrorAt: 'vsi' }),
      result = await finish(f);
    expect(result.overallStatus).toBe('INSUFFICIENT_DATA');
    expect(f.run).not.toHaveBeenCalled();
    expect(
      result.checks.some(
        (c) =>
          c.hostId === 'B' &&
          c.status === 'INSUFFICIENT_DATA' &&
          c.message.includes('SSH_DIAGNOSTIC_INTERACTION_OR_ERROR'),
      ),
    ).toBe(true);
    expect(
      result.evidence
        .filter((e) => e.hostId === 'B' && e.source === 'LIVE_SSH')
        .map((e) => e.command),
    ).toEqual([
      'screen-length 0 temporary',
      'display version',
      'display mpls ldp',
      'display ip interface brief',
    ]);
    const [local, remote] = result.executionContext!.endpoints;
    expect(remote).toMatchObject({
      commandAuthorization: 'NOT_CONFIRMED',
      executedCommands: 5,
      acceptedCommands: 4,
      devicePrivilegeLevel: 'NOT_VERIFIED',
    });
    // Local collection succeeded, but its mandatory probe never ran: not confirmed either.
    expect(local).toMatchObject({
      commandAuthorization: 'NOT_CONFIRMED',
      executedCommands: 6,
      acceptedCommands: 6,
    });
  });
  it('a failed probe leaves both PEs not confirmed', async () => {
    const f = fixture();
    f.run.mockRejectedValue(new Error('SSH_DIAGNOSTIC_TIMEOUT'));
    const result = await finish(f);
    expect(result.executionContext!.endpoints.map((e) => e.commandAuthorization)).toEqual([
      'NOT_CONFIRMED',
      'NOT_CONFIRMED',
    ]);
  });
  it('a run blocked before SSH reports no executed command and no service account', async () => {
    const f = fixture();
    f.validate.mockImplementation(async () => {
      throw new Error('INVENTORY_CHANGED');
    });
    const result = await finish(f);
    expect(result.executionContext).toEqual({
      endpoints: [
        {
          hostId: 'A',
          name: 'BHE-VTA-6730-MPLS-01',
          sshUsername: null,
          commandAuthorization: 'NOT_EXECUTED',
          executedCommands: 0,
          acceptedCommands: 0,
          devicePrivilegeLevel: 'NOT_VERIFIED',
        },
      ],
    });
  });
  it('the context never changes the verdict and exposes no credential material', async () => {
    const f = fixture({ acDown: true });
    (f.a.ssh as unknown as Record<string, unknown>).password = 'SEGREDO-NAO-VAZAR';
    const result = await finish(f);
    expect(result.overallStatus).toBe('FAILED');
    const serialized = JSON.stringify(result.executionContext);
    expect(serialized).not.toContain('SEGREDO-NAO-VAZAR');
    expect(serialized).not.toMatch(/password|secret|fingerprint|SHA256:/i);
    for (const e of result.executionContext!.endpoints)
      expect(Object.keys(e).sort()).toEqual([
        'acceptedCommands',
        'commandAuthorization',
        'devicePrivilegeLevel',
        'executedCommands',
        'hostId',
        'name',
        'sshUsername',
      ]);
  });
  it('RBAC is unchanged: ADMIN may start, VIEWER is rejected before any SSH', async () => {
    const f = fixture();
    const admin = { id: 'admin', username: 'admin', role: 'ADMIN' as const };
    await expect(
      f.service.start(f.a.id, f.av.id, { ...admin, role: 'VIEWER' as never }),
    ).rejects.toMatchObject({ statusCode: 403 });
    expect(f.collectEndpoint).not.toHaveBeenCalled();
    const job = await f.service.start(f.a.id, f.av.id, admin);
    expect(job.operator).toEqual(admin);
    expect(f.beforeStart).toHaveBeenCalledTimes(1);
  });
});

describe('closed commands and authenticated native API', () => {
  it.each([
    'A;save',
    'A\nsystem-view',
    'A|display current-configuration',
    'A && reboot',
    'A save',
    '"A"',
  ])('blocks unsafe argument %j', (value) => {
    expect(() => vsiCommand({ kind: 'VSI', argument: value })).toThrow();
    expect(() => vsiCommand({ kind: 'INTERFACE', argument: value })).toThrow();
  });
  it('does not guess LoopBack0, management IP, VC-ID or packet statistics', () => {
    expect(
      resolveMplsLoopback('LSR ID : 192.0.2.1', 'LoopBack7 192.0.2.1/32 up up(s)'),
    ).toMatchObject({ interfaceName: 'LoopBack7' });
    expect(resolveMplsLoopback('LSR ID : 192.0.2.1', 'Vlanif7 192.0.2.1/32 up up')).toBeNull();
    expect(parseVsiFacts('VSI Name : X\nVSI Index : 169', 'X').vsiId).toBeNull();
    expect(parsePing('3 packet(s) transmitted\n0 packet(s) received\n0% packet loss')).toBeNull();
  });
  it('checks validated profile before decryption and always rejects real trace', async () => {
    const f = fixture(),
      decrypt = vi.fn();
    const runner = new InventoryVsiDiagnosticRunner(
      { getHost: f.hosts.getHost, getDecryptedSshCredentials: decrypt },
      async () => [],
    );
    await expect(
      runner.run(f.a, { kind: 'LOOPBACKS' }, new AbortController().signal, () => {}),
    ).rejects.toThrow('VALIDATED_COMMAND_PROFILE_REQUIRED');
    await expect(
      runner.run(
        f.a,
        { kind: 'TRACE', source: '192.0.2.1', destination: '192.0.2.2' },
        new AbortController().signal,
        () => {},
      ),
    ).rejects.toThrow('NOT_HOMOLOGATED');
    expect(decrypt).not.toHaveBeenCalled();
  });
  it('rejects public/readOnly/VIEWER and command strings, accepts authorized identity with typed IDs', async () => {
    const f = fixture(),
      app = Fastify();
    let user: AuthUser | null = null;
    registerVsiDiagnosticRoutes(
      app,
      f.service,
      async () => user,
      new VsiDiagnosticApprovalStore(mkdtempSync(`${process.env.TMPDIR ?? '/tmp'}/vsi-routes-`)),
    );
    app.setErrorHandler((e, _q, r) =>
      r.code(e instanceof VsiDiagnosticError ? e.statusCode : 400).send({ message: 'safe' }),
    );
    close.push(() => app.close());
    const url = `/api/hosts/${f.a.id}/mpls/vsis/${f.av.id}/diagnose`;
    expect(
      (
        await app.inject({
          method: 'POST',
          url,
          payload: {},
          headers: { authorization: 'Bearer PUBLIC' },
        })
      ).statusCode,
    ).toBe(401);
    user = { ...actor, email: 'test@example.invalid', name: 'offline', role: 'VIEWER' };
    expect((await app.inject({ method: 'POST', url, payload: {} })).statusCode).toBe(403);
    user.role = 'OPERATOR';
    for (const payload of [
      { command: 'display version' },
      { source: '192.0.2.1' },
      { readOnly: true },
    ])
      expect((await app.inject({ method: 'POST', url, payload })).statusCode).toBe(400);
    expect(
      (await app.inject({ method: 'POST', url: url + '?publicToken=public', payload: {} }))
        .statusCode,
    ).toBe(400);
    expect(f.collectEndpoint).not.toHaveBeenCalled();
    expect((await app.inject({ method: 'POST', url, payload: {} })).statusCode).toBe(202);
  });
});

describe('progressive discovery: missing PW index is an evidence limitation, never a universal blocker', () => {
  it('no indexed PW anywhere (S6750 case): collects the local PE first, discovers the remote from the LIVE peer and correlates', async () => {
    const f = fixture({ noIndexedPw: true }),
      r = await finish(f);
    expect(f.av.pws).toEqual([]);
    expect(r.discovery).toMatchObject({
      outcome: 'LIVE_REMOTE_DISCOVERED',
      persistedIndex: 'ABSENT',
      selectedHostId: 'B',
    });
    expect(r.discovery!.livePeers).toEqual([
      { address: '10.100.101.255', hostId: 'B', hostName: 'BHE-VTA-S6750-MPLS-01' },
    ]);
    expect(r.warnings.some((w) => w.startsWith('PW_INDEX_ABSENT'))).toBe(true);
    expect(r.warnings.some((w) => w.startsWith('REMOTE_DISCOVERED_LIVE'))).toBe(true);
    // Local lido ANTES do remoto; remoto so depois de comprovado por evidencia real.
    expect(f.collectEndpoint.mock.calls.map((c) => c[0].id)).toEqual(['A', 'B']);
    expect(r.remotes).toHaveLength(1);
    expect(r.remotes[0]!.association).toBe('EXACT_INVENTORY_IP');
    expect(r.overallStatus).toBe('OK');
    expect(r.underlayClassification).toBe('UNDERLAY_REACHABLE');
    expect(r.probes).toHaveLength(2);
  });
  it('the SSH commands are the same read-only set as the indexed path (no extra or configuration command)', async () => {
    const indexed = fixture(),
      discovered = fixture({ noIndexedPw: true });
    await finish(indexed);
    await finish(discovered);
    expect(discovered.audit).toEqual(indexed.audit);
    expect(discovered.audit.every((a) => /^(display|ping|screen-length)\b/.test(a.command))).toBe(
      true,
    );
  });
  it('more than one indexed PW no longer ends the diagnosis: live evidence decides', async () => {
    const f = fixture();
    f.av.pws = [
      f.av.pws[0]!,
      { ...f.av.pws[0]!, remoteIp: '192.0.2.77', remoteHostId: null, pwId: 26 },
    ] as typeof f.av.pws;
    const r = await finish(f);
    expect(r.discovery!.persistedIndex).toBe('AMBIGUOUS');
    expect(f.collectEndpoint).toHaveBeenCalled();
    expect(r.discovery!.outcome).toBe('LIVE_REMOTE_DISCOVERED');
  });
  it('without any peer (live or indexed) it stays local-only and inconclusive; no remote or probe is invented', async () => {
    const f = fixture({ noIndexedPw: true, noLivePeer: true }),
      r = await finish(f);
    expect(r.discovery!.outcome).toBe('NO_PEER_OBSERVED');
    expect(f.collectEndpoint).toHaveBeenCalledTimes(1);
    expect(f.run).not.toHaveBeenCalled();
    expect(r.remotes).toEqual([]);
    expect(r.overallStatus).toBe('INSUFFICIENT_DATA');
    expect(r.summary).toContain('nenhum peer PW');
    expect(r.evidence.some((e) => e.hostId === 'A' && e.command?.startsWith('display vsi'))).toBe(
      true,
    );
  });
  it('two live peers: no automatic choice of a remote PE; local evidence preserved', async () => {
    const f = fixture({ noIndexedPw: true, secondLivePeer: '10.100.101.77' }),
      r = await finish(f);
    expect(r.discovery!.outcome).toBe('MULTIPLE_PEERS');
    expect(r.discovery!.livePeers.map((p) => p.address).sort()).toEqual([
      '10.100.101.255',
      '10.100.101.77',
    ]);
    expect(f.collectEndpoint).toHaveBeenCalledTimes(1);
    expect(r.remotes).toEqual([]);
    expect(f.run).not.toHaveBeenCalled();
    expect(r.overallStatus).toBe('INSUFFICIENT_DATA');
  });
  it('live peer absent from the inventory is not guessed: REMOTE_NOT_IN_INVENTORY, no SSH to anything else', async () => {
    const f = fixture({ noIndexedPw: true });
    f.hosts.listHosts = async () => [f.a];
    const r = await finish(f);
    expect(r.discovery!.outcome).toBe('REMOTE_NOT_IN_INVENTORY');
    expect(r.discovery!.livePeers[0]!.hostId).toBeNull();
    expect(f.collectEndpoint).toHaveBeenCalledTimes(1);
    expect(f.run).not.toHaveBeenCalled();
  });
  it('remote discovered but without diagnostic authorization: nothing is sent to it (no fallback around the policy)', async () => {
    const f = fixture({ noIndexedPw: true, remoteNotAuthorized: true }),
      r = await finish(f);
    expect(r.discovery!.outcome).toBe('REMOTE_NOT_AUTHORIZED');
    expect(r.discovery!.selectedHostId).toBe('B');
    expect(f.collectEndpoint.mock.calls.map((c) => c[0].id)).toEqual(['A']);
    expect(f.run).not.toHaveBeenCalled();
    expect(f.audit.every((a) => a.host === 'A')).toBe(true);
    expect(r.overallStatus).toBe('INSUFFICIENT_DATA');
    expect(r.summary).toContain('não tem autorização');
  });
  it('excluded remote PE (F1A-style) discovered live never receives validation or SSH', async () => {
    const f = fixture({ noIndexedPw: true, denied: ['B'] }),
      r = await finish(f);
    expect(r.discovery!.outcome).toBe('REMOTE_EXCLUDED');
    expect(f.validate.mock.calls.some((c) => (c[0] as HostRecord).id === 'B')).toBe(false);
    expect(f.collectEndpoint.mock.calls.map((c) => c[0].id)).toEqual(['A']);
    expect(f.audit.every((a) => a.host === 'A')).toBe(true);
  });
  it('excluded remote PE that is INDEXED is also stopped before any SSH to either PE', async () => {
    const f = fixture({ denied: ['B'] }),
      r = await finish(f);
    expect(r.discovery!.outcome).toBe('REMOTE_EXCLUDED');
    expect(f.collectEndpoint).not.toHaveBeenCalled();
    expect(f.validate).not.toHaveBeenCalled();
  });
  it('excluded LOCAL PE is refused at start: 403, approval not consumed, nothing queued', async () => {
    const f = fixture({ denied: ['A'] });
    await expect(f.service.start('A', 'A-vsi', actor)).rejects.toMatchObject({ statusCode: 403 });
    expect(f.beforeStart).not.toHaveBeenCalled();
    expect(f.collectEndpoint).not.toHaveBeenCalled();
  });
  it('VSI UP locally with an unconfirmed remote is not reported as a working service', async () => {
    const f = fixture({ noIndexedPw: true, noLivePeer: true }),
      r = await finish(f);
    expect(r.checks.some((c) => c.label === 'VSI atual' && c.status === 'OK')).toBe(true);
    expect(r.overallStatus).not.toBe('OK');
    expect(r.summary).not.toContain('não indicaram falha');
  });
  it('cancel while discovering never starts a remote SSH', async () => {
    const f = fixture({ noIndexedPw: true });
    const original = f.collectEndpoint.getMockImplementation()!;
    let started = false;
    f.collectEndpoint.mockImplementation(async (...args) => {
      started = true;
      await new Promise((r) => setTimeout(r, 15));
      return original(...args);
    });
    const job = await f.service.start(f.a.id, f.av.id, actor);
    for (let i = 0; i < 50 && !started; i++) await new Promise((r) => setTimeout(r, 1));
    f.service.cancel(job.diagnosticId, f.a.id, f.av.id, actor);
    await new Promise((r) => setTimeout(r, 40));
    expect(f.service.get(job.diagnosticId, f.a.id, f.av.id).state).toBe('CANCELLED');
    expect(f.collectEndpoint.mock.calls.some((c) => c[0].id === 'B')).toBe(false);
  });
});

describe('authorization gates of the human diagnosis (real approval store, real route wiring, offline transport)', () => {
  /** Mesma ligacao de producao: a aprovacao e consumida em beforeStart; a exclusao e consultada antes. */
  function wired(options: Parameters<typeof fixture>[0] = {}, denied: string[] = []) {
    const f = fixture(options);
    const dir = mkdtempSync(`${process.env.TMPDIR ?? '/tmp'}/vsi-gates-`);
    const approvals = new VsiDiagnosticApprovalStore(dir);
    const service = new VsiDiagnosticService(
      f.hosts,
      f.mpls,
      { run: f.run, collectEndpoint: f.collectEndpoint, validate: f.validate },
      () => {},
      (hostId, vsiId, approvalId) => {
        approvals.consume(approvalId, hostId, vsiId);
      },
      (id) => denied.includes(id),
    );
    close.push(() => service.close());
    const app = Fastify();
    let user: AuthUser | null = {
      ...actor,
      email: 'a@example.invalid',
      name: 'admin',
      id: 'admin-1',
      username: 'admin',
      role: 'ADMIN',
    };
    registerVsiDiagnosticRoutes(app, service, async () => user, approvals, (id) => denied.includes(id));
    app.setErrorHandler((e, _q, r) =>
      r
        .code(e instanceof VsiDiagnosticError ? e.statusCode : 400)
        .send({ message: e instanceof VsiDiagnosticError ? e.message : 'safe' }),
    );
    close.push(() => app.close());
    const base = (host: string, vsi: string) => `/api/hosts/${host}/mpls/vsis/${vsi}`;
    return {
      f,
      approvals,
      dir,
      app,
      base,
      setRole: (role: AuthUser['role']) => (user = { ...user!, role }),
      arm: async (host = 'A', vsi = 'A-vsi') =>
        (await app.inject({ method: 'POST', url: `${base(host, vsi)}/diagnostic-approvals`, payload: {} })),
      run: async (approvalId?: string, host = 'A', vsi = 'A-vsi') =>
        app.inject({
          method: 'POST',
          url: `${base(host, vsi)}/diagnose`,
          payload: approvalId ? { approvalId } : {},
        }),
    };
  }
  const noSsh = (f: ReturnType<typeof fixture>) => {
    expect(f.validate).not.toHaveBeenCalled();
    expect(f.collectEndpoint).not.toHaveBeenCalled();
    expect(f.run).not.toHaveBeenCalled();
  };
  it('no approval: refused (423) and no SSH at all', async () => {
    const w = wired();
    const res = await w.run();
    expect(res.statusCode).toBe(423);
    noSsh(w.f);
  });
  it('unknown, wrong-scope and expired approvals never reach SSH', async () => {
    const w = wired();
    expect((await w.run('00000000-0000-4000-8000-000000000000')).statusCode).toBe(423);
    const other = w.approvals.create({ hostId: 'B', vsiId: 'B-vsi', createdBy: 'admin' });
    expect((await w.run(other.approvalId)).statusCode).toBe(423);
    const expired = w.approvals.create({ hostId: 'A', vsiId: 'A-vsi', createdBy: 'admin', now: Date.now() - 3_600_000 });
    expect((await w.run(expired.approvalId)).statusCode).toBe(423);
    noSsh(w.f);
  });
  it('valid approval: runs once; the approval is one-shot (reuse refused, no second SSH)', async () => {
    const w = wired({ noIndexedPw: true });
    const armed = await w.arm();
    expect(armed.statusCode).toBe(201);
    const { approvalId } = armed.json();
    const first = await w.run(approvalId);
    expect(first.statusCode).toBe(202);
    for (let n = 0; n < 300 && !w.f.collectEndpoint.mock.calls.length; n++)
      await new Promise((r) => setTimeout(r, 1));
    const calls = w.f.collectEndpoint.mock.calls.length;
    expect(calls).toBeGreaterThan(0);
    expect((await w.run(approvalId)).statusCode).toBe(423);
    expect(w.f.collectEndpoint.mock.calls.length).toBeGreaterThanOrEqual(calls);
  });
  it('only ADMIN arms; OPERATOR cannot create an approval and VIEWER cannot execute', async () => {
    const w = wired();
    w.setRole('OPERATOR');
    expect((await w.arm()).statusCode).toBe(403);
    w.setRole('VIEWER');
    expect((await w.run('x')).statusCode).toBe(403);
    noSsh(w.f);
  });
  it('F1A-style excluded host: arming is refused (403) and nothing is written to the approvals dir', async () => {
    const w = wired({}, ['A']);
    const res = await w.arm('A', 'A-vsi');
    expect(res.statusCode).toBe(403);
    expect(readdirSync(w.dir)).toEqual([]);
  });
  it('F1A-style excluded host: a previously valid approval is refused BEFORE being consumed, with no SSH', async () => {
    const w = wired({}, ['A']);
    // aprovacao valida criada diretamente no store (ex.: emitida antes da exclusao entrar em vigor)
    const approval = w.approvals.create({ hostId: 'A', vsiId: 'A-vsi', createdBy: 'admin' });
    const res = await w.run(approval.approvalId);
    expect(res.statusCode).toBe(403);
    expect(readdirSync(w.dir).some((n) => n.endsWith('.consumed'))).toBe(false);
    // e continua valida (nao foi gasta): um peek nao lanca
    expect(() => w.approvals.peek(approval.approvalId, 'A', 'A-vsi')).not.toThrow();
    noSsh(w.f);
  });
  it('excluded remote discovered live: the approval was consumed for the LOCAL run only and nothing reaches the remote', async () => {
    const w = wired({ noIndexedPw: true }, ['B']);
    const { approvalId } = (await w.arm()).json();
    expect((await w.run(approvalId)).statusCode).toBe(202);
    for (let n = 0; n < 300 && w.f.collectEndpoint.mock.calls.length < 1; n++)
      await new Promise((r) => setTimeout(r, 1));
    await new Promise((r) => setTimeout(r, 30));
    expect(w.f.collectEndpoint.mock.calls.map((c) => c[0].id)).toEqual(['A']);
    expect(w.f.audit.every((a) => a.host === 'A')).toBe(true);
  });
  it('every device command of an authorized human run is read-only and goes through the executor only', async () => {
    const w = wired({ noIndexedPw: true });
    const { approvalId } = (await w.arm()).json();
    await w.run(approvalId);
    for (let n = 0; n < 300 && w.f.audit.length < 14; n++) await new Promise((r) => setTimeout(r, 2));
    expect(w.f.audit.length).toBe(14);
    expect(w.f.audit.every((a) => /^(display|ping|screen-length)\b/.test(a.command))).toBe(true);
    expect(w.f.audit.some((a) => /\b(system-view|undo|commit|reset|save|bgp|ip route|mitigat)/i.test(a.command))).toBe(false);
  });
});

describe('Aprendizado MAC da VSI (etapa final, somente leitura, sem alterar o veredito principal)', () => {
  const VSI = '1041-IX-BH-V4';
  const rows = (items: Array<[string, string]>, total = items.length) =>
    [
      `<PE>display mac-address vsi ${VSI}`,
      'MAC Address    VLAN/VSI/BD                       Learned-From        Type',
      '-'.repeat(79),
      ...items.map(([mac, from]) => `${mac} -/${VSI}/-     ${from}  dynamic`),
      '-'.repeat(79),
      `Total items displayed = ${total}`,
      '<PE>',
    ].join('\n');
  const A_LB = '10.100.101.0';
  const baseline = async () => finish(fixture());
  const failed = (r: { checks: Array<{ status: string }> }) => r.checks.filter((c) => c.status === 'FAILED');
  it('coleta nos DOIS PEs, preserva a saída bruta e correlaciona sem inventar direção', async () => {
    const f = fixture({
      mac: {
        // AC observado ao vivo nos dois PEs destas capturas: Vlanif1041.
        A: { stdout: rows([['0011-2233-4455', 'Vlanif1041'], ['0011-2233-4466', 'Vlanif1041']]) },
        B: { stdout: rows([['0011-2233-4455', A_LB], ['0011-2233-4477', 'Vlanif900']]) },
      },
    });
    const r = await finish(f);
    const base = await baseline();
    // veredito principal idêntico ao de uma execução sem MAC
    expect(r.overallStatus).toBe(base.overallStatus);
    expect(r.summary).toBe(base.summary);
    expect(r.macLearning).toMatchObject({ vsiName: VSI, scope: 'SELECTED_VSI_ONLY' });
    const [local, remote] = r.macLearning!.endpoints;
    expect(local).toMatchObject({ role: 'LOCAL', hostId: 'A', state: 'COLLECTED', parsedCount: 2, command: `display mac-address vsi ${VSI}` });
    expect(remote).toMatchObject({ role: 'REMOTE', hostId: 'B', state: 'COLLECTED', parsedCount: 2 });
    expect(r.macLearning!.comparison).toMatchObject({ state: 'COMPARED', common: 1, onlyLocal: 1, onlyRemote: 1, inconsistencies: [] });
    expect(r.macLearning!.comparison.commonEntries[0]!.relation).toBe('AC_LOCAL_PW_REMOTE');
    // saída bruta como evidência e check informativo, nunca obrigatório
    const ev = r.evidence.find((e) => e.id === local!.evidenceId)!;
    expect(ev).toMatchObject({ hostId: 'A', command: `display mac-address vsi ${VSI}`, complete: true });
    expect(ev.output).toContain('0011-2233-4455');
    const checks = r.checks.filter((c) => c.category === 'MAC');
    expect(checks).toHaveLength(2);
    expect(checks.every((c) => c.required === false && c.status === 'OK')).toBe(true);
    // somente 2 comandos adicionais por PE (preparo + display mac-address vsi <vsi>), sobre os 14 do diagnóstico
    expect(f.audit).toHaveLength(14 + 4);
    expect(f.audit.filter((a) => a.command.startsWith('display mac-address'))).toEqual([
      { host: 'A', command: `display mac-address vsi ${VSI}` },
      { host: 'B', command: `display mac-address vsi ${VSI}` },
    ]);
    // a autorização observada continua confirmada nos dois PEs
    expect(r.executionContext!.endpoints.map((e) => e.commandAuthorization)).toEqual([
      'CONFIRMED_FOR_EXECUTED_COMMANDS',
      'CONFIRMED_FOR_EXECUTED_COMMANDS',
    ]);
  });
  it('registra a situação da sintaxe por PE a partir do display version desta execução (R022 candidata, S6750 homologada)', async () => {
    const f = fixture({ mac: { A: { stdout: rows([]) }, B: { stdout: rows([]) } } });
    const r = await finish(f);
    const [local, remote] = r.macLearning!.endpoints;
    // PE local do fixture = S6730 V200R022C00SPC500 (sem captura real do MAC); remoto = S6750 V600R024C00SPC500 (homologado)
    expect(local!.syntax).toEqual({ release: 'S6730 V200R022C00SPC500', status: 'CANDIDATE' });
    expect(remote!.syntax).toEqual({ release: 'S6750 V600R024C00SPC500', status: 'HOMOLOGATED' });
  });
  it('ordem: MAC roda DEPOIS da coleta de VSI/PW/AC dos dois PEs e ANTES dos pings opcionais', async () => {
    const f = fixture({ mac: { A: { stdout: rows([]) }, B: { stdout: rows([]) } } });
    await finish(f);
    const idx = (test: (c: string) => boolean) => f.audit.map((a) => test(a.command));
    const lastCollect = idx((c) => c === 'display interface Vlanif1041').lastIndexOf(true);
    const firstMac = idx((c) => c.startsWith('display mac-address')).indexOf(true);
    const lastMac = idx((c) => c.startsWith('display mac-address')).lastIndexOf(true);
    const firstPing = idx((c) => c.startsWith('ping ')).indexOf(true);
    expect(lastCollect).toBeGreaterThan(-1);
    expect(firstMac).toBeGreaterThan(lastCollect);
    expect(firstPing).toBeGreaterThan(lastMac);
  });
  it('ping que FALHA nos dois PEs não impede a coleta MAC autorizada (e o ping continua obrigatório no veredito)', async () => {
    const f = fixture({
      pingFail: { A: 'SSH_DIAGNOSTIC_TIMEOUT', B: 'SSH_DIAGNOSTIC_TIMEOUT' },
      mac: { A: { stdout: rows([['0011-2233-4455', 'Eth-Trunk1']]) }, B: { stdout: rows([['0011-2233-4455', A_LB]]) } },
    });
    const r = await finish(f);
    expect(r.macLearning!.endpoints.map((e) => e.state)).toEqual(['COLLECTED', 'COLLECTED']);
    expect(r.checks.filter((c) => c.message.startsWith('PROBE_FAILED:'))).toHaveLength(2);
    expect(r.overallStatus).toBe('INSUFFICIENT_DATA');
    expect(f.audit.filter((a) => a.command.startsWith('display mac-address'))).toHaveLength(2);
  });
  it('PROBE_NOT_AUTHORIZED: mensagem explícita com par solicitado e aprovado, sem evidência de comando, MAC coletado e perfil intocado', async () => {
    const approved = { source: '10.100.101.255', destination: '10.100.101.99' };
    const f = fixture({
      pingRefused: { B: { reason: 'PAIR_NOT_APPROVED', approved: [approved] } },
      mac: { A: { stdout: rows([['0011-2233-4455', 'Eth-Trunk1']]) }, B: { stdout: rows([['0011-2233-4455', A_LB]]) } },
    });
    const r = await finish(f);
    const refusal = r.checks.find((c) => c.message.startsWith('PROBE_NOT_AUTHORIZED:'))!;
    expect(refusal).toMatchObject({ hostId: 'B', category: 'LOOPBACK_REACHABILITY', status: 'INSUFFICIENT_DATA', required: true });
    expect(refusal.message).toContain('(10.100.101.255 → 10.100.101.99)'); // aprovado
    // par SOLICITADO (derivado da coleta desta execução) aparece junto do aprovado
    expect(refusal.message).toMatch(/ping solicitado \(\d+\.\d+\.\d+\.\d+ → \d+\.\d+\.\d+\.\d+\) não é o par aprovado/);
    expect(refusal.message).toContain('ANTES de qualquer conexão SSH');
    expect(refusal.message).toContain('não foi alterado nem ampliado');
    // nada foi enviado: sem evidência do comando de ping do PE B e sem linha de auditoria
    expect(r.evidence.some((e) => e.hostId === 'B' && e.command?.startsWith('ping '))).toBe(false);
    expect(f.audit.some((a) => a.host === 'B' && a.command.startsWith('ping '))).toBe(false);
    // MAC coletado nos dois PEs apesar da recusa
    expect(r.macLearning!.endpoints.map((e) => e.state)).toEqual(['COLLECTED', 'COLLECTED']);
    // resumo explícito (limitação de autorização, não falha do circuito)
    expect(r.overallStatus).toBe('INSUFFICIENT_DATA');
    expect(r.summary).toContain('PROBE_NOT_AUTHORIZED');
    expect(r.summary).toContain('não indica falha do circuito');
    // contexto: PE B com o motivo explícito; PE A segue confirmado; contagens MAC à parte
    const [ea, eb] = r.executionContext!.endpoints;
    expect(eb).toMatchObject({ commandAuthorization: 'NOT_CONFIRMED', notConfirmedReason: 'PROBE_NOT_AUTHORIZED', macCommandsExecuted: 2 });
    expect(ea).toMatchObject({ commandAuthorization: 'CONFIRMED_FOR_EXECUTED_COMMANDS', macCommandsExecuted: 2, macCommandsAccepted: 2 });
    expect(ea!.notConfirmedReason).toBeUndefined();
  });
  it('mensagem do diagnóstico lista TODOS os pares aprovados e o solicitado, sem ampliar o perfil', async () => {
    const OLD = { source: '10.100.101.255', destination: '10.100.101.0' };
    const NEW = { source: '10.100.101.255', destination: '10.100.101.12' };
    const f = fixture({
      pingRefused: { B: { reason: 'PAIR_NOT_APPROVED', approved: [OLD, NEW] } },
      mac: { A: { stdout: rows([['0011-2233-4455', 'Eth-Trunk1']]) }, B: { stdout: rows([['0011-2233-4455', A_LB]]) } },
    });
    const r = await finish(f);
    const refusal = r.checks.find((c) => c.message.startsWith('PROBE_NOT_AUTHORIZED:'))!;
    expect(refusal.message).toContain('não está entre os 2 pares aprovados');
    expect(refusal.message).toContain('10.100.101.255 → 10.100.101.0; 10.100.101.255 → 10.100.101.12');
    expect(refusal.message).toContain('não foi alterado nem ampliado');
    // MAC anterior ao ping e coletado mesmo com ping recusado
    expect(r.macLearning!.endpoints.map((e) => e.state)).toEqual(['COLLECTED', 'COLLECTED']);
  });
  it('PROBE_NOT_AUTHORIZED de um runner sem detalhes (erro puro) ainda produz mensagem explícita', async () => {
    const f = fixture();
    f.run.mockImplementationOnce(async () => {
      throw new Error('SSH_DIAGNOSTIC_PROBE_NOT_AUTHORIZED');
    });
    const r = await finish(f);
    expect(r.checks.some((c) => c.message.startsWith('PROBE_NOT_AUTHORIZED: ping não executado no PE'))).toBe(true);
  });
  it('MAC que falha NÃO transforma a autorização em NOT_CONFIRMED (contagem MAC separada do ping/coleta)', async () => {
    const f = fixture({
      mac: { A: { stdout: rows([['0011-2233-4455', 'Eth-Trunk1']]) }, B: { error: 'SSH_DIAGNOSTIC_TIMEOUT', sendFirst: true } },
    });
    const r = await finish(f);
    const eb = r.executionContext!.endpoints[1]!;
    expect(eb.commandAuthorization).toBe('CONFIRMED_FOR_EXECUTED_COMMANDS');
    expect(eb.notConfirmedReason).toBeUndefined();
    expect(eb.executedCommands).toBe(eb.acceptedCommands);
    expect(eb.macCommandsExecuted).toBe(2);
    expect(eb.macCommandsAccepted).toBeLessThan(2);
  });
  it('pouco tempo ANTES dos pings: o MAC não rouba o tempo do ping obrigatório; roda depois, se ainda couber', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const f = fixture({
      advanceMsAfterCollect: 60000, // restam ~30 s: < 20 s (MAC) + 15 s (reserva dos pings)
      mac: { A: { stdout: rows([]) }, B: { stdout: rows([]) } },
    });
    const r = await finish(f);
    const firstMac = f.audit.findIndex((a) => a.command.startsWith('display mac-address'));
    const lastPing = f.audit.map((a) => a.command.startsWith('ping ')).lastIndexOf(true);
    expect(lastPing).toBeGreaterThan(-1);
    expect(firstMac).toBeGreaterThan(lastPing);
    expect(r.macLearning!.endpoints.map((e) => e.state)).toEqual(['EMPTY', 'EMPTY']);
  });
  it('sem tempo nem depois dos pings: NOT_RUN/TIME_BUDGET, sem comando MAC no fio', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const f = fixture({ advanceMsAfterCollect: 75000, mac: { A: { stdout: rows([]) }, B: { stdout: rows([]) } } });
    const r = await finish(f);
    expect(r.macLearning!.endpoints.map((e) => [e.state, e.reason])).toEqual([
      ['NOT_RUN', 'TIME_BUDGET'],
      ['NOT_RUN', 'TIME_BUDGET'],
    ]);
    expect(f.audit.some((a) => a.command.startsWith('display mac-address'))).toBe(false);
  });
  it('MAC é IDEMPOTENTE: uma única coleta por PE (pré-ping e etapa final não repetem comandos)', async () => {
    const f = fixture({ mac: { A: { stdout: rows([]) }, B: { stdout: rows([]) } } });
    await finish(f);
    expect(f.collectMac).toHaveBeenCalledTimes(2);
  });
  it('perfil do PE remoto SEM a operação MAC: NOT_AUTHORIZED, nenhum comando enviado, local preservado, comparação parcial', async () => {
    const f = fixture({
      mac: { A: { stdout: rows([['0011-2233-4455', 'Eth-Trunk1']]) }, B: { error: 'VALIDATED_COMMAND_PROFILE_REQUIRED' } },
    });
    const r = await finish(f);
    expect(r.overallStatus).toBe((await baseline()).overallStatus);
    const [local, remote] = r.macLearning!.endpoints;
    expect(local!.state).toBe('COLLECTED');
    expect(remote).toMatchObject({ state: 'NOT_AUTHORIZED', reason: 'PROFILE_LACKS_MAC', command: null, entries: [] });
    expect(r.macLearning!.comparison.state).toBe('PARTIAL');
    expect(f.audit.filter((a) => a.host === 'B' && /mac-address/.test(a.command))).toEqual([]);
    expect(r.evidence.some((e) => e.hostId === 'B' && /mac-address/.test(e.command ?? ''))).toBe(false);
    // o PE remoto não teve comando MAC: sua autorização observada segue confirmada
    expect(r.executionContext!.endpoints[1]!.commandAuthorization).toBe('CONFIRMED_FOR_EXECUTED_COMMANDS');
    const check = r.checks.find((c) => c.category === 'MAC' && c.hostId === 'B')!;
    expect(check).toMatchObject({ status: 'INSUFFICIENT_DATA', required: false });
  });
  it('timeout do MAC: estado TIMEOUT, evidência incompleta visível e sem efeito no veredito principal', async () => {
    const f = fixture({
      mac: { A: { stdout: rows([['0011-2233-4455', 'Eth-Trunk1']]) }, B: { error: 'SSH_DIAGNOSTIC_TIMEOUT', sendFirst: true } },
    });
    const r = await finish(f);
    expect(r.state).toBe('COMPLETED');
    expect(r.overallStatus).toBe((await baseline()).overallStatus);
    const remote = r.macLearning!.endpoints[1]!;
    expect(remote).toMatchObject({ state: 'TIMEOUT', command: `display mac-address vsi ${VSI}`, entries: [] });
    const ev = r.evidence.find((e) => e.id === remote.evidenceId)!;
    expect(ev).toMatchObject({ complete: false, errorCode: 'SSH_DIAGNOSTIC_TIMEOUT' });
    expect(r.macLearning!.comparison.state).toBe('PARTIAL');
  });
  it('tabela vazia nos dois PEs: EMPTY, comparação completa e ausência de MAC NÃO é falha', async () => {
    const empty = `<PE>display mac-address vsi ${VSI}\nTotal items displayed = 0\n<PE>`;
    const f = fixture({ mac: { A: { stdout: empty }, B: { stdout: empty } } });
    const r = await finish(f);
    expect(r.macLearning!.endpoints.map((e) => e.state)).toEqual(['EMPTY', 'EMPTY']);
    expect(r.macLearning!.comparison).toMatchObject({ state: 'COMPARED', common: 0 });
    expect(failed(r)).toEqual(failed(await baseline()));
    expect(r.overallStatus).toBe((await baseline()).overallStatus);
  });
  it('AC observado na VSI desta execução chega à classificação; porta física fora dele não vira AC nem inconsistência', async () => {
    const f = fixture({
      mac: {
        A: { stdout: rows([['0011-2233-4455', 'Eth-Trunk1'], ['0011-2233-4466', 'Vlanif1041']]) },
        B: { stdout: rows([['0011-2233-4455', 'Eth-Trunk6']]) },
      },
    });
    const r = await finish(f);
    expect(r.macLearning!.endpoints[0]!.entries.map((e) => [e.learnedFrom, e.source])).toEqual([
      ['Eth-Trunk1', 'UNKNOWN'],
      ['Vlanif1041', 'AC'],
    ]);
    expect(r.macLearning!.comparison).toMatchObject({ state: 'COMPARED', common: 1, inconsistencies: [] });
    expect(r.macLearning!.comparison.commonEntries[0]!.relation).toBe('UNKNOWN_SOURCE');
    expect(r.warnings.some((w) => w.startsWith('MAC_INCONSISTENCY:'))).toBe(false);
  });
  it('inconsistência (mesmo MAC em AC nos dois PEs) é apontada, mas não altera o veredito principal', async () => {
    const f = fixture({
      mac: {
        A: { stdout: rows([['0011-2233-4455', 'Vlanif1041']]) },
        B: { stdout: rows([['0011-2233-4455', 'Vlanif1041']]) },
      },
    });
    const r = await finish(f);
    expect(r.macLearning!.comparison.inconsistencies.map((i) => i.code)).toEqual(['MAC_BOTH_AC']);
    expect(r.warnings.some((w) => w.startsWith('MAC_INCONSISTENCY:'))).toBe(true);
    expect(r.overallStatus).toBe((await baseline()).overallStatus);
  });
  it('PE remoto não coletado: NOT_RUN/PE_NOT_COLLECTED e nenhum SSH MAC é enviado a ele', async () => {
    const f = fixture({ remoteFail: true, mac: { A: { stdout: rows([['0011-2233-4455', 'Eth-Trunk1']]) } } });
    const r = await finish(f);
    expect(r.macLearning!.endpoints[1]).toMatchObject({ role: 'REMOTE', state: 'NOT_RUN', reason: 'PE_NOT_COLLECTED' });
    expect(f.collectMac.mock.calls.map((c) => c[0].id)).toEqual(['A']);
  });
  it('sem collectMac no runner (legado): nenhuma seção e nenhum comando extra', async () => {
    const f = fixture();
    const r = await finish(f);
    expect(r.macLearning).toBeUndefined();
    expect(f.audit).toHaveLength(14);
    expect(r.checks.some((c) => c.category === 'MAC')).toBe(false);
  });
  it('mismatch de chave de host durante o MAC interrompe (segurança), não é tratado como "sem MAC"', async () => {
    const f = fixture({ mac: { A: { stdout: rows([]) }, B: { error: 'SSH_DIAGNOSTIC_HOST_KEY_MISMATCH' } } });
    const r = await finish(f);
    expect(r.macLearning).toBeUndefined();
    expect(r.checks.some((c) => c.label === 'Investigação parcial' && c.status === 'INSUFFICIENT_DATA')).toBe(true);
    // o motivo de segurança aparece no resultado, no PE certo
    const alert = r.checks.find((c) => c.message.startsWith('SSH_DIAGNOSTIC_HOST_KEY_MISMATCH:'))!;
    expect(alert).toMatchObject({ hostId: 'B', category: 'MAC', status: 'INSUFFICIENT_DATA', required: false });
    expect(alert.message).toContain('BHE-VTA-S6750-MPLS-01');
    expect(r.overallStatus).toBe('INSUFFICIENT_DATA');
  });
  it('mismatch de chave de host no ping também é declarado no resultado e interrompe', async () => {
    const f = fixture({ pingFail: { A: 'SSH_DIAGNOSTIC_HOST_KEY_MISMATCH' } });
    const r = await finish(f);
    const alert = r.checks.find((c) => c.message.startsWith('SSH_DIAGNOSTIC_HOST_KEY_MISMATCH:'))!;
    expect(alert).toMatchObject({ hostId: 'A', category: 'LOOPBACK_REACHABILITY', status: 'INSUFFICIENT_DATA' });
    expect(f.run).toHaveBeenCalledTimes(1);
    expect(r.overallStatus).toBe('INSUFFICIENT_DATA');
  });
});

describe('runner SSH: collectMac exige a operação MAC no perfil e falha ANTES de ler credenciais', () => {
  const profileOf = (host: HostRecord, operations: string[], extra: Record<string, unknown> = {}) => ({
    hostId: host.id,
    endpoint: host.ssh!.host,
    port: host.ssh!.port,
    username: host.ssh!.username,
    context: null,
    fingerprint: `SHA256:${'A'.repeat(43)}`,
    initialPrompt: `<${host.name}>`,
    expectedPrompt: `<${host.name}>`,
    routingContext: 'GLOBAL',
    platform: 'VRP_V200',
    firmwareEvidence: 'S6730 V200R022C00SPC500',
    vendor: 'HUAWEI',
    disablePagingTemporary: true,
    validFrom: new Date(Date.now() - 3600_000).toISOString(),
    expiresAt: new Date(Date.now() + 3600_000).toISOString(),
    operations,
    ...extra,
  });
  const SIX = ['VERSION', 'LSR', 'LOOPBACKS', 'VSI', 'INTERFACE', 'PING'];
  const call = (runner: InventoryVsiDiagnosticRunner, host: HostRecord) =>
    runner.collectMac!(host, '1041-IX-BH-V4', new AbortController().signal, () => {}, () => {}, 12000);
  it('perfil com as 6 operações atuais (sem MAC): VALIDATED_COMMAND_PROFILE_REQUIRED, sem credenciais e sem SSH', async () => {
    const f = fixture();
    const decrypt = vi.fn();
    const runner = new InventoryVsiDiagnosticRunner(
      { getHost: f.hosts.getHost, getDecryptedSshCredentials: decrypt },
      async () => [profileOf(f.a, SIX)] as never,
    );
    await expect(call(runner, f.a)).rejects.toThrow('VALIDATED_COMMAND_PROFILE_REQUIRED');
    expect(decrypt).not.toHaveBeenCalled();
  });
  it('perfil TOFU sem armazém de chaves nunca conecta (fail-closed), mesmo com MAC', async () => {
    const f = fixture();
    const decrypt = vi.fn();
    const { fingerprint: _drop, ...tofu } = profileOf(f.a, [...SIX, 'MAC']);
    const runner = new InventoryVsiDiagnosticRunner(
      { getHost: f.hosts.getHost, getDecryptedSshCredentials: decrypt },
      async () => [{ ...tofu, hostKeyPolicy: 'TOFU' }] as never,
    );
    await expect(call(runner, f.a)).rejects.toThrow('HOST_KEY_TRUST_UNAVAILABLE');
    expect(decrypt).not.toHaveBeenCalled();
  });
  it('perfil com MAC mas plataforma não homologada para MAC: NOT_HOMOLOGATED antes das credenciais', async () => {
    const f = fixture();
    const decrypt = vi.fn();
    const { platform: _p, ...semPlataforma } = profileOf(f.a, [...SIX, 'MAC']);
    const runner = new InventoryVsiDiagnosticRunner(
      { getHost: f.hosts.getHost, getDecryptedSshCredentials: decrypt },
      async () => [semPlataforma] as never,
    );
    await expect(call(runner, f.a)).rejects.toThrow('NOT_HOMOLOGATED');
    expect(decrypt).not.toHaveBeenCalled();
  });
  const ping = (runner: InventoryVsiDiagnosticRunner, host: HostRecord, source: string, destination: string) =>
    runner.run(host, { kind: 'PING', source, destination }, new AbortController().signal, () => {});
  it('ping fora do approvedProbe: VsiProbeNotAuthorizedError com par solicitado e aprovado, antes de credenciais e SSH', async () => {
    const f = fixture();
    const decrypt = vi.fn();
    const approved = { source: '10.100.101.255', destination: '10.100.101.0' };
    const runner = new InventoryVsiDiagnosticRunner(
      { getHost: f.hosts.getHost, getDecryptedSshCredentials: decrypt },
      async () => [profileOf(f.a, SIX, { approvedProbe: approved })] as never,
    );
    const error = await ping(runner, f.a, '10.100.101.255', '10.100.101.12').catch((e: unknown) => e);
    expect(error).toBeInstanceOf(VsiProbeNotAuthorizedError);
    expect((error as Error).message).toBe('SSH_DIAGNOSTIC_PROBE_NOT_AUTHORIZED'); // contrato antigo do código preservado
    expect(error).toMatchObject({
      reason: 'PAIR_NOT_APPROVED',
      requested: { source: '10.100.101.255', destination: '10.100.101.12' },
      approved: [approved],
    });
    expect(decrypt).not.toHaveBeenCalled();
  });
  it('approvedProbe não é alterado nem ampliado pela recusa (o perfil lido continua idêntico)', async () => {
    const f = fixture();
    const profile = profileOf(f.a, SIX, { approvedProbe: { source: '10.100.101.255', destination: '10.100.101.0' } });
    const snapshot = JSON.stringify(profile);
    const runner = new InventoryVsiDiagnosticRunner(
      { getHost: f.hosts.getHost, getDecryptedSshCredentials: vi.fn() },
      async () => [profile] as never,
    );
    await expect(ping(runner, f.a, '10.100.101.255', '10.100.101.12')).rejects.toBeInstanceOf(VsiProbeNotAuthorizedError);
    await expect(ping(runner, f.a, '10.100.101.255', '10.100.101.12')).rejects.toBeInstanceOf(VsiProbeNotAuthorizedError);
    expect(JSON.stringify(profile)).toBe(snapshot);
  });
  describe('múltiplos pares de ping autorizados (approvedProbes)', () => {
    const OLD = { source: '10.100.101.255', destination: '10.100.101.0' };
    const NEW = { source: '10.100.101.255', destination: '10.100.101.12' };
    const runnerWith = (f: ReturnType<typeof fixture>, extra: Record<string, unknown>, decrypt = vi.fn()) =>
      ({
        decrypt,
        runner: new InventoryVsiDiagnosticRunner(
          { getHost: f.hosts.getHost, getDecryptedSshCredentials: decrypt },
          async () => [profileOf(f.a, SIX, extra)] as never,
        ),
      });
    it('compatibilidade: perfil antigo (approvedProbe singular) continua válido e vira lista de 1 par', () => {
      const parsed = parseVsiAccessProfile(profileOf(fixture().a, SIX, { approvedProbe: OLD }));
      expect(parsed.approvedProbe).toEqual(OLD);
      expect(approvedProbePairs(parsed)).toEqual([OLD]);
      expect(approvedProbePairs(parseVsiAccessProfile(profileOf(fixture().a, SIX)))).toEqual([]);
    });
    it('perfil antigo: o par aprovado passa pela verificação; qualquer outro destino continua recusado', async () => {
      const f = fixture();
      const { runner, decrypt } = runnerWith(f, { approvedProbe: OLD });
      await expect(ping(runner, f.a, OLD.source, OLD.destination)).rejects.toThrow('SSH_CREDENTIAL_UNAVAILABLE'); // passou a checagem
      expect(decrypt).toHaveBeenCalledTimes(1);
      const error = await ping(runner, f.a, NEW.source, NEW.destination).catch((e: unknown) => e);
      expect(error).toMatchObject({ reason: 'PAIR_NOT_APPROVED', approved: [OLD] });
      expect(decrypt).toHaveBeenCalledTimes(1); // recusa nao leu credencial
    });
    it('dois pares explícitos: ambos passam; destino fora da lista é recusado antes de credenciais e SSH', async () => {
      const f = fixture();
      const { runner, decrypt } = runnerWith(f, { approvedProbes: [OLD, NEW] });
      await expect(ping(runner, f.a, OLD.source, OLD.destination)).rejects.toThrow('SSH_CREDENTIAL_UNAVAILABLE');
      await expect(ping(runner, f.a, NEW.source, NEW.destination)).rejects.toThrow('SSH_CREDENTIAL_UNAVAILABLE');
      expect(decrypt).toHaveBeenCalledTimes(2);
      for (const bad of [
        { source: '10.100.101.255', destination: '10.100.101.5' }, // destino arbitrario
        { source: '10.100.101.5', destination: '10.100.101.12' }, // origem trocada
        { source: '10.100.101.12', destination: '10.100.101.255' }, // par invertido
      ]) {
        const error = await ping(runner, f.a, bad.source, bad.destination).catch((e: unknown) => e);
        expect(error).toBeInstanceOf(VsiProbeNotAuthorizedError);
        expect(error).toMatchObject({ reason: 'PAIR_NOT_APPROVED', requested: bad, approved: [OLD, NEW] });
      }
      expect(decrypt).toHaveBeenCalledTimes(2);
    });
    it('a lista nunca é ampliada nem reordenada pela recusa', async () => {
      const f = fixture();
      const profile = profileOf(f.a, SIX, { approvedProbes: [OLD, NEW] });
      const snapshot = JSON.stringify(profile);
      const runner = new InventoryVsiDiagnosticRunner(
        { getHost: f.hosts.getHost, getDecryptedSshCredentials: vi.fn() },
        async () => [profile] as never,
      );
      await expect(ping(runner, f.a, '10.100.101.255', '10.100.101.99')).rejects.toBeInstanceOf(VsiProbeNotAuthorizedError);
      expect(JSON.stringify(profile)).toBe(snapshot);
    });
    it('esquema: rejeita singular+lista, duplicado, origem=destino, lista vazia, mais de 4 pares, IPv6/curinga e campos extras', () => {
      const base = profileOf(fixture().a, SIX);
      const bad = (extra: Record<string, unknown>) => expect(() => parseVsiAccessProfile({ ...base, ...extra })).toThrow();
      bad({ approvedProbe: OLD, approvedProbes: [NEW] });
      bad({ approvedProbes: [OLD, OLD] });
      bad({ approvedProbes: [{ source: '10.100.101.12', destination: '10.100.101.12' }] });
      bad({ approvedProbes: [] });
      bad({
        approvedProbes: [1, 2, 3, 4, 5].map((n) => ({ source: '10.100.101.255', destination: `10.100.102.${n}` })),
      });
      bad({ approvedProbes: [{ source: '10.100.101.255', destination: '::1' }] });
      bad({ approvedProbes: [{ source: '10.100.101.255', destination: '10.100.101.*' }] });
      bad({ approvedProbes: [{ ...NEW, extra: 'x' }] });
      expect(() => parseVsiAccessProfile({ ...base, approvedProbes: [OLD, NEW] })).not.toThrow();
    });
  });
  it('prompt divergente recusa o ping com o motivo específico; contexto inválido também nunca abre SSH', async () => {
    const f = fixture();
    const decrypt = vi.fn();
    const ctx = new InventoryVsiDiagnosticRunner(
      { getHost: f.hosts.getHost, getDecryptedSshCredentials: decrypt },
      async () => [profileOf(f.a, SIX, { context: 'system-view' })] as never,
    );
    await expect(ping(ctx, f.a, '10.100.101.0', '10.100.101.255')).rejects.toThrow();
    const prompt = new InventoryVsiDiagnosticRunner(
      { getHost: f.hosts.getHost, getDecryptedSshCredentials: decrypt },
      async () => [profileOf(f.a, SIX, { expectedPrompt: '<OUTRO-PE>', initialPrompt: '<OUTRO-PE>' })] as never,
    );
    const error = await ping(prompt, f.a, '10.100.101.0', '10.100.101.255').catch((e: unknown) => e);
    expect(error).toMatchObject({ reason: 'PROMPT_MISMATCH', approved: [] });
    expect(decrypt).not.toHaveBeenCalled();
  });
  it('perfil expirado ou inventário alterado: bloqueia antes de qualquer SSH', async () => {
    const f = fixture();
    const decrypt = vi.fn();
    const expired = profileOf(f.a, [...SIX, 'MAC'], { expiresAt: new Date(Date.now() - 1000).toISOString() });
    const runner = new InventoryVsiDiagnosticRunner(
      { getHost: f.hosts.getHost, getDecryptedSshCredentials: decrypt },
      async () => [expired] as never,
    );
    await expect(call(runner, f.a)).rejects.toThrow('VALIDATED_COMMAND_PROFILE_REQUIRED');
    const changed = new InventoryVsiDiagnosticRunner(
      { getHost: async () => ({ ...f.a, name: 'OUTRO' }) as HostRecord, getDecryptedSshCredentials: decrypt },
      async () => [profileOf(f.a, [...SIX, 'MAC'])] as never,
    );
    await expect(call(changed, f.a)).rejects.toThrow('INVENTORY_CHANGED');
    expect(decrypt).not.toHaveBeenCalled();
  });
});
