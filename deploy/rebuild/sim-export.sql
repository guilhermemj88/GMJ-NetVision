-- Extrai, somente com SELECT, os dados da simulacao do ciclo de vida dos alarmes.
-- Uso: sudo -n -u postgres psql -d netvision -f deploy/rebuild/sim-export.sql
-- Saida: /tmp/sim/*.json  (nenhuma escrita, nenhuma migration)

\pset tuples_only on
\pset format unaligned
\pset pager off

\o /tmp/sim/alarms.json
SELECT COALESCE(json_agg(t),'[]') FROM (
  SELECT a.id, a."deviceId", a."interfaceId", a.type::text AS type, a.severity::text AS severity,
         a."startedAt", a."endedAt", a."metricKey", a."currentValue", a."thresholdValue", a.unit,
         a."ruleId", a.metadata, a.message
  FROM "Alarm" a
  WHERE a."endedAt" IS NULL AND a.type::text = 'OPTICAL_RX_DEGRADATION'
) t;

\o /tmp/sim/samples.json
SELECT COALESCE(json_agg(t),'[]') FROM (
  SELECT s."interfaceId", s.timestamp, s."rxPowerDbm", s."txPowerDbm", s."opticalLanes"
  FROM "InterfaceOpticalSample" s
  WHERE s.timestamp >= now() - interval '70 minutes'
    AND s."interfaceId" IN (
      SELECT a."interfaceId" FROM "Alarm" a
      WHERE a."endedAt" IS NULL AND a.type::text = 'OPTICAL_RX_DEGRADATION')
  ORDER BY s."interfaceId", s.timestamp
) t;

\o /tmp/sim/interfaces.json
SELECT COALESCE(json_agg(t),'[]') FROM (
  SELECT i.id, i."deviceId", i.name, i.alias, i.description, i."ifIndex",
         i."speedBps"::text AS "speedBps", i."adminStatus", i."operStatus"::text AS "operStatus",
         i."rxPowerDbm", i."txPowerDbm", i."opticalLanes", i."opticalLaneSource",
         i."opticalLanesUpdatedAt", i."opticalSource", i."opticalUpdatedAt",
         i."opticalThresholds", i."opticalThresholdSource", i."opticalThresholdsUpdatedAt",
         i.mtu, i.mac
  FROM "Interface" i
  WHERE i."deviceId" IN (
    SELECT DISTINCT a."deviceId" FROM "Alarm" a
    WHERE a."endedAt" IS NULL AND a.type::text = 'OPTICAL_RX_DEGRADATION')
) t;

\o /tmp/sim/rules.json
SELECT COALESCE(json_agg(t),'[]') FROM (
  SELECT r.id, r.name, r.type::text AS type, r.enabled, r.severity::text AS severity,
         r."mapLinkedOnly", r."mediaEnabled", r.scope, r.config, r."managedKey"
  FROM "AlarmRule" r WHERE r.enabled
) t;

\o /tmp/sim/linked.json
SELECT COALESCE(json_agg(t),'[]') FROM (
  SELECT DISTINCT l."sourceInterfaceId" AS id FROM "Link" l WHERE l."sourceInterfaceId" IS NOT NULL
  UNION
  SELECT DISTINCT l."targetInterfaceId" AS id FROM "Link" l WHERE l."targetInterfaceId" IS NOT NULL
) t;

\o /tmp/sim/devices.json
SELECT COALESCE(json_agg(t),'[]') FROM (SELECT d.id, d.name FROM "Device" d) t;

\o
