'use client';

import type { ReactNode } from 'react';
import type { FrontPanelBoxPx } from './front-panel-image-map';
import {
  type ModularChassisMap,
  chassisSlotMapFor,
  slotOrientation,
} from './modular-chassis-map';
import { slotRoleLabel } from './physical-catalog';
import { slotRoleAccent } from './physical-technical';
import { isMa5800X15, ma5800RoleShortLabel, ma5800TechnicalSize } from './ma5800-technical';

/** Visão de um slot do chassi para renderização (nada é inventado aqui). */
export interface ModularSlotView {
  slotId: string;
  ordinal: number;
  label: string;
  occupied: boolean;
  moduleName?: string | null;
  /** Imagem própria da placa, quando existir (senão usa o fallback geométrico). */
  moduleImage?: string | null;
  /** Módulos compatíveis declarados pelo catálogo (nome legível). */
  compatibleModules?: string[];
  /** Chaves declaradas pelo catálogo — debug do Slot Lab. */
  compatibleModuleKeys?: string[];
  /** Papel do slot declarado pelo catálogo/mapa. */
  role?: string | null;
}

/** Realce de encaixe do LAB para um slot (o LAB decide, o painel desenha). */
export interface SlotFitView {
  tone: 'ok' | 'bad';
  /** Motivo da recusa, mostrado abaixo do selo quando houver espaço. */
  reason?: string | null;
}

interface Props {
  map: ModularChassisMap;
  slots: readonly ModularSlotView[];
  /** Tamanho em pixels do painel (a MESMA caixa usada pelos anchors). */
  panelSize: { width: number; height: number };
  /** Desenha bbox/ordinal dos slots (toggle "Mostrar slots" na preview). */
  showSlots?: boolean;
  /** Visão técnica: moldura reforçada e rótulo do slot sempre visível. */
  isTechnical?: boolean;
  /** Mostra o rótulo amigável do slot (`Slot 1 · Serviço/Uplink`). */
  showSlotLabels?: boolean;
  /** LAB/DEV: destaca a bbox de cada slot. */
  showBbox?: boolean;
  /** LAB/DEV: mostra os moduleKeys compatíveis de cada slot. */
  showModuleKeys?: boolean;
  /** LAB/DEV: realce de encaixe do módulo armado (compatível/incompatível). */
  slotFit?: ((slotId: string) => SlotFitView | null) | undefined;
  /** LAB/DEV: ação de remover a placa do slot (mostra o botão ×). */
  onRemoveModule?: ((slotId: string) => void) | undefined;
  selectedSlotId?: string | null;
  onSelectSlot?: (slotId: string) => void;
  /** Conteúdo da placa quando ela não tem imagem própria. */
  renderModule?: (slot: ModularSlotView, slotBox: FrontPanelBoxPx) => ReactNode;
}

/**
 * Painel de chassi modular.
 *
 * O chassi **não** possui porta de serviço própria: a imagem (ou a moldura
 * lógica dos slots) é aparência, e cada slot é um hitbox posicionado pelo mapa
 * normalizado. A placa instalada é desenhada dentro do slot — com imagem
 * própria quando existir, senão pelo renderer geométrico do módulo.
 *
 * Vale para os quatro modos: imagem exata/aproximada (com `<img>`) e lógico
 * (somente slots), sempre sem inventar conectores.
 */
export function PhysicalModularPanel({
  map,
  slots,
  panelSize,
  showSlots = false,
  isTechnical = false,
  showSlotLabels = false,
  showBbox = false,
  showModuleKeys = false,
  slotFit,
  onRemoveModule,
  selectedSlotId = null,
  onSelectSlot,
  renderModule,
}: Props) {
  const ma5800 = isTechnical && Boolean(ma5800TechnicalSize(map.catalogKey));
  const x15 = isTechnical && isMa5800X15(map.catalogKey);
  // Ventilação central da zona de energia: derivada dos bboxes reais dos slots
  // de fonte do mapa (nenhuma posição nova é inventada).
  const powerSlots = map.slots.filter((slot) => slot.role === 'POWER');
  const ventRect = (() => {
    if (!x15 || powerSlots.length < 2) return null;
    const sorted = [...powerSlots].sort((left, right) => left.bbox.x - right.bbox.x);
    const first = sorted[0]!;
    const last = sorted[sorted.length - 1]!;
    const x = first.bbox.x + first.bbox.width;
    const width = last.bbox.x - x;
    return width > 0.05 ? { x, y: first.bbox.y, width, height: first.bbox.height } : null;
  })();
  const slotBoxOf = (bbox: { x: number; y: number; width: number; height: number }): FrontPanelBoxPx => ({
    left: bbox.x * panelSize.width,
    top: bbox.y * panelSize.height,
    width: bbox.width * panelSize.width,
    height: bbox.height * panelSize.height,
  });

  return (
    <div
      className={`physical-modular-panel ${map.image ? 'has-image' : 'is-logical'} ${
        showSlots ? 'is-slots-visible' : ''
      } ${isTechnical ? 'is-technical' : ''} ${ma5800 ? 'is-ma5800' : ''} ${x15 ? 'is-ma5800-x15' : ''} ${showBbox ? 'is-bbox-visible' : ''}`}
      data-chassis-panel={map.catalogKey}
      data-mapping-mode={map.mappingMode}
      data-chassis-image-status={map.imageStatus}
      data-slot-count={map.slots.length}
    >
      {ma5800 ? <>
        <div className="ma5800-chassis-header" aria-hidden="true">
          <span className="ma5800-chassis-brand"><i />HUAWEI</span>
          <strong>{map.model}</strong>
          <span className="ma5800-chassis-leds"><i />PWR <i />RUN <i />ALM</span>
          <small>SmartAX · {map.slots.length} SLOTS</small>
        </div>
        <span className="ma5800-chassis-rail is-top" aria-hidden="true" />
        <span className="ma5800-chassis-rail is-bottom" aria-hidden="true" style={{ top: `${(Math.min(0.8, ...map.slots.filter(slot => slot.role === 'POWER').map(slot => slot.bbox.y)) - 0.02) * 100}%` }} />
        {x15 ? <>
          <span className="ma5800-chassis-ear is-left" aria-hidden="true" />
          <span className="ma5800-chassis-ear is-right" aria-hidden="true" />
          <span className="ma5800-chassis-screw is-tl" aria-hidden="true" />
          <span className="ma5800-chassis-screw is-tr" aria-hidden="true" />
          <span className="ma5800-chassis-screw is-bl" aria-hidden="true" />
          <span className="ma5800-chassis-screw is-br" aria-hidden="true" />
          {ventRect ? (
            <span
              className="ma5800-chassis-vent"
              aria-hidden="true"
              style={{
                left: `${ventRect.x * 100}%`,
                top: `${ventRect.y * 100}%`,
                width: `${ventRect.width * 100}%`,
                height: `${ventRect.height * 100}%`,
              }}
            />
          ) : null}
        </> : null}
      </> : null}
      {map.image ? (
        <img
          className="physical-modular-panel__image"
          src={map.image}
          width={map.naturalWidth}
          height={map.naturalHeight}
          alt={`Chassi ${map.model}`}
          draggable={false}
        />
      ) : null}

      {map.slots.length === 0 && isTechnical ? (
        <p className="physical-modular-panel__fallback">
          Estrutura de slots não confirmada no catálogo (sem geometria inventada).
        </p>
      ) : null}

      {map.slots.map((mapped) => {
        const view = slots.find((slot) => slot.ordinal === mapped.ordinal) ?? null;
        const occupied = Boolean(view?.occupied);
        const box = slotBoxOf(mapped.bbox);
        // Orientação vem do bbox do mapa: baía larga = placa horizontal;
        // baía alta = placa vertical (X15/X17, M8, NE40E).
        const orientation = slotOrientation(mapped.bbox);
        const role = view?.role ?? mapped.role;
        const fit = view ? (slotFit?.(view.slotId) ?? null) : null;
        /**
         * Fase B: a lista de compatibilidades saiu do corpo do slot (que ficava
         * com cara de debug) e vive no tooltip — e continua no inspector. Nada
         * de informação funcional é perdida.
         */
        const compatibility = view?.compatibleModules?.length
          ? view.compatibleModules.join(' · ')
          : null;
        const moduleTitle = occupied
          ? `${view?.label || `Slot ${mapped.ordinal}`} · ${view?.moduleName ?? 'placa instalada'}`
          : [
              `${view?.label || `Slot ${mapped.ordinal}`} · vazio`,
              compatibility ? `compatível: ${compatibility}` : null,
            ]
              .filter(Boolean)
              .join(' · ');

        return (
          <div
            key={mapped.slotKey}
            className={[
              'physical-modular-panel__slot',
              occupied ? 'is-occupied' : 'is-empty',
              orientation === 'VERTICAL' ? 'is-vertical' : 'is-horizontal',
              selectedSlotId && view && selectedSlotId === view.slotId ? 'is-selected' : '',
              isTechnical ? `role-${slotRoleAccent(role)}` : '',
              fit ? (fit.tone === 'ok' ? 'is-fit-ok' : 'is-fit-bad') : '',
            ]
              .filter(Boolean)
              .join(' ')}
            style={{
              left: `${mapped.bbox.x * 100}%`,
              top: `${mapped.bbox.y * 100}%`,
              width: `${mapped.bbox.width * 100}%`,
              height: `${mapped.bbox.height * 100}%`,
            }}
            data-slot-key={mapped.slotKey}
            data-slot-ordinal={mapped.ordinal}
            data-slot-id={view?.slotId ?? ''}
            data-slot-role={role}
            data-slot-orientation={orientation}
            data-slot-state={occupied ? 'OCCUPIED' : 'EMPTY'}
            data-slot-fit={fit ? fit.tone : undefined}
            title={moduleTitle}
            onClick={
              onSelectSlot && view
                ? (event) => {
                    event.stopPropagation();
                    onSelectSlot(view.slotId);
                  }
                : undefined
            }
          >
            {/* Slot limpo por padrão; bbox/ordinal só no modo de inspeção. */}
            {showSlotLabels && !showSlots ? (
              <em className="physical-modular-panel__slot-label" aria-hidden="true">
                {ma5800 ? `SLOT ${mapped.ordinal}` : view?.label ?? `Slot ${mapped.ordinal}`}
              </em>
            ) : null}
            {showSlots ? (
              <em className="physical-modular-panel__ordinal" aria-hidden="true">
                {mapped.ordinal}
              </em>
            ) : null}
            {/* Placa vazia (blank panel): representação visual, sem porta. */}
            {!occupied && isTechnical ? (
              <span
                className="physical-modular-panel__blank"
                data-blank-role={role}
                aria-hidden="true"
              >
                {!ma5800 || !showSlotLabels || showSlots ? <b>SLOT {mapped.ordinal}</b> : null}
                {!ma5800 ? <i>{slotRoleLabel(role)}</i> : null}
                {x15 ? <em className="ma5800-blank-role">{`VAZIO · ${ma5800RoleShortLabel(role)}`}</em> : null}
              </span>
            ) : null}
            {/* LAB/DEV: chaves declaradas pelo catálogo para o slot. */}
            {showModuleKeys ? (
              <small className="physical-modular-panel__slot-keys" aria-hidden="true">
                {view?.compatibleModuleKeys?.length
                  ? view.compatibleModuleKeys.join(' · ')
                  : 'sem moduleKeys declarados'}
              </small>
            ) : null}
            {occupied && view?.moduleImage ? (
              <img
                className="physical-modular-panel__module-image"
                src={view.moduleImage}
                alt={view.moduleName ?? `Placa do slot ${mapped.ordinal}`}
                draggable={false}
              />
            ) : null}
            {occupied && !view?.moduleImage && renderModule && view ? renderModule(view, box) : null}
            {/* LAB: motivo da recusa (o selo já vem do CSS do realce). */}
            {fit?.tone === 'bad' && fit.reason ? (
              <span className="physical-slot-reason" aria-hidden="true">
                {fit.reason}
              </span>
            ) : null}
            {/* LAB: remover a placa do slot. */}
            {occupied && view && onRemoveModule ? (
              <button
                type="button"
                className="physical-modular-panel__slot-remove"
                title={`Remover ${view.moduleName ?? 'placa'} do ${view.label}`}
                aria-label={`Remover ${view.moduleName ?? 'placa'} do ${view.label}`}
                onClick={(event) => {
                  event.stopPropagation();
                  onRemoveModule(view.slotId);
                }}
              >
                ×
              </button>
            ) : null}
          </div>
        );
      })}
    </div>
  );
}

/** Slot do mapa usado por um slot físico — reexport para os consumidores. */
export { chassisSlotMapFor };
