#!/bin/bash
# Roda DENTRO do PostgreSQL de laboratorio (sem rede). Testa a migration 20261213120000_chart_dashboards:
# aplicacao sobre todas as migrations anteriores, estrutura, restricoes, FK SET NULL, concorrencia de versao,
# rollback (schema identico ao anterior), reaplicacao e paridade com o schema Prisma.
set -u
NEW=20261213120000_chart_dashboards
DB=netvision
PSQL="psql -X -q -v ON_ERROR_STOP=1 -U postgres -d $DB"
OUT=/lab/out
mkdir -p $OUT
PASS=0; FAIL=0
ok()   { echo "PASS  $1"; PASS=$((PASS+1)); }
bad()  { echo "FAIL  $1"; FAIL=$((FAIL+1)); }
check(){ if [ "$2" = "$3" ]; then ok "$1"; else bad "$1 (esperado=[$3] obtido=[$2])"; fi; }
q()    { psql -X -At -U postgres -d $DB -c "$1" 2>&1; }
others() { pg_dump -U postgres -d $DB --schema-only --no-owner --no-privileges -T 'public."ChartDashboard"' | grep -v '^--' | grep -Ev '^\\(un)?restrict ' | sed '/^$/d' | awk '/"ChartDashboardVisibility" AS ENUM/{skip=1} skip&&/\);/{skip=0; next} !skip'; }
dump() { pg_dump -U postgres -d $DB --schema-only --no-owner --no-privileges | grep -v '^--' | grep -Ev '^\\(un)?restrict ' | grep -v '^SET ' | grep -v '^SELECT pg_catalog' | sed '/^$/d' > "$1"; }

# Tabela de controle do Prisma (DDL oficial), para o rollback poder limpar o registro.
$PSQL <<'SQL'
CREATE TABLE "_prisma_migrations" ("id" VARCHAR(36) PRIMARY KEY NOT NULL, "checksum" VARCHAR(64) NOT NULL, "finished_at" TIMESTAMPTZ,
  "migration_name" VARCHAR(255) NOT NULL, "logs" TEXT, "rolled_back_at" TIMESTAMPTZ, "started_at" TIMESTAMPTZ NOT NULL DEFAULT now(),
  "applied_steps_count" INTEGER NOT NULL DEFAULT 0);
SQL

apply() { # $1 = nome da migration
  $PSQL -f "/lab/migrations/$1/migration.sql" > "$OUT/apply-$1.log" 2>&1 || { echo "ERRO ao aplicar $1"; tail -5 "$OUT/apply-$1.log"; return 1; }
  q "INSERT INTO \"_prisma_migrations\" (id, checksum, migration_name, finished_at, applied_steps_count) VALUES (md5(random()::text), md5('$1'), '$1', now(), 1)" >/dev/null
}

echo "== 1. migrations anteriores (em ordem)"
N=0
for d in $(ls /lab/migrations | grep -v migration_lock | sort); do
  [ "$d" = "$NEW" ] && continue
  apply "$d" || exit 2
  N=$((N+1))
done
check "migrations anteriores aplicadas" "$N" "$(ls /lab/migrations | grep -v migration_lock | grep -v $NEW | wc -l)"
q "INSERT INTO \"User\" (id, username, email, \"passwordHash\", name, role, \"updatedAt\") VALUES ('u1','ana','ana@lab','x','Ana','OPERATOR',now()),('u2','bia','bia@lab','x','Bia','VIEWER',now())" >/dev/null
dump $OUT/schema-antes.sql
others > $OUT/outras-antes.sql
TABLES_BEFORE=$(q "select count(*) from pg_tables where schemaname='public'")

echo "== 2. aplica a nova migration"
apply $NEW || exit 3
check "tabela criada" "$(q "select count(*) from pg_tables where tablename='ChartDashboard'")" "1"
check "apenas 1 tabela nova" "$(q "select count(*) from pg_tables where schemaname='public'")" "$((TABLES_BEFORE+1))"
check "enum de visibilidade" "$(q "select string_agg(enumlabel, ',' order by enumsortorder) from pg_enum e join pg_type t on t.oid=e.enumtypid where typname='ChartDashboardVisibility'")" "PRIVATE,SHARED"
check "indices (pk + unico + 2)" "$(q "select string_agg(indexname, ',' order by indexname) from pg_indexes where tablename='ChartDashboard'")" "ChartDashboard_operator_ownerId_idx,ChartDashboard_operator_uid_key,ChartDashboard_operator_visibility_idx,ChartDashboard_pkey"
check "FK owner ON DELETE SET NULL" "$(q "select confdeltype from pg_constraint where conname='ChartDashboard_ownerId_fkey'")" "n"
check "CHECKs" "$(q "select count(*) from pg_constraint where conrelid='\"ChartDashboard\"'::regclass and contype='c'")" "5"
others > $OUT/outras-depois.sql
check "nenhuma outra tabela/tipo mudou" "$(diff $OUT/outras-antes.sql $OUT/outras-depois.sql | wc -l)" "0"

echo "== 3. restricoes"
DEF='{"schemaVersion":1,"uid":"a","title":"A","time":{"from":"now-6h","to":"now"},"refresh":"1m","variables":[],"panels":[]}'
ins() { q "INSERT INTO \"ChartDashboard\" (id, operator, uid, title, visibility, \"ownerId\", definition, version, \"updatedAt\") VALUES ($1)"; }
check "insercao valida" "$(ins "'d1','IMPLANTAR','uplinks-1','Uplinks','SHARED','u1','$DEF',1,now()")" "INSERT 0 1"
check "insercao privada" "$(ins "'d2','IMPLANTAR','privado-1','Meu','PRIVATE','u2','$DEF',1,now()")" "INSERT 0 1"
check "mesmo uid em outra operadora" "$(ins "'d3','VNT','uplinks-1','Uplinks','SHARED','u1','$DEF',1,now()")" "INSERT 0 1"
ins "'d4','IMPLANTAR','uplinks-1','Dup','PRIVATE','u1','$DEF',1,now()" | grep -q 'ChartDashboard_operator_uid_key' && ok "uid duplicado na operadora recusado" || bad "uid duplicado aceito"
ins "'d5','IMPLANTAR','x1','X','PRIVATE','u1','$DEF',0,now()" | grep -q 'version_check' && ok "versao 0 recusada" || bad "versao 0 aceita"
ins "'d6','IMPLANTAR','X; DROP','X','PRIVATE','u1','$DEF',1,now()" | grep -q 'uid_check' && ok "uid invalido recusado" || bad "uid invalido aceito"
ins "'d7','IMPLANTAR','x2','','PRIVATE','u1','$DEF',1,now()" | grep -q 'title_check' && ok "titulo vazio recusado" || bad "titulo vazio aceito"
ins "'d8','IMPLANTAR','x3','X','PRIVATE','u1','[1,2]',1,now()" | grep -q 'definition_check' && ok "definicao nao-objeto recusada" || bad "definicao array aceita"
ins "'d9','IMPLANTAR','x4','X','PUBLIC','u1','$DEF',1,now()" | grep -qi 'invalid input value for enum' && ok "visibilidade fora do enum recusada" || bad "visibilidade invalida aceita"
ins "'d10','IMPLANTAR','x5','X','PRIVATE','u1',jsonb_build_object('p', repeat('x', 140000)),1,now()" | grep -q 'definition_check' && ok "definicao > 128 KiB recusada" || bad "definicao grande aceita"
ins "'d11','IMPLANTAR','x6','X','PRIVATE','nao-existe','$DEF',1,now()" | grep -q 'ownerId_fkey' && ok "dono inexistente recusado" || bad "dono inexistente aceito"

echo "== 4. concorrencia otimista (2 sessoes, mesma versao)"
( psql -X -At -U postgres -d $DB -c "BEGIN; UPDATE \"ChartDashboard\" SET title='Sessao A', version=version+1 WHERE id='d1' AND operator='IMPLANTAR' AND version=1; SELECT pg_sleep(2); COMMIT;" > $OUT/sessao-a.txt 2>&1 ) &
sleep 0.7
B=$(psql -X -At -U postgres -d $DB -c "UPDATE \"ChartDashboard\" SET title='Sessao B', version=version+1 WHERE id='d1' AND operator='IMPLANTAR' AND version=1" 2>&1)
wait
check "sessao A gravou" "$(grep -c 'UPDATE 1' $OUT/sessao-a.txt)" "1"
check "sessao B (bloqueada, reavaliada) nao gravou" "$B" "UPDATE 0"
check "estado final = sessao A, versao 2" "$(q "select title||'/'||version from \"ChartDashboard\" where id='d1'")" "Sessao A/2"
check "isolamento: update com operadora errada nao toca" "$(q "UPDATE \"ChartDashboard\" SET title='x' WHERE id='d1' AND operator='VNT' AND version=2")" "UPDATE 0"
check "delete com versao antiga nao apaga" "$(q "DELETE FROM \"ChartDashboard\" WHERE id='d1' AND operator='IMPLANTAR' AND version=1")" "DELETE 0"

echo "== 5. FK SET NULL ao remover o usuario"
q "DELETE FROM \"Session\" WHERE \"userId\"='u2'" >/dev/null
check "usuario removido" "$(q "DELETE FROM \"User\" WHERE id='u2'")" "DELETE 1"
check "dashboard ficou orfao (nao apagado)" "$(q "select coalesce(\"ownerId\",'NULL') from \"ChartDashboard\" where id='d2'")" "NULL"

echo "== 6. paridade com o schema Prisma (banco de referencia gerado pelo prisma migrate diff)"
psql -X -q -U postgres -c "CREATE DATABASE prismaref" >/dev/null
psql -X -q -v ON_ERROR_STOP=1 -U postgres -d prismaref -f /lab/prisma-from-empty.sql > $OUT/prismaref.log 2>&1 && ok "schema Prisma completo aplicado na referencia" || bad "schema Prisma de referencia falhou"
cols() { psql -X -At -U postgres -d "$1" -c "select column_name||':'||data_type||':'||is_nullable||':'||coalesce(column_default,'') from information_schema.columns where table_name='ChartDashboard' order by column_name"; }
idx()  { psql -X -At -U postgres -d "$1" -c "select indexdef from pg_indexes where tablename='ChartDashboard' order by indexname"; }
fk()   { psql -X -At -U postgres -d "$1" -c "select pg_get_constraintdef(oid) from pg_constraint where conrelid='\"ChartDashboard\"'::regclass and contype in ('f','p','u') order by conname"; }
check "colunas iguais ao Prisma" "$(diff <(cols $DB) <(cols prismaref) | wc -l)" "0"
check "indices iguais ao Prisma" "$(diff <(idx $DB) <(idx prismaref) | wc -l)" "0"
check "FK/PK iguais ao Prisma" "$(diff <(fk $DB) <(fk prismaref) | wc -l)" "0"
psql -X -q -U postgres -c "DROP DATABASE prismaref" >/dev/null

echo "== 7. rollback"
$PSQL -f /lab/rollback.sql > $OUT/rollback.log 2>&1 && ok "rollback executado" || bad "rollback falhou"
dump $OUT/schema-rollback.sql
check "schema identico ao anterior a migration" "$(diff $OUT/schema-antes.sql $OUT/schema-rollback.sql | wc -l)" "0"
check "registro da migration removido" "$(q "select count(*) from \"_prisma_migrations\" where migration_name='$NEW'")" "0"
check "dados existentes preservados (usuario u1)" "$(q "select count(*) from \"User\" where id='u1'")" "1"
$PSQL -f /lab/rollback.sql > $OUT/rollback2.log 2>&1 && ok "rollback idempotente" || bad "rollback repetido falhou"

echo "== 8. reaplicacao"
apply $NEW && ok "migration reaplicada" || bad "reaplicacao falhou"
check "tabela de volta e vazia" "$(q "select count(*) from \"ChartDashboard\"")" "0"

echo "RESULTADO PASS=$PASS FAIL=$FAIL"
q "select version()" > $OUT/ambiente.txt
[ "$FAIL" -eq 0 ]
