-- Proveniencia de contadores + quarentena aditiva e auditoria da recuperacao historica.
ALTER TABLE "InterfaceMetricSample" ADD COLUMN "counterWidth" INTEGER;
ALTER TABLE "InterfaceMetricSample" ADD COLUMN "counterSource" TEXT;
ALTER TABLE "InterfaceMetricSample" ADD COLUMN "quarantinedAt" TIMESTAMP(3);
ALTER TABLE "InterfaceMetricSample" ADD COLUMN "quarantineReason" TEXT;

CREATE TABLE "InterfaceMetricHourlyBackup" (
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
    "rxErrors" BIGINT NOT NULL,
    "txErrors" BIGINT NOT NULL,
    "rxDiscards" BIGINT NOT NULL,
    "txDiscards" BIGINT NOT NULL,
    "firstSampleAt" TIMESTAMP(3),
    "lastSampleAt" TIMESTAMP(3),
    "aggregatedAt" TIMESTAMP(3) NOT NULL,
    "backedUpAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "reason" TEXT NOT NULL,

    CONSTRAINT "InterfaceMetricHourlyBackup_pkey" PRIMARY KEY ("interfaceId","bucketStart")
);

CREATE TABLE "SnmpRecoveryRun" (
    "id" TEXT NOT NULL,
    "mode" TEXT NOT NULL,
    "installation" TEXT NOT NULL,
    "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finishedAt" TIMESTAMP(3),
    "summary" JSONB,

    CONSTRAINT "SnmpRecoveryRun_pkey" PRIMARY KEY ("id")
);
