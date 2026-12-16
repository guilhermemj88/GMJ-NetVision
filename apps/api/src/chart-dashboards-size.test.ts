import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  CHART_DASHBOARD_STORAGE_LIMITS,
  chartDashboardDefinitionSizeIssue,
  jsonbTextByteLength,
  validateChartDashboard,
} from '@gmj/shared';
import { buildApp } from './app';

/**
 * Integração: teto de 1 MiB (V2, persistida por seções) e 64 KiB por seção, medidos como o CHECK `octet_length(...::text)`
 * do PostgreSQL. A API recusa com 413 o que o PostgreSQL recusaria e aceita definições grandes (> 128 KiB) via seções.
 */
const LIMIT = CHART_DASHBOARD_STORAGE_LIMITS.maxDefinitionBytes;
const REFS = Array.from({ length: 12 }, (_, index) => `Q${index}`);
const TITLE = 'Limite exato';
const PANELS_PER_SECTION = 8;
/** chartDashboardUidFromTitle('Limite exato', randomBytes(4).toString('hex')) — mesmo comprimento que o uid gerado. */
const META = { uid: 'limite-exato-00000000', title: TITLE };

function baseDefinition(): Record<string, unknown> {
  const sections = [];
  for (let s = 0; s < 64; s += 1) sections.push({ id: `s${s}`, title: `Seção ${s}`, collapsible: true });
  const panels = [];
  for (let p = 0; p < 512; p += 1) {
    const queries = [];
    for (let q = 0; q < 11; q += 1) {
      queries.push({
        refId: REFS[q]!,
        metric: q % 2 === 0 ? 'interface.traffic.rx_bps' : 'interface.traffic.tx_bps',
        target: { interfaceId: `agg-centro-if-${(q % 6) + 1}` },
        legend: `RX/TX agg-centro-if-${(q % 6) + 1} — tráfego agregado`,
      });
    }
    const local = p % PANELS_PER_SECTION;
    panels.push({
      id: `p${String(p + 1).padStart(3, '0')}`,
      type: 'timeseries',
      title: `Painel ${p + 1} — tráfego`,
      description: 'Descrição do painel de teste para o limite de armazenamento.',
      sectionId: `s${Math.floor(p / PANELS_PER_SECTION)}`,
      gridPos: { x: (local % 2) * 12, y: Math.floor(local / 2) * 8, w: 12, h: 8 },
      queries,
    });
  }
  return {
    schemaVersion: 2,
    uid: 'origem',
    title: 'origem',
    time: { from: 'now-6h', to: 'now' },
    refresh: null,
    variables: [{ name: 'device', label: 'Equipamento' }],
    sections,
    panels,
  };
}

/** Emula o que o serviço grava: `validateChartDashboard` sobre o candidato com uid/título/descrição do registro. */
function storedShape(input: Record<string, unknown>): Record<string, unknown> {
  const first = validateChartDashboard(input);
  if (!first.ok) throw new Error('definição de teste inválida: ' + JSON.stringify(first.issues.slice(0, 3)));
  const { readOnly: _readOnly, description: _description, ...rest } = first.dashboard;
  const second = validateChartDashboard({ ...rest, uid: META.uid, title: META.title });
  if (!second.ok) throw new Error('definição de teste inválida: ' + JSON.stringify(second.issues.slice(0, 3)));
  return second.dashboard as unknown as Record<string, unknown>;
}

/** Ajusta os títulos dos painéis (até 120 caracteres) até `measure()` valer exatamente `target` bytes. */
function padToSize(input: Record<string, unknown>, target: number, measure: () => number): Record<string, unknown> {
  let delta = target - measure();
  if (delta < 0) throw new Error(`base maior que o alvo: ${target - delta}`);
  for (const panel of input.panels as Array<{ title: string }>) {
    if (delta <= 0) break;
    const add = Math.min(120 - [...panel.title].length, delta);
    panel.title += 'x'.repeat(add);
    delta -= add;
  }
  if (delta !== 0) throw new Error(`sem capacidade para ajustar ${delta} bytes`);
  const bytes = measure();
  if (bytes !== target) throw new Error(`ajuste falhou: ${bytes} != ${target}`);
  return input;
}

/** Definição cujo objeto GRAVADO (com uid/título do registro) tem exatamente `target` bytes jsonb. */
function paddedDefinition(target: number): Record<string, unknown> {
  const input = baseDefinition();
  return padToSize(input, target, () => jsonbTextByteLength(storedShape(input)));
}

/** Definição cujo próprio texto jsonb (o que a validação de rascunho mede) tem exatamente `target` bytes. */
function paddedDraft(target: number): Record<string, unknown> {
  const input = baseDefinition();
  return padToSize(input, target, () => jsonbTextByteLength(input));
}

describe('teto de 1 MiB da definição (jsonb) na API (V2 por seções)', () => {
  let app: FastifyInstance;
  let cookie: string;

  beforeEach(async () => {
    app = await buildApp({ requireAuth: true });
    const login = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { usernameOrEmail: 'admin', password: 'admin' } });
    expect(login.statusCode).toBe(200);
    const setCookie = ([] as unknown[]).concat(login.headers['set-cookie']).find((item) => typeof item === 'string' && item.startsWith('netvision_session=')) as string;
    cookie = setCookie.split(';')[0]!;
  });

  afterEach(async () => {
    await app.close();
  });

  it('aceita definição válida de 512 painéis com exatamente 1 MiB jsonb (por seções) e grava-a', async () => {
    const definition = paddedDefinition(LIMIT);
    const created = await app.inject({ method: 'POST', url: '/api/charts/v1/dashboards', headers: { cookie }, payload: { title: TITLE, visibility: 'PRIVATE', definition } });
    expect(created.statusCode).toBe(201);
    const record = created.json();
    expect(jsonbTextByteLength(record.definition)).toBe(LIMIT);
    expect(record.panelCount).toBe(512);
    expect(chartDashboardDefinitionSizeIssue(record.definition)).toBeNull();
  });

  it('recusa com 413 (e não grava) definição de 1 MiB + 1 byte jsonb cujo JSON compacto ainda cabe no corpo', async () => {
    const definition = paddedDefinition(LIMIT + 1);
    expect(Buffer.byteLength(JSON.stringify(definition), 'utf8')).toBeLessThan(LIMIT);
    const created = await app.inject({ method: 'POST', url: '/api/charts/v1/dashboards', headers: { cookie }, payload: { title: TITLE, visibility: 'PRIVATE', definition } });
    expect(created.statusCode).toBe(413);
    expect(created.json()).toMatchObject({ code: 'CHARTS_DASHBOARD_TOO_LARGE', message: 'Definição maior que 1024 KiB.' });
    const list = await app.inject({ method: 'GET', url: '/api/charts/v1/dashboards', headers: { cookie } });
    expect(list.json().dashboards).toHaveLength(0);
  });

  it('a validação de rascunho devolve o problema de tamanho para 1 MiB + 1 e ok para 1 MiB', async () => {
    const atLimit = await app.inject({ method: 'POST', url: '/api/charts/v1/dashboards/validate', headers: { cookie }, payload: { definition: paddedDraft(LIMIT) } });
    expect(atLimit.statusCode).toBe(200);
    expect(atLimit.json().ok).toBe(true);
    const overLimit = await app.inject({ method: 'POST', url: '/api/charts/v1/dashboards/validate', headers: { cookie }, payload: { definition: paddedDraft(LIMIT + 1) } });
    expect(overLimit.statusCode).toBe(200);
    expect(overLimit.json()).toMatchObject({ ok: false, dashboard: null, issues: [{ path: '$', message: 'Definição maior que 1024 KiB.' }] });
  });

  it('recusa com 413 uma seção acima de 64 KiB mesmo com o dashboard abaixo de 1 MiB', async () => {
    const queries = Array.from({ length: 60 }, (_, q) => ({
      refId: `Q${q}`,
      metric: q % 2 === 0 ? 'interface.traffic.rx_bps' : 'interface.traffic.tx_bps',
      target: { interfaceId: `agg-centro-if-${(q % 6) + 1}` },
      legend: `RX/TX agg-centro-if-${(q % 6) + 1} — tráfego agregado`,
    }));
    const panels = Array.from({ length: 8 }, (_, p) => ({
      id: `p${p + 1}`,
      type: 'timeseries',
      title: `Painel ${p + 1}`,
      sectionId: 's1',
      gridPos: { x: (p % 2) * 12, y: Math.floor(p / 2) * 8, w: 12, h: 8 },
      queries,
    }));
    const definition = {
      schemaVersion: 2,
      uid: 'secao-grande',
      title: 'Seção grande',
      time: { from: 'now-24h', to: 'now' },
      refresh: null,
      variables: [],
      sections: [{ id: 's1', title: 'Seção grande' }],
      panels,
    };
    const checked = validateChartDashboard(definition);
    expect(checked.ok).toBe(true);
    expect(jsonbTextByteLength(definition)).toBeLessThan(LIMIT);
    const created = await app.inject({ method: 'POST', url: '/api/charts/v1/dashboards', headers: { cookie }, payload: { title: TITLE, visibility: 'PRIVATE', definition } });
    expect(created.statusCode).toBe(413);
    expect(created.json()).toMatchObject({ code: 'CHARTS_DASHBOARD_TOO_LARGE', message: 'Seção maior que 64 KiB.' });
  });

  it('PUT acima do limite devolve 413 e mantém a versão e a definição gravadas', async () => {
    const small = { ...baseDefinition(), panels: (baseDefinition().panels as unknown[]).slice(0, 1) };
    const created = await app.inject({ method: 'POST', url: '/api/charts/v1/dashboards', headers: { cookie }, payload: { title: TITLE, visibility: 'PRIVATE', definition: small } });
    expect(created.statusCode).toBe(201);
    const id = created.json().id as string;
    const update = await app.inject({ method: 'PUT', url: `/api/charts/v1/dashboards/${id}`, headers: { cookie }, payload: { version: 1, definition: paddedDefinition(LIMIT + 1) } });
    expect(update.statusCode).toBe(413);
    expect(update.json()).toMatchObject({ code: 'CHARTS_DASHBOARD_TOO_LARGE' });
    const stored = await app.inject({ method: 'GET', url: `/api/charts/v1/dashboards/${id}`, headers: { cookie } });
    expect(stored.statusCode).toBe(200);
    expect(stored.json().version).toBe(1);
    expect(jsonbTextByteLength(stored.json().definition)).toBeLessThan(LIMIT);
  });
});
