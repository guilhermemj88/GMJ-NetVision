import type { ModularChassisMap, ModulePanelPlacement } from './modular-chassis-map';
import type { FrontPanelBoxPx } from './front-panel-image-map';
import type { PanelLayout } from './physical-panel-layout';

export const MA5800_X15_CATALOG_KEY = 'huawei-ma5800-x15';

/** Presentation only: never changes inventory U, slot ordinals or module compatibility. */
export function ma5800TechnicalSize(key: string | null | undefined) {
  // X15: a largura técnica oversized entra ANTES de slots/placas/portas/âncoras.
  // X17 mantém exatamente o tamanho anterior (sem refinamento nesta fase).
  if (key === MA5800_X15_CATALOG_KEY) return { width: 1380, height: 760 };
  if (key === 'huawei-ma5800-x17') return { width: 1560, height: 900 };
  return null;
}

/** `true` apenas para a MA5800-X15 — refinamentos desta fase são gate-keep nela. */
export function isMa5800X15(key: string | null | undefined): boolean {
  return key === MA5800_X15_CATALOG_KEY;
}

const MA5800_ROLE_SHORT_LABELS: Record<string, string> = {
  UNIVERSAL: 'UNI',
  SERVICE_OR_UPLINK: 'SRV',
  SERVICE: 'SRV',
  CONTROL: 'CTRL',
  POWER: 'PWR',
};

/** Rótulo curto do papel do slot para o blank panel (visual; papel vem do mapa). */
export function ma5800RoleShortLabel(role: string | null | undefined): string {
  return (role && MA5800_ROLE_SHORT_LABELS[role]) || 'SLOT';
}

/**
 * Identidade exibida na faceplate: SEMPRE o dado do NetVision primeiro —
 * `module.model` → catálogo (`partNumber`/`model`/`name`) → e só por último o
 * código do profile visual, que é fallback defensivo, nunca fonte primária.
 */
export function ma5800BoardIdentity(
  sources: {
    moduleModel?: string | null | undefined;
    catalogPartNumber?: string | null | undefined;
    catalogModel?: string | null | undefined;
    catalogName?: string | null | undefined;
  },
  fallbackCode: string,
): string {
  const clean = (value: string | null | undefined): string | null => {
    const trimmed = value?.trim();
    return trimmed ? trimmed : null;
  };
  return (
    clean(sources.moduleModel) ??
    clean(sources.catalogPartNumber) ??
    clean(sources.catalogModel) ??
    clean(sources.catalogName) ??
    fallbackCode
  );
}

/** Keep every declared slot and the existing power bay arrangement. */
export function ma5800TechnicalMap(map: ModularChassisMap): ModularChassisMap {
  if (!ma5800TechnicalSize(map.catalogKey)) return map;
  const boards = map.slots.filter((slot) => slot.role !== 'POWER');
  const step = 0.944 / Math.max(1, boards.length);
  const powerTop = Math.min(
    0.8,
    ...map.slots.filter((slot) => slot.role === 'POWER').map((slot) => slot.bbox.y),
  );
  return {
    ...map,
    slots: map.slots.map((slot) => {
      const index = boards.indexOf(slot);
      return index < 0
        ? slot
        : {
            ...slot,
            bbox: {
              x: 0.028 + index * step,
              y: 0.105,
              width: step - 0.004,
              height: powerTop - 0.135,
            },
          };
    }),
  };
}

export type Ma5800BoardVariant =
  | 'gpon'
  | 'xgspon'
  | 'pon'
  | 'control'
  | 'uplink'
  | 'power'
  | 'generic';

export interface Ma5800BoardProfile {
  /** Fallback de identidade; o que aparece na faceplate vem sempre do dado. */
  code: string;
  label: string;
  role: 'service' | 'control' | 'uplink' | 'power';
  variant: Ma5800BoardVariant;
}

/** Tabela legada (fixtures e desenhos anteriores); nao recebe placas novas. */
export const MA5800_BOARD_PROFILES: Record<string, Ma5800BoardProfile> = {
  'huawei-gpfd-16': { code: 'H802GPFD', label: 'GPON', role: 'service', variant: 'gpon' },
  'huawei-xgspon-16': { code: 'H901XGPB', label: 'XGS-PON', role: 'service', variant: 'xgspon' },
  'huawei-h901mpsc': { code: 'H901MPSC', label: 'CONTROL', role: 'control', variant: 'control' },
  'huawei-h902mpla': { code: 'H902MPLA', label: 'UPLINK', role: 'uplink', variant: 'uplink' },
};

/** Contexto de dado (papel do slot + portas instaladas) p/ modulos nao tabelados. */
export interface Ma5800BoardContext {
  slotRole?: string | null;
  portCount?: number;
}

/**
 * Perfil DERIVADO DO DADO: nenhum part number e codificado aqui. O papel do
 * slot decide controle/energia; a contagem de portas decide o desenho PON.
 */
export function ma5800DerivedBoardProfile(
  identity: string | null | undefined,
  context: Ma5800BoardContext,
): Ma5800BoardProfile {
  const code = identity?.trim() || 'PLACA';
  const role = (context.slotRole ?? '').toUpperCase();
  if (role === 'CONTROL') return { code, label: 'CONTROL', role: 'control', variant: 'control' };
  if (role === 'POWER') return { code, label: 'POWER', role: 'power', variant: 'power' };
  if ((context.portCount ?? 0) >= 8) return { code, label: 'PON', role: 'service', variant: 'pon' };
  return { code, label: 'BOARD', role: 'service', variant: 'generic' };
}

export function ma5800BoardProfile(
  key: string | null | undefined,
  model?: string | null,
  context?: Ma5800BoardContext,
): Ma5800BoardProfile | null {
  const explicit =
    (key && Object.hasOwn(MA5800_BOARD_PROFILES, key) ? MA5800_BOARD_PROFILES[key] : null) ??
    Object.values(MA5800_BOARD_PROFILES).find((profile) => profile.code === model) ??
    null;
  if (explicit) return explicit;
  if (!context) return null;
  return ma5800DerivedBoardProfile(model ?? key, context);
}

/** One pixel layout for ports, hitboxes and modulePortAnchorPx; no rotated DOM. */
export function ma5800BoardGeometry(
  slot: FrontPanelBoxPx,
  source: PanelLayout,
  profile: Ma5800BoardProfile,
) {
  const width = Math.floor(slot.width - 6);
  const height = Math.floor(slot.height - 26);
  const offset = { left: 3, top: 22 };
  const placement: ModulePanelPlacement = {
    left: slot.left + offset.left,
    top: slot.top + offset.top,
    width,
    height,
    scale: 1,
    scaleY: 1,
    rotation: 0,
    offset,
    board: { width, height },
  };
  const pon =
    profile.variant === 'gpon' || profile.variant === 'xgspon' || profile.variant === 'pon';
  const top = pon ? 90 : 110;
  const pitch = (height - top - 44) / Math.max(1, source.connectors.length);
  const layout: PanelLayout = {
    ...source,
    width,
    gridHeight: height,
    connectors: source.connectors.map((port, index) => {
      const usb = port.portName === 'USB';
      const portWidth = usb ? 22 : pon ? 26 : 30;
      const portHeight = usb ? 12 : pon ? 18 : 22;
      return {
        ...port,
        x: Math.round(pon ? width - portWidth - 7 : (width - portWidth) / 2),
        y: Math.round(top + index * pitch),
        shape: { ...port.shape, width: portWidth, height: portHeight },
      };
    }),
  };
  return { placement, layout };
}
