import { describe, expect, it } from 'vitest';
import { physicalAsset, physicalRack } from './physical-fixtures';
import {
  RACK_GEOMETRY,
  buildRackGeometry,
  distributeAssetHeight,
  maxRackWidth,
  panelScale,
} from './physical-rack-geometry';

const BASE = RACK_GEOMETRY.baseUnitHeight;
const PANEL_INSET = RACK_GEOMETRY.frameInset * 2;

/**
 * Largura útil do rack e expansão visual de uma U: a apresentação oversized
 * (X15) estica o rack inteiro, todo equipamento desenha nessa largura e a
 * ocupação persistida (`startU`/`heightU`) nunca muda.
 */
describe('largura útil do rack', () => {
  it('sem apresentação declarada vale a largura base', () => {
    expect(maxRackWidth([])).toBe(RACK_GEOMETRY.rackWidth);
    expect(maxRackWidth([0, 0])).toBe(RACK_GEOMETRY.rackWidth);
  });

  it('cresce pela maior apresentação declarada (X15 1380, X17 1560)', () => {
    expect(maxRackWidth([RACK_GEOMETRY.rackWidth, 1380])).toBe(1380);
    expect(maxRackWidth([1380, 1560])).toBe(1560);
  });

  it('ignora medidas inválidas em vez de quebrar o desenho', () => {
    expect(maxRackWidth([Number.NaN, Number.POSITIVE_INFINITY, 1000])).toBe(1000);
    expect(maxRackWidth([Number.NaN, Number.NEGATIVE_INFINITY])).toBe(RACK_GEOMETRY.rackWidth);
  });

  it('rack, régua de U e faixa de cabos compartilham a mesma largura', () => {
    const olt = physicalAsset({ id: 'asset-olt', name: 'OLT-01', startU: 4, heightU: 11 });
    const sw = physicalAsset({ id: 'asset-sw', name: 'SW-01', startU: 40, heightU: 1 });
    const geometry = buildRackGeometry(
      physicalRack({ units: 42, assets: [olt, sw] }),
      new Map([['asset-olt', 760]]),
      new Map([['asset-olt', { width: 1380, height: 760 }]]),
    );

    expect(geometry.rackWidth).toBe(1380);
    expect(geometry.width).toBe(RACK_GEOMETRY.rackLeft + 1380 + RACK_GEOMETRY.laneWidth + 24);
    // a largura útil do painel é a mesma conta do canvas para qualquer equipamento
    const panelWidthPx = geometry.rackWidth - PANEL_INSET;
    expect(panelWidthPx).toBe(1348);
    expect(panelWidthPx).toBeGreaterThan(RACK_GEOMETRY.rackWidth - PANEL_INSET);
  });
});

describe('expansão visual de uma U', () => {
  it('1U expande somente a própria unidade; as vizinhas ficam na base', () => {
    const sw = physicalAsset({ id: 'asset-sw', startU: 2, heightU: 1 });
    const geometry = buildRackGeometry(
      physicalRack({ units: 4, assets: [sw] }),
      new Map([['asset-sw', 300]]),
    );
    const heightOf = (unit: number) => geometry.unitByNumber.get(unit)!.height;

    expect(heightOf(2)).toBe(300);
    expect([heightOf(1), heightOf(3), heightOf(4)]).toEqual([BASE, BASE, BASE]);
  });

  it('as unidades acima deslocam e o rack cresce exatamente pelo delta', () => {
    const sw = physicalAsset({ id: 'asset-sw', startU: 2, heightU: 1 });
    const withSwitch = buildRackGeometry(
      physicalRack({ units: 4, assets: [sw] }),
      new Map([['asset-sw', 300]]),
    );
    const without = buildRackGeometry(physicalRack({ units: 4, assets: [] }));

    const placed = withSwitch.assets.get('asset-sw')!;
    // U3 e U4 (acima) continuam na base: o switch começa logo abaixo delas
    expect(placed.top).toBe(RACK_GEOMETRY.topPadding + BASE * 2);
    expect(placed.height).toBe(300);
    // U1 fica logo abaixo do switch, sem sobreposição
    expect(withSwitch.unitByNumber.get(1)!.top).toBe(placed.top + placed.height);
    expect(withSwitch.unitByNumber.get(4)!.top).toBe(RACK_GEOMETRY.topPadding);
    expect(withSwitch.unitByNumber.get(3)!.top).toBe(RACK_GEOMETRY.topPadding + BASE);
    expect(withSwitch.height - without.height).toBe(300 - BASE);
  });

  it('um equipamento de 2U divide a altura entre as suas unidades', () => {
    const chassis = physicalAsset({ id: 'asset-2u', startU: 1, heightU: 2 });
    const geometry = buildRackGeometry(
      physicalRack({ units: 4, assets: [chassis] }),
      new Map([['asset-2u', 400]]),
    );

    expect(distributeAssetHeight(2, 400, BASE)).toEqual([200, 200]);
    expect(geometry.unitByNumber.get(1)!.height).toBe(200);
    expect(geometry.unitByNumber.get(2)!.height).toBe(200);
    expect(geometry.assets.get('asset-2u')!.height).toBe(400);
  });

  it('nunca encolhe abaixo da ocupação física e soma a sobra na última U', () => {
    // 3U pedindo menos que a ocupação física: a base manda
    expect(distributeAssetHeight(3, 60, BASE)).toEqual([30, 30, 30]);
    const heights = distributeAssetHeight(3, 100, BASE);
    expect(heights).toEqual([33, 33, 34]);
    expect(heights.reduce((sum, value) => sum + value, 0)).toBe(100);
  });

  it('startU/heightU persistidos ficam intactos (a expansão é só desenho)', () => {
    const olt = physicalAsset({ id: 'asset-olt', startU: 4, heightU: 11 });
    const geometry = buildRackGeometry(
      physicalRack({ units: 42, assets: [olt] }),
      new Map([['asset-olt', 760]]),
      new Map([['asset-olt', { width: 1380, height: 760 }]]),
    );
    const placed = geometry.assets.get('asset-olt')!;

    expect(placed.startU).toBe(4);
    expect(placed.heightU).toBe(11);
    expect(placed.displayHeight).toBe(760);
    expect(placed.height).toBe(760);
  });

  it('a altura visual nunca passa do limite declarado do rack', () => {
    const switch1u = physicalAsset({ id: 'asset-sw', startU: 40, heightU: 1 });
    const geometry = buildRackGeometry(
      physicalRack({ units: 42, assets: [switch1u] }),
      new Map([['asset-sw', RACK_GEOMETRY.maxAssetHeight + 100]]),
    );

    expect(geometry.assets.get('asset-sw')!.displayHeight).toBe(RACK_GEOMETRY.maxAssetHeight);
    // vizinhas continuam na base: a expansão nunca invade outra U
    expect(geometry.unitByNumber.get(40)!.height).toBe(RACK_GEOMETRY.maxAssetHeight);
    expect(geometry.unitByNumber.get(39)!.height).toBe(BASE);
    expect(geometry.unitByNumber.get(41)!.height).toBe(BASE);
  });

  it('desenho, hitbox e âncora usam a mesma escala de painel', () => {
    // painel de 60 unidades de grade desenhado em 120px → 2px por unidade
    expect(panelScale(60, 120)).toBe(2);
    expect(panelScale(0, 120)).toBe(1);
  });
});
