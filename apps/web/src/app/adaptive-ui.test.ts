import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * Contrato do bloco ADAPTIVE UI no `globals.css`.
 *
 * Este teste protege a transportabilidade do patch: qualquer instalação que
 * receba apenas o bloco adaptativo precisa manter as garantias abaixo.
 */
const css = readFileSync(join(__dirname, 'globals.css'), 'utf-8');
const responsive = readFileSync(join(__dirname, 'responsive.css'), 'utf-8');
const topBar = readFileSync(join(__dirname, '../components/top-bar.tsx'), 'utf-8');
const scrollComponent = readFileSync(
  join(__dirname, '../components/horizontal-scroll.tsx'),
  'utf-8',
);

/** Recorta o bloco adaptativo (tokens + overrides gerados). */
const blockStart = css.indexOf('ADAPTIVE UI — tokens de tipografia');
const adaptive = blockStart === -1 ? '' : css.slice(css.lastIndexOf('/* =====', blockStart));

describe('globals.css — bloco ADAPTIVE UI', () => {
  it('existe e está no fim do arquivo (aplicável como patch aditivo)', () => {
    expect(blockStart).toBeGreaterThan(0);
    expect(css.indexOf('ADAPTIVE UI — tokens de tipografia')).toBeGreaterThan(css.length / 2);
  });

  it('define a escala tipográfica em rem (acompanha o zoom de texto)', () => {
    for (const token of [
      '--nv-text-2xs',
      '--nv-text-xs',
      '--nv-text-sm',
      '--nv-text-md',
      '--nv-text-base',
      '--nv-text-lg',
      '--nv-text-xl',
      '--nv-text-2xl',
      '--nv-text-3xl',
    ]) {
      expect(adaptive).toContain(`${token}:`);
    }
    const tokenDeclarations = adaptive.match(/--nv-text-[a-z0-9]+:\s*calc\([^;]+\);/g) ?? [];
    expect(tokenDeclarations.length).toBeGreaterThanOrEqual(9);
    for (const declaration of tokenDeclarations) {
      expect(declaration).toContain('rem');
    }
  });

  it('não fixa o tamanho de texto do documento em px', () => {
    expect(adaptive).toMatch(/html\s*\{\s*font-size:\s*100%/);
  });

  it('implementa as três densidades', () => {
    for (const density of ['compact', 'normal', 'large']) {
      expect(adaptive).toContain(`html[data-ui-density='${density}']`);
    }
  });

  it('a barra superior rola horizontalmente em vez de cortar abas', () => {
    // A rolagem é responsabilidade do componente já existente (HorizontalScroll)
    // usado pela navegação: o bloco adaptativo NÃO cria um segundo mecanismo.
    expect(topBar).toMatch(/<HorizontalScroll[\s\S]{0,200}className="topbar__navigation"/);
    const viewportRule = responsive.match(/\.horizontal-scroll__viewport\s*\{[^}]+\}/);
    expect(viewportRule).not.toBeNull();
    expect(viewportRule![0]).toContain('overflow-x: auto');
    expect(viewportRule![0]).toContain('min-width: 0');
    expect(adaptive).not.toContain('.topbar__scroll');
  });

  it('indica visualmente quando há conteúdo fora da área visível', () => {
    expect(responsive).toContain(".horizontal-scroll[data-left='true']::before");
    expect(responsive).toContain(".horizontal-scroll[data-right='true']::after");
    expect(scrollComponent).toContain('data-left={edges.left}');
    expect(scrollComponent).toContain('data-right={edges.right}');
  });

  it('mantém a aba ativa dentro da área visível da faixa rolável', () => {
    expect(scrollComponent).toContain('activeKey');
    expect(scrollComponent).toMatch(/scrollLeft \+=/);
    expect(topBar).toMatch(/activeKey=\{view\}/);
  });

  it('mantém as abas como alvo de toque e com foco visível', () => {
    const navRule = adaptive.match(/\.primary-nav button\s*\{[^}]+\}/);
    expect(navRule).not.toBeNull();
    expect(navRule![0]).toContain('var(--nv-text-xs)');
    expect(adaptive).toContain('.primary-nav button:focus-visible');
  });

  it('não deixa a página crescer horizontalmente: tabelas rolam no próprio contêiner', () => {
    const tableWrap = adaptive.match(/\.hosts-table-wrap\s*\{[^}]+\}/);
    expect(tableWrap).not.toBeNull();
    expect(tableWrap![0]).toContain('overflow-x: auto');
  });

  it('aplica o piso de legibilidade apenas por tokens (sem novos px arbitrários)', () => {
    const floor = adaptive.slice(adaptive.indexOf('PISO DE LEGIBILIDADE'));
    expect(floor.length).toBeGreaterThan(1000);
    const sizeDeclarations = floor.match(/font-size:\s*[^;]+;/g) ?? [];
    expect(sizeDeclarations.length).toBeGreaterThan(100);
    for (const declaration of sizeDeclarations) {
      // Duas formas aceitas: o token da escala, ou `calc(rem * escala)` para
      // os rótulos do mapa. Nenhuma delas introduz um px arbitrário novo.
      const usesToken = declaration.includes('var(--nv-text-');
      const usesScaledRem = declaration.includes('rem') && declaration.includes('var(--nv-ui-scale)');
      expect(usesToken || usesScaledRem, `declaração fora da escala: ${declaration}`).toBe(true);
      expect(declaration).not.toMatch(/\dpx/);
    }
  });

  it('preserva a geometria do mapa (rótulos apenas com ajuste moderado)', () => {
    // O bloco de rótulos do mapa não pode alterar posicionamento.
    const mapBlock = adaptive.slice(adaptive.indexOf('5b. RÓTULOS DO MAPA'));
    expect(mapBlock.length).toBeGreaterThan(50);
    expect(mapBlock).not.toContain('position:');
    expect(mapBlock).not.toContain('transform:');
    expect(mapBlock).not.toContain('top:');
    expect(mapBlock).not.toContain('left:');
  });
});
