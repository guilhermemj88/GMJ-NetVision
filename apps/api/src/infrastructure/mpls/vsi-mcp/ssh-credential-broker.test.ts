import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { inspect } from 'node:util';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { HostRecord } from '@gmj/shared';
import { VsiDiagnosticApprovalStore } from '../vsi-diagnostic-approval';
import { approvalScope } from './contracts';
import {
  SSH_GRANT_MAX_SESSIONS,
  SSH_GRANT_TTL_MS,
  SshCredentialBroker,
  SshCredentialBrokerError,
  type SshCredentialBrokerAuditEvent,
  type SshCredentialBrokerErrorCode,
  type SshCredentialTarget,
} from './ssh-credential-broker';

// Somente valores SINTETICOS: nenhuma credencial real existe neste arquivo.
const PASSWORD = 'Sint3tica-Senha-Teste-0001';
const NOW = Date.parse('2026-11-17T12:00:00.000Z');
const SCOPE = approvalScope('VSI-TESTE');

const target = (over: Partial<SshCredentialTarget> = {}): SshCredentialTarget => ({
  hostId: 'h1', endpoint: '10.0.0.1', port: 2222, username: 'svc', context: null,
  fingerprint: 'SHA256:' + 'A'.repeat(43), validFrom: '2026-11-01T00:00:00.000Z', expiresAt: '2026-12-01T00:00:00.000Z', ...over,
});
const inventoryHost = (over: Record<string, unknown> = {}, ssh: Record<string, unknown> = {}): HostRecord =>
  ({ id: 'h1', name: 'PE-SINTETICO', vendor: 'Huawei', sshEnabled: true,
    ssh: { host: '10.0.0.1', port: 2222, username: 'svc', contextCommand: null, credentialConfigured: true, ...ssh }, ...over }) as unknown as HostRecord;

let dir: string;
let clock: number;
let store: VsiDiagnosticApprovalStore;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'broker-'));
  store = new VsiDiagnosticApprovalStore(dir);
  clock = NOW;
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

function setup(opts: { host?: HostRecord | null; password?: string | null; allowedPurposes?: never } = {}) {
  const events: SshCredentialBrokerAuditEvent[] = [];
  const getHost = vi.fn(async (id: string) => (opts.host === undefined ? inventoryHost() : opts.host && id ? opts.host : null));
  const getDecrypted = vi.fn(async () => (opts.password === null ? null : { password: opts.password ?? PASSWORD }));
  const broker = new SshCredentialBroker({
    hosts: { getHost, getDecryptedSshCredentials: getDecrypted } as never,
    consumeApproval: (approvalId, hostId, scope) => store.consume(approvalId, hostId, scope, clock),
    audit: (e) => events.push(e),
    now: () => clock,
    ...(opts.allowedPurposes ? { allowedPurposes: opts.allowedPurposes } : {}),
  });
  const approve = (over: { hostId?: string; vsiId?: string; at?: number } = {}) =>
    store.create({ hostId: over.hostId ?? 'h1', vsiId: over.vsiId ?? SCOPE, createdBy: 'admin', now: over.at ?? clock }).approvalId;
  const session = (approvalId: string | undefined, over: Partial<SshCredentialTarget> = {}, hostId = 'h1', sequence: 1 | 2 = 1) =>
    ({ purpose: 'VSI_DIAGNOSTIC_LIVE' as const, hostId, approvalId, sequence, profile: target(over) });
  return { broker, getHost, getDecrypted, events, approve, session };
}

async function codeOf(promise: Promise<unknown>): Promise<SshCredentialBrokerErrorCode | string> {
  try {
    await promise;
    return 'NO_ERROR';
  } catch (error) {
    return error instanceof SshCredentialBrokerError ? error.code : `OTHER:${(error as Error).message}`;
  }
}

describe('SshCredentialBroker: caminho feliz', () => {
  it('descriptografa so depois das validacoes e do grant, entrega ao callback e nao guarda nada', async () => {
    const { broker, getDecrypted, approve, session } = setup();
    const id = approve();
    broker.consumeApproval(id, 'h1', SCOPE);
    expect(getDecrypted).not.toHaveBeenCalled(); // consumir a aprovacao nao toca o cofre
    await broker.preflight({ purpose: 'VSI_DIAGNOSTIC_LIVE', hostId: 'h1', profile: target() });
    expect(getDecrypted).not.toHaveBeenCalled(); // preflight tambem nao
    const seen = await broker.withCredential(session(id), async (secret) => {
      expect(getDecrypted).toHaveBeenCalledTimes(1);
      return secret.password;
    });
    expect(seen).toBe(PASSWORD);
  });

  it('o segredo entregue nao aparece em JSON, inspect nem Object.keys', async () => {
    const { broker, approve, session } = setup();
    const id = approve();
    broker.consumeApproval(id, 'h1', SCOPE);
    await broker.withCredential(session(id), async (secret) => {
      expect(JSON.stringify(secret)).not.toContain(PASSWORD);
      expect(inspect(secret, { showHidden: false })).not.toContain(PASSWORD);
      expect(Object.keys(secret)).toEqual([]);
      expect(Object.isFrozen(secret)).toBe(true);
    });
  });

  it('uma aprovacao habilita no maximo duas sessoes; a terceira e recusada sem descriptografar', async () => {
    const { broker, getDecrypted, approve, session } = setup();
    const id = approve();
    broker.consumeApproval(id, 'h1', SCOPE);
    for (let i = 0; i < SSH_GRANT_MAX_SESSIONS; i++) await broker.withCredential(session(id, {}, 'h1', (i + 1) as 1 | 2), async () => undefined);
    expect(await codeOf(broker.withCredential(session(id), async () => undefined))).toBe('GRANT_EXHAUSTED');
    expect(getDecrypted).toHaveBeenCalledTimes(SSH_GRANT_MAX_SESSIONS);
  });
});

describe('HostId inexistente ou divergente', () => {
  it('equipamento nao cadastrado: HOST_NOT_FOUND, sem descriptografar', async () => {
    const { broker, getDecrypted, approve, session } = setup({ host: null });
    const id = approve();
    broker.consumeApproval(id, 'h1', SCOPE);
    expect(await codeOf(broker.withCredential(session(id), async () => undefined))).toBe('HOST_NOT_FOUND');
    expect(getDecrypted).not.toHaveBeenCalled();
  });

  it('inventario devolve outro id: IDENTITY_MISMATCH', async () => {
    const { broker, getDecrypted, approve, session } = setup({ host: inventoryHost({ id: 'outro' }) });
    const id = approve();
    broker.consumeApproval(id, 'h1', SCOPE);
    expect(await codeOf(broker.withCredential(session(id), async () => undefined))).toBe('IDENTITY_MISMATCH');
    expect(getDecrypted).not.toHaveBeenCalled();
  });

  it('perfil de outro equipamento: IDENTITY_MISMATCH', async () => {
    const { broker, getDecrypted, approve, session } = setup();
    const id = approve();
    broker.consumeApproval(id, 'h1', SCOPE);
    expect(await codeOf(broker.withCredential(session(id, { hostId: 'h2' }), async () => undefined))).toBe('IDENTITY_MISMATCH');
    expect(getDecrypted).not.toHaveBeenCalled();
  });

  it('aprovacao de um equipamento nao serve a outro (GRANT_MISMATCH)', async () => {
    const { broker, getDecrypted, approve } = setup({ host: inventoryHost({ id: 'h2' }, {}) });
    const id = approve();
    broker.consumeApproval(id, 'h1', SCOPE);
    const other = { purpose: 'VSI_DIAGNOSTIC_LIVE' as const, hostId: 'h2', approvalId: id, sequence: 1 as const, profile: target({ hostId: 'h2' }) };
    expect(await codeOf(broker.withCredential(other, async () => undefined))).toBe('GRANT_MISMATCH');
    expect(getDecrypted).not.toHaveBeenCalled();
  });
});

describe('credencial ausente ou desatualizada', () => {
  it('cadastro sem credencial configurada: CREDENTIAL_UNAVAILABLE', async () => {
    const { broker, getDecrypted, approve, session } = setup({ host: inventoryHost({}, { credentialConfigured: false }) });
    const id = approve();
    broker.consumeApproval(id, 'h1', SCOPE);
    expect(await codeOf(broker.withCredential(session(id), async () => undefined))).toBe('CREDENTIAL_UNAVAILABLE');
    expect(getDecrypted).not.toHaveBeenCalled();
  });

  it('cofre nao decifra (chave trocada/payload invalido -> null): CREDENTIAL_UNAVAILABLE', async () => {
    const { broker, approve, session } = setup({ password: null });
    const id = approve();
    broker.consumeApproval(id, 'h1', SCOPE);
    expect(await codeOf(broker.withCredential(session(id), async () => undefined))).toBe('CREDENTIAL_UNAVAILABLE');
  });

  it('senha vazia: CREDENTIAL_UNAVAILABLE', async () => {
    const { broker, approve, session } = setup({ password: '' });
    const id = approve();
    broker.consumeApproval(id, 'h1', SCOPE);
    expect(await codeOf(broker.withCredential(session(id), async () => undefined))).toBe('CREDENTIAL_UNAVAILABLE');
  });

  it('credencial desatualizada (equipamento recusa a senha): erro redigido, sem nova tentativa e sem vazar a senha', async () => {
    const { broker, getDecrypted, approve, session } = setup();
    const id = approve();
    broker.consumeApproval(id, 'h1', SCOPE);
    const use = vi.fn(async () => {
      throw Object.assign(new Error(`All configured authentication methods failed (password=${PASSWORD})`), { code: 'EAUTH' });
    });
    const error = await broker.withCredential(session(id), use).catch((e: Error) => e);
    expect((error as Error).message).not.toContain(PASSWORD);
    expect((error as Error).message).toContain('[REMOVIDO]');
    expect(String((error as Error).stack)).not.toContain(PASSWORD);
    expect(JSON.stringify(error, Object.getOwnPropertyNames(error))).not.toContain(PASSWORD);
    expect(use).toHaveBeenCalledTimes(1); // o broker nunca repete sozinho
    expect(getDecrypted).toHaveBeenCalledTimes(1);
  });

  it('erro que nao e Error vira mensagem generica', async () => {
    const { broker, approve, session } = setup();
    const id = approve();
    broker.consumeApproval(id, 'h1', SCOPE);
    const error = await broker.withCredential(session(id), async () => { throw PASSWORD; }).catch((e: Error) => e);
    expect((error as Error).message).toBe('Falha SSH');
  });
});

describe('perfil, fingerprint, usuario, porta e endpoint', () => {
  it.each([
    ['expirado', { expiresAt: '2026-11-17T11:59:59.000Z' }],
    ['expira exatamente agora', { expiresAt: '2026-11-17T12:00:00.000Z' }],
    ['ainda nao valido', { validFrom: '2026-11-17T12:00:01.000Z' }],
    ['datas invalidas', { validFrom: 'nao-e-data' }],
  ] as const)('perfil %s: PROFILE_INVALID', async (_n, over) => {
    const { broker, getDecrypted, approve, session } = setup();
    const id = approve();
    broker.consumeApproval(id, 'h1', SCOPE);
    expect(await codeOf(broker.withCredential(session(id, over), async () => undefined))).toBe('PROFILE_INVALID');
    expect(getDecrypted).not.toHaveBeenCalled();
  });

  it.each([
    ['vazia', ''],
    ['sem prefixo', 'A'.repeat(43)],
    ['curta', 'SHA256:abc'],
    ['MD5', 'MD5:00:11:22:33:44:55:66:77:88:99:aa:bb:cc:dd:ee:ff'],
    ['curinga', '*'],
  ])('fingerprint %s: FINGERPRINT_NOT_PINNED', async (_n, fingerprint) => {
    const { broker, getDecrypted, approve, session } = setup();
    const id = approve();
    broker.consumeApproval(id, 'h1', SCOPE);
    expect(await codeOf(broker.withCredential(session(id, { fingerprint }), async () => undefined))).toBe('FINGERPRINT_NOT_PINNED');
    expect(getDecrypted).not.toHaveBeenCalled();
  });

  it.each([
    ['usuario', { username: 'outro' }],
    ['porta', { port: 22 }],
    ['endpoint', { endpoint: '10.0.0.2' }],
    ['contexto', { context: 'switch virtual-system VS1' }],
  ] as const)('%s do perfil diverge do cadastro: IDENTITY_MISMATCH e a senha nao e lida', async (_n, over) => {
    const { broker, getDecrypted, approve, session } = setup();
    const id = approve();
    broker.consumeApproval(id, 'h1', SCOPE);
    expect(await codeOf(broker.withCredential(session(id, over as Partial<SshCredentialTarget>), async () => undefined))).toBe('IDENTITY_MISMATCH');
    expect(getDecrypted).not.toHaveBeenCalled();
  });

  it('SSH desabilitado no cadastro: IDENTITY_MISMATCH', async () => {
    const { broker, getDecrypted, approve, session } = setup({ host: inventoryHost({ sshEnabled: false }) });
    const id = approve();
    broker.consumeApproval(id, 'h1', SCOPE);
    expect(await codeOf(broker.withCredential(session(id), async () => undefined))).toBe('IDENTITY_MISMATCH');
    expect(getDecrypted).not.toHaveBeenCalled();
  });

  it('o preflight aplica as mesmas regras sem consumir nada', async () => {
    const { broker, getDecrypted } = setup();
    for (const over of [{ username: 'x' }, { fingerprint: 'SHA256:x' }, { expiresAt: '2026-01-01T00:00:00.000Z' }])
      expect(await codeOf(broker.preflight({ purpose: 'VSI_DIAGNOSTIC_LIVE', hostId: 'h1', profile: target(over) }))).not.toBe('NO_ERROR');
    await expect(broker.preflight({ purpose: 'VSI_DIAGNOSTIC_LIVE', hostId: 'h1', profile: target() })).resolves.toBeUndefined();
    expect(getDecrypted).not.toHaveBeenCalled();
  });
});

describe('aprovacao ADMIN one-shot', () => {
  it('sem aprovacao: o consumo falha e nenhum grant existe (GRANT_REQUIRED)', async () => {
    const { broker, getDecrypted, session } = setup();
    expect(() => broker.consumeApproval(undefined, 'h1', SCOPE)).toThrow(/obrigatoria/i);
    expect(await codeOf(broker.withCredential(session(undefined), async () => undefined))).toBe('GRANT_REQUIRED');
    expect(getDecrypted).not.toHaveBeenCalled();
  });

  it('identificador forjado, nunca consumido: GRANT_REQUIRED', async () => {
    const { broker, getDecrypted, approve, session } = setup();
    const id = approve(); // criada, mas NAO consumida
    expect(await codeOf(broker.withCredential(session(id), async () => undefined))).toBe('GRANT_REQUIRED');
    expect(await codeOf(broker.withCredential(session('11111111-1111-4111-8111-111111111111'), async () => undefined))).toBe('GRANT_REQUIRED');
    expect(getDecrypted).not.toHaveBeenCalled();
  });

  it('aprovacao expirada: o consumo falha e nao nasce grant', async () => {
    const { broker, getDecrypted, approve, session } = setup();
    const id = approve({ at: NOW - 3_600_000 }); // validade de 10 min, criada ha 1 h
    expect(() => broker.consumeApproval(id, 'h1', SCOPE)).toThrow(/expirada/i);
    expect(await codeOf(broker.withCredential(session(id), async () => undefined))).toBe('GRANT_REQUIRED');
    expect(getDecrypted).not.toHaveBeenCalled();
  });

  it('aprovacao ja consumida: segundo consumo falha e NAO reabastece o grant', async () => {
    const { broker, getDecrypted, approve, session } = setup();
    const id = approve();
    broker.consumeApproval(id, 'h1', SCOPE);
    for (let i = 0; i < SSH_GRANT_MAX_SESSIONS; i++) await broker.withCredential(session(id, {}, 'h1', (i + 1) as 1 | 2), async () => undefined);
    expect(() => broker.consumeApproval(id, 'h1', SCOPE)).toThrow(/ja utilizada/i);
    expect(await codeOf(broker.withCredential(session(id), async () => undefined))).toBe('GRANT_EXHAUSTED');
    expect(getDecrypted).toHaveBeenCalledTimes(SSH_GRANT_MAX_SESSIONS);
  });

  it('aprovacao de outro host ou de outra VSI: consumo falha', () => {
    const { broker, approve } = setup();
    expect(() => broker.consumeApproval(approve({ hostId: 'h2' }), 'h1', SCOPE)).toThrow(/host\/VSI/i);
    expect(() => broker.consumeApproval(approve({ vsiId: approvalScope('OUTRA') }), 'h1', SCOPE)).toThrow(/host\/VSI/i);
  });

  it('grant expira apos o prazo mesmo com sessoes restantes (GRANT_EXPIRED)', async () => {
    const { broker, getDecrypted, approve, session } = setup();
    const id = approve();
    broker.consumeApproval(id, 'h1', SCOPE);
    clock += SSH_GRANT_TTL_MS + 1;
    expect(await codeOf(broker.withCredential(session(id), async () => undefined))).toBe('GRANT_EXPIRED');
    expect(getDecrypted).not.toHaveBeenCalled();
  });

  it('o grant nunca vai alem da validade da propria aprovacao', async () => {
    const { broker, approve, session } = setup();
    const id = store.create({ hostId: 'h1', vsiId: SCOPE, createdBy: 'admin', ttlSeconds: 30, now: clock }).approvalId;
    void approve;
    broker.consumeApproval(id, 'h1', SCOPE);
    clock += 31_000; // aprovacao (30 s) venceu; o prazo do grant seria 120 s
    expect(await codeOf(broker.withCredential(session(id), async () => undefined))).toBe('GRANT_EXPIRED');
  });
});

describe('finalidade (purpose)', () => {
  it('finalidade nao autorizada no consumo: recusada ANTES de gastar a aprovacao', () => {
    const { broker, approve } = setup();
    const id = approve();
    expect(() => broker.consumeApproval(id, 'h1', SCOPE, 'LLDP_DISCOVERY' as never)).toThrow(SshCredentialBrokerError);
    expect(existsSync(join(dir, `${id}.consumed`))).toBe(false); // a aprovacao continua utilizavel
    expect(() => broker.consumeApproval(id, 'h1', SCOPE)).not.toThrow();
  });

  it('finalidade nao autorizada na sessao e no preflight: PURPOSE_NOT_AUTHORIZED, sem descriptografar', async () => {
    const { broker, getDecrypted, approve } = setup();
    const id = approve();
    broker.consumeApproval(id, 'h1', SCOPE);
    for (const purpose of ['BGP_MITIGATION', 'LLDP_DISCOVERY', '', undefined]) {
      const request = { purpose: purpose as never, hostId: 'h1', approvalId: id, sequence: 1 as const, profile: target() };
      expect(await codeOf(broker.withCredential(request, async () => undefined)), String(purpose)).toBe('PURPOSE_NOT_AUTHORIZED');
      expect(await codeOf(broker.preflight(request)), String(purpose)).toBe('PURPOSE_NOT_AUTHORIZED');
    }
    expect(getDecrypted).not.toHaveBeenCalled();
  });

  it('lista vazia de finalidades bloqueia tudo', async () => {
    const { broker, approve } = setup({ allowedPurposes: [] as never });
    expect(() => broker.consumeApproval(approve(), 'h1', SCOPE)).toThrow(SshCredentialBrokerError);
  });
});

describe('segredos fora de erros, auditoria e logs', () => {
  it('nenhum evento de auditoria, mensagem ou serializacao contem a senha, o usuario ou o nome do equipamento', async () => {
    const { broker, events, approve, session } = setup();
    const id = approve();
    const errors: unknown[] = [];
    broker.consumeApproval(id, 'h1', SCOPE);
    await broker.withCredential(session(id), async () => undefined);
    for (const over of [{ username: 'x' }, { fingerprint: 'SHA256:x' }, { expiresAt: '2020-01-01T00:00:00.000Z' }])
      errors.push(await broker.withCredential(session(id, over), async () => undefined).catch((e) => e));
    errors.push(await broker.withCredential(session(undefined), async () => undefined).catch((e) => e));
    errors.push(await broker.withCredential(session(id), async () => { throw new Error(`falhou ${PASSWORD}`); }).catch((e) => e));

    const dump = JSON.stringify(events) + errors.map((e) => `${(e as Error).name}|${(e as Error).message}|${JSON.stringify(e, Object.getOwnPropertyNames(e as object))}`).join('\n');
    for (const forbidden of [PASSWORD, 'PE-SINTETICO', 'svc', '10.0.0.1'])
      expect(dump, `vazou ${forbidden}`).not.toContain(forbidden);
    expect(events.map((e) => e.action)).toEqual(expect.arrayContaining(['GRANT_ISSUED', 'LEASE_GRANTED', 'LEASE_DENIED']));
    for (const e of events) expect(Object.keys(e).sort().every((k) => ['action', 'purpose', 'hostId', 'approvalId', 'code'].includes(k))).toBe(true);
  });

  it('falha no destino de auditoria nao derruba a operacao nem a expoe', async () => {
    const getDecrypted = vi.fn(async () => ({ password: PASSWORD }));
    const broker = new SshCredentialBroker({
      hosts: { getHost: async () => inventoryHost(), getDecryptedSshCredentials: getDecrypted } as never,
      consumeApproval: (a, h, s) => store.consume(a, h, s, clock),
      audit: () => { throw new Error(`audit ${PASSWORD}`); },
      now: () => clock,
    });
    const id = store.create({ hostId: 'h1', vsiId: SCOPE, createdBy: 'admin', now: clock }).approvalId;
    expect(() => broker.consumeApproval(id, 'h1', SCOPE)).not.toThrow();
    await expect(broker.withCredential({ purpose: 'VSI_DIAGNOSTIC_LIVE', hostId: 'h1', approvalId: id, sequence: 1, profile: target() }, async () => 'ok')).resolves.toBe('ok');
  });

  it('erro inesperado do cofre ao ler vira CREDENTIAL_UNAVAILABLE sem repassar a mensagem original', async () => {
    const broker = new SshCredentialBroker({
      hosts: { getHost: async () => inventoryHost(), getDecryptedSshCredentials: async () => { throw new Error(`db ${PASSWORD}`); } } as never,
      consumeApproval: (a, h, s) => store.consume(a, h, s, clock),
      now: () => clock,
    });
    const id = store.create({ hostId: 'h1', vsiId: SCOPE, createdBy: 'admin', now: clock }).approvalId;
    broker.consumeApproval(id, 'h1', SCOPE);
    const error = await broker.withCredential({ purpose: 'VSI_DIAGNOSTIC_LIVE', hostId: 'h1', approvalId: id, sequence: 1, profile: target() }, async () => 1).catch((e: Error) => e);
    expect(error).toBeInstanceOf(SshCredentialBrokerError);
    expect((error as Error).message).not.toContain(PASSWORD);
  });
});

describe('aprovacao com duas sessoes: sequencia, vinculo e fechamento', () => {
  const ok = async () => undefined;

  it('as duas sessoes usam a MESMA aprovacao, em ordem 1 -> 2; a 3a e recusada', async () => {
    const { broker, getDecrypted, approve, session } = setup();
    const id = approve();
    broker.consumeApproval(id, 'h1', SCOPE);
    await broker.withCredential(session(id, {}, 'h1', 1), ok);
    await broker.withCredential(session(id, {}, 'h1', 2), ok);
    expect(await codeOf(broker.withCredential(session(id, {}, 'h1', 2), ok))).toBe('GRANT_EXHAUSTED');
    expect(await codeOf(broker.withCredential(session(id, {}, 'h1', 1), ok))).toBe('GRANT_EXHAUSTED');
    expect(getDecrypted).toHaveBeenCalledTimes(2);
  });

  it('a sessao 2 nao pode vir antes da 1 nem substitui a 1', async () => {
    const { broker, getDecrypted, approve, session } = setup();
    const id = approve();
    broker.consumeApproval(id, 'h1', SCOPE);
    expect(await codeOf(broker.withCredential(session(id, {}, 'h1', 2), ok))).toBe('GRANT_SEQUENCE');
    expect(getDecrypted).not.toHaveBeenCalled();
    await broker.withCredential(session(id, {}, 'h1', 1), ok);
    expect(await codeOf(broker.withCredential(session(id, {}, 'h1', 1), ok))).toBe('GRANT_SEQUENCE'); // repetir a 1 nao vale como 2
    await broker.withCredential(session(id, {}, 'h1', 2), ok);
  });

  it('nunca em paralelo: a 2a enquanto a 1a ainda esta aberta e recusada', async () => {
    const { broker, approve, session, getDecrypted } = setup();
    const id = approve();
    broker.consumeApproval(id, 'h1', SCOPE);
    let second: string | undefined;
    await broker.withCredential(session(id, {}, 'h1', 1), async () => {
      second = await codeOf(broker.withCredential(session(id, {}, 'h1', 2), ok));
    });
    expect(second).toBe('GRANT_SEQUENCE');
    expect(getDecrypted).toHaveBeenCalledTimes(1);
  });

  it('se a 1a falha, a aprovacao fecha: a 2a nao e liberada (sem repeticao automatica)', async () => {
    const { broker, getDecrypted, approve, session } = setup();
    const id = approve();
    broker.consumeApproval(id, 'h1', SCOPE);
    await broker.withCredential(session(id, {}, 'h1', 1), async () => { throw new Error('recusada'); }).catch(() => undefined);
    for (const seq of [1, 2] as const)
      expect(await codeOf(broker.withCredential(session(id, {}, 'h1', seq), ok)), `seq ${seq}`).toBe('GRANT_EXHAUSTED');
    expect(getDecrypted).toHaveBeenCalledTimes(1);
  });

  it('cofre que nao decifra na 1a tambem fecha a aprovacao', async () => {
    const { broker, approve, session } = setup({ password: null });
    const id = approve();
    broker.consumeApproval(id, 'h1', SCOPE);
    expect(await codeOf(broker.withCredential(session(id, {}, 'h1', 1), ok))).toBe('CREDENTIAL_UNAVAILABLE');
    expect(await codeOf(broker.withCredential(session(id, {}, 'h1', 1), ok))).toBe('GRANT_EXHAUSTED');
  });

  it('validacao que falha antes do grant NAO gasta a vaga: depois de corrigida a mesma aprovacao ainda serve', async () => {
    const { broker, approve, session } = setup();
    const id = approve();
    broker.consumeApproval(id, 'h1', SCOPE);
    expect(await codeOf(broker.withCredential(session(id, { username: 'errado' }, 'h1', 1), ok))).toBe('IDENTITY_MISMATCH');
    await expect(broker.withCredential(session(id, {}, 'h1', 1), ok)).resolves.toBeUndefined();
  });

  it('ordem: autorizacao e identidade ANTES da liberacao da credencial', async () => {
    const order: string[] = [];
    const getHost = vi.fn(async () => { order.push('inventario'); return inventoryHost(); });
    const getDecrypted = vi.fn(async () => { order.push('decifra'); return { password: PASSWORD }; });
    const b = new SshCredentialBroker({
      hosts: { getHost, getDecryptedSshCredentials: getDecrypted } as never,
      consumeApproval: (a, h, s) => { order.push('aprovacao'); return store.consume(a, h, s, clock); },
      now: () => clock,
    });
    const id = store.create({ hostId: 'h1', vsiId: SCOPE, createdBy: 'admin', now: clock }).approvalId;
    b.consumeApproval(id, 'h1', SCOPE);
    await b.withCredential({ purpose: 'VSI_DIAGNOSTIC_LIVE', hostId: 'h1', approvalId: id, sequence: 1, profile: target() }, async () => { order.push('sessao'); });
    expect(order).toEqual(['aprovacao', 'inventario', 'decifra', 'sessao']);
  });
});
