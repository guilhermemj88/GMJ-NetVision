'use client';

import { useEffect, useState } from 'react';
import { HorizontalScroll } from './horizontal-scroll';
import {
  DEFAULT_UI_DENSITY,
  UI_DENSITY_OPTIONS,
  applyUiDensity,
  persistUiDensity,
  readUiDensity,
  type UiDensity,
} from '@/lib/ui-density';
import { useTopbarLayout } from '@/lib/use-topbar-layout';
import { Badge, Button } from '@gmj/ui';
import {
  BellRing,
  ChevronDown,
  Compass,
  Globe,
  LogOut,
  MapPinned,
  MonitorPlay,
  Network,
  Server,
  Settings,
  Sparkles,
  Stethoscope,
  ChartLine,
  Cable,
  Users,
  Warehouse,
} from 'lucide-react';
import { useMapStore } from '@/store/map-store';
import { useAuth } from '@/app/providers';
import { FreshnessTag } from './freshness-tag';
import { newestCollectionStamp } from '@/lib/map-freshness';
import { GlobalInterfaceSearch } from './global-interface-search';
import { alertCenterAttentionCount } from '@gmj/shared';
import { useAlertCenterSummary } from '@/lib/use-alert-center';
import {
  isPreviewInstance,
  isVisualModeSessionSelectorEnabled,
  useMapVisualMode,
  useSetMapVisualMode,
} from '@/lib/map-visual-v2-preview';
import {
  useDiscardLegacyPreviewAnimation,
  useLinkV2AnimationMode,
  useSetLinkV2AnimationMode,
} from '@/lib/map-visual-v2-animation';
import { useLinkV2StyleMode, useSetLinkV2StyleMode } from '@/lib/map-visual-v2-style';
import {
  LINK_V2_STYLE_LABELS,
  type LinkV2AnimationMode,
  type LinkV2StyleMode,
} from '@/lib/map-visual-v2-weathermap';
import type { MapVisualMode } from '@gmj/shared';

export function TopBar() {
  const map = useMapStore((state) => state.map);
  const maps = useMapStore((state) => state.maps);
  const activeMapId = useMapStore((state) => state.activeMapId);
  const setActiveMap = useMapStore((state) => state.setActiveMap);
  const editMode = useMapStore((state) => state.editMode);
  const setEditMode = useMapStore((state) => state.setEditMode);
  const setPanel = useMapStore((state) => state.setPanel);
  const view = useMapStore((state) => state.view);
  const setView = useMapStore((state) => state.setView);
  const { ref, singleRow } = useTopbarLayout(view);

  /** Preferência local de tamanho da interface (não toca dados nem o mapa). */
  const [density, setDensityState] = useState<UiDensity>(DEFAULT_UI_DENSITY);
  useEffect(() => {
    const stored = readUiDensity(window.localStorage);
    setDensityState(stored);
    applyUiDensity(document.documentElement, stored);
  }, []);
  const changeDensity = (next: UiDensity) => {
    setDensityState(next);
    applyUiDensity(document.documentElement, next);
    persistUiDensity(window.localStorage, next);
  };
  const { user, logout } = useAuth();
  const authRequired = Boolean(user);
  // Mesma leitura da Central (cache compartilhado): nada de polling paralelo.
  const attention = alertCenterAttentionCount(useAlertCenterSummary(authRequired));
  /**
   * MAP-VISUAL-V2 (Fase N): o seletor V1/V2 de SESSÃO existe no produto e no
   * preview — é como o operador usa a V2 sem gravar nada no mapa. O controle
   * experimental de ANIMAÇÃO continua exclusivo do preview (no produto a
   * animação é forçada desligada; ver network-canvas).
   */
  const visualMode = useMapVisualMode(map?.settings.filters);
  const setVisualMode = useSetMapVisualMode();
  const showVisualSelector = isVisualModeSessionSelectorEnabled();
  const showAnimationSelector = isPreviewInstance() && visualMode === 'V2';
  const animationMode = useLinkV2AnimationMode();
  const setAnimationMode = useSetLinkV2AnimationMode();
  /** Fase M: estilo dos enlaces (A/B) — preferência da aba, sem escrita no banco. */
  const linkStyleMode = useLinkV2StyleMode();
  const setLinkStyleMode = useSetLinkV2StyleMode();
  // Fase I: descarta a preferência de animação das fases anteriores (a aba não
  // pode reabrir "inteligente" sem escolha explícita do operador).
  useDiscardLegacyPreviewAnimation();

  return (
    <header
      ref={ref}
      className={`topbar topbar--responsive ${singleRow ? 'topbar--single-row' : ''}`}
      data-view={view}
    >
      <div className="topbar__primary">
        <div className="brand">
          <span className="brand__mark">
            <span />
            <span />
            <span />
          </span>
          <div>
            <strong>GMJ</strong>
            <span>NETVISION</span>
          </div>
        </div>
        <div className="topbar__divider" />
        <HorizontalScroll
          label="Navegação principal"
          className="topbar__navigation"
          activeKey={view}
        >
          <nav className="primary-nav" aria-label="Áreas do NetVision">
            <button
              type="button"
              className={view === 'PHYSICAL' ? 'is-active' : ''}
              onClick={() => setView('PHYSICAL')}
            >
              <Warehouse size={14} /> Físico
            </button>
            <button
              type="button"
              className={view === 'MAP' ? 'is-active' : ''}
              onClick={() => setView('MAP')}
            >
              <MapPinned size={14} /> Mapa
            </button>
            <button
              type="button"
              className={view === 'HOSTS' ? 'is-active' : ''}
              onClick={() => setView('HOSTS')}
            >
              <Server size={14} /> Hosts
            </button>
            <button
              type="button"
              className={view === 'BGP' ? 'is-active' : ''}
              onClick={() => setView('BGP')}
            >
              <Network size={14} /> BGP
            </button>
            <button
              type="button"
              className={view === 'CLIENTS' ? 'is-active' : ''}
              onClick={() => setView('CLIENTS')}
            >
              <Users size={14} /> Clientes
            </button>
            <button
              type="button"
              className={view === 'UPLINKS_BGP' ? 'is-active' : ''}
              onClick={() => setView('UPLINKS_BGP')}
            >
              <Cable size={14} /> Uplinks BGP
            </button>
            <button
              type="button"
              className={view === 'ALERTS' ? 'is-active' : ''}
              onClick={() => setView('ALERTS')}
            >
              <BellRing size={14} /> Alertas
              {attention > 0 ? (
                <span
                  className="primary-nav__badge"
                  aria-label={`${attention} alertas exigindo atenção`}
                >
                  {attention}
                </span>
              ) : null}
            </button>
            <button
              type="button"
              className={view === 'DIAGNOSTICS' ? 'is-active' : ''}
              onClick={() => setView('DIAGNOSTICS')}
            >
              <Stethoscope size={14} /> Diagnóstico
            </button>
            <button
              type="button"
              className={view === 'CHARTS' ? 'is-active' : ''}
              onClick={() => setView('CHARTS')}
            >
              <ChartLine size={14} /> Gráficos
            </button>
          </nav>
        </HorizontalScroll>
      </div>
      <HorizontalScroll
        label={view === 'MAP' ? 'Controles do mapa' : 'Busca e sessão'}
        className={`topbar__controls ${view === 'MAP' ? 'topbar__map-scroll' : ''}`}
      >
        {view === 'MAP' && map && (
          <>
            <div className="topbar__divider" />
            <label className="map-selector">
              <span>MAPA ATIVO</span>
              <div>
                <select
                  aria-label="Mapa ativo"
                  value={activeMapId ?? ''}
                  onChange={(event) => setActiveMap(event.target.value)}
                >
                  {maps.map((item) => (
                    <option key={item.id} value={item.id}>
                      {item.name}
                    </option>
                  ))}
                </select>
                <ChevronDown size={13} />
              </div>
            </label>
            <Button
              compact
              variant="ghost"
              aria-label="Gerenciar mapas"
              onClick={() => setPanel('maps')}
            >
              <MapPinned size={15} />
            </Button>
            <Badge tone="hybrid">{map.mode}</Badge>
            {showVisualSelector && (
              <label
                className="map-selector map-selector--visual"
                data-testid="map-visual-selector"
              >
                <span>VISUAL DO MAPA</span>
                <div>
                  <select
                    value={visualMode}
                    onChange={(event) => setVisualMode(event.target.value as MapVisualMode)}
                    aria-label="Visual do mapa"
                  >
                    <option value="V1">Clássico (V1)</option>
                    <option value="V2">Moderno (V2)</option>
                  </select>
                  <ChevronDown size={13} />
                </div>
              </label>
            )}
            {showAnimationSelector && (
              <label
                className="map-selector map-selector--visual"
                data-testid="map-animation-selector"
              >
                <span>ANIMAÇÃO</span>
                <div>
                  <select
                    value={animationMode}
                    onChange={(event) =>
                      setAnimationMode(event.target.value as LinkV2AnimationMode)
                    }
                    aria-label="Animação dos enlaces"
                  >
                    <option value="off">Desligada (padrão)</option>
                    <option value="smart">Inteligente</option>
                    <option value="always">Sempre ativa (experimental)</option>
                  </select>
                  <ChevronDown size={13} />
                </div>
              </label>
            )}
            {/* Fase M/N: o estilo dos enlaces é recurso do produto (V2 apenas) —
              a escolha é da aba e não altera dados do mapa. */}
            {visualMode === 'V2' && (
              <label
                className="map-selector map-selector--visual"
                data-testid="map-link-style-selector"
              >
                <span>ESTILO DOS ENLACES</span>
                <div>
                  <select
                    value={linkStyleMode}
                    onChange={(event) => setLinkStyleMode(event.target.value as LinkV2StyleMode)}
                    aria-label="Estilo dos enlaces"
                  >
                    <option value="directional">{LINK_V2_STYLE_LABELS.directional}</option>
                    <option value="operational">{LINK_V2_STYLE_LABELS.operational}</option>
                  </select>
                  <ChevronDown size={13} />
                </div>
              </label>
            )}
          </>
        )}
        {/* Busca global de interface disponível em TODAS as áreas, não só no Mapa. */}
        <GlobalInterfaceSearch />
        <div className="source-status" title="Os dados desta tela vêm da API NetVision">
          <span className="source-status__dot" />
          <span>FONTE</span>
          <strong>API</strong>
        </div>
        {map ? (
          <FreshnessTag
            at={newestCollectionStamp(map.devices)}
            label="Coleta"
            unavailable="sem carimbo de coleta"
          />
        ) : null}
        {view === 'MAP' && (
          <>
            <Button compact variant="ghost" onClick={() => setPanel('rotation')}>
              <MonitorPlay size={15} /> NOC
            </Button>
            <Button
              compact
              variant={editMode ? 'primary' : 'secondary'}
              onClick={() => setEditMode(!editMode)}
            >
              <Compass size={15} /> {editMode ? 'Edição ativa' : 'Editar mapa'}
            </Button>
            <Button compact variant="ghost" onClick={() => setPanel('discovery')}>
              <Sparkles size={15} /> Descobrir
            </Button>
            <Button
              compact
              variant="ghost"
              aria-label="Links públicos"
              onClick={() => setPanel('public-links')}
            >
              <Globe size={15} /> Links
            </Button>
            <Button
              compact
              variant="ghost"
              aria-label="Configurações"
              onClick={() => setPanel('settings')}
            >
              <Settings size={16} />
            </Button>
            {user?.role === 'ADMIN' && (
              <Button
                compact
                variant="ghost"
                aria-label="Usuários e senhas"
                onClick={() => setPanel('users')}
              >
                <Users size={15} /> Usuários
              </Button>
            )}
          </>
        )}
        <label className="topbar__density">
          <span>Tamanho</span>
          <select
            aria-label="Tamanho da interface"
            value={density}
            onChange={(event) => changeDensity(event.target.value as UiDensity)}
          >
            {UI_DENSITY_OPTIONS.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
        </label>
        <div className="topbar__divider" />
        {user && (
          <span className="topbar-user" title={user.email}>
            {user.name || user.username}
          </span>
        )}
        <Button
          compact
          variant="ghost"
          aria-label="Sair"
          title="Sair"
          onClick={() => void logout()}
        >
          <LogOut size={15} />
        </Button>
      </HorizontalScroll>
    </header>
  );
}
