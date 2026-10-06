/* @vitest-environment jsdom */
import type { PhysicalAsset, PhysicalCatalogEntry } from '@gmj/shared';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  isMa5800X15,
  ma5800BoardGeometry,
  ma5800BoardIdentity,
  ma5800BoardProfile,
  ma5800RoleShortLabel,
  ma5800TechnicalMap,
  ma5800TechnicalSize,
} from './ma5800-technical';
import {
  modularChassisMap,
  modulePortAnchorPx,
  validateModularChassisMap,
} from './modular-chassis-map';
import { buildModulePanelLayout } from './physical-panel-layout';
import { PhysicalRackCanvas } from './physical-rack-canvas';
import { physicalRack } from './physical-fixtures';
import { buildSlotLabAsset, buildSlotLabCatalog, type SlotLabState } from './slot-lab';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const X15 = 'huawei-ma5800-x15';
const X17 = 'huawei-ma5800-x17';
const noop = () => undefined;

const PX = (style: string, prop: string): number =>
  Number(new RegExp(`${prop}:([\\d.]+)`).exec(style)?.[1] ?? Number.NaN);
const PCT = (style: string, prop: string): number =>
  Number(new RegExp(`${prop}:([\\d.]+)%`).exec(style)?.[1] ?? Number.NaN);

/** X15 da fase: uma placa 16 PON no slot 1 e as duas fontes reais (18/19). */
const x15State: SlotLabState = {
  1: 'huawei-gpfd-16',
  18: 'huawei-pac600s12-cb',
  19: 'huawei-pac600s12-cb',
};

/** X17: mesmo conteúdo, usada só para provar não-regressão (sem refinamento). */
const x17State: SlotLabState = {
  1: 'huawei-gpfd-16',
  9: 'huawei-h901mpsc',
  20: 'huawei-pac600s12-cb',
  21: 'huawei-pac600s12-cb',
};

function renderRack(
  assets: PhysicalAsset[],
  catalog: PhysicalCatalogEntry[],
  options: { visualMode?: 'REAL' | 'TECHNICAL'; showAnchors?: boolean } = {},
): string {
  return renderToStaticMarkup(
    <PhysicalRackCanvas
      rack={physicalRack({ units: 42, assets })}
      connections={[]}
      mode="all"
      selection={null}
      path={null}
      visualMode={options.visualMode ?? 'TECHNICAL'}
      catalog={catalog}
      showAnchors={options.showAnchors ?? false}
      showSlots={false}
      showBbox={false}
      showModuleKeys={false}
      onSelectAsset={noop}
      onSelectPort={noop}
      onSelectConnection={noop}
      onClear={noop}
    />,
  );
}

const roots: Root[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) act(() => root.unmount());
  document.body.innerHTML = '';
});

interface MountedCanvas {
  container: HTMLDivElement;
  onSelectAsset: ReturnType<typeof vi.fn>;
  onSelectPort: ReturnType<typeof vi.fn>;
  onSelectSlot: ReturnType<typeof vi.fn>;
}

async function mountCanvas(
  asset: PhysicalAsset,
  entry: PhysicalCatalogEntry,
  options: {
    selection?: { kind: 'asset'; id: string } | null;
    focusedSlotId?: string | null;
  } = {},
): Promise<MountedCanvas> {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  roots.push(root);
  const onSelectAsset = vi.fn();
  const onSelectPort = vi.fn();
  const onSelectSlot = vi.fn();
  await act(async () => {
    root.render(
      <PhysicalRackCanvas
        rack={physicalRack({ units: 42, assets: [asset] })}
        connections={[]}
        mode="all"
        selection={options.selection ?? null}
        path={null}
        visualMode="TECHNICAL"
        catalog={[entry]}
        showAnchors={false}
        showSlots={false}
        showBbox={false}
        showModuleKeys={false}
        focusedSlotId={options.focusedSlotId ?? null}
        onSelectAsset={onSelectAsset}
        onSelectPort={onSelectPort}
        onSelectConnection={noop}
        onSelectSlot={onSelectSlot}
        onClear={noop}
      />,
    );
  });
  return { container, onSelectAsset, onSelectPort, onSelectSlot };
}

describe('MA5800-X15 · perfil técnico oversized', () => {
  it('X15 usa 1380×760 e os refinamentos ficam restritos à X15', () => {
    expect(ma5800TechnicalSize(X15)).toEqual({ width: 1380, height: 760 });
    expect(ma5800TechnicalSize(X17)).toEqual({ width: 1560, height: 900 });
    expect(isMa5800X15(X15)).toBe(true);
    expect(isMa5800X15(X17)).toBe(false);
    expect(ma5800RoleShortLabel('UNIVERSAL')).toBe('UNI');
    expect(ma5800RoleShortLabel('SERVICE_OR_UPLINK')).toBe('SRV');
    expect(ma5800RoleShortLabel('CONTROL')).toBe('CTRL');
    expect(ma5800RoleShortLabel('POWER')).toBe('PWR');
  });

  it('a geometria oversized entra antes do slot bbox, da placa e das portas 0/7/15', () => {
    const map = modularChassisMap(X15)!;
    const technical = ma5800TechnicalMap(map);
    expect(validateModularChassisMap(technical)).toEqual([]);

    const size = ma5800TechnicalSize(X15)!;
    const panelSize = { width: size.width, height: size.height };
    const slot = technical.slots.find((item) => item.ordinal === 1)!;
    const slotBox = {
      left: 40 + slot.bbox.x * panelSize.width,
      top: 120 + slot.bbox.y * panelSize.height,
      width: slot.bbox.width * panelSize.width,
      height: slot.bbox.height * panelSize.height,
    };

    const asset = buildSlotLabAsset(X15, x15State);
    const entry = buildSlotLabCatalog(X15, x15State);
    const module = asset.modules.find((item) => item.ports.length > 0)!;
    const catalog = entry.modules.find((item) => item.key === module.moduleTemplateId)!;
    const profile = ma5800BoardProfile(catalog?.key, module.model)!;
    const original = buildModulePanelLayout({ module, catalogModule: catalog });
    const { placement, layout } = ma5800BoardGeometry(slotBox, original, profile);

    expect(layout.connectors).toHaveLength(16);
    expect(new Set(layout.connectors.map((port) => port.x)).size).toBe(1);

    for (const index of [0, 7, 15]) {
      const port = layout.connectors[index]!;
      const local = modulePortAnchorPx({ ...placement, left: 0, top: 0, scale: 1 }, port);
      const absolute = modulePortAnchorPx({ ...placement, scale: 1 }, port);
      // visual (âncora local) = hitbox (centro do botão) = cable (âncora absoluta)
      expect(local.x).toBeCloseTo(port.x + port.shape.width / 2, 6);
      expect(local.y).toBeCloseTo(port.y + port.shape.height / 2, 6);
      expect(absolute.x).toBeCloseTo(placement.left + local.x, 6);
      expect(absolute.y).toBeCloseTo(placement.top + local.y, 6);
      // a porta fica dentro do slot oversized (nada escapa da geometria)
      expect(absolute.x).toBeGreaterThan(slotBox.left);
      expect(absolute.x).toBeLessThan(slotBox.left + slotBox.width);
      expect(absolute.y).toBeGreaterThan(slotBox.top);
      expect(absolute.y).toBeLessThan(slotBox.top + slotBox.height);
    }
  });

  it('identidade: module.model → catálogo (partNumber/model/name) → fallback do profile', () => {
    expect(
      ma5800BoardIdentity(
        { moduleModel: 'H901GPHF', catalogPartNumber: 'X', catalogModel: 'Y', catalogName: 'Z' },
        'FALLBACK',
      ),
    ).toBe('H901GPHF');
    expect(
      ma5800BoardIdentity({ moduleModel: '  ', catalogPartNumber: 'H802GPFD' }, 'FALLBACK'),
    ).toBe('H802GPFD');
    expect(ma5800BoardIdentity({ catalogModel: 'MODEL-X' }, 'FALLBACK')).toBe('MODEL-X');
    expect(ma5800BoardIdentity({ catalogName: 'NAME-X' }, 'FALLBACK')).toBe('NAME-X');
    expect(ma5800BoardIdentity({}, 'FALLBACK')).toBe('FALLBACK');
  });
});

describe('MA5800-X15 · faceplate e portas reais', () => {
  it('identidade da faceplate vem do dado do NetVision (modelo instalado vence o profile)', () => {
    const asset = buildSlotLabAsset(X15, x15State);
    const entry = buildSlotLabCatalog(X15, x15State);

    const custom = structuredClone(asset);
    custom.modules.find((item) => item.ports.length > 0)!.model = 'H901GPHF';
    const html = renderRack([custom], [entry]);
    expect(html).toContain('data-module-code="H901GPHF"');
    expect(html).toContain('<strong>H901GPHF</strong>');

    const noModel = structuredClone(asset);
    noModel.modules.find((item) => item.ports.length > 0)!.model = '';
    const fallbackHtml = renderRack([noModel], [entry]);
    expect(fallbackHtml).toContain('data-module-code="H802GPFD"');
  });

  it('board 16 PON desenha 16 portas 1×16, rótulos numéricos e LEDs de porta (X15)', () => {
    const asset = buildSlotLabAsset(X15, x15State);
    const entry = buildSlotLabCatalog(X15, x15State);
    const html = renderRack([asset], [entry]);

    const ports = asset.modules.find((item) => item.ports.length > 0)!.ports;
    expect(ports).toHaveLength(16);
    expect([ports[0]!.name, ports[7]!.name, ports[15]!.name]).toEqual([
      'GPON-1',
      'GPON-8',
      'GPON-16',
    ]);
    expect(html.match(/ma5800-board-port-label is-number/g)).toHaveLength(16);
    expect(html.match(/ma5800-board-port-led/g)).toHaveLength(16);
    expect(html).toContain('<strong>H802GPFD</strong>');
    expect(html).toContain('>16<');
    expect(html).toContain('ACT');
  });

  it('âncoras 0/7/15: dot do debug == centro visual do botão, com hitbox clicável', () => {
    const asset = buildSlotLabAsset(X15, x15State);
    const entry = buildSlotLabCatalog(X15, x15State);
    const html = renderRack([asset], [entry], { showAnchors: true });
    const ports = asset.modules.find((item) => item.ports.length > 0)!.ports;

    const articleStyle =
      new RegExp(`<article[^>]*data-asset-id="${asset.id}"[^>]*style="([^"]+)"`).exec(html)?.[1] ??
      '';
    const panelStyle =
      /<div class="physical-faceplate__panel"[^>]*style="([^"]+)"/.exec(html)?.[1] ?? '';
    const areaStyle =
      /<div class="physical-modular-panel-area"[^>]*style="([^"]+)"/.exec(html)?.[1] ?? '';
    const slotTag =
      /<div class="physical-modular-panel__slot[^>]*data-slot-ordinal="1"[^>]*>/.exec(html)?.[0] ??
      '';
    const slotStyle = /style="([^"]+)"/.exec(slotTag)?.[1] ?? '';
    const modulePanelTag =
      /<div class="physical-modular-panel__module-panel ma5800-board"[^>]*>/.exec(html)?.[0] ??
      '';
    const moduleStyle = /style="([^"]+)"/.exec(modulePanelTag)?.[1] ?? '';

    for (const index of [0, 7, 15]) {
      const port = ports[index]!;
      const dot = new RegExp(`<circle[^>]*data-anchor-port="${port.id}"[^>]*>`).exec(html)?.[0] ?? '';
      expect(dot).not.toBe('');
      const anchorX = Number(/cx="([\d.]+)"/.exec(dot)?.[1] ?? Number.NaN);
      const anchorY = Number(/cy="([\d.]+)"/.exec(dot)?.[1] ?? Number.NaN);

      const buttonTag =
        new RegExp(`<button[^>]*data-port-id="${port.id}"[^>]*>`).exec(html)?.[0] ?? '';
      const buttonStyle = /style="([^"]+)"/.exec(buttonTag)?.[1] ?? '';
      // hitbox continua clicável (mesmo com o desenho oversized)
      expect(PX(buttonStyle, 'width')).toBeGreaterThanOrEqual(22);
      expect(PX(buttonStyle, 'height')).toBeGreaterThanOrEqual(7);

      const visualX =
        PX(articleStyle, 'left') +
        PX(panelStyle, 'left') +
        PX(areaStyle, 'left') +
        (PCT(slotStyle, 'left') / 100) * PX(areaStyle, 'width') +
        PX(moduleStyle, 'left') +
        PX(buttonStyle, 'left') +
        PX(buttonStyle, 'width') / 2;
      const visualY =
        PX(articleStyle, 'top') +
        PX(panelStyle, 'top') +
        PX(areaStyle, 'top') +
        (PCT(slotStyle, 'top') / 100) * PX(areaStyle, 'height') +
        PX(moduleStyle, 'top') +
        PX(buttonStyle, 'top') +
        PX(buttonStyle, 'height') / 2;
      expect(anchorX).toBeCloseTo(visualX, 6);
      expect(anchorY).toBeCloseTo(visualY, 6);
    }
  });
});

describe('MA5800-X15 · interação e slots reais', () => {
  it('clique na porta não vaza para o slot/asset e a seleção de porta continua', async () => {
    const asset = buildSlotLabAsset(X15, x15State);
    const entry = buildSlotLabCatalog(X15, x15State);
    const { container, onSelectAsset, onSelectPort, onSelectSlot } = await mountCanvas(asset, entry);
    const port = asset.modules.find((item) => item.ports.length > 0)!.ports[0]!;

    const button = container.querySelector<HTMLButtonElement>(`[data-port-id="${port.id}"]`);
    expect(button).not.toBeNull();
    await act(async () => button!.click());
    expect(onSelectPort).toHaveBeenCalledWith(port.id);
    expect(onSelectPort).toHaveBeenCalledTimes(1);
    expect(onSelectSlot).not.toHaveBeenCalled();
    expect(onSelectAsset).not.toHaveBeenCalled();
  });

  it('clique no slot devolve slotId + assetId (foco) sem passar por onSelectAsset', async () => {
    const asset = buildSlotLabAsset(X15, x15State);
    const entry = buildSlotLabCatalog(X15, x15State);
    const { container, onSelectAsset, onSelectSlot } = await mountCanvas(asset, entry);
    const slot = asset.slots.find((item) => item.index === 1)!;

    const shell = container.querySelector<HTMLElement>('[data-slot-ordinal="1"]');
    expect(shell).not.toBeNull();
    await act(async () => shell!.click());
    expect(onSelectSlot).toHaveBeenCalledWith(slot.id, asset.id);
    expect(onSelectAsset).not.toHaveBeenCalled();
  });

  it('focusedSlotId destaca o slot do chassi (e some quando o slot não tem foco)', async () => {
    const asset = buildSlotLabAsset(X15, x15State);
    const entry = buildSlotLabCatalog(X15, x15State);
    const slot = asset.slots.find((item) => item.index === 1)!;

    const focused = await mountCanvas(asset, entry, {
      selection: { kind: 'asset', id: asset.id },
      focusedSlotId: slot.id,
    });
    expect(
      focused.container.querySelector('[data-slot-ordinal="1"]')!.className,
    ).toContain('is-selected');

    const unfocused = await mountCanvas(asset, entry, {
      selection: { kind: 'asset', id: asset.id },
      focusedSlotId: null,
    });
    expect(
      unfocused.container.querySelector('[data-slot-ordinal="1"]')!.className,
    ).not.toContain('is-selected');
  });

  it('slots 18/19 continuam PhysicalSlots reais (fonte decorada, zero porta inventada)', async () => {
    const asset = buildSlotLabAsset(X15, x15State);
    const entry = buildSlotLabCatalog(X15, x15State);
    const { container, onSelectSlot } = await mountCanvas(asset, entry);

    const powerSlots = [...container.querySelectorAll<HTMLElement>('[data-slot-role="POWER"]')];
    expect(powerSlots).toHaveLength(2);
    for (const [position, slot] of powerSlots.entries()) {
      const physical = asset.slots.find((item) => item.index === 18 + position)!;
      expect(slot.dataset.slotId).toBe(physical.id);
      expect(slot.querySelector('[data-module-code="PAC600S12-CB"]')).not.toBeNull();
      expect(slot.querySelectorAll('.physical-port')).toHaveLength(0);
    }

    const first = powerSlots[0]!;
    await act(async () => first.click());
    expect(onSelectSlot).toHaveBeenCalledWith(
      asset.slots.find((item) => item.index === 18)!.id,
      asset.id,
    );
  });
});

describe('MA5800-X15 · não-regressão dos demais chassis', () => {
  it('REAL mantém o desenho normal da X15 (sem marcadores técnicos MA5800)', () => {
    const asset = buildSlotLabAsset(X15, x15State);
    const entry = buildSlotLabCatalog(X15, x15State);
    const html = renderRack([asset], [entry], { visualMode: 'REAL' });

    expect(html).not.toContain('is-ma5800');
    expect(html).not.toContain('ma5800-board');
    expect(html).not.toContain('ma5800-chassis-ear');
    expect(html).toContain('width:860px');
  });

  it('X17 mantém exatamente o comportamento anterior (sem refinamentos da X15)', () => {
    const asset = buildSlotLabAsset(X17, x17State);
    const entry = buildSlotLabCatalog(X17, x17State);
    const html = renderRack([asset], [entry]);

    expect(html).toContain('is-ma5800');
    expect(html).toContain('ma5800-board');
    expect(html).toContain('data-module-code="H802GPFD"');
    expect(html).not.toContain('is-ma5800-x15');
    expect(html).not.toContain('ma5800-chassis-ear');
    expect(html).not.toContain('ma5800-chassis-vent');
    expect(html).not.toContain('ma5800-blank-role');
    expect(html).not.toContain('ma5800-board-port-led');
    // O chrome pré-existente continua (RUN/ALM), mas nada do refinamento X15:
    expect(html).toContain('ma5800-board-leds');
    expect(html).not.toContain('is-act');
  });

  it('X7/X2/MA5683T não entram no perfil técnico (ma5800TechnicalMap é identidade)', () => {
    for (const key of ['huawei-ma5800-x7', 'huawei-ma5800-x2', 'huawei-ma5683t']) {
      const map = modularChassisMap(key);
      expect(map).not.toBeNull();
      expect(ma5800TechnicalMap(map!)).toBe(map);
      expect(ma5800TechnicalSize(key)).toBeNull();
      expect(isMa5800X15(key)).toBe(false);
    }
  });
});
