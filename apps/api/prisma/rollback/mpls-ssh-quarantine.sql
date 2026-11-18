-- A2 (auditoria independente): QUARENTENA das linhas cuja origem e `MplsSource.SSH`.
--
-- POR QUE ISSO EXISTE
-- O enum `MplsSource` ganhou o valor `SSH` na migration
-- 20261118150000_mpls_ssh_ldp_discovery. Um cliente Prisma gerado pelo schema
-- ANTERIOR (3ed18fe) nao conhece esse valor e FALHA a leitura:
--     Value 'SSH' not found in enum 'MplsSource'
-- Ou seja: voltar o codigo da API sem tratar os dados derruba as consultas de
-- MPLS (todas as quatro: estado, VSI, AC e PW).
--
-- O QUE ESTE SCRIPT FAZ
-- Guarda a linha inteira em JSON (proveniencia preservada) e a retira das
-- tabelas vivas. NADA e convertido de SSH para SNMP: ao voltar a versao nova,
-- `mpls-ssh-restore.sql` devolve exatamente as mesmas linhas, com `source=SSH`.
--
-- QUANDO RODAR
-- Somente com a API PARADA, imediatamente antes de subir um build ANTERIOR ao
-- release MPLS/VPWS. Nunca com a versao nova em execucao (ela gravaria de novo).
--
-- VERIFICACAO: o script imprime a contagem e o digest por tabela, antes e depois.

BEGIN;

-- 1) Tabela de quarentena (operacional, fora do schema Prisma).
CREATE TABLE IF NOT EXISTS "MplsSshQuarantine" (
  table_name     text        NOT NULL,
  id             text        NOT NULL,
  row_data       jsonb       NOT NULL,
  quarantined_at timestamptz NOT NULL DEFAULT now(),
  reason         text        NOT NULL,
  restored_at    timestamptz,
  PRIMARY KEY (table_name, id)
);

-- 2) Snapshot verificavel do que havia com source=SSH (antes de qualquer DELETE).
CREATE TABLE IF NOT EXISTS "MplsSshQuarantineSnapshot" (
  taken_at   timestamptz NOT NULL DEFAULT now(),
  table_name text        NOT NULL,
  rows       bigint      NOT NULL,
  digest     text        NOT NULL
);

INSERT INTO "MplsSshQuarantineSnapshot" (table_name, rows, digest)
SELECT 'MplsDeviceState', count(*), coalesce(md5(string_agg(t::text, '|' ORDER BY t.id)), 'vazio')
  FROM "MplsDeviceState" t WHERE t.source::text = 'SSH'
UNION ALL
SELECT 'MplsVsi', count(*), coalesce(md5(string_agg(t::text, '|' ORDER BY t.id)), 'vazio')
  FROM "MplsVsi" t WHERE t.source::text = 'SSH'
UNION ALL
SELECT 'MplsAc', count(*), coalesce(md5(string_agg(t::text, '|' ORDER BY t.id)), 'vazio')
  FROM "MplsAc" t WHERE t.source::text = 'SSH'
UNION ALL
SELECT 'MplsPw', count(*), coalesce(md5(string_agg(t::text, '|' ORDER BY t.id)), 'vazio')
  FROM "MplsPw" t WHERE t.source::text = 'SSH';

-- 3) Copia integral (jsonb) para a quarentena.
INSERT INTO "MplsSshQuarantine" (table_name, id, row_data, reason)
SELECT 'MplsDeviceState', t.id, to_jsonb(t), 'A2 rollback: MplsSource.SSH invisivel ao cliente antigo'
  FROM "MplsDeviceState" t WHERE t.source::text = 'SSH'
UNION ALL
SELECT 'MplsVsi', t.id, to_jsonb(t), 'A2 rollback: MplsSource.SSH invisivel ao cliente antigo'
  FROM "MplsVsi" t WHERE t.source::text = 'SSH'
UNION ALL
SELECT 'MplsAc', t.id, to_jsonb(t), 'A2 rollback: MplsSource.SSH invisivel ao cliente antigo'
  FROM "MplsAc" t WHERE t.source::text = 'SSH'
UNION ALL
SELECT 'MplsPw', t.id, to_jsonb(t), 'A2 rollback: MplsSource.SSH invisivel ao cliente antigo'
  FROM "MplsPw" t WHERE t.source::text = 'SSH'
ON CONFLICT (table_name, id) DO UPDATE
  SET row_data = EXCLUDED.row_data,
      quarantined_at = now(),
      reason = EXCLUDED.reason,
      restored_at = NULL;

-- 4) Remove das tabelas vivas (filhos primeiro, depois o pai).
DELETE FROM "MplsPw" WHERE source::text = 'SSH';
DELETE FROM "MplsAc" WHERE source::text = 'SSH';
DELETE FROM "MplsVsi" WHERE source::text = 'SSH';
DELETE FROM "MplsDeviceState" WHERE source::text = 'SSH';

COMMIT;

-- 5) Conferencia pos-quarentena: deve retornar 0 nas quatro tabelas.
SELECT 'pos-quarentena' AS momento,
       (SELECT count(*) FROM "MplsDeviceState" WHERE source::text = 'SSH') AS device_state,
       (SELECT count(*) FROM "MplsVsi" WHERE source::text = 'SSH') AS vsi,
       (SELECT count(*) FROM "MplsAc" WHERE source::text = 'SSH') AS ac,
       (SELECT count(*) FROM "MplsPw" WHERE source::text = 'SSH') AS pw,
       (SELECT count(*) FROM "MplsSshQuarantine" WHERE restored_at IS NULL) AS em_quarentena;
