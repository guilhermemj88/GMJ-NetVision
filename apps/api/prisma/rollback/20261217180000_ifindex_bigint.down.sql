-- Rollback SOMENTE com backup e autorização específica.
-- Recusa o rollback se existir qualquer ifIndex fora do intervalo INT4; nunca trunca valores.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM "Interface"
    WHERE "ifIndex" < -2147483648 OR "ifIndex" > 2147483647
  ) OR EXISTS (
    SELECT 1 FROM "MplsAc"
    WHERE "ifIndex" < -2147483648 OR "ifIndex" > 2147483647
  ) OR EXISTS (
    SELECT 1 FROM "MitigationTrafficObservation"
    WHERE "ifIndex" < -2147483648 OR "ifIndex" > 2147483647
  ) THEN
    RAISE EXCEPTION 'Rollback recusado: existem ifIndex fora do intervalo INT4; preserve BIGINT ou remova os valores com evidência.';
  END IF;
END $$;

ALTER TABLE "MitigationTrafficObservation" ALTER COLUMN "ifIndex" TYPE INTEGER USING "ifIndex"::integer;
ALTER TABLE "MplsAc" ALTER COLUMN "ifIndex" TYPE INTEGER USING "ifIndex"::integer;
ALTER TABLE "Interface" ALTER COLUMN "ifIndex" TYPE INTEGER USING "ifIndex"::integer;
