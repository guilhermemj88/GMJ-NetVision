import { describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_UI_DENSITY,
  UI_DENSITY_BOOTSTRAP_SCRIPT,
  UI_DENSITY_OPTIONS,
  UI_DENSITY_STORAGE_KEY,
  applyUiDensity,
  isUiDensity,
  persistUiDensity,
  readUiDensity,
} from './ui-density';

function storageWith(initial?: string) {
  const data = new Map<string, string>();
  if (initial !== undefined) data.set(UI_DENSITY_STORAGE_KEY, initial);
  return {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => void data.set(key, value),
    raw: data,
  };
}

describe('ui-density', () => {
  it('oferece exatamente as três opções com Normal como padrão', () => {
    expect(UI_DENSITY_OPTIONS.map((option) => option.value)).toEqual(['compact', 'normal', 'large']);
    expect(UI_DENSITY_OPTIONS.map((option) => option.label)).toEqual([
      'Compacto',
      'Normal',
      'Ampliado',
    ]);
    expect(DEFAULT_UI_DENSITY).toBe('normal');
  });

  it('valida valores desconhecidos', () => {
    expect(isUiDensity('normal')).toBe(true);
    expect(isUiDensity('large')).toBe(true);
    expect(isUiDensity('huge')).toBe(false);
    expect(isUiDensity(null)).toBe(false);
    expect(isUiDensity(undefined)).toBe(false);
  });

  it('lê a preferência salva e faz fallback para normal', () => {
    expect(readUiDensity(storageWith('compact'))).toBe('compact');
    expect(readUiDensity(storageWith('large'))).toBe('large');
    expect(readUiDensity(storageWith('gigante'))).toBe('normal');
    expect(readUiDensity(storageWith())).toBe('normal');
    expect(readUiDensity(null)).toBe('normal');
  });

  it('não propaga exceções de armazenamento (modo privado/quota)', () => {
    const throwing = {
      getItem: () => {
        throw new Error('denied');
      },
      setItem: () => {
        throw new Error('quota');
      },
    };
    expect(readUiDensity(throwing)).toBe('normal');
    expect(() => persistUiDensity(throwing, 'large')).not.toThrow();
  });

  it('aplica a densidade no elemento alvo', () => {
    const attributes: Record<string, string> = {};
    const target = { setAttribute: (name: string, value: string) => void (attributes[name] = value) };

    applyUiDensity(target, 'large');
    expect(attributes['data-ui-density']).toBe('large');

    applyUiDensity(target, 'compact');
    expect(attributes['data-ui-density']).toBe('compact');
  });

  it('persiste a preferência', () => {
    const storage = storageWith();
    persistUiDensity(storage, 'compact');
    expect(storage.raw.get(UI_DENSITY_STORAGE_KEY)).toBe('compact');
  });

  it('o script de bootstrap aplica a densidade antes do primeiro paint', () => {
    const documents = [
      { stored: undefined, expected: 'normal' },
      { stored: 'compact', expected: 'compact' },
      { stored: 'large', expected: 'large' },
      { stored: 'valor-invalido', expected: 'normal' },
    ];

    for (const scenario of documents) {
      const attributes: Record<string, string> = {};
      const localStorage = {
        getItem: (key: string) =>
          key === UI_DENSITY_STORAGE_KEY ? (scenario.stored ?? null) : null,
      };
      // Executa o script exatamente como o navegador faria.
      new Function('localStorage', 'document', UI_DENSITY_BOOTSTRAP_SCRIPT)(
        localStorage,
        { documentElement: { setAttribute: (n: string, v: string) => void (attributes[n] = v) } },
      );
      expect(attributes['data-ui-density']).toBe(scenario.expected);
    }
  });

  it('o script sobrevive a localStorage bloqueado', () => {
    const attributes: Record<string, string> = {};
    const throwingStorage = {
      getItem: vi.fn(() => {
        throw new Error('blocked');
      }),
    };
    new Function('localStorage', 'document', UI_DENSITY_BOOTSTRAP_SCRIPT)(throwingStorage, {
      documentElement: { setAttribute: (n: string, v: string) => void (attributes[n] = v) },
    });
    expect(attributes['data-ui-density']).toBe('normal');
  });
});
