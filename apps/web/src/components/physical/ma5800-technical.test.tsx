// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  ma5800TechnicalMap,
  ma5800TechnicalSize,
  ma5800BoardGeometry,
  ma5800BoardProfile,
} from './ma5800-technical';
import {
  modularChassisMap,
  modulePortAnchorPx,
  validateModularChassisMap,
} from './modular-chassis-map';
import { buildModulePanelLayout } from './physical-panel-layout';
import { buildSlotLabAsset, buildSlotLabCatalog, type SlotLabState } from './slot-lab';
import { PhysicalRackCanvas } from './physical-rack-canvas';
import { physicalRack, physicalAsset } from './physical-fixtures';
import { buildRackGeometry } from './physical-rack-geometry';

const noop = () => undefined;
for (const [key, control, power] of [
  ['huawei-ma5800-x15', 8, 18],
  ['huawei-ma5800-x17', 9, 20],
] as const) {
  describe(key, () => {
    const state: SlotLabState = {
      0: 'huawei-h902mpla',
      1: 'huawei-gpfd-16',
      2: 'huawei-xgspon-16',
      [control]: 'huawei-h901mpsc',
      [power]: 'huawei-pac600s12-cb',
      [power + 1]: 'huawei-pac600s12-cb',
    };
    const asset = buildSlotLabAsset(key, state);
    const entry = buildSlotLabCatalog(key, state);

    it('preserves map identity, ordinals, roles and power bays without mutating REAL', () => {
      const map = modularChassisMap(key)!;
      const original = JSON.stringify(map);
      const technical = ma5800TechnicalMap(map);
      expect(technical.slots).toHaveLength(power + 2);
      expect(technical.slots.map((s) => [s.slotKey, s.ordinal, s.role])).toEqual(
        map.slots.map((s) => [s.slotKey, s.ordinal, s.role]),
      );
      expect(technical.slots.filter((s) => s.role === 'POWER')).toEqual(
        map.slots.filter((s) => s.role === 'POWER'),
      );
      expect(validateModularChassisMap(technical)).toEqual([]);
      expect(JSON.stringify(map)).toBe(original);
    });

    it('keeps installed ports, one vertical column, and precise clickable anchor centers', () => {
      for (const module of asset.modules.filter((m) => m.ports.length)) {
        const catalog = entry.modules.find((m) => m.key === module.moduleTemplateId)!;
        const profile = ma5800BoardProfile(catalog?.key, module.model)!;
        const original = buildModulePanelLayout({ module, catalogModule: catalog });
        const { layout, placement } = ma5800BoardGeometry(
          { left: 15, top: 28, width: 66, height: 570 },
          original,
          profile,
        );
        expect(layout.connectors.map((p) => p.portId)).toEqual(
          original.connectors.map((p) => p.portId),
        );
        expect(layout.connectors.map((p) => p.kind)).toEqual(
          original.connectors.map((p) => p.kind),
        );
        if (profile.role === 'service') {
          expect(layout.connectors).toHaveLength(16);
          expect(new Set(layout.connectors.map((p) => p.x)).size).toBe(1);
        }
        for (const [index, port] of layout.connectors.entries()) {
          expect(port.y + port.shape.height).toBeLessThan(layout.gridHeight - 30);
          expect(port.x + port.shape.width).toBeLessThan(layout.width);
          expect(port.shape.width).toBeGreaterThanOrEqual(22);
          if (index)
            expect(port.y).toBeGreaterThan(
              layout.connectors[index - 1]!.y + layout.connectors[index - 1]!.shape.height,
            );
          const center = modulePortAnchorPx(placement, port);
          expect(center.x).toBe(placement.left + port.x + port.shape.width / 2);
          expect(center.y).toBe(placement.top + port.y + port.shape.height / 2);
        }
      }
    });

    it('renders all modules, preserves 11U and expands only the technical equipment', () => {
      const before = JSON.stringify(asset);
      const other = physicalAsset({ id: 'other', startU: 15, heightU: 1 });
      const rack = physicalRack({ assets: [asset, other], units: 20 });
      const render = (visualMode: 'TECHNICAL' | 'REAL') =>
        renderToStaticMarkup(
          <PhysicalRackCanvas
            rack={rack}
            catalog={[entry]}
            connections={[]}
            mode="all"
            selection={null}
            path={null}
            visualMode={visualMode}
            onSelectAsset={noop}
            onSelectPort={noop}
            onSelectConnection={noop}
            onClear={noop}
          />,
        );
      const doc = document.createElement('div');
      doc.innerHTML = render('TECHNICAL');
      expect(doc.querySelectorAll('[data-port-id]')).toHaveLength(43);
      expect(doc.querySelectorAll('.ma5800-board')).toHaveLength(4);
      expect(doc.querySelectorAll('[data-module-code="PAC600S12-CB"]')).toHaveLength(2);
      expect(doc.querySelectorAll('[data-slot-role="POWER"] .physical-port')).toHaveLength(0);
      expect(doc.querySelectorAll('.physical-panel-caption')).toHaveLength(0);
      expect(doc.querySelectorAll('img')).toHaveLength(0);
      expect((doc.querySelector('[data-asset-id="other"]') as HTMLElement).style.width).toBe(
        '860px',
      );
      expect((doc.querySelector(`[data-asset-id="${asset.id}"]`) as HTMLElement).style.width).toBe(
        `${ma5800TechnicalSize(key)!.width}px`,
      );
      expect(doc.textContent).toContain('11U');
      expect(doc.textContent).toContain('H901XGPB');
      expect(doc.textContent).not.toContain('compatível:');
      doc.innerHTML = render('REAL');
      expect(doc.querySelector('.ma5800-board')).toBeNull();
      expect(doc.querySelector('.is-ma5800')).toBeNull();
      expect((doc.querySelector(`[data-asset-id="${asset.id}"]`) as HTMLElement).style.width).toBe(
        '860px',
      );
      expect(doc.querySelector('.physical-modular-panel__image')).not.toBeNull();
      expect(JSON.stringify(asset)).toBe(before);
      expect(asset.heightU).toBe(11);
      const height = ma5800TechnicalSize(key)!;
      const geometry = buildRackGeometry(
        rack,
        new Map([[asset.id, height.height]]),
        new Map([[asset.id, height]]),
      );
      expect(geometry.assets.get(asset.id)!.height).toBe(height.height);
      expect(geometry.assets.get(other.id)!.height).toBe(30);
      expect(geometry.assets.get(asset.id)!.startU).toBe(asset.startU);
    });
  });
}
