-- Synthetic data only; deliberately exercise permissions as API-like roles.
BEGIN;
SET plpgsql.check_asserts = on;
INSERT INTO auth.users(id) VALUES ('00000000-0000-0000-0000-000000000011'),('00000000-0000-0000-0000-000000000012');
INSERT INTO public.user_roles(user_id,role) VALUES ('00000000-0000-0000-0000-000000000011','admin'),('00000000-0000-0000-0000-000000000012','user');
SET ROLE service_role;
DO $$
DECLARE a uuid := '00000000-0000-0000-0000-000000000011'; b uuid := '00000000-0000-0000-0000-000000000012'; r record;
BEGIN
 SELECT * INTO r FROM public.qd_reserve_usage(b,'recipe'); ASSERT r.allowed AND r.used=1 AND r.remaining=0,'free quota first';
 SELECT * INTO r FROM public.qd_reserve_usage(b,'recipe'); ASSERT NOT r.allowed AND r.used=1,'free quota cannot be exceeded';
 UPDATE public.profiles SET ai_generations_reset_date=(now() AT TIME ZONE 'UTC')::date-1 WHERE id=b;
 SELECT * INTO r FROM public.qd_reserve_usage(b,'recipe'); ASSERT r.allowed AND r.used=1,'UTC day reset';
 ASSERT public.qd_apply_billing_state(a,'cus_fixture_a','sub_a','prod_fixture','active',now()+interval '1 day',now()),'verified billing accepted';
 FOR i IN 1..5 LOOP
   SELECT * INTO r FROM public.qd_reserve_usage(a,'recipe'); ASSERT r.allowed AND r.used=i AND r.remaining=5-i,'premium quota';
 END LOOP;
 SELECT * INTO r FROM public.qd_reserve_usage(a,'recipe'); ASSERT NOT r.allowed AND r.remaining=0,'premium cap';
 ASSERT NOT public.qd_apply_billing_state(a,'cus_fixture_a','sub_a','prod_fixture','canceled',now(),now()-interval '1 minute'),'stale billing ignored';
 ASSERT (SELECT is_premium FROM public.profiles WHERE id=a),'out-of-order update did not revoke';
 BEGIN PERFORM public.qd_apply_billing_state(b,'cus_fixture_a','sub_other','prod_fixture','active',now()+interval '1 day',now()); RAISE EXCEPTION 'duplicate verified customer accepted'; EXCEPTION WHEN unique_violation THEN NULL; END;
 ASSERT NOT EXISTS(SELECT 1 FROM public.user_subscriptions WHERE user_id=b),'duplicate payment rollback';
 BEGIN PERFORM public.qd_apply_billing_state(a,'cus_other','sub_other','prod_fixture','active',now()+interval '1 day',now()); RAISE EXCEPTION 'customer mismatch not rejected' USING ERRCODE='XX000'; EXCEPTION WHEN raise_exception THEN ASSERT SQLERRM='Billing customer requires reconciliation','unexpected billing error'; END;
 ASSERT public.qd_apply_billing_state(a,'cus_fixture_a','sub_a','prod_fixture','canceled',now(),now()+interval '1 minute'),'new cancellation accepted';
 ASSERT NOT (SELECT is_premium FROM public.profiles WHERE id=a),'cancellation revokes entitlement';
 ASSERT public.qd_apply_billing_state(b,'cus_fixture_b','sub_b','prod_fixture','active',now()-interval '1 day',now()),'expired billing observation accepted';
 ASSERT NOT (SELECT is_premium FROM public.profiles WHERE id=b),'expired entitlement denied';
 SELECT * INTO r FROM public.qd_reserve_usage(b,'recipe'); ASSERT NOT r.allowed,'expired account stays on free quota';
 RAISE NOTICE 'PASS: free/premium quota, UTC reset, expiration, cancellation, out-of-order and duplicate billing';
 SELECT * INTO r FROM public.qd_reserve_usage(a,'chat'); ASSERT r.allowed AND r.used=1 AND r.remaining=19,'first chat';
 SELECT * INTO r FROM public.qd_reserve_usage(a,'chat'); ASSERT NOT r.allowed AND r.used=1,'chat cooldown';
 UPDATE public.qd_usage_reservations SET used=19,last_used_at=now()-interval '6 seconds' WHERE user_id=a AND kind='chat';
 SELECT * INTO r FROM public.qd_reserve_usage(a,'chat'); ASSERT r.allowed AND r.used=20 AND r.remaining=0,'chat twentieth';
 UPDATE public.qd_usage_reservations SET last_used_at=now()-interval '6 seconds' WHERE user_id=a AND kind='chat';
 SELECT * INTO r FROM public.qd_reserve_usage(a,'chat'); ASSERT NOT r.allowed AND r.remaining=0,'daily cap independent of cooldown';
 SELECT * INTO r FROM public.qd_reserve_usage(b,'chat'); ASSERT r.allowed AND r.used=1,'per-account chat quota';
 RAISE NOTICE 'PASS: independent per-account chat quota, cooldown and daily cap';
END $$;
RESET ROLE;
SET ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','00000000-0000-0000-0000-000000000012',true);
DO $$
DECLARE a uuid := '00000000-0000-0000-0000-000000000011'; n integer;
BEGIN
 ASSERT (SELECT count(*) FROM public.user_subscriptions)=1,'subscription row ownership';
 ASSERT (SELECT count(*) FROM public.user_roles)=1,'role row ownership';
 ASSERT public.has_role(auth.uid(),'user'),'own role works';
 ASSERT NOT public.has_role(a,'admin'),'foreign admin role cannot be probed';
 UPDATE public.profiles SET display_name='Fixture B',pantry_items=ARRAY['rice'] WHERE id=auth.uid(); GET DIAGNOSTICS n=ROW_COUNT; ASSERT n=1,'ordinary profile write still works';
 BEGIN UPDATE public.profiles SET is_premium=true WHERE id=auth.uid(); RAISE EXCEPTION 'premium spoof accepted'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 BEGIN UPDATE public.profiles SET ai_generations_used_today=0 WHERE id=auth.uid(); RAISE EXCEPTION 'quota reset accepted'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 BEGIN UPDATE public.user_subscriptions SET subscription_status='active' WHERE user_id=auth.uid(); RAISE EXCEPTION 'billing tamper accepted'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 BEGIN INSERT INTO public.user_roles(user_id,role) VALUES(auth.uid(),'admin'); RAISE EXCEPTION 'role escalation accepted'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 BEGIN INSERT INTO public.ai_chat_usage(user_id,monthly_count) VALUES(auth.uid(),0); RAISE EXCEPTION 'usage spoof accepted'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 BEGIN INSERT INTO public.ai_chat_messages(user_id,message,response) VALUES(auth.uid(),'test','fake'); RAISE EXCEPTION 'chat spoof accepted'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 BEGIN SELECT count(*) INTO n FROM public.qd_usage_reservations; RAISE EXCEPTION 'quota records exposed'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 BEGIN PERFORM public.qd_reserve_usage(auth.uid(),'recipe'); RAISE EXCEPTION 'client quota RPC exposed'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 BEGIN PERFORM public.qd_apply_billing_state(auth.uid(),'cus_b','sub_b','prod_fixture','active',now()+interval '1 day',now()); RAISE EXCEPTION 'client billing RPC exposed'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 BEGIN INSERT INTO public.recipes(recipe_id,name,ingredients,instructions,verified) VALUES('non-admin','no','[]','[]',true); RAISE EXCEPTION 'non-admin recipe write'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 RAISE NOTICE 'PASS: client entitlements, counters, roles, chat, direct RPC and catalog writes denied';
END $$;
SELECT set_config('request.jwt.claim.sub','00000000-0000-0000-0000-000000000011',true);
DO $$ BEGIN
 ASSERT public.has_role(auth.uid(),'admin'),'admin own role works';
 INSERT INTO public.recipes(recipe_id,name,ingredients,instructions,verified) VALUES('fixture-admin','Fixture Recipe','[]','[]',true);
 ASSERT EXISTS(SELECT 1 FROM public.recipes WHERE recipe_id='fixture-admin'),'admin catalog RLS works';
 RAISE NOTICE 'PASS: authorized admin catalog operation retained';
END $$;
RESET ROLE;
SET ROLE anon;
SELECT set_config('request.jwt.claim.sub','',true);
DO $$ BEGIN
 ASSERT (SELECT count(*) FROM public.user_subscriptions)=0,'anonymous billing rows';
 ASSERT (SELECT count(*) FROM public.user_roles)=0,'anonymous role rows';
 BEGIN PERFORM public.has_role('00000000-0000-0000-0000-000000000011','admin'); RAISE EXCEPTION 'anonymous role check exposed'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 BEGIN PERFORM public.qd_reserve_usage('00000000-0000-0000-0000-000000000011','recipe'); RAISE EXCEPTION 'anonymous quota RPC exposed'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 RAISE NOTICE 'PASS: anonymous role, billing and quota lookup denied';
END $$;
RESET ROLE;
ROLLBACK;
