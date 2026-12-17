"""Gera o bloco de overrides tipográficos a partir do globals.css.

Mapeia todo `font-size`/`font:` (tamanho) abaixo do piso de legibilidade para os
tokens --nv-text-*, exceto as famílias de DESENHO TÉCNICO (mapa, rack,
faceplate), cuja geometria é preservada por decisão de projeto.
"""
from __future__ import annotations

import re
import sys
from pathlib import Path

FLOOR = 11.0

# Famílias de desenho técnico: rótulos fazem parte da geometria (mapa/rack).
DRAWING = (
    '.device-node', '.traffic-edge', '.generic-node', '.network-canvas', '.map-rail',
    '.map-controls', '.map-status-bar', '.map-workspace', '.map-shell', '.react-flow',
    '.physical-', '.rack-', '.faceplate', '.modular-', '.tech-', '.slot-',
    '.nv-preview-root', '.preview-banner',
)

TOKENS = [
    (9.0, 'var(--nv-text-xs)'),      # micro  -> 11px
    (10.5, 'var(--nv-text-sm)'),     # 10px   -> 12px
    (11.5, 'var(--nv-text-sm)'),     # 11px   -> 12px
    (12.5, 'var(--nv-text-md)'),     # 12px   -> 13px
]


def token_for(px: float) -> str | None:
    if px >= 12.5:
        return None
    for limit, token in TOKENS:
        if px <= limit:
            return token
    return None


def split_rules(css: str):
    """Percorre o CSS e devolve (contexto, seletor, corpo) dos blocos folha."""
    out = []
    i = 0
    n = len(css)
    ctx_stack: list[str] = []
    buf_start = 0
    while i < n:
        ch = css[i]
        if ch == '{':
            head = css[buf_start:i].strip()
            # encontra o fechamento correspondente
            depth = 1
            j = i + 1
            while j < n and depth:
                if css[j] == '{':
                    depth += 1
                elif css[j] == '}':
                    depth -= 1
                j += 1
            body = css[i + 1:j - 1]
            if head.startswith('@'):
                ctx_stack.append(head)
                out.extend(split_rules(body))
                ctx_stack.pop()
            else:
                out.append((tuple(ctx_stack), head, body))
            i = j
            buf_start = i
            continue
        if ch == '}':
            buf_start = i + 1
        i += 1
    return out


def font_sizes(body: str):
    sizes = []
    for m in re.finditer(r'font-size\s*:\s*([0-9.]+)px', body):
        sizes.append((float(m.group(1)), False))
    for m in re.finditer(r'font\s*:\s*([^;]+);', body):
        for size in re.findall(r'(?<![\w.])([0-9.]+)px', m.group(1)):
            sizes.append((float(size), True))
    return sizes


def main() -> int:
    src = Path(sys.argv[1])
    dst = Path(sys.argv[2])
    css = src.read_text(encoding='utf-8')

    # só a parte original (o bloco ADAPTIVE é reaplicado no fim)
    cut = css.find('ADAPTIVE UI — tokens de tipografia')
    if cut != -1:
        css = css[: css.rfind('/* =====', 0, cut)]

    rules = split_rules(css)
    emitted: list[tuple[str, str]] = []
    seen: set[str] = set()
    skipped_drawing = 0
    stats: dict[float, int] = {}

    for ctx, selector, body in rules:
        if ctx:
            continue  # media queries são tratadas manualmente
        if any(marker in selector for marker in DRAWING):
            skipped_drawing += 1
            continue
        sizes = font_sizes(body)
        if not sizes:
            continue
        smallest = min(size for size, _ in sizes)
        token = token_for(smallest)
        if token is None:
            continue
        stats[smallest] = stats.get(smallest, 0) + 1
        for selector_part in selector.split(','):
            part = selector_part.strip()
            if not part or part in seen:
                continue
            seen.add(part)
            emitted.append((part, token))

    lines = [
        '',
        '/* ------------------------------------ 4b. PISO DE LEGIBILIDADE */',
        '/* Gerado a partir das declarações abaixo de 11px do próprio arquivo',
        '   (exceto desenho técnico de mapa/rack, preservado por projeto).',
        '   Cada regra apenas troca o tamanho por um token da escala. */',
    ]
    current = None
    for selector, token in emitted:
        if token != current:
            lines.append(f'/* -> {token} */')
            current = token
        lines.append(f'{selector} {{ font-size: {token}; }}')

    dst.write_text('\n'.join(lines) + '\n', encoding='utf-8')

    print(f'regras emitidas: {len(emitted)}')
    print(f'regras de desenho ignoradas: {skipped_drawing}')
    print('distribuição de tamanhos corrigidos:', dict(sorted(stats.items())))
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
