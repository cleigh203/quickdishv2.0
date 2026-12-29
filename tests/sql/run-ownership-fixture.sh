#!/usr/bin/env bash
# Isolated plain PostgreSQL ownership/version test, not a full Supabase staging test.
set -euo pipefail
cd "$(dirname "$0")/../.."
container="qd-rls-fixture-$$"
docker run --rm --name "$container" --network none -e POSTGRES_PASSWORD=synthetic-only -d postgres:17-alpine >/dev/null
trap 'docker stop "$container" >/dev/null 2>&1 || true' EXIT
for attempt in {1..30}; do
  if docker exec "$container" pg_isready -q; then break; fi
  sleep 1
done
psql() { docker exec -i "$container" psql -X -U postgres -v ON_ERROR_STOP=1 "$@"; }
psql <<'SQL'
CREATE ROLE authenticated NOLOGIN;
CREATE ROLE anon NOLOGIN;
CREATE SCHEMA auth;
CREATE TABLE auth.users(id uuid PRIMARY KEY, raw_user_meta_data jsonb NOT NULL DEFAULT '{}');
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
GRANT USAGE ON SCHEMA auth TO authenticated, anon;
SQL
# Apply the real base ownership and version-trigger migrations, including search-path fix.
for migration in 20251003141358_e4198ace-32af-4b39-9619-abfff119b318.sql 20251007010720_8e63dc1d-a9a7-46c2-ad66-a9de153fd94c.sql 20251007011722_6b4416b5-4dc3-4949-914a-2080f84a6995.sql; do
  psql < "supabase/migrations/$migration"
done
# Deliberately create synthetic duplicates and prove the migration refuses to destroy them.
psql <<'SQL'
INSERT INTO auth.users(id) VALUES ('99999999-0000-0000-0000-000000000001');
INSERT INTO public.shopping_lists(user_id) VALUES ('99999999-0000-0000-0000-000000000001'), ('99999999-0000-0000-0000-000000000001');
SQL
migration=supabase/migrations/20261229000100_shopping_list_owner_unique.sql
if output=$(psql < "$migration" 2>&1); then echo 'FAIL: duplicate preflight succeeded'; exit 1; fi
if ! grep -q 'Duplicate shopping lists exist' <<< "$output"; then printf '%s\n' "$output"; exit 1; fi
psql <<'SQL'
DO $$ BEGIN ASSERT (SELECT count(*) FROM public.shopping_lists WHERE user_id='99999999-0000-0000-0000-000000000001')=2, 'preflight must preserve duplicate data'; END $$;
DELETE FROM auth.users WHERE id='99999999-0000-0000-0000-000000000001';
SQL
echo 'PASS: duplicate-list migration preflight preserves existing rows'
psql < "$migration"
psql < supabase/migrations/20261229000200_complete_planned_meal.sql
psql < tests/sql/ownership-and-revisions.sql
