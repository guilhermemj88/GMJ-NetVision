-- Provisiona as regras de alarme recomendadas do GMJ-NetVision.
--
-- Fonte de verdade: as 3 regras habilitadas na instalacao IMPLANTAR
-- (INTERFACE_CRC, INTERFACE_DISCARDS, OPTICAL_RX_DEGRADATION).
--
-- IDEMPOTENCIA POR TIPO, nao por managedKey.
-- Motivo: instalacoes existentes ja tem essas regras criadas manualmente, com
-- managedKey nulo. Uma idempotencia so por managedKey criaria uma segunda regra
-- do mesmo tipo -- e as duas passariam a avaliar a mesma interface, duplicando
-- alarmes. Por isso cada INSERT so acontece se NAO existir regra do mesmo tipo.
--
-- Nao altera nem desabilita regra existente. Nao toca em dados de alarme.

BEGIN;

-- CRC/FCS em interfaces de 40G e 100G ligadas a enlace de mapa.
INSERT INTO "AlarmRule"
  (id, name, type, enabled, severity, "mapLinkedOnly", "mediaEnabled", scope, config, "managedKey", "updatedAt")
SELECT
  'rule_' || replace(gen_random_uuid()::text, '-', ''),
  'CRC/FCS (recomendado)',
  'INTERFACE_CRC'::"AlarmType",
  true,
  'WARNING'::"AlarmSeverity",
  true,
  true,
  '{"speedsBps": [40000000000, 100000000000]}'::jsonb,
  '{"triggerSamples": 3, "recoverySamples": 3, "thresholdPerMinute": 10, "recoveryThresholdPerMinute": 2}'::jsonb,
  'gmj-recommended:INTERFACE_CRC',
  CURRENT_TIMESTAMP
WHERE NOT EXISTS (SELECT 1 FROM "AlarmRule" WHERE type = 'INTERFACE_CRC')
ON CONFLICT ("managedKey") DO NOTHING;

-- Descartes em interfaces de 40G e 100G ligadas a enlace de mapa.
INSERT INTO "AlarmRule"
  (id, name, type, enabled, severity, "mapLinkedOnly", "mediaEnabled", scope, config, "managedKey", "updatedAt")
SELECT
  'rule_' || replace(gen_random_uuid()::text, '-', ''),
  'Discards (recomendado)',
  'INTERFACE_DISCARDS'::"AlarmType",
  true,
  'WARNING'::"AlarmSeverity",
  true,
  true,
  '{"speedsBps": [40000000000, 100000000000]}'::jsonb,
  '{"direction": "BOTH", "triggerSamples": 3, "recoverySamples": 3, "thresholdPerMinute": 20, "recoveryThresholdPerMinute": 5}'::jsonb,
  'gmj-recommended:INTERFACE_DISCARDS',
  CURRENT_TIMESTAMP
WHERE NOT EXISTS (SELECT 1 FROM "AlarmRule" WHERE type = 'INTERFACE_DISCARDS')
ON CONFLICT ("managedKey") DO NOTHING;

-- Degradacao de RX optico, com escada WARNING/MAJOR/CRITICAL.
INSERT INTO "AlarmRule"
  (id, name, type, enabled, severity, "mapLinkedOnly", "mediaEnabled", scope, config, "managedKey", "updatedAt")
SELECT
  'rule_' || replace(gen_random_uuid()::text, '-', ''),
  'Degradacao optica (recomendado)',
  'OPTICAL_RX_DEGRADATION'::"AlarmType",
  true,
  'WARNING'::"AlarmSeverity",
  true,
  true,
  '{"speedsBps": [40000000000, 100000000000]}'::jsonb,
  '{"trendDropDb": 3, "recoverySamples": 3, "warningMarginDb": 3, "trendMajorDropDb": 5, "criticalAtLowAlarm": true, "trendWindowMinutes": 30, "majorTriggerSamples": 2, "manualRxLowAlarmDbm": null, "manualRxHighAlarmDbm": null, "majorProximityPercent": 95, "warningTriggerSamples": 3, "criticalTriggerSamples": 1, "warningProximityPercent": 90, "recoveryProximityPercent": 85}'::jsonb,
  'gmj-recommended:OPTICAL_RX_DEGRADATION',
  CURRENT_TIMESTAMP
WHERE NOT EXISTS (SELECT 1 FROM "AlarmRule" WHERE type = 'OPTICAL_RX_DEGRADATION')
ON CONFLICT ("managedKey") DO NOTHING;

COMMIT;
