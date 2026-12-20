-- Coleta SNMP seletiva de tráfego por interface (migração aditiva):
-- configuração global por instalação + overrides de cadência por equipamento e por interface.
-- Nenhuma tabela existente é alterada; nenhum dado é copiado ou apagado.

-- CreateTable
CREATE TABLE "SnmpCollectionSetting" (
    "operator" TEXT NOT NULL,
    "defaultCadenceSeconds" INTEGER,
    "updatedById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SnmpCollectionSetting_pkey" PRIMARY KEY ("operator")
);

-- CreateTable
CREATE TABLE "SnmpCollectionDevicePolicy" (
    "deviceId" TEXT NOT NULL,
    "operator" TEXT NOT NULL,
    "cadenceSeconds" INTEGER NOT NULL,
    "note" TEXT,
    "updatedById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SnmpCollectionDevicePolicy_pkey" PRIMARY KEY ("deviceId")
);

-- CreateTable
CREATE TABLE "SnmpCollectionInterfacePolicy" (
    "interfaceId" TEXT NOT NULL,
    "operator" TEXT NOT NULL,
    "cadenceSeconds" INTEGER NOT NULL,
    "note" TEXT,
    "updatedById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SnmpCollectionInterfacePolicy_pkey" PRIMARY KEY ("interfaceId")
);

-- CreateIndex
CREATE INDEX "SnmpCollectionDevicePolicy_operator_idx" ON "SnmpCollectionDevicePolicy"("operator");

-- CreateIndex
CREATE INDEX "SnmpCollectionInterfacePolicy_operator_idx" ON "SnmpCollectionInterfacePolicy"("operator");

-- AddForeignKey
ALTER TABLE "SnmpCollectionDevicePolicy" ADD CONSTRAINT "SnmpCollectionDevicePolicy_deviceId_fkey" FOREIGN KEY ("deviceId") REFERENCES "Device"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SnmpCollectionInterfacePolicy" ADD CONSTRAINT "SnmpCollectionInterfacePolicy_interfaceId_fkey" FOREIGN KEY ("interfaceId") REFERENCES "Interface"("id") ON DELETE CASCADE ON UPDATE CASCADE;
