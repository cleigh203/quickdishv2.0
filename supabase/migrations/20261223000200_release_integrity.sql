-- Staging migration. Existing paid accounts must be reconciled from Stripe before promotion.
BEGIN;
ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS ai_generations_used_today integer NOT NULL DEFAULT 0;
ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS ai_generations_reset_date date;
ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS is_premium boolean NOT NULL DEFAULT false;
ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS subscription_tier text DEFAULT 'free';
ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS subscription_status text DEFAULT 'free';
ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS stripe_customer_id text;
ALTER TABLE public.user_subscriptions ADD COLUMN IF NOT EXISTS billing_verified_at timestamptz;
ALTER TABLE public.user_subscriptions ADD COLUMN IF NOT EXISTS billing_observed_at timestamptz;
ALTER TABLE public.user_subscriptions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;

-- Preserve ordinary profile updates while keeping entitlement, billing, and usage server-managed.
REVOKE INSERT, UPDATE, DELETE ON public.profiles FROM PUBLIC, anon, authenticated;
GRANT INSERT (id, display_name, avatar_url, dietary_preferences, skill_level, favorite_cuisines, learning_goals, theme_preference, has_completed_onboarding, pantry_items, pantry_details) ON public.profiles TO authenticated;
GRANT UPDATE (id, display_name, avatar_url, dietary_preferences, skill_level, favorite_cuisines, learning_goals, theme_preference, has_completed_onboarding, pantry_items, pantry_details) ON public.profiles TO authenticated;
DROP POLICY IF EXISTS "Users can insert their own subscription" ON public.user_subscriptions;
DROP POLICY IF EXISTS "Users can update their own subscription" ON public.user_subscriptions;
REVOKE INSERT, UPDATE, DELETE ON public.user_subscriptions FROM PUBLIC, anon, authenticated;
REVOKE INSERT, UPDATE, DELETE ON public.ai_chat_usage FROM PUBLIC, anon, authenticated;
REVOKE INSERT, UPDATE ON public.ai_chat_messages FROM PUBLIC, anon, authenticated;
REVOKE INSERT, UPDATE, DELETE ON public.user_roles FROM PUBLIC, anon, authenticated;

CREATE UNIQUE INDEX IF NOT EXISTS qd_verified_customer_unique ON public.user_subscriptions (stripe_customer_id) WHERE billing_verified_at IS NOT NULL AND stripe_customer_id IS NOT NULL;
CREATE TABLE IF NOT EXISTS public.qd_usage_reservations (
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('chat','grocery','admin','billing')),
  usage_day date NOT NULL,
  used integer NOT NULL DEFAULT 0 CHECK (used >= 0),
  last_used_at timestamptz,
  PRIMARY KEY (user_id, kind, usage_day)
);
ALTER TABLE public.qd_usage_reservations ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.qd_usage_reservations FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.qd_usage_reservations TO service_role;

CREATE OR REPLACE FUNCTION public.qd_reserve_usage(p_user uuid, p_kind text)
RETURNS TABLE (allowed boolean, used integer, remaining integer)
LANGUAGE plpgsql SECURITY INVOKER SET search_path = public, pg_temp AS $$
DECLARE
  v_day date := (now() AT TIME ZONE 'UTC')::date;
  v_limit integer;
  v_used integer;
  v_last timestamptz;
  v_cooldown integer;
BEGIN
  IF p_kind = 'recipe' THEN
    -- Lock the profile row for a single atomic check-and-reserve operation.
    SELECT CASE WHEN p.ai_generations_reset_date = v_day THEN greatest(coalesce(p.ai_generations_used_today,0),0) ELSE 0 END,
      CASE WHEN EXISTS (SELECT 1 FROM public.user_subscriptions s WHERE s.user_id = p.id AND s.billing_verified_at IS NOT NULL AND s.subscription_status IN ('active','trialing') AND s.subscription_end_date > now()) THEN 5 ELSE 1 END
    INTO v_used, v_limit FROM public.profiles p WHERE p.id = p_user FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Profile not available'; END IF;
    IF v_used >= v_limit THEN RETURN QUERY SELECT false, v_used, 0; RETURN; END IF;
    v_used := v_used + 1;
    UPDATE public.profiles SET ai_generations_used_today = v_used, ai_generations_reset_date = v_day WHERE id = p_user;
    RETURN QUERY SELECT true, v_used, v_limit - v_used;
    RETURN;
  END IF;
  CASE p_kind
    WHEN 'chat' THEN v_limit := 20; v_cooldown := 5;
    WHEN 'grocery' THEN v_limit := 30; v_cooldown := 2;
    WHEN 'admin' THEN v_limit := 100; v_cooldown := 1;
    WHEN 'billing' THEN v_limit := 20; v_cooldown := 2;
    ELSE RAISE EXCEPTION 'Unknown usage category';
  END CASE;
  INSERT INTO public.qd_usage_reservations(user_id, kind, usage_day) VALUES(p_user, p_kind, v_day) ON CONFLICT DO NOTHING;
  SELECT r.used, r.last_used_at INTO v_used, v_last FROM public.qd_usage_reservations r
    WHERE r.user_id = p_user AND r.kind = p_kind AND r.usage_day = v_day FOR UPDATE;
  IF v_used >= v_limit OR (v_last IS NOT NULL AND v_last > now() - make_interval(secs => v_cooldown)) THEN
    RETURN QUERY SELECT false, v_used, greatest(v_limit-v_used,0); RETURN;
  END IF;
  v_used := v_used + 1;
  UPDATE public.qd_usage_reservations SET used = v_used, last_used_at = now() WHERE user_id = p_user AND kind = p_kind AND usage_day = v_day;
  RETURN QUERY SELECT true, v_used, v_limit - v_used;
END;
$$;
REVOKE ALL ON FUNCTION public.qd_reserve_usage(uuid,text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.qd_reserve_usage(uuid,text) TO service_role;

-- Billing state changes use a single transaction, with a monotonic observation time.
CREATE OR REPLACE FUNCTION public.qd_apply_billing_state(p_user uuid, p_customer text, p_subscription text, p_product text, p_status text, p_end timestamptz, p_observed timestamptz)
RETURNS boolean LANGUAGE plpgsql SECURITY INVOKER SET search_path = public, pg_temp AS $$
DECLARE
  v_active boolean;
  v_changed integer;
BEGIN
  IF p_customer IS NULL OR p_observed IS NULL OR p_status IS NULL OR p_status NOT IN ('active','trialing','past_due','canceled','incomplete') THEN RAISE EXCEPTION 'Invalid billing state'; END IF;
  PERFORM 1 FROM public.profiles WHERE id = p_user FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Profile not available'; END IF;
  IF EXISTS (SELECT 1 FROM public.user_subscriptions WHERE user_id = p_user AND billing_verified_at IS NOT NULL AND stripe_customer_id IS DISTINCT FROM p_customer) THEN RAISE EXCEPTION 'Billing customer requires reconciliation'; END IF;
  INSERT INTO public.user_subscriptions(user_id,stripe_customer_id,stripe_subscription_id,stripe_product_id,subscription_status,subscription_end_date,billing_verified_at,billing_observed_at)
  VALUES(p_user,p_customer,p_subscription,p_product,p_status,p_end,now(),p_observed)
  ON CONFLICT (user_id) DO UPDATE SET stripe_customer_id=EXCLUDED.stripe_customer_id,stripe_subscription_id=EXCLUDED.stripe_subscription_id,stripe_product_id=EXCLUDED.stripe_product_id,subscription_status=EXCLUDED.subscription_status,subscription_end_date=EXCLUDED.subscription_end_date,billing_verified_at=EXCLUDED.billing_verified_at,billing_observed_at=EXCLUDED.billing_observed_at
  WHERE user_subscriptions.billing_observed_at IS NULL OR user_subscriptions.billing_observed_at <= EXCLUDED.billing_observed_at;
  GET DIAGNOSTICS v_changed = ROW_COUNT;
  IF v_changed = 0 THEN RETURN false; END IF;
  v_active := p_status IN ('active','trialing') AND p_end IS NOT NULL AND p_end > now();
  UPDATE public.profiles SET is_premium=v_active,subscription_tier=CASE WHEN v_active THEN 'premium' ELSE 'free' END,subscription_status=p_status WHERE id=p_user;
  RETURN true;
END;
$$;
REVOKE ALL ON FUNCTION public.qd_apply_billing_state(uuid,text,text,text,text,timestamptz,timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.qd_apply_billing_state(uuid,text,text,text,text,timestamptz,timestamptz) TO service_role;
COMMIT;
