/* @vitest-environment jsdom */

import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type {
  PhysicalHardwareApplyResult,
  PhysicalHardwareDiscoveryPreview,
  PhysicalHardwareDiscoverySlot,
} from '@gmj/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { PhysicalHardwareDiscoveryPanel } from './physical-hardware-discovery';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

function slot(partial: Partial<PhysicalHardwareDiscoverySlot> = {}): PhysicalHardwareDiscoverySlot {
  return {
    slotKey: 'slot-1',
    slotNumber: 1,
    role: 'SERVICE',
    moduleKeys: ['huawei-h907cghf'],
    observedContainerIndex: '26544180',
    board: {
      entityIndex: '26544190',
      name: 'H907CGHF',
      modelName: 'H907CGHF',
      descr: 'Huawei H907CGHF board',
      isFru: true,
      templateKey: 'huawei-h907cghf',
      match: 'EXACT',
      matchStage: 'modelName→partNumber',
      candidates: [],
    },
    persisted: {
      moduleId: 'module-1',
      model: 'H907CGHF',
      templateKey: 'huawei-h907cghf',
      hasCable: false,
      hasMapping: false,
    },
    action: 'KEEP',
    reason: 'Placa observada coincide com o módulo instalado.',
    plannedPortCount: 16,
    evidence: ['container 26544180 (SLOT 300) → slot 1', 'board class 9 dentro do container'],
    ...partial,
  };
}

const preview: PhysicalHardwareDiscoveryPreview = {
  assetId: 'asset-olt',
  deviceId: 'host-x15',
  discoveredAt: '2026-06-01T12:00:00.000Z',
  source: 'SNMP_ENTITY_MIB',
  previewId: 'preview-x15-hash',
  durationMs: 481,
  chassis: { entityIndex: '26544180', name: 'MA5800-X15', model: 'MA5800-X15', descr: 'Huawei MA5800-X15' },
  counts: { entities: 82, slots: 20, boards: 8, boardsMapped: 8, boardsUnknown: 0, structural: 3, ports: 49 },
  slots: [
    slot(),
    slot({ slotKey: 'slot-5', slotNumber: 5, board: null, persisted: null, action: 'EMPTY', reason: 'Slot sem board publicada.', plannedPortCount: null, evidence: [] }),
    slot({ slotKey: 'slot-7', slotNumber: 7, persisted: null, action: 'ADD', reason: 'Placa observada ainda não instalada.', plannedPortCount: 16 }),
    slot({ slotKey: 'slot-9', slotNumber: 9, role: 'CONTROL', action: 'REPLACE', reason: 'Modelo instalado difere do observado.', plannedPortCount: null }),
    slot({ slotKey: 'slot-11', slotNumber: 11, role: null, moduleKeys: [], board: { entityIndex: '999', name: 'H8XXX', modelName: 'H8XXX', descr: '', isFru: true, templateKey: null, match: 'AMBIGUOUS', matchStage: null, candidates: ['huawei-h8xxx-a', 'huawei-h8xxx-b'] }, persisted: null, action: 'AMBIGUOUS', reason: 'Mais de um módulo casa com a placa.', plannedPortCount: null }),
    slot({ slotKey: 'slot-19', slotNumber: 19, role: 'POWER', moduleKeys: ['huawei-h903pila'], action: 'CONFLICT', reason: 'observada huawei-h903pila; inventário tem H903PILA com cabo/mapeamento — substituição automática bloqueada', plannedPortCount: 0 }),
  ],
  structuralEntities: [
    { entityIndex: '26544170', kind: 'FAN', name: 'H902FMLA', modelName: 'H902FMLA', descr: 'FAN tray', reason: 'Classe 9 fora de container SLOT: entidade estrutural.' },
  ],
  unknownEntities: [
    { entityIndex: '26544200', kind: 'OTHER', name: 'SENSOR-9', modelName: '', descr: '', reason: 'Entidade publicada sem papel físico reconhecido.' },
  ],
  warnings: ['Slot 1 não publicou descrição de board.'],
};

let container: HTMLDivElement;
let root: Root;

function render(
  value: PhysicalHardwareDiscoveryPreview = preview,
  extra: {
    onApply?: (slots: number[]) => void;
    applying?: boolean;
    applyResult?: PhysicalHardwareApplyResult | null;
  } = {},
): void {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => {
    root.render(createElement(PhysicalHardwareDiscoveryPanel, { preview: value, ...extra }));
  });
}

beforeEach(() => {
  document.body.innerHTML = '';
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe('PhysicalHardwareDiscoveryPanel', () => {
  it('mostra o resumo da leitura sem sugerir escrita', () => {
    render();
    expect(container.textContent).toContain('ENTITY-MIB');
    expect(container.textContent).toContain('20 slots');
    expect(container.textContent).toContain('8 placas');
    expect(container.textContent).toContain('49 portas no equipamento');
    expect(container.textContent).toContain('Nenhuma placa, porta ou conexão é criada');
  });

  it('lista slot, equipamento, template, inventário e ação por slot', () => {
    render();
    const rows = [...container.querySelectorAll('.physical-discovery__row')];
    expect(rows).toHaveLength(6);
    const first = rows[0]!;
    expect(first.textContent).toContain('SLOT 1');
    expect(first.textContent).toContain('H907CGHF');
    expect(first.textContent).toContain('huawei-h907cghf');
    expect(first.querySelector('.physical-discovery__action')?.textContent).toBe('KEEP');
    expect(first.textContent).toContain('16');
  });

  it('distingue EMPTY, ADD, REPLACE, AMBIGUOUS e CONFLICT com tons próprios', () => {
    render();
    const actions = [...container.querySelectorAll('.physical-discovery__action')].map(
      (node) => node.textContent,
    );
    expect(actions).toEqual(['KEEP', 'EMPTY', 'ADD', 'REPLACE', 'AMBIGUOUS', 'CONFLICT']);
    const tones = [...container.querySelectorAll('.physical-discovery__row')].map(
      (node) => node.className,
    );
    expect(tones[1]).toContain('is-empty');
    expect(tones[2]).toContain('is-add');
    expect(tones[3]).toContain('is-replace');
    expect(tones[4]).toContain('is-unknown');
    expect(tones[5]).toContain('is-danger');
    expect(container.textContent).toContain('substituição automática bloqueada');
    expect(container.textContent).toContain('1 slot sem board publicada');
  });

  it('expõe candidatos de match ambíguo e a trilha de evidência', () => {
    render();
    expect(container.textContent).toContain('candidatos: huawei-h8xxx-a, huawei-h8xxx-b');
    const details = [...container.querySelectorAll('.physical-discovery__row details')];
    expect(details.length).toBeGreaterThan(0);
    expect(details[0]!.textContent).toContain('Evidência (2)');
    expect(details[0]!.textContent).toContain('slot 1');
  });

  it('separa entidades estruturais/ignoradas e avisos da leitura', () => {
    render();
    expect(container.textContent).toContain('Entidades estruturais ignoradas (2)');
    expect(container.textContent).toContain('H902FMLA');
    expect(container.textContent).toContain('SENSOR-9');
    expect(container.querySelectorAll('.physical-discovery__warnings li')).toHaveLength(1);
    expect(container.textContent).toContain('Slot 1 não publicou descrição de board.');
  });
});

describe('PhysicalHardwareDiscoveryPanel · APPLY controlado (C2)', () => {
  function eligibleSlots(): number[] {
    return [
      ...container.querySelectorAll<HTMLInputElement>('.physical-discovery__pick input'),
    ].map((input) => Number(input.closest('.physical-discovery__row')!.querySelector('strong')!.textContent!.replace(/\D/g, '')));
  }

  it('sem permissão de aplicação o painel continua somente leitura', () => {
    render();
    expect(container.querySelectorAll('.physical-discovery__pick')).toHaveLength(0);
    expect(container.querySelector('.physical-discovery__apply')).toBeNull();
    expect(container.textContent).toContain('Nenhuma placa, porta ou conexão é criada nesta etapa');
  });

  it('oferece checkbox apenas para slots elegíveis (ADD / REPLACE sem dependência)', () => {
    render(preview, { onApply: () => undefined });
    // ADD (slot 7) e REPLACE sem dependência (slot 9); EMPTY/AMBIGUOUS/CONFLICT ficam de fora
    expect(eligibleSlots()).toEqual([7, 9]);
    expect(container.textContent).toContain('2 slot(s) elegível(is) para aplicação segura');
    expect(container.textContent).toContain('o lote é atômico: ou todos entram, ou nenhum');
  });

  it('seleciona elegíveis e devolve os slots ordenados ao aplicar', () => {
    const applied: number[][] = [];
    render(preview, { onApply: (slots) => applied.push(slots) });

    const selectAll = [...container.querySelectorAll('button')].find((button) =>
      button.textContent?.includes('Selecionar elegíveis'),
    )!;
    act(() => {
      selectAll.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    });
    expect(container.querySelectorAll('.physical-discovery__pick input:checked')).toHaveLength(2);

    const applyButton = [...container.querySelectorAll('button')].find((button) =>
      button.textContent?.includes('Aplicar 2 slot(s)'),
    )!;
    act(() => {
      applyButton.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    });
    expect(applied).toEqual([[7, 9]]);
  });

  it('mostra o resultado do apply por slot e lembra de refazer a descoberta', () => {
    const result: PhysicalHardwareApplyResult = {
      assetId: 'asset-olt',
      deviceId: 'host-x15',
      previewId: 'preview-x15-hash',
      appliedAt: '2026-10-10T00:00:00.000Z',
      durationMs: 120,
      slots: [
        {
          slotNumber: 7,
          action: 'ADD',
          outcome: 'APPLIED',
          reason: 'board huawei-h907cghf instalada no slot 7',
          moduleId: 'module-7',
          moduleKey: 'huawei-h907cghf',
          portsCreated: 16,
          portNames: ['PON-1', 'PON-2', 'PON-3', 'PON-4'],
        },
        {
          slotNumber: 5,
          action: 'EMPTY',
          outcome: 'SKIPPED',
          reason: 'ação EMPTY não é aplicável nesta fase',
          moduleId: null,
          moduleKey: null,
          portsCreated: 0,
          portNames: [],
        },
      ],
      applied: 1,
      skipped: 1,
      failed: 0,
    };
    render(preview, { onApply: () => undefined, applyResult: result });

    expect(container.textContent).toContain('APPLY: 1 aplicado(s) · 1 ignorado(s) · 0 falha(s)');
    expect(container.textContent).toContain('SLOT 7 · ADD · APPLIED');
    expect(container.textContent).toContain('16 portas: PON-1, PON-2, PON-3, …');
    expect(container.textContent).toContain('Rode a descoberta novamente para conferir o slot aplicado como KEEP.');
    expect(container.querySelector('.physical-discovery__result li')?.className).toContain('is-applied');
  });
});
