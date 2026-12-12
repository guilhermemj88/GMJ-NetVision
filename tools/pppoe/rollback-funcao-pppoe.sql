-- Rollback da FUNCAO PPPoE sem perda de auditoria.
--
-- Regra: classificacoes e eventos NUNCA sao apagados automaticamente.
-- Este script so remove as tabelas quando AMBAS estao vazias, e ainda exige
-- confirmacao explicita. Se houver qualquer linha, ele aborta sem tocar nada.
--
-- Uso:
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 \
--        -v confirm=20261212100000_pppoe_device_role \
--        -f tools/pppoe/rollback-funcao-pppoe.sql
--
-- Antes de rodar (recomendado), exporte a auditoria:
--   pg_dump "$DATABASE_URL" -t '"PppoeDeviceRoleAssignment"' -t '"PppoeDeviceRoleEvent"' \
--     > /root/pppoe-auditoria-$(date -u +%Y%m%dT%H%M%SZ).sql
--   psql "$DATABASE_URL" -c "COPY (SELECT * FROM \"PppoeDeviceRoleEvent\") TO STDOUT CSV HEADER" \
--     > /root/pppoe-events.csv

\if :{?confirm}
\else
  \echo 'Recusado: defina -v confirm=20261212100000_pppoe_device_role'
  \quit 2
\endif

SET pppoe.rollback_confirm = :'confirm';

DO $$
DECLARE
  assignments bigint := 0;
  events      bigint := 0;
  has_role    boolean := to_regclass('public."PppoeDeviceRoleAssignment"') IS NOT NULL;
  has_event   boolean := to_regclass('public."PppoeDeviceRoleEvent"') IS NOT NULL;
BEGIN
  IF current_setting('pppoe.rollback_confirm', true)
     IS DISTINCT FROM '20261212100000_pppoe_device_role' THEN
    RAISE EXCEPTION 'Confirmacao ausente ou invalida: rollback nao autorizado.';
  END IF;

  IF NOT has_role AND NOT has_event THEN
    RAISE NOTICE 'Tabelas de funcao PPPoE ja nao existem: nada a fazer.';
    RETURN;
  END IF;

  IF has_role THEN
    EXECUTE 'SELECT count(*) FROM "PppoeDeviceRoleAssignment"' INTO assignments;
  END IF;
  IF has_event THEN
    EXECUTE 'SELECT count(*) FROM "PppoeDeviceRoleEvent"' INTO events;
  END IF;

  IF assignments > 0 OR events > 0 THEN
    RAISE EXCEPTION
      'Rollback de schema recusado: existem % classificacoes e % eventos. Preserve a auditoria; reverta apenas a aplicacao.',
      assignments, events;
  END IF;

  -- Ambas vazias e confirmacao exata: pode remover.
  DROP TABLE IF EXISTS "PppoeDeviceRoleEvent";
  DROP TABLE IF EXISTS "PppoeDeviceRoleAssignment";
  RAISE NOTICE 'Tabelas vazias removidas. Nao remova a linha de _prisma_migrations se as tabelas foram preservadas em algum momento.';
END $$;
