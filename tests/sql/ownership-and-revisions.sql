-- Synthetic fixture only: no production credentials or real user data.
BEGIN;
SET plpgsql.check_asserts = on;
INSERT INTO auth.users (id, raw_user_meta_data) VALUES
 ('00000000-0000-0000-0000-000000000001', '{"display_name":"Fixture A"}'),
 ('00000000-0000-0000-0000-000000000002', '{"display_name":"Fixture B"}');
GRANT SELECT, INSERT, UPDATE, DELETE ON public.profiles, public.saved_recipes, public.shopping_lists, public.meal_plans TO authenticated, anon;
SET ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','00000000-0000-0000-0000-000000000001',true);
INSERT INTO public.saved_recipes (user_id,recipe_id) VALUES (auth.uid(),'fixture-a');
INSERT INTO public.shopping_lists (user_id,items) VALUES (auth.uid(),'[{"id":1,"item":"onion","checked":false}]');
INSERT INTO public.meal_plans (id,user_id,recipe_id,scheduled_date,meal_type) VALUES ('10000000-0000-0000-0000-000000000001',auth.uid(),'fixture-a','2026-01-01','dinner');
SELECT set_config('request.jwt.claim.sub','00000000-0000-0000-0000-000000000002',true);
INSERT INTO public.saved_recipes (user_id,recipe_id) VALUES (auth.uid(),'fixture-b');
INSERT INTO public.shopping_lists (user_id,items) VALUES (auth.uid(),'[]');
INSERT INTO public.meal_plans (user_id,recipe_id,scheduled_date,meal_type) VALUES (auth.uid(),'fixture-b','2026-01-01','dinner');
DO $$
DECLARE n integer; a uuid := '00000000-0000-0000-0000-000000000001';
BEGIN
 ASSERT (SELECT count(*) FROM public.profiles) = 1, 'profile isolation';
 ASSERT (SELECT count(*) FROM public.saved_recipes) = 1, 'saved recipe isolation';
 ASSERT (SELECT count(*) FROM public.shopping_lists) = 1, 'shopping isolation';
 ASSERT (SELECT count(*) FROM public.meal_plans) = 1, 'meal plan isolation';
 ASSERT NOT public.complete_planned_meal('10000000-0000-0000-0000-000000000001'),'foreign meal completion rejected';
 UPDATE public.saved_recipes SET notes='denied' WHERE user_id=a; GET DIAGNOSTICS n=ROW_COUNT; ASSERT n=0,'cross-account recipe update';
 DELETE FROM public.saved_recipes WHERE user_id=a; GET DIAGNOSTICS n=ROW_COUNT; ASSERT n=0,'cross-account recipe delete';
 UPDATE public.shopping_lists SET items='[]' WHERE user_id=a; GET DIAGNOSTICS n=ROW_COUNT; ASSERT n=0,'cross-account grocery update';
 DELETE FROM public.shopping_lists WHERE user_id=a; GET DIAGNOSTICS n=ROW_COUNT; ASSERT n=0,'cross-account grocery delete';
 UPDATE public.meal_plans SET meal_type='denied' WHERE user_id=a; GET DIAGNOSTICS n=ROW_COUNT; ASSERT n=0,'cross-account meal update';
 DELETE FROM public.meal_plans WHERE user_id=a; GET DIAGNOSTICS n=ROW_COUNT; ASSERT n=0,'cross-account meal delete';
 BEGIN INSERT INTO public.saved_recipes(user_id,recipe_id) VALUES(a,'denied'); RAISE EXCEPTION 'cross-account recipe insert succeeded'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 BEGIN INSERT INTO public.shopping_lists(user_id,items) VALUES(a,'[]'); RAISE EXCEPTION 'cross-account grocery insert succeeded'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 BEGIN INSERT INTO public.meal_plans(user_id,recipe_id,scheduled_date,meal_type) VALUES(a,'denied','2026-01-01','dinner'); RAISE EXCEPTION 'cross-account meal insert succeeded'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 BEGIN UPDATE public.shopping_lists SET user_id=a WHERE user_id=auth.uid(); RAISE EXCEPTION 'grocery ownership transfer succeeded'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 BEGIN UPDATE public.saved_recipes SET user_id=a WHERE user_id=auth.uid(); RAISE EXCEPTION 'recipe ownership transfer succeeded'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 BEGIN UPDATE public.meal_plans SET user_id=a WHERE user_id=auth.uid(); RAISE EXCEPTION 'meal ownership transfer succeeded'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 RAISE NOTICE 'PASS: ownership reads, updates, deletes, inserts and transfers';
END $$;
SELECT set_config('request.jwt.claim.sub','00000000-0000-0000-0000-000000000001',true);
DO $$
DECLARE n integer; observed integer;
BEGIN
 ASSERT (SELECT count(*) FROM public.saved_recipes WHERE recipe_id='fixture-a') = 1, 'A recipe preserved';
 SELECT version INTO observed FROM public.shopping_lists WHERE user_id=auth.uid();
 UPDATE public.shopping_lists SET items='[{"id":1,"item":"onion","checked":true}]' WHERE user_id=auth.uid() AND version=observed;
 GET DIAGNOSTICS n=ROW_COUNT; ASSERT n=1,'valid shopping revision';
 ASSERT (SELECT version FROM public.shopping_lists WHERE user_id=auth.uid()) = observed+1, 'database increments version';
 UPDATE public.shopping_lists SET items='[]' WHERE user_id=auth.uid() AND version=observed;
 GET DIAGNOSTICS n=ROW_COUNT; ASSERT n=0,'stale shopping revision blocked';
 ASSERT (SELECT items->0->>'checked' FROM public.shopping_lists WHERE user_id=auth.uid()) = 'true','latest groceries retained';
 UPDATE public.saved_recipes SET times_cooked=1 WHERE recipe_id='fixture-a' AND times_cooked=0; GET DIAGNOSTICS n=ROW_COUNT; ASSERT n=1,'valid cook count';
 UPDATE public.saved_recipes SET times_cooked=1 WHERE recipe_id='fixture-a' AND times_cooked=0; GET DIAGNOSTICS n=ROW_COUNT; ASSERT n=0,'stale cook count blocked';
 UPDATE public.saved_recipes SET times_cooked=2 WHERE recipe_id='fixture-a' AND times_cooked=1; GET DIAGNOSTICS n=ROW_COUNT; ASSERT n=1,'fresh cook count';
 BEGIN INSERT INTO public.shopping_lists(user_id,items) VALUES(auth.uid(),'[]'); RAISE EXCEPTION 'duplicate shopping list succeeded'; EXCEPTION WHEN unique_violation THEN NULL; END;
 BEGIN INSERT INTO public.saved_recipes(user_id,recipe_id) VALUES(auth.uid(),'fixture-a'); RAISE EXCEPTION 'duplicate recipe succeeded'; EXCEPTION WHEN unique_violation THEN NULL; END;
 BEGIN UPDATE public.saved_recipes SET rating=6 WHERE recipe_id='fixture-a'; RAISE EXCEPTION 'invalid rating succeeded'; EXCEPTION WHEN check_violation THEN NULL; END;
 RAISE NOTICE 'PASS: server revisions, stale writes, cook count, unique recipes and rating bounds';
END $$;
DO $$
DECLARE plan_id uuid; unsaved uuid;
BEGIN
 SELECT id INTO plan_id FROM public.meal_plans WHERE recipe_id='fixture-a';
 ASSERT plan_id IS NOT NULL,'owned plan exists';
 UPDATE public.saved_recipes SET times_cooked=2147483647 WHERE recipe_id='fixture-a';
 BEGIN PERFORM public.complete_planned_meal(plan_id); RAISE EXCEPTION 'expected overflow did not occur'; EXCEPTION WHEN numeric_value_out_of_range THEN NULL; END;
 ASSERT EXISTS(SELECT 1 FROM public.meal_plans WHERE id=plan_id),'failed increment rolls back meal removal';
 UPDATE public.saved_recipes SET times_cooked=2 WHERE recipe_id='fixture-a';
 ASSERT public.complete_planned_meal(plan_id),'atomic completion succeeds';
 ASSERT NOT public.complete_planned_meal(plan_id),'replayed completion cannot count twice';
 ASSERT (SELECT times_cooked FROM public.saved_recipes WHERE recipe_id='fixture-a')=3,'exactly one cook count';
 ASSERT NOT EXISTS(SELECT 1 FROM public.meal_plans WHERE id=plan_id),'completed plan removed';
 INSERT INTO public.meal_plans(user_id,recipe_id,scheduled_date,meal_type) VALUES(auth.uid(),'unsaved','2026-01-02','dinner') RETURNING id INTO unsaved;
 ASSERT public.complete_planned_meal(unsaved),'unsaved recipe can be completed without becoming favorite';
 ASSERT NOT EXISTS(SELECT 1 FROM public.saved_recipes WHERE recipe_id='unsaved'),'completion did not change favorites';
 RAISE NOTICE 'PASS: meal completion atomic rollback, replay protection and unsaved recipes';
END $$;
RESET ROLE;
SET ROLE anon;
SELECT set_config('request.jwt.claim.sub','',true);
DO $$ BEGIN
 ASSERT (SELECT count(*) FROM public.profiles) = 0,'anonymous profiles';
 ASSERT (SELECT count(*) FROM public.saved_recipes) = 0,'anonymous favorites';
 ASSERT (SELECT count(*) FROM public.shopping_lists) = 0,'anonymous shopping lists';
 ASSERT (SELECT count(*) FROM public.meal_plans) = 0,'anonymous meal plans';
 BEGIN INSERT INTO public.shopping_lists(user_id,items) VALUES('00000000-0000-0000-0000-000000000001','[]'); RAISE EXCEPTION 'anonymous insert succeeded'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 BEGIN PERFORM public.complete_planned_meal('00000000-0000-0000-0000-000000000001'); RAISE EXCEPTION 'anonymous RPC succeeded'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 RAISE NOTICE 'PASS: anonymous access denied';
END $$;
RESET ROLE;
ROLLBACK;
