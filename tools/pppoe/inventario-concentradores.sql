-- Inventario de funcao PPPoE para validacao na IMPLANTAR.
-- SOMENTE LEITURA: nenhum INSERT/UPDATE/DELETE. Rodar com o usuario de leitura
-- do NetVision (o mesmo do MCP) para nao exigir privilegio de escrita.
--
-- Uso:
--   psql "$DATABASE_URL" -f inventario-concentradores.sql
--
-- Query 1 lista candidatos com o contador PPP e a funcao confirmada.
-- Query 2 funciona ANTES da migration de funcao existir (sem o JOIN).
-- Query 3 mostra o historico de confirmacoes (depois da migration).

\echo '=== 1. Candidatos PPPoE com funcao confirmada (pos-migration) ==='
SELECT
  d."hostname",
  d."displayName"            AS "nome",
  d."vendor"                 AS "fabricante",
  d."model"                  AS "modelo",
  d."site"                   AS "site",
  d."deviceType"             AS "tipo",
  d."pppSupported"           AS "suportaPpp",
  d."pppSource"              AS "fonte",
  d."pppOnline"              AS "pppOnline",
  d."pppUpdatedAt"           AS "ultimaAmostra",
  r."role"                   AS "funcaoConfirmada",
  r."confirmedBy"            AS "confirmadoPor",
  r."confirmedAt"            AS "confirmadoEm",
  r."evidence"               AS "justificativa"
FROM "Device" d
LEFT JOIN "PppoeDeviceRoleAssignment" r ON r."deviceId" = d."id"
WHERE d."pppSupported" = true
ORDER BY
  CASE WHEN r."role" = 'CONCENTRATOR' THEN 0
       WHEN r."role" = 'OTHER' THEN 1
       ELSE 2 END,
  d."hostname";

\echo '=== 2. Fallback sem a tabela de funcao (antes da migration) ==='
SELECT
  d."hostname",
  d."displayName"            AS "nome",
  d."vendor"                 AS "fabricante",
  d."model"                  AS "modelo",
  d."site"                   AS "site",
  d."deviceType"             AS "tipo",
  d."pppSupported"           AS "suportaPpp",
  d."pppSource"              AS "fonte",
  d."pppOnline"              AS "pppOnline",
  d."pppUpdatedAt"           AS "ultimaAmostra"
FROM "Device" d
WHERE d."pppSupported" = true
ORDER BY d."hostname";

\echo '=== 3. Historico de confirmacoes (pos-migration) ==='
SELECT
  e."deviceId",
  d."hostname",
  e."action",
  e."role",
  e."actor",
  e."at",
  e."evidence"
FROM "PppoeDeviceRoleEvent" e
LEFT JOIN "Device" d ON d."id" = e."deviceId"
ORDER BY e."at" DESC
LIMIT 200;
