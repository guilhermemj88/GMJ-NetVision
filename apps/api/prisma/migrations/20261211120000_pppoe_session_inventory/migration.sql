-- Inventario de sessoes PPPoE (leitura somente pelas ferramentas get_pppoe_summary /
-- search_pppoe_sessions). NAO aplicar automaticamente: o coletor que popula a tabela
-- ainda nao existe e a leitura fica atras de PPPOE_SESSION_INVENTORY_ENABLED.

CREATE TABLE "PppoeSession" (
  "id" TEXT NOT NULL,
  "deviceId" TEXT NOT NULL,
  "sessionHandle" TEXT NOT NULL,
  "clientType" TEXT,
  "state" TEXT,
  "subscriberId" TEXT,
  "ipAddress" TEXT,
  "macAddress" TEXT,
  "upSince" TIMESTAMP(3),
  "firstSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "lastSeenAt" TIMESTAMP(3) NOT NULL,
  "collectedAt" TIMESTAMP(3) NOT NULL,

  CONSTRAINT "PppoeSession_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "PppoeSession_deviceId_sessionHandle_key" ON "PppoeSession"("deviceId", "sessionHandle");
CREATE INDEX "PppoeSession_deviceId_lastSeenAt_idx" ON "PppoeSession"("deviceId", "lastSeenAt");
CREATE INDEX "PppoeSession_state_idx" ON "PppoeSession"("state");
CREATE INDEX "PppoeSession_ipAddress_idx" ON "PppoeSession"("ipAddress");
CREATE INDEX "PppoeSession_subscriberId_idx" ON "PppoeSession"("subscriberId");

ALTER TABLE "PppoeSession"
  ADD CONSTRAINT "PppoeSession_deviceId_fkey" FOREIGN KEY ("deviceId") REFERENCES "Device"("id") ON DELETE CASCADE ON UPDATE CASCADE;
