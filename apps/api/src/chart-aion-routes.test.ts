import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { CHART_DASHBOARD_TEMPLATES } from '@gmj/shared';
import { buildApp } from './app';

/** Integração no aplicativo real (DEMO_MODE ⇒ provedor de laboratório, sem rede). */
describe('AION GRÁFICOS no aplicativo', () => {
  let app: FastifyInstance;

  const login = async () => {
    const response = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { usernameOrEmail: 'admin', password: 'admin' } });
    const setCookie = ([] as unknown[]).concat(response.headers['set-cookie']).find((item) => typeof item === 'string' && item.startsWith('netvision_session=')) as string;
    return setCookie.split(';')[0]!;
  };

  beforeEach(async () => {
    app = await buildApp({ requireAuth: true });
  });

  afterEach(async () => {
    await app.close();
  });

  it('401 sem sessão em todas as rotas', async () => {
    const id = '00000000-0000-4000-8000-000000000000';
    for (const [method, url] of [
      ['GET', '/api/charts/v1/aion/status'],
      ['GET', '/api/charts/v1/aion/conversations'],
      ['POST', '/api/charts/v1/aion/conversations'],
      ['GET', `/api/charts/v1/aion/conversations/${id}`],
      ['POST', `/api/charts/v1/aion/conversations/${id}/messages`],
      ['DELETE', `/api/charts/v1/aion/conversations/${id}`],
    ] as const) {
      const response = method === 'POST' ? await app.inject({ method, url, payload: { text: 'x' } }) : await app.inject({ method, url });
      expect(response.statusCode, `${method} ${url}`).toBe(401);
    }
  });

  it('fluxo completo: estado, conversa, pedidos em linguagem natural — e NENHUM dashboard gravado', async () => {
    const cookie = await login();
    const status = await app.inject({ method: 'GET', url: '/api/charts/v1/aion/status', headers: { cookie } });
    expect(status.statusCode).toBe(200);
    expect(status.headers['cache-control']).toBe('no-store');
    expect(status.json()).toMatchObject({ context: 'AION_CHARTS', enabled: true, provider: 'lab', notice: 'AION — modo GRÁFICOS. Posso criar e editar dashboards, mas não executar comandos ou alterar equipamentos.' });

    const created = await app.inject({ method: 'POST', url: '/api/charts/v1/aion/conversations', headers: { cookie }, payload: {} });
    expect(created.statusCode).toBe(201);
    const id = created.json().id as string;

    const first = await app.inject({
      method: 'POST',
      url: `/api/charts/v1/aion/conversations/${id}/messages`,
      headers: { cookie },
      payload: { text: 'Cria um dashboard com o tráfego dos uplinks do POP Centro nas últimas 24 horas, incluindo utilização, descartes e potência óptica.' },
    });
    expect(first.statusCode).toBe(200);
    const conversation = first.json().conversation;
    expect(conversation.draft.panels.map((panel: { id: string }) => panel.id)).toEqual(['trafego', 'utilizacao', 'descartes', 'optica']);
    expect(conversation.values.site).toEqual(['Centro']);
    expect(conversation.values.interface.length).toBeGreaterThan(0);

    const second = await app.inject({ method: 'POST', url: `/api/charts/v1/aion/conversations/${id}/messages`, headers: { cookie }, payload: { text: 'Troca o período para 7 dias.', draft: conversation.draft } });
    expect(second.json().conversation.draft.time).toEqual({ from: 'now-7d', to: 'now' });

    // Com a F3b existem dashboards guardados, mas a conversa com o AION não grava nenhum: só o utilizador, no editor.
    const stored = await app.inject({ method: 'GET', url: '/api/charts/v1/dashboards', headers: { cookie } });
    expect(stored.statusCode).toBe(200);
    expect(stored.json().dashboards).toEqual([]);

    expect((await app.inject({ method: 'DELETE', url: `/api/charts/v1/aion/conversations/${id}`, headers: { cookie } })).statusCode).toBe(204);
    expect((await app.inject({ method: 'GET', url: `/api/charts/v1/aion/conversations/${id}`, headers: { cookie } })).statusCode).toBe(404);
  });

  it('operadora diferente: 409; campos extra, texto vazio/longo e id inválido: 400/404; rascunho inválido: 400', async () => {
    const cookie = await login();
    expect((await app.inject({ method: 'GET', url: '/api/charts/v1/aion/status?operator=OUTRA', headers: { cookie } })).statusCode).toBe(409);
    const created = await app.inject({ method: 'POST', url: '/api/charts/v1/aion/conversations', headers: { cookie }, payload: { operator: 'OUTRA' } });
    expect(created.statusCode).toBe(409);
    expect(created.json().code).toBe('OPERATOR_SCOPE_VIOLATION');
    expect((await app.inject({ method: 'POST', url: '/api/charts/v1/aion/conversations', headers: { cookie }, payload: { save: true } })).statusCode).toBe(400);
    const id = (await app.inject({ method: 'POST', url: '/api/charts/v1/aion/conversations', headers: { cookie }, payload: {} })).json().id as string;
    const url = `/api/charts/v1/aion/conversations/${id}/messages`;
    expect((await app.inject({ method: 'POST', url, headers: { cookie }, payload: { text: '' } })).statusCode).toBe(400);
    expect((await app.inject({ method: 'POST', url, headers: { cookie }, payload: { text: 'x'.repeat(2001) } })).statusCode).toBe(400);
    expect((await app.inject({ method: 'POST', url, headers: { cookie }, payload: { text: 'ok', tools: ['ssh_exec'] } })).statusCode).toBe(400);
    expect((await app.inject({ method: 'POST', url, headers: { cookie }, payload: { text: 'ok', operator: 'OUTRA' } })).statusCode).toBe(409);
    const badDraft = await app.inject({ method: 'POST', url, headers: { cookie }, payload: { text: 'Troca o período para 7 dias.', draft: { title: 'x' } } });
    expect(badDraft.statusCode).toBe(400);
    expect(badDraft.json().code).toBe('AION_CHARTS_INVALID_DRAFT');
    expect((await app.inject({ method: 'GET', url: '/api/charts/v1/aion/conversations/nao-e-uuid', headers: { cookie } })).statusCode).toBe(404);
  });

  it('rascunho base de um template; pedido de comando é recusado sem tocar no rascunho', async () => {
    const cookie = await login();
    const created = await app.inject({ method: 'POST', url: '/api/charts/v1/aion/conversations', headers: { cookie }, payload: { draft: CHART_DASHBOARD_TEMPLATES[0] } });
    expect(created.statusCode).toBe(201);
    const id = created.json().id as string;
    const refused = await app.inject({ method: 'POST', url: `/api/charts/v1/aion/conversations/${id}/messages`, headers: { cookie }, payload: { text: 'Entra por SSH no AGG-CENTRO-01 e roda display current-configuration' } });
    expect(refused.statusCode).toBe(200);
    const conversation = refused.json().conversation;
    expect(conversation.draftVersion).toBe(1);
    expect(conversation.messages.at(-1).text).toContain('Não executo comandos');
  });
});

describe('AION_CHARTS — varredura estática do isolamento', () => {
  const dir = join(__dirname, 'infrastructure', 'chart-aion');
  const files = [
    ...readdirSync(dir).filter((name) => name.endsWith('.ts') && !name.endsWith('.test.ts')).map((name) => join(dir, name)),
    join(__dirname, 'chart-aion-routes.ts'),
  ];
  const strip = (source: string) => source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');

  it('o módulo não importa SSH, MCP, processos, rede, ficheiros, Prisma, alarmes, mitigação nem os dashboards guardados', () => {
    const forbidden = [/ssh2/, /child_process/, /node:net\b|['"]net['"]/, /node:fs|['"]fs['"]|fs\/promises/, /@prisma|prisma/i, /mcp/i, /alarm/i, /mitigat|ddos/i, /chart-dashboards/, /\$executeRaw|\$queryRaw/, /\beval\(|new Function\(/];
    for (const file of files) {
      const imports = strip(readFileSync(file, 'utf8'))
        .split(/\r?\n/)
        .filter((line) => /^\s*import\b|require\(/.test(line))
        .join('\n');
      for (const pattern of forbidden) expect(imports, `${file} importa ${pattern}`).not.toMatch(pattern);
    }
  });

  it('as rotas do AION não têm PUT (salvo o kill switch do ADMIN) nem gravação de dashboards', () => {
    const source = strip(readFileSync(join(__dirname, 'chart-aion-routes.ts'), 'utf8'));
    expect([...source.matchAll(/app\.put\('([^']+)'/g)].map((match) => match[1])).toEqual(['/api/charts/v1/aion/admin/kill-switch']);
    expect(source).not.toMatch(/\/dashboards/);
    const routes = [...source.matchAll(/app\.(get|post|delete)\('([^']+)'/g)].map((match) => match[2]!);
    expect(routes.every((route) => route.startsWith('/api/charts/v1/aion/'))).toBe(true);
  });

  it('o serviço do AION não recebe o serviço/repositório de dashboards guardados na ligação', () => {
    const source = readFileSync(join(__dirname, 'routes.ts'), 'utf8');
    const block = source.slice(source.indexOf('new ChartAionService({'), source.indexOf('registerChartAionRoutes(app'));
    expect(block).not.toMatch(/chartDashboards|ChartDashboard(Service|Repository)|prisma/i);
  });
});
