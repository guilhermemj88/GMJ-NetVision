-- Modulo GRAFICOS (F3b): dashboards pessoais e partilhados.
-- Migration EXCLUSIVA: cria apenas o enum e a tabela abaixo; nao altera nenhuma tabela existente
-- (a FK para "User" e so de leitura do lado de "User": ON DELETE SET NULL mantem o dashboard orfao).
-- Guarda apenas a definicao declarativa validada (@gmj/shared validateChartDashboard): sem SQL, sem
-- credenciais, sem configuracao de rede. Testada so em banco descartavel (tools/chart-dashboards-lab).
-- NAO aplicar em producao sem autorizacao.
--
-- Rollback manual (com autorizacao; apaga os dashboards gravados):
--   DROP TABLE IF EXISTS "ChartDashboard";
--   DROP TYPE IF EXISTS "ChartDashboardVisibility";
--   DELETE FROM "_prisma_migrations" WHERE "migration_name" = '20261213120000_chart_dashboards';
-- (script equivalente: apps/api/prisma/rollback/20261213120000_chart_dashboards.down.sql)

-- CreateEnum
CREATE TYPE "ChartDashboardVisibility" AS ENUM ('PRIVATE', 'SHARED');

-- CreateTable
CREATE TABLE "ChartDashboard" (
    "id" TEXT NOT NULL,
    "operator" TEXT NOT NULL,
    "uid" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "description" TEXT,
    "visibility" "ChartDashboardVisibility" NOT NULL DEFAULT 'PRIVATE',
    "ownerId" TEXT,
    "definition" JSONB NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ChartDashboard_pkey" PRIMARY KEY ("id"),
    -- Defesa em profundidade (a API ja valida): versao positiva, textos curtos, definicao objeto ate 128 KiB.
    CONSTRAINT "ChartDashboard_version_check" CHECK ("version" >= 1),
    CONSTRAINT "ChartDashboard_title_check" CHECK (char_length("title") BETWEEN 1 AND 120),
    CONSTRAINT "ChartDashboard_description_check" CHECK ("description" IS NULL OR char_length("description") <= 500),
    CONSTRAINT "ChartDashboard_uid_check" CHECK ("uid" ~ '^[a-z0-9][a-z0-9-]{0,63}$'),
    CONSTRAINT "ChartDashboard_definition_check" CHECK (jsonb_typeof("definition") = 'object' AND octet_length("definition"::text) <= 131072)
);

-- CreateIndex
CREATE INDEX "ChartDashboard_operator_visibility_idx" ON "ChartDashboard"("operator", "visibility");

-- CreateIndex
CREATE INDEX "ChartDashboard_operator_ownerId_idx" ON "ChartDashboard"("operator", "ownerId");

-- CreateIndex
CREATE UNIQUE INDEX "ChartDashboard_operator_uid_key" ON "ChartDashboard"("operator", "uid");

-- AddForeignKey
ALTER TABLE "ChartDashboard" ADD CONSTRAINT "ChartDashboard_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
