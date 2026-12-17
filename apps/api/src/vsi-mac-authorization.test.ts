import Fastify from 'fastify';
import { afterEach, describe, expect, it } from 'vitest';
import type { AuthUser, HostRecord } from '@gmj/shared';
import { analyzeMacCapture } from './infrastructure/mpls/vsi-diagnostic-mac';
import { assessMacAuthorization, type VsiAccessProfile } from './infrastructure/mpls/vsi-diagnostic-ssh';
import { VsiDiagnosticError } from './infrastructure/mpls/vsi-diagnostic-service';
import { registerVsiDiagnosticRoutes } from './vsi-diagnostic-routes';

const NOW = Date.parse('2026-11-30T12:00:00Z');
const host = {
  id: 'pe',
  ssh: { host: '10.0.0.1', port: 22, username: 'reader' },
} as unknown as HostRecord;
const OPS = ['VERSION', 'LSR', 'LOOPBACKS', 'VSI', 'INTERFACE', 'PING'];
const profile = (over: Partial<VsiAccessProfile> = {}) =>
  ({
    hostId: 'pe',
    endpoint: '10.0.0.1',
    port: 22,
    username: 'reader',
    context: null,
    platform: 'VRP_V200',
    operations: [...OPS, 'MAC'],
    validFrom: '2026-11-29T00:00:00Z',
    expiresAt: '2026-12-05T00:00:00Z',
    ...over,
  }) as unknown as VsiAccessProfile;

describe('autorização da consulta MAC (somente leitura de perfis)', () => {
  it.each([
    ['AUTHORIZED', [profile()]],
    ['PROFILE_WITHOUT_MAC', [profile({ operations: OPS as never })]],
    ['PROFILE_EXPIRED', [profile({ expiresAt: '2026-11-30T11:59:59Z' })]],
    ['NO_PROFILE', []],
    ['NO_PROFILE', [profile({ endpoint: '10.9.9.9' })]],
    ['NO_PROFILE', [profile({ validFrom: '2026-12-01T00:00:00Z' })]],
    ['AMBIGUOUS_PROFILE', [profile(), profile()]],
    ['PLATFORM_UNSUPPORTED', [profile({ platform: undefined })]],
  ] as const)('%s', (state, profiles) => {
    expect(assessMacAuthorization(host, profiles, NOW).state).toBe(state);
  });

  const apps: Array<ReturnType<typeof Fastify>> = [];
  afterEach(async () => {
    await Promise.all(apps.splice(0).map((a) => a.close()));
    delete process.env.VSI_DIAGNOSTIC_ENABLED;
  });
  function server(role: AuthUser['role'] | null, enabled = true) {
    process.env.VSI_DIAGNOSTIC_ENABLED = String(enabled);
    const app = Fastify();
    apps.push(app);
    app.setErrorHandler((error, _q, reply) =>
      reply.code((error as VsiDiagnosticError & { statusCode?: number }).statusCode ?? 400).send({ message: (error as Error).message }),
    );
    registerVsiDiagnosticRoutes(
      app,
      {} as never,
      async () => (role ? ({ id: 'u', username: 'u', role } as AuthUser) : null),
      {} as never,
      (id) => id === 'F1A',
      async (id) => (id === 'pe' ? assessMacAuthorization(host, [profile({ expiresAt: '2999-01-01T00:00:00Z' })]) : null),
    );
    return (id: string) => app.inject({ method: 'GET', url: `/api/hosts/${id}/mpls/mac-authorization` });
  }

  it('exige sessão e papel ADMIN/OPERATOR', async () => {
    expect((await server(null)('pe')).statusCode).toBe(401);
    expect((await server('VIEWER')('pe')).statusCode).toBe(403);
    for (const role of ['ADMIN', 'OPERATOR'] as const) expect((await server(role)('pe')).json().state).toBe('AUTHORIZED');
  });
  it('equipamento excluído, inexistente e diagnóstico desligado', async () => {
    expect((await server('ADMIN')('F1A')).json()).toMatchObject({ state: 'HOST_DENIED' });
    expect((await server('ADMIN')('outro')).statusCode).toBe(404);
    expect((await server('ADMIN', false)('pe')).statusCode).toBe(503);
  });
  it('a resposta não traz endereço, usuário nem impressão digital', async () => {
    const body = (await server('ADMIN')('pe')).body;
    for (const secret of ['10.0.0.1', 'reader', 'SHA256:']) expect(body).not.toContain(secret);
  });
});

describe('apresentação da coleta MAC', () => {
  const capture = (stdout: string) =>
    analyzeMacCapture({ hostId: 'pe', name: 'PE', role: 'LOCAL', vsiName: 'X', command: 'display mac-address vsi X', stdout });
  const wrap = (rows: string) => `MAC Address    VLAN/VSI/BD   Learned-From   Type\n${rows}\nTotal items displayed = 1\n`;

  it('VLAN somente quando o equipamento a informa', () => {
    expect(capture(wrap('0011-2233-4455 -/X/-       Eth-Trunk1  dynamic')).table.entries[0]!.vlan).toBeNull();
    expect(capture(wrap('0011-2233-4455 3066/X/-    Eth-Trunk1  dynamic')).table.entries[0]!.vlan).toBe('3066');
  });
  it.each([
    ['SSH_AUTHENTICATION_FAILED', 'ERROR', /autenticação SSH/],
    ['SSH_HOST_UNREACHABLE', 'ERROR', /inalcançável/],
    ['SSH_CONNECTION_TIMEOUT', 'TIMEOUT', /limite de tempo/],
    ['SSH_DIAGNOSTIC_HOST_KEY_MISMATCH', 'ERROR', /chave de host/],
    ['PROFILE_EXPIRED', 'NOT_AUTHORIZED', /expirado/],
    ['VALIDATED_COMMAND_PROFILE_REQUIRED', 'NOT_AUTHORIZED', /não inclui a operação MAC/],
  ] as const)('%s tem estado e texto próprios, sem credencial', (errorCode, state, text) => {
    const { table } = analyzeMacCapture({ hostId: 'pe', name: 'PE', role: 'LOCAL', vsiName: 'X', command: null, stdout: null, errorCode });
    expect(table.state).toBe(state);
    expect(table.message).toMatch(text);
  });
});
