import { serve } from "https://deno.land/std@0.190.0/http/server.ts";
import { adminClient, fail, json, preflight, readJson, requireUser, RequestError, reserveUsage } from '../_shared/security.ts';
import { approvedCheckoutPrice, configuredPrice, customerForUser, returnOrigin, stripeClient, syncBilling } from '../_shared/billing.ts';

serve(async (req) => {
  const early = preflight(req);
  if (early) return early;
  try {
    const user = await requireUser(req);
    const body = await readJson(req, 4096);
    const price = configuredPrice();
    // One advertised plan; only select from server configuration, never from request pricing.
    if (body.plan !== 'premium_monthly') throw new RequestError(400, 'Select the Premium monthly plan');
    const origin = returnOrigin(req);
    const stripe = stripeClient();
    await approvedCheckoutPrice(stripe, price);
    const db = adminClient();
    await reserveUsage(db, user.id, 'billing');
    const customer = await customerForUser(db, stripe, user, true);
    const state = await syncBilling(db, stripe, customer, user.id, price);
    if (['active','trialing','past_due','incomplete'].includes(state.status)) throw new RequestError(409, 'Manage your existing subscription in Billing');
    const session = await stripe.checkout.sessions.create({
      customer: customer.id, mode: 'subscription', line_items: [{ price, quantity: 1 }],
      client_reference_id: user.id, subscription_data: { metadata: { supabase_uid: user.id } },
      allow_promotion_codes: true,
      success_url: origin + '/billing?status=success', cancel_url: origin + '/billing?status=cancel',
    }, { idempotencyKey: 'quickdish-checkout-' + user.id + '-' + Math.floor(Date.now() / 60000) });
    if (!session.url) throw new RequestError(503, 'Checkout temporarily unavailable');
    return json({ url: session.url });
  } catch (error) { return fail(error); }
});
