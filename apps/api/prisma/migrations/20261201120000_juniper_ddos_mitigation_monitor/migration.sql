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
    "startKnown" BOOLEAN NOT NULL DEFAULT false,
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
    "modo" TEXT,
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
    "detail" TEXT,
    "actor" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "JuniperDdosMitigationEvent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "JuniperDdosNotification" (
    "id" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "cliente" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "alarm" JSONB NOT NULL,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "nextAttemptAt" TIMESTAMP(3) NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "lastAttemptAt" TIMESTAMP(3),
    "sentAt" TIMESTAMP(3),
    "httpStatus" INTEGER,
    "error" TEXT,
    "resentBy" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "JuniperDdosNotification_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "JuniperDdosMonitorControl" (
    "id" TEXT NOT NULL,
    "monitorEnabled" BOOLEAN NOT NULL DEFAULT false,
    "mediaEnabled" BOOLEAN NOT NULL DEFAULT false,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "updatedBy" TEXT NOT NULL,

    CONSTRAINT "JuniperDdosMonitorControl_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "JuniperDdosNotification_eventId_key" ON "JuniperDdosNotification"("eventId");

-- CreateIndex
CREATE INDEX "JuniperDdosNotification_status_nextAttemptAt_idx" ON "JuniperDdosNotification"("status", "nextAttemptAt");

-- CreateIndex
CREATE INDEX "JuniperDdosNotification_cliente_createdAt_idx" ON "JuniperDdosNotification"("cliente", "createdAt");

-- CreateIndex
CREATE INDEX "JuniperDdosMitigationEvent_observedAt_idx" ON "JuniperDdosMitigationEvent"("observedAt");

-- CreateIndex
CREATE INDEX "JuniperDdosMitigationEvent_cliente_observedAt_idx" ON "JuniperDdosMitigationEvent"("cliente", "observedAt");
