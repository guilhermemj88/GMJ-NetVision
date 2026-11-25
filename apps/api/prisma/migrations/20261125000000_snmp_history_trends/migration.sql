-- History + Trends do SNMP (aditivo: so cria tabelas; nenhuma linha existente e lida, movida ou apagada).
-- "InterfaceMetricHourly": agregado por (interface, hora UTC) com RX/TX min/avg/max e quantidade de amostras utilizaveis.
-- "InterfaceMetricRetentionDay": livro-razao por dia (linhas brutas agregadas x verificacao) que autoriza o descarte do bruto.

-- CreateTable
CREATE TABLE "InterfaceMetricHourly" (
    "interfaceId" TEXT NOT NULL,
    "bucketStart" TIMESTAMP(3) NOT NULL,
    "rawCount" INTEGER NOT NULL,
    "sampleCount" INTEGER NOT NULL,
    "rxBpsAvg" DOUBLE PRECISION,
    "rxBpsMin" DOUBLE PRECISION,
    "rxBpsMax" DOUBLE PRECISION,
    "txBpsAvg" DOUBLE PRECISION,
    "txBpsMin" DOUBLE PRECISION,
    "txBpsMax" DOUBLE PRECISION,
    "rxErrors" BIGINT NOT NULL DEFAULT 0,
    "txErrors" BIGINT NOT NULL DEFAULT 0,
    "rxDiscards" BIGINT NOT NULL DEFAULT 0,
    "txDiscards" BIGINT NOT NULL DEFAULT 0,
    "firstSampleAt" TIMESTAMP(3),
    "lastSampleAt" TIMESTAMP(3),
    "aggregatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "InterfaceMetricHourly_pkey" PRIMARY KEY ("interfaceId","bucketStart")
);

-- CreateTable
CREATE TABLE "InterfaceMetricRetentionDay" (
    "dayStart" TIMESTAMP(3) NOT NULL,
    "source" TEXT NOT NULL,
    "rawRows" BIGINT NOT NULL,
    "trendRows" INTEGER NOT NULL,
    "aggregatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "verifiedAt" TIMESTAMP(3),

    CONSTRAINT "InterfaceMetricRetentionDay_pkey" PRIMARY KEY ("dayStart")
);

-- CreateIndex
CREATE INDEX "InterfaceMetricHourly_bucketStart_idx" ON "InterfaceMetricHourly"("bucketStart");

-- AddForeignKey
ALTER TABLE "InterfaceMetricHourly" ADD CONSTRAINT "InterfaceMetricHourly_interfaceId_fkey" FOREIGN KEY ("interfaceId") REFERENCES "Interface"("id") ON DELETE CASCADE ON UPDATE CASCADE;
