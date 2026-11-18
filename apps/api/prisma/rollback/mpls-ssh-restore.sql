-- A2 (auditoria independente): RESTAURACAO das linhas guardadas por
-- `mpls-ssh-quarantine.sql`, com a proveniencia original (`source=SSH`).
--
-- QUANDO RODAR
-- Depois de voltar ao build NOVO (que conhece `MplsSource.SSH`), com a API
-- parada ou antes de reabilitar a coleta MPLS. Idempotente: se a linha ja
-- existir, nada e sobrescrito (`ON CONFLICT DO NOTHING`).
--
-- ORDEM: pai antes dos filhos (MplsDeviceState, MplsVsi, MplsAc, MplsPw).

BEGIN;

INSERT INTO "MplsDeviceState"
SELECT (jsonb_populate_record(NULL::"MplsDeviceState", row_data)).*
  FROM "MplsSshQuarantine"
 WHERE table_name = 'MplsDeviceState' AND restored_at IS NULL
ON CONFLICT (id) DO NOTHING;

INSERT INTO "MplsVsi"
SELECT (jsonb_populate_record(NULL::"MplsVsi", row_data)).*
  FROM "MplsSshQuarantine"
 WHERE table_name = 'MplsVsi' AND restored_at IS NULL
ON CONFLICT (id) DO NOTHING;

INSERT INTO "MplsAc"
SELECT (jsonb_populate_record(NULL::"MplsAc", row_data)).*
  FROM "MplsSshQuarantine"
 WHERE table_name = 'MplsAc' AND restored_at IS NULL
ON CONFLICT (id) DO NOTHING;

INSERT INTO "MplsPw"
SELECT (jsonb_populate_record(NULL::"MplsPw", row_data)).*
  FROM "MplsSshQuarantine"
 WHERE table_name = 'MplsPw' AND restored_at IS NULL
ON CONFLICT (id) DO NOTHING;

UPDATE "MplsSshQuarantine"
   SET restored_at = now()
 WHERE restored_at IS NULL;

COMMIT;

-- Conferencia pos-restauracao: as contagens devem voltar ao que o snapshot diz.
SELECT 'pos-restauracao' AS momento,
       (SELECT count(*) FROM "MplsDeviceState" WHERE source::text = 'SSH') AS device_state,
       (SELECT count(*) FROM "MplsVsi" WHERE source::text = 'SSH') AS vsi,
       (SELECT count(*) FROM "MplsAc" WHERE source::text = 'SSH') AS ac,
       (SELECT count(*) FROM "MplsPw" WHERE source::text = 'SSH') AS pw,
       (SELECT count(*) FROM "MplsSshQuarantine" WHERE restored_at IS NOT NULL) AS restauradas;

SELECT table_name, rows, digest, taken_at FROM "MplsSshQuarantineSnapshot" ORDER BY table_name;
