-- Interfaces virtuais (métricas calculadas): migração aditiva, separada do inventário físico e dos dashboards.
-- Nenhuma tabela existente é alterada; nenhum dado é copiado ou apagado.

-- CreateTable
CREATE TABLE "VirtualInterface" (
    "id" TEXT NOT NULL,
    "operator" TEXT NOT NULL,
    "uid" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "calculation" TEXT NOT NULL DEFAULT 'SUM_TRAFFIC',
    "cadenceMode" TEXT NOT NULL DEFAULT 'AUTO',
    "cadenceSeconds" INTEGER NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "archivedAt" TIMESTAMP(3),
    "version" INTEGER NOT NULL DEFAULT 1,
    "currentRevisionVersion" INTEGER NOT NULL DEFAULT 1,
    "membersKey" TEXT NOT NULL,
    "searchText" TEXT NOT NULL DEFAULT '',
    "createdById" TEXT,
    "lastAttemptAt" TIMESTAMP(3),
    "lastSuccessAt" TIMESTAMP(3),
    "lastComputedBucketStart" TIMESTAMP(3),
    "lastCompleteBucketStart" TIMESTAMP(3),
    "lastStatus" TEXT NOT NULL DEFAULT 'PENDING',
    "lastErrorCode" TEXT,
    "lastQuality" JSONB,
    "backfillStatus" TEXT NOT NULL DEFAULT 'IDLE',
    "backfillFrom" TIMESTAMP(3),
    "backfillTo" TIMESTAMP(3),
    "backfillProcessed" INTEGER NOT NULL DEFAULT 0,
    "backfillInserted" INTEGER NOT NULL DEFAULT 0,
    "backfillSkipped" INTEGER NOT NULL DEFAULT 0,
    "backfillMessage" TEXT,
    "backfillStartedAt" TIMESTAMP(3),
    "backfillFinishedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "VirtualInterface_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "VirtualInterfaceRevision" (
    "id" TEXT NOT NULL,
    "virtualInterfaceId" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "effectiveFrom" TIMESTAMP(3) NOT NULL,
    "members" JSONB NOT NULL,
    "alignmentMode" TEXT NOT NULL DEFAULT 'HOLD_WITHIN_CADENCE',
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "VirtualInterfaceRevision_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "VirtualInterfaceSample" (
    "virtualInterfaceId" TEXT NOT NULL,
    "timestamp" TIMESTAMP(3) NOT NULL,
    "revisionVersion" INTEGER NOT NULL,
    "rxBps" DOUBLE PRECISION NOT NULL,
    "txBps" DOUBLE PRECISION NOT NULL,
    "memberCount" INTEGER NOT NULL,
    "membersPresent" INTEGER NOT NULL,
    "alignedMembers" INTEGER NOT NULL DEFAULT 0,
    "quality" TEXT NOT NULL DEFAULT 'COMPLETE',
    "source" TEXT NOT NULL DEFAULT 'SCHEDULER',
    "computedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "VirtualInterfaceSample_pkey" PRIMARY KEY ("virtualInterfaceId", "timestamp")
);

-- CreateTable
CREATE TABLE "VirtualInterfaceHourly" (
    "virtualInterfaceId" TEXT NOT NULL,
    "bucketStart" TIMESTAMP(3) NOT NULL,
    "sampleCount" INTEGER NOT NULL,
    "rxBpsAvg" DOUBLE PRECISION,
    "rxBpsMin" DOUBLE PRECISION,
    "rxBpsMax" DOUBLE PRECISION,
    "txBpsAvg" DOUBLE PRECISION,
    "txBpsMin" DOUBLE PRECISION,
    "txBpsMax" DOUBLE PRECISION,
    "quality" TEXT NOT NULL DEFAULT 'COMPLETE',
    "source" TEXT NOT NULL DEFAULT 'SCHEDULER',
    "firstSampleAt" TIMESTAMP(3),
    "lastSampleAt" TIMESTAMP(3),
    "aggregatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "VirtualInterfaceHourly_pkey" PRIMARY KEY ("virtualInterfaceId", "bucketStart")
);

-- CreateTable
CREATE TABLE "VirtualInterfaceBackfillJob" (
    "id" TEXT NOT NULL,
    "virtualInterfaceId" TEXT NOT NULL,
    "mode" TEXT NOT NULL,
    "fromAt" TIMESTAMP(3) NOT NULL,
    "toAt" TIMESTAMP(3) NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "processedBuckets" INTEGER NOT NULL DEFAULT 0,
    "insertedBuckets" INTEGER NOT NULL DEFAULT 0,
    "skippedBuckets" INTEGER NOT NULL DEFAULT 0,
    "message" TEXT,
    "createdById" TEXT,
    "startedAt" TIMESTAMP(3),
    "finishedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "VirtualInterfaceBackfillJob_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "VirtualInterface_operator_uid_key" ON "VirtualInterface"("operator", "uid");
CREATE INDEX "VirtualInterface_operator_archivedAt_enabled_idx" ON "VirtualInterface"("operator", "archivedAt", "enabled");
CREATE INDEX "VirtualInterface_operator_membersKey_idx" ON "VirtualInterface"("operator", "membersKey");
CREATE INDEX "VirtualInterface_operator_name_idx" ON "VirtualInterface"("operator", "name");

-- CreateIndex
CREATE UNIQUE INDEX "VirtualInterfaceRevision_virtualInterfaceId_version_key" ON "VirtualInterfaceRevision"("virtualInterfaceId", "version");
CREATE INDEX "VirtualInterfaceRevision_virtualInterfaceId_effectiveFrom_idx" ON "VirtualInterfaceRevision"("virtualInterfaceId", "effectiveFrom");

-- CreateIndex
CREATE INDEX "VirtualInterfaceSample_timestamp_idx" ON "VirtualInterfaceSample"("timestamp");

-- CreateIndex
CREATE INDEX "VirtualInterfaceHourly_bucketStart_idx" ON "VirtualInterfaceHourly"("bucketStart");

-- CreateIndex
CREATE INDEX "VirtualInterfaceBackfillJob_virtualInterfaceId_createdAt_idx" ON "VirtualInterfaceBackfillJob"("virtualInterfaceId", "createdAt");

-- AddForeignKey
ALTER TABLE "VirtualInterfaceRevision" ADD CONSTRAINT "VirtualInterfaceRevision_virtualInterfaceId_fkey" FOREIGN KEY ("virtualInterfaceId") REFERENCES "VirtualInterface"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "VirtualInterfaceSample" ADD CONSTRAINT "VirtualInterfaceSample_virtualInterfaceId_fkey" FOREIGN KEY ("virtualInterfaceId") REFERENCES "VirtualInterface"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "VirtualInterfaceHourly" ADD CONSTRAINT "VirtualInterfaceHourly_virtualInterfaceId_fkey" FOREIGN KEY ("virtualInterfaceId") REFERENCES "VirtualInterface"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "VirtualInterfaceBackfillJob" ADD CONSTRAINT "VirtualInterfaceBackfillJob_virtualInterfaceId_fkey" FOREIGN KEY ("virtualInterfaceId") REFERENCES "VirtualInterface"("id") ON DELETE CASCADE ON UPDATE CASCADE;
