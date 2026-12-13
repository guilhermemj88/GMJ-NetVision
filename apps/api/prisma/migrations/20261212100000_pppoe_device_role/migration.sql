-- Funcao PPPoE explicita por equipamento (CONCENTRATOR | OTHER) + historico.
-- NAO aplicar automaticamente. Sem esta tabela o resumo responde
-- reason=ROLE_SCHEMA_PENDING e todo equipamento fica UNKNOWN; com ela, a
-- classificacao so muda por confirmacao explicita e auditavel.

CREATE TABLE "PppoeDeviceRoleAssignment" (
  "id" TEXT NOT NULL,
  "deviceId" TEXT NOT NULL,
  "role" TEXT NOT NULL,
  "evidence" TEXT,
  "confirmedBy" TEXT NOT NULL,
  "confirmedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,

  CONSTRAINT "PppoeDeviceRoleAssignment_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "PppoeDeviceRoleAssignment_deviceId_key" ON "PppoeDeviceRoleAssignment"("deviceId");
CREATE INDEX "PppoeDeviceRoleAssignment_role_idx" ON "PppoeDeviceRoleAssignment"("role");

ALTER TABLE "PppoeDeviceRoleAssignment"
  ADD CONSTRAINT "PppoeDeviceRoleAssignment_deviceId_fkey"
  FOREIGN KEY ("deviceId") REFERENCES "Device"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "PppoeDeviceRoleEvent" (
  "id" BIGSERIAL NOT NULL,
  "deviceId" TEXT NOT NULL,
  "action" TEXT NOT NULL,
  "role" TEXT,
  "previousRole" TEXT,
  "evidence" TEXT,
  "actor" TEXT NOT NULL,
  "at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "PppoeDeviceRoleEvent_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "PppoeDeviceRoleEvent_deviceId_at_idx" ON "PppoeDeviceRoleEvent"("deviceId", "at");
