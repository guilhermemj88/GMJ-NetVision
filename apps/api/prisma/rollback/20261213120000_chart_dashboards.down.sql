-- Rollback da migration 20261213120000_chart_dashboards (Modulo GRAFICOS F3b).
-- So com autorizacao: APAGA todos os dashboards gravados. Nao toca em nenhuma outra tabela.
BEGIN;
DROP TABLE IF EXISTS "ChartDashboard";
DROP TYPE IF EXISTS "ChartDashboardVisibility";
DELETE FROM "_prisma_migrations" WHERE "migration_name" = '20261213120000_chart_dashboards';
COMMIT;
