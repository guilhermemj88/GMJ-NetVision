# Reconstrução do release `e0f19d19`

O fonte do release em produção **não existia em nenhum repositório** do servidor nem no repo
local, e os tarballs de release trazem apenas `dist/` + `node_modules` + `prisma/migrations`.
Este diretório reconstrói o fonte a partir do **sourcemap do próprio release** e prova
equivalência bit a bit antes de aplicar qualquer alteração.

## Por que dá para confiar

O `apps/api/dist/server.cjs.map` do release carrega `sourcesContent` — os **331 módulos
TypeScript originais**. Reconstruído o projeto em volta deles, o `tsup` gera um bundle com o
**mesmo SHA-256** do artefato em produção:

```
produção            b6ae3d3aedf4628cc49cb3affc36ccf82edeebaea544992680e317bc13c80b90
reconstruído (base) b6ae3d3aedf4628cc49cb3affc36ccf82edeebaea544992680e317bc13c80b90
```

3.013.925 bytes, zero bytes de diferença. O manifesto do release declara
`compiledHashesReproduced: true`, então a igualdade era esperada — e foi atingida.

## Como executar

```bash
bash 01-montar.sh     # extrai os fontes e monta /home/guilherme/rebuild-e0f19d1
bash 02-build.sh      # gera o index.ts do shared e builda
bash 03-pacote.sh     # aplica o patch, rebuilda e empacota o tarball novo
```

Nenhum passo toca produção: tudo acontece em `/home/guilherme/`.

## O que foi preciso descobrir

| Obstáculo | Solução |
|---|---|
| `packages/shared/src/index.ts` não está no sourcemap | o bundler elide módulos que só reexportam. Reconstruído pela **ordem dos módulos no bundle de produção** (26 reexports) |
| 5 módulos do shared de `fc790ad` não existem em `e0f19d19` | `bgp`, `link-layout`, `mitigation`, `physical`, `traffic-colors` foram refatorados/removidos. O índice novo lista só os 26 presentes |
| `apps/api/src/generated/prisma` | copiado do release (19 arquivos). Sem ele o bundle perde 12.140 bytes e o hash não bate |
| `alarm-repository.ts` não está no sourcemap | é **6 interfaces e zero código**; copiado de `fc790ad` (sha256 `edd1ad2f8b3e0501…`, idêntico ao de produção) |
| `mitigation-worker-main.ts` ausente | o release de produção também não o contém; o tsup gera só `server.cjs` |
| `node_modules` de 1 GB | symlinks individuais para o do repo, com `node_modules/@gmj/shared` apontando para o `packages/shared` reconstruído |

## Ordem dos reexports — por que importa

O primeiro rebuild tinha **tamanho idêntico e hash diferente**. A causa era a ordem dos
`export *` no `index.ts` do shared, que muda a ordem dos módulos no bundle. A ordem correta foi
lida da sequência de comentários `// ../../packages/shared/src/<modulo>.ts` no `server.cjs`
de produção:

```
alarm-label alert-center alarm-suppression bgp-advertised-routes format demo types
history history-range id ip juniper-ddos-liberar link-handles link-telemetry mpls
vsi-diagnostic vsi-mcp-web vsi-service-diagnosis vsi-service-compose vsi-service-legacy
operational-occurrence optical-history physical-interface ppp ssh-context diagnostics-cli
```

## Pacote final

```
/home/guilherme/alarm-mcp-release/
  netvision-single-pilot-api-alarm-mcp-53a7e646bfb9.tar.gz
    sha256 3474e41e079deade929f5850d4cff004ab3bed2fb118ce436fa5d3638630f6d6
  SHA256SUMS.txt · release.env.sh · SOURCE_SHA
```

Diferença em relação ao release atual: **um arquivo**, `apps/api/dist/server.cjs`
(3.018.188 bytes, +4.263). Todo o resto — `node_modules`, `prisma/`, `catalog/`, `package.json`
— é cópia do release `e0f19d19`. **Nenhuma migration**, **nenhuma configuração**, **nenhum perfil**.
