# Atualização incremental da API (91ebdf8 -> ee9471b) e H2 — referência

Preparada e ensaiada em laboratório (binários reais); **não implantada**. Relatório, scripts (`81-api-update.sh`), staging, hashes oficiais e evidências em
`C:\projetos\artifacts\implantar-integracao\h2-api-update\` (relatório: `RELATORIO-PREPARACAO-ATUALIZACAO-INCREMENTAL-API-H2.md`).

- Pacote reprodutível `netvision-single-pilot-api-ee9471b2…tar.gz` sha256 `72a4dfbee124273e1d463f247360375cf87e754f94019e624e752bbccc768f60`
  (2 builds idênticos; só `SOURCE_SHA`, `server.cjs` e `server.cjs.map` diferem da 91ebdf8; nenhuma migration).
- `list_vsi` com `homologation=true`: evidência até 64 KiB, `excerptTruncated` explícito, `sha256`/`bytes` da saída inteira; demais ferramentas inalteradas.
- `VSI_MCP_COVERAGE_FILE` definido com o arquivo AUSENTE é inerte (nenhuma leitura de inventário/mitigação): a política H2 só vale quando o arquivo é criado.
- Atualização: drop-in 48z (código, posterior ao 45z/46z) [+ 49z inerte]; rollback = removê-los.
