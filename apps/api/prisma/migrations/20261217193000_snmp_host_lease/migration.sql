-- Lease PostgreSQL por host para o coletor SNMP paralelo (feature flag SNMP_POLL_PARALLEL_ENABLED=false).
-- Aditiva e independente do schema de inventario; necessaria somente antes de ativar o piloto paralelo.
CREATE TABLE "SnmpHostLease" (
    "hostId" TEXT NOT NULL,
    "ownerId" TEXT NOT NULL,
    "acquiredAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SnmpHostLease_pkey" PRIMARY KEY ("hostId")
);

CREATE INDEX "SnmpHostLease_expiresAt_idx" ON "SnmpHostLease"("expiresAt");
