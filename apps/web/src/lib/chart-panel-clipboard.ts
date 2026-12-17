'use client';

import { useEffect, useState } from 'react';
import type { ChartPanelDefinition } from '@gmj/shared';

const STORAGE_KEY = 'netvision.charts.panelClipboard';
const EVENT = 'netvision:panel-clipboard';

function isPanel(value: unknown): value is ChartPanelDefinition {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const panel = value as Record<string, unknown>;
  return typeof panel.id === 'string' && typeof panel.type === 'string' && typeof panel.title === 'string' && Array.isArray(panel.queries);
}

/** Painéis copiados nesta instalação (entre dashboards, sem servidor e sem IDs digitados). */
export function readPanelClipboard(): ChartPanelDefinition[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as { panels?: unknown };
    return Array.isArray(parsed?.panels) ? parsed.panels.filter(isPanel).slice(0, 50) : [];
  } catch {
    return [];
  }
}

export function writePanelClipboard(panels: readonly ChartPanelDefinition[]): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify({ version: 1, copiedAt: new Date().toISOString(), panels: panels.slice(0, 50) }));
  } catch {
    /* armazenamento indisponível (modo privado): cópia fica só na sessão */
  }
  window.dispatchEvent(new Event(EVENT));
}

export function copyChartPanel(panel: ChartPanelDefinition): boolean {
  if (typeof window === 'undefined') return false;
  writePanelClipboard([JSON.parse(JSON.stringify(panel)) as ChartPanelDefinition]);
  return true;
}

export function clearPanelClipboard(): void {
  writePanelClipboard([]);
}

export function usePanelClipboard(): ChartPanelDefinition[] {
  const [panels, setPanels] = useState<ChartPanelDefinition[]>(() => readPanelClipboard());
  useEffect(() => {
    const refresh = () => setPanels(readPanelClipboard());
    refresh();
    window.addEventListener(EVENT, refresh);
    window.addEventListener('storage', refresh);
    return () => {
      window.removeEventListener(EVENT, refresh);
      window.removeEventListener('storage', refresh);
    };
  }, []);
  return panels;
}
