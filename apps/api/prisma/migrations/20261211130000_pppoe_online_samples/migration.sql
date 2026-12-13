-- Serie temporal das contagens PPPoE online por BNG (baldes de 5 min).
-- NAO aplicar automaticamente: a escrita fica atras de PPPOE_HISTORY_ENABLED e a
-- leitura responde HISTORY_MIGRATION_PENDING enquanto a tabela nao existir.

CREATE TABLE "PppoeOnlineSample" (
  "id" BIGSERIAL NOT NULL,
  "deviceId" TEXT NOT NULL,
  "bucketStart" TIMESTAMP(3) NOT NULL,
  "onlineLast" INTEGER,
  "onlineMin" INTEGER,
  "onlineMax" INTEGER,
  "validSamples" INTEGER NOT NULL DEFAULT 0,
  "failedSamples" INTEGER NOT NULL DEFAULT 0,
  "source" TEXT,
  "updatedAt" TIMESTAMP(3) NOT NULL,

  CONSTRAINT "PppoeOnlineSample_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "PppoeOnlineSample_deviceId_bucketStart_key" ON "PppoeOnlineSample"("deviceId", "bucketStart");
CREATE INDEX "PppoeOnlineSample_bucketStart_idx" ON "PppoeOnlineSample"("bucketStart");

ALTER TABLE "PppoeOnlineSample"
  ADD CONSTRAINT "PppoeOnlineSample_deviceId_fkey" FOREIGN KEY ("deviceId") REFERENCES "Device"("id") ON DELETE CASCADE ON UPDATE CASCADE;
