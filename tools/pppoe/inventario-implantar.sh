#!/usr/bin/env bash
# Inventario REAL de equipamentos com coleta PPPoE na IMPLANTAR.
#
# SOMENTE LEITURA. Nao altera banco, nao dispara coleta, nao fala com equipamento.
#
# Colunas obrigatorias: hostname, modelo, fabricante, site, pppSupported,
# pppOnline, pppSource, pppUpdatedAt e papelAtual.
# Colunas de apoio (NAO sao classificacao): grupoCandidato e evidencias.
#
#   grupoCandidato:
#     CANDIDATO_CONCENTRATOR  -> evidencia FORTE (BNG/BRAS no nome/modelo)
#     CANDIDATO_OTHER         -> evidencia contra (switch/OLT/firewall/server)
#     CANDIDATO_INDEFINIDO    -> plataforma de BNG ou deviceType router/core/edge
#     SEM_EVIDENCIA           -> nada que ajude a decidir
#
# papelAtual so muda por confirmacao explicita gravada na tabela de funcao.
# Este script NUNCA grava nada e NUNCA confirma um concentrador.
#
# Uso (na IMPLANTAR, com acesso ao banco do NetVision):
#   DATABASE_URL=... ./inventario-implantar.sh > inventario.csv

set -euo pipefail

: "${DATABASE_URL:?defina DATABASE_URL (o mesmo usado pela API do NetVision)}"
command -v psql >/dev/null 2>&1 || { echo "psql nao encontrado" >&2; exit 1; }

has_role_table="$(psql "$DATABASE_URL" -tAc \
  "SELECT to_regclass('public.\"PppoeDeviceRoleAssignment\"') IS NOT NULL")"

if [ "$has_role_table" = "t" ]; then
  psql "$DATABASE_URL" --csv <<'SQL'
WITH base AS (
  SELECT
    d.*,
    concat_ws(' ', d."hostname", d."displayName", d."model") AS name_text,
    COALESCE(d."model", '')                                   AS model_text,
    lower(COALESCE(d."deviceType", ''))                       AS type_text
  FROM "Device" d
  WHERE d."pppSupported" = true
)
SELECT
  b."hostname",
  b."model"                                                      AS "modelo",
  b."vendor"                                                     AS "fabricante",
  COALESCE(b."site", '')                                         AS "site",
  b."pppSupported",
  b."pppOnline",
  COALESCE(b."pppSource", '')                                    AS "pppSource",
  COALESCE(to_char(b."pppUpdatedAt" AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'), '') AS "pppUpdatedAt",
  COALESCE(r."role", 'UNKNOWN')                                  AS "papelAtual",
  COALESCE(r."confirmedBy", '')                                  AS "confirmadoPor",
  COALESCE(to_char(r."confirmedAt" AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'), '') AS "confirmadoEm",
  COALESCE(r."evidence", '')                                     AS "justificativa",
  CASE
    WHEN b.model_text ~* '(S6730|S6750|S5732|S6720)'
      OR b.type_text IN ('switch', 'olt', 'firewall', 'server')
      THEN 'CANDIDATO_OTHER'
    WHEN b.name_text ~* '\m(bng|bras)\M'
      THEN 'CANDIDATO_CONCENTRATOR'
    WHEN b.model_text ~* '\m(ne40e?|me60|ne8000)\M'
      OR b.model_text ~* '\mmx[0-9]+'
      OR b.type_text IN ('router', 'core', 'edge')
      THEN 'CANDIDATO_INDEFINIDO'
    ELSE 'SEM_EVIDENCIA'
  END                                                             AS "grupoCandidato",
  concat_ws('; ',
    CASE WHEN b.name_text ~* '\m(bng|bras)\M' THEN 'nome/modelo com BNG/BRAS' END,
    CASE WHEN b.model_text ~* '\m(ne40e?|me60|ne8000)\M' THEN 'plataforma de BNG/BRAS (confirmar uso)' END,
    CASE WHEN b.model_text ~* '\mmx[0-9]+' THEN 'plataforma Juniper MX (BNG ou PE: confirmar)' END,
    CASE WHEN b.model_text ~* '(S6730|S6750|S5732|S6720)' THEN 'switch de agregacao: contador PPPoE nao esperado' END,
    CASE WHEN b.type_text IN ('router', 'core', 'edge') THEN 'deviceType=' || b.type_text || ' (nao confirma)' END,
    CASE WHEN b.type_text IN ('switch', 'olt', 'firewall', 'server') THEN 'deviceType=' || b.type_text END,
    CASE WHEN b."pppSource" IS NOT NULL THEN 'fonte=' || b."pppSource" END
  )                                                              AS "evidencias"
FROM base b
LEFT JOIN "PppoeDeviceRoleAssignment" r ON r."deviceId" = b."id"
ORDER BY
  CASE
    WHEN COALESCE(r."role", 'UNKNOWN') <> 'UNKNOWN' THEN 0
    ELSE 1
  END,
  b."hostname";
SQL
else
  echo "# migration 20261212100000_pppoe_device_role pendente: papelAtual = UNKNOWN para todos" >&2
  psql "$DATABASE_URL" --csv <<'SQL'
WITH base AS (
  SELECT
    d.*,
    concat_ws(' ', d."hostname", d."displayName", d."model") AS name_text,
    COALESCE(d."model", '')                                   AS model_text,
    lower(COALESCE(d."deviceType", ''))                       AS type_text
  FROM "Device" d
  WHERE d."pppSupported" = true
)
SELECT
  b."hostname",
  b."model"                                                      AS "modelo",
  b."vendor"                                                     AS "fabricante",
  COALESCE(b."site", '')                                         AS "site",
  b."pppSupported",
  b."pppOnline",
  COALESCE(b."pppSource", '')                                    AS "pppSource",
  COALESCE(to_char(b."pppUpdatedAt" AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'), '') AS "pppUpdatedAt",
  'UNKNOWN'                                                      AS "papelAtual",
  ''                                                             AS "confirmadoPor",
  ''                                                             AS "confirmadoEm",
  ''                                                             AS "justificativa",
  CASE
    WHEN b.model_text ~* '(S6730|S6750|S5732|S6720)'
      OR b.type_text IN ('switch', 'olt', 'firewall', 'server')
      THEN 'CANDIDATO_OTHER'
    WHEN b.name_text ~* '\m(bng|bras)\M'
      THEN 'CANDIDATO_CONCENTRATOR'
    WHEN b.model_text ~* '\m(ne40e?|me60|ne8000)\M'
      OR b.model_text ~* '\mmx[0-9]+'
      OR b.type_text IN ('router', 'core', 'edge')
      THEN 'CANDIDATO_INDEFINIDO'
    ELSE 'SEM_EVIDENCIA'
  END                                                             AS "grupoCandidato",
  concat_ws('; ',
    CASE WHEN b.name_text ~* '\m(bng|bras)\M' THEN 'nome/modelo com BNG/BRAS' END,
    CASE WHEN b.model_text ~* '\m(ne40e?|me60|ne8000)\M' THEN 'plataforma de BNG/BRAS (confirmar uso)' END,
    CASE WHEN b.model_text ~* '\mmx[0-9]+' THEN 'plataforma Juniper MX (BNG ou PE: confirmar)' END,
    CASE WHEN b.model_text ~* '(S6730|S6750|S5732|S6720)' THEN 'switch de agregacao: contador PPPoE nao esperado' END,
    CASE WHEN b.type_text IN ('router', 'core', 'edge') THEN 'deviceType=' || b.type_text || ' (nao confirma)' END,
    CASE WHEN b.type_text IN ('switch', 'olt', 'firewall', 'server') THEN 'deviceType=' || b.type_text END,
    CASE WHEN b."pppSource" IS NOT NULL THEN 'fonte=' || b."pppSource" END
  )                                                              AS "evidencias"
FROM base b
ORDER BY b."hostname";
SQL
fi
