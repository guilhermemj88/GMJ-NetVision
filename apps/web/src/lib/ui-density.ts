/**
 * Preferência de tamanho da interface (Compacto / Normal / Ampliado).
 *
 * A densidade é aplicada no elemento `html` via `data-ui-density`, e o CSS
 * resolve os tokens de tipografia/espaçamento a partir do atributo. Nada aqui
 * altera dados, geometria de mapa ou chamadas de API.
 */

export type UiDensity = 'compact' | 'normal' | 'large';

export const UI_DENSITY_ATTRIBUTE = 'data-ui-density';
export const UI_DENSITY_STORAGE_KEY = 'gmj-netvision:ui-density';
export const DEFAULT_UI_DENSITY: UiDensity = 'normal';

export const UI_DENSITY_OPTIONS: ReadonlyArray<{ value: UiDensity; label: string }> = [
  { value: 'compact', label: 'Compacto' },
  { value: 'normal', label: 'Normal' },
  { value: 'large', label: 'Ampliado' },
];

export function isUiDensity(value: unknown): value is UiDensity {
  return value === 'compact' || value === 'normal' || value === 'large';
}

export interface DensityStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

/** Lê a preferência salva; qualquer valor inválido cai no padrão `normal`. */
export function readUiDensity(storage?: Pick<DensityStorage, 'getItem'> | null): UiDensity {
  if (!storage) return DEFAULT_UI_DENSITY;
  try {
    const raw = storage.getItem(UI_DENSITY_STORAGE_KEY);
    return isUiDensity(raw) ? raw : DEFAULT_UI_DENSITY;
  } catch {
    return DEFAULT_UI_DENSITY;
  }
}

/** Aplica a densidade em um elemento (o `html` em runtime, um stub em teste). */
export function applyUiDensity(
  target: { setAttribute(name: string, value: string): void },
  density: UiDensity,
): void {
  target.setAttribute(UI_DENSITY_ATTRIBUTE, isUiDensity(density) ? density : DEFAULT_UI_DENSITY);
}

export function persistUiDensity(
  storage: Pick<DensityStorage, 'setItem'> | null | undefined,
  density: UiDensity,
): void {
  if (!storage) return;
  try {
    storage.setItem(UI_DENSITY_STORAGE_KEY, isUiDensity(density) ? density : DEFAULT_UI_DENSITY);
  } catch {
    // Armazenamento indisponível (modo privado/quota): a preferência vale só na sessão.
  }
}

/**
 * Script inline do `<head>`: aplica a densidade antes do primeiro paint para
 * evitar "flash" de escala errada na carga inicial.
 */
export const UI_DENSITY_BOOTSTRAP_SCRIPT = `(function(){try{var k='${UI_DENSITY_STORAGE_KEY}';var v=localStorage.getItem(k);if(v!=='compact'&&v!=='normal'&&v!=='large'){v='${DEFAULT_UI_DENSITY}';}document.documentElement.setAttribute('${UI_DENSITY_ATTRIBUTE}',v);}catch(e){document.documentElement.setAttribute('${UI_DENSITY_ATTRIBUTE}','${DEFAULT_UI_DENSITY}');}})();`;
