/**
 * HOMOLOGACAO SIMULADA do aprendizado MAC: servico REAL + runner REAL + cliente SSH REAL contra equipamentos SSH FALSOS em 127.0.0.1.
 *
 * As respostas de VERSION/LDP/brief/VSI/interface/ping sao as capturas versionadas em __fixtures__; a resposta de
 * `display mac-address vsi` e SINTETICA (formato das capturas reais do S6730/S6750). Nenhuma rede externa, nenhum equipamento.
 * Passar aqui NAO homologa equipamento algum: homologacao exige captura real autorizada.
 *
 * Regra central verificada: nenhum erro vira tabela "coletada"/"vazia", comparacao, inconsistencia ou conclusao sobre o circuito.
 */
import { createHash, generateKeyPairSync } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { Server, utils, type Connection } from 'ssh2';
import { afterEach, describe, expect, it } from 'vitest';
import { summarizeMpls, type HostRecord, type MplsHostOverview, type MplsVsi, type VsiDiagnosticResult } from '@gmj/shared';
import { VsiDiagnosticService } from './vsi-diagnostic-service';
import { InventoryVsiDiagnosticRunner, parseVsiAccessProfile, type VsiAccessProfile } from './vsi-diagnostic-ssh';

const VSI = '1041-IX-BH-V4';
const MAC_COMMAND = `display mac-address vsi ${VSI}`;
const PASSWORD = 'unit-secret';
const LOCAL = 'BHE-VTA-6730-MPLS-01';
const REMOTE = 'BHE-VTA-S6750-MPLS-01';
const LOCAL_LOOPBACK = '10.100.101.0';
const ALL_OPERATIONS = ['VERSION', 'LSR', 'LOOPBACKS', 'VSI', 'INTERFACE', 'PING', 'MAC'] as const;

const newKey = () => {
  const pem = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ type: 'pkcs1', format: 'pem' }) as string;
  const parsed = utils.parseKey(pem);
  if (parsed instanceof Error || Array.isArray(parsed)) throw new Error('chave de teste invalida');
  return { pem, fingerprint: 'SHA256:' + createHash('sha256').update(parsed.getPublicSSH()).digest('base64').replace(/=+$/, '') };
};
const keys = { A: newKey(), B: newKey(), other: newKey() };

const fixture = (path: string) => readFileSync(new URL(`./__fixtures__/${path}`, import.meta.url), 'utf8').replace(/\r/g, '');

/** Resposta do equipamento falso ao comando MAC. `string` = corpo entre o eco e o prompt. */
type MacReply = string | { stall: true } | { closeAfter: string } | { prompt: string; body: string } | { raw: string };

const row = (mac: string, from: string, vsi = VSI) => `${mac} -/${vsi}/-     ${from}  dynamic   `;
const table = (rows: string[], total: number | null = rows.length) =>
  [
    '-'.repeat(79),
    'MAC Address    VLAN/VSI/BD                       Learned-From        Type      ',
    '-'.repeat(79),
    ...rows,
    '',
    '-'.repeat(79),
    ...(total === null ? [] : [`Total items displayed = ${total} `]),
  ].join('\n');

const closers: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const close of closers.splice(0).reverse()) await close();
});

async function fakeEquipment(side: 'A' | 'B', macReply: MacReply, onCommand: (command: string) => void) {
  const name = side === 'A' ? LOCAL : REMOTE;
  const prompt = `<${name}>`;
  const replay = (kind: string) =>
    side === 'A' ? fixture(`bhe-vta-local-full-20261022/${kind}.sanitized.txt`) : fixture(`bhe-vta-remote-20261022/r4-retest-${kind}.sanitized.txt`);
  const ping = fixture(`bhe-vta-probes-20261022/${side === 'A' ? 'local' : 'remote'}-ping.sanitized.txt`);
  const outputs: Record<string, () => string> = {
    'display version': () => replay('version'),
    'display mpls ldp': () => replay('ldp'),
    'display ip interface brief': () => replay('brief'),
    [`display vsi name ${VSI} verbose`]: () => replay('vsi'),
    'display interface Vlanif1041': () => replay('interface'),
  };
  const stats = { passwordAttempts: 0, commands: [] as string[] };
  const connections = new Set<Connection>();
  const server = new Server({ hostKeys: [keys[side].pem] }, (client) => {
    connections.add(client);
    client.on('error', () => undefined);
    client.on('close', () => connections.delete(client));
    client.on('authentication', (ctx) => {
      if (ctx.method !== 'password') return ctx.reject();
      stats.passwordAttempts++;
      return ctx.password === PASSWORD ? ctx.accept() : ctx.reject();
    });
    client.on('ready', () =>
      client.on('session', (accept) => {
        const session = accept();
        session.on('pty', (a) => a());
        session.on('shell', (a) => {
          const channel = a();
          channel.on('error', () => undefined);
          channel.write(`${prompt}\r\n`);
          let buffer = '';
          const send = (text: string) => channel.write(text.replace(/\n/g, '\r\n'));
          channel.on('data', (data: Buffer) => {
            buffer += data.toString();
            if (!buffer.includes('\r\n')) return;
            const command = buffer.split('\r\n')[0]!;
            buffer = '';
            stats.commands.push(command);
            onCommand(command);
            if (command === 'screen-length 0 temporary')
              return send(`${command}\nInfo: The configuration takes effect on the current user terminal interface only.\n${prompt}`);
            if (command.startsWith('ping -a ')) return send(ping.endsWith(prompt) ? ping : `${ping.trimEnd()}\n${prompt}`);
            if (command === MAC_COMMAND) {
              if (typeof macReply === 'string') return send(`\n${prompt}${command}\n${macReply}\n\n${prompt}`);
              if ('stall' in macReply) return send(`\n${prompt}${command}\n`);
              if ('closeAfter' in macReply) {
                send(`\n${prompt}${command}\n${macReply.closeAfter}`);
                return channel.end();
              }
              if ('raw' in macReply) return send(macReply.raw);
              return send(`\n${prompt}${command}\n${macReply.body}\n\n${macReply.prompt}`);
            }
            const output = outputs[command];
            return send(output ? output() : `${command}\nError: Unrecognized command found at '^' position.\n${prompt}`);
          });
        });
      }),
    );
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  closers.push(async () => {
    connections.forEach((c) => c.end());
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });
  return { name, port: (server.address() as AddressInfo).port, stats };
}

interface LabOptions {
  local?: MacReply;
  remote?: MacReply;
  operations?: { A?: readonly string[]; B?: readonly string[] };
  password?: string;
  /** A partir deste momento o perfil do PE local passa a esperar OUTRA chave (= chave apresentada diverge so na etapa MAC). */
  localKeyDivergesAfterRemoteCollect?: boolean;
}

const DEFAULT_LOCAL = table([row('0011-2233-4455', 'Eth-Trunk1')]);
const DEFAULT_REMOTE = table([row('0011-2233-4455', LOCAL_LOOPBACK)]);

async function lab(options: LabOptions = {}) {
  let remoteCollected = false;
  const a = await fakeEquipment('A', options.local ?? DEFAULT_LOCAL, () => undefined);
  const b = await fakeEquipment('B', options.remote ?? DEFAULT_REMOTE, (command) => {
    if (command === 'display interface Vlanif1041') remoteCollected = true;
  });
  const record = (id: 'A' | 'B', eq: typeof a, address: string) =>
    ({
      id,
      name: eq.name,
      ip: address,
      managementIp: address,
      vendor: 'Huawei',
      interfaces: [],
      sshEnabled: true,
      ssh: { host: '127.0.0.1', port: eq.port, username: 'reader', credentialConfigured: true },
    }) as unknown as HostRecord;
  const hostA = record('A', a, LOCAL_LOOPBACK);
  const hostB = record('B', b, '10.100.101.255');
  const vsiOf = (host: HostRecord, other: HostRecord, indexed: boolean) =>
    ({
      id: `${host.id}-vsi`,
      hostId: host.id,
      name: VSI,
      rd: '268568:51041',
      signalingType: 'BGP',
      status: 'UP',
      source: 'SNMP',
      lastSeenAt: new Date().toISOString(),
      acs: [{ interfaceName: 'Vlanif1041' }],
      pws: indexed
        ? [{ hostId: host.id, mplsVsiId: `${host.id}-vsi`, vsiName: VSI, remoteIp: other.ip, remoteHostId: other.id, pwId: 25, source: 'SNMP', lastSeenAt: new Date().toISOString() }]
        : [],
    }) as unknown as MplsVsi;
  const va = vsiOf(hostA, hostB, true);
  const vb = vsiOf(hostB, hostA, false);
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
  const hosts = {
    getHost: async (id: string) => [hostA, hostB].find((h) => h.id === id) ?? null,
    listHosts: async () => [hostA, hostB],
    getInterfaceHistory: async () => [],
    getDecryptedSshCredentials: async () => ({ password: options.password ?? PASSWORD }),
  };
  const profile = (id: 'A' | 'B', eq: typeof a): VsiAccessProfile =>
    parseVsiAccessProfile({
      hostId: id,
      endpoint: '127.0.0.1',
      port: eq.port,
      username: 'reader',
      context: null,
      fingerprint: id === 'A' && options.localKeyDivergesAfterRemoteCollect && remoteCollected ? keys.other.fingerprint : keys[id].fingerprint,
      initialPrompt: `<${eq.name}>`,
      expectedPrompt: `<${eq.name}>`,
      routingContext: 'GLOBAL',
      platform: id === 'A' ? 'VRP_V200' : 'YUNSHAN_V600',
      firmwareEvidence: 'laboratorio: equipamento SSH falso',
      vendor: 'HUAWEI',
      disablePagingTemporary: true,
      validFrom: new Date(Date.now() - 60_000).toISOString(),
      expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
      operations: [...(options.operations?.[id] ?? ALL_OPERATIONS)],
    });
  const runner = new InventoryVsiDiagnosticRunner(hosts as never, async () => [profile('A', a), profile('B', b)]);
  const audit: Array<{ hostId: string; command: string }> = [];
  const service = new VsiDiagnosticService(
    hosts,
    {
      listVsis: async (id: string) => (id === 'A' ? [va] : [vb]),
      // Como nas capturas reais: o PE remoto nao expoe PW por SNMP; so a coleta ao vivo comprova a reciprocidade.
      getHostOverview: async (id: string) => (id === 'A' ? overview(va, true) : overview(vb, false)),
    },
    runner,
    (event) => audit.push({ hostId: event.hostId, command: event.command }),
  );
  closers.push(() => service.close());
  const run = async (): Promise<VsiDiagnosticResult> => {
    const job = await service.start('A', va.id, { id: 'u', username: 'u', role: 'ADMIN' });
    for (let n = 0; n < 2000; n++) {
      const result = service.get(job.diagnosticId, 'A', va.id);
      if (result.completedAt) return result;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    throw new Error('diagnostico simulado nao terminou');
  };
  return { a, b, hostA, hostB, runner, audit, run };
}

const endpoint = (r: VsiDiagnosticResult, role: 'LOCAL' | 'REMOTE') => r.macLearning!.endpoints.find((e) => e.role === role)!;
const macChecks = (r: VsiDiagnosticResult) => r.checks.filter((c) => c.category === 'MAC');

/** O que uma coleta MAC quebrada NUNCA pode produzir. */
function expectNoConclusion(r: VsiDiagnosticResult, baseline: VsiDiagnosticResult) {
  const local = endpoint(r, 'LOCAL');
  expect(['COLLECTED', 'EMPTY']).not.toContain(local.state);
  expect(r.macLearning!.comparison).toMatchObject({ state: 'PARTIAL', common: 0, onlyLocal: 0, onlyRemote: 0, commonEntries: [], inconsistencies: [] });
  expect(macChecks(r).every((c) => c.required === false && c.status !== 'FAILED')).toBe(true);
  expect(macChecks(r).find((c) => c.hostId === 'A')!.status).toBe('INSUFFICIENT_DATA');
  expect(r.warnings.filter((w) => w.startsWith('MAC_INCONSISTENCY'))).toEqual([]);
  // O veredito do circuito e o mesmo de uma execucao com MAC saudavel: a falha de coleta MAC nao o altera.
  expect(r.overallStatus).toBe(baseline.overallStatus);
  expect(r.summary).toBe(baseline.summary);
}

/** Cada execucao abre varias sessoes SSH reais em loopback: folga para maquinas carregadas. */
const SLOW = { timeout: 30_000 };

describe('homologacao simulada (servico + runner + SSH reais contra equipamentos falsos)', SLOW, () => {
  let cachedBaseline: VsiDiagnosticResult | null = null;
  const baseline = async () => (cachedBaseline ??= await (await lab()).run());

  it('linha de base: MAC encontrada na VSI nos dois PEs; auditoria = comandos no fio; sem senha no resultado', async () => {
    const l = await lab();
    const r = await l.run();
    expect(r.state).toBe('COMPLETED');
    expect(endpoint(r, 'LOCAL')).toMatchObject({ state: 'COLLECTED', parsedCount: 1, declaredTotal: 1, command: MAC_COMMAND });
    expect(endpoint(r, 'LOCAL').syntax).toEqual({ release: 'S6730 V200R022C00SPC500', status: 'CANDIDATE' });
    expect(endpoint(r, 'REMOTE')).toMatchObject({ state: 'COLLECTED', parsedCount: 1 });
    expect(r.macLearning!.comparison).toMatchObject({ state: 'COMPARED', common: 1 });
    for (const [id, eq] of [['A', l.a], ['B', l.b]] as const) {
      expect(l.audit.filter((e) => e.hostId === id).map((e) => e.command)).toEqual(eq.stats.commands);
      expect(eq.stats.commands.filter((c) => c.startsWith('display mac-address'))).toEqual([MAC_COMMAND]);
      expect(eq.stats.commands.every((c) => /^(?:screen-length 0 temporary$|display |ping -a )/.test(c))).toBe(true);
    }
    expect(JSON.stringify(r)).not.toContain(PASSWORD);
  });

  it('MAC inexistente (total 0) = tabela VAZIA; o MAC presente so no outro PE nao vira falha nem inconsistencia', async () => {
    const r = await (await lab({ local: table([], 0) })).run();
    expect(endpoint(r, 'LOCAL')).toMatchObject({ state: 'EMPTY', declaredTotal: 0, parsedCount: 0, entries: [] });
    expect(r.macLearning!.comparison).toMatchObject({ state: 'COMPARED', common: 0, onlyRemote: 1, inconsistencies: [] });
    expect(r.overallStatus).toBe((await baseline()).overallStatus);
    expect(macChecks(r).every((c) => c.status === 'OK')).toBe(true);
  });

  it('interface (AC) sem aprendizado: tabela so com PW no PE local nao acusa o AC nem altera o veredito', async () => {
    const r = await (await lab({ local: table([row('0011-2233-4466', '10.100.101.255')]) })).run();
    expect(endpoint(r, 'LOCAL').bySource).toEqual([{ learnedFrom: '10.100.101.255', source: 'PW', count: 1 }]);
    expect(r.macLearning!.comparison.inconsistencies).toEqual([]);
    expect(r.overallStatus).toBe((await baseline()).overallStatus);
    expect(r.checks.some((c) => c.status === 'FAILED')).toBe(false);
  });

  it.each([
    ['paginada (More)', `${table([row('0011-2233-4455', 'Eth-Trunk1')], null)}\n  ---- More ----`],
    ['truncada: linhas sem a linha de total', table([row('0011-2233-4455', 'Eth-Trunk1')], null)],
    ['truncada: total declarado maior que as linhas', table([row('0011-2233-4455', 'Eth-Trunk1')], 40)],
    ['comando nao suportado', "                  ^\nError: Unrecognized command found at '^' position."],
    ['permissao insuficiente', 'Error: You do not have permission to run the command or the command is incomplete.'],
    ['permissao negada sem prefixo Error', '% Permission denied.'],
    ['resposta inesperada com a palavra Total', 'Total: 5'],
    ['resposta inesperada com "not found"', 'Info: The VSI was not found.'],
    ['formato desconhecido com contagem terminada em zero', '10 MAC address entries (formato nao homologado)'],
    ['linhas de VLAN (nao sao da VSI)', table(['0011-2233-4455 1041/-/-     GE0/0/1  dynamic   '])],
    ['linhas de outra VSI', table([row('0011-2233-4455', 'Eth-Trunk1', 'OUTRA-VSI')])],
    ['resposta vazia', ''],
  ])('nenhuma conclusao quando a resposta e %s', async (_label, local) => {
    const base = await baseline();
    const r = await (await lab({ local })).run();
    expectNoConclusion(r, base);
    expect(endpoint(r, 'REMOTE').state).toBe('COLLECTED');
  });

  it.each([
    ['saida acima do limite de bytes', table(Array.from({ length: 1500 }, (_, i) => row(`0000-0000-${i.toString(16).padStart(4, '0')}`, 'Eth-Trunk1'))), 'TRUNCATED', 'MAC_OUTPUT_LIMIT'],
    ['canal encerrado no meio da saida', { closeAfter: row('0011-2233-4455', 'Eth-Trunk1') }, 'ERROR', 'SSH_DIAGNOSTIC_INCOMPLETE'],
    ['prompt diferente do perfil', { prompt: '<OUTRO-EQUIPAMENTO>', body: table([], 0) }, 'ERROR', 'SSH_DIAGNOSTIC_CONTEXT_MISMATCH'],
    ['pedido de senha no meio da sessao', { raw: 'Password:' }, 'ERROR', 'DEVICE_ERROR_OR_PAGING'],
  ] as const)('nenhuma conclusao: %s', async (_label, local, state, reason) => {
    const base = await baseline();
    const r = await (await lab({ local: local as MacReply })).run();
    expectNoConclusion(r, base);
    expect(endpoint(r, 'LOCAL')).toMatchObject({ state, reason, entries: [] });
  });

  it('erro de CLI (sintaxe ou permissao) informa as hipoteses, sem afirmar a causa que nao foi observada', async () => {
    const r = await (await lab({ local: 'Error: You do not have permission to run the command or the command is incomplete.' })).run();
    expect(endpoint(r, 'LOCAL').message).toMatch(/permissão/i);
    expect(endpoint(r, 'LOCAL').message).toMatch(/sintaxe/i);
    expect(endpoint(r, 'LOCAL').message).toMatch(/Não se conclui nada sobre o circuito/);
  });

  it.each([
    ['comando nao reconhecido', "                  ^\nError: Unrecognized command found at '^' position.", 'UNSUPPORTED', 'DEVICE_REJECTED_COMMAND'],
    ['permissao negada', 'Error: Permission denied.', 'NOT_AUTHORIZED', 'DEVICE_PERMISSION_DENIED'],
    ['erro do proprio equipamento', 'Error: The VSI does not exist.', 'ERROR', 'DEVICE_ERROR'],
    ['paginacao', `${table([row('0011-2233-4455', 'Eth-Trunk1')], null)}\n  ---- More ----`, 'TRUNCATED', 'MAC_PAGED'],
  ])('sessao interrompida por %s: estado proprio e resposta preservada como evidencia incompleta', async (_label, local, state, reason) => {
    const r = await (await lab({ local })).run();
    expect(endpoint(r, 'LOCAL')).toMatchObject({ state, reason, entries: [], command: MAC_COMMAND });
    const kept = r.evidence.filter((e) => e.hostId === 'A' && e.command === MAC_COMMAND);
    expect(kept).toHaveLength(1);
    expect(kept[0]).toMatchObject({ complete: false, errorCode: 'SSH_DIAGNOSTIC_INTERACTION_OR_ERROR' });
    expect(kept[0]!.output.length).toBeGreaterThan(0);
    expect(endpoint(r, 'LOCAL').evidenceId).toBe(kept[0]!.id);
    expect(JSON.stringify(r)).not.toContain(PASSWORD);
  });

  it('perfil sem a operacao MAC (producao hoje): nenhum comando MAC no fio, estado NOT_AUTHORIZED e veredito igual', async () => {
    const six = ALL_OPERATIONS.filter((o) => o !== 'MAC');
    const l = await lab({ operations: { A: six, B: six } });
    const r = await l.run();
    expect(r.macLearning!.endpoints.map((e) => [e.state, e.reason, e.command])).toEqual([
      ['NOT_AUTHORIZED', 'PROFILE_LACKS_MAC', null],
      ['NOT_AUTHORIZED', 'PROFILE_LACKS_MAC', null],
    ]);
    expect([...l.a.stats.commands, ...l.b.stats.commands].some((c) => c.includes('mac-address'))).toBe(false);
    expect(r.overallStatus).toBe((await baseline()).overallStatus);
  });

  it('um so equipamento autorizado: o comando MAC vai apenas a ele; o outro fica NOT_AUTHORIZED e nao ha comparacao', async () => {
    const six = ALL_OPERATIONS.filter((o) => o !== 'MAC');
    const l = await lab({ operations: { B: six } });
    const r = await l.run();
    expect(endpoint(r, 'LOCAL').state).toBe('COLLECTED');
    expect(endpoint(r, 'REMOTE')).toMatchObject({ state: 'NOT_AUTHORIZED', command: null });
    expect(l.b.stats.commands.some((c) => c.includes('mac-address'))).toBe(false);
    expect(r.macLearning!.comparison).toMatchObject({ state: 'PARTIAL', common: 0, inconsistencies: [] });
  });

  it('credencial invalida: nenhum comando enviado, sem secao MAC e sem diagnostico positivo', async () => {
    const l = await lab({ password: 'senha-errada' });
    const r = await l.run();
    expect(l.a.stats.commands).toEqual([]);
    expect(l.b.stats.commands).toEqual([]);
    expect(r.overallStatus).toBe('INSUFFICIENT_DATA');
    expect(r.macLearning).toBeUndefined();
    expect(JSON.stringify(r)).not.toContain('senha-errada');
  });

  it('chave de host divergente na etapa MAC: interrompe antes da senha e o resultado DIZ que foi a chave', async () => {
    const l = await lab({ localKeyDivergesAfterRemoteCollect: true });
    const r = await l.run();
    // So a coleta principal autenticou no PE local; a sessao MAC foi recusada no handshake.
    expect(l.a.stats.passwordAttempts).toBe(1);
    expect(l.a.stats.commands.some((c) => c.includes('mac-address') || c.startsWith('ping '))).toBe(false);
    expect(r.overallStatus).toBe('INSUFFICIENT_DATA');
    expect(r.macLearning).toBeUndefined();
    const alert = r.checks.find((c) => c.message.includes('SSH_DIAGNOSTIC_HOST_KEY_MISMATCH'))!;
    expect(alert).toMatchObject({ hostId: 'A', status: 'INSUFFICIENT_DATA' });
    expect(alert.message).toContain(LOCAL);
  });
});

describe('homologacao simulada: runner real direto (limite de tempo, chave e credencial)', SLOW, () => {
  const collect = async (l: Awaited<ReturnType<typeof lab>>, timeoutMs = 4000) => {
    const sent: string[] = [];
    const seen: string[] = [];
    const error = await l.runner
      .collectMac(l.hostA, VSI, new AbortController().signal, (c) => sent.push(c), (o) => seen.push(o.command), timeoutMs)
      .then(() => null, (e: Error) => e.message);
    return { error, sent, seen };
  };

  it('tempo esgotado: SSH_DIAGNOSTIC_TIMEOUT e nenhuma saida entregue como concluida', async () => {
    const l = await lab({ local: { stall: true } });
    const { error, sent, seen } = await collect(l, 3000);
    expect(error).toBe('SSH_DIAGNOSTIC_TIMEOUT');
    expect(sent).toEqual(['screen-length 0 temporary', MAC_COMMAND]);
    expect(seen).toEqual(['screen-length 0 temporary']);
  });

  it('chave de host divergente: recusada no handshake, sem tentativa de senha', async () => {
    const l = await lab({ localKeyDivergesAfterRemoteCollect: true });
    await l.run(); // arma a divergencia (coleta do PE remoto concluida)
    const before = l.a.stats.passwordAttempts;
    const { error, sent } = await collect(l);
    expect(error).toBe('SSH_DIAGNOSTIC_HOST_KEY_MISMATCH');
    expect(sent).toEqual([]);
    expect(l.a.stats.passwordAttempts).toBe(before);
  });

  it('credencial invalida: falha de autenticacao sem comando e sem a senha na mensagem', async () => {
    const l = await lab({ password: 'senha-errada' });
    const { error, sent } = await collect(l);
    expect(error).toBe('SSH authentication failed');
    expect(sent).toEqual([]);
  });
});
