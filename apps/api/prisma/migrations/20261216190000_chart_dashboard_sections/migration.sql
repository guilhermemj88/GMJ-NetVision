-- Modulo GRAFICOS V2: persistencia por secoes para dashboards grandes.
-- Migration EXCLUSIVAMENTE ADITIVA: cria apenas a tabela "ChartDashboardSection" e seus indices.
-- Nao altera "ChartDashboard", nao remove colunas e nao toca dados existentes.
-- Dashboards V1 continuam validos na coluna "definition"; registros novos/atualizados passam a
-- gravar metadados em "ChartDashboard.definition" e os paineis em linhas desta tabela.
-- Nao aplicar em producao sem autorizacao. Rollback somente com backup e autorizacao especifica
-- (ver apps/api/prisma/rollback/20261216190000_chart_dashboard_sections.down.sql).

CREATE TABLE "ChartDashboardSection" (
    "id" TEXT NOT NULL,
    "dashboardId" TEXT NOT NULL,
    "sectionKey" TEXT NOT NULL,
    "position" INTEGER NOT NULL DEFAULT 0,
    "panelCount" INTEGER NOT NULL DEFAULT 0,
    "definition" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ChartDashboardSection_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "ChartDashboardSection_position_check" CHECK ("position" >= 0),
    CONSTRAINT "ChartDashboardSection_panelCount_check" CHECK ("panelCount" >= 0),
    -- Defesa em profundidade: cada secao e um objeto JSON de ate 64 KiB (o teto total de 1 MiB e validado na API).
    CONSTRAINT "ChartDashboardSection_definition_check" CHECK (jsonb_typeof("definition") = 'object' AND octet_length("definition"::text) <= 65536)
);

CREATE UNIQUE INDEX "ChartDashboardSection_dashboardId_sectionKey_key" ON "ChartDashboardSection"("dashboardId", "sectionKey");
CREATE INDEX "ChartDashboardSection_dashboardId_position_idx" ON "ChartDashboardSection"("dashboardId", "position");

ALTER TABLE "ChartDashboardSection" ADD CONSTRAINT "ChartDashboardSection_dashboardId_fkey"
    FOREIGN KEY ("dashboardId") REFERENCES "ChartDashboard"("id") ON DELETE CASCADE ON UPDATE CASCADE;
