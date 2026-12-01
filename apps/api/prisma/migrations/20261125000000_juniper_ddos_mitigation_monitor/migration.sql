-- AlterEnum
ALTER TYPE "AlarmType" ADD VALUE 'JUNIPER_DDOS_MITIGATION';

-- CreateTable
CREATE TABLE "JuniperDdosMitigationState" (
    "cliente" TEXT NOT NULL,
    "interfaces" TEXT[],
    "modo" TEXT NOT NULL,
    "situacao" TEXT NOT NULL,
    "state" TEXT NOT NULL,
    "present" BOOLEAN NOT NULL DEFAULT true,
    "firstSeenAt" TIMESTAMP(3) NOT NULL,
    "lastSeenAt" TIMESTAMP(3) NOT NULL,
    "lastChangedAt" TIMESTAMP(3) NOT NULL,
    "alarmId" TEXT,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "JuniperDdosMitigationState_pkey" PRIMARY KEY ("cliente")
);

-- CreateTable
CREATE TABLE "JuniperDdosMitigationEvent" (
    "id" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "cliente" TEXT NOT NULL,
    "interfaces" TEXT[],
    "fromSituacao" TEXT,
    "toSituacao" TEXT,
    "reason" TEXT,
    "observedAt" TIMESTAMP(3) NOT NULL,
    "previousObservedAt" TIMESTAMP(3),
    "snmpInterfaceId" TEXT,
    "snmpInterfaceName" TEXT,
    "rxBps" DOUBLE PRECISION,
    "txBps" DOUBLE PRECISION,
    "sampleAt" TIMESTAMP(3),
    "alarmId" TEXT,
    "alertStatus" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "JuniperDdosMitigationEvent_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "JuniperDdosMitigationEvent_observedAt_idx" ON "JuniperDdosMitigationEvent"("observedAt");

-- CreateIndex
CREATE INDEX "JuniperDdosMitigationEvent_cliente_observedAt_idx" ON "JuniperDdosMitigationEvent"("cliente", "observedAt");
