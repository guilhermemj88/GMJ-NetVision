import { createHash, generateKeyPairSync } from 'node:crypto';
import { mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import Fastify from 'fastify';
import { Server, utils, type Connection } from 'ssh2';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AuthUser, HostRecord } from '@gmj/shared';
import { SshClientImpl } from '../../ssh/ssh-client-impl';
import { InventoryVsiDiagnosticRunner, parseVsiAccessProfile, readVsiAccessProfiles } from '../vsi-diagnostic-ssh';
import { registerVsiDiagnosticBatchRoutes, vsiDiagnosticHostKeyPolicy } from '../../../vsi-diagnostic-batch-routes';
import { readEffectiveVsiAccessProfiles } from './effective-profiles';
import { HUMAN_BATCH_BASE_OPERATIONS, HUMAN_BATCH_OPERATIONS } from './eligibility';
import { buildBatchPlan, type KnownHostKeyInfo } from './plan';
import { BatchError, VsiDiagnosticBatchStore, type HostKeySecurityAlert } from './store';
import { FP_A, FP_B, SYS_S6730_R22, mkHost, okFacts } from './test-support';

const closers: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const c of closers.splice(0).reverse()) await c();
});
const tmp = (p: string) => mkdtempSync(join(tmpdir(), p));
const sha = (path: string) => createHash('sha256').update(readFileSync(path)).digest('hex');
const winFs = process.platform === 'win32';

// ------------------------------------------------------------------------------------------------ servidor SSH local de teste
const newKey = () => {
  const pem = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ type: 'pkcs1', format: 'pem' });
  const parsed = utils.parseKey(pem);
  if (parsed instanceof Error || Array.isArray(parsed)) throw new Error('chave de teste invalida');
  return { pem, fingerprint: 'SHA256:' + createHash('sha256').update(parsed.getPublicSSH()).digest('base64').replace(/=+$/, '') };
};
const KEY_1 = newKey();
const KEY_2 = newKey();

async function sshServer(key: { pem: string | Buffer }, port = 0) {
  const connections = new Set<Connection>();
  let authentications = 0;
  const ssh = new Server({ hostKeys: [key.pem] }, (client) => {
    connections.add(client);
    client.on('error', () => undefined);
    client.on('close', () => connections.delete(client));
    client.on('authentication', (ctx) => {
      if (ctx.method === 'password') authentications++; // o ssh2 tenta 'none' antes: so a SENHA conta
      if (ctx.method === 'password' && ctx.password === 'unit-secret') ctx.accept();
      else ctx.reject();
    });
    client.on('ready', () =>
      client.on('session', (accept) => {
        const session = accept();
        session.on('pty', (a) => a());
        session.on('shell', (a) => {
          const channel = a();
          channel.on('error', () => undefined);
          channel.write('<UNIT>\r\n');
          let buffer = '';
          channel.on('data', (data: Buffer) => {
            buffer += data.toString();
            if (!buffer.includes('\r\n')) return;
            const command = buffer.split('\r\n')[0]!;
            buffer = '';
            channel.write(command + '\r\nUNIT OUTPUT\r\n<UNIT>\r\n');
          });
        });
      }),
    );
  });
  await new Promise<void>((resolve) => ssh.listen(port, '127.0.0.1', resolve));
  const closeServer = async () => {
    connections.forEach((c) => c.end());
    await new Promise<void>((resolve) => ssh.close(() => resolve()));
  };
  closers.push(closeServer);
  return { port: (ssh.address() as AddressInfo).port, authentications: () => authentications, close: closeServer };
}

type Store = VsiDiagnosticBatchStore;
/** Conecta com o cliente SSH REAL usando o armazem TOFU como verificador (mesma ligacao do runner). */
async function connectTofu(store: Store, hostId: string, port: number, endpoint = '127.0.0.1') {
  const client = new SshClientImpl({
    port,
    username: 'unit',
    password: 'unit-secret',
    contextCommand: null,
    readyTimeout: 2000,
    shellTimeoutMs: 2000,
    diagnostic: {
      hostKeyTrust: { verifyOrRecord: (presented) => store.verifyOrRecord({ hostId, endpoint, port, ...presented }) },
      initialPrompt: '<UNIT>',
      expectedPrompt: '<UNIT>',
      allowedCommands: ['display mpls ldp'],
      outputBytes: 131072,
      signal: new AbortController().signal,
      onCommand: () => undefined,
    },
  });
  return client.execute(endpoint, ['display mpls ldp']);
}

/** Lote com UM perfil TOFU ATIVO para o host/endpoint/porta (aprovado pelo mesmo caminho de producao: plano -> approve). */
async function storeWithTofuProfile(hostId: string, port: number, opts: { alerts?: HostKeySecurityAlert[]; denied?: string[] } = {}) {
  const dir = tmp('vsi-tofu-');
  const store = new VsiDiagnosticBatchStore(dir, {
    isHostDenied: (id) => (opts.denied ?? []).includes(id),
    onSecurityAlert: (a) => opts.alerts?.push(a),
  });
  const host = mkHost(hostId, { ip: '127.0.0.1', name: `PE-${hostId}`, ssh: { host: '127.0.0.1', port, username: 'reader', credentialConfigured: true, authenticationType: 'PASSWORD', contextCommand: null } });
  const plan = buildBatchPlan({
    hosts: [host],
    facts: () => okFacts(SYS_S6730_R22),
    ctx: { denied: new Set(), now: Date.now() },
    manualProfiles: [],
    batchProfiles: [],
    trustedKeys: [],
    hostKeyPolicy: 'TOFU',
    knownHostKeys: [],
    ttlDays: 7,
  });
  await store.approve({ plan, planHash: plan.planHash, hostIds: [hostId], approvedBy: 'admin', reason: 'Lote TOFU de teste unitario' });
  return { store, dir, host };
}

// ------------------------------------------------------------------------------------------------ perfil
describe('TOFU: schema do perfil', () => {
  const base = (over: Record<string, unknown>) => ({
    hostId: 'h', endpoint: '10.0.0.1', port: 2222, username: 'u', context: null, initialPrompt: '<A>', expectedPrompt: '<A>', routingContext: 'GLOBAL', platform: 'VRP_V200', firmwareEvidence: 'x', vendor: 'HUAWEI',
    disablePagingTemporary: true, validFrom: new Date().toISOString(), expiresAt: new Date(Date.now() + 86_400_000).toISOString(), operations: [...HUMAN_BATCH_OPERATIONS], ...over,
  });
  it('exige EXATAMENTE um entre chave fixada e TOFU', () => {
    expect(parseVsiAccessProfile(base({ fingerprint: FP_A })).fingerprint).toBe(FP_A);
    expect(parseVsiAccessProfile(base({ hostKeyPolicy: 'TOFU' })).hostKeyPolicy).toBe('TOFU');
    expect(() => parseVsiAccessProfile(base({}))).toThrow();
    expect(() => parseVsiAccessProfile(base({ fingerprint: FP_A, hostKeyPolicy: 'TOFU' }))).toThrow();
    expect(() => parseVsiAccessProfile(base({ hostKeyPolicy: 'ANY' }))).toThrow();
  });
  it('o arquivo MANUAL nunca aceita TOFU (perfil sem chave fixada derruba a leitura, como qualquer perfil inválido)', async () => {
    const file = join(tmp('vsi-manual-'), 'p.json');
    writeFileSync(file, JSON.stringify({ profiles: [base({ hostKeyPolicy: 'TOFU' })] }), { mode: 0o600 });
    expect(await readVsiAccessProfiles(file)).toEqual([]);
    writeFileSync(file, JSON.stringify({ profiles: [base({ fingerprint: FP_A })] }), { mode: 0o600 });
    expect((await readVsiAccessProfiles(file)).map((p) => p.hostId)).toEqual(['h']);
  });
});

// ------------------------------------------------------------------------------------------------ plano
describe('TOFU: plano e aprovação do lote', () => {
  const mk = (id: string, ip: string) => mkHost(id, { ip, name: `PE-${id}` });
  const input = (hosts: ReturnType<typeof mk>[], over: Record<string, unknown> = {}) => ({
    hosts,
    facts: () => okFacts(SYS_S6730_R22),
    ctx: { denied: new Set<string>(['F1A']), now: Date.now() },
    manualProfiles: [],
    batchProfiles: [],
    trustedKeys: [],
    ttlDays: 7,
    ...over,
  });
  it('padrão da biblioteca (CONFIRMED) continua exigindo confirmação; TOFU ativa na aprovação sem pré-captura', () => {
    const hosts = [mk('a', '10.0.0.1')];
    expect(buildBatchPlan(input(hosts)).items[0]).toMatchObject({ action: 'GRANT', activation: 'PENDING_HOST_KEY', hostKey: { state: 'NEEDS_CONFIRMATION' } });
    const tofu = buildBatchPlan(input(hosts, { hostKeyPolicy: 'TOFU' }));
    expect(tofu.items[0]).toMatchObject({ action: 'GRANT', activation: 'ACTIVE_ON_APPROVAL', hostKey: { state: 'TOFU', fingerprint: null, source: null } });
    expect(tofu.summary.hostKeyTofu).toBe(1);
    expect(tofu.summary.hostKeyNeedsConfirmation).toBe(0);
  });
  it('chave confiável de outra fonte continua valendo (pin); fontes DIVERGENTES exigem confirmação mesmo em TOFU', () => {
    const h = mk('a', '10.0.0.1');
    const trusted = (fp: string, source: 'MCP_PROFILE' | 'H2_POLICY_PIN') => ({ hostId: 'a', endpoint: '10.0.0.1', port: h.ssh!.port, fingerprint: fp, source });
    expect(buildBatchPlan(input([h], { hostKeyPolicy: 'TOFU', trustedKeys: [trusted(FP_A, 'MCP_PROFILE')] })).items[0]!.hostKey).toMatchObject({ state: 'TRUSTED', fingerprint: FP_A });
    const diverge = buildBatchPlan(input([h], { hostKeyPolicy: 'TOFU', trustedKeys: [trusted(FP_A, 'MCP_PROFILE'), trusted(FP_B, 'H2_POLICY_PIN')] })).items[0]!;
    expect(diverge.hostKey.state).toBe('NEEDS_CONFIRMATION');
    expect(diverge.activation).toBe('PENDING_HOST_KEY');
  });
  it('chave TOFU registrada para OUTRO endpoint nunca religa sozinha (exige revogação/confirmação)', () => {
    const h = mk('a', '10.0.0.9');
    const known: KnownHostKeyInfo[] = [{ hostId: 'a', endpoint: '10.0.0.1', port: h.ssh!.port, fingerprint: FP_A, firstSeenAt: '2026-11-25T00:00:00.000Z', mismatches: 0 }];
    const item = buildBatchPlan(input([h], { hostKeyPolicy: 'TOFU', knownHostKeys: known })).items[0]!;
    expect(item.hostKey.state).toBe('NEEDS_CONFIRMATION');
    expect(item.activation).toBe('PENDING_HOST_KEY');
    expect(item.hostKey.note).toMatch(/OUTRO endpoint/);
  });
  it('planHash NÃO muda quando a chave é aprendida (revisões dos demais equipamentos não ficam obsoletas), mas muda com a política', () => {
    const h = mk('a', '10.0.0.1');
    const fresh = buildBatchPlan(input([h], { hostKeyPolicy: 'TOFU' }));
    const learned = buildBatchPlan(input([h], { hostKeyPolicy: 'TOFU', knownHostKeys: [{ hostId: 'a', endpoint: '10.0.0.1', port: h.ssh!.port, fingerprint: FP_A, firstSeenAt: '2026-11-25T00:00:00.000Z', mismatches: 0 }] }));
    expect(learned.planHash).toBe(fresh.planHash);
    expect(buildBatchPlan(input([h])).planHash).not.toBe(fresh.planHash);
  });
  it('F1A segue excluída em TOFU (nenhum perfil, nenhuma ação)', () => {
    const plan = buildBatchPlan(input([mk('F1A', '10.0.0.4')], { hostKeyPolicy: 'TOFU', facts: () => okFacts(SYS_S6730_R22, { autoMitigation: true }) }));
    expect(plan.items[0]).toMatchObject({ action: 'EXCLUDED', activation: 'NONE', draft: null });
  });
  it('política: TOFU é o padrão do lote; CONFIRMED por variável de ambiente', () => {
    expect(vsiDiagnosticHostKeyPolicy({} as NodeJS.ProcessEnv)).toBe('TOFU');
    expect(vsiDiagnosticHostKeyPolicy({ VSI_DIAGNOSTIC_HOST_KEY_POLICY: 'confirmed' } as NodeJS.ProcessEnv)).toBe('CONFIRMED');
    expect(vsiDiagnosticHostKeyPolicy({ VSI_DIAGNOSTIC_HOST_KEY_POLICY: 'qualquer' } as NodeJS.ProcessEnv)).toBe('TOFU');
  });
  it('aprovação em lote de equipamentos SEM chave prévia: perfis TOFU ativos de uma vez (sem fingerprint) e perfil manual intocado', async () => {
    const dir = tmp('vsi-tofu-approve-');
    const manualFile = join(tmp('vsi-manual-'), 'm.json');
    writeFileSync(manualFile, JSON.stringify({ profiles: [] }), { mode: 0o600 });
    const store = new VsiDiagnosticBatchStore(dir);
    const hosts = ['a', 'b', 'c'].map((id, i) => mk(id, `10.0.1.${i + 1}`));
    const plan = buildBatchPlan(input(hosts, { hostKeyPolicy: 'TOFU' }));
    const before = sha(manualFile);
    const record = await store.approve({ plan, planHash: plan.planHash, hostIds: ['a', 'b', 'c'], approvedBy: 'admin', reason: 'Autorização em lote de teste' });
    expect(record.hosts.map((h) => [h.state, h.hostKey.source, h.hostKey.fingerprint])).toEqual([['ACTIVE', 'TOFU', null], ['ACTIVE', 'TOFU', null], ['ACTIVE', 'TOFU', null]]);
    const profiles = await store.readProfiles();
    expect(profiles).toHaveLength(3);
    expect(profiles.every((p) => p.hostKeyPolicy === 'TOFU' && p.fingerprint === undefined && p.operations.join() === HUMAN_BATCH_BASE_OPERATIONS.join())).toBe(true);
    expect(sha(manualFile)).toBe(before);
    expect(await store.verifyAuditChain()).toBe(true);
  });
});

// ------------------------------------------------------------------------------------------------ armazém
describe('TOFU: armazém de chaves de host', () => {
  it('1ª vez grava presa a host+endpoint+porta; depois só a idêntica é aceita; nunca atualiza sozinho', async () => {
    const alerts: HostKeySecurityAlert[] = [];
    const { store, dir } = await storeWithTofuProfile('h1', 2222, { alerts });
    const id = { hostId: 'h1', endpoint: '127.0.0.1', port: 2222, algorithm: 'ssh-rsa' };
    expect(await store.verifyOrRecord({ ...id, fingerprint: FP_A })).toBe('RECORDED');
    expect(await store.verifyOrRecord({ ...id, fingerprint: FP_A })).toBe('MATCH');
    const keysFile = join(dir, 'host-keys.json');
    const hash = sha(keysFile);
    expect(await store.verifyOrRecord({ ...id, fingerprint: FP_A })).toBe('MATCH');
    expect(sha(keysFile)).toBe(hash); // MATCH nao escreve nada
    expect(await store.readKnownHostKeys()).toMatchObject([{ hostId: 'h1', endpoint: '127.0.0.1', port: 2222, fingerprint: FP_A, algorithm: 'ssh-rsa', mismatches: 0 }]);
    expect(alerts).toEqual([]);
    if (!winFs) expect(statSync(keysFile).mode & 0o777).toBe(0o600);
  });

  it('chave DIFERENTE: bloqueia, registra alerta (auditoria + callback) e NUNCA troca a chave gravada', async () => {
    const alerts: HostKeySecurityAlert[] = [];
    const { store } = await storeWithTofuProfile('h1', 2222, { alerts });
    const id = { hostId: 'h1', endpoint: '127.0.0.1', port: 2222, algorithm: 'ssh-rsa' };
    await store.verifyOrRecord({ ...id, fingerprint: FP_A });
    expect(await store.verifyOrRecord({ ...id, fingerprint: FP_B })).toBe('MISMATCH');
    expect(await store.verifyOrRecord({ ...id, fingerprint: FP_B })).toBe('MISMATCH'); // repetir NAO "aprende" a nova
    expect(await store.verifyOrRecord({ ...id, fingerprint: FP_A })).toBe('MATCH'); // a gravada continua valendo
    const [known] = await store.readKnownHostKeys();
    expect(known).toMatchObject({ fingerprint: FP_A, mismatches: 2, lastMismatchFingerprint: FP_B });
    expect(alerts).toHaveLength(2);
    expect(alerts[0]).toMatchObject({ kind: 'HOST_KEY_CHANGED', hostId: 'h1', expectedFingerprint: FP_A, presentedFingerprint: FP_B });
    const audit = await store.auditTrail();
    expect(audit.filter((e) => e.action === 'HOST_KEY_ALERT')).toHaveLength(2);
    expect(audit.find((e) => e.action === 'HOST_KEY_ALERT')).toMatchObject({ severity: 'SECURITY', kind: 'HOST_KEY_CHANGED' });
    expect(audit.filter((e) => e.action === 'HOST_KEY_FIRST_USE')).toHaveLength(1);
    expect(await store.verifyAuditChain()).toBe(true);
  });

  it('mesma chave em OUTRO endpoint/porta: bloqueia (ENDPOINT_MISMATCH) e alerta; não religa', async () => {
    const alerts: HostKeySecurityAlert[] = [];
    const { store } = await storeWithTofuProfile('h1', 2222, { alerts });
    await store.verifyOrRecord({ hostId: 'h1', endpoint: '127.0.0.1', port: 2222, algorithm: 'ssh-rsa', fingerprint: FP_A });
    expect(await store.verifyOrRecord({ hostId: 'h1', endpoint: '127.0.0.1', port: 2223, algorithm: 'ssh-rsa', fingerprint: FP_A })).toBe('ENDPOINT_MISMATCH');
    expect(await store.verifyOrRecord({ hostId: 'h1', endpoint: '10.9.9.9', port: 2222, algorithm: 'ssh-rsa', fingerprint: FP_A })).toBe('ENDPOINT_MISMATCH');
    expect(alerts.map((a) => a.kind)).toEqual(['HOST_KEY_ENDPOINT_CHANGED', 'HOST_KEY_ENDPOINT_CHANGED']);
    expect((await store.readKnownHostKeys())[0]).toMatchObject({ endpoint: '127.0.0.1', port: 2222, fingerprint: FP_A });
  });

  it('só aprende chave de equipamento com perfil TOFU ATIVO do lote; F1A/excluído e perfil expirado/revertido são recusados', async () => {
    const { store } = await storeWithTofuProfile('h1', 2222, { denied: ['F1A'] });
    const id = { endpoint: '127.0.0.1', port: 2222, algorithm: 'ssh-rsa', fingerprint: FP_A };
    await expect(store.verifyOrRecord({ ...id, hostId: 'outro' })).rejects.toMatchObject({ code: 'HOST_KEY_NOT_AUTHORIZED' });
    await expect(store.verifyOrRecord({ ...id, hostId: 'F1A' })).rejects.toMatchObject({ code: 'HOST_DENIED' });
    await expect(store.verifyOrRecord({ ...id, hostId: 'h1', port: 2299 })).rejects.toMatchObject({ code: 'HOST_KEY_NOT_AUTHORIZED' }); // outro endpoint/porta
    await expect(store.verifyOrRecord({ ...id, hostId: 'h1', now: Date.now() + 30 * 86_400_000 })).rejects.toMatchObject({ code: 'HOST_KEY_NOT_AUTHORIZED' }); // perfil expirado
    const [batch] = await store.list();
    await store.revert({ batchId: batch!.batchId, revertedBy: 'admin', reason: 'Reversão do lote de teste' });
    await expect(store.verifyOrRecord({ ...id, hostId: 'h1' })).rejects.toMatchObject({ code: 'HOST_KEY_NOT_AUTHORIZED' });
    expect(await store.readKnownHostKeys()).toEqual([]);
  });

  it('arquivo de chaves corrompido NÃO vira "nenhuma chave" (não reabre o TOFU): falha fechada', async () => {
    const { store, dir } = await storeWithTofuProfile('h1', 2222);
    const id = { hostId: 'h1', endpoint: '127.0.0.1', port: 2222, algorithm: 'ssh-rsa', fingerprint: FP_A };
    await store.verifyOrRecord(id);
    writeFileSync(join(dir, 'host-keys.json'), '{corrompido');
    await expect(store.verifyOrRecord({ ...id, fingerprint: FP_B })).rejects.toThrow('HOST_KEY_STORE_CORRUPT');
  });

  it('duas primeiras conexões simultâneas com chaves diferentes: exatamente uma é gravada, a outra é MISMATCH', async () => {
    const { store } = await storeWithTofuProfile('h1', 2222);
    const id = { hostId: 'h1', endpoint: '127.0.0.1', port: 2222, algorithm: 'ssh-rsa' };
    const verdicts = await Promise.all([store.verifyOrRecord({ ...id, fingerprint: FP_A }), store.verifyOrRecord({ ...id, fingerprint: FP_B })]);
    expect(verdicts.filter((v) => v === 'RECORDED')).toHaveLength(1);
    expect(verdicts.filter((v) => v === 'MISMATCH')).toHaveLength(1);
    expect(await store.readKnownHostKeys()).toHaveLength(1);
  });

  it('revogação é EXPLÍCITA (justificativa, auditoria) e só então a chave nova é aprendida', async () => {
    const { store } = await storeWithTofuProfile('h1', 2222);
    const id = { hostId: 'h1', endpoint: '127.0.0.1', port: 2222, algorithm: 'ssh-rsa' };
    await store.verifyOrRecord({ ...id, fingerprint: FP_A });
    await expect(store.revokeKnownHostKey({ hostId: 'h1', revokedBy: 'admin', reason: 'curto' })).rejects.toMatchObject({ code: 'REASON_REQUIRED' });
    await expect(store.revokeKnownHostKey({ hostId: 'nada', revokedBy: 'admin', reason: 'Equipamento substituído em campo' })).rejects.toMatchObject({ code: 'HOST_KEY_NOT_FOUND' });
    expect(await store.verifyOrRecord({ ...id, fingerprint: FP_B })).toBe('MISMATCH');
    await store.revokeKnownHostKey({ hostId: 'h1', revokedBy: 'admin', reason: 'Equipamento substituído em campo' });
    expect(await store.verifyOrRecord({ ...id, fingerprint: FP_B })).toBe('RECORDED');
    expect((await store.auditTrail()).some((e) => e.action === 'HOST_KEY_REVOKED' && e.actor === 'admin' && e.fingerprint === FP_A)).toBe(true);
    expect(await store.verifyAuditChain()).toBe(true);
  });

  it('reverter o lote NÃO esquece a chave aprendida (nova concessão continua exigindo a mesma chave)', async () => {
    const { store } = await storeWithTofuProfile('h1', 2222);
    const id = { hostId: 'h1', endpoint: '127.0.0.1', port: 2222, algorithm: 'ssh-rsa' };
    await store.verifyOrRecord({ ...id, fingerprint: FP_A });
    const [batch] = await store.list();
    await store.revert({ batchId: batch!.batchId, revertedBy: 'admin', reason: 'Reversão do lote de teste' });
    expect((await store.readKnownHostKeys())[0]!.fingerprint).toBe(FP_A);
  });
});

// ------------------------------------------------------------------------------------------------ cliente SSH real + armazém real
describe('TOFU: handshake SSH real (servidor local) — a senha só é apresentada com chave aceita', () => {
  it('1ª conexão grava e prossegue; 2ª idêntica prossegue; chave trocada na MESMA porta é bloqueada ANTES da senha e gera alerta', async () => {
    const a = await sshServer(KEY_1);
    const alerts: HostKeySecurityAlert[] = [];
    const { store } = await storeWithTofuProfile('h1', a.port, { alerts });

    const first = await connectTofu(store, 'h1', a.port);
    expect(first[0]!.stdout).toContain('UNIT OUTPUT');
    expect(a.authentications()).toBe(1);
    expect((await store.readKnownHostKeys())[0]).toMatchObject({ fingerprint: KEY_1.fingerprint, algorithm: 'ssh-rsa', port: a.port });

    await connectTofu(store, 'h1', a.port); // identica
    expect(a.authentications()).toBe(2);

    await a.close(); // "mesmo equipamento" volta com OUTRA chave no mesmo endpoint:porta
    const b = await sshServer(KEY_2, a.port);
    await expect(connectTofu(store, 'h1', a.port)).rejects.toThrow('SSH_DIAGNOSTIC_HOST_KEY_MISMATCH');
    expect(b.authentications()).toBe(0); // a senha NUNCA foi apresentada ao impostor
    expect(alerts).toMatchObject([{ kind: 'HOST_KEY_CHANGED', hostId: 'h1', expectedFingerprint: KEY_1.fingerprint, presentedFingerprint: KEY_2.fingerprint }]);
    expect((await store.readKnownHostKeys())[0]).toMatchObject({ fingerprint: KEY_1.fingerprint, mismatches: 1 }); // nao foi atualizada
  });

  it('porta/endpoint diferente do registrado: bloqueado antes da senha', async () => {
    const a = await sshServer(KEY_1);
    const { store } = await storeWithTofuProfile('h1', a.port);
    await connectTofu(store, 'h1', a.port);
    const other = await sshServer(KEY_1); // mesma chave, outra porta
    await expect(connectTofu(store, 'h1', other.port)).rejects.toThrow(/SSH_DIAGNOSTIC_HOST_KEY_(MISMATCH|STORE_UNAVAILABLE)/);
    expect(other.authentications()).toBe(0);
  });

  it('armazém indisponível/corrompido: recusa a conexão (fail-closed) antes da senha', async () => {
    const a = await sshServer(KEY_1);
    const { store, dir } = await storeWithTofuProfile('h1', a.port);
    await connectTofu(store, 'h1', a.port);
    writeFileSync(join(dir, 'host-keys.json'), '###');
    await expect(connectTofu(store, 'h1', a.port)).rejects.toThrow('SSH_DIAGNOSTIC_HOST_KEY_STORE_UNAVAILABLE');
    expect(a.authentications()).toBe(1); // so a conexao inicial
  });

  it('fingerprint fixada (caminho do MCP/manual) segue idêntica: aceita a chave certa e bloqueia a errada, sem armazém', async () => {
    const s = await sshServer(KEY_1);
    const run = (fingerprint: string) =>
      new SshClientImpl({ port: s.port, username: 'unit', password: 'unit-secret', readyTimeout: 2000, shellTimeoutMs: 2000, diagnostic: { fingerprint, initialPrompt: '<UNIT>', expectedPrompt: '<UNIT>', allowedCommands: ['display mpls ldp'], outputBytes: 131072, signal: new AbortController().signal, onCommand: () => undefined } }).execute('127.0.0.1', ['display mpls ldp']);
    await expect(run(KEY_1.fingerprint)).resolves.toBeDefined();
    await expect(run(KEY_2.fingerprint)).rejects.toThrow('SSH_DIAGNOSTIC_HOST_KEY_MISMATCH');
  });

  it('política do cliente: pin E TOFU ao mesmo tempo, ou nenhum dos dois, é recusado', async () => {
    const s = await sshServer(KEY_1);
    const base = { initialPrompt: '<UNIT>', expectedPrompt: '<UNIT>', allowedCommands: ['display mpls ldp'], outputBytes: 1024, signal: new AbortController().signal, onCommand: () => undefined };
    const trust = { verifyOrRecord: async () => 'MATCH' as const };
    const go = (diagnostic: object) => new SshClientImpl({ port: s.port, username: 'unit', password: 'unit-secret', diagnostic: diagnostic as never }).execute('127.0.0.1', ['display mpls ldp']);
    await expect(go({ ...base, fingerprint: KEY_1.fingerprint, hostKeyTrust: trust })).rejects.toThrow('SSH_DIAGNOSTIC_POLICY_BLOCKED');
    await expect(go({ ...base })).rejects.toThrow('SSH_DIAGNOSTIC_POLICY_BLOCKED');
    expect(s.authentications()).toBe(0);
  });
});

// ------------------------------------------------------------------------------------------------ runner / rotas
describe('TOFU: runner e rotas', () => {
  const admin: AuthUser = { id: 'u-admin', username: 'admin', email: 'a@x.invalid', name: 'Admin', role: 'ADMIN' };

  it('runner: perfil TOFU sem armazém NUNCA conecta e falha ANTES de abrir o cofre de credenciais', async () => {
    const { store, host } = await storeWithTofuProfile('h1', 2222);
    const decrypt = vi.fn(async () => ({ password: 'NAO-DEVE-SER-LIDA' }));
    const hosts = { getHost: async () => host as unknown as HostRecord, getDecryptedSshCredentials: decrypt } as never;
    const profiles = () => store.readProfiles();
    const op = { kind: 'VERSION' } as const;
    const without = new InventoryVsiDiagnosticRunner(hosts, profiles);
    await expect(without.validate(host as unknown as HostRecord, new AbortController().signal)).rejects.toThrow('HOST_KEY_TRUST_UNAVAILABLE');
    await expect(without.run(host as unknown as HostRecord, op, new AbortController().signal, () => undefined)).rejects.toThrow('HOST_KEY_TRUST_UNAVAILABLE');
    expect(decrypt).not.toHaveBeenCalled();
    // com o armazem a validacao passa (sem SSH)
    await new InventoryVsiDiagnosticRunner(hosts, profiles, store).validate(host as unknown as HostRecord, new AbortController().signal);
    expect(decrypt).not.toHaveBeenCalled();
  });

  it('rotas ADMIN: plano em TOFU por padrão, aprovação ativa direto, lista e revogação das chaves, tudo auditado; OPERATOR recebe 403', async () => {
    const dir = tmp('vsi-tofu-routes-');
    const hosts = ['a', 'b'].map((id, i) => mkHost(id, { ip: `10.0.2.${i + 1}`, name: `PE-${id}` }));
    const store = new VsiDiagnosticBatchStore(dir);
    let user: AuthUser | null = admin;
    const app = Fastify();
    app.setErrorHandler((error, _q, r) => {
      const e = error as BatchError;
      return r.code(e.statusCode ?? 400).send({ message: e.message, code: e.code });
    });
    const manualFile = join(tmp('vsi-manual-'), 'm.json');
    writeFileSync(manualFile, JSON.stringify({ profiles: [] }), { mode: 0o600 });
    const env = { VSI_DIAGNOSTIC_ENABLED: 'true', VSI_DIAGNOSTIC_BATCH_ENABLED: 'true', VSI_DIAGNOSTIC_BATCH_DIR: dir, VSI_DIAGNOSTIC_ACCESS_FILE: manualFile } as NodeJS.ProcessEnv;
    registerVsiDiagnosticBatchRoutes(app, { currentUser: async () => user, store, inventory: { load: async () => ({ hosts, facts: () => okFacts(SYS_S6730_R22) }) }, env });
    closers.push(() => app.close());

    const plan = (await app.inject({ method: 'GET', url: '/api/diagnostics/batch/plan' })).json();
    expect(plan.items.map((i: { activation: string; hostKey: { state: string } }) => [i.activation, i.hostKey.state])).toEqual([['ACTIVE_ON_APPROVAL', 'TOFU'], ['ACTIVE_ON_APPROVAL', 'TOFU']]);
    const approved = await app.inject({ method: 'POST', url: '/api/diagnostics/batch/approve', payload: { planHash: plan.planHash, hostIds: ['a', 'b'], reason: 'Lote TOFU dos equipamentos elegíveis', ttlDays: 7 } });
    expect(approved.statusCode).toBe(201);
    expect((await readEffectiveVsiAccessProfiles(env)).map((p) => [p.hostId, p.hostKeyPolicy])).toEqual([['a', 'TOFU'], ['b', 'TOFU']]);

    await store.verifyOrRecord({ hostId: 'a', endpoint: hosts[0]!.ssh!.host, port: hosts[0]!.ssh!.port, algorithm: 'ssh-rsa', fingerprint: FP_A });
    const keys = (await app.inject({ method: 'GET', url: '/api/diagnostics/batch/host-keys' })).json();
    expect(keys).toMatchObject([{ hostId: 'a', fingerprint: FP_A }]);
    expect(JSON.stringify(keys)).not.toMatch(/password|senha|private/i);

    user = { ...admin, id: 'u-op', username: 'op', role: 'OPERATOR' };
    expect((await app.inject({ method: 'GET', url: '/api/diagnostics/batch/host-keys' })).statusCode).toBe(403);
    expect((await app.inject({ method: 'POST', url: '/api/diagnostics/batch/host-keys/revoke', payload: { hostId: 'a', reason: 'Equipamento substituído em campo' } })).statusCode).toBe(403);
    user = admin;
    const revoked = await app.inject({ method: 'POST', url: '/api/diagnostics/batch/host-keys/revoke', payload: { hostId: 'a', reason: 'Equipamento substituído em campo' } });
    expect(revoked.statusCode).toBe(200);
    expect((await app.inject({ method: 'GET', url: '/api/diagnostics/batch/host-keys' })).json()).toEqual([]);
    expect((await app.inject({ method: 'GET', url: '/api/diagnostics/batch/audit' })).json()).toMatchObject({ chainValid: true });
  });
});
