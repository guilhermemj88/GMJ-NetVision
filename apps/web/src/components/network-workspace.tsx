'use client';

import { lazy, Suspense, useEffect } from 'react';
import { ReactFlowProvider } from '@xyflow/react';
import { ActionPanels } from './action-panels';
import { ContextDrawer } from './context-drawer';
import { NetworkCanvas } from './network-canvas';
import { TopBar } from './top-bar';
import { NocControls } from './noc-controls';
import { MapRail } from './map-rail';
import { useMapStore } from '@/store/map-store';
import { HostsWorkspace } from './hosts-workspace';
import { BgpWorkspace } from './bgp/bgp-workspace';
import { PhysicalWorkspace } from './physical/physical-workspace';
import { AlertCenterWorkspace } from './alerts/alert-center-workspace';
import { DiagnosticsWorkspace } from './diagnostics/diagnostics-workspace';
// GRÁFICOS sob demanda: o uPlot só é carregado quando a aba é aberta (não pesa nas outras views).
const ChartsWorkspace = lazy(() => import('./charts/charts-workspace').then((module) => ({ default: module.ChartsWorkspace })));
const ClientsWorkspace = lazy(() => import('./clients/clients-workspace').then((module) => ({ default: module.ClientsWorkspace })));
const UplinksWorkspace = lazy(() => import('./uplinks/uplinks-workspace').then((module) => ({ default: module.UplinksWorkspace })));

export function NetworkWorkspace({ publicMode = false }: { publicMode?: boolean }) {
  const toast = useMapStore((state) => state.toast);
  const rotation = useMapStore((state) => state.rotation);
  const view = useMapStore((state) => state.view);
  const setView = useMapStore((state) => state.setView);
  const readOnly = useMapStore((state) => state.readOnly);
  const fullBleed = rotation.active && rotation.hideTopBar;

  useEffect(() => {
    if (publicMode) return;
    const requested = new URLSearchParams(window.location.search).get('view');
    if (requested === 'hosts') setView('HOSTS');
    else if (requested === 'physical' || requested === 'fisico') setView('PHYSICAL');
    else if (requested === 'bgp') setView('BGP');
    else if (requested === 'clientes' || requested === 'clients') setView('CLIENTS');
    else if (requested === 'uplinks' || requested === 'uplinks-bgp' || requested === 'uplinks_bgp') setView('UPLINKS_BGP');
    else if (requested === 'alerts' || requested === 'alertas') setView('ALERTS');
    else if (requested === 'diagnostics' || requested === 'diagnostico') setView('DIAGNOSTICS');
    else if (requested === 'charts' || requested === 'graficos') setView('CHARTS');
  }, [publicMode, setView]);

  return (
    <div
      className={`netvision-app ${rotation.active ? 'netvision-app--noc' : ''} ${fullBleed ? 'netvision-app--noc-no-topbar' : ''}`}
    >
      {!fullBleed && (publicMode ? (
        <header className="topbar topbar--placeholder" aria-hidden="true" />
      ) : (
        <TopBar />
      ))}
      {view === 'HOSTS' && !publicMode ? (
        <HostsWorkspace />
      ) : view === 'PHYSICAL' && !publicMode ? (
        <PhysicalWorkspace />
      ) : view === 'BGP' && !publicMode ? (
        <BgpWorkspace />
      ) : view === 'CLIENTS' && !publicMode ? (
        <Suspense fallback={<div className="charts-loading">Carregando clientes…</div>}>
          <ClientsWorkspace />
        </Suspense>
      ) : view === 'UPLINKS_BGP' && !publicMode ? (
        <Suspense fallback={<div className="charts-loading">Carregando uplinks BGP…</div>}>
          <UplinksWorkspace />
        </Suspense>
      ) : view === 'ALERTS' && !publicMode ? (
        <AlertCenterWorkspace />
      ) : view === 'DIAGNOSTICS' && !publicMode ? (
        <DiagnosticsWorkspace />
      ) : view === 'CHARTS' && !publicMode ? (
        <Suspense fallback={<div className="charts-loading">Carregando gráficos…</div>}>
          <ChartsWorkspace />
        </Suspense>
      ) : (
        <>
          <ReactFlowProvider>
            <div className="map-workspace">
              {!publicMode && !rotation.active && <MapRail />}
              <NetworkCanvas readOnly={readOnly} />
            </div>
          </ReactFlowProvider>
          <ContextDrawer />
          {!publicMode && <ActionPanels />}
          <NocControls />
        </>
      )}
      {toast && (
        <div className="toast">
          <span />
          {toast}
        </div>
      )}
    </div>
  );
}
