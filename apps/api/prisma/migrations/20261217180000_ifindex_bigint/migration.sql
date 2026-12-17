-- Compatibilidade de ifIndex SNMP: alguns equipamentos retornam valores unsigned de 32 bits
-- (ex.: Huawei MA5800-X15, ifIndex 4194312192 / 4194340608) que excedem INT4.
-- Preserva todos os valores existentes, inclusive os ifIndex sintéticos negativos usados na
-- reconciliação de inventário; nenhum valor é truncado ou convertido por módulo.
-- Impacto: Interface e MplsAc são pequenas; MitigationTrafficObservation (~7M linhas) é
-- reescrita e fica com ACCESS EXCLUSIVE durante a alteração — requer janela e backup aprovados.

ALTER TABLE "Interface" ALTER COLUMN "ifIndex" TYPE BIGINT USING "ifIndex"::bigint;
ALTER TABLE "MplsAc" ALTER COLUMN "ifIndex" TYPE BIGINT USING "ifIndex"::bigint;
ALTER TABLE "MitigationTrafficObservation" ALTER COLUMN "ifIndex" TYPE BIGINT USING "ifIndex"::bigint;
