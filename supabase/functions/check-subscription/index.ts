import { serve } from "https://deno.land/std@0.190.0/http/server.ts";
import { adminClient, fail, json, preflight, requireUser, RequestError } from '../_shared/security.ts';

serve(async (req) => {
  const early = preflight(req);
  if (early) return early;
  try {
    const user = await requireUser(req);
    const { data, error } = await adminClient().from('user_subscriptions')
      .select('billing_verified_at,subscription_status,subscription_end_date')
      .eq('user_id', user.id).maybeSingle();
    if (error) throw new RequestError(503, 'Subscription status unavailable');
    const subscribed = Boolean(data?.billing_verified_at && ['active','trialing'].includes(data?.subscription_status) && data?.subscription_end_date && Date.parse(data.subscription_end_date) > Date.now());
    return json({ subscribed, subscription_status: data?.billing_verified_at ? data.subscription_status : 'free', subscription_end: subscribed ? data?.subscription_end_date : null });
  } catch (error) { return fail(error); }
});
