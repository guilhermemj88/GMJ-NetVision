# QA visual da Web (responsividade)

Scripts usados para medir a interface antes/depois da atualizacao responsiva.

- `qa-full.mjs` — 10 viewports (390x844 a 3840x2160), zoom de navegador
  (125/150/200%) e zoom de texto (125/150%), alem das tres densidades.
  Mede overflow horizontal, abas alcancaveis, indicador de rolagem e
  distribuicao de tamanhos de fonte; grava um PNG por combinacao.
- `audit.mjs` — versao enxuta (7 viewports x 4 areas).
- `gen_typography.py` — gera o piso de legibilidade a partir do proprio
  `globals.css`, sempre referenciando tokens (`--nv-text-*`).

Depende de Playwright e de um Chromium local. Saidas (`*.png`, `*.json`)
nao sao versionadas.
