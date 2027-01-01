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

# Extend the disposable fixture with the real prerequisite migrations for billing,
# quotas and roles. Service role BYPASSRLS/table grants model Supabase API roles.
psql <<'SQL'
CREATE ROLE service_role NOLOGIN BYPASSRLS;
GRANT USAGE ON SCHEMA auth TO service_role;
SQL
for migration in 20251003143648_06159110-a70f-48dc-b34d-cc21706caae0.sql 20251003173457_6a93cdd0-ac77-4022-8374-a95fe9355217.sql 20251003181535_983f9728-2256-405e-98db-219d51e63ff1.sql 20251005201032_7182e0a0-1065-4bc1-a6d1-88b38e07af49.sql 20251005213129_47324448-c872-47dd-ac0b-9c9557424bef.sql 20251006152252_c6b55952-a255-423a-866e-20a43289e319.sql 20251006152659_f743a2ea-4e87-4626-95db-f1775906f730.sql 20251007213827_86951ae9-436e-4107-9ef0-2f3374de47ed.sql 20251007214119_c58b312a-28fd-4ef7-85b8-66dff9048067.sql 20261223000100_add_pantry_details.sql; do
  psql < "supabase/migrations/$migration"
done
psql <<'SQL'
GRANT SELECT, INSERT, UPDATE, DELETE ON public.profiles, public.user_subscriptions, public.user_roles, public.ai_chat_usage, public.ai_chat_messages, public.recipes TO authenticated, anon, service_role;
SQL
psql < supabase/migrations/20261223000200_release_integrity.sql
psql < supabase/migrations/20261230000100_self_only_role_lookup.sql
psql < tests/sql/billing-quotas-and-roles.sql

# Two independent transactions reserve the same free recipe slot simultaneously.
# One must win; the second must observe the committed count, not spend again.
psql <<'SQL'
INSERT INTO auth.users(id) VALUES ('00000000-0000-0000-0000-000000000013');
SQL
race_dir=$(mktemp -d)
trap 'rm -rf "$race_dir"; docker stop "$container" >/dev/null 2>&1 || true' EXIT
reserve_once() {
  psql -Atq <<'SQL'
BEGIN;
SET ROLE service_role;
SELECT allowed,used,remaining FROM public.qd_reserve_usage('00000000-0000-0000-0000-000000000013','recipe');
SELECT pg_sleep(0.3);
COMMIT;
SQL
}
reserve_once > "$race_dir/first" & first_pid=$!
reserve_once > "$race_dir/second" & second_pid=$!
wait "$first_pid"
wait "$second_pid"
actual=$(grep -hE '^[tf]\|' "$race_dir/first" "$race_dir/second" | sort)
expected=$(printf 'f|1|0\nt|1|0')
if [[ "$actual" != "$expected" ]]; then printf 'FAIL: concurrent quota results: %s\n' "$actual"; exit 1; fi
psql <<'SQL'
DO $$ BEGIN ASSERT (SELECT ai_generations_used_today FROM public.profiles WHERE id='00000000-0000-0000-0000-000000000013')=1, 'concurrent counter must equal one'; END $$;
SQL
echo 'PASS: two concurrent requests cannot exceed the free recipe quota'

# Exercise the real avatar migration against a disposable synthetic storage schema.
psql < tests/sql/avatar-storage-setup.sql
psql < supabase/migrations/20251003144123_193bbcf8-bf77-4494-bc63-381050dad749.sql
psql < supabase/migrations/20261231000100_avatar_storage_guard.sql
psql < tests/sql/avatar-storage-assertions.sql
