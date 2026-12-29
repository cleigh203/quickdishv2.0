import { serve } from "https://deno.land/std@0.190.0/http/server.ts";
import { adminClient, fail, json, preflight, requireUser, RequestError, reserveUsage } from '../_shared/security.ts';
import { approvedSubscription, configuredPrice, customerForUser, currentBilling, stripeClient, syncBilling } from '../_shared/billing.ts';

serve(async (req) => {
  const early = preflight(req);
  if (early) return early;
  try {
    const user = await requireUser(req);
    const db = adminClient();
    await reserveUsage(db, user.id, 'billing');
    const stripe = stripeClient();
    const price = configuredPrice();
    const customer = await customerForUser(db, stripe, user);
    const current = await currentBilling(stripe, customer.id, price);
    if (!current.subscription || !['active','trialing','past_due'].includes(current.status)) throw new RequestError(404, 'No active subscription found');
    const subscription = await stripe.subscriptions.retrieve(current.subscription);
    const customerId = typeof subscription.customer === 'string' ? subscription.customer : subscription.customer.id;
    if (customerId !== customer.id || !approvedSubscription(subscription, price)) throw new RequestError(409, 'Billing account needs support verification');
    await stripe.subscriptions.update(subscription.id, { cancel_at_period_end: true });
    const state = await syncBilling(db, stripe, customer, user.id, price);
    return json({ success: true, cancel_at_period_end: true, subscription_end_date: state.end });
  } catch (error) { return fail(error); }
});
