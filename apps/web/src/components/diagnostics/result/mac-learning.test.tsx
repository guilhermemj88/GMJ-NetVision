// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { VsiDiagnosticResult, VsiMacComparison, VsiMacEndpointTable, VsiMacLearning } from '@gmj/shared';
import { VsiDiagnosticResultView } from './result-view';
import { buildMacSection, macComparisonSummary, macCountLabel, macStateTone, MAC_STATE_LABEL } from './mac-model';
import { vsi1809Result as base, VSI_1809_IDS } from './vsi-1809.fixture';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});

const CMD = 'display mac-address vsi 3534-73S-IP';
const table = (role: 'LOCAL' | 'REMOTE', patch: Partial<VsiMacEndpointTable> = {}): VsiMacEndpointTable => ({
  hostId: role === 'LOCAL' ? VSI_1809_IDS.LOCAL : VSI_1809_IDS.REMOTE,
  name: role === 'LOCAL' ? 'BHE-VTA-S6750-MPLS-01' : 'CEM-CEN-6730-MPLS-01',
  role,
  state: 'COLLECTED',
  reason: null,
  message: '2 MAC(s) aprendido(s): 2 em AC, 0 via PW.',
  command: CMD,
  declaredTotal: 2,
  parsedCount: 2,
  entries: [
    { mac: '14eb-08bf-0001', learnedFrom: 'Eth-Trunk1', source: 'AC', type: 'dynamic', ageSeconds: 131161 },
    { mac: 'f0a9-511e-0002', learnedFrom: 'Eth-Trunk6', source: 'AC', type: 'dynamic', ageSeconds: null },
  ],
  entriesCapped: false,
  bySource: [
    { learnedFrom: 'Eth-Trunk1', source: 'AC', count: 1 },
    { learnedFrom: 'Eth-Trunk6', source: 'AC', count: 1 },
  ],
  evidenceId: null,
  syntax: { release: 'S6750 V600R024C00SPC500', status: 'HOMOLOGATED' },
  ...patch,
});
const NO_CMP: VsiMacComparison = {
  state: 'PARTIAL',
  common: 0,
  onlyLocal: 0,
  onlyRemote: 0,
  commonEntries: [],
  commonEntriesCapped: false,
  inconsistencies: [],
  notes: ['PE remoto não consultado: sem comparação entre PEs.'],
};
const mac = (endpoints: VsiMacEndpointTable[], comparison: VsiMacComparison = NO_CMP): VsiMacLearning => ({
  vsiName: '3534-73S-IP',
  scope: 'SELECTED_VSI_ONLY',
  maxEntriesPerEndpoint: 500,
  endpoints,
  comparison,
});
async function render(result: VsiDiagnosticResult): Promise<string> {
  const { createElement } = await import('react');
  await act(async () => root.render(createElement(VsiDiagnosticResultView, { result })));
  return container.textContent ?? '';
}
const withMac = (m: VsiMacLearning | undefined): VsiDiagnosticResult => ({
  ...base,
  ...(m ? { macLearning: m } : {}),
});
const sectionOf = () =>
  [...container.querySelectorAll('details')].find((d) => d.querySelector('summary')?.textContent?.includes('Aprendizado MAC')) ?? null;

describe('seção "Aprendizado MAC — VSI"', () => {
  it('não aparece em execuções sem aprendizado MAC (resultados antigos) e os painéis existentes continuam', async () => {
    const text = await render(withMac(undefined));
    expect(sectionOf()).toBeNull();
    for (const title of ['Underlay', 'VSI', 'PW', 'AC', 'Reachability', 'Contexto de execução', 'Evidências e comandos'])
      expect(text).toContain(title);
  });

  it('mostra PE local e PE remoto separados, com quantidade, tabela, origem e comando', async () => {
    const remote = table('REMOTE', {
      message: '1 MAC(s) aprendido(s): 0 em AC, 1 via PW.',
      declaredTotal: 1,
      parsedCount: 1,
      entries: [{ mac: '14eb-08bf-0001', learnedFrom: '10.100.101.255', source: 'PW', type: 'dynamic', ageSeconds: null }],
      bySource: [{ learnedFrom: '10.100.101.255', source: 'PW', count: 1 }],
    });
    const cmp: VsiMacComparison = {
      state: 'COMPARED',
      common: 1,
      onlyLocal: 1,
      onlyRemote: 0,
      commonEntries: [
        {
          mac: '14eb-08bf-0001',
          local: { learnedFrom: 'Eth-Trunk1', source: 'AC' },
          remote: { learnedFrom: '10.100.101.255', source: 'PW' },
          relation: 'AC_LOCAL_PW_REMOTE',
        },
      ],
      commonEntriesCapped: false,
      inconsistencies: [],
      notes: ['AC/PW refletem somente o campo Learned-From de cada PE; o NetVision não infere a direção do tráfego.'],
    };
    const text = await render(withMac(mac([table('LOCAL'), remote], cmp)));
    const section = sectionOf()!;
    expect(section).not.toBeNull();
    expect(section.querySelector('summary')!.textContent).toContain('local: 2 MACs · remoto: 1 MAC');
    const local = section.querySelector('[data-testid="mac-local"]')!;
    const rem = section.querySelector('[data-testid="mac-remote"]')!;
    expect(local.textContent).toContain('PE local · BHE-VTA-S6750-MPLS-01');
    expect(local.textContent).toContain('2 MACs aprendidos');
    expect(local.textContent).toContain('14eb-08bf-0001');
    expect(local.textContent).toContain('Eth-Trunk1');
    expect(local.textContent).toContain(CMD);
    expect(rem.textContent).toContain('PE remoto · CEM-CEN-6730-MPLS-01');
    expect(rem.textContent).toContain('10.100.101.255');
    expect(rem.textContent).toContain('PW');
    const cmpText = section.querySelector('[data-testid="mac-comparison"]')!.textContent!;
    expect(cmpText).toContain('1 em comum · 1 só no local · 0 só no remoto');
    expect(cmpText).toContain('AC no PE local · PW no PE remoto (peer = PE local)');
    expect(cmpText).toContain('não infere a direção');
    expect(cmpText).toContain('Nenhuma inconsistência de origem');
    expect(text).toContain('Ausência de MAC, tabela vazia, timeout ou resposta truncada não indicam falha do circuito');
  });

  it.each([
    ['EMPTY', 'VAZIA', 'ok'],
    ['NOT_AUTHORIZED', 'NÃO AUTORIZADA', 'neutral'],
    ['UNSUPPORTED', 'NÃO SUPORTADA', 'neutral'],
    ['TIMEOUT', 'TEMPO ESGOTADO', 'attention'],
    ['TRUNCATED', 'TRUNCADA', 'attention'],
    ['NOT_RUN', 'NÃO EXECUTADA', 'neutral'],
    ['ERROR', 'ERRO DE COLETA', 'attention'],
  ] as const)('estado %s é exibido de forma distinta (%s) e nunca como falha', async (state, label, tone) => {
    const bad = table('REMOTE', {
      state,
      reason: state,
      message: `mensagem ${state}`,
      command: state === 'NOT_AUTHORIZED' || state === 'NOT_RUN' ? null : CMD,
      declaredTotal: null,
      parsedCount: 0,
      entries: [],
      bySource: [],
    });
    expect(macStateTone(state)).toBe(tone);
    expect(MAC_STATE_LABEL[state]).toBe(label);
    await render(withMac(mac([table('LOCAL'), bad])));
    const rem = sectionOf()!.querySelector('[data-testid="mac-remote"]')!;
    expect(rem.textContent).toContain(label);
    expect(rem.textContent).toContain(`mensagem ${state}`);
    expect(rem.textContent).not.toMatch(/FAILED|FALHA DO CIRCUITO/);
    expect(container.querySelector('header')!.textContent).toContain('OK'); // veredito principal intocado
    if (state === 'NOT_AUTHORIZED' || state === 'NOT_RUN') expect(rem.textContent).toContain('nenhum comando enviado a este PE');
  });

  it('avisa quando a sintaxe é candidata na release do PE e não avisa quando é homologada', async () => {
    const candidate = table('REMOTE', { syntax: { release: 'S6730 V200R022C00SPC500', status: 'CANDIDATE' } });
    await render(withMac(mac([table('LOCAL'), candidate])));
    const remoteNote = sectionOf()!.querySelector('[data-testid="mac-remote"] [data-testid="mac-syntax-note"]');
    expect(remoteNote!.textContent).toContain('S6730 V200R022C00SPC500');
    expect(remoteNote!.textContent).toContain('candidata');
    expect(sectionOf()!.querySelector('[data-testid="mac-local"] [data-testid="mac-syntax-note"]')).toBeNull();
    const unknown = table('LOCAL', { syntax: { release: null, status: 'UNKNOWN' } });
    await render(withMac(mac([unknown, table('REMOTE')])));
    expect(sectionOf()!.querySelector('[data-testid="mac-local"] [data-testid="mac-syntax-note"]')!.textContent).toContain('não identificada');
  });

  it('mostra as possíveis inconsistências e coloca a seção em atenção', async () => {
    const cmp: VsiMacComparison = {
      ...NO_CMP,
      state: 'COMPARED',
      common: 1,
      commonEntries: [
        { mac: '14eb-08bf-0001', local: { learnedFrom: 'Eth-Trunk1', source: 'AC' }, remote: { learnedFrom: 'Eth-Trunk9', source: 'AC' }, relation: 'BOTH_AC' },
      ],
      inconsistencies: [{ code: 'MAC_BOTH_AC', mac: '14eb-08bf-0001', message: '14eb-08bf-0001 aprendido em AC nos dois PEs.' }],
    };
    await render(withMac(mac([table('LOCAL'), table('REMOTE')], cmp)));
    const section = sectionOf()!;
    expect(section.className).toMatch(/section_attention/);
    expect(section.querySelector('ul[aria-label="Possíveis inconsistências MAC"]')!.textContent).toContain('aprendido em AC nos dois PEs');
    expect(section.textContent).toContain('AC nos dois PEs (inconsistência)');
  });

  it('com origem não classificada em MAC comum, não declara que a coerência foi verificada', async () => {
    await render(
      withMac(
        mac([table('LOCAL'), table('REMOTE')], {
          ...NO_CMP,
          state: 'COMPARED',
          common: 1,
          commonEntries: [
            {
              mac: '14eb-08bf-0001',
              local: { learnedFrom: 'Eth-Trunk1', source: 'UNKNOWN' },
              remote: { learnedFrom: 'Eth-Trunk6', source: 'UNKNOWN' },
              relation: 'UNKNOWN_SOURCE',
            },
          ],
        }),
      ),
    );
    const text = container.querySelector('[data-testid="mac-comparison"]')!.textContent!;
    expect(text).toContain('a coerência NÃO foi avaliada');
    expect(text).not.toContain('Nenhuma inconsistência de origem encontrada');
  });

  it('abre a saída bruta preservada como evidência', async () => {
    const evidence = {
      id: 'ev-mac-local',
      hostId: VSI_1809_IDS.LOCAL,
      source: 'LIVE_SSH' as const,
      observedAt: '2026-11-24T12:00:00.000Z',
      collectedAt: '2026-11-24T12:00:00.000Z',
      command: CMD,
      output: '<PE>display mac-address vsi 3534-73S-IP\n14eb-08bf-0001 -/3534-73S-IP/- Eth-Trunk1 dynamic\nTotal items: 1',
      complete: true,
    };
    await render({ ...withMac(mac([table('LOCAL', { evidenceId: evidence.id }), table('REMOTE')])), evidence: [...base.evidence, evidence] });
    const button = [...sectionOf()!.querySelectorAll('button')].find((b) => b.textContent === 'abrir saída bruta')!;
    expect(button).toBeTruthy();
    await act(async () => button.click());
    const tab = [...document.querySelectorAll('button')].find((b) => b.textContent === 'Saída bruta')!;
    expect(tab).toBeTruthy();
    await act(async () => tab.click());
    expect(document.body.textContent).toContain('Total items: 1');
  });
});

describe('modelo de apresentação MAC', () => {
  it('rotula contagens sem inventar quando a tabela não é completa', () => {
    expect(macCountLabel(table('LOCAL'))).toBe('2 MACs aprendidos');
    expect(macCountLabel(table('LOCAL', { parsedCount: 1, declaredTotal: 1, entries: [] }))).toBe('1 MAC aprendido');
    expect(macCountLabel(table('LOCAL', { state: 'TRUNCATED', parsedCount: 3, declaredTotal: 9 }))).toBe('incompleta: 3 linhas reconhecidas de 9 declaradas');
    expect(macCountLabel(table('LOCAL', { state: 'TIMEOUT', parsedCount: 0 }))).toBe('quantidade indisponível');
    expect(macCountLabel(table('LOCAL', { parsedCount: 5, declaredTotal: 7 }))).toContain('equipamento declarou 7');
  });
  it('resume a comparação por estado', () => {
    expect(macComparisonSummary({ ...NO_CMP, state: 'NOT_AVAILABLE' })).toMatch(/nenhuma tabela completa/);
    expect(macComparisonSummary(NO_CMP)).toMatch(/somente uma tabela completa/);
    expect(macComparisonSummary({ ...NO_CMP, state: 'COMPARED', common: 3, onlyLocal: 1, onlyRemote: 2 })).toBe('3 em comum · 1 só no local · 2 só no remoto');
  });
  it('tom da seção: ok só se todas completas e sem inconsistência; atenção com timeout/inconsistência; neutro sem coleta', () => {
    expect(buildMacSection(mac([table('LOCAL'), table('REMOTE')])).tone).toBe('ok');
    expect(buildMacSection(mac([table('LOCAL'), table('REMOTE', { state: 'TIMEOUT' })])).tone).toBe('attention');
    expect(buildMacSection(mac([table('LOCAL', { state: 'NOT_AUTHORIZED' }), table('REMOTE', { state: 'NOT_RUN' })])).tone).toBe('neutral');
    expect(
      buildMacSection(mac([table('LOCAL'), table('REMOTE')], { ...NO_CMP, inconsistencies: [{ code: 'MAC_BOTH_PW', mac: 'x', message: 'm' }] })).tone,
    ).toBe('attention');
  });
});

describe('colunas opcionais da tabela MAC', () => {
  const headers = (name: string) =>
    [...container.querySelectorAll(`table[aria-label="Tabela MAC — ${name}"] th`)].map((th) => th.textContent);
  const local = 'BHE-VTA-S6750-MPLS-01';

  it('VLAN e idade só viram coluna quando o equipamento as informa', async () => {
    const without = await render(
      withMac(mac([table('LOCAL', { entries: [{ mac: '14eb-08bf-0001', learnedFrom: 'Eth-Trunk1', source: 'AC', type: 'dynamic', ageSeconds: null, vlan: null }] })])),
    );
    expect(headers(local)).toEqual(['MAC', 'Learned-From', 'Natureza', 'Tipo']);
    expect(without).toContain('Não informado pelo equipamento nesta tabela: VLAN e idade.');
  });
  it('mostra a VLAN informada', async () => {
    const text = await render(
      withMac(mac([table('LOCAL', { entries: [{ mac: '14eb-08bf-0001', learnedFrom: 'Eth-Trunk1', source: 'AC', type: 'dynamic', ageSeconds: 10, vlan: '3066' }] })])),
    );
    expect(headers(local)).toEqual(['MAC', 'Learned-From', 'VLAN', 'Natureza', 'Tipo', 'Idade (s)']);
    expect(text).toContain('3066');
    expect(text).not.toContain('Não informado pelo equipamento nesta tabela');
  });
});
